#!/usr/bin/env node
/* V10 APK 实机取证（1.1.0 / 2026-11-28 用户实测）：
 *   <prefix>skills_bottom.png  5p 双将 5 技能，点开「更多技能」并滚到底，
 *                              断言 overflow-y:auto、5 行齐全、最后一行与「收起技能」完整在块内。
 *   <prefix>fire_hold.png      火攻展示手牌挂到弃牌选择请求后 2.2s 仍在，
 *                              断言 .hand-reveal.is-on、pending 为火攻 chooseCards。
 * 证据帧一律 `adb exec-out screencap -p`；CDP 只驱动/断言。截图状态在断言之后不再改动。
 * 依赖：adb、WebView devtools socket、tools/apk_capture.js、tools/ui_idle.js。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');
const apk = require('./apk_capture');

const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const PREFIX = process.env.APK_SHOT_PREFIX || '10b_apk18_';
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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: !!awaitPromise });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const shot = async (base) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏：' + adb('shell', 'dumpsys', 'window').split('\n').find((x) => /mCurrentFocus/.test(x)));
    const file = path.join(OUT, PREFIX + base);
    const info = apk.screencapTo(file);
    const btn = await apk.validateVisibleButtons(ev, file, { minH: 24 });
    if (!btn.ok) throw new Error(base + ' 按钮像素校验失败：' + btn.results.filter((r) => !r.ok).map((r) => r.reason).join('；'));
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', btn.skipped ? 'noButtons' : 'pixelOK', btn.rectsFile ? 'rects=' + path.basename(btn.rectsFile) : '');
    return { file: path.relative(path.join(__dirname, '..'), file), w: info.w, h: info.h, bytes: info.bytes, buttons: btn.results || [], rects: btn.rectsFile ? path.relative(path.join(__dirname, '..'), btn.rectsFile) : null };
  };

  await ev("(()=>{location.reload();return true})()");
  await sleep(2600);
  await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '菜单');
  await ev("(()=>{document.querySelector('#seg-mode [data-mode=\"5p\"]').click();const d=document.querySelector('#seg-dual [data-dual=\"on\"]');if(d)d.click();const p=document.querySelector('#seg-pace [data-pace=\"fast\"]');if(p)p.click();document.getElementById('btn-start').click();return true})()");
  await waitFor("!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')", 20000, '选将');
  for (let i = 0; i < 16; i++) {
    const done = await ev("(()=>{const s=SGS_UI._state();const r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const c=[...document.querySelectorAll('#general-row .gcard')].find(x=>x.getAttribute('aria-disabled')!=='true'&&!x.classList.contains('is-picked'));if(c)c.click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()");
    if (done) break;
    await sleep(450);
  }
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started&&SGS_UI._state().game.dualMode)", 30000, '双将牌桌');
  const waitHumanPlay = async (timeout) => {
    const end = Date.now() + timeout;
    let last = null;
    while (Date.now() < end) {
      const st = await ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req,g=s.game;const b=document.getElementById('phase-banner');const pr=document.getElementById('tb-prompt');return {type:req&&req.type,human:!!(req&&req.player&&(req.player.isHuman||(g&&req.player.seat===g.humanSeat))),prompt:pr?String(pr.textContent||'').trim():'',bannerOn:!!(b&&Number(getComputedStyle(b).opacity)>0.05),opts:(req&&req.options||[]).length,done:!!(g&&g.over),resume:!!(document.getElementById('resume-overlay')&&document.getElementById('resume-overlay').classList.contains('is-on')),paused:!!(g&&g.paused)}})()`);
      last = st;
      if (st.resume) { await ev("(()=>{const b=document.getElementById('btn-resume');if(b)b.click();return true})()"); await sleep(300); continue; }
      if (st.paused) { await ev("(()=>{try{SGS_UI._state().game.setPaused(false)}catch(e){};return true})()"); await sleep(200); continue; }
      if (st.done) throw new Error('对局结束，未等到人类出牌');
      if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
      if (st.type === 'chooseOption' && st.human) {
        await ev("(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,o=(r&&r.options)||[];const z=o[o.length-1];const a=z&&z.id!=null?z.id:null;try{SGS_UI.answerPending(a)}catch(e){try{SGS_UI.answerPending(null)}catch(e2){}};return true})()");
        await sleep(300); continue;
      }
      if (st.type && st.human && st.type !== 'play') {
        await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()");
        await sleep(250); continue;
      }
      await sleep(250);
    }
    throw new Error('等待人类出牌超时：' + JSON.stringify(last));
  };
  await waitHumanPlay(90000);

  const skill = await ev(`(()=>{
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    const all=Object.keys(SGS_DATA.GENERALS||{}).map(k=>SGS_DATA.GENERALS[k]).filter(x=>x&&x.name&&Array.isArray(x.skills));
    const by=n=>all.find(x=>x.name===n);
    const a=by('卧龙诸葛亮'),b=by('甄姬');
    if(!a||!b) throw new Error('fixture 武将不存在');
    me.general=Object.assign({},a); me.general.skills=(a.skills||[]).slice();
    me.name=a.name; me.skills=(a.skills||[]).slice();
    me.secondGeneral=null; me.dualInactiveSkills=[];
    if(g.mergeSecondGeneral) g.mergeSecondGeneral(me,Object.assign({},b,{skills:(b.skills||[]).slice()}));
    if(g.grantSkills) g.grantSkills(me);
    SGS_UI.render(g);
    return { names:me.name+'/'+me.secondGeneral.name, total:me.skills.length+(me.dualInactiveSkills||[]).length };
  })()`);
  await sleep(450);
  const before = await ev(`(()=>{
    const more=document.querySelector('#me-skills .skill-more');
    const rows=[...document.querySelectorAll('#me-skills .skill-row')].map(e=>e.textContent.trim());
    if(more) more.click();
    return { rows:rows, more:more?more.textContent.trim():null };
  })()`);
  await sleep(350);
  const geo = await ev(`(()=>{
    const b=document.querySelector('.me-skills-block');
    if(!b) throw new Error('技能块不存在');
    const r=b.getBoundingClientRect(), dpr=window.devicePixelRatio||1;
    return { l:r.left, r:r.right, t:r.top, b:r.bottom, dpr:dpr, scrollTop:b.scrollTop };
  })()`);
  const sx = Math.round((geo.l + geo.r) / 2 * geo.dpr);
  const sy1 = Math.round((geo.t + (geo.b - geo.t) * 0.62) * geo.dpr);
  const sy2 = Math.round((geo.t + (geo.b - geo.t) * 0.18) * geo.dpr);
  adb('shell', 'input', 'swipe', String(sx), String(sy1), String(sx), String(sy2), '420');
  await sleep(600);
  const touch = await ev(`(()=>{const b=document.querySelector('.me-skills-block');const s=SGS_UI._state();return {scrollTop:b?b.scrollTop:null,action:!!(s.sel&&s.sel.action),rows:[...document.querySelectorAll('#me-skills .skill-row')].length}})()`);
  console.log('TOUCH_SCROLL', JSON.stringify({ geo: geo, swipe: [sx, sy1, sy2], after: touch }));
  if (!(touch.scrollTop > 10) || touch.action) throw new Error('真实触摸未能滚动技能列：' + JSON.stringify(touch));
  const scroll = await ev(`(()=>{
    const b=document.querySelector('.me-skills-block');
    if(!b) throw new Error('技能块不存在');
    const cs=getComputedStyle(b);
    const rows=[...document.querySelectorAll('#me-skills .skill-row')].map(e=>e.textContent.trim().replace(/ⓘ/g,''));
    const more=document.querySelector('#me-skills .skill-more');
    const before={clientHeight:b.clientHeight,scrollHeight:b.scrollHeight,overflowY:cs.overflowY,scrollTop:b.scrollTop};
    b.scrollTop=b.scrollHeight;
    const br=b.getBoundingClientRect();
    const last=rows.length?document.querySelectorAll('#me-skills .skill-row')[rows.length-1].getBoundingClientRect():null;
    const mr=more?more.getBoundingClientRect():null;
    const inside=r=>!!r&&r.top>=br.top-1&&r.bottom<=br.bottom+1&&r.left>=br.left-1&&r.right<=br.right+1;
    return { before:before, after:{scrollTop:b.scrollTop}, rows:rows, more:more?more.textContent.trim():null, lastInside:inside(last), moreInside:inside(mr), block:{t:br.top,b:br.bottom,l:br.left,r:br.right}, last:last?{t:last.top,b:last.bottom}:null, moreRect:mr?{t:mr.top,b:mr.bottom}:null };
  })()`);
  await sleep(300);
  if (before.rows.length < 1 || !/更多技能/.test(before.more || '')) throw new Error('默认未出现「更多技能」：' + JSON.stringify(before));
  if (scroll.rows.length !== skill.total || scroll.before.overflowY !== 'auto') throw new Error('技能列展开/滚动异常：' + JSON.stringify(scroll));
  if (!(scroll.before.scrollHeight > scroll.before.clientHeight + 2) || !scroll.lastInside || !scroll.moreInside) throw new Error('技能列未真正滚到底：' + JSON.stringify(scroll));
  await idle.assertIdleCdp(ev, 'APK 技能列', 15000);
  const skillShot = await shot('skills_bottom.png');

  // 火攻：注入真实手牌，直接结算；目标 AI 展示后，人类进入弃同花色选择。
  const fire = await ev(`(()=>{
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    const foe=g.players.find(x=>x.alive&&x.seat!==me.seat);
    me.hand=[g.makeCard('tao','heart',5,973001),g.makeCard('shan','heart',7,973002)];
    foe.hand=[g.makeCard('tao','heart',6,973003)];
    SGS_UI.render(g);
    window.__fireDone=false;
    g.resolveFireAttack(me,{id:973000,name:'huogong',type:'trick',suit:'heart',color:'red',cards:[]},foe)
      .then(()=>{window.__fireDone=true})
      .catch(e=>{window.__fireErr=String(e&&e.stack||e);window.__fireDone=true});
    return {me:me.seat,foe:foe.seat};
  })()`);
  let held = null;
  for (let i = 0; i < 60; i++) {
    await sleep(100);
    held = await ev(`(()=>{const s=SGS_UI._state();return {on:!!document.querySelector('#hand-reveal.is-on'),name:(document.querySelector('#hr-name')||{}).textContent||'',suit:(document.querySelector('#hr-suit')||{}).textContent||'',caption:(document.querySelector('#hr-caption')||{}).textContent||'',req:s.pending&&s.pending.req&&{type:s.pending.req.type,reason:s.pending.req.reason},done:window.__fireDone,err:window.__fireErr||null}})()`);
    if (held.req && /火攻/.test(held.req.reason || '')) break;
    if (held.done && !held.req) break;
  }
  if (!(held && held.on && held.req && /火攻/.test(held.req.reason || ''))) throw new Error('火攻展示未挂到弃牌请求：' + JSON.stringify({ fire, held }));
  await sleep(2200);
  const still = await ev(`(()=>({on:!!document.querySelector('#hand-reveal.is-on'),name:(document.querySelector('#hr-name')||{}).textContent||'',suit:(document.querySelector('#hr-suit')||{}).textContent||'',caption:(document.querySelector('#hr-caption')||{}).textContent||'',pending:!!(SGS_UI._state().pending&&/火攻/.test((SGS_UI._state().pending.req.reason||'')))}))()`);
  if (!(still.on && still.pending)) throw new Error('火攻展示 2.2s 后已消失：' + JSON.stringify(still));
  const fireShot = await shot('fire_hold.png');
  await ev("(()=>{if(SGS_UI.answerPending)SGS_UI.answerPending([]);return true})()");
  await sleep(450);
  const after = await ev("(()=>({on:!!document.querySelector('#hand-reveal.is-on'),pending:!!SGS_UI._state().pending}))()");
  if (after.on) throw new Error('回答后展示未收起：' + JSON.stringify(after));

  const indexFile = path.join(OUT, 'index-apk-v18.json');
  const rows = [
    { file: skillShot.file, time: new Date().toISOString(), commit: COMMIT, prefix: PREFIX, check: '5技能展开滚到底', metrics: { before: scroll.before, after: scroll.after, rows: scroll.rows, more: scroll.more }, screenshot: skillShot },
    { file: fireShot.file, time: new Date().toISOString(), commit: COMMIT, prefix: PREFIX, check: '火攻展示保持2.2s', metrics: { held: held, still: still, after: after }, screenshot: fireShot },
  ];
  fs.writeFileSync(indexFile, JSON.stringify(rows, null, 1));
  console.log('APK_V10_OK', JSON.stringify({ skill: { total: skill.total, scroll: scroll.after, rows: scroll.rows, more: scroll.more }, fire: { held: still, after: after }, index: path.relative(path.join(__dirname, '..'), indexFile) }));
  ws.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
