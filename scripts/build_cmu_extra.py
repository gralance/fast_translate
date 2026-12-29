#!/usr/bin/env python3
"""Pronunciations from the full CMU Pronouncing Dictionary (BSD) that dict.json lacks.

dict.json only keeps CMU entries for ECDICT words; names and rarer words (North, Britain,
organism's...) were missing. Output: extension/data/cmu-extra.json  { word: "ARPABET" }
Usage: python build_cmu_extra.py cmudict.dict extension/data/dict.json extension/data/cmu-extra.json
"""
import json, re, sys

cmu_path, dict_path, out_path = sys.argv[1:4]
have = json.load(open(dict_path, encoding="utf-8"))["p"]
word_re = re.compile(r"^[a-z][a-z']*$")
extra = {}
with open(cmu_path, encoding="utf-8") as f:
    for line in f:
        line = line.split("#")[0].strip()
        if not line:
            continue
        w, ph = line.split(" ", 1)
        if "(" in w or not word_re.match(w) or w in have or w in extra:
            continue  # first variant only
        extra[w] = ph.strip()
json.dump(extra, open(out_path, "w", encoding="utf-8"), separators=(",", ":"))
print(f"extra={len(extra)}")
