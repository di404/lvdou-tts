// 唱歌和说唱
import { $, DEEP, INK, LEAF, MID, box, choices, clamp, download, lerp, mascot, player, reduced, setPlaying, surface, text } from './bean.js?v=14';
import { FPS, LEAD, PLAIN, SR, degree, drum, labels, pluck, rap, sing, syllablesOf, tick, toReading, tts, voiceOf, wav } from './engine.js?v=14';
import { BLANK, SONGS, chordsOf, harmony, openSong, randomSong, warp } from './songs.js?v=14';

const SINGERS = { lvdou: { shift: 0, tract: 1 }, child: { shift: 5, tract: 1.2 }, uncle: { shift: -12, tract: .85 }, robot: { shift: 0, tract: 1 } };
const RAP = '我是绿豆个头很小\n说起话来一点不少\n不用联网不用排队\n打开网页马上就会';
const btn = $('songPlay'), lyric = $('songText'), save = $('songSave');
let kind = 'sing', song, form = 'solo', singer = 'lvdou', bpm = 104, rapBpm = 96, rapText = RAP, singText = '', words = [], page = 0, sync = 0, job = null, take = null, drag = null, hover = null, edits = [], lines = [], ready = false;
let sung = null, spare = null, focus = -1, free = null;  // 上次的歌词、刚删掉的音、要翻到的音、自由编辑里写的曲子
let cue = null, begun = 0, leap = null;  // 从哪个音开始唱（空着就是从头）、这次播放是从第几个音开始的、绿豆正在跳过去的动作
const total = () => song.notes.reduce((a, n) => a + n[1], 0);
// 每句从第几个音开始。加过音以后，按歌词里的标点分句
const starts = () => (song.notes.length === song.base ? song.starts : words.map((_, i) => i).filter((i) => !i || words[i][2]));

/* ---------- 歌词 ---------- */
// 让音符跟上歌词：对比改动前后的歌词，在多打了字的地方加音，在删了字的地方减音，别的字不受影响。
// 曲子原有的音数是下限，字不够时剩下的音唱“啦”
function fitNotes(keys) {
  const old = sung || keys, list = song.notes, most = Math.min(old.length, keys.length), d = Math.max(song.base, keys.length) - list.length;
  let p = 0, q = 0;
  while (p < most && old[p] === keys[p]) p++;
  while (q < most - p && old[old.length - 1 - q] === keys[keys.length - 1 - q]) q++;
  sung = keys;
  if (d > 0) {
    // 刚在这里删过字，就把删掉的音放回来，这样改错字不会丢掉调好的音；否则接着前一个音的高度
    const at = keys.length - q - d, mine = spare && spare.at === at, add = mine ? spare.notes.splice(0, d) : [];
    while (add.length < d) { const near = add[add.length - 1] || list[at - 1] || list[at]; add.push([near ? near[0] : 0, 1, 0]); }
    list.splice(at, 0, ...add);
    if (view) view.beats.splice(at, 0, ...add.map(() => 0));
    spare = mine && spare.notes.length ? { at: at + d, notes: spare.notes } : null;
    focus = at + d - 1;
  } else if (d < 0) {
    const gone = [];
    for (let i = keys.length - q; i < old.length - q; i++) gone.push(i);
    gone.sort((a, b) => !!list[a][2] - !!list[b][2] || b - a).length = -d;  // 先减后来加的音
    gone.sort((a, b) => a - b);
    const notes = gone.map((i) => list[i]), at = gone[0];
    for (const i of gone.reverse()) { list.splice(i, 1); if (view) view.beats.splice(i, 1); }
    if (spare && spare.at === at - d) notes.push(...spare.notes); else if (spare && spare.at === at) notes.unshift(...spare.notes);
    spare = list.length ? { at, notes } : null;
    focus = Math.max(0, at - 1);
  }
  showUndo(); showCue();
}
async function readLyrics() {
  const mine = ++sync;
  if (kind === 'sing') {
    const reading = await toReading(lyric.value), py = syllablesOf(reading), names = labels(lyric.value, reading);
    if (mine !== sync) return false;
    const breaks = [];  // 这个字前面有没有标点
    let after = false;
    for (const v of reading.match(/[A-Za-zü:]+[1-5]|[^A-Za-zü:1-5 ]/g) || []) if (/[1-5]$/.test(v)) { breaks.push(after); after = false; } else after = true;
    fitNotes(py.map((v) => v.slice(0, -1)));
    words = song.notes.map((_, i) => (i < py.length ? [py[i], names[i], breaks[i]] : ['la1', '啦', false]));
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

/* ---------- 从哪里开始唱 ---------- */
// 绿豆站在哪个字上，就从哪个字开始唱。记的是音符本身，前面加字减字都不会错位
const cueAt = () => Math.max(0, song.notes.indexOf(cue));
const showCue = () => { $('songTop').hidden = kind === 'rap' || !cueAt(); };
function moveCue(i) {
  const was = cueAt();
  cue = i ? song.notes[i] : null;
  if (was !== i) leap = { from: was, at: performance.now() };
  showCue(); s.request();
}
// 改过一个音以后，从它所在的那一句开始唱。绿豆已经站在这一句里、这个音之前，就不用动
function cueLine(i) {
  const line = starts().filter((v) => v <= i).pop() || 0, at = cueAt();
  if (at < line || at > i) moveCue(line);
}

/* ---------- 合成 ---------- */
const beatSec = () => 60 / (kind === 'sing' ? bpm : rapBpm);
const T0 = LEAD / FPS;
const partsOf = () => {
  const list = song.notes, notes = list.map((n) => degree(n[0], song.key)), beats = list.map((n) => n[1]), me = SINGERS[singer], up = me.shift > 0 ? me.shift : 0;
  const lead = { who: singer, notes, beats, shift: me.shift, tract: me.tract, delay: 0, gain: 1 };
  if (form === 'chorus') { let at = 0; const chord = chordsOf(song), h = harmony(song.key, notes, beats.map((b) => { at += b; return chord(at - b); })); return [lead, { who: 'child', notes: h.high, beats, shift: up, tract: 1.17, delay: 0, gain: .5 }, { who: 'lvdou', notes: h.low, beats, shift: up, tract: 1, delay: 0, gain: .62 }]; }
  if (form === 'round') return [lead].concat(['lvdou', 'child', 'uncle', 'robot'].filter((w) => w !== singer).slice(0, 2).map((who, i) => ({ who, notes, beats, shift: who === 'child' ? (up ? 0 : 12) : up + (who === 'uncle' ? -12 : 0), tract: SINGERS[who].tract, delay: warp((i + 1) * song.round, list.map((n) => n[2]), beats), gain: .75 })));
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
  if (!song.notes.length) return null;
  const parts = partsOf(), len = total() + parts[parts.length - 1].delay, out = new Float32Array(Math.round((T0 + len * bs + 1) * SR));
  const from = starts(), py = words.map((v, i) => (i && from.includes(i) ? '_ ' : '') + v[0]).join(' ');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], x = sing(ex, py, Object.assign({ bpm, singer: p.who, seed: i + 1 }, p)), o = Math.round(p.delay * bs * SR);
    for (let j = 0; j < x.length && o + j < out.length; j++) out[o + j] += x[j] * p.gain * (parts.length > 1 ? .8 : 1);
    await tick();
    if (!alive()) return null;
  }
  if ($('songBand').checked) {
    // 伴奏的拍子一直是稳的；改过长短以后，和弦仍然跟着原来那个字走
    const chord = chordsOf(song), up = SINGERS[singer].shift > 0 ? SINGERS[singer].shift : 0, bar = song.bar || 4;
    for (let b = 0; b < len; b++) {
      const root = chord(b), note = (d) => { let m = degree(root + d, song.key) + up; while (m > song.key + up + 9) m -= 12; return m; };
      if (b % 2 === 0 && bar === 4 || b % bar === 0) pluck(out, T0 + b * bs, note(0) - 12, .13, 1.4);
      for (const [q, d] of [[0, [0, 4, 2, 4][b % 4]], [.5, [2, 2, 4, 2][b % 4]]]) if (b + q < len) pluck(out, T0 + (b + q) * bs, note(d), .06);
    }
    pluck(out, T0 + len * bs - bs * .02, degree(song.notes[song.notes.length - 1][2] ? 0 : chord(total() - .01), song.key) + up - 12, .1, .9);
  }
  return out.map((v) => Math.tanh(v));
}
async function play() {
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
    begun = kind === 'sing' ? cueAt() : 0;
    const skip = Math.max(0, Math.round((T0 - .12 + song.notes.slice(0, begun).reduce((a, n) => a + n[1], 0) * beatSec()) * SR));
    let x = take;
    // 从中间开始时渐强进入，听不到前一个字的尾巴
    if (begun) { x = take.slice(); for (let i = 0, n = .1 * SR; i < n && skip + i < x.length; i++) x[skip + i] *= (i / n) ** 2; }
    mine.play(x, clamp(skip / x.length));
    s.request();
  } catch (e) { console.error(e); mine.cancel(); }
}
const again = () => { take = null; s.request(); if (ready) play(); };

/* ---------- 画面 ---------- */
let geo = null, view = null, shownTab = null;
const CELL = '#DCEAB5', SUB = '#EBF2D9', SUB_ON = '#BDD68A', PALE = '#FFFFFF';
const s = surface($('songCanvas'), (g, w, h, now) => {
  const live = player.owns(job) && player.fraction() > 0, beat = live ? (player.time() - T0) / beatSec() : -1, t = now / 1000;
  if (kind === 'rap') drawRap(g, w, h, beat, t, live); else if (drawSong(g, w, h, beat, t, live, now)) return true;
  return player.owns(job) || !!drag;
});
function drawSong(g, w, h, beat, t, live, now) {
  const list = song.notes, all = total(), bar = song.bar || 4;
  if (!list.length) {
    const z = clamp(w / 40, 19, 24);
    showPages(1); geo = view = null;
    for (let b = 1; b < 4; b++) box(g, b * w / 4 - .5, 0, 1, h, 0, '#E6ECDA');
    mascot(g, z * 1.5, h * .62, z, singer, { t });
    return false;
  }
  const parts = partsOf();
  let pages = Math.ceil(all / (w < 640 ? 20 : 40)), goal = pages > 1 ? Math.ceil(all / pages / bar) * bar : Math.max(all, w < 640 ? 8 : 16);
  const round = form === 'round', layers = round ? [parts[0]] : parts, ms = [].concat(...layers.map((p) => p.notes)), lo = Math.min(...ms), hi = Math.max(...ms);
  const nh = form === 'chorus' ? 24 : clamp(h / 8, 30, 40), sizeOf = (per) => (form === 'chorus' ? 15 : clamp(w / per * .62, 19, 24)), top = sizeOf(goal) * 2.5 + 16;
  // 音高 m 画在 base - m * row 的高度
  let row = Math.min(form === 'chorus' ? 9 : 17, (h - top - nh - 10) / Math.max(1, hi - lo)), base = top + (h - top - 10 - nh - row * (hi - lo)) / 2 + hi * row;
  // 拖动时画面的比例和位置都不变，音符才跟得住手；松手后再平滑地移到合适的位置
  if (drag && view) { pages = view.pages; goal = view.goal; row = view.row; base = view.base; }
  if (!view) view = { per: goal, row, base, beats: list.map((n) => n[1]), now };
  const step = reduced.matches ? 1 : 1 - Math.exp(-Math.min(50, now - view.now) / 45);
  let moving = false;
  const ease = (a, b) => { if (Math.abs(a - b) < .004) return b; moving = true; return lerp(a, b, step); };
  view = { pages, goal, now, per: drag ? view.per : ease(view.per, goal), row: ease(view.row, row), base: ease(view.base, base), beats: list.map((n, i) => ease(view.beats[i], n[1])) };
  const per = view.per;
  if (focus >= 0 && !live) { page = clamp(Math.floor(list.slice(0, focus).reduce((a, n) => a + n[1], 0) / goal), 0, pages - 1); markPage(String(page)); }
  focus = -1;
  if (live && pages > 1) { const lead = parts.map((p) => beat - p.delay).find((b) => b < all) || 0, p = clamp(Math.floor((lead + .3) / goal), 0, pages - 1); if (p !== page) { page = p; markPage(String(p)); } }
  showPages(pages);
  const tabs = $('songPages'), tab = tabs.children[page];
  if (tabs.scrollWidth > tabs.clientWidth && tab !== shownTab) { shownTab = tab; tabs.scrollLeft = tab.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2; }
  const bw = w / per, x = (b) => (b - page * per) * bw, size = sizeOf(per), at0 = view.base, tall = view.row, y = (m) => at0 - m * tall;
  if (drag && drag.part === 1) for (let b = STEP; b < per; b += STEP) box(g, b * bw - .5, 0, 1, h, 0, b % 1 ? '#F4F7EC' : '#E6ECDA');
  for (let b = bar; b < per; b += bar) box(g, b * bw - .5, 0, 1, h, 0, drag && drag.part === 1 ? '#C9D4B4' : '#E6ECDA');
  // on 是每个音真正的开始时间，at 是画面上的位置，缩放的过程中两者会差一点
  const on = [], at = [0];
  list.reduce((a, n) => { on.push(a); return a + n[1]; }, 0);
  view.beats.forEach((n, i) => at.push(at[i] + n));
  geo = { x, y, at, nh, bw, list };
  layers.forEach((p, v) => list.forEach((n, i) => {
    const nx = x(at[i]), nw = view.beats[i] * bw - Math.min(4, bw * .12);
    if (nx < -2 || nx >= w - 2 || nw < 1) return;
    let fill = 0, pop = 0;
    for (const q of round ? parts : [p]) { const b = beat - q.delay; fill = Math.max(fill, live ? clamp((b - on[i]) / n[1]) : 0); if (live && !reduced.matches) pop = Math.max(pop, Math.sin(Math.PI * clamp((b - on[i]) * 3)) * 4); }
    const yy = y(p.notes[i]) + pop, held = drag && drag.i === i && !v;
    box(g, nx, yy, nw, nh, Math.min(10, nh / 2), held ? LEAF : v ? SUB : CELL);
    if (fill > 0) { g.save(); g.beginPath(); g.rect(nx, yy, nw * fill, nh); g.clip(); box(g, nx, yy, nw, nh, Math.min(10, nh / 2), v ? SUB_ON : MID); g.restore(); }
    if (!v) { const c = words[i][1], z = Math.min(nh * .56, nw / (c.length > 1 ? c.length * .62 : 1.05)); text(g, c, nx + nw / 2, yy + nh / 2 + z * .36, z, INK, 600); }
    if (!v && (held ? drag.part === 1 : !drag && hover && hover.i === i)) box(g, nx + nw - 5.5, yy + nh * .3, 2.5, nh * .4, 1.25, held || hover.edge ? DEEP : MID);
  }));
  // 绿豆踩着音符跳
  parts.forEach((p, v) => {
    const b = live ? beat - p.delay : -1;
    let k = -1;
    while (k + 1 < list.length && b >= on[k + 1]) k++;
    if (live && !p.delay) k = Math.max(k, begun);
    if (live && b > all + 1 || round && live && b < -1) return;
    if (round && !live && v) return;
    if (form === 'chorus' || v === 0 || round) {
      // 唱的时候一个字一个字地跳；没在唱时站在开始的那个字上，换了地方就跳过去
      let c = Math.max(0, k), n = Math.min(list.length - 1, k + 1), q = 0;
      if (live) { const jump = clamp(.3 / beatSec(), .2, list[c][1]); if (k >= 0 && n > c) q = clamp((b - on[n] + jump) / jump); }
      else { n = cueAt(); c = leap && leap.from < list.length ? leap.from : n; q = leap && !reduced.matches ? clamp((now - leap.at) / 280) : 1; if (q < 1) moving = true; else leap = null; }
      const mid = (i) => x(at[i] + Math.min(1, view.beats[i]) / 2), px = lerp(mid(c), mid(n), q), py = lerp(y(p.notes[c]), y(p.notes[n]), q) - Math.sin(q * Math.PI) * 16 + 3, z = size;
      const inside = k >= 0 && k < list.length && b < all;
      if (px > 0 && px < w) mascotLight(g, clamp(px, z * 1.15, w - z * 1.15), py, z, p.who, inside ? player.level() : 0, t + v, live && !reduced.matches ? Math.sin(b * Math.PI) * .1 : 0);
    }
  });
  return moving;
}
// 绿豆会压在格子上，加一圈白边才看得清
function mascotLight(g, x, y, z, who, mouth, t, tilt) {
  const k = { child: .74, uncle: 1.06 }[who] || 1;
  g.fillStyle = PALE; g.beginPath(); g.ellipse(x, y - z * k * .8, z * k * 1.1, z * k * .9, 0, 0, 7); g.fill();
  mascot(g, x, y, z, who, { mouth, t, tilt });
}
function drawRap(g, w, h, beat, t, live) {
  $('songPages').hidden = true;
  // 第一行上面要留出绿豆站的地方
  const n = Math.max(4, lines.length), gap = 8, cw = w / 16, size = clamp(cw * .5, 14, 22), y0 = size * 2.5 + 6, rh = (h - y0 - 10 - gap * (n - 1)) / n, st = live ? beat * 4 : -1;
  for (let r = 0; r < n; r++) for (let c = 0; c < 16; c++) box(g, c * cw + 1.5, y0 + r * (rh + gap), cw - 3, rh, 5, live && Math.floor(st) === r * 16 + c ? '#C6D99A' : c % 4 ? '#F3F7E8' : SUB);
  lines.forEach((l, r) => l.forEach(([, name, at], i) => {
    const next = i + 1 < l.length ? l[i + 1][2] : Math.min(16, at + 3), d = st - r * 16 - at, on = live && d >= 0 && d < next - at, z = Math.min(rh * .5, cw * (next - at) * (name.length > 1 ? .4 : .8)), bw = Math.max(cw - 3, (next - at) * cw - 3);
    const up = on && !reduced.matches ? Math.sin(Math.PI * clamp(d / 1.2)) * 6 : 0;
    box(g, at * cw + 1.5, y0 + r * (rh + gap) - up, bw, rh, 7, on ? DEEP : live && d >= 0 ? MID : CELL);
    text(g, name, at * cw + bw / 2, y0 + r * (rh + gap) + rh / 2 + z * .36 - up, z, on ? PALE : INK, 700);
  }));
  if (!live) return;
  const r = clamp(Math.floor(st / 16), 0, n - 1), c = clamp(st - r * 16, 0, 15.4), bob = reduced.matches ? 0 : Math.abs(Math.sin(st / 4 * Math.PI)) * 7;
  mascotLight(g, (c + .5) * cw, y0 + r * (rh + gap) + 4 - bob, size, singer, player.level(), t, reduced.matches ? 0 : Math.sin(st / 4 * Math.PI) * .16);
}

/* ---------- 编辑音符 ---------- */
// 上下拖改音高，左右拖改长短。鼠标按在右边缘就是改长短，按在别处则看先往哪个方向拖；手指按不准边缘，一律看方向
const STEP = .5, LONGEST = 8;
const hit = (e) => {
  if (kind !== 'sing' || !geo) return null;
  const r = s.canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
  const i = geo.list.findIndex((n, k) => px >= geo.x(geo.at[k]) && px < geo.x(geo.at[k + 1]) && Math.abs(py - geo.y(degree(n[0], song.key)) - geo.nh / 2) < geo.nh / 2 + 7);
  if (i < 0) return null;
  const end = geo.x(geo.at[i + 1]);
  return { i, edge: e.pointerType === 'mouse' && end - px < clamp((end - geo.x(geo.at[i])) * .35, 6, 13) };
};
const setHover = (v) => {
  s.canvas.style.cursor = !v ? 'default' : v.edge ? 'ew-resize' : 'move';
  if ((hover && hover.i) !== (v && v.i) || (hover && hover.edge) !== (v && v.edge)) { hover = v; s.request(); }
};
const canUndo = (e) => song.notes.includes(e.note);  // 音符可能已经随着字一起删掉了
const showUndo = () => { $('songUndo').hidden = kind === 'rap' || !edits.some(canUndo); };
function undo() {
  let e = edits.pop();
  while (e && !canUndo(e)) e = edits.pop();
  if (!e) return;
  e.note[e.part] = e.was;
  cueLine(song.notes.indexOf(e.note));
  if (player.owns(job)) player.stop();
  take = null; showUndo(); s.request();
}
let onNote = false;
s.canvas.addEventListener('pointerdown', (e) => {
  const v = hit(e);
  onNote = !!v;
  if (!v || e.button || drag) return;
  const r = s.canvas.getBoundingClientRect(), n = geo.list[v.i];
  drag = { i: v.i, id: e.pointerId, edge: v.edge, part: -1, was: n.slice(), x0: e.clientX, y0: e.clientY, grab: e.clientY - r.top - geo.y(degree(n[0], song.key)), y: geo.y, bw: geo.bw };
  s.canvas.setPointerCapture(e.pointerId); s.request();
});
s.canvas.addEventListener('pointermove', (e) => {
  if (!drag) { setHover(e.pointerType === 'mouse' ? hit(e) : null); return; }
  if (e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0, n = geo.list[drag.i];
  if (drag.part < 0) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
    drag.part = drag.edge || Math.abs(dx) > Math.abs(dy) ? 1 : 0;
    if (player.owns(job)) player.stop();  // 只是点一下不影响播放，真的拖起来才停
    s.canvas.style.cursor = drag.part ? 'ew-resize' : 'ns-resize';
  }
  if (drag.part) { n[1] = clamp(Math.round((drag.was[1] + dx / drag.bw) / STEP) * STEP, STEP, LONGEST); return; }
  const y = e.clientY - s.canvas.getBoundingClientRect().top - drag.grab;
  let best = 0;
  for (let d = -5; d <= 8; d++) if (Math.abs(drag.y(degree(d, song.key)) - y) < Math.abs(drag.y(degree(best, song.key)) - y)) best = d;
  n[0] = best;
});
s.canvas.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { i, part, was } = drag;
  drag = null;
  if (part < 0) moveCue(i);
  else if (geo.list[i][part] !== was[part]) { edits.push({ note: geo.list[i], part, was: was[part] }); take = null; showUndo(); cueLine(i); }
  setHover(null); s.request();
});
// 点在字的上方或下方也算点了这个字
s.canvas.addEventListener('click', (e) => {
  if (onNote || kind !== 'sing' || !geo) return;
  const px = e.clientX - s.canvas.getBoundingClientRect().left, i = geo.list.findIndex((_, k) => px >= geo.x(geo.at[k]) && px < geo.x(geo.at[k + 1]));
  if (i >= 0) moveCue(i);
});
s.canvas.addEventListener('pointercancel', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  geo.list[drag.i].splice(0, 3, ...drag.was);
  drag = null; s.request();
});
s.canvas.addEventListener('pointerleave', () => { if (!drag) setHover(null); });
s.canvas.addEventListener('touchstart', (e) => { if (hit(e.touches[0])) e.preventDefault(); }, { passive: false });
$('songUndo').onclick = undo;
addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'z' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || $('songUndo').hidden || drag || /^(TEXTAREA|INPUT)$/.test(e.target.tagName) && e.target.type !== 'range') return;
  e.preventDefault(); undo();
});

/* ---------- 控件 ---------- */
function showForms() {
  const list = [['solo', '独唱'], ['chorus', '合唱']].concat(song.round ? [['round', '轮唱']] : []);
  if (!list.some(([v]) => v === form)) form = 'solo';
  choices($('songForm'), list, form, (v) => { form = v; again(); });
}
const showBpm = () => { const v = kind === 'sing' ? bpm : rapBpm, i = $('songBpm'); i.value = v; $('songBpmText').textContent = v; i.style.setProperty('--p', `${(v - i.min) / (i.max - i.min) * 100}%`); };
const fit = () => { lyric.style.height = 'auto'; lyric.style.height = `${lyric.scrollHeight}px`; };
function pickSong(id) {
  if (song && song.id === 'free') free = Object.assign(song, { lyrics: lyric.value, bpm, sung, edits });
  song = id === 'free' ? free || openSong(BLANK) : openSong(id === 'random' ? randomSong() : SONGS.find((v) => v.id === id));
  sung = song.sung || null; edits = song.edits || []; spare = view = geo = hover = cue = leap = null; words = song.notes.map(() => ['la1', '', false]);
  bpm = song.bpm; page = 0; markPage('0'); lyric.value = song.lyrics; showForms(); showBpm(); fit(); showUndo(); showCue();
}
function setKind(k) {
  if (k === kind) return;
  if (kind === 'rap') rapText = lyric.value; else singText = lyric.value;
  kind = k;
  $('songList').hidden = $('songForm').hidden = k === 'rap';
  lyric.value = k === 'rap' ? rapText : singText;
  lyric.setAttribute('aria-label', k === 'rap' ? '说唱歌词，每行一小节' : '歌词');
  showBpm(); fit(); showUndo(); showCue();
}
choices($('songList'), SONGS.map((v) => [v.id, v.name]).concat([['random', '随机写一段'], [BLANK.id, BLANK.name]]), 'star', (id) => {
  pickSong(id);
  if (lyric.value.trim()) { again(); return; }
  if (player.owns(job)) player.stop();
  take = null; lyric.focus(); s.request();
});
let markPage = () => {}, pageCount = 0;
function showPages(n) {
  page = Math.min(page, n - 1);
  $('songPages').hidden = n === 1;
  if (n === pageCount) return;
  pageCount = n;
  markPage = choices($('songPages'), Array.from({ length: n }, (_, i) => [String(i), n === 2 ? ['前半段', '后半段'][i] : n < 5 ? `第 ${i + 1} 段` : String(i + 1)]), String(page), (v) => { page = +v; s.request(); });
}
choices($('songKind'), [['sing', '唱歌'], ['rap', '说唱']], 'sing', (k) => { setKind(k); again(); });
choices($('songSinger'), Object.keys(SINGERS).map((id) => [id, voiceOf(id).name]), 'lvdou', (v) => { singer = v; again(); });
$('songBand').onchange = again;
$('songBpm').oninput = () => { const v = +$('songBpm').value; if (kind === 'sing') bpm = v; else rapBpm = v; take = null; showBpm(); };
$('songBpm').onchange = again;
let timer = 0;
const typed = () => { if (player.owns(job)) player.stop(); clearTimeout(timer); timer = setTimeout(() => { if (ready) readLyrics(); }, 200); };
// 输入法还没选定字的时候，框里是拼音字母，等选定了再算
let composing = false;
lyric.addEventListener('compositionstart', () => { composing = true; });
lyric.addEventListener('compositionend', () => { composing = false; typed(); });
lyric.oninput = () => { fit(); if (!composing) typed(); };
btn.onclick = () => { if (player.owns(job)) player.stop(); else if (lyric.value.trim() || kind === 'sing' && song.base) play(); else lyric.focus(); };
$('songTop').onclick = () => { moveCue(0); play(); };
save.onclick = async () => { if (!take) { if (!await readLyrics()) return; take = await make(() => true); } if (take) download(wav(take), 'lvdou-song.wav'); };
pickSong('star');
export const begin = () => { ready = true; btn.disabled = save.disabled = false; readLyrics(); };
