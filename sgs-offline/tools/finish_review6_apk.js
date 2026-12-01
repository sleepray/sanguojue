#!/usr/bin/env node
/* 复核6 APK v22 取证：翻面、8p/3v3 双将 5 选 2、双将势力珠。
 * 证据帧一律 adb exec-out screencap -p；CDP 只驱动/断言。
 * 产物：out/ui/b10b/r6_apk_*.png + *_rects.png + index-apk-v22.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const PREFIX = process.env.APK_SHOT_PREFIX || 'r6_apk_';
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
    if (r.exceptionDetails) { const d = r.exceptionDetails; throw new Error((d.exception && (d.exception.description || d.exception.value)) || d.text || 'eval error'); }
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return; await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const shot = (base, rects, points, check) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base.replace(/\.png$/, '') + '.png');
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    const samples = points && points.length ? apk.samplePixels(file, points, 3) : [];
    if (check) check(samples);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects=' + path.basename(file).replace(/\.png$/, '_rects.png') : '', samples.length ? 'samples=' + JSON.stringify(samples) : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? file.replace(/\.png$/, '_rects.png') : null, samples: samples };
  };
  const rectOf = (r) => ({ l: Math.round(r.l * 3), t: Math.round(r.t * 3), r: Math.round(r.r * 3), b: Math.round(r.b * 3), label: r.label || 'rect', ok: r.ok !== false, line: 3 });

  const reloadHome = async () => {
    await ev("location.href='?screen=home&t='+Date.now()");
    await waitFor("!!(document.getElementById('screen-menu')&&document.getElementById('screen-menu').classList.contains('is-active'))", 30000, '主菜单');
  };
  const startFromMenu = async (mode, dual) => {
    await reloadHome();
    await ev(`(()=>{const m=document.querySelector('#seg-mode [data-mode="${mode}"]');if(m)m.click();const d=document.querySelector('#seg-dual [data-dual="${dual ? 'on' : 'off'}"]');if(d&&d.classList.contains('is-on')!==${dual ? 'true' : 'false'})d.click();const p=document.querySelector('#seg-pace [data-pace="fast"]');if(p)p.click();document.getElementById('btn-start').click();return true})()`);
  };
  const pickPairOrOne = async (dual) => {
    for (let i = 0; i < 40; i++) {
      const done = await ev(`(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req;if(!r||r.type!=='chooseGeneral')return true;const cards=[...document.querySelectorAll('#general-row .gcard')];const need=r.dualStep?1:(r.dual?2:1);if(!r.dualStep){let picked=0;for(const c of cards){if(picked>=(r.dual?2:1))break;if(c.getAttribute('aria-disabled')==='true'||c.classList.contains('is-picked'))continue;c.click();picked++;}}else{const c=cards.find(x=>x.getAttribute('aria-disabled')!=='true');if(c)c.click();}const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return false})()`);
      if (done) return;
      await sleep(350);
    }
    throw new Error('选将超时');
  };
  const waitHumanPlay = async (timeout) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const st = await ev("(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,g=s.game,b=document.getElementById('phase-banner'),p=document.getElementById('tb-prompt');return {type:r&&r.type,human:!!(r&&r.player&&(r.player.isHuman||(g&&r.player.seat===g.humanSeat))),prompt:p?String(p.textContent||'').trim():'',banner:!!(b&&Number(getComputedStyle(b).opacity)>0.05),done:!!(g&&g.over),paused:!!(g&&g.paused),opts:document.querySelectorAll('#modal-root .option-btn').length}})()");
      if (st.paused) { await ev("(()=>{try{SGS_UI._state().game.setPaused(false)}catch(e){};return true})()"); await sleep(200); continue; }
      if (st.done) throw new Error('对局结束');
      if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.banner) return;
      if (st.opts) { await ev("(()=>{const o=[...document.querySelectorAll('#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()"); await sleep(300); continue; }
      if (st.type && st.human) { await ev("(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()"); await sleep(220); continue; }
      await sleep(350);
    }
    throw new Error('等待人类出牌超时');
  };

  /* 1) 翻面：曹仁【据守】真实触发，冻结后截图 */
  await startFromMenu('8p', false);
  await pickPairOrOne(false);
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '牌桌');
  const flip = await ev(`(async()=>{const s=SGS_UI._state(),g=s.game;const c=Object.keys(SGS_DATA.GENERALS).map(k=>SGS_DATA.GENERALS[k]).find(x=>x.name==='曹仁');const t=g.players.find(x=>!x.isHuman&&x.alive);t.general=c;t.secondGeneral=null;t.skills=['jushou'];t.flipped=false;t.flags=t.flags||{};t.hp=4;t.maxHp=4;const oa=g.askOption;g.askOption=async(_p,x)=>/据守/.test(String(x))?'yes':null;await g.phaseEnd(t);g.askOption=oa;g.setPaused(true);g.phase='play';g.currentSeat=g.humanSeat;SGS_UI.render(g);return {seat:t.seat,flipped:t.flipped,hp:t.hp}})()`, true);
  await sleep(1800);
  const flipGeo = await ev(`(()=>{const seat=[...document.querySelectorAll('#seats .seat.is-flipped')][0];if(!seat)return {error:'没有翻面座位'};const R=(el)=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const k=seat.querySelector('.seat-kingdom'),role=seat.querySelector('.seat-role'),name=seat.querySelector('.seat-name'),art=seat.querySelector('.seat-art');const hit=(el)=>{const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;const h=document.elementFromPoint(x,y);return {ok:!!(h&&(h===el||el.contains(h))),tag:h&&h.className}};const cs=getComputedStyle(art,'::after');return {seat:R(seat),art:R(art),kingdom:R(k),role:R(role),name:R(name),bg:cs.backgroundImage,z:cs.zIndex,hitK:hit(k),hitR:hit(role),texts:[...seat.querySelectorAll('*')].filter(e=>/翻\\s*面/.test(e.textContent||'')&&e.children.length===0).length}})()`);
  if (!flipGeo || flipGeo.error) throw new Error('翻面断言失败：' + JSON.stringify(flipGeo));
  if (!/fanmian_card/.test(flipGeo.bg) || parseInt(flipGeo.z, 10) > 1) throw new Error('牌背资源/z-index 不符：' + JSON.stringify(flipGeo));
  if (!flipGeo.hitK.ok || !flipGeo.hitR.ok) throw new Error('珠子被牌背遮住：' + JSON.stringify(flipGeo));
  if (flipGeo.texts) throw new Error('DOM 里出现第二处翻面文字');
  await sleep(1800); // 等 WebView 把翻面牌背真正合成到 surface
  const flipShot = shot('flip.png', [
    rectOf({ l: flipGeo.seat.l, t: flipGeo.seat.t, r: flipGeo.seat.r, b: flipGeo.seat.b, label: 'flip-seat' }),
    rectOf({ l: flipGeo.kingdom.l, t: flipGeo.kingdom.t, r: flipGeo.kingdom.r, b: flipGeo.kingdom.b, label: 'kingdom' }),
    rectOf({ l: flipGeo.name.l, t: flipGeo.name.t, r: flipGeo.name.r, b: flipGeo.name.b, label: 'name' }),
  ], [[(flipGeo.art.l + flipGeo.art.r) / 2 * 3, (flipGeo.art.t + flipGeo.art.b) / 2 * 3], [(flipGeo.kingdom.l + flipGeo.kingdom.r) / 2 * 3, (flipGeo.kingdom.t + flipGeo.kingdom.b) / 2 * 3]],
  (cols) => { const paper = cols[0]; if (!(paper[0] > 120 && paper[1] > 100 && paper[2] > 70)) throw new Error('牌背中心不是纸色：' + JSON.stringify(cols)); });

  /* 1b) 自己翻面：人类曹仁【据守】 */
  const selfFlip = await ev(`(async()=>{const s=SGS_UI._state(),g=s.game;g.setPaused(false);const c=Object.keys(SGS_DATA.GENERALS).map(k=>SGS_DATA.GENERALS[k]).find(x=>x.name==='曹仁');const me=g.players[g.humanSeat];me.general=c;me.secondGeneral=null;me.skills=['jushou'];me.flipped=false;me.flags=me.flags||{};me.hp=4;me.maxHp=4;const oa=g.askOption;g.askOption=async(_p,x)=>/据守/.test(String(x))?'yes':null;await g.phaseEnd(me);g.askOption=oa;g.setPaused(true);g.phase='play';g.currentSeat=g.humanSeat;SGS_UI.render(g);return {flipped:me.flipped}})()`, true);
  await sleep(2200);
  const selfGeo = await ev(`(()=>{const p=document.getElementById('me-portrait');if(!p||!p.classList.contains('is-flipped'))return {error:'自己未翻面'};const art=document.getElementById('me-art');const cs=getComputedStyle(art,'::before');const role=p.querySelector('.pf-role'),king=p.querySelector('.pf-kingdom'),name=p.querySelector('.pf-name');const R=(el)=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const hit=(el)=>{const r=el.getBoundingClientRect();const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {ok:!!(h&&(h===el||el.contains(h))),tag:h&&h.className}};return {art:R(art),role:R(role),king:R(king),name:R(name),bg:cs.backgroundImage,z:cs.zIndex,hitR:hit(role),hitK:hit(king),texts:[...p.querySelectorAll('*')].filter(e=>/翻\s*面/.test(e.textContent||'')&&e.children.length===0).length}})()`);
  if (!selfGeo || selfGeo.error) throw new Error('自己翻面断言失败：' + JSON.stringify(selfGeo));
  if (!/fanmian_card/.test(selfGeo.bg) || parseInt(selfGeo.z, 10) > 1) throw new Error('自己翻面牌背不符：' + JSON.stringify(selfGeo));
  if (!selfGeo.hitR.ok || !selfGeo.hitK.ok) throw new Error('自己翻面珠子被遮：' + JSON.stringify(selfGeo));
  await sleep(1200);
  const selfShot = shot('flip_self.png', [
    rectOf({ l: selfGeo.art.l, t: selfGeo.art.t, r: selfGeo.art.r, b: selfGeo.art.b, label: 'me-flip' }),
    rectOf({ l: selfGeo.king.l, t: selfGeo.king.t, r: selfGeo.king.r, b: selfGeo.king.b, label: 'me-kingdom' }),
    rectOf({ l: selfGeo.name.l, t: selfGeo.name.t, r: selfGeo.name.r, b: selfGeo.name.b, label: 'me-name' }),
  ], [[(selfGeo.art.l + selfGeo.art.r) / 2 * 3, (selfGeo.art.t + selfGeo.art.b) / 2 * 3]], (cols) => {
    if (!(cols[0][0] > 120 && cols[0][1] > 100 && cols[0][2] > 70)) throw new Error('自己翻面牌背不是纸色：' + JSON.stringify(cols));
  });

  /* 2) 8p / 3v3 双将选将 5 张 */
  const selectShots = [];
  for (const mode of ['8p', '3v3']) {
    let ok = false, last = null;
    for (let attempt = 0; attempt < 8 && !ok; attempt++) {
      const seed = 1 + attempt;
      await ev(`location.href='?screen=select&seed=${seed}&mode=${mode}&dual=1'`);
      await waitFor("!!(document.getElementById('screen-select')&&document.getElementById('screen-select').classList.contains('is-active')&&document.querySelectorAll('#general-row .gcard').length)", 20000, mode + ' 选将');
      const info = await ev(`(()=>{const s=SGS_UI._state();const cards=[...document.querySelectorAll('#general-row .gcard')];const R=(el)=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const t=document.getElementById('select-title');return {cards:cards.length,role:(document.getElementById('select-role')||{}).textContent||'',step:s.pending&&s.pending.req&&s.pending.req.dualStep||'',rects:cards.map(c=>R(c)),names:cards.map(c=>String((c.querySelector('.gc-name')||{}).textContent||'').trim()),nameRects:cards.map(c=>{const n=c.querySelector('.gc-name');return n?R(n):null}),title:t?R(t):null}})()`);
      last = info;
      if (mode === '3v3' || (info.cards === 5 && info.step !== 'main')) {
        const fileName = 'select_' + mode + '_five.png';
        const rects = info.rects.map((r, i) => rectOf({ l: r.l, t: r.t, r: r.r, b: r.b, label: (info.names[i] || 'card') + ' #' + (i + 1), ok: true }));
        const nr = (info.nameRects || []).find(Boolean) || info.rects[0];
        const pts = [];
        for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) {
          pts.push([(nr.l + (nr.r - nr.l) * (0.2 + gx * 0.3)) * 3, (nr.t + (nr.b - nr.t) * (0.2 + gy * 0.3)) * 3]);
        }
        await sleep(900); // WebView 合成器滞后：DOM 已切选将后，screencap 仍可能抓到上一帧牌桌
        const s = shot(fileName, rects, pts, (cols) => {
          if (!cols.some((c) => Math.max(c[0], c[1], c[2]) > 120)) throw new Error(mode + ' 选将卡名未渲染：' + JSON.stringify(cols));
        });
        selectShots.push({ mode, cards: info.cards, role: info.role, step: info.step, names: info.names, shot: s.rel, rects: path.relative(ROOT, s.rects) });
        ok = true;
      }
    }
    if (!ok) throw new Error(mode + ' 双将没拿到 5 张普通候选：' + JSON.stringify(last));
  }

  /* 3) 双将势力珠（5p），暂停后截图 */
  await startFromMenu('5p', true);
  await pickPairOrOne(true);
  await waitFor("!!(SGS_UI._state().game&&SGS_UI._state().game.started)", 30000, '5p 双将牌桌');
  await sleep(900);
  const bead = await ev(`(()=>{const g=SGS_UI._state().game;g.setPaused(true);g.phase='play';g.currentSeat=g.humanSeat;SGS_UI.render(g);const R=(el)=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};const over=(a,b)=>a&&b&&a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5;const out=[];document.querySelectorAll('#seats .seat.seat-dual').forEach(seat=>{const k=seat.querySelector('.seat-kingdom');if(!k)return;const kr=k.getBoundingClientRect();const hits=[];['.seat-name','.seat-hand','.seat-hp','.seat-equip-list','.seat-judges'].forEach(sel=>{const el=seat.querySelector(sel);if(el&&el.getBoundingClientRect().width>1&&over(kr,el.getBoundingClientRect()))hits.push(sel)});if(kr.left<-1||kr.top<-1||kr.right>innerWidth+1||kr.bottom>innerHeight+1)hits.push('out');out.push({seat:seat.dataset.seat,cls:seat.className,k:R(k),hits:hits})});return out})()`);
  await waitFor("!document.querySelector('.phase-banner.is-on') && !document.querySelector('.flow-float') && !document.querySelector('.fx-float')", 8000, '势力珠截图空闲').catch(() => {});
  await sleep(600);
  const bad = bead.filter((x) => x.hits.length);
  if (bad.length) throw new Error('势力珠命中/越界：' + JSON.stringify(bad));
  const beadRects = bead.map((x) => rectOf({ l: x.k.l, t: x.k.t, r: x.k.r, b: x.k.b, label: 'seat' + x.seat + ' ' + (x.cls.indexOf('kd-below') >= 0 ? 'below' : 'left'), ok: true }));
  const beadShot = shot('bead.png', beadRects, bead.map((x) => [((x.k.l + x.k.r) / 2) * 3, ((x.k.t + x.k.b) / 2) * 3]), (cols) => {
    if (cols.some((c) => Math.max(c[0], c[1], c[2]) < 30)) throw new Error('势力珠中心取色过暗：' + JSON.stringify(cols));
  });

  const idx = { commit: (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })(), viewport: { w: 998, h: 448 }, dpr: 3, flip: { seat: flip.seat, shot: flipShot.rel, rects: path.relative(ROOT, flipShot.rects), geo: flipGeo }, flipSelf: { shot: selfShot.rel, rects: path.relative(ROOT, selfShot.rects), geo: selfGeo }, selects: selectShots, bead: { count: bead.length, shot: beadShot.rel, rects: path.relative(ROOT, beadShot.rects), seats: bead } };
  fs.writeFileSync(path.join(OUT, 'index-apk-v22.json'), JSON.stringify(idx, null, 1));
  console.log('APK_OK', path.relative(ROOT, path.join(OUT, 'index-apk-v22.json')));
  ws.close();
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
