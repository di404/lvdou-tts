"""可微分声源-滤波器合成器，推理时没有任何神经网络。

脉冲源和噪声源分别按短帧加窗，乘上最小相位滤波器后重叠相加。
滤波器由每帧的梅尔频带对数幅度插值得到。
"""
import math
import torch
import torch.nn as nn
import torch.nn.functional as F

SR, HOP, SUB = 24000, 256, 128
WIN, NFFT = 512, 1024
BINS = NFFT // 2 + 1


def mel_centers(k, fmin=0.0, fmax=SR / 2):
    m = lambda f: 2595 * math.log10(1 + f / 700)
    x = torch.linspace(m(fmin), m(fmax), k)
    return 700 * (10 ** (x / 2595) - 1)


def interp_matrix(k):
    """k 个梅尔等距节点到 BINS 个线性频点的线性插值矩阵 (k, BINS)。"""
    c, f = mel_centers(k), torch.linspace(0, SR / 2, BINS)
    i = torch.searchsorted(c, f, right=True).clamp(1, k - 1)
    w = ((f - c[i - 1]) / (c[i] - c[i - 1])).clamp(0, 1)
    m = torch.zeros(k, BINS)
    m[i - 1, torch.arange(BINS)] += 1 - w
    m[i, torch.arange(BINS)] += w
    return m


@torch.no_grad()
def pulse_train(f0, phase0=None, theta=None):
    """f0 (B,T) Hz，已在清音段插值。返回单位均方根的带限脉冲和相位，均为 (B,T*HOP)。

    MPS 没有 float64，因此先在帧级累加并取模，再加帧内相位，避免长句误差累积。"""
    B, T = f0.shape
    nxt = torch.cat([f0[:, 1:], f0[:, -1:]], 1)
    n = torch.arange(HOP, device=f0.device, dtype=f0.dtype)
    adv = (f0 * HOP + (nxt - f0) * (HOP - 1) / 2) / SR
    acc = torch.zeros(B, device=f0.device) if phase0 is None else phase0.clone()
    fr = torch.cumsum(torch.cat([acc[:, None], adv[:, :-1]], 1) % 1.0, 1) % 1.0
    inner = (f0[..., None] * n + (nxt - f0)[..., None] * n * (n - 1) / (2 * HOP)) / SR
    ph = ((fr[..., None] + inner) % 1.0).reshape(B, -1)
    if theta is not None:  # 帧级相位修正（单位：周），训练时用于和录音的声带振动对齐
        tn = torch.cat([theta[:, 1:], theta[:, -1:]], 1)
        ph = (ph + (theta[..., None] + (tn - theta)[..., None] * n / HOP).reshape(B, -1)) % 1.0
    fi = (f0[..., None] + (nxt - f0)[..., None] * n / HOP).reshape(B, -1)
    h = 0.48 * SR / fi
    nh = torch.floor(h)
    d = ph - (ph > 0.5).to(ph)
    th = 2 * math.pi * d
    s = 2 * torch.sin(th / 2)
    small = s.abs() < 1e-4
    dk = torch.where(small, nh, torch.sin(((nh + 0.5) * d % 1.0) * 2 * math.pi) / torch.where(small, torch.ones_like(s), s) - 0.5)
    p = (dk + (h - nh) * torch.cos(((nh + 1) * d % 1.0) * 2 * math.pi)) * torch.sqrt(2 / h)
    return p, ph


@torch.no_grad()
def align_phase(x, f0, v):
    """求帧级相位修正 theta，使脉冲相位跟随录音的一次谐波。x (B,T*HOP)，f0、v (B,T)。"""
    _, ph = pulse_train(f0)
    a = 2 * math.pi * ph
    w = torch.hann_window(WIN, device=x.device)
    fr = lambda z: (F.pad(z, (WIN // 2, WIN // 2)).unfold(1, WIN, HOP)[:, : f0.shape[1]] * w).sum(-1)
    re, im = fr(x * torch.cos(a)), fr(-x * torch.sin(a))
    t = torch.atan2(im, re) / (2 * math.pi)
    # 清音段相位没有意义：沿用前一个浊音帧的值，再展开成连续曲线
    i = torch.arange(f0.shape[1], device=x.device) * (v > 0)
    i = torch.cummax(i, 1).values
    t = t.gather(1, i)
    d = t.diff(dim=1)
    return torch.cat([t[:, :1], t[:, :1] + torch.cumsum(d - torch.round(d), 1)], 1)


class Synth(nn.Module):
    """全局可学参数只有声门相位 (n_phase 个) 和噪声的周期调制 (2 个)。"""

    def __init__(self, kh=64, kn=24, n_phase=16, kp=0):
        super().__init__()
        self.kh, self.kn, self.kp = kh, kn, kp
        self.register_buffer("mh", interp_matrix(kh), persistent=False)
        self.register_buffer("mn", interp_matrix(kn), persistent=False)
        self.register_buffer("win", torch.hann_window(WIN), persistent=False)
        lift = torch.zeros(NFFT)
        lift[0] = 1; lift[1:NFFT // 2] = 2; lift[NFFT // 2] = 1
        self.register_buffer("lift", lift, persistent=False)
        q = torch.arange(1, n_phase + 1).float()[:, None]
        w = torch.linspace(0, math.pi, BINS)[None]
        self.register_buffer("sinb", torch.sin(q * w) / (1 + q / 4), persistent=False)
        q = torch.arange(1, kp + 1).float()[:, None]
        self.register_buffer("sinf", torch.sin(q * w) / (1 + q / 4), persistent=False)
        self.phase = nn.Parameter(torch.zeros(n_phase))
        self.nmod = nn.Parameter(torch.zeros(2))

    def _filt(self, logmag, extra=None):
        cep = torch.fft.irfft(logmag.to(torch.complex64), n=NFFT)
        ph = torch.fft.rfft(cep * self.lift, n=NFFT).imag
        if extra is not None:
            ph = ph + extra
        a = torch.exp(logmag.clamp(-14, 6))
        return torch.complex(a * torch.cos(ph), a * torch.sin(ph))

    def _ola(self, src, filt):
        B, n = src.shape
        M = filt.shape[1]
        x = F.pad(src, (SUB * 2, SUB * 2 + NFFT)).unfold(1, WIN, SUB)[:, :M] * self.win * 0.5
        y = torch.fft.irfft(torch.fft.rfft(x, n=NFFT) * filt, n=NFFT)
        L = (M - 1) * SUB + NFFT
        out = F.fold(y.transpose(1, 2), (1, L), (1, NFFT), stride=(1, SUB))[:, 0, 0]
        return out[:, SUB * 2:SUB * 2 + n]

    def _frames(self, z):
        """帧级 (B,T,K) -> 每 128 样本一帧，中心对齐到 256t+128，线性插值。"""
        T = z.shape[1]
        j = torch.arange(2 * T + 1, device=z.device) * 0.5 - 0.5
        i0 = torch.floor(j).long()
        w = (j - i0)[None, :, None]
        return z[:, i0.clamp(0, T - 1)] * (1 - w) + z[:, (i0 + 1).clamp(0, T - 1)] * w

    def forward(self, f0, lh, ln, noise=None, parts=False, phase0=None, lp=None, theta=None):
        pulse, ph = pulse_train(f0, phase0, theta)
        if noise is None:
            noise = torch.randn_like(pulse)
        voiced = torch.sigmoid(self.nmod[0]) * 0.9
        noise = noise * (1 + voiced * torch.cos(2 * math.pi * ph + self.nmod[1]))
        extra = self.phase @ self.sinb
        if self.kp:
            extra = extra + self._frames(lp) @ self.sinf
        h = self._ola(pulse, self._filt(self._frames(lh) @ self.mh, extra))
        n = self._ola(noise, self._filt(self._frames(ln) @ self.mn))
        return (h + n, h, n) if parts else h + n

