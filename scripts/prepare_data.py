#!/usr/bin/env python3
"""把 corpus/（标贝 BZNSYP）处理成 docs/design.md 约定的 cache/。

  .venv/bin/python scripts/prepare_data.py                      # 全量，8 进程
  .venv/bin/python scripts/prepare_data.py --limit 50 --out DIR # 小规模试跑
  .venv/bin/python scripts/prepare_data.py --check              # 只检查已有的 cache

字段含义、对芝麻提取脚本的修正，以及 brk 的训练/推理对应关系见 docs/data.md。
"""
from __future__ import annotations

import os

for _k in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
    os.environ.setdefault(_k, "1")

import argparse
import re
import sys
import time
import warnings
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy import signal

warnings.filterwarnings("ignore", message=".*pkg_resources.*")
import pyworld as pw  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from lvdou.phonemes import (  # noqa: E402
    BREAK_IDS, FINAL_IDS, ID_BOS, ID_EOS, ID_EX, ID_PAU, ID_Q, ID_SP,
    INITIAL_IDS, SYM2ID, SYMBOLS, VOICED_INITIAL_IDS,
)

SR, HOP = 24000, 256
SR_IN = 48000
EDGE_SIL = 8                    # 首尾静音最多保留的帧数（约 85 ms）
PAU_MIN = 6                     # 非 #3/#4 处的停顿达到该帧数记为 "_"，否则记为 "<sp>"
F0_FLOOR, F0_CEIL = 70.0, 600.0 # harvest 搜索范围
F0_MIN, F0_MAX = 80.0, 560.0    # 清理后允许的范围
TARGET_RMS = 10 ** (-23 / 20)   # 浊音帧的 RMS（相对满刻度）
PEAK_MAX = 0.98
VAL, TEST = (9801, 9900), (9901, 10000)

# 48k -> 24k 抗混叠：线性相位 FIR，11.3 kHz 内平坦，12 kHz 起衰减约 120 dB。
_N, _B = signal.kaiserord(120.0, (12000 - 11300) / (SR_IN / 2))
AA_FIR = signal.firwin(_N | 1, (11300 + 12000) / 2, window=("kaiser", _B), fs=SR_IN)
VUV_SOS = signal.butter(4, [60, 1200], "bandpass", fs=SR, output="sos")

FINAL_MAP = {
    "ii": "ix", "iii": "iy", "io": "uo",
    "ng": "en",   # 全库只有 005107 的“恩”，标注把 en 写成了 ng
}


class Skip(Exception):
    """该句不能使用，附带原因。"""


# ---------------------------------------------------------------- 标注解析

def parse_interval(path: Path) -> list[tuple[float, float, str]]:
    """读取短格式 TextGrid 的唯一一层，返回 [(起, 止, 标签)]。"""
    ln = [s.strip() for s in path.read_text("utf-8", errors="replace").splitlines() if s.strip()]
    at = [i for i, s in enumerate(ln) if s == '"IntervalTier"']
    if len(at) != 1:
        raise Skip("interval 层数不是 1")
    n, body = int(ln[at[0] + 4]), ln[at[0] + 5:]
    if len(body) != 3 * n:
        raise Skip("interval 条数不符")
    return [(float(body[3 * i]), float(body[3 * i + 1]), body[3 * i + 2].strip('"').strip())
            for i in range(n)]


def is_erhua(syl: str) -> bool:
    b = syl.rstrip("012345")
    return b.endswith("r") and b != "er"


def parse_prosody(path: Path) -> dict[str, tuple[str, list[str]]]:
    ln = path.read_text("utf-8-sig").splitlines()
    out = {}
    for i in range(0, len(ln) - 1, 2):
        uid, text = ln[i].split("\t", 1)
        out[uid.strip()] = (text.strip(), ln[i + 1].split())
    return out


def syllable_breaks(text: str, syls: list[str]) -> tuple[list[int], str]:
    """每个拼音音节之后的 #0..#4，以及句末标点（'?'、'!' 或 ''）。"""
    brk: list[int] = []
    tail = ""                         # 最后一个音节之后的标点
    merged = False                    # 当前音节是否已经吸收过“儿”
    for m in re.finditer(r"#(\d)|(.)", text):
        if m[1]:
            if brk:
                brk[-1] = max(brk[-1], min(int(m[1]), 4))
            continue
        ch = m[2]
        if "\u4e00" <= ch <= "\u9fff" or ch.isalnum():
            if ch == "儿" and brk and not merged and is_erhua(syls[min(len(brk), len(syls)) - 1]):
                merged = True         # “气儿”只有一个音节 qir4
                continue
            brk.append(0)
            merged, tail = False, ""
        else:
            tail += ch
    if len(brk) != len(syls):
        raise Skip("汉字数与拼音数不符")
    return brk, "?" if re.search("[？?]", tail) else "!" if re.search("[！!]", tail) else ""


def map_phone(lab: str) -> tuple[str, int, bool]:
    """BZNSYP 标签 -> (符号, 声调, 是否儿化)。声母声调为 0。"""
    if lab in SYM2ID and SYM2ID[lab] in INITIAL_IDS:
        return lab, 0, False
    m = re.fullmatch(r"([a-z]+)([1-5])", lab)
    if not m:
        raise Skip(f"未知音素 {lab}")
    s, tone = m[1], int(m[2])
    erhua = s.endswith("r") and s != "er"
    if erhua:
        s = s[:-1]
    s = FINAL_MAP.get(s, s)
    if s not in SYM2ID or SYM2ID[s] not in FINAL_IDS:
        raise Skip(f"未知音素 {lab}")
    return s, tone, erhua


def frame_bounds(times: np.ndarray, n_frames: int) -> np.ndarray:
    """把边界时间取整到帧，保证每个音素至少 1 帧，累计误差不外溢。"""
    x = np.minimum(times * SR / HOP, n_frames)
    b = np.rint(x).astype(int)
    for i in range(1, len(b) - 1):
        if b[i] <= b[i - 1]:
            can_left = i >= 2 and b[i - 1] - b[i - 2] >= 2
            if can_left and x[i - 1] - (b[i - 1] - 1) < (b[i - 1] + 1) - x[i]:
                b[i - 1] -= 1
            b[i] = max(b[i], b[i - 1] + 1)
    b[-1] = max(b[-1], b[-2] + 1)
    if b[0] < 0 or b[-1] > n_frames or np.any(np.diff(b) < 1):
        raise Skip("标注与音频长度不符")
    return b


def build_labels(iv, syls, brk_syl, punct, n_frames, shift):
    """返回 ids, tones, d, brk 和裁剪后的起始帧。"""
    if iv[0][2] != "sil" or iv[-1][2] != "sil":
        raise Skip("首尾不是 sil")
    times = np.array([iv[0][0]] + [x[1] for x in iv]) - shift
    times[0] = 0.0
    b = frame_bounds(times, n_frames)
    d0 = np.diff(b)
    head, tail = min(d0[0], EDGE_SIL), min(d0[-1], EDGE_SIL)

    seq = [(ID_BOS, 0, int(head), 0)]
    k = -1                            # 当前音节序号
    onset = False                     # 上一个音素是声母，正在等韵母
    for (_, _, lab), n in zip(iv[1:-1], d0[1:-1]):
        n = int(n)
        if lab in ("sp1", "sp", "sil"):
            if onset or k < 0:
                raise Skip("停顿出现在音节内部或句首")
            lv = brk_syl[k]
            seq.append((ID_PAU if lv >= 3 or n >= PAU_MIN else ID_SP, 0, n, lv))
            continue
        sym, tone, erhua = map_phone(lab)
        sid = SYM2ID[sym]
        if not onset:
            k += 1
            if k >= len(syls):
                raise Skip("音素层音节数与拼音数不符")
        lv, want = brk_syl[k], int(syls[k][-1])
        if sid in INITIAL_IDS:
            if onset:
                raise Skip("声母后没有韵母")
            seq.append((sid, want, n, lv))
            onset = True
            continue
        if tone != want:
            raise Skip("音素层声调与拼音不符")
        if onset and sym == "i":      # 三处“刺儿”（cir2）的标签写成 ir2，应为舌尖元音
            ini = SYMBOLS[seq[-1][0]]
            sid = SYM2ID["ix" if ini in ("z", "c", "s") else
                         "iy" if ini in ("zh", "ch", "sh", "r") else "i"]
        onset = False
        if erhua and n >= 4:          # huar1 -> h ua1 er5；lvdou/phonemes.py 遇到 huar1 目前会丢掉 er5
            r = max(1, round(n * 0.4))
            seq += [(sid, tone, n - r, lv), (SYM2ID["er"], 5, r, lv)]
        else:
            seq.append((sid, tone, n, lv))
    if onset or k != len(syls) - 1:
        raise Skip("音素层音节数与拼音数不符")

    last = brk_syl[-1]
    if punct and tail >= 2:           # 问号/叹号与 <eos> 平分句末静音
        seq.append((ID_Q if punct == "?" else ID_EX, 0, int(tail // 2), last))
        tail -= tail // 2
    seq.append((ID_EOS, 0, int(tail), last))
    ids, tones, d, brk = (np.array(c) for c in zip(*seq))
    return ids, tones, d, brk, int(d0[0] - head)


# ---------------------------------------------------------------- 基频

def periodicity(xb: np.ndarray, f0: np.ndarray) -> np.ndarray:
    """以帧中心为界，前后各 1.5 个周期（错开一个周期）的归一化互相关。"""
    out = np.zeros(len(f0))
    pad = 1200
    y = np.pad(xb, pad)
    for t in np.flatnonzero(f0 > 0):
        T = SR / f0[t]
        w = int(1.5 * T)
        c = pad + t * HOP + HOP // 2
        a0 = c - int(round((w + T) / 2))
        best = 0.0
        a = y[a0:a0 + w]
        ea = a @ a
        for lag in range(int(T * 0.97), int(np.ceil(T * 1.03)) + 1):
            q = y[a0 + lag:a0 + lag + w]
            best = max(best, (a @ q) / np.sqrt(ea * (q @ q) + 1e-12))
        out[t] = best
    return out


def runs(mask: np.ndarray):
    e = np.flatnonzero(np.diff(np.r_[0, mask.astype(np.int8), 0]))
    return list(zip(e[::2], e[1::2]))


def extract_f0(x: np.ndarray, n: int, sonorant: np.ndarray) -> tuple[np.ndarray, dict]:
    """x 恰为 n*HOP 个样本；sonorant 标出韵母和浊声母的帧。返回每帧中心处的 F0（清音为 0）。"""
    # pyworld 的第 t 帧位于样本 256t，前移半帧后对应 256t+128，即该帧中心。
    y = np.pad(x, (0, HOP * 2))[HOP // 2:]
    ms = HOP / SR * 1000
    # harvest 音高最准，但偶尔会漏掉整段清楚的浊音（000323 的前半句），而且换一个搜索
    # 下限就能找回来；所以换一组参数和 dio 依次补漏，补进来的帧同样要过下面的筛选。
    f = np.zeros(n)
    for track, kw in ((pw.harvest, dict(f0_floor=F0_FLOOR, f0_ceil=F0_CEIL)),
                      (pw.harvest, dict(f0_floor=90.0, f0_ceil=500.0)),
                      (pw.dio, dict(f0_floor=F0_FLOOR, f0_ceil=F0_CEIL, allowed_range=0.2))):
        if kw["f0_floor"] == 90.0 and ((f == 0) & sonorant).sum() < 6:
            continue                  # harvest 很慢，只在确实漏了一段时重跑
        g, tm = track(y, SR, frame_period=ms, **kw)
        g = pw.stonemask(y, g, tm, SR)[:n]
        f = np.where(f > 0, f, g)
    st = Counter(raw=int((f > 0).sum()))
    if (f > 0).sum() < 5:
        raise Skip("几乎没有浊音")
    xb = signal.sosfiltfilt(VUV_SOS, x)
    fr = xb.reshape(n, HOP)
    db = 10 * np.log10((fr ** 2).mean(1) + 1e-12)
    loud = np.percentile(db[f > 0], 90)

    # 1) 倍频/半频：与前后约 0.25 秒的中位数比较，并要求波形支持修正后的周期。
    #    真实周期的两倍也是周期，所以降八度必须明显更好，升八度只需不变差。
    lf = np.where(f > 0, np.log2(np.maximum(f, 1)), np.nan)
    med_all = np.nanmedian(lf)
    ref = np.full(n, med_all)
    for t in np.flatnonzero(f > 0):
        w = lf[max(0, t - 24):t + 25]
        w = w[~np.isnan(w)]
        ref[t] = np.median(w) if len(w) >= 12 else med_all
    per = periodicity(xb, f)
    for sgn in (-1, 1):
        cand = f * 2.0 ** sgn
        sel = (f > 0) & (np.abs(lf + sgn - ref) < 0.35) & (np.abs(lf - ref) > 0.65)
        sel &= (cand > F0_MIN) & (cand < F0_MAX)
        if sel.any():
            pc = periodicity(xb, np.where(sel, cand, 0))
            sel &= pc > per + (0.10 if sgn < 0 else -0.05)
            f[sel], per[sel] = cand[sel], pc[sel]
            st["octave"] += int(sel.sum())

    # 2) 清浊：harvest 会把浊音延伸到清辅音里，用周期性和能量收回来（带滞回）。
    strong = (per > 0.80) & (db > loud - 28)
    weak = (f > 0) & (per > 0.60) & (db > loud - 35)
    # 三声、四声尾部的嘎裂声周期不匀，但仍是浊音：在韵母和浊声母里放宽周期性要求。
    near = np.maximum(per, np.maximum(np.r_[per[1:], 0], np.r_[0, per[:-1]]))
    weak |= (f > 0) & sonorant & (near > 0.40) & (db > loud - 25)
    v = np.zeros(n, bool)
    for a, b in runs(weak):
        if strong[a:b].any():
            v[a:b] = True
    st["devoiced"] = int(((f > 0) & ~v).sum())

    # 3) 孤立跳变：在跳变处切开，太短的碎片丢掉。
    lf = np.log2(np.maximum(f, 1))
    v &= (f > F0_MIN) & (f < F0_MAX)
    seg = []
    # 段两端各最多 4 帧：周期性差又急变的是辅音里的假值（周期性好的急降是真的四声）。
    poor = (per < 0.90) & ~(sonorant & (per > 0.60))
    for a, b in runs(v):
        for _ in range(4):
            if b - a > 6 and poor[a] and abs(lf[a + 1] - lf[a]) > 0.08:
                v[a] = False
                a += 1
        for _ in range(4):
            if b - a > 6 and poor[b - 1] and abs(lf[b - 1] - lf[b - 2]) > 0.08:
                b -= 1
                v[b] = False
    for a, b in runs(v):
        jump = np.abs(np.diff(lf[a:b]))
        bad = np.minimum(per[a:b - 1], per[a + 1:b]) < 0.85
        cut = [a, *(a + 1 + np.flatnonzero((jump > 0.45) | (jump > 0.25) & bad)), b]
        seg += list(zip(cut[:-1], cut[1:]))
    for a, b in seg:
        if b - a < 3 or (b - a < 6 and per[a:b].mean() < 0.85 and abs(np.median(lf[a:b]) - ref[a:b].mean()) > 0.7):
            v[a:b] = False
            st["glitch"] += int(b - a)

    # 4) 补上浊音段内 1~3 帧的小洞（两侧音高接近且能量没有掉下去）。
    for a, b in runs(~v):
        if a > 0 and b < n and b - a <= 3 and abs(lf[b] - lf[a - 1]) < 0.3 \
                and db[a:b].min() > loud - 30:
            lf[a:b] = np.interp(np.arange(a, b), [a - 1, b], [lf[a - 1], lf[b]])
            v[a:b] = True
            st["filled"] += int(b - a)
    return np.where(v, 2.0 ** lf, 0).astype(np.float32), st


# ---------------------------------------------------------------- 单句

def process(task):
    uid, corpus, text, syls = task
    try:
        x, sr = sf.read(Path(corpus) / "Wave" / f"{uid}.wav", dtype="float64")
        if sr != SR_IN or x.ndim != 1:
            raise Skip("不是 48 kHz 单声道")
        iv = parse_interval(Path(corpus) / "PhoneLabeling" / f"{uid}.interval")
        brk_syl, punct = syllable_breaks(text, syls)
        # 000611 的音频头部被剪过，标注没有同步：按结尾对齐。
        # 标注只是末尾静音偏长时（000662）不用平移，越界部分截掉即可。
        dur = len(x) / sr
        shift = iv[-1][1] - dur if iv[-1][0] > dur else 0.0
        x = signal.resample_poly(x - x.mean(), 1, SR_IN // SR, window=AA_FIR)
        ids, tones, d, brk, f_start = build_labels(
            iv, syls, brk_syl, punct, len(x) // HOP, shift)
        n = int(d.sum())
        x = x[f_start * HOP:(f_start + n) * HOP]
        son = np.repeat(np.isin(ids, list(FINAL_IDS | VOICED_INITIAL_IDS)), d)
        f0, st = extract_f0(x, n, son)
        if (f0 > 0).sum() < 10:
            raise Skip("几乎没有浊音")
        rms = np.sqrt((x.reshape(n, HOP)[f0 > 0] ** 2).mean())
        gain = TARGET_RMS / rms
        peak = np.abs(x).max()
        if gain * peak > PEAK_MAX:
            gain = PEAK_MAX / peak
            st["peak_limited"] = 1
        w = np.rint(x * gain * 32767).astype(np.int16)
        info = dict(st, gain_db=20 * np.log10(gain), peak=peak * gain, shift=shift)
        return uid, (w, ids, tones, d, brk, f0), info
    except Skip as e:
        return uid, None, str(e)
    except Exception as e:  # noqa: BLE001  单句失败不应中断全量任务，但要如实报告
        return uid, None, f"{type(e).__name__}: {e}"


def build(args):
    corpus = ROOT / "corpus"
    pros = parse_prosody(next((corpus / "ProsodyLabeling").glob("*.txt")))
    tasks = [(u, str(corpus), *pros[u]) for u in sorted(pros)]
    if args.uids:
        want = set(args.uids.split(","))
        tasks = [t for t in tasks if t[0] in want]
    elif args.limit:
        tasks = [tasks[i] for i in np.linspace(0, len(tasks) - 1, args.limit).astype(int)]
    args.out.mkdir(parents=True, exist_ok=True)
    tmp_w, tmp_m = args.out / "wav.i16.tmp", args.out / "meta.tmp.npz"
    t0 = time.time()
    uids, foff, poff, skipped, infos = [], [0], [0], [], []
    cols = [[] for _ in range(5)]
    with open(tmp_w, "wb") as fw, ProcessPoolExecutor(args.workers) as ex:
        for i, (uid, r, info) in enumerate(ex.map(process, tasks, chunksize=8), 1):
            if r is None:
                skipped.append((uid, info))
            else:
                r[0].tofile(fw)
                for c, a in zip(cols, r[1:]):
                    c.append(a)
                uids.append(int(uid))
                foff.append(foff[-1] + len(r[5]))
                poff.append(poff[-1] + len(r[1]))
                infos.append(info)
            if i % 1000 == 0 or i == len(tasks):
                print(f"{i}/{len(tasks)}  {time.time() - t0:.0f}s  跳过 {len(skipped)}", flush=True)
    ids, tones, d, brk, f0 = (np.concatenate(c) for c in cols)
    np.savez(tmp_m, uid=np.array(uids, np.int32), f_off=np.array(foff, np.int64),
             p_off=np.array(poff, np.int64), ids=ids.astype(np.int16),
             tones=tones.astype(np.int8), d=d.astype(np.int16),
             brk=brk.astype(np.int8), f0=f0.astype(np.float32))
    tmp_w.replace(args.out / "wav.i16")
    tmp_m.replace(args.out / "meta.npz")

    print("跳过:", skipped or "无")
    tot = Counter()
    for i in infos:
        for k in ("raw", "octave", "devoiced", "glitch", "filled", "peak_limited"):
            tot[k] += i.get(k, 0)
    print("F0 清理（帧）:", dict(tot))
    g = np.array([i["gain_db"] for i in infos])
    p = np.array([i["peak"] for i in infos])
    print(f"增益 dB: 均值 {g.mean():.2f} 标准差 {g.std():.2f} 范围 {g.min():.2f}..{g.max():.2f}；"
          f"峰值 p50 {np.median(p):.3f} p99 {np.percentile(p, 99):.3f} 最大 {p.max():.3f}")
    print("平移过标注的句子:", [u for u, i in zip(uids, infos) if i["shift"]])


# ---------------------------------------------------------------- 检查

def check(out: Path):
    m = dict(np.load(out / "meta.npz"))
    uid, fo, po, ids, tones, d, brk, f0 = (
        m[k] for k in ("uid", "f_off", "p_off", "ids", "tones", "d", "brk", "f0"))
    wav = np.memmap(out / "wav.i16", np.int16, "r")
    N = len(uid)
    want = dict(uid="int32", f_off="int64", p_off="int64", ids="int16", tones="int8",
                d="int16", brk="int8", f0="float32")
    assert {k: str(v.dtype) for k, v in m.items()} == want
    assert len(fo) == len(po) == N + 1 and fo[0] == po[0] == 0
    assert np.all(np.diff(uid) > 0) and np.all(np.diff(fo) > 0) and np.all(np.diff(po) > 0)
    assert len(f0) == fo[-1] and len(ids) == len(tones) == len(d) == len(brk) == po[-1]
    assert len(wav) == fo[-1] * HOP
    assert np.array_equal(np.add.reduceat(d.astype(np.int64), po[:-1]), np.diff(fo))
    assert d.min() >= 1 and brk.min() >= 0 and brk.max() <= 4
    assert np.all(ids[po[:-1]] == ID_BOS) and np.all(ids[po[1:] - 1] == ID_EOS)
    assert (ids == ID_BOS).sum() == (ids == ID_EOS).sum() == N
    is_brk = np.isin(ids, list(BREAK_IDS))
    assert np.array_equal(tones == 0, is_brk)
    assert np.all(np.isfinite(f0)) and np.all((f0 == 0) | ((f0 >= F0_MIN) & (f0 <= F0_MAX)))
    print(f"结构检查通过：{N} 句，{fo[-1]} 帧（{fo[-1] * HOP / SR / 3600:.2f} 小时），{po[-1]} 个音素")
    for name, s in (("train", uid < VAL[0]), ("val", (uid >= VAL[0]) & (uid <= VAL[1])),
                    ("test", (uid >= TEST[0]) & (uid <= TEST[1]))):
        print(f"  {name}: {s.sum()} 句，{np.diff(fo)[s].sum() * HOP / SR / 60:.1f} 分钟")

    v = f0 > 0
    q = np.percentile(f0[v], [0.1, 1, 5, 50, 95, 99, 99.9])
    print(f"F0：浊音占 {v.mean():.1%}，均值 {f0[v].mean():.1f}，"
          f"p0.1/1/5/50/95/99/99.9 = {' '.join(f'{a:.0f}' for a in q)}")
    r = np.abs(np.diff(np.log2(np.maximum(f0, 1))))[v[1:] & v[:-1]]
    print(f"  相邻浊音帧跳变 >0.25 八度 {(r > .25).mean():.4%}，>0.5 八度 {(r > .5).mean():.4%}")
    pf = np.repeat(np.arange(len(ids)), d)          # 帧 -> 音素
    fid = ids[pf]
    vc = np.bincount(fid, v, minlength=len(SYMBOLS)) / np.maximum(np.bincount(fid, minlength=len(SYMBOLS)), 1)
    print("各音素浊音帧比例:", " ".join(f"{SYMBOLS[i]}:{vc[i]:.2f}" for i in np.unique(ids)))
    unv = INITIAL_IDS - VOICED_INITIAL_IDS
    for name, s in (("韵母", FINAL_IDS), ("浊声母", VOICED_INITIAL_IDS), ("清声母", unv), ("停顿", BREAK_IDS)):
        k = np.isin(fid, list(s))
        print(f"  {name}: 浊音 {v[k].mean():.1%}")
    # 只看清声母中间的帧，排除边界误差
    end = np.cumsum(d)
    mid = (end - d + d // 2)[np.isin(ids, list(unv))]
    print(f"  清声母中点: 浊音 {v[mid].mean():.1%}")
    mid = (end - d + d // 2)[np.isin(ids, list(FINAL_IDS))]
    print(f"  韵母中点: 浊音 {v[mid].mean():.1%}")
    u_of = np.searchsorted(po, np.flatnonzero(np.isin(ids, list(FINAL_IDS))), "right") - 1
    frac = np.bincount(u_of, v[mid], minlength=N) / np.bincount(u_of, minlength=N)
    print(f"  韵母中点浊音比例低于 85% 的句子 {(frac < .85).sum()} 句，最低:",
          [(int(uid[i]), round(float(frac[i]), 2)) for i in np.argsort(frac)[:5]])
    ft = tones[pf]
    print("  各声调韵母 F0 中位数:", " ".join(
        f"T{t}:{np.median(f0[v & (ft == t) & np.isin(fid, list(FINAL_IDS))]):.0f}" for t in range(1, 6)))

    rms, peak, sil = [], [], []
    for i in range(N):
        w = wav[fo[i] * HOP:fo[i + 1] * HOP].reshape(-1, HOP) / 32767
        e = (w ** 2).mean(1)
        rms.append(10 * np.log10(e[v[fo[i]:fo[i + 1]]].mean()))
        peak.append(np.abs(w).max())
        sil.append(10 * np.log10([e[0] + 1e-12, e[-1] + 1e-12]))
    rms, peak, sil = np.array(rms), np.array(peak), np.array(sil)
    print(f"响度：浊音 RMS {rms.mean():.2f} dBFS，标准差 {rms.std():.3f}，最低 {rms.min():.2f}；"
          f"峰值最大 {peak.max():.3f}，触顶样本 {int((np.abs(wav[:]) >= 32767).sum())}")
    print(f"  首帧/末帧能量中位数 {np.median(sil[:, 0]):.1f}/{np.median(sil[:, 1]):.1f} dBFS，"
          f"p99 {np.percentile(sil[:, 0], 99):.1f}/{np.percentile(sil[:, 1], 99):.1f}")
    print("brk（按音素）:", dict(zip(*(a.tolist() for a in np.unique(brk, return_counts=True)))))
    pb = np.isin(ids, [ID_PAU, ID_SP])
    for i in (ID_PAU, ID_SP):
        s = ids == i
        print(f"  {SYMBOLS[i]}: {s.sum()} 个，brk 分布 {np.bincount(brk[s], minlength=5).tolist()}，"
              f"帧数 p5/50/95 {np.percentile(d[s], [5, 50, 95]).tolist() if s.any() else '-'}")
    assert np.array_equal(brk[pb], brk[np.flatnonzero(pb) - 1])
    print(f"  ?: {(ids == ID_Q).sum()}，!: {(ids == ID_EX).sum()}，d=1 的音素 {(d == 1).sum()} 个，"
          f"最长音素 {d.max()} 帧，句长 {np.diff(fo).min()}..{np.diff(fo).max()} 帧")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=ROOT / "cache")
    ap.add_argument("--limit", type=int, default=0, help="均匀抽取若干句试跑")
    ap.add_argument("--uids", help="只处理这些编号，逗号分隔")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--check", action="store_true", help="只检查，不重新生成")
    args = ap.parse_args()
    if (args.limit or args.uids) and args.out.resolve() == (ROOT / "cache").resolve():
        ap.error("试跑请用 --out 指定别的目录，避免覆盖正式 cache")
    if not args.check:
        build(args)
    check(args.out)


if __name__ == "__main__":
    main()
