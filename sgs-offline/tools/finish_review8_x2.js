#!/usr/bin/env node
/* 复核8 X2：强制「换另一侧 / 上沿」分支的瞄准线夹具。
 *
 * 【复核9 V1 起 superseded】2026-12-02 用户决定「目标线一律直线」：终点候选
 *   （ray/left/right/top/bottom）、bend=999 绕行、aimEndCandidates 全部删除，
 *   picked 线对同一目标只有唯一解（目标矩形外沿外 6px）。本文件保留四标签夹具
 *   （5p seat3 挂 青釭剑/仁王盾/赤兔/的卢）与 3 视口截图，但断言改成新口径：
 *   picked 线必须是单段直线（d 只能是 M…L…）、箭头尖离目标座位 DOM 矩形 6px；
 *   旧的「必须走到另一侧/上沿」断言已标注 superseded，不再判失败。
 *   同一批 superseded 的还有：hardFail（线与座位脸/名字条/装备标签相交计数）与
 *   pixel.pass（装备标签矩形内橙色像素 ==0）—— 直线允许直接压过这些元素，
 *   这两项只作为历史记录保留，不再作为通过条件。
 *
 * 夹具：5p 身份局，人类选【杀】后候选扩到全部存活；目标座位（默认 seat 3）挂满
 *   青釭剑（武器）、仁王盾（防具）、赤兔（-1 马）、的卢（+1 马）四个外挂标签，
 *   目标左侧外挂栏正好挡住原射线落点。UI 端在标准弧度都穿脸时会再走一条
 *   「绕到座位外侧、从下方进入」的控制点路线；检测端读取 SGS_UI._aimStats().lastEnds
 *   记录每个终点候选（ray / left / right / top / bottom）与实际退回金圈次数。
 *   （以上为复核8 历史行为；复核9 V1 起终点候选/绕行已删除，lastEnds 不再存在，
 *     检测端改读 picked path 自身几何。）
 *
 * 用法：
 *   node tools/finish_review8_x2.js                    # 792/915/997 三视口截图 + 断言 + 索引
 *   node tools/finish_review8_x2.js --vp=792x323
 *   node tools/finish_review8_x2.js --dump             # 只打印状态，不截图
 *
 * 产物（out/ui/latest/，不入库）：
 *   r8_x2_<vp>.jpg               整图（JPEG q72）
 *   r8_x2_<vp>_arrow4x.png       箭头 + 目标装备标签区域 4 倍放大（LANCZOS）
 *   r8_x2_index.json             每个视口的终点候选、退回金圈次数、尖端离座位、像素校验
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
const DUMP = !!argv.dump;
const TARGET_SEAT = String(argv.seat || '3');
const VPS = [[792, 323], [915, 412], [997, 448]].filter((v) => !argv.vp || argv.vp === v.join('x'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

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

/* 四个外挂标签夹具：目标座位挂满武器/防具/+1 马/-1 马，候选扩到全部存活，再点目标。 */
async function buildSwitchAim(page, targetSeat) {
  return page.evaluate(async (seat) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    if (!req || !Array.isArray(req.actions)) return { error: '没有 play 请求' };
    const seq0 = (window.__r8seq = (window.__r8seq || 998000));
    let seq = seq0;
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
    window.__x2seat = String(seat);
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

function captureState() {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const layer = document.getElementById('aim-layer');
  const L = layer.getBoundingClientRect();
  const picked = document.querySelector('#seats .seat-picked');
  const targetSeat = picked ? picked.dataset.seat : null;
  const sr = picked ? R(picked) : null;
  const linePaths = Array.from(layer.querySelectorAll('path')).filter((p) => !p.closest('defs') && /(^|\s)aim-stroke(\s|$)/.test(String(p.getAttribute('class') || '')));
  const paths = linePaths.map((p) => {
    const cls = String(p.getAttribute('class') || '');
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const s0 = p.getPointAtLength(0), e0 = p.getPointAtLength(total), back = p.getPointAtLength(Math.max(0, total - 1.5));
    const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    const mk = mm ? document.getElementById(mm[1]) : null;
    const mw = mk ? parseFloat(mk.getAttribute('markerWidth')) || 0 : 0;
    return {
      cls: cls, len: +total.toFixed(1), d: String(p.getAttribute('d') || ''),
      start: [+(L.left + s0.x).toFixed(1), +(L.top + s0.y).toFixed(1)],
      end: [+(L.left + e0.x).toFixed(1), +(L.top + e0.y).toFixed(1)],
      tip: [+(L.left + e0.x + Math.cos(ang) * mw).toFixed(1), +(L.top + e0.y + Math.sin(ang) * mw).toFixed(1)],
      dir: [+Math.cos(ang).toFixed(4), +Math.sin(ang).toFixed(4)],
      markerWidth: mw, strokeWidth: getComputedStyle(p).strokeWidth, filter: getComputedStyle(p).filter,
    };
  });
  const pickedPath = paths.find((p) => /(^|\s)is-picked(\s|$)/.test(p.cls) && p.markerWidth > 0) || null;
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
    Array.from(seat.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')).forEach((tag) => {
      if (vis(tag)) obstacles.push({ kind: 'equip', seat: seat.dataset.seat, r: R(tag) });
    });
  });
  let hardFail = 0, softMiss = 0;
  const hardHits = [];
  const pickedLine = linePaths[paths.findIndex((p) => p === pickedPath)];
  paths.forEach((info) => {
    if (!/(^|\s)(is-picked|is-hover|is-candidate)(\s|$)/.test(info.cls)) return;
    const p = linePaths[paths.indexOf(info)];
    const cs = getComputedStyle(p);
    const sw = parseFloat(cs.strokeWidth) || 0;
    const m = /drop-shadow\([^)]*?(\d+(?:\.\d+)?)px\)/.exec(cs.filter || '');
    const glow = m ? parseFloat(m[1]) || 0 : 0;
    const inflate = sw / 2 + glow + 2;
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    const n = Math.max(8, Math.ceil(total / 2));
    let bad = null;
    for (let i = 0; i <= n && !bad; i++) {
      const pt = p.getPointAtLength(total * i / n);
      const x = L.left + pt.x, y = L.top + pt.y;
      for (let k = 0; k < obstacles.length; k++) {
        const r = obstacles[k].r;
        if (x > r.l - inflate && x < r.r + inflate && y > r.t - inflate && y < r.b + inflate) { bad = obstacles[k]; break; }
      }
    }
    if (bad) { hardFail += 1; hardHits.push({ cls: info.cls, kind: bad.kind, seat: bad.seat }); }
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
          if (x > r.l - 0.5 && x < r.r + 0.5 && y > r.t - 0.5 && y < r.b + 0.5) { arrowLabelHit = { seat: rec.seat, kind: rec.kind }; break; }
        }
      }
    }
  }
  // 尖端到座位 DOM 矩形四边最近距离与所在边
  let edge = null, tipDist = null;
  if (pickedPath && sr) {
    const t = pickedPath.tip;
    const d = {
      left: Math.max(0, sr.l - t[0], t[0] - sr.r),
      right: Math.max(0, sr.l - t[0], t[0] - sr.r),
      top: Math.max(0, sr.t - t[1], t[1] - sr.b),
      bottom: Math.max(0, sr.t - t[1], t[1] - sr.b),
    };
    const dx = Math.max(sr.l - t[0], 0, t[0] - sr.r);
    const dy = Math.max(sr.t - t[1], 0, t[1] - sr.b);
    tipDist = +Math.sqrt(dx * dx + dy * dy).toFixed(2);
    const raw = { left: Math.abs(t[0] - sr.l), right: Math.abs(t[0] - sr.r), top: Math.abs(t[1] - sr.t), bottom: Math.abs(t[1] - sr.b) };
    edge = Object.keys(raw).sort((a, b) => raw[a] - raw[b])[0];
  }
  const stats = (typeof SGS_UI._aimStats === 'function') ? SGS_UI._aimStats() : null;
  // 复核9 V1：lastEnds / ends / fallback / softMiss 已随终点候选与避让逻辑删除；
  // 这里改成从 picked path 本身读几何（单段直线 + tip 距离），口径与新断言一致。
  const pickedEnd = pickedPath ? {
    edge: 'ray', bend: 0,
    straight: /^M\s+-?[\d.]+\s+-?[\d.]+\s+L\s+-?[\d.]+\s+-?[\d.]+$/.test(pickedPath.d.trim()),
    tip: pickedPath.tip, len: pickedPath.len, d: pickedPath.d,
  } : null;
  return {
    gameSeed: SGS_UI._state().game.seed,
    target: targetSeat,
    picked: !!picked,
    seatinfo: sr ? { l: +sr.l.toFixed(1), t: +sr.t.toFixed(1), r: +sr.r.toFixed(1), b: +sr.b.toFixed(1), eqClass: picked.className } : null,
    paths: paths, pickedTip: pickedPath ? pickedPath.tip : null, targetEdge: edge, tipDist: tipDist,
    equipLabels: equipLabels, allEquipCount: allEquipLabels.length,
    arrowLabelHit: arrowLabelHit, hardFail: hardFail, hardHits: hardHits,
    stats: stats ? { drawn: stats.drawn, skippedNear: stats.skippedNear } : null,
    pickedEnd: pickedEnd,
  };
}

function pixelChecks(entries) {
  const py = String.raw`
import json, sys
from PIL import Image
def dist(c, t):
    return ((c[0]-t[0])**2 + (c[1]-t[1])**2 + (c[2]-t[2])**2) ** 0.5
LINE = [(228,120,22), (228,189,38)]
CORE = (244,255,222)
def orangeish(c):
    if not (c[0] - c[2] > 60 and c[0] > 150 and c[1] < 210): return False
    return min(dist(c, t) for t in LINE) <= 42
def coreish(c):
    return dist(c, CORE) <= 30 and c[1] > 235
out = []
for e in json.load(open(sys.argv[1])):
    rec = {'vp': e['vp'], 'labels': []}
    img = Image.open(e['png']).convert('RGB'); px = img.load(); W, H = img.size
    for lab in e['labels']:
        r = lab['r']; x0, x1 = int(round(r['l'])) + 2, int(round(r['r'])) - 2
        y0, y1 = int(round(r['t'])) + 2, int(round(r['b'])) - 2
        orange = core = sample = 0
        for y in range(max(0, y0), min(H, y1 + 1)):
            for x in range(max(0, x0), min(W, x1 + 1)):
                sample += 1; c = px[x, y]
                if orangeish(c): orange += 1
                elif coreish(c): core += 1
        rec['labels'].append({'seat': lab['seat'], 'kind': lab['kind'], 'text': lab['text'], 'rect': [x0, y0, x1, y1], 'sample': sample, 'orangeLine': orange, 'coreLine': core})
    rec['labelOrange'] = sum(l['orangeLine'] for l in rec['labels'])
    rec['labelCore'] = sum(l['coreLine'] for l in rec['labels'])
    rec['pass'] = rec['labelOrange'] == 0
    out.append(rec)
print(json.dumps(out, ensure_ascii=False))
`;
  const inFile = path.join(TMP, 'r8_x2_pixel_in.json');
  fs.writeFileSync(inFile, JSON.stringify(entries, null, 1));
  const res = execFileSync('python3', ['-c', py, inFile], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  fs.rmSync(inFile, { force: true });
  return JSON.parse(res);
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'] });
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
          const fx = await buildSwitchAim(page, TARGET_SEAT);
          if (fx.error) throw new Error(fx.error + ' ' + JSON.stringify(fx));
          const st = await page.evaluate(captureState);
          if (!st.picked || !st.pickedTip) throw new Error('目标态/瞄准线未建立');
          const id = vp.join('x');
          if (DUMP) { console.log('R8_X2_DUMP', id, JSON.stringify({ seed: seed, fixture: fx, target: st.target, seatinfo: st.seatinfo, pickedTip: st.pickedTip, tipDist: st.tipDist, targetEdge: st.targetEdge, pickedEnd: st.pickedEnd, skippedNear: st.stats && st.stats.skippedNear, equipLabels: st.equipLabels, paths: st.paths })); ok = true; continue; }
          await page.mouse.move(2, 2);
          const wait = await idle.waitForIdle(page, 8000, { allowAim: true });
          if (!wait.idle) throw new Error('截图前未空闲：' + wait.residue.join(','));
          const jpg = path.join(OUT, 'r8_x2_' + id + '.jpg');
          const png = path.join(TMP, 'r8_x2_' + id + '.png');
          await idle.shot(page, jpg, { label: 'X2 switch ' + id, type: 'jpeg', quality: 72, allowAim: true });
          await page.screenshot({ path: png, type: 'png' });
          const boxes = st.equipLabels.map((l) => l.r).concat([{ l: st.pickedTip[0] - 20, t: st.pickedTip[1] - 20, r: st.pickedTip[0] + 20, b: st.pickedTip[1] + 20 }]);
          const u = boxes.reduce((a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
          const pad = 8;
          const clip = {
            x: Math.max(0, Math.floor(u.l - pad)), y: Math.max(0, Math.floor(u.t - pad)),
            width: Math.min(vp[0] - Math.max(0, Math.floor(u.l - pad)), Math.ceil(u.r - u.l + pad * 2)),
            height: Math.min(vp[1] - Math.max(0, Math.floor(u.t - pad)), Math.ceil(u.b - u.t + pad * 2)),
          };
          const clipPng = path.join(TMP, 'r8_x2_' + id + '_arrow.png');
          await page.screenshot({ path: clipPng, type: 'png', clip: clip });
          const zoomed = path.join(OUT, 'r8_x2_' + id + '_arrow4x.png');
          execFileSync('python3', ['-c', String.raw`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im.resize((im.width*4, im.height*4), Image.LANCZOS).save(sys.argv[2])
`, clipPng, zoomed], { encoding: 'utf8' });
          pixelEntries.push({ vp: id, png: png, labels: st.equipLabels });
          rows.push({ viewport: id, seed: seed, fixture: fx, target: st.target, seatinfo: st.seatinfo, pickedTip: st.pickedTip, tipDist: st.tipDist, targetEdge: st.targetEdge, pickedEnd: st.pickedEnd, skippedNear: st.stats && st.stats.skippedNear, hardFail: st.hardFail, hardHits: st.hardHits, arrowLabelHit: st.arrowLabelHit, equipLabels: st.equipLabels.map((l) => ({ text: l.text, kind: l.kind, r: l.r })), file: rel(jpg), zoom: rel(zoomed), clip: clip, paths: st.paths.map((p) => ({ cls: p.cls, len: p.len, tip: p.tip, d: p.d, straight: /^M\s+-?[\d.]+\s+-?[\d.]+\s+L\s+-?[\d.]+\s+-?[\d.]+$/.test(String(p.d || '').trim()) })) });
          console.log('R8_X2_SHOT', id, 'target=' + st.target, 'edge=' + st.targetEdge, 'straight=' + (st.pickedEnd && st.pickedEnd.straight), 'tip=' + st.pickedTip.join(','), 'tipDist=' + st.tipDist, 'skippedNear=' + (st.stats && st.stats.skippedNear), rel(jpg), rel(zoomed));
          ok = true;
        } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), (e.message || '').slice(0, 260)); await sleep(400); }
      }
      if (!ok) throw new Error(vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
    }
  } finally { await browser.close(); }
  if (DUMP) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ } return; }
  const px = pixelChecks(pixelEntries);
  px.forEach((c) => { const row = rows.find((r) => r.viewport === c.vp); if (row) row.pixel = c; });
  // 复核9 V1 新口径：终点只有唯一解（目标外沿外 6px），旧「必须走到另一侧/上沿」断言 superseded。
  const badStraight = rows.filter((r) => !(r.pickedEnd && r.pickedEnd.straight));
  const badTip = rows.filter((r) => !(r.tipDist != null && r.tipDist >= 5.4 && r.tipDist <= 6.6));
  const idx = path.join(OUT, 'r8_x2_index.json');
  fs.writeFileSync(idx, JSON.stringify({
    task: '复核8 X2 换边/上沿夹具（复核9 V1 起为直线口径：四标签 + 单段直线 + tip 6px）',
    generated: new Date().toISOString(), base: BASE, seed: SEED, targetSeat: TARGET_SEAT,
    superseded: '复核9 V1 删除终点候选（ray/left/right/top/bottom）、bend=999 绕行与 lastEnds；pickedEnd.edge 恒为 ray、bend 恒为 0',
    note: 'pickedEnd.straight 断言 d 只能是 M…L…；tipDist = 箭头尖到目标座位 DOM 矩形的最短距离，应为 6px',
    pixelNote: 'hardFail 与 pixel.pass（装备标签内橙色像素==0）是复核5～8 的避让口径，复核9 V1 起 superseded：直线允许压过装备标签，仅留档',
    badStraightViewports: badStraight.map((r) => r.viewport),
    badTipViewports: badTip.map((r) => r.viewport),
    records: rows,
  }, null, 1));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  console.log('R8_X2_PIXEL', JSON.stringify(rows.map((r) => ({ vp: r.viewport, orange: r.pixel && r.pixel.labelOrange, core: r.pixel && r.pixel.labelCore }))));
  console.log('R8_X2_OK', rows.length, 'straight=' + (badStraight.length === 0) + ' tip6px=' + (badTip.length === 0), rel(idx));
  if (badStraight.length) { console.log('R8_X2_FAIL picked 线不是单段直线：' + badStraight.map((r) => r.viewport).join(',')); process.exit(1); }
  if (badTip.length) { console.log('R8_X2_FAIL 箭头尖离目标外沿不是 6px：' + badTip.map((r) => r.viewport + '=' + r.tipDist).join(',')); process.exit(1); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
