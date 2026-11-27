#!/usr/bin/env node
/* 收尾3：412×915 取牌弹窗按钮不换行（历史缺陷脚本）
   注：1.1.0 收尾1 复核起，竖屏 412×915 已按用户决定移出检测与截图视口；
   本脚本仅在显式设置 SHOT_PORTRAIT=1 时运行，用于复现 1.0.9 的历史问题。 */
'use strict';
if (process.env.SHOT_PORTRAIT !== '1') {
  console.log('SKIP 412×915 竖屏已移出检测范围（需要复现历史问题时设 SHOT_PORTRAIT=1）');
  process.exit(0);
}
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b9c');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  try {
    const p = await browser.newPage();
    await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 1 });
    await p.goto(BASE + '?mode=5p&screen=select&seed=3&packs=standard', { waitUntil: 'load' });
    await p.waitForFunction(() => document.getElementById('screen-select').classList.contains('is-active'), { timeout: 15000 });
    await sleep(300);
    await p.evaluate(() => { document.querySelector('#screen-select .general-card').click(); const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
    for (let i = 0; i < 80; i++) {
      const st = await p.evaluate(() => ({ started: !!SGS_UI._state().game && SGS_UI._state().game.started, modal: !!document.querySelector('#modal-root .modal') }));
      if (st.started && !st.modal) break;
      await p.evaluate(() => { const b = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn'); if (b && !b.disabled) b.click(); });
      await sleep(250);
    }
    await sleep(800);
    const info = await p.evaluate(() => {
      const g = SGS_UI._state().game, me = g.players[g.humanSeat], t = g.players.find((q) => q.seat !== g.humanSeat);
      g.pause = () => new Promise(() => {});
      t.hand = []; const suits = ['spade', 'heart', 'club', 'diamond'];
      for (let i = 0; i < 34; i++) t.hand.push(g.makeCard('sha', suits[i % 4], (i % 13) + 1, 9700 + i));
      t.equips.weapon = g.makeCard('qinggang', 'spade', 6, 9799);
      t.equips.armor = g.makeCard('bagua', 'club', 2, 9798);
      SGS_UI.freeze({ type: 'chooseCardFrom', player: me, target: t, choices: [{ zone: 'hand', count: 34 }, { zone: 'equip', slot: 'weapon', card: t.equips.weapon }, { zone: 'equip', slot: 'armor', card: t.equips.armor }], reason: '顺手牵羊：选择一张牌' });
      return new Promise((res) => setTimeout(() => {
        const btns = [...document.querySelectorAll('#modal-root .modal .btn')].filter((b) => b.getBoundingClientRect().height > 1);
        const bad = btns.filter((b) => { const cs = getComputedStyle(b); return cs.whiteSpace === 'normal' && b.scrollHeight > b.clientHeight + 1; });
        res({ buttons: btns.map((b) => ({ text: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height), w: Math.round(b.getBoundingClientRect().width), scrollH: b.scrollHeight, clientH: b.clientHeight })), bad: bad.map((b) => b.textContent.trim()) });
      }, 600));
    });
    console.log('PICK ' + JSON.stringify(info));
    if (info.bad.length) throw new Error('按钮文字换行：' + info.bad.join(','));
    for (let i = 0; i < 40; i++) {
      const on = await p.evaluate(() => { const b = document.querySelector('.phase-banner'); if (!b) return false; const c = getComputedStyle(b); return Number(c.opacity) > 0.01 && c.display !== 'none'; });
      if (!on) break;
      await sleep(200);
    }
    const bad = await p.evaluate(() => ['#aim-layer path', '.phase-banner', '.flow-card', '.toast'].filter((s) => [...document.querySelectorAll(s)].some((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; })));
    await idle.assertIdle(p, '取牌截图', 15000);
    const file = path.join(OUT, '9f_pick_mobile_412x915.jpg');
    await p.screenshot({ path: file, type: 'jpeg', quality: 74 });
    console.log('SHOT', path.relative(path.join(__dirname, '..'), file));
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
