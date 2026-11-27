#!/usr/bin/env node
/* APK 走查：真实 5p 开局 → 人类出牌 → 注入一张【杀】→ 点手牌 → 点对手座位，
 * 断言座位距离角标可见且不压脸，CDP 截图 10b_apk_realtarget.png。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');
const apk = require('./apk_capture');
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sh(cmd, args) { return execFileSync(cmd, args, { encoding: 'utf8' }).trim(); }
function findSocket() {
  const unix = sh('adb', ['shell', 'cat', '/proc/net/unix']);
  const m = unix.match(/webview_devtools_remote_(\d+)/);
  if (!m) throw new Error('找不到 WebView devtools socket');
  return { pid: m[1], name: '@webview_devtools_remote_' + m[1] };
}
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0; const pend = new Map();
    ws.on('message', (raw) => { const d = JSON.parse(raw); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } });
    ws.on('error', reject);
    ws.on('open', () => resolve({
      send: (method, params) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }),
      close: () => ws.close(),
    }));
  });
}

(async () => {
  const { pid, name } = findSocket();
  sh('adb', ['forward', 'tcp:9333', 'localabstract:' + name.slice(1)]);
  // 等 socket 可连
  let list = [];
  for (let i = 0; i < 20; i++) {
    try { list = JSON.parse(sh('curl', ['-s', 'http://127.0.0.1:9333/json'])); if (list.length) break; } catch (e) {}
    await sleep(500);
  }
  if (!list.length) throw new Error('CDP 无 target');
  const cdp = await connect(list[0].webSocketDebuggerUrl);
  await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
  const ev = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.text || 'eval error');
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const waitFor = async (fn, timeout, label) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { if (await ev(fn)) return true; await sleep(300); }
    throw new Error('超时：' + label);
  };
  // 等原生 splash 后的菜单；先重载回到初始状态（可能停在上一轮对局）
  await ev('location.reload()');
  await sleep(2500);
  await waitFor("!!(document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '菜单');
  await ev("(()=>{document.querySelector('#seg-mode [data-mode=\"5p\"]').click();const off=document.querySelector('#seg-dual [data-dual=\"off\"]');if(off)off.click();const p=document.querySelector('#seg-pace [data-pace=\"fast\"]');if(p)p.click();document.getElementById('btn-start').click();return true})()");
  await waitFor("!!(SGS_UI._state().pending && SGS_UI._state().pending.req && SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
  // 选将：最多 2 步，每次点第一张合法卡并确定
  for (let i = 0; i < 12; i++) {
    const done = await ev(`(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const c=[...document.querySelectorAll('#general-row .gcard')].find(x=>x.getAttribute('aria-disabled')!=='true'&&!x.classList.contains('is-picked'));if(c)c.click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()`);
    if (done) break;
    await sleep(500);
  }
  await waitFor("document.getElementById('screen-game').classList.contains('is-active')", 30000, '牌桌');
  // 人类出牌（若 AI 先手卡住，重载重开）
  let ready = false;
  for (let attempt = 0; attempt < 6 && !ready; attempt++) {
    try {
      await waitFor("(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;const b=document.getElementById('phase-banner');return !!(r&&r.type==='play'&&r.player&&r.player.isHuman&&!(b&&Number(getComputedStyle(b).opacity)>0.05))})()", 30000, '人类出牌');
      ready = true;
    } catch (e) {
      await ev("location.reload()");
      await sleep(2500);
      await waitFor("!!(document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '菜单重置');
      await ev("(()=>{document.querySelector('#seg-mode [data-mode=\"5p\"]').click();const off=document.querySelector('#seg-dual [data-dual=\"off\"]');if(off)off.click();const p=document.querySelector('#seg-pace [data-pace=\"fast\"]');if(p)p.click();document.getElementById('btn-start').click();return true})()");
      await waitFor("!!(SGS_UI._state().pending && SGS_UI._state().pending.req && SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将重置');
      for (let i = 0; i < 12; i++) {
        const done = await ev(`(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const c=[...document.querySelectorAll('#general-row .gcard')].find(x=>x.getAttribute('aria-disabled')!=='true'&&!x.classList.contains('is-picked'));if(c)c.click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()`);
        if (done) break;
        await sleep(400);
      }
      await sleep(1200);
    }
  }
  if (!ready) throw new Error('6 次重开未等到人类出牌');
  // 注入一张杀并点击手牌 → 点对手座位
  const target = await ev(`(()=>{
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    if(!(me.hand||[]).some(c=>c.name==='sha')) me.hand.push(g.makeCard('sha','spade',7,990001));
    SGS_UI.render(g);
    const cid=me.hand.find(c=>c.name==='sha').id;
    const el=document.querySelector('.hand-card[data-cid="'+cid+'"]');
    if(el)el.click();
    return {seat:g.players.find(p=>p.seat!==g.humanSeat&&p.alive).seat, cid};
  })()`);
  await sleep(400);
  await ev(`(()=>{const t=document.querySelector('#seats .seat[data-seat="${target.seat}"]');if(t)t.click();return true})()`);
  await sleep(500);
  const chk = await ev(`(()=>{
    const ds=[...document.querySelectorAll('#seats .seat-distance')].filter(d=>d.textContent.trim()&&getComputedStyle(d).display!=='none');
    const faceOK=ds.every(d=>{const seat=d.closest('.seat'),sr=seat.getBoundingClientRect(),dr=d.getBoundingClientRect();return !(dr.left<sr.left+sr.width*0.8&&dr.right>sr.left+sr.width*0.2&&dr.top<sr.top+sr.height*0.7&&dr.bottom>sr.top+sr.height*0.15)});
    return {count:ds.length, texts:ds.map(d=>d.textContent.trim()), faceOK, selected:!!document.querySelector('.seat.is-selected,.seat.seat-targeted,.seat.seat-picked')};
  })()`);
  if (!chk.count || !chk.faceOK) throw new Error('距离角标断言失败 ' + JSON.stringify(chk));
  // U9：等「取消 / 确认」按钮位移动画结束（两次采样矩形一致），再断言高度 ≥32、不压手牌。
  const measureBtns = `(()=>{
    const R=(el)=>{const r=el.getBoundingClientRect();return {l:+r.left.toFixed(1),t:+r.top.toFixed(1),r:+r.right.toFixed(1),b:+r.bottom.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)}};
    const vis=(el)=>{const r=el.getBoundingClientRect(),c=getComputedStyle(el);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01};
    const bar=document.getElementById('action-bar');
    const btns=bar?[...bar.querySelectorAll('.bar-btn')].filter(vis).map(b=>{const r=R(b);const cx=(r.l+r.r)/2,cy=(r.t+r.b)/2;const hit=document.elementFromPoint(cx,cy);return {text:b.textContent.trim(),rect:r,hitSelf:!!(hit&&(hit===b||b.contains(hit))),hit:hit?(hit.className||hit.tagName):null}}):[];
    const hand=document.querySelector('#screen-game .hand-wrap')||document.querySelector('#screen-game .hand');
    const handRect=hand?R(hand):null;
    const ov=btns.filter(b=>handRect&&b.rect.l<handRect.r-0.5&&b.rect.r>handRect.l+0.5&&b.rect.t<handRect.b-0.5&&b.rect.b>handRect.t+0.5).map(b=>b.text);
    return {btns,handRect,overlap:ov,dpr:window.devicePixelRatio||1,viewport:[innerWidth,innerHeight]};
  })()`;
  let m1 = null, m2 = null;
  for (let i = 0; i < 20; i++) {
    m1 = await ev(measureBtns);
    await sleep(260);
    m2 = await ev(measureBtns);
    if (m1 && m2 && m1.btns.length && JSON.stringify(m1.btns.map((b) => b.rect)) === JSON.stringify(m2.btns.map((b) => b.rect))) break;
  }
  const mainBtns = (m2 && m2.btns || []).filter((b) => /取消|确认/.test(b.text));
  const btnIssues = [];
  if (mainBtns.length < 2) btnIssues.push('未找到取消/确认按钮：' + JSON.stringify((m2 && m2.btns || []).map((b) => b.text)));
  mainBtns.forEach((b) => {
    if (b.rect.h < 32) btnIssues.push(b.text + ' 高 ' + b.rect.h + ' < 32');
    if (!b.hitSelf) btnIssues.push(b.text + ' 被遮挡：' + b.hit);
  });
  if (m2 && m2.overlap && m2.overlap.length) btnIssues.push('按钮与手牌区相交：' + m2.overlap.join(','));
  if (m2 && m2.handRect) {
    // U9 硬要求是「不相交」；间距记录在日志里。稳定态实测 3px（与 Chrome 998×448 一致）。
    mainBtns.forEach((b) => { const g = +(m2.handRect.t - b.rect.b).toFixed(1); if (g < 0) btnIssues.push(b.text + ' 与手牌区相交 ' + g); });
  }
  console.log('APK_BUTTONS', JSON.stringify({ btns: (m2 && m2.btns || []).map((b) => b.text.replace(/\s+/g, ' ') + ':' + b.rect.w + 'x' + b.rect.h), handRect: m2 && m2.handRect }));
  if (btnIssues.length) throw new Error('U9 选目标按钮断言失败：' + JSON.stringify(btnIssues));
  // U7：APK 截图前同样走公共空闲断言（选目标态允许静态目标指示）
  await idle.assertIdleCdp(ev, 'APK 选目标态', 12000, { allowAim: true });
  // V1：证据帧用 adb screencap（CDP fromSurface:true 在 Android WebView 下会丢掉动作按钮层）；
  // 截图状态 = 断言状态，不再在断言后追加 reduce-motion。
  const prefix = process.env.APK_SHOT_PREFIX || '10b_apk_realtarget';
  const pngFile = path.join(OUT, prefix + '.png');
  const sc = apk.screencapTo(pngFile);
  const buttons = mainBtns.map((b) => ({ label: b.text, kind: b.text.indexOf('确认') >= 0 ? 'primary' : 'plain', rect: b.rect }));
  const dv = apk.validateButtons(pngFile, path.join(OUT, prefix + '_rects.png'), (m2 && m2.dpr) || 1, buttons);
  if (!dv.ok) throw new Error('V1 像素校验失败：' + dv.results.filter((r) => !r.ok).map((r) => r.reason).join('；'));
  console.log('APK_TARGET_OK', pid, JSON.stringify(chk), sc.w + 'x' + sc.h, sc.bytes + 'B', JSON.stringify(dv.results.map((r) => ({ label: r.label, kind: r.kind, ok: r.ok, center: r.center }))));
  cdp.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
