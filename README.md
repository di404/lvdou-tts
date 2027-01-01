# 绿豆 TTS

一个 89 KB 的中文语音合成模型，可以在浏览器里离线运行。

**[在线体验](https://di404.github.io/lvdou-tts/)**

模型文件是 [lvdou-89kb.lvd](models/lvdou-89kb.lvd)。它在 100 句测试文本上的汉字识别错误率是 2.82%，UTMOS 3.38，NISQA v2 4.32，和其他模型的对比见 [eval/README.md](eval/README.md)。

模型的输入是拼音。网页里的汉字转拼音用 [pypinyin](https://github.com/mozillazg/python-pinyin) 的字典压成一张 28 KB 的表（`web/models/g2p.bin`），再加上二字词的多音字规则，由 `scripts/build_g2p.py` 生成。

## 本地运行

```bash
python3 -m http.server 8137 -d web
```

然后打开 http://127.0.0.1:8137 。修改 `src/lvdou.cpp` 后需要运行 `make` 重新编译。

## 命令行

需要支持 C++20 的编译器：

```bash
make lvdou-cli
./lvdou-cli models/lvdou-89kb.lvd "zao3 shang4 hao3 _ jin1 tian1 tian1 qi4 zhen1 bu2 cuo4" out.wav
```

数字 1 到 4 表示四声，5 表示轻声，`_` 表示停顿。最后可以再加一个数字调整语速，例如 `1.2`。

## 训练

下载标贝 BZNSYP 语料，放到 `corpus/`，然后运行：

```bash
uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python torch numpy scipy soundfile pyworld "setuptools<81"
.venv/bin/python scripts/prepare_data.py
.venv/bin/python train.py 名称 --cfg '{"d":64,"h":128,"enc":3,"dec":5,"dp":32}'
scripts/evaluate.sh runs/名称/last.pt 5 runs/名称/test
```

训练中断后，重新运行同一条命令可以接着训练。模型结构见 [docs/design.md](docs/design.md)，实验记录见 [docs/experiments.md](docs/experiments.md)。

BZNSYP 语料仅限非商业用途，商用前请自行确认授权。

## 许可证

源码及相关文档采用 [MIT 许可证](LICENSE)。语音模型、拼音模型及其网页副本不属于 MIT 授权范围，详见 [模型授权说明](MODEL_LICENSE.md)。语音模型基于标贝 BZNSYP 语料训练，暂限非商业用途。
