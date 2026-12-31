"""训练。voc：只测声码器上限；tts：完整声学模型，可带量化感知训练。"""
import argparse, copy, json, os, time
import numpy as np, torch, torch.nn.functional as F
from lvdou.data import Corpus
from lvdou.dsp import Synth, align_phase, HOP, SR
from lvdou.losses import Disc, d_loss, g_loss, mrstft, phase_loss, mag
from lvdou.model import Lvdou, CopyEnc, upsample_index, F0_REF

ap = argparse.ArgumentParser()
ap.add_argument("name"); ap.add_argument("--mode", default="tts")
ap.add_argument("--cfg", default="{}"); ap.add_argument("--steps", type=int, default=40000)
ap.add_argument("--warm", type=int, default=4000); ap.add_argument("--bs", type=int, default=16)
ap.add_argument("--seg", type=int, default=94); ap.add_argument("--lr", type=float, default=1e-3)
ap.add_argument("--init"); ap.add_argument("--adv", type=float, default=1.0); ap.add_argument("--fm", type=float, default=2.0)
ap.add_argument("--bits", type=int, default=0, help="大于 0 时做量化感知训练"); ap.add_argument("--dch", type=int, default=24, help="判别器宽度"); ap.add_argument("--ph", type=float, default=0.0, help="相位损失权重，配合 cfg 里的 kp"); ap.add_argument("--teacher"); ap.add_argument("--minutes", type=float, default=112, help="到时存档退出，重跑同一命令即可续训")
ap.add_argument("--rec", type=float, default=5.0); ap.add_argument("--save", type=int, default=5000)
a = ap.parse_args()
dev = "mps"; out = f"runs/{a.name}"; os.makedirs(out, exist_ok=True)
torch.manual_seed(0); rng = np.random.default_rng(0)
C = Corpus(); cfg = json.loads(a.cfg)
from lvdou.dsp import interp_matrix
MELB = (lambda m: m / m.sum(1, keepdim=True))(interp_matrix(80)).to(dev)
def melspec(w):
    return torch.log(mag(w, 1024, HOP, 1024)[..., : w.shape[1] // HOP].transpose(1, 2) @ MELB.T + 1e-4).transpose(1, 2)
G = (Lvdou(**cfg) if a.mode == "tts" else CopyEnc(kp=cfg.get("kp", 0))).to(dev)
S = Synth(cfg.get("kh", 64), cfg.get("kn", 24), kp=cfg.get("kp", 0)).to(dev); D = Disc(ch=a.dch).to(dev)
if a.init:
    c = torch.load(a.init, map_location=dev, weights_only=False); S.load_state_dict(c["S"])
    if c["mode"] == a.mode:
        g, me = c["G"], G.state_dict()
        for k, w in g.items():  # 输出层末尾新增的相位行从 0 开始，其余形状必须一致才沿用
            if k in ("out", "out_b", "o.weight", "o.bias") and len(w) < len(me[k]) and w.shape[1:] == me[k].shape[1:]:
                g[k] = torch.cat([w, torch.zeros_like(me[k][len(w):])])
        if all(g[k].shape == me[k].shape for k in me): G.load_state_dict(g); print("沿用主模型权重")
    if "D" in c and a.dch == c.get("dch", 24): D.load_state_dict(c["D"])
gp = list(G.parameters()) + list(S.parameters())
og = torch.optim.AdamW(gp, a.lr, (0.8, 0.99), weight_decay=1e-4); od = torch.optim.AdamW(D.parameters(), 3e-4, (0.8, 0.99))
sch = lambda s: min(1, (s + 1) / 500) * (0.5 + 0.5 * np.cos(np.pi * min(1, s / a.steps))) * 0.97 + 0.03
E = copy.deepcopy(G); ES = copy.deepcopy(S)
T = None
if a.teacher:
    c = torch.load(a.teacher, map_location=dev, weights_only=False); T = Lvdou(**c["cfg"]).to(dev).requires_grad_(False); T.load_state_dict(c["E"])
if a.bits:
    from lvdou.quant import Quantizer
    G.q = Quantizer(G, a.bits)
s0 = 0; rs = f"{out}/resume.pt"
if os.path.exists(rs):
    c = torch.load(rs, map_location=dev, weights_only=False); s0 = c["step"]
    for k, m in dict(G=G, S=S, D=D, E=E, ES=ES, og=og, od=od).items(): m.load_state_dict(c[k])
    rng = np.random.default_rng(s0); torch.manual_seed(s0); print("续训自", s0)
print("参数量", sum(p.numel() for p in G.parameters()), flush=True)
log = open(f"{out}/log.jsonl", "a"); it = C.batches(a.bs, rng); acc = {}; t0 = time.time()
def save(tag="last"):
    torch.save(dict(G=G.state_dict(), S=S.state_dict(), D=D.state_dict(), E=E.state_dict(), ES=ES.state_dict(), cfg=cfg, mode=a.mode, dch=a.dch, bits=a.bits, step=s + 1), f"{out}/{tag}.pt")
    torch.save(dict(G=G.state_dict(), S=S.state_dict(), D=D.state_dict(), E=E.state_dict(), ES=ES.state_dict(), og=og.state_dict(), od=od.state_dict(), step=s + 1), rs + ".tmp"); os.replace(rs + ".tmp", rs)
for s in range(s0, a.steps):
    b = C.collate(next(it), dev); L = {}
    for o, lr in ((og, a.lr), (od, 3e-4)):
        for g in o.param_groups: g["lr"] = lr * sch(s)
    st = torch.from_numpy(np.array([rng.integers(0, max(1, n - a.seg + 1)) for n in b["fl"]])).to(dev)
    fi = (st[:, None] + torch.arange(a.seg, device=dev)).clamp(max=b["lf0"].shape[1] - 1)
    x = b["wav"].gather(1, (fi[..., None] * HOP + torch.arange(HOP, device=dev)).reshape(len(st), -1))
    lf = b["lf0"].gather(1, fi); aux = 0.0
    if a.mode == "tts":
        pm = (torch.arange(b["ids"].shape[1], device=dev)[None] < b["pl"][:, None]).float()
        h, ld = G.encode(b["ids"], b["tones"], b["brk"], pm[:, None])
        ix, pos, m = upsample_index(b["d"])
        p = G.pitch(h, ix, pos, m); w = b["v"]
        L["dur"] = (F.smooth_l1_loss(ld, torch.log1p(b["d"].float()), reduction="none", beta=0.1) * pm).sum() / pm.sum()
        L["f0"] = ((p - b["lf0"]).abs() * w).sum() / w.sum()
        dw = w[:, 1:] * w[:, :-1]
        L["df0"] = ((p.diff(dim=1) - b["lf0"].diff(dim=1)).abs() * dw).sum() / dw.sum()
        aux = L["dur"] + 3 * L["f0"] + 3 * L["df0"]
        lh, ln, lp = G.decode(h, ix, pos, m, b["lf0"])
        if T is not None:  # 教师只引导包络，权重随训练线性减到 0，最终由波形损失和判别器决定
            with torch.no_grad():
                ht, _ = T.encode(b["ids"], b["tones"], b["brk"], pm[:, None]); th, tn, _ = T.decode(ht, ix, pos, m, b["lf0"])
            mm = m.transpose(1, 2); L["kd"] = (((lh - th).abs().mean(2, True) + (ln - tn).abs().mean(2, True)) * mm).sum() / mm.sum()
            aux = aux + 2 * max(0, 1 - s / (0.7 * a.steps)) * L["kd"]
        e = fi[..., None]
        lh, ln, lp = (z.gather(1, e.expand(-1, -1, z.shape[2])) for z in (lh, ln, lp))
    else:
        lh, ln, lp = G(melspec(x), lf)
    f0 = F0_REF * torch.exp(lf); th_ = None; vs = b["v"].gather(1, fi)
    if a.ph: th_ = align_phase(x, f0, vs)
    y = S(f0, lh, ln, lp=lp, theta=th_, phase0=None if a.ph else torch.rand(len(st), device=dev))
    if a.ph: L["ph"] = phase_loss(y, x, vs); aux = aux + a.ph * L["ph"]
    L["rec"] = mrstft(y, x); loss = a.rec * L["rec"] + aux
    if s >= a.warm:
        D.requires_grad_(True); od.zero_grad(); L["d"] = d_loss(D(x), D(y.detach())); L["d"].backward()
        torch.nn.utils.clip_grad_norm_(D.parameters(), 10.0); od.step(); D.requires_grad_(False)
        with torch.no_grad(): r = D(x)
        L["adv"], L["fm"] = g_loss(r, D(y)); loss = loss + a.adv * L["adv"] + a.fm * L["fm"]
    og.zero_grad(); loss.backward(); gn = torch.nn.utils.clip_grad_norm_(gp, 5.0); og.step()
    with torch.no_grad():
        k = min(0.999, (s + 1) / (s + 20))
        for e_, g_ in ((E, G), (ES, S)):
            torch._foreach_lerp_(list(e_.parameters()), list(g_.parameters()), 1 - k)
    for q, v in L.items(): acc[q] = acc.get(q, 0) + v.detach()
    if (s + 1) % 200 == 0:
        r = {q: round(v.item() / 200, 4) for q, v in acc.items()}; acc = {}
        r.update(step=s + 1, gn=round(gn.item(), 2), sec=round(time.time() - t0)); log.write(json.dumps(r) + "\n"); log.flush()
        if (s + 1) % 1000 == 0: print(r, flush=True)
        if not np.isfinite(r["rec"]): raise SystemExit("发散")
    if (s + 1) % a.save == 0: save()
    if time.time() - t0 > a.minutes * 60: save(); print("到时存档", s + 1, flush=True); raise SystemExit
save(); print("完成", flush=True)
