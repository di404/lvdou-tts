import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.nn.utils.parametrizations import weight_norm

_W = {}


def mag(x, n, hop, win):
    k = (win, x.device)
    if k not in _W:
        _W[k] = torch.hann_window(win, device=x.device)
    s = torch.stft(x, n, hop, win, _W[k], center=True, return_complex=True)
    return torch.sqrt(s.real ** 2 + s.imag ** 2 + 1e-7)


def mrstft(y, x, res=((2048, 240, 1200), (1024, 120, 600), (512, 60, 240), (256, 30, 120))):
    tot = 0.0
    for n, h, w in res:
        a, b = mag(y, n, h, w), mag(x, n, h, w)
        tot = tot + F.l1_loss(torch.log(a), torch.log(b)) + 0.5 * (a - b).pow(2).sum((1, 2)).sqrt().div(b.pow(2).sum((1, 2)).sqrt() + 1e-3).mean()
    return tot / len(res)


class SpecD(nn.Module):
    """单分辨率频谱判别器：输入对数幅度。"""

    def __init__(self, n, hop, win, ch=24):
        super().__init__()
        self.r = (n, hop, win)
        c = lambda i, o, k, s: weight_norm(nn.Conv2d(i, o, k, s, (k[0] // 2, k[1] // 2)))
        self.net = nn.ModuleList([c(1, ch // 2, (5, 3), (2, 2)), c(ch // 2, ch, (5, 3), (2, 1)), c(ch, ch * 2, (3, 3), (2, 2)),
                                  c(ch * 2, ch * 2, (3, 3), (2, 1)), c(ch * 2, ch * 2, (3, 3), (2, 2))])
        self.out = weight_norm(nn.Conv2d(ch * 2, 1, 3, 1, 1))

    def forward(self, x):
        h, fm = torch.log(mag(x, *self.r))[:, None].contiguous() * 0.3, []  # stft 输出是转置视图，不连续会让卷积反传变慢
        for l in self.net:
            h = F.leaky_relu(l(h), 0.1)
            fm.append(h)
        return self.out(h), fm


class PeriodD(nn.Module):
    def __init__(self, p, ch=16):
        super().__init__()
        self.p = p
        cs = [1, ch, ch * 2, ch * 4, ch * 4]
        self.net = nn.ModuleList([weight_norm(nn.Conv2d(cs[i], cs[i + 1], (5, 1), (3, 1), (2, 0))) for i in range(4)])
        self.out = weight_norm(nn.Conv2d(cs[-1], 1, (3, 1), 1, (1, 0)))

    def forward(self, x):
        x = F.pad(x, (0, -x.shape[1] % self.p))
        h, fm = x.reshape(x.shape[0], 1, -1, self.p), []
        for l in self.net:
            h = F.leaky_relu(l(h), 0.1)
            fm.append(h)
        return self.out(h), fm


class Disc(nn.Module):
    def __init__(self, periods=(2, 3, 5, 7, 11), ch=24):
        super().__init__()
        self.d = nn.ModuleList([SpecD(2048, 300, 1200, ch), SpecD(1024, 150, 600, ch), SpecD(512, 75, 240, ch)] + [PeriodD(p) for p in periods])

    def forward(self, x):
        return [d(x) for d in self.d]


def d_loss(real, fake):
    return sum(((1 - r[0]) ** 2).mean() + (f[0] ** 2).mean() for r, f in zip(real, fake)) / len(real)


def g_loss(real, fake):
    adv = sum(((1 - f[0]) ** 2).mean() for f in fake) / len(fake)
    fm = sum(F.l1_loss(b, a.detach()) / (a.detach().abs().mean() + 1e-3) for r, f in zip(real, fake) for a, b in zip(r[1], f[1]))
    return adv, fm / sum(len(r[1]) for r in real)


def phase_loss(y, x, v, hop=256, res=((1024, 256, 1024), (512, 128, 512))):
    """浊音帧 0..5 kHz 内的相位余弦距离，按录音幅度的平方根加权。y、x 必须已按 theta 对齐。"""
    tot = 0.0
    for n, h, w in res:
        k = (w, x.device)
        if k not in _W:
            _W[k] = torch.hann_window(w, device=x.device)
        f = lambda z: torch.stft(z, n, h, w, _W[k], return_complex=True)[:, : int(5000 * n / 24000)]
        a, b = f(y), f(x)
        ma, mb = torch.sqrt(a.real ** 2 + a.imag ** 2 + 1e-7), torch.sqrt(b.real ** 2 + b.imag ** 2 + 1e-7)
        c = (a.real * b.real + a.imag * b.imag) / (ma * mb)
        t = (torch.arange(a.shape[2], device=x.device) * h // hop).clamp(max=v.shape[1] - 1)
        g = mb.sqrt() * v[:, t][:, None]
        tot = tot + ((1 - c) * g).sum() / (g.sum() + 1e-3)
    return tot / len(res)
