"""把多个 score.py 的 json 汇总成一张表。用法: table.py a.json b.json ..."""
import json, sys
ks = None
for f in sys.argv[1:]:
    s = json.load(open(f))["summary"]
    if ks is None:
        ks = [k for k in s if s[k].get("mean") is not None]; print(f"{'':34s}" + "".join(f"{k[:11]:>12s}" for k in ks))
    print(f"{f.replace('runs/', '').replace('.json', '')[-33:]:34s}" + "".join(f"{s[k]['mean']:12.2f}" if k in s else " " * 12 for k in ks))
