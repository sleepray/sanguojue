#!/usr/bin/env node
/* 复核9 V1：瞄准线「一律直线」的取证与性能工具。
 *
 * 用户 2026-12-02 决定：目标线一律直线，允许直接压过其他元素。复核5～8 为避让加的
 * 弧线、终点多候选、绕行（bend=999）、顶栏钳制全部删除。本工具只按新口径取证：
 *   1) 每条 #aim-layer 线 path 必须是单段直线（d 只有 M + L，没有 Q/C/S/A）；
 *   2) 方向 = 起点座位矩形中心 → 目标座位矩形中心（角度误差 ≤1°）；
 *   3) 起点在起点矩形外沿外 4px、箭头尖在目标座位 DOM 矩形外沿外 6px；
 *   4) 线不压顶栏文字（.tb-phase/.tb-prompt/.tb-count/.tb-item，膨胀 2px）。
 *
 * 用法（所有 puppeteer 命令必须走 /tmp/sgs_browser_lane.sh 串行）：
 *   node tools/finish_review9_v1.js --perf --phase=before   # 改 ui.js 之前先测
 *   node tools/finish_review9_v1.js --perf --phase=after    # 改完再测
 *   node tools/finish_review9_v1.js                         # 9 张截图 + 索引
 *   node tools/finish_review9_v1.js --only=switch|8p|transient --vp=792x323
 *   node tools/finish_review9_v1.js --dump                  # 只打印状态，不截图
 *
 * 产物（out/ui/latest/，不入库）：
 *   r9_v1_<vp>.jpg                   5p 四标签夹具整图（792x323 / 915x412 / 997x448）
 *   r9_v1_<vp>_arrow4x.png           箭头 + 目标装备标签区域 4 倍放大
 *   r9_v1_8p_1280x800.jpg            8p 多目标锦囊：候选线 + 选中线同帧
 *   r9_v1_ai_transient_3v3_792x323.jpg       AI 多目标瞬时线
 *   r9_v1_ai_transient_3v3_792x323_topbar3x.png  顶栏附近 3 倍放大
 *   r9_v1_index.json                 每条线的 d、是否单段直线、tip 距离、起止座位、是否压顶栏
 *   r9_v1_perf_before.json / r9_v1_perf_after.json  50 次 drawAim 的中位数 + 最大值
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
const DUMP = !!argv.dump;
const PERF = !!argv.perf;
const PHASE = String(argv.phase || 'after');
const ONLY = argv.only ? String(argv.only) : '';
const TARGET_SEAT = String(argv.seat || '3');
const VPS = [[792, 323], [915, 412], [997, 448]].filter((v) => !argv.vp || argv.vp === v.join('x'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const AIM_START_PAD = 4, AIM_END_PAD = 6;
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

/* ---------------- 页面内：夹具 ---------------- */

/* 四标签夹具（沿用 finish_review8_x2）：5p 目标座位挂 青釭剑/仁王盾/赤兔/的卢，
 * 候选扩到全部存活，点目标选中，画 picked + 其余候选线。 */
function buildSwitchAim(page, targetSeat) {
  return page.evaluate(async (seat) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    if (!req || !Array.isArray(req.actions)) return { error: '没有 play 请求' };
    let seq = (window.__r9seq = (window.__r9seq || 998000));
    const mk = (name, suit, rank) => g.makeCard(name, suit, rank, ++seq);
    const sha = mk('sha', 'club', 7);
    me.hand.push(sha);
    const alive = g.players.filter((q) => q.seat !== me.seat && q.alive);
    req.actions.push({ kind: 'card', subcards: [sha.id], as: 'sha', skill: null, label: '【杀】', targetCandidates: alive.map((q) => q.seat), minTargets: 1, maxTargets: 1, needsTargets: true });
    const tp = g.players.find((q) => String(q.seat) === String(seat));
    if (!tp || !tp.alive) return { error: '目标座位不存在/已阵亡', seat: seat };
    tp.equips = tp.equips || {};
    tp.equips.weapon = mk('qinggang', 'spade', 6);
    tp.equips.armor = mk('renwang', 'club', 2);
    tp.equips.offhorse = mk('chitu', 'heart', 5);
    tp.equips.defhorse = mk('dilu', 'club', 5);
    SGS_UI.render(g);
    await sleep(200);
    const cardEl = document.querySelector('.hand-card[data-cid="' + sha.id + '"]');
    if (!cardEl) return { error: '手牌里找不到注入的【杀】', hand: me.hand.length };
    cardEl.click();
    await sleep(280);
    const chooser = document.getElementById('card-chooser');
    if (chooser && chooser.classList.contains('is-open')) {
      const opts = Array.from(chooser.querySelectorAll('[data-cc]'));
      const want = opts.find((o) => /杀|火杀|雷杀/.test(o.textContent)) || opts[0];
      if (want) { want.click(); await sleep(300); }
    }
    const seatEl = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
    if (!seatEl || !seatEl.classList.contains('seat-targetable')) {
      return { error: '目标座位不可点', seat: seat, targetable: document.querySelectorAll('#seats .seat-targetable').length };
    }
    seatEl.click();
    await sleep(460);
    return { seat: String(seat), eqClass: seatEl.className, targetable: document.querySelectorAll('#seats .seat-targetable').length };
  }, targetSeat);
}

/* 8p 多目标锦囊夹具：注入真实【南蛮入侵】语义（目标 = 其余全部存活），点 1 个目标，
 * 同帧既有 picked 线又有仍可选的候选线。 */
function buildMultiAim(page, targetSeat) {
  return page.evaluate(async (seat) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    if (!req || !Array.isArray(req.actions)) return { error: '没有 play 请求' };
    let seq = (window.__r9seq = (window.__r9seq || 997000));
    const mk = (name, suit, rank) => g.makeCard(name, suit, rank, ++seq);
    const card = mk('nanman', 'spade', 7);
    me.hand.push(card);
    const alive = g.players.filter((q) => q.seat !== me.seat && q.alive).map((q) => q.seat);
    req.actions.push({ kind: 'card', subcards: [card.id], as: 'nanman', skill: null, label: '【南蛮入侵】', targetCandidates: alive, minTargets: alive.length, maxTargets: alive.length, needsTargets: true });
    SGS_UI.render(g);
    await sleep(220);
    const cardEl = document.querySelector('.hand-card[data-cid="' + card.id + '"]');
    if (!cardEl) return { error: '手牌里找不到注入的【南蛮入侵】', hand: me.hand.length };
    cardEl.click();
    await sleep(300);
    const chooser = document.getElementById('card-chooser');
    if (chooser && chooser.classList.contains('is-open')) {
      const opts = Array.from(chooser.querySelectorAll('[data-cc]'));
      const want = opts.find((o) => /南蛮/.test(o.textContent)) || opts[0];
      if (want) { want.click(); await sleep(320); }
    }
    const seatEl = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
    if (!seatEl) return { error: '目标座位不存在', seat: seat };
    if (!seatEl.classList.contains('seat-targetable')) return { error: '目标座位不可点', targetable: document.querySelectorAll('#seats .seat-targetable').length };
    seatEl.click();
    await sleep(480);
    return { seat: String(seat), targetable: document.querySelectorAll('#seats .seat-targetable').length, cands: alive.length };
  }, targetSeat);
}

/* ---------------- 页面内：取线几何 + 断言 ---------------- */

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
  const topbar = Array.from(document.querySelectorAll('#screen-game .topbar .tb-phase,#screen-game .topbar .tb-prompt,#screen-game .topbar .tb-count,#screen-game .topbar .tb-item')).filter(vis).map((el) => { const r = R(el); return { l: r.l, t: r.t, r: r.r, b: r.b, t2: String(el.textContent || '').trim().slice(0, 12) }; });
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
    // 起点座位：起点外沿外 4px 的那块矩形。
    let startPick = null;
    rects.forEach((rc) => { const dd = d2r(x0, y0, rc.r); const sc = Math.abs(dd - 4); if (!startPick || sc < startPick.score) startPick = { score: sc, seat: rc.seat, kind: rc.kind, dist: dd }; });
    // 终点座位：箭头尖外沿外 6px 的那块座位。
    let endPick = null;
    rects.filter((rc) => rc.kind === 'seat').forEach((rc) => { const dd = d2r(tip[0], tip[1], rc.r); const sc = Math.abs(dd - 6); if (!endPick || sc < endPick.score) endPick = { score: sc, seat: rc.seat, dist: dd }; });
    let angleErr = null;
    if (startPick && endPick) {
      const a = rects.find((r) => r.seat === startPick.seat).r;
      const b = rects.find((r) => r.seat === endPick.seat).r;
      const aa = Math.atan2((b.t + b.b) / 2 - (a.t + a.b) / 2, (b.l + b.r) / 2 - (a.l + a.r) / 2);
      const bb = Math.atan2(y1 - y0, x1 - x0);
      let dd = Math.abs(aa - bb) * 180 / Math.PI; if (dd > 180) dd = 360 - dd;
      angleErr = +dd.toFixed(2);
    }
    // 是否压顶栏文字（膨胀 2px 已在线宽/发光里）。
    let topbarHit = null;
    const n = Math.max(8, Math.ceil(total / 2));
    for (let i = 0; i <= n && !topbarHit; i++) {
      const pt = p.getPointAtLength(total * i / n);
      const X = L.left + pt.x, Y = L.top + pt.y;
      for (const r of topbar) { if (X > r.l - inflate && X < r.r + inflate && Y > r.t - inflate && Y < r.b + inflate) { topbarHit = { text: r.t2, at: [+X.toFixed(1), +Y.toFixed(1)] }; break; } }
    }
    return {
      cls: cls, kind: /(^|\s)is-core(\s|$)/.test(cls) ? 'core' : 'line',
      d: d, len: +total.toFixed(1), start: [+x0.toFixed(1), +y0.toFixed(1)], end: [+x1.toFixed(1), +y1.toFixed(1)],
      tip: [+tip[0].toFixed(1), +tip[1].toFixed(1)], markerWidth: mw, strokeWidth: sw, inflate: +inflate.toFixed(1),
      singleSegment: singleSegment, hasCurveCmd: hasCurveCmd,
      startSeat: startPick ? startPick.seat : null, startKind: startPick ? startPick.kind : null, startPadOk: startPick ? Math.abs(startPick.dist - 4) <= 0.8 : false,
      endSeat: endPick ? endPick.seat : null, tipDist: endPick ? +endPick.dist.toFixed(2) : null, angleErrDeg: angleErr,
      topbarHit: topbarHit,
    };
  });
  const stats = (typeof SGS_UI._aimStats === 'function') ? SGS_UI._aimStats() : null;
  return {
    pickedSeat: pickedSeat, lines: lines,
    stats: stats ? { drawn: stats.drawn, skippedNear: stats.skippedNear, drawSeq: stats.drawSeq } : null,
    geom: (typeof SGS_UI._aimGeom === 'function') ? SGS_UI._aimGeom() : null,
  };
}

/* ---------------- 断言汇总 ---------------- */

function summarize(st, opts) {
  const o = opts || {};
  const lines = st.lines || [];
  const main = lines.filter((l) => l.kind === 'line');
  // 「贴太近」的近距线：线 path 保留长度 ≤8.5px（可见段 = 距离 − 箭头长度），
  // 按任务口径允许「只画箭头或很短的线」，因此只断言直线与方向，不断言 tip 6px。
  const isNear = (l) => l.len <= 8.5;
  const bad = [];
  main.forEach((l) => {
    if (!l.singleSegment || l.hasCurveCmd) bad.push({ why: '非单段直线', cls: l.cls, d: l.d });
    if (l.angleErrDeg == null || l.angleErrDeg > 1) bad.push({ why: '方向偏离座位中心连线', cls: l.cls, angleErrDeg: l.angleErrDeg });
    if (!isNear(l) && (l.tipDist == null || l.tipDist < 5.4 || l.tipDist > 6.6)) bad.push({ why: '箭头尖离目标外沿不是 6px', cls: l.cls, tipDist: l.tipDist, endSeat: l.endSeat });
    if (!l.startPadOk && l.kind === 'line') bad.push({ why: '起点不在起点矩形外沿外 4px', cls: l.cls, startSeat: l.startSeat, start: l.start });
    if (l.topbarHit) bad.push({ why: '压顶栏文字', cls: l.cls, hit: l.topbarHit });
  });
  const picked = main.filter((l) => /(^|\s)is-picked(\s|$)/.test(l.cls));
  const cand = main.filter((l) => /(^|\s)is-candidate(\s|$)/.test(l.cls));
  const hover = main.filter((l) => /(^|\s)is-hover(\s|$)/.test(l.cls));
  const trans = main.filter((l) => /(^|\s)is-transient(\s|$)/.test(l.cls));
  const near = main.filter(isNear);
  return {
    lineCount: main.length, coreCount: lines.length - main.length,
    picked: picked.length, candidate: cand.length, hover: hover.length, transient: trans.length,
    pickedSeats: picked.map((l) => l.endSeat), pickedStart: picked.map((l) => l.startSeat),
    tipDist: main.filter((l) => !isNear(l)).map((l) => l.tipDist), angleErrDeg: main.map((l) => l.angleErrDeg),
    nearCount: near.length, nearSeats: near.map((l) => l.endSeat),
    skippedNearStat: st.stats ? st.stats.skippedNear : null,
    straightAll: main.every((l) => l.singleSegment && !l.hasCurveCmd),
    topbarHitCount: main.filter((l) => l.topbarHit).length,
    bad: bad, ok: main.length > 0 && bad.length === 0,
    expectSeats: o.expectSeats || null,
  };
}

/* ---------------- 截图 ---------------- */

async function shootJpeg(page, file) {
  const png = path.join(TMP, path.basename(file).replace(/\.jpg$/, '.png'));
  await idle.shot(page, file, { label: path.basename(file), type: 'jpeg', quality: 72, allowAim: true });
  await page.screenshot({ path: png, type: 'png' });
  return png;
}

function zoom4x(srcPng, dstPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width*4, im.height*4), Image.LANCZOS).save(sys.argv[2])
`, srcPng, dstPng], { encoding: 'utf8' });
}

function zoom3x(srcPng, dstPng) {
  execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width*3, im.height*3), Image.LANCZOS).save(sys.argv[2])
`, srcPng, dstPng], { encoding: 'utf8' });
}

/* ---------------- 性能：8p 792x323 悬停候选目标，50 次 drawAim ---------------- */

async function perfMeasure(page) {
  return page.evaluate(() => {
    const t = [];
    for (let i = 0; i < 5; i++) SGS_UI._redrawAim();          // 预热，排除首帧布局
    const batches = [];
    for (let b = 0; b < 3; b++) {
      const one = [];
      for (let i = 0; i < 50; i++) {
        const t0 = performance.now();
        SGS_UI._redrawAim();
        one.push(performance.now() - t0);
      }
      const s = one.slice().sort((x, y) => x - y);
      const med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
      batches.push({ median: +med.toFixed(3), max: +s[s.length - 1].toFixed(3), min: +s[0].toFixed(3), p90: +s[Math.floor(s.length * 0.9)].toFixed(3) });
      t.push(...one);
    }
    const all = t.slice().sort((x, y) => x - y);
    const medAll = all.length % 2 ? all[(all.length - 1) / 2] : (all[all.length / 2 - 1] + all[all.length / 2]) / 2;
    const lines = document.querySelectorAll('#aim-layer path.aim-stroke').length;
    return {
      batches: batches, n: t.length,
      median: +medAll.toFixed(3), max: +all[all.length - 1].toFixed(3), min: +all[0].toFixed(3),
      lines: lines, nodes: document.querySelectorAll('#aim-layer > *').length,
    };
  });
}

async function runPerf(browser) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
  const seed = await startGame(page, '8p', SEED);
  const fx = await buildSwitchAim(page, TARGET_SEAT);
  if (fx.error) throw new Error(fx.error);
  // 悬停一个候选目标，制造 hover 线（最重的一帧：候选 + 选中 + hover）。
  const seatBox = await page.evaluate(() => {
    const me = SGS_UI._state().game.humanSeat;
    const el = Array.from(document.querySelectorAll('#seats .seat')).find((s) => s.classList.contains('seat-targetable') && s.dataset.seat !== String(me) && !s.classList.contains('seat-picked'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, seat: el.dataset.seat };
  });
  if (seatBox) { await page.mouse.move(seatBox.x, seatBox.y); await sleep(120); }
  const st = await page.evaluate(captureAimState);
  const sum = summarize(st);
  const perf = await perfMeasure(page);
  await page.close();
  return { phase: PHASE, viewport: '792x323', mode: '8p', seed, hoverSeat: seatBox && seatBox.seat, lines: perf.lines, perf, summary: { lineCount: sum.lineCount, picked: sum.picked, candidate: sum.candidate, hover: sum.hover, straightAll: sum.straightAll, bad: sum.bad.length } };
}

/* ---------------- AI 多目标瞬时线（demo 自动对局） ---------------- */

async function runTransient(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
  const seeds = [20261202, 20261201, 7, 101, 202, 303, 404, 505, 606, 707, 808, 909];
  let found = null, usedSeed = null, jpg = null, st = null, sum = null;
  for (const seed of seeds) {
    await page.goto(BASE + '?demo=1&mode=3v3&pace=fast&seed=' + seed + '&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => { const s = window.SGS_UI && SGS_UI._state(); return s && s.screen === 'game' && s.game && s.game.started; }, { timeout: 15000 }).catch(() => {});
    const end = Date.now() + 45000;
    let win = null;
    while (Date.now() < end) {
      // 取帧窗口：≥2 条瞬时线在场，且阶段大字 / 飞行牌 / 浮字 / toast 都已散尽（满足截图「空闲」口径）。
      const s2 = await page.evaluate(() => {
        const trans = Array.from(document.querySelectorAll('#aim-layer path.aim-stroke')).filter((p) => /(^|\s)is-transient(\s|$)/.test(String(p.getAttribute('class') || '')));
        const usable = trans.filter((p) => { try { return p.getTotalLength() > 4; } catch (e) { return false; } });
        const busy = document.querySelectorAll('.phase-banner.is-on,.skill-banner.is-on,.skill-line,.flow-card,.flow-float,.fx-card,.fx-float,.toast,#autosave-toast').length;
        return { trans: usable.length, busy: busy, over: !!(SGS_UI._state().game && SGS_UI._state().game.over) };
      });
      if (s2.trans >= 2 && s2.busy === 0) { win = s2; break; }
      if (s2.over) break;
      await sleep(20);
    }
    if (!win) continue;
    try {
      const now = await page.evaluate(captureAimState);
      const sumNow = summarize(now);
      if (sumNow.transient < 2) { await sleep(30); continue; }
      const f = path.join(OUT, 'r9_v1_ai_transient_3v3_792x323.jpg');
      await shootJpeg(page, f);
      found = win; usedSeed = seed; jpg = f; st = now; sum = sumNow;
      break;
    } catch (e) { console.log('TRANSIENT_SHOT_RETRY', seed, String(e && e.message || e).slice(0, 140)); await sleep(200); }
  }
  if (!found) { await page.close(); return { tag: 'ai_transient_3v3_792x323', captured: false, error: '未等到 AI 多目标瞬时线（或始终有其它特效，凑不到空闲帧）' }; }
  const tb = await page.evaluate(() => { const el = document.querySelector('#screen-game .topbar'); const r = el ? el.getBoundingClientRect() : null; return r ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null; });
  const clip = tb ? { x: 0, y: Math.max(0, Math.floor(tb.t - 4)), width: 792, height: Math.min(323 - Math.max(0, Math.floor(tb.t - 4)), Math.ceil(tb.b - tb.t + 46)) } : { x: 0, y: 0, width: 792, height: 120 };
  const clipPng = path.join(TMP, 'r9_v1_transient_topbar.png');
  await page.screenshot({ path: clipPng, type: 'png', clip });
  const zoomed = path.join(OUT, 'r9_v1_ai_transient_3v3_792x323_topbar3x.png');
  zoom3x(clipPng, zoomed);
  await page.close();
  return {
    tag: 'ai_transient_3v3_792x323', captured: true, seed: usedSeed, mode: '3v3', viewport: '792x323',
    file: rel(jpg), zoom: rel(zoomed),
    startSeats: st.lines.filter((l) => l.kind === 'line').map((l) => l.startSeat),
    endSeats: st.lines.filter((l) => l.kind === 'line').map((l) => l.endSeat),
    lines: st.lines, stats: st.stats, summary: sum, topbar: tb, clip: clip,
  };
}

/* ---------------- 对照组：证明两个测试开关能让新断言报错 ---------------- */

async function runControl(browser, kind) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  if (kind === 'curve') {
    await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => { window.__AIM_FORCE_CURVE = true; });
    await startGame(page, '5p', SEED);
    const fx = await buildSwitchAim(page, TARGET_SEAT);
    if (fx.error) throw new Error(fx.error);
    const st = await page.evaluate(captureAimState);
    const sum = summarize(st);
    const picked = st.lines.find((l) => l.kind === 'line' && /(^|\s)is-picked(\s|$)/.test(l.cls));
    const curveBad = sum.bad.some((b) => b.why === '非单段直线');
    await page.close();
    console.log('R9_V1_CONTROL', JSON.stringify({ switch: '__AIM_FORCE_CURVE', viewport: '792x323', pickedD: picked && picked.d, pickedHasQ: !!(picked && / Q /.test(picked.d)), straightAll: sum.straightAll, badCount: sum.bad.length, bad: sum.bad.slice(0, 3), detected: curveBad }));
    if (!curveBad) { console.log('R9_V1_CONTROL_FAIL 强制弯曲后「单段直线」断言没有报错'); process.exit(1); }
    return;
  }
  // kind === 'topbar'
  await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = true; });
  let found = false;
  for (const seed of [20261202, 20261201, 7, 101, 202, 303]) {
    await page.goto(BASE + '?demo=1&mode=3v3&pace=fast&seed=' + seed + '&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => { const s = window.SGS_UI && SGS_UI._state(); return s && s.screen === 'game' && s.game && s.game.started; }, { timeout: 15000 }).catch(() => {});
    const end = Date.now() + 45000;
    while (Date.now() < end) {
      const n = await page.evaluate(() => Array.from(document.querySelectorAll('#aim-layer path.aim-stroke')).filter((p) => /(^|\s)is-transient(\s|$)/.test(String(p.getAttribute('class') || '')) && p.getTotalLength() > 4).length);
      if (n >= 2) { found = true; break; }
      await sleep(25);
    }
    if (found) break;
  }
  if (!found) { await page.close(); console.log('R9_V1_CONTROL_FAIL 瞬时线没凑到，无法做顶栏对照组'); process.exit(1); }
  const st = await page.evaluate(captureAimState);
  const sum = summarize(st);
  const trans = st.lines.filter((l) => l.kind === 'line' && /(^|\s)is-transient(\s|$)/.test(l.cls));
  await page.close();
  console.log('R9_V1_CONTROL', JSON.stringify({ switch: '__AIM_TRANSIENT_RAISE_TOPBAR', viewport: '792x323', transient: trans.length, topbarHitCount: sum.topbarHitCount, hits: trans.filter((l) => l.topbarHit).slice(0, 3).map((l) => ({ start: l.start, hit: l.topbarHit })), straightAll: sum.straightAll, detected: sum.topbarHitCount > 0 }));
  if (!(sum.topbarHitCount > 0)) { console.log('R9_V1_CONTROL_FAIL 抬进顶栏后「不压顶栏文字」断言没有报错'); process.exit(1); }
}

/* ---------------- 主流程 ---------------- */

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'] });
  try {
    if (argv.control) { await runControl(browser, String(argv.control)); return; }
    if (PERF) {
      const rec = await runPerf(browser);
      const f = path.join(OUT, 'r9_v1_perf_' + rec.phase + '.json');
      fs.writeFileSync(f, JSON.stringify(rec, null, 1));
      console.log('R9_PERF', rec.phase, JSON.stringify({ median: rec.perf.median, max: rec.perf.max, min: rec.perf.min, batches: rec.perf.batches, n: rec.perf.n, lines: rec.lines, nodes: rec.perf.nodes, hover: rec.hoverSeat, seed: rec.seed, straightAll: rec.summary.straightAll, bad: rec.summary.bad }));
      console.log('R9_PERF_FILE', rel(f));
      return;
    }

    const records = [];
    const wantSwitch = !ONLY || ONLY === 'switch';
    const want8p = (!ONLY || ONLY === '8p') && (!argv.vp || argv.vp === '1280x800');

    if (wantSwitch) {
      for (const vp of VPS) {
        const id = vp.join('x');
        const page = await browser.newPage();
        page.on('pageerror', (e) => console.log('PAGEERR', e.message));
        await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
        let ok = false, lastErr = null;
        for (let attempt = 0; attempt < 4 && !ok; attempt++) {
          try {
            const seed = await startGame(page, '5p', SEED);
            const fx = await buildSwitchAim(page, TARGET_SEAT);
            if (fx.error) throw new Error(fx.error + ' ' + JSON.stringify(fx));
            const st = await page.evaluate(captureAimState);
            if (!st.pickedSeat) throw new Error('目标态未建立');
            const sum = summarize(st);
            if (DUMP) { console.log('R9_DUMP', id, JSON.stringify({ seed, fixture: fx, pickedSeat: st.pickedSeat, stats: st.stats, geom: st.geom, summary: sum, lines: st.lines })); ok = true; continue; }
            await page.mouse.move(2, 2);
            await sleep(60);
            const wait = await idle.waitForIdle(page, 8000, { allowAim: true });
            if (!wait.idle) throw new Error('截图前未空闲：' + wait.residue.join(','));
            const jpg = path.join(OUT, 'r9_v1_' + id + '.jpg');
            const png = await shootJpeg(page, jpg);
            const picked = (st.lines || []).find((l) => l.kind === 'line' && /(^|\s)is-picked(\s|$)/.test(l.cls));
            const boxes = [];
            const targetSeatEl = await page.evaluate((seat) => { const el = document.querySelector('#seats .seat[data-seat="' + seat + '"]'); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, TARGET_SEAT);
            if (targetSeatEl) boxes.push(targetSeatEl);
            if (picked) boxes.push({ l: picked.tip[0] - 20, t: picked.tip[1] - 20, r: picked.tip[0] + 20, b: picked.tip[1] + 20 });
            const u = boxes.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
            const pad = 10;
            const clip = {
              x: Math.max(0, Math.floor(u.l - pad)), y: Math.max(0, Math.floor(u.t - pad)),
              width: Math.min(vp[0] - Math.max(0, Math.floor(u.l - pad)), Math.ceil(u.r - u.l + pad * 2)),
              height: Math.min(vp[1] - Math.max(0, Math.floor(u.t - pad)), Math.ceil(u.b - u.t + pad * 2)),
            };
            const clipPng = path.join(TMP, 'r9_v1_' + id + '_arrow.png');
            await page.screenshot({ path: clipPng, type: 'png', clip: clip });
            const zoomed = path.join(OUT, 'r9_v1_' + id + '_arrow4x.png');
            zoom4x(clipPng, zoomed);
            records.push({
              tag: 'switch_' + id, viewport: id, mode: '5p', seed: seed, fixture: fx, targetSeat: TARGET_SEAT,
              pickedSeat: st.pickedSeat, file: rel(jpg), zoom: rel(zoomed), clip: clip,
              startSeat: picked && picked.startSeat, endSeat: picked && picked.endSeat,
              pickedTip: picked && picked.tip, pickedTipDist: picked && picked.tipDist,
              pickedD: picked && picked.d, pickedLen: picked && picked.len,
              summary: sum, lines: st.lines, stats: st.stats,
              expect: '起点 ' + (picked && picked.startSeat) + ' → 终点座位 ' + (picked && picked.endSeat) + '；单段直线；箭头尖离目标座位外沿 ' + (picked && picked.tipDist) + 'px；不压顶栏文字',
            });
            console.log('R9_V1_SHOT', id, 'picked=' + st.pickedSeat, 'start=' + (picked && picked.startSeat), 'end=' + (picked && picked.endSeat), 'straight=' + sum.straightAll, 'tipDist=' + (picked && picked.tipDist), 'lines=' + sum.lineCount, 'bad=' + sum.bad.length, rel(jpg), rel(zoomed));
            ok = true;
          } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), (e.message || '').slice(0, 260)); await sleep(400); }
        }
        await page.close();
        if (!ok) throw new Error(vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
      }
    }

    if (want8p) {
      const page = await browser.newPage();
      page.on('pageerror', (e) => console.log('PAGEERR', e.message));
      await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
      let ok = false, lastErr = null;
      for (let attempt = 0; attempt < 4 && !ok; attempt++) {
        try {
          const seed = await startGame(page, '8p', SEED);
          const fx = await buildMultiAim(page, TARGET_SEAT);
          if (fx.error) throw new Error(fx.error + ' ' + JSON.stringify(fx));
          const st = await page.evaluate(captureAimState);
          const sum = summarize(st);
          if (DUMP) { console.log('R9_DUMP_8P', JSON.stringify({ seed, fixture: fx, pickedSeat: st.pickedSeat, summary: sum, lines: st.lines })); ok = true; continue; }
          if (!(sum.picked > 0 && sum.candidate > 0)) throw new Error('同帧缺候选线或选中线 picked=' + sum.picked + ' cand=' + sum.candidate);
          await page.mouse.move(4, 4);
          await sleep(60);
          const wait = await idle.waitForIdle(page, 8000, { allowAim: true });
          if (!wait.idle) throw new Error('截图前未空闲：' + wait.residue.join(','));
          const jpg = path.join(OUT, 'r9_v1_8p_1280x800.jpg');
          await shootJpeg(page, jpg);
          records.push({
            tag: 'multi_8p_1280x800', viewport: '1280x800', mode: '8p', seed: seed, fixture: fx, targetSeat: TARGET_SEAT,
            pickedSeat: st.pickedSeat, file: rel(jpg), zoom: null,
            startSeat: st.lines.filter((l) => l.kind === 'line').map((l) => l.startSeat),
            endSeat: st.lines.filter((l) => l.kind === 'line').map((l) => l.endSeat),
            summary: sum, lines: st.lines, stats: st.stats,
            expect: '候选线 ' + sum.candidate + ' 条 + 选中线 ' + sum.picked + ' 条同帧；全部单段直线；tip 离目标外沿 6px；不压顶栏文字',
          });
          console.log('R9_V1_SHOT_8P', 'picked=' + sum.picked, 'cand=' + sum.candidate, 'straight=' + sum.straightAll, 'bad=' + sum.bad.length, rel(jpg));
          ok = true;
        } catch (e) { lastErr = e; console.log('RETRY 1280x800', (e.message || '').slice(0, 260)); await sleep(400); }
      }
      await page.close();
      if (!ok) throw new Error('1280x800 8p 失败：' + (lastErr && lastErr.message));
    }

    if (!ONLY || ONLY === 'transient') {
      const rec = await runTransient(browser);
      if (rec.captured) records.push(rec);
      else console.log('MISS transient', rec.error);
      console.log('R9_V1_SHOT_TRANSIENT', rec.captured ? JSON.stringify({ lines: rec.summary && rec.summary.lineCount, straight: rec.summary && rec.summary.straightAll, topbarHit: rec.summary && rec.summary.topbarHitCount, starts: rec.startSeats, ends: rec.endSeats }) : 'MISS', rec.file || '');
    }

    // 性能记录合并
    const perfFiles = {};
    ['before', 'after'].forEach((ph) => {
      const f = path.join(OUT, 'r9_v1_perf_' + ph + '.json');
      if (fs.existsSync(f)) { try { perfFiles[ph] = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* ignore */ } }
    });

    const idx = path.join(OUT, 'r9_v1_index.json');
    fs.writeFileSync(idx, JSON.stringify({
      task: '复核9 V1：瞄准线一律直线（删除弧线/终点多候选/绕行/顶栏钳制），箭头均为固定像素 marker',
      generated: new Date().toISOString(), base: BASE, seed: SEED, targetSeat: TARGET_SEAT,
      geometry: { startPad: AIM_START_PAD, endPad: AIM_END_PAD, rule: '起点座位矩形外沿外 4px → 目标座位矩形外沿外 6px，单段直线，箭头尖 = 终点' },
      note: 'tipDist = 箭头尖到目标座位 DOM 矩形的最短距离（应为 6）；angleErrDeg = 线方向与「起点中心→目标中心」的夹角（应 ≤1°）',
      perf: perfFiles,
      records: records,
    }, null, 1));
    const allBad = records.reduce((n, r) => n + ((r.summary && r.summary.bad && r.summary.bad.length) || 0), 0);
    const allStraight = records.every((r) => r.summary && r.summary.straightAll);
    console.log('R9_V1_OK', records.length, 'straight=' + allStraight, 'bad=' + allBad, rel(idx));
    if (!allStraight || allBad > 0) { console.log('R9_V1_FAIL', JSON.stringify(records.map((r) => ({ tag: r.tag, bad: r.summary && r.summary.bad && r.summary.bad.slice(0, 4) })))); process.exit(1); }
    if (records.length < 3) { console.log('R9_V1_FAIL 记录数不足'); process.exit(1); }
  } finally { await browser.close(); }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
