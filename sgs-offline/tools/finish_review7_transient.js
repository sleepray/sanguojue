#!/usr/bin/env node
/* 复核7 Z3：AI 多目标指示线（瞬时瞄准线）压住中央展示牌 / 提示条的复现与前后对照取证。
 *
 * 用法：
 *   node tools/finish_review7_transient.js --phase=before
 *   node tools/finish_review7_transient.js --phase=after
 *
 * 产物（out/ui/latest/，不入库）：
 *   r7_z3_<phase>_<mode>_<vp>.jpg                4 张（3v3/5p × 792×323/1280×800）
 *   r7_z3_index_<phase>.json                     seed、中央牌面、瞬时线条数、各层 z-index
 *   r7_z3_index.json                             before/after 合并索引
 *
 * 判定条件：同一帧内同时存在
 *   - #aim-layer path.is-transient 至少 2 条（多目标指示线）
 *   - #played-cards .played-card 至少 1 张（中央展示牌）
 * 记录命中牌面矩形的线条采样点数量，用于证明修复前线条在牌面之上、修复后在牌面之下。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] == null ? true : m[2]] : [a, true];
}));
const PHASE = String(argv.phase || 'before');
const ONLY = argv.only ? String(argv.only) : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const COMBOS = [
  { mode: '3v3', vp: [792, 323] },
  { mode: '5p', vp: [1280, 800] },
].filter((c) => !ONLY || (c.mode + '_' + c.vp.join('x')) === ONLY);

const combos = COMBOS.map((c) => Object.assign({ tag: c.mode + '_' + c.vp.join('x') }, c));

async function waitCondition(page, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const trans = Array.from(document.querySelectorAll('#aim-layer path.is-transient'));
      const lines = trans.filter((p) => {
        try { return p.getTotalLength() > 4; } catch (e) { return false; }
      });
      const cards = Array.from(document.querySelectorAll('#played-cards .played-card'));
      const z = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const v = parseInt(getComputedStyle(el).zIndex, 10);
        return isNaN(v) ? null : v;
      };
      const cardRects = cards.map((el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
      // 线条穿过中央牌面内部的采样点（视口坐标）：用于事后取色，判断线是否画在牌面之上。
      const crossPoints = [];
      let visualCross = 0;
      lines.forEach((p) => {
        let total = 0;
        try { total = p.getTotalLength(); } catch (e) { total = 0; }
        if (!total) return;
        let added = 0;
        for (let l = 0; l <= total && added < 8; l += 2) {
          const pt = p.getPointAtLength(l);
          for (const cr of cardRects) {
            if (pt.x > cr.l + 4 && pt.x < cr.r - 4 && pt.y > cr.t + 4 && pt.y < cr.b - 4) {
              crossPoints.push([Math.round(pt.x), Math.round(pt.y)]);
              visualCross++;
              added++;
              break;
            }
          }
        }
      });
      // 层级证据：在交叉点临时打开瞄准层命中测试，看最上层是线 path 还是中央牌。
      const layer = document.getElementById('aim-layer');
      const prevPE = layer.style.pointerEvents;
      layer.style.pointerEvents = 'stroke';
      const topAtCross = crossPoints.map((pt) => {
        const el = document.elementFromPoint(pt[0], pt[1]);
        if (!el) return 'null';
        if (el.closest && el.closest('#aim-layer')) return 'aim';
        if (el.closest && el.closest('#played-cards')) return 'card';
        return (el.className || el.tagName || '').toString().slice(0, 30);
      });
      layer.style.pointerEvents = prevPE;
      return {
        trans: lines.length,
        cards: cards.length,
        cardNames: cards.map((el) => (el.getAttribute('data-tip') || '').slice(0, 24)),
        cardRects: cardRects,
        lineRects: lines.map((p) => { const r = p.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }),
        crossPoints: crossPoints, visualCross: visualCross, topAtCross: topAtCross,
        z: { aim: z('#aim-layer'), center: z('#table-center'), played: z('#played-cards'), action: z('#action-bar') },
        over: !!(window.SGS_UI && SGS_UI._state().game && SGS_UI._state().game.over),
        screen: window.SGS_UI && SGS_UI._state().screen,
      };
    });
    if (st.trans >= 2 && st.cards >= 1 && st.visualCross > 0) return st;
    if (st.over) return null;
    await sleep(25);
  }
  return null;
}

async function sampleCardHits(page, st) {
  // 线条包围盒与中央牌矩形的重叠面积（近似「线压牌面」），并记录命中牌面的线条数。
  let hitLines = 0, overlap = 0;
  for (const lr of st.lineRects) {
    let hit = false;
    for (const cr of st.cardRects) {
      const w = Math.min(lr.r, cr.r) - Math.max(lr.l, cr.l);
      const h = Math.min(lr.b, cr.b) - Math.max(lr.t, cr.t);
      if (w > 0 && h > 0) { overlap += w * h; hit = true; }
    }
    if (hit) hitLines++;
  }
  return { hitLines, overlapArea: Math.round(overlap) };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio'],
  });
  const rows = [];
  try {
    for (const c of combos) {
      const page = await browser.newPage();
      await page.setViewport({ width: c.vp[0], height: c.vp[1], deviceScaleFactor: 1 });
      let found = null, usedSeed = null;
      const baseSeeds = [20261201, 7, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010, 1111, 1212, 1313, 1414, 1515, 1616];
      for (const seed of baseSeeds) {
        await page.goto(BASE + '?demo=1&mode=' + c.mode + '&pace=fast&seed=' + seed, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await page.waitForFunction(() => {
          const s = window.SGS_UI && SGS_UI._state();
          return s && s.screen === 'game' && s.game && s.game.started;
        }, { timeout: 15000 }).catch(() => {});
        found = await waitCondition(page, 45000);
        usedSeed = seed;
        if (found) break;
      }
      if (!found) {
        rows.push({ tag: c.tag, seed: usedSeed, captured: false, error: '未等到 AI 多目标线 + 中央展示牌同帧' });
        console.log('MISS', PHASE, c.tag, 'seed=' + usedSeed);
        await page.close();
        continue;
      }
      const hits = await sampleCardHits(page, found);
      await sleep(20);
      const file = path.join(OUT, 'r7_z3_' + PHASE + '_' + c.tag + '.jpg');
      const png = path.join(OUT, 'r7_z3_' + PHASE + '_' + c.tag + '.png');
      await page.screenshot({ path: png, type: 'png' });
      await page.screenshot({ path: file, type: 'jpeg', quality: 72 });
      rows.push({
        phase: PHASE, tag: c.tag, mode: c.mode, viewport: c.vp.join('x'), seed: usedSeed,
        captured: true, file: path.relative(ROOT, file), png: path.relative(ROOT, png),
        cards: found.cardNames, transLines: found.trans, cardHitLines: hits.hitLines,
        visualCross: found.visualCross, topAtCross: found.topAtCross,
        overlapArea: hits.overlapArea, crossPoints: found.crossPoints, z: found.z,
        expect: 'AI 多目标瞬时指示线经过中央展示牌区域；修复前线在牌面之上，修复后牌面在线之上',
      });
      console.log('SHOT', PHASE, c.tag, 'seed=' + usedSeed, 'lines=' + found.trans, 'cards=' + found.cards,
        'hitLines=' + hits.hitLines, 'z=' + JSON.stringify(found.z));
      await page.close();
    }
  } finally {
    await browser.close();
  }
  // 取色：线条穿过牌面的点，修复前应为橙色线色（R 高、B 低），修复后应为牌面本身的颜色。
  for (const row of rows) {
    if (!row.captured || !row.png || !row.crossPoints || !row.crossPoints.length) continue;
    const pts = row.crossPoints.slice(0, 12);
    try {
      const out = require('child_process').execFileSync('python3', [path.join(__dirname, 'png_probe.py'), 'sample', path.join(ROOT, row.png)].concat(pts.map((p) => p.join(',')), ['--box=3']), { encoding: 'utf8' });
      const rgbs = JSON.parse(out);
      row.samples = rgbs.map((rgb, i) => ({ point: pts[i], rgb: rgb.slice(0, 3) }));
      row.orangeSamples = row.samples.filter((x) => x.rgb[0] >= 150 && x.rgb[0] <= 250 && x.rgb[1] >= 60 && x.rgb[1] <= 190 && x.rgb[2] <= 100).length;
    } catch (e) {
      row.sampleError = String(e && e.message || e);
    }
  }
  const idx = path.join(OUT, 'r7_z3_index_' + PHASE + '.json');
  fs.writeFileSync(idx, JSON.stringify({ phase: PHASE, base: BASE, commit: (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })(), shotAt: new Date().toISOString(), records: rows }, null, 1));
  const merged = path.join(OUT, 'r7_z3_index.json');
  const all = [];
  for (const p of ['before', 'after']) {
    const f = path.join(OUT, 'r7_z3_index_' + p + '.json');
    if (!fs.existsSync(f)) continue;
    try { all.push(...(JSON.parse(fs.readFileSync(f, 'utf8')).records || [])); } catch (e) { /* ignore */ }
  }
  fs.writeFileSync(merged, JSON.stringify({ records: all }, null, 1));
  console.log('DONE', PHASE, rows.filter((r) => r.captured).length + '/' + rows.length, '->', idx);
})();
