#!/usr/bin/env python3
"""Records the one positive core that comes from real blocks: a payment that the real kernel of DevNet.BVN3 made on Base Sepolia. build_sim.py
makes the others on a simulated chain. The parts are read from a public RPC and put together by the same code (build_sim.Sim.core).

usage: python live_core.py <release-list.json> <out folder>
Public read-only calls. The output is the same in every run, as long as the provider keeps these blocks.
"""
import gzip, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import build_sim as sim, live_blocks as live, zkev_ref as ref  # noqa: E402

NAME = "executed-7c69d584"
URL = live.PROVIDERS["84532"]
KERNEL_CALL = "0xac7f9e1e2a3538dddddb99ded50b620661bbce63e7f248840d2dbcdb3495b9cb"  # the transaction that ran the leg
FIRST = "0x42998a5"  # the light client was made in this block, and the rest later
RELEASE, PARTITION = 1, "DevNet.BVN3"
MEMO, INITIATOR = "CERTEN_KERNEL_V1 kermit test", "0x1060aebf0ae3b8678cd18c16d07dd20644e59580364cebe3fb3b3b378e5518cb"  # in the header on Accumulate


def main(releases, out):
    s = sim.Sim.__new__(sim.Sim)
    s.lst = json.load(open(releases))
    s.rel = s.lst["releases"][RELEASE]
    s.row = next(r for r in s.rel["deployments"] if (r["chainId"], r["partition"]) == ("84532", PARTITION))
    s.chain = lambda W, shown: None
    call = live.rpc(URL, "eth_getTransactionByHash", KERNEL_CALL)
    D = i16(call["blockNumber"])

    def rpc(method, *params):
        if method == "eth_blockNumber":
            return hex(D)
        if method != "eth_getLogs":
            return live.rpc(URL, method, *params)
        got, at = [], i16(FIRST)
        while at <= D:
            got += live.rpc(URL, method, dict(params[0], fromBlock=hex(at), toBlock=hex(min(D, at + 49999))))
            at += 50000
        return got
    sim.rpc, sim.tx_rlp, sim.receipt_rlp = rpc, live.tx_raw, live.receipt_raw
    made = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources", "bvn3.json")))
    items = [unhex(x) for x in made["items"]]
    raw = sim.encode_transaction(made["construction"]["principalUrl"], unhex(INITIATOR), MEMO, items)
    s.intents = {}
    core = s.core(raw, D, construction=made["construction"])
    leg = sim.view(core)["leg"]
    assert leg["txHash"].startswith("0x" + NAME[-8:]) and leg["kernel"] == call["to"]
    open(os.path.join(out, NAME + ".json"), "wb").write(canonical(core))
    print(NAME, len(canonical(core)), "bytes")


i16 = sim.i16
if __name__ == "__main__":
    main(*sys.argv[1:3])
