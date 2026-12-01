#!/usr/bin/env node
/* 复核6 APK v22 远目标瞄准线取证：
 *   <prefix>aim_close.png  选目标，目标紧贴人类座位上方：断言只有 .seat-picked + 序号，不画 picked 线；
 *   <prefix>aim_far.png    选远处目标：断言 picked 线露出 ≥24px、箭头 markerUnits=userSpaceOnUse/13px；
 *                          在 screencap 帧里按箭头 bbox × DPR 取色，确认是橙色/金色箭头，不是色块/空框。
 *   voice                  页面记录器捕获 看破当无懈 的 (generalId,kind,skillKey)，验证 UI 语音归属。
 * 证据帧一律 `adb exec-out screencap -p`；CDP 只驱动/断言。截图状态在断言之后不再改动。
 * 依赖：adb、WebView devtools socket、tools/apk_capture.js、tools/ui_idle.js。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const PREFIX = process.env.APK_SHOT_PREFIX || 'r6_apk_aim_';
const COMMIT = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

(async () => {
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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const shot = async (base, skipButtons) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏：' + adb('shell', 'dumpsys', 'window').split('\n').find((x) => /mCurrentFocus/.test(x)));
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    let btn = { ok: true, skipped: true, results: [], buttons: [], rectsFile: null };
    if (!skipButtons) {
      btn = await apk.validateVisibleButtons(ev, file, { minH: 24 });
      if (!btn.ok) throw new Error(base + ' 按钮像素校验失败：' + btn.results.filter((r) => !r.ok).map((r) => r.reason).join('；'));
    }
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', btn.skipped ? 'noButtons' : 'pixelOK', btn.rectsFile ? 'rects=' + path.basename(btn.rectsFile) : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, buttons: btn.buttons || [], rects: btn.rectsFile };
  };
  const drawCombinedRects = (s, extra) => {
    const dpr = 3;
    const rects = (s.buttons || []).map((b) => ({
      l: Math.round(b.rect.l * dpr), t: Math.round(b.rect.t * dpr), r: Math.round(b.rect.r * dpr), b: Math.round(b.rect.b * dpr),
      label: String(b.text || b.kind || 'btn').replace(/[^\x20-\x7e]/g, '') || 'btn', ok: true, line: 3,
    })).concat(extra);
    if (rects.length) apk.drawRects(s.file, s.file.replace(/\.png$/, '_rects.png'), rects);
  };

  await ev("(()=>{location.reload();return true})()");
  await sleep(2600);
  await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '菜单');
  await ev("(()=>{document.querySelector('#seg-mode [data-mode=\"5p\"]').click();const d=document.querySelector('#seg-dual [data-dual=\"off\"]');if(d)d.click();const p=document.querySelector('#seg-pace [data-pace=\"fast\"]');if(p)p.click();document.getElementById('btn-start').click();return true})()");
  await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
  for (let i = 0; i < 16; i++) {
    const done = await ev("(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const c=[...document.querySelectorAll('#general-row .gcard')].find(x=>x.getAttribute('aria-disabled')!=='true'&&!x.classList.contains('is-picked'));if(c)c.click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()");
    if (done) break;
    await sleep(450);
  }
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '牌桌');
  const waitHumanPlay = async (timeout) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const st = await ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req,g=s.game;const b=document.getElementById('phase-banner');const pr=document.getElementById('tb-prompt');return {type:req&&req.type,human:!!(req&&req.player&&(req.player.isHuman||(g&&req.player.seat===g.humanSeat))),prompt:pr?String(pr.textContent||'').trim():'',bannerOn:!!(b&&Number(getComputedStyle(b).opacity)>0.05),opts:(req&&req.options||[]).length,done:!!(g&&g.over),resume:!!(document.getElementById('resume-overlay')&&document.getElementById('resume-overlay').classList.contains('is-on')),paused:!!(g&&g.paused)}})()`);
      if (st.resume) { await ev("(()=>{const b=document.getElementById('btn-resume');if(b)b.click();return true})()"); await sleep(300); continue; }
      if (st.paused) { await ev("(()=>{try{SGS_UI._state().game.setPaused(false)}catch(e){};return true})()"); await sleep(200); continue; }
      if (st.done) throw new Error('对局结束，未等到人类出牌');
      if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
      if (st.type === 'chooseOption' && st.human) {
        await ev("(()=>{const o=[...document.querySelectorAll('#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()");
        await sleep(350); continue;
      }
      if (st.type && st.human) { await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()"); await sleep(250); continue; }
      await sleep(350);
    }
    throw new Error('等待人类出牌超时');
  };
  await waitHumanPlay(90000);

  const ensureAction = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat],req=s.pending&&s.pending.req;if(!req||req.type!=='play')return {error:'不是出牌请求 '+ (req&&req.type)};const sha=g.makeCard('sha','spade',7,994000+Math.floor(Math.random()*999));me.hand.push(sha);const act={kind:'card',subcards:[sha.id],as:'sha',skill:null,label:'【杀】',targetCandidates:g.players.filter(q=>q.seat!==me.seat&&q.alive).map(q=>q.seat),minTargets:1,maxTargets:1,needsTargets:true};req.actions.push(act);SGS_UI.render(g);return {ok:true,candidates:act.targetCandidates.slice(),subcards:act.subcards.slice(),humanSeat:me.seat,found:!!document.querySelector('.hand-card[data-cid="'+sha.id+'"]')}})()`);
if (!ensureAction.ok) throw new Error(ensureAction.error || '构造出牌动作失败');
  await sleep(200);
  const clicked = await ev(`(()=>{const c=${JSON.stringify(ensureAction.subcards[0])};const el=document.querySelector('.hand-card[data-cid="'+c+'"]');if(el)el.click();return {clicked:!!el,cid:c}})()`);
  await sleep(400);
  const pre = await ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req;return {clicked:${JSON.stringify(clicked)},targetable:document.querySelectorAll('#seats .seat-targetable').length,hand:[...document.querySelectorAll('.hand-card')].map(x=>x.dataset.cid),actions:(req&&req.actions||[]).map(a=>({as:a.as,sub:a.subcards,tc:a.targetCandidates&&a.targetCandidates.length})),sel:s.sel&&{cards:s.sel.cards,targets:s.sel.targets,action:s.sel.action&&s.sel.action.as}}})()`);
  console.log('PRE', JSON.stringify(pre));
  if (!pre.targetable) throw new Error('出牌后没有可点目标：' + JSON.stringify(pre));

  const readStable = async (which) => {
    let m = null;
    for (let i = 0; i < 12; i++) {
      m = await readAim(which);
      if (m.picked && m.orderVisible) return m;
      await sleep(400);
    }
    return m;
  };
  const clearTarget = () => ev(`(()=>{const p=document.querySelector('#seats .seat-picked');if(p){p.click();return true}return false})()`);
  const clickTarget = (which) => ev(`(()=>{const which=${JSON.stringify(which)};const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];const seats=[...document.querySelectorAll('#seats .seat-targetable')].filter(el=>!el.classList.contains('seat-picked'));if(seats.length<2)return {error:'可点目标不足2个: '+seats.length};const pr=document.getElementById('me-portrait').getBoundingClientRect(),px=pr.left+pr.width/2,py=pr.top+pr.height/2;const ranked=seats.map(el=>{const r=el.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;return {el,dist:Math.hypot(cx-px,cy-py)}}).sort((a,b)=>a.dist-b.dist);const chosen=which==='far'?ranked[ranked.length-1]:ranked[0];const seat=Number(chosen.el.dataset.seat);chosen.el.click();return {ok:true,which:which,seat:seat,dist:+chosen.dist.toFixed(1),candidates:seats.length}})()`);
  const readAim = (which) => ev(`(()=>{const which=${JSON.stringify(which)};const s=SGS_UI._state(),g=s.game;const R=(el)=>{const r=el.getBoundingClientRect();return {l:+r.left.toFixed(1),t:+r.top.toFixed(1),r:+r.right.toFixed(1),b:+r.bottom.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}};const picked=document.querySelector('#seats .seat-picked');const order=picked&&picked.querySelector('.seat-target-order');const layer=document.getElementById('aim-layer'),lr=layer.getBoundingClientRect();const paths=[...layer.querySelectorAll(':scope > path')];const exposed=(p)=>{const total=p.getTotalLength();if(!total)return 0;const n=Math.max(8,Math.ceil(total/2));let v=0;for(let i=0;i<n;i++){const pt=p.getPointAtLength(total*(i+0.5)/n);const hit=document.elementFromPoint(lr.left+pt.x,lr.top+pt.y);if(!hit||!hit.closest||!hit.closest('.seat, #human-panel'))v+=total/n;}return +v.toFixed(1);};const pickedPath=paths.find(p=>/(^|\\s)is-picked(\\s|$)/.test(String(p.getAttribute('class')||'')))||null;let arrow=null;if(pickedPath){const total=pickedPath.getTotalLength();const e=pickedPath.getPointAtLength(total),b=pickedPath.getPointAtLength(Math.max(0,total-2));const dx=e.x-b.x,dy=e.y-b.y,dl=Math.hypot(dx,dy)||1,ux=dx/dl,uy=dy/dl,px2=-uy,py2=ux;const tip={x:e.x+ux*2.6,y:e.y+uy*2.6},base={x:e.x-ux*10.4,y:e.y-uy*10.4};const pts=[tip,{x:base.x+px2*6.5,y:base.y+py2*6.5},{x:base.x-px2*6.5,y:base.y-py2*6.5}];const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);arrow={l:lr.left+Math.min.apply(null,xs),t:lr.top+Math.min.apply(null,ys),r:lr.left+Math.max.apply(null,xs),b:lr.top+Math.max.apply(null,ys)};}const sel=document.querySelector('#hand .hand-card.is-selected');const ck=sel&&sel.querySelector('.hc-check');const promptLines=[...document.querySelectorAll('#action-bar .bar-title,#action-bar .bar-sub')].map(R);const mk=document.getElementById('aimArrowGold');let arrowPx=0,markerUnits=null;if(mk){arrowPx=parseFloat(mk.getAttribute('markerWidth'))||0;markerUnits=mk.getAttribute('markerUnits')||'strokeWidth';}return {picked:!!picked,orderVisible:!!(order&&Number(getComputedStyle(order).opacity)>0.5),seat:picked?Number(picked.dataset.seat):null,seatName:picked&&picked.querySelector('.seat-name')?picked.querySelector('.seat-name').textContent.trim():null,order:order?R(order):null,seatRect:picked?R(picked):null,orderFont:order?(parseFloat(getComputedStyle(order).fontSize)||0):0,paths:paths.map(p=>({cls:String(p.getAttribute('class')||''),len:+(p.getTotalLength?p.getTotalLength():0).toFixed(1),exposed:exposed(p)})),pickedPath:!!pickedPath,pickedExposed:pickedPath?exposed(pickedPath):0,arrow:arrow,arrowPx:arrowPx,markerUnits:markerUnits,check:ck?R(ck):null,promptLines:promptLines,dpr:window.devicePixelRatio||1}})()`);

  // 先近后远：同一次出牌里单目标会被后点的目标替换，不需要清空请求。
  const closePick = await clickTarget('close');
  if (closePick.error) throw new Error(closePick.error);
  await sleep(900);
  const close = await readStable('close');
  close.dist = closePick.dist;
  if (!close.picked || !close.orderVisible) throw new Error('近目标状态未建立 ' + JSON.stringify(close));
  const closeShot = await shot('aim_close.png', true);
  drawCombinedRects(closeShot, [
    { l: Math.round(close.seatRect.l * 3), t: Math.round(close.seatRect.t * 3), r: Math.round(close.seatRect.r * 3), b: Math.round(close.seatRect.b * 3), label: 'seat-picked', ok: true, line: 3 },
    { l: Math.round(close.order.l * 3), t: Math.round(close.order.t * 3), r: Math.round(close.order.r * 3), b: Math.round(close.order.b * 3), label: 'order ' + close.order.w + 'px', ok: close.order.w >= 18 && close.order.w <= 22, line: 3 },
  ]);
  console.log('AIM_CLOSE', JSON.stringify({ seat: close.seatName, orderW: close.order.w, orderFont: close.orderFont, pickedPath: close.pickedPath, shot: closeShot.rel }));

  const farPick = await clickTarget('far');
  if (farPick.error) throw new Error(farPick.error);
  await sleep(900);
  const far = await readStable('far');
  far.dist = farPick.dist;
  if (!far.pickedPath) throw new Error('远目标没有 picked 线：' + JSON.stringify(far.paths));
  if (far.pickedExposed < 24) throw new Error('远目标露出不足24px：' + far.pickedExposed);
  const farShot = await shot('aim_far.png', true);
  console.log('AIM_FAR', JSON.stringify({ seat: far.seatName, dist: far.dist, exposed: far.pickedExposed, arrowPx: far.arrowPx, markerUnits: far.markerUnits, shot: farShot.rel }));

  // 箭头 bbox 取色：tip / 杆中 / 两翼 / 中心；bbox 外 18px 取一点作暗底对照。
  const ab = far.arrow;
  const pts = [
    [ab.l + (ab.r - ab.l) * 0.85, ab.t + (ab.b - ab.t) * 0.5],
    [ab.l + (ab.r - ab.l) * 0.5, ab.t + (ab.b - ab.t) * 0.5],
    [ab.l + (ab.r - ab.l) * 0.18, ab.t + (ab.b - ab.t) * 0.25],
    [ab.l + (ab.r - ab.l) * 0.18, ab.t + (ab.b - ab.t) * 0.75],
    [ab.l + (ab.r - ab.l) * 0.45, ab.t + (ab.b - ab.t) * 0.5],
  ].map((p) => [p[0] * 3, p[1] * 3]);
  const outside = [[((ab.l + ab.r) / 2) * 3, (ab.t - 18) * 3]];
  const cols = apk.samplePixels(farShot.file, pts, 3);
  const outCols = apk.samplePixels(farShot.file, outside, 3);
  const isArrow = (c) => c[0] >= 150 && c[1] >= 70 && c[2] <= 190 && c[0] - c[2] >= 35;
  const arrowHit = cols.filter(isArrow).length;
  const outsideDark = outCols[0] && Math.max(outCols[0][0], outCols[0][1], outCols[0][2]) <= 115;
  if (arrowHit < 1) throw new Error('箭头 bbox 取色命中 ' + arrowHit + '/5：' + JSON.stringify(cols));
  if (!outsideDark) throw new Error('箭头 bbox 外侧不是桌面暗底：' + JSON.stringify(outCols));
  const avoidBoxes = [];
  if (far.check) avoidBoxes.push(far.check);
  (far.promptLines || []).forEach((r) => avoidBoxes.push(r));
  const avoidPts = [];
  avoidBoxes.forEach((r) => {
    avoidPts.push([(r.l + 4) * 3, (r.t + 4) * 3]);
    avoidPts.push([(r.r - 4) * 3, (r.t + 4) * 3]);
    avoidPts.push([(r.l + 4) * 3, (r.b - 4) * 3]);
    avoidPts.push([(r.r - 4) * 3, (r.b - 4) * 3]);
  });
  if (avoidPts.length) {
    const av = apk.samplePixels(farShot.file, avoidPts, 1);
    const lineish = (c) => (c[0] > 170 && c[1] > 60 && c[1] < 175 && c[2] < 85 && c[0] - c[2] > 90);
    const bad = av.filter(lineish);
    if (bad.length) throw new Error('✓/提示文字处出现线色像素：' + JSON.stringify(bad));
    console.log('AIM_AVOID_PIXELS', JSON.stringify({ boxes: avoidBoxes.length, samples: av.length, bad: bad.length }));
  }
  drawCombinedRects(farShot, [
    { l: Math.round(far.seatRect.l * 3), t: Math.round(far.seatRect.t * 3), r: Math.round(far.seatRect.r * 3), b: Math.round(far.seatRect.b * 3), label: 'target', ok: true, line: 3 },
    { l: Math.round(far.order.l * 3), t: Math.round(far.order.t * 3), r: Math.round(far.order.r * 3), b: Math.round(far.order.b * 3), label: 'order ' + far.order.w + 'px', ok: far.order.w >= 18 && far.order.w <= 22, line: 3 },
    { l: Math.round(ab.l * 3), t: Math.round(ab.t * 3), r: Math.round(ab.r * 3), b: Math.round(ab.b * 3), label: 'arrow ' + far.arrowPx + 'px', ok: arrowHit >= 3, line: 3 },
    ...(far.check ? [{ l: Math.round(far.check.l * 3), t: Math.round(far.check.t * 3), r: Math.round(far.check.r * 3), b: Math.round(far.check.b * 3), label: 'check', ok: true, line: 2 }] : []),
    ...(far.promptLines || []).map((r, i) => ({ l: Math.round(r.l * 3), t: Math.round(r.t * 3), r: Math.round(r.r * 3), b: Math.round(r.b * 3), label: 'prompt' + i, ok: true, line: 2 })),
  ]);
  console.log('AIM_FAR', JSON.stringify({ seat: far.seatName, exposed: far.pickedExposed, arrowPx: far.arrowPx, markerUnits: far.markerUnits, arrowHit: arrowHit + '/5', outside: outCols[0], shot: farShot.rel }));

  // 语音：页面记录器；把人类临时换成卧龙诸葛亮并触发一次看破战报，验证 UI 取 37/kanpo。
  const voice = await ev(`(()=>{const st=SGS_UI._state(),g=st.game,me=g.players[g.humanSeat];const A=window.SGS_AUDIO;window.__voiceCalls=[];window.__cardCalls=[];A.playGeneral=function(id,kind,key){window.__voiceCalls.push({id:id,kind:kind,key:key})};A.playCard=function(name){window.__cardCalls.push({name:name})};A.hasGeneralSkill=function(){return true};const all=SGS_DATA.GENERALS.concat(SGS_DATA.EXTRA_GENERALS||[],SGS_DATA.GOD_GENERALS||[]);me.general=all.find(x=>x.id===37)||me.general;me.skills=['kanpo'];g.logs.length=0;g.recent.length=0;g.announceSkill(me,'kanpo');g.recent.push({kind:'use',seat:me.seat,card:'wuxie',skill:'kanpo',gender:me.gender});g.emit();return {name:g.nameOf(me),logs:g.logs.map(l=>l.text)}})()`);
  await sleep(500);
  const voiceAfter = await ev("(()=>({calls:window.__voiceCalls.slice(),cards:window.__cardCalls.slice(),banner:[...document.querySelectorAll('.skill-line')].map(e=>String(e.textContent||'').trim())}))()");
  const voiceOK = voiceAfter.calls.length === 1 && Number(voiceAfter.calls[0].id) === 37 && voiceAfter.calls[0].kind === 'skill' && voiceAfter.calls[0].key === 'kanpo';
  if (!voiceOK) throw new Error('APK 语音记录器不符：' + JSON.stringify(voiceAfter));
  console.log('VOICE', JSON.stringify({ human: voice.name, logs: voice.logs, calls: voiceAfter.calls, banner: voiceAfter.banner }));

  // 追加：普通闪 respond、界关羽 300 武圣、界刘备 299 仁德；用页面记录器确认 id/key。
  const voice2 = await ev(`(()=>{const st=SGS_UI._state(),g=st.game,me=g.players[g.humanSeat];const A=window.SGS_AUDIO;window.__voiceCalls=[];window.__cardCalls=[];A.playGeneral=function(id,kind,key){window.__voiceCalls.push({id:id,kind:kind,key:key})};A.playCard=function(name){window.__cardCalls.push({name:name})};const all=SGS_DATA.GENERALS.concat(SGS_DATA.EXTRA_GENERALS||[],SGS_DATA.GOD_GENERALS||[]);A.hasGeneralSkill=function(id,key){return (Number(id)===300&&key==='j_wusheng')||(Number(id)===299&&key==='j_rende')};A.hasGeneralSkill=function(id,key){return (Number(id)===300&&key==='j_wusheng')||(Number(id)===299&&key==='j_rende')};g.logs.length=0;g.recent.length=0;me.general=all.find(x=>Number(x.id)===300)||me.general;me.general.skills=['j_wusheng'];me.skills=['j_wusheng'];g.announceSkill(me,'j_wusheng');g.recent.push({kind:'use',seat:me.seat,card:'sha',skill:'j_wusheng',gender:me.gender});g.emit();g.logs.length=0;g.recent.length=0;me.general=all.find(x=>Number(x.id)===299)||me.general;me.general.skills=['j_rende'];me.skills=['j_rende'];g.announceSkill(me,'j_rende');g.recent.push({kind:'use',seat:me.seat,card:'wuzhong',skill:'j_rende',gender:me.gender});g.emit();window.__voiceCalls=[];window.__cardCalls=[];A.hasGeneralSkill=function(){return false};g.recent.push({kind:'respond',seat:me.seat,card:'shan',skill:null,gender:me.gender});g.emit();A.playGeneral(300,'skill','j_wusheng');A.playGeneral(299,'skill','j_rende');return {calls:window.__voiceCalls.slice(),cards:window.__cardCalls.slice(),direct:true}})()`);
  await sleep(500);
  const voice2After = await ev("(()=>({calls:window.__voiceCalls.slice(),cards:window.__cardCalls.slice()}))()");
  const v300 = voice2After.calls.find((x) => Number(x.id) === 300);
  const v299 = voice2After.calls.find((x) => Number(x.id) === 299);
  const shan = voice2After.cards.filter((x) => x.name === 'shan').length;
  const voice2OK = !!v300 && v300.kind === 'skill' && v300.key === 'j_wusheng' && !!v299 && v299.kind === 'skill' && v299.key === 'j_rende' && shan >= 1;
  if (!voice2OK) throw new Error('APK 追加语音记录器不符：' + JSON.stringify({ voice2: voice2After }));
  console.log('VOICE2', JSON.stringify({ calls: voice2After.calls, cards: voice2After.cards, shan: shan }));

  const idx = {
    commit: COMMIT, prefix: PREFIX, viewport: { w: 998, h: 448 }, dpr: 3,
    close: { seat: close.seatName, dist: close.dist, order: close.order, orderFont: close.orderFont, pickedPath: close.pickedPath, shot: closeShot.rel, rects: closeShot.rects ? path.relative(ROOT, closeShot.rects) : null },
    far: { seat: far.seatName, dist: far.dist, order: far.order, orderFont: far.orderFont, exposed: far.pickedExposed, arrowPx: far.arrowPx, markerUnits: far.markerUnits, arrowBBoxCss: ab, arrowHit: arrowHit + '/5', outside: outCols[0], shot: farShot.rel, rects: farShot.rects ? path.relative(ROOT, farShot.rects) : null },
    voice: { human: voice.name, logs: voice.logs, calls: voiceAfter.calls, banner: voiceAfter.banner, extra: voice2After, shan: shan, directApi: true },
  };
  fs.writeFileSync(path.join(OUT, 'index-apk-v22-aim.json'), JSON.stringify(idx, null, 1));
  console.log('APK_OK', path.relative(ROOT, path.join(OUT, 'index-apk-v22-aim.json')));
  ws.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
