// 试听和变声
import { $, INK, clamp, download, mascot, player, reduced, setPlaying, surface, choices } from './bean.js';
import { MODEL_BYTES, PLAIN, SR, VOICES, say, syllablesOf, toReading, toneMark, wav } from './engine.js';
import { seeds } from './wave.js';

const SAMPLES = [
  ['日常问候', '早上好，今天天气真不错。'],
  ['多音字', '银行行长说，他长得很高，头发很长。'],
  ['绕口令', '四是四，十是十，十四是十四，四十是四十。'],
  ['施氏食狮史', '石室诗士施氏，嗜狮，誓食十狮。'],
  ['报菜名', '蒸羊羔，蒸熊掌，蒸鹿尾，烧花鸭，酱鸡，腊肉，松花。'],
  ['年份和数字', '2026年12月31日，北京的最低气温是零下8度，下雪的可能是30%。'],
  ['英文缩写', '绿豆TTS是一个只有89KB的中文语音合成模型。'],
  ['一段话', '绿豆汤的做法很简单。先把绿豆洗干净，用清水泡两个小时。然后加水煮开，再用小火煮半个小时。最后放一点冰糖，放凉以后喝，你觉得怎么样？'],
];
const x2 = (v) => `${v.toFixed(2)}×`;
const KNOBS = [
  ['pitch', '音高', -18, 18, .5, (v) => (v ? `${v > 0 ? '+' : '−'}${Math.abs(v)} 个半音` : '原样')],
  ['range', '语调起伏', 0, 2.5, .05, (v) => (v ? x2(v) : '一条直线')],
  ['tract', '嗓门粗细', 1.5, .65, .01, (v) => (Math.abs(v - 1) < .005 ? '原样' : v > 1 ? `细 ${x2(v)}` : `粗 ${x2(1 / v)}`)],
  ['speed', '语速', .5, 2, .05, x2],
  ['cord', '声带', 0, 1.5, .05, (v) => (v ? x2(v) : '关掉')],
  ['air', '气流', 0, 4, .1, (v) => (v ? x2(v) : '关掉')],
  ['shake', '发抖', 0, 4, .1, (v) => (v ? `${v.toFixed(1)} 个半音` : '不抖')],
  ['crowd', '一起说', 1, 30, 1, (v) => `${v} 颗绿豆`],
];
const input = $('inputText'), speakBtn = $('speakBtn'), dlBtn = $('dlBtn'), perf = $('perfText');
let mode = 'hanzi', ready = false, voice = Object.assign({}, PLAIN), face = 'lvdou', result = null, backup = null, seq = 0, job = null, marks = [];

/* ---------- 合成 ---------- */
const currentId = () => JSON.stringify([input.value.trim(), mode, voice]);
// 返回 true 表示当前文字和声音已经准备好，false 表示失败，null 表示中途又有了新的合成
async function synthesize() {
  const id = currentId();
  if (result && result.id === id) return true;
  const mine = ++seq, content = input.value.trim(), v = Object.assign({}, voice);
  if (!content) { setResult(null); renderReading(''); perf.textContent = ''; return false; }
  try {
    const reading = mode === 'off' ? content : await toReading(content);
    if (mine !== seq) return null;
    renderReading(reading);
    const out = await say(reading, v, () => mine === seq);
    if (mine !== seq) return null;
    if (!out) {
      setResult(null);
      perf.textContent = mode === 'off' ? '没有识别出拼音，请按 zao3 shang4 hao3 这样的格式输入。' : '这段文字无法合成，请换一段试试。';
      return false;
    }
    setResult({ id, pcm: out.pcm, syl: out.syl });
    perf.textContent = `${(out.pcm.length / SR).toFixed(1)} 秒的语音，合成用了 ${Math.max(1, Math.round(out.ms))} 毫秒。`;
    return true;
  } catch (e) {
    console.error(e);
    if (mine === seq) { setResult(null); perf.textContent = ready ? '合成失败，请缩短文字或刷新页面后重试。' : '模型加载失败，请检查网络后刷新页面。'; }
    return false;
  }
}
function setResult(r) {
  result = r;
  dlBtn.disabled = !r;
  // 不到两秒的语音，WAV 就已经比模型大了
  const kb = r ? (44 + r.pcm.length * 2) / 1000 : 0;
  $('sizeText').textContent = kb * 1000 > MODEL_BYTES ? `存成 WAV 有 ${kb < 1000 ? `${Math.round(kb)} KB` : `${(kb / 1000).toFixed(1)} MB`}，比模型还大。` : '';
  seeds.layout(r ? r.pcm : null);
}

const CONTOURS = { 1: 'M4 4H26', 2: 'M4 14Q17 12 26 3', 3: 'M4 10Q11 17 15 17T26 6', 4: 'M4 3Q14 6 26 17', 5: 'M15 11h.01' };
function renderReading(reading) {
  const el = $('readingOut');
  el.textContent = ''; marks = [];
  for (const tok of reading.trim().split(/\s+/).filter(Boolean)) {
    const s = document.createElement('span'), m = syllablesOf(tok)[0];
    if (m) {
      s.className = 'syl';
      s.innerHTML = `<svg viewBox="0 0 30 20" aria-hidden="true"><path d="${CONTOURS[m.slice(-1)]}"/></svg>`;
      s.append(toneMark(m)); marks.push(s);
    } else s.className = 'pause';
    el.append(s);
  }
}

/* ---------- 播放 ---------- */
let lit = -1;
function follow() {
  if (!player.owns(job)) return;
  const t = player.time();
  let k = -1;
  if (result) while (k + 1 < result.syl.length && result.syl[k + 1][0] <= t) k++;
  if (k !== lit) {
    if (marks[lit]) marks[lit].classList.remove('on');
    lit = k;
    if (marks[k]) {
      marks[k].classList.add('on');
      // 拼音在小屏幕上只有一行，左右滚动；其他时候折行，上下滚动
      const el = $('readingOut'), y = marks[k].offsetTop - el.offsetTop, x = marks[k].offsetLeft - el.offsetLeft;
      if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - 46) el.scrollTop = y;
      if (el.scrollWidth > el.clientWidth) el.scrollLeft = x - el.clientWidth / 2;
    }
  }
  requestAnimationFrame(follow);
}
async function play(from = 0) {
  const mine = job = player.begin(() => { seeds.follow(null); setPlaying(speakBtn, false); if (marks[lit]) marks[lit].classList.remove('on'); lit = -1; faces.request(); });
  setPlaying(speakBtn, true);
  const ok = await synthesize();
  if (ok === false) mine.cancel();
  if (!ok || !mine.alive()) return;
  mine.play(result.pcm, from);
  seeds.follow(player.fraction);
  faces.request(); requestAnimationFrame(follow);
}
// 旋钮动了：正在播放就从同一个位置接着放，没在播放就从头放
let timer = 0, tuning = false;
async function retune(final) {
  if (!ready) return;
  if (!player.owns(job)) { if (final) play(); return; }
  if (tuning) { clearTimeout(timer); timer = setTimeout(() => retune(final), 60); return; }
  tuning = true;
  const mine = job;
  try { if (await synthesize() && mine.alive()) { mine.play(result.pcm, player.fraction()); } } finally { tuning = false; }
}

/* ---------- 角色 ---------- */
const faces = (() => {
  const all = VOICES.concat([{ id: 'dice', name: '随机' }]), el = $('faces'), list = [];
  let spin = 0;
  for (const v of all) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'face'; b.dataset.id = v.id;
    b.innerHTML = '<canvas aria-hidden="true"></canvas><span></span>';
    b.lastChild.textContent = v.name;
    b.onclick = () => pick(v.id);
    el.append(b);
    const s = surface(b.firstChild, (g, w, h, now) => {
      const on = face === v.id, t = now / 1000, talk = on && player.owns(job);
      if (v.id === 'dice') return dice(g, w, h, now);
      mascot(g, w / 2, h - 3, Math.min(w * .3, h * .35), v.id, { mouth: talk ? player.level() : 0, t: talk || on && !reduced.matches ? t : 1 });
      return on && !reduced.matches || talk;
    });
    list.push(s);
  }
  function dice(g, w, h, now) {
    const p = clamp((now - spin) / 450), s = h * .27;
    g.translate(w / 2, h * .55); g.rotate(reduced.matches ? .16 : .16 + (1 - Math.pow(1 - p, 3)) * Math.PI * 2);
    g.fillStyle = INK; g.beginPath(); g.rect(-s, -s, s * 2, s * 2); g.lineJoin = 'round'; g.lineWidth = s * .4; g.strokeStyle = INK; g.fill(); g.stroke();
    g.fillStyle = '#B9D86C';
    for (const [x, y] of [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]]) { g.beginPath(); g.ellipse(x * s * .62, y * s * .62, s * .24, s * .18, .5, 0, 7); g.fill(); }
    return p < 1 && !reduced.matches;
  }
  const mark = () => { for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.id === face)); };
  function pick(id) {
    const place = voice.place;
    if (id === 'dice') {
      const r = (a, b, k = 1) => a + (b - a) * Math.pow(Math.random(), k), up = r(-1, 1);
      spin = performance.now();
      voice = Object.assign({}, PLAIN, { pitch: Math.round(up * 26) / 2, tract: Math.round(Math.pow(1.4, clamp(up + r(-.4, .4), -1, 1)) * 100) / 100, range: Math.round(r(0, 2.4) * 20) / 20, speed: Math.round(r(.7, 1.5) * 20) / 20,
        cord: Math.random() < .15 ? 0 : 1, air: Math.round(r(.4, 3, 2) * 10) / 10, shake: Math.random() < .25 ? Math.round(r(.5, 3) * 10) / 10 : 0, crowd: Math.random() < .15 ? 6 : 1 });
      face = 'dice';
    } else { voice = Object.assign({}, VOICES.find((v) => v.id === id).v); face = id; }
    voice.place = place;
    mark(); showKnobs(); request();
    if (ready) play();
  }
  const request = () => list.forEach((s) => s.request());
  mark();
  return { request, mark };
})();

const knobs = {};
for (const [key, name, a, b, step, show] of KNOBS) {
  const l = document.createElement('label'), rev = a > b;
  l.className = `knob ${key}`;
  l.innerHTML = '<span></span><output></output><input type="range">';
  l.firstChild.textContent = name;
  const i = l.lastChild;
  // “嗓门粗细”往右是变粗，对应的数值反而变小
  i.min = Math.min(a, b); i.max = Math.max(a, b); i.step = step;
  if (rev) i.dir = 'rtl';
  i.oninput = () => { voice[key] = +i.value; face = ''; faces.mark(); faces.request(); paint(key); clearTimeout(timer); timer = setTimeout(() => retune(false), 60); };
  i.onchange = () => { clearTimeout(timer); retune(true); };
  knobs[key] = { i, out: l.children[1], show };
  $('knobs').append(l);
}
function paint(key) {
  const k = knobs[key], min = +k.i.min, max = +k.i.max, p = Math.abs((k.i.dir === 'rtl' ? 100 : 0) - (voice[key] - min) / (max - min) * 100);
  k.i.value = voice[key]; k.out.textContent = k.show(voice[key]); k.i.setAttribute('aria-valuetext', k.show(voice[key]));
  k.i.style.setProperty('--p', `${p}%`);
}
const markPlace = choices($('place'), [['none', '身边'], ['phone', '电话里'], ['cave', '山洞里'], ['horn', '大喇叭']], 'none', (v) => { voice.place = v; if (ready) play(); });
const showKnobs = () => { Object.keys(knobs).forEach(paint); markPlace(voice.place); };

/* ---------- 输入 ---------- */
function fit() {
  input.style.height = 'auto';
  const full = input.scrollHeight;
  input.style.height = `${full}px`;
  input.style.overflowY = input.clientHeight < full - 1 ? 'auto' : 'hidden';
  for (const b of $('samples').children) b.setAttribute('aria-pressed', String(b.dataset.text === input.value.trim()));
}
function setMode(key) {
  mode = key;
  document.querySelector(`input[name="g2p"][value="${key}"]`).checked = true;
  input.placeholder = key === 'off' ? '例如 zao3 shang4 hao3' : '输入想听的中文';
}
for (const [name, content] of SAMPLES) {
  const b = document.createElement('button');
  b.type = 'button'; b.dataset.text = content; b.textContent = name;
  b.onclick = () => { if (mode === 'off') setMode('hanzi'); backup = null; input.value = content; fit(); if (ready) play(); };
  $('samples').append(b);
}
let typing = 0;
input.addEventListener('input', () => { fit(); if (player.owns(job)) player.stop(); clearTimeout(typing); typing = setTimeout(() => { if (ready) synthesize(); }, 180); });
input.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && ready) { e.preventDefault(); play(); } });
speakBtn.onclick = () => (player.owns(job) ? player.stop() : play());
seeds.canvas.addEventListener('click', (e) => { if (result) play(seeds.fraction(e.clientX)); });

// 切到拼音输入时，把当前文字换成对应的拼音；没有改动就切回来时恢复原文
$('g2pGroup').addEventListener('change', async (e) => {
  const prev = mode, key = e.target.value, content = input.value.trim();
  if (player.owns(job)) player.stop();
  setMode(key);
  if (key === 'off' && /[\u3400-\u9fff]/.test(content)) {
    try {
      const reading = (await toReading(content)).trim();
      if (mode !== 'off' || input.value.trim() !== content) return;
      backup = { content, reading }; input.value = reading; fit();
    } catch (err) { console.error(err); }
  } else if (key !== 'off' && prev === 'off' && backup && backup.reading === content) { input.value = backup.content; backup = null; fit(); }
  if (ready) synthesize();
});
dlBtn.onclick = async () => { if (await synthesize()) download(wav(result.pcm), 'lvdou-tts.wav'); };

/* ---------- 分享：文字和声音都写在网址里，不经过服务器 ---------- */
const pack = (o) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unpack = (s) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
$('shareBtn').onclick = async () => {
  const diff = {};
  for (const k in PLAIN) if (voice[k] !== PLAIN[k]) diff[k] = voice[k];
  const url = `${location.origin}${location.pathname}#say=${pack({ t: input.value.trim().slice(0, 600), m: mode, f: face, v: diff })}`, btn = $('shareBtn');
  try { await navigator.clipboard.writeText(url); btn.textContent = '链接已复制'; } catch (_) { prompt('复制这个链接，对方打开就能听到：', url); }
  setTimeout(() => { btn.textContent = '分享链接'; }, 1800);
};
function restore() {
  const m = location.hash.match(/^#say=(.+)/);
  if (!m) return;
  try {
    const o = unpack(m[1]);
    if (typeof o.t !== 'string') return;
    input.value = o.t.slice(0, 600);
    setMode(o.m === 'off' ? 'off' : 'hanzi');
    // 网址可能被改过，数值限制在旋钮的范围里
    voice = Object.assign({}, PLAIN);
    for (const [key, , a, b] of KNOBS) if (o.v && Number.isFinite(o.v[key])) voice[key] = clamp(o.v[key], Math.min(a, b), Math.max(a, b));
    voice.crowd = Math.round(voice.crowd);
    if (o.v && ['phone', 'cave', 'horn'].indexOf(o.v.place) >= 0) voice.place = o.v.place;
    face = VOICES.some((v) => v.id === o.f) ? o.f : '';
    faces.mark(); faces.request();
  } catch (e) { console.warn('分享链接不完整', e); }
}
addEventListener('hashchange', () => { if (/^#say=/.test(location.hash)) { restore(); showKnobs(); fit(); if (ready) synthesize(); } });

let lastWidth = innerWidth;
addEventListener('resize', () => { if (innerWidth !== lastWidth) { lastWidth = innerWidth; fit(); } });
// 浏览器刷新后可能保留表单状态，以页面上实际选中的为准
setMode(document.querySelector('input[name="g2p"]:checked').value);
restore(); showKnobs(); fit();
export const begin = () => { ready = true; speakBtn.disabled = false; synthesize(); };
export const fail = () => { perf.textContent = '模型加载失败，请检查网络后刷新页面。'; };
