#!/usr/bin/env node
/* 复核6 Y4：双将势力珠两档位置截图与断言；单将座位改前/改后逐像素 0 diff。
 *
 * 用法：
 *   node tools/finish_review6_beads.js --phase=after
 *   node tools/finish_review6_beads.js --phase=before --base=http://127.0.0.1:8898/
 *   node tools/finish_review6_beads.js --single --phase=after
 *   node tools/finish_review6_beads.js --compare-single
 *
 * 产物：out/ui/latest/r6_bead_<phase>_<mode>_<vp>.jpg
 *       out/ui/latest/r6_bead_single_<phase>_<vp>.png
 *       out/ui/latest/r6_bead_index_<phase>.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const PHASE = String(argv.phase || 'after');
const BASE = String(argv.base || process.env.BASE || 'http://127.0.0.1:8899/');
const SEED = Number(argv.seed || 20261201);
const VPS = [[1280, 576], [792, 323], [997, 448], [1376, 1032]];
const SINGLE_VPS = [[792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [720, 619], [1280, 800], [1376, 1032]];
const MODES = ['5p', '3v3'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function waitIdle(page, label) {
  const r = await idle.waitForIdle(page, 12000);
  if (!r.idle) throw new Error('等待空闲失败：' + label + ' residue=' + JSON.stringify(r.residue));
  return r;
}

async function waitHumanPlay(page) {
  const end = Date.now() + 120000;
  let last = null;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return { over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01), opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    last = st;
    if (st.over) throw new Error('对局结束');
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(150); continue; }
    if (st.type === 'play' && st.human) { if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return; await sleep(300); continue; }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(350); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(220); continue; }
    await sleep(350);
  }
  throw new Error('等待人类出牌超时：' + JSON.stringify(last));
}

async function startGame(page, mode, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ mode, seed, dual }) => {
    const m = document.querySelector('#seg-mode [data-mode="' + mode + '"]');
    if (m) m.click();
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (d && d.classList.contains('is-on') !== !!dual) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]');
    if (p) p.click();
    const n = Date.now; Date.now = () => seed;
    document.getElementById('btn-start').click();
    Date.now = n;
  }, { mode, seed: SEED, dual: !!dual });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req; }, { timeout: 20000 });
  for (let i = 0; i < 80; i++) {
    const done = await page.evaluate(() => {
      const s = SGS_UI._state(); const r = s.pending && s.pending.req;
      if (!r) return true;
      if (r.type === 'chooseGeneral') {
        const need = r.dualStep ? 1 : (r.dual ? 2 : 1);
        for (let k = 0; k < need; k++) {
          const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
          if (c) c.click();
        }
        const b = document.getElementById('btn-general-confirm');
        if (b && !b.disabled) b.click();
        return false;
      }
      const o = document.querySelectorAll('#modal-root .option-btn');
      if (o.length) { o[o.length - 1].click(); return false; }
      return true;
    });
    if (done) break;
    await sleep(320);
  }
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
  return page.evaluate(() => SGS_UI._state().game.seed);
}

/* 页面内：量双将势力珠位置、命中的重叠项，返回 issues。 */
function auditBeadsInPage() {
  const over = (a, b) => a && b && a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const out = { seats: [], issues: [], classes: {}, artOverlap: [] };
  const hp = document.getElementById('human-panel');
  const hpR = hp ? rect(hp) : null;
  const tb = document.querySelector('.topbar');
  const tbR = tb ? rect(tb) : null;
  document.querySelectorAll('#seats .seat.seat-dual').forEach((seat) => {
    const kd = seat.querySelector('.seat-kingdom');
    if (!kd) { out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠缺失'); return; }
    const kr = rect(kd);
    const cls = String(seat.className);
    const mode = /kd-below/.test(cls) ? 'below' : 'left';
    out.classes[mode] = (out.classes[mode] || 0) + 1;
    const rec = { seat: seat.dataset.seat, mode, cls, kd: [kr.left, kr.top, kr.width, kr.height].map((n) => Math.round(n)), hits: [] };
    const art = seat.querySelector('.seat-art');
    if (art) {
      const ar = rect(art);
      const ix = Math.min(kr.right, ar.right) - Math.max(kr.left, ar.left);
      const iy = Math.min(kr.bottom, ar.bottom) - Math.max(kr.top, ar.top);
      if (ix > 0.5 && iy > 0.5) {
        rec.artOverlap = [Math.round(ix), Math.round(iy)];
        // 骑边允许最多半个珠径；超过说明珠子压进了立绘。
        if (ix > kr.width / 2 + 2 || iy > kr.height / 2 + 2) rec.hits.push('art>' + Math.round(kr.width / 2 + 2));
        out.artOverlap.push({ seat: seat.dataset.seat, ix: Math.round(ix), iy: Math.round(iy), half: Math.round(kr.width / 2) });
      }
    }
    [['name', '.seat-name'], ['hand', '.seat-hand'], ['hp', '.seat-hp'], ['eq', '.seat-equip-list'], ['jd', '.seat-judges'], ['role', '.seat-role']].forEach(([n, sel]) => {
      const el = seat.querySelector(sel);
      if (!el) return;
      const r = rect(el);
      if (r.width < 1 || r.height < 1) return;
      if (n === 'role') return; // 身份珠在右侧，允许与势力珠同层不重叠；单独测重叠
      if (over(kr, r)) rec.hits.push(n);
    });
    if (hpR && over(kr, hpR)) rec.hits.push('human');
    if (tbR && over(kr, tbR)) rec.hits.push('topbar');
    if (kr.left < -1 || kr.top < -1 || kr.right > innerWidth + 1 || kr.bottom > innerHeight + 1) rec.hits.push('out');
    if (rec.hits.length) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠 ' + mode + ' 命中/越界：' + rec.hits.join(','));
    out.seats.push(rec);
  });
  const modes = Object.keys(out.classes);
  if (modes.length > 2) out.issues.push('双将势力珠位置超过两档：' + modes.join(','));
  return out;
}

async function capture(page, mode, vp) {
  const tag = mode + '_' + vp.join('x');
  const seed = await startGame(page, mode, true);
  await sleep(500);
  await waitIdle(page, 'bead ' + tag, null);
  const file = path.join(OUT, 'r6_bead_' + PHASE + '_' + tag + '.jpg');
  await page.mouse.move(2, 2);
  await idle.shot(page, file, { label: 'Y4 ' + PHASE + ' ' + tag, type: 'jpeg', quality: 70 });
  const st = await page.evaluate(auditBeadsInPage);
  st.viewport = tag; st.mode = mode; st.seed = seed; st.file = path.relative(ROOT, file);
  console.log('BEAD', PHASE, tag, JSON.stringify({ classes: st.classes, issues: st.issues.length, hits: st.seats.reduce((n, s) => n + (s.hits || []).length, 0) }));
  return st;
}

/* 单将整页 PNG：用于改前/改后座位区域逐像素对比。 */
async function captureSingle(page, vp) {
  const tag = vp.join('x');
  const seed = await startGame(page, '8p', false);
  await sleep(500);
  await waitIdle(page, 'single ' + tag, null);
  const file = path.join(OUT, 'r6_bead_single_' + PHASE + '_' + tag + '.png');
  await page.screenshot({ path: file, type: 'png', fullPage: false });
  const rects = await page.evaluate(() => [...document.querySelectorAll('#seats .seat')].map((s) => {
    const r = s.getBoundingClientRect();
    return { seat: s.dataset.seat, rect: [r.left, r.top, r.width, r.height].map((n) => Math.round(n)) };
  }));
  console.log('SINGLE', PHASE, tag, 'seats=' + rects.length, path.relative(ROOT, file));
  return { viewport: tag, seed, file: path.relative(ROOT, file), rects };
}

function compareSingle() {
  const py = `
import json, sys
from PIL import Image, ImageChops
idx = json.load(open(sys.argv[1]))
out = []
for row in idx:
    a = Image.open(row['before']).convert('RGB')
    b = Image.open(row['after']).convert('RGB')
    diffs = []
    for s in row['rects']:
        x, y, w, h = s['rect']
        ca = a.crop((x, y, x + w, y + h)); cb = b.crop((x, y, x + w, y + h))
        if ca.size != cb.size: diffs.append({'seat': s['seat'], 'error': 'size'}); continue
        d = ImageChops.difference(ca, cb)
        bbox = d.getbbox()
        n = sum(1 for p in d.getdata() if p != (0, 0, 0))
        diffs.append({'seat': s['seat'], 'diffPx': n, 'bbox': bbox})
    out.append({'viewport': row['viewport'], 'seats': diffs, 'pass': all(x.get('diffPx', 0) == 0 for x in diffs)})
print(json.dumps(out, ensure_ascii=False))
`;
  const before = JSON.parse(fs.readFileSync(path.join(OUT, 'r6_bead_index_single_before.json'), 'utf8'));
  const after = JSON.parse(fs.readFileSync(path.join(OUT, 'r6_bead_index_single_after.json'), 'utf8'));
  const rows = after.map((a, i) => ({ viewport: a.viewport, before: path.join(ROOT, before[i].file), after: path.join(ROOT, a.file), rects: a.rects }));
  const inFile = path.join(OUT, 'r6_bead_single_compare_in.json');
  fs.writeFileSync(inFile, JSON.stringify(rows, null, 1));
  const res = execFileSync('python3', ['-c', py, inFile], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const out = JSON.parse(res);
  fs.writeFileSync(path.join(OUT, 'r6_bead_single_compare.json'), JSON.stringify(out, null, 2));
  const bad = out.filter((x) => !x.pass);
  console.log('SINGLE_COMPARE', JSON.stringify({ viewports: out.length, pass: out.length - bad.length, fail: bad.length }));
  bad.forEach((x) => console.log('SINGLE_DIFF', JSON.stringify(x)));
  if (bad.length) process.exitCode = 1;
}

(async () => {
  if (argv['compare-single']) { compareSingle(); return; }
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 120000, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--force-device-scale-factor=1'] });
  const page = await browser.newPage();
  const single = !!argv.single;
  const found = [];
  for (const vp of (single ? SINGLE_VPS : VPS)) {
    await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1, isMobile: vp[0] < 800, hasTouch: vp[0] < 800 });
    if (single) { found.push(await captureSingle(page, vp)); continue; }
    for (const mode of MODES) found.push(await capture(page, mode, vp));
  }
  const out = path.join(OUT, 'r6_bead_index_' + (single ? 'single_' : '') + PHASE + '.json');
  fs.writeFileSync(out, JSON.stringify(found, null, 2));
  const issues = single ? [] : found.reduce((a, x) => a.concat(x.issues || []), []);
  console.log('BEAD_SUMMARY', JSON.stringify({ phase: PHASE, rows: found.length, issues: issues.length }));
  issues.slice(0, 60).forEach((x) => console.log('BEAD_FAIL', x));
  console.log('REPORT', path.relative(ROOT, out));
  await browser.close();
  if (!single && issues.length) process.exitCode = 1;
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(2); });
