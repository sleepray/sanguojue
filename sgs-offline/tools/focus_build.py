#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""focus_build.py — 双将分屏立绘的横向焦点计算、左右半张预览与总览图。

用法:
  python3 tools/focus_build.py \
      --manifest /tmp/generals_manifest.json \
      --faces /tmp/faces_final.json \
      --outdir out/ui/b10b/focus \
      [--overrides out/ui/b10b/focus/overrides.json] \
      [--sheet-cols 4] [--sheet-rows 6] [--preview-w 120]

原理（与 CSS 一致）:
  座位立绘区 174x232，左右各半张 = 87x232，宽高比 HALF_ASPECT = 0.375。
  两侧都用 object-fit: cover; object-position: <focus>% 13%，高度撑满。
  cover 按高度缩放，可见宽度占原图宽度比例 v = HALF_ASPECT / (imgW/imgH)。
  object-position f% 时可见窗口左边缘（归一化）L = f*(1-v)，窗口中心 = L + v/2。
  要让人脸中心 faceX 落在半张中央: f = (faceX - v/2) / (1 - v)。
  最终 focus = clamp(round(f*100), 3, 97)。

完整性检查:
  人脸 bbox 必须完整落在可见窗口内并留 MARGIN（图宽 2%）边距。
  不满足时把窗口中心推到 bbox 中心重算；仍不满足（脸比窗口还宽 / 脸贴图片边缘）记 clipRisk。

输出:
  focus.json          每名武将的 name/file/faceX/focus/adjusted/autoFixed/clipRisk/faces
  focus-values.txt    按 id 排序的 "id name focus"，方便贴进 data.js
  focus/{id}_left.jpg / {id}_right.jpg   左右半张预览（同一 focus，JPEG q85）
  sheet_NN.jpg        总览图，每页 24 名（4 列 x 6 行，每名一行：名字+左半+右半）
  focus/sheet_NN.jpg  同一张总览的副本（需求里写作 focus/sheet_NN.jpg，两处都放）

预览尺寸用 120x320 而不是 120x160：半张容器宽高比是 87/232=0.375，
120x160 的 0.75 比例会把画面横向压扁一倍，根本模拟不出 cover 裁切。
"""

import argparse
import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

HALF_ASPECT = 87.0 / 232.0          # 半张容器宽高比
MARGIN = 0.02                       # 完整性检查留白（按原图宽归一化）
CLAMP_LO, CLAMP_HI = 3, 97
PREVIEW_ASPECT = HALF_ASPECT        # 预览必须保持真实半张比例，否则模拟失真

FONT_PATHS = [
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
]


def load_font(size):
    for p in FONT_PATHS:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def load_json(path):
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def visible_frac(w, h):
    """cover 下可见宽度占原图宽度的比例。"""
    return HALF_ASPECT / (w / h)


def focus_from_face(face_x, v):
    return (face_x - v / 2.0) / (1.0 - v)


def window(focus, v):
    f = focus / 100.0
    left = f * (1.0 - v)
    return left, left + v


def contains(box, focus, v, margin=MARGIN):
    """box=(x0,x1) 归一化；判断是否完整落在可见窗口内（留 margin）。"""
    x0, x1 = box
    if x1 - x0 > v - 2 * margin:
        return False
    L, R = window(focus, v)
    return x0 >= L + margin and x1 <= R - margin


def render_half(img, focus, size):
    """模拟 cover + object-position: 返回半张效果图。"""
    cw, ch = size
    w, h = img.size
    s = ch / h                                   # 按高度缩放
    disp_w = max(cw, int(round(w * s)))
    scaled = img.resize((disp_w, ch), Image.LANCZOS)
    offset = (disp_w - cw) * (focus / 100.0)
    left = int(round(offset))
    left = max(0, min(disp_w - cw, left))
    return scaled.crop((left, 0, left + cw, ch))


def build(manifest, faces, outdir, overrides, cols, rows, preview_w):
    by_id = {f['id']: f for f in faces}
    os.makedirs(outdir, exist_ok=True)
    prev_dir = os.path.join(outdir, 'focus')
    os.makedirs(prev_dir, exist_ok=True)

    preview_h = int(round(preview_w / PREVIEW_ASPECT))
    results = []
    for item in manifest:
        gid = item['id']
        det = by_id.get(gid, {})
        fp = item['file']
        img = Image.open(fp).convert('RGB')
        w, h = img.size
        v = visible_frac(w, h)

        ov = overrides.get(str(gid), {})
        vision_face_x = det.get('faceX')
        face_x = vision_face_x
        box = None
        if face_x is not None and det.get('boxW'):
            box = (face_x - det['boxW'] / 2.0, face_x + det['boxW'] / 2.0)
            box = (max(0.0, box[0]), min(1.0, box[1]))

        auto_fixed = False
        clip_risk = False
        manual = 'focus' in ov or 'faceX' in ov

        # 1) 基准值：人脸推导；无脸 -> 50；有 override 直接用
        if 'faceX' in ov:
            face_x = float(ov['faceX'])
            box = (max(0.0, face_x - 0.06), min(1.0, face_x + 0.06))
        if 'focus' in ov:
            focus = int(ov['focus'])
        elif face_x is not None:
            focus = int(round(focus_from_face(face_x, v) * 100))
        else:
            focus = 50
        focus = max(CLAMP_LO, min(CLAMP_HI, focus))
        # 自动推导值（以 Vision 原始检测为准，无脸默认 50），用于判断 adjusted
        if vision_face_x is not None:
            auto_focus = max(CLAMP_LO, min(CLAMP_HI, int(round(focus_from_face(vision_face_x, v) * 100))))
        else:
            auto_focus = 50

        # 2) 完整性检查 + 自动修正
        if face_x is not None and box is not None:
            # 人脸本身贴图片边缘：无法在可见窗口里留边距
            if box[0] <= 0.005 or box[1] >= 0.995:
                clip_risk = True
            if not contains(box, focus, v):
                center = (box[0] + box[1]) / 2.0
                cand = int(round(focus_from_face(center, v) * 100))
                cand = max(CLAMP_LO, min(CLAMP_HI, cand))
                if contains(box, cand, v):
                    if cand != focus and not manual:
                        auto_fixed = True
                    focus = cand
                else:
                    clip_risk = True
                    if not manual:
                        # 尽量逼近但不标记 autoFixed（无法完整包含）
                        focus = cand

        L, R = window(focus, v)
        results.append({
            'id': gid,
            'name': item['name'],
            'file': fp,
            'w': w,
            'h': h,
            'faceX': None if face_x is None else round(face_x, 4),
            'focus': focus,
            'adjusted': bool(focus != auto_focus),
            'autoFixed': auto_fixed,
            'clipRisk': clip_risk,
            'faces': int(det.get('faces', 0)),
            'win': [round(L, 4), round(R, 4)],
            'overrideReason': ov.get('reason', ''),
        })

        # 3) 预览（左右同 focus，裁切结果一致，分别落盘供总览排版）
        half = render_half(img, focus, (preview_w, preview_h))
        p = os.path.join(prev_dir, f'{gid:03d}')
        half.save(p + '_left.jpg', 'JPEG', quality=85, optimize=True)
        half.save(p + '_right.jpg', 'JPEG', quality=85, optimize=True)

    # 4) focus.json / focus-values.txt
    out_json = {}
    for r in sorted(results, key=lambda x: x['id']):
        out_json[str(r['id'])] = {
            'name': r['name'],
            'file': r['file'],
            'faceX': r['faceX'],
            'focus': r['focus'],
            'adjusted': r['adjusted'],
            'autoFixed': r['autoFixed'],
            'clipRisk': r['clipRisk'],
            'faces': r['faces'],
        }
    with open(os.path.join(outdir, 'focus.json'), 'w', encoding='utf-8') as f:
        json.dump(out_json, f, ensure_ascii=False, indent=1)
        f.write('\n')
    with open(os.path.join(outdir, 'focus-values.txt'), 'w', encoding='utf-8') as f:
        for r in sorted(results, key=lambda x: x['id']):
            f.write(f"{r['id']} {r['name']} {r['focus']}\n")

    # 5) 总览图
    sheets = make_sheets(results, prev_dir, outdir, cols, rows, preview_w, preview_h)
    return results, sheets


def make_sheets(results, prev_dir, outdir, cols, rows, pw, ph, label_w=None):
    title_font = load_font(15)
    tag_font = load_font(13)
    pad = 8
    label_h = 24
    cell_w = pw * 2 + 6
    cell_h = ph + label_h + pad
    per_page = cols * rows
    sheets = []
    for pi in range(0, len(results), per_page):
        chunk = results[pi:pi + per_page]
        W = cols * (cell_w + pad) + pad
        H = rows * (cell_h + pad) + pad
        sheet = Image.new('RGB', (W, H), (32, 34, 40))
        dr = ImageDraw.Draw(sheet)
        for k, r in enumerate(chunk):
            cx = pad + (k % cols) * (cell_w + pad)
            cy = pad + (k // cols) * (cell_h + pad)
            # 标题行
            warn = ''
            color = (230, 230, 230)
            if r['faceX'] is None:
                warn = ' NOFACE'
                color = (255, 170, 60)
            elif r['clipRisk']:
                warn = ' CLIP'
                color = (255, 90, 90)
            elif r['autoFixed']:
                warn = ' AUTO'
                color = (120, 220, 255)
            elif r['adjusted']:
                warn = ' FIX'
                color = (255, 230, 90)
            dr.text((cx + 2, cy + 2),
                    f"{r['id']} {r['name']} f={r['focus']}{warn}",
                    fill=color, font=title_font)
            # 左右半张
            lp = os.path.join(prev_dir, f"{r['id']:03d}_left.jpg")
            rp = os.path.join(prev_dir, f"{r['id']:03d}_right.jpg")
            li = Image.open(lp)
            ri = Image.open(rp)
            sheet.paste(li, (cx, cy + label_h))
            sheet.paste(ri, (cx + pw + 6, cy + label_h))
            dr.rectangle([cx, cy + label_h, cx + cell_w - 1, cy + label_h + ph - 1],
                         outline=(80, 84, 92), width=1)
            dr.line([(cx + pw + 3, cy + label_h), (cx + pw + 3, cy + label_h + ph)],
                    fill=(80, 84, 92), width=1)
            dr.text((cx + 2, cy + label_h + ph - 14), 'L', fill=(200, 200, 200), font=tag_font)
            dr.text((cx + pw + 8, cy + label_h + ph - 14), 'R', fill=(200, 200, 200), font=tag_font)
        name = f'sheet_{pi // per_page + 1:02d}.jpg'
        path = os.path.join(outdir, name)
        sheet.save(path, 'JPEG', quality=88, optimize=True)
        # 需求里总览图写作 focus/sheet_NN.jpg，预览在 outdir/focus/ 子目录，
        # 这里同时放一份到预览目录，两种路径都能找到（内容完全一致）。
        sheet.save(os.path.join(prev_dir, name), 'JPEG', quality=88, optimize=True)
        sheets.append(path)
    return sheets


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', required=True)
    ap.add_argument('--faces', required=True)
    ap.add_argument('--outdir', default='out/ui/b10b/focus')
    ap.add_argument('--overrides', default='')
    ap.add_argument('--cols', type=int, default=4)
    ap.add_argument('--rows', type=int, default=6)
    ap.add_argument('--preview-w', type=int, default=120)
    a = ap.parse_args()

    manifest = load_json(a.manifest)
    faces = load_json(a.faces)
    ov_path = a.overrides or os.path.join(a.outdir, 'overrides.json')
    overrides = load_json(ov_path) if os.path.exists(ov_path) else {}

    results, sheets = build(manifest, faces, a.outdir, overrides, a.cols, a.rows, a.preview_w)

    total = len(results)
    with_face = sum(1 for r in results if r['faceX'] is not None)
    no_face = total - with_face
    at50 = sum(1 for r in results if r['focus'] == 50)
    adj = sum(1 for r in results if r['adjusted'])
    autofix = sum(1 for r in results if r['autoFixed'])
    clip = sum(1 for r in results if r['clipRisk'])
    print(f'total={total} with_face={with_face} no_face={no_face} '
          f'focus50={at50} adjusted={adj} autoFixed={autofix} clipRisk={clip}')
    print(f'sheets={len(sheets)} previews={total * 2}')
    noface = [f"{r['id']} {r['name']}" for r in results if r['faceX'] is None]
    if noface:
        print('NOFACE: ' + ', '.join(noface))
    cliplist = [f"{r['id']} {r['name']}" for r in results if r['clipRisk']]
    if cliplist:
        print('CLIPRISK: ' + ', '.join(cliplist))
    if overrides:
        print(f'overrides applied: {sorted(overrides.keys(), key=lambda s: int(s))}')


if __name__ == '__main__':
    main()
