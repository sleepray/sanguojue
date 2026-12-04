#!/usr/bin/env node
/* 复核10 U3：无懈 reveal 与五谷托盘 / 顶排座位共存时的实测定位 + 断言 + 截图。
 *
 * 场景（真实 UI 路径，不直接改 DOM）：8p 冻结演示 ?nofx=1&demo=1&freeze=play&mode=8p&seed=2026
 *   1) g.logs 推【五谷丰登】→ .wugu-tray.is-on
 *   2) 再推【无懈可击】→ .reveal-box.is-on（真实共存：js/cards.js resolveWugu() 先亮出、再逐目标 isNullified()）
 *
 * 断言（4 视口：1600×900 / 1280×800 / 997×448 / 792×323）：
 *   - reveal 矩形与**每个**座位的内容并集（座位 + 名字条 + 手牌数 + 体力 + 判定块 + 外挂装备栏）不相交；
 *     其中「顶排座位」= 座位下沿在托盘上沿以上的那些座位，逐个断言并给出间距；
 *   - reveal 矩形与托盘本身、托盘标题文字（.wugu-head b）、每张牌名文字（.wc-name）都不相交；
 *   - reveal 完整落在视口内。
 *   对照组（--stage=control）：注入复核9 V4 的原位置（桌面 bottom:calc(36%+100px)、手机 top:calc(100%-177px) /
 *   calc(46%+83px)，scale .85），1600×900 必须报 P1（压顶排座位）。
 *
 * 产物：out/ui/latest/r10_u3_after_wugu_wuxie_<vp>.jpg（4 张，--stage=before 时前缀 r10_u3_before_）
 *       out/ui/latest/r10_u3_index.json
 *
 * 用法：
 *   node tools/finish_review10_u3.js                     # 修复后 4 视口实测 + 截图
 *   node tools/finish_review10_u3.js --stage=before      # 改前/对照组（注入复核9 位置），必须 P1
 *   node tools/finish_review10_u3.js --vp=1600x900       # 单视口
 * 浏览器锁：脚本自己 mkdir out/.browser.lock（最多等 30 分钟），结束 rmdir。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const TMP = path.join(ROOT, 'out', 'tmp');
const LOCK = path.join(ROOT, 'out', '.browser.lock');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = String(process.env.QA_BASE || 'http://127.0.0.1:8899/');
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const STAGE = String(argv.stage || 'after');
if (['before', 'after', 'control', 'revealoff'].indexOf(STAGE) < 0) throw new Error('--stage 只能是 before / after / control / revealoff');
const VPS = [[1600, 900], [1280, 800], [997, 448], [792, 323]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });

async function acquireLock() {
  const end = Date.now() + 30 * 60 * 1000;
  let waited = 0;
  while (Date.now() < end) {
    try { fs.mkdirSync(LOCK); return { waitedMs: waited }; } catch (e) { /* 被占用 */ }
    waited += 5000;
    if (waited % 60000 === 0) console.log('[LOCK] 等待 out/.browser.lock …', waited / 1000, 's');
    await sleep(5000);
  }
  throw new Error('抢锁超时（30 分钟）');
}
function releaseLock() { try { fs.rmdirSync(LOCK); } catch (e) { /* ignore */ } }

/* 选将页兜底：demo 自动选将可能停在 screen-select（U1 选将流程改动后 #seats 为空），
   按真实 UI 点卡 + 确定，直到进入牌桌。 */
async function finishDraftIfNeeded(page, maxSteps) {
  const steps = maxSteps || 16;
  for (let i = 0; i < steps; i++) {
    const st = await page.evaluate(() => {
      const act = (id) => { const el = document.getElementById(id); return !!(el && el.classList.contains('is-active')); };
      return { game: act('screen-game'), select: act('screen-select'), seats: document.querySelectorAll('#seats .seat').length, cards: document.querySelectorAll('#general-row .gcard').length };
    });
    if (st.game && st.seats > 0) return true;
    if (!st.select || !st.cards) { await sleep(500); continue; }
    const picked = await page.evaluate(() => {
      const usable = Array.from(document.querySelectorAll('#general-row .gcard')).filter((c) =>
        !c.disabled && !c.classList.contains('is-disabled') && !c.classList.contains('is-taken') &&
        !c.classList.contains('is-banned') && !c.classList.contains('is-same-person') && !c.classList.contains('is-locked'));
      if (!usable.length) return 0;
      usable[0].click();
      const btn = document.getElementById('btn-general-confirm');
      if (btn && btn.disabled && usable[1]) usable[1].click();
      return usable.length;
    });
    await sleep(250);
    if (!picked) { await sleep(400); continue; }
    await page.evaluate(() => { const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
    await sleep(450);
  }
  return false;
}

async function openFrozenDemo(page) {
  await page.goto(BASE + '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForFunction(() => {
    if (typeof SGS_UI === 'undefined' || !SGS_UI._state) return false;
    const s = SGS_UI._state();
    return !!(s.game && s.game.started);
  }, { timeout: 40000, polling: 150 });
  await finishDraftIfNeeded(page);
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return !!(s.pending && s.pending.req && s.pending.req.type === 'play' && document.querySelectorAll('#seats .seat').length >= 4);
  }, { timeout: 40000, polling: 150 });
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()));
  await sleep(250);
}

/* 无懈 reveal 只亮 950ms（js/ui.js showNextReveal 的 revealTimer），且截图本身要抢帧；
   所以每次截图前重新注入一次 wuxie 日志，并在 ~120ms 内确认 #reveal-box.is-on 再拍。 */
async function injectWuxieReveal(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    if (!g.discardPile.some((c) => c && c.id === 99001)) g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
    g.logs = [];
    const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
    g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
    SGS_UI.render(g);
  });
  await sleep(110);
  return page.evaluate(() => {
    const el = document.getElementById('reveal-box');
    if (!el) return false;
    const c = getComputedStyle(el);
    return el.classList.contains('is-on') && Number(c.opacity) > 0.01 && c.visibility !== 'hidden';
  });
}
function pixelDiff(a, b, box) {
  // 用 PIL 比对 reveal 牌面区域（box 为 CSS 像素，截图 deviceScaleFactor=1）：
  // mean=逐像素三通道平均差；changed=有明显变化（任一通道差>24）的像素占比。
  // 空场绿底 vs 牌面立绘差异极大，若截图没抢到 reveal 两帧会几乎相同，这两个指标都会掉到阈值以下。
  const out = require('child_process').execFileSync('python3', ['-c', String.raw`
import sys, json
from PIL import Image, ImageChops
a = Image.open(sys.argv[1]).convert('RGB')
b = Image.open(sys.argv[2]).convert('RGB')
x, y, w, h = [int(float(v)) for v in sys.argv[3:7]]
x = max(0, x); y = max(0, y); w = max(1, w); h = max(1, h)
ca = a.crop((x, y, x + w, y + h)); cb = b.crop((x, y, x + w, y + h))
d = ImageChops.difference(ca, cb)
px = list(d.getdata())
n = max(1, len(px))
mean = sum(v for p in px for v in p) / (3.0 * n)
changed = sum(1 for p in px if max(p) > 24) / float(n)
print(json.dumps({"mean": round(mean, 3), "changed": round(changed, 4), "px": len(px)}))
`, a, b, String(box.x), String(box.y), String(box.w), String(box.h)], { encoding: 'utf8' });
  return JSON.parse(String(out).trim());
}
async function injectWuguWuxieOld(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.logs = [];
    g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
    SGS_UI.render(g);
  });
  await sleep(420);
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
    g.logs = [];
    const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
    g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
    SGS_UI.render(g);
  });
  await sleep(260);
}

/* 对照组：复核9 V4 的原位置（--v5-control 无关，这里按 review9 报告 5.2 的 4 条规则注入）。 */
async function injectReview9Position(page) {
  await page.evaluate(() => {
    if (document.getElementById('__u3_control__')) return;
    const st = document.createElement('style');
    st.id = '__u3_control__';
    st.textContent = [
      '@media (min-width:1101px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:auto!important;bottom:calc(36% + 100px)!important;transform:translate(-50%,0)!important}}',
      '@media (min-width:1101px) and (max-height:820px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{transform:translate(-50%,0) scale(.85)!important}}',
      '@media (max-width:1100px) and (orientation:landscape) and (max-height:520px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:calc(100% - 177px)!important;bottom:auto!important;transform:translate(-50%,0) scale(.85)!important}}',
      '@media (max-width:1100px) and (orientation:landscape) and (min-height:521px) and (max-height:640px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:calc(46% + 83px)!important;bottom:auto!important;transform:translate(-50%,0) scale(.85)!important}}',
    ].join('\n');
    document.head.appendChild(st);
  });
  await sleep(120);
}

/* 测量：reveal / 托盘 / 托盘标题+牌名文字 / 每个座位（含名字条、手牌数、体力、判定、外挂装备栏）。 */
function measureWuguReveal() {
  const R = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.01 || r.width <= 0 || r.height <= 0) return null;
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const textR = (el) => {
    if (!el) return null;
    const rg = document.createRange();
    rg.selectNodeContents(el);
    const r = rg.getBoundingClientRect();
    if (!(r.width > 0.5 && r.height > 0.5)) return R(el);
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const hit = (a, b) => !!(a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5);
  const union = (list) => {
    const arr = list.filter(Boolean);
    if (!arr.length) return null;
    return {
      l: Math.min.apply(null, arr.map((x) => x.l)), t: Math.min.apply(null, arr.map((x) => x.t)),
      r: Math.max.apply(null, arr.map((x) => x.r)), b: Math.max.apply(null, arr.map((x) => x.b)),
    };
  };
  const tray = document.getElementById('wugu-tray');
  const rev = document.getElementById('reveal-box');
  // Q3：无懈牌面（#reveal-img）的实测矩形/加载状态，截图后按这个矩形做像素断言
  const cardImg = document.getElementById('reveal-img');
  const cardRect = R(cardImg);
  const cardInfo = cardImg ? { src: cardImg.getAttribute('src') || '', nw: cardImg.naturalWidth || 0, nh: cardImg.naturalHeight || 0, complete: !!cardImg.complete } : null;
  const trayOn = !!(tray && tray.classList.contains('is-on'));
  const revealOn = !!(rev && rev.classList.contains('is-on'));
  if (!trayOn || !revealOn) return { trayOn: trayOn, revealOn: revealOn, ok: false, why: 'tray/reveal 未同时可见' };
  const rr = R(rev);
  const trayRect = R(tray);
  const headText = textR(tray.querySelector('.wugu-head b'));
  const cardNames = Array.prototype.map.call(tray.querySelectorAll('.wugu-card .wc-name'), (el) => textR(el));
  const seats = Array.prototype.map.call(document.querySelectorAll('#seats .seat'), (root) => {
    const seat = R(root);
    const name = textR(root.querySelector('.seat-name')) || R(root.querySelector('.seat-name'));
    const hand = R(root.querySelector('.seat-hand'));
    const hp = R(root.querySelector('.seat-hp'));
    const judges = R(root.querySelector('.seat-judges'));
    const equip = R(root.querySelector('.seat-equip-list'));
    return {
      seat: seat, name: name, hand: hand, hp: hp, judges: judges, equip: equip,
      union: union([seat, name, hand, hp, judges, equip]),
      id: root.dataset.seat,
    };
  });
  // 顶排 = 上沿在托盘下沿以上；collides 标出横向与 reveal 列相交、真正可能被压到的座位
  const topSeats = seats.filter((s) => s.union && s.union.t <= trayRect.b + 0.5);
  const hitSeats = seats.filter((s) => hit(rr, s.union)).map((s) => ({ seat: s.id, union: s.union, area: +((Math.min(rr.r, s.union.r) - Math.max(rr.l, s.union.l)) * (Math.min(rr.b, s.union.b) - Math.max(rr.t, s.union.t))).toFixed(1) }));
  const gaps = topSeats.map((s) => ({ seat: s.id, gap: +(rr.t - s.union.b).toFixed(2) }));
  return {
    trayOn: trayOn, revealOn: revealOn,
    reveal: rr, tray: trayRect, headText: headText, cardNames: cardNames,
    card: cardRect, cardImg: cardInfo,
    seats: seats, topSeats: topSeats.map((s) => ({ seat: s.id, union: s.union, gap: +(rr.t - s.union.b).toFixed(2), collides: !!(s.union.r > rr.l && s.union.l < rr.r) })),
    gaps: gaps,
    hitSeats: hitSeats,
    hitTray: hit(rr, trayRect),
    hitTitle: hit(rr, headText),
    hitCards: cardNames.map((c) => hit(rr, c)),
    withinViewport: !!(rr && rr.l >= -0.5 && rr.t >= -0.5 && rr.r <= innerWidth + 0.5 && rr.b <= innerHeight + 0.5),
    css: { top: getComputedStyle(rev).top, bottom: getComputedStyle(rev).bottom, transform: getComputedStyle(rev).transform, scaleVar: getComputedStyle(rev).getPropertyValue('--reveal-scale').trim(), topVar: getComputedStyle(rev).getPropertyValue('--reveal-top').trim() },
  };
}

/* 复核12 E3：U3 四图 expect 只写画面能看到的内容。
 * 复核11 四张 after 图的 expect 写了「压座位 ['4']」：那个 '4' 是**对照组（复核9 位置）**
 * measureWuguReveal().hitSeats 的结果，量的是座位外层容器（.seat 整块 + 名字条/手牌数/
 * 体力/判定/外挂装备栏的并集 union），不是立绘；after 位置 4 个视口 hitSeats 均为空
 *（out/ui/latest/r10_u3_index.json 可核对），画面上 reveal 与座位立绘之间有空隙。
 * 因此 after 图 expect 删除「压座位」，对照组 expect 注明压的是座位外层容器。 */
function buildU3Expect(vp, m, labels, stage) {
  const cards = (labels.cards || []).length ? '、亮出「' + labels.cards.join('、') + '」' : '';
  const picker = labels.picker ? '，选牌者「' + labels.picker + '」' : '';
  const card = labels.card || '无懈可击';
  const title = labels.title || '';
  const sub = labels.sub || '';
  const base = vp + '：五谷托盘标题「' + (labels.head || '五谷丰登') + '」' + cards + picker +
    '；无懈 reveal 牌面「' + card + '」与说明条「' + title + sub + '」可见，且无 +N 牌浮字' +
    '；reveal 与托盘标题/牌名不相交';
  if (stage === 'control' || stage === 'before') {
    const hit = (m.hitSeats || []).map((s) => s.seat);
    return base + (hit.length
      ? '；对照组（复核9 位置）reveal 压住座位 ' + hit.join('/') + ' 的外层容器（.seat 整块 + 名字条/手牌数/体力/判定/外挂装备栏的并集）'
      : '');
  }
  return base;
}

function judge(m, vp) {
  const issues = [];
  if (!m || !m.reveal) return { issues: ['reveal 未显示'], pass: false };
  // Q3：牌面必须真实可见——图表矩形与 naturalWidth 都要有效，否则截图里只有空框
  if (!m.card || m.card.w < 20 || m.card.h < 20) issues.push('reveal 牌面 #reveal-img 不可见 rect=' + JSON.stringify(m.card));
  if (!m.cardImg || !m.cardImg.nw) issues.push('reveal 牌面图未加载：' + JSON.stringify(m.cardImg));
  if (m.hitSeats.length) m.hitSeats.forEach((h) => issues.push('reveal 压住座位 ' + h.seat + ' 交叠 ' + h.area + 'px² union=[' + h.union.l + ',' + h.union.t + ',' + h.union.r + ',' + h.union.b + ']'));
  if (m.hitTray) issues.push('reveal 压住五谷托盘矩形');
  if (m.hitTitle) issues.push('reveal 压住托盘标题「五谷丰登」文字');
  m.hitCards.forEach((h, i) => { if (h) issues.push('reveal 压住托盘第 ' + (i + 1) + ' 张牌名文字'); });
  if (!m.withinViewport) issues.push('reveal 超出视口 [' + m.reveal.l + ',' + m.reveal.t + ',' + m.reveal.r + ',' + m.reveal.b + '] vp=' + vp[0] + 'x' + vp[1]);
  if (!m.topSeats.length) issues.push('没有找到顶排座位（无法证明避开顶排）');
  return { issues: issues, pass: issues.length === 0 };
}

/* Q2：证据图也要干净——截图前扫描可见文本，出现「测试 / QA / 占位」直接失败。 */
async function findPlaceholderText(page) {
  return page.evaluate(() => {
    const RE = /测试|QA|占位/;
    const out = [];
    const sel = (el) => {
      let s = el.tagName.toLowerCase();
      if (el.id) s += '#' + el.id;
      if (el.className && typeof el.className === 'string') {
        const cls = el.className.trim().split(/\s+/).filter(Boolean);
        if (cls.length) s += '.' + cls.join('.');
      }
      return s;
    };
    const vis = (el) => {
      if (!el || !el.isConnected) return false;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return false;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.01) return false;
      }
      return true;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) {
      const text = String(node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (!text || !RE.test(text)) continue;
      const p = node.parentElement;
      if (!p || !vis(p)) continue;
      const rg = document.createRange();
      rg.selectNodeContents(node);
      const r = rg.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight)) continue;
      out.push({ text: text.slice(0, 100), sel: sel(p) });
      if (out.length >= 8) break;
    }
    return out;
  });
}

/* Q3：浮字窗口检查。冻结对局后飞牌队列仍按 280ms/条 继续播放「+N 牌」浮字（寿命 1250ms），
 * 主图必须同时满足「无 +N 浮字」和「reveal 仍亮着」：先等队列排空，再注入 reveal 立刻首拍。 */
async function checkFlowFloats(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el || !el.isConnected) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.01) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    const all = Array.from(document.querySelectorAll('.flow-float')).filter(vis).map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim());
    return {
      floats: all,
      plus: all.filter((t) => /^[+\-＋－]\d+\s*牌/.test(t)),
      flowCards: document.querySelectorAll('#flow-layer .flow-card').length,
    };
  });
}
async function waitNoPlusFloats(page, timeout, stableMs) {
  const need = stableMs || 600;
  const t0 = Date.now();
  let cleanSince = 0;
  let last = null;
  while (Date.now() - t0 < timeout) {
    last = await checkFlowFloats(page);
    if (!last.plus.length && !last.flowCards) {
      if (!cleanSince) cleanSince = Date.now();
      if (Date.now() - cleanSince >= need) return { ok: true, waitedMs: Date.now() - t0, state: last };
    } else {
      cleanSince = 0;
    }
    await sleep(150);
  }
  return { ok: false, waitedMs: Date.now() - t0, state: last };
}

(async () => {
  const lock = await acquireLock();
  console.log('[LOCK] 已获得 out/.browser.lock（等待 ' + lock.waitedMs / 1000 + 's）');
  const index = { stage: STAGE, generatedAt: new Date().toISOString(), rows: [], problems: [] };
  let browser = null;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME, headless: 'new',
      args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
    });
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const vp of VPS) {
      if (argv.vp && argv.vp !== vp.join('x')) continue;
      const id = vp.join('x');
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      await openFrozenDemo(page);
      // 托盘：五谷亮出（托盘只要在 is-on 状态，reveal 的定位规则才会生效）
      await page.evaluate(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
        SGS_UI.render(g);
      });
      await sleep(260);
      if (STAGE === 'control' || STAGE === 'before') await injectReview9Position(page);
      // Q3：先等冻结前积压的飞牌队列排空（280ms/条 + 浮字寿命 1250ms），主图才不会带「+N 牌」浮字
      const drain = await waitNoPlusFloats(page, 30000, 600);
      console.log('R10_U3_DRAIN ' + id + ' ok=' + drain.ok + ' waited=' + drain.waitedMs + 'ms plus=' + JSON.stringify(drain.state && drain.state.plus));
      let on = false;
      for (let attempt = 0; attempt < 4 && !on; attempt++) on = await injectWuxieReveal(page);
      const m = await page.evaluate(measureWuguReveal);
      const labels = await page.evaluate(() => {
        const t = (el) => el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
        return {
          head: t(document.querySelector('#wugu-tray .wugu-head b')),
          cards: Array.prototype.map.call(document.querySelectorAll('#wugu-tray .wugu-card .wc-name'), (el) => t(el)),
          picker: t(document.getElementById('wugu-picker')),
          card: (t(document.getElementById('reveal-suit')) + t(document.getElementById('reveal-rank')) + t(document.getElementById('reveal-name'))) || '无懈可击',
          title: t(document.getElementById('reveal-title')),
          sub: t(document.getElementById('reveal-sub')),
        };
      });
      const v = judge(m, vp);
      const expectText = buildU3Expect(id, m, labels, STAGE);
      const row = { vp: id, reveal: m.reveal, tray: m.tray, card: m.card, cardImg: m.cardImg, topSeats: m.topSeats, hitSeats: m.hitSeats, hitTitle: m.hitTitle, hitCards: m.hitCards, hitTray: m.hitTray, css: m.css, issues: v.issues, pass: false, mainState: null, expect: expectText };
      if (STAGE === 'before' || STAGE === 'after') {
        const shotFile = (STAGE === 'before' ? 'r10_u3_before_wugu_wuxie_' : 'r10_u3_after_wugu_wuxie_') + id + '.jpg';
        console.log('[SHOT_EXPECT] ' + shotFile + ' :: ' + expectText);
      }
      console.log('R10_U3 ' + id + ' reveal=' + (m.reveal && [m.reveal.l, m.reveal.t, m.reveal.r, m.reveal.b].join(',')) +
        ' card=' + (m.card && [m.card.l, m.card.t, m.card.w, m.card.h].join(',')) +
        ' trayTop=' + (m.tray && m.tray.t) + ' topSeats=' + JSON.stringify(m.topSeats.map((s) => ({ seat: s.seat, bottom: s.union.b, gap: s.gap }))) +
        ' hitSeats=' + m.hitSeats.length + ' hitTitle=' + m.hitTitle + ' hitCards=' + JSON.stringify(m.hitCards));
      if (!on) v.issues.push('reveal 在截图前没有保持 is-on（950ms 窗口内没抢到帧）');

      let revealPix = null;
      if (STAGE !== 'control') {
        const prefix = STAGE === 'before' ? 'r10_u3_before_wugu_wuxie_' : 'r10_u3_after_wugu_wuxie_';
        const jpg = STAGE === 'revealoff'
          ? path.join(TMP, 'r10_u3_revealoff_' + id + '.jpg')
          : path.join(OUT, prefix + id + '.jpg');
        const badText = await findPlaceholderText(page);
        if (badText.length) v.issues.push('画面出现测试/QA/占位文案：' + JSON.stringify(badText));
        // Q3：主图必须同时满足「无 +N 浮字」+「reveal 亮着」。证据图作为“第一张”截图，
        // 截图前后各查一次浮字把窗口夹住；拍完等 reveal 退场再拍空帧，按 #reveal-img 矩形做像素断言。
        const cardBox = (m.card && m.card.w > 10 && m.card.h > 10) ? m.card : m.reveal;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) {
            const d2 = await waitNoPlusFloats(page, 30000, 700);
            console.log('R10_U3_REDRAIN ' + id + ' ok=' + d2.ok + ' waited=' + d2.waitedMs + 'ms');
          }
          let onNow = false;
          for (let i = 0; i < 4 && !onNow; i++) onNow = await injectWuxieReveal(page);
          if (!onNow) continue;
          const preShot = await checkFlowFloats(page);
          if (preShot.plus.length) { console.log('R10_U3_MAIN_RETRY ' + id + ' 注入时仍有浮字 plus=' + JSON.stringify(preShot.plus)); continue; }
          if (STAGE === 'revealoff') {
            // 对照组：模拟 reveal 已经消失，此时截图不应再拍到牌面；等淡出过渡结束再拍
            await page.evaluate(() => { const el = document.getElementById('reveal-box'); if (el) el.classList.remove('is-on'); });
            await sleep(420);
          }
          const tShot = Date.now();
          await page.screenshot({ path: jpg, type: 'jpeg', quality: 70 });
          const shotMs = Date.now() - tShot;
          const postShot = await checkFlowFloats(page);
          const revealOnAfter = await page.evaluate(() => document.getElementById('reveal-box').classList.contains('is-on'));
          row.mainState = { plusBefore: preShot.plus, plusAfter: postShot.plus, revealOnBefore: true, revealOnAfter: revealOnAfter, shotMs: shotMs };
          if (postShot.plus.length) { console.log('R10_U3_MAIN_RETRY ' + id + ' 截图后出现浮字 plus=' + JSON.stringify(postShot.plus)); continue; }
          await sleep(1150);
          const jpgOff = path.join(TMP, 'r10_u3_' + STAGE + '_' + id + '_off.jpg');
          await page.screenshot({ path: jpgOff, type: 'jpeg', quality: 70 });
          try {
            revealPix = pixelDiff(jpg, jpgOff, { x: cardBox.l, y: cardBox.t, w: cardBox.w, h: cardBox.h });
          } catch (e) {
            revealPix = null;
            v.issues.push('reveal 牌面区域像素比对失败：' + e.message);
          }
          console.log('R10_U3_PIX ' + id + ' shotMs=' + shotMs + ' mean=' + (revealPix && revealPix.mean) + ' changed=' + (revealPix && revealPix.changed) +
            '（阈值 mean>6 且 changed>0.25：证明交付的主图里有无懈牌面）');
          if (revealPix && revealPix.mean > 6 && revealPix.changed > 0.25) break;
        }
        row.revealPixelDiff = revealPix;
        if (STAGE !== 'revealoff') {
          row.shot = rel(jpg);
          console.log('R10_U3_SHOT ' + rel(jpg));
        }
        const ms = row.mainState || {};
        console.log('R10_U3_MAIN ' + id + ' plusBefore=' + JSON.stringify(ms.plusBefore || []) + ' plusAfter=' + JSON.stringify(ms.plusAfter || []) +
          ' revealOnBefore=' + !!ms.revealOnBefore + ' revealOnAfter=' + !!ms.revealOnAfter);
        if (!(revealPix && revealPix.mean > 6 && revealPix.changed > 0.25)) {
          v.issues.push('证据图 reveal 牌面像素变化不足（mean=' + (revealPix && revealPix.mean) + ' changed=' + (revealPix && revealPix.changed) + '，阈值 mean>6 / changed>0.25）：截图里没有无懈牌面');
        }
        if (STAGE === 'after' && row.mainState && (row.mainState.plusBefore.length || row.mainState.plusAfter.length)) {
          v.issues.push('主图带「+N 牌」浮字：before=' + JSON.stringify(row.mainState.plusBefore) + ' after=' + JSON.stringify(row.mainState.plusAfter));
        }
      }
      v.pass = v.issues.length === 0;
      row.pass = v.pass;
      index.rows.push(row);
      if (!v.pass) v.issues.forEach((x) => console.log('  P1 ' + id + ' ' + x));
    }
    const bad = index.rows.filter((r) => !r.pass);
    // 对照组索引单独命名：避免 control 跑覆盖正常证据索引（U2 的同名覆盖教训）
    const indexFile = STAGE === 'control' || STAGE === 'before'
      ? 'r10_u3_control_index.json'
      : (STAGE === 'revealoff' ? 'r10_u3_revealoff_index.json' : 'r10_u3_index.json');
    fs.writeFileSync(path.join(OUT, indexFile), JSON.stringify(index, null, 2));
    console.log('R10_U3_SUMMARY ' + JSON.stringify({ stage: STAGE, rows: index.rows.length, pass: index.rows.length - bad.length, fail: bad.length }));
    if (STAGE === 'control' || STAGE === 'before') {
      // 对照组必须失败：1600×900 报 P1（压顶排座位）
      const c = index.rows.find((r) => r.vp === '1600x900');
      if (!c || c.pass) { console.log('P1 对照组 1600x900 没有报错（检测无效）'); process.exitCode = 1; }
      else console.log('CONTROL_AS_EXPECTED 1600x900 ' + c.issues.join(' | '));
    } else if (STAGE === 'revealoff') {
      // Q3 对照组：reveal 消失后截图，牌面像素断言必须拦下
      const c = index.rows.find((r) => r.vp === '1600x900');
      const hit = c && c.issues.find((x) => x.indexOf('牌面像素变化不足') >= 0);
      if (!c || c.pass || !hit) {
        console.log('P1 对照组（reveal 消失后截图）没有报错（检测无效）：' + JSON.stringify(c && c.issues));
        process.exitCode = 1;
      } else console.log('REVEAL_OFF_AS_EXPECTED 1600x900 ' + c.issues.join(' | '));
    } else if (bad.length) {
      process.exitCode = 1;
    } else {
      console.log('U3_ALL_PASS');
    }
    console.log('REPORT out/ui/latest/' + indexFile);
  } finally {
    if (browser) await browser.close().catch(() => {});
    releaseLock();
    console.log('[LOCK] 已释放 out/.browser.lock');
  }
})().catch((e) => { console.error('U3 失败：', e && e.stack || e); releaseLock(); process.exit(1); });
