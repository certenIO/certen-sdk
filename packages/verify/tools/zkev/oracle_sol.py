#!/usr/bin/env python3
"""The second oracle: the real contracts judge what a contract can judge in each vector.

It replays the recorded Base Sepolia transactions on a local anvil (same bytes, so the same verifiers, light client and anchor at the
same addresses; the code hashes are compared with the release list) and asks them by eth_call:
  intent   the anchor, with the call data of the vector's proof transaction, in the state just before the real proof
  steps    the light client, with the step's values and proofs, in the state just before the real step; only steps that the vector changed.
           A step with other program ids goes to the two verifiers, since a call to the light client carries no program ids
           The real payment on the contracts of DevNet.BVN3 was made after the recorded history. Its proofs go to the two verifiers too: all partitions
           of one chain share them
  a, b     for a pair: each stack's verifier
Answers are "accept", "revert", or null where the vector holds nothing that a contract would see; "why" then says so.

usage: python oracle_sol.py <sources folder> <release-list.json> <fixtures/zk>      writes <sources folder>/solidity.json
needs: anvil on PATH. Uses only localhost.
"""
import json, os, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import build_sim as sim, gen_vectors as gen  # noqa: E402
from build_sim import H, rpc  # noqa: E402

SP1 = keccak(b"verifyProof(bytes32,bytes,bytes)")[:4]
RISC0 = keccak(b"verify(bytes,bytes32,bytes32)")[:4]


JUDGED = ("programA", "programB", "publicValues", "proofA", "proofB")


def dynamic(parts):
    """abi.encode of a mix of words (32 bytes) and ("bytes", data)"""
    head, tail = b"", b""
    for p in parts:
        if isinstance(p, tuple):
            head += word(32 * len(parts) + len(tail))
            tail += word(len(p[1])) + p[1] + bytes(-len(p[1]) % 32)
        else:
            head += p
    return head + tail


WHY = []
# the first four bytes of the contracts' errors; "" is a revert without data (a failed curve operation or a decoding error)
ERRORS = {
    "0x10dfc033": "WrongChain",
    "0x110a6b49": "TimeWentBack",
    "0x19958d5c": "WrongGuestVersion",
    "0x1fcf9177": "InvalidExitCode",
    "0x3ffc31ac": "WrongEvmChain",
    "0x439cc0cd": "VerificationFailed",
    "0x4eb4f9fb": "ValueOutOfRange",
    "0x7fcdd1f4": "ProofInvalid",
    "0x88e0c300": "LedgerHeaderNotAccepted",
    "0x8a9dc592": "BadPublicValuesLength",
    "0x988066a1": "WrongVerifierSelector",
    "0x9ffbe84d": "WrongAnchor",
    "0xa2c34076": "NotForward",
    "0xa54f8e27": "PublicInputNotInField",
    "0xb8b38d4c": "SelectorMismatch",
    "0xc1fbf656": "HeaderNotAccepted",
    "0xd58aec58": "InvalidVkRoot",
    "0xf88c4e49": "WrongStatement",
    "0xfba57680": "NotFromHead",
}


def ask(to, data, at=("latest", None)):
    """at: the state (a block) and the clock (the time of the original transaction, which is later than that block)"""
    clock = [{}, {"time": hex(at[1])}] if at[1] else []
    try:
        rpc("eth_call", {"to": to, "data": tohex(data), "gas": hex(10_000_000)}, at[0], *clock)
        return "accept"
    except RuntimeError as e:
        if "revert" not in str(e).lower():
            raise
        data = str(e).partition("'data': '")[2][:10]
        WHY.append(ERRORS.get(data, data if len(data) == 10 else "no data"))
        if os.environ.get("ZKEV_SHOW"):
            print("   ", to, block, str(e)[:300])
        return "revert"


def main(src, releases, fix):
    s = sim.Sim(json.load(open(os.path.join(src, "base-sepolia-history.json"))), "none", json.load(open(releases)))
    row = s.row
    anvil = subprocess.Popen(["anvil", "--port", str(sim.PORT), "--chain-id", str(sim.CHAIN), "--timestamp", str(s.h[s.order[0]]["ts"] - 10),
                              "--block-base-fee-per-gas", "0", "--gas-limit", "100000000", "--hardfork", "prague", "--silent"])
    try:
        for _ in range(100):
            try:
                rpc("eth_chainId")
                break
            except OSError:
                time.sleep(0.1)
        out = run(s, row, src, fix)
    finally:
        anvil.terminate()
        anvil.wait()
    open(os.path.join(src, "solidity.json"), "wb").write((json.dumps(out, indent=1, sort_keys=True) + "\n").encode())


def run(s, row, src, fix):
    rpc("anvil_setBalance", tohex(s.kernel), "0x64")
    groups = []
    for h in s.order:
        if groups and s.h[groups[-1][0]]["ts"] == s.h[h]["ts"]:
            groups[-1].append(h)
        else:
            groups.append([h])
    before, steps, proofs = {}, {}, {}
    for g in groups:
        n = s.send(g)
        for h in g:
            before[h] = hex(n - 1), s.h[h]["ts"]
            x = H(s.h[h]["tx"]["input"])
            to = s.h[h]["tx"]["to"]
            if to == row["lightClient"] and x[:4] in (SEL_UPDATE, SEL_BACKFILL):
                pv = x[4 + 96 + 32:]
                steps[int.from_bytes(pv[8 * 32:9 * 32], "big")] = (h, x[:4])
            if to == row["anchor"] and x[:4] == SEL_PROVE:
                proofs[tohex(x[4 + 96 + 32 + 8 * 32:][:32])] = h
    for k, c in (("anchor", "anchorCodeHash"), ("lightClient", "lightClientCodeHash"), ("verifierA", "verifierACodeHash"), ("verifierB", "verifierBCodeHash")):
        assert tohex(keccak(H(rpc("eth_getCode", row[k], "latest")))) == row[c], "not the code of the release: " + k
    print("replayed", len(s.order), "transactions;", len(steps), "steps,", len(proofs), "proofs; the code is that of the release")

    def ask_a(program, pv, proof):
        return ask(row["verifierA"], SP1 + dynamic([program, ("bytes", pv), ("bytes", proof)]))

    def ask_b(image, pv, seal):
        return ask(row["verifierB"], RISC0 + dynamic([("bytes", seal), image, sha256(pv)]))

    def step(x, ours=True):
        if x["proofA"] is None or x["proofB"] is None:
            return None
        pv, a, b = unhex(x["publicValues"]), unhex(x["proofA"]), unhex(x["proofB"])
        if not ours or (x["programA"], x["programB"]) != (row["stepProgramA"], row["stepProgramB"]):
            both = ask_a(unhex(x["programA"]), pv, a), ask_b(unhex(x["programB"]), pv, b)
            return "accept" if both == ("accept", "accept") else "revert"
        h, sel = steps[x["real"]]
        return ask(row["lightClient"], sel + abi_tuple([abi_bytes(pv), abi_bytes(a), abi_bytes(b)]), before[h])

    bases = {f[:-5]: json.load(open(os.path.join(fix, "bases", f))) for f in sorted(os.listdir(os.path.join(fix, "bases")))}
    out = {}
    for v in json.load(open(os.path.join(fix, "core-vectors.json"))):
        raw, base = gen.vector_bytes(v, bases), sim.view(bases[v["base"]])
        mark = len(WHY)
        got = {"intent": None, "steps": None, "errors": [], "why": "nothing that the vector changes is seen by a contract"}
        out[tohex(sha256(raw))] = got
        own = v["name"] == v["base"]
        if "ops" not in v:
            continue
        auth, old = json.loads(raw), base["authorization"]
        auth = auth.get("core", auth).get("authorization")
        ev = auth["event"] if isinstance(auth, dict) else None
        ours = old["anchor"] in (None, row["anchor"])

        def call(inc):
            try:
                tx = decode_envelope(gen.open_tries(inc)[0])
            except (ValueError, KeyError, IndexError, TypeError, Missing, Refused):
                return None
            return tx if tx["to"] is not None and tohex(tx["to"]) == (old["anchor"] or row["anchor"]) else None
        if isinstance(ev, dict) and (own or ev != old["event"]):
            tx = call(ev)
            if tx and (own or old["event"] is None or (call(old["event"]) or {"input": None})["input"] != tx["input"]):
                if not ours:
                    pv, a, b = direct_args(tx, unhex(old["anchor"]), (SEL_PROVE,), 608)
                    both = ask_a(unhex(row["intentProgramA"]), pv, a), ask_b(unhex(row["intentProgramB"]), pv, b)
                    got["intent"] = "accept" if both == ("accept", "accept") else "revert"
                else:
                    h = proofs.get(tohex(tx["input"][4 + 96 + 32 + 8 * 32:][:32])) or proofs[base["leg"]["txHash"]]
                    got["intent"] = ask(row["anchor"], tx["input"], before[h])
        answers = []
        if isinstance(auth, dict) and isinstance(auth["steps"], dict):
            try:
                now, was = sim.all_steps(auth["steps"]), sim.all_steps(old["steps"])
            except (KeyError, TypeError):
                now = was = []
            for x, o in zip(now, was) if len(now) == len(was) else ():
                if x.get("kind") == "direct" == o["kind"] and (own or any(x[k] != o[k] for k in JUDGED)):
                    answers.append(step(dict(x, real=int(o["to"])), ours))
        answers = [a for a in answers if a]
        if answers:
            got["steps"] = "revert" if "revert" in answers else "accept"
        if got["intent"] or got["steps"]:
            got["why"], got["errors"] = None, WHY[mark:]
    for p in json.load(open(os.path.join(fix, "pair-vectors.json"))):
        body = {k: p[k] for k in ("programA", "programB", "publicValuesA", "publicValuesB", "proofA", "proofB")}
        n = len(WHY)
        a = p["programA"] and p["proofA"] and ask_a(unhex(p["programA"]), unhex(p["publicValuesA"]), unhex(p["proofA"]))
        b = p["programB"] and p["proofB"] and ask_b(unhex(p["programB"]), unhex(p["publicValuesB"]), unhex(p["proofB"]))
        out[tohex(sha256(canonical(body)))] = {"a": a, "b": b, "errors": WHY[n:], "why": None}
    seen = {}
    for v in json.load(open(os.path.join(fix, "step-vectors.json"))):
        every = sim.all_steps(v["steps"]) + [x for f in v["segments"].values() for x in json.loads(unhex(f))["steps"]] + [x for h in v["hops"] for x in h["steps"]]
        every = [x for x in every if x["kind"] == "direct"]  # a wrapped step has no proof of its own
        n, said = len(WHY), set()
        for x in every:
            k = x["programA"], x["programB"], x["publicValues"], x["proofA"], x["proofB"]
            if k not in seen:
                seen[k] = {ask_a(unhex(k[0]), unhex(k[2]), unhex(k[3])), ask_b(unhex(k[1]), unhex(k[2]), unhex(k[4]))}
            said |= seen[k]
        out[tohex(sha256(canonical({k: v[k] for k in ("checkpoint", "hops", "named", "records", "segments", "size", "steps")})))] = {
            "steps": None if not every else "revert" if "revert" in said else "accept", "errors": WHY[n:], "why": None if every else "no step"}
    print("reverts by error:", {x: WHY.count(x) for x in sorted(set(WHY))})
    print(len(out), "vectors asked;", sum(x["why"] is None for x in out.values()), "had something for a contract")
    return out


if __name__ == "__main__":
    main(*sys.argv[1:4])
