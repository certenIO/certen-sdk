#!/usr/bin/env python3
"""Tests of the Python tools, offline: python -m unittest test_zkev   (in this folder; about two minutes)

The three Attack classes are the ways in which this whole result could be wrong although every vector agrees:
  1  the rules fit only the simulated chain that the vectors come from, not real blocks
  2  parts of different true files can be put together into a false one
  3  a file can be changed in some place that no check looks at
"""
import copy, gzip, json, os, random, shutil, subprocess, sys, tempfile, time, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from zkev_lib import *  # noqa: E402,F403
import build_sim as sim, gen_release, release_list as plist, zkev_ref as ref  # noqa: E402

SPEC = os.path.join(HERE, "..", "..", "spec")
LIST = json.load(open(os.path.join(SPEC, "release-list.json")))
TWO = sim.two_releases(LIST)  # for tests only: real recordings that are older than the published release name an older one
FILES = {f[:-8]: json.loads(gzip.open(os.path.join(HERE, "sources", "cores", f)).read())
         for f in sorted(os.listdir(os.path.join(HERE, "sources", "cores"))) if f[:-8] not in sim.REFUSED}
CORES = {n: sim.view(x) for n, x in FILES.items()}
WORLDS = json.loads(gzip.open(os.path.join(HERE, "sources", "worlds.json.gz")).read())
# the block of the state has another hash in the file than in the simulator, which keeps leaves for empty slots: see build_sim.dump
SHOWN = {w["shown"]: (len(w["hashes"]) - 1, w["hashes"][-1]) for w in WORLDS.values() if w["shown"]}
ROWS = [r for r in LIST["releases"][0]["deployments"] if r["chainId"] == "84532"]
SIMULATED = {n: c for n, c in CORES.items() if n in WORLDS}  # the others are from real blocks: live_core.py


def asked(x):
    return sim.asked(canonical(x), TWO)


def numbered(raw):
    return [(int(b["number"]), unhex(b["hash"])) for b in ref.verify(raw, TWO)["blocks"]]


def on_chain(blocks, world):
    """what an honest caller who reads this chain says about the blocks he is asked for"""
    out = []
    for n, h in blocks:
        real = world["hashes"][n] if n < len(world["hashes"]) else None
        if real is not None:
            out.append((84532, h if SHOWN.get(tohex(h), (n, tohex(h))) == (n, real) else unhex(real)))
    return out


def facts(r):
    """what a reader would believe"""
    return canonical([r["actionKey"], r["outcome"], r["effects"]])


def truth(c, world):
    """what C07's rules C2 and C5 say about this leg at this block, worked out from the events of the chain and apart from the verifier.
    -> (status, reason, authorization), or None when the block is not the one that decides"""
    g = decode_index(decode_transaction(unhex(c["intent"]["transaction"]))[2][0])[c["leg"]["legIndex"]]
    head = decode_header(unhex(c["outcome"]["block"]))
    D, t, K, tx = head["number"], head["timestamp"], c["leg"]["kernel"], c["leg"]["txHash"]
    mine = [(n, x[0], x, d) for n, a, x, d in world["events"] if a == K]
    of = lambda topic, second: [n for n, t0, x, d in mine if t0 == tohex(topic) and x[1] == second]
    ours = {(r["adapter"], r["adapterCodeHash"]) for x in TWO["releases"] if x["id"] == c["release"]["id"] for r in x["deployments"] if r["chainId"] == "84532"}
    url = c["kernel"]["principalUrl" if g["kind"] == 1 else "controlUrl"]
    leaf = tohex(leaf_of(g, sha256(url[6:].encode()), unhex(tx)))
    runs = [e for e in mine if e[1] == tohex(ref.T_EXECUTED if g["kind"] == 1 else ref.T_CONTROL) and e[2][1] == tx]
    ran = [e for e in runs if e[3][:66] == leaf]
    if c["outcome"]["status"] == "executed":
        n, _, x, _ = ran[0]
        return n == D and ("executed", None, "proven_on_chain" if "0x" + x[2][26:] in {a for a, _ in ours} else "verifier_not_in_release")
    born = next(n for n, t0, x, d in mine if t0 == tohex(ref.T_CREATED))
    epochs, sets = [(0, bytes(32))], [dict(zip(c["kernel"]["launchVerifiers"], c["kernel"]["launchCodeHashes"], strict=True))]
    now = dict(sets[0])
    for n, t0, x, d in mine:
        if n > D:
            break
        if t0 == tohex(ref.T_ADDED) and n > born:
            now["0x" + x[1][26:]] = d
        elif t0 == tohex(ref.T_REMOVED):
            del now["0x" + x[1][26:]]
        elif t0 == tohex(ref.T_CONTROL):
            epochs.append((n, unhex(d)[32:]))
            sets.append(dict(now))

    def dead(time, block):
        by = [e for n, e in epochs if n <= block]
        if g["epoch"] in by[:-1]:
            return "epoch_moved"
        if time <= g["notAfter"]:
            return None
        return "window_passed" if g["afterTx"] == bytes(32) or any(n <= D for n in of(ref.T_EXECUTED, tohex(g["afterTx"]))) else "after_tx_unused"
    T, reason = int(c["leg"]["time"]), dead(t, D)
    before = decode_header(unhex(c["outcome"]["parent"]))["timestamp"]
    if born > D or t < T or reason is None or (born < D and before >= T and dead(before, D - 1)) or ran or any(e[0] <= D for e in runs):
        return None
    at = [e for _, e in epochs]
    chosen = set(sets[at.index(g["epoch"]) if g["epoch"] in at else -1].items())
    proven = any(n <= D and a == r["anchor"] and x[0] == tohex(ref.T_PROVEN) and x[1] == tx and (r["adapter"], r["adapterCodeHash"]) in chosen
                 for n, a, x, d in world["events"] for r in ROWS)
    return "not_executed", reason, "proven_on_chain" if proven else "not_proven_on_chain" if chosen <= ours else "verifier_not_in_release"


class Release(unittest.TestCase):
    def run_with(self, edit):
        with tempfile.TemporaryDirectory() as d:
            for f in os.listdir(os.path.join(SPEC, "records")):
                shutil.copy(os.path.join(SPEC, "records", f), d)
            self.folder, plan = d, json.load(open(os.path.join(d, "plan.json")))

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

    @staticmethod
    def one(plan):
        """The plan as it was with its first release alone, however many it has now: what a test adds comes second"""
        del plan[1:]
        return plan

    def refused(self, edit, text):
        with self.assertRaises(SystemExit) as e:
            self.run_with(edit)
        self.assertIn(text, str(e.exception))

    def test_the_published_list_has_two_releases_and_none_for_tests(self):
        ids = [r["id"] for r in LIST["releases"]]
        self.assertEqual((ids[0], len(ids)), ("testnet-2026-12-19", 2))
        self.assertTrue(ids[1].startswith("testnet-"))
        self.assertTrue(sim.TWO.startswith("test-only") and TWO["releases"][0]["id"].startswith("test-only"))
        self.assertEqual(TWO["releases"][1:], LIST["releases"])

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
        def two(second):
            def edit(change, plan):
                self.one(plan).append(dict(copy.deepcopy(plan[0]), **second))
            return edit
        earlier = {"id": "testnet-2026-12-09", "validFrom": "1796774400"}
        self.assertEqual([r["id"] for r in self.run_with(two(earlier))["releases"]], [LIST["releases"][0]["id"], earlier["id"]])  # the order of the account
        self.refused(two({}), "a second release on 2026-12-19")
        self.refused(two({"validFrom": str(int(LIST["releases"][0]["validFrom"]) + 3600)}), "a second release on 2026-12-19")  # another time of the day changes nothing

    def test_the_id_is_the_day_of_valid_from(self):
        def at(i, t):
            return lambda change, plan: self.one(plan).append(dict(copy.deepcopy(plan[0]), id=i, validFrom=t))
        got = self.run_with(at("testnet-2026-12-30", "1798653601"))["releases"][1]  # 18:00:01: the id is the day, validFrom has the second
        self.assertEqual((got["id"], got["validFrom"]), ("testnet-2026-12-30", "1798653601"))
        for i in ("testnet-v5", "testnet-2026-12-31", "testnet-2026-12-30-2", "testnet-2026-12-30T180001Z"):
            self.refused(at(i, "1798653601"), "its id has to be testnet-2026-12-30")

    def test_code_that_could_rewrite_its_records_is_refused(self):
        for key in ("lightClient", "anchor"):
            at = ROWS[0][key]
            self.refused(lambda change, plan: change("code-hashes.json", lambda v: v["chains"]["84532"][at].update(risky=["DELEGATECALL"])), "replace its records")

        def foreign(v):
            v["runtimeCode"] = v["runtimeCode"][:2] + "f4" + v["runtimeCode"][4:]
        self.refused(lambda change, plan: change("kernel-build.json", foreign), "replace its records")
        for code, want in (("60f400", []), ("f400", ["DELEGATECALL"]), ("7f" + "ff" * 32 + "00", []), ("61fffff5", ["CREATE2"]), ("ef0100" + "11" * 20, ["DELEGATION"])):
            for end in ("", "a164736f6c63430008140009", "a164736f6c6343000814000a"):  # no metadata; metadata; another length, so it is code
                self.assertEqual(gen_release.risky(unhex("0x" + code + end)), want, (code, end))

    def version_5(self, change, plan, edit=lambda v: None, beside=True):
        """What a launch of statement version 5 leaves: a record for each partition as prod/v5 writes it, the snapshot of its contracts, and a second release with the
        rows of the first one beside the new ones. Every address of version 5 is made up"""
        for n in "123":
            name = "testnet-v5-bvn" + n + ".json"
            old = json.load(open(os.path.join(SPEC, "records", "testnet-v4.json" if n == "1" else "testnet-v4-bvn%s.json" % n)))
            at = {"CertenAnchorZKV5": "0x" + "5A" * 19 + "0" + n, "KernelAdapterV9": "0x" + "a5" * 19 + "0" + n, "KernelAdapterV9Control": "0x" + "c5" * 19 + "0" + n}
            v = {"version": "ZKLC/testnet/v5", "name": name[:-5], "partition": "DevNet.BVN" + n, "statementVersion": 5, "stepStatementVersion": 3, "rules": [131081, 196617], "minHeaderHeight": "7",
                 "programIds": {"intentA": "0x" + "a0" * 32, "intentB": "0x" + "b0" * 32, "batchA": "0x" + "ca" * 32, "batchB": "0x" + "cb" * 32}, "addresses": {"AccumulateLightClient": old["addresses"]["AccumulateLightClient"], **at},
                 "chains": {c: {"deployTx": {k: None for k in at}} for c in old["chains"]}}
            edit(v)

            def codes(x):
                for c in old["chains"]:
                    for i, a in enumerate(at.values()):
                        x["chains"][c][a.lower()] = {"codeHash": "0x" + (n + str(i)) * 32, "providers": ["a", "b"], "risky": []}

            def marks(x):
                for c in old["chains"]:
                    for a in ("KernelAdapterV9", "KernelAdapterV9Control"):
                        x["chains"][c][at[a].lower()] = {"minHeaderHeight": "7"}
            change("SOURCES.json", lambda x: x.update({name: {}}))
            with open(os.path.join(self.folder, name), "w") as f:
                json.dump(v, f)
            change(name, lambda x: None)
            change("code-hashes.json", codes)
            change("checkpoints.json", marks)
        new = [{"record": "testnet-v5-bvn%s.json" % n, "partition": "DevNet.BVN" + n} for n in "123"]
        self.one(plan).append(dict(copy.deepcopy(plan[0]), id="testnet-2026-12-30", validFrom="1798588800", deployments=(plan[0]["deployments"] if beside else []) + new))

    def test_records_of_version_5_stand_beside_those_of_version_4(self):
        got = self.run_with(self.version_5)
        plist.check_list(got)
        self.assertEqual(canonical(got["releases"][0]), canonical(LIST["releases"][0]))
        old, new = LIST["releases"][0]["deployments"], got["releases"][1]["deployments"]
        self.assertEqual((canonical(new[:12]), len(new)), (canonical(old), 36))
        shared = ("chainId", "partition", "chainIdHash", "lightClient", "lightClientCodeHash", "verifierA", "verifierB", "verifierACodeHash", "verifierBCodeHash", "stepProgramA", "stepProgramB",
                  "aggProgramA", "aggProgramB", "checkpoint")                          # the light client is the one of version 4
        for i, r in enumerate(old):
            n, both = r["partition"][-1], {k: r[k] for k in shared}
            both.update(anchor="0x" + "5a" * 19 + "0" + n, anchorCodeHash="0x" + (n + "0") * 32, intentProgramA="0x" + "a0" * 32, intentProgramB="0x" + "b0" * 32, batchProgramA="0x" + "ca" * 32, batchProgramB="0x" + "cb" * 32, statementVersion=5, minHeaderHeight="7",
                        rules=[{"version": 9, "level": 2}, {"version": 9, "level": 3}])
            self.assertEqual(new[12 + 2 * i:14 + 2 * i], [dict(both, role="payments", adapter="0x" + "a5" * 19 + "0" + n, adapterCodeHash="0x" + (n + "1") * 32),
                                                          dict(both, role="control", adapter="0x" + "c5" * 19 + "0" + n, adapterCodeHash="0x" + (n + "2") * 32)])

    def test_a_release_of_version_5_alone_takes_the_verifiers_from_the_record_of_version_4(self):
        got = self.run_with(lambda change, plan: self.version_5(change, plan, beside=False))
        plist.check_list(got)
        self.assertEqual({r["statementVersion"] for r in got["releases"][1]["deployments"]}, {5})

    def test_a_record_of_version_5_that_is_wrong_is_refused(self):
        at = lambda **x: lambda v: v["addresses"].update(x)
        for edit, text in ((lambda v: v.update(statementVersion=6), "statement versions"), (lambda v: v.update(stepStatementVersion=2), "statement versions"), (lambda v: v.update(partition="DevNet.BVN9"), "partition"),
                           (lambda v: v.pop("partition"), "partition"), (lambda v: v.update(minHeaderHeight="8"), "minHeaderHeight"), (lambda v: v.pop("minHeaderHeight"), "minHeaderHeight"),
                           (lambda v: v.update(requiredFlags=17), "fields of version 4"), (lambda v: v.update(allowedExecutorVersions=[9]), "fields of version 4"),
                           (lambda v: v.update(rules=[]), "rules"), (lambda v: v.update(rules=[196617, 131081]), "rules"), (lambda v: v.update(rules=[65545]), "rules"), (lambda v: v.update(rules=[9 + 65535 * 65536]), "rules"),
                           (lambda v: v.update(rules=[131081, 131081]), "rules"), (lambda v: v.update(rules=[True]), "rules"), (lambda v: v.update(rules=["131081"]), "rules"), (lambda v: v.update(rules=[131081 + i * 65536 for i in range(5)]), "rules"),
                           (at(KernelAdapterV9Control="0x" + "11" * 20), "no code hash"), (at(CertenAnchorZKV5="0x" + "11" * 20), "no code hash"),
                           (lambda v: v["addresses"].update(KernelAdapterV9Control=v["addresses"]["KernelAdapterV9"]), "listed twice")):
            with self.subTest(text=text):
                self.refused(lambda change, plan: self.version_5(change, plan, edit), text)

    def test_version_5_with_a_light_client_that_no_record_of_version_4_has_is_refused(self):
        def edit(change, plan):
            self.version_5(change, plan, beside=False)
            plan.pop(0)
        self.refused(edit, "names the proof systems' verifiers")

    def test_an_anchor_of_version_5_that_could_rewrite_its_records_is_refused(self):
        def edit(change, plan):
            self.version_5(change, plan)
            change("code-hashes.json", lambda v: v["chains"]["84532"]["0x" + "5a" * 19 + "02"].update(risky=["DELEGATECALL"]))
        self.refused(edit, "replace its records")

    def test_a_kernel_build_listed_twice_is_refused(self):
        """7.2 finds the build by its creation hash, so the hash is unique in a release"""
        self.refused(lambda change, plan: plan[0]["kernels"].append(plan[0]["kernels"][0]), "kernel build is listed twice")

    def test_the_id_names_the_day_of_valid_from(self):
        for r in LIST["releases"]:
            self.assertEqual(r["id"], time.strftime("testnet-%Y-%m-%d", time.gmtime(int(r["validFrom"]))))

    def test_a_record_is_copied_from_its_commit(self):
        """import_records.py: a record of version 5 as prod/v5 writes it, beside one of version 4, and what gen_release.py makes of the copies"""
        rows = {}
        with tempfile.TemporaryDirectory() as d:
            repo, made = os.path.join(d, "repo"), {}
            os.makedirs(os.path.join(repo, "deployments"))
            self.run_with(lambda change, plan: self.version_5(change, plan, lambda v: made.update({v["name"]: copy.deepcopy(v)})))
            for name, v in made.items():
                v.update(contracts={"CertenAnchorZKV5": "CertenAnchorZKV5"}, script="contracts/script-testnet/DeployTestnetV5.s.sol", note="more than is needed", create2Proxy="0x" + "4e" * 20)
            old = json.load(open(os.path.join(SPEC, "records", "testnet-v4.json")))
            made["testnet-v4"] = dict(old, note="more than is needed")
            bad = copy.deepcopy(made["testnet-v5-bvn1"])
            del bad["minHeaderHeight"]
            made.update({"without-a-floor": bad, "of-version-6": dict(old, statementVersion=6)})
            for name, v in made.items():
                with open(os.path.join(repo, "deployments", name + ".json"), "w", newline="\n") as f:
                    f.write(json.dumps(v, indent=1) + "\n")
            git = lambda *a: subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "core.autocrlf=false", *a], check=True, capture_output=True, stdin=subprocess.DEVNULL)
            for a in (["init", "-q"], ["add", "."], ["commit", "-q", "-m", "x"]):
                git(*a)
            to = os.path.join(d, "records")
            os.makedirs(to)
            take = lambda *names: subprocess.run([sys.executable, os.path.join(HERE, "import_records.py"), to, repo] + [n + ".json=HEAD" for n in names], capture_output=True, stdin=subprocess.DEVNULL, text=True)
            p = take("testnet-v4", "testnet-v5-bvn1", "testnet-v5-bvn2", "testnet-v5-bvn3")
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertEqual(json.load(open(os.path.join(to, "testnet-v4.json"))), old)
            for n in "123":
                v, was = json.load(open(os.path.join(to, "testnet-v5-bvn%s.json" % n))), made["testnet-v5-bvn" + n]
                self.assertEqual(v, {k: was[k] for k in ("name", "partition", "statementVersion", "stepStatementVersion", "create2Proxy", "addresses", "rules", "minHeaderHeight", "programIds", "chains")})
                rows["testnet-v5-bvn%s.json" % n] = v
            self.assertEqual({n for n, x in json.load(open(os.path.join(to, "SOURCES.json"))).items() if len(x["commit"]) == 40 and x["sha256"] == tohex(sha256(open(os.path.join(to, n), "rb").read()))},
                             {"testnet-v4.json", *rows})
            for name, text in (("without-a-floor", "minHeaderHeight"), ("of-version-6", "statementVersion 6")):
                p = take(name)
                self.assertNotEqual(p.returncode, 0)
                self.assertIn("import_records: %s.json" % name, p.stderr)
                self.assertIn(text, p.stderr)
                self.assertNotIn("Traceback", p.stderr)
                self.assertFalse(os.path.exists(os.path.join(to, name + ".json")))

        def copies(change, plan):
            self.version_5(change, plan)
            for name, v in rows.items():
                change(name, lambda x: (x.clear(), x.update(v)))
        self.assertEqual(canonical(self.run_with(copies)), canonical(self.run_with(self.version_5)))

    def test_a_kernel_build_with_other_code_is_refused(self):
        self.refused(lambda change, plan: change("kernel-build.json", lambda v: v.update(creationCode=v["creationCode"] + "00")), "creation hash")

    def test_the_plan_cannot_move_a_checkpoint(self):
        def edit(change, plan):
            plan[0]["deployments"][0]["checkpoint"] = {"height": "19210664"}
        self.assertEqual(canonical(self.run_with(edit)), canonical(LIST))


class ReleaseListProposal(unittest.TestCase):
    """spec/RELEASE-LIST-PROPOSAL.md: approved, and used by nothing yet"""
    VECTORS = json.load(open(os.path.join(SPEC, "release-list-proposal-vectors.json")))["vectors"]

    def test_the_vectors(self):
        for v in self.VECTORS:
            readings = [(r["operator"], plist.published(dict(v, **r), LIST)) for r in v["readings"]]
            for d, want in v["inForce"].items():
                got = plist.release_at(readings, int(d))
                self.assertEqual(got if isinstance(got, str) else got["id"], want, (v["name"], d))
            for _, x in readings:  # a list made from an account is one that a verifier takes
                if plist.read(x):
                    plist.check_list({"format": "certen-release-list/1", "readAt": x["readAt"], "releases": plist.read(x)})
                self.assertEqual(plist.ignored(x), [(i, e["void"]) for i, e in enumerate(v["entries"]) if e["void"]])
        seen = {e["void"] for v in self.VECTORS for e in v["entries"]}
        self.assertEqual(seen, {None, *plist.VOID})  # every reason has its vector

    def test_a_file_that_says_something_else_is_refused(self):
        v = next(v for v in self.VECTORS if v["name"] == "void-entries")
        good = plist.published(dict(v, readAt="9000000"), LIST)
        self.assertEqual(len(plist.read(good)), 2)
        for i, e in enumerate(good["entries"]):
            for void in {None, *plist.VOID} - {e["void"]}:
                x = copy.deepcopy(good)
                x["entries"][i]["void"] = void
                with self.assertRaises(Refused) as r:
                    plist.read(x)
                self.assertEqual(r.exception.reason, "list_void")
        for i, key, value in ((1, "position", "9"), (6, "time", "1000000"), (2, "position", "7"), (7, "time", "9000001")):
            x = copy.deepcopy(good)
            x["entries"][i][key] = value
            with self.assertRaises(Refused) as r:
                plist.read(x)
            self.assertEqual(r.exception.reason, "list_order", (i, key))

    def test_bytes_that_nobody_has_are_not_called_malformed(self):
        v = self.VECTORS[0]
        for change in (None, "0x00"):
            x = plist.published(dict(v, readAt="9000000"), LIST)
            x["entries"][1]["release"] = change
            with self.assertRaises(Missing):
                plist.read(x)

    def test_a_kernel_build_listed_twice_is_malformed(self):
        x = plist.published(dict(self.VECTORS[0], readAt="9000000"), LIST)
        e = x["entries"][0]
        self.assertIsNotNone(plist.release_of(e))
        v = json.loads(unhex(e["release"]))
        v["kernels"].append(v["kernels"][0])
        e["release"] = tohex(canonical(v))
        e["data"] = tohex(canonical(dict(json.loads(unhex(e["data"])), sha256=tohex(sha256(canonical(v))))))
        self.assertIsNone(plist.release_of(e))

    def test_two_operators_with_different_lists(self):
        v = self.VECTORS[0]
        a = plist.published(dict(v, readAt="9000000"), LIST)
        b = dict(a, entries=a["entries"][:1])
        self.assertEqual(plist.release_at([("one", a), ("two", b)], 2000000), "providers_disagree")
        self.assertEqual(plist.release_at([("one", a), ("two", b)], 1999999)["validFrom"], "1000000")
        self.assertEqual(plist.release_at([("one", a), ("one", a)], 1999999), "release_list_old")

    def test_an_entry_fits_into_accumulate_and_a_release_does_not(self):
        for e in plist.published(dict(self.VECTORS[0], readAt="9000000"), LIST)["entries"]:
            self.assertLess(len(unhex(e["data"])), 300)
            self.assertGreater(len(unhex(e["release"])), plist.ENTRY_LIMIT)


class TargetChainBytes(unittest.TestCase):
    def test_lists_64_deep_and_no_deeper(self):
        x = b""
        for _ in range(MAX_NEST):
            x = [x]
        self.assertEqual(rlp_decode(rlp_encode(x)), x)
        with self.assertRaises(ValueError):
            rlp_decode(rlp_encode([x]))

    def test_a_list_in_the_place_of_to_or_input_is_refused(self):
        for at, n, kind in ((4, 11, 1), (5, 12, 2), (5, 13, 4), (3, 9, 0)):
            for i in (None, at, at + 2):
                raw = (bytes([kind]) if kind else b"") + rlp_encode([[b"\x01"] if j == i else b"\x01" for j in range(n)])
                if i is None:
                    decode_envelope(raw)
                else:
                    with self.assertRaises(ValueError):
                        decode_envelope(raw)

    def test_a_long_receipt_is_read_in_a_moment(self):
        logs = [[b"\x11" * 20, [bytes([i & 255]) * 32], bytes(100)] for i in range(20000)]
        raw = rlp_encode([b"\x01", b"\x01", bytes(256), logs])
        self.assertGreater(len(raw), 3000000)
        at = time.process_time()
        self.assertEqual(len(decode_receipt(b"\x02" + raw)[2]), 20000)
        self.assertLess(time.process_time() - at, 20)  # under a second here. Copying the rest at every item took minutes


class CommandLine(unittest.TestCase):
    """an exit code says no more than what is proven"""
    def run_on(self, name, *more, blocks=True):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "x.json")
            open(p, "wb").write(canonical(FILES[name]))
            args = [a for c, h in (asked(FILES[name]) if blocks else ()) for a in ("--trusted-block", "%d:%s" % (c, tohex(h)))]
            out = subprocess.run([sys.executable, os.path.join(HERE, "zkev_ref.py"), p, *args, *more], capture_output=True, text=True)
            return out.returncode, json.loads(out.stdout) if out.stdout else None

    def test_exit_codes(self):
        proven = "executed-7c69d584"  # under the published list, which is the one in the verifier
        foreign = next(n for n, c in CORES.items() if c["outcome"]["status"] == "executed" and c["authorization"]["status"] == "verifier_not_in_release")
        code, r = self.run_on(proven)
        self.assertEqual((code, r["verdict"], r["intentProven"]), (0, "verified", True))
        self.assertTrue(r["summary"][0].startswith("Leg "))
        code, r = self.run_on(foreign)
        self.assertEqual((code, r["verdict"], r["intentProven"]), (4, "verified", False))
        self.assertTrue(r["summary"][0].startswith("NOT SHOWN: that anyone signed"))
        code, r = self.run_on(foreign, "--require", "proven")
        self.assertEqual((code, r["reason"]), (2, "not_proven"))
        self.assertEqual(self.run_on(proven, "--require", "proven")[0], 0)
        self.assertEqual(self.run_on(proven, blocks=False)[0], 2)
        r = self.run_on(proven, "--require", "proven", blocks=False)[1]
        self.assertEqual((r["reason"], r["intentProven"], "not_proven" in {c["reason"] for c in r["checks"]}), ("block_authentication", None, True))
        self.assertEqual(self.run_on(proven, "--require", "prooven"), (3, None))  # a word that is not known is no answer


    def test_the_answer_says_whose_release_list_it_used(self):
        """the list decides everything. A list from the command line is not the one of this verifier, also when the bytes are the same"""
        name = "executed-7c69d584"
        for more, source, line in (((), "embedded", "The release list in this verifier,"), (("--release-list", os.path.join(SPEC, "release-list.json")), "caller", "The release list that you gave,")):
            code, r = self.run_on(name, *more)
            self.assertEqual((code, r["release"]["source"]), (0, source))
            self.assertTrue(any(x.startswith("Trusted: " + line) for x in r["summary"]), r["summary"])
            self.assertNotIn("published", " ".join(r["summary"]))  # nothing is, before the account exists (C10)


class BrokenLists(unittest.TestCase):
    """a list that breaks its own form gives no answer, whoever gave it (section 5)"""
    def out(self, change, name="executed-7c69d584"):
        lst, f = copy.deepcopy(LIST), copy.deepcopy(FILES[name])
        change(lst, lst["releases"][0])
        f.get("core", f)["release"]["sha256"] = tohex(sha256(canonical(lst["releases"][0])))  # the file names the release as it is in this list
        with tempfile.TemporaryDirectory() as d:
            x, p = os.path.join(d, "list.json"), os.path.join(d, "x.json")
            open(x, "wb").write(canonical(lst))
            open(p, "wb").write(canonical(f))
            args = [a for c, h in asked(FILES[name]) for a in ("--trusted-block", "%d:%s" % (c, tohex(h)))]
            return subprocess.run([sys.executable, os.path.join(HERE, "zkev_ref.py"), p, *args, "--release-list", x], capture_output=True, text=True)

    def test_they_give_no_answer(self):
        other = lambda **k: lambda l, r: l["releases"].append(dict(r, **k))
        for name, change in (("a build twice", lambda l, r: r["kernels"].append(r["kernels"][1])), ("one validFrom twice", other(id="another")),
                             ("one id twice", other(validFrom="1")), ("no build", lambda l, r: r.update(kernels=[])), ("no row", lambda l, r: r.update(deployments=[])),
                             ("a build with a salt", lambda l, r: r["kernels"][1].update(salt="0x" + "00" * 32)),
                             ("a key too many", lambda l, r: l.update(more=1)), ("another format", lambda l, r: l.update(format="certen-release-list/2"))):
            p = self.out(change)
            self.assertEqual((p.returncode, p.stdout), (3, ""), name)
        with self.assertRaises(ValueError):
            plist.check_list({"format": "certen-release-list/1", "readAt": "1", "releases": []})
        self.assertEqual(self.out(lambda l, r: r.update(validFrom="1")).returncode, 0)  # another list that keeps the form


class Order(unittest.TestCase):
    """which fault is named first, and the limits on steps and records files: the files of test/zkev-order.test.ts (the 39 with two faults are those of the
    Go verifier), with the same verdict, reason and missing parts"""
    ZK = os.path.join(HERE, "..", "..", "test", "fixtures", "zk")

    def load(self, *at):
        return json.load(open(os.path.join(*at), encoding="utf8"))

    def raw(self, v):
        if "raw" in v:
            return v["raw"].encode("latin1")
        root = {"x": self.load(self.ZK, "bases", v["base"] + ".json")}
        for op, path, *rest in v["ops"]:
            at = root
            for k in (["x"] + path)[:-1]:
                at = at[k]
            k = (["x"] + path)[-1]
            if op == "set":
                at[k] = copy.deepcopy(rest[0])
            elif op == "del":
                del at[k]
            else:
                a, b, x = rest
                at[k] = at[k][:2 + 2 * a] + x[2:] + at[k][2 + 2 * b:]
        return canonical(root["x"])

    def judge(self, folder, name):
        out = self.load(folder, name)
        for v in out:
            own = os.path.join(self.ZK + "-order", "release-lists", v["releaseList"] + ".json")
            lst = LIST if v["releaseList"] == "release" else self.load(own if os.path.exists(own) else os.path.join(self.ZK, "release-lists", v["releaseList"] + ".json"))
            table = v["finality"]

            def judged(e, chain, number, h, level):
                p = next((p for p in table if p["evidence"] == tohex(e)), None)
                return ref.CANNOT if p is None else None if (p["chainId"], p["number"], p["hash"], p["level"]) == (str(chain), str(number), tohex(h), level) else "another block"
            r = ref.verify(self.raw(v), lst, [(int(b["chainId"]), unhex(b["hash"])) for b in v["trustedBlocks"]], v["require"], finality=None if table is None else judged)
            missing = [] if r["verdict"] == "refused" else sorted({c["reason"] for c in r["checks"] if c["verdict"] == "unverifiable"})
            with self.subTest(v["name"]):
                self.assertEqual((r["verdict"], r["reason"], missing), (v["expect"]["verdict"], v["expect"]["reason"], v["answer"]["missing"]), r["detail"])
        return len(out)

    def test_two_faults(self):
        self.assertEqual(self.judge(self.ZK + "-order", "order-vectors.json"), 39)

    def test_one_rule_each(self):
        self.assertEqual(self.judge(self.ZK + "-order", "made-vectors.json"), 46)

    def test_the_kernel_itself_at_its_launch(self):
        """no file shows it: the address of a kernel follows from its launch set"""
        a, b, code = bytes([1]) * 20, bytes([2]) * 20, bytes([3]) * 32
        self.assertEqual(ref.launch_set([a, b], [code, code], bytes(range(20))), [(a, code), (b, code)])
        with self.assertRaises(ref.Refused) as e:
            ref.launch_set([a, b], [code, code], b)
        self.assertEqual(e.exception.reason, "epoch_history")


class Version5(unittest.TestCase):
    """the files that the TypeScript makes of payments of P_intent version 5 (test/helpers/zkev-v5-cases.ts), with the same answers"""
    DATA = json.load(open(os.path.join(HERE, "..", "..", "test", "fixtures", "zk-v5", "files.json")))

    WORKER = json.load(open(os.path.join(HERE, "..", "..", "test", "fixtures", "zk-v5", "worker.json")))

    def full(self, v, data=DATA):
        if isinstance(v, str):
            return data["texts"][int(v[1:])] if v[:1] == "@" else v
        return [self.full(x, data) for x in v] if isinstance(v, list) else {k: self.full(x, data) for k, x in v.items()} if isinstance(v, dict) else v

    def test_the_workers_files(self):
        """the evidence that the outcome worker wrote on a simulated chain (test/zkev-v5-worker.test.ts)"""
        real, slot = ref.both_stacks, State.slot

        def stand_in(a, b, pv, proof_a, proof_b, where):
            if where not in ("intent", "batch"):
                return real(a, b, pv, proof_a, proof_b, where)
            pair = (b"\xa5" * 32, b"\xb5" * 32) if where == "intent" else (b"\xba" * 32, b"\xbb" * 32)
            need(good and (a, b, len(proof_a), len(proof_b)) == (*pair, 356, 260), "proof_invalid")

        def read_zero(st, acc, key):  # anvil keeps a slot that was cleared, with the value 0; no real chain does
            try:
                return slot(st, acc, key)
            except ValueError:
                if key != 5 and key != word(5):
                    raise
                return bytes(32)
        ref.both_stacks = stand_in
        try:
            for x in self.WORKER["files"]:
                raw, lst = canonical(self.full(x["file"], self.WORKER)), self.full(self.WORKER["lists"][x["list"]], self.WORKER)
                plist.check_list(lst)
                blocks = [(int(self.full(x["file"], self.WORKER)["core"]["leg"]["chainId"]), unhex(h)) for h in x["trusted"]]
                with self.subTest(x["name"]):
                    good = True
                    if x["zeroSlot"]:
                        self.assertEqual(ref.verify(raw, lst, blocks)["reason"], "state_form")
                        State.slot = read_zero
                    r = ref.verify(raw, lst, blocks)
                    self.assertEqual((r["verdict"], r["trust"], r["evidenceHash"]), (x["want"], x["trust"], x["evidenceHash"]), r["detail"])
                    good = False
                    self.assertEqual(ref.verify(raw, lst, blocks)["reason"], None if "proof_systems" not in x["trust"] else "proof_invalid")
                State.slot = slot
        finally:
            ref.both_stacks, State.slot = real, slot
        self.assertEqual(len(self.WORKER["files"]), 17)

    def test_every_file(self):
        real = ref.both_stacks

        def stand_in(a, b, pv, proof_a, proof_b, where):  # nobody can prove an intent of version 5 here
            if where not in ("intent", "batch"):
                return real(a, b, pv, proof_a, proof_b, where)
            pair = (b"\xa5" * 32, b"\xb5" * 32) if where == "intent" else (b"\xba" * 32, b"\xbb" * 32)
            need(good and (a, b, len(proof_a), len(proof_b)) == (*pair, 356, 260), "proof_invalid")
        ref.both_stacks = stand_in
        try:
            for x in self.DATA["files"]:
                good, lst = x["good"], self.full(self.DATA["lists"][x["list"]])
                plist.check_list(lst)
                r = ref.verify(canonical(self.full(x["file"])), lst, [(int(x["chainId"]), unhex(h)) for h in x["trusted"]])
                with self.subTest(x["name"]):
                    self.assertEqual(" ".join([r["verdict"]] + ([r["reason"]] if r["reason"] else [])), x["want"], r["detail"])
                    self.assertEqual(r["evidenceHash"], x["evidenceHash"])
                    if x["trust"] is not None:
                        self.assertEqual(r["trust"], x["trust"])
        finally:
            ref.both_stacks = real
        self.assertGreater(len(self.DATA["files"]), 100)

    def test_rows(self):
        lst = copy.deepcopy(LIST)
        rows = lst["releases"][0]["deployments"]
        old = rows[0]
        five = {**{k: v for k, v in old.items() if k not in ("requiredFlags", "allowedExecutorVersions")}, "statementVersion": 5, "role": "payments", "rules": [{"version": 9, "level": 2}],
                "intentProgramA": "0x" + "a5" * 32, "intentProgramB": "0x" + "b5" * 32, "batchProgramA": "0x" + "ba" * 32, "batchProgramB": "0x" + "bb" * 32}
        control = {**five, "adapter": "0x" + "77" * 20, "role": "control"}
        pairs = lambda *l: {**five, "rules": [{"version": a, "level": b} for a, b in l]}
        for good, new in ((True, [five]), (True, [five, control]), (False, [five, {**control, "adapter": five["adapter"]}]), (False, [five, {**control, "lightClient": "0x" + "77" * 20}]),
                          (False, [five, {**old, "adapter": "0x" + "77" * 20}]), (False, [pairs()]), (False, [pairs((9, 1))]), (True, [pairs((10, 0))]), (False, [pairs((10, 0), (9, 2))]),
                          (False, [pairs((9, 2), (9, 2))]), (True, [pairs((9, 2), (9, 3), (10, 0), (11, 0))]), (False, [pairs((9, 2), (9, 3), (10, 0), (11, 0), (12, 0))]), (False, [pairs((65535, 0))]),
                          (False, [{**five, "intentProgramB": five["intentProgramA"]}]), (False, [{**five, "minHeaderHeight": "0"}]), (True, [{**five, "minHeaderHeight": "1"}]),
                          (False, [{**five, "lightClient": five["anchor"]}]), (True, [{**old, "intentProgramB": old["intentProgramA"], "minHeaderHeight": "0", "lightClient": old["anchor"]}]),
                          *((False, [{**five, a: rows[-1][b]}]) for a in ("intentProgramA", "intentProgramB") for b in ("intentProgramA", "intentProgramB")),
                          *((False, [{**five, a: rows[-1]["intentProgramA"]}]) for a in ("batchProgramA", "batchProgramB")),
                          *((False, [{**five, a: five["batchProgramB"]}]) for a in ("intentProgramA", "intentProgramB", "batchProgramA"))):
            lst["releases"][0]["deployments"] = new + rows[1:]
            try:
                plist.check_list(lst)
                took = True
            except (Refused, ValueError):
                took = False
            self.assertEqual(took, good, new)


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
        rows = {r["chainId"]: r for r in TWO["releases"][0]["deployments"]}
        for c, x in self.LIVE.items():
            _, t, _ = ref.inclusion(x["event"], c)
            pv, a, b = ref.direct_args(t, unhex(x["anchor"]), (SEL_PROVE,), 608)
            ref.both_stacks(unhex(rows[c]["intentProgramA"]), unhex(rows[c]["intentProgramB"]), pv, a, b, c)

    def test_state(self):
        rows = {r["chainId"]: r for r in TWO["releases"][0]["deployments"]}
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


class AdiriEpochs(unittest.TestCase):
    """7.4, the ends of an Adiri epoch"""
    LIVE = json.load(open(os.path.join(HERE, "sources", "live-epochs.json")))

    def test_real_blocks(self):
        """a finished epoch of the real chain: the rule reads its ends, and refuses them for a block of another epoch"""
        x, read = self.LIVE, lambda raw: ref.read_header(raw, "live")
        heads = {k: [read(h) for h in x[k]] for k in ("before", "after", "inside")}
        self.assertEqual([[h["epoch"] for h in heads[k]] for k in ("before", "inside", "after")],
                         [[x["epoch"] - 1, x["epoch"]], [x["epoch"]] * 2, [x["epoch"], x["epoch"] + 1]])
        parent, D = heads["inside"]
        leg, h = {"epoch": ref.ZERO, "notAfter": D["timestamp"] - 1, "afterTx": ref.ZERO}, ref.History([], {"number": 1, "hash": b"created"})
        for block, before, ends, want in ((D, parent, {"before": [], "after": heads["after"]}, None),
                                          (D, parent, {"before": heads["before"], "after": heads["after"]}, "epoch_edges"),
                                          (D, parent, {"before": [], "after": heads["before"]}, "epoch_edges"),
                                          (heads["after"][0], D, {"before": [], "after": heads["after"]}, None),
                                          (heads["before"][1], heads["before"][0], {"before": [], "after": heads["after"]}, None),
                                          (heads["after"][1], D, {"before": [], "after": heads["after"]}, "epoch_edges")):
            S = ref.Session()
            try:
                ref.check_ends(ends, "window_passed", leg, 1, block, before, h, ref.ADIRI, S)
                got = None
            except Refused as e:
                got = e.reason
            self.assertEqual((got, S.unverifiable), (want, []))

    def test_one_block_in_every_history(self):
        """random histories of five epochs whose starts may run back. An oracle that sees the whole history names the one block from which on the leg
        can never run, by the time alone or because the kernel had left its epoch. The rule sees D, the block before it and the ends of D's epoch, and must take that block with that reason and no other"""
        rng, tried, back = random.Random(20261219), 0, 0
        for _ in range(6000):
            blocks, ends = [], [rng.randrange(20)] * 2  # ends: the last time of the last epoch and of the one before it
            for e in range(5):
                t = rng.randrange(ends[-2] + 1, ends[-1] + 8) if e else ends[-1]
                times = sorted(rng.randrange(t, t + 12) for _ in range(rng.randrange(4)))
                times = [t] + times
                times[-1] = max(times[-1], ends[-1] + 1)
                back += e > 0 and t < ends[-1]
                blocks += [[len(blocks) + i + 1, t, e] for i, t in enumerate(times)]
                ends.append(times[-1])
            blocks = [[n, "b%d" % n, "b%d" % (n - 1), t, e] for n, (_, t, e) in enumerate(blocks, 1)]
            number, time = len(blocks), lambda n: blocks[n - 1][3]
            born, T, N = rng.randrange(1, number), rng.randrange(60), rng.randrange(60)
            left = rng.choice([0, rng.randrange(born, number + 1)])
            late = lambda n: time(n) > N and time(n) >= T  # too late for the leg
            true = next((n for n in range(born, number + 1) if time(n) >= T and ((left and left <= n) or all(late(m) for m in range(n, number + 1)))), None)
            reason = true and ("epoch_moved" if left and left <= true else "window_passed")
            pair = lambda e: next([blocks[i], blocks[i + 1]] for i in range(number - 1) if (blocks[i][4], blocks[i + 1][4]) == (e, e + 1))
            for n in range(max(born, 2), number + 1):
                e = blocks[n - 1][4]
                if e == 4:
                    continue  # nothing after it is known
                a, b = pair(e), pair(e - 1) if e else []
                for why in ("epoch_moved", "window_passed"):
                    v = {"block": blocks[n - 1], "parentTime": time(n - 1), "reason": why, "created": born, "leftAt": left if left <= n else 0, "notAfter": N, "time": T}
                    said = [ref.judge_ends(dict(v, ends=x))[0] for x in [None, {"after": a, "before": []}, {"after": [], "before": b}, {"after": a, "before": b}][:4 if b else 2]]
                    self.assertEqual("verified" in said, (n, why) == (true, reason), (v, blocks, true, reason, said))
                    self.assertLess(said.count("verified"), 2)  # one set of ends fits, no other
                    tried += 1
        self.assertGreater(back, 1000)
        print("histories: %d blocks and reasons, %d epochs that start before the one before ended" % (tried, back))


class KernelCalls(unittest.TestCase):
    """which calls of the kernel are direct (7.3, C07 review B4)"""
    @classmethod
    def setUpClass(cls):
        cls.CALLS = []
        for n, kind in (("executed-cfdc0555", 1), ("executed-27a6f15d", 1), ("executed-control-cff7de37", 2)):
            _, t, _ = ref.inclusion(CORES[n]["outcome"]["event"], n)
            cls.CALLS.append((dict(t, type=2), unhex(CORES[n]["leg"]["kernel"]), kind))

    def test_real_calls_are_direct(self):
        for t, kernel, kind in self.CALLS:
            self.assertTrue(is_kernel_call(t, kernel, kind))
            for other in (0, 1, 4):
                self.assertTrue(is_kernel_call(dict(t, type=other), kernel, kind))
            self.assertFalse(is_kernel_call(dict(t, type=3), kernel, kind))
            self.assertFalse(is_kernel_call(t, b"\x22" * 20, kind))
            self.assertFalse(is_kernel_call(t, kernel, 3 - kind))

    def test_padding_cut_off_is_not_direct(self):
        """the kernel runs a call whose last zero bytes are missing, and libraries differ about it"""
        for t, kernel, kind in self.CALLS:
            # the same call with evidence that is 20 bytes shorter, so that it ends in padding
            at = 4 + int.from_bytes(t["input"][4 + 224 + 32 * kind:][:32], "big")
            size = int.from_bytes(t["input"][at:at + 32], "big")
            size -= size % 32 or 32
            raw = t["input"][:at] + word(size + 12) + (t["input"] + bytes(32))[at + 32:at + 32 + size + 12] + bytes(20)
            self.assertTrue(is_kernel_call(dict(t, input=raw), kernel, kind))
            n = 20
            for changed in (raw[:-1], raw[:-n], raw + b"\0", raw + bytes(32), raw[:len(raw) // 2], raw[:4], b""):
                self.assertFalse(is_kernel_call(dict(t, input=changed), kernel, kind))

    def test_every_changed_word_of_the_frame_is_noticed(self):
        """an offset, a length or a narrow value with a high bit is never another encoding of the same call"""
        for t, kernel, kind in self.CALLS:
            raw = t["input"]
            for at in (4, 4 + 96, 4 + 128, 4 + 192, 4 + 224 + 32 * (kind - 1), 4 + 256 + 32 * (kind - 1), 4 + 288 + 32 * (kind - 1)):
                changed = bytearray(raw)
                changed[at] ^= 1
                self.assertFalse(is_kernel_call(dict(t, input=bytes(changed)), kernel, kind), at)


class Finality(unittest.TestCase):
    """finality is asked for every block that the answer rests on (1.1, 9)"""

    def judge(self, x, levels, **kw):
        core, blocks = x["core"], asked(x)
        fin = [{"block": tohex(h), "core": tohex(sha256(canonical(core))), "evidence": tohex(h), "format": "zkev-add/1", "kind": "finality", "level": n}
               for (_, h), n in zip(blocks, levels, strict=True) if n]
        f = dict(x, additions=sorted(fin + x["additions"], key=sim.place))
        module = lambda evidence, chain, number, h, level: None if evidence == h and (chain, h) in blocks else "another block"
        return ref.verify(canonical(f), TWO, finality=module, **kw)

    def test_all_blocks_and_the_lowest_level(self):
        x = FILES["not-executed-state-long-after-synthetic"]
        n = len(asked(x))
        self.assertGreater(n, 3)
        r = self.judge(x, [3] * n)
        self.assertEqual((r["verdict"], r["block"]), ("verified", {"basis": "finality", "level": 3}))
        self.assertNotIn("block_from_caller", r["trust"])
        for i in range(n):
            r = self.judge(x, [3] * i + [2] + [3] * (n - i - 1))
            self.assertEqual((r["verdict"], r["block"]["level"]), ("verified", 2))
            r = self.judge(x, [3] * i + [2] + [3] * (n - i - 1), require=("finality:3",))
            self.assertEqual((r["verdict"], r["reason"]), ("unverifiable", "finality_level"))
            r = self.judge(x, [3] * i + [0] + [3] * (n - i - 1))
            self.assertEqual((r["verdict"], r["reason"]), ("unverifiable", "block_authentication"))
            r = self.judge(x, [3] * i + [0] + [3] * (n - i - 1), trusted_blocks=asked(x))
            self.assertEqual((r["verdict"], r["block"]), ("verified", {"basis": "caller", "level": 1}))

    def test_evidence_for_no_block_of_the_answer_is_refused(self):
        x = FILES["not-executed-window-cfdc0555"]
        a = {"block": tohex(asked(x)[0][1]), "core": tohex(sha256(canonical(x["core"]))), "evidence": "0x00", "format": "zkev-add/1", "kind": "finality", "level": 2}
        for change, ok in (({}, True), ({"block": "0x" + "11" * 32}, False), ({"level": 1}, False), ({"level": 4}, False)):
            f = dict(x, additions=sorted([dict(a, **change)] + x["additions"], key=sim.place))
            r = ref.verify(canonical(f), TWO, asked(x), finality=lambda *_: None)
            self.assertEqual((r["verdict"], r["reason"]), ("verified", None) if ok else ("refused", "finality_invalid"), change)


class Attack2Mixtures(unittest.TestCase):
    def test_no_mixture_of_two_true_files_says_anything_false(self):
        """every part of every file in the place of the same part of every other file, judged by a caller who reads the chain of the one or of the
        other. The blocks of two files are often of two chains that part somewhere"""
        for n, c in SIMULATED.items():
            r = ref.verify(canonical(FILES[n]), TWO, on_chain(numbered(canonical(FILES[n])), WORLDS[n]))
            self.assertEqual(r["verdict"], "verified", n)
            self.assertEqual(truth(c, WORLDS[n]), tuple(r["outcome"][k] for k in ("status", "reason", "authorization")), n)
        paths = [[k] for k in ("leg", "intent", "kernel", "authorization", "outcome", "state")]
        paths += [[k, x] for k in ("authorization", "outcome") for x in CORES["executed-cfdc0555"][k]]
        paths += [["state", x] for x in sim.PARTS]
        groups = [[p] for p in paths] + [[["leg"], ["intent"]], [["outcome"], ["state"]], [["authorization"], ["state"]],
                                         [["authorization"], ["outcome"], ["state"]], [["outcome"], ["state", "epochs"], ["state", "proofs"], ["state", "afterRun"]], [["records"]], [["records"], ["authorization"]],
                                         [["state", "block"], ["state", "nodes"]], [["leg"], ["authorization"]]]

        def serve(c, a, b):
            """the forger hands over every file that the mixture asks for, from either side"""
            for x in c["outcome"]["epochs"] + (c["state"]["epochs"] if c["state"] else []):
                for e in (a["controls"].get(x["txHash"]), b["controls"].get(x["txHash"])):
                    if e and tohex(keccak(unhex(e["header"]))) == x["blockHash"]:
                        c["controls"][x["txHash"]] = e
            named = {x["txHash"] for x in c["outcome"]["epochs"] + (c["state"]["epochs"] if c["state"] else [])}
            c["controls"] = {k: e for k, e in c["controls"].items() if k in named}
            wrapped = {(x["from"], x["to"]) for x in sim.all_steps(c["authorization"]["steps"]) if x["kind"] == "wrapped"}
            c["hops"] = [h for h in (a["hops"] or b["hops"]) if (h["from"], h["to"]) in wrapped]
            c["records"] = (c["records"] or a["records"] or b["records"]) if wrapped else []
        get = lambda c, p: c[p[0]] if len(p) == 1 else c[p[0]] and c[p[0]][p[1]]
        tried = passed = new = 0
        seen, known = {}, {canonical(x) for x in FILES.values()}
        for na, a in SIMULATED.items():
            for nb, b in SIMULATED.items():
                for group in groups if na != nb else ():
                    if any(len(p) == 2 and not (a[p[0]] and b[p[0]]) for p in group) or all(get(a, p) == get(b, p) for p in group):
                        continue
                    c = copy.deepcopy(a)
                    for p in group:
                        if len(p) == 1:
                            c[p[0]] = copy.deepcopy(get(b, p))
                        else:
                            c[p[0]][p[1]] = copy.deepcopy(get(b, p))
                    serve(c, a, b)
                    raw = canonical(sim.emit(c))
                    tried += 1
                    if raw in known:
                        continue
                    if raw not in seen:
                        r = ref.verify(raw, TWO)
                        seen[raw] = [(int(x["number"]), unhex(x["hash"])) for x in r["blocks"]]
                    for w in {na, nb} if seen[raw] else ():
                        r = ref.verify(raw, TWO, on_chain(seen[raw], WORLDS[w]))
                        if r["verdict"] == "verified":
                            passed += 1
                            got = tuple(r["outcome"][k] for k in ("status", "reason", "authorization"))
                            self.assertEqual(truth(c, WORLDS[w]), got, ("a mixture says something false", group, na, nb, w))
                            new += 1
        print("mixtures: %d; %d times verified in a file that is not ours, every time true" % (tried, passed))
        self.assertGreater(tried, 8000)
        self.assertGreater(new, 0)


class Attack3EveryPlace(unittest.TestCase):
    def test_a_change_anywhere_is_noticed(self):
        """one changed character at random places of every file, and at least one in every field"""
        rng = random.Random(20261219)
        tried = timed = 0
        for n, c in CORES.items():
            t, raw = asked(FILES[n]), canonical(FILES[n]).decode()
            first = ref.verify(raw.encode(), TWO, t)
            c_trust = first["notShown"]
            places = []

            def strings(v, path):
                if isinstance(v, dict):
                    for k in v:
                        strings(v[k], path + [k])
                elif isinstance(v, list):
                    for i, x in enumerate(v):
                        strings(x, path + [i])
                elif v is not None or path != ["state"]:  # a bare core has no state to change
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
                self.assertNotEqual(canonical(sim.emit(d)).decode(), raw)
                r = ref.verify(canonical(sim.emit(d)), TWO, t)
                tried += 1
                if p == ["leg", "time"] and "leg_time_unproven" in c_trust:
                    # stated in 7.4 and 11: nothing proves this time, and it is no part of the facts
                    if r["verdict"] == "verified":
                        self.assertEqual(facts(r), facts(first))
                        timed += 1
                    continue
                self.assertNotEqual(r["verdict"], "verified", (n, p))
        print("changes: %d, of which %d in a time that is not proven, with the same facts" % (tried, timed))
        self.assertGreater(tried, 4000)


if __name__ == "__main__":
    unittest.main()
