#!/usr/bin/env python3
"""Builds the positive zkev/1 cores of the vectors on a local copy of Base Sepolia's history.

It replays the original signed transactions (same bytes, same hashes) on a fresh anvil with chain id 84532, at their original
timestamps: the deployments, the light client updates, the proofs, the kernel's CONTROLs and EXECUTEs. CREATE2 and equal nonces give
the live addresses, so the real proofs hold. Then it branches off for outcomes that did not happen on the live chain.
Headers are anvil's, with the state root of the deciding block recomputed (see state_nodes). These files are evidence about a SIMULATED chain.

usage: python build_sim.py <history.json> <corpus folder> <release-list.json> <out folder>
needs: anvil on PATH. Uses only localhost. The output differs between runs in block hashes (anvil's randomness), so it is recorded
once as an input of gen_vectors.py, which is deterministic.
"""
import glob, gzip, json, os, subprocess, sys, time, types, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import zkev_ref as ref  # noqa: E402

PORT = 18545
CHAIN = 84532
HEADER = ["parentHash", "sha3Uncles", "miner", "stateRoot", "transactionsRoot", "receiptsRoot", "logsBloom", "difficulty", "number", "gasLimit",
          "gasUsed", "timestamp", "extraData", "mixHash", "nonce", "baseFeePerGas", "withdrawalsRoot", "blobGasUsed", "excessBlobGas",
          "parentBeaconBlockRoot", "requestsHash", "blockAccessListHash", "slotNumber"]
NUMBERS = {"difficulty", "number", "gasLimit", "gasUsed", "timestamp", "baseFeePerGas", "blobGasUsed", "excessBlobGas", "slotNumber"}


def rpc(method, *params):
    q = urllib.request.Request("http://127.0.0.1:%d" % PORT, json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
                               {"content-type": "application/json"})
    r = json.load(urllib.request.urlopen(q, timeout=60))
    if "error" in r:
        raise RuntimeError("%s: %s" % (method, r["error"]))
    return r["result"]


i16 = lambda s: int(s, 16)
H = lambda s: bytes.fromhex(s[2:])


def header_rlp(b):
    raw = rlp_encode([minimal(i16(b[k])) if k in NUMBERS else H(b[k]) for k in HEADER if b.get(k) is not None])
    assert tohex(keccak(raw)) == b["hash"], "header encoding"
    return raw


def tx_rlp(t):
    n = lambda k: minimal(i16(t[k]))
    access = [[H(a["address"]), [H(k) for k in a["storageKeys"]]] for a in t.get("accessList") or []]
    to = H(t["to"]) if t["to"] else b""
    kind = i16(t["type"])
    if kind == 2:
        y = minimal(i16(t.get("yParity") or t["v"]))
        raw = b"\x02" + rlp_encode([n("chainId"), n("nonce"), n("maxPriorityFeePerGas"), n("maxFeePerGas"), n("gas"), to, n("value"), H(t["input"]),
                                    access, y, n("r"), n("s")])
    elif kind == 0:
        raw = rlp_encode([n("nonce"), n("gasPrice"), n("gas"), to, n("value"), H(t["input"]), n("v"), n("r"), n("s")])
    else:
        raise ValueError("transaction type")
    assert tohex(keccak(raw)) == t["hash"], "transaction encoding"
    return raw


def receipt_rlp(r):
    logs = [[H(x["address"]), [H(y) for y in x["topics"]], H(x["data"])] for x in r["logs"]]
    raw = rlp_encode([minimal(i16(r["status"])), minimal(i16(r["cumulativeGasUsed"])), H(r["logsBloom"]), logs])
    return raw if i16(r["type"]) == 0 else bytes([i16(r["type"])]) + raw


# ------------------------------------------------------------------ a trie builder
def build_trie(pairs):
    """-> (root, {hash: node bytes})"""
    store = {}

    def ref_of(node):
        raw = rlp_encode(node)
        if len(raw) < 32:
            return node
        store[keccak(raw)] = raw
        return keccak(raw)

    def path(nib, leaf):
        odd = len(nib) & 1
        head = [(2 if leaf else 0) + odd] + ([] if odd else [0]) + nib
        return bytes(head[i] << 4 | head[i + 1] for i in range(0, len(head), 2))

    def make(items, d):
        if len(items) == 1:
            return [path(items[0][0][d:], True), items[0][1]]
        k = d
        while all(len(x[0]) > k for x in items) and len({x[0][k] for x in items}) == 1:
            k += 1
        if k > d:
            return [path(items[0][0][d:k], False), ref_of(make(items, k))]
        out = []
        for c in range(16):
            sub = [x for x in items if len(x[0]) > d and x[0][d] == c]
            out.append(ref_of(make(sub, d + 1)) if sub else b"")
        return out + [next((x[1] for x in items if len(x[0]) == d), b"")]

    top = make([([n for c in k for n in (c >> 4, c & 15)], v) for k, v in pairs], 0)
    raw = rlp_encode(top)
    store[keccak(raw)] = raw
    return keccak(raw), store


class Recorder(dict):
    """a node store that a verifier's walk reads from, to learn which nodes it needs"""

    def __init__(self, store, root):
        self.store, self.root, self.used = store, root, set()

    def get(self, root, key):
        n = Nodes([], "")
        n.m = self.store
        v = n.get(root, key)
        self.used |= n.used
        return v

    def nodes(self):
        return [tohex(self.store[h]) for h in sorted(self.used)]


def inclusion(block, tx_hash, address, topic0, second=None):
    """an Inclusion for the log of `address` with this topic (and topic 1 = second) in the transaction"""
    b = rpc("eth_getBlockByNumber", hex(block), True)
    txs = [tx_rlp(t) for t in b["transactions"]]
    recs = rpc("eth_getBlockReceipts", hex(block))
    raws = [receipt_rlp(r) for r in recs]
    key = lambda i: rlp_encode(minimal(i))
    index = [t["hash"] for t in b["transactions"]].index(tx_hash)
    used, store = set(), {}
    for root, vals in ((b["transactionsRoot"], txs), (b["receiptsRoot"], raws)):
        r, s = build_trie([(key(i), v) for i, v in enumerate(vals)])
        assert tohex(r) == root, "trie root"
        rec = Recorder(s, r)
        assert rec.get(r, key(index)) == vals[index]
        used |= rec.used
        store.update(s)
    logs = recs[index]["logs"]
    at = next(i for i, x in enumerate(logs) if x["address"] == tohex(address) and x["topics"][0] == tohex(topic0)
              and (second is None or x["topics"][1] == tohex(second)))
    return {"header": tohex(header_rlp(b)), "index": index, "logIndex": at, "nodes": [tohex(store[h]) for h in sorted(used)]}


# ------------------------------------------------------------------ Accumulate transactions
def uv(n):
    out = b""
    while n > 127:
        out, n = out + bytes([n & 127 | 128]), n >> 7
    return out + bytes([n])


def encode_transaction(principal, initiator, memo, items, write_to_state=False):
    s = lambda b: uv(len(b)) + b
    head = b"\x01" + s(principal.encode()) + b"\x02" + initiator + (b"\x03" + s(memo.encode()) if memo else b"")
    entry = b"\x01\x03" + b"".join(b"\x02" + s(x) for x in items)
    body = b"\x01\x05\x02" + s(entry) + (b"\x04\x01" if write_to_state else b"")
    return b"\x01" + s(head) + b"\x02" + s(body)


def encode_index(legs):
    return INDEX_MAGIC + word(1) + word(len(legs)) + b"".join(
        b"".join(word(x) for x in (g["chainId"], g["kernel"], g["kind"], g["payloadHash"], g["epoch"], g["notBefore"], g["notAfter"], g["afterTx"]))
        for g in legs)


def synthetic(principal, label, legs):
    """an intent made for these vectors: real encoding, no signature, not on Accumulate"""
    items = []
    for i, g in enumerate(legs):
        p = b"zkev/1 vector payload %s %d" % (label.encode(), i)
        g["payloadHash"] = keccak(p)
        items.append(p)
    return encode_transaction(principal, sha256(b"zkev/1 vector " + label.encode()), "zkev/1 vector, synthetic", [encode_index(legs)] + items)


def receipt_for(h, label):
    """a local receipt: a path from the hash to an anchor. For synthetic intents the path is invented, as the spec says it may be"""
    entries, x = [], h
    for i in range(3):
        s = sha256(b"%s %d" % (label.encode(), i))
        entries.append({"hash": tohex(s), "right": i % 2 == 0})
        x = sha256(x + s) if i % 2 == 0 else sha256(s + x)
    return {"anchor": tohex(x), "entries": entries}


# ------------------------------------------------------------------ the builder
class Sim:
    def __init__(self, history, corpus, releases):
        self.h = {t["tx"]["hash"]: t for t in history["transactions"]}
        self.order = [t["tx"]["hash"] for t in history["transactions"]]
        self.lst = releases
        self.rel = releases["releases"][0]
        self.row = next(r for r in self.rel["deployments"] if r["chainId"] == str(CHAIN))
        self.build = next(b for b in self.rel["kernels"] if H(b["creationCode"]) in H(next(t for t in history["transactions"] if t["tx"]["hash"] == history["kernel"]["deployTx"])["tx"]["input"]))
        self.kernel = H(history["kernel"]["address"])
        self.kc = history["kernel"]["construction"]
        self.intents = {}
        for raw in history["intents"] + [json.load(open(f))["transaction"] for f in sorted(glob.glob(corpus + "/*/derived/p_intent.json"))]:
            raw = bytes.fromhex(raw.removeprefix("0x"))
            self.intents[decode_transaction(raw)[0]] = raw

    def find(self, prefix, table=None):
        hit = [k for k in (table or self.order) if (k if isinstance(k, str) else tohex(k)).startswith(prefix)]
        assert len(hit) == 1, (prefix, hit)
        return hit[0]

    def send(self, hashes, ts=None):
        """original transactions, in one block"""
        rpc("evm_setAutomine", False)
        for h in hashes:
            t = self.h[h]["tx"]
            rpc("anvil_setBalance", t["from"], hex(10 ** 21))
            if i16(rpc("eth_getTransactionCount", t["from"], "pending")) != i16(t["nonce"]):
                rpc("anvil_setNonce", t["from"], t["nonce"])
            assert rpc("eth_sendRawTransaction", tohex(tx_rlp(t))) == h
        return self.mine(ts or self.h[hashes[0]]["ts"], len(hashes))

    def call(self, to, data, ts, before=None):
        """before: (address, data) of a call to put first in the same block"""
        rpc("evm_setAutomine", False)
        who = rpc("eth_accounts")[0]
        rpc("anvil_setBalance", who, hex(10 ** 21))
        if before:
            rpc("eth_sendTransaction", {"from": who, "to": tohex(before[0]), "data": tohex(before[1]), "gas": hex(9_000_000), "maxFeePerGas": "0x3b9aca00",
                                        "maxPriorityFeePerGas": "0x0"})
        h = rpc("eth_sendTransaction", {"from": who, "to": tohex(to), "data": tohex(data), "gas": hex(6_000_000), "maxFeePerGas": "0x3b9aca00",
                                        "maxPriorityFeePerGas": "0x0"})
        self.mine(ts, 2 if before else 1)
        return h

    def mine(self, ts, count=0):
        rpc("evm_setNextBlockTimestamp", ts)
        rpc("evm_mine")
        b = rpc("eth_getBlockByNumber", "latest", False)
        assert i16(b["timestamp"]) == ts and len(b["transactions"]) == count, (ts, b["timestamp"], len(b["transactions"]), count)
        for r in rpc("eth_getBlockReceipts", "latest"):
            assert r["status"] == "0x1", "reverted: %s %s" % (r["transactionHash"], rpc("debug_traceTransaction", r["transactionHash"], {
                "tracer": "callTracer"}))
        return i16(b["number"])

    def logs(self, address, topic0, upto, topic1=None):
        return rpc("eth_getLogs", {"address": tohex(address), "fromBlock": "0x0", "toBlock": hex(upto),
                                   "topics": [tohex(topic0)] + ([] if topic1 is None else [tohex(topic1)])})

    def dump(self, D):
        """-> (state root, trie nodes) of the newest block, which must be D. anvil keeps a leaf for a slot that became zero, which no real chain does,
        so the state trie is rebuilt here from anvil's full state, by the rules of the Ethereum trie"""
        assert i16(rpc("eth_blockNumber")) == D
        dump = json.loads(gzip.decompress(H(rpc("anvil_dumpState"))))
        store, accounts = {}, []
        for a, x in dump["accounts"].items():
            slots = [(keccak(word(i16(k))), rlp_encode(minimal(i16(v)))) for k, v in x["storage"].items() if i16(v)]
            root = EMPTY_ROOT
            if slots:
                root, n = build_trie(slots)
                store.update(n)
            code = H(x["code"])
            nonce, balance = (i16(v) if isinstance(v, str) else v for v in (x["nonce"], x["balance"]))
            if nonce or balance or code:
                accounts.append((keccak(H(a)), rlp_encode([minimal(nonce), minimal(balance), root, keccak(code)])))
        root, n = build_trie(accounts)
        store.update(n)
        return root, store

    def keep(self):
        """remember the state before the block that decides"""
        n = i16(rpc("eth_blockNumber"))
        self.kept = (n, rpc("eth_getBlockByNumber", hex(n), False)["hash"]) + self.dump(n)

    def core(self, tx, D, reason=None, leg_index=0, predecessor=None, construction=None):
        """the canonical core for the leg, with the deciding block D (spec sections 3 to 7 and 10)"""
        raw = self.intents.get(tx, tx) if len(tx) == 32 else tx
        tx_hash, principal, items, _ = decode_transaction(raw)
        leg = decode_index(items[0])[leg_index]
        kernel, executed = leg["kernel"], reason is None
        head = rpc("eth_getBlockByNumber", hex(D), False)
        event = parent = None
        if executed:
            topic0 = ref.T_EXECUTED if leg["kind"] == 1 else ref.T_CONTROL
            log = self.logs(kernel, topic0, D, tx_hash)[0]
            assert i16(log["blockNumber"]) == D
            event = inclusion(D, log["transactionHash"], kernel, topic0, tx_hash)
        else:
            parent = tohex(header_rlp(rpc("eth_getBlockByNumber", hex(D - 1), False)))
        epochs = []
        if not executed:
            e = ZERO = bytes(32)
            for log in self.logs(kernel, ref.T_CONTROL, D):
                call = H(rpc("eth_getTransactionByHash", log["transactionHash"])["input"])
                salt, h = call[4 + 7 * 32:4 + 8 * 32], H(log["topics"][1])
                was, e = e, keccak(e + salt + h)
                assert e == H(log["data"])[32:]
                epochs.append({"salt": tohex(salt), "txHash": tohex(h)})
                if reason == "epoch_moved" and was == leg["epoch"]:
                    assert i16(log["blockNumber"]) == D
                    event = inclusion(D, log["transactionHash"], kernel, ref.T_CONTROL, h)
        # the verifier set during the leg's epoch: at D, or before it when D's CONTROL ended the epoch
        before = None
        if reason == "epoch_moved":
            assert self.kept[0] == D - 1 and self.kept[1] == head["parentHash"], "call keep() before the CONTROL"
            before = self.kept[2:]
        members = [x[12:] for x in self.slots(kernel, D - 1 if before else D)] or [H(x) for x in (construction or self.kc)["launchVerifiers"]]
        if executed:
            members = [H(next(x for x in self.logs(kernel, topic0, D, tx_hash))["topics"][2])[12:]]
        anchor = H(self.row["anchor"])
        listed = H(self.row["adapter"]) in members
        found = listed and self.logs(anchor, ref.T_PROVEN, D, tx_hash)
        auth = {"status": "proven_on_chain" if found else "not_proven_on_chain" if listed else "verifier_not_in_release", "adapter": None, "anchor": None, "lightClient": None, "event": None,
                "steps": [], "accumulateReceipt": None}
        want = []
        if found:
            auth.update({k: self.row[k] for k in ("adapter", "anchor", "lightClient")})
            auth["event"] = inclusion(i16(found[0]["blockNumber"]), found[0]["transactionHash"], anchor, ref.T_PROVEN, tx_hash)
            rc = rpc("eth_getTransactionReceipt", found[0]["transactionHash"])
            at = next(i for i, x in enumerate(rc["logs"]) if x["logIndex"] == found[0]["logIndex"])
            d, g = words(H(rc["logs"][at]["data"])), words(H(rc["logs"][at + 1]["data"]))
            heights = [int.from_bytes(x, "big") for x in (d[1], g[0], g[2])]
            auth["steps"] = self.steps(heights, D)
            want = set(heights) | {int(s[k]) for s in auth["steps"] if s["kind"] == "wrapped" for k in ("from", "to")}
        else:
            auth["accumulateReceipt"] = receipt_for(tx_hash, "receipt")

        def walk(st):
            ref.read_kernel(st, kernel, leg, tx_hash, executed)
            if listed:
                ref.read_record(st, self.row, tx_hash, bool(found))
            if found:
                ref.read_headers(st, self.row, want)

        c = {"format": "zkev/1", "release": {"id": self.rel["id"], "sha256": tohex(sha256(canonical(self.rel)))},
             "leg": {"chainId": str(leg["chainId"]), "kernel": tohex(kernel), "kind": leg["kind"], "legIndex": leg_index, "txHash": tohex(tx_hash)},
             "intent": {"transaction": tohex(raw)}, "kernel": dict(construction or self.kc, creationHash=self.build["creationHash"]),
             "authorization": auth,
             "outcome": {"status": "executed" if executed else "not_executed", "reason": reason, "block": tohex(header_rlp(head)), "parent": parent,
                         "event": event, "epochs": epochs,
                         "predecessor": None if predecessor is None else {"transaction": tohex(predecessor), "accumulateReceipt": receipt_for(
                             decode_transaction(predecessor)[0], "predecessor")}},
             "state": None}
        root, store = self.dump(D)
        rec = Recorder(store, None)
        walk(State(root, rec))
        if before:
            store.update(before[1])
            x = types.SimpleNamespace(state=types.SimpleNamespace(nodes=rec))
            assert ref.set_before(x, {"state": before[0]}, kernel, leg, construction or self.kc) == members
        nodes = rec.nodes()
        old = header_rlp(head)
        new = rlp_decode(old)
        new[3] = root
        if before:
            p = rlp_decode(H(c["outcome"]["parent"]))
            p[3] = before[0]
            c["outcome"]["parent"] = tohex(rlp_encode(p))
            new[0] = keccak(rlp_encode(p))
        c = json.loads(canonical(c).replace(old.hex().encode(), rlp_encode(new).hex().encode()))
        c["state"] = {"nodes": nodes}
        r = ref.verify(canonical(c), self.lst, (CHAIN, keccak(rlp_encode(new))))
        assert r["verdict"] == "verified", (r["reason"], r["detail"])
        return c

    def slots(self, kernel, block):
        """the four verifier slots, or [] without a kernel"""
        if rpc("eth_getCode", tohex(kernel), hex(block)) == "0x":
            return []
        return [H(rpc("eth_getStorageAt", tohex(kernel), hex(i), hex(block))) for i in range(2, 6)]

    def steps(self, heights, D):
        lc = H(self.row["lightClient"])
        by = {}
        head = int(self.row["checkpoint"]["height"])
        ev = sorted(rpc("eth_getLogs", {"address": tohex(lc), "fromBlock": "0x0", "toBlock": hex(D)}), key=lambda x: (i16(x["blockNumber"]), i16(x["logIndex"])))
        t_back = keccak(b"HeaderBackfilled(uint64,uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)")
        t_head = keccak(b"HeadUpdated(uint64,bytes32,bytes32,uint64,uint32,bytes32,bytes32)")
        for x in ev:
            t0, h = H(x["topics"][0]), i16(x["topics"][1])
            if t0 not in (t_back, t_head):
                continue
            a = i16(x["topics"][2]) if t0 == t_back else head
            head = head if t0 == t_back else h
            t = decode_envelope(tx_rlp(rpc("eth_getTransactionByHash", x["transactionHash"])))
            args = direct_args(t, lc, (SEL_UPDATE, SEL_BACKFILL), 512)
            s = {"kind": "wrapped", "from": str(a), "to": str(h)}
            if args:
                s = {"kind": "direct", "from": str(a), "to": str(h), "programA": self.row["stepProgramA"], "programB": self.row["stepProgramB"],
                     "proofA": tohex(args[1]), "proofB": tohex(args[2]), "publicValues": tohex(args[0])}
            by[h] = s
        need_, todo = {}, list(heights)
        while todo:
            h = todo.pop()
            if h != int(self.row["checkpoint"]["height"]) and h not in need_:
                need_[h] = by[h]
                todo.append(int(by[h]["from"]))
        return [need_[h] for h in sorted(need_)]


# calldata = 32 bytes target, then the call data for it
FORWARDER = bytes.fromhex("602036038060206000376000600082600060006000355af115601d57005b5f5ffd")
VIA = keccak(b"zkev/1 vector forwarder")[12:]
# a verifier that answers 1 to everything
ACCEPTS = bytes.fromhex("600160005260206000f3")
ANY = keccak(b"zkev/1 vector verifier outside the release")[12:]


def main(history, corpus, releases, out):
    sim = Sim(json.load(open(history)), corpus, json.load(open(releases)))
    os.makedirs(out, exist_ok=True)
    anvil = subprocess.Popen(["anvil", "--port", str(PORT), "--chain-id", str(CHAIN), "--timestamp", str(sim.h[sim.order[0]]["ts"] - 10),
                              "--block-base-fee-per-gas", "0", "--gas-limit", "100000000", "--hardfork", "prague", "--silent"])
    try:
        for _ in range(100):
            try:
                rpc("eth_chainId")
                break
            except OSError:
                time.sleep(0.1)
        run(sim, out)
    finally:
        anvil.terminate()
        anvil.wait()


def run(sim, out):
    def save(name, core):
        open(os.path.join(out, name + ".json"), "wb").write(canonical(core))
        print("%-40s %7d bytes, %2d steps" % (name, len(canonical(core)), len(core["authorization"]["steps"])))

    t = lambda p: sim.find(p)
    acc = lambda p: sim.find(p, sim.intents)
    groups = []
    for h in sim.order:
        if groups and sim.h[groups[-1][0]]["ts"] == sim.h[h]["ts"]:
            groups[-1].append(h)
        else:
            groups.append([h])
    stop = {"cfdc": t("0x7e9e8da0"), "prove": t("0xfc1d83a3"), "cff7": t("0x4623565e"), "cff7p": t("0x98576974"), "head": t("0xa346ced5")}
    at = {h: i for i, g in enumerate(groups) for h in g}
    blocks = {}

    def play(first, last, skip=()):
        for g in groups[first:last]:
            g = [h for h in g if h not in skip]
            if g:
                n = sim.send(g)
                blocks.update({h: n for h in g})

    CFDC, CFF7, A6F1, B434 = acc("0xcfdc0555"), acc("0xcff7de37"), acc("0x27a6f15d"), acc("0x80b43429")
    end_cfdc = decode_index(decode_transaction(sim.intents[CFDC])[2][0])[0]["notAfter"]
    end_cff7 = decode_index(decode_transaction(sim.intents[CFF7])[2][0])[0]["notAfter"]
    epoch2 = decode_index(decode_transaction(sim.intents[CFDC])[2][0])[0]["epoch"]
    principal = sim.kc["principalUrl"]

    # common history up to the header below the last hop of cfdc0555
    rpc("anvil_setBalance", tohex(sim.kernel), "0x64")  # two early legs send 1 wei each
    # every core is built while its deciding block is the newest: the state dump is of the newest block
    moved2 = t("0x0c513680")
    play(0, at[moved2])
    sim.keep()
    play(at[moved2], at[moved2] + 1)
    save("not-executed-epoch-moved-80b43429", sim.core(B434, blocks[moved2], "epoch_moved"))
    play(at[moved2] + 1, at[stop["head"]])
    base = lambda: rpc("evm_snapshot")

    def branch(f):
        s = base()
        f()
        assert rpc("evm_revert", s)

    # a forwarder sends the last header and the proof: both are wrapped
    def wrapped():
        rpc("anvil_setCode", tohex(VIA), tohex(FORWARDER))
        for h in (stop["head"], stop["prove"]):
            x = sim.h[h]["tx"]
            sim.call(VIA, word(H(x["to"])) + H(x["input"]), sim.h[h]["ts"])
        sim.send([stop["cfdc"]])
        save("executed-wrapped-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber"))))
    branch(wrapped)

    play(at[stop["head"]], at[stop["prove"]])

    # the anchor accepts proofs with bytes after them
    def padded():
        x = sim.h[stop["prove"]]["tx"]
        pv, a, b = direct_args(decode_envelope(tx_rlp(x)), H(x["to"]), (SEL_PROVE,), 608)
        sim.call(H(x["to"]), SEL_PROVE + abi_tuple([abi_bytes(pv), abi_bytes(a + b"\x01"), abi_bytes(b)]), sim.h[stop["prove"]]["ts"])
        sim.send([stop["cfdc"]])
        save("executed-padded-proof-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber"))))
    branch(padded)

    other = "acc://zkev1-vector.acme/kernel"
    leg = lambda epoch, a, b, after=bytes(32), kernel=sim.kernel, kind=1: {"chainId": CHAIN, "kernel": kernel, "kind": kind, "epoch": epoch, "notBefore": a,
                                                                          "notAfter": b, "afterTx": after}

    # A verifier that is not in the release: it accepts every leaf. It is put into a free place of the kernel's set directly.
    def foreign():
        rpc("anvil_setCode", tohex(ANY), tohex(ACCEPTS))
        free = next(i for i in range(4) if not any(sim.slots(sim.kernel, i16(rpc("eth_blockNumber")))[i]))
        rpc("anvil_setStorageAt", tohex(sim.kernel), hex(2 + free), tohex(word(ANY)))
        rpc("anvil_setStorageAt", tohex(sim.kernel), hex(6 + free), tohex(keccak(ACCEPTS)))

    def kernel_call(tx, ts, before=None):
        """execute or control, certified by ANY, with the item of the transaction as the payload"""
        h, _, items, _ = decode_transaction(tx)
        g = decode_index(items[0])[0]
        real = H(sim.h[stop["cfdc"]]["tx"]["input"])
        f = real[4:36] + h + g["epoch"] + word(g["notBefore"]) + word(g["notAfter"]) + g["afterTx"]
        p = items[1]
        if g["kind"] == 1:  # item: abi.encode(calls)
            args, body = [word(9 * 32), word(ANY), word(9 * 32 + len(p) - 32)], p[32:]
            sel = ref.keccak(b"execute((uint32,bytes32,bytes32,uint64,uint64,bytes32),(address,uint256,bytes,uint256,bool)[],address,bytes)")[:4]
        else:  # item: abi.encode(ops, salt)
            args, body = [word(10 * 32), p[32:64], word(ANY), word(10 * 32 + len(p) - 64)], p[64:]
            sel = ref.keccak(b"control((uint32,bytes32,bytes32,uint64,uint64,bytes32),(uint8,address,bytes32)[],bytes32,address,bytes)")[:4]
        return sim.call(g["kernel"], sel + f + b"".join(args) + body + word(0), ts, before)

    def with_payload(who, label, g, payload):
        g["payloadHash"] = keccak(payload)
        return encode_transaction(who, sha256(b"zkev/1 vector " + label.encode()), "zkev/1 vector, synthetic", [encode_index([g]), payload])

    def through_foreign():
        foreign()
        t0 = sim.h[stop["prove"]]["ts"]
        calls = decode_transaction(sim.intents[CFDC])[2][1]
        x = with_payload(principal, "foreign", leg(epoch2, t0 - 100, t0 + 5000), calls)
        kernel_call(x, t0 + 50)
        save("executed-verifier-not-in-release-synthetic", sim.core(x, i16(rpc("eth_blockNumber"))))
    branch(through_foreign)

    def born_at_end():
        """a kernel created and controlled in one block: the leg's epoch 0 ends in the block that creates the kernel"""
        rpc("anvil_setCode", tohex(ANY), tohex(ACCEPTS))
        con = dict(sim.kc, principalUrl=other, controlUrl="acc://zkev1-vector.acme/control", launchVerifiers=[sim.row["adapter"], tohex(ANY)],
                   launchCodeHashes=[sim.row["adapterCodeHash"], tohex(keccak(ACCEPTS))])
        code = H(sim.build["creationCode"]) + constructor_args(con["principalUrl"], con["controlUrl"], [H(x) for x in con["launchVerifiers"]],
                                                                [H(x) for x in con["launchCodeHashes"]])
        new = keccak(b"\xff" + H(sim.build["deployer"]) + H(sim.build["salt"]) + keccak(code))[12:]
        t0 = sim.h[stop["prove"]]["ts"]
        sim.mine(t0)
        sim.keep()
        first = with_payload(con["controlUrl"], "first", leg(bytes(32), t0 - 100, t0 + 5000, kernel=new, kind=2), word(64) + sha256(b"salt") + word(0))
        kernel_call(first, t0 + 10, (H(sim.build["deployer"]), H(sim.build["salt"]) + code))
        x = synthetic(other, "zero", [leg(bytes(32), t0 - 100, t0 + 5000, kernel=new)])
        save("not-executed-epoch-moved-kernel-born-synthetic", sim.core(x, i16(rpc("eth_blockNumber")), "epoch_moved", construction=con))
    branch(born_at_end)

    def swapped(removed):
        """the CONTROL that ends the leg's epoch removes, or adds, the release adapter. The leg was proven before"""
        foreign()
        a, n = H(sim.row["adapter"]), i16(rpc("eth_blockNumber"))
        if not removed:  # before the CONTROL the kernel has no release adapter
            i = [x[12:] for x in sim.slots(sim.kernel, n)].index(a)
            rpc("anvil_setStorageAt", tohex(sim.kernel), hex(2 + i), tohex(word(0)))
            rpc("anvil_setStorageAt", tohex(sim.kernel), hex(6 + i), tohex(word(0)))
        t0 = i16(rpc("eth_getBlockByNumber", "latest", False)["timestamp"]) + 20
        sim.mine(t0)
        sim.keep()
        ops = word(1) + word(2 if removed else 1) + word(a) + (bytes(32) if removed else H(sim.row["adapterCodeHash"]))
        x = with_payload(sim.kc["controlUrl"], "swap", leg(epoch2, t0 - 100, t0 + 5000, kind=2), word(64) + sha256(b"salt") + ops)
        kernel_call(x, t0 + 10)
        save("not-executed-adapter-%s-at-the-end-cfdc0555" % ("removed" if removed else "added"), sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))

    # nobody proves or runs cfdc0555
    def unproven():
        play(at[stop["prove"]], at[stop["cff7"]], (stop["prove"], stop["cfdc"]))

        def moved():
            sim.keep()
            sim.send([stop["cff7"]])
            save("not-executed-epoch-moved-not-proven-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(moved)
        sim.mine(end_cfdc)
        D = sim.mine(end_cfdc + 2)
        save("not-executed-window-not-proven-cfdc0555", sim.core(CFDC, D, "window_passed"))
        cf = sim.intents[CFDC]
        late = synthetic(principal, "after", [leg(epoch2, end_cfdc - 100, end_cfdc + 5000, CFDC)])
        save("not-executed-after-tx-synthetic", sim.core(late, D, "after_tx_unused", predecessor=cf))
        both = synthetic(principal, "after-tie", [leg(epoch2, end_cfdc - 100, end_cfdc, CFDC)])
        save("not-executed-after-tx-tie-synthetic", sim.core(both, D, "after_tx_unused", predecessor=cf))
        null = synthetic(principal, "after-unknown", [leg(epoch2, end_cfdc - 100, end_cfdc, sha256(b"no such transaction"))])
        save("not-executed-window-unknown-predecessor-synthetic", sim.core(null, D, "window_passed"))
        never = synthetic(principal, "epoch-never", [leg(sha256(b"an epoch this kernel does not have"), end_cfdc - 100, end_cfdc)])
        save("not-executed-window-epoch-never-synthetic", sim.core(never, D, "window_passed"))
        con = dict(sim.kc, principalUrl=other, controlUrl="acc://zkev1-vector.acme/control", launchVerifiers=[sim.row["adapter"]],
                   launchCodeHashes=[sim.row["adapterCodeHash"]])
        args = constructor_args(con["principalUrl"], con["controlUrl"], [H(x) for x in con["launchVerifiers"]], [H(x) for x in con["launchCodeHashes"]])
        new = keccak(b"\xff" + H(sim.build["deployer"]) + H(sim.build["salt"]) + keccak(H(sim.build["creationCode"]) + args))[12:]
        raw = synthetic(other, "no-kernel", [leg(bytes(32), end_cfdc - 100, end_cfdc, kernel=new)])
        save("not-executed-window-no-kernel-synthetic", sim.core(raw, D, "window_passed", construction=con))
        two = synthetic(principal, "two-legs", [leg(bytes(32), end_cfdc - 100, end_cfdc, kernel=new), leg(epoch2, end_cfdc - 100, end_cfdc)])
        save("not-executed-window-second-leg-synthetic", sim.core(two, D, "window_passed", leg_index=1))
    branch(unproven)

    # proven, never run
    def proven():
        play(at[stop["prove"]], at[stop["cff7"]], (stop["cfdc"],))

        def moved():
            sim.keep()
            sim.send([stop["cff7"]])
            save("not-executed-epoch-moved-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(moved)

        def tie():
            sim.mine(end_cfdc)
            sim.keep()
            sim.send([stop["cff7"]], end_cfdc + 2)
            save("not-executed-epoch-window-tie-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(tie)
        branch(lambda: swapped(True))
        branch(lambda: swapped(False))
        sim.mine(end_cfdc - 1)
        save("not-executed-window-cfdc0555", sim.core(CFDC, sim.mine(end_cfdc + 1), "window_passed"))
        sim.mine(end_cff7)
        save("not-executed-window-control-cff7de37", sim.core(CFF7, sim.mine(end_cff7 + 7), "window_passed"))
    branch(proven)

    # the history as it was
    here = at[stop["prove"]]
    for name, tx, h in (("executed-cfdc0555", CFDC, stop["cfdc"]), ("executed-control-cff7de37", CFF7, stop["cff7"]),
                        ("executed-27a6f15d", A6F1, t("0x6a689fc9"))):
        play(here, at[h] + 1)
        here = at[h] + 1
        save(name, sim.core(tx, blocks[h]))


if __name__ == "__main__":
    main(*sys.argv[1:5])
