#!/usr/bin/env python3
"""Reference verifier of zkev/1, written from spec/ZKEV1.md. It is the oracle of the vectors, not the product verifier.

usage: python zkev_ref.py <evidence.json> [--release-list file] [--trusted-block chainId:hash] [--require name]...
exit: 0 verified, 1 refused, 2 unverifiable, 3 no answer

Every rule is one call of need() or of Session.unver(). rule_kill.py switches each off in turn and shows that a vector notices.
"""
import json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bn254  # noqa: E402
from zkev_lib import *  # noqa: E402,F403

HERE = os.path.dirname(os.path.abspath(__file__))
STATEMENT_4 = sha256(b"ZKLC/P_intent/v4")
OLD_STATEMENTS = {sha256(b"ZKLC/P_intent/v%d" % i) for i in (1, 2, 3)}
STEP_3, AGG_1 = sha256(b"ZKLC/P_step/v3"), sha256(b"ZKLC/P_agg/v1")
KNOWN_FLAGS, KERNEL_FLAGS = 29, 12
NO_CODE = keccak(b"")
ZERO = bytes(32)
T_PROVEN = keccak(b"IntentProven(bytes32,bytes32,bytes32,uint64,uint64,uint32,uint32)")
T_LEDGER = keccak(b"IntentLedgerHeaders(bytes32,uint64,bytes32,uint64,bytes32)")
T_EXECUTED = keccak(b"Executed(bytes32,bytes32,address)")
T_CONTROL = keccak(b"ControlApplied(bytes32,bytes32,address,bytes32)")

H32, ADDR, HEX = hexstr(32), hexstr(20), hexstr()
INCLUSION = {"header": HEX, "index": small(0, 1 << 31), "logIndex": small(0, 1 << 31), "nodes": [HEX]}
RECEIPT = {"anchor": H32, "entries": [{"hash": H32, "right": boolean}]}
CORE = {
    "format": oneof("zkev/1"),
    "release": {"id": text, "sha256": H32},
    "leg": {"chainId": num(256), "kernel": ADDR, "kind": small(1, 2), "legIndex": small(0, 15), "txHash": H32},
    "intent": {"transaction": HEX},
    "kernel": {"creationHash": H32, "principalUrl": text, "controlUrl": text, "launchVerifiers": [ADDR], "launchCodeHashes": [H32]},
    "authorization": {
        "status": oneof("proven_on_chain", "not_proven_on_chain", "verifier_not_in_release"),
        "adapter": Null(ADDR), "anchor": Null(ADDR), "lightClient": Null(ADDR), "event": Null(INCLUSION),
        "steps": [Kinds(
            direct={"kind": text, "from": num(64), "to": num(64), "programA": H32, "programB": H32, "proofA": Null(HEX), "proofB": Null(HEX),
                    "publicValues": HEX},
            wrapped={"kind": text, "from": num(64), "to": num(64)})],
        "accumulateReceipt": Null(RECEIPT)},
    "outcome": {
        "status": oneof("executed", "not_executed"),
        "reason": Null(oneof("epoch_moved", "after_tx_unused", "window_passed")),
        "block": HEX, "parent": Null(HEX), "event": Null(INCLUSION),
        "epochs": [{"salt": H32, "txHash": H32}],
        "predecessor": Null({"transaction": HEX, "accumulateReceipt": RECEIPT})},
    "state": Null({"nodes": [HEX]}),
}
ADDITION = {"core": H32, "evidence": HEX, "format": oneof("zkev-add/1"), "kind": text, "level": small(0, 9)}
ONLY_WEAKER = ("block_authentication", "finality_level", "authority")


class Session:
    def __init__(self):
        self.checks, self.trust, self.unverifiable = [], ["accumulate_consensus", "release_list", "target_chain_consensus"], []
        self.actionKey = self.outcome = self.effects = self.release = self.D = self.state = None

    def ok(self, check, detail=""):
        self.checks.append({"id": check, "verdict": "ok", "reason": None, "detail": detail})

    def unver(self, check, reason, detail):
        self.unverifiable.append((reason, detail))
        self.checks.append({"id": check, "verdict": "unverifiable", "reason": reason, "detail": detail})

    def fact(self, check, f):
        """run f on the state. A missing node is unverifiable, a malformed one is refused."""
        if self.state is None:
            return None
        try:
            return f()
        except Missing as e:
            self.unver(check, "state", "no node %s" % e)
        except (ValueError, TypeError, IndexError) as e:
            raise Refused("state_form", check + ": " + str(e))
        return None


def read_header(raw, where):
    try:
        return decode_header(unhex(raw))
    except (ValueError, TypeError, IndexError) as e:
        raise Refused("header_rlp", where + ": " + str(e))


def inclusion(inc, where):
    """-> header, transaction, logs of a successful receipt"""
    h = read_header(inc["header"], where)
    nodes = Nodes(inc["nodes"], where)
    key = rlp_encode(minimal(inc["index"]))
    try:
        tx, rc = nodes.get(h["txs"], key), nodes.get(h["receipts"], key)
        need(tx is not None and rc is not None, "receipt", where + ": no transaction at this index")
        t = decode_envelope(tx)
        kind, good, logs = decode_receipt(rc)
        need(kind == t["type"], "receipt", where + ": type")
    except Missing as e:
        raise Refused("receipt", where + ": no node " + str(e))
    except (ValueError, TypeError, IndexError) as e:
        raise Refused("receipt", where + ": " + str(e))
    need(good, "receipt", where + ": the transaction failed")
    need(nodes.all_used(), "node_unused", where)
    need(inc["logIndex"] < len(logs), "receipt", where + ": no such log")
    return h, t, logs


_cache = {}


def cached(f, *a):
    k = (f.__name__,) + a
    if k not in _cache:
        _cache[k] = f(*a)
    return _cache[k]


def both_stacks(program_a, program_b, pv, proof_a, proof_b, where):
    need(proof_a is not None and proof_b is not None, "stack_missing", where)
    for f, program, proof in ((bn254.check_a, program_a, proof_a), (bn254.check_b, program_b, proof_b)):
        bad = cached(f, program, pv, proof)
        need(bad is None, bad, where)


def verify_core(core, lst, S):
    ref, kern, auth, out = core["leg"], core["kernel"], core["authorization"], core["outcome"]
    # ---- 3 release
    S.release = dict(core["release"])
    rel = next((r for r in lst["releases"] if r["id"] == S.release["id"]), None)
    need(rel is not None, "release_unknown", S.release["id"])
    need(tohex(sha256(canonical(rel))) == S.release["sha256"], "release_unknown", "the hash is not that of " + S.release["id"])
    chain = int(ref["chainId"])
    rows = [r for r in rel["deployments"] if int(r["chainId"]) == chain]
    need(rows, "chain_not_in_release", ref["chainId"])
    S.actionKey = dict(ref)
    S.ok("release", rel["id"])

    # ---- 4 intent and leg
    try:
        tx_hash, principal, items, entry_hash = decode_transaction(unhex(core["intent"]["transaction"]))
    except (ValueError, IndexError) as e:
        raise Refused("intent_encoding", str(e))
    need(tohex(tx_hash) == ref["txHash"], "intent_mismatch", "the transaction hashes to " + tohex(tx_hash))
    try:
        legs = decode_index(items[0])
    except ValueError as e:
        raise Refused("index_invalid", str(e))
    need(len(items) == len(legs) + 1, "index_invalid", "item count")
    need(ref["legIndex"] < len(legs), "leg_mismatch", "no such leg")
    leg, kernel = legs[ref["legIndex"]], unhex(ref["kernel"])
    need(leg["chainId"] == chain, "leg_mismatch", "chain")
    need(leg["kernel"] == kernel, "leg_mismatch", "kernel")
    need(leg["kind"] == ref["kind"], "leg_mismatch", "kind")
    need(keccak(items[ref["legIndex"] + 1]) == leg["payloadHash"], "leaf_mismatch", "the payload is not the one the index names")
    proven, executed = auth["status"] == "proven_on_chain", out["status"] == "executed"
    if executed and proven:  # a release adapter opens every item (KernelAdapterV4.open)
        need(all(len(x) != 64 for x in items), "item_64_bytes")
        need(all(keccak(x) == y["payloadHash"] for x, y in zip(items[1:], legs)), "leaf_mismatch", "the payload of another leg")
    S.ok("intent", "leg %d of %d" % (ref["legIndex"], len(legs)))

    # ---- 5 kernel
    need(url_ok(kern["principalUrl"]) and url_ok(kern["controlUrl"]), "kernel_url")
    build = next((b for b in rel["kernels"] if b["creationHash"] == kern["creationHash"]), None)
    need(build is not None, "kernel_build", kern["creationHash"])
    args = constructor_args(kern["principalUrl"], kern["controlUrl"], [unhex(x) for x in kern["launchVerifiers"]],
                            [unhex(x) for x in kern["launchCodeHashes"]])
    address = keccak(b"\xff" + unhex(build["deployer"]) + unhex(build["salt"]) + keccak(unhex(build["creationCode"]) + args))[12:]
    need(address == kernel, "kernel_address", "the construction gives " + tohex(address))
    ids = {1: sha256(kern["principalUrl"][6:].encode()), 2: sha256(kern["controlUrl"][6:].encode())}
    need(principal == (kern["principalUrl"] if leg["kind"] == 1 else kern["controlUrl"]), "kernel_source", principal)
    leaf = leaf_of(leg, ids[leg["kind"]], tx_hash)
    S.ok("kernel", "address from its construction")

    # ---- 6 the deciding block
    D = S.D = read_header(out["block"], "outcome.block")
    need((out["parent"] is None) == executed, "outcome_form", "parent")
    parent = None
    if not executed:
        parent = read_header(out["parent"], "outcome.parent")
        need(parent["hash"] == D["parent"], "parent_link")
    past = [r for r in lst["releases"] if int(r["validFrom"]) <= D["timestamp"]]
    force = max(past, key=lambda r: int(r["validFrom"]), default={"id": "none"})
    need(force["id"] == rel["id"], "release_not_in_force", "in force: " + force["id"])
    S.ok("block", "number %d" % D["number"])

    # ---- 7 state of the kernel
    if core["state"] is None:
        S.unver("state", "state", "the file holds no state proof")
    else:
        S.state = State(D["state"], Nodes(core["state"]["nodes"], "state"))
    ks = S.fact("kernel_state", lambda: read_kernel(S.state, kernel, leg, tx_hash, executed))
    if ks is not None:
        if ks["code"] is None:
            need(not executed, "kernel_code", "no code at the kernel address")
            ks["set"] = [unhex(x) for x in kern["launchVerifiers"]]
        else:
            code = bytearray(unhex(build["runtimeCode"]))
            for offsets, i in ((build["principalHashOffsets"], 1), (build["controlHashOffsets"], 2)):
                for o in offsets:
                    code[o:o + 32] = ids[i]
            need(keccak(bytes(code)) == ks["code"], "kernel_code", "other code")
        if executed:
            need(ks["used"] == word(1), "replay_slot_unset")
        else:
            need(ks["used"] == ZERO, "replay_slot_set", "the leg ran")
        S.ok("kernel_state", "no kernel yet" if ks["code"] is None else "code and slots")

    # ---- 8 outcome
    by_adapter = {r["adapter"]: r for r in rows}
    row = exec_tx = None
    if executed:
        need(out["reason"] is None and out["epochs"] == [] and out["predecessor"] is None and out["event"] is not None, "outcome_form", "executed")
        need(auth["status"] != "not_proven_on_chain", "authorization_status", "a verifier accepted an executed leg")
        row, exec_tx = check_executed(out, leg, kernel, tx_hash, leaf, chain, D, ks, by_adapter, proven)
        S.ok("outcome", "executed")
    else:
        need(out["reason"] is not None, "outcome_form", "not executed")
        need((out["event"] is not None) == (out["reason"] == "epoch_moved"), "outcome_form", "event")
        check_not_executed(out, leg, kernel, ks, D, parent, kern["principalUrl"], S)
        S.ok("outcome", "not executed: " + out["reason"])

    # ---- 9 adapter, anchor, light client
    chosen = None
    if not executed and ks is not None:
        chosen = ks["set"]
        if out["reason"] == "epoch_moved":  # the CONTROL at D may have changed the set: take the one before it
            chosen = S.fact("verifier_set", lambda: set_before(S, parent, kernel, leg, kern))
    if chosen is not None:
        unknown = False
        members = any(unhex(r["adapter"]) in chosen for r in rows)
        need(members == (auth["status"] != "verifier_not_in_release"), "authorization_status",
             "the kernel had %s release adapter" % ("a" if members else "no"))
        for r in rows:
            if unhex(r["adapter"]) in chosen:
                got = S.fact("anchor_state", lambda: read_record(S.state, r, tx_hash, False))
                unknown = unknown or got is None
                if got is not None and got["exists"]:
                    row = r
                    break
        if not unknown:
            need((row is not None) == proven, "authorization_status", "the anchors say " + ("proven" if row else "not proven"))
    if ks is not None and any(v != bytes(20) and tohex(v) not in by_adapter for v in ks["set"]):
        S.trust.append("kernel_other_verifiers")
    claimed = (auth["adapter"], auth["anchor"], auth["lightClient"])
    if proven:
        need(None not in claimed and auth["event"] is not None and auth["accumulateReceipt"] is None, "authorization_form")
        need(claimed[0] in by_adapter, "adapter_not_in_release", claimed[0])
        mine = by_adapter[claimed[0]]
        need(claimed[1] == mine["anchor"], "anchor_not_in_release", claimed[1])
        need(claimed[2] == mine["lightClient"], "light_client_not_in_release", claimed[2])
        need(row is None or row is mine, "canonical_choice", "another release adapter decides")
        check_proven(auth, leg, mine, tx_hash, entry_hash, ids[leg["kind"]], principal, chain, D, S)
    else:
        need(claimed == (None, None, None) and auth["event"] is None and auth["steps"] == [] and auth["accumulateReceipt"] is not None,
             "authorization_form")
        check_receipt(auth["accumulateReceipt"], tx_hash)
        S.trust.append("accumulate_not_proven")
        if auth["status"] == "verifier_not_in_release":
            S.trust.append("verifier_not_in_release")
            S.ok("authorization", "not judged: the kernel's verifier is not in this release")
        else:
            S.ok("authorization", "not proven on this chain at or before the deciding block")

    # ---- 14 nodes
    if S.state is not None and not S.unverifiable:
        need(S.state.nodes.all_used(), "node_unused", "state")

    # ---- 15 effects
    if not executed:
        S.effects = {"declaration": None, "verdict": "not_executed", "which": None, "why": "the leg can no longer run"}
    elif rel["effectAsserter"] is None:
        S.effects = {"declaration": None, "verdict": "no_effect_declared", "which": None, "why": "this release has no effect format"}
    else:
        S.unver("effects", "effects_format", "this version cannot read effect declarations")
    S.outcome = {"authorization": auth["status"], "leaf": tohex(leaf), "reason": out["reason"], "status": out["status"],
                 "block": {"hash": tohex(D["hash"]), "number": str(D["number"]), "timestamp": str(D["timestamp"])},
                 "transaction": None if exec_tx is None else tohex(exec_tx)}


def read_kernel(st, kernel, leg, tx_hash, executed):
    a = st.account(kernel)
    used = lambda kind, h: st.slot(a, keccak(keccak(word(kind) + h) + word(12)))
    ks = {"code": None if a is None or a["code"] == NO_CODE else a["code"], "epoch": st.slot(a, 1), "used": used(leg["kind"], tx_hash), "set": []}
    if not executed or ks["epoch"] == leg["epoch"]:
        ks["set"] = [st.slot(a, i)[12:] for i in range(2, 6)]
    if not executed and leg["afterTx"] != ZERO:
        ks["after"] = used(1, leg["afterTx"])
    return ks


def set_before(S, parent, kernel, leg, kern):
    """the verifier set during the leg's epoch, which ended in D: the set in the state of D's parent"""
    st = State(parent["state"], S.state.nodes)
    a = st.account(kernel)
    none = a is None or a["code"] == NO_CODE
    if (ZERO if none else st.slot(a, 1)) != leg["epoch"]:
        S.unver("verifier_set", "verifier_set", "the leg's epoch began and ended inside the deciding block")
        return None
    return [unhex(x) for x in kern["launchVerifiers"]] if none else [st.slot(a, i)[12:] for i in range(2, 6)]


def read_record(st, row, tx_hash, full):
    a = st.account(unhex(row["anchor"]))
    base = keccak(tx_hash + word(0))
    s3 = st.slot(a, plus(base, 3))
    r = {"exists": s3[7] == 1, "code": None if a is None else tohex(a["code"]), "height": int.from_bytes(s3[24:], "big"),
         "index": int.from_bytes(s3[16:24], "big"), "flags": int.from_bytes(s3[12:16], "big"), "executor": int.from_bytes(s3[8:12], "big")}
    if full:
        r["account"], r["commitment"], r["accountId"] = [st.slot(a, plus(base, i)) for i in range(3)]
    return r


def check_receipt(r, h):
    for e in r["entries"]:
        x = unhex(e["hash"])
        h = sha256(h + x) if e["right"] else sha256(x + h)
    need(tohex(h) == r["anchor"], "accumulate_receipt")


def check_executed(out, leg, kernel, tx_hash, leaf, chain, D, ks, by_adapter, proven):
    need(out["event"]["header"] == out["block"], "event_block")
    _, t, logs = inclusion(out["event"], "outcome.event")
    log = logs[out["event"]["logIndex"]]
    need(log["address"] == kernel, "executed_log", "address")
    need(log["topics"][:1] == [T_EXECUTED if leg["kind"] == 1 else T_CONTROL] and len(log["topics"]) == 3, "executed_log", "event")
    need(log["topics"][1] == tx_hash, "executed_log", "transaction hash")
    need(log["data"][:32] == leaf, "executed_log", "leaf")
    need(t["chainId"] in (None, chain), "transaction_chain")
    need(leg["notBefore"] <= D["timestamp"] <= leg["notAfter"], "window_rule")
    adapter = tohex(log["topics"][2][12:])
    need((adapter in by_adapter) == proven, "authorization_status", "the leg ran through " + adapter)
    if ks is not None and ks["epoch"] == leg["epoch"]:
        need(unhex(adapter) in ks["set"], "adapter_not_in_kernel", adapter)
    return by_adapter.get(adapter), t["hash"]


def check_not_executed(out, leg, kernel, ks, D, parent, principal_url, S):
    history = [ZERO]
    for x in out["epochs"]:
        history.append(keccak(history[-1] + unhex(x["salt"]) + unhex(x["txHash"])))
    if ks is not None:
        need(ks["epoch"] == history[-1], "epoch_history", "the history ends at another epoch")
    t, p, end = D["timestamp"], parent["timestamp"], leg["notAfter"]
    moved = leg["epoch"] in history[:-1]
    pred_end = None
    if out["predecessor"] is not None:
        need(leg["afterTx"] != ZERO, "predecessor_form", "the leg has no predecessor")
        try:
            h, principal, items, _ = decode_transaction(unhex(out["predecessor"]["transaction"]))
            legs = decode_index(items[0])
        except (ValueError, IndexError) as x:
            raise Refused("predecessor_form", str(x))
        need(h == leg["afterTx"], "predecessor_form", "another transaction")
        check_receipt(out["predecessor"]["accumulateReceipt"], h)
        hit = [x for x in legs if (x["chainId"], x["kernel"], x["kind"]) == (leg["chainId"], kernel, 1)]
        need(principal == principal_url and hit, "predecessor_form", "it does not qualify")
        pred_end = hit[0]["notAfter"]
    if leg["afterTx"] != ZERO:
        S.trust.append("predecessor_unproven")
    dead = pred_end is not None and (ks is None or ks["after"] == ZERO)
    if out["reason"] == "epoch_moved":
        need(moved, "outcome_reason", "the kernel did not leave the leg's epoch")
        need(out["event"]["header"] == out["block"], "event_block", "control")
        _, tx, logs = inclusion(out["event"], "outcome.event")
        log = logs[out["event"]["logIndex"]]
        need(log["address"] == kernel and log["topics"][:1] == [T_CONTROL] and len(log["data"]) == 64, "control_log", "event")
        need(log["data"][32:] == history[history.index(leg["epoch"]) + 1], "control_log", "it did not end the leg's epoch")
        need(tx["chainId"] in (None, leg["chainId"]), "transaction_chain", "control")
        need(end >= p, "canonical_choice", "the window closed in an earlier block")
        need(not (dead and pred_end < p), "canonical_choice", "the predecessor died in an earlier block")
        return
    need(not moved, "canonical_choice", "the epoch moved at or before this block")
    if out["reason"] == "after_tx_unused":
        need(pred_end is not None, "outcome_reason", "no qualifying predecessor")
        need(dead, "outcome_reason", "the predecessor ran")
        need(p <= pred_end < t, "outcome_reason", "not the first block past the predecessor's window")
        need(end >= p, "canonical_choice", "the window closed in an earlier block")
    else:
        need(p <= end < t, "outcome_reason", "not the first block past the window")
        need(not (dead and pred_end < t), "canonical_choice", "the predecessor died at or before this block")


def check_proven(auth, leg, row, tx_hash, entry_hash, account_id, principal, chain, D, S):
    anchor = unhex(row["anchor"])
    rec = S.fact("anchor_state", lambda: read_record(S.state, row, tx_hash, True))
    if rec is not None:
        need(rec["code"] == row["anchorCodeHash"], "anchor_code")
    # ---- 10 the event of the first proof
    h, tx, logs = inclusion(auth["event"], "authorization.event")
    need(h["number"] < D["number"] or h["hash"] == D["hash"], "intent_proven_log", "after the deciding block")
    i = auth["event"]["logIndex"]
    log = logs[i]
    need(log["address"] == anchor and log["topics"][:1] == [T_PROVEN] and len(log["topics"]) == 3 and len(log["data"]) == 160,
         "intent_proven_log", "event")
    need(log["topics"][1] == tx_hash, "intent_proven_log", "transaction hash")
    nxt = logs[i + 1] if i + 1 < len(logs) else {"address": b"", "topics": [], "data": b""}
    need(nxt["address"] == anchor and nxt["topics"] == [T_LEDGER, tx_hash] and len(nxt["data"]) == 128, "intent_proven_log", "not the first proof")
    need(tx["chainId"] in (None, chain), "transaction_chain", "proof")
    d, g = words(log["data"]), words(nxt["data"])
    call = direct_args(tx, anchor, (SEL_PROVE,), 608)
    heights = [int.from_bytes(x, "big") for x in (d[1], g[0], g[2])]
    want = set(heights)
    for s in auth["steps"]:
        if s["kind"] == "wrapped":
            want |= {int(s["from"]), int(s["to"])}
    lc = S.fact("header_state", lambda: read_headers(S.state, row, want))
    if lc is not None:
        need(lc.pop("code") == row["lightClientCodeHash"], "light_client_code")
        for x in heights:
            need(lc[x] is not None, "header_anchored", "the light client has no header %d" % x)
    if call is not None:
        pv = words(call[0])
        said = [(3, d[1]), (7, log["topics"][2]), (9, d[0]), (10, d[2]), (11, d[4]), (12, d[3]), (15, g[1]), (16, g[0]), (17, g[3]),
                (18, g[2])]
        need(all(pv[k] == v for k, v in said), "intent_proven_log", "the event differs from the statement")
    else:
        pv = [STATEMENT_4, word(4), unhex(row["chainIdHash"]), d[1], None if lc is None else lc[heights[0]][0], word(chain), word(anchor),
              log["topics"][2], log["topics"][1], d[0], d[2], d[4], d[3], ZERO, None if rec is None else rec["accountId"], g[1], g[0], g[3], g[2]]
        S.trust.append("proof_checked_by_contract")
    if rec is not None:
        n = [None if x is None else int.from_bytes(x, "big") for x in pv]
        need(rec["exists"], "anchor_record", "none")
        need((rec["account"], rec["commitment"], rec["accountId"]) == (pv[7], pv[9], pv[14]), "anchor_record", "account or commitment")
        need((rec["height"], rec["index"], rec["executor"]) == (n[3], n[10], n[11]), "anchor_record", "height, index or executor")
        need(rec["flags"] & n[12] == n[12] and (rec["flags"] ^ n[12]) & ~17 == 0, "anchor_record", "flags")
    S.ok("authorization", "wrapped" if call is None else "direct")
    # ---- 11 the statement, 12 the proofs
    check_statement(pv, row, chain, principal, account_id, tx_hash, entry_hash)
    S.ok("statement", "P_intent version 4")
    if call is not None:
        both_stacks(unhex(row["intentProgramA"]), unhex(row["intentProgramB"]), call[0], call[1], call[2], "intent")
        S.ok("groth16", "both stacks")
    # ---- 13 headers
    check_headers(auth["steps"], row, heights, (pv[4], pv[15], pv[17]), lc, leg, S)


def read_headers(st, row, want):
    a = st.account(unhex(row["lightClient"]))
    out = {"code": None if a is None else tohex(a["code"])}
    for x in sorted(want):
        b = keccak(word(x) + word(3))
        s = [st.slot(a, plus(b, j)) for j in range(3)]
        out[x] = None if s[0] == ZERO else (s[0], s[1], int.from_bytes(s[2][24:], "big"), int.from_bytes(s[2][20:24], "big"))
    return out


def check_headers(steps, row, heights, hashes, lc, leg, S):
    cp = row["checkpoint"]
    known = {int(cp["height"]): (unhex(cp["headerHash"]), unhex(cp["nextValsHash"]), int(cp["timeSeconds"]), int(cp["timeNanos"]))}
    back, last = {}, 0
    need(len(steps) <= MAX_STEPS, "too_large", "steps")
    for s in steps:
        a, b = int(s["from"]), int(s["to"])
        need(b > last, "step_order")
        need(a in known and b not in known, "step_chain_gap", "no stored header %d" % a)
        back[b], last = a, b
        if s["kind"] == "direct":
            known[b] = check_step(s, row, known[a])
            continue
        S.trust.append("header_checked_by_contract")
        known[b] = None
        if lc is not None:
            need(lc[b] is not None, "header_anchored", "the light client has no header %d" % b)
            need(known[a] is None or lc[a] == known[a], "header_fork", "height %d" % a)
            known[b] = lc[b]
    reached, missing = set(), False
    for x in heights:
        if x not in known:
            S.unver("headers", "header_full", "no step reaches header %d" % x)
            missing = True
        while x in back and x not in reached:
            reached.add(x)
            x = back[x]
    need(missing or len(reached) == len(steps), "step_unneeded")
    for x, want in zip(heights, hashes, strict=True):
        full, anchored = known.get(x), None if lc is None else lc[x]
        need(full is None or anchored is None or full == anchored, "header_fork", "height %d" % x)
        for got in (full, anchored):
            need(got is None or want is None or got[0] == want, "header_hash", "height %d" % x)
    base = known.get(heights[0]) or (None if lc is None else lc[heights[0]])
    if base is not None:
        need(leg["notAfter"] <= base[2] + WEEK, "time_rule")
    if not missing:
        S.ok("headers", "%d steps from the checkpoint" % len(steps))


def check_statement(pv, row, chain, principal, account_id, tx_hash, entry_hash):
    n = [None if x is None else int.from_bytes(x, "big") for x in pv]
    need(pv[0] not in OLD_STATEMENTS, "statement_version")
    need(pv[0] == STATEMENT_4, "statement_id")
    need(n[1] == 4, "guest_version", str(n[1]))
    need(tohex(pv[2]) == row["chainIdHash"], "chain_id_hash")
    need(int(row["minHeaderHeight"]) <= n[3] <= U64, "header_height", str(n[3]))
    need(n[5] == chain, "statement_chain", str(n[5]))
    need(pv[6] == word(unhex(row["anchor"])), "statement_anchor")
    need(pv[7] == sha256(principal.encode()), "statement_account", "word 7")
    need(pv[8] == tx_hash, "statement_tx")
    need(pv[9] == entry_hash, "leaf_mismatch", "entry hash")
    need(n[10] <= U64, "statement_range", "word 10")
    need(n[11] in row["allowedExecutorVersions"], "executor_version", str(n[11]))
    need(n[12] & ~KNOWN_FLAGS == 0, "flags_unknown", str(n[12]))
    must = row["requiredFlags"] | KERNEL_FLAGS
    need(n[12] & must == must, "flags_required", str(n[12]))
    need(n[13] == 0, "statement_range", "word 13")
    need(pv[14] is None or pv[14] == account_id, "statement_account", "word 14")
    need(n[16] <= U64 and n[18] <= U64, "header_height", "ledger headers")


def check_step(s, row, start):
    raw = unhex(s["publicValues"])
    agg = len(raw) == 480 and row["aggProgramA"] is not None
    need(agg or len(raw) == 512, "public_values_length", "step")
    w = words(raw)
    n = [int.from_bytes(x, "big") for x in w]
    need(w[0] == (AGG_1 if agg else STEP_3), "step_statement", "statement")
    need(n[1] == (1 if agg else 3), "step_statement", "version")
    need(tohex(w[2]) == row["chainIdHash"], "chain_id_hash", "step")
    need((n[3], n[8]) == (int(s["from"]), int(s["to"])), "step_statement", "heights")
    need(start is None or (w[4], w[5], n[6], n[7]) == start, "step_statement", "it does not start at the stored header")
    need(n[8] > n[3], "step_statement", "height")
    need((n[11], n[12]) > (n[6], n[7]) and n[11] <= U64 and n[12] < 10 ** 9, "step_statement", "time")
    need(agg or n[15] >= 1, "step_statement", "item count")
    need((s["programA"], s["programB"]) == ((row["aggProgramA"], row["aggProgramB"]) if agg else (row["stepProgramA"], row["stepProgramB"])), "program_id", "step")
    both_stacks(unhex(s["programA"]), unhex(s["programB"]), raw, s["proofA"] and unhex(s["proofA"]), s["proofB"] and unhex(s["proofB"]), "step")
    return (w[9], w[10], n[11], n[12])


def verify(raw, lst, trusted_block=None, require=(), release_source="embedded", finality=None):
    """raw: bytes of a core or of a zkev-file/1. finality(evidence, chainId, number, hash, level) -> None, or why it is refused."""
    S = Session()
    core_raw, level, basis = raw, 1, "none"
    verdict, reason, detail = "verified", None, None
    try:
        v = parse(raw)
        adds = []
        if v.get("format") == "zkev-file/1":
            need(set(v) == {"additions", "core", "format"} and isinstance(v["additions"], list) and isinstance(v["core"], dict), "format", "container")
            adds, v = v["additions"], v["core"]
            core_raw = canonical(v)
        shape(v, CORE)
        S.ok("format", "%d bytes" % len(core_raw))
        last = ("", 0)
        for a in adds:
            need(isinstance(a, dict) and isinstance(a.get("kind"), str), "format", "addition")
            need(a["kind"] == "finality", "addition_unknown", a["kind"][:40])
            shape(a, ADDITION, "addition")
            need(unhex(a["core"]) == sha256(core_raw), "addition_core")
            need((a["kind"], a["level"]) > last, "format", "additions are not in order")
            last = (a["kind"], a["level"])
        verify_core(v, lst, S)
        chain = int(v["leg"]["chainId"])
        # ---- 16 additions
        for a in adds:
            need(a["level"] in (2, 3), "finality_invalid", "level")
            bad = "no finality module here" if finality is None else finality(unhex(a["evidence"]), chain, S.D["number"], S.D["hash"], a["level"])
            need(bad is None, "finality_invalid", str(bad))
            level, basis = a["level"], "finality"
        # ---- 17 the block
        if trusted_block is not None:
            need(trusted_block == (chain, S.D["hash"]), "block_authentication", "the caller's block is another one")
            basis = "caller" if basis == "none" else basis
            S.trust += ["block_from_caller"] if basis == "caller" else []
        if basis == "none":
            S.unver("block_authentication", "block_authentication", "nothing shows that this block is on the chain")
        for r in require:
            if r == "authority":
                S.unver("require", "authority", "the file does not show who approved")
            elif r not in ("finality:2", "finality:3"):
                raise ValueError("unknown requirement " + r)
            elif level < int(r[-1]):
                S.unver("require", "finality_level", "level %d, asked for %s" % (level, r[-1]))
        if S.unverifiable:
            verdict, (reason, detail) = "unverifiable", S.unverifiable[0]
    except Refused as e:
        verdict, reason, detail = "refused", e.reason, e.detail
        S.checks.append({"id": reason, "verdict": "refused", "reason": reason, "detail": detail})
    facts = verdict != "refused" and all(r in ONLY_WEAKER for r, _ in S.unverifiable)
    if not facts:
        S.actionKey = S.outcome = S.effects = None
    return {"verdict": verdict, "reason": reason, "detail": detail, "evidenceHash": tohex(sha256(core_raw)), "evidenceSize": str(len(core_raw)),
            "release": None if S.release is None else dict(S.release, source=release_source), "actionKey": S.actionKey, "outcome": S.outcome,
            "effects": S.effects, "block": {"basis": basis, "level": level} if facts else {"basis": "none", "level": 1}, "approvers": "not_shown",
            "checks": S.checks, "trust": sorted(set(S.trust)), "summary": summary(verdict, reason, detail, S)}


TRUST = {
    "accumulate_consensus": "Accumulate's own validators, for what is on Accumulate.",
    "release_list": "The release list in this verifier: the addresses, programs and checkpoints CERTEN published.",
    "target_chain_consensus": "The target chain's consensus.",
    "block_from_caller": "You gave the block hash. This answer is only as good as your source for it.",
    "kernel_other_verifiers": "The account also accepts a verifier that is not in the release list. That party can move it too.",
    "proof_checked_by_contract": "The zero-knowledge proof of the intent is not in a form that can be checked here. The anchor contract checked it.",
    "header_checked_by_contract": "One or more Accumulate headers were checked by the light client contract, not here.",
    "accumulate_not_proven": "Nothing in the file proves that Accumulate holds this transaction. The outcome does not depend on it.",
    "verifier_not_in_release": "The account's verifier for this leg is not in the release list. The outcome is proven. Who authorised it is not.",
    "predecessor_unproven": "Whether the earlier transaction landed in time is not proven. It can only change which true reason is named.",
}


def summary(verdict, reason, detail, S):
    if verdict == "refused":
        return ["Refused: %s. %s" % (reason, detail)]
    s, k, o = [], S.actionKey, S.outcome
    if verdict == "verified":
        did = "ran" if o["status"] == "executed" else "did not run and can no longer run (%s)" % o["reason"]
        s = ["Leg %d of Accumulate transaction %s %s on account %s, chain %s." % (k["legIndex"], k["txHash"], did, k["kernel"], k["chainId"]),
             "Deciding block: %s." % o["block"]["number"]]
    else:
        s = ["Not established: %s. %s" % (reason, detail)]
    return s + ["Who approved is not shown."] + ["Trusted: " + TRUST[t] for t in sorted(set(S.trust))]


def main(argv):
    path, lst, block, req = None, os.path.join(HERE, "..", "..", "spec", "release-list.json"), None, []
    it = iter(argv)
    for a in it:
        if a == "--release-list":
            lst = next(it)
        elif a == "--trusted-block":
            c, h = next(it).split(":")
            block = (int(c), unhex(h))
        elif a == "--require":
            req.append(next(it))
        else:
            path = a
    r = verify(open(path, "rb").read(), json.load(open(lst)), block, req)
    print(json.dumps(r, indent=1, sort_keys=True))
    return {"verified": 0, "refused": 1, "unverifiable": 2}[r["verdict"]]


if __name__ == "__main__":
    try:
        code = main(sys.argv[1:])
    except Exception as e:  # never an answer
        print("no answer: %s: %s" % (type(e).__name__, e), file=sys.stderr)
        code = 3
    sys.exit(code)
