#!/usr/bin/env python3
"""Copies the needed keys of deployment records from a git commit into a records folder, and writes SOURCES.json.

usage: python import_records.py <records folder> <accumulate-zk-lightclient repo> <name=commit>...
SOURCES.json names, for each record, the commit, the path, the sha256 of the original and the sha256 of the copy.
A record for statement version 5 names its partition, the rules its anchor lists and the lowest height, and nothing of version 4's flags and executor versions.
"""
import hashlib, json, os, subprocess, sys

KEYS = {4: ["name", "statementVersion", "stepStatementVersion", "create2Proxy", "addresses", "allowedExecutorVersions", "requiredFlags", "programIds"],
        5: ["name", "partition", "statementVersion", "stepStatementVersion", "create2Proxy", "addresses", "rules", "minHeaderHeight", "programIds"]}
folder, repo, names = sys.argv[1], sys.argv[2], dict(a.split("=") for a in sys.argv[3:])
sha = lambda b: "0x" + hashlib.sha256(b).hexdigest()
path = os.path.join(folder, "SOURCES.json")
sources = json.load(open(path)) if os.path.exists(path) else {}
for name, commit in names.items():
    commit = subprocess.run(["git", "-C", repo, "rev-parse", commit], check=True, capture_output=True, text=True).stdout.strip()
    raw = subprocess.run(["git", "-C", repo, "show", "%s:deployments/%s" % (commit, name)], check=True, capture_output=True).stdout
    r = json.loads(raw)
    keys = KEYS.get(r.get("statementVersion"))
    if keys is None:
        sys.exit("import_records: %s is of statementVersion %s, and this reads 4 and 5" % (name, r.get("statementVersion")))
    lacks = [k for k in keys + ["chains"] if k not in r]
    if lacks:
        sys.exit("import_records: %s has no %s" % (name, ", ".join(lacks)))
    out = {k: r[k] for k in keys}
    out["chains"] = {c: {k: v[k] for k in ("deployTx", "name") if k == "deployTx" or keys is KEYS[4]} for c, v in r["chains"].items()}
    open(os.path.join(folder, name), "wb").write((json.dumps(out, indent=1) + "\n").encode())
    sources[name] = {"repository": "accumulate-zk-lightclient", "commit": commit, "path": "deployments/" + name, "originalSha256": sha(raw)}
for name in sorted(os.listdir(folder)):
    if name in sources:
        sources[name]["sha256"] = sha(open(os.path.join(folder, name), "rb").read())
open(path, "wb").write((json.dumps(sources, indent=1, sort_keys=True) + "\n").encode())
