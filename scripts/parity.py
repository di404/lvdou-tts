"""核对 Python、原生程序与 WASM 的输出。用法: parity.py CKPT MODEL.lvd BITS [句数]"""
import sys, json, os, subprocess, tempfile, numpy as np, soundfile as sf, torch
sys.path.insert(0, ".")
from lvdou.dsp import Synth
from lvdou.frontend import reading_to_input
from lvdou.model import Lvdou
from lvdou.quant import nominal_bits, quant_int
c = torch.load(sys.argv[1], map_location="cpu", weights_only=False); B = int(sys.argv[3]); n = int(sys.argv[4]) if len(sys.argv) > 4 else 8
def fq(k, w):
    v = w.reshape(1, -1) if w.dim() < 2 else w; i, s = quant_int(v, 8 if w.dim() < 2 else nominal_bits(k, B)); return (i * s).reshape(w.shape)
G = Lvdou(**c["cfg"]); G.load_state_dict({k: fq(k, w) for k, w in c["E"].items()}); S = Synth(G.cfg["kh"], G.cfg["kn"], kp=G.cfg["kp"]); S.load_state_dict({k: fq(k, w) for k, w in c["ES"].items()})
T = [json.loads(l)["reading"] for l in open("eval/test_refs.jsonl")][:n] + ["zhe4 huar1 lv4 nü3 xue2 jiong3 er2 zi5 ? hao3 ! yi1 dianr3 _", "ni3 hao3 !"]
d = tempfile.mkdtemp(); snr = lambda a, b: 10 * np.log10((a ** 2).mean() / ((a - b) ** 2).mean())
JS = """const fs=require('fs');(async()=>{const m=new WebAssembly.Module(fs.readFileSync('web/lvdou.wasm'));if(WebAssembly.Module.imports(m).length)throw 1;
const x=new WebAssembly.Instance(m,{}).exports,b=fs.readFileSync(process.argv[1]);x.wasm_reset_all();let p=x.wasm_alloc(b.length);new Uint8Array(x.memory.buffer,p,b.length).set(b);if(!x.tts_load(p,b.length))throw 2;
const T=JSON.parse(process.argv[2]);T.forEach((t,i)=>{x.wasm_reset();const u=Buffer.from(t+'\\0');const q=x.wasm_alloc(u.length);new Uint8Array(x.memory.buffer).set(u,q);const t0=performance.now();x.tts_plan(q,1);x.tts_pitch();const n=x.tts_render(0x9E3779B9);const M=x.memory.buffer,h=new Float32Array(M,x.tts_ptr(7),n),r=new Float32Array(M,x.tts_ptr(8),n),y=h.map((v,k)=>v+r[k]);
if(i<2)console.error('wasm',n,(performance.now()-t0).toFixed(0)+'ms');fs.writeFileSync(process.argv[3]+'/w'+i,Buffer.from(y.buffer))})})()"""
subprocess.run(["node", "-e", JS, sys.argv[2], json.dumps(T), d], check=True)
worst = [999, 999]
for i, t in enumerate(T):
    with torch.no_grad():
        f0, lh, ln, lp, dd = G.infer(*[torch.from_numpy(v)[None] for v in reading_to_input(t)]); L = f0.shape[1] * 256
        z = torch.from_numpy(np.random.default_rng(i).standard_normal(L).astype(np.float32)); z.numpy().tofile(d + "/z")
        y = S(f0, lh, ln, lp=lp, noise=z[None])[0].numpy()
    subprocess.run(["./lvdou-cli", sys.argv[2], t, d + "/n.wav"], env=dict(os.environ, LV_NOISE=d + "/z"), check=True); a = sf.read(d + "/n.wav")[0]
    subprocess.run(["./lvdou-cli", sys.argv[2], t, d + "/m.wav"], check=True); b = sf.read(d + "/m.wav")[0]; w = np.fromfile(f"{d}/w{i}", np.float32)
    assert len(a) == len(y) == len(w), (t, len(a), len(y), len(w))
    r = snr(y, a), snr(b, w.clip(-1, 1)); worst = [min(p, q) for p, q in zip(worst, r)]
print(f"{len(T)} 句长度全部一致；最差信噪比 Python/原生 {worst[0]:.1f} dB，原生/WASM {worst[1]:.1f} dB")
