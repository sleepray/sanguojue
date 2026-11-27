#!/usr/bin/env node
/* 收尾3：六名神将真实开局截图（选将进入，非替换武将） */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'], defaultViewport: { width: 1376, height: 1032, deviceScaleFactor: 1 } });
  const rows = [];
  try {
    for (const id of [201, 202, 203, 204, 205, 206]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      // 收尾1 复核 3.4：每名神将独立 seed，避免「同一局面换武将」
      const seed = 3000 + Number(id);
      await page.goto(BASE + '?mode=5p&screen=select&seed=' + seed + '&packs=standard', { waitUntil: 'load' });
      await page.waitForFunction(() => document.getElementById('screen-select').classList.contains('is-active') && SGS_UI._state().pending && SGS_UI._state().pending.req && SGS_UI._state().pending.req.type === 'chooseGeneral', { timeout: 15000 });
      await page.evaluate((gid) => {
        const s = SGS_UI._state();
        const god = SGS_DATA.GENERALS.find((x) => x.id === gid);
        s.pending.req.candidates[0] = god;
        SGS_UI.render(s.game);
      }, id);
      await page.waitForFunction(() => [...document.querySelectorAll('#screen-select .general-card img')].every((im) => im.complete && im.naturalWidth > 0), { timeout: 10000 }).catch(() => {});
      await sleep(300);
      await page.evaluate(() => {
        const c = document.querySelector('#screen-select .general-card');
        c.click();
        const ok = document.getElementById('btn-general-confirm');
        if (ok && !ok.disabled) ok.click();
      });
      // 换牌/确认弹窗 + 等待进入对局
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const st = await page.evaluate(() => {
          const g = SGS_UI._state().game;
          return { started: !!(g && g.started), game: document.getElementById('screen-game').classList.contains('is-active'), modal: !!document.querySelector('#modal-root .modal') };
        });
        if (st.started && st.game && !st.modal) break;
        await page.evaluate(() => {
          const btn = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn');
          if (btn && !btn.disabled) btn.click();
        });
        await sleep(250);
      }
      // 等到人类出牌请求或可截图的稳定状态；中途响应请求选择不响应
      const end = Date.now() + 45000;
      while (Date.now() < end) {
        const st = await page.evaluate(() => {
          const s = SGS_UI._state();
          const req = s.pending && s.pending.req;
          const banner = document.getElementById('phase-banner');
          const bc = banner ? getComputedStyle(banner) : null;
          const bannerOn = !!(banner && Number(bc.opacity) > 0.01 && bc.display !== 'none' && bc.visibility !== 'hidden');
          return { type: req && req.type, bannerOn };
        });
        if (st.type === 'play' && !st.bannerOn) break;
        if (st.type && st.type !== 'play' && st.type !== 'chooseGeneral') {
          await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} });
          await sleep(250);
        } else {
          await sleep(250);
        }
      }
      const info = await page.evaluate((gid) => {
        const g = SGS_UI._state().game;
        g.pause = () => new Promise(() => {});
        SGS_UI.render(g);
        const me = g.players[g.humanSeat];
        const sk = [...document.querySelectorAll('#me-skills .skill-row')].map((x) => x.textContent.replace(/ⓘ/g, '').trim());
        const more = document.querySelector('#me-skills [data-more-skills]');
        const badges = [...document.querySelectorAll('#screen-game .badge-mini')].map((x) => x.textContent.trim());
        return {
          gid, name: (SGS_DATA.generalLabel ? SGS_DATA.generalLabel(me.general) : me.name),
          hp: me.hp + '/' + me.maxHp, marks: Object.keys(me.marks || {}),
          stars: (me.marks && me.marks.stars || []).length, baonu: me.marks && me.marks.baonu || 0,
          skillCount: sk.length, skills: sk, more: !!more, moreText: more ? more.textContent : '', badges,
          active: [...document.querySelectorAll('.screen')].filter((e) => e.classList.contains('is-active')).map((e) => e.id),
          seed: 3000 + Number(gid),
          boardSig: [
            (g.players || []).filter((q) => q.seat !== g.humanSeat).map((q) => q.general && q.general.name).join(','),
            (me.hand || []).map((c) => c.name + (c.suit || '') + c.rank).join(','),
            (g.deck || []).length, g.turnCount || 0,
          ].join('|'),
        };
      }, id);
      if (info.active.indexOf('screen-game') < 0) throw new Error(id + ' 非对局场景 ' + JSON.stringify(info.active));
      if (info.skillCount < (id === 206 ? 4 : id === 204 ? 3 : 2)) throw new Error(id + ' 技能行不足 ' + JSON.stringify(info));
      if (id === 206 && info.more) throw new Error('神吕布 4 技能仍折叠：' + info.moreText);
      if (id === 204 && info.stars !== 7) throw new Error('神诸葛亮星不是 7：' + info.stars);
      if (id === 206 && info.baonu !== 2) throw new Error('神吕布暴怒不是 2：' + info.baonu);
      // 空闲断言：阶段大字淡出、浮字消失后再拍（最多等 8s）
      let bad = [];
      for (let t = 0; t < 40; t++) {
        bad = await page.evaluate(() => {
          const sels = ['.phase-banner', '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.toast', '.aim-layer path', '.chain-arc', '.chain-line'];
          return sels.filter((s) => [...document.querySelectorAll(s)].some((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; }));
        });
        if (!bad.length) break;
        await sleep(200);
      }
      await idle.assertIdle(page, '神将截图', 15000);
      const file = path.join(OUT, '10c_god_' + id + '_1376x1032.jpg');
      await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
      console.log('SHOT', path.relative(path.join(__dirname, '..'), file), JSON.stringify({ name: info.name, hp: info.hp, stars: info.stars, baonu: info.baonu, skills: info.skills, more: info.more }));
      rows.push({ id, file: path.relative(path.join(__dirname, '..'), file), ...info });
      await page.close();
    }
    fs.writeFileSync(path.join(OUT, '10c_gods.json'), JSON.stringify(rows, null, 1));
    const sigs = rows.map((r) => r.boardSig);
    const uniq = new Set(sigs).size;
    console.log('GODS_OK', rows.length, 'distinctBoards=' + uniq);
    if (uniq !== rows.length) throw new Error('独立 seed 下仍出现重复局面：' + JSON.stringify(rows.map((r) => r.id + ':' + r.boardSig)));
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
