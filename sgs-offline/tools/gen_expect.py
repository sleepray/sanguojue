#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核10 U5：按「每张图自己的子场景 actual」生成 review.json 的 screenshots[].expect。

用法（lead 在最终全量跑完后执行）：
  python3 tools/gen_expect.py
      # 默认读本轮 out/qa_e2e_*.log（取最新一份），写 out/qa_e2e_expect.json，并打印表格
  python3 tools/gen_expect.py out/qa_e2e_20261203T120000.log --out out/qa_e2e_expect.json
  python3 tools/gen_expect.py --review docs/1.1.0-复核10报告.review.json
      # 只预览：把 review.json 里能匹配到的截图 expect 覆盖为本次生成值并打印差异，不写文件
  python3 tools/gen_expect.py --review docs/1.1.0-复核10报告.review.json --apply
      # 真的把匹配到的 screenshots[].expect 写回 review.json（其余字段不动）
  python3 tools/gen_expect.py --extra-log out/apk_capture.log
      # 合并其它取证工具的 [SHOT_EXPECT] 行（APK 截图：武将名必须来自截图那一刻的 DOM）

规则（复核10 U5 收紧，违反即非 0 退出）：
  1. expect 只取「这张图自己的」actual：
     - qa_e2e 的 shot(name,row,{expect}) 会写一行 `[SHOT_EXPECT] <文件名> :: <文本>`；
       gen_expect 优先用这一行；
     - 同一用例产出多张图时，每张都必须有自己的 [SHOT_EXPECT]，否则报错退出（不再整段复用用例 actual）；
     - 只有「一个用例一张图」的旧用例才回落到该用例 PASS 行的 actual。
  2. 结尾不能有空值：expect 为空、只剩「提示=」「：」「；」这类空片段、或日志里解析不到该用例的 PASS 行，
     都算失败（退出码 4），不会静默生成空 expect。纯占位符（空串/仅空白/仅「?」/「？」/「?：」）
     同样失败（退出码 4）；正常问句（含实质文字，如「是否发动？请选择」）不拦。
  3. 同一句 expect 不能分配给 ≥2 张不同截图：每张图只描述它自己那一刻的画面，违反退出码 4。
  4. 截图名 → 用例的映射来自 tools/qa_e2e.js 的 shot() 调用（本文件 SCREENSHOTS 表）；
     未登记的新截图会进入 unknown_screenshots 并以退出码 5 失败（要求 unknown_screenshots=0）。
  5. APK 等外部取证工具用 `--extra-log` 合并：这些截图必须自己带 [SHOT_EXPECT]（武将名从 DOM 读），
     不手写、不从 qa_e2e 的用例 actual 推断。

只读日志与 review.json；除 --apply 写 review.json、--out 写生成 JSON 外不修改任何文件。
"""

import argparse
import datetime
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'out')
DEFAULT_OUT = os.path.join(OUT_DIR, 'qa_e2e_expect.json')

# 截图文件名 → (用例 id, 该图自己的子场景说明，仅在生成失败时用于提示)
# 顺序与 tools/qa_e2e.js 的 shot() 调用一致；文件名必须与 qa_e2e 实际写出的完全一致。
SCREENSHOTS = [
    ('qa_menu.png', 'T01', '主菜单 1600×900'),
    ('qa_menu_team_modes.png', 'T02', '主菜单团队模式（2v2/3v3）切换态'),
    ('qa_menu_1v1.png', 'T02', '主菜单 1v1 选中态'),
    ('qa_select_8p.png', 'T05', '8p 选将页'),
    ('qa_select_wait.png', 'T05b', '非主公等待主公选将的等待态'),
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
    ('qa_identity_colors.png', 'T43', '身份徽记颜色（唯一主公 + 已翻开/标记身份）'),
    ('qa_ddz_table.png', 'T44', '斗地主 3 人牌桌（公开身份）'),
    ('qa_ddz_landlord_win.png', 'T44', '斗地主地主胜结算'),
    ('qa_ddz_farmer_win.png', 'T45', '斗地主农民胜结算'),
    ('qa_hand_fan.png', 'T47', '8p 手牌 5 张居中扇形'),
    ('qa_judge_card.png', 'T48a', '判定牌独立帧（判定标签不压牌名）'),
    ('qa_wugu_tray.png', 'T48b', '五谷托盘独立帧（选牌前，3 张待选）'),
    ('qa_wugu_tray_after.png', 'T48b', '五谷托盘独立帧（获得后，剩余张数 + 获得提示）'),
    ('qa_wuxie_center.png', 'T48c', '无懈中央牌与五谷托盘共存帧（reveal 不盖托盘标题/牌名）'),
    ('qa_rende_flow.png', 'T48d', '仁德飞牌独立帧（刘备→目标，飞牌可见）'),
    ('qa_center_card.png', 'T48e', '中央牌独立帧（无 reveal/五谷/判定）'),
    ('qa_countdown_ring.png', 'T48f', '出牌读秒帧（主操作按钮内 90s）'),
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

# 动态文件名：T62 每视口 × 每类请求各一张（每张都必须有自己的 [SHOT_EXPECT]）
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

# APK / 外部取证截图：expect 必须来自该工具自己的 [SHOT_EXPECT]（武将名从截图那一刻的 DOM 读）。
EXTERNAL_SCREENSHOTS = {
    'r9_apk_aim_straight.png': 'APK 瞄准线取证（武将名来自 DOM）',
    'r9_apk_aim_straight_rects.png': 'APK 瞄准线叠框图',
    'r9_apk_equip_strip_792.png': 'APK 外挂栏取证（武将名来自 DOM）',
    'r9_apk_equip_strip_792_rects.png': 'APK 外挂栏叠框图',
}

LINE_RE = re.compile(r'^\[(PASS|FAIL|SKIP)\]\s+(\S+)\s+(.*?)\s+\(([\d.]+)(ms|s)\)\s+—\s+(.*)$')
SHOTS_RE = re.compile(r'^SCREENSHOTS:\s*(.*)$')
SHOT_EXPECT_RE = re.compile(r'^\[SHOT_EXPECT\]\s+(\S+\.png)\s+::\s+(.+)$')

# 日志里 actual 常以“；截图 qa_xxx.png”自指，生成 expect 时去掉，避免与图片路径重复
TAIL_SHOT_RE = re.compile(r'[；;]\s*截图[^；]*$')
TAIL_SHOT_GENERATED_RE = re.compile(r'[；;]\s*截图已生成\s*$')
# 「提示=」「文案：」这类空片段（结尾冒号/等号后没有内容）
EMPTY_TAIL_RE = re.compile(r'[=＝:：]\s*$|[（(]\s*[)）]\s*$')
# 「?：」「？：」「?」这类纯占位：去掉标点/空白后不剩任何实质文字。
# 正常问句（如「是否发动？请选择」）含实质文字，不受影响。
PLACEHOLDER_ONLY_RE = re.compile(r'^[\s?？:：;；=＝()（）\[\]【】,，、。.\-—_/\\|]+$')


def clean_actual(text):
    s = (text or '').strip()
    s = TAIL_SHOT_GENERATED_RE.sub('', s)
    s = TAIL_SHOT_RE.sub('', s)
    return s.strip()


def is_empty_tail(text):
    """expect 结尾是空值：'提示='、'文案：'、'()' 等。"""
    return bool(EMPTY_TAIL_RE.search((text or '').strip()))


def parse_log(path):
    """返回 (cases, shot_line, shot_expects)。shot_expects: 文件名 → 该图自己的 actual。"""
    cases = {}
    shot_line = None
    shot_expects = {}
    conflicts = []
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
                    'log': os.path.basename(path),
                }
                continue
            m = SHOT_EXPECT_RE.match(line)
            if m:
                name, text = m.group(1), m.group(2).strip()
                if name in shot_expects and shot_expects[name] != text:
                    conflicts.append((name, shot_expects[name], text))
                shot_expects[name] = text
                continue
            m = SHOTS_RE.match(line)
            if m:
                shot_line = [x.strip() for x in m.group(1).split(',') if x.strip()]
    return cases, shot_line, shot_expects, conflicts


def build_entries(cases, produced, shot_expects, known_names, external=False):
    """produced: 日志里实际产出的截图名列表（按出现顺序）。"""
    known = {name: (cid, scene) for name, cid, scene in known_names}

    entries = []
    missing = []
    errors = []
    by_case = {}
    for name in produced:
        if name in known:
            by_case.setdefault(known[name][0], []).append(name)

    for name in produced:
        if name not in known:
            if name.startswith('qa_fail_'):
                continue
            missing.append(name)
            continue
        cid, scene = known[name]
        per_image = shot_expects.get(name, '').strip()
        case = cases.get(cid)
        if per_image:
            expect = clean_actual(per_image)
            status = 'PASS' if (case and case['status'] == 'PASS') else (case['status'] if case else 'PASS')
            source = 'SHOT_EXPECT'
        elif external:
            # 外部截图必须自带 [SHOT_EXPECT]，不回落到 qa_e2e 的用例 actual
            errors.append({'path': 'out/' + name, 'case': cid, 'why': '外部截图缺少 [SHOT_EXPECT]（武将名必须从 DOM 读）'})
            expect = ''
            status = 'MISSING'
            source = 'MISSING'
        elif case is None:
            errors.append({'path': 'out/' + name, 'case': cid, 'why': '日志里找不到用例 ' + cid + ' 的 PASS 行'})
            expect = ''
            status = 'MISSING'
            source = 'MISSING'
        elif len(by_case.get(cid, [])) > 1:
            errors.append({
                'path': 'out/' + name, 'case': cid,
                'why': '同一用例产出 %d 张图但该图没有自己的 [SHOT_EXPECT]（禁止复用用例汇总 actual）' % len(by_case[cid]),
            })
            expect = ''
            status = case['status']
            source = 'MISSING'
        elif case['status'] != 'PASS':
            errors.append({'path': 'out/' + name, 'case': cid, 'why': '用例 ' + cid + ' 状态为 ' + case['status'] + '，不能作为证据'})
            expect = '（用例 ' + cid + ' ' + case['status'] + '：' + case['actual'] + '）'
            status = case['status']
            source = 'CASE_ACTUAL'
        else:
            expect = clean_actual(case['actual'])
            status = 'PASS'
            source = 'CASE_ACTUAL'

        if source != 'MISSING':
            if not expect:
                errors.append({'path': 'out/' + name, 'case': cid, 'why': 'expect 为空'})
            elif PLACEHOLDER_ONLY_RE.match(expect):
                errors.append({'path': 'out/' + name, 'case': cid, 'why': 'expect 只有占位符（?/？/标点），需要写实际画面内容：' + expect[:40]})
            elif is_empty_tail(expect):
                errors.append({'path': 'out/' + name, 'case': cid, 'why': 'expect 结尾是空值：' + expect[-40:]})

        entry = {
            'path': 'out/' + name,
            'case': cid,
            'status': status,
            'expect': expect,
            'scene': scene,
            'viewport': VIEWPORT_OF.get(name, '1600×900'),
            'expect_source': source,
        }
        if external:
            entry['source'] = 'external'
        entries.append(entry)

    # 同一句 expect 不能分给 ≥2 张不同截图：每张图只描述它自己那一刻的画面。
    by_expect = {}
    for e in entries:
        key = ' '.join((e['expect'] or '').split())
        if not key:
            continue
        by_expect.setdefault(key, []).append(e)
    for key, group in by_expect.items():
        if len(group) < 2:
            continue
        names = [os.path.basename(e['path']) for e in group]
        for e in group:
            others = ', '.join(n for n in names if n != os.path.basename(e['path']))
            errors.append({
                'path': e['path'], 'case': e['case'],
                'why': '同一 expect 分配给 %d 张截图（另见 %s），每张图必须各写各的' % (len(group), others),
            })
    return entries, missing, errors


def newest_log():
    files = sorted(glob.glob(os.path.join(OUT_DIR, 'qa_e2e_*.log')))
    return files[-1] if files else os.path.join(OUT_DIR, 'qa_e2e_run2.log')


def cmd_review(args):
    with open(args.review, 'r', encoding='utf-8') as f:
        review = json.load(f)
    cases, shot_line, shot_expects, _ = parse_log(args.log)
    extra_cases, extra_shots, extra_expects, _ = parse_external_logs(args.extra_log or [])
    cases.update(extra_cases)
    shot_expects.update(extra_expects)
    known = SCREENSHOTS + [(n, 'T62', s) for n, s in COUNTDOWN_SCREENS] + \
        [(n, 'APK', s) for n, s in sorted(EXTERNAL_SCREENSHOTS.items())]
    produced = shot_line or [s['path'].split('/')[-1] for s in review.get('screenshots', [])]
    produced = list(dict.fromkeys(list(produced) + list(extra_shots)))
    entries, missing, errors = build_entries(cases, produced, shot_expects, known, external=False)
    by_path = {e['path']: e for e in entries}
    shots = review.get('screenshots', [])
    changed = []
    unmatched = []
    for s in shots:
        p = s.get('path', '')
        name = p.split('/')[-1]
        e = by_path.get(p)
        if not e and name in EXTERNAL_SCREENSHOTS:
            text = shot_expects.get(name, '').strip()
            if text:
                e = {'path': p, 'expect': clean_actual(text), 'case': 'APK', 'scene': EXTERNAL_SCREENSHOTS[name]}
        if not e:
            unmatched.append(p)
            continue
        old = s.get('expect', '')
        if old != e['expect']:
            changed.append({'path': p, 'old': old, 'new': e['expect']})
            s['expect'] = e['expect']
    print('review.json 截图 %d 张，匹配 %d 张，更新 expect %d 条，未匹配 %d 张'
          % (len(shots), len(shots) - len(unmatched), len(changed), len(unmatched)))
    for c in changed:
        print('  [更新] ' + c['path'])
        print('         旧: ' + (c['old'] or '（空）'))
        print('         新: ' + c['new'])
    if unmatched:
        print('  [未匹配]（非 qa_e2e / 未登记的外部图，不写 expect）：')
        for u in unmatched:
            print('    ' + u)
    if errors:
        print('生成失败 %d 条（review 模式不写这些截图，也不写回 review.json）：' % len(errors), file=sys.stderr)
        for e in errors[:20]:
            print('  ' + e['path'] + ' → ' + e['why'], file=sys.stderr)
        return 4
    if args.apply:
        with open(args.review, 'w', encoding='utf-8') as f:
            json.dump(review, f, ensure_ascii=False, indent=2)
            f.write('\n')
        print('已写回 ' + args.review)
    else:
        print('（未写文件；加 --apply 才会写回 review.json）')
    return 0


def parse_external_logs(paths):
    cases, shots, expects = {}, [], {}
    for p in paths:
        c, line, ex, _ = parse_log(p)
        cases.update(c)
        expects.update(ex)
        if line:
            shots.extend(line)
        else:
            shots.extend([n for n in ex])
    return cases, shots, expects, []


def main(argv=None):
    ap = argparse.ArgumentParser(description='按每张图自己的子场景 actual 生成 review.json 的 screenshots[].expect')
    ap.add_argument('log', nargs='?', default=None, help='qa_e2e 日志（默认取 out/qa_e2e_*.log 最新一份）')
    ap.add_argument('--out', default=DEFAULT_OUT, help='输出 JSON（默认 out/qa_e2e_expect.json）')
    ap.add_argument('--review', default=None, help='review.json 路径：匹配并预览/写回 screenshots[].expect')
    ap.add_argument('--apply', action='store_true', help='配合 --review，真正写回 review.json')
    ap.add_argument('--extra-log', action='append', default=[], help='额外取证日志（可重复；APK 截图必须自带 [SHOT_EXPECT]）')
    args = ap.parse_args(argv)

    args.log = args.log or newest_log()
    if not os.path.exists(args.log):
        print('日志不存在：' + args.log, file=sys.stderr)
        return 2

    cases, shot_line, shot_expects, conflicts = parse_log(args.log)
    if not cases:
        print('日志里没有解析到任何 [PASS]/[FAIL]/[SKIP] 行：' + args.log, file=sys.stderr)
        return 3
    if conflicts:
        print('同一截图出现互相矛盾的 [SHOT_EXPECT]（%d 条）：' % len(conflicts), file=sys.stderr)
        for c in conflicts[:10]:
            print('  %s: %r vs %r' % c, file=sys.stderr)
        return 4

    extra_cases, extra_shots, extra_expects, _ = parse_external_logs(args.extra_log or [])
    cases.update(extra_cases)
    shot_expects.update(extra_expects)

    if args.review:
        return cmd_review(args)

    known = SCREENSHOTS + [(n, 'T62', s) for n, s in COUNTDOWN_SCREENS] + \
        [(n, 'APK', s) for n, s in sorted(EXTERNAL_SCREENSHOTS.items())]
    produced = shot_line or [n for n, _, _ in known]
    produced = list(dict.fromkeys(list(produced) + list(extra_shots)))
    entries, missing, errors = build_entries(cases, produced, shot_expects, known, external=False)

    payload = {
        'source_log': os.path.relpath(args.log, ROOT),
        'extra_logs': [os.path.relpath(x, ROOT) for x in (args.extra_log or [])],
        'generated_at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
        'case_count': len(cases),
        'screenshot_count': len(entries),
        'screenshots': entries,
        'unknown_screenshots': missing,
        'errors': errors,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write('\n')

    print('日志：%s（解析用例 %d 个，截图 %d 张，其中逐图 [SHOT_EXPECT] %d 条）'
          % (args.log, len(cases), len(entries), len(shot_expects)))
    print('输出：%s' % args.out)
    per_image = sum(1 for e in entries if e['expect_source'] == 'SHOT_EXPECT')
    print('expect 来源：逐图 [SHOT_EXPECT] %d 张 / 单图用例 actual %d 张' % (per_image, len(entries) - per_image))
    for e in entries:
        line = '  %-46s %-5s %-5s %s' % (e['path'].split('/')[-1], e['case'], e['status'], e['expect'])
        print(line if len(line) <= 240 else line[:237] + '...')
    if missing:
        print('未登记映射的截图（不生成 expect）：' + ', '.join(missing), file=sys.stderr)
    if errors:
        print('生成失败 %d 条：' % len(errors), file=sys.stderr)
        for e in errors[:20]:
            print('  ' + e['path'] + ' → ' + e['why'], file=sys.stderr)

    if missing:
        print('FAIL：unknown_screenshots=%d（要求 0）' % len(missing), file=sys.stderr)
        return 5
    if errors:
        print('FAIL：%d 张截图没有可用的 expect（空值/多图未各写各的/用例未 PASS）' % len(errors), file=sys.stderr)
        return 4
    print('OK：unknown_screenshots=0，errors=0')
    return 0


if __name__ == '__main__':
    sys.exit(main())
