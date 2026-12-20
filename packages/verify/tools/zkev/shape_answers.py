#!/usr/bin/env python3
"""What the reference takes as the form of a core, a segment file and the additions: small samples, with every value changed in many ways, and every
key left out or added. The TypeScript makes the same changes in the same order and has to give the same answers (test/helpers/zkev-byte-cases.ts).

usage: python shape_answers.py <sources folder>      writes shapes.json
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import release_list  # noqa: E402
import zkev_ref as ref  # noqa: E402
from zkev_lib import Refused, shape  # noqa: E402

H, A, X, TEXT = "0x" + "ab" * 32, "0x" + "cd" * 20, "0x01", "acc://a/k"
INC = {"header": X, "index": 1, "logIndex": 1, "nodes": [X]}
EPOCHS = [{"blockHash": H, "blockNumber": "7", "changes": [{"add": A, "codeHash": H}, {"remove": A}], "salt": H, "txHash": H}]
DIRECT = {"from": "1", "kind": "direct", "programA": H, "programB": H, "proofA": X, "proofB": X, "publicValues": X, "to": "2"}
WRAPPED = {"from": "1", "headerHash": H, "kind": "wrapped", "nanos": 5, "nextValidatorsHash": H, "seconds": "9", "to": "2"}
PATH = {"rest": [DIRECT, WRAPPED], "segments": [H], "to": "2"}
ADD = "zkev-add/1"
SAMPLES = {
    "core": {
        "authorization": {"accumulateReceipt": {"anchor": H, "entries": [{"hash": H, "right": True}]}, "adapter": A, "anchor": A, "event": INC, "lightClient": A, "status": "proven_on_chain",
                          "steps": {"backfills": [PATH], "updates": PATH}},
        "format": "zkev/1", "intent": {"transaction": X},
        "kernel": {"controlUrl": TEXT, "creationHash": H, "launchCodeHashes": [H], "launchVerifiers": [A], "principalUrl": TEXT, "salt": H},
        "leg": {"chainId": "1", "kernel": A, "kind": 1, "legIndex": 1, "time": "1", "txHash": H},
        "outcome": {"afterRun": INC, "block": X, "created": INC, "epochs": EPOCHS, "event": INC, "parent": X, "reason": "window_passed", "status": "executed"},
        "release": {"id": "one", "sha256": H}},
    "segment": {"chainId": "1", "format": "zkev-seg/1", "lightClient": A, "steps": [DIRECT, WRAPPED]},
    "control": {"event": INC, "format": ADD, "kind": "control"},
    "finality": {"block": H, "core": H, "evidence": X, "format": ADD, "kind": "finality", "level": 2},
    "hop": {"format": ADD, "from": "1", "kind": "hop", "steps": [DIRECT, WRAPPED], "to": "2"},
    "records": {"block": X, "core": H, "format": ADD, "kind": "records", "nodes": [X]},
    "state": {"block": X, "core": H, "epochEnds": {"after": [X], "before": [X]}, "format": ADD, "kind": "state",
              "later": {"afterRun": INC, "epochs": EPOCHS, "legRun": INC, "proofs": [{"adapter": A, "event": INC}]}, "nodes": [X]},
    "list": {"format": "certen-release-list/1", "readAt": "1", "releases": [{
        "deployments": [{**{k: A for k in ("adapter", "anchor", "lightClient", "verifierA", "verifierB")},
                         **{k: H for k in ("adapterCodeHash", "anchorCodeHash", "lightClientCodeHash", "verifierACodeHash", "verifierBCodeHash", "chainIdHash",
                                           "intentProgramA", "intentProgramB", "stepProgramA", "stepProgramB", "aggProgramA", "aggProgramB")},
                         "allowedExecutorVersions": [9], "chainId": "1", "checkpoint": {"headerHash": H, "height": "1", "nextValsHash": H, "timeNanos": "1", "timeSeconds": "1"},
                         "minHeaderHeight": "1", "partition": "one", "requiredFlags": 17}],
        "effectAsserter": None, "id": "one",
        "kernels": [{"controlHashOffsets": [1], "creationCode": X, "creationHash": H, "deployer": A, "principalHashOffsets": [1], "runtimeCode": X}], "validFrom": "1"}]},
    "entry": {"format": "certen-release-entry/1", "id": "one", "sha256": H, "validFrom": "1"},
    "account": {"account": TEXT, "book": TEXT, "entries": [{"book": TEXT, "data": X, "mainChain": True, "position": "1", "release": X, "time": "1", "txHash": H, "void": "malformed"}],
                "format": "certen-release-list-published/1", "readAt": "1"},
}
WORDS = ["proven_on_chain", "not_proven_on_chain", "verifier_not_in_release", "executed", "not_executed", "epoch_moved", "after_tx_unused", "window_passed",
         "zkev/1", "zkev-seg/1", "zkev-add/1", "direct", "wrapped", "control", "finality", "hop", "records", "state", "other",
         "certen-release-list/1", "certen-release-entry/1", "certen-release-list-published/1", *release_list.VOID]
VALUES = [None, True, False, -1, 0, 1, 2, 3, 9, 10, 15, 16, 999999999, 1000000000, 29, 30, 255, 256, 24576, 24577, 2 ** 31, 2 ** 31 + 1, 1.5, "", "0", "1", "01", "+1", "1 ", "-1", "a",
          str(2 ** 64 - 1), str(2 ** 64), str(2 ** 256 - 1), str(2 ** 256), "9" * 79, "0x", "0x0", "0x00", "0X00", "0xAB", "0x0g", "x0x00", "0x00 ",
          *["0x" + "ab" * n for n in (19, 20, 21, 31, 32, 33)], "0x" + "ab" * 31 + "a", " ~", chr(31), chr(127), chr(233), "a" * 4096, "a" * 4097, [], [None], [""], ["0x00"], ["0x" + "ab" * 20], ["0x" + "ab" * 32], ["a"], ["1"], {}, *WORDS]


def places(v, at=()):
    """every value inside v, the outer ones first, keys in order"""
    yield at
    for k in sorted(v) if isinstance(v, dict) else range(len(v)) if isinstance(v, list) else ():
        yield from places(v[k], at + (k,))


def changed(v, at, f):
    if not at:
        return f(v)
    out = dict(v) if isinstance(v, dict) else list(v)
    out[at[0]] = changed(v[at[0]], at[1:], f)
    return out


def changes(v):
    for at in places(v):
        for x in VALUES:
            yield changed(v, at, lambda _: x)
        here = v
        for k in at:
            here = here[k]
        if isinstance(here, dict):
            for k in sorted(here):
                yield changed(v, at, lambda o: {i: o[i] for i in o if i != k})
            yield changed(v, at, lambda o: {**o, "more": 0})


def takes(v, form):
    try:
        shape(v, form)
        return "1"
    except Refused as e:
        assert e.reason == "format", e.reason
        return "0"


def main(folder):
    forms = {"core": ref.CORE, "segment": ref.SEGMENT_FILE, "list": release_list.USED, "entry": release_list.ENTRY, "account": release_list.LIST, **ref.ADDITIONS}
    assert set(forms) == set(SAMPLES)
    out = {}
    for name, v in SAMPLES.items():
        assert takes(v, forms[name]) == "1", name
        # an addition is found by its kind, so another kind is another form
        ask = (lambda x: takes(x, forms[name])) if name not in ref.ADDITIONS else (lambda x: takes(x, ref.ADDITIONS.get(x["kind"], lambda _: False)) if isinstance(x, dict) and isinstance(x.get("kind"), str) else "0")
        out[name] = {"answers": "".join(ask(x) for x in changes(v)), "sample": v}
    with open(os.path.join(folder, "shapes.json"), "w", newline="\n") as f:
        json.dump({"forms": out, "values": VALUES}, f, indent=None, sort_keys=True, separators=(",", ":"))
        f.write("\n")
    print({k: (x["answers"].count("1"), len(x["answers"])) for k, x in out.items()})


if __name__ == "__main__":
    main(sys.argv[1])
