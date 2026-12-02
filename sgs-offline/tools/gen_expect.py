#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核9 V3：按截图文件名从 qa_e2e 运行日志的 PASS 行 actual 生成 review.json 的 screenshots[].expect。

用法（lead 在最终 run2 跑完后执行）：
  python3 tools/gen_expect.py
      # 默认读 out/qa_e2e_run2.log，写 out/qa_e2e_expect.json，并打印表格
  python3 tools/gen_expect.py out/qa_e2e_run2.log --out out/qa_e2e_expect.json
  python3 tools/gen_expect.py --review docs/1.1.0-复核9报告.review.json
      # 只预览：把 review.json 里能匹配到的截图 expect 覆盖为本次生成值并打印差异，不写文件
  python3 tools/gen_expect.py --review docs/1.1.0-复核9报告.review.json --apply
      # 真的把匹配到的 screenshots[].expect 写回 review.json（其余字段不动）

规则：
  1. 只认本轮日志的 [PASS] 行（FAIL/SKIP 会显式标注，不伪装成通过）；
  2. expect = 该用例 PASS 行 actual 文本（去掉句尾“截图 qa_xxx.png/截图已生成”这类自指）；
  3. 同一用例产出多张截图时，在 actual 后追加该图自己的视口/子场景，避免多张图共用一句；
  4. 截图名 → 用例的映射来自 tools/qa_e2e.js 的 shot() 调用（本文件 SCREENSHOTS 表），
     动态文件名（T62 的 qa_countdown_single_<视口>_<场景>.png）用模式匹配。

只读日志与 review.json；除 --apply 写 review.json 外不修改任何文件。
"""

import argparse
import datetime
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_LOG = os.path.join(ROOT, 'out', 'qa_e2e_run2.log')
DEFAULT_OUT = os.path.join(ROOT, 'out', 'qa_e2e_expect.json')

# 截图文件名 → (用例 id, 该图自己的视口/子场景)
# 顺序与 tools/qa_e2e.js 的 shot() 调用一致；用例 id 用于取 PASS 行 actual。
SCREENSHOTS = [
    ('qa_menu.png', 'T01', '主菜单 1600×900'),
    ('qa_menu_team_modes.png', 'T02', '主菜单团队模式（2v2/3v3）切换态'),
    ('qa_menu_1v1.png', 'T02', '主菜单 1v1 选中态'),
    ('qa_select_8p.png', 'T05', '8p 选将页'),
    ('qa_mulligan.png', 'T06', '手气卡弹窗'),
    ('qa_mulligan_hand.png', 'T06b', '手气卡弹窗 4 张手牌'),
    ('qa_mulligan_keep.png', 'T07', '手气卡“保留手牌”'),
    ('qa_table_8p.png', 'T09', '8p 牌桌（7 个对手座位）'),
    ('qa_settings.png', 'T10', '设置抽屉'),
    ('qa_identity_mark.png', 'T11', '身份标记点击循环'),
    ('qa_ai_arrow.png', 'T32', 'AI 出牌方向箭头'),
    ('qa_surrender_vanished.png', 'T13b', 'AI 回合中投降确认框存活'),
    ('qa_surrender_confirm.png', 'T13', '投降确认框'),
    ('qa_result_8p.png', 'T14', '8 人结算页'),
    ('qa_table_5p.png', 'T16', '五人身份局牌桌'),
    ('qa_quit_confirm.png', 'T17', '对局内退出确认'),
    ('qa_select_1v1.png', 'T18', '1v1 选将页'),
    ('qa_table_1v1.png', 'T19', '1v1 牌桌'),
    ('qa_countdown_normal.png', 'T20', '倒计时正常态'),
    ('qa_countdown_warn.png', 'T21', '倒计时 ≤10s 变红'),
    ('qa_discard.png', 'T22', '弃牌阶段'),
    ('qa_response_shan.png', 'T23', '响应【闪】'),
    ('qa_target_arrow.png', 'T24', '1600×900，悬停目标座位时点击前的单段直线箭头'),
    ('qa_1v1_result.png', 'T25', '1v1 结算页'),
    ('qa_target_arrow_t24b.png', 'T24b', '1600×900，独立冻结对局补测的单段直线箭头'),
    ('qa_demo_1v1.png', 'T27', '自动演示 1v1'),
    ('qa_phase_banner.png', 'T28', '阶段横幅'),
    ('qa_skill_banner.png', 'T29', '技能横幅'),
    ('qa_table_2v2.png', 'T33', '2v2 牌桌'),
    ('qa_continue.png', 'T34', '刷新后“继续”按钮'),
    ('qa_save_loaded.png', 'T34', '读档后的对局'),
    ('qa_role_marks.png', 'T56', '身份标记随存档恢复'),
    ('qa_result_2v2.png', 'T35', '2v2 结算页'),
    ('qa_table_3v3.png', 'T36', '3v3 牌桌'),
    ('qa_result_3v3.png', 'T36', '3v3 结算页'),
    ('qa_audio_probe.png', 'T37', '音频播放观测'),
    ('qa_skill_lines.png', 'T38', '技能提示（最多 3 行、无底板）'),
    ('qa_equip_strip.png', 'T39', '1600×900，座位 1 四件装备的外挂栏'),
    ('qa_equip_strip_792.png', 'T39', '792×323，座位 1 四件装备的外挂栏'),
    ('qa_liuli_table_pick.png', 'T40', '8p 流离选目标（顶部取消/确认，无全屏弹窗）'),
    ('qa_tiesuo_chain.png', 'T41', '双目标铁索 2 弧 + 1 连线（截图为弧/连线可见时）'),
    ('qa_modal_refresh.png', 'T42', 'chooseCards 点击后不重播全屏 fadeIn'),
    ('qa_identity_colors.png', 'T43', '身份徽记颜色'),
    ('qa_ddz_table.png', 'T44', '斗地主 3 人牌桌（公开身份）'),
    ('qa_ddz_landlord_win.png', 'T44', '斗地主地主胜结算'),
    ('qa_ddz_farmer_win.png', 'T45', '斗地主农民胜结算'),
    ('qa_hand_fan.png', 'T47', '8p 手牌 5 张居中扇形'),
    ('qa_judge_card.png', 'T48a', '判定牌独立帧（判定标签不压牌名）'),
    ('qa_wugu_tray.png', 'T48b', '五谷托盘独立帧'),
    ('qa_wuxie_center.png', 'T48c', '无懈中央牌与五谷托盘共存帧（reveal 不盖托盘标题/牌名）'),
    ('qa_rende_flow.png', 'T48d', '仁德飞牌独立帧（无 reveal/五谷残留）'),
    ('qa_center_card.png', 'T48e', '中央牌独立帧（无 reveal/五谷/判定）'),
    ('qa_countdown_ring.png', 'T48f', '90-45 读秒圆环帧'),
    ('qa_audio_wuxie.png', 'T49', '无懈可击男女声顺序'),
    ('qa_role_death_reveal.png', 'T50', '死亡后揭示真实身份'),
    ('qa_equip_tooltip.png', 'T52', '装备 tooltip 不压手牌'),
    ('qa_3v3_result.png', 'T51', '3v3 AI 对局结算'),
    ('qa_equip_wusheng_play.png', 'T57', '装备格发起【武圣】【杀】选目标'),
    ('qa_equip_wusheng_resp.png', 'T58', '响应【杀】时从装备格打出【武圣】'),
    ('qa_equip_qixi_play.png', 'T59', '甘宁从装备格发起【奇袭】'),
    ('qa_choosecards_equip.png', 'T60', 'chooseCards 弹窗打开且装备牌（麒麟弓）选中时'),
    ('qa_tip_zhiheng.png', 'T61', '说明浮层（ⓘ/长按）'),
    ('qa_dual_detail.png', 'T63', '双将详情弹窗打开时（两将技能合并列表）'),
]

# 动态文件名：T62 每视口 × 每类请求各一张
COUNTDOWN_SCREENS = [
    ('qa_countdown_single_792x323_play.png', '792×323，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_response.png', '792×323，响应读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_pick.png', '792×323，选牌读秒（手牌区角标）'),
    ('qa_countdown_single_792x323_modal.png', '792×323，选目标弹窗读秒（浮条取消按钮）'),
    ('qa_countdown_single_1280x800_play.png', '1280×800，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_response.png', '1280×800，响应读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_pick.png', '1280×800，选牌读秒（手牌区角标）'),
]

VIEWPORT_OF = {
    'qa_equip_strip_792.png': '792×323',
    'qa_countdown_single_792x323_play.png': '792×323',
    'qa_countdown_single_792x323_response.png': '792×323',
    'qa_countdown_single_792x323_pick.png': '792×323',
    'qa_countdown_single_792x323_modal.png': '792×323',
    'qa_countdown_single_1280x800_play.png': '1280×800',
    'qa_countdown_single_1280x800_response.png': '1280×800',
    'qa_countdown_single_1280x800_pick.png': '1280×800',
}

# 旧日志兼容：复核9 把 T48 拆成 T48a～T48f；旧日志只有 T48 行时回落到它。
# 新日志里 T48a～T48f 各自有 PASS 行，优先用精确匹配，不会走到别名。
ALIASES = {'T48a': 'T48', 'T48b': 'T48', 'T48c': 'T48', 'T48d': 'T48', 'T48e': 'T48', 'T48f': 'T48'}

LINE_RE = re.compile(r'^\[(PASS|FAIL|SKIP)\]\s+(\S+)\s+(.*?)\s+\(([\d.]+)(ms|s)\)\s+—\s+(.*)$')
SHOTS_RE = re.compile(r'^SCREENSHOTS:\s*(.*)$')

# 日志里 actual 常以“；截图 qa_xxx.png”自指，生成 expect 时去掉，避免与图片路径重复
TAIL_SHOT_RE = re.compile(r'[；;]\s*截图[^；]*$')
TAIL_SHOT_GENERATED_RE = re.compile(r'[；;]\s*截图已生成\s*$')


def clean_actual(text):
    s = (text or '').strip()
    s = TAIL_SHOT_GENERATED_RE.sub('', s)
    s = TAIL_SHOT_RE.sub('', s)
    return s.strip()


def parse_log(path):
    cases = {}
    shot_line = None
    with open(path, 'r', encoding='utf-8', errors='replace') as f:
        for raw in f:
            line = raw.rstrip('\n')
            m = LINE_RE.match(line)
            if m:
                status, cid, title, num, unit, actual = m.groups()
                ms = float(num) * (1000.0 if unit == 's' else 1.0)
                cases[cid] = {
                    'status': status,
                    'title': title.strip(),
                    'actual': actual.strip(),
                    'ms': int(ms),
                }
                continue
            m = SHOTS_RE.match(line)
            if m:
                shot_line = [x.strip() for x in m.group(1).split(',') if x.strip()]
    return cases, shot_line


def build_entries(cases, produced):
    """produced: 日志里实际产出的截图名列表（按出现顺序，去重）。"""
    known = {name: (cid, scene) for name, cid, scene in SCREENSHOTS}
    known.update({name: ('T62', scene) for name, scene in COUNTDOWN_SCREENS})
    # 按用例分组统计，用于判断是否需要追加子场景
    group = {}
    for name in produced:
        if name not in known:
            continue
        group.setdefault(known[name][0], []).append(name)

    entries = []
    missing = []
    for name in produced:
        if name not in known:
            if name.startswith('qa_fail_'):
                continue
            missing.append(name)
            continue
        cid, scene = known[name]
        case = cases.get(cid)
        case_alias = None
        if not case and cid in ALIASES and ALIASES[cid] in cases:
            case_alias = ALIASES[cid]
            case = cases[case_alias]
        if not case:
            entries.append({
                'path': 'out/' + name, 'case': cid, 'status': 'MISSING',
                'expect': '（日志中没有用例 ' + cid + ' 的记录）', 'scene': scene,
                'viewport': VIEWPORT_OF.get(name, ''),
            })
            continue
        actual = clean_actual(case['actual'])
        if case['status'] != 'PASS':
            expect = '（用例 ' + cid + ' ' + case['status'] + '：' + actual + '）'
        else:
            expect = actual
            if len(group.get(cid, [])) > 1 and scene:
                expect = actual + '；' + scene
        entry = {
            'path': 'out/' + name,
            'case': cid,
            'status': case['status'],
            'expect': expect,
            'scene': scene,
            'viewport': VIEWPORT_OF.get(name, '1600×900'),
        }
        if case_alias:
            entry['case_alias'] = case_alias
        entries.append(entry)
    return entries, missing


def cmd_review(args):
    with open(args.review, 'r', encoding='utf-8') as f:
        review = json.load(f)
    cases, shot_line = parse_log(args.log)
    produced = shot_line or [s['path'].split('/')[-1] for s in review.get('screenshots', [])]
    unique = []
    seen = set()
    for n in produced:
        if n not in seen:
            seen.add(n)
            unique.append(n)
    entries, missing = build_entries(cases, unique)
    by_path = {e['path']: e for e in entries}
    shots = review.get('screenshots', [])
    changed = []
    unmatched = []
    for s in shots:
        p = s.get('path', '')
        name = p.split('/')[-1]
        e = by_path.get('out/' + name)
        if not e:
            unmatched.append(p)
            continue
        old = s.get('expect', '')
        if old != e['expect']:
            changed.append({'path': p, 'old': old, 'new': e['expect']})
            s['expect'] = e['expect']
    print('review.json 截图 %d 张，匹配 %d 张，更新 expect %d 条，未匹配 %d 张'
          % (len(shots), len(shots) - len(unmatched), len(changed), len(unmatched)))
    for u in unmatched:
        print('  [未匹配] ' + u)
    for c in changed:
        print('  [更新] ' + c['path'])
        print('         旧: ' + (c['old'] or '（空）'))
        print('         新: ' + c['new'])
    if args.apply:
        with open(args.review, 'w', encoding='utf-8') as f:
            json.dump(review, f, ensure_ascii=False, indent=2)
            f.write('\n')
        print('已写回 ' + args.review)
    else:
        print('（未写文件；加 --apply 才会写回 review.json）')
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='按截图文件名从 qa_e2e 日志 PASS 行生成 review.json 的 screenshots[].expect')
    ap.add_argument('log', nargs='?', default=DEFAULT_LOG, help='qa_e2e 日志（默认 out/qa_e2e_run2.log）')
    ap.add_argument('--out', default=DEFAULT_OUT, help='输出 JSON（默认 out/qa_e2e_expect.json）')
    ap.add_argument('--review', default=None, help='review.json 路径：匹配并预览/写回 screenshots[].expect')
    ap.add_argument('--apply', action='store_true', help='配合 --review，真正写回 review.json')
    args = ap.parse_args(argv)

    if not os.path.exists(args.log):
        print('日志不存在：' + args.log, file=sys.stderr)
        return 2

    cases, shot_line = parse_log(args.log)
    if not cases:
        print('日志里没有解析到任何 [PASS]/[FAIL]/[SKIP] 行：' + args.log, file=sys.stderr)
        return 3

    if args.review:
        return cmd_review(args)

    produced = shot_line or [n for n, _, _ in SCREENSHOTS]
    unique, seen = [], set()
    for n in produced:
        if n not in seen:
            seen.add(n)
            unique.append(n)
    entries, missing = build_entries(cases, unique)

    payload = {
        'source_log': os.path.relpath(args.log, ROOT),
        'generated_at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
        'case_count': len(cases),
        'screenshot_count': len(entries),
        'screenshots': entries,
        'unknown_screenshots': missing,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write('\n')

    print('日志：%s（解析用例 %d 个，截图 %d 张）' % (args.log, len(cases), len(entries)))
    print('输出：%s' % args.out)
    for e in entries:
        line = '  %-46s %-5s %-5s %s' % (e['path'].split('/')[-1], e['case'], e['status'], e['expect'])
        print(line if len(line) <= 240 else line[:237] + '...')
    if missing:
        print('未登记映射的截图（不生成 expect）：' + ', '.join(missing))
    return 0


if __name__ == '__main__':
    sys.exit(main())
