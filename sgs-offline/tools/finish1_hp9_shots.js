#!/usr/bin/env node
/* E9：单将主公董卓（8+1=9）平板勾玉修复前后。同一局同一座位：
 * 先拍 after（3 视口），再注入旧 E9 样式（左 4px、7px 勾玉、不换行）拍 before。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [[1280, 800], [1376, 1032], [1600, 720]];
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
    await sleep(600);
  }
  throw new Error('等待人类出牌超时');
}

async function tryStart(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 15000 });
  await page.evaluate(() => {
    try { localStorage.removeItem('sgs.menu.b5'); } catch (e) {}
    document.querySelector('#seg-mode [data-mode="5p"]').click();
    const off = document.querySelector('#seg-dual [data-dual="off"]'); if (off) off.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    document.getElementById('btn-start').click();
  });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 15000 });
  for (let sw = 0; sw < 12; sw++) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req; const me = s.game.players[s.game.humanSeat];
      return { role: me.role, cs: (req.candidates || []).map((c, i) => ({ i, name: c.name })) };
    });
    if (st.role !== 'lord') { await page.close(); return null; }
    const hit = st.cs.find((c) => c.name === '董卓');
    if (hit) {
      await page.evaluate((i) => { document.querySelectorAll('#general-row .gcard')[i].click(); }, hit.i);
      await sleep(180);
      await page.evaluate(() => { const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
      await page.bringToFront();
      await page.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
      await waitPlay(page);
      return page;
    }
    const swp = await page.$('#btn-swap-candidates');
    if (!swp) break;
    const before = st.cs.map((c) => c.i).join(',');
    await swp.click(); await sleep(300);
    const changed = await page.evaluate((b) => [...document.querySelectorAll('#general-row .gcard')].map((c) => c.dataset.index).join(',') !== b, before);
    if (!changed) break;
  }
  await page.close();
  return null;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  let page = null;
  try {
    for (let k = 0; k < 80 && !page; k++) {
      try { page = await tryStart(browser); } catch (e) { console.log('RETRY', e.message.slice(0, 60)); }
    }
    if (!page) throw new Error('80 次开局未找到主公董卓');
    const info = await page.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; return { name: me.general.name, role: me.role, maxHp: me.maxHp, hp: me.hp }; });
    if (info.maxHp !== 9) throw new Error('董卓主公体力不是 9：' + JSON.stringify(info));
    console.log('SCENARIO', JSON.stringify(info));
    // 主公是玩家自己（不在 #seats）；把 1 号对手的体力上限也设成 9，覆盖座位勾玉排
    await page.evaluate(() => {
      const g = SGS_UI._state().game;
      const t = g.players.find((p) => p.seat !== g.humanSeat);
      t.maxHp = 9; t.hp = 9;
      SGS_UI.render(g);
    });
    await sleep(400);
    const rows = [];
    for (const phase of ['after', 'before']) {
      if (phase === 'before') {
        await page.addStyleTag({ content: '@media(min-height:641px){#screen-game .seat .seat-hp{left:4px!important;max-width:44px!important}#screen-game .seat .seat-hp .beads{flex-wrap:nowrap!important;gap:3px!important}#screen-game .seat .seat-hp .bead{width:7px!important;height:7px!important;flex:0 0 7px!important}}' });
        await sleep(300);
      }
      for (const vp of VPS) {
        await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
        await sleep(500);
        const chk = await page.evaluate(() => {
          const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
          const tp = g.players.find((p) => p.seat !== g.humanSeat);
          const seat = [...document.querySelectorAll('#seats .seat')].find((x) => Number(x.dataset.seat) === tp.seat);
          const hp = seat && seat.querySelector('.seat-hp'); const sr = seat ? seat.getBoundingClientRect() : null;
          const meHp = document.getElementById('me-hp');
          const meBeads = meHp ? meHp.querySelectorAll('.bead').length : -1;
          const beads = hp ? [...hp.querySelectorAll('.bead')] : [];
          return { maxHp: tp.maxHp, meBeads, beads: beads.length, minW: beads.length ? Math.min(...beads.map((b) => b.getBoundingClientRect().width)) : 0, outLeft: beads.filter((b) => b.getBoundingClientRect().left < sr.left - 0.6).length, seat: sr ? { l: sr.left, r: sr.right } : null };
        });
        const file = path.join(OUT, '10b_hp9_' + phase + '_' + vp[0] + 'x' + vp[1] + '.jpg');
        await page.mouse.move(2, 2);
        await idle.assertIdle(page, '董卓9截图 ' + phase + ' ' + vp.join('x'), 20000);
        await page.screenshot({ path: file, type: 'jpeg', quality: 78 });
        rows.push({ phase, vp: vp.join('x'), file, chk });
        console.log('SHOT', phase, vp.join('x'), JSON.stringify(chk));
      }
    }
    fs.writeFileSync(path.join(OUT, '10b_hp9.json'), JSON.stringify({ info, rows }, null, 1));
    console.log('HP9_OK', rows.length);
  } finally { if (page) await page.close().catch(() => {}); await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
