#!/usr/bin/env node
/* E1：手机/平板「距离」角标选目标态，修复前后对比（before 用 5c9d05a 的 css/style.css）。
 * 真实 5p 双将开局 → 等人类出牌 → 发一张【杀】并点选 → 截图。
 * 用法：node tools/finish1_distance_shots.js [--mode=both|before|after]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const BEFORE_CSS = fs.readFileSync('/tmp/sgs-before/style.css', 'utf8');
const BEFORE_UI = fs.readFileSync('/tmp/sgs-before/ui.js', 'utf8');
const VPS = (process.env.VP ? [[Number(process.env.VP.split('x')[0]), Number(process.env.VP.split('x')[1])]] : [[792, 323], [720, 619], [1280, 800]]);
const SEED = Number(process.env.SEED || 2603);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function waitHumanPlay(page, timeout = 30000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const pr = document.getElementById('tb-prompt'); const b = document.getElementById('phase-banner');
      const bannerOn = !!(b && Number(getComputedStyle(b).opacity) > 0.01);
      return { paused: !!(s.game && s.game.paused), resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')), over: !!(s.game && s.game.over), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: pr ? pr.textContent : '', bannerOn, opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    st.vis = await page.evaluate(() => document.visibilityState + '/' + document.hasFocus());
    last = st;
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(900); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(900);
  }
  throw new Error('等待人类出牌超时：' + JSON.stringify(last));
}

async function waitShotIdle(page) {
  await page.mouse.move(2, 2).catch(() => {});
  for (let i = 0; i < 40; i++) {
    const bad = await page.evaluate(() => {
      const vis = (sel) => [...document.querySelectorAll(sel)].some((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.05;
      });
      return { toast: vis('.toast,#autosave-toast'), float: vis('.flow-float,.fx-float'), tip: vis('.sgs-tooltip.is-on'), banner: vis('.phase-banner') };
    });
    if (!bad.toast && !bad.float && !bad.tip && !bad.banner) return;
    await sleep(220);
  }
  throw new Error('截图空闲断言超时');
}

async function runOne(browser, vp, before, seed) {
  const base = before ? (process.env.BASE_BEFORE || 'http://127.0.0.1:8898/') : BASE;
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 160)); });
  await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  await page.goto(base + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(() => {
    try { localStorage.removeItem('sgs.menu.b5'); } catch (e) {}
    document.querySelector('#seg-mode [data-mode="5p"]').click();
    const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
  });
  await page.goto(base + '?screen=select&seed=' + (seed || SEED) + '&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 15000 });
  const role0 = await page.evaluate(() => SGS_UI._state().game.players[SGS_UI._state().game.humanSeat].role);
  if (role0 !== 'lord') throw new Error('NOT_LORD:' + role0);
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 120; i++) {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      if (!req || req.type !== 'chooseGeneral') break;
      const ok = (c) => c && c.getAttribute('aria-disabled') !== 'true' && !c.classList.contains('is-picked');
      const c = [...document.querySelectorAll('#general-row .gcard')].find(ok);
      if (c) c.click();
      await sleep(200);
      const b = document.getElementById('btn-general-confirm');
      if (b && !b.disabled) b.click();
      await sleep(250);
    }
  });
  // 人类主公首回合开始前把一张【杀】放进手牌，确保 req.actions 真实包含它
  await page.evaluate(() => {
    const s = SGS_UI._state(); const g = s.game; if (!g || !g.started) return;
    const me = g.players[g.humanSeat];
    if (!(me.hand || []).some((c) => c.name === 'sha')) me.hand.push(g.makeCard('sha', 'spade', 7, 990001));
    SGS_UI.render(g);
  });
  await page.bringToFront();
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
  const info = await page.evaluate(() => {
    const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
    const sha = (me.hand || []).filter((c) => c.name === 'sha')[0];
    return { human: me.general && me.general.name, sha: sha ? sha.id : null, hand: (me.hand || []).map((c) => c.name) };
  });
  if (info.sha == null) throw new Error('NO_SHA ' + JSON.stringify(info.hand));
  await page.evaluate((cid) => {
    const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
    if (el) { el.scrollIntoView({ block: 'nearest', inline: 'center' }); el.click(); }
  }, info.sha);
  await sleep(450);
  await waitShotIdle(page);
  const d = await page.evaluate(() => [...document.querySelectorAll('#seats .seat-distance')].map((el) => ({ text: el.textContent.trim(), op: Number(getComputedStyle(el).opacity), rect: el.getBoundingClientRect().toJSON() })).filter((x) => x.op > 0.5));
  if (!d.length) {
    const dbg = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      return { hand: me.hand.length, hasCard: !!document.querySelector('.hand-card[data-cid="990001"]'), selected: document.querySelectorAll('.hand-card.is-selected').length, bar: (document.getElementById('action-bar') || {}).innerText || '', dists: [...document.querySelectorAll('.seat-distance')].map((e) => ({ t: e.textContent, op: getComputedStyle(e).opacity })) };
    });
    throw new Error(vp.join('x') + ' 选【杀】后没有可见距离角标：' + JSON.stringify(dbg));
  }
  const file = path.join(OUT, '10b_distance_' + (before ? 'before' : 'after') + '_' + vp[0] + 'x' + vp[1] + '.jpg');
  await page.screenshot({ path: file, type: 'jpeg', quality: 78 });
  await page.close();
  return { file, d, info };
}

(async () => {
  const mode = (process.argv.find((a) => a.startsWith('--mode=')) || '').split('=')[1] || 'both';
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: process.env.HEADFUL === '1' ? false : 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-position=-2000,-2000', '--window-size=900,700', '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion'] });
  const rows = [];
  try {
    let seedCursor = 0;
    const seedList = Array.from({ length: 120 }, (_, i) => 2603 + i);
    for (const vp of VPS) {
      for (const phase of ['before', 'after']) {
        if (phase === 'before' && mode === 'after') continue;
        if (phase === 'after' && mode === 'before') continue;
        let r = null, usedSeed = null;
        for (let attempt = 0; attempt < 70 && !r; attempt++) {
          const sd = seedList[seedCursor++ % seedList.length];
          try { r = await runOne(browser, vp, phase === 'before', sd); usedSeed = sd; }
          catch (e) { console.log('RETRY', vp.join('x'), phase, 'seed=' + sd, e.message.slice(0, 70)); await sleep(300); }
        }
        if (!r) throw new Error(vp.join('x') + ' ' + phase + ' 70 个 seed 均失败');
        rows.push(Object.assign({ vp: vp.join('x'), phase, seed: usedSeed }, r));
      }
    }
    fs.writeFileSync(path.join(OUT, '10b_distance.json'), JSON.stringify(rows, null, 1));
    console.log('DIST_OK', rows.length);
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
