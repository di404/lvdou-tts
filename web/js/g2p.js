// 汉字转拼音：单字读音表 + 二字词的多音字规则，数据在 models/g2p.bin（scripts/build_g2p.py 生成）
const CJK_LO = 0x4e00, CJK_HI = 0x9fff;
const YI = 0x4e00, BU = 0x4e0d;
const DEC = new TextDecoder();

// 按位读，和 scripts/build_g2p.py 里的 BitWriter 对应
class Bits {
  constructor(u8, at) { this.u8 = u8; this.i = at * 8; }
  read(n) {
    let v = 0;
    for (let k = 0; k < n; k++, this.i++) v = (v << 1) | ((this.u8[this.i >> 3] >> (7 - (this.i & 7))) & 1);
    return v;
  }
}

const DIGIT = ['ling', 'yi', 'er', 'san', 'si', 'wu', 'liu', 'qi', 'ba', 'jiu'];
const DIGIT_TONE = [2, 1, 4, 1, 4, 3, 4, 1, 1, 3];
// 英文字母的中文读法
const LETTER = {
  A: ['ei', 1], B: ['bi', 4], C: ['xi', 1], D: ['di', 4], E: ['yi', 4], F: ['ai', 4, 'fu', 5],
  G: ['ji', 4], H: ['ei', 1, 'chi', 5], I: ['ai', 4], J: ['zhei', 4], K: ['kei', 1], L: ['ai', 4, 'er', 5],
  M: ['ai', 4, 'mu', 5], N: ['en', 1], O: ['ou', 1], P: ['pi', 4], Q: ['qiu', 1], R: ['a', 4, 'er', 5],
  S: ['ai', 4, 'si', 5], T: ['ti', 4], U: ['you', 1], V: ['wei', 4], W: ['da', 4, 'bu', 5], X: ['ai', 4, 'ke', 5],
  Y: ['wai', 1], Z: ['zei', 4],
};
// 文件大小这类写法按中文习惯连读
const UNIT = { KB: [['kei', 1], ['bi', 4]], MB: [['zhao', 4]], GB: [['ji', 4]] };

export function createG2P(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x3150564c) throw new Error('g2p.bin 格式不对');  // "LVP1"
  const nSyl = dv.getUint16(6, true), nChars = dv.getUint16(8, true);
  const nPoly = dv.getUint16(10, true), rbits = dv.getUint16(14, true);

  // 无调音节表
  const syls = [];
  let at = 16;
  for (let i = 0; i < nSyl; i++) {
    const len = buf[at++];
    syls.push(DEC.decode(buf.subarray(at, at + len)));
    at += len;
  }
  // 收字位图：基本区每个码位一位，位上为 1 的字按码位顺序编号
  const span = CJK_HI - CJK_LO + 1, bitBytes = (span + 7) >> 3;
  const bitmap = buf.subarray(at, at + bitBytes);
  at += bitBytes;
  const rank = new Map();
  for (let i = 0; i < span; i++) {
    if ((bitmap[i >> 3] >> (7 - (i & 7))) & 1) rank.set(CJK_LO + i, rank.size);
  }
  // 每字的默认读音
  const base = new Uint16Array(nChars), rb = new Bits(buf, at);
  for (let i = 0; i < nChars; i++) base[i] = rb.read(rbits);
  at += (nChars * rbits + 7) >> 3;
  // 多音字规则：字 +（左邻或右邻，读音），键的末位 1 表示右邻
  const rules = new Map(), rl = new Bits(buf, at);
  let prev = 0;
  for (let i = 0; i < nPoly; i++) {
    const r = (prev += rl.read(13)), n = rl.read(12);
    for (let k = 0; k < n; k++) {
      const key = rl.read(16), val = rl.read(rbits);
      rules.set(r * 65536 + key, val);
    }
  }

  const syl = (py, tone, sep = 0) => ({ py, tone, sep });
  const fromIndex = (v) => ({ py: syls[(v / 5) | 0], tone: (v % 5) + 1, sep: 0 });

  // 整数读法：1050 -> yi1 qian1 ling2 wu3 shi2
  function emitInt(n, out) {
    if (n === 0) { out.push(syl(DIGIT[0], DIGIT_TONE[0])); return; }
    const start = out.length;
    const four = (v, leadZero) => {
      const seg = out.length, units = [1000, 100, 10, 1], up = ['qian', 'bai', 'shi', ''], ut = [1, 3, 2, 0];
      let zero = leadZero;
      for (let i = 0; i < 4; i++) {
        const q = Math.floor(v / units[i]);
        v %= units[i];
        if (q > 0) {
          if (zero) { out.push(syl(DIGIT[0], DIGIT_TONE[0])); zero = false; }
          // 十几读作 shi2 ji3，不说 yi1 shi2 ji3
          if (!(i === 2 && q === 1 && !leadZero && out.length === start)) out.push(syl(DIGIT[q], DIGIT_TONE[q]));
          if (ut[i]) out.push(syl(up[i], ut[i]));
        } else zero = out.length > seg;
      }
    };
    if (n >= 1e8) { four(Math.floor(n / 1e8), false); out.push(syl('yi', 4)); n %= 1e8; if (n > 0 && n < 1e7) out.push(syl(DIGIT[0], DIGIT_TONE[0])); }
    if (n >= 1e4) { four(Math.floor(n / 1e4), false); out.push(syl('wan', 4)); n %= 1e4; if (n > 0 && n < 1e3) out.push(syl(DIGIT[0], DIGIT_TONE[0])); }
    if (n > 0) {
      if (n >= 10 && n <= 19 && out.length === start) {
        out.push(syl('shi', 2));
        if (n > 10) out.push(syl(DIGIT[n - 10], DIGIT_TONE[n - 10]));
      } else four(n, false);
    }
  }

  function convert(text) {
    const src = [];
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if (c >= 0xff10 && c <= 0xff19) src.push(c - 0xff10 + 48);
      else if (c >= 0xff21 && c <= 0xff3a) src.push(c - 0xff21 + 65);
      else if (c >= 0xff41 && c <= 0xff5a) src.push(c - 0xff41 + 97);
      else src.push(c);
    }
    const out = [];
    for (let i = 0; i < src.length; ) {
      const c = src[i];
      if (c === 0x3001 || c === 0xff0c || c === 0x2c || c === 0x3002 || c === 0x2e || c === 0xff1b || c === 0x3b || c === 0xff1a || c === 0x3a) {
        if (out.length && !out[out.length - 1].sep) out[out.length - 1].sep = 1;
        i++; continue;
      }
      if (c === 0x3f || c === 0xff1f) { if (out.length) out[out.length - 1].sep = 2; i++; continue; }
      if (c === 0x21 || c === 0xff01) { if (out.length) out[out.length - 1].sep = 3; i++; continue; }
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x3000) { i++; continue; }

      if (c >= 48 && c <= 57) {
        let j = i, val = 0;
        while (j < src.length && src[j] >= 48 && src[j] <= 57) { val = val * 10 + (src[j] - 48); j++; }
        const dot = j + 1 < src.length && src[j] === 0x2e && src[j + 1] >= 48 && src[j + 1] <= 57;
        if (j - i === 4 && !dot && j < src.length && src[j] === 0x5e74) {
          // 年份逐位读：2026 nian2
          for (let k = i; k < j; k++) out.push(syl(DIGIT[src[k] - 48], DIGIT_TONE[src[k] - 48]));
        } else {
          let end = j, pct = false;
          if (dot) { end = j + 1; while (end < src.length && src[end] >= 48 && src[end] <= 57) end++; }
          if (end < src.length && src[end] === 0x25) { pct = true; out.push(syl('bai', 3), syl('fen', 1), syl('zhi', 1)); }
          if (j - i <= 12) emitInt(val, out);
          else for (let k = i; k < j; k++) out.push(syl(DIGIT[src[k] - 48], DIGIT_TONE[src[k] - 48]));
          if (dot) {
            out.push(syl('dian', 3));
            for (let k = j + 1; k < end; k++) out.push(syl(DIGIT[src[k] - 48], DIGIT_TONE[src[k] - 48]));
            j = end;
          }
          if (pct) j = end + 1;
        }
        i = j; continue;
      }

      if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        const pair = String.fromCharCode(c).toUpperCase() + (i + 1 < src.length ? String.fromCharCode(src[i + 1]).toUpperCase() : '');
        const unit = UNIT[pair];
        if (unit && !(i + 2 < src.length && /[A-Za-z]/.test(String.fromCharCode(src[i + 2])))) {
          for (const [py, tone] of unit) out.push(syl(py, tone));
          i += 2; continue;
        }
        const m = LETTER[String.fromCharCode(c).toUpperCase()];
        if (m) for (let k = 0; k < m.length; k += 2) out.push(syl(m[k], m[k + 1]));
        i++; continue;
      }

      const r = rank.get(c);
      if (r === undefined) { i++; continue; }
      let hit;
      if (i + 1 < src.length && rank.has(src[i + 1])) hit = rules.get(r * 65536 + ((src[i + 1] - CJK_LO) << 1) + 1);
      if (hit === undefined && i > 0 && rank.has(src[i - 1])) hit = rules.get(r * 65536 + ((src[i - 1] - CJK_LO) << 1));
      const o = fromIndex(hit === undefined ? base[r] : hit);
      // 变调只认“一”“不”这两个字，不认读音，免得“衣、依、医”被当成“一”
      if (c === YI) o.yi = true;
      else if (c === BU) o.bu = true;
      out.push(o);
      i++;
    }
    if (!out.length) return '';

    // 一、不 的变调
    for (let k = 0; k + 1 < out.length; k++) {
      const cur = out[k], next = out[k + 1];
      if (cur.sep) continue;
      if (cur.yi && cur.tone === 1) {
        if (k > 0 && out[k - 1].py === 'di') continue;
        if (k + 2 < out.length && next.py === 'er' && out[k + 2].py === 'san') continue;
        if (k > 0 && out[k - 1].py === next.py) cur.tone = 5;
        else if (next.tone === 4) cur.tone = 2;
        else if (next.tone <= 3) cur.tone = 4;
      } else if (cur.bu && cur.tone === 4) {
        if (k > 0 && out[k - 1].py === next.py) cur.tone = 5;
        else if (next.tone === 4) cur.tone = 2;
      }
    }
    // 三声连读：连着的三声里，最后一个之前的都读成二声
    for (let k = 0; k < out.length; ) {
      let j = k;
      while (j < out.length && out[j].tone === 3) {
        if (out[j].sep) { j++; break; }
        j++;
      }
      if (j - k >= 2) for (let m = k; m < j - 1; m++) out[m].tone = 2;
      k = j === k ? k + 1 : j;
    }

    let s = '';
    for (let k = 0; k < out.length; k++) {
      const o = out[k];
      s += (k ? ' ' : '') + o.py + o.tone;
      if (o.sep === 1) s += ' _';
      else if (o.sep === 2) s += ' ?';
      else if (o.sep === 3) s += ' !';
    }
    return s;
  }

  return { convert };
}
