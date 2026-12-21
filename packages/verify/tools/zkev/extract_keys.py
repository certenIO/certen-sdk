#!/usr/bin/env python3
"""Writes keys.json from the vendored Solidity verifiers. No constant is typed here.
usage: python -I extract_keys.py <folder contracts/vendor-verifiers> <out keys.json>"""
import hashlib, json, re, sys
src, out = sys.argv[1], sys.argv[2]
FILES = ["sp1/v6.1.0/SP1VerifierGroth16.sol", "sp1/v6.1.0/Groth16Verifier.sol", "risc0/groth16/Groth16Verifier.sol",
         "risc0/groth16/ControlID.sol", "risc0/IRiscZeroVerifier.sol"]
raw = {f: open(src + "/" + f, "rb").read() for f in FILES}
text = {f: raw[f].decode("utf-8") for f in FILES}


def const(f, name):
    m = re.findall(r"constant\s+" + name + r"\s*=\s*(?:hex\")?([0-9a-fA-Fx]+)\"?;", text[f])
    assert len(m) == 1, (f, name, m)
    return m[0]


s, r = FILES[1], FILES[2]
P = int(const(s, "P"), 16)
assert P == int(const(r, "q"))
neg = lambda v: str((P - int(v)) % P)
def sp1_g2(n):  # stored negated: undo it. Order here: x.c0, x.c1, y.c0, y.c1
    return [const(s, n + "_NEG_X_0"), const(s, n + "_NEG_X_1"), neg(const(s, n + "_NEG_Y_0")), neg(const(s, n + "_NEG_Y_1"))]
def r0_g2(n):   # suffix 1 is the imaginary part
    return [const(r, n + "x2"), const(r, n + "x1"), const(r, n + "y2"), const(r, n + "y1")]
hash_after = lambda f, pat: re.search(pat + r"[^;]*?0x([0-9a-f]{64})", text[f], re.S).group(1)
keys = {
    "sources": {f: hashlib.sha256(raw[f]).hexdigest() for f in FILES},
    "sp1": {"verifierHash": hash_after(FILES[0], r"function VERIFIER_HASH"), "vkRoot": hash_after(FILES[0], r"function VK_ROOT"),
            "alpha": [const(s, "ALPHA_X"), const(s, "ALPHA_Y")], "beta": sp1_g2("BETA"), "gamma": sp1_g2("GAMMA"), "delta": sp1_g2("DELTA"),
            "ic": [[const(s, "CONSTANT_X"), const(s, "CONSTANT_Y")]] + [[const(s, "PUB_%d_X" % i), const(s, "PUB_%d_Y" % i)] for i in range(5)]},
    "risc0": {"controlRoot": const(FILES[3], "CONTROL_ROOT"), "bn254ControlId": const(FILES[3], "BN254_CONTROL_ID"),
              "postState": hash_after(FILES[4], r"SYSTEM_STATE_ZERO_DIGEST"),
              "alpha": [const(r, "alphax"), const(r, "alphay")], "beta": r0_g2("beta"), "gamma": r0_g2("gamma"), "delta": r0_g2("delta"),
              "ic": [[const(r, "IC%dx" % i), const(r, "IC%dy" % i)] for i in range(6)]},
}
open(out, "w", newline="\n").write(json.dumps(keys, indent=1, sort_keys=True) + "\n")
