#!/usr/bin/env python3
"""1.1.2 修复3 C1：倒计时告警帧的主操作按钮 3 倍放大图。

源图 out/qa_countdown_warn.png；按钮矩形从该图 sidecar 的 action_bar 推得（按钮在操作条最右侧），
输出 out/tmp/r112f3/r112f3_countdown_warn_btn_3x.png，并写 [SHOT_EXPECT] 到 out/r112f3_expect.log。
"""
import json
import os
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'out')
DST = os.path.join(OUT, 'tmp', 'r112f3')

side = json.load(open(os.path.join(OUT, 'qa_countdown_warn.json'), encoding='utf-8'))
bar = side['action_bar']['rect']
btn_text = ' / '.join(side['action_bar'].get('buttons') or [])
# 主按钮在操作条右端：取右侧 142px、上下各留 4px（sidecar 实测 action_bar 矩形）
x = int(bar['r']) - 142
y = int(bar['t']) - 4
w = 134
h = int(bar['b'] - bar['t']) + 8
im = Image.open(os.path.join(OUT, 'qa_countdown_warn.png'))
crop = im.crop((x, y, x + w, y + h))
crop = crop.resize((w * 3, h * 3), Image.LANCZOS)
os.makedirs(DST, exist_ok=True)
dst = os.path.join(DST, 'r112f3_countdown_warn_btn_3x.png')
crop.save(dst)
line = ('[SHOT_EXPECT] r112f3_countdown_warn_btn_3x.png :: 倒计时告警帧的主操作按钮 3 倍放大：按钮内「' +
        btn_text + '」为告警红色，读秒只剩 1 处，顶栏没有第二处读秒')
open(os.path.join(OUT, 'r112f3_expect.log'), 'w', encoding='utf-8').write(line + '\n')
print('[CROP] r112f3_countdown_warn_btn_3x.png ->', os.path.relpath(dst, ROOT))
print(line)
