#!/usr/bin/env python3
"""The third oracle: the light client project's own Python reference (accumulate-zk-lightclient spec/ref/zklc_ref.py, written by others)
judges the Accumulate transactions in the vectors: STATEMENTS I-2 and I-3, strict decoding, transaction hash, entry hash, account.

usage: python oracle_zklc.py <path of zklc_ref.py> <fixtures/zk>       writes sources/zklc.json, which gen_vectors.py puts in the manifest

Then the two decoders are compared on real transactions with one byte changed, dropped or repeated, at every place. A difference stops
the run. Expected, and counted: zklc_ref is the model of the program that proves intents, and refuses more than zkev/1's decoder does.
LATER names each such rule.
"""
import hashlib, importlib.util, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from zkev_lib import *  # noqa: E402,F403
import gen_vectors as gen  # noqa: E402


def theirs(ref, raw):
    ctx = ref._Ctx()
    try:
        tx, tx_hash, entry = ref.check_I2(ctx, raw)
        _, account, _ = ref.check_I3(ctx, tx, entry)
        return (tx_hash, entry, account), None
    except ref.Reject as e:
        return None, str(e)


def mine(raw):
    try:
        tx_hash, principal, items, entry = decode_transaction(raw)
    except (ValueError, IndexError):
        return None, False
    return (tx_hash, entry, sha256("".join(chr(ord(c) + 32) if "A" <= c <= "Z" else c for c in principal).encode("ascii"))), any(len(x) == 64 for x in items)


LATER = {"64 bytes long": 0,  # zkev/1 refuses the item later, and only for a proven leg (7.1)
         "B-1.26": 0,  # zkev/1 compares the account name with the kernel's URL later (kernel_source)
         "string is not UTF-8": 0, "field 5 not defined": 0, "field 6 not defined": 0, "field 7 not defined": 0, "field 8 not defined": 0}
# the last five: the contents of header fields 3 to 8 are not read (7.1)


def compare(ref, raw):
    """"accept" or "reject" as zklc_ref says; stops when the decoders differ in a way that is not explained above"""
    a, why = theirs(ref, raw)
    b, _ = mine(raw)
    later = [k for k in LATER if why and k in why] if a is None and b is not None else []
    for k in later:
        LATER[k] += 1
    if a != b and not later:
        raise SystemExit("the decoders differ: zklc_ref %s (%s), zkev %s\n%s" % (a, why, b, raw.hex()))
    return "accept" if a else "reject"


def main(path, fix):
    spec = importlib.util.spec_from_file_location("zklc_ref", path)
    ref = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ref)
    bases = {f[:-5]: json.load(open(os.path.join(fix, "bases", f))) for f in sorted(os.listdir(os.path.join(fix, "bases")))}
    out, real = {}, set()
    for v in json.load(open(os.path.join(fix, "core-vectors.json"))):
        raw = gen.vector_bytes(v, bases)
        try:
            c = json.loads(raw)
            c = c.get("core", c)
            txs = {"intent": c["intent"]["transaction"]}
            txs.update({"control-%d" % i: e["transaction"] for i, e in enumerate(c["outcome"]["epochs"])})
            txs = {k: unhex(x) for k, x in txs.items() if x is not None}
        except (ValueError, TypeError, KeyError, AttributeError):
            continue
        out[tohex(sha256(raw))] = {k: compare(ref, x) for k, x in sorted(txs.items())}
        if v["name"] == v["base"]:
            real.update(txs.values())
    said = [x for e in out.values() for x in e.values()]
    print("%d vectors, %d transactions: %d accepted, %d rejected" % (len(out), len(said), said.count("accept"), said.count("reject")))
    n = {"accept": 0, "reject": 0}
    for raw in sorted(real, key=len)[:8]:
        for i in range(len(raw)):
            for x in (raw[:i] + bytes([raw[i] ^ 1]) + raw[i + 1:], raw[:i] + bytes([raw[i] ^ 0x80]) + raw[i + 1:], raw[:i] + b"\0" + raw[i + 1:],
                      raw[:i] + raw[i + 1:], raw[:i] + raw[i:i + 1] + raw[i:], raw[:i]):
                n[compare(ref, x)] += 1
    print("altered transactions: %d accepted by both with equal hashes, %d rejected by zklc_ref; differences by rule: %s"
          % (n["accept"], n["reject"], LATER))
    v = {"reference": {"file": "accumulate-zk-lightclient spec/ref/zklc_ref.py", "sha256": hashlib.sha256(open(path, "rb").read()).hexdigest()}, "answers": out}
    open(os.path.join(HERE, "sources", "zklc.json"), "w", newline="\n").write(json.dumps(v, indent=0, sort_keys=True) + "\n")


if __name__ == "__main__":
    main(*sys.argv[1:3])
