"""推理前端与训练缓存逐句对照：去掉 <sp> 与停顿后，音素和声调必须一致。"""
import json, sys, numpy as np
sys.path.insert(0, ".")
from lvdou.data import Corpus
from lvdou.frontend import reading_to_input, hide_breaks
from lvdou.phonemes import ID_SP, ID_PAU, SYMBOLS
C = Corpus(); R = {int(j["id"]): j for j in map(json.loads, open("../芝麻tts/data/bznsyp_corpus.jsonl"))}
bad = brk = n = 0
for i, u in enumerate(C.m["uid"]):
    j = R.get(int(u))
    if j is None: continue
    x = C.utt(i, raw=True); a, t, b = reading_to_input(j["reading"]); n += 1
    k = ~np.isin(x["ids"], (ID_SP, ID_PAU)); q = ~np.isin(a, (ID_SP, ID_PAU))
    if a[q].tolist() != x["ids"][k].tolist() or t[q].tolist() != x["tones"][k].tolist():
        bad += 1
        if bad < 9: print(u, j["reading"], [SYMBOLS[z] for z in a], [SYMBOLS[z] for z in x["ids"]])
    else: brk += int((b[q][1:] != hide_breaks(x["brk"][k])[1:]).any())
print("句数", n, "音素或声调不同", bad, "停顿级别不同", brk)
