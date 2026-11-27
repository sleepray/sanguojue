#!/usr/bin/env node
/* 收尾3：提升条截图——8~10 张手牌，选中最右一张（按钮正下方） */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b9c');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

async function waitPlay(page) {
  for (let i = 0; i < 160; i++) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      const req = s.pending && s.pending.req;
      const banner = document.getElementById('phase-banner');
      const bc = banner ? getComputedStyle(banner) : null;
      return { type: req && req.type, bannerOn: !!(banner && Number(bc.opacity) > 0.01 && bc.display !== 'none') };
    });
    if (st.type === 'play' && !st.bannerOn) return true;
    if (st.type && st.type !== 'play' && st.type !== 'chooseGeneral') {
      await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} });
    }
    await sleep(250);
  }
  return false;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  try {
    for (const [w, h] of [[792, 323], [997, 448]]) {
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await page.goto(BASE + '?mode=8p&screen=select&seed=3&packs=standard', { waitUntil: 'load' });
      await page.waitForFunction(() => document.getElementById('screen-select').classList.contains('is-active'), { timeout: 15000 });
      await sleep(300);
      await page.evaluate(() => {
        document.querySelector('#screen-select .general-card').click();
        const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click();
      });
      for (let i = 0; i < 80; i++) {
        const st = await page.evaluate(() => ({ started: !!SGS_UI._state().game && SGS_UI._state().game.started, modal: !!document.querySelector('#modal-root .modal') }));
        if (st.started && !st.modal) break;
        await page.evaluate(() => { const b = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn'); if (b && !b.disabled) b.click(); });
        await sleep(250);
      }
      if (!(await waitPlay(page))) throw new Error(w + ' 未进入人类出牌阶段');
      const info = await page.evaluate(() => {
        const g = SGS_UI._state().game, me = g.players[g.humanSeat];
        g.pause = async () => {};
        const names = ['sha', 'shan', 'tao', 'sha', 'shan', 'tao', 'sha', 'shan', 'bagua'];
        me.hand = names.map((n, i) => g.makeCard(n, i % 2 ? 'diamond' : 'heart', 2 + i, 880100 + i));
        const req = SGS_UI._state().pending && SGS_UI._state().pending.req;
        if (req && req.type === 'play') req.actions = g.buildPlayActions(me);
        SGS_UI.render(g);
        return { n: me.hand.length };
      });
      await sleep(400);
      const sel = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('#screen-game .hand-card')];
        const last = cards[cards.length - 1];
        last.click();
        return { cards: cards.length, cid: last.dataset.cid };
      });
      await sleep(500);
      const geo = await page.evaluate(() => {
        const card = document.querySelector('#screen-game .hand-card.is-selected');
        const btns = [...document.querySelectorAll('#action-bar .bar-btn')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 1 && r.height > 1; });
        const btn = btns[btns.length - 1];
        if (!card || !btn) return { selected: !!card, btn: !!btn, texts: btns.map((b) => b.textContent.trim()) };
        const cr = card.getBoundingClientRect(), br = btn.getBoundingClientRect();
        return { selected: true, gap: Math.round(cr.top - br.bottom), top: Math.round(cr.top), btnBottom: Math.round(br.bottom), btnText: btn.textContent.trim(), texts: btns.map((b) => b.textContent.trim()), label: card.innerText.replace(/\s+/g, ' ') };
      });
      console.log(w + 'x' + h, JSON.stringify({ ...info, ...sel, ...geo }));
      if (info.n < 8 || !geo.selected || geo.gap == null || geo.gap < 0) throw new Error(w + ' 提升条选中/间距断言失败：' + JSON.stringify(geo));
      const bad = await page.evaluate(() => ['#aim-layer path', '.phase-banner', '.flow-card', '.toast'].filter((s) => [...document.querySelectorAll(s)].some((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; })));
      await idle.assertIdle(page, '提升条截图', 15000);
      const file = path.join(OUT, '9f_liftbar_' + w + 'x' + h + '.jpg');
      await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
      console.log('SHOT', path.relative(path.join(__dirname, '..'), file));
      await page.close();
    }
    console.log('LIFTBAR_OK');
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
