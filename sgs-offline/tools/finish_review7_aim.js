#!/usr/bin/env node
/* 复核7 Z2：手机视口「远目标瞄准线压目标装备标签」取证。
 *
 * 【复核9 V1 起 superseded】2026-12-02 用户决定「目标线一律直线，允许直接压过其他元素」：
 *   - 复核5～8 的硬/软避让、终点多候选、绕行、顶栏钳制全部删除；__AIM_NO_NEW_AVOID 已不存在；
 *   - 因此本文件的 hardFail / softMiss / arrowLabelHit / 标签像素「无橙色」都是历史口径，
 *     只作为留档字段输出（键名统一加 superseded 前缀），不再作为通过/失败条件；
 *   - 新口径断言：picked 线必须是单段直线（d 只能是 M…L…）+ 箭头尖离目标座位 DOM 矩形 6px；
 *   - --control 改为 window.__AIM_FORCE_CURVE=true（把 picked 线强制画成二次贝塞尔），
 *     必须让「单段直线」断言报错，否则退出码 1，证明新断言有效。
 *
 * 夹具（与 tools/layout_check.js --aim-far 同口径）：
 *   5p 身份局，人类选【杀】后把候选扩到全部存活座位，给「离自己立绘最远」的目标座位
 *   挂青釭剑（武器）+ 仁王盾（防具）两个外挂装备标签，再点该远目标，进入静态选目标态。
 *
 * 用法：
 *   node tools/finish_review7_aim.js               # 3 视口：截图 + 像素校验 + 索引
 *   node tools/finish_review7_aim.js --vp=792x323  # 单视口
 *   node tools/finish_review7_aim.js --dump        # 只打印状态/几何，不截图
 *   node tools/finish_review7_aim.js --control     # 对照组：window.__AIM_FORCE_CURVE=true（证明直线断言会报错，不截图）
 *
 * 产物（out/ui/latest/，不入库）：
 *   r7_aim_far_<vp>.jpg                  far 整图（JPEG q70，deviceScaleFactor 1）
 *   r7_aim_far_<vp>_arrow4x.png          箭头 + 目标装备标签区域 4 倍放大（LANCZOS）
 *   r7_aim_index.json                    每张图的像素校验与几何：箭头尖、是否单段直线、tip 距离、终点边
 *                                        （superseded 历史字段：避让命中、标签像素橙色计数）
 *
 * 像素校验：在目标装备标签文字矩形取色，确认没有橙色线色（#E47816 / #E4BD26 及其近似）；
 * 另记箭头三角与标签矩形是否相交、选中【杀】花色/点数角标是否被线擦过（软避让计数）。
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
const SEED = Number(argv.seed || 20261201);
const CONTROL = !!argv.control;
const DUMP = !!argv.dump;
const VPS = [[792, 323], [915, 412], [998, 448]].filter((v) => !argv.vp || argv.vp === v.join('x'));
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

async function startGame(page) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ seed }) => {
    document.querySelector('#seg-mode [data-mode="5p"]').click();
    const d = document.querySelector('#seg-dual [data-dual="off"]');
    if (d && !d.classList.contains('is-on')) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    const n = Date.now; Date.now = () => seed;
    document.getElementById('btn-start').click();
    Date.now = n;
  }, { seed: SEED });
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

/* 远目标夹具：候选扩到全部存活座位 → 目标座位挂青釭剑 + 仁王盾 → 选【杀】→ 点最远座位。 */
async function buildFarAim(page) {
  return page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    if (!req || !Array.isArray(req.actions)) return { error: '没有 play 请求' };
    const seq0 = (window.__r7seq = (window.__r7seq || 997000));
    let seq = seq0;
    const mk = (name, suit, rank) => g.makeCard(name, suit, rank, ++seq);
    const sha = mk('sha', 'club', 7);
    me.hand.push(sha);
    const alive = g.players.filter((q) => q.seat !== me.seat && q.alive);
    if (!alive.length) return { error: '没有存活对手' };
    const cands = alive.map((q) => q.seat);
    req.actions.push({ kind: 'card', subcards: [sha.id], as: 'sha', skill: null, label: '【杀】', targetCandidates: cands, minTargets: 1, maxTargets: 1, needsTargets: true });
    SGS_UI.render(g);
    await sleep(160);
    // 远目标 = 座位中心离自己立绘中心最远的存活座位（792 下即左外侧装备栏那个）。
    const pr = document.getElementById('me-portrait');
    const prr = pr ? pr.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight, width: 0, height: 0 };
    const px = prr.left + prr.width / 2, py = prr.top + prr.height / 2;
    const ranked = Array.from(document.querySelectorAll('#seats .seat')).map((el) => {
      const r = el.getBoundingClientRect();
      const pl = g.players.find((q) => String(q.seat) === String(el.dataset.seat));
      return { seat: el.dataset.seat, alive: !!(pl && pl.alive), eqCls: el.className, d: Math.hypot(r.left + r.width / 2 - px, r.top + r.height / 2 - py) };
    }).filter((x) => x.alive).sort((a, b) => b.d - a.d);
    const farSeat = ranked.length ? ranked[0].seat : null;
    const tp = g.players.find((q) => String(q.seat) === String(farSeat));
    if (!tp) return { error: '远目标座位找不到' };
    tp.equips = tp.equips || {};
    if (!tp.equips.weapon) tp.equips.weapon = mk('qinggang', 'spade', 6);
    if (!tp.equips.armor) tp.equips.armor = mk('renwang', 'club', 2);
    window.__aimFar = { seat: farSeat, weapon: 'qinggang', armor: 'renwang' };
    SGS_UI.render(g);
    await sleep(160);
    // 选【杀】：点击手牌进入选目标态（有卡牌选择弹窗时选「杀」）。
    const cardEl = document.querySelector('.hand-card[data-cid="' + sha.id + '"]');
    if (!cardEl) return { error: '手牌里找不到注入的【杀】', hand: me.hand.length, cards: document.querySelectorAll('.hand-card').length };
    cardEl.click();
    await sleep(280);
    const chooser = document.getElementById('card-chooser');
    if (chooser && chooser.classList.contains('is-open')) {
      const opts = Array.from(chooser.querySelectorAll('[data-cc]'));
      const want = opts.find((o) => /杀|火杀|雷杀/.test(o.textContent)) || opts[0];
      if (want) { want.click(); await sleep(300); }
    }
    const seatEl = document.querySelector('#seats .seat[data-seat="' + farSeat + '"]');
    if (!seatEl || !seatEl.classList.contains('seat-targetable')) {
      return { error: '远目标座位不可点', seat: farSeat, targetable: document.querySelectorAll('#seats .seat-targetable').length };
    }
    seatEl.click();
    await sleep(420);
    return { seat: farSeat, eqClass: seatEl.className, ranked: ranked.map((x) => ({ seat: x.seat, d: +x.d.toFixed(1), eq: /eq-left/.test(x.eqCls) ? 'left' : /eq-right/.test(x.eqCls) ? 'right' : 'bottom' })), targetable: document.querySelectorAll('#seats .seat-targetable').length };
  });
}

/* 页面内状态快照：几何 + 与 layout_check 同口径的硬/软避让重算 + 取色矩形。 */
function captureState(control) {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const layer = document.getElementById('aim-layer');
  const L = layer.getBoundingClientRect();
  const paths = Array.from(layer.querySelectorAll('path')).filter((p) => !p.closest('defs'));
  const linePaths = paths.filter((p) => /(^|\s)aim-stroke(\s|$)/.test(String(p.getAttribute('class') || '')));
  const picked = document.querySelector('#seats .seat-picked');
  const targetSeat = picked ? picked.dataset.seat : null;
  const tSeat = picked;
  const sr = tSeat ? R(tSeat) : null;
  const outPaths = linePaths.map((p) => {
    const cls = String(p.getAttribute('class') || '');
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const s0 = p.getPointAtLength(0), e0 = p.getPointAtLength(total), back = p.getPointAtLength(Math.max(0, total - 1.5));
    const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    const mk = mm ? document.getElementById(mm[1]) : null;
    const mw = mk ? parseFloat(mk.getAttribute('markerWidth')) || 0 : 0;
    const cs = getComputedStyle(p);
    return {
      cls: cls, len: +total.toFixed(1), d: String(p.getAttribute('d') || ''),
      start: [+(L.left + s0.x).toFixed(1), +(L.top + s0.y).toFixed(1)],
      end: [+(L.left + e0.x).toFixed(1), +(L.top + e0.y).toFixed(1)],
      tip: [+(L.left + e0.x + Math.cos(ang) * mw).toFixed(1), +(L.top + e0.y + Math.sin(ang) * mw).toFixed(1)],
      dir: [+Math.cos(ang).toFixed(4), +Math.sin(ang).toFixed(4)],
      marker: mm ? mm[1] : null, markerWidth: mw, strokeWidth: cs.strokeWidth, stroke: cs.stroke, filter: cs.filter,
    };
  });
  // 目标座位外挂装备文字（取色矩形 + 硬避让矩形）
  const equipLabels = [], allEquipLabels = [];
  Array.from(document.querySelectorAll('#seats .seat')).forEach((seat) => {
    Array.from(seat.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')).forEach((tag) => {
      if (!vis(tag)) return;
      const rec = { seat: seat.dataset.seat, kind: /(^|\s)eq-sr(\s|$)/.test(String(tag.className)) ? 'eqsr' : 'eqname', text: String(tag.textContent || '').trim(), r: R(tag) };
      allEquipLabels.push(rec);
      if (seat.dataset.seat === targetSeat) equipLabels.push(rec);
    });
  });
  const obstacles = [];
  Array.from(document.querySelectorAll('#seats .seat')).forEach((seat) => {
    if (!vis(seat)) return;
    const r = R(seat);
    obstacles.push({ kind: 'face', seat: seat.dataset.seat, r: { l: r.l + r.w * 0.2, t: r.t + r.h * 0.15, r: r.l + r.w * 0.8, b: r.t + r.h * 0.7 } });
    const nm = seat.querySelector('.seat-name');
    if (nm && vis(nm)) obstacles.push({ kind: 'name', seat: seat.dataset.seat, r: R(nm) });
    const od = seat.querySelector('.seat-target-order');
    if (od && vis(od)) obstacles.push({ kind: 'order', seat: seat.dataset.seat, r: R(od) });
    if (!control) {
      Array.from(seat.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')).forEach((tag) => {
        if (vis(tag)) obstacles.push({ kind: 'equip', seat: seat.dataset.seat, r: R(tag) });
      });
    }
  });
  const selCard = document.querySelector('#hand .hand-card.is-selected');
  const soft = [];
  if (selCard) {
    const nm = selCard.querySelector('.hc-name');
    if (nm && vis(nm)) obstacles.push({ kind: 'handname', seat: null, r: R(nm) });
    if (!control) {
      const ck = selCard.querySelector('.hc-check');
      if (ck && vis(ck)) obstacles.push({ kind: 'handcheck', seat: null, r: R(ck) });
      Array.from(selCard.querySelectorAll('.hc-suit,.hc-rank')).forEach((tag) => {
        if (vis(tag)) soft.push({ kind: 'handcorner', seat: null, r: R(tag), text: String(tag.textContent || '').trim() });
      });
    }
  }
  Array.from(document.querySelectorAll('#hand .hand-card')).forEach((card) => {
    if (card === selCard || !vis(card)) return;
    const r = R(card);
    soft.push({ kind: 'handtop', seat: null, r: { l: r.l, t: r.t, r: r.r, b: r.t + r.h * 0.25 } });
  });
  // 与 layout_check 同口径重算：膨胀 = strokeWidth/2 + drop-shadow 半径 + 2
  // 复核9 V1 superseded：避让命中只做诊断留档，变量名也去掉旧口径。
  let supersededHardCount = 0, supersededSoftCount = 0;
  const hardHits = [], softHits = [];
  const pickedPath = outPaths.find((p) => /(^|\s)is-picked(\s|$)/.test(p.cls) && p.markerWidth > 0);
  outPaths.forEach((info) => {
    if (!/(^|\s)(is-picked|is-hover|is-candidate)(\s|$)/.test(info.cls)) return;
    const p = linePaths[outPaths.indexOf(info)];
    const cs = getComputedStyle(p);
    const sw = parseFloat(cs.strokeWidth) || 0;
    const m = /drop-shadow\([^)]*?(\d+(?:\.\d+)?)px\)/.exec(cs.filter || '');
    const glow = m ? parseFloat(m[1]) || 0 : 0;
    const inflate = sw / 2 + glow + 2;
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const n = Math.max(8, Math.ceil(total / 2));
    let bad = null;
    const seen = new Set();
    for (let i = 0; i <= n && !bad; i++) {
      const pt = p.getPointAtLength(total * i / n);
      const x = L.left + pt.x, y = L.top + pt.y;
      for (let k = 0; k < obstacles.length; k++) {
        const r = obstacles[k].r;
        if (x > r.l - inflate && x < r.r + inflate && y > r.t - inflate && y < r.b + inflate) { bad = obstacles[k]; break; }
      }
      if (bad) break;
      for (let k = 0; k < soft.length; k++) {
        const r = soft[k].r;
        if (x > r.l - inflate && x < r.r + inflate && y > r.t - inflate && y < r.b + inflate) seen.add(k);
      }
    }
    if (bad) { supersededHardCount += 1; hardHits.push({ cls: info.cls, kind: bad.kind, seat: bad.seat, inflate: +inflate.toFixed(1) }); }
    if (seen.size) { supersededSoftCount += 1; softHits.push({ cls: info.cls, kinds: [...seen].map((k) => soft[k].kind) }); }
  });
  // 箭头三角（底边 → 尖端）与目标装备标签文字是否相交
  let arrowLabelHit = null;
  if (pickedPath && equipLabels.length) {
    const ux = pickedPath.dir[0], uy = pickedPath.dir[1], vx = -uy, vy = ux;
    const baseW = 11;
    for (let s = 0; s <= pickedPath.markerWidth + 0.5 && !arrowLabelHit; s += 1) {
      const half = (baseW / 2) * Math.max(0, 1 - s / pickedPath.markerWidth);
      for (let o = -half; o <= half + 0.01 && !arrowLabelHit; o += 1) {
        const x = pickedPath.end[0] + ux * s + vx * o;
        const y = pickedPath.end[1] + uy * s + vy * o;
        for (const rec of equipLabels) {
          const r = rec.r;
          if (x > r.l - 0.5 && x < r.r + 0.5 && y > r.t - 0.5 && y < r.b + 0.5) { arrowLabelHit = { seat: rec.seat, kind: rec.kind, at: [+x.toFixed(1), +y.toFixed(1)] }; break; }
        }
      }
    }
  }
  // 终点所在边：比较尖端到座位四边的距离
  let edge = null;
  if (pickedPath && sr) {
    const t = pickedPath.tip;
    const d = { left: Math.abs(t[0] - sr.l), right: Math.abs(t[0] - sr.r), top: Math.abs(t[1] - sr.t), bottom: Math.abs(t[1] - sr.b) };
    edge = Object.keys(d).sort((a, b) => d[a] - d[b])[0];
  }
  // 复核9 V1 新口径：单段直线 + 箭头尖离目标座位 DOM 矩形 6px。
  const straight = pickedPath ? /^M\s+-?[\d.]+\s+-?[\d.]+\s+L\s+-?[\d.]+\s+-?[\d.]+$/.test(String(pickedPath.d || '').trim()) : null;
  let tipDist = null;
  if (pickedPath && sr) {
    const t = pickedPath.tip;
    const dx = Math.max(sr.l - t[0], 0, t[0] - sr.r), dy = Math.max(sr.t - t[1], 0, t[1] - sr.b);
    tipDist = +Math.sqrt(dx * dx + dy * dy).toFixed(2);
  }
  const stats = (typeof SGS_UI._aimStats === 'function') ? SGS_UI._aimStats() : null;
  return {
    gameSeed: SGS_UI._state().game.seed,
    target: targetSeat,
    targetName: (() => { const g = SGS_UI._state().game; const p = g.players.find((q) => String(q.seat) === String(targetSeat)); return p && p.general ? p.general.name : null; })(),
    picked: !!picked,
    orderVisible: !!(picked && picked.querySelector('.seat-target-order') && Number(getComputedStyle(picked.querySelector('.seat-target-order')).opacity) > 0.5),
    seatinfo: sr ? { l: +sr.l.toFixed(1), t: +sr.t.toFixed(1), r: +sr.r.toFixed(1), b: +sr.b.toFixed(1), eqClass: picked.className } : null,
    paths: outPaths, pickedTip: pickedPath ? pickedPath.tip : null, targetEdge: edge,
    straight: straight, tipDist: tipDist,
    equipLabels: equipLabels, allEquipCount: allEquipLabels.length,
    // 以下三项是复核5～8 的避让口径，复核9 V1 起 superseded，仅留档、不断言。
    supersededAvoidance: { arrowLabelHit: arrowLabelHit, hardHitCount: supersededHardCount, hardHits: hardHits, softHitCount: supersededSoftCount, softHits: softHits },
    obstacles: obstacles.map((o) => ({ kind: o.kind, seat: o.seat })), soft: soft.map((o) => o.kind),
    stats: stats ? { drawn: stats.drawn, skippedNear: stats.skippedNear } : null,
    seats: Array.from(document.querySelectorAll('#seats .seat')).filter(vis).map((el) => {
      const r = R(el); return { seat: el.dataset.seat, l: +r.l.toFixed(1), t: +r.t.toFixed(1), r: +r.r.toFixed(1), b: +r.b.toFixed(1), cls: el.className };
    }),
    viewport: { w: innerWidth, h: innerHeight, phone: innerHeight <= 640 },
  };
}

/* 截图帧像素校验（Pillow）：装备标签文字区域不得出现橙色线色；另记角标软避让取色。 */
function pixelChecks(entries) {
  const py = String.raw`
import json, sys
from PIL import Image
def dist(c, t):
    return ((c[0]-t[0])**2 + (c[1]-t[1])**2 + (c[2]-t[2])**2) ** 0.5
LINE = [(228,120,22), (228,189,38)]   # #E47816 / #E4BD26
CORE = (244,255,222)                  # #F4FFDE 白芯
def orangeish(c):
    if not (c[0] - c[2] > 60 and c[0] > 150 and c[1] < 210): return False
    return min(dist(c, t) for t in LINE) <= 42
def coreish(c):
    return dist(c, CORE) <= 30 and c[1] > 235
out = []
for e in json.load(open(sys.argv[1])):
    rec = {'vp': e['vp'], 'png': e['png'], 'labels': []}
    img = Image.open(e['png']).convert('RGB'); px = img.load(); W, H = img.size
    tol = 2  # 标签矩形内取色不内缩（文字本身也属于标签区）
    for lab in e['labels']:
        r = lab['r']
        x0, x1 = int(round(r['l'])) + tol, int(round(r['r'])) - tol
        y0, y1 = int(round(r['t'])) + tol, int(round(r['b'])) - tol
        orange = core = 0
        sample = 0
        for y in range(max(0, y0), min(H, y1 + 1)):
            for x in range(max(0, x0), min(W, x1 + 1)):
                sample += 1
                c = px[x, y]
                if orangeish(c): orange += 1
                elif coreish(c): core += 1
        rec['labels'].append({'seat': lab['seat'], 'kind': lab['kind'], 'text': lab['text'],
                              'rect': [x0, y0, x1, y1], 'sample': sample,
                              'orangeLine': orange, 'coreLine': core})
    rec['labelOrange'] = sum(l['orangeLine'] for l in rec['labels'])
    rec['labelCore'] = sum(l['coreLine'] for l in rec['labels'])
    # 箭头三角区域（沿轴 base→tip）内是否出现标签文字的非橙像素统计，用于人工核对放大图
    # 复核9 V1 superseded：直线允许压过装备标签，标签内出现橙色不再算失败，仅留档。
    rec['pass'] = None
    rec['supersededLabelOrangeZero'] = rec['labelOrange'] == 0
    out.append(rec)
print(json.dumps(out, ensure_ascii=False))
`;
  const inFile = path.join(TMP, 'pixel-in.json');
  fs.writeFileSync(inFile, JSON.stringify(entries, null, 1));
  const res = execFileSync('python3', ['-c', py, inFile], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return JSON.parse(res);
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling'] });
  const rows = [], pixelEntries = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const vp of VPS) {
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      let ok = false, lastErr = null;
      for (let attempt = 0; attempt < 4 && !ok; attempt++) {
        try {
          const seed = await startGame(page);
          if (CONTROL) await page.evaluate(() => { window.__AIM_FORCE_CURVE = true; });
          const fx = await buildFarAim(page);
          if (fx.error) throw new Error(fx.error + ' ' + JSON.stringify(fx));
          const st = await page.evaluate(captureState, CONTROL);
          if (!st.picked || !st.orderVisible) throw new Error('目标态未建立');
          if (!st.pickedTip) throw new Error('没有 picked 瞄准线');
          const id = vp.join('x');
          if (CONTROL) {
            // 对照组：强制弯曲后「单段直线」断言必须报错，否则检测无效。
            const detected = st.straight === false;
            console.log('R7_CONTROL', JSON.stringify({ switch: '__AIM_FORCE_CURVE', viewport: id, d: st.paths.find((p) => /(^|\s)is-picked(\s|$)/.test(p.cls) && p.markerWidth > 0).d, straight: st.straight, tipDist: st.tipDist, detected: detected }));
            if (!detected) { console.log('R7_CONTROL_FAIL 强制弯曲后直线断言没有报错'); process.exit(1); }
            ok = true; continue;
          }
          if (st.straight !== true) throw new Error('picked 线不是单段直线：' + ((st.paths.find((p) => /(^|\s)is-picked(\s|$)/.test(p.cls)) || {}).d));
          if (!(st.tipDist >= 5.4 && st.tipDist <= 6.6)) throw new Error('箭头尖离目标座位外沿不是 6px：' + st.tipDist);
          if (DUMP) {
            console.log('R7_DUMP', id, JSON.stringify({
              seed: seed, fixture: fx, target: st.target, targetName: st.targetName, seatinfo: st.seatinfo,
              tip: st.pickedTip, edge: st.targetEdge, seats: st.seats, equipLabels: st.equipLabels.map((l) => ({ text: l.text, kind: l.kind, r: l.r })),
              paths: st.paths.map((p) => ({ cls: p.cls, len: p.len, start: p.start, end: p.end, tip: p.tip, dir: p.dir, mw: p.markerWidth, d: p.d })),
              straight: st.straight, tipDist: st.tipDist, supersededAvoidance: st.supersededAvoidance, stats: st.stats,
            }));
            ok = true; continue;
          }
          // 空闲断言：允许静态瞄准线（选目标态），阶段大字/飞行牌/toast 等仍必须没有。
          await page.mouse.move(2, 2);
          const wait = await idle.waitForIdle(page, 8000, { allowAim: true });
          if (!wait.idle) throw new Error('截图前未空闲：' + wait.residue.join(','));
          const jpg = path.join(OUT, 'r7_aim_far_' + id + '.jpg');
          const png = path.join(TMP, 'r7_aim_far_' + id + '.png');
          await idle.shot(page, jpg, { label: 'Z2 far ' + id, type: 'jpeg', quality: 72, allowAim: true });
          await page.screenshot({ path: png, type: 'png' });
          // 放大区域：箭头三角 + 目标装备标签文字的并集，向右下留 10px
          const boxes = st.equipLabels.map((l) => l.r).concat([{ l: st.pickedTip[0] - 18, t: st.pickedTip[1] - 18, r: st.pickedTip[0] + 18, b: st.pickedTip[1] + 18 }]);
          const u = boxes.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
          const pad = 8;
          const clip = {
            x: Math.max(0, Math.floor(u.l - pad)), y: Math.max(0, Math.floor(u.t - pad)),
            width: Math.min(vp[0] - Math.max(0, Math.floor(u.l - pad)), Math.ceil(u.r - u.l + pad * 2)),
            height: Math.min(vp[1] - Math.max(0, Math.floor(u.t - pad)), Math.ceil(u.b - u.t + pad * 2)),
          };
          const clipPng = path.join(TMP, 'r7_aim_far_' + id + '_arrow.png');
          await page.screenshot({ path: clipPng, type: 'png', clip: clip });
          const zoomed = path.join(OUT, 'r7_aim_far_' + id + '_arrow4x.png');
          execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width*4, im.height*4), Image.LANCZOS).save(sys.argv[2])
`, clipPng, zoomed], { encoding: 'utf8' });
          pixelEntries.push({ vp: id, png: png, labels: st.equipLabels });
          rows.push({ viewport: id, seed: seed, fixture: fx, target: st.target, targetName: st.targetName, seatinfo: st.seatinfo,
            file: rel(jpg), zoom: rel(zoomed), clip: clip, tip: st.pickedTip, edge: st.targetEdge,
            straight: st.straight, tipDist: st.tipDist, supersededAvoidance: st.supersededAvoidance,
            stats: st.stats, equipLabels: st.equipLabels.map((l) => ({ text: l.text, kind: l.kind, r: l.r })),
            paths: st.paths.map((p) => ({ cls: p.cls, len: p.len, start: p.start, end: p.end, tip: p.tip, markerWidth: p.markerWidth, strokeWidth: p.strokeWidth })) });
          console.log('R7_SHOT', id, 'target=' + st.target + '/' + (st.targetName || ''), 'edge=' + st.targetEdge,
            'tip=' + st.pickedTip.join(','), 'straight=' + st.straight, 'tipDist=' + st.tipDist,
            'skippedNear=' + (st.stats && st.stats.skippedNear), 'labels=' + st.equipLabels.map((l) => l.text).join('/'), rel(jpg), rel(zoomed));
          ok = true;
        } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), (e.message || '').slice(0, 300)); await sleep(400); }
      }
      if (!ok) throw new Error(vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
    }
  } finally { await browser.close(); }
  // 对照组只验证「直线断言会报错」，不写索引、不覆盖历史取证结果。
  if (CONTROL) { console.log('R7_CONTROL_OK __AIM_FORCE_CURVE 已让「单段直线」断言报错，检测有效'); return; }
  if (DUMP) { console.log('R7_DUMP_OK', VPS.map((v) => v.join('x')).join(',')); return; }
  const px = pixelEntries.length ? pixelChecks(pixelEntries) : [];
  px.forEach((c) => { const row = rows.find((r) => r.viewport === c.vp); if (row) row.pixel = c; });
  const idx = path.join(OUT, 'r7_aim_index.json');
  fs.writeFileSync(idx, JSON.stringify({
    task: 'review7 Z2 远目标瞄准线 vs 目标外挂装备标签',
    generated: new Date().toISOString(), base: BASE, seed: SEED, control: CONTROL,
    superseded: '复核9 V1 起目标线一律直线、允许压过装备标签：hardFail/softMiss/arrowLabelHit/标签像素无橙色均为历史口径，只留档',
    note: '5p 身份局；目标座位 = 离自己立绘最远的存活座位（792 下为左外侧装备栏），挂青釭剑 + 仁王盾；像素校验在 PNG 上取色，橙线口径 #E47816 / #E4BD26；新断言 = 单段直线 + tip 6px',
    records: rows,
  }, null, 1));
  try { fs.readdirSync(TMP).filter((f) => /^r7_aim_far_.*\.(png|json)$/.test(f)).forEach((f) => fs.rmSync(path.join(TMP, f), { force: true })); } catch (e) { /* ignore */ }
  console.log('R7_PIXEL', JSON.stringify(px.map((c) => ({ vp: c.vp, orange: c.labelOrange, core: c.labelCore, supersededPass: c.supersededLabelOrangeZero }))));
  console.log('R7_OK', rows.length, rel(idx));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
