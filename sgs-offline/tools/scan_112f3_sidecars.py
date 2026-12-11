#!/usr/bin/env python3
"""1.1.2 修复3 C2：扫描全量 qa 截图的 sidecar，验证 15 类瞬态拦截与豁免。

判据（任务书 B1）：
  - 除豁免项外，flow_float / flow_cards / autosave.visible / skill_line / aim_count /
    tooltip_visible / fx.total 必须全为 0；
  - paused 必须为 true（截图瞬间没有引擎在推进：shot 冻结 / 本来就暂停 / 无进行中对局）。

豁免清单来自 `opts.allow`，只允许「被测对象本身就是该元素」的图：
  qa_rende_flow      flow-card + flow-float + skill-line（飞牌/获得提示/仁德横幅同帧）
  qa_wugu_tray_after flow-float（获得提示）
  qa_skill_banner    skill-line
  qa_skill_lines     skill-line
  qa_equip_tooltip   tooltip
  qa_ai_arrow / qa_target_arrow / qa_target_arrow_t24b /
  qa_equip_wusheng_play / qa_equip_qixi_play  aim
  qa_tip_zhiheng     tooltip

用法：python3 tools/scan_112f2_sidecars.py [--log out/qa_e2e_xxx.log]
"""
import argparse
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'out')

EXEMPT = {
    'qa_rende_flow': {'flow_cards', 'flow_float', 'skill_line'},
    'qa_wugu_tray_after': {'flow_float', 'wugu_tray'},
    'qa_skill_banner': {'skill_line'},
    'qa_skill_lines': {'skill_line'},
    'qa_equip_tooltip': {'tooltip'},
    'qa_ai_arrow': {'aim'},
    'qa_target_arrow': {'aim'},
    'qa_target_arrow_t24b': {'aim'},
    'qa_equip_wusheng_play': {'aim'},
    'qa_equip_qixi_play': {'aim'},
    'qa_tip_zhiheng': {'tooltip'},
    'qa_phase_banner': {'phase_banner'},
    'qa_judge_card': {'judge_overlay'},
    'qa_wugu_tray': {'wugu_tray'},
    'qa_wugu_tray_1280': {'wugu_tray'},
    'qa_wuxie_center': {'wugu_tray', 'reveal_box'},
    'qa_audio_wuxie': {'reveal_box'},
}
# allow 名 → sidecar 计数键；用于把「opts.allow」翻译成扫描口径。
ALLOW_KIND = {
    'toast': 'toast', 'phase-banner': 'phase_banner', 'judge': 'judge_overlay',
    'pindian': 'pindian_overlay', 'rescue': 'rescue_banner', 'hand-reveal': 'hand_reveal',
    'reveal': 'reveal_box', 'wugu': 'wugu_tray', 'skill-line': 'skill_line',
    'flow-float': 'flow_float', 'flow-card': 'flow_cards', 'autosave': 'autosave',
    'tooltip': 'tooltip', 'aim': 'aim',
}

KINDS = ['flow_float', 'flow_cards', 'skill_line', 'aim', 'tooltip', 'fx',
         'toast', 'phase_banner', 'judge_overlay', 'pindian_overlay', 'rescue_banner',
         'hand_reveal', 'reveal_box', 'wugu_tray']


def load_counts(path):
    with open(path, encoding='utf-8') as f:
        d = json.load(f)
    return {
        'flow_float': int(d.get('flow_float') or 0),
        'flow_cards': int(d.get('flow_cards') or 0),
        'autosave': 1 if (d.get('autosave') or {}).get('visible') else 0,
        'skill_line': int(d.get('skill_line') or 0),
        'aim': int(d.get('aim_count') or 0),
        'tooltip': int(d.get('tooltip_visible') or 0),
        'fx': int((d.get('fx') or {}).get('total') or 0),
        'toast': int(d.get('toast') or 0),
        'phase_banner': int(d.get('phase_banner') or 0),
        'judge_overlay': int(d.get('judge_overlay') or 0),
        'pindian_overlay': int(d.get('pindian_overlay') or 0),
        'rescue_banner': int(d.get('rescue_banner') or 0),
        'hand_reveal': int(d.get('hand_reveal') or 0),
        'reveal_box': int(d.get('reveal_box') or 0),
        'wugu_tray': int(d.get('wugu_tray') or 0),
        'paused': d.get('paused'),
        'allow': list(d.get('allow') or []),
        'overlays': [o.get('kind') for o in (d.get('overlays') or []) if o.get('visible', True)],
        'viewport': '%sx%s' % ((d.get('viewport') or {}).get('width'), (d.get('viewport') or {}).get('height')),
    }


def shots_from_log(log):
    with open(log, encoding='utf-8', errors='replace') as f:
        for line in f:
            if line.startswith('SCREENSHOTS:'):
                return [x.strip() for x in line[len('SCREENSHOTS:'):].split(',') if x.strip()]
    return []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--log', default=None, help='本轮全量日志；默认取 out/ 下最新的 qa_e2e_*.log')
    args = ap.parse_args()
    log = args.log or sorted(glob.glob(os.path.join(OUT, 'qa_e2e_*.log')))[-1]
    shots = shots_from_log(log)
    if not shots:
        raise SystemExit('日志里没有 SCREENSHOTS 行：' + log)
    bad, rows, paused_bad = [], [], []
    for name in shots:
        base = re.sub(r'\.png$', '', name)
        side = os.path.join(OUT, base + '.json')
        if not os.path.exists(side):
            bad.append((name, ['缺少 sidecar']))
            continue
        c = load_counts(side)
        allow = set(EXEMPT.get(base, set()))
        for a in c.get('allow') or []:
            k = ALLOW_KIND.get(str(a))
            if k:
                allow.add(k)
        # overlays 里只允许 played 与本图豁免的浮层（overlay kind → 计数键）
        OV_KIND = {
            'float': 'flow_float', 'card': 'flow_cards', 'skill_line': 'skill_line', 'tooltip': 'tooltip',
            'toast': 'toast', 'phase_banner': 'phase_banner', 'judge': 'judge_overlay',
            'pindian': 'pindian_overlay', 'rescue': 'rescue_banner', 'hand_reveal': 'hand_reveal',
            'reveal': 'reveal_box', 'wugu': 'wugu_tray',
        }
        ov_bad = [k for k in c.get('overlays') if k != 'played' and OV_KIND.get(k, k) not in allow]
        if ov_bad:
            bad.append((name, ['overlays=' + ','.join(ov_bad)]))
        hits = []
        for k in KINDS + ['autosave']:
            if c[k] and k not in allow:
                hits.append('%s=%s' % (k, c[k]))
        if hits:
            bad.append((name, hits))
        if c['paused'] is not True:
            paused_bad.append((name, c['paused']))
        rows.append((name, c, allow))
    print('扫描日志：' + os.path.relpath(log, ROOT) + '，截图 %d 张' % len(shots))
    print('豁免图 %d 张：%s' % (len(EXEMPT), ', '.join(sorted(EXEMPT))))
    for name, c, allow in rows:
        marks = ','.join(sorted(allow)) if allow else '-'
        print('  %-34s flow=%d card=%d auto=%d skill=%d aim=%d tip=%d fx=%d toast=%d phase=%d judge=%d pindian=%d rescue=%d hrev=%d reveal=%d wugu=%d paused=%s allow=%s' % (
            name, c['flow_float'], c['flow_cards'], c['autosave'], c['skill_line'], c['aim'], c['tooltip'], c['fx'],
            c['toast'], c['phase_banner'], c['judge_overlay'], c['pindian_overlay'], c['rescue_banner'],
            c['hand_reveal'], c['reveal_box'], c['wugu_tray'], c['paused'], marks))
    if bad:
        print('\n非豁免残留 %d 张：' % len(bad), file=sys.stderr)
        for name, hits in bad:
            print('  ' + name + ' → ' + ' '.join(hits), file=sys.stderr)
    if paused_bad:
        print('\npaused 不为 true %d 张：' % len(paused_bad), file=sys.stderr)
        for name, v in paused_bad:
            print('  ' + name + ' → ' + repr(v), file=sys.stderr)
    ok = not bad and not paused_bad
    print('\nRESULT: ' + ('PASS（非豁免瞬态 0、paused 全 true）' if ok else 'FAIL'))
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
