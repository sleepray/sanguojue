#!/usr/bin/env node
/* 复核5 X1/X6 瞄准线取证：箭头形状、层级、起点终点、避让；前后同 seed 同状态对比。
 *
 * 【复核9 V1 起部分 superseded】2026-12-02 用户决定「目标线一律直线」：
 *   - 弧线 / 终点多候选 / 绕行(bend=999) / 硬软避让 / 顶栏钳制全部删除，
 *     window.__AIM_NO_NEW_AVOID 与 __AIM_NO_TOPBAR_CLAMP 已不存在；
 *   - 本文件的「bend」（二次贝塞尔控制点偏移）对新几何恒为 null，
 *     8p 段原来要求「必须有 bent 的线」改为新口径：必须有线，且每条线都是单段直线；
 *   - --control 开关随之作废（打印 superseded 提示，不再改 window 变量）；
 *     新的对照组是 window.__AIM_FORCE_CURVE（见 tools/finish_review9_v1.js）。
 *   本文件保留 as 历史取证脚本（截图与像素留档），断言已改到新口径。
 *
 * 用法：
 *   node tools/finish_review5_aim.js --phase=after
 *   node tools/finish_review5_aim.js --phase=before --base=http://127.0.0.1:8897/ --commit=1c176b6
 *
 * 产物（out/ui/b10b/，不入库）：
 *   r5_aim_<phase>_{792x323,998x448,1280x800}_{close,far}.jpg       12 张（before/after 各 6）
 *   r5_aim_<phase>_1280x800_candidate.jpg                          候选态前后 2 张
 *   r5_aim_after_{792x323,1280x800}_avoid8p.jpg                    8p 途中座位绕行 2 张
 *   r5_aim_after_<vp>_far_arrow_zoom.png                           修复后 far 箭头 8x 最近邻放大 3 张
 *   index-aim-r5-<phase>.json                                      索引（seed/状态/commit/断言）
 *
 * 固定 seed：点「开始」前把 Date.now 钉在 --seed，Game 用同一 seed 构造，AI 用 game.rng 可复现。
 * 像素校验（箭头形状 / 尖端外 3px 无线色 / 线经过立绘手牌取色）用 Pillow 在截图帧上做。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const TMP = path.join(OUT, 'r5_pixels');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const PHASE = String(argv.phase || 'after');
const BASE = String(argv.base || process.env.BASE || 'http://127.0.0.1:8899/');
const SEED = Number(argv.seed || 20261130);
const COMMIT = argv.commit || (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
const VPS = [[792, 323], [998, 448], [1280, 800]].filter((v) => !argv.vp || argv.vp === v.join('x'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

async function waitHumanPlay(page) {
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return { over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused), resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01), opts: document.querySelectorAll('#modal-root .option-btn').length };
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

async function startGame(page, mode, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ mode, seed, dual }) => {
    document.querySelector('#seg-mode [data-mode="' + mode + '"]').click();
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (d && !d.classList.contains('is-on')) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    const n = Date.now; Date.now = () => seed;
    document.getElementById('btn-start').click();
    Date.now = n;
  }, { mode, seed: SEED, dual: !!dual });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 20000 });
  for (let i = 0; i < 16; i++) {
    const done = await page.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; if (!r || r.type !== 'chooseGeneral') return true; const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked')); if (c) c.click(); const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); return false; });
    if (done) break; await sleep(420);
  }
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
  return page.evaluate(() => SGS_UI._state().game.seed);
}

/* 选一张【杀】并进入选目标态。没有合法杀时注入一张（与引擎同构 action，只做布局 fixture）。 */
async function ensureSha(page, allTargets) {
  return page.evaluate(async (allTargets) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    let act = (req.actions || []).find((a) => a.kind === 'card' && (a.targetCandidates || []).length && /sha/.test(String(a.as)));
    let injected = false, expanded = false;
    if (act && allTargets) {
      // 8p 定向 fixture：把候选扩到全部存活座位，制造「线要绕过途中座位」的局面；
      // 只影响界面选目标，不提交请求，与 layout_check 的 --aim8p 夹具同口径。
      act.targetCandidates = g.players.filter((q) => q.seat !== me.seat && q.alive).map((q) => q.seat);
      SGS_UI.render(g);
      await sleep(160);
      expanded = true;
    }
    if (!act) {
      const sha = g.makeCard('sha', 'spade', 7, 995501);
      me.hand.push(sha);
      const cands = allTargets
        ? g.players.filter((q) => q.seat !== me.seat && q.alive).map((q) => q.seat)
        : g.players.filter((q) => q.seat !== me.seat && q.alive && g.distance(me, q) <= g.attackRange(me)).map((q) => q.seat);
      if (!cands.length) return { error: '无合法【杀】目标' };
      act = { kind: 'card', subcards: [sha.id], as: 'sha', skill: null, label: '【杀】', targetCandidates: cands, minTargets: 1, maxTargets: 1, needsTargets: true };
      req.actions.push(act);
      SGS_UI.render(g);
      await sleep(160);
      injected = true;
    }
    const ensureSeats = async function () {
      if (document.querySelector('#seats .seat-targetable')) return true;
      const el = document.querySelector('.hand-card[data-cid="' + act.subcards[0] + '"]');
      if (el) { el.click(); await sleep(260); }
      const ch = document.getElementById('card-chooser');
      if (ch && ch.classList.contains('is-open')) {
        const opts = Array.from(ch.querySelectorAll('[data-cc]'));
        const want = opts.find((o) => /杀|火杀|雷杀/.test(o.textContent)) || opts[0];
        if (want) { want.click(); await sleep(280); }
      }
      return !!document.querySelector('#seats .seat-targetable');
    };
    await ensureSeats();
    if (!document.querySelector('#seats .seat-targetable')) await ensureSeats();
    return { injected: injected, expanded: expanded, action: act.as, candidates: (act.targetCandidates || []).slice(), targetable: document.querySelectorAll('#seats .seat-targetable').length };
  }, !!allTargets);
}

/* 选/换目标；返回目标座位与状态。 */
async function selectTarget(page, which) {
  return page.evaluate(async (which) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    const old = document.querySelector('#seats .seat-picked');
    if (old) { old.click(); await sleep(240); }
    const ensureSeats = async function () {
      if (document.querySelector('#seats .seat-targetable')) return;
      const act = (req.actions || []).find((a) => a.kind === 'card' && (a.targetCandidates || []).length && /sha/.test(String(a.as)));
      if (!act) return;
      const el = document.querySelector('.hand-card[data-cid="' + act.subcards[0] + '"]');
      if (el) { el.click(); await sleep(260); }
      const ch = document.getElementById('card-chooser');
      if (ch && ch.classList.contains('is-open')) {
        const opts = Array.from(ch.querySelectorAll('[data-cc]'));
        const want = opts.find((o) => /杀|火杀|雷杀/.test(o.textContent)) || opts[0];
        if (want) { want.click(); await sleep(260); }
      }
    };
    await ensureSeats();
    const seats = Array.from(document.querySelectorAll('#seats .seat-targetable'));
    if (seats.length < 2) return { error: '可点目标不足2', targetable: seats.length };
    const pr = document.getElementById('me-portrait').getBoundingClientRect();
    const px = pr.left + pr.width / 2, py = pr.top + pr.height / 2;
    const ranked = seats.map((seat) => { const r = seat.getBoundingClientRect(); return { seat: seat.dataset.seat, d: Math.hypot(r.left + r.width / 2 - px, r.top + r.height / 2 - py) }; }).sort((a, b) => a.d - b.d);
    const target = which === 'far' ? ranked[ranked.length - 1].seat : ranked[0].seat;
    document.querySelector('#seats .seat[data-seat="' + target + '"]').click();
    await sleep(460);
    return { target: target, ranked: ranked.map((x) => ({ seat: x.seat, d: +x.d.toFixed(1) })) };
  }, which);
}

/* 截图状态：线几何、箭头、层级、避让、经过立绘/玩家区的采样点。 */
function captureState() {
  const layer = document.getElementById('aim-layer');
  const L = layer.getBoundingClientRect();
  const RR = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [+r.left.toFixed(1), +r.top.toFixed(1), +r.right.toFixed(1), +r.bottom.toFixed(1)]; };
  const pr = document.getElementById('me-portrait');
  const prRect = pr ? RR(pr) : null;
  const panel = document.getElementById('human-panel');
  const panelRect = panel ? RR(panel) : null;
  const barRect = (function () { const b = document.getElementById('action-bar'); return b ? RR(b) : null; })();
  const topRect = (function () { const t = document.querySelector('.topbar'); return t ? RR(t) : null; })();
  const blocked = (x, y) => boxIn(x, y, barRect) || boxIn(x, y, topRect);
  const phone = innerHeight <= 640;
  const boxIn = (x, y, r) => r && x > r[0] && x < r[2] && y > r[1] && y < r[3];
  const paths = Array.from(layer.querySelectorAll('path')).filter((p) => !p.closest('defs'));
  const el = SGS_UI._state().sel;
  const picked = document.querySelector('#seats .seat-picked');
  const targetSeat = picked ? picked.dataset.seat : null;
  const targetGeneral = targetSeat != null ? (function () { const p = SGS_UI._state().game.players[Number(targetSeat)]; return p && p.general ? p.general.name : null; })() : null;
  const outPaths = [];
  const panelSamples = [];
  paths.forEach((p) => {
    const cls = String(p.getAttribute('class') || '');
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const s0 = p.getPointAtLength(0), e0 = p.getPointAtLength(total), back = p.getPointAtLength(Math.max(0, total - 1.5));
    const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    const mk = mm ? document.getElementById(mm[1]) : null;
    const mw = mk ? parseFloat(mk.getAttribute('markerWidth')) || 0 : 0;
    const cs = getComputedStyle(p);
    const d = String(p.getAttribute('d') || '');
    const nums = d.match(/-?\d+(?:\.\d+)?/g);
    let bend = null;
    if (nums && nums.length === 6) {
      const mx = (+nums[0] + +nums[4]) / 2, my = (+nums[1] + +nums[5]) / 2;
      bend = +Math.hypot(+nums[2] - mx, +nums[3] - my).toFixed(1);
    }
    const straight = /^M\s+-?[\d.]+\s+-?[\d.]+\s+L\s+-?[\d.]+\s+-?[\d.]+$/.test(d.trim());
    outPaths.push({
      cls: cls, len: +total.toFixed(1), d: d, bend: bend, straight: straight,
      start: [+(L.left + s0.x).toFixed(1), +(L.top + s0.y).toFixed(1)],
      end: [+(L.left + e0.x).toFixed(1), +(L.top + e0.y).toFixed(1)],
      tip: [+(L.left + e0.x + Math.cos(ang) * mw).toFixed(1), +(L.top + e0.y + Math.sin(ang) * mw).toFixed(1)],
      dir: [+Math.cos(ang).toFixed(4), +Math.sin(ang).toFixed(4)],
      marker: mm ? mm[1] : null, markerWidth: mw,
      strokeWidth: cs.strokeWidth, stroke: cs.stroke, filter: cs.filter,
      markerFill: mk && mk.querySelector('path') ? getComputedStyle(mk.querySelector('path')).fill : null,
      markerStroke: mk && mk.querySelector('path') ? getComputedStyle(mk.querySelector('path')).stroke : null,
      markerFilter: mk && mk.querySelector('path') ? getComputedStyle(mk.querySelector('path')).filter : null,
    });
    // 线经过立绘 / 玩家区的点（避开箭头段），用于截图取色
    if (/(^|\s)(is-picked|is-hover)(\s|$)/.test(cls) && total > mw + 12) {
      const n = Math.max(8, Math.ceil(total / 2));
      for (let i = 0; i < n; i++) {
        const pt = p.getPointAtLength((i + 0.5) * total / n);
        if (i / n > 0.92) continue;
        const x = L.left + pt.x, y = L.top + pt.y;
        if (!blocked(x, y) && (boxIn(x, y, prRect) || boxIn(x, y, panelRect))) {
          if (panelSamples.length < 60 && (panelSamples.length === 0 || Math.hypot(x - panelSamples[panelSamples.length - 1].x, y - panelSamples[panelSamples.length - 1].y) > 3)) panelSamples.push({ x: +x.toFixed(1), y: +y.toFixed(1), inPortrait: boxIn(x, y, prRect), inPanel: boxIn(x, y, panelRect) });
        }
      }
    }
  });
  const obstacles = [];
  Array.from(document.querySelectorAll('#seats .seat')).forEach((seat) => {
    const r = seat.getBoundingClientRect();
    if (r.width < 1) return;
    obstacles.push({ kind: 'face', seat: seat.dataset.seat, r: [r.left + r.width * 0.2, r.top + r.height * 0.15, r.left + r.width * 0.8, r.top + r.height * 0.7] });
    const nm = seat.querySelector('.seat-name');
    if (nm) obstacles.push({ kind: 'name', seat: seat.dataset.seat, r: RR(nm) });
    const od = seat.querySelector('.seat-target-order');
    if (od && Number(getComputedStyle(od).opacity) > 0.5) obstacles.push({ kind: 'order', seat: seat.dataset.seat, r: RR(od) });
  });
  const selCard = document.querySelector('#hand .hand-card.is-selected');
  if (selCard) {
    const nm = selCard.querySelector('.hc-name'); if (nm) obstacles.push({ kind: 'handname', seat: null, r: RR(nm) });
    const ck = selCard.querySelector('.hc-check'); if (ck) obstacles.push({ kind: 'handcheck', seat: null, r: RR(ck) });
  }
  const ab = document.getElementById('action-bar');
  if (ab) Array.from(ab.querySelectorAll('.bar-title,.bar-sub')).forEach((line) => obstacles.push({ kind: 'prompt', seat: null, r: RR(line) }));
  const soft = [];
  Array.from(document.querySelectorAll('#hand .hand-card')).forEach((card) => {
    if (card === selCard) return;
    const r = RR(card);
    if (r) soft.push({ kind: 'handtop', seat: null, r: [r[0], r[1], r[2], r[1] + (r[3] - r[1]) * 0.25] });
  });
  let avoidHits = 0, softHits = 0;
  outPaths.forEach((p) => {
    if (!/(^|\s)(is-picked|is-hover|is-candidate|is-transient)(\s|$)/.test(p.cls)) return;
    const inflate = (parseFloat(p.strokeWidth) || 0) / 2 + (function () { const m = /drop-shadow\([^)]*?(\d+(?:\.\d+)?)px\)/.exec(p.filter || ''); return m ? parseFloat(m[1]) : 0; })();
    const nums = (p.d || '').match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length !== 6) return;
    const v = nums.map(Number);
    let bad = false;
    for (let i = 0; i <= 60 && !bad; i++) {
      const t = i / 60, mt = 1 - t;
      const x = mt * mt * v[0] + 2 * mt * t * v[2] + t * t * v[4];
      const y = mt * mt * v[1] + 2 * mt * t * v[3] + t * t * v[5];
      for (let k = 0; k < obstacles.length; k++) {
        const r = obstacles[k].r;
        if (x > r[0] - inflate && x < r[2] + inflate && y > r[1] - inflate && y < r[3] + inflate) { bad = true; break; }
      }
    }
    if (bad) avoidHits += 1;
    let sb = false;
    for (let i = 0; i <= 60 && !sb; i++) {
      const t = i / 60, mt = 1 - t;
      const x = mt * mt * v[0] + 2 * mt * t * v[2] + t * t * v[4];
      const y = mt * mt * v[1] + 2 * mt * t * v[3] + t * t * v[5];
      for (let k = 0; k < soft.length; k++) {
        const r = soft[k].r;
        if (x > r[0] - inflate && x < r[2] + inflate && y > r[1] - inflate && y < r[3] + inflate) { sb = true; break; }
      }
    }
    if (sb) softHits += 1;
  });
  const geom = (typeof SGS_UI._aimGeom === 'function') ? SGS_UI._aimGeom() : null;
  const stats = (typeof SGS_UI._aimStats === 'function') ? SGS_UI._aimStats() : null;
  return {
    gameSeed: SGS_UI._state().game.seed,
    human: (function () { const me = SGS_UI._state().game.players[SGS_UI._state().game.humanSeat]; return me && me.general ? me.general.name : null; })(),
    humanRole: (function () { const me = SGS_UI._state().game.players[SGS_UI._state().game.humanSeat]; return me ? me.role : null; })(),
    target: targetSeat, targetGeneral: targetGeneral,
    picked: !!picked, orderVisible: !!(picked && picked.querySelector('.seat-target-order') && Number(getComputedStyle(picked.querySelector('.seat-target-order')).opacity) > 0.5),
    selAction: el && el.action ? { as: el.action.as, targets: (el.targets || []).slice() } : null,
    targetable: Array.from(document.querySelectorAll('#seats .seat-targetable')).map((x) => x.dataset.seat),
    paths: outPaths, panelSamples: panelSamples, obstacles: obstacles, avoidHits: avoidHits, softHits: softHits,
    geom: geom, stats: stats,
    z: {
      layer: getComputedStyle(layer).zIndex, seat: getComputedStyle(document.querySelector('#seats .seat') || document.querySelector('#seats')).zIndex,
      human: getComputedStyle(document.getElementById('human-panel')).zIndex, action: getComputedStyle(document.getElementById('action-bar')).zIndex,
      banner: getComputedStyle(document.getElementById('skill-banner')).zIndex, modal: getComputedStyle(document.getElementById('modal-root')).zIndex,
      toast: getComputedStyle(document.getElementById('toast-root')).zIndex,
    },
    viewport: { w: innerWidth, h: innerHeight, phone: phone },
    portraitRect: prRect, panelRect: panelRect,
  };
}

async function shotIndexed(page, file, label, stateFile, extra) {
  await page.mouse.move(2, 2);
  await idle.shot(page, file, { label: label, type: 'jpeg', quality: 70, allowAim: true });
  const st = await page.evaluate(captureState);
  const png = stateFile || file.replace(/\.jpg$/, '.check.png');
  await page.screenshot({ path: png, type: 'png' });
  return Object.assign({ file: rel(file), checkPng: rel(png), state: st }, extra || {});
}

async function arrowClip(page, info, pngBase) {
  // 箭头区域：tip 与 base 中点，留 26px 边距，1x 拍摄；8x 放大交给 Pillow。
  const far = info.state.paths.find((p) => /(^|\s)is-picked(\s|$)/.test(p.cls) && p.markerWidth > 0);
  if (!far) return null;
  const mx = (far.tip[0] + far.end[0]) / 2, my = (far.tip[1] + far.end[1]) / 2;
  const box = { x: Math.round(mx - 30), y: Math.round(my - 30), width: 60, height: 60 };
  box.x = Math.max(0, Math.min(box.x, (info.state.viewport.w - box.width)));
  box.y = Math.max(0, Math.min(box.y, (info.state.viewport.h - box.height)));
  const clipPng = pngBase + '_arrow_clip.png';
  const zoomPng = pngBase + '_arrow_zoom.png';
  await page.screenshot({ path: clipPng, type: 'png', clip: box });
  return { far: far, box: box, clipPng: clipPng, zoomPng: zoomPng };
}


/* 双将染色标识检查：势力珠在座位外，玩家区色条在立绘外，两半立绘都完整。 */
function dualStateInPage() {
  const RR = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [+r.left.toFixed(1), +r.top.toFixed(1), +r.right.toFixed(1), +r.bottom.toFixed(1)]; };
  const inter = (a, b) => a && b && a[0] < b[2] - 0.5 && a[2] > b[0] + 0.5 && a[1] < b[3] - 0.5 && a[3] > b[1] + 0.5;
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const hp = document.getElementById('human-panel');
  const meArt = document.getElementById('me-art');
  const after = meArt ? getComputedStyle(meArt, '::after') : null;
  const meRect = RR(meArt);
  const al = after ? parseFloat(after.left) : NaN;
  const aw = after ? parseFloat(after.width) : 0;
  const barRect = (meRect && !isNaN(al)) ? [meRect[0] + al, meRect[1], meRect[0] + al + aw, meRect[3]] : null;
  const out = {
    mePortrait: RR(document.getElementById('me-portrait')),
    meArt: meRect,
    bar: after ? { display: after.display, left: after.left, width: after.width, background: after.backgroundColor, rect: barRect } : null,
    pfMain: RR(document.querySelector('#me-art .pf-half.is-main')),
    pfSub: RR(document.querySelector('#me-art .pf-half.is-sub')),
    pfMainImg: RR(document.querySelector('#me-art .pf-half.is-main img')),
    pfSubImg: RR(document.querySelector('#me-art .pf-half.is-sub img')),
    seats: [], issues: [],
  };
  if (!hp || !hp.classList.contains('is-dual-human')) out.issues.push('human-panel 不是 is-dual-human');
  if (!after || after.display === 'none' || aw < 3) out.issues.push('玩家区势力色条缺失 display=' + (after && after.display) + ' width=' + aw);
  if (after && !(al <= -4)) out.issues.push('玩家区势力色条未在立绘外 left=' + after.left);
  if (barRect && out.pfMain && inter(barRect, out.pfMain)) out.issues.push('玩家区势力色条压主将立绘');
  if (!out.pfMain || !out.pfSub) out.issues.push('玩家区左右半张立绘缺失');
  if (!out.pfMainImg || !out.pfSubImg) out.issues.push('玩家区左右半张立绘图片缺失');
  Array.from(document.querySelectorAll('#seats .seat.seat-dual')).forEach((seat) => {
    const main = RR(seat.querySelector('.seat-half.is-main'));
    const sub = RR(seat.querySelector('.seat-half.is-sub'));
    const art = RR(seat.querySelector('.seat-art'));
    const king = seat.querySelector('.seat-kingdom');
    const kr = RR(king);
    const clamped = seat.classList.contains('bead-clamp-left') || seat.classList.contains('bead-clamp-top');
    const seatRect = RR(seat);
    const rec = { seat: seat.dataset.seat, cls: seat.className, seat: seatRect, main: main, sub: sub, art: art, kingdom: kr, kingText: king ? king.textContent.trim() : '', clamped: clamped };
    if (!king || !vis(king)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠缺失/不可见');
    else if (clamped) {
      const face = seatRect ? [seatRect[0] + (seatRect[2] - seatRect[0]) * 0.2, seatRect[1] + (seatRect[3] - seatRect[1]) * 0.15, seatRect[0] + (seatRect[2] - seatRect[0]) * 0.8, seatRect[1] + (seatRect[3] - seatRect[1]) * 0.7] : null;
      if (face && inter(kr, face)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠压脸');
    } else {
      if (inter(kr, main)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠压主将');
      if (inter(kr, sub)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠压副将');
      if (art && inter(kr, art)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠压座位立绘');
    }
    if (kr && (kr[0] < -0.5 || kr[2] > innerWidth + 0.5 || kr[1] < -0.5 || kr[3] > innerHeight + 0.5)) out.issues.push('座位 ' + seat.dataset.seat + ' 势力珠出屏');
    const veil = seat.querySelector('.seat-veil');
    if (veil && (parseFloat(getComputedStyle(veil).borderLeftWidth) || 0) > 0.5) out.issues.push('座位 ' + seat.dataset.seat + ' 色边未去掉');
    out.seats.push(rec);
  });
  return out;
}

/* 双将截图像素：色条可见（左侧 5px 是势力色）、主将立绘左缘仍是画面。 */
function dualPixelChecks(entries) {
  const py = String.raw`
import json, sys
from PIL import Image
out = []
for e in json.load(open(sys.argv[1])):
    r = {'file': e['file']}
    try:
        img = Image.open(e['png']).convert('RGB'); px = img.load(); W, H = img.size
        mr = e['meArt']; pr = e['pfMain']
        bx = int(round(mr[0] - 2)); by = int(round((mr[1] + mr[3]) / 2))
        bar = px[bx, by] if 0 <= bx < W and 0 <= by < H else None
        r['barPixel'] = bar
        r['barVisible'] = bool(bar and (max(bar) - min(bar) > 25 or max(bar) > 90))
        # 主将立绘左缘 6px 内是否仍有画面（颜色方差 > 0），且不等于色条色
        cols = []
        for x in range(int(round(pr[0] + 1)), int(round(pr[0] + 7))):
            for y in range(int(round(pr[1] + 8)), int(round(pr[3] - 8)), 3):
                if 0 <= x < W and 0 <= y < H:
                    cols.append(px[x, y])
        uniq = len(set(cols))
        r['mainLeftColors'] = uniq
        r['mainVisible'] = uniq >= 8
        r['pass'] = r['barVisible'] and r['mainVisible']
    except Exception as ex:
        r['error'] = str(ex)
    out.append(r)
print(json.dumps(out, ensure_ascii=False))
`;
  const inFile = path.join(TMP, 'dual-in-' + PHASE + '.json');
  fs.writeFileSync(inFile, JSON.stringify(entries, null, 1));
  const res = execFileSync('python3', ['-c', py, inFile], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(res);
}

/* 截图帧像素校验（Pillow）：箭头形状 / 尖端外 3px 无线色 / 线经过立绘手牌取色 / 8x 最近邻放大。 */
function pixelChecks(entries) {
  const py = String.raw`
import json, sys
from PIL import Image
def close(c, t, tol):
    return all(abs(c[i] - t[i]) <= tol for i in range(3))
def is_gold(c): return c[0] > 195 and 140 < c[1] < 240 and c[2] < 185 and (c[0] - c[2]) > 55
def is_orange(c): return close(c, (228, 120, 22), 55) or (c[0] > 170 and 60 < c[1] < 165 and c[2] < 80)
def is_white(c): return c[0] > 195 and c[1] > 195 and c[2] > 170
def is_line(c): return is_orange(c) or is_white(c) or is_gold(c)
def width_at(img, cx, cy, dx, dy, span):
    # 沿垂直方向 (dy,-dx) 统计连续箭头色宽度
    px = img.load()
    w, h = img.size
    ux, uy = dy, -dx
    cnt = 0
    for step in range(-span, span + 1):
        x = int(round(cx + ux * step)); y = int(round(cy + uy * step))
        if 0 <= x < w and 0 <= y < h:
            if is_gold(px[x, y]) or is_orange(px[x, y]) or is_white(px[x, y]):
                cnt += 1
    return cnt
out = []
for e in json.load(open(sys.argv[1])):
    r = {'id': e['id'], 'file': e.get('file')}
    if e.get('fullPng'):
        try:
            img = Image.open(e['fullPng']).convert('RGB'); px = img.load(); W, H = img.size
            samples = e.get('samples') or []
            hit = 0
            for s in samples:
                x, y = int(round(s['x'])), int(round(s['y']))
                ok = False
                if 0 <= x < W and 0 <= y < H:
                    for ox in (-1, 0, 1):
                        for oy in (-1, 0, 1):
                            xx, yy = x + ox, y + oy
                            if 0 <= xx < W and 0 <= yy < H and is_line(px[xx, yy]):
                                ok = True
                if ok: hit += 1
            r['panelSamples'] = len(samples); r['panelLineColor'] = hit
            r['panelPass'] = (len(samples) == 0) or (hit >= max(1, len(samples) * 0.8))
        except Exception as ex:
            r['panelError'] = str(ex)
    if e.get('arrow'):
        a = e['arrow']; box = a['box']; tip = e['tip']; end = e['end']; d = e['dir']; sw = e['strokeWidth']
        try:
            img = Image.open(a['clipPng']).convert('RGB')
            # 转成 box 内局部坐标
            lx = tip[0] - box['x']; ly = tip[1] - box['y']
            ex_ = end[0] - box['x']; ey = end[1] - box['y']
            arrowLen = e['markerWidth']
            baseW = width_at(img, ex_, ey, d[0], d[1], 18)
            tipW = width_at(img, lx - d[0] * 2, ly - d[1] * 2, d[0], d[1], 18)
            # 尖端外 3px：沿线方向 3~6px，垂直 ±6
            px = img.load(); w, h = img.size
            outside = 0
            for adv in (3, 4, 5, 6):
                for perp in range(-6, 7):
                    x = int(round(lx + d[0] * adv - d[1] * perp)); y = int(round(ly + d[1] * adv + d[0] * perp))
                    if 0 <= x < w and 0 <= y < h and is_line(px[x, y]):
                        outside += 1
            sizeOk = arrowLen >= sw + 6 - 0.1
            r['arrow'] = {'basePx': baseW, 'tip2Px': tipW, 'outside3': outside, 'markerWidth': arrowLen, 'strokeWidth': sw,
                          'sizeOk': sizeOk,
                          'shapePass': sizeOk and baseW >= arrowLen - 3 and baseW >= 4 and tipW <= baseW * 0.5 + 2,
                          'noColorBeyondTip': outside == 0}
            if a.get('zoomPng'):
                img.resize((img.width * 8, img.height * 8), Image.NEAREST).save(a['zoomPng'])
                r['zoom'] = a['zoomPng'].split('/')[-1]
        except Exception as ex:
            r['arrowError'] = str(ex)
    out.append(r)
print(json.dumps(out, ensure_ascii=False))
`;
  const inFile = path.join(TMP, 'pixel-in-' + PHASE + '.json');
  fs.writeFileSync(inFile, JSON.stringify(entries, null, 1));
  const res = execFileSync('python3', ['-c', py, inFile], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const rows = JSON.parse(res);
  fs.writeFileSync(path.join(TMP, 'pixel-out-' + PHASE + '.json'), JSON.stringify(rows, null, 1));
  return rows;
}

(async () => {
  if (argv.pixelOnly) {
    const inFile = path.join(TMP, 'pixel-in-' + PHASE + '.json');
    const entries = JSON.parse(fs.readFileSync(inFile, 'utf8'));
    const checks = pixelChecks(entries);
    const idxFile = path.join(OUT, 'index-aim-r5-' + PHASE + '.json');
    const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    checks.forEach((c) => {
      let row = (idx.records || []).find((r) => (r.viewport + '-' + r.case) === c.id);
      if (!row && /-panel$/.test(c.id)) {
        const key = c.id.replace(/-panel$/, '');
        row = (idx.records || []).find((r) => (r.viewport + '-' + r.case) === key);
      }
      if (row) row.pixel = c;
    });
    fs.writeFileSync(idxFile, JSON.stringify(idx, null, 1));
    console.log('PIXEL', JSON.stringify(checks.map((c) => ({ id: c.id, arrow: c.arrow && { base: c.arrow.basePx, tip2: c.arrow.tip2Px, outside: c.arrow.outside3, shape: c.arrow.shapePass, noColor: c.arrow.noColorBeyondTip }, zoom: !!c.zoom, panel: c.panelSamples, hit: c.panelLineColor, panelPass: c.panelPass, err: c.arrowError }))));
    console.log('R5_OK', PHASE, (idx.records || []).length, 'pixelOnly');
    return;
  }
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling'] });
  const rows = [];
  const pixelEntries = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const vp of (argv.only8p || PHASE === 'dual' ? [] : VPS)) {
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      let ok = false, lastErr = null;
      for (let attempt = 0; attempt < 4 && !ok; attempt++) {
        try {
          const seed = await startGame(page, '5p');
          // 复核9 V1：__AIM_NO_NEW_AVOID 已随避让逻辑删除，--control 不再生效（对照组改用 __AIM_FORCE_CURVE）。
          if (argv.control) console.log('R5_CONTROL_SUPERSEDED 复核9 V1 起无避让开关；对照组请用 finish_review9_v1.js --control=curve');
          const sha = await ensureSha(page, false);
          if (sha.error) throw new Error(sha.error);
          if (!sha.targetable) throw new Error('选目标态未建立 targetable=0');
          const base = 'r5_aim_' + PHASE + '_' + vp.join('x');
          // 复核6 Y3：三个视口都拍候选态（before/after 各 3）
          if (true) {
            const f = path.join(OUT, base + '_candidate.jpg');
            const info = await shotIndexed(page, f, 'X6 候选态 ' + PHASE + ' ' + vp.join('x'), path.join(TMP, base + '_candidate.check.png'));
            rows.push(Object.assign({ phase: PHASE, base: BASE, codeCommit: COMMIT, viewport: vp.join('x'), case: 'candidate', seed: seed, injected: sha.injected, file: info.file, checkPng: info.checkPng, state: info.state }));
            console.log('SHOT', PHASE, vp.join('x'), 'candidate', 'targets=' + sha.targetable, info.file);
          }
          for (const which of ['close', 'far']) {
            const sel = await selectTarget(page, which);
            if (sel.error) throw new Error(sel.error);
            const state0 = await page.evaluate(captureState);
            if (!state0.picked || !state0.orderVisible) throw new Error('目标态未建立');
            const f = path.join(OUT, base + '_' + which + '.jpg');
            const info = await shotIndexed(page, f, 'X1/X6 ' + which + ' ' + PHASE + ' ' + vp.join('x'), path.join(TMP, base + '_' + which + '.check.png'));
            let clip = null;
            if (PHASE.indexOf('after') === 0 && which === 'far') {
              clip = await arrowClip(page, info, path.join(OUT, base + '_' + which));
              if (clip) pixelEntries.push({ id: vp.join('x') + '-' + which, fullPng: path.join(ROOT, info.checkPng), samples: info.state.panelSamples, arrow: { clipPng: clip.clipPng, zoomPng: clip.zoomPng, box: clip.box }, tip: clip.far.tip, end: clip.far.end, dir: clip.far.dir, markerWidth: clip.far.markerWidth, strokeWidth: parseFloat(clip.far.strokeWidth) || 0 });
            }
            if (PHASE.indexOf('after') === 0 && which === 'close') pixelEntries.push({ id: vp.join('x') + '-close-panel', fullPng: path.join(ROOT, info.checkPng), samples: info.state.panelSamples });
            rows.push(Object.assign({ phase: PHASE, base: BASE, codeCommit: COMMIT, viewport: vp.join('x'), case: which, seed: seed, injected: sha.injected, ranked: sel.ranked, file: info.file, checkPng: info.checkPng, zoom: clip ? rel(clip.zoomPng) : null, state: info.state }));
            console.log('SHOT', PHASE, vp.join('x'), which, 'target=' + info.state.target + '/' + (info.state.targetGeneral || ''), 'paths=' + info.state.paths.length, 'straight=' + info.state.paths.filter((p) => p.straight).length + '/' + info.state.paths.length, 'skippedNear=' + (info.state.stats && info.state.stats.skippedNear), info.file);
          }
          ok = true;
        } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), (e.message || '').slice(0, 200)); await sleep(300); }
      }
      if (!ok) throw new Error(vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
    }

    // 双将：240/161 行短横屏势力珠/色边不得压左右两半立绘；before 用同 seed 拍对照，不做断言
    if (PHASE === 'dual') {
      const dualRows = [], dualPixels = [];
      const label = argv.label || (COMMIT === '1c176b6' ? 'before' : 'after');
      for (const vp of [[1280, 576], [792, 323]]) {
        await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
        const seed = await startGame(page, '5p', true);
        const st = await page.evaluate(dualStateInPage);
        const human = await page.evaluate(() => { const g = SGS_UI._state().game; const me = g.players[g.humanSeat]; return [me.general && me.general.name, me.secondGeneral && me.secondGeneral.name]; });
        console.log('DUAL_STATE', vp.join('x'), JSON.stringify({ seed: seed, human: human, issues: st.issues, bar: st.bar, seats: st.seats.map((x) => ({ seat: x.seat, king: x.kingdom, clamped: x.clamped })) }));
        if (argv.assert !== '0' && st.issues.length) throw new Error('双将检查失败 ' + vp.join('x') + '：' + st.issues.join('; '));
        const base = 'r5_dual_' + label + '_' + vp.join('x');
        const f = path.join(OUT, base + '.jpg');
        await page.mouse.move(2, 2);
        await idle.shot(page, f, { label: '双将势力标识 ' + PHASE + ' ' + vp.join('x'), type: 'jpeg', quality: 70 });
        const png = path.join(TMP, base + '.check.png');
        await page.screenshot({ path: png, type: 'png' });
        dualPixels.push({ file: rel(f), png: png, meArt: st.meArt, pfMain: st.pfMain });
        dualRows.push({ phase: PHASE, base: BASE, codeCommit: COMMIT, viewport: vp.join('x'), case: 'dual', seed: seed, file: rel(f), checkPng: rel(png), state: st });
      }
      const px = dualPixelChecks(dualPixels);
      dualRows.forEach((r, i) => { r.pixel = px[i]; });
      const idx = path.join(OUT, 'index-aim-r5-dual-' + label + '.json');
      fs.writeFileSync(idx, JSON.stringify({ phase: PHASE, label: label, base: BASE, commit: COMMIT, seed: SEED, note: '双将 5p 1280x576/792x323；色条保留在立绘外，势力珠保留在座位外', records: dualRows }, null, 1));
      console.log('DUAL_PIXEL', JSON.stringify(px));
      console.log('R5_OK', PHASE, label, dualRows.length, 'commit=' + COMMIT, rel(idx));
      return;
    }
    // 8p：多目标局面（复核9 V1 起只断言「有线且全部单段直线」，不再要求绕行）
    if (PHASE.indexOf('after') === 0) {
      for (const vp of [[792, 323], [1280, 800]].filter((v) => !argv.vp || argv.vp === v.join('x'))) {
        await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
        let ok = false, lastErr = null;
        for (let attempt = 0; attempt < 5 && !ok; attempt++) {
          try {
            const seed = await startGame(page, '8p');
            const sha = await ensureSha(page, true);
            if (sha.error) throw new Error(sha.error);
            const state0 = await page.evaluate(captureState);
            const drawnPaths = state0.paths.filter((p) => /(^|\s)(is-candidate|is-picked)(\s|$)/.test(p.cls));
            const drawn = drawnPaths.length;
            // 复核9 V1 新口径：不再要求「有绕行的线」，改为要求「有线且全部单段直线」。
            const notStraight = drawnPaths.filter((p) => !p.straight).length;
            if (!drawn) throw new Error('8p 候选线未画出');
            if (notStraight) { lastErr = new Error('8p 检出非直线 path：' + notStraight); await sleep(200); continue; }
            const base = 'r5_aim_after_' + vp.join('x');
            const f = path.join(OUT, base + '_avoid8p.jpg');
            const info = await shotIndexed(page, f, 'X6 8p 绕行 ' + vp.join('x'), path.join(TMP, base + '_avoid8p.check.png'));
            rows.push(Object.assign({ phase: PHASE, base: BASE, codeCommit: COMMIT, viewport: vp.join('x'), case: 'avoid8p', seed: seed, injected: sha.injected, expanded: sha.expanded, file: info.file, checkPng: info.checkPng, state: info.state }));
            pixelEntries.push({ id: vp.join('x') + '-avoid8p', fullPng: path.join(ROOT, info.checkPng), samples: info.state.panelSamples });
            console.log('SHOT', PHASE, vp.join('x'), 'avoid8p', 'straight=' + (drawn - notStraight) + '/' + drawn, 'drawn=' + drawn, 'targets=' + sha.targetable, info.file);
            ok = true;
          } catch (e) { lastErr = e; console.log('RETRY8P', vp.join('x'), (e.message || '').slice(0, 200)); await sleep(300); }
        }
        if (!ok) throw new Error('8p ' + vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
      }
    }
  } finally { await browser.close(); }

  // 像素校验（after）：箭头形状 / 尖端外无线色 / 线经过立绘与玩家区取色 / 8x 放大
  if (PHASE.indexOf('after') === 0) {
    const checks = pixelChecks(pixelEntries);
    checks.forEach((c) => {
      let row = rows.find((r) => (r.viewport + '-' + r.case) === c.id);
      if (!row && /-panel$/.test(c.id)) {
        const key = c.id.replace(/-panel$/, '');
        row = rows.find((r) => (r.viewport + '-' + r.case) === key);
      }
      if (row) row.pixel = c;
    });
    fs.writeFileSync(path.join(TMP, 'pixel-rows-' + PHASE + '.json'), JSON.stringify(checks, null, 1));
    console.log('PIXEL', JSON.stringify(checks.map((c) => ({ id: c.id, arrow: c.arrow && { base: c.arrow.basePx, tip2: c.arrow.tip2Px, outside: c.arrow.outside3, shape: c.arrow.shapePass, noColor: c.arrow.noColorBeyondTip }, zoom: !!c.zoom, panel: c.panelSamples, hit: c.panelLineColor, panelPass: c.panelPass }))));
  }
  const index = path.join(OUT, 'index-aim-r5-' + PHASE + '.json');
  fs.writeFileSync(index, JSON.stringify({ phase: PHASE, base: BASE, commit: COMMIT, seed: SEED, shotAt: new Date().toISOString(), note: 'X1/X6 复核5；before 用 1c176b6 临时 worktree，after 用最终代码，同 seed 同状态', records: rows }, null, 1));
  console.log('R5_OK', PHASE, rows.length, 'commit=' + COMMIT, rel(index));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
