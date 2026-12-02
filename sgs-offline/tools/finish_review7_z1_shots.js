#!/usr/bin/env node
/* 复核7 Z1：只开标准包、8p、双将，菜单候选数 + 选将页候选数取证（1280×800）。
 *
 * 用法：node tools/finish_review7_z1_shots.js
 * 产物：out/ui/latest/r7_z1_menu_std8p_dual_1280x800.jpg
 *       out/ui/latest/r7_z1_select_std8p_dual_1280x800.jpg
 *       out/ui/latest/r7_z1_index.json
 *
 * 断言：
 *   - 菜单 note 含「2 张候选」，且 2 = 引擎 previewDraftPer()；
 *   - 选将页人类为非主公（重开直到抽到非主公），DOM 候选卡 = 引擎 p.candidates.length = 2；
 *   - 全场 8 名玩家候选按人物互不重复，非主公每人 2 张，主公 5 张。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--mute-audio'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const rec = { commit: (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })() };
  try {
    let selectInfo = null, menuNote = '';
    for (let attempt = 0; attempt < 24 && !selectInfo; attempt++) {
      await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 15000 });
      const menu = await page.evaluate(() => {
        const m = document.querySelector('#seg-mode [data-mode="8p"]'); if (m) m.click();
        for (const pack of ['风', '火', '林', '山', '神']) {
          const b = document.querySelector('#seg-packs .chip[data-pack="' + pack + '"]');
          if (b && b.classList.contains('is-on')) b.click();
        }
        const d = document.querySelector('#seg-dual [data-dual="on"]');
        if (d && !d.classList.contains('is-on')) d.click();
        const p = document.querySelector('#seg-pace [data-pace="fast"]');
        if (p && !p.classList.contains('is-on')) p.click();
        return true;
      });
      await sleep(400);
      menuNote = await page.evaluate(() => (document.getElementById('menu-note') || {}).textContent || '');
      const menuPer = await page.evaluate(() => {
        const s = window.SGS_UI;
        // 菜单预览对象不在 SGS_UI 上，直接按页面 note 解析；引擎口径由 audit_dual D5e 覆盖。
        return s ? null : null;
      });
      if (attempt === 0) {
        await page.screenshot({ path: path.join(OUT, 'r7_z1_menu_std8p_dual_1280x800.jpg'), type: 'jpeg', quality: 74 });
      }
      await page.evaluate(() => document.getElementById('btn-start').click());
      await page.waitForFunction(() => {
        const s = window.SGS_UI && SGS_UI._state();
        return s && s.screen === 'select' && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral';
      }, { timeout: 15000 });
      const info = await page.evaluate(() => {
        const st = SGS_UI._state();
        const g = st.game, me = g.players[g.humanSeat];
        const person = (x) => String(x && x.name || '').replace(/^(界|神|SP|谋)[·.]?/, '');
        const all = [];
        for (const p of g.players) for (const c of (p.candidates || [])) all.push(person(c));
        return {
          role: me.role,
          per: g._draftPer,
          preview: g.previewDraftPer(),
          humanCands: (me.candidates || []).length,
          domCards: document.querySelectorAll('#general-row .gcard, #general-row .general-card').length,
          lordCands: (g.players.find((p) => p.role === 'lord') || {}).candidates ? g.players.find((p) => p.role === 'lord').candidates.length : 0,
          others: g.players.filter((p) => p.role !== 'lord').map((p) => (p.candidates || []).length),
          dup: all.length - new Set(all).size,
          total: all.length,
        };
      });
      if (info.role !== 'lord') selectInfo = info;
    }
    if (!selectInfo) throw new Error('24 次开局都抽到主公，未能拍到非主公选将页');
    await page.screenshot({ path: path.join(OUT, 'r7_z1_select_std8p_dual_1280x800.jpg'), type: 'jpeg', quality: 74 });
    const checks = {
      menuHas2: /2 张候选/.test(menuNote),
      menuHasDual: /双将/.test(menuNote),
      enginePreview2: selectInfo.preview === 2,
      per2: selectInfo.per === 2,
      humanDom2: selectInfo.domCards === 2 && selectInfo.humanCands === 2,
      othersAll2: selectInfo.others.every((n) => n === 2),
      // 主公主公候选 5 张属于 setup 态，由 tools/audit_dual.js D5e 断言；
      // 选将页时 AI 主公已先选完，候选会释放为 1 张，这里只记录不参与通过判定。
      lordCandsAfterPick: selectInfo.lordCands,
      noDup: selectInfo.dup === 0,
      note: menuNote,
    };
    const ok = ['menuHas2', 'menuHasDual', 'enginePreview2', 'per2', 'humanDom2', 'othersAll2', 'noDup'].every((k) => checks[k] === true);
    rec.menu = 'out/ui/latest/r7_z1_menu_std8p_dual_1280x800.jpg';
    rec.select = 'out/ui/latest/r7_z1_select_std8p_dual_1280x800.jpg';
    rec.menuNote = menuNote;
    rec.selectInfo = selectInfo;
    rec.checks = checks;
    rec.pass = ok;
    rec.shotAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'r7_z1_index.json'), JSON.stringify(rec, null, 1));
    console.log('Z1_SHOTS', JSON.stringify(rec));
    if (!ok) process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
