#!/usr/bin/env python3
"""Build the offline dictionary bundled with the extension.

Inputs : ECDICT csv (MIT) + CMU Pronouncing Dictionary (BSD)
Output : extension/data/dict.json
  {
    "w": { word: [rank, pos, zh_hant, tags, ipa_fallback] },
    "p": { word: "ARPABET PHONES" },          # US pronunciation (CMUdict, first variant)
    "f": { inflected_form: lemma }
  }
Usage: python build_dict.py ecdict.csv cmudict.dict out.json
Needs: pip install opencc-python-reimplemented
"""
import csv, json, re, sys
from opencc import OpenCC

ecdict_path, cmu_path, out_path = sys.argv[1:4]
cc = OpenCC("s2twp")
MAX_WORDS = 60000
word_re = re.compile(r"^[a-z][a-z'\-]*$")

rows = []
csv.field_size_limit(10**9)
with open(ecdict_path, encoding="utf-8") as f:
    for r in csv.DictReader(f):
        w = r["word"]
        if not word_re.match(w):
            continue
        ranks = [int(x) for x in (r["bnc"], r["frq"]) if x and x.isdigit() and int(x) > 0]
        rank = min(ranks) if ranks else 0
        if not rank and not r["tag"] and not r["collins"]:
            continue
        rows.append((rank or 10**6, w, r))

rows.sort(key=lambda x: x[0])
rows = rows[:MAX_WORDS]

def short_zh(t):
    lines = [l for l in t.replace("\\n", "\n").split("\n") if l and not l.startswith("[网络]")]
    s = "；".join(lines[:2])
    return cc.convert(s[:80])

words, forms = {}, {}
for rank, w, r in rows:
    tags = r["tag"].replace("zk", "").replace("gk", "").split()
    words[w] = [rank if rank < 10**6 else 0, r["pos"][:20], short_zh(r["translation"]), " ".join(tags), r["phonetic"]]
    for part in (r["exchange"] or "").split("/"):
        if ":" in part:
            k, v = part.split(":", 1)
            if k in ("p", "d", "i", "3", "s", "r", "t") and word_re.match(v) and v not in words:
                forms[v] = w

need = set(words) | set(forms)
pron = {}
with open(cmu_path, encoding="utf-8") as f:
    for line in f:
        line = line.split("#")[0].strip()
        if not line:
            continue
        w, ph = line.split(" ", 1)
        if "(" in w:
            continue  # keep first variant only
        if w in need or len(w) <= 4:  # words we can encounter + short function words (I, it's...)
            pron[w] = ph

json.dump({"w": words, "p": pron, "f": forms}, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(f"words={len(words)} forms={len(forms)} pron={len(pron)}")
