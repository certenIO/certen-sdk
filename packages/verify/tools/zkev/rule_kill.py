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
# payments that statement version 5 proves (test/helpers/zkev-v5-cases.ts), as test_zkev.py reads them
five = json.load(open(os.path.join(fix, "..", "zk-v5", "files.json")))


def full(v):
    if isinstance(v, str):
        return five["texts"][int(v[1:])] if v[:1] == "@" else v
    return [full(x) for x in v] if isinstance(v, list) else {k: full(x) for k, x in v.items()} if isinstance(v, dict) else v


for x in five["files"]:
    want = (x["want"] + " ").split(" ")
    vectors.append({"name": "v5 " + x["name"], "v5": lib.canonical(full(x["file"])), "list": full(five["lists"][x["list"]]), "good": x["good"],
                    "trusted": [(int(x["chainId"]), lib.unhex(h)) for h in x["trusted"]], "expect": {"verdict": want[0], "reason": want[1] or None}})
row = next(r for r in lists["release"]["releases"][0]["deployments"] if r["chainId"] == "84532")


def run(v, of=ref, whole=False):
    """whole: with the rest of the answer, as the vector has it"""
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
    if "v5" in v:
        return run_5(v, of)
    raw = gen.vector_bytes(v, bases)
    try:
        r = of.verify(raw, lists[v["releaseList"]], [(int(t["chainId"]), lib.unhex(t["hash"])) for t in v["trustedBlocks"]], v["require"],
                      finality=gen.stand_in(v["finality"]))
        return (r["verdict"], r["reason"]) + ((gen.answer(r),) if whole else ())
    except Exception as e:  # without a rule, a later line may fail: no answer is another answer
        return "no answer", type(e).__name__


def run_5(v, of):
    real = of.both_stacks

    def stand_in(a, b, pv, proof_a, proof_b, where):  # nobody can prove an intent of version 5 here
        if where != "intent":
            return real(a, b, pv, proof_a, proof_b, where)
        if not (v["good"] and (a, b, len(proof_a), len(proof_b)) == (b"\xa5" * 32, b"\xb5" * 32, 356, 260)):
            raise lib.Refused("proof_invalid", "")
    of.both_stacks = stand_in
    try:
        r = of.verify(v["v5"], v["list"], v["trusted"])
        return r["verdict"], r["reason"]
    except Exception as e:
        return "no answer", type(e).__name__
    finally:
        of.both_stacks = real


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
    assert "answer" not in v or run(v, whole=True)[2] == v["answer"], v["name"]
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
    ("the block of the first proof need not be known", 'S.rests_on("the proof" if new else "the first proof", h)', "pass"),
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
    ("the replay slot of the other kind", "keccak(word(leg[\"kind\"]) + tx_hash)", "keccak(word(1) + tx_hash)"),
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
    ("the verifiers are compared without their order", 'zip(ks["set"], h.sets[-1], strict=True)', 'zip(sorted(ks["set"], key=str), sorted(h.sets[-1], key=str), strict=True)'),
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

# The mistakes that review 1 of zkev/1 tried, all 66 of them, and those that its findings name. (name, file, old text, new text)
REVIEWED = [
    ('adiri: before asked when parent is as old as D', 'zkev_ref.py', 'or was_up or parent["timestamp"] > D["timestamp"])',
     'or was_up or parent["timestamp"] >= D["timestamp"])'),
    ('adiri: parent never judged for a moved epoch', 'zkev_ref.py', 'and now == "epoch_moved" and before != "epoch_moved"',
     'and now == "epoch_moved"'),
    ('is_by by number only', 'zkev_ref.py', 'return h["number"] < D["number"] or h["hash"] == D["hash"]',
     'return h["number"] <= D["number"]'),
    ('is_later by number only', 'zkev_ref.py', 'return D["number"] < h["number"] < W["number"] or (h["hash"] == W["hash"] and W["hash"] != D["hash"])',
     'return D["number"] < h["number"] <= W["number"]'),
    ('W: number only', 'zkev_ref.py', 'need(W["number"] > D["number"] or W["hash"] == D["hash"], "state',
     'need(W["number"] >= D["number"], "state'),
    ('blocks listed once per number', 'zkev_ref.py', 'if all(h["hash"] != x["hash"] for _, x in self.blocks)',
     'if all(h["number"] != x["number"] for _, x in self.blocks)'),
    ('later CONTROLs not authenticated', 'zkev_ref.py', '        S.rests_on("a CONTROL", head)',
     '        after is None and S.rests_on("a CONTROL", head)'),
    ('records block not authenticated', 'zkev_ref.py', '        S.rests_on("the block of a records file", W)\n',
     ''),
    ('later first proofs not authenticated', 'zkev_ref.py', '    S.rests_on("the proof" if new else "the first proof", h)',
     '    reason == "state_events" or S.rests_on("the proof" if new else "the first proof", h)'),
    ('the first proof of the core not authenticated', 'zkev_ref.py', '    S.rests_on("the proof" if new else "the first proof", h)',
     '    reason != "state_events" or S.rests_on("the proof" if new else "the first proof", h)'),
    ('legRun/afterRun block not authenticated', 'zkev_ref.py', '    if S:\n        S.rests_on(where, h)',
     '    if S and "run" not in where:\n        S.rests_on(where, h)'),
    ('epoch ends: only before[0] and after[0]', 'zkev_ref.py', 'for x in (ends["before"] + ends["after"]) if ends else ():',
     'for x in (ends["before"][:1] + ends["after"][:1]) if ends else ():'),
    ('legacy chain id unread', 'zkev_lib.py', 'chainId=(v - 35) // 2 if v >= 35 else None',
     'chainId=None'),
    ('type 4 is unknown', 'zkev_lib.py', 'elif t in (1, 2, 4):',
     'elif t in (1, 2):'),
    ('type 1 is unknown', 'zkev_lib.py', 'elif t in (1, 2, 4):',
     'elif t in (2, 4):'),
    ('receipt status: anything but empty', 'zkev_lib.py', 'return t, r[0] == b"\\x01", logs',
     'return t, r[0] != b"", logs'),
    ('window end exclusive', 'zkev_ref.py', '<= D["timestamp"] <= leg["notAfter"], "window_rule"',
     '<= D["timestamp"] < leg["notAfter"], "window_rule"'),
    ('window start exclusive', 'zkev_ref.py', 'need(leg["notBefore"] <= D["timestamp"]',
     'need(leg["notBefore"] < D["timestamp"]'),
    ('dead at notAfter itself', 'zkev_ref.py', 'if time <= leg["notAfter"]:',
     'if time < leg["notAfter"]:'),
    ('time rule exclusive', 'zkev_ref.py', 'leg["notAfter"] <= base[2] + WEEK',
     'leg["notAfter"] < base[2] + WEEK'),
    ('floor exclusive', 'zkev_ref.py', 'need(D["timestamp"] >= int(ref["time"])',
     'need(D["timestamp"] > int(ref["time"])'),
    ('parent at T does not count', 'zkev_ref.py', 'need(parent["timestamp"] < born or',
     'need(parent["timestamp"] <= born or'),
    ('index: 15 legs at most', 'zkev_lib.py', 'not 1 <= n <= 16',
     'not 1 <= n <= 15'),
    ('index: window of a week refused', 'zkev_lib.py', 'v[6] - v[5] > WEEK',
     'v[6] - v[5] >= WEEK'),
    ('index: window of one second refused', 'zkev_lib.py', 'or v[5] > v[6] or',
     'or v[5] >= v[6] or'),
    ('index: same kernel on two chains refused', 'zkev_lib.py', 'if (v[0], v[1]) in seen',
     'if v[1] in {x for _, x in seen}'),
    ('uvarint: long forms pass', 'zkev_lib.py', 'if (i and c == 0) or n > U64:',
     'if n > U64:'),
    ('header field 7 once only', 'zkev_lib.py', 'or (f == last and f != 7)',
     'or f == last'),
    ('header field 8 refused', 'zkev_lib.py', 'if not 1 <= f <= 8 or',
     'if not 1 <= f <= 7 or'),
    ('WriteToState refused', 'zkev_lib.py', 'if rest not in (b"", b"\\x04\\x01"):',
     'if rest != b"":'),
    ('merkle of an odd count', 'zkev_lib.py', 'r = h if r is None else sha256(h + r)',
     'r = h if r is None else sha256(r + h)'),
    ('slot value with leading zero', 'zkev_lib.py', 'or not 0 < len(x) <= 32 or x[0] == 0:',
     'or not 0 < len(x) <= 32:'),
    ('trie: odd extension path', 'zkev_lib.py', 'path = ([p[0] & 15] if p[0] >> 4 & 1 else [])',
     'path = ([p[0] & 15] if p[0] >> 4 & 1 and p[0] >> 4 & 2 else [])'),
    ('trie: absent by another leaf is an error', 'zkev_lib.py', '                    if path != nib:\n                        return None',
     '                    if path != nib:\n                        raise ValueError("leaf")'),
    ('trie: absent by another extension is an error', 'zkev_lib.py', '                if nib[:len(path)] != path:\n                    return None',
     '                if nib[:len(path)] != path:\n                    raise ValueError("ext")'),
    ('record flags: bit 2 may differ', 'zkev_ref.py', '& ~17 == 0, "anchor_record"',
     '& ~21 == 0, "anchor_record"'),
    ('record flags: fewer pass', 'zkev_ref.py', 'need(rec["flags"] & n[12] == n[12] and (',
     'need(('),
    ('hop of a backfill by the backfill rule', 'zkev_ref.py', 'check_step(p, row, at[1], False, S)',
     'check_step(p, row, at[1], backfill, S)'),
    ('step time: seconds only', 'zkev_ref.py', '(n[11], n[12]) > (n[6], n[7])',
     'n[11] > n[6]'),
    ('step time: equal passes', 'zkev_ref.py', '(n[11], n[12]) > (n[6], n[7])',
     '(n[11], n[12]) >= (n[6], n[7])'),
    ('wrapped step time: equal passes', 'zkev_ref.py', 'need(end[2:] > start[2:]',
     'need(end[2:] >= start[2:]'),
    ('wrapped: record compared by hash only', 'zkev_ref.py', 'need(header == end, "step_record"',
     'need(header and header[0] == end[0], "step_record"'),
    ('hop end compared by hash only', 'zkev_ref.py', 'need(at == (int(s["to"]), end), "step_hop"',
     'need(at[1][0] == end[0], "step_hop"'),
    ('only the first records file that shows it', 'zkev_ref.py', '    for code, header in shown:',
     '    for code, header in shown[:1]:'),
    ('anchored: hash only', 'zkev_ref.py', 'zip(lc[x], known[x], strict=True)', 'zip(lc[x][:1], known[x][:1], strict=True)'),
    ('other verifiers judged at D', 'zkev_ref.py', 'all_ours([x for x in v["kernel"]["set"] if None not in x], ours)',
     'all_ours(history.sets[-1], ours)'),
    ('ours by address only', 'zkev_ref.py', 'if is_ours(r) in chosen], S)',
     'if is_ours(r)[0] in {a for a, _ in chosen}], S)'),
    ('release in force exclusive', 'zkev_ref.py', 'int(r["validFrom"]) <= D["timestamp"]]',
     'int(r["validFrom"]) < D["timestamp"]]'),
    ('url of 256', 'zkev_lib.py', 'if not 9 <= len(u) <= 255',
     'if not 9 <= len(u) <= 256'),
    ('url: a segment of three dots', 'zkev_lib.py', 'x.strip(".")',
     'x not in (".", "..")'),
    ('adiri epoch from all 8 nonce bytes', 'zkev_lib.py', 'int.from_bytes(f[14][:4], "big")',
     'int.from_bytes(f[14], "big") >> 32 | 0 if f[14][4:] == bytes(4) else int.from_bytes(f[14], "big")'),
    ('answer level is the best, not the weakest', 'zkev_ref.py', 'min(b["level"] for b in blocks)',
     'max(b["level"] for b in blocks)'),
    ('one final block makes all final', 'zkev_ref.py', '"basis": by, "level": final.get(h["hash"], 1)',
     '"basis": "finality" if final else by, "level": max(final.values(), default=1)'),
    ('finality asked without the block hash', 'zkev_ref.py', 'h["number"], h["hash"], a["level"])',
     'h["number"], None, a["level"])'),
    ('finality answer ignored', 'zkev_ref.py', 'need(bad is None, "finality_invalid", str(bad))',
     'need(bad is None or finality, "finality_invalid", str(bad))'),
    ('basis caller not weakest', 'zkev_ref.py', '"none" if "none" in bases else "caller" if "caller" in bases else "finality"',
     '"none" if "none" in bases else "finality" if "finality" in bases else "caller"'),
    ('require finality:2 always met by caller', 'zkev_ref.py', 'elif level < int(r[-1]):',
     'elif level < int(r[-1]) and basis != "caller":'),
    ('kernel_call always direct', 'zkev_ref.py', '"direct" if is_kernel_call(t, kernel, leg["kind"]) else "wrapped"',
     '"direct"'),
    ('segment steps: end at step_chain_gap only for direct', 'zkev_ref.py', 'need(b > a, "step_statement", "height")',
     'need(b != a, "step_statement", "height")'),
    ('changes since the creation not cut', 'zkev_ref.py', 'in (T_CONTROL, T_CREATED)]',
     'in (T_CONTROL,)]'),
    ('used slot always of kind 1', 'zkev_ref.py', '"used": slot(keccak(keccak(word(leg["kind"]) + tx_hash)',
     '"used": slot(keccak(keccak(word(1) + tx_hash)'),
    ('epoch never: set of W', 'zkev_ref.py', 'in history.epochs else -1]',
     'in history.epochs else -1] if leg["epoch"] in history.epochs or not views else views[-1]["history"].sets[-1]'),
    ('only the first state checked for the epoch ends', 'zkev_ref.py', '        for v in views:\n            check_ends(',
     '        for v in views[:1]:\n            check_ends('),
    ('only the last state checked for the records', 'zkev_ref.py', '    for v in views:\n        check_records(',
     '    for v in views[-1:]:\n        check_records('),
    ('proof order in one block: transaction index only', 'zkev_ref.py', '(auth["event"]["index"], auth["event"]["logIndex"]) < (run["index"], run["logIndex"])',
     'auth["event"]["index"] <= run["index"]'),
    ('proof order in one block: log index only', 'zkev_ref.py', '(auth["event"]["index"], auth["event"]["logIndex"]) < (run["index"], run["logIndex"])',
     'auth["event"]["logIndex"] < run["logIndex"]'),
    ('evidence that cannot be judged is refused', 'zkev_ref.py', '            if bad == CANNOT:  # that says nothing about the file\n                unjudged.add(h["hash"])\n                continue\n',
     ''),
    ('evidence that cannot be judged is passed over without a word', 'zkev_ref.py', '                unjudged.add(h["hash"])\n',
     ''),
    ('evidence that cannot be judged counts', 'zkev_ref.py', '                unjudged.add(h["hash"])\n                continue\n',
     '                bad = None\n'),
    ('the last of two proofs of one block counts', 'zkev_ref.py', 'max(a["level"], final.get(h["hash"], 1))',
     'min(a["level"], final.get(h["hash"], 9))'),
    ('the first sentence does not say what is not shown', 'zkev_ref.py', '    if o["authorization"] == "proven_on_chain":\n        return',
     '    if True:\n        return'),
    ('every verified intent counts as proven', 'zkev_ref.py', 'if not proven(S, basis) or',
     'if S.outcome is None or'),
    ('the age of the list is not looked at', 'zkev_ref.py', 'if D["timestamp"] > int(lst["readAt"]):',
     'if False:'),
    ('segments of a leg without steps are passed over', 'zkev_ref.py', 'not files["hop"] and not S.given',
     'not files["hop"]'),
    ('the sizes are looked at after the release', 'zkev_ref.py', '        sized(v)\n        core_raw',
     '        core_raw'),
    ('the proof systems are not named', 'zkev_ref.py', '        S.trust.append("proof_systems")\n',
     '        pass\n'),
    # the readings of draft 9
    ('salt 0 for every kernel', 'zkev_ref.py', 'unhex(kern["salt"])',
     'bytes(32)'),
    ('the salt is not compared', 'zkev_ref.py', 'need(address == kernel, "kernel_address"',
     'need(address == kernel or kern["salt"] == "0x" + "00" * 32, "kernel_address"'),
    ('the kernel state is read as one', 'zkev_ref.py', '    ks = v["kernel"] = in_places(ks)\n',
     '    ks = v["kernel"] = in_places(ks if None not in ks.values() else dict.fromkeys(ks))\n'),
    ('the record is read as one', 'zkev_ref.py', '    n = [None if x is None else int.from_bytes(x, "big") for x in pv]\n    need(rec["exists"] is not False',
     '    n = [None if x is None else int.from_bytes(x, "big") for x in pv]\n    if None in rec.values():\n        rec = dict(dict.fromkeys(rec), account=None, commitment=None, accountId=None)\n    need(rec["exists"] is not False'),
    ('a record needs all its slots to be absent', 'zkev_ref.py', 'r = {"exists": s3[7] == 1,',
     'r = {"exists": None if full and s3[7] != 1 and any(get(lambda i=i: st.slot(at(), plus(base, i))) is None for i in range(3)) else s3[7] == 1,'),
    ('a header is read as one', 'zkev_ref.py', 'need(not known or all(a in (None, b)',
     'need(not known or None in lc[x] or all(a in (None, b)'),
    ('a proof that no record asks for is judged although a node is missing', 'zkev_ref.py', 'need(not v["whole"] or not left', 'need(not left'),
    ('a records file that lacks a node is passed over', 'zkev_ref.py', '    for r in S.records:\n        need(r.covers',
     '    for r in () if any(x == "step_record_missing" for x, _ in S.unverifiable) else S.records:\n        need(r.covers'),
    ('a run of afterTx is taken for a moved epoch', 'zkev_ref.py', 'need(asks or run is None, "state_events", "no use for `afterRun`")',
     'need(asks or run is None or out["reason"] == "epoch_moved" and leg["afterTx"] != ZERO, "state_events", "no use for `afterRun`")'),
    ('a made-up block still counts as proven', 'zkev_ref.py', 'None if S.outcome is None or basis == "none" else',
     'None if S.outcome is None else'),
    ('require proven looks at the file only', 'zkev_ref.py', 'if not proven(S, basis) or',
     'if S.outcome is None or S.outcome["authorization"] != "proven_on_chain" or'),
]
source = {n: open(os.path.join(HERE, n), encoding="utf-8").read() for n in ("zkev_ref.py", "zkev_lib.py")}


def module(name, text):
    m = types.ModuleType(name + "_cut")
    m.__file__ = os.path.join(HERE, name + ".py")
    exec(compile(text, name + "_cut.py", "exec"), m.__dict__)
    return m


for name, file, old, new in [(n, "zkev_ref.py", a, b) for n, a, b in ALTERED] + REVIEWED:
    assert source[file].count(old) == 1, (name, source[file].count(old))
    text = dict(source, **{file: source[file].replace(old, new)})
    sys.modules["zkev_lib"] = module("zkev_lib", text["zkev_lib.py"]) if file == "zkev_lib.py" else lib
    m = module("zkev_ref", text["zkev_ref.py"])
    sys.modules["zkev_lib"] = lib
    m._cache = ref._cache
    changed = []
    for v in sorted(vectors, key=lambda v: "base" in v):  # the short ones first. Three that change are enough
        r = run(v, m, True)
        if r != base[v["name"]] + ((v["answer"],) if "answer" in v else ()) and r[0] != "no answer":
            changed.append((v["name"], r[:2]))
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
