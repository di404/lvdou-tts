#!/usr/bin/env python3
"""排出网页页头的“绿豆”二字：892 粒绿豆的位置和朝向，写回 web/index.html。

改字形就改下面的 GLYPHS，然后运行：
    .venv/bin/python scripts/build_wordmark.py
需要 numpy 和 scipy。
"""
import base64
import re
from pathlib import Path

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.spatial import cKDTree

PAGE = Path(__file__).resolve().parent.parent / "web/index.html"
TOTAL = 892
RES = 5          # 每格采样点数
STRETCH = 1.38   # 绿豆占地的长宽比

# 每个字画在 100×100 的格子里。一行是一笔，依次经过若干个 (x, y, 半径)。
# 横细竖粗，点画上尖下圆。
GLYPHS = [
    [  # 绿
        [(22, 2, 1), (15, 14, 3.2), (6, 27, 4), (16, 27, 3), (29, 23, 2.6)],
        [(33, 17, 1), (22, 36, 3.6), (6, 54, 4.4), (18, 53, 3.2), (34, 48, 2.6)],
        [(3, 84, 4.6), (18, 80, 4), (37, 70, 1)],
        [(47, 9, 3.4), (70, 8.5, 3.2), (87, 8.5, 4.4), (86, 26, 4.8), (84, 43, 4.4)],
        [(48, 26, 3.1), (84, 25.5, 3.1)],
        [(40, 44.5, 3.5), (70, 43.5, 3.2), (92, 42.5, 3.6), (98, 42.5, 4.2)],
        [(69, 45, 5), (69, 70, 5.4), (68.5, 90, 5.6), (62, 94, 3.4), (54, 88, .8)],
        [(43, 51.5, .8), (48, 57, 3.3), (53, 64, 4.8)],
        [(40, 88, 4.4), (50, 80, 3.6), (61, 70, 1)],
        [(95, 50, 4.2), (88, 57, 3.3), (78, 65, 1)],
        [(74, 58, 1), (83, 74, 4), (91, 85, 5.6), (99, 90, 1.2)],
    ],
    [  # 豆
        [(12, 8, 3.8), (50, 7.5, 3.4), (82, 7, 4), (90, 7, 4.6)],
        [(24, 23, 5), (24.5, 40, 5.2), (25.5, 56, 4.8)],
        [(24, 24, 3.4), (55, 23.5, 3.4), (77, 23.5, 4.6), (76, 40, 5.2), (74.5, 56, 4.8)],
        [(25, 51, 3.2), (74, 50.5, 3.2)],
        [(29, 62, .8), (35, 70, 4), (39, 79, 6)],
        [(71, 61, 5), (65, 73, 4), (57, 86, 1)],
        [(3, 91.5, 3.8), (50, 91, 3.6), (90, 90.5, 4.2), (98, 90.5, 4.8)],
    ],
]


def trace(stroke):
    """把一笔展开成密集的圆：位置、半径、走向。"""
    p = np.array(stroke, float)
    t = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, :2], axis=0).T))]
    u = np.linspace(0, t[-1], int(t[-1] * 6) + 2)
    q = PchipInterpolator(t, p)(u)
    d = np.gradient(q[:, :2], axis=0)
    return np.c_[q, np.arctan2(d[:, 1], d[:, 0])]


def raster(glyph):
    """返回字形内部的采样点，以及每一点上笔画的走向。"""
    g = (np.arange(-8 * RES, 108 * RES) + .5) / RES
    px = np.stack(np.meshgrid(g, g), -1).reshape(-1, 2)
    best = np.full(len(px), np.inf)
    angle = np.zeros(len(px))
    for stroke in glyph:
        discs = trace(stroke)
        for x, y, r, a in discs:
            near = np.flatnonzero((abs(px[:, 0] - x) < r) & (abs(px[:, 1] - y) < r))
            depth = np.hypot(px[near, 0] - x, px[near, 1] - y) / r
            hit = depth < np.minimum(1, best[near])
            best[near[hit]] = depth[hit]
            angle[near[hit]] = a
    inside = best < 1
    return px[inside], angle[inside]


def pack(px, angle, count, rng, rounds=60):
    """让 count 粒绿豆各占同样大的一块地方，长边顺着笔画。"""
    seeds = px[rng.choice(len(px), count, replace=False)]
    c, s = np.cos(angle), np.sin(angle)
    for _ in range(rounds):
        _, near = cKDTree(seeds).query(px, k=10)
        d = px[:, None] - seeds[near]
        along = (d[..., 0] * c[:, None] + d[..., 1] * s[:, None]) / STRETCH
        across = d[..., 1] * c[:, None] - d[..., 0] * s[:, None]
        own = near[np.arange(len(px)), np.argmin(along ** 2 + across ** 2, axis=1)]
        size = np.bincount(own, minlength=count)
        mean = np.stack([np.bincount(own, px[:, k], count) for k in (0, 1)], 1) / np.maximum(size, 1)[:, None]
        mean[size == 0] = px[rng.choice(len(px), (size == 0).sum())]
        seeds = mean
    # 走向没有正反，按两倍角取平均
    a = np.arctan2(np.bincount(own, np.sin(2 * angle), count), np.bincount(own, np.cos(2 * angle), count)) / 2
    return seeds, a


def main():
    rng = np.random.default_rng(7)
    shapes = [raster(g) for g in GLYPHS]
    areas = [len(px) for px, _ in shapes]
    first = round(TOTAL * areas[0] / sum(areas))
    out = []
    for (px, angle), count in zip(shapes, (first, TOTAL - first)):
        seeds, a = pack(px, angle, count, rng)
        order = np.argsort(seeds[:, 0])
        xy = np.round((seeds[order] + 10) * 512).astype("<u2")
        turn = np.round((a[order] % np.pi) / np.pi * 65535).astype("<u2")
        out.append(np.c_[xy, turn])
    data = base64.b64encode(np.concatenate(out).astype("<u2").tobytes()).decode()
    cell = sum(areas) / RES ** 2 / TOTAL
    line = f"const WORDMARK = {{ first: {first}, cell: {cell:.3f}, data: '{data}' }};"
    html, n = re.subn(r"const WORDMARK = .*", lambda _: line, PAGE.read_text())
    if n != 1:
        raise SystemExit("web/index.html 里没有找到 WORDMARK")
    PAGE.write_text(html)
    print(f"绿 {first} 粒，豆 {TOTAL - first} 粒，每粒占 {cell:.2f} 平方格，数据 {len(data)} 字符")


if __name__ == "__main__":
    main()
