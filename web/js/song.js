// 唱歌和说唱
import { $, DEEP, INK, LEAF, MID, box, choices, clamp, download, lerp, mascot, player, reduced, setPlaying, surface, text } from './bean.js';
import { FPS, LEAD, PLAIN, SR, degree, drum, labels, pluck, rap, sing, syllablesOf, tick, toReading, tts, voiceOf, wav } from './engine.js';
import { SONGS, harmony, randomSong } from './songs.js';

const SINGERS = { lvdou: { shift: 0, tract: 1 }, child: { shift: 5, tract: 1.2 }, uncle: { shift: -12, tract: .85 }, robot: { shift: 0, tract: 1 } };
const RAP = '我是绿豆个头很小\n说起话来一点不少\n不用联网不用排队\n打开网页马上就会';
const btn = $('songPlay'), lyric = $('songText'), save = $('songSave');
let kind = 'sing', song, form = 'solo', singer = 'lvdou', bpm = 104, rapBpm = 96, rapText = RAP, words = [], page = 0, sync = 0, job = null, take = null, drag = null, lines = [], ready = false;
const flat = () => [].concat(...song.lines);
const total = () => flat().reduce((a, n) => a + n[1], 0);

/* ---------- 歌词 ---------- */
// 字比音少，剩下的音唱“啦”；字比音多，多出来的不唱
async function readLyrics() {
  const mine = ++sync;
  if (kind === 'sing') {
    const reading = await toReading(lyric.value), py = syllablesOf(reading), names = labels(lyric.value, reading);
    if (mine !== sync) return false;
    words = flat().map((_, i) => (i < py.length ? [py[i], names[i]] : ['la1', '啦']));
  } else {
    const out = [];
    for (const l of lyric.value.split('\n').filter((v) => v.trim()).slice(0, 8)) { const r = (await toReading(l)).replace(/\n/g, ' '), py = syllablesOf(r), names = labels(l, r); if (py.length) out.push(py.map((p, i) => [p, names[i], i * 14 / py.length])); }
    if (mine !== sync) return false;
    // 落在十六分音符上；一行字太多时才用更密的节奏
    lines = out.map((l) => l.map(([p, n, at]) => [p, n, l.length > 14 ? at : Math.floor(at)]));
  }
  take = null; s.request();
  return true;
}

/* ---------- 合成 ---------- */
const beatSec = () => 60 / (kind === 'sing' ? bpm : rapBpm);
const T0 = LEAD / FPS;
const partsOf = () => {
  const list = flat(), notes = list.map((n) => degree(n[0], song.key)), beats = list.map((n) => n[1]), me = SINGERS[singer], up = me.shift > 0 ? me.shift : 0;
  const lead = { who: singer, notes, beats, shift: me.shift, tract: me.tract, delay: 0, gain: 1 };
  if (form === 'chorus') { const h = harmony(song, notes, beats); return [lead, { who: 'child', notes: h.high, beats, shift: up, tract: 1.17, delay: 0, gain: .5 }, { who: 'uncle', notes: h.bass, beats, shift: up, tract: .85, delay: 0, gain: .62 }]; }
  if (form === 'round') return [lead].concat(['lvdou', 'child', 'uncle', 'robot'].filter((w) => w !== singer).slice(0, 2).map((who, i) => ({ who, notes, beats, shift: who === 'child' ? (up ? 0 : 12) : up + (who === 'uncle' ? -12 : 0), tract: SINGERS[who].tract, delay: (i + 1) * song.round, gain: .75 })));
  return [lead];
};
async function make(alive) {
  const ex = await tts(), bs = beatSec();
  if (kind === 'rap') {
    const step = bs / 4 * FPS, onset = [], py = [];
    lines.forEach((l, i) => { py.push(l.map((w) => w[0]).join(' ')); for (const w of l) onset.push(LEAD + (i * 16 + w[2]) * step); });
    if (!onset.length) return null;
    onset.push(LEAD + (lines.length * 16 - 1) * step);
    const voice = Object.assign({}, PLAIN, voiceOf(singer).v), x = rap(ex, py.join(' _ '), { onset, voice }), out = new Float32Array(Math.round((T0 + lines.length * 4 * bs + .9) * SR));
    x.forEach((v, i) => { if (i < out.length) out[i] = v * .95; });
    if ($('songBand').checked) for (let b = 0; b <= lines.length; b++) {
      const at = (n) => T0 + (b * 16 + n) * bs / 4;
      drum(out, at(0), 'kick', .34);
      if (b === lines.length) { pluck(out, at(0), 33, .2, .8); break; }
      for (const n of [6, 10]) drum(out, at(n), 'kick', .28);
      for (const n of [4, 12]) drum(out, at(n), 'snare', .3);
      for (let n = 0; n < 16; n += 2) drum(out, at(n), 'hat', n % 4 ? .24 : .16);
      const root = [33, 29, 31, 28][b % 4];
      for (const n of [0, 6, 10]) pluck(out, at(n), root + 12, .17, .5);
    }
    return out.map((v) => Math.tanh(v));
  }
  const parts = partsOf(), len = total() + parts[parts.length - 1].delay, out = new Float32Array(Math.round((T0 + len * bs + 1) * SR));
  let k = 0;
  const py = song.lines.map((l) => l.map(() => words[k++][0]).join(' ')).join(' _ ');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], x = sing(ex, py, Object.assign({ bpm, singer: p.who, seed: i + 1 }, p)), o = Math.round(p.delay * bs * SR);
    for (let j = 0; j < x.length && o + j < out.length; j++) out[o + j] += x[j] * p.gain * (parts.length > 1 ? .8 : 1);
    await tick();
    if (!alive()) return null;
  }
  if ($('songBand').checked) {
    const up = SINGERS[singer].shift > 0 ? SINGERS[singer].shift : 0, bar = song.bar || 4;
    for (let b = 0; b < len; b++) {
      const root = song.chords[Math.floor(b / 2) % song.chords.length], note = (d) => { let m = degree(root + d, song.key) + up; while (m > song.key + up + 9) m -= 12; return m; };
      if (b % 2 === 0 && bar === 4 || b % bar === 0) pluck(out, T0 + b * bs, note(0) - 12, .13, 1.4);
      for (const [q, d] of [[0, [0, 4, 2, 4][b % 4]], [.5, [2, 2, 4, 2][b % 4]]]) pluck(out, T0 + (b + q) * bs, note(d), .06);
    }
    pluck(out, T0 + len * bs - bs * .02, degree(0, song.key) + up - 12, .1, .9);
  }
  return out.map((v) => Math.tanh(v));
}
async function play(fromBeat = 0) {
  const mine = job = player.begin(() => { setPlaying(btn, false); s.request(); });
  setPlaying(btn, true);
  try {
    if (!take) {
      if (!await readLyrics()) { mine.cancel(); return; }
      await tick();
      const x = await make(mine.alive);
      if (!mine.alive()) return;
      if (!x) { mine.cancel(); return; }
      take = x;
    }
    mine.play(take, clamp((T0 + fromBeat * beatSec() - .12) * SR / take.length));
    s.request();
  } catch (e) { console.error(e); mine.cancel(); }
}
const again = () => { take = null; s.request(); if (ready) play(); };

/* ---------- 画面 ---------- */
let geo = null;
const NIGHT = '#1B2C0F', CELL = '#2C4419', PALE = '#DCEBB4';
const s = surface($('songCanvas'), (g, w, h, now) => {
  const live = player.owns(job) && player.fraction() > 0, beat = live ? (player.time() - T0) / beatSec() : -1, t = now / 1000;
  g.fillStyle = NIGHT; g.fillRect(0, 0, w, h);
  if (kind === 'rap') drawRap(g, w, h, beat, t, live); else if (words.length) drawSong(g, w, h, beat, t, live);
  return player.owns(job) || !!drag;
});
function drawSong(g, w, h, beat, t, live) {
  const list = flat(), all = total(), pages = w < 640 && all > 16 ? 2 : 1, per = all / pages, parts = partsOf();
  if (live && pages > 1) { const lead = parts.map((p) => beat - p.delay).find((b) => b < all) || 0, p = clamp(Math.floor((lead + .3) / per), 0, 1); if (p !== page) { page = p; markPage(String(p)); } }
  if (pages === 1) page = 0;
  $('songPages').hidden = pages === 1;
  const round = form === 'round', layers = round ? [parts[0]] : parts, ms = [].concat(...layers.map((p) => p.notes)), lo = Math.min(...ms), hi = Math.max(...ms);
  const bw = w / per, x = (b) => (b - page * per) * bw, nh = form === 'chorus' ? 30 : clamp(h / 9, 32, 44), top = 78, row = Math.min(form === 'chorus' ? 9 : 17, (h - top - nh - 24) / Math.max(1, hi - lo)), off = (h - top - 24 - nh - row * (hi - lo)) / 2, y = (m) => top + off + (hi - m) * row;
  for (let b = 0; b <= per; b += song.bar || 4) box(g, b * bw - .5, 0, 1, h, 0, '#2A4118');
  const on = [];
  list.reduce((a, n) => { on.push(a); return a + n[1]; }, 0);
  geo = { x, y, on, nh, list, hi, page, per };
  layers.forEach((p, v) => list.forEach((n, i) => {
    const nx = x(on[i]), nw = n[1] * bw - Math.min(4, bw * .12);
    if (nx < -2 || nx >= w - 2) return;
    let fill = 0, pop = 0;
    for (const q of round ? parts : [p]) { const b = beat - q.delay; fill = Math.max(fill, live ? clamp((b - on[i]) / n[1]) : 0); if (live && !reduced.matches) pop = Math.max(pop, Math.sin(Math.PI * clamp((b - on[i]) * 3)) * 4); }
    const yy = y(p.notes[i]) + pop, held = drag && drag.i === i && !v;
    box(g, nx, yy, nw, nh, Math.min(10, nh / 2), held ? LEAF : CELL);
    if (fill > 0) { g.save(); g.beginPath(); g.rect(nx, yy, nw * fill, nh); g.clip(); box(g, nx, yy, nw, nh, Math.min(10, nh / 2), v ? '#62833A' : MID); g.restore(); }
    if (!v) { const c = words[i][1], z = Math.min(nh * .56, nw / (c.length > 1 ? c.length * .62 : 1.05)); text(g, c, nx + nw / 2, yy + nh / 2 + z * .36, z, held || fill > .5 ? INK : PALE, 600); }
  }));
  // 绿豆踩着音符跳
  parts.forEach((p, v) => {
    const b = live ? beat - p.delay : -1;
    let k = -1;
    while (k + 1 < list.length && b >= on[k + 1]) k++;
    if (live && b > all + 1 || round && live && b < -1) return;
    if (round && !live && v) return;
    if (form === 'chorus' || v === 0 || round) {
      const c = Math.max(0, k), n = Math.min(list.length - 1, k + 1), jump = clamp(.3 / beatSec(), .2, list[c][1]), q = k < 0 || k >= list.length - 1 ? +(k < 0) : clamp((b - on[n] + jump) / jump), mid = (i) => x(on[i] + Math.min(1, list[i][1]) / 2);
      const px = lerp(mid(c), mid(n), k < 0 ? 0 : q), py = lerp(y(p.notes[c]), y(p.notes[n]), k < 0 ? 0 : q) - (k < 0 ? 0 : Math.sin(q * Math.PI) * 26) + 3, z = form === 'chorus' ? 15 : clamp(bw * .62, 19, 27);
      const inside = k >= 0 && k < list.length && b < all;
      if (px > 0 && px < w) mascotLight(g, clamp(px, z * 1.15, w - z * 1.15), py, z, p.who, inside ? player.level() : 0, t + v, live && !reduced.matches ? Math.sin(b * Math.PI) * .1 : 0);
    }
  });
}
// 深色背景上给绿豆加一圈浅色的边
function mascotLight(g, x, y, z, who, mouth, t, tilt) {
  const k = { child: .74, giant: 1.3, uncle: 1.06 }[who] || 1;
  g.fillStyle = PALE; g.beginPath(); g.ellipse(x, y - z * k * .8, z * k * 1.1, z * k * .9, 0, 0, 7); g.fill();
  mascot(g, x, y, z, who, { mouth, t, tilt });
}
function drawRap(g, w, h, beat, t, live) {
  $('songPages').hidden = true;
  const n = Math.max(4, lines.length), gap = 10, rh = Math.min(74, (h - 36 - gap * (n - 1)) / n), y0 = (h - (rh * n + gap * (n - 1))) / 2 + 8, cw = w / 16, st = live ? beat * 4 : -1;
  for (let r = 0; r < n; r++) for (let c = 0; c < 16; c++) box(g, c * cw + 1.5, y0 + r * (rh + gap), cw - 3, rh, 5, live && Math.floor(st) === r * 16 + c ? '#476628' : c % 4 ? '#22370F' : CELL);
  lines.forEach((l, r) => l.forEach(([, name, at], i) => {
    const next = i + 1 < l.length ? l[i + 1][2] : Math.min(16, at + 3), d = st - r * 16 - at, on = live && d >= 0 && d < next - at, z = Math.min(rh * .5, cw * (next - at) * (name.length > 1 ? .4 : .8)), bw = Math.max(cw - 3, (next - at) * cw - 3);
    const up = on && !reduced.matches ? Math.sin(Math.PI * clamp(d / 1.2)) * 6 : 0;
    box(g, at * cw + 1.5, y0 + r * (rh + gap) - up, bw, rh, 7, on ? LEAF : live && d >= 0 ? MID : '#3F5C24');
    text(g, name, at * cw + bw / 2, y0 + r * (rh + gap) + rh / 2 + z * .36 - up, z, on || live && d >= 0 ? INK : PALE, 700);
  }));
  if (!live) return;
  const r = clamp(Math.floor(st / 16), 0, n - 1), c = clamp(st - r * 16, 0, 15.4), bob = reduced.matches ? 0 : Math.abs(Math.sin(st / 4 * Math.PI)) * 7;
  mascotLight(g, (c + .5) * cw, y0 + r * (rh + gap) + 4 - bob, clamp(cw * .5, 14, 24), singer, player.level(), t, reduced.matches ? 0 : Math.sin(st / 4 * Math.PI) * .16);
}

/* ---------- 拖动音符 ---------- */
const hit = (e) => {
  if (kind !== 'sing' || !geo) return -1;
  const r = s.canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, lead = geo.list.map((n) => degree(n[0], song.key));
  return geo.list.findIndex((n, i) => px >= geo.x(geo.on[i]) && px < geo.x(geo.on[i] + n[1]) && Math.abs(py - geo.y(lead[i]) - geo.nh / 2) < geo.nh / 2 + 7);
};
s.canvas.addEventListener('pointerdown', (e) => {
  const i = hit(e);
  if (i < 0) return;
  if (player.owns(job)) player.stop();
  const r = s.canvas.getBoundingClientRect();
  drag = { i, was: geo.list[i][0], grab: e.clientY - r.top - geo.y(degree(geo.list[i][0], song.key)), y: geo.y };
  s.canvas.setPointerCapture(e.pointerId); s.request();
});
s.canvas.addEventListener('pointermove', (e) => {
  if (!drag) { s.canvas.style.cursor = hit(e) >= 0 ? 'ns-resize' : 'default'; return; }
  const y = e.clientY - s.canvas.getBoundingClientRect().top - drag.grab;
  let best = 0;
  for (let d = -5; d <= 8; d++) if (Math.abs(drag.y(degree(d, song.key)) - y) < Math.abs(drag.y(degree(best, song.key)) - y)) best = d;
  geo.list[drag.i][0] = best;
});
for (const type of ['pointerup', 'pointercancel']) s.canvas.addEventListener(type, () => {
  if (!drag) return;
  const { i } = drag;
  drag = null; take = null;
  // 从这一句的开头放，马上能听到改完的效果
  let beat = 0, start = 0, k = 0;
  for (const l of song.lines) { start = beat; k += l.length; if (i < k) break; beat += l.reduce((a, n) => a + n[1], 0); }
  play(start);
});
s.canvas.addEventListener('touchstart', (e) => { if (hit(e.touches[0]) >= 0) e.preventDefault(); }, { passive: false });

/* ---------- 控件 ---------- */
function showForms() {
  const list = [['solo', '独唱'], ['chorus', '合唱']].concat(song.round ? [['round', '轮唱']] : []);
  if (!list.some(([v]) => v === form)) form = 'solo';
  choices($('songForm'), list, form, (v) => { form = v; again(); });
}
const showBpm = () => { const v = kind === 'sing' ? bpm : rapBpm, i = $('songBpm'); i.value = v; $('songBpmText').textContent = v; i.style.setProperty('--p', `${(v - i.min) / (i.max - i.min) * 100}%`); };
const fit = () => { lyric.style.height = 'auto'; lyric.style.height = `${lyric.scrollHeight}px`; };
function pickSong(id) {
  const from = id === 'random' ? randomSong() : SONGS.find((v) => v.id === id);
  song = Object.assign({}, from, { lines: from.lines.map((l) => l.map((n) => n.slice())) });
  bpm = song.bpm; page = 0; lyric.value = song.lyrics; showForms(); showBpm(); fit();
}
function setKind(k) {
  if (kind === 'rap') rapText = lyric.value;
  kind = k;
  $('songList').hidden = $('songForm').hidden = k === 'rap';
  if (k === 'rap') lyric.value = rapText; else pickSong(song.id === 'random' ? 'star' : song.id);
  if (k === 'sing') markSong(song.id);
  lyric.setAttribute('aria-label', k === 'rap' ? '说唱歌词，每行一小节' : '歌词');
  showBpm(); fit();
}
const markSong = choices($('songList'), SONGS.map((v) => [v.id, v.name]).concat([['random', '随机写一段']]), 'star', (id) => { pickSong(id); again(); });
const markPage = choices($('songPages'), [['0', '前半段'], ['1', '后半段']], '0', (v) => { page = +v; s.request(); });
choices($('songKind'), [['sing', '唱歌'], ['rap', '说唱']], 'sing', (k) => { setKind(k); again(); });
choices($('songSinger'), Object.keys(SINGERS).map((id) => [id, voiceOf(id).name]), 'lvdou', (v) => { singer = v; again(); });
$('songBand').onchange = again;
$('songBpm').oninput = () => { const v = +$('songBpm').value; if (kind === 'sing') bpm = v; else rapBpm = v; take = null; showBpm(); };
$('songBpm').onchange = again;
let timer = 0;
lyric.oninput = () => { fit(); if (player.owns(job)) player.stop(); clearTimeout(timer); timer = setTimeout(() => { if (ready) readLyrics(); }, 200); };
btn.onclick = () => (player.owns(job) ? player.stop() : play());
save.onclick = async () => { if (!take) { if (!await readLyrics()) return; take = await make(() => true); } if (take) download(wav(take), 'lvdou-song.wav'); };
pickSong('star');
words = flat().map(() => ['la1', '']);
export const begin = () => { ready = true; btn.disabled = save.disabled = false; readLyrics(); };
