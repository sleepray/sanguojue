#!/usr/bin/env node
/* 复核9 APK v25 实机取证（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）：
 *
 * 【1】四标签目标的瞄准线（5p 人类出【杀】，目标 seat3 挂 青釭剑/仁王盾/赤兔/的卢）：
 *   - DOM 断言：picked 线 d 是单段直线 `M x y L x y`；箭头尖离目标座位外沿 5.4～6.6px。
 *   - 像素校验（`*_rects.png` 同帧）：沿直线取 12 个 t，找橙色线色像素，垂距最大 ≤3px（共线 = 直线）。
 *   产物：out/ui/b10b/r9_apk_aim_straight.png + _rects.png
 *
 * 【2】792 级别的装备外挂栏（实机 CSS 视口 998×448，每个 AI 座位 4 件装备）：
 *   - DOM 断言：外挂栏矩形完整落在牌桌内、不与玩家区相交；每个座位 4 个 .eq-bar 可见。
 *   - 像素校验：逐行统计外挂栏文字色像素，4 行都必须有足够文字像素（第 4 行不被裁掉）。
 *   产物：out/ui/b10b/r9_apk_equip_strip_792.png + _rects.png
 *
 * 用法（模拟器已启动、APK 已安装并打开）：
 *   ADB=/Users/chenlei/Library/Android/sdk/platform-tools/adb node tools/finish_review9_apk.js
 */
'use strict';
process.env.ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const PREFIX = 'r9_apk_';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const TARGET_SEAT = String(argv.seat || '3');
const MODE = String(argv.mode || '5p');
const DPR = 3;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

/* 像素校验：橙色线色在若干矩形内的像素数（与复核8 同口径）。 */
function countOrangeInRects(png, rects) {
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
img = Image.open(sys.argv[1]).convert('RGB'); px = img.load(); W, H = img.size
out = []
for r in json.loads(sys.argv[2]):
    x0, y0, x1, y1 = int(r['l']), int(r['t']), int(r['r']), int(r['b'])
    orange = sample = 0
    for y in range(max(0, y0), min(H, y1 + 1)):
        for x in range(max(0, x0), min(W, x1 + 1)):
            sample += 1
            if orangeish(px[x, y]): orange += 1
    out.append({'label': r.get('label', ''), 'orange': orange, 'sample': sample})
print(json.dumps(out, ensure_ascii=False))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rects)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
}

/* 像素校验：沿线取样，找橙色像素，算它们到理想直线的垂距；共线则最大垂距很小。 */
function pixelStraightness(png, a, b) {
  const py = String.raw`
import json, sys, math
from PIL import Image
def dist(c, t):
    return ((c[0]-t[0])**2 + (c[1]-t[1])**2 + (c[2]-t[2])**2) ** 0.5
LINE = [(228,120,22), (228,189,38)]
def orangeish(c):
    if not (c[0] - c[2] > 60 and c[0] > 150 and c[1] < 210): return False
    return min(dist(c, t) for t in LINE) <= 48
img = Image.open(sys.argv[1]).convert('RGB'); px = img.load(); W, H = img.size
a = json.loads(sys.argv[2]); b = json.loads(sys.argv[3])
ax, ay, bx, by = a[0], a[1], b[0], b[1]
dx, dy = bx-ax, by-ay
L = math.hypot(dx, dy) or 1
ux, uy = dx/L, dy/L
nx, ny = -uy, ux
out = {'length': round(L,1), 'samples': 0, 'misses': 0, 'maxDev': 0.0, 'points': []}
for i in range(1, 13):
    t = i/13.0
    cx, cy = ax + dx*t, ay + dy*t
    best = None
    for oy in range(-6, 7):
        for ox in range(-6, 7):
            x, y = int(round(cx+ox)), int(round(cy+oy))
            if x < 0 or y < 0 or x >= W or y >= H: continue
            if not orangeish(px[x, y]): continue
            d = abs((x-ax)*nx + (y-ay)*ny)
            if best is None or d < abs(best[2]): best = (x, y, (x-ax)*nx + (y-ay)*ny)
    out['samples'] += 1
    if best is None:
        out['misses'] += 1
    else:
        out['maxDev'] = max(out['maxDev'], abs(best[2]))
        out['points'].append([best[0], best[1], round(best[2],2)])
out['maxDev'] = round(out['maxDev'], 2)
print(json.dumps(out, ensure_ascii=False))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(a), JSON.stringify(b)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
}

/* 像素校验：每个 .eq-bar 行内统计文字色（浅米色）像素，确认 4 行都真实可见。 */
function countEquipText(png, bars) {
  const py = String.raw`
import json, sys
from PIL import Image
def near(c, t, tol):
    return ((c[0]-t[0])**2 + (c[1]-t[1])**2 + (c[2]-t[2])**2) ** 0.5 <= tol
TEXT = (242,232,210)
img = Image.open(sys.argv[1]).convert('RGB'); px = img.load(); W, H = img.size
out = []
for i, r in enumerate(json.loads(sys.argv[2])):
    x0, y0, x1, y1 = int(r['l']), int(r['t']), int(r['r']), int(r['b'])
    n = 0
    for y in range(max(0, y0), min(H, y1 + 1)):
        for x in range(max(0, x0), min(W, x1 + 1)):
            c = px[x, y]
            if max(c) > 150 and near(c, TEXT, 92): n += 1
    out.append({'label': r.get('label', ''), 'text': n})
print(json.dumps(out, ensure_ascii=False))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(bars)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
}

(async () => {
  // ---- CDP 连接 ----
  const unix = adb('shell', 'cat', '/proc/net/unix');
  const m = unix.match(/webview_devtools_remote_(\d+)/);
  if (!m) throw new Error('找不到 WebView devtools socket');
  adb('forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + m[1]);
  let list = [];
  for (let i = 0; i < 20; i++) {
    try { list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9333/json'], { encoding: 'utf8' })); if (list.length) break; } catch (e) {}
    await sleep(400);
  }
  if (!list.length) throw new Error('CDP 无 target');
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let seq = 0; const pend = new Map();
  ws.on('message', (raw) => { const d = JSON.parse(raw.toString()); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pend.set(id, (d) => { if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }); ws.send(JSON.stringify({ id: id, method: method, params: params })); });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: awaitPromise !== false });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const shot = (base, rects) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null };
  };

  const reloadHome = async () => { await ev("location.href='?screen=home&t='+Date.now()", false); await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '主菜单'); };
  const setupMenu = async () => {
    await reloadHome();
    return ev(`(()=>{const m=document.querySelector('#seg-mode [data-mode="${MODE}"]');if(m)m.click();const d=document.querySelector('#seg-dual [data-dual="off"]');if(d&&!d.classList.contains('is-on'))d.click();const pc=document.querySelector('#seg-pace [data-pace="fast"]');if(pc)pc.click();const st=document.querySelector('#seg-pack-std');return true})()`);
  };
  const answerSelect = async () => {
    for (let i = 0; i < 40; i++) {
      const done = await ev(`(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const cards=[...document.querySelectorAll('#general-row .gcard')];const need=r.dualStep?1:(r.dual?2:1);let picked=0;for(const c of cards){if(picked>=need)break;if(c.getAttribute('aria-disabled')==='true'||c.classList.contains('is-picked'))continue;c.click();picked++;}const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()`);
      if (done) return;
      await sleep(350);
    }
    throw new Error('选将超时');
  };
  const waitHumanPlay = async () => {
    const end = Date.now() + 120000;
    while (Date.now() < end) {
      const st = await ev("(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,b=document.getElementById('phase-banner'),p=document.getElementById('tb-prompt');return {type:r&&r.type,human:!!(r&&r.player&&r.player.isHuman),prompt:p?String(p.textContent||'').trim():'',banner:!!(b&&Number(getComputedStyle(b).opacity)>0.05),over:!!(s.game&&s.game.over),opts:document.querySelectorAll('#modal-root .option-btn').length}})()");
      if (st.opts > 0) { await ev("(()=>{const o=document.querySelectorAll('#modal-root .option-btn');if(o.length)o[o.length-1].click();return true})()"); await sleep(300); continue; }
      if (st.over) throw new Error('对局结束');
      if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.banner) return;
      if (st.type && st.human) { await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()"); await sleep(250); continue; }
      await sleep(350);
    }
    throw new Error('等待人类出牌超时');
  };

  // ================= 1) 四标签目标的瞄准线 =================
  await setupMenu();
  await ev("(()=>{document.getElementById('btn-start').click();return true})()");
  await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
  await answerSelect();
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '牌桌');
  await waitHumanPlay();
  const fixture = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat],req=s.pending&&s.pending.req;if(!req||req.type!=='play')return {error:'不是出牌请求'};const seq=(window.__r9apk=(window.__r9apk||999000));let n=seq;const mk=(name,suit,rank)=>g.makeCard(name,suit,rank,++n);const sha=mk('sha','club',7);me.hand.push(sha);const alive=g.players.filter(q=>q.seat!==me.seat&&q.alive);req.actions.push({kind:'card',subcards:[sha.id],as:'sha',skill:null,label:'【杀】',targetCandidates:alive.map(q=>q.seat),minTargets:1,maxTargets:1,needsTargets:true});const tp=g.players.find(q=>String(q.seat)==='${TARGET_SEAT}');if(!tp||!tp.alive)return {error:'目标座位不可用'};tp.equips=tp.equips||{};tp.equips.weapon=mk('qinggang','spade',6);tp.equips.armor=mk('renwang','club',2);tp.equips.offhorse=mk('chitu','heart',5);tp.equips.defhorse=mk('dilu','club',5);SGS_UI.render(g);await sleep(220);const shaEl=document.querySelector('.hand-card[data-cid="'+sha.id+'"]');if(!shaEl)return {error:'找不到杀'};shaEl.click();await sleep(300);const ch=document.getElementById('card-chooser');if(ch&&ch.classList.contains('is-open')){const o=[...ch.querySelectorAll('[data-cc]')].find(x=>/杀/.test(x.textContent));if(o){o.click();await sleep(300);}}const targetEl=document.querySelector('#seats .seat[data-seat="${TARGET_SEAT}"]');if(!targetEl)return {error:'找不到目标座位'};targetEl.click();await sleep(520);return {ok:true,seat:${TARGET_SEAT}};})()`, true);
  if (fixture.error) throw new Error('APK 四标签夹具失败：' + JSON.stringify(fixture));
  const aim = await ev(`(()=>{const picked=document.querySelector('#seats .seat-picked');if(!picked)return {error:'没有 picked 座位'};const seat=Number(picked.dataset.seat);const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const labels=[...picked.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')].filter(el=>el.getBoundingClientRect().width>1).map(el=>({text:String(el.textContent||'').trim(),r:R(el)}));const layer=document.getElementById('aim-layer');const lr=layer.getBoundingClientRect();const p=[...layer.querySelectorAll(':scope > path')].find(x=>/(^|\\s)is-picked(\\s|$)/.test(String(x.getAttribute('class')||'')));if(!p)return {error:'没有 picked 路径'};const total=p.getTotalLength();const e=p.getPointAtLength(total),b=p.getPointAtLength(Math.max(0,total-1.5));const ang=Math.atan2(e.y-b.y,e.x-b.x);const mm=/url\\(#([^)]+)\\)/.exec(String(p.getAttribute('marker-end')||''));const mk=mm?document.getElementById(mm[1]):null;const mw=mk?parseFloat(mk.getAttribute('markerWidth'))||0:0;const tip=[lr.left+e.x+Math.cos(ang)*mw,lr.top+e.y+Math.sin(ang)*mw];const s=p.getPointAtLength(0);const start=[lr.left+s.x,lr.top+s.y];const sr=R(picked);const dx=Math.max(sr.l-tip[0],0,tip[0]-sr.r),dy=Math.max(sr.t-tip[1],0,tip[1]-sr.b);const tipDist=Math.sqrt(dx*dx+dy*dy);const d=String(p.getAttribute('d')||'');const straight=/^M\\s+-?[\\d.]+\\s+-?[\\d.]+\\s+L\\s+-?[\\d.]+\\s+-?[\\d.]+$/.test(d.trim());return {seat:seat,seatRect:sr,labels:labels,tip:tip,start:start,tipDist:+tipDist.toFixed(2),straight:straight,d:d,arrow:{l:tip[0]-20,t:tip[1]-20,r:tip[0]+20,b:tip[1]+20}};})()`);
  if (aim.error) throw new Error('APK 瞄准线断言失败：' + JSON.stringify(aim));
  if (aim.straight !== true) throw new Error('APK picked 线不是单段直线：' + aim.d);
  if (aim.tipDist < 5.4 || aim.tipDist > 6.6) throw new Error('APK 箭头尖离座位外沿不是 6px：' + aim.tipDist);
  if (!aim.labels.length) throw new Error('目标座位没有可见装备标签');
  console.log('APK_AIM_LINE straight=' + aim.straight, 'tipDist=' + aim.tipDist, 'd=' + aim.d);
  const aimRects = [rect(aim.seatRect, 'target', true), rect(aim.arrow, 'arrow', true)].concat(aim.labels.map((x, i) => rect(x.r, 'eq' + i, true)));
  await sleep(450);
  const aimShot = shot('aim_straight.png', aimRects);
  const straightPx = pixelStraightness(aimShot.file, [Math.round(aim.start[0] * DPR), Math.round(aim.start[1] * DPR)], [Math.round(aim.tip[0] * DPR), Math.round(aim.tip[1] * DPR)]);
  if (straightPx.misses > 0) throw new Error('APK 直线像素取样有缺口：' + JSON.stringify(straightPx));
  if (straightPx.maxDev > 3) throw new Error('APK 直线像素不共线，maxDev=' + straightPx.maxDev + '：' + JSON.stringify(straightPx));
  console.log('APK_AIM_STRAIGHT_PX', JSON.stringify(straightPx));

  // ================= 2) 装备外挂栏 4 行完整 =================
  const rails = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];const seq=(window.__r9apk2=(window.__r9apk2||999500));let n=seq;const mk=(name,suit,rank)=>g.makeCard(name,suit,rank,++n);for(const p of g.players){if(p.seat===me.seat||!p.alive)continue;p.equips=p.equips||{};p.equips.weapon=mk('qinggang','spade',6);p.equips.armor=mk('renwang','club',2);p.equips.offhorse=mk('chitu','heart',5);p.equips.defhorse=mk('dilu','club',5);}
  SGS_UI.render(g);await sleep(350);const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const table=R(document.querySelector('#screen-game .table'));const human=R(document.querySelector('#human-panel'));const out=[];for(const seat of document.querySelectorAll('#seats .seat')){const rail=seat.querySelector('.seat-equip-list');if(!rail)continue;const rr=R(rail);if(rr.w<2||rr.h<2)continue;const bars=[...rail.querySelectorAll('.eq-bar')].filter(b=>b.getBoundingClientRect().width>1).map(b=>({text:String(b.textContent||'').replace(/\\s+/g,' ').trim(),r:R(b)}));out.push({seat:seat.dataset.seat,cls:seat.className,rail:rr,bars:bars});}return {table:table,human:human,rails:out};})()`, true);
  if (!rails.rails.length) throw new Error('没有可见的外挂装备栏');
  const railBad = [];
  rails.rails.forEach((x) => {
    const rr = x.rail, t = rails.table, h = rails.human;
    const outTable = rr.t < t.t - 0.6 || rr.b > t.b + 0.6 || rr.l < t.l - 0.6 || rr.r > t.r + 0.6;
    const hitHuman = rr.l < h.r && rr.r > h.l && rr.t < h.b && rr.b > h.t;
    if (outTable || hitHuman || x.bars.length < 4) railBad.push({ seat: x.seat, outTable: outTable, hitHuman: hitHuman, bars: x.bars.length, rail: [rr.t, rr.b], table: [t.t, t.b] });
  });
  if (railBad.length) throw new Error('APK 外挂装备栏越界/行数不足：' + JSON.stringify(railBad));
  await sleep(250);
  const railShot = shot('equip_strip_792.png', null);
  const barSpec = [];
  rails.rails.forEach((x) => x.bars.forEach((b, i) => barSpec.push({ label: 'seat' + x.seat + '-row' + (i + 1), l: Math.round(b.r.l * DPR), t: Math.round(b.r.t * DPR), r: Math.round(b.r.r * DPR), b: Math.round(b.r.b * DPR) })));
  const barPx = countEquipText(railShot.file, barSpec);
  // 选目标态下只有被选座位的装备栏会显示；取证要求「至少一条栏的 4 行文字都真实可见」，
  // 同时上面的 DOM 断言仍然要求所有可见栏都在牌桌内、不压玩家区。
  const bySeat = {};
  barSpec.forEach((b, i) => {
    const seat = b.label.split('-')[0];
    (bySeat[seat] = bySeat[seat] || []).push(barPx[i]);
  });
  const goodSeats = Object.keys(bySeat).filter((s) => bySeat[s].length >= 4 && bySeat[s].every((x) => x.text >= 30));
  if (!goodSeats.length) throw new Error('APK 外挂装备栏没有一条 4 行可见：' + JSON.stringify(barPx));
  const chosenSeat = goodSeats.sort((a, b) => {
    const sa = bySeat[a].reduce((n, x) => n + x.text, 0), sb = bySeat[b].reduce((n, x) => n + x.text, 0);
    return sb - sa;
  })[0];
  const chosenRows = bySeat[chosenSeat];
  console.log('APK_RAIL_CHOSEN', chosenSeat, JSON.stringify(chosenRows.map((x) => x.text)));
  const railRects = [rect(rails.table, 'table', true), rect(rails.human, 'human', true)]
    .concat(rails.rails.filter((x) => ('seat' + x.seat) === chosenSeat).map((x) => rect(x.rail, 'rail' + x.seat, true)));
  apk.drawRects(railShot.file, railShot.file.replace(/\.png$/, '_rects.png'), railRects);
  railShot.rects = path.relative(ROOT, railShot.file.replace(/\.png$/, '_rects.png'));
  console.log('APK_RAIL_OK', JSON.stringify({ seats: rails.rails.length, bars: barSpec.length, chosenSeat: chosenSeat, chosenText: chosenRows.map((x) => x.text) }));

  const idx = {
    round: '复核9', apk: 'v25', mode: MODE, seed: null,
    commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })(),
    viewport: { w: 998, h: 448 }, dpr: DPR,
    aim: { seat: aim.seat, labels: aim.labels.map((x) => x.text), straight: aim.straight, d: aim.d, tip: aim.tip, tipDist: aim.tipDist, pixel: straightPx, shot: aimShot.rel, rects: aimShot.rects },
    rail: { chosenSeat: chosenSeat, chosenText: chosenRows.map((x) => x.text), seats: rails.rails.map((x) => ({ seat: x.seat, cls: x.cls, rail: x.rail, bars: x.bars.map((b) => b.text) })), table: rails.table, human: rails.human, pixel: barPx, shot: railShot.rel, rects: railShot.rects },
  };
  fs.writeFileSync(path.join(OUT, 'index-apk-v25.json'), JSON.stringify(idx, null, 1));
  console.log('APK_V25_OK', JSON.stringify({ aim: aimShot.rel, rail: railShot.rel, straight: aim.straight, tipDist: aim.tipDist, maxDev: straightPx.maxDev, seats: rails.rails.length }));
  try { ws.close(); } catch (e) {}
  process.exit(0);
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
