#!/usr/bin/env node
/* V2（复核3）技能列前后取证：1280×576 / 1600×720 / 1067×480，单将与双将各 1 张。
 *
 * 真实 5p 对局（菜单 → 选将 → 等人类出牌），再把人类武将整体替换成真实武将：
 *   单将：董卓（4 技能，V2 报告的用例）
 *   双将：刘禅 + 马超（5 技能，V2 报告的用例）
 * 截图前过 tools/ui_idle.js 公共空闲断言；只有「断言态 = 截图态」才落盘。
 *
 * 用法：
 *   node tools/finish3_v2_skillshots.js --phase=after
 *   node tools/finish3_v2_skillshots.js --phase=before --base=http://127.0.0.1:8898/
 * 输出：out/ui/b10b/u2_skill_<phase>_<vp>_<single|dual>.jpg + u2_skill_<phase>.json
 * 判定：phase=after 时每个 fixture 必须 ≥1 个可见技能按钮；phase=before 记录旧版读数为 0 行。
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
const VPS = [[1280, 576], [1600, 720], [1067, 480]];
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
const FIXTURES = [
  { key: 'single', dual: false, main: '董卓', label: '单将 董卓（4 技能）' },
  { key: 'dual', dual: true, main: '刘禅', sub: '马超', label: '双将 刘禅/马超（5 技能）' },
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function waitHumanPlay(page, timeout) {
  const end = Date.now() + (timeout || 60000);
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return {
        over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused),
        resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')),
        type: req && req.type, human: !!(req && req.player && req.player.isHuman),
        prompt: (document.getElementById('tb-prompt') || {}).textContent || '',
        bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01),
        opts: document.querySelectorAll('#modal-root .option-btn').length,
      };
    });
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(150); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) {
      if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
      await sleep(300); continue;
    }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(400); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(350);
  }
  throw new Error('等待人类出牌超时');
}

async function startGame(page, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ dual }) => {
    document.querySelector('#seg-mode [data-mode="5p"]').click();
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (d) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]');
    if (p) p.click();
    document.getElementById('btn-start').click();
  }, { dual });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 20000 });
  for (let i = 0; i < 16; i++) {
    const done = await page.evaluate(({ dual }) => {
      const s = SGS_UI._state(); const r = s.pending && s.pending.req;
      if (!r || r.type !== 'chooseGeneral') return true;
      const need = r.dualStep ? 1 : (r.dual ? (dual ? 2 : 1) : 1);
      for (let k = 0; k < need; k++) {
        const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
        if (c) c.click();
      }
      const b = document.getElementById('btn-general-confirm');
      if (b && !b.disabled) b.click();
      return false;
    }, { dual });
    if (done) break;
    await sleep(450);
  }
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
}

async function injectFixture(page, fx) {
  return page.evaluate(({ fx }) => {
    const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat];
    const all = Object.keys(SGS_DATA.GENERALS || {}).map((k) => SGS_DATA.GENERALS[k]).filter((x) => x && x.name && Array.isArray(x.skills));
    const byName = (n) => all.find((x) => x.name === n);
    const a = byName(fx.main), b = fx.dual ? byName(fx.sub) : null;
    if (!a || (fx.dual && !b)) throw new Error('fixture 武将不存在：' + fx.main);
    me.general = Object.assign({}, a); me.general.skills = (a.skills || []).slice();
    me.name = a.name; me.skills = (a.skills || []).slice();
    me.secondGeneral = null; me.dualInactiveSkills = [];
    if (b && g.mergeSecondGeneral) g.mergeSecondGeneral(me, Object.assign({}, b, { skills: (b.skills || []).slice() }));
    if (g.grantSkills) g.grantSkills(me);
    SGS_UI.render(g);
    return { names: me.name + (me.secondGeneral ? ' / ' + me.secondGeneral.name : ''), total: (me.skills || []).length + (me.dualInactiveSkills || []).length };
  }, { fx });
}

async function measure(page) {
  return page.evaluate(() => {
    const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), h: +r.height.toFixed(1) }; };
    const vis = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
    const rows = [...document.querySelectorAll('#me-skills .skill-row')].filter(vis).map((e) => ({ text: e.textContent.trim().slice(0, 10), rect: R(e) }));
    const more = document.querySelector('#me-skills .skill-more');
    const panel = document.getElementById('human-panel');
    const block = document.querySelector('.me-skills-block');
    return { rows: rows, more: more ? more.textContent.trim() : null, panel: panel ? R(panel) : null, block: block ? R(block) : null, compact: panel ? panel.classList.contains('is-skill-compact') : null, scene: ([...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active')) || {}).id };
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
      for (const fx of FIXTURES) {
        let lastErr = null, got = null;
        for (let attempt = 0; attempt < 3 && !got; attempt++) {
          try {
            await startGame(page, fx.dual);
            const info = await injectFixture(page, fx);
            await sleep(450);
            await page.mouse.move(3, 3);
            const m = await measure(page);
            if (fx.dual && !/\/|／/.test((m.rows[0] && m.rows[0].text) || '') && false) { /* 双将不靠技能行判断 */ }
            const file = path.join(OUT, 'u2_skill_' + PHASE + '_' + vp.join('x') + '_' + fx.key + '.jpg');
            await idle.shot(page, file, { label: 'V2 技能列 ' + PHASE + ' ' + vp.join('x') + ' ' + fx.key, type: 'jpeg', quality: 78 });
            got = { info: info, measure: m, file: file };
          } catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), fx.key, e.message.slice(0, 90)); await sleep(300); }
        }
        if (!got) throw new Error(vp.join('x') + ' ' + fx.key + ' 失败：' + (lastErr && lastErr.message));
        const m = got.measure;
        const expectMin = PHASE === 'after' ? 1 : 0;
        const bad = [];
        if (PHASE === 'after' && m.rows.length < 1) bad.push('after 仍 0 行技能');
        if (!m.more && m.rows.length !== got.info.total) bad.push('技能数不符：total=' + got.info.total + ' rows=' + m.rows.length);
        if (bad.length) throw new Error(vp.join('x') + ' ' + fx.key + ' 断言失败：' + bad.join('；') + ' ' + JSON.stringify(m));
        const rel = path.relative(ROOT, got.file);
        rows.push({ phase: PHASE, base: BASE, commit: COMMIT, viewport: vp.join('x'), kind: fx.key, fixture: fx.label, names: got.info.names, total: got.info.total, shown: m.rows.length, rowTexts: m.rows.map((r) => r.text), heights: m.rows.map((r) => +r.rect.h.toFixed(1)), more: m.more, compact: m.compact, panel: m.panel, block: m.block, file: rel });
        console.log('V2_SHOT', PHASE, vp.join('x'), fx.key, 'total=' + got.info.total, 'shown=' + m.rows.length, 'more=' + m.more, rel);
      }
    }
  } finally { await browser.close(); }
  const out = path.join(OUT, 'u2_skill_' + PHASE + '.json');
  fs.writeFileSync(out, JSON.stringify(rows, null, 1));
  const commit = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
  console.log('V2_OK', PHASE, rows.length, 'commit=' + commit, path.relative(ROOT, out));
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
