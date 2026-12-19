#!/usr/bin/env python3
"""Removes each rule of the reference verifier in turn and shows that a vector notices.

usage: python rule_kill.py <fixtures/zk> <spec/release-list.json>

A rule is one need() call, one `raise Refused`, or one Session.unver() call in zkev_ref.py or zkev_lib.py. A need() that is
switched off lets the run go on, so only the vectors that it refused can change. It is
  killed    when at least one of those vectors then gets another verdict or reason,
  backed    when all of them are still refused under the same name by a later rule,
  unkilled  when no vector reaches it.
Rules that are more than one such line are replaced by a likely mistake (ALTERED).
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
vectors = json.load(open(os.path.join(fix, "core-vectors.json"))) + json.load(open(os.path.join(fix, "step-vectors.json"))) + json.load(open(os.path.join(fix, "ends-vectors.json")))
row = next(r for r in lists["release"]["releases"][0]["deployments"] if r["chainId"] == "84532")


def run(v, of=ref):
    if "leftAt" in v:
        try:
            return of.judge_ends(v)
        except Exception as e:
            return "no answer", type(e).__name__
    if "steps" in v:
        try:
            return of.judge_steps(v, row)
        except Exception as e:
            return "no answer", type(e).__name__
    raw = gen.vector_bytes(v, bases)
    try:
        r = of.verify(raw, lists[v["releaseList"]], [(int(t["chainId"]), lib.unhex(t["hash"])) for t in v["trustedBlocks"]], v["require"])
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

# Rules that are not one line to switch off: each is replaced by the mistake another implementation could make (C07 review 4, B1 and B4).
import types  # noqa: E402

ALTERED = [
    ("the deciding block need not be known", 'S.rests_on("the deciding block", D)', "pass"),
    ("the block of the state need not be known", 'S.rests_on("the block of the state", W)', "pass"),
    ("the block of the first proof need not be known", 'S.rests_on("the first proof", h)', "pass"),
    ("the block of a kernel event need not be known", "    S.rests_on(where, h)\n", ""),
    ("a wrapped step without a hop is believed", '        S.unver("headers", "step_hop_missing", "nothing proves the way from %s to %s" % (s["from"], s["to"]))\n', ""),
    ("a wrapped step without a record is believed", 'S.unver("headers", "step_record_missing", "nothing shows that the light client holds header " + s["to"])', "pass"),
    ("a hop may start at any header", 'need(int(p["from"]) == at[0], "step_chain_gap", "in the hop to " + s["to"])\n        at = int(p["to"]), check_step(p, row, at[1], False, S)',
     'w_ = words(unhex(p["publicValues"]))\n        at = int(p["to"]), check_step(p, row, (w_[4], w_[5], int.from_bytes(w_[6], "big"), int.from_bytes(w_[7], "big")), False, S)'),
    ("a hop may end at another header of that height", 'at == (int(s["to"]), end), "step_hop"', 'at[0] == int(s["to"]), "step_hop"'),
    ("a hop of one item only", "check_step(p, row, at[1], False, S)", "check_step(p, row, at[1], True, S)"),
    ("the record of a wrapped step is not compared whole", 'need(header == end, "step_record"', 'need(header is not None and header[0] == end[0], "step_record"'),
    ("the block of a records file need not be known", 'S.rests_on("the block of a records file", W)', "pass"),
    ("the block of a CONTROL need not be known", 'S.rests_on("a CONTROL", head)', "pass"),
    ("a CONTROL without its receipt is believed", '            S.unver("control_receipt", "control_receipt_missing", "no file for the CONTROL " + x["txHash"])\n', ""),
    ("the changes of a CONTROL are compared without their order", "need(changes == x[\"changes\"]", "need(sorted(map(str, changes)) == sorted(map(str, x[\"changes\"]))"),
    ("the changes of a CONTROL are not compared", "need(changes == x[\"changes\"]", "need(True"),
    ("the number of a CONTROL's block is not compared", '(h["hash"], h["number"]) == (unhex(x["blockHash"]), int(x["blockNumber"]))', 'h["hash"] == unhex(x["blockHash"])'),
    ("a later CONTROL under the hash of the leg needs no other leaf", 'other = leaves.get(tx_hash) if leg["kind"] == 2 else None', "other = None"),
    ("a run may be shown for a CONTROL leg", 'need(run is None or leg["kind"] == 1, "state_events"', 'need(True, "state_events"'),
    ("a missing segment is passed over", 'S.unver("headers", "segment_missing", "no file for segment " + str(e))', "pass"),
    ("a backfill may start above the updates", 'need(a in up, "step_chain_gap", "the update path has no header %d" % a)', "pass"),
    ("the start of a backfill is not needed", "            needed.add(root)\n", ""),
    ("the next validators are not compared", "(w[4], w[5], n[6], n[7]) == start", "(w[4], n[6], n[7]) == start[:1] + start[2:]"),
    ("the nanoseconds are not compared", "(w[4], w[5], n[6], n[7]) == start", "(w[4], w[5], n[6]) == start[:3]"),
    ("a backfill of any number of items", "or not backfill or n[15] == 1", "or not backfill or n[15] >= 1"),
    ("an aggregate by backfill", ' is not None and not backfill\n', " is not None\n"),
    ("a run of afterTx may be shown although its slot is empty", "ran == word(shown), T,", "ran == word(shown) or (shown and ran == ZERO), T,"),
    ("any run explains afterTx", 'x = run_of(out["afterRun"], "the run of afterTx", kernel, T_EXECUTED, leg["afterTx"], T, chain, S)[0]',
     'x = kernel_log(out["afterRun"], "", T, kernel, T_EXECUTED, 3, chain, S)[0]'),
    ("a CONTROL explains the slot of a run", 'kernel, T_EXECUTED, tx_hash, "state_events"', 'kernel, T_CONTROL, tx_hash, "state_events"'),
    ("a later CONTROL explains the slot of a run", 'run is not None or (leg["kind"] == 2 and any(', 'run is not None or (any('),
    ("the replay slot of the other kind", "used(leg[\"kind\"], tx_hash)", "used(1, tx_hash)"),
    ("a later proof may be for another hash", '    need(log["topics"][1] == tx_hash, reason, "transaction hash")\n    nxt', "    nxt"),
    ("the next log may be of another contract", 'nxt["address"] == anchor and ', ""),
    ("the code hash of the row does not count", '        S.ok("outcome", "not executed: " + out["reason"])\n',
     '        chosen = [next((x for x in ours if x[0] == a), (a, h)) for a, h in chosen]\n'),
    ("always the first release", 'force = max(past or lst["releases"][:1], key=lambda r: int(r["validFrom"]))', 'force = lst["releases"][0]'),
    ("always the last release", 'force = max(past or lst["releases"][:1], key=lambda r: int(r["validFrom"]))', 'force = lst["releases"][-1]'),
    ("equal times are refused", "    now = dead(D", '    need(parent["timestamp"] < D["timestamp"], "canonical_choice", "equal times")\n    now = dead(D'),
    ("a run of the other kind under the same hash", "need(log[\"topics\"][:1] == [T_EXECUTED if leg[\"kind\"] == 1 else T_CONTROL] and len(log[\"topics\"]) == 3",
     "need(log[\"topics\"][0] in (T_EXECUTED, T_CONTROL) and len(log[\"topics\"]) == 3"),
    ("a new verifier goes to the end of the list", 'now[now.index(EMPTY)] = (who, unhex(y["codeHash"]))', 'now = [x for x in now if x != EMPTY] + [(who, unhex(y["codeHash"]))]\n                now += [EMPTY] * (4 - len(now))'),
    ("all additions, then all removals", 'for y in x["changes"]:', 'for y in sorted(x["changes"], key=lambda y: "remove" in y):'),
    ("the verifiers are compared without their order", 'need(ks["set"] == h.sets[-1]', 'need(sorted(ks["set"]) == sorted(h.sets[-1])'),
    ("only the first state is checked", 'for a in adds]\n        check_times(', "for a in adds[:1]]\n        check_times("),
    ("the rule of Adiri on every chain", "    if chain == ADIRI:\n        first", "    if True:\n        first"),
    ("the ends need not be known", 'S.rests_on("an end of the chain\'s epoch", x)', "pass"),
    ("missing ends are passed over", 'S.unver("epoch_ends", "epoch_edges_missing", "the ends of the chain\'s epoch %d are not shown" % D["epoch"])', "pass"),
    ("a leg time is enough without the window", 'up = lambda x: x["timestamp"] >= born and x["timestamp"] > leg["notAfter"]', 'up = lambda x: x["timestamp"] >= born'),
    ("the window is enough without the leg time", 'up = lambda x: x["timestamp"] >= born and x["timestamp"] > leg["notAfter"]', 'up = lambda x: x["timestamp"] > leg["notAfter"]'),
    ("no end before when the kernel left long ago", '(left is not None and left < D["number"]) or was_up or', "was_up or"),
    ("no end before when the parent was past the window", "or was_up or parent", "or parent"),
    ("no end before when D is older than its parent", ' or parent["timestamp"] > D["timestamp"])', ")"),
    ("an end before in epoch 0", 'ask_before = D["epoch"] > 0 and (', "ask_before = ("),
    ("no end after for a moved epoch", "ask_after = not moved or (was_up and not first)", "ask_after = not moved"),
    ("an end after although D is the first of its epoch", "(was_up and not first)", "was_up"),
    ("the parent counts although the kernel was not there", 'was_up = moved and h.blocks[0]["hash"] != D["hash"] and up(parent)', "was_up = moved and up(parent)"),
    ("the left epoch of the last block before counts below the leg time", 'left > a["number"] or a["timestamp"] < born', 'left > a["number"]'),
    ("left in the last block of the epoch before is later", 'left > a["number"] or', 'left >= a["number"] or'),
    ("time alone decides at the parent on Adiri", '    if chain == ADIRI and now == "epoch_moved" and before != "epoch_moved":\n        before = None', "    if False:\n        before = None"),
    ("the parent's epoch does not count on Adiri", 'now == "epoch_moved" and before != "epoch_moved"', 'now == "epoch_moved"'),
    ("a first block is never older than its parent", 'or (chain == ADIRI and D["epoch"] > 0), "block_time_invalid"', ', "block_time_invalid"'),
    ("epoch 0 has a first block older than its parent", '(chain == ADIRI and D["epoch"] > 0)', "chain == ADIRI"),
    ("a state on a leg that ran is allowed", 'a["kind"] != "state" or v["outcome"]["status"] == "not_executed"', "True"),
]
source = open(os.path.join(HERE, "zkev_ref.py"), encoding="utf-8").read()
for name, old, new in ALTERED:
    assert source.count(old) == 1, (name, source.count(old))
    m = types.ModuleType("zkev_ref_cut")
    m.__file__ = os.path.join(HERE, "zkev_ref.py")
    exec(compile(source.replace(old, new), "zkev_ref_cut.py", "exec"), m.__dict__)
    m._cache = ref._cache
    changed = []
    for v in sorted(vectors, key=lambda v: "base" in v):  # the short ones first. Three that change are enough
        r = run(v, m)
        if r != base[v["name"]] and r[0] != "no answer":
            changed.append((v["name"], r))
        if len(changed) == 3:
            break
    state = "killed" if changed else "unkilled"
    count[state] += 1
    print("%-9s altered: %s | %d vectors or more | %s" % (state, name, len(changed), changed[0] if changed else ""), flush=True)

# bn254.py: every `if` that ends in a refusal, an error or False, and every `not` check of a point, made never true. Judged on the pairs.
import bn254  # noqa: E402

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
