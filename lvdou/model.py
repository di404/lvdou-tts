"""绿豆声学模型：音素序列 -> 时长、基频、每帧滤波器。所有权重都经过 self.q，便于量化感知训练。"""
import math
import torch
import torch.nn as nn
import torch.nn.functional as F
from .phonemes import VOCAB

F0_REF = 220.0


class Block(nn.Module):
    def __init__(self, d, h, k, dil=1):
        super().__init__()
        self.k, self.dil = k, dil
        self.dw = nn.Parameter(torch.randn(d, 1, k) * 0.2)
        self.w1 = nn.Parameter(torch.randn(h, d) / math.sqrt(d))
        self.w2 = nn.Parameter(torch.randn(d, h) * 0.3 / math.sqrt(h))
        self.g = nn.Parameter(torch.ones(d))
        self.b = nn.Parameter(torch.zeros(d))
        self.b1 = nn.Parameter(torch.zeros(h))

    def forward(self, x, m, q):
        d = x.shape[1]
        y = F.conv1d(x * m, q(self.dw), padding=self.dil * (self.k // 2), dilation=self.dil, groups=d)
        y = y / torch.sqrt(y.pow(2).mean(1, keepdim=True) + 1e-5)
        y = y * self.g[:, None] + self.b[:, None]
        y = F.relu(F.conv1d(y, q(self.w1)[..., None], self.b1))
        return x + F.conv1d(y, q(self.w2)[..., None])


class Stack(nn.Module):
    def __init__(self, d, h, k, n, dils=(1, 2, 4)):
        super().__init__()
        self.l = nn.ModuleList([Block(d, h, k, dils[i % len(dils)]) for i in range(n)])

    def forward(self, x, m, q):
        for b in self.l:
            x = b(x, m, q)
        return x


def upsample_index(d):
    """d (B,L) 帧数 -> 每帧所属音素 (B,T)、位置特征 (B,4,T)、掩码 (B,1,T)。"""
    B, L = d.shape
    end = d.cumsum(1)
    T = int(end[:, -1].max())
    t = torch.arange(T, device=d.device)[None].expand(B, -1).contiguous()
    ix = torch.searchsorted(end.contiguous(), t, right=True).clamp(max=L - 1)
    n = d.gather(1, ix).float().clamp(min=1)
    off = t - (end - d).gather(1, ix)
    rel = (off + 0.5) / n
    edge = torch.minimum(off, n - 1 - off).clamp(0, 8) / 8
    pos = torch.stack([rel, 1 - rel, torch.log1p(n) * 0.25, edge], 1)
    m = (t < end[:, -1:]).float()[:, None]
    return ix, pos * m, m


class Lvdou(nn.Module):
    def __init__(self, d=128, h=256, enc=3, pit=2, dec=6, dp=48, kh=64, kn=24, kp=0, k_enc=5, k_dec=7):
        super().__init__()
        self.cfg = dict(d=d, h=h, enc=enc, pit=pit, dec=dec, dp=dp, kh=kh, kn=kn, kp=kp, k_enc=k_enc, k_dec=k_dec)
        self.q = lambda w: w
        emb = lambda n, dd: nn.Parameter(torch.randn(n, dd) * 0.3)
        self.e_ph, self.e_tone, self.e_brk, self.e_prev = emb(VOCAB, d), emb(6, d), emb(6, d), emb(6, d)
        self.enc = Stack(d, h, k_enc, enc, (1, 2, 3))
        lin = lambda i, o, s=1.0: nn.Parameter(torch.randn(o, i) * s / math.sqrt(i))
        self.dur_w, self.dur_b = lin(d, 1, 0.1), nn.Parameter(torch.tensor([2.2]))
        self.p_in, self.p_pos = lin(d, dp), lin(4, dp)
        self.pit = Stack(dp, dp * 2, k_dec, pit)
        self.p_out, self.p_b = lin(dp, 1, 0.1), nn.Parameter(torch.tensor([0.1]))
        self.d_pos = lin(5, d)
        self.dec = Stack(d, h, k_dec, dec)
        self.out, self.out_b = lin(d, kh + kn + kp, 0.3), nn.Parameter(torch.cat([torch.full((kh,), -4.0), torch.full((kn,), -6.0), torch.zeros(kp)]))

    def encode(self, ids, tones, brk, m):
        q = self.q
        prev = torch.cat([torch.full_like(brk[:, :1], 4), brk[:, :-1]], 1)
        x = q(self.e_ph)[ids] + q(self.e_tone)[tones] + q(self.e_brk)[brk] + q(self.e_prev)[prev]
        x = self.enc(x.transpose(1, 2), m, q)
        ld = F.conv1d(x, q(self.dur_w)[..., None], self.dur_b)[:, 0]
        return x, ld

    def pitch(self, x, ix, pos, m):
        q = self.q
        u = F.conv1d(x, q(self.p_in)[..., None])
        u = u.gather(2, ix[:, None].expand(-1, u.shape[1], -1)) + F.conv1d(pos, q(self.p_pos)[..., None])
        return F.conv1d(self.pit(u, m, q), q(self.p_out)[..., None], self.p_b)[:, 0]

    def decode(self, x, ix, pos, m, lf0):
        q = self.q
        u = x.gather(2, ix[:, None].expand(-1, x.shape[1], -1))
        u = u + F.conv1d(torch.cat([pos, lf0[:, None] * 2 * m], 1), q(self.d_pos)[..., None])
        o = F.conv1d(self.dec(u, m, q), q(self.out)[..., None], self.out_b).transpose(1, 2)
        return o.split([self.cfg["kh"], self.cfg["kn"], self.cfg["kp"]], -1)

    @torch.no_grad()
    def infer(self, ids, tones, brk, speed=1.0, d=None, lf0=None):
        """单句 (1,L)。返回 f0(Hz)、lh、ln、帧数。"""
        m = torch.ones(1, 1, ids.shape[1], device=ids.device)
        x, ld = self.encode(ids, tones, brk, m)
        if d is None:
            e = (torch.expm1(ld) / speed).clamp(min=1).cumsum(1).round().long()
            d = torch.diff(e, dim=1, prepend=torch.zeros_like(e[:, :1])).clamp(min=1)
        ix, pos, fm = upsample_index(d)
        if lf0 is None:
            lf0 = self.pitch(x, ix, pos, fm)
        lh, ln, lp = self.decode(x, ix, pos, fm, lf0)
        return F0_REF * torch.exp(lf0), lh, ln, lp, d


class CopyEnc(nn.Module):
    """只用于测量声码器上限：从真实梅尔谱预测滤波器，不计入模型体积。"""

    def __init__(self, kh=64, kn=24, d=192, kp=0):
        super().__init__()
        self.i = nn.Conv1d(81, d, 1)
        self.s = Stack(d, d * 2, 5, 4)
        self.o = nn.Conv1d(d, kh + kn + kp, 1)
        self.k = [kh, kn, kp]
        with torch.no_grad():
            self.o.weight.mul_(0.3); self.o.bias[: kh + kn].fill_(-4)

    def forward(self, mel, lf0):
        x = self.i(torch.cat([mel, lf0[:, None]], 1))
        o = self.o(self.s(x, 1.0, lambda w: w)).transpose(1, 2)
        return o.split(self.k, -1)
