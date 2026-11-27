#!/usr/bin/env node
/* U4/U5：平板 8p 双将「判定块 / 座位间隙 / 体力勾玉」几何测量与取证。
 *
 * 真实菜单 8p 双将开局（人类主公）→ 每个座位挂乐/兵/电三张判定 → 等空闲 → 测量 + 截图。
 * 只读页面，不修改业务源码；--dy-lower/--dy-upper 仅用于「试算」：在同一页面里临时平移
 * 侧列座位，验证拉开间距的可行性与所需像素数，不改文件。
 *
 * 用法：
 *   node tools/finish2_u4_judges.js --phase=before
 *   node tools/finish2_u4_judges.js --phase=trial --dy-lower=4 --dy-upper=0
 *   node tools/finish2_u4_judges.js --phase=after
 * 输出：out/ui/b10b/u4_<phase>_<vp>.jpg、10b_u4_judges.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8893/';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  return m ? [m[1], m[2] == null ? true : m[2]] : [a, true];
}));
const PHASE = String(argv.phase || 'before');
const DYL = Number(argv['dy-lower'] || 0);
const DYU = Number(argv['dy-upper'] || 0);
const VPS = (argv.vp ? String(argv.vp) : '1280x800,1376x1032,1600x720').split(',').map((s) => s.split('x').map(Number));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const IDLE_SELECTORS = [
  '.toast', '#autosave-toast', '.autosave-toast', '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.phase-banner.is-on', '#phase-orbit.is-on', '.phase-orbit.is-on', '.reveal-box.is-on', '.judge-overlay.is-on',
  '.pindian-overlay.is-on', '.rescue-banner.is-on', '.hand-reveal.is-on', '.wugu-tray.is-on', '.wugu-tray.is-picking',
  '.aim-layer path', '.skill-line', '.chain-arc', '.chain-line',
];
async function waitShotIdle(page) {
  // U7：统一空闲断言
  await idle.assertIdle(page, 'U4 判定牌截图', 20000);
}

async function waitHumanPlay(page, timeout = 60000) {
  const end = Date.now() + timeout;
  let last = null;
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
    last = st;
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error('对局结束');
    // 人类出牌请求：只等阶段大字消失，绝不 answerPending —— 否则会把人类回合直接过掉。
    if (st.type === 'play' && st.human) {
      if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return;
      await sleep(350); continue;
    }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(600); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(200); continue; }
    await sleep(500);
  }
  throw new Error('等待人类出牌超时：' + JSON.stringify(last));
}

async function startGame(page, mode, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await sleep(250);
  await page.evaluate(({ mode, dual }) => {
    const m = document.querySelector('#seg-mode [data-mode="' + mode + '"]'); if (m) m.click();
  }, { mode, dual });
  await sleep(140);
  await page.evaluate(({ dual }) => {
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (dual && d && !d.classList.contains('is-on')) d.click();
    const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
  }, { dual });
  await sleep(140);
  await page.evaluate(() => document.getElementById('btn-start').click());
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral';
  }, { timeout: 20000 });
  const info = await page.evaluate(() => { const s = SGS_UI._state(); const g = s.game; return { mode: g.mode, dual: !!g.dualMode, players: g.players.length, role: g.players[g.humanSeat].role }; });
  if (info.mode !== mode || info.dual !== dual || info.players !== (mode === '8p' ? 8 : 5)) throw new Error('BAD_MODE:' + JSON.stringify(info));
  if (info.role !== 'lord') throw new Error('NOT_LORD:' + info.role);
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 400; i++) {
      const s = SGS_UI._state(); const g = s.game;
      if (g && g.started) return;
      const req = s.pending && s.pending.req;
      if (req && req.type === 'chooseGeneral') {
        const ok = (c) => c && c.getAttribute('aria-disabled') !== 'true' && !c.classList.contains('is-picked');
        const c = [...document.querySelectorAll('#general-row .gcard')].find(ok);
        if (c) c.click();
        await sleep(150);
        const b = document.getElementById('btn-general-confirm');
        if (b && !b.disabled) b.click();
        await sleep(240);
        continue;
      }
      if (req) { try { SGS_UI.answerPending(null); } catch (e) {} await sleep(180); continue; }
      await sleep(110);
    }
    throw new Error('选将/开局超时');
  });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 20000 });
  await page.bringToFront();
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
  await waitHumanPlay(page);
  return info;
}

/* 同一页面内临时平移侧列座位，仅用于试算间距（不改文件）。 */
async function trialShift(page, dyLower, dyUpper) {
  return page.evaluate(({ dyLower, dyUpper }) => {
    const out = [];
    const seats = [...document.querySelectorAll('#seats .seat')];
    seats.forEach((el) => {
      const r = el.getBoundingClientRect();
      const x = (r.left + r.width / 2) / innerWidth * 100;
      if (x > 25 && x < 75) return; // 只动左右侧列
      const dy = (r.top + r.height / 2) < innerHeight / 2 ? -dyUpper : dyLower;
      if (!dy) return;
      el.style.top = (parseFloat(getComputedStyle(el).top) + dy) + 'px';
      out.push({ seat: el.dataset.seat, dy });
    });
    return out;
  }, { dyLower, dyUpper });
}

const measure = () => {
  const R = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) };
  };
  const inter = (a, b) => a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;
  const seats = [...document.querySelectorAll('#seats .seat')].map((el) => {
    const p = SGS_UI._state().game.players[Number(el.dataset.seat)];
    const beads = [...el.querySelectorAll('.seat-hp .bead')].map((b) => R(b));
    const rows = [];
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
    beads.forEach((br) => {
      const row = rows.find((x) => Math.abs(x.top - br.t) < 2.5);
      if (row) row.n++; else rows.push({ top: br.t, n: 1 });
    });
    return {
      seat: Number(el.dataset.seat), role: p && p.role, general: p && p.general && p.general.name,
      second: p && p.secondGeneral && p.secondGeneral.name, hp: p && p.hp, maxHp: p && p.maxHp,
      cls: el.className, x: getComputedStyle(el).getPropertyValue('--x').trim(), y: getComputedStyle(el).getPropertyValue('--y').trim(),
      rect: R(el), name: R(el.querySelector('.seat-name')), hand: R(el.querySelector('.seat-hand')), hpRect: R(el.querySelector('.seat-hp')),
      beads, beadRows: rows, beadsPerRow: rows.map((x) => x.n), beadW: beads[0] ? beads[0].w : null,
      equips: [...el.querySelectorAll('.seat-equip-list .eq-bar')].map(R),
      jds: R(el.querySelector('.seat-jds')),
      dots: [...el.querySelectorAll('.seat-jds .jd-dot')].map((d) => ({ rect: R(d), ch: d.getAttribute('data-ch') })),
    };
  });
  // 垂直相邻座位对（水平投影重叠 > 50% 的较窄者）
  const gaps = [];
  const overlapX = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l));
  for (let i = 0; i < seats.length; i++) {
    for (let j = i + 1; j < seats.length; j++) {
      const a = seats[i], b = seats[j];
      if (a.rect.b <= b.rect.t) gaps.push({ upper: a.seat, lower: b.seat, gap: +(b.rect.t - a.rect.b).toFixed(1), overlapX: +overlapX(a.rect, b.rect).toFixed(1) });
      else if (b.rect.b <= a.rect.t) gaps.push({ upper: b.seat, lower: a.seat, gap: +(a.rect.t - b.rect.b).toFixed(1), overlapX: +overlapX(a.rect, b.rect).toFixed(1) });
    }
  }
  const verticalGaps = gaps.filter((g) => g.overlapX >= 20);
  // 判定块与邻座/邻座名字/手牌/装备相交
  const overlaps = [];
  seats.forEach((s) => {
    s.dots.forEach((d) => {
      seats.forEach((t) => {
        if (t.seat === s.seat) return;
        if (inter(d.rect, t.rect)) overlaps.push({ seat: s.seat, ch: d.ch, with: 'seat', target: t.seat });
        [['name', t.name], ['hand', t.hand], ['hp', t.hpRect]].forEach(([k, rect]) => { if (inter(d.rect, rect)) overlaps.push({ seat: s.seat, ch: d.ch, with: k, target: t.seat }); });
        t.equips.forEach((eq, idx) => { if (inter(d.rect, eq)) overlaps.push({ seat: s.seat, ch: d.ch, with: 'equip' + idx, target: t.seat }); });
      });
    });
  });
  // elementFromPoint：每个判定块中心必须命中自己（或其子元素）
  const hits = [];
  seats.forEach((s) => s.dots.forEach((d) => {
    const cx = (d.rect.l + d.rect.r) / 2, cy = (d.rect.t + d.rect.b) / 2;
    const el = document.elementFromPoint(cx, cy);
    const dotEl = [...document.querySelectorAll('#seats .seat .seat-jds .jd-dot')].find((x) => {
      const r = x.getBoundingClientRect();
      return Math.abs(r.left - d.rect.l) < 0.5 && Math.abs(r.top - d.rect.t) < 0.5;
    });
    hits.push({ seat: s.seat, ch: d.ch, hitSelf: !!(el && dotEl && (el === dotEl || dotEl.contains(el))), hit: el ? (el.className || el.tagName) : null, center: [Math.round(cx), Math.round(cy)] });
  }));
  const tb = document.querySelector('#screen-game .topbar');
  const hp = document.getElementById('human-panel');
  const ab = document.getElementById('action-bar');
  return { seats, verticalGaps, overlaps, hits, topbar: R(tb), humanPanel: R(hp), actionBar: R(ab), seatsBox: R(document.getElementById('seats')), viewport: [innerWidth, innerHeight] };
};

async function runOne(browser, vp) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  try {
    await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
    const info = await startGame(page, '8p', true);
    const shifted = (DYL || DYU) ? await trialShift(page, DYL, DYU) : [];
    const tag = vp[0] + 'x' + vp[1];
    await page.mouse.move(2, 2);
    await sleep(500);
    await waitShotIdle(page);
    // U5-A：普通 8p 双将局面（maxHp=5）——体力 ≤5 必须一行
    const natural = await page.evaluate(measure);
    const hp5File = path.join(OUT, 'u5_hp5_' + tag + '.jpg');
    await idle.shot(page, hp5File, { label: 'U5 体力≤5 ' + tag, type: 'jpeg', quality: 78 });
    // U4：每个座位挂满三张判定
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; let seq = 880000;
      const mk = (n, suit, rank) => g.makeCard(n, suit, rank, ++seq);
      g.players.forEach((p) => { p.judges = [mk('lebu', 'spade', 3), mk('bingliang', 'club', 4), mk('shandian', 'spade', 5)]; });
      SGS_UI.render(g);
    });
    await sleep(700);
    await waitShotIdle(page);
    const data = await page.evaluate(measure);
    const file = path.join(OUT, 'u4_' + PHASE + '_' + tag + '.jpg');
    await idle.shot(page, file, { label: 'U4 判定牌 ' + tag, type: 'jpeg', quality: 78 });
    // U5-B：注入 5～10 体力上限，验证换行均衡
    const hpWrap = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      const caps = [5, 6, 7, 8, 9, 10];
      g.players.forEach((q, i) => { q.maxHp = caps[i % caps.length]; q.hp = q.maxHp; });
      SGS_UI.render(g);
      return new Promise((res) => setTimeout(() => {
        const R = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1) }; };
        const inter = (a, b) => a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;
        res([...document.querySelectorAll('#seats .seat')].map((seat) => {
          const p = g.players[Number(seat.dataset.seat)];
          const hp = seat.querySelector('.seat-hp');
          const beads = hp ? [...hp.querySelectorAll('.bead')] : [];
          const rows = [];
          beads.forEach((b) => {
            const br = b.getBoundingClientRect();
            const row = rows.find((x) => Math.abs(x.top - br.top) < 2.5);
            if (row) row.n++; else rows.push({ top: br.top, n: 1 });
          });
          rows.sort((a, b) => a.top - b.top);
          const hpr = R(hp), nr = R(seat.querySelector('.seat-name')), hr = R(seat.querySelector('.seat-hand'));
          return {
            seat: p.seat, maxHp: p.maxHp, cols: hp ? hp.dataset.cols || '' : '', rows: rows.map((x) => x.n),
            beadW: beads[0] ? +beads[0].getBoundingClientRect().width.toFixed(1) : null,
            hpRect: hpr, intersectsName: inter(hpr, nr), intersectsHand: inter(hpr, hr),
            outOfSeat: !!(hpr && (hpr.l < R(seat).l - 0.6 || hpr.r > R(seat).r + 0.6)),
          };
        }));
      }, 380));
    });
    // V3：注入体力上限会产生「+N」回血浮字（.fx-float.is-heal），必须在浮字消失后再拍。
    // IDLE_SELFTEST=1 时先故意不等，验证公共断言确实能拦下这类浮字（预期 FAIL）。
    if (process.env.IDLE_SELFTEST) {
      let caught = false, msg = '';
      try { await idle.assertIdle(page, 'HP 浮字自检', 600); } catch (e) { caught = /\.fx-float/.test(e.message); msg = e.message; }
      console.log('IDLE_SELFTEST', caught ? 'PASS' : 'FAIL', msg.slice(0, 180));
      if (!caught) throw new Error('IDLE_SELFTEST FAIL：注入体力上限后公共断言未拦到 .fx-float');
    }
    const hpwrapFile = path.join(OUT, 'u5_hpwrap_' + tag + '.jpg');
    await idle.shot(page, hpwrapFile, { label: 'U5 体力上限换行 ' + tag, type: 'jpeg', quality: 78 });
    const hpIssues = [];
    hpWrap.forEach((x) => {
      if (x.maxHp <= 5 && x.rows.length !== 1) hpIssues.push('seat' + x.seat + ' maxHp=' + x.maxHp + ' rows=' + x.rows.join('+'));
      if (x.maxHp > 5 && x.rows.length > 1 && x.rows[x.rows.length - 1] < Math.floor(x.maxHp / 2)) hpIssues.push('seat' + x.seat + ' maxHp=' + x.maxHp + ' rows=' + x.rows.join('+') + ' last<floor(n/2)');
      if (x.beadW != null && x.beadW < 7.9) hpIssues.push('seat' + x.seat + ' beadW=' + x.beadW);
      if (x.intersectsName || x.intersectsHand || x.outOfSeat) hpIssues.push('seat' + x.seat + ' hp 越界/压名字手牌');
    });
    return { vp: tag, phase: PHASE, commit: COMMIT, shift: { lower: DYL, upper: DYU }, shifted, info, natural, hpWrap, hpIssues, ...data,
      file: path.relative(ROOT, file), hp5File: path.relative(ROOT, hp5File), hpwrapFile: path.relative(ROOT, hpwrapFile) };
  } finally { await page.close(); }
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-position=-2000,-2000', '--window-size=900,700'] });
  const rows = [];
  try {
    for (const vp of VPS) {
      let r = null, lastErr = null;
      for (let attempt = 0; attempt < 30 && !r; attempt++) {
        try { r = await runOne(browser, vp); }
        catch (e) { lastErr = e; console.log('RETRY', vp.join('x'), e.message.slice(0, 90)); await sleep(250); }
      }
      if (!r) throw new Error(vp.join('x') + ' 30 次失败：' + (lastErr && lastErr.message));
      rows.push(r);
      const vg = r.verticalGaps.filter((g) => g.gap < 40).map((g) => g.upper + '>' + g.lower + '=' + g.gap);
      const badHp = r.seats.filter((s) => s.maxHp <= 5 && s.beadsPerRow.length > 1).map((s) => s.seat + ':' + s.beadsPerRow.join('+'));
      console.log('U4', r.vp, 'gaps=' + vg.join(','), 'overlaps=' + r.overlaps.length, 'hitSelf=' + r.hits.filter((h) => h.hitSelf).length + '/' + r.hits.length, 'hpMultiRow=' + (badHp.join(',') || 'none'), 'hpWrap=' + (r.hpIssues.length ? JSON.stringify(r.hpIssues) : 'ok'), 'shift=' + JSON.stringify(r.shift));
    }
    const file = path.join(OUT, '10b_u4_judges.json');
    let old = [];
    try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { old = []; }
    const keep = old.filter((x) => !(x.phase === PHASE && VPS.some((v) => v[0] + 'x' + v[1] === x.vp)));
    fs.writeFileSync(file, JSON.stringify(keep.concat(rows), null, 1));
    console.log('U4_OK', rows.length, 'report=' + path.relative(ROOT, file));
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
