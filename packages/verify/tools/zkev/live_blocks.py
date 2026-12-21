#!/usr/bin/env python3
"""Records real blocks of the target chains, as inclusion and state evidence in the zkev/1 form. The vectors are from a simulated chain:
this shows that the same rules read real headers, tries and state. One IntentProven event per chain, and the anchor's record of it.

usage: python live_blocks.py <release-list.json> <out live.json.gz>
Public read-only calls. test_zkev.py judges the file offline.
"""
import gzip, json, os, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
from build_sim import H, build_trie, header_rlp, i16  # noqa: E402
import zkev_ref  # noqa: E402

PROVIDERS = {"84532": "https://base-sepolia.gateway.tenderly.co", "11155111": "https://sepolia.gateway.tenderly.co",
             "421614": "https://arbitrum-sepolia.gateway.tenderly.co", "2017": "https://node1.telcoin.network"}
PROOFS = {"84532": "https://base-sepolia-rpc.publicnode.com", "11155111": "https://ethereum-sepolia-rpc.publicnode.com",
          "421614": "https://arbitrum-sepolia-rpc.publicnode.com", "2017": "https://node1.telcoin.network"}


def rpc(url, method, *params, tries=5):
    err = None
    for i in range(tries):
        try:
            q = urllib.request.Request(url, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                                       {"content-type": "application/json", "user-agent": "curl/8"})
            r = json.load(urllib.request.urlopen(q, timeout=40))
            if r.get("result") is not None:
                return r["result"]
            err = r.get("error")
        except OSError as e:
            err = e
        time.sleep(0.5 + i)
    raise RuntimeError("%s %s: %s" % (url, method, err))


n = lambda t, k: minimal(i16(t.get(k) or "0x0"))
to = lambda t: H(t["to"]) if t.get("to") else b""


def tx_raw(t):
    k = i16(t["type"])
    al = [[H(a["address"]), [H(x) for x in a["storageKeys"]]] for a in t.get("accessList") or []]
    sig = [minimal(i16(t.get("yParity") or t.get("v") or "0x0")), n(t, "r"), n(t, "s")]
    if k == 0:
        return rlp_encode([n(t, "nonce"), n(t, "gasPrice"), n(t, "gas"), to(t), n(t, "value"), H(t["input"]), n(t, "v"), n(t, "r"), n(t, "s")])
    start, rest = [n(t, "chainId"), n(t, "nonce")], [n(t, "gas"), to(t), n(t, "value"), H(t["input"]), al]
    fees = [n(t, "maxPriorityFeePerGas"), n(t, "maxFeePerGas")]
    body = {1: lambda: start + [n(t, "gasPrice")] + rest + sig,
            2: lambda: start + fees + rest + sig,
            3: lambda: start + fees + rest + [n(t, "maxFeePerBlobGas"), [H(x) for x in t["blobVersionedHashes"]]] + sig,
            4: lambda: start + fees + rest + [[[n(a, "chainId"), H(a["address"]), n(a, "nonce"), n(a, "yParity"), n(a, "r"), n(a, "s")]
                                               for a in t["authorizationList"]]] + sig,
            0x7e: lambda: [H(t["sourceHash"]), H(t["from"]), to(t), n(t, "mint"), n(t, "value"), n(t, "gas"), b"", H(t["input"])],
            0x6a: lambda: [n(t, "chainId"), H(t["input"])]}[k]()
    return bytes([k]) + rlp_encode(body)


def receipt_raw(r):
    k = i16(r["type"])
    logs = [[H(x["address"]), [H(y) for y in x["topics"]], H(x["data"])] for x in r["logs"]]
    body = [minimal(i16(r["status"])), n(r, "cumulativeGasUsed"), H(r["logsBloom"]), logs]
    if k == 0x7e:
        body += [n(r, "depositNonce")] + ([n(r, "depositReceiptVersion")] if r.get("depositReceiptVersion") else [])
    return (bytes([k]) if k else b"") + rlp_encode(body)


def main(releases, out):
    lst = json.load(open(releases))
    got = {"readAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "chains": {}}
    for row in [r for r in lst["releases"][0]["deployments"] if r["partition"] == "DevNet.BVN1"]:
        c, url = row["chainId"], PROVIDERS[row["chainId"]]
        tip, logs, size = i16(rpc(url, "eth_blockNumber")), [], 50000
        at, b = 0, tip  # the first block of the release
        while at < b:
            m = (at + b) // 2
            if i16(rpc(url, "eth_getBlockByNumber", hex(m), False)["timestamp"]) < int(lst["releases"][0]["validFrom"]):
                at = m + 1
            else:
                b = m
        while at <= tip and not logs:
            try:
                logs = rpc(url, "eth_getLogs", {"address": row["anchor"], "topics": [tohex(zkev_ref.T_PROVEN)], "fromBlock": hex(at),
                                                "toBlock": hex(min(tip, at + size))}, tries=1 if size > 1000 else 5)
                at += size + 1
            except RuntimeError:
                if size <= 1000:
                    raise
                size = max(1000, size // 3)
        log = logs[0]
        b = rpc(url, "eth_getBlockByHash", log["blockHash"], True)
        rs = rpc(url, "eth_getBlockReceipts", log["blockNumber"])
        keys = [rlp_encode(minimal(i)) for i in range(len(rs))]
        raws = [tx_raw(t) for t in b["transactions"]]
        for t, raw in zip(b["transactions"], raws, strict=True):
            assert tohex(keccak(raw)) == t["hash"], "transaction %s type %s" % (t["hash"], t["type"])
        tr, ts = build_trie(list(zip(keys, raws)))
        rr, store = build_trie(list(zip(keys, [receipt_raw(r) for r in rs])))
        header = header_rlp(b)
        assert (tohex(tr), tohex(rr)) == (b["transactionsRoot"], b["receiptsRoot"]), (c, "tries")
        i = i16(log["transactionIndex"])
        r = next(x for x in rs if i16(x["transactionIndex"]) == i)
        ts.update(store)
        walk = Nodes([], "")
        walk.m = ts
        walk.get(tr, keys[i])
        walk.get(rr, keys[i])
        inc = {"header": tohex(header), "index": i, "logIndex": next(j for j, x in enumerate(r["logs"]) if x["logIndex"] == log["logIndex"]),
               "nodes": [tohex(ts[h]) for h in sorted(walk.used)]}
        # the newest state: the anchor's record of this transaction, and an absent one
        tx = H(log["topics"][1])
        slots = [tohex(plus(keccak(x + word(0)), j)) for x in (tx, b"\x11" * 32) for j in range(4)]
        p = None
        for _ in range(10):
            head = rpc(PROOFS[c], "eth_getBlockByNumber", "latest", False)
            try:
                p = rpc(PROOFS[c], "eth_getProof", row["anchor"], slots, head["number"], tries=1)
            except RuntimeError as e:
                last = e
                continue
            if tohex(keccak(H(p["accountProof"][0]))) == head["stateRoot"]:
                break
        assert p, last
        nodes = sorted({x for x in p["accountProof"]} | {x for s in p["storageProof"] for x in s["proof"]}, key=lambda x: keccak(H(x)))
        got["chains"][c] = {"txHash": log["topics"][1], "event": inc, "blockHash": b["hash"], "anchor": row["anchor"],
                            "state": {"header": tohex(header_rlp(head)), "blockHash": head["hash"], "nodes": nodes,
                                      "slots": {k: tohex(word(i16(s["value"]))) for k, s in zip(slots, p["storageProof"], strict=True)}}}
        print(c, "block", i16(b["number"]), len(rs), "transactions of types", sorted({i16(t["type"]) for t in b["transactions"]}),
              "| state at", i16(head["number"]), flush=True)
    open(out, "wb").write(gzip.compress((json.dumps(got, indent=1) + "\n").encode(), 9, mtime=0))


if __name__ == "__main__":
    main(*sys.argv[1:3])
