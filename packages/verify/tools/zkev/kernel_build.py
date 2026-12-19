#!/usr/bin/env python3
"""Writes kernel-build.json from the forge output of CertenKernel and checks it against the recorded deployment.

usage: python kernel_build.py <out/CertenKernel.sol/CertenKernel.json> <testnet_kernel_deployment.json> <deployment record> <source commit> <settings> <out>

The creation hash must be the one the deployment record names, and the runtime code with the two account ids of that deployed
kernel put in must hash to the runtime hash recorded on every chain. So the template and its offsets are right.
"""
import json, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from zkev_lib import keccak, sha256, tohex, unhex  # noqa: E402

artifact, dep, record, commit, settings, out = sys.argv[1:7]
art, dep, record = [json.load(open(p, encoding="utf-8")) for p in (artifact, dep, record)]
creation, runtime = unhex(art["bytecode"]["object"]), bytearray(unhex(art["deployedBytecode"]["object"]))
assert tohex(keccak(creation)) == dep["creationHash"], "creation code is not the released one"
refs = [sorted(x["start"] for x in v) for _, v in sorted(art["deployedBytecode"]["immutableReferences"].items(), key=lambda kv: int(kv[0]))]
assert len(refs) == 2 and all(x["length"] == 32 for v in art["deployedBytecode"]["immutableReferences"].values() for x in v)
account_id = lambda url: sha256(url[6:].encode())
hashes = {c["runtimeHash"] for c in dep["chains"].values()}
found = []
for principal, control in (refs, refs[::-1]):
    code = bytearray(runtime)
    for offsets, url in ((principal, dep["principal"]), (control, dep["control"])):
        for o in offsets:
            assert code[o:o + 32] == bytes(32)
            code[o:o + 32] = account_id(url)
    if {tohex(keccak(bytes(code)))} == hashes:
        found.append((principal, control))
assert len(found) == 1, "the runtime code does not match the deployed kernel"
open(out, "w", newline="\n").write(json.dumps({
    "controlHashOffsets": found[0][1], "creationCode": tohex(creation), "creationHash": tohex(keccak(creation)),
    "deployer": record["create2Proxy"].lower(), "principalHashOffsets": found[0][0], "runtimeCode": tohex(bytes(runtime)),
    "salt": dep.get("salt", tohex(bytes(32))), "source": {"commit": commit, "path": "kernel-spec/src/CertenKernel.sol", "settings": settings},
}, indent=1, sort_keys=True) + "\n")
print("kernel build", tohex(keccak(creation)), "offsets", found[0])
