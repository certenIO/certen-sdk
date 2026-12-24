"""The oracle of fuzz.mjs: one JSON object a line in, one answer a line out. It is tools/zkev/bn254.py and nothing else."""
import json, os, sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "zkev"))
import bn254  # noqa: E402

h = bytes.fromhex
w = lambda n: "%064x" % n


def point(f, b):
    try:
        p = f(b)
    except ValueError:
        return "refused"
    if p is None:
        return "00" * len(b)
    return w(p[0]) + w(p[1]) if f is bn254._g1 else w(p[0][1]) + w(p[0][0]) + w(p[1][1]) + w(p[1][0])


for line in sys.stdin:
    x = json.loads(line)
    if x["op"] in ("g1", "g2"):
        print(point(bn254._g1 if x["op"] == "g1" else bn254._g2, h(x["data"])), flush=True)
    else:
        f = bn254.check_a if x["op"] == "proofA" else bn254.check_b
        print(f(h(x["program"]), h(x["values"]), h(x["data"])) or "taken", flush=True)
