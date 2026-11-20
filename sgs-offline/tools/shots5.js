'use strict';
/* 收尾5 截图公共函数：空闲断言 + 场景校验（CLAUDE.md 工作规则）
 * 用法：
 *   const { waitIdle, shot } = require('./shots5');
 *   await shot(page, 'out/ui/b8j/9b_xx.jpg', { screen: 'game' });
 */
const path = require('path');

const IDLE_SELECTORS = [
  '.phase-banner.is-on', '.orbit-phase.is-on', '.fly-card', '.float-plus',
  '.toast.is-on', '.tip.is-on', '.reveal-box.is-on', '.hand-reveal.is-on',
  '.judge-overlay.is-on', '.wugu-tray.is-on', '.pindian-overlay.is-on',
];

async function idleState(page) {
  return page.evaluate((sels) => {
    const shown = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const busy = [];
    sels.forEach((s) => { document.querySelectorAll(s).forEach((el) => { if (shown(el)) busy.push(s); }); });
    // 瞄准线：#aim-canvas 或 .aim-line 有内容
    const aim = document.querySelector('#aim-canvas, .aim-line');
    if (aim && shown(aim)) busy.push('aim');
    // 飞行中的牌：任何 .fx-layer 下正在动画的元素
    document.querySelectorAll('#fx-layer *').forEach((el) => {
      if (!shown(el)) return;
      const cs = getComputedStyle(el);
      if (cs.animationName && cs.animationName !== 'none' && cs.animationPlayState === 'running') busy.push('fx-anim');
    });
    return { busy: Array.from(new Set(busy)), screen: (window.SGS_UI && SGS_UI._state ? SGS_UI._state().screen : null) };
  }, IDLE_SELECTORS);
}

async function waitIdle(page, opts = {}) {
  const timeout = opts.timeout || 15000;
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    last = await idleState(page);
    if (!last.busy.length) return { ok: true, waitedMs: Date.now() - t0, screen: last.screen };
    await new Promise((r) => setTimeout(r, 120));
  }
  return { ok: false, waitedMs: Date.now() - t0, busy: last && last.busy, screen: last && last.screen };
}

async function shot(page, file, opts = {}) {
  const idle = await waitIdle(page, opts);
  if (!idle.ok) {
    const err = new Error('截图空闲断言失败: ' + JSON.stringify(idle.busy) + ' (' + file + ')');
    err.idle = idle;
    throw err;
  }
  if (opts.screen) {
    const st = await page.evaluate(() => (window.SGS_UI && SGS_UI._state ? SGS_UI._state().screen : null));
    if (st !== opts.screen) {
      const err = new Error('截图场景不符: 期望 ' + opts.screen + ' 实际 ' + st + ' (' + file + ')');
      err.screen = st;
      throw err;
    }
  }
  await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
  return { file: path.resolve(file), waitedMs: idle.waitedMs, screen: idle.screen };
}

module.exports = { waitIdle, shot, idleState };
