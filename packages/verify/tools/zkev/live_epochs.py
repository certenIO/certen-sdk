#!/usr/bin/env python3
"""Records the two ends of a finished epoch of Adiri (chain 2017): real headers for the rule of ZKEV1 7.4, "Adiri".

usage: python live_epochs.py <out live-epochs.json>
Public read-only calls. test_zkev.py judges the file offline. The epoch of a block is the upper 32 bits of its header's nonce.
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
from build_sim import header_rlp, i16  # noqa: E402
from live_blocks import PROVIDERS, rpc  # noqa: E402


def main(out):
    url = PROVIDERS["2017"]
    get = lambda n: rpc(url, "eth_getBlockByNumber", n if isinstance(n, str) else hex(n), False)
    epoch = lambda b: i16(b["nonce"]) >> 32
    head = get("finalized")
    top, E = i16(head["number"]), epoch(head) - 1

    def first_of(e):
        lo, hi = 0, top  # epoch(lo) < e <= epoch(hi)
        while hi - lo > 1:
            mid = (lo + hi) // 2
            lo, hi = (lo, mid) if epoch(get(mid)) >= e else (mid, hi)
        return hi
    a, b = first_of(E), first_of(E + 1)
    raw = lambda n: tohex(header_rlp(get(n)))
    blocks = {n: get(n) for n in {a - 1, a, (a + b) // 2 - 1, (a + b) // 2, b - 1, b}}
    for n, x in blocks.items():
        if tohex(keccak(header_rlp(x))) != x["hash"]:
            raise SystemExit("block %d: the header does not give its hash" % n)
    v = {"epoch": E, "before": [raw(a - 1), raw(a)], "after": [raw(b - 1), raw(b)], "inside": [raw((a + b) // 2 - 1), raw((a + b) // 2)]}
    open(out, "w", newline="\n").write(json.dumps(v, indent=1) + "\n")
    print("epoch %d: blocks %d to %d" % (E, a, b - 1), [(n, epoch(x), i16(x["timestamp"])) for n, x in sorted(blocks.items())])


if __name__ == "__main__":
    main(*sys.argv[1:2])
