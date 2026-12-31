// 检查网页用到的模型和 WASM：汉字转拼音、合成都要正常，发布的模型和网页里的模型必须是同一个文件。
import fs from 'fs';
import assert from 'assert';
process.chdir(new URL('..', import.meta.url).pathname.split('/').map(decodeURIComponent).join('/'));

const load = async (wasm, model, fn) => {
  const mod = new WebAssembly.Module(fs.readFileSync(wasm)), bytes = fs.readFileSync(model);
  assert.equal(WebAssembly.Module.imports(mod).length, 0, `${wasm} 不应有导入`);
  const ex = new WebAssembly.Instance(mod).exports;
  ex.wasm_reset_all();
  const ptr = ex.wasm_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer).set(bytes, ptr);
  assert(ex[fn](ptr, bytes.length), `${model} 加载失败`);
  return ex;
};
const put = (ex, text) => {
  ex.wasm_reset();
  const u8 = new TextEncoder().encode(text + '\0'), ptr = ex.wasm_alloc(u8.length);
  new Uint8Array(ex.memory.buffer).set(u8, ptr);
  return ptr;
};

assert(fs.readFileSync('models/lvdou-89kb.lvd').equals(fs.readFileSync('web/models/lvdou.lvd')), '两份模型不一致');
const html = fs.readFileSync('web/index.html', 'utf8');
assert.equal(+html.match(/MODEL_BYTES = (\d+)/)[1], fs.statSync('web/models/lvdou.lvd').size, '网页里写的模型大小不对');

const g2p = await load('web/g2p.wasm', 'web/models/g2p.zg2u', 'g2p_load');
const tts = await load('web/lvdou.wasm', 'web/models/lvdou.lvd', 'tts_load');
const samples = html.match(/const SAMPLES = \[([\s\S]*?)\n  \];/)[1].match(/', '([^']+)'\]/g).map((s) => s.slice(4, -2));
assert(samples.length >= 7);
for (const text of samples) for (const s of text.match(/[^\n。！？!?]+[。！？!?]*/g)) {
  const len = g2p.g2p_convert(put(g2p, s));
  const reading = new TextDecoder().decode(new Uint8Array(g2p.memory.buffer, g2p.g2p_out_ptr(), len)).trim();
  const lens = [1, 1.5].map((speed) => {
    const n = tts.tts_synth(put(tts, reading), speed);
    const pcm = new Float32Array(tts.memory.buffer, tts.tts_pcm_ptr(), n);
    const rms = Math.sqrt(pcm.reduce((a, x) => a + x * x, 0) / n);
    assert(rms > .02 && rms < .5, `${s} 的音量异常：${rms}`);
    return n;
  });
  const ratio = lens[0] / lens[1];
  assert(ratio > 1.3 && ratio < 1.7, `${s} 的语速不对：${ratio}`);
  console.log(`${(lens[0] / 24000).toFixed(2)} 秒  ${reading}`);
}
console.log('全部通过');
