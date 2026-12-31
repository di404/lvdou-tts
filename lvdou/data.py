import os
import numpy as np
import torch
from .model import F0_REF
from .dsp import HOP
from .frontend import hide_breaks


def interp_lf0(f0):
    v = f0 > 0
    if not v.any():
        return np.zeros(len(f0), np.float32), v
    i = np.arange(len(f0))
    return np.interp(i, i[v], np.log(f0[v] / F0_REF)).astype(np.float32), v


class Corpus:
    def __init__(self, root=None):
        root = root or os.environ.get("LVDOU_CACHE", "cache")
        z = np.load(f"{root}/meta.npz")
        self.m = {k: z[k] for k in z.files}
        self.wav = np.memmap(f"{root}/wav.i16", np.int16, "r")
        u = self.m["uid"]
        self.train = np.where(u < 9801)[0]
        self.val = np.where((u >= 9801) & (u <= 9900))[0]
        self.test = np.where(u > 9900)[0]
        self.frames = np.diff(self.m["f_off"])

    def utt(self, i, raw=False, hide=True):
        m = self.m
        p0, p1, f0, f1 = m["p_off"][i], m["p_off"][i + 1], m["f_off"][i], m["f_off"][i + 1]
        brk = m["brk"][p0:p1].astype(np.int64)
        if hide and not raw:
            brk = hide_breaks(brk)
        lf0, v = interp_lf0(m["f0"][f0:f1])
        w = self.wav[f0 * HOP:f1 * HOP].astype(np.float32) / 32768
        return dict(ids=m["ids"][p0:p1].astype(np.int64), tones=m["tones"][p0:p1].astype(np.int64), brk=brk,
                    d=m["d"][p0:p1].astype(np.int64), lf0=lf0, v=v.astype(np.float32), wav=w)

    def batches(self, bs, rng, max_frames=900):
        """按长度分桶后打乱，无限循环。"""
        ok = self.train[self.frames[self.train] <= max_frames]
        while True:
            o = ok[np.argsort(self.frames[ok] + rng.uniform(-30, 30, len(ok)))]
            bs_ = [o[i:i + bs] for i in range(0, len(o) - bs + 1, bs)]
            for j in rng.permutation(len(bs_)):
                yield bs_[j]

    def collate(self, idx, dev):
        us = [self.utt(i) for i in idx]
        out = {}
        for k in us[0]:
            n = max(len(u[k]) for u in us)
            a = np.zeros((len(us), n), us[0][k].dtype)
            for r, u in enumerate(us):
                a[r, :len(u[k])] = u[k]
            out[k] = torch.from_numpy(a).to(dev)
        out["pl"] = torch.tensor([len(u["ids"]) for u in us], device=dev)
        out["fl"] = np.array([len(u["lf0"]) for u in us])
        return out
