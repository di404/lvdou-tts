// 曲子和歌词。旋律都已进入公有领域，歌词是自己写的。
// line 是一句：[音级, 拍数]，音级 0 是主音，负数是低八度的音。chords 每两拍一个和弦，写根音的音级。
import { degree } from './engine.js?v=8';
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

// 给旋律配两个声部：高声部取旋律下方的和弦音再升八度，低声部唱根音
export function harmony(song, notes, beats) {
  let beat = 0;
  const high = [], bass = [];
  notes.forEach((m, i) => {
    const root = song.chords[Math.min(song.chords.length - 1, Math.floor(beat / 2 + 1e-6))];
    let best = -99;
    for (let o = -14; o <= 14; o += 7) for (const k of [0, 2, 4]) { const p = degree(root + k + o, song.key); if (p <= m - 3 && p > best) best = p; }
    high.push(best + 12);
    let b = degree(root, song.key);
    while (b > song.key + 4) b -= 12;
    bass.push(b - 12);
    beat += beats[i];
  });
  return { high, bass };
}
