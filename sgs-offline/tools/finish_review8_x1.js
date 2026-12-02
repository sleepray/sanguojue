#!/usr/bin/env node
/* 复核8 X1：AI 瞬时指示线上弧压住顶栏阶段提示文字。
 *
 * 【复核9 V1 起 superseded】2026-12-02 用户决定「目标线一律直线」，复核8 的顶栏钳制
 *   （aimTopbarGuard / aimClampCurveBelowTopbar）与开关 window.__AIM_NO_TOPBAR_CLAMP 已删除，
 *   弧顶这个概念不复存在。本脚本的 before/after 语义改为：
 *     --phase=before  对照组：window.__AIM_TRANSIENT_RAISE_TOPBAR=true，把瞬时线起点抬进顶栏文字块
 *                     → 必须报「压顶栏文字」（证明断言有效）
 *     --phase=after   正常直线几何（开关 false）→ 12 组合都不压顶栏文字
 *   数字口径也换成 drawn / skippedNear（fallback / ends / lastEnds 字段已随弧线逻辑删除）。
 *   新口径的正式取证见 tools/finish_review9_v1.js。
 *
 * 用法：
 *   node tools/finish_review8_x1.js --phase=before   # 撤离顶栏钳制，复现复核7 HEAD 行为
 *   node tools/finish_review8_x1.js --phase=after    # 钳制生效，验证 12 组合都不压顶栏文字
 *   node tools/finish_review8_x1.js --phase=before --only=3v3_792x323
 *
 * 覆盖：{3v3, 5p, 8p} × {792×323, 915×412, 997×448, 1280×800}。
 * 每个组合在 demo 模式里等真实 AI 瞬时指示线（多目标锦囊/指向远处座位的牌），
 * 记录线（线宽/2 + 发光 + 2px 膨胀）是否与顶栏文字矩形相交、弧顶最小 y、终点候选计数。
 *
 * 截图（out/ui/latest/，不入库）：
 *   r8_x1_before_3v3_792x323.jpg / _zoom3x.png
 *   r8_x1_before_5p_1280x800.jpg / _zoom3x.png
 *   r8_x1_after_3v3_792x323.jpg  / _zoom3x.png
 *   r8_x1_after_5p_1280x800.jpg  / _zoom3x.png
 * 每张 JPEG 同帧 PNG 落在 out/tmp/（工具结束自动删除，只留最终证据）。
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
const BASE = process.env.QA_BASE || 'http://127.0.0.1:8899/';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const PHASE = String(argv.phase || 'after');
const ONLY = argv.only ? String(argv.only) : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

const MODES = ['3v3', '5p', '8p'];
const VPS = [[792, 323], [915, 412], [997, 448], [1280, 800]];
const SHOT = { '3v3_792x323': true, '5p_1280x800': true };
const SEEDS = PHASE === 'before' ? [20261201, 7] : [20261201, 7];

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

function probeState() {
  const layer = document.getElementById('aim-layer');
  const lr = layer.getBoundingClientRect();
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left - lr.left, t: r.top - lr.top, r: r.right - lr.left, b: r.bottom - lr.top }; };
  const tb = document.querySelector('#screen-game .topbar');
  const texts = [];
  if (tb) {
    Array.prototype.forEach.call(tb.querySelectorAll('.tb-phase,.tb-prompt,.tb-count,.tb-item'), (el) => {
      const r = el.getBoundingClientRect();
      if (r.width > 1 && r.height > 1) texts.push({ text: String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30), r: R(el) });
    });
  }
  const rows = [];
  Array.prototype.forEach.call(document.querySelectorAll('#aim-layer path.is-transient'), (p) => {
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    if (!total) return;
    const cs = getComputedStyle(p);
    const sw = parseFloat(cs.strokeWidth) || 0;
    const m = /drop-shadow\([^)]*?(\d+(?:\.\d+)?)px\)/.exec(cs.filter || '');
    const glow = m ? parseFloat(m[1]) || 0 : 0;
    const inflate = sw / 2 + glow + 2;
    let minY = 1e9, apex = null, hit = null, hitAt = null, hitInside = false;
    const n = Math.max(20, Math.ceil(total / 2));
    for (let i = 0; i <= n; i++) {
      const pt = p.getPointAtLength(total * i / n);
      const x = pt.x, y = pt.y;
      if (y < minY) { minY = y; apex = { x: +x.toFixed(1), y: +y.toFixed(1) }; }
      if (!hit) {
        for (let k = 0; k < texts.length; k++) {
          const r = texts[k].r;
          if (x > r.l - inflate && x < r.r + inflate && y > r.t - inflate && y < r.b + inflate) {
            hit = texts[k];
            hitAt = { x: Math.round(x), y: Math.round(y) };
            hitInside = x > r.l && x < r.r && y > r.t && y < r.b;
            break;
          }
        }
      }
    }
    rows.push({ len: +total.toFixed(1), minY: +minY.toFixed(1), apex: apex, inflate: +inflate.toFixed(1), hit: hit && hit.text, hitAt: hitAt, hitInside: hitInside, d: p.getAttribute('d') });
  });
  const stats = (window.SGS_UI && SGS_UI._aimStats) ? SGS_UI._aimStats() : null;
  return {
    rows: rows,
    texts: texts,
    topbarBottom: tb ? +(tb.getBoundingClientRect().bottom - lr.top).toFixed(1) : null,
    stats: stats ? { drawn: stats.drawn, skippedNear: stats.skippedNear } : null,
    gameOver: !!(window.SGS_UI && SGS_UI._state().game && SGS_UI._state().game.over),
  };
}

function countOrangeInRects(png, rects) {
  const py = String.raw`
import json, sys
from PIL import Image
def dist(c, t):
    return ((c[0]-t[0])**2 + (c[1]-t[1])**2 + (c[2]-t[2])**2) ** 0.5
LINE = [(228,120,22), (228,189,38)]
def orangeish(c):
    if not (c[0] - c[2] > 60 and c[0] > 150 and c[1] < 210): return False
    return min(dist(c, t) for t in LINE) <= 42
img = Image.open(sys.argv[1]).convert('RGB'); px = img.load(); W, H = img.size
out = []
for r in json.loads(sys.argv[2]):
    x0, y0, x1, y1 = int(r['l']), int(r['t']), int(r['r']), int(r['b'])
    n = 0; sample = 0
    for y in range(max(0, y0), min(H, y1 + 1)):
        for x in range(max(0, x0), min(W, x1 + 1)):
            sample += 1
            if orangeish(px[x, y]): n += 1
    out.append({'text': r.get('text', ''), 'orange': n, 'sample': sample})
print(json.dumps(out, ensure_ascii=False))
`;
  const res = execFileSync('python3', ['-c', py, png, JSON.stringify(rects)], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(res);
}

function zoomCrop(srcPng, dstPng, clip, factor) {
  execFileSync('python3', ['-c', String.raw`
import json, sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
c = json.loads(sys.argv[2]); f = int(sys.argv[3])
crop = im.crop((c['x'], c['y'], c['x'] + c['width'], c['y'] + c['height']))
crop.resize((crop.width * f, crop.height * f), Image.LANCZOS).save(sys.argv[4])
`, srcPng, JSON.stringify(clip), String(factor), dstPng], { encoding: 'utf8' });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--disable-background-timer-throttling'],
  });
  const combinations = [];
  for (const mode of MODES) for (const vp of VPS) {
    const tag = mode + '_' + vp.join('x');
    if (ONLY && ONLY !== tag) continue;
    combinations.push({ mode, vp, tag });
  }
  const records = [], tmpFiles = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const combo of combinations) {
      await page.setViewport({ width: combo.vp[0], height: combo.vp[1], deviceScaleFactor: 1 });
      // 复核9 V1：钳制开关已删除，对照组改用「把瞬时线起点抬进顶栏文字块」。
      if (PHASE === 'before') {
        await page.evaluateOnNewDocument(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = true; window.__AIM_TRANSIENT_MS = 6000; });
      } else {
        await page.evaluateOnNewDocument(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = false; window.__AIM_TRANSIENT_MS = 6000; });
      }
      let rec = null, fallbackRec = null;
      for (const seed of SEEDS) {
        await page.goto(BASE + '?demo=1&mode=' + combo.mode + '&pace=fast&seed=' + seed, { waitUntil: 'domcontentloaded', timeout: 20000 });
        const started = await page.waitForFunction(() => {
          const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
          return !!(s && s.game && s.game.started);
        }, { timeout: 20000 }).then(() => true).catch(() => false);
        if (!started) continue;
        const deadline = Date.now() + (PHASE === 'before' ? 26000 : 30000);
        let best = null;
        while (Date.now() < deadline) {
          const st = await page.evaluate(probeState);
          if (st.gameOver) break;
          if (st.rows.length) {
            const hitRows = st.rows.filter((r) => r.hit);
            let clampProbe = null;
            if (PHASE === 'after') {
              // 同一帧打开对照组（起点抬进顶栏）重画：若会压字，说明这一帧正是要覆盖的画面。
              await page.evaluate(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = true; SGS_UI._redrawAim(); });
              const st2 = await page.evaluate(probeState);
              const hit2 = st2.rows.filter((r) => r.hit);
              await page.evaluate(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = false; SGS_UI._redrawAim(); });
              if (hit2.length) clampProbe = { text: hit2[0].hit, at: hit2[0].hitAt, minY: hit2[0].minY };
            }
            const insideRows = st.rows.filter((r) => r.hitInside);
            const score = (PHASE === 'after' && clampProbe ? 1000 : 0) + insideRows.length * 2000 + hitRows.length * 10 + (300 - Math.min.apply(null, st.rows.map((r) => r.minY)));
            if (!best || score > best.score) best = { st: st, score: score, clampProbe: clampProbe };
            if (PHASE === 'before' && hitRows.length) break;
            if (PHASE === 'after' && clampProbe) break;
          }
          await sleep(30);
        }
        if (best) {
          const cand = { seed: seed, best: best.st, gameOver: best.st.gameOver };
          if (!fallbackRec) fallbackRec = cand;
          const hasHit = best.st.rows.some((r) => r.hit);
          if (PHASE === 'after' || hasHit) { rec = cand; break; }
        }
      }
      if (!rec && fallbackRec) rec = fallbackRec;
      if (!rec) {
        records.push({ phase: PHASE, tag: combo.tag, mode: combo.mode, viewport: combo.vp.join('x'), captured: false, error: '未捕获 AI 瞬时指示线' });
        console.log('X1_MISS', PHASE, combo.tag);
        continue;
      }
      const st = rec.best;
      const hitRows = st.rows.filter((r) => r.hit);
      const row = {
        phase: PHASE, tag: combo.tag, mode: combo.mode, viewport: combo.vp.join('x'), seed: rec.seed,
        captured: true, lines: st.rows.length, minY: Math.min.apply(null, st.rows.map((r) => r.minY)),
        topbarBottom: st.topbarBottom, topbarHits: hitRows.length,
        hitSample: hitRows.length ? { text: hitRows[0].hit, at: hitRows[0].hitAt } : null,
        wouldHitWithoutClamp: rec.clampProbe || null,
        apexes: st.rows.map((r) => r.apex), stats: st.stats,
        topbarTexts: st.texts.map((t) => t.text),
      };

      if (SHOT[combo.tag]) {
        const base = path.join(OUT, 'r8_x1_' + PHASE + '_' + combo.tag);
        const png = path.join(TMP, 'r8_x1_' + PHASE + '_' + combo.tag + '.png');
        await page.screenshot({ path: png, type: 'png' });
        await page.screenshot({ path: base + '.jpg', type: 'jpeg', quality: 72 });
        tmpFiles.push(png);
        // 放大区域：顶栏文字 + 命中的采样点（before）或最低弧顶（after）的并集。
        let focus;
        const lowest = st.rows.slice().sort((a, b) => a.minY - b.minY)[0];
        if (PHASE === 'before' && hitRows.length) {
          const h = hitRows[0];
          focus = { x1: h.hitAt.x, y1: h.hitAt.y };
        } else if (PHASE === 'after' && rec.clampProbe) {
          focus = { x1: rec.clampProbe.at.x, y1: rec.clampProbe.at.y };
        } else {
          focus = { x1: lowest.apex.x, y1: lowest.apex.y };
        }
        const clip = {
          x: Math.max(0, Math.floor(focus.x1 - 170)),
          y: 0,
          width: 0,
          height: Math.min(combo.vp[1], Math.ceil(Math.max(st.topbarBottom, focus.y1) + 60)),
        };
        clip.width = Math.min(combo.vp[0] - clip.x, 340);
        const zoom = base + '_zoom3x.png';
        // 直接从同帧整图裁切再放大，避免 page.screenshot(clip) 在部分视口下产生黑边。
        zoomCrop(png, zoom, clip, 3);
        row.file = rel(base + '.jpg');
        row.zoom = rel(zoom);
        row.clip = clip;
        // 像素校验：顶栏文字矩形内是否出现橙色线色（before 应有、after 应为 0）。
        const rects = st.texts.map((t) => ({ l: t.r.l, t: t.r.t, r: t.r.r, b: t.r.b, text: t.text }));
        row.pixel = countOrangeInRects(png, rects);
        row.pixelOrange = row.pixel.reduce((a, b) => a + b.orange, 0);
        row.pixelExpect = PHASE === 'before' ? '>0（旧行为压字）' : '==0（文字区无线色）';
        console.log('X1_SHOT', PHASE, combo.tag, 'seed=' + rec.seed, 'lines=' + row.lines, 'minY=' + row.minY, 'hits=' + row.topbarHits, 'orange=' + row.pixelOrange, row.file, row.zoom);
      }
      records.push(row);
      console.log('X1_MEASURE', PHASE, combo.tag, 'seed=' + rec.seed, 'lines=' + row.lines, 'minY=' + row.minY, 'hits=' + row.topbarHits, 'skippedNear=' + (st.stats && st.stats.skippedNear));
    }
  } finally {
    await browser.close();
    // 中间帧 PNG 只是像素校验输入，拍完即删；最终证据只保留 JPG + zoom3x PNG + JSON。
    for (const f of tmpFiles) { try { fs.rmSync(f, { force: true }); } catch (e) { /* ignore */ } }
    try { if (fs.existsSync(TMP) && !fs.readdirSync(TMP).length) fs.rmdirSync(TMP); } catch (e) { /* ignore */ }
  }
  const idx = path.join(OUT, 'r8_x1_index_' + PHASE + '.json');
  fs.writeFileSync(idx, JSON.stringify({
    task: '复核8 X1 AI 瞬时指示线上弧 vs 顶栏文字', phase: PHASE, base: BASE,
    generated: new Date().toISOString(),
    superseded: '复核9 V1 起目标线一律直线，顶栏钳制与 __AIM_NO_TOPBAR_CLAMP 已删除；本文件仅保留历史对照口径',
    note: PHASE === 'before'
      ? '对照组：window.__AIM_TRANSIENT_RAISE_TOPBAR=true（起点抬进顶栏文字块），必须报压字；线膨胀 = 线宽/2 + 发光 + 2px'
      : '直线几何（开关 false）；同一口径断言线不得与顶栏文字矩形相交',
    records: records,
  }, null, 1));
  console.log('X1_DONE', PHASE, records.filter((r) => r.captured).length + '/' + records.length, rel(idx));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
