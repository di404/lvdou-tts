// 合成引擎：汉字转拼音、合成、变声、按乐谱唱。这个文件不碰页面，scripts/verify_web.mjs 也直接用它。
export const SR = 24000, HOP = 256, FPS = SR / HOP;
export const MODEL_BYTES = 89163;
const TTS = { wasm: './lvdou.wasm?v=2', model: './models/lvdou.lvd', load: 'tts_load' };
const G2P = { wasm: './g2p.wasm', model: './models/g2p.zg2u', load: 'g2p_load' };
const GAP = Math.round(SR * .18);  // 句与句之间的停顿
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const tick = () => new Promise((r) => setTimeout(r));

/* ---------- 加载 ---------- */
let read = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return new Uint8Array(await res.arrayBuffer());
};
export const setReader = (fn) => { read = fn; };
const engines = new Map(), enc = new TextEncoder(), dec = new TextDecoder();

// 装好模型的 WASM 实例，每个只建一次
function getEngine(spec) {
  if (!engines.has(spec)) {
    const job = Promise.all([read(spec.wasm), read(spec.model)]).then(async ([code, bytes]) => {
      const ex = (await WebAssembly.instantiate(code, {})).instance.exports;
      ex.wasm_reset_all();
      const ptr = ex.wasm_alloc(bytes.length);
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
      if (!ex[spec.load](ptr, bytes.length)) throw new Error(`模型加载失败: ${spec.model}`);
      return ex;
    });
    job.catch(() => engines.delete(spec));
    engines.set(spec, job);
  }
  return engines.get(spec);
}
export const load = () => Promise.all([getEngine(TTS), getEngine(G2P)]);

function passText(ex, text) {
  ex.wasm_reset();
  const u8 = enc.encode(text), ptr = ex.wasm_alloc(u8.length + 1), mem = new Uint8Array(ex.memory.buffer);
  mem.set(u8, ptr);
  mem[ptr + u8.length] = 0;
  return ptr;
}

/* ---------- 拼音 ---------- */
// 一句一句地处理，读音里用换行隔开
export const sentences = (text) => text.match(/[^\n。！？!?]+[。！？!?]*/g) || [];
export async function toReading(text) {
  const ex = await getEngine(G2P);
  return sentences(text).map((s) => {
    const len = ex.g2p_convert(passText(ex, s));
    return len > 0 ? dec.decode(new Uint8Array(ex.memory.buffer, ex.g2p_out_ptr(), len)).trim() : '';
  }).filter((s) => /[a-z]/i.test(s)).join('\n');
}
export const syllablesOf = (reading) => reading.match(/[A-Za-zü:]+[1-5]/g) || [];
const MARKS = { a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', 'ü': 'ǖǘǚǜ' };
export function toneMark(syl) {
  const s = syl.slice(0, -1).toLowerCase().replace(/v|u:/g, 'ü'), tone = +syl.slice(-1);
  if (tone === 5) return s;
  let at = s.search(/[ae]/);
  if (at < 0) at = s.indexOf('ou');
  if (at < 0) at = Math.max(...[...'iouü'].map((c) => s.lastIndexOf(c)));
  return at < 0 ? s : s.slice(0, at) + MARKS[s[at]][tone - 1] + s.slice(at + 1);
}
// 每个音节对应的字。数字、英文读出来的音节和字数对不上，这时显示拼音
export function labels(text, reading) {
  const py = syllablesOf(reading), han = text.match(/[\u3400-\u9fff]/g) || [];
  return han.length === py.length && !/[A-Za-z0-9]/.test(text) ? han : py.map(toneMark);
}

/* ---------- 合成一句 ---------- */
const INI = [8, 28], FIN = 29, ER = 35, PAU = 5;
const PH = ['b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h', 'j', 'q', 'x', 'zh', 'ch', 'sh', 'r', 'z', 'c', 's', 'a', 'o', 'e', 'i', 'u', 'ü', 'er', 'i', 'i', 'ai', 'ei', 'ao', 'ou', 'ia', 'ie', 'ua', 'uo', 'üe',
  'iao', 'iou', 'uai', 'uei', 'an', 'en', 'in', 'ün', 'ian', 'uan', 'üan', 'uen', 'ang', 'eng', 'ing', 'ong', 'iang', 'uang', 'iong', 'ueng'];
const isIni = (p) => p >= INI[0] && p <= INI[1];
// 儿化音单独占一个音素，跟在韵母后面
const isTail = (ids, tones, i) => ids[i] === ER && tones[i] === 5 && i > 0 && ids[i - 1] >= FIN;

// 每个音节的起止帧，和拼音里的音节一一对应
export function syllables(ids, tones, dur) {
  const out = [];
  let t = 0;
  for (let i = 0; i < ids.length; i++) {
    const p = ids[i], a = t, b = t += dur[i];
    if (p < INI[0]) continue;
    const ph = { i, a, b, s: PH[p - INI[0]], ini: isIni(p) };
    if (isIni(p) || !(i && isIni(ids[i - 1])) && !isTail(ids, tones, i)) out.push({ a, b, ph: [ph] });
    else { const s = out[out.length - 1]; s.b = b; s.ph.push(ph); }
  }
  return out;
}

// 模型依次决定时长、音高、音色。timing 和 tune 可以在中间修改结果
export function run(ex, py, { speed = 1, timing, tune, seed = 1 } = {}) {
  const L = ex.tts_plan(passText(ex, py), speed);
  if (!L) return null;
  const view = (T, k, n) => new T(ex.memory.buffer, ex.tts_ptr(k), n);
  const ids = view(Int32Array, 0, L).slice(), tones = view(Int32Array, 1, L).slice();
  if (timing) timing({ ids, tones, dur: view(Int32Array, 2, L) });
  const T = ex.tts_pitch();
  if (!T) return null;
  const dur = view(Int32Array, 2, L).slice();
  const syl = syllables(ids, tones, dur);
  if (tune) tune({ lf0: view(Float32Array, 3, T), net: view(Float32Array, 4, T), tract: view(Float32Array, 5, T), T, syl });
  const n = ex.tts_render(seed);
  if (!n) return null;
  return { T, dur, syl, lf0: view(Float32Array, 3, T).slice(), h: view(Float32Array, 7, n).slice(), n: view(Float32Array, 8, n).slice(),
    env: () => view(Float32Array, 6, T * ex.tts_bands()).slice(), bands: ex.tts_bands() };
}
export const tts = () => getEngine(TTS);

/* ---------- 声音的旋钮 ---------- */
// pitch 半音，range 语调起伏的倍数，tract 声道变短的倍数，cord 声带，air 气流，shake 颤抖的幅度（半音），crowd 人数
export const PLAIN = { pitch: 0, range: 1, tract: 1, speed: 1, cord: 1, air: 1, shake: 0, crowd: 1, place: 'none' };
export const VOICES = [
  ['lvdou', '绿豆', {}],
  ['whisper', '悄悄话', { cord: 0, speed: .95 }],
  ['robot', '机器人', { range: 0 }],
  ['child', '小朋友', { pitch: 6.5, tract: 1.2 }],
  ['uncle', '大叔', { pitch: -10, tract: .84 }],
  ['giant', '巨人', { pitch: -15, tract: .7, speed: .75 }],
  ['elf', '小精灵', { pitch: 12, tract: 1.38, speed: 1.2 }],
  ['drama', '戏精', { pitch: 1, range: 2, speed: .95 }],
  ['sleepy', '没睡醒', { pitch: -4, range: .45, speed: .65, air: 2.2, tract: .95 }],
  ['cold', '冻僵了', { pitch: 2, shake: 1.6, air: 1.6, speed: .9 }],
  ['crowd', '一群绿豆', { crowd: 12 }],
].map(([id, name, v]) => ({ id, name, v: Object.assign({}, PLAIN, v) }));
export const voiceOf = (id) => VOICES.find((v) => v.id === id) || VOICES[0];

const LO = Math.log(55 / 220), HI = Math.log(1000 / 220), SEMI = Math.LN2 / 12;
function tuner(v, extra = 0, tractMul = 1) {
  return ({ lf0, tract, T }) => {
    let mean = 0;
    for (let t = 0; t < T; t++) mean += lf0[t] / T;
    for (let t = 0; t < T; t++) {
      const wob = v.shake * (Math.sin(t / FPS * 2 * Math.PI * 8.5) + .4 * Math.sin(t / FPS * 2 * Math.PI * 13.1));
      lf0[t] = clamp(mean + (lf0[t] - mean) * v.range + (v.pitch + extra + wob) * SEMI, LO, HI);
      tract[t] = v.tract * tractMul;
    }
  };
}

// 把两路声音混在一起，再把说话部分的音量调到同样大小
export function mixdown(h, n, cord = 1, air = 1) {
  const y = new Float32Array(h.length), quiet = .6 + .4 * Math.min(1, cord);
  let max = 0;
  const lv = [];
  for (let i = 0; i < y.length; i++) y[i] = h[i] * cord + n[i] * air;
  for (let i = 0; i + HOP <= y.length; i += HOP) {
    let s = 0;
    for (let j = i; j < i + HOP; j++) s += y[j] * y[j];
    lv.push(s / HOP);
    max = Math.max(max, s / HOP);
  }
  const on = lv.filter((v) => v > max * .01), rms = Math.sqrt(on.reduce((a, b) => a + b, 0) / Math.max(1, on.length));
  const g = rms > 1e-5 ? .17 * quiet / rms : 0;
  for (let i = 0; i < y.length; i++) y[i] = Math.tanh(y[i] * g);
  return y;
}

const hash = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
async function sayOne(ex, py, v, alive) {
  const first = run(ex, py, { speed: v.speed, tune: tuner(v) });
  if (!first) return null;
  const pcm = mixdown(first.h, first.n, v.cord, v.air), syl = first.syl.map((s) => [s.a / FPS, s.b / FPS]);
  const N = Math.round(v.crowd);
  if (N < 2) return { pcm, syl };
  // 一群：每一位的音高、声道、快慢和开口时间都有点不同
  const out = new Float32Array(pcm.length + SR * .3), add = (x, at, g) => { for (let i = 0; i < x.length && at + i < out.length; i++) out[at + i] += x[i] * g; };
  add(pcm, 0, 1);
  for (let k = 1; k < N; k++) {
    await tick();
    if (!alive()) return null;
    const up = hash(k) * 2 - 1, r = run(ex, py, { speed: v.speed * (1 + (hash(k + 40) - .5) * .04), tune: tuner(v, up * 7, Math.pow(1.2, up)), seed: k * 7919 + 1 });
    add(mixdown(r.h, r.n, v.cord, v.air), Math.floor(hash(k + 80) * .07 * SR), .75);
  }
  const g = 1.5 / Math.sqrt(N);
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i] * g);
  return { pcm: out, syl };
}

// 合成一整段。alive 返回 false 时放弃，长文字合成到一半也能停下
export async function say(reading, voice = PLAIN, alive = () => true) {
  const ex = await tts(), parts = [], syl = [];
  let ms = 0, pause = performance.now(), at = 0;
  for (const s of sentences(reading)) {
    const t0 = performance.now(), r = await sayOne(ex, s, voice, alive);
    ms += performance.now() - t0;
    if (!alive()) return null;
    if (r) {
      parts.push([at, r.pcm]);
      for (const [a, b] of r.syl) syl.push([a + at / SR, b + at / SR]);
      at += r.pcm.length + GAP;
    }
    if (performance.now() - pause > 40) { await tick(); if (!alive()) return null; pause = performance.now(); }
  }
  if (!parts.length) return null;
  const pcm = new Float32Array(at - GAP);
  for (const [o, p] of parts) pcm.set(p, o);
  return { pcm: PLACES[voice.place] ? PLACES[voice.place](pcm) : pcm, syl, ms };
}

/* ---------- 在哪儿说 ---------- */
function biquad(x, type, f, q = .707) {
  const w = 2 * Math.PI * f / SR, c = Math.cos(w), a = Math.sin(w) / 2 / q, k = type === 'low' ? 1 - c : 1 + c;
  const b0 = k / 2 / (1 + a), b1 = (type === 'low' ? k : -k) / (1 + a), a1 = -2 * c / (1 + a), a2 = (1 - a) / (1 + a), y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
const pad = (x, sec) => { const y = new Float32Array(x.length + Math.round(sec * SR)); y.set(x); return y; };
function comb(x, d, g, damp) {
  const y = new Float32Array(x.length);
  let lp = 0;
  for (let i = 0; i < x.length; i++) { const p = i >= d ? y[i - d] : 0; lp = p * (1 - damp) + lp * damp; y[i] = x[i] + lp * g; }
  return y;
}
const PLACES = {
  phone: (x) => biquad(biquad(biquad(biquad(x, 'high', 420), 'high', 420), 'low', 3000), 'low', 3000).map((v) => Math.tanh(v * 4) * .5),
  cave(x) {
    const dry = pad(x, 1.8), wet = new Float32Array(dry.length);
    for (const [ms, g] of [[43.7, .84], [51.1, .82], [58.9, .8], [67.3, .78]]) { const c = comb(dry, Math.round(ms * SR / 1000), g, .35); for (let i = 0; i < c.length; i++) wet[i] += c[i] * .11; }
    for (let i = dry.length - 1; i >= 0; i--) dry[i] = Math.tanh(dry[i] * .7 + wet[i] + (i > 4800 ? wet[i - 4800] * .5 : 0));
    return dry;
  },
  horn(x) {
    const y = pad(biquad(biquad(x, 'high', 550), 'low', 3600).map((v) => Math.tanh(v * 7) * .42), 1.1), o = y.slice();
    for (const [sec, g] of [[.27, .42], [.54, .24], [.81, .12]]) { const d = Math.round(sec * SR); for (let i = d; i < o.length; i++) o[i] += y[i - d] * g; }
    return o;
  },
};

/* ---------- 按乐谱唱 ---------- */
export const LEAD = 24;  // 开头留给第一个声母的帧数
const SCALE = [0, 2, 4, 5, 7, 9, 11];
export const degree = (n, key) => key + SCALE[((n % 7) + 7) % 7] + 12 * Math.floor(n / 7);

// 韵母落在拍点上，声母提前唱出，和人唱歌一样。onset 比音节多一项，表示最后一个音的结尾，单位是帧
function onBeat(onset) {
  return ({ ids, tones, dur }) => {
    const nat = Array.from(dur), L = ids.length, vow = [], d = new Array(L).fill(0);
    for (let i = 0; i < L; i++) if (ids[i] >= FIN && !isTail(ids, tones, i)) vow.push(i);
    const ini = vow.map((i) => (isIni(ids[i - 1]) ? i - 1 : -1));
    const lead = ini.map((c, k) => (c < 0 ? 0 : Math.min(nat[c], 13, k ? (onset[k] - onset[k - 1]) * .42 : 13)));
    const first = ini[0] < 0 ? vow[0] : ini[0];
    for (let i = 0; i < first; i++) d[i] = (onset[0] - lead[0]) / first;
    vow.forEach((i, k) => {
      if (ini[k] >= 0) d[ini[k]] = lead[k];
      let room = (k + 1 < vow.length ? onset[k + 1] - lead[k + 1] : onset[k + 1]) - onset[k], j = i + 1;
      if (j < L && isTail(ids, tones, j)) { d[j] = Math.min(12, room * .4); room -= d[j]; j++; }
      if (j < L && ids[j] < INI[0]) { const rest = Math.min(14, room * .3); room -= rest; d[j] = ids[j] === PAU ? rest : rest + 14; }  // 句末留一口气
      d[i] = room;
    });
    let acc = 0, last = 0;
    for (let i = 0; i < L; i++) { acc += Math.max(d[i], .01); const e = Math.max(last + 1, Math.round(acc)); dur[i] = e - last; last = e; }
  };
}

// notes 是每个音节的音高（MIDI 编号），beats 是每个音的拍数，bpm 是速度
export function sing(ex, py, { notes, beats, bpm, singer, shift = 0, tract = 1, seed = 1, vib = .28 }) {
  const beat = 60 / bpm * FPS, onset = [LEAD];
  for (const b of beats) onset.push(onset[onset.length - 1] + b * beat);
  const robot = singer === 'robot';
  const r = run(ex, py, {
    seed, timing: onBeat(onset),
    tune({ lf0, net, tract: tr, T }) {
      const tgt = new Float32Array(T), len = notes.length;
      for (let t = 0, k = 0; t < T; t++) { while (k + 1 < len && t >= onset[k + 1] - 4) k++; tgt[t] = notes[k] + shift; }
      for (let t = 0, k = 0; t < T; t++) {
        let s = 0, w = 0;
        for (let j = -4; j <= 4; j++) { const g = robot ? +(j === 0) : 1 + Math.cos(Math.PI * j / 5); s += g * tgt[clamp(t + j, 0, T - 1)]; w += g; }  // 滑音
        while (k + 1 < len && t >= onset[k + 1]) k++;
        const depth = robot ? 0 : vib * (.25 + (beats[k] >= 1.5 ? clamp((t - onset[k] - 14) / 25) : 0));
        const midi = s / w + depth * Math.sin(2 * Math.PI * 5.6 * t / FPS + seed);
        lf0[t] = clamp((midi - 57) * SEMI, LO, HI);
        net[t] = clamp(lf0[t], -.45, .75);  // 音色网络看到的音高限制在训练见过的范围
        tr[t] = tract;
      }
    },
  });
  return r && mixdown(r.h, r.n);
}

// 说唱：音节对准节拍，音高还是说话的音高
export function rap(ex, py, { onset, voice, seed = 1 }) {
  const r = run(ex, py, { seed, timing: onBeat(onset), tune: tuner(Object.assign({}, voice, { range: voice.range * 1.2 })) });
  return r && mixdown(r.h, r.n, voice.cord, voice.air);
}

/* ---------- 伴奏 ---------- */
export function pluck(out, sec, midi, vol, ring = 1.1) {
  const f = 440 * Math.pow(2, (midi - 69) / 12), a = Math.round(sec * SR), n = Math.min(out.length - a, Math.round(ring * SR));
  for (let i = 0; i < n; i++) {
    const t = i / SR, p = 2 * Math.PI * f * t, e = Math.min(1, t * 300) * Math.exp(-t * 4.5) * Math.min(1, (n - i) / 400);
    out[a + i] += vol * e * (Math.sin(p) + .35 * Math.sin(2 * p) * Math.exp(-t * 6) + .12 * Math.sin(3 * p) * Math.exp(-t * 10));
  }
}
export function drum(out, sec, kind, vol) {
  const a = Math.round(sec * SR), n = Math.min(out.length - a, Math.round({ kick: .22, snare: .2, hat: .06 }[kind] * SR));
  let last = 0, ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, w = Math.random() * 2 - 1, hp = w - last;
    last = w;
    ph += 2 * Math.PI * (45 + 110 * Math.exp(-t * 38)) / SR;
    out[a + i] += vol * (kind === 'kick' ? Math.sin(ph) * Math.exp(-t * 14) * 1.5 : kind === 'snare' ? (hp * .4 + Math.sin(2 * Math.PI * 185 * t) * .5) * Math.exp(-t * 22) : hp * .3 * Math.exp(-t * 70));
  }
}

/* ---------- WAV ---------- */
export function wav(pcm) {
  const dv = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  str(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
  pcm.forEach((v, i) => dv.setInt16(44 + i * 2, Math.round(clamp(v, -1, 1) * 32767), true));
  return new Blob([dv], { type: 'audio/wav' });
}
