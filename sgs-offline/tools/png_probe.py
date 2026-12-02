#!/usr/bin/env python3
"""APK 截图像素校验与断言叠框（V1 / 复核3）。

由 tools/apk_capture.js 调用，不直接面向用户。

子命令：
  sample <png> <x,y> [<x,y> ...] [--box=N]
      按物理像素坐标取色；--box=N 取 N×N 均值（N 为奇数更稳）。
      输出 JSON：[[r,g,b,a], ...]（0-255，四舍五入）。
  rects <in.png> <out.png> <rects.json>
      rects.json 为 [{"l":..,"t":..,"r":..,"b":..,"label":"..","ok":true|false}, ...]
      坐标为物理像素；矩形画在截图副本上，ok=true 绿框、false 红框，label 用 ASCII。
  size <png>
      输出 JSON [w, h]。

依赖 Pillow（系统 python3 已有；找不到时回退 DSH 运行时）。
"""
import json
import os
import sys

try:
    from PIL import Image, ImageDraw
except Exception as exc:  # pragma: no cover - 环境问题直接报错，不静默
    sys.stderr.write('Pillow 不可用：%s\n' % exc)
    sys.exit(2)


def cmd_size(path):
    with Image.open(path) as im:
        print(json.dumps(list(im.size)))
    return 0


def cmd_sample(path, points, box):
    with Image.open(path) as im:
        im = im.convert('RGBA')
        w, h = im.size
        px = im.load()
        out = []
        half = box // 2
        for (x, y) in points:
            xs = max(0, min(w - 1, int(round(x))))
            ys = max(0, min(h - 1, int(round(y))))
            if box <= 1:
                r, g, b, a = px[xs, ys]
                out.append([r, g, b, a])
                continue
            acc = [0, 0, 0, 0]
            n = 0
            for yy in range(max(0, ys - half), min(h, ys + half + 1)):
                for xx in range(max(0, xs - half), min(w, xs + half + 1)):
                    r, g, b, a = px[xx, yy]
                    acc[0] += r
                    acc[1] += g
                    acc[2] += b
                    acc[3] += a
                    n += 1
            out.append([int(round(v / n)) for v in acc])
    print(json.dumps(out))
    return 0


def cmd_stats(path):
    with Image.open(path) as im:
        g = im.convert('L')
        h = g.histogram()
        mx = max(i for i, c in enumerate(h) if c)
        # 平均亮度同样输出，便于报告记录；最大值用于结算截图判黑。
        total = sum(i * c for i, c in enumerate(h))
        n = g.size[0] * g.size[1]
        print(json.dumps({'max': mx, 'mean': round(total / max(1, n), 2), 'size': list(g.size)}))
    return 0


def cmd_rects(inp, outp, spec):
    with open(spec, 'r', encoding='utf-8') as f:
        rects = json.load(f)
    with Image.open(inp) as im0:
        im = im0.convert('RGB')
        draw = ImageDraw.Draw(im)
        for r in rects:
            l, t, rr, b = [float(r.get(k, 0)) for k in ('l', 't', 'r', 'b')]
            ok = bool(r.get('ok', True))
            color = (90, 230, 130) if ok else (255, 80, 70)
            width = int(r.get('line', 3))
            draw.rectangle([l, t, rr, b], outline=color, width=max(2, width))
            label = str(r.get('label', ''))
            if label:
                # 默认字体只覆盖 ASCII；label 由调用方保证 ASCII。
                tx, ty = l + 4, max(0, t - 16)
                draw.rectangle([tx - 2, ty - 1, tx + 7 * len(label) + 2, ty + 11], fill=(0, 0, 0))
                draw.text((tx, ty), label, fill=color)
        im.save(outp)
    print(json.dumps({'out': outp, 'rects': len(rects)}))
    return 0


def main(argv):
    if len(argv) < 2:
        sys.stderr.write(__doc__)
        return 2
    cmd = argv[1]
    box = 1
    args = []
    for a in argv[2:]:
        if a.startswith('--box='):
            box = max(1, int(a.split('=', 1)[1]))
        else:
            args.append(a)
    if cmd == 'sample':
        pts = []
        for a in args[1:]:
            x, y = a.split(',')
            pts.append((float(x), float(y)))
        return cmd_sample(args[0], pts, box)
    if cmd == 'stats':
        return cmd_stats(args[0])
    if cmd == 'rects':
        return cmd_rects(args[0], args[1], args[2])
    if cmd == 'size':
        return cmd_size(args[0])
    sys.stderr.write('未知子命令：%s\n' % cmd)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv))
