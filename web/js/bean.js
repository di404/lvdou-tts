// 各部分共用的绘图和播放工具，以及会说话的绿豆
import { SR, clamp } from './engine.js?v=9';
export { clamp };
export const $ = (id) => document.getElementById(id);
export const reduced = matchMedia('(prefers-reduced-motion: reduce)');
export const INK = '#1D2415', DEEP = '#33561A', STEM = '#5F8F22', MID = '#8DBB3A', LEAF = '#B9D86C', SOFT = '#F1F6E4', AIR = '#2F7FB2', MUTED = '#5F6756';
export const SANS = '"PingFang SC","HarmonyOS Sans SC","Noto Sans CJK SC","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif';
export const lerp = (a, b, p) => a + (b - a) * p;
export const noise = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };

export const onResize = (el, fn) => {
  if (typeof ResizeObserver === 'function') new ResizeObserver(fn).observe(el);
  else { fn(); addEventListener('resize', fn); }
};

// 按需重画的画布：draw 返回 true 就接着画下一帧，滚出屏幕时停下
export function surface(canvas, draw) {
  const ctx = canvas.getContext('2d'), s = { ctx, canvas, w: 0, h: 0, dpr: 1, request };
  let raf = 0, visible = true;
  function frame(now) {
    raf = 0;
    if (!s.w) return;
    ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
    ctx.clearRect(0, 0, s.w, s.h);
    if (draw(ctx, s.w, s.h, now)) request();
  }
  function request() { if (!raf && visible) raf = requestAnimationFrame(frame); }
  onResize(canvas, () => {
    if (!canvas.clientWidth) return;
    s.w = canvas.clientWidth; s.h = canvas.clientHeight; s.dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(s.w * s.dpr); canvas.height = Math.round(s.h * s.dpr);
    cancelAnimationFrame(raf); frame(performance.now());
  });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; request(); }).observe(canvas);
  return s;
}
export function box(g, x, y, w, h, r, fill) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  if (fill) { g.fillStyle = fill; g.fill(); }
}
export function text(g, s, x, y, size, color, weight = 600, align = 'center', family = SANS) {
  g.fillStyle = color; g.font = `${weight} ${size}px ${family}`; g.textAlign = align; g.fillText(s, x, y);
}

// 以原点为中心画一粒绿豆，长 21，侧面有一道白色的种脐；种脐朝下时看不见
export function paintBean(g, color, hilum = true) {
  g.fillStyle = color;
  g.beginPath(); g.ellipse(0, 0, 10.5, 7.6, 0, 0, Math.PI * 2); g.fill();
  if (!hilum) return;
  g.strokeStyle = '#F4FADF'; g.lineWidth = 2; g.lineCap = 'round';
  g.beginPath(); g.moveTo(-3.6, -4.4); g.lineTo(3.6, -4.4); g.stroke();
}

/* ---------- 会说话的绿豆 ---------- */
const LOOKS = {
  lvdou: {}, robot: { robot: 1, color: '#4A5A44' }, child: { size: .74, cheek: 1 }, uncle: { size: 1.06, beard: 1 },
  elf: { size: .68, ears: 1, color: '#5F8F22' }, drama: { lash: 1, cheek: 1, big: 1 }, cold: { color: '#3B7391', scarf: 1, shake: 1 }, crowd: { trio: 1 },
};
// (x, y) 是脚下，s 是半长，mouth 是 0 到 1 的张嘴程度
export function mascot(g, x, y, s, who = 'lvdou', { mouth = 0, t = 0, look = 0, seed = 0, tilt = 0 } = {}) {
  const o = LOOKS[who] || LOOKS.lvdou;
  if (o.trio) {
    one(g, x - s * .82, y - s * .1, s * .56, {}, mouth * .8, t, look, seed + 1, -.06);
    one(g, x + s * .84, y - s * .1, s * .52, { color: '#4D7A28' }, mouth, t, look, seed + 2, .06);
    one(g, x, y, s * .72, {}, mouth, t, look, seed, tilt);
  } else one(g, x + (o.shake ? Math.sin(t * 70) * s * .025 : 0), y, s * (o.size || 1), o, mouth, t, look, seed, tilt);
}
function one(g, x, y, s, o, mouth, t, look, seed, tilt) {
  const m = clamp(mouth) * (o.big ? 1.25 : 1), bl = (t + seed * 1.3) % 3.7, blink = bl < .13 ? Math.abs(bl / .065 - 1) : 1;
  const eye = blink, sq = 1 + m * .05, light = '#F4FADF';
  g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
  g.translate(x, y - s * .8 * sq); g.rotate(tilt); g.scale(1 / Math.sqrt(sq), sq);
  const stroke = (c, w, fn) => { g.strokeStyle = c; g.lineWidth = s * w; g.beginPath(); fn(); g.stroke(); };
  const oval = (c, ox, oy, rx, ry, a = 0) => { g.fillStyle = c; g.beginPath(); g.ellipse(ox, oy, rx, ry, a, 0, 7); g.fill(); };
  if (o.robot) {
    stroke('#8A927E', .08, () => { g.moveTo(0, -s * .7); g.lineTo(0, -s * 1.15); });
    oval(m > .15 ? '#E5633D' : '#F2B9A6', 0, -s * 1.22, s * .13, s * .13);
  } else {
    const lean = Math.sin(t * 2.2 + seed) * s * .1, ty = -s * 1.22, leaf = s * .25;
    stroke('#7FB02F', .09, () => { g.moveTo(0, -s * .72); g.quadraticCurveTo(-lean * .7, -s * .95, lean, ty); });
    for (const d of [-1, 1]) oval('#7FB02F', lean + d * leaf * .85, ty - leaf * .35, leaf, leaf * .5, d * -.5);
  }
  if (o.ears) for (const d of [-1, 1]) { g.fillStyle = o.color; g.beginPath(); g.moveTo(d * s * .8, -s * .3); g.lineTo(d * s * 1.42, -s * .62); g.lineTo(d * s * .92, s * .1); g.fill(); }
  oval(o.color || DEEP, 0, 0, s, s * .8);
  stroke(light, .09, () => g.ellipse(0, 0, s * .8, s * .6, 0, -2.45, -2.02));
  if (o.scarf) { g.fillStyle = '#E5633D'; g.beginPath(); g.moveTo(-s * .83, s * .4); g.quadraticCurveTo(0, s * .82, s * .83, s * .4); g.lineTo(s * .66, s * .62); g.quadraticCurveTo(0, s * 1, -s * .66, s * .62); g.fill(); box(g, s * .3, s * .55, s * .24, s * .42, s * .06, '#E5633D'); }
  for (const d of [-1, 1]) {
    const ex = d * s * .33, ey = -s * .12;
    if (o.robot) { box(g, ex - s * .17, ey - s * .15, s * .34, s * .3, s * .04, '#FFFFFF'); box(g, ex - s * .06, ey - s * .06, s * .12, s * .12, 0, INK); continue; }
    oval('#FFFFFF', ex, ey, s * .17, Math.max(s * .025, s * .2 * eye));
    if (eye > .22) oval(INK, ex + look * s * .07, ey + s * .02, s * .085, s * .11 * Math.min(1, eye * 1.2));
    if (o.lash) stroke(light, .045, () => { for (const k of [.4, .9, 1.4]) { const a = -Math.PI / 2 + d * k; g.moveTo(ex + Math.cos(a) * s * .2, ey + Math.sin(a) * s * .23); g.lineTo(ex + Math.cos(a) * s * .3, ey + Math.sin(a) * s * .34); } });
    if (o.beard) stroke(light, .075, () => { g.moveTo(ex - d * s * .17, ey - s * .27); g.lineTo(ex + d * s * .17, ey - s * .32); });
    if (o.cheek) oval('rgba(236,140,112,.75)', d * s * .6, s * .16, s * .13, s * .08);
  }
  if (o.robot) { const h = s * (.05 + .2 * m); g.fillStyle = light; g.fillRect(-s * .22, s * .28 - h / 2, s * .44, h); g.fillStyle = o.color; for (let i = 1; i < 4; i++) g.fillRect(-s * .23 + i * s * .11, s * .28 - h / 2, s * .025, h); }
  else if (m > .07) oval(light, 0, s * .3, s * (.13 + .07 * m), s * (.03 + .19 * m));
  else stroke(light, .055, () => g.arc(0, s * .19, s * .15, .5, Math.PI - .5));
  if (o.beard) stroke(light, .08, () => { for (const d of [-1, 1]) { g.moveTo(d * s * .04, s * .13); g.quadraticCurveTo(d * s * .18, s * .06, d * s * .32, s * .18); } });
  g.restore();
}

/* ---------- 播放 ---------- */
// 整页同一时刻只播一段声音。begin 必须在点击事件里同步调用，否则 Safari 不允许出声
export const player = (() => {
  let audio = null, source = null, job = null, env = [], start = 0, length = 0;
  const cut = () => { if (source) { source.onended = null; try { source.stop(); } catch (_) { /* 已经停了 */ } source.disconnect(); source = null; } };
  // 离开页面一段时间后，Safari 的 AudioContext 可能再也不出声，状态却仍是 running（WebKit 276016、276687、281566）。
  // 从外面看不出它坏了，所以只要离开过，或者它的时钟停过，就换一个新的。
  let away = false, seen = null;
  const stuck = () => audio.state !== 'running' || !!seen && (performance.now() - seen[0]) / 1000 - (audio.currentTime - seen[1]) > .5;
  function open() {
    if (audio && (away || stuck())) { audio.close().catch(() => {}); audio = null; }
    away = false;
    if (!audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { audio = new AC({ sampleRate: SR }); } catch (_) { audio = new AC(); }
    }
    if (audio.state !== 'running') audio.resume().catch(() => {});
    seen = null;
    const mine = audio;
    setTimeout(() => { if (audio === mine && mine.state === 'running') seen = [performance.now(), mine.currentTime]; }, 500);
  }
  const leave = () => { away = true; };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leave();
    // 回来时声音已经被系统掐断，就结束这一段，按钮恢复成“播放”
    else if (source && audio.state !== 'running') stop();
  });
  addEventListener('pagehide', leave); addEventListener('blur', leave);
  // 拖完旋钮时浏览器不一定还允许出声，所以在按下的那一刻就换好
  for (const type of ['mousedown', 'touchend', 'keydown']) addEventListener(type, () => { if (audio && away && !job) open(); }, true);
  function stop() { cut(); const j = job; job = null; if (j && j.onstop) j.onstop(); }
  // 从 from（0 到 1）开始放 pcm，放完后调用 onstop
  function start_(pcm, from) {
    cut();
    const buf = audio.createBuffer(1, pcm.length, SR);
    buf.copyToChannel(pcm, 0);
    source = audio.createBufferSource();
    source.buffer = buf; source.connect(audio.destination); source.onended = stop;
    length = buf.duration; start = audio.currentTime - from * length;
    source.start(0, from * length);
    env = [];
    for (let i = 0; i < pcm.length; i += 480) { let s = 0; for (let j = i; j < Math.min(pcm.length, i + 480); j += 2) s += pcm[j] * pcm[j]; env.push(Math.sqrt(s / 240)); }
  }
  return {
    stop,
    begin(onstop) {
      stop(); open();
      const mine = job = { onstop, alive: () => job === mine, play(pcm, from = 0) { if (job === mine) start_(pcm, from); }, cancel() { if (job === mine) stop(); } };
      return mine;
    },
    owns: (j) => !!j && job === j,
    time: () => (source ? clamp(audio.currentTime - start - (audio.outputLatency || 0), 0, length) : 0),
    at: (sec) => performance.now() + (start + sec + (audio.outputLatency || 0) - audio.currentTime) * 1000,
    fraction: () => (source ? player.time() / length : 0),
    level: () => (source ? clamp((env[Math.floor(player.time() * SR / 480)] || 0) * 3.6) : 0),
  };
})();
export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
// 播放和停止共用的按钮
export function setPlaying(btn, on, idle = '播放') { btn.classList.toggle('playing', on); btn.querySelector('span').textContent = on ? '停止' : idle; }
// 一排互斥的按钮，点选后调用 fn
export function choices(el, items, value, fn) {
  el.innerHTML = '';
  const mark = (v) => { for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.v === v)); };
  for (const [v, label] of items) { const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.textContent = label; b.onclick = () => { mark(v); fn(v); }; el.append(b); }
  mark(value);
  return mark;
}
