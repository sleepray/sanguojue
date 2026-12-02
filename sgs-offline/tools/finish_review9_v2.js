#!/usr/bin/env node
/* 复核9 V2：792×323 座位外挂装备栏第 4 行被玩家区上沿切掉。
 *
 * 夹具：8p 冻结演示（?nofx=1&demo=1&freeze=play&mode=8p&seed=2026），引擎停在首个
 * play 请求，外挂栏稳定可见。两种夹具：
 *   - all：所有座位都挂满 武器/防具/-1 马/+1 马（最坏情况，量 9 视口 + 1600×900）
 *   - one：只有座位 1 挂满 4 件（复刻复核8 的 qa_equip_strip_792.png，给截图用）
 *
 * 判据：每个座位 .seat-equip-list 矩形完整落在 #table 内（上/下沿都不超出），
 * 且与 #human-panel 矩形不相交。.table 是 overflow:hidden，所以超出下沿的像素
 * 就是肉眼看到的「被玩家区分隔线切掉」量。
 *
 * 用法：
 *   node tools/finish_review9_v2.js --stage=before   # 改 CSS 前先跑，拍 before + 基线索引
 *   node tools/finish_review9_v2.js --stage=after    # 改 CSS 后跑，拍 after + 复测索引
 *   node tools/finish_review9_v2.js --stage=after --vp=792x323
 *   node tools/finish_review9_v2.js --stage=after --measure-only
 *
 * 产物（out/ui/latest/）：
 *   r9_v2_before_792x323.jpg / r9_v2_before_792x323_rail3x.png
 *   r9_v2_after_792x323.jpg  / r9_v2_after_792x323_rail3x.png
 *   r9_v2_after_1600x900.jpg
 *   r9_v2_<stage>_index.json 每个视口每座位 rail/牌桌/玩家区矩形与相交标记
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const TMP = path.join(ROOT, 'out', 'tmp');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = String(process.env.QA_BASE || 'http://127.0.0.1:8899/');
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const STAGE = String(argv.stage || 'after');
if (STAGE !== 'before' && STAGE !== 'after') throw new Error('--stage 只能是 before / after');
const VPS = [[792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [720, 619], [1280, 800], [1376, 1032], [1600, 900]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

/* 页面内：矩形/相交/可见性 */
function pageMeasure() {
  const R = (el) => {
    const r = el.getBoundingClientRect();
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const inter = (a, b) => {
    if (!a || !b) return 0;
    const w = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l));
    const h = Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    return +(w * h).toFixed(2);
  };
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return r.width > 0.5 && r.height > 0.5 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
  };
  const tableEl = document.getElementById('table');
  const humanEl = document.getElementById('human-panel');
  const table = tableEl ? R(tableEl) : null;
  const human = humanEl ? R(humanEl) : null;
  const seats = [];
  document.querySelectorAll('#seats .seat').forEach((seat) => {
    const rail = seat.querySelector('.seat-equip-list');
    if (!rail || !vis(rail)) return;
    const rr = R(rail);
    const bars = Array.prototype.filter.call(rail.querySelectorAll('.eq-bar'), vis);
    const names = bars.map((b) => {
      const n = b.querySelector('.eq-name');
      return String((n || b).textContent || '').trim();
    });
    seats.push({
      seat: seat.dataset.seat,
      name: String((seat.querySelector('.seat-name') || {}).textContent || '').trim(),
      cls: seat.className,
      seatRect: R(seat),
      rail: rr,
      rows: bars.length,
      rowH: bars.map((b) => +b.getBoundingClientRect().height.toFixed(1)),
      rowW: bars.map((b) => +b.getBoundingClientRect().width.toFixed(1)),
      names: names,
      overTableTopPx: table ? +Math.max(0, table.t - rr.t).toFixed(2) : null,
      overTableBottomPx: table ? +Math.max(0, rr.b - table.b).toFixed(2) : null,
      intersectsHuman: human ? inter(rr, human) > 0.5 : false,
      humanInterArea: human ? inter(rr, human) : null,
      outViewport: rr.l < -0.5 || rr.t < -0.5 || rr.r > innerWidth + 0.5 || rr.b > innerHeight + 0.5,
    });
  });
  return {
    vp: { w: innerWidth, h: innerHeight },
    dpr: window.devicePixelRatio,
    table: table,
    human: human,
    seats: seats,
    seatCount: document.querySelectorAll('#seats .seat').length,
    railCount: seats.length,
  };
}

async function openFrozenDemo(page) {
  await page.goto(BASE + '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForFunction(() => {
    const hasUi = typeof SGS_UI !== 'undefined' && SGS_UI._state;
    if (!hasUi) return false;
    const s = SGS_UI._state();
    return !!(s.game && s.game.started && document.querySelectorAll('#seats .seat').length === 7);
  }, { timeout: 40000, polling: 150 });
  // 冻结在首个 play：等到 pending 真正出现，避免渲染在 AI 回合中间
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return !!(s.pending && s.pending.req && s.pending.req.type === 'play');
  }, { timeout: 40000, polling: 150 });
  await sleep(350);
}

/* 清空所有人装备，再给指定座位挂 4 件（武器/防具/-1马/+1马，与复核8 夹具一致） */
async function equipSeats(page, seatList) {
  return page.evaluate((seats) => {
    const g = SGS_UI._state().game;
    const defs = [
      ['weapon', 'qinglong', 'spade', 5],
      ['armor', 'bagua', 'club', 2],
      ['offhorse', 'chitu', 'heart', 5],
      ['defhorse', 'dilu', 'club', 5],
    ];
    let seq = 991000;
    g.players.forEach((p) => { p.equips = {}; });
    const done = [];
    seats.forEach((seat) => {
      const p = g.players.find((q) => String(q.seat) === String(seat));
      if (!p) return;
      p.equips = {};
      defs.forEach(([slot, name, suit, rank]) => {
        p.equips[slot] = g.makeCard(name, suit, rank, 'r9v2_' + seat + '_' + slot + '_' + (++seq));
      });
      done.push(String(seat));
    });
    SGS_UI.render(g);
    return done;
  }, seatList);
}

async function zoom3x(png, outPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width * 3, im.height * 3), Image.LANCZOS).save(sys.argv[2])
`, png, outPng], { encoding: 'utf8' });
}

function summarize(rec, label) {
  const bad = rec.seats.filter((s) => s.overTableTopPx > 0.5 || s.overTableBottomPx > 0.5 || s.intersectsHuman || s.outViewport);
  const rows = rec.seats.map((s) => 'seat' + s.seat + '(' + s.name + ')' + '[' + s.names.join('/') + '] r=' + s.rail.l + ',' + s.rail.t + '→' + s.rail.r + ',' + s.rail.b +
    ' vsTable=' + rec.table.t + '→' + rec.table.b + ' top+' + s.overTableTopPx + ' bottom+' + s.overTableBottomPx + (s.intersectsHuman ? ' HUMAN!' : '') + (s.outViewport ? ' OUTVP!' : ''));
  console.log('R9_V2 ' + label + ' ' + rec.vp.w + 'x' + rec.vp.h + ' table=' + rec.table.t + '→' + rec.table.b + ' human=' + rec.human.t + '→' + rec.human.b +
    ' rails=' + rec.railCount + ' bad=' + bad.length + (bad.length ? ' [' + bad.map((s) => 'seat' + s.seat).join(',') + ']' : ''));
  rows.forEach((r) => console.log('  ' + r));
  return bad;
}

async function measureViewport(page, vp) {
  await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  await openFrozenDemo(page);
  await equipSeats(page, ['1', '2', '3', '4', '5', '6', '7']);
  await sleep(450);
  const rec = await page.evaluate(pageMeasure);
  rec.fixture = 'all';
  return rec;
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
  });
  const index = { stage: STAGE, generatedAt: new Date().toISOString(), fixtures: {}, shots: {} };
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    const runVps = VPS.filter((v) => !argv.vp || argv.vp === v.join('x'));

    /* 1) 9 视口 + 1600×900：全座位挂满，量几何 */
    if (!argv['shots-only']) {
      index.fixtures.all = [];
      for (const vp of runVps) {
        const rec = await measureViewport(page, vp);
        index.fixtures.all.push(rec);
        const bad = summarize(rec, STAGE + '/all');
        if (bad.length) {
          bad.forEach((s) => {
            if (s.overTableBottomPx > 0.5) console.log('R9_V2_FAIL seat' + s.seat + ' 下沿超出牌桌 ' + s.overTableBottomPx + 'px（被玩家区切掉的量）');
            if (s.overTableTopPx > 0.5) console.log('R9_V2_FAIL seat' + s.seat + ' 上沿超出牌桌 ' + s.overTableTopPx + 'px');
            if (s.intersectsHuman) console.log('R9_V2_FAIL seat' + s.seat + ' 与玩家区矩形相交 ' + s.humanInterArea + 'px²');
            if (s.outViewport) console.log('R9_V2_FAIL seat' + s.seat + ' 越出视口');
          });
        }
      }
    }

    /* 2) 截图夹具：只有座位 1 挂 4 件（复刻问题截图） */
    const shotVps = [[792, 323]];
    if (STAGE === 'after') shotVps.push([1600, 900]);
    index.fixtures.screenshot = [];
    for (const vp of shotVps) {
      if (argv.vp && argv.vp !== vp.join('x')) continue;
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      await openFrozenDemo(page);
      await equipSeats(page, ['1']);
      await sleep(500);
      await page.mouse.move(2, 2);
      const rec = await page.evaluate(pageMeasure);
      rec.fixture = 'one:1';
      const id = vp.join('x');
      const prefix = 'r9_v2_' + STAGE + '_' + id;
      const wait = await idle.waitForIdle(page, 8000);
      if (!wait.idle) console.log('R9_V2_IDLE_WARN ' + id + ' ' + wait.residue.join(','));
      const jpg = path.join(OUT, prefix + '.jpg');
      await idle.shot(page, jpg, { label: 'V2 ' + STAGE + ' ' + id, type: 'jpeg', quality: 70 });
      console.log('R9_V2_SHOT ' + rel(jpg));
      index.shots[id] = { jpg: rel(jpg) };
      if (vp[0] === 792) {
        const seat1 = rec.seats.find((s) => s.seat === '1') || rec.seats[0];
        if (seat1) {
          const rr = seat1.rail;
          const pad = 10;
          const clip = {
            x: Math.max(0, Math.floor(rr.l - pad)),
            y: Math.max(0, Math.floor(rr.t - pad)),
          };
          clip.width = Math.min(vp[0] - clip.x, Math.ceil(rr.w + pad * 2 + 18));
          clip.height = Math.min(vp[1] - clip.y, Math.ceil(rr.h + pad * 2 + 26));
          const clipPng = path.join(TMP, 'r9_v2_' + STAGE + '_792_rail.png');
          await page.screenshot({ path: clipPng, type: 'png', clip });
          const zoomPng = path.join(OUT, prefix + '_rail3x.png');
          await zoom3x(clipPng, zoomPng);
          console.log('R9_V2_SHOT ' + rel(zoomPng) + ' clip=' + JSON.stringify(clip));
          index.shots[id].rail3x = rel(zoomPng);
          index.shots[id].clip = clip;
          index.shots[id].seat1 = seat1;
        }
      }
      index.fixtures.screenshot.push(rec);
      summarize(rec, STAGE + '/one:1');
    }

    const idxFile = path.join(OUT, 'r9_v2_' + STAGE + '_index.json');
    fs.writeFileSync(idxFile, JSON.stringify(index, null, 1));
    console.log('R9_V2_INDEX ' + rel(idxFile));
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('R9_V2_ERROR', e && e.stack || e); process.exit(1); });
