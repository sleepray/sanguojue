#!/usr/bin/env node
/* 复核8 APK v24 实机取证（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）：
 *
 * 【复核9 V1 起 superseded（仅第 2 项）】目标线一律直线、允许直接压过装备标签：
 *   终点候选 / lastEnds / bend=999 绕行 / 避让全部删除。第 2 项（X2 换边箭头）改为新口径：
 *   断言 picked 线是单段直线 + 箭头尖离目标座位 DOM 矩形 6px；
 *   原来「标签文字矩形不得出现橙色」的断言 superseded，只输出计数留档、不再 FAIL。
 *   第 1 项（AI 瞬时线不压顶栏文字）口径不变，仍然有效。
 *   1) AI 多目标瞬时指示线：3v3 demo，等真实 AI 多目标线，顶栏文字矩形取色不得出现线色；
 *   2) X2 换边箭头：5p 人类出【杀】，目标 seat3 挂青釭剑/仁王盾/赤兔/的卢四个外挂标签，
 *      断言 picked 终点候选走「另一侧（right）」或至少不是压标签，标签文字矩形取色无线色。
 * 每张截图都另存 `*_rects.png` 叠框图。
 * 用法：ADB=/opt/homebrew/bin/adb node tools/finish_review8_apk.js
 */
'use strict';
process.env.ADB = process.env.ADB || '/opt/homebrew/bin/adb';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const PREFIX = 'r8_apk_';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const TARGET_SEAT = String(argv.seat || '3');
const MODE = String(argv.mode || '5p');
const DPR = 3;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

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
def coreish(c):
    return dist(c, CORE) <= 30 and c[1] > 235
img = Image.open(sys.argv[1]).convert('RGB'); px = img.load(); W, H = img.size
out = []
for r in json.loads(sys.argv[2]):
    x0, y0, x1, y1 = int(r['l']), int(r['t']), int(r['r']), int(r['b'])
    orange = core = sample = 0
    for y in range(max(0, y0), min(H, y1 + 1)):
        for x in range(max(0, x0), min(W, x1 + 1)):
            sample += 1; c = px[x, y]
            if orangeish(c): orange += 1
            elif coreish(c): core += 1
    out.append({'label': r.get('label', ''), 'orange': orange, 'core': core, 'sample': sample})
print(json.dumps(out, ensure_ascii=False))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rects)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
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
  const R = (el) => ev(`(()=>{const r=document.querySelector(${JSON.stringify(el)}).getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}})()`);
  const shot = (base, rects) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null };
  };

  // ================= 1) AI 多目标瞬时指示线 vs 顶栏文字 =================
  await ev("location.href='?demo=1&mode=3v3&pace=fast&seed=20261201'", false);
  await waitFor("!!(window.SGS_UI&&SGS_UI._state().game&&SGS_UI._state().game.started)", 40000, '3v3 demo 开局');
  await ev("window.__AIM_TRANSIENT_MS=6000; true");
  let aimState = null;
  const aimEnd = Date.now() + 60000;
  while (Date.now() < aimEnd) {
    const st = await ev(`(()=>{
      const layer=document.getElementById('aim-layer'); if(!layer)return {lines:0};
      const lr=layer.getBoundingClientRect();
      const tb=document.querySelector('#screen-game .topbar');
      const texts=[]; if(tb){for(const el of tb.querySelectorAll('.tb-phase,.tb-prompt,.tb-count,.tb-item')){const r=el.getBoundingClientRect();if(r.width>1&&r.height>1)texts.push({text:String(el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,30),r:{l:r.left-lr.left,t:r.top-lr.top,r:r.right-lr.left,b:r.bottom-lr.top}});}}
      const paths=[]; for(const p of document.querySelectorAll('#aim-layer path.is-transient')){const total=p.getTotalLength();if(!total)continue;const cs=getComputedStyle(p);const sw=parseFloat(cs.strokeWidth)||0;const mm=/drop-shadow\\([^)]*?(\\d+(?:\\.\\d+)?)px\\)/.exec(cs.filter||'');const glow=mm?parseFloat(mm[1])||0:0;const inflate=sw/2+glow+2;let hit=null,minY=1e9,r={l:1e9,t:1e9,r:-1e9,b:-1e9};for(let i=0;i<=200;i++){const q=p.getPointAtLength(total*i/200);r.l=Math.min(r.l,q.x);r.t=Math.min(r.t,q.y);r.r=Math.max(r.r,q.x);r.b=Math.max(r.b,q.y);minY=Math.min(minY,q.y);if(!hit)for(const tx of texts){const tr=tx.r;if(q.x>tr.l-inflate&&q.x<tr.r+inflate&&q.y>tr.t-inflate&&q.y<tr.b+inflate){hit=tx.text;break;}}}paths.push({cls:p.getAttribute('class'),len:+total.toFixed(1),minY:+minY.toFixed(1),hit:hit,bbox:{l:r.l,t:r.t,r:r.r,b:r.b},inflate:+inflate.toFixed(1)});}
      return {lines:paths.length,paths:texts.length?paths:[],texts:texts,topbarBottom:tb?+(tb.getBoundingClientRect().bottom-lr.top).toFixed(1):null,over:!!(window.SGS_UI&&SGS_UI._state().game&&SGS_UI._state().game.over)};
    })()`);
    if (st.lines > 0) { aimState = st; break; }
    if (st.over) throw new Error('3v3 demo 已结束仍未捕获瞬时线');
    await sleep(120);
  }
  if (!aimState) throw new Error('未捕获 AI 多目标瞬时指示线');
  if (!aimState.paths || !aimState.paths.length) throw new Error('瞬时线路径为空：' + JSON.stringify(aimState));
  const aimHits = aimState.paths.filter((p) => p.hit);
  if (aimHits.length) throw new Error('APK AI 瞬时指示线压顶栏文字：' + JSON.stringify(aimHits));
  // rects：顶栏文字矩形 + 每条瞬时线 bbox
  const tbRects = await ev(`(()=>{const lr=document.getElementById('aim-layer').getBoundingClientRect();const out=[];for(const el of document.querySelectorAll('#screen-game .topbar .tb-phase,#screen-game .topbar .tb-prompt,#screen-game .topbar .tb-count,#screen-game .topbar .tb-item')){const r=el.getBoundingClientRect();if(r.width>1&&r.height>1)out.push({l:r.left,t:r.top,r:r.right,b:r.bottom});}return out;})()`);
  const aimRects = tbRects.map((r, i) => rect(r, 'tbtext' + i, true)).concat(aimState.paths.slice(0, 6).map((p, i) => rect(p.bbox, 'line' + i, true)));
  await sleep(500);
  const aiShot = shot('ai_transient.png', aimRects);
  const aiPx = countOrangeInRects(aiShot.file, tbRects.map((r, i) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: 'tbtext' + i })));
  const aiOrange = aiPx.reduce((a, b) => a + b.orange, 0);
  if (aiOrange > 0) throw new Error('APK 顶栏文字区出现橙色线色：' + JSON.stringify(aiPx));

  // ================= 2) X2 换边箭头 =================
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
  await setupMenu();
  await ev("(()=>{document.getElementById('btn-start').click();return true})()");
  await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
  await answerSelect();
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '牌桌');
  const end = Date.now() + 120000;
  let play = false;
  while (Date.now() < end) {
    const st = await ev("(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,b=document.getElementById('phase-banner'),p=document.getElementById('tb-prompt');return {type:r&&r.type,human:!!(r&&r.player&&r.player.isHuman),prompt:p?String(p.textContent||'').trim():'',banner:!!(b&&Number(getComputedStyle(b).opacity)>0.05),over:!!(s.game&&s.game.over),opts:document.querySelectorAll('#modal-root .option-btn').length}})()");
    if (st.opts > 0) { await ev("(()=>{const o=document.querySelectorAll('#modal-root .option-btn');if(o.length)o[o.length-1].click();return true})()"); await sleep(300); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.banner) { play = true; break; }
    if (st.type && st.human) { await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()"); await sleep(250); continue; }
    await sleep(350);
  }
  if (!play) throw new Error('等待人类出牌超时');
  const fixture = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat],req=s.pending&&s.pending.req;if(!req||req.type!=='play')return {error:'不是出牌请求'};const seq=(window.__r8apk=(window.__r8apk||998000));let n=seq;const mk=(name,suit,rank)=>g.makeCard(name,suit,rank,++n);const sha=mk('sha','club',7);me.hand.push(sha);const alive=g.players.filter(q=>q.seat!==me.seat&&q.alive);req.actions.push({kind:'card',subcards:[sha.id],as:'sha',skill:null,label:'【杀】',targetCandidates:alive.map(q=>q.seat),minTargets:1,maxTargets:1,needsTargets:true});const tp=g.players.find(q=>String(q.seat)==='${TARGET_SEAT}');if(!tp||!tp.alive)return {error:'目标座位不可用'};tp.equips=tp.equips||{};tp.equips.weapon=mk('qinggang','spade',6);tp.equips.armor=mk('renwang','club',2);tp.equips.offhorse=mk('chitu','heart',5);tp.equips.defhorse=mk('dilu','club',5);SGS_UI.render(g);await sleep(220);const shaEl=document.querySelector('.hand-card[data-cid="'+sha.id+'"]');if(!shaEl)return {error:'找不到杀'};shaEl.click();await sleep(300);const ch=document.getElementById('card-chooser');if(ch&&ch.classList.contains('is-open')){const o=[...ch.querySelectorAll('[data-cc]')].find(x=>/杀/.test(x.textContent));if(o){o.click();await sleep(300);}}const targetEl=document.querySelector('#seats .seat[data-seat="${TARGET_SEAT}"]');if(!targetEl)return {error:'找不到目标座位'};targetEl.click();await sleep(460);return {ok:true,seat:3};})()`, true);
  if (fixture.error) throw new Error('APK 换边夹具失败：' + JSON.stringify(fixture));
  const aim = await ev(`(()=>{const picked=document.querySelector('#seats .seat-picked');if(!picked)return {error:'没有 picked 座位'};const seat=Number(picked.dataset.seat);const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const labels=[...picked.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')].filter(el=>el.getBoundingClientRect().width>1).map(el=>({text:String(el.textContent||'').trim(),r:R(el)}));const layer=document.getElementById('aim-layer');const lr=layer.getBoundingClientRect();const p=[...layer.querySelectorAll(':scope > path')].find(x=>/(^|\\s)is-picked(\\s|$)/.test(String(x.getAttribute('class')||'')));if(!p)return {error:'没有 picked 路径'};const total=p.getTotalLength();const e=p.getPointAtLength(total),b=p.getPointAtLength(Math.max(0,total-1.5));const ang=Math.atan2(e.y-b.y,e.x-b.x);const mm=/url\\(#([^)]+)\\)/.exec(String(p.getAttribute('marker-end')||''));const mk=mm?document.getElementById(mm[1]):null;const mw=mk?parseFloat(mk.getAttribute('markerWidth'))||0:0;const tip=[lr.left+e.x+Math.cos(ang)*mw,lr.top+e.y+Math.sin(ang)*mw];const sr=R(picked);const dx=Math.max(sr.l-tip[0],0,tip[0]-sr.r),dy=Math.max(sr.t-tip[1],0,tip[1]-sr.b);const tipDist=Math.sqrt(dx*dx+dy*dy);const d=String(p.getAttribute('d')||'');const straight=/^M\\s+-?[\\d.]+\\s+-?[\\d.]+\\s+L\\s+-?[\\d.]+\\s+-?[\\d.]+$/.test(d.trim());return {seat:seat,seatRect:sr,labels:labels,tip:tip,tipDist:+tipDist.toFixed(2),straight:straight,d:d,arrow:{l:tip[0]-18,t:tip[1]-18,r:tip[0]+18,b:tip[1]+18}};})()`);
  if (aim.error) throw new Error('APK 换边断言失败：' + JSON.stringify(aim));
  if (!aim.labels.length) throw new Error('目标座位没有可见装备标签');
  // 复核9 V1：终点候选已删除，picked 线只有唯一解；断言 = 单段直线 + 箭头尖离座位外沿 6px。
  if (aim.straight !== true) throw new Error('APK picked 线不是单段直线：' + aim.d);
  console.log('APK_X2_LINE straight=' + aim.straight, 'tipDist=' + aim.tipDist, 'd=' + aim.d);
  if (aim.tipDist < 5.4 || aim.tipDist > 6.6) throw new Error('APK 箭头尖离座位外沿不是 6px：' + aim.tipDist);
  const labelRects = aim.labels.map((x, i) => rect(x.r, 'eq' + i, true));
  const seatRects = [rect(aim.seatRect, 'target', true), rect(aim.arrow, 'arrow', true)].concat(labelRects);
  await sleep(500);
  const switchShot = shot('x2_switch.png', seatRects);
  const px = countOrangeInRects(switchShot.file, aim.labels.map((x, i) => ({ l: Math.round(x.r.l * DPR), t: Math.round(x.r.t * DPR), r: Math.round(x.r.r * DPR), b: Math.round(x.r.b * DPR), label: 'eq' + i })));
  const orange = px.reduce((a, b) => a + b.orange, 0);
  // superseded（复核9 V1）：直线允许压过装备标签，标签内出现橙色不再 FAIL，只留档。
  if (orange > 0) console.log('APK_X2_LABEL_ORANGE_SUPERSEDED', orange, JSON.stringify(px));

  const idx = {
    straight: aim.straight, aimD: aim.d,
    commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })(),
    viewport: { w: 998, h: 448 }, dpr: DPR,
    ai: { lines: aimState.paths.length, minY: Math.min.apply(null, aimState.paths.map((p) => p.minY)), topbarTexts: aimState.texts.map((t) => t.text), topbarHits: aimHits.length, shot: aiShot.rel, rects: aiShot.rects, pixel: aiPx, orange: aiOrange },
    x2: { seat: aim.seat, labels: aim.labels.map((x) => x.text), tip: aim.tip, tipDist: aim.tipDist, straight: aim.straight, d: aim.d, labelOrangeSuperseded: orange, shot: switchShot.rel, rects: switchShot.rects, pixel: px },
  };
  fs.writeFileSync(path.join(OUT, 'index-apk-v24.json'), JSON.stringify(idx, null, 1));
  console.log('APK_V24_OK', JSON.stringify({ ai: aiShot.rel, switch: switchShot.rel, aiOrange: aiOrange, x2LabelOrangeSuperseded: orange, straight: aim.straight, tipDist: aim.tipDist }));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
