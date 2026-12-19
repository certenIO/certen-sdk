#!/usr/bin/env python3
"""Removes each rule of the reference verifier in turn and shows that a vector notices.

usage: python rule_kill.py <fixtures/zk> <spec/release-list.json>

A rule is one need() call, one `raise Refused`, or one Session.unver() call in zkev_ref.py or zkev_lib.py. A need() that is
switched off lets the run go on, so only the vectors that it refused can change. It is
  killed    when at least one of those vectors then gets another verdict or reason,
  backed    when all of them are still refused under the same name by a later rule,
  unkilled  when no vector reaches it.
`raise Refused` and unver() cannot be switched off without a crash. For them it is enough that a vector ends there.
Exit code 1 if anything is unkilled.
"""
import ast, json, os, sys, traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_vectors as gen, zkev_lib as lib, zkev_ref as ref  # noqa: E402

fix, lst = sys.argv[1:3]
lists = {"release": json.load(open(lst))}
for f in os.listdir(os.path.join(fix, "release-lists")):
    lists[f[:-5]] = json.load(open(os.path.join(fix, "release-lists", f)))
bases = {f[:-5]: json.load(open(os.path.join(fix, "bases", f))) for f in os.listdir(os.path.join(fix, "bases"))}
vectors = json.load(open(os.path.join(fix, "core-vectors.json")))


def run(v):
    raw = gen.vector_bytes(v, bases)
    try:
        r = ref.verify(raw, lists[v["releaseList"]], [(int(t["chainId"]), int(t["number"]), lib.unhex(t["hash"])) for t in v["trustedBlocks"]], v["require"])
        return r["verdict"], r["reason"]
    except Exception as e:  # without a rule, a later line may fail: no answer is another answer
        return "no answer", type(e).__name__


# every place where a verdict other than "verified" is made
sites, raises, unvers = {}, {}, {}
for name in ("zkev_ref.py", "zkev_lib.py"):
    tree = ast.parse(open(os.path.join(HERE, name), encoding="utf-8").read())
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and getattr(n.func, "id", None) == "need":
            sites[(name, n.lineno)] = ast.unparse(n)[:110]
        if isinstance(n, ast.Raise) and n.exc is not None and ast.unparse(n.exc).startswith("Refused(") and ast.unparse(n.exc) != "Refused(reason, detail)":
            raises[(name, n.lineno)] = ast.unparse(n)[:110]
        if isinstance(n, ast.Call) and getattr(n.func, "attr", None) == "unver":
            unvers[(name, n.lineno)] = ast.unparse(n)[:110]

ended = {}
plain = lib.Refused.__init__


def noting(self, *a):
    plain(self, *a)
    for f in reversed(traceback.extract_stack()[:-1]):
        k = (os.path.basename(f.filename), f.lineno)
        if k in raises:
            ended.setdefault(k, 0)
            ended[k] += 1
            break


seen_unver = {}
real_unver = ref.Session.unver


def unver(self, *a):
    k = ("zkev_ref.py", sys._getframe(1).f_lineno)
    seen_unver[k] = seen_unver.get(k, 0) + 1
    return real_unver(self, *a)


lib.Refused.__init__, ref.Session.unver = noting, unver
hits, base = {}, {}
for v in vectors:
    lib.HIT.clear()
    base[v["name"]] = run(v)
    assert base[v["name"]] == (v["expect"]["verdict"], v["expect"]["reason"]), v["name"]
    for s in lib.HIT:
        hits.setdefault(s, []).append(v)
bad = 0
count = {"killed": 0, "backed": 0, "unkilled": 0}
for s, text in sorted(sites.items()):
    lib.OFF.clear()
    lib.OFF.add(s)
    changed = [(v["name"], run(v)) for v in hits.get(s, [])]
    changed = [(n, r) for n, r in changed if r != base[n]]
    state = "killed" if changed else "backed" if s in hits else "unkilled"
    count[state] += 1
    example = "%s -> %s" % changed[0] if changed else ", ".join(v["name"] for v in hits.get(s, [])[:2])
    print("%-9s %s:%d %s | %d vectors | %s" % (state, s[0], s[1], text, len(hits.get(s, [])), example))
lib.OFF.clear()
for title, table, seen in (("raise", raises, ended), ("unver", unvers, seen_unver)):
    for s, text in sorted(table.items()):
        state = "killed" if s in seen else "unkilled"
        count[state] += 1
        print("%-9s %s:%d %s %s | %d times" % (state, s[0], s[1], title, text, seen.get(s, 0)))

# bn254.py: every `if` that ends in a refusal, an error or False, and every `not` check of a point, made never true. Judged on the pairs.
import bn254, types  # noqa: E402

path = os.path.join(HERE, "bn254.py")
text = open(path, encoding="utf-8").read()
pairs = json.load(open(os.path.join(fix, "pair-vectors.json")))


def guards(tree):
    for f in tree.body:
        if isinstance(f, ast.FunctionDef) and f.name in ("_g1", "_g2", "groth16", "check_a", "check_b"):
            for n in ast.walk(f):
                if isinstance(n, ast.If) and len(n.body) == 1 and isinstance(n.body[0], (ast.Return, ast.Raise)):
                    yield f.name, n


def judged(m):
    out = []
    for p in pairs:
        if p["programA"] and p["programB"] and p["proofA"] and p["proofB"]:
            for f, k in ((m.check_a, "A"), (m.check_b, "B")):
                try:
                    out.append(f(lib.unhex(p["program" + k]), lib.unhex(p["publicValues" + k]), lib.unhex(p["proof" + k])))
                except Exception as e:
                    out.append(type(e).__name__)
    return out


right = judged(bn254)
for i, (fn, node) in enumerate(list(guards(ast.parse(text)))):
    tree = ast.parse(text)
    node = list(guards(tree))[i][1]
    line = "%s: %s" % (fn, ast.unparse(node.test))
    node.test = ast.copy_location(ast.Constant(False), node.test)
    m = types.ModuleType("bn254_cut")
    m.__file__ = path
    exec(compile(tree, path, "exec"), m.__dict__)
    changed = sum(a != b for a, b in zip(judged(m), right, strict=True))
    state = "killed" if changed else "backed"
    count[state] += 1
    print("%-9s bn254.py %s | %d answers change" % (state, line, changed))
print(count)
sys.exit(1 if count["unkilled"] else 0)
