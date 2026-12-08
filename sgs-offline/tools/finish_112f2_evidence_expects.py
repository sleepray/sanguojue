#!/usr/bin/env python3
"""1.1.2 修复2 B3：为 `out/tmp/r13_e/` 的四张外部取证图生成 [SHOT_EXPECT]。

expect 只由 `tools/gen_expect.compose_expect()` 从 sidecar 里的可见内容拼出，不手写。
mode05 刷新前后两张菜单画面文字相同，按文件名加「刷新前 / 刷新后」区分（脚本派生，不是人工描述）。

用法：python3 tools/finish_112f2_evidence_expects.py
输出：out/r112f2_evidence_expect.log
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import gen_expect as G  # noqa: E402

NAMES = [
    ('f2_997_more', 'select', ''),
    ('f2_997_all', 'select', ''),
    ('mode05_before', 'menu', '（刷新前）'),
    ('mode05_after', 'menu', '（刷新后）'),
]


def main():
    lines = []
    for name, scene, suffix in NAMES:
        path = os.path.join(G.OUT_DIR, 'tmp', 'r13_e', name + '.json')
        if not os.path.exists(path):
            raise SystemExit('缺少 sidecar：' + path)
        with open(path, encoding='utf-8') as f:
            side = json.load(f)
        e = G.compose_expect(side, scene)
        if not e:
            raise SystemExit('sidecar 拼不出 expect：' + path)
        lines.append('[SHOT_EXPECT] %s.png :: %s%s' % (name, e, suffix))
    out = os.path.join(G.OUT_DIR, 'r112f2_evidence_expect.log')
    with open(out, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    for ln in lines:
        print(ln)
    print('OK：%d 条 -> %s' % (len(lines), os.path.relpath(out, ROOT)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
