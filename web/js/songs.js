// 曲子和歌词。旋律都已进入公有领域，歌词是自己写的。
// line 是一句：[音级, 拍数]，音级 0 是主音，负数是低八度的音。chords 每两拍一个和弦，写根音的音级。
import { degree } from './engine.js?v=15';
const L = (deg, beats) => deg.map((d, i) => [d, beats[i]]);
const q = (n) => new Array(n).fill(1);
export const SONGS = [
  { id: 'star', name: '小星星', key: 57, bpm: 104, lyrics: '一颗绿豆圆又圆，泡进水里睡一天。',
    lines: [L([0, 0, 4, 4, 5, 5, 4], [1, 1, 1, 1, 1, 1, 2]), L([3, 3, 2, 2, 1, 1, 0], [1, 1, 1, 1, 1, 1, 2])], chords: [0, 0, 3, 0, 3, 0, 4, 0] },
  { id: 'tiger', name: '两只老虎', key: 57, bpm: 126, round: 8, lyrics: '一颗绿豆，一颗绿豆，圆滚滚，圆滚滚。泡在清清水里，盖上棉花被子，发芽了，发芽了。',
    lines: [L([0, 1, 2, 0], q(4)), L([0, 1, 2, 0], q(4)), L([2, 3, 4], [1, 1, 2]), L([2, 3, 4], [1, 1, 2]),
      L([4, 5, 4, 3, 2, 0], [.5, .5, .5, .5, 1, 1]), L([4, 5, 4, 3, 2, 0], [.5, .5, .5, .5, 1, 1]), L([0, -3, 0], [1, 1, 2]), L([0, -3, 0], [1, 1, 2])], chords: new Array(16).fill(0) },
  { id: 'birthday', name: '生日快乐', key: 60, bpm: 108, bar: 3, lyrics: '祝你生日快乐，祝你生日快乐，祝绿豆生日快乐，祝你生日快乐。',
    lines: [L([-3, -3, -2, -3, 0, -1], [.5, .5, 1, 1, 1, 2]), L([-3, -3, -2, -3, 1, 0], [.5, .5, 1, 1, 1, 2]), L([-3, -3, 4, 2, 0, -1, -2], [.5, .5, 1, 1, 1, 1, 1]), L([3, 3, 2, 0, 1, 0], [.5, .5, 1, 1, 1, 2])],
    chords: [0, 0, 4, 4, 4, 0, 0, 0, 3, 3, 4, 0] },
  { id: 'bells', name: '铃儿响叮当', key: 57, bpm: 160, lyrics: '绿豆汤，绿豆汤，冰镇绿豆汤，大家快来端起小碗，一口全部喝光。',
    lines: [L([2, 2, 2], [1, 1, 2]), L([2, 2, 2], [1, 1, 2]), L([2, 4, 0, 1, 2], [1, 1, 1.5, .5, 4]), L([3, 3, 3, 3, 3, 2, 2, 2], [1, 1, 1.5, .5, 1, 1, 1.5, .5]), L([2, 1, 1, 2, 1, 4], [1, 1, 1, 1, 2, 2])],
    chords: [0, 0, 0, 0, 0, 0, 0, 0, 3, 3, 0, 0, 1, 1, 4, 4] },
  { id: 'joy', name: '欢乐颂', key: 57, bpm: 126, lyrics: '绿豆绿豆多么可爱，圆圆滚滚真精彩，大家围着锅边坐好，等它开花端上来。',
    lines: [L([2, 2, 3, 4, 4, 3, 2, 1], q(8)), L([0, 0, 1, 2, 2, 1, 1], [1, 1, 1, 1, 1.5, .5, 2]), L([2, 2, 3, 4, 4, 3, 2, 1], q(8)), L([0, 0, 1, 2, 1, 0, 0], [1, 1, 1, 1, 1.5, .5, 2])],
    chords: [0, 0, 4, 4, 0, 0, 4, 4, 0, 0, 4, 4, 0, 0, 4, 0] },
];
export const BLANK = { id: 'free', name: '自由编辑', key: 57, bpm: 100, lyrics: '', lines: [], chords: [] };

// 随机写一段：强拍用和弦里的音，其余在五声音阶里走一步，最后回到主音
export function randomSong() {
  const five = [-3, -2, 0, 1, 2, 4, 5], pick = (a) => a[Math.floor(Math.random() * a.length)];
  const prog = pick([[0, 0, 5, 5, 3, 3, 4, 0], [0, 0, 3, 3, 4, 4, 0, 0], [5, 5, 3, 3, 0, 0, 4, 0]]);
  const rhythm = pick([[1, 1, 1, 1, 1, 1, 2], [1, .5, .5, 1, 1, 2, 2], [1.5, .5, 1, 1, 1, 1, 2]]);
  let at = 3;
  const lines = [0, 1].map((r) => {
    let beat = r * 8;
    return rhythm.map((b, i) => {
      const root = prog[Math.floor(beat / 2)], inChord = five.filter((d) => [0, 2, 4].indexOf(((d - root) % 7 + 7) % 7) >= 0);
      let d = five[at];
      if (beat % 2 === 0) d = inChord.reduce((a, c) => (Math.abs(c - d) + Math.random() < Math.abs(a - d) + Math.random() ? c : a));
      if (r && i === 6) d = 0;
      at = Math.max(0, Math.min(five.length - 1, five.indexOf(d) + pick([-2, -1, -1, 1, 1, 2])));
      beat += b;
      return [d, b];
    });
  });
  return { id: 'random', name: '随机写一段', key: 57, bpm: 100 + Math.floor(Math.random() * 30), lyrics: SONGS[0].lyrics, lines, chords: prog };
}

// 改过每个音的长短以后，按 from 的长短数到第 b 拍的地方，在 to 的长短里是第几拍
export function warp(b, from, to) {
  let i = 0, x = 0, y = 0;
  while (i < from.length && b >= x + from[i] - 1e-6) { x += from[i]; y += to[i]; i++; }
  return i < from.length ? y + (b - x) / from[i] * to[i] : y + b - x;
}

// 摊开成可以编辑的样子。notes 是 [音级, 拍数, 原来的拍数]，后来加的音没有原来的拍数，记成 0；starts 是每句第一个音的序号
export function openSong(song) {
  const starts = [];
  let n = 0;
  for (const l of song.lines) { starts.push(n); n += l.length; }
  return Object.assign({}, song, { notes: [].concat(...song.lines).map(([d, b]) => [d, b, b]), base: n, starts });
}

// 第 b 拍用哪个和弦。曲子里原有的音沿用写好的和弦；后来加的音每两拍挑一个，看哪个和弦包含的旋律音最多
export function chordsOf(song) {
  const beats = song.notes.map((n) => n[1]), base = song.notes.map((n) => n[2]), on = [], picked = new Map();
  const end = beats.reduce((a, b) => { on.push(a); return a + b; }, 0);
  const pick = (w) => {
    if (!picked.has(w)) {
      let best = 0, top = 0;
      for (const [root, bias] of [[0, .1], [4, .06], [3, .04], [5, .02], [1, 0]]) {
        const sum = song.notes.reduce((a, n, i) => a + Math.max(0, Math.min(on[i] + n[1], w * 2 + 2) - Math.max(on[i], w * 2)) * ([0, 2, 4].includes(((n[0] - root) % 7 + 7) % 7) ? 1 : 0), bias);
        if (sum > top) { top = sum; best = root; }
      }
      picked.set(w, best);
    }
    return picked.get(w);
  };
  return (b) => {
    const i = on.findIndex((a, k) => b >= a - 1e-6 && b < a + beats[k] - 1e-6);
    if (!song.chords.length || i >= 0 && !base[i]) return pick(Math.floor(Math.min(b, end - .01) / 2 + 1e-6));
    return song.chords[Math.floor(warp(b, beats, base) / 2 + 1e-6) % song.chords.length];
  };
}

// 给旋律配两个声部，都用和弦里的音：低声部在旋律下方，高声部比旋律高。
// 模型说话的音高大约是 53 到 64，唱到 49 以下就有电音感，所以低声部不再往下走，
// 旋律本身已经很低时就和旋律唱同一个音
const LOWEST = 49;
export function harmony(key, notes, roots) {
  const high = [], low = [];
  notes.forEach((m, i) => {
    const under = [];
    for (let o = 14; o >= -21; o -= 7) for (const k of [4, 2, 0]) { const p = degree(roots[i] + k + o, key); if (p <= m - 3) under.push(p); }
    high.push(under[0] + 12);
    low.push(under[1] >= LOWEST ? under[1] : under[0] >= LOWEST ? under[0] : m);
  });
  return { high, low };
}
