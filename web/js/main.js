// 改了样式或脚本，要把这里和 index.html 里的版本号一起加一，浏览器才不会用缓存里的旧文件
import { $, player } from './bean.js?v=15';
import { SR, load, say, toReading } from './engine.js?v=15';
import { logo } from './hero.js?v=15';
import * as speak from './try.js?v=15';
import * as song from './song.js?v=15';
import './scale.js?v=15';

// 找出两个字各自开口的时刻（秒）：第一个是声音刚起来的地方，第二个是中段最安静的地方
function twoOnsets(pcm) {
  const BIN = SR / 100, env = [];
  for (let i = 0; i + BIN <= pcm.length; i += BIN) {
    let sum = 0;
    for (let j = i; j < i + BIN; j++) sum += pcm[j] * pcm[j];
    env.push(Math.sqrt(sum / BIN));
  }
  const floor = Math.max(...env) * .12, first = env.findIndex((v) => v > floor);
  let last = env.length - 1;
  while (last > first && env[last] <= floor) last--;
  let second = Math.round(first + (last - first) * .3);
  for (let i = second; i < first + (last - first) * .7; i++) if (env[i] < env[second]) second = i;
  return [first / 100, second / 100];
}
// 念出“绿豆”，念到哪个字就把哪个字的绿豆颠起来
$('nameBtn').onclick = async () => {
  const job = player.begin(null);
  try {
    const out = await say(await toReading('绿豆'));
    if (!job.alive()) return;
    await job.play(out.pcm);
    if (!job.alive()) return;
    twoOnsets(out.pcm).forEach((at, char) => logo.toss(char, player.at(at)));
  } catch (e) { console.error(e); }
};

load().then(() => {
  $('nameBtn').disabled = false;
  for (const part of [speak, song]) part.begin();
}).catch((e) => { console.error(e); speak.fail(); });
