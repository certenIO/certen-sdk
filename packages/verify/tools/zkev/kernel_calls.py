#!/usr/bin/env python3
"""Which calls of the kernel are direct (ZKEV1 7.3), as the reference says: real inputs and made ones, each with many single changes. The TypeScript
makes the same changes and has to give the same answers (test/helpers/zkev-byte-cases.ts).

usage: python kernel_calls.py <sources folder>      reads base-sepolia-history.json, writes kernel-calls.json
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403

PLACES = ((31, 1), (31, 2), (30, 1), (27, 1), (23, 1), (11, 1), (0, 128))  # byte and bit of a word: 0, 1, 8, 32, 64, 160, 255


def changes(b):
    """every changed input, in the order of the answers"""
    for at in range(4, len(b) - 31, 32):
        for i, bit in PLACES:
            yield b[:at + i] + bytes([b[at + i] ^ bit]) + b[at + i + 1:]
    for n in (1, 2, 20, 32, 33, 64, len(b) // 2, len(b) - 4, len(b)):
        yield b[:len(b) - n]
    for n in (1, 32, 64):
        yield b + bytes(n)


def made(selector, kind, items, verifier, proof):
    """the canonical call with these calls or operations"""
    fixed = [word(x) for x in (1, 2, 3, 4, 5, 6)]
    if kind == 1:
        body = word(len(items)) + abi_tuple([b"".join(word(x) for x in (to, value, 160, gas, check)) + abi_bytes(data) for to, value, data, gas, check in items])
    else:
        body = word(len(items)) + b"".join(word(x) for i in items for x in i)
    salt = b"" if kind == 1 else word(7)
    size = 32 * 9 + len(salt)
    return selector + b"".join(fixed) + word(size) + salt + word(verifier) + word(size + len(body)) + body + abi_bytes(proof)


def main(folder):
    h = json.load(open(os.path.join(folder, "base-sepolia-history.json")))
    kernel = unhex(h["kernel"]["address"])
    sent = [unhex(t["tx"]["input"]) for t in h["transactions"] if t["tx"].get("to") == h["kernel"]["address"]]
    first = {1: next(x for x in sorted(sent, key=len) if is_kernel_call({"type": 2, "to": kernel, "input": x}, kernel, 1)),
             2: next(x for x in sorted(sent, key=len) if is_kernel_call({"type": 2, "to": kernel, "input": x}, kernel, 2))}
    top = 2 ** 160 - 1
    calls = [(1, first[1]), (2, first[2]),
             (1, made(first[1][:4], 1, [(top, 2 ** 256 - 1, b"", 0, 1), (0, 0, bytes(31), 2 ** 256 - 1, 0), (5, 6, b"\x01" * 33, 7, 1)], top, b"\x02" * 45)),
             (1, made(first[1][:4], 1, [], 9, b"")), (2, made(first[2][:4], 2, [(255, top, 8), (3, 0, 9)], 9, bytes(32))), (2, made(first[2][:4], 2, [], 0, b"\x01"))]
    ask = lambda kind, b: "1" if is_kernel_call({"type": 2, "to": kernel, "input": b}, kernel, kind) else "0"
    out = [{"answers": "".join(ask(kind, x) for x in changes(b)), "direct": ask(kind, b) == "1", "input": tohex(b), "kind": kind} for kind, b in calls]
    # two calls that share one long datum: not what an encoder writes
    shared = made(first[1][:4], 1, [(1, 1, b"\x01" * 64, 1, 1), (1, 1, b"", 1, 1)], 9, b"")
    at = shared.index(word(160), shared.index(word(160)) + 32)
    out.append({"answers": "", "direct": ask(1, shared[:at] + word((160 - 288) % 2 ** 256) + shared[at + 32:]) == "1", "input": tohex(shared[:at] + word((160 - 288) % 2 ** 256) + shared[at + 32:]), "kind": 1})
    assert [x["direct"] for x in out] == [True] * 6 + [False]
    with open(os.path.join(folder, "kernel-calls.json"), "w", newline="\n") as f:
        json.dump({"calls": out, "kernel": h["kernel"]["address"]}, f, indent=1, sort_keys=True)
        f.write("\n")
    print([(x["answers"].count("1"), len(x["answers"])) for x in out])


if __name__ == "__main__":
    main(sys.argv[1])
