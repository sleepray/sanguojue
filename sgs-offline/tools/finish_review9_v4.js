#!/usr/bin/env node
/* 复核9 V4：中央展示层叠 + 「判定」标签压牌名。
 *
 * 两个场景都用 8p 冻结演示（?nofx=1&demo=1&freeze=play&mode=8p&seed=2026），
 * 通过注入引擎日志走真实 UI 路径（不直接改 DOM）：
 *   judge : g.logs=[judge]  → #judge-overlay.is-on
 *   wugu  : g.logs=[wugu]   → #wugu-tray.is-on
 *   wuxie : 保留托盘，再 g.logs=[wuxie] → #reveal-box.is-on（真实共存：
 *           js/cards.js resolveWugu() 先亮出、再逐目标 isNullified()）
 *
 * 判据：
 *   - .judge-stamp 矩形与 .judge-name 文字矩形（Range 紧框）不相交；
 *   - .reveal-box 矩形不与 .wugu-head b（标题「五谷丰登」）及每张 .wc-name 文字矩形相交。
 *
 * 用法：
 *   node tools/finish_review9_v4.js --stage=before   # 改 CSS 前先拍/先量
 *   node tools/finish_review9_v4.js --stage=after    # 改 CSS 后复测
 *   node tools/finish_review9_v4.js --stage=after --vp=792x323
 *
 * 产物（out/ui/latest/）：
 *   r9_v4_<stage>_judge.jpg / r9_v4_<stage>_judge_zoom3x.png
 *   r9_v4_<stage>_wugu_wuxie_<vp>.jpg / r9_v4_<stage>_wugu_wuxie_<vp>_zoom3x.png
 *   r9_v4_<stage>_index.json
 *
 * layout_check 对照组（撤掉 V4 修复，必须报 P1）：
 *   .judge-stamp { top: auto !important; bottom: 6px !important; }
 *   #screen-game:has(.wugu-tray.is-on) .reveal-box.is-on {
 *     top: 63% !important; bottom: auto !important;
 *     transform: translate(-50%, -50%) scale(.85) !important;
 *   }
 *   @media (max-width: 1100px) and (orientation: landscape) and (max-height: 640px) {
 *     #screen-game:has(.wugu-tray.is-on) .reveal-box.is-on { top: 34% !important; }
 *   }
 * 实测：1600×900 与 792×323 注入后 hitTitle=true、判定标签 hit=true。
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
const VPS = [[792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [720, 619], [1280, 800], [1376, 1032], [1600, 900]];
const SHOT_VPS = ['1600x900', '792x323'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

async function openFrozenDemo(page) {
  await page.goto(BASE + '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForFunction(() => {
    if (typeof SGS_UI === 'undefined' || !SGS_UI._state) return false;
    const s = SGS_UI._state();
    return !!(s.game && s.game.started && document.querySelectorAll('#seats .seat').length === 7);
  }, { timeout: 40000, polling: 150 });
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return !!(s.pending && s.pending.req && s.pending.req.type === 'play');
  }, { timeout: 40000, polling: 150 });
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()));
  await sleep(250);
}

function measurePage(mode) {
  const R = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const textR = (el) => {
    if (!el) return null;
    const rg = document.createRange();
    rg.selectNodeContents(el);
    const r = rg.getBoundingClientRect();
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const hit = (a, b) => !!(a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5);
  const interArea = (a, b) => {
    if (!a || !b) return 0;
    const w = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l));
    const h = Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    return +(w * h).toFixed(2);
  };
  if (mode === 'judge') {
    const ov = document.getElementById('judge-overlay');
    const stamp = ov.querySelector('.judge-stamp');
    const name = document.getElementById('judge-name');
    const suit = ov.querySelector('.judge-suit');
    const sr = R(stamp), nr = R(name), nt = textR(name);
    return {
      on: ov.classList.contains('is-on'),
      card: R(document.getElementById('judge-card')),
      stamp: sr, nameBox: nr, nameText: nt, suit: R(suit),
      hitBox: hit(sr, nr), hitText: hit(sr, nt),
      interTextArea: interArea(sr, nt),
      nameFont: getComputedStyle(name).fontSize,
      stampFont: getComputedStyle(stamp).fontSize,
      overlay: R(ov),
    };
  }
  const tray = document.getElementById('wugu-tray');
  const rev = document.getElementById('reveal-box');
  const headText = textR(tray.querySelector('.wugu-head b'));
  const cards = Array.prototype.map.call(tray.querySelectorAll('.wugu-card'), (c) => ({
    card: R(c), name: textR(c.querySelector('.wc-name')), label: c.getAttribute('data-label'),
  }));
  const rr = R(rev);
  return {
    trayOn: tray.classList.contains('is-on'),
    revealOn: rev.classList.contains('is-on'),
    tray: R(tray), head: R(tray.querySelector('.wugu-head')), headText: headText,
    reveal: rr,
    cards: cards,
    hitTitle: hit(rr, headText),
    hitTitleArea: interArea(rr, headText),
    hitCards: cards.map((c) => hit(rr, c.name)),
    hitCardAreas: cards.map((c) => interArea(rr, c.name)),
    trayCss: { top: getComputedStyle(tray).top, bottom: getComputedStyle(tray).bottom },
    revealCss: { top: getComputedStyle(rev).top, bottom: getComputedStyle(rev).bottom, transform: getComputedStyle(rev).transform },
  };
}

async function injectJudge(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.logs = [];
    g.logs.push({ type: 'judge', text: '测试 判定（八卦阵）：【八卦阵】♥K' });
    SGS_UI.render(g);
  });
  await sleep(700);
}

async function injectWuguWuxie(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.logs = [];
    g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
    SGS_UI.render(g);
  });
  await sleep(400);
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
    g.logs = [];
    g.logs.push({ type: 'wuxie', text: '测试 使用【无懈可击】抵消了 【五谷丰登】' });
    SGS_UI.render(g);
  });
  await sleep(200);
}

async function zoom3x(png, outPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width * 3, im.height * 3), Image.LANCZOS).save(sys.argv[2])
`, png, outPng], { encoding: 'utf8' });
}

function clipOf(rects, vp, pad) {
  const u = rects.filter(Boolean).reduce((a, b) => ({
    l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b),
  }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
  const x = Math.max(0, Math.floor(u.l - pad)), y = Math.max(0, Math.floor(u.t - pad));
  return { x, y, width: Math.min(vp[0] - x, Math.ceil(u.r - u.l + pad * 2)), height: Math.min(vp[1] - y, Math.ceil(u.b - u.t + pad * 2)) };
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
  });
  const index = { stage: STAGE, generatedAt: new Date().toISOString(), judge: [], wuguWuxie: [], shots: {} };
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    const runVps = VPS.filter((v) => !argv.vp || argv.vp === v.join('x'));

    for (const vp of runVps) {
      const id = vp.join('x');
      const wantShot = !argv.vp || SHOT_VPS.indexOf(id) >= 0;

      /* 判定牌 */
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      await openFrozenDemo(page);
      await injectJudge(page);
      const jm = await page.evaluate(measurePage, 'judge');
      jm.vp = { w: vp[0], h: vp[1] };
      index.judge.push(jm);
      console.log('R9_V4 judge ' + id + ' on=' + jm.on + ' stamp=' + jm.stamp.l + ',' + jm.stamp.t + '→' + jm.stamp.r + ',' + jm.stamp.b +
        ' nameText=' + (jm.nameText && (jm.nameText.l + ',' + jm.nameText.t + '→' + jm.nameText.r + ',' + jm.nameText.b)) +
        ' hitText=' + jm.hitText + ' inter=' + jm.interTextArea + 'px²');
      if (wantShot) {
        const jpg = path.join(OUT, 'r9_v4_' + STAGE + '_judge_' + id + '.jpg');
        await page.screenshot({ path: jpg, type: 'jpeg', quality: 70 });
        const png = path.join(TMP, 'r9_v4_' + STAGE + '_judge.png');
        await page.screenshot({ path: png, type: 'png' });
        const cropPng = path.join(TMP, 'r9_v4_' + STAGE + '_judge_crop.png');
        const clip = clipOf([jm.stamp, jm.nameText], vp, 12);
        await page.screenshot({ path: cropPng, type: 'png', clip });
        await zoom3x(cropPng, path.join(OUT, 'r9_v4_' + STAGE + '_judge_' + id + '_zoom3x.png'));
        console.log('R9_V4_SHOT ' + rel(jpg) + ' + r9_v4_' + STAGE + '_judge_' + id + '_zoom3x.png clip=' + JSON.stringify(clip));
        index.shots[id] = index.shots[id] || {};
        index.shots[id].judge = rel(jpg);
        index.shots[id].judgeZoom = 'out/ui/latest/r9_v4_' + STAGE + '_judge_' + id + '_zoom3x.png';
      }

      /* 五谷托盘 + 无懈揭示（真实共存） */
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      await openFrozenDemo(page);
      await injectWuguWuxie(page);
      const wm = await page.evaluate(measurePage, 'wugu');
      wm.vp = { w: vp[0], h: vp[1] };
      index.wuguWuxie.push(wm);
      console.log('R9_V4 wuguWuxie ' + id + ' tray=' + wm.tray.l + ',' + wm.tray.t + '→' + wm.tray.r + ',' + wm.tray.b +
        ' reveal=' + wm.reveal.l + ',' + wm.reveal.t + '→' + wm.reveal.r + ',' + wm.reveal.b +
        ' hitTitle=' + wm.hitTitle + '(' + wm.hitTitleArea + 'px²) hitCards=' + JSON.stringify(wm.hitCards));
      if (wantShot) {
        const jpg = path.join(OUT, 'r9_v4_' + STAGE + '_wugu_wuxie_' + id + '.jpg');
        await page.screenshot({ path: jpg, type: 'jpeg', quality: 70 });
        const cropPng = path.join(TMP, 'r9_v4_' + STAGE + '_wugu_crop.png');
        const clip = clipOf([wm.headText, wm.reveal], vp, 12);
        await page.screenshot({ path: cropPng, type: 'png', clip });
        await zoom3x(cropPng, path.join(OUT, 'r9_v4_' + STAGE + '_wugu_wuxie_' + id + '_zoom3x.png'));
        console.log('R9_V4_SHOT ' + rel(jpg) + ' + r9_v4_' + STAGE + '_wugu_wuxie_' + id + '_zoom3x.png clip=' + JSON.stringify(clip));
        index.shots[id] = index.shots[id] || {};
        index.shots[id].wuguWuxie = rel(jpg);
        index.shots[id].wuguWuxieZoom = 'out/ui/latest/r9_v4_' + STAGE + '_wugu_wuxie_' + id + '_zoom3x.png';
      }
    }

    const idxFile = path.join(OUT, 'r9_v4_' + STAGE + '_index.json');
    fs.writeFileSync(idxFile, JSON.stringify(index, null, 1));
    console.log('R9_V4_INDEX ' + rel(idxFile));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('R9_V4_ERROR', e && e.stack || e); process.exit(1); });
