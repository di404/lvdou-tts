// 体积：一粒绿豆和一堆绿豆，以及和其他模型的横向对比
import { $, onResize, reduced, paintBean } from './bean.js?v=14';
import { MODEL_BYTES } from './engine.js?v=14';
const PIPER_BYTES = 63200000;

// 第一次滚动到这里时，先落下一粒，再把 Piper 那一堆倒出来
(() => {
  const canvas = $('pile'), ctx = canvas.getContext('2d'), N = Math.round(PIPER_BYTES / MODEL_BYTES);
  const SHADES = ['#2C4C15', '#33561A', '#3D661E', '#48752A'];
  let w = 0, h = 0, dpr = 1, size = 10, beans = [], sprites = [], raf = 0, born = 0;
  const noise = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

  function layout() {
    w = canvas.clientWidth; h = canvas.clientHeight;
    if (!w) return;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = w * dpr; canvas.height = h * dpr;
    const left = w * .26, cx = left + (w - left) / 2, half = (w - left) / 2 - 4, tall = Math.min(h * .86, half * .92);
    // 从地面一排排往上码，堆成中间高、两边低的样子；豆子的大小取刚好能码下 N 粒的那个
    const heap = (s) => {
      const out = [], stepX = s * .8, stepY = s * .54;
      for (let r = 0; ; r++) {
        const up = s * .36 + r * stepY, t = up / tall;
        if (t >= 1) break;
        const reach = half * Math.pow(1 - t, .8) * (1 - .12 * Math.sin(t * Math.PI));
        const n = Math.floor(reach / stepX);
        for (let c = -n; c <= n; c++) out.push([cx + (c + (r % 2 ? .5 : 0)) * stepX, h - up]);
      }
      return out;
    };
    let lo = 2, hi = 40;
    for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (heap(mid).length >= N) lo = mid; else hi = mid; }
    size = lo;
    beans = heap(size).slice(0, N).map(([x, y], i) => ({
      x: x + (noise(i) - .5) * size * .4, y: y + (noise(i + 5e3) - .5) * (y > h - size * .5 ? 0 : size * .3),
      a: (noise(i + 1e4) - .5) * 1.9, pic: Math.floor(noise(i + 2e4) * 8), at: 500 + i / N * 1500 + noise(i + 3e4) * 260,
    }));
    beans.unshift({ x: left / 2, y: h - size * .34, a: 0, pic: 1, at: 0 });
    sprites = Array.from({ length: 8 }, (_, i) => {
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(size * dpr * 1.1);
      const g = c.getContext('2d');
      g.translate(c.width / 2, c.height / 2);
      g.scale(size * dpr / 24, size * dpr / 24);
      paintBean(g, SHADES[i % 4], i % 3 === 1);
      return c;
    });
    request();
  }

  function draw(now) {
    raf = 0;
    const t = reduced.matches ? 1e6 : now - born;
    let busy = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const b of beans) {
      const k = Math.min(1, (t - b.at) / 420);
      if (k < 1) busy = true;
      if (k <= 0) continue;
      const y = b.y - (1 - k * k) * (b.y + size), a = b.a + (1 - k) * 4, c = Math.cos(a), s = Math.sin(a), pic = sprites[b.pic];
      ctx.setTransform(c, s, -s, c, b.x * dpr, y * dpr);
      ctx.globalAlpha = Math.max(0, Math.min(1, y / 50)); // 从标题下面慢慢显出来
      ctx.drawImage(pic, -pic.width / 2, -pic.height / 2);
    }
    ctx.globalAlpha = 1;
    if (busy) request();
  }
  const request = () => { if (!raf && born) raf = requestAnimationFrame(draw); };

  onResize(canvas, layout);
  new IntersectionObserver(([e], self) => {
    if (!e.isIntersecting) return;
    self.disconnect();
    born = performance.now();
    request();
  }, { threshold: .4 }).observe(canvas);
})();

// 体积（MB）来自各项目 Hugging Face 仓库中推理所需的模型文件
const RIVALS = [
  ['IndexTTS-2', 5879, '5.9 GB'],
  ['CosyVoice 3', 5423, '5.4 GB'],
  ['Fish Speech', 1464, '1.5 GB'],
  ['F5-TTS', 1348, '1.3 GB'],
  ['Kokoro', 327, '327 MB'],
  ['MeloTTS', 208, '208 MB'],
  ['Piper', 63, '63 MB'],
];
$('bars').innerHTML = RIVALS.map(([name, mb, size]) =>
  `<li>${name}<div><i style="width:calc((100% - 72px) * ${(mb / RIVALS[0][1]).toFixed(4)})"></i><b>${size}</b></div></li>`).join('')
  + '<li class="ours">绿豆 TTS<div><svg viewBox="-10.5 -7.6 21 15.2" aria-hidden="true"><ellipse rx="10.5" ry="7.6" fill="#33561A"/><path d="M-3.6-4.4H3.6" stroke="#F4FADF" stroke-width="2" stroke-linecap="round"/></svg><b>89<em>KB</em></b></div></li>';
