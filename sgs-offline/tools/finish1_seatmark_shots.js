#!/usr/bin/env node
// 任务 6 / 收尾1 复核：座位角标截图
// - 身份局（5p 双将，真实武将，不注入任何武将/身份）：主公、未知「?」、玩家标记、阵亡揭示
// - 斗地主：地主双将 / 农民（地主本来就是双将时不注入）
// - B4：主公两步选将（第一步主将 / 第二步副将），792×323 与 1376×1032
// - B5 fixture：主将曹操 + 副将刘备，验证副将主公技灰字删除线（注入，文件名带 _fixture）
// 用法：node tools/finish1_seatmark_shots.js [--only=792x323] [--skip=ddz,lordstep,fixture]
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [
  [792, 323], [915, 412], [997, 448], [1280, 800], [1376, 1032], [1600, 900],
];
const LORDSELECT_VPS = [[792, 323], [1376, 1032]];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argOf = (name) => {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=')[1] : '';
};

async function waitIdle(page, label) {
  await page.mouse.move(2, 2).catch(() => {});
  for (let i = 0; i < 40; i++) {
    const idle = await page.evaluate(() => {
      const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => {
        const c = getComputedStyle(e), r = e.getBoundingClientRect();
        return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.05 && r.width > 2 && r.height > 2;
      });
      return {
        screen: document.querySelector('.screen.is-active') && document.querySelector('.screen.is-active').id,
        banner: vis('.phase-banner,.skill-banner').length,
        float: vis('.flow-float,.fx-float').length,
        flow: vis('.flow-card,.fx-card,.aim-layer path').length,
        toast: vis('.toast').length,
        tip: vis('.sgs-tooltip.is-on').length,
        overlay: vis('.reveal-box.is-on,.judge-overlay.is-on,.pindian-overlay.is-on,.rescue-banner.is-on,.hand-reveal.is-on,.wugu-tray.is-on,.wugu-tray.is-picking').length,
        prompt: (document.querySelector('#tb-prompt') || {}).textContent || '',
        pending: (() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type; })(),
      };
    });
    if (idle.screen === 'screen-game' && !idle.banner && !idle.float && !idle.flow && !idle.toast && !idle.tip && !idle.overlay &&
        idle.pending === 'play' && /轮到你出牌/.test(idle.prompt)) return idle;
    await sleep(150);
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

async function shot(page, file, row) {
  // 移开鼠标，避免 hover tooltip 进入截图
  await page.mouse.move(2, 2).catch(() => {});
  await sleep(180);
  await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
  const st = fs.statSync(file);
  row.push({ file: path.relative(path.join(__dirname, '..'), file), bytes: st.size });
}

async function openMenu(page, mode, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('#screen-menu') && document.querySelector('#screen-menu').classList.contains('is-active'), { timeout: 20000 });
  if (mode !== '5p') await page.click('#seg-mode [data-mode="' + mode + '"]');
  else await page.click('#seg-mode [data-mode="5p"]');
  if (dual) await page.click('#seg-dual [data-dual="on"]');
  const pace = await page.$('#seg-pace [data-pace="fast"]');
  if (pace) await pace.click();
  await page.click('#btn-start');
  await page.waitForFunction(() => document.querySelector('#screen-select') && document.querySelector('#screen-select').classList.contains('is-active'), { timeout: 20000 });
  await sleep(200);
}

async function stateOf(page) {
  return page.evaluate(() => {
    const s = SGS_UI._state();
    return {
      screen: s.screen,
      role: s.game && s.game.players[s.game.humanSeat] ? s.game.players[s.game.humanSeat].role : '',
      step: s.pending && s.pending.req ? (s.pending.req.dualStep || '') : '',
      pending: s.pending && s.pending.req ? s.pending.req.type : '',
    };
  });
}

async function confirmTwoStep(page) {
  // 主公两步：主将 → 确定 → 副将 → 确定
  let st = await stateOf(page);
  if (st.step === 'main') {
    await page.click('#general-row .general-card');
    await page.click('#btn-general-confirm');
    await sleep(300);
    st = await stateOf(page);
    if (st.step === 'sub') {
      await page.click('#general-row .general-card');
      await page.click('#btn-general-confirm');
      await sleep(300);
    }
  }
}

async function enterGame(page, players) {
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      return {
        overlay: !!document.querySelector('#modal-root .option-btn'),
        reason: (document.querySelector('#modal-root .modal-reason, #modal-root .modal-title') || {}).textContent || '',
        game: !!document.querySelector('#screen-game') && document.querySelector('#screen-game').classList.contains('is-active'),
        seats: s.game && s.game.players ? s.game.players.length : 0,
      };
    });
    if (st.game && st.seats === players) return true;
    if (st.overlay) {
      const n = await page.evaluate(() => document.querySelectorAll('#modal-root .option-btn').length);
      if (n > 0) await page.evaluate(() => document.querySelectorAll('#modal-root .option-btn')[document.querySelectorAll('#modal-root .option-btn').length - 1].click());
      await sleep(200);
      continue;
    }
    await sleep(120);
  }
  return false;
}

async function startDualGame(page, mode, opts) {
  opts = opts || {};
  for (let attempt = 0; attempt < 10; attempt++) {
    await openMenu(page, mode, true);
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      return { role: s.game.players[s.game.humanSeat].role, step: s.pending && s.pending.req ? s.pending.req.dualStep : '' };
    });
    const wantLord = opts.lord === true, wantNonLord = opts.lord === false;
    if ((wantLord && st.role !== 'lord') || (wantNonLord && st.role === 'lord')) { await page.reload(); continue; }
    if (st.step) await confirmTwoStep(page);
    else {
      await page.click('#general-row .general-card');
      await page.click('#general-row .general-card:nth-of-type(2)');
      await page.click('#btn-general-confirm');
    }
    const ok = await enterGame(page, opts.seats != null ? opts.seats : 5);
    if (ok) return;
  }
  throw new Error('双将开局失败：' + mode);
}

function setupStates(page) {
  return page.evaluate(() => {
    const g = SGS_UI._state().game;
    const lord = g.players.find((p) => p.role === 'lord');
    const others = g.players.filter((p) => p.seat !== g.humanSeat && p.role !== 'lord');
    const [a, b, c] = others;
    const applied = [];
    if (a) { SGS_UI._debugSeat(a.seat, { role: 'rebel', revealed: false, alive: true, hp: Math.max(1, a.hp), mark: null }); applied.push({ seat: a.seat, state: 'unknown' }); }
    if (b) { SGS_UI._debugSeat(b.seat, { role: 'rebel', revealed: false, alive: true, hp: Math.max(1, b.hp), mark: 'loyalist' }); applied.push({ seat: b.seat, state: 'marked' }); }
    if (c) { SGS_UI._debugSeat(c.seat, { role: 'rebel', revealed: true, alive: false, hp: 1, mark: null }); applied.push({ seat: c.seat, state: 'dead' }); }
    return { lord: lord ? lord.seat : null, applied };
  });
}

async function assertSeatShot(page) {
  return page.evaluate(() => {
    const g = SGS_UI._state().game;
    const D = window.SGS_DATA || {};
    const persons = [];
    g.players.forEach((p) => {
      if (p.general && p.general.name) persons.push(p.general.name);
      if (p.secondGeneral && p.secondGeneral.name) persons.push(p.secondGeneral.name);
    });
    const dup = persons.filter((n, i) => persons.indexOf(n) !== i);
    const seatKd = Array.from(document.querySelectorAll('#seats .seat')).map((s) => {
      const seat = Number(s.dataset.seat);
      const q = g.players[seat];
      return { seat, bead: (s.querySelector('.seat-kingdom') || {}).textContent || '', kingdom: q ? (q.kingdom || (q.general && q.general.kingdom) || '') : '' };
    });
    const lordBeads = Array.from(document.querySelectorAll('#seats .seat-role')).filter((e) => (e.textContent || '').trim() === '主').map((e) => {
      const s = e.closest('.seat'); const seat = Number(s && s.dataset.seat);
      return { seat, role: g.players[seat] ? g.players[seat].role : null };
    });
    const pfLord = document.querySelector('.pf-role') && document.querySelector('.pf-role').textContent.trim() === '主';
    const dead = Array.from(document.querySelectorAll('#seats .seat.seat-dead')).map((s) => {
      const e = s.querySelector('.seat-role'); const cs = e ? getComputedStyle(e) : null;
      return { seat: Number(s.dataset.seat), filter: cs ? cs.filter : null, opacity: cs ? Number(cs.opacity) : null };
    });
    return { unique: dup.length === 0, dup, seatKd, lordBeads, pfLord, humanRole: g.players[g.humanSeat].role, dead };
  });
}

(async () => {
  const only = argOf('only');
  const skip = (argOf('skip') || '').split(',').filter(Boolean);
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars'] });
  const report = [];
  const problems = [];

  for (const [w, h] of VPS) {
    const tag = w + 'x' + h;
    if (only && only !== tag) continue;
    if (skip.indexOf('identity') < 0) {
      const page = await browser.newPage();
      await page.setCacheEnabled(false);
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await startDualGame(page, '5p', { seats: 5, lord: false });
      await freezePlay(page, 0);
      const st = await setupStates(page);
      await freezePlay(page, 0);
      // 冻结出牌请求后可能还有排队中的 +N 牌/飞牌动画：等一次空闲后再隔 900ms 复检，
      // 两次都空闲才拍，避免动画进行中截图（B2）。
      await sleep(900);
      let idle = await waitIdle(page, tag + ' identity');
      await sleep(900);
      idle = Object.assign({}, idle, await waitIdle(page, tag + ' identity(复检)'));
      const check = await assertSeatShot(page);
      if (!check.unique) problems.push(tag + ' identity 人物重复：' + check.dup.join(','));
      check.seatKd.forEach((x) => { if (x.bead !== x.kingdom) problems.push(tag + ' seat' + x.seat + ' 势力珠=' + x.bead + ' 主将势力=' + x.kingdom); });
      check.lordBeads.forEach((x) => { if (x.role !== 'lord') problems.push(tag + ' 主公珠在 seat' + x.seat + ' role=' + x.role); });
      if (check.lordBeads.length !== 1 || check.pfLord) problems.push(tag + ' 主公珠数量异常：seats=' + check.lordBeads.length + ' pf=' + check.pfLord);
      check.dead.forEach((x) => { if (x.filter !== 'none' || x.opacity < 0.95) problems.push(tag + ' 阵亡珠 filter/opacity 异常：' + JSON.stringify(x)); });
      const files = [];
      await shot(page, path.join(OUT, '10b_seatmark_' + tag + '_identity.jpg'), files);
      report.push({ tag, scene: 'identity', idle, states: st, check, files });
      await page.close();
      console.log('OK identity', tag);
    }

    if (skip.indexOf('ddz') < 0) {
      const p2 = await browser.newPage();
      await p2.setCacheEnabled(false);
      await p2.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      // 斗地主用 demo 局：地主已由叫抢流程确定；先检查地主是否本来就是双将，是则不注入
      await p2.goto(BASE + '?demo=1&freeze=play&speed=0&mode=ddz&seed=15&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await p2.waitForFunction(() => SGS_UI._state().game && SGS_UI._state().game.players && SGS_UI._state().game.players.length === 3, { timeout: 20000 });
      await sleep(700);
      await freezePlay(p2, 0);
      const injected = await p2.evaluate(() => {
        const g = SGS_UI._state().game;
        const l = g.players.find((q) => q.role === 'landlord');
        if (!l || l.secondGeneral) return false;
        const all = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]).filter(Boolean);
        const sub = all.find((x) => x.name === '张辽') || all.find((x) => x.name && x.hp >= 3);
        if (sub && g.mergeSecondGeneral) { g.mergeSecondGeneral(l, Object.assign({}, sub, { skills: (sub.skills || []).slice() })); SGS_UI.render(g); return true; }
        return false;
      });
      const idle = await waitIdle(p2, tag + ' ddz');
      const info = await p2.evaluate(() => {
        const g = SGS_UI._state().game;
        const l = g.players.find((q) => q.role === 'landlord');
        const persons = []; g.players.forEach((p) => { if (p.general) persons.push(p.general.name); if (p.secondGeneral) persons.push(p.secondGeneral.name); });
        return {
          roles: Array.from(document.querySelectorAll('#seats .seat-role,.pf-role')).map((e) => e.textContent.trim()),
          landlordSecond: !!(l && l.secondGeneral),
          unique: new Set(persons).size === persons.length,
          persons,
        };
      });
      if (!info.landlordSecond) problems.push(tag + ' 斗地主地主不是双将');
      if (!info.unique) problems.push(tag + ' ddz 人物重复：' + info.persons.join(','));
      const files = [];
      await shot(p2, path.join(OUT, '10b_seatmark_' + tag + '_ddz.jpg'), files);
      report.push({ tag, scene: 'ddz', idle, info, injected, files });
      await p2.close();
      console.log('OK ddz', tag);
    }
  }

  // B4：主公两步选将
  if (skip.indexOf('lordstep') < 0) {
    for (const [w, h] of LORDSELECT_VPS) {
      const tag = w + 'x' + h;
      if (only && only !== tag) continue;
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      let ok = false;
      for (let attempt = 0; attempt < 10 && !ok; attempt++) {
        await openMenu(page, '5p', true);
        const st = await stateOf(page);
        if (st.role !== 'lord') { await page.reload(); continue; }
        ok = true;
      }
      if (!ok) { problems.push(tag + ' lordstep 未随机到主公'); await page.close(); continue; }
      const step1 = await page.evaluate(() => {
        const s = SGS_UI._state(); const r = s.pending && s.pending.req ? s.pending.req : {};
        const cands = (r.candidates || []).map((c) => ({ name: c.name, lord: (c.skills || []).some((id) => SGS_DATA.SKILLS[id] && SGS_DATA.SKILLS[id].lord) }));
        const returnBtn = document.querySelector('#general-row .general-card');
        return { step: r.dualStep, title: (document.querySelector('#select-title') || {}).textContent || '', cands, hasReturn: !!returnBtn, confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '' };
      });
      if (step1.step !== 'main') problems.push(tag + ' 第一步不是 main：' + step1.step);
      if (!/选择主将/.test(step1.title)) problems.push(tag + ' 第一步标题=' + step1.title);
      const files = [];
      await shot(page, path.join(OUT, '10b_lordstep_main_' + tag + '.jpg'), files);
      await page.click('#general-row .general-card');
      await page.click('#btn-general-confirm');
      await sleep(400);
      const step2 = await page.evaluate(() => {
        const s = SGS_UI._state(); const r = s.pending && s.pending.req ? s.pending.req : {};
        return {
          step: r.dualStep, title: (document.querySelector('#select-title') || {}).textContent || '',
          cands: (r.candidates || []).map((c) => ({ name: c.name, lord: (c.skills || []).some((id) => SGS_DATA.SKILLS[id] && SGS_DATA.SKILLS[id].lord) })),
          confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '',
        };
      });
      if (step2.step !== 'sub') problems.push(tag + ' 第二步不是 sub：' + step2.step);
      if (!/选择副将/.test(step2.title)) problems.push(tag + ' 第二步标题=' + step2.title);
      if (step2.cands.some((c) => c.lord)) problems.push(tag + ' 第二步候选含主公技武将：' + step2.cands.filter((c) => c.lord).map((c) => c.name).join(','));
      await shot(page, path.join(OUT, '10b_lordstep_sub_' + tag + '.jpg'), files);
      report.push({ tag, scene: 'lordstep', step1, step2, files });
      await page.close();
      console.log('OK lordstep', tag);
    }
  }

  // B5：主将曹操 + 副将刘备 fixture（注入，非真实对局）
  if (skip.indexOf('fixture') < 0) {
    // 手机技能列只有 3 行高（滚动 HUD），平板 1280×800 才能同屏看到 4 条技能；
    // fixture 取证固定在 1280×800，详情先滚到底再截图。
    for (const [w, h] of [[1280, 800]]) {
      const tag = w + 'x' + h;
      if (only && only !== tag) continue;
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await startDualGame(page, '5p', { seats: 5, lord: false });
      await freezePlay(page, 0);
      const injected = await page.evaluate(() => {
        const g = SGS_UI._state().game; const me = g.players[g.humanSeat];
        const all = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]);
        const cao = all.find((x) => x.name === '曹操'), liu = all.find((x) => x.name === '刘备');
        if (!cao || !liu) return false;
        me.general = Object.assign({}, cao); me.general.skills = (cao.skills || []).slice();
        me.skills = me.general.skills.slice(); me.name = cao.name;
        me.secondGeneral = null; me.dualInactiveSkills = [];
        g.mergeSecondGeneral(me, Object.assign({}, liu, { skills: (liu.skills || []).slice() }));
        SGS_UI.render(g);
        return true;
      });
      if (!injected) { problems.push(tag + ' fixture 注入失败'); await page.close(); continue; }
      await freezePlay(page, 0);
      await waitIdle(page, tag + ' fixture');
      // 手机技能列放不下时先展开「更多技能」，保证副将主公技灰行可见
      await page.evaluate(() => { const m = document.querySelector('#me-skills .skill-more'); if (m) m.click(); });
      await sleep(350);
      const skill = await page.evaluate(() => {
        const row = document.querySelector('#me-skills .skill-row.is-inactive');
        return {
          inactive: !!row,
          name: row ? (row.querySelector('.sk-name') || {}).textContent || '' : '',
          note: row ? (row.querySelector('.sk-note') || {}).textContent || '' : '',
          strike: row ? getComputedStyle(row.querySelector('.sk-name')).textDecorationLine : '',
          groups: document.querySelectorAll('#me-skills .skill-group-title').length,
        };
      });
      if (!skill.inactive || !/激将/.test(skill.name)) problems.push(tag + ' fixture 技能列未显示激将灰行：' + JSON.stringify(skill));
      if (!/副将主公技不生效/.test(skill.note)) problems.push(tag + ' fixture 缺少不生效标注');
      if (!/line-through/.test(skill.strike)) problems.push(tag + ' fixture 激将未划线：' + skill.strike);
      const files = [];
      await shot(page, path.join(OUT, '10b_fixture_skill_' + tag + '.jpg'), files);
      // 长按玩家头像打开详情
      const pr = await page.evaluate(() => { const r = document.querySelector('#me-portrait').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.move(pr.x, pr.y);
      await page.mouse.down();
      await sleep(700);
      await page.mouse.up();
      await sleep(300);
      // 详情弹层内容可滚动：滚到副将主公技那一条，保证截图里看得到灰字删除线
      await page.evaluate(() => {
        const body = document.querySelector('.general-info-modal .modal-body');
        if (body) body.scrollTop = body.scrollHeight;
      });
      await sleep(250);
      const det = await page.evaluate(() => {
        const inact = document.querySelector('.gi-skill.is-inactive');
        const ir = inact ? inact.getBoundingClientRect() : null;
        return {
          open: !!document.querySelector('.general-info-modal'),
          inactive: Array.from(document.querySelectorAll('.gi-skill.is-inactive')).map((e) => ({ text: e.textContent, strike: getComputedStyle(e.querySelector('b')).textDecorationLine })),
          count: document.querySelectorAll('.gi-skill').length,
          labels: document.querySelectorAll('.gi-from').length,
          inView: !!ir && ir.bottom > 0 && ir.top < innerHeight && ir.width > 10 && ir.height > 10,
        };
      });
      if (!det.open) problems.push(tag + ' fixture 详情未打开');
      if (!det.inactive.some((x) => /激将/.test(x.text))) problems.push(tag + ' fixture 详情缺少激将灰行');
      if (!det.inView) problems.push(tag + ' fixture 详情激将不在可视区（滚动到底后仍不可见）');
      if (det.labels !== 0) problems.push(tag + ' fixture 详情仍有主/副标签');
      await shot(page, path.join(OUT, '10b_fixture_detail_' + tag + '.jpg'), files);
      report.push({ tag, scene: 'fixture', skill, det, injected: true, files });
      await page.close();
      console.log('OK fixture', tag);
    }
  }

  fs.writeFileSync(path.join(OUT, '10b_seatmark_shots.json'), JSON.stringify({ generated: new Date().toISOString(), problems, report }, null, 1));
  if (problems.length) {
    console.error('PROBLEMS', JSON.stringify(problems, null, 1));
    process.exitCode = 1;
  }
  console.log('DONE', report.length);
  await browser.close();
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
