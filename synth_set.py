"""为评测批量合成。用法: synth_set.py CKPT OUTDIR [--split test|val] [--gt-prosody]"""
import argparse, json, os, numpy as np, soundfile as sf, torch
from lvdou.data import Corpus
from lvdou.frontend import reading_to_input
from lvdou.dsp import Synth, align_phase, HOP, SR, interp_matrix
from lvdou.losses import mag
from lvdou.model import Lvdou, CopyEnc, F0_REF
ap = argparse.ArgumentParser(); ap.add_argument("ckpt"); ap.add_argument("out"); ap.add_argument("--split", default="test"); ap.add_argument("--gt-prosody", action="store_true"); ap.add_argument("--align", action="store_true", help="脉冲时刻与录音对齐，只用于诊断")
a = ap.parse_args(); C = Corpus(); c = torch.load(a.ckpt, map_location="cpu", weights_only=False); cfg = c["cfg"]
G = Lvdou(**cfg) if c["mode"] == "tts" else CopyEnc(kp=cfg.get("kp", 0)); G.load_state_dict(c["E"]); S = Synth(cfg.get("kh", 64), cfg.get("kn", 24), kp=cfg.get("kp", 0)); S.load_state_dict(c["ES"])
R = {int(j["uid"]): j["reading"] for j in map(json.loads, open(f"eval/{a.split}_refs.jsonl"))}
os.makedirs(a.out, exist_ok=True); torch.manual_seed(0); MB = interp_matrix(80); MB = MB / MB.sum(1, keepdim=True)
with torch.no_grad():
    for i in getattr(C, a.split):
        u = {k: torch.from_numpy(v)[None] for k, v in C.utt(i).items()}
        if c["mode"] == "tts":
            if a.gt_prosody:
                f0, lh, ln, lp, _ = G.infer(u["ids"], u["tones"], u["brk"], d=u["d"], lf0=u["lf0"])
            else:  # 与真实使用完全相同：只给拼音和停顿
                f0, lh, ln, lp, _ = G.infer(*[torch.from_numpy(v)[None] for v in reading_to_input(R[int(C.m["uid"][i])])])
        else:
            mel = torch.log(mag(u["wav"], 1024, HOP, 1024)[..., :u["lf0"].shape[1]].transpose(1, 2) @ MB.T + 1e-4).transpose(1, 2)
            lh, ln, lp = G(mel, u["lf0"]); f0 = F0_REF * torch.exp(u["lf0"])
        sf.write(f"{a.out}/{C.m['uid'][i]:06d}.wav", np.clip(S(f0, lh, ln, lp=lp, theta=align_phase(u["wav"], f0, u["v"]) if a.align else None)[0].numpy(), -1, 1), SR)
