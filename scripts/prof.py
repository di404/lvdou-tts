import sys, time, torch
sys.path.insert(0, ".")
from lvdou.dsp import *; from lvdou.losses import *
d = "mps"; s = Synth().to(d); D = Disc().to(d)
lh = torch.zeros(16, 94, 64, device=d, requires_grad=True); ln = torch.zeros(16, 94, 24, device=d, requires_grad=True)
f = torch.full((16, 94), 220.0, device=d); x = torch.randn(16, 94 * 256, device=d)
def go(n, fn, k=4):
    fn(); fn(); torch.mps.synchronize(); t = time.time()
    for _ in range(k): fn()
    torch.mps.synchronize(); print(f"{n:28s}{(time.time()-t)/k*1000:8.1f} ms", flush=True)
y = s(f, lh, ln).detach().requires_grad_()
go("synth", lambda: s(f, lh, ln).pow(2).mean().backward()); go("mrstft", lambda: mrstft(y, x).backward())
for i, m in enumerate(D.d): go(f"disc{i}", lambda: m(y)[0].pow(2).mean().backward())
go("D step", lambda: d_loss(D(x), D(y.detach())).backward())
def g():
    with torch.no_grad(): r = D(x)
    a, b = g_loss(r, D(y)); (a + b).backward()
for p in D.parameters(): p.requires_grad_(False)
go("G adv step", g)
