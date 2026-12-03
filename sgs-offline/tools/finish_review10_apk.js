#!/usr/bin/env node
/* 复核10 APK v26 实机取证（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）。
 *
 * 【1】只开标准包 + 8p + 双将的选将页（非主公，拿到 3 张候选）：
 *   - DOM 断言：身份不是主公、标题=选择武将、候选卡=3 张、人物互不重复。
 *   - 像素校验：3 张卡矩形内图像方差 > 10；另存 `_rects.png`。
 *   产物：out/ui/b10b/r10_apk_select_standard_8p_dual.png + _rects.png
 *
 * 【2】792 级别翻面座位名字条（实机 CSS 998×448，DPR 3）：
 *   - 先等**真实冻结态**（pending.req.type==='play' 且 req.player.isHuman、顶栏含「轮到你出牌」）。
 *     复核10 的旧脚本只等 game.started 就在 AI 回合里动手，翻面随后被回合开始清掉，
 *     截到的是一张没有任何翻面座位的普通对局（复核11 Q1 返工根因）。
 *   - 夹具不替换武将：找**本来就在技能表里拥有【据守】的存活 AI 座位**（seed 3 / 5p 双将
 *     为座位 3「孙权/曹仁」），调用该武将自己的结束阶段技能入口 `g.skillEndPhase(p)`，
 *     由 skills.js 的真实【据守】代码置 `p.flipped = true`；不直接写 `p.flipped`。
 *   - 截图前等技能横幅（「孙权 发动【据守】」）/阶段大字/飞行牌/toast 退场
 *     （与 tools/layout_check.js 的 IDLE_SELECTORS 同口径），不拿带横幅的帧当证据。
 *   - 截图前 DOM 断言：`.seat.is-flipped`、引擎 `p.flipped`、`.seat-art::after` 的
 *     background-image 含 fanmian_card、立绘 img `visibility:hidden`、名字条非空且文字色非空。
 *   - 截图后再断言一次（座位仍翻面、名字未变），防「断言后到截图之间被重绘」。
 *   - 截图像素断言：座位立绘区（排除名字条）的中位色必须是浅色古纸牌背
 *     （亮度 ≥0.45、亮像素占比 ≥0.55、暖色 r-b ≥15），证明**这一帧**真的拍到牌背。
 *   - 对比度：名字条矩形裁图的背景中位色 + DOM 文字本色算 WCAG，必须是有限数字且 ≥4.5；
 *     为空 / 非数字 / 不足一律非 0 退出。
 *   产物：out/ui/b10b/r10_apk_flip_name_792.png + _rects.png
 *
 * 对照组（预期失败，证据与日志写 out/tmp/q1/，不覆盖正式证据）：
 *   --control=unflipped  夹具照样造出真翻面，但把取证目标换成另一个**未翻面**座位 →
 *                        必须报「座位未翻面」并非 0 退出。
 *   --control=nocontrast 正常取证，但注入空文字色 → 必须报「对比度为空」并非 0 退出。
 *
 * 用法（模拟器已启动、APK v26 已安装并打开）：
 *   ADB=~/Library/Android/sdk/platform-tools/adb node tools/finish_review10_apk.js
 *   ... --scene=select|flip|both
 *   ... --control=unflipped|nocontrast
 */
'use strict';
process.env.ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const TMP = path.join(ROOT, 'out', 'tmp', 'q1');
const PREFIX = 'r10_apk_';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const SCENE = String(argv.scene || 'both');
const CONTROL = argv.control == null ? null : String(argv.control);
if (CONTROL && ['unflipped', 'nocontrast'].indexOf(CONTROL) < 0) throw new Error('未知 --control=' + CONTROL + '（只支持 unflipped / nocontrast）');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

/* 对照组取证：把「走到了哪一步、看到了什么」落盘，失败时也留得下。 */
const controlFacts = { mode: CONTROL, startedAt: new Date().toISOString(), steps: [] };
let WS_REF = null; // 失败时先关 CDP 连接，让 stdout 正常 flush 后再以非 0 退出（process.exit 会截断管道缓冲）
function controlStep(name, data) {
  if (!CONTROL) return;
  controlFacts.steps.push({ step: name, at: new Date().toISOString(), data: data });
  fs.writeFileSync(path.join(TMP, 'control_' + CONTROL + '.json'), JSON.stringify(controlFacts, null, 1));
}

function pixelBgContrast(png, rect, textColors) {
  const py = String.raw`
import json, sys
from PIL import Image
img = Image.open(sys.argv[1]).convert('RGB')
r = json.loads(sys.argv[2]); colors = json.loads(sys.argv[3])
x0,y0,x1,y1 = [int(round(v)) for v in r]
x0=max(0,x0); y0=max(0,y0); x1=min(img.width,x1); y1=min(img.height,y1)
crop = img.crop((x0,y0,x1,y1))
px = list(crop.getdata())
if not px: print(json.dumps({'error':'empty rect'})); sys.exit(0)
def lum(c):
    def f(v):
        v=v/255.0
        return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
def cr(a,b):
    la,lb=lum(a),lum(b)
    return (max(la,lb)+0.05)/(min(la,lb)+0.05)
# 背景取裁剪区中位色：14px 楷体文字占少数，中位色即名字条深色底。
bg = tuple(sorted(p[i] for p in px)[len(px)//2] for i in range(3))
out={'bgMedian':list(bg),'pixels':len(px),'colors':[]}
for c in colors:
    tc=tuple(c['rgb'])
    out['colors'].append({'role':c['role'],'textColor':c['textColor'],'contrast':round(cr(tc,bg),3)})
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rect), JSON.stringify(textColors)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

/* 牌背像素证据：座位立绘区中位色必须是官方「翻面」古纸（浅色暖调），立绘不是。 */
function cardBackStats(png, rect) {
  const py = String.raw`
import json, sys
from PIL import Image
img = Image.open(sys.argv[1]).convert('RGB')
r = json.loads(sys.argv[2])
x0,y0,x1,y1 = [int(round(v)) for v in r]
x0=max(0,x0); y0=max(0,y0); x1=min(img.width,x1); y1=min(img.height,y1)
crop = img.crop((x0,y0,x1,y1))
px = list(crop.getdata())
if not px: print(json.dumps({'error':'empty rect'})); sys.exit(0)
def lum(c):
    def f(v):
        v=v/255.0
        return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
med = tuple(sorted(p[i] for p in px)[len(px)//2] for i in range(3))
light = sum(1 for p in px if lum(p) > 0.4)
print(json.dumps({'median':list(med),'lum':round(lum(med),3),'pixels':len(px),'fracLight':round(light/len(px),3)}))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rect)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

function cardVariance(png, rects) {
  const py = String.raw`
import json, sys
from PIL import Image, ImageStat
img=Image.open(sys.argv[1]).convert('RGB')
out=[]
for r in json.loads(sys.argv[2]):
    box=(int(r['l']),int(r['t']),int(r['r']),int(r['b']))
    st=ImageStat.Stat(img.crop(box))
    out.append({'label':r.get('label',''),'stddev':[round(x,2) for x in st.stddev]})
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, png, JSON.stringify(rects)], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
}

/* 座位探针：一次取回断言需要的全部 DOM 事实（翻面类名、牌背伪元素、名字条矩形与文字色）。 */
const PROBE_FN = `function(seat){
  var s = SGS_UI._state(), g = s.game;
  var root = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
  if (!root) return { exists: false, seat: seat };
  var art = root.querySelector('.seat-art');
  var name = root.querySelector('.seat-name');
  var sub = name ? name.querySelector('.seat-sub-name') : null;
  var img = art ? art.querySelector('img') : null;
  var cs = art ? getComputedStyle(art, '::after') : null;
  var nr = name ? name.getBoundingClientRect() : null;
  var ar = art ? art.getBoundingClientRect() : null;
  var p = g.players.filter(function (x) { return String(x.seat) === String(seat); })[0];
  var colors = [];
  function push(el, role) {
    if (!el) return;
    var c = getComputedStyle(el);
    var rgb = (String(c.color).match(/\\d+/g) || []).slice(0, 3).map(Number);
    if (rgb.length === 3) colors.push({ role: role, textColor: c.color, rgb: rgb });
  }
  push(name, 'main');
  push(sub, 'sub');
  return {
    exists: true,
    seat: Number(seat),
    flipped: root.classList.contains('is-flipped'),
    playerFlipped: p ? !!p.flipped : null,
    name: name ? String(name.textContent || '').trim() : '',
    cls: String(root.className),
    imgVisibility: img ? getComputedStyle(img).visibility : null,
    afterContent: cs ? String(cs.content) : null,
    afterBg: cs ? String(cs.backgroundImage) : null,
    nameRect: nr ? { l: nr.left, t: nr.top, r: nr.right, b: nr.bottom, w: nr.width, h: nr.height } : null,
    artRect: ar ? { l: ar.left, t: ar.top, r: ar.right, b: ar.bottom, w: ar.width, h: ar.height } : null,
    colors: colors
  };
}`;

/* 截图前/后的翻面断言：座位未翻面、牌背伪元素缺失、立绘未隐藏、名字条为空都直接失败。 */
function assertFlipDom(d, tag) {
  if (!d || !d.exists) throw new Error(tag + '：座位不存在（' + JSON.stringify(d) + '）');
  if (!d.flipped) throw new Error(tag + '：座位未翻面（.seat 无 is-flipped，class=' + d.cls + '）');
  if (d.playerFlipped !== true) throw new Error(tag + '：引擎 p.flipped 不是 true');
  if (!/fanmian_card/.test(String(d.afterBg || ''))) throw new Error(tag + '：牌背伪元素不可见（::after background-image=' + d.afterBg + '）');
  if (d.imgVisibility !== 'hidden') throw new Error(tag + '：翻面时立绘未隐藏（img visibility=' + d.imgVisibility + '）');
  if (!d.name) throw new Error(tag + '：名字条为空');
  if (!d.colors || !d.colors.length) throw new Error(tag + '：名字条文字色为空，无法计算对比度');
}

/* 对比度断言：空 / 非数字 / 不足 4.5 一律失败（复核10 的 None:1 就是这么混过去的）。 */
function assertContrastNumbers(cj, tag) {
  if (!cj || cj.error) throw new Error(tag + '：对比度计算失败 ' + JSON.stringify(cj));
  if (!Array.isArray(cj.colors) || !cj.colors.length) throw new Error(tag + '：对比度为空（colors=[]），不允许 None:1');
  cj.colors.forEach((c) => {
    if (typeof c.contrast !== 'number' || !isFinite(c.contrast)) throw new Error(tag + '：对比度不是有限数字 ' + JSON.stringify(c));
    if (c.contrast < 4.5) throw new Error(tag + '：对比度不足 4.5:1（' + c.role + ' ' + c.contrast + ':1）');
  });
}

/* 牌背像素断言：这一帧的立绘区必须是浅色古纸牌背，否则说明截图没拍到翻面。 */
function assertCardBack(st, tag) {
  if (!st || st.error) throw new Error(tag + '：牌背像素统计失败 ' + JSON.stringify(st));
  if (!(st.lum >= 0.45)) throw new Error(tag + '：牌背区不是浅色古纸（亮度 ' + st.lum + '，应 ≥0.45）');
  if (!(st.fracLight >= 0.55)) throw new Error(tag + '：牌背区亮像素占比不足（' + st.fracLight + '，应 ≥0.55）');
  if (!(st.median[0] - st.median[2] >= 15)) throw new Error(tag + '：牌背区不是暖色古纸（中位色 ' + JSON.stringify(st.median) + '）');
}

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
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { try { if (await ev(expr)) return; } catch (e) { /* 页面跳转中的 context 尚未就绪，继续等 */ } await sleep(300); } throw new Error('超时：' + label); };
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
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const probeSeat = (seat) => ev('(' + PROBE_FN + ')(' + JSON.stringify(seat) + ')');
  const shot = (base, rects, dir) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const target = dir || OUT;
    fs.mkdirSync(target, { recursive: true });
    const file = path.join(target, PREFIX + base + '.png');
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null };
  };
  // gen_expect.py --extra-log 约定：外部取证截图必须自带 `[SHOT_EXPECT] <文件名> :: <文本>`，
  // 文本里的武将名从截图那一刻的 DOM 读，不手写。
  const shotExpect = (file, text) => console.log('[SHOT_EXPECT] ' + path.basename(file) + ' :: ' + text);

  const result = { player: 'apk', dpr: DPR, scenes: {} };

  if (SCENE === 'select' || SCENE === 'both') {
    // 只开标准包 + 8p + 双将；seed 20261201 的人类是内奸（非主公）。
    let ok = false, last = null;
    for (const seed of [20261201, 20261202, 20261203, 20261204]) {
      await ev("location.href='?nofx=1&screen=select&mode=8p&dual=1&packs=%E6%A0%87%E5%87%86&seed=" + seed + "&pace=fast&t='+Date.now()", false);
      await waitFor("!!(SGS_UI._state()&&SGS_UI._state().screen==='select')", 20000, '选将页');
      const role = await ev("(()=>{const g=SGS_UI._state().game,me=g.players[g.humanSeat];return me&&me.role})()");
      if (role === 'lord') { last = { seed: seed, role: role }; continue; }
      // 复核11 Q1：先等**人类自己的选将请求**挂起（chooseGeneral + isHuman），否则会拍到
      // 主公候选的瞬态帧，截图时已经回到「等待主公选将」。
      await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='chooseGeneral'&&q.player&&q.player.isHuman&&(q.candidates||[]).length>=3)})()", 60000, '人类选将请求');
      await waitFor("document.querySelectorAll('#general-row .general-card').length>=3", 30000, '非主公候选');
      // 立绘从 assets 解码有延迟：不等到 naturalWidth>0 就截图会拍到空白卡面（只剩文字，方差断言仍能过）。
      await waitFor("[...document.querySelectorAll('#general-row .general-card .gc-art img')].every(function(i){return i.complete&&i.naturalWidth>0})", 20000, '选将卡立绘加载');
      const info = await ev(`(()=>{const g=SGS_UI._state().game,me=g.players[g.humanSeat];const cards=[...document.querySelectorAll('#general-row .general-card')];const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};return {role:me.role,title:(document.getElementById('select-title')||{}).textContent||'',hint:(document.getElementById('select-hint')||{}).textContent||'',cards:cards.map((c,i)=>({i:i,name:(c.querySelector('.gc-name')||{}).textContent||String(c.textContent||'').trim().slice(0,12),r:R(c)})),confirm:R(document.getElementById('btn-general-confirm')),titleRect:R(document.getElementById('select-title'))};})()`);
      if (info.cards.length !== 3) throw new Error('APK 标准包 8p 双将非主公候选不是 3 张：' + info.cards.length);
      const names = info.cards.map((c) => c.name);
      if (new Set(names).size !== names.length) throw new Error('APK 候选人物重复：' + names.join('/'));
      const rects = info.cards.map((c, i) => rect(c.r, 'card' + (i + 1)));
      rects.push(rect(info.titleRect, 'title'));
      rects.push(rect(info.confirm, 'confirm'));
      const s = shot('select_standard_8p_dual', rects);
      const varis = cardVariance(s.file, info.cards.map((c, i) => Object.assign(rect(c.r, 'card' + (i + 1)))));
      if (varis.some((v) => Math.max.apply(null, v.stddev) <= 10)) throw new Error('APK 选将卡像素方差过低：' + JSON.stringify(varis));
      result.scenes.select = { seed: seed, role: info.role, title: info.title, hint: info.hint, cards: info.cards.map((c) => ({ name: c.name, rect: c.r })), shot: s.rel, rects: s.rects, variance: varis };
      shotExpect(s.file, '只开标准包 + 8p + 双将，非主公（' + info.role + '）拿到 ' + info.cards.length + ' 张候选（' + names.join('/') + '）；标题「' + info.title + '」；' + info.cards.length + ' 张卡矩形内图像方差均 >10');
      shotExpect(s.rects, '同帧叠框：' + info.cards.length + ' 张候选卡、标题、确定按钮矩形');
      console.log('APK_SELECT_OK', JSON.stringify({ role: info.role, count: info.cards.length, names: names, shot: s.rel }));
      ok = true; break;
    }
    if (!ok) throw new Error('找不到非主公 seed：' + JSON.stringify(last));
  }

  if (SCENE === 'flip' || SCENE === 'both') {
    await ev("location.href='?nofx=1&demo=1&freeze=play&mode=5p&seed=3&speed=0&dual=1&t='+Date.now()", false);
    await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.players&&SGS_UI._state().game.players.length)", 45000, '5p 演示对局');
    await waitFor("!!(SGS_UI._state().game.started)", 45000, '开局');
    // 复核11 Q1：必须等**真实冻结态**（人类出牌请求已挂起），否则翻面会在 AI 回合被清掉。
    await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='play'&&q.player&&q.player.isHuman&&/轮到你出牌/.test(String((document.querySelector('.topbar')||{}).textContent||'')))})()", 60000, '人类出牌冻结态');
    const seatsReady = await ev("document.querySelectorAll('#seats .seat').length");
    if (seatsReady < 4) throw new Error('牌桌座位数不足：' + seatsReady);
    controlStep('freeze', { seats: seatsReady, topbar: await ev("String((document.querySelector('.topbar')||{}).textContent||'').replace(/\\s+/g,' ').trim().slice(0,60)") });

    // 夹具：不替换武将，用**本来就有【据守】的存活 AI 座位**，调它自己的结束阶段技能入口。
    const setup = await ev(`(async()=>{
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      const g=SGS_UI._state().game;
      const target=g.players.filter(x=>!x.isHuman&&x.alive&&x.skills.indexOf('jushou')>=0&&!x.flipped)[0];
      if(!target)return {ok:false,why:'没有真正拥有【据守】的存活 AI 座位'};
      const before={seat:target.seat,name:(target.general&&target.general.name)+'/'+(target.secondGeneral&&target.secondGeneral.name),skills:target.skills.slice(),hp:target.hp,hand:target.hand.length,flipped:!!target.flipped};
      const oa=g.ask,oo=g.askOption;
      g.ask=async()=>null;
      g.askOption=async(_p,t)=>(/据守/.test(String(t||''))?'yes':null);
      let err=null;
      try{ await Promise.race([g.skillEndPhase(target), new Promise((_,rej)=>setTimeout(()=>rej(new Error('【据守】结算超时 8s')),8000))]); }
      catch(e){ err=String(e&&e.message||e); }
      finally{ g.ask=oa; g.askOption=oo; }
      if(err) return {ok:false,why:'结束阶段结算失败：'+err};
      if(!target.flipped) return {ok:false,why:'【据守】没有把 p.flipped 置真'};
      g.setPaused(true); g.phase='play'; g.currentSeat=g.humanSeat; SGS_UI.render(g);
      await sleep(200);
      return {ok:true,seat:target.seat,before:before,flipped:!!target.flipped,handAfter:target.hand.length,
        name:(target.general&&target.general.name)+'/'+(target.secondGeneral&&target.secondGeneral.name),
        hasJushou:target.skills.indexOf('jushou')>=0,dual:!!target.secondGeneral};
    })()`, true);
    if (!setup.ok) throw new Error('APK 翻面夹具失败：' + JSON.stringify(setup));
    controlStep('fixture', setup);
    console.log('APK_FLIP_SETUP', JSON.stringify(setup));

    // 对照组 unflipped：夹具已经造出真翻面，但故意把取证目标换成另一个未翻面座位。
    let targetSeat = setup.seat;
    if (CONTROL === 'unflipped') {
      const other = await ev("(()=>{const el=[...document.querySelectorAll('#seats .seat')].filter(e=>!e.classList.contains('is-flipped'))[0];return el?Number(el.dataset.seat):null;})()");
      if (other == null) throw new Error('对照组：找不到未翻面座位');
      targetSeat = other;
      controlStep('control-target', { flippedSeat: setup.seat, controlSeat: other });
    }

    // 等技能横幅（「孙权 发动【据守】」）与阶段大字退场；翻面状态本身不受影响。
    let idle = await waitIdle(8000);
    if (!idle.idle) { await sleep(1200); idle = await waitIdle(8000); }
    if (!idle.idle) throw new Error('截图前未空闲，残留：' + JSON.stringify(idle.residue));
    controlStep('idle', idle);
    let dom = await probeSeat(targetSeat);
    if (CONTROL === 'unflipped') {
      // 先留这一帧（未翻面座位）作对照证据，再走同一套断言——必须在这里失败。
      const cs = shot('flip_control_unflipped', [rect(dom.nameRect, 'control-name'), rect(dom.artRect, 'control-art')], TMP);
      controlStep('control-shot', { seat: targetSeat, shot: cs.rel, rects: cs.rects, dom: dom });
      console.log('CONTROL_UNFLIPPED_FRAME', JSON.stringify({ seat: targetSeat, shot: cs.rel, name: dom.name, flipped: dom.flipped }));
      assertFlipDom(dom, '对照组 unflipped');
      throw new Error('对照组 unflipped 未按预期失败：座位 ' + targetSeat + ' 竟然通过了翻面断言');
    }
    assertFlipDom(dom, '截图前');

    const shotDir = CONTROL === 'nocontrast' ? TMP : OUT;
    const base = CONTROL === 'nocontrast' ? 'flip_control_nocontrast' : 'flip_name_792';
    const s = shot(base, [rect(dom.nameRect, 'flip-name'), rect(dom.artRect, 'flip-art')], shotDir);

    // 截图后复验：断言状态与截图帧一致（防「断言后到截图之间被重绘」）。
    const domAfter = await probeSeat(targetSeat);
    if (CONTROL !== 'nocontrast') {
      if (!domAfter.flipped) throw new Error('截图后座位已不翻面：翻面状态与证据帧不一致');
      if (domAfter.name !== dom.name) throw new Error('截图后名字条变了：' + dom.name + ' → ' + domAfter.name);
    }

    // 牌背像素：立绘区（去掉名字条那一条）必须是浅色古纸。
    const artRect = { l: dom.artRect.l, t: dom.artRect.t, r: dom.artRect.r, b: Math.min(dom.artRect.b, dom.nameRect.t - 1) };
    const cb = cardBackStats(s.file, [Math.round(artRect.l * DPR), Math.round(artRect.t * DPR), Math.round(artRect.r * DPR), Math.round(artRect.b * DPR)]);
    assertCardBack(cb, '牌背像素');

    // 对比度：截图像素背景中位色 + DOM 文字本色；对照组 nocontrast 注入空文字色。
    const colors = CONTROL === 'nocontrast' ? [] : dom.colors;
    const cj = pixelBgContrast(s.file, [Math.round(dom.nameRect.l * DPR), Math.round(dom.nameRect.t * DPR), Math.round(dom.nameRect.r * DPR), Math.round(dom.nameRect.b * DPR)], colors);
    controlStep('contrast-input', { seat: targetSeat, colors: colors, rect: dom.nameRect });
    assertContrastNumbers(cj, CONTROL === 'nocontrast' ? '对照组 nocontrast' : '对比度');

    const expect = 'APK v26 998×448 CSS/DPR3：座位 ' + targetSeat + '（' + dom.name + '，曹仁【据守】真实触发翻面）牌背覆盖立绘，名字条深色底亮字，截图像素 WCAG ' +
      cj.colors.map((c) => c.role + ' ' + c.contrast + ':1').join(' / ') + '（≥4.5:1）';
    result.scenes.flip = {
      seat: targetSeat,
      name: dom.name,
      expect: expect,
      dual: setup.dual,
      hasJushou: setup.hasJushou,
      before: setup.before,
      handAfter: setup.handAfter,
      dom: { cls: dom.cls, flipped: dom.flipped, playerFlipped: dom.playerFlipped, imgVisibility: dom.imgVisibility, afterBg: dom.afterBg },
      rect: dom.nameRect,
      artRect: artRect,
      cardBack: cb,
      colors: dom.colors,
      contrast: cj,
      shot: s.rel,
      rects: s.rects
    };
    console.log('APK_FLIP_OK', JSON.stringify({ seat: targetSeat, name: dom.name, cardBack: cb, contrast: cj }));
    shotExpect(s.file, expect);
    shotExpect(s.rects, '同帧叠框：flip-art（牌背区）、flip-name（名字条）矩形');
  }

  if (CONTROL) {
    controlStep('done', { note: '对照组走到了正常收尾，说明该失败点没有失败' });
    throw new Error('对照组 ' + CONTROL + ' 未按预期失败');
  }
  fs.writeFileSync(path.join(OUT, 'r10_apk_index.json'), JSON.stringify(result, null, 1));
  console.log('APK_INDEX', path.relative(ROOT, path.join(OUT, 'r10_apk_index.json')));
  ws.close();
})().catch((e) => {
  const msg = String((e && e.stack) || e);
  console.error('APK_FAIL', msg);
  if (CONTROL) {
    controlFacts.failedAt = new Date().toISOString();
    controlFacts.error = String((e && e.message) || e);
    try { fs.writeFileSync(path.join(TMP, 'control_' + CONTROL + '.json'), JSON.stringify(controlFacts, null, 1)); } catch (e2) {}
    try { fs.writeFileSync(path.join(TMP, 'control_' + CONTROL + '_error.log'), msg + '\n'); } catch (e2) {}
  }
  try { if (WS_REF) WS_REF.close(); } catch (e2) {}
  process.exitCode = 1;
});
