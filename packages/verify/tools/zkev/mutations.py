"""The mutations of the zkev/1 vectors, each with the verdict and the reason expected by hand from spec/ZKEV1.md.

A mutation either changes bytes and leaves the rest, or is a forgery that agrees with itself: the block, the receipt and the state are
rebuilt around the change, as an attacker would. Those are judged with the forged block as the trusted block, so that the check under
test is reached and not only the block authentication.
"""
import copy, gzip, json, os

from zkev_lib import *  # noqa: F403
import build_sim as sim, zkev_ref as ref

E, K, X, WR, PAD = "executed-cfdc0555", "executed-control-cff7de37", "executed-27a6f15d", "executed-wrapped-cfdc0555", "executed-padded-proof-cfdc0555"
FV, NR, ND = "executed-verifier-not-in-release-synthetic", "not-executed-adapter-removed-at-the-end-cfdc0555", "not-executed-adapter-added-at-the-end-synthetic"
NW, NP, NE = "not-executed-window-cfdc0555", "not-executed-window-not-proven-cfdc0555", "not-executed-epoch-moved-cfdc0555"
NA, NQ, NV = "not-executed-after-tx-synthetic", "not-executed-window-after-tx-ran-synthetic", "not-executed-window-epoch-never-synthetic"
ES = "executed-with-state-cfdc0555"  # refused: a leg that ran takes no state
NWW = "not-executed-window-wrapped-cfdc0555"
WS, NWS = "executed-wrapped-step-cfdc0555", "not-executed-window-wrapped-step-cfdc0555"
NSW, NSA, NRA = "not-executed-state-after-a-swap-synthetic", "not-executed-window-after-a-swap-synthetic", "not-executed-window-removed-and-added-synthetic"
NHC, NUC, NUR = "not-executed-control-hash-used-again-synthetic", "not-executed-hash-used-by-a-control-synthetic", "not-executed-control-hash-used-by-a-run-synthetic"
NWL, NPL, NPB = "not-executed-window-later-state-cfdc0555", "not-executed-proven-after-the-block-cfdc0555", "not-executed-proven-in-the-block-cfdc0555"
NAL, NQL, NQD = "not-executed-after-tx-ran-later-synthetic", "not-executed-window-after-tx-ran-later-state-synthetic", "not-executed-window-after-tx-ran-in-the-block-later-state-synthetic"
NH = "not-executed-hash-used-again-synthetic"
NSL, NCB = "not-executed-state-long-after-synthetic", "not-executed-state-in-the-block-of-a-control-synthetic"
N2, NC, NM = "not-executed-window-second-leg-synthetic", "not-executed-kernel-created-late-synthetic", "not-executed-epoch-moved-synthetic"
NS, NB, NI = "not-executed-window-not-proven-synthetic", "not-executed-before-the-leg-synthetic", "not-executed-epoch-inside-a-block-synthetic"
NL, NO, NX = "not-executed-after-tx-later-epoch-synthetic", "not-executed-after-tx-other-verifier-synthetic", "not-executed-epoch-window-tie-cfdc0555"
OTHER = "0x" + "a7" * 20


def release_lists(lst):
    """the real list, and lists that differ in one value: each names its first release again, with another hash"""
    out = {"release": lst}

    def variant(name, f):
        v = copy.deepcopy(lst)
        rows = [r for r in v["releases"][0]["deployments"] if r["chainId"] == "84532"]
        f(v["releases"][0], rows[0])
        out[name] = v
    variant("executor-8", lambda r, d: d.update(allowedExecutorVersions=[8]))
    variant("executor-10", lambda r, d: d.update(allowedExecutorVersions=[10]))
    variant("min-height", lambda r, d: d.update(minHeaderHeight="19210665"))
    variant("no-aggregate", lambda r, d: d.update(aggProgramA=None, aggProgramB=None))
    variant("adapter-other-code", lambda r, d: d.update(adapterCodeHash="0x" + "11" * 32))

    def three(v):
        old = copy.deepcopy(v["releases"][0])
        old.update(id="before", validFrom="1")
        for d in old["deployments"]:
            d.update(adapter=OTHER, anchor="0x" + "a8" * 20)
        v["releases"].insert(0, old)
        return v
    variant("effect-asserter", lambda r, d: r.update(effectAsserter={"address": OTHER}))
    bvn2 = next(r for r in lst["releases"][1]["deployments"] if r["partition"] == "DevNet.BVN2" and r["chainId"] == "84532")
    variant("other-partition", lambda r, d: d.update(chainIdHash=bvn2["chainIdHash"], checkpoint=bvn2["checkpoint"], partition=bvn2["partition"]))
    variant("other-checkpoint", lambda r, d: d["checkpoint"].update(headerHash="0x" + "11" * 32))

    variant("early-checkpoint", lambda r, d: d["checkpoint"].update(timeSeconds="1"))
    variant("starts-later", lambda r, d: r.update(validFrom="1797000000"))  # after the blocks of the first positives

    def variant_order(name, start):
        """the second release stands first in the list"""
        variant(name, lambda r, d: r.update(validFrom=start))
        out[name]["releases"].reverse()
    variant_order("other-order", lst["releases"][0]["validFrom"])
    variant_order("other-order-starts-later", "1797000000")

    def second(r, d):
        r["deployments"].insert(0, dict(d, adapter=OTHER, anchor="0x" + "a8" * 20))
    variant("second-adapter", second)
    kt = next(json.loads(gzip.open(f).read()) for f in [os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources", "cores", E + ".json.gz")])["kernel"]

    def launch_adapter(r, d):  # the first verifier of the test kernel, as if it were an older adapter in front of ours
        r["deployments"].insert(0, dict(d, adapter=kt["launchVerifiers"][0], adapterCodeHash=kt["launchCodeHashes"][0]))
    variant("launch-adapter-listed", launch_adapter)
    out["three-releases"] = three(copy.deepcopy(lst))
    return out


def put(path, value):
    def f(c):
        at = c
        for k in path[:-1]:
            at = at[k]
        at[path[-1]] = value(at[path[-1]]) if callable(value) else value
    return f


def flip(at, bit=1):
    def f(h):
        b = bytearray(unhex(h))
        b[at] ^= bit
        return tohex(bytes(b))
    return f


def core_vectors(bases, add, Core, lst):
    files, bases = bases, {n: sim.view(b) for n, b in bases.items()}

    def mut(name, base, f, *expect, **kw):
        c = Core(bases[base])
        out = f(c)
        add("%s/%s" % (base, name), base, out if isinstance(out, bytes) else c, expect, **kw)

    def js(name, base, path, value, *expect, **kw):
        mut(name, base, lambda c: put(path, value)(c.c), *expect, **kw)

    R = "refused"
    A, O = "authorization", "outcome"
    raw = lambda f: lambda c: f(canonical(c.out()))
    row = next(r for r in lst["releases"][0]["deployments"] if r["chainId"] == "84532")
    anchor, lc = unhex(row["anchor"]), unhex(row["lightClient"])
    kernel = unhex(bases[E]["leg"]["kernel"])
    tx_of = lambda c: unhex(c["intent"]["transaction"])
    cf, a6 = tx_of(bases[E]), tx_of(bases[X])
    cf_hash = unhex(bases[E]["leg"]["txHash"])
    leg = decode_index(decode_transaction(cf)[2][0])[0]
    principal, control = bases[E]["kernel"]["principalUrl"], bases[E]["kernel"]["controlUrl"]

    # ---------------------------------------------------------------- 2.1, 2.2 the bytes
    mut("format-space", E, raw(lambda b: b.replace(b'":', b'": ', 1)), R, "format")
    mut("format-newline", E, raw(lambda b: b + b"\n"), R, "format")
    mut("format-truncated", E, raw(lambda b: b[:-1]), R, "format")
    mut("format-duplicate-key", E, raw(lambda b: b.replace(b'"format":"zkev/1"', b'"format":"zkev/1","format":"zkev/1"')), R, "format")
    mut("format-key-order", E, lambda c: json.dumps(dict(reversed(c.out().items())), separators=(",", ":")).encode(), R, "format")
    mut("format-escape", E, raw(lambda b: b.replace(b"acc://", b"acc:\\/\\/", 1)), R, "format")
    mut("format-float", E, raw(lambda b: b.replace(b'"kind":1', b'"kind":1.0', 1)), R, "format")
    mut("format-not-ascii", E, raw(lambda b: b.replace(b"zkev/1", "zkév/1".encode(), 1)), R, "format")
    mut("format-array", E, lambda c: b"[]", R, "format")
    js("format-version", E, ["format"], "zkev/2", R, "format")
    mut("unknown-key", E, lambda c: c.c.update(note="x"), R, "format")
    mut("unknown-key-in-leg", E, lambda c: c.c["leg"].update(status="ok"), R, "format")
    mut("missing-key", E, lambda c: c.c.pop("kernel") and None, R, "format")
    js("hex-upper-case", E, ["leg", "kernel"], lambda h: "0x" + h[2:].upper(), R, "format")
    js("hex-odd", E, ["intent", "transaction"], lambda h: h + "0", R, "format")
    js("number-as-string", E, ["leg", "kind"], "1", R, "format")
    js("string-as-number", E, ["leg", "chainId"], 84532, R, "format")
    js("leading-zero", E, ["leg", "chainId"], "084532", R, "format")
    js("boolean-kind", E, ["leg", "kind"], True, R, "format")
    js("kind-3", E, ["leg", "kind"], 3, R, "format")
    js("null-hash", E, ["leg", "txHash"], None, R, "format")
    js("status-refused", NP, [O, "status"], "refused", R, "format")
    js("reason-unknown", NP, [O, "reason"], "refused", R, "format")
    S = [A, "steps", "updates", "rest"]
    js("step-kind-unknown", E, S + [0, "kind"], "trusted", R, "format")
    js("step-leading-zero", E, S + [0, "from"], lambda x: "0" + x, R, "format")
    js("step-hex-upper-case", E, S + [0, "programA"], lambda h: "0x" + h[2:].upper(), R, "format")
    js("step-nanoseconds-too-many", WS, S + [6, "nanos"], 10 ** 9, R, "format")
    js("step-wrapped-with-a-proof", WS, S + [6], lambda s: dict(s, proofA="0x"), R, "format")
    js("event-not-object", E, [O, "event"], [], R, "format")
    js("steps-not-array", E, [A, "steps", "updates", "segments"], {}, R, "format")
    js("state-nodes-order", NW, ["state", "nodes"], lambda x: [x[1], x[0]] + x[2:], R, "format")
    js("state-nodes-repeat", NW, ["state", "nodes"], lambda x: [x[0]] + x, R, "format")
    js("event-nodes-order", K, [O, "event", "nodes"], lambda x: x[::-1], R, "format")
    js("node-of-65537-bytes", NW, ["state", "nodes"], lambda x: ["0x" + "00" * 65537], "unverifiable", "state")  # no limit for one node
    js("nodes-too-many", NP, ["state", "nodes"], ["0x00"] * 8193, "unverifiable", "too_large")

    # ---------------------------------------------------------------- 5 the release
    js("release-unknown", E, ["release", "id"], "testnet-2026-12-10", R, "release_unknown")
    js("release-hash", E, ["release", "sha256"], flip(0), R, "release_unknown")
    second = {"id": lst["releases"][1]["id"], "sha256": tohex(sha256(canonical(lst["releases"][1])))}
    js("release-not-yet-in-force", E, ["release"], second, R, "release_not_in_force")
    js("chain-mainnet", E, ["leg", "chainId"], "1", R, "chain_not_in_release")
    lists = release_lists(lst)

    def other(name, base, vname, *expect, f=None):
        def g(c):
            c.c["release"]["sha256"] = tohex(sha256(canonical(next(r for r in lists[vname]["releases"] if r["id"] == c.c["release"]["id"]))))
            if f:
                f(c)
        mut(name, base, g, *expect, release=vname)
    other("executor-8-only", E, "executor-8", R, "executor_version")
    other("executor-10-only", E, "executor-10", R, "executor_version")
    other("stale-header", E, "min-height", R, "header_height")
    other("effect-asserter-named", E, "effect-asserter", "unverifiable", "effects_format")
    other("header-of-another-partition", E, "other-partition", R, "chain_id_hash")
    other("checkpoint-of-another-chain", E, "other-checkpoint", R, "step_statement")
    other("aggregate-not-deployed", E, "no-aggregate", R, "public_values_length",
          f=lambda c: put(S + [0, "publicValues"], lambda h: h[:2 + 960])(c.c))

    other("another-release-adapter-shown", E, "second-adapter", R, "canonical_choice",
          f=lambda c: c.c["authorization"].update(adapter=OTHER, anchor="0x" + "a8" * 20))
    other("second-adapter-not-in-the-kernel", NW, "second-adapter", "verified", None)

    # ---------------------------------------------------------------- 7.1 the intent and the leg
    js("intent-bit", E, ["intent", "transaction"], flip(60), R, "intent_mismatch")
    js("intent-payload-bit", E, ["intent", "transaction"], flip(-1), R, "intent_mismatch")
    js("intent-truncated", E, ["intent", "transaction"], lambda h: h[:-2], R, "intent_encoding")
    js("intent-appended", E, ["intent", "transaction"], lambda h: h + "00", R, "intent_encoding")
    js("intent-empty", E, ["intent", "transaction"], "0x", R, "intent_encoding")
    js("intent-of-another-leg", E, ["intent", "transaction"], tohex(a6), R, "intent_mismatch")
    js("leg-hash", E, ["leg", "txHash"], flip(31), R, "intent_mismatch")
    js("leg-kernel", E, ["leg", "kernel"], flip(19), R, "leg_mismatch")
    js("leg-kind", E, ["leg", "kind"], 2, R, "leg_mismatch")
    js("leg-index", E, ["leg", "legIndex"], 1, R, "leg_mismatch")
    js("leg-index-of-sibling", N2, ["leg", "legIndex"], 0, R, "leg_mismatch")
    js("leg-chain", E, ["leg", "chainId"], "421614", R, "leg_mismatch")

    def intent(tx, then=None):
        def f(c):
            c.c["intent"]["transaction"] = tohex(tx)
            c.c["leg"]["txHash"] = tohex(decode_transaction(tx)[0])
            if then:
                then(c)
        return f

    def made(label, legs, items=None, index=None, who=principal, keep=False):
        out = []
        for i, g in enumerate(legs):
            p = (items or {}).get(i, b"zkev/1 payload %d" % i)
            if not keep:
                g["payloadHash"] = keccak(p)
            out.append(p)
        ix = sim.encode_index(legs)
        return sim.encode_transaction(who, sha256(label.encode()), "zkev/1 vector, synthetic", [index(ix) if index else ix] + out)
    L = lambda **k: dict(leg, **k)
    mut("index-magic", E, intent(made("a", [L()], index=lambda b: b"X" + b[1:])), R, "index_invalid")
    mut("index-version-2", E, intent(made("a", [L()], index=lambda b: b[:63] + b"\x02" + b[64:])), R, "index_invalid")
    mut("index-17-legs", E, intent(made("a", [L(chainId=i + 1) for i in range(17)])), R, "index_invalid")
    mut("index-window-8-days", E, intent(made("a", [L(notAfter=leg["notBefore"] + 8 * 86400)])), R, "index_invalid")
    mut("index-window-backwards", E, intent(made("a", [L(notAfter=leg["notBefore"] - 1)])), R, "index_invalid")
    mut("index-kernel-twice", E, intent(made("a", [L(), L()])), R, "index_invalid")
    mut("index-control-not-alone", E, intent(made("a", [L(), L(chainId=1, kind=2)])), R, "index_invalid")
    mut("index-trailing-bytes", E, intent(made("a", [L()], index=lambda b: b + b"\0")), R, "index_invalid")
    extra = lambda t: sim.encode_transaction(principal, sha256(b"x"), "", decode_transaction(t)[2] + [b"one more"])
    mut("item-without-a-leg", E, intent(extra(cf)), R, "index_invalid")
    mut("item-64-bytes", E, intent(made("a", [L()], items={0: b"\x55" * 64})), R, "item_64_bytes")
    mut("payload-not-in-index", E, intent(made("a", [L()], keep=True)), R, "leaf_mismatch")
    mut("sibling-payload-not-in-index", E, intent(made("a", [L(payloadHash=keccak(b"zkev/1 payload 0")), L(chainId=1)], keep=True)), R, "leaf_mismatch")
    mut("principal-is-control-account", E, intent(made("a", [L()], who=control)), R, "kernel_source")
    mut("principal-upper-case", E, intent(made("a", [L()], who=principal.replace("acme", "ACME"))), R, "kernel_source")
    mut("intent-header-64-bytes", E, lambda c: put(["intent", "transaction"], tohex(
        b"\x01\x40" + b"\x01\x3e" + b"acc://" + b"a" * 56 + b"\x02" + cf[cf.index(b"\x02\x8d\x05") + 1:]))(c.c), R, "intent_encoding")

    # ---------------------------------------------------------------- 7.2 the kernel
    js("control-url-other", E, ["kernel", "controlUrl"], lambda u: u + "x", R, "kernel_address")
    js("principal-url-other", E, ["kernel", "principalUrl"], lambda u: u + "x", R, "kernel_address")
    js("principal-url-upper-case", E, ["kernel", "principalUrl"], lambda u: u.replace("acme", "Acme"), R, "kernel_url")
    js("control-url-no-path", E, ["kernel", "controlUrl"], "acc://zklc-kt-79009d.acme", R, "kernel_url")
    js("launch-verifier-planted", E, ["kernel", "launchVerifiers", 0], OTHER, R, "kernel_address")
    js("launch-code-hash", E, ["kernel", "launchCodeHashes", 0], flip(0), R, "kernel_address")
    js("launch-set-longer", E, ["kernel", "launchVerifiers"], lambda x: x + [OTHER], R, "kernel_address")
    js("kernel-build-unknown", E, ["kernel", "creationHash"], flip(0), R, "kernel_build")
    js("kernel-build-other", E, ["kernel", "creationHash"], lst["releases"][0]["kernels"][0]["creationHash"], R, "kernel_address")
    mut("kernel-other-code", NW, lambda c: c.state({kernel: {"code": keccak(b"other")}}), R, "kernel_code")
    mut("kernel-no-code", NW, lambda c: c.state({kernel: {"code": keccak(b"")}}), R, "kernel_code")

    # ---------------------------------------------------------------- the deciding block
    js("block-truncated", NP, [O, "block"], lambda h: h[:-2], R, "header_rlp", block=())
    js("block-appended", NP, [O, "block"], lambda h: h + "00", R, "header_rlp", block=())
    js("parent-not-a-header", NP, [O, "parent"], "0xc0", R, "header_rlp")
    js("parent-other", NP, [O, "parent"], lambda h: bases[NE][O]["parent"], R, "parent_link")
    js("parent-missing", NP, [O, "parent"], None, R, "outcome_form")
    js("parent-for-executed", E, [O, "parent"], bases[NP][O]["parent"], R, "outcome_form")
    ts = lambda t: lambda h: h.__setitem__(11, minimal(t))
    other("block-before-any-release", E, "starts-later", "verified", None)
    other("release-second-in-the-list", E, "other-order", "verified", None)
    other("release-not-the-first-of-the-list-before-any", E, "other-order-starts-later", R, "release_not_in_force")
    mut("block-under-the-next-release", E, lambda c: c.block(ts(1797811200)), R, "release_not_in_force")
    mut("block-after-the-window", E, lambda c: c.block(ts(leg["notAfter"] + 1)), R, "window_rule")
    mut("block-before-the-window", E, lambda c: c.block(ts(leg["notBefore"] - 1)), R, "window_rule")
    mut("block-at-the-end-of-the-window", E, lambda c: c.block(ts(leg["notAfter"])), "verified", None)
    for b in (E, NP, WR):
        mut("block-not-authenticated", b, lambda c: None, "unverifiable", "block_authentication", block=())
        mut("block-other-hash", b, lambda c: None, "unverifiable", "block_authentication", block=[(84532, b"\x11" * 32)])
    mut("block-of-another-chain", E, lambda c: None, R, "block_authentication", block=[(8453, keccak(unhex(bases[E][O]["block"])))])
    state_hash = keccak(unhex(bases[NWL]["state"]["block"]))
    mut("state-of-another-chain", NWL, lambda c: None, R, "block_authentication", block=[(8453 if x == state_hash else n, x) for n, x in sim.asked(canonical(files[NWL]), lst)])
    mut("caller-knows-other-chains-too", NWL, lambda c: None, "verified", None, block=[(1, b"\x11" * 32)] + sim.asked(canonical(files[NWL]), lst) + [(8453, state_hash)])
    mut("made-up-block", WR, lambda c: c.block(ts(1796999999)), "unverifiable", "block_authentication", block=())

    # ---------------------------------------------------------------- state
    js("state-taken-away", ES, ["state"], None, "verified", None)
    js("state-missing", NP, ["state"], None, "unverifiable", "state")
    js("state-empty", NW, ["state", "nodes"], [], "unverifiable", "state")
    for i in (0, 5, 9):
        js("state-node-%d-missing" % i, NW, ["state", "nodes"], lambda x, i=i: x[:i] + x[i + 1:], "unverifiable", "state")
    js("state-node-missing", NP, ["state", "nodes"], lambda x: x[1:], "unverifiable", "state")
    nodes_with = lambda x, more: sorted(set(x + more), key=lambda y: keccak(unhex(y)))
    js("state-node-extra", NW, ["state", "nodes"], lambda x: nodes_with(x, ["0xc0"]), R, "node_unused")
    js("state-node-extra", NP, ["state", "nodes"], lambda x: nodes_with(x, ["0xc0"]), R, "node_unused")
    js("state-nodes-of-another-block", NW, ["state", "nodes"], bases[NWL]["state"]["nodes"], "unverifiable", "state")

    def garbage(c):
        c.c["state"]["nodes"] = ["0xc3010203"]
        c.block(lambda h: h.__setitem__(3, keccak(unhex("0xc3010203"))), state=True)
    mut("state-root-not-a-trie", NW, garbage, R, "state_form")
    used = lambda h, kind=1: int.from_bytes(keccak(keccak(word(kind) + h) + word(12)), "big")
    mut("used-slot-2", NW, lambda c: c.state({kernel: {used(cf_hash): word(2)}}), R, "replay_slot_set")
    mut("used-slot-zero-leaf", NW, lambda c: c.state({kernel: {used(cf_hash): word(0)}}), R, "state_form")
    rec = int.from_bytes(keccak(cf_hash + word(0)), "big")
    head = lambda h, i: int.from_bytes(keccak(word(h) + word(3)), "big") + i
    H0, H1 = 19210664, 19210663
    for i, nm in enumerate(("account", "commitment", "account-id")):
        mut("anchor-record-" + nm, NW, lambda c, i=i: c.state({anchor: {rec + i: b"\x11" * 32}}), R, "anchor_record")

    def packed(height=H0, index=None, flags=29, executor=9, exists=1):
        ev = words(open_log(bases[E], A)[1])
        index = int.from_bytes(ev[2], "big") if index is None else index
        return bytes(7) + bytes([exists]) + executor.to_bytes(4, "big") + flags.to_bytes(4, "big") + index.to_bytes(8, "big") + height.to_bytes(8, "big")
    for nm, kw in (("height", {"height": H0 + 1}), ("index", {"index": 7777}), ("executor", {"executor": 8}), ("flags", {"flags": 13}),
                   ("not-set", {"exists": 0})):
        mut("anchor-record-" + nm, NW, lambda c, kw=kw: c.state({anchor: {rec + 3: packed(**kw)}}), R, "anchor_record")
    mut("anchor-other-code", NW, lambda c: c.state({anchor: {"code": keccak(b"other")}}), R, "anchor_code")
    mut("light-client-other-code", NW, lambda c: c.state({lc: {"code": keccak(b"other")}}), R, "light_client_code")
    mut("header-fork-hash", NW, lambda c: c.state({lc: {head(H0, 0): b"\x11" * 32}}), R, "header_fork")
    mut("header-fork-validators", NW, lambda c: c.state({lc: {head(H1, 1): b"\x11" * 32}}), R, "header_fork")
    mut("header-fork-time", NW, lambda c: c.state({lc: {head(H0, 2): word(1796859033)}}), R, "header_fork")
    v4 = int(row["adapter"], 16)
    slot_of = next(i for i in range(2, 6) if slot(bases[NW], kernel, i) == v4)
    mut("adapter-removed-from-kernel", NW, lambda c: c.state({kernel: {slot_of: unhex(OTHER)}}), R, "epoch_history")
    mut("kernel-epoch-other", NP, lambda c: c.state({kernel: {1: b"\x11" * 32}}), R, "epoch_history")

    # ---------------------------------------------------------------- 7.3 executed
    js("event-in-another-block", E, [O, "block"], bases[K][O]["block"], R, "event_block")
    js("event-missing", E, [O, "event"], None, R, "outcome_form")
    js("event-for-not-executed", NP, [O, "event"], bases[E][O]["event"], R, "outcome_form")
    js("creation-for-executed", E, [O, "created"], bases[NP][O]["created"], R, "outcome_form")
    js("event-index", E, [O, "event", "index"], 1, R, "receipt")
    js("event-log-index", E, [O, "event", "logIndex"], 5, R, "receipt")
    js("event-log-other", K, [O, "event", "logIndex"], 0, R, "executed_log")
    js("event-node-missing", E, [O, "event", "nodes"], lambda x: x[1:], R, "receipt")
    js("event-node-extra", E, [O, "event", "nodes"], lambda x: nodes_with(x, ["0xc0"]), R, "node_unused")
    js("event-of-another-leg", E, [O], bases[X][O], R, "executed_log")
    js("reason-for-executed", E, [O, "reason"], "window_passed", R, "outcome_form")
    js("epochs-for-executed", E, [O, "epochs"], bases[NP][O]["epochs"], R, "outcome_form")
    log = lambda i, f: lambda r: f(r[3][i])
    rl = lambda i, f, where=O: lambda c: c.relog(where, edit_r=log(i, f))
    mut("receipt-failed", E, lambda c: c.relog(O, edit_r=lambda r: r.__setitem__(0, b"")), R, "receipt")
    mut("log-address", E, rl(0, lambda x: x.__setitem__(0, unhex(OTHER))), R, "executed_log")
    mut("log-event", E, rl(0, lambda x: x[1].__setitem__(0, ref.T_CONTROL)), R, "executed_log")
    mut("log-transaction", E, rl(0, lambda x: x[1].__setitem__(1, decode_transaction(a6)[0])), R, "executed_log")
    mut("log-leaf", E, rl(0, lambda x: x.__setitem__(2, b"\x11" * 32)), R, "executed_log")
    mut("log-adapter-own", E, rl(0, lambda x: x[1].__setitem__(2, word(unhex(OTHER)))), R, "authorization_status")
    old = unhex("0x" + "4d0dc67c91b1f2f997eb96f956a846d6af147259")
    mut("log-adapter-of-version-3", E, rl(0, lambda x: x[1].__setitem__(2, word(old))), R, "authorization_status")
    mut("transaction-of-another-chain", E, lambda c: c.relog(O, edit_t=lambda t: t.__setitem__(0, minimal(8453))), R, "transaction_chain")
    mut("receipt-of-another-type", E, lambda c: retype(c), R, "receipt")

    # ---------------------------------------------------------------- 6 authorisation: adapter, anchor, light client, event
    js("adapter-own", E, [A, "adapter"], OTHER, R, "adapter_not_in_release")
    js("adapter-of-version-3", E, [A, "adapter"], tohex(old), R, "adapter_not_in_release")
    js("adapter-of-bvn2", E, [A, "adapter"], lst["releases"][1]["deployments"][5]["adapter"], R, "adapter_not_in_release")
    js("anchor-own", E, [A, "anchor"], OTHER, R, "anchor_not_in_release")
    js("light-client-own", E, [A, "lightClient"], OTHER, R, "light_client_not_in_release")
    js("adapter-missing", E, [A, "adapter"], None, R, "authorization_form")
    js("receipt-for-proven", E, [A, "accumulateReceipt"], bases[NP][A]["accumulateReceipt"], R, "authorization_form")
    js("executed-but-not-proven", E, [A], dict(bases[NP][A], status="not_proven_on_chain"), R, "authorization_status")
    js("proof-hidden", NW, [A], dict(bases[NP][A], status="not_proven_on_chain"), R, "proof_event_missing")
    mut("proof-claimed", NP, lambda c: c.c.update(authorization=copy.deepcopy(bases[E][A])) or c.c["leg"].update(time=bases[E]["leg"]["time"]),
        R, "anchor_record")
    js("event-for-not-proven", NP, [A, "event"], bases[E][A]["event"], R, "authorization_form")
    # which verifier set, and a verifier that the release does not know (6.5)
    foreign = bases[NP][A]
    none = dict(foreign, status="not_proven_on_chain")
    js("shown-as-verifier-not-in-release", E, [A], foreign, R, "authorization_status")
    js("shown-as-verifier-not-in-release", NW, [A], foreign, R, "proof_event_missing")
    js("shown-as-verifier-not-in-release", NS, [A, "status"], "verifier_not_in_release", R, "authorization_status")
    js("shown-as-not-proven", FV, [A, "status"], "not_proven_on_chain", R, "authorization_status")
    js("shown-as-proven", FV, [A], bases[E][A], R, "authorization_status")
    js("with-an-anchor-part", FV, [A, "event"], bases[E][A]["event"], R, "authorization_form")
    js("with-the-address", FV, [A, "adapter"], row["adapter"], R, "authorization_form")
    js("set-after-the-control-taken", NR, [A], none, R, "proof_event_missing")
    js("set-after-the-control-taken", ND, [A], bases[NE][A], R, "authorization_status")
    js("set-after-the-control-not-proven", ND, [A, "status"], "not_proven_on_chain", R, "authorization_status")
    js("verifier-removed-shown-as-foreign", NR, [A], foreign, R, "proof_event_missing")
    js("other-verifier-in-the-set-hidden", NP, [A, "status"], "not_proven_on_chain", R, "authorization_status")
    for i in range(len(bases[NR]["state"]["nodes"])):
        if i % 4 == 0:
            js("state-node-%d-missing" % i, NR, ["state", "nodes"], lambda x, i=i: x[:i] + x[i + 1:], "unverifiable", "state")
    js("accumulate-receipt-hash", NP, [A, "accumulateReceipt", "entries", 1, "hash"], flip(3), R, "accumulate_receipt")
    js("accumulate-receipt-side", NP, [A, "accumulateReceipt", "entries", 0, "right"], lambda x: not x, R, "accumulate_receipt")
    js("proof-of-another-intent", E, [A, "event"], bases[X][A]["event"], R, "intent_proven_log")
    js("authorization-of-another-intent", E, [A], bases[X][A], R, "intent_proven_log")
    at = bases[E][A]["event"]["logIndex"]
    js("proof-log-other", E, [A, "event", "logIndex"], at + 1, R, "intent_proven_log")
    mut("proof-log-address", E, rl(at, lambda x: x.__setitem__(0, unhex(OTHER)), A), R, "intent_proven_log")
    mut("proof-second-event", E, lambda c: c.relog(A, edit_r=lambda r: r[3].pop(at + 1) and None), R, "intent_proven_log")
    mut("proof-ledger-event-address", E, rl(at + 1, lambda x: x.__setitem__(0, unhex(OTHER)), A), R, "intent_proven_log")
    mut("proof-after-the-deciding-block", E, lambda c: late(c), R, "intent_proven_log")
    mut("proof-transaction-of-another-chain", E, lambda c: c.relog(A, edit_t=lambda t: t.__setitem__(0, minimal(1))), R, "transaction_chain")

    # ---------------------------------------------------------------- 6.1 the statement, inside a direct call. The block is rebuilt
    pv_at = 4 + 96 + 32

    def word_to(i, v):
        def f(t):
            b = bytearray(t[7])
            b[pv_at + 32 * i:pv_at + 32 * i + 32] = v
            t[7] = bytes(b)
        return lambda c: c.relog(A, edit_t=f)
    bvn2 = next(r for r in lst["releases"][1]["deployments"] if r["partition"] == "DevNet.BVN2")
    for nm, i, v, why in (("statement-other", 0, ref.STEP_3, "statement_id"), ("statement-version-3", 0, sha256(b"ZKLC/P_intent/v3"), "statement_version"),
                          ("guest-version-3", 1, word(3), "guest_version"), ("partition-bvn2", 2, unhex(bvn2["chainIdHash"]), "chain_id_hash"),
                          ("base-height", 3, word(H0 + 1), "intent_proven_log"), ("base-hash", 4, b"\x11" * 32, "groth16_a"),
                          ("target-chain", 5, word(1), "statement_chain"), ("target-chain-31337", 5, word(31337), "statement_chain"),
                          ("target-anchor", 6, word(unhex(OTHER)), "statement_anchor"), ("account", 7, b"\x11" * 32, "intent_proven_log"),
                          ("transaction", 8, b"\x11" * 32, "statement_tx"), ("commitment", 9, b"\x11" * 32, "intent_proven_log"),
                          ("reserved-word", 13, word(1), "statement_range"), ("account-id", 14, b"\x11" * 32, "statement_account"),
                          ("ledger-hash", 15, b"\x11" * 32, "intent_proven_log"), ("ledger-height", 18, word(1), "intent_proven_log")):
        mut("word-%d-%s" % (i, nm), E, word_to(i, v), R, why)
    a_at = pv_at + 608 + 32
    b_at = a_at + 384 + 32

    def byte_to(at, bit=1):
        def f(t):
            b = bytearray(t[7])
            b[at] ^= bit
            t[7] = bytes(b)
        return lambda c: c.relog(A, edit_t=f)
    for nm, o, why in (("selector", a_at, "selector"), ("exit-code", a_at + 35, "exit_code"), ("vk-root", a_at + 40, "vk_root"),
                       ("nonce", a_at + 99, "groth16_a"), ("point-a", a_at + 131, "groth16_a"), ("point-b", a_at + 200, "groth16_a"),
                       ("point-c", a_at + 355, "groth16_a")):
        mut("intent-proof-a-" + nm, E, byte_to(o), R, why)
    for nm, o, why in (("selector", b_at + 3, "selector"), ("point-a", b_at + 35, "groth16_b"), ("point-b", b_at + 99, "groth16_b"),
                       ("point-c", b_at + 259, "groth16_b")):
        mut("intent-proof-b-" + nm, E, byte_to(o), R, why)

    # ---------------------------------------------------------------- the statement as a contract reports it (wrapped). State, event and block agree
    la = bases[WR][A]["event"]["logIndex"]

    def reported(flags=29, executor=9, ledger=None):
        def f(c):
            def e(r):
                d = words(r[3][la][2])
                d[3], d[4] = word(flags), word(executor)
                r[3][la][2] = b"".join(d)
                if ledger:
                    g = words(r[3][la + 1][2])
                    g[ledger[0]] = ledger[1]
                    r[3][la + 1][2] = b"".join(g)
            c.relog(A, edit_r=e)
            if c.c["state"] and (flags, executor) != (29, 9):
                c.state({anchor: {rec + 3: packed(flags=flags, executor=executor)}})
        return f
    mut("executor-8", WR, reported(executor=8), R, "executor_version")
    mut("executor-10", WR, reported(executor=10), R, "executor_version")
    mut("flag-bit-5", WR, reported(flags=29 | 32), R, "flags_unknown")
    mut("flag-bit-1", WR, reported(flags=29 | 2), R, "flags_unknown")
    mut("flag-own-authority-missing", WR, reported(flags=25), R, "flags_required")
    mut("flag-kernel-url-missing", WR, reported(flags=21), R, "flags_required")
    mut("flag-ledger-at-height-missing", WR, reported(flags=13), R, "flags_required")
    mut("flag-results-missing", WR, reported(flags=28), R, "flags_required")
    mut("ledger-hash-other", WR, reported(ledger=(1, b"\x11" * 32)), R, "header_hash")
    # the anchor records more than the adapter accepts. A leg that could never run for that reason has a true outcome (6.1, C07 review B3)

    def step_time(t):
        return lambda c: put(S + [6, "seconds"], str(t))(c.c)

    def wrapped_path(c, t):
        """both headers that the statement names as wrapped steps from the checkpoint, the last with time t -> {height: slot 2 of its record}"""
        num_ = lambda x: int.from_bytes(x, "big")
        a, b = (words(unhex(s["publicValues"])) for s in bases[E][A]["steps"]["updates"]["rest"][5:7])
        assert [num_(a[8]), num_(b[8])] == [H1, H0]
        claim = lambda w, at, sec: {"from": str(at), "headerHash": tohex(w[9]), "kind": "wrapped", "nanos": num_(w[12]), "nextValidatorsHash": tohex(w[10]), "seconds": str(sec),
                                    "to": str(num_(w[8]))}
        c.c[A]["steps"]["updates"]["rest"] = [claim(a, row["checkpoint"]["height"], t - 1), claim(b, H1, t)]
        c.c["leg"]["time"] = str(t)
        return {head(H1, 2): word(num_(a[12]) << 64 | t - 1), head(H0, 2): word(num_(b[12]) << 64 | t)}

    def wrapped_not_run(flags=29, time=None, on="release"):
        def f(c):
            at = c.c[A]["event"]["logIndex"]

            def e(r):
                d = words(r[3][at][2])
                d[3] = word(flags)
                r[3][at][2] = b"".join(d)
            c.relog(A, edit_r=e, edit_t=lambda t: t.__setitem__(5, unhex(OTHER)))
            edits = {anchor: {rec + 3: packed(flags=flags)}}
            if time:  # the last headers by the contract's word, so that their time can be another
                edits[lc] = wrapped_path(c, time)
            c.c["release"]["sha256"] = tohex(sha256(canonical(next(r for r in lists[on]["releases"] if r["id"] == c.c["release"]["id"]))))
            c.state(edits, lists[on])
        return f
    mut("recorded-without-own-authority", NW, wrapped_not_run(flags=25), "verified", None)
    mut("recorded-without-kernel-url", NW, wrapped_not_run(flags=21), "verified", None)
    mut("recorded-without-results", NW, wrapped_not_run(flags=28), R, "flags_required")
    mut("recorded-with-a-window-of-more-than-7-days", NW, wrapped_not_run(time=leg["notAfter"] - 7 * 86400 - 1, on="early-checkpoint"), "unverifiable", "step_hop_missing",
        release="early-checkpoint")
    other("recorded-below-the-adapters-height", NW, "min-height", "verified", None)
    absent = absent_height(bases[NWW], lc)
    mut("ledger-height-not-in-light-client", WR, reported(ledger=(0, word(absent))), R, "step_chain_gap")
    mut("header-hash-other", NWW, lambda c: c.state({lc: {head(H0, 0): b"\x11" * 32}}), R, "header_fork")
    mut("wrapped-step-from-a-fork", NWS, lambda c: c.state({lc: {head(H1, 0): b"\x11" * 32}}), R, "header_fork")
    bad = b"\x11" * 32
    ev = lambda i, v, log=la: lambda c: c.relog(A, edit_r=lambda r: r[3][log].__setitem__(2, r[3][log][2][:32 * i] + v + r[3][log][2][32 * i + 32:]))
    mut("proof-log-transaction-only", WR, lambda c: c.relog(A, edit_r=lambda r: r[3][la][1].__setitem__(1, bad)), R, "intent_proven_log")
    mut("account-other-everywhere", WR, lambda c: c.relog(A, edit_r=lambda r: r[3][la][1].__setitem__(2, bad)), R, "statement_account")
    mut("commitment-other-everywhere", WR, lambda c: ev(0, bad)(c), R, "leaf_mismatch")
    mut("account-id-other", NWW, lambda c: c.state({anchor: {rec + 2: bad}}), R, "anchor_record")
    mut("index-above-64-bits", WR, lambda c: ev(2, word(1 << 64))(c), R, "statement_range")
    mut("ledger-height-above-64-bits", WR, lambda c: ev(0, word(1 << 64), la + 1)(c), R, "header_height")
    late_by = leg["notAfter"] - 7 * 86400
    other("window-ends-after-7-days", WR, "early-checkpoint", R, "time_rule", f=lambda c: wrapped_path(c, late_by - 1) and None)
    other("window-ends-at-7-days", WR, "early-checkpoint", "unverifiable", "step_hop_missing", f=lambda c: wrapped_path(c, late_by) and None)

    # a wrapped step says what the light client stored. What proves it waits for C07 draft 6 (13): nothing that rests on one is verified
    last = S + [6]
    js("step-claimed-hash", NWS, last + ["headerHash"], tohex(bad), R, "header_hash")
    js("step-claimed-validators", NWS, last + ["nextValidatorsHash"], tohex(bad), R, "header_fork")
    js("step-claimed-validators", WS, last + ["nextValidatorsHash"], tohex(bad), "unverifiable", "step_hop_missing")
    mut("step-claimed-time", NWS, lambda c: (step_time(1796859033)(c), c.c["leg"].update(time="1796859033")) and None, R, "header_fork")
    mut("step-claimed-earlier", WS, step_time(1796859030), R, "step_statement")
    js("step-claimed-wrapped", NW, [A, "steps"], bases[NWS][A]["steps"], "unverifiable", "step_hop_missing")

    def unstored(c):
        """a header that the light client does not hold"""
        reported(ledger=(0, word(absent)))(c)
        p = c.c[A]["steps"]["updates"]
        x = p["rest"][6]
        p["rest"].append(dict(x, **{"from": str(H0), "to": str(absent), "seconds": str(int(x["seconds"]) + 1)}))
        p["to"] = str(absent)
        w = words(open_log(c.c, A, 1)[1])
        p["rest"][7]["headerHash"] = tohex(w[1])
    mut("header-not-in-the-light-client", NWS, unstored, R, "header_anchored")
    mut("header-not-in-the-light-client", WS, unstored, "unverifiable", "step_hop_missing")

    # ---------------------------------------------------------------- 6.3, 6.4 steps
    def sw(i, v):
        return lambda h: h[:2 + 64 * i] + v.hex() + h[2 + 64 * (i + 1):]
    U, B = [A, "steps", "updates"], [A, "steps", "backfills"]
    last = len(bases[E][A]["steps"]["updates"]["rest"]) - 1
    js("step-first-missing", E, S, lambda x: x[1:], R, "step_chain_gap")
    js("step-middle-missing", E, S, lambda x: x[:2] + x[3:], R, "step_chain_gap")
    js("step-last-missing", E, S, lambda x: x[:-1], R, "step_not_needed")
    js("path-too-short", E, U, lambda p: dict(p, rest=p["rest"][:-1], to=str(H1)), R, "step_chain_gap")
    js("steps-missing", E, U, lambda p: dict(p, rest=[], to=row["checkpoint"]["height"]), R, "step_chain_gap")
    js("steps-null", E, [A, "steps"], None, R, "authorization_form")
    js("steps-of-a-leg-without-a-proof", NP, [A, "steps"], bases[E][A]["steps"], R, "authorization_form")
    js("steps-reversed", E, S, lambda x: x[::-1], R, "step_chain_gap")
    js("step-repeated", E, S, lambda x: x + [x[-1]], R, "step_chain_gap")
    js("step-not-needed", E, [A, "steps"], bases[K][A]["steps"], R, "step_not_needed")
    js("step-from", E, S + [0, "from"], "18915202", R, "step_chain_gap")
    js("step-to", E, S + [last, "to"], str(H0 + 1), R, "step_statement")
    js("step-stack-a-missing", E, S + [0, "proofA"], None, R, "stack_missing")
    js("step-stack-b-missing", E, S + [last, "proofB"], None, R, "stack_missing")
    js("path-of-100-steps-in-the-core", E, S, lambda x: [x[0]] * 100, R, "step_cut")
    js("segment-missing", E, U + ["segments"], [tohex(bad)], "unverifiable", "segment_missing")
    js("segment-missing", NW, U + ["segments"], [tohex(bad)], "unverifiable", "segment_missing")
    js("segment-of-a-backfill-missing", E, B, [{"rest": [], "segments": [tohex(bad)], "to": "1"}], "unverifiable", "segment_missing")

    def in_segment(f=lambda g: None, end=b"", named=True, twice=False):
        """the steps of the core in a segment file in the container"""
        def h(c):
            p, g = c.c[A]["steps"]["updates"], {"chainId": row["chainId"], "format": "zkev-seg/1", "lightClient": row["lightClient"]}
            g["steps"] = (p["rest"] * 100)[:100]
            f(g)
            raw = canonical(g) + end
            if named:
                p.update(rest=[], segments=[tohex(sha256(raw))])
            x = c.out()
            x = x if x["format"] == "zkev-file/1" else {"additions": [], "core": x, "format": "zkev-file/1", "segments": []}
            x["segments"] = [tohex(raw)] * (2 if twice else 1)
            return canonical(x)
        return h
    mut("segment-of-99-steps", E, in_segment(lambda g: g["steps"].pop()), R, "step_cut")
    mut("segment-of-another-chain", E, in_segment(lambda g: g.update(chainId="8453")), R, "segment_format")
    mut("segment-of-another-light-client", E, in_segment(lambda g: g.update(lightClient=OTHER)), R, "segment_format")
    mut("segment-of-another-version", E, in_segment(lambda g: g.update(format="zkev-seg/2")), R, "segment_format")
    mut("segment-with-a-line-end", E, in_segment(end=b"\n"), R, "segment_format")
    mut("segment-steps-do-not-join", E, in_segment(), R, "step_chain_gap")
    mut("segment-not-hex", E, lambda c: canonical({"additions": [], "core": c.out(), "format": "zkev-file/1", "segments": ["{}"]}), R, "format")
    mut("segment-not-named", E, in_segment(named=False), R, "step_not_needed")
    mut("segment-twice", E, in_segment(twice=True), R, "format")

    def as_backfill(f=lambda p: None, times=1):
        """the last step as a path of its own, as if the light client had taken it by `backfill`: from a header on the update path"""
        def g(x):
            x = copy.deepcopy(x)
            p = {"rest": [x["updates"]["rest"].pop()], "segments": [], "to": str(H0)}
            x["updates"]["to"] = str(H1)
            f(p)
            x["backfills"] = [p] * times
            return x
        return g
    cut480 = lambda p: p["rest"][0].update(publicValues=p["rest"][0]["publicValues"][:2 + 960])
    js("last-step-as-a-backfill", E, [A, "steps"], as_backfill(), "verified", None)
    js("backfill-twice", E, [A, "steps"], as_backfill(times=2), R, "step_not_needed")
    js("backfill-of-two-items", E, [A, "steps"], as_backfill(lambda p: put(["rest", 0, "publicValues"], lambda h: sw(15, word(2))(h))(p)), R, "step_statement")
    js("backfill-of-480-bytes", E, [A, "steps"], as_backfill(cut480), R, "public_values_length")
    js("backfill-with-another-end", E, [A, "steps"], as_backfill(lambda p: p.update(to=str(H0 + 1))), R, "step_not_needed")
    js("backfill-without-steps", E, B, [{"rest": [], "segments": [], "to": str(H0)}], R, "step_not_needed")
    js("backfill-of-a-header-of-the-updates", E, B, lambda x: [{"rest": bases[E][A]["steps"]["updates"]["rest"][-1:], "segments": [], "to": str(H0)}], R, "step_not_needed")
    js("backfill-from-an-unknown-header", E, [A, "steps"], as_backfill(lambda p: p["rest"][0].update({"from": "19210662"})), R, "step_chain_gap")
    step = bases[E][A]["steps"]["updates"]["rest"][0]
    js("step-programs-swapped", E, S + [0], lambda s: dict(s, programA=s["programB"], programB=s["programA"]), R, "program_id")
    js("step-program-of-intent", E, S + [0, "programA"], row["intentProgramA"], R, "program_id")
    js("step-program-b-other", E, S + [1, "programB"], flip(0), R, "program_id")
    js("step-proofs-swapped", E, S + [0], lambda s: dict(s, proofA=s["proofB"], proofB=s["proofA"]), R, "proof_length")
    js("step-proof-of-another-step", E, S + [0, "proofA"], bases[E][A]["steps"]["updates"]["rest"][1]["proofA"], R, "groth16_a")
    js("step-proof-b-of-another-step", E, S + [0, "proofB"], bases[E][A]["steps"]["updates"]["rest"][1]["proofB"], R, "groth16_b")
    for nm, f, why in (("selector", flip(0), "selector"), ("exit-code", flip(35), "exit_code"), ("vk-root", flip(67), "vk_root"),
                       ("nonce", flip(99), "groth16_a"), ("point-a", flip(131), "groth16_a"), ("point-b", flip(200), "groth16_a"),
                       ("point-c", flip(-1), "groth16_a"), ("appended", lambda h: h + "00", "trailing_bytes"), ("truncated", lambda h: h[:-2], "proof_length")):
        js("step-proof-a-" + nm, E, S + [0, "proofA"], f, R, why)
    for nm, f, why in (("selector", flip(0), "selector"), ("point-a", flip(35), "groth16_b"), ("point-b", flip(100), "groth16_b"),
                       ("point-c", flip(-1), "groth16_b"), ("appended", lambda h: h + "00", "trailing_bytes"), ("truncated", lambda h: h[:-2], "proof_length")):
        js("step-proof-b-" + nm, E, S + [last, "proofB"], f, R, why)

    w = words(unhex(step["publicValues"]))
    for nm, i, v, why in (("statement", 0, ref.STATEMENT_4, "step_statement"), ("version", 1, word(1), "step_statement"),
                          ("partition", 2, unhex(bvn2["chainIdHash"]), "chain_id_hash"), ("from", 3, word(1), "step_statement"),
                          ("from-hash", 4, b"\x11" * 32, "step_statement"), ("from-validators", 5, b"\x11" * 32, "step_statement"),
                          ("from-time", 6, word(1), "step_statement"), ("from-nanos", 7, word(1), "step_statement"), ("time-above-64-bits", 11, word(1 << 64), "step_statement"),
                          ("to", 8, word(1), "step_statement"), ("to-hash", 9, b"\x11" * 32, "groth16_a"),
                          ("to-validators", 10, b"\x11" * 32, "groth16_a"), ("time-back", 11, word(1), "step_statement"),
                          ("nanos", 12, word(10 ** 9), "step_statement"), ("app-hash", 13, b"\x11" * 32, "groth16_a"),
                          ("no-items", 15, word(0), "step_statement")):
        js("step-word-%d-%s" % (i, nm), E, S + [0, "publicValues"], sw(i, v), R, why)
    js("step-values-truncated", E, S + [0, "publicValues"], lambda h: h[:-2], R, "public_values_length")
    js("step-values-appended", E, S + [0, "publicValues"], lambda h: h + "00", R, "public_values_length")
    js("step-values-480", E, S + [0, "publicValues"], lambda h: h[:2 + 960], R, "step_statement")
    js("step-claims-aggregate", E, S + [0], lambda s: dict(s, publicValues=tohex(ref.AGG_1 + word(1) + b"".join(w[2:15]))), R, "program_id")
    js("step-aggregate-without-proof", E, S + [0], lambda s: dict(s, publicValues=tohex(ref.AGG_1 + word(1) + b"".join(w[2:15])),
                                                                 programA=row["aggProgramA"], programB=row["aggProgramB"]), R, "groth16_a")
    js("step-going-back", E, S + [0], lambda s: dict(s, to="5", publicValues=sw(8, word(5))(s["publicValues"])), R, "step_statement")
    js("step-going-nowhere", E, S + [0], lambda s: dict(s, to=s["from"], publicValues=sw(8, w[3])(s["publicValues"])), R, "step_statement")

    # ---------------------------------------------------------------- 7.4 not executed
    js("epoch-missing", NP, [O, "epochs"], lambda x: x[:-1], R, "epoch_history")
    js("epochs-missing", NP, [O, "epochs"], [], R, "epoch_history")
    js("epoch-extra", NP, [O, "epochs"], lambda x: x + [x[0]], R, "epoch_history")
    js("epoch-salt", NP, [O, "epochs", 1, "salt"], flip(0), R, "epoch_history")
    js("epoch-order", NP, [O, "epochs"], lambda x: x[::-1], R, "epoch_history")
    js("reason-missing", NP, [O, "reason"], None, R, "outcome_form")
    js("reason-after-tx-without-one", NP, [O, "reason"], "after_tx_unused", R, "outcome_reason")
    js("reason-epoch-for-the-present-epoch", NS, [O, "reason"], "epoch_moved", R, "outcome_reason")
    js("reason-window-before-the-end", NE, [O, "reason"], "window_passed", R, "outcome_reason")
    js("reason-window-after-epoch", NX, [O, "reason"], "window_passed", R, "outcome_reason")
    js("reason-epoch-for-an-epoch-never-had", NV, [O, "reason"], "epoch_moved", R, "outcome_reason")
    js("reason-window-with-the-slot-empty", NA, [O, "reason"], "window_passed", R, "outcome_reason")
    js("reason-window-with-the-slot-empty", NL, [O, "reason"], "window_passed", R, "outcome_reason")
    js("reason-window-with-the-slot-empty", NO, [O, "reason"], "window_passed", R, "outcome_reason")
    js("reason-after-tx-with-the-slot-used", NQ, [O, "reason"], "after_tx_unused", R, "outcome_reason")
    js("predecessor-shown", NA, [O], lambda o: dict(o, predecessor=None), R, "format")  # a field of the earlier drafts
    first = decode_index(decode_transaction(unhex(bases[NA]["intent"]["transaction"]))[2][0])[0]
    theirs, dead = first["kernel"], first["notAfter"]
    js("state-missing", NA, ["state"], None, "unverifiable", "state")
    js("state-missing", NM, ["state"], None, "unverifiable", "state")
    mut("after-tx-slot-used", NA, lambda c: c.state({theirs: {used(first["afterTx"]): word(1)}}), R, "after_tx_unproven")
    mut("leg-that-ran", NP, lambda c: c.state({kernel: {used(cf_hash): word(1)}}), R, "replay_slot_set")
    end = leg["notAfter"]
    mut("window-not-over", NP, lambda c: c.block(ts(end)), R, "outcome_reason")

    def older(c, t):
        p = rlp_decode(unhex(c.c[O]["parent"]))
        p[11] = minimal(t)
        c.c[O]["parent"] = tohex(rlp_encode(p))
        c.block(lambda h: h.__setitem__(0, keccak(rlp_encode(p))))
    mut("window-over-one-block-before", NP, lambda c: older(c, end + 1), R, "canonical_choice")
    mut("block-older-than-its-parent", NP, lambda c: older(c, uint(rlp_decode(unhex(bases[NP][O]["block"]))[11]) + 1), R, "block_time_invalid")
    mut("block-as-old-as-its-parent", NX, lambda c: older(c, uint(rlp_decode(unhex(bases[NX][O]["block"]))[11])), R, "canonical_choice")
    mut("window-over-exactly-at-the-parent", NP, lambda c: older(c, end), "verified", None)
    mut("window-over-one-block-before", NA, lambda c: older(c, dead + 1), R, "canonical_choice")
    mut("window-not-over", NA, lambda c: c.block(ts(dead)), R, "outcome_reason")
    mut("epoch-moved-after-the-window", NE, lambda c: older(c, end + 1) or c.block(ts(end + 2)), R, "canonical_choice")

    # the leg's time
    born = int(bases[E]["leg"]["time"])
    js("leg-time-other", E, ["leg", "time"], str(born + 1), R, "leg_time")
    js("leg-time-other", NW, ["leg", "time"], str(born - 1), R, "leg_time")
    js("leg-time-earlier", NB, ["leg", "time"], lambda t: str(int(t) - 5), R, "canonical_choice")
    js("leg-time-after-the-block", NB, ["leg", "time"], lambda t: str(int(t) + 6), R, "before_leg")
    js("leg-time-at-the-block", NB, ["leg", "time"], lambda t: str(int(t) + 5), "verified", None)

    # the creation of the kernel, when that is what makes the block decide
    js("creation-missing", NC, [O, "created"], None, R, "outcome_form")
    js("creation-of-another-kernel", NS, [O, "created"], bases[NC][O]["created"], R, "created_log")
    js("creation-is-another-event", NC, [O, "created"], bases[E][O]["event"], R, "created_log")
    mut("creation-shown-as-older", NC, lambda c: renumber(c.c[O]["created"], -5), R, "canonical_choice")
    mut("creation-after-the-block", NS, lambda c: renumber(c.c[O]["created"], 10 ** 6), R, "kernel_not_created")
    at = bases[NC][O]["created"]["logIndex"]
    js("creation-other-log", NC, [O, "created", "logIndex"], at - 1, R, "created_log")
    mut("creation-address", NC, rl(at, lambda x: x.__setitem__(0, unhex(OTHER))), R, "created_log")
    mut("creation-on-another-chain", NC, lambda c: c.relog(O, edit_t=lambda t: t.__setitem__(0, minimal(8453))), R, "transaction_chain")

    # the list of CONTROLs: every element is an event in a block, and while the set is ours also an Accumulate transaction
    H = "epoch_history"
    genuine = lambda n: sim.asked(canonical(files[n]), lst)  # what a caller says who knows the chain of this file
    ep = lambda i, k: [O, "epochs", i, k]
    js("control-transaction-shown", NB, [O, "epochs", 0], lambda x: dict(x, transaction=None), R, "format")  # a field of the earlier drafts
    js("control-node-missing", NB, ep(0, "event") + ["nodes"], lambda x: x[1:], R, "receipt")
    js("control-node-extra", NB, ep(0, "event") + ["nodes"], lambda x: nodes_with(x, ["0xc0"]), R, "node_unused")
    js("control-header", NB, ep(0, "event") + ["header"], "0xc0", R, "header_rlp")
    js("control-other-log", NB, ep(1, "event") + ["logIndex"], 0, R, H)
    js("control-event-of-the-next", NB, ep(0, "event"), bases[NB][O]["epochs"][1]["event"], R, H)
    last_log = bases[NB][O]["epochs"][1]["event"]["logIndex"]
    el = lambda i, j, f: lambda c: c.relog(i, edit_r=log(j, f))
    mut("control-other-kernel", NB, el(1, last_log, lambda x: x.__setitem__(0, unhex(OTHER))), R, H)
    mut("control-other-transaction", NB, el(1, last_log, lambda x: x[1].__setitem__(1, b"\x11" * 32)), R, H)
    mut("control-other-epoch", NB, el(1, last_log, lambda x: x.__setitem__(2, x[2][:32] + b"\x11" * 32)), R, H)
    mut("control-receipt-failed", NB, lambda c: c.relog(1, edit_r=lambda r: r.__setitem__(0, b"")), R, "receipt")
    mut("control-of-another-chain", NB, lambda c: c.relog(1, edit_t=lambda t: t.__setitem__(0, minimal(8453))), R, "transaction_chain")
    v1 = unhex(bases[E]["kernel"]["launchVerifiers"][0])
    mut("control-adds-another-verifier", NB, el(1, 0, lambda x: x[1].__setitem__(1, word(unhex(OTHER)))), R, H)
    # the forger keeps the state in step with the log: then only the block of the CONTROL speaks against him
    mut("control-adds-another-verifier-state-too", NB, lambda c: (el(1, 0, lambda x: x[1].__setitem__(1, word(unhex(OTHER))))(c),
                                                                  c.state({theirs: {3: unhex(OTHER)}})) and None, "unverifiable", "block_authentication", block=genuine(NB))
    mut("control-adds-other-code-state-too", NB, lambda c: (el(1, 0, lambda x: x.__setitem__(2, b"\x11" * 32))(c),
                                                            c.state({theirs: {7: b"\x11" * 32}})) and None, "unverifiable", "block_authentication", block=genuine(NB))
    mut("control-helper-hidden", NB, lambda c: c.relog(0, edit_r=lambda r: r[3].pop(0) and None) and c.c[O]["epochs"][0]["event"].update(logIndex=0), "unverifiable", "block_authentication", block=genuine(NB))
    mut("control-addition-hidden", NB, lambda c: c.relog(1, edit_r=lambda r: r[3].pop(0) and None) and c.c[O]["epochs"][1]["event"].update(logIndex=0), R, H)
    gone = [x for x in bases[NR][O]["epochs"]][-1]["event"]["logIndex"] - 1
    mut("control-removes-a-stranger", NR, el(3, gone, lambda x: x[1].__setitem__(1, word(unhex(OTHER)))), R, H)

    def crowd(c):
        def f(r):
            x = r[3][0]
            r[3][:0] = [[x[0], [x[1][0], word(i + 1)], x[2]] for i in range(4)]
        c.relog(1, edit_r=f)
        c.c[O]["epochs"][1]["event"]["logIndex"] += 4
    mut("control-adds-a-fifth-verifier", NB, crowd, R, H)
    mut("set-at-the-end-other", NB, lambda c: c.state({theirs: {3: unhex(OTHER)}}), R, H)
    mut("code-hash-at-the-end-other", NB, lambda c: c.state({theirs: {7: b"\x11" * 32}}), R, H)

    def number(i, f):
        def g(c):
            e = c.c[O]["epochs"][i]["event"]
            h = rlp_decode(unhex(e["header"]))
            h[8] = minimal(f(uint(h[8]), uint(rlp_decode(unhex(c.c[O]["block"]))[8])))
            e["header"] = tohex(rlp_encode(h))
        return g
    mut("control-after-the-block", NB, number(2, lambda n, d: d + 1), R, H)
    mut("control-in-another-block-of-that-number", NB, number(2, lambda n, d: d), R, H)
    mut("controls-back-in-time", NB, number(1, lambda n, d: n - 2), R, H)
    mut("control-of-the-block-shown-as-older", NE, number(len(bases[NE][O]["epochs"]) - 1, lambda n, d: d - 1), R, "canonical_choice")

    def executed_as_not(c):
        o, p = c.c[O], rlp_decode(unhex(bases[NP][O]["parent"]))
        c.c[O] = dict(o, status="not_executed", reason="window_passed", event=None, created=copy.deepcopy(bases[NP][O]["created"]), parent=tohex(rlp_encode(p)), epochs=copy.deepcopy(bases[NP][O]["epochs"]))
        c.block(lambda h: (h.__setitem__(0, keccak(rlp_encode(p))), h.__setitem__(11, minimal(end + 2))))
        c.prune()
    mut("shown-as-not-executed", ES, executed_as_not, R, "replay_slot_set")

    # ---------------------------------------------------------------- 7.4, 9 the state of a later block W, and what happened between D and W
    Z = "state"
    ended = lambda c, **k: c.c[Z].update(k)
    blk = lambda n: bases[n][O]["block"]
    js("state-before-the-block", NWL, [Z, "block"], bases[NWL][O]["parent"], R, "state_before_block")
    mut("state-in-another-block-of-that-number", NWL, lambda c: ended(c, block=retime(blk(NWL), 1)), R, "state_before_block")
    js("state-missing", NWL, [Z], None, "unverifiable", "state")
    js("state-missing", NSL, [Z], None, "unverifiable", "state")
    js("state-node-missing", NSL, [Z, "nodes"], lambda x: x[:3] + x[4:], "unverifiable", "state")
    js("state-of-the-deciding-block-for-a-later-one", NWL, [Z, "nodes"], bases[NW][Z]["nodes"], "unverifiable", "state")
    mut("state-of-another-kernel", NSL, lambda c: ended(c, **{k: bases[NWL][Z][k] for k in ("block", "nodes")}), R, "kernel_code")
    # every block on whose place in the chain the answer rests has to be vouched for, by its number (1.1)
    for n in (E, WR, NWL, NPL, NAL, NQL, NSL, NCB, NW, NPB, NQD, NH, NWW, NHC, NSW):
        want = sim.asked(canonical(files[n]), lst)
        for i, (c_, x) in enumerate(want):
            mut("caller-without-block-%d" % i, n, lambda c: None, "unverifiable", "block_authentication", block=want[:i] + want[i + 1:])
            mut("caller-with-another-block-%d" % i, n, lambda c: None, "unverifiable", "block_authentication", block=want[:i] + [(c_, b"\x11" * 32)] + want[i + 1:])

    # the earlier leg ran after D, and the file says it ran by D. With its true number; with a false one; and against a caller who knows that block
    def ran_by(number=None):
        def f(c):
            x, c.c[Z]["afterRun"] = c.c[Z]["afterRun"], None
            c.c[O].update(afterRun=x, reason="window_passed")
            if number:
                renumber(x, number)
        return f
    mut("after-tx-claimed-by-the-block", NAL, ran_by(), R, "after_tx_unproven")
    mut("after-tx-claimed-with-another-number", NAL, ran_by(-5), "unverifiable", "block_authentication", block=genuine(NAL))
    mut("after-tx-hidden", NAL, lambda c: ended(c, afterRun=None), R, "after_tx_unproven")
    mut("after-tx-hidden", NSL, lambda c: ended(c, afterRun=None), R, "after_tx_unproven")

    # it ran by D, and the file says later
    def ran_later(number=None):
        def f(c):
            x, c.c[O]["afterRun"] = c.c[O]["afterRun"], None
            c.c[O]["reason"] = "after_tx_unused"
            ended(c, afterRun=x)
            if number:
                renumber(x, number)
        return f
    mut("after-tx-claimed-later", NQL, ran_later(), R, "after_tx_unproven")
    mut("after-tx-claimed-later", NQD, ran_later(), R, "after_tx_unproven")
    mut("after-tx-claimed-later", NQ, ran_later(), R, "after_tx_unproven")
    mut("after-tx-claimed-later-with-another-number", NQD, ran_later(1), "unverifiable", "block_authentication", block=genuine(NQD))
    js("after-tx-of-another-leg", NAL, [Z, "afterRun"], bases[E][O]["event"], R, "after_tx_unproven")
    js("after-tx-log-of-another-leg", NQL, [O, "afterRun"], bases[E][O]["event"], R, "after_tx_unproven")
    mut("after-tx-log-other-transaction", NQL, lambda c: c.relog(c.c[O]["afterRun"], edit_r=log(c.c[O]["afterRun"]["logIndex"], lambda x: x[1].__setitem__(1, bad))), R, "after_tx_unproven")
    mut("after-tx-other-transaction", NAL, lambda c: c.relog(c.c[Z]["afterRun"], edit_r=log(c.c[Z]["afterRun"]["logIndex"], lambda x: x[1].__setitem__(1, bad))), R, "after_tx_unproven")
    js("after-tx-hidden", NQL, [O, "afterRun"], None, R, "after_tx_unproven")
    js("after-tx-not-asked-for", NS, [O, "afterRun"], bases[NQL][O]["afterRun"], R, "outcome_form")
    js("after-tx-not-asked-for", NM, [O, "afterRun"], bases[NQL][O]["afterRun"], R, "outcome_form")
    js("after-tx-not-asked-for", "not-executed-epoch-moved-with-an-after-tx-synthetic", [O, "afterRun"], bases[NQ][O]["afterRun"], R, "outcome_form")
    js("after-tx-for-executed", E, [O, "afterRun"], bases[NQL][O]["afterRun"], R, "outcome_form")
    js("after-tx-not-asked-for-later", NWL, [Z, "afterRun"], bases[NAL][Z]["afterRun"], R, "state_events")
    q = unhex(bases[NQL]["leg"]["kernel"])
    ran_hash = decode_index(decode_transaction(unhex(bases[NQL]["intent"]["transaction"]))[2][0])[0]["afterTx"]
    mut("after-tx-log-without-the-slot", NQL, lambda c: c.state({q: {used(ran_hash): word(2)}}), R, "after_tx_unproven")

    # a CONTROL between D and W
    js("later-control-hidden", NWL, [Z, "epochs"], [], R, H)
    js("later-control-hidden", NSL, [Z, "epochs"], lambda x: x[:1], R, H)
    js("later-control-twice", NWL, [Z, "epochs"], lambda x: x + x, R, H)
    js("later-controls-in-another-order", NSL, [Z, "epochs"], lambda x: x[::-1], R, H)
    js("later-control-in-the-block-of-the-state-hidden", NCB, [Z, "epochs"], [], R, H)

    def control_by(number=None):
        def f(c):
            x = c.c[Z]["epochs"].pop(0)
            c.c[O]["epochs"].append(x)
            c.c[O]["reason"] = "epoch_moved"
            if number:
                renumber(x["event"], number)
        return f
    mut("later-control-claimed-by-the-block", NWL, control_by(), R, H)
    mut("later-control-claimed-with-another-number", NWL, control_by(-4), R, "canonical_choice")

    def control_later(c):
        c.c[Z]["epochs"].insert(0, c.c[O]["epochs"].pop())
    mut("control-by-the-block-claimed-later", NWL, control_later, R, H)
    mut("control-by-the-block-claimed-later", NPL, control_later, R, H)
    mut("later-control-after-the-state", NWL, lambda c: renumber(c.c[Z]["epochs"][0]["event"], 10 ** 6), R, H)
    mut("later-control-of-another-chain", NWL, lambda c: c.relog(c.c[Z]["epochs"][0]["event"], edit_t=lambda t: t.__setitem__(0, minimal(8453))), R, "transaction_chain")

    # the first proof between D and W
    mut("later-proof-hidden", NPL, lambda c: ended(c, proofs=[]), R, "proof_event_missing")
    proven = dict({k: row[k] for k in ("adapter", "anchor", "lightClient")}, status="proven_on_chain", steps=bases[NW][A]["steps"], accumulateReceipt=None)

    def proof_by(number=None):
        def f(c):
            x = c.c[Z]["proofs"][0]["event"]
            ended(c, proofs=[])
            c.c[A] = dict(copy.deepcopy(proven), event=x)
            c.c["leg"]["time"] = bases[NW]["leg"]["time"]
            if number:
                renumber(x, number)
        return f
    mut("proof-claimed-by-the-block", NPL, proof_by(), R, "intent_proven_log")
    mut("later-proof-claimed-with-another-number", NPL, proof_by(-6), "unverifiable", "block_authentication", block=genuine(NPL))

    def proof_later(number=None):
        def f(c):
            x = c.c[A]["event"]
            c.c[A] = copy.deepcopy(foreign)
            ended(c, proofs=[{"adapter": row["adapter"], "event": x}])
            if number:
                renumber(x, number)
        return f
    for n in (NW, NPB, NWL):
        mut("proof-in-the-wrong-part", n, proof_later(), R, H)
        js("proof-not-asked-for", n, [Z, "proofs"], [{"adapter": row["adapter"], "event": bases[n][A]["event"]}], R, H)

    def extra_proof(of):
        def f(c):
            x = copy.deepcopy(of["event"])
            renumber(x, number_of(c.c[O]["block"]) + 1 - number_of(x["header"]))
            ended(c, proofs=[{"adapter": row["adapter"], "event": x}])
        return f
    mut("later-proof-not-asked-for", NWL, extra_proof(bases[NWL][A]), R, "state_events")
    js("proof-of-another-adapter", NPL, [Z, "proofs", 0, "adapter"], OTHER, R, "proof_event_missing")
    mut("proof-of-another-intent", NPL, extra_proof(bases[X][A]), R, "state_events")
    mut("later-proof-after-the-state", NPL, lambda c: renumber(c.c[Z]["proofs"][0]["event"], 10 ** 6), R, H)
    js("later-proof-twice", NPL, [Z, "proofs"], lambda x: x + x, R, "state_events")
    mut("later-proof-not-the-first", NPL, lambda c: c.relog(c.c[Z]["proofs"][0]["event"], edit_r=lambda r: r[3].pop(c.c[Z]["proofs"][0]["event"]["logIndex"] + 1) and None), R, "state_events")
    mut("later-proof-address", NPL, lambda c: c.relog(c.c[Z]["proofs"][0]["event"], edit_r=log(c.c[Z]["proofs"][0]["event"]["logIndex"], lambda x: x.__setitem__(0, unhex(OTHER)))), R, "state_events")
    for k, v in (("epochs", bases[NWL][Z]["epochs"]), ("proofs", bases[NPL][Z]["proofs"]), ("afterRun", bases[NAL][Z]["afterRun"])):
        js("state-with-" + k, ES, [Z, k], v, R, "addition_core")

    # two adapters of the release in the kernel's set, and the one that is shown is the second
    other("second-adapter-shown", NW, "launch-adapter-listed", R, "proof_event_missing")
    other("second-adapter-shown-with-the-proof-of-the-first", NW, "launch-adapter-listed", R, H,
          f=lambda c: ended(c, proofs=[{"adapter": bases[E]["kernel"]["launchVerifiers"][0], "event": c.c[A]["event"]}]))

    # the same hash, used after D by another verifier of the kernel for something else
    js("later-use-hidden", NH, [Z, "legRun"], None, R, "replay_slot_set")
    js("later-use-without-the-slot", NWL, [Z, "legRun"], bases[NH][Z]["legRun"], R, "replay_slot_set")
    again = bases[NH][Z]["legRun"]["logIndex"]
    g2 = decode_index(decode_transaction(unhex(bases[NH]["intent"]["transaction"]))[2][0])[0]
    own_leaf = leaf_of(g2, sha256(bases[NH]["kernel"]["principalUrl"][6:].encode()), unhex(bases[NH]["leg"]["txHash"]))
    use = lambda f: lambda c: c.relog(c.c[Z]["legRun"], edit_r=log(again, f))
    mut("later-use-with-the-slot-otherwise", NH, lambda c: c.state({unhex(bases[NH]["leg"]["kernel"]): {used(unhex(bases[NH]["leg"]["txHash"])): word(2)}}),
        R, "replay_slot_set")
    mut("later-use-is-the-leg", NH, use(lambda x: x.__setitem__(2, own_leaf)), R, "replay_slot_set")
    mut("later-use-of-another-hash", NH, use(lambda x: x[1].__setitem__(1, bad)), R, "state_events")
    mut("later-use-by-the-block", NH, lambda c: renumber(c.c[Z]["legRun"], -10 ** 1), R, "replay_slot_set")
    mut("later-use-after-the-state", NH, lambda c: renumber(c.c[Z]["legRun"], 10 ** 6), R, "replay_slot_set")

    # ---------------------------------------------------------------- C07 review 4
    # B1: the places of the verifiers. The files of the swap hold what the real kernel wrote; a list that only grows gives another order
    for n in (NSW, NSA):
        k4 = unhex(bases[n]["leg"]["kernel"])
        a0, a1, h0, h1 = (word(slot(bases[n], k4, i)) for i in (2, 3, 6, 7))
        mut("verifiers-in-the-order-they-came", n, lambda c, k4=k4, v=(a0, a1, h0, h1): c.state({k4: {2: v[1], 3: v[0], 6: v[3], 7: v[2]}}), R, H)
        mut("code-hashes-swapped", n, lambda c, k4=k4, v=(a0, a1, h0, h1): c.state({k4: {6: v[3], 7: v[2]}}), R, H)
        mut("a-third-verifier-in-the-state", n, lambda c, k4=k4: c.state({k4: {4: word(unhex(OTHER))}}), R, H)
        mut("a-code-hash-in-a-free-place", n, lambda c, k4=k4: c.state({k4: {9: b"\x11" * 32}}), R, H)
    i_rm = bases[NRA][O]["epochs"][0]["event"]["logIndex"] - 2

    def added_again(r):  # the removal of a verifier shown as another addition of it
        x = next(x for x in r[3] if x[1][:1] == [ref.T_REMOVED])
        x[1][0], x[2] = ref.T_ADDED, unhex(row["adapterCodeHash"])
    mut("verifier-added-twice", NSA, lambda c: c.relog(1, edit_r=added_again), R, H)

    def swapped(r):  # the addition before the removal
        r[3][i_rm], r[3][i_rm + 1] = r[3][i_rm + 1], r[3][i_rm]
    mut("changes-of-a-control-in-another-order", NRA, lambda c: c.relog(0, edit_r=swapped), R, H)
    # B4: a run cannot explain the slot of a CONTROL, nor a CONTROL that of a run
    for n, topic in ((NH, ref.T_CONTROL), (NHC, ref.T_EXECUTED)):
        mut("later-use-of-the-other-kind", n, lambda c, t=topic: c.relog(c.c[Z]["legRun"], edit_r=log(c.c[Z]["legRun"]["logIndex"], lambda x: x[1].__setitem__(0, t))), R, "state_events")
    js("later-use-hidden", NHC, [Z, "legRun"], None, R, "replay_slot_set")
    mut("log-event-of-the-other-kind", K, lambda c: c.relog(O, edit_r=log(c.c[O]["event"]["logIndex"], lambda x: x[1].__setitem__(0, ref.T_EXECUTED))), R, "executed_log")
    # another leg's event of the other kind under the same hash does not say that ours ran
    js("shown-as-run-by-the-control", NUC, [O], lambda o: dict(o, status="executed", reason=None, parent=None, created=None, afterRun=None, epochs=[],
                                                               event=o["epochs"][-1]["event"]), R, "addition_core")

    def ran_by_control(c):
        o = c.c[O]
        c.c[O] = dict(o, status="executed", reason=None, parent=None, created=None, afterRun=None, epochs=[], event=o["epochs"][-1]["event"])
        c.c["state"] = None
    mut("shown-as-run-by-the-control-without-state", NUC, ran_by_control, R, "executed_log")
    # B4: the release in force is neither always the first nor always the last, and the code hash of its row counts
    for n in (NW, NP, E):
        other("a-release-before-and-one-after", n, "three-releases", "verified", None)
        js("release-of-an-earlier-time", n, ["release"], {"id": "before", "sha256": tohex(sha256(canonical(lists["three-releases"]["releases"][0])))},
           R, "release_not_in_force", release="three-releases")
    other("adapter-with-other-code", NW, "adapter-other-code", R, "authorization_status")
    other("adapter-with-other-code", NP, "adapter-other-code", "verified", None, f=lambda c: c.prune(lists["adapter-other-code"]))
    other("adapter-with-other-code", NS, "adapter-other-code", R, "authorization_status")
    # B4: two blocks may have one time
    at_d = lambda n: uint(rlp_decode(unhex(bases[n][O]["block"]))[11])
    mut("parent-with-the-same-time", NE, lambda c: older(c, at_d(NE)), "verified", None)
    mut("parent-with-the-same-time", NP, lambda c: older(c, at_d(NP)), R, "canonical_choice")
    # N1: the next log is of the same anchor
    mut("later-proof-ledger-event-address", NPL, lambda c: c.relog(c.c[Z]["proofs"][0]["event"], edit_r=log(c.c[Z]["proofs"][0]["event"]["logIndex"] + 1, lambda x: x.__setitem__(0, unhex(OTHER)))), R, "state_events")
    # N2: a run of afterTx after D is shown, and the slot at W is empty
    def run_without_slot(c):
        x = copy.deepcopy(bases[NAL][Z]["afterRun"])
        renumber(x, number_of(c.c[O]["block"]) + 1 - number_of(x["header"]))
        c.relog(x, edit_r=log(x["logIndex"], lambda y: y[1].__setitem__(1, first["afterTx"])))
        ended(c, afterRun=x)
    mut("after-tx-shown-and-the-slot-empty", "not-executed-after-tx-later-state-synthetic", run_without_slot, R, "after_tx_unproven")

    # a leg that ran in the block of its proof: the proof comes first (6.5)
    mut("proof-and-run-in-one-block", E, one_block(0, 1), "verified", None)
    mut("run-before-its-proof-in-one-block", E, one_block(1, 0), R, "intent_proven_log")

    # ---------------------------------------------------------------- 2, 8, 9 container, additions, requirements
    def file(additions, **more):
        return lambda c: canonical(dict({"format": "zkev-file/1", "segments": [], "core": core_of(c.c), "additions": additions(core_of(c.c))}, **more))
    core_of = lambda c: {k: x for k, x in c.items() if k != "state"}
    h = lambda c: tohex(sha256(canonical(core_of(c))))
    fin = lambda c, **k: dict({"block": tohex(keccak(unhex(c[O]["block"]))), "core": h(c), "evidence": "0x00", "format": "zkev-add/1", "kind": "finality", "level": 2}, **k)
    mut("file-without-additions", E, file(lambda c: []), "verified", None)
    mut("file-unknown-key", E, file(lambda c: [], note=1), R, "format")
    mut("addition-not-an-object", E, file(lambda c: [1]), R, "format")
    mut("file-above-64-mib", E, lambda c: b" " * ((64 << 20) + 1), "unverifiable", "too_large")
    mut("addition-unknown-kind", E, file(lambda c: [fin(c, kind="outcome_proof")]), R, "addition_unknown")
    mut("addition-of-another-core", E, file(lambda c: [fin(bases[K])]), R, "addition_core")
    mut("addition-extra-key", E, file(lambda c: [fin(c, note=1)]), R, "format")
    mut("addition-repeated", E, file(lambda c: [fin(c), fin(c)]), R, "format")
    mut("finality-junk", E, file(lambda c: [fin(c)]), R, "finality_invalid")
    mut("finality-level-1", E, file(lambda c: [fin(c, level=1)]), R, "finality_invalid")
    mut("finality-for-another-block", E, file(lambda c: [fin(c, block="0x" + "11" * 32)]), R, "finality_invalid")
    two = lambda f: lambda c: canonical(dict(c.out(), additions=f(c.out()["additions"][0])))
    mut("state-twice", NWL, two(lambda a: [a, a]), R, "format")
    # several states of one core, each from another day (9.2): all are checked
    assert files[NAL]["core"] == files[NSL]["core"]
    pair = sorted([files[NAL]["additions"][0], files[NSL]["additions"][0]], key=lambda a: a["block"])
    both = lambda f: lambda c: canonical(dict(c.out(), additions=f(copy.deepcopy(pair))))
    mut("two-states", NAL, both(lambda p: p), "verified", None)
    mut("two-states-in-another-order", NAL, both(lambda p: p[::-1]), R, "format")
    for i in (0, 1):
        mut("two-states-one-hides-a-run-%d" % i, NAL, both(lambda p: p[i]["later"].update(afterRun=None) or p), R, "after_tx_unproven")
        mut("two-states-one-without-a-node-%d" % i, NAL, both(lambda p: p[i]["nodes"].pop(3) and p), "unverifiable", "state")
    mut("two-states-one-block-not-known", NAL, both(lambda p: p), "unverifiable", "block_authentication", block=genuine(NAL))
    mut("state-of-another-core", NWL, two(lambda a: [dict(a, core=h(bases[NW]))]), R, "addition_core")
    mut("state-unknown-key", NWL, two(lambda a: [dict(a, note=1)]), R, "format")
    mut("state-before-finality", NWL, two(lambda a: [a, dict(fin(bases[NWL]), core=a["core"])]), R, "format")
    mut("finality-required", E, lambda c: None, "unverifiable", "finality_level", require=("finality:2",))
    mut("authority-required", E, lambda c: None, "unverifiable", "authority", require=("authority",))


# ------------------------------------------------------------------ helpers on a core
def one_block(proof, run):
    """the proof and the run in one block, at these places"""
    def f(c):
        import gen_vectors as g
        a, o = c.c["authorization"]["event"], c.c["outcome"]["event"]
        parts = {proof: g.open_tries(a), run: g.open_tries(o)}
        key = lambda i: rlp_encode(minimal(i))
        h, tries = rlp_decode(unhex(o["header"])), []
        for k in (0, 1):
            h[4 + k], store = sim.build_trie([(key(i), parts[i][k]) for i in (0, 1)])
            tries.append((h[4 + k], store))
        for x, i in ((a, proof), (o, run)):
            nodes = set()
            for root, store in tries:
                rec = sim.Recorder(store, root)
                rec.get(root, key(i))
                nodes |= set(rec.nodes())
            x.update(header=tohex(rlp_encode(h)), index=i, nodes=sorted(nodes, key=lambda y: keccak(unhex(y))))
        c.c["outcome"]["block"] = o["header"]
    return f


def number_of(header):
    return uint(rlp_decode(unhex(header))[8])


def renumber(inc, by):
    """another number in the header of an event: nothing in the event contradicts it"""
    h = rlp_decode(unhex(inc["header"]))
    h[8] = minimal(uint(h[8]) + by)
    inc["header"] = tohex(rlp_encode(h))


def retime(header, by):
    h = rlp_decode(unhex(header))
    h[11] = minimal(uint(h[11]) + by)
    return tohex(rlp_encode(h))


def open_log(core, where, more=0):
    inc = core[where]["event"]
    h = decode_header(unhex(inc["header"]))
    x = decode_receipt(Nodes(inc["nodes"], "").get(h["receipts"], rlp_encode(minimal(inc["index"]))))[2][inc["logIndex"] + more]
    return x["topics"], x["data"]


def slot(core, address, key):
    st = State(decode_header(unhex(core["state"]["block"]))["state"], Nodes(core["state"]["nodes"], ""))
    return int.from_bytes(st.slot(st.account(address), key), "big")


def absent_height(core, lc):
    """a height for which the nodes in the file already prove that the light client has no record"""
    st = State(decode_header(unhex(core["state"]["block"]))["state"], Nodes(core["state"]["nodes"], ""))
    a = st.account(lc)
    for x in range(19210665, 19210665 + 200000):
        b = keccak(word(x) + word(3))
        try:
            if all(st.slot(a, plus(b, j)) == bytes(32) for j in range(3)):
                return x
        except Missing:
            pass
    raise AssertionError("no height found")


def retype(c):
    import gen_vectors as g
    inc = c.c["outcome"]["event"]
    tx, rc = g.open_tries(inc)
    was = inc["header"]
    inc.update(g.seal(inc, tx, b"\x01" + rc[1:]))
    c.reheader(was, inc["header"])


def late(c):
    renumber(c.c["authorization"]["event"], 10 ** 6)


# ------------------------------------------------------------------ pairs of exported proofs: one statement, both stacks
def pair_vectors(proofs):
    """proofs: [{name, programs: [A, B], publicValues, proofA, proofB}] from real files"""
    known = sorted({tuple(p["programs"]) for p in proofs})
    out = []

    def add(name, source, p, verdict, reason=None):
        out.append(dict(p, name="pair/" + name, source=source, programs=[list(x) for x in known], expect={"verdict": verdict, "reason": reason}))
    for p in proofs:
        good = {"programA": p["programs"][0], "programB": p["programs"][1], "publicValuesA": p["publicValues"], "publicValuesB": p["publicValues"],
                "proofA": p["proofA"], "proofB": p["proofB"]}
        src = "accumulate-zk-lightclient proofs/" + p["name"]
        add(p["name"], src, good, "verified")
    g = {p["name"]: p for p in proofs}
    first, second = g["v4n-bvn1-*-intent4"], g["v4n-bvn2-*-intent4"]
    base = {"programA": first["programs"][0], "programB": first["programs"][1], "publicValuesA": first["publicValues"],
            "publicValuesB": first["publicValues"], "proofA": first["proofA"], "proofB": first["proofB"]}

    def m(name, reason, **k):
        p = dict(base)
        for key, v in k.items():
            p[key] = v(p[key]) if callable(v) else v
        add(name, "mutation of v4n-bvn1-*-intent4", p, "refused", reason)
    step = g["v4n-bvn1-*-step"]
    from bn254 import R
    P = 21888242871839275222246405745257275088696311157297823662689037894645226208583
    both = lambda i, v: {k: (lambda h: h[:2 + 64 * i] + v.hex() + h[2 + 64 * (i + 1):]) for k in ("publicValuesA", "publicValuesB")}
    at = lambda o, v: lambda h: h[:2 + 2 * o] + v.hex() + h[2 + 2 * (o + len(v)):]
    m("stack-a-missing", "stack_missing", proofA=None)
    m("stack-b-missing", "stack_missing", proofB=None)
    m("program-b-missing", "stack_missing", programB=None)
    m("values-differ-by-one-bit", "public_values_mismatch_between_stacks", publicValuesB=flip(-1))
    m("values-of-another-intent-in-one-stack", "public_values_mismatch_between_stacks", publicValuesB=second["publicValues"])
    m("programs-of-the-step", "groth16_a", programA=step["programs"][0], programB=step["programs"][1])
    m("programs-swapped", "program_id", programA=first["programs"][1], programB=first["programs"][0])
    m("program-a-of-the-step", "program_id", programA=step["programs"][0])
    m("proofs-swapped", "proof_length", proofA=first["proofB"], proofB=first["proofA"])
    m("both-proofs-of-another-intent", "groth16_a", proofA=second["proofA"], proofB=second["proofB"])
    m("proof-b-of-another-intent", "groth16_b", proofB=second["proofB"])
    for i in range(19):
        m("word-%d-altered" % i, "groth16_a", **both(i, bytes(31) + b"\x77"))
    m("values-empty", "groth16_a", publicValuesA="0x", publicValuesB="0x")
    m("values-appended", "groth16_a", publicValuesA=lambda h: h + "00", publicValuesB=lambda h: h + "00")
    m("a-appended", "trailing_bytes", proofA=lambda h: h + "00")
    m("b-appended", "trailing_bytes", proofB=lambda h: h + "00" * 32)
    m("a-truncated", "proof_length", proofA=lambda h: h[:-64])
    m("b-truncated", "proof_length", proofB=lambda h: h[:-64])
    m("a-empty", "proof_length", proofA="0x")
    m("a-exit-code-1", "exit_code", proofA=at(4, word(1)))
    m("a-vk-root-zero", "vk_root", proofA=at(36, bytes(32)))
    m("a-nonce", "groth16_a", proofA=at(68, word(12345)))
    m("a-nonce-above-the-field", "groth16_a", proofA=at(68, b"\xff" * 32))
    m("a-nonce-plus-r", "groth16_a", proofA=lambda h: at(68, word(int.from_bytes(unhex(h)[68:100], "big") + R))(h))
    m("a-selector-of-6.0.0", "selector", proofA=at(0, bytes.fromhex("0e78f4db")))
    m("b-selector-zero", "selector", proofB=at(0, bytes(4)))
    for s, o in (("a", 100), ("b", 4)):
        k = "proof" + s.upper()
        val = lambda i, o=o, k=k: int.from_bytes(unhex(base[k])[o + 32 * i:o + 32 * i + 32], "big")
        why = "groth16_" + s
        m(s + "-point-a-plus-p", why, **{k: at(o, word(val(0) + P))})
        m(s + "-point-a-negated", why, **{k: at(o + 32, word(P - val(1)))})
        m(s + "-point-a-infinity", why, **{k: at(o, bytes(64))})
        m(s + "-point-b-plus-p", why, **{k: at(o + 64, word(val(2) + P))})
        m(s + "-point-b-plus-a-cofactor-point", why, **{k: at(o + 64, plus_cofactor([val(i) for i in range(2, 6)]))})
        m(s + "-point-b-infinity", why, **{k: at(o + 64, bytes(128))})
        m(s + "-point-b-real-part-first", why, **{k: at(o + 64, word(val(3)) + word(val(2)) + word(val(5)) + word(val(4)))})
        m(s + "-point-b-outside-the-subgroup", why, **{k: at(o + 64, outside_subgroup())})
        m(s + "-point-c-off-the-curve", why, **{k: at(o + 192, word(1) + word(1))})
        m(s + "-all-zero", why, **{k: at(o, bytes(256))})
    # a proof of the same statement with other bytes: Groth16 proofs can be re-randomised, and that is not an attack
    p = dict(base, proofB=rerandomised(base["proofB"]))
    add("b-rerandomised", "v4n-bvn1-*-intent4, stack B proof re-randomised", p, "verified")
    return out


def plus_cofactor(v):
    """the proof's point B plus a point whose order divides the cofactor: on the curve, outside the subgroup"""
    import bn254 as b
    raw = outside_subgroup()
    x = [int.from_bytes(raw[i:i + 32], "big") for i in range(0, 128, 32)]
    t = b.mul(b.g2_add, ((x[1], x[0]), (x[3], x[2])), b.R)
    assert t is not None
    q = b.g2_add(((v[1], v[0]), (v[3], v[2])), t)
    return word(q[0][1]) + word(q[0][0]) + word(q[1][1]) + word(q[1][0])


def outside_subgroup():
    """a point of the twist that is not in the subgroup of order R, imaginary parts first"""
    import bn254 as b
    for x in range(1, 100):
        rhs = b.f2add(b.f2mul(b.f2mul((x, 0), (x, 0)), (x, 0)), b.B2)
        y = f2_sqrt(rhs)
        if y and not b.g2_in_subgroup(((x, 0), y)):
            return word(0) + word(x) + word(y[1]) + word(y[0])
    raise AssertionError


def f2_sqrt(a):
    """a square root in Fp2 for p = 3 mod 4, or None"""
    import bn254 as b
    P = b.P
    a1 = b.f2pow(a, (P - 3) // 4)
    alpha, x0 = b.f2mul(b.f2mul(a1, a1), a), b.f2mul(a1, a)
    x = b.f2mul((0, 1), x0) if alpha == (P - 1, 0) else b.f2mul(b.f2pow(b.f2add((1, 0), alpha), (P - 1) // 2), x0)
    return x if b.f2mul(x, x) == a else None


def rerandomised(seal):
    """A' = A * 1/r, B' = B * r, C' = C: the same pairing product"""
    import bn254 as b
    raw = unhex(seal)
    v = [int.from_bytes(raw[4 + 32 * i:36 + 32 * i], "big") for i in range(8)]
    r = 7
    a = b.mul(b.g1_add, (v[0], v[1]), pow(r, -1, b.R))
    q = b.mul(b.g2_add, ((v[3], v[2]), (v[5], v[4])), r)
    return tohex(raw[:4] + word(a[0]) + word(a[1]) + word(q[0][1]) + word(q[0][0]) + word(q[1][1]) + word(q[1][0]) + raw[196:])


def step_vectors(row, real):
    """the paths alone (C07 C7), with real proofs of BVN1 and few steps in a segment. real: {(from, to): direct step}.
    -> [(name, size, named, steps, segment files, verdict, reason)]"""
    out = []
    w = lambda s: words(unhex(s["publicValues"]))
    cp = int(row["checkpoint"]["height"])
    main, at = [], cp
    while at != 19700964:  # every real step but one backfill: from 19675396 the light client took 19675920 by `update` and 19675919 by `backfill`
        s = real[max(k for k in real if k[0] == at)]
        main.append(s)
        at = int(s["to"])
    side = real[19675396, 19675919]
    hash_of = {row["checkpoint"]["height"]: row["checkpoint"]["headerHash"], side["to"]: tohex(w(side)[9]), **{s["to"]: tohex(w(s)[9]) for s in main}}
    until = lambda h: main[:next(i for i, s in enumerate(main) if int(s["to"]) == h) + 1]

    def make(size, ups, backs, seg=lambda g: None, end=b""):
        files = {}

        def path(steps, to=None):
            p = {"rest": steps[len(steps) // size * size:], "segments": [], "to": to or steps[-1]["to"]}
            for i in range(len(steps) // size):
                g = {"chainId": row["chainId"], "format": "zkev-seg/1", "lightClient": row["lightClient"], "steps": steps[i * size:][:size]}
                seg(g)
                raw = canonical(g) + end
                p["segments"].append(tohex(sha256(raw)))
                files[tohex(sha256(raw))] = tohex(raw)
            return p
        return {"backfills": [path(b) for b in backs], "updates": path(ups, None if ups else str(cp))}, files

    def add(name, want, named=(19675919, 19700964), size=3, ups=main, backs=([side],), change=lambda s, f: None, **kw):
        s, f = copy.deepcopy(make(size, ups, backs, **kw))
        hashes = {str(h): hash_of[str(h)] for h in named}
        change(s, f)
        out.append((name, size, hashes, s, f, *want))
    R = lambda why: ("refused", why)
    ok, U = ("verified", None), "updates"
    n = len(main)

    def first(f, i=0):
        """change step i of the first update segment, under its new name"""
        def g(s, files):
            name = s[U]["segments"][0]
            x = json.loads(unhex(files.pop(name)))
            f(x["steps"][i])
            raw = canonical(x)
            s[U]["segments"][0] = tohex(sha256(raw))
            files[tohex(sha256(raw))] = tohex(raw)
        return g
    word_ = lambda i, v: lambda s: s.update(publicValues=tohex(b"".join(v if j == i else x for j, x in enumerate(w(s)))))
    add("every-step", ok)
    for size in (1, 2, n - 1, n, n + 1, 100):
        add("segments-of-%d" % size, ok, size=size)
    add("the-checkpoint-alone", ok, named=(cp,), ups=[], backs=())
    add("no-backfill", ok, named=(19700964,), backs=())
    add("two-backfills", ok, named=(19675919, 19675920), ups=until(19675396), backs=([side], [real[19675396, 19675920]]))
    add("the-start-of-a-backfill-is-the-last-one-needed", ok, named=(19675919,), ups=until(19675396))
    add("a-segment-in-a-backfill", ok, size=1)
    add("one-more-update-than-the-backfill-needs", R("step_not_needed"), named=(19675919,), ups=until(19675920))
    add("two-backfills-in-the-other-order", R("step_not_needed"), named=(19675919, 19675920), ups=until(19675396), backs=([real[19675396, 19675920]], [side]))
    add("a-backfill-nobody-names", R("step_not_needed"), named=(19700964,))
    add("a-backfill-given-twice", R("step_not_needed"), backs=([side], [side]))
    add("a-named-height-without-a-path", R("step_chain_gap"), backs=())
    add("the-backfill-starts-after-the-updates", R("step_chain_gap"), named=(19675919,), ups=until(19673014))
    add("another-hash-at-the-backfilled-height", R("header_hash"), change=lambda s, f: None, named=(19675919, 19700964))
    out[-1][2]["19675919"] = hash_of["19675920"]
    add("a-segment-is-missing", ("unverifiable", "segment_missing"), change=lambda s, f: f.pop(s[U]["segments"][1]) and None)
    add("a-segment-of-the-backfill-is-missing", ("unverifiable", "segment_missing"), size=1, change=lambda s, f: f.pop(s["backfills"][0]["segments"][0]) and None)

    def exchange(s, f):
        a, b = s[U]["segments"][:2]
        f[a], f[b] = f[b], f[a]
    add("a-file-under-the-name-of-another", R("segment_hash"), change=exchange)
    add("two-segments-change-places", R("step_chain_gap"), change=lambda s, f: s[U]["segments"].insert(0, s[U]["segments"].pop(1)))
    add("a-segment-is-left-out", R("step_chain_gap"), change=lambda s, f: s[U]["segments"].pop(1) and None)
    add("a-segment-of-two-steps", R("step_cut"), seg=lambda g: len(g["steps"]) == 3 and g["steps"].pop() and None)
    add("a-segment-of-another-light-client", R("segment_format"), seg=lambda g: g.update(lightClient="0x" + "11" * 20))
    add("a-segment-of-another-chain", R("segment_format"), seg=lambda g: g.update(chainId="8453"))
    add("a-segment-with-a-line-end", R("segment_format"), end=b"\n")

    def uncut(s, f):
        s[U].update(segments=s[U]["segments"][:-1], rest=json.loads(unhex(f[s[U]["segments"][-1]]))["steps"] + s[U]["rest"])
    add("a-full-segment-in-the-core", R("step_cut"), change=uncut)
    add("another-end", R("step_not_needed"), change=lambda s, f: s[U].update(to="19675920"))
    flip_a = lambda s: s.update(proofA=flip(131)(s["proofA"]))
    add("a-wrong-proof-in-a-segment", R("groth16_a"), change=first(flip_a, 2))
    add("a-wrong-proof-in-a-backfill", R("groth16_a"), change=lambda s, f: flip_a(s["backfills"][0]["rest"][0]))
    add("another-hash-in-a-segment", R("groth16_a"), change=first(word_(9, b"\x11" * 32), 2))
    for i, nm in ((4, "hash"), (5, "validators"), (6, "seconds"), (7, "nanoseconds")):
        add("a-segment-starts-from-another-%s" % nm, R("step_statement"), change=first(word_(i, word(7)), 1))
        add("a-backfill-starts-from-another-%s" % nm, R("step_statement"), change=lambda s, f, i=i: word_(i, word(7))(s["backfills"][0]["rest"][0]))
    add("a-backfill-of-two-items", R("step_statement"), change=lambda s, f: word_(15, word(2))(s["backfills"][0]["rest"][0]))
    add("an-update-of-two-items", R("groth16_a"), change=first(word_(15, word(2))))
    return out
