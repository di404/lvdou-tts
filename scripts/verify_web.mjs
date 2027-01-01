// 检查网页用到的模型、WASM 和合成代码：每个示例、每种声音、每首歌都要能正常合成，发布的模型和网页里的模型必须是同一个文件。
import fs from 'fs';
import assert from 'assert';
import { SR, FPS, LEAD, MODEL_BYTES, PLAIN, VOICES, degree, rap, say, setReader, sing, syllablesOf, toReading, tts } from '../web/js/engine.js';
import { BLANK, SONGS, chordsOf, harmony, openSong, randomSong, warp } from '../web/js/songs.js';
process.chdir(new URL('..', import.meta.url).pathname.split('/').map(decodeURIComponent).join('/'));

// 网页脚本和样式的版本号要一起改，否则浏览器会把缓存里的旧文件和新文件混着用，或者把同一个模块加载两遍
const refs = [...fs.readdirSync('web/js').map((f) => `web/js/${f}`), 'web/index.html'].flatMap((f) => fs.readFileSync(f, 'utf8').match(/\.\/(?:js\/)?\w+\.(?:js|css)(?:\?v=\d+)?(?=['"])/g) || []);
assert.equal(new Set(refs.map((r) => r.split('?')[1])).size, 1, `脚本和样式的版本号不一致：${refs}`);

assert(fs.readFileSync('models/lvdou-89kb.lvd').equals(fs.readFileSync('web/models/lvdou.lvd')), '两份模型不一致');
assert.equal(MODEL_BYTES, fs.statSync('web/models/lvdou.lvd').size, '网页里写的模型大小不对');
for (const f of ['lvdou.wasm', 'g2p.wasm']) assert.equal(WebAssembly.Module.imports(new WebAssembly.Module(fs.readFileSync(`web/${f}`))).length, 0, `${f} 不应有导入`);
setReader(async (url) => new Uint8Array(fs.readFileSync('web/' + url.split('?')[0])));

function check(pcm, what) {
  let sum = 0, peak = 0;
  for (const v of pcm) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
  const rms = Math.sqrt(sum / pcm.length);
  assert(rms > .02 && rms < .4 && peak <= 1.2, `${what} 的音量异常：${rms} ${peak}`);
}

const samples = fs.readFileSync('web/js/try.js', 'utf8').match(/const SAMPLES = \[([\s\S]*?)\n\];/)[1].match(/', '([^']+)'\]/g).map((s) => s.slice(4, -2));
assert(samples.length >= 7);
for (const text of samples) {
  const reading = await toReading(text), out = [];
  for (const speed of [1, 1.5]) {
    const r = await say(reading, Object.assign({}, PLAIN, { speed }));
    check(r.pcm, text);
    assert.equal(r.syl.length, syllablesOf(reading).length, `${text} 的音节数对不上`);
    out.push(r.pcm.length);
  }
  assert(out[0] / out[1] > 1.25 && out[0] / out[1] < 1.7, `${text} 的语速不对`);
  console.log(`${(out[0] / SR).toFixed(2)} 秒  ${reading.replace(/\n/g, ' | ')}`);
}

const hello = await toReading('你好，我是绿豆。');
const dictCheck = await toReading('上山打老虎，可以理解，总统府，恐吓，吐血。', true);
assert.equal(dictCheck, 'shang4 shan1 da3 lao2 hu3 _ ke2 yi3 li2 jie3 _ zong2 tong2 fu3 _ kong3 he4 _ tu4 xie3 _', `词库拼音结果异常：${dictCheck}`);
for (const v of VOICES) check((await say(hello, v.v)).pcm, v.name);
for (const place of ['phone', 'cave', 'horn']) check((await say(hello, Object.assign({}, PLAIN, { place }))).pcm, place);
console.log(`${VOICES.length} 种声音、3 个地方正常`);

const ex = await tts();
for (const song of [...SONGS, ...Array.from({ length: 20 }, randomSong)]) {
  const list = [].concat(...song.lines), notes = list.map((n) => degree(n[0], song.key)), beats = list.map((n) => n[1]), total = beats.reduce((a, b) => a + b), py = syllablesOf(await toReading(song.lyrics));
  assert.equal(py.length, list.length, `${song.name} 的歌词和音符数量不同`);
  assert.equal(song.chords.length * 2, total, `${song.name} 的和弦长度不对`);
  const chord = chordsOf(openSong(song)), on = beats.map((_, i) => beats.slice(0, i).reduce((a, b) => a + b, 0)), h = harmony(song.key, notes, on.map(chord));
  for (let b = 0; b < total; b++) assert.equal(chord(b), song.chords[Math.floor(b / 2)], `${song.name} 没改过时和弦应该不变`);
  assert(notes.every((m, i) => h.high[i] > m && h.low[i] <= m), `${song.name} 的声部交叉`);
  assert(notes.every((m, i) => h.low[i] >= Math.min(49, m)), `${song.name} 的低声部太低`);
  if (song.id === 'random' ) continue;
  let k = 0;
  const pcm = sing(ex, song.lines.map((l) => l.map(() => py[k++]).join(' ')).join(' _ '), { notes, beats, bpm: song.bpm });
  check(pcm, song.name);
  assert(Math.abs(pcm.length / SR - LEAD / FPS - total * 60 / song.bpm) < .3, `${song.name} 的长度和乐谱对不上`);
}
// 改了长短以后，每个音的开头要能和原来的位置互相换算；很短和很长的音都要唱得出来
{
  const from = [1, 1, .5, 1.5, 2], to = [1, 3, .5, .5, 8], sum = (a, n) => a.slice(0, n).reduce((p, v) => p + v, 0);
  for (let i = 0; i <= from.length; i++) { assert.equal(warp(sum(from, i), from, to), sum(to, i)); assert.equal(warp(sum(to, i), to, from), sum(from, i)); }
  assert.equal(warp(2, to, from), 1 + 1 / 3);
  for (const bpm of [60, 200]) {
    const pcm = sing(ex, 'yi1 ke1 lv4 dou4 yuan2', { notes: [57, 59, 61, 62, 64], beats: to, bpm });
    check(pcm, '改过长短的音');
    assert(Math.abs(pcm.length / SR - LEAD / FPS - 13 * 60 / bpm) < .3, '改过长短以后总长度不对');
  }
}
// 自由编辑：和弦跟着旋律挑；歌词写到输入框的上限也要能唱
{
  const free = openSong(BLANK);
  free.notes = [[0, 1, 0], [2, 1, 0], [4, 2, 0], [3, 2, 0], [5, 2, 0], [6, 2, 0], [0, 2, 0]];
  const chord = chordsOf(free);
  assert.deepEqual([0, 2, 4, 6, 8, 10].map(chord), [0, 0, 3, 3, 4, 0]);
  check(sing(ex, Array(240).fill('dou4').join(' '), { notes: Array(240).fill(57), beats: Array(240).fill(1), bpm: 200 }), '240 个字');
}
const line = syllablesOf(await toReading('我是绿豆个头很小'));
check(rap(ex, line.join(' '), { onset: line.map((_, i) => LEAD + i * 16).concat(LEAD + 128), voice: PLAIN }), '说唱');
console.log(`${SONGS.length} 首歌和说唱正常`);
console.log('全部通过');
