#!/usr/bin/env node
/* 合并后 APK 三张走查（V1 起改为 adb screencap 证据 + 按钮像素校验）：
 *  <prefix>game.png    5p 双将真实对局，轮到你出牌，公共空闲断言
 *  <prefix>target.png  同一局点【杀】→点目标，按钮高≥32、与手牌不相交、命中自身
 *  <prefix>judges.png  同一局注入三张判定牌（乐/兵/电，已注明注入），公共空闲断言
 *
 * 每一帧：
 *   1) DOM 断言（场景 / 内容 / 空闲 / 按钮矩形）；
 *   2) `adb exec-out screencap -p` 保存真实画面（不再用 CDP 截图，fromSurface:true 会把动作按钮层画丢）；
 *   3) 在断言矩形中心及边内取像素，确认按钮底色（确认=金色，结束出牌=暗红底+红框），否则 FAIL；
 *   4) 另存 <name>_rects.png 叠框证据。
 *
 * 依赖：adb 已连模拟器、APK 已启动且 WebView devtools socket 可转发。
 * 环境变量：APK_SHOT_PREFIX（默认 10b_apk16_；打 v17 时传 10b_apk17_）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');
const apk = require('./apk_capture');

const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const PREFIX = process.env.APK_SHOT_PREFIX || '10b_apk16_';
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

/* DOM 实测可见动作按钮；rect 为 CSS 像素。 */
const BTN_PROBE = `(() => {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
  const vis = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const bar = document.getElementById('action-bar');
  const btns = bar ? [...bar.querySelectorAll('.bar-btn')].filter(vis).map((b) => {
    const r = R(b); const hit = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2);
    return { text: b.textContent.trim(), kind: b.classList.contains('is-primary') ? 'primary' : (b.classList.contains('is-danger') ? 'danger' : 'plain'), rect: r, hitSelf: !!(hit && (hit === b || b.contains(hit))), hit: hit ? (hit.className || hit.tagName) : null };
  }) : [];
  const hand = document.querySelector('#screen-game .hand-wrap') || document.querySelector('#screen-game .hand');
  return { btns: btns, dpr: window.devicePixelRatio || 1, viewport: [innerWidth, innerHeight], hand: hand ? R(hand) : null };
})()`;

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
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pend.set(id, (d) => { if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }); ws.send(JSON.stringify({ id: id, method: method, params: params })); });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };

  /* 截图 = 设备真实帧；断言矩形先量、后拍、再取像素。 */
  const capture = async (base, buttons, opts) => {
    opts = opts || {};
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    const rectsFile = file.replace(/\.png$/, '_rects.png');
    const list = (buttons || []).map((b) => ({ label: b.label || b.text || '按钮', kind: b.kind, rect: b.rect }));
    const btnResults = list.length ? apk.validateButtons(file, rectsFile, opts.dpr || 1, list) : null;
    if (btnResults && !btnResults.ok) {
      throw new Error(base + ' 像素校验失败：' + btnResults.results.filter((r) => !r.ok).map((r) => r.reason).join('；'));
    }
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', btnResults ? 'pixelOK' : 'noButtons', rectsFile.indexOf('_rects') >= 0 ? 'rects=' + path.basename(rectsFile) : '');
    return { file: file, info: info, buttons: btnResults, rectsFile: btnResults ? rectsFile : null };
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
  // 每次从头跑：先回到页面初始状态，避免上一次探针停在选目标态导致等菜单超时。
  await ev('location.reload()');
  await sleep(2500);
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
  await idle.assertIdleCdp(ev, 'APK 对局', 15000);
  const gm = await ev(BTN_PROBE);
  const endBtn = gm.btns.find((b) => /结束出牌/.test(b.text));
  if (!endBtn) throw new Error('对局态缺「结束出牌」：' + JSON.stringify(gm.btns.map((b) => b.text)));
  if (endBtn.rect.h < 32) throw new Error('结束出牌高 ' + endBtn.rect.h + ' < 32');
  if (!endBtn.hitSelf) throw new Error('结束出牌被遮挡：' + endBtn.hit);
  const gameShot = await capture('game.png', [endBtn], { dpr: gm.dpr });

  // 选目标
  const target = await ev("(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];if(!(me.hand||[]).some(c=>c.name==='sha'))me.hand.push(g.makeCard('sha','spade',7,990001));SGS_UI.render(g);const cid=me.hand.find(c=>c.name==='sha').id;const el=document.querySelector('.hand-card[data-cid=\"'+cid+'\"]');if(el)el.click();return {seat:g.players.find(p=>p.seat!==g.humanSeat&&p.alive).seat}})()");
  await sleep(400);
  await ev("(()=>{const t=document.querySelector('#seats .seat[data-seat=\"" + target.seat + "\"]');if(t)t.click();return true})()");
  // 等按钮两次采样一致（入场动画结束）
  let prev = '';
  for (let i = 0; i < 30; i++) {
    const cur = await ev("(()=>[...document.querySelectorAll('#action-bar .bar-btn')].filter(b=>{const r=b.getBoundingClientRect(),c=getComputedStyle(b);return r.width>1&&c.display!=='none'}).map(b=>b.textContent.trim()+':'+Math.round(b.getBoundingClientRect().width)+'x'+Math.round(b.getBoundingClientRect().height)).join('|'))()");
    if (cur && cur === prev) break;
    prev = cur; await sleep(250);
  }
  const bm = await ev(BTN_PROBE);
  const cancelBtn = bm.btns.find((b) => /取消/.test(b.text));
  const okBtn = bm.btns.find((b) => /确认/.test(b.text));
  if (!cancelBtn || !okBtn) throw new Error('找不到取消/确认按钮 ' + JSON.stringify(bm.btns.map((b) => b.text)));
  [cancelBtn, okBtn].forEach((b) => {
    if (b.rect.h < 32) throw new Error(b.text + ' 高 ' + b.rect.h + ' < 32');
    if (!b.hitSelf) throw new Error(b.text + ' 被遮挡 ' + b.hit);
  });
  if (bm.hand) {
    [cancelBtn, okBtn].forEach((b) => {
      const handRect = bm.hand;
      const overlap = b.rect.l < handRect.r - 0.5 && b.rect.r > handRect.l + 0.5 && b.rect.t < handRect.b - 0.5 && b.rect.b > handRect.t + 0.5;
      if (overlap) throw new Error(b.text + ' 与手牌区相交');
    });
  }
  await idle.assertIdleCdp(ev, 'APK 选目标', 15000, { allowAim: true });
  const targetShot = await capture('target.png', [cancelBtn, okBtn], { dpr: bm.dpr });

  // 取消选目标，注入三张判定牌（已注明注入）
  await ev("(()=>{const all=[...document.querySelectorAll('.action-bar .btn,.action-bar button,.act-btn')];const c=all.find(b=>b.textContent.indexOf('取消')>=0);if(c)c.click();return true})()");
  await sleep(350);
  const jd = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;let seq=880000;const mk=n=>g.makeCard(n,'spade',3,++seq);g.players.forEach(p=>{p.judges=[mk('lebu'),mk('bingliang'),mk('shandian')]});SGS_UI.render(g);return new Promise(res=>setTimeout(()=>{const dots=[...document.querySelectorAll('#seats .jd-dot')];const chips=[...document.querySelectorAll('#me-judges .judge-chip')];res({dots:dots.length,chips:chips.length,dot:dots[0]?{w:dots[0].getBoundingClientRect().width,h:dots[0].getBoundingClientRect().height}:null})},700))})()`, true);
  if (!jd.dots || !jd.chips) throw new Error('判定牌未渲染 ' + JSON.stringify(jd));
  await idle.assertIdleCdp(ev, 'APK 判定牌', 15000);
  const jm = await ev(BTN_PROBE);
  const judgeEnd = jm.btns.find((b) => /结束出牌/.test(b.text));
  const judgeShot = await capture('judges.png', judgeEnd ? [judgeEnd] : [], { dpr: jm.dpr });
  const index = path.join(OUT, 'index-apk-v1.json');
  let old = [];
  try { old = JSON.parse(fs.readFileSync(index, 'utf8')); } catch (e) { old = []; }
  const at = new Date().toISOString();
  [gameShot, targetShot, judgeShot].forEach((s) => {
    const rel = path.relative(path.join(__dirname, '..'), s.file);
    const row = { file: rel, time: at, commit: COMMIT, prefix: PREFIX, viewport: [gm.viewport[0], gm.viewport[1]], dpr: gm.dpr, bytes: s.info.bytes, rects: s.rectsFile ? path.relative(path.join(__dirname, '..'), s.rectsFile) : null, buttons: s.buttons ? s.buttons.results.map((r) => ({ label: r.label, kind: r.kind, ok: r.ok, center: r.center })) : [] };
    const i = old.findIndex((x) => x.file === rel);
    if (i >= 0) old[i] = row; else old.push(row);
  });
  fs.writeFileSync(index, JSON.stringify(old, null, 1));
  console.log('APK_OK', JSON.stringify({ target, end: endBtn.rect, cancel: cancelBtn.rect, ok: okBtn.rect, jd, index: path.relative(path.join(__dirname, '..'), index) }));
  ws.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
