#!/usr/bin/env python3
"""Writes the zkev/1 vectors: positives, and mutations made by this script. Deterministic, offline.

usage: python gen_vectors.py <sources folder> <release-list.json> <out folder>

Sources (recorded inputs): cores/*.json.gz from build_sim.py; proofs.json, real proof files of accumulate-zk-lightclient.
Out: bases/<name>.json            a positive core
     core-vectors.json            [{name, base, ops | raw | run, expect, ...}]: ops turn the base into the file to judge
     pair-vectors.json            [{name, source, ..., expect}]: one statement with a proof of each stack
     MANIFEST.json                per vector: name, source, expected verdict and reason, oracle results, sha256 of the judged bytes

The expected verdict is written here by hand, per mutation. The oracle (zkev_ref.py) is asked afterwards and must agree: a
difference stops the run. The second oracle is the vendored Solidity (oracle_sol.py), merged from solidity.json.

"raw" holds the bytes themselves (latin-1) and "run" one byte repeated, where the file is not a mutated object.
ops: ["set", path, value] | ["del", path] | ["splice", path, start, end, hex] (byte offsets in a hex string)
"""
import copy, gzip, hashlib, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import bn254, build_sim as sim, zkev_ref as ref  # noqa: E402

CHAIN = 84532
GOOD = [("verified", None)]


def diff(a, b, path=()):
    """ops that turn a into b"""
    if canonical(a) == canonical(b):
        return []
    if isinstance(a, dict) and isinstance(b, dict):
        out = [["del", list(path) + [k]] for k in sorted(a) if k not in b]
        for k in sorted(b):
            out += diff(a[k], b[k], path + (k,)) if k in a else [["set", list(path) + [k], b[k]]]
        return out
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        return [o for i in range(len(a)) for o in diff(a[i], b[i], path + (i,))]
    if isinstance(a, str) and isinstance(b, str) and a[:2] == b[:2] == "0x" and len(a) % 2 == len(b) % 2 == 0 and len(b) > 200:
        i = 2
        while a[i:i + 2] == b[i:i + 2] and i < min(len(a), len(b)):
            i += 2
        j = 0
        while j < min(len(a), len(b)) - i and a[len(a) - j - 2:len(a) - j] == b[len(b) - j - 2:len(b) - j]:
            j += 2
        return [["splice", list(path), (i - 2) // 2, (len(a) - j - 2) // 2, "0x" + b[i:len(b) - j]]]
    return [["set", list(path), b]]


def apply(v, ops):
    v = copy.deepcopy(v)
    for o in ops:
        at = v
        if not o[1]:
            v = copy.deepcopy(o[2])
            continue
        for k in o[1][:-1]:
            at = at[k]
        k = o[1][-1]
        if o[0] == "set":
            at[k] = copy.deepcopy(o[2])
        elif o[0] == "del":
            del at[k]
        else:
            s = at[k]
            at[k] = s[:2 + 2 * o[2]] + o[4][2:] + s[2 + 2 * o[3]:]
    return v


def vector_bytes(v, bases):
    """the bytes to judge, from an entry of core-vectors.json"""
    if "run" in v:
        return bytes.fromhex(v["run"][0]) * v["run"][1]
    return v["raw"].encode("latin-1") if "raw" in v else canonical(apply(bases[v["base"]], v["ops"]))


def flip(h, at, bit=1):
    """one bit of a hex string, at a byte offset (negative: from the end)"""
    b = bytearray(unhex(h))
    b[at] ^= bit
    return tohex(bytes(b))


def sorted_nodes(nodes):
    return sorted(set(nodes), key=lambda x: keccak(unhex(x)))


# ------------------------------------------------------------------ rebuilding blocks, for forgeries that agree with themselves
def open_tries(inc):
    h = decode_header(unhex(inc["header"]))
    n = Nodes(inc["nodes"], "")
    key = rlp_encode(minimal(inc["index"]))
    return n.get(h["txs"], key), n.get(h["receipts"], key)


def seal(inc, tx, receipt, header=None):
    """a block with this transaction at the same index, and a receipt: the header follows. All parts agree, the block is made up."""
    key = rlp_encode(minimal(inc["index"]))
    f = rlp_decode(unhex(header or inc["header"]))
    f[4], a = sim.build_trie([(key, tx)])
    f[5], b = sim.build_trie([(key, receipt)])
    return dict(inc, header=tohex(rlp_encode(f)), nodes=sorted_nodes([tohex(x) for x in list(a.values()) + list(b.values())]))


def edit_receipt(raw, f):
    t = b"" if raw[0] >= 0xc0 else raw[:1]
    r = rlp_decode(raw[len(t):])
    f(r)
    return t + rlp_encode(r)


def edit_tx(raw, f):
    v = rlp_decode(raw[1:])
    f(v)
    return raw[:1] + rlp_encode(v)


class Core:
    """a mutable copy of a base with the repairs an attacker would make"""

    def __init__(self, base):
        self.c = copy.deepcopy(base)

    def block(self, f):
        """change the deciding block's header and keep the link to the event in it"""
        old = self.c["outcome"]["block"]
        h = rlp_decode(unhex(old))
        f(h)
        new = tohex(rlp_encode(h))
        for where in (self.c["outcome"]["event"], self.c["authorization"]["event"]):
            if where is not None and where["header"] == old:
                where["header"] = new
        self.c["outcome"]["block"] = new
        return self

    def relog(self, where, edit_r=None, edit_t=None):
        """change the receipt or the transaction of an event, and build the block around it again"""
        inc = self.c[where]["event"]
        tx, rc = open_tries(inc)
        tx = edit_tx(tx, edit_t) if edit_t else tx
        rc = edit_receipt(rc, edit_r) if edit_r else rc
        was = inc["header"]
        inc.update(seal(inc, tx, rc))
        if was == self.c["outcome"]["block"]:
            self.c["outcome"]["block"] = inc["header"]
        return self

    def state(self, edits):
        """change accounts and slots under the state root, rebuild the paths. edits: {address: {slot or "code": value}}"""
        h = decode_header(unhex(self.c["outcome"]["block"]))
        m = {keccak(unhex(x)): unhex(x) for x in self.c["state"]["nodes"]}
        root = h["state"]
        for a, e in edits.items():
            acc = rlp_decode(_get(m, root, keccak(a)))
            for k, v in e.items():
                if k == "code":
                    acc[3] = v
                else:
                    acc[2] = _put(m, acc[2], keccak(word(k)), rlp_encode(v.lstrip(b"\0")))
            root = _put(m, root, keccak(a), rlp_encode(acc))
        self.c["state"]["nodes"] = sorted_nodes([tohex(x) for x in m.values()])

        def put(f):
            f[3] = root
        self.block(put)
        return self.prune()

    def parent_state(self, address, key, value):
        """change one slot in the state of D's parent, and link the two blocks again"""
        m = {keccak(unhex(x)): unhex(x) for x in self.c["state"]["nodes"]}
        p = rlp_decode(unhex(self.c["outcome"]["parent"]))
        acc = rlp_decode(_get(m, p[3], keccak(address)))
        acc[2] = _put(m, acc[2], keccak(word(key)), rlp_encode(value.lstrip(b"\0")))
        p[3] = _put(m, p[3], keccak(address), rlp_encode(acc))
        self.c["outcome"]["parent"] = tohex(rlp_encode(p))
        self.c["state"]["nodes"] = sorted_nodes([tohex(x) for x in m.values()])

        def put(h):
            h[0] = keccak(rlp_encode(p))
        self.block(put)
        return self.prune()

    def prune(self):
        """drop the nodes that the checks do not use"""
        c = self.c
        n = Nodes(c["state"]["nodes"], "")
        r = judge(c, nodes=n)
        c["state"]["nodes"] = [x for x in c["state"]["nodes"] if keccak(unhex(x)) in n.used]
        del r
        return self


def _get(m, root, key):
    n = Nodes([], "")
    n.m = m
    return n.get(root, key)


def _put(m, root, key, value):
    """set the value of a key, present or absent. Returns the new root"""
    nib = [x for c in key for x in (c >> 4, c & 15)]
    path = lambda n: ([n[0][0] & 15] if n[0][0] >> 4 & 1 else []) + [x for c in n[0][1:] for x in (c >> 4, c & 15)]

    def pack(n, leaf):
        q = [leaf + (len(n) & 1)] + ([] if len(n) & 1 else [0]) + n
        return bytes(q[i] << 4 | q[i + 1] for i in range(0, len(q), 2))

    def store(node):
        raw = rlp_encode(node)
        if len(raw) < 32:
            return node
        m[keccak(raw)] = raw
        return keccak(raw)

    def go(r, rest):
        node = r if isinstance(r, list) else rlp_decode(m[r])
        if len(node) == 17:
            c = node[rest[0]]
            if c == b"":
                node[rest[0]] = store([pack(rest[1:], 2), value])
            else:
                node[rest[0]] = go(c, rest[1:])
        elif node[0][0] >> 4 & 2:
            p = path(node)
            if p != rest:
                k = next(i for i in range(len(p)) if p[i] != rest[i])
                fork = [b""] * 17
                fork[p[k]], fork[rest[k]] = store([pack(p[k + 1:], 2), node[1]]), store([pack(rest[k + 1:], 2), value])
                return store([pack(p[:k], 0), store(fork)] if k else fork)
            node[1] = value
        else:
            p = path(node)
            assert rest[:len(p)] == p
            node[1] = go(node[1], rest[len(p):])
        return store(node)
    out = go(root, nib)
    return out if isinstance(out, bytes) else keccak(rlp_encode(out))


LIST = None


def judge(core, nodes=None, **kw):
    lst = kw.pop("lst", LIST)
    raw = core if isinstance(core, bytes) else canonical(core)
    if "block" not in kw:
        try:
            c = json.loads(raw)
            c = c.get("core", c)
            kw["block"] = (CHAIN, keccak(unhex(c["outcome"]["block"])))
        except (ValueError, TypeError, KeyError, AttributeError):
            kw["block"] = None
    if nodes is not None:
        real, ref.Nodes = ref.Nodes, lambda n, where: nodes if where == "state" else real(n, where)
        try:
            return ref.verify(raw, lst, kw["block"], kw.get("require", ()))
        finally:
            ref.Nodes = real
    return ref.verify(raw, lst, kw["block"], kw.get("require", ()))


def main(src, lst_path, out):
    global LIST
    LIST = json.load(open(lst_path))
    bases = {f[:-8]: json.loads(gzip.open(os.path.join(src, "cores", f)).read()) for f in sorted(os.listdir(os.path.join(src, "cores")))}
    vectors = []

    def add(name, base, result, expect, **kw):
        """result: a core, or bytes. kw: block (None, or "other"), require, release (name of a list), source"""
        vectors.append(dict(kw, name=name, base=base, result=result.c if isinstance(result, Core) else result, expect=expect))

    for n in bases:
        add(n, n, bases[n], ("verified", None))
    import mutations
    mutations.core_vectors(bases, add, Core, LIST)
    proofs = json.load(open(os.path.join(src, "proofs.json")))
    pairs = mutations.pair_vectors(proofs)

    os.makedirs(os.path.join(out, "bases"), exist_ok=True)
    for n, c in bases.items():
        write(os.path.join(out, "bases", n + ".json"), canonical(c))
    lists = mutations.release_lists(LIST)
    manifest, core_out, bad = [], [], []
    names = set()
    for v in vectors:
        assert v["name"] not in names, "name used twice: " + v["name"]
        names.add(v["name"])
        raw = v["result"] if isinstance(v["result"], bytes) else canonical(v["result"])
        entry = {"name": v["name"], "base": v["base"], "expect": {"verdict": v["expect"][0], "reason": v["expect"][1]},
                 "trustedBlock": None, "require": list(v.get("require", ())), "releaseList": v.get("release", "release")}
        kw = {}
        if "block" in v:
            kw["block"] = v["block"] and (v["block"][0], v["block"][1])
        r = judge(raw, lst=lists[entry["releaseList"]], require=entry["require"], **kw)
        b = kw.get("block", "own")
        if b == "own":
            try:
                c = json.loads(raw)
                b = (CHAIN, keccak(unhex(c.get("core", c)["outcome"]["block"])))
            except (ValueError, TypeError, KeyError, AttributeError):
                b = None
        entry["trustedBlock"] = b and {"chainId": str(b[0]), "hash": tohex(b[1])}
        if isinstance(v["result"], bytes):
            if len(raw) > 1 << 20 and raw == raw[:1] * len(raw):
                entry["run"] = [raw[:1].hex(), len(raw)]
            else:
                entry["raw"] = raw.decode("latin-1")
        else:
            entry["ops"] = diff(bases[v["base"]], v["result"])
            assert canonical(apply(bases[v["base"]], entry["ops"])) == raw, v["name"]
        got = (r["verdict"], r["reason"])
        if got != tuple(v["expect"]):
            bad.append("%s: expected %s, the reference says %s (%s)" % (v["name"], v["expect"], got, r["detail"]))
        if v["expect"][0] == "verified":
            entry["answer"] = {k: r[k] for k in ("actionKey", "outcome", "effects", "trust", "evidenceHash", "evidenceSize")}
        core_out.append(entry)
        manifest.append({"name": v["name"], "class": "core", "source": source_of(v["base"], v["name"] == v["base"]), "expect": entry["expect"],
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": None}, "sha256": tohex(sha256(raw))})
    for p in pairs:
        assert p["name"] not in names, p["name"]
        names.add(p["name"])
        got = judge_pair(p)
        if got != (p["expect"]["verdict"], p["expect"]["reason"]):
            bad.append("%s: expected %s, the reference says %s" % (p["name"], p["expect"], got))
        body = {k: p[k] for k in ("programA", "programB", "publicValuesA", "publicValuesB", "proofA", "proofB")}
        manifest.append({"name": p["name"], "class": "pair", "source": p["source"], "expect": p["expect"],
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": None}, "sha256": tohex(sha256(canonical(body)))})
    if bad:
        raise SystemExit("\n".join(bad))
    sol = json.load(open(os.path.join(src, "solidity.json"))) if os.path.exists(os.path.join(src, "solidity.json")) else {}
    for m in manifest:
        m["oracles"]["solidity"] = sol.get(m["sha256"])
        bad += disagreement(m)
    if bad:
        raise SystemExit("\n".join(bad))
    write(os.path.join(out, "core-vectors.json"), canonical(core_out) + b"\n")
    write(os.path.join(out, "pair-vectors.json"), canonical(pairs) + b"\n")
    for n, v in lists.items():
        if n != "release":
            write(os.path.join(out, "release-lists", n + ".json"), canonical(v) + b"\n")
    files = {os.path.relpath(os.path.join(d, f), out).replace("\\", "/"): tohex(sha256(open(os.path.join(d, f), "rb").read()))
             for d, _, fs in os.walk(out) for f in fs if f != "MANIFEST.json"}
    m = {"format": "zkev-vectors/1", "releaseListSha256": tohex(sha256(canonical(LIST))), "files": files, "vectors": manifest}
    write(os.path.join(out, "MANIFEST.json"), (json.dumps(m, indent=1, sort_keys=True) + "\n").encode())
    pos = sum(m["expect"]["verdict"] == "verified" for m in manifest)
    print("%d vectors: %d positive, %d not; %d without a solidity verdict" % (len(manifest), pos, len(manifest) - pos,
                                                                            sum(m["oracles"]["solidity"] is None for m in manifest)))
    print("manifest sha256", hashlib.sha256(open(os.path.join(out, "MANIFEST.json"), "rb").read()).hexdigest())


def source_of(base, is_base):
    kind = "simulated chain" + (", synthetic intent" if base.endswith("-synthetic") else ", real intent and real proofs replayed from Base Sepolia")
    return kind if is_base else "mutation of " + base


def judge_pair(p):
    """the same order as ZKEV1.md 6.3"""
    if p["proofA"] is None or p["proofB"] is None or p["programA"] is None or p["programB"] is None:
        return ("refused", "stack_missing")
    if p["publicValuesA"] != p["publicValuesB"]:
        return ("refused", "public_values_mismatch_between_stacks")
    pv = unhex(p["publicValuesA"])
    known = {tuple(x) for x in p["programs"]}
    if (p["programA"], p["programB"]) not in known:
        return ("refused", "program_id")
    bad = ref.cached(bn254.check_a, unhex(p["programA"]), pv, unhex(p["proofA"])) or ref.cached(bn254.check_b, unhex(p["programB"]), pv, unhex(p["proofB"]))
    return ("refused", bad) if bad else ("verified", None)


# Refusals by rules of zkev/1 that the contracts do not have, so a contract may accept what the vector changes. Any other refusal of a
# vector that a contract was asked about must be a revert.
STRICTER = {
    "trailing_bytes": "the verifiers ignore bytes after a proof; zkev/1 wants one encoding",
    "stack_missing": "the other stack was not asked",
    "program_id": "a proof of another known program is a good proof of another statement",
    "public_values_mismatch_between_stacks": "each verifier sees one stack",
}
# Vectors that hold a good proof, unchanged, in a file where it does not belong. The contracts accept the proof; the file is refused.
GOOD_PROOF = {"proof-of-another-intent", "authorization-of-another-intent", "proof-claimed", "event-for-not-proven",
              "shown-as-proven", "with-an-anchor-part", "set-after-the-control-taken"}


def disagreement(m):
    """compares the contracts' answer with the expected verdict"""
    s = m["oracles"]["solidity"]
    if s is None:
        return []
    said = [x for x in (s.get("intent"), s.get("steps"), s.get("a"), s.get("b")) if x]
    if m["expect"]["verdict"] == "verified":
        return ["%s: expected verified, a contract reverts" % m["name"]] if "revert" in said else []
    if not said or "revert" in said or m["expect"]["reason"] in STRICTER or m["name"].split("/")[-1] in GOOD_PROOF:
        return []
    return ["%s: refused as %s, but the contracts accept" % (m["name"], m["expect"]["reason"])]


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(data)


if __name__ == "__main__":
    main(*sys.argv[1:4])
