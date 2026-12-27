#!/usr/bin/env python3
"""Writes spec/release-list.json from records. No address, program id or hash is typed here.

usage: python gen_release.py <folder with the records> <plan.json> <out release-list.json>

Records (packages/verify/spec/records/, copies of files of other repositories, named in SOURCES.json with commit and sha256):
  testnet-*.json       deployment records of accumulate-zk-lightclient. One for statement version 5 has two adapters over one anchor and gives two rows a chain
  checkpoints.json     the first stored header and the constants of each light client, read from the chains by snapshot.mjs
  code-hashes.json     runtime code hash of each deployed contract, read from two providers per chain by snapshot.mjs
  kernel-build*.json   creation code and runtime code of CertenKernel, one file per compiler setting, written by kernel_build.py
plan.json: [{"id", "validFrom", "deployments": [{"record", "partition"}], "kernels": ["kernel-build.json"]}]
The id is testnet-<day of validFrom, UTC>; the second stands in validFrom alone. So there is one release a day at the most, and another one on that day is refused.
readAt is the start of the day (UTC) on which the first of the two files read from the chains was made: never later than the reading

The output is a function of these files only. It needs no network.
"""
import json, os, sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import canonical, keccak, sha256, tohex, unhex  # noqa: E402


def fail(msg):
    raise SystemExit("gen_release: " + msg)


def check(ok, msg):
    if not ok:
        fail(msg)


def no_floats(v):
    if isinstance(v, float):
        fail("a float in a record")
    return v


def risky(code):
    """the instructions that run foreign code in this contract's storage, remove it, or make others (C07 1.4). The same walk as in snapshot.mjs"""
    names = {0xf0: "CREATE", 0xf2: "CALLCODE", 0xf4: "DELEGATECALL", 0xf5: "CREATE2", 0xff: "SELFDESTRUCT"}
    if code[:1] == b"\xef":
        return ["DELEGATION"]
    at = len(code) - 2 - int.from_bytes(code[-2:], "big")  # the compiler's metadata, if there is any: a CBOR map that starts with a text
    i, end, found = 0, at if at > 0 and code[at] >> 4 == 0xa and code[at + 1] >> 4 == 6 else len(code), set()
    while i < end:
        if code[i] in names:
            found.add(names[code[i]])
        i += code[i] - 0x5e if 0x60 <= code[i] <= 0x7f else 1
    return sorted(found)


def rules_of(r, name):
    """the pairs of a record for version 5, each version + 65536 * level, as the list writes them: one to four that rise from version 9 at level 2 (zkev/1, 5.1)"""
    x = r.get("rules")
    check(isinstance(x, list) and all(type(n) is int and 0 <= n < 1 << 32 for n in x), name + ": its rules are no list of numbers")
    pairs = [(n & 0xffff, n >> 16) for n in x]
    check(1 <= len(pairs) <= 4 and all(a < b for a, b in zip([(9, 1)] + pairs, pairs)) and all(v < 65535 and lv < 65535 for v, lv in pairs), name + ": its rules do not rise from version 9 at level 2")
    return [{"level": lv, "version": v} for v, lv in pairs]


def generate(folder, plan):
    def rd(n):
        with open(os.path.join(folder, n), encoding="utf-8") as f:
            return json.load(f, parse_float=no_floats)
    sources = rd("SOURCES.json")
    for name, s in sources.items():
        with open(os.path.join(folder, name), "rb") as f:
            raw = f.read()
        check(tohex(sha256(raw)) == s["sha256"], name + " is not the file SOURCES.json names")
    codes, marks = rd("code-hashes.json"), rd("checkpoints.json")
    used = {"code-hashes.json", "checkpoints.json"}

    def code(chain, address, what, keeps_records=False):
        """keeps_records: anchor and light client. A later state speaks for the deciding block only if nothing can rewrite or replace them"""
        e = codes["chains"].get(str(chain), {}).get(address)
        check(e is not None, "no code hash recorded for %s %s on %s" % (what, address, chain))
        check(len(e["providers"]) >= 2, "fewer than two providers for " + address)
        if keeps_records:
            check(e["risky"] == [], "%s on %s can change or replace its records: %s" % (address, chain, ", ".join(e["risky"])))
        return e["codeHash"]

    # A record for version 5 does not name the verifiers of the two proof systems. Its anchor takes them from its light client, and that one's record of version 4 names them.
    systems = {}
    for d in (d for p in plan for d in p["deployments"]):
        a = {k: v.lower() for k, v in rd(d["record"])["addresses"].items()}
        if "SP1Verifier" in a and "RiscZeroGroth16Verifier" in a:
            two = a["SP1Verifier"], a["RiscZeroGroth16Verifier"]
            check(systems.setdefault(a["AccumulateLightClient"], two) == two, "two records name other verifiers for the light client " + a["AccumulateLightClient"])

    releases, seen = [], set()
    for p in plan:
        t = int(p["validFrom"])
        day = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d")
        check(p["id"] == "testnet-" + day, "the release %s begins on %s, so its id has to be testnet-%s" % (p["id"], day, day))
        check(day not in seen, "a second release on %s: the id is the day, so a day has one release; take a validFrom on another day" % day)
        seen.add(day)
        rows = []
        for d in p["deployments"]:
            r = rd(d["record"])
            used.add(d["record"])
            a = {k: v.lower() for k, v in r["addresses"].items()}
            check(r["statementVersion"] in (4, 5) and r["stepStatementVersion"] == 3, d["record"] + ": statement versions")
            chain_id, five = d["partition"], r["statementVersion"] == 5
            if five:
                check(r.get("partition") == chain_id, "%s: its partition is not %s" % (d["record"], chain_id))
                check("requiredFlags" not in r and "allowedExecutorVersions" not in r, d["record"] + ": fields of version 4 in a record for version 5")
                check(a["AccumulateLightClient"] in systems, "no record names the proof systems' verifiers of the light client " + a["AccumulateLightClient"])
                anchor, adapters = a["CertenAnchorZKV5"], [(a["KernelAdapterV9"], "payments"), (a["KernelAdapterV9Control"], "control")]
                says = {"rules": rules_of(r, d["record"]), "statementVersion": 5, "batchProgramA": r["programIds"]["batchA"], "batchProgramB": r["programIds"]["batchB"]}
            else:
                anchor, adapters = a["CertenAnchorZK"], [(a["KernelAdapter"], None)]
                says = {"allowedExecutorVersions": r["allowedExecutorVersions"], "requiredFlags": r["requiredFlags"]}
            for chain in sorted(r["chains"], key=int):
                lc = a["AccumulateLightClient"]
                m = marks["chains"][chain][lc]
                check(m["chainIdHash"] == tohex(sha256(chain_id.encode())), "the light client %s does not follow %s" % (lc, chain_id))
                ids, (sp1, risc0) = r["programIds"], systems[lc]
                # a record for version 5 names the programs of its anchor only
                check(all(ids[k] == m["stepProgram" + k[-1]] for k in ("stepA", "stepB") if not five or k in ids), "step programs of " + lc)
                shared = {
                    "aggProgramA": m["aggProgramA"], "aggProgramB": m["aggProgramB"],
                    "anchor": anchor, "anchorCodeHash": code(chain, anchor, "anchor", True),
                    "chainId": chain, "chainIdHash": m["chainIdHash"],
                    "checkpoint": {k: m[k] for k in ("height", "headerHash", "nextValsHash", "timeSeconds", "timeNanos")},
                    "intentProgramA": ids["intentA"], "intentProgramB": ids["intentB"],
                    "lightClient": lc, "lightClientCodeHash": code(chain, lc, "light client", True),
                    "partition": chain_id, "stepProgramA": m["stepProgramA"], "stepProgramB": m["stepProgramB"],
                    "verifierA": sp1, "verifierACodeHash": code(chain, sp1, "SP1 verifier"),
                    "verifierB": risc0, "verifierBCodeHash": code(chain, risc0, "RISC Zero verifier"), **says,
                }
                for adapter, role in adapters:
                    row = dict(shared, adapter=adapter, adapterCodeHash=code(chain, adapter, "adapter"), minHeaderHeight=marks["chains"][chain][adapter]["minHeaderHeight"])
                    if five:
                        check(row["minHeaderHeight"] == r.get("minHeaderHeight"), "%s: the minHeaderHeight of %s on %s is %s" % (d["record"], adapter, chain, row["minHeaderHeight"]))
                        row["role"] = role
                    rows.append(row)
        check(len({(r["chainId"], r["adapter"]) for r in rows}) == len(rows), "an adapter is listed twice")
        kernels = []
        for k in p["kernels"]:
            b = rd(k)
            used.add(k)
            check(tohex(keccak(unhex(b["creationCode"]))) == b["creationHash"], k + ": creation hash")
            check(risky(unhex(b["runtimeCode"])) == [], k + ": the kernel can change or replace its records")
            kernels.append({x: b[x] for x in ("controlHashOffsets", "creationCode", "creationHash", "deployer", "principalHashOffsets", "runtimeCode")})
        check(len({k["creationHash"] for k in kernels}) == len(kernels), "a kernel build is listed twice")
        releases.append({"deployments": rows, "effectAsserter": None, "id": p["id"], "kernels": kernels, "validFrom": str(t)})
    check(used <= set(sources), "a record is missing from SOURCES.json: " + ", ".join(sorted(used - set(sources))))
    day = min(sources[n]["date"] for n in ("checkpoints.json", "code-hashes.json"))
    return {"format": "certen-release-list/1", "readAt": str(int(datetime.fromisoformat(day + "T00:00:00+00:00").timestamp())), "releases": releases}


if __name__ == "__main__":
    folder, plan, out = sys.argv[1:4]
    v = generate(folder, json.load(open(plan)))
    open(out, "wb").write(canonical(v) + b"\n")
    for r in v["releases"]:
        print(r["id"], tohex(sha256(canonical(r))), "%d deployments" % len(r["deployments"]))
