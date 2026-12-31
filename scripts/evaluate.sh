#!/bin/zsh
# 打包 -> 原生程序合成 100 句 -> 评分。用法: evaluate.sh CKPT BITS OUTDIR
set -e
cd "$(dirname "$0")/.."; mkdir -p $3
.venv/bin/python -m lvdou.pack $1 $3.lvd $2
.venv/bin/python - $3 <<'P'
import json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
o = sys.argv[1]
f = lambda j: subprocess.run(["./lvdou-cli", o + ".lvd", j["reading"], f"{o}/{j['uid']}.wav"], check=True)
list(ThreadPoolExecutor(6).map(f, map(json.loads, open("eval/test_refs.jsonl"))))
P
.venv-eval/bin/python eval/score.py $3 --refs eval/test_refs.jsonl --gt runs/eval_baselines/gt --json $3.json >/dev/null 2>&1
python3 eval/table.py runs/q2/test.json $3.json | cut -c1-180
