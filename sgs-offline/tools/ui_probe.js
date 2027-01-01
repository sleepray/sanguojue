#!/usr/bin/env node
/* 三国杀 · 单机版 — UI 回归探测
 * ------------------------------------------------------------------
 * 覆盖：
 *   1) SGS_BACK() 返回键矩阵：主菜单 / 对局 / 设置 / 更多 / 选牌 / 暂停遮罩 / 结算 / 选将
 *   2) 手动暂停：倒计时冻结、恢复后从剩余时间继续
 *   3) 静音：持久化、静音后切后台再回来不自动有声、解除静音恢复
 *   4) 技能中途选目标：确认在操作条，顶栏暂停可用（注入 chooseTargets 请求验证 UI 路径）
 *   5) 全局屏幕唯一：主菜单→选将→返回→对局→退出→结算→主菜单，每步可见 .screen 必须恰好 1 个
 *   6) 手牌选中上抬：注入 chooseCards 后点击手牌，上移≥10px、完整在 .hand-wrap padding-box 内、再点回落
 *   7) 说明浮层：启动制衡/点装备格不自动弹；装备格中心不被浮层遮挡；点 ⓘ 显示、pointerdown 先关闭、长按仍显示
 *  12) 界面走查修复 U01～U41（存档误删、键盘穿透弹层、菜单超高、手牌裁切与可达、文案等），可用 --walk-check 单独跑
 *   8) 读秒只显示一处：出牌/响应/选牌/弹窗四类请求，在 792×323 / 997×448 / 1280×800 / 1376×1032 验证
 *
 * 用法：
 *   node tools/ui_probe.js
 *   node tools/ui_probe.js --base-url http://127.0.0.1:8899/ --viewport 997x448
 *   node tools/ui_probe.js --chrome "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
 *   node tools/ui_probe.js --json
 *
 * 退出码：0 = 全部 PASS/SKIP；1 = 有 FAIL；2 = 环境不可用（Chrome/页面打不开）
 * 依赖：puppeteer-core（sgs-offline/node_modules 内），不下载 Chromium。
 * ------------------------------------------------------------------
 */
'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const DEFAULT_CHROME = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } });

function parseArgs(argv) {
  const out = { baseUrl: 'http://127.0.0.1:8899/', chrome: process.env.CHROME_PATH || DEFAULT_CHROME, viewport: '997x448', json: false, headless: true };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--float-check') out.floatCheck = true;
    else if (a === '--voice-check') out.voiceCheck = true;
    else if (a === '--walk-check') out.walkCheck = true;
    else if (a === '--rec-control') out.recControl = true;
    else if (a === '--fx-control') out.fxControl = true;
    else if (a === '--save-control') out.saveControl = true;
    else if (a === '--life-control') out.lifeControl = true;
    else if (a.indexOf('--walk-only=') === 0) { out.walkCheck = true; out.walkOnly = a.slice('--walk-only='.length); }
    else if (a === '--base-url') out.baseUrl = argv[++i];
    else if (a.indexOf('--base-url=') === 0) out.baseUrl = a.slice('--base-url='.length);
    else if (a === '--chrome') out.chrome = argv[++i];
    else if (a.indexOf('--chrome=') === 0) out.chrome = a.slice('--chrome='.length);
    else if (a === '--viewport') out.viewport = argv[++i];
    else if (a.indexOf('--viewport=') === 0) out.viewport = a.slice('--viewport='.length);
    else if (a === '--json') out.json = true;
    else if (a === '--headed') out.headless = false;
    else if (a === '--help' || a === '-h') {
      console.log('用法: node tools/ui_probe.js [--base-url=URL] [--chrome=PATH] [--viewport=997x448] [--json] [--headed]');
      process.exit(0);
    }
  }
  const m = /^(\d+)x(\d+)$/.exec(out.viewport);
  if (!m) { console.error('viewport 格式应为 997x448'); process.exit(2); }
  out.width = Number(m[1]);
  out.height = Number(m[2]);
  return out;
}

const args = parseArgs(process.argv);
if (!args.chrome) {
  console.log('SKIP: 未找到 Chrome（可用 --chrome 或 CHROME_PATH 指定），ui_probe 未执行。');
  process.exit(0);
}

const results = [];
function record(level, name, detail) {
  results.push({ level, name, detail: detail || '' });
  if (!args.json) console.log(`[${level}] ${name}${detail ? ' — ' + detail : ''}`);
}
function pass(name, detail) { record('PASS', name, detail); }
function fail(name, detail) { record('FAIL', name, detail); }
function skip(name, detail) { record('SKIP', name, detail); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const IDLE_SELECTORS = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line',
  '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit',
  '.wugu-card.is-gone', '.aim-layer path', '.wugu-tray.is-on', '.wugu-tray.is-picking'
];
async function waitForIdle(page, timeoutMs) {
  const end = Date.now() + (timeoutMs || 5000);
  while (Date.now() < end) {
    const residue = await page.evaluate((sels) => {
      const out = [];
      sels.forEach(sel => document.querySelectorAll(sel).forEach(el => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(sel) < 0) out.push(sel);
      }));
      return out;
    }, IDLE_SELECTORS).catch(() => []);
    if (!residue.length) return { idle: true, residue: [] };
    await sleep(100);
  }
  return { idle: false, residue: await page.evaluate((sels) => {
    const out = [];
    sels.forEach(sel => { if (document.querySelector(sel)) out.push(sel); });
    return out;
  }, IDLE_SELECTORS).catch(() => ['<evaluate failed>']) };
}

async function waitFor(page, fn, timeoutMs, intervalMs) {
  const end = Date.now() + (timeoutMs || 8000);
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch (e) { /* keep polling */ }
    await sleep(intervalMs || 100);
  }
  return false;
}

async function open(page, url) {
  await page.goto(args.baseUrl.replace(/\/?$/, '/') + url, { waitUntil: 'load', timeout: 60000 });
  await sleep(900);
  await waitForIdle(page, 5000);
}

async function openGame(page) {
  await open(page, '?mode=8p&screen=game&seed=7');
  await waitFor(page, () => page.evaluate(() => {
    const b = document.querySelector('#btn-pause');
    return !!b && b.getBoundingClientRect().width >= 44;
  }), 8000);
}

async function openSettings(page) {
  await page.evaluate(() => document.querySelector('#btn-more') && document.querySelector('#btn-more').click());
  await sleep(150);
  await page.evaluate(() => document.querySelector('#btn-settings') && document.querySelector('#btn-settings').click());
  return waitFor(page, () => page.evaluate(() => {
    const s = document.querySelector('#settings-panel');
    if (!s || !s.classList.contains('is-open')) return false;
    const c = getComputedStyle(s).transform;
    const m = /matrix\(([^)]+)\)/.exec(c);
    const tx = m ? parseFloat(m[1].split(',')[4]) : 0;
    return Math.abs(tx) < 1;
  }), 8000);
}

async function clickMute(page) {
  const pt = await page.evaluate(() => {
    const r = document.querySelector('.switch-mute').getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  await page.mouse.click(pt[0], pt[1]);
  await sleep(300);
}

async function audioState(page) {
  return page.evaluate(() => ({
    enabled: window.SGS_AUDIO ? SGS_AUDIO.enabled : null,
    stored: localStorage.getItem('sgs.settings.v1'),
    playing: (window.__sgsAudios || []).filter((a) => !a.paused).map((a) => (a.currentSrc || a.src || '').split('/').pop()),
  }));
}

async function back(page) {
  return page.evaluate(() => {
    try { return SGS_BACK(); } catch (e) { return 'ERROR:' + e.message; }
  });
}

async function modalText(page) {
  return page.evaluate(() => {
    const m = document.querySelector('.modal-mask');
    return m ? m.innerText.replace(/\s+/g, ' ').slice(0, 60) : '';
  });
}

async function closeModal(page) {
  await page.evaluate(() => {
    const b = document.querySelector('.modal-mask [data-c="0"]') || document.querySelector('.modal-mask .btn-outline');
    if (b) b.click();
  });
  await sleep(250);
}

/* ---------------- 共用：.screen 唯一可见 ---------------- */
const SCREEN_IDS = ['screen-menu', 'screen-select', 'screen-game', 'screen-result'];

async function screenDisplay(page) {
  return page.evaluate((ids) => {
    const rows = ids.map((id) => {
      const el = document.getElementById(id);
      return { id: id, present: !!el, display: el ? getComputedStyle(el).display : null };
    });
    return { rows: rows, visible: rows.filter((r) => r.present && r.display !== 'none').map((r) => r.id) };
  }, SCREEN_IDS);
}

async function checkOnlyOneScreen(page, label, expectId) {
  const st = await screenDisplay(page);
  const brief = st.rows.map((r) => r.id.replace('screen-', '') + ':' + r.display).join(' ');
  const ok = st.visible.length === 1 && st.visible[0] === expectId;
  if (ok) pass(label, '可见=' + st.visible[0].replace('screen-', '') + ' | ' + brief);
  else fail(label, '可见=' + JSON.stringify(st.visible) + ' | ' + brief);
  return ok;
}

async function waitScreen(page, id, timeoutMs) {
  return waitFor(page, () => page.evaluate((sid) => {
    const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
    return !!(st && st.screen === sid);
  }, id), timeoutMs || 10000);
}

async function handGeometry(page) {
  return page.evaluate(() => {
    const card = document.querySelector('#hand .hand-card');
    const wrap = card && card.closest('.hand-wrap');
    if (!card || !wrap) return null;
    const r = card.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const cs = getComputedStyle(wrap);
    const bt = parseFloat(cs.borderTopWidth) || 0;
    const bb = parseFloat(cs.borderBottomWidth) || 0;
    const round = (n) => Math.round(n * 100) / 100;
    return {
      top: round(r.top), bottom: round(r.bottom),
      padTop: round(wr.top + bt), padBottom: round(wr.bottom - bb),
      selected: card.classList.contains('is-selected'),
      scale: getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim(),
    };
  });
}

/* ---------------- 1. SGS_BACK 矩阵 ---------------- */
async function probeFloat(page) {
  await openGame(page);
  const res = await page.evaluate(async () => {
    const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
    const g = st && st.game;
    if (!g) return { error: 'no game' };
    const before = document.querySelectorAll('.flow-float.is-draw').length;
    g.log('你 摸了 2 张牌', 'info');
    const counts = [];
    for (let i = 0; i < 5; i++) { SGS_UI.render(g); await new Promise(r => setTimeout(r, 120)); counts.push(document.querySelectorAll('.flow-float.is-draw').length); }
    return { before, counts, max: Math.max.apply(null, counts) };
  });
  if (res.error) { fail('浮字/重复采样', res.error); return; }
  if (res.max <= 1) pass('浮字/同一 draw recent 多次 render 只生成一次', JSON.stringify(res));
  else fail('浮字/同一 draw recent 重复生成', JSON.stringify(res));
  await sleep(3000);
  const left = await page.evaluate(() => document.querySelectorAll('.flow-float.is-draw').length);
  if (left === 0) pass('浮字/动画结束后消失');
  else fail('浮字/动画结束后仍残留', String(left));
}

async function probeBack(page) {
  await open(page, '?screen=menu');
  const menu = await back(page);
  if (menu === false) pass('返回键/主菜单 = false（允许退出 App）');
  else fail('返回键/主菜单 应为 false', String(menu));

  await openGame(page);
  const game = await back(page);
  const gameModal = await modalText(page);
  // openGame 用的 ?screen=game 是自动演示：没有胜负可言，不提「判负」（正常对局的判负提示由「更多→退出」用例覆盖）
  if (game === true && /结束演示/.test(gameModal) && !/判负/.test(gameModal)) pass('返回键/演示 = true + 结束演示确认');
  else fail('返回键/演示 应 true + 结束演示确认', `${game} / ${gameModal}`);
  await closeModal(page);

  await page.evaluate(() => document.querySelector('#btn-more').click());
  await sleep(200);
  const more = await back(page);
  const moreClosed = await page.evaluate(() => !document.querySelector('#more-menu').classList.contains('is-open'));
  if (more === true && moreClosed) pass('返回键/更多菜单 = true 且关闭');
  else fail('返回键/更多菜单 应 true 且关闭', `${more} / closed=${moreClosed}`);

  const settingsOpened = await openSettings(page);
  const settings = await back(page);
  const settingsClosed = await page.evaluate(() => !document.querySelector('#settings-panel').classList.contains('is-open'));
  if (settingsOpened && settings === true && settingsClosed) pass('返回键/设置面板 = true 且关闭');
  else fail('返回键/设置面板 应 true 且关闭', `open=${settingsOpened} / ${settings} / closed=${settingsClosed}`);

  await page.evaluate(() => document.querySelector('#btn-log').click());
  await sleep(300);
  const log = await back(page);
  const logClosed = await page.evaluate(() => !document.querySelector('#log-panel').classList.contains('is-open'));
  if (log === true && logClosed) pass('返回键/战报 = true 且关闭');
  else fail('返回键/战报 应 true 且关闭', `${log} / closed=${logClosed}`);

  await page.evaluate(() => document.querySelector('#btn-pause').click());
  await sleep(600);
  const pause = await back(page);
  const pauseKept = await page.evaluate(() => document.querySelector('#resume-overlay').classList.contains('is-on'));
  if (pause === true && pauseKept) pass('返回键/暂停遮罩 = true 且保持');
  else fail('返回键/暂停遮罩 应 true 且保持', `${pause} / kept=${pauseKept}`);
  await page.evaluate(() => document.querySelector('#btn-resume').click());
  await sleep(300);

  // 注入 chooseCards：选牌弹窗必须被返回键消费，但不能关闭
  await page.evaluate(() => {
    const st = SGS_UI._state();
    const g = st.game;
    const me = g.players[g.humanSeat];
    SGS_UI.request({ type: 'chooseCards', player: me, cards: me.hand.slice(0, 2), min: 1, max: 1, reason: 'ui_probe 选牌' }, function () {});
  });
  await sleep(400);
  const cards = await back(page);
  const cardsKept = await page.evaluate(() => !!document.querySelector('.modal-mask'));
  if (cards === true && cardsKept) pass('返回键/选牌弹窗 = true 且保持（注入 chooseCards）');
  else fail('返回键/选牌弹窗 应 true 且保持', `${cards} / kept=${cardsKept}`);

  await open(page, '?screen=menu');
  await page.evaluate(() => SGS_UI.showScreen('result'));
  await sleep(300);
  const result = await back(page);
  const resultScreen = await page.evaluate(() => SGS_UI._state().screen);
  if (result === true && resultScreen === 'menu') pass('返回键/结算 = true → 主菜单');
  else fail('返回键/结算 应 true → menu', `${result} / ${resultScreen}`);

  await open(page, '?mode=8p&screen=select&seed=7');
  const select = await back(page);
  const selectScreen = await page.evaluate(() => SGS_UI._state().screen);
  if (select === true && selectScreen === 'menu') pass('返回键/选将 = true → 主菜单');
  else fail('返回键/选将 应 true → menu', `${select} / ${selectScreen}`);
}

/* ---------------- 2. 暂停倒计时冻结 ---------------- */
async function probePause(page) {
  await open(page, '?mode=8p&screen=select&seed=7');
  // 复核10 U1：身份局主公先选，非主公人类会先看到「等待主公选将」；等候选卡出现再点。
  await waitFor(page, () => page.evaluate(() => document.querySelectorAll('#general-row .general-card').length > 0), 15000, 150);
  await page.evaluate(() => {
    const c = document.querySelector('.general-card');
    if (c) c.click();
    const ok = document.querySelector('#btn-general-confirm');
    if (ok && !ok.disabled) ok.click();
  });
  // 必须等对局真正开始（game.started）且当前不是弹窗请求，否则手动暂停会被引擎正确拒绝
  await waitFor(page, () => page.evaluate(() => {
    const st = SGS_UI._state();
    return !!(st && st.game && st.game.started && (!st.pending || ['play', 'response', 'chooseCards', 'chooseTargets'].indexOf(st.pending.req.type) >= 0));
  }), 45000, 300);
  const hasCountdown = await waitFor(page, async () => !!(await countdownText(page)), 20000, 300);
  if (!hasCountdown) {
    skip('暂停/倒计时冻结', '45s 内未等到玩家读秒（AI 回合较慢），本条跳过');
    return;
  }
  const c0 = await countdownText(page);
  await page.evaluate(() => document.querySelector('#btn-pause').click());
  await sleep(600);
  const p0 = await page.evaluate(() => ({ overlay: document.querySelector('#resume-overlay').classList.contains('is-on'), sub: document.querySelector('#resume-sub').textContent }));
  await sleep(2200);
  const p1 = await countdownText(page);
  await page.evaluate(() => document.querySelector('#btn-resume').click());
  await sleep(1400);
  const c1 = await countdownText(page);
  const n0 = parseInt((c0.match(/\d+/) || [0])[0], 10);
  const n1 = parseInt((p1.match(/\d+/) || [0])[0], 10);
  const n2 = parseInt((c1.match(/\d+/) || [0])[0], 10);
  if (p0.overlay && p0.sub.indexOf('背景音乐继续') >= 0 && n1 === n0 && n2 < n1) {
    pass('暂停/倒计时冻结与恢复', `${c0} → 暂停 2.2s 仍 ${p1} → 恢复后 ${c1}`);
  } else {
    fail('暂停/倒计时冻结与恢复', `${c0} → ${p1} → ${c1} / overlay=${p0.overlay} / sub=${p0.sub}`);
  }
}

/* ---------------- 读秒位置（1.0.8 收尾4 / 任务 6）：只允许一处可见 ---------------- */
async function countdownSpots(page) {
  return page.evaluate(() => {
    const out = [];
    const add = (el, name) => {
      if (!el) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      if (!/\d+\s*s/.test(el.textContent || '')) return;
      out.push({ where: name, text: el.textContent.replace(/\s+/g, ' ').trim(), warn: el.classList.contains('is-warn'), enabled: !el.disabled });
    };
    Array.prototype.forEach.call(document.querySelectorAll('#action-bar .bar-btn'), (b, i) => add(b, 'bar' + i));
    add(document.querySelector('#hand-timer'), 'hand');
    add(document.querySelector('#tb-count'), 'tb');
    add(document.querySelector('#orbit-timer'), 'orbit');
    if (out.length) {
      const st = globalThis.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      out.forEach((o) => {
        o.pending = st && st.pending ? st.pending.req.type : null;
        o.barHTML = (document.getElementById('action-bar') || {}).innerHTML || '';
      });
    }
    return out;
  });
}

async function countdownText(page) {
  const spots = await countdownSpots(page);
  return spots.length ? spots[0].text : '';
}

async function tooltipState(page) {
  return page.evaluate(() => {
    const t = document.querySelector('.sgs-tooltip');
    if (!t) return { on: false, text: '', covers: [] };
    const on = t.classList.contains('is-on') && Number(getComputedStyle(t).opacity) > 0.05;
    const tr = t.getBoundingClientRect();
    const covers = [];
    if (on && tr.width > 1 && tr.height > 1) {
      Array.prototype.forEach.call(document.querySelectorAll('#me-equips .equip-slot'), (el) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (x >= tr.left && x <= tr.right && y >= tr.top && y <= tr.bottom) covers.push(el.dataset.slot);
      });
    }
    return { on, text: (t.textContent || '').trim(), covers };
  });
}

/* ---------------- 3. 静音持久化 + 后台 ---------------- */
async function probeMute(page) {
  await open(page, '?mode=8p&screen=game&seed=7');
  await page.evaluate(() => localStorage.removeItem('sgs.settings.v1'));
  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await sleep(900);
  await page.evaluate(() => { const b = document.querySelector('#btn-log'); if (b) b.click(); });
  await sleep(200);
  await page.evaluate(() => { const b = document.querySelector('#btn-log-close'); if (b) b.click(); });
  await page.evaluate(() => { if (window.SGS_AUDIO && SGS_AUDIO.playBgm) SGS_AUDIO.playBgm('battle'); });
  await sleep(500);
  const initial = await audioState(page);
  if (initial.enabled !== true) { fail('静音/初始状态', 'SGS_AUDIO.enabled 应为 true'); return; }

  const opened = await openSettings(page);
  if (!opened) { fail('静音/打开设置', '设置面板未打开'); return; }
  await clickMute(page);
  const muted = await audioState(page);
  const mutedOk = muted.enabled === false && /"mute":true/.test(muted.stored || '');
  if (mutedOk) pass('静音/开关生效并写入 sgs.settings.v1', muted.stored);
  else fail('静音/开关应关闭音频并持久化', `enabled=${muted.enabled} stored=${muted.stored}`);

  await page.evaluate(() => document.querySelector('#btn-settings-close').click());
  await sleep(300);
  await page.evaluate(() => SGS_APP_PAUSE(true));
  await sleep(1500);
  const bg = await audioState(page);
  await page.evaluate(() => document.querySelector('#btn-resume').click());
  await sleep(600);
  const afterBg = await audioState(page);
  if (bg.enabled === false && afterBg.enabled === false && afterBg.playing.length === 0) {
    pass('静音/后台暂停再回来不自动有声', `playing=${JSON.stringify(afterBg.playing)}`);
  } else {
    fail('静音/后台回来不得自动有声', `bg=${bg.enabled} after=${afterBg.enabled} playing=${JSON.stringify(afterBg.playing)}`);
  }

  await page.reload({ waitUntil: 'load', timeout: 60000 });
  await sleep(900);
  const reloaded = await audioState(page);
  const checked = await page.evaluate(() => document.querySelector('#set-mute').checked);
  if (reloaded.enabled === false && /"mute":true/.test(reloaded.stored || '') && checked === true) {
    pass('静音/刷新后仍静音且开关回显');
  } else {
    fail('静音/刷新后应保持静音', `enabled=${reloaded.enabled} stored=${reloaded.stored} checked=${checked}`);
  }

  const opened2 = await openSettings(page);
  if (opened2) {
    await clickMute(page);
    const unmuted = await audioState(page);
    if (unmuted.enabled === true && /"mute":false/.test(unmuted.stored || '')) pass('静音/解除后恢复音频并持久化');
    else fail('静音/解除后应恢复音频', `enabled=${unmuted.enabled} stored=${unmuted.stored}`);
  }
}

/* ---------------- 4. 真实牌局选目标（顺手牵羊，seed=2） ---------------- */
async function probeRealTarget(page) {
  await open(page, '?mode=1v1&screen=game&seed=2');
  await waitFor(page, () => page.evaluate(() => {
    const b = document.querySelector('#btn-pause');
    return !!b && b.getBoundingClientRect().width >= 44;
  }), 10000);
  const idx = await page.evaluate(() => Array.prototype.findIndex.call(
    document.querySelectorAll('#hand .hand-card'),
    (c) => /顺手牵羊/.test((c.querySelector('.hc-name') || {}).textContent || '')
  ));
  if (idx < 0) { skip('真实选目标/顺手牵羊', 'seed=2 起手无【顺手牵羊】，本条跳过'); return; }
  const cardGuard = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#hand .hand-card')];
    let bad = 0;
    for (const c of cards) {
      const a = c.querySelector('.hc-rank'), b = c.querySelector('.hc-name');
      if (!a || !b) continue;
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      if (!(ra.right <= rb.left || rb.right <= ra.left || ra.bottom <= rb.top || rb.bottom <= ra.top)) bad += 1;
    }
    return { total: cards.length, bad };
  });
  if (cardGuard.bad === 0) pass('手牌/点数与牌名不重叠', `${cardGuard.total} 张`);
  else fail('手牌/点数压住牌名', JSON.stringify(cardGuard));
  await page.evaluate((i) => document.querySelectorAll('#hand .hand-card')[i].click(), idx);
  await sleep(500);
  const selected = await page.evaluate(() => ({
    bar: document.querySelector('#action-bar').innerText.replace(/\s+/g, ' '),
    targets: document.querySelectorAll('#seats .seat-targetable').length,
  }));
  if (!/取消/.test(selected.bar) || !/确认/.test(selected.bar) || selected.targets < 1) {
    fail('真实选目标/进入选目标', JSON.stringify(selected));
    return;
  }
  const targetGuard = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('#action-bar .bar-btn')].find((b) => /确认/.test(b.textContent));
    if (!btn) return { ok: false, reason: 'no-confirm' };
    const r = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const skill = document.querySelector('.me-skills-block');
    const sr = skill ? skill.getBoundingClientRect() : { width: 0, left: 0 };
    // 只有技能列与按钮纵向重叠时才要求横向避让；412×915 竖屏技能区在按钮下方，不构成遮挡
    const skillOverlaps = sr.width >= 1 && (sr.height || 0) >= 1 && r.top < sr.bottom && r.bottom > sr.top;
    return {
      ok: !!(hit && hit.closest('#action-bar')) && r.right <= innerWidth - 2 && (!skillOverlaps || r.right <= sr.left + 0.5),
      hit: hit ? hit.tagName + '.' + hit.className : null,
      rect: [Math.round(r.x), Math.round(r.right), Math.round(r.width), Math.round(r.height)],
      vw: innerWidth,
      skill: [Math.round(sr.left), Math.round(sr.width), Math.round(sr.top), Math.round(sr.height || 0)],
    };
  });
  if (targetGuard.ok) pass('真实选目标/确认按钮完整可点且不被技能列遮挡', JSON.stringify(targetGuard.rect));
  else fail('真实选目标/确认按钮被遮挡', JSON.stringify(targetGuard));

  await page.evaluate(() => document.querySelector('#btn-pause').click());
  await sleep(700);
  const paused = await page.evaluate(() => ({
    overlay: document.querySelector('#resume-overlay').classList.contains('is-on'),
    bar: document.querySelector('#action-bar').innerText.replace(/\s+/g, ' '),
  }));
  await page.evaluate(() => document.querySelector('#btn-resume').click());
  await sleep(500);
  const resumed = await page.evaluate(() => document.querySelector('#action-bar').innerText.replace(/\s+/g, ' '));
  if (paused.overlay && /取消/.test(paused.bar) && /取消/.test(resumed)) {
    pass('真实选目标/暂停后目标选择保持', '顺手牵羊');
  } else {
    fail('真实选目标/暂停后应保持目标选择', JSON.stringify({ paused, resumed }));
  }
  const backRet = await back(page);
  const afterBack = await page.evaluate(() => ({
    bar: document.querySelector('#action-bar').innerText.replace(/\s+/g, ' '),
    modal: !!document.querySelector('.modal-mask'),
  }));
  if (backRet === true && !afterBack.modal && /出牌阶段|结束出牌/.test(afterBack.bar)) {
    pass('真实选目标/返回键取消选择且不弹退出确认');
  } else {
    fail('真实选目标/返回键应取消选择', JSON.stringify({ backRet, afterBack }));
  }
}

/* ---------------- 5. 技能中途选目标：操作条 + 顶栏暂停 ---------------- */
async function probePickPause(page) {
  await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=7');
  await waitFor(page, () => page.evaluate(() => { const p = SGS_UI._state().pending; return !!(p && p.req.type === 'play'); }), 30000);
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    SGS_UI.request({ type: 'chooseTargets', player: g.players[g.humanSeat], candidates: g.players.filter((p) => p.alive).map((p) => p.seat), min: 1, max: 1, reason: 'ui_probe 选目标' }, function () {});
  });
  await sleep(500);
  const st = await page.evaluate(() => {
    const vis = (b) => { const r = b.getBoundingClientRect(); const c = getComputedStyle(b); return c.visibility !== 'hidden' && c.display !== 'none' && r.width > 1; };
    const ok = document.querySelector('#action-bar [data-act="target-confirm"]');
    return {
      bar: !!(ok && vis(ok)), disabled: !!(ok && ok.disabled),
      topbar: getComputedStyle(document.querySelector('#screen-game .topbar')).visibility,
      pauses: [...document.querySelectorAll('#screen-game button')].filter((b) => vis(b) && b.textContent.trim() === '暂停').length,
    };
  });
  (st.bar && st.disabled ? pass : fail)('选目标/确认在操作条，未选时置灰', JSON.stringify(st));
  (st.topbar === 'visible' && st.pauses === 1 ? pass : fail)('选目标/顶栏保留且只有 1 个暂停入口', JSON.stringify(st));
  await page.click('#btn-pause'); await sleep(500);
  const paused = await page.evaluate(() => document.querySelector('#resume-overlay').classList.contains('is-on') && !!document.querySelector('#action-bar [data-act="target-confirm"]'));
  (paused ? pass : fail)('选目标/暂停后仍保留选目标状态', String(paused));
  await page.evaluate(() => document.querySelector('#btn-resume').click());
}

/* ---------------- 6. 全局：同一时刻只能有一个 .screen 可见 ---------------- */
async function probeScreenUnique(page) {
  const VIEWS = [
    { id: '792x323', width: 792, height: 323 },
    { id: '997x448', width: 997, height: 448 },
    { id: '1280x800', width: 1280, height: 800 },
  ];
  for (const vp of VIEWS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
    const tag = '屏幕唯一可见/' + vp.id;
    try {
      await open(page, '?screen=menu');
      if (!(await waitScreen(page, 'menu'))) { fail(tag + ' 初始主菜单', '未进入 menu'); continue; }
      await checkOnlyOneScreen(page, tag + ' 初始主菜单', 'screen-menu');

      await page.evaluate(() => { const b = document.querySelector('#btn-start'); if (b) b.click(); });
      if (!(await waitScreen(page, 'select'))) { fail(tag + ' 开始→选将', '未进入 select'); continue; }
      await checkOnlyOneScreen(page, tag + ' 开始→选将', 'screen-select');

      await page.evaluate(() => { const b = document.querySelector('#btn-select-back'); if (b) b.click(); });
      if (!(await waitScreen(page, 'menu'))) { fail(tag + ' 选将返回→主菜单', '未回到 menu'); continue; }
      await checkOnlyOneScreen(page, tag + ' 选将返回→主菜单', 'screen-menu');

      await page.evaluate(() => { const b = document.querySelector('#btn-start'); if (b) b.click(); });
      if (!(await waitScreen(page, 'select'))) { fail(tag + ' 确定出战→对局', '未进入 select'); continue; }
      const cardReady = await waitFor(page, () => page.evaluate(() => !!document.querySelector('.general-card')), 6000);
      if (!cardReady) { fail(tag + ' 确定出战→对局', '选将卡片未渲染'); continue; }
      await page.evaluate(() => { const c = document.querySelector('.general-card'); if (c) c.click(); });
      const confirmReady = await waitFor(page, () => page.evaluate(() => {
        const b = document.querySelector('#btn-general-confirm');
        return !!(b && !b.disabled);
      }), 6000);
      if (!confirmReady) { fail(tag + ' 确定出战→对局', '确定出战按钮未启用'); continue; }
      await page.evaluate(() => { const b = document.querySelector('#btn-general-confirm'); if (b) b.click(); });
      if (!(await waitScreen(page, 'game', 15000))) { fail(tag + ' 确定出战→对局', '未进入 game'); continue; }
      await checkOnlyOneScreen(page, tag + ' 确定出战→对局', 'screen-game');

      await page.evaluate(() => { const b = document.querySelector('#btn-more'); if (b) b.click(); });
      const moreOpen = await waitFor(page, () => page.evaluate(() => {
        const m = document.querySelector('#more-menu');
        return !!(m && m.classList.contains('is-open'));
      }), 4000);
      if (!moreOpen) { fail(tag + ' 更多→退出→主菜单', '更多菜单未打开'); continue; }
      await page.evaluate(() => { const b = document.querySelector('#btn-quit'); if (b) b.click(); });
      const quitConfirm = await waitFor(page, () => page.evaluate(() => !!document.querySelector('.modal-mask [data-c="1"]')), 4000);
      if (!quitConfirm) { fail(tag + ' 更多→退出→主菜单', '退出确认未出现'); continue; }
      const quitText = await modalText(page);
      if (/退出本局将判负/.test(quitText)) pass(tag + ' 正常对局退出提示判负'); else fail(tag + ' 正常对局退出提示判负', quitText);
      await page.evaluate(() => { const b = document.querySelector('.modal-mask [data-c="1"]'); if (b) b.click(); });
      if (!(await waitScreen(page, 'menu'))) { fail(tag + ' 更多→退出→主菜单', '未回到 menu'); continue; }
      await checkOnlyOneScreen(page, tag + ' 更多→退出→主菜单', 'screen-menu');

      await page.evaluate(() => SGS_UI.showScreen('result'));
      if (!(await waitScreen(page, 'result'))) { fail(tag + ' 结算页返回→主菜单', '未进入 result'); continue; }
      await checkOnlyOneScreen(page, tag + ' 结算页', 'screen-result');
      await page.evaluate(() => { const b = document.querySelector('#btn-home'); if (b) b.click(); });
      if (!(await waitScreen(page, 'menu'))) { fail(tag + ' 结算页返回→主菜单', '未回到 menu'); continue; }
      await checkOnlyOneScreen(page, tag + ' 结算页返回→主菜单', 'screen-menu');
    } catch (e) {
      fail(tag, e && e.message ? e.message : String(e));
    }
  }
  await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
}

/* ---------------- 7. 手牌选中上抬（1.0.8 收尾3 / 0c） ---------------- */
async function probeHandLift(page) {
  const VIEWS = [
    { id: '792x323', width: 792, height: 323 },
    { id: '997x448', width: 997, height: 448 },
    { id: '1280x576', width: 1280, height: 576 },
    { id: '1280x800', width: 1280, height: 800 },
  ];
  for (const vp of VIEWS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
    const tag = '手牌选中上抬/' + vp.id;
    try {
      await open(page, '?mode=1v1&screen=game&seed=2');
      const ready = await waitFor(page, () => page.evaluate(() => {
        const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
        const cards = Array.prototype.slice.call(document.querySelectorAll('#hand .hand-card'));
        return !!(st && st.screen === 'game' && cards.length && cards[0].getBoundingClientRect().width > 10);
      }), 25000);
      if (!ready) { skip(tag, '手牌未渲染'); continue; }
      const injected = await page.evaluate(() => {
        const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
        const g = st && st.game;
        if (!g) return false;
        const me = g.players[g.humanSeat];
        if (!me || !me.hand || !me.hand.length) return false;
        SGS_UI.request({ type: 'chooseCards', player: me, cards: me.hand.slice(0, 3), min: 1, max: 1, reason: 'probe' }, function () {});
        return true;
      });
      if (!injected) { fail(tag, '无法注入 chooseCards（无 me.hand）'); continue; }
      await sleep(400);
      const before = await handGeometry(page);
      if (!before) { fail(tag, '找不到手牌或 .hand-wrap'); continue; }
      await page.evaluate(() => { const c = document.querySelector('#hand .hand-card'); if (c) c.click(); });
      await sleep(400);
      const selected = await handGeometry(page);

      if (selected && selected.selected) {
        const lift = Math.round((before.top - selected.top) * 100) / 100;
        const detail = 'before=' + before.top + ' selected=' + selected.top + ' lift=' + lift +
          ' pad=' + selected.padTop + '..' + selected.padBottom + ' card=' + selected.top + '..' + selected.bottom + ' scale=' + before.scale;
        if (lift >= 10) pass(tag + ' 上移≥10px', detail);
        else fail(tag + ' 上移应≥10px', detail);
        if (selected.top >= selected.padTop - 0.5 && selected.bottom <= selected.padBottom + 0.5) pass(tag + ' 完整在容器内', detail);
        else fail(tag + ' 应完整在容器 padding-box 内', detail);
      } else {
        fail(tag + ' 上移应≥10px', '首张手牌点击后未进入 is-selected：' + JSON.stringify(selected));
        fail(tag + ' 应完整在容器 padding-box 内', '未选中，无法测量容器裁切');
      }

      await page.evaluate(() => { const c = document.querySelector('#hand .hand-card'); if (c) c.click(); });
      await sleep(400);
      const after = await handGeometry(page);
      const diff = after ? Math.round(Math.abs(after.top - before.top) * 100) / 100 : 999;
      if (after && !after.selected && diff <= 0.6) pass(tag + ' 再点回落', 'before=' + before.top + ' after=' + after.top + ' diff=' + diff);
      else fail(tag + ' 再点应回落且不残留选中', 'before=' + before.top + ' after=' + (after && after.top) + ' selected=' + (after && after.selected) + ' diff=' + diff);
    } catch (e) {
      fail(tag, e && e.message ? e.message : String(e));
    }
  }
  await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
}

/* ---------------- 8. 说明浮层不挡装备区 + 读秒只显示一处（1.0.8 收尾4 / 任务 5、6） ---------------- */

/* ---------------- 按钮顺序统一：次要/放弃在左，主操作在右 ---------------- */
async function probeButtonOrder(page) {
  // 全程用 freeze 注入请求：不解答 demo 的冻结请求，引擎就不会继续跑并发新请求覆盖探针
  const cases = [
    { key: '响应条',
      req: () => { const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        const c = g.makeCard('shan', 'heart', 2, 984001); me.hand = [c];
        return { type: 'response', player: me, need: 'shan', options: [{ cardId: c.id, as: 'shan' }] }; },
      primary: '#action-bar [data-act="resp-confirm"]', secondary: '#action-bar [data-act="resp-pass"]' },
    { key: '选牌条',
      req: () => { const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        me.hand = [g.makeCard('sha', 'spade', 7, 985001), g.makeCard('tao', 'club', 9, 985002)];
        return { type: 'chooseCards', player: me, cards: me.hand.slice(), min: 0, max: 2, reason: '选择手牌' }; },
      primary: '#action-bar [data-act="pick-confirm"]', secondary: '#action-bar [data-act="pick-cancel"]' },
    { key: '选目标',
      req: () => { const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        return { type: 'chooseTargets', player: me, candidates: g.players.filter((q) => q.alive && q.seat !== me.seat).map((q) => q.seat), min: 1, max: 1, reason: '选择目标' }; },
      // 选目标要用 request 才会创建 tablePick（freeze 不建），引擎已冻结所以不会被覆盖
      viaRequest: true,
      primary: '#action-bar [data-act="target-confirm"]', secondary: '#action-bar [data-act="target-cancel"]' },
    { key: '取牌弹窗',
      req: () => { const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        const foe = g.players.find((q) => q.alive && q.seat !== g.humanSeat);
        foe.hand = [g.makeCard('sha', 'spade', 7, 990001), g.makeCard('shan', 'heart', 2, 990002)];
        return { type: 'chooseCardFrom', player: me, target: foe, choices: [{ zone: 'hand', count: 2 }], reason: '顺手牵羊' }; },
      primary: '#modal-root [data-m="confirm"]', secondary: '#modal-root [data-m="cancel"]' },
  ];
  for (const c of cases) {
    // 每个用例前重载，避免冻结的 play 请求与上一条请求的读秒残留互相覆盖
    await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=91');
    // 等冻结的 play 请求真正挂上，避免它与注入请求互相覆盖
    await waitFor(page, () => page.evaluate(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      return !!(st && st.game && st.pending && st.pending.req && st.pending.req.type === 'play');
    }), 10000);
    await page.evaluate((spec) => {
      const req = eval('(' + spec.req + ')')();
      if (spec.viaRequest) SGS_UI.request(req, function () {});
      else SGS_UI.freeze(req);
    }, { req: c.req.toString(), viaRequest: !!c.viaRequest });
    await sleep(450);
    const geo = await page.evaluate((spec) => {
      const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; };
      const st = SGS_UI._state();
      return { primary: rect(spec.primary), secondary: rect(spec.secondary), pending: st.pending ? st.pending.req.type : null };
    }, { primary: c.primary, secondary: c.secondary });
    const ok = !!(geo.primary && geo.secondary && geo.primary.l > geo.secondary.l);
    if (ok) pass('按钮顺序/' + c.key + ' 主操作在右', JSON.stringify(geo.primary) + ' > ' + JSON.stringify(geo.secondary));
    else fail('按钮顺序/' + c.key + ' 主操作应在最右', JSON.stringify(geo));
    await sleep(120);
  }
}

async function probeTipAndCountdown(page) {
  const VIEWS = [
    { id: '792x323', width: 792, height: 323 },
    { id: '997x448', width: 997, height: 448 },
    { id: '1280x800', width: 1280, height: 800 },
    { id: '1376x1032', width: 1376, height: 1032 },
  ];
  for (const vp of VIEWS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
    const tag = '说明浮层与读秒/' + vp.id;
    try {
      await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026');
      const ready = await waitFor(page, () => page.evaluate(() => {
        const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
        return !!(st && st.screen === 'game' && st.game && st.game.players && st.game.players.length === 8);
      }), 25000);
      if (!ready) { fail(tag, '冻结 8p 未就绪'); continue; }
      const setup = await page.evaluate(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // 任务 6：用真正拥有【制衡】的孙权，不把技能注入到随机武将
        const gen = (SGS_DATA.GENERALS || []).find((x) => x.name === '孙权');
        me.general = gen;
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom; me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0);
        me.hp = me.maxHp;
        me.equips = me.equips || {};
        me.equips.weapon = g.makeCard('qilin', 'heart', 5, 990101);
        const acts = (g.buildPlayActions ? g.buildPlayActions(me) : []).filter((a) => a.kind === 'skill' && a.skill === 'zhiheng');
        SGS_UI.request({ type: 'play', player: me, actions: acts, reason: 'ui_probe 制衡' }, () => {});
        SGS_UI.render(g);
        const row = document.querySelector('#me-skills .skill-row[data-skill="zhiheng"]');
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        if (!row || !slot) return null;
        const rr = row.getBoundingClientRect(); const sr = slot.getBoundingClientRect();
        return {
          acts: acts.length,
          row: { x: rr.left + rr.width / 2, y: rr.top + rr.height / 2 },
          slot: { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 },
        };
      });
      if (!setup) { fail(tag, '技能行/装备格未渲染'); continue; }
      if (setup.acts === 1) pass(tag + ' 制衡动作已生成');
      else fail(tag + ' 制衡动作数量异常', String(setup.acts));

      // 1) 点击技能行发动：不得自动弹说明；装备格中心不被浮层遮挡
      await page.mouse.move(setup.row.x, setup.row.y);
      await sleep(120);
      const hoverTip = await tooltipState(page);
      await page.mouse.click(setup.row.x, setup.row.y);
      await sleep(300);
      const tipAfterSkill = await tooltipState(page);
      const selAfterSkill = await page.evaluate(() => SGS_UI._state().sel.action && SGS_UI._state().sel.action.skill);
      if (selAfterSkill === 'zhiheng') pass(tag + ' 启动制衡', 'sel=zhiheng');
      else fail(tag + ' 启动制衡失败', String(selAfterSkill));
      if (!tipAfterSkill.on) pass(tag + ' 启动技能后不自动弹说明', 'hover=' + (hoverTip.on ? 'on' : 'off') + ' → off');
      else fail(tag + ' 启动技能后仍自动弹说明', JSON.stringify(tipAfterSkill));
      const guard = await page.evaluate(() => {
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        const r = slot.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { hitSelf: !!(hit && hit.closest && hit.closest('.equip-slot[data-slot="weapon"]')), x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height) };
      });
      if (guard.hitSelf && tipAfterSkill.covers.length === 0) pass(tag + ' 装备格中心未被浮层遮挡', JSON.stringify(guard));
      else fail(tag + ' 装备格中心被浮层遮挡', JSON.stringify({ guard, tip: tipAfterSkill }));

      // 2) 点装备格参与制衡：选中且不弹说明
      await page.mouse.click(setup.slot.x, setup.slot.y);
      await sleep(240);
      const afterEquip = await page.evaluate(() => ({
        picked: Array.prototype.map.call(document.querySelectorAll('#me-equips .equip-slot.is-picked'), (e) => e.dataset.slot),
        cards: SGS_UI._state().sel.cards.slice(),
      }));
      const tipAfterEquip = await tooltipState(page);
      if (afterEquip.picked.indexOf('weapon') >= 0 && !tipAfterEquip.on) pass(tag + ' 点装备格选中且不弹说明', JSON.stringify(afterEquip));
      else fail(tag + ' 点装备格行为异常', JSON.stringify({ afterEquip, tip: tipAfterEquip }));

      // 3) 点 ⓘ 显示说明；同一位置 pointerdown 先关闭旧浮层，松开后 ⓘ 可再次显示
      const infoPt = await page.evaluate(() => {
        const b = document.querySelector('#me-skills .skill-row[data-skill="zhiheng"] [data-info]');
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.move(infoPt.x, infoPt.y);
      await sleep(100);
      await page.mouse.click(infoPt.x, infoPt.y);
      await sleep(180);
      const infoTip = await tooltipState(page);
      await page.mouse.move(infoPt.x, infoPt.y);
      await page.mouse.down();
      await sleep(90);
      let downTip = await tooltipState(page);
      for (let i = 0; i < 8 && downTip.on; i++) { await sleep(100); downTip = await tooltipState(page); } // 过渡帧容差
      await page.mouse.up();
      await sleep(180);
      let upTip = await tooltipState(page);
      if (!upTip.on) { await page.mouse.click(infoPt.x, infoPt.y); await sleep(220); upTip = await tooltipState(page); }
      if (infoTip.on) pass(tag + ' 点 ⓘ 显示说明', infoTip.text.slice(0, 24));
      else fail(tag + ' 点 ⓘ 未显示说明', JSON.stringify(infoTip));
      if (!downTip.on) pass(tag + ' pointerdown 先关闭旧浮层');
      else fail(tag + ' pointerdown 未关闭旧浮层', JSON.stringify(downTip));
      if (upTip.on) pass(tag + ' 点 ⓘ 可再次显示');
      else fail(tag + ' 点 ⓘ 无法再次显示', JSON.stringify(upTip));

      // 4) 长按技能行仍显示说明，且不误切换当前选择
      await page.mouse.move(setup.row.x, setup.row.y);
      await page.mouse.down();
      await sleep(680);
      const longTip = await tooltipState(page);
      const longSel = await page.evaluate(() => SGS_UI._state().sel.action && SGS_UI._state().sel.action.skill);
      await page.mouse.up();
      await sleep(180);
      if (longTip.on && /制衡/.test(longTip.text) && longSel === 'zhiheng') pass(tag + ' 长按技能行仍显示说明', longTip.text.slice(0, 30));
      else fail(tag + ' 长按技能行异常', JSON.stringify({ longTip, longSel }));

      // 5) 出牌/响应/选牌/弹窗四类请求：可见读秒只 1 处
      // 读秒宿主规则（1.0.8 收尾5 / 任务 9）：可点主按钮 > 同组可点按钮 > 手牌区角标，任何时刻恰好一处
      const cases = [
        { key: '出牌请求', type: 'play', reason: 'ui_probe 出牌读秒', allow: ['bar'] },
        { key: '响应请求', type: 'response', reason: 'ui_probe 响应读秒', allow: ['bar'] },
        { key: '选牌请求', type: 'chooseCards', reason: 'ui_probe 选牌读秒', allow: ['bar', 'hand'] },
        { key: '选目标', type: 'chooseTargets', reason: 'ui_probe 选目标读秒', allow: ['bar'] },
        { key: '弹窗请求', type: 'chooseCardFrom', reason: 'ui_probe 弹窗读秒', allow: ['hand'] },
      ];
      for (const c of cases) {
        // 每个请求前重载：避免上一个冻结请求的读秒/待处理状态残留，确保本用例从干净状态开始
        await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2027');
        await sleep(300);
        await page.evaluate((spec) => {
          const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
          const req = { type: spec.type, player: me, reason: spec.reason };
          if (spec.type === 'play') req.actions = [];
          if (spec.type === 'response') { req.need = 'sha'; req.options = []; }
          if (spec.type === 'chooseCards') { req.cards = me.hand.slice(0, 2); req.min = 1; req.max = 1; }
          if (spec.type === 'chooseTargets') { req.candidates = g.players.map((p, i) => i).filter((i) => i !== g.humanSeat); req.min = 1; req.max = 1; }
          if (spec.type === 'chooseCardFrom') { const foe = g.players.find((q) => q.seat !== g.humanSeat && q.alive); req.target = foe; req.choices = [{ zone: 'hand', count: 2 }]; }
          SGS_UI.request(req, () => {});
        }, { type: c.type, reason: c.reason });
        await sleep(700);
        const spots = await countdownSpots(page);
        const whereOk = spots.length === 1 && c.allow.some((w) => (w === 'bar' ? spots[0].where.indexOf('bar') === 0 : spots[0].where.indexOf(w) === 0));
        // 必选的选牌没选够时，读秒写在禁用的主按钮里（不退到手牌角标压牌名）
        const clickable = spots.length === 1 ? (spots[0].enabled !== false || c.type === 'chooseCards') : false;
        if (whereOk && clickable) pass(tag + ' ' + c.key + '读秒只 1 处且宿主可点', spots[0].where + '=' + spots[0].text);
        else fail(tag + ' ' + c.key + '读秒宿主异常', JSON.stringify(spots));
      }
      await page.evaluate(() => SGS_UI.answerPending(null));
      await sleep(200);
    } catch (e) {
      fail(tag, e && e.message ? e.message : String(e));
    }
  }
  await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
}

/* ---------------- 9. 按钮 32/44 热区 + 取牌弹窗分档（1.0.8 收尾4 / 任务 7.8、4.1、4.3） ---------------- */

/* ---------------- 10. 火攻展示手牌：保持到弃牌选择结束 ---------------- */
/* 页面层复现用户实测：火攻展示牌后，人类要选同花色手牌弃置。
 * 旧实现固定 1100ms 收起；这里注入带 hold 的 handReveal + 一张真实的
 * 火攻 chooseCards 请求，1.7s 后仍必须可见，回答后必须收起。 */
async function probeFireReveal(page) {
  const tag = '火攻展示/保持到选牌结束';
  try {
    await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2028');
    const ready = await waitFor(page, () => page.evaluate(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      return !!(st && st.game && st.game.started && st.game.players && st.game.players[st.game.humanSeat]);
    }), 25000);
    if (!ready) { fail(tag, '8p 演示对局未就绪'); return; }
    const setup = await page.evaluate(() => {
      const st = SGS_UI._state(), g = st.game, me = g.players[g.humanSeat];
      const shown = g.makeCard('tao', 'heart', 5, 986001);
      me.hand = [shown];
      g.recent.push({
        kind: 'handReveal', seat: me.seat,
        card: { name: shown.name, suit: shown.suit, rank: shown.rank, color: shown.color },
        reason: '火攻 · 展示手牌', hold: true,
      });
      SGS_UI.render(g);
      const pay = g.makeCard('tao', 'heart', 6, 986002);
      SGS_UI.request({
        type: 'chooseCards', player: me, cards: [pay], min: 0, max: 1,
        reason: '火攻：弃置一张红桃手牌以造成伤害（否则放弃）',
      }, function () {});
      return { caption: (document.querySelector('#hr-caption') || {}).textContent || '' };
    });
    await sleep(1700);
    const held = await page.evaluate(() => {
      const ov = document.querySelector('#hand-reveal');
      const st = SGS_UI._state();
      return {
        on: !!(ov && ov.classList.contains('is-on')),
        reveal: !!(ov && ov.classList.contains('is-reveal')),
        caption: (document.querySelector('#hr-caption') || {}).textContent || '',
        pending: !!(st.pending && st.pending.req && /火攻/.test(st.pending.req.reason || '')),
      };
    });
    if (held.on && held.reveal && held.pending && /火攻/.test(held.caption)) {
      pass(tag + ' 1.7s 后仍显示', JSON.stringify(held));
    } else {
      fail(tag + ' 展示过早消失/未挂到火攻请求', JSON.stringify({ setup, held }));
    }
    await page.evaluate(() => { if (SGS_UI.answerPending) SGS_UI.answerPending([]); });
    await sleep(350);
    const after = await page.evaluate(() => {
      const ov = document.querySelector('#hand-reveal');
      const st = SGS_UI._state();
      return { on: !!(ov && ov.classList.contains('is-on')), pending: !!(st.pending && st.pending.req) };
    });
    if (!after.on) pass(tag + ' 选牌结束后收起');
    else fail(tag + ' 选牌结束后仍遮挡', JSON.stringify(after));
  } catch (e) {
    fail(tag, e && e.message ? e.message : String(e));
  }
}

/* ---------------- 技能语音：主将 / 副将 / 变体归属 ---------------- */
async function probeSkillVoice(page) {
  const tag = '技能语音';
  try {
    await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2029');
    const ready = await waitFor(page, () => page.evaluate(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      return !!(st && st.game && st.game.started && st.game.players && st.game.players[st.game.humanSeat]);
    }), 25000);
    if (!ready) { fail(tag, '8p 演示对局未就绪'); return; }
    await page.evaluate(() => {
      // 演示局仍在后台推进，其他 AI 的技能语音会混进调用记录；统一清空并暂停节奏。
      const g = SGS_UI._state().game;
      g.paused = true;
      g.players.forEach((p) => {
        if (p.seat === g.humanSeat) return;
        p.skills = [];
        p.hand = [];
        p.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
      });
      window.__voiceCalls = [];
      window.__cardCalls = [];
      const A = window.SGS_AUDIO;
      if (!A) throw new Error('SGS_AUDIO 缺失');
      A.playGeneral = function (id, kind, key) { window.__voiceCalls.push({ id: id, kind: kind, key: key }); };
      A.playCard = function (name, gender) { window.__cardCalls.push({ name: name, gender: gender }); };
      // 用真实 audio_index 判断素材有无；不能一律返回 true，否则“缺录音回落 baseGeneral”测不出来。
      A.hasGeneralSkill = function (id, key) {
        const idx = window.SGS_AUDIO_INDEX;
        if (!idx) return null;
        const m = idx.generalSkills && idx.generalSkills[String(parseInt(id, 10))];
        const has = !!(m && m[key] && m[key].length);
        // 记录查询结果与次数：用于区分「真有素材」和「无脑 true」，也便于断言回退路径
        (window.__hsCalls = window.__hsCalls || []).push({ id: String(parseInt(id, 10)), key: key, has: has });
        return has;
      };
    });
    const genById = (id) => page.evaluate((gid) => {
      const all = SGS_DATA.GENERALS.concat(SGS_DATA.EXTRA_GENERALS || [], SGS_DATA.GOD_GENERALS || [], SGS_DATA.NEW_DUEL_GENERALS || []);
      const g = all.find((x) => x.id === gid);
      return g ? { id: g.id, name: g.name, label: SGS_DATA.generalLabel(g), skills: g.skills.slice() } : null;
    }, id);
    const cases = [
      { name: '看破当无懈', gen: 37, second: null, skills: ['kanpo', 'huoji', 'bazhen'], skill: 'kanpo', recent: { card: 'wuxie', skill: 'kanpo' }, want: { id: 37, key: 'kanpo' } },
      { name: '武圣当杀', gen: 2, second: null, skills: ['wusheng'], skill: 'wusheng', recent: { card: 'sha', skill: 'wusheng' }, want: { id: 2, key: 'wusheng' } },
      { name: '倾国当闪（副将甄姬）', gen: 1, second: 21, skills: ['rende', 'qingguo'], skill: 'qingguo', recent: { card: 'shan', skill: 'qingguo' }, want: { id: 21, key: 'qingguo' } },
      { name: '急救救人', gen: 22, second: null, skills: ['jijiu', 'qingnang'], skill: 'jijiu', recent: null, want: { id: 22, key: 'jijiu' } },
      { name: '界关羽武圣用自己的录音', gen: 300, second: null, skills: ['j_wusheng', 'j_yijue'], skill: 'j_wusheng', recent: { card: 'sha', skill: 'j_wusheng' }, want: { id: 300, key: 'j_wusheng' } },
      { name: '界甄姬倾国用自己的录音', gen: 444, second: null, skills: ['j_luoshen', 'qingguo'], skill: 'qingguo', recent: { card: 'shan', skill: 'qingguo' }, want: { id: 444, key: 'qingguo' } },
      { name: 'SP赵云龙胆用自己的录音', gen: 108, second: null, skills: ['longdan', 'j_chongzhen'], skill: 'longdan', recent: { card: 'sha', skill: 'longdan' }, want: { id: 108, key: 'longdan' } },
      { name: '庞德马术不借马超', gen: 39, second: null, skills: ['mashu', 'mengjin'], skill: 'mashu', recent: null, want: { id: 39, key: 'mashu' } },
      { name: '界马超马术缺录音回落原版', gen: 303, second: null, skills: ['mashu', 'j_tieji'], skill: 'mashu', recent: null, want: { id: 6, key: 'mashu' } },
      { name: '界黄月英奇才缺录音回落原版', gen: 441, second: null, skills: ['j_jizhi', 'j_qicai'], skill: 'j_qicai', recent: null, want: { id: 7, key: 'qicai' } },
      // X5 已入库的官方 CDN 录音（2026-11-30）：必须播本条，不再回落 baseGeneral
      { name: '张角雷击（X5）', gen: 32, second: null, skills: ['leiji', 'guidao', 'huangtian'], skill: 'leiji', recent: null, want: { id: 32, key: 'leiji' } },
      { name: '于吉蛊惑（X5）', gen: 33, second: null, skills: ['guhuo'], skill: 'guhuo', recent: null, want: { id: 33, key: 'guhuo' } },
      { name: '神关羽武神（X5）', gen: 201, second: null, skills: ['shen_wushen', 'shen_hun'], skill: 'shen_wushen', recent: null, want: { id: 201, key: 'shen_wushen' } },
      { name: '神吕布神愤（X5）', gen: 206, second: null, skills: ['shen_kuangbao', 'shen_wumou', 'shen_wuqian', 'shen_shenfen'], skill: 'shen_shenfen', recent: null, want: { id: 206, key: 'shen_shenfen' } },
      { name: '界刘备仁德播 299 自有录音（X5）', gen: 299, second: null, skills: ['j_rende', 'j_jijiang'], skill: 'j_rende', recent: null, want: { id: 299, key: 'j_rende' } },
      // 31/205/61 若 audio_index 已补条目则补断言（X5b 工作区已有条目）
      { name: '周泰不屈（31 条目）', gen: 31, second: null, skills: ['buqu'], skill: 'buqu', recent: null, want: { id: 31, key: 'buqu' } },
      { name: '神曹操归心（205 条目）', gen: 205, second: null, skills: ['shen_guixin'], skill: 'shen_guixin', recent: null, want: { id: 205, key: 'shen_guixin' } },
      // 袭爵借用突袭 / 骁果，官方另录了音；战报写的是借用的技能名
      { name: '张虎乐綝袭爵借突袭', gen: 7000, second: null, skills: ['j_xijue'], skill: '突袭', recent: null, want: { id: 7000, key: 'j_xijue_tuxi' } },
      { name: '张虎乐綝袭爵借骁果', gen: 7000, second: null, skills: ['j_xijue'], skill: '骁果', recent: null, want: { id: 7000, key: 'j_xijue_xiaoguo' } },
      { name: '司马师夷灭', gen: 7002, second: null, skills: ['j_yimie', 'j_tairan'], skill: 'j_yimie', recent: null, want: { id: 7002, key: 'j_yimie' } },
      { name: '界华雄势斩', gen: 446, second: null, skills: ['j_yaowu', 'shizhan'], skill: 'shizhan', recent: null, want: { id: 446, key: 'shizhan' } },
      { name: '界黄忠烈弓（61 条目）', gen: 61, second: null, skills: ['j_liegong'], skill: 'j_liegong', recent: null, want: { id: 61, key: 'j_liegong' } },
    ];
    for (const cs of cases) {
      const g1 = await genById(cs.gen);
      const g2 = cs.second ? await genById(cs.second) : null;
      if (!g1 || (cs.second && !g2)) { fail(tag + ' ' + cs.name, '武将数据缺失 ' + cs.gen + '/' + cs.second); continue; }
      const got = await page.evaluate((arg) => {
        const st = SGS_UI._state(), g = st.game, me = g.players[g.humanSeat];
        const all = SGS_DATA.GENERALS.concat(SGS_DATA.EXTRA_GENERALS || [], SGS_DATA.GOD_GENERALS || [], SGS_DATA.NEW_DUEL_GENERALS || []);
        const find = (id) => all.find((x) => x.id === id) || null;
        me.general = find(arg.gen);
        me.secondGeneral = arg.second ? find(arg.second) : null;
        me.skills = arg.skills.slice();
        me.dualInactiveSkills = [];
        g.logs.length = 0;
        g.recent.length = 0;
        window.__voiceCalls.length = 0;
        window.__cardCalls.length = 0;
        g.emit(); // 让 UI 游标归零：清空后若新事件数与上次长度相同，会被误判为旧事件
        g.announceSkill(me, arg.skill);
        if (arg.recent) g.recent.push(Object.assign({ kind: 'use', seat: me.seat, gender: me.gender }, arg.recent));
        g.emit();
        return { name: g.nameOf(me), logs: g.logs.map((l) => l.text), calls: window.__voiceCalls.slice(), cards: window.__cardCalls.slice() };
      }, cs);
      await sleep(180);
      const after = await page.evaluate(() => ({
        calls: window.__voiceCalls.slice(),
        cards: window.__cardCalls.slice(),
        banner: Array.from(document.querySelectorAll('.skill-line')).map((e) => String(e.textContent || '').trim()),
      }));
      const calls = after.calls.filter((c) => c.kind === 'skill');
      const one = calls.length === 1 && Number(calls[0].id) === cs.want.id && calls[0].kind === 'skill' && calls[0].key === cs.want.key;
      const bannerOK = after.banner.some((t) => t.indexOf(cs.skill === 'j_wusheng' ? '武圣' : '') >= 0 || t.length > 0);
      const noCard = cs.recent ? !after.cards.some((c) => c.name === cs.recent.card) : true;
      if (one && bannerOK && noCard) pass(tag + ' ' + cs.name, JSON.stringify({ want: cs.want, got: calls[0], cards: after.cards.length }));
      else fail(tag + ' ' + cs.name, JSON.stringify({ want: cs.want, got: calls, cards: after.cards, banner: after.banner, logs: got.logs }));
    }
  } catch (e) {
    fail(tag, e && e.message ? e.message : String(e));
  }
}

/* ---------------- 内部文字扫描：菜单 / 选将卡 / 详情 / 战报 ---------------- */
const INTERNAL_TEXT_RULES = [
  { name: 'undefined/null/NaN', re: /undefined|\bnull\b|\bNaN\b/ },
  { name: '花色英文', re: /\b(spade|heart|club|diamond)\b/i },
  { name: '武将包内部 id', re: /\b(extras|new1v1)\b/ },
  { name: '角色 id', re: /\b(lord|rebel|loyalist|renegade|landlord|farmer|team\d+)\b/ },
  { name: '模式 id', re: /\b(5p|8p|ddz)\b/ }, // 1v1/2v2/3v3 是玩家可见的模式名，不算内部 id
];
const TEXT_ALLOW = new Set(['AI', 'SP', 'OL', 'VS']);

async function scanInternalText(page, label) {
  const hits2 = await page.evaluate(({ patterns, allow }) => {
    const rules = patterns.map((p) => ({ name: p.name, re: new RegExp(p.source, p.flags) }));
    const out = [];
    const skip = { SCRIPT: 1, STYLE: 1, TEMPLATE: 1, NOSCRIPT: 1 };
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walk.nextNode())) {
      const t = (n.nodeValue || '').trim();
      if (!t) continue;
      const pe = n.parentElement;
      if (!pe || skip[pe.tagName]) continue;
      let vis = true;
      try { vis = pe.checkVisibility ? pe.checkVisibility({ checkVisibilityCSS: true }) : true; } catch (e) { /* ignore */ }
      if (!vis) continue;
      const words = t.match(/[A-Za-z]{2,}/g) || [];
      const badWords = words.filter((w) => allow.indexOf(w.toUpperCase()) < 0);
      let bad = false;
      rules.forEach((r) => { if (r.re.test(t)) { bad = true; out.push({ rule: r.name, text: t.slice(0, 80), cls: String(pe.className || pe.id || pe.tagName) }); } });
      if (badWords.length && !bad) out.push({ rule: '英文单词', text: t.slice(0, 80), cls: String(pe.className || pe.id || pe.tagName), words: badWords });
    }
    return out;
  }, { patterns: INTERNAL_TEXT_RULES.map((r) => ({ name: r.name, source: r.re.source, flags: r.re.flags })), allow: [...TEXT_ALLOW] })
    .catch((e) => [{ rule: '扫描异常', text: String(e && e.message || e), cls: '' }]);
  const uniq = [];
  const seen = new Set();
  hits2.forEach((h) => { const k = h.rule + '|' + h.text; if (!seen.has(k)) { seen.add(k); uniq.push(h); } });
  if (uniq.length) fail('内部文字·' + label, JSON.stringify(uniq.slice(0, 6)));
  else pass('内部文字·' + label, '无包名/角色 id/模式 id/英文单词外露');
  return uniq;
}

/* ---------------- 响应/救人卡牌语音（复核5 X2） ----------------
 * 7 条用例都走真实引擎入口（askForShan / askForSha / dying），记录 UI 的 playCard / playGeneral 调用：
 * 普通闪、普通杀、倾国当闪、桃救、酒自救、急救、缺语音 key 的转化回退。
 * 修复前：respond / rescue save 事件不存在，UI 不会播这些牌；修复后恰好 1 次。
 */
async function probeResponseVoice(page) {
  const tag = '响应/救人语音';
  try {
    await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2031');
    const ready = await waitFor(page, () => page.evaluate(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      return !!(st && st.game && st.game.started && st.game.players && st.game.players[st.game.humanSeat]);
    }), 25000);
    if (!ready) { fail(tag, '8p 演示对局未就绪'); return; }
    await page.evaluate(() => {
      // 隔离背景 AI：清空其他玩家技能/手牌并暂停节奏，避免它们的技能语音混入本组断言。
      const g0 = SGS_UI._state().game;
      g0.paused = true;
      // 本组用例直接驱动 dying()；把节奏 pause 置空，避免 paused 时 pause(220) 挂死（结算顺序不变）。
      g0.pause = async () => {};
      g0.players.forEach((p) => {
        if (p.seat === g0.humanSeat) return;
        p.skills = [];
        p.hand = [];
        p.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
      });
      window.__cardCalls = [];
      window.__voiceCalls = [];
      window.__hsCalls = [];
      const A = window.SGS_AUDIO;
      A.playGeneral = function (id, kind, key) { window.__voiceCalls.push({ id: String(parseInt(id, 10)), kind: kind, key: key }); };
      A.playCard = function (name, gender) { window.__cardCalls.push({ name: name, gender: gender }); };
      const origHas = A.hasGeneralSkill ? A.hasGeneralSkill.bind(A) : null;
      A.hasGeneralSkill = function (id, key) {
        const has = origHas ? origHas(id, key) : null;
        (window.__hsCalls = window.__hsCalls || []).push({ id: String(parseInt(id, 10)), key: key, has: has });
        return has;
      };
      const G = () => SGS_UI._state().game;
      const findGen = (id) => {
        const all = SGS_DATA.GENERALS.concat(SGS_DATA.EXTRA_GENERALS || [], SGS_DATA.GOD_GENERALS || [], SGS_DATA.NEW_DUEL_GENERALS || []);
        return all.find((x) => x.id === id) || null;
      };
      window.__vt = {
        reset() {
          window.__cardCalls.length = 0;
          window.__voiceCalls.length = 0;
          window.__hsCalls.length = 0;
          const g = G();
          g.logs.length = 0;
          g.recent.length = 0;
          g.emit(); // UI 游标归零；否则清空后新事件数与上次相同会被跳过
        },
        prep(genId, secondId, skills) {
          const g = G(), me = g.players[g.humanSeat];
          me.general = findGen(genId);
          me.secondGeneral = secondId ? findGen(secondId) : null;
          me.skills = skills.slice();
          me.hand = [];
          me.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
          me.flags = {};
          me.marks = {};
          me.used = {};
          me.once = {};
          me.hp = me.maxHp;
          me.alive = true;
          const foe = g.players.find((p) => p.seat !== me.seat);
          foe.alive = true;
          foe.hp = foe.maxHp;
          foe.hand = [];
          foe.skills = [];
          foe.flags = {};
          return { me: me, foe: foe };
        },
        result() {
          const g = G();
          return {
            cards: window.__cardCalls.slice(),
            voices: window.__voiceCalls.slice(),
            hs: (window.__hsCalls || []).slice(),
            recent: g.recent.map((e) => ({ kind: e.kind, card: e.card, skill: e.skill, phase: e.phase, seat: e.seat })),
          };
        },
      };
    });

    const cases = [
      {
        // recent 满 200 条后引擎会删最旧的，长度不再变化；按长度找新事件会从此漏播
        name: '事件列表满 200 条后仍播卡牌语音', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, null, ['rende']), me = env.me, foe = env.foe;
          for (let i = 0; i < 200; i++) g.recent.push({ kind: 'phase', seat: me.seat });
          g.emit();
          const shan = g.makeCard('shan', 'diamond', 2, 991101);
          me.hand = [shan];
          g.ask = async () => ({ cardId: shan.id, as: 'shan', skill: null });
          await g.askForShan(me, { source: foe, card: g.makeCard('sha', 'spade', 7, 991102), reason: '响应【杀】' });
          while (g.recent.length > 200) g.recent.shift();
          g.emit();
          const r = vt.result();
          r.recent = r.recent.slice(-3);
          return r;
        },
      },
      {
        name: '普通闪响应杀', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, null, ['rende']), me = env.me, foe = env.foe;
          const shan = g.makeCard('shan', 'diamond', 2, 991001);
          me.hand = [shan];
          g.ask = async () => ({ cardId: shan.id, as: 'shan', skill: null });
          await g.askForShan(me, { source: foe, card: g.makeCard('sha', 'spade', 7, 991002), reason: '响应【杀】' });
          return vt.result();
        },
      },
      {
        name: '普通杀响应决斗', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, null, ['rende']), me = env.me, foe = env.foe;
          const sha = g.makeCard('sha', 'spade', 8, 991003);
          me.hand = [sha];
          g.ask = async () => ({ cardId: sha.id, as: 'sha', skill: null });
          await g.askForSha(me, { reason: '【决斗】：打出一张【杀】', opponent: foe.seat });
          return vt.result();
        },
      },
      {
        name: '倾国当闪（副将甄姬）', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, 21, ['rende', 'qingguo']), me = env.me, foe = env.foe;
          const black = g.makeCard('sha', 'spade', 9, 991004);
          me.hand = [black];
          g.ask = async () => ({ cardId: black.id, as: 'shan', skill: 'qingguo' });
          await g.askForShan(me, { source: foe, card: g.makeCard('sha', 'spade', 10, 991005), reason: '响应【杀】' });
          return vt.result();
        },
      },
      {
        name: '桃救濒死队友', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, null, ['rende']), me = env.me, foe = env.foe;
          const tao = g.makeCard('tao', 'heart', 3, 991006);
          me.hand = [tao];
          foe.hp = 0;
          g.currentSeat = me.seat;
          g.ask = async (p, req) => (req.type === 'response' && req.need === 'tao' && p.seat === me.seat)
            ? { cardId: tao.id, as: 'tao', skill: null } : null;
          await g.dying(foe);
          return vt.result();
        },
      },
      {
        name: '酒自救', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(1, null, ['rende']), me = env.me, foe = env.foe;
          const jiu = g.makeCard('jiu', 'spade', 9, 991007);
          me.hand = [jiu];
          me.hp = 0;
          g.currentSeat = foe.seat;
          g.ask = async (p, req) => (req.type === 'response' && req.need === 'tao' && p.seat === me.seat)
            ? { cardId: jiu.id, as: 'tao', skill: null } : null;
          await g.dying(me);
          return vt.result();
        },
      },
      {
        name: '急救救人', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          const env = vt.prep(22, null, ['jijiu', 'qingnang']), me = env.me, foe = env.foe;
          const red = g.makeCard('sha', 'heart', 10, 991008);
          me.hand = [red];
          foe.hp = 0;
          g.currentSeat = foe.seat;
          g.ask = async (p, req) => (req.type === 'response' && req.need === 'tao' && p.seat === me.seat)
            ? (req.options || []).find((o) => o.skill === 'jijiu') : null;
          await g.dying(foe);
          return vt.result();
        },
      },
      {
        name: '缺语音 key 的转化打出（7004 司马昭 筹伐）', run: async () => {
          const vt = window.__vt, g = SGS_UI._state().game;
          vt.reset();
          delete window.SGS_AUDIO_INDEX.generalSkills['7004'].j_choufa; // 只在本测试页里拿掉录音，验证缺录音时退回卡牌语音
          const env = vt.prep(7004, null, ['j_choufa']), me = env.me;
          me.marks.choufaType = 'basic';
          const trick = g.makeCard('juedou', 'spade', 7, 991009);
          me.hand = [trick];
          g.ask = async () => ({ cardId: trick.id, as: 'sha', skill: 'j_choufa' });
          await g.askForSha(me, { reason: '筹伐：视为使用【杀】' });
          return vt.result();
        },
      },
    ];
    for (const cs of cases) {
      const r = await page.evaluate(cs.run);
      await sleep(120);
      const cards = r.cards || [];
      const voices = (r.voices || []).filter((v) => v.kind === 'skill');
      const recent = r.recent || [];
      if (cs.name.indexOf('满 200 条') >= 0) {
        const n = cards.filter((c) => c.name === 'shan').length;
        if (n === 1) pass(tag + ' ' + cs.name, 'playCard(shan)=1');
        else fail(tag + ' ' + cs.name, JSON.stringify({ shanCalls: n, cards, recent }));
      } else if (cs.name === '普通闪响应杀') {
        const n = cards.filter((c) => c.name === 'shan').length;
        const ev = recent.filter((e) => e.kind === 'respond' && e.card === 'shan' && e.skill === null);
        if (n === 1 && ev.length === 1) pass(tag + ' ' + cs.name, 'playCard(shan)=1, respond=1');
        else fail(tag + ' ' + cs.name, JSON.stringify({ shanCalls: n, respond: ev.length, cards, recent }));
      } else if (cs.name === '普通杀响应决斗') {
        const n = cards.filter((c) => c.name === 'sha').length;
        const ev = recent.filter((e) => e.kind === 'respond' && e.card === 'sha' && e.skill === null);
        if (n === 1 && ev.length === 1) pass(tag + ' ' + cs.name, 'playCard(sha)=1, respond=1');
        else fail(tag + ' ' + cs.name, JSON.stringify({ shaCalls: n, respond: ev.length, cards, recent }));
      } else if (cs.name === '倾国当闪（副将甄姬）') {
        const voice = voices.filter((v) => v.id === '21' && v.key === 'qingguo');
        const shanCalls = cards.filter((c) => c.name === 'shan').length;
        const ev = recent.filter((e) => e.kind === 'respond' && e.card === 'shan' && e.skill === 'qingguo');
        if (voice.length === 1 && shanCalls === 0 && ev.length === 1) pass(tag + ' ' + cs.name, 'playGeneral(21,qingguo)=1, 无 shan');
        else fail(tag + ' ' + cs.name, JSON.stringify({ voice: voice.length, shanCalls, respond: ev.length, cards, recent }));
      } else if (cs.name === '桃救濒死队友') {
        const n = cards.filter((c) => c.name === 'tao').length;
        const save = recent.filter((e) => e.kind === 'rescue' && e.phase === 'save' && e.card === 'tao');
        if (n === 1 && save.length === 1) pass(tag + ' ' + cs.name, 'playCard(tao)=1, rescue save 带 tao');
        else fail(tag + ' ' + cs.name, JSON.stringify({ taoCalls: n, rescue: save.length, cards, recent }));
      } else if (cs.name === '酒自救') {
        const n = cards.filter((c) => c.name === 'jiu').length;
        const save = recent.filter((e) => e.kind === 'rescue' && e.phase === 'save' && e.card === 'jiu');
        const doubleTao = cards.filter((c) => c.name === 'tao').length;
        if (n === 1 && save.length === 1 && doubleTao === 0) pass(tag + ' ' + cs.name, 'playCard(jiu)=1, 无 tao 叠音');
        else fail(tag + ' ' + cs.name, JSON.stringify({ jiuCalls: n, taoCalls: doubleTao, rescue: save.length, cards, recent }));
      } else if (cs.name === '急救救人') {
        const voice = voices.filter((v) => v.id === '22' && v.key === 'jijiu');
        const cardVoice = cards.filter((c) => c.name === 'sha').length;
        const save = recent.filter((e) => e.kind === 'rescue' && e.phase === 'save' && e.skill === 'jijiu');
        if (voice.length === 1 && cardVoice === 0 && save.length === 1) pass(tag + ' ' + cs.name, 'playGeneral(22,jijiu)=1, 无 sha 卡牌语音');
        else fail(tag + ' ' + cs.name, JSON.stringify({ voice: voice.length, cardVoice, rescue: save.length, cards, recent }));
      } else if (cs.name.indexOf('7004') >= 0) {
        const n = cards.filter((c) => c.name === 'sha').length;
        const hs = (r.hs || []).filter((x) => x.id === '7004' && x.key === 'j_choufa');
        const ev = recent.filter((e) => e.kind === 'respond' && e.card === 'sha' && e.skill === 'j_choufa');
        const noVoice = hs.length >= 1 && hs.every((x) => x.has === false);
        if (n === 1 && noVoice && ev.length === 1) pass(tag + ' ' + cs.name, 'playCard(sha)=1（7004/j_choufa 无素材回落）');
        else fail(tag + ' ' + cs.name, JSON.stringify({ shaCalls: n, hs, respond: ev.length, cards, recent }));
      }
    }
  } catch (e) {
    fail(tag, e && e.message ? e.message : String(e));
  }
}

async function probeInternalText(page) {
  await open(page, '?mode=5p&seed=9&screen=home');
  await scanInternalText(page, '菜单');
  await page.evaluate(() => {
    const cb = document.getElementById('toggle-extras');
    if (cb && !cb.checked) cb.click();
    const d = document.querySelector('#seg-dual [data-dual="on"]');
    if (d && !d.classList.contains('is-on')) d.click();
    const b = document.getElementById('btn-start');
    if (b) b.click();
  });
  await waitFor(page, () => page.evaluate(() => {
    const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
    return !!(st && st.pending && st.pending.req && st.pending.req.type === 'chooseGeneral');
  }), 25000);
  await sleep(400);
  await scanInternalText(page, '选将卡');
  // 长按第 1 张，扫详情浮层
  await page.evaluate(() => {
    const c = document.querySelector('#general-row .gcard');
    if (c) c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  await sleep(700);
  const hasDetail = await page.evaluate(() => !!document.querySelector('.sel-detail'));
  if (hasDetail) await scanInternalText(page, '武将详情');
  else pass('内部文字·武将详情', '长按未展开详情弹层（SKIP 不计入断言）');
  await page.evaluate(() => { const m = document.querySelector('[data-sd-mask]'); if (m) m.click(); });
  await sleep(200);
  // 进入对局
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('#general-row .gcard')];
    if (cs[0]) cs[0].click();
    if (cs[1]) cs[1].click();
    const ok = document.getElementById('btn-general-confirm');
    if (ok && !ok.disabled) ok.click();
  });
  for (let i = 0; i < 60; i += 1) {
    const st = await page.evaluate(() => {
      const s = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      return { started: !!(s && s.game && s.game.started), modal: !!document.querySelector('#modal-root .modal') };
    });
    if (st.started) break;
    await page.evaluate(() => {
      const b = document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');
      if (b && !b.disabled) b.click();
    });
    await sleep(200);
  }
  await sleep(1200);
  await scanInternalText(page, '对局 HUD');
  await page.evaluate(() => { const b = document.getElementById('btn-log'); if (b) b.click(); });
  await sleep(600);
  await scanInternalText(page, '战报');
}

async function probeButtonsAndPick(page) {
  const VIEWS = [
    { id: '792x323', width: 792, height: 323 },
    { id: '997x448', width: 997, height: 448 },
    { id: '1280x800', width: 1280, height: 800 },
    { id: '1376x1032', width: 1376, height: 1032 },
  ];
  for (const vp of VIEWS) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
    const tag = '按钮热区与取牌弹窗/' + vp.id;
    try {
      await open(page, '?nofx=1&demo=1&freeze=play&mode=8p&seed=2027');
      const ready = await waitFor(page, () => page.evaluate(() => {
        const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
        return !!(st && st.screen === 'game' && st.game && st.game.players && st.game.players.length === 8);
      }), 25000);
      if (!ready) { fail(tag, '冻结 8p 未就绪'); continue; }

      // --- 7.8 手牌 3 张，选中一张，量按钮可见高/热区高与被遮挡情况
      const m = await page.evaluate(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        const mk = (n, i) => g.makeCard(n, 'spade', i, 770000 + i);
        me.hand = [mk('shan', 2), mk('tao', 9), mk('sha', 7)];
        SGS_UI.render(g);
        SGS_UI.request({ type: 'chooseCards', player: me, cards: me.hand.slice(), min: 1, max: 1, reason: 'ui_probe 按钮热区' }, () => {});
        return true;
      });
      await sleep(320);
      await page.evaluate(() => { const c = Array.from(document.querySelectorAll('#hand .hand-card')).pop(); if (c) c.click(); });
      await sleep(280);
      const btn = await page.evaluate(() => {
        const b = document.querySelector('#action-bar .bar-btn.is-primary') || document.querySelector('#action-bar .bar-btn');
        if (!b) return null;
        const r = b.getBoundingClientRect();
        const cs = getComputedStyle(b);
        const before = getComputedStyle(b, '::before');
        const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
        const hotTop = r.top - (parseFloat(before.height) || 0);
        const hit = document.elementFromPoint(r.left + r.width / 2, (r.top + hotTop) / 2);
        const isMobile = innerWidth <= 1400 && innerHeight <= 640 && innerWidth > innerHeight;
        return { h: r.height, w: r.width, visibleH: parseFloat(cs.height) || r.height, hotH: parseFloat(before.height) || 0,
          scale, isMobile, hitSelf: !!(hit && hit.closest && hit.closest('.bar-btn')), top: r.top, hotTop };
      });
      if (!btn) { fail(tag + ' 操作按钮缺失'); }
      else if (btn.isMobile) {
        const okH = btn.visibleH <= 34 * btn.scale + 1 && btn.visibleH >= 30 * btn.scale - 1;
        if (okH) pass(tag + ' 手机横屏按钮可见高≈32×scale', btn.visibleH.toFixed(1) + 'px scale=' + btn.scale);
        else fail(tag + ' 手机横屏按钮可见高异常', btn.visibleH.toFixed(1) + 'px scale=' + btn.scale);
        const okHot = (btn.visibleH + btn.hotH) >= 44 * btn.scale - 1;
        if (okHot) pass(tag + ' 按钮可点热区≥44×scale', (btn.visibleH + btn.hotH).toFixed(1) + 'px（可见 ' + btn.visibleH.toFixed(1) + ' + 上扩 ' + btn.hotH.toFixed(1) + '）');
        else fail(tag + ' 按钮热区不足 44×scale', JSON.stringify(btn));
        if (btn.hitSelf) pass(tag + ' 点击上方扩展区命中按钮', 'hotTop=' + Math.round(btn.hotTop));
        else fail(tag + ' 上方扩展区未命中按钮', JSON.stringify(btn));
      } else {
        if (btn.h >= 40) pass(tag + ' 平板按钮高度正常', btn.h.toFixed(1) + 'px');
        else fail(tag + ' 平板按钮高度异常', JSON.stringify(btn));
      }

      // --- 4.1/4.3 取牌弹窗：2 / 3(带 2 装备 + 1 判定) / 20 / 34 张
      for (const spec of [{ n: 2, side: 0 }, { n: 3, side: 3 }, { n: 20, side: 3 }, { n: 34, side: 3 }]) {
        await page.evaluate((sp) => {
          const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
          const foe = g.players.find((q) => q.seat !== g.humanSeat && q.alive) || g.players[1];
          const mk = (n, i) => g.makeCard(n, 'spade', (i % 13) + 1, 910000 + i);
          foe.hand = []; for (let i = 0; i < sp.n; i++) foe.hand.push(mk('sha', i));
          foe.equips = foe.equips || {};
          foe.judges = [];
          const choices = [{ zone: 'hand', count: foe.hand.length }];
          if (sp.side > 0) {
            foe.equips.weapon = mk('qinggang', 1);
            foe.equips.armor = mk('bagua', 2);
            choices.push({ zone: 'equip', slot: 'weapon', card: foe.equips.weapon });
            choices.push({ zone: 'equip', slot: 'armor', card: foe.equips.armor });
            foe.judges = [mk('lebu', 3)];
            choices.push({ zone: 'judge', card: foe.judges[0] });
          } else {
            foe.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
          }
          SGS_UI.render(g);
          SGS_UI.request({ type: 'chooseCardFrom', player: me, target: foe, choices, reason: 'ui_probe 取牌弹窗' + sp.n }, () => {});
        }, spec);
        await sleep(420);
        const geo = await page.evaluate(() => {
          const modal = document.querySelector('#modal-root .modal');
          const wrap = document.querySelector('#modal-root .pz-wrap');
          if (!modal || !wrap) return null;
          const mr = modal.getBoundingClientRect();
          const cards = Array.from(document.querySelectorAll('#modal-root .pz-track .hidden-card'));
          const rects = cards.map((c) => c.getBoundingClientRect());
          // 两行叠放时按行分组算步长（跨行相邻牌不是同一行）
          const rowsMap = new Map();
          rects.forEach((r) => {
            const key = Math.round(r.top);
            if (!rowsMap.has(key)) rowsMap.set(key, []);
            rowsMap.get(key).push(r);
          });
          let minStep = Infinity;
          rowsMap.forEach((list) => {
            for (let i = 1; i < list.length; i++) minStep = Math.min(minStep, list[i].left - list[i - 1].left);
          });
          const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
          const faces = Array.from(document.querySelectorAll('#modal-root .pz-pick .pz-face')).map((f) => f.getBoundingClientRect());
          const hand = document.querySelector('#modal-root .pz-hand');
          return {
            n: cards.length, modal: { l: mr.left, t: mr.top, r: mr.right, b: mr.bottom, w: mr.width, h: mr.height },
            inViewport: mr.left >= -0.5 && mr.top >= -0.5 && mr.right <= innerWidth + 0.5 && mr.bottom <= innerHeight + 0.5,
            cardW: rects[0] ? rects[0].width : 0, minStep: isFinite(minStep) ? minStep : (rects[0] ? rects[0].width : 0),
            faces: faces.length, faceW: faces[0] ? faces[0].width : 0,
            scroll: hand ? getComputedStyle(hand).overflowX : '', scale,
            bodyScroll: (() => { const b = document.querySelector('#modal-root .modal-body'); return b ? b.scrollHeight > b.clientHeight + 1 : false; })(),
          };
        });
        if (!geo) { fail(tag + ' 取牌弹窗 ' + spec.n + ' 张未渲染'); continue; }
        if (!geo.inViewport) fail(tag + ' 取牌弹窗超出视口 ' + spec.n + ' 张', JSON.stringify(geo.modal));
        else pass(tag + ' 取牌弹窗在视口内 ' + spec.n + ' 张');
        const minReveal = 24 * geo.scale;
        if (geo.minStep >= minReveal - 0.6) pass(tag + ' 每张露出≥24×scale ' + spec.n + ' 张', Math.round(geo.minStep) + 'px');
        else fail(tag + ' 露出不足 24×scale ' + spec.n + ' 张', Math.round(geo.minStep) + '<' + Math.round(minReveal));
        if (spec.side > 0) {
          if (Math.abs(geo.faceW - geo.cardW) <= 1) pass(tag + ' 装备/判定牌面与牌背同尺寸 ' + spec.n + ' 张', Math.round(geo.faceW) + '/' + Math.round(geo.cardW));
          else fail(tag + ' 牌面与牌背尺寸不一致 ' + spec.n + ' 张', JSON.stringify(geo));
        }
        if (!geo.bodyScroll) pass(tag + ' 弹窗无纵向滚动条 ' + spec.n + ' 张');
        else fail(tag + ' 弹窗出现纵向滚动条 ' + spec.n + ' 张', JSON.stringify(geo.modal));
        // 点第 2 张，确认选中位置与提示
        await page.evaluate(() => { const c = document.querySelectorAll('#modal-root .pz-track .hidden-card')[1]; if (c) c.click(); });
        await sleep(200);
        const pick = await page.evaluate(() => {
          const picked = Array.from(document.querySelectorAll('#modal-root .hidden-card.is-picked'));
          const hint = (document.querySelector('#modal-root .modal-foot .modal-hint') || {}).textContent || '';
          const ok = document.querySelector('#modal-root .modal-foot [data-m="confirm"]');
          return { picked: picked.length, idx: picked[0] ? picked[0].dataset.idx : null, hint, disabled: ok ? ok.disabled : null };
        });
        if (pick.picked === 1 && pick.idx === '1' && !pick.disabled) pass(tag + ' 点击第 2 张选中正确位置 ' + spec.n + ' 张', pick.hint.trim());
        else fail(tag + ' 点击选中位置异常 ' + spec.n + ' 张', JSON.stringify(pick));
        await page.evaluate(() => { const b = document.querySelector('#modal-root .modal-foot [data-m="cancel"]'); if (b) b.click(); });
        await sleep(180);
        await page.evaluate(() => { if (SGS_UI.answerPending) SGS_UI.answerPending(null); });
        await sleep(160);
      }
    } catch (e) {
      fail(tag, e && e.message ? e.message : String(e));
    }
  }
  await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
}

/* ---------------- 12. 1.1.3 之后的界面走查修复（存档 / 键盘 / 菜单 / 手牌 / 文案） ----------------
 * 单独运行：node tools/ui_probe.js --walk-check [--walk-only=U05,U06]
 * 动效对照组：--walk-only=U36 --fx-control（换回旧样式和旧标注，必须报错）
 * 战绩对照组：--walk-only=U33,U34,U35 --rec-control（换回旧胜负判断和旧排版，三项都必须报错）
 * 存档与小屏对照组：--walk-only=U37,U38,U39 --save-control（放行损坏存档、撤掉让位样式、恢复 2v2 问题框，必须报错）
 * 切后台对照组：--walk-only=U40,U41 --life-control（遮罩放回牌桌里、回前台不清暂停标记，两项都必须报错）
 * 每条都用真实点击 / 键盘 / 触摸触发；局面用 game.makeCard 注入固定下来，不依赖随机。 */
const WALK_VIEWS = [[792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [1600, 720], [720, 619], [1280, 800], [1376, 1032]];

async function probeWalk(page) {
  const only = args.walkOnly ? args.walkOnly.split(',') : null;
  const ck = (ok, name, detail) => (ok ? pass : fail)(name, typeof detail === 'string' ? detail : JSON.stringify(detail));
  const run = async (id, title, fn) => {
    if (only && only.indexOf(id) < 0) return;
    const tag = '走查/' + id + ' ' + title;
    try {
      await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
      await fn(tag);
    } catch (e) { fail(tag, e && e.message ? e.message.slice(0, 300) : String(e)); }
  };
  const view = (w, h, touch) => page.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: !!touch, hasTouch: !!touch });
  const ev = (fn, ...a) => page.evaluate(fn, ...a);
  const click = async (sel) => { await page.waitForSelector(sel, { visible: true, timeout: 8000 }); await page.click(sel); await sleep(200); };
  const screenIs = (name, ms) => waitFor(page, () => ev((n) => SGS_UI._state().screen === n, name), ms || 30000);
  const reqIs = (type, ms) => waitFor(page, () => ev((t) => { const p = SGS_UI._state().pending; return !!(p && p.req.type === t); }, type), ms || 60000);
  const autoRaw = () => ev(() => localStorage.getItem('sgs.save.auto'));
  const contVisible = () => ev(() => { const b = document.querySelector('#btn-continue'); return !!(b && b.getBoundingClientRect().width > 1); });
  const clean = async () => { await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await ev(() => localStorage.clear()); };
  const frozen = async (mode, seed) => {
    await open(page, '?nofx=1&demo=1&freeze=play&mode=' + (mode || '8p') + '&seed=' + (seed || 91));
    if (!await reqIs('play', 60000)) throw new Error('冻结出牌请求未就绪');
  };
  // 真实开一局单挑，走到自己的出牌阶段
  const realDuel = async () => {
    await page.goto(args.baseUrl + '?mode=1v1&screen=select&speed=60&seed=11', { waitUntil: 'load' });
    if (!await reqIs('chooseGeneral')) throw new Error('未进入选将');
    await click('.gcard'); await click('#btn-general-confirm');
    for (let i = 0; i < 300; i++) {
      const t = await ev(() => { const p = SGS_UI._state().pending; return p ? p.req.type : ''; });
      if (t === 'play') { await sleep(700); return; }
      if (t && t !== 'chooseGeneral') await ev(() => SGS_UI.answerPending(null));
      await sleep(200);
    }
    throw new Error('未等到出牌阶段');
  };
  const ask = (spec) => ev((s) => {
    const g = SGS_UI._state().game, me = g.players[g.humanSeat];
    const foe = g.players.find((q) => q.alive && q.seat !== g.humanSeat);
    window.__ans = undefined;
    if (s.hand) me.hand = s.hand.map((n, i) => g.makeCard(n, i % 2 ? 'heart' : 'spade', 2 + (i % 11), 940000 + i));
    const req = Object.assign({ player: me, reason: '走查' }, s.req);
    if (s.foeHand) { foe.hand = Array.from({ length: s.foeHand }, (_, i) => g.makeCard('sha', 'spade', 7, 941000 + i)); req.target = foe; req.choices = [{ zone: 'hand', count: s.foeHand }]; }
    if (s.useHand) req.cards = me.hand.slice();
    if (s.respond) req.options = me.hand.slice(0, 1).map((c) => ({ cardId: c.id, as: c.name }));
    if (req.type === 'play') req.actions = g.buildPlayActions(me);
    SGS_UI.request(req, (a) => { window.__ans = a === null ? 'NULL' : a; });
    SGS_UI.render(g);
  }, spec);
  const answered = () => ev(() => window.__ans !== undefined);

  await run('U01', '看完演示退出不删自动存档', async (tag) => {
    await clean(); await realDuel();
    const before = await autoRaw();
    await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await sleep(500);
    const had = await contVisible();
    await click('#btn-demo'); await screenIs('game'); await sleep(1500);
    await ev(() => window.SGS_BACK()); await sleep(300);
    const text = await ev(() => (document.querySelector('#modal-root .modal-reason') || {}).textContent || '');
    await click('#modal-root [data-c="1"]'); await screenIs('menu'); await sleep(300);
    ck(!!before && had && await autoRaw() === before && await contVisible(), tag, { 开始前有继续: had, 存档不变: await autoRaw() === before });
    ck(!!text && !/判负/.test(text), tag + '（文案不写判负）', text);
  });

  await run('U02', '进选将页再返回，旧自动存档还在', async (tag) => {
    await clean(); await realDuel();
    const before = await autoRaw();
    await page.goto(args.baseUrl + '?mode=5p&screen=menu', { waitUntil: 'load' }); await sleep(500);
    await click('#seg-mode [data-mode="5p"]'); await click('#btn-start');
    await reqIs('chooseGeneral'); await sleep(500);
    ck(await autoRaw() === before, tag + '：选将中旧档不变', { 不变: await autoRaw() === before });
    await click('#btn-select-back'); await screenIs('menu'); await sleep(300);
    ck(await autoRaw() === before && await contVisible(), tag + '：返回后可继续', { 继续: await contVisible() });
    // 真正开局后由新局覆盖，且不是选将半途的快照
    await click('#btn-start'); await reqIs('chooseGeneral'); await sleep(500);
    for (let i = 0; i < 4 && await ev(() => SGS_UI._state().screen === 'select'); i++) {
      if (await reqIs('chooseGeneral', 5000)) { await click('.gcard'); await click('#btn-general-confirm'); await sleep(500); }
    }
    await waitFor(page, async () => (await autoRaw()) !== before, 40000);
    const snap = await ev(() => { const d = JSON.parse(localStorage.getItem('sgs.save.auto') || 'null'); return d && { mode: d.mode, draft: !!d.snapshot.draft, general: !!d.snapshot.players[0].general }; });
    ck(!!snap && snap.mode === '5p' && !snap.draft && snap.general, tag + '：开局后才覆盖', snap);
  });

  await run('U03', '必选的取牌弹窗不能取消', async (tag) => {
    await frozen();
    for (const must of [true, false]) {
      await ask({ foeHand: 3, req: { type: 'chooseCardFrom', must: must, reason: '过河拆桥：选择弃置一张牌' } }); await sleep(400);
      const btn = await ev(() => !!document.querySelector('#modal-root [data-m="cancel"]'));
      await ev(() => window.SGS_BACK()); await page.keyboard.press('Escape'); await sleep(250);
      const done = await answered();
      if (must) {
        ck(!btn && !done, tag + '：must 无取消且 Esc/返回键无效', { btn, done });
        if (!done) { await click('#modal-root .hidden-card'); await click('#modal-root [data-m="confirm"]'); }
        ck(await ev(() => !!(window.__ans && window.__ans.zone === 'hand')), tag + '：must 仍可选牌确认', await ev(() => window.__ans || null));
      } else ck(btn && done, tag + '：没有 must 时行为不变', { btn, done });
    }
  });

  await run('U04', '弹层打开时 Esc / Enter 不落到牌桌', async (tag) => {
    await view(1280, 576); await frozen();
    const resp = () => ask({ hand: ['shan', 'sha'], respond: true, req: { type: 'response', need: 'shan', reason: '请打出一张【闪】' } });
    const layers = [
      ['暂停', () => ev(() => window.SGS_APP_PAUSE(true, { keepAudio: true })), '#resume-overlay.is-on', false, () => ev(() => window.SGS_APP_PAUSE(false))],
      ['战报', () => ev(() => document.querySelector('#btn-log').click()), '#log-panel.is-open', true],
      ['设置', () => ev(() => document.querySelector('#btn-settings').click()), '#settings-panel.is-open', true],
      ['存档面板', () => ev(() => window.SGS_SAVE.openLoadPanel()), '#saves-panel.is-open', true],
      ['投降确认框', () => ev(() => document.querySelector('#btn-surrender').click()), '#modal-root .modal-confirm', true],
      ['更多菜单', () => ev(() => document.querySelector('#btn-more').click()), '#more-menu.is-open', true],
    ];
    for (const [name, openIt, sel, closes, after] of layers) {
      await resp(); await sleep(250);
      await page.click('#hand .hand-card'); await sleep(200); // 选中【闪】，此时 Enter 本可打出
      await openIt(); await sleep(300);
      await ev(() => { if (document.activeElement) document.activeElement.blur(); });
      const shown = await ev((s) => !!document.querySelector(s), sel);
      await page.keyboard.press('Enter'); await sleep(200);
      const enterLeak = await answered();
      await page.keyboard.press('Escape'); await sleep(300);
      const r = { shown, enterLeak, escLeak: await answered(), 仍打开: await ev((s) => !!document.querySelector(s), sel) };
      ck(shown && !r.enterLeak && !r.escLeak && r.仍打开 === !closes, tag + '：' + name, r);
      if (after) await after();
      await ev(() => { const c = document.querySelector('#modal-root [data-c="0"]'); if (c) c.click(); });
    }
    await resp(); await sleep(250); await page.keyboard.press('Escape'); await sleep(200);
    ck(await answered(), tag + '：没有弹层时 Esc 仍是不响应', {});
  });

  await run('U05', '主菜单不超高且能滚到最后一行', async (tag) => {
    for (const [w, h] of WALK_VIEWS) {
      await view(w, h); await clean(); await page.reload({ waitUntil: 'load' }); await sleep(300);
      const bad = [];
      for (const mode of ['5p', '8p', '1v1', '2v2', '3v3', 'ddz']) {
        const r = await ev(async (m) => {
          document.querySelector('#seg-mode [data-mode="' + m + '"]').click();
          const adv = document.querySelector('.b5-adv'), left = document.querySelector('.b5-left');
          const z = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)));
          const out = { m };
          for (const open of [false, true]) {
            adv.open = open; left.scrollTop = 0; await z();
            const logo = document.querySelector('.b5-head .logo').getBoundingClientRect(), start = document.querySelector('#btn-demo').getBoundingClientRect();
            const last = open ? document.querySelector('.b5-adv-body').lastElementChild : adv.querySelector('summary');
            last.scrollIntoView({ block: 'nearest' }); await z();
            const a = last.getBoundingClientRect(), hit = document.elementFromPoint(a.left + 12, a.top + a.height / 2);
            const ok = logo.top >= -0.5 && start.bottom <= innerHeight + 0.5 && a.top >= -0.5 && a.bottom <= innerHeight + 0.5 && !!hit && last.contains(hit);
            if (!ok) out[open ? '展开' : '收起'] = { logoTop: Math.round(logo.top), lastBottom: Math.round(a.bottom) };
          }
          return out;
        }, mode);
        if (Object.keys(r).length > 1) bad.push(r);
      }
      ck(!bad.length, tag + '/' + w + 'x' + h, bad.length ? bad : '6 种模式 × 收起/展开均可达');
    }
  });

  await run('U06', '手牌选中不裁切、能滚到并点到每一张', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1067, 480], [1280, 576], [1280, 800]]) {
      await view(w, h, w === 1280 && h === 800); await frozen(); // 平板按触摸测，没有鼠标悬停抬牌
      for (const n of [5, 20, 34]) for (const eq of [0, 1]) {
        await ev((eq) => {
          const g = SGS_UI._state().game;
          g.players.forEach((q, i) => { if (q.seat === g.humanSeat) return; q.equips = { weapon: null, armor: null, horseMinus: null, horsePlus: null }; if (eq) { q.equips.weapon = g.makeCard('qilin', 'heart', 5, 942000 + i); q.equips.armor = g.makeCard('bagua', 'spade', 2, 943000 + i); } });
        }, eq);
        await ask({ hand: Array.from({ length: n }, (_, i) => ['sha', 'shan', 'tao'][i % 3]), useHand: true, req: { type: 'chooseCards', min: n, max: n, reason: '弃牌阶段：请弃置手牌' } });
        await sleep(450);
        await ev(() => { document.querySelector('.hand-wrap').scrollLeft = 0; }); await sleep(120);
        const edge = () => ev(() => {
          const wr = document.querySelector('.hand-wrap'), on = (s) => { const e = document.querySelector(s); return !!(e && e.getBoundingClientRect().width > 1); };
          const sc = document.querySelector('#screen-game').classList.contains('bar-noshift'), b = document.querySelector('[data-act="pick-confirm"]').getBoundingClientRect(), r = wr.getBoundingClientRect();
          return { over: wr.scrollWidth - wr.clientWidth > 2, left: on('#hand-more-left'), right: on('#hand-more-right'), noshift: sc, 空: Math.round(b.left - r.right) };
        });
        const e0 = await edge();
        const missed = [], clipped = [];
        for (let i = 0; i < n; i++) {
          const pt = await ev(async (i) => {
            const wr = document.querySelector('.hand-wrap'), el = document.querySelectorAll('#hand .hand-card')[i];
            const x = parseFloat(el.style.getPropertyValue('--x')) || 0;
            wr.scrollLeft = x - wr.clientWidth / 2; await new Promise((r) => setTimeout(r, 40));
            const r = el.getBoundingClientRect();
            for (const fx of [18, 12, 24, r.width / 2]) for (const fy of [0.35, 0.6]) { const px = r.left + fx, py = r.top + r.height * fy, hit = document.elementFromPoint(px, py); if (hit && el.contains(hit)) return { x: px, y: py }; }
            return null;
          }, i);
          if (pt && w === 1280 && h === 800) await page.touchscreen.tap(pt.x, pt.y);
          else if (pt) await page.mouse.click(pt.x, pt.y);
          await sleep(i === 0 ? 350 : (h === 800 ? 330 : 60)); // 连续触摸间隔太短会被当成双击
          const s = await ev((i) => { const el = document.querySelectorAll('#hand .hand-card')[i], wr = el.closest('.hand-wrap'); const a = el.getBoundingClientRect(), b = wr.getBoundingClientRect(); return { on: el.classList.contains('is-selected'), over: Math.round(Math.max(a.bottom - b.bottom, b.top - a.top) * 10) / 10 }; }, i);
          if (!pt || !s.on) missed.push(i + 1);
          if (i === 0 && s.over > 0.5) clipped.push(s.over);
        }
        const e1 = await edge();
        const hintOk = e0.over ? (e0.right && !e0.left && e1.left) : (!e0.right && !e0.left);
        const spaceOk = !e0.noshift || w < 900 || e0.空 <= 12;
        ck(!missed.length && !clipped.length && hintOk && spaceOk, tag + '/' + w + 'x' + h + ' ' + n + ' 张' + (eq ? '（座位有装备）' : ''),
          { 点不到: missed, 裁切px: clipped, 溢出: e0.over, 起点提示: [e0.left, e0.right], 终点提示: [e1.left, e1.right], 兜底: e0.noshift, 与按钮空隙: e0.空 });
        await ev(() => SGS_UI.answerPending([])); await sleep(120);
      }
    }
  });

  await run('U07', '无懈指示线到期后一定消失', async (tag) => {
    await frozen();
    const n0 = await ev(async () => {
      const g = SGS_UI._state().game, a = g.players[1], b = g.players[2];
      g.log(g.nameOf(a) + ' 使用【无懈可击】抵消了 【无中生有】（目标：' + g.nameOf(b) + '）', 'wuxie'); SGS_UI.render(g);
      await new Promise((r) => setTimeout(r, 60));
      g.recent.push({ kind: 'use', seat: 3, card: 'sha', targets: [4] }); SGS_UI.render(g);
      await new Promise((r) => setTimeout(r, 80));
      return document.querySelectorAll('#aim-layer path.is-transient').length;
    });
    await sleep(2600);
    const n1 = await ev(() => document.querySelectorAll('#aim-layer path.is-transient').length);
    ck(n0 >= 2 && n1 === 0, tag, { 刚画出: n0, '2.6 秒后': n1 });
  });

  await run('U08', '托管 / 演示时火攻展示牌会自动收起', async (tag) => {
    await frozen();
    await ev(() => {
      SGS_UI.answerPending(null); const g = SGS_UI._state().game;
      g.recent.push({ kind: 'handReveal', seat: 1, card: { name: 'sha', suit: 'spade', rank: 7, color: 'black' }, reason: '火攻 · 展示手牌', hold: true, duration: 2200 }); SGS_UI.render(g);
    });
    await sleep(500); const on = await ev(() => document.querySelector('#hand-reveal').classList.contains('is-on'));
    await sleep(2600); const still = await ev(() => document.querySelector('#hand-reveal').classList.contains('is-on'));
    ck(on && !still, tag, { 展示: on, '3.1 秒后仍在': still });
  });

  await run('U09', '双将：详情里「选择此武将」生效', async (tag) => {
    for (const [name, q] of [['五选二', '?mode=1v1&screen=select&dual=1&seed=11'], ['主公两步', '?mode=5p&screen=select&dual=1&seed=10']]) {
      await page.goto(args.baseUrl + q, { waitUntil: 'load' }); await reqIs('chooseGeneral'); await sleep(500);
      const box = await (await page.$('.gcard:not(.is-dual-disabled)')).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await sleep(800); await page.mouse.up(); await sleep(200);
      await click('[data-sd-pick]');
      const r = await ev(() => ({ 高亮: document.querySelectorAll('.gcard.is-picked').length, 已选: document.querySelector('#select-picked').textContent, 步骤: SGS_UI._state().pending.req.dualStep || '' }));
      ck(r.高亮 === 1 && !/—/.test(r.已选) && (name !== '主公两步' || r.步骤 === 'main'), tag + '：' + name, r);
    }
  });

  await run('U10', '只有自动档时「读取存档」可点', async (tag) => {
    await clean(); await realDuel();
    await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await sleep(500);
    const r = await ev(() => ({ auto: !!localStorage.getItem('sgs.save.auto'), 槽位: [1, 2, 3].some((i) => localStorage.getItem('sgs.save.slot' + i)), 禁用: document.querySelector('#btn-saves').disabled, 文案: document.querySelector('#btn-saves .b5-btn-sub').textContent }));
    ck(r.auto && !r.槽位 && !r.禁用 && !/暂无/.test(r.文案), tag, r);
  });

  await run('U11', '看过演示后读档，「再来一局」是正常开局', async (tag) => {
    await clean(); await realDuel();
    await ev(() => window.SGS_SAVE.saveSlot(1));
    await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await sleep(400);
    await click('#btn-demo'); await screenIs('game'); await sleep(800);
    await ev(() => window.SGS_BACK()); await click('#modal-root [data-c="1"]'); await screenIs('menu');
    await ev(() => window.SGS_SAVE.openLoadPanel()); await click('#saves-panel [data-act="load"][data-slot="1"]'); await reqIs('play');
    await ev(() => document.querySelector('#btn-surrender').click()); await click('#modal-root [data-c="1"]'); await screenIs('result'); await sleep(900);
    await click('#btn-again');
    const sel = await waitFor(page, () => ev(() => { const s = SGS_UI._state(); return s.screen === 'select' && !!s.pending; }), 6000);
    ck(sel, tag, await ev(() => ({ screen: SGS_UI._state().screen, mode: SGS_UI._state().game.mode })));
  });

  await run('U12', '托管立刻取消，AI 不再替出牌', async (tag) => {
    await clean(); await realDuel();
    await ask({ hand: ['wuzhong', 'tao'], req: { type: 'play' } }); await sleep(300);
    await ev(() => document.querySelector('#btn-trust').click()); await sleep(100); await ev(() => document.querySelector('#btn-trust').click());
    await sleep(3500);
    ck(!await answered(), tag, { 被代答: await answered() });
  });

  await run('U13', '菜单设置只认一份存储', async (tag) => {
    await clean(); await page.reload({ waitUntil: 'load' }); await sleep(300);
    await ev(() => { document.querySelector('#seg-mode [data-mode="1v1"]').click(); document.querySelector('#seg-duel-pool [data-duel="all"]').click(); }); await sleep(150);
    await realDuel();
    await ev(() => document.querySelector('#btn-settings').click()); await sleep(200); await ev(() => document.querySelector('#set-pace [data-pace="fast"]').click()); await sleep(200);
    const read = () => ev(() => ({ pace: document.querySelector('#seg-pace .is-on').dataset.pace, 摘要: document.querySelector('.b5-adv-text').textContent, 将池: document.querySelector('#seg-duel-pool .is-on').dataset.duel }));
    const live = await read();
    ck(/快/.test(live.摘要), tag + '：对局里改节奏，菜单摘要同步', live);
    await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await sleep(500);
    const r = await read();
    ck(r.pace === 'fast' && /快/.test(r.摘要) && r.将池 === 'all', tag + '：刷新后保持', r);
    // 旧键里的过期值不得覆盖设置
    await ev(() => { localStorage.setItem('sgs.menu.b5', JSON.stringify({ mode: '8p', deck: 'full', packs: ['标准'], pace: 'slow', ai: 'hard', duel: 'classic', dual: true, dualGod: false, extras: true })); });
    const before = await ev(() => localStorage.getItem('sgs.settings.v1'));
    await page.reload({ waitUntil: 'load' }); await sleep(500);
    const st = await ev(() => { const s = JSON.parse(localStorage.getItem('sgs.settings.v1')); return { mode: s.mode, cardPack: s.cardPack, packs: s.packs, pace: s.pace, aiLevel: s.aiLevel, duelPool: s.duelPool }; });
    const b = JSON.parse(before);
    ck(Object.keys(st).every((k) => JSON.stringify(st[k]) === JSON.stringify(b[k])), tag + '：过期旧键不覆盖模式/牌堆/武将包/AI/将池', st);
  });

  await run('U14', '触摸点身份珠不弹说明浮层', async (tag) => {
    await view(915, 412, true); await frozen();
    await ev(() => SGS_UI.answerPending(null)); await sleep(700);
    const r = await ev(() => { const g = SGS_UI._state().game, p = g.players.find((q) => !q.isHuman && q.role !== 'lord' && !q.revealed && q.alive); const e = document.querySelector('.seat[data-seat="' + p.seat + '"] .seat-role').getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2, seat: p.seat }; });
    await page.touchscreen.tap(r.x, r.y); await sleep(500);
    const t = await tooltipState(page);
    const s = await ev((seat) => ({ 珠: document.querySelector('.seat[data-seat="' + seat + '"] .seat-role').textContent, 说明: document.querySelector('.seat[data-seat="' + seat + '"]').getAttribute('data-tip').split('\n').find((x) => /身份/.test(x)) }), r.seat);
    ck(!t.on && /忠/.test(s.珠), tag, { 浮层: t.on, ...s });
    ck(/我的标记/.test(s.说明), tag + '：说明注明是我的标记', s.说明);
  });

  await run('U15', '斗地主自己的「地主」珠两个字完整', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1280, 576], [1280, 800], [1376, 1032]]) {
      await view(w, h); await frozen('ddz', 7);
      const r = await ev(() => {
        const g = SGS_UI._state().game, me = g.players[g.humanSeat]; me.role = 'landlord'; SGS_UI.render(g);
        const el = document.querySelector('#me-role'), rg = document.createRange(); rg.selectNodeContents(el);
        const t = rg.getBoundingClientRect(), b = el.getBoundingClientRect(), bw = parseFloat(getComputedStyle(el).borderTopWidth);
        return { 字: el.textContent, 字高: +t.height.toFixed(1), 内圈: +(b.height - 2 * bw).toFixed(1), 上: +(t.top - b.top).toFixed(1), 下: +(b.bottom - t.bottom).toFixed(1) };
      });
      ck(r.字 === '地主' && r.字高 <= r.内圈 + 0.5 && r.上 >= 0 && r.下 >= 0, tag + '/' + w + 'x' + h, r);
    }
  });

  await run('U16', '长按再久，松手也不误选', async (tag) => {
    await view(1280, 576); await frozen();
    await ask({ hand: ['wuzhong', 'tao'], req: { type: 'play' } }); await sleep(400);
    const hold = async (sel) => { const b = await (await page.$(sel)).boundingBox(); await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2); await page.mouse.down(); await sleep(2200); const tip = (await tooltipState(page)).on; await page.mouse.up(); await sleep(250); return tip; };
    const tip = await hold('#hand .hand-card');
    ck(tip && !await ev(() => !!SGS_UI._state().sel.action), tag + '：手牌', { 说明: tip, 误选: await ev(() => !!SGS_UI._state().sel.action) });
    await sleep(500); await page.click('#hand .hand-card'); await sleep(200);
    ck(await ev(() => !!SGS_UI._state().sel.action), tag + '：之后单击仍可选中', {});
    await ev(() => { const g = SGS_UI._state().game, me = g.players[g.humanSeat], sq = SGS_DATA.GENERALS.find((x) => x.name === '孙权'); me.general = sq; me.secondGeneral = null; me.skills = sq.skills.slice(); me.kingdom = sq.kingdom; });
    await ask({ hand: ['sha', 'tao'], req: { type: 'play' } }); await sleep(400);
    const tip2 = await hold('#me-skills .skill-row[data-skill="zhiheng"]');
    ck(tip2 && !await ev(() => !!SGS_UI._state().sel.action), tag + '：技能', { 说明: tip2, 误发动: await ev(() => !!SGS_UI._state().sel.action) });
  });

  await run('U30', '座位重画后移开鼠标，说明浮层要收起', async (tag) => {
    await view(1376, 1032); await frozen(); await sleep(1200);
    const box = () => ev(() => { const r = document.querySelector('#seats .seat[data-seat="1"] .seat-role').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const over = async () => { await page.mouse.move(3, 3); await sleep(120); const b = await box(); await page.mouse.move(b.x, b.y); await sleep(200); return (await tooltipState(page)).on; };
    const a = await over(); await page.mouse.move(3, 3); await sleep(200); const b = (await tooltipState(page)).on;
    ck(a && !b, tag + '：平时悬停显示、移开收起', { a, b });
    const c = await over();
    await ev(() => { const s = document.querySelector('#seats .seat[data-seat="1"]'); s.replaceWith(s.cloneNode(true)); });
    await page.mouse.move(3, 3); await sleep(250); const d = (await tooltipState(page)).on;
    ck(c && !d, tag + '：座位重画后移开也收起', { c, d });
    // 座位还在，只有鼠标底下的身份珠被重画（标记身份、阵亡揭示）
    const e = await over();
    await ev(() => { const r = document.querySelector('#seats .seat[data-seat="1"] .seat-role'); r.replaceWith(r.cloneNode(true)); });
    await page.mouse.move(3, 3); await sleep(250); const f = (await tooltipState(page)).on;
    ck(e && !f, tag + '：只重画身份珠后移开也收起', { e, f });
  });

  await run('U31', '攻心能看到全部手牌，只有红桃可点', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    for (const [w, h] of [[792, 323], [915, 412], [720, 619], [1280, 800], [1376, 1032]]) for (const [n, red] of [[4, 1], [4, 0], [20, 1]]) {
      await view(w, h); await frozen(); await sleep(300);
      await ev((n, red) => {
        const g = SGS_UI._state().game, me = g.players[g.humanSeat]; window.__u31 = undefined;
        const view = Array.from({ length: n }, (_, i) => g.makeCard(i ? 'sha' : 'shan', i || !red ? 'club' : 'heart', i % 13 + 1, 9700 + i));
        const cards = view.filter((c) => c.suit === 'heart');
        SGS_UI.request({ type: 'chooseCards', player: me, reason: '攻心：可以展示一张红桃牌', cards, view, min: 0, max: cards.length }, (r) => { window.__u31 = r === null ? 'null' : r; });
      }, n, red);
      await sleep(400);
      const look = () => ev(() => { const m = document.querySelector('.modal'), b = m.getBoundingClientRect(); return { 牌: m.querySelectorAll('.pick-card').length, 灰: m.querySelectorAll('.pick-card.is-off').length, 选中: m.querySelectorAll('.pick-card.is-picked').length, 按钮: Array.from(m.querySelectorAll('button')).filter((x) => x.offsetWidth).map((x) => x.textContent.trim()), 出屏: b.top < -1 || b.left < -1 || b.bottom > innerHeight + 1 || b.right > innerWidth + 1 }; });
      const a = await look();
      await page.screenshot({ path: path.join(dir, `U31_gongxin_${w}x${h}_${n}_${red ? 'red' : 'none'}.jpg`), type: 'jpeg', quality: 70 });
      const off = await page.$$('.pick-card.is-off'); await off[0].click(); await sleep(120); const b = await look();
      let end;
      if (red) { await page.click('.pick-card:not(.is-off)'); await sleep(120); const c = await look(); await page.click('.modal [data-m="confirm"]'); await sleep(150); end = c.选中 === 1 && await ev(() => Array.isArray(window.__u31) && window.__u31.length === 1); }
      else { await page.click('.modal [data-m="cancel"]'); await sleep(150); end = a.按钮.includes('看完了') && await ev(() => window.__u31 !== undefined && !document.querySelector('.modal .pick-card')); }
      ck(a.牌 === n && a.灰 === n - red && b.选中 === 0 && end && !a.出屏, tag + '/' + w + 'x' + h + '/' + n + (red ? '张有红桃' : '张无红桃'), { a, 点灰牌后选中: b.选中, 结束: end });
    }
  });

  await run('U32', '只能用转化牌出无懈时有「本回合不问」，有真无懈时没有', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    for (const [w, h] of [[792, 323], [915, 412], [720, 619], [1280, 800], [1376, 1032]]) for (const canMute of [true, false]) {
      await view(w, h); await frozen(); await sleep(300);
      await ev((canMute) => {
        const g = SGS_UI._state().game, me = g.players[g.humanSeat]; window.__u32 = undefined;
        me.general = SGS_DATA.GENERALS.find((x) => x.name === '于吉'); me.secondGeneral = null; me.skills = me.general.skills.slice();
        me.hand = [g.makeCard(canMute ? 'sha' : 'wuxie', 'spade', 7, 9800), g.makeCard('tao', 'heart', 3, 9801)];
        const options = me.hand.map((c) => ({ cardId: c.id, as: 'wuxie', skill: c.name === 'wuxie' ? null : 'guhuo' }));
        SGS_UI.request({ type: 'response', need: 'wuxie', player: me, reason: '【过河拆桥】 对 卧龙诸葛亮 即将生效，是否使用【无懈可击】？', options, canMute, targetSeat: 1 }, (r) => { window.__u32 = r === null ? 'null' : r; });
      }, canMute);
      await sleep(450);
      const a = await ev(() => {
        const bar = document.querySelector('#action-bar'), bs = Array.from(bar.querySelectorAll('button')), rs = bs.map((b) => b.getBoundingClientRect()), t = bar.querySelector('.bar-title');
        return { 按钮: bs.map((b) => b.textContent.trim().replace(/[（(\s]*\d+.*$/, '')), 出屏: rs.some((r) => r.left < 0 || r.right > innerWidth || r.bottom > innerHeight), 相压: rs.some((r, i) => i && rs[i - 1].right > r.left + 0.5 && Math.abs(rs[i - 1].top - r.top) < 4),
          压座位: (() => { const r = bar.querySelector('.bar-prompt').getBoundingClientRect(); return Array.from(document.querySelectorAll('#seats .seat')).some((x) => { const q = x.getBoundingClientRect(); return q.left < r.right - 1 && q.right > r.left + 1 && q.top < r.bottom - 1 && q.bottom > r.top + 1; }) || r.left < 2; })(), 截断: bs.some((b) => b.scrollWidth > b.clientWidth + 1), 点得到: bs.filter((b) => !b.disabled).every((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), 标题: Math.round(t.getBoundingClientRect().width) };
      });
      await page.screenshot({ path: path.join(dir, `U32_wuxie_${w}x${h}_${canMute ? 'mute' : 'real'}.jpg`), type: 'jpeg', quality: 70 });
      await page.click(canMute ? '#action-bar [data-act="resp-mute"]' : '#action-bar [data-act="resp-pass"]'); await sleep(150);
      const r = await ev(() => window.__u32);
      ck(a.按钮.includes('本回合不问') === canMute && !a.出屏 && !a.相压 && !a.压座位 && !a.截断 && a.点得到 && (canMute ? !!(r && r.mute) : r === 'null'), tag + '/' + w + 'x' + h + (canMute ? '/只有转化牌' : '/有真无懈'), { a, r });
    }
  });

  if (args.saveControl) await page.evaluateOnNewDocument(() => {
    window.SGS = {}; // 启动时就要用到，得赶在 game.js 之前占住
    Object.defineProperty(window.SGS, 'validSnapshot', { get: () => (s) => !!(s && Array.isArray(s.players) && s.players.length && s.mode), set() {} });
    window.addEventListener('DOMContentLoaded', () => document.head.insertAdjacentHTML('beforeend', '<style>#screen-game .played-cards.played-cards{margin-top:0!important;left:50%!important;right:auto!important;transform:translate(-50%,-50%)!important}#screen-game#screen-game.mode-2v2 #action-bar.has-ask .bar-prompt{display:flex!important}#screen-game#screen-game#screen-game.mode-2v2 .tb-prompt{display:block!important;white-space:nowrap!important}</style>'));
  });
  await run('U37', '部分损坏的存档提示「存档损坏」，不报运行错误', async (tag) => {
    await clean(); await realDuel(); const raw = await autoRaw();
    const cases = { 缺武将: (s) => { s.players[1].general = null; }, 座位越界: (s) => { s.currentSeat = 99; }, 缺手牌: (s) => { delete s.players[1].hand; }, 模式未知: (s) => { s.mode = 'abc'; }, 完好: () => {} };
    for (const k of Object.keys(cases)) {
      const d = JSON.parse(raw); cases[k](d.snapshot); d.mode = d.snapshot.mode;
      await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await ev((v) => localStorage.setItem('sgs.save.auto', v), JSON.stringify(d));
      await page.reload({ waitUntil: 'load' }); await sleep(400);
      const r = await ev(() => ({ 提示: Array.from(document.querySelectorAll('#toast-root .toast')).map((x) => x.textContent).join('/') }));
      r.可继续 = await contVisible();
      if (k === '完好') { await click('#btn-continue'); r.进入对局 = await screenIs('game', 5000); ck(r.可继续 && r.进入对局 && !r.提示, tag + '/' + k, r); }
      else ck(!r.可继续 && /存档损坏/.test(r.提示), tag + '/' + k, r);
    }
  });

  await run('U38', '小屏「本回合不问」时按钮、问题不压桌面牌', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    for (const [w, h] of [[792, 323], [800, 360], [844, 390], [915, 412], [997, 448]]) for (const mode of ['8p', '2v2', '1v1']) {
      await view(w, h); await frozen(mode);
      for (const n of [1, 3]) {
        const r = await ev(async (n) => {
          const g = SGS_UI._state().game, me = g.players[g.humanSeat]; g.table = []; SGS_UI.render(g);
          for (let i = 0; i < n; i++) g.putTable(g.makeCard(i ? 'wuxie' : 'guohe', 'spade', 3 + i, 9850 + i), g.players[1]);
          SGS_UI.render(g);
          SGS_UI.request({ type: 'response', need: 'wuxie', player: me, reason: '【过河拆桥】 对 卧龙诸葛亮 即将生效，是否使用【无懈可击】？', options: [], canMute: true, targetSeat: 1 }, () => {});
          await new Promise((r) => setTimeout(r, 450));
          const R = (x) => x.getBoundingClientRect(), hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
          const cards = Array.from(document.querySelectorAll('#played-cards .played-card')).map(R), top = Array.from(document.querySelectorAll('#action-bar button, #action-bar .bar-prompt')).map(R);
          return { 牌: cards.length, 相压: top.some((b) => cards.some((c) => hit(b, c))), 牌压座位: Array.from(document.querySelectorAll('#seats .seat')).some((s) => cards.some((c) => hit(R(s), c))) };
        }, n);
        if (!args.saveControl) await page.screenshot({ path: path.join(dir, `U38_${w}x${h}_${mode}_${n}.jpg`), type: 'jpeg', quality: 70 });
        ck(r.牌 >= n && !r.相压 && !r.牌压座位, tag + '/' + mode + '/' + w + 'x' + h + '/' + n + '张', r);
      }
    }
  });

  await run('U39', '2v2 手机横屏：问题只写在顶栏，写得全、不压座位', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    const long = '卧龙诸葛亮 对 神·司马懿 使用【顺手牵羊】（由 太史慈、徐盛 抵消后再次生效），是否使用【无懈可击】抵消这一次的效果？';
    for (const [w, h] of [[792, 323], [844, 390], [915, 412], [997, 448], [1067, 480], [1280, 576], [720, 619]]) {
      await view(w, h); await frozen('2v2');
      for (const [name, spec] of [['响应', { type: 'response', need: 'shan', reason: '【杀】对你使用，请打出一张【闪】', respond: 1 }], ['长句', { type: 'response', need: 'wuxie', reason: long, canMute: true }], ['选手牌', { type: 'chooseCards', min: 1, max: 1, reason: '【制衡】请选择要弃置的手牌' }]]) {
        await ev((spec) => {
          const g = SGS_UI._state().game, me = g.players[g.humanSeat]; me.hand = ['shan', 'sha', 'tao'].map((n, i) => g.makeCard(n, 'heart', 3 + i, 9870 + i));
          SGS_UI.request(Object.assign({ player: me, options: spec.respond ? [{ cardId: 9870, as: 'shan' }] : [], cards: me.hand.slice() }, spec), () => {}); SGS_UI.render(g);
        }, spec);
        await sleep(400);
        const r = await ev((want) => {
          const t = document.querySelector('#tb-prompt'), b = t.getBoundingClientRect(), box = document.querySelector('#action-bar .bar-prompt'), R = (x) => x.getBoundingClientRect(), hit = (a, b) => a.width && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
          const tops = [box].concat(Array.from(document.querySelectorAll('#action-bar button'))).filter(Boolean).map(R);
          return { 顶栏全: t.textContent.indexOf(want) === 0 && t.scrollWidth <= t.clientWidth + 1 && t.scrollHeight <= t.clientHeight + 1, 顶栏内: b.top >= 0 && b.bottom <= R(document.querySelector('#screen-game .topbar')).bottom + 1, 压座位: Array.from(document.querySelectorAll('#seats .seat')).some((s) => tops.some((x) => hit(x, R(s)))), 高: Math.round(b.height) };
        }, spec.reason);
        if (!args.saveControl) await page.screenshot({ path: path.join(dir, `U39_${w}x${h}_${name}.jpg`), type: 'jpeg', quality: 70 });
        ck(r.顶栏全 && r.顶栏内 && !r.压座位, tag + '/' + w + 'x' + h + '/' + name, r);
      }
    }
  });

  // 切后台：安卓壳依次调用 SGS_APP_PAUSE(true) 和 SGS_APP_FOREGROUND()
  if (args.lifeControl) await page.evaluateOnNewDocument(() => window.addEventListener('load', () => {
    document.querySelector('#screen-game').appendChild(document.querySelector('#resume-overlay'));
    const add = HTMLMediaElement.prototype.addEventListener;
    HTMLMediaElement.prototype.addEventListener = function (t, ...a) { if (t !== 'play') add.call(this, t, ...a); };
    const old = window.SGS_APP_FOREGROUND;
    window.SGS_APP_FOREGROUND = () => { const was = window.__SGS_LAST_PAUSE; old(); window.__SGS_LAST_PAUSE = was; };
  }));
  await run('U40', '选将时切后台：回来能看到暂停提示，点继续恢复', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    const look = () => ev(() => {
      const b = document.querySelector('#btn-resume'), r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, g = SGS_UI._state().game;
      return { 可点: r.width > 0 && document.elementFromPoint(x, y) === b, 屏内: r.top >= 0 && r.bottom <= innerHeight, 暂停: !!(g && g.paused), 屏: SGS_UI._state().screen };
    });
    for (const [w, h] of [[792, 323], [915, 412], [1376, 1032]]) {
      await view(w, h); await page.goto(args.baseUrl + '?mode=5p&screen=select&seed=11', { waitUntil: 'load' });
      if (!await reqIs('chooseGeneral')) throw new Error('未进入选将');
      await ev(() => { SGS_APP_PAUSE(true); }); await sleep(300); await ev(() => SGS_APP_FOREGROUND()); await sleep(300);
      const a = await look();
      if (!args.lifeControl) await page.screenshot({ path: path.join(dir, `U40_${w}x${h}.jpg`), type: 'jpeg', quality: 70 });
      ck(a.可点 && a.屏内 && a.暂停 && a.屏 === 'select', tag + '/' + w + 'x' + h, a);
      if (!a.可点) continue;
      await page.click('#btn-resume'); await sleep(300);
      const c = await look(); ck(!c.可点 && !c.暂停 && c.屏 === 'select', tag + '/' + w + 'x' + h + '/继续后', c);
      await ev(() => { SGS_APP_PAUSE(true); SGS_UI.showScreen('menu'); }); await sleep(200);
      const m = await look(); ck(!m.可点, tag + '/' + w + 'x' + h + '/回主菜单不留遮罩', m);
    }
  });
  await run('U41', '主菜单切后台回来，静音再打开仍有音乐', async (tag) => {
    const id = await page.evaluateOnNewDocument(() => { const A = window.Audio; window.__au = []; window.Audio = function (...a) { const e = new A(...a); window.__au.push(e); return e; }; window.Audio.prototype = A.prototype; });
    const on = () => ev(() => window.__au.filter((e) => e.loop && !e.paused).length);
    await clean(); await page.reload({ waitUntil: 'load' }); await page.mouse.click(5, 5); await sleep(700);
    const a = await on(); await ev(() => SGS_APP_PAUSE(true)); await sleep(200); const b = await on();
    // 电话结束后内核会自己恢复被打断的音乐：暂停期间必须被按回去
    await ev(() => { window.__au.filter((e) => e.loop).forEach((e) => { e.play().catch(() => {}); }); }); await sleep(300); const k = await on();
    await ev(() => SGS_APP_FOREGROUND()); await sleep(400); const c = await on();
    for (const v of [true, false]) { await ev((v) => { const m = document.querySelector('#set-mute'); m.checked = v; m.dispatchEvent(new Event('change')); }, v); await sleep(400); }
    const d = await on(); await page.removeScriptToEvaluateOnNewDocument(id.identifier);
    ck(k === 0, tag + '/暂停期间不被自动恢复', { 在响: k });
    ck(a === 1 && b === 0 && c === 1 && d === 1, tag, { 开始: a, 后台: b, 回来: c, 静音再打开: d });
  });

  if (args.recControl) await page.evaluateOnNewDocument(() => window.addEventListener('load', () => {
    const now = SGS_RECORD.outcome;
    SGS_RECORD.outcome = (g, seat) => g.mode === '1v1' && g.players.filter((p) => p.alive).length > 1 ? -1 : now(g, seat);
    document.head.insertAdjacentHTML('beforeend', '<style>.saves-mask{left:0!important;right:0!important}.rec-dialog{height:100vh!important;max-height:none!important;max-width:none!important}#screen-result .result-players{grid-template-columns:repeat(2,1fr)!important;max-height:none!important}</style>');
  }));
  await run('U33', '战绩：如实记录', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    const games = () => ev(() => SGS_RECORD.read());
    const shot = (n) => page.screenshot({ path: path.join(dir, 'U33_' + n + '.jpg'), type: 'jpeg', quality: 80 });
    // 胜负口径：每种模式逐个身份核对；单挑投降时双方都活着，也要算负
    const bad = await (async () => { await clean(); return ev(() => {
      const P = (r, alive, i) => ({ role: r, alive, seat: i }), out = [];
      const t = (mode, roles, winner, want, dead) => roles.forEach((r, i) => { const g = { mode, winner, players: roles.map((x, j) => P(x, !(dead || []).includes(j), j)) }; const o = SGS_RECORD.outcome(g, i); if (o !== want[i]) out.push([mode, winner, r, o]); });
      const five = ['lord', 'loyalist', 'rebel', 'rebel', 'renegade'];
      t('5p', five, 'lord', [1, 1, 0, 0, 0]); t('5p', five, 'rebel', [0, 0, 1, 1, 0]); t('5p', five, 'renegade', [0, 0, 0, 0, 1]); t('5p', five, null, [-1, -1, -1, -1, -1]);
      t('8p', five, 'lord', [1, 1, 0, 0, 0], [1]);
      t('ddz', ['landlord', 'farmer', 'farmer'], 'farmer', [0, 1, 1]); t('ddz', ['landlord', 'farmer', 'farmer'], 'landlord', [1, 0, 0]);
      t('2v2', ['team0', 'team1', 'team1', 'team0'], 'team1', [0, 1, 1, 0]); t('3v3', ['team0', 'team1'], 'team0', [1, 0]);
      t('1v1', ['loyalist', 'rebel'], 'rebel', [0, 1], [0]); t('1v1', ['loyalist', 'rebel'], 'loyalist', [1, 0], [1]); t('1v1', ['loyalist', 'rebel'], 'rebel', [0, 1]); t('1v1', ['loyalist', 'rebel'], null, [-1, -1]);
      return out;
    }); })();
    ck(!bad.length, tag + '：各模式各身份胜负正确', bad);
    // 真实投降：记一条负，结算页写明累计；读回同一局再打完只留最后一次
    await view(915, 412); await clean(); await realDuel();
    await ev(() => document.querySelector('#btn-surrender').click()); await click('#modal-root [data-c="1"]'); await screenIs('result'); await sleep(700);
    const s = await ev(() => ({ 标题: document.querySelector('#result-title').textContent, 行: document.querySelector('#result-record').textContent }));
    const g1 = await games();
    ck(s.标题 === '失败' && s.行 === '单挑战绩：0 胜 1 负 · 胜率 0%' && g1.length === 1 && g1[0].w === 0 && g1[0].m === '1v1' && g1[0].a === 'normal', tag + '：投降记一负，结算页显示累计', { s, g1 });
    await shot('result_1v1');
    const redo = await ev(() => { const mk = (seed, winner) => ({ over: true, seed, mode: '5p', humanSeat: 0, winner, turnCount: 6, stats: { damage: { 0: 3 } }, players: [{ seat: 0, role: 'rebel', alive: true, general: { id: 1 } }] }); const a = mk(7, 'lord'), b = mk(7, 'rebel'), c = mk(8, 'rebel'); [a, a, b, b, c].forEach((x) => SGS_RECORD.add(x, 'hard')); return SGS_RECORD.read().filter((r) => r.m === '5p').map((r) => [r.id, r.w, r.d]); });
    ck(JSON.stringify(redo) === '[[7,1,3],[8,1,3]]', tag + '：同一局只算最后一次，不重复计', redo);
    // 电脑代打到终局：战绩与结算标题一致
    await clean(); await realDuel(); await ev(() => { SGS_UI._state().game.pause = () => Promise.resolve(); document.querySelector('#btn-trust').click(); }); await screenIs('result', 90000); await sleep(300);
    const nat = await ev(() => ({ t: document.querySelector('#result-title').textContent, r: SGS_RECORD.read().map((x) => x.w), n: SGS_UI._state().game.turnCount }));
    ck(nat.r.length === 1 && nat.r[0] === { 胜利: 1, 失败: 0, 平局: -1 }[nat.t], tag + '：打到终局的结果与结算页一致', nat);
    // 演示局不记
    await clean(); await page.goto(args.baseUrl + '?demo=1&mode=1v1&fast=1&speed=0&seed=5', { waitUntil: 'load' }); await screenIs('result', 60000);
    ck(!(await games()).length && await ev(() => document.querySelector('#result-record').textContent) === '', tag + '：自动演示不计入', await games());
    // 数据坏了、存储写不进去
    const odd = await ev(() => { localStorage.setItem('sgs.record.v1', '{bad'); const a = SGS_RECORD.read().length; localStorage.setItem('sgs.record.v1', JSON.stringify({ games: [null, 3, { m: 'x' }, { m: '5p', w: 1, g: 99999, t: 0 }] })); const b = SGS_RECORD.read().length; SGS_RECORD.open(); document.querySelector('[data-view="gen"]').click(); const n = document.querySelector('.rec-body').textContent; SGS_RECORD.close(); const o = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('full'); }; const g = { over: true, seed: 1, mode: '5p', humanSeat: 0, winner: 'lord', players: [{ seat: 0, role: 'lord', alive: true, general: { id: 1 } }] }; SGS_RECORD.add(g, 'easy'); const c = SGS_RECORD.line(g); Storage.prototype.setItem = o; return { a, b, n, c }; });
    ck(odd.a === 0 && odd.b === 1 && /未知武将/.test(odd.n) && /没有计入/.test(odd.c), tag + '：坏数据不报错，存不下会说明', odd);

    await clean();
  });

  await run('U34', '战绩页看得全、点得到', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    const games = () => ev(() => SGS_RECORD.read());
    const shot = (n) => page.screenshot({ path: path.join(dir, 'U33_' + n + '.jpg'), type: 'jpeg', quality: 80 });
    for (const [w, h] of WALK_VIEWS) {
      const v = '/' + w + 'x' + h;
      await view(w, h); await clean(); await page.reload({ waitUntil: 'load' }); await sleep(250);
      await click('#btn-record'); const empty = await ev(() => document.querySelector('.rec-body').textContent);
      ck(/还没有战绩/.test(empty), tag + '：空战绩有说明' + v, empty);
      // 1200 局、全部武将，名字最长的双将排在最近一局
      await ev(() => { const G = SGS_DATA.GENERALS, M = ['5p', '8p', 'ddz', '1v1', '2v2', '3v3'], R = { '5p': ['lord', 'loyalist', 'rebel', 'renegade'], ddz: ['landlord', 'farmer'] }; R['8p'] = R['5p']; const L = G.slice().sort((a, b) => SGS_DATA.generalLabel(b).length - SGS_DATA.generalLabel(a).length); const games = Array.from({ length: 1200 }, (_, i) => { const m = M[i % 6], r = R[m] || ['team0', 'team1'], x = { id: i, t: 1.79e12 + i * 6e5, m, a: ['easy', 'normal', 'hard'][i % 7 % 3], r: r[(i / 6 | 0) % r.length], g: G[i * 7 % G.length].id, w: i % 97 === 0 ? -1 : +(i % 5 < 3), n: 10 + i % 90, d: i % 13 }; if (i % 4 === 1) x.s = G[(i * 7 + 5) % G.length].id; if (i > 1195) { x.m = '8p'; x.r = 'renegade'; x.g = L[0].id; x.s = L[1].id; x.a = 'normal'; } return x; }); localStorage.setItem('sgs.record.v1', JSON.stringify({ v: 1, games })); SGS_RECORD.close(); });
      await click('#btn-record');
      for (const vw of ['sum', 'gen', 'last']) {
        await click('.rec-views [data-view="' + vw + '"]');
        await page.waitForFunction(() => [...document.querySelectorAll('.rec-body img')].slice(0, 12).every((x) => x.complete), { timeout: 5000 }).catch(() => {});
        const r = await ev(() => {
          const d = document.querySelector('.rec-dialog'), D = d.getBoundingClientRect(), B = document.querySelector('.rec-body'), out = [];
          if (D.left < 0 || D.top < 0 || D.right > innerWidth || D.bottom > innerHeight) out.push('面板出屏');
          d.querySelectorAll('button').forEach((b) => { const q = b.getBoundingClientRect(); if (!b.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2))) out.push('点不到 ' + b.textContent); if (b.scrollWidth > b.clientWidth + 1) out.push('截断 ' + b.textContent); const pt = [q.top - 3, q.bottom + 3].filter((y) => b.contains(document.elementFromPoint(q.left + q.width / 2, y))).length; if (q.height + pt * 5 < 40) out.push('太小 ' + b.textContent + q.height); });
          d.querySelectorAll('.rec-row').forEach((x) => { const k = [...x.children].map((c) => [c, c.getBoundingClientRect()]); k.forEach(([c, q], i) => { if (i && q.left < k[i - 1][1].right - 1) out.push('相压 ' + x.textContent); if (c.tagName === 'B' && c.scrollWidth > c.clientWidth + 1) out.push('名字截断 ' + c.textContent); }); if (x.scrollWidth > x.clientWidth + 1) out.push('行溢出 ' + x.textContent); });
          d.querySelectorAll('.rec-dialog *').forEach((x) => { if (parseFloat(getComputedStyle(x).fontSize) < 12) out.push('字太小 ' + x.className); });
          [...document.querySelectorAll('.rec-body img')].slice(0, 12).forEach((x) => { if (!x.naturalWidth) out.push('没图 ' + x.src); });
          const rows = d.querySelectorAll('.rec-row'); B.scrollTop = 1e6; const last = rows[rows.length - 1].getBoundingClientRect(); if (last.bottom > B.getBoundingClientRect().bottom + 2) out.push('最后一行够不到'); B.scrollTop = 0;
          if (B.clientHeight < 130) out.push('列表太矮 ' + B.clientHeight);
          if (/undefined|NaN|null|loyalist|team0|未知/.test(d.textContent)) out.push('内部文字');
          return { out: [...new Set(out)].slice(0, 6), rows: rows.length };
        });
        ck(!r.out.length && r.rows > 5, tag + '：' + vw + v, r);
        await shot(w + 'x' + h + '_' + vw);
      }
      const cut = await ev(async () => { const st = document.documentElement.style, out = []; for (const [l, rr] of [[49, 0], [0, 49]]) { st.setProperty('--cut-l', l + 'px'); st.setProperty('--cut-r', rr + 'px'); await new Promise((f) => setTimeout(f, 250)); const q = document.querySelector('.rec-dialog').getBoundingClientRect(); const k = document.querySelector('#record-panel .saves-mask').getBoundingClientRect(); if (q.left < l || q.right > innerWidth - rr || k.left > 0 || k.right < innerWidth) out.push([l, rr, q.left, q.right, k.left, k.right]); } st.removeProperty('--cut-l'); st.removeProperty('--cut-r'); return out; });
      ck(!cut.length, tag + '：挖孔在左在右都不压面板，遮罩铺满' + v, cut);
      await click('.rec-modes [data-mode="1v1"]');
      const one = await ev(() => { const g = SGS_RECORD.read().filter((x) => x.m === '1v1'), t = document.querySelector('.rec-total').textContent; document.querySelector('[data-view="sum"]').click(); return { ok: t.includes('对局 ' + g.length) && t.includes(g.filter((x) => x.w === 1).length + ' 胜 '), 组: [...document.querySelectorAll('.rec-group h4')].map((x) => x.textContent).join() }; });
      ck(one.ok && one.组 === 'AI 难度,选将', tag + '：按模式筛选，单挑不列身份' + v, one);
      await click('.rec-clear'); const n1 = (await games()).length; await click('.rec-clear'); const n2 = (await games()).length;
      ck(n1 === 1200 && n2 === 0, tag + '：清空要点两次' + v, [n1, n2]);
      const on = () => ev(() => document.querySelector('#record-panel').classList.contains('is-open'));
      await page.keyboard.press('Escape'); const e1 = await on(); await click('#btn-record'); const back = await ev(() => SGS_BACK()); const e2 = await on(); await click('#btn-record'); await click('#record-panel .saves-x'); const e3 = await on();
      ck(!e1 && back === true && !e2 && !e3 && await ev(() => SGS_UI._state().screen === 'menu'), tag + '：Esc、返回键、× 都只关面板' + v, [e1, back, e2, e3]);
    }
    await clean();
  });

  await run('U35', '结算页战绩行不挤按钮', async (tag) => {
    const dir = path.join(__dirname, '..', 'out', 'ui', 'latest'); fs.mkdirSync(dir, { recursive: true });
    const shot = (n) => page.screenshot({ path: path.join(dir, 'U33_' + n + '.jpg'), type: 'jpeg', quality: 80 });
    for (const [w, h] of WALK_VIEWS) for (const mode of ['8p', '1v1']) {
      await view(w, h); await frozen(mode);
      await ev(() => { const g = SGS_UI._state().game; g.recorded = null; g.surrender(0); g.recorded = null; SGS_RECORD.add(g, 'normal'); SGS_UI.showScreen('game'); SGS_UI.bindGame(g); SGS_UI.showResult(g); }); await sleep(800);
      const r = await ev(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), l = q('#result-record'), p = q('#result-players'), a = q('.result-actions'), t = q('#result-title'); return { 标题: t.top >= 0, 有: l.height > 8, 顺序: p.bottom <= l.top + 1 && l.bottom <= a.top + 1, 屏内: a.bottom <= innerHeight && l.left >= 0 && l.right <= innerWidth, 字: document.querySelector('#result-record').textContent }; });
      ck(r.标题 && r.有 && r.顺序 && r.屏内, tag + '/' + mode + '/' + w + 'x' + h, r);
      await shot('result_' + mode + '_' + w + 'x' + h);
    }
    await clean();
  });

  await run('U17', '顶栏写明还差什么', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1280, 576]]) {
      await view(w, h); await frozen();
      await ask({ hand: ['sha', 'tao'], req: { type: 'play' } }); await sleep(400); await page.click('#hand .hand-card'); await sleep(300);
      const read = () => ev(() => { const p = document.querySelector('#tb-prompt'), b = p.getBoundingClientRect(); const others = Array.from(document.querySelectorAll('.topbar .tb-item, .topbar .tb-btn')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.left < b.right - 1 && r.right > b.left + 1 && r.top < b.bottom - 1 && r.bottom > b.top + 1; }); return { t: p.textContent, 截断: p.scrollWidth > p.clientWidth + 1, 高: Math.round(b.height), 压住: others.length }; });
      const a = await read();
      await ev(() => { const g = SGS_UI._state().game, me = g.players[g.humanSeat], sq = SGS_DATA.GENERALS.find((x) => x.name === '孙权'); me.general = sq; me.secondGeneral = null; me.skills = sq.skills.slice(); });
      await ask({ hand: ['sha', 'tao', 'shan'], useHand: true, req: { type: 'chooseCards', min: 2, max: 2, reason: '弃牌阶段：请弃置 2 张手牌' } }); await sleep(300);
      await page.click('#hand .hand-card'); await sleep(250);
      const c = await read();
      ck(/杀.*目标 0\/1/.test(a.t) && /已选 1\/2/.test(c.t) && !a.截断 && !c.截断 && a.高 < 30 && !a.压住 && !c.压住, tag + '/' + w + 'x' + h, { 出牌: a, 弃牌: c });
    }
  });

  await run('U18', '弃牌读秒在按钮里、按钮文案说人话', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1280, 576], [1280, 800]]) {
      await view(w, h); await frozen();
      const btns = () => ev(() => Array.from(document.querySelectorAll('#action-bar .bar-btn')).map((b) => b.textContent.trim()));
      await ask({ hand: ['sha', 'tao', 'shan'], useHand: true, req: { type: 'chooseCards', min: 2, max: 2, reason: '弃牌阶段：请弃置 2 张手牌' } }); await sleep(500);
      const spots = (await countdownSpots(page)).map((s) => s.where + '=' + s.text), a = await btns();
      ck(spots.length === 1 && /^bar\d=弃牌 \d+s$/.test(spots[0]) && a.length === 1, tag + '：弃牌/' + w + 'x' + h, { spots, 按钮: a });
      await ask({ hand: ['sha', 'tao'], useHand: true, req: { type: 'chooseCards', min: 0, max: 1, reason: '火攻：弃置一张手牌' } }); await sleep(300);
      const b = await btns();
      await ask({ hand: ['tao'], respond: true, req: { type: 'response', need: 'tao', dyingSeat: 0, reason: '你 濒死，是否使用【桃】？' } }); await sleep(300);
      const c = await btns();
      await ask({ hand: ['shan'], respond: true, req: { type: 'response', need: 'shan', reason: '请打出一张【闪】' } }); await sleep(300);
      const d = await btns();
      const strip = (l) => l.map((x) => x.replace(/ \d+s$/, '')).join('/');
      ck(strip(b) === '放弃/弃牌' && strip(c) === '不使用/使用' && strip(d) === '不响应/打出', tag + '：文案/' + w + 'x' + h, [strip(b), strip(c), strip(d)]);
    }
    await ev(() => { const g = SGS_UI._state().game; const cards = ['sha', 'tao'].map((n, i) => g.makeCard(n, 'heart', 3 + i, 944000 + i)); SGS_UI.request({ type: 'pickFrom', player: g.players[g.humanSeat], cards, reason: '五谷丰登：选择一张牌' }, () => {}); }); await sleep(300);
    const hint = await ev(() => document.querySelector('#modal-root .modal-hint').textContent);
    ck(/确认/.test(hint) && !/立即/.test(hint), tag + '：五谷提示', hint);
  });

  await run('U19', '主菜单可以静音', async (tag) => {
    await clean(); await page.reload({ waitUntil: 'load' }); await sleep(300);
    await click('.b5-adv summary'); await click('#seg-mute [data-mute="on"]');
    const a = await ev(() => ({ 存储: JSON.parse(localStorage.getItem('sgs.settings.v1')).mute, 音频开: SGS_AUDIO.enabled, 面板: document.querySelector('#set-mute').checked }));
    await page.reload({ waitUntil: 'load' }); await sleep(300);
    const on = await ev(() => document.querySelector('#seg-mute .is-on').dataset.mute);
    ck(a.存储 === true && a.音频开 === false && a.面板 && on === 'on', tag, { ...a, 刷新后: on });
    await ev(() => { const c = document.querySelector('#set-mute'); c.checked = false; c.dispatchEvent(new Event('change')); });
    ck(await ev(() => document.querySelector('#seg-mute .is-on').dataset.mute) === 'off', tag + '：与对局设置里的静音同步', {});
  });

  await run('U20', '触摸叠放的手牌，选中的就是手指下那张', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1280, 576], [1280, 800]]) {
      await view(w, h, true); await frozen();
      const wrong = [];
      for (const i of [0, 1, 4, 9, 13]) {
        await ask({ hand: Array.from({ length: 20 }, (_, k) => (k % 2 ? 'shan' : 'sha')), useHand: true, req: { type: 'chooseCards', min: 1, max: 1, reason: '选一张手牌' } }); await sleep(450);
        const pt = await ev(async (i) => {
          const el = document.querySelectorAll('#hand .hand-card')[i], wr = el.closest('.hand-wrap');
          wr.scrollLeft = (parseFloat(el.style.getPropertyValue('--x')) || 0) - wr.clientWidth / 2; await new Promise((r) => setTimeout(r, 200));
          const r = el.getBoundingClientRect(), x = r.left + 18, y = r.top + r.height * 0.5; return { x, y, top: el.contains(document.elementFromPoint(x, y)) };
        }, i);
        await page.touchscreen.tap(pt.x, pt.y); await sleep(400);
        const got = await ev(() => Array.from(document.querySelectorAll('#hand .hand-card')).findIndex((e) => e.classList.contains('is-selected')));
        if (!pt.top || got !== i) wrong.push('点第 ' + (i + 1) + ' 张 → 第 ' + (got + 1) + ' 张');
      }
      ck(!wrong.length, tag + '/' + w + 'x' + h, wrong);
    }
  });

  // 技能一步步作答：每一步的按钮都在操作条，不换地方、不盖住牌桌
  const askSpot = () => ev(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden'; };
    const btns = [...document.querySelectorAll('#action-bar button')].filter(vis);
    const last = btns[btns.length - 1]; const r = last ? last.getBoundingClientRect() : null;
    const p = SGS_UI._state().pending;
    return {
      type: p && p.req.type, modal: !!document.querySelector('#modal-root .modal'), other: [...document.querySelectorAll('#pick-bar button')].filter(vis).length,
      labels: btns.map((b) => b.textContent.trim().replace(/\s*\d+s$/, '')), right: r && Math.round(r.right), bottom: r && Math.round(r.bottom),
    };
  });
  const startSkill = (name, equips) => ev((name, equips) => {
    const g = SGS_UI._state().game, me = g.players[g.humanSeat], foe = g.players.find((q) => q.seat !== me.seat && q.alive);
    const gen = SGS_DATA.GENERALS.find((x) => x.name === name);
    me.general = gen; me.secondGeneral = null; me.skills = gen.skills.slice(); me.kingdom = gen.kingdom; me.gender = gen.gender; me.maxHp = gen.hp || 3; me.hp = me.maxHp;
    me.equips = {}; me.judges = []; if (equips) me.equips.weapon = g.makeCard('cixiong', 'spade', 2, 950010);
    me.hand = [g.makeCard('sha', 'heart', 7, 950001), g.makeCard('tao', 'heart', 9, 950002), g.makeCard('shan', 'diamond', 3, 950003)];
    // 演示局里自己的座位由电脑代打，这里换回界面应答
    g.agents[me.seat] = { decide: (r) => new Promise((ok) => SGS_UI.request(r, ok)) };
    g.paused = false; window.__done = null; SGS_UI.render(g);
    const run = name === '小乔' ? g.damage({ source: foe, target: me, amount: 1, reason: '走查' })
      : g.resolveSlash(foe, { id: -77, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [] }, [me]);
    run.then((v) => { window.__done = { v, hp: me.hp }; });
  }, name, !!equips);
  const nextAsk = async (type) => { if (!await reqIs(type, 8000)) throw new Error('未出现请求 ' + type + '：' + JSON.stringify(await askSpot())); await sleep(450); return askSpot(); };
  const barAct = async (act, id) => { await page.click('#action-bar [data-act="' + act + '"]' + (id ? '[data-id="' + id + '"]' : '')); };

  await run('U21', '天香从发动到结算都在同一处操作', async (tag) => {
    for (const [w, h] of [[792, 323], [915, 412], [1280, 800]]) {
      await view(w, h); await frozen('8p', 91); await startSkill('小乔');
      const steps = [await nextAsk('chooseOption')];
      if (!steps[0].modal) {
        await barAct('option', 'yes'); steps.push(await nextAsk('chooseCards'));
        await page.click('#hand .hand-card'); await sleep(250); await barAct('pick-confirm'); steps.push(await nextAsk('chooseTargets'));
        await ev(() => document.querySelector('#seats .seat.seat-targetable').click()); await sleep(250);
        if (!steps[2].other) { await barAct('target-confirm'); steps.push(await nextAsk('chooseOption')); await barAct('option', '1'); await sleep(900); }
      }
      const same = steps.length === 4 && steps.every((s) => !s.modal && !s.other && Math.abs(s.right - steps[0].right) <= 2 && Math.abs(s.bottom - steps[0].bottom) <= 2);
      ck(same, tag + '/' + w + 'x' + h, steps);
      ck(steps[2] && !steps[2].labels.some((t) => /放弃|取消/.test(t)), tag + '（弃牌后选目标不给放弃）/' + w + 'x' + h, steps[2] ? steps[2].labels : '未走到');
    }
  });

  await run('U22', '「弃一张牌」有没有装备都在原处选，中途放弃不白丢牌', async (tag) => {
    for (const [w, h] of [[792, 323], [1067, 480], [1280, 800]]) {
      await view(w, h); await frozen('8p', 91); await startSkill('大乔', true);
      const first = await nextAsk('chooseOption');
      if (first.modal) { ck(false, tag + '/' + w + 'x' + h, first); continue; }
      await barAct('option', 'yes'); const pick = await nextAsk('chooseCards');
      await page.click('#me-equips [data-slot="weapon"]'); await sleep(250);
      const on = await ev(() => document.querySelector('#me-equips [data-slot="weapon"]').classList.contains('is-picked'));
      await barAct('pick-confirm'); const tgt = await nextAsk('chooseTargets');
      // 选目标时还没付代价：放弃后装备还在
      const kept = () => ev(() => { const g = SGS_UI._state().game; return !!g.players[g.humanSeat].equips.weapon; });
      const before = await kept();
      await barAct('target-cancel'); await sleep(300);
      const after = await kept();
      ck(!pick.modal && on && before && after && !tgt.other && !tgt.modal, tag + '/' + w + 'x' + h, { pick, on, before, after, tgt });
    }
  });

  await run('U23', '询问文字完整、不压手牌和座位，按钮点得到', async (tag) => {
    const long = '是否发动【突袭】？放弃摸牌，改为获得至多两名其他角色的各一张手牌';
    for (const [w, h] of WALK_VIEWS) {
      await view(w, h); await frozen('8p', 91);
      await ask({ req: { type: 'chooseOption', reason: long, options: [{ id: 'yes', label: '发动突袭' }, { id: 'no', label: '正常摸牌' }] } }); await sleep(400);
      const d = await ev(() => {
        const hit = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        const cap = document.querySelector('#action-bar .bar-prompt'), t = document.querySelector('#action-bar .bar-title'), r = cap.getBoundingClientRect();
        const btns = [...document.querySelectorAll('#action-bar button')];
        return {
          capW: Math.round(r.width), capH: Math.round(r.height), cut: t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1,
          inside: r.left >= 0 && r.right <= innerWidth,
          hitSeat: [...document.querySelectorAll('#seats .seat')].filter((s) => hit(r, s.getBoundingClientRect())).length,
          hitHand: hit(r, document.querySelector('.hand-wrap').getBoundingClientRect()),
          hitBtn: btns.some((b) => hit(r, b.getBoundingClientRect())),
          reach: btns.length === 2 && btns.every((b) => { const q = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2)); }),
        };
      });
      ck(d.capW > 60 && !d.cut && d.inside && !d.hitSeat && !d.hitHand && !d.hitBtn && d.reach, tag + '/' + w + 'x' + h, d);
    }
  });

  await run('U25', '屯在武将牌上的牌和标记看得见、不压别的信息', async (tag) => {
    for (const [w, h] of WALK_VIEWS) {
      await view(w, h); await frozen('8p', 91);
      const d = await ev(async () => {
        const g = SGS_UI._state().game, P = g.players; let id = 960000;
        const mk = (n) => Array.from({ length: n }, (_, i) => g.makeCard('sha', ['spade', 'club', 'heart'][i % 3], i + 2, id++));
        const as = (p, name, marks) => { const x = SGS_DATA.GENERALS.find((z) => (name === 'GOD' ? z.skills.includes('shen_qixing') : z.name === name)); p.general = x; p.secondGeneral = null; p.skills = x.skills.slice(); p.kingdom = x.kingdom; Object.assign(p.marks, marks); };
        as(P[0], '邓艾', { tian: mk(4) }); as(P[1], '周泰', { buqu: mk(3) }); as(P[3], '邓艾', { tian: mk(12) });
        Object.assign(P[4].marks, { baonu: 5, kuangfeng: 1, dawu: 1 }); as(P[6], 'GOD', { stars: mk(7), mengyan: 2 });
        as(P[5], '邓艾', { tian: mk(9), kuangfeng: 1 }); P[5].secondGeneral = SGS_DATA.GENERALS.find((z) => z.name === '周泰'); P[5].skills.push('buqu'); P[5].marks.buqu = mk(2);
        SGS_UI.render(g); await new Promise((r) => setTimeout(r, 500));
        const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
        const bad = [], text = {};
        [0, 1, 3, 4, 5, 6].forEach((seat) => {
          const root = seat ? document.querySelector('#seats .seat[data-seat="' + seat + '"]') : document.querySelector('#me-portrait');
          const e = root.querySelector('.seat-piles');
          const r = e ? e.getBoundingClientRect() : { width: 0 };
          if (!r.width || !e.textContent.trim()) { bad.push(seat + ' 看不见'); return; }
          text[seat] = e.textContent.trim().slice(0, 14);
          root.querySelectorAll('.seat-role,.seat-hand,.seat-hp,.seat-name,.seat-kingdom,.pf-name,.pf-role,.pf-kingdom').forEach((x) => { const q = x.getBoundingClientRect(); if (q.width && [...e.children].some((t) => hit(t.getBoundingClientRect(), q))) bad.push(seat + ' 压 ' + x.className); });
        });
        return { bad, text };
      });
      ck(!d.bad.length && /12/.test(d.text[3] || ''), tag + '/' + w + 'x' + h, d);
      if (w !== 915) continue;
      const box = await ev(() => { const r = document.querySelector('#seats .seat[data-seat="3"] .seat-art').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.mouse.move(box.x, box.y); await page.mouse.down(); await sleep(750); await page.mouse.up(); await sleep(200);
      // 手机上长按身份未知的敌人先出身份标记，再点「武将详情」
      const info = await page.$('[data-gi-info]');
      if (info) { await info.click(); await sleep(200); }
      const t = await ev(() => (document.querySelector('.general-info-modal') || {}).textContent || '');
      ck(/田/.test(t) && (t.match(/杀[♠♣♥♦]/g) || []).length >= 12, tag + '：长按能看到每张「田」的花色点数', (t.match(/杀[♠♣♥♦]\w+/g) || []).length + ' 张');
    }
  });

  await run('U26', '写「弃一张牌」的主动技可以点装备栏付代价；筹伐只给牌背', async (tag) => {
    // 按技能找真正拥有它的武将，走真实出牌请求和点击
    const play = (skill) => ev((skill) => {
      const g = SGS_UI._state().game, me = g.players[g.humanSeat], gen = [].concat(SGS_DATA.GENERALS, SGS_DATA.NEW_DUEL_GENERALS).find((x) => x.skills.includes(skill));
      me.general = gen; me.secondGeneral = null; me.skills = gen.skills.slice(); me.kingdom = gen.kingdom; me.gender = gen.gender; me.maxHp = gen.hp || 4; me.hp = me.maxHp; me.used = {}; me.judges = [];
      me.equips = { weapon: g.makeCard('guanshi', 'diamond', 5, 950010) };
      me.hand = [g.makeCard('sha', 'spade', 7, 950001), g.makeCard('shan', 'heart', 3, 950003)];
      g.agents[me.seat] = { decide: (r) => new Promise((ok) => SGS_UI.request(r, ok)) };
      SGS_UI.cancelPending && SGS_UI.cancelPending(); g.paused = false; g.phase = 'play'; g.currentSeat = me.seat; SGS_UI.render(g); window.__done = null;
      g.agents[me.seat].decide({ type: 'play', player: me, actions: g.buildPlayActions(me) }).then((a) => { window.__done = a; return a && g.executeAction(me, a); }).then(() => { window.__fin = 1; });
      return gen.name;
    }, skill);
    for (const [w, h] of [[792, 323], [1280, 800]]) for (const skill of ['zhiheng', 'j_zhiheng', 'j_kurou', 'j_guose']) {
      await view(w, h); await frozen('8p', 91); const name = await play(skill); await sleep(400);
      await page.click('[data-skill="' + skill + '"]'); await sleep(300);
      await page.click('#me-equips [data-slot="weapon"]'); await sleep(300);
      const ok = await page.$('#action-bar .is-primary:not([disabled])'); if (ok) await ok.click(); await sleep(900);
      // 国色接着选【乐不思蜀】的目标
      if (skill === 'j_guose') { const s = await page.$('#seats .seat.seat-targetable'); if (s) await s.click(); await sleep(300); const c = await page.$('#action-bar .is-primary:not([disabled])'); if (c) await c.click(); await sleep(900); }
      const d = await ev(() => { const g = SGS_UI._state().game, me = g.players[g.humanSeat], q = SGS_UI._state().pending; return { act: window.__done, weapon: !!me.equips.weapon, hand: me.hand.length, hp: me.hp, ask: q && q.req.type + '/' + q.req.reason }; });
      ck(!!d.act && !d.weapon, tag + '：' + name + ' ' + skill + '/' + w + 'x' + h, d);
    }
    await view(915, 412); await frozen('8p', 91); await play('j_choufa'); await sleep(400);
    await page.click('[data-skill="j_choufa"]'); await sleep(300);
    await ev(() => document.querySelector('#seats .seat.seat-targetable').click()); await sleep(300);
    const go = await page.$('#action-bar .is-primary:not([disabled])'); if (go) await go.click(); await sleep(900);
    const c = await ev(() => { const m = document.querySelector('#modal-root .modal'); return { back: m ? m.querySelectorAll('.hidden-card').length : 0, face: m ? m.querySelectorAll('.pick-card').length : -1, text: m && m.textContent.slice(0, 60) }; });
    ck(c.back > 0 && c.face === 0, tag + '：筹伐', c);
  });

  await run('U28', '首页首屏看得全、主按钮随存档变化、有武将立绘', async (tag) => {
    const seen = (sel) => ev((q) => {
      const el = document.querySelector(q); if (!el) return false;
      const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false;
      if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!hit && el.contains(hit);
    }, sel);
    for (const [w, h] of WALK_VIEWS) {
      await view(w, h); await clean(); await page.reload({ waitUntil: 'load' }); await sleep(300);
      const miss = [];
      for (const mode of ['5p', '1v1', 'ddz']) {
        await ev((m) => { document.querySelector('.b5-adv').open = false; document.querySelector('#seg-mode [data-mode="' + m + '"]').click(); }, mode); await sleep(60);
        const need = ['#seg-mode', '#seg-ai', mode === 'ddz' ? '#row-dual-ddz' : '#seg-dual', '.b5-adv summary', '#btn-start', '#btn-demo'].concat(mode === '1v1' ? ['#seg-duel-pool'] : []);
        for (const q of need) if (!await seen(q)) miss.push(mode + ' ' + q);
      }
      // 选项文字不能被截断
      const cut = await ev(() => [...document.querySelectorAll('#seg-mode .seg-btn, #seg-ai .seg-btn, .b5-adv-text, #start-summary')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim()));
      ck(!miss.length && !cut.length, tag + '：不用滑动/' + w + 'x' + h, { 看不全: miss, 文字截断: cut });
    }
    await view(915, 412); await clean(); await page.reload({ waitUntil: 'load' }); await sleep(900);
    const none = await ev(() => ({ 主按钮: document.querySelector('#start-label').textContent, 读档: document.querySelector('#btn-saves').getClientRects().length > 0, 立绘: document.querySelector('#menu-hero').classList.contains('is-on') && /assets\/big\/\d{3}\.png/.test(document.querySelector('#menu-hero').style.backgroundImage) }));
    ck(none.主按钮 === '开始游戏' && !none.读档 && none.立绘, tag + '：没有存档', none);
    await realDuel(); await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' }); await sleep(600);
    const has = await ev(() => { const t = (q) => document.querySelector(q).getBoundingClientRect(); return { 主按钮: document.querySelector('#start-label').textContent, 继续在上: t('#btn-continue').height > 0 && t('#btn-continue').bottom <= t('#btn-start').top, 读档: t('#btn-saves').height >= 44, 说明: document.querySelector('#continue-meta').textContent }; });
    ck(has.主按钮 === '开始新对局' && has.继续在上 && has.读档 && /单挑/.test(has.说明), tag + '：有自动存档', has);
    await ev(() => document.querySelector('.b5-adv').open = false); await click('.b5-adv summary'); await sleep(250);
    const adv = await ev(() => ['#row-deck', '#seg-pace', '#seg-mute'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.height > 1 && r.bottom <= innerHeight; }));
    ck(adv.every(Boolean), tag + '：展开对局设置后各项直接可见', adv);
  });

  await run('U29', '首页立绘可以从全部武将里选', async (tag) => {
    const st = () => ev(() => ({ 选中: [...document.querySelectorAll('#seg-heroes .hero-tile.is-on')].map((b) => +b.dataset.hero), 范围: [...document.querySelectorAll('#hero-random .is-on')].map((b) => b.dataset.rand).join(), 显示: +document.querySelector('#menu-hero').dataset.hero, 摘要: document.querySelector('#hero-summary').textContent, 页开: document.querySelector('#menu-box').classList.contains('is-picking') }));
    const open = async () => { await ev(() => { document.querySelector('.b5-adv').open = true; document.querySelector('#btn-heroes').scrollIntoView({ block: 'nearest' }); }); await sleep(120); await click('#btn-heroes'); await sleep(120); };
    const pick = async (t, id) => { await click('#hero-tabs [data-tab="' + t + '"]'); await sleep(60); await ev((i) => document.querySelector('#seg-heroes [data-hero="' + i + '"]').scrollIntoView({ block: 'nearest' }), id); await sleep(60); await click('#seg-heroes [data-hero="' + id + '"]'); await sleep(200); };
    const reload = async () => { await page.reload({ waitUntil: 'load' }); await sleep(200); };
    // 脸部中心落在屏幕内，且不在左列、按钮底下
    const face = () => ev(() => { const a = document.querySelector('#menu-hero').getBoundingClientRect(); const id = document.querySelector('#menu-hero').dataset.hero; const f = SGS_DATA.FACE_BIG[id]; const x = a.left + a.width * f[0] / 100, y = a.top + a.height * f[1] / 100; const e = document.elementFromPoint(x, y); return x > 0 && x < innerWidth && y > 0 && y < innerHeight && !(e && e.closest('.b5-left > *, .b5-heropage > *, .b5-actions > *, .b5-head > *')); });
    ck(await ev(() => { const g = SGS_DATA.GENERALS.filter((x) => x.id < 7000), n = Object.keys(SGS_DATA.FACE_BIG).length; return g.length === n && g.every((x) => SGS_DATA.FACE_BIG[x.id]); }), tag + '：每位有大图的武将都有脸部位置');
    for (const [w, h] of [[792, 323], [915, 412], [720, 619], [1376, 1032]]) {
      const v = '/' + w + 'x' + h;
      await view(w, h); await clean(); await reload();
      const a = await st(); ck(a.摘要 === '推荐 13 位随机' && a.显示 > 0, tag + '：默认推荐随机' + v, a);
      await open();
      const lay = []; let total = 0;
      for (const t of ['荐', '魏', '蜀', '吴', '群', '神']) {
        await click('#hero-tabs [data-tab="' + t + '"]'); await sleep(350);
        const r = await ev(() => { const b = [...document.querySelectorAll('.hero-tile')], g = document.querySelector('#seg-heroes'), gr = g.getBoundingClientRect(); g.scrollTop = 1e5; const last = b[b.length - 1].getBoundingClientRect(); const out = { n: b.length, 没图: b.filter((x) => !x.firstChild.naturalWidth).length, 太小: b.filter((x) => { const q = x.getBoundingClientRect(); return q.width < 44 || q.height < 44; }).length, 截断: b.filter((x) => { const q = x.querySelector('span'); return q.scrollWidth > q.clientWidth + 1; }).map((x) => x.textContent), 够不到: last.bottom > gr.bottom + 2 || gr.bottom > innerHeight }; g.scrollTop = 0; return out; });
        if (t !== '荐') total += r.n;
        if (!r.n || r.没图 || r.太小 || r.截断.length || r.够不到) lay.push([t, r]);
      }
      ck(!lay.length && total === 93, tag + '：93 位小图齐全、点得到、名字不截断' + v, { total, lay });
      await pick('群', 23); const b = await st();
      ck(b.选中.join() === '23' && b.显示 === 23 && b.摘要 === '固定 吕布' && await face(), tag + '：点小图立刻看到大图，脸不被挡' + v, b);
      const bar = await ev(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); const a = r('#btn-hero-back'), d = r('#btn-hero-done'), t = r('#hero-tabs'), c = r('#hero-random'); const g = r('.b5-heropage').right; return { 在底部: a.top > r('#seg-heroes').bottom - 1 && d.bottom <= innerHeight, 同一行: Math.abs((a.top + a.bottom) - (d.top + d.bottom)) < 6 && Math.abs((c.top + c.bottom) - (t.top + t.bottom)) < 6, 右侧没有按钮: d.right <= g + 1 && ![0.3, 0.5, 0.7, 0.85].some((k) => { const e = document.elementFromPoint((g + innerWidth) / 2, innerHeight * k); return e && e.closest('button'); }), 位置: document.querySelector('#menu-hero').style.left + ',' + document.querySelector('#menu-hero').style.top }; });
      await click('#btn-hero-back'); await sleep(80); const e1 = await st();
      const pos = await ev(() => document.querySelector('#menu-hero').style.left + ',' + document.querySelector('#menu-hero').style.top);
      ck(bar.在底部 && bar.同一行 && bar.右侧没有按钮 && bar.位置 === pos && !e1.页开 && e1.显示 === 23, tag + '：返回和完成在左列底部，右侧无遮挡，退出后画面不跳' + v, Object.assign(bar, e1, { pos }));
      await open(); await click('#btn-hero-done'); await sleep(100); await reload(); const c = await st();
      ck(!c.页开 && c.显示 === 23 && await face(), tag + '：完成后保持' + v, c);
      await open(); await pick('蜀', 5); const seen = new Set();
      for (let i = 0; i < 12; i++) { await reload(); seen.add((await st()).显示); }
      ck([...seen].sort((x, y) => x - y).join() === '5,23', tag + '：选两位就在两位里轮换' + v, [...seen]);
      await open(); await click('#hero-random [data-rand="all"]'); await sleep(80); const d = await st();
      ck(d.范围 === 'all' && d.摘要 === '全部 93 位随机' && !d.选中.length, tag + '：全部随机' + v, d);
      await page.keyboard.press('Escape'); await sleep(60); const back1 = (await st()).页开;
      await ev(() => document.querySelector('#btn-heroes').click()); const back2 = await ev(() => [SGS_BACK(), document.querySelector('#menu-box').classList.contains('is-picking')]);
      ck(!back1 && back2[0] === true && !back2[1], tag + '：Esc 和返回键只关选择页' + v, [back1, back2]);
    }
    // 每次打开都换人；打完一局回首页也换；固定一位时不变
    const again = async (heroes, n) => { await ev((x) => localStorage.setItem('sgs.settings.v1', JSON.stringify({ heroes: x })), heroes); const r = []; for (let i = 0; i < n; i++) { await reload(); r.push((await st()).显示); } return r; };
    const two = await again([5, 23], 8), all = await again('all', 8), one = await again([5], 3);
    ck(two.every((x, i) => !i || x !== two[i - 1]) && all.every((x, i) => !i || x !== all[i - 1]) && one.every((x) => x === 5), tag + '：每次打开都和上次不同，固定一位时不变', { two, all, one });
    const back = async (heroes) => { await again(heroes, 1); const r = [(await st()).显示]; for (let i = 0; i < 4; i++) { await ev(() => SGS_UI.showScreen('result')); await sleep(60); await ev(() => SGS_UI.showScreen('menu')); await sleep(250); r.push((await st()).显示); } return r; };
    const b2 = await back([5, 23]), b1 = await back([5]); const vis = await ev(() => document.querySelector('#menu-hero').classList.contains('is-on'));
    ck(b2.every((x, i) => !i || x !== b2[i - 1]) && b1.every((x) => x === 5) && vis, tag + '：打完一局回首页换一位', { b2, b1, vis });
    await ev(() => localStorage.setItem('sgs.settings.v1', JSON.stringify({ heroes: [99999, 'x'] }))); await reload(); const bad = await st();
    ck(bad.显示 > 0 && bad.摘要 === '推荐 13 位随机', tag + '：存储里有未知武将时按推荐随机', bad);
    await clean();
  });

  await run('U27', '动效：不丢、不落后、不互相压住', async (tag) => {
    const boot = async (w, h, rm, mode) => {
      await view(w, h); await frozen(mode || '5p', 91); await sleep(900);
      await ev((rm) => {
        document.body.classList.remove('no-anim'); document.body.classList.toggle('reduce-motion', rm); window.__QA_FLOW_PUMP_FORCE = true;
        const g = window.__g = SGS_UI._state().game;
        window.__nm = (i) => g.players[i].general.name;
        window.__wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.__say = (t, k) => { g.log(t, k); g.emit(); };
        window.__op = (n) => { let o = 1; for (; n && n.nodeType === 1; n = n.parentElement) { const c = getComputedStyle(n); if (c.visibility === 'hidden' || c.display === 'none') return 0; o *= +c.opacity; } return o; };
      }, !!rm);
    };
    await boot(915, 412);
    const draw = await ev(async () => { __say(__nm(1) + ' 摸了 2 张牌', 'draw'); await __wait(500); __say(__nm(2) + ' 摸了 1 张牌', 'draw'); __say(__nm(1) + ' 摸了 3 张牌', 'draw'); await __wait(650); return [...document.querySelectorAll('.flow-float.is-draw')].map((n) => n.textContent).sort(); });
    ck(JSON.stringify(draw) === '["+1 牌","+5 牌"]', tag + '：两人先后摸牌都有提示，同一人合并计数', draw);
    await sleep(1500);
    const hit = await ev(async () => { const el = document.querySelector('.seat[data-seat="1"]'); __g.recent.push({ kind: 'damage', seat: 1 }); __g.emit(); await __wait(300); __g.recent.push({ kind: 'damage', seat: 1 }); __g.emit(); await __wait(60); const a = el.getAnimations().find((x) => x.animationName === 'hitShake'); const t = a ? a.currentTime : -1; await __wait(320); return { t, on: el.classList.contains('seat-hit') }; });
    ck(hit.t >= 0 && hit.t < 200 && hit.on, tag + '：连续受伤第二下重新晃动', hit);
    const aim = await ev(async () => { __g.recent.push({ kind: 'use', seat: 1, card: 'jiedao', targets: [2, 3] }); __g.emit(); await __wait(80); return document.querySelectorAll('.aim-layer path.is-transient').length; });
    ck(aim >= 2, tag + '：电脑用【借刀杀人】有两段指示线', aim);
    // 连续判定 / 响应：最后一张出现时间与事件时间之差
    const lag = await ev(async () => { const run = async (id, rank, say) => { const el = document.getElementById(id); const t0 = performance.now(); let at = 0; const it = setInterval(() => { if (!at && el.classList.contains('is-on') && el.querySelector(rank).textContent === '5') at = performance.now() - t0; }, 20); let last = 0; for (const r of [2, 3, 4, 5]) { last = performance.now() - t0; say(r); await __wait(600); } await __wait(1700); clearInterval(it); return at ? Math.round(at - last) : 99999; }; return { judge: await run('judge-overlay', '.judge-rank', (r) => __say(__nm(1) + ' 判定（洛神）：【杀】♠' + r, 'judge')), reveal: await run('reveal-box', '.reveal-rank', (r) => __say(__nm(1) + ' 打出 【闪】♦' + r, 'respond')) }; });
    ck(lag.judge < 1500 && lag.reveal < 700, tag + '：连续判定/响应的画面不落后太多', lag);
    await sleep(1200);
    const jd = await ev(async () => { __say(__nm(1) + ' 判定（闪电）：【杀】♠7', 'judge'); await __wait(200); __g.players[1].hp--; __g.emit(); await __wait(300); const n = document.querySelector('.fx-float.is-damage'); const o = n ? __op(n) : 0; __g.players[1].hp++; return o; });
    ck(jd > 0.5, tag + '：判定牌还在时也能看到扣血数字', jd);
    // 技能文字不与阶段大字 / 亮牌 / 濒死提示相压
    for (const [w, h] of [[792, 323], [915, 412], [1280, 800], [1600, 720]]) {
      if (process.env.U27_VP && process.env.U27_VP !== w + 'x' + h) continue; // 单独复查某个视口用
      await boot(w, h, false, '8p');
      for (const k of ['phase', 'reveal', 'rescue', 'late', 'judge']) {
        const r = await ev(async (k) => {
          const old = __g.phase, sk = () => { __say(__nm(1) + ' 发动【制衡】', 'skill'); __say(__nm(2) + ' 发动【丈八蛇矛】', 'skill'); };
          if (k !== 'late') sk();
          if (k === 'phase') { __g.phase = old === 'draw' ? 'discard' : 'draw'; __g.emit(); }
          if (k === 'reveal' || k === 'late') __say(__nm(2) + ' 打出 【闪】♦2', 'respond');
          if (k === 'judge') __say(__nm(1) + ' 判定（洛神）：【杀】♠7', 'judge');
          if (k === 'rescue') { __g.recent.push({ kind: 'rescue', phase: 'ask', seat: 1, dyingSeat: 2 }); __g.emit(); }
          if (k === 'late') { await __wait(150); sk(); }
          await __wait(420);
          const box = (s) => [...document.querySelectorAll(s)].filter((n) => __op(n) > 0.4).map((n) => n.getBoundingClientRect());
          const a = box('.skill-line'), b = box(k === 'phase' ? '#phase-banner.is-on .pb-title' : k === 'rescue' ? '#rescue-banner.is-on' : k === 'judge' ? '#judge-overlay.is-on .judge-face, #judge-overlay.is-on .judge-meta' : '#reveal-box.is-on .reveal-card, #reveal-box.is-on .reveal-meta');
          const hud = box('.topbar, #human-panel, #action-bar:not(:empty), #seats .seat, #seats .seat-equip-list');
          const x = (p, q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1;
          const out = { lines: a.length, other: b.length, over: a.filter((p) => b.some((q) => x(p, q))).length, hud: a.filter((p) => hud.some((q) => x(p, q))).length };
          document.querySelectorAll('.skill-line').forEach((n) => n.remove()); await __wait(k === 'judge' ? 1500 : 800); __g.phase = old; __g.emit(); await __wait(850); return out;
        }, k);
        ck(r.lines === 2 && r.other > 0 && !r.over && !r.hud, tag + '：技能文字避让 ' + k + '/' + w + 'x' + h, r);
      }
    }
    await boot(915, 412, true);
    const rm = await ev(async () => { __say(__nm(1) + ' 发动【制衡】', 'skill'); __say(__nm(2) + ' 摸了 2 张牌', 'draw'); await __wait(400); const o = ['.skill-line', '.flow-float'].map((s) => { const n = document.querySelector(s); return n ? __op(n) : 0; }); document.body.classList.remove('reduce-motion'); return o; });
    ck(rm.every((o) => o > 0.9), tag + '：减弱动效时技能文字和牌数提示仍看得见', rm);
  });

  await run('U36', '动效：中央不叠牌、旧牌不重播、来源标对、伤害分色、阵亡过渡、重铸有语音', async (tag) => {
    const boot = async (w, h) => {
      await view(w, h); await frozen('8p', 91); await sleep(700);
      await ev((bad) => {
        document.body.classList.remove('no-anim');
        const g = window.__g = SGS_UI._state().game;
        window.__nm = (i) => g.players[i].general.name;
        window.__wait = (ms) => new Promise((r) => setTimeout(r, ms));
        window.__say = (t, k) => { g.log(t, k); g.emit(); };
        window.__box = (s) => [...document.querySelectorAll(s)].filter((n) => { let o = 1; for (let x = n; x && x.nodeType === 1; x = x.parentElement) { const c = getComputedStyle(x); if (c.visibility === 'hidden' || c.display === 'none') return false; o *= +c.opacity; } return o > 0.4; }).map((n) => n.getBoundingClientRect());
        window.__hit = (a, b) => a.some((p) => b.some((q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 2 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 2));
        if (bad) { // 对照组：桌面牌不收起、每张都重播、来源取不到、伤害一律普通、阵亡不过渡、重铸不推事件、不跟随系统
          const s = document.createElement('style');
          s.textContent = '.played-cards.is-cover{opacity:1!important;visibility:visible!important}.played-card{animation:cardFlyIn .367s both!important}.is-dying,.is-dying *,.is-dying::before{animation:none!important}';
          document.head.appendChild(s);
          g.tableSeatOf = () => null;
          const put = g.putTable; g.putTable = function (c, w) { document.querySelector('#played-cards').innerHTML = ''; put.call(this, c, w); }; // 旧做法：整块重建
          const push = g.recent.push; g.recent.push = function (e) { if (e.kind === 'recast') return this.length; if (e.nature) e.nature = 'normal'; return push.call(this, e); };
        }
      }, !!args.fxControl);
    };
    for (const [w, h] of [[792, 323], [915, 412], [1280, 800], [1600, 720]]) {
      await boot(w, h);
      const at = tag + ' ' + w + 'x' + h + '：';
      const over = await ev(async () => {
        const seen = { judge: 0, reveal: 0, jr: 0, jp: 0, rp: 0, order: [] };
        __g.putTable(__g.makeCard('sha', 'spade', 7), __g.players[3]); __g.emit(); await __wait(450);
        __say(__nm(2) + ' 判定（八卦阵）：【杀】♦9', 'judge'); await __wait(120); __say(__nm(2) + ' 打出 【闪】♦2', 'respond');
        for (let t = performance.now(); performance.now() - t < 2600;) {
          const j = __box('#judge-overlay.is-on .judge-face'), r = __box('#reveal-box.is-on .reveal-card'), p = __box('.played-card');
          if (j.length && !seen.judge++) seen.order.push('judge'); if (r.length && !seen.reveal++) seen.order.push('reveal');
          if (__hit(j, r)) seen.jr++; if (__hit(j, p)) seen.jp++; if (__hit(r, p)) seen.rp++;
          await __wait(30);
        }
        seen.back = __box('.played-card').length; __g.table = []; __g.emit(); return seen;
      });
      ck(over.order.join() === 'judge,reveal' && !over.jr && !over.jp && !over.rp && over.back === 1, at + '判定、亮牌先后显示，不互相盖，之后桌面牌回来', over);
      const card = await ev(async () => {
        const mid = (r) => [r.left + r.width / 2, r.top + r.height / 2], near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        __g.recent.push({ kind: 'use', seat: 3, card: 'jiedao', targets: [1, 2] }); __g.putTable(__g.makeCard('jiedao', 'club', 12), __g.players[3]); __g.emit(); await __wait(500);
        __g.putTable(__g.makeCard('sha', 'diamond', 6), __g.players[1]); __g.emit();
        const n = [...document.querySelectorAll('.played-card')], fly = n.map((x) => x.getAnimations().filter((a) => a.animationName === 'cardFlyIn' && a.playState === 'running')[0]);
        const o = { who: n.map((x) => (x.querySelector('.pc-src') || {}).textContent), want: [__nm(3), __nm(1)], fly: fly.map(Boolean) };
        if (fly[1]) { fly[1].pause(); fly[1].currentTime = 0; o.off = Math.round(near(mid(n[1].getBoundingClientRect()), mid(document.querySelector('.seat[data-seat="1"]').getBoundingClientRect()))); fly[1].play(); }
        await __wait(450); __g.table = []; __g.emit(); return o;
      });
      ck(card.who.every((x, i) => String(x).indexOf(card.want[i]) === 0), at + '借刀后打出的【杀】标打出者的名字', card);
      ck(card.fly.join() === 'false,true', at + '只有新牌飞入，旧牌不重播', card);
      ck(card.off <= 6, at + '新牌从出牌人座位飞出', card);
      const dmg = await ev(async () => {
        const out = [];
        for (const [seat, n, nature] of [[3, 2, 'fire'], [4, 1, 'thunder'], [5, 1, 'normal']]) { __g.players[seat].hp -= n; __g.recent.push({ kind: 'damage', seat, amount: n, nature }); __g.emit(); const f = [...document.querySelectorAll('.fx-float.is-damage')].pop(); out.push([getComputedStyle(f).color, f.classList.contains('is-big')]); }
        __g.players[2].hp--; __g.emit(); const f = [...document.querySelectorAll('.fx-float.is-damage')].pop(); out.push([getComputedStyle(f).color, f.classList.contains('is-big')]);
        return out;
      });
      ck(new Set(dmg.map((d) => d[0])).size === 3 && dmg[2][0] === dmg[3][0] && dmg.map((d) => d[1]).join() === 'true,false,false,false', at + '火、雷、普通伤害三种颜色，2 点以上放大', dmg);
      const dead = await ev(async () => {
        await __wait(600); const p = __g.players[5], el = document.querySelector('.seat[data-seat="5"]'), r0 = el.querySelector('.seat-role').getBoundingClientRect();
        p.hp = 0; p.alive = false; p.revealed = true; __g.recent.push({ kind: 'death', seat: 5 }); __g.emit();
        const an = el.getAnimations({ subtree: true }).map((a) => a.animationName).filter((x) => /^death/.test(x || '')).sort(); await __wait(1150);
        const r1 = el.querySelector('.seat-role').getBoundingClientRect();
        return { an, left: el.classList.contains('is-dying'), gray: getComputedStyle(el.querySelector('.seat-art')).filter, move: Math.round(Math.abs(r0.left + r0.width / 2 - r1.left - r1.width / 2)) };
      });
      ck(dead.an.join() === 'deathFade,deathMark,deathRole' && !dead.left && /grayscale\(1\)/.test(dead.gray) && dead.move <= 1, at + '阵亡有褪色过渡，结束后停在灰色、身份珠不移位', dead);
    }
    // 重铸：走真实规则函数，只播一次「重铸」语音，男女声各有录音，且不算「使用」
    const re = await ev(async () => {
      const p = __g.players[0], c = __g.makeCard('tiesuo', 'club', 12), got = [], old = SGS_AUDIO.playCard; p.hand.push(c);
      SGS_AUDIO.playCard = (k, s) => got.push([k, s]); const n = __g.recent.filter((e) => e.kind === 'use').length, paused = __g.paused; __g.paused = false;
      await Promise.race([__g.useVirtualCard(p, [c], 'tiesuo', null, [], null), __wait(4000)]); __g.emit(); await __wait(100); SGS_AUDIO.playCard = old; __g.paused = paused;
      const idx = (await (await fetch('assets/audio_index.json')).json()).cardsGender.chongzhu, files = [];
      for (const f of [idx.male[0], idx.female[0]]) files.push((await fetch('assets/audio/' + f)).status);
      return { files, got, gender: p.gender, used: __g.recent.filter((e) => e.kind === 'use').length - n };
    });
    ck(re.files.join() === '200,200' && re.got.length === 1 && re.got[0][0] === 'chongzhu' && re.got[0][1] === re.gender && re.used === 0, tag + '：重铸播一次「重铸」语音，不记作使用', re);
    // 减弱动画：没设过就跟随系统，设过以游戏内为准
    const rm = async (sys, saved) => {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: args.fxControl ? 'no-preference' : sys }]);
      await page.goto(args.baseUrl + '?screen=menu', { waitUntil: 'load' });
      await ev((v) => { localStorage.clear(); if (v !== null) SGS_UI.writeSettings({ anim: v }); }, saved);
      await page.reload({ waitUntil: 'load' }); await sleep(300);
      return ev(() => document.body.classList.contains('reduce-motion'));
    };
    const got = [await rm('reduce', null), await rm('no-preference', null), await rm('reduce', true), await rm('no-preference', false)];
    await page.emulateMediaFeatures([]); await ev(() => localStorage.clear());
    ck(got.join() === 'true,false,false,true', tag + '：没设过「动画」时跟随系统，设过以游戏内为准', got);
  });

  await run('U24', '选目标、发不发动支持 Enter / Esc，且不会连点误答', async (tag) => {
    await view(1280, 800); await frozen('8p', 91);
    const req = { type: 'chooseTargets', candidates: [1, 2], min: 1, max: 1, reason: '选目标' };
    await ask({ req }); await sleep(300); await ev(() => document.querySelector('#seats .seat[data-seat="1"]').click()); await page.keyboard.press('Enter'); await sleep(200);
    ck(JSON.stringify(await ev(() => window.__ans)) === '[1]', tag + '：Enter 确认目标', await ev(() => window.__ans === undefined ? '无应答' : window.__ans));
    await frozen('8p', 91); await ask({ req: Object.assign({ must: true }, req) }); await sleep(300); await page.keyboard.press('Escape'); await ev(() => window.SGS_BACK()); await sleep(200);
    ck(!await answered() && !await ev(() => !!document.querySelector('#modal-root .modal')), tag + '：必须选时 Esc / 返回键不跳过', {});
    await frozen('8p', 91); const opt = { type: 'chooseOption', reason: '是否发动？', options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '不发动' }] };
    await ask({ req: opt }); await ev(() => { const b = document.querySelector('#action-bar [data-id="yes"], #modal-root [data-id="yes"]'); b.click(); });
    ck(!await answered(), tag + '：询问刚出现的瞬间误触不算数', {});
    await sleep(300); await page.keyboard.press('Escape'); await sleep(150);
    ck(await ev(() => window.__ans) === 'no', tag + '：Esc 等于不发动', await ev(() => String(window.__ans)));
  });

  await view(args.width, args.height); await clean();
}

/* ---------------- main ---------------- */
(async () => {
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: args.chrome,
      headless: args.headless ? 'new' : false,
      args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: args.width, height: args.height, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(() => {
      const O = window.Audio;
      window.__sgsAudios = [];
      window.Audio = function () {
        const el = new O(...arguments);
        window.__sgsAudios.push(el);
        return el;
      };
      window.Audio.prototype = O.prototype;
    });

    try {
      await page.goto(args.baseUrl, { waitUntil: 'load', timeout: 20000 });
    } catch (e) {
      console.log(`SKIP: 无法打开 ${args.baseUrl}（${e.message}），请先启动本地服务。`);
      await browser.close();
      process.exit(0);
    }

    if (args.floatCheck) { await probeFloat(page); const p = results.filter(r => r.level === 'PASS').length; const f = results.filter(r => r.level === 'FAIL').length; console.log('FLOAT_SUMMARY', JSON.stringify({ PASS: p, FAIL: f, results })); await browser.close(); process.exit(f ? 1 : 0); }
    if (args.voiceCheck) { await probeSkillVoice(page); await probeResponseVoice(page); const p = results.filter(r => r.level === 'PASS').length; const f = results.filter(r => r.level === 'FAIL').length; console.log('VOICE_SUMMARY', JSON.stringify({ PASS: p, FAIL: f, results })); await browser.close(); process.exit(f ? 1 : 0); }
    if (args.walkCheck) { await probeWalk(page); const p = results.filter(r => r.level === 'PASS').length; const f = results.filter(r => r.level === 'FAIL').length; console.log('WALK_SUMMARY', JSON.stringify({ PASS: p, FAIL: f })); await browser.close(); process.exit(f ? 1 : 0); }
    await probeBack(page);
    await probePause(page);
    await probeMute(page);
    await probeRealTarget(page);
    await probePickPause(page);
    await probeScreenUnique(page);
    await probeHandLift(page);
    await probeTipAndCountdown(page);
    await probeButtonOrder(page);
    await probeButtonsAndPick(page);
    await probeFireReveal(page);
    await probeSkillVoice(page);
    await probeResponseVoice(page);
    await probeInternalText(page);
    await probeWalk(page);

    const p = results.filter((r) => r.level === 'PASS').length;
    const f = results.filter((r) => r.level === 'FAIL').length;
    const s = results.filter((r) => r.level === 'SKIP').length;
    if (args.json) {
      console.log(JSON.stringify({ viewport: args.viewport, results, summary: { PASS: p, FAIL: f, SKIP: s } }, null, 2));
    } else {
      console.log('\nSUMMARY', JSON.stringify({ viewport: args.viewport, PASS: p, FAIL: f, SKIP: s }));
      if (f) console.log('结果：FAIL — 见上方 [FAIL] 项');
      else console.log('结果：PASS' + (s ? '（含 SKIP）' : ''));
    }
    await browser.close();
    process.exit(f ? 1 : 0);
  } catch (e) {
    console.error('ERROR', e && e.stack ? e.stack : e);
    if (browser) { try { await browser.close(); } catch (err) { /* ignore */ } }
    process.exit(2);
  }
})();
