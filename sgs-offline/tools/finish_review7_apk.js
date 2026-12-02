#!/usr/bin/env node
/* 复核7 APK v23 取证：
 *   1) 只开标准包、8p、双将，非主公选将页：DOM 断言候选 2 张、全场按人物去重、张数与菜单摘要一致；
 *      screencap + `_rects.png` + 卡名区像素校验。
 *   2) 远目标瞄准线：目标座位同时带武器/防具外挂标签，箭头不压标签文字；
 *      screencap + `_rects.png` + 标签文字区取色（不得是橙色线色）。
 * 证据帧一律 `adb exec-out screencap -p`；CDP 只驱动和断言。
 * 用法：ADB=/opt/homebrew/bin/adb node tools/finish_review7_apk.js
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
const PREFIX = 'r7_apk_';
const DPR = 3;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

(async () => {
  // ---- CDP ----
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
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const clearModal = async () => {
    for (let i = 0; i < 10; i++) {
      const n = await ev("document.querySelectorAll('#modal-root .option-btn').length");
      if (!n) return;
      await ev("(()=>{const o=[...document.querySelectorAll('#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()");
      await sleep(350);
    }
  };
  const shot = (base, rects, points, check) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    const samples = points && points.length ? apk.samplePixels(file, points, 3) : [];
    if (check) check(samples);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '', samples.length ? 'samples=' + JSON.stringify(samples) : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null, samples: samples };
  };
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const R = (el) => ev(`(()=>{const r=document.querySelector(${JSON.stringify(el)}).getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}})()`);

  const reloadHome = async () => {
    await ev("location.href='?screen=home&t='+Date.now()");
    await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '主菜单');
  };
  const setupMenu = async () => {
    await reloadHome();
    return ev(`(()=>{const m=document.querySelector('#seg-mode [data-mode="8p"]');if(m)m.click();for(const p of ['风','火','林','山','神']){const b=document.querySelector('#seg-packs .chip[data-pack="'+p+'"]');if(b&&b.classList.contains('is-on'))b.click();}const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();const pc=document.querySelector('#seg-pace [data-pace="fast"]');if(pc)pc.click();const note=document.getElementById('menu-note');return {note:note?String(note.textContent||''):'',packs:[...document.querySelectorAll('#seg-packs .chip.is-on')].map(x=>x.dataset.pack)}})()`);
  };
  const answerSelect = async () => {
    for (let i = 0; i < 40; i++) {
      const done = await ev(`(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const cards=[...document.querySelectorAll('#general-row .gcard')];const need=r.dualStep?1:(r.dual?2:1);let picked=0;for(const c of cards){if(picked>=need)break;if(c.getAttribute('aria-disabled')==='true'||c.classList.contains('is-picked'))continue;c.click();picked++;}const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()`);
      if (done) return;
      await sleep(350);
    }
    throw new Error('选将超时');
  };

  // ---- 1) 只开标准包 8p 双将：菜单 + 非主公选将页 ----
  let menu = null, select = null, attempt = 0, lordRetries = 0;
  for (; attempt < 10; attempt++) {
    menu = await setupMenu();
    if (!/每人 2 张候选/.test(menu.note || '')) throw new Error('菜单摘要未显示 2 张候选：' + JSON.stringify(menu));
    await ev("(()=>{document.getElementById('btn-start').click();return true})()");
    await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
    const info = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];const person=x=>String((x&&x.name)||'').replace(/^(界|神|SP|谋)[·.]?/,'');const all=[];for(const p of g.players)for(const c of (p.candidates||[]))all.push(person(c));const cards=[...document.querySelectorAll('#general-row .gcard')];const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};return {role:me.role,per:g._draftPer,preview:g.previewDraftPer(),humanCands:(me.candidates||[]).length,lordCands:(g.players.find(p=>p.role==='lord')||{}).candidates?g.players.find(p=>p.role==='lord').candidates.length:0,others:g.players.filter(p=>p.role!=='lord').map(p=>(p.candidates||[]).length),dup:all.length-new Set(all).size,cards:cards.length,names:cards.map(c=>String((c.querySelector('.gc-name')||{}).textContent||'').trim()),rects:cards.map(c=>R(c)),nameRects:cards.map(c=>{const n=c.querySelector('.gc-name');return n?R(n):null})}})()`);
    if (info.role !== 'lord') { select = info; break; }
    lordRetries++;
    // 主公：直接返回菜单重抽，本轮要拍非主公 2 张候选
    await ev("location.href='?screen=home&t='+Date.now()");
    await sleep(500);
  }
  if (!select) throw new Error('多次开局都是主公，未能拍到非主公选将页');
  const checks = {
    menuHas2: /每人 2 张候选/.test(menu.note || ''),
    cards2: select.cards === 2,
    humanCands2: select.humanCands === 2,
    per2: select.per === 2 && select.preview === 2,
    othersAll2: select.others.every((n) => n === 2),
    noDup: select.dup === 0,
  };
  const bad = Object.keys(checks).filter((k) => !checks[k]);
  if (bad.length) throw new Error('APK 选将断言失败：' + JSON.stringify({ bad, checks, select, menu }));
  const selRects = select.rects.map((r, i) => rect(r, 'card' + i, true)).concat((select.nameRects || []).filter(Boolean).map((r, i) => rect(r, 'name' + i, true)));
  // 每张卡取卡面 3 个点：至少一个亮点，证明候选卡已实际合成（卡名文字可能落在行间空隙）。
  const cardPts = [];
  select.rects.forEach((r) => {
    cardPts.push([Math.round((r.l + r.w * 0.25) * DPR), Math.round((r.t + r.h * 0.25) * DPR)]);
    cardPts.push([Math.round((r.l + r.w * 0.5) * DPR), Math.round((r.t + r.h * 0.25) * DPR)]);
    cardPts.push([Math.round((r.l + r.w * 0.5) * DPR), Math.round((r.t + r.h * 0.6) * DPR)]);
  });
  await sleep(700); // 等 WebView 把选将页真正合成到设备帧（headless 模拟器首帧可能仍是菜单）
  const selShot = shot('select_std8p_dual.png', selRects, cardPts, (samples) => {
    if (!samples.length) throw new Error('候选卡没有取样');
    for (let i = 0; i < select.rects.length; i++) {
      const group = samples.slice(i * 3, i * 3 + 3);
      if (!group.some((x) => x[0] + x[1] + x[2] > 180)) throw new Error('候选卡 ' + i + ' 像素过暗（未渲染）：' + JSON.stringify(group));
    }
  });

  // ---- 2) 远目标瞄准线（目标带武器 + 防具外挂标签） ----
  await answerSelect();
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '牌桌');
  const end = Date.now() + 120000;
  let play = false;
  while (Date.now() < end) {
    await clearModal();
    const st = await ev("(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,b=document.getElementById('phase-banner'),p=document.getElementById('tb-prompt');return {type:r&&r.type,human:!!(r&&r.player&&r.player.isHuman),prompt:p?String(p.textContent||'').trim():'',banner:!!(b&&Number(getComputedStyle(b).opacity)>0.05),over:!!(s.game&&s.game.over)}})()");
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.banner) { play = true; break; }
    if (st.type && st.human) { await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()"); await sleep(250); continue; }
    await sleep(350);
  }
  if (!play) throw new Error('等待人类出牌超时');
  const fixture = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat],req=s.pending&&s.pending.req;if(!req||req.type!=='play')return {error:'不是出牌请求'};const sha=g.makeCard('sha','club',7,997000+Math.floor(Math.random()*999));me.hand.push(sha);const alive=g.players.filter(q=>q.seat!==me.seat&&q.alive);req.actions.push({kind:'card',subcards:[sha.id],as:'sha',skill:null,label:'【杀】',targetCandidates:alive.map(q=>q.seat),minTargets:1,maxTargets:1,needsTargets:true});SGS_UI.render(g);await sleep(180);const pr=document.getElementById('me-portrait'),prr=pr.getBoundingClientRect(),px=prr.left+prr.width/2,py=prr.top+prr.height/2;const ranked=[...document.querySelectorAll('#seats .seat')].map(el=>{const r=el.getBoundingClientRect();const pl=g.players.find(q=>String(q.seat)===String(el.dataset.seat));return {el,seat:Number(el.dataset.seat),alive:!!(pl&&pl.alive),d:Math.hypot(r.left+r.width/2-px,r.top+r.height/2-py)}}).filter(x=>x.alive&&x.seat!==me.seat).sort((a,b)=>b.d-a.d);const t=ranked[0];if(!t)return {error:'无远目标'};const tp=g.players[t.seat];tp.equips=tp.equips||{};if(!tp.equips.weapon)tp.equips.weapon=g.makeCard('qinggang','spade',6,997100);if(!tp.equips.armor)tp.equips.armor=g.makeCard('renwang','club',2,997101);SGS_UI.render(g);await sleep(220);const shaEl=document.querySelector('.hand-card[data-cid="'+sha.id+'"]');if(shaEl)shaEl.click();await sleep(320);const targetEl=document.querySelector('#seats .seat[data-seat="'+t.seat+'"]');if(targetEl)targetEl.click();await sleep(420);return {ok:true,seat:t.seat,dist:+t.d.toFixed(1),sha:sha.id,eq:!!document.querySelector('#seats .seat[data-seat="'+t.seat+'"] .seat-equip-list .eq-name')}})()`, true);
  if (fixture.error) throw new Error('APK 瞄准夹具失败：' + JSON.stringify(fixture));
  const aim = await ev(`(()=>{const s=SGS_UI._state();const picked=document.querySelector('#seats .seat-picked');if(!picked)return {error:'没有 picked 座位'};const seat=Number(picked.dataset.seat);const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const labels=[...picked.querySelectorAll('.seat-equip-list .eq-name,.seat-equip-list .eq-sr')].filter(el=>el.getBoundingClientRect().width>1).map(el=>({text:String(el.textContent||'').trim(),r:R(el)}));const layer=document.getElementById('aim-layer');const paths=[...layer.querySelectorAll(':scope > path')];const pickedPath=paths.find(p=>/(^|\\s)is-picked(\\s|$)/.test(String(p.getAttribute('class')||'')));let tip=null,arrow=null,markerUnits=null,arrowPx=0;if(pickedPath){const total=pickedPath.getTotalLength();const e=pickedPath.getPointAtLength(total),b=pickedPath.getPointAtLength(Math.max(0,total-2));const dx=e.x-b.x,dy=e.y-b.y,dl=Math.hypot(dx,dy)||1,ux=dx/dl,uy=dy/dl;tip=[e.x+ux*2.6,e.y+uy*2.6];const mk=document.getElementById('aimArrowGold');if(mk){arrowPx=parseFloat(mk.getAttribute('markerWidth'))||0;markerUnits=mk.getAttribute('markerUnits')||'';}const lr=layer.getBoundingClientRect();arrow={l:lr.left+e.x-14,t:lr.top+e.y-14,r:lr.left+e.x+14,b:lr.top+e.y+14};}const st=picked.querySelector('.seat-target-order');return {seat:seat,seatName:(picked.querySelector('.seat-name')||{}).textContent||'',seatRect:R(picked),labels:labels,tip:tip,arrow:arrow,arrowPx:arrowPx,markerUnits:markerUnits,order:st?R(st):null,paths:paths.length,pickedPath:!!pickedPath,eq:!!picked.querySelector('.seat-equip-list .eq-name')}})()`);
  if (aim.error) throw new Error('APK 瞄准断言失败：' + JSON.stringify(aim));
  if (!aim.labels.length) throw new Error('目标座位没有可见装备标签');
  const aimRects = [rect(aim.seatRect, 'target', true)].concat(aim.labels.map((x, i) => rect(x.r, 'eq' + i, true)));
  if (aim.arrow) aimRects.push(rect(aim.arrow, 'arrow', true));
  const labelPts = aim.labels.map((x) => [Math.round((x.r.l + x.r.r) / 2 * DPR), Math.round((x.r.t + x.r.b) / 2 * DPR)]);
  await sleep(700);
  const aimShot = shot('aim_far_eq.png', aimRects, labelPts, (samples) => {
    const orange = samples.filter((x) => x[0] >= 150 && x[0] <= 250 && x[1] >= 60 && x[1] <= 190 && x[2] <= 100).length;
    if (orange) throw new Error('装备标签文字处出现橙色瞄准线：' + JSON.stringify(samples));
  });

  const idx = {
    commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })(),
    viewport: { w: 998, h: 448 }, dpr: DPR,
    menu: menu, menuLordRetries: lordRetries,
    select: { checks: checks, role: select.role, cards: select.cards, names: select.names, per: select.per, preview: select.preview, dup: select.dup, others: select.others, shot: selShot.rel, rects: selShot.rects, samples: selShot.samples },
    aim: { seat: aim.seat, seatName: aim.seatName, labels: aim.labels.map((x) => x.text), tip: aim.tip, arrowPx: aim.arrowPx, markerUnits: aim.markerUnits, shot: aimShot.rel, rects: aimShot.rects, samples: aimShot.samples },
  };
  fs.writeFileSync(path.join(OUT, 'index-apk-v23.json'), JSON.stringify(idx, null, 1));
  console.log('APK_V23_OK', JSON.stringify({ select: selShot.rel, aim: aimShot.rel, checks: checks }));
})();
