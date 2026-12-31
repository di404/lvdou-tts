"""检查点 -> .lvd 文件。用法: python -m lvdou.pack CKPT OUT.lvd BITS"""
import sys
import numpy as np
import torch
from .quant import nominal_bits, quant_int


class Enc:
    def __init__(self):
        self.low, self.range, self.cache, self.n, self.out = 0, 0xFFFFFFFF, 0, 1, bytearray()

    def _shift(self):
        if self.low < 0xFF000000 or self.low >= 1 << 32:
            carry = self.low >> 32
            while self.n:
                self.out.append((self.cache + carry) & 255); self.cache = 255; self.n -= 1
            self.cache = (self.low >> 24) & 255
        self.n += 1
        self.low = (self.low << 8) & 0xFFFFFFFF

    def bit(self, c, b):
        p = c[0] if c else 32768
        bound = (self.range >> 16) * p
        if b: self.low += bound; self.range -= bound
        else: self.range = bound
        while self.range < 1 << 24:
            self.range = (self.range << 8) & 0xFFFFFFFF; self._shift()
        if c:
            d = c[1] + 2
            c[0] = min(65472, max(64, p - p // d if b else p + (65536 - p) // d)); c[1] = min(254, c[1] + 1)

    def done(self):
        for _ in range(5): self._shift()
        o = bytes(self.out[1:])  # 首字节恒为 0
        return o.rstrip(b"\0")


class IntCoder:
    def __init__(self):
        self.z, self.s, self.u = [32768, 0], [32768, 0], [[32768, 0] for _ in range(16)]

    def put(self, e, v, q):
        e.bit(self.z, v != 0)
        if not v: return
        e.bit(self.s, v < 0); m = abs(v)
        if q <= 15:
            for i in range(1, q):
                e.bit(self.u[i], m > i)
                if m <= i: break
        else:
            k = m.bit_length() - 1
            for i in range(k): e.bit(self.u[i], 1)
            if k < 8: e.bit(self.u[k], 0)
            for i in reversed(range(k)): e.bit(None, (m >> i) & 1)


def put_tensor(e, w, bits):
    w = w.detach().cpu().float()
    if w.dim() < 2: w = w.reshape(1, -1)
    i, s = quant_int(w, bits)
    i = i.reshape(w.shape[0], -1).int().tolist(); s = torch.round(torch.log2(s.reshape(-1)) * 8).int().tolist()
    ci, cs, p, q = IntCoder(), IntCoder(), -40, 2 ** (bits - 1) - 1
    for r, row in enumerate(i):
        cs.put(e, s[r] - p, 255); p = s[r]
        for v in row: ci.put(e, v, q)


def pack(c, bits):
    g, f, s = c["E"], c["cfg"], c["ES"]
    from .model import Lvdou
    full = Lvdou(**f).cfg
    head = b"LVD2" + bytes([full[k] for k in ("d", "h", "enc", "pit", "dec", "dp", "kh", "kn", "kp", "k_enc", "k_dec")] + [bits])
    e = Enc()
    for k, w in g.items():
        put_tensor(e, w, 8 if w.dim() < 2 else nominal_bits(k, bits))
    put_tensor(e, s["phase"], 8); put_tensor(e, s["nmod"], 8)
    return head + e.done()


if __name__ == "__main__":
    b = pack(torch.load(sys.argv[1], map_location="cpu", weights_only=False), int(sys.argv[3]))
    open(sys.argv[2], "wb").write(b); print(sys.argv[2], len(b), "字节")
