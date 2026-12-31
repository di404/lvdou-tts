import sys, time, torch
sys.path.insert(0, ".")
from lvdou.dsp import *
torch.manual_seed(0)
f0 = torch.linspace(150, 350, 200)[None].repeat(2, 1)
p, ph = pulse_train(f0)
print("脉冲均方根", p.pow(2).mean().sqrt().item(), "相位步长误差", (((ph[:, 1:] - ph[:, :-1]) % 1) * SR - torch.linspace(150, 350, 200 * HOP - 1)).abs().max().item())
s = Synth(); z = torch.zeros(2, 200, 64); n = torch.full((2, 200, 24), -14.0)
y, h, _ = s(f0, z, n, parts=True)
e = (h - p)[:, 2000:-2000]
print("平坦滤波器重建误差(应接近0)", (e.pow(2).mean() / p.pow(2).mean()).item())
_, _, nn_ = s(f0, z - 14, n + 14, parts=True); print("噪声均方根", nn_.pow(2).mean().sqrt().item())
if torch.backends.mps.is_available():
    a = s.to("mps")(f0.to("mps"), z.to("mps"), n.to("mps"), noise=torch.zeros(2, 200 * HOP, device="mps")).cpu()
    print("CPU/MPS 误差", (a - s.to("cpu")(f0, z, n, noise=torch.zeros(2, 200 * HOP))).abs().max().item())
    from lvdou.losses import *
    s = s.to("mps"); D = Disc().to("mps"); lh = torch.zeros(16, 94, 64, device="mps", requires_grad=True)
    ln = torch.zeros(16, 94, 24, device="mps", requires_grad=True); f = torch.full((16, 94), 220.0, device="mps"); x = torch.randn(16, 94 * 256, device="mps")
    for i in range(8):
        if i == 3: torch.mps.synchronize(); t = time.time()
        y = s(f, lh, ln); d_loss(D(x), D(y.detach())).backward()
        a, b = g_loss(D(x), D(y)); (a + b + mrstft(y, x)).backward()
    torch.mps.synchronize(); print("GAN 每步", (time.time() - t) / 5, "判别器参数", sum(p.numel() for p in D.parameters()))
