#!/usr/bin/env node
/* 复核12 APK v27 三张实机截图（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）。
 *
 * 【f1】人类主公 = 界刘备（js/data.js id 299，name「刘备」，pack「extras」/ version「界」，
 *        skills j_rende + j_jijiang），场上至少一个其他蜀势力，出牌阶段冻结：
 *   - 断言引擎 `game.buildPlayActions(me)` 里有 kind=skill 的「激将」动作（label 含「激将」、
 *     targetCandidates 至少 1 个蜀势力目标）；
 *   - 断言 DOM `#me-skills .skill-btn` 里存在文字含「激将」的按钮，且矩形可见、
 *     elementFromPoint 命中自身；
 *   - 额外记录该行是否 is-ready、真实点击是否打开选择态（分事实记录，不掩盖 UI 缺口）。
 *   产物：out/ui/b10b/r12_apk_f1_jijiang.png (+_rects.png)
 *
 * 【f2】只开标准牌堆 + 8p + 单将 + 主公第一步（seed 20260103，默认五包 → 11 张主公候选）：
 *   - 断言身份=主公、dualMode=false、候选 11 张；
 *   - 断言 `#select-more` 可见，文字「↓ 还有 N 张」；
 *   - 独立重算「当前滚动位置完全看不见的卡数」，必须等于 N（部分露出不算）；
 *   - 断言当前 scrollTop=0、N>0（否则提示条本应隐藏）。
 *   产物：out/ui/b10b/r12_apk_f2_select_more.png (+_rects.png)
 *
 * 【f6】seed 3 / 5p 双将：座位 3「孙权/曹仁」用**真实【据守】**翻面（不直接写 p.flipped）：
 *   - 断言 `.seat.is-flipped`、p.flipped=true、牌背伪元素含 fanmian_card、立绘 visibility:hidden；
 *   - 等空闲帧（阶段大字/技能横幅/飞行牌/toast 都不在）再截图；
 *   - DOM 读体力块 `.seat-hp`（6/6）矩形与 `.hp-num` 文字色，用**截图像素**矩形中位色算 WCAG；
 *     整矩形中位色 + 排除文字像素后的暗半区中位色各算一次，两者都必须 ≥4.5:1；
 *   - 另用牌背像素统计证明这一帧真的拍到米色古纸牌背。
 *   产物：out/ui/b10b/r12_apk_f6_flip_hp.png (+_rects.png)
 *
 * 传感器：Pixel_9_Pro_XL 无窗口模拟器（-no-window -no-snapshot），998×448 CSS / DPR3，
 * 截图 2992×1344。脚本开头 `adb install -r` v27 + `pm clear` 复位设置（否则 AVD 里残留的
 * dualModes.8p=true 会把 f2 变成双将：池 54、候选 10），跑完同一轮关闭模拟器，并把
 * `adb devices` / `pgrep -fl qemu-system` 原文写入 out/tmp/r12_apk/close.txt。
 *
 * 用法：
 *   node tools/finish_review12_apk.js [--scene=f1|f2|f6|all] [--no-install] [--skip-close]
 */
'use strict';
process.env.ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync, spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const TMP = path.join(ROOT, 'out', 'tmp', 'r12_apk');
const APK_FILE = path.join(ROOT, '..', 'sgs-offline-apk', 'artifacts',  'sgs-offline-1.1.0-v28.apk');
const PKG = 'io.sanguoduel.offline';
const PREFIX = 'r12_apk_';

const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const SCENE = String(argv.scene || 'all');
if (['f1', 'f2', 'f6', 'all'].indexOf(SCENE) < 0) throw new Error('未知 --scene=' + SCENE + '（只支持 f1 / f2 / f6 / all）');
const NO_INSTALL = !!argv['no-install'];
const SKIP_CLOSE = !!argv['skip-close'];
const WANT = (k) => SCENE === 'all' || SCENE === k;

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const runCmd = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
};

let WS_REF = null;
const result = { apk: path.relative(ROOT, APK_FILE), startedAt: new Date().toISOString(), scenes: {} };

/* ---------- 像素工具（Pillow；背景取中位色，文字色来自 DOM） ---------- */
function hpContrast(png, rectCss, dpr, colors) {
  const py = String.raw`
import json, sys
from PIL import Image
img = Image.open(sys.argv[1]).convert('RGB')
r = json.loads(sys.argv[2]); cols = json.loads(sys.argv[3])
x0,y0,x1,y1 = [int(round(v)) for v in r]
x0=max(0,x0); y0=max(0,y0); x1=min(img.width,x1); y1=min(img.height,y1)
crop = img.crop((x0,y0,x1,y1))
px = list(crop.getdata())
if not px:
    print(json.dumps({'error':'empty rect'})); sys.exit(0)
def lum(c):
    def f(v):
        v=v/255.0
        return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
def cr(a,b):
    la,lb=lum(a),lum(b)
    return (max(la,lb)+0.05)/(min(la,lb)+0.05)
def med(seq):
    return tuple(sorted(p[i] for p in seq)[len(seq)//2] for i in range(3))
# 背景中位色：整矩形中位色（11px 体力文字占少数）
bg_all = med(px)
# 排除文字/抗锯齿像素：只取亮度不高于中位亮度的暗半区，再取中位色
midlum = sorted(lum(p) for p in px)[len(px)//2]
dark = [p for p in px if lum(p) <= midlum]
bg_dark = med(dark) if dark else bg_all
out = {
  'rect': [x0,y0,x1,y1], 'pixels': len(px),
  'bgMedian': list(bg_all), 'bgMedianDarkHalf': list(bg_dark),
  'textPixelFraction': round((len(px)-len(dark))/len(px), 4),
  'colors': []
}
for c in cols:
    tc = tuple(c['rgb'])
    # 文字像素数：与 DOM 文字色接近的像素（证明字形真的画在这一帧里，不是空块）
    tp = sum(1 for p in px if max(abs(p[k]-tc[k]) for k in range(3)) <= 48)
    out['colors'].append({
      'role': c['role'], 'textColor': c['textColor'],
      'contrast': round(cr(tc, bg_all), 3),
      'contrastDarkHalf': round(cr(tc, bg_dark), 3),
      'textPixels': tp
    })
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rectCss), JSON.stringify(colors)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

/* 牌背像素统计：翻面座位立绘区必须是浅色暖调古纸，证明这一帧真的拍到牌背。 */
function cardBackStats(png, rectCss, dpr) {
  const py = String.raw`
import json, sys
from PIL import Image
img = Image.open(sys.argv[1]).convert('RGB')
r = json.loads(sys.argv[2])
x0,y0,x1,y1 = [int(round(v)) for v in r]
x0=max(0,x0); y0=max(0,y0); x1=min(img.width,x1); y1=min(img.height,y1)
px = list(img.crop((x0,y0,x1,y1)).getdata())
if not px:
    print(json.dumps({'error':'empty rect'})); sys.exit(0)
def lum(c):
    def f(v):
        v=v/255.0
        return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
med = tuple(sorted(p[i] for p in px)[len(px)//2] for i in range(3))
light = sum(1 for p in px if lum(p) > 0.4)
print(json.dumps({'median':list(med),'lum':round(lum(med),3),'pixels':len(px),'fracLight':round(light/len(px),3),'rMinusB':med[0]-med[2]}))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rectCss)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

/* ---------- CDP 连接（pm clear 之后重新发现 socket） ---------- */
async function bootApp() {
  if (!NO_INSTALL) {
    const inst = runCmd(apk.ADB, ['install', '-r', APK_FILE]);
    if (inst.code !== 0 || !/Success/i.test(inst.out)) throw new Error('adb install -r 失败：' + (inst.out + inst.err).slice(0, 400));
    console.log('ADB_INSTALL_OK', (inst.out || '').trim().split('\n').pop());
  }
  // 复位设置：AVD 里残留的 dualModes/packs 会把 f2 变成双将，必须在启动前清掉。
  const clr = runCmd(apk.ADB, ['shell', 'pm', 'clear', PKG]);
  if (clr.code !== 0 || !/Success/i.test(clr.out)) throw new Error('pm clear 失败：' + (clr.out + clr.err).slice(0, 300));
  console.log('ADB_PM_CLEAR', clr.out.trim());
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
  let pid = null;
  for (let i = 0; i < 80; i++) {
    try {
      const u = adb('shell', 'cat', '/proc/net/unix');
      const m = u.match(/webview_devtools_remote_(\d+)/);
      if (m) { pid = m[1]; break; }
    } catch (e) { /* retry */ }
    await sleep(400);
  }
  if (!pid) throw new Error('找不到 WebView devtools socket');
  adb('forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + pid);
  let list = [];
  for (let i = 0; i < 40; i++) {
    try { list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9333/json'], { encoding: 'utf8' })); if (list.length) break; } catch (e) { /* retry */ }
    await sleep(400);
  }
  if (!list.length) throw new Error('CDP 无 target');
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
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
    while (Date.now() < end) { try { if (await ev(expr)) return; } catch (e) { /* context 未就绪 */ } await sleep(300); }
    throw new Error('超时：' + label);
  };
  // 与 tools/layout_check.js 的 IDLE_SELECTORS 同口径：技能横幅/阶段大字/飞行牌/浮字/toast 都不算空闲。
  const IDLE_SELECTORS = ['.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card', '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on', '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line', '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit', '.wugu-card.is-gone', '.aim-layer path', '.wugu-tray.is-on', '.wugu-tray.is-picking'];
  const waitIdle = async (timeout) => {
    const end = Date.now() + timeout;
    let residue = [];
    while (Date.now() < end) {
      residue = await ev('(' + function (sels) {
        var out = [];
        sels.forEach(function (sel) {
          document.querySelectorAll(sel).forEach(function (el) {
            var r = el.getBoundingClientRect(), c = getComputedStyle(el);
            if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01) { if (out.indexOf(sel) < 0) out.push(sel); }
          });
        });
        return out;
      }.toString() + ')(' + JSON.stringify(IDLE_SELECTORS) + ')').catch(() => []);
      if (!residue.length) return { idle: true, residue: [] };
      await sleep(120);
    }
    return { idle: false, residue: residue };
  };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const DPR = await ev('window.devicePixelRatio');
  const viewport = await ev('window.innerWidth + "x" + window.innerHeight');
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const shot = (base, rects) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base + '.png');
    const info = apk.screencapTo(file);
    if (info.w < 1000 || info.h < 400) throw new Error('screencap 尺寸异常（空帧）：' + info.w + 'x' + info.h);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null };
  };
  const shotExpect = (file, text) => console.log('[SHOT_EXPECT] ' + path.basename(file) + ' :: ' + text);

  /* 等屏幕真正激活并稳定：is-active + 不透明 + 无运行中动画 + 两次 rAF + 350ms。
   * 复核12 实测：导航后 DOM 已就绪但合成器可能还停在上一屏，screencap 会抓到旧帧。 */
  const settleScreen = async (id) => {
    await waitFor("(()=>{const el=document.getElementById(" + JSON.stringify(id) + ");if(!el||!el.classList.contains('is-active'))return false;const cs=getComputedStyle(el);const r=el.getBoundingClientRect();if(cs.display==='none'||cs.visibility!=='visible'||Number(cs.opacity)<0.999)return false;if(Math.abs(r.width-window.innerWidth)>1||Math.abs(r.height-window.innerHeight)>1)return false;const a=(el.getAnimations?el.getAnimations():[]).filter(function(x){return x.playState==='running';});return a.length===0;})()", 20000, '屏幕稳定 ' + id);
    await ev('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){r(1);});});})');
    await sleep(350);
    const vp = await ev('({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})');
    if (Math.abs(vp.w - 997.34) > 2 || vp.h !== 448) throw new Error('视口不是 998×448 CSS / DPR3：' + JSON.stringify(vp));
    return vp;
  };

  /* 截图帧的场景像素特征：选将页用金色「主公」徽章，对局页用暗红「结束出牌」按钮。
   * 帧与场景不一致（抓到了上一屏）时必须重拍，不允许把旧帧当证据。 */
  const sigCheck = async (file, kind) => {
    if (kind === 'select') {
      const d = await ev("(()=>{const e=document.getElementById('select-role');if(!e)return null;const r=e.getBoundingClientRect(),c=getComputedStyle(e);return {rect:{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height},disp:c.display,vis:c.visibility,op:Number(c.opacity),text:String(e.textContent||'').trim()};})()");
      if (!d || d.disp === 'none' || d.vis !== 'visible' || d.op < 0.9 || !/主公/.test(String(d.text || ''))) return { ok: false, kind: kind, why: '选将页「主公」徽章不可见', d: d };
      const pts = [
        [d.rect.l + d.rect.w * 0.12, d.rect.t + d.rect.h * 0.5],
        [d.rect.r - d.rect.w * 0.12, d.rect.t + d.rect.h * 0.5],
        [d.rect.l + d.rect.w * 0.5, d.rect.t + d.rect.h * 0.12],
        [d.rect.l + d.rect.w * 0.5, d.rect.b - d.rect.h * 0.12]
      ];
      const colors = apk.samplePixels(file, pts.map((p) => [p[0] * DPR, p[1] * DPR]), Math.max(1, Math.round(DPR)));
      const gold = colors.filter(apk.isGold).length;
      return { ok: gold >= 3, kind: kind, gold: gold, colors: colors, rect: d.rect };
    }
    const d = await ev("(()=>{const bar=document.getElementById('action-bar');if(!bar)return null;const btns=[].slice.call(bar.querySelectorAll('.bar-btn')).filter(function(b){var r=b.getBoundingClientRect(),c=getComputedStyle(b);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01;});const b=btns.filter(function(x){return /结束出牌/.test(String(x.textContent||''));})[0];if(!b)return null;const r=b.getBoundingClientRect();return {rect:{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height},text:String(b.textContent||'').trim()};})()");
    if (!d) return { ok: false, kind: kind, why: '对局页没有可见的「结束出牌」按钮' };
    const ins = 8;
    const pts = [
      [d.rect.l + ins, d.rect.t + ins], [d.rect.r - ins, d.rect.t + ins],
      [d.rect.l + ins, d.rect.b - ins], [d.rect.r - ins, d.rect.b - ins],
      [(d.rect.l + d.rect.r) / 2, d.rect.t + (d.rect.b - d.rect.t) * 0.22],
      [(d.rect.l + d.rect.r) / 2, d.rect.b - (d.rect.b - d.rect.t) * 0.22]
    ];
    const colors = apk.samplePixels(file, pts.map((p) => [p[0] * DPR, p[1] * DPR]), Math.max(1, Math.round(DPR)));
    const darkred = colors.filter(apk.isDarkRed).length;
    return { ok: darkred >= 3, kind: kind, darkred: darkred, colors: colors, rect: d.rect, text: d.text };
  };

  const shotVerified = async (base, rects, kind) => {
    let last = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const s = shot(base, rects);
      const sig = await sigCheck(s.file, kind);
      last = sig;
      if (sig.ok) { s.sig = sig; console.log('SHOT_SIG_OK', base, kind, JSON.stringify({ gold: sig.gold, darkred: sig.darkred })); return s; }
      console.log('SHOT_RETAKE', base, 'attempt=' + attempt, JSON.stringify(sig));
      await sleep(700);
    }
    throw new Error('截图像素特征校验失败（' + kind + '，抓到的不是本场景的屏）：' + JSON.stringify(last));
  };

  return { ev, waitFor, waitIdle, shot, shotVerified, settleScreen, shotExpect, focusOK, DPR, viewport, rect };
}

/* ---------- f1：界刘备主公的「激将」入口 ---------- */
const F1_SETUP = `(async()=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const s=SGS_UI._state(), g=s.game;
  const req=s.pending&&s.pending.req;
  if(!g||!g.started) return {ok:false,why:'对局未开始'};
  if(!req||req.type!=='play'||!req.player||!req.player.isHuman) return {ok:false,why:'不是人类出牌冻结态（'+(req&&req.type)+'）'};
  const gen=(SGS_DATA.GENERALS||[]).filter(function(x){return x.id===299;})[0];
  if(!gen) return {ok:false,why:'data.js 里找不到 id=299 界刘备'};
  const me=g.players[g.humanSeat];
  const before={general:me.general&&me.general.name,skills:(me.skills||[]).slice(),role:me.role,kingdom:me.kingdom,hp:me.hp,maxHp:me.maxHp};
  // 整体替换武将（真武将 + 真技能），不注入别人的技能、不改名
  me.general=gen; me.skills=gen.skills.slice(); me.kingdom=gen.kingdom;
  me.maxHp=gen.hp; me.hp=Math.min(me.hp,me.maxHp);
  me.role='lord';
  if(g.lord && g.lord!==me) g.lord=me;
  g.players.forEach(function(p){ if(p!==me && p.role==='lord') p.role='loyalist'; });
  // 场上至少一个其他蜀势力：优先现有，没有再整体替换一名真实蜀将（id 2 关羽）
  var shu=g.players.filter(function(p){return p!==me&&p.alive&&p.kingdom==='蜀';});
  var replacedSeat=null;
  if(!shu.length){
    var host=g.players.filter(function(p){return p!==me&&p.alive&&!p.isHuman;})[0];
    var guan=(SGS_DATA.GENERALS||[]).filter(function(x){return x.id===2;})[0];
    if(host&&guan){
      host.general=guan; host.skills=guan.skills.slice(); host.kingdom=guan.kingdom;
      host.maxHp=guan.hp; host.hp=Math.min(host.hp,host.maxHp); host.secondGeneral=null;
      replacedSeat=host.seat;
      shu=g.players.filter(function(p){return p!==me&&p.alive&&p.kingdom==='蜀';});
    }
  }
  // 重建出牌动作：出牌阶段的技能按钮来自 pending.req.actions（buildPlayActions → buildSkillActions）
  var acts=g.buildPlayActions(me);
  req.actions=acts;
  SGS_UI.render(g);
  await sleep(250);
  var skillActs=(acts||[]).filter(function(a){return a.kind==='skill';}).map(function(a){return {skill:a.skill,label:a.label,targets:(a.targetCandidates||[]).slice()};});
  var rows=[];
  Array.prototype.forEach.call(document.querySelectorAll('#me-skills .skill-btn'),function(el){
    var r=el.getBoundingClientRect(), c=getComputedStyle(el);
    var hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);
    rows.push({
      text:String(el.textContent||'').trim(), skill:el.dataset.skill, cls:String(el.className),
      ready:/\\bis-ready\\b/.test(String(el.className)),
      rect:{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height},
      visible:(r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01),
      hitSelf:!!(hit&&(hit===el||el.contains(hit)))
    });
  });
  return {
    ok:true, dualMode:!!g.dualMode, mode:g.mode, phase:g.phase,
    before:before,
    gen:{id:gen.id,name:gen.name,kingdom:gen.kingdom,hp:gen.hp,pack:gen.pack,version:gen.version,versionTitle:gen.versionTitle,skills:gen.skills.slice()},
    me:{role:me.role,kingdom:me.kingdom,general:me.general.name,skills:me.skills.slice(),hp:me.hp,maxHp:me.maxHp},
    otherShu:shu.map(function(p){return {seat:p.seat,general:p.general.name,kingdom:p.kingdom};}),
    replacedSeat:replacedSeat,
    pending:{type:req.type,isHuman:!!(req.player&&req.player.isHuman)},
    skillActions:skillActs,
    rows:rows
  };
})()`;

async function sceneF1(ctx) {
  const { ev, waitFor, waitIdle, settleScreen, shotVerified, shotExpect, rect, DPR } = ctx;
  // 5p 单将演示，冻结在人类出牌阶段；seed 3 人类座位 0，场上已有蜀势力（座位 2 关羽）。
  await ev("location.href='?nofx=1&demo=1&freeze=play&mode=5p&seed=3&speed=0&t='+Date.now()", false);
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.started)", 60000, '5p 演示开局');
  await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='play'&&q.player&&q.player.isHuman)})()", 90000, '人类出牌冻结态');
  const info = await ev(F1_SETUP, true);
  if (!info || !info.ok) throw new Error('F1 夹具失败：' + JSON.stringify(info));
  if (info.dualMode) throw new Error('F1 要求单将模式，实际 dualMode=true（设置未复位？）');
  // 引擎断言
  if (info.gen.id !== 299 || info.gen.name !== '刘备' || info.gen.version !== '界') throw new Error('F1 武将不是界刘备：' + JSON.stringify(info.gen));
  if (!(info.gen.skills.indexOf('j_rende') >= 0 && info.gen.skills.indexOf('j_jijiang') >= 0)) throw new Error('F1 界刘备技能不是 j_rende/j_jijiang：' + JSON.stringify(info.gen.skills));
  if (info.me.role !== 'lord') throw new Error('F1 人类不是主公（role=' + info.me.role + '）');
  if (!info.otherShu.length) throw new Error('F1 场上没有其他蜀势力：' + JSON.stringify(info.otherShu));
  const jj = (info.skillActions || []).filter((a) => a.skill === 'jijiang')[0];
  if (!jj) throw new Error('F1 buildSkillActions 没有「激将」动作：' + JSON.stringify(info.skillActions));
  if (!/激将/.test(String(jj.label || ''))) throw new Error('F1 激将动作 label 不含「激将」：' + jj.label);
  if (!(jj.targets || []).length) throw new Error('F1 激将动作没有目标候选：' + JSON.stringify(jj));
  if (info.pending.type !== 'play' || !info.pending.isHuman) throw new Error('F1 不是人类出牌冻结态：' + JSON.stringify(info.pending));
  // DOM 断言：按钮文字含「激将」
  const row = (info.rows || []).filter((r) => /激将/.test(r.text))[0];
  if (!row) throw new Error('F1 DOM 没有文字含「激将」的技能按钮：' + JSON.stringify((info.rows || []).map((r) => r.text)));
  if (!row.visible) throw new Error('F1 「激将」按钮不可见：' + JSON.stringify(row));
  if (!row.hitSelf) throw new Error('F1 「激将」按钮中心被其他元素遮挡：' + JSON.stringify(row));
  // 复核12 F1：界刘备的 j_jijiang 必须映射到动作 jijiang，按钮要 is-ready 且点击能进入选择态
  if (!row.ready) throw new Error('F1 「激将」按钮没有 is-ready（j_jijiang 未映射到动作 jijiang）：' + JSON.stringify(row));

  let idle = await waitIdle(8000);
  if (!idle.idle) { await sleep(700); idle = await waitIdle(6000); }
  if (!idle.idle) throw new Error('F1 截图前未空闲，残留：' + JSON.stringify(idle.residue));
  const vp = await settleScreen('screen-game');
  const rowRect = rect(row.rect, 'jijiang-btn');
  const panel = await ev("(()=>{const el=document.querySelector('#human-panel');if(!el)return null;const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom};})()");
  const s = await shotVerified('f1_jijiang', [rowRect].concat(panel ? [rect(panel, 'human-panel')] : []), 'game');
  // 截图后复验：按钮与请求态与证据帧一致
  const after = await ev("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;const el=[...document.querySelectorAll('#me-skills .skill-btn')].filter(e=>/激将/.test(String(e.textContent||'')))[0];return {req:q&&q.type,isHuman:!!(q&&q.player&&q.player.isHuman),btn:el?String(el.textContent||'').trim():null,role:s.game.players[s.game.humanSeat].role};})()");
  if (!after.btn || !/激将/.test(after.btn)) throw new Error('F1 截图后「激将」按钮消失');
  if (after.req !== 'play' || !after.isHuman) throw new Error('F1 截图后不再是人类出牌冻结态：' + JSON.stringify(after));

  // UI 入口事实：动作 id 是 jijiang，技能行 id 是 j_jijiang；记录 is-ready 与真实点击结果
  const clickDiag = await ev(`(()=>{
    const st=SGS_UI._state();
    function row(re){return [...document.querySelectorAll('#me-skills .skill-btn')].filter(function(e){return re.test(String(e.textContent||''));})[0];}
    const out={jijiangReady:false,clickOpened:null,rendeClickOpened:null,jijiangSkillId:null,rendeSkillId:null};
    const jj=row(/激将/), rd=row(/仁德/);
    out.jijiangSkillId=jj?jj.dataset.skill:null;
    out.jijiangReady=jj?/\\bis-ready\\b/.test(String(jj.className)):null;
    out.rendeSkillId=rd?rd.dataset.skill:null;
    if(jj){jj.click();out.clickOpened=st.sel&&st.sel.action?{kind:st.sel.action.kind,skill:st.sel.action.skill}:null;}
    if(rd){rd.click();out.rendeClickOpened=st.sel&&st.sel.action?{kind:st.sel.action.kind,skill:st.sel.action.skill}:null;}
    return out;
  })()`);
  if (!clickDiag.rendeClickOpened || clickDiag.rendeClickOpened.skill !== 'j_rende') {
    throw new Error('F1 对照失败：同一面板的「仁德」按钮点击也没有打开动作，点击路径整体失效：' + JSON.stringify(clickDiag));
  }
  // 复核12 F1 要求：点击「激将」必须真的进入选择态（动作 skill=jijiang），不能只验证按钮文字
  if (!clickDiag.clickOpened || clickDiag.clickOpened.kind !== 'skill' || clickDiag.clickOpened.skill !== 'jijiang') {
    throw new Error('F1 点击「激将」没有进入选择态：' + JSON.stringify(clickDiag));
  }
  result.scenes.f1 = {
    shot: s.rel, rects: s.rects,
    seed: 3, mode: '5p', dual: false, viewport: vp.w + 'x' + vp.h, dpr: DPR,
    general: info.gen, role: info.me.role, otherShu: info.otherShu, replacedSeat: info.replacedSeat,
    skillActions: info.skillActions, jijiang: jj,
    domButton: { text: row.text, skill: row.skill, cls: row.cls, ready: row.ready, rect: row.rect, visible: row.visible, hitSelf: row.hitSelf },
    clickDiag: clickDiag,
    frameSig: s.sig,
    expect: 'APK v28 998×448 CSS/DPR3：人类主公=界刘备（id 299，version 界，skills j_rende/j_jijiang），出牌阶段冻结，buildSkillActions 出现「激将」技能按钮（目标 ' + (jj.targets || []).map((x) => '座位' + x).join('/') + '，其他蜀势力 ' + info.otherShu.map((x) => '座位' + x.seat + x.general).join('/') + '）；DOM 技能按钮文字含「激将」、is-ready，真实点击进入选择态（action skill=jijiang）'
  };
  shotExpect(s.file, result.scenes.f1.expect);
  console.log('APK12_F1_OK', JSON.stringify({ gen: info.gen.name + '/' + info.gen.version, role: info.me.role, actions: jj.label, targets: jj.targets, button: row.text, ready: row.ready, clickOpened: clickDiag.clickOpened }));
}

/* ---------- f2：选将页「↓ 还有 N 张」 ---------- */
async function sceneF2(ctx) {
  const { ev, waitFor, settleScreen, shotVerified, shotExpect, rect, DPR } = ctx;
  const SEED = 20260103;
  const F2_PROBE = `(()=>{
    const s=SGS_UI._state(), g=s.game, q=s.pending.req;
    const sc=document.getElementById('select-scroll'), sm=document.getElementById('select-more');
    const cards=[...document.querySelectorAll('#general-row .general-card')];
    const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};};
    const sr=R(sc), smr=sm?R(sm):null;
    const list=cards.map((c,i)=>{const r=R(c);return {i:i,name:String((c.querySelector('.gc-name')||{}).textContent||'').trim(),r:r,fullyOut:(r.r<=sr.l||r.l>=sr.r||r.b<=sr.t||r.t>=sr.b),below:r.t>=sr.b-1,right:r.l>=sr.r-1};});
    const uiN=list.filter(x=>x.below||x.right).length;
    const fully=list.filter(x=>x.fullyOut).length;
    const fullyInside=list.filter(x=>!x.fullyOut&&x.r.l>=sr.l-0.5&&x.r.r<=sr.r+0.5&&x.r.t>=sr.t-0.5&&x.r.b<=sr.b+0.5).length;
    const partial=list.length-fully-fullyInside;
    const cs=sm?getComputedStyle(sm):null;
    return {
      ok:true, screen:s.screen, mode:g.mode, dualMode:!!g.dualMode, humanSeat:g.humanSeat,
      role:g.players[g.humanSeat].role,
      cardCount:cards.length, candidateCount:(q.candidates||[]).length,
      candidates:(q.candidates||[]).map(c=>c.name),
      scroll:{rect:sr,top:sc.scrollTop,scrollHeight:sc.scrollHeight,clientHeight:sc.clientHeight,scrollWidth:sc.scrollWidth,clientWidth:sc.clientWidth},
      more:sm?{hidden:sm.hidden,text:String(sm.textContent||'').trim(),rect:smr,display:cs.display,visibility:cs.visibility,opacity:cs.opacity}:null,
      nUi:uiN, nFullyOut:fully, nPartial:partial, nFullyInside:fullyInside,
      cards:list
    };
  })()`;
  // 「文案与实际完全不可见卡数一致」的统一判定（截图前后各读一次都用它）
  const hintN = (p) => {
    const mm = p && p.more ? /^↓ 还有 (\d+) 张$/.exec(String(p.more.text).trim()) : null;
    if (!mm) return null;
    return { n: Number(mm[1]), hidden: !!p.more.hidden };
  };
  const consistent = (p) => {
    const h = hintN(p);
    return !!(h && !h.hidden && h.n === p.nFullyOut && p.scroll.top === 0);
  };
  await ev("location.href='?nofx=1&screen=select&mode=8p&deck=standard&seed=" + SEED + "&t='+Date.now()", false);
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().screen==='select'&&SGS_UI._state().game)", 40000, '选将页');
  await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='chooseGeneral'&&(document.querySelectorAll('#general-row .general-card').length>0))})()", 40000, '主公选将请求');
  await waitFor("[...document.querySelectorAll('#general-row .general-card .gc-art img')].every(function(i){return i.complete&&i.naturalWidth>0})", 20000, '选将卡立绘加载');
  // 等屏幕真正激活/合成稳定，再读断言事实（避免读到入场过渡中的布局）
  const vp = await settleScreen('screen-select');
  let info = null;
  for (let i = 0; i < 6; i++) {
    info = await ev(F2_PROBE);
    if (consistent(info)) break;
    await sleep(400);
  }
  if (!info || !info.ok) throw new Error('F2 选将页读取失败：' + JSON.stringify(info));
  if (info.role !== 'lord') throw new Error('F2 人类不是主公（role=' + info.role + '，seed=' + SEED + '）');
  if (info.dualMode) throw new Error('F2 要求单将模式，实际 dualMode=true（AVD 设置未复位？）');
  if (info.cardCount !== 11) throw new Error('F2 主公第一步候选不是 11 张：' + info.cardCount + '（' + JSON.stringify(info.candidates) + '）');
  if (info.cardCount !== info.candidateCount) throw new Error('F2 DOM 卡数与 candidates 不一致：' + info.cardCount + ' vs ' + info.candidateCount);
  const h0 = hintN(info);
  if (!h0) throw new Error('F2 #select-more 文字不是「↓ 还有 N 张」：' + JSON.stringify(info.more && info.more.text));
  if (info.more.hidden) throw new Error('F2 #select-more 不可见：' + JSON.stringify(info.more));
  const N = h0.n;
  if (!(N > 0)) throw new Error('F2 提示条显示但 N=' + N);
  if (info.scroll.top !== 0) throw new Error('F2 选将页不是初始滚动位置（scrollTop=' + info.scroll.top + '）');
  if (N !== info.nFullyOut) throw new Error('F2 N=' + N + ' 与实际完全不可见卡数 ' + info.nFullyOut + ' 不一致（部分露出 ' + info.nPartial + ' 张）');
  if (N !== info.nUi) throw new Error('F2 N=' + N + ' 与 UI 自身计数口径 ' + info.nUi + ' 不一致');
  const mr = info.more.rect;
  if (!(mr && mr.w > 1 && mr.h > 1 && mr.t >= 0 && mr.b <= 448 && mr.l >= 0 && mr.r <= 998)) throw new Error('F2 #select-more 矩形不在可视区：' + JSON.stringify(mr));

  const rects = [rect(info.scroll.rect, 'select-scroll'), rect(mr, 'select-more')];
  info.cards.forEach((c) => { if (c.fullyOut) rects.push(rect(c.r, 'hidden-card-' + (c.i + 1))); });
  // 第一张完整可见卡 + 第一张被滚动框裁掉一部分的卡，用来证明「部分可见不计入 N」
  const inScroll = (r) => r.l >= info.scroll.rect.l - 0.5 && r.r <= info.scroll.rect.r + 0.5 && r.t >= info.scroll.rect.t - 0.5 && r.b <= info.scroll.rect.b + 0.5;
  const firstVis = info.cards.filter((c) => !c.fullyOut && inScroll(c.r))[0];
  const firstPartial = info.cards.filter((c) => !c.fullyOut && !inScroll(c.r))[0];
  if (firstVis) rects.push(rect(firstVis.r, 'visible-card-1'));
  if (firstPartial) rects.push(rect(firstPartial.r, 'partial-card'));
  const s = await shotVerified('f2_select_more', rects, 'select');

  // 截图前后各读一次：布局/字体二次排版允许 N 在 1..2 间变化，
  // 但每一刻「文案里的 N」必须等于该刻实际完全不可见卡数（不允许文案与画面脱节）。
  let after = await ev(F2_PROBE);
  let retried = false;
  if (!consistent(after)) { retried = true; await sleep(600); after = await ev(F2_PROBE); }
  if (!consistent(after)) throw new Error('F2 截图后 #select-more 文案与实际完全不可见卡数不一致：before=' + JSON.stringify({ text: info.more.text, fully: info.nFullyOut }) + ' after=' + JSON.stringify({ text: after.more && after.more.text, hidden: after.more && after.more.hidden, fully: after.nFullyOut, top: after.scroll.top }));
  const NAfter = hintN(after).n;

  result.scenes.f2 = {
    shot: s.rel, rects: s.rects, seed: SEED, mode: '8p', dual: false, viewport: vp.w + 'x' + vp.h, dpr: DPR,
    role: info.role, cardCount: info.cardCount, candidates: info.candidates,
    scroll: info.scroll, more: info.more, N: N, nFullyOut: info.nFullyOut, nPartial: info.nPartial, nFullyInside: info.nFullyInside, nUi: info.nUi,
    afterShot: { text: after.more.text, N: NAfter, nFullyOut: after.nFullyOut, retried: retried, delta: NAfter - N },
    frameSig: s.sig,
    hiddenCards: info.cards.filter((c) => c.fullyOut).map((c) => ({ i: c.i, name: c.name, rect: c.r })),
    expect: 'APK v28 998×448 CSS/DPR3：只开标准牌堆 + 8p + 单将，人类主公第一步 11 张候选（' + info.candidates.join('/') + '），#select-more 可见且文字「↓ 还有 ' + N + ' 张」，与当前滚动位置完全不可见的 ' + info.nFullyOut + ' 张一致（另有 ' + info.nPartial + ' 张被滚动框裁掉一部分，不计入 N）'
  };
  shotExpect(s.file, result.scenes.f2.expect);
  console.log('APK12_F2_OK', JSON.stringify({ cards: info.cardCount, more: info.more.text, N: N, fullyOut: info.nFullyOut, partial: info.nPartial, fullyInside: info.nFullyInside, scrollTop: info.scroll.top, afterText: after.more.text, afterFully: after.nFullyOut, retried: retried }));
}

/* ---------- f6：真实【据守】翻面座位的 6/6 体力对比度 ---------- */
async function sceneF6(ctx) {
  const { ev, waitFor, waitIdle, settleScreen, shotVerified, shotExpect, rect, DPR } = ctx;
  await ev("location.href='?nofx=1&demo=1&freeze=play&mode=5p&seed=3&speed=0&dual=1&t='+Date.now()", false);
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.started)", 60000, '5p 演示开局');
  await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='play'&&q.player&&q.player.isHuman)})()", 90000, '人类出牌冻结态');
  const setup = await ev(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const s=SGS_UI._state(), g=s.game;
    if(!g.dualMode) return {ok:false,why:'不是双将模式（设置未复位？）'};
    const target=g.players.filter(function(x){return !x.isHuman&&x.alive&&(x.skills||[]).indexOf('jushou')>=0&&!x.flipped;})[0];
    if(!target) return {ok:false,why:'没有真正拥有【据守】的存活 AI 座位',seats:g.players.map(function(p){return {seat:p.seat,gen:p.general&&p.general.name,skills:p.skills};})};
    const before={seat:target.seat,name:(target.general&&target.general.name)+' / '+(target.secondGeneral&&target.secondGeneral.name),skills:target.skills.slice(),hp:target.hp,maxHp:target.maxHp,flipped:!!target.flipped};
    const oa=g.ask,oo=g.askOption;
    g.ask=async()=>null;
    g.askOption=async(_p,t)=>(/据守/.test(String(t||''))?'yes':null);
    let err=null;
    try{ await Promise.race([g.skillEndPhase(target), new Promise(function(_,rej){setTimeout(function(){rej(new Error('【据守】结算超时 8s'));},8000);})]); }
    catch(e){ err=String(e&&e.message||e); }
    finally{ g.ask=oa; g.askOption=oo; }
    if(err) return {ok:false,why:'结束阶段结算失败：'+err};
    if(!target.flipped) return {ok:false,why:'【据守】没有把 p.flipped 置真'};
    g.setPaused(true); g.phase='play'; g.currentSeat=g.humanSeat; SGS_UI.render(g);
    await sleep(250);
    return {ok:true,seat:target.seat,before:before,flipped:!!target.flipped,hp:target.hp,maxHp:target.maxHp,
      name:(target.general&&target.general.name)+' / '+(target.secondGeneral&&target.secondGeneral.name),
      hasJushou:(target.skills||[]).indexOf('jushou')>=0,dual:!!target.secondGeneral};
  })()`, true);
  if (!setup || !setup.ok) throw new Error('F6 翻面夹具失败：' + JSON.stringify(setup));
  console.log('APK12_F6_SETUP', JSON.stringify(setup));

  let idle = await waitIdle(10000);
  if (!idle.idle) { await sleep(1200); idle = await waitIdle(8000); }
  if (!idle.idle) throw new Error('F6 截图前未空闲，残留：' + JSON.stringify(idle.residue));
  const vp = await settleScreen('screen-game');

  const PROBE = `function(seat){
    var g=SGS_UI._state().game;
    var root=document.querySelector('#seats .seat[data-seat="'+seat+'"]');
    if(!root) return {exists:false};
    var art=root.querySelector('.seat-art'), name=root.querySelector('.seat-name'), sub=name?name.querySelector('.seat-sub-name'):null;
    var img=art?art.querySelector('img'):null;
    var cs=art?getComputedStyle(art,'::after'):null;
    var hpEl=root.querySelector('.seat-hp'), num=root.querySelector('.seat-hp .hp-num');
    var p=g.players.filter(function(x){return String(x.seat)===String(seat);})[0];
    var R=function(el){if(!el)return null;var r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};};
    var colors=[];
    if(num){var c=getComputedStyle(num);var rgb=(String(c.color).match(/\\d+/g)||[]).slice(0,3).map(Number);if(rgb.length===3)colors.push({role:'hp',textColor:c.color,rgb:rgb});}
    var nr=R(name), hr=R(hpEl), nr2=R(num);
    var hpCenter=hr?document.elementFromPoint((hr.l+hr.r)/2,(hr.t+hr.b)/2):null;
    return {exists:true,seat:Number(seat),flipped:root.classList.contains('is-flipped'),playerFlipped:p?!!p.flipped:null,
      cls:String(root.className),name:name?String(name.textContent||'').trim():'',
      imgVisibility:img?getComputedStyle(img).visibility:null,afterBg:cs?String(cs.backgroundImage):null,
      nameRect:nr,artRect:R(art),hpRect:hr,hpNumRect:nr2,
      hpText:num?String(num.textContent||'').trim():null,
      hpNumColor:num?getComputedStyle(num).color:null,
      hpBg:hpEl?getComputedStyle(hpEl).backgroundColor:null,
      hpHitSelf:!!(hpCenter&&hpEl&&(hpCenter===hpEl||hpEl.contains(hpCenter))),
      hpTextClipped:hpEl?hpEl.scrollWidth>hpEl.clientWidth+1||hpEl.scrollHeight>hpEl.clientHeight+1:null,
      colors:colors};
  }`;
  const probe = (seat) => ev('(' + PROBE + ')(' + JSON.stringify(seat) + ')');
  let dom = await probe(setup.seat);
  if (!dom || !dom.exists) throw new Error('F6 找不到座位 DOM：' + JSON.stringify(dom));
  if (!dom.flipped) throw new Error('F6 座位未翻面（.seat 无 is-flipped）：' + dom.cls);
  if (dom.playerFlipped !== true) throw new Error('F6 引擎 p.flipped 不是 true');
  if (!/fanmian_card/.test(String(dom.afterBg || ''))) throw new Error('F6 牌背伪元素不可见：' + dom.afterBg);
  if (dom.imgVisibility !== 'hidden') throw new Error('F6 翻面时立绘未隐藏：' + dom.imgVisibility);
  if (dom.hpText !== '6/6') throw new Error('F6 体力块不是 6/6：' + JSON.stringify(dom.hpText));
  if (!dom.hpRect || !(dom.hpRect.w > 1 && dom.hpRect.h > 1)) throw new Error('F6 体力块矩形为空：' + JSON.stringify(dom.hpRect));
  if (!dom.colors || !dom.colors.length) throw new Error('F6 体力文字色为空，无法算对比度');
  if (!dom.hpHitSelf) throw new Error('F6 体力块被遮挡，中心命中不是自己：' + JSON.stringify(dom.hpRect));

  const rects = [rect(dom.artRect, 'flip-art'), rect(dom.hpRect, 'hp-6-6')];
  if (dom.nameRect) rects.push(rect(dom.nameRect, 'seat-name'));
  const s = await shotVerified('f6_flip_hp', rects, 'game');

  // 截图后复验：翻面状态与体力文字与证据帧一致
  const after = await probe(setup.seat);
  if (!after.flipped) throw new Error('F6 截图后座位已不翻面，证据帧状态不一致');
  if (after.hpText !== dom.hpText) throw new Error('F6 截图后体力文字变化：' + dom.hpText + ' → ' + after.hpText);

  // 截图像素：牌背浅色古纸 + 体力块背景中位色 vs DOM 文字色的 WCAG 对比度
  // 注意：Python 侧只收物理像素，DOM 矩形是 CSS 像素，必须先乘 DPR。
  const phys = (r) => [Math.round(r.l * DPR), Math.round(r.t * DPR), Math.round(r.r * DPR), Math.round(r.b * DPR)];
  const cb = cardBackStats(s.file, [Math.round(dom.artRect.l * DPR), Math.round(dom.artRect.t * DPR), Math.round(dom.artRect.r * DPR), Math.round(Math.min(dom.artRect.b, dom.hpRect.t - 1) * DPR)], DPR);
  if (cb.error) throw new Error('F6 牌背像素统计失败：' + JSON.stringify(cb));
  if (!(cb.lum >= 0.45)) throw new Error('F6 立绘区不是浅色古纸（亮度 ' + cb.lum + '，应 ≥0.45）');
  if (!(cb.fracLight >= 0.55)) throw new Error('F6 牌背区亮像素占比不足：' + cb.fracLight);
  if (!(cb.median[0] - cb.median[2] >= 15)) throw new Error('F6 牌背区不是暖色古纸：' + JSON.stringify(cb.median));
  const cj = hpContrast(s.file, phys(dom.hpRect), DPR, dom.colors);
  if (!cj || cj.error) throw new Error('F6 对比度计算失败：' + JSON.stringify(cj));
  const c = cj.colors[0];
  if (typeof c.contrast !== 'number' || !isFinite(c.contrast)) throw new Error('F6 对比度不是有限数字：' + JSON.stringify(c));
  if (c.contrast < 4.5) throw new Error('F6 体力文字对比度不足 4.5:1（整矩形中位色 ' + c.contrast + ':1，bg=' + JSON.stringify(cj.bgMedian) + '）');
  if (c.contrastDarkHalf < 4.5) throw new Error('F6 体力文字对比度不足 4.5:1（排除文字像素后 ' + c.contrastDarkHalf + ':1）');
  if (!(c.textPixels >= 30)) throw new Error('F6 体力块里文字色像素过少（' + c.textPixels + '），字形可能没画出来：' + JSON.stringify(c));

  result.scenes.f6 = {
    shot: s.rel, rects: s.rects, seed: 3, mode: '5p', dual: true, viewport: vp.w + 'x' + vp.h, dpr: DPR, frameSig: s.sig,
    seat: setup.seat, name: setup.name, before: setup.before, hasJushou: setup.hasJushou,
    dom: { cls: dom.cls, flipped: dom.flipped, playerFlipped: dom.playerFlipped, imgVisibility: dom.imgVisibility, afterBg: dom.afterBg, hpText: dom.hpText, hpNumColor: dom.hpNumColor, hpBg: dom.hpBg, hpRect: dom.hpRect },
    cardBack: cb, contrast: cj,
    contrastMain: c.contrast, contrastDarkHalf: c.contrastDarkHalf, textPixels: c.textPixels, hpTextClipped: dom.hpTextClipped,
    expect: 'APK v28 998×448 CSS/DPR3：5p 双将 seed 3 座位 ' + setup.seat + '（' + setup.name + '）由真实【据守】翻面，体力块「' + dom.hpText + '」，文字色 ' + dom.hpNumColor + '，截图像素背景中位色 ' + JSON.stringify(cj.bgMedian) + ' → WCAG ' + c.contrast + ':1（≥4.5:1）'
  };
  shotExpect(s.file, result.scenes.f6.expect);
  console.log('APK12_F6_OK', JSON.stringify({ seat: setup.seat, hp: dom.hpText, color: dom.hpNumColor, bg: cj.bgMedian, contrast: c.contrast, darkHalf: c.contrastDarkHalf, cardBack: cb }));
}

/* ---------- 启动模拟器（没有设备时；无窗口/无快照，与任务口径一致） ---------- */
async function startEmulator() {
  const emuBin = process.env.EMULATOR || path.join(os.homedir(), 'Library', 'Android', 'sdk', 'emulator', 'emulator');
  const avd = process.env.AVD || 'Pixel_9_Pro_XL';
  const log = path.join(TMP, 'emulator.log');
  const fd = fs.openSync(log, 'a');
  const child = spawn(emuBin, ['-avd', avd, '-no-window', '-no-snapshot', '-no-audio'], { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  console.log('APK12_EMULATOR_START', avd, 'pid=' + child.pid, 'log=' + path.relative(ROOT, log));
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
  console.log('APK12_EMULATOR_READY', JSON.stringify({ devices: adb('devices').replace(/\s+$/, '') }));
}

/* ---------- 关闭模拟器并留原文 ---------- */
function closeEmulator() {
  const lines = [];
  const rec = (cmd, args, r) => {
    lines.push('$ ' + cmd + ' ' + args.join(' '));
    const body = (r.out || '') + (r.err || '');
    lines.push(body.replace(/\s+$/, '') || '(no output)');
    lines.push('(exit code ' + r.code + ')');
    lines.push('');
  };
  try {
    const dev = runCmd(apk.ADB, ['devices']);
    const serial = (dev.out.split('\n').filter((l) => /^emulator-\d+\s+device/.test(l))[0] || '').trim().split(/\s+/)[0] || 'emulator-5554';
    rec(apk.ADB, ['-s', serial, 'emu', 'kill'], runCmd(apk.ADB, ['-s', serial, 'emu', 'kill']));
    for (let i = 0; i < 60; i++) {
      const d = runCmd(apk.ADB, ['devices']);
      if (!/emulator-\d+\s+device/.test(d.out)) break;
      execFileSync('sleep', ['1']);
    }
    rec(apk.ADB, ['devices'], runCmd(apk.ADB, ['devices']));
    rec('pgrep', ['-fl', 'qemu-system'], runCmd('pgrep', ['-fl', 'qemu-system']));
  } catch (e) {
    lines.push('CLOSE_ERROR ' + String((e && e.message) || e));
  }
  fs.writeFileSync(path.join(TMP, 'close.txt'), lines.join('\n'));
  console.log('APK12_CLOSE\n' + lines.join('\n'));
}

/* ---------- main ---------- */
(async () => {
  let failure = null;
  try {
    const d0 = runCmd(apk.ADB, ['devices']);
    if (!/emulator-\d+\s+device/.test(d0.out)) await startEmulator();
    console.log('APK12_DEVICE', JSON.stringify({ devices: adb('devices').replace(/\s+$/, ''), wm: adb('shell', 'wm', 'size').replace(/\s+$/, ''), density: adb('shell', 'wm', 'density').replace(/\s+$/, '') }));
    const ctx = await bootApp();
    // 版本号必须在安装/启动之后读，否则读到的是上一版：复核12 补丁曾因此把 v28 记成 v27。
    const ver = runCmd(apk.ADB, ['shell', 'dumpsys', 'package', PKG]);
    const vm = /versionCode=(\d+)/.exec(ver.out);
    result.versionCode = vm ? Number(vm[1]) : null;
    console.log('APK12_VIEW', JSON.stringify({ viewport: ctx.viewport, dpr: ctx.DPR }));
    if (WANT('f1')) await sceneF1(ctx);
    if (WANT('f2')) await sceneF2(ctx);
    if (WANT('f6')) await sceneF6(ctx);
    try { WS_REF.close(); } catch (e) { /* ignore */ }
    result.finishedAt = new Date().toISOString();
    result.ok = true;
    fs.writeFileSync(path.join(TMP, 'index.json'), JSON.stringify(result, null, 1));
    fs.writeFileSync(path.join(OUT, PREFIX + 'index.json'), JSON.stringify(result, null, 1));
    console.log('APK12_INDEX', path.relative(ROOT, path.join(TMP, 'index.json')));
  } catch (e) {
    failure = e;
    result.ok = false;
    result.error = String((e && e.stack) || e);
    try { fs.writeFileSync(path.join(TMP, 'index.json'), JSON.stringify(result, null, 1)); } catch (e2) { /* ignore */ }
    try { if (WS_REF) WS_REF.close(); } catch (e2) { /* ignore */ }
    console.error('APK12_FAIL', String((e && e.stack) || e));
  } finally {
    if (!SKIP_CLOSE) closeEmulator();
  }
  if (failure) process.exitCode = 1;
  else console.log('APK12_OK');
})();
