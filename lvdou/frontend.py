"""拼音串 -> 模型输入。训练与推理必须使用同一套约定。

韵律边界 brk：3 = 句中停顿，4 = 句末，5 = 没有标注。
标注里的 0/1/2 只在训练时出现，推理时一律用 5。"""
import re
import numpy as np
from .phonemes import SYM2ID, ID_BOS, ID_EOS, ID_PAU, ID_Q, ID_EX, split_pinyin_syllable

UNK = 5


def hide_breaks(brk):
    """把推理时拿不到的 0..2 级换成“没有标注”。"""
    return np.where((brk >= 3), brk, UNK)


def reading_to_input(text):
    ids, tones, brk, end = [ID_BOS], [0], [UNK], None
    s = re.sub(r"[，,、。.;；：:_]+", " _ ", text.strip())
    s = re.sub(r"([？?！!])", r" \1 ", s).replace("？", "?").replace("！", "!")
    start = 0
    def pause():
        nonlocal end
        if ids[-1] in (ID_BOS, ID_PAU):
            return
        for i in range(start, len(brk)):
            brk[i] = 3
        ids.append(ID_PAU); tones.append(0); brk.append(3)
    for t in s.split():
        if t in "_?!":
            end = {"?": ID_Q, "!": ID_EX}.get(t)
            pause()
            continue
        m = re.fullmatch(r"([a-zA-ZüÜ:]+)([1-5]?)", t)
        if not m:
            continue
        b, tone = m[1].lower(), int(m[2] or 5)
        er = len(b) > 2 and b.endswith("r")
        ini, fin = split_pinyin_syllable(b[:-1] if er else b)
        if fin is None:
            continue
        end, start = None, len(ids)
        for p in (ini, fin):
            if p is not None:
                ids.append(SYM2ID[p]); tones.append(tone); brk.append(UNK)
        if er:
            ids.append(SYM2ID["er"]); tones.append(5); brk.append(UNK)
    if ids[-1] == ID_PAU:
        ids.pop(); tones.pop(); brk.pop()
    for i in range(start, len(brk)):
        brk[i] = 4
    for p in ([end] if end else []) + [ID_EOS]:
        ids.append(p); tones.append(0); brk.append(4)
    return [np.array(a, np.int64) for a in (ids, tones, brk)]
