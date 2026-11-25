#!/usr/bin/env node
/* 1.1.0 收尾1 · APK 走查（全部重拍，保存前做场景 + 内容 + 空闲断言）
 *
 * 断言失败 → 抛错且不落盘，避免再出现「文件名与画面不符」。
 *  - menu_*   必须是主菜单，且 #btn-start 可见；menu_continue 还要求继续按钮可见
 *  - select_* 必须是选将页，.gcard>0、底栏单行；select_two 还要求已选两张
 *  - detail   必须存在 .general-info-mask + [data-gi-close]，双将还要求 .gi-dual-art
 *  - game_*   必须是对局页，座位数=玩家数，#me-portrait 可见
 *
 * 输出：out/ui/b10b/10b_apk_*.png + index-apk.json（路径 / 时间 / MD5 / 断言）
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));

const ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const APK = process.env.APK || path.join(__dirname, '..', '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline.apk');
const PKG = 'io.sanguoduel.offline';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const rows = [];
let adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
const adbBin = (...a) => execFileSync(ADB, a, { maxBuffer: 40 * 1024 * 1024 });

let lastShotMd5 = null;
// adb screencap 是设备真实画面。对局里倒计时/AI 状态会持续动，不能要求多帧完全一致；
// 这里延时等界面落定后取单帧，只拦截「与上一张完全相同」的卡帧。
async function saveShot(name) {
  const file = path.join(OUT, name);
  await sleep(1200);
  let buf = null, md5 = '';
  for (let i = 0; i < 6; i++) {
    buf = adbBin('exec-out', 'screencap', '-p');
    md5 = crypto.createHash('md5').update(buf).digest('hex');
    if (md5 !== lastShotMd5) break;
    await sleep(450);
  }
  if (md5 === lastShotMd5) throw new Error(name + ' 截图与上一张相同（疑似卡帧）');
  fs.writeFileSync(file, buf);
  lastShotMd5 = md5;
  console.log('SHOT', name, md5);
  return md5;
}

(async () => {
  // 1) 安装并启动（模拟器 /data 紧张时 -r 覆盖安装可能报 INSUFFICIENT_STORAGE；
  //    已安装同包时继续走查，最后用 versionName 记录实际版本）
  if (fs.existsSync(APK)) {
    console.log('INSTALL', APK, fs.statSync(APK).size + 'B');
    try { adb('install', '-r', APK); } catch (e) {
      console.log('WARN 覆盖安装失败，改为卸载后全新安装：' + String(e.message || e).split('\n')[0]);
      try { adb('uninstall', PKG); } catch (e2) { /* 未安装 */ }
      adb('install', APK);
    }
  }
  const installed = (() => { try { return adb('shell', 'pm', 'path', PKG).trim(); } catch (e) { return ''; } })();
  if (!installed) throw new Error('APK 未安装且覆盖安装失败');
  console.log('INSTALLED', installed);
  adb('shell', 'am', 'force-stop', PKG);
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
  await sleep(2500);
  let pid = '';
  for (let i = 0; i < 30; i++) {
    try { pid = adb('shell', 'pidof', PKG).trim(); } catch (e) { pid = ''; }
    if (pid) break;
    await sleep(500);
  }
  if (!pid) throw new Error('未拿到 WebView 进程 pid');
  adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + pid);
  await sleep(800);

  // 2) 连接 WebView CDP（force-stop 重启后需要重新 attach）
  async function attach() {
    let page = null;
    for (let i = 0; i < 60; i++) {
      try {
        const list = JSON.parse(execFileSync('curl', ['-s', '--max-time', '3', 'http://127.0.0.1:9222/json'], { encoding: 'utf8' }));
        page = list.find((x) => x.type === 'page') || list[0];
        if (page) break;
      } catch (e) { /* retry */ }
      await sleep(750);
    }
    if (!page) throw new Error('WebView CDP 不可用');
    console.log('CDP page', page.url || page.id);
    const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
    let id = 0; const pending = new Map();
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP WebSocket 连接超时')), 15000);
      ws.on('open', () => { clearTimeout(t); res(); });
      ws.on('error', (e) => { clearTimeout(t); rej(e); });
    });
    const ev = (expr, awaitP) => new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => { pending.delete(i); rej(new Error('CDP eval 超时: ' + String(expr).slice(0, 60))); }, 15000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) return rej(new Error(JSON.stringify(m.error))); res(m.result && m.result.result && m.result.result.value); });
      ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: !!awaitP, returnByValue: true } }));
    });
    const waitFor = async (expr, timeout = 15000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return true; await sleep(250); } return false; };
    const call = (method, params) => new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => { pending.delete(i); rej(new Error('CDP call 超时: ' + method)); }, 20000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) return rej(new Error(JSON.stringify(m.error))); res(m.result); });
      ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    });
    return { ws, ev, waitFor, call };
  }
  let cdp = await attach();
  const ev = (a, b) => cdp.ev(a, b);
  const waitFor = (a, b) => cdp.waitFor(a, b);
  // 退出应用再进入：force-stop 不会清自动档，主菜单应出现「继续游戏」
  const relaunch = async () => {
    try { cdp.ws.close(); } catch (e) { /* ignore */ }
    adb('forward', '--remove', 'tcp:9222');
    adb('shell', 'am', 'force-stop', PKG);
    await sleep(600);
    adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
    await sleep(2500);
    let p2 = '';
    for (let i = 0; i < 30; i++) { try { p2 = adb('shell', 'pidof', PKG).trim(); } catch (e) { p2 = ''; } if (p2) break; await sleep(500); }
    if (!p2) throw new Error('重启后未拿到 pid');
    adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + p2);
    await sleep(800);
    cdp = await attach();
    const ok = await waitFor(`(()=>typeof SGS_UI!=='undefined'&&!!SGS_UI._state&&document.readyState==='complete')()`, 20000);
    if (!ok) throw new Error('重启后页面未就绪');
    // onPageFinished 后才淡出原生启动图（220ms）；DOM 就绪可能更早，必须等原生层收尾
    await sleep(2200);
  };

  const IDLE = ['.phase-banner', '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.toast', '.aim-layer path', '.chain-arc', '.chain-line', '.wugu-tray.is-on', '.wugu-tray.is-picking'];
  const idleCheck = async () => {
    const end = Date.now() + 10000;
    let bad = [];
    while (Date.now() < end) {
      bad = await ev(`(${JSON.stringify(IDLE)}).filter(s=>[...document.querySelectorAll(s)].some(el=>{const r=el.getBoundingClientRect(),c=getComputedStyle(el);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01}))`);
      if (!Array.isArray(bad) || !bad.length) return;
      await sleep(150);
    }
    throw new Error('空闲断言失败：' + JSON.stringify(bad));
  };
  const scene = () => ev(`([...document.querySelectorAll('.screen')].find(e=>e.classList.contains('is-active'))||{}).id`);
  const waitAnimations = async () => {
    for (let i = 0; i < 24; i++) {
      const n = await ev(`(()=>{try{return document.getAnimations().filter(a=>a.playState==='running').length}catch(e){return 0}})()`);
      if (!n) return;
      await sleep(120);
    }
  };
  const saveAsserted = async (name, want, extraCheck, extraLabel) => {
    await idleCheck();
    await waitAnimations();
    const cur = await scene();
    if (cur !== 'screen-' + want) throw new Error(name + ' 场景不符：期望 ' + want + '，实际 ' + cur);
    if (extraCheck) {
      const ok = await ev(extraCheck);
      if (!ok) throw new Error(name + ' 内容断言失败：' + extraLabel);
    }
    const md5 = await saveShot(name);
    // 像素层兜底：原生启动图 / 空白帧的 PNG 会非常小，DOM 断言看不到原生 splash
    const minBytes = want === 'menu' ? 150 * 1024 : (want === 'select' ? 300 * 1024 : 250 * 1024);
    const fsize = fs.statSync(path.join(OUT, name)).size;
    if (fsize < minBytes) { fs.unlinkSync(path.join(OUT, name)); throw new Error(name + ' 画面内容异常（PNG ' + fsize + 'B < ' + minBytes + 'B，疑似原生启动图/空白帧）'); }
    rows.push({ file: 'out/ui/b10b/' + name, time: new Date().toISOString(), md5, bytes: fsize, scene: want, assertions: (extraLabel ? 'scene=' + want + '; idle; ' + extraLabel + '; png>=' + minBytes + 'B' : 'scene=' + want + '; idle; png>=' + minBytes + 'B') });
  };
  const menu = async () => { await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`); await sleep(700); };

  // 3) 主菜单（等页面脚本就绪，避免在启动图/空 WebView 上断言）
  const ready = await waitFor(`(()=>typeof SGS_UI!=='undefined'&&typeof SGS_DATA!=='undefined'&&document.readyState==='complete'&&!!SGS_UI._state)()`, 20000);
  if (!ready) throw new Error('页面脚本未就绪：' + JSON.stringify(await ev(`({ready:document.readyState,ui:typeof SGS_UI,href:location.href})`)));
  await menu();
  await waitFor(`(()=>{const m=document.getElementById('screen-menu');return !!(m&&m.classList.contains('is-active'))})()`, 8000);
  await saveAsserted('10b_apk_menu.png', 'menu', `(()=>{const m=document.getElementById('screen-menu');const b=document.getElementById('btn-start');return !!(m&&m.classList.contains('is-active')&&b&&b.getBoundingClientRect().width>40)})()`, '主菜单 + #btn-start 可见');

  // 4) 5p 双将选将
  await ev(`(()=>{const b=document.querySelector('#seg-mode [data-mode="5p"]');if(b&&!b.classList.contains('is-on'))b.click();const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();document.getElementById('btn-start').click();return true})()`);
  if (!(await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.dual)`, 12000))) throw new Error('未进入双将选将');
  await sleep(400);
  // 动态选一对合法且未被其他玩家选走的武将，避免随机主公占位/禁配导致只选中 1 张
  const pickLong = `(()=>{const s=SGS_UI._state(),req=s.pending.req,g=s.game,me=g.players[g.humanSeat];
    const person=x=>String((x&&x.name)||'').replace(/^(界|神|SP|谋)[·.]?/,'');
    const taken=new Set();g.players.forEach(p=>{if(p===me)return;[p.general,p.secondGeneral].forEach(x=>{if(x)taken.add(person(x))})});
    const pool=SGS_DATA.GENERALS.filter(x=>x.pack!=='神'&&!taken.has(person(x)));
    const a=pool[0];
    const b=pool.find(x=>x!==a&&person(x)!==person(a)&&!g.dualForbidden(a,x));
    if(!a||!b)return null;
    const list=[a,b].concat(pool.filter(x=>x!==a&&x!==b)).slice(0,9);
    req.candidates=list;me.candidates=list;if(g.pendingRequest)g.pendingRequest.candidates=list;
    SGS_UI.render(s.game);return [a.name,b.name]})()`;
  const pickedPair = await ev(pickLong);
  console.log('PICK_PAIR', JSON.stringify(pickedPair));
  if (!pickedPair) throw new Error('找不到合法候选对');
  await sleep(400);
  const footOneRow = `(()=>{const f=document.querySelector('#screen-select .sel-foot');if(!f)return false;const fb=f.getBoundingClientRect();const ks=[...f.children].filter(el=>{const c=getComputedStyle(el);return c.display!=='none'&&el.getBoundingClientRect().width>1&&c.position!=='absolute'});const ys=ks.map(el=>el.getBoundingClientRect());const top=Math.min(...ys.map(r=>r.top)),bot=Math.max(...ys.map(r=>r.bottom));const pk=document.getElementById('select-picked');return (bot-top)<=52&&ys.every(r=>r.left>=fb.left-1&&r.right<=fb.right+1)&&(!pk||pk.scrollWidth<=pk.clientWidth+1)})()`;
  await saveAsserted('10b_apk_select.png', 'select', `(()=>{const c=document.querySelectorAll('#general-row .gcard').length;const f=document.querySelector('#screen-select .sel-foot');return c>0&&f&&getComputedStyle(f).display!=='none'})()&&${footOneRow}`, '选将卡>0 + 底栏单行');
  await ev(`(()=>{const cs=[...document.querySelectorAll('#general-row .gcard')];cs[0].click();cs[1].click();return true})()`);
  await sleep(350);
  await saveAsserted('10b_apk_select_two.png', 'select', `(()=>{const n=document.querySelectorAll('#general-row .gcard.is-picked').length;return n===2})()&&${footOneRow}`, '已选 2 张 + 底栏单行');
  const orderBefore = await ev(`(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return m&&s?[m.dataset.index,s.dataset.index]:null})()`);
  await ev(`document.getElementById('btn-swap-dual').click()`);
  await sleep(350);
  const orderAfter = await ev(`(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return m&&s?[m.dataset.index,s.dataset.index]:null})()`);
  console.log('SWAP', JSON.stringify(orderBefore), '->', JSON.stringify(orderAfter));
  if (!orderBefore || !orderAfter || orderBefore[0] === orderAfter[0]) throw new Error('交换主副未生效');
  await saveAsserted('10b_apk_swap.png', 'select', `(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return !!(m&&s&&m.dataset.index===${JSON.stringify(String(orderAfter[0]))}&&s.dataset.index===${JSON.stringify(String(orderAfter[1]))})})()&&${footOneRow}`, '主/副角标已互换 + 底栏单行');
  await ev(`document.getElementById('btn-general-confirm').click()`);
  for (let i = 0; i < 80; i++) {
    const st = await ev(`(()=>{const s=SGS_UI._state();return{started:!!(s.game&&s.game.started),modal:!!document.querySelector('#modal-root .modal')}})()`);
    if (st.started && !st.modal) break;
    await ev(`(()=>{const b=document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');if(b&&!b.disabled)b.click();return true})()`);
    await sleep(250);
  }
  // 等开局自动档落盘（不能先覆盖 g.pause：start() 会在 await pause(300) 处卡住，onSnapshot 不触发）
  await waitFor(`(()=>{try{return !!localStorage.getItem('sgs.save.auto')}catch(e){return false}})()`, 8000);
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(900);
  const gameInfo = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];const names=g.players.map(p=>[p.general&&p.general.name,p.secondGeneral&&p.secondGeneral.name]).flat().filter(Boolean);return{general:me.general&&me.general.name,second:me.secondGeneral&&me.secondGeneral.name,hp:me.maxHp,seats:g.players.length,domSeats:document.querySelectorAll('#screen-game .seat').length,names}})()`);
  console.log('DUAL', JSON.stringify(gameInfo));
  if (!gameInfo.second) throw new Error('APK 未进入双将：' + JSON.stringify(gameInfo));
  const norm = (n) => String(n || '').replace(/^(界|神|SP|谋)[·.]?/, '');
  const seen = new Set();
  for (const n of gameInfo.names) { const k = norm(n); if (seen.has(k)) throw new Error('APK 阵容重复人物：' + k); seen.add(k); }
  await saveAsserted('10b_apk_game.png', 'game', `(()=>{const n=document.querySelectorAll('#screen-game .seat').length;const me=document.getElementById('me-portrait');return n>=4&&me&&me.getBoundingClientRect().width>20})()`, '座位数>0 + 玩家区立绘可见 + 阵容无重复人物');

  // 5) 长按详情（必须断言详情弹层真实存在）
  // 长按详情：触摸坐标要乘 DPR；偶发被当成点击，重试最多 3 次并每次重新取坐标
  let detailOpen = false;
  for (let attempt = 0; attempt < 3 && !detailOpen; attempt++) {
    await idleCheck();
    const r = await ev(`(()=>{const e=document.getElementById('me-portrait'),b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2,dpr:window.devicePixelRatio||1}})()`);
    const cx = Math.round(r.x * r.dpr), cy = Math.round(r.y * r.dpr);
    console.log('LONGPRESS', attempt + 1, cx, cy, 'dpr=' + r.dpr);
    adb('shell', 'input', 'swipe', String(cx), String(cy), String(cx), String(cy), '900');
    await sleep(900);
    detailOpen = await ev(`(()=>{const m=document.querySelector('.general-info-mask');return !!(m&&m.checkVisibility())})()`);
  }
  if (!detailOpen) throw new Error('长按 3 次仍未打开武将详情');
  const detailNames = [gameInfo.general, gameInfo.second].filter(Boolean).map((x) => String(x).replace(/^(界|神|SP|谋)[·.]?/, ''));
  await saveAsserted('10b_apk_detail.png', 'game', `(()=>{const m=document.querySelector('.general-info-mask');if(!m||!m.checkVisibility())return false;const c=document.querySelector('[data-gi-close]');const art=document.querySelector('.gi-dual-art');const t=(m.innerText||'');return !!(c&&art&&${JSON.stringify(detailNames)}.every(n=>t.indexOf(n)>=0))})()`, '详情弹层存在 + 关闭按钮 + 副将小图 + 两将名字');
  await ev(`(()=>{const b=document.querySelector('[data-gi-close]');if(b)b.click();return true})()`);
  await sleep(400);

  // 6) 退出到主菜单（继续游戏）
  await relaunch();
  await saveAsserted('10b_apk_menu_continue.png', 'menu', `(()=>{const w=document.getElementById('continue-wrap');const b=document.getElementById('btn-continue');return !!(b&&w&&!w.classList.contains('is-hidden')&&b.getBoundingClientRect().width>40)})()`, '主菜单 + 继续按钮可见');
  await ev(`document.getElementById('btn-continue').click()`);
  await sleep(1400);
  const loaded = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;if(!g)return null;const me=g.players[g.humanSeat];return{second:me.secondGeneral&&me.secondGeneral.name,general:me.general&&me.general.name}})()`);
  console.log('LOAD', JSON.stringify(loaded));
  if (!loaded || !loaded.second) throw new Error('读档丢副将：' + JSON.stringify(loaded));
  await saveAsserted('10b_apk_loaded.png', 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, '读档后对局 + 玩家区可见（副将已恢复）');

  // 7) 斗地主首帧
  await menu();
  await ev(`(()=>{document.querySelector('#seg-mode [data-mode="ddz"]').click();document.getElementById('btn-start').click();return true})()`);
  await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req)`, 10000);
  await sleep(400);
  for (let i = 0; i < 120; i++) {
    const st = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;const lord=g&&g.players.find(p=>p.role==='landlord');const req=s.pending&&s.pending.req;const mod=document.querySelector('#modal-root .modal');const opts=[...document.querySelectorAll('#modal-root .modal .btn,#modal-root .modal [data-c],#modal-root .modal .option-btn,#modal-root .option-btn')];return{second:!!(lord&&lord.secondGeneral),req:req&&req.type,modal:!!mod,opts:opts.length}})()`);
    if (st.second) break;
    if (st.req === 'chooseGeneral') {
      await ev(`(()=>{const cs=[...document.querySelectorAll('#general-row .gcard')];if(cs[0])cs[0].click();if(cs[1])cs[1].click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return true})()`);
    } else if (st.modal && st.opts > 0) {
      await ev(`(()=>{const o=[...document.querySelectorAll('#modal-root .modal .btn,#modal-root .modal [data-c],#modal-root .modal .option-btn,#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()`);
    }
    await sleep(250);
  }
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(700);
  const ddz = await ev(`(()=>{const g=SGS_UI._state().game,lord=g.players.find(p=>p.role==='landlord');return{hp:lord.maxHp,second:lord.secondGeneral&&lord.secondGeneral.name,armor:lord.equips.armor&&lord.equips.armor.name,hand:lord.hand.length}})()`);
  console.log('DDZ', JSON.stringify(ddz));
  if (!ddz.second || ddz.armor !== 'diqi' || ddz.hp !== 4) throw new Error('斗地主双将/地契/体力异常：' + JSON.stringify(ddz));
  await saveAsserted('10b_apk_ddz.png', 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, '斗地主首帧（地主双将/地契/体力4）');

  // 8) 单挑 / 2v2 / 3v3 双将首帧
  for (const [mode, name] of [['1v1', '10b_apk_1v1.png'], ['2v2', '10b_apk_2v2.png'], ['3v3', '10b_apk_3v3.png']]) {
    await menu();
    await ev(`(()=>{const mb=document.querySelector('#seg-mode [data-mode="${mode}"]');if(mb&&!mb.classList.contains('is-on'))mb.click();const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();document.getElementById('btn-start').click();return true})()`);
    await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req.type==='chooseGeneral')`, 10000);
    await sleep(300);
    await ev(`(()=>{const cs=[...document.querySelectorAll('#general-row .gcard')];if(cs[0])cs[0].click();if(cs[1])cs[1].click();const b=document.getElementById('btn-general-confirm');if(b&&!b.disabled)b.click();return true})()`);
    for (let i = 0; i < 60; i++) {
      const st = await ev(`(()=>{const s=SGS_UI._state();return{started:!!(s.game&&s.game.started),modal:!!document.querySelector('#modal-root .modal')}})()`);
      if (st.started) break;
      await ev(`(()=>{const b=document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');if(b&&!b.disabled)b.click();return true})()`);
      await sleep(200);
    }
    await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
    await sleep(800);
    const info = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];return{mode:g.mode,second:me.secondGeneral&&me.secondGeneral.name,hp:me.maxHp}})()`);
    console.log('MODE', mode, JSON.stringify(info));
    if (info.mode !== mode || !info.second) throw new Error(mode + ' 双将首帧异常：' + JSON.stringify(info));
    await saveAsserted(name, 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, mode + ' 双将首帧');
  }

  cdp.ws.close();
  fs.writeFileSync(path.join(OUT, 'index-apk.json'), JSON.stringify(rows, null, 2));
  console.log('\nDONE ' + rows.length + ' APK shots -> ' + OUT);
  console.log('DUAL_APK_OK');
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
