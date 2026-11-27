#!/usr/bin/env node
/* E2：真实开局验证「副将主公技不生效」（非主公玩家，副将选带主公技武将）。
 * 不注入 general/kingdom/maxHp/身份；菜单真实开局、真实候选、真实出牌请求。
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
fs.mkdirSync(OUT, { recursive: true });

async function openDualSelect(page) {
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
}

async function waitPlay(page, timeout = 35000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      return { over: !!(s.game && s.game.over), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) {
      const b = await page.evaluate(() => { const x = document.getElementById('phase-banner'); return !!(x && Number(getComputedStyle(x).opacity) > 0.01); }).catch(() => false);
      if (/轮到你出牌/.test(st.prompt) && !b) return;
      await sleep(300); continue;
    }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(250); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(600);
  }
  throw new Error('等待真实人类出牌超时');
}

async function capture(browser, w, h) {
  const tag = w + 'x' + h;
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  let plan = null;
  for (let attempt = 0; attempt < 40 && !plan; attempt++) {
    await openDualSelect(page).catch(() => {});
    const info = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req; const g = s.game; const me = g.players[g.humanSeat];
      if (!req || req.type !== 'chooseGeneral') return null;
      const cands = req.candidates || [];
      const isLord = (c) => c && (c.lord === true || (c.skills || []).some((id) => SGS_DATA.SKILLS[id] && SGS_DATA.SKILLS[id].lord));
      const lordIdx = cands.findIndex(isLord);
      if (lordIdx < 0) return { role: me.role, step: req.dualStep || '', plan: null };
      let p = null;
      for (let i = 0; i < cands.length && !p; i++) {
        if (i === lordIdx) continue;
        const a = cands[i], b = cands[lordIdx];
        if (!a || a.pack === '神') continue;
        if (g.dualForbidden && g.dualForbidden(a, b)) continue;
        p = { main: i, sub: lordIdx, mainName: a.name, subName: b.name };
      }
      return { role: me.role, step: req.dualStep || '', plan: p };
    });
    if (!info || info.role === 'lord' || info.step || !info.plan) continue;
    plan = info.plan;
  }
  if (!plan) { await page.close(); throw new Error(tag + ' 未找到候选含主公技武将的非主公局'); }
  await page.evaluate((p) => { const cs = () => [...document.querySelectorAll('#general-row .gcard')]; cs()[p.main].click(); }, plan);
  await sleep(260);
  await page.evaluate((p) => { const cs = () => [...document.querySelectorAll('#general-row .gcard')]; cs()[p.sub].click(); }, plan);
  await sleep(260);
  await page.evaluate(() => { const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
  await page.bringToFront();
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitPlay(page);
  const chk = await page.evaluate(() => {
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat];
    const inc = (me.dualInactiveSkills || []).slice();
    const row = document.querySelector('#me-skills .skill-row.is-inactive');
    const persons = []; g.players.forEach((p) => { if (p.general) persons.push(p.general.name); if (p.secondGeneral) persons.push(p.secondGeneral.name); });
    return {
      general: me.general && me.general.name, second: me.secondGeneral && me.secondGeneral.name,
      kingdom: me.kingdom, maxHp: me.maxHp, hp: me.hp, inactive: inc,
      inactiveRow: !!row, note: row ? (row.querySelector('.sk-note') || {}).textContent || '' : '',
      strike: row ? getComputedStyle(row.querySelector('.sk-name')).textDecorationLine : '',
      unique: new Set(persons).size === persons.length, persons,
    };
  });
  const problems = [];
  if (!chk.inactive.length) problems.push(tag + ' 副将主公技 inactive 为空');
  if (!chk.inactiveRow) problems.push(tag + ' 技能列没有灰色副将主公技行');
  if (!/副将主公技不生效/.test(chk.note)) problems.push(tag + ' 缺少「副将主公技不生效」note');
  if (!/line-through/.test(chk.strike)) problems.push(tag + ' 副将主公技未划线');
  if (!chk.unique) problems.push(tag + ' 人物重复：' + chk.persons.join(','));
  await page.mouse.move(2, 2);
  await idle.assertIdle(page, tag + ' 副将主公技主界面', 30000);
  await page.screenshot({ path: path.join(OUT, '10b_sub_lord_skill_' + tag + '.jpg'), type: 'jpeg', quality: 76 });
  const pr = await page.evaluate(() => { const r = document.getElementById('me-portrait').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(pr.x, pr.y); await page.mouse.down(); await sleep(750); await page.mouse.up(); await sleep(350);
  await page.evaluate(() => { const b = document.querySelector('.general-info-modal .modal-body'); if (b) b.scrollTop = 0; });
  await sleep(200);
  const det = await page.evaluate(() => {
    const root = document.querySelector('.general-info-modal');
    const txt = root ? root.innerText : '';
    const m = txt.match(/体力\s*(\d+)\s*\/\s*(\d+)\s*（\s*(\d+)\s*\+\s*(\d+)\s*[−-]\s*3\s*(?:\+1)?\s*=\s*(\d+)\s*）/);
    return { open: !!root, text: txt.slice(0, 400), formula: m ? m.slice(1).map(Number) : null, skills: document.querySelectorAll('.gi-skill').length, labels: document.querySelectorAll('.gi-from').length };
  });
  if (!det.open) problems.push(tag + ' 详情未打开');
  if (det.labels) problems.push(tag + ' 详情仍有主/副标签');
  if (!det.formula) problems.push(tag + ' 详情体力算式未解析');
  else {
    const [hp, maxHp, a, b] = det.formula;
    if (maxHp !== chk.maxHp) problems.push(tag + ' 详情上限≠maxHp');
    if (a + b - 3 !== chk.maxHp) problems.push(tag + ' 详情算式左边≠maxHp');
  }
  if (!new RegExp('势力\\s*' + chk.kingdom).test(det.text)) problems.push(tag + ' 详情势力≠主将势力');
  const expected = await page.evaluate(() => { const s = SGS_UI._state(), me = s.game.players[s.game.humanSeat]; return (me.skills || []).length + (me.dualInactiveSkills || []).length; });
  if (det.skills !== expected) problems.push(tag + ' 详情技能数≠两将之和');
  await page.screenshot({ path: path.join(OUT, '10b_sub_lord_skill_' + tag + '_detail_top.jpg'), type: 'jpeg', quality: 76 });
  await page.evaluate(() => { const b = document.querySelector('.general-info-modal .modal-body'); if (b) b.scrollTop = b.scrollHeight; });
  await sleep(250);
  await page.screenshot({ path: path.join(OUT, '10b_sub_lord_skill_' + tag + '_detail_bottom.jpg'), type: 'jpeg', quality: 76 });
  await page.close();
  return { tag, plan, chk, det, problems };
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const rows = [], problems = [];
  try {
    for (const [w, h] of VPS) {
      let r = null;
      for (let k = 0; k < 8 && !r; k++) {
        try {
          r = await capture(browser, w, h);
          if (r.problems.length) { console.log('RETRY_PROBLEMS', w + 'x' + h, r.problems.join(' | ').slice(0, 90)); r = null; }
        } catch (e) { console.log('RETRY', w + 'x' + h, e.message.slice(0, 70)); await sleep(400); }
      }
      if (!r) throw new Error(w + 'x' + h + ' 8 次失败');
      rows.push(r); problems.push(...r.problems);
      console.log('OK', r.tag, JSON.stringify({ main: r.plan.mainName, sub: r.plan.subName, inactive: r.chk.inactive.map((x) => x.name), maxHp: r.chk.maxHp }));
    }
    fs.writeFileSync(path.join(OUT, '10b_sub_lord_skill.json'), JSON.stringify({ rows, problems }, null, 1));
    if (problems.length) { console.error('PROBLEMS', JSON.stringify(problems, null, 1)); process.exitCode = 1; }
    console.log('DONE', rows.length);
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
