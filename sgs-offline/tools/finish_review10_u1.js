#!/usr/bin/env node
/* 复核10 U1：身份局官方顺序选将的 10 张页面证据（真实页面 + 8899）。
 *
 * 场景（1280×800 与 792×323 各一遍，共 10 张）：
 *   1) 菜单：只开标准包 + 8p + 双将，断言 #menu-note 的候选数=3（其他角色）/主公第二步 3 张；
 *   2) 主公第一步：人类主公，标题「选择主将」，候选 5 张（标准包主公候选），按钮「确定主将」；
 *   3) 主公第二步：选定主将后，标题「选择副将」，候选 3 张（draftLordSubPer 公式），按钮「确定副将」；
 *   4) 非主公等待态：人类不是主公，主公选完前标题「等待主公选将」、0 张候选、提示可见；
 *   5) 非主公拿到候选：同局继续，主公两步选完后人类拿到 3 张候选（其他角色张数）。
 *
 * 浏览器锁：跑前 mkdir out/.browser.lock（被占用就 sleep 重试，最多 30 分钟），跑完 rmdir。
 * 8899 由外部服务提供，本脚本不启动/不关闭它。不 git commit。
 *
 * 用法：node tools/finish_review10_u1.js [--base=http://127.0.0.1:8899/] [--only=1280x800]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));

// 先加载引擎，纯本地算「人类是主公 / 不是主公」的 seed，避免页面里盲试。
const JS = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(JS, f + '.js'));

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'latest');
const LOCK = path.join(ROOT, 'out', '.browser.lock');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const BASE = String(argv.base || process.env.QA_BASE || 'http://127.0.0.1:8899/');
const ONLY = argv.only ? String(argv.only) : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  { name: '1280x800', width: 1280, height: 800 },
  { name: '792x323', width: 792, height: 323 },
];

let pass = 0, fail = 0;
function ok(cond, label, detail) {
  if (cond) { pass++; console.log('PASS ' + label + ' :: ' + (detail || '')); }
  else { fail++; console.log('FAIL ' + label + ' :: ' + (detail || '')); }
  return !!cond;
}

/* ---------------- 浏览器锁 ---------------- */
async function acquireLock() {
  const end = Date.now() + 30 * 60 * 1000;
  let waited = 0;
  while (Date.now() < end) {
    try { fs.mkdirSync(LOCK); return waited; } catch (e) { /* 被占用 */ }
    waited += 5000;
    if (waited % 60000 === 0) console.log('[LOCK] 等待 out/.browser.lock … ' + waited / 1000 + 's');
    await sleep(5000);
  }
  throw new Error('抢锁超时（30 分钟）：out/.browser.lock 一直没释放');
}
function releaseLock() { try { fs.rmdirSync(LOCK); } catch (e) { /* ignore */ } }

/* ---------------- 引擎侧：找 seed ---------------- */
function pickSeeds() {
  let lordSeed = null, otherSeed = null;
  for (let seed = 20261201; seed < 20261400 && (lordSeed == null || otherSeed == null); seed++) {
    const g = new SGS.Game({ mode: '8p', dual: true, packs: ['标准'], seed, humanSeat: 0, onUpdate() {} });
    g.pause = async () => {};
    g.setup();
    const role = g.players[0].role;
    if (role === 'lord' && lordSeed == null) lordSeed = seed;
    if (role !== 'lord' && otherSeed == null) otherSeed = seed;
  }
  if (lordSeed == null || otherSeed == null) throw new Error('找不到主公/非主公 seed');
  return { lordSeed, otherSeed };
}

/* ---------------- 页面操作 ---------------- */
async function openMenu(page, pace) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate((paceArg) => {
    const mode = document.querySelector('#seg-mode [data-mode="8p"]');
    if (mode && !mode.classList.contains('is-on')) mode.click();
    const dual = document.querySelector('#seg-dual [data-dual="on"]');
    if (dual && !dual.classList.contains('is-on')) dual.click();
    // 只开标准包
    document.querySelectorAll('#row-packs [data-pack]').forEach((b) => {
      const want = b.dataset.pack === '标准';
      const on = b.classList.contains('is-on');
      if (want !== on) b.click();
    });
    const paceBtn = document.querySelector('#seg-pace [data-pace="' + paceArg + '"]');
    if (paceBtn && !paceBtn.classList.contains('is-on')) paceBtn.click();
  }, pace || 'fast');
  await page.waitForFunction(() => {
    const n = document.getElementById('menu-note');
    return n && /名武将/.test(n.textContent || '');
  }, { timeout: 10000 });
  // 页面切屏有淡入过渡：等菜单真正 opacity=1 再截图，否则会拍到半透明暗帧。
  await page.waitForFunction(() => {
    const s = document.getElementById('screen-menu');
    if (!s) return false;
    const cs = getComputedStyle(s);
    return cs.display !== 'none' && Number(cs.opacity) >= 0.99;
  }, { timeout: 5000 });
  await sleep(260);
  // 792×323 菜单内容可能超出左栏：只有候选数说明行真实可见时才滚动，
  // 否则（短横屏 CSS display:none）滚动只会把模式行滚出画面。
  await page.evaluate(() => {
    const box = document.querySelector('#screen-menu .b5-left') || document.querySelector('#menu-box');
    const note = document.getElementById('menu-note');
    if (!box || !note) return;
    if (getComputedStyle(note).display === 'none') return;
    const nb = note.getBoundingClientRect(), bb = box.getBoundingClientRect();
    if (nb.bottom > bb.bottom - 4 || nb.top < bb.top) box.scrollTop = box.scrollHeight;
  });
  await sleep(220);
}

async function startWithSeed(page, seed) {
  await page.evaluate((s) => {
    const n = Date.now;
    Date.now = () => s;
    document.getElementById('btn-start').click();
    Date.now = n;
  }, seed);
}

async function assertVisible(page, sel, label) {
  const r = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { ok: false, reason: 'missing' };
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (!(b.width > 2 && b.height > 2)) return { ok: false, reason: 'rect=' + Math.round(b.width) + 'x' + Math.round(b.height) };
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.3) {
      return { ok: false, reason: 'style display=' + cs.display + ' visibility=' + cs.visibility + ' opacity=' + cs.opacity };
    }
    const x = b.left + b.width / 2, y = b.top + b.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { ok: false, reason: 'offscreen center ' + Math.round(x) + ',' + Math.round(y) };
    const hit = document.elementFromPoint(x, y);
    if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) return { ok: false, reason: 'hit=' + (hit ? hit.className || hit.tagName : 'null') };
    return { ok: true, reason: 'rect=' + Math.round(b.width) + 'x' + Math.round(b.height) };
  }, sel);
  ok(r.ok, 'VISIBLE ' + label, r.reason);
  if (!r.ok) throw new Error(label + ' 不可见：' + r.reason);
  return r;
}

async function shot(page, file, expect, record) {
  const fp = path.join(OUT, file);
  await page.screenshot({ path: fp, type: 'jpeg', quality: 70 });
  const st = fs.statSync(fp);
  record.images.push({ file: rel(fp), expect, bytes: st.size });
  console.log('SHOT ' + rel(fp) + ' :: ' + expect + '（' + Math.round(st.size / 1024) + 'KB）');
}

async function readSelect(page) {
  return page.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const cards = document.querySelectorAll('#general-row .general-card');
    const g = window.SGS_UI && SGS_UI._state ? SGS_UI._state().game : null;
    const req = window.SGS_UI && SGS_UI._state ? (SGS_UI._state().pending || {}).req : null;
    return {
      screen: (q('#screen-select') || {}).className || '',
      title: (q('#select-title') || {}).textContent || '',
      hint: (q('#select-hint') || {}).textContent || '',
      cards: cards.length,
      confirm: (q('#btn-general-confirm') || {}).textContent || '',
      role: (q('#select-role') || {}).textContent || '',
      meRole: g && g.players && g.players[g.humanSeat] ? g.players[g.humanSeat].role : '',
      reqStep: req ? (req.dualStep || '') : '',
      reqCands: req && req.candidates ? req.candidates.length : 0,
      per: g ? g._draftPer : 0,
      subPer: g ? g._draftSubPer : 0,
    };
  });
}

/* ---------------- 各场景 ---------------- */
async function runViewport(browser, vp, seeds) {
  const record = { viewport: vp.name, images: [], pass: 0, fail: 0 };
  const page = await browser.newPage();
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
  try {
    /* 1) 菜单：只开标准包 + 8p + 双将 */
    // 清掉测试遗留的自动档，避免菜单出现「继续游戏」把设置区挤走（截图只取证菜单设置）。
    await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.evaluate(() => {
      try {
        ['sgs.save.auto', 'sgs.save.v1', 'sgs.save.slot1', 'sgs.save.slot2', 'sgs.save.slot3'].forEach((k) => localStorage.removeItem(k));
      } catch (e) { /* ignore */ }
    });
    await openMenu(page);
    const menu = await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      return {
        note: (q('#menu-note') || {}).textContent || '',
        mode: (q('#seg-mode .is-on') || {}).dataset ? q('#seg-mode .is-on').dataset.mode : '',
        dual: (q('#seg-dual .is-on') || {}).dataset ? q('#seg-dual .is-on').dataset.dual : '',
        packs: Array.prototype.map.call(document.querySelectorAll('#row-packs [data-pack].is-on'), (b) => b.dataset.pack),
      };
    });
    ok(menu.mode === '8p' && menu.dual === 'on', '菜单 8p+双将已选中', 'mode=' + menu.mode + ' dual=' + menu.dual);
    ok(menu.packs.length === 1 && menu.packs[0] === '标准', '菜单只开标准包', 'packs=' + JSON.stringify(menu.packs));
    ok(/其他角色；主公第二步 3 张/.test(menu.note) && /3 张候选/.test(menu.note), '菜单候选数=3（其他角色）/第二步 3 张', menu.note.slice(0, 90));
    // 792×323 短横屏按现有 CSS（css/style.css:3994）隐藏 #menu-note；不改 CSS，
    // 图内说明写清楚，张数证据由 1280 菜单图 + 各选将页实际候选承担。
    const noteShown = await page.evaluate(() => {
      const n = document.getElementById('menu-note');
      if (!n) return false;
      const cs = getComputedStyle(n), b = n.getBoundingClientRect();
      return cs.display !== 'none' && b.width > 2 && b.height > 2;
    });
    await assertVisible(page, '#btn-start', '开始游戏按钮');
    if (noteShown) {
      await assertVisible(page, '#menu-note', '菜单候选数说明');
      await shot(page, 'r10_u1_menu_' + vp.name + '.jpg',
        '菜单（只开标准包+8p+双将）候选数=3（其他角色）/主公第二步=3 张，mode=8p dual=on packs=[标准]', record);
    } else {
      ok(noteShown === false, '792 菜单候选数说明按现有短横屏 CSS 隐藏', 'css/style.css:3994 display:none；设置仍可见');
      await assertVisible(page, '#row-packs', '武将包设置区');
      await shot(page, 'r10_u1_menu_' + vp.name + '.jpg',
        '菜单（只开标准包+8p+双将）设置与「开始游戏」副标题可见；792 短横屏 #menu-note 按现有 CSS（css/style.css:3994）隐藏，候选数以 r10_u1_menu_1280x800.jpg 与 792 选将页实测为准（主公第一步 5 / 第二步 3 / 其他角色 3）', record);
    }

    /* 2+3) 人类主公：第一步、第二步 */
    await openMenu(page);
    await startWithSeed(page, seeds.lordSeed);
    await page.waitForFunction(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const r = s && s.pending && s.pending.req;
      return r && r.type === 'chooseGeneral' && r.dualStep === 'main';
    }, { timeout: 20000 });
    let sel = await readSelect(page);
    ok(/选择主将/.test(sel.title) && sel.reqStep === 'main', '主公第一步=选择主将', 'title=' + sel.title + ' step=' + sel.reqStep);
    ok(sel.cards === 5 && sel.reqCands === 5, '主公第一步候选=5 张', 'cards=' + sel.cards + ' req=' + sel.reqCands);
    ok(/确定主将/.test(sel.confirm), '主公第一步按钮=确定主将', sel.confirm);
    await assertVisible(page, '#screen-select.is-active', '选将页（主公第一步）');
    await assertVisible(page, '#general-row .general-card', '主公第一步第一张候选');
    await assertVisible(page, '#btn-general-confirm', '确定主将按钮');
    await shot(page, 'r10_u1_lord_main_' + vp.name + '.jpg',
      '主公第一步：标题=选择主将，候选 5 张，按钮=确定主将（disabled）', record);

    // 点第一张 → 确定主将 → 第二步副将
    await page.evaluate(() => document.querySelector('#general-row .general-card[data-index="0"]').click());
    await sleep(120);
    await page.waitForFunction(() => {
      const b = document.getElementById('btn-general-confirm');
      return b && !b.disabled;
    }, { timeout: 5000 });
    await page.evaluate(() => document.getElementById('btn-general-confirm').click());
    await page.waitForFunction(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const r = s && s.pending && s.pending.req;
      return r && r.type === 'chooseGeneral' && r.dualStep === 'sub';
    }, { timeout: 10000 });
    sel = await readSelect(page);
    ok(/选择副将/.test(sel.title) && sel.reqStep === 'sub', '主公第二步=选择副将', 'title=' + sel.title + ' step=' + sel.reqStep);
    ok(sel.cards === 3 && sel.reqCands === 3 && sel.subPer === 3, '主公第二步候选=3 张（公式）', 'cards=' + sel.cards + ' req=' + sel.reqCands + ' subPer=' + sel.subPer);
    ok(/确定副将/.test(sel.confirm), '主公第二步按钮=确定副将', sel.confirm);
    ok(/请选择副将/.test(sel.hint) || /点击卡片选择副将/.test(sel.hint), '主公第二步提示=点击卡片选择副将', sel.hint);
    await assertVisible(page, '#general-row .general-card', '主公第二步第一张候选');
    await assertVisible(page, '#select-title', '选择副将标题');
    await shot(page, 'r10_u1_lord_sub_' + vp.name + '.jpg',
      '主公第二步：标题=选择副将，候选 3 张，按钮=确定副将', record);

    /* 4) 非主公等待态 → 5) 拿到候选 */
    // 等待态要给截图留出时间：起局用「慢」节奏，AI 主公两步各约 2.2s。
    await openMenu(page, 'slow');
    await startWithSeed(page, seeds.otherSeed);
    await page.waitForFunction(() => {
      const el = document.getElementById('select-title');
      return el && /等待主公选将/.test(el.textContent || '');
    }, { timeout: 20000 });
    let wait = await readSelect(page);
    ok(/等待主公选将/.test(wait.title), '非主公等待态=等待主公选将', 'title=' + wait.title);
    ok(wait.cards === 0 && wait.reqCands === 0, '等待态候选=0 张', 'cards=' + wait.cards + ' req=' + wait.reqCands);
    ok(/主公正在选将/.test(wait.hint), '等待态提示=主公正在选将', wait.hint);
    ok(wait.meRole !== 'lord', '人类身份不是主公', 'role=' + wait.meRole);
    await assertVisible(page, '#screen-select.is-active', '选将页（非主公等待）');
    await assertVisible(page, '#select-title', '等待主公选将标题');
    await assertVisible(page, '#select-role', '等待态身份牌');
    ok(await page.evaluate(() => document.querySelectorAll('#general-row .general-card').length === 0), '等待态不渲染候选卡', '');
    await shot(page, 'r10_u1_wait_lord_' + vp.name + '.jpg',
      '非主公等待态：标题=等待主公选将，0 张候选，提示=主公正在选将，请稍候…', record);

    // 让 AI 选将不再等待，等到人类拿到候选（主公两步选完后按座位顺序发）
    await page.evaluate(() => {
      const g = SGS_UI._state().game;
      if (g) {
        (g.agents || []).forEach((a) => { if (a && a.speed != null) a.speed = 0; });
        g.paceFactor = 0;
      }
    });
    await page.waitForFunction(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const r = s && s.pending && s.pending.req;
      return r && r.type === 'chooseGeneral' && r.player && r.player.isHuman &&
        document.querySelectorAll('#general-row .general-card').length > 0;
    }, { timeout: 30000 });
    const got = await readSelect(page);
    ok(got.meRole !== 'lord' && got.cards === 3 && got.per === 3, '非主公拿到候选=3 张（其他角色公式）',
      'cards=' + got.cards + ' per=' + got.per + ' role=' + got.meRole);
    ok(/选择武将/.test(got.title), '拿到候选后标题=选择武将', got.title);
    await assertVisible(page, '#screen-select.is-active', '选将页（非主公拿到候选）');
    await assertVisible(page, '#general-row .general-card', '非主公第一张候选');
    await assertVisible(page, '#select-picked', '非主公已选栏');
    await shot(page, 'r10_u1_candidates_' + vp.name + '.jpg',
      '非主公拿到候选：标题=选择武将，候选 3 张（其他角色张数），身份不是主公', record);
  } finally {
    await page.close().catch(() => {});
  }
  return record;
}


/* ---------------- 真实页面存档验证（--save-check） ----------------
 * A. 主公选将中：等待态存档 → 刷新读自动档 → 仍回到等待态并继续；
 * B. 其他人选将中：人类拿到 3 张候选时存档 → 刷新读档 → 候选 id 集合一致、可继续选完进对局；
 * C. 开局后的自动档不应再保留候选。
 */
async function runSaveCheck(browser, seeds) {
  const out = { checks: [], problems: [] };
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const readAuto = () => page.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('sgs.save.auto') || localStorage.getItem('sgs.save.v1') || 'null'); } catch (e) { return null; }
  });
  try {
    // A. 等待主公选将中存档
    await openMenu(page, 'slow');
    await startWithSeed(page, seeds.otherSeed);
    await page.waitForFunction(() => /等待主公选将/.test((document.getElementById('select-title') || {}).textContent || ''), { timeout: 20000 });
    await sleep(500);
    const saveA = await readAuto();
    const snapA = saveA && saveA.snapshot;
    const da = snapA && snapA.draft;
    const othersA = snapA ? snapA.players.filter((p) => p.role !== 'lord') : [];
    const checkA = {
      hasDraft: !!(da && da.active), phase: da && da.phase, step: da && da.step,
      humanCandidates: snapA ? (snapA.players[snapA.humanSeat].candidates || []).length : -1,
      othersCandidates: othersA.map((p) => (p.candidates || []).length).join(','),
      pool: da ? (da.pool || []).length : -1,
    };
    out.checks.push({ name: 'A 主公选将中存档保留选将阶段', ok: checkA.hasDraft && checkA.phase === 'lord' && checkA.humanCandidates === 0 && /^0(,0)*$/.test(checkA.othersCandidates), detail: checkA });
    // 刷新 → 继续 → 应回到等待态
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('continue-wrap') && !document.getElementById('continue-wrap').classList.contains('is-hidden'), { timeout: 15000 });
    await page.evaluate(() => document.getElementById('btn-continue').click());
    await page.waitForFunction(() => /等待主公选将/.test((document.getElementById('select-title') || {}).textContent || ''), { timeout: 20000 });
    const resumedA = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      return { phase: g && g._draftPhase, active: g && g._draftActive, cards: document.querySelectorAll('#general-row .general-card').length };
    });
    out.checks.push({ name: 'A 刷新读档后仍回到「等待主公选将」并续跑', ok: resumedA.active === true && resumedA.phase === 'lord' && resumedA.cards === 0, detail: resumedA });

    // B. 继续到人类拿到候选（同局），存档后刷新读档
    await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { (g.agents || []).forEach((a) => { if (a && a.speed != null) a.speed = 0; }); g.paceFactor = 0; } });
    await page.waitForFunction(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const r = s && s.pending && s.pending.req;
      return r && r.type === 'chooseGeneral' && r.player && r.player.isHuman && document.querySelectorAll('#general-row .general-card').length > 0;
    }, { timeout: 30000 });
    const beforeB = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      return {
        ids: (Array.prototype.map.call(document.querySelectorAll('#general-row .general-card'), (c) => Number(c.dataset.index))).map((i) => s.pending.req.candidates[i].id).join(','),
        candidates: (g.players[g.humanSeat].candidates || []).map((x) => x.id).join(','),
        phase: g._draftPhase, index: g._draftIndex,
      };
    });
    await sleep(150);
    const saveB = await readAuto();
    const snapB = saveB && saveB.snapshot;
    const db = snapB && snapB.draft;
    const humanB = snapB ? (snapB.players[snapB.humanSeat].candidates || []) : [];
    const checkB = {
      hasDraft: !!(db && db.active), phase: db && db.phase,
      candidatesPreserved: humanB.map((x) => x.id).join(',') === beforeB.candidates,
      count: humanB.length,
      index: db && db.index, order: db && (db.order || []).length,
    };
    out.checks.push({ name: 'B 其他人选将中存档保留 3 张候选且步骤正确', ok: checkB.hasDraft && checkB.phase === 'others' && checkB.candidatesPreserved && checkB.count === 3 && checkB.index === beforeB.index, detail: checkB});
    // 刷新 → 读档 → 候选集合一致 → 选完进对局
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.getElementById('continue-wrap') && !document.getElementById('continue-wrap').classList.contains('is-hidden'), { timeout: 15000 });
    await page.evaluate(() => document.getElementById('btn-continue').click());
    await page.waitForFunction(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const r = s && s.pending && s.pending.req;
      return r && r.type === 'chooseGeneral' && r.player && r.player.isHuman && document.querySelectorAll('#general-row .general-card').length > 0;
    }, { timeout: 30000 });
    const afterB = await page.evaluate(() => {
      const s = SGS_UI._state();
      const req = s.pending && s.pending.req;
      return { ids: (req.candidates || []).map((x) => x.id).join(','), step: req.dualStep || '', title: document.getElementById('select-title').textContent };
    });
    out.checks.push({ name: 'B 刷新读档后候选 id 集合一致且可继续选将', ok: afterB.ids === beforeB.candidates, detail: { before: beforeB.candidates, after: afterB.ids, title: afterB.title } });
    // 选两张合法武将并确定，验证能续跑到开局
    const confirmed = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('#general-row .general-card'));
      const okCards = cards.filter((c) => c.getAttribute('aria-disabled') !== 'true' && !c.classList.contains('is-dual-disabled'));
      if (okCards[0]) okCards[0].click();
      if (okCards[1]) okCards[1].click();
      const b = document.getElementById('btn-general-confirm');
      if (b && !b.disabled) { b.click(); return true; }
      return false;
    });
    await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 30000 });
    const started = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      return { started: !!g.started, generals: g.players.map((p) => (p.general ? p.general.name : '') + (p.secondGeneral ? '+' + p.secondGeneral.name : '')).join('|') };
    });
    out.checks.push({ name: 'B 读档续跑能选完并开局', ok: confirmed && started.started, detail: started });
    // C. 开局后的自动档不应保留候选（回合开始的快照会清空 candidates；等它落盘）
    let snapC = null;
    for (let i = 0; i < 40; i++) {
      const saveC = await readAuto();
      snapC = saveC && saveC.snapshot;
      if (snapC && !snapC.draft) break;
      await sleep(250);
    }
    const candLeft = snapC ? snapC.players.reduce((n, p) => n + (p.candidates || []).length, 0) : -1;
    out.checks.push({ name: 'C 开局后自动档不保留 candidates（不膨胀）', ok: snapC && !snapC.draft && candLeft === 0, detail: { hasDraft: !!(snapC && snapC.draft), candidates: candLeft } });
  } catch (e) {
    out.problems.push(String(e && e.message || e));
  } finally {
    await page.close().catch(() => {});
  }
  const jsonFile = path.join(OUT, 'r10_u1_save_check.json');
  fs.writeFileSync(jsonFile, JSON.stringify(out, null, 1));
  out.checks.forEach((c) => {
    if (c.ok) { pass++; console.log('PASS ' + c.name + ' :: ' + JSON.stringify(c.detail)); }
    else { fail++; console.log('FAIL ' + c.name + ' :: ' + JSON.stringify(c.detail)); }
  });
  out.problems.forEach((p) => { fail++; console.log('FAIL 存档验证中断 :: ' + p); });
  console.log('R10_U1_SAVE_CHECK ' + rel(jsonFile) + ' checks=' + out.checks.length);
  return out;
}

(async () => {
  const seeds = pickSeeds();
  console.log('SEEDS lord=' + seeds.lordSeed + ' other=' + seeds.otherSeed);
  const waited = await acquireLock();
  console.log('[LOCK] 已获得 out/.browser.lock（等待 ' + waited / 1000 + 's）');
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--mute-audio'],
  });
  const startedAt = new Date().toISOString();
  const records = [];
  let fatal = null;
  const needSaveCheck = !!argv['save-check'];
  try {
    if (needSaveCheck) await runSaveCheck(browser, seeds);
    if (!needSaveCheck) for (const vp of VIEWPORTS) {
      if (ONLY && ONLY !== vp.name) continue;
      console.log('\n=== 视口 ' + vp.name + ' ===');
      const before = { pass, fail };
      const rec = await runViewport(browser, vp, seeds);
      rec.pass = pass - before.pass;
      rec.fail = fail - before.fail;
      records.push(rec);
    }
  } catch (e) {
    fatal = String(e && e.stack || e);
    console.log('FAIL 运行中断 :: ' + String(e && e.message || e));
  } finally {
    await browser.close().catch(() => {});
    releaseLock();
  }
  const indexFile = path.join(OUT, 'r10_u1_index.json');
  const summary = {
    tool: 'tools/finish_review10_u1.js', startedAt, base: BASE, seeds, records,
    pass, fail, images: records.reduce((n, r) => n + r.images.length, 0), fatal, saveCheck: needSaveCheck,
  };
  if (!needSaveCheck) fs.writeFileSync(indexFile, JSON.stringify(summary, null, 1));
  console.log('\nR10_U1_INDEX ' + rel(indexFile) + ' images=' + summary.images + ' pass=' + pass + ' fail=' + fail);
  records.forEach((r) => r.images.forEach((im) => console.log('IMG ' + im.file + ' :: ' + im.expect)));
  if (fail || fatal || (!needSaveCheck && summary.images !== 10)) process.exitCode = 1;
})().catch((e) => {
  releaseLock();
  console.error(String(e && e.stack || e));
  process.exit(1);
});
