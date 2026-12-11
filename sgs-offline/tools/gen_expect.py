#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核13 E5：只用「截图那一刻人眼可见」的 sidecar 生成 review.json 的 screenshots[].expect。

E5 口径（相对复核12 E1 的差异）：
  1) sidecar 只采集人眼可见内容：有 .modal/设置抽屉/详情面板/遮罩时，背景座位/牌堆/手牌/顶栏
     一律不写；文字被裁剪（scrollWidth>clientWidth、text-overflow:ellipsis、纵向溢出）只写可见
     部分；元素中心 elementFromPoint 命不中自己/子元素的不写；tooltip/浮层必须样式可见、宽高>0、
     中心命中才写。
  2) sidecar 与截图同一时刻；shot() 截后复采顶栏文字+回合数，与 sidecar.frame 不一致判 FAIL
     （gen_expect 再校验 stability.ok=true，防止拿错帧）。
  3) expect 按「require / 场景」只写被测元素和可见文字 + 视口/场景：
     不再拼接全桌武将名、牌堆、手牌、身份珠计数；只有场景/require 点名的元素才写。
  4) 禁用词扩展：ms/rgb(/#hex/is-/→/px 保留，并新增 APK/adb/screencap/out/tmp/sidecar/md5/
     schema/json/frame 等内部字段；QA、APK、out/tmp 所有图都过同一套禁用词。

用法：
  python3 tools/gen_expect.py
  python3 tools/gen_expect.py out/qa_e2e_YYYYMMDDTHHMMSS.log --out out/qa_e2e_expect.json
  python3 tools/gen_expect.py --review docs/1.1.0-复核13报告.review.json [--apply]
  python3 tools/gen_expect.py --extra-log out/apk_capture.log
  python3 tools/gen_expect.py --self-test
      # 对照组：①弹窗打开时背景座位名写进 sidecar → 必须报错；
      #        ②display:none 浮层文字写进 sidecar → 必须报错；
      #        ③截图前后回合数变化（stability.ok=false）→ 必须报错；
      #        禁用词样例全部拦下。全部符合预期才 exit 0。

规则（违反即非 0 退出）：
  1. 每张 qa_*.png 必须有同名 sidecar；缺 sidecar → exit 4。
  2. sidecar 必须是 qa_shot_sidecar/2：frame/stability 缺失或 stability.ok!=true → exit 4。
  3. 有弹窗/抽屉/遮罩（background_hidden=true）时 sidecar 不得含背景座位/自己区/顶栏；
     浮层必须 visible=true/hit=true/宽高>0，否则 exit 4。
  4. expect 不能为空/占位/空值结尾；同一 expect 不能分配给 ≥2 张截图。
  5. 未登记映射的 qa_*.png → unknown_screenshots，exit 5。
"""

import argparse
import collections
import copy
import datetime
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'out')
DEFAULT_OUT = os.path.join(OUT_DIR, 'qa_e2e_expect.json')

# 截图文件名 → (用例 id, 该图自己的子场景说明)。顺序与 tools/qa_e2e.js 的 shot() 调用一致。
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
    ('qa_wugu_tray_1280.png', 'T48b', '1280×800 五谷托盘独立帧（选牌前，3 张待选）'),
    ('qa_wuxie_center.png', 'T48c', '无懈中央牌与五谷托盘共存帧（reveal 不盖托盘标题/牌名）'),
    ('qa_rende_flow.png', 'T48d', '仁德飞牌独立帧（刘备至目标，飞牌可见）'),
    ('qa_center_card.png', 'T48e', '中央牌独立帧（无 reveal/五谷/判定）'),
    ('qa_countdown_ring.png', 'T48f', '出牌读秒帧（主操作按钮内 90s）'),
    ('qa_audio_wuxie.png', 'T49', '无懈可击亮牌帧（抵消五谷）'),
    ('qa_role_death_reveal.png', 'T50', '死亡后揭示真实身份'),
    ('qa_equip_tooltip.png', 'T52', '装备 tooltip 不压手牌'),
    ('qa_3v3_result.png', 'T51', '3v3 AI 对局结算'),
    ('qa_equip_wusheng_play.png', 'T57', '装备格发起【武圣】【杀】选目标'),
    ('qa_equip_wusheng_resp.png', 'T58', '响应【杀】时从装备格打出【武圣】'),
    ('qa_equip_qixi_play.png', 'T59', '甘宁从装备格发起【奇袭】'),
    ('qa_choosecards_equip.png', 'T60', 'chooseCards 弹窗打开且装备牌（麒麟弓）选中时'),
    ('qa_tip_zhiheng.png', 'T61', '说明浮层（ⓘ/长按）'),
    ('qa_dual_detail.png', 'T63', '双将详情弹窗打开时（两将技能合并列表）'),
    ('qa_more_menu.png', 'T70', '「更多」菜单打开（不穿透结束出牌）'),
]

COUNTDOWN_SCREENS = [
    ('qa_countdown_single_792x323_play.png', '792×323，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_response.png', '792×323，响应读秒（主操作按钮）'),
    ('qa_countdown_single_792x323_pick.png', '792×323，选牌读秒（手牌区角标）'),
    ('qa_countdown_single_792x323_modal.png', '792×323，选目标弹窗读秒（浮条取消按钮）'),
    ('qa_countdown_single_1280x800_play.png', '1280×800，出牌读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_response.png', '1280×800，响应读秒（主操作按钮）'),
    ('qa_countdown_single_1280x800_pick.png', '1280×800，选牌读秒（手牌区角标）'),
]

EXTERNAL_SCREENSHOTS = {
    'r9_apk_aim_straight.png': 'APK 瞄准线取证（武将名来自 DOM）',
    'r9_apk_aim_straight_rects.png': 'APK 瞄准线叠框图',
    'r9_apk_equip_strip_792.png': 'APK 外挂栏取证（武将名来自 DOM）',
    'r9_apk_equip_strip_792_rects.png': 'APK 外挂栏叠框图',
    # 1.1.2 修复2：APK 实机两图 + B2/B4 放大图。expect 全部来自取证脚本写出的 [SHOT_EXPECT]。
    '112_apk_wugu_wuxie.png': 'APK v30 五谷托盘询问无懈态（实机）',
    '112_apk_table_idle.png': 'APK v30 普通牌桌空闲帧（实机）',
    'r112f2_tiesuo_2x.png': '铁索连环 2 倍放大（web 取证）',
    'r112f2_tooltip_3x.png': '装备说明浮层 3 倍放大（web 取证）',
    'r112f2_apk_tray_4x.png': 'APK 五谷托盘上沿 4 倍放大（实机取证）',
    # 1.1.2 修复2：B1 外部取证截图（evidenceShot）；expect 由 sidecar 经
    # tools/finish_112f2_evidence_expects.py 生成。
    'r112f3_countdown_warn_btn_3x.png': 'C1 倒计时告警帧主操作按钮 3 倍放大',
    'f2_997_more.png': 'B1 外部取证：997 选将页未滚动',
    'f2_997_all.png': 'B1 外部取证：997 选将页滚到底',
    'mode05_before.png': 'B1 外部取证：刷新前菜单',
    'mode05_after.png': 'B1 外部取证：刷新后菜单',
}

LINE_RE = re.compile(r'^\[(PASS|FAIL|SKIP)\]\s+(\S+)\s+(.*?)\s+\(([\d.]+)(ms|s)\)\s+—\s+(.*)$')
SHOTS_RE = re.compile(r'^SCREENSHOTS:\s*(.*)$')
SHOT_EXPECT_RE = re.compile(r'^\[SHOT_EXPECT\]\s+(\S+\.png)\s+::\s+(.+)$')
EVIDENCE_RE = re.compile(r'^\[EVIDENCE_SHOT\]\s+(\S+\.png)\s+md5=([0-9a-f]{32})')

TAIL_SHOT_RE = re.compile(r'[；;]\s*截图[^；]*$')
TAIL_SHOT_GENERATED_RE = re.compile(r'[；;]\s*截图已生成\s*$')
EMPTY_TAIL_RE = re.compile(r'[=＝:：]\s*$|[（(]\s*[)）]\s*$')
PLACEHOLDER_ONLY_RE = re.compile(r'^[\s?？:：;；=＝()（）\[\]【】,，、。.\-—_/\\|]+$')

# E1 保留 + E5 扩展：画面描述里出现这些就是「把内部数据/实现细节写进了 expect」。
BANNED_PATTERNS = [
    ('ms', re.compile(r'(?i)(?<![a-z])ms(?![a-z])')),
    ('rgb(', re.compile(r'rgb\(', re.I)),
    ('#hex', re.compile(r'#[0-9a-fA-F]{6}\b')),
    ('is-', re.compile(r'is-')),
    ('→', re.compile('→')),
    ('px', re.compile(r'(?i)(?<![a-z])px(?![a-z])')),
    ('APK', re.compile(r'(?i)(?<![a-z])apk(?![a-z])')),
    ('adb', re.compile(r'(?i)(?<![a-z])adb(?![a-z])')),
    ('screencap', re.compile(r'(?i)screencap')),
    ('out/tmp', re.compile(r'out/tmp')),
    ('sidecar', re.compile(r'(?i)sidecar')),
    ('md5', re.compile(r'(?i)(?<![a-z])md5(?![a-z])')),
    ('schema', re.compile(r'(?i)schema')),
    ('json', re.compile(r'(?i)json')),
    ('frame', re.compile(r'(?i)(?<![a-z])frame(?![a-z])')),
]


def norm(text):
    return re.sub(r'\s+', ' ', str(text or '')).strip()


def clip(text, limit):
    s = norm(text)
    return s if len(s) <= limit else s[:limit - 1] + '…'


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


def sidecar_path(name, base_dir=None):
    d = base_dir or OUT_DIR
    return os.path.join(d, os.path.splitext(name)[0] + '.json')


def load_sidecar(name, base_dir=None):
    p = sidecar_path(name, base_dir)
    if not os.path.exists(p):
        raise FileNotFoundError(p)
    with open(p, 'r', encoding='utf-8') as f:
        return json.load(f)


def parse_log(path):
    """返回 (cases, shot_line, shot_expects, evidence_shots, conflicts)。"""
    cases = {}
    shot_line = None
    shot_expects = {}
    evidence = {}
    conflicts = []
    with open(path, 'r', encoding='utf-8', errors='replace') as f:
        for raw in f:
            line = raw.rstrip('\n')
            m = LINE_RE.match(line)
            if m:
                status, cid, title, num, unit, actual = m.groups()
                ms = float(num) * (1000.0 if unit == 's' else 1.0)
                cases[cid] = {
                    'status': status, 'title': title.strip(), 'actual': actual.strip(),
                    'ms': int(ms), 'log': os.path.basename(path),
                }
                continue
            m = SHOT_EXPECT_RE.match(line)
            if m:
                name, text = m.group(1), m.group(2).strip()
                if name in shot_expects and shot_expects[name] != text:
                    conflicts.append((name, shot_expects[name], text))
                shot_expects[name] = text
                continue
            m = EVIDENCE_RE.match(line)
            if m:
                evidence[m.group(1)] = {'md5': m.group(2)}
                continue
            m = SHOTS_RE.match(line)
            if m:
                shot_line = [x.strip() for x in m.group(1).split(',') if x.strip()]
    return cases, shot_line, shot_expects, evidence, conflicts


# ---------------------------------------------------------------------------
# E5：sidecar 校验（背景/浮层/帧一致性/可见标记）
# ---------------------------------------------------------------------------

def validate_sidecar(name, side):
    errs = []
    if not isinstance(side, dict):
        return ['sidecar 不是对象']
    if side.get('schema') != 'qa_shot_sidecar/2':
        errs.append('schema 不是 qa_shot_sidecar/2（旧口径 sidecar 必须重跑）：' + repr(side.get('schema')))
    if 'frame' not in side:
        errs.append('缺 frame（顶栏文字+回合数），无法做截图前后一致性校验')
    st = side.get('stability') or {}
    if st.get('ok') is not True:
        errs.append('截图前后帧不一致（stability.ok=%r），该图不能作为证据' % (st.get('ok'),))
    bg = bool(side.get('background_hidden'))
    seats = side.get('seats') or {}
    me = side.get('me')
    top = side.get('topbar')
    if bg:
        if seats.get('count') or seats.get('list'):
            errs.append('有弹窗/抽屉/遮罩时仍写了背景座位（seats.count=%r）' % (seats.get('count'),))
        if me is not None:
            errs.append('有弹窗/抽屉/遮罩时仍写了背景自己区/手牌')
        if top is not None:
            errs.append('有弹窗/抽屉/遮罩时仍写了背景顶栏/牌堆')
        if side.get('aim') or side.get('chain_paths') or side.get('flow_cards'):
            errs.append('有弹窗/抽屉/遮罩时仍写了背景目标线/铁索/飞牌')
        if not (side.get('modal') or side.get('panels') or side.get('overlays')):
            errs.append('background_hidden=true 但没有记录任何前景内容（弹窗/面板/浮层）')
    else:
        if side.get('modal'):
            errs.append('有弹窗但 background_hidden=false：背景未清空')
    for i, ov in enumerate(side.get('overlays') or []):
        kind = ov.get('kind') or ('#%d' % i)
        if ov.get('visible') is not True or ov.get('hit') is not True:
            errs.append('浮层 %s 不可见/中心未命中却写入（visible=%r hit=%r）' % (kind, ov.get('visible'), ov.get('hit')))
        r = ov.get('rect') or {}
        if not (isinstance(r.get('w'), (int, float)) and r.get('w') > 0 and isinstance(r.get('h'), (int, float)) and r.get('h') > 0):
            errs.append('浮层 %s 宽高不是 >0（rect=%r）' % (kind, r))
        if not norm(ov.get('text')) and not any(norm(ov.get(k)) for k in ('title', 'head', 'card', 'reason', 'result', 'last')):
            errs.append('浮层 %s 没有可见文字' % kind)
    for s in seats.get('list') or []:
        if s.get('role') and s.get('role_hidden'):
            errs.append('座位 %r 身份珠既写角色又标 role_hidden' % (s.get('seat'),))
        if s.get('role_hidden') and s.get('role'):
            errs.append('座位 %r role_hidden=true 但写了角色' % (s.get('seat'),))
    return errs


# ---------------------------------------------------------------------------
# E5：按 require/场景聚焦生成 expect
# ---------------------------------------------------------------------------

OVERLAY_WORDS = {
    'tooltip': ('浮层', 'tooltip', '说明浮层', '长按', 'ⓘ'),
    'toast': ('提示条', 'toast'),
    'float': ('浮字',),
    'skill_line': ('技能提示', '技能横幅', '技能行', '技能'),
    'phase_banner': ('阶段横幅', '横幅', '阶段'),
    'wugu': ('五谷', '托盘'),
    'reveal': ('无懈', '展示牌', 'reveal'),
    'judge': ('判定',),
    'hand_reveal': ('亮牌', '展示手牌'),
    'rescue': ('濒死', '救援'),
    'played': ('中央出牌', '出牌区', 'played'),
}

OVERLAY_SELECTORS = {
    'tooltip': ('.sgs-tooltip',),
    'wugu': ('#wugu-tray',),
    'reveal': ('#reveal-box',),
    'judge': ('#judge-overlay',),
    'phase_banner': ('#phase-banner',),
    'skill_line': ('#skill-banner',),
    'hand_reveal': ('#hand-reveal',),
    'rescue': ('#rescue-banner',),
    'played': ('#played-cards',),
    'float': ('#flow-layer',),
    'toast': ('#toast-root',),
}


def _scene_clean(scene):
    s = norm(scene)
    s = re.sub(r'^\d{3,4}×\d{3,4}[，,、\s]*', '', s)
    s = re.sub(r'\s*\d{3,4}×\d{3,4}\s*$', '', s)
    return s


def _rect_overlap(a, b):
    """两个 sidecar 矩形是否真的相交（像素面积 > 4）。缺 l/t/r/b 的旧 sidecar 返回 0。"""
    if not isinstance(a, dict) or not isinstance(b, dict):
        return 0
    if not all(isinstance(a.get(k), (int, float)) for k in ('l', 't', 'r', 'b')):
        return 0
    if not all(isinstance(b.get(k), (int, float)) for k in ('l', 't', 'r', 'b')):
        return 0
    w = max(0.0, min(a['r'], b['r']) - max(a['l'], b['l']))
    h = max(0.0, min(a['b'], b['b']) - max(a['t'], b['t']))
    return w * h


def compose_expect(side, scene=''):
    vp = side.get('viewport') or {}
    w, h = vp.get('width') or 0, vp.get('height') or 0
    screen = side.get('screen') or 'unknown'
    sc = _scene_clean(scene) or {'menu': '主菜单', 'select': '选将页', 'result': '结算页', 'game': '牌桌'}.get(screen, '界面')
    parts = [('%d×%d %s' % (w, h, sc)) if (w and h) else sc]
    req = [str(x) for x in (side.get('require') or [])]

    def has(*words):
        return any(x in sc for x in words)

    def req_has(*subs):
        return any(sub in r for r in req for sub in subs)

    seats = side.get('seats') or {}
    seat_list = seats.get('list') or []
    n_seats = len(seat_list)

    if screen == 'menu':
        menu = side.get('menu') or {}
        if menu.get('mode'):
            parts.append('模式' + quote(menu['mode']))
        if menu.get('packs'):
            parts.append('武将包' + quote('、'.join(menu['packs'])))
        if menu.get('deck'):
            parts.append('牌堆' + quote(menu['deck']))
        if menu.get('ai'):
            parts.append('AI' + quote(menu['ai']))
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
        return norm('；'.join(parts))

    if screen == 'select':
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
        cands = [c for c in (sel.get('candidates') or []) if c]
        if cands:
            if sel.get('cards'):
                parts.append('候选 %d 张' % sel['cards'])
            parts.append('候选卡' + quote('、'.join(cands[:8])))
        elif sel.get('cards'):
            parts.append('候选 %d 张' % sel['cards'])
        else:
            parts.append('候选区为空')
        if sel.get('more'):
            parts.append('滚动提示' + quote(clip(sel['more'], 60)))
        # A5：按钮文案以画面可见文字为准（等待主公 / 确定出战），不能固定写「确定出战不可点」。
        confirm = norm(sel.get('confirm'))
        if confirm:
            s = '按钮' + quote(confirm)
            if sel.get('confirm_disabled'):
                s += '（禁用）'
            parts.append(s)
        elif sel.get('confirm_disabled'):
            parts.append('确定出战不可点')
        return norm('；'.join(parts))

    if screen == 'result':
        res = side.get('result') or {}
        if res.get('title'):
            parts.append('标题' + quote(res['title']))
        if res.get('sub'):
            parts.append('文案' + quote(clip(res['sub'], 200)))
        if res.get('players'):
            parts.append('名单' + quote(clip(res['players'], 200)))
        return norm('；'.join(parts))

    if screen == 'game':
        tb = side.get('topbar') or {}
        if tb.get('prompt'):
            parts.append('顶栏' + quote(clip(tb['prompt'], 120)))
        elif tb.get('phase'):
            parts.append('顶栏' + quote(tb['phase']))
        if tb.get('countdown') and has('读秒', '倒计时', '读秒'):
            parts.append('顶栏读秒' + quote(tb['countdown']))

        ab = side.get('action_bar') or {}
        if ab:
            # A5：无懈 reveal 的说明框会压到动作条上沿（非五谷场景的既有行为，不改产品）；
            # 被浮层遮住的操作条文字不能写进 expect。
            ab_rect = ab.get('rect')
            covered = any(
                ov.get('kind') == 'reveal' and _rect_overlap(ab_rect, ov.get('rect')) > 4
                for ov in (side.get('overlays') or [])
            )
            if covered:
                ab = {}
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
            parts.append((panel.get('title') or '面板') + quote(clip(panel.get('text'), 320)))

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

        # 浮层：只写场景/require 点名的那类（其余即使可见也不是这张图的被测对象）。
        wanted = set(k for k, words in OVERLAY_WORDS.items() if has(*words))
        wanted.update(k for k, sels in OVERLAY_SELECTORS.items() if req_has(*sels))
        # C2：opts.allow 豁免的元素必须写进 expect（如 qa_rende_flow 的技能横幅、qa_judge_card 的判定浮层）。
        ALLOW_KIND = {
            'toast': 'toast', 'phase-banner': 'phase_banner', 'judge': 'judge',
            'pindian': 'pindian', 'rescue': 'rescue', 'hand-reveal': 'hand_reveal',
            'reveal': 'reveal', 'wugu': 'wugu', 'skill-line': 'skill_line',
            'flow-float': 'float', 'flow-card': 'card', 'autosave': 'autosave', 'tooltip': 'tooltip',
        }
        for a in (side.get('allow') or []):
            k = ALLOW_KIND.get(str(a))
            if k:
                wanted.add(k)
        for ov in side.get('overlays') or []:
            kind = ov.get('kind')
            if kind not in wanted:
                continue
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

        if side.get('hand_timer') and has('读秒', '倒计时'):
            parts.append('手牌区读秒' + quote(side['hand_timer']))
        if side.get('orbit_timer') and has('读秒', '倒计时'):
            parts.append('中央读秒' + quote(side['orbit_timer']))

        if n_seats:
            # E5：座位数属于「全桌」信息，只有 require 明确要座位，或场景本身就是牌桌取证时才写；
            # tooltip/手牌/音频等单元素图只写被测元素，不列全桌座位。
            table_focus = has('牌桌', '布局', '桌面') or req_has('.seat', '#seats')
            if table_focus:
                parts.append('对手座位 %d 个' % n_seats)
            if has('身份', '标记', '徽记', '身份珠'):
                role_counts = collections.Counter()
                for s in seat_list:
                    r = norm(s.get('role'))
                    if r:
                        role_counts[r] += 1
                if role_counts:
                    parts.append('身份珠：' + '、'.join('%s ×%d' % (k, v) for k, v in role_counts.items()))
            if has('翻面'):
                flip = ['/'.join([g for g in (s.get('generals') or []) if g]) or '未知' for s in seat_list if s.get('flipped')]
                if flip:
                    parts.append('翻面座位' + quote('、'.join(flip)))
            if has('外挂栏', '外挂装备', '装备栏'):
                seat_no = re.search(r'座位\s*(\d+)', sc)
                for s in seat_list:
                    if seat_no and str(s.get('seat')) != seat_no.group(1):
                        continue
                    eq = [e for e in (s.get('equips') or []) if e]
                    if not eq:
                        continue
                    gens = [g for g in (s.get('generals') or []) if g]
                    parts.append(('/'.join(gens) or ('座位 %s' % s.get('seat'))) + '外挂装备' + quote('、'.join(eq)))

        me = side.get('me') or {}
        if me and has('手牌', '装备', '身份', '武将', '你', '详情'):
            s = '你'
            gens = [g for g in (me.get('generals') or []) if g]
            if gens and has('武将', '详情'):
                s += '：' + '/'.join(gens)
            meta = []
            if me.get('role') and norm(me['role']) not in ('?', '？') and has('身份', '标记', '徽记'):
                meta.append('身份' + quote(me['role']))
            if me.get('kingdom') and has('武将', '详情', '势力'):
                meta.append(norm(me['kingdom']) + ' 势力')
            if meta:
                s += '（' + '，'.join(meta) + '）'
            if me.get('hand') is not None and has('手牌'):
                s += '，手牌 %d 张' % me['hand']
                names = [n for n in (me.get('hand_names') or []) if n]
                if names and has('手牌内容', '牌名'):
                    s += '：' + '、'.join(names[:8])
            sel = [n for n in (me.get('selected') or []) if n]
            if sel and has('手牌', '已选'):
                s += '，已选' + '、'.join(sel[:6])
            eq = [e for e in (me.get('equips') or []) if e]
            if eq and has('装备'):
                s += '，装备' + '、'.join(eq)
            if s != '你':
                parts.append(s)

        if side.get('aim') and side['aim'].get('total') and has('瞄准', '箭头', '目标线'):
            parts.append('目标指示线 %d 条' % side['aim']['total'])
        if side.get('chain_paths') and has('铁索', '连环', '连线'):
            parts.append('铁索连线 %d 条' % side['chain_paths'])
        if side.get('flow_cards') and has('飞牌', '飞行'):
            parts.append('飞行中的牌 %d 张' % side['flow_cards'])

    for panel in side.get('panels') or []:
        if screen != 'game':
            parts.append((panel.get('title') or '面板') + quote(clip(panel.get('text'), 320)))
    for ov in side.get('overlays') or []:
        if screen != 'game' and ov.get('kind') == 'tooltip':
            parts.append('浮层' + quote(clip(ov.get('text'), 160)))
    return norm('；'.join([p for p in parts if p]))


def build_entries(cases, produced, known, external_expects=None):
    external_expects = external_expects or {}
    known_map = {name: (cid, scene) for name, cid, scene in known}
    entries, missing, errors, sidecars = [], [], [], {}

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
                               'why': '缺少同名 sidecar（out/%s.json）；E5 起 expect 必须来自 sidecar' % os.path.splitext(name)[0]})
                continue
            except Exception as e:  # noqa: BLE001
                errors.append({'path': 'out/' + name, 'case': cid, 'why': 'sidecar 解析失败：' + str(e)})
                continue
            sidecars[name] = side
            side_errors = validate_sidecar(name, side)
            if side_errors:
                for why in side_errors:
                    errors.append({'path': 'out/' + name, 'case': cid, 'why': why})
                continue
            expect = compose_expect(side, scene)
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
        entries.append({
            'path': 'out/' + name, 'case': cid, 'status': 'PASS',
            'expect': expect, 'scene': scene, 'viewport': viewport,
            'expect_source': source,
            'sidecar': 'out/' + os.path.splitext(name)[0] + '.json',
        })

    by_expect = {}
    for e in entries:
        key = ' '.join((e.get('expect') or '').split())
        if key:
            by_expect.setdefault(key, []).append(e)
    for key, group in by_expect.items():
        if len(group) < 2:
            continue
        names = [os.path.basename(e['path']) for e in group]
        for e in group:
            others = ', '.join(n for n in names if n != os.path.basename(e['path']))
            errors.append({'path': e['path'], 'case': e['case'],
                           'why': '同一 expect 分配给 %d 张截图（另见 %s），每张图必须各写各的' % (len(group), others)})
    return entries, missing, errors, sidecars


def build_tests(cases, entries, sidecars):
    by_case = collections.OrderedDict()
    for e in entries:
        by_case.setdefault(e['case'], []).append(e)
    tests = []
    for cid, items in by_case.items():
        case = cases.get(cid)
        if not case:
            continue
        note = '内部数据（只写 note，不进 expect）：' + clean_actual(case['actual'])
        files = [os.path.basename(e['sidecar']) for e in items if e.get('sidecar')]
        if files:
            note += '；sidecar：' + '、'.join(files)
        vps = [e.get('viewport') for e in items if e.get('viewport')]
        if vps:
            note += '；chrome 视口：' + '、'.join(vps)
        tests.append({'name': cid, 'title': case['title'], 'status': case['status'],
                      'ms': case['ms'], 'log': case['log'], 'note': note})
    return tests


def newest_log():
    files = sorted(glob.glob(os.path.join(OUT_DIR, 'qa_e2e_*.log')))
    return files[-1] if files else os.path.join(OUT_DIR, 'qa_e2e_run2.log')


def cmd_review(args):
    with open(args.review, 'r', encoding='utf-8') as f:
        review = json.load(f)
    cases, shot_line, shot_expects, _e, _c = parse_log(args.log)
    extra_cases, extra_shots, extra_expects, _ec, _x = parse_external_logs(args.extra_log or [])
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
    changed, unmatched = [], []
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
        c, line, ex, _ev, _x = parse_log(p)
        cases.update(c)
        expects.update(ex)
        if line:
            shots.extend(line)
        else:
            shots.extend([n for n in ex])
    return cases, shots, expects, {}, []


def _base_sidecar(**kw):
    side = {
        'schema': 'qa_shot_sidecar/2',
        'viewport': {'width': 1600, 'height': 900, 'dpr': 1},
        'screen': 'game',
        'frame': {'phase': '轮到你出牌', 'prompt': '', 'turn': '2'},
        'stability': {'before': {'phase': '轮到你出牌', 'prompt': '', 'turn': '2'},
                      'after': {'phase': '轮到你出牌', 'prompt': '', 'turn': '2'}, 'ok': True},
        'background_hidden': False,
        'background_reason': '',
        'topbar': {'phase': '轮到你出牌', 'prompt': '', 'turn': '2'},
        'seats': {'count': 1, 'alive': 1, 'list': [{'seat': 1, 'generals': ['曹操'], 'role': '', 'role_hidden': True, 'equips': []}]},
        'me': {'generals': ['刘备'], 'role': '主', 'hand': 4, 'hand_names': ['杀'], 'equips': [], 'selected': []},
        'modal': None, 'panels': [], 'overlays': [],
        'menu': None, 'select': None, 'result': None,
        'aim': None, 'chain_paths': 0, 'flow_cards': 0,
        'hand_timer': '', 'orbit_timer': '', 'identity_beads': [],
    }
    side.update(kw)
    return side


def cmd_self_test():
    ok = True
    print('E5 对照组①：弹窗打开时把背景座位/手牌/顶栏写进 sidecar → gen_expect 必须报错')
    modal_side = _base_sidecar(
        screen='game', background_hidden=True, background_reason='modal',
        modal={'title': '请选择', 'body': '是否使用手气卡？', 'buttons': ['使用', '保留手牌'], 'visible': True},
        seats={'count': 1, 'alive': 1, 'list': [{'seat': 1, 'generals': ['曹操']}]},
        me={'generals': ['刘备'], 'role': '主', 'hand': 4},
        topbar={'phase': '出牌阶段', 'prompt': '曹操 的出牌阶段'},
    )
    e1 = validate_sidecar('qa_mulligan_hand.png', modal_side)
    c1 = any('背景座位' in x for x in e1) and any('背景自己区' in x for x in e1)
    ok = ok and c1
    print('  [%s] 报错 %d 条：%s' % ('OK' if c1 else 'FAIL', len(e1), ' / '.join(e1)))

    print('E5 对照组②：display:none 浮层文字写进 sidecar → gen_expect 必须报错')
    ov_side = _base_sidecar(overlays=[{'kind': 'tooltip', 'text': '这是隐藏浮层文字', 'visible': False, 'hit': False, 'rect': {'w': 0, 'h': 0}}])
    e2 = validate_sidecar('qa_table_8p.png', ov_side)
    c2 = any('不可见' in x or '宽高' in x for x in e2)
    ok = ok and c2
    print('  [%s] 报错 %d 条：%s' % ('OK' if c2 else 'FAIL', len(e2), ' / '.join(e2)))

    print('E5 对照组③：截图前后回合数变化（stability.ok=false）→ gen_expect 必须报错')
    frame_side = _base_sidecar(stability={'before': {'turn': '2'}, 'after': {'turn': '3'}, 'ok': False})
    e3 = validate_sidecar('qa_table_5p.png', frame_side)
    c3 = any('帧不一致' in x for x in e3)
    ok = ok and c3
    print('  [%s] 报错 %d 条：%s' % ('OK' if c3 else 'FAIL', len(e3), ' / '.join(e3)))

    print('正向：正常 sidecar 必须通过校验并生成非空 expect')
    good = _base_sidecar()
    e4 = validate_sidecar('qa_table_8p.png', good)
    text4 = compose_expect(good, '8p 牌桌（7 个对手座位）')
    c4 = (not e4) and bool(text4)
    ok = ok and c4
    print('  [%s] 校验错误 %d 条；expect=%s' % ('OK' if c4 else 'FAIL', len(e4), text4))

    print('禁用词：E1 保留 + E5 扩展（含 APK/out/tmp 图）')
    controls = [
        ('rgb(', '距离 5，stroke=rgb(228, 120, 22)'),
        ('ms', '浮字 2600ms 后消失'),
        ('#hex', '身份珠底色 #b8342a'),
        ('is-', '4s 时 is-warn=true'),
        ('→', '标记循环 忠→反→内→?'),
        ('px', '手牌 103px×143px'),
        ('APK', 'APK 截图 adb screencap'),
        ('out/tmp', '证据图在 out/tmp/r13_e/f2.png'),
        ('sidecar', 'sidecar 采集 76 字段'),
        ('md5', '两张图 md5 不同'),
        ('schema', 'schema=qa_shot_sidecar/2'),
    ]
    for label, text in controls:
        hit = banned_tokens(text)
        passed = bool(hit)
        ok = ok and passed
        print('  [%s] %-8s %s  ← %s' % ('OK' if passed else 'FAIL', label, text, '、'.join(hit) or '未命中'))
    positive = '1600×900 8p 牌桌；顶栏「轮到你出牌」；对手座位 7 个；弹窗「请选择」正文「是否使用手气卡？」按钮「使用、保留手牌」'
    pos_ok = not banned_tokens(positive)
    ok = ok and pos_ok
    print('  [%s] 正常画面句：%s' % ('OK' if pos_ok else 'FAIL', positive))
    print('SELF_TEST ' + ('PASS' if ok else 'FAIL'))
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description='只用截图 sidecar 生成 review.json 的 screenshots[].expect（E5 可见性口径）')
    ap.add_argument('log', nargs='?', default=None, help='qa_e2e 日志（默认取 out/qa_e2e_*.log 最新一份）')
    ap.add_argument('--out', default=DEFAULT_OUT, help='输出 JSON（默认 out/qa_e2e_expect.json）')
    ap.add_argument('--review', default=None, help='review.json 路径：匹配并预览/写回 screenshots[].expect')
    ap.add_argument('--apply', action='store_true', help='配合 --review，真正写回 review.json')
    ap.add_argument('--extra-log', action='append', default=[], help='额外取证日志（可重复；APK 截图必须自带 [SHOT_EXPECT]）')
    ap.add_argument('--self-test', action='store_true', help='E5 三组对照 + 禁用词自检')
    args = ap.parse_args(argv)

    if args.self_test:
        return cmd_self_test()

    args.log = args.log or newest_log()
    if not os.path.exists(args.log):
        print('日志不存在：' + args.log, file=sys.stderr)
        return 2
    cases, shot_line, shot_expects, _ev, conflicts = parse_log(args.log)
    if not cases:
        print('日志里没有解析到任何 [PASS]/[FAIL]/[SKIP] 行：' + args.log, file=sys.stderr)
        return 3
    if conflicts:
        print('同一截图出现互相矛盾的 [SHOT_EXPECT]（%d 条）：' % len(conflicts), file=sys.stderr)
        for c in conflicts[:10]:
            print('  %s: %r vs %r' % c, file=sys.stderr)
        return 4

    extra_cases, extra_shots, extra_expects, _ec, _ex = parse_external_logs(args.extra_log or [])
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
        'expect_source': 'qa_shot_sidecar/2',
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
    print('OK：unknown_screenshots=0，errors=0，expect 全部来自 sidecar（E5 只写可见内容）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
