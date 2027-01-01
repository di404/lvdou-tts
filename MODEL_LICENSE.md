# 模型授权 / Model licensing

本仓库的 MIT 许可证适用于源码及相关文档，不适用于模型权重、训练语料或其他第三方数据。此说明同样适用于 `models/` 和 `web/models/` 中的模型及其副本。

## 语音模型 / Voice models

语音模型使用标贝 BZNSYP（CSMSC）语料训练。按照 [标贝公开的语料使用条款](https://www.data-baker.com/en/datasets/freeDatasets/)，该语料仅限非商业用途。

在作者有权授权的范围内，语音模型可用于非商业用途，并可修改及再分发，须保留本说明及来源声明。第三方权利及语料条款仍然适用；本说明不代表标贝对训练产物商用或再分发的授权。商业用途请另行确认相关权利和授权。

The voice models are trained on DataBaker's BZNSYP (CSMSC) corpus, which is provided for non-commercial use. To the extent of the author's rights, non-commercial use, modification and redistribution of the voice models are permitted, provided that this notice and attribution are retained. Third-party rights and dataset terms remain applicable. This notice does not represent DataBaker's permission for commercial use or redistribution of trained weights. Commercial use requires separate clearance of the relevant rights.

## 拼音表 / G2P table

汉字转拼音用到的 `web/models/g2p.bin` 由 [pypinyin](https://github.com/mozillazg/python-pinyin) 的字典生成，`scripts/build_g2p.py` 可以重新生成，不包含标贝语料的内容。pypinyin 采用 MIT 许可证，使用时请保留它的来源声明。

The G2P table (`web/models/g2p.bin`) is generated from the [pypinyin](https://github.com/mozillazg/python-pinyin) dictionary by `scripts/build_g2p.py`. It contains no DataBaker corpus content. pypinyin is distributed under the MIT license; please retain its attribution.
