#!/usr/bin/env node
/* 暂停冻结回归（不变量 3/4）
 * 用 puppeteer-core 驱动真实页面（默认 http://127.0.0.1:8899/）：
 *   - 出牌阶段：1v1 选将后人类 0 号位的出牌询问
 *   - 求桃询问：在真实 Game 上调用 askForPeach 生成 response 请求（UI 真实渲染）
 * 分别在两个时机执行：
 *   a) 后台暂停 SGS_APP_PAUSE(true)
 *   b) 手动暂停 SGS_APP_PAUSE(true,{keepAudio:true})
 * 断言：倒计时剩余值不变、引擎无推进（日志/回合/阶段/请求不变）、
 *       手动暂停时音频未被 suspend、恢复后从剩余时间继续且不重置/不跳秒。
 *
 * 用法：
 *   node tools/pause_check.js           # 人读输出
 *   node tools/pause_check.js --json    # 最后一行输出 JSON，供 audit_rules 调用
 * 环境变量：
 *   SGS_BASE_URL  默认 http://127.0.0.1:8899/
 *   SGS_CHROME    默认 macOS Chrome 路径
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const puppeteer = require('puppeteer-core');

const BASE = process.env.SGS_BASE_URL || 'http://127.0.0.1:8899/';
const CHROME = process.env.SGS_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const WAIT_FREEZE_MS = 5200;
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail || '' });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + ' :: ' + (detail || ''));
}

// 倒计时只显示一处：优先主操作按钮（.bar-btn.is-primary/.is-danger），
// 没有主按钮时才在手牌区角标 / 顶栏 / 中央计时。四处都读，取第一个有值的。
function readCountdown() {
  const list = [].concat(
    Array.from(document.querySelectorAll('#action-bar .bar-btn, #action-bar .bar-option, #pick-bar [data-pick]')),
    [document.getElementById('hand-timer'), document.getElementById('tb-count'), document.getElementById('orbit-timer')]
  );
  for (const el of list) {
    if (!el) continue;
    const m = String(el.textContent || '').match(/(\d+)\s*s/);
    if (m) return { n: Number(m[1]), text: String(el.textContent || '') };
  }
  return { n: null, text: '' };
}

async function countdown(page) {
  return page.evaluate(() => {
    const list = [].concat(
      Array.from(document.querySelectorAll('#action-bar .bar-btn, #action-bar .bar-option, #pick-bar [data-pick]')),
      [document.getElementById('hand-timer'), document.getElementById('tb-count'), document.getElementById('orbit-timer')]
    );
    for (const el of list) {
      if (!el) continue;
      const m = String(el.textContent || '').match(/(\d+)\s*s/);
      if (m) return Number(m[1]);
    }
    return null;
  });
}

async function snapshot(page) {
  return page.evaluate(() => {
    const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
    const g = st && st.game;
    const scan = Array.from(document.querySelectorAll('#action-bar button, #pick-bar button'))
      .filter((b) => /\d+\s*s/.test(b.textContent || ''));
    const el = scan[0] || document.getElementById('tb-count');
    const req = st && st.pending && st.pending.req ? st.pending.req : null;
    return {
      logs: g ? g.logs.length : -1,
      turn: g ? g.turnCount : -1,
      phase: g ? g.phase : null,
      seat: g ? g.currentSeat : -1,
      paused: g ? !!g.paused : null,
      reqType: req ? req.type : null,
      reqReason: req ? (req.reason || '') : '',
      reqSeat: req && req.player ? req.player.seat : null,
      countText: el ? String(el.textContent || '') : '',
      count: (() => { const m = (el ? el.textContent : '').match(/(\d+)\s*s/); return m ? Number(m[1]) : null; })(),
    };
  });
}

function sameEngine(a, b) {
  return a.logs === b.logs && a.turn === b.turn && a.phase === b.phase && a.seat === b.seat && a.reqType === b.reqType && a.reqReason === b.reqReason && a.reqSeat === b.reqSeat;
}

async function installAudioSpy(page) {
  await page.evaluate(() => {
    window.__pauseSpy = { suspend: 0, resume: 0 };
    const A = window.SGS_AUDIO;
    if (!A) return;
    if (!A.__pauseSpyInstalled) {
      const os = A.suspend ? A.suspend.bind(A) : null;
      const or = A.resume ? A.resume.bind(A) : null;
      if (os) A.suspend = function () { window.__pauseSpy.suspend++; return os.apply(A, arguments); };
      if (or) A.resume = function () { window.__pauseSpy.resume++; return or.apply(A, arguments); };
      A.__pauseSpyInstalled = true;
    }
  });
}

async function resetSpy(page) {
  await page.evaluate(() => { window.__pauseSpy = { suspend: 0, resume: 0 }; });
}

async function readSpy(page) {
  return page.evaluate(() => (window.__pauseSpy || { suspend: 0, resume: 0 }));
}

async function pause(page, opts) {
  await page.evaluate((o) => window.SGS_APP_PAUSE(true, o || undefined), opts || null);
}

async function resume(page) {
  await page.evaluate(() => window.SGS_APP_PAUSE(false));
}

// 一个时机（play / response）跑后台 + 手动两轮
async function runTiming(page, label, expectSecs) {
  // 先等读秒走低，确保「恢复不重置」可判别
  await page.waitForFunction((secs) => {
    const list = Array.from(document.querySelectorAll('#action-bar button, #pick-bar button'))
      .concat([document.getElementById('hand-timer'), document.getElementById('tb-count'), document.getElementById('orbit-timer')]);
    for (const el of list) {
      if (!el) continue;
      const m = String(el.textContent || '').match(/(\d+)\s*s/);
      if (m) return Number(m[1]) <= secs;
    }
    return false;
  }, { timeout: 15000 }, expectSecs - 2);
  const s0 = await snapshot(page);
  check(label + ' 存在倒计时', s0.count != null, s0.countText || '(无)');

  // ---------- a) 后台暂停 ----------
  await resetSpy(page);
  await pause(page);
  await sleep(700);
  const p1 = await snapshot(page);
  await sleep(WAIT_FREEZE_MS);
  const p2 = await snapshot(page);
  const spy = await readSpy(page);
  check(label + ' 后台暂停倒计时冻结', p2.count != null && p2.count === p1.count && p2.countText === p1.countText,
    '暂停前=' + p1.countText + '，5s后=' + p2.countText);
  check(label + ' 后台暂停引擎无推进', sameEngine(p1, p2),
    'logs ' + p1.logs + '->' + p2.logs + '，turn ' + p1.turn + '->' + p2.turn + '，phase ' + p1.phase + '->' + p2.phase + '，req ' + p1.reqType + '->' + p2.reqType);
  check(label + ' 后台暂停 game.paused=true', p2.paused === true, 'paused=' + p2.paused);
  check(label + ' 后台暂停音频挂起', spy.suspend >= 1, 'SGS_AUDIO.suspend 次数=' + spy.suspend);

  await resume(page);
  const r0 = await snapshot(page);
  check(label + ' 后台恢复不重置/不跳秒', r0.count != null && r0.count <= p1.count && r0.count >= p1.count - 2 && r0.count < expectSecs,
    '暂停值=' + p1.count + '，恢复值=' + r0.count + '，满值=' + expectSecs);
  check(label + ' 后台恢复后引擎仍等待原请求', sameEngine(p1, r0), 'req=' + r0.reqType);
  await sleep(1300);
  const r1 = await snapshot(page);
  check(label + ' 后台恢复后倒计时继续', r1.count != null && r1.count <= r0.count && r1.count >= r0.count - 2,
    '恢复=' + r0.count + '，1.3s后=' + r1.count);

  // ---------- b) 手动暂停（keepAudio） ----------
  await resetSpy(page);
  await pause(page, { keepAudio: true });
  await sleep(700);
  const m1 = await snapshot(page);
  await sleep(WAIT_FREEZE_MS);
  const m2 = await snapshot(page);
  const spy2 = await readSpy(page);
  check(label + ' 手动暂停倒计时冻结', m2.count != null && m2.count === m1.count && m2.countText === m1.countText,
    '暂停时=' + m1.countText + '，5s后=' + m2.countText);
  check(label + ' 手动暂停引擎无推进', sameEngine(m1, m2),
    'logs ' + m1.logs + '->' + m2.logs + '，turn ' + m1.turn + '->' + m2.turn + '，req ' + m1.reqType + '->' + m2.reqType);
  check(label + ' 手动暂停 game.paused=true', m2.paused === true, 'paused=' + m2.paused);
  check(label + ' 手动暂停保留音乐（未 suspend/resume）', spy2.suspend === 0 && spy2.resume === 0,
    'suspend=' + spy2.suspend + '，resume=' + spy2.resume);

  await resume(page);
  const mr0 = await snapshot(page);
  check(label + ' 手动恢复不重置/不跳秒', mr0.count != null && mr0.count <= m1.count && mr0.count >= m1.count - 2 && mr0.count < expectSecs,
    '暂停值=' + m1.count + '，恢复值=' + mr0.count + '，满值=' + expectSecs);
  await sleep(1300);
  const mr1 = await snapshot(page);
  check(label + ' 手动恢复后倒计时继续', mr1.count != null && mr1.count <= mr0.count && mr1.count >= mr0.count - 2,
    '恢复=' + mr0.count + '，1.3s后=' + mr1.count);
}

async function openHumanGame(page) {
  await page.goto(BASE + '?mode=1v1&screen=select&seed=12345&pace=fast&speed=0', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.general-card', { timeout: 20000 });
  await page.click('.general-card[data-index="0"]');
  await page.waitForFunction(() => { const b = document.getElementById('btn-general-confirm'); return b && !b.disabled; }, { timeout: 5000, polling: 100 });
  await page.click('#btn-general-confirm');
  await page.waitForFunction(() => {
    const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
    return !!(st && st.pending && st.pending.req && st.pending.req.type === 'play');
  }, { timeout: 30000, polling: 100 });
  await page.waitForFunction(() => {
    const list = Array.from(document.querySelectorAll('#action-bar .bar-btn, #action-bar .bar-option, #pick-bar [data-pick]'))
      .concat([document.getElementById('hand-timer'), document.getElementById('tb-count'), document.getElementById('orbit-timer')]);
    return list.some((el) => el && /\d+\s*s/.test(el.textContent || ''));
  }, { timeout: 10000, polling: 100 });
}

async function injectPeachRequest(page) {
  // 先结束掉上一步残留的出牌请求，避免注入的求桃请求被旧请求/自动代操作覆盖
  await page.evaluate(() => {
    const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
    if (st && st.pending) {
      const t = st.pending.req && st.pending.req.type;
      window.SGS_UI.answerPending(t === 'play' ? { kind: 'end' } : null);
    }
  });
  await sleep(500);
  await page.evaluate(() => {
    const st = window.SGS_UI._state();
    const g = st.game;
    const healer = g.players[0];
    const dying = g.players[1];
    if (!healer || !dying) throw new Error('players missing');
    healer.hand.push(g.makeCard('tao', 'heart', 12, 99001));
    dying.alive = true;
    dying.hp = 0;
    g.ask = function (p, req) {
      return new Promise(function (resolve) { window.SGS_UI.request(req, resolve); });
    };
    g.askForPeach(healer, dying);
  });
  try {
    await page.waitForFunction(() => {
      const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
      const req = st && st.pending && st.pending.req;
      return !!(req && req.type === 'response' && /桃/.test(req.reason || ''));
    }, { timeout: 10000, polling: 100 });
  } catch (e) {
    const dbg = await page.evaluate(() => {
      const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
      const req = st && st.pending && st.pending.req;
      return { pending: req ? req.type : null, reason: req ? (req.reason || '') : '', phase: st && st.game ? st.game.phase : null, paused: !!(st && st.game && st.game.paused) };
    });
    console.error('[peach 注入未生效]', JSON.stringify(dbg));
    throw e;
  }
  await page.waitForFunction(() => {
    const list = Array.from(document.querySelectorAll('#action-bar button, #pick-bar button'));
    if (list.some((el) => /\d+\s*s/.test(el.textContent || ''))) return true;
    const el = document.getElementById('hand-timer') || document.getElementById('tb-count');
    return !!(el && /\d+\s*s/.test(el.textContent || ''));
  }, { timeout: 10000 }).catch(async (e) => {
    const dbg = await page.evaluate(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const req = st && st.pending && st.pending.req;
      const txt = Array.from(document.querySelectorAll('#action-bar button, #pick-bar button, #hand-timer, #tb-count, #orbit-timer'))
        .map((b) => (b.className || b.id) + '=' + (b.textContent || '').trim()).slice(0, 8);
      return { pending: req ? req.type : null, reason: req ? (req.reason || '') : '', btns: txt, screen: st ? st.screen : null };
    });
    console.error('[倒计时等待失败]', JSON.stringify(dbg));
    throw e;
  });
}

(async () => {
  if (!fs.existsSync(CHROME)) {
    console.error('Chrome 不存在: ' + CHROME + '（可用 SGS_CHROME 指定）');
    process.exit(2);
  }
  try {
    const resp = await fetch(BASE);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
  } catch (e) {
    console.error('本地服务不可用: ' + BASE + '（先运行 python3 tools/serve.py 8899）');
    process.exit(2);
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sgs-pause-'));
  let browser;
  try {
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      userDataDir: profile,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', '--window-size=1280,900'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => console.error('[pageerror]', e && e.message));
    await installAudioSpy(page);

    // 复核5 用户实测：启动/选将阶段被后台暂停时，started 还是 false；旧遮罩条件
    // 要求 screen==='game' && started，导致 paused 永远为 true、pause(300) 死等。
    await page.goto(BASE + '?screen=home', { waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 10000 });
    await page.evaluate(() => {
      const q = (s) => document.querySelector(s);
      q('#seg-mode [data-mode="1v1"]').click();
      const d = q('#seg-dual [data-dual="off"]'); if (d) d.click();
      q('#seg-pace [data-pace="fast"]').click();
      q('#btn-start').click();
    });
    await page.waitForFunction(() => document.getElementById('screen-select') && document.getElementById('screen-select').classList.contains('is-active'), { timeout: 10000 });
    await page.evaluate(() => window.SGS_APP_PAUSE && window.SGS_APP_PAUSE(true));
    await sleep(300);
    const selectPause = await page.evaluate(() => {
      const st = SGS_UI._state(), ov = document.getElementById('resume-overlay');
      return { paused: !!(st.game && st.game.paused), overlay: !!(ov && ov.classList.contains('is-on')), started: !!(st.game && st.game.started), screen: st.screen };
    });
    check('选将/启动阶段暂停显示恢复遮罩', selectPause.paused && selectPause.overlay, JSON.stringify(selectPause));
    await page.evaluate(() => document.getElementById('btn-resume').click());
    await sleep(300);
    const selectResume = await page.evaluate(() => {
      const st = SGS_UI._state(), ov = document.getElementById('resume-overlay');
      return { paused: !!(st.game && st.game.paused), overlay: !!(ov && ov.classList.contains('is-on')) };
    });
    check('选将阶段点继续解除 paused', !selectResume.paused && !selectResume.overlay, JSON.stringify(selectResume));

    await openHumanGame(page);
    await installAudioSpy(page);
    await runTiming(page, '出牌阶段', 90);

    await injectPeachRequest(page);
    await runTiming(page, '求桃询问', 45);

    // 1.1.3：暂停期间才到达的请求不得开始读秒，恢复后从满额开始走
    await pause(page, { keepAudio: true });
    await page.evaluate(() => {
      const g = SGS_UI._state().game, me = g.players[0];
      SGS_UI.request({ type: 'response', player: me, need: 'shan', options: [], reason: '暂停期间到达的询问' }, function () {});
    });
    const late1 = await countdown(page);
    await sleep(2600);
    const late2 = await countdown(page);
    check('暂停期间到达的请求不走读秒', late1 === 45 && late2 === 45, late1 + 's -> ' + late2 + 's');
    await resume(page);
    await sleep(2300);
    const late3 = await countdown(page);
    check('恢复后读秒开始走', late3 != null && late3 < 45 && late3 >= 41, '恢复 2.3s 后=' + late3 + 's');
  } catch (e) {
    console.error('HARNESS ERROR', e && e.stack || e);
    results.push({ name: 'pause_check 执行', pass: false, detail: String(e && e.message || e) });
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  const pass = results.filter((r) => r.pass).length;
  const ok = pass === results.length && results.length > 0;
  console.log('\nSUMMARY pause_check pass=' + pass + '/' + results.length);
  if (process.argv.indexOf('--json') >= 0) {
    console.log(JSON.stringify({ pass, total: results.length, ok, results }));
  }
  process.exit(ok ? 0 : 1);
})();
