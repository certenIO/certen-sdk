#!/usr/bin/env python3
"""Builds the positive zkev/1 cores of the vectors on a local copy of Base Sepolia's history.

It replays the original signed transactions (same bytes, same hashes) on a fresh anvil with chain id 84532, at their original
timestamps: the deployments, the light client updates, the proofs, the kernel's CONTROLs and EXECUTEs. CREATE2 and equal nonces give
the live addresses, so the real proofs hold. Then it branches off for outcomes that did not happen on the live chain.
Headers are anvil's, with the state root of the deciding block recomputed (see state_nodes). These files are evidence about a SIMULATED chain.

usage: python build_sim.py <history.json> <corpus folder> <release-list.json> <out folder> [part]
part: names between commas. Only these files and their worlds are then written
needs: anvil on PATH. Uses only localhost. The output differs between runs in block hashes (anvil's randomness), so it is recorded
once as an input of gen_vectors.py, which is deterministic.
"""
import glob, gzip, json, os, subprocess, sys, time, urllib.request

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


def encode_transaction(principal, initiator, memo, items, write_to_state=False, more=b""):
    s = lambda b: uv(len(b)) + b
    head = b"\x01" + s(principal.encode()) + b"\x02" + initiator + (b"\x03" + s(memo if isinstance(memo, bytes) else memo.encode()) if memo else b"") + more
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


# ------------------------------------------------------------------ a core with its files, as one object to work on
LATER = ("afterRun", "epochs", "legRun", "proofs")
PARTS = ("block", "epochEnds", "nodes") + LATER
BESIDE = ("state", "controls", "hops", "records")


def view(x):
    """a core or a file -> the core's fields, and beside them `state`: the fields of the one state addition, or None; `controls`: {transaction
    hash: Inclusion}; `hops`: [{from, steps, to}]; `records`: [{block, nodes}]"""
    if x["format"] == "zkev/1":
        return dict(x, state=None, controls={}, hops=[], records=[])
    of = lambda kind: [a for a in x["additions"] if a["kind"] == kind]
    state = [dict(a["later"], block=a["block"], epochEnds=a["epochEnds"], nodes=a["nodes"]) for a in of("state")]
    assert len(state) < 2, "more than one state"
    return dict(x["core"], state=state[0] if state else None, controls={tx_of_control(a["event"]): a["event"] for a in of("control")},
                hops=[{k: a[k] for k in ("from", "steps", "to")} for a in of("hop")], records=[{k: a[k] for k in ("block", "nodes")} for a in of("records")])


def tx_of_control(event):
    return tohex(ref.inclusion(event, "")[2][event["logIndex"]]["topics"][1])


def emit(v):
    """the other way. The additions name the core as it is now"""
    core = {k: x for k, x in v.items() if k not in BESIDE}
    st, name = v.get("state"), tohex(sha256(canonical(core)))
    add = lambda kind, **k: dict(k, format="zkev-add/1", kind=kind)
    out = [add("control", event=e) for e in v.get("controls", {}).values()] + [add("hop", **h) for h in v.get("hops", [])]
    out += [add("records", core=name, **r) for r in v.get("records", [])]
    if st is not None:
        out.append(add("state", core=name, block=st["block"], epochEnds=st["epochEnds"], nodes=st["nodes"], later={k: x for k, x in st.items() if k not in ("block", "epochEnds", "nodes")}))
    if not out:
        return core
    return {"additions": sorted(out, key=place), "core": core, "format": "zkev-file/1", "segments": []}


def place(a):
    """where an addition stands in a file"""
    try:
        return (a["kind"],) + ref.ADDITION_KEY[a["kind"]](a)
    except (ValueError, TypeError, KeyError):  # a file made wrong on purpose
        return (a["kind"],)


def all_steps(steps):
    """the steps in a core, by path: the updates, then each backfill path"""
    return [x for p in ([steps["updates"]] + steps["backfills"] if steps else []) for x in p["rest"]]


def chain_of(x):
    """the chain of the simulation, or Adiri in the vectors that are made for it"""
    return ref.ADIRI if x["leg"]["chainId"] == str(ref.ADIRI) else CHAIN


def asked(raw, lst):
    """the blocks that the verifier wants to be vouched for"""
    blocks = ref.verify(raw, lst)["blocks"]
    if not blocks:
        return []
    x = json.loads(raw)
    return [(chain_of(x.get("core", x)), H(b["hash"])) for b in blocks]


# a true state on a leg that ran: the form does not allow it (9.2)
REFUSED = ("executed-with-state-cfdc0555",)


# ------------------------------------------------------------------ the builder
TWO = "test-only-two-releases"


def two_releases(lst):
    """for tests only: the release list with an older release before its own. The recordings of real payments that are older than the start of the
    published release stand under it, with their own times. No such release was ever published"""
    first = lst["releases"][0]
    older = dict(first, id="test-only-2026-12-09", validFrom="1796774400", deployments=[r for r in first["deployments"] if r["partition"] == "DevNet.BVN1"])
    return dict(lst, releases=[older] + lst["releases"])


class Sim:
    def __init__(self, history, corpus, releases):
        self.h = {t["tx"]["hash"]: t for t in history["transactions"]}
        self.order = [t["tx"]["hash"] for t in history["transactions"]]
        self.lst = two_releases(releases)
        self.use(0, "DevNet.BVN1")
        self.builds = {b["creationHash"]: b for b in self.rel["kernels"]}
        call = H(self.h[history["kernel"]["deployTx"]]["tx"]["input"])  # to the CREATE2 deployer: the salt, the creation code, the arguments
        self.build = next(b for b in self.rel["kernels"] if call[32:].startswith(H(b["creationCode"])))
        self.kernel = H(history["kernel"]["address"])
        self.kc = dict(history["kernel"]["construction"], creationHash=self.build["creationHash"], salt=tohex(call[:32]))
        self.intents, self.controls = {}, {}
        for raw in history["intents"] + [json.load(open(f))["transaction"] for f in sorted(glob.glob(corpus + "/*/derived/p_intent.json"))]:
            raw = bytes.fromhex(raw.removeprefix("0x"))
            self.intents[decode_transaction(raw)[0]] = raw

    def use(self, i, partition):
        """the cores that follow name this release"""
        self.rel = self.lst["releases"][i]
        self.row = next(r for r in self.rel["deployments"] if (r["chainId"], r["partition"]) == (str(CHAIN), partition))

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

    def calls(self, calls, ts):
        """[(to, data)] in one block"""
        rpc("evm_setAutomine", False)
        who = rpc("eth_accounts")[0]
        rpc("anvil_setBalance", who, hex(10 ** 21))
        for to, data in calls:
            h = rpc("eth_sendTransaction", {"from": who, "to": tohex(to), "data": tohex(data), "gas": hex(9_000_000), "maxFeePerGas": "0x3b9aca00",
                                            "maxPriorityFeePerGas": "0x0"})
        self.mine(ts, len(calls))
        return h

    def call(self, to, data, ts):
        return self.calls([(to, data)], ts)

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

    def core(self, tx, D, reason=None, leg_index=0, construction=None, time=None, state=None):
        """the canonical core for the leg, with the deciding block D (spec sections 3 to 7 and 10), and the state of the newest block for a leg that
        did not run, or when asked for. time: when Accumulate took the leg. For a proven leg it is the time of the header that the statement
        names. For the others nothing proves it, and without a value the start of the window stands for it"""
        raw = self.intents.get(tx, tx) if len(tx) == 32 else tx
        tx_hash, principal, items, _ = decode_transaction(raw)
        leg = decode_index(items[0])[leg_index]
        kernel, executed, con = leg["kernel"], reason is None, construction or self.kc
        state = not executed if state is None else state
        W = i16(rpc("eth_blockNumber"))
        head, before, end = (rpc("eth_getBlockByNumber", hex(n), False) for n in (D, D - 1, W))
        at_D, at_W = (decode_header(header_rlp(x)) for x in (head, end))
        launch = list(zip([H(x) for x in con["launchVerifiers"]], [H(x) for x in con["launchCodeHashes"]]))
        ours = {(H(self.row["adapter"]), H(self.row["adapterCodeHash"]))}
        one = lambda address, topic0, second, a, b: next((inclusion(i16(x["blockNumber"]), x["transactionHash"], address, topic0, second)
                                                          for x in self.logs(address, topic0, b, second) if i16(x["blockNumber"]) > a), None)
        controls, epochs, later = {}, [], {"block": tohex(header_rlp(end)), "epochEnds": None, "epochs": [], "proofs": [], "afterRun": None, "legRun": None}
        after = created = event = None
        if executed:
            topic0 = ref.T_EXECUTED if leg["kind"] == 1 else ref.T_CONTROL
            event = one(kernel, topic0, tx_hash, D - 1, D)
            x = ref.inclusion(event, "")[2][event["logIndex"]]
            listed = H(self.row["adapter"]) == x["topics"][2][12:]
        else:
            created = one(kernel, ref.T_CREATED, None, -1, D)
            h = ref.History(launch, ref.inclusion(created, "")[0])
            later["legRun"] = one(kernel, ref.T_EXECUTED, tx_hash, D, W) if leg["kind"] == 1 else None
            chosen = None
            for side, a, b, args in ((epochs, -1, D, (None, at_D)), (later["epochs"], D, W, (at_D, at_W))):
                for log in self.logs(kernel, ref.T_CONTROL, b):
                    if i16(log["blockNumber"]) <= a:
                        continue
                    call, x = H(rpc("eth_getTransactionByHash", log["transactionHash"])["input"]), H(log["topics"][1])
                    e = controls[tohex(x)] = inclusion(i16(log["blockNumber"]), log["transactionHash"], kernel, ref.T_CONTROL, x)
                    side.append({"blockHash": log["blockHash"], "blockNumber": str(i16(log["blockNumber"])), "salt": tohex(call[4 + 7 * 32:4 + 8 * 32]),
                                 "txHash": tohex(x), "changes": ref.changes_before(ref.inclusion(e, "")[2], e["logIndex"], kernel)})
                    ref.replay(side[-1:], h, *args, ref.Session(), kernel)
                    assert tohex(h.epochs[-1]) == "0x" + log["data"][66:], "the epoch"
                chosen = chosen or h.sets[h.epochs.index(leg["epoch"]) if leg["epoch"] in h.epochs else -1]
            listed = bool(ours & set(chosen))
            if leg["afterTx"] != bytes(32) and reason != "epoch_moved":
                after = one(kernel, ref.T_EXECUTED, leg["afterTx"], -1, D)
                later["afterRun"] = None if after else one(kernel, ref.T_EXECUTED, leg["afterTx"], D, W)
        anchor = H(self.row["anchor"])
        found = listed and one(anchor, ref.T_PROVEN, tx_hash, -1, D)
        status = "proven_on_chain" if found else "not_proven_on_chain" if not executed and ref.all_ours(chosen, ours) else "verifier_not_in_release"
        auth = {"status": status, "adapter": None, "anchor": None, "lightClient": None, "event": None, "steps": None, "accumulateReceipt": None}
        known, hops, held = [], [], []  # held: the headers of wrapped steps
        if found:
            auth.update({k: self.row[k] for k in ("adapter", "anchor", "lightClient")})
            auth["event"] = found
            logs = ref.inclusion(found, "")[2]
            d, g = words(logs[found["logIndex"]]["data"]), words(logs[found["logIndex"] + 1]["data"])
            heights = [int.from_bytes(x, "big") for x in (d[1], g[0], g[2])]
            auth["steps"], hops = self.steps(heights, D)
            held = [int(x["to"]) for x in all_steps(auth["steps"]) if x["kind"] == "wrapped"]
            known = set(heights)
            s2 = H(rpc("eth_getStorageAt", self.row["lightClient"], tohex(plus(keccak(word(heights[0]) + word(3)), 2)), "latest"))
            time = int.from_bytes(s2[24:], "big")
        else:
            auth["accumulateReceipt"] = receipt_for(tx_hash, "receipt")
            late = listed and not executed and one(anchor, ref.T_PROVEN, tx_hash, D, W)
            later["proofs"] = [{"adapter": self.row["adapter"], "event": late}] if late else []
        time = leg["notBefore"] if time is None else time

        def walk(st):
            ref.read_kernel(st, kernel, leg, tx_hash)
            if not executed and reason != "epoch_moved" and leg["afterTx"] != bytes(32):
                st.slot(st.account(kernel), keccak(keccak(word(1) + leg["afterTx"]) + word(12)))
            if listed and not (executed and not found):
                ref.read_record(st, self.row, tx_hash, bool(found))
            if found:
                ref.read_headers(st, self.row, known)

        c = {"format": "zkev/1", "release": {"id": self.rel["id"], "sha256": tohex(sha256(canonical(self.rel)))},
             "leg": {"chainId": str(leg["chainId"]), "kernel": tohex(kernel), "kind": leg["kind"], "legIndex": leg_index, "time": str(time),
                     "txHash": tohex(tx_hash)},
             "intent": {"transaction": tohex(raw)}, "kernel": con,
             "authorization": auth,
             "outcome": {"status": "executed" if executed else "not_executed", "reason": reason, "block": tohex(header_rlp(head)),
                         "parent": None if executed else tohex(header_rlp(before)), "event": event, "created": created, "epochs": epochs, "afterRun": after},
             "state": later if state else None, "controls": controls, "hops": hops, "records": []}
        if state or held:
            root, store = self.dump(W)
            old = header_rlp(end)
            new = rlp_decode(old)
            new[3] = root

            def nodes(f):
                rec = Recorder(store, None)
                f(State(root, rec))
                return rec.nodes()
            if state:
                later["nodes"] = nodes(walk)
            if held:
                c["records"] = [{"block": later["block"], "nodes": nodes(lambda st: ref.read_headers(st, self.row, held))}]
            new = rlp_encode(new)
            for x, y in ((old, new), (keccak(old), keccak(new))):  # the events in that block move with it
                c = json.loads(canonical(c).replace(x.hex().encode(), y.hex().encode()))
        done = emit(c)
        self.world = self.chain(W, tohex(new) if state or held else None)
        r = ref.verify(canonical(done), self.lst, asked(canonical(done), self.lst))
        assert r["verdict"] == "verified" or (executed and state and r["reason"] == "addition_core"), (r["reason"], r["detail"])
        return done

    def chain(self, W, shown):
        """what is really on this chain, for test_zkev.py: every block hash, and the events of kernels and anchors. shown: the header in the file for
        block W, whose state root was rebuilt (see dump), so its hash is another"""
        raw = rpc("eth_getLogs", {"fromBlock": "0x0", "toBlock": hex(W), "topics": [[tohex(x) for x in (
            ref.T_CREATED, ref.T_CONTROL, ref.T_EXECUTED, ref.T_ADDED, ref.T_REMOVED, ref.T_PROVEN)]]})
        return {"hashes": [rpc("eth_getBlockByNumber", hex(n), False)["hash"] for n in range(W + 1)], "shown": shown and tohex(keccak(H(shown))),
                "events": [[i16(x["blockNumber"]), x["address"], x["topics"], x["data"]] for x in raw]}

    def slots(self, kernel, block):
        """the four verifier slots"""
        return [H(rpc("eth_getStorageAt", tohex(kernel), hex(i), hex(block))) for i in range(2, 6)]

    def steps(self, heights, D):
        """C7: the path of updates up to the last one needed, and a path for each named height that was backfilled -> steps, hops. The proofs of a
        wrapped step are in the call data of the forwarder that brought them"""
        lc = H(self.row["lightClient"])
        by, hop, checkpoint = {}, {}, int(self.row["checkpoint"]["height"])
        head = checkpoint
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
            args = step_args(t, lc, self.row)
            d = words(H(x["data"]))
            s = {"kind": "wrapped", "from": str(a), "to": str(h), "headerHash": tohex(d[0]), "nextValidatorsHash": tohex(d[1]),
                 "seconds": str(int.from_bytes(d[2], "big")), "nanos": int.from_bytes(d[3], "big")}
            proven = args or step_args(dict(t, to=lc, input=t["input"][32:]), lc, self.row)
            if proven:
                args, plain = proven, args is not None
                ids = ("aggProgramA", "aggProgramB") if len(args[0]) == 480 else ("stepProgramA", "stepProgramB")
                x = {"kind": "direct", "from": str(a), "to": str(h), "programA": self.row[ids[0]], "programB": self.row[ids[1]],
                     "proofA": tohex(args[1]), "proofB": tohex(args[2]), "publicValues": tohex(args[0])}
                s, hop[a, h] = (x, None) if plain else (s, x)
            by[h] = s, t0 == t_back

        def path(h, back):
            """the steps of one kind that end at h -> the height they start from, the path"""
            at, out = h, []
            while at != checkpoint and by[at][1] == back:
                out.insert(0, by[at][0])
                at = int(by[at][0]["from"])
            assert len(out) < ref.SEGMENT, "no segment files are made here: the recorded chain has fewer steps"
            return at, {"rest": out, "segments": [], "to": str(h)}
        backfills = [path(h, True) for h in sorted(set(heights)) if h in by and by[h][1]]
        ends = [h for h in heights if h not in by or not by[h][1]] + [at for at, _ in backfills]
        out = {"backfills": [p for _, p in backfills], "updates": path(max(ends), False)[1]}
        return out, [{"from": x["from"], "steps": [hop[int(x["from"]), int(x["to"])]], "to": x["to"]} for x in all_steps(out) if x["kind"] == "wrapped"]


# calldata = 32 bytes target, then the call data for it
FORWARDER = bytes.fromhex("602036038060206000376000600082600060006000355af115601d57005b5f5ffd")
VIA = keccak(b"zkev/1 vector forwarder")[12:]
# a verifier that answers 1 to everything
ACCEPTS = bytes.fromhex("600160005260206000f3")
ANY = keccak(b"zkev/1 vector verifier outside the release")[12:]


def main(history, corpus, releases, out, part=""):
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
        run(sim, out, part)
    finally:
        anvil.terminate()
        anvil.wait()


def run(sim, out, part):
    worlds = {}

    def save(name, core):
        if part and name not in part.split(","):
            return
        worlds[name] = sim.world
        open(os.path.join(out, name + ".json"), "wb").write(canonical(core))
        print("%-40s %7d bytes, %2d steps" % (name, len(canonical(core)), len(all_steps(view(core)["authorization"]["steps"]))))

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
    play(0, at[moved2] + 1)
    save("not-executed-epoch-moved-80b43429", sim.core(B434, blocks[moved2], "epoch_moved"))
    play(at[moved2] + 1, at[stop["head"]])
    base = lambda: rpc("evm_snapshot")

    def branch(f):
        s = base()
        f()
        assert rpc("evm_revert", s)

    def published(f):
        """legs of our own making, on a chain that goes on after the start of the published release"""
        def g():
            sim.use(1, "DevNet.BVN1")
            f()
            sim.use(0, "DevNet.BVN1")
        return g

    # a forwarder sends the proof, or the last header and the proof: these are wrapped
    def wrapped(name, step, runs):
        def f():
            rpc("anvil_setCode", tohex(VIA), tohex(FORWARDER))
            for h in (stop["head"], stop["prove"]):
                x = sim.h[h]["tx"]
                if h == stop["prove"] or step:
                    sim.call(VIA, word(H(x["to"])) + H(x["input"]), sim.h[h]["ts"])
                else:
                    sim.send([h])
            if runs:
                sim.send([stop["cfdc"]])
                D = i16(rpc("eth_blockNumber"))
                if step:  # the record of the header is shown at a later block
                    sim.mine(sim.h[stop["cfdc"]]["ts"] + 2)
                save(name, sim.core(CFDC, D))
            else:  # nobody runs the leg
                sim.mine(end_cfdc)
                save(name, sim.core(CFDC, sim.mine(end_cfdc + 2), "window_passed"))
        return f
    branch(wrapped("executed-wrapped-cfdc0555", False, True))
    branch(wrapped("executed-wrapped-step-cfdc0555", True, True))
    branch(wrapped("not-executed-window-wrapped-cfdc0555", False, False))
    branch(wrapped("not-executed-window-wrapped-step-cfdc0555", True, False))

    play(at[stop["head"]], at[stop["prove"]])

    # the anchor accepts proofs with bytes after them
    def padded():
        x = sim.h[stop["prove"]]["tx"]
        pv, a, b = direct_args(decode_envelope(tx_rlp(x)), H(x["to"]), (SEL_PROVE,), 608)
        sim.call(H(x["to"]), SEL_PROVE + abi_tuple([abi_bytes(pv), abi_bytes(a + b"\x01"), abi_bytes(b)]), sim.h[stop["prove"]]["ts"])
        sim.send([stop["cfdc"]])
        save("executed-padded-proof-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber"))))
    branch(padded)

    leg = lambda epoch, a, b, after=bytes(32), kernel=sim.kernel, kind=1: {"chainId": CHAIN, "kernel": kernel, "kind": kind, "epoch": epoch, "notBefore": a,
                                                                          "notAfter": b, "afterTx": after}

    # ---- kernels and CONTROLs that nobody can prove for real. The kernel's code is the real one and does the work. While it runs, the
    # named verifier's code is replaced by one that accepts everything, and put back before the state is read: the same as if a proof had passed.
    V1 = H(sim.kc["launchVerifiers"][0])  # the adapter of the first generation: not in the release
    V4 = H(sim.row["adapter"])

    def kernel_calls(txs, ts, verifier, until=None, under=None):
        """EXECUTEs or CONTROLs in one block, each certified by `verifier`. under: another hash to run it under. until: another end of the window than the one on Accumulate, which a
        verifier that accepts everything lets pass"""
        real = H(sim.h[stop["cfdc"]]["tx"]["input"])
        calls = []
        now = hex(i16(rpc("eth_blockNumber")))
        was, kernels = rpc("eth_getCode", tohex(verifier), "latest"), set()
        for tx in txs:
            h, _, items, _ = decode_transaction(tx)
            g, p = decode_index(items[0])[0], items[1]
            h = under or h
            kernels.add(g["kernel"])
            f = real[4:36] + h + g["epoch"] + word(g["notBefore"]) + word(until or g["notAfter"]) + g["afterTx"]
            if g["kind"] == 1:  # item: abi.encode(calls)
                args, body = [word(9 * 32), word(verifier), word(9 * 32 + len(p) - 32)], p[32:]
                sel = keccak(b"execute((uint32,bytes32,bytes32,uint64,uint64,bytes32),(address,uint256,bytes,uint256,bool)[],address,bytes)")[:4]
            else:  # item: abi.encode(ops, salt)
                args, body = [word(10 * 32), p[32:64], word(verifier), word(10 * 32 + len(p) - 64)], p[64:]
                sel = keccak(b"control((uint32,bytes32,bytes32,uint64,uint64,bytes32),(uint8,address,bytes32)[],bytes32,address,bytes)")[:4]
                sim.controls[h] = tx
            calls.append((g["kernel"], sel + f + b"".join(args) + body + word(0)))
        (kernel,) = kernels
        place = [x[12:] for x in sim.slots(kernel, i16(now))].index(verifier)
        rpc("anvil_setCode", tohex(verifier), tohex(ACCEPTS))
        rpc("anvil_setStorageAt", tohex(kernel), hex(6 + place), tohex(keccak(ACCEPTS)))
        sim.calls(calls, ts)
        rpc("anvil_setCode", tohex(verifier), was)
        if sim.slots(kernel, i16(rpc("eth_blockNumber")))[place][12:] == verifier:
            rpc("anvil_setStorageAt", tohex(kernel), hex(6 + place), tohex(keccak(H(was))))
        return i16(rpc("eth_blockNumber"))

    def creation(con):
        return H(sim.builds[con["creationHash"]]["creationCode"]) + constructor_args(con["principalUrl"], con["controlUrl"], [H(x) for x in con["launchVerifiers"]],
                                                               [H(x) for x in con["launchCodeHashes"]])

    place_of = lambda con: keccak(b"\xff" + H(sim.builds[con["creationHash"]]["deployer"]) + H(con["salt"]) + keccak(creation(con)))[12:]

    def construct(name, verifiers, **other):
        """-> (construction, address). other: creationHash, salt"""
        code = lambda a: tohex(keccak(H(rpc("eth_getCode", tohex(a), "latest"))))
        con = dict(sim.kc, principalUrl="acc://%s.acme/kernel" % name, controlUrl="acc://%s.acme/control" % name,
                   launchVerifiers=[tohex(a) for a in verifiers], launchCodeHashes=[code(a) for a in verifiers], **other)
        return con, place_of(con)

    def with_payload(who, label, g, payload):
        g["payloadHash"] = keccak(payload)
        return encode_transaction(who, sha256(b"zkev/1 vector " + label.encode()), "zkev/1 vector, synthetic", [encode_index([g]), payload])

    def ops(salt, *x):
        return word(64) + sha256(salt.encode()) + word(len(x)) + b"".join(word(k) + word(a) + h for k, a, h in x)
    code_of = lambda a: keccak(H(rpc("eth_getCode", tohex(a), "latest")))
    deploy = lambda con, ts: sim.calls([(H(sim.builds[con["creationHash"]]["deployer"]), H(con["salt"]) + creation(con))], ts)
    newest = lambda: i16(rpc("eth_blockNumber"))
    t0 = int(sim.lst["releases"][1]["validFrom"]) + 3600

    # an EXECUTE through a verifier that is not in the release, added by a CONTROL
    def through_foreign():
        rpc("anvil_setCode", tohex(ANY), tohex(ACCEPTS))
        c = with_payload(sim.kc["controlUrl"], "add-any", leg(epoch2, t0 - 100, t0 + 5000, kind=2), ops("any", (1, ANY, keccak(ACCEPTS))))
        kernel_calls([c], t0 + 10, V1)
        epoch3 = keccak(epoch2 + sha256(b"any") + decode_transaction(c)[0])
        x = with_payload(principal, "foreign", leg(epoch3, t0 - 100, t0 + 5000), decode_transaction(sim.intents[CFDC])[2][1])
        kernel_calls([x], t0 + 50, ANY)
        save("executed-verifier-not-in-release-synthetic", sim.core(x, newest()))
    branch(published(through_foreign))

    # the CONTROL that ends the epoch of cfdc0555 removes the adapter whose anchor holds the proof (review F1)
    def removed():
        t1 = i16(rpc("eth_getBlockByNumber", "latest", False)["timestamp"]) + 20
        c = with_payload(sim.kc["controlUrl"], "remove", leg(epoch2, t1 - 100, t1 + 5000, kind=2), ops("remove", (2, V4, bytes(32))))
        save("not-executed-adapter-removed-at-the-end-cfdc0555", sim.core(CFDC, kernel_calls([c], t1, V1), "epoch_moved"))

    # kernels of our own
    def own():
        c0, K0 = construct("zkev1-foreign", [V1])
        con, P = construct("zkev1-vector", [V4])
        both, B = construct("zkev1-both", [V4, V1])
        for i, x in enumerate((c0, con, both)):
            deploy(x, t0 + 10 + i)
        a, b = t0 + 100, t0 + 5000
        s = lambda label, g, c=con: synthetic(c["principalUrl"], label, g if isinstance(g, list) else [g])
        on = lambda k, epoch, lo, hi, after=bytes(32): leg(epoch, lo, hi, after, kernel=k)

        def control(con, k, epoch, name, *x):
            c = with_payload(con["controlUrl"], name, leg(epoch, t0 - 100, t0 + 20000, kernel=k, kind=2), ops(name, *x))
            return c, keccak(epoch + sha256(name.encode()) + decode_transaction(c)[0])

        def added():  # the adapter joins with the CONTROL that ends the epoch (review F1, the other way round)
            c, _ = control(c0, K0, bytes(32), "add-ours", (1, V4, code_of(V4)))
            save("not-executed-adapter-added-at-the-end-synthetic", sim.core(s("late", on(K0, bytes(32), a, b), c0), kernel_calls([c], a + 10, V1), "epoch_moved",
                                                                          construction=c0))
        branch(added)

        def epochs():
            zero = s("zero", on(P, bytes(32), a, b))
            c1, e1 = control(con, P, bytes(32), "one", (3, V1, code_of(V1)))
            c2, e2 = control(con, P, e1, "two", (1, V1, code_of(V1)))
            c3, e3 = control(con, P, e2, "three", (2, V4, bytes(32)))

            def one_block():  # an epoch that began and ended inside one block
                D = kernel_calls([c1, c2], a + 10, V4)
                save("not-executed-epoch-inside-a-block-synthetic", sim.core(s("middle", on(P, e1, a, b)), D, "epoch_moved", construction=con))
            branch(one_block)
            save("not-executed-epoch-moved-synthetic", sim.core(zero, kernel_calls([c1], a + 10, V4), "epoch_moved", construction=con))
            kernel_calls([c2], a + 20, V4)
            kernel_calls([c3], a + 30, V1)
            sim.mine(a + 40)
            D = sim.mine(a + 50)
            old = s("written-late", on(P, e1, a, b))  # a leg written for an epoch that ended long ago (review F5)
            save("not-executed-before-the-leg-synthetic", sim.core(old, D, "epoch_moved", construction=con, time=a + 45))
        branch(epochs)

        def slots():
            """C07 review 4, B1: the kernel puts a new verifier in the first empty place, and takes the changes of one CONTROL in their order. The
            places in these files are what the real kernel wrote"""
            rpc("anvil_setCode", tohex(ANY), tohex(ACCEPTS))
            early = s("before-the-swap", on(P, bytes(32), a, a + 5))
            D = sim.mine(a + 6)
            c1, e1 = control(con, P, bytes(32), "swap-1", (1, V1, code_of(V1)))
            c2, e2 = control(con, P, e1, "swap-2", (2, V4, bytes(32)))
            c3, e3 = control(con, P, e2, "swap-3", (1, ANY, keccak(ACCEPTS)))
            kernel_calls([c1], a + 10, V4)
            kernel_calls([c2], a + 20, V1)
            kernel_calls([c3], a + 30, V1)
            assert [x[12:] for x in sim.slots(P, newest())] == [ANY, V1, bytes(20), bytes(20)]
            save("not-executed-state-after-a-swap-synthetic", sim.core(early, D, "window_passed", construction=con))
            sim.mine(b)
            save("not-executed-window-after-a-swap-synthetic", sim.core(s("after-the-swap", on(P, e3, a, b)), sim.mine(b + 2), "window_passed", construction=con))
        branch(slots)

        def removed_and_added():  # in one CONTROL: the kernel keeps the verifier
            c1, e1 = control(both, B, bytes(32), "again", (2, V4, bytes(32)), (1, V4, code_of(V4)))
            kernel_calls([c1], a + 10, V1)
            assert [x[12:] for x in sim.slots(B, newest())] == [V4, V1, bytes(20), bytes(20)]
            sim.mine(b)
            save("not-executed-window-removed-and-added-synthetic", sim.core(s("again", on(B, e1, a, b), both), sim.mine(b + 2), "window_passed", construction=both))
        branch(removed_and_added)

        def one_hash():
            """another verifier runs something of the other kind under the hash of our leg: each kind has its own replay slot (C07 review 4, B4)"""
            rpc("anvil_setBalance", tohex(B), hex(10 ** 18))
            run = with_payload(both["principalUrl"], "pair-run", on(B, bytes(32), a, b), decode_transaction(sim.intents[CFDC])[2][1])
            change = with_payload(both["controlUrl"], "pair-change", leg(bytes(32), a, b, kernel=B, kind=2), ops("pair", (3, V4, code_of(V4))))

            def control_under_it():
                D = kernel_calls([change], a + 10, V1, under=decode_transaction(run)[0])
                save("not-executed-hash-used-by-a-control-synthetic", sim.core(run, D, "epoch_moved", construction=both))
            branch(control_under_it)
            kernel_calls([run], a + 10, V1, under=decode_transaction(change)[0])
            sim.mine(b)
            save("not-executed-control-hash-used-by-a-run-synthetic", sim.core(change, sim.mine(b + 2), "window_passed", construction=both))
        branch(one_hash)

        def salts():
            """every salt is allowed (4): the release build and the second build, each with a salt of its own, and the release build with salt 0"""
            release = next(b for b in sim.builds if b != sim.build["creationHash"])
            for name, kind, salt in (("release-build-any-salt", release, sha256(b"zkev/1 vector salt one")), ("release-build-salt-0", release, bytes(32)),
                                     ("second-build-any-salt", sim.build["creationHash"], sha256(b"zkev/1 vector salt two"))):
                def one():
                    con3, R = construct("zkev1-salt", [V4], creationHash=kind, salt=tohex(salt))
                    deploy(con3, a - 50)
                    sim.mine(b)
                    save("not-executed-window-%s-synthetic" % name, sim.core(s("salt", on(R, bytes(32), a, b), con3), sim.mine(b + 2), "window_passed", construction=con3))
                branch(one)
        branch(salts)

        def earlier_leg_later():
            """the kernel leaves the leg's epoch before the earlier leg runs: that run says nothing about the leg any more (7.4). The second file is of
            a leg about which it does say something, so it shows the run"""
            c1, e1 = control(con, P, bytes(32), "one", (1, V1, code_of(V1)))
            rpc("anvil_setBalance", tohex(P), hex(10 ** 18))
            first = with_payload(con["principalUrl"], "first", on(P, e1, a, b), decode_transaction(sim.intents[CFDC])[2][1])
            h1 = decode_transaction(first)[0]
            sim.mine(a + 20)
            D1 = sim.mine(a + 22)
            D = kernel_calls([c1], a + 30, V4)
            kernel_calls([first], a + 40, V4)
            sim.mine(a + 50)
            save("not-executed-epoch-moved-before-the-earlier-leg-ran-synthetic", sim.core(s("moved-first", on(P, bytes(32), a, b, h1)), D, "epoch_moved", construction=con))
            save("not-executed-after-tx-ran-in-a-later-epoch-synthetic", sim.core(s("waits-first", on(P, bytes(32), a, a + 20, h1)), D1, "after_tx_unused", construction=con))
        branch(earlier_leg_later)

        def creation_decides():  # the kernel comes after the window
            con2, Q = construct("zkev1-late", [V4])
            x = s("no-kernel-yet", on(Q, bytes(32), a, b), con2)
            sim.mine(b + 5)
            sim.mine(b + 10)
            deploy(con2, b + 20)
            save("not-executed-kernel-created-late-synthetic", sim.core(x, newest(), "window_passed", construction=con2))
        branch(creation_decides)
        pred = s("predecessor", on(P, bytes(32), a, b))
        h = decode_transaction(pred)[0]
        rpc("anvil_setBalance", tohex(P), hex(10 ** 18))
        runs = with_payload(con["principalUrl"], "ran", on(P, bytes(32), a, b + 500), decode_transaction(sim.intents[CFDC])[2][1])
        waits = s("after-ran", on(P, bytes(32), b - 100, b, decode_transaction(runs)[0]))

        def ran_in_the_block():  # the earlier leg runs in the deciding block itself
            sim.mine(b)
            D = kernel_calls([runs], b + 2, V4)
            save("not-executed-window-after-tx-ran-in-the-block-synthetic", sim.core(waits, D, "window_passed", construction=con))
            sim.mine(b + 8)
            sim.mine(b + 10)
            save("not-executed-window-after-tx-ran-in-the-block-later-state-synthetic", sim.core(waits, D, "window_passed", construction=con))
        branch(ran_in_the_block)
        sim.mine(b)
        D = sim.mine(b + 2)
        save("not-executed-window-not-proven-synthetic", sim.core(pred, D, "window_passed", construction=con))
        # afterTx: the word says what the kernel holds under that hash at D, and nothing about what the hash names (C07 C4)
        save("not-executed-after-tx-synthetic", sim.core(s("after", on(P, bytes(32), b - 100, b, h)), D, "after_tx_unused", construction=con))
        save("not-executed-after-tx-of-nothing-synthetic", sim.core(s("null", on(P, bytes(32), b - 100, b, sha256(b"no such transaction"))), D,
                                                                    "after_tx_unused", construction=con))

        def never_ran():
            sim.mine(b + 4)
            sim.mine(b + 6)
            save("not-executed-after-tx-later-state-synthetic", sim.core(s("after", on(P, bytes(32), b - 100, b, h)), D, "after_tx_unused", construction=con))
        branch(never_ran)

        def ran():  # the earlier leg ran, the later one did not
            kernel_calls([runs], b + 10, V4)
            after = s("after-ran", on(P, bytes(32), b - 100, b + 20, decode_transaction(runs)[0]))
            sim.mine(b + 20)
            D2 = sim.mine(b + 22)
            save("not-executed-window-after-tx-ran-synthetic", sim.core(after, D2, "window_passed", construction=con))
            sim.mine(b + 30)
            save("not-executed-window-after-tx-ran-later-state-synthetic", sim.core(after, D2, "window_passed", construction=con))
            # the same run is after D for a leg that was decided before it
            save("not-executed-after-tx-ran-later-synthetic", sim.core(waits, D, "after_tx_unused", construction=con))
            c1, e1 = control(con, P, bytes(32), "one", (1, V1, code_of(V1)))
            c2, _ = control(con, P, e1, "two", (2, V4, bytes(32)))
            moved = kernel_calls([c1], b + 40, V4)
            save("not-executed-epoch-moved-with-an-after-tx-synthetic", sim.core(s("moved", on(P, bytes(32), b, b + 500, decode_transaction(runs)[0])), moved,
                                                                                  "epoch_moved", construction=con))
            save("not-executed-state-in-the-block-of-a-control-synthetic", sim.core(pred, D, "window_passed", construction=con))
            kernel_calls([c2], b + 50, V1)
            sim.mine(b + 60)
            save("not-executed-state-long-after-synthetic", sim.core(waits, D, "after_tx_unused", construction=con))
        branch(ran)

        def same_hash():  # another verifier of the kernel uses the hash of a dead leg, with another window
            x = with_payload(both["principalUrl"], "again", on(B, bytes(32), b - 100, b), decode_transaction(sim.intents[CFDC])[2][1])
            rpc("anvil_setBalance", tohex(B), hex(10 ** 18))
            kernel_calls([x], b + 30, V1, until=b + 1000)
            save("not-executed-hash-used-again-synthetic", sim.core(x, D, "window_passed", construction=both))
            c = with_payload(both["controlUrl"], "again-control", leg(bytes(32), b - 100, b, kernel=B, kind=2), ops("again", (3, V4, code_of(V4))))
            kernel_calls([c], b + 40, V1, until=b + 1000)
            sim.mine(b + 50)
            save("not-executed-control-hash-used-again-synthetic", sim.core(c, D, "window_passed", construction=both))
        branch(same_hash)
        # a memo that is no text, an Expire, and a payload that the index does not name: never provable, and the outcome is true all the same (7.1)
        g = on(P, bytes(32), b - 100, b)
        g["payloadHash"] = keccak(b"another payload")
        odd = encode_transaction(con["principalUrl"], sha256(b"odd"), b"\xff\xfe", [encode_index([g]), b"odd"], more=b"\x05\x06\x01\x04\x80\x80\x80\x01")
        save("not-executed-window-odd-header-synthetic", sim.core(odd, D, "window_passed", construction=con))
        never = sha256(b"an epoch this kernel does not have")
        save("not-executed-window-epoch-never-synthetic", sim.core(s("never", on(P, never, b - 100, b)), D, "window_passed", construction=con))
        save("not-executed-after-tx-later-epoch-synthetic", sim.core(s("later", on(P, never, b - 100, b, h)), D, "after_tx_unused", construction=con))
        save("not-executed-after-tx-other-verifier-synthetic", sim.core(s("both", on(B, bytes(32), b - 100, b, h), both), D, "after_tx_unused",
                                                                       construction=both))
        save("not-executed-window-second-leg-synthetic", sim.core(s("two", [on(K0, bytes(32), b - 100, b), on(P, bytes(32), b - 100, b)]), D, "window_passed",
                                                                  leg_index=1, construction=con))
    branch(published(own))

    # nobody proves or runs cfdc0555
    def unproven():
        play(at[stop["prove"]], at[stop["cff7"]], (stop["prove"], stop["cfdc"]))

        def moved():
            sim.send([stop["cff7"]])
            save("not-executed-epoch-moved-not-proven-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(moved)
        sim.mine(end_cfdc)

        def in_the_block():
            sim.send([stop["prove"]], end_cfdc + 2)
            save("not-executed-proven-in-the-block-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "window_passed"))
        branch(in_the_block)
        D = sim.mine(end_cfdc + 2)
        save("not-executed-window-not-proven-cfdc0555", sim.core(CFDC, D, "window_passed"))
        sim.send([stop["prove"]], end_cfdc + 10)
        sim.mine(end_cfdc + 12)
        save("not-executed-proven-after-the-block-cfdc0555", sim.core(CFDC, D, "window_passed"))
    branch(unproven)

    # proven, never run
    def proven():
        play(at[stop["prove"]], at[stop["cff7"]], (stop["cfdc"],))

        def moved():
            sim.send([stop["cff7"]])
            save("not-executed-epoch-moved-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(moved)

        def tie():
            sim.mine(end_cfdc)
            sim.send([stop["cff7"]], end_cfdc + 2)
            save("not-executed-epoch-window-tie-cfdc0555", sim.core(CFDC, i16(rpc("eth_blockNumber")), "epoch_moved"))
        branch(tie)
        branch(removed)
        sim.mine(end_cfdc - 1)
        D = sim.mine(end_cfdc + 1)
        save("not-executed-window-cfdc0555", sim.core(CFDC, D, "window_passed"))

        def later():
            sim.send([stop["cff7"]], end_cfdc + 20)
            sim.mine(end_cfdc + 30)
            save("not-executed-window-later-state-cfdc0555", sim.core(CFDC, D, "window_passed"))
        branch(later)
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
        if h == stop["cfdc"]:
            save("executed-with-state-cfdc0555", sim.core(tx, blocks[h], state=True))

    def bvn2():
        """the real kernel of DevNet.BVN2: its creation transaction, with its own salt, gives its address here too. Nothing has run on it yet, so the
        rest is made up. The code of its launch verifier, of the anchor and of the light client is the one on Base Sepolia (bvn2.json)"""
        live = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources", "bvn2.json")))
        sim.use(1, "DevNet.BVN2")
        for k in ("adapter", "anchor", "lightClient"):
            assert tohex(keccak(H(live[k]))) == sim.row[k + "CodeHash"], k
            rpc("anvil_setCode", sim.row[k], live[k])
        con, start = live["construction"], int(sim.rel["validFrom"])
        ours = place_of(con)
        assert tohex(ours) == live["address"] and H(live["deploy"]["input"]) == H(con["salt"]) + creation(con), "the kernel"
        sim.calls([(H(live["deploy"]["to"]), H(live["deploy"]["input"]))], start + 60000)
        a, b = start + 60100, start + 65000
        x = synthetic(con["principalUrl"], "bvn2", [leg(bytes(32), a, b, kernel=ours)])
        sim.mine(b)
        save("not-executed-window-kernel-of-bvn2-synthetic", sim.core(x, sim.mine(b + 2), "window_passed", construction=con))
    bvn2()
    open(out + "-worlds.json", "wb").write(canonical(worlds))


if __name__ == "__main__":
    main(*sys.argv[1:6])
