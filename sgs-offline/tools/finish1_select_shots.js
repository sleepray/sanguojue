#!/usr/bin/env node
/* 1.1.0 收尾1 · 选将页底栏布局取证
 * 7 视口 × 选中 0/1/2 张，共 21 张；保存前断言：
 *  1) 场景 = select；
 *  2) 空闲（无阶段大字/飞行牌/浮字/瞄准线/五谷/toast）；
 *  3) 底栏可见子元素在同一行（不换行），且返回 / 体力预览 / 操作组都在底栏内；
 *  4) 候选区高度不小于底栏单行时的基准（不被挤压）。
 * 输出 out/ui/b10b/10b_select_dual_{n}_{w}x{h}.jpg
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  [792, 323], [720, 619], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [1280, 800], [1376, 1032],
];
const IDLE = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line',
  '.skill-line', '.phase-banner.is-on', '.aim-layer path', '.wugu-tray.is-on', '.wugu-tray.is-picking',
];
const rows = [];
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';

async function waitIdle(page) {
  // U7：统一空闲断言（选将页；阶段 orbit 在 #screen-game 内不可见）
  await idle.assertIdle(page, '选将截图', 20000);
  return { idle: true, residue: [] };
}

async function sceneOf(page) {
  return page.evaluate(() => {
    const on = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active'));
    return on ? on.id.replace('screen-', '') : null;
  });
}

async function capture(page, name, scene) {
  const cur = await sceneOf(page);
  if (cur !== scene) throw new Error(name + ' 场景不符：期望 ' + scene + '，实际 ' + cur);
  const idle = await waitIdle(page);
  if (!idle.idle) throw new Error(name + ' 空闲断言失败：' + JSON.stringify(idle.residue));
  if (scene === 'select') {
    const content = await page.evaluate(() => {
      const cards = document.querySelectorAll('#general-row .gcard').length;
      const foot = document.querySelector('#screen-select .sel-foot');
      const vis = foot ? getComputedStyle(foot).display !== 'none' : false;
      return { cards, footVisible: vis };
    });
    if (!content.cards || !content.footVisible) throw new Error(name + ' 选将内容断言失败：' + JSON.stringify(content));
  }
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 72 });
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
  rows.push({ file: 'out/ui/b10b/' + name, time: new Date().toISOString(), commit: COMMIT, md5, assertions: 'scene=select; idle; cards>0; footVisible' });
  console.log('SHOT', name, md5);
}

async function openDualSelect(page, w, h, opts) {
  const o = opts || {};
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  // U8：三连图固定同一局，且必须是主公两步选将（第 2 张拍第二步副将动态候选）。
  // 主公身份随机，重开直到抽到主公；mode 走 URL 参数，dual 在菜单里点开（同页启动）。
  for (let attempt = 0; attempt < 24; attempt++) {
    await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'load' });
    await sleep(450);
    await page.evaluate(() => {
      // ?screen=home 会在 readParams 之前 return，URL 的 mode 不生效；必须在菜单里点 5p。
      const m = document.querySelector('#seg-mode [data-mode="5p"]'); if (m) m.click();
    });
    await sleep(120);
    await page.evaluate(() => {
      const d = document.querySelector('#seg-dual [data-dual="on"]');
      if (d && !d.classList.contains('is-on')) d.click();
      const s = document.getElementById('btn-start');
      if (s) s.click();
    });
    await page.waitForFunction(() => globalThis.SGS_UI && SGS_UI._state().pending && SGS_UI._state().pending.req.type === 'chooseGeneral', { timeout: 12000 });
    await sleep(320);
    const info = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const req = s.pending.req;
      const me = g.players[g.humanSeat];
      return { role: me.role, mode: g.mode, dual: !!g.dualMode, players: g.players.length, step: req.dualStep || '', seed: g.seed };
    });
    if (info.mode !== '5p' || !info.dual || info.players !== 5) throw new Error('选将场景模式错误：' + JSON.stringify(info));
    if (o.anyRole) {
      // 禁用原因取证需要「非主公」单请求双选：主公两步的第一步不适用
      if (info.role !== 'lord') return info;
    } else if (info.role === 'lord' && info.step === 'main') return info;
    console.log('REOPEN_SELECT', w + 'x' + h, 'role=' + info.role, 'step=' + info.step);
  }
  throw new Error(w + 'x' + h + ' 24 次未抽到主公两步选将');
}

async function assertSelectMore(page, name) {
  const m = await page.evaluate(() => {
    const sc = document.getElementById('select-scroll');
    const more = document.getElementById('select-more');
    const nEl = document.getElementById('select-more-n');
    const sr = sc.getBoundingClientRect();
    const cards = [...document.querySelectorAll('#general-row .gcard')];
    const clipped = cards.filter((c) => {
      const b = c.getBoundingClientRect();
      return !(b.width > 1 && b.height > 1 && b.top >= sr.top - 1 && b.bottom <= sr.bottom + 1 && b.left >= sr.left - 1 && b.right <= sr.right + 1);
    }).length;
    return { cards: cards.length, scrollH: sc.scrollHeight, clientH: sc.clientHeight, clipped, hidden: more ? more.hidden : null, n: nEl ? Number(nEl.textContent) : null };
  });
  const need = m.scrollH > m.clientH + 4 && m.clipped > 0;
  if (need && (m.hidden || m.n !== m.clipped)) throw new Error(name + ' 选将溢出提示断言失败：' + JSON.stringify(m));
  if (!need && m.hidden === false) throw new Error(name + ' 无需滚动却显示「还有N张」：' + JSON.stringify(m));
  console.log('SELECT_MORE', name, JSON.stringify(m));
  return m;
}

async function snapSelect(page) {
  return page.evaluate(() => {
    const s = SGS_UI._state(); const g = s.game; const req = s.pending && s.pending.req;
    const me = g.players[g.humanSeat];
    const all = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]);
    const byId = (id) => all.find((x) => x.id === id);
    const cands = (req && req.candidates || []).map((x) => ({ id: x.id, name: x.name, label: SGS_DATA.generalLabel(x), hp: x.hp, lordSkill: (x.skills || []).some((sk) => SGS_DATA.SKILLS[sk] && SGS_DATA.SKILLS[sk].lord) }));
    const picked = [...document.querySelectorAll('#general-row .gcard.is-picked')].map((c) => c.dataset.index);
    return {
      seed: g.seed, mode: g.mode, dual: !!g.dualMode, role: me.role,
      step: req && req.dualStep || '', stepIndex: req && req.dualStepIndex || 0, stepTotal: req && req.dualStepTotal || 0,
      reason: req && req.reason || '', picked: picked.map(Number), cands,
      title: (document.getElementById('select-title') || {}).textContent || '',
      hint: (document.getElementById('select-hint') || {}).textContent || '',
    };
  });
}

// 底栏单行断言：所有可见直接子元素垂直中心落在同一行，且都在 .sel-foot 内
async function assertPickedMarks(page, name) {
  const m = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#general-row .gcard')].filter((c) => c.classList.contains('is-picked'));
    const out = cards.map((c) => {
      const mark = c.querySelector('.gc-picked-mark');
      const cr = c.getBoundingClientRect(), mr = mark ? mark.getBoundingClientRect() : null;
      return {
        cls: c.className,
        text: mark ? mark.textContent : '',
        visible: !!mark && getComputedStyle(mark).display !== 'none' && mr.width > 10 && mr.height > 8,
        inside: !!mr && mr.left >= cr.left - 1 && mr.right <= cr.right + 1 && mr.top >= cr.top - 1 && mr.bottom <= cr.bottom + 1,
      };
    });
    return { count: cards.length, marks: out };
  });
  const expect = arguments[3] || { count: 2, texts: '主将/副将' };
  if (m.count !== expect.count) throw new Error(name + ' 选中卡片数=' + m.count + '（期望 ' + expect.count + '）');
  const texts = m.marks.map((x) => x.text).sort().join('/');
  if (texts !== expect.texts) throw new Error(name + ' 主副角标文本异常：' + JSON.stringify(m.marks));
  if (!m.marks.every((x) => x.visible && x.inside)) throw new Error(name + ' 主副角标不可见或越界：' + JSON.stringify(m.marks));
  return m;
}

async function assertFootOneRow(page, name, w) {
  const m = await page.evaluate(() => {
    const foot = document.querySelector('#screen-select .sel-foot');
    if (!foot) return { ok: false, why: 'no foot' };
    const fb = foot.getBoundingClientRect();
    const kids = [...foot.children].filter((el) => {
      const c = getComputedStyle(el);
      return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && el.getBoundingClientRect().width > 1 && c.position !== 'absolute' && c.position !== 'fixed';
    }).map((el) => {
      const r = el.getBoundingClientRect();
      return { cls: el.id || el.className, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
    });
    const tops = kids.map((k) => k.y), bottoms = kids.map((k) => k.bottom);
    const rowsSpan = Math.max.apply(null, bottoms) - Math.min.apply(null, tops);
    const footH = Math.round(fb.height);
    const inside = kids.every((k) => k.x >= fb.x - 1 && k.x + k.w <= fb.x + fb.width + 1 && k.y >= fb.y - 1 && k.bottom <= fb.bottom + 1);
    const picked = document.getElementById('select-picked');
    const pickedOverflow = picked ? picked.scrollWidth > picked.clientWidth + 1 : true;
    const scrollH = Math.round((document.querySelector('#select-scroll') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height);
    return { ok: rowsSpan <= 52, rowsSpan, footH, inside, pickedOverflow, scrollH, kids };
  });
  if (!m.ok || m.rowsSpan > 52 || !m.inside || m.pickedOverflow) {
    throw new Error(name + ' 底栏单行/溢出断言失败：' + JSON.stringify(m));
  }
  if (w <= 792 && m.scrollH < 200) throw new Error(name + ' 候选区被挤压，scrollH=' + m.scrollH);
  console.log('LAYOUT', name, 'rowSpan=' + m.rowsSpan, 'footH=' + m.footH, 'scrollH=' + m.scrollH, 'pickedOverflow=' + m.pickedOverflow);
  return m;
}

async function captureBanReasons(page, tag) {
  // 3.2：选将卡禁用原因。为了让「同一人物」「与 X 禁配」「神将只能做副将」同时出现，
  // 这里把候选换成真实武将对象（吕布/神·吕布/张飞），不使用改名或伪技能。
  const injected = await page.evaluate(() => {
    const s = SGS_UI._state(); const req = s.pending && s.pending.req; const g = s.game;
    if (!req || req.type !== 'chooseGeneral') return null;
    const all = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]);
    const pick = (n, pack) => all.find((x) => x.name === n && (!pack || x.pack === pack));
    const lv = pick('吕布', '标准') || all.find((x) => x.name === '吕布' && x.pack !== '神');
    const god = all.find((x) => x.name === '吕布' && x.pack === '神') || all.find((x) => x.pack === '神');
    const zf = pick('张飞');
    if (!lv || !god || !zf) return null;
    req.candidates = [lv, god, zf].concat((req.candidates || []).filter((c) => ['吕布', '神·吕布', '张飞'].indexOf(c.name) < 0)).slice(0, 6);
    SGS_UI.render(g);
    return req.candidates.map((c) => c.name);
  });
  if (!injected) throw new Error(tag + ' 禁用原因候选注入失败');
  await sleep(150);
  // W4（复核4）：候选区需要滚动时必须有「↓ 还有 N 张」，N = 未完整露出的卡数。
  const hint = await page.evaluate(() => {
    const sc = document.getElementById('select-scroll');
    const more = document.getElementById('select-more');
    const nEl = document.getElementById('select-more-n');
    const sr = sc.getBoundingClientRect();
    const cards = [...document.querySelectorAll('#general-row .gcard')];
    const clipped = cards.filter((c) => {
      const b = c.getBoundingClientRect();
      return !(b.width > 1 && b.height > 1 && b.top >= sr.top - 1 && b.bottom <= sr.bottom + 1 && b.left >= sr.left - 1 && b.right <= sr.right + 1);
    }).length;
    return { cards: cards.length, scrollH: sc.scrollHeight, clientH: sc.clientHeight, clipped, hidden: more ? more.hidden : null, n: nEl ? Number(nEl.textContent) : null };
  });
  const needHint = hint.scrollH > hint.clientH + 4 && hint.clipped > 0;
  if (needHint && (hint.hidden || hint.n !== hint.clipped)) {
    throw new Error(tag + ' 选将溢出提示断言失败：' + JSON.stringify(hint));
  }
  if (!needHint && hint.hidden === false) {
    throw new Error(tag + ' 无需滚动却显示「还有N张」：' + JSON.stringify(hint));
  }
  console.log('SELECT_MORE', tag, JSON.stringify(hint));
  const before = await page.evaluate(() => Array.from(document.querySelectorAll('#general-row .gcard[data-ban-reason]')).map((c) => ({ name: (c.querySelector('.gc-name') || {}).textContent || '', reason: c.getAttribute('data-ban-reason') })).filter((x) => x.reason));
  const f1 = path.join(OUT, '10b_select_ban_god_' + tag + '.jpg');
  await page.screenshot({ path: f1, type: 'jpeg', quality: 72 });
  // 选吕布做主将：神·吕布 = 同一人物；张飞 = 与吕布禁配
  await page.evaluate(() => { const c = document.querySelectorAll('#general-row .gcard')[0]; if (c) c.click(); });
  await sleep(250);
  const after = await page.evaluate(() => Array.from(document.querySelectorAll('#general-row .gcard[data-ban-reason]')).map((c) => ({ name: (c.querySelector('.gc-name') || {}).textContent || '', reason: c.getAttribute('data-ban-reason'), picked: c.classList.contains('is-picked'), dis: c.getAttribute('aria-disabled') })).filter((x) => x.reason));
  console.log('BANDBG', tag, JSON.stringify(before), '=>', JSON.stringify(after), 'picked=', await page.evaluate(() => document.querySelectorAll('#general-row .gcard.is-picked').length));
  const kinds = new Set(after.map((x) => x.reason));
  const f2 = path.join(OUT, '10b_select_ban_' + tag + '.jpg');
  await page.screenshot({ path: f2, type: 'jpeg', quality: 72 });
  if (![...kinds].some((x) => /^与/.test(x)) || ![...kinds].some((x) => x === '同一人物')) {
    throw new Error(tag + ' 未同时出现「与 X 禁配」「同一人物」：' + JSON.stringify(after));
  }
  rows.push({ scene: 'select-ban', tag, commit: COMMIT, injected, hint, before, after, files: [f1, f2] });
  console.log('BAN', tag, JSON.stringify(after));
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  const page = await browser.newPage();
  for (const [w, h] of VIEWPORTS) {
    if (ONLY && ONLY !== w + 'x' + h) continue;
    const info = await openDualSelect(page, w, h);
    const tag = w + 'x' + h;
    // 同一局连续三个状态：
    //   _0 = 第一步（选主将）未选
    //   _1 = 第一步已选 1 张主将（确认按钮可用）
    //   _2 = 第二步（选副将）动态普通候选、未选
    const st0 = await snapSelect(page);
    await capture(page, '10b_select_dual_0_' + tag + '.jpg', 'select');
    await assertFootOneRow(page, '10b_select_dual_0_' + tag + '.jpg', w);
    await assertSelectMore(page, '10b_select_dual_0_' + tag + '.jpg');
    if (st0.step !== 'main' || st0.picked.length !== 0) throw new Error(tag + ' 第 1 状态不是主公第一步未选：' + JSON.stringify(st0));

    // 选第一张合法主将
    await page.evaluate(() => {
      const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
      if (c) c.click();
    });
    await sleep(300);
    const st1 = await snapSelect(page);
    if (st1.step !== 'main' || st1.picked.length !== 1) throw new Error(tag + ' 第 2 状态不是第一步已选 1 张：' + JSON.stringify(st1));
    await capture(page, '10b_select_dual_1_' + tag + '.jpg', 'select');
    await assertFootOneRow(page, '10b_select_dual_1_' + tag + '.jpg', w);
    await assertSelectMore(page, '10b_select_dual_1_' + tag + '.jpg');
    await assertPickedMarks(page, '10b_select_dual_1_' + tag + '.jpg', w, { count: 1, texts: '主将' });

    // 确认主将 → 第二步副将动态候选
    const confirmed = await page.evaluate(() => {
      const b = document.getElementById('btn-general-confirm');
      if (b && !b.disabled) { b.click(); return true; }
      return false;
    });
    if (!confirmed) throw new Error(tag + ' 第一步确认按钮不可用');
    await page.waitForFunction(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      return !!(req && req.type === 'chooseGeneral' && req.dualStep === 'sub');
    }, { timeout: 8000 });
    await sleep(300);
    const st2 = await snapSelect(page);
    if (st2.step !== 'sub' || st2.picked.length !== 0) throw new Error(tag + ' 第 3 状态不是第二步副将未选：' + JSON.stringify(st2));
    if (st2.cands.some((c) => c.lordSkill)) throw new Error(tag + ' 第二步候选含主公技武将：' + JSON.stringify(st2.cands.filter((c) => c.lordSkill)));
    const mainPerson = st1.cands[st1.picked[0]] && st1.cands[st1.picked[0]].name;
    if (st2.cands.some((c) => c.name === mainPerson)) throw new Error(tag + ' 第二步候选含主将同人物：' + mainPerson);
    if (!st2.cands.length) throw new Error(tag + ' 第二步候选为空');
    await capture(page, '10b_select_dual_2_' + tag + '.jpg', 'select');
    await assertFootOneRow(page, '10b_select_dual_2_' + tag + '.jpg', w);
    await assertSelectMore(page, '10b_select_dual_2_' + tag + '.jpg');
    rows.push({ scene: 'select-trio-same-game', tag, commit: COMMIT, seed: info.seed, states: [st0, st1, st2], files: ['10b_select_dual_0_' + tag + '.jpg', '10b_select_dual_1_' + tag + '.jpg', '10b_select_dual_2_' + tag + '.jpg'] });
    console.log('TRIO', tag, 'seed=' + info.seed, 'main=' + mainPerson, 'subCands=' + st2.cands.length);
  }
  for (const [w, h] of [[792, 323], [1280, 800]]) {
    // 主公两步选将的候选过滤规则不同（第二步没有主公技武将），禁用原因取证要用非主公局
    for (let attempt = 0; attempt < 10; attempt++) {
      await openDualSelect(page, w, h, { anyRole: true });
      break;
    }
    // 禁配取证依赖真实候选里没有「吕布/神·吕布/张飞」已被其他玩家占用；抽到占用时换一局重来。
    let banOK = false, banErr = null;
    for (let attempt = 0; attempt < 6 && !banOK; attempt++) {
      try { await captureBanReasons(page, w + 'x' + h); banOK = true; }
      catch (e) { banErr = e; console.log('BANRETRY', w + 'x' + h, e.message.slice(0, 100)); await openDualSelect(page, w, h, { anyRole: true }); }
    }
    if (!banOK) throw banErr;
  }
  await browser.close();
  const idxPath = path.join(OUT, 'index-select.json');
  fs.writeFileSync(idxPath, JSON.stringify(rows, null, 2));
  console.log('\nDONE ' + rows.length + ' shots -> ' + OUT);
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
