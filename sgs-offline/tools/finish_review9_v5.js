#!/usr/bin/env node
/* 复核9 V5：792×323 双将翻面名字条对比度。
 *
 * 翻面用曹仁【据守】真实触发（复制 layout_check.js:runFlipScene 的做法，不直接改
 * p.flipped），5p 双将、seed=3，与 layout_check --scene=flip 的 dual 态一致。
 *
 * 对比度按像素算：截图后裁出 .seat-name 矩形，取裁剪区像素中位色作为背景色，
 * 与 computed color 按 WCAG 2.x 相对亮度公式计算；同时给出每像素对比度的 p10。
 * 双将名条同时测主将（浅色）与副将（蓝字）两种文字色。
 *
 * 用法：
 *   node tools/finish_review9_v5.js --stage=before   # 改 CSS 前先拍/先量
 *   node tools/finish_review9_v5.js --stage=after    # 改 CSS 后复测
 *   node tools/finish_review9_v5.js --stage=after --vp=792x323
 *
 * 产物（out/ui/latest/）：
 *   r9_v5_<stage>_<vp>.jpg             翻面整图（JPEG q70）
 *   r9_v5_flip_name_<stage>_3x.png     792 双将名字条 3 倍放大
 *   r9_v5_<stage>_index.json           每视口名字条矩形、文字色、背景中位色、对比度
 *
 * layout_check 对照组（撤掉 V5 修复，792 必须报 P1）：
 *   #screen-game .seat.is-flipped .seat-name,
 *   #screen-game #me-portrait.is-flipped .pf-name {
 *     background: transparent !important;
 *     box-shadow: none !important;
 *     color: #f4ecd8 !important;
 *     text-shadow: 0 2px 5px #000 !important;
 *   }
 * 实测：注入后 792 背景像素 p10 2.98:1（主将）/ 2.10:1（副将）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const TMP = path.join(ROOT, 'out', 'tmp');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = String(process.env.QA_BASE || 'http://127.0.0.1:8899/');
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const STAGE = String(argv.stage || 'after');
if (STAGE !== 'before' && STAGE !== 'after') throw new Error('--stage 只能是 before / after');
const VPS = [[792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [720, 619], [1280, 800], [1376, 1032]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

async function openDualFlip(page) {
  await page.goto(BASE + '?demo=1&freeze=play&mode=5p&seed=3&speed=0&nofx=1&dual=1&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => {
    const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
    return !!(s && s.game && s.game.players && s.game.players.length);
  }, { timeout: 25000 });
  await sleep(700);
  const setup = await page.evaluate(async () => {
    const s = SGS_UI._state(), g = s.game;
    const caoren = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]).find((x) => x && x.name === '曹仁');
    const target = g.players.find((x) => !x.isHuman && x.alive);
    if (!target || !caoren) return { ok: false, why: 'no target/caoren' };
    const second = target.secondGeneral;
    g.players.forEach((q) => { if (q !== target) q.skills = []; });
    target.general = caoren;
    target.secondGeneral = second;
    target.skills = ['jushou'];
    target.flipped = false;
    target.flags = target.flags || {};
    const origAsk = g.ask, origOpt = g.askOption;
    g.ask = async () => null;
    g.askOption = async (_p, text) => (/据守/.test(String(text || '')) ? 'yes' : null);
    try { await g.phaseEnd(target); } finally { g.ask = origAsk; g.askOption = origOpt; g.setPaused(true); }
    g.phase = 'play'; g.currentSeat = g.humanSeat;
    SGS_UI.render(g);
    return { ok: true, seat: target.seat, flipped: !!target.flipped, dual: !!target.secondGeneral, general: target.general.name, second: target.secondGeneral && target.secondGeneral.name };
  });
  await sleep(2600);
  return setup;
}

function measureName() {
  const seat = document.querySelector('#seats .seat.is-flipped');
  if (!seat) return { error: '没有翻面座位' };
  const name = seat.querySelector('.seat-name');
  const R = (el) => {
    const r = el.getBoundingClientRect();
    return { x: +r.left.toFixed(2), y: +r.top.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2) };
  };
  const cs = getComputedStyle(name);
  const colors = [{ role: 'main', color: cs.color }];
  const sub = name.querySelector('.seat-sub-name, .pf-sub-name');
  if (sub) colors.push({ role: 'sub', color: getComputedStyle(sub).color });
  return {
    seat: seat.dataset.seat,
    cls: seat.className,
    dual: seat.classList.contains('seat-dual'),
    text: String(name.textContent || '').trim(),
    rect: R(name),
    seatRect: R(seat),
    color: cs.color,
    bg: cs.backgroundColor,
    textShadow: cs.textShadow,
    font: cs.fontSize,
    writingMode: cs.writingMode,
    colors: colors,
  };
}

/* Python：裁剪名字条，取中位背景色 / 每像素对比度 p10，WCAG 2.x */
function pixelContrast(png, rect, colors) {
  const py = String.raw`
import json, sys
from PIL import Image
def lum(c):
    def f(v):
        v = v / 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = c[:3]
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
def contrast(a, b):
    la, lb = lum(a), lum(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)
img = Image.open(sys.argv[1]).convert('RGB')
rd = json.loads(sys.argv[2]); x, y, w, h = rd['x'], rd['y'], rd['w'], rd['h']
x0, y0 = max(0, int(round(x))), max(0, int(round(y)))
x1 = min(img.width, int(round(x + w))); y1 = min(img.height, int(round(y + h)))
crop = img.crop((x0, y0, x1, y1))
px = list(crop.getdata())
if not px:
    print(json.dumps({'error': 'empty crop'})); sys.exit(0)
def med(vals):
    vals = sorted(vals); n = len(vals)
    return vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2
def dist(a, b):
    return ((a[0]-b[0])**2 + (a[1]-b[1])**2 + (a[2]-b[2])**2) ** 0.5
colors = json.loads(sys.argv[3])
text_colors = [[int(v) for v in c['color'].replace('rgb(', '').replace(')', '').split(',')[:3]] for c in colors]
# 传入的是「文字透明、去阴影」的纯背景帧，所以裁剪区每个像素都是背景
bgpix = px
bg = tuple(int(round(med([p[i] for p in bgpix]))) for i in range(3))
out = {'crop': [x0, y0, x1, y1], 'pixels': len(px), 'bgPixels': len(bgpix), 'bgMedian': list(bg)}
for c, tc in zip(colors, text_colors):
    cs = sorted(contrast(tc, p) for p in bgpix)
    n = len(cs)
    out[c['role']] = {
        'textColor': tc,
        'bgMedianContrast': round(contrast(tc, bg), 3),
        'min': round(cs[0], 3),
        'p10': round(cs[max(0, int(n * 0.1) - 1)], 3),
        'median': round(cs[n // 2], 3),
        'max': round(cs[-1], 3),
    }
print(json.dumps(out, ensure_ascii=False))
`;
  const arg = JSON.stringify(rect);
  const res = execFileSync('python3', ['-c', py, png, arg, JSON.stringify(colors)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(res);
}

function zoom3x(png, outPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width * 3, im.height * 3), Image.LANCZOS).save(sys.argv[2])
`, png, outPng], { encoding: 'utf8' });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
  });
  const index = { stage: STAGE, generatedAt: new Date().toISOString(), viewports: [] };
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    const runVps = VPS.filter((v) => !argv.vp || argv.vp === v.join('x'));
    for (const vp of runVps) {
      const id = vp.join('x');
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1, isMobile: vp[0] < 800, hasTouch: vp[0] < 800 });
      const setup = await openDualFlip(page);
      if (!setup.ok) { console.log('R9_V5_SETUP_FAIL', id, JSON.stringify(setup)); continue; }
      const m = await page.evaluate(measureName);
      const png = path.join(TMP, 'r9_v5_' + STAGE + '_' + id + '.png');
      await page.screenshot({ path: png, type: 'png' });
      const jpg = path.join(OUT, 'r9_v5_' + STAGE + '_' + id + '.jpg');
      await page.screenshot({ path: jpg, type: 'jpeg', quality: 70 });
      // 纯背景帧：文字透明、去阴影（不改变布局），只量「文字背后的背景」
      const bgPng = path.join(TMP, 'r9_v5_' + STAGE + '_' + id + '_bg.png');
      const hide = await page.evaluate(() => {
        const el = document.createElement('style');
        el.id = '__r9_v5_hide_name__';
        el.textContent = '#screen-game .seat.is-flipped .seat-name, #screen-game .seat.is-flipped .seat-name *, #screen-game #me-portrait.is-flipped .pf-name, #screen-game #me-portrait.is-flipped .pf-name * { color: transparent !important; text-shadow: none !important; }';
        document.head.appendChild(el);
        return true;
      });
      await sleep(80);
      await page.screenshot({ path: bgPng, type: 'png' });
      await page.evaluate(() => { const el = document.getElementById('__r9_v5_hide_name__'); if (el) el.remove(); });
      const pc = pixelContrast(bgPng, m.rect, m.colors);
      const rec = { vp: id, setup, name: m, pixel: pc };
      index.viewports.push(rec);
      const main = pc.main || {};
      const sub = pc.sub || {};
      console.log('R9_V5 ' + STAGE + ' ' + id + ' seat=' + m.seat + ' dual=' + m.dual + ' text="' + m.text + '" rect=' + m.rect.x + ',' + m.rect.y + ' ' + m.rect.w + 'x' + m.rect.h +
        ' color=' + m.color + ' bg=' + m.bg + ' bgMedian=' + JSON.stringify(pc.bgMedian) +
        ' contrast(main)=' + main.bgMedianContrast + ' p10=' + main.p10 + (sub.bgMedianContrast != null ? ' contrast(sub)=' + sub.bgMedianContrast + ' p10=' + sub.p10 : ''));
      if (id === '792x323') {
        const pad = 6;
        const clip = {
          x: Math.max(0, Math.floor(m.rect.x - pad)),
          y: Math.max(0, Math.floor(m.rect.y - pad)),
        };
        clip.width = Math.min(vp[0] - clip.x, Math.ceil(m.rect.w + pad * 2));
        clip.height = Math.min(vp[1] - clip.y, Math.ceil(m.rect.h + pad * 2));
        const cropPng = path.join(TMP, 'r9_v5_flip_name_' + STAGE + '_crop.png');
        await page.screenshot({ path: cropPng, type: 'png', clip });
        const zoomPng = path.join(OUT, 'r9_v5_flip_name_' + STAGE + '_3x.png');
        zoom3x(cropPng, zoomPng);
        console.log('R9_V5_SHOT ' + rel(jpg) + ' + ' + rel(zoomPng) + ' clip=' + JSON.stringify(clip));
        rec.zoom = rel(zoomPng);
        rec.clip = clip;
      }
    }
    const idxFile = path.join(OUT, 'r9_v5_' + STAGE + '_index.json');
    fs.writeFileSync(idxFile, JSON.stringify(index, null, 1));
    console.log('R9_V5_INDEX ' + rel(idxFile));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('R9_V5_ERROR', e && e.stack || e); process.exit(1); });
