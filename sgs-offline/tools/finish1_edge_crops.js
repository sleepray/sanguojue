#!/usr/bin/env node
/* E7：同一双将座位、同一局的「色边压立绘 / 立绘从色边右侧开始」4 倍裁切对比。
 * 在同一页面先拍 after，再注入只针对 E7 的旧样式（art left:0 + 色边 inset shadow）拍 before。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [[1280, 800], [792, 323]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPlay(page, timeout = 40000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      return { over: !!(s.game && s.game.over), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt)) return;
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(250); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(700);
  }
  throw new Error('等待人类出牌超时');
}

async function capture(browser, vp) {
  const page = await browser.newPage();
  await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 15000 });
  await page.evaluate(() => {
    try { localStorage.removeItem('sgs.menu.b5'); } catch (e) {}
    document.querySelector('#seg-mode [data-mode="5p"]').click();
    const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    document.getElementById('btn-start').click();
  });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 15000 });
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 120; i++) {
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
  await page.mouse.move(2, 2); await sleep(500);
  const rect = await page.evaluate(() => {
    const el = document.querySelector('#seats .seat.seat-dual');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  if (!rect) throw new Error('NO_DUAL_SEAT');
  const clip = { x: Math.max(0, rect.x - 4), y: Math.max(0, rect.y - 4), width: Math.min(vp[0], rect.w + 8), height: Math.min(vp[1], rect.h + 8) };
  const after = path.join(OUT, '10b_edge_after_' + vp[0] + 'x' + vp[1] + '.png');
  await idle.assertIdle(page, '色边截图 after', 15000);
  await page.screenshot({ path: after, type: 'png', clip });
  // 注入旧 E7 样式：色边回到立绘之上（inset shadow），立绘铺满座位
  await page.addStyleTag({ content: '#screen-game .seat .seat-art{left:0!important} #screen-game .seat .seat-veil{border-left:0!important;box-shadow:inset 5px 0 0 var(--k,#6b6250)!important} @media(max-height:640px){#screen-game .seat .seat-veil{box-shadow:inset 3.5px 0 0 var(--k,#6b6250)!important}}' });
  await sleep(350);
  const before = path.join(OUT, '10b_edge_before_' + vp[0] + 'x' + vp[1] + '.png');
  await idle.assertIdle(page, '色边截图 before', 15000);
  await page.screenshot({ path: before, type: 'png', clip });
  await page.close();
  return { after, before, rect };
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const rows = [];
  try {
    for (const vp of VPS) {
      let r = null;
      for (let k = 0; k < 20 && !r; k++) {
        try { r = await capture(browser, vp); }
        catch (e) { console.log('RETRY', vp.join('x'), e.message.slice(0, 60)); }
      }
      if (!r) throw new Error(vp.join('x') + ' 失败');
      rows.push({ vp: vp.join('x'), ...r });
      console.log('OK', vp.join('x'), JSON.stringify(r.rect));
    }
    fs.writeFileSync(path.join(OUT, '10b_edge.json'), JSON.stringify(rows, null, 1));
    console.log('EDGE_OK', rows.length);
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
