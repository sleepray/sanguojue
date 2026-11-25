#!/usr/bin/env node
// 任务 6：座位角标截图（身份局主公/未知/标记/阵亡 + 斗地主地主双将/农民）
// 用法：node tools/finish1_seatmark_shots.js [--only=792x323]
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [
  [792, 323], [915, 412], [997, 448], [1280, 800], [1376, 1032], [1600, 900],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitIdle(page, label) {
  for (let i = 0; i < 24; i++) {
    const idle = await page.evaluate(() => {
      const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => {
        const c = getComputedStyle(e), r = e.getBoundingClientRect();
        return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.05 && r.width > 2 && r.height > 2;
      });
      return {
        screen: document.querySelector('.screen.is-active') && document.querySelector('.screen.is-active').id,
        banner: vis('.phase-banner.is-on,.skill-banner.is-on').length,
        flow: vis('.flow-card,.fx-card,.fx-float,.aim-layer path').length,
        toast: vis('.toast').length,
        prompt: (document.querySelector('#tb-prompt') || {}).textContent || '',
        pending: (() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type; })(),
      };
    });
    if (idle.screen === 'screen-game' && !idle.banner && !idle.flow && !idle.toast && /轮到你出牌/.test(idle.prompt)) return idle;
    await sleep(180);
  }
  throw new Error(label + ' 未进入空闲出牌态');
}

async function freezePlay(page, seat) {
  await page.evaluate((seat) => {
    const g = SGS_UI._state().game;
    const p = g.players[seat] || g.players[g.humanSeat];
    SGS_UI.freeze({ type: 'play', player: p });
    SGS_UI.request({ type: 'play', player: p, actions: [], reason: '座位角标截图' }, () => {});
  }, seat);
  await sleep(220);
}

async function setupIdentityDual(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    const D = SGS_DATA.GENERALS;
    const pick = (n) => Object.keys(D).map((k) => D[k]).find((x) => x && x.name === n);
    const sub = pick('张辽') || Object.keys(D).map((k) => D[k]).find((x) => x && x.name && x.hp >= 3);
    const main = pick('关羽') || Object.keys(D).map((k) => D[k]).find((x) => x && x.name && x.hp >= 4);
    if (main && sub && g.players[1] && g.mergeSecondGeneral) {
      g.players[1].general = Object.assign({}, main);
      g.players[1].general.skills = (main.skills || []).slice();
      g.players[1].skills = (main.skills || []).slice();
      g.players[1].name = main.name;
      g.mergeSecondGeneral(g.players[1], Object.assign({}, sub, { skills: (sub.skills || []).slice() }));
    }
  });
  await sleep(80);
}

async function setupIdentityRoles(page) {
  await page.evaluate(() => {
    SGS_UI._debugSeat(1, { role: 'lord', revealed: true, alive: true, mark: null });
    SGS_UI._debugSeat(2, { role: 'rebel', revealed: false, alive: true, mark: null });
    SGS_UI._debugSeat(3, { role: 'rebel', revealed: false, alive: true, mark: 'loyalist' });
    SGS_UI._debugSeat(4, { role: 'rebel', revealed: true, alive: false, mark: null });
  });
  await sleep(60);
}

async function setupDdz(page) {
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    const D = SGS_DATA.GENERALS;
    const all = Object.keys(D).map((k) => D[k]).filter(Boolean);
    const lord = g.players.find((p) => p.role === 'landlord');
    const sub = all.find((x) => x.name === '张辽') || all.find((x) => x.name && x.hp >= 3);
    if (lord && sub && g.mergeSecondGeneral) {
      g.mergeSecondGeneral(lord, Object.assign({}, sub, { skills: (sub.skills || []).slice() }));
    }
  });
  await sleep(120);
}

(async () => {
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars'] });
  const report = [];
  for (const [w, h] of VPS) {
    const tag = w + 'x' + h;
    if (only && only !== tag) continue;
    const page = await browser.newPage();
    await page.setCacheEnabled(false);
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => localStorage.setItem('sgs.settings.v1', JSON.stringify({ dualModes: { '5p': true } })));
    // 身份局
    await page.goto(BASE + '?demo=1&freeze=play&speed=0&mode=5p&seed=20261116&t=' + Date.now(), { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => SGS_UI._state().game && SGS_UI._state().game.players && SGS_UI._state().game.players.length >= 5, { timeout: 20000 });
    await sleep(700);
    await freezePlay(page, 0);
    await setupIdentityDual(page);
    await freezePlay(page, 0);
    const idle1 = await waitIdle(page, tag + ' identity');
    await setupIdentityRoles(page);
    console.log('ROLES', await page.evaluate(() => Array.from(document.querySelectorAll('#seats .seat')).map(s=>s.dataset.seat+':'+s.querySelector('.seat-role').textContent.trim()+':'+Math.round(s.getBoundingClientRect().x)+','+Math.round(s.getBoundingClientRect().y)).join(' | ')));
    await sleep(20);
    const p1 = path.join(OUT, '10b_seatmark_' + tag + '_identity.jpg');
    await page.screenshot({ path: p1, type: 'jpeg', quality: 74 });
    const info1 = await page.evaluate(() => {
      const g = SGS_UI._state().game;
      const s = document.querySelector('#seats .seat[data-seat="1"]');
      return {
        dual: !!(g.players[1] && g.players[1].secondGeneral),
        beads: Array.from(document.querySelectorAll('#seats .seat-role')).map((e) => ({ t: e.textContent.trim(), cls: e.className })),
        unknown: Array.from(document.querySelectorAll('#seats .seat-role.is-unknown')).filter((e) => getComputedStyle(e).display !== 'none').length,
        marked: Array.from(document.querySelectorAll('#seats .seat-role.is-marked')).map((e) => getComputedStyle(e).opacity),
        dead: !!document.querySelector('#seats .seat.seat-dead'),
      };
    });
    report.push({ tag, scene: 'identity', idle: idle1, info: info1, file: p1 });
    await page.close();

    // 斗地主
    const p2page = await browser.newPage();
    await p2page.setCacheEnabled(false);
    await p2page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await p2page.goto(BASE + '?demo=1&freeze=play&speed=0&mode=ddz&seed=15&t=' + Date.now(), { waitUntil: 'load', timeout: 30000 });
    await p2page.waitForFunction(() => SGS_UI._state().game && SGS_UI._state().game.players && SGS_UI._state().game.players.length === 3, { timeout: 20000 });
    await sleep(700);
    await freezePlay(p2page, 0);
    await setupDdz(p2page);
    await freezePlay(p2page, 0);
    const idle2 = await waitIdle(p2page, tag + ' ddz');
    const p2 = path.join(OUT, '10b_seatmark_' + tag + '_ddz.jpg');
    await p2page.screenshot({ path: p2, type: 'jpeg', quality: 74 });
    const info2 = await p2page.evaluate(() => ({
      roles: Array.from(document.querySelectorAll('#seats .seat-role,.pf-role')).map((e) => e.textContent.trim()),
      kd: Array.from(document.querySelectorAll('#seats .seat-kingdom')).map((e) => e.textContent.trim()),
      landlordSecond: (() => { const g = SGS_UI._state().game; const l = g.players.find((p) => p.role === 'landlord'); return !!(l && l.secondGeneral); })(),
    }));
    report.push({ tag, scene: 'ddz', idle: idle2, info: info2, file: p2 });
    await p2page.close();
    console.log('OK', tag);
  }
  fs.writeFileSync(path.join(OUT, '10b_seatmark_shots.json'), JSON.stringify(report, null, 1));
  console.log('DONE', report.length);
  await browser.close();
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
