#!/usr/bin/env node
/* U1：手机距离角标 CSS 清理前后「同一局同一状态」逐像素 0 差异验证（冷加载口径）。
 *
 * 为什么不用「同页换样式表」：换 <link> 会触发全页重新栅格化，同 CSS 双拍也有 ±1～14 的
 * 图片重采样噪声，无法证明 0。改为两次**全新加载**：
 *   1) 固定 Date.now（页面脚本启动前注入），开局种子 = 固定值 → 身份/选将/手牌全可复现；
 *   2) 旧 CSS 通过请求拦截替换 css/style.css（不落盘、不污染工作区）；
 *   3) 两边各自等人类出牌 → 注入同一张【杀】→ 点选进入选目标态 → 等空闲 + 图片/字体就绪；
 *   4) 逐像素比对 PNG，要求 0 差异；同时比对所有 `.seat-distance` 的计算样式。
 *
 * 用法：BASE=http://127.0.0.1:8893/ node tools/finish2_u1_cssdiff.js
 * 输出：out/ui/b10b/u1_before_<vp>.png（旧 CSS）、u1_after_<vp>.png（清理后）、
 *       10b_u1_cssclean_check.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8893/';
const OLD_SRC = path.join(OUT, 'u1_old_style.css');
const NEW_CSS = fs.readFileSync(path.join(ROOT, 'css', 'style.css'), 'utf8');
const VP_LIST = (process.env.VP ? [process.env.VP] : ['792x323', '720x619', '1280x800']).map((s) => s.split('x').map(Number));
const SEED_BASE = Number(process.env.U1_SEED || 1760000000000);
const SEED_TRIES = 400;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

/* 与 js/game.js 相同的 mulberry32 + shuffle，用来离线挑一个「人类主公」的固定时间种子。 */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function predictedRole(seed) {
  const rnd = mulberry32(seed);
  const roles = ['lord', 'loyalist', 'rebel', 'rebel', 'renegade'];
  for (let i = roles.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = roles[i]; roles[i] = roles[j]; roles[j] = t;
  }
  return roles[0];
}

const IDLE_SELECTORS = [
  '.toast', '#autosave-toast', '.autosave-toast',
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.phase-banner.is-on', '.skill-banner.is-on', '.skill-line',
  '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.wugu-tray.is-on', '.wugu-tray.is-picking',
  '.chain-arc', '.chain-line', '.seat-hit', '.portrait-frame.is-hit',
];
async function waitShotIdle(page, timeout = 30000, opts = {}) {
  const end = Date.now() + timeout;
  let residue = [];
  while (Date.now() < end) {
    residue = await page.evaluate((sels) => {
      const out = [];
      sels.forEach((sel) => document.querySelectorAll(sel).forEach((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(sel) < 0) out.push(sel);
      }));
      return out;
    }, IDLE_SELECTORS).catch(() => ['<evaluate failed>']);
    if (opts.allowAim) residue = residue.filter((x) => x !== '.aim-layer path');
    if (!residue.length) return;
    await sleep(120);
  }
  throw new Error('截图空闲断言超时：' + residue.join(','));
}

async function waitHumanPlay(page, timeout = 60000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return {
        over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused),
        resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')),
        type: req && req.type, human: !!(req && req.player && req.player.isHuman),
        prompt: (document.getElementById('tb-prompt') || {}).textContent || '',
        bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01),
        opts: document.querySelectorAll('#modal-root .option-btn').length,
      };
    });
    last = st;
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(200); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) {
      if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
      await sleep(300); continue;
    }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(500); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(180); continue; }
    await sleep(400);
  }
  throw new Error('等待人类出牌超时：' + JSON.stringify(last));
}

async function waitAssets(page) {
  await page.evaluate(async () => {
    try { await document.fonts.ready; } catch (e) {}
    const imgs = [...document.images];
    await Promise.all(imgs.map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await sleep(250);
}

async function captureStyles(page) {
  return page.evaluate(() => [...document.querySelectorAll('#seats .seat')].map((s) => {
    const el = s.querySelector('.seat-distance'); if (!el) return null;
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    return {
      seat: String(s.dataset.seat), cls: s.className, text: el.textContent,
      op: c.opacity, disp: c.display, wm: c.writingMode,
      left: c.left, right: c.right, top: c.top, bottom: c.bottom, transform: c.transform,
      fontSize: c.fontSize, lineHeight: c.lineHeight, padding: c.padding, width: c.width,
      rect: [Math.round(r.left * 10) / 10, Math.round(r.top * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10],
    };
  }).filter(Boolean));
}
async function stateSig(page) {
  return page.evaluate(() => {
    const s = SGS_UI._state(); const g = s.game; const req = s.pending && s.pending.req;
    return {
      mode: g.mode, dual: !!g.dualMode, players: g.players.length, seed: g.seed,
      pending: req ? req.type + ':' + (req.player && req.player.isHuman) : null,
      bar: (document.querySelector('#action-bar .bar-sub') || {}).textContent || '',
      selected: [...document.querySelectorAll('.hand-card.is-selected')].map((e) => e.dataset.cid),
      playersDat: g.players.map((p) => [p.seat, p.role, p.general && p.general.name, p.secondGeneral && p.secondGeneral.name, p.hp, p.maxHp, (p.hand || []).length]),
      seats: [...document.querySelectorAll('#seats .seat')].map((e) => [e.dataset.seat, e.className]),
      hand: [...document.querySelectorAll('.hand-card')].map((e) => e.dataset.cid),
    };
  });
}

function diffPng(a, b) {
  const py = [
    'import sys,json',
    'from PIL import Image, ImageChops',
    'a=Image.open(sys.argv[1]).convert("RGB"); b=Image.open(sys.argv[2]).convert("RGB")',
    'if a.size!=b.size: print(json.dumps({"err":"size","a":a.size,"b":b.size})); sys.exit(0)',
    'd=ImageChops.difference(a,b)',
    'px=[(i,p) for i,p in enumerate(d.getdata()) if p!=(0,0,0)]',
    'n=len(px); mx=max([max(p) for _,p in px]) if px else 0',
    'bbox=None',
    'if px:',
    '  xs=[i%a.width for i,_ in px]; ys=[i//a.width for i,_ in px]; bbox=[min(xs),min(ys),max(xs),max(ys)]',
    '  d.point(lambda v: min(255,v*8)).save(sys.argv[3])',
    'print(json.dumps({"pixels":n,"bbox":bbox,"maxDiff":mx}))',
  ].join('\n');
  const r = execFileSync(process.env.PYTHON || 'python3', ['-c', py, a, b, a.replace(/\.png$/, '_diff.png')], { encoding: 'utf8' });
  return JSON.parse(r.trim().split('\n').pop());
}

/* 一次冷加载：拦截 css/style.css 换成旧内容（phase='before'），或直接用当前文件（phase='after'）。 */
async function runCold(browser, vp, phase, seed) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', phase, e.message));
  try {
    await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument((t) => { Date.now = () => t; }, seed);
    if (phase === 'before') {
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (/\/css\/style\.css(\?|$)/.test(req.url())) {
          req.respond({ status: 200, contentType: 'text/css; charset=utf-8', body: OLD_SRC_TEXT }).catch(() => {});
        } else req.continue().catch(() => {});
      });
    }
    await page.goto(BASE + '?screen=home&t=1', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
    await sleep(220);
    await page.evaluate(() => { const m = document.querySelector('#seg-mode [data-mode="5p"]'); if (m) m.click(); });
    await sleep(130);
    await page.evaluate(() => {
      const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d && !d.classList.contains('is-on')) d.click();
      const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    });
    await sleep(130);
    await page.evaluate(() => document.getElementById('btn-start').click());
    await page.waitForFunction(() => {
      const s = SGS_UI._state();
      return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral';
    }, { timeout: 20000 });
    const info = await page.evaluate(() => { const s = SGS_UI._state(); const g = s.game; return { mode: g.mode, dual: !!g.dualMode, players: g.players.length, role: g.players[g.humanSeat].role, seed: g.seed }; });
    if (info.role !== 'lord') { const e = new Error('NOT_LORD:' + info.role); e.notLord = true; throw e; }
    if (info.mode !== '5p' || !info.dual || info.players !== 5) throw new Error('MODE_MISMATCH:' + JSON.stringify(info));
    await page.evaluate(async () => {
      const sl = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 400; i++) {
        const s = SGS_UI._state(); const g = s.game;
        if (g && g.started) return;
        const req = s.pending && s.pending.req;
        if (req && req.type === 'chooseGeneral') {
          const ok = (c) => c && c.getAttribute('aria-disabled') !== 'true' && !c.classList.contains('is-picked');
          const c = [...document.querySelectorAll('#general-row .gcard')].find(ok);
          if (c) c.click();
          await sl(150);
          const b = document.getElementById('btn-general-confirm');
          if (b && !b.disabled) b.click();
          await sl(240);
          continue;
        }
        if (req) { try { SGS_UI.answerPending(null); } catch (e) {} await sl(180); continue; }
        await sl(110);
      }
      throw new Error('选将/开局超时');
    });
    await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 20000 });
    await page.bringToFront();
    await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
    await waitHumanPlay(page);
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      if (!(me.hand || []).some((c) => c.name === 'sha')) me.hand.push(g.makeCard('sha', 'spade', 7, 990001));
      SGS_UI.render(g);
    });
    await sleep(350);
    const shaId = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      const c = (me.hand || []).filter((x) => x.name === 'sha')[0];
      return c ? c.id : null;
    });
    if (shaId == null) throw new Error('NO_SHA');
    let targeting = null;
    for (let attempt = 0; attempt < 4 && !targeting; attempt++) {
      await page.evaluate((cid) => {
        const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
        if (el) { el.scrollIntoView({ block: 'nearest', inline: 'center' }); el.click(); }
      }, shaId);
      await sleep(420);
      const ch = await page.evaluate(() => {
        const t = (document.querySelector('#action-bar .bar-title') || {}).textContent || '';
        const sub = (document.querySelector('#action-bar .bar-sub') || {}).textContent || '';
        const ds = [...document.querySelectorAll('#seats .seat-distance')].filter((el) => {
          const c = getComputedStyle(el), r = el.getBoundingClientRect();
          return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.5 && r.width > 2 && r.height > 2;
        }).length;
        return { title: t, sub, ds };
      });
      if (/目标/.test(ch.sub) && ch.ds > 0) targeting = ch;
      else if (!/轮到你出牌/.test((await page.evaluate(() => (document.getElementById('tb-prompt') || {}).textContent || '')))) {
        await page.evaluate(() => { const b = document.querySelector('#action-bar [data-act="play-cancel"]'); if (b) b.click(); });
        await sleep(200);
      }
    }
    if (!targeting) throw new Error('未进入选目标态');
    await waitShotIdle(page, 30000, { allowAim: true });
    await waitAssets(page);
    await page.evaluate(() => {
      document.body.classList.add('reduce-motion');
      document.getAnimations().forEach((a) => { try { a.pause(); } catch (e) {} });
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const sig = await stateSig(page);
    const styles = await captureStyles(page);
    const tag = vp[0] + 'x' + vp[1];
    const file = path.join(OUT, 'u1_' + (phase === 'before' ? 'before' : 'after') + '_' + tag + '.png');
    await page.screenshot({ path: file, type: 'png' });
    return { phase, info, sig, styles, file: path.relative(ROOT, file), targeting };
  } finally { await page.close(); }
}

async function runSeedForVp(browser, vp, seed) {
  const after = await runCold(browser, vp, 'after', seed);
  const before = await runCold(browser, vp, 'before', seed);
  const styleSame = JSON.stringify(after.styles) === JSON.stringify(before.styles);
  const stateSame = JSON.stringify(after.sig) === JSON.stringify(before.sig);
  const diff = diffPng(after.file, before.file);
  return {
    vp: vp[0] + 'x' + vp[1], seed,
    diff, styleSame, stateSame,
    styles: after.styles, sigAfter: after.sig, sigBefore: before.sig,
    files: { after: after.file, before: before.file },
  };
}

let OLD_SRC_TEXT = '';
(async () => {
  if (!fs.existsSync(OLD_SRC)) throw new Error('缺少清理前基线：' + OLD_SRC);
  OLD_SRC_TEXT = fs.readFileSync(OLD_SRC, 'utf8');
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-gpu', '--force-color-profile=srgb', '--disable-lcd-text',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--window-position=-2000,-2000', '--window-size=900,700',
      '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion'],
  });
  const rows = [];
  try {
    let seed = SEED_BASE;
    for (let i = 0; i < SEED_TRIES && predictedRole(seed) !== 'lord'; i++) seed++;
    console.log('SEED', seed, 'predicted', predictedRole(seed));
    for (const vp of VP_LIST) {
      let r = null, s = seed, lastErr = null;
      for (let attempt = 0; attempt < 12 && !r; attempt++) {
        try { r = await runSeedForVp(browser, vp, s); }
        catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), 'seed=' + s, e.message.slice(0, 90)); }
        s += 1;
        while (predictedRole(s) !== 'lord') s += 1;
      }
      if (!r) throw new Error(vp.join('x') + ' 12 次失败：' + (lastErr && lastErr.message));
      rows.push(r);
      console.log('U1', r.vp, 'seed=' + r.seed, 'diffPixels=' + r.diff.pixels, 'styleSame=' + r.styleSame, 'stateSame=' + r.stateSame, 'target=' + JSON.stringify(r.targeting || null));
    }
    fs.writeFileSync(path.join(OUT, '10b_u1_cssclean_check.json'), JSON.stringify({ generated: new Date().toISOString(), base: BASE, rows }, null, 1));
    const bad = rows.filter((r) => !r.diff || r.diff.pixels !== 0 || r.diff.err || !r.styleSame || !r.stateSame);
    console.log('U1_SUMMARY', JSON.stringify({ rows: rows.length, bad: bad.length, diffs: rows.map((r) => r.vp + ':' + (r.diff && r.diff.pixels)) }));
    if (bad.length) process.exitCode = 1;
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
