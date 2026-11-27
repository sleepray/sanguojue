#!/usr/bin/env node
/* 1.1.0 APK 双将走查：5p 选 2/交换/首帧/详情/存档读档；斗地主；单将神诸葛 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const apkCapture = require('./apk_capture');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
function shot(name) { fs.writeFileSync(path.join(OUT, name), execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 40 * 1024 * 1024 })); console.log('SHOT', name); }
(async () => {
  const list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9222/json'], { encoding: 'utf8' }));
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0; const pending = new Map();
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const ev = (expr, awaitP) => new Promise((res, rej) => { const i = ++id; pending.set(i, (m) => { if (m.error) return rej(new Error(JSON.stringify(m.error))); res(m.result && m.result.result && m.result.result.value); }); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: !!awaitP, returnByValue: true } })); });
  const waitFor = async (expr, timeout = 15000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return true; await sleep(250); } return false; };
  const idle = async () => { const sels = ['.phase-banner','.flow-card','.flow-float','.flow-trail','.fx-float','.fx-ring','.toast','.aim-layer path','.chain-arc','.chain-line','.wugu-tray.is-on']; const end = Date.now() + 8000; while (Date.now() < end) { const bad = await ev(`(${JSON.stringify(sels)}).filter(s=>[...document.querySelectorAll(s)].some(el=>{const r=el.getBoundingClientRect(),c=getComputedStyle(el);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01}))`); if (!bad.length) return; await sleep(120); } throw new Error('空闲断言失败'); };
  const scene = () => ev(`([...document.querySelectorAll('.screen')].find(e=>e.classList.contains('is-active'))||{}).id`);
  const shotIdle = async (name, sc) => { await idle(); const cur = await scene(); if (sc && cur !== 'screen-' + sc) throw new Error(name + ' 场景=' + cur); const f = path.join(OUT, name); apkCapture.screencapTo(f); console.log('SHOT', name); const dv = await apkCapture.validateVisibleButtons(ev, f); if (!dv.ok) throw new Error(name + ' 像素校验失败：' + dv.results.filter(r => !r.ok).map(r => r.reason).join('；')); };
  const menu = async () => { await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`); await sleep(600); await idle(); };

  await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`);
  await sleep(500);
  // 5p 双将
  await ev(`(()=>{const b=document.querySelector('#seg-mode [data-mode="5p"]');if(b&&!b.classList.contains('is-on'))b.click();const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();document.getElementById('btn-start').click();return true})()`);
  if (!(await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.dual)`, 10000))) throw new Error('未进入双将选将');
  await ev(`(()=>{const s=SGS_UI._state(),req=s.pending.req;const ids=[1,301,201];const pick=ids.map(i=>SGS_DATA.GENERALS.find(x=>x.id===i)).filter(Boolean);const rest=SGS_DATA.GENERALS.filter(x=>!pick.some(y=>y.id===x.id));req.candidates=pick.concat(rest).slice(0,9);s.game.players[s.game.humanSeat].candidates=req.candidates;SGS_UI.render(s.game);return req.candidates.map(x=>x.name)})()`);
  await sleep(500);
  await idle(); await shot('10a_apk_select.png');
  await ev(`(()=>{document.querySelectorAll('#general-row .general-card')[0].click();document.querySelectorAll('#general-row .general-card')[1].click();return true})()`);
  await sleep(300);
  await idle(); await shot('10a_apk_select_two.png');
  await ev(`document.getElementById('btn-swap-dual').click()`);
  await sleep(300);
  await idle(); await shot('10a_apk_swap.png');
  await ev(`document.getElementById('btn-general-confirm').click()`);
  for (let i = 0; i < 80; i++) {
    const st = await ev(`(()=>{const s=SGS_UI._state();return{started:!!(s.game&&s.game.started),modal:!!document.querySelector('#modal-root .modal')}})()`);
    if (st.started && !st.modal) break;
    await ev(`(()=>{const b=document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');if(b&&!b.disabled)b.click();return true})()`);
    await sleep(250);
  }
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(800);
  await shotIdle('10a_apk_game.png', 'game');
  const info = await ev(`(()=>{const s=SGS_UI._state(),me=s.game.players[s.game.humanSeat];return{general:me.general&&me.general.name,second:me.secondGeneral&&me.secondGeneral.name,hp:me.maxHp}})()`);
  console.log('DUAL', JSON.stringify(info));
  if (!info.second) throw new Error('APK 未进入双将：' + JSON.stringify(info));
  // 长按详情
  const r = await ev(`(()=>{const e=document.getElementById('me-portrait'),b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  const cx = Math.round(r.x), cy = Math.round(r.y);
  adb('shell', 'input', 'swipe', String(cx), String(cy), String(cx), String(cy), '700');
  await sleep(500);
  await idle(); await shot('10a_apk_detail.png');
  await ev(`(()=>{const b=document.querySelector('[data-gi-close]');if(b)b.click();return true})()`);
  // 存档并退出
  await ev(`(()=>{try{SGS_BACK()}catch(e){};return true})()`);
  await sleep(400);
  await ev(`(()=>{const b=document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');if(b&&!b.disabled)b.click();return true})()`);
  await sleep(800);
  await idle(); await shot('10a_apk_menu_continue.png');
  const hasContinue = await ev(`(()=>!!document.getElementById('btn-continue')&&!document.getElementById('continue-wrap').classList.contains('is-hidden'))()`);
  if (!hasContinue) throw new Error('退出后无继续按钮');
  await ev(`document.getElementById('btn-continue').click()`);
  await sleep(1200);
  const loaded = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;if(!g)return null;const me=g.players[s.game.humanSeat];return{second:me.secondGeneral&&me.secondGeneral.name,general:me.general&&me.general.name}})()`);
  console.log('LOAD', JSON.stringify(loaded));
  if (!loaded || !loaded.second) throw new Error('读档丢副将');
  await idle(); await shot('10a_apk_loaded.png');
  // 斗地主：地主双将/地契
  await menu();
  await ev(`(()=>{document.querySelector('#seg-mode [data-mode="ddz"]').click();document.getElementById('btn-start').click();return true})()`);
  await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req)`, 8000);
  await sleep(400);
  for (let i = 0; i < 60; i++) {
    const st = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;const lord=g&&g.players.find(p=>p.role==='landlord');const req=s.pending&&s.pending.req;const mod=document.querySelector('#modal-root .modal');const opts=[...document.querySelectorAll('#modal-root .option-btn')];return{second:!!(lord&&lord.secondGeneral),req:req&&req.type,modal:!!mod,opts:opts.length}})()`);
    if (st.second) break;
    if (st.req === 'chooseGeneral') {
      await ev(`(()=>{document.querySelectorAll('#general-row .general-card')[0].click();document.getElementById('btn-general-confirm').click();return true})()`);
    } else if (st.modal && st.opts > 0) {
      // 叫/抢地主：点最后一项（不叫/不抢），让 AI 决定地主
      await ev(`(()=>{const o=[...document.querySelectorAll('#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()`);
    }
    await sleep(250);
  }
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(500);
  await shotIdle('10a_apk_ddz.png', 'game');
  const ddz = await ev(`(()=>{const g=SGS_UI._state().game,lord=g.players.find(p=>p.role==='landlord');return{hp:lord.maxHp,second:lord.secondGeneral&&lord.secondGeneral.name,armor:lord.equips.armor&&lord.equips.armor.name}})()`);
  console.log('DDZ', JSON.stringify(ddz));
  if (!ddz.second || ddz.armor !== 'diqi') throw new Error('斗地主双将/地契异常');
  console.log('DUAL_APK_OK');
  ws.close();
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
