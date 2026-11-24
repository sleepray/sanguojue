#!/usr/bin/env node
/* 1.1.0 双将：菜单/选将/对局/详情截图 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const rows = [];
async function idle(page, timeout = 8000) {
  const sels = ['.phase-banner', '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.toast', '.aim-layer path', '.chain-arc', '.chain-line', '.wugu-tray.is-on'];
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const bad = await page.evaluate((sels) => sels.filter((s) => [...document.querySelectorAll(s)].some((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; })), sels);
    if (!bad.length) return;
    await sleep(120);
  }
  throw new Error('空闲断言失败：' + JSON.stringify(bad));
}
async function scene(page, want) {
  const cur = await page.evaluate(() => ([...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active')) || {}).id);
  if (want && cur !== 'screen-' + want) throw new Error('场景不符：' + cur + ' 应 ' + want);
}
async function shot(page, name, want) {
  await idle(page); await scene(page, want);
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
  rows.push({ file: 'out/ui/b10/' + name });
  console.log('SHOT', name);
}
async function menu(page, w, h) {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(BASE + '?screen=home', { waitUntil: 'load' });
  await sleep(600);
  await page.evaluate(() => { const b = document.querySelector('#seg-mode [data-mode="5p"]'); if (b && !b.classList.contains('is-on')) b.click(); document.querySelector('#seg-dual [data-dual="off"]').click(); });
  await sleep(250);
  await shot(page, '10a_menu_dual_off_5p_' + w + 'x' + h + '.jpg', 'menu');
  await page.evaluate(() => { document.querySelector('#seg-dual [data-dual="on"]').click(); });
  await sleep(250);
  await shot(page, '10a_menu_dual_on_5p_' + w + 'x' + h + '.jpg', 'menu');
  if (w >= 1200) {
    await page.evaluate(() => { document.querySelector('#seg-mode [data-mode="ddz"]').click(); });
    await sleep(250);
    await shot(page, '10a_menu_ddz_note_' + w + 'x' + h + '.jpg', 'menu');
  }
}
async function startDual(page, mode, cands) {
  await page.goto(BASE + '?mode=' + mode + '&seed=9&screen=home', { waitUntil: 'load' });
  await sleep(500);
  await page.evaluate((mode) => {
    const mb = document.querySelector('#seg-mode [data-mode="' + mode + '"]'); if (mb && !mb.classList.contains('is-on')) mb.click();
    const db = document.querySelector('#seg-dual [data-dual="on"]'); if (db && !db.classList.contains('is-on')) db.click();
    document.getElementById('btn-start').click();
  }, mode);
  await page.waitForFunction(() => SGS_UI._state().pending && SGS_UI._state().pending.req.type === 'chooseGeneral', { timeout: 10000 });
  if (cands) {
    await page.evaluate((cands) => {
      const s = SGS_UI._state(), req = s.pending.req;
      const pick = cands.map((id) => SGS_DATA.GENERALS.find((x) => x.id === id)).filter(Boolean);
      const rest = SGS_DATA.GENERALS.filter((x) => !pick.some((y) => y.id === x.id));
      req.candidates = pick.concat(rest).slice(0, Math.max(3, pick.length + 3));
      s.game.players[s.game.humanSeat].candidates = req.candidates;
      SGS_UI.render(s.game);
    }, cands);
    await sleep(300);
  }
}
async function selectAndStart(page, indexes) {
  for (const i of indexes) await page.evaluate((i) => document.querySelectorAll('#general-row .general-card')[i].click(), i);
  await page.evaluate(() => document.getElementById('btn-general-confirm').click());
  for (let i = 0; i < 80; i++) {
    const st = await page.evaluate(() => ({ started: !!SGS_UI._state().game && SGS_UI._state().game.started, modal: !!document.querySelector('#modal-root .modal') }));
    if (st.started && !st.modal) break;
    await page.evaluate(() => { const b = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn'); if (b && !b.disabled) b.click(); });
    await sleep(250);
  }
  // 等到稳定桌面（人类 play 或非 play 请求时清掉响应）
  for (let i = 0; i < 120; i++) {
    const st = await page.evaluate(() => { const s = SGS_UI._state(), r = s.pending && s.pending.req; const b = document.querySelector('.phase-banner'); return { type: r && r.type, banner: !!b && Number(getComputedStyle(b).opacity) > 0.01 }; });
    if (!st.banner && (!st.type || st.type === 'play')) break;
    if (st.type && st.type !== 'play') await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} });
    await sleep(250);
  }
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.pause = () => new Promise(() => {}); SGS_UI.render(g); } });
}
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  try {
    {
      const p = await browser.newPage();
      await menu(p, 792, 323);
      await menu(p, 1280, 800);
      await p.close();
    }
    // 选将：11 候选含神将，禁配置灰
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      await startDual(p, '5p', [201, 401, 301, 146, 206]);
      await p.evaluate(() => {
        const s = SGS_UI._state(), req = s.pending.req;
        const god = SGS_DATA.GENERALS.find((x) => x.id === 201);
        const liu = SGS_DATA.GENERALS.find((x) => x.name === '刘备');
        const lu = SGS_DATA.GENERALS.find((x) => x.name === '陆逊');
        req.candidates = [god, liu, lu].concat(SGS_DATA.GENERALS.filter((x) => ![201, 202, 203].includes(x.id))).slice(0, 11);
        s.game.players[s.game.humanSeat].candidates = req.candidates;
        SGS_UI.render(s.game);
      });
      await sleep(500);
      await p.evaluate(() => { const cs = document.querySelectorAll('#general-row .general-card'); cs[1].click(); cs[0].click(); });
      await sleep(300);
      await shot(p, '10a_select_dual_11_1376x1032.jpg', 'select');
      await p.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
      await sleep(400);
      await shot(p, '10a_select_dual_11_792x323.jpg', 'select');
      await p.close();
    }
    // 5p 双将对局四视口 + 长按
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      await startDual(p, '5p');
      await selectAndStart(p, [0, 1]);
      for (const [w, h] of [[997, 448], [792, 323], [1280, 800], [1376, 1032]]) {
        await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
        await sleep(500);
        await p.evaluate(() => { const g = SGS_UI._state().game; if (g) SGS_UI.render(g); });
        await shot(p, '10a_game_dual_5p_' + w + 'x' + h + '.jpg', 'game');
      }
      await p.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      await sleep(400);
      const r = await p.evaluate(() => { const e = document.getElementById('me-portrait'); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
      await p.mouse.move(r.x, r.y); await p.mouse.down(); await sleep(700); await p.mouse.up(); await sleep(300);
      const detail = await p.evaluate(() => { const m = document.querySelector('#general-info-root .general-info-modal'); return { open: !!m, text: m ? m.innerText : '' }; });
      if (!detail.open || detail.text.indexOf('副将') < 0) throw new Error('双将详情未打开/无副将');
      await p.screenshot({ path: path.join(OUT, '10a_dual_detail_1376x1032.jpg'), type: 'jpeg', quality: 74 });
      console.log('SHOT 10a_dual_detail_1376x1032.jpg');
      await p.close();
    }
    // 6 技能（神吕布 + 黄月英）
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      await startDual(p, '5p', [206, 121, 122, 123]);
      await p.evaluate(() => {
        const s = SGS_UI._state(), req = s.pending.req;
        const lv = SGS_DATA.GENERALS.find((x) => x.id === 206);
        const hy = SGS_DATA.GENERALS.find((x) => x.name === '黄月英');
        req.candidates = [lv, hy].concat(SGS_DATA.GENERALS.filter((x) => ![206].includes(x.id))).slice(0, 8);
        s.game.players[s.game.humanSeat].candidates = req.candidates;
        SGS_UI.render(s.game);
      });
      await sleep(300);
      await selectAndStart(p, [1, 0]); // 黄月英主将，神吕布副将
      const sk = await p.evaluate(() => ({ count: document.querySelectorAll('#me-skills .skill-row').length, more: (document.querySelector('#me-skills [data-more-skills]') || {}).textContent || '' }));
      console.log('SIX_SKILLS', JSON.stringify(sk));
      if (sk.count < 4 || !sk.more) throw new Error('6 技能列未折叠正确：' + JSON.stringify(sk));
      await shot(p, '10a_skills_6_1376x1032.jpg', 'game');
      await p.close();
    }
    // 各模式首帧 997x448
    for (const mode of ['1v1', '2v2', '3v3']) {
      const p = await browser.newPage();
      await p.setViewport({ width: 997, height: 448, deviceScaleFactor: 1 });
      await startDual(p, mode);
      await selectAndStart(p, [0, 1]);
      await shot(p, '10a_game_dual_' + mode + '_997x448.jpg', 'game');
      await p.close();
    }
    fs.writeFileSync(path.join(OUT, 'shots.json'), JSON.stringify(rows, null, 1));
    console.log('SHOTS', rows.length);
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
