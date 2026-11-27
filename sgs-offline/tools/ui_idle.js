#!/usr/bin/env node
/* 公共截图空闲断言（U7）。所有截图脚本（含 APK 的 CDP 脚本）必须调用这里，不再各写一份。
 *
 * 覆盖 CLAUDE.md「截图空闲的标准」+ 收尾1续 + U7 指定项：
 *   阶段大字 / 技能大字 / 技能行
 *   飞行中的牌 / 飞行浮字 / 光环 / 拖尾 / 瞄准线 / 铁索线
 *   「+N 牌 / -N 牌」浮字（.flow-float / .fx-float）
 *   toast / autosave toast
 *   判定 / 五谷 / 无懈揭示 / 求桃 / 拼点 / 手牌揭示 浮层
 *   命中特效 / 无懈座位高亮
 *   阶段 orbit（常驻 HUD）：文字为空或「你的回合」之外的其他玩家名视为残留
 *
 * 用法（puppeteer）：
 *   const idle = require('./ui_idle');
 *   await idle.assertIdle(page, 'xx 截图');
 *   await idle.shot(page, file, { label: 'xx' });
 *   选项 allowAim:true —— 选目标请求态允许静态目标指示（CLAUDE 允许，需在证据里单独记录）。
 *
 * 用法（APK / CDP，scripts 里的 ev 是 Runtime.evaluate）：
 *   await idle.assertIdleCdp(ev, 'apk 截图');
 *   const r = await idle.residueCdp(ev);
 */
'use strict';

const IDLE_SELECTORS = [
  // 阶段 / 技能大字
  '.phase-banner.is-on', '.skill-banner.is-on', '.skill-line',
  // 飞行中的牌 / 拖尾 / 浮字 / 光环
  '.flow-card', '.flow-float', '.flow-trail', '.fx-card', '.fx-float', '.fx-ring',
  // 瞄准线 / 铁索
  '.aim-layer path', '.chain-arc', '.chain-line',
  // toast（含自动保存）
  '.toast', '#autosave-toast', '.autosave-toast',
  // 浮层
  '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.wugu-tray.is-on', '.wugu-tray.is-picking',
  // 命中 / 无懈高亮
  '.seat-hit', '.portrait-frame.is-hit', '.seat-wuxie-src', '.seat-wuxie-tgt',
];

/* 页面内执行的残留检测。保持自包含，便于 toString() 后交给 CDP 求值。 */
function residueInPage(sels) {
  const out = [];
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
  };
  sels.forEach((sel) => {
    document.querySelectorAll(sel).forEach((el) => {
      if (visible(el) && out.indexOf(sel) < 0) out.push(sel);
    });
  });
  // 阶段 orbit 是常驻 HUD：只在文字为空或「你的回合」时算空闲，出现其他玩家名/其他阶段大字才算残留。
  const orbit = document.getElementById('phase-orbit');
  if (orbit && visible(orbit)) {
    const sub = (document.querySelector('#phase-orbit .orbit-sub') || {}).textContent || '';
    const t = String(sub).trim();
    if (t && t !== '你的回合' && t !== '你') out.push('orbit:' + t);
  }
  return out;
}

function residue(page) {
  return page.evaluate(residueInPage, IDLE_SELECTORS).catch(() => ['<evaluate failed>']);
}

function filterAllowed(residueList, opts) {
  opts = opts || {};
  let r = residueList.slice();
  if (opts.allowAim) r = r.filter((x) => x !== '.aim-layer path');
  if (opts.allowJudge) r = r.filter((x) => x !== '.judge-overlay.is-on');
  return r;
}

async function waitForIdle(page, timeoutMs, opts) {
  opts = opts || {};
  const end = Date.now() + (timeoutMs || 8000);
  let last = [];
  while (Date.now() < end) {
    last = await residue(page);
    if (opts.extra) {
      const extra = await page.evaluate(opts.extra).catch(() => ['<extra failed>']);
      if (Array.isArray(extra)) last = last.concat(extra);
    }
    const bad = filterAllowed(last, opts);
    if (!bad.length) return { idle: true, residue: [], waitedMs: (timeoutMs || 8000) - Math.max(0, end - Date.now()) };
    await new Promise((r) => setTimeout(r, 110));
  }
  return { idle: false, residue: filterAllowed(last, opts) };
}

async function assertIdle(page, label, timeoutMs, opts) {
  const res = await waitForIdle(page, timeoutMs, opts);
  if (!res.idle) throw new Error((label || '截图') + ' 空闲断言失败：' + res.residue.join(','));
  return res;
}

async function shot(page, file, opts) {
  opts = opts || {};
  await page.mouse.move(2, 2).catch(() => {});
  await assertIdle(page, opts.label || file, opts.timeoutMs, opts);
  await page.screenshot({ path: file, type: opts.type || 'jpeg', quality: opts.quality == null ? 72 : opts.quality, fullPage: !!opts.fullPage });
  return file;
}

/* ---------- APK / CDP ---------- */
function residueCdp(ev) {
  const expr = '(' + residueInPage.toString() + ')(' + JSON.stringify(IDLE_SELECTORS) + ')';
  return ev(expr).then((v) => (Array.isArray(v) ? v : ['<cdp failed>']));
}

async function waitForIdleCdp(ev, timeoutMs, opts) {
  opts = opts || {};
  const end = Date.now() + (timeoutMs || 10000);
  let last = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  while (Date.now() < end) {
    last = await residueCdp(ev);
    const bad = filterAllowed(last, opts);
    if (!bad.length) return { idle: true, residue: [] };
    await sleep(150);
  }
  return { idle: false, residue: filterAllowed(last, opts) };
}

async function assertIdleCdp(ev, label, timeoutMs, opts) {
  const res = await waitForIdleCdp(ev, timeoutMs, opts);
  if (!res.idle) throw new Error((label || 'APK 截图') + ' 空闲断言失败：' + res.residue.join(','));
  return res;
}

module.exports = {
  IDLE_SELECTORS,
  residueInPage,
  residue,
  waitForIdle,
  assertIdle,
  shot,
  residueCdp,
  waitForIdleCdp,
  assertIdleCdp,
};
