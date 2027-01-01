// 页头横幅：“绿豆”两个字用 892 粒绿豆排成
import { $, onResize, reduced, paintBean } from './bean.js?v=14';

export const logo = (() => {
  const canvas = $('logo'), box = $('word'), ctx = canvas.getContext('2d');
  // 每粒绿豆的位置和朝向，由 scripts/build_wordmark.py 排好。每个字占 100×100 的格子。
  const WORDMARK = { first: 479, cell: 7.784, data: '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' };
  const raw = new DataView(Uint8Array.from(atob(WORDMARK.data), (c) => c.charCodeAt(0)).buffer);
  const list = Array.from({ length: raw.byteLength / 6 }, (_, i) => ({
    char: i < WORDMARK.first ? 0 : 1,
    x: raw.getUint16(i * 6, true) / 512 - 10,
    y: raw.getUint16(i * 6 + 2, true) / 512 - 10,
    a: raw.getUint16(i * 6 + 4, true) / 65535 * Math.PI,
  }));
  list.forEach((s, i) => {
    s.r = (i * 0.7548776662) % 1;
    s.q = (i * 0.5698402910) % 1;
    s.a += (s.r - .5) * .9 + (s.q < .5 ? Math.PI : 0);
    s.dx = s.dy = s.vx = s.vy = 0;
    s.hop = null;
  });

  let w = 0, h = 0, dpr = 1, unit = 1, img = null, raf = 0, last = 0, born = 0, visible = true;
  const mouse = { x: -1e4, y: -1e4 };

  function resize() {
    if (!canvas.clientWidth) return;
    const outer = canvas.getBoundingClientRect(), r = box.getBoundingClientRect();
    w = outer.width; h = outer.height;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    // 哪种排法字更大就用哪种。
    const GAP = 10, row = Math.min(r.width / (200 + GAP), r.height / 100), col = Math.min(r.width / 100, r.height / (200 + GAP));
    const down = col > row;
    unit = Math.max(row, col);
    const left = r.left - outer.left + (r.width - unit * (down ? 100 : 200 + GAP)) / 2;
    const top = r.top - outer.top + (r.height - unit * (down ? 200 + GAP : 100)) / 2;
    for (const s of list) {
      s.hx = left + (s.x + (down ? 0 : s.char * (100 + GAP))) * unit;
      s.hy = top + (s.y + (down ? s.char * (100 + GAP) : 0)) * unit;
    }
    const size = unit * 1.36 * Math.sqrt(WORDMARK.cell) * dpr;
    img = ['#2C4C15', '#33561A', '#3D661E', '#2C4C15', '#33561A'].map((color, i) => {
      const c = document.createElement('canvas');
      c.width = c.height = Math.ceil(size * 1.1);
      const g = c.getContext('2d');
      g.translate(c.width / 2, c.height / 2);
      g.scale(size / 24, size / 24);
      paintBean(g, color, i > 3);
      return c;
    });
    // 改尺寸会清空画布，马上重画，缩放时才不会闪
    cancelAnimationFrame(raf); draw(performance.now());
  }

  // 颠绿豆：每粒按抛物线飞起、翻滚，落回原位后再小跳一下。长度以格子为单位，时间以秒为单位。
  const GRAVITY = 480;
  const airtime = (height) => 2 * Math.sqrt(2 * height / GRAVITY);

  function hopAt(s, now) {
    const { t0, height, turns, drift } = s.hop, t = (now - t0) / 1000;
    if (t <= 0) return { x: 0, y: 0, turn: 0 };
    const up = airtime(height), small = airtime(height * .1);
    if (t < up) return { x: drift * Math.sin(t / up * Math.PI), y: -GRAVITY * t * (up - t) / 2, turn: turns * 2 * Math.PI * t / up };
    if (t < up + small) return { x: 0, y: -GRAVITY * (t - up) * (up + small - t) / 2, turn: 0 };
    return null;
  }

  // 让第 char 个字在 at 时刻（performance.now 的时间）被颠起来。
  function toss(char, at) {
    if (reduced.matches) return;
    const now = performance.now();
    for (const s of list) {
      // 还在空中的继续飞完，只颠已经落下的。
      if (s.char !== char || (s.hop && hopAt(s, now))) continue;
      const a = Math.random(), b = Math.random();
      s.hop = {
        t0: at + Math.abs(s.x - 50) * 1.3 + b * 45,
        height: 8 + 28 * a * a + s.y * .06,
        turns: (b < .5 ? -1 : 1) * (a > .5 ? 2 : 1),
        drift: (s.x - 50) * .1 + (b - .5) * 8,
      };
    }
    request();
  }

  function draw(now) {
    raf = 0;
    if (!born) born = reduced.matches ? -1e6 : now;
    const dt = Math.min(2, (now - last) / 16.7 || 1);
    last = now;
    const reach = unit * 13;
    const damp = Math.pow(.84, dt);
    let busy = false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of list) {
      const mx = s.hx + s.dx - mouse.x, my = s.hy + s.dy - mouse.y, d = Math.hypot(mx, my);
      if (d < reach && !reduced.matches) {
        const f = (1 - d / reach) * unit * .55 * dt;
        s.vx += mx / (d || 1) * f;
        s.vy += my / (d || 1) * f;
      }
      s.vx = (s.vx - s.dx * .07 * dt) * damp;
      s.vy = (s.vy - s.dy * .07 * dt) * damp;
      s.dx += s.vx * dt;
      s.dy += s.vy * dt;
      if (Math.abs(s.vx) + Math.abs(s.vy) + Math.abs(s.dx) + Math.abs(s.dy) > .05) busy = true;
      // 入场：绿豆从上方撒下来，落到各自的位置。
      const t = Math.min(1, Math.max(0, (now - born - s.q * 420 - s.char * 160) / 620));
      if (t < 1) busy = true;
      const k = Math.pow(1 - t, 3);
      const hop = s.hop && hopAt(s, now);
      if (hop) busy = true; else s.hop = null;
      const x = s.hx + s.dx + (s.r - .5) * unit * 60 * k + (hop ? hop.x * unit : 0);
      const y = s.hy + s.dy - (s.hy + unit * 8) * k + (hop ? hop.y * unit : 0);
      const a = s.a + k * 5 + (s.dx + s.dy) * .03 + (hop ? hop.turn : 0), c = Math.cos(a), n = Math.sin(a);
      // 翻滚时绿豆会侧过身，看起来变窄。
      const thin = hop ? .5 + .5 * Math.abs(Math.cos(hop.turn * 1.5)) : 1;
      ctx.setTransform(c * thin, n * thin, -n, c, x * dpr, y * dpr);
      const pic = img[Math.floor(s.r * img.length)];
      ctx.drawImage(pic, -pic.width / 2, -pic.height / 2);
    }
    if (busy) request();
  }
  const request = () => { if (!raf && visible && img) raf = requestAnimationFrame(draw); };

  const hero = $('hero');
  hero.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top;
    request();
  });
  for (const type of ['pointerleave', 'pointercancel']) hero.addEventListener(type, () => { mouse.x = mouse.y = -1e4; request(); });
  // 窗口变宽时文字框不一定变，画布会变，两个都要看
  onResize(box, resize); onResize(canvas, resize);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; request(); }).observe(hero);
  new IntersectionObserver(([e]) => {
    $('top').classList.toggle('solid', !e.isIntersecting);
    document.querySelector('meta[name="theme-color"]').content = e.isIntersecting ? '#B9D86C' : '#FFFFFF';
  }, { rootMargin: '-64px 0px 0px' }).observe(hero);
  const moved = () => $('top').classList.toggle('moved', scrollY > 4);
  addEventListener('scroll', moved, { passive: true }); moved();

  return { toss };
})();
