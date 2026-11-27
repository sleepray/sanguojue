#!/usr/bin/env node
/* V1 取证探针（复核3）：验证 -no-window 模拟器下 adb screencap 与 CDP 截图的差异，
 * 并给出「结束出牌 / 取消 / 确认」按钮的 screencap 像素校验基线。
 *
 * 状态：5p 双将真实对局（人类出牌）→ 注入一张【杀】→ 点目标，两个状态各拍 3 帧：
 *   <state>_screencap.png        adb exec-out screencap -p（证据帧）
 *   <state>_cdp_false.png        CDP fromSurface:false
 *   <state>_cdp_true.png         CDP fromSurface:true（U9 根因复现用，不用作证据）
 * 另存 <state>_screencap_rects.png（断言矩形叠框）。
 *
 * 用法：node tools/finish3_v1_probe.js
 * 输出：out/ui/b10b/v1_probe/ + v1_probe.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');
const apk = require('./apk_capture');

const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b', 'v1_probe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const unix = execFileSync(apk.ADB, ['shell', 'cat', '/proc/net/unix'], { encoding: 'utf8' });
  const m = unix.match(/webview_devtools_remote_(\d+)/);
  if (!m) throw new Error('找不到 WebView devtools socket');
  execFileSync(apk.ADB, ['forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + m[1]]);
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
  await idle.assertIdleCdp(ev, 'V1 对局态', 15000);

  const meta = await ev("(()=>({dpr:window.devicePixelRatio||1,w:innerWidth,h:innerHeight}))()");
  console.log('META', JSON.stringify(meta));

  const measure = () => {
    const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
    const vis = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
    const bar = document.getElementById('action-bar');
    const btns = bar ? [...bar.querySelectorAll('.bar-btn')].filter(vis).map((b) => {
      const r = R(b);
      const hit = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2);
      return { text: b.textContent.trim(), kind: b.classList.contains('is-primary') ? 'primary' : (b.classList.contains('is-danger') ? 'danger' : 'plain'), rect: r, hitSelf: !!(hit && (hit === b || b.contains(hit))), hit: hit ? (hit.className || hit.tagName) : null };
    }) : [];
    return { btns: btns, scene: ([...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active')) || {}).id, dpr: window.devicePixelRatio || 1, w: innerWidth, h: innerHeight };
  };

  const capture = async (state, expectButtons) => {
    const measured = await ev('(' + measure.toString() + ')()');
    for (const want of expectButtons) {
      if (!measured.btns.some((b) => b.text.indexOf(want) >= 0)) throw new Error(state + ' 缺按钮：' + want + ' / ' + JSON.stringify(measured.btns.map((b) => b.text)));
    }
    const buttons = measured.btns.filter((b) => expectButtons.some((w) => b.text.indexOf(w) >= 0));
    // 先断言后截图：截图与断言同一状态，不再追加 reduce-motion。
    const scFile = path.join(OUT, state + '_screencap.png');
    const sc = apk.screencapTo(scFile);
    const cdpFalse = await send('Page.captureScreenshot', { format: 'png', fromSurface: false });
    const cdpTrue = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const fFile = path.join(OUT, state + '_cdp_false.png');
    const tFile = path.join(OUT, state + '_cdp_true.png');
    fs.writeFileSync(fFile, Buffer.from(cdpFalse.data, 'base64'));
    fs.writeFileSync(tFile, Buffer.from(cdpTrue.data, 'base64'));
    const check = apk.validateButtons(scFile, path.join(OUT, state + '_screencap_rects.png'), meta.dpr, buttons);
    // CDP 帧也按同一按钮矩形取色，记录它是否把按钮画对（fromSurface:true 预期不合格）。
    const cdpChecks = {};
    [[fFile, 'false'], [tFile, 'true']].forEach(([f, key]) => {
      const size = apk.pngSize(f);
      const sx = size.w / meta.w, sy = size.h / meta.h;
      cdpChecks[key] = { size: [size.w, size.h], scale: +((sx + sy) / 2).toFixed(3), results: buttons.map((b) => {
        const r = b.rect;
        const center = [((r.l + r.r) / 2) * sx, ((r.t + r.b) / 2) * sy];
        const corners = [[(r.l + r.r) / 2, r.t + (r.b - r.t) * 0.2], [(r.l + r.r) / 2, r.b - (r.b - r.t) * 0.2]].map((p) => [p[0] * sx, p[1] * sy]);
        const rgb = apk.samplePixels(f, [center].concat(corners), 3);
        const matcher = b.kind === 'primary' ? apk.isGold : (b.kind === 'danger' ? apk.isDarkRed : apk.isDarkNeutral);
        return { label: b.text, kind: b.kind, center: rgb[0], corner1: rgb[1], corner2: rgb[2], matches: rgb.filter(matcher).length };
      }) };
    });
    return { state: state, viewport: [meta.w, meta.h], dpr: meta.dpr, measured: measured, screencap: { file: sc.file, size: [sc.w, sc.h], bytes: sc.bytes }, rects: check, cdp: cdpChecks };
  };

  const rows = [];
  rows.push(await capture('game', ['结束出牌']));

  // 选目标：注入【杀】→ 点手牌 → 点对手座位
  const target = await ev("(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];if(!(me.hand||[]).some(c=>c.name==='sha'))me.hand.push(g.makeCard('sha','spade',7,990001));SGS_UI.render(g);const cid=me.hand.find(c=>c.name==='sha').id;const el=document.querySelector('.hand-card[data-cid=\"'+cid+'\"]');if(el)el.click();return {seat:g.players.find(p=>p.seat!==g.humanSeat&&p.alive).seat}})()");
  await sleep(400);
  await ev("(()=>{const t=document.querySelector('#seats .seat[data-seat=\"" + target.seat + "\"]');if(t)t.click();return true})()");
  // 等按钮矩形两次采样一致
  let prev = '';
  for (let i = 0; i < 30; i++) {
    const cur = await ev("(()=>[...document.querySelectorAll('#action-bar .bar-btn')].filter(b=>{const r=b.getBoundingClientRect(),c=getComputedStyle(b);return r.width>1&&c.display!=='none'}).map(b=>b.textContent.trim()+':'+Math.round(b.getBoundingClientRect().width)+'x'+Math.round(b.getBoundingClientRect().height)).join('|'))()");
    if (cur && cur === prev) break;
    prev = cur; await sleep(250);
  }
  await idle.assertIdleCdp(ev, 'V1 选目标态', 15000, { allowAim: true });
  rows.push(await capture('target', ['取消', '确认']));

  fs.writeFileSync(path.join(OUT, 'v1_probe.json'), JSON.stringify({ at: new Date().toISOString(), rows: rows }, null, 1));
  rows.forEach((r) => {
    console.log('V1', r.state, 'screencap=' + r.screencap.size.join('x'), 'rectOK=' + r.rects.ok,
      'cdpFalse=' + JSON.stringify(r.cdp.false.results.map((x) => x.matches)),
      'cdpTrue=' + JSON.stringify(r.cdp.true.results.map((x) => x.matches)),
      'rects=' + path.basename(r.rects.rectsFile));
  });
  ws.close();
  console.log('V1_PROBE_OK');
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
