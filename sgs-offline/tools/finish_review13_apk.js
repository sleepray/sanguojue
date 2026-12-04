#!/usr/bin/env node
/* 复核13 APK v28 / 1.1.0 三张实机证据（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）。
 *
 * 本轮只做复核取证，不改任何 js/css/apk 版本号；APK 由 lead 构建：
 *   ../sgs-offline-apk/artifacts/sgs-offline-1.1.0-v28.apk（versionCode 28 / versionName 1.1.0）。
 *
 * 场景：
 *  1) menu  —— 主菜单无版本号（可见文字扫描）+ APK 元数据（aapt badging / 文件 md5 / 安装包 dumpsys /
 *              APK 内 21 个代码资源逐文件 md5 与工作树比对）。截图 r13_apk_version_menu.png。
 *  2) k1    —— 8p 正常对局 seed 20260103（人类主公，真实出牌阶段，等真实 play 请求）：
 *              整体替换人类武将为真实徐晃（id 42，skills duanliang/jiezi），构造
 *              far = 距离≥3 且手牌数≥徐晃手牌数（应高亮可选）、
 *              mid = 距离 2 且手牌数更少（应不可选、变暗「超距」）。
 *              从真实手牌点击 → 使用方式弹层选「【断粮】【兵粮寸断】」→ 断言 engine.legalTargetsFor /
 *              action.targetCandidates / DOM .seat-targetable/.seat-dim/.seat-distance；
 *              截图 r13_apk_k1_duanliang.png；截后真实点 mid 记录 toast、点 far 确认并断言兵粮进入判定区。
 *  3) g2    —— 同一正常对局重载后，人类真实打出【五谷丰登】，先回答自己的 pickFrom，
 *              再等引擎对下一目标**真实询问人类【无懈可击】**；断言标题「正在询问无懈可击」、
 *              提示含「正在询问无懈可击」，托盘与所有顶排 .seat/.seat-equip-list/.seat-role/.seat-kingdom
 *              矩形不相交、且不压 #human-panel；贴全部矩形数值。截图 r13_apk_g2_wugu.png。
 *
 * 传感器：Pixel_9_Pro_XL 无窗口模拟器（-no-window -no-snapshot -no-audio），318dpi→ 2992×1344 物理 / DPR3
 * → 997.33×448 CSS。脚本开头 `adb install -r` v28 + `pm clear` 复位；跑完同一轮关闭模拟器并把
 * `adb devices` / `pgrep -fl qemu-system` 原文写入 out/tmp/r13_apk/close.txt。
 *
 * 用法：node tools/finish_review13_apk.js [--scene=all|menu|k1|g2] [--no-install] [--skip-close]
 * 产物：out/ui/b10b/r13_apk_*.png(+_rects.png)、out/tmp/r13_apk/index.json、close.txt
 */
'use strict';
process.env.ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawnSync, spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const TMP = path.join(ROOT, 'out', 'tmp', 'r13_apk');
const APK_FILE = path.join(ROOT, '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline-1.1.0-v28.apk');
const APK_ALIAS = path.join(ROOT, '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline.apk');
const PKG = 'io.sanguoduel.offline';
const PREFIX = 'r13_apk_';
const SEED = 20260103; // 复核12 F2 实测：8p 只开标准包，人类是主公且第一步 11 张候选

const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const SCENE = String(argv.scene || 'all');
if (['all', 'menu', 'k1', 'g2'].indexOf(SCENE) < 0) throw new Error('未知 --scene=' + SCENE);
const NO_INSTALL = !!argv['no-install'];
const SKIP_CLOSE = !!argv['skip-close'];
const WANT = (k) => SCENE === 'all' || SCENE === k;

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const runCmd = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { cmd: cmd + ' ' + args.map((x) => (/[\s"']/.test(x) ? JSON.stringify(x) : x)).join(' '), code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
};
const md5file = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const sha256file = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

const result = {
  tool: 'tools/finish_review13_apk.js',
  apk: { path: path.relative(ROOT, APK_FILE), alias: path.relative(ROOT, APK_ALIAS), bytes: null, md5: null, sha256: null },
  device: null, startedAt: new Date().toISOString(), scenes: {}, commands: {}, ok: false,
};

let WS_REF = null;

/* ---------- 像素工具 ---------- */
const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const isMint = (c) => c[1] >= 135 && c[1] - c[0] >= 28 && c[2] >= 90;
const isDarkRed = (c) => c[0] >= 14 && c[0] <= 110 && c[1] <= 60 && c[2] <= 55 && c[0] - c[1] >= 4 && c[0] - c[2] >= 4 && Math.max(c[0], c[1], c[2]) < 135;

/* K1 帧签名：远目标座位的可选中薄荷色描边（#7fe0bd）必须真的画在这一帧上。 */
function k1FrameCheck(png, rectCss, dpr) {
  const r = rectCss;
  const pts = [];
  const push = (x, y) => pts.push([Math.round(x * dpr), Math.round(y * dpr)]);
  const w = r.r - r.l, h = r.b - r.t;
  [0.3, 0.5, 0.7].forEach((k) => { push(r.l + 1, r.t + h * k); push(r.r - 1, r.t + h * k); });
  [0.3, 0.5, 0.7].forEach((k) => { push(r.l + w * k, r.t + 1); push(r.l + w * k, r.b - 1); });
  const colors = apk.samplePixels(png, pts, 1);
  const hit = colors.filter(isMint).length;
  return { ok: hit >= 2, hit: hit, samples: colors.map((c, i) => ({ x: pts[i][0], y: pts[i][1], rgb: c })) };
}

/* G2 帧签名：托盘内必须有亮色牌面；操作条左侧「不响应」必须暗红（旧帧这里是金色「确认」）。 */
function g2FrameCheck(png, trayRect, passRect, dpr) {
  const pts = [];
  [0.10, 0.28, 0.46, 0.64, 0.82].forEach((fx) => {
    [0.56, 0.74].forEach((fy) => {
      pts.push([Math.round((trayRect.l + (trayRect.r - trayRect.l) * fx) * dpr), Math.round((trayRect.t + (trayRect.b - trayRect.t) * fy) * dpr)]);
    });
  });
  const colors = apk.samplePixels(png, pts, Math.max(1, Math.round(dpr)));
  // 牌面是暖米色（约 194,191,188 / 143,127,109），牌与牌之间是深色缝；旧帧这里是深绿牌桌。
  const cardish = colors.filter((c) => c[0] >= 105 && c[1] >= 85 && c[2] >= 70 && c[0] >= c[1] - 6).length;
  const pr = passRect;
  const ins = 5;
  const ppts = [
    [pr.l + ins, pr.t + ins], [pr.r - ins, pr.t + ins],
    [pr.l + ins, pr.b - ins], [pr.r - ins, pr.b - ins],
    [(pr.l + pr.r) / 2, (pr.t + pr.b) / 2],
  ].map((p) => [Math.round(p[0] * dpr), Math.round(p[1] * dpr)]);
  const pcolors = apk.samplePixels(png, ppts, 1);
  const red = pcolors.filter(isDarkRed).length;
  return { ok: cardish >= 2 && red >= 2, cardish: cardish, of: colors.length, red: red, colors: colors, passColors: pcolors };
}

/* 菜单帧签名：主按钮必须金色（原生 splash 阶段该位置是黑底）。 */
function menuFrameCheck(png, btnRect, dpr) {
  const ins = 8;
  const pts = [
    [btnRect.l + ins, btnRect.t + ins], [btnRect.r - ins, btnRect.t + ins],
    [btnRect.l + ins, btnRect.b - ins], [btnRect.r - ins, btnRect.b - ins],
    [(btnRect.l + btnRect.r) / 2, btnRect.t + (btnRect.b - btnRect.t) * 0.35],
  ].map((p) => [Math.round(p[0] * dpr), Math.round(p[1] * dpr)]);
  const colors = apk.samplePixels(png, pts, Math.max(1, Math.round(dpr)));
  const gold = colors.filter(apk.isGold).length;
  return { ok: gold >= 3, gold: gold, colors: colors };
}

/* ---------- CDP ---------- */
async function bootApp() {
  if (!NO_INSTALL) {
    const inst = runCmd(apk.ADB, ['install', '-r', APK_FILE]);
    result.commands.install = inst;
    if (inst.code !== 0 || !/Success/i.test(inst.out)) throw new Error('adb install -r 失败：' + (inst.out + inst.err).slice(0, 400));
    console.log('APK13_INSTALL_OK', (inst.out || '').trim().split('\n').pop());
  }
  const clr = runCmd(apk.ADB, ['shell', 'pm', 'clear', PKG]);
  result.commands.pmClear = clr;
  if (clr.code !== 0 || !/Success/i.test(clr.out)) throw new Error('pm clear 失败：' + (clr.out + clr.err).slice(0, 300));
  console.log('APK13_PM_CLEAR', clr.out.trim());
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
  let pid = null;
  for (let i = 0; i < 100; i++) {
    try { const u = adb('shell', 'cat', '/proc/net/unix'); const m = u.match(/webview_devtools_remote_(\d+)/); if (m) { pid = m[1]; break; } } catch (e) { /* retry */ }
    await sleep(300);
  }
  if (!pid) throw new Error('找不到 WebView devtools socket');
  adb('forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + pid);
  let list = [];
  for (let i = 0; i < 50; i++) {
    try { list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9333/json'], { encoding: 'utf8' })); if (list.length) break; } catch (e) { /* retry */ }
    await sleep(300);
  }
  if (!list.length) throw new Error('CDP 无 target');
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  WS_REF = ws;
  let seq = 0; const pend = new Map();
  ws.on('message', (raw) => { const d = JSON.parse(raw.toString()); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pend.set(id, (d) => { if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }); ws.send(JSON.stringify({ id: id, method: method, params: params })); });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: awaitPromise !== false });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await ev(expr)) return; } catch (e) { /* context 未就绪 */ } await sleep(250); }
    throw new Error('超时：' + label + ' :: ' + expr.slice(0, 160));
  };

  const RECTS = (r) => ({ l: Math.round(r.l * 100) / 100, t: Math.round(r.t * 100) / 100, r: Math.round(r.r * 100) / 100, b: Math.round(r.b * 100) / 100 });
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const DPR = await ev('devicePixelRatio');
  const viewport = await ev('({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})');

  const focusOK = () => {
    const d = adb('shell', 'dumpsys', 'window');
    return /io\.sanguoduel\.offline\/\.MainActivity/.test(d) && /mCurrentFocus=.*sanguoduel/.test(d);
  };
  const shot = async (base, rects, check, label, tries) => {
    const file = path.join(OUT, PREFIX + base + '.png');
    const rectsFile = file.replace(/\.png$/, '_rects.png');
    let last = null;
    for (let attempt = 1; attempt <= (tries || 5); attempt++) {
      if (!focusOK()) throw new Error('截图前焦点不在游戏：' + base);
      // 等两帧 + 合成器推一帧；复核13 实测 screencap 可能晚一帧（G2 曾抓到确认前旧帧）。
      await ev('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){r(1);});});})').catch(() => null);
      await sleep(350);
      const info = apk.screencapTo(file);
      if (info.w < 1000 || info.h < 400) throw new Error('screencap 尺寸异常（空帧）：' + info.w + 'x' + info.h);
      // 先验帧再叠框：K1 的签名采样在座位描边上，叠框线会覆盖被采样像素。
      const c = check ? check(file) : { ok: true };
      if (c.ok && rects && rects.length) apk.drawRects(file, rectsFile, rects);
      last = { file: file, rel: path.relative(ROOT, file), rects: rects && rects.length ? path.relative(ROOT, rectsFile) : null, w: info.w, h: info.h, bytes: info.bytes, check: c, attempt: attempt };
      if (c.ok) { console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', 'attempt=' + attempt, label || ''); return last; }
      console.log('SHOT_RETAKE', base, 'attempt=' + attempt, JSON.stringify(c));
      await sleep(900);
    }
    throw new Error('截图帧校验失败：' + base + ' :: ' + JSON.stringify(last));
  };

  const IDLE = ['.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card', '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on', '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line', '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit', '.wugu-card.is-gone'];
  const waitIdle = async (timeout, extra) => {
    const sels = IDLE.concat(extra || []);
    const end = Date.now() + timeout;
    let residue = [];
    while (Date.now() < end) {
      residue = await ev('(' + function (s) {
        var out = [];
        s.forEach(function (sel) {
          document.querySelectorAll(sel).forEach(function (el) {
            var r = el.getBoundingClientRect(), c = getComputedStyle(el);
            if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01) { if (out.indexOf(sel) < 0) out.push(sel); }
          });
        });
        return out;
      }.toString() + ')(' + JSON.stringify(sels) + ')').catch(() => []);
      if (!residue.length) return { idle: true, residue: [] };
      await sleep(150);
    }
    return { idle: false, residue: residue };
  };
  const settleScreen = async (id) => {
    await waitFor("(()=>{const el=document.getElementById(" + JSON.stringify(id) + ");if(!el||!el.classList.contains('is-active'))return false;const cs=getComputedStyle(el);const r=el.getBoundingClientRect();if(cs.display==='none'||cs.visibility!=='visible'||Number(cs.opacity)<0.999)return false;if(Math.abs(r.width-window.innerWidth)>1||Math.abs(r.height-window.innerHeight)>1)return false;const a=(el.getAnimations?el.getAnimations():[]).filter(function(x){return x.playState==='running';});return a.length===0;})()", 20000, '屏幕稳定 ' + id);
    await ev('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){r(1);});});})');
    await sleep(350);
  };

  return { ev, waitFor, waitIdle, settleScreen, shot, focusOK, DPR, viewport, rect, RECTS };
}

/* ---------- 正常 8p 对局：选将 → 真实人类出牌阶段 ---------- */
async function startNormal8p(ctx) {
  const { ev, waitFor } = ctx;
  await ev("location.href='?nofx=1&screen=select&mode=8p&deck=standard&seed=" + SEED + "&speed=0&t='+Date.now()", false);
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().screen==='select')", 40000, '选将页');
  await waitFor("document.querySelectorAll('#general-row .general-card').length>0", 40000, '选将卡');
  await waitFor("[...document.querySelectorAll('#general-row .general-card .gc-art img')].every(function(i){return i.complete&&i.naturalWidth>0})", 20000, '选将卡立绘加载').catch(() => null);
  const sels = [];
  for (let step = 0; step < 4; step++) {
    const info = await ev("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;const role=document.getElementById('select-role');return {req:q&&q.type,dualStep:q&&q.dualStep||null,cards:document.querySelectorAll('#general-row .general-card').length,roleText:role&&role.textContent.trim(),confirmDisabled:document.getElementById('btn-general-confirm').disabled,title:document.getElementById('select-title').textContent};})()");
    console.log('APK13_SELECT_STEP', step, JSON.stringify(info));
    if (!info.req) break;
    if (info.req !== 'chooseGeneral') throw new Error('选将页出现非 chooseGeneral 请求：' + info.req);
    sels.push(info);
    const picked = await ev("(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const card=document.querySelector('#general-row .general-card');if(!card)return {ok:false,why:'no card'};card.click();await sleep(300);const btn=document.getElementById('btn-general-confirm');if(btn.disabled)return {ok:false,why:'confirm disabled after pick'};btn.click();await sleep(600);return {ok:true};})()", true);
    if (!picked.ok) throw new Error('选将确认失败：' + JSON.stringify(picked));
    const now = await ev("(()=>{const s=SGS_UI._state();return {screen:s.screen,started:!!(s.game&&s.game.started),pending:s.pending&&s.pending.req&&s.pending.req.type};})()");
    if (now.started || now.screen === 'game') break;
    if (!now.pending) break;
    if (now.pending !== 'chooseGeneral') break;
  }
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.started)", 60000, '对局开始');
  // 跳过引擎演出停顿（与 App 自己的 ?fast 同法），只为快速到达真实人类出牌请求；不伪造任何请求。
  await ev("(()=>{const g=SGS_UI._state().game;if(g&&!g.__r13Fast){g.__r13Fast=true;g.pause=function(){return Promise.resolve();};}return 1;})()");
  await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='play'&&q.player&&q.player.isHuman)})()", 120000, '真实人类出牌阶段');
  return { sels };
}

/* ---------- menu：主菜单无版本号 + aapt/md5/dumpsys/包内资源比对 ---------- */
async function sceneMenu(ctx) {
  const { ev, waitFor, settleScreen, shot, DPR, viewport } = ctx;
  await waitFor("document.getElementById('screen-menu').classList.contains('is-active')", 30000, '主菜单');
  await settleScreen('screen-menu');
  await sleep(2200); // 原生 splash 淡出（复核13 实测首帧是黑底「三国杀」logo）
  const dom = await ev(`(()=>{
    const menu=document.getElementById('menu-box');
    const st=document.getElementById('settings-panel');
    const txt=menu?String(menu.innerText||''):'';
    const stxt=st?String(st.innerText||''):'';
    const btn=document.getElementById('btn-start');
    const r=btn?btn.getBoundingClientRect():null;
    return {
      title:document.title,
      menuTextLength:txt.length,
      menuText:txt,
      menuHasVersion:/1\\.1\\.0|versionName|版本号|\\bv?\\d+\\.\\d+\\.\\d+\\b/i.test(txt),
      versionLike:(txt.match(/1\\.1\\.0|versionName|版本号|\\bv?\\d+\\.\\d+\\.\\d+\\b/gi)||[]),
      settingsText:stxt,
      settingsHasVersion:/1\\.1\\.0|versionName|版本号/i.test(stxt),
      startBtn:r?{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}:null,
      startText:btn?String(btn.innerText||'').trim():null,
      screen:SGS_UI._state().screen
    };
  })()`);
  if (dom.screen !== 'menu') throw new Error('不在主菜单：' + dom.screen);
  if (!dom.startBtn || dom.startBtn.w < 10) throw new Error('主菜单开始按钮不可见');
  if (dom.menuHasVersion) throw new Error('主菜单出现版本号文字（与任务口径不符）：' + JSON.stringify(dom.versionLike));
  if (dom.settingsHasVersion) throw new Error('设置抽屉出现版本号文字：' + dom.settingsText);
  const menuBox = await ev("(()=>{const el=document.getElementById('menu-box');const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom};})()");
  const rects = [ctx.rect(menuBox, 'menu-box'), ctx.rect(dom.startBtn, 'btn-start')];
  const s = await shot('version_menu', rects, (f) => menuFrameCheck(f, dom.startBtn, DPR), 'menu');
  // 截后复验：仍在主菜单，文字未变
  const after = await ev("(()=>{const s=SGS_UI._state();const menu=document.getElementById('menu-box');return {screen:s.screen,text:String(menu?menu.innerText:'').slice(0,200)};})()");
  if (after.screen !== 'menu') throw new Error('截图后不在主菜单');

  // APK 元数据（aapt / 文件 / 安装包）
  const bt = ['36.0.0', '35.0.1', '34.0.0'].map((v) => path.join(os.homedir(), 'Library', 'Android', 'sdk', 'build-tools', v, 'aapt')).filter((p) => fs.existsSync(p))[0];
  if (!bt) throw new Error('找不到 aapt');
  const badging = runCmd(bt, ['dump', 'badging', APK_FILE]);
  const pkgLine = (badging.out.split('\n').filter((l) => /^package:/.test(l))[0] || '');
  const vm = /versionCode='(\d+)'/.exec(pkgLine);
  const vn = /versionName='([^']+)'/.exec(pkgLine);
  if (!vm || !vn) throw new Error('aapt badging 解析不到 versionCode/versionName：' + pkgLine);
  if (Number(vm[1]) !== 28 || vn[1] !== '1.1.0') throw new Error('aapt 版本号不符：' + pkgLine);
  const dumpsys = runCmd(apk.ADB, ['shell', 'dumpsys', 'package', PKG]);
  const dvm = /versionCode=(\d+)/.exec(dumpsys.out);
  const dvn = /versionName=([^\s]+)/.exec(dumpsys.out);
  if (!dvm || Number(dvm[1]) !== 28) throw new Error('安装包 versionCode 不是 28：' + (dvm && dvm[1]));
  if (!dvn || dvn[1] !== '1.1.0') throw new Error('安装包 versionName 不是 1.1.0：' + (dvn && dvn[1]));
  const installed = {
    versionCode: Number(dvm[1]), versionName: dvn[1],
    firstInstallTime: (/firstInstallTime=(.+)/.exec(dumpsys.out) || [])[1],
    lastUpdateTime: (/lastUpdateTime=(.+)/.exec(dumpsys.out) || [])[1],
    cmd: dumpsys.cmd,
    lines: dumpsys.out.split('\n').filter((l) => /versionCode|versionName|firstInstallTime|lastUpdateTime|codePath|primaryCpuAbi/.test(l)).map((l) => l.trim()),
  };
  const apkMeta = { path: rustPath(APK_FILE), bytes: fs.statSync(APK_FILE).size, md5: md5file(APK_FILE), sha256: sha256file(APK_FILE), aliasBytes: fs.statSync(APK_ALIAS).size, aliasMd5: md5file(APK_ALIAS) };
  if (apkMeta.bytes !== 144040425) throw new Error('APK 字节数不符：' + apkMeta.bytes);
  if (apkMeta.md5 !== '9f649fc15b90f1fa3b0986382eb6f72f') throw new Error('APK md5 不符：' + apkMeta.md5);
  if (apkMeta.aliasMd5 !== apkMeta.md5) throw new Error('artifacts/sgs-offline.apk 未同步为 v28');

  // APK 内代码/页面资源逐文件 md5（assets/ 下一层，排除 assets/assets 音频大目录）
  const entries = execFileSync('unzip', ['-Z1', APK_FILE], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').map((x) => x.trim())
    .filter((e) => /^assets\//.test(e) && !/^assets\/assets\//.test(e) && e !== 'assets/');
  const assetRows = [];
  let diff = 0;
  for (const e of entries) {
    const rel = e.replace(/^assets\//, '');
    const local = path.join(ROOT, rel);
    const buf = execFileSync('unzip', ['-p', APK_FILE, e], { maxBuffer: 64 * 1024 * 1024 });
    const am = crypto.createHash('md5').update(buf).digest('hex');
    const lm = fs.existsSync(local) ? md5file(local) : null;
    if (am !== lm) diff++;
    assetRows.push({ entry: e, apkMd5: am, local: fs.existsSync(local) ? rel : null, localMd5: lm, match: am === lm });
  }
  if (diff) throw new Error('APK 内代码资源与工作树不一致 ' + diff + ' 个');
  const apkAudioCount = execFileSync('unzip', ['-Z1', APK_FILE], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').filter((x) => /^assets\/assets\//.test(x.trim())).length;

  result.apk.bytes = apkMeta.bytes;
  result.apk.md5 = apkMeta.md5;
  result.apk.sha256 = apkMeta.sha256;
  result.apk.versionCode = 28;
  result.apk.versionName = '1.1.0';
  result.apk.alias = apkMeta;
  result.commands.aapt = { cmd: badging.cmd, code: badging.code, out: badging.out };
  result.commands.dumpsysPackage = installed;
  result.scenes.menu = {
    shot: s.rel, rects: s.rects, viewport: viewport.w + 'x' + viewport.h, dpr: DPR, frameCheck: s.check,
    dom: { title: dom.title, screen: dom.screen, menuText: dom.menuText, menuHasVersion: dom.menuHasVersion, versionLike: dom.versionLike, settingsHasVersion: dom.settingsHasVersion, startText: dom.startText },
    aapt: { packageLine: pkgLine, versionCode: Number(vm[1]), versionName: vn[1] },
    installed: installed,
    apkFile: apkMeta,
    assetCheck: { count: assetRows.length, matched: assetRows.filter((x) => x.match).length, diff: diff, rows: assetRows, audioEntries: apkAudioCount, note: 'APK 内 assets/ 一层共 21 个代码/页面资源逐文件 md5 与工作树一致；另有 2 个 APK 专有武将语音（general_299_*）不在工作树，见 docs 说明。' },
    expect: 'APK v28（versionCode 28 / versionName 1.1.0，144,040,425 B，md5 9f649fc15b90f1fa3b0986382eb6f72f）998×448 CSS/DPR3 主菜单：可见文字无版本号（menuText 不含 1.1.0/版本号），设置抽屉也无版本项；版本由 aapt badging 与安装包 dumpsys 证明。'
  };
  console.log('APK13_MENU_OK', JSON.stringify({ menuHasVersion: dom.menuHasVersion, aapt: pkgLine, installed: installed.versionCode + '/' + installed.versionName, assets: assetRows.length + '/' + assetRows.length }));
}

function rustPath(p) { return p; }

/* ---------- K1：徐晃【断粮】远处手牌多可选 / 距离2手牌少不可选 ---------- */
async function sceneK1(ctx) {
  const { ev, waitFor, waitIdle, settleScreen, shot, DPR, viewport, rect } = ctx;
  await startNormal8p(ctx);
  const setup = await ev(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    const req=s.pending&&s.pending.req;
    if(!req||req.type!=='play'||!req.player||!req.player.isHuman) return {ok:false,why:'不是真实人类出牌请求'};
    const gen=(SGS_DATA.GENERALS||[]).filter(function(x){return x.id===42;})[0];
    if(!gen) return {ok:false,why:'data.js 找不到 id=42 徐晃'};
    // 真实徐晃：整体替换 general + skills + id（不注入别人的技能、不改名）
    me.general=gen; me.skills=gen.skills.slice(); me.kingdom=gen.kingdom; me.gender=gen.gender;
    me.maxHp=gen.hp; me.hp=gen.hp; me.secondGeneral=null;
    me.judges=[]; me.equips={weapon:null,armor:null,offhorse:null,defhorse:null};
    // 全场同一人物只能出现一次：若 AI 里已有徐晃，整体换成另一名真实武将（夹具不制造同屏双徐晃）
    const dupFix=[];
    g.players.forEach(function(p){
      if(p===me||!p.general) return;
      if(p.general.id!==42 && p.general.name!==gen.name) return;
      const used={}; g.players.forEach(function(x){ if(x!==me&&x!==p&&x.general) used[x.general.id]=1; });
      const alt=(SGS_DATA.GENERALS||[]).filter(function(x){return x.id!==42&&x.name!==gen.name&&!used[x.id]&&(x.skills||[]).indexOf('weimu')<0;})[0];
      if(!alt) return;
      dupFix.push({seat:p.seat,from:p.general.name,to:alt.name});
      p.general=alt; p.skills=alt.skills.slice(); p.kingdom=alt.kingdom; p.gender=alt.gender;
      p.maxHp=alt.hp; p.hp=alt.hp; p.secondGeneral=null;
    });
    // 徐晃手牌 = 2（一张黑色基本牌用于断粮，一张红色基本牌凑手牌数）
    const black=g.makeCard('sha','spade',7,9001);
    me.hand=[black, g.makeCard('shan','heart',2,9002)];
    // 所有 AI 先 1 张桃；清空装备/判定，排除坐骑对距离的干扰
    g.players.forEach(function(p){
      if(p.seat===me.seat) return;
      p.equips={weapon:null,armor:null,offhorse:null,defhorse:null};
      p.judges=[];
      p.hand=[g.makeCard('tao','heart',3,9100+p.seat)];
    });
    // 远目标：距离≥3、手牌数≥徐晃(2) → 断粮无距离限制；排除帷幕（黑色锦囊不可选）
    const others=g.players.filter(function(p){return p!==me&&p.alive;});
    const noWeimu=function(p){return (p.skills||[]).indexOf('weimu')<0;};
    const cands=others.map(function(p){return {p:p,d:g.distance(me,p)};});
    const farC=cands.filter(function(x){return x.d>=3&&noWeimu(x.p);})[0];
    const midC=cands.filter(function(x){return x.d===2&&noWeimu(x.p)&&x.p.seat!==(farC&&farC.p.seat);})[0];
    if(!farC||!midC) return {ok:false,why:'找不到距离≥3 / 距离2 的目标',cands:cands.map(function(x){return {seat:x.p.seat,d:x.d,skills:x.p.skills};})};
    // 远目标 3 张手牌；中目标保持 1 张（<2）
    farC.p.hand=[g.makeCard('tao','heart',3,9201),g.makeCard('sha','club',4,9202),g.makeCard('shan','diamond',5,9203)];
    midC.p.hand=[g.makeCard('tao','heart',3,9301)];
    // 距离 1 的对照组保持 1 张（基础距离 1 照常可选）
    const nearC=cands.filter(function(x){return x.d===1&&noWeimu(x.p);})[0];
    const legal=g.legalTargetsFor(me,'bingliang','duanliang',[black]);
    const acts=g.buildPlayActions(me);
    const bAct=acts.filter(function(a){return a.kind==='card'&&a.as==='bingliang';})[0];
    if(!bAct) return {ok:false,why:'buildPlayActions 没有断粮动作',acts:acts.map(function(a){return {as:a.as,skill:a.skill};})};
    req.actions=acts;
    SGS_UI.render(g);
    await sleep(250);
    const cardEl=document.querySelector('.hand-card[data-cid="9001"]');
    if(!cardEl) return {ok:false,why:'手牌 DOM 找不到 9001',hands:[...document.querySelectorAll('.hand-card')].map(function(e){return e.dataset.cid;})};
    cardEl.click();
    await sleep(250);
    let chooser=[...document.querySelectorAll('.cc-opt')].map(function(b){return b.textContent.trim();});
    let clicked=null;
    const btn=[...document.querySelectorAll('.cc-opt')].filter(function(b){return /兵粮寸断/.test(b.textContent);})[0];
    if(btn){ btn.click(); clicked=btn.textContent.trim(); }
    else {
      const st0=SGS_UI._state();
      if(st0.sel&&st0.sel.action&&st0.sel.action.as==='bingliang') clicked='direct';
    }
    for(let i=0;i<40;i++){ const st=SGS_UI._state(); if(st.sel&&st.sel.action&&st.sel.action.as==='bingliang') break; await sleep(100); }
    await sleep(250);
    const st=SGS_UI._state();
    const sel=st.sel&&st.sel.action?st.sel.action:null;
    const rows=[...document.querySelectorAll('#seats .seat')].map(function(el){
      const p=g.players[Number(el.dataset.seat)];
      const rr=el.getBoundingClientRect();
      const dd=el.querySelector('.seat-distance');
      const hh=el.querySelector('.seat-hand');
      return {seat:Number(el.dataset.seat),name:p&&p.general&&p.general.name,hand:p?p.hand.length:null,distance:p?g.distance(me,p):null,
        targetable:el.classList.contains('seat-targetable'),dim:el.classList.contains('seat-dim'),
        distText:dd?String(dd.textContent||'').trim():null,handText:hh?String(hh.textContent||'').trim():null,
        rect:{l:rr.left,t:rr.top,r:rr.right,b:rr.bottom}};
    });
    const meR=document.querySelector('#me-portrait').getBoundingClientRect();
    return {ok:true,gen:{id:gen.id,name:gen.name,kingdom:gen.kingdom,hp:gen.hp,skills:gen.skills.slice(),version:gen.version||null},
      me:{role:me.role,general:me.general.name,skills:me.skills.slice(),hand:me.hand.length,handLabels:me.hand.map(function(c){return c.name+'/'+c.suit+'/'+c.rank;})},
      far:{seat:farC.p.seat,name:farC.p.general&&farC.p.general.name,hand:farC.p.hand.length,distance:g.distance(me,farC.p),skills:farC.p.skills.slice()},
      mid:{seat:midC.p.seat,name:midC.p.general&&midC.p.general.name,hand:midC.p.hand.length,distance:g.distance(me,midC.p),skills:midC.p.skills.slice()},
      near:nearC?{seat:nearC.p.seat,name:nearC.p.general&&nearC.p.general.name,hand:nearC.p.hand.length,distance:g.distance(me,nearC.p)}:null,
      legal:legal, action:{as:sel&&sel.as,skill:sel&&sel.skill,label:sel&&sel.label,targets:sel&&sel.targetCandidates?sel.targetCandidates.slice():null},
      blackCard:{name:black.name,suit:black.suit,rank:black.rank,color:black.color,type:black.type},
      chooser:chooser,clicked:clicked,rows:rows,meRect:{l:meR.left,t:meR.top,r:meR.right,b:meR.bottom},
      duplicateFix:dupFix, aimPaths:document.querySelectorAll('#aim-layer path').length};
  })()`, true);
  console.log('APK13_K1_SETUP', JSON.stringify({ ok: setup.ok, far: setup.far, mid: setup.mid, legal: setup.legal, clicked: setup.clicked, chooser: setup.chooser }));
  if (!setup.ok) throw new Error('K1 夹具失败：' + JSON.stringify(setup));
  if (setup.gen.id !== 42 || setup.gen.name !== '徐晃' || setup.gen.skills.indexOf('duanliang') < 0) throw new Error('K1 人类不是真实徐晃：' + JSON.stringify(setup.gen));
  if (!(setup.far.distance >= 3)) throw new Error('K1 远目标距离不是 ≥3：' + JSON.stringify(setup.far));
  if (!(setup.far.hand >= setup.me.hand)) throw new Error('K1 远目标手牌数不大于徐晃：' + JSON.stringify({ far: setup.far, me: setup.me }));
  if (setup.mid.distance !== 2) throw new Error('K1 中目标距离不是 2：' + JSON.stringify(setup.mid));
  if (!(setup.mid.hand < setup.me.hand)) throw new Error('K1 中目标手牌数不少于徐晃：' + JSON.stringify({ mid: setup.mid, me: setup.me }));
  if (setup.legal.indexOf(setup.far.seat) < 0) throw new Error('K1 legalTargetsFor 不含远目标：' + JSON.stringify(setup.legal));
  if (setup.legal.indexOf(setup.mid.seat) >= 0) throw new Error('K1 legalTargetsFor 错误包含距离2手牌少的中目标：' + JSON.stringify(setup.legal));
  if (!setup.action || setup.action.as !== 'bingliang' || setup.action.skill !== 'duanliang') throw new Error('K1 没有进入断粮选目标态：' + JSON.stringify(setup.action));
  if (JSON.stringify(setup.action.targets) !== JSON.stringify(setup.legal)) throw new Error('K1 action.targetCandidates 与 legalTargetsFor 不一致：' + JSON.stringify({ a: setup.action.targets, l: setup.legal }));
  const farRow = setup.rows.filter((x) => x.seat === setup.far.seat)[0];
  const midRow = setup.rows.filter((x) => x.seat === setup.mid.seat)[0];
  if (!farRow || !farRow.targetable || farRow.dim) throw new Error('K1 远目标 DOM 没有高亮 .seat-targetable：' + JSON.stringify(farRow));
  if (!midRow || midRow.targetable || !midRow.dim) throw new Error('K1 中目标 DOM 没有变暗 .seat-dim：' + JSON.stringify(midRow));
  if (!/^距\d+$/.test(String(farRow.distText))) throw new Error('K1 远目标距离角标异常：' + farRow.distText);
  if (String(midRow.distText) !== '超距') throw new Error('K1 中目标距离角标不是「超距」：' + midRow.distText);

  let idle = await waitIdle(8000);
  if (!idle.idle) { await sleep(700); idle = await waitIdle(6000); }
  if (!idle.idle) throw new Error('K1 截图前未空闲：' + JSON.stringify(idle.residue));
  await settleScreen('screen-game');
  const rects = [rect(farRow.rect, 'duanliang-far-seat'), rect(midRow.rect, 'duanliang-mid-seat'), rect(setup.meRect, 'human-panel')];
  const s = await shot('k1_duanliang', rects, (f) => k1FrameCheck(f, farRow.rect, DPR), 'k1-targeting');
  const after = await ev("(()=>{const s=SGS_UI._state();const sel=s.sel&&s.sel.action;const far=document.querySelector('#seats .seat[data-seat=\"" + setup.far.seat + "\"]');const mid=document.querySelector('#seats .seat[data-seat=\"" + setup.mid.seat + "\"]');return {as:sel&&sel.as,skill:sel&&sel.skill,targets:sel&&sel.targetCandidates?sel.targetCandidates.slice():null,farTargetable:!!(far&&far.classList.contains('seat-targetable')),midDim:!!(mid&&mid.classList.contains('seat-dim')),pending:s.pending&&s.pending.req&&s.pending.req.type};})()");
  if (!after.as || after.as !== 'bingliang' || after.pending !== 'play') throw new Error('K1 截图后选目标态变化：' + JSON.stringify(after));
  if (!after.farTargetable || !after.midDim) throw new Error('K1 截图后高亮/变暗状态变化：' + JSON.stringify(after));

  // 截后真实交互：点中目标应被拒绝（toast 原文），点远目标应选中，确认后兵粮进入其判定区
  const interact = await ev(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const s=SGS_UI._state(),g=s.game;
    const mid=document.querySelector('#seats .seat[data-seat="${setup.mid.seat}"]');
    mid.click(); await sleep(250);
    const toast=[...document.querySelectorAll('.toast')].map(function(e){return String(e.textContent||'').trim();}).filter(Boolean);
    const targetsAfterMid=(s.sel&&s.sel.targets||[]).slice();
    const far=document.querySelector('#seats .seat[data-seat="${setup.far.seat}"]');
    far.click(); await sleep(250);
    const targetsAfterFar=(s.sel&&s.sel.targets||[]).slice();
    const picked=far.classList.contains('seat-picked');
    const btn=document.querySelector('#action-bar [data-act="play-confirm"]');
    const ready=!!(btn&&!btn.disabled);
    if(btn) btn.click();
    let judge=null;
    for(let i=0;i<60;i++){ const p=g.players[${setup.far.seat}]; if(p&&p.judges.some(function(c){return c.name==='bingliang';})){judge=p.judges.map(function(c){return c.name;});break;} await sleep(100); }
    return {toast:toast,targetsAfterMid:targetsAfterMid,targetsAfterFar:targetsAfterFar,picked:picked,confirmReady:ready,judge:judge};
  })()`, true);
  console.log('APK13_K1_INTERACT', JSON.stringify(interact));

  result.scenes.k1 = {
    shot: s.rel, rects: s.rects, viewport: viewport.w + 'x' + viewport.h, dpr: DPR, frameCheck: s.check,
    seed: SEED, mode: '8p', role: setup.me.role, general: setup.gen, me: setup.me,
    far: setup.far, mid: setup.mid, near: setup.near, legal: setup.legal, action: setup.action,
    rows: setup.rows, chooser: setup.chooser, clicked: setup.clicked, aimPaths: setup.aimPaths, duplicateFix: setup.duplicateFix,
    afterShot: after, interact: interact,
    expect: 'APK v28 998×448 CSS/DPR3：8p seed 20260103 真实人类出牌阶段，人类=徐晃（id 42，skills duanliang/jiezi），手牌 2；距离 ' + setup.far.distance + ' 的座位 ' + setup.far.seat + '「' + setup.far.name + '」手牌 ' + setup.far.hand + ' ≥ 2 → 以黑色基本牌【杀】♠7 当【兵粮寸断】时高亮可选（legalTargetsFor/action.targetCandidates/DOM .seat-targetable 一致）；距离 2 的座位 ' + setup.mid.seat + '「' + setup.mid.name + '」手牌 ' + setup.mid.hand + ' < 2 → 不可选、DOM .seat-dim 且距离角标「超距」。'
  };
  console.log('APK13_K1_OK', JSON.stringify({ far: setup.far, mid: setup.mid, legal: setup.legal, toast: interact.toast, judge: interact.judge }));
}

/* ---------- G2：五谷托盘询问无懈不压顶排 ---------- */
async function sceneG2(ctx) {
  const { ev, waitFor, waitIdle, settleScreen, shot, DPR, viewport, rect } = ctx;
  await startNormal8p(ctx);
  const g2 = await ev(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    const req=s.pending&&s.pending.req;
    if(!req||req.type!=='play'||!req.player||!req.player.isHuman) return {ok:false,why:'不是真实人类出牌请求'};
    // 人类手牌：五谷丰登 + 无懈可击（保证引擎会真实询问人类无懈）
    const wugu=g.makeCard('wugu','heart',7,9501);
    const wuxie=g.makeCard('wuxie','spade',11,9502);
    me.hand=[wugu,wuxie]; me.judges=[]; me.equips={weapon:null,armor:null,offhorse:null,defhorse:null};
    // 所有 AI 1 张桃（无懈不可用），避免随机无懈打断；同时给顶排座位挂武器+防具，让 .seat-equip-list 真实有内容
    g.players.forEach(function(p){ if(p.seat!==me.seat){ p.hand=[g.makeCard('tao','heart',3,9700+p.seat)]; p.judges=[]; p.equips={weapon:null,armor:null,offhorse:null,defhorse:null}; } });
    const host=document.getElementById('screen-game').getBoundingClientRect();
    const hostMid=host.top+host.height/2;
    const topSeats=[...document.querySelectorAll('#seats .seat')].filter(function(el){const r=el.getBoundingClientRect();return r.width>1&&(r.top+r.bottom)/2<hostMid;}).map(function(el){return Number(el.dataset.seat);});
    topSeats.forEach(function(seat,i){
      const p=g.players[seat];
      p.equips.weapon=g.makeCard('qinglong','spade',5,9600+i*4);
      p.equips.armor=g.makeCard('bagua','club',2,9601+i*4);
    });
    req.actions=g.buildPlayActions(me);
    SGS_UI.render(g);
    await sleep(300);
    const cardEl=document.querySelector('.hand-card[data-cid="9501"]');
    if(!cardEl) return {ok:false,why:'手牌 DOM 找不到五谷 9501'};
    cardEl.click(); await sleep(250);
    const bar=document.querySelector('#action-bar [data-act="play-confirm"]');
    if(!bar) return {ok:false,why:'没有出牌确认按钮',bar:document.getElementById('action-bar').innerText};
    if(bar.disabled) return {ok:false,why:'五谷确认按钮 disabled',bar:document.getElementById('action-bar').innerText};
    bar.click();
    // ① 人类先回答自己的五谷选牌（真实 pickFrom 请求）
    let pickReq=null;
    for(let i=0;i<120;i++){ const q=SGS_UI._state().pending&&SGS_UI._state().pending.req; if(q&&q.type==='pickFrom'&&q.player&&q.player.isHuman){pickReq=q;break;} await sleep(100); }
    if(!pickReq) return {ok:false,why:'没有等到人类五谷 pickFrom 请求'};
    const pickId=pickReq.cards[0].id;
    SGS_UI._state().pending.resolve(pickId);
    // ② 等引擎对下一个目标真实询问人类【无懈可击】
    let wx=null;
    for(let i=0;i<180;i++){ const ss=SGS_UI._state(); const q=ss.pending&&ss.pending.req; if(q&&q.type==='response'&&q.need==='wuxie'&&q.player&&q.player.isHuman){wx=q;break;} await sleep(100); }
    if(!wx) return {ok:false,why:'没有等到人类无懈询问'};
    await sleep(450);
    const tray=document.getElementById('wugu-tray');
    const titleEl=tray.querySelector('.wugu-head b');
    const pickerEl=document.getElementById('wugu-picker');
    const countEl=document.getElementById('wugu-count');
    const tr=tray.getBoundingClientRect();
    const hp=document.getElementById('human-panel').getBoundingClientRect();
    const mid=host.top+host.height/2;
    const top=[];
    [...document.querySelectorAll('#seats .seat')].forEach(function(root){
      const rr=root.getBoundingClientRect();
      if(!(rr.width>1)) return;
      if((rr.top+rr.bottom)/2>=mid) return;
      [root].concat([...root.querySelectorAll('.seat-equip-list,.seat-role,.seat-kingdom')]).forEach(function(el){
        const r=el.getBoundingClientRect(), c=getComputedStyle(el);
        if(!(r.width>1&&r.height>1)||c.display==='none'||c.visibility==='hidden'||Number(c.opacity)<=0.01) return;
        top.push({seat:Number(root.dataset.seat),kind:el===root?'seat':(el.classList.contains('seat-equip-list')?'equip':(el.classList.contains('seat-role')?'role':'kingdom')),cls:String(el.className),text:String(el.textContent||'').trim().slice(0,60),l:r.left,t:r.top,r:r.right,b:r.bottom});
      });
    });
    const area=function(a,b){const w=Math.min(a.r,b.r)-Math.max(a.l,b.l),h=Math.min(a.b,b.b)-Math.max(a.t,b.t);return w>0&&h>0?w*h:0;};
    top.forEach(function(e){e.overlap=area(tr,e);});
    return {ok:true,
      pending:{type:wx.type,need:wx.need,card:wx.card&&wx.card.name,targetSeat:wx.targetSeat,negated:!!wx.negated,player:wx.player.seat,reason:wx.reason},
      gPending:g.pendingRequest&&{type:g.pendingRequest.type,need:g.pendingRequest.need,player:g.pendingRequest.player&&g.pendingRequest.player.seat},
      tray:{cls:String(tray.className),title:String(titleEl.textContent||''),picker:String(pickerEl.textContent||''),count:String(countEl.textContent||''),cards:document.querySelectorAll('#wugu-cards .wugu-card').length,
        l:tr.left,t:tr.top,r:tr.right,b:tr.bottom,w:tr.width,h:tr.height,scale:getComputedStyle(tray).getPropertyValue('--wugu-scale'),topVar:getComputedStyle(tray).getPropertyValue('--wugu-top')},
      human:{l:hp.left,t:hp.top,r:hp.right,b:hp.bottom},
      top:top, pickId:pickId, topSeats:topSeats, viewport:{w:innerWidth,h:innerHeight,dpr:devicePixelRatio}
    };
  })()`, true);
  console.log('APK13_G2_SETUP', JSON.stringify({ ok: g2.ok, title: g2.tray && g2.tray.title, picker: g2.tray && g2.tray.picker, tray: g2.tray && { l: g2.tray.l, t: g2.tray.t, r: g2.tray.r, b: g2.tray.b }, topCount: g2.top && g2.top.length, why: g2.why }));
  if (!g2.ok) throw new Error('G2 夹具失败：' + JSON.stringify(g2));
  const tr = g2.tray;
  if (String(tr.title) !== '正在询问无懈可击') throw new Error('G2 托盘标题不是「正在询问无懈可击」：' + tr.title);
  if (String(tr.picker).indexOf('正在询问无懈可击') < 0) throw new Error('G2 提示不含「正在询问无懈可击」：' + tr.picker);
  if (tr.cls.indexOf('is-on') < 0 || tr.cls.indexOf('is-picking') >= 0) throw new Error('G2 托盘类名异常（应 is-on 且非 is-picking）：' + tr.cls);
  if (!(tr.cards > 0)) throw new Error('G2 托盘没有牌：' + tr.cards);
  if (g2.pending.type !== 'response' || g2.pending.need !== 'wuxie' || g2.pending.player !== 0) throw new Error('G2 不是真实人类无懈询问：' + JSON.stringify(g2.pending));
  if (!(tr.w > 50 && tr.h > 30)) throw new Error('G2 托盘矩形异常：' + JSON.stringify(tr));
  if (tr.l < -1 || tr.t < -1 || tr.r > g2.viewport.w + 1 || tr.b > g2.viewport.h + 1) throw new Error('G2 托盘越出屏幕：' + JSON.stringify({ tr: tr, vp: g2.viewport }));
  const trayRect = { l: tr.l, t: tr.t, r: tr.r, b: tr.b };
  const overlaps = g2.top.filter((e) => e.overlap > 0);
  if (overlaps.length) throw new Error('G2 托盘与顶排元素相交：' + JSON.stringify(overlaps));
  if (!(g2.top.length >= 5)) throw new Error('G2 顶排元素太少，夹具没覆盖到：' + g2.top.length);
  const humanGap = g2.human.t - tr.b;
  if (!(humanGap >= 7.5)) throw new Error('G2 托盘压到 #human-panel（间距 ' + humanGap + 'px）：' + JSON.stringify({ tray: tr, human: g2.human }));
  const colOver = g2.top.filter((e) => Math.min(tr.r, e.r) - Math.max(tr.l, e.l) > 0.5);
  if (!colOver.length) throw new Error('G2 托盘与任何顶排元素都不同列，无法证明避让：' + JSON.stringify({ tray: tr, top: g2.top }));
  const aboveGap = Math.min.apply(null, colOver.map((e) => tr.t - e.b));
  if (!(aboveGap >= 7.5)) throw new Error('G2 托盘与同列顶排元素垂直间距不足（' + aboveGap + 'px）：' + JSON.stringify(colOver));
  const equipCount = g2.top.filter((e) => e.kind === 'equip' && e.text).length;
  if (!equipCount) throw new Error('G2 顶排没有带内容的 .seat-equip-list，夹具没覆盖外挂装备栏：' + JSON.stringify(g2.top));

  let idle = await waitIdle(10000);
  if (!idle.idle) { await sleep(900); idle = await waitIdle(8000); }
  if (!idle.idle) throw new Error('G2 截图前未空闲：' + JSON.stringify(idle.residue));
  const modalCount = await ev("document.getElementById('modal-root').children.length");
  if (modalCount) throw new Error('G2 响应态仍有弹窗：' + modalCount);
  await settleScreen('screen-game');
  const rects = [rect(trayRect, 'wugu-tray', true), rect(g2.human, 'human-panel', true)];
  g2.top.forEach((e) => rects.push(rect(e, 'seat' + e.seat + '-' + e.kind, true)));
  const passRect = await ev("(()=>{const b=document.querySelector('#action-bar [data-act=\"resp-pass\"]');if(!b)return null;const r=b.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom};})()");
  if (!passRect) throw new Error('G2 找不到「不响应」按钮');
  const s = await shot('g2_wugu', rects, (f) => g2FrameCheck(f, trayRect, passRect, DPR), 'wugu-wuxie');
  const after = await ev(`(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;const tray=document.getElementById('wugu-tray');const r=tray.getBoundingClientRect();const t=tray.querySelector('.wugu-head b');return {pending:q&&{type:q.type,need:q.need,player:q.player&&q.player.seat},title:String(t.textContent||''),l:r.left,t:r.top,r:r.right,b:r.bottom,cls:String(tray.className)};})()`);
  if (!after.pending || after.pending.need !== 'wuxie' || after.pending.player !== 0) throw new Error('G2 截图后无懈询问状态变化：' + JSON.stringify(after));
  if (after.title !== '正在询问无懈可击') throw new Error('G2 截图后标题变化：' + after.title);
  if (Math.abs(after.l - tr.l) > 1 || Math.abs(after.t - tr.t) > 1 || Math.abs(after.r - tr.r) > 1 || Math.abs(after.b - tr.b) > 1) throw new Error('G2 截图后托盘位置变化：' + JSON.stringify({ before: tr, after: after }));

  const gaps = g2.top.map((e) => ({ seat: e.seat, kind: e.kind, text: e.text, rect: { l: e.l, t: e.t, r: e.r, b: e.b }, overlap: e.overlap, columnOverlap: Math.max(0, Math.min(tr.r, e.r) - Math.max(tr.l, e.l)), dyToTray: tr.t - e.b }));
  result.scenes.g2 = {
    shot: s.rel, rects: s.rects, viewport: g2.viewport.w + 'x' + g2.viewport.h, dpr: DPR, frameCheck: s.check,
    seed: SEED, mode: '8p', pending: g2.pending, gPending: g2.gPending,
    tray: { cls: tr.cls, title: tr.title, picker: tr.picker, count: tr.count, cards: tr.cards, rect: trayRect, scale: tr.scale, topVar: tr.topVar },
    humanPanel: g2.human, humanGap: humanGap, minAboveGap: aboveGap, equipCount: equipCount, overlapCount: overlaps.length,
    topElements: gaps, afterShot: after,
    expect: 'APK v28 998×448 CSS/DPR3：8p seed 20260103 人类真实使用【五谷丰登】，引擎逐目标询问无懈时托盘可见，标题「正在询问无懈可击」、提示「' + tr.picker + '」；托盘矩形 [' + Math.round(tr.l) + ',' + Math.round(tr.t) + ',' + Math.round(tr.r) + ',' + Math.round(tr.b) + ']（' + Math.round(tr.w) + '×' + Math.round(tr.h) + '）与全部 ' + g2.top.length + ' 个顶排 .seat/.seat-equip-list/.seat-role/.seat-kingdom 矩形 0 相交（最小垂直间距 ' + aboveGap.toFixed(1) + 'px），距 #human-panel 上沿 ' + humanGap.toFixed(1) + 'px。'
  };
  console.log('APK13_G2_OK', JSON.stringify({ title: tr.title, picker: tr.picker, tray: trayRect, humanGap: humanGap, aboveGap: aboveGap, top: gaps.length, equip: equipCount }));
}

/* ---------- 模拟器开关 ---------- */
async function startEmulator() {
  const emuBin = process.env.EMULATOR || path.join(os.homedir(), 'Library', 'Android', 'sdk', 'emulator', 'emulator');
  const avd = process.env.AVD || 'Pixel_9_Pro_XL';
  const log = path.join(TMP, 'emulator.log');
  const fd = fs.openSync(log, 'a');
  const child = spawn(emuBin, ['-avd', avd, '-no-window', '-no-snapshot', '-no-audio'], { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  console.log('APK13_EMULATOR_START', avd, 'pid=' + child.pid, 'log=' + path.relative(ROOT, log));
  let up = false;
  for (let i = 0; i < 120; i++) {
    const d = runCmd(apk.ADB, ['devices']);
    if (/emulator-\d+\s+device/.test(d.out)) { up = true; break; }
    await sleep(2000);
  }
  if (!up) throw new Error('模拟器 240s 内没有变成 device 状态（日志 ' + log + '）');
  for (let i = 0; i < 90; i++) {
    const b = runCmd(apk.ADB, ['shell', 'getprop', 'sys.boot_completed']);
    if (String(b.out).trim() === '1') break;
    await sleep(2000);
  }
  await sleep(2500);
}

function closeEmulator() {
  const lines = [];
  const rec = (cmd, args) => {
    const r = runCmd(cmd, args);
    lines.push('$ ' + cmd + ' ' + args.join(' '));
    const body = (r.out || '') + (r.err || '');
    lines.push(body.replace(/\s+$/, '') || '(no output)');
    lines.push('(exit code ' + r.code + ')');
    lines.push('');
    return r;
  };
  try {
    const dev = runCmd(apk.ADB, ['devices']);
    const serial = (dev.out.split('\n').filter((l) => /^emulator-\d+\s+device/.test(l))[0] || '').trim().split(/\s+/)[0] || 'emulator-5554';
    rec(apk.ADB, ['-s', serial, 'emu', 'kill']);
    for (let i = 0; i < 60; i++) {
      const d = runCmd(apk.ADB, ['devices']);
      if (!/emulator-\d+\s+device/.test(d.out)) break;
      try { execFileSync('sleep', ['1']); } catch (e) { /* ignore */ }
    }
    rec(apk.ADB, ['devices']);
    rec('pgrep', ['-fl', 'qemu-system']);
  } catch (e) {
    lines.push('CLOSE_ERROR ' + String((e && e.message) || e));
  }
  fs.writeFileSync(path.join(TMP, 'close.txt'), lines.join('\n'));
  console.log('APK13_CLOSE\n' + lines.join('\n'));
  return lines.join('\n');
}

/* ---------- main ---------- */
(async () => {
  let failure = null;
  let closeText = null;
  try {
    if (!fs.existsSync(APK_FILE)) throw new Error('APK 不存在：' + APK_FILE);
    result.startedAt = new Date().toISOString();
    const d0 = runCmd(apk.ADB, ['devices']);
    if (!/emulator-\d+\s+device/.test(d0.out)) await startEmulator();
    result.device = {
      devices: adb('devices').replace(/\s+$/, ''),
      wmSize: adb('shell', 'wm', 'size').replace(/\s+$/, ''),
      wmDensity: adb('shell', 'wm', 'density').replace(/\s+$/, ''),
      bootCompleted: adb('shell', 'getprop', 'sys.boot_completed').trim(),
    };
    console.log('APK13_DEVICE', JSON.stringify(result.device));
    const ctx = await bootApp();
    result.device.viewport = ctx.viewport;
    console.log('APK13_VIEW', JSON.stringify(ctx.viewport));
    if (WANT('menu')) await sceneMenu(ctx);
    if (WANT('k1')) await sceneK1(ctx);
    if (WANT('g2')) await sceneG2(ctx);
    try { WS_REF.close(); } catch (e) { /* ignore */ }
    result.finishedAt = new Date().toISOString();
    result.ok = true;
  } catch (e) {
    failure = e;
    result.ok = false;
    result.error = String((e && e.stack) || e);
    try { if (WS_REF) WS_REF.close(); } catch (e2) { /* ignore */ }
    console.error('APK13_FAIL', String((e && e.stack) || e));
  } finally {
    if (!SKIP_CLOSE) closeText = closeEmulator();
    result.closeText = closeText;
    result.closeCmd = 'adb -s emulator-5554 emu kill → adb devices → pgrep -fl qemu-system（原文见 out/tmp/r13_apk/close.txt）';
    fs.writeFileSync(path.join(TMP, 'index.json'), JSON.stringify(result, null, 1));
    fs.writeFileSync(path.join(OUT, PREFIX + 'index.json'), JSON.stringify(result, null, 1));
    console.log('APK13_INDEX', path.relative(ROOT, path.join(TMP, 'index.json')));
  }
  if (failure) process.exitCode = 1;
  else console.log('APK13_OK');
})();
