/* sgs-offline 截图公共工具：空闲断言 / 场景断言 / JPEG 截图
 *
 * 供 tools/shots_finish5_*.js 及后续截图脚本复用。
 *
 * 空闲（idle）定义（见 CLAUDE.md「截图空闲的标准」）：
 *   - 没有阶段大字（#phase-banner.is-on）
 *   - 没有飞行中的牌 / 牌迹 / 牌形特效（.flow-card/.flow-trail/.fx-card/.fx-ring）
 *   - 没有「+N 牌 / -N 牌」浮字（.flow-float/.fx-float）
 *   - 没有 toast（.toast-root .toast 可见）
 *   - 没有瞬发瞄准线（#aim-layer path.is-transient / .is-transient-core / .is-hover）
 *   - 没有判定/拼点/求桃/揭示/五谷/横置等全屏浮层或技能横幅
 *   - 没有座位命中闪烁、手牌揭示、skill-line 等动画残留
 *
 * 选目标请求态例外：出牌请求里选中带目标的牌后，界面会绘制静态候选/已选目标指示
 * （#aim-layer path.is-candidate / .is-picked / .is-core），这是请求本身的可操作提示，
 * 不是动画。此类截图传 allowSelectionAim:true，其余断言仍全部生效。
 * 判定浮层截图传 allowJudge:true。
 */
'use strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// U7：空闲断言的唯一实现在 tools/ui_idle.js（含 autosave toast / 阶段 orbit / 浮层完整清单）。
// 本文件保留旧 API（waitIdle / idleResidue / capture）供 shots_finish5 系列继续使用，内部改为委托。
const core = require('./ui_idle');
const IDLE_SELECTORS = core.IDLE_SELECTORS;

async function idleResidue(page, opts) {
  const o = opts || {};
  const residue = await core.residue(page);
  const detail = await page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const c = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
    };
    const aim = Array.prototype.slice.call(document.querySelectorAll('#aim-layer path'))
      .filter((p) => p.getAttribute('class') && visible(p))
      .map((p) => p.getAttribute('class'));
    return { aim: aim, phaseBanner: visible(document.querySelector('#phase-banner.is-on')) };
  }).catch(() => ({ aim: [] }));
  const residue2 = residue.slice();
  if (o.allowSelectionAim) {
    const allowed = detail.aim.filter((c) => /is-candidate|is-picked|is-core/.test(c));
    if (allowed.length && residue2.indexOf('.aim-layer path') >= 0) residue2.splice(residue2.indexOf('.aim-layer path'), 1);
  }
  if (o.allowJudge && residue2.indexOf('.judge-overlay.is-on') >= 0) residue2.splice(residue2.indexOf('.judge-overlay.is-on'), 1);
  return { residue: residue2, detail: detail };
}

/**
 * 等待页面回到空闲态（委托 ui_idle；兼容旧参数 timeoutMs / allowSelectionAim / allowJudge）。
 */
async function waitIdle(page, opts) {
  const o = opts || {};
  const timeout = o.timeoutMs == null ? 15000 : o.timeoutMs;
  const t0 = Date.now();
  const res = await core.waitForIdle(page, timeout, { allowAim: !!o.allowSelectionAim, allowJudge: !!o.allowJudge });
  return {
    ok: res.idle, waitedMs: Date.now() - t0, residue: res.residue, detail: {},
    allowed: { selectionAim: !!o.allowSelectionAim, judge: !!o.allowJudge }, timeoutMs: timeout,
  };
}

/** 断言当前唯一可见的 .screen 就是期望场景（menu/select/game） */
async function assertScreen(page, expected) {
  const got = await page.evaluate(() => Array.prototype.slice.call(document.querySelectorAll('.screen'))
    .filter((e) => getComputedStyle(e).display !== 'none')
    .map((e) => e.id.replace(/^screen-/, '')));
  const ok = got.length === 1 && got[0] === expected;
  return { ok: ok, expected: expected, visible: got };
}

/**
 * 截图：先断言场景，再等空闲，再拍 JPEG q70。
 * @returns {Promise<{ok, path, scene, idle, screen, bytes, generatedAt}>}
 */
async function capture(page, filePath, opts) {
  const o = opts || {};
  const fs = require('fs');
  const scene = o.scene || 'game';
  const screen = await assertScreen(page, scene);
  if (!screen.ok) {
    return { ok: false, reason: 'screen mismatch', scene: scene, screen: screen, idle: null, path: filePath };
  }
  const idle = await waitIdle(page, o);
  if (!idle.ok) {
    return { ok: false, reason: 'not idle', scene: scene, screen: screen, idle: idle, path: filePath };
  }
  await page.screenshot({ path: filePath, type: 'jpeg', quality: 70 });
  const st = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
  return {
    ok: true, path: filePath, scene: scene, screen: screen, idle: idle,
    bytes: st ? st.size : null,
    generatedAt: new Date().toISOString(),
  };
}

/** 轮询直到页面条件成立 */
async function waitFor(page, fn, timeoutMs, intervalMs) {
  const end = Date.now() + (timeoutMs == null ? 8000 : timeoutMs);
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (e) { /* keep polling */ }
    await sleep(intervalMs == null ? 100 : intervalMs);
  }
  return false;
}

/** 等到本局被 demo 冻结（seat 0 的 play 请求挂起）或已有任意 pending 请求 */
async function waitFrozen(page, timeoutMs) {
  const ok = await waitFor(page, () => page.evaluate(() => {
    const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
    const r = s && s.pending && s.pending.req;
    return !!(r && (r.type === 'play' || r.type === 'response' || r.type === 'chooseCards'));
  }), timeoutMs == null ? 20000 : timeoutMs, 100);
  if (!ok) return { ok: false };
  return page.evaluate(() => {
    const s = SGS_UI._state(); const r = s.pending.req;
    return { ok: true, type: r.type, seat: r.player && r.player.seat, phase: s.game && s.game.phase };
  });
}

module.exports = {
  sleep,
  waitIdle,
  idleResidue,
  assertScreen,
  capture,
  waitFor,
  waitFrozen,
};
