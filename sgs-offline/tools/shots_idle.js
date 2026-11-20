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

const IDLE_SELECTORS = [
  '.flow-card', '.flow-trail', '.fx-card', '.fx-ring',
  '.flow-float', '.fx-float',
  '.phase-banner.is-on', '.skill-banner.is-on',
  '.reveal-box.is-on', '.pindian-overlay.is-on', '.rescue-banner.is-on',
  '.hand-reveal.is-on', '.wugu-tray.is-on',
  '.chain-arc', '.chain-line', '.skill-line', '.seat-hit', '.portrait-frame.is-hit',
];
const JUDGE_SELECTOR = '.judge-overlay.is-on';
const TOAST_SELECTOR = '.toast-root .toast';

/** 元素是否可见（尺寸 >1px、display/visibility/opacity 正常） */
function isVisibleScript() {
  // 该函数体在页面里执行，不能引用外部变量
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const c = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
  };
  const aimPaths = Array.prototype.slice.call(document.querySelectorAll('#aim-layer path'))
    .filter((p) => p.getAttribute('class') || (p.parentNode && p.parentNode.tagName === 'svg' && !/defs/i.test(p.parentNode.className.baseVal || '')));
  return { visible: visible, aimPaths: aimPaths };
}

/**
 * 读取当前“非空闲”残留。
 * @param {object} opts { allowSelectionAim, allowJudge }
 * @returns {Promise<{residue:string[], aim:string[], detail:object}>}
 */
async function idleResidue(page, opts) {
  const o = opts || {};
  return page.evaluate((arg) => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const c = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
    };
    const residue = [];
    const detail = {};
    arg.sels.forEach((sel) => {
      const hits = Array.prototype.slice.call(document.querySelectorAll(sel)).filter(visible);
      if (hits.length) {
        residue.push(sel + (hits.length > 1 ? ' ×' + hits.length : ''));
        detail[sel] = hits.length;
      }
    });
    const toasts = Array.prototype.slice.call(document.querySelectorAll(arg.toastSel)).filter(visible);
    if (toasts.length) {
      residue.push('toast: ' + toasts.map((t) => t.textContent).join(' | '));
      detail.toast = toasts.map((t) => t.textContent);
    }
    if (!arg.allowJudge && visible(document.querySelector(arg.judgeSel))) residue.push('judge-overlay');
    // 瞄准线：忽略 <defs> 里的 marker 路径（无 class），只看有 class 的可见路径
    const aim = Array.prototype.slice.call(document.querySelectorAll('#aim-layer path'))
      .filter((p) => p.getAttribute('class') && visible(p))
      .map((p) => p.getAttribute('class'));
    const transient = aim.filter((c) => /is-transient|is-hover/.test(c));
    const allowedSelection = arg.allowSelectionAim
      ? aim.filter((c) => /is-candidate|is-picked|is-core/.test(c))
      : [];
    const forbiddenAim = aim.filter((c) => transient.indexOf(c) >= 0 || allowedSelection.indexOf(c) < 0);
    if (forbiddenAim.length) {
      residue.push('aim: ' + forbiddenAim.join(','));
    }
    detail.aim = aim;
    detail.aimAllowed = allowedSelection;
    detail.aimForbidden = forbiddenAim;
    detail.phaseBanner = visible(document.querySelector('#phase-banner.is-on'));
    detail.screen = (function () {
      const act = Array.prototype.slice.call(document.querySelectorAll('.screen.is-active')).map((e) => e.id);
      return act;
    })();
    return { residue: residue, detail: detail };
  }, {
    sels: IDLE_SELECTORS,
    toastSel: TOAST_SELECTOR,
    judgeSel: JUDGE_SELECTOR,
    allowJudge: !!o.allowJudge,
    allowSelectionAim: !!o.allowSelectionAim,
  });
}

/**
 * 等待页面回到空闲态。默认最多 15s，每 100ms 复查一次；超时返回 ok:false 与残留列表。
 * @param {import('puppeteer-core').Page} page
 * @param {object} opts { timeoutMs=15000, allowSelectionAim=false, allowJudge=false, pollMs=100 }
 * @returns {Promise<{ok:boolean, waitedMs:number, residue:string[], detail:object, allowed:object}>}
 */
async function waitIdle(page, opts) {
  const o = opts || {};
  const timeout = o.timeoutMs == null ? 15000 : o.timeoutMs;
  const poll = o.pollMs == null ? 100 : o.pollMs;
  const t0 = Date.now();
  let last = { residue: ['<no sample>'], detail: {} };
  while (Date.now() - t0 <= timeout) {
    try {
      last = await idleResidue(page, o);
    } catch (e) {
      last = { residue: ['<evaluate failed: ' + (e && e.message) + '>'], detail: {} };
    }
    if (!last.residue.length) {
      return {
        ok: true, waitedMs: Date.now() - t0, residue: [], detail: last.detail,
        allowed: { selectionAim: !!o.allowSelectionAim, judge: !!o.allowJudge },
        timeoutMs: timeout,
      };
    }
    await sleep(poll);
  }
  return {
    ok: false, waitedMs: Date.now() - t0, residue: last.residue, detail: last.detail,
    allowed: { selectionAim: !!o.allowSelectionAim, judge: !!o.allowJudge },
    timeoutMs: timeout,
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
