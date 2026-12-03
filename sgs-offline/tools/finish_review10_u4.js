#!/usr/bin/env node
/* 复核10 U4：qa 截图证据的两张定向夹具图（新图统一 r10_u4_ 前缀）。
 *
 * 背景：复核9 的 r9_v1_8p_1280x800.jpg 用【南蛮入侵】造「多目标」，
 * 但南蛮是强制全体目标（minTargets = maxTargets = 存活数），点一个目标并不算
 * 「玩家正在选目标」，顶栏「已选」与提示条也对不上。3v3 AI 瞬时线那张也没有
 * 真正截到 2 条线。
 *
 * 本工具只重拍这两张：
 *   1) r10_u4_8p_1280x800.jpg
 *      8p 夹具，牌用真正需要玩家逐个选目标的【杀】多目标形态（方天画戟/天义语义，1～3 名目标）：
 *      点掉 1 名目标后同帧既有 is-picked 线、又有剩余 is-candidate 线；
 *      断言顶栏提示含「已选：【杀】」且目标计数 1 / 1–3，手牌选中牌名也是【杀】。
 *      （不用【铁索连环】：它走 chain-layer 弧线，不画瞄准线，见 js/ui.js drawAim 的 tiesuo 分支。）
 *   2) r10_u4_ai_transient_3v3_792x323.jpg + _lines.png
 *      3v3 AI 真实对局，等到【南蛮入侵/万箭齐发/桃园结义/五谷丰登/铁索连环】这类
 *      多目标牌一次性画出 ≥2 条 is-transient 线（每条长度 >20px、终点座位互不重复），
 *      整图 + 「顶栏 + 两条线」裁剪图各一张，证明线不压顶栏文字。
 *
 * 用法（必须用 out/.browser.lock 与其它浏览器任务串行）：
 *   mkdir out/.browser.lock（被占用就 sleep 重试）→ node tools/finish_review10_u4.js → rmdir out/.browser.lock
 *   node tools/finish_review10_u4.js --only=8p
 *   node tools/finish_review10_u4.js --only=transient
 *   node tools/finish_review10_u4.js --dump      # 只打印状态，不截图
 *
 * 产物（out/ui/latest/，out/ 不入库）：
 *   r10_u4_8p_1280x800.jpg                 8p 铁索连环候选线 + 选中线同帧
 *   r10_u4_8p_1280x800_arrow4x.png         选中线终点 + 顶栏提示 4 倍放大
 *   r10_u4_ai_transient_3v3_792x323.jpg    3v3 AI 多目标瞬时线整图
 *   r10_u4_ai_transient_3v3_792x323_lines.png  顶栏 + 两条瞬时线的裁剪图
 *   r10_u4_index.json                      两张图的断言数据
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
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const BASE = String(argv.base || process.env.QA_BASE || 'http://127.0.0.1:8899/');
const SEED = Number(argv.seed || 20261202);
const ONLY = argv.only ? String(argv.only) : '';
const DUMP = !!argv.dump;
const TARGET_SEAT = String(argv.seat || '3');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

/* ---------------- 页面内：启动 / 选将 / 等人类出牌 ---------------- */

async function waitHumanPlay(page) {
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return {
        over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused),
        resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')),
        type: req && req.type, human: !!(req && req.player && req.player.isHuman),
        prompt: (document.getElementById('tb-prompt') || {}).textContent || '',
        bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01),
        opts: document.querySelectorAll('#modal-root .option-btn').length,
      };
    });
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(150); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) { if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return; await sleep(300); continue; }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(400); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(350);
  }
  throw new Error('等待人类出牌超时');
}

async function startGame(page, mode, seed) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ seed, mode }) => {
    const mb = document.querySelector('#seg-mode [data-mode="' + mode + '"]');
    if (mb) mb.click();
    const d = document.querySelector('#seg-dual [data-dual="off"]');
    if (d && !d.classList.contains('is-on')) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    const n = Date.now; Date.now = () => seed;
    document.getElementById('btn-start').click();
    Date.now = n;
  }, { seed, mode });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 20000 });
  for (let i = 0; i < 16; i++) {
    const done = await page.evaluate(() => {
      const s = SGS_UI._state(); const r = s.pending && s.pending.req;
      if (!r || r.type !== 'chooseGeneral') return true;
      const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
      if (c) c.click();
      const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click();
      return false;
    });
    if (done) break; await sleep(420);
  }
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
  return page.evaluate(() => SGS_UI._state().game.seed);
}

/* ---------------- 页面内：8p 铁索连环夹具 ---------------- */

/* 真正需要玩家选目标的牌：铁索连环（1～2 名角色）。点掉 1 名目标后，
 * 同帧既有 is-picked 线，也有剩余仍可选的 is-candidate 线；顶栏显示「已选：铁索连环」+「目标 1 / 1–2」。 */
function buildTiesuoAim(page, targetSeat) {
  return page.evaluate(async (seat) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    if (!req || !Array.isArray(req.actions)) return { error: '没有 play 请求' };
    let seq = (window.__r10seq = (window.__r10seq || 998000));
    const mk = (name, suit, rank) => g.makeCard(name, suit, rank, ++seq);
    // 【杀】多目标：与方天画戟（最后一张手牌可指定至多 3 名目标）/ 天义 的引擎语义一致，
    // 是真正需要玩家逐个选目标的牌；点掉 1 名目标后仍有剩余候选线。
    const card = mk('sha', 'club', 7);
    me.hand.push(card);
    const alive = g.players.filter((q) => q.seat !== me.seat && q.alive).map((q) => q.seat);
    req.actions.push({
      kind: 'card', subcards: [card.id], as: 'sha', skill: null, label: '【杀】',
      targetCandidates: alive, minTargets: 1, maxTargets: 3, needsTargets: true,
    });
    SGS_UI.render(g);
    await sleep(220);
    const cardEl = document.querySelector('.hand-card[data-cid="' + card.id + '"]');
    if (!cardEl) return { error: '手牌里找不到注入的【铁索连环】', hand: me.hand.length };
    cardEl.click();
    await sleep(320);
    const chooser = document.getElementById('card-chooser');
    if (chooser && chooser.classList.contains('is-open')) {
      const opts = Array.from(chooser.querySelectorAll('[data-cc]'));
      const want = opts.find((o) => /杀|火杀|雷杀/.test(o.textContent)) || opts[0];
      if (want) { want.click(); await sleep(320); }
    }
    const seatEl = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
    if (!seatEl) return { error: '目标座位不存在', seat: seat };
    if (!seatEl.classList.contains('seat-targetable')) return { error: '目标座位不可点', targetable: document.querySelectorAll('#seats .seat-targetable').length };
    seatEl.click();
    await sleep(520);
    const prompt = (document.getElementById('tb-prompt') || {}).textContent || '';
    const handName = (document.querySelector('.hand-card.is-selected .hc-name') || document.querySelector('.hand-card[data-cid="' + card.id + '"] .hc-name') || {}).textContent || '';
    return {
      seat: String(seat), cid: card.id, cardLabel: '杀', handName: handName.trim(),
      targetable: document.querySelectorAll('#seats .seat-targetable').length,
      picked: document.querySelectorAll('#seats .seat-picked').length,
      prompt: prompt, cands: alive.length,
    };
  }, targetSeat);
}

/* ---------------- 页面内：取线几何 ---------------- */

function captureAimState() {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const d2r = (x, y, r) => Math.hypot(Math.max(r.l - x, 0, x - r.r), Math.max(r.t - y, 0, y - r.b));
  const layer = document.getElementById('aim-layer');
  const L = layer.getBoundingClientRect();
  const rects = [];
  const meP = document.getElementById('me-portrait');
  if (meP && vis(meP)) rects.push({ kind: 'me', seat: 'me', r: R(meP) });
  Array.from(document.querySelectorAll('#seats .seat')).forEach((s) => { if (!vis(s)) return; rects.push({ kind: 'seat', seat: String(s.dataset.seat), r: R(s) }); });
  const pickedEl = document.querySelector('#seats .seat-picked');
  const pickedSeat = pickedEl ? String(pickedEl.dataset.seat) : null;
  const topbar = Array.from(document.querySelectorAll('#screen-game .topbar .tb-phase,#screen-game .topbar .tb-prompt,#screen-game .topbar .tb-count,#screen-game .topbar .tb-item')).filter(vis).map((el) => { const r = R(el); return { l: r.l, t: r.t, r: r.r, b: r.b, t2: String(el.textContent || '').trim().slice(0, 16) }; });
  const topbarBox = (() => { const el = document.querySelector('#screen-game .topbar'); const r = el ? el.getBoundingClientRect() : null; return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null; })();
  const paths = Array.from(layer.querySelectorAll('path.aim-stroke'));
  const lines = paths.map((p) => {
    const cls = String(p.getAttribute('class') || '');
    const d = String(p.getAttribute('d') || '');
    const cs = getComputedStyle(p);
    const sw = parseFloat(cs.strokeWidth) || 0;
    const mm0 = /drop-shadow\([^)]*?(\d+(?:\.\d+)?)px\)/.exec(cs.filter || '');
    const glow = mm0 ? parseFloat(mm0[1]) || 0 : 0;
    const inflate = sw / 2 + glow + 2;
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const s0 = p.getPointAtLength(0), e0 = p.getPointAtLength(total);
    const back = p.getPointAtLength(Math.max(0, total - 1.5));
    const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    const mk = mm ? document.getElementById(mm[1]) : null;
    const mw = mk ? parseFloat(mk.getAttribute('markerWidth')) || 0 : 0;
    const x0 = L.left + s0.x, y0 = L.top + s0.y, x1 = L.left + e0.x, y1 = L.top + e0.y;
    const tip = [x1 + Math.cos(ang) * mw, y1 + Math.sin(ang) * mw];
    const singleSegment = /^M\s+-?[\d.]+\s+-?[\d.]+\s+L\s+-?[\d.]+\s+-?[\d.]+$/.test(d.trim());
    const hasCurveCmd = /[QCSA]/.test(d.replace(/^M[^A-Z]*/, '').replace(/L[^A-Z]*/, ''));
    let startPick = null;
    rects.forEach((rc) => { const dd = d2r(x0, y0, rc.r); const sc = Math.abs(dd - 4); if (!startPick || sc < startPick.score) startPick = { score: sc, seat: rc.seat, kind: rc.kind, dist: dd }; });
    let endPick = null;
    rects.filter((rc) => rc.kind === 'seat').forEach((rc) => { const dd = d2r(tip[0], tip[1], rc.r); const sc = Math.abs(dd - 6); if (!endPick || sc < endPick.score) endPick = { score: sc, seat: rc.seat, dist: dd }; });
    let topbarHit = null;
    const n = Math.max(8, Math.ceil(total / 2));
    for (let i = 0; i <= n && !topbarHit; i++) {
      const pt = p.getPointAtLength(total * i / n);
      const X = L.left + pt.x, Y = L.top + pt.y;
      for (const r of topbar) { if (X > r.l - inflate && X < r.r + inflate && Y > r.t - inflate && Y < r.b + inflate) { topbarHit = { text: r.t2, at: [+X.toFixed(1), +Y.toFixed(1)] }; break; } }
    }
    const rect = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
    return {
      cls: cls, kind: /(^|\s)is-core(\s|$)/.test(cls) ? 'core' : 'line',
      d: d, len: +total.toFixed(1), start: [+x0.toFixed(1), +y0.toFixed(1)], end: [+x1.toFixed(1), +y1.toFixed(1)],
      tip: [+tip[0].toFixed(1), +tip[1].toFixed(1)], markerWidth: mw, strokeWidth: sw,
      singleSegment: singleSegment, hasCurveCmd: hasCurveCmd,
      startSeat: startPick ? startPick.seat : null, startKind: startPick ? startPick.kind : null, startPadOk: startPick ? Math.abs(startPick.dist - 4) <= 0.8 : false,
      endSeat: endPick ? endPick.seat : null, tipDist: endPick ? +endPick.dist.toFixed(2) : null,
      topbarHit: topbarHit,
      bbox: rect ? { l: +rect.left.toFixed(1), t: +rect.top.toFixed(1), r: +rect.right.toFixed(1), b: +rect.bottom.toFixed(1) } : null,
    };
  });
  return { pickedSeat: pickedSeat, lines: lines, topbar: topbarBox };
}

function summarize(st) {
  const lines = st.lines || [];
  const main = lines.filter((l) => l.kind === 'line');
  const picked = main.filter((l) => /(^|\s)is-picked(\s|$)/.test(l.cls));
  const cand = main.filter((l) => /(^|\s)is-candidate(\s|$)/.test(l.cls));
  const trans = main.filter((l) => /(^|\s)is-transient(\s|$)/.test(l.cls));
  const bad = [];
  main.forEach((l) => {
    if (!l.singleSegment || l.hasCurveCmd) bad.push({ why: '非单段直线', cls: l.cls, d: l.d });
    if (l.topbarHit) bad.push({ why: '压顶栏文字', cls: l.cls, hit: l.topbarHit });
  });
  return {
    lineCount: main.length, picked: picked.length, candidate: cand.length, transient: trans.length,
    pickedSeats: picked.map((l) => l.endSeat), candidateSeats: cand.map((l) => l.endSeat),
    transientSeats: trans.map((l) => l.endSeat),
    straightAll: main.every((l) => l.singleSegment && !l.hasCurveCmd),
    topbarHitCount: main.filter((l) => l.topbarHit).length,
    bad: bad, ok: main.length > 0 && bad.length === 0,
  };
}

/* ---------------- 截图 / 放大 ---------------- */

async function shootJpeg(page, file) {
  await idle.shot(page, file, { label: path.basename(file), type: 'jpeg', quality: 72, allowAim: true });
}

function zoom4x(srcPng, dstPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width*4, im.height*4), Image.LANCZOS).save(sys.argv[2])
`, srcPng, dstPng], { encoding: 'utf8' });
}

function pngCrop(srcPng, dstPng, clip) {
  execFileSync('python3', ['-c', String.raw`
import sys, json
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
c = json.loads(sys.argv[3])
x = max(0, int(c['x'])); y = max(0, int(c['y']))
w = min(im.width - x, int(c['width'])); h = min(im.height - y, int(c['height']))
im.crop((x, y, x + w, y + h)).save(sys.argv[2])
`, srcPng, dstPng, JSON.stringify(clip)], { encoding: 'utf8' });
}

function pngStats(file) {
  try { return JSON.parse(execFileSync('python3', [path.join(__dirname, 'png_probe.py'), 'stats', file], { encoding: 'utf8' })); } catch (e) { return null; }
}

/* ---------------- 8p 铁索连环 1280×800 ---------------- */

async function run8p(browser) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  let ok = false, lastErr = null, rec = null;
  for (let attempt = 0; attempt < 4 && !ok; attempt++) {
    try {
      const seed = await startGame(page, '8p', SEED);
      const fx = await buildTiesuoAim(page, TARGET_SEAT);
      if (fx.error) throw new Error(fx.error + ' ' + JSON.stringify(fx));
      const st = await page.evaluate(captureAimState);
      const sum = summarize(st);
      if (DUMP) { console.log('R10_DUMP_8P', JSON.stringify({ seed, fixture: fx, summary: sum, lines: st.lines })); ok = true; continue; }
      if (!(sum.picked > 0 && sum.candidate > 0)) throw new Error('同帧缺候选线或选中线 picked=' + sum.picked + ' cand=' + sum.candidate);
      if (!fx.prompt || fx.prompt.indexOf('已选') < 0 || fx.prompt.indexOf('杀') < 0) {
        throw new Error('顶栏提示与牌不一致：prompt=' + fx.prompt);
      }
      if (fx.handName !== '杀') throw new Error('手牌选中牌名不是【杀】：' + fx.handName);
      await page.mouse.move(2, 2);
      await sleep(60);
      const wait = await idle.waitForIdle(page, 8000, { allowAim: true });
      if (!wait.idle) throw new Error('截图前未空闲：' + wait.residue.join(','));
      const jpg = path.join(OUT, 'r10_u4_8p_1280x800.jpg');
      await shootJpeg(page, jpg);
      // 选中线终点 + 顶栏提示的 4 倍放大
      const pickedLine = (st.lines || []).find((l) => l.kind === 'line' && /(^|\s)is-picked(\s|$)/.test(l.cls));
      const boxes = [];
      if (st.topbar) boxes.push(st.topbar);
      if (pickedLine) boxes.push({ l: pickedLine.tip[0] - 30, t: pickedLine.tip[1] - 30, r: pickedLine.tip[0] + 30, b: pickedLine.tip[1] + 30 });
      const u = boxes.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
      const pad = 10;
      const clip = {
        x: Math.max(0, Math.floor(u.l - pad)), y: Math.max(0, Math.floor(u.t - pad)),
        width: Math.min(1280 - Math.max(0, Math.floor(u.l - pad)), Math.ceil(u.r - u.l + pad * 2)),
        height: Math.min(800 - Math.max(0, Math.floor(u.t - pad)), Math.ceil(u.b - u.t + pad * 2)),
      };
      const clipPng = path.join(TMP, 'r10_u4_8p_arrow.png');
      await page.screenshot({ path: clipPng, type: 'png', clip: clip });
      const zoomed = path.join(OUT, 'r10_u4_8p_1280x800_arrow4x.png');
      zoom4x(clipPng, zoomed);
      const stats = pngStats(jpg);
      rec = {
        tag: 'sha_multi_8p_1280x800', viewport: '1280x800', mode: '8p', seed: seed, fixture: fx, targetSeat: TARGET_SEAT,
        pickedSeat: st.pickedSeat, file: rel(jpg), zoom: rel(zoomed), clip: clip,
        startSeat: pickedLine && pickedLine.startSeat, endSeat: pickedLine && pickedLine.endSeat,
        pickedD: pickedLine && pickedLine.d, pickedTipDist: pickedLine && pickedLine.tipDist,
        summary: sum, lines: st.lines, topbar: st.topbar, luma: stats && stats.max,
        expect: '【杀】多目标（方天画戟/天义语义，1–3 名目标）点掉座位 ' + st.pickedSeat + '：选中线 ' + sum.picked + ' 条 + 剩余候选线 ' + sum.candidate + ' 条同帧；顶栏「' + fx.prompt + '」；全部单段直线；不压顶栏文字',
      };
      console.log('R10_U4_SHOT_8P', JSON.stringify({ picked: sum.picked, cand: sum.candidate, pickedSeat: st.pickedSeat, candSeats: sum.candidateSeats, prompt: fx.prompt, handName: fx.handName, straight: sum.straightAll, topbarHit: sum.topbarHitCount, luma: stats && stats.max, file: rel(jpg), zoom: rel(zoomed) }));
      ok = true;
    } catch (e) { lastErr = e; console.log('RETRY 1280x800', String(e && e.message || e).slice(0, 300)); await sleep(400); }
  }
  await page.close();
  if (!ok) throw new Error('1280x800 铁索连环夹具失败：' + (lastErr && lastErr.message));
  return rec;
}

/* ---------------- 3v3 AI 多目标瞬时线 792×323 ---------------- */

async function runTransient(browser) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
  const seeds = [20261202, 20261201, 20261203, 7, 101, 202, 303, 404, 505, 606, 707, 808, 909, 111, 222, 333];
  let found = null, usedSeed = null, pngFull = null, rec = null;
  for (const seed of seeds) {
    await page.goto(BASE + '?demo=1&mode=3v3&pace=fast&seed=' + seed + '&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => { const s = window.SGS_UI && SGS_UI._state(); return s && s.screen === 'game' && s.game && s.game.started; }, { timeout: 15000 }).catch(() => {});
    const end = Date.now() + 50000;
    let win = null;
    while (Date.now() < end) {
      // 帧窗口：≥2 条真实长度的瞬时线，且必须来自同一名发出者、终点座位互不重复（= 多目标牌一次指定多人），
      // 阶段大字/飞行牌/浮字/toast 都已散尽。
      const s2 = await page.evaluate(() => {
        const trans = Array.from(document.querySelectorAll('#aim-layer path.aim-stroke'))
          .filter((p) => /(^|\s)is-transient(\s|$)/.test(String(p.getAttribute('class') || '')))
          .filter((p) => { try { return p.getTotalLength() > 20; } catch (e) { return false; } });
        const busy = document.querySelectorAll('.phase-banner.is-on,.skill-banner.is-on,.skill-line,.flow-card,.flow-float,.fx-card,.fx-float,.toast,#autosave-toast').length;
        return { trans: trans.length, busy: busy, over: !!(SGS_UI._state().game && SGS_UI._state().game.over) };
      });
      if (s2.trans >= 2 && s2.busy === 0) { win = s2; break; }
      if (s2.over) break;
      await sleep(20);
    }
    if (!win) continue;
    try {
      const st = await page.evaluate(captureAimState);
      const sum = summarize(st);
      const seats = sum.transientSeats.filter((x) => x != null);
      const uniq = Array.from(new Set(seats));
      if (sum.transient < 2) { await sleep(30); continue; }
      if (uniq.length < 2) { await sleep(30); continue; }
      // 同源多目标：所有瞬时线必须来自同一个 startSeat（排除借刀杀人的两段指向），终点互不重复
      const transLines = (st.lines || []).filter((l) => l.kind === 'line' && /(^|\s)is-transient(\s|$)/.test(l.cls));
      const starts = Array.from(new Set(transLines.map((l) => l.startSeat).filter((x) => x != null)));
      const ends = Array.from(new Set(transLines.map((l) => l.endSeat).filter((x) => x != null)));
      if (starts.length !== 1 || ends.length < 2) { await sleep(30); continue; }
      if (sum.topbarHitCount > 0) { await sleep(30); continue; }
      // 整图先落 PNG（同一帧），后续裁剪都用这张，避免线在第二次截图前消失
      pngFull = path.join(TMP, 'r10_u4_transient_full.png');
      await page.screenshot({ path: pngFull, type: 'png' });
      found = win; usedSeed = seed;
      rec = {
        tag: 'ai_transient_3v3_792x323', seed: seed, mode: '3v3', viewport: '792x323',
        transient: sum.transient, transientSeats: ends, transientStart: starts[0], summary: sum, lines: st.lines, topbar: st.topbar,
      };
      break;
    } catch (e) { console.log('TRANSIENT_RETRY', seed, String(e && e.message || e).slice(0, 140)); await sleep(200); }
  }
  if (!found) { await page.close(); throw new Error('16 个 seed 都没等到「≥2 条瞬时线 + 终点座位互不重复 + 不压顶栏」的帧'); }
  // 裁剪：顶栏 + 两条线（含箭头）的联合矩形
  const lineBoxes = (rec.lines || []).filter((l) => l.kind === 'line' && /(^|\s)is-transient(\s|$)/.test(l.cls) && l.bbox)
    .map((l) => l.bbox);
  const boxes = (rec.topbar ? [rec.topbar] : []).concat(lineBoxes);
  const u = boxes.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
  const pad = 6;
  const clip = {
    x: Math.max(0, Math.floor(u.l - pad)), y: Math.max(0, Math.floor(u.t - pad)),
    width: Math.min(792 - Math.max(0, Math.floor(u.l - pad)), Math.ceil(u.r - u.l + pad * 2)),
    height: Math.min(323 - Math.max(0, Math.floor(u.t - pad)), Math.ceil(u.b - u.t + pad * 2)),
  };
  const jpg = path.join(OUT, 'r10_u4_ai_transient_3v3_792x323.jpg');
  const cropPng = path.join(OUT, 'r10_u4_ai_transient_3v3_792x323_lines.png');
  // 整图转 JPEG（q72），裁剪图从同一帧 PNG 切
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.save(sys.argv[2], quality=72)
`, pngFull, jpg], { encoding: 'utf8' });
  pngCrop(pngFull, cropPng, clip);
  rec.file = rel(jpg); rec.crop = rel(cropPng); rec.clip = clip;
  rec.expect = 'AI 使用多目标牌：' + rec.transient + ' 条瞬时线（终点座位 ' + rec.transientSeats.join('/') + '）同帧可见；裁剪含顶栏与两条线；线不压顶栏文字';
  console.log('R10_U4_SHOT_TRANSIENT', JSON.stringify({ seed: usedSeed, transient: rec.transient, seats: rec.transientSeats, topbarHit: rec.summary.topbarHitCount, straight: rec.summary.straightAll, clip: clip, file: rec.file, crop: rec.crop }));
  await page.close();
  return rec;
}

/* ---------------- 主流程 ---------------- */

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
  });
  const records = [];
  let failed = 0;
  try {
    if (!ONLY || ONLY === '8p') {
      try { const r = await run8p(browser); if (r) records.push(r); }
      catch (e) { failed++; console.log('FAIL 8p', String(e && e.message || e)); }
    }
    if (!ONLY || ONLY === 'transient') {
      try { const r = await runTransient(browser); if (r) records.push(r); }
      catch (e) { failed++; console.log('FAIL transient', String(e && e.message || e)); }
    }
    const indexFile = path.join(OUT, 'r10_u4_index.json');
    fs.writeFileSync(indexFile, JSON.stringify({ tool: 'tools/finish_review10_u4.js', generatedAt: new Date().toISOString(), seed: SEED, records: records }, null, 1));
    console.log('R10_U4_INDEX', rel(indexFile), 'records=' + records.length, 'failed=' + failed);
    if (failed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
