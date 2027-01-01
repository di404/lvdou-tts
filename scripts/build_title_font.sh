#!/bin/sh
# 从“起司奶蓋烏龍宋”里取出网页标题用到的字，生成 web/fonts/title.woff2。
# 改了 h2、页头标语或网站名称后要重新运行。需要 pip install fonttools brotli。
# 用法：scripts/build_title_font.sh CheeseFoamOolongSongLite-Bold.ttf
set -e
cd "$(dirname "$0")/.."
TEXT='绿豆 TTS
只有 89 KB 的中文语音合成
如果绿豆 TTS 是一粒绿豆，Piper 就有这么一堆
和其他语音合成模型对比
它还会唱歌说唱'
"${PYTHON:-python3}" -m fontTools.subset "$1" --text="$TEXT" --unicodes=U+00A0,U+0030-0039 \
  --flavor=woff2 --layout-features=kern --name-IDs='*' --output-file=web/fonts/title.woff2
