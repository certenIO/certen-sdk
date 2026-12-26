#!/usr/bin/env python3
"""Two builders, one leg, the same bytes (VR C08-A4). The outcome worker (Go, proofs_service pkg/outcome/worker) has built the evidence files of real
payments. This builds the core of each again with the reference builder (build_sim.Sim.core) from public nodes, and compares the SHA-256.

usage: python live_legs.py <release-list.json> [--files <folder of the worker's files, by sha256>] [<first characters of a transaction> ...]
sources/live-legs.json names the legs: chain, transaction, leg, the block in which it ran, and the SHA-256 and size of the worker's file. The kernel's
constructor arguments are in no node's answer, so they are there too; the address, which is their hash, is checked. Everything else is read here:
the transaction from Accumulate, and blocks, events, call data and storage from the chain. Public read-only calls. Exit 1 when a leg differs.
"""
import json, os, sys, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import build_sim as sim, live_blocks as live  # noqa: E402

i16 = sim.i16
ACCUMULATE = "https://kermit.accumulatenetwork.io/v3"
SPAN = {"84532": 50000, "11155111": 1400, "421614": 50000, "2017": 10000}   # the most blocks that the public node answers for at once


class Chain:
    """The answers of one public node, in the shape that build_sim asks its own node for"""

    def __init__(self, cid):
        self.cid, self.url, self.first, self.found, self.tip = cid, live.PROVIDERS[cid], {}, {}, 0

    def call(self, method, *params):
        return live.rpc(self.url, method, *params, tries=9)

    def begin(self, address):
        """the block in which the contract was made. Adiri's node has no old state, and few blocks: there every one is asked for"""
        if self.cid == "2017":
            return 0
        if address not in self.first:
            lo, hi = 0, self.tip
            while hi - lo > 1:
                m = (lo + hi) // 2
                lo, hi = (lo, m) if self.call("eth_getCode", address, hex(m)) != "0x" else (m, hi)
            self.first[address] = hi
        return self.first[address]

    def logs(self, q):
        """all events of these topics, read once up to the last block that any leg here needs"""
        key = json.dumps([q["address"], q.get("topics")])
        if key not in self.found:
            got, at = [], self.begin(q["address"])
            while at <= self.tip:
                got += self.call("eth_getLogs", dict(q, fromBlock=hex(at), toBlock=hex(min(self.tip, at + SPAN[self.cid] - 1))))
                at += SPAN[self.cid]
            self.found[key] = got
        return [x for x in self.found[key] if i16(q["fromBlock"]) <= i16(x["blockNumber"]) <= i16(q["toBlock"])]

    def rpc(self, method, *params):
        if method == "eth_blockNumber":
            return hex(self.now)
        return self.logs(params[0]) if method == "eth_getLogs" else self.call(method, *params)


def transaction(tx, principal):
    """the transaction as Accumulate gives it, in its binary form. Its hash is checked"""
    q = {"jsonrpc": "2.0", "id": 1, "method": "query", "params": {"scope": "acc://%s@%s" % (tx[2:], principal[len("acc://"):]), "query": {"queryType": "default"}}}
    a = json.load(urllib.request.urlopen(urllib.request.Request(ACCUMULATE, json.dumps(q).encode(), {"content-type": "application/json", "user-agent": "curl/8"}), timeout=60))
    t = a["result"]["message"]["transaction"]
    h, body = t["header"], t["body"]
    assert set(h) <= {"principal", "initiator", "memo", "metadata"} and set(body) <= {"type", "entry", "writeToState"}, (sorted(h), sorted(body))
    more = b"\x04" + sim.uv(len(h["metadata"]) // 2) + bytes.fromhex(h["metadata"]) if h.get("metadata") else b""
    raw = sim.encode_transaction(h["principal"], bytes.fromhex(h["initiator"]), h.get("memo", ""), [bytes.fromhex(x) for x in body["entry"]["data"]], body.get("writeToState", False), more)
    assert tohex(decode_transaction(raw)[0]) == tx, "the transaction's hash"
    return raw


def first_difference(a, b, at="core"):
    if type(a) is not type(b):
        return "%s: %r, %r" % (at, str(a)[:80], str(b)[:80])
    if isinstance(a, dict):
        return "%s: fields %s" % (at, sorted(set(a) ^ set(b))) if set(a) != set(b) else next((d for k in sorted(a) if (d := first_difference(a[k], b[k], at + "." + k))), None)
    if isinstance(a, list):
        return "%s: %d, %d members" % (at, len(a), len(b)) if len(a) != len(b) else next((d for i, (x, y) in enumerate(zip(a, b)) if (d := first_difference(x, y, "%s[%d]" % (at, i)))), None)
    return None if a == b else "%s: worker %s, reference %s" % (at, str(a)[:80], str(b)[:80])


def main(releases, *more):
    folder = more[1] if more[:1] == ("--files",) else None
    only = more[2:] if folder else more
    lst = json.load(open(releases))
    legs = [x for x in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources", "live-legs.json"))) if not only or x["txHash"].startswith(tuple(only))]
    chains = {x["chainId"]: Chain(x["chainId"]) for x in legs}
    for x in legs:
        chains[x["chainId"]].tip = max(chains[x["chainId"]].tip, int(x["block"]))
    sim.tx_rlp, sim.receipt_rlp = live.tx_raw, live.receipt_raw
    differ = 0
    for x in legs:
        c = chains[x["chainId"]]
        c.now, sim.rpc, sim.CHAIN = int(x["block"]), c.rpc, int(x["chainId"])
        s = sim.Sim.__new__(sim.Sim)
        s.lst, s.intents, s.chain = lst, {}, lambda W, shown: None
        s.rel = next(r for r in lst["releases"] if r["id"] == x["release"])
        s.row = next(r for r in s.rel["deployments"] if (r["chainId"], r["partition"]) == (x["chainId"], x["partition"]))
        core = s.core(transaction(x["txHash"], x["construction"]["principalUrl"] if x["kind"] == 1 else x["construction"]["controlUrl"]), c.now,
                      leg_index=x["legIndex"], construction=x["construction"])
        mine = canonical(core)
        same = tohex(sha256(mine)) == x["sha256"] and len(mine) == x["size"]
        differ += not same
        print("same  " if same else "DIFFER", x["chainId"], x["txHash"][:10], "leg", x["legIndex"], "kind", x["kind"], len(mine), "bytes", tohex(sha256(mine)), flush=True)
        file = os.path.join(folder or "", x["sha256"][2:] + ".json")
        if not same and folder:
            print("   ", first_difference(json.load(open(file)), core) if os.path.exists(file) else "the worker's file is not in the folder")
    print("%d legs, %d differ" % (len(legs), differ))
    return 1 if differ else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
