#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核12 E1：只用截图那一刻的 DOM sidecar 生成 review.json 的 screenshots[].expect。

背景（复核11 的返工）：上一版从 qa_e2e 日志的 PASS actual 拼 expect，actual 里混了毫秒、
rgb、类名、坐标、音频文件名、候选数、读档对比等画面看不到的数据，导致 expect 与画面不符。
复核12 E1 起：

  qa_e2e.js 的 shot() 在截图那一刻从 DOM 读可见状态，写同名 sidecar：
      out/qa_xxx.png  ->  out/qa_xxx.json      （schema=qa_shot_sidecar/1）
  本脚本只读 sidecar 拼 expect，不再用日志 actual 生成 expect；
  内部数据（毫秒、rgb、类名、坐标、音频文件名、候选数、读档前后对比…）写到输出的
  tests[].note，方便 review.json 的 tests 引用。

用法：
  python3 tools/gen_expect.py
      # 默认读最新 out/qa_e2e_*.log 的 SCREENSHOTS 行，逐张读 out/qa_*.json，写 out/qa_e2e_expect.json
  python3 tools/gen_expect.py out/qa_e2e_20261204T120000.log --out out/qa_e2e_expect.json
  python3 tools/gen_expect.py --review docs/1.1.0-复核12报告.review.json
      # 只预览：把 review.json 里能匹配到的截图 expect 覆盖为本次生成值并打印差异
  python3 tools/gen_expect.py --review docs/1.1.0-复核12报告.review.json --apply
  python3 tools/gen_expect.py --extra-log out/apk_capture.log
  python3 tools/gen_expect.py --self-test
      # 对照组自检：含 rgb( / ms / #hex / is- / → / px 的 expect 必须被拦下，
      # 正常画面句必须通过。全部符合预期才 exit 0。

规则（违反即非 0 退出）：
  1. 每张 qa_*.png 必须有同名 sidecar json；缺 sidecar → 非 0（不再回落到日志 actual）。
  2. expect 由 sidecar 字段拼出，只描述画面能看到的内容：顶栏、操作条、弹窗、浮层、
     对手座位数与武将名、身份珠、手牌、视口。
  3. expect 里出现 `ms`、`rgb(`、`#` + 6 位十六进制、`is-`、`→`、`px` 一律报错退出（退出码 4）。
  4. expect 不能为空、不能只剩占位符、结尾不能是「提示=」「文案：」这类空值。
  5. 同一句 expect 不能分配给 ≥2 张不同截图。
  6. 未登记映射的 qa_*.png → unknown_screenshots，退出码 5（要求 0）。

只读日志、sidecar 与 review.json；除 --out 写生成 JSON、--apply 写 review.json 外不修改文件。
"""

import argparse
import collections
import datetime
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'out')
DEFAULT_OUT = os.path.join(OUT_DIR, 'qa_e2e_expect.json')

# 截图文件名 → (用例 id, 该图自己的子场景说明；仅用于缺 sidecar/缺用例时的报错提示)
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

# 动态文件名：T62 每视口 × 每类请求各一张（每张都必须有自己的 sidecar）
COUNTDOWN_SCREENS = [
    ('qa_countdown_single_792x323_play.png', '792×323，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_response.png', '792×323，响应读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_pick.png', '792×323，选牌读秒（手牌区角标）'),
    ('qa_countdown_single_792x323_modal.png', '792×323，选目标弹窗读秒（浮条取消按钮）'),
    ('qa_countdown_single_1280x800_play.png', '1280×800，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_response.png', '1280×800，响应读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_pick.png', '1280×800，选牌读秒（手牌区角标）'),
]

# APK / 外部取证截图：仍用该工具自己的 [SHOT_EXPECT]（不属于 qa_e2e 的 sidecar 范围）。
EXTERNAL_SCREENSHOTS = {
    'r9_apk_aim_straight.png': 'APK 瞄准线取证（武将名来自 DOM）',
    'r9_apk_aim_straight_rects.png': 'APK 瞄准线叠框图',
    'r9_apk_equip_strip_792.png': 'APK 外挂栏取证（武将名来自 DOM）',
    'r9_apk_equip_strip_792_rects.png': 'APK 外挂栏叠框图',
}

LINE_RE = re.compile(r'^\[(PASS|FAIL|SKIP)\]\s+(\S+)\s+(.*?)\s+\(([\d.]+)(ms|s)\)\s+—\s+(.*)$')
SHOTS_RE = re.compile(r'^SCREENSHOTS:\s*(.*)$')
SHOT_EXPECT_RE = re.compile(r'^\[SHOT_EXPECT\]\s+(\S+\.png)\s+::\s+(.+)$')
SIDECAR_RE = re.compile(r'^\[SHOT_SIDECAR\]\s+(\S+\.png)\s')

# 日志 actual 常以“；截图 qa_xxx.png”自指；tests.note 里去掉，避免重复。
TAIL_SHOT_RE = re.compile(r'[；;]\s*截图[^；]*$')
TAIL_SHOT_GENERATED_RE = re.compile(r'[；;]\s*截图已生成\s*$')
# 「提示=」「文案：」这类空片段（结尾冒号/等号后没有内容）
EMPTY_TAIL_RE = re.compile(r'[=＝:：]\s*$|[（(]\s*[)）]\s*$')
# 「?：」「？：」「?」这类纯占位：去掉标点/空白后不剩任何实质文字。
PLACEHOLDER_ONLY_RE = re.compile(r'^[\s?？:：;；=＝()（）\[\]【】,，、。.\-—_/\\|]+$')

# E1：expect 里出现这些就是“把内部数据写进了画面描述”，必须报错。
BANNED_PATTERNS = [
    ('ms', re.compile(r'(?i)(?<![a-z])ms(?![a-z])')),
    ('rgb(', re.compile(r'rgb\(', re.I)),
    ('#hex', re.compile(r'#[0-9a-fA-F]{6}\b')),
    ('is-', re.compile(r'is-')),
    ('→', re.compile('→')),
    ('px', re.compile(r'(?i)(?<![a-z])px(?![a-z])')),
]


def norm(text):
    return re.sub(r'\s+', ' ', str(text or '')).strip()


def clip(text, limit):
    s = norm(text)
    if len(s) <= limit:
        return s
    return s[:limit - 1] + '…'


def quote(text):
    return '「' + norm(text) + '」'


def clean_actual(text):
    s = (text or '').strip()
    s = TAIL_SHOT_GENERATED_RE.sub('', s)
    s = TAIL_SHOT_RE.sub('', s)
    return s.strip()


def is_empty_tail(text):
    return bool(EMPTY_TAIL_RE.search((text or '').strip()))


def banned_tokens(text):
    hits = []
    for label, rx in BANNED_PATTERNS:
        m = rx.search(text or '')
        if m:
            hits.append(label + '（' + m.group(0) + '）')
    return hits


def sidecar_file(name):
    return os.path.join(OUT_DIR, os.path.splitext(name)[0] + '.json')


def load_sidecar(name):
    p = sidecar_file(name)
    if not os.path.exists(p):
        raise FileNotFoundError(p)
    with open(p, 'r', encoding='utf-8') as f:
        return json.load(f)


def parse_log(path):
    """返回 (cases, shot_line, shot_expects)。cases 只用于 PASS/FAIL 状态与 tests.note。"""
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


# ---------------------------------------------------------------------------
# sidecar → expect（只用画面可见字段；任何数值都来自 sidecar）
# ---------------------------------------------------------------------------

def compose_expect(side):
    vp = side.get('viewport') or {}
    w = vp.get('width') or 0
    h = vp.get('height') or 0
    screen = side.get('screen') or 'unknown'
    seats = side.get('seats') or {}
    seat_list = seats.get('list') or []
    n_seats = len(seat_list)

    if screen == 'menu':
        scene = '主菜单'
    elif screen == 'select':
        scene = '选将页'
    elif screen == 'result':
        scene = '结算页'
    elif screen == 'game':
        scene = '单挑牌桌' if n_seats <= 1 else '牌桌'
    else:
        scene = '界面'

    parts = []
    if w and h:
        parts.append('%d×%d %s' % (w, h, scene))
    else:
        parts.append(scene)

    if screen == 'menu':
        menu = side.get('menu') or {}
        if menu.get('mode'):
            parts.append('模式' + quote(menu['mode']))
        if menu.get('packs'):
            parts.append('武将包' + quote('、'.join(menu['packs'])))
        if menu.get('deck'):
            parts.append('牌堆' + quote(menu['deck']))
        if menu.get('note'):
            parts.append('提示' + quote(clip(menu['note'], 160)))
        if menu.get('start'):
            parts.append('开始按钮' + quote(clip(menu['start'], 120)))
        if menu.get('continue_visible') and menu.get('continue_meta'):
            parts.append('继续游戏' + quote(clip(menu['continue_meta'], 120)))
        if menu.get('saves'):
            parts.append('读取存档' + quote(clip(menu['saves'], 80)))
        if menu.get('logo'):
            parts.append('副标题' + quote(clip(menu['logo'], 80)))

    elif screen == 'select':
        sel = side.get('select') or {}
        if sel.get('title'):
            parts.append('标题' + quote(sel['title']))
        if sel.get('role'):
            parts.append('身份' + quote(sel['role']))
        if sel.get('hint'):
            parts.append('提示' + quote(clip(sel['hint'], 140)))
        if sel.get('reason'):
            parts.append('原因' + quote(clip(sel['reason'], 120)))
        if sel.get('picked'):
            parts.append('已选' + quote(clip(sel['picked'], 100)))
        cands = sel.get('candidates') or []
        if cands:
            parts.append('候选卡' + quote('、'.join(cands[:8])))
        else:
            parts.append('候选区为空')
        if sel.get('more'):
            parts.append('滚动提示' + quote(clip(sel['more'], 60)))
        if sel.get('confirm_disabled'):
            parts.append('确定出战不可点')

    elif screen == 'result':
        res = side.get('result') or {}
        if res.get('title'):
            parts.append('标题' + quote(res['title']))
        if res.get('sub'):
            parts.append('文案' + quote(clip(res['sub'], 200)))
        if res.get('players'):
            parts.append('名单' + quote(clip(res['players'], 200)))

    elif screen == 'game':
        tb = side.get('topbar') or {}
        if tb.get('prompt'):
            parts.append('顶栏' + quote(clip(tb['prompt'], 120)))
        elif tb.get('phase'):
            parts.append('顶栏' + quote(tb['phase']))
        if tb.get('deck') not in (None, ''):
            parts.append('牌堆 ' + norm(tb['deck']))
        if tb.get('turn') not in (None, ''):
            parts.append('回合 ' + norm(tb['turn']))
        if tb.get('countdown'):
            parts.append('顶栏读秒' + quote(tb['countdown']))

        ab = side.get('action_bar') or {}
        if ab:
            s = '操作条'
            if ab.get('title'):
                s += quote(clip(ab['title'], 100))
            if ab.get('sub'):
                s += '（' + clip(ab['sub'], 100) + '）'
            if ab.get('buttons'):
                s += ('，按钮' if (ab.get('title') or ab.get('sub')) else '按钮') + quote('、'.join(ab['buttons'][:6]))
            parts.append(s)

        pb = side.get('pick_bar') or {}
        if pb:
            s = '选择条'
            if pb.get('text'):
                s += quote(clip(pb['text'], 80))
            if pb.get('count'):
                s += ' ' + norm(pb['count'])
            if pb.get('buttons'):
                s += '，按钮' + quote('、'.join(pb['buttons'][:6]))
            parts.append(s)

        for panel in side.get('panels') or []:
            parts.append(panel.get('title', '面板') + quote(clip(panel.get('text'), 320)))

        md = side.get('modal') or {}
        if md:
            s = '弹窗'
            if md.get('title'):
                s += quote(md['title'])
            if md.get('reason'):
                s += '，说明' + quote(clip(md['reason'], 100))
            if md.get('count'):
                s += '，' + norm(md['count'])
            if md.get('body'):
                s += '，正文' + quote(clip(md['body'], 120))
            if md.get('hint'):
                s += '，' + clip(md['hint'], 80)
            if md.get('buttons'):
                s += '，按钮' + quote('、'.join(md['buttons'][:6]))
            parts.append(s)

        for ov in side.get('overlays') or []:
            kind = ov.get('kind')
            if kind == 'tooltip':
                parts.append('浮层' + quote(clip(ov.get('text'), 160)))
            elif kind == 'toast':
                parts.append('提示' + quote(clip(ov.get('text'), 120)))
            elif kind == 'float':
                parts.append('浮字' + quote(clip(ov.get('text'), 80)))
            elif kind == 'skill_line':
                parts.append('技能提示' + quote(clip(ov.get('text'), 160)))
            elif kind == 'phase_banner':
                s = '阶段横幅' + quote(ov.get('title') or '')
                if ov.get('text'):
                    s += '（' + clip(ov['text'], 60) + '）'
                parts.append(s)
            elif kind == 'wugu':
                s = '五谷托盘'
                if ov.get('head'):
                    s += '标题' + quote(ov['head'])
                if ov.get('count'):
                    s += ' ' + norm(ov['count'])
                if ov.get('picker'):
                    s += '，选牌者' + quote(ov['picker'])
                if ov.get('cards'):
                    s += '，亮出' + quote('、'.join(ov['cards']))
                if ov.get('last'):
                    s += '，' + clip(ov['last'], 100)
                parts.append(s)
            elif kind == 'reveal':
                s = '无懈展示'
                if ov.get('card'):
                    s += '牌面' + quote(ov['card'])
                if ov.get('title'):
                    s += '标题' + quote(ov['title'])
                if ov.get('sub'):
                    s += '说明' + quote(clip(ov['sub'], 80))
                parts.append(s)
            elif kind == 'judge':
                s = '判定浮层'
                if ov.get('reason'):
                    s += quote(ov['reason'])
                if ov.get('who'):
                    s += '（' + ov['who'] + '）'
                if ov.get('card'):
                    s += '，牌' + quote(ov['card'])
                if ov.get('result'):
                    s += '，' + clip(ov['result'], 60)
                parts.append(s)
            elif kind == 'hand_reveal':
                parts.append('亮牌' + quote(clip(ov.get('text'), 160)))
            elif kind == 'rescue':
                parts.append('濒死提示' + quote(clip(ov.get('text'), 100)))
            elif kind == 'played':
                parts.append('中央出牌区' + quote(clip(ov.get('text'), 120)))

        if side.get('hand_timer'):
            parts.append('手牌区读秒' + quote(side['hand_timer']))
        if side.get('orbit_timer'):
            parts.append('中央读秒' + quote(side['orbit_timer']))

        if seat_list:
            names = []
            for s in seat_list:
                gens = [g for g in (s.get('generals') or []) if g]
                if gens:
                    names.append('/'.join(gens))
            s = '对手座位 %d 个' % n_seats
            if names:
                s += '：' + '、'.join(names)
            parts.append(s)
            role_counts = collections.Counter()
            for s in seat_list:
                r = norm(s.get('role'))
                if r:
                    role_counts[r] += 1
            if role_counts:
                parts.append('身份珠：' + '、'.join('%s ×%d' % (k, v) for k, v in role_counts.items()))
            flip = []
            for s in seat_list:
                if s.get('flipped'):
                    gens = [g for g in (s.get('generals') or []) if g]
                    flip.append('/'.join(gens) or '未知')
            if flip:
                parts.append('翻面座位' + quote('、'.join(flip)))
            for s in seat_list:
                eq = [e for e in (s.get('equips') or []) if e]
                if eq:
                    gens = [g for g in (s.get('generals') or []) if g]
                    parts.append(('/'.join(gens) or '座位') + '外挂装备' + quote('、'.join(eq)))

        me = side.get('me') or {}
        if me:
            s = '你'
            gens = [g for g in (me.get('generals') or []) if g]
            if gens:
                s += '：' + '/'.join(gens)
            meta = []
            if me.get('role') and norm(me['role']) not in ('?', '？'):
                meta.append('身份' + quote(me['role']))
            if me.get('kingdom'):
                meta.append(norm(me['kingdom']) + ' 势力')
            if meta:
                s += '（' + '，'.join(meta) + '）'
            if me.get('hand') is not None:
                s += '，手牌 %d 张' % me['hand']
            names = [n for n in (me.get('hand_names') or []) if n]
            if names:
                s += '：' + '、'.join(names[:8])
            sel = [n for n in (me.get('selected') or []) if n]
            if sel:
                s += '，已选' + '、'.join(sel[:6])
            eq = [e for e in (me.get('equips') or []) if e]
            if eq:
                s += '，装备' + '、'.join(eq)
            parts.append(s)

        if side.get('aim') and side['aim'].get('total'):
            parts.append('目标指示线 %d 条' % side['aim']['total'])
        if side.get('chain_paths'):
            parts.append('铁索连线 %d 条' % side['chain_paths'])
        if side.get('flow_cards'):
            parts.append('飞行中的牌 %d 张' % side['flow_cards'])

    # 其他屏幕的公共部分（例如菜单上打开了设置/弹窗）
    if screen not in ('game',):
        for panel in side.get('panels') or []:
            parts.append(panel.get('title', '面板') + quote(clip(panel.get('text'), 320)))
        for ov in side.get('overlays') or []:
            if ov.get('kind') == 'tooltip':
                parts.append('浮层' + quote(clip(ov.get('text'), 160)))

    text = '；'.join([p for p in parts if p])
    return norm(text)


def build_entries(cases, produced, known, external_expects=None):
    """produced: 实际产出的截图名列表（按出现顺序）。qa_* 必须有 sidecar。"""
    external_expects = external_expects or {}
    known_map = {name: (cid, scene) for name, cid, scene in known}

    entries = []
    missing = []
    errors = []
    sidecars = {}

    for name in produced:
        cid, scene = known_map.get(name, (None, None))
        if cid is None:
            if name.startswith('qa_fail_'):
                continue
            missing.append(name)
            continue

        case = cases.get(cid)
        status = case['status'] if case else 'UNKNOWN'

        if name.startswith('qa_'):
            try:
                side = load_sidecar(name)
            except FileNotFoundError:
                errors.append({'path': 'out/' + name, 'case': cid,
                               'why': '缺少同名 sidecar（out/%s.json）；E1 起 expect 必须来自 sidecar' % os.path.splitext(name)[0]})
                continue
            except Exception as e:  # noqa: BLE001 - 采集异常要让整批失败
                errors.append({'path': 'out/' + name, 'case': cid, 'why': 'sidecar 解析失败：' + str(e)})
                continue
            sidecars[name] = side
            expect = compose_expect(side)
            source = 'SIDECAR'
        else:
            expect = clean_actual(external_expects.get(name, ''))
            source = 'SHOT_EXPECT'
            if not expect:
                errors.append({'path': 'out/' + name, 'case': cid,
                               'why': '外部截图缺少 [SHOT_EXPECT]（武将名必须从 DOM 读）'})
                continue

        vp = (sidecars.get(name) or {}).get('viewport') or {}
        viewport = ('%d×%d' % (vp['width'], vp['height'])) if vp.get('width') and vp.get('height') else ''

        if not expect:
            errors.append({'path': 'out/' + name, 'case': cid, 'why': 'sidecar 拼出的 expect 为空'})
            continue
        if PLACEHOLDER_ONLY_RE.match(expect):
            errors.append({'path': 'out/' + name, 'case': cid, 'why': 'expect 只有占位符（?/？/标点）'})
            continue
        if is_empty_tail(expect):
            errors.append({'path': 'out/' + name, 'case': cid, 'why': 'expect 结尾是空值：' + expect[-40:]})
            continue
        hit = banned_tokens(expect)
        if hit:
            errors.append({'path': 'out/' + name, 'case': cid,
                           'why': 'expect 含内部数据/非画面字段：' + '、'.join(hit) + ' → ' + expect[:160]})
            continue
        if case and case['status'] != 'PASS':
            errors.append({'path': 'out/' + name, 'case': cid,
                           'why': '用例 %s 状态为 %s，不能作为证据' % (cid, case['status'])})
            continue

        entry = {
            'path': 'out/' + name,
            'case': cid,
            'status': 'PASS',
            'expect': expect,
            'scene': scene,
            'viewport': viewport,
            'expect_source': source,
            'sidecar': 'out/' + os.path.splitext(name)[0] + '.json',
        }
        entries.append(entry)

    # 同一句 expect 不能分给 ≥2 张不同截图。
    by_expect = {}
    for e in entries:
        key = ' '.join((e.get('expect') or '').split())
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
    return entries, missing, errors, sidecars


def build_tests(cases, entries, sidecars):
    """内部数据（ms/rgb/类名/坐标/音频文件名/候选数/读档对比）只进 tests[].note。"""
    by_case = collections.OrderedDict()
    for e in entries:
        by_case.setdefault(e['case'], []).append(e)
    tests = []
    for cid, items in by_case.items():
        case = cases.get(cid)
        if not case:
            continue
        actual = clean_actual(case['actual'])
        files = [os.path.basename(e['sidecar']) for e in items if e.get('sidecar')]
        vps = [e.get('viewport') for e in items if e.get('viewport')]
        note = '内部数据（只写 note，不进 expect）：' + actual
        if files:
            note += '；sidecar：' + '、'.join(files)
        if vps:
            note += '；chrome 视口：' + '、'.join(vps)
        tests.append({
            'name': cid,
            'title': case['title'],
            'status': case['status'],
            'ms': case['ms'],
            'log': case['log'],
            'note': note,
        })
    return tests


def newest_log():
    files = sorted(glob.glob(os.path.join(OUT_DIR, 'qa_e2e_*.log')))
    return files[-1] if files else os.path.join(OUT_DIR, 'qa_e2e_run2.log')


def cmd_review(args):
    with open(args.review, 'r', encoding='utf-8') as f:
        review = json.load(f)
    cases, shot_line, shot_expects, _ = parse_log(args.log)
    extra_cases, extra_shots, extra_expects, _ = parse_external_logs(args.extra_log or [])
    cases.update(extra_cases)
    external = dict(shot_expects)
    external.update(extra_expects)
    known = SCREENSHOTS + [(n, 'T62', s) for n, s in COUNTDOWN_SCREENS] + \
        [(n, 'APK', s) for n, s in sorted(EXTERNAL_SCREENSHOTS.items())]
    produced = shot_line or [s['path'].split('/')[-1] for s in review.get('screenshots', [])]
    produced = list(dict.fromkeys(list(produced) + list(extra_shots)))
    entries, missing, errors, _sidecars = build_entries(cases, produced, known, external)
    by_path = {e['path']: e for e in entries}
    shots = review.get('screenshots', [])
    changed = []
    unmatched = []
    for s in shots:
        p = s.get('path', '')
        name = p.split('/')[-1]
        e = by_path.get(p)
        if not e and name in EXTERNAL_SCREENSHOTS:
            text = clean_actual(external.get(name, ''))
            if text:
                e = {'path': p, 'expect': text, 'case': 'APK'}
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


def cmd_self_test():
    """E1 对照组：内部数据句式必须被拦下，正常画面句必须通过。"""
    controls = [
        ('rgb(', '距离 5，stroke=rgb(228, 120, 22)'),
        ('ms', '浮字 2600ms 后消失'),
        ('#hex', '身份珠底色 #b8342a'),
        ('is-', '4s 时 is-warn=true'),
        ('→', '标记循环 忠→反→内→?'),
        ('px', '手牌 103px×143px'),
    ]
    out = []
    ok = True
    for label, text in controls:
        hit = banned_tokens(text)
        passed = bool(hit)
        ok = ok and passed
        out.append((label, text, hit, passed))
    positive = '8p 牌桌：顶栏「黄盖 的出牌阶段 · 思考中…」；对手座位 7 个：1 号黄盖；你：关羽，手牌 4 张'
    pos_hit = banned_tokens(positive)
    pos_ok = not pos_hit
    ok = ok and pos_ok
    print('E1 对照组（含内部数据的 expect 必须被拦下）：')
    for label, text, hit, passed in out:
        print('  [%s] %-6s %s  ← %s' % ('OK' if passed else 'FAIL', label, text, '、'.join(hit) or '未命中'))
    print('  [%s] 正常画面句：%s' % ('OK' if pos_ok else 'FAIL', positive))
    print('SELF_TEST ' + ('PASS' if ok else 'FAIL'))
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description='只用截图 sidecar 生成 review.json 的 screenshots[].expect')
    ap.add_argument('log', nargs='?', default=None, help='qa_e2e 日志（默认取 out/qa_e2e_*.log 最新一份）')
    ap.add_argument('--out', default=DEFAULT_OUT, help='输出 JSON（默认 out/qa_e2e_expect.json）')
    ap.add_argument('--review', default=None, help='review.json 路径：匹配并预览/写回 screenshots[].expect')
    ap.add_argument('--apply', action='store_true', help='配合 --review，真正写回 review.json')
    ap.add_argument('--extra-log', action='append', default=[], help='额外取证日志（可重复；APK 截图必须自带 [SHOT_EXPECT]）')
    ap.add_argument('--self-test', action='store_true', help='E1 对照组自检：内部数据句式必须被拦下')
    args = ap.parse_args(argv)

    if args.self_test:
        return cmd_self_test()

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
    external = dict(shot_expects)
    external.update(extra_expects)

    if args.review:
        return cmd_review(args)

    known = SCREENSHOTS + [(n, 'T62', s) for n, s in COUNTDOWN_SCREENS] + \
        [(n, 'APK', s) for n, s in sorted(EXTERNAL_SCREENSHOTS.items())]
    produced = shot_line or [n for n, _, _ in known]
    produced = list(dict.fromkeys(list(produced) + list(extra_shots)))
    entries, missing, errors, sidecars = build_entries(cases, produced, known, external)

    payload = {
        'source_log': os.path.relpath(args.log, ROOT),
        'extra_logs': [os.path.relpath(x, ROOT) for x in (args.extra_log or [])],
        'generated_at': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
        'expect_source': 'qa_shot_sidecar/1',
        'case_count': len(cases),
        'screenshot_count': len(entries),
        'sidecar_count': len(sidecars),
        'screenshots': entries,
        'tests': build_tests(cases, entries, sidecars),
        'unknown_screenshots': missing,
        'errors': errors,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write('\n')

    print('日志：%s（解析用例 %d 个，截图 %d 张，sidecar %d 份）'
          % (args.log, len(cases), len(entries), len(sidecars)))
    print('输出：%s' % args.out)
    print('expect 来源：qa_shot_sidecar %d 张 / 外部 [SHOT_EXPECT] %d 张'
          % (sum(1 for e in entries if e['expect_source'] == 'SIDECAR'),
             sum(1 for e in entries if e['expect_source'] == 'SHOT_EXPECT')))
    print('tests.note：%d 条（内部数据只写这里）' % len(payload['tests']))
    for e in entries:
        line = '  %-46s %-5s %-8s %s' % (e['path'].split('/')[-1], e['case'], e['viewport'], e['expect'])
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
        print('FAIL：%d 张截图没有可用的 sidecar expect（缺 sidecar/含内部数据/空值/重复句）' % len(errors), file=sys.stderr)
        return 4
    print('OK：unknown_screenshots=0，errors=0，expect 全部来自 sidecar')
    return 0


if __name__ == '__main__':
    sys.exit(main())
