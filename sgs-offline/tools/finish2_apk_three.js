#!/usr/bin/env node
/* 合并后 APK v16 三张走查（CDP + WebView）：
 *  10b_apk16_game.png    5p 双将真实对局，轮到你出牌，公共空闲断言
 *  10b_apk16_target.png  同一局点【杀】→点目标，按钮高≥32、与手牌不相交、命中自身
 *  10b_apk16_judges.png  同一局注入三张判定牌（乐/兵/电，已注明注入），公共空闲断言
 * 依赖：adb 已连模拟器、APK 已启动且 WebView devtools socket 可转发。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');

const ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

(async () => {
  const unix = adb('shell', 'cat', '/proc/net/unix');
  const m = unix.match(/webview_devtools_remote_(\d+)/);
  if (!m) throw new Error('找不到 WebView devtools socket');
  const sock = 'localabstract:webview_devtools_remote_' + m[1];
  adb('forward', 'tcp:9333', sock);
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
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pend.set(id, (d) => { if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    if (!r || !r.data) throw new Error('截图失败 ' + name);
    const file = path.join(OUT, name);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log('SHOT', name, fs.statSync(file).size);
    return file;
  };
  const startDual = async () => {
    await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '菜单');
    await ev("(()=>{document.querySelector('#seg-mode [data-mode=\"5p\"]').click();const d=document.querySelector('#seg-dual [data-dual=\"on\"]');if(d)d.click();const p=document.querySelector('#seg-pace [data-pace=\"fast\"]');if(p)p.click();document.getElementById('btn-start').click();return true})()");
    await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
    for (let i = 0; i < 16; i++) {
      const done = await ev("(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const c=[...document.querySelectorAll('#general-row .gcard')].find(x=>x.getAttribute('aria-disabled')!=='true'&&!x.classList.contains('is-picked'));if(c)c.click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()");
      if (done) break; await sleep(450);
    }
  };
  let ready = false;
  for (let attempt = 0; attempt < 6 && !ready; attempt++) {
    try {
      await startDual();
      await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started&&SGS_UI._state().game.dualMode)", 30000, '双将牌桌');
      await waitFor("(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;const b=document.getElementById('phase-banner');return !!(r&&r.type==='play'&&r.player&&r.player.isHuman&&!(b&&Number(getComputedStyle(b).opacity)>0.05))})()", 45000, '人类出牌');
      ready = true;
    } catch (e) { console.log('RETRY', attempt, e.message); await ev('location.reload()'); await sleep(2500); }
  }
  if (!ready) throw new Error('6 次未等到 5p 双将人类出牌');
  await idle.waitForIdleCdp(ev, 15000);
  await idle.assertIdleCdp(ev, 'APK 对局', 15000);
  await shot('10b_apk16_game.png');

  // 选目标
  const target = await ev("(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];if(!(me.hand||[]).some(c=>c.name==='sha'))me.hand.push(g.makeCard('sha','spade',7,990001));SGS_UI.render(g);const cid=me.hand.find(c=>c.name==='sha').id;const el=document.querySelector('.hand-card[data-cid=\"'+cid+'\"]');if(el)el.click();return {seat:g.players.find(p=>p.seat!==g.humanSeat&&p.alive).seat}})()");
  await sleep(400);
  await ev(`(()=>{const t=document.querySelector('#seats .seat[data-seat="${target.seat}"]');if(t)t.click();return true})()`);
  // 等按钮两次采样一致
  let prev = '';
  for (let i = 0; i < 30; i++) {
    const cur = await ev("(()=>{const bs=[...document.querySelectorAll('.action-bar .btn,.action-bar button')].map(b=>{const r=b.getBoundingClientRect();return b.textContent.trim()+':'+Math.round(r.width)+'x'+Math.round(r.height)}).join('|');return cur=undefined,bs})()").catch(() => '');
    if (cur && cur === prev) break;
    prev = cur; await sleep(250);
  }
  const btn = await ev("(()=>{const all=[...document.querySelectorAll('.action-bar .btn,.action-bar button,.act-btn')];const pick=t=>all.find(b=>b.textContent.indexOf(t)>=0);const c=pick('取消'),k=pick('确认');const hand=document.querySelector('.hand')||document.querySelector('#hand');const hr=hand?hand.getBoundingClientRect():null;const rect=b=>{const r=b.getBoundingClientRect();return {w:r.width,h:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom,hit:(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)||{})===b||b.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))}};const a={cancel:c?rect(c):null,ok:k?rect(k):null,hand:hr?{left:hr.left,right:hr.right,top:hr.top}:null};if(a.cancel&&a.ok&&a.hand){a.noOverlap=Math.min(a.cancel.bottom,a.ok.bottom)<=a.hand.top+0.5||Math.max(a.cancel.top,a.ok.top)>=a.hand.top}return a})()");
  if (!btn.cancel || !btn.ok) throw new Error('找不到取消/确认按钮 ' + JSON.stringify(btn));
  if (btn.cancel.h < 32 || btn.ok.h < 32) throw new Error('按钮高度<32 ' + JSON.stringify(btn));
  if (!btn.cancel.hit || !btn.ok.hit) throw new Error('按钮被遮挡 ' + JSON.stringify(btn));
  if (!btn.noOverlap) throw new Error('按钮与手牌相交 ' + JSON.stringify(btn));
  await idle.assertIdleCdp(ev, 'APK 选目标', 15000, { allowAim: true });
  await shot('10b_apk16_target.png');

  // 取消选目标，注入三张判定牌（已注明注入）
  await ev("(()=>{const all=[...document.querySelectorAll('.action-bar .btn,.action-bar button,.act-btn')];const c=all.find(b=>b.textContent.indexOf('取消')>=0);if(c)c.click();return true})()");
  await sleep(350);
  const jd = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;let seq=880000;const mk=n=>g.makeCard(n,'spade',3,++seq);g.players.forEach(p=>{p.judges=[mk('lebu'),mk('bingliang'),mk('shandian')]});SGS_UI.render(g);return new Promise(res=>setTimeout(()=>{const dots=[...document.querySelectorAll('#seats .jd-dot')];const chips=[...document.querySelectorAll('#me-judges .judge-chip')];res({dots:dots.length,chips:chips.length,dot:dots[0]?{w:dots[0].getBoundingClientRect().width,h:dots[0].getBoundingClientRect().height}:null})},700))})()`, true);
  if (!jd.dots || !jd.chips) throw new Error('判定牌未渲染 ' + JSON.stringify(jd));
  await idle.assertIdleCdp(ev, 'APK 判定牌', 15000);
  await shot('10b_apk16_judges.png');
  console.log('APK16_OK', JSON.stringify({ target, btn: { cancel: btn.cancel, ok: btn.ok }, jd }));
  ws.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
