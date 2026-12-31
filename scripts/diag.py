"""把真人录音的某个频段、幅度或相位换进拷贝合成，看哪一部分限制音质。用法: diag.py 拷贝合成目录
真人音频必须来自训练缓存（runs/gt_trim），与合成音逐样本对齐。"""
import os, glob, sys, numpy as np, soundfile as sf
from scipy.signal import stft, istft
B = dict(gt0_1k=(-1e6, 1000), gt1_4k=(1000, 4000), gt4_12k=(4000, 1e6)); K = dict(nperseg=512, noverlap=384)
sg = lambda z: 1 / (1 + np.exp(np.clip(-z / 30, -50, 50))); u = lambda z: z / (abs(z) + 1e-9)
def save(d, b, y): os.makedirs(f"runs/diag/{d}", exist_ok=True); sf.write(f"runs/diag/{d}/{b}", np.clip(y, -1, 1), 24000)
r = []
for f in glob.glob(sys.argv[1] + "/*.wav"):
    b = os.path.basename(f); y, _ = sf.read(f); x, _ = sf.read(f"runs/gt_trim/{b}"); n = min(len(x), len(y)); x, y = x[:n], y[:n]
    e = lambda v: np.sqrt((v[:n // 256 * 256].reshape(-1, 256) ** 2).mean(1)); r.append(np.corrcoef(e(x), e(y))[0, 1])
    X, Y, h = np.fft.rfft(x), np.fft.rfft(y), np.fft.rfftfreq(n, 1 / 24000)
    for d, (l, q) in B.items(): w = sg(h - l) * sg(q - h); save(d, b, np.fft.irfft(X * w + Y * (1 - w), n))
    X, Y = stft(x, **K)[2], stft(y, **K)[2]; save("gt_mag", b, istft(abs(X) * u(Y), **K)[1][:n]); save("gt_phase", b, istft(abs(Y) * u(X), **K)[1][:n])
print("能量包络相关（对齐检查）最低", min(r))
