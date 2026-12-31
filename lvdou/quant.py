"""权重量化与打包。

每个权重矩阵按行（输出通道）取步长，步长在对数域量化成 8 比特；取整后的整数用自适应范围编码压缩。
bits 是名义位宽：整数范围为 ±(2^(bits-1)-1)。文件大小由熵编码后的真实字节数决定。
"""
import numpy as np
import torch

SENSITIVE = {"out": 6, "d_pos": 6, "p_out": 8, "dur_w": 8, "p_pos": 6, "e_ph": 5, "e_tone": 6, "e_brk": 6, "e_prev": 6}


def nominal_bits(name, bits):
    k = name.split(".")[-1]
    return max(bits, SENSITIVE.get(k, 5 if k == "dw" else bits))


def step_of(w, bits):
    """每行步长：在若干候选裁剪比例中取均方误差最小的一个，再吸附到 2^(k/8) 网格。"""
    q = 2 ** (bits - 1) - 1
    f = w.detach().reshape(w.shape[0], -1)
    mx = f.abs().amax(1, keepdim=True).clamp(min=1e-6)
    best, bs = None, None
    for r in (0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 1.0, 1.05):  # 1.05 保证步长向下吸附后最大值仍不被截断
        s = 2 ** (torch.round(torch.log2(mx * r / q) * 8) / 8)
        e = ((torch.round(f / s).clamp(-q, q) * s - f) ** 2).sum(1, keepdim=True)
        if best is None:
            best, bs = e, s
        else:
            k = e < best
            best, bs = torch.where(k, e, best), torch.where(k, s, bs)
    return bs.reshape(-1, *[1] * (w.dim() - 1))


def quant_int(w, bits):
    q = 2 ** (bits - 1) - 1
    s = step_of(w, bits)
    return torch.round(w / s).clamp(-q, q), s


class Quantizer:
    """作为 model.q 使用。训练时直通估计；步长每 every 次调用重算一次。"""

    def __init__(self, model, bits, every=50):
        self.n = {id(p): nominal_bits(k, bits) for k, p in model.named_parameters() if p.dim() >= 2}
        self.every, self.c, self.s = every, {}, {}

    def __call__(self, w):
        b = self.n[id(w)]
        q = 2 ** (b - 1) - 1
        c = self.c.get(id(w), 0)
        if c % self.every == 0 or not w.requires_grad:
            self.s[id(w)] = step_of(w, b)
        self.c[id(w)] = c + 1
        s = self.s[id(w)]
        return w + (torch.round(w / s).clamp(-q, q) * s - w).detach()


def entropy_bytes(model, bits):
    """按张量内经验熵估算的体积，不含文件头。"""
    tot = n1 = 0
    for k, p in model.named_parameters():
        if p.dim() < 2:
            n1 += p.numel(); continue
        i, s = quant_int(p.detach().cpu(), nominal_bits(k, bits))
        _, c = np.unique(i.numpy(), return_counts=True)
        tot += -(c * np.log2(c / c.sum())).sum() / 8 + s.numel()
    return tot + n1, n1
