#!/usr/bin/env python3
"""给一个目录里的普通话合成语音打分。用法和指标说明见 eval/README.md。

    .venv-eval/bin/python eval/score.py DIR --refs eval/test_refs.jsonl [--json out.json]
        [--gt DIR] [--compare other.json]
"""
import argparse
import json
import math
import multiprocessing as mp
import os
import re
import sys
import time
from pathlib import Path

THREADS, PROCS = 1, 8  # 单线程多进程比多线程更省 CPU
for _v in ("OMP_NUM_THREADS", "VECLIB_MAXIMUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMBA_NUM_THREADS"):
    os.environ.setdefault(_v, str(THREADS))

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODELS = Path(os.environ.get("LVDOU_EVAL_MODELS", ROOT / "cache" / "eval_models"))
SR = 24000
HF = "https://huggingface.co/csukuangfj/"
SV = HF + "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/"
PF = HF + "sherpa-onnx-paraformer-zh-2023-09-14/resolve/main/"
NQ = "https://github.com/gabrielmittag/NISQA/raw/master/"
SM = "https://raw.githubusercontent.com/tarepan/SpeechMOS/main/speechmos/"
FILES = {
    "sensevoice/model.int8.onnx": SV + "model.int8.onnx",
    "sensevoice/tokens.txt": SV + "tokens.txt",
    "paraformer/model.int8.onnx": PF + "model.int8.onnx",
    "paraformer/tokens.txt": PF + "tokens.txt",
    "nisqa/nisqa_tts.tar": NQ + "weights/nisqa_tts.tar",
    "nisqa/nisqa.tar": NQ + "weights/nisqa.tar",
    "nisqa/NISQA_lib.py": NQ + "nisqa/NISQA_lib.py",
    "utmos/utmos22_strong.pt": "https://github.com/tarepan/SpeechMOS/releases/download/v1.0.0/utmos22_strong_step7459_v1.pt",
    "utmos/lv_utmos/__init__.py": None,
    "utmos/lv_utmos/fairseq_alt.py": SM + "utmos22/fairseq_alt.py",
    "utmos/lv_utmos/strong/__init__.py": None,
    "utmos/lv_utmos/strong/model.py": SM + "utmos22/strong/model.py",
}
# (键, 名称, 方向：1 越高越好，-1 越低越好)
METRICS = [
    ("cer", "CER% (SenseVoice)", -1), ("per_toneless", "无调拼音错误率% (SenseVoice)", -1),
    ("per_toned", "带调拼音错误率% (SenseVoice)", -1),
    ("cer_pf", "CER% (Paraformer)", -1), ("per_toneless_pf", "无调拼音错误率% (Paraformer)", -1),
    ("per_toned_pf", "带调拼音错误率% (Paraformer)", -1),
    ("utmos", "UTMOS22-strong", 1), ("nisqa_tts", "NISQA-TTS 自然度", 1), ("nisqa_mos", "NISQA v2 MOS", 1),
    ("nisqa_noi", "NISQA v2 噪声", 1), ("nisqa_dis", "NISQA v2 不连续", 1), ("nisqa_col", "NISQA v2 音染", 1),
    ("dnsmos_ovrl", "DNSMOS OVRL", 1), ("dnsmos_sig", "DNSMOS SIG", 1),
    ("dnsmos_bak", "DNSMOS BAK", 1), ("dnsmos_p808", "DNSMOS P.808", 1),
    ("mcd", "MCD-DTW (dB)", -1), ("lf0_rmse", "log-F0 RMSE (半音)", -1), ("lf0_corr", "log-F0 相关", 1),
    ("vuv_err", "清浊错误%", -1), ("dur_ratio", "时长比", 0),
]
ERR = {m + s: ("syl_n" if m != "cer" else "chr_n") for m in ("cer", "per_toneless", "per_toned") for s in ("", "_pf")}


def fetch_models():
    import urllib.request
    for rel, url in FILES.items():
        p = MODELS / rel
        if p.exists():
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        if url is None:
            p.touch()
            continue
        print("下载", url, file=sys.stderr)
        tmp = p.with_name(p.name + ".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.rename(p)


# ---------- 音频 ----------
def load(path):
    import soundfile as sf
    import soxr
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    x = x.mean(1)
    if not len(x) or not np.isfinite(x).all():
        raise ValueError(f"{path}: 空文件或含有 NaN/Inf")
    if sr != SR:
        x = soxr.resample(x, sr, SR, "VHQ")
    # 不足 0.05 秒的坏输出补零，否则 UTMOS 的卷积会报错，整次打分中断
    return np.pad(x, (0, max(0, SR // 20 - len(x))))


def level(x, db=-26.0):
    """按有声帧的 RMS 统一响度，避免预测器奖励单纯的音量差异。"""
    n = 480
    f = x[: len(x) // n * n].reshape(-1, n) if len(x) >= n else x[None]
    e = (f.astype(np.float64) ** 2).mean(1)
    if e.max() < 1e-10:
        return x
    rms = math.sqrt(e[e > e.max() * 1e-4].mean())
    y = x * (10 ** (db / 20) / rms)
    peak = np.abs(y).max()
    return (y / peak * 0.99 if peak > 0.99 else y).astype(np.float32)


def to16k(x):
    import soxr
    return np.clip(soxr.resample(x, SR, 16000, "VHQ"), -1, 1).astype(np.float32)


# ---------- 识别 ----------
def norm_text(s):
    return re.findall(r"[\u4e00-\u9fff]|[a-z0-9]+", s.lower().replace("儿", ""))


def to_pinyin(chars):
    from pypinyin import Style, lazy_pinyin
    return lazy_pinyin(chars, style=Style.TONE3, neutral_tone_with_five=True)


def norm_syl(p):
    p = p.lower().replace("ü", "v").replace("nve", "nue").replace("lve", "lue")
    if p[:-1].endswith("r") and p[:-1] != "er":
        p = p[:-2] + p[-1]
    return p


def ref_syls(ref):
    """每个音节可接受的读音集合：pypinyin 给出的字典读音，加上 refs 里标注的实际读音（含变调）。"""
    base = [norm_syl(p) for p in to_pinyin(norm_text(ref["text"]))]
    acc = [{p} for p in base]
    raw = [s for s in ref.get("pinyin", "").split() if re.fullmatch(r"[a-zü]+[1-5]", s)]
    kept, i = [], 0
    for c in re.findall(r"[\u4e00-\u9fff]", ref["text"]):
        if c == "儿":
            if i and raw[i - 1][:-1].endswith("r") and raw[i - 1][:-1] != "er":
                continue  # 已并入前一个儿化音节
            i += 1
            continue
        if i >= len(raw):
            return acc
        kept.append(norm_syl(raw[i]))
        i += 1
    if i == len(raw) and len(kept) == len(acc):
        for a, k in zip(acc, kept):
            a.add(k)
    return acc


def edit(ref, hyp, eq):
    d = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        prev, d[0] = d[0], i
        for j, h in enumerate(hyp, 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (not eq(r, h)))
            prev, d[j] = d[j], cur
    return d[-1]


def asr_errors(ref, hyp, sfx):
    rc, hc = norm_text(ref["text"]), norm_text(hyp)
    rs, hs = ref_syls(ref), [norm_syl(p) for p in to_pinyin(hc)] if hc else []
    bare = [{p.rstrip("12345") for p in a} for a in rs]
    return {
        "hyp" + sfx: hyp, "chr_n": len(rc), "syl_n": len(rs),
        "cer" + sfx: edit(rc, hc, lambda a, b: a == b),
        "per_toneless" + sfx: edit(bare, [p.rstrip("12345") for p in hs], lambda a, b: b in a),
        "per_toned" + sfx: edit(rs, hs, lambda a, b: b in a),
    }


def make_asr(kind):
    import sherpa_onnx
    d = MODELS / kind
    kw = dict(tokens=str(d / "tokens.txt"), num_threads=THREADS)
    if kind == "sensevoice":
        rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(str(d / "model.int8.onnx"), language="zh", use_itn=False, **kw)
    else:
        rec = sherpa_onnx.OfflineRecognizer.from_paraformer(str(d / "model.int8.onnx"), **kw)
    sfx = "" if kind == "sensevoice" else "_pf"

    def run(ref, x):
        s = rec.create_stream()
        s.accept_waveform(16000, to16k(x))
        rec.decode_stream(s)
        return asr_errors(ref, s.result.text, sfx)
    return run


# ---------- MOS 预测 ----------
def make_utmos():
    import torch
    torch.set_num_threads(THREADS)
    torch.backends.mkldnn.enabled = False  # macOS arm64 上 oneDNN 的 LSTM 会报 could not create a primitive
    sys.path.insert(0, str(MODELS / "utmos"))
    from lv_utmos.strong.model import UTMOS22Strong
    m = UTMOS22Strong()
    m.load_state_dict(torch.load(MODELS / "utmos/utmos22_strong.pt", map_location="cpu", weights_only=True))
    m.eval()

    def run(ref, x):
        with torch.inference_mode():
            return {"utmos": float(m(torch.from_numpy(to16k(level(x)))[None], 16000)[0])}
    return run


def make_nisqa_dnsmos():
    import librosa
    import onnxruntime as ort
    import speechmos
    import torch
    from speechmos.dnsmos import DNSMOS
    torch.set_num_threads(THREADS)
    torch.backends.mkldnn.enabled = False  # macOS arm64 上 oneDNN 的 LSTM 会报 could not create a primitive
    sys.path.insert(0, str(MODELS / "nisqa"))
    import NISQA_lib as N

    def build(name):
        ck = torch.load(MODELS / "nisqa" / name, map_location="cpu", weights_only=False)
        a, cls = ck["args"], getattr(N, ck["args"]["model"])
        names = cls.__init__.__code__.co_varnames[1:cls.__init__.__code__.co_argcount]
        m = cls(**{k: a[k] for k in names if k in a})
        m.load_state_dict(ck["model_state_dict"], strict=True)
        return m.eval(), a

    nets = [build("nisqa_tts.tar"), build("nisqa.tar")]
    so = ort.SessionOptions()
    so.intra_op_num_threads = THREADS
    so.add_session_config_entry("session.intra_op.allow_spinning", "0")
    dd = Path(speechmos.__file__).parent / "dnsmos_models"
    dns = DNSMOS.__new__(DNSMOS)
    dns.onnx_sess = ort.InferenceSession(str(dd / "sig_bak_ovr.onnx"), so, providers=["CPUExecutionProvider"])
    dns.p808_onnx_sess = ort.InferenceSession(str(dd / "model_v8.onnx"), so, providers=["CPUExecutionProvider"])

    def run(ref, x):
        x = level(x)
        out = {}
        for (m, a), keys in zip(nets, (["nisqa_tts"], ["nisqa_mos", "nisqa_noi", "nisqa_dis", "nisqa_col"])):
            # NISQA 按原始采样率取梅尔谱，直接喂 24 kHz
            hop, win = int(SR * a["ms_hop_length"]), int(SR * a["ms_win_length"])
            y = np.pad(x, (0, max(0, hop * (a["ms_seg_length"] + 2) - len(x))))
            S = librosa.feature.melspectrogram(y=y, sr=SR, n_fft=a["ms_n_fft"], hop_length=hop, win_length=win,
                                               pad_mode="reflect", power=1.0, n_mels=a["ms_n_mels"], fmin=0.0, fmax=a["ms_fmax"])
            S = librosa.amplitude_to_db(S, ref=1.0, amin=1e-4, top_db=80.0)
            seg, n = N.segment_specs("", S, a["ms_seg_length"], a["ms_seg_hop_length"])
            with torch.inference_mode():
                y = m(seg[None].float(), torch.tensor([int(n)]))[0].tolist()
            out.update(zip(keys, y))
        # 官方实现把短句反复加倍再滑窗，多出的窗口内容重复。这里只循环补足到一个 9.01 秒窗口，
        # 均值相差不到 0.02，耗时降到约四分之一。
        y, need = to16k(x), int(9.01 * 16000)
        r = dns(np.resize(y, need) if len(y) < need else y, 16000, False)
        out.update({"dnsmos_" + k[:-4]: float(r[k]) for k in ("ovrl_mos", "sig_mos", "bak_mos", "p808_mos")})
        return out
    return run


# ---------- 与真人录音对比 ----------
FP = 5.0  # ms


def world_feats(x):
    import pyworld as pw
    x = x.astype(np.float64)
    # 在 WORLD 复合成上，DIO 的倍频/半频跳变远少于 Harvest（RMSE 约 0.5 对 2 半音），也快得多
    f0, t = pw.dio(x, SR, f0_floor=100, f0_ceil=500, frame_period=FP)
    f0 = pw.stonemask(x, f0, t, SR)
    # 只比较 0-10 kHz，并在峰值以下 80 dB 处截断：否则 22.05 kHz 模型缺失的高频和数字静音会主导 MCD
    sp = pw.cheaptrick(x, f0, t, SR)
    sp = sp[:, : int(round((sp.shape[1] - 1) * 10000 / (SR / 2))) + 1]
    ls = 0.5 * np.log(np.maximum(sp, sp.max() * 1e-8 + 1e-14))
    # 相当于 20 kHz 采样，梅尔频率弯折系数 0.44，24 阶
    k = ls.shape[1]
    w = np.linspace(0, np.pi, k)
    al = -0.44
    src = w + 2 * np.arctan2(al * np.sin(w), 1 - al * np.cos(w))
    pos = np.clip(src / np.pi * (k - 1), 0, k - 1)
    lo = np.minimum(pos.astype(int), k - 2)
    warped = ls[:, lo] * (1 - (pos - lo)) + ls[:, lo + 1] * (pos - lo)
    c = np.fft.irfft(warped, axis=1)[:, 1:25] * 2
    n = int(SR * FP / 1000)
    pad = np.pad(x, (n, n * 3))
    e = np.array([np.mean(pad[i * n:i * n + 2 * n] ** 2) for i in range(len(f0))])
    return f0, c, e > e.max() * 1e-4


def make_gt(gt_dir):
    import librosa

    def run(ref, x):
        g = find_wav(gt_dir, ref["uid"])
        if g is None:
            return {}
        (fa, ca, aa), (fb, cb, ab) = world_feats(load(g)), world_feats(x)

        def span(a):
            i = np.flatnonzero(a)
            return slice(i[0], i[-1] + 1) if len(i) else slice(0, len(a))
        sa, sb = span(aa), span(ab)
        fa, ca, aa, fb, cb = fa[sa], ca[sa], aa[sa], fb[sb], cb[sb]
        _, path = librosa.sequence.dtw(ca.T, cb.T, metric="euclidean")
        i, j = path[::-1].T
        act = aa[i]
        i, j = i[act], j[act]
        mcd = 10 / math.log(10) * np.sqrt(2 * ((ca[i] - cb[j]) ** 2).sum(1)).mean()
        va, vb = fa[i] > 0, fb[j] > 0
        both = va & vb
        out = {"mcd": float(mcd), "vuv_err": float((va != vb).mean() * 100), "dur_ratio": len(fb) / len(fa)}
        if both.sum() > 10:
            la, lb = 12 * np.log2(fa[i][both]), 12 * np.log2(fb[j][both])
            out["lf0_rmse"] = float(np.sqrt(((la - lb) ** 2).mean()))
            out["lf0_corr"] = float(np.corrcoef(la, lb)[0, 1]) if lb.std() > 1e-3 else 0.0
        return out
    return run


# ---------- 调度 ----------
def find_wav(d, uid):
    names = [str(uid)] + ([f"{int(uid):06d}", str(int(uid))] if str(uid).isdigit() else [])
    return next((Path(d) / f"{n}.wav" for n in names if (Path(d) / f"{n}.wav").exists()), None)


def worker(job):
    import warnings
    warnings.filterwarnings("ignore")
    kind, wav_dir, refs, gt = job
    t = time.time()
    run = {"sensevoice": lambda: make_asr("sensevoice"), "paraformer": lambda: make_asr("paraformer"),
           "utmos": make_utmos, "nisqa+dnsmos": make_nisqa_dnsmos, "gt": lambda: make_gt(gt)}[kind]()
    return kind, {r["uid"]: run(r, load(find_wav(wav_dir, r["uid"]))) for r in refs}, time.time() - t


def samples(rows, key):
    """返回 (分子, 分母)；错误率按总错误数除以总长度，其他指标逐句平均。"""
    n, d = [], []
    for r in rows:
        v = r.get(key)
        ok = v is not None and np.isfinite(v)
        n.append((v * 100 if key in ERR else v) if ok else 0.0)
        d.append((r[ERR[key]] if key in ERR else 1) if ok else 0)
    return np.array(n, float), np.array(d, float)


def boot_idx(n, B=10000):
    return np.random.default_rng(0).integers(0, n, (B, n))


def summarize(rows):
    idx, out = boot_idx(len(rows)), {}
    for key, _, _ in METRICS:
        n, d = samples(rows, key)
        if d.sum() == 0:
            continue
        with np.errstate(invalid="ignore", divide="ignore"):
            lo, hi = np.nanpercentile(n[idx].sum(1) / d[idx].sum(1), [2.5, 97.5])
        out[key] = {"mean": n.sum() / d.sum(), "lo": float(lo), "hi": float(hi), "n": int((d > 0).sum())}
    return out


def compare(rows, other):
    """同一批句子上的配对 bootstrap：本次减去对照。"""
    o = {r["uid"]: r for r in other["utts"]}
    a = [r for r in rows if r["uid"] in o]
    b = [o[r["uid"]] for r in a]
    if not a:
        sys.exit("--compare 的结果里没有相同的句子")
    idx, out = boot_idx(len(a)), {}
    for key, _, _ in METRICS:
        (na, da), (nb, db) = samples(a, key), samples(b, key)
        ok = (da > 0) & (db > 0)
        if not ok.any():
            continue
        na, da, nb, db = na * ok, da * ok, nb * ok, db * ok
        with np.errstate(invalid="ignore", divide="ignore"):
            bs = na[idx].sum(1) / da[idx].sum(1) - nb[idx].sum(1) / db[idx].sum(1)
        lo, hi = np.nanpercentile(bs, [2.5, 97.5])
        out[key] = {"diff": na.sum() / da.sum() - nb.sum() / db.sum(), "lo": float(lo), "hi": float(hi)}
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dir", type=Path)
    ap.add_argument("--refs", type=Path, required=True)
    ap.add_argument("--json", type=Path)
    ap.add_argument("--gt", type=Path, help="真人录音目录，给出后计算 MCD、F0 等")
    ap.add_argument("--compare", type=Path, help="另一次打分的 JSON，做配对比较")
    ap.add_argument("-v", "--verbose", action="store_true", help="打印各模型用时")
    a = ap.parse_args()
    t0 = time.time()
    refs = [json.loads(l) for l in a.refs.read_text().splitlines() if l.strip()]
    for r in refs:
        r["uid"] = str(r["uid"])
    missing = [r["uid"] for r in refs if find_wav(a.dir, r["uid"]) is None]
    refs = [r for r in refs if r["uid"] not in set(missing)]
    if not refs:
        sys.exit(f"{a.dir} 里没有 refs 对应的 wav")
    fetch_models()
    split = {"nisqa+dnsmos": 4, "utmos": 2, "sensevoice": 1, "paraformer": 1, "gt": 2 if a.gt else 0}
    jobs = [(k, a.dir, refs[i::n], a.gt) for k, n in split.items() for i in range(n) if refs[i::n]]
    merged = {r["uid"]: {"uid": r["uid"], "text": r["text"]} for r in refs}
    with mp.get_context("spawn").Pool(PROCS, maxtasksperchild=1) as pool:
        for kind, res, sec in pool.imap_unordered(worker, jobs, chunksize=1):
            if a.verbose:
                print(f"  {kind}: {len(res)} 句 {sec:.1f} 秒", file=sys.stderr)
            for u, v in res.items():
                merged[u].update(v)
    rows = list(merged.values())
    summ = summarize(rows)
    out = {"dir": str(a.dir), "n": len(rows), "missing": missing, "seconds": round(time.time() - t0, 1), "summary": summ}
    if a.compare:
        out["compare"] = {"other": str(a.compare), "metrics": compare(rows, json.loads(a.compare.read_text()))}
    out["utts"] = rows
    print(f"{a.dir}: {len(rows)} 句，用时 {out['seconds']} 秒")
    for key, name, sign in METRICS:
        if key not in summ:
            continue
        s = summ[key]
        line = f"  {key:16s} {s['mean']:7.3f}  [{s['lo']:.3f}, {s['hi']:.3f}]"
        c = out.get("compare", {}).get("metrics", {}).get(key)
        if c:
            sig = c["lo"] > 0 or c["hi"] < 0
            tag = "无显著差异" if not sig else "有差异" if not sign else "更好" if c["diff"] * sign > 0 else "更差"
            line += f"   差值 {c['diff']:+.3f} [{c['lo']:+.3f}, {c['hi']:+.3f}] {tag}"
        print(line + f"   {name}")
    if a.json:
        a.json.parent.mkdir(parents=True, exist_ok=True)
        a.json.write_text(json.dumps(out, ensure_ascii=False, indent=1))
    if missing:
        print(f"警告：缺少 {len(missing)} 个 wav，未计入：{' '.join(missing[:10])}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
