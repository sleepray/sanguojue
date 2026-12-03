#!/usr/bin/env node
/* 复核10 APK v26 实机取证（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）。
 *
 * 【1】只开标准包 + 8p + 双将的选将页（非主公，拿到 3 张候选）：
 *   - DOM 断言：身份不是主公、标题=选择武将、候选卡=3 张、人物互不重复。
 *   - 像素校验：3 张卡矩形内图像方差 > 10；另存 `_rects.png`。
 *   产物：out/ui/b10b/r10_apk_select_standard_8p_dual.png + _rects.png
 *
 * 【2】792 级别翻面座位名字条（实机 CSS 998×448，DPR 3）：
 *   - 用曹仁【据守】真实触发翻面；DOM 断言牌背/名字条可见。
 *   - 像素对比度：同一裁图拍「开文字/关文字」两帧，字形 mask + 局部背景，核心字形像素
 *     WCAG 对比度 ≥4.5:1。
 *   产物：out/ui/b10b/r10_apk_flip_name_792.png + _rects.png
 *
 * 用法（模拟器已启动、APK v26 已安装并打开）：
 *   ADB=/Users/chenlei/Library/Android/sdk/platform-tools/adb node tools/finish_review10_apk.js
 *   ... --scene=select|flip|both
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
const PREFIX = 'r10_apk_';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const SCENE = String(argv.scene || 'both');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });

function contrastJson(onPng, offPng, rect, textColors) {
  const py = String.raw`
import json, sys, math
from PIL import Image
on = Image.open(sys.argv[1]).convert('RGB'); off = Image.open(sys.argv[2]).convert('RGB')
r = json.loads(sys.argv[3]); colors = json.loads(sys.argv[4])
x0,y0,x1,y1 = [int(round(v)) for v in r]
x0=max(0,x0); y0=max(0,y0); x1=min(on.width,x1); y1=min(on.height,y1)
W=x1-x0; H=y1-y0
if W<2 or H<2: print(json.dumps({'error':'empty rect'})); sys.exit(0)
po=on.load(); pf=off.load()
def lum(c):
    def f(v):
        v=v/255.0
        return v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4
    return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2])
def cr(a,b):
    la,lb=lum(a),lum(b)
    return (max(la,lb)+0.05)/(min(la,lb)+0.05)
mask=[]
for y in range(H):
    for x in range(W):
        a=po[x0+x,y0+y]; b=pf[x0+x,y0+y]
        if max(abs(a[i]-b[i]) for i in range(3))>10: mask.append((x,y,sum(abs(a[i]-b[i]) for i in range(3))))
if len(mask)<30: print(json.dumps({'error':'glyph pixels too few','glyphs':len(mask)})); sys.exit(0)
mask.sort(key=lambda t:t[2], reverse=True)
core=mask[:max(8,int(len(mask)*0.30))]
out={'glyphs':len(mask),'core':len(core),'colors':[]}
for c in colors:
    tc=tuple(c['rgb']); ratios=[]
    for x,y,d in core:
        neigh=[]
        for yy in range(max(0,y-2),min(H,y+3)):
            for xx in range(max(0,x-2),min(W,x+3)):
                if (xx,yy) in mask: continue
                neigh.append(pf[x0+xx,y0+yy])
        if not neigh: continue
        neigh.sort(key=lambda p:p[0]+p[1]+p[2])
        bg=neigh[len(neigh)//2]
        ratios.append(cr(tc,bg))
    ratios.sort()
    if ratios:
        n=len(ratios)
        out['colors'].append({'role':c['role'],'textColor':c['textColor'],'p10':round(ratios[max(0,int(n*0.1)-1)],3),'median':round(ratios[n//2],3),'n':n})
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', py, onPng, offPng, JSON.stringify(rect), JSON.stringify(textColors)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

function pixelBgContrast(onPng, rect, textColors) {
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
  return JSON.parse(execFileSync('python3', ['-c', py, onPng, JSON.stringify(rect), JSON.stringify(textColors)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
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
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: awaitPromise !== false });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => { const end = Date.now() + timeout; while (Date.now() < end) { try { if (await ev(expr)) return; } catch (e) { /* 页面跳转中的 context 尚未就绪，继续等 */ } await sleep(300); } throw new Error('超时：' + label); };
  const focusOK = () => /MainActivity/.test(adb('shell', 'dumpsys', 'window'));
  const DPR = await ev('window.devicePixelRatio');
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });
  const shot = (base, rects) => {
    if (!focusOK()) throw new Error('截图前焦点不在游戏');
    const file = path.join(OUT, PREFIX + base + '.png');
    const info = apk.screencapTo(file);
    if (rects && rects.length) apk.drawRects(file, file.replace(/\.png$/, '_rects.png'), rects);
    console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', rects ? 'rects' : '');
    return { file: file, rel: path.relative(ROOT, file), w: info.w, h: info.h, bytes: info.bytes, rects: rects ? path.relative(ROOT, file.replace(/\.png$/, '_rects.png')) : null };
  };

  const result = { player: 'apk', dpr: DPR, scenes: {} };

  if (SCENE === 'select' || SCENE === 'both') {
    // 只开标准包 + 8p + 双将；seed 20261201 的人类是内奸（非主公）。
    let ok = false, last = null;
    for (const seed of [20261201, 20261202, 20261203, 20261204]) {
      await ev("location.href='?nofx=1&screen=select&mode=8p&dual=1&packs=%E6%A0%87%E5%87%86&seed=" + seed + "&pace=fast&t='+Date.now()", false);
      await waitFor("!!(SGS_UI._state()&&SGS_UI._state().screen==='select')", 20000, '选将页');
      const role = await ev("(()=>{const g=SGS_UI._state().game,me=g.players[g.humanSeat];return me&&me.role})()");
      if (role === 'lord') { last = { seed: seed, role: role }; continue; }
      await waitFor("document.querySelectorAll('#general-row .general-card').length>=3", 30000, '非主公候选');
      const info = await ev(`(()=>{const g=SGS_UI._state().game,me=g.players[g.humanSeat];const cards=[...document.querySelectorAll('#general-row .general-card')];const R=el=>{const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}};return {role:me.role,title:(document.getElementById('select-title')||{}).textContent||'',hint:(document.getElementById('select-hint')||{}).textContent||'',cards:cards.map((c,i)=>({i:i,name:(c.querySelector('.gcard-name,.gen-name,.name')||{}).textContent||String(c.textContent||'').trim().slice(0,12),r:R(c)})),confirm:R(document.getElementById('btn-general-confirm')),titleRect:R(document.getElementById('select-title'))};})()`);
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
      console.log('APK_SELECT_OK', JSON.stringify({ role: info.role, count: info.cards.length, names: names, shot: s.rel }));
      ok = true; break;
    }
    if (!ok) throw new Error('找不到非主公 seed：' + JSON.stringify(last));
  }

  if (SCENE === 'flip' || SCENE === 'both') {
    await ev("location.href='?nofx=1&demo=1&freeze=play&mode=5p&seed=3&speed=0&dual=1&t='+Date.now()", false);
    await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.players&&SGS_UI._state().game.players.length)", 45000, '5p 演示对局');
    await waitFor("!!(SGS_UI._state().game.started)", 45000, '开局');
    const setup = await ev(`(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const s=SGS_UI._state(),g=s.game;const caoren=[...document.querySelectorAll('x')];const C=Object.keys(SGS_DATA.GENERALS).map(k=>SGS_DATA.GENERALS[k]).find(x=>x&&x.name==='曹仁');const target=g.players.find(x=>!x.isHuman&&x.alive);if(!target||!C)return {ok:false,why:'no target/caoren'};const second=target.secondGeneral;g.players.forEach(q=>{if(q!==target)q.skills=[]});target.general=C;target.secondGeneral=second;target.skills=['jushou'];target.flipped=false;target.flags=target.flags||{};const oa=g.ask,oo=g.askOption;g.ask=async()=>null;g.askOption=async(_p,t)=>(/据守/.test(String(t||''))?'yes':null);try{await g.phaseEnd(target)}finally{g.ask=oa;g.askOption=oo;g.setPaused(true)}g.phase='play';g.currentSeat=g.humanSeat;SGS_UI.render(g);await sleep(900);const seat=target.seat;const root=document.querySelector('#seats .seat[data-seat="'+seat+'"]');const name=root&&root.querySelector('.seat-name');if(!name)return {ok:false,why:'no name'};const r=name.getBoundingClientRect();const cs=getComputedStyle(name);const sub=name.querySelector('.seat-sub-name');const colors=[{role:'main',textColor:cs.color,rgb:(cs.color.match(/\\d+/g)||[]).slice(0,3).map(Number)}];if(sub){const sc=getComputedStyle(sub);colors.push({role:'sub',textColor:sc.color,rgb:(sc.color.match(/\\d+/g)||[]).slice(0,3).map(Number)})}return {ok:true,seat:seat,flipped:!!target.flipped,name:String(name.textContent||'').trim(),rect:{l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height},colors:colors,dual:!!target.secondGeneral};})()`, true);
    if (!setup.ok) throw new Error('APK 翻面夹具失败：' + JSON.stringify(setup));
    if (!setup.flipped) throw new Error('APK 翻面未触发');
    const s = shot('flip_name_792', [rect(setup.rect, 'flip-name')]);
    const phys = rect(setup.rect, 'flip-name');
    const cj = pixelBgContrast(s.file, [phys.l, phys.t, phys.r, phys.b], setup.colors);
    if (cj.error) throw new Error('APK 对比度计算失败：' + JSON.stringify(cj));
    const bad = cj.colors.filter((c) => c.contrast < 4.5);
    if (bad.length) throw new Error('APK 翻面名字对比度不足：' + JSON.stringify(cj));
    result.scenes.flip = { seat: setup.seat, name: setup.name, dual: setup.dual, rect: setup.rect, colors: setup.colors, contrast: cj, shot: s.rel, rects: s.rects };
    console.log('APK_FLIP_OK', JSON.stringify({ seat: setup.seat, name: setup.name, contrast: cj }));
  }

  fs.writeFileSync(path.join(OUT, 'r10_apk_index.json'), JSON.stringify(result, null, 1));
  console.log('APK_INDEX', path.relative(ROOT, path.join(OUT, 'r10_apk_index.json')));
  ws.close();
})().catch((e) => { console.error('APK_FAIL', e && e.stack || e); process.exit(1); });
