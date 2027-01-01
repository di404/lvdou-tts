// 由绿豆排成的语音波形
import { $, onResize, reduced, paintBean } from './bean.js?v=15';

export const seeds = (() => {
  const canvas = $('wave'), ctx = canvas.getContext('2d');
  const COUNT = 900, BINS = 180, TOPS = 64;
  const SHADES = ['#33561A', '#3F6820', '#4D7A28'], PLAYED = '#8DBB3A', SPROUT = '#6B9C28';
  // R2 低差异序列让绿豆铺得均匀，不会成团。
  const list = Array.from({ length: COUNT }, (_, i) => ({
    u: (0.5 + i * 0.7548776662) % 1, v: (0.5 + i * 0.5698402910) % 1,
    x: 0, y: 0, fx: 0, fy: 0, tx: 0, ty: 0, pos: 0, angle: Math.random() * Math.PI * 2, shade: i % SHADES.length,
    top: false, grown: 0, // 最上面一层会发芽，grown 是芽长到了几成
  }));
  let live = list, w = 0, h = 0, dpr = 1, size = 8, env = null, sprites = [], fresh = true;
  let moveStart = 0, moving = false, raf = 0, progress = null;

  function sprite(color) {
    const c = document.createElement('canvas'), s = Math.ceil(size * dpr * 1.1);
    c.width = c.height = s;
    const g = c.getContext('2d');
    g.translate(s / 2, s / 2);
    g.scale(size * dpr / 24, size * dpr / 24);
    paintBean(g, color);
    return c;
  }

  function envelope(pcm) {
    const e = new Float32Array(BINS).fill(.05);
    if (!pcm) return e;
    const step = pcm.length / BINS;
    let max = 1e-4;
    for (let i = 0; i < BINS; i++) {
      const a = Math.floor(i * step), b = Math.min(pcm.length, Math.floor((i + 1) * step));
      let sum = 0;
      for (let j = a; j < b; j++) sum += pcm[j] * pcm[j];
      e[i] = Math.sqrt(sum / Math.max(1, b - a));
      max = Math.max(max, e[i]);
    }
    return e.map((v) => .035 + .965 * Math.pow(v / max, .8));
  }

  const inset = () => 10;

  // 间距松弛：把靠得太近的绿豆互相推开，但不推出波形轮廓。
  function relax(pad, span, mid, half) {
    const gap = size * .92, cols = Math.ceil(w / gap) + 1;
    for (let round = 0; round < 10; round++) {
      const grid = new Map();
      for (let i = 0; i < live.length; i++) {
        const s = live[i], k = Math.floor(s.ty / gap) * cols + Math.floor(s.tx / gap);
        if (grid.has(k)) grid.get(k).push(i); else grid.set(k, [i]);
      }
      for (const [k, cell] of grid) for (const dk of [0, 1, cols - 1, cols, cols + 1]) {
        const other = grid.get(k + dk);
        if (!other) continue;
        for (const i of cell) for (const j of other) {
          if (dk === 0 && j <= i) continue;
          const a = live[i], b = live[j], dx = b.tx - a.tx, dy = b.ty - a.ty, d = Math.hypot(dx, dy) || .01;
          if (d >= gap) continue;
          const push = (gap - d) / d * .4;
          a.tx -= dx * push; a.ty -= dy * push;
          b.tx += dx * push; b.ty += dy * push;
        }
      }
      for (let i = 0; i < live.length; i++) {
        const s = live[i];
        s.tx = Math.max(pad, Math.min(pad + span, s.tx));
        const reach = env[Math.min(BINS - 1, Math.floor((s.tx - pad) / span * BINS))] * half;
        s.ty = Math.max(mid - reach, Math.min(mid + reach, s.ty));
      }
    }
  }

  // 按波形面积分配绿豆：横向取面积的分位点，纵向在该处的振幅内均匀分布。
  function place(animate) {
    if (!w) return;
    const cum = new Float32Array(BINS + 1);
    for (let i = 0; i < BINS; i++) cum[i + 1] = cum[i] + env[i];
    const pad = inset(), span = w - pad * 2, half = h / 2 - Math.min(30, h * .18), area = cum[BINS] / BINS * span * half * 2;
    // 地方小的时候少放几颗，不然会挤成一团
    size = Math.max(6, Math.min(24, Math.sqrt(area / COUNT) * 1.12));
    const before = live.length;
    live = list.slice(0, Math.min(COUNT, Math.round(area * 1.25 / (size * size))));
    sprites = [...SHADES.map((c) => sprite(c)), sprite(PLAYED)];
    for (const s of live) {
      s.fx = s.x; s.fy = s.y;
      const target = s.u * cum[BINS];
      let lo = 0, hi = BINS;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= target) lo = mid; else hi = mid; }
      s.tx = pad + (lo + (target - cum[lo]) / env[lo]) / BINS * span;
      s.ty = h / 2 + (s.v * 2 - 1) * env[lo] * half;
    }
    relax(pad, span, h / 2, half);
    const tops = [];
    for (const [i, s] of live.entries()) {
      s.pos = (s.tx - pad) / span;
      s.top = false; s.grown = 0;
      const k = Math.min(TOPS - 1, Math.floor(s.pos * TOPS));
      if (!tops[k] || s.ty < tops[k].ty) tops[k] = s;
      if (fresh || i >= before) { s.fx = s.tx; s.fy = -size * 2 - s.v * h * .4; }
    }
    for (const s of tops) if (s) s.top = true;
    fresh = false;
    moving = animate && !reduced.matches;
    moveStart = performance.now();
    if (!moving) for (const s of live) { s.x = s.tx; s.y = s.ty; }
    request();
  }

  // 一根芽：弯着往上长，顶上两片小叶子
  function sprout(s) {
    const g = s.grown, tall = size * (1.5 + s.v) * g, lean = (s.u - .5) * size * .9 * g;
    const x = s.x, y = s.y - size * .2, tx = x + lean, ty = y - size * .2 - tall, leaf = size * .36 * g;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = Math.max(1.2, size * .13);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x - lean * .7, y - tall * .5, tx, ty);
    ctx.stroke();
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(tx + side * leaf * .85, ty - leaf * .35, leaf, leaf * .5, side * -.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function draw(now) {
    raf = 0;
    if (moving) {
      let busy = false;
      for (const s of live) {
        const t = Math.min(1, Math.max(0, (now - moveStart - s.u * 180) / 520));
        const k = 1 - Math.pow(1 - t, 3);
        s.x = s.fx + (s.tx - s.fx) * k;
        s.y = s.fy + (s.ty - s.fy) * k;
        if (t < 1) busy = true;
      }
      moving = busy;
    }
    const p = progress ? progress() : null;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = ctx.fillStyle = SPROUT;
    ctx.lineCap = 'round';
    let growing = false;
    for (const s of live) {
      if (!s.top) continue;
      const goal = p !== null && s.pos <= p ? 1 : 0;
      s.grown = reduced.matches || Math.abs(goal - s.grown) < .01 ? goal : s.grown + (goal - s.grown) * .12;
      if (s.grown !== goal) growing = true;
      if (s.grown) sprout(s);
    }
    for (const s of live) {
      if (s.y > h + size || s.y < -size) continue;
      let y = s.y, turn = 0;
      const played = p !== null && s.pos <= p;
      if (played && !reduced.matches) {
        const d = (p - s.pos) / .07;
        if (d < 1) { const k = Math.sin(d * Math.PI); y -= k * size * .5; turn = k * .8; }
      }
      const img = sprites[played ? SHADES.length : s.shade];
      const a = s.angle + turn, cos = Math.cos(a), sin = Math.sin(a);
      ctx.setTransform(cos, sin, -sin, cos, s.x * dpr, y * dpr);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
    }
    if (moving || growing || progress) request();
  }
  const request = () => { if (!raf) raf = requestAnimationFrame(draw); };

  function resize() {
    const nw = canvas.clientWidth, nh = canvas.clientHeight;
    if (!nw || !nh) return;
    w = nw; h = nh;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    place(false);
  }

  env = envelope(null);
  onResize(canvas, resize);

  return {
    layout(pcm) { env = envelope(pcm); place(true); },
    follow(fn) { progress = fn; request(); },
    fraction(clientX) {
      const pad = inset();
      return Math.max(0, Math.min(.98, (clientX - canvas.getBoundingClientRect().left - pad) / (w - pad * 2)));
    },
    canvas,
  };
})();
