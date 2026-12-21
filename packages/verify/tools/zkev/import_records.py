#!/usr/bin/env python3
"""Copies the needed keys of deployment records from a git commit into a records folder, and writes SOURCES.json.

usage: python import_records.py <records folder> <accumulate-zk-lightclient repo> <name=commit>...
SOURCES.json names, for each record, the commit, the path, the sha256 of the original and the sha256 of the copy.
"""
import hashlib, json, os, subprocess, sys

KEYS = ["name", "statementVersion", "stepStatementVersion", "create2Proxy", "addresses", "allowedExecutorVersions", "requiredFlags", "programIds"]
folder, repo, names = sys.argv[1], sys.argv[2], dict(a.split("=") for a in sys.argv[3:])
sha = lambda b: "0x" + hashlib.sha256(b).hexdigest()
path = os.path.join(folder, "SOURCES.json")
sources = json.load(open(path)) if os.path.exists(path) else {}
for name, commit in names.items():
    commit = subprocess.run(["git", "-C", repo, "rev-parse", commit], check=True, capture_output=True, text=True).stdout.strip()
    raw = subprocess.run(["git", "-C", repo, "show", "%s:deployments/%s" % (commit, name)], check=True, capture_output=True).stdout
    r = json.loads(raw)
    out = {k: r[k] for k in KEYS}
    out["chains"] = {c: {"deployTx": v["deployTx"], "name": v["name"]} for c, v in r["chains"].items()}
    open(os.path.join(folder, name), "wb").write((json.dumps(out, indent=1) + "\n").encode())
    sources[name] = {"repository": "accumulate-zk-lightclient", "commit": commit, "path": "deployments/" + name, "originalSha256": sha(raw)}
for name in sorted(os.listdir(folder)):
    if name in sources:
        sources[name]["sha256"] = sha(open(os.path.join(folder, name), "rb").read())
open(path, "wb").write((json.dumps(sources, indent=1, sort_keys=True) + "\n").encode())
