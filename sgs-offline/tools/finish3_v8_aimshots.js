#!/usr/bin/env node
/* V8（复核3）选目标态前后取证：792×323 / 998×448 / 1280×800。
 *
 * 真实 5p 对局（人类出牌）→ 选择一张当前可用的【杀】（优先真实可用牌；
 * 没有时注入一张并使用与引擎同构的 card 动作，只做布局 fixture）→ 点一个合法目标座位，
 * 等序号圆出现、瞄准线稳定后过 ui_idle（allowAim）再截图。
 *
 * 用法：
 *   node tools/finish3_v8_aimshots.js --phase=after
 *   node tools/finish3_v8_aimshots.js --phase=before --base=http://127.0.0.1:8898/
 * 输出：out/ui/b10b/u8_aim_<phase>_<vp>.jpg + u8_aim_<phase>.json（含 DOM 生成的武将/身份/状态）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const PHASE = String(argv.phase || 'after');
const BASE = String(argv.base || process.env.BASE || 'http://127.0.0.1:8899/');
const VPS = [[792, 323], [998, 448], [1280, 800]];
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function waitHumanPlay(page, timeout) {
  const end = Date.now() + (timeout || 90000);
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return { over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused), resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01), opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(150); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) { if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return; await sleep(300); continue; }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(400); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(350);
  }
  throw new Error('等待人类出牌超时');
}

async function startGame(page) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(() => { document.querySelector('#seg-mode [data-mode="5p"]').click(); const d = document.querySelector('#seg-dual [data-dual="off"]'); if (d) d.click(); const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click(); document.getElementById('btn-start').click(); });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 20000 });
  for (let i = 0; i < 16; i++) {
    const done = await page.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; if (!r || r.type !== 'chooseGeneral') return true; const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked')); if (c) c.click(); const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); return false; });
    if (done) break; await sleep(420);
  }
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
}

async function selectTarget(page) {
  return page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat], req = s.pending && s.pending.req;
    let act = (req.actions || []).find((a) => a.kind === 'card' && (a.targetCandidates || []).length && (a.as === 'sha' || a.as === 'huosha' || a.as === 'leisha'));
    if (!act) {
      const sha = g.makeCard('sha', 'spade', 7, 993001);
      me.hand.push(sha);
      const cands = g.players.filter((q) => q.seat !== me.seat && q.alive && g.distance(me, q) <= g.attackRange(me)).map((q) => q.seat);
      if (!cands.length) return { error: '无合法【杀】目标' };
      act = { kind: 'card', subcards: [sha.id], as: 'sha', skill: null, label: '【杀】', targetCandidates: cands, minTargets: 1, maxTargets: 1, needsTargets: true };
      req.actions.push(act);
      SGS_UI.render(g);
      await sleep(120);
    }
    const cid = act.subcards[0];
    const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
    if (!el) return { error: '手牌元素不存在' };
    el.click();
    await sleep(320);
    const seatEl = document.querySelector('#seats .seat-targetable');
    if (!seatEl) return { error: '没有可点目标座位' };
    seatEl.click();
    await sleep(420);
    const picked = document.querySelector('#seats .seat-picked');
    const order = picked && picked.querySelector('.seat-target-order');
    return {
      picked: !!picked, orderVisible: !!(order && Number(getComputedStyle(order).opacity) > 0.5),
      target: picked ? Number(picked.dataset.seat) : null,
      targetName: picked && picked.querySelector('.seat-name') ? picked.querySelector('.seat-name').textContent.trim() : null,
      targetRole: picked && picked.querySelector('.seat-role') ? picked.querySelector('.seat-role').textContent.trim() : null,
      targetGeneral: picked ? (function () { const p = SGS_UI._state().game.players[Number(picked.dataset.seat)]; return p && p.general ? p.general.name : null; })() : null,
      human: me.general ? me.general.name : null, humanRole: me.role || null, humanSeat: me.seat,
      paths: document.querySelectorAll('#aim-layer path').length, markers: document.querySelectorAll('#aim-layer path[marker-end]').length,
    };
  });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling'] });
  const rows = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const vp of VPS) {
      await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      let got = null, lastErr = null;
      for (let attempt = 0; attempt < 3 && !got; attempt++) {
        try {
          await startGame(page);
          const info = await selectTarget(page);
          if (info.error) throw new Error(info.error);
          if (!info.picked || !info.orderVisible) throw new Error('选目标态未建立 ' + JSON.stringify(info));
          await page.mouse.move(3, 3);
          const file = path.join(OUT, 'u8_aim_' + PHASE + '_' + vp.join('x') + '.jpg');
          await idle.shot(page, file, { label: 'V8 瞄准线 ' + PHASE + ' ' + vp.join('x'), type: 'jpeg', quality: 80, allowAim: true });
          got = { vp: vp.join('x'), info: info, file: file };
        } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), e.message.slice(0, 120)); await sleep(300); }
      }
      if (!got) throw new Error(vp.join('x') + ' 失败：' + (lastErr && lastErr.message));
      rows.push({ phase: PHASE, base: BASE, codeCommit: COMMIT, viewport: got.vp, human: got.info.human, humanRole: got.info.humanRole, humanSeat: got.info.humanSeat, target: got.info.target, targetName: got.info.targetName, targetRole: got.info.targetRole, targetGeneral: got.info.targetGeneral, orderVisible: got.info.orderVisible, paths: got.info.paths, markers: got.info.markers, file: path.relative(ROOT, got.file) });
      console.log('V8_SHOT', PHASE, got.vp, JSON.stringify({ target: got.info.targetGeneral, role: got.info.targetRole, paths: got.info.paths, markers: got.info.markers }), path.relative(ROOT, got.file));
    }
  } finally { await browser.close(); }
  const out = path.join(OUT, 'u8_aim_' + PHASE + '.json');
  fs.writeFileSync(out, JSON.stringify(rows, null, 1));
  let commit = null; try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) {}
  console.log('V8_OK', PHASE, rows.length, 'commit=' + commit, path.relative(ROOT, out));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
