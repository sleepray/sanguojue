#!/usr/bin/env node
/* E8：手机判定牌挂满三张的修复前后截图（792/720/997）。before=8898(5c9d05a)，after=8899。
 * 真实 8p 双将局（人类主公，首回合稳定），给每个对手座位与玩家区各挂乐/兵/电三张。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE_BEFORE = process.env.BASE_BEFORE || 'http://127.0.0.1:8898/';
const BASE_AFTER = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [[792, 323], [720, 619], [1280, 800]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPlay(page, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      return { over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    if (st.over) throw new Error('对局结束');
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(150); continue; }
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt)) return;
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(250); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(500);
  }
  throw new Error('等待人类出牌超时');
}

async function capture(browser, vp, base, phase) {
  const page = await browser.newPage();
  await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  await page.goto(base + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 15000 });
  await page.evaluate(() => {
    try { localStorage.removeItem('sgs.menu.b5'); } catch (e) {}
    document.querySelector('#seg-mode [data-mode="8p"]').click();
    const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    document.getElementById('btn-start').click();
  });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 15000 });
  const role0 = await page.evaluate(() => SGS_UI._state().game.players[SGS_UI._state().game.humanSeat].role);
  if (role0 !== 'lord') throw new Error('NOT_LORD:' + role0);
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 160; i++) {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      if (!req || req.type !== 'chooseGeneral') break;
      const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
      if (c) c.click(); await sleep(200);
      const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); await sleep(250);
    }
  });
  await page.bringToFront();
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitPlay(page);
  const chk = await page.evaluate(() => {
    const s = SGS_UI._state(); const g = s.game;
    let seq = 880000;
    const mk = (n) => g.makeCard(n, 'spade', 3, ++seq);
    const set = (p) => { p.judges = [mk('lebu'), mk('bingliang'), mk('shandian')]; };
    g.players.forEach(set);
    SGS_UI.render(g);
    return new Promise((res) => setTimeout(() => {
      const dots = [...document.querySelectorAll('#seats .jd-dot')].map((d) => { const r = d.getBoundingClientRect(); return { w: r.width, h: r.height, text: d.getAttribute('data-ch'), cls: d.closest('.seat') ? d.closest('.seat').className.match(/jd-[a-z-]+/g) : [] }; });
      const chips = [...document.querySelectorAll('#me-judges .judge-chip')].map((x) => { const r = x.getBoundingClientRect(); return { w: r.width, h: r.height }; });
      res({ dots: dots.length, dot: dots[0], chips: chips.length, chip: chips[0] });
    }, 500));
  });
  await page.mouse.move(2, 2);
  await idle.assertIdle(page, '判定牌截图 ' + phase + ' ' + vp.join('x'), 20000);
  const file = path.join(OUT, '10b_judges_' + phase + '_' + vp[0] + 'x' + vp[1] + '.jpg');
  await page.screenshot({ path: file, type: 'jpeg', quality: 78 });
  await page.close();
  return { file, chk, role0 };
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const rows = [];
  try {
    let seed = 0, probe = null;
    for (let n = 0; n < 24 && !probe; n++) {
      try { probe = await capture(browser, [792, 323], BASE_AFTER, 'probe'); seed = 1; }
      catch (e) { console.log('RETRY seed=' + n, e.message.slice(0, 60)); }
    }
    if (!probe) throw new Error('未找到主公 seed');
    fs.unlinkSync(probe.file);
    console.log('SEED', seed, JSON.stringify(probe.chk));
    for (const vp of VPS) {
      for (const phase of ['before', 'after']) {
        let r = null;
        for (let k = 0; k < 30 && !r; k++) {
          try { r = await capture(browser, vp, phase === 'before' ? BASE_BEFORE : BASE_AFTER, phase); }
          catch (e) { console.log('RETRY', vp.join('x'), phase, e.message.slice(0, 60)); }
        }
        if (!r) throw new Error(vp.join('x') + ' ' + phase + ' 失败');
        rows.push({ vp: vp.join('x'), phase, seed, ...r });
      }
    }
    fs.writeFileSync(path.join(OUT, '10b_judges.json'), JSON.stringify(rows, null, 1));
    console.log('JUDGES_OK', rows.length, rows.map((r) => r.vp + '/' + r.phase + ' dots=' + r.chk.dots + ' chips=' + r.chk.chips + ' dot=' + Math.round(r.chk.dot ? r.chk.dot.w : 0) + 'x' + Math.round(r.chk.dot ? r.chk.dot.h : 0)).join(' | '));
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
