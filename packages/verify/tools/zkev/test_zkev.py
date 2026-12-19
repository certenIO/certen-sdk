#!/usr/bin/env python3
"""Tests of the Python tools, offline: python -m unittest test_zkev   (in this folder; about two minutes)

The three Attack classes are the ways in which this whole result could be wrong although every vector agrees:
  1  the rules fit only the simulated chain that the vectors come from, not real blocks
  2  parts of different true files can be put together into a false one
  3  a file can be changed in some place that no check looks at
"""
import copy, gzip, json, os, random, shutil, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from zkev_lib import *  # noqa: E402,F403
import gen_release, zkev_ref as ref  # noqa: E402

SPEC = os.path.join(HERE, "..", "..", "spec")
LIST = json.load(open(os.path.join(SPEC, "release-list.json")))
CORES = {f[:-8]: json.loads(gzip.open(os.path.join(HERE, "sources", "cores", f)).read())
         for f in sorted(os.listdir(os.path.join(HERE, "sources", "cores")))}


def block_of(c):
    return int(c["leg"]["chainId"]), keccak(unhex(c["outcome"]["block"]))


def facts(r):
    """what a reader would believe"""
    return canonical([r["actionKey"], r["outcome"], r["effects"]])


AFTER_RAN = CORES["not-executed-window-after-tx-ran-synthetic"]
RAN = {tohex(decode_index(decode_transaction(unhex(AFTER_RAN["intent"]["transaction"]))[2][0])[0]["afterTx"])}  # build_sim.py ran() executed it


def truth(c):
    """what C07's rule C2 says about a leg that did not run, worked out apart from the verifier. The chain's history up to a block is taken from
    the true file that has this block. -> {reason}, or None when the block does not decide"""
    g = decode_index(decode_transaction(unhex(c["intent"]["transaction"]))[2][0])[c["leg"]["legIndex"]]
    home = next(x for x in CORES.values() if x["outcome"]["block"] == c["outcome"]["block"] and x["leg"]["kernel"] == c["leg"]["kernel"])
    at, before = [decode_header(unhex(home["outcome"][k] or home["outcome"]["block"]))["timestamp"] for k in ("block", "parent")]
    epochs = [bytes(32)]
    for e in home["outcome"]["epochs"]:
        epochs.append(ref.inclusion(e["event"], "")[2][e["event"]["logIndex"]]["data"][32:])
    late = sum(e["event"]["header"] == home["outcome"]["block"] for e in home["outcome"]["epochs"])
    ran = {x["leg"]["txHash"] for x in CORES.values() if x["outcome"]["status"] == "executed"} | RAN

    def dead(t, n):
        if g["epoch"] in epochs[:n]:
            return "epoch_moved"
        if t <= g["notAfter"]:
            return None
        return "window_passed" if g["afterTx"] == bytes(32) or tohex(g["afterTx"]) in ran else "after_tx_unused"
    n, T = len(epochs) - 1, int(c["leg"]["time"])
    born = home["outcome"]["event"] is not None  # the kernel is created in this block
    return dead(at, n) if at >= T and (before < T or born or not dead(before, n - late)) else None


class Release(unittest.TestCase):
    def run_with(self, edit):
        with tempfile.TemporaryDirectory() as d:
            for f in os.listdir(os.path.join(SPEC, "records")):
                shutil.copy(os.path.join(SPEC, "records", f), d)
            plan = json.load(open(os.path.join(d, "plan.json")))

            def change(name, f, resign=True):
                p = os.path.join(d, name)
                v = json.load(open(p))
                f(v)
                open(p, "w", newline="\n").write(json.dumps(v, indent=1) + "\n")
                if resign and name != "SOURCES.json":
                    s = json.load(open(os.path.join(d, "SOURCES.json")))
                    s[name]["sha256"] = tohex(sha256(open(p, "rb").read()))
                    open(os.path.join(d, "SOURCES.json"), "w").write(json.dumps(s))
            edit(change, plan)
            return gen_release.generate(d, plan)

    def refused(self, edit, text):
        with self.assertRaises(SystemExit) as e:
            self.run_with(edit)
        self.assertIn(text, str(e.exception))

    def test_the_records_give_the_list(self):
        self.assertEqual(canonical(self.run_with(lambda change, plan: None)), canonical(LIST))

    def test_a_changed_record_is_refused(self):
        self.refused(lambda change, plan: change("testnet-v4.json", lambda v: v.update(requiredFlags=0), resign=False), "is not the file")

    def test_the_wrong_partition_is_refused(self):
        self.refused(lambda change, plan: plan[0]["deployments"][0].update(partition="DevNet.BVN2"), "does not follow")

    def test_other_step_programs_are_refused(self):
        self.refused(lambda change, plan: change("testnet-v4.json", lambda v: v["programIds"].update(stepA="0x" + "11" * 32)), "step programs")

    def test_an_address_without_a_code_hash_is_refused(self):
        self.refused(lambda change, plan: change("testnet-v4.json", lambda v: v["addresses"].update(KernelAdapter="0x" + "11" * 20)), "no code hash")

    def test_one_provider_is_not_enough(self):
        def one(v):
            for c in v["chains"].values():
                for x in c.values():
                    x["providers"] = x["providers"][:1]
        self.refused(lambda change, plan: change("code-hashes.json", one), "two providers")

    def test_order_and_repeats(self):
        self.refused(lambda change, plan: plan.reverse(), "ascend")
        self.refused(lambda change, plan: plan[1].update(id=plan[0]["id"]), "twice")

    def test_a_kernel_build_with_other_code_is_refused(self):
        self.refused(lambda change, plan: change("kernel-build.json", lambda v: v.update(creationCode=v["creationCode"] + "00")), "creation hash")

    def test_the_plan_cannot_move_a_checkpoint(self):
        def edit(change, plan):
            plan[0]["deployments"][0]["checkpoint"] = {"height": "19210664"}
        self.assertEqual(canonical(self.run_with(edit)), canonical(LIST))


class DirectCalls(unittest.TestCase):
    """which calls of the light client are direct (6.2, C07 review B5)"""
    ROW = {"aggProgramA": "0x01"}

    def call(self, selector, size, tail=b""):
        lc = b"\x22" * 20
        data = selector + abi_tuple([abi_bytes(bytes([7]) * n) for n in (size, 356, 260)]) + tail
        return {"type": 2, "to": lc, "input": data}, lc

    def test_a_step_and_an_aggregate(self):
        for selector, size, row, direct in ((SEL_UPDATE, 512, self.ROW, True), (SEL_BACKFILL, 512, self.ROW, True), (SEL_UPDATE, 480, self.ROW, True),
                                            (SEL_BACKFILL, 480, self.ROW, False), (SEL_UPDATE, 480, {"aggProgramA": None}, False),
                                            (SEL_UPDATE, 544, self.ROW, False), (SEL_PROVE, 512, self.ROW, False)):
            args = step_args(*self.call(selector, size), row)
            self.assertEqual(args is not None, direct, (selector.hex(), size, row))
            if direct:
                self.assertEqual([len(x) for x in args], [size, 356, 260])

    def test_one_more_byte_is_not_direct(self):
        self.assertIsNone(step_args(*self.call(SEL_UPDATE, 480, b"\0"), self.ROW))


class Attack1RealBlocks(unittest.TestCase):
    """real headers, transactions, receipts and state of the four chains"""
    @classmethod
    def setUpClass(cls):
        cls.LIVE = json.loads(gzip.open(os.path.join(HERE, "sources", "live.json.gz")).read())["chains"]

    def test_events(self):
        self.assertEqual(sorted(self.LIVE), ["11155111", "2017", "421614", "84532"])
        for c, x in self.LIVE.items():
            h, t, logs = ref.inclusion(x["event"], c)
            log = logs[x["event"]["logIndex"]]
            self.assertEqual(tohex(h["hash"]), x["blockHash"])
            self.assertEqual((tohex(log["address"]), log["topics"][0], tohex(log["topics"][1])), (x["anchor"], ref.T_PROVEN, x["txHash"]))
            self.assertEqual(logs[x["event"]["logIndex"] + 1]["topics"], [ref.T_LEDGER, unhex(x["txHash"])])
            self.assertIn(t["chainId"], (None, int(c)))
            self.assertIsNotNone(ref.direct_args(t, unhex(x["anchor"]), (SEL_PROVE,), 608))

    def test_real_proofs_of_the_intents(self):
        rows = {r["chainId"]: r for r in LIST["releases"][0]["deployments"]}
        for c, x in self.LIVE.items():
            _, t, _ = ref.inclusion(x["event"], c)
            pv, a, b = ref.direct_args(t, unhex(x["anchor"]), (SEL_PROVE,), 608)
            ref.both_stacks(unhex(rows[c]["intentProgramA"]), unhex(rows[c]["intentProgramB"]), pv, a, b, c)

    def test_state(self):
        rows = {r["chainId"]: r for r in LIST["releases"][0]["deployments"]}
        for c, x in self.LIVE.items():
            h = ref.read_header(x["state"]["header"], c)
            self.assertEqual(tohex(h["hash"]), x["state"]["blockHash"])
            nodes = Nodes(x["state"]["nodes"], c)
            st = State(h["state"], nodes)
            a = st.account(unhex(x["anchor"]))
            self.assertEqual(tohex(a["code"]), rows[c]["anchorCodeHash"])
            for k, v in x["state"]["slots"].items():
                self.assertEqual(tohex(st.slot(a, int(k, 16))), v)
            self.assertTrue(nodes.all_used())
            got = ref.read_record(State(h["state"], Nodes(x["state"]["nodes"], c)), rows[c], unhex(x["txHash"]), True)
            self.assertTrue(got["exists"])
            self.assertFalse(ref.read_record(State(h["state"], Nodes(x["state"]["nodes"], c)), rows[c], b"\x11" * 32, True)["exists"])


class Attack2Mixtures(unittest.TestCase):
    def test_no_mixture_of_two_true_files_says_anything_false(self):
        """every part of every file in the place of the same part of every other file"""
        for n, c in CORES.items():
            if c["outcome"]["status"] == "not_executed":
                self.assertEqual(truth(c), c["outcome"]["reason"], n)
        true = {}
        for n, c in CORES.items():
            r = ref.verify(canonical(c), LIST, block_of(c))
            self.assertEqual(r["verdict"], "verified", n)
            true.setdefault(canonical(r["actionKey"]) + keccak(unhex(c["outcome"]["block"])), set()).add(facts(r))
        paths = [[k] for k in ("leg", "intent", "kernel", "authorization", "outcome", "state")]
        paths += [["authorization", k] for k in CORES["executed-cfdc0555"]["authorization"]] + [["outcome", k] for k in CORES["executed-cfdc0555"]["outcome"]]
        pairs = [[["leg"], ["intent"]], [["outcome"], ["state"]], [["authorization"], ["state"]], [["authorization"], ["outcome"], ["state"]]]
        tried, passed, new, other, known = 0, 0, [], 0, {canonical(x) for x in CORES.values()}
        for a in CORES.values():
            for b in CORES.values():
                if a is b:
                    continue
                for group in [[p] for p in paths] + pairs:
                    c = copy.deepcopy(a)
                    for p in group:
                        x, y = c, b
                        for k in p[:-1]:
                            x, y = x[k], y[k]
                        x[p[-1]] = copy.deepcopy(y[p[-1]])
                    r = ref.verify(canonical(c), LIST, block_of(c))
                    tried += 1
                    if r["verdict"] == "verified":
                        passed += 1
                        key = canonical(r["actionKey"]) + keccak(unhex(c["outcome"]["block"]))
                        names = tuple(next(k for k in CORES if CORES[k] is x) for x in (a, b))
                        if facts(r) not in true.get(key, ()):
                            # a leg of one file judged at the block of another: true when the rule of C07 gives the same answer
                            self.assertEqual(r["outcome"]["status"], "not_executed", (group, names))
                            self.assertEqual(truth(c), r["outcome"]["reason"], ("a mixture says something false", group, names))
                            new.append(names)
                        if canonical(c) not in known:
                            other += 1
        print("mixtures: %d; %d verified, all true (%d of them in no file of ours); %d are other files for the same facts"
              % (tried, passed, len(new), other))
        self.assertGreater(tried, 8000)


class Attack3EveryPlace(unittest.TestCase):
    def test_a_change_anywhere_is_noticed(self):
        """one changed character at random places of every file, and at least one in every field"""
        rng = random.Random(20261219)
        tried = loose = timed = 0
        for n, c in CORES.items():
            t, raw = block_of(c), canonical(c).decode()
            c_trust = ref.verify(raw.encode(), LIST, t)["trust"]
            places = []

            def strings(v, path):
                if isinstance(v, dict):
                    for k in v:
                        strings(v[k], path + [k])
                elif isinstance(v, list):
                    for i, x in enumerate(v):
                        strings(x, path + [i])
                else:
                    places.append(path)
            strings(c, [])
            for p in places + [rng.choice(places) for _ in range(40)]:
                d = copy.deepcopy(c)
                at = d
                for k in p[:-1]:
                    at = at[k]
                v = at[p[-1]]
                if isinstance(v, str) and len(v) > 2:
                    i = rng.randrange(2, len(v))
                    at[p[-1]] = v[:i] + rng.choice([x for x in "0123456789abcdef" if x != v[i]]) + v[i + 1:]
                elif isinstance(v, bool):
                    at[p[-1]] = not v
                elif isinstance(v, int):
                    at[p[-1]] = v + 1
                elif v is None:
                    at[p[-1]] = "0x00"
                else:
                    at[p[-1]] = v + "1"
                self.assertNotEqual(canonical(d).decode(), raw)
                r = ref.verify(canonical(d), LIST, t)
                tried += 1
                if p[-1] == "header" and v != c["outcome"]["block"]:
                    # an open place, stated in ZKEV1.md 6.5, 7.4 and 11: this older block is not shown to be on the chain. The facts stay the same
                    if r["verdict"] == "verified":
                        self.assertEqual(facts(r), facts(ref.verify(raw.encode(), LIST, t)))
                        loose += 1
                    continue
                if p == ["leg", "time"] and "leg_time_unproven" in c_trust:
                    # stated in 7.4 and 11: nothing proves this time, and it is no part of the facts
                    if r["verdict"] == "verified":
                        self.assertEqual(facts(r), facts(ref.verify(raw.encode(), LIST, t)))
                        timed += 1
                    continue
                self.assertNotEqual(r["verdict"], "verified", (n, p))
        print("changes: %d, of which with the same facts: %d in the header of an older block, %d in a time that is not proven" % (tried, loose, timed))
        self.assertGreater(loose, 0)


if __name__ == "__main__":
    unittest.main()
