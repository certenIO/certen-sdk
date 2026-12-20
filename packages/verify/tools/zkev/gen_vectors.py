#!/usr/bin/env python3
"""Writes the zkev/1 vectors: positives, and mutations made by this script. Deterministic, offline.

usage: python gen_vectors.py <sources folder> <release-list.json> <out folder>

Sources (recorded inputs): cores/*.json.gz from build_sim.py; proofs.json, real proof files of accumulate-zk-lightclient.
Out: bases/<name>.json            a positive core
     core-vectors.json            [{name, base, ops | raw | run, expect, ...}]: ops turn the base into the file to judge. With `trustedBlocks`, `require`, the
                                  name of the release list, and `finality`: null for a verifier without a finality module, or the table of a stand-in
                                  (stand_in below). `answer`: what the rest of the answer must say
     pair-vectors.json            [{name, source, ..., expect}]: one statement with a proof of each stack
     MANIFEST.json                per vector: name, source, expected verdict and reason, oracle results, sha256 of the judged bytes

The expected verdict is written here by hand, per mutation. The oracle (zkev_ref.py) is asked afterwards and must agree: a
difference stops the run. The second oracle is the vendored Solidity (oracle_sol.py), merged from solidity.json.
The third is the light client project's own Python (oracle_zklc.py), merged from zklc.json: it judges the Accumulate transactions.

"raw" holds the bytes themselves (latin-1) and "run" one byte repeated, where the file is not a mutated object.
ops: ["set", path, value] | ["del", path] | ["splice", path, start, end, hex] (byte offsets in a hex string)
"""
import copy, gzip, hashlib, json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import *  # noqa: E402,F403
import bn254, build_sim as sim, release_list, zkev_ref as ref  # noqa: E402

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


def events(c):
    """every event in the file, as the object that holds it"""
    out = [c["outcome"]["event"], c["outcome"]["created"], c["outcome"]["afterRun"], c["authorization"]["event"]]
    out += list(c["controls"].values())
    if c["state"]:
        out += [c["state"]["afterRun"], c["state"]["legRun"]] + [x["event"] for x in c["state"]["proofs"]]
    return [x for x in out if x is not None]


def elements(c):
    """every CONTROL that the core and the state name"""
    return c["outcome"]["epochs"] + (c["state"]["epochs"] if c["state"] else [])


class Core:
    """a mutable copy of a base (as build_sim.view gives it) with the repairs an attacker would make"""

    def __init__(self, base):
        self.c = copy.deepcopy(base if "state" in base else sim.view(base))

    def out(self):
        return sim.emit(self.c)

    def reheader(self, old, new):
        """one block in the place of another, wherever the file shows it"""
        for x in events(self.c) + [self.c["outcome"], self.c["state"] or {}] + self.c["records"]:
            for k in ("header", "block"):
                if x.get(k) == old:
                    x[k] = new
        for k, pair in (((self.c["state"] or {}).get("epochEnds")) or {}).items():
            pair[:] = [new if x == old else x for x in pair]
        for x in elements(self.c):
            if x["blockHash"] == tohex(keccak(unhex(old))):
                h = decode_header(unhex(new))
                x.update(blockHash=tohex(h["hash"]), blockNumber=str(h["number"]))
        return self

    def block(self, f, state=False):
        """change the header of the deciding block, or of the block of the state, and keep the events in it linked to it"""
        old = (self.c["state"] if state else self.c["outcome"])["block"]
        h = rlp_decode(unhex(old))
        f(h)
        return self.reheader(old, tohex(rlp_encode(h)))

    def relog(self, inc, edit_r=None, edit_t=None):
        """change the receipt or the transaction of an event, and build the block around it again. inc: the event, or "outcome", "authorization", or
        the place of a CONTROL in the list"""
        if not isinstance(inc, dict):
            inc = self.c["controls"][self.c["outcome"]["epochs"][inc]["txHash"]] if isinstance(inc, int) else (self.c[inc]["event"] or self.c[inc]["created"])
        tx, rc = open_tries(inc)
        tx = edit_tx(tx, edit_t) if edit_t else tx
        rc = edit_receipt(rc, edit_r) if edit_r else rc
        was = inc["header"]
        inc.update(seal(inc, tx, rc))
        if was in [self.c["outcome"]["block"], self.c["state"] and self.c["state"]["block"]] + [x["block"] for x in self.c["records"]] or inc in self.c["controls"].values():
            self.reheader(was, inc["header"])
        return self

    def state(self, edits, lst=None):
        """change accounts and slots under the state root, rebuild the paths. edits: {address: {slot or "code": value}}"""
        return self.edit(self.c["state"], edits).prune(lst)

    def reroot(self, part, nodes):
        """other nodes, the first of them as the root"""
        part["nodes"] = nodes
        h = rlp_decode(unhex(part["block"]))
        h[3] = keccak(unhex(nodes[0]))
        self.reheader(part["block"], tohex(rlp_encode(h)))

    def follow(self):
        """the core says of every CONTROL what its receipt shows"""
        for x in elements(self.c):
            e = self.c["controls"][x["txHash"]]
            x["changes"] = ref.changes_before(decode_receipt(open_tries(e)[1])[2], e["logIndex"], unhex(self.c["leg"]["kernel"]))
        return self

    def edit(self, part, edits):
        """part: the state or a records file. From a records file the nodes that nothing needs any more are dropped"""
        h = decode_header(unhex(part["block"]))
        m = {keccak(unhex(x)): unhex(x) for x in part["nodes"]}
        root = h["state"]
        for a, e in edits.items():
            acc = rlp_decode(_get(m, root, keccak(a)))
            for k, v in e.items():
                if k == "code":
                    acc[3] = v
                elif isinstance(k, bytes):  # the hashed key itself, in the place of a slot number
                    acc[2] = _put(m, acc[2], k, rlp_encode(v))
                elif isinstance(v, tuple):  # the bytes of the leaf as they are
                    acc[2] = _put(m, acc[2], keccak(word(k)), v[0])
                else:
                    acc[2] = _put(m, acc[2], keccak(word(k)), rlp_encode(v.lstrip(b"\0")))
            root = _put(m, root, keccak(a), rlp_encode(acc))
        if part is not self.c["state"]:
            live, todo = set(), [root]
            while todo:
                x = todo.pop()
                if isinstance(x, list):
                    todo += x
                elif x in m and x not in live:
                    live.add(x)
                    todo.append(rlp_decode(m[x]))
                elif len(x) > 32 and x[0] >= 0xc0:  # an account
                    todo += rlp_decode(x)
            m = {k: x for k, x in m.items() if k in live}
        part["nodes"] = sorted_nodes([tohex(x) for x in m.values()])
        f = rlp_decode(unhex(part["block"]))
        f[3] = root
        return self.reheader(part["block"], tohex(rlp_encode(f)))

    def prune(self, lst=None):
        """drop the nodes that the checks do not use"""
        st = self.c["state"]
        n = Nodes(st["nodes"], "")
        judge(self.out(), nodes=n, lst=lst or LIST)
        st["nodes"] = [x for x in st["nodes"] if keccak(unhex(x)) in n.used]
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


def stand_in(table):
    """a finality module that a vector brings along. table: [{evidence, chainId, number, hash, level}]: what each evidence proves. Evidence that is
    not in it is of a kind that this verifier does not know"""
    def module(evidence, chain, number, h, level):
        p = next((p for p in table if unhex(p["evidence"]) == evidence), None)
        if p is None:
            return ref.CANNOT
        return None if (int(p["chainId"]), int(p["number"]), unhex(p["hash"]), p["level"]) == (chain, number, h, level) else "it proves something else"
    return None if table is None else module


def answer(r):
    """the parts of an answer that a vector fixes: all but the texts for people, and of these the first sentence"""
    if r["verdict"] == "refused":
        return {k: r[k] for k in ("evidenceHash", "evidenceSize")}
    out = {k: r[k] for k in ("actionKey", "block", "effects", "evidenceHash", "evidenceSize", "intentProven", "outcome")}
    out["blocks"] = [{k: b[k] for k in ("basis", "hash", "level", "number", "role")} for b in r["blocks"]]
    out["missing"] = sorted({c["reason"] for c in r["checks"] if c["verdict"] == "unverifiable"})
    if r["verdict"] == "verified":
        out.update(headline=r["summary"][0], kernelCall=next((c["detail"] for c in r["checks"] if c["id"] == "kernel_call"), None), notShown=r["notShown"], trust=r["trust"])
    return out


def judge(core, nodes=None, **kw):
    """block: what the caller vouches for. Without it: every block in the file, as a deceived caller would"""
    lst = kw.pop("lst", LIST)
    raw = core if isinstance(core, bytes) else canonical(core)
    real, ref.Nodes = ref.Nodes, (lambda n, where: nodes if nodes is not None and where == "state" else real(n, where))
    try:
        return ref.verify(raw, lst, trusted(raw, lst, kw), kw.get("require", ()), finality=stand_in(kw.get("finality")))
    finally:
        ref.Nodes = real


def trusted(raw, lst, kw):
    if "block" in kw:
        return kw["block"]
    out = sim.asked(raw, lst)
    if not out:  # refused: then every block in the file that can be read
        try:
            x = sim.view(json.loads(raw))
            heads = [x["outcome"]["block"], (x["state"] or {}).get("block")] + [e["header"] for e in events(x)] + [r["block"] for r in x["records"]] + sum(((x["state"] or {}).get("epochEnds") or {}).values(), [])
            chain = sim.chain_of(x)
            for h in [decode_header(unhex(h))["hash"] for h in heads if h] + [unhex(e["blockHash"]) for e in elements(x)]:
                if (chain, h) not in out:
                    out.append((chain, h))
        except (ValueError, TypeError, KeyError, IndexError, AttributeError, AssertionError, Refused, Missing):
            pass
    return out


def main(src, lst_path, out):
    global LIST
    published = json.load(open(lst_path))
    LIST = sim.two_releases(published)
    bases = {f[:-8]: json.loads(gzip.open(os.path.join(src, "cores", f)).read()) for f in sorted(os.listdir(os.path.join(src, "cores")))}
    vectors = []

    def add(name, base, result, expect, **kw):
        """result: a file, or bytes. kw: block (what the caller vouches for), require, release (name of a list), source"""
        kw.setdefault("release", "release" if sim.view(bases[base])["release"]["id"] == LIST["releases"][1]["id"] else sim.TWO)
        vectors.append(dict(kw, name=name, base=base, result=result.out() if isinstance(result, Core) else result, expect=expect))

    for n in bases:
        add(n, n, bases[n], ("refused", "addition_core") if n in sim.REFUSED else ("verified", None))
    import mutations
    mutations.core_vectors(bases, add, Core, published)
    proofs = json.load(open(os.path.join(src, "proofs.json")))
    pairs = mutations.pair_vectors(proofs)

    os.makedirs(os.path.join(out, "bases"), exist_ok=True)
    for n, c in bases.items():
        write(os.path.join(out, "bases", n + ".json"), canonical(c))
    lists = mutations.release_lists(published)
    for v in lists.values():
        release_list.check_list(v)
    manifest, core_out, bad = [], [], []
    names = set()
    for v in vectors:
        assert v["name"] not in names, "name used twice: " + v["name"]
        names.add(v["name"])
        raw = v["result"] if isinstance(v["result"], bytes) else canonical(v["result"])
        entry = {"name": v["name"], "base": v["base"], "expect": {"verdict": v["expect"][0], "reason": v["expect"][1]},
                 "trustedBlocks": [], "require": list(v.get("require", ())), "releaseList": v.get("release", "release"), "finality": v.get("finality")}
        kw = {}
        if "block" in v:
            kw["block"] = v["block"]
        r = judge(raw, lst=lists[entry["releaseList"]], require=entry["require"], finality=entry["finality"], **kw)
        entry["trustedBlocks"] = [{"chainId": str(c), "hash": tohex(x)} for c, x in trusted(raw, lists[entry["releaseList"]], kw)]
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
        entry["answer"] = answer(r)
        core_out.append(entry)
        manifest.append({"name": v["name"], "class": "core", "source": source_of(v["base"], v["name"] == v["base"]), "expect": entry["expect"],
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": None}, "sha256": tohex(sha256(raw))})
    ends_out = mutations.ends_vectors(json.load(open(os.path.join(src, "adiri-cases.json"))))
    for v in ends_out:
        assert v["name"] not in names, v["name"]
        names.add(v["name"])
        got, body = ref.judge_ends(v), {k: x for k, x in v.items() if k not in ("name", "expect")}
        if got != (v["expect"]["verdict"], v["expect"]["reason"]):
            bad.append("%s: expected %s, the reference says %s" % (v["name"], v["expect"], got))
        manifest.append({"name": v["name"], "class": "ends", "source": "a history of C07 (pkg/outcome/rules, state_vectors.json)", "expect": v["expect"],
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": {"errors": [], "intent": None, "steps": None, "why": "numbers, times and epochs of blocks only: no contract judges them"}}, "sha256": tohex(sha256(canonical(body)))})
    for p in pairs:
        assert p["name"] not in names, p["name"]
        names.add(p["name"])
        got = judge_pair(p)
        if got != (p["expect"]["verdict"], p["expect"]["reason"]):
            bad.append("%s: expected %s, the reference says %s" % (p["name"], p["expect"], got))
        body = {k: p[k] for k in ("programA", "programB", "publicValuesA", "publicValuesB", "proofA", "proofB")}
        manifest.append({"name": p["name"], "class": "pair", "source": p["source"], "expect": p["expect"],
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": None}, "sha256": tohex(sha256(canonical(body)))})
    row = next(r for r in LIST["releases"][0]["deployments"] if r["chainId"] == str(sim.CHAIN))
    real = {(int(s["from"]), int(s["to"])): s for x in bases.values() if sim.view(x)["authorization"]["lightClient"] == row["lightClient"]
            for s in sim.all_steps(sim.view(x)["authorization"]["steps"]) if s["kind"] == "direct"}
    for p in json.load(open(os.path.join(src, "proofs.json"))):
        v = words(unhex(p["publicValues"]))
        if p["name"].startswith(("chain-", "k8-agg-")):
            assert tohex(v[2]) == row["chainIdHash"]
            a, b = (str(int.from_bytes(v[i], "big")) for i in (3, 8))
            real[int(a), int(b)] = {"from": a, "kind": "direct", "programA": p["programs"][0], "programB": p["programs"][1], "proofA": p["proofA"],
                                    "proofB": p["proofB"], "publicValues": p["publicValues"], "to": b}
    steps_out = []
    for name, size, named, steps, beside, verdict, reason in mutations.step_vectors(row, real):
        name = "steps/" + name
        assert name not in names, name
        names.add(name)
        body = dict(beside, named=named, size=size, steps=steps)
        got, want = ref.judge_steps(body, row), {"verdict": verdict, "reason": reason}
        if got != (verdict, reason):
            bad.append("%s: expected %s, the reference says %s" % (name, want, got))
        steps_out.append(dict(body, name=name, chainId=row["chainId"], lightClient=row["lightClient"], expect=want))
        manifest.append({"name": name, "class": "steps", "source": "real steps of BVN1 from one light client, cut into small segments", "expect": want,
                         "oracles": {"reference": {"verdict": got[0], "reason": got[1]}, "solidity": None}, "sha256": tohex(sha256(canonical(body)))})
    if bad:
        raise SystemExit("\n".join(bad))
    sol = json.load(open(os.path.join(src, "solidity.json"))) if os.path.exists(os.path.join(src, "solidity.json")) else {}
    zklc = json.load(open(os.path.join(src, "zklc.json")))["answers"] if os.path.exists(os.path.join(src, "zklc.json")) else {}
    for m in manifest:
        if m["class"] != "ends":
            m["oracles"]["solidity"] = sol.get(m["sha256"])
        m["oracles"]["zklc_ref"] = zklc.get(m["sha256"])
        bad += disagreement(m)
    if bad:
        raise SystemExit("\n".join(bad))
    write(os.path.join(out, "core-vectors.json"), canonical(core_out) + b"\n")
    write(os.path.join(out, "pair-vectors.json"), canonical(pairs) + b"\n")
    write(os.path.join(out, "step-vectors.json"), canonical(steps_out) + b"\n")
    write(os.path.join(out, "ends-vectors.json"), canonical(ends_out) + b"\n")
    for n, v in lists.items():
        if n != "release":
            write(os.path.join(out, "release-lists", n + ".json"), canonical(v) + b"\n")
    files = {os.path.relpath(os.path.join(d, f), out).replace("\\", "/"): tohex(sha256(open(os.path.join(d, f), "rb").read()))
             for d, _, fs in os.walk(out) for f in fs if f != "MANIFEST.json"}
    m = {"format": "zkev-vectors/1", "releaseListSha256": tohex(sha256(canonical(published))), "files": files, "vectors": manifest}
    write(os.path.join(out, "MANIFEST.json"), (json.dumps(m, indent=1, sort_keys=True) + "\n").encode())
    pos = sum(m["expect"]["verdict"] == "verified" for m in manifest)
    print("%d vectors: %d positive, %d not; %d without a solidity verdict" % (len(manifest), pos, len(manifest) - pos,
                                                                            sum(m["oracles"]["solidity"] is None for m in manifest)))
    print("manifest sha256", hashlib.sha256(open(os.path.join(out, "MANIFEST.json"), "rb").read()).hexdigest())


def source_of(base, is_base):
    if base == "executed-7c69d584":
        return "real blocks of Base Sepolia, real intent and real proofs (live_core.py)" if is_base else "mutation of " + base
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
    "step_hop_missing": "the proof of a wrapped step is what is missing; the contracts had it",
    "step_record_missing": "the same",
    "segment_missing": "the contracts are asked only about what the file shows",
}
# Vectors that hold a good proof, unchanged, in a file where it does not belong. The contracts accept the proof; the file is refused.
GOOD_PROOF = {"proof-of-another-intent", "authorization-of-another-intent", "proof-claimed", "event-for-not-proven",
              "shown-as-proven", "with-an-anchor-part", "set-after-the-control-taken",
              "proof-claimed-by-the-block", "proof-in-the-wrong-part",
              "later-proof-claimed-with-another-number", "executed-with-state-cfdc0555", "step-hex-upper-case"}


# Step vectors in which a public value is changed: no proof can hold, whatever rule refuses them first
WRONG_VALUES = ("-from-another-hash", "-from-another-validators", "-from-another-seconds", "-from-another-nanoseconds", "a-backfill-of-two-items", "a-step-as-late-as-its-start", "aggregate/another-program", "a-step-down-in-the-hop")


def disagreement(m):
    """compares the contracts' answer with the expected verdict"""
    s = m["oracles"]["solidity"]
    if s is None:
        return []
    said = [x for x in (s.get("intent"), s.get("steps"), s.get("a"), s.get("b")) if x]
    if m["expect"]["verdict"] == "verified":
        return ["%s: expected verified, a contract reverts" % m["name"]] if "revert" in said else []
    if m["class"] == "steps":  # each proof alone. How steps join is not a contract's question
        return ["%s: a verifier says otherwise" % m["name"]] if ("revert" in said) != (m["expect"]["reason"] == "groth16_a" or m["name"].endswith(WRONG_VALUES)) else []
    if not said or "revert" in said or m["expect"]["reason"] in STRICTER or m["name"].split("/")[-1] in GOOD_PROOF:
        return []
    return ["%s: refused as %s, but the contracts accept" % (m["name"], m["expect"]["reason"])]


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(data)


if __name__ == "__main__":
    main(*sys.argv[1:4])
