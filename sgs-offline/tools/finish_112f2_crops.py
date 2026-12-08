#!/usr/bin/env python3
"""1.1.2 修复2 B2/B4：按 qa_e2e / APK 取证脚本量测出的裁剪清单生成放大图，并输出 [SHOT_EXPECT]。

输入 out/r112f2_crops.json：
  { "targets": [ { "source": "qa_tiesuo_chain.png", "rect": {x,y,width,height}, "scale": 2, "expect": "..." } ] }
输出：
  - out/tmp/r112f2/<source 去掉扩展名>_x<scale>.png
  - stdout 与 out/r112f2_expect.log 里的 `[SHOT_EXPECT] <文件名> :: <expect>`
gen_expect.py --extra-log out/r112f2_expect.log 用这些行生成 review.json 的 screenshots[].expect，
不再手写。

用法：python3 tools/finish_112f2_crops.py [--manifest out/r112f2_crops.json]
"""
import argparse
import json
import os
import sys

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'out')
CROP_DIR = os.path.join(OUT, 'tmp', 'r112f2')
EXPECT_LOG = os.path.join(OUT, 'r112f2_expect.log')


# 输出名固定为 r112f2_*（任务书要求），按源图映射；源图可能在 out/、out/ui/b10b/、out/tmp/。
NAME_MAP = {
    'qa_tiesuo_chain.png': 'r112f2_tiesuo_%dx.png',
    'qa_equip_tooltip.png': 'r112f2_tooltip_%dx.png',
    '112_apk_wugu_wuxie.png': 'r112f2_apk_tray_%dx.png',
}


def resolve_source(name):
    for d in (OUT, os.path.join(OUT, 'ui', 'b10b'), os.path.join(OUT, 'tmp')):
        p = os.path.join(d, name)
        if os.path.exists(p):
            return p
    return None


def crop_one(t):
    src = resolve_source(t['source'])
    if not src:
        raise SystemExit('缺少源图：' + t['source'])
    im = Image.open(src).convert('RGB')
    r = t['rect']
    x = max(0, int(r['x']))
    y = max(0, int(r['y']))
    w = min(im.width - x, int(r['width']))
    h = min(im.height - y, int(r['height']))
    if w <= 0 or h <= 0:
        raise SystemExit('裁剪区域越界：%s %s' % (t['source'], r))
    scale = int(t.get('scale') or 2)
    box = im.crop((x, y, x + w, y + h))
    out = box.resize((w * scale, h * scale), Image.LANCZOS)
    pat = NAME_MAP.get(t['source'])
    name = (pat % scale) if pat else (os.path.splitext(t['source'])[0] + '_x%d.png' % scale)
    dst = os.path.join(CROP_DIR, name)
    out.save(dst)
    return name, os.path.relpath(dst, ROOT), w, h, scale


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', default=os.path.join(OUT, 'r112f2_crops.json'))
    args = ap.parse_args()
    if not os.path.exists(args.manifest):
        raise SystemExit('缺少裁剪清单：' + args.manifest)
    with open(args.manifest, encoding='utf-8') as f:
        man = json.load(f)
    targets = man.get('targets') or []
    if not targets:
        raise SystemExit('裁剪清单为空：' + args.manifest)
    os.makedirs(CROP_DIR, exist_ok=True)
    lines = []
    for t in targets:
        name, rel, w, h, scale = crop_one(t)
        expect = str(t.get('expect') or '').strip()
        if not expect:
            raise SystemExit('裁剪目标缺少 expect：' + t['source'])
        # expect 口径：画面里看到什么 + 放大倍数；不带坐标/类名/毫秒。
        text = '%s（%d 倍放大，原图区域 %d×%d）' % (expect, scale, w, h)
        lines.append('[SHOT_EXPECT] %s :: %s' % (name, text))
        print('[CROP] %s %s' % (name, rel))
    with open(EXPECT_LOG, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    for ln in lines:
        print(ln)
    print('OK：%d 张放大图 -> %s；expect -> %s' % (len(lines), os.path.relpath(CROP_DIR, ROOT), os.path.relpath(EXPECT_LOG, ROOT)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
