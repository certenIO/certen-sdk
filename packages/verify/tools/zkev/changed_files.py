#!/usr/bin/env python3
"""Files that no vector has, with the whole answer of the reference, for another implementation to repeat: the changed files and the mixtures of the two
attack tests of test_zkev.py, and the random histories of an Adiri kernel. Offline. About ten minutes.

usage: python changed_files.py OUT.jsonl.gz [every]      every: of the mixtures and histories one in so many is written (default 8)
Then: node changed_files.mjs OUT.jsonl.gz
"""
import gzip, json, os, sys, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_zkev as t  # noqa: E402
from zkev_lib import sha256, tohex  # noqa: E402

ref = t.ref


def main(path, every):
    out, seen, count = gzip.open(path, "wt", compresslevel=3), set(), {}
    real, ends = ref.verify, ref.judge_ends
    keep = {"part": None, "all": False}

    def note(key, x):
        h = sha256(key)
        if h in seen or not keep["all"] and h[0] % every:
            return
        seen.add(h)
        count[keep["part"]] = count.get(keep["part"], 0) + 1
        out.write(json.dumps(x, separators=(",", ":")) + "\n")

    def verify(raw, lst, trusted=(), *a, **kw):
        r = real(raw, lst, trusted, *a, **kw)
        assert lst is t.TWO and not a and not kw
        trusted = [[str(c), tohex(h)] for c, h in trusted]
        note(raw + json.dumps(trusted).encode(), {"part": keep["part"], "raw": raw.decode(), "trusted": trusted, "answer": r})
        return r

    def judge_ends(v):
        r = ends(v)
        note(json.dumps(v).encode(), {"part": keep["part"], "ends": v, "answer": r})
        return r
    ref.verify, ref.judge_ends = verify, judge_ends
    for part, name, whole in (("changed", "Attack3EveryPlace.test_a_change_anywhere_is_noticed", True), ("histories", "AdiriEpochs.test_one_block_in_every_history", False),
                              ("mixtures", "Attack2Mixtures.test_no_mixture_of_two_true_files_says_anything_false", False)):
        keep.update(part=part, all=whole)
        r = unittest.TextTestRunner(verbosity=0).run(unittest.defaultTestLoader.loadTestsFromName(name, t))
        assert r.wasSuccessful()
    out.close()
    print(count)


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 8)
