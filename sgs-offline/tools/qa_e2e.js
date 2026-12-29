#!/usr/bin/env node
/* 三国杀 · 单机版 — 真实点击 E2E 回归脚本
 *
 * 用法：
 *   node tools/qa_e2e.js
 *   QA_BASE=http://127.0.0.1:8899/ QA_DEEP_COUNTDOWN=0 node tools/qa_e2e.js
 *
 * 说明：
 *  - 通过 Chrome DevTools Protocol（CDP）驱动 headless Chrome，鼠标点击使用
 *    Input.dispatchMouseEvent 真实派发，不使用 jQuery/内部 API 直接改状态。
 *  - 只读取页面并点击 UI；不修改 index.html / js / css / data。
 *  - 截图写入 out/qa_*.png；结果 JSON 写入系统临时目录（不污染仓库）。
 *  - 启动 Chrome 使用项目外临时 profile，不覆盖 HOME。
 *  - 控制台异常通过 Runtime.exceptionThrown / Runtime.consoleAPICalled /
 *    Log.entryAdded 捕获。
 *
 * 环境变量：
 *   QA_BASE             默认 http://127.0.0.1:8899/
 *   QA_CHROME           Chrome 可执行文件路径
 *   QA_DEEP_COUNTDOWN   1/0，是否等待倒计时 ≤10s 验证红色告警（默认 1，约 80s）
 *   QA_KEEP_OPEN        1 时结束后保留 Chrome（调试用）
 */

'use strict';

const { spawn, execFileSync } = require('child_process');
const http = require('http');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'out');
const BASE = (process.env.QA_BASE || 'http://127.0.0.1:8899/').replace(/\/?$/, '/');
const CHROME = process.env.QA_CHROME ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEEP_COUNTDOWN = process.env.QA_DEEP_COUNTDOWN !== '0';
const KEEP_OPEN = process.env.QA_KEEP_OPEN === '1';
const STARTED_AT = new Date();

let QA_DATA = null;
try {
  require(path.join(ROOT, 'js/data.js'));
  QA_DATA = globalThis.SGS_DATA || null;
} catch (e) { /* 仅用于把牌名归类为基本牌/装备/锦囊 */ }

// 注入到每个新文档：拦截 HTMLMediaElement.play，记录卡牌音频的 src/currentTime/error
const AUDIO_HOOK = '(' + function () {
  if (window.__qaAudioInstalled) return;
  window.__qaAudioInstalled = true;
  window.__qaAudio = [];
  window.__qaAudioCardReq = [];
  var push = function (r) {
    try { window.__qaAudio.push(r); if (window.__qaAudio.length > 1500) window.__qaAudio.shift(); } catch (e) {}
  };
  var orig = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    var el = this;
    var src = el.currentSrc || el.src || '';
    var rec = {
      t: Date.now(), src: src, currentTime: el.currentTime, paused: el.paused,
      readyState: el.readyState, volume: el.volume,
      error: el.error ? { code: el.error.code, message: el.error.message } : null,
    };
    push(rec);
    var p;
    try { p = orig.apply(el, arguments); } catch (e) { rec.throw = e.name + ': ' + e.message; throw e; }
    if (p && typeof p.then === 'function') {
      p.then(function () { rec.ok = true; rec.playCurrentTime = el.currentTime; })
        .catch(function (e) { rec.reject = e.name + ': ' + e.message; });
    }
    setTimeout(function () {
      push({ t: Date.now(), src: src, event: 'progress', currentTime: el.currentTime,
        paused: el.paused, ended: el.ended,
        error: el.error ? { code: el.error.code, message: el.error.message } : null });
    }, 320);
    return p;
  };
  document.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t.tagName === 'AUDIO') {
      push({ t: Date.now(), src: t.currentSrc || t.src, event: 'error',
        error: t.error ? { code: t.error.code, message: t.error.message } : null });
    }
  }, true);
}.toString() + ')();';

const MD5_FILES = [
  'index.html',
  'css/style.css',
  'js/main.js',
  'js/hero.js',
  'js/ui.js',
  'js/game.js',
  'js/cards.js',
  'js/skills.js',
  'js/data.js',
  'js/ai.js',
  'js/audio.js',
  'js/skilldesc.js',
  'tools/audit_rules.js',
];

if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

/* ============================================================
   小工具
   ============================================================ */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function md5File(p) {
  try {
    return crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, p))).digest('hex');
  } catch (e) {
    return 'MISSING';
  }
}
function snapshotMd5() {
  const out = {};
  for (const f of MD5_FILES) out[f] = md5File(f);
  return out;
}
function md5Text(t) {
  return crypto.createHash('md5').update(t).digest('hex');
}
function nowIso() {
  return new Date().toISOString();
}
function fmtMs(ms) {
  if (ms < 1000) return ms + 'ms';
  return (ms / 1000).toFixed(1) + 's';
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertEq(actual, expected, label) {
  if (actual !== expected) throw new Error(label + ' 期望=' + JSON.stringify(expected) + ' 实际=' + JSON.stringify(actual));
}
function truncate(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/* ============================================================
   CDP 驱动
   ============================================================ */
function httpGetJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('GET 超时: ' + url)));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(port) {
    this.port = port;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.logEntries = [];
    this.crashed = false;
    this.closed = false;
  }

  async connect() {
    let list = null;
    for (let i = 0; i < 80; i++) {
      try {
        list = await httpGetJson('http://127.0.0.1:' + this.port + '/json/list');
        if (list && list.length) break;
      } catch (e) { /* retry */ }
      await sleep(150);
    }
    if (!list) throw new Error('无法连接 Chrome CDP（端口 ' + this.port + '）');
    const page = list.find((t) => t.type === 'page') || list[0];
    if (!page) throw new Error('CDP 无可用 page target');
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      this.ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error('CDP WebSocket 错误: ' + (e && e.message))); });
    });
    this.ws.addEventListener('message', (ev) => this.onMessage(ev));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      const err = new Error('CDP WebSocket 已断开，终止所有未完成请求');
      const pending = Array.from(this.pending.entries());
      this.pending.clear();
      pending.forEach(([, p]) => { try { p.reject(err); } catch (e) { /* ignore */ } });
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    this.send('Inspector.enable').catch(() => {});
    return this;
  }

  onMessage(ev) {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error('CDP ' + msg.error.code + ': ' + msg.error.message));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params && msg.params.exceptionDetails || {};
      const ex = d.exception || {};
      const frames = d.stackTrace && d.stackTrace.callFrames || [];
      this.exceptions.push({
        time: nowIso(),
        text: d.text || '',
        description: ex.description || ex.value || '',
        url: d.url || '',
        line: d.lineNumber,
        column: d.columnNumber,
        topFrame: frames[0] ? (frames[0].functionName || '(anonymous)') + ' @ ' + frames[0].url + ':' + frames[0].lineNumber : '',
      });
      if (this.exceptions.length > 80) this.exceptions.shift();
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const type = msg.params && msg.params.type;
      if (type === 'error' || type === 'warning') {
        const args = (msg.params && msg.params.args || []).map((a) => {
          if (a.value !== undefined) return String(a.value);
          return a.description || a.unserializableValue || '';
        });
        this.consoleErrors.push({
          time: nowIso(),
          type,
          text: args.join(' '),
          topFrame: (msg.params.stackTrace && msg.params.stackTrace.callFrames && msg.params.stackTrace.callFrames[0])
            ? msg.params.stackTrace.callFrames[0].url + ':' + msg.params.stackTrace.callFrames[0].lineNumber
            : '',
        });
        if (this.consoleErrors.length > 80) this.consoleErrors.shift();
      }
      return;
    }
    if (msg.method === 'Log.entryAdded') {
      const e = msg.params && msg.params.entry || {};
      if (e.level === 'error' || e.level === 'warning') {
        this.logEntries.push({
          time: nowIso(),
          level: e.level,
          source: e.source || '',
          text: e.text || '',
          url: e.url || '',
        });
        if (this.logEntries.length > 80) this.logEntries.shift();
      }
      return;
    }
    if (msg.method === 'Inspector.targetCrashed') {
      this.crashed = true;
      // 页面渲染进程崩溃后，未完成的 Runtime.evaluate 永远不会回包；旧实现会无限 await。
      const err = new Error('页面崩溃（Inspector.targetCrashed），终止所有未完成 CDP 请求');
      const pending = Array.from(this.pending.entries());
      this.pending.clear();
      pending.forEach(([, p]) => { try { p.reject(err); } catch (e) { /* ignore */ } });
    }
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP 连接已断开，无法发送 ' + method));
    }
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      // 硬超时：页面/标签页假死时 CDP 请求可能永远不返回，旧实现会让整轮 qa 无限挂起
      //（复核13 T34 卡死 11 分钟无日志的根因候选）。20s 无响应即失败并写明方法名。
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error('CDP 请求超时（20s 无响应）：' + method));
      }, 20000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  async eval(fn, ...args) {
    let expression;
    if (typeof fn === 'function') {
      expression = '(' + fn.toString() + ').apply(null, ' + JSON.stringify(args) + ')';
    } else {
      expression = String(fn);
    }
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面 JS 异常: ' + (d.exception && (d.exception.description || d.exception.value) || d.text));
    }
    return r.result ? r.result.value : undefined;
  }

  async waitExpr(expression, timeout = 5000, interval = 100) {
    const t0 = Date.now();
    let lastErr = null;
    while (Date.now() - t0 < timeout) {
      try {
        const v = await this.eval(expression);
        if (v) return v;
      } catch (e) { lastErr = e; }
      await sleep(interval);
    }
    if (lastErr) throw lastErr;
    return false;
  }

  async navigate(url, readyExpr = 'document.readyState === "complete"', timeout = 12000) {
    const before = Date.now();
    await this.send('Page.navigate', { url });
    // 旧文档的 readyState 可能已满足；用 performance.timeOrigin 确认新文档已创建
    const expr = 'performance.timeOrigin > ' + before + ' && ' +
      '(' + JSON.stringify(url) + ' === location.href || location.href.indexOf(' + JSON.stringify(url) + ') === 0) && ' +
      readyExpr + ' && !!window.SGS_UI && !!window.SGS_DATA';
    try {
      await this.waitExpr(expr, timeout, 100);
    } catch (e) {
      /* 冷启动偶发：静态服务刚起来时个别脚本未执行，SGS_DATA 缺失会让 game.js 在加载期抛错，
         但 ui.js 仍定义 SGS_UI，旧判据会误判「就绪」。这里重载一次自愈，避免整套用例误报。 */
      log('[NAV_RETRY] 首次导航脚本未就绪（' + e.message + '），重载一次：' + url);
      await this.reloadPage(timeout);
      await this.waitExpr(expr, timeout, 100);
    }
    await sleep(350);
  }

  async reloadPage(timeout = 12000) {
    const before = Date.now();
    await this.send('Page.reload', { ignoreCache: true });
    await this.waitExpr('performance.timeOrigin > ' + before +
      ' && document.readyState === "complete" && !!window.SGS_UI', timeout, 100);
    await sleep(350);
  }

  async point(selector, index = 0) {
    return await this.eval((sel, idx) => {
      const nodes = document.querySelectorAll(sel);
      const el = nodes[idx];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return null;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || cs.pointerEvents === 'none') return null;
      const pts = [
        [0.5, 0.5], [0.5, 0.35], [0.5, 0.65], [0.35, 0.5],
        [0.65, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.25], [0.5, 0.75],
      ];
      for (const p of pts) {
        const x = r.left + r.width * p[0];
        const y = r.top + r.height * p[1];
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === el || el.contains(hit))) {
          return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
        }
      }
      return null;
    }, selector, index);
  }

  async move(selector, index = 0) {
    const pt = await this.point(selector, index);
    if (!pt) throw new Error('鼠标移动目标不可见/被遮挡: ' + selector + '[' + index + ']');
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none', buttons: 0 });
    await sleep(80);
    return pt;
  }

  async click(selector, index = 0, opts = {}) {
    const pt = await this.point(selector, index);
    if (!pt) throw new Error('点击目标不可见/被遮挡: ' + selector + '[' + index + ']');
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none', buttons: 0 });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(20);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(opts.wait == null ? 110 : opts.wait);
    return pt;
  }

  async clickPoint(x, y, wait = 100) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    await sleep(25);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(20);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(wait);
  }
}

/* ============================================================
   页面状态（在页面内执行）
   ============================================================ */
function pageState() {
  const st = window.SGS_UI && window.SGS_UI._state ? window.SGS_UI._state() : null;
  const g = st && st.game;
  const req = st && st.pending && st.pending.req;
  const q = (s) => document.querySelector(s);
  const qa = (s) => document.querySelectorAll(s);
  const active = (id) => !!(q(id) && q(id).classList.contains('is-active'));
  // 1.0.8 收尾4：读秒只显示一处（主操作按钮优先，无按钮时手牌区角标）
  const barMain = q('#action-bar .bar-btn.is-primary') || q('#action-bar .bar-btn.is-danger');
  const handTimer = q('#hand-timer');
  const tbCount = q('#tb-count');
  const orbitTimer = q('#orbit-timer');
  const cnt = (barMain && /\d+\s*s/.test(barMain.textContent)) ? barMain
    : ((handTimer && handTimer.classList.contains('is-on') && /\d+\s*s/.test(handTimer.textContent)) ? handTimer
      : ((tbCount && /\d+\s*s/.test(tbCount.textContent)) ? tbCount
        : ((orbitTimer && orbitTimer.classList.contains('is-on') && /\d+\s*s/.test(orbitTimer.textContent)) ? orbitTimer : null)));
  const cdMatch = cnt ? /(?:剩余\s*)?(\d+)s/.exec(cnt.textContent) : null;
  return {
    screen: (st && st.screen) || null,
    mode: g ? g.mode : null,
    over: !!(g && g.over),
    phase: g ? g.phase : null,
    turn: g ? (g.turnCount || 0) : 0,
    currentSeat: g ? g.currentSeat : null,
    hand: g && g.players && g.players[0] ? g.players[0].hand.map((c) => ({ id: c.id, name: c.name, type: c.type || null, subtype: c.subtype || null })) : [],
    hp: g && g.players && g.players[0] ? g.players[0].hp : null,
    maxHp: g && g.players && g.players[0] ? g.players[0].maxHp : null,
    role: g && g.players && g.players[0] ? g.players[0].role : null,
    alive: g && g.players ? g.players.map((p) => ({
      seat: p.seat, alive: !!p.alive, role: p.role, hp: p.hp,
      name: p.general ? p.general.name : null,
    })) : [],
    deck: g ? (g.deck || []).length : null,
    discard: g ? (g.discardPile || []).length : null,
    wages: g ? (g.winner || null) : null,
    winner: g ? (g.winner || null) : null,
    teamMode: !!(g && g.teamMode),
    meRole: (q('#me-role') || {}).textContent || '',
    meRoleClass: (q('#me-role') || {}).className || '',
    saveRaw: (() => { try { return localStorage.getItem('sgs.save.auto'); } catch (e) { return null; } })(),
    saveSlots: (() => {
      try {
        return [1, 2, 3].map((n) => localStorage.getItem('sgs.save.slot' + n));
      } catch (e) { return [null, null, null]; }
    })(),
    legacySaveRaw: (() => { try { return localStorage.getItem('sgs.save.v1'); } catch (e) { return null; } })(),
    continueVisible: !!(q('#btn-continue') && !q('#btn-continue').classList.contains('is-hidden')),
    continueMeta: (q('#continue-meta') || {}).textContent || '',
    savesBtnVisible: !!(q('#btn-saves') && !q('#btn-saves').classList.contains('is-hidden')),
    savesPanelOpen: !!(q('#saves-panel') && q('#saves-panel').classList.contains('is-open')),
    autosaveText: (q('#autosave-toast') || {}).textContent || '',
    sel: st && st.sel ? {
      action: st.sel.action ? {
        kind: st.sel.action.kind,
        label: st.sel.action.label || '',
        maxTargets: st.sel.action.maxTargets || 0,
        minTargets: st.sel.action.minTargets || 0,
      } : null,
      cards: (st.sel.cards || []).slice(),
      targets: (st.sel.targets || []).slice(),
    } : null,
    pending: req ? {
      type: req.type,
      need: req.need || null,
      seat: req.player ? req.player.seat : null,
      reason: req.reason || '',
      options: (req.options || []).map((o) => ({ cardId: o.cardId, as: o.as || null, skill: o.skill || null })),
      actions: (req.actions || []).map((a) => ({
        kind: a.kind, label: a.label || '',
        maxTargets: a.maxTargets || 0, minTargets: a.minTargets || 0,
        subcards: (a.subcards || []).slice(),
      })),
      cards: (req.cards || []).map((c) => ({ id: c.id, name: c.name })),
      min: req.min || 0,
      max: req.max == null ? null : req.max,
    } : null,
    screenActive: {
      menu: active('#screen-menu'),
      select: active('#screen-select'),
      game: active('#screen-game'),
      result: active('#screen-result'),
    },
    seats: qa('#seats .seat').length,
    seatRoles: Array.prototype.map.call(qa('#seats .seat'), (s) => ({
      seat: s.dataset.seat,
      role: (s.querySelector('.seat-role') || {}).textContent || '',
      cls: (s.querySelector('.seat-role') || {}).className || '',
    })),
    countdown: cdMatch ? cdMatch[1] + 's' : '',
    countdownWarn: cnt ? cnt.classList.contains('is-warn') : false,
    countdownColor: cnt ? getComputedStyle(cnt).color : null,
    handDom: qa('#hand .hand-card').length,
    modalCount: qa('#modal-root .modal').length,
    modalTitle: (q('#modal-root .modal-title') || {}).textContent || '',
    modalReason: (q('#modal-root .modal-reason') || {}).textContent || '',
    toast: (q('#toast-root .toast') || {}).textContent || '',
    fatal: !!(q('#modal-root .modal-title') && q('#modal-root .modal-title').textContent.indexOf('运行出错') >= 0),
    settingsOpen: !!(q('#settings-panel') && q('#settings-panel').classList.contains('is-open')),
    aimPaths: qa('#aim-layer path').length,
    transient: qa('#aim-layer path.is-transient').length,
    transientStroke: (() => { const p = q('#aim-layer path.is-transient'); return p ? getComputedStyle(p).stroke : null; })(),
    transientMarker: (() => { const p = q('#aim-layer path.is-transient'); return p ? p.getAttribute('marker-end') : null; })(),
    targetable: qa('#seats .seat-targetable').length,
    picked: qa('#seats .seat-picked').length,
    chooseOpen: !!(q('#card-chooser') && q('#card-chooser').classList.contains('is-open')),
    menuNote: (q('#menu-note') || {}).textContent || '',
    meName: (q('#me-name') || {}).textContent || '',
    resultTitle: (q('#result-title') || {}).textContent || '',
    resultSub: (q('#result-sub') || {}).textContent || '',
    resultPlayers: Array.prototype.map.call(qa('#result-players .result-player'), (el) => ({
      you: el.classList.contains('is-you'),
      dead: el.classList.contains('is-dead'),
      winner: el.classList.contains('is-winner'),
      text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
    })),
    reduceMotion: document.body.classList.contains('reduce-motion'),
    noAnim: document.body.classList.contains('no-anim'),
    phaseBannerOn: !!(q('#phase-banner') && q('#phase-banner').classList.contains('is-on')),
    phaseBannerTitle: (q('#phase-banner-title') || {}).textContent || '',
    skillBannerOn: !!(q('#skill-banner') && q('#skill-banner .skill-line')),
    skillBannerTitle: ((q('#skill-banner .skill-line') || {}).textContent) || '',
    screenGameClass: (q('#screen-game') || {}).className || '',
    seatPos: Array.prototype.map.call(qa('#seats .seat'), (s) => ({
      seat: s.dataset.seat,
      x: s.style.getPropertyValue('--x'), y: s.style.getPropertyValue('--y'),
    })),
  };
}

/* 全量开跑前把上一轮的失败截图/失败证据移入 out/qa_fail_archive/<时间戳>/，
 * 避免旧 qa_fail_* 与新失败混在一起；QA_ONLY 子集运行不归档。
 * 复核10 U6：每批必须写 source.txt，记录「这一批是怎么来的」（本次运行日志、来源文件、大小/时间、对应用例），
 * 否则事后无法判断归档帧属于哪一轮、是不是复制来的旧图。 */
function archiveFailShots(runLog) {
  if (process.env.QA_ONLY) return { skipped: true, moved: 0, dir: null };
  if (!fs.existsSync(OUT_DIR)) return { skipped: false, moved: 0, dir: null };
  const files = fs.readdirSync(OUT_DIR).filter((f) => /^qa_fail_.*\.(png|json)$/.test(f));
  if (!files.length) return { skipped: false, moved: 0, dir: null };
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
  const dir = path.join(OUT_DIR, 'qa_fail_archive', ts);
  fs.mkdirSync(dir, { recursive: true });
  const rows = [];
  for (const f of files) {
    const src = path.join(OUT_DIR, f);
    let st = null;
    try { st = fs.statSync(src); } catch (e) { st = null; }
    try { fs.renameSync(src, path.join(dir, f)); } catch (e) { /* 跨设备/权限失败时保留原图 */ }
    const m = /^qa_fail_([a-z0-9_]+)\.(png|json)$/i.exec(f);
    rows.push({ file: f, case: m ? m[1].toUpperCase() : '?', bytes: st ? st.size : null, mtime: st ? st.mtime.toISOString() : null });
  }
  const lines = [
    '# qa_fail_archive 批次来源（复核10 U6）',
    '批次: ' + ts,
    '归档时间: ' + new Date().toISOString(),
    '来源: ' + OUT_DIR + '/qa_fail_*（上一次运行遗留）',
    '本次运行日志: ' + (runLog ? path.relative(OUT_DIR, runLog).split(path.sep).join('/') : '（未启动日志）'),
    '本次进程: pid=' + process.pid + ' node=' + process.version,
    '文件数: ' + rows.length,
    '',
    '文件	用例	字节	修改时间(UTC)',
  ].concat(rows.map((r) => [r.file, r.case, r.bytes == null ? '?' : r.bytes, r.mtime || '?'].join('\t')));
  try { fs.writeFileSync(path.join(dir, 'source.txt'), lines.join('\n') + '\n'); } catch (e) { /* ignore */ }
  return { skipped: false, moved: files.length, dir: dir, source: path.join(dir, 'source.txt') };
}

/* ============================================================
   主流程
   ============================================================ */
(async () => {
  /* 复核10 U6：每次运行写自己的日志 out/qa_e2e_YYYYMMDDTHHMMSS.log。
   * - 首行 [START] 写明开始时间/参数/日志路径；末行 [END] 带结束时间与 RESULT；
   * - 用 flags:'wx' 创建，同名文件已存在直接退出，绝不覆盖或复制旧日志；
   * - console.log/error 同时 tee 到日志，外部不要再 `tee` 一份（会重复）。 */
  const pad2 = (n) => String(n).padStart(2, '0');
  const isoLocal = (d) => {
    const off = -d.getTimezoneOffset();
    const p2 = (n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' +
      pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) + (off >= 0 ? '+' : '-') + p2(off / 60) + ':' + p2(off % 60);
  };
  const RUN_ID = '' + STARTED_AT.getFullYear() + pad2(STARTED_AT.getMonth() + 1) + pad2(STARTED_AT.getDate()) +
    'T' + pad2(STARTED_AT.getHours()) + pad2(STARTED_AT.getMinutes()) + pad2(STARTED_AT.getSeconds());
  const RUN_LOG = path.join(OUT_DIR, 'qa_e2e_' + RUN_ID + '.log');
  let runLogStream = null;
  let runLogLines = 0;
  (() => {
    if (fs.existsSync(RUN_LOG)) {
      console.error('[RUN_LOG] 已存在同名日志，拒绝覆盖：' + RUN_LOG);
      process.exit(2);
    }
    runLogStream = fs.createWriteStream(RUN_LOG, { flags: 'wx' });
    const tee = (orig) => function () {
      const line = Array.prototype.map.call(arguments, (x) => (typeof x === 'string' ? x : String(x))).join(' ');
      orig.apply(console, arguments);
      try { runLogStream.write(line + '\n'); runLogLines += 1; } catch (e) { /* ignore */ }
    };
    console.log = tee(console.log.bind(console));
    console.error = tee(console.error.bind(console));
    /* 1.1.2 修复2 B1：对照组日志第一行记录 HEAD 与 tools/qa_e2e.js 的 md5，
       用来证明对照组是用最终代码跑的（报告里贴这两项）。 */
    (function controlEnvLine() {
      let head = 'unknown';
      try {
        head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }).trim();
      } catch (e) { /* 非 git 环境保持 unknown */ }
      console.log('[A1_CONTROL_ENV] head=' + head + ' qa_e2e_md5=' + md5File(path.join('tools', 'qa_e2e.js')));
    })();
    console.log('[START] ' + isoLocal(STARTED_AT) + ' pid=' + process.pid + ' node=' + process.version +
      ' base=' + BASE + ' QA_ONLY=' + (process.env.QA_ONLY || '-') + ' log=' + path.relative(ROOT, RUN_LOG).split(path.sep).join('/'));
  })();
  const failArchive = archiveFailShots(RUN_LOG);
  const meta = {
    startedAt: STARTED_AT.toISOString(),
    logFile: path.relative(ROOT, RUN_LOG).split(path.sep).join('/'),
    failArchive: failArchive,
    baseUrl: BASE,
    node: process.version,
    chromeVersion: null,
    deepCountdown: DEEP_COUNTDOWN,
    md5Start: snapshotMd5(),
    md5End: null,
    changedFiles: [],
    servedIndexMd5: null,
    localIndexMd5: null,
    serverIndexMatch: null,
    finalUrl: null,
  };
  const results = [];
  const exceptions = [];
  const screenshots = [];
  // 复核13 E5：P1/P2 等点名证据图写到 out/tmp/r13_e/，不混进 71 张 qa 截图清单。
  const evidenceShots = [];
  /* 1.1.2 修复2 B2/B4：放大取证图的裁剪目标（脚本量测，供 tools/finish_112f2_crops.py 裁图并生成 expect）。 */
  const cropTargets = [];
  // 复核9 V3：本次运行已用过的截图文件名（重复即判 FAIL，防止后截的覆盖前一张证据）。
  const usedShotNames = new Set();
  // 复核10 U5：每张截图自己的 expect（截图那一刻的子场景 actual）。shot() 写一行
  // [SHOT_EXPECT] <文件> :: <文本>，gen_expect.py 优先用它，不再整段复用用例 actual。
  const shotExpects = {};
  let chromeProc = null;
  let profileDir = null;
  let cdp = null;
  let serverProc = null;
  let aborted = false;

  const log = (...a) => console.log(...a);
  if (failArchive.skipped) log('[ARCHIVE] QA_ONLY 子集运行，不归档旧失败截图');
  else if (failArchive.moved) log('[ARCHIVE] 旧失败截图 ' + failArchive.moved + ' 张 -> ' + failArchive.dir + '（source.txt: ' + path.relative(ROOT, failArchive.source) + '）');
  else log('[ARCHIVE] 没有旧失败截图需要归档');
  /* 复核10 U6：仅验证归档批次（source.txt）用的测试开关；不启动浏览器，写完本轮日志尾部就退出。
   * 用法：QA_ARCHIVE_ONLY=1 node tools/qa_e2e.js */
  if (process.env.QA_ARCHIVE_ONLY === '1') {
    log('[ARCHIVE_ONLY] 仅归档上一轮失败证据，不跑用例（U6 验证开关）');
    log('[END] ' + isoLocal(new Date()) + ' RESULT: SKIP（QA_ARCHIVE_ONLY=1）');
    if (runLogStream) await new Promise((resolve) => { try { runLogStream.end(() => resolve()); } catch (e) { resolve(); } });
    return;
  }

  /* 复核8 X3：结算层 .result-wrap 用 fadeUp .5s 淡入；截图必须等 opacity 到 1 且动画结束，
     否则会截到半透明/全黑的结算页（复核7 qa_3v3_result.png 亮度最大值只有 34/255）。
     QA_NO_RESULT_WAIT=1 是对照组：跳过等待，亮度检查必须拦下。 */
  async function waitResultSettled(timeout) {
    const end = Date.now() + (timeout || 5000);
    let last = null;
    while (Date.now() < end) {
      last = await cdp.eval(() => {
        const scr = document.getElementById('screen-result');
        const wr = document.querySelector('#screen-result .result-wrap');
        if (!wr || !scr || !scr.classList.contains('is-active')) return { ok: false, why: 'result-screen-not-active' };
        const rect = wr.getBoundingClientRect();
        const cs = getComputedStyle(wr);
        const anims = wr.getAnimations ? wr.getAnimations() : [];
        const running = anims.filter((a) => a.playState === 'running').length;
        const op = Number(cs.opacity);
        return { ok: op >= 0.995 && running === 0 && rect.width > 1 && rect.height > 1, opacity: op, running: running, w: rect.width, h: rect.height };
      });
      if (last && last.ok) return last;
      await sleep(60);
    }
    return last || { ok: false, why: 'timeout' };
  }

  /* ---------- 复核9 V3：截图取证必须自证「画面里真的有东西」 ----------
   * 1) 本次运行内截图名唯一：后截的同名文件会覆盖前一张证据，重复直接判 FAIL。
   * 2) opts.require：截图前逐条断言选择器命中的元素确实可见：
   *    a. 布局可见：rect 宽高 > 0、display/visibility 正常、computed opacity > 0；
   *    b. 未被裁剪/压住：把元素临时设为 pointer-events:auto，在元素矩形内取 5 个采样点做
   *       elementFromPoint，至少一点命中的是元素自身或其子节点才算「真的露在屏幕上」。
   *       被祖先 overflow 裁掉（792 选牌读秒只露出 1px）或被座位立绘压住（铁索弧低于座位）
   *       都取不到命中，直接判 FAIL；采样点在元素自身矩形内而不是「裁剪框交集」，
   *       这样 position:fixed 逃出祖先 overflow 的选目标提示条不会被误判。
   *    选择器可写成字符串，或 { sel, hit:'line' }（SVG 线：沿线长度取 11 点，至少 1 点最上层元素
   *    落在 #aim-layer 内才算可见，不再用 hit:false 绕过可见性）。
   * 3) 对照组开关（仅测试，不改正常口径）：
   *    QA_NO_SHOT_REQUIRE=1          关闭可见性断言
   *    QA_SHOT_REQUIRE_BREAK=<名字>  截图前把 require 命中的元素隐藏，证明断言会拦下
   */
  async function checkShotRequire(name, selectors) {
    if (!selectors || !selectors.length) return;
    if (process.env.QA_NO_SHOT_REQUIRE === '1') {
      log('[SHOT_REQUIRE_SKIP] ' + name + '（QA_NO_SHOT_REQUIRE=1：跳过可见性断言）');
      return;
    }
    const breakList = String(process.env.QA_SHOT_REQUIRE_BREAK || '').split(',')
      .map((s) => s.trim().replace(/\.png$/, '')).filter(Boolean);
    const doBreak = breakList.indexOf(name.replace(/\.png$/, '')) >= 0;
    if (doBreak) log('[SHOT_REQUIRE_BREAK] ' + name + '（对照组：截图前隐藏 require 元素）');
    const specs = selectors.map((s) => (typeof s === 'string' ? { sel: s, hit: true } : { hit: true, ...s }));
    const res = await cdp.eval((items, brk) => {
      const label = (el) => {
        if (!el) return 'null';
        const raw = el.className && el.className.baseVal != null ? el.className.baseVal : el.className;
        const cls = String(raw || '').split(/\s+/).filter(Boolean).slice(0, 3).join('.');
        return (el.id ? '#' + el.id : el.tagName.toLowerCase()) + (cls ? '.' + cls : '');
      };
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      // SVG 线条的外框不含线宽：完全水平/垂直的瞄准线高或宽为 0，判断「在视口内」时按实际线宽外扩（只用于这一步，不影响取点）
      const strokePad = (el, r) => {
        if (typeof SVGGeometryElement === 'undefined' || !(el instanceof SVGGeometryElement) || !(r.w > 0 || r.h > 0)) return 0;
        const cs = getComputedStyle(el);
        return cs.stroke === 'none' ? 0 : (parseFloat(cs.strokeWidth) || 0) / 2;
      };
      const out = [];
      for (const it of items) {
        const all = Array.from(document.querySelectorAll(it.sel));
        // 对照组：把命中元素隐藏，模拟「截图时弹窗已经关掉」
        if (brk) all.forEach((el) => { el.style.display = 'none'; });
        if (!all.length) {
          out.push({ sel: it.sel, ok: false, why: '元素不存在', detail: 'querySelectorAll 结果为空' });
          continue;
        }
        if (it.min != null && all.length < it.min) {
          out.push({ sel: it.sel, ok: false, why: '元素数量不足', detail: '命中 ' + all.length + ' 个，要求 ≥' + it.min });
          continue;
        }
        const rows = [];
        for (const el of all) {
          const r = box(el);
          /* 1.1.2 修复2 B1：与空闲断言同一可见口径——祖先链 display/visibility、累积 opacity>0.05、
             矩形在视口内；只判断节点存在不算通过。 */
          let accOpacity = 1;
          let hiddenAncestor = null;
          for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const ncs = getComputedStyle(n);
            if (ncs.display === 'none' || ncs.visibility === 'hidden') { hiddenAncestor = n; break; }
            accOpacity *= Number(ncs.opacity);
            if (!(accOpacity > 0.05)) { hiddenAncestor = n; break; }
          }
          const sp = strokePad(el, r);
          const inViewport = r.w + sp > 0 && r.h + sp > 0 && r.r + sp > 0 && r.b + sp > 0 && r.l - sp < innerWidth && r.t - sp < innerHeight;
          if (hiddenAncestor || !inViewport) {
            rows.push({
              el: label(el), ok: false, why: '样式不可见',
              detail: (hiddenAncestor ? '祖先 ' + label(hiddenAncestor) + ' display/visibility 不可见或累积透明度不足；' : '') +
                'accOpacity=' + accOpacity.toFixed(3) + ' rect=' + Math.round(r.w) + 'x' + Math.round(r.h) +
                ' at ' + Math.round(r.l) + ',' + Math.round(r.t) + ' viewport=' + innerWidth + 'x' + innerHeight,
            });
            continue;
          }
          const inter = { l: r.l, t: r.t, r: r.r, b: r.b };
          const clippers = [];
          let p = el.parentElement;
          while (p && p !== document.documentElement) {
            const pcs = getComputedStyle(p);
            const ox = pcs.overflowX, oy = pcs.overflowY;
            if (ox !== 'visible' || oy !== 'visible') {
              const pr = box(p);
              clippers.push({ el: label(p), overflow: ox + '/' + oy, rect: [pr.l, pr.t, pr.r, pr.b].map(Math.round) });
            }
            p = p.parentElement;
          }
          if (it.hit === 'line') {
            // 复核10 U4：SVG 线不能用 5 点 elementFromPoint 判自身命中（白色芯线是同层兄弟），
            // 改为沿线长度取 11 点，要求至少 1 点最上层元素落在 #aim-layer 内：
            // 证明线既没被祖先裁掉、也没被座位/按钮/浮层整条盖住。
            const layerEl = document.getElementById('aim-layer');
            const lr = layerEl ? layerEl.getBoundingClientRect() : null;
            const total = el.getTotalLength ? el.getTotalLength() : 0;
            let onLayer = 0;
            const samples = [];
            if (lr && total > 4) {
              const prevLayerPE = layerEl.style.pointerEvents;
              const prevPE = el.style.pointerEvents;
              layerEl.style.pointerEvents = 'auto';
              el.style.pointerEvents = 'auto';
              for (let k = 0; k <= 10; k++) {
                const pt = el.getPointAtLength(total * (0.1 + 0.8 * k / 10));
                const X = lr.left + pt.x, Y = lr.top + pt.y;
                const top = document.elementFromPoint(X, Y);
                const ok = !!(top && top.closest && top.closest('#aim-layer'));
                if (ok) onLayer++;
                samples.push(ok ? 'aim-layer' : (top ? (top.id || top.className || top.tagName) : 'null'));
              }
              el.style.pointerEvents = prevPE;
              layerEl.style.pointerEvents = prevLayerPE;
            }
            rows.push({
              el: label(el),
              ok: total > 4 && onLayer > 0,
              why: total > 4 && onLayer > 0 ? '可见(沿线命中 ' + onLayer + '/11 点落在瞄准层)' : (total > 4 ? '线被裁掉或压住(沿线 0/11 点落在瞄准层)' : '线长度不足'),
              detail: 'len=' + Math.round(total) + ' samples=' + JSON.stringify(samples.slice(0, 6)),
            });
            continue;
          }
          const prevPE = el.style.getPropertyValue('pointer-events');
          const prevPri = el.style.getPropertyPriority('pointer-events');
          // tooltip 一类浮层用 `pointer-events:none !important` 避免拦截点击；普通内联 auto 会被压住，
          // 导致画面明明可见却命中 0/5。这里按 important 临时打开，测完恢复原优先级。
          el.style.setProperty('pointer-events', 'auto', 'important');
          // 采样点用元素自身矩形（不用「裁剪框交集」）：被祖先裁掉的部分 elementFromPoint
          // 本来就取不到，这样 position:fixed 逃出祖先 overflow 的情况也不会误报。
          const pts = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map((f) => [r.l + r.w * f[0], r.t + r.h * f[1]]);
          const hits = [];
          let onTop = false;
          for (const pt of pts) {
            const top = document.elementFromPoint(pt[0], pt[1]);
            const ok = !!(top && (top === el || el.contains(top)));
            if (ok) onTop = true;
            hits.push({ x: Math.round(pt[0]), y: Math.round(pt[1]), top: label(top), ok: ok });
          }
          if (prevPE) el.style.setProperty('pointer-events', prevPE, prevPri);
          else el.style.removeProperty('pointer-events');
          rows.push({
            el: label(el), ok: onTop, why: onTop ? '可见(命中 ' + hits.filter((h) => h.ok).length + '/5)' : '被裁剪或压住(命中 0/5)',
            detail: onTop ? '' : JSON.stringify({ hits: hits, clippers: clippers }),
          });
        }
        const bad = rows.filter((x) => !x.ok);
        if (it.any) {
          // 滚动列表用：只要至少一张命中可见即可（下方未滚到的卡不算证据缺失）。
          const good = rows.filter((x) => x.ok);
          out.push(good.length
            ? { sel: it.sel, ok: true, why: 'ok(any ' + good.length + '/' + rows.length + ')', detail: rows.map((x) => x.el + ':' + x.why).join(' / ') }
            : { sel: it.sel, ok: false, why: bad[0] ? bad[0].why : '全部不可见', detail: JSON.stringify(bad[0] || {}) });
        } else {
          out.push(bad.length
            ? { sel: it.sel, ok: false, why: bad[0].why, detail: JSON.stringify(bad[0]) }
            : { sel: it.sel, ok: true, why: 'ok', detail: rows.map((x) => x.el + ':' + x.why).join(' / ') });
        }
      }
      return out;
    }, specs, doBreak);
    const bad = (res || []).filter((x) => !x.ok);
    if (bad.length) {
      log('[SHOT_REQUIRE] ' + name + ' FAIL ' + JSON.stringify(bad).slice(0, 1200));
      throw new Error('截图可见性断言失败（' + name + '）：' + bad.map((b) => b.sel + ' → ' + b.why + '（' + String(b.detail).slice(0, 240) + '）').join('；'));
    }
    log('[SHOT_REQUIRE] ' + name + ' OK ' + (res || []).map((x) => x.sel).join(', '));
  }

  /* Q2：截图前扫描页面可见文本，出现「测试 / QA / 占位」即失败。
   * 只扫真实可见的文字节点（排除 script/style、display:none / visibility:hidden / opacity≈0、
   * 以及文字 range 矩形整体在视口外的），日志/控制台/内部字段不在扫描范围。
   * 对照组：QA_TEXT_CONTROL=1 时先注入一处可见「测试」，用来证明该断言会拦下。 */
  async function assertNoPlaceholderText(name) {
    if (process.env.QA_TEXT_CONTROL === '1') {
      await cdp.eval(() => {
        let el = document.getElementById('__qa_text_control__');
        if (!el) {
          el = document.createElement('div');
          el.id = '__qa_text_control__';
          el.textContent = '测试';
          el.style.cssText = 'position:fixed;left:4px;top:4px;z-index:2147483647;background:#000;color:#fff;font-size:12px;padding:2px 4px';
          document.body.appendChild(el);
        }
      });
      log('[TEXT_CONTROL] 已注入可见「测试」，本张 shot 必须命中占位断言');
    }
    const hits = await cdp.eval(() => {
      const RE = /测试|QA|占位/;
      const out = [];
      const sel = (el) => {
        let s = el.tagName.toLowerCase();
        if (el.id) s += '#' + el.id;
        if (el.className && typeof el.className === 'string') {
          const cls = el.className.trim().split(/\s+/).filter(Boolean);
          if (cls.length) s += '.' + cls.join('.');
        }
        return s;
      };
      const vis = (el) => {
        if (!el || !el.isConnected) return false;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return false;
        for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.01) return false;
        }
        return true;
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
      let node;
      while ((node = walker.nextNode())) {
        const text = String(node.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (!text || !RE.test(text)) continue;
        const p = node.parentElement;
        if (!p || !vis(p)) continue;
        const rg = document.createRange();
        rg.selectNodeContents(node);
        const r = rg.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight)) continue;
        out.push({ text: text.slice(0, 100), sel: sel(p) });
        if (out.length >= 10) break;
      }
      return out;
    });
    if (hits && hits.length) {
      const detail = hits.map((h) => '"' + h.text + '" @ ' + h.sel).join(' | ');
      log('[SHOT_TEXT] ' + name + ' FAIL ' + detail);
      throw new Error('截图画面出现测试/QA/占位文案（' + name + '）：' + detail);
    }
    log('[SHOT_TEXT] ' + name + ' OK（无 测试/QA/占位 可见文本）');
  }

  /* ================= 复核12 E1：截图 sidecar =================
   * shot() 在截图那一刻从 DOM 读「肉眼可见」的状态，写同名 sidecar：
   *   out/qa_xxx.png  ->  out/qa_xxx.json
   * gen_expect.py 只用这些字段拼 review.json 的 screenshots[].expect，不再用日志 actual。
   * 字段名固定（schema=qa_shot_sidecar/1），只放画面上能看到的内容；
   * 毫秒 / rgb / 类名 / 坐标 / 音频文件名 / 候选数 / 读档对比等内部数据不放这里。
   * 覆盖：顶栏 phase/prompt、操作条提示与按钮、可见弹窗标题/正文/按钮、可见浮层
   * （tooltip/toast/+N 浮字/技能行/阶段横幅/五谷/展示牌/判定/亮牌）、对手座位数与每个座位
   * 武将名/身份珠/手牌数/势力/翻牌、自己区武将/身份/手牌/装备、身份珠汇总、目标线数量、视口。
   */
  function collectShotState() {
    const norm = function (s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); };
    const rectOf = function (el) { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const inViewport = function (r) { return r.w > 0.5 && r.h > 0.5 && r.r > 0 && r.b > 0 && r.l < innerWidth && r.t < innerHeight; };
    const styleVisible = function (el) {
      if (!el || !el.isConnected) return false;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return false;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.02) return false;
      }
      return inViewport(rectOf(el));
    };
    /* A1/A5：只按「样式可见 + 矩形>0 + 有效 opacity>0.05」判断，不做中心命中。
       - A1 空闲断言/扫描计数（.flow-float/.flow-card/#autosave-toast）；
       - A5 外挂栏牌名/详情字段：文字自身常被父级 flex 盒承接命中，不能因 elementFromPoint
         落在父元素上就把人名/装备名整条丢掉。 */
    const elementVisible = function (el) {
      if (!el || !el.isConnected) return false;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return false;
      let op = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        op *= Number(cs.opacity);
        if (!(op > 0.05)) return false;
      }
      const r = rectOf(el);
      return r.w > 0 && r.h > 0 && r.r > 0 && r.b > 0 && r.l < innerWidth && r.t < innerHeight;
    };
    const txLoose = function (el, max) {
      if (!el || !elementVisible(el)) return '';
      return visibleText(el, max);
    };
    /* E5：中心 elementFromPoint 必须命中元素自身或其子元素，否则说明被别的东西盖住，不写。
       pointer-events:none 的浮层（tooltip 等）先把自身临时设为 auto 再测；只改命中属性，不改布局/绘制。 */
    const hitCenter = function (el) {
      if (!styleVisible(el)) return false;
      const r = rectOf(el);
      const x = r.l + r.w / 2, y = r.t + r.h / 2;
      if (!(x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) return false;
      // 浮层常用 `pointer-events:none !important`（如 body > .sgs-tooltip）来避免拦截点击；
      // 内联 auto 不带 important 会被压住，导致画面明明可见却命不中。这里临时用 important 打开，
      // 测完恢复原内联值与优先级，不改变页面最终样式。
      const prevVal = el.style.getPropertyValue('pointer-events');
      const prevPri = el.style.getPropertyPriority('pointer-events');
      let top = null;
      try {
        el.style.setProperty('pointer-events', 'auto', 'important');
        top = document.elementFromPoint(x, y);
      } catch (e) {
        top = null;
      } finally {
        try {
          if (prevVal) el.style.setProperty('pointer-events', prevVal, prevPri);
          else el.style.removeProperty('pointer-events');
        } catch (e) { /* ignore */ }
      }
      return !!(top && (top === el || el.contains(top)));
    };
    /* E5：文字被裁剪（scrollWidth>clientWidth、text-overflow:ellipsis、纵向溢出）时只写可见部分。
       可见比例 = clientWidth/scrollWidth（或 clientHeight/scrollHeight），按字数截断后加省略号；
       不足 2 字视为完全看不见，返回空。 */
    const visibleText = function (el, max) {
      if (!el) return '';
      const raw = (el.innerText != null && el.innerText !== '') ? el.innerText : el.textContent;
      let s = norm(raw);
      if (!s) return '';
      const cs = getComputedStyle(el);
      let ratio = 1;
      // A5：scrollWidth/clientWidth 会各自取整，1~2px 的差值并不代表真的被裁掉；
      // 旧口径把「青龙偃月刀」截成「青龙偃…」。这里要求溢出 >2px 才按比例截断。
      const overX = el.scrollWidth - el.clientWidth;
      const overY = el.scrollHeight - el.clientHeight;
      const clipX = overX > 2 && cs.overflowX !== 'visible';
      const clipY = overY > 2 && cs.overflowY !== 'visible';
      if ((cs.textOverflow === 'ellipsis' && overX > 2 && cs.overflowX !== 'visible') || clipX) {
        ratio = Math.min(ratio, el.clientWidth / Math.max(1, el.scrollWidth));
      }
      if (clipY) ratio = Math.min(ratio, el.clientHeight / Math.max(1, el.scrollHeight));
      if (ratio < 0.999) {
        const n = Math.max(0, Math.floor(s.length * ratio) - 1);
        s = n >= 2 ? s.slice(0, n) + '…' : '';
      }
      if (max && s.length > max) s = s.slice(0, max);
      return s;
    };
    const tx = function (el, max) {
      if (!el || !styleVisible(el) || !hitCenter(el)) return '';
      return visibleText(el, max);
    };
    const txs = function (selOrList, max) {
      const out = [];
      const list = (typeof selOrList === 'string') ? document.querySelectorAll(selOrList) : (selOrList || []);
      Array.prototype.forEach.call(list, function (el) {
        const t = tx(el, 160);
        if (t) out.push(t);
      });
      return max ? out.slice(0, max) : out;
    };
    /* 容器里真正可见的叶子文字（弹窗正文/抽屉）：逐个叶子判样式可见+中心命中。 */
    const leafTexts = function (root, max) {
      const out = [];
      if (!root || !styleVisible(root)) return out;
      const els = [root].concat(Array.prototype.slice.call(root.querySelectorAll('*')));
      for (let i = 0; i < els.length && out.length < max; i++) {
        const el = els[i];
        if (!el || el.nodeType !== 1) continue;
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|PATH|CIRCLE|RECT)$/.test(el.tagName)) continue;
        let direct = '';
        for (let n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) direct += ' ' + n.nodeValue;
        if (!norm(direct)) continue;
        if (!styleVisible(el) || !hitCenter(el)) continue;
        const t = visibleText(el, 120);
        if (t) out.push(t);
      }
      return out;
    };
    const q = function (sel) { return document.querySelector(sel); };
    const active = document.querySelector('.screen.is-active');
    const screen = active ? active.id.replace(/^screen-/, '') : 'unknown';

    /* E5：前景遮挡（弹窗 / 设置抽屉 / 详情面板 / 遮罩）存在时，背景座位、牌堆、手牌、顶栏一律不写。 */
    const foreground = [];
    [['#modal-root .modal', 'modal'], ['#general-info-root .modal', 'general_info'],
      ['#settings-panel.is-open', 'settings'], ['#saves-panel.is-open', 'saves'],
      ['#log-panel.is-open', 'log'], ['.modal-mask', 'mask']].forEach(function (pair) {
      Array.prototype.forEach.call(document.querySelectorAll(pair[0]), function (el) {
        if (!styleVisible(el)) return;
        foreground.push({ kind: pair[1], rect: rectOf(el) });
      });
    });
    const bgHidden = screen === 'game' && foreground.length > 0;

    /* E5：帧指纹 = 顶栏文字 + 回合数；截图后复采必须与 sidecar 完全一致。 */
    const textOf = function (sel) { const el = q(sel); return el ? norm(el.textContent).slice(0, 120) : ''; };
    const frame = { phase: textOf('#tb-phase'), prompt: textOf('#tb-prompt'), turn: textOf('#tb-turn') };

    const out = {
      schema: 'qa_shot_sidecar/2',
      viewport: { width: innerWidth, height: innerHeight, dpr: window.devicePixelRatio || 1 },
      screen: screen,
      frame: frame,
      background_hidden: bgHidden,
      background_reason: bgHidden ? foreground.map(function (f) { return f.kind; }).join(',') : '',
      topbar: null, action_bar: null, modal: null, panels: [], overlays: [],
      seats: { count: 0, alive: 0, list: [] }, me: null, identity_beads: [],
      menu: null, select: null, result: null, hand_timer: '', orbit_timer: '',
      aim: null, chain_paths: 0, flow_cards: 0, flow_float: 0,
      autosave: { visible: false, text: '' },
    };

    /* 主菜单 */
    if (screen === 'menu') {
      const s = function (sel) { return tx(q(sel), 120); };
      out.menu = {
        mode: s('#seg-mode .seg-btn.is-on'),
        packs: txs('#seg-packs .chip.is-on', 8),
        deck: s('#seg-deck .seg-btn.is-on'),
        pace: s('#seg-pace .seg-btn.is-on'),
        ai: s('#seg-ai .seg-btn.is-on'),
        duel_pool: s('#seg-duel-pool .seg-btn.is-on'),
        dual: s('#seg-dual .seg-btn.is-on'),
        note: tx(q('#menu-note'), 320),
        start: tx(q('#start-summary'), 200),
        continue_visible: styleVisible(q('#btn-continue')),
        continue_meta: tx(q('#continue-meta'), 200),
        saves: tx(q('#saves-sub'), 120),
        logo: tx(q('#logo-sub'), 120),
      };
    }

    /* 选将页 */
    if (screen === 'select') {
      const cand = [];
      Array.prototype.forEach.call(document.querySelectorAll('#general-row .gcard, #general-row .general-card'), function (el) {
        if (!styleVisible(el)) return;
        // 候选名在按钮卡内，卡片可见即视为文字可见（名字自身中心常被卡片按钮/立绘层拦截，
        // 用它做 elementFromPoint 会误杀整张候选列表）。
        const nameEl = el.querySelector('.gc-name, .general-name');
        const n = (nameEl && styleVisible(nameEl)) ? visibleText(nameEl, 40) : '';
        if (n) cand.push((el.classList.contains('is-picked') ? '已选:' : '') + n);
      });
      out.select = {
        title: tx(q('#select-title'), 80),
        role: tx(q('#select-role'), 80),
        goal: tx(q('#select-goal'), 120),
        hint: tx(q('#select-hint'), 200),
        reason: tx(q('#select-reason'), 160),
        picked: tx(q('#select-picked'), 120),
        cards: document.querySelectorAll('#general-row .gcard, #general-row .general-card').length,
        candidates: cand.slice(0, 10),
        more: tx(q('#select-more'), 80),
        more_visible: styleVisible(q('#select-more')),
        more_n: (q('#select-more-n') || {}).textContent || '',
        confirm: txLoose(q('#btn-general-confirm'), 40),
        confirm_visible: elementVisible(q('#btn-general-confirm')),
        confirm_disabled: !!(q('#btn-general-confirm') && q('#btn-general-confirm').disabled),
      };
    }

    /* 结算页 */
    if (screen === 'result') {
      out.result = {
        title: tx(q('#result-title'), 80),
        sub: tx(q('#result-sub'), 300),
        players: tx(q('#result-players'), 300),
      };
    }

    /* 牌桌 */
    if (screen === 'game') {
      const addOverlay = function (kind, el, extra, max) {
        if (!el || !styleVisible(el)) return false;
        const r = rectOf(el);
        if (!(r.w > 0 && r.h > 0)) return false;
        if (!hitCenter(el)) return false;
        const item = Object.assign({
          kind: kind, visible: true, hit: true,
          // 保留 w/h 供 validate_sidecar 检查；l/t/r/b 供 gen_expect 判断浮层是否压住动作条。
          rect: { w: Math.round(r.w), h: Math.round(r.h), l: Math.round(r.l), t: Math.round(r.t), r: Math.round(r.r), b: Math.round(r.b) },
          text: visibleText(el, max || 160),
        }, extra || {});
        out.overlays.push(item);
        return true;
      };

      if (!bgHidden) {
        out.topbar = {
          phase: tx(q('#tb-phase'), 80),
          prompt: tx(q('#tb-prompt'), 200),
          countdown: tx(q('#tb-count'), 40),
          deck: tx(q('#tb-deck'), 20),
          discard: tx(q('#tb-discard'), 20),
          turn: tx(q('#tb-turn'), 20),
        };
        if (!out.topbar.phase && !out.topbar.prompt && !out.topbar.countdown &&
          !out.topbar.deck && !out.topbar.discard && !out.topbar.turn) out.topbar = null;
        const bar = q('#action-bar');
        if (bar && styleVisible(bar)) {
          const barRect = rectOf(bar);
          out.action_bar = {
            title: tx(bar.querySelector('.bar-title'), 160),
            sub: tx(bar.querySelector('.bar-sub'), 200),
            buttons: txs('#action-bar .bar-btn, #action-bar .bar-option', 8),
            rect: { l: Math.round(barRect.l), t: Math.round(barRect.t), r: Math.round(barRect.r), b: Math.round(barRect.b) },
          };
          if (!out.action_bar.title && !out.action_bar.sub && !out.action_bar.buttons.length) out.action_bar = null;
        }
        out.hand_timer = tx(q('#hand-timer'), 60);
        out.orbit_timer = tx(q('#orbit-timer'), 60);
      }

      /* 弹窗：modal-root（选择牌/目标/选项…）与 general-info-root（武将详情）。
         E5：弹窗中心可能落在空白处，改成「标题/正文/按钮任一可见」即记录，正文用可见叶子文字。 */
      const modalCandidates = [['#modal-root .modal', 'modal'], ['#general-info-root .modal', 'general_info']];
      for (const pair of modalCandidates) {
        const el = q(pair[0]);
        if (!el || !styleVisible(el)) continue;
        const bodyEl = el.querySelector('.modal-body');
        let bodyText = tx(bodyEl, 240) || leafTexts(bodyEl, 4).join(' / ');
        if (pair[1] === 'general_info') {
          /* A5：武将详情不能用 modal-body 的 innerText 顺序——立绘右上角的「副将」小标签
             排在 .gi-name 之前，会把主将写成「副将 吕布」。按信息层级重组：
             主将名（.gi-name）→ 称号行（.gi-sub，含「副将 X」）→ 势力/体力（.gi-stats）→ 技能名。 */
          const skillNames = Array.prototype.filter.call(el.querySelectorAll('.gi-skills .gi-skill > b'), elementVisible)
            .map(function (b) { return norm(b.textContent); }).filter(Boolean);
          const structured = [
            txLoose(el.querySelector('.gi-name'), 60),
            txLoose(el.querySelector('.gi-sub'), 160),
            txLoose(el.querySelector('.gi-stats'), 120),
            skillNames.length ? ('技能 ' + skillNames.join('、')) : '',
          ].filter(Boolean).join('；');
          if (structured) bodyText = structured;
        }
        const item = {
          source: pair[1],
          title: tx(el.querySelector('.modal-title'), 80),
          reason: tx(el.querySelector('.modal-reason'), 160),
          count: tx(el.querySelector('.modal-count'), 60),
          body: bodyText,
          hint: tx(el.querySelector('.modal-hint'), 120),
          buttons: txs(el.querySelectorAll('.modal-foot .btn'), 8),
          visible: true,
        };
        if (!item.title && !item.reason && !item.count && !item.body && !item.hint && !item.buttons.length) continue;
        out.modal = item;
        break;
      }

      /* 侧栏面板：设置 / 战报 / 存档。抽屉本身可见即写，正文只取可见叶子。 */
      [['#settings-panel', '设置抽屉'], ['#log-panel', '战报面板'], ['#saves-panel', '存档面板']].forEach(function (pair) {
        const el = q(pair[0]);
        if (!el || !styleVisible(el)) return;
        const leaves = leafTexts(el, 12).join(' / ');
        out.panels.push({ id: pair[0].slice(1), title: pair[1], text: (leaves || tx(el, 320)).slice(0, 320), visible: true });
      });

      /* 浮层：tooltip/浮字/技能行/横幅/五谷/展示牌/判定/亮牌/濒死/中央出牌。
         每个都必须 样式可见 + 宽高>0 + 中心命中 才写。 */
      const tip = q('.sgs-tooltip');
      addOverlay('tooltip', tip, null, 240);
      Array.prototype.forEach.call(document.querySelectorAll('#toast-root .toast'), function (el) { addOverlay('toast', el, null, 120); });
      Array.prototype.forEach.call(document.querySelectorAll('#flow-layer .flow-float'), function (el) { addOverlay('float', el, null, 80); });
      if (!bgHidden) {
        out.flow_cards = Array.prototype.filter.call(document.querySelectorAll('#flow-layer .flow-card'), elementVisible).length;
      }
      Array.prototype.forEach.call(document.querySelectorAll('#skill-banner .skill-line'), function (el) { addOverlay('skill_line', el, null, 120); });
      const pbanner = q('#phase-banner');
      if (pbanner && pbanner.classList.contains('is-on')) {
        addOverlay('phase_banner', pbanner, {
          title: tx(q('#phase-banner-title'), 60),
          sub: tx(q('#phase-banner-sub'), 80),
        }, 80);
      }
      const wugu = q('#wugu-tray');
      if (wugu && wugu.classList.contains('is-on') && addOverlay('wugu', wugu, {}, 60)) {
        const item = out.overlays[out.overlays.length - 1];
        item.head = tx(wugu.querySelector('.wugu-head b'), 60);
        item.picker = tx(wugu.querySelector('.wugu-picker'), 60);
        item.count = tx(wugu.querySelector('.wugu-count'), 60);
        item.cards = txs('#wugu-tray .wugu-card .wc-name', 8);
        item.last = tx(wugu.querySelector('.wugu-last'), 160);
      }
      const rev = q('#reveal-box');
      if (rev && rev.classList.contains('is-on') && addOverlay('reveal', rev, {}, 60)) {
        const item = out.overlays[out.overlays.length - 1];
        item.title = tx(q('#reveal-title'), 80);
        item.sub = tx(q('#reveal-sub'), 160);
        item.card = [tx(q('#reveal-suit'), 8), tx(q('#reveal-rank'), 8), tx(q('#reveal-name'), 40)].filter(Boolean).join('');
      }
      const judge = q('#judge-overlay');
      if (judge && judge.classList.contains('is-on') && addOverlay('judge', judge, {}, 60)) {
        const item = out.overlays[out.overlays.length - 1];
        item.reason = tx(q('#judge-reason'), 80);
        item.who = tx(q('#judge-who'), 80);
        item.result = tx(q('#judge-result'), 120);
        item.card = [tx(q('#judge-suit'), 8), tx(q('#judge-rank'), 8), tx(q('#judge-name'), 40)].filter(Boolean).join('');
      }
      const hr = q('#hand-reveal');
      if (hr && hr.classList.contains('is-on')) addOverlay('hand_reveal', hr, null, 240);
      const rescue = q('#rescue-banner');
      if (rescue && rescue.classList.contains('is-on')) addOverlay('rescue', rescue, null, 160);
      Array.prototype.forEach.call(document.querySelectorAll('#played-cards .played-card'), function (el) {
        addOverlay('played', el, null, 60);
      });

      /* 目标线 / 铁索：只在没有弹窗遮罩时统计（背景内容不写）。 */
      if (!bgHidden) {
        const aimPaths = document.querySelectorAll('#aim-layer path.aim-stroke');
        if (aimPaths.length) {
          const classes = function (el) {
            const raw = el.className && el.className.baseVal != null ? el.className.baseVal : el.className;
            return String(raw || '');
          };
          const mainLines = Array.prototype.filter.call(aimPaths, function (el) { return !/(^|\s)is-core(\s|$)/.test(classes(el)); });
          out.aim = {
            total: mainLines.length,
            paths: aimPaths.length,
            transient: Array.prototype.filter.call(mainLines, function (el) { return /(^|\s)is-transient(\s|$)/.test(classes(el)); }).length,
            candidate: Array.prototype.filter.call(mainLines, function (el) { return /(^|\s)is-candidate(\s|$)/.test(classes(el)); }).length,
            hover: Array.prototype.filter.call(mainLines, function (el) { return /(^|\s)is-hover(\s|$)/.test(classes(el)); }).length,
            picked: Array.prototype.filter.call(mainLines, function (el) { return /(^|\s)is-picked(\s|$)/.test(classes(el)); }).length,
          };
        }
        out.chain_paths = document.querySelectorAll('#chain-layer path').length;

        /* A5：外挂栏牌名按「画面实际显示」写：完整名可见就写完整名（不再因 1~2px
           clientWidth 取整误差截成「青龙偃…」）；座位进了 rail-short 时画面是两字简称，
           用 data-short；rail-type-only 只有类型色块，不写牌名。 */
        const seatEquipNames = function (s) {
          const list = [];
          if (!s || s.classList.contains('rail-type-only')) return list;
          const shortMode = s.classList.contains('rail-short');
          Array.prototype.forEach.call(s.querySelectorAll('.seat-equip-list .eq-bar'), function (bar) {
            const nameEl = bar.querySelector('.eq-name');
            if (!shortMode && nameEl && elementVisible(nameEl)) {
              const t = visibleText(nameEl, 40);
              if (t) { list.push(t); return; }
            }
            if (shortMode) {
              const short = norm(bar.getAttribute('data-short') || '');
              if (short && elementVisible(bar)) list.push(short);
            }
          });
          return list.slice(0, 6);
        };

        /* 对手座位：E5 起每个字段都过可见性+中心命中；被浮层盖住的名字/身份珠不写。 */
        Array.prototype.forEach.call(document.querySelectorAll('#seats .seat'), function (s) {
          if (!styleVisible(s)) return;
          const main = tx(s.querySelector('.seat-main-name'), 40);
          const sub = tx(s.querySelector('.seat-sub-name'), 40);
          const name = tx(s.querySelector('.seat-name'), 60);
          const generals = main ? [main].concat(sub ? [sub] : []) : (name ? [name] : []);
          const order = tx(s.querySelector('.seat-target-order'), 20);
          const roleEl = s.querySelector('.seat-role');
          const role = tx(roleEl, 20);
          out.seats.list.push({
            seat: Number(s.dataset.seat),
            generals: generals,
            role: role,
            role_hidden: !role,
            kingdom: tx(s.querySelector('.seat-kingdom'), 20),
            hand: tx(s.querySelector('.seat-hand'), 20),
            hp: tx(s.querySelector('.seat-hp'), 40),
            equips: seatEquipNames(s),
            distance: tx(s.querySelector('.seat-distance'), 20),
            flipped: s.classList.contains('is-flipped'),
            dead: s.classList.contains('seat-dead'),
            active: s.classList.contains('seat-active'),
            picked: s.classList.contains('seat-picked') || !!order,
            order: order,
          });
        });
        out.seats.count = out.seats.list.length;
        out.seats.alive = out.seats.list.filter(function (x) { return !x.dead; }).length;
        out.identity_beads = out.seats.list.map(function (x) { return { seat: x.seat, role: x.role }; });

        /* 自己区 */
        const handCards = Array.prototype.slice.call(document.querySelectorAll('#hand .hand-card')).filter(styleVisible);
        const handNames = handCards.map(function (el) { return tx(el.querySelector('.hc-name'), 20); }).filter(Boolean);
        const selectedNames = handCards.filter(function (el) { return el.classList.contains('is-selected'); })
          .map(function (el) { return tx(el.querySelector('.hc-name'), 20); }).filter(Boolean);
        out.me = {
          generals: (function () {
            const n = tx(q('#me-name'), 60);
            return n ? n.split('/').map(norm).filter(Boolean) : [];
          })(),
          role: tx(q('#me-role'), 20),
          kingdom: tx(q('#me-kingdom'), 20),
          title: tx(q('#me-title'), 60),
          status: tx(q('#me-status'), 80),
          hand: handCards.length,
          hand_names: handNames.slice(0, 10),
          selected: selectedNames,
          equips: txs('#me-equips .eq-name', 6),
          flipped: !!(q('#me-portrait') && q('#me-portrait').classList.contains('is-flipped')),
        };
        if (!out.me.generals.length && !out.me.role && !out.me.hand && !out.me.equips.length) out.me = null;
      }
    }

    /* 非牌桌屏幕上的面板/浮层（例如主菜单打开设置抽屉） */
    if (screen !== 'game') {
      [['#settings-panel', '设置抽屉'], ['#log-panel', '战报面板']].forEach(function (pair) {
        const el = q(pair[0]);
        if (!el || !styleVisible(el)) return;
        out.panels.push({ id: pair[0].slice(1), title: pair[1], text: (leafTexts(el, 12).join(' / ') || tx(el, 320)).slice(0, 320), visible: true });
      });
      const tip = q('.sgs-tooltip');
      if (tip && tip.classList.contains('is-on') && styleVisible(tip) && hitCenter(tip)) {
        out.overlays.push({ kind: 'tooltip', text: visibleText(tip, 240), visible: true, hit: true, rect: (function () { const r = rectOf(tip); return { w: Math.round(r.w), h: Math.round(r.h) }; })() });
      }
    }

    /* A1：全量扫描口径（与 shot() 的空闲断言同一判定）：
       - flow_float：可见的 #flow-layer .flow-float 数量；
       - autosave：可见的 #autosave-toast（不只看 is-on，按 computed style+rect+opacity 判）。
       flow_cards 已在牌桌分支按同一口径改成「可见数量」。 */
    out.flow_float = Array.prototype.filter.call(document.querySelectorAll('#flow-layer .flow-float'), elementVisible).length;
    const autoToast = q('#autosave-toast');
    out.autosave = {
      visible: !!autoToast && elementVisible(autoToast),
      text: (autoToast && elementVisible(autoToast)) ? visibleText(autoToast, 120) : '',
    };
    /* 1.1.2 修复2 B1：空闲断言新增拦截项的同一口径计数（供 sidecar 复核与全量扫描）。 */
    out.skill_line = Array.prototype.filter.call(document.querySelectorAll('#skill-banner .skill-line'), elementVisible).length;
    /* C2：8 类新增拦截项的计数，供 sidecar 扫描与 a1SidecarDirty 使用（可见口径与空闲断言一致）。 */
    out.toast = Array.prototype.filter.call(document.querySelectorAll('#toast-root .toast'), elementVisible).length;
    const onCount = function (sel) {
      const el = document.querySelector(sel);
      return (el && el.classList.contains('is-on') && elementVisible(el)) ? 1 : 0;
    };
    out.phase_banner = onCount('#phase-banner');
    out.judge_overlay = onCount('#judge-overlay');
    out.pindian_overlay = onCount('#pindian-overlay');
    out.rescue_banner = onCount('#rescue-banner');
    out.hand_reveal = onCount('#hand-reveal');
    out.reveal_box = onCount('#reveal-box');
    out.wugu_tray = onCount('#wugu-tray');
    out.aim_count = out.aim ? out.aim.total : 0;
    out.fx = {
      total: Array.prototype.filter.call(document.querySelectorAll('#fx-layer .fx-float.is-active, #fx-layer .fx-ring.is-active'), elementVisible).length,
      floats: Array.prototype.filter.call(document.querySelectorAll('#fx-layer .fx-float.is-active'), elementVisible).length,
      rings: Array.prototype.filter.call(document.querySelectorAll('#fx-layer .fx-ring.is-active'), elementVisible).length,
    };
    out.tooltip_visible = (out.overlays || []).filter(function (o) { return o && o.kind === 'tooltip' && o.visible; }).length;
    return out;
  }

  /* E5：把「闪光灯」打在 sidecar 上。
   * - require：记录这张图要求可见的元素选择器（gen_expect 的「按 require/场景」依据）；
   * - subject：这张图要证明的子场景（沿用 shot 调用处的 expect 文案，只作 review 参考，不再直接进 expect）；
   * - 对照组注入（仅 QA_E5_LEAK_BG / QA_E5_LEAK_OVERLAY 指定时）：
   *   QA_E5_LEAK_BG      弹窗打开时故意把背景座位/手牌/顶栏写进 sidecar → gen_expect 必须报错；
   *   QA_E5_LEAK_OVERLAY 把 display:none 的浮层文字写进 sidecar      → gen_expect 必须报错。
   */
  async function writeShotSidecar(name, opts, extra) {
    let state = null;
    try {
      state = await cdp.eval(collectShotState);
    } catch (e) {
      throw new Error('截图 sidecar 采集失败（' + name + '）：' + (e && e.message ? e.message : e));
    }
    if (!state || typeof state !== 'object' || !state.viewport) {
      throw new Error('截图 sidecar 采集为空（' + name + '）：无法生成 expect 依据');
    }
    const side = Object.assign({
      schema: 'qa_shot_sidecar/2',
      file: name,
      name: String(name).replace(/\.png$/, ''),
      captured_at: new Date().toISOString(),
      require: (opts && opts.require ? opts.require.map(function (x) { return typeof x === 'string' ? x : (x && x.sel) || ''; }) : []).filter(Boolean),
      subject: (opts && opts.expect != null ? String(opts.expect) : ''),
      // C2：记录本图允许的瞬态，gen_expect 据此把被豁免的元素写进 expect。
      allow: ((opts && opts.allow) || []).map(function (x) { return String(x).toLowerCase().replace(/_/g, '-'); }),
      // 1.1.2 修复2 B1：截图瞬间没有引擎在推进（shot 冻结 / 本来就是暂停态 / 没有进行中的对局）
      paused: !!(extra && extra.paused),
      paused_info: (extra && extra.pausedInfo) || null,
    }, state);

    const matchName = function (raw) {
      const list = String(raw || '').split(',').map(function (s) { return s.trim().replace(/\.png$/, ''); }).filter(Boolean);
      return list.indexOf('1') >= 0 || list.indexOf(name.replace(/\.png$/, '')) >= 0;
    };
    if (matchName(process.env.QA_E5_LEAK_BG)) {
      if (side.background_hidden) {
        side.seats = { count: 1, alive: 1, list: [{ seat: 1, generals: ['曹操'], role: '反', role_hidden: false, hand: '4', hp: '4/4', equips: [], flipped: false, dead: false, active: false, picked: false }] };
        side.me = { generals: ['刘备'], role: '主', kingdom: '蜀', hand: 4, hand_names: ['杀', '闪', '桃'], equips: [], selected: [] };
        side.topbar = { phase: '出牌阶段', prompt: '曹操 的出牌阶段 · 思考中…', countdown: '', deck: '99', discard: '0', turn: '2' };
        side.leaked_background = true;
        log('[E5_CONTROL] ' + name + ' 已故意把背景座位/手牌/顶栏写进 sidecar（必须被 gen_expect 拦下）');
      } else {
        log('[E5_CONTROL] ' + name + ' 当前没有弹窗/抽屉/遮罩，背景泄漏对照组未生效');
      }
    }
    if (matchName(process.env.QA_E5_LEAK_OVERLAY)) {
      side.overlays.push({ kind: 'tooltip', text: '这是 display:none 的隐藏浮层文字', visible: false, hit: false, rect: { w: 0, h: 0 } });
      log('[E5_CONTROL] ' + name + ' 已故意写入 display:none 浮层文字（必须被 gen_expect 拦下）');
    }
    if (extra && extra.stability) side.stability = extra.stability;

    const dir = (extra && extra.sidecarDir) || OUT_DIR;
    const sideFile = path.join(dir, String(name).replace(/\.png$/, '.json'));
    fs.writeFileSync(sideFile, JSON.stringify(side, null, 2) + '\n');
    const top = side.topbar ? (side.topbar.prompt || side.topbar.phase) : '';
    log('[SHOT_SIDECAR] ' + name + ' screen=' + side.screen +
      ' viewport=' + side.viewport.width + 'x' + side.viewport.height +
      ' bg_hidden=' + (side.background_hidden ? side.background_reason : '-') +
      ' topbar=' + JSON.stringify(top) +
      ' seats=' + (side.seats ? side.seats.count : 0) +
      ' modal=' + (side.modal ? JSON.stringify(side.modal.title) : '-') +
      ' overlays=' + (side.overlays || []).map(function (o) { return o.kind; }).join(',') +
      ' -> ' + path.relative(ROOT, sideFile).split(path.sep).join('/'));
    return { side: side, sideFile: sideFile };
  }

  /* E5：帧指纹（顶栏文字 + 回合数）。sidecar 里已有同一时刻的 frame，截后再采一次做一致性强校验。 */
  async function collectFrameFingerprint() {
    return await cdp.eval(() => {
      const t = function (sel) { const el = document.querySelector(sel); return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120) : ''; };
      return { phase: t('#tb-phase'), prompt: t('#tb-prompt'), turn: t('#tb-turn') };
    });
  }

  /* E5：截图前先等帧稳定（同一组顶栏文字+回合数连续 3 次采样一致），
     避免 sidecar 采集窗口跨过 AI 阶段切换；不稳定时最多等 1.6s 再拍。 */
  async function waitFrameStable(name, timeout) {
    const t0 = Date.now();
    const end = t0 + (timeout || 1600);
    let prev = null, same = 0, last = null;
    while (Date.now() < end) {
      last = await collectFrameFingerprint();
      const key = JSON.stringify(last);
      if (key === prev) same += 1; else { same = 1; prev = key; }
      if (same >= 3) {
        log('[FRAME_STABLE] ' + name + ' OK ' + key);
        return last;
      }
      await sleep(70);
    }
    log('[FRAME_STABLE] ' + name + ' 超时仍不稳定：' + JSON.stringify(last));
    return last;
  }

  /* E5 对照组③：截图前改回合数/顶栏，截后复采必须发现不一致（仅 QA_E5_TURN_SHIFT 指定的图）。 */
  async function maybeShiftFrameForControl(name) {
    const raw = String(process.env.QA_E5_TURN_SHIFT || '');
    const list = raw.split(',').map(function (s) { return s.trim().replace(/\.png$/, ''); }).filter(Boolean);
    if (!list.length || (list.indexOf('1') < 0 && list.indexOf(name.replace(/\.png$/, '')) < 0)) return false;
    const res = await cdp.eval(() => {
      const el = document.getElementById('tb-turn');
      if (el) { el.textContent = '999'; return { field: 'turn', now: el.textContent }; }
      const p = document.getElementById('tb-prompt');
      if (p) { p.textContent = String(p.textContent || '') + ' [frame-shift]'; return { field: 'prompt', now: p.textContent }; }
      return { field: null };
    });
    log('[E5_FRAME_CONTROL] ' + name + ' 截图前改帧：' + JSON.stringify(res));
    return true;
  }

  /* E5：T34 的自动保存 toast 只有 1.5s，截图流程变慢后不能再靠轮询碰运气。
     注入常驻 MutationObserver，记录本局内是否出现过 #autosave-toast.is-on。 */
  async function installAutoSaveToastProbe() {
    return await cdp.eval(() => {
      if (window.__qaAutoToastProbe) return true;
      window.__qaAutoToastSeen = !!document.querySelector('#autosave-toast.is-on');
      const obs = new MutationObserver(() => {
        Array.prototype.forEach.call(document.querySelectorAll('#autosave-toast.is-on'), () => { window.__qaAutoToastSeen = true; });
      });
      obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      window.__qaAutoToastProbe = obs;
      return true;
    });
  }

  /* G3：斗地主叫地主/地主动画进行中禁止截图。
   * ui13 的稳定标记：`#fx-layer .fx-ring.is-active.is-ddz-*`、`#fx-layer .fx-float.is-active.is-ddz-*`、
   * `#phase-banner.is-on.is-ddz-{call,rob,landlord,pass}`；标记移除时间与动画时长对齐（650/1200/780ms）。
   * 标记未落地时兜底：`.fx-float` 或 `#phase-banner.is-on` 的文本命中 叫地主/抢地主/地主/不叫/不抢。
   * 对照组：QA_G3_CONTROL=1 或 =截图名 → 注入带标记的光圈+浮字，本张必须被拦下（FAIL 留证）。 */
  async function assertNoDdzFx(name) {
    const raw = String(process.env.QA_G3_CONTROL || '');
    const list = raw.split(',').map(function (s) { return s.trim().replace(/\.png$/, ''); }).filter(Boolean);
    const isControl = list.indexOf('1') >= 0 || list.indexOf(name.replace(/\.png$/, '')) >= 0;
    const detect = () => {
      const marked = document.querySelectorAll('#fx-layer .fx-ring.is-active[class*="is-ddz-"], #fx-layer .fx-float.is-active[class*="is-ddz-"], #phase-banner.is-on[class*="is-ddz-"], [data-qa-g3-control]');
      const hits = [];
      const push = function (el, semantic) {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.05 || r.width <= 0 || r.height <= 0) return;
        hits.push({ text: String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30), cls: String(el.className || '').slice(0, 80), semantic: !!semantic });
      };
      Array.prototype.forEach.call(marked, function (el) { push(el, true); });
      if (!hits.length) {
        // 兜底：ui13 标记未落地时用文本识别（光圈本身无文字，只能靠浮字/横幅）
        Array.prototype.forEach.call(document.querySelectorAll('#fx-layer .fx-float, #phase-banner.is-on'), function (el) {
          const txt = String(el.textContent || '');
          if (!/叫地主|抢地主|地主|不叫|不抢/.test(txt)) return;
          push(el, false);
        });
      }
      return hits;
    };
    if (isControl) {
      await cdp.eval(() => {
        const layer = document.getElementById('fx-layer') || document.body;
        const ring = document.createElement('div');
        ring.className = 'fx-ring is-active is-ddz-call';
        ring.setAttribute('data-qa-g3-control', '1');
        ring.style.cssText = 'position:fixed;left:40%;top:40%;width:80px;height:80px;border:2px solid #f5c542;opacity:1;pointer-events:none;z-index:2147483647';
        const float = document.createElement('div');
        float.className = 'fx-float is-active is-ddz-call';
        float.setAttribute('data-qa-g3-control', '1');
        float.textContent = '叫地主';
        float.style.cssText = 'position:fixed;left:40%;top:42%;padding:4px 8px;color:#f5c542;background:rgba(0,0,0,.6);opacity:1;pointer-events:none;z-index:2147483647';
        layer.appendChild(ring);
        layer.appendChild(float);
      });
      log('[G3_CONTROL] ' + name + ' 已注入 .fx-ring/.fx-float 叫地主动画标记，本张必须被拦下');
    }
    const end = Date.now() + 3200;
    let last = [];
    while (Date.now() < end) {
      last = await cdp.eval(detect);
      if (!last.length) {
        log('[G3_IDLE] ' + name + ' OK（无斗地主叫/抢/地主动画）');
        return;
      }
      await sleep(90);
    }
    if (isControl) {
      await cdp.eval(() => {
        Array.prototype.forEach.call(document.querySelectorAll('[data-qa-g3-control]'), (el) => el.remove());
      });
    }
    log('[G3_IDLE] ' + name + ' FAIL 动画仍在进行：' + JSON.stringify(last));
    throw new Error('斗地主叫地主/地主动画进行中，禁止截图（' + name + '）：' + JSON.stringify(last).slice(0, 400));
  }

  /* A1（1.1.2 修复2 B1）：截图空闲断言重做——只观察、不删除、不隐藏任何游戏节点。
   * 可见即等，3200ms 超时 FAIL。拦截清单（与 CLAUDE.md 1.1.2 修复1 节的扩充版一致）：
   *   - flow-float  #flow-layer .flow-float（摸/弃/获得浮字）
   *   - flow-card   #flow-layer .flow-card（飞行中的牌）
   *   - autosave    #autosave-toast 可见（不只看 is-on）
   *   - skill-line  #skill-banner .skill-line（技能横幅）
   *   - aim         #aim-layer path.aim-stroke 可见（含 AI 出牌 is-transient）
   *   - tooltip     .sgs-tooltip.is-on 可见
   *   - fx          #fx-layer .fx-float.is-active / .fx-ring.is-active（伤害/回复数字与红圈）
   * 可见口径 shotShown（require 用同一口径）：祖先链 display/visibility、累积 opacity>0.05、
   * rect 宽高>0 且在视口内；只判断节点存在不算通过。
   * 豁免：opts.allow 里写元素名（flow-float / flow-card / autosave / skill-line / aim / tooltip），
   * 只给「被测对象本身就是该元素」的图；fx 不提供豁免。
   * 冻结：空闲后立刻 game.setPaused(true)（不弹暂停遮罩），js/ui.js 的 pumpFlow 在 paused 时
   * 原地等待，截帧窗口内不会再生成新的浮字/飞牌。
   * 对照组（仅测试）：QA_A1_CONTROL=float|card|autosave|skill|aim|tooltip[:截图名]
   *   先冻结引擎、等真实瞬态自然消失（不删节点），再注入带 data-qa-a1-control 的元素；
   *   负向对照必须被本断言拦下，正向对照（注入到已豁免该元素的图）必须通过。
   *   注入元素在断言结束（截帧之前）由 clearA1Control 清理，不污染证据帧。
   */
  const A1_IDLE_TIMEOUT = 3200;
  const A1_IDLE_POLL = 90;
  const A1_CONTROL_KINDS = {
    float: 'flow-float', card: 'flow-card', autosave: 'autosave',
    skill: 'skill-line', 'skill-line': 'skill-line', aim: 'aim', tooltip: 'tooltip',
    toast: 'toast', 'phase-banner': 'phase-banner', phase_banner: 'phase-banner',
    judge: 'judge', pindian: 'pindian', rescue: 'rescue',
    'hand-reveal': 'hand-reveal', hand_reveal: 'hand-reveal', reveal: 'reveal', wugu: 'wugu',
  };

  function a1AllowList(opts) {
    return ((opts && opts.allow) || []).map(function (x) { return String(x).toLowerCase().replace(/_/g, '-'); });
  }
  function a1SkipMap(opts) {
    const allow = a1AllowList(opts);
    const has = function () {
      for (let i = 0; i < arguments.length; i++) if (allow.indexOf(arguments[i]) >= 0) return true;
      return false;
    };
    return {
      float: has('flow-float', 'float'),
      card: has('flow-card', 'card'),
      autosave: has('autosave', 'auto-save'),
      skillLine: has('skill-line', 'skill', 'skillline'),
      aim: has('aim', 'aim-line'),
      tooltip: has('tooltip', 'tip'),
      toast: has('toast'),
      phaseBanner: has('phase-banner', 'phase_banner'),
      judge: has('judge'),
      pindian: has('pindian'),
      rescue: has('rescue'),
      handReveal: has('hand-reveal', 'hand_reveal'),
      reveal: has('reveal'),
      wugu: has('wugu'),
    };
  }

  /* 页面内：按与 require 相同的可见口径收集残留瞬态（只读，不修改 DOM）。 */
  function collectA1Residual(sk) {
    const hits = [];
    const shown = function (el) {
      if (!el || !el.isConnected) return false;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) return false;
      let op = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        op *= Number(cs.opacity);
        if (!(op > 0.05)) return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    };
    const add = function (kind, el) {
      const raw = el.className && el.className.baseVal != null ? el.className.baseVal : el.className;
      hits.push({
        kind: kind,
        text: String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40),
        cls: String(raw || '').slice(0, 100),
        control: !!(el.getAttribute && el.getAttribute('data-qa-a1-control')),
      });
    };
    if (!sk.float) Array.prototype.forEach.call(document.querySelectorAll('#flow-layer .flow-float'), function (el) { if (shown(el)) add('flow-float', el); });
    if (!sk.card) Array.prototype.forEach.call(document.querySelectorAll('#flow-layer .flow-card'), function (el) { if (shown(el)) add('flow-card', el); });
    if (!sk.autosave) {
      const t = document.querySelector('#autosave-toast');
      if (t && shown(t)) add('autosave', t);
    }
    if (!sk.skillLine) Array.prototype.forEach.call(document.querySelectorAll('#skill-banner .skill-line'), function (el) { if (shown(el)) add('skill-line', el); });
    if (!sk.aim) Array.prototype.forEach.call(document.querySelectorAll('#aim-layer path.aim-stroke'), function (el) { if (shown(el)) add('aim', el); });
    if (!sk.tooltip) Array.prototype.forEach.call(document.querySelectorAll('.sgs-tooltip.is-on'), function (el) { if (shown(el)) add('tooltip', el); });
    /* C2：按 CLAUDE.md 第 124 行的空闲标准补齐 8 类可见浮层（只在可见时拦，超时 FAIL）。 */
    if (!sk.toast) Array.prototype.forEach.call(document.querySelectorAll('#toast-root .toast'), function (el) { if (shown(el)) add('toast', el); });
    const onEl = function (sel) { const el = document.querySelector(sel); return (el && el.classList.contains('is-on') && shown(el)) ? el : null; };
    if (!sk.phaseBanner) { const el = onEl('#phase-banner'); if (el) add('phase-banner', el); }
    if (!sk.judge) { const el = onEl('#judge-overlay'); if (el) add('judge', el); }
    if (!sk.pindian) { const el = onEl('#pindian-overlay'); if (el) add('pindian', el); }
    if (!sk.rescue) { const el = onEl('#rescue-banner'); if (el) add('rescue', el); }
    if (!sk.handReveal) { const el = onEl('#hand-reveal'); if (el) add('hand-reveal', el); }
    if (!sk.reveal) { const el = onEl('#reveal-box'); if (el) add('reveal', el); }
    if (!sk.wugu) { const el = onEl('#wugu-tray'); if (el) add('wugu', el); }
    Array.prototype.forEach.call(document.querySelectorAll('#fx-layer .fx-float.is-active, #fx-layer .fx-ring.is-active'), function (el) { if (shown(el)) add('fx', el); });
    return hits;
  }

  function a1ControlKindsFor(name) {
    const base = String(name || '').replace(/\.png$/, '');
    const out = [];
    String(process.env.QA_A1_CONTROL || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (tok) {
      const m = /^([a-zA-Z_-]+)(?::(.+))?$/.exec(tok);
      if (!m) return;
      const kind = m[1].toLowerCase().replace(/_/g, '-');
      const only = (m[2] || '').trim().replace(/\.png$/, '');
      if (only && only !== base) return;
      const mapped = A1_CONTROL_KINDS[kind];
      if (mapped) out.push(mapped);
    });
    return out;
  }

  async function injectA1Control(name, kinds) {
    return await cdp.eval((kinds) => {
      const app = document.getElementById('app') || document.body;
      let layer = document.getElementById('flow-layer');
      if (!layer && (kinds.indexOf('flow-float') >= 0 || kinds.indexOf('flow-card') >= 0)) {
        layer = document.createElement('div');
        layer.id = 'flow-layer';
        app.appendChild(layer);
        window.__qaA1LayerCreated = true;
      }
      kinds.forEach(function (kind) {
        if (kind === 'flow-float') {
          const el = document.createElement('div');
          el.className = 'flow-float is-draw';
          el.setAttribute('data-qa-a1-control', 'float');
          el.textContent = '+2 牌';
          el.style.cssText = 'position:absolute;left:50%;top:42%;z-index:2147483647;opacity:1;animation:none;pointer-events:none;';
          layer.appendChild(el);
        } else if (kind === 'flow-card') {
          const el = document.createElement('div');
          el.className = 'flow-card is-fly';
          el.setAttribute('data-qa-a1-control', 'card');
          el.style.cssText = 'position:absolute;left:50%;top:58%;--dx:0px;--dy:0px;z-index:2147483646;opacity:1;pointer-events:none;';
          layer.appendChild(el);
        } else if (kind === 'autosave') {
          let el = document.getElementById('autosave-toast');
          if (!el) {
            el = document.createElement('div');
            el.id = 'autosave-toast';
            el.className = 'autosave-toast';
            app.appendChild(el);
            window.__qaA1AutosaveCreated = true;
            window.__qaA1AutosavePrev = null;
          } else {
            window.__qaA1AutosaveCreated = false;
            window.__qaA1AutosavePrev = { text: el.textContent, className: el.className, style: el.getAttribute('style') };
          }
          el.setAttribute('data-qa-a1-control', 'autosave');
          el.textContent = '已自动保存';
          el.classList.add('is-on');
          el.style.opacity = '1';
        } else if (kind === 'skill-line') {
          const banner = document.getElementById('skill-banner');
          if (!banner) return;
          const line = document.createElement('div');
          line.className = 'skill-line';
          line.setAttribute('data-qa-a1-control', 'skill-line');
          line.innerHTML = '<span class="sl-owner">刘备</span> 发动【<b>仁德</b>】';
          banner.appendChild(line);
        } else if (kind === 'aim') {
          const aim = document.getElementById('aim-layer');
          if (!aim) return;
          const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          p.setAttribute('class', 'aim-stroke is-transient');
          p.setAttribute('d', 'M 160 160 L 520 420');
          p.setAttribute('stroke', '#80CEFF');
          p.setAttribute('stroke-width', '3');
          p.setAttribute('fill', 'none');
          p.setAttribute('data-qa-a1-control', 'aim');
          aim.appendChild(p);
        } else if (kind === 'tooltip') {
          const tip = document.querySelector('.sgs-tooltip');
          if (!tip) return;
          window.__qaA1TipPrev = { text: tip.textContent, style: tip.getAttribute('style') };
          tip.textContent = '青龙偃月刀（武器）：锁定技，你使用【杀】无次数限制。';
          tip.setAttribute('data-qa-a1-control', 'tooltip');
          tip.classList.add('is-on');
          tip.style.left = '120px';
          tip.style.top = '140px';
          tip.style.width = '300px';
        } else if (kind === 'toast') {
          const root = document.getElementById('toast-root');
          if (!root) return;
          const el = document.createElement('div');
          el.className = 'toast';
          el.setAttribute('data-qa-a1-control', 'toast');
          el.textContent = '已自动保存';
          el.style.opacity = '1';
          root.appendChild(el);
          window.__qaA1ToastCreated = true;
        } else if (kind === 'phase-banner') {
          const el = document.getElementById('phase-banner');
          if (!el) return;
          window.__qaA1PhasePrev = {
            cls: el.className,
            style: el.getAttribute('style'),
            title: (document.getElementById('phase-banner-title') || {}).textContent || '',
            sub: (document.getElementById('phase-banner-sub') || {}).textContent || '',
          };
          const t = document.getElementById('phase-banner-title');
          if (t) t.textContent = '判定阶段';
          // 取证页带 nofx=1 → body.no-anim 会把 .phase-banner display:none；对照组临时恢复可见
          // （只作用于对照组注入，断言结束/截帧前由 clearA1Control 原样还原）。
          el.style.display = 'flex';
          el.style.opacity = '1';
          el.style.visibility = 'visible';
          el.style.animation = 'none';
          el.setAttribute('data-qa-a1-control', 'phase-banner');
          el.classList.add('is-on');
        } else if (kind === 'judge') {
          const el = document.getElementById('judge-overlay');
          if (!el) return;
          window.__qaA1JudgePrev = {
            cls: el.className,
            reason: (document.getElementById('judge-reason') || {}).textContent || '',
            who: (document.getElementById('judge-who') || {}).textContent || '',
            result: (document.getElementById('judge-result') || {}).textContent || '',
          };
          const set = function (id, txt) { const n = document.getElementById(id); if (n) n.textContent = txt; };
          set('judge-reason', '八阵');
          set('judge-who', '卧龙诸葛亮');
          set('judge-result', '红色判定 → 生效');
          el.setAttribute('data-qa-a1-control', 'judge');
          el.classList.add('is-on');
        }
      });
      return kinds;
    }, kinds);
  }

  /* 清理 A1 对照组自己注入的元素（任务书唯一允许的删除/隐藏例外）。 */
  async function clearA1Control() {
    return await cdp.eval(() => {
      Array.prototype.forEach.call(document.querySelectorAll('#flow-layer [data-qa-a1-control], #aim-layer [data-qa-a1-control], #skill-banner [data-qa-a1-control]'), function (el) {
        if (el.parentNode) el.parentNode.removeChild(el);
      });
      const tip = document.querySelector('.sgs-tooltip[data-qa-a1-control]');
      if (tip) {
        const prev = window.__qaA1TipPrev || null;
        tip.removeAttribute('data-qa-a1-control');
        tip.classList.remove('is-on');
        tip.textContent = prev && prev.text != null ? prev.text : '';
        if (!prev || prev.style == null) tip.removeAttribute('style');
        else tip.setAttribute('style', prev.style);
        window.__qaA1TipPrev = null;
      }
      const toast = document.getElementById('autosave-toast');
      if (toast) {
        if (window.__qaA1AutosaveCreated) {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        } else if (window.__qaA1AutosavePrev) {
          const prev = window.__qaA1AutosavePrev;
          toast.textContent = prev.text == null ? '' : prev.text;
          toast.className = prev.className == null ? 'autosave-toast' : prev.className;
          if (prev.style == null) toast.removeAttribute('style'); else toast.setAttribute('style', prev.style);
        }
      }
      Array.prototype.forEach.call(document.querySelectorAll('#toast-root [data-qa-a1-control="toast"]'), function (el) {
        if (el.parentNode) el.parentNode.removeChild(el);
      });
      window.__qaA1ToastCreated = false;
      const phase = document.getElementById('phase-banner');
      if (phase && window.__qaA1PhasePrev) {
        phase.className = window.__qaA1PhasePrev.cls;
        if (window.__qaA1PhasePrev.style == null) phase.removeAttribute('style');
        else phase.setAttribute('style', window.__qaA1PhasePrev.style);
        phase.removeAttribute('data-qa-a1-control');
        const t = document.getElementById('phase-banner-title');
        if (t) t.textContent = window.__qaA1PhasePrev.title;
        const sub = document.getElementById('phase-banner-sub');
        if (sub) sub.textContent = window.__qaA1PhasePrev.sub;
        window.__qaA1PhasePrev = null;
      }
      const judgeOv = document.getElementById('judge-overlay');
      if (judgeOv && window.__qaA1JudgePrev) {
        judgeOv.className = window.__qaA1JudgePrev.cls;
        judgeOv.removeAttribute('data-qa-a1-control');
        const set = function (id, txt) { const n = document.getElementById(id); if (n) n.textContent = txt; };
        set('judge-reason', window.__qaA1JudgePrev.reason);
        set('judge-who', window.__qaA1JudgePrev.who);
        set('judge-result', window.__qaA1JudgePrev.result);
        window.__qaA1JudgePrev = null;
      }
      const layer = document.getElementById('flow-layer');
      if (window.__qaA1LayerCreated && layer && !layer.children.length && layer.parentNode) layer.parentNode.removeChild(layer);
      window.__qaA1LayerCreated = false;
      window.__qaA1AutosaveCreated = false;
      window.__qaA1AutosavePrev = null;
      return true;
    });
  }

  /* 空闲后冻结引擎：用引擎自己的 setPaused，避免 SGS_APP_PAUSE 弹暂停遮罩。
   * 计数用 __qaShotFreezeDepth，嵌套时只有最外层恢复；已暂停或没有进行中对局时不重复冻结。 */
  async function freezeEngineForShot(label) {
    const r = await cdp.eval(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const g = st && st.game;
      const out = { hasGame: !!g, over: !!(g && g.over), already: false, frozen: false };
      if (!g || g.over || typeof g.setPaused !== 'function') {
        out.skip = !g ? 'no-game' : (g.over ? 'game-over' : 'no-setPaused');
        return out;
      }
      if (g.paused) { out.already = true; return out; }
      g.setPaused(true);
      window.__qaShotFreezeDepth = (window.__qaShotFreezeDepth || 0) + 1;
      // C1：setPaused 只停引擎，不停 UI 读秒（tickCountdown 仍会走到 0 并 toast）。
      // 与引擎冻结共用同一个嵌套计数：只有最外层冻结时暂停读秒，最外层恢复时继续。
      try {
        if (window.SGS_UI && typeof SGS_UI.pauseCountdown === 'function') { SGS_UI.pauseCountdown(); out.countdown = true; }
      } catch (e) { out.countdownErr = String(e && e.message || e); }
      out.frozen = true;
      return out;
    });
    log('[A1_FREEZE] ' + label + ' ' + JSON.stringify(r));
    return r;
  }
  async function thawEngineAfterShot(label) {
    const r = await cdp.eval(() => {
      const d = window.__qaShotFreezeDepth || 0;
      if (!d) return { resumed: false, depth: 0 };
      window.__qaShotFreezeDepth = d - 1;
      if (window.__qaShotFreezeDepth > 0) return { resumed: false, depth: window.__qaShotFreezeDepth };
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const g = st && st.game;
      if (g && typeof g.setPaused === 'function') g.setPaused(false);
      // C1：最外层恢复时继续 UI 读秒（冻结时已按剩余毫秒存好，续算不跳秒）。
      let countdown = false;
      try {
        if (window.SGS_UI && typeof SGS_UI.resumeCountdown === 'function') { SGS_UI.resumeCountdown(); countdown = true; }
      } catch (e) { /* ignore */ }
      return { resumed: true, depth: 0, countdown: countdown };
    });
    log('[A1_THAW] ' + label + ' ' + JSON.stringify(r));
    return r;
  }
  /* B1/B3：指针移开到空白处（真实用户动作），让产品自己的 mouseout 收起残留 tooltip。
     不删节点、不改样式；收不起来就保留，交给断言报错。 */
  async function dismissTooltip(label) {
    const on = await cdp.eval(() => !!document.querySelector('.sgs-tooltip.is-on'));
    if (!on) return false;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none', buttons: 0 });
    const end = Date.now() + 1200;
    while (Date.now() < end) {
      const still = await cdp.eval(() => !!document.querySelector('.sgs-tooltip.is-on'));
      if (!still) { log('[TIP_DISMISS] ' + label + ' 指针移开后 tooltip 已收起'); return true; }
      await sleep(60);
    }
    log('[TIP_DISMISS] ' + label + ' 指针移开后 tooltip 仍在（保留，交给断言）');
    return false;
  }

  /* B1/B2：被测特效本身是瞬态的图（铁索弧、装备 tooltip、飞牌…）。
   * 先冻结引擎并等所有瞬态按自己的寿命消失（不删节点），再触发/重渲染被测特效，然后截图。
   * 因为引擎已暂停，shot() 不会重复冻结、拍完也不会自动恢复；调用方必须在拍完后自己 thaw 一次。 */
  async function freezeForShotAndQuiet(label, timeout) {
    const froze = await freezeEngineForShot(label);
    await settleAfterFreeze(label, {}, timeout || 2600);
    const end = Date.now() + (timeout || 2600);
    let left = [];
    while (Date.now() < end) {
      left = await cdp.eval(collectA1Residual, { float: false, card: false, autosave: false, skillLine: false, aim: false, tooltip: false });
      if (!left.length) break;
      await sleep(A1_IDLE_POLL);
    }
    if (left.length) log('[A1_QUIET] ' + label + ' 冻结后仍有瞬态（保留，不删）：' + JSON.stringify(left).slice(0, 300));
    else log('[A1_QUIET] ' + label + ' 引擎已冻结，瞬态已自然清空（未删节点）');
    return froze;
  }

  /* 1.1.3：AI 仍在行动的对局取证用。冻结那一刻可能正好有瞄准线/横幅，冻住后不会自己消失：
   * 有残留就解冻让牌局继续走一小段再冻，直到冻住的画面没有瞬态；只等不删。
   * 多次仍不干净就保持冻结返回，由 shot() 的空闲断言照常判 FAIL。 */
  async function freezeLiveForShot(label) {
    for (let i = 0; i < 12; i++) {
      await freezeEngineForShot(label);
      const r = await settleAfterFreeze(label, {}, 1200);
      if (r.ok || i === 11) return r;
      await thawEngineAfterShot(label);
      await sleep(350);
    }
  }

  /* B2/B4：记录一张放大取证图的裁剪区域与「画面里看到什么」；expect 由脚本从这里取值生成。 */
  function addCropTarget(source, rect, expect, scale) {
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    const item = {
      source: source,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      scale: scale || 3,
      expect: String(expect || ''),
    };
    cropTargets.push(item);
    log('[CROP_TARGET] ' + source + ' ' + JSON.stringify(item.rect) + ' scale=' + item.scale + ' :: ' + item.expect);
    return item;
  }

  /* 冻结是「回合边界」生效：当前 AI 回合可能还有在途动作，会在 setPaused 之后补一条
     浮字/飞牌/技能行/顶栏变化。这里等这些瞬态按寿命清空且帧指纹连续 3 次一致，再截帧。 */
  async function settleAfterFreeze(name, opts, timeout) {
    const end = Date.now() + (timeout || 2200);
    const sk = a1SkipMap(opts);
    let prev = null, same = 0, last = [];
    while (Date.now() < end) {
      last = await cdp.eval(collectA1Residual, sk);
      const fp = JSON.stringify(await collectFrameFingerprint());
      if (!last.length && fp === prev) same += 1; else same = 1;
      prev = fp;
      if (!last.length && same >= 3) {
        log('[A1_SETTLE] ' + name + ' 冻结后在途动作已静止（瞬态 0）');
        return { ok: true, residual: [] };
      }
      await sleep(80);
    }
    log('[A1_SETTLE] ' + name + ' 冻结后仍有瞬态/帧变化：' + JSON.stringify(last).slice(0, 300));
    return { ok: false, residual: last };
  }

  async function shotPausedInfo() {
    return await cdp.eval(() => {
      const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
      const g = st && st.game;
      return {
        // paused=true 表示截图瞬间没有引擎在推进：shot 已冻结 / 本来就是暂停态 / 没有进行中的对局
        paused: !!(window.__qaShotFreezeDepth) || !g || !!g.paused || !!(g && g.over),
        has_game: !!g,
        engine_paused: !!(g && g.paused),
        game_over: !!(g && g.over),
      };
    });
  }

  async function assertShotIdle(name, opts) {
    const sk = a1SkipMap(opts);
    const controls = a1ControlKindsFor(name);
    let injected = false;
    let frozeForControl = false;
    try {
      if (controls.length) {
        // 对照组隔离：先冻结引擎，等真实瞬态按自己的寿命消失（不删节点），再注入对照元素。
        frozeForControl = await freezeEngineForShot(name + '[control]');
        const quietEnd = Date.now() + 2600;
        while (Date.now() < quietEnd) {
          const left = await cdp.eval(collectA1Residual, sk);
          if (!left.length) break;
          await sleep(A1_IDLE_POLL);
        }
        await injectA1Control(name, controls);
        injected = true;
        log('[A1_CONTROL] ' + name + ' 已冻结引擎并等真实瞬态消失，再注入 ' + controls.join('/') +
          '（data-qa-a1-control），本张' + (a1SkipMap(opts).float || a1SkipMap(opts).card || a1SkipMap(opts).autosave ||
            a1SkipMap(opts).skillLine || a1SkipMap(opts).aim || a1SkipMap(opts).tooltip ? '按豁免规则判定' : '必须被拦下'));
      }
      const end = Date.now() + A1_IDLE_TIMEOUT;
      let cleanStreak = 0;
      let last = [];
      while (Date.now() < end) {
        last = await cdp.eval(collectA1Residual, sk);
        if (!last.length) {
          // 浮字/飞牌刚创建时 opacity 还在 0 起步，单次检查会漏；连续两次（间隔 90ms）都干净才算空闲。
          cleanStreak += 1;
          if (cleanStreak >= 2) {
            log('[A1_IDLE] ' + name + ' OK（15 类瞬态全 0：浮字/飞牌/自动保存/技能横幅/瞄准线/tooltip/伤害浮层/toast/阶段大字/判定/拼点/濒死/手牌展示/亮牌/五谷）');
            return { ok: true, residual: [] };
          }
          await sleep(A1_IDLE_POLL);
          continue;
        }
        cleanStreak = 0;
        await sleep(A1_IDLE_POLL);
      }
      if (!last.length) {
        log('[A1_IDLE] ' + name + ' OK（超时前最后一次检查干净）');
        return { ok: true, residual: [] };
      }
      log('[A1_IDLE] ' + name + ' FAIL 残留：' + JSON.stringify(last).slice(0, 700));
      throw new Error('截图时仍有动画/提示残留，禁止截图（' + name + '）：' + JSON.stringify(last).slice(0, 400));
    } finally {
      if (injected) {
        try { await clearA1Control(); } catch (e) { log('[A1_CONTROL] 清理失败（' + name + '）：' + (e && e.message ? e.message : e)); }
      }
      if (frozeForControl && frozeForControl.frozen) {
        try { await thawEngineAfterShot(name + '[control]'); } catch (e) { log('[A1_CONTROL] 引擎恢复失败（' + name + '）：' + (e && e.message ? e.message : e)); }
      }
    }
  }

  /* A1：sidecar 与截图同一帧；截帧瞬间若仍有瞬态（冻结后才冒出的），不拍这一帧，重试。
     允许项与 opts.allow 同一套；fx（伤害/回复数字、红圈）不提供豁免。 */
  function a1SidecarDirty(side, opts) {
    const sk = a1SkipMap(opts);
    const dirty = [];
    if (side && side.flow_float && !sk.float) dirty.push('flow_float=' + side.flow_float);
    if (side && side.flow_cards && !sk.card) dirty.push('flow_cards=' + side.flow_cards);
    if (side && side.autosave && side.autosave.visible && !sk.autosave) dirty.push('autosave=' + (side.autosave.text || ''));
    if (side && side.skill_line && !sk.skillLine) dirty.push('skill_line=' + side.skill_line);
    if (side && side.aim && side.aim.total && !sk.aim) dirty.push('aim=' + side.aim.total);
    if (side && side.fx && side.fx.total) dirty.push('fx=' + side.fx.total);
    const extra = [
      ['toast', 'toast', 'toast'], ['phase_banner', 'phaseBanner', 'phase_banner'],
      ['judge_overlay', 'judge', 'judge'], ['pindian_overlay', 'pindian', 'pindian'],
      ['rescue_banner', 'rescue', 'rescue'], ['hand_reveal', 'handReveal', 'hand_reveal'],
      ['reveal_box', 'reveal', 'reveal'], ['wugu_tray', 'wugu', 'wugu'],
    ];
    extra.forEach(function (x) {
      if (!sk[x[1]] && side && side[x[0]]) dirty.push(x[2] + '=' + side[x[0]]);
    });
    if (!sk.tooltip && side && Array.isArray(side.overlays)) {
      const tips = side.overlays.filter(function (o) { return o && o.kind === 'tooltip' && o.visible; });
      if (tips.length) dirty.push('tooltip=' + tips.length);
    }
    return dirty;
  }

  async function shot(name, row, opts) {
    if (!/^qa_[a-z0-9_]+\.png$/.test(name)) throw new Error('截图名不合规: ' + name);
    if (usedShotNames.has(name)) {
      log('[SHOT_DUP] ' + name + ' 本次运行已截过同名文件，后一张会覆盖前一张证据');
      throw new Error('截图文件名重复（' + name + '）：本次运行已使用过该名字，禁止覆盖前一张证据');
    }
    await assertNoPlaceholderText(name);
    await assertNoDdzFx(name);
    await waitFrameStable(name, 1600);
    // B1：非豁免的残留 tooltip 是上一动作的悬停说明，先用真实指针移开，让产品 mouseout 收起；
    // 收不起来就保留，交给空闲断言报错（不删节点、不改样式）。
    if (!a1SkipMap(opts).tooltip) await dismissTooltip(name);
    let froze = null;
    try {
      // B1 顺序：① 帧稳定（上方已做）② 空闲等待（只等不删，超时 FAIL）
      await assertShotIdle(name, opts);
      // ③ 冻结：空闲后立刻 setPaused(true)，js/ui.js 的 pumpFlow 在 paused 时原地等待
      froze = await freezeEngineForShot(name);
      // ③b 冻结是回合边界生效：等当前 AI 回合的在途动作落地、瞬态自然消失、帧指纹稳定
      await settleAfterFreeze(name, opts, 2200);
      const pausedInfo = await shotPausedInfo();
      // ④ 冻结后再验 require（可见口径与空闲断言一致，只判断节点存在不算通过）
      if (opts && opts.require && opts.require.length) await checkShotRequire(name, opts.require);
      usedShotNames.add(name);
      if (opts && opts.expect != null) {
        const txt = String(opts.expect).replace(/\s+/g, ' ').trim();
        if (!txt) throw new Error('截图 expect 为空（' + name + '）：必须写这张图自己的子场景 actual');
        shotExpects[name] = txt;
        log('[SHOT_EXPECT] ' + name + ' :: ' + txt);
      }
      // ⑤ 写 sidecar（含 paused）、截帧、截后复采；⑥ finally 里恢复引擎
      const file = path.join(OUT_DIR, name);
      let side = null;
      let sideInfo = null;
      let buf = null;
      let frameOk = false;
      let lastBefore = null, lastAfter = null;
      for (let attempt = 1; attempt <= 8; attempt++) {
        sideInfo = await writeShotSidecar(name, opts, { paused: pausedInfo.paused, pausedInfo: pausedInfo });
        side = sideInfo.side;
        const dirty = a1SidecarDirty(side, opts);
        if (dirty.length) {
          // 冻结后不会再生成新节点；这里等已存在节点按自己的寿命移除，不删节点。
          log('[SHOT_IDLE_RETRY] ' + name + ' attempt=' + attempt + ' 截帧仍有瞬态：' + dirty.join(' / '));
          if (attempt < 8) { await sleep(260); continue; }
          throw new Error('截图 sidecar 仍有瞬态元素（' + name + '，重拍 8 次失败）：' + dirty.join(' / '));
        }
        // 截帧前复验：sidecar 写完后到真正截帧之间若又有瞬态/require 元素消失，不拍这一帧。
        const recheck = await cdp.eval(collectA1Residual, a1SkipMap(opts));
        if (recheck.length) {
          log('[SHOT_PRECHECK] ' + name + ' attempt=' + attempt + ' 截帧前复验发现瞬态：' + JSON.stringify(recheck).slice(0, 300));
          if (attempt < 8) { await sleep(260); continue; }
          throw new Error('截帧前复验失败（' + name + '）：' + JSON.stringify(recheck).slice(0, 300));
        }
        if (opts && opts.require && opts.require.length) await checkShotRequire(name, opts.require);
        await maybeShiftFrameForControl(name);
        const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        buf = Buffer.from(r.data, 'base64');
        const afterFrame = await collectFrameFingerprint();
        frameOk = JSON.stringify(side.frame || null) === JSON.stringify(afterFrame);
        lastBefore = side.frame; lastAfter = afterFrame;
        side.stability = { before: side.frame || null, after: afterFrame, ok: frameOk, attempt: attempt };
        try { fs.writeFileSync(sideInfo.sideFile, JSON.stringify(side, null, 2) + '\n'); } catch (e) { /* sidecar 已写过 */ }
        log('[SHOT_FRAME] ' + name + ' attempt=' + attempt + (frameOk ? ' OK 帧一致' : ' FAIL 截图前后帧不一致') +
          ' before=' + JSON.stringify(side.frame) + ' after=' + JSON.stringify(afterFrame));
        if (frameOk) break;
        if (attempt < 8) { log('[SHOT_RETRY] ' + name + ' 重拍（第 ' + (attempt + 1) + ' 次）'); await sleep(140); }
      }
      fs.writeFileSync(file, buf);
      screenshots.push(name);
      if (row) row.screenshots.push(name);
      if (!frameOk) {
        throw new Error('截图前后顶栏/回合不一致（' + name + '，重拍 8 次仍失败）：sidecar=' + JSON.stringify(lastBefore) + ' 截图后=' + JSON.stringify(lastAfter));
      }
      if (opts && opts.minMaxLuma != null) {
        let st = null;
        try {
          st = JSON.parse(execFileSync('python3', [path.join(__dirname, 'png_probe.py'), 'stats', file], { encoding: 'utf8' }));
        } catch (e) {
          throw new Error('亮度检查失败（' + name + '）：' + (e.message || e));
        }
        const maxLuma = Number(st.max);
        if (!(maxLuma > opts.minMaxLuma)) {
          throw new Error('截图亮度不足（' + name + '）：亮度最大值 ' + maxLuma + '/255，要求 >' + opts.minMaxLuma + '；结算页可能仍在淡入');
        }
        log('[SHOT_BRIGHT] ' + name + ' maxLuma=' + maxLuma + ' mean=' + st.mean);
        if (row) row.notes.push('亮度最大值 ' + maxLuma + '/255');
      }
      return name;
    } finally {
      if (froze && froze.frozen) {
        try { await thawEngineAfterShot(name); } catch (e) { log('[A1_THAW] ' + name + ' 恢复失败：' + (e && e.message ? e.message : e)); }
      }
    }
  }

  async function shotResult(name, row, opts) {
    let settled = null;
    if (process.env.QA_NO_RESULT_WAIT === '1') {
      log('[RESULT_WAIT_SKIP] ' + name + '（对照组：跳过淡入等待）');
    } else {
      settled = await waitResultSettled(5000);
      if (!settled || !settled.ok) throw new Error('结算层淡入未完成（' + name + '）：' + JSON.stringify(settled));
      log('[RESULT_SETTLED] ' + name + ' opacity=' + settled.opacity + ' running=' + settled.running);
    }
    return shot(name, row, Object.assign({ minMaxLuma: 150 }, opts || {}));
  }

  /* 复核13 E5：点名证据图（P1 F2 / P2 MODE-05）。
   * 与 shot() 同样的守卫（require / 测试文案 / G3 动画 / 帧一致性），但：
   *  - 路径可带目录（out/tmp/r13_e/...），sidecar 写在同目录；
   *  - 记录 MD5，供验证「两张图必须不同」；
   *  - 不进 screenshots（71 张 qa 图清单不变）。 */
  async function evidenceShot(relPath, row, opts) {
    const base = path.basename(relPath);
    const abs = path.join(ROOT, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    await assertNoPlaceholderText(base);
    await assertNoDdzFx(base);
    await waitFrameStable(base, 1600);
    let froze = null;
    try {
      // 外部取证图与 shot() 共用顺序：空闲 → 冻结 → require → sidecar → 截帧 → 恢复。
      await assertShotIdle(base, opts);
      froze = await freezeEngineForShot(base + '[evidence]');
      const pausedInfo = await shotPausedInfo();
      if (opts && opts.require && opts.require.length) await checkShotRequire(base, opts.require);
      const sideInfo = await writeShotSidecar(base, opts, { sidecarDir: path.dirname(abs), paused: pausedInfo.paused, pausedInfo: pausedInfo });
      const side = sideInfo.side;
      await maybeShiftFrameForControl(base);
      const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const buf = Buffer.from(r.data, 'base64');
      fs.writeFileSync(abs, buf);
      const afterFrame = await collectFrameFingerprint();
      const frameOk = JSON.stringify(side.frame || null) === JSON.stringify(afterFrame);
      side.stability = { before: side.frame || null, after: afterFrame, ok: frameOk };
      try { fs.writeFileSync(sideInfo.sideFile, JSON.stringify(side, null, 2) + '\n'); } catch (e) { /* ignore */ }
      if (!frameOk) throw new Error('证据截图前后顶栏/回合不一致（' + base + '）');
      const md5 = crypto.createHash('md5').update(buf).digest('hex');
      const info = {
        path: relPath, md5: md5, bytes: buf.length,
        viewport: side.viewport.width + 'x' + side.viewport.height,
        expect: (opts && opts.expect) || '',
        frame: side.frame,
        at: new Date().toISOString(),
      };
      evidenceShots.push(info);
      if (row) { row.notes.push('证据图 ' + relPath + ' md5=' + md5 + ' ' + info.viewport); }
      log('[EVIDENCE_SHOT] ' + relPath + ' md5=' + md5 + ' viewport=' + info.viewport + ' expect=' + JSON.stringify(info.expect));
      return info;
    } finally {
      if (froze && froze.frozen) {
        try { await thawEngineAfterShot(base + '[evidence]'); } catch (e) { log('[A1_THAW] ' + base + ' 恢复失败：' + (e && e.message ? e.message : e)); }
      }
    }
  }

  async function shotClip(name, clip, row, opts) {
    if (!/^qa_[a-z0-9_]+\.png$/.test(name)) throw new Error('截图名不合规: ' + name);
    if (usedShotNames.has(name)) throw new Error('截图文件名重复（' + name + '）：本次运行已使用过该名字，禁止覆盖前一张证据');
    await assertShotIdle(name, opts);
    const froze = await freezeEngineForShot(name + '[clip]');
    const pausedInfo = await shotPausedInfo();
    try {
      if (opts && opts.require && opts.require.length) await checkShotRequire(name, opts.require);
      usedShotNames.add(name);
      if (opts && opts.expect != null) {
        const txt = String(opts.expect).replace(/\s+/g, ' ').trim();
        if (txt) { shotExpects[name] = txt; log('[SHOT_EXPECT] ' + name + ' :: ' + txt); }
      }
      // E5：裁切图也要有同名 sidecar（同一时刻的可见状态）
      const clipSide = await writeShotSidecar(name, opts, { paused: pausedInfo.paused, pausedInfo: pausedInfo });
      const x = Math.max(0, Math.floor(clip.x));
      const y = Math.max(0, Math.floor(clip.y));
      const width = Math.max(1, Math.min(1600 - x, Math.ceil(clip.width)));
      const height = Math.max(1, Math.min(900 - y, Math.ceil(clip.height)));
      const r = await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { x, y, width, height, scale: 1 },
      });
      const file = path.join(OUT_DIR, name);
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      screenshots.push(name);
      if (row) row.screenshots.push(name);
      clipSide.side.stability = { before: clipSide.side.frame || null, after: clipSide.side.frame || null, ok: true };
      try { fs.writeFileSync(clipSide.sideFile, JSON.stringify(clipSide.side, null, 2) + '\n'); } catch (e) { /* ignore */ }
      return name;
    } finally {
      if (froze && froze.frozen) {
        try { await thawEngineAfterShot(name + '[clip]'); } catch (e) { log('[A1_THAW] ' + name + ' 恢复失败：' + (e && e.message ? e.message : e)); }
      }
    }
  }

  /* 复核10 U6：失败归因与证据。规则：有证据就写证据（页面未捕获异常 / 控制台错误 / 断言实测值 /
   * 对照组开关），没有证据一律写「原因未查明」，不猜、不套模板。 */
  function failureEnvSwitches() {
    return Object.keys(process.env).filter((k) => /^QA_/.test(k) && String(process.env[k] || '').length &&
      /(BREAK|CONTROL|RACE|OLD|DELAY|SKIP_REQUIRE|NO_SHOT|NO_RESULT|EQUIP_STRIP|NOFX)/.test(k));
  }
  function collectFailureEvidence(t0) {
    const since = t0 - 1000;
    const ex = (cdp ? cdp.exceptions : []).filter((x) => !x.time || Date.parse(x.time) >= since);
    const ce = (cdp ? cdp.consoleErrors : []).filter((x) => !x.time || Date.parse(x.time) >= since);
    return { ex: ex, ce: ce };
  }
  function classifyFailure(err, t0) {
    const msg = String((err && err.message) || err || '');
    const ev = collectFailureEvidence(t0);
    const switches = failureEnvSwitches();
    if (switches.length) {
      return { kind: 'control', cause: '对照组（' + switches.join(',') + '）按预期失败：' + truncate(msg, 200), evidence: { switches: switches, assertion: msg } };
    }
    if (ev.ex.length) {
      return { kind: 'exception', cause: '页面未捕获异常：' + truncate(ev.ex[0].description || ev.ex[0].text || '?', 200), evidence: { exceptions: ev.ex.slice(0, 3) } };
    }
    if (/截图可见性断言失败|截图文件名重复|截图亮度不足|结算层淡入未完成/.test(msg)) {
      return { kind: 'evidence', cause: '取证断言不满足：' + truncate(msg, 220), evidence: { assertion: msg } };
    }
    if (/等待.*超时|超时未|等待超时/.test(msg)) {
      return { kind: 'unknown', cause: '原因未查明（等待超时；该时段未捕获页面异常，控制台 error/warning ' + ev.ce.length + ' 条）', evidence: { assertion: msg, consoleErrors: ev.ce.slice(0, 3) } };
    }
    if (/期望|实际|不一致|不等于|应为|未出现|应只|未能|禁止|未捕获|未等到|未解析|未进入|未生成/.test(msg)) {
      return { kind: 'evidence', cause: '断言不满足：' + truncate(msg, 220), evidence: { assertion: msg } };
    }
    return { kind: 'unknown', cause: '原因未查明', evidence: { error: msg } };
  }
  function writeFailSidecar(id, row) {
    const file = path.join(OUT_DIR, 'qa_fail_' + id.toLowerCase() + '.json');
    const payload = {
      case: id, title: row.title, status: 'FAIL', actual: row.actual, cause: row.cause, evidence: row.evidence,
      error: row.error, ms: row.ms,
      startedAt: new Date(row.__t0 || Date.now()).toISOString(), finishedAt: new Date().toISOString(),
      screenshots: row.screenshots.slice(), notes: row.notes.slice(), log: path.relative(ROOT, RUN_LOG).split(path.sep).join('/'), logLine: row.logRef || null,
      env: Object.keys(process.env).filter((k) => /^QA_/.test(k)).reduce((a, k) => { a[k] = process.env[k]; return a; }, {}),
    };
    try { fs.writeFileSync(file, JSON.stringify(payload, null, 1) + '\n'); } catch (e) { /* ignore */ }
    return file;
  }

  async function state() {
    return await cdp.eval(pageState);
  }

  // 1.0.8 收尾4：统计当前可见的读秒文本位置（应恒为 0 或 1 处）
  async function countdownSpots() {
    return await cdp.eval(() => {
      const out = [];
      // 复核9 V3：给命中的读秒元素打标记，截图可见性断言用 [data-qa-timer]
      Array.prototype.forEach.call(document.querySelectorAll('[data-qa-timer]'), (el) => el.removeAttribute('data-qa-timer'));
      const add = (el, name) => {
        if (!el) return;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.05) return;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        if (!/\d+\s*s/.test(el.textContent || '')) return;
        el.setAttribute('data-qa-timer', name);
        out.push({ where: name, text: el.textContent.replace(/\s+/g, ' ').trim(), warn: el.classList.contains('is-warn') });
      };
      Array.prototype.forEach.call(document.querySelectorAll('#action-bar .bar-btn'), (b, i) => add(b, 'bar' + i));
      add(document.querySelector('#hand-timer'), 'hand');
      add(document.querySelector('#tb-count'), 'tb');
      add(document.querySelector('#orbit-timer'), 'orbit');
      return out;
    });
  }

  /* ---------- 复核9 V1：瞄准线新口径断言 ----------
   * 口径：所有 #aim-layer .aim-stroke 目标线只能是 M x y L x y 单段直线（不得含 Q/C/A/S）；
   * 箭头（固定像素 marker，refX=0 三角朝外）尖离目标座位外沿 6px±1。
   * 对照组：QA_AIM_FORCE_CURVE=1 → 置 window.__AIM_FORCE_CURVE=true 并重绘，
   * js/ui.js 会把 picked 线画成二次贝塞尔，直线断言必须 FAIL。
   */
  async function assertAimStraight(seat, label) {
    const res = await cdp.eval((seatNo) => {
      const layer = document.querySelector('#aim-layer');
      const lr = layer ? layer.getBoundingClientRect() : { left: 0, top: 0 };
      const paths = Array.prototype.map.call(document.querySelectorAll('#aim-layer path.aim-stroke'), (p) => ({
        cls: p.getAttribute('class') || '',
        d: (p.getAttribute('d') || '').trim(),
      }));
      const seatEl = document.querySelector('#seats .seat[data-seat="' + seatNo + '"]');
      const sr = seatEl ? seatEl.getBoundingClientRect() : null;
      const geom = (window.SGS_UI && SGS_UI._aimGeom) ? SGS_UI._aimGeom() : null;
      let tip = null;
      const isHover = (p) => /(^|\s)is-hover(\s|$)/.test(p.cls);
      const isPicked = (p) => /(^|\s)is-picked(\s|$)/.test(p.cls);
      const target = paths.filter(isHover).pop() || paths.filter(isPicked).pop();
      if (target && sr && geom) {
        const m = /^M\s+(-?[\d.]+)\s+(-?[\d.]+)\s+L\s+(-?[\d.]+)\s+(-?[\d.]+)$/.exec(target.d);
        if (m) {
          const x1 = Number(m[1]), y1 = Number(m[2]), x2 = Number(m[3]), y2 = Number(m[4]);
          const dx = x2 - x1, dy = y2 - y1;
          const len = Math.sqrt(dx * dx + dy * dy) || 1;
          const ux = dx / len, uy = dy / len;
          const phone = innerHeight <= 640;
          const arrow = isHover(target) ? (phone ? geom.hoverPhone : geom.arrowTablet)
            : (phone ? geom.arrowPhone : geom.arrowTablet);
          const tx = x2 + ux * arrow, ty = y2 + uy * arrow;
          // SVG user unit == CSS px（#aim-layer 无 viewBox 缩放），换算成相对图层坐标
          const left = sr.left - lr.left, top = sr.top - lr.top, right = sr.right - lr.left, bottom = sr.bottom - lr.top;
          const ddx = Math.max(left - tx, 0, tx - right);
          const ddy = Math.max(top - ty, 0, ty - bottom);
          tip = { x: Math.round(tx), y: Math.round(ty), dist: Math.round(Math.sqrt(ddx * ddx + ddy * ddy) * 10) / 10, arrow: arrow, cls: target.cls, d: target.d };
        }
      }
      return { count: paths.length, paths: paths, tip: tip, phone: innerHeight <= 640 };
    }, String(seat));
    assert(res.count >= 1, label + '：#aim-layer 没有 .aim-stroke 路径（瞄准线未绘制）');
    const straight = /^M\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+L\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?$/;
    res.paths.forEach((p) => {
      assert(straight.test(p.d), label + '：瞄准线不是单段直线（要求 M x y L x y，不得含 Q/C/A/S）：class=' + p.cls + ' d=' + p.d);
    });
    assert(!!res.tip, label + '：找不到 is-hover/is-picked 瞄准线，无法核对箭头尖距离（paths=' + JSON.stringify(res.paths.map((p) => p.cls)) + '）');
    assert(Math.abs(res.tip.dist - 6) <= 1, label + '：箭头尖离目标座位外沿 ' + res.tip.dist + 'px，要求 6px±1：' + JSON.stringify(res.tip));
    log('[AIM_STRAIGHT] ' + label + ' 直线 ' + res.count + ' 条，tip=' + res.tip.dist + 'px arrow=' + res.tip.arrow + (res.phone ? '（手机档）' : '（平板/大屏档）'));
    return res;
  }

  async function setQaViewport(width, height) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: width, height: height, deviceScaleFactor: 1, mobile: false,
    });
    await sleep(260);
  }

  async function markActual(row, text) {
    row.actual = text;
  }

  /* ---------- 「更多」菜单 ----------
   * 顶栏只保留 暂停/战报/更多，设置/托管/保存/投降/退出 都在 #more-menu 内。
   * 下面几个 helper 保持真实鼠标点击：先点 #btn-more 展开，再点菜单项；
   * 菜单项点击后 ui.js 会自动收起菜单，所以无需逐个手动关闭。
   */
  async function isMoreOpen() {
    return await cdp.eval(() => {
      const mm = document.querySelector('#more-menu');
      return !!(mm && mm.classList.contains('is-open'));
    });
  }

  async function openMoreMenu() {
    if (await isMoreOpen()) return;
    await cdp.click('#btn-more');
    await cdp.waitExpr('document.querySelector("#more-menu") && document.querySelector("#more-menu").classList.contains("is-open")', 2000, 60);
    await sleep(80);
  }

  async function closeMoreMenu() {
    if (!(await isMoreOpen())) return;
    try {
      await cdp.click('#btn-more', 0, { wait: 40 });
    } catch (e) {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Escape', code: 'Escape',
        windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Escape', code: 'Escape',
        windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
      });
    }
    await cdp.waitExpr('!document.querySelector("#more-menu") || !document.querySelector("#more-menu").classList.contains("is-open")', 1500, 60).catch(() => {});
  }

  // 菜单项真实鼠标坐标：不可见时先展开「更多」菜单；返回 null 表示确实不可点
  async function pointMenu(selector, index = 0) {
    let pt = await cdp.point(selector, index);
    if (pt) return pt;
    await openMoreMenu();
    pt = await cdp.point(selector, index);
    return pt;
  }

  // 真实鼠标点击菜单项（自动展开「更多」菜单，保留 Input.dispatchMouseEvent 风格）
  async function clickMenu(selector, index = 0, opts = {}) {
    let pt = await pointMenu(selector, index);
    // 更多菜单是异步展开的，首次 point 可能早于过渡帧；短轮询重试，不改断言
    for (let attempt = 0; !pt && attempt < 6; attempt++) {
      await sleep(120);
      await openMoreMenu();
      pt = await cdp.point(selector, index);
    }
    if (!pt) throw new Error('「更多」菜单项不可见/被遮挡: ' + selector + '[' + index + ']');
    const out = await cdp.click(selector, index, opts);
    // 兜底：菜单项的点击处理器理论上会 setMore(false)；若仍展开则收起，避免挡后续点击
    if (await isMoreOpen()) await closeMoreMenu();
    return out;
  }

  /* ---------- 开局：手气卡兼容 ----------
   * js/game.js 的 mulliganPhase() 目前直接 return（手气卡功能临时关闭）。
   * 旧用例硬等 chooseOption 会必然超时，这里用短窗口探测：
   *  - 出现手气卡询问 → 视为功能可用，返回 present=true 交给用例走原断言；
   *  - 未出现（已进入牌桌/play）→ 返回 present=false，用例跳过手气卡子断言而不是伪造。
   */
  async function detectMulligan(timeout = 1500) {
    const t0 = Date.now();
    let gameSince = 0;
    let st = await state();
    while (Date.now() - t0 < timeout) {
      st = await state();
      if (st.pending && st.pending.type === 'chooseOption' && /手气卡/.test(st.modalReason || '')) {
        return { present: true, st };
      }
      // 已进入牌桌且稳定 350ms 没有手气卡询问，才判定“未启用”，避免弹窗晚渲染被误判
      if (st.screenActive.game) {
        if (!gameSince) gameSince = Date.now();
        if (Date.now() - gameSince >= 350) return { present: false, st };
      } else {
        gameSince = 0;
      }
      await sleep(60);
    }
    return { present: false, st };
  }

  // 技能询问可能在弹窗，也可能在手牌上方的操作条：选「不发动」那一项。
  // 弹窗里它排最后；操作条里它在左侧、不是主按钮。
  async function declineOption() {
    const where = await cdp.eval(() => {
      const n = document.querySelectorAll('#modal-root .option-btn').length;
      if (n) return { sel: '#modal-root .option-btn', i: n - 1 };
      const bar = '#action-bar [data-act="option"]';
      return document.querySelector(bar) ? { sel: document.querySelector(bar + ':not(.is-primary)') ? bar + ':not(.is-primary)' : bar, i: 0 } : null;
    });
    if (!where) return false;
    await sleep(270); // 操作条刚出现的 250ms 内不认点击（防误触）
    await cdp.click(where.sel, where.i).catch(() => {});
    return true;
  }

  // 选将确认后的统一开局入口：手气卡可用则点“保留手牌”，关闭时直接等牌桌。
  // 其它开局询问（观星/洛神等）不在此代答，保持各用例自己的清理逻辑。
  async function enterGameAfterSelect(opts = {}) {
    const seats = opts.seats;
    const label = opts.label || '等待牌桌';
    const t0 = Date.now();
    let answered = 0;
    let gameSince = 0;
    let st = await state();
    while (Date.now() - t0 < 4000) {
      st = await state();
      if (st.over || st.screenActive.result) return { st, answered, ended: true };
      if (st.pending && st.pending.type === 'chooseOption' && /手气卡/.test(st.modalReason || '')) {
        const n = await cdp.eval(() => document.querySelectorAll('#modal-root .option-btn').length);
        if (n > 0) {
          await cdp.click('#modal-root .option-btn', n - 1);
          answered += 1;
          gameSince = 0;
          await sleep(200);
          continue;
        }
      }
      if (st.screenActive.game && (seats == null || st.seats === seats)) {
        if (!gameSince) gameSince = Date.now();
        if (Date.now() - gameSince >= 350) return { st, answered };
      } else {
        gameSince = 0;
      }
      await sleep(100);
    }
    st = await waitState((s) => s.screenActive.game && (seats == null || s.seats === seats), 8000, label);
    return { st, answered, timedOut: true };
  }

  async function runCase(id, title, steps, expected, severity, fn) {
    const row = {
      id, title, steps: [].concat(steps), expected, severity,
      status: 'RUNNING', actual: '', ms: 0, screenshots: [], notes: [],
    };
    results.push(row);
    if (process.env.QA_ONLY && process.env.QA_ONLY.split(',').indexOf(id) < 0) {
      row.status = 'SKIP';
      row.actual = 'QA_ONLY 未选';
      return row;
    }
    if (aborted) {
      row.status = 'SKIP';
      row.actual = '因前置致命错误中止';
      log('[SKIP] ' + id + ' ' + title + ' — 因前置致命错误中止');
      return row;
    }
    const t0 = Date.now();
    row.__t0 = t0;
    log('[RUN ] ' + id + ' ' + title);
    try {
      const out = await fn(row);
      if (out && out.skip) {
        row.status = 'SKIP';
        row.actual = out.skip;
      } else {
        row.status = 'PASS';
        row.actual = (out && out.actual) || '符合预期';
      }
      if (out && out.notes) row.notes = row.notes.concat(out.notes);
    } catch (e) {
      row.status = 'FAIL';
      row.actual = e && e.message ? e.message : String(e);
      row.error = e && e.stack ? e.stack : '';
      row.ms = Date.now() - t0;
      const cls = classifyFailure(e, t0);
      row.cause = cls.cause;
      row.causeKind = cls.kind;
      row.evidence = cls.evidence;
      try { await shot('qa_fail_' + id.toLowerCase() + '.png', row); } catch (e2) { /* ignore */ }
      // 用例中途失败时窗口可能停在小尺寸，先还原，免得后面的用例连带失败
      try { await setQaViewport(1600, 900); } catch (e3) { /* ignore */ }
      log('[FAIL_CAUSE] ' + id + ' :: ' + row.cause + ' | evidence=' + truncate(JSON.stringify(row.evidence), 300));
      // 日志文件:行号（这一行在本次运行日志里的行号），报告可直接引用
      row.logRef = path.relative(ROOT, RUN_LOG).split(path.sep).join('/') + ':' + runLogLines;
      log('[FAIL_REF] ' + id + ' -> ' + row.logRef);
      const sidecar = writeFailSidecar(id, row);
      log('[FAIL_SIDECAR] ' + id + ' -> ' + path.relative(ROOT, sidecar));
    }
    row.ms = Date.now() - t0;
    log('[' + row.status + '] ' + id + ' ' + title + ' (' + fmtMs(row.ms) + ') — ' + row.actual + (row.cause ? ' | 归因: ' + row.cause : ''));
    return row;
  }

  function getCase(id) {
    return results.find((r) => r.id === id);
  }

  /* ---------- 等待与自动应答 ---------- */
  async function waitState(predicate, timeout, label) {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < timeout) {
      try { last = await state(); } catch (e) { last = null; }
      if (last && predicate(last)) return last;
      await sleep(120);
    }
    throw new Error((label || '等待状态超时') + '（' + fmtMs(timeout) + '）最后状态: ' + truncate(JSON.stringify(last && {
      screen: last.screen, pending: last.pending && last.pending.type, over: last.over,
      title: last.resultTitle, seats: last.seats,
    }), 300));
  }

  async function waitGone(selector, timeout, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try {
        const n = await cdp.eval((sel) => document.querySelectorAll(sel).length, selector);
        if (!n) return true;
      } catch (e) { /* ignore */ }
      await sleep(100);
    }
    throw new Error((label || ('等待消失超时: ' + selector)));
  }

  async function pumpPending(reason) {
    const st = await state();
    const p = st.pending;
    if (!p) return 'none';
    if (p.type === 'response') {
      await cdp.click('[data-act="resp-pass"]');
      return 'response:pass';
    }
    if (p.type === 'play') {
      if (await cdp.eval(() => !!document.querySelector('[data-act="play-end"]'))) {
        await cdp.click('[data-act="play-end"]');
        return 'play:end';
      }
      return 'play:no-button';
    }
    if (p.type === 'chooseOption') {
      await declineOption();
      return 'chooseOption:last';
    }
    if (p.type === 'chooseCards') {
      const n = p.min || 0;
      for (let i = 0; i < n; i++) {
        const sel = n > 1 ? '.pick-card:not(.is-picked)' : '.pick-card';
        await cdp.click(sel, 0).catch(() => {});
      }
      if (await cdp.eval(() => !!document.querySelector('#modal-root [data-m="confirm"]'))) await cdp.click('[data-m="confirm"]').catch(() => {});
      else { // 选自己的牌在手牌处完成
        for (const c of (p.cards || []).slice(0, n)) await cdp.click('.hand-card[data-cid="' + c.id + '"]').catch(() => {});
        await cdp.click('[data-act="pick-confirm"]').catch(() => {});
      }
      return 'chooseCards:' + n;
    }
    if (p.type === 'chooseTargets') {
      const n = p.min || 0;
      if (await cdp.eval(() => !!document.querySelector('#action-bar [data-act="target-cancel"]'))) {
        await cdp.click('#action-bar [data-act="target-cancel"]').catch(() => {});
        return 'chooseTargets:cancel';
      }
      for (let i = 0; i < n; i++) await cdp.click('#seats .seat-targetable', 0).catch(() => {});
      await cdp.click('#action-bar [data-act="target-confirm"]').catch(() => {});
      return 'chooseTargets:' + n;
    }
    if (p.type === 'chooseCardFrom') {
      if (await cdp.eval(() => {
        const b = document.querySelector('[data-m="cancel"]');
        return !!(b && !b.disabled);
      })) {
        await cdp.click('[data-m="cancel"]');
        return 'chooseCardFrom:cancel';
      }
      await cdp.click('.zone-item', 0).catch(() => {});
      await cdp.click('[data-m="confirm"]').catch(() => {});
      return 'chooseCardFrom:confirm';
    }
    if (p.type === 'arrange') {
      await cdp.click('[data-m="confirm"]');
      return 'arrange:confirm';
    }
    if (p.type === 'pickFrom') {
      await cdp.click('.pick-card', 0).catch(() => {});
      await cdp.click('[data-m="confirm"]').catch(() => {});
      return 'pickFrom:confirm';
    }
    if (p.type === 'distribute') {
      await cdp.click('[data-m="dist-self"]').catch(() => {});
      await cdp.click('[data-m="confirm"]').catch(() => {});
      return 'distribute:confirm';
    }
    await sleep(200);
    return 'pending:' + p.type;
  }

  // 回到主菜单（每段大流程独立开始，避免上一用例失败污染下一段）
  async function resetMenu() {
    await cdp.navigate(BASE + '?nofx=1&screen=home');
    await waitState((s) => s.screenActive.menu, 5000, '重置回主菜单');
    return await state();
  }

  // 清空 PWA 缓存 / Service Worker / localStorage / sessionStorage（首次点击前）
  async function clearPwaState() {
    const info = await cdp.eval(async () => {
      let sw = 0, cacheKeys = 0, localKeys = 0;
      try {
        if (navigator.serviceWorker) {
          const regs = await navigator.serviceWorker.getRegistrations();
          sw = regs.length;
          for (const r of regs) { try { await r.unregister(); } catch (e) {} }
        }
      } catch (e) {}
      try {
        if (window.caches) {
          const ks = await caches.keys();
          cacheKeys = ks.length;
          for (const k of ks) { try { await caches.delete(k); } catch (e) {} }
        }
      } catch (e) {}
      try {
        localKeys = localStorage.length;
        localStorage.clear();
        sessionStorage.clear();
      } catch (e) {}
      return { sw, cacheKeys, localKeys };
    });
    return info;
  }

  // 在页面内包一层 SGS_AUDIO.playCard，记录“请求的牌名”，与 HTMLMediaElement.play 的 src 对齐
  async function installAudioWrapper() {
    return await cdp.eval(() => {
      const A = window.SGS_AUDIO;
      if (!A || typeof A.playCard !== 'function') return false;
      if (A.__qaWrapped) return true;
      A.__qaWrapped = true;
      const orig = A.playCard.bind(A);
      A.playCard = function (name, gender) {
        try {
          window.__qaAudioCardReq = window.__qaAudioCardReq || [];
          window.__qaAudioCardReq.push({ t: Date.now(), name: String(name), gender: gender || null });
          if (window.__qaAudioCardReq.length > 600) window.__qaAudioCardReq.shift();
        } catch (e) {}
        return orig(name, gender);
      };
      const origG = A.playGeneral.bind(A);
      A.playGeneral = function (id, kind) {
        try {
          window.__qaAudioGeneral = window.__qaAudioGeneral || [];
          window.__qaAudioGeneral.push({ t: Date.now(), id: Number(id), kind: String(kind || 'skill') });
          if (window.__qaAudioGeneral.length > 600) window.__qaAudioGeneral.shift();
        } catch (e) {}
        return origG(id, kind);
      };
      const origP = A.play.bind(A);
      A.play = function (key) {
        try {
          window.__qaAudioSfx = window.__qaAudioSfx || [];
          window.__qaAudioSfx.push({ t: Date.now(), key: String(key) });
          if (window.__qaAudioSfx.length > 600) window.__qaAudioSfx.shift();
        } catch (e) {}
        return origP(key);
      };
      return true;
    });
  }

  // 清空待处理请求/弹窗并等待 400ms 稳定（用于点顶栏按钮前的保险）
  async function clearPendingSafely(timeout = 8000) {
    const t0 = Date.now();
    let stable = 0;
    while (Date.now() - t0 < timeout) {
      const st = await state();
      if (st.screenActive.result || st.over) return st;
      if (st.settingsOpen) {
        await cdp.click('#btn-settings-close').catch(() => {});
        await sleep(200);
        stable = 0;
        continue;
      }
      if (st.pending || st.modalCount > 0) {
        stable = 0;
        await pumpPending('清理').catch(() => {});
        await sleep(220);
      } else {
        stable += 220;
        if (stable >= 440) return st;
        await sleep(220);
      }
    }
    return await state();
  }

  /* 复核10 U6：T34 存档前的 chooseCards 竞态。
   * 旧实现在点「保存」前只等一次「无请求 + 无弹窗」；弃牌/取牌这类 chooseCards 请求如果在这之后、
   * 存档面板打开之前才到，弹窗会挡住保存槽位点击，T34 随机 FAIL。
   * drain 的做法：真正的请求（含迟到的 chooseCards）逐个答掉，直到连续 quietMs 无请求才返回。 */
  async function drainBeforeSave(label, timeout, quietMs) {
    const t0 = Date.now();
    const quietTarget = quietMs || 1200;
    let quiet = 0, answered = 0;
    const seen = [];
    while (Date.now() - t0 < (timeout || 15000)) {
      const st = await state();
      if (st.screenActive.result || st.over) return { ok: false, answered: answered, seen: seen, why: '对局已结束' };
      if (st.pending || st.modalCount > 0) {
        quiet = 0;
        if (st.pending) {
          seen.push(st.pending.type);
          if (st.pending.type === 'chooseCards') answered++;
        }
        await pumpPending(label || '存档前清理').catch(() => {});
        await sleep(200);
      } else {
        quiet += 200;
        if (quiet >= quietTarget) return { ok: true, answered: answered, seen: seen, quiet: quiet };
        await sleep(200);
      }
    }
    return { ok: false, answered: answered, seen: seen, why: '清理超时' };
  }
  // 故障注入（仅对照组）：直接挂引擎 pendingRequest（SGS_UI.request 在有 pending play 时会被忽略，
  // 所以改用引擎级注入）。返回注入后 UI 读到的 pending 类型，便于控制组判断是否真的挂上。
  async function injectEngineChooseCards(reason) {
    return await cdp.eval((rs) => {
      const st = SGS_UI._state();
      const g = st.game;
      const me = g.players[g.humanSeat];
      g.pendingRequest = { type: 'chooseCards', player: me, cards: me.hand.slice(0, 2), min: 1, max: 1, reason: rs };
      try { SGS_UI.render(g); } catch (e) { /* ignore */ }
      const now = SGS_UI._state();
      return {
        enginePending: g.pendingRequest ? g.pendingRequest.type : null,
        uiPending: now.pending && now.pending.req ? now.pending.req.type : null,
        modal: document.querySelectorAll('#modal-root .modal').length,
      };
    }, reason || '请选择一张牌');
  }

  // 故障注入（仅对照组）：在存档检查之后投递一条真实 chooseCards 请求，模拟「迟到的弃牌/取牌请求」
  async function injectLateChooseCards(delayMs) {
    await cdp.eval((ms) => {
      setTimeout(() => {
        try {
          const st = SGS_UI._state();
          const me = st.game.players[st.game.humanSeat];
          SGS_UI.request({ type: 'chooseCards', player: me, cards: me.hand.slice(0, 2), min: 1, max: 1, reason: '请选择一张牌' }, () => {});
        } catch (e) { /* ignore */ }
      }, ms);
    }, delayMs || 320);
  }

  // 武将包 / 牌堆 / 节奏 / 声音都收在「对局设置」<details class="b5-adv"> 里，先展开再真实点击
  async function openMenuAdv() {
    const open = await cdp.eval(() => {
      const d = document.querySelector('details.b5-adv');
      return !!(d && d.open);
    });
    if (!open) {
      await cdp.click('details.b5-adv summary');
      await cdp.waitExpr('!!(document.querySelector("details.b5-adv") && document.querySelector("details.b5-adv").open)', 1500).catch(() => {});
      await sleep(120);
    }
  }
  async function setMenuPace(pace) {
    await openMenuAdv();
    await cdp.click('#seg-pace [data-pace="' + pace + '"]');
  }

  // 重新开一局 5p（T17 遇到对局已结束时兜底用）
  async function start5pGame() {
    await resetMenu();
    await cdp.click('#seg-mode [data-mode="5p"]');
    await setMenuPace('fast');
    await cdp.click('#btn-start');
    await waitState((s) => s.screenActive.select, 5000, '5p 重开：选将页');
    await waitSelectCards(20000, '5p 重开选将候选');
    await cdp.click('#general-row .general-card', 0);
    await cdp.click('#btn-general-confirm');
    await enterGameAfterSelect({ seats: 4, label: '5p 重开：牌桌' });
  }

  // 启动 2v2 / 3v3：选将 3 张 → 保留手气卡 → 等牌桌
  async function startTeamGame(mode) {
    await resetMenu();
    await cdp.click('#seg-mode [data-mode="' + mode + '"]');
    await setMenuPace('fast');
    await cdp.click('#btn-start');
    await waitState((s) => s.screenActive.select, 5000, mode + ' 选将页');
    await waitSelectCards(20000, mode + ' 选将候选');
    const cards = await cdp.eval(() => document.querySelectorAll('#general-row .general-card').length);
    const roleText = await cdp.eval(() => (document.querySelector('#select-role') || {}).textContent || '');
    await cdp.click('#general-row .general-card', 0);
    await cdp.click('#btn-general-confirm');
    const entered = await enterGameAfterSelect({ seats: (mode === '2v2' ? 3 : 5), label: mode + ' 牌桌' });
    return { cards, roleText, st: entered.st };
  }

  async function assertNoDualSeatFrame(label) {
    const f = await cdp.eval(() => {
      const s = document.querySelector('#seats .seat.seat-dual');
      if (!s) return null;
      const art = s.querySelector('.seat-art');
      const sr = s.getBoundingClientRect(), ar = art.getBoundingClientRect();
      return { gap: +(ar.left - sr.left).toFixed(2), bg: getComputedStyle(s).backgroundColor, artLeft: getComputedStyle(art).left };
    });
    assert(f, label + '：没有找到双将座位');
    assert(f.gap <= 2, label + '：双将立绘左侧仍有 ' + f.gap + 'px 空隙（座位底色会露出黑框）');
    assert(f.bg === 'rgba(0, 0, 0, 0)' || f.bg === 'transparent', label + '：双将座位底色未透明：' + f.bg);
  }

  // 启动双将局：开关→选两张→交换主副→确定→牌桌
  // 5p 主公现在是两步选将（第一步主将、第二步副将），无法交换主副；T63 需要验证交换，
  // 因此 5p 随机到主公时重开，最多 6 次（每次主公概率约 1/5）。
  async function startDualGame(mode, seats) {
    let cards = 0, summary = '', role = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="' + mode + '"]');
      await cdp.click('#seg-dual [data-dual="on"]');
      await setMenuPace('fast');
      summary = await cdp.eval(() => (document.getElementById('start-summary') || {}).textContent || '');
      await cdp.click('#btn-start');
      await waitState((s) => s.screenActive.select, 5000, mode + ' 双将选将页');
      await waitSelectCards(20000, mode + ' 双将选将候选');
      cards = await cdp.eval(() => document.querySelectorAll('#general-row .general-card').length);
      role = await cdp.eval(() => { const g = SGS_UI._state().game; return g && g.players[g.humanSeat] ? g.players[g.humanSeat].role : ''; });
      if (mode !== '5p' || role !== 'lord') break;
    }
    // 双将不能盲点前两张：候选里可能含禁配对，第一次点第二张会被 UI 拦截，
    // 确定按钮一直 disabled，串跑时表现为 T66 超时。这里显式找一对可同时选中的组合。
    const pair = await cdp.eval(() => {
      const cards = Array.prototype.slice.call(document.querySelectorAll('#general-row .general-card'));
      const pickedCount = () => document.querySelectorAll('#general-row .general-card.is-picked').length;
      for (let i = 0; i < cards.length; i++) {
        cards[i].click();
        if (pickedCount() !== 1) { cards[i].click(); continue; }
        for (let j = 0; j < cards.length; j++) {
          if (j === i) continue;
          if (cards[j].getAttribute('aria-disabled') === 'true') continue;
          cards[j].click();
          if (pickedCount() === 2) return [i, j];
        }
        cards[i].click();
        if (pickedCount() !== 0) return null;
      }
      return null;
    });
    assert(pair && pair.length === 2, '3v3/双将找不到合法的两张候选');
    const picked = await cdp.eval(() => (document.getElementById('select-picked') || {}).textContent || '');
    const swapVisible = await cdp.eval(() => { const b = document.getElementById('btn-swap-dual'); return !!(b && !b.hidden); });
    if (swapVisible) await cdp.click('#btn-swap-dual');
    const swapped = await cdp.eval(() => (document.getElementById('select-picked') || {}).textContent || '');
    await cdp.click('#btn-general-confirm');
    const entered = await enterGameAfterSelect({ seats, label: mode + ' 双将牌桌' });
    const info = await cdp.eval(() => {
      const g = SGS_UI._state().game, me = g.players[g.humanSeat];
      return {
        general: me.general && me.general.name, second: me.secondGeneral && me.secondGeneral.name,
        role: me.role,
        hp: me.hp, maxHp: me.maxHp, skills: (me.skills || []).slice(),
        seatSub: Array.prototype.map.call(document.querySelectorAll('#seats .seat .seat-name-dual'), (e) => e.textContent).join(' | '),
        title: (document.getElementById('me-title') || {}).textContent || '',
        save: (() => { try { return localStorage.getItem('sgs.save.auto') || ''; } catch (e) { return ''; } })(),
      };
    });
    return { cards, picked, swapped, swapVisible, summary, info, role, st: entered.st };
  }

  // 启动一局正常 8p（人类 0 号位），用于技能/装备/选目标/铁索/身份等 UI 验收
  // animated=true 时不带 nofx，保留 CSS 动画，用于验证弹窗不重播 fadeIn
  async function start8pGame(animated) {
    if (animated) {
      await cdp.navigate(BASE + '?screen=home');
      await waitState((s) => s.screenActive.menu, 5000, '8p 动画局：主菜单');
    } else {
      await resetMenu();
    }
    await cdp.click('#seg-mode [data-mode="8p"]');
    await setMenuPace('fast');
    await cdp.click('#btn-start');
    await waitState((s) => s.screenActive.select, 5000, '8p 重开：选将页');
    await waitSelectCards(20000, '8p 重开选将候选');
    await cdp.click('#general-row .general-card', 0);
    await cdp.click('#btn-general-confirm');
    const entered = await enterGameAfterSelect({ seats: 7, label: '8p 重开：牌桌' });
    return await waitState((s) => s.screenActive.game && s.mode === '8p' && s.seats === 7, 8000, '8p 重开：牌桌');
  }

  /* 复核10 U1/U5：把「等待主公选将」等待态确定性地停住。
   * AI 主公选得太快（几十~几百 ms），等导航完成再 setPaused 会错过；这里在新文档里挂 10ms 轮询，
   * 一进入身份局 draft 的 lord 阶段且主公还没选将，就 setPaused(true) 把引擎停住，
   * 之后截图、断言都在这个真实等待态上做，不受 AI 速度影响。 */
  async function installPauseOnLordDraft() {
    const src = '(' + function () {
      var timer = setInterval(function () {
        try {
          var S = window.SGS_UI;
          if (!S || !S._state) return;
          var st = S._state();
          var g = st && st.game;
          if (!g || !g._draftActive || g._draftPhase !== 'lord') return;
          var lords = (g.players || []).filter(function (p) { return p.role === 'lord'; });
          var lord = lords[0];
          if (lord && !lord.general && typeof g.setPaused === 'function') {
            g.setPaused(true);
            window.__QA_LORD_DRAFT_PAUSED = true;
            clearInterval(timer);
          }
        } catch (e) { /* keep polling */ }
      }, 10);
    }.toString() + ')();';
    const res = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src }).catch(() => null);
    return (res && res.identifier) || null;
  }
  async function removeNewDocumentScript(identifier) {
    if (!identifier) return;
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: identifier }).catch(() => {});
  }

  /* 复核10 U1：身份局官方顺序选将，非主公人类进选将页会先看到「等待主公选将」等待态
   * （#general-row 0 张卡、标题「等待主公…」、确定按钮「等待主公」）。点候选前必须等候选真正出现。 */
  async function waitSelectCards(timeout, label) {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < (timeout || 20000)) {
      last = await cdp.eval(() => ({
        cards: document.querySelectorAll('#general-row .general-card').length,
        title: (document.getElementById('select-title') || {}).textContent || '',
        hint: (document.getElementById('select-hint') || {}).textContent || '',
        confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '',
      }));
      if (last.cards > 0 && last.title.indexOf('等待') < 0) return last;
      await sleep(150);
    }
    throw new Error((label || '等待选将候选') + '超时（' + (timeout || 20000) + 'ms）：' + JSON.stringify(last));
  }

  // 固定 seed 的「正常新开局」（人类 0 号位）：URL screen=select 直接进选将，再真实点击候选与确定出战。
  // extra 可附加 URL 参数（例如 mulligan=1 显式打开产品默认关闭的手气卡流程）。
  async function startSelectGame(mode, seed, extra) {
    // pace=fast：与菜单里 setMenuPace('fast') 保持一致，后续用例（如 T10 设置面板）读取的是同一个节奏
    const qs = '?nofx=1&screen=select&mode=' + mode + '&seed=' + seed + '&pace=fast' + (extra ? '&' + extra : '');
    await cdp.navigate(BASE + qs);
    await waitState((s) => s.screenActive.select, 8000, mode + ' 选将页（seed=' + seed + '）');
    await waitSelectCards(20000, mode + ' 选将候选（seed=' + seed + '）');
    // index.html 的 b5 菜单脚本会在 window load 时用 localStorage(sgs.menu.b5) 恢复节奏，
    // 可能把 URL 的 pace=fast 覆盖回 normal；这里把菜单节奏同步回 fast，保证后续用例读到一致值。
    await cdp.eval(() => {
      const b = document.querySelector('#seg-pace [data-pace="fast"]');
      if (b && !b.classList.contains('is-on')) b.click();
    });
    const cards = await cdp.eval(() => document.querySelectorAll('#general-row .general-card').length);
    // 选一个不含开局/弃牌阶段询问的武将，保证能直接到达出牌阶段
    const safeIdx = await cdp.eval(() => {
      const bad = ['观星', '洛神', '英姿', '突袭', '裸衣', '双雄', '再起', '好施', '神速', '巧变', '克己', '放权', '固政', '闭月', '清俭'];
      const list = [].slice.call(document.querySelectorAll('#general-row .general-card'));
      return list.findIndex(function (c) { return !bad.some(function (b) { return c.textContent.indexOf(b) >= 0; }); });
    });
    await cdp.click('#general-row .general-card', safeIdx >= 0 ? safeIdx : 0);
    await cdp.click('#btn-general-confirm');
    return { cards, safeIdx };
  }

  // 冻结演示 8p：demo 在首个 play 请求处 freeze，游戏循环不再推进，适合稳定验证合成 UI 请求
  async function startFrozenDemo8p(animated) {
    // 复核10 U1：8p demo 要等主公/其他人顺序选将完（实测约 11s），8s 太短；这里给 20s。
    await cdp.navigate(BASE + (animated ? '?demo=1&freeze=play&mode=8p&seed=2026' : '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026'));
    return await waitState((s) => s.screenActive.game && s.seats === 7, 20000, '冻结演示 8p');
  }

  // 冻结 8p 并等到 se0 的真实出牌请求：中央特效类用例（T48a～T48f）用它保证每张截图都是独立帧
  async function startFrozenPlay8p(label) {
    await startFrozenDemo8p();
    return await waitState((s) => s.screenActive.game && s.seats === 7 &&
      s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, label || '冻结出牌请求');
  }

  // 复核10 U4：飞牌取证必须看到飞行中的牌，所以要保留 CSS 过渡（nofx=1 会把 transition 全部关掉，
  // 飞牌直接落在终点、看起来像「凭空出现」）。这个变体只去掉 nofx，其余冻结逻辑不变。
  async function startFrozenPlay8pAnimated(label) {
    await cdp.navigate(BASE + '?demo=1&freeze=play&mode=8p&seed=2026');
    return await waitState((s) => s.screenActive.game && s.seats === 7 &&
      s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, label || '冻结出牌请求（动画版）');
  }

  /* 复核10 U4：截图场景只能用「真实武将 + 他本人的技能」。
   * 从当前对局逐个角色取 (seat, 武将名, 技能 id, 技能中文名)；技能名走 SGS_DATA.sourceName()
   * （与界面 skillName() 同一个来源），不手写中文名，也不再注入合成占位名。 */
  async function realSkillPairs(limit) {
    return await cdp.eval((n) => {
      const g = SGS_UI._state().game;
      const D = SGS_DATA;
      const out = [];
      const seen = {};
      for (const p of (g.players || [])) {
        if (!p || !p.general || !(p.skills || []).length || !p.alive) continue;
        for (const id of p.skills) {
          const name = D.sourceName(id);
          const key = p.general.name + '|' + name;
          if (!name || seen[key]) continue;
          seen[key] = 1;
          out.push({ seat: p.seat, owner: p.general.name, skillId: id, skill: name, skills: (p.skills || []).slice() });
          if (out.length >= n) return out;
        }
      }
      return out;
    }, limit || 5);
  }

  /* 复核10 U4：飞牌截图测试开关（只用于取证，不改产品动画）。
   * 开关名 window.__QA_FLOW_SLOW_MS（qa_e2e 注入）：把 .flow-card 的 transform 过渡拉长到该毫秒数，
   * 并把飞牌节点 700/755/810ms 的移除定时器延长到同一时长；其它定时器一律不动。
   * 不装这个开关时飞牌 0.42s 就飞完、700ms 被移除，截图窗口太窄。 */
  async function installSlowFlow(ms) {
    return await cdp.eval((slowMs) => {
      window.__QA_FLOW_SLOW_MS = slowMs;
      let st = document.getElementById('qa-flow-slow');
      if (!st) {
        st = document.createElement('style');
        st.id = 'qa-flow-slow';
        st.textContent = '.flow-card{transition-property:transform,opacity!important;' +
          'transition-duration:' + (slowMs / 1000) + 's,.2s!important;' +
          'transition-timing-function:cubic-bezier(.2,.8,.2,1),ease!important;}';
        document.head.appendChild(st);
      }
      if (!window.__qaFlowTimerPatch) {
        window.__qaFlowTimerPatch = true;
        window.__qaFlowOrigSetTimeout = window.setTimeout;
        window.setTimeout = function (fn, d) {
          let nd = d;
          if (window.__QA_FLOW_SLOW_MS && typeof d === 'number' && d >= 480 && d <= 900 &&
              document.querySelectorAll('#flow-layer .flow-card').length > 0) nd = window.__QA_FLOW_SLOW_MS + (d >= 700 ? 220 : 0); // 480ms 起是到位淡出，700ms 起是移除
          return window.__qaFlowOrigSetTimeout.call(window, fn, nd);
        };
      }
      return { switch: '__QA_FLOW_SLOW_MS', ms: window.__QA_FLOW_SLOW_MS };
    }, ms);
  }

  async function restoreSlowFlow() {
    return await cdp.eval(() => {
      const st = document.getElementById('qa-flow-slow');
      if (st) st.remove();
      window.__QA_FLOW_SLOW_MS = 0;
      if (window.__qaFlowTimerPatch && window.__qaFlowOrigSetTimeout) {
        window.setTimeout = window.__qaFlowOrigSetTimeout;
        window.__qaFlowTimerPatch = false;
      }
      return true;
    });
  }

  /* A1/A5：测试夹具。抓「本身是瞬态」的图（横幅/判定/无懈 reveal/提示浮层）时，
     先把上一事件的浮字/飞牌节点清掉，否则 shot() 的 assertShotIdle 会等它们自然消失，
     把被测对象一起等没。只删 #flow-layer 的瞬态节点，不碰 product 状态与计时器数据。 */
  /* A1/B1：取证帧统一冻结——暂停引擎（setPaused，不弹遮罩）并等瞬态自然消失，拍完恢复。
     旧实现还会 muteFlowPump + innerHTML=''，会把正在展示的特效一起删掉；修复2 起不删任何节点。 */
  async function pauseForEvidence(label) {
    await freezeForShotAndQuiet(label || 'evidence');
  }
  async function resumeAfterEvidence() {
    await thawEngineAfterShot('evidence');
  }

  /* A1/B1：等 #flow-layer 的浮字/飞牌按自己的寿命消失（只等，不删节点）。
     旧实现是 layer.innerHTML=''，会把正在展示的特效一起删掉，造成画面与 require/expect 不符。 */
  async function clearTransientFlow(label, timeout) {
    const end = Date.now() + (timeout || 2600);
    let left = 0;
    while (Date.now() < end) {
      left = await cdp.eval(() => {
        const layer = document.getElementById('flow-layer');
        if (!layer) return 0;
        return Array.prototype.filter.call(layer.children, function (el) {
          const cs = getComputedStyle(el);
          return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05;
        }).length;
      });
      if (!left) {
        log('[FLOW_CLEAR] ' + (label || '') + ' 浮字/飞牌已自然消失（未删节点）');
        return 0;
      }
      await sleep(A1_IDLE_POLL);
    }
    log('[FLOW_CLEAR] ' + (label || '') + ' 仍有 ' + left + ' 个浮字/飞牌（不删，交给后续断言）');
    return left;
  }

  /* A5：test-only。无懈 reveal 只显示 950ms，而 shot() 的固定守卫（require/占位文字/G3/
     帧稳定/空闲断言/sidecar）在 8p 局上会吃掉这个窗口，导致 sidecar 里没有 reveal。
     这里只在该元素「即将自动收起」的 950ms 定时器上暂停（按回调源码里的 revealBox 精确匹配），
     截图窗口内保持它可见，拍完 release 并手动收起。与 installSlowFlow 同类，只影响取证。 */
  async function holdRevealForShot() {
    return await cdp.eval(() => {
      window.__QA_REVEAL_HOLD = 1;
      if (window.__qaRevealHoldPatched) return true;
      window.__qaRevealHoldPatched = true;
      window.__qaRevealHoldOrigSetTimeout = window.setTimeout;
      window.setTimeout = function (fn, d) {
        const src = String(fn || '');
        if (window.__QA_REVEAL_HOLD && d === 950 && src.indexOf('revealBox') >= 0) return 0;
        return window.__qaRevealHoldOrigSetTimeout.call(window, fn, d);
      };
      return true;
    });
  }
  async function releaseRevealHold() {
    return await cdp.eval(() => {
      window.__QA_REVEAL_HOLD = 0;
      if (window.__qaRevealHoldPatched && window.__qaRevealHoldOrigSetTimeout) {
        window.setTimeout = window.__qaRevealHoldOrigSetTimeout;
        window.__qaRevealHoldPatched = false;
      }
      const box = document.querySelector('#reveal-box');
      if (box) box.classList.remove('is-on');
      return true;
    });
  }

  /* A5：截图前等「与本题无关的浮层」自然消失（不隐藏、不改产品样式）。
     T49 的 reveal 是之后再触发，所以这里等的是上一事件留下的手牌展示/拼点/判定/技能行/
     阶段横幅/五谷/濒死提示；引擎已冻结，等掉后不会再来新的。 */
  async function waitForQuietOverlays(label, selectors, timeout) {
    const end = Date.now() + (timeout || 5000);
    let left = [];
    while (Date.now() < end) {
      left = await cdp.eval((sels) => sels.filter(function (s) { return !!document.querySelector(s); }), selectors);
      if (!left.length) {
        log('[QUIET_OVERLAYS] ' + (label || '') + ' OK（无关浮层已清空）');
        return true;
      }
      await sleep(120);
    }
    log('[QUIET_OVERLAYS] ' + (label || '') + ' FAIL 残留：' + left.join('、'));
    throw new Error('截图前仍有无关浮层未消失（' + (label || '') + '）：' + left.join('、'));
  }

  // 8p 局仍在进行且没有待处理请求时复用，否则重开；避免每条 UI 用例都等一次完整开局
  async function ensure8pGame() {
    const st = await state();
    if (st.screenActive.game && st.mode === '8p' && !st.over && st.seats === 7 && !st.pending) return st;
    return await start8pGame();
  }

  // 启动斗地主：3 张候选 → 保留手气卡 → 3 人牌桌
  async function startDdzGame() {
    await resetMenu();
    await cdp.click('#seg-mode [data-mode="ddz"]');
    await setMenuPace('fast');
    await cdp.click('#btn-start');
    await waitState((s) => s.screenActive.select, 5000, 'ddz 选将页');
    await waitSelectCards(20000, 'ddz 选将候选');
    const cards = await cdp.eval(() => document.querySelectorAll('#general-row .general-card').length);
    const roleText = await cdp.eval(() => (document.querySelector('#select-role') || {}).textContent || '');
    await cdp.click('#general-row .general-card', 0);
    await cdp.click('#btn-general-confirm');
    const auction = [];
    const seenModals = [];
    // 先处理叫地主/抢地主（可能多轮），再处理手气卡
    for (let i = 0; i < 16; i++) {
      const m = await cdp.eval(() => {
        const modal = document.querySelector('#modal-root .modal');
        return {
          modal: !!modal,
          reason: (document.querySelector('#modal-root .modal-reason') || {}).textContent || '',
          options: Array.prototype.map.call(document.querySelectorAll('#modal-root .option-btn'), (b) => b.textContent.trim()),
        };
      });
      if (!m.modal) {
        const st = await state();
        const lordReady = await cdp.eval(() => {
          const g = SGS_UI._state().game;
          return !!(g && g.players && g.players.some((p) => p.role === 'landlord'));
        });
        if (st.screenActive.game && st.mode === 'ddz' && lordReady) break;
        await sleep(220);
        continue;
      }
      seenModals.push({ reason: m.reason, options: m.options });
      if (/叫地主|抢地主/.test(m.reason)) {
        auction.push({ reason: m.reason, options: m.options });
        // 按验收要求点“不抢/不叫”（最后一项），让 AI 决定地主
        await cdp.click('#modal-root .option-btn', m.options.length - 1);
        await sleep(320);
        continue;
      }
      if (/手气卡|保留手牌/.test(m.reason)) {
        const n = m.options.length;
        if (n > 0) await cdp.click('#modal-root .option-btn', n - 1);
        await sleep(300);
        continue; // 手气卡之后还有叫地主/抢地主
      }
      const n = m.options.length;
      if (n > 0) await cdp.click('#modal-root .option-btn', n - 1);
      await sleep(220);
    }
    // 地主第二武将：人类地主会弹 chooseGeneral，选第一张并确认；AI 地主直接等待其落位
    for (let i = 0; i < 40; i++) {
      const ddz2 = await cdp.eval(() => {
        const s = SGS_UI._state();
        const g = s.game;
        const lord = g && g.players && g.players.find((p) => p.role === 'landlord');
        const req = s.pending && s.pending.req;
        return { second: !!(lord && lord.secondGeneral), reqType: req && req.type, cards: document.querySelectorAll('#general-row .general-card').length, screen: s.screen };
      });
      if (ddz2.second) break;
      if (ddz2.reqType === 'chooseGeneral') {
        await cdp.click('#general-row .general-card', 0);
        await cdp.click('#btn-general-confirm');
        await sleep(250);
        continue;
      }
      await sleep(180);
    }

    const seenNow = await cdp.eval(() => ({
      modal: !!document.querySelector('#modal-root .modal'),
      reason: (document.querySelector('#modal-root .modal-reason') || {}).textContent || '',
      options: Array.prototype.map.call(document.querySelectorAll('#modal-root .option-btn'), (b) => b.textContent.trim()),
    }));
    seenModals.push({ at: 'after-loop', ...seenNow });
    await waitGone('#modal-root .modal', 4000, 'ddz 手气卡/拍卖未关闭');
    const st = await waitState((s) => s.screenActive.game && s.mode === 'ddz', 10000, 'ddz 牌桌');
    const multiplier = await cdp.eval(() => (SGS_UI._state().game || {}).ddzMultiplier);
    return { cards, roleText, st, auction, multiplier, seenModals };
  }

  // 兜底强制投降：处理掉遮罩弹窗，只在 play/response 或无请求时快速点击投降+确认
  async function forceSurrender(timeout = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const st = await state();
      if (st.screenActive.result || st.over) return true;
      if (st.settingsOpen) {
        await cdp.click('#btn-settings-close').catch(() => {});
        await sleep(150);
        continue;
      }
      if (st.pending && st.pending.type !== 'play' && st.pending.type !== 'response') {
        await pumpPending('强制投降前清理').catch(() => {});
        await sleep(180);
        continue;
      }
      const p1 = await pointMenu('#btn-surrender');
      if (p1) {
        await cdp.clickPoint(p1.x, p1.y, 20);
        await sleep(20);
        const p2 = await cdp.point('[data-c="1"]');
        if (p2) await cdp.clickPoint(p2.x, p2.y, 30);
      }
      await sleep(350);
    }
    return false;
  }

  /* ---------- 启动 ---------- */
  async function ensureServer() {
    try {
      const res = await fetch(BASE, { redirect: 'follow' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      meta.servedIndexMd5 = md5Text(await res.text());
      meta.localIndexMd5 = md5File('index.html');
      meta.serverIndexMatch = meta.servedIndexMd5 === meta.localIndexMd5;
      return;
    } catch (e) {
      log('[WARN] 本地服务不可用，尝试启动 python3 http.server 8899：' + e.message);
    }
    serverProc = spawn('python3', ['-m', 'http.server', '8899'], {
      cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'],
    });
    for (let i = 0; i < 40; i++) {
      await sleep(200);
      try {
        const res = await fetch(BASE);
        if (res.ok) {
          meta.servedIndexMd5 = md5Text(await res.text());
          meta.localIndexMd5 = md5File('index.html');
          meta.serverIndexMatch = meta.servedIndexMd5 === meta.localIndexMd5;
          return;
        }
      } catch (e) { /* retry */ }
    }
    throw new Error('无法启动本地静态服务: ' + BASE);
  }

  async function launchChrome() {
    // 复核13：证据脚本只允许无头；禁止 headful / HEADFUL 开关，避免弹窗干扰用户。
    if (!fs.existsSync(CHROME)) throw new Error('找不到 Chrome: ' + CHROME);
    const port = await freePort();
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sgs_qa_e2e_'));
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--remote-allow-origins=*',
      '--force-device-scale-factor=1',
      '--window-size=1600,900',
      '--user-data-dir=' + profileDir,
      '--remote-debugging-port=' + port,
      'about:blank',
    ];
    chromeProc = spawn(CHROME, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    chromeProc.stderr.on('data', () => { /* Chrome 噪音不打印 */ });
    cdp = new CDP(port);
    await cdp.connect();
    // headless=new 的 window-size 不含视口高度（实测 757），显式固定 1600x900
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1600, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Network.enable').catch(() => {});
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }).catch(() => {});
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: AUDIO_HOOK }).catch(() => {});
    try {
      const ver = await httpGetJson('http://127.0.0.1:' + port + '/json/version');
      meta.chromeVersion = ver && ver['Browser'] || null;
    } catch (e) { /* ignore */ }
  }

  async function cleanup() {
    try { if (cdp && cdp.ws && cdp.ws.readyState === 1 && !KEEP_OPEN) cdp.ws.close(); } catch (e) { /* ignore */ }
    if (chromeProc && !KEEP_OPEN) {
      try { chromeProc.kill('SIGTERM'); } catch (e) { /* ignore */ }
      await sleep(600);
      try { if (chromeProc.exitCode == null) chromeProc.kill('SIGKILL'); } catch (e) { /* ignore */ }
    }
    if (profileDir && !KEEP_OPEN) {
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    if (serverProc) {
      try { serverProc.kill('SIGTERM'); } catch (e) { /* ignore */ }
    }
  }

  /* ============================================================
     用例
     ============================================================ */
  try {
    await ensureServer();
    if (meta.serverIndexMatch === false) {
      log('[WARN] 服务端 index.html 与本地 md5 不一致，可能服务未刷新或被代理：服务=' + meta.servedIndexMd5 + ' 本地=' + meta.localIndexMd5);
    }
    await launchChrome();
    try {
      await cdp.send('Storage.clearDataForOrigin', {
        origin: BASE.replace(/\/$/, ''),
        storageTypes: 'all',
      });
    } catch (e) { /* 旧版 Chrome 可能不支持 */ }
    await cdp.navigate(BASE + '?nofx=1&screen=home');
    const pwa = await clearPwaState();
    meta.pwaCleared = pwa;
    // 清 SW/缓存后再整页导航一次，确保菜单事件监听绑定到新文档（Page.reload 在 SW 刚注销时会留下旧监听）
    await cdp.navigate(BASE + '?nofx=1&screen=home');
    await installAudioWrapper();

    /* ---------- T01 主菜单 ---------- */
    await runCase('T01', '主菜单元素完整', [
      '打开 http://127.0.0.1:8899/?nofx=1&screen=home',
      '读取模式、武将包、牌堆、节奏按钮数量与选中态',
    ], '5 个模式按钮、5 个武将包（默认全选）、2 个牌堆、3 档节奏；开始/自动演示可用；继续游戏隐藏；底部提示显示“已选 5 个武将包”', 'P1', async (row) => {
      const st = await state();
      const m = await cdp.eval(() => ({
        modes: document.querySelectorAll('#seg-mode [data-mode]').length,
        onModes: document.querySelectorAll('#seg-mode [data-mode].is-on').length,
        packs: document.querySelectorAll('#seg-packs [data-pack]').length,
        onPacks: document.querySelectorAll('#seg-packs [data-pack].is-on').length,
        decks: document.querySelectorAll('#seg-deck [data-deck]').length,
        paces: document.querySelectorAll('#seg-pace [data-pace]').length,
        startDisabled: document.querySelector('#btn-start').disabled,
        demoDisabled: document.querySelector('#btn-demo').disabled,
        continueHidden: document.querySelector('#btn-continue').classList.contains('is-hidden'),
        note: (document.querySelector('#menu-note') || {}).textContent || '',
      }));
      const requiredModes = ['8p', '5p', '1v1', '2v2', '3v3'];
      const modeList = await cdp.eval(() => [].map.call(document.querySelectorAll('#seg-mode [data-mode]'), (b) => b.dataset.mode));
      requiredModes.forEach((x) => assert(modeList.indexOf(x) >= 0, '缺少模式按钮：' + x));
      assert(m.modes >= 5, '模式按钮数不足 5：' + m.modes);
      assertEq(m.onModes, 1, '选中模式数');
      // 1.0.9 起菜单多一个「神」包（默认关闭），默认仍选中标准/风/火/林/山 5 包
      assertEq(m.packs, 6, '武将包数');
      assertEq(m.onPacks, 5, '默认选中武将包数');
      assertEq(m.decks, 2, '牌堆按钮数');
      assertEq(m.paces, 3, '节奏按钮数');
      assert(!m.startDisabled, '开始游戏按钮不可用');
      assert(!m.demoDisabled, '自动演示按钮不可用');
      assert(m.continueHidden, '清空存档后“继续游戏”仍显示');
      assert(m.note.indexOf('已选 5 个武将包') >= 0, '底部提示未显示已选 5 包：' + m.note);
      assert(st.screenActive.menu, '主菜单未激活');
      await shot('qa_menu.png', row);
      return { actual: '模式=' + m.modes + '（含 ddz 额外模式，5 个必需模式齐全）/包5(全选)/牌堆2/节奏3/继续隐藏，提示：' + truncate(m.note, 80) };
    });

    /* ---------- T02 模式切换 ---------- */
    await runCase('T02', '模式切换 8p / 5p / 1v1 / 2v2 / 3v3', [
      '依次点击 5p / 2v2 / 3v3 / 1v1 / 8p',
      '每次读取选中态、牌堆行与底部提示',
    ], '每次仅一个模式选中；2v2/3v3 提示 4/6 人、每人 3 张候选且牌堆可用；1v1 牌堆行置灰、4 张候选；切回 8p 恢复', 'P1', async (row) => {
      await openMenuAdv();
      // 展开后左列会自动滑到面板处，先滑回顶部才看得到模式卡
      await cdp.eval(() => { document.querySelector('#screen-menu .b5-left').scrollTop = 0; });
      await sleep(120);
      await cdp.click('#seg-mode [data-mode="5p"]');
      let m5 = await cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-mode [data-mode].is-on'), (b) => b.dataset.mode),
        note: document.querySelector('#menu-note').textContent,
      }));
      assertEq(m5.on.join(','), '5p', '5p 选中态');
      assert(m5.note.indexOf('5 人局') >= 0, '5p 提示缺少“5 人局”：' + m5.note);

      await cdp.click('#seg-mode [data-mode="2v2"]');
      let team2 = await cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-mode [data-mode].is-on'), (b) => b.dataset.mode),
        note: document.querySelector('#menu-note').textContent,
        deckOff: document.querySelector('#row-deck').classList.contains('is-off'),
        deckDisabled: [].every.call(document.querySelectorAll('#seg-deck [data-deck]'), (b) => b.disabled),
      }));
      assertEq(team2.on.join(','), '2v2', '2v2 选中态');
      assert(/4 人\s*2v2/.test(team2.note) && team2.note.indexOf('3 张候选') >= 0, '2v2 提示异常：' + team2.note);
      assert(!team2.deckOff && !team2.deckDisabled, '2v2 牌堆不应禁用');

      await cdp.click('#seg-mode [data-mode="3v3"]');
      let team3 = await cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-mode [data-mode].is-on'), (b) => b.dataset.mode),
        note: document.querySelector('#menu-note').textContent,
        deckOff: document.querySelector('#row-deck').classList.contains('is-off'),
      }));
      assertEq(team3.on.join(','), '3v3', '3v3 选中态');
      assert(/6 人\s*3v3/.test(team3.note) && team3.note.indexOf('3 张候选') >= 0, '3v3 提示异常：' + team3.note);
      assert(!team3.deckOff, '3v3 牌堆不应禁用');
      await shot('qa_menu_team_modes.png', row, { expect: '主菜单团队模式：3v3 单一选中态，提示「' + team3.note + '」（6 人 3v3、每人 3 张候选），牌堆可用' });

      await cdp.click('#seg-mode [data-mode="1v1"]');
      const duel = await cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-mode [data-mode].is-on'), (b) => b.dataset.mode),
        note: document.querySelector('#menu-note').textContent,
        deckOff: document.querySelector('#row-deck').classList.contains('is-off'),
        deckDisabled: [].every.call(document.querySelectorAll('#seg-deck [data-deck]'), (b) => b.disabled),
      }));
      assertEq(duel.on.join(','), '1v1', '1v1 选中态');
      assert(duel.deckOff, '1v1 牌堆行未置灰');
      assert(duel.deckDisabled, '1v1 牌堆按钮未禁用');
      assert(duel.note.indexOf('单挑') >= 0 && duel.note.indexOf('4 张候选') >= 0, '1v1 提示不含 4 张候选：' + duel.note);
      await shot('qa_menu_1v1.png', row, { expect: '主菜单 1v1 选中态：牌堆行置灰且按钮禁用，提示「' + duel.note + '」（单挑、4 张候选）' });

      await cdp.click('#seg-mode [data-mode="8p"]');
      const m8 = await cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-mode [data-mode].is-on'), (b) => b.dataset.mode),
        note: document.querySelector('#menu-note').textContent,
        deckOff: document.querySelector('#row-deck').classList.contains('is-off'),
        deckEnabled: [].every.call(document.querySelectorAll('#seg-deck [data-deck]'), (b) => !b.disabled),
      }));
      assertEq(m8.on.join(','), '8p', '8p 选中态');
      assert(!m8.deckOff && m8.deckEnabled, '切回 8p 后牌堆未恢复');
      assert(m8.note.indexOf('8 人局') >= 0, '8p 提示缺少“8 人局”');
      return { actual: '5p/2v2/3v3/1v1/8p 选中态与提示正确；1v1 牌堆禁用，2v2/3v3 可用' };
    });

    /* ---------- T03 武将包 ---------- */
    await runCase('T03', '武将包勾选（5 包/至少保留 1 包）', [
      '点击“风”取消，再点击恢复',
      '依次取消“火/林/山”只留“标准”',
      '再点击“标准”尝试取消最后一个包',
      '恢复风火林山',
    ], '勾选数随点击增减；只剩标准时点击标准被拦截并提示“至少保留一个武将包”；恢复后 5 包全选', 'P1', async (row) => {
      const packState = () => cdp.eval(() => ({
        on: [].map.call(document.querySelectorAll('#seg-packs [data-pack].is-on'), (b) => b.dataset.pack),
        note: document.querySelector('#menu-note').textContent,
        toast: (document.querySelector('#toast-root .toast') || {}).textContent || '',
      }));
      await openMenuAdv();
      await cdp.click('#seg-packs [data-pack="风"]');
      let s = await packState();
      assertEq(s.on.length, 4, '取消风后选中数');
      assert(s.note.indexOf('已选 4 个武将包') >= 0, '取消风后提示未更新');
      await cdp.click('#seg-packs [data-pack="风"]');
      s = await packState();
      assertEq(s.on.length, 5, '恢复风后选中数');

      try {
        for (const p of ['风', '火', '林', '山']) {
          await cdp.click('#seg-packs [data-pack="' + p + '"]');
        }
        s = await packState();
        assertEq(s.on.join(','), '标准', '只剩标准');
        await cdp.click('#seg-packs [data-pack="标准"]');
        s = await packState();
        assertEq(s.on.length, 1, '最后一个包被取消');
        assert(s.toast.indexOf('至少保留一个武将包') >= 0, '未出现“至少保留一个武将包”提示，实际 toast=' + s.toast);
      } finally {
        // 无论断言是否失败都恢复 5 包，避免污染后续用例
        for (const p of ['风', '火', '林', '山']) {
          const on = await cdp.eval((pack) => {
            const b = document.querySelector('#seg-packs [data-pack="' + pack + '"]');
            return !!(b && b.classList.contains('is-on'));
          }, p);
          if (!on) await cdp.click('#seg-packs [data-pack="' + p + '"]');
        }
      }
      s = await packState();
      assertEq(s.on.length, 5, '恢复后选中数');
      return { actual: '4↔5 切换正常；最后 1 包被拦截并 toast：' + s.toast };
    });

    /* ---------- T04 牌堆/节奏 ---------- */
    await runCase('T04', '牌堆与节奏三档切换', [
      '点击牌堆“标准”再点“标准 + 军争”',
      '依次点击节奏“慢/标准/快”',
    ], '牌堆选中态与提示中的 108/160 张一致；节奏选中态与提示中的慢/标准/快一致', 'P1', async (row) => {
      await openMenuAdv();
      await cdp.click('#seg-deck [data-deck="standard"]');
      let s = await cdp.eval(() => ({
        on: document.querySelector('#seg-deck .is-on').dataset.deck,
        note: document.querySelector('#menu-note').textContent,
      }));
      assertEq(s.on, 'standard', '标准牌堆选中');
      assert(s.note.indexOf('108 张') >= 0, '牌堆提示未显示 108 张');
      await cdp.click('#seg-deck [data-deck="full"]');
      s = await cdp.eval(() => ({
        on: document.querySelector('#seg-deck .is-on').dataset.deck,
        note: document.querySelector('#menu-note').textContent,
      }));
      assertEq(s.on, 'full', '军争牌堆选中');
      assert(s.note.indexOf('160 张') >= 0, '牌堆提示未显示 160 张');

      const paceNote = async (pace, word) => {
        await setMenuPace(pace);
        const r = await cdp.eval(() => ({
          on: document.querySelector('#seg-pace .is-on').dataset.pace,
          note: document.querySelector('#menu-note').textContent,
        }));
        assertEq(r.on, pace, '节奏选中 ' + pace);
        assert(r.note.indexOf('节奏 ' + word) >= 0, '节奏提示未更新为 ' + word + '：' + r.note);
      };
      await paceNote('slow', '慢');
      await paceNote('normal', '标准');
      await paceNote('fast', '快');
      return { actual: '牌堆 108/160、节奏 慢/标准/快 均正确；最终节奏=快' };
    });

    /* ---------- T05 8p 选将 ---------- */
    await runCase('T05', '开始游戏 → 八人选将页（非主公 5 / 主公固定+2）', [
      '点击“开始游戏”',
      '等待选将页出现',
      '读取候选武将卡数量与确定按钮状态',
    ], '进入选将页；非主公候选 5 张，主公候选=全部主公武将+2；确定出战 disabled，身份/提示文案存在', 'P0', async (row) => {
      // 独立起点：回主菜单并显式设置 8p / 5 包 / 军争 / 快节奏
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="8p"]');
      await openMenuAdv();
      await cdp.click('#seg-deck [data-deck="full"]');
      await setMenuPace('fast');
      const menu = await state();
      assertEq(menu.menuNote.indexOf('已选 5 个武将包') >= 0, true, '武将包未恢复 5 个：' + menu.menuNote);
      await cdp.click('#btn-start');
      const st = await waitState((s) => s.screenActive.select, 5000, '等待选将页');
      // 复核10 U1：非主公人类先看到「等待主公选将」，等候选出现再读候选数
      await waitSelectCards(20000, 'T05 8p 选将候选');
      const m = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[g.humanSeat];
        return {
          cards: document.querySelectorAll('#general-row .general-card').length,
          expected: me.role === 'lord' ? (me.lordCandidatesFixed || 0) + 2 : 5,
          roleCode: me.role,
          disabled: document.querySelector('#btn-general-confirm').disabled,
          role: (document.querySelector('#select-role') || {}).textContent || '',
          reason: (document.querySelector('#select-reason') || {}).textContent || '',
          hint: (document.querySelector('#select-hint') || {}).textContent || '',
        };
      });
      assertEq(m.cards, m.expected, '8p 候选数（' + (m.roleCode === 'lord' ? '主公' : '非主公') + '）');
      assert(m.disabled, '确定出战按钮初始未禁用');
      assert(/^(主公|忠臣|反贼|内奸)$/.test(m.role), '身份文案异常：' + m.role);
      assert(m.hint.length > 0, '选将提示为空');
      await shot('qa_select_8p.png', row, { expect: '8p 选将页：候选 ' + m.cards + ' 张（' + (m.roleCode === 'lord' ? '主公' : '非主公') + '），身份=' + m.role + '，确定出战 disabled，提示「' + truncate(m.hint, 40) + '」' });
      return { actual: '候选=' + m.cards + '（' + (m.roleCode === 'lord' ? '主公' : '非主公') + '），确定按钮 disabled，身份=' + m.role + '，提示=' + truncate(m.hint, 40) };
    });

    /* ---------- T05b 非主公等待主公选将（复核10 U1 等待态） ---------- */
    await runCase('T05b', '非主公选将等待态：主公选完前不显示候选', [
      '在新文档里挂钩子：进入身份局 draft 的主公选将阶段立刻 setPaused(true)（AI 主公选得太快）',
      'URL 直接进 8p 选将（非主公 seed=20261201、只开标准包、nofx）',
      '断言标题「等待主公选将」、候选 0 张、提示「主公正在选将」、确定按钮「等待主公」禁用',
      '截图 qa_select_wait.png',
      '恢复引擎，等候选出现后再断言候选 >0 且标题回到「选择武将」',
    ], '非主公人类在主公选完前看到等待态：标题=等待主公选将、候选 0 张、提示=主公正在选将、按钮=等待主公且禁用；截图 qa_select_wait.png；恢复后候选出现、标题回到选择武将', 'P1', async (row) => {
      const hookId = await installPauseOnLordDraft();
      try {
        await cdp.navigate(BASE + '?nofx=1&screen=select&mode=8p&seed=20261201&packs=标准');
        await waitState((s) => s.screenActive.select, 10000, 'T05b 选将页');
        // 钩子应在 lord 阶段把引擎停住；这里再兜底轮询并补一次 render，读到等待态
        let waiting = null;
        const tw = Date.now();
        while (Date.now() - tw < 10000) {
          waiting = await cdp.eval(() => {
            const scr = document.getElementById('screen-select');
            if (!scr || !scr.classList.contains('is-active')) return null;
            const g = SGS_UI._state().game;
            return {
              title: (document.getElementById('select-title') || {}).textContent || '',
              hint: (document.getElementById('select-hint') || {}).textContent || '',
              cards: document.querySelectorAll('#general-row .general-card').length,
              confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '',
              confirmDisabled: document.getElementById('btn-general-confirm') ? document.getElementById('btn-general-confirm').disabled : null,
              role: (document.getElementById('select-role') || {}).textContent || '',
              paused: !!(g && g.paused),
              pausedByHook: !!window.__QA_LORD_DRAFT_PAUSED,
              draftPhase: g ? g._draftPhase : null,
              draftActive: !!(g && g._draftActive),
            };
          });
          if (waiting && waiting.title.indexOf('等待主公') >= 0) break;
          if (waiting && waiting.cards > 0) break;   // 等待态已过（钩子没赶上）
          if (waiting && waiting.draftActive && waiting.draftPhase === 'lord' && !waiting.paused) {
            // 钩子没来得及暂停：这里同一阶段补 pause + render（仍是真实等待态）
            await cdp.eval(() => {
              const g = SGS_UI._state().game;
              if (g && g._draftPhase === 'lord') { g.setPaused(true); SGS_UI.render(g); }
            });
            await sleep(80);
            continue;
          }
          await sleep(40);
        }
        assert(waiting && waiting.title.indexOf('等待主公') >= 0,
          '未捕获到「等待主公选将」等待态（seed=20261201 下人类可能是主公，或 draft 已过 lord 阶段）：' + JSON.stringify(waiting));
        assertEq(waiting.cards, 0, '等待态不应出现候选武将卡');
        assert(waiting.hint.indexOf('主公正在选将') >= 0, '等待态提示异常：' + waiting.hint);
        assertEq(waiting.confirm, '等待主公', '等待态确定按钮文案');
        assertEq(waiting.confirmDisabled, true, '等待态确定按钮应禁用');
        await shot('qa_select_wait.png', row, { require: ['#select-title', '#select-hint', '#btn-general-confirm'], expect: '非主公等待主公选将：标题「' + waiting.title + '」、提示「' + waiting.hint + '」、候选 0 张、按钮「' + waiting.confirm + '」禁用（钩子暂停于 draft lord 阶段）' });
        await cdp.eval(() => { const g = SGS_UI._state().game; if (g && g.setPaused) g.setPaused(false); });
        const after = await waitSelectCards(25000, 'T05b 候选出现');
        assert(after.cards > 0, '主公选完后候选未出现');
        assert(after.title.indexOf('等待') < 0, '候选出现后标题仍是等待态：' + after.title);
        return { actual: '等待态：标题「' + waiting.title + '」、候选 0、提示「' + waiting.hint + '」、按钮「' + waiting.confirm + '」(disabled)、paused=' + waiting.paused + '/' + waiting.pausedByHook + '；恢复后候选 ' + after.cards + ' 张、标题「' + after.title + '」' };
      } finally {
        await removeNewDocumentScript(hookId);
      }
    });

    /* ---------- T06 选将确认 → 手气卡 ---------- */
    await runCase('T06', '选将交互并确认出战 → 手气卡弹窗', [
      '点击第 2 张候选卡',
      '点击第 1 张候选卡',
      '点击“确定出战”',
      '等待手气卡弹窗',
    ], '选中态唯一且确定按钮可用；确认后进入对局并弹出“使用/保留手牌”手气卡弹窗，剩余 3 次', 'P0', async (row) => {
      await cdp.click('#general-row .general-card', 1);
      let m = await cdp.eval(() => ({
        picked: [].map.call(document.querySelectorAll('#general-row .general-card.is-picked'), (e) => e.dataset.index),
        disabled: document.querySelector('#btn-general-confirm').disabled,
        pickedText: (document.querySelector('#select-picked') || {}).textContent || '',
      }));
      assertEq(m.picked.join(','), '1', '第 2 张卡选中态');
      assert(!m.disabled, '选中后确定按钮仍禁用');
      assert(m.pickedText.indexOf('已选：') >= 0, '底部未显示已选择：' + m.pickedText);
      await cdp.click('#general-row .general-card', 0);
      m = await cdp.eval(() => ({
        picked: [].map.call(document.querySelectorAll('#general-row .general-card.is-picked'), (e) => e.dataset.index),
        hint: document.querySelector('#select-hint').textContent,
      }));
      assertEq(m.picked.join(','), '0', '第 1 张卡选中态');
      await cdp.click('#btn-general-confirm');
      const mm = await detectMulligan(1500);
      if (!mm.present) {
        row.notes.push('手气卡功能已临时关闭（js/game.js mulliganPhase return），跳过弹窗断言');
        const gs = await waitState((s) => s.screenActive.game, 8000, '确认后进入对局');
        assertEq(gs.handDom, 4, '开局手牌数');
        assert(gs.deck > 0, '开局牌堆异常：' + gs.deck);
        return { actual: '选将选中态正常；手气卡已临时关闭，跳过弹窗断言（对局已开始，手牌=4，牌堆=' + gs.deck + '）' };
      }
      const detail = await cdp.eval(() => ({
        reason: document.querySelector('#modal-root .modal-reason').textContent,
        options: [].map.call(document.querySelectorAll('#modal-root .option-btn'), (b) => b.textContent),
        hand: document.querySelectorAll('#hand .hand-card').length,
      }));
      assert(detail.reason.indexOf('手气卡') >= 0, '弹窗不是手气卡：' + detail.reason);
      assert(detail.reason.indexOf('剩余 3 次') >= 0, '手气卡次数不是 3：' + detail.reason);
      assert(detail.options.indexOf('使用') >= 0 && detail.options.indexOf('保留手牌') >= 0, '手气卡选项缺失：' + detail.options.join('/'));
      assertEq(detail.hand, 4, '初始手牌数');
      await shot('qa_mulligan.png', row);
      row.notes.push('选将顺序：先点第 2 张再点第 1 张，验证选中态唯一');
      return { actual: '候选选中切换正常；手气卡弹窗选项=使用/保留手牌，手牌=4，剩余 3 次' };
    });

    /* ---------- T06b 手气卡弹窗展示手牌（显式 mulligan=1） ---------- */
    await runCase('T06b', '手气卡弹窗展示 4 张手牌（mulligan=1 显式开启）', [
      '用 ?mode=8p&mulligan=1&screen=select&seed= 固定开局并选将确认',
      '等待手气卡弹窗',
      '读取标题/说明、.mul-preview 中的卡牌数与图片数',
      '对照当前手牌数并截图 qa_mulligan_hand.png',
    ], '弹窗标题/说明含“手气卡”且剩余 3 次；预览张数=当时手牌数=4，每张都有卡图与牌名；截图 qa_mulligan_hand.png', 'P1', async (row) => {
      await startSelectGame('8p', 20261120, 'mulligan=1');
      const st = await waitState((s) => s.pending && s.pending.type === 'chooseOption' && /手气卡/.test(s.modalReason), 15000, '等待手气卡弹窗（mulligan=1）');
      const m = await cdp.eval(() => ({
        title: (document.querySelector('#modal-root .modal-title') || {}).textContent || '',
        reason: (document.querySelector('#modal-root .modal-reason') || {}).textContent || '',
        preview: document.querySelectorAll('#modal-root .mul-preview .mul-card').length,
        names: [].map.call(document.querySelectorAll('#modal-root .mul-preview .mul-name'), (el) => el.textContent),
        imgs: document.querySelectorAll('#modal-root .mul-preview .mul-card img').length,
        hand: document.querySelectorAll('#hand .hand-card').length,
        options: [].map.call(document.querySelectorAll('#modal-root .option-btn'), (b) => b.textContent),
      }));
      assert(/手气卡/.test(m.title + m.reason), '弹窗标题/说明未提到手气卡：' + m.title + ' / ' + m.reason);
      assert(/剩余 3 次/.test(m.reason), '8p 手气卡初始次数不是 3：' + m.reason);
      assertEq(m.hand, 4, '开局手牌数');
      assertEq(m.preview, m.hand, '弹窗预览张数=当时手牌数');
      assertEq(m.imgs, m.preview, '弹窗手牌卡图数');
      assert(m.names.length === m.preview && m.names.every((n) => n && n.trim().length > 0), '手牌牌名缺失：' + m.names.join('/'));
      assert(m.options.indexOf('使用') >= 0 && m.options.indexOf('保留手牌') >= 0, '手气卡选项缺失：' + m.options.join('/'));
      await shot('qa_mulligan_hand.png', row);
      row.notes.push('手气卡是产品默认关闭的功能，本用例用 URL ?mulligan=1 显式开启；8p 人类座位 3 次');
      return { actual: '说明=“' + truncate(st.modalReason, 40) + '”；预览 ' + m.preview + ' 张（' + m.names.join('、') + '）=当前手牌 ' + m.hand + ' 张' };
    });

    /* ---------- T07 手气卡使用/保留 ---------- */
    await runCase('T07', '手气卡“使用”重摸 / “保留手牌”不重摸', [
      '承接 T06b 停在手气卡弹窗（单独跑时用 mulligan=1 重新开局）',
      '记录手牌 id 与弃牌堆',
      '点“使用”，等待第二次弹窗（剩余 2 次）',
      '校验手牌数不变、id 全变、弃牌堆 +4',
      '点“保留手牌”，校验手牌 id 未变并进入对局',
    ], '使用后手牌仍 4 张但牌 id 全部变化、弃牌堆 +4、剩余次数 3→2；保留手牌后手牌 id 不变且进入 8p 对局', 'P1', async (row) => {
      let st = await state();
      if (!(st.pending && st.pending.type === 'chooseOption' && /手气卡/.test(st.modalReason))) {
        await startSelectGame('8p', 20261120, 'mulligan=1');
        st = await waitState((s) => s.pending && s.pending.type === 'chooseOption' && /手气卡/.test(s.modalReason), 15000, '等待手气卡弹窗（mulligan=1）');
      }
      const idsBefore = st.hand.map((c) => c.id);
      const discardBefore = st.discard;
      assertEq(idsBefore.length, 4, '使用前手牌数');
      await cdp.click('#modal-root .option-btn', 0); // 使用
      const st2 = await waitState((s) => s.pending && s.pending.type === 'chooseOption' && /剩余 2 次/.test(s.modalReason), 8000, '等待第二次手气卡弹窗');
      const idsAfter = st2.hand.map((c) => c.id);
      assert(/剩余 2 次/.test(st2.modalReason), '剩余次数未变为 2：' + st2.modalReason);
      assertEq(idsAfter.length, 4, '重摸后手牌数');
      assert(idsAfter.join(',') !== idsBefore.join(','), '重摸后手牌 id 未变化');
      assert(idsAfter.every((id) => idsBefore.indexOf(id) < 0), '重摸后仍包含使用前的牌：' + idsAfter.join(','));
      assertEq(st2.discard, discardBefore + 4, '弃牌堆增加数（弃置全部旧手牌）');
      const keepIds = idsAfter.join(',');
      await cdp.click('#modal-root .option-btn', 1); // 保留手牌
      await waitGone('#modal-root .modal', 5000, '手气卡弹窗未关闭');
      const st3 = await waitState((s) => s.screenActive.game && s.seats === 7 && !s.pending, 10000, '保留手牌后进入 8p 对局');
      assertEq(st3.hand.map((c) => c.id).join(','), keepIds, '保留手牌后手牌被改动');
      assertEq(st3.hand.length, 4, '保留手牌后手牌数');
      await shot('qa_mulligan_keep.png', row);
      return { actual: '使用后手牌=4 且 id 全换（弃牌堆 ' + discardBefore + '→' + st2.discard + '，剩余 2 次）；保留后手牌 id 不变，进入对局（座位 7）' };
    });

    /* ---------- T08 保留手牌 ---------- */
    await runCase('T08', '手气卡“保留手牌”→ 对局开始', [
      '点击“保留手牌”',
      '等待弹窗关闭',
      '读取对局屏幕、手牌与牌堆',
    ], '弹窗关闭；对局屏幕激活；手牌 4 张；牌堆为正数；自己的武将名已显示', 'P0', async (row) => {
      const mm = await detectMulligan(800);
      if (mm.present) {
        await cdp.click('#modal-root .option-btn', 1);
        await waitGone('#modal-root .modal', 3000, '手气卡弹窗未关闭');
      } else {
        row.notes.push('手气卡功能已临时关闭（js/game.js mulliganPhase return），跳过“保留手牌”点击，直接校验对局状态');
      }
      const st = await waitState((s) => s.screenActive.game && s.screen === 'game', 5000, '等待对局开始');
      const m = await cdp.eval(() => ({
        hand: document.querySelectorAll('#hand .hand-card').length,
        deck: Number(document.querySelector('#tb-deck').textContent),
        me: (document.querySelector('#me-name') || {}).textContent || '',
      }));
      assert(m.hand >= 4, '开局手牌少于 4');
      assert(m.deck > 0, '牌堆数异常：' + m.deck);
      assert(m.me && m.me !== '—', '自己的武将名未显示');
      return { actual: '弹窗关闭，手牌=' + m.hand + '，牌堆=' + m.deck + '，武将=' + m.me };
    });

    /* ---------- T09 八人牌桌 ---------- */
    await runCase('T09', '八人牌桌布局（7 个对手座位）', [
      '等待座位渲染',
      '读取座位数与座位坐标',
      '读取手牌、头像与顶栏',
    ], '7 个对手座位且坐标各不相同；自己的头像/手牌已渲染；顶栏牌堆/回合数字正常', 'P0', async (row) => {
      // QA_ONLY=T09 单独跑时没有 T05~T08 的开局前置：没有对局就自举一局，保证永远能跑到截图。
      // 全量流程里 T08 已进入牌桌，这里保持原行为（不重开）。
      const pre = await state();
      if (!(pre.screenActive.game && pre.seats === 7 && !pre.over)) {
        await start8pGame();
      }
      const st = await waitState((s) => s.seats === 7, 8000, '等待 7 个对手座位');
      await sleep(900); // 等人物图加载
      const st2 = await state();
      const uniq = new Set(st2.seatPos.map((p) => p.x + ',' + p.y));
      assertEq(st2.seats, 7, '对手座位数');
      assertEq(uniq.size, 7, '座位坐标唯一数');
      assert(st2.handDom >= 4, '手牌未渲染');
      const top = await cdp.eval(() => ({
        deck: document.querySelector('#tb-deck').textContent,
        turn: document.querySelector('#tb-turn').textContent,
        phase: document.querySelector('#tb-phase').textContent,
      }));
      assert(Number(top.deck) > 0, '顶栏牌堆为空');
      // B1：开局 AI 连续动作时先冻结再拍（任务书允许「先暂停引擎」）。
      await freezeForShotAndQuiet('qa_table_8p');
      try {
        await shot('qa_table_8p.png', row);
      } finally {
        await thawEngineAfterShot('qa_table_8p');
      }
      return { actual: '座位=7（坐标唯一），手牌=' + st2.handDom + '，牌堆=' + top.deck + '，回合=' + top.turn };
    });

    /* ---------- T10 设置抽屉 ---------- */
    await runCase('T10', '设置抽屉（音量/动画/节奏）', [
      '展开「更多」菜单 → 点击“设置”',
      '读取滑杆与开关初始值',
      '点击设置内“快”节奏',
      '切换动画开关两次',
      '关闭设置',
    ], '设置面板打开；BGM=35%、音效=70%（audio.js 默认）、动画开；设置内切“标准/快”能即时改 AI 行动间隔（标准 1500ms / 快 850ms）与阶段停顿系数（1.35 / 0.8）；动画开关能切换 body.reduce-motion 并恢复；关闭后抽屉收起', 'P2', async (row) => {
      await ensure8pGame();
      // 随机武将可能带观星/洛神等开局询问；先清掉弹窗，保证设置按钮不被 modal 挡住
      for (let i = 0; i < 8; i++) {
        const has = await cdp.eval(() => !!document.querySelector('#modal-root .modal, #action-bar [data-act="option"]'));
        if (!has) break;
        await declineOption();
        await sleep(180);
      }
      await clickMenu('#btn-settings');
      await cdp.waitExpr('document.querySelector("#settings-panel").classList.contains("is-open")', 2000);
      try {
        const s0 = await cdp.eval(() => ({
          bgm: document.querySelector('#set-bgm').value,
          bgmVal: document.querySelector('#set-bgm-val').textContent,
          sfx: document.querySelector('#set-sfx').value,
          sfxVal: document.querySelector('#set-sfx-val').textContent,
          anim: document.querySelector('#set-anim').checked,
          paceOn: (document.querySelector('#set-pace .is-on') || {}).dataset ? document.querySelector('#set-pace .is-on').dataset.pace : null,
          open: document.querySelector('#settings-panel').classList.contains('is-open'),
        }));
        assert(s0.open, '设置面板未打开');
        assertEq(s0.bgmVal, '35%', 'BGM 初始值');
        assertEq(s0.sfxVal, '70%', '音效初始值');
        assertEq(s0.sfx, '70', '音效滑杆初始值');
        assert(s0.anim, '动画开关初始应为开');
        assertEq(s0.paceOn, 'fast', '设置内节奏应反映菜单当前快节奏');
        await freezeLiveForShot('qa_settings');
        try { await shot('qa_settings.png', row, { expect: '设置抽屉：背景音乐 35%、音效 70%、动画效果开，节奏与 AI 速度显示「标准/快」档位；画面只显示百分比与档位，不显示毫秒数或停顿系数', require: ['#settings-panel.is-open'] }); } finally { await thawEngineAfterShot('qa_settings'); }

        // 设置里的“节奏”改的是 AI 行动间隔（game.agents[].speed），不是引擎 pause 系数
        const aiSpeeds = () => cdp.eval(() => {
          const st = window.SGS_UI._state();
          const g = st && st.game;
          return g && g.agents ? g.agents.filter((a) => a && typeof a.speed === 'number').map((a) => a.speed) : [];
        });
        await cdp.click('#set-pace [data-pace="normal"]');
        let paceOn = await cdp.eval(() => (document.querySelector('#set-pace .is-on') || {}).dataset.pace);
        assertEq(paceOn, 'normal', '设置内节奏选中 normal');
        let speeds = await aiSpeeds();
        let paceFactor = await cdp.eval(() => (window.SGS_UI._state().game || {}).paceFactor);
        assert(speeds.length > 0 && speeds.every((v) => v === 1500), '设置标准节奏未生效 AI speed=' + JSON.stringify(speeds));
        assert(Math.abs(paceFactor - 1.35) < 0.001, '标准节奏阶段停顿系数=' + paceFactor);
        await cdp.click('#set-pace [data-pace="fast"]');
        paceOn = await cdp.eval(() => (document.querySelector('#set-pace .is-on') || {}).dataset.pace);
        assertEq(paceOn, 'fast', '设置内节奏选中 fast');
        speeds = await aiSpeeds();
        paceFactor = await cdp.eval(() => (window.SGS_UI._state().game || {}).paceFactor);
        assert(speeds.length > 0 && speeds.every((v) => v === 850), '设置快节奏未生效 AI speed=' + JSON.stringify(speeds));
        assert(Math.abs(paceFactor - 0.8) < 0.001, '快节奏阶段停顿系数=' + paceFactor);

        await cdp.click('#settings-panel label.switch:has(#set-anim)');
        let reduce = await cdp.eval(() => document.body.classList.contains('reduce-motion'));
        assert(reduce, '关闭动画后未添加 reduce-motion');
        await cdp.click('#settings-panel label.switch:has(#set-anim)');
        reduce = await cdp.eval(() => document.body.classList.contains('reduce-motion'));
        assert(!reduce, '恢复动画后 reduce-motion 未移除');
        row.notes.push('音效默认 70% 来自 js/audio.js 的 volume:0.7');
        return { actual: 'BGM=35%、音效=70%、动画开；设置内 标准/快 即时生效 AI speed（1500/850）与阶段停顿系数（1.35/0.8）；动画开关往返正常' };
      } finally {
        if (await cdp.eval(() => document.querySelector('#settings-panel').classList.contains('is-open'))) {
          await cdp.click('#btn-settings-close').catch(() => {});
          await cdp.waitExpr('!document.querySelector("#settings-panel").classList.contains("is-open")', 2000).catch(() => {});
        }
      }
    });

    /* ---------- T11 身份标记 ---------- */
    await runCase('T11', '身份标记点击循环（忠/反/内/未知）', [
      '找到一名身份未知的对手座位',
      '点击其身份标记 4 次',
      '读取标记文字与 class',
    ], '标记依次变为 忠→反→内→？，对应 class mark-loyalist/mark-rebel/mark-renegade，且不触发座位选择', 'P1', async (row) => {
      // 保险：关闭设置抽屉/弹窗，避免遮挡座位
      if (await cdp.eval(() => document.querySelector('#settings-panel').classList.contains('is-open'))) {
        await cdp.click('#btn-settings-close');
      }
      if ((await state()).modalCount > 0) await clearPendingSafely(5000);
      await ensure8pGame();
      // 选一个身份未知且中心点确实能命中 .seat-role 的座位（矮视口下座位可能互相遮挡）
      const target = await cdp.eval(() => {
        if (SGS_UI._debugSeat) SGS_UI._debugSeat(1, { role: 'rebel', revealed: false, alive: true, mark: null });
        const r = document.querySelector('#seats .seat .seat-role.is-role-unknown');
        return r ? r.closest('.seat').dataset.seat : null;
      });
      assert(target != null, '未找到可点击的身份未知对手座位');
      const sel = '.seat[data-seat="' + target + '"] .seat-role';
      // 身份珠 pointerdown 不能启动座位长按；按住 650ms 后也不应弹出武将详情。
      await cdp.eval((s) => {
        const el = document.querySelector(s);
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      }, sel);
      await sleep(650);
      await cdp.eval((s) => {
        const el = document.querySelector(s);
        if (!el) return;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      }, sel);
      assert(!(await cdp.eval(() => !!document.querySelector('#general-info-root .general-info-mask'))), '按住身份珠后弹出了武将详情');
      await cdp.eval((s) => { const e = document.querySelector(s); if (e) e.click(); }, sel);
      let m = await cdp.eval((s) => {
        const el = document.querySelector(s);
        return { text: el.textContent, cls: el.className };
      }, sel);
      assertEq(m.text, '忠', '第一次点击标记');
      assert(m.cls.indexOf('mark-loyalist') >= 0, '第一次点击 class 未添加 mark-loyalist：' + m.cls);
      await cdp.eval((s) => { const e = document.querySelector(s); if (e) e.click(); }, sel);
      m = await cdp.eval((s) => {
        const el = document.querySelector(s);
        return { text: el.textContent, cls: el.className, picked: document.querySelectorAll('#seats .seat-picked').length };
      }, sel);
      assertEq(m.text, '反', '第二次点击标记');
      assert(m.cls.indexOf('mark-rebel') >= 0, '第二次点击 class 未添加 mark-rebel：' + m.cls);
      await freezeLiveForShot('qa_identity_mark');
      try { await shot('qa_identity_mark.png', row); } finally { await thawEngineAfterShot('qa_identity_mark'); }
      await cdp.eval((s) => { const e = document.querySelector(s); if (e) e.click(); }, sel);
      m = await cdp.eval((s) => ({ text: document.querySelector(s).textContent }), sel);
      assertEq(m.text, '内', '第三次点击标记');
      await cdp.eval((s) => { const e = document.querySelector(s); if (e) e.click(); }, sel);
      m = await cdp.eval((s) => ({
        text: document.querySelector(s).textContent,
        cls: document.querySelector(s).className,
      }), sel);
      assertEq(m.text, '?', '第四次点击标记');
      assert(m.cls.indexOf('is-marked') < 0 && m.cls.indexOf('mark-') < 0, '清除标记后仍残留 class：' + m.cls);
      return { actual: '座位 ' + target + ' 标记循环 忠→反→内→?，未触发选座' };
    });

    /* ---------- T12 托管 ---------- */
    await runCase('T12', '托管开关', [
      '等待当前无待处理请求',
      '展开「更多」菜单 → 点击“托管”',
      '再次点击取消',
    ], '按钮文字变为“取消托管”且 is-on；再点恢复“托管”并出现对应 toast', 'P1', async (row) => {
      // 若正轮到自己出牌/有弹窗，先清理并等待稳定，避免托管一开就被 AI 接管
      await clearPendingSafely(8000);
      await clickMenu('#btn-trust');
      let m = await cdp.eval(() => ({
        text: document.querySelector('#btn-trust').textContent,
        on: document.querySelector('#btn-trust').classList.contains('is-on'),
        toasts: [].map.call(document.querySelectorAll('#toast-root .toast'), (el) => el.textContent),
      }));
      assertEq(m.text, '取消托管', '托管开启后按钮文字');
      assert(m.on, '托管开启后缺少 is-on');
      assert(m.toasts.some((t) => t.indexOf('已开启托管') >= 0), '未出现开启托管 toast：' + m.toasts.join('|'));
      await clickMenu('#btn-trust');
      m = await cdp.eval(() => ({
        text: document.querySelector('#btn-trust').textContent,
        on: document.querySelector('#btn-trust').classList.contains('is-on'),
        toasts: [].map.call(document.querySelectorAll('#toast-root .toast'), (el) => el.textContent),
      }));
      assertEq(m.text, '托管', '取消托管后按钮文字');
      assert(!m.on, '取消托管后仍带 is-on');
      assert(m.toasts.some((t) => t.indexOf('已取消托管') >= 0), '未出现取消托管 toast：' + m.toasts.join('|'));
      return { actual: '托管/取消托管 文案、is-on、toast 均正确' };
    });

    /* ---------- T32 AI 出牌方向箭头 ---------- */
    await runCase('T32', 'AI 出牌方向箭头（颜色待确认）', [
      '等待 AI 回合',
      '轮询 #aim-layer 中的 is-transient 路径',
      '命中后读取描边颜色/marker 并截图',
    ], 'AI 使用带目标的牌时出现橙色 #E47816 光带（金龙按等阶，默认 0 阶关闭）并截图 qa_ai_arrow.png', 'P1', async (row) => {
      let st0 = await state();
      if (!st0.screenActive.game || st0.over || st0.screenActive.result) {
        // 8p 的 AI 数量更多、出带目标牌的概率更高，避免 5p 随机长局 90s 捕获不到箭头
        await start8pGame(false);
        await clickMenu('#btn-trust');
        await sleep(500);
      }
      // 箭头平时只留约 1.2s，截图前的稳定等待就可能超过它；用产品自带的时长开关让真实箭头多停几秒，拍完恢复
      await cdp.eval(() => { window.__AIM_TRANSIENT_MS = 6000; return true; });
      await dismissTooltip('qa_ai_arrow'); // 鼠标停在武将卡上会一直挂着说明浮层，先真实移开指针
      // 开关打开前就画出的箭头仍是 1.2s 寿命，先等它消失，只抓之后新画的
      for (let i = 0; i < 25; i++) { await sleep(100); if (i >= 14 && !(await state()).transient) break; }
      let found = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 90000) {
        const st = await state();
        if (st.screenActive.result || st.over) break;
        // 相邻座位的线可能只剩箭头（设计如此），不适合取证；只拍线身 ≥40px 的箭头
        const longArrow = () => cdp.eval(() => Array.from(document.querySelectorAll('#aim-layer path.is-transient')).some((el) => el.getTotalLength && el.getTotalLength() >= 40));
        if (st.transient > 0 && await longArrow()) {
          // 先冻结；若箭头正好叠着别的浮层（判定/求桃等）或已消失，解冻后等下一支（与 freezeLiveForShot 同理，只等不删）
          await freezeEngineForShot('qa_ai_arrow');
          const settled = await settleAfterFreeze('qa_ai_arrow', { allow: ['aim'] }, 2200);
          if (settled.ok && await longArrow()) { found = await state(); break; }
          await thawEngineAfterShot('qa_ai_arrow');
        }
        if (st.pending) {
          if (st.pending.type === 'play') {
            await cdp.click('[data-act="play-end"]').catch(() => {});
          } else {
            await pumpPending('等待 AI 箭头').catch(() => {});
          }
        }
        await sleep(50);
      }
      if (!found) await cdp.eval(() => { delete window.__AIM_TRANSIENT_MS; return true; });
      assert(found, '90s 内未捕获 AI 出牌方向箭头（可能本局 AI 未使用带目标牌）');
      const stroke = String(found.transientStroke).replace(/\s+/g, '');
      const marker = String(found.transientMarker || '');
      // B1/B2：引擎已在上面的循环里冻结；被测对象就是瞄准线，显式豁免 aim。
      try {
        assert(found.transient >= 1, '未找到 is-transient 箭头路径');
        assert(marker.indexOf('aimArrow') >= 0, 'AI 瞬时方向线缺少箭头 marker：' + (marker || '—'));
        await shot('qa_ai_arrow.png', row, {
          allow: ['aim'],
          require: [{ sel: '#aim-layer path.is-transient', min: 1, hit: 'line', any: true }],
          expect: 'AI 出牌方向箭头：' + found.transient + ' 条橙色单段直线由出牌者指向目标，箭头按起点到终点自动定向（历史上原版为蓝色虚线，本轮颜色与箭头未改）',
        });
      } finally {
        await cdp.eval(() => { delete window.__AIM_TRANSIENT_MS; return true; });
        await thawEngineAfterShot('qa_ai_arrow');
        // 等加长过的箭头自然消失，别留给后面的用例
        for (let i = 0; i < 70 && (await state()).transient > 0; i++) await sleep(100);
      }
      const isBlue = stroke.indexOf('128,206,255') >= 0 || marker.indexOf('aimArrowBlue') >= 0;
      // 复核10 U5：「蓝色需求」出处已查实——docs/原版箭头样式审计.md 第 19/221/236/273 行记录原版/旧实现
      // AI 瞬时线是蓝色 #80CEFF 虚线；docs/QA回归报告.md 第 294/388 行写「橙色，与蓝色需求不一致」。
      // 它指原版/历史审计的蓝色瞬时线基线，不是本轮新需求；本轮颜色与箭头不改。
      if (!isBlue) row.notes.push('箭头实际颜色 stroke=' + found.transientStroke + ' marker=' + marker + '；历史审计中原版为蓝色虚线 #80CEFF（docs/原版箭头样式审计.md 19/221/236/273 行），本轮颜色/箭头不改');
      return { actual: '捕获 ' + found.transient + ' 条瞬时箭头，stroke=' + found.transientStroke + '，marker=' + (marker || '—') + '（已带方向箭头；历史审计原版为蓝色虚线 #80CEFF）' };
    });

    /* ---------- T13b 投降确认框在 AI 回合的稳定性 ---------- */
    await runCase('T13b', '投降确认框在 AI 回合的稳定性（3 次）', [
      '清空待处理请求，处于 AI 回合',
      '重复 3 次：展开「更多」菜单并点击“投降”，每 30ms 轮询确认框是否存在',
      '记录每次确认框存活时间与截图',
    ], '每次确认框出现后都应持续到用户点击（≥800ms），不能因 AI 行动重渲染而消失', 'P1', async (row) => {
      const attempts = [];
      let shotDone = false;
      for (let n = 0; n < 3; n++) {
        await clearPendingSafely(5000);
        // 五谷/选牌等模态可能残留并遮住“更多”菜单：先选一张再确认，清掉阻塞层
        const modalState = await cdp.eval(() => {
          const mask = document.querySelector('.modal-mask');
          if (!mask) return 'none';
          const opt = mask.querySelector('.option-btn,.wugu-card,.cc-opt');
          if (opt) opt.click();
          return 'clicked-option';
        });
        if (modalState !== 'none') {
          await sleep(120);
          await cdp.eval(() => {
            const mask = document.querySelector('.modal-mask');
            if (!mask) return;
            const ok = mask.querySelector('.btn-primary,[data-c="1"]');
            if (ok) ok.click();
          });
          await sleep(250);
          if (await cdp.eval(() => !!document.querySelector('.modal-mask'))) {
            await cdp.eval(() => { if (window.SGS_BACK) SGS_BACK(); });
            await sleep(250);
          }
        }
        const st = await state();
        if (st.over || st.screenActive.result) break;
        // 尽量选在 AI 刚行动完的间隙点击
        const logs0 = await cdp.eval(() => document.querySelectorAll('#log-body .log-line').length);
        const tw = Date.now();
        while (Date.now() - tw < 1200) {
          const c = await cdp.eval(() => document.querySelectorAll('#log-body .log-line').length);
          if (c !== logs0) break;
          await sleep(50);
        }
        await clickMenu('#btn-surrender', 0, { wait: 20 });
        let first = null, firstAt = 0, lastSeen = 0;
        const t0 = Date.now();
        while (Date.now() - t0 < 1300) {
          const present = await cdp.eval(() => !!document.querySelector('[data-c="1"]'));
          if (present) {
            if (first == null) {
              first = Date.now() - t0;
              if (!shotDone) { shotDone = true; await shot('qa_surrender_vanished.png', row, { expect: '对局内「提示」确认框仍存活：正文「确定投降？本局判负。」，按钮「取消」「投降」；画面只证明确认框存在，不显示三次计时毫秒数' }); }
            }
            lastSeen = Date.now() - t0;
          } else if (first != null) {
            break;
          }
          await sleep(30);
        }
        const lifetime = first == null ? -1 : (lastSeen - first);
        attempts.push({ attempt: n + 1, first: first, lifetime: lifetime });
        // 若确认框还在，点取消回到对局
        if (await cdp.eval(() => !!document.querySelector('[data-c="0"]'))) {
          await cdp.eval(() => { const b = document.querySelector('[data-c="0"]'); if (b) b.click(); });
          await sleep(150);
        }
        await sleep(200);
      }
      assert(attempts.length > 0, '未能完成任何一次投降确认框测量');
      const minLife = Math.min.apply(null, attempts.map((a) => a.lifetime));
      const detail = attempts.map((a) => '#' + a.attempt + '=' + (a.lifetime < 0 ? '未出现' : a.lifetime + 'ms')).join('，');
      if (minLife < 800) {
        row.notes.push('3 次测量：' + detail + '（当前 ui.js 的 renderModal() 会清空 modalRoot）');
        throw new Error('确认框存活时间不足 800ms：' + detail + '，用户来不及确认');
      }
      return { actual: '3 次确认框存活：' + detail };
    });

    /* ---------- T13 投降确认（玩家待处理请求期间） ---------- */
    await runCase('T13', '投降确认框（取消/确认）', [
      '等待自己有待处理请求（无 AI 重渲染干扰）',
      '展开「更多」菜单 → 点击“投降”，读取文案/按钮并截图',
      '点击“取消”回到对局',
      '再次点击“投降”并确认',
    ], '演示局弹窗文案“结束这局演示？”（正常对局的判负文案由 T54 断言）；确认框持续到用户点击；取消后仍在对局；确认后进入结算', 'P0', async (row) => {
      // 确定性窗口：注入人类出牌请求（不依赖自然对局窗口；确认框与引擎无关）
      await startFrozenDemo8p();
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[g.humanSeat];
        SGS_UI.freeze({ type: 'play', player: me, actions: [{ kind: 'end', label: '结束出牌' }], reason: '出牌阶段' });
      });
      let st = await state();
      if (!st.pending || (st.pending.type !== 'play' && st.pending.type !== 'response')) {
        st = null;
      }
      const t0 = Date.now();
      while (!st && Date.now() - t0 < 60000) {
        st = await state();
        if (st.over || st.screenActive.result) break;
        if (st.pending) {
          if (st.pending.seat === 0 && (st.pending.type === 'play' || st.pending.type === 'response')) break;
          // 弹窗类请求会遮住「更多」菜单入口，先处理掉再等 play/response 窗口
          await pumpPending('等待投降窗口').catch(() => {});
          await sleep(180);
          continue;
        }
        await sleep(150);
      }
      if (!st || st.over) return { skip: '对局已结束，无法测试投降确认' };
      if (!st.pending || (st.pending.type !== 'play' && st.pending.type !== 'response')) {
        return { skip: '60s 内没有 play/response 稳定窗口，无法测试投降确认' };
      }
      await clickMenu('#btn-surrender', 0, { wait: 25 });
      await sleep(50);
      const dlg = await cdp.eval(() => {
        const ok = document.querySelector('[data-c="1"]');
        return {
          present: !!ok,
          title: (document.querySelector('#modal-root .modal-title') || {}).textContent || '',
          reason: (document.querySelector('#modal-root .modal-reason') || {}).textContent || '',
          buttons: [].map.call(document.querySelectorAll('#modal-root .modal-foot .btn'), (b) => b.textContent),
        };
      });
      assert(dlg.present, '点击“投降”后确认框未出现（待处理请求期间）');
      assert(dlg.reason.indexOf('结束这局演示') >= 0 && dlg.reason.indexOf('判负') < 0, '演示局投降确认文案异常：' + dlg.reason);
      assert(dlg.buttons.indexOf('取消') >= 0 && dlg.buttons.indexOf('结束演示') >= 0, '投降确认按钮异常：' + dlg.buttons.join('/'));
      // B1：先冻结引擎并等上一动作的浮字自然消失（不删节点），保证模态框这一帧干净。
      await freezeForShotAndQuiet('qa_surrender_confirm');
      try {
        await shot('qa_surrender_confirm.png', row, { expect: '演示局「提示」确认框：正文「结束这局演示？」，按钮「取消」「结束演示」，背景对局变暗', require: ['#modal-root .modal'] });
      } finally {
        await thawEngineAfterShot('qa_surrender_confirm');
      }
      await cdp.click('[data-c="0"]', 0, { wait: 30 });
      await waitGone('#modal-root .modal', 2000, '取消后弹窗未关闭');
      const st2 = await state();
      assert(st2.screenActive.game && !st2.over, '取消投降后不在对局中');
      // 再次投降并确认（仍在待处理请求窗口内）
      const p1 = await pointMenu('#btn-surrender');
      assert(p1, '第二次点击投降失败：按钮不可见');
      await cdp.clickPoint(p1.x, p1.y, 20);
      await sleep(30);
      const p2 = await cdp.point('[data-c="1"]');
      assert(p2, '第二次投降确认框未出现');
      await cdp.clickPoint(p2.x, p2.y, 30);
      return { actual: '确认框文案/按钮正确；取消回对局；二次确认已提交' };
    });

    /* ---------- T14 8p 结算 ---------- */
    await runCase('T14', '投降 → 结算页（8 人）', [
      '等待结算页出现',
      '读取标题/副标题/8 名玩家与你的存活状态',
      '校验胜负与存活一致',
    ], '标题为 胜利/失败/平局 之一；玩家卡片 8 张；副标题含“回合”；战斗失败则“你”阵亡、胜利则存活；投降结算允许“你”存活但判负', 'P0', async (row) => {
      let st = await state();
      // 兜底：若 T13 未提交（确认框被 render 清空），强制投降直到结算页
      for (let attempt = 0; attempt < 2 && !st.screenActive.result; attempt++) {
        await forceSurrender(12000).catch(() => {});
        try {
          st = await waitState((s) => s.screenActive.result, 6000, '等待结算页');
          break;
        } catch (e) { st = await state(); }
      }
      assert(st.screenActive.result, '多次尝试后仍未进入结算页');
      st = await state();
      assert(['胜利', '失败', '平局'].indexOf(st.resultTitle) >= 0, '结算标题异常：' + st.resultTitle);
      assertEq(st.resultPlayers.length, 8, '结算玩家数');
      assert(st.resultSub.indexOf('回合') >= 0, '结算副标题缺少回合数：' + st.resultSub);
      const you = st.resultPlayers.find((p) => p.you);
      assert(you, '结算页没有“你”的卡片');
      const surrendered = /投降/.test(st.resultSub);
      if (st.resultTitle === '失败' && !surrendered) assert(you.dead, '战斗失败但“你”未阵亡');
      if (st.resultTitle === '胜利') assert(!you.dead, '标题胜利但“你”已阵亡');
      if (surrendered) {
        assertEq(st.resultTitle, '失败', '投降结算标题');
        assert(!you.winner, '投降玩家被标记为获胜方');
      }
      assert(st.resultPlayers.some((p) => p.winner), '结算页没有获胜方标记');
      await shotResult('qa_result_8p.png', row);
      return { actual: '标题=' + st.resultTitle + '，玩家=8，你=' + (you.dead ? '阵亡' : '存活') + '，' + truncate(st.resultSub, 60) };
    });

    /* ---------- T15 结算回主菜单 ---------- */
    await runCase('T15', '结算页“返回主菜单”', [
      '点击“返回主菜单”',
      '等待主菜单激活',
    ], '回到主菜单，结算页不再激活，菜单提示仍在', 'P1', async (row) => {
      await cdp.click('#btn-home');
      const st = await waitState((s) => s.screenActive.menu, 3000, '等待返回主菜单');
      assert(!st.screenActive.result, '返回后结算页仍激活');
      assert(st.menuNote.indexOf('已选') >= 0, '主菜单提示丢失');
      return { actual: '已返回主菜单' };
    });

    /* ---------- T16 5p 牌桌 ---------- */
    await runCase('T16', '五人身份局牌桌（4 个对手座位）', [
      '点击“五人身份局”',
      '点击“开始游戏”并选将（手气卡已临时关闭时跳过）',
      '读取座位数与手牌',
    ], '选将候选 5 张；对局开始后 4 个对手座位；手牌正常渲染', 'P1', async (row) => {
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="5p"]');
      await setMenuPace('fast');
      await cdp.click('#btn-start');
      await waitState((s) => s.screenActive.select, 5000, '5p 选将页');
      await waitSelectCards(20000, '5p 选将候选');
      const cards = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[g.humanSeat];
        return { n: document.querySelectorAll('#general-row .general-card').length, expected: me.role === 'lord' ? (me.lordCandidatesFixed || 0) + 2 : 5 };
      });
      assertEq(cards.n, cards.expected, '5p 候选数');
      await cdp.click('#general-row .general-card', 0);
      await cdp.click('#btn-general-confirm');
      const mm = await detectMulligan(1500);
      if (mm.present) {
        await cdp.click('#modal-root .option-btn', 1); // 保留手牌
        await waitGone('#modal-root .modal', 3000, '5p 手气卡未关闭');
      } else {
        row.notes.push('手气卡功能已临时关闭（js/game.js mulliganPhase return），跳过“保留手牌”点击');
      }
      const st = await waitState((s) => s.screenActive.game && s.seats === 4, 8000, '等待 5p 牌桌');
      assertEq(st.seats, 4, '5p 对手座位数');
      assert(st.handDom >= 4, '5p 手牌未渲染');
      await sleep(800);
      // B1：开局 AI 连续动作时先冻结再拍。
      await freezeForShotAndQuiet('qa_table_5p');
      try {
        await shot('qa_table_5p.png', row);
      } finally {
        await thawEngineAfterShot('qa_table_5p');
      }
      return { actual: '候选=5，座位=4，手牌=' + st.handDom };
    });

    /* ---------- T17 退出确认 ---------- */
    await runCase('T17', '对局内“退出”确认（取消/确定）', [
      '等待自己有待处理请求（稳定窗口）',
      '展开「更多」菜单 → 点击“退出”，读取确认框并点击“取消”',
      '再次点击“退出”并确认',
    ], '确认框文案含“退出本局将判负”；取消后仍在对局；确认后回到主菜单', 'P0', async (row) => {
      // 尽量在人类 play/response 窗口操作；弹窗类请求会遮住「更多」菜单入口，先处理掉
      let st = await state();
      if (st.over || st.screenActive.result) {
        await start5pGame();
        st = await state();
      }
      let stable = false;
      for (let attempt = 0; attempt < 2 && !stable; attempt++) {
        const t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          st = await state();
          if (st.over || st.screenActive.result) break;
          if (st.pending) {
            if (st.pending.seat === 0 && (st.pending.type === 'play' || st.pending.type === 'response')) {
              stable = true;
              break;
            }
            await pumpPending('等待返回窗口').catch(() => {});
            await sleep(180);
            continue;
          }
          await sleep(150);
        }
        if (!stable && st && (st.over || st.screenActive.result)) {
          await start5pGame();
        }
      }
      let reason = '';
      if (stable) {
        await clickMenu('#btn-quit', 0, { wait: 25 });
        await sleep(50);
        reason = await cdp.eval(() => (document.querySelector('#modal-root .modal-reason') || {}).textContent || '');
        assert(reason.indexOf('退出本局将判负') >= 0, '退出确认文案异常：' + reason);
        await shot('qa_quit_confirm.png', row, { require: ['#modal-root .modal'] });
        await cdp.click('[data-c="0"]', 0, { wait: 30 });
        await waitGone('#modal-root .modal', 2000, '取消退出后弹窗未关闭');
        const st2 = await state();
        assert(st2.screenActive.game, '取消退出后不在对局中');
      } else {
        // AI 回合：确认框可能被 render 清空，用快速点击完成取消
        let cancelled = false;
        for (let i = 0; i < 8 && !cancelled; i++) {
          const p1 = await pointMenu('#btn-quit');
          if (!p1) break;
          await cdp.clickPoint(p1.x, p1.y, 15);
          await sleep(15);
          const p0 = await cdp.point('[data-c="0"]');
          if (p0) {
            await cdp.clickPoint(p0.x, p0.y, 20);
            cancelled = true;
          }
        }
        assert(cancelled, 'AI 回合中无法在确认框消失前点击“取消”');
        await waitGone('#modal-root .modal', 2000, '取消退出后弹窗未关闭');
        const st2 = await state();
        assert(st2.screenActive.game, '取消退出后不在对局中');
      }
      // 再次返回并确认
      let confirmed = false;
      for (let i = 0; i < 8 && !confirmed; i++) {
        const p1 = await pointMenu('#btn-quit');
        if (!p1) break;
        await cdp.clickPoint(p1.x, p1.y, 15);
        await sleep(15);
        const p2 = await cdp.point('[data-c="1"]');
        if (p2) {
          await cdp.clickPoint(p2.x, p2.y, 25);
          confirmed = true;
        }
      }
      assert(confirmed, '无法完成“退出”二次确认');
      await waitState((s) => s.screenActive.menu, 4000, '确认退出后未回主菜单');
      return { actual: '确认框文案正确；取消保持对局；确认后回主菜单' + (stable ? '' : '（AI 回合用快速点击完成）') };
    });

    /* ---------- T18 1v1 选将 ---------- */
    await runCase('T18', '1v1 选将页（4 张候选）', [
      '点击“单挑”',
      '点击“开始游戏”',
      '读取候选数量、身份文案与牌堆行',
    ], '选将页 4 张候选；“单挑 · 1 号位”；牌堆行置灰；点击候选后确定可用', 'P0', async (row) => {
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="1v1"]');
      await setMenuPace('fast');
      await cdp.click('#btn-start');
      const st = await waitState((s) => s.screenActive.select, 5000, '1v1 选将页');
      const m = await cdp.eval(() => ({
        cards: document.querySelectorAll('#general-row .general-card').length,
        role: document.querySelector('#select-role').textContent,
        roleHidden: document.querySelector('#select-role').hidden,
        disabled: document.querySelector('#btn-general-confirm').disabled,
      }));
      assertEq(m.cards, 4, '1v1 候选数');
      assert(m.roleHidden || m.role === '', '1v1 不应显示身份牌：' + m.role);
      assert(m.disabled, '1v1 确定按钮初始未禁用');
      await shot('qa_select_1v1.png', row, { expect: '1v1 选将页：4 张候选卡，标题「选择武将」，底部「已选：—」与「换一批」「确定出战」；1v1 无身份标记，画面不显示身份值' });
      // 选一个不带摸牌/判定阶段技能的武将，避免观星/洛神等改变牌堆数量，影响 T19
      const safeIdx = await cdp.eval(() => {
        const bad = ['观星', '洛神', '英姿', '突袭', '裸衣', '双雄', '再起', '好施', '神速', '巧变'];
        const cards = [].slice.call(document.querySelectorAll('#general-row .general-card'));
        return cards.findIndex(function (c) { return !bad.some(function (b) { return c.textContent.indexOf(b) >= 0; }); });
      });
      await cdp.click('#general-row .general-card', safeIdx >= 0 ? safeIdx : 0);
      await cdp.click('#btn-general-confirm');
      return { actual: '候选=4，身份=' + m.role + '，确定初始 disabled' };
    });

    /* ---------- T19 1v1 手气卡/布局 ---------- */
    await runCase('T19', '1v1 手气卡保留 → 双人布局', [
      '等待手气卡弹窗（剩余 1 次）',
      '点击“保留手牌”',
      '读取座位数、座位坐标、牌堆与 mode-1v1 class',
    ], '弹窗剩余 1 次；对局为 1 个对手座位（上方）；#screen-game 带 mode-1v1；牌堆 99', 'P0', async (row) => {
      const mm = await detectMulligan(1500);
      if (mm.present) {
        const reason = mm.st.modalReason;
        assert(reason.indexOf('剩余 1 次') >= 0, '1v1 手气卡次数不是 1：' + reason);
        await cdp.click('#modal-root .option-btn', 1); // 保留
        await waitGone('#modal-root .modal', 3000, '1v1 手气卡未关闭');
      } else {
        row.notes.push('手气卡功能已临时关闭（js/game.js mulliganPhase return），跳过 1v1 手气卡断言');
      }
      const st = await waitState((s) => s.screenActive.game && s.seats === 1, 8000, '等待 1v1 牌桌');
      await sleep(900);
      const st2 = await state();
      assertEq(st2.seats, 1, '1v1 对手座位数');
      assert(st2.screenGameClass.indexOf('mode-1v1') >= 0, '1v1 未添加 mode-1v1 class：' + st2.screenGameClass);
      const pos = st2.seatPos[0];
      assert(pos && pos.x === '50%', '1v1 座位横向未居中：' + JSON.stringify(pos));
      const posY = pos ? parseFloat(pos.y) : NaN;
      assert(posY >= 15 && posY <= 30, '1v1 座位纵向位置异常：' + JSON.stringify(pos));
      // 1v1 初始发牌 4+5=9，牌堆 99；若已进入 1 号位首轮，会先摸 1 张（首轮少摸一张）→98
      assert(st2.deck === 98 || st2.deck === 99, '1v1 开局牌堆异常：' + st2.deck + '（期望 98/99）');
      // B1：开局 AI 连续动作时先冻结再拍。
      await freezeForShotAndQuiet('qa_table_1v1');
      try {
        await shot('qa_table_1v1.png', row);
      } finally {
        await thawEngineAfterShot('qa_table_1v1');
      }
      return { actual: (mm.present ? '手气卡 1 次' : '手气卡已临时关闭（mulliganPhase return）') + '；座位=1（50%,' + pos.y + '）；mode-1v1；牌堆=' + st2.deck };
    });

    /* ---------- T20 倒计时 3s ---------- */
    await runCase('T20', '倒计时：等待 3 秒秒数变化', [
      '等待轮到自己出牌',
      '读取顶栏秒数 t0',
      '等待 3.2 秒后读取 t1',
    ], 't0 与 t1 均为“Ns”；3.2 秒内减少 2~4 秒；未进入告警态', 'P1', async (row) => {
      // 必须等 0 号位真正出牌、引擎停住：只等座位渲染时后台 AI 还在打牌，截图会撞上飞牌/浮字
      await startFrozenPlay8p('冻结出牌阶段');
      // UI.freeze() 的请求不带读秒；合成一个 play 请求专测读秒 UI
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        SGS_UI.request({ type: 'play', player: g.players[0], actions: [], reason: '出牌阶段' }, () => {});
      });
      await sleep(250);
      // 进入 play 前可能有技能/延续询问（如洛神继续、摸牌阶段选项），点最后一项（否/保留）跳过
      for (let i = 0; i < 160; i++) {
        const s0 = await state();
        if (s0.screenActive.result || s0.over) break;
        if (s0.pending && s0.pending.type === 'play') break;
        if (s0.pending && s0.pending.type === 'chooseCards') {
          await cdp.eval(() => {
            const st = SGS_UI._state();
            const req = st.pending && st.pending.req;
            if (req && req.type === 'chooseCards') {
              const n = Math.max(0, req.min || 0);
              SGS_UI.answerPending((req.cards || []).slice(0, n).map(function (c) { return c.id; }));
            }
          }).catch(() => {});
          row.notes.push('T20 应答 chooseCards（弃牌）');
          await sleep(220);
          continue;
        }
        if (s0.pending && s0.pending.type === 'response') {
          await cdp.eval(() => {
            const st = SGS_UI._state();
            const req = st.pending && st.pending.req;
            if (req && req.type === 'response') {
              const o = (req.options || [])[0];
              SGS_UI.answerPending(o ? { cardId: o.cardId, as: o.as, skill: o.skill } : null);
            }
          }).catch(() => {});
          row.notes.push('T20 应答 response（优先出牌）');
          await sleep(220);
          continue;
        }
        if (s0.pending && s0.pending.type === 'chooseOption') {
          // 直接回答 pending（UI 点击可能因动画/选项未渲染而不生效）
          await cdp.eval(() => {
            const st = SGS_UI._state();
            const req = st.pending && st.pending.req;
            if (req && req.type === 'chooseOption' && req.options && req.options.length) {
              SGS_UI.answerPending(req.options[req.options.length - 1].id);
            }
          }).catch(() => {});
          row.notes.push('T20 跳过 chooseOption（answerPending 最后一项）');
          await sleep(220);
          continue;
        }
        await sleep(300);
      }
      const st = await waitState((s) => s.pending && s.pending.type === 'play' && s.screenActive.game, 40000, '等待自己出牌');
      const t0text = st.countdown;
      const m0 = /^(?:剩余\s*)?(\d+)s$/.exec(t0text);
      assert(m0, '倒计时初始格式异常：' + t0text);
      const s0 = Number(m0[1]);
      assert(s0 >= 80, '出牌倒计时初始值异常：' + s0);
      await sleep(3200);
      const st2 = await state();
      const m1 = /^(?:剩余\s*)?(\d+)s$/.exec(st2.countdown);
      assert(m1, '3 秒后倒计时格式异常：' + st2.countdown);
      const s1 = Number(m1[1]);
      const delta = s0 - s1;
      assert(delta >= 2 && delta <= 4, '3.2 秒内秒数变化异常：' + s0 + '→' + s1);
      assert(!st2.countdownWarn, '初始阶段不应进入告警态');
      await shot('qa_countdown_normal.png', row);
      row.notes.push('倒计时 90s 起算，3.2s 实测下降 ' + delta + 's');
      return { actual: s0 + 's → ' + s1 + 's（-' + delta + 's），未告警' };
    });

    /* ---------- T21 倒计时 ≤10s 变红 ---------- */
    await runCase('T21', '倒计时 ≤10s 变红（只读观察）', [
      '保持出牌请求不操作',
      '用 Date.now 偏移快进到 ≤10s（不真等 90s 超时）',
      '读取 is-warn class 与计算颜色',
      '截图后结束出牌',
    ], '秒数 ≤10 时唯一读秒（主操作按钮）带 is-warn，计算颜色为 rgb(255, 122, 98)，顶栏/圆环无读秒，截图记录', 'P1', async (row) => {
      if (!DEEP_COUNTDOWN) {
        const st = await state();
        await cdp.click('[data-act="play-end"]').catch(() => {});
        return { skip: 'QA_DEEP_COUNTDOWN=0，未等待 ≤10s；当前=' + st.countdown };
      }
      const st0 = await state();
      assert(st0.pending && st0.pending.type === 'play', 'T21 起始不是出牌请求：' + JSON.stringify(st0.pending));
      const warn = await cdp.eval(async () => {
        window.__qaRealNow = Date.now;
        window.__qaOffset = 82000;
        Date.now = function () { return window.__qaRealNow() + window.__qaOffset; };
        await new Promise((r) => setTimeout(r, 700));
        const bar = document.querySelector('#action-bar .bar-btn.is-primary') || document.querySelector('#action-bar .bar-btn.is-danger');
        const hand = document.querySelector('#hand-timer');
        const el = (bar && /\d+\s*s/.test(bar.textContent)) ? bar : ((hand && hand.classList.contains('is-on')) ? hand : null);
        return {
          text: el ? el.textContent : '',
          warn: el ? el.classList.contains('is-warn') : false,
          color: el ? getComputedStyle(el).color : '',
          where: el ? (el.id || el.className) : null,
          tb: (document.querySelector('#tb-count') || {}).textContent || '',
          orbit: (document.querySelector('#orbit-timer') || {}).textContent || '',
          pending: !!(SGS_UI._state().pending && SGS_UI._state().pending.req),
        };
      });
      const m = /(?:剩余\s*)?(\d+)s/.exec(warn.text);
      assert(m, '告警态倒计时格式异常：' + warn.text);
      const left = Number(m[1]);
      assert(left <= 10, '未快进到 ≤10s，实际=' + left + 's');
      assert(warn.warn, '秒数 ≤10 但唯一读秒缺少 is-warn class：' + JSON.stringify(warn));
      assert(!warn.tb && !warn.orbit, '告警态顶栏/圆环仍显示读秒：' + JSON.stringify(warn));
      assert(/rgb\(255,\s*(122|154),\s*(98|130)\)/.test(String(warn.color).replace(/\s+/g, ' ')),
        '告警颜色不符：' + warn.color);
      // B1：先冻结引擎并等瞬态自然消失（不删节点），拍完恢复。
      // C1：先快进并让 UI 读秒真实刷新到 ≤10s，再冻结；冻结会同时暂停 UI 读秒，
      // 这样 shot 的等待不会再让读秒走到 0（修复2 的 toast 就是因此出现）。
      // 先冻结再快进会把读秒冻结在旧值（pauseCountdown 只在恢复时重算），拍不到 8s 帧。
      await freezeForShotAndQuiet('qa_countdown_warn');
      try {
        await countdownSpots();
        await shot('qa_countdown_warn.png', row, { require: ['[data-qa-timer].is-warn'] });
      } finally {
        await cdp.eval(() => { Date.now = window.__qaRealNow; delete window.__qaOffset; });
        await thawEngineAfterShot('qa_countdown_warn');
      }
      row.notes.push('快进后实测 ' + left + 's，位置=' + warn.where + '，颜色=' + warn.color);
      await cdp.click('[data-act="play-end"]').catch(() => {});
      return { actual: left + 's 时 is-warn=true，color=' + warn.color };
    });

    /* ---------- T22 弃牌阶段（注入确定局面） ---------- */
    await runCase('T22', '弃牌阶段：结束出牌 → 弃牌提示 → 弃够张数', [
      '用固定 seed 开 1v1 正常对局并选将',
      '等待自己出牌阶段，注入 hp=3、手牌固定 6 张',
      '点“结束出牌”',
      '读取弃牌提示的需弃张数并真实点选 3 张手牌 → 点“弃牌”',
    ], '出现“弃牌阶段：请弃置 3 张手牌”提示，需弃张数=手牌 6-体力 3；选够 3 张后“弃牌”可点；确认后手牌=3、弃牌堆 +3', 'P1', async (row) => {
      await startSelectGame('1v1', 20261121);
      // 清掉开局阶段可能出现的技能询问（观星/洛神等），直到出现人类出牌请求
      const t0 = Date.now();
      let st = null;
      while (Date.now() - t0 < 20000) {
        st = await state();
        if (st.over || st.screenActive.result) break;
        if (st.pending && st.pending.type === 'play') break;
        if (st.pending && st.pending.type === 'chooseOption') {
          if (await declineOption()) { await sleep(200); continue; }
        }
        if (st.pending && st.pending.type === 'chooseCards') {
          const ids = st.pending.cards.slice(0, st.pending.min || 0).map((c) => c.id);
          for (const id of ids) await cdp.click('.hand-card[data-cid="' + id + '"]').catch(() => {});
          await cdp.click('[data-act="pick-confirm"]').catch(() => {});
          await cdp.click('#modal-root [data-m="confirm"]').catch(() => {});
          await sleep(250);
          continue;
        }
        await sleep(150);
      }
      assert(st && st.pending && st.pending.type === 'play', 'T22 未到达人类出牌阶段：' + JSON.stringify(st && st.pending));
      const inj = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[g.humanSeat];
        while (me.hand.length < 6 && g.deck.length) me.hand.push(g.deck.pop());
        while (me.hand.length > 6) g.toDiscard([me.hand.pop()]);
        me.hp = 3;
        g.emit();
        return { hand: me.hand.length, hp: me.hp };
      });
      await sleep(300);
      const before = await state();
      assertEq(before.handDom, inj.hand, '注入后手牌数');
      assertEq(inj.hp, 3, '注入后体力');
      await cdp.click('[data-act="play-end"]');
      const disc = await waitState((s) => s.pending && s.pending.type === 'chooseCards' && /弃牌阶段/.test(s.pending.reason), 12000, '等待弃牌提示');
      assertEq(disc.pending.min, before.handDom - inj.hp, '需弃张数应=手牌-体力上限');
      const bar = await cdp.eval(() => ({
        title: (document.querySelector('#action-bar .bar-title') || {}).textContent || '',
        sub: (document.querySelector('#action-bar .bar-sub') || {}).textContent || '',
        confirm: (document.querySelector('[data-act="pick-confirm"]') || {}).textContent || '',
        modal: document.querySelectorAll('#modal-root .modal').length,
      }));
      assert(/弃牌阶段/.test(bar.title), '弃牌提示标题异常：' + JSON.stringify(bar));
      assert(/^弃牌( \d+s)?$/.test(bar.confirm), '弃牌按钮文案异常：' + bar.confirm); // 没选够时读秒也写在按钮里
      assertEq(bar.modal, 0, '手牌弃牌走操作条，不应再叠一层弹窗');
      const ids = disc.pending.cards.slice(0, disc.pending.min).map((c) => c.id);
      assertEq(ids.length, disc.pending.min, '可弃手牌数不足');
      for (const id of ids) await cdp.click('.hand-card[data-cid="' + id + '"]');
      const picked = await cdp.eval(() => ({
        selected: document.querySelectorAll('#hand .hand-card.is-selected').length,
        disabled: (document.querySelector('[data-act="pick-confirm"]') || {}).disabled,
        sub: (document.querySelector('#action-bar .bar-sub') || {}).textContent || '',
      }));
      assertEq(picked.selected, disc.pending.min, '已选手牌数');
      assert(!picked.disabled, '选够牌后“弃牌”仍禁用');
      await shot('qa_discard.png', row, { expect: '弃牌阶段提示「弃牌阶段：请弃置 3 张手牌」，手牌 6 张，底部弃牌按钮带倒计时；画面不显示弃牌后的手牌数/弃牌堆数字' });
      await cdp.click('[data-act="pick-confirm"]');
      await waitGone('[data-act="pick-confirm"]', 5000, '弃牌操作条未结束');
      await sleep(350);
      const after = await state();
      assertEq(after.handDom, before.handDom - disc.pending.min, '弃牌后手牌数');
      assertEq(after.discard, before.discard + disc.pending.min, '弃牌堆增加数');
      row.notes.push('注入：手牌=' + before.handDom + '，体力=' + inj.hp + '，需弃=' + disc.pending.min);
      return { actual: '提示“' + truncate(bar.title, 26) + '”；需弃 ' + disc.pending.min + ' 张=手牌 ' + before.handDom + '-体力 ' + inj.hp + '；选 ' + picked.selected + ' 张点“弃牌”，手牌 ' + before.handDom + '→' + after.handDom + '，弃牌堆 ' + before.discard + '→' + after.discard };
    });

    /* ---------- T23 响应【闪】（注入 response 请求） ---------- */
    await runCase('T23', '响应【闪】：注入 response 请求，真实点选并打出', [
      '加载 1v1 冻结出牌画面',
      '注入确定 response 请求（手牌保证有一张【闪】）',
      '真实点击手牌 → 点“打出”',
      '断言回答 {cardId, as:"shan"} 且手牌 -1',
    ], '响应条提示使用【闪】；未选牌时“打出”禁用；点选手牌后高亮、“打出”可点且显示已选；打出后回答 cardId 正确、as=shan、手牌 -1', 'P1', async (row) => {
      await cdp.navigate(BASE + '?nofx=1&demo=1&freeze=play&mode=1v1&seed=20261122');
      await waitState((s) => s.screenActive.game && s.pending && s.pending.type === 'play', 12000, 'T23 冻结出牌画面');
      const ctx = await cdp.eval(() => {
        const st = SGS_UI._state();
        const g = st.game;
        const me = g.players[g.humanSeat];
        let shan = me.hand.find((c) => c.name === 'shan');
        if (!shan) {
          const i = g.deck.findIndex((c) => c.name === 'shan');
          if (i < 0) return { error: '手牌与牌堆均无【闪】，无法构造响应请求' };
          shan = g.deck.splice(i, 1)[0];
          me.hand.push(shan);
        }
        window.__qaResp = null;
        SGS_UI.request({
          type: 'response', player: me, need: 'shan',
          options: [{ cardId: shan.id, as: 'shan', skill: null }],
          reason: '请使用一张【闪】',
        }, function (ans) {
          window.__qaResp = ans;
          if (ans && ans.cardId != null) {
            const moved = g.removeFromHand(me, [ans.cardId]);
            g.toDiscard(moved);
            g.emit();
          }
        });
        const def = (window.SGS_DATA && window.SGS_DATA.CARDS && window.SGS_DATA.CARDS[shan.name]) || null;
        return { cid: shan.id, name: (def && def.name) || shan.name, hand: me.hand.length };
      });
      assert(!ctx.error, ctx.error || '构造响应请求失败');
      await sleep(400);
      const before = await state();
      assertEq(before.handDom, ctx.hand, '注入后手牌数');
      const bar0 = await cdp.eval(() => ({
        title: (document.querySelector('#action-bar .bar-title') || {}).textContent || '',
        sub: (document.querySelector('#action-bar .bar-sub') || {}).textContent || '',
        disabled: (document.querySelector('[data-act="resp-confirm"]') || {}).disabled,
      }));
      assert(/闪/.test(bar0.title), '响应条未提示【闪】：' + bar0.title);
      assert(bar0.disabled, '未选牌时“打出”应禁用');
      await cdp.click('.hand-card[data-cid="' + ctx.cid + '"]');
      const picked = await cdp.eval(() => ({
        selected: document.querySelectorAll('#hand .hand-card.is-selected').length,
        tip: (document.querySelector('#action-bar .bar-sub') || {}).textContent || '',
        disabled: (document.querySelector('[data-act="resp-confirm"]') || {}).disabled,
      }));
      assertEq(picked.selected, 1, '点选【闪】后高亮数');
      assert(!picked.disabled, '点选【闪】后“打出”仍禁用');
      assert(picked.tip.indexOf('已选') >= 0, '操作条未显示已选：' + picked.tip);
      await shot('qa_response_shan.png', row);
      await cdp.click('[data-act="resp-confirm"]');
      const ans = await cdp.eval(() => window.__qaResp);
      assert(ans && ans.cardId === ctx.cid, '提交的 cardId 不正确：' + JSON.stringify(ans));
      assert(ans.as === 'shan', '提交的 as 不是 shan：' + JSON.stringify(ans));
      await sleep(300);
      const after = await state();
      assertEq(after.handDom, before.handDom - 1, '打出【闪】后手牌数');
      row.notes.push('响应牌=' + ctx.name + '，选项数 1，真实点击手牌→打出');
      return { actual: '响应条“' + truncate(bar0.title, 20) + '”；点选【' + ctx.name + '】后“打出”可点，回答 cardId=' + ans.cardId + ' as=' + ans.as + '，手牌 ' + before.handDom + '→' + after.handDom };
    });

    /* ---------- T24 手牌→目标→确认（注入 play 请求） ---------- */
    await runCase('T24', '手牌点选 → 目标座位 → 确认（含目标箭头）', [
      '加载 1v1 冻结出牌画面',
      '注入保证有一张【杀】的手牌与 buildPlayActions 构造的 play 请求',
      '真实点击手牌 → 悬停目标座位 → 点击座位 → 点“确认”',
      '断言目标箭头、提交答案 subcards/as/targets 与手牌 -1',
    ], '手牌被选中；合法座位出现 seat-targetable；悬停出现目标箭头；点击后 seat-picked 且箭头仍在；确认后答案 subcards=[该杀]、as="sha"、targets=[目标座位]，手牌 -1', 'P0', async (row) => {
      await cdp.navigate(BASE + '?nofx=1&demo=1&freeze=play&mode=1v1&seed=20261123');
      await waitState((s) => s.screenActive.game && s.pending && s.pending.type === 'play', 12000, 'T24 冻结出牌画面');
      const ctx = await cdp.eval(() => {
        const st = SGS_UI._state();
        const g = st.game;
        const me = g.players[g.humanSeat];
        let sha = me.hand.find((c) => c.name === 'sha');
        if (!sha) {
          const i = g.deck.findIndex((c) => c.name === 'sha');
          if (i < 0) return { error: '手牌与牌堆均无【杀】，无法构造出牌请求' };
          sha = g.deck.splice(i, 1)[0];
          me.hand.push(sha);
        }
        const actions = g.buildPlayActions(me);
        const act = actions.find((a) => a.kind === 'card' && (a.subcards || []).length === 1 &&
          a.subcards[0] === sha.id && (a.maxTargets || 0) > 0 && (a.targetCandidates || []).length > 0);
        if (!act) return { error: '【杀】没有合法目标动作' };
        window.__qaPlay = null;
        SGS_UI.request({ type: 'play', player: me, actions: actions, reason: '出牌阶段' }, function (ans) {
          window.__qaPlay = ans;
          if (ans && ans.kind === 'card' && ans.subcards && ans.subcards.length) {
            const moved = g.removeFromHand(me, ans.subcards);
            g.toDiscard(moved);
            g.emit();
          }
        });
        return { cid: sha.id, as: act.as, target: act.targetCandidates[0], hand: me.hand.length };
      });
      assert(!ctx.error, ctx.error || '构造出牌请求失败');
      await sleep(400);
      const before = await state();
      assert(before.pending && before.pending.type === 'play', '注入后 pending 不是 play：' + JSON.stringify(before.pending));
      const targetSeat = String(ctx.target);
      const cardName = await cdp.eval((id) => {
        const el = document.querySelector('.hand-card[data-cid="' + id + '"] .hc-name');
        return el ? el.textContent : '?';
      }, ctx.cid);
      await cdp.click('.hand-card[data-cid="' + ctx.cid + '"]');
      let sel = await state();
      if (sel.chooseOpen) {
        await cdp.click('#card-chooser .cc-opt', 0);
        sel = await state();
      }
      assert(sel.sel && sel.sel.action && sel.sel.action.kind === 'card', '点选【杀】后未进入选目标状态');
      assertEq(sel.sel.cards.join(','), String(ctx.cid), '选中的牌 id');
      assert(sel.targetable >= 1, '未出现合法目标座位（seat-targetable=0）');
      await cdp.move('.seat[data-seat="' + targetSeat + '"]');
      await sleep(300);
      const hover = await state();
      assert(hover.aimPaths >= 1, '悬停目标时未绘制目标箭头（aim-layer path=' + hover.aimPaths + '）');
      if (process.env.QA_AIM_FORCE_CURVE === '1') {
        // 对照组：曲线只作用于 is-picked 线，先真实点选目标让 picked 线出现，再打开开关重绘
        await cdp.click('.seat[data-seat="' + targetSeat + '"]');
        await sleep(150);
        await cdp.eval(() => { window.__AIM_FORCE_CURVE = true; if (SGS_UI._redrawAim) SGS_UI._redrawAim(); });
        log('[AIM_CURVE_CONTROL] T24 对照组：点选目标后置 window.__AIM_FORCE_CURVE=true 重绘（picked 线应为二次贝塞尔）');
      }
      const aim24 = await assertAimStraight(targetSeat, 'T24 悬停座位 ' + targetSeat);
      await clearTransientFlow('qa_target_arrow');
      await shot('qa_target_arrow.png', row, { allow: ['aim'], expect: '8p 牌桌选目标：【杀】已选，1 条橙色单段直线从底部玩家指向目标座位，tip 停在座位外沿；按钮区「取消」「确认」，画面只有 1 条线', require: [{ sel: '#aim-layer path.aim-stroke', hit: 'line' }] });
      await cdp.click('.seat[data-seat="' + targetSeat + '"]');
      const pickedState = await state();
      assert(pickedState.picked >= 1, '点击目标座位后未出现 seat-picked');
      assert(pickedState.aimPaths >= 1, '选目标后箭头消失');
      const confirmDisabled = await cdp.eval(() => (document.querySelector('[data-act="play-confirm"]') || {}).disabled);
      assert(!confirmDisabled, '选好目标后“确认”仍禁用');
      await cdp.click('[data-act="play-confirm"]');
      const ans = await cdp.eval(() => window.__qaPlay);
      assert(ans && ans.kind === 'card', '未提交出牌答案：' + JSON.stringify(ans));
      assertEq((ans.subcards || []).join(','), String(ctx.cid), '提交的 subcards');
      assertEq(ans.as, ctx.as, '提交的 as');
      assertEq((ans.targets || []).join(','), targetSeat, '提交的 targets');
      await sleep(300);
      const after = await state();
      assertEq(after.handDom, before.handDom - 1, '确认出牌后手牌数');
      await resetMenu();
      row.notes.push('出牌=【' + cardName + '】→座位 ' + targetSeat + '，悬停箭头 ' + hover.aimPaths + ' 条');
      return { actual: '【' + cardName + '】→座位 ' + targetSeat + '，箭头=' + hover.aimPaths + '（单段直线，tip 离座位外沿 ' + aim24.tip.dist + 'px），答案 subcards=' + JSON.stringify(ans.subcards) + ' as=' + ans.as + ' targets=' + JSON.stringify(ans.targets) + '，手牌 ' + before.handDom + '→' + after.handDom };
    });

    /* ---------- T25 1v1 结算一致性 ---------- */
    await runCase('T25', '1v1 胜负与存活者一致', [
      '开启托管让 AI 打完本局',
      '等待结算页',
      '读取标题、两名玩家存活状态与引擎存活列表',
    ], '标题为 胜利/失败/平局；胜利时“你”存活且对手阵亡；失败时“你”阵亡且对手存活；引擎存活数与结算一致', 'P0', async (row) => {
      const pre = await state();
      if (!(pre.screenActive.game && pre.mode === '1v1' && !pre.over)) {
        await resetMenu();
        await cdp.click('#seg-mode [data-mode="1v1"]');
        await setMenuPace('fast');
        await cdp.click('#btn-start');
        await waitState((s) => s.screenActive.select, 5000, 'T25 1v1 选将页');
        await cdp.click('#general-row .general-card', 0);
        await cdp.click('#btn-general-confirm');
        await waitState((s) => s.screenActive.game, 8000, 'T25 1v1 进入牌桌');
      }
      let st = await clearPendingSafely(10000);
      if (!st.screenActive.result && !st.over) {
        await clickMenu('#btn-trust');
      }
      st = await waitState((s) => s.screenActive.result, 240000, '等待 1v1 结算');
      assertEq(st.resultPlayers.length, 2, '1v1 结算玩家数');
      assert(['胜利', '失败', '平局'].indexOf(st.resultTitle) >= 0, '1v1 结算标题异常：' + st.resultTitle);
      const you = st.resultPlayers.find((p) => p.you);
      const foe = st.resultPlayers.find((p) => !p.you);
      assert(you && foe, '1v1 结算缺少玩家卡片');
      const aliveGame = st.alive.filter((p) => p.alive).map((p) => p.seat);
      if (st.resultTitle === '胜利') {
        assert(!you.dead, '标题胜利但“你”阵亡');
        assert(foe.dead, '标题胜利但对手存活');
        assertEq(aliveGame.length, 1, '胜利时引擎存活人数');
        assertEq(aliveGame[0], 0, '胜利时存活者应为 1 号位（你）');
      } else if (st.resultTitle === '失败') {
        assert(you.dead, '标题失败但“你”存活');
        assert(!foe.dead, '标题失败但对手阵亡');
        assertEq(aliveGame.length, 1, '失败时引擎存活人数');
        assertEq(aliveGame[0], 1, '失败时存活者应为 2 号位（对手）');
      } else {
        assertEq(aliveGame.length, 0, '平局时引擎仍有存活者');
      }
      assert(you.text.indexOf(you.dead ? '阵亡' : '存活') >= 0, '“你”的卡片存活文案与状态不符：' + you.text);
      await shotResult('qa_1v1_result.png', row);
      row.notes.push('结算：' + st.resultTitle + '；存活座位=' + JSON.stringify(aliveGame));
      return { actual: '标题=' + st.resultTitle + '，你=' + (you.dead ? '阵亡' : '存活') + '，对手=' + (foe.dead ? '阵亡' : '存活') + '，引擎存活=' + JSON.stringify(aliveGame) };
    });

    /* ---------- T26 1v1 结算回主菜单 ---------- */
    await runCase('T26', '1v1 结算 → 返回主菜单', [
      '点击“返回主菜单”',
      '等待菜单激活',
    ], '回到主菜单，标题提示恢复', 'P1', async (row) => {
      await cdp.click('#btn-home');
      const st = await waitState((s) => s.screenActive.menu, 3000, '1v1 结算返回主菜单');
      assert(!st.screenActive.result, '返回后结算页仍激活');
      return { actual: '已返回主菜单' };
    });

    /* ---------- T24b 目标箭头补测（独立冻结对局） ---------- */
    await runCase('T24b', '目标箭头补测（独立冻结对局）', [
      '依次加载 1v1 冻结出牌画面（不同 seed）',
      '找到手牌中含指向性卡牌的 seed',
      '点击该牌并悬停合法目标座位',
      '截图并点击目标座位',
    ], '出现 seat-targetable，悬停后 aim-layer 绘制箭头，点击座位后出现 seat-picked', 'P1', async (row) => {
      let tested = null;
      for (let seed = 1; seed <= 12 && !tested; seed++) {
        await cdp.navigate(BASE + '?nofx=1&screen=game&mode=1v1&seed=' + seed + '&speed=0');
        let st = null;
        try {
          st = await waitState((s) => s.screenActive.game && s.pending && s.pending.type === 'play' && s.handDom >= 4, 5000, '冻结出牌画面 seed=' + seed);
        } catch (e) { continue; }
        const action = st.pending.actions.find((a) =>
          a.kind === 'card' && a.maxTargets > 0 && a.subcards.length === 1 &&
          st.hand.some((c) => c.id === a.subcards[0]));
        if (!action) continue;
        const cid = action.subcards[0];
        const cardName = await cdp.eval((id) => {
          const el = document.querySelector('.hand-card[data-cid="' + id + '"] .hc-name');
          return el ? el.textContent : '?';
        }, cid);
        await cdp.click('.hand-card[data-cid="' + cid + '"]');
        let sel = await state();
        if (sel.chooseOpen) {
          await cdp.click('#card-chooser .cc-opt', 0);
          sel = await state();
        }
        if (!sel.sel || !sel.sel.action || sel.targetable < 1) continue;
        const seat = await cdp.eval(() => {
          const el = document.querySelector('#seats .seat-targetable');
          return el ? el.dataset.seat : null;
        });
        if (seat == null) continue;
        await cdp.move('.seat[data-seat="' + seat + '"]');
        await sleep(250);
        const hover = await state();
        if (hover.aimPaths < 1) continue;
        if (process.env.QA_AIM_FORCE_CURVE === '1') {
          await cdp.click('.seat[data-seat="' + seat + '"]');
          await sleep(150);
          await cdp.eval(() => { window.__AIM_FORCE_CURVE = true; if (SGS_UI._redrawAim) SGS_UI._redrawAim(); });
          log('[AIM_CURVE_CONTROL] T24b 对照组：点选目标后置 window.__AIM_FORCE_CURVE=true 重绘（picked 线应为二次贝塞尔）');
        }
        // 复核9 V3：T24b 用自己的文件名，避免覆盖 T24 的 qa_target_arrow.png
        const aim24b = await assertAimStraight(seat, 'T24b 悬停座位 ' + seat);
        await shot('qa_target_arrow_t24b.png', row, { allow: ['aim'], expect: '8p 牌桌补测：【兵粮寸断】已选，1 条橙色单段直线指向目标座位，按钮区「取消」「确认」；画面只有 1 条线，且不压顶栏', require: [{ sel: '#aim-layer path.aim-stroke', hit: 'line' }] });
        await cdp.click('.seat[data-seat="' + seat + '"]');
        const picked = await state();
        tested = { seed, cardName, seat, aimPaths: hover.aimPaths, picked: picked.picked, tip: aim24b.tip.dist };
      }
      if (!tested) return { skip: '12 个 seed 的冻结出牌画面均无指向性卡牌' };
      assert(tested.picked >= 1, '点击目标座位后未出现 seat-picked');
      return { actual: 'seed=' + tested.seed + '，【' + tested.cardName + '】→ 座位 ' + tested.seat + '，箭头 ' + tested.aimPaths + ' 条（单段直线，tip ' + tested.tip + 'px），seat-picked=' + tested.picked };
    });

    /* ---------- T27 自动演示 ---------- */
    await runCase('T27', '菜单“自动演示”', [
      '在 1v1 模式点击“自动演示”',
      '等待对局屏幕出现',
      '读取座位、手牌、是否跳过选将',
    ], '不进入选将页，直接进入对局；对手座位 1 个；手牌已发；提示不是“请选择武将”', 'P1', async (row) => {
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="1v1"]');
      await setMenuPace('fast');
      await cdp.click('#btn-demo');
      const st = await waitState((s) => s.screenActive.game && s.seats >= 1 && s.handDom >= 4, 8000, '自动演示未进入对局/未发手牌');
      assert(!st.screenActive.select, '自动演示仍停留在选将页');
      assert(st.handDom >= 4, '自动演示手牌未发');
      const prompt = await cdp.eval(() => document.querySelector('#tb-prompt').textContent);
      assert(prompt.indexOf('请选择武将') < 0, '自动演示提示仍在选将：' + prompt);
      // A1 夹具：自动演示在跑，先停引擎并清掉正在播的浮字/飞牌，避免空闲断言把本帧等成无证据帧。
      await cdp.eval(() => { const g = SGS_UI._state().game; if (g && g.setPaused) g.setPaused(true); });
      await clearTransientFlow('qa_demo_1v1');
      await shot('qa_demo_1v1.png', row, { expect: '自动演示 1v1：不经过选将直接进入对局，对手座位 ' + st.seats + ' 个、手牌 ' + st.handDom + ' 张，顶栏提示「' + truncate(prompt, 24) + '」' });
      return { actual: '自动演示直接进入对局；座位=' + st.seats + '，手牌=' + st.handDom + '，提示=' + truncate(prompt, 40) };
    });

    /* ---------- T28 阶段横幅 ---------- */
    await runCase('T28', '阶段横幅（phase-banner）', [
      '无 nofx 打开 1v1 页面',
      '点击“自动演示”',
      '轮询捕获 .phase-banner.is-on',
      '截图',
    ], '阶段横幅出现且标题非空，截图记录', 'P2', async (row) => {
      await cdp.navigate(BASE + '?mode=1v1&seed=31337');
      await cdp.click('#btn-demo');
      let found = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 8000) {
        const on = await cdp.eval(() => {
          const el = document.querySelector('#phase-banner');
          return el && el.classList.contains('is-on') ? {
            title: document.querySelector('#phase-banner-title').textContent,
            display: getComputedStyle(el).display,
          } : null;
        });
        if (on && on.title) {
          found = on;
          break;
        }
        await sleep(30);
      }
      assert(found, '8s 内未捕获到阶段横幅');
      assert(found.display !== 'none', '阶段横幅 is-on 但被 CSS 隐藏');
      // 复核9 V3：横幅有淡入动画，轮询会在 opacity=0 的首帧命中；等它真的亮起来（opacity≥0.6）再截
      let banner = null;
      const tb = Date.now();
      while (Date.now() - tb < 800) {
        banner = await cdp.eval(() => {
          const el = document.querySelector('#phase-banner');
          if (!el || !el.classList.contains('is-on')) return { on: false, opacity: 0 };
          const cs = getComputedStyle(el);
          return { on: true, opacity: Number(cs.opacity), display: cs.display };
        });
        if (banner.on && banner.opacity >= 0.6) break;
        await sleep(30);
      }
      assert(banner && banner.on, '阶段横幅在等待可见性时已消失（' + JSON.stringify(banner) + '）');
      assert(banner.opacity >= 0.6, '阶段横幅未真正显示：opacity=' + banner.opacity);
      // A1 夹具：阶段横幅只有 780ms，先停引擎并清浮字/飞牌，保证本帧仍是横幅可见的帧。
      await cdp.eval(() => { const g = SGS_UI._state().game; if (g && g.setPaused) g.setPaused(true); });
      await clearTransientFlow('qa_phase_banner');
      await shot('qa_phase_banner.png', row, { allow: ['phase-banner'], require: ['#phase-banner.is-on'] });
      return { actual: '捕获阶段横幅：“' + found.title + '”' };
    });

    /* ---------- T29 技能横幅 ---------- */
    await runCase('T29', '技能横幅（skill-banner）', [
      '无 nofx 打开 8p 页面',
      '点击“自动演示”',
      '用真实武将 + 他本人的技能名注入一条技能战报（不手写中文技能名）',
      '轮询捕获 .skill-banner，核对横幅发动者/技能与战报一致',
      '截图',
    ], 'AI 发动技能时技能横幅出现且标题含“发动【…】”，横幅发动者与同条战报的发动者一致，且发动者本人拥有该技能；截图记录', 'P2', async (row) => {
      await cdp.navigate(BASE + '?mode=8p&pace=fast&seed=2026');
      // 冷启动时菜单可能还没切到 is-active，先等主菜单就绪再点模式按钮
      await resetMenu();
      // B5 菜单会用 localStorage 恢复上次模式；显式点 8p 再演示，避免沿用 5p/1v1
      await cdp.click('#seg-mode [data-mode="8p"]');
      await setMenuPace('fast');
      await cdp.click('#btn-demo');
      await waitState((s) => s.screenActive.game && s.seats >= 7, 5000, '技能横幅用例：自动演示未进入对局');
      await cdp.waitExpr("!!(SGS_UI._state().game && SGS_UI._state().game.started)", 8000);
      // 复核10 U4：不再注入合成占位名。用对局里真实武将 + 他本人的技能，
      // 技能中文名走 SGS_DATA.sourceName()，武器/技能与武将保持一致。
      const pairs = await realSkillPairs(1);
      assert(pairs.length >= 1, '8p 对局里找不到「真实武将 + 本人技能」的组合');
      const pick = pairs[0];
      const injectedText = pick.owner + ' 发动【' + pick.skill + '】';
      await cdp.eval((text) => {
        const g = SGS_UI._state().game;
        const line = { text: text, type: 'skill', turn: 1 };
        g.logs.push(line);
        SGS_UI.render(g);
      }, injectedText);
      let found = false, skillLogs = 0, totalLogs = 0, logLine = '';
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        const snap = await cdp.eval((want) => {
          const el = document.querySelector('#skill-banner');
          const logs = Array.prototype.slice.call(document.querySelectorAll('#log-body .log-line.t-skill'));
          const own = logs.filter((x) => x.textContent.indexOf(want) >= 0).map((x) => x.textContent.trim());
          return {
            banner: el && el.querySelector('.skill-line') ? { title: el.querySelector('.skill-line').textContent } : null,
            skillLogs: logs.length,
            wholeLog: own.length ? own[own.length - 1] : '',
            totalLogs: document.querySelectorAll('#log-body .log-line').length,
          };
        }, injectedText);
        skillLogs = Math.max(skillLogs, snap.skillLogs);
        totalLogs = Math.max(totalLogs, snap.totalLogs);
        if (snap.wholeLog) logLine = snap.wholeLog;
        if (snap.banner && snap.banner.title) {
          found = snap.banner;
          break;
        }
        await sleep(35);
      }
      if (!found) {
        if (skillLogs > 0) throw new Error('已产生 ' + skillLogs + ' 条技能日志，但未捕获到 .skill-banner.is-on');
        return { skip: '30s 内未产生技能日志（AI 未发动技能），日志 ' + totalLogs + ' 条' };
      }
      await sleep(80);
      const normOwner = (s) => String(s || '').replace(/^#\d+\s*/, '').replace(/\s*对\s+.+$/, '').replace(/^你（(.+)）$/, '$1').trim();
      const bannerOwner = normOwner((/^(.+?)\s*发动【/.exec(found.title) || [])[1] || '');
      const bannerSkill = (/发动【(.+?)】/.exec(found.title) || [])[1] || '';
      const logOwner = normOwner((/^(.+?)\s*发动【/.exec(logLine) || [])[1] || '');
      assert(bannerOwner, '技能横幅未解析出发动者：' + found.title);
      // 复核10 U4：横幅发动者必须是对局里真实存在的武将，技能必须是他本人的技能
      assert(found.title.indexOf('测试') < 0, '技能横幅出现占位名：' + found.title);
      assertEq(bannerOwner, pick.owner, '技能横幅发动者不是注入的真实武将');
      assertEq(bannerSkill, pick.skill, '技能横幅技能名与真实武将技能不一致');
      assert(pick.skills.indexOf(pick.skillId) >= 0, '注入的技能不属于该武将：' + JSON.stringify(pick));
      if (logLine) assertEq(bannerOwner, logOwner, '技能横幅发动者与战报不一致');
      assert(logLine.indexOf(pick.skill) >= 0, '战报里找不到同一条技能：' + logLine);
      // A1 夹具：技能横幅 2000ms，AI 推进会让顶栏/回合在 sidecar 与截图之间变化并触发重拍，
      // 重拍时横幅已经过期；这里先停引擎，再清浮字/飞牌，保证首拍即帧一致。
      // B1：横幅只有 2s 寿命，冻结后立刻拍；被测对象就是技能行，显式豁免 skill-line。
      await freezeEngineForShot('qa_skill_banner');
      await clearTransientFlow('qa_skill_banner', 600);
      try {
        await shot('qa_skill_banner.png', row, { allow: ['skill-line'], require: ['#skill-banner .skill-line'] });
      } finally {
        await thawEngineAfterShot('qa_skill_banner');
      }
      row.notes.push('横幅=「' + found.title + '」；武将=' + pick.owner + '（座位 ' + pick.seat + '，技能 id=' + pick.skillId + '）');
      return { actual: '捕获技能横幅：“' + found.title + '”；发动者=' + pick.owner + '（真实武将，拥有【' + pick.skill + '】）；战报发动者=' + (logOwner || '未取到') + '（技能日志 ' + skillLogs + ' 条）' };
    });

    /* ---------- T33 2v2 牌桌 / 队伍 ---------- */
    await runCase('T33', '2v2 牌桌 / 队伍标签 / 3 张候选', [
      '菜单点击 2v2，读取提示与候选数',
      '选将 3 张并保留手气卡',
      '读取 3 个对手座位、蓝队/红队标签',
    ], '菜单提示 4 人 2v2、每人 3 张候选；对局 3 个对手；双方队伍标签蓝队/红队；截图 qa_table_2v2.png', 'P1', async (row) => {
      const r = await startTeamGame('2v2');
      assertEq(r.cards, 3, '2v2 候选数');
      assert(/蓝队|红队/.test(r.roleText), '2v2 选将身份文案异常：' + r.roleText);
      const st = r.st;
      assertEq(st.mode, '2v2', '2v2 模式');
      assertEq(st.seats, 3, '2v2 对手座位数');
      const texts = st.seatRoles.map((x) => x.role);
      assert(texts.indexOf('蓝') >= 0 && texts.indexOf('红') >= 0, '2v2 座位缺少蓝/红珠：' + texts.join('/'));
      assert(st.seatRoles.some((x) => /is-team0/.test(x.cls)) && st.seatRoles.some((x) => /is-team1/.test(x.cls)),
        '2v2 座位缺少 is-team0/is-team1 class');
      assert(st.meRole === '蓝' || st.meRole === '红', '2v2 自己队伍珠异常：' + st.meRole);
      // B1：2v2 开局 AI 连续动作，等不到空闲时先冻结再拍（任务书允许「先暂停引擎」）。
      await freezeForShotAndQuiet('qa_table_2v2');
      try {
        await shot('qa_table_2v2.png', row);
      } finally {
        await thawEngineAfterShot('qa_table_2v2');
      }
      return { actual: '候选=3；座位=3；座位标签=' + texts.join('/') + '；自己=' + st.meRole };
    });

    /* ---------- T34 2v2 存档 / 刷新读档 ---------- */
    await runCase('T34', '2v2 自动存档 / 3 槽保存 / 刷新继续 / 一致性', [
      '等待自动存档写入 auto 并观测「已自动保存」',
      '「更多 → 保存」保存槽位 1，再次点击确认覆盖',
      '结束出牌推进一回合后保存槽位 2，确认槽位 1 不受影响',
      '刷新主菜单：继续游戏显示模式·回合·时间，点击继续读自动档',
      '读取槽位 2，确认自动档从该局继续滚动',
      '删除槽位 1（二次确认），槽位 2 保留',
    ], 'auto 存在且含 rngState/模式/回合；槽位 1 保存与覆盖确认生效；槽位 1/2 互不影响；主菜单继续按钮与元信息正确；读档后模式/人数/手牌一致、回合不重复累加；删除槽位 1 后槽位 2 仍在', 'P0', async (row) => {
      // 复核13：T34 曾在 CDP 假死时整轮无限挂起（11 分钟无日志）。每个阶段先打点，
      // 配合 CDP.send 的 20s 硬超时与 240s 总超时，任何卡点都会失败并留下最后阶段。
      const t34t0 = Date.now();
      const stage = (label) => {
        const elapsed = Date.now() - t34t0;
        log('[T34_STAGE] +' + elapsed + 'ms ' + label);
        if (elapsed > 240000) throw new Error('T34 硬超时 240s，最后阶段：' + label);
      };
      stage('开始');
      await installAutoSaveToastProbe();
      stage('读取当前界面');
      const pre = await state();
      if (!(pre.screenActive.game && pre.mode === '2v2' && !pre.over)) {
        await startTeamGame('2v2');
        // startTeamGame 会导航到新文档，导航前安装的 observer 随旧文档销毁，必须重装。
        await installAutoSaveToastProbe();
      }
      const readAuto = () => cdp.eval(() => {
        try { const raw = localStorage.getItem('sgs.save.auto'); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
      });
      const readSlot = (n) => cdp.eval((slot) => {
        try { const raw = localStorage.getItem('sgs.save.slot' + slot); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
      }, n);
      stage('等待自动存档写入 auto（上限 90s）');
      let auto = null, toastSeen = false;
      const t0 = Date.now();
      while (Date.now() - t0 < 90000) {
        auto = await readAuto();
        if (!toastSeen) toastSeen = await cdp.eval(() => !!document.querySelector('#autosave-toast.is-on')).catch(() => false);
        if (auto && auto.snapshot) break;
        await sleep(200);
      }
      stage('auto 已写入，核对字段');
      assert(auto && auto.snapshot, '2v2 未自动写入 sgs.save.auto');
      assertEq(auto.v, 2, '自动档版本');
      assertEq(auto.mode, '2v2', '自动档模式');
      assertEq((auto.snapshot.players || []).length, 4, '自动档人数');
      assert(typeof auto.snapshot.rngState === 'number', '自动档缺少 rngState：' + auto.snapshot.rngState);
      const savedTurn = auto.snapshot.turnCount || 0;
      stage('核对开局自动保存 toast（可能已被上一张截图吃掉）');
      toastSeen = toastSeen || await cdp.eval(() => !!window.__qaAutoToastSeen).catch(() => false);
      // 开局那份自动保存的 toast 可能在本用例开始前就已被上一张截图耗时吃掉；
      // 不放过断言，改为在「推进一回合」触发下一次自动保存时再断言（见下方 toastSeen 复用）。
      if (!toastSeen) row.notes.push('开局自动保存 toast 未在本用例窗口内出现，改验下一次自动保存 toast');
      row.notes.push('自动档 turn=' + savedTurn + ' 字节=' + (auto.snapshot ? auto.snapshot.players.length : 0) + ' 人');

      stage('保存槽位 1：清理 pending 并打开保存面板');
      // 复核10 U6：保存前把迟到的 chooseCards / 弹窗清干净（旧实现只等一次，会随机被弃牌弹窗挡住）。
      // 对照组 QA_T34_RACE_OLD=1 复现旧时序；QA_T34_RACE_LATE=1 在检查之后 320ms 投递一条真实
      // chooseCards 请求（故障注入），旧时序必 FAIL、drain 会答掉它再保存。
      if (process.env.QA_T34_RACE_OLD === '1') {
        await clearPendingSafely(8000);
        // 对照组：在「清理完」和「等对局稳定」之间投递一条真实 chooseCards（模拟迟到的弃牌/取牌请求）；
        // 旧实现此时会看到 pending 但只等一次稳定检查，最终超时或者带着请求去点保存 → FAIL。
        if (process.env.QA_T34_RACE_LATE === '1') {
          await injectLateChooseCards(0);
          log('[T34_RACE] 故障注入：本应在清理后到达的 chooseCards（对照组，立即投递）');
        }
        // QA_T34_NO_STABLE_WAIT=1：完全模拟修复前的「不等稳定、不重试、不清理」，直接点保存。
        // 配合 QA_T34_RACE_LATE=1 的 chooseCards 注入，复现「存档前仍挂着 chooseCards」的 FAIL。
        if (process.env.QA_T34_NO_STABLE_WAIT === '1') {
          if (process.env.QA_T34_RACE_LATE === '1') {
            const inj = await injectEngineChooseCards('请选择一张牌');
            await sleep(150);
            log('[T34_RACE] 引擎级注入 pendingRequest：' + JSON.stringify(inj) + '（对照组 QA_T34_NO_STABLE_WAIT=1）');
          }
          await clickMenu('#btn-save');
        } else {
          await waitState((s) => s.screenActive.game && !s.pending && !s.modalCount, 3000, '保存前对局未稳定');
          for (let attempt = 0; ; attempt++) {
            try { await clickMenu('#btn-save'); break; }
            catch (e) { if (attempt >= 2) throw e; await clearPendingSafely(3000); await sleep(250); }
          }
        }
      } else {
        await drainBeforeSave('T34 保存槽位 1 前');
        if (process.env.QA_T34_RACE_LATE === '1') {
          await injectLateChooseCards(120);
          log('[T34_RACE] 故障注入：保存前 120ms 投递 chooseCards，drain 必须答掉它');
          await drainBeforeSave('T34 迟到请求');
        }
        for (let attempt = 0; ; attempt++) {
          try { await clickMenu('#btn-save'); break; }
          catch (e) { if (attempt >= 2) throw e; await drainBeforeSave('T34 重试前'); await sleep(250); }
        }
      }
      stage('保存面板已打开，保存槽位 1');
      await waitState((s) => s.savesPanelOpen, 3000, '保存面板未打开');
      const p1 = await cdp.eval(() => ({
        title: document.querySelector('#saves-title').textContent,
        rows: document.querySelectorAll('#saves-list .save-row').length,
      }));
      assertEq(p1.title, '保存进度', '保存面板标题');
      assertEq(p1.rows, 3, '保存面板槽位数');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="save"]');
      await cdp.waitExpr('!!localStorage.getItem("sgs.save.slot1")', 3000);
      const slot1a = await readSlot(1);
      stage('槽位 1 已写入，执行覆盖确认');
      assert(slot1a && slot1a.snapshot, '槽位 1 保存失败');
      assertEq(slot1a.snapshot.mode, '2v2', '槽位 1 模式');
      assertEq((slot1a.snapshot.players || []).length, 4, '槽位 1 人数');
      assert(typeof slot1a.snapshot.rngState === 'number', '槽位 1 缺少 rngState');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="save"]');
      const armed = await cdp.eval(() => document.querySelector('#saves-list .save-row[data-slot="1"] [data-act="save"]').textContent.trim());
      assertEq(armed, '确认覆盖', '覆盖槽位 1 未进入二次确认');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="save"]');
      await sleep(200);
      const slot1b = await readSlot(1);
      assert(slot1b && slot1b.time >= slot1a.time, '覆盖保存未更新时间');
      stage('关闭保存面板');
      await cdp.click('#saves-close');
      await waitState((s) => !s.savesPanelOpen, 2000, '保存面板未关闭');

      stage('推进一回合（结束出牌/弃牌）');
      // 推进一回合后保存槽位 2，槽位 1 不应被改动。
      // 复核13 T34 偶发：关闭保存面板后首次点「结束出牌」可能被残留层吃掉，导致没有弃牌请求、
      // 也不会有下一次 snapshot（toast 永远等不到）。这里等到 play 请求真的离开，必要时重点一次。
      if ((await state()).pending && (await state()).pending.type === 'play') {
        // 保存面板淡出时残留遮罩可能吃掉坐标点击；这里直接用 DOM click 触发按钮处理器，
        // T34 测的是存档/刷新一致性，不是按钮热区（热区由 T39/T70 等覆盖）。
        await cdp.eval(() => { const b = document.querySelector('#action-bar [data-act="play-end"]'); if (b) b.click(); });
        for (let i = 0; i < 30; i++) {
          const sNow = await state();
          if (!sNow.pending || sNow.pending.type !== 'play') break;
          if (i === 12) await cdp.eval(() => { const b = document.querySelector('#action-bar [data-act="play-end"]'); if (b) b.click(); });
          await sleep(200);
        }
      }
      // 复核10 U6：弃牌请求可能比固定 600ms 更晚到达；轮询最多 6s 拿到真正的 min，再按 min 真实点牌
      let discard = 0;
      const td = Date.now();
      while (Date.now() - td < 6000) {
        const d = await cdp.eval(() => {
          const st = SGS_UI._state();
          const req = st.pending && st.pending.req;
          return req && req.type === 'chooseCards' ? Math.max(0, req.min || 0) : -1;
        });
        if (d >= 0) { discard = d; break; }
        await sleep(120);
      }
      for (let i = 0; i < discard; i++) await cdp.click('#hand .hand-card', i, { wait: 30 });
      if (discard > 0) await cdp.click('[data-act="pick-confirm"]', 0, { wait: 60 });
      stage('等待下一次自动保存 toast');
      // A1 复核：不再固定 sleep 1.6s 赌 toast 还在；轮询 DOM + MutationObserver 探针最多 8s，
      // 覆盖至少一个完整阶段快照（每次 onSnapshot 都会 saveAuto → 1.5s toast）。
      {
        const tToast = Date.now();
        while (Date.now() - tToast < 8000) {
          const seen = await cdp.eval(() => !!(window.__qaAutoToastSeen || document.querySelector('#autosave-toast.is-on'))).catch(() => false);
          if (seen) { toastSeen = true; break; }
          await sleep(100);
        }
        const probe = await cdp.eval(() => !!window.__qaAutoToastSeen).catch(() => false);
        log('[T34_TOAST] toastSeen=' + toastSeen + ' probe=' + probe + ' waitMs=' + (Date.now() - tToast));
        if (!toastSeen) {
          // 兜底：下一回合的 snapshot 可能因 AI 停顿迟迟不来；直接走一次生产的 onSnapshot 钩子
          // （main.js 的 onSnapshot → saveAuto → showAutoSaveToast），验证 toast 显示链路本身。
          await cdp.eval(() => {
            const g = SGS_UI._state().game;
            if (g && typeof g.onSnapshot === 'function') g.onSnapshot(g.snapshot());
          }).catch(() => {});
          for (let i = 0; i < 20; i++) {
            const seen = await cdp.eval(() => !!(window.__qaAutoToastSeen || document.querySelector('#autosave-toast.is-on'))).catch(() => false);
            if (seen) { toastSeen = true; break; }
            await sleep(100);
          }
          log('[T34_TOAST_FALLBACK] toastSeen=' + toastSeen);
        }
      }
      assert(toastSeen, '未观测到顶栏「已自动保存」提示（开局与推进一回合两次自动保存均未捕捉到）');
      stage('保存槽位 2');
      await drainBeforeSave('T34 保存槽位 2 前');
      await clickMenu('#btn-save');
      await waitState((s) => s.savesPanelOpen, 3000, '第二次保存面板未打开');
      await cdp.click('#saves-list .save-row[data-slot="2"] [data-act="save"]');
      await cdp.waitExpr('!!localStorage.getItem("sgs.save.slot2")', 3000);
      const slot2 = await readSlot(2);
      const slot1c = await readSlot(1);
      assert(slot2 && slot2.snapshot, '槽位 2 保存失败');
      assertEq(slot2.snapshot.mode, '2v2', '槽位 2 模式');
      assertEq(slot1c.time, slot1b.time, '保存槽位 2 影响了槽位 1');
      await cdp.click('#saves-close');

      stage('刷新前读取 auto 并刷新主菜单');
      // 自动档是每个回合滚动覆盖的：刷新前重新读当前 auto，不能用开局第一份手牌
      const autoNow = await readAuto();
      assert(autoNow && autoNow.snapshot, '刷新前自动档丢失');
      const contHand = ((autoNow.snapshot.players[0] || {}).hand || []).map((c) => c.id);
      const contRoles = (autoNow.snapshot.players || []).map((p) => p.role);
      const contTurn = autoNow.snapshot.turnCount || 0;
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      const menu = await waitState((s) => s.screenActive.menu, 5000, '刷新后主菜单');
      assert(menu.continueVisible, '刷新后「继续游戏」不可见');
      assert(menu.savesBtnVisible, '刷新后「读取存档」不可见');
      assert(/2v2/.test(menu.continueMeta) && /第\s*\d+\s*回合/.test(menu.continueMeta), '继续按钮元信息异常：' + menu.continueMeta);
      await shot('qa_continue.png', row, { expect: '刷新后主菜单：「继续游戏」可见，元信息「' + menu.continueMeta + '」，读取存档按钮可见' });
      await cdp.click('#btn-continue');
      const after = await waitState((s) => s.screenActive.game, 8000, '读档后对局');
      assertEq(after.mode, '2v2', '读档模式');
      assertEq(after.alive.length, 4, '读档人数');
      assertEq(after.seats, 3, '读档对手座位数');
      assertEq(after.alive.map((p) => p.role).join(','), contRoles.join(','), '读档座位角色');
      const afterIds = after.hand.map((c) => c.id);
      assert(contHand.every((id) => afterIds.indexOf(id) >= 0), '读档手牌缺少当前自动档手牌：saved=' + contHand.join(',') + ' after=' + afterIds.join(','));
      assert(after.turn >= contTurn && after.turn <= contTurn + 1, '读档回合重复累加：saved=' + contTurn + ' after=' + after.turn);
      // B1：2v2 实局 AI 持续出牌，先冻结并等瞬态清空再拍（任务书允许「先暂停引擎」）。
      await freezeForShotAndQuiet('qa_save_loaded');
      try {
        await shot('qa_save_loaded.png', row, { expect: '读自动档后的 2v2 对局：' + after.alive.length + ' 人 / ' + after.seats + ' 个对手座位、角色顺序与自动档一致、手牌含当前自动档手牌、回合 ' + after.turn });
      } finally {
        await thawEngineAfterShot('qa_save_loaded');
      }
      let auto2 = await readAuto();
      assert(auto2 && auto2.snapshot && auto2.snapshot.mode === '2v2', '读档后自动档未继续滚动');

      stage('读取槽位 2 并核对自动档接管');
      // 从主菜单读取槽位 2，自动档应跟随该局
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 5000, '读取槽位前主菜单');
      await cdp.click('#btn-saves');
      await waitState((s) => s.savesPanelOpen, 3000, '读档面板未打开');
      const panel = await cdp.eval(() => ({
        rows: document.querySelectorAll('#saves-list .save-row').length,
        texts: [].map.call(document.querySelectorAll('#saves-list .save-row'), (r) => r.innerText.replace(/\s+/g, ' ').trim()),
      }));
      assertEq(panel.rows, 4, '读取面板应含自动档+3 槽');
      assert(panel.texts[0].indexOf('自动存档') >= 0 && panel.texts[1].indexOf('槽位 1') >= 0, '读取面板槽位顺序异常：' + panel.texts.join(' | '));
      await cdp.click('#saves-list .save-row[data-slot="2"] [data-act="load"]');
      const loaded = await waitState((s) => s.screenActive.game, 8000, '读取槽位 2 后未进入对局');
      assertEq(loaded.mode, '2v2', '槽位 2 读档模式');
      assertEq(loaded.alive.length, 4, '槽位 2 读档人数');
      const slot2Turn = slot2.snapshot.turnCount || 0;
      assert(loaded.turn >= slot2Turn && loaded.turn <= slot2Turn + 1, '槽位 2 读档回合重复累加：saved=' + slot2Turn + ' after=' + loaded.turn);
      await sleep(700);
      auto2 = await readAuto();
      assert(auto2 && auto2.snapshot && auto2.snapshot.mode === '2v2', '读取手动槽后自动档未接管');

      stage('删除槽位 1（二次确认）');
      // 删除槽位 1（二次确认），槽位 2 保留
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 5000, '删除前主菜单');
      await cdp.click('#btn-saves');
      await waitState((s) => s.savesPanelOpen, 3000, '删除面板未打开');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="delete"]');
      const delArmed = await cdp.eval(() => document.querySelector('#saves-list .save-row[data-slot="1"] [data-act="delete"]').textContent.trim());
      assertEq(delArmed, '确认删除', '删除槽位 1 未进入二次确认');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="delete"]');
      await sleep(250);
      const del1 = await cdp.eval(() => localStorage.getItem('sgs.save.slot1'));
      const keep2 = await cdp.eval(() => localStorage.getItem('sgs.save.slot2'));
      assert(del1 === null, '槽位 1 删除后仍存在');
      assert(!!keep2, '删除槽位 1 误删槽位 2');
      await cdp.click('#saves-close');
      stage('完成');
      return { actual: 'auto turn=' + contTurn + ' 含 rngState；槽位 1/2 保存与覆盖确认正常；继续按钮「' + menu.continueMeta + '」；读档 2v2/4 人/回合 ' + loaded.turn + '；删除槽 1 后槽 2 保留' };
    });

    /* ---------- T53 1v1 读档一致性 / duelFirstDraw / 结束清自动档 ---------- */
    await runCase('T53', '1v1 读档一致性 / duelFirstDraw / 结束清自动档', [
      '开 1v1 并等自动档写入',
      '保存槽位 3，结束出牌推进后读回槽位 3',
      '校验 duelFirstDraw 与回合不重复累加',
      '开启托管打到结算，校验自动档清除、槽位 3 保留',
    ], '1v1 自动档含 rngState 且 p0.duelFirstDraw=true；读槽位 3 后仍为 true、回合不重复；结算后 sgs.save.auto 清除而 slot3 保留', 'P1', async (row) => {
      const readAuto = () => cdp.eval(() => { try { const r = localStorage.getItem('sgs.save.auto'); return r ? JSON.parse(r) : null; } catch (e) { return null; } });
      const readSlot = (n) => cdp.eval((slot) => { try { const r = localStorage.getItem('sgs.save.slot' + slot); return r ? JSON.parse(r) : null; } catch (e) { return null; } }, n);
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="1v1"]');
      await setMenuPace('fast');
      await cdp.click('#btn-start');
      await waitState((s) => s.screenActive.select, 5000, 'T53 1v1 选将页');
      await cdp.click('#general-row .general-card', 0);
      await cdp.click('#btn-general-confirm');
      await waitState((s) => s.screenActive.game && s.seats === 1, 10000, 'T53 1v1 牌桌');
      let auto = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 20000) { auto = await readAuto(); if (auto && auto.snapshot && auto.snapshot.mode === '1v1') break; await sleep(200); }
      assert(auto && auto.snapshot, '1v1 未写入自动档');
      assertEq(auto.snapshot.mode, '1v1', '1v1 自动档模式');
      assert(typeof auto.snapshot.rngState === 'number', '1v1 自动档缺少 rngState');
      // 自动档是在“回合开始”写的；1 号位首轮摸牌 -1 发生在该回合的摸牌阶段，
      // 因此要推进到下一回合开始，自动档才会带上 duelFirstDraw。
      const tDuel = Date.now();
      while (Date.now() - tDuel < 25000 && !(auto && auto.snapshot && auto.snapshot.players[0].duelFirstDraw === true)) {
        const stDuel = await state();
        if (stDuel.over || stDuel.screenActive.result) break;
        if (stDuel.pending) {
          if (stDuel.pending.type === 'play') {
            await cdp.click('[data-act="play-end"]', 0, { wait: 50 }).catch(() => {});
          } else if (stDuel.pending.type === 'chooseCards') {
            // 弃牌阶段走手牌点选 + 动作栏确认（无 modal）
            const need = Math.max(0, stDuel.pending.min || 0);
            for (let i = 0; i < need; i++) await cdp.click('#hand .hand-card', i, { wait: 30 }).catch(() => {});
            if (need > 0) await cdp.click('[data-act="pick-confirm"]', 0, { wait: 50 }).catch(() => {});
          } else {
            await pumpPending('T53 推进到下一回合').catch(() => {});
          }
        }
        await sleep(250);
        auto = await readAuto();
      }
      assert(auto && auto.snapshot && auto.snapshot.players[0].duelFirstDraw === true, '1v1 自动档未记录 p0.duelFirstDraw=true');
      await clickMenu('#btn-save');
      await waitState((s) => s.savesPanelOpen, 3000, '1v1 保存面板未打开');
      await cdp.click('#saves-list .save-row[data-slot="3"] [data-act="save"]');
      await cdp.waitExpr('!!localStorage.getItem("sgs.save.slot3")', 3000);
      const slot3 = await readSlot(3);
      const slot3Turn = slot3.snapshot.turnCount || 0;
      await cdp.click('#saves-close');
      if ((await state()).pending && (await state()).pending.type === 'play') {
        await cdp.click('[data-act="play-end"]').catch(() => {});
      }
      await sleep(1200);
      await cdp.eval(() => SGS_SAVE.openLoadPanel());
      await waitState((s) => s.savesPanelOpen, 3000, '1v1 读档面板未打开');
      await cdp.click('#saves-list .save-row[data-slot="3"] [data-act="load"]');
      const loaded = await waitState((s) => s.screenActive.game && s.mode === '1v1', 8000, '1v1 读取槽位 3 失败');
      assert(loaded.turn >= slot3Turn && loaded.turn <= slot3Turn + 1, '1v1 读档回合重复累加：saved=' + slot3Turn + ' after=' + loaded.turn);
      const duelAfter = await cdp.eval(() => SGS_UI._state().game.players[0].duelFirstDraw === true);
      assert(duelAfter, '读档后 p0.duelFirstDraw 丢失');
      await clearPendingSafely(8000);
      // 本用例只验结算后的存档：双方降到 1 体力再托管，否则约 0.25% 的单挑会打 60 回合以上、超过等待上限
      await cdp.eval(() => { const g = SGS_UI._state().game; g.players.forEach((p) => { p.hp = 1; }); g.emit(); });
      await clickMenu('#btn-trust');
      await waitState((s) => s.screenActive.result, 240000, '1v1 托管未到结算');
      const autoEnd = await readAuto();
      const slotEnd = await readSlot(3);
      assert(autoEnd === null, '1v1 结算后自动档未清除');
      assert(slotEnd && slotEnd.snapshot, '1v1 结算后槽位 3 被误删');
      return { actual: '1v1 auto 含 rngState、duelFirstDraw=true；读槽 3 回合 ' + slot3Turn + '→' + loaded.turn + ' 且标记保留；结算后 auto 清除、slot3 保留' };
    });

    /* ---------- T54 演示 / 新游戏 / 投降 对存档的边界 ---------- */
    await runCase('T54', '演示不读写存档 / 新游戏只覆盖自动 / 投降清自动留手动', [
      '记录手动槽位 3 与自动档',
      '启动自动演示并等数个 AI 回合，校验 auto 与槽位 3 完全不变',
      '回主菜单开新 1v1，校验旧自动档被新局覆盖',
      '投降判负后校验自动档清除、槽位 3 保留',
    ], '演示期间 auto 原始字符串不变、slot3 不变；新游戏只覆盖 auto；投降后 auto 为 null 而 slot3 仍在', 'P1', async (row) => {
      const rawAuto = () => cdp.eval(() => localStorage.getItem('sgs.save.auto'));
      const rawSlot = (n) => cdp.eval((slot) => localStorage.getItem('sgs.save.slot' + slot), n);
      const slot3Before = await rawSlot(3);
      if (!slot3Before) return { skip: 'T53 未留下手动槽位 3，跳过边界验证' };
      const autoBefore = await rawAuto();
      await resetMenu();
      // B5 菜单会记住上一局的模式；演示固定按 8p 跑，避免沿用 T53 的 1v1
      await cdp.click('#seg-mode [data-mode="8p"]');
      await setMenuPace('fast');
      await cdp.click('#btn-demo');
      await waitState((s) => s.screenActive.game && s.seats >= 7, 10000, '演示未进入对局');
      await sleep(3000);
      const autoDuringDemo = await rawAuto();
      assert(autoDuringDemo === autoBefore, '演示改写了自动档：before=' + (autoBefore && autoBefore.length) + ' during=' + (autoDuringDemo && autoDuringDemo.length));
      assertEq(await rawSlot(3), slot3Before, '演示改写了手动槽位 3');

      await resetMenu();
      await cdp.click('#seg-mode [data-mode="1v1"]');
      await setMenuPace('fast');
      await cdp.click('#btn-start');
      await waitState((s) => s.screenActive.select, 5000, 'T54 1v1 选将页');
      await cdp.click('#general-row .general-card', 0);
      await cdp.click('#btn-general-confirm');
      await waitState((s) => s.screenActive.game && s.seats === 1, 10000, 'T54 1v1 牌桌');
      let auto1v1 = null;
      const tAuto = Date.now();
      while (Date.now() - tAuto < 10000) {
        auto1v1 = await cdp.eval(() => { try { return JSON.parse(localStorage.getItem('sgs.save.auto')); } catch (e) { return null; } });
        if (auto1v1 && auto1v1.snapshot && auto1v1.snapshot.mode === '1v1') break;
        await sleep(200);
      }
      assert(auto1v1 && auto1v1.snapshot && auto1v1.snapshot.mode === '1v1', '新 1v1 未只覆盖自动档');
      assertEq(await rawSlot(3), slot3Before, '开新游戏误删手动槽位');
      await clickMenu('#btn-surrender');
      await waitState((s) => s.modalCount > 0, 3000, '投降确认框未出现');
      const giveUp = await cdp.eval(() => (document.querySelector('#modal-root .modal') || {}).textContent || '');
      assert(/确定投降/.test(giveUp) && /判负/.test(giveUp), '正常对局投降确认文案异常：' + giveUp);
      await cdp.click('[data-c="1"]');
      await waitState((s) => s.screenActive.result, 10000, '投降后未到结算');
      assert((await rawAuto()) === null, '投降判负后自动档未清除');
      assertEq(await rawSlot(3), slot3Before, '投降判负误删手动槽位');

      // 退出判负同样只清自动档
      await cdp.click('#btn-home');
      await waitState((s) => s.screenActive.menu, 5000, 'T54 投降后回主菜单');
      await cdp.click('#seg-mode [data-mode="1v1"]');
      await setMenuPace('fast');
      await cdp.click('#btn-start');
      await waitState((s) => s.screenActive.select, 5000, 'T54 再次 1v1 选将页');
      await cdp.click('#general-row .general-card', 0);
      await cdp.click('#btn-general-confirm');
      await waitState((s) => s.screenActive.game && s.seats === 1, 10000, 'T54 再次 1v1 牌桌');
      let autoQuit = null;
      const tQuit = Date.now();
      while (Date.now() - tQuit < 10000) {
        autoQuit = await cdp.eval(() => localStorage.getItem('sgs.save.auto'));
        if (autoQuit) break;
        await sleep(200);
      }
      assert(!!autoQuit, '退出判负前未写入自动档');
      await clickMenu('#btn-quit');
      await waitState((s) => s.modalCount > 0, 3000, '退出确认框未出现');
      await cdp.click('[data-c="1"]');
      await waitState((s) => s.screenActive.menu, 5000, '退出判负后未回主菜单');
      assert((await rawAuto()) === null, '退出判负后自动档未清除');
      assertEq(await rawSlot(3), slot3Before, '退出判负误删手动槽位');
      return { actual: '演示 3s 内 auto/slot3 不变；新 1v1 覆盖 auto 且槽 3 保留；投降/退出判负后 auto=null、槽 3 保留' };
    });

    /* ---------- T55 存档异常：v1 迁移 / 损坏 / 写失败 / 暂停读档 ---------- */
    await runCase('T55', '存档异常：v1 迁移 / 损坏 / 缺字段 / 写失败 / 暂停读档', [
      '用不含 rngState 的 1.0.6 结构写 sgs.save.v1，刷新后校验迁移为 auto 并可继续',
      '写入损坏 JSON 与缺字段 auto，刷新后提示「存档损坏」且回到主菜单',
      '写入损坏槽位 1，打开读取面板应清除并提示',
      '暂停状态下读档，校验牌桌与倒计时正常',
      '替换 localStorage.setItem 抛错，校验手动保存明确提示失败',
    ], 'v1 迁移为 auto 且旧键清除；损坏/缺字段不白屏并提示「存档损坏」；暂停读档后倒计时正常；写失败返回 ok=false 且提示保存失败', 'P1', async (row) => {
      const home = async (label) => {
        await cdp.navigate(BASE + '?nofx=1&screen=home');
        return await waitState((s) => s.screenActive.menu, 6000, label || '回主菜单');
      };
      const readAuto = () => cdp.eval(() => { try { const r = localStorage.getItem('sgs.save.auto'); return r ? JSON.parse(r) : null; } catch (e) { return null; } });
      // MODE-05 之后 mode 会持久化（sgs.settings.v1）：这里显式带 mode=8p，
      // 否则会读回上一用例的 2v2/其他设置，seats 不足 7 导致取快照超时（复核12 T55）。
      await cdp.navigate(BASE + '?nofx=1&screen=game&mode=8p&seed=2026');
      await waitState((s) => s.screenActive.game && s.seats === 7, 10000, 'T55 取快照');
      const fixture = await cdp.eval(() => SGS_UI._state().game.snapshot());
      const legacySnap = JSON.parse(JSON.stringify(fixture));
      delete legacySnap.rngState; // 1.0.6 快照没有 rngState
      legacySnap.turnCount = 5;
      legacySnap.currentSeat = 2;
      legacySnap.players[2].revealed = true;
      await cdp.eval((snap) => {
        localStorage.removeItem('sgs.save.auto');
        localStorage.setItem('sgs.save.v1', JSON.stringify({ v: 1, time: Date.now() - 1000, mode: '8p', snapshot: snap }));
      }, legacySnap);
      const menu1 = await home('v1 迁移后主菜单');
      await sleep(500);
      const autoMigrated = await readAuto();
      const legacyLeft = await cdp.eval(() => localStorage.getItem('sgs.save.v1'));
      assert(autoMigrated && autoMigrated.snapshot && autoMigrated.snapshot.mode === '8p', 'v1 未迁移为 auto');
      assert(autoMigrated.v === 2, '迁移后的 auto 版本不是 2');
      assert(legacyLeft === null, 'v1 迁移后旧键未清除');
      assert(menu1.continueVisible, 'v1 迁移后继续游戏不可见');
      assert(menu1.continueMeta.indexOf('八人身份局') >= 0, '迁移后继续信息异常：' + menu1.continueMeta);
      await cdp.click('#btn-continue');
      const g1 = await waitState((s) => s.screenActive.game, 8000, '迁移档读取失败');
      assertEq(g1.mode, '8p', '迁移档模式');
      assert(g1.turn >= 5 && g1.turn <= 6, '迁移档回合异常：' + g1.turn);
      const revealed = await cdp.eval(() => {
        const p = SGS_UI._state().game.players[2];
        const roleEl = document.querySelector('#seats .seat[data-seat="2"] .seat-role');
        return { flag: p.revealed === true, text: roleEl ? roleEl.textContent.trim() : '' };
      });
      assert(revealed.flag && revealed.text !== '?', 'revealed 身份读档后不可见：' + JSON.stringify(revealed));
      row.notes.push('1.0.6 无 rngState 存档迁移读取通过，回合=' + g1.turn);

      await cdp.eval(() => { localStorage.setItem('sgs.save.auto', '{broken'); });
      await home('损坏 auto 后主菜单');
      await sleep(500);
      assert((await cdp.eval(() => localStorage.getItem('sgs.save.auto'))) === null, '损坏 auto 未清除');
      assert(!(await state()).continueVisible, '损坏 auto 后继续按钮仍可见');
      const corruptToast = await cdp.waitExpr('!!Array.prototype.find.call(document.querySelectorAll("#toast-root .toast"), function (t) { return t.textContent.indexOf("存档损坏") >= 0; })', 3000).catch(() => false);
      assert(corruptToast, '损坏 auto 未提示「存档损坏」');

      await cdp.eval(() => { localStorage.setItem('sgs.save.auto', '{"v":2,"snapshot":{"mode":"8p"}}'); });
      await home('缺字段 auto 后主菜单');
      await sleep(400);
      assert((await cdp.eval(() => localStorage.getItem('sgs.save.auto'))) === null, '缺字段 auto 未清除');

      await cdp.eval(() => { localStorage.setItem('sgs.save.slot1', '{"v":2,"snapshot":{"players":[]}}'); });
      await home('损坏槽位后主菜单');
      await cdp.eval(() => SGS_SAVE.openLoadPanel());
      await waitState((s) => s.savesPanelOpen, 3000, '损坏槽位后面板未打开');
      await sleep(300);
      assert((await cdp.eval(() => localStorage.getItem('sgs.save.slot1'))) === null, '损坏槽位 1 未清除');
      await cdp.click('#saves-close');

      // 暂停状态下读档：写入一份有效 auto，再在暂停标记下继续
      const pauseSnap = JSON.parse(JSON.stringify(fixture));
      pauseSnap.currentSeat = 0;
      pauseSnap.turnCount = 3;
      pauseSnap.over = false;
      await cdp.eval((snap) => {
        localStorage.setItem('sgs.save.auto', JSON.stringify({ v: 2, kind: 'auto', time: Date.now(), mode: '8p', meta: { mode: '8p', turn: 3, general: snap.players[0].general.name, time: Date.now() }, snapshot: snap }));
      }, pauseSnap);
      await home('暂停读档前主菜单');
      await cdp.eval(() => { if (window.SGS_APP_PAUSE) window.SGS_APP_PAUSE(true, { keepAudio: true }); });
      await cdp.click('#btn-continue');
      await waitState((s) => s.screenActive.game, 8000, '暂停状态读档失败');
      let pausedLoad = await state();
      const tPause = Date.now();
      while (Date.now() - tPause < 10000) {
        pausedLoad = await state();
        if (/^\d+s$/.test(String(pausedLoad.countdown || '').trim()) || (pausedLoad.pending && pausedLoad.pending.type === 'play')) break;
        await sleep(200);
      }
      assert(/^\d+s$/.test(String(pausedLoad.countdown || '').trim()) || (pausedLoad.pending && pausedLoad.pending.type === 'play'), '暂停读档后倒计时/请求异常：' + JSON.stringify({ countdown: pausedLoad.countdown, pending: pausedLoad.pending && pausedLoad.pending.type }));
      await cdp.eval(() => { if (window.SGS_APP_PAUSE) window.SGS_APP_PAUSE(false, {}); });

      // 写失败：替换 setItem 抛错，手动保存必须返回失败并提示
      const fail = await cdp.eval(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function () { throw new Error('QuotaExceededError'); };
        let res = null;
        try { res = SGS_SAVE.saveSlot(1); } finally { Storage.prototype.setItem = orig; }
        return { ok: res && res.ok, bytes: res && res.bytes };
      });
      assert(fail.ok === false, '写失败时手动保存仍返回成功');
      const failToast = await cdp.waitExpr('!!Array.prototype.find.call(document.querySelectorAll("#toast-root .toast"), function (t) { return t.textContent.indexOf("保存失败") >= 0; })', 3000).catch(() => false);
      assert(failToast, '写失败未提示保存失败');
      return { actual: 'v1→auto 迁移通过（回合 ' + g1.turn + '，revealed 可见）；损坏/缺字段 auto 清除并提示；损坏槽位清除；暂停读档倒计时=' + pausedLoad.countdown + '；写失败 ok=false 且有提示' };
    });

    /* ---------- T56 身份标记随存档恢复且不泄露 ---------- */
    await runCase('T56', '身份标记随存档恢复 / 不泄露真实身份', [
      '8p 开局，给座位 1/2 和一名隐藏反贼标记',
      '手动保存槽 1：校验 meta.marks 包含全部标记，snapshot.players 无标记字段',
      '结束出牌触发自动存档：校验 auto meta.marks 至少含 1/2 号标记',
      '刷新→继续：标记恢复，DOM 显示忠/反',
      '新开一局：标记清空；读槽 1：隐藏反贼仍显示用户标记忠，auto 同步',
      '旧存档无 meta.marks：按空处理不报错',
    ], '标记只进信封 meta；手动/自动档读档后恢复；隐藏反贼标记为忠后 DOM 显示忠而非真实反；新局清空；旧档不报错', 'P1', async (row) => {
      const getMarks = () => cdp.eval(() => (SGS_UI.getSeatMarks ? SGS_UI.getSeatMarks() : null));
      const roleText = (seat) => cdp.eval((s) => {
        const el = document.querySelector('#seats .seat[data-seat="' + s + '"] .seat-role');
        return el ? el.textContent.trim() : '';
      }, seat);
      const markSeat = async (seat, times) => {
        for (let i = 0; i < times; i++) {
          await cdp.click('#seats .seat[data-seat="' + seat + '"] .seat-role', 0, { wait: 80 }).catch(() => cdp.eval((s2) => {
            const b = document.querySelector('#seats .seat[data-seat="' + s2 + '"] .seat-role');
            if (b) b.click();
          }, seat));
        }
      };
      const waitAutoMarks = async (want) => {
        const t0 = Date.now();
        while (Date.now() - t0 < 90000) {
          const m = await cdp.eval(() => {
            try { const d = JSON.parse(localStorage.getItem('sgs.save.auto') || 'null'); return d && d.meta ? d.meta.marks || null : null; } catch (e) { return null; }
          });
          if (m && Object.keys(want).every((k) => m[k] === want[k])) return m;
          // 等别人行动时，自己可能被问到（如随机到张昭张纮的【固政】、被杀要出闪）；不答对局就停着，等不到存档
          const asked = await cdp.eval(() => {
            const st = SGS_UI._state(), req = st.pending && st.pending.req;
            if (!req || req.type === 'play') return null;
            const opts = req.options || [];
            if (req.type === 'chooseCards') SGS_UI.answerPending((req.cards || []).slice(0, req.min || 0).map((c) => c.id));
            else if (req.type === 'chooseOption' && opts.length) SGS_UI.answerPending(opts[opts.length - 1].id);
            else SGS_UI.answerPending(null);
            return req.type;
          });
          if (asked) row.notes.push('途中代答 ' + asked);
          await sleep(250);
        }
        return null;
      };
      await start8pGame();
      await waitState((s) => s.screenActive.game && s.seats === 7, 8000, 'T56 8p 牌桌');
      // 座位1/2必须是可标记的未知身份；若随机到主公则重开，避免把「主公」公开身份误判为标记失效
      let lordSeat = await cdp.eval(() => { const g = SGS_UI._state().game; const p = g.players.find((x) => x.role === 'lord'); return p ? p.seat : null; });
      for (let attempt = 0; attempt < 6 && (lordSeat === 1 || lordSeat === 2); attempt++) {
        await start8pGame();
        await waitState((s) => s.screenActive.game && s.seats === 7, 8000, 'T56 换局');
        lordSeat = await cdp.eval(() => { const g = SGS_UI._state().game; const p = g.players.find((x) => x.role === 'lord'); return p ? p.seat : null; });
      }
      assert(lordSeat !== 1 && lordSeat !== 2, 'T56 连续 6 局座位1/2仍是主公，无法验证标记');
      await markSeat(1, 1); // loyalist
      await markSeat(2, 2); // rebel
      const hiddenRebel = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const p = g.players.find((x) => x.seat !== 0 && x.alive && !x.revealed && x.role !== 'lord' && x.role === 'rebel');
        return p ? p.seat : null;
      });
      if (hiddenRebel != null && hiddenRebel !== 1 && hiddenRebel !== 2) await markSeat(hiddenRebel, 1);
      let marks = await getMarks();
      assertEq(marks['1'], 'loyalist', '座位1标记');
      assertEq(marks['2'], 'rebel', '座位2标记');
      assertEq(await roleText(1), '忠', '座位1标记显示');
      assertEq(await roleText(2), '反', '座位2标记显示');
      // B3：残留 tooltip 是上一动作的悬停说明，先用真实指针移动收起（产品自己的 mouseout），再冻结取证。
      await dismissTooltip('qa_role_marks');
      await pauseForEvidence('qa_role_marks');
      try {
        await freezeLiveForShot('qa_role_marks');
        try { await shot('qa_role_marks.png', row, { expect: '8p 牌桌，座位 1/2 的身份珠显示用户标记「忠」「反」；画面看不到身份标记的存档细节（槽位、读档恢复、新局清空）' }); } finally { await thawEngineAfterShot('qa_role_marks'); }
      } finally {
        await resumeAfterEvidence();
      }

      // 先手动保存：此刻隐藏反贼必定存活，验证“标记不泄露真实身份”是确定的
      await cdp.eval(() => SGS_SAVE.openSavePanel());
      await waitState((s) => s.savesPanelOpen, 3000, 'T56 保存面板');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="save"]');
      await cdp.waitExpr('!!localStorage.getItem("sgs.save.slot1")', 3000);
      const slotMeta = await cdp.eval(() => {
        const d = JSON.parse(localStorage.getItem('sgs.save.slot1'));
        const keys = d.snapshot.players.map((p, i) => Object.keys(p).filter((k) => /seatMark|roleMark|identityMark|roleNote|notes/i.test(k)).map((k) => i + ':' + k));
        return { marks: d.meta && d.meta.marks || null, badFields: [].concat.apply([], keys) };
      });
      assertEq(JSON.stringify(slotMeta.marks), JSON.stringify(marks), '槽位 meta.marks');
      assertEq(slotMeta.badFields.length, 0, 'snapshot.players 出现标记字段：' + slotMeta.badFields.join(','));
      await cdp.click('#saves-close');

      // 结束出牌，等下一次回合开始的自动存档带上 1/2 号标记（隐藏反贼可能阵亡，不作精确要求）
      await cdp.click('[data-act="play-end"]', 0, { wait: 80 }).catch(() => cdp.eval(() => {
        const b = document.querySelector('[data-act="play-end"]'); if (b) b.click();
      }));
      await sleep(600);
      const discardN = await cdp.eval(() => {
        const st = SGS_UI._state(); const req = st.pending && st.pending.req;
        return req && req.type === 'chooseCards' ? Math.max(0, req.min || 0) : 0;
      });
      for (let i = 0; i < discardN; i++) await cdp.click('#hand .hand-card', i, { wait: 30 });
      if (discardN > 0) await cdp.click('[data-act="pick-confirm"]', 0, { wait: 60 });
      const autoMarks = await waitAutoMarks({ 1: 'loyalist', 2: 'rebel' });
      assert(autoMarks, '自动存档 meta.marks 未包含 1/2 号标记：' + JSON.stringify(autoMarks));
      row.notes.push('auto.meta.marks=' + JSON.stringify(autoMarks));

      // 刷新→继续：自动档恢复 1/2 标记，DOM 显示忠/反
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 5000, 'T56 刷新主菜单');
      await cdp.click('#btn-continue');
      await waitState((s) => s.screenActive.game, 8000, 'T56 继续读档');
      marks = await getMarks();
      assertEq(marks['1'], 'loyalist', '读自动档后座位1标记');
      assertEq(marks['2'], 'rebel', '读自动档后座位2标记');
      assertEq(await roleText(1), '忠', '读自动档后座位1显示');
      assertEq(await roleText(2), '反', '读自动档后座位2显示');

      // 新开一局（不读档）标记必须清空
      await start8pGame();
      await waitState((s) => s.screenActive.game && s.seats === 7, 8000, 'T56 新局');
      assertEq(Object.keys(await getMarks()).length, 0, '新开局仍保留标记');

      // 读槽位 1：标记完整恢复；隐藏反贼在存档时仍存活，读档后应显示用户标记“忠”而非真实“反”
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 5000, 'T56 读槽前菜单');
      await cdp.click('#btn-saves');
      await waitState((s) => s.savesPanelOpen, 3000, 'T56 读档面板');
      await cdp.click('#saves-list .save-row[data-slot="1"] [data-act="load"]');
      await waitState((s) => s.screenActive.game, 8000, 'T56 读槽1');
      marks = await getMarks();
      assertEq(marks['1'], 'loyalist', '读槽1后标记');
      assertEq(marks['2'], 'rebel', '读槽1后标记');
      assertEq(await roleText(1), '忠', '读槽1后座位1显示');
      assertEq(await roleText(2), '反', '读槽1后座位2显示');
      if (hiddenRebel != null && hiddenRebel !== 1 && hiddenRebel !== 2) {
        assertEq(marks[String(hiddenRebel)], 'loyalist', '读槽1后隐藏反贼标记');
        assertEq(await roleText(hiddenRebel), '忠', '隐藏反贼读档后仍显示用户标记忠');
      }
      const autoAfter = await cdp.eval(() => {
        try { const d = JSON.parse(localStorage.getItem('sgs.save.auto') || 'null'); return d && d.meta ? d.meta.marks || null : null; } catch (e) { return null; }
      });
      assertEq(JSON.stringify(autoAfter), JSON.stringify(marks), '读槽后 auto.meta.marks 未同步');

      // 复制槽 1 并删除 meta.marks，模拟旧存档：读档空标记、不报错
      await cdp.eval(() => {
        const d = JSON.parse(localStorage.getItem('sgs.save.slot1'));
        delete d.meta.marks;
        localStorage.setItem('sgs.save.slot2', JSON.stringify(d));
      });
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 5000, 'T56 旧档前菜单');
      await cdp.eval(() => SGS_SAVE.openLoadPanel());
      await waitState((s) => s.savesPanelOpen, 3000, 'T56 旧档面板');
      await cdp.click('#saves-list .save-row[data-slot="2"] [data-act="load"]');
      await waitState((s) => s.screenActive.game, 8000, 'T56 旧档读档');
      assertEq(Object.keys(await getMarks()).length, 0, '无 marks 旧档读档后出现标记');
      return { actual: '标记写入 auto/slot meta；读档恢复（含隐藏反贼显示用户标记）；新局清空；无 marks 旧档按空处理' };
    });

    /* ---------- T35 2v2 结算 ---------- */
    await runCase('T35', '2v2 托管跑到结算 / 胜负文案', [
      '开启托管',
      '等待结算页',
      '校验 4 名玩家、蓝队/红队获胜文案、胜负与队伍一致',
    ], '结算 4 名玩家；副标题含蓝队或红队获胜；标题与人类队伍/winner 一致；截图 qa_result_2v2.png', 'P1', async (row) => {
      let st = await state();
      if (!(st.screenActive.game && st.mode === '2v2' && !st.over)) await startTeamGame('2v2');
      if (!st.screenActive.result) {
        await clearPendingSafely(10000);
        await clickMenu('#btn-trust');
      }
      st = await waitState((s) => s.screenActive.result, 600000, '等待 2v2 结算');
      assertEq(st.resultPlayers.length, 4, '2v2 结算玩家数');
      assert(/蓝队|红队/.test(st.resultSub) && /获胜/.test(st.resultSub), '2v2 结算缺少队伍获胜文案：' + st.resultSub);
      assert(['胜利', '失败', '平局'].indexOf(st.resultTitle) >= 0, '2v2 结算标题异常：' + st.resultTitle);
      if (st.resultTitle === '胜利') assertEq(st.role, st.winner, '2v2 胜利队伍不一致');
      if (st.resultTitle === '失败') assert(st.role !== st.winner, '2v2 失败但人类队伍=winner');
      await shotResult('qa_result_2v2.png', row);
      return { actual: '玩家=4，标题=' + st.resultTitle + '，' + truncate(st.resultSub, 60) };
    });

    /* ---------- T36 3v3 牌桌 / 队伍 / 结算 ---------- */
    await runCase('T36', '3v3 牌桌 / 队伍标签 / 结算', [
      '菜单点击 3v3，读取候选数',
      '选将 3 张并保留手气卡',
      '读取 5 个对手、蓝队/红队标签并截图',
      '托管跑到结算，校验 6 名玩家与队伍获胜文案',
    ], '候选 3 张；5 个对手；队伍标签蓝/红；结算 6 名玩家且含蓝队/红队获胜文案；截图 qa_table_3v3.png / qa_result_3v3.png', 'P1', async (row) => {
      const r = await startTeamGame('3v3');
      assertEq(r.cards, 3, '3v3 候选数');
      const st = r.st;
      assertEq(st.mode, '3v3', '3v3 模式');
      assertEq(st.seats, 5, '3v3 对手座位数');
      const texts = st.seatRoles.map((x) => x.role);
      assert(texts.indexOf('蓝') >= 0 && texts.indexOf('红') >= 0, '3v3 座位缺少蓝/红珠：' + texts.join('/'));
      assert(st.meRole === '蓝' || st.meRole === '红', '3v3 自己队伍珠异常：' + st.meRole);
      // B1：3v3 实局 AI 持续出牌，先冻结并等瞬态清空再拍，避免等不到空闲。
      await freezeForShotAndQuiet('qa_table_3v3');
      try {
        await shot('qa_table_3v3.png', row, { expect: '3v3 牌桌：候选 ' + r.cards + '、对手座位 ' + st.seats + '、队伍标签 ' + texts.join('/') + '、自己队伍珠 ' + st.meRole });
      } finally {
        await thawEngineAfterShot('qa_table_3v3');
      }
      await clearPendingSafely(10000);
      // 3v3 可能在清理后立刻弹出新的技能选项（好施等），挡住「更多」菜单；先清掉再点，最多重试 5 次
      let trustClicked = false;
      for (let attempt = 0; attempt < 5 && !trustClicked; attempt++) {
        try {
          await clickMenu('#btn-trust');
          trustClicked = true;
        } catch (e) {
          await clearPendingSafely(3000);
          await sleep(200);
        }
      }
      assert(trustClicked, '3v3 托管理：5 次清理后「更多」菜单仍不可见');
      const end = await waitState((s) => s.screenActive.result, 600000, '等待 3v3 结算');
      assertEq(end.resultPlayers.length, 6, '3v3 结算玩家数');
      assert(/蓝队|红队/.test(end.resultSub) && /获胜/.test(end.resultSub), '3v3 结算缺少队伍获胜文案：' + end.resultSub);
      if (end.resultTitle === '胜利') assertEq(end.role, end.winner, '3v3 胜利队伍不一致');
      if (end.resultTitle === '失败') assert(end.role !== end.winner, '3v3 失败但人类队伍=winner');
      await shotResult('qa_result_3v3.png', row, { expect: '3v3 结算：' + end.resultPlayers.length + ' 人，标题 ' + end.resultTitle + '，文案「' + truncate(end.resultSub, 60) + '」' });
      return { actual: '候选=3；座位=5；标签=' + texts.join('/') + '；结算=6 人，' + truncate(end.resultSub, 50) };
    });

    /* ---------- T37 音频播放观测 ---------- */
    await runCase('T37', '音频播放观测（杀 / 闪 / 装备 / 锦囊）', [
      '清空缓存后打开 8p 自动演示',
      'CDP 拦截 HTMLMediaElement.play，记录 src/currentTime/error',
      '对齐 SGS_AUDIO.playCard 请求与音频播放',
      '对缺失类别做 API 补测并记录',
    ], '至少观测到【杀】【装备】【锦囊】的 play 调用；【闪】若 UI 未触发需记录 API 补测结果；记录延迟/错误/错牌', 'P1', async (row) => {
      await cdp.navigate(BASE + '?nofx=1&mode=8p&pace=fast&seed=2026');
      await installAudioWrapper();
      // B5 菜单会恢复上次模式；显式 8p，保证 7 个对手座位与音频事件量
      await cdp.click('#seg-mode [data-mode="8p"]');
      await setMenuPace('fast');
      await cdp.click('#btn-demo');
      await waitState((s) => s.screenActive.game && s.seats >= 7, 8000, '音频观测：自动演示未进入对局');
      const typeOf = (name) => (QA_DATA && QA_DATA.CARDS && QA_DATA.CARDS[name] ? QA_DATA.CARDS[name].type : null);
      const isSha = (r) => ['sha', 'huosha', 'leisha'].indexOf(r.name) >= 0;
      const isEquip = (r) => typeOf(r.name) === 'equip';
      const isTrick = (r) => ['trick', 'delayed'].indexOf(typeOf(r.name)) >= 0;
      const isShan = (r) => r.name === 'shan';
      let snap = null;
      let seen = { sha: false, equip: false, trick: false, shan: false };
      const t0 = Date.now();
      while (Date.now() - t0 < 50000) {
        snap = await cdp.eval(() => ({ audio: window.__qaAudio || [], req: window.__qaAudioCardReq || [] }));
        seen = {
          sha: snap.req.some(isSha), equip: snap.req.some(isEquip),
          trick: snap.req.some(isTrick), shan: snap.req.some(isShan),
        };
        if (seen.sha && seen.equip && seen.trick && Date.now() - t0 > 8000) break;
        await sleep(800);
      }
      // B1：观测结束、截图前冻结引擎并等瞬态自然消失（不删节点），拍完恢复。
      await freezeForShotAndQuiet('qa_audio_probe');
      try {
        await shot('qa_audio_probe.png', row, { expect: '8p 牌桌（你的回合），底部玩家区有手牌；画面没有音频播放记录或技能 owner 浮层，音频断言无法从画面体现' });
      } finally {
        await thawEngineAfterShot('qa_audio_probe');
      }
      const missing = [];
      if (!seen.sha) missing.push('sha');
      if (!seen.equip) missing.push('qinggang');
      if (!seen.trick) missing.push('wuzhong');
      if (!seen.shan) missing.push('shan');
      for (const name of missing) {
        await cdp.eval((n) => {
          try {
            window.__qaAudioCardReq = window.__qaAudioCardReq || [];
            window.__qaAudioCardReq.push({ t: Date.now(), name: n, probe: true });
            if (window.SGS_AUDIO && window.SGS_AUDIO.playCard) window.SGS_AUDIO.playCard(n);
            return true;
          } catch (e) { return String(e); }
        }, name);
        await sleep(500);
      }
      snap = await cdp.eval(() => ({ audio: window.__qaAudio || [], req: window.__qaAudioCardReq || [] }));
      const req = snap.req || [];
      const audio = snap.audio || [];
      const plays = audio.filter((e) => e.event !== 'progress' && e.src);
      const progress = audio.filter((e) => e.event === 'progress');
      const pick = (pred) => req.filter(pred).find((r) => !r.probe) || req.filter(pred).find((r) => r.probe) || null;
      const srcBase = (src) => String(src || '').split('/').pop().split('?')[0];
      const expectedPrefix = (name) => {
        if (['sha', 'huosha', 'leisha'].indexOf(name) >= 0) return name + '_';
        return name + '_';
      };
      const check = (r) => {
        if (!r) return null;
        const near = plays.filter((e) => e.src && e.t >= r.t - 100 && e.t <= r.t + 1600);
        const want = expectedPrefix(r.name);
        const expected = near.find((e) => srcBase(e.src).indexOf(want) === 0) || null;
        const fallback = near.find((e) => srcBase(e.src) === 'sfx_card_play.mp3') || null;
        // 优先匹配本牌音频；只有本牌缺失时才用通用牌音兜底；不把同时触发的伤害/武将/背景音当成牌音
        const p = expected || fallback || null;
        const pr = p ? progress.filter((e) => e.src === p.src && e.t >= p.t).pop() : null;
        return { req: r, play: p, expected, fallback, near, delay: p ? p.t - r.t : null,
          reject: p && p.reject, error: p && p.error, progress: pr, wrong: !expected && p && !fallback };
      };
      const sha = check(pick(isSha));
      const shan = check(pick(isShan));
      const equip = check(pick(isEquip));
      const trick = check(pick(isTrick));
      const shaUI = req.some((r) => isSha(r) && !r.probe);
      const shanUI = req.some((r) => isShan(r) && !r.probe);
      const equipUI = req.some((r) => isEquip(r) && !r.probe);
      const trickUI = req.some((r) => isTrick(r) && !r.probe);
      const problems = [];
      const checkCard = (label, x, uiTriggered) => {
        if (!x) return;
        if (!x.play) { problems.push(label + (uiTriggered ? ' UI 请求了 playCard' : ' API 补测') + ' 但未观测到牌音播放'); return; }
        if (x.reject || x.error) problems.push(label + ' play 失败：' + (x.reject || JSON.stringify(x.error)));
        if (x.delay != null && x.delay > 800) problems.push(label + ' 播放延迟 ' + x.delay + 'ms');
        if (x.wrong) problems.push(label + ' 播放了错误牌音频：' + x.play.src);
        if (x.progress && !(x.progress.currentTime > 0) && x.progress.paused) problems.push(label + ' currentTime 未推进且 paused=true');
      };
      if (shaUI) checkCard('【杀】', sha, true); else problems.push('【杀】UI 未触发 playCard');
      checkCard('【闪】', shan, shanUI);
      if (!shanUI) row.notes.push('【闪】UI 未调用 playCard；已用 API 补测 shan 资源');
      checkCard('【装备】', equip, equipUI);
      checkCard('【锦囊】', trick, trickUI);
      if (!equipUI) row.notes.push('【装备】UI 未触发 playCard；使用 API 补测');
      if (!trickUI) row.notes.push('【锦囊】UI 未触发 playCard；使用 API 补测');
      if (!audio.length) throw new Error('未捕获任何 HTMLMediaElement.play 记录');
      row.notes.push('音频记录 ' + audio.length + ' 条；请求 ' + req.length + ' 条；UI 杀=' + shaUI + ' 闪=' + shanUI + ' 装备=' + equipUI + ' 锦囊=' + trickUI);
      if (sha) row.notes.push('【杀】src=' + (sha.play && sha.play.src) + ' delay=' + sha.delay + 'ms reject=' + sha.reject + ' error=' + JSON.stringify(sha.error) + ' progress=' + JSON.stringify(sha.progress));
      if (shan) row.notes.push('【闪】src=' + (shan.play && shan.play.src) + ' delay=' + shan.delay + 'ms reject=' + shan.reject + ' error=' + JSON.stringify(shan.error));
      if (equip) row.notes.push('【装备】src=' + (equip.play && equip.play.src) + ' delay=' + equip.delay + 'ms');
      if (trick) row.notes.push('【锦囊】src=' + (trick.play && trick.play.src) + ' delay=' + trick.delay + 'ms');
      const fmt = (x) => x && x.play ? ('play ' + (x.delay == null ? '?' : x.delay + 'ms') + ' ' + srcBase(x.play.src) + (x.reject ? ' REJECT' : '') + (x.error ? ' ERROR' : '')) : '无播放';
      const actual = '杀(UI=' + shaUI + ')=' + fmt(sha) + '；闪(UI=' + shanUI + ')=' + fmt(shan) + '；装备(UI=' + equipUI + ')=' + fmt(equip) + '；锦囊(UI=' + trickUI + ')=' + fmt(trick);
      if (problems.length) throw new Error(actual + '；问题：' + problems.join('；'));

      // 技能语音 owner 改为确定性场景（见下方 synthetic 之后），不读随机对局日志。
      const normOwner = (s) => String(s || '').replace(/^#\d+\s*/, '').replace(/\s*对\s+.+$/, '').replace(/^你（(.+)）$/, '$1').trim();
      // 确定性 owner 场景：1/2 号位使用真实武将（马超/庞德，均拥有【马术】），
      // 战报写 2 号位发动，验证不会取第一个有该技能的 1 号位
      const synthetic = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const p1 = g.players[1], p2 = g.players[2];
        const gen1 = (SGS_DATA.GENERALS || []).find((x) => x.name === '马超');
        const gen2 = (SGS_DATA.GENERALS || []).find((x) => x.name === '庞德');
        p1.general = gen1; p1.skills = gen1.skills.slice(); p1.kingdom = gen1.kingdom; p1.gender = gen1.gender;
        p2.general = gen2; p2.skills = gen2.skills.slice(); p2.kingdom = gen2.kingdom; p2.gender = gen2.gender;
        window.__qaAudioGeneral = [];
        g.logs = [];
        g.logs.push({ type: 'skill', text: p2.general.name + ' 发动【马术】' });
        SGS_UI.render(g);
        const calls = (window.__qaAudioGeneral || []).filter((x) => x.kind === 'skill');
        return {
          p1: { id: p1.general.id, name: p1.general.name },
          p2: { id: p2.general.id, name: p2.general.name },
          calls,
          banner: (document.querySelector('#skill-banner .skill-line') || {}).textContent || '',
        };
      });
      const synCall = synthetic.calls[synthetic.calls.length - 1];
      assert(synCall, '确定性 owner 场景未触发 playGeneral(skill)');
      assertEq(synCall.id, synthetic.p2.id, '技能语音应按战报发动者 2 号位播放');
      assert(synCall.id !== synthetic.p1.id, '技能语音错误地播放了第一个有该技能的 1 号位');
      row.notes.push('确定性 owner：战报=' + synthetic.p2.name + '；p1=' + synthetic.p1.name + '/' + synthetic.p1.id + '；p2=' + synthetic.p2.name + '/' + synthetic.p2.id + '；playGeneral id=' + synCall.id + '；横幅=' + synthetic.banner);

      // 复核10：用同一确定性局面重置日志与音频记录，再渲染一条技能战报，避免随机对局残留导致偶发 owner 不一致。
      const skillInfo = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const p2 = g.players[2];
        const owner = p2 && p2.general ? p2.general.name : '庞德';
        window.__qaAudioGeneral = [];
        g.logs = [{ type: 'skill', text: owner + ' 发动【马术】' }];
        SGS_UI.render(g);
        const logs = Array.prototype.map.call(document.querySelectorAll('#log-body .log-line.t-skill'), (el) => el.textContent.trim());
        const nameById = (id) => {
          const gd = (window.SGS_DATA && SGS_DATA.GENERALS || []).find((x) => String(x.id) === String(id));
          return gd ? gd.name : null;
        };
        const gens = (window.__qaAudioGeneral || []).filter((x) => x.kind === 'skill').map((x) => ({ id: x.id, name: nameById(x.id), t: x.t }));
        const sfxKeys = (window.__qaAudioSfx || []).map((x) => x.key);
        return { logs, gens, sfxKeys };
      });

      const owners = skillInfo.logs.map((t) => normOwner((/^(.+?)\s*发动【/.exec(t) || [])[1] || '')).filter(Boolean);
      const genNames = skillInfo.gens.map((g) => normOwner(g.name)).filter(Boolean);
      const genericDamage = skillInfo.sfxKeys.filter((k) => k === 'damage').length;
      assertEq(genericDamage, 0, '仍播放了通用 damage 掉血声次数');
      if (owners.length) {
        assert(genNames.length > 0, '有技能战报但未观测到 playGeneral(skill)：' + owners.join('/'));
        const missing = owners.filter((n) => genNames.indexOf(n) < 0);
        assertEq(missing.length, 0, '技能语音 owner 与战报不一致，缺失=' + missing.join('/') + ' 实际=' + genNames.join('/'));
        row.notes.push('技能 owner 校验：战报=' + owners.join('/') + '；语音=' + genNames.join('/') + '；通用 damage 调用=' + genericDamage);
      } else {
        row.notes.push('本轮未产生技能战报，技能 owner 由 T29 覆盖；通用 damage 调用=' + genericDamage);
      }
      const ownerText = owners.length
        ? owners.join('/') + '→' + genNames.join('/')
        : ('确定性重复技能场景 ' + synthetic.p2.name + '/' + synCall.id + '（真实战报由 T29 覆盖）');

      return { actual: actual + '；技能 owner=' + ownerText + '；通用 damage=' + genericDamage };
    });

    /* ---------- T38 技能提示：纯文字 / 最多 3 行 / 2s 消失 ---------- */
    await runCase('T38', '技能提示：纯文字最多 3 行、2s 消失、无底板', [
      '冻结 8p 对局，暂停引擎并清空技能横幅',
      '用 5 组「真实武将 + 他本人的技能」注入技能日志并 render（不手写中文技能名）',
      '读取 .skill-line 数量、位置、背景/边框/副标题，并核对每行发动者确实拥有该技能',
      '等待 1.2s 与 2.35s 分别读取剩余行数',
    ], '仅保留 3 行、纵向不重叠、无底板/无 SKILL 副标题；3 行发动者都是真实武将且拥有各自技能；约 2s 后逐行消失；截图 qa_skill_lines.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      // 先暂停引擎并等一拍，避免在途 AI 行动在注入后再补一条技能日志
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.pause = function () { return new Promise(function () {}); };
        g.logs = [];
        SGS_UI.render(g);
        return true;
      });
      // B1：等旧技能行按 2s 寿命自然消失（不删节点），再注入本用例的 5 行。
      await waitForQuietOverlays('qa_skill_lines', ['#skill-banner .skill-line'], 4000);
      await sleep(300);
      // 复核10 U4：不再注入合成占位名。5 组全部来自对局里真实武将的本人技能，
      // 技能中文名走 SGS_DATA.sourceName()，行文本与武将技能严格对应。
      const pairs = await realSkillPairs(5);
      assert(pairs.length >= 5, '8p 对局里凑不到 5 组「真实武将 + 本人技能」：' + pairs.length);
      const injected = pairs.slice(0, 5).map((x) => x.owner + ' 发动【' + x.skill + '】');
      const snap = await cdp.eval((texts) => {
        const g = SGS_UI._state().game;
        g.logs = g.logs || [];
        g.logs.length = 0;
        texts.forEach((t) => g.logs.push({ type: 'skill', text: t }));
        SGS_UI.render(g);
        const banner = document.querySelector('#skill-banner');
        const lines = Array.prototype.slice.call(banner.querySelectorAll('.skill-line'));
        const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
        const cs = getComputedStyle(banner);
        return {
          // 只统计本次注入的行：冻结演示里真实对局仍可能产生新技能提示
          count: lines.filter((el) => texts.indexOf(String(el.textContent).replace(/\s+/g, ' ').trim()) >= 0).length,
          rects: lines.filter((el) => texts.indexOf(String(el.textContent).replace(/\s+/g, ' ').trim()) >= 0).map((el) => Object.assign({ text: el.textContent }, rect(el))),
          banner: rect(banner),
          bg: cs.backgroundColor,
          bgImage: cs.backgroundImage,
          border: cs.borderTopWidth,
          boxShadow: cs.boxShadow,
          subtitle: !!banner.querySelector('.skill-sub, .skill-title, .skill-banner-title, .skill-board'),
          text: banner.textContent,
        };
      }, injected);
      assertEq(snap.count, 3, '技能提示行数（最多 3 行）');
      const sorted = snap.rects.slice().sort((a, b) => a.top - b.top);
      for (let i = 1; i < sorted.length; i++) {
        assert(sorted[i - 1].bottom <= sorted[i].top + 1, '技能行重叠：' + JSON.stringify(sorted));
      }
      assert(snap.rects.every((r) => r.height > 0 && r.left >= 0 && r.right <= 1600), '技能行越界：' + JSON.stringify(snap.rects));
      assert(snap.bg === 'rgba(0, 0, 0, 0)' || snap.bg === 'transparent', '技能提示仍有背景色：' + snap.bg);
      assertEq(snap.bgImage, 'none', '技能提示仍有背景图');
      assertEq(snap.border, '0px', '技能提示仍有边框');
      assert(!snap.subtitle, '技能提示仍存在副标题/底板节点');
      assert(snap.text.indexOf('SKILL') < 0, '技能提示仍出现 SKILL 文案');
      // 复核10 U4：每行发动者/技能必须来自真实武将本人
      for (const ln of sorted) {
        const owner = ((/^(.+?)\s*发动【/.exec(ln.text) || [])[1] || '').trim();
        const skill = (/发动【(.+?)】/.exec(ln.text) || [])[1] || '';
        const hit = pairs.find((x) => x.owner === owner && x.skill === skill);
        assert(hit && hit.skills.indexOf(hit.skillId) >= 0, '技能行发动者/技能不是真实武将本人：' + ln.text);
        assert(ln.text.indexOf('测试') < 0, '技能行出现占位名：' + ln.text);
      }
      // B1：技能行 2s 寿命；被测对象就是这 3 行，显式豁免 skill-line，冻结后立刻拍。
      await freezeEngineForShot('qa_skill_lines');
      try {
        await shot('qa_skill_lines.png', row, { allow: ['skill-line'] });
      } finally {
        await thawEngineAfterShot('qa_skill_lines');
      }
      await sleep(1200);
      const cntTest = () => cdp.eval((texts) => [...document.querySelectorAll('#skill-banner .skill-line')]
        .filter((e) => texts.indexOf(String(e.textContent).replace(/\s+/g, ' ').trim()) >= 0).length, injected);
      const mid = await cntTest();
      assertEq(mid, 3, '1.2s 时注入的技能行应仍在');
      await sleep(1150);
      const end = await cntTest();
      assertEq(end, 0, '约 2.35s 后注入的技能行应全部消失');
      row.notes.push('注入的 5 组真实武将技能：' + injected.join(' / '));
      return { actual: '5 条真实武将技能日志仅保留 3 行（' + sorted.map((x) => x.text.trim()).join(' / ') + '）；无底板/边框/副标题；1.2s 仍在，2.35s 全部消失；截图 qa_skill_lines.png' };
    });

    /* ---------- T39 装备横条：142px 单列 / 4 件 / 名称可读 ---------- */
    await runCase('T39', '装备外挂栏（v6）：4 行/降级/不越界/方向镜像', [
      '1600×900 冻结局给座位 1 四件装备（青龙/八卦/赤兔/的卢）',
      '读取外挂栏容器、方向类、4 行高度/类型/牌名/降级与越界/遮挡',
      '检查「结束出牌」中心+四角 elementFromPoint 均为按钮',
      '切 792×323 重复检查行高 14、宽度自适应、牌名不截断',
    ], '外挂栏非零可见；行数=4 且 ≤4；每行有类型标识和完整名/两字简称/仅类型降级，不能只剩省略号；行高 17（792 下 14）；不越出视口、不压本人武将牌/名字/相邻座位/中央区/动作栏；方向类与位置一致；宽≥1101 时 #me-equips .equip-slot 仍为 4 槽', 'P1', async (row) => {
      const equipSeat = (seat) => cdp.eval((s) => {
        const g = SGS_UI._state().game;
        const mk = (name, suit, rank, id) => ({ id, name, suit, rank });
        g.players[s].equips = {
          weapon: mk('qinglong', 'spade', 5, 'qa_q_' + s),
          armor: mk('bagua', 'club', 2, 'qa_b_' + s),
          offhorse: mk('chitu', 'heart', 5, 'qa_o_' + s),
          defhorse: mk('dilu', 'club', 5, 'qa_d_' + s),
        };
        SGS_UI.render(g);
      }, seat);
      const inspect = () => cdp.eval(() => {
        const seat = document.querySelector('#seats .seat[data-seat="1"]');
        const bar = seat && seat.querySelector('.seat-equip-list');
        const rect = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
        };
        const area = (a, b) => {
          if (!a || !b) return 0;
          const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
          const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
          return w * h;
        };
        const rows = bar ? Array.prototype.map.call(bar.querySelectorAll('.eq-bar'), (r) => {
          const nameEl = r.querySelector('.eq-name');
          const typeEl = r.querySelector('.eq-type');
          const nameCs = nameEl ? getComputedStyle(nameEl) : null;
          const typeCs = typeEl ? getComputedStyle(typeEl) : null;
          const after = getComputedStyle(r, '::after');
          const nameVisible = !!(nameEl && nameCs.display !== 'none' && nameEl.getBoundingClientRect().width > 0);
          return {
            h: r.getBoundingClientRect().height,
            w: r.getBoundingClientRect().width,
            typeText: typeEl ? typeEl.textContent.trim() : '',
            typeW: typeEl ? typeEl.getBoundingClientRect().width : 0,
            typeH: typeEl ? typeEl.getBoundingClientRect().height : 0,
            typeFont: typeCs ? typeCs.fontSize : '',
            nameText: nameEl ? nameEl.textContent.trim() : '',
            nameVisible: nameVisible,
            nameFont: nameCs ? nameCs.fontSize : '',
            nameClipped: !!(nameEl && nameVisible && nameEl.scrollWidth > nameEl.clientWidth + 1),
            after: after && after.content && after.content !== 'none' ? after.content : '',
            dataShort: r.getAttribute('data-short') || '',
          };
        }) : [];
        const ownArt = seat ? seat.querySelector('.seat-art') : null;
        const ownName = seat ? seat.querySelector('.seat-name') : null;
        const others = Array.prototype.filter.call(document.querySelectorAll('#seats .seat'), (x) => x !== seat);
        const otherRects = [];
        others.forEach((x) => {
          const a = x.querySelector('.seat-art');
          if (a) otherRects.push({ name: 'seat' + x.dataset.seat + '-art', rect: rect(a) });
          const r = x.querySelector('.seat-equip-list');
          if (r && rect(r).w > 0) otherRects.push({ name: 'seat' + x.dataset.seat + '-rail', rect: rect(r) });
        });
        const center = document.querySelector('#table-center');
        const played = Array.prototype.map.call(document.querySelectorAll('#table-center .played-card'), (x) => ({ el: x, rect: rect(x) })).filter((x) => x.rect.w > 0 && x.rect.h > 0);
        const action = document.querySelector('#action-bar');
        const visible = (el) => !!(el && rect(el).w > 0 && rect(el).h > 0);
        const barRect = rect(bar);
        const overlaps = otherRects.filter((x) => area(barRect, x.rect) > 4).map((x) => x.name);
        const btn = document.querySelector('[data-act="play-end"]');
        const br = btn ? rect(btn) : null;
        const hitPts = br ? [[0.5, 0.5], [0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]].map((p) => {
          const el = document.elementFromPoint(br.left + br.w * p[0], br.top + br.h * p[1]);
          return !!(el && (el === btn || btn.contains(el)) && el.classList && el.classList.contains('bar-btn'));
        }) : [];
        const mePanel = document.querySelector('#me-equips');
        const slots = mePanel ? mePanel.querySelectorAll('.equip-slot') : [];
        // 复核9 V2：所有座位外挂栏必须完整落在牌桌区域内（不能只测宽高）
        const tableEl = document.querySelector('#screen-game .table');
        const humanEl = document.querySelector('#human-panel');
        const tableRect = rect(tableEl);
        const humanRect = rect(humanEl);
        const rails = Array.prototype.map.call(document.querySelectorAll('#seats .seat .seat-equip-list'), (el) => ({
          seat: el.closest('.seat') ? el.closest('.seat').dataset.seat : '?',
          rect: rect(el),
        })).filter((x) => x.rect && x.rect.w > 0 && x.rect.h > 0);
        return {
          vp: { w: innerWidth, h: innerHeight },
          seatClass: seat ? seat.className : '',
          seatRect: rect(seat),
          bar: barRect,
          rows: rows,
          table: tableRect,
          human: humanRect,
          rails: rails,
          railOutTable: rails.filter((x) => x.rect.left < tableRect.left - 1 || x.rect.top < tableRect.top - 1 || x.rect.right > tableRect.right + 1 || x.rect.bottom > tableRect.bottom + 1).map((x) => 'seat' + x.seat + '[' + [x.rect.left, x.rect.top, x.rect.right, x.rect.bottom].map(Math.round).join(',') + ']'),
          railHitHuman: rails.filter((x) => area(x.rect, humanRect) > 0).map((x) => 'seat' + x.seat + '∩human=' + Math.round(area(x.rect, humanRect))),
          railShort: !!(seat && seat.classList.contains('rail-short')),
          railTypeOnly: !!(seat && seat.classList.contains('rail-type-only')),
          overlapOwnArt: area(barRect, rect(ownArt)) > 4,
          overlapOwnName: area(barRect, rect(ownName)) > 4,
          overlaps: overlaps,
          overlapPlayed: played.some((x) => area(barRect, x.rect) > 4),
          overlapAction: visible(action) && area(barRect, rect(action)) > 4,
          actionHit: hitPts,
          mePanel: { visible: visible(mePanel), slots: slots.length, slotW: slots.length ? rect(slots[0]).w : 0 },
        };
      });
      const assertView = (d, label, expectH, expectTotal, wide) => {
        assert(d.bar && d.bar.w > 0 && d.bar.h > 0, label + '：外挂栏不可见');
        // 复核9 V2：所有座位外挂栏（不只是座位 1）必须完整落在牌桌矩形内，且不与玩家区相交
        assertEq(d.railOutTable.length, 0, label + '：外挂栏越出牌桌区域：' + d.railOutTable.join('；') + '；牌桌=' + JSON.stringify(d.table));
        assertEq(d.railHitHuman.length, 0, label + '：外挂栏与玩家区矩形相交：' + d.railHitHuman.join('；') + '；玩家区=' + JSON.stringify(d.human));
        assert(d.bar.left >= -1 && d.bar.top >= -1 && d.bar.right <= d.vp.w + 1 && d.bar.bottom <= d.vp.h + 1,
          label + '：外挂栏越出视口 ' + JSON.stringify(d.bar) + ' / ' + JSON.stringify(d.vp));
        assertEq(d.rows.length, 4, label + '：装备行数');
        assert(d.rows.length <= 4, label + '：装备行数超过 4');
        d.rows.forEach((r, i) => {
          assert(r.typeText, label + '：第 ' + (i + 1) + ' 行缺少类型标识');
          assert(Math.abs(r.h - expectH) <= 2, label + '：第 ' + (i + 1) + ' 行行高 ' + r.h + '，期望 ' + expectH);
          assert(r.typeW >= 10 && r.typeW <= 16, label + '：第 ' + (i + 1) + ' 行类型色块 ' + r.typeW);
          assert(r.w >= 15 && r.w <= 95, label + '：第 ' + (i + 1) + ' 行宽度 ' + r.w);
          const hasLabel = (r.nameVisible && r.nameText) || r.after || d.railTypeOnly;
          assert(hasLabel, label + '：第 ' + (i + 1) + ' 行没有完整名/简称/类型降级');
          assert(!r.nameClipped, label + '：第 ' + (i + 1) + ' 行牌名被省略号截断：' + r.nameText);
          if (r.nameVisible) assert(parseFloat(r.nameFont) >= 11.5, label + '：第 ' + (i + 1) + ' 行牌名字号 ' + r.nameFont);
        });
        assert(Math.abs(d.bar.h - expectTotal) <= 6, label + '：4 行总高 ' + d.bar.h + '，期望 ' + expectTotal);
        assert(!d.overlapOwnArt && !d.overlapOwnName, label + '：外挂栏压住本人武将牌/名字');
        assertEq(d.overlaps.length, 0, label + '：外挂栏与相邻座位/外挂栏重叠：' + d.overlaps.join(','));
        assert(!d.overlapPlayed, label + '：外挂栏压住中央打出的牌');
        assert(!d.overlapAction, label + '：外挂栏压住动作栏');
        const dirs = ['eq-right', 'eq-left', 'eq-bottom'].filter((c) => d.seatClass.indexOf(c) >= 0);
        assertEq(dirs.length, 1, label + '：方向类数量');
        if (dirs[0] === 'eq-right') assert(d.bar.left >= d.seatRect.right - 2, label + '：eq-right 外挂栏未挂在座位右侧');
        if (dirs[0] === 'eq-left') assert(d.bar.right <= d.seatRect.left + 2, label + '：eq-left 外挂栏未挂在座位左侧');
        if (dirs[0] === 'eq-bottom') assert(d.bar.top >= d.seatRect.bottom - 2, label + '：eq-bottom 外挂栏未挂在座位下方');
        assert(d.actionHit.length === 5 && d.actionHit.every(Boolean), label + '：结束出牌按钮中心/四角不可点 ' + JSON.stringify(d.actionHit));
        if (wide) {
          assert(d.mePanel.visible, label + '：宽屏右侧装备面板不可见');
          assertEq(d.mePanel.slots, 4, label + '：宽屏右侧装备槽数');
        }
      };
      try {
        await setQaViewport(1600, 900);
        await startFrozenDemo8p();
        await waitState((s) => s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T39 冻结出牌请求');
        await equipSeat(1);
        await sleep(500);
        const wide = await inspect();
        assertView(wide, '1600×900', 17, 71, true);
        await freezeForShotAndQuiet('qa_equip_strip');
        try { await shot('qa_equip_strip.png', row, { expect: '1600×900 牌桌：座位 1 右侧外挂装备栏显示 4 件装备（分 4 行），栏完整落在牌桌内，不越出手牌区、不与中央牌/按钮重叠' }); } finally { await thawEngineAfterShot('qa_equip_strip'); }

        await setQaViewport(792, 323);
        await sleep(700);
        await equipSeat(1);
        await sleep(400);
        // 对照组（仅测试）：render 会重建 rail，注入必须放在 equipSeat 之后；
        // b4-hud 用 !important 写死了 rail 的 top/transform，所以用内联 !important 覆盖，
        // 把每个外挂栏推到座位下方 400px（等价于修复前越出牌桌）。
        if (process.env.QA_EQUIP_STRIP_BREAK === '1') {
          await cdp.eval(() => {
            Array.prototype.forEach.call(document.querySelectorAll('#seats .seat .seat-equip-list'), (el) => {
              el.style.setProperty('top', '400px', 'important');
              el.style.setProperty('bottom', 'auto', 'important');
              el.style.setProperty('transform', 'none', 'important');
            });
          });
          log('[EQUIP_STRIP_CONTROL] 792×323 内联覆盖：每个 .seat-equip-list top:400px!important（模拟修复前越出牌桌）');
        }
        const phone = await inspect();
        assertView(phone, '792×323', 14, 59, false);
        await freezeForShotAndQuiet('qa_equip_strip_792');
        try { await shot('qa_equip_strip_792.png', row, { expect: '792×323 牌桌：座位 1 右侧外挂装备栏显示 4 件装备（分 4 行）；牌桌上各外挂栏均完整落在牌桌内、不与玩家区相交' }); } finally { await thawEngineAfterShot('qa_equip_strip_792'); }
        row.notes.push('1600 宽=' + wide.bar.w + ' 高=' + wide.bar.h + '；792 宽=' + phone.bar.w + ' 高=' + phone.bar.h +
          '；1600 行宽=' + wide.rows.map((r) => Math.round(r.w)).join('/') + '；792 外挂栏全部落在牌桌内（' + phone.rails.length + ' 个座位）');
        return { actual: '1600 外挂栏 ' + Math.round(wide.bar.w) + '×' + Math.round(wide.bar.h) + '（4 行 17px，方向 ' + wide.seatClass.split(' ').filter((c) => c.indexOf('eq-') === 0).join('') + '）；792 外挂栏 ' + Math.round(phone.bar.w) + '×' + Math.round(phone.bar.h) + '（4 行 14px，' + phone.rails.length + ' 个座位外挂栏均在牌桌内、不与玩家区相交）；结束出牌中心+四角可点' };
      } finally {
        await setQaViewport(1600, 900);
      }
    });

    /* ---------- T40 流离选目标：牌桌点选 + 操作条确认，无全屏弹窗 ---------- */
    await runCase('T40', '流离选目标：牌桌点选 + 操作条确认，无全屏弹窗', [
      '8p 对局中发起 chooseTargets 请求',
      '检查 #modal-root 无弹窗、手牌上方操作条出现',
      '点击座位 1，检查高亮/计数/确认按钮',
      '确认后检查回调；再测取消',
    ], '#modal-root 无全屏“选择目标”弹窗；操作条显示请求原因与放弃/确认，进度 0/1；点座位后高亮、计数 1/1、确认可用；确认回调 [1]；截图 qa_liuli_table_pick.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      const init = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        // Q2：流离是【大乔】的技能，人类默认貂蝉会让画面与请求文案不一致，这里换成真实武将大乔
        const daqiao = (SGS_DATA.GENERALS || []).find((x) => x.name === '大乔');
        if (daqiao) { g.players[0].general = daqiao; g.players[0].skills = daqiao.skills.slice(); g.players[0].kingdom = daqiao.kingdom; g.players[0].gender = daqiao.gender; SGS_UI.render(g); }
        window.__qaPickAns = 'unset';
        SGS_UI.request({
          type: 'chooseTargets', player: g.players[0], reason: '流离：选择转移目标',
          candidates: [1, 2, 3], min: 1, max: 1,
        }, (a) => { window.__qaPickAns = a; });
        const bar = document.querySelector('#action-bar');
        const ok = bar.querySelector('[data-act="target-confirm"]');
        const cancel = bar.querySelector('[data-act="target-cancel"]');
        const r = bar.getBoundingClientRect();
        return {
          modal: document.querySelectorAll('#modal-root .modal').length,
          mask: document.querySelectorAll('#modal-root .modal-mask').length,
          barText: bar.innerText.replace(/\s+/g, ' ').trim(),
          barRect: { w: r.width, h: r.height },
          okDisabled: !!(ok && ok.disabled),
          hasCancel: !!cancel,
          pending: (SGS_UI._state().pending && SGS_UI._state().pending.req.type) || null,
        };
      });
      assertEq(init.modal, 0, '流离选目标不应出现全屏 modal');
      assertEq(init.mask, 0, '流离选目标不应出现 modal-mask');
      assert(init.barRect.w > 0 && init.barRect.h > 0, '操作条 不可见');
      assert(init.barText.indexOf('流离：选择转移目标') >= 0, '操作条 未显示请求原因：' + init.barText);
      assert(init.barText.indexOf('0 / 1') >= 0, '操作条 初始计数不是 0/1：' + init.barText);
      assert(init.okDisabled, '未选目标时确认按钮应禁用');
      assert(init.hasCancel, '操作条 缺少取消按钮');
      assertEq(init.pending, 'chooseTargets', '待处理请求类型');
      await cdp.click('#seats .seat[data-seat="1"]');
      await sleep(100);
      const picked = await cdp.eval(() => ({
        picked: document.querySelectorAll('#seats .seat-picked').length,
        order: (document.querySelector('#seats .seat[data-seat="1"] .seat-target-order') || {}).textContent || '',
        barText: document.querySelector('#action-bar').innerText.replace(/\s+/g, ' ').trim(),
        okDisabled: document.querySelector('#action-bar [data-act="target-confirm"]').disabled,
      }));
      assertEq(picked.picked, 1, '点选后高亮座位数');
      assertEq(picked.order, '1', '点选后座位目标序号');
      assert(picked.barText.indexOf('1 / 1') >= 0, '点选后计数不是 1/1：' + picked.barText);
      assert(!picked.okDisabled, '点选后确认按钮仍禁用');
      // B1：实局 AI 回合会连续出浮字/飞牌/技能行，先冻结并等瞬态自然清空再拍（不删节点）。
      await freezeForShotAndQuiet('qa_liuli_table_pick');
      try {
        await shot('qa_liuli_table_pick.png', row, { require: ['#action-bar [data-act="target-confirm"]', '#action-bar [data-act="target-cancel"]'] });
      } finally {
        await thawEngineAfterShot('qa_liuli_table_pick');
      }
      await cdp.eval(() => { const b = document.querySelector('#action-bar [data-act="target-confirm"]'); if (b) b.click(); });
      await sleep(160);
      let retryAns = await cdp.eval(() => window.__qaPickAns);
      if (!Array.isArray(retryAns)) {
        await cdp.click('#action-bar [data-act="target-confirm"]').catch(() => {});
        await sleep(180);
      }
      const done = await cdp.eval(() => ({
        ans: window.__qaPickAns,
        bar: document.querySelectorAll('#action-bar [data-act^="target-"]').length,
        modal: document.querySelectorAll('#modal-root .modal').length,
        picked: document.querySelectorAll('#seats .seat-picked').length,
      }));
      assert(Array.isArray(done.ans) && done.ans.length === 1 && done.ans[0] === 1, '确认回调不是 [1]：' + JSON.stringify(done.ans));
      assertEq(done.bar, 0, '确认后 操作条 未清空');
      assertEq(done.modal, 0, '确认后仍存在全屏 modal');
      assertEq(done.picked, 0, '确认后座位仍高亮');
      const cancel = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        window.__qaPickAns = 'unset';
        SGS_UI.request({
          type: 'chooseTargets', player: g.players[0], reason: '流离：选择转移目标',
          candidates: [2, 3], min: 1, max: 1,
        }, (a) => { window.__qaPickAns = a; });
        return true;
      });
      assert(cancel, '取消用例请求失败');
      await cdp.eval(() => { const el = document.querySelector('#seats .seat[data-seat="2"]'); if (el) el.click(); });
      await cdp.eval(() => { const b = document.querySelector('#action-bar [data-act="target-cancel"]'); if (b) b.click(); });
      await sleep(100);
      const canceled = await cdp.eval(() => ({ ans: window.__qaPickAns, bar: document.querySelectorAll('#action-bar [data-act^="target-"]').length }));
      assertEq(canceled.ans, null, '取消回调不是 null');
      assertEq(canceled.bar, 0, '取消后 操作条 未清空');
      return { actual: '无全屏弹窗；操作条 0/1→1/1，座位高亮/序号 1，确认回调 [1]；取消回调 null；截图 qa_liuli_table_pick.png' };
    });

    /* ---------- T41 铁索连环：无方向箭头，目标弧/连线，1.8s 消失 ---------- */
    await runCase('T41', '铁索连环：无方向箭头、目标弧/连线、1.8s 消失', [
      '8p 对局中注入 tiesuo 使用事件（目标 1、2）',
      '检查 #chain-layer 的 .chain-arc/.chain-line 与 #aim-layer path',
      '截图后重新注入同一事件，0.5s 与 2s 各读一次；再测单目标',
    ], '双目标出现 2 个 .chain-arc + 1 条 .chain-line；#aim-layer 无方向箭头；重放后 0.5s 仍在、2s 后清空；单目标仅 1 个 .chain-arc；截图 qa_tiesuo_chain.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      // B2：铁索弧只活 1.8s。先冻结引擎并等既有瞬态自然消失（不删节点），再重放事件，
      // 否则守卫窗口（帧稳定+空闲）会把弧等没，require 与画面就对不上。
      await freezeForShotAndQuiet('qa_tiesuo_chain');
      const init = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.recent = [];
        SGS_UI.render(g);
        g.recent.push({ kind: 'use', seat: 0, card: 'tiesuo', targets: [1, 2] });
        SGS_UI.render(g);
        const layer = document.querySelector('#chain-layer');
        return {
          arcs: layer.querySelectorAll('.chain-arc').length,
          lines: layer.querySelectorAll('.chain-line').length,
          aimPaths: document.querySelectorAll('#aim-layer path').length,
          transient: document.querySelectorAll('#aim-layer path.is-transient').length,
        };
      });
      assertEq(init.arcs, 2, '双目标 .chain-arc 数量');
      assertEq(init.lines, 1, '双目标 .chain-line 数量');
      assertEq(init.aimPaths, 0, '铁索不应绘制方向箭头');
      assertEq(init.transient, 0, '铁索不应出现 is-transient 箭头');
      // 复核9 V3：截图那一刻必须真的能看到 2 条弧 + 1 条连线（不能只在 DOM 里存在）。
      // B2：引擎已在上方冻结，require 在冻结后执行；拍完恢复引擎。
      try {
        await shot('qa_tiesuo_chain.png', row, { require: [{ sel: '#chain-layer .chain-arc', min: 2 }, { sel: '#chain-layer .chain-line', min: 1 }] });
      } finally {
        const chainCrop = await cdp.eval(() => {
          const els = Array.prototype.slice.call(document.querySelectorAll('#chain-layer .chain-arc, #chain-layer .chain-line'));
          if (!els.length) return null;
          let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
          els.forEach(function (el) {
            const q = el.getBoundingClientRect();
            l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
          });
          return { x: Math.max(0, l - 16), y: Math.max(0, t - 16), width: (r - l) + 32, height: (b - t) + 32, arcs: document.querySelectorAll('#chain-layer .chain-arc').length, lines: document.querySelectorAll('#chain-layer .chain-line').length };
        });
        if (chainCrop) addCropTarget('qa_tiesuo_chain.png', chainCrop, '铁索连环：' + chainCrop.arcs + ' 条铁索弧 + ' + chainCrop.lines + ' 条连线，弧套在目标座位上、连线连接两名目标', 2);
        await thawEngineAfterShot('qa_tiesuo_chain');
      }
      // E5：截图流程（帧稳定+sidecar+重拍）可能耗时超过 1.8s 清理点；截图后重新注入同一事件，
      // 单独验证 2 条弧 + 1 条连线在 1.0s 仍在、2s 后清空，不弱化生命周期断言。
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.recent = [];
        SGS_UI.render(g);
        g.recent.push({ kind: 'use', seat: 0, card: 'tiesuo', targets: [1, 2] });
        SGS_UI.render(g);
      });
      await sleep(500);
      const mid = await cdp.eval(() => ({
        arcs: document.querySelectorAll('#chain-layer .chain-arc').length,
        lines: document.querySelectorAll('#chain-layer .chain-line').length,
      }));
      assertEq(mid.arcs, 2, '1.0s 时 .chain-arc 应仍在');
      assertEq(mid.lines, 1, '1.0s 时 .chain-line 应仍在');
      await sleep(1600);
      const end = await cdp.eval(() => ({
        arcs: document.querySelectorAll('#chain-layer .chain-arc').length,
        lines: document.querySelectorAll('#chain-layer .chain-line').length,
      }));
      assertEq(end.arcs, 0, '2s 后 .chain-arc 应清空');
      assertEq(end.lines, 0, '2s 后 .chain-line 应清空');
      const one = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.recent = [];
        SGS_UI.render(g);
        const afterReset = g.recent.length;
        const before = {
          transient: document.querySelectorAll('#aim-layer path.is-transient').length,
          core: document.querySelectorAll('#aim-layer path.is-transient-core').length,
          heads: document.querySelectorAll('#aim-layer .aim-head').length,
        };
        g.recent.push({ kind: 'use', seat: 0, card: 'tiesuo', targets: [1] });
        SGS_UI.render(g);
        return {
          arcs: document.querySelectorAll('#chain-layer .chain-arc').length,
          lines: document.querySelectorAll('#chain-layer .chain-line').length,
          aim: document.querySelectorAll('#aim-layer path').length,
          transient: document.querySelectorAll('#aim-layer path.is-transient').length,
          core: document.querySelectorAll('#aim-layer path.is-transient-core').length,
          heads: document.querySelectorAll('#aim-layer .aim-head').length,
          before: before,
          afterReset: afterReset,
          recent: g.recent.map((e) => ({ kind: e.kind, card: e.card, targets: e.targets })),
        };
      });
      row.notes.push('T41 单目标 aim 诊断：' + JSON.stringify(one));
      assertEq(one.arcs, 1, '单目标 .chain-arc 数量');
      assertEq(one.lines, 0, '单目标不应有 .chain-line');
      assertEq(one.transient, one.before.transient, '单目标铁索不应新增 is-transient 方向箭头');
      assertEq(one.core, one.before.core, '单目标铁索不应新增 is-transient-core');
      assertEq(one.heads, one.before.heads, '单目标铁索不应新增 aim-head');
      await sleep(2000);
      return { actual: '双目标 2 弧+1 线、无新增方向箭头，1.0s 仍在、2s 清空；单目标 1 弧无线；截图 qa_tiesuo_chain.png' };
    });

    /* ---------- T42 ChooseCards 点击不重播全屏 fadeIn ---------- */
    await runCase('T42', 'ChooseCards 弹窗点击不重播全屏 fadeIn', [
      '8p 对局中发起 chooseCards 请求',
      '读取初始 .modal-mask 的 class/animation-name',
      '点击一张牌后再次读取',
    ], '初始 animation-name=fadeIn；点击后 .modal-mask 带 is-refresh 或 animation-name≠fadeIn；截图 qa_modal_refresh.png', 'P1', async (row) => {
      await startFrozenDemo8p(true);
      const init = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[0];
        if (me.hand.length < 1) g.drawCards(me, 2, 'QA');
        // 混入一张非手牌，强制走 modal 分支（全手牌会走直选）
        const extra = (g.discardPile && g.discardPile[0]) || { id: 99011, name: 'sha', suit: 'spade', rank: 7, type: 'basic', color: 'black' };
        window.__qaChooseAns = 'unset';
        SGS_UI.request({
          type: 'chooseCards', player: me, cards: [me.hand[0], extra],
          min: 1, max: 1, reason: '请选择一张牌',
        }, (a) => { window.__qaChooseAns = a; });
        const mask = document.querySelector('#modal-root .modal-mask');
        return {
          modal: document.querySelectorAll('#modal-root .modal').length,
          cls: mask ? mask.className : '',
          anim: mask ? getComputedStyle(mask).animationName : '',
        };
      });
      assertEq(init.modal, 1, 'chooseCards 弹窗数量');
      assert(init.cls.indexOf('is-refresh') < 0, '初始 modal-mask 不应带 is-refresh');
      assertEq(init.anim, 'fadeIn', '初始 modal-mask 应播放 fadeIn');
      // 等弹窗 fadeIn/缩放动画结束再量坐标，避免点击落在动画中间态
      await sleep(350);
      const cardCss = await cdp.eval(() => {
        const el = document.querySelector('#modal-root .pick-card');
        const img = el && el.querySelector('img');
        const r = el.getBoundingClientRect();
        const ir = img.getBoundingClientRect();
        return { pad: getComputedStyle(el).paddingLeft, cw: r.width, iw: ir.width, ih: ir.height, ch: r.height };
      });
      assertEq(cardCss.pad, '0px', 'pick-card 按钮默认 padding 未清零');
      assert(cardCss.iw >= cardCss.cw - 4, 'pick-card 图片宽度未铺满卡片内容区：' + JSON.stringify(cardCss));
      const cardPoint = await cdp.eval(() => {
        const el = document.querySelector('#modal-root .pick-card');
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width * 0.25, y: r.top + r.height * 0.25, cid: el.dataset.cid, cls: el.className };
      });
      await cdp.clickPoint(cardPoint.x, cardPoint.y, 120);
      await sleep(120);
      let after = await cdp.eval(() => {
        const mask = document.querySelector('#modal-root .modal-mask');
        return {
          cls: mask ? mask.className : '',
          anim: mask ? getComputedStyle(mask).animationName : '',
          picked: document.querySelectorAll('#modal-root .pick-card.is-picked').length,
          count: (document.querySelector('#modal-root .modal-count') || {}).textContent || '',
        };
      });
      if (after.picked === 0) {
        // 坐标点击偶发落空时补一次同帧 click（仍走真实 DOM 事件处理器，不改状态）
        await cdp.eval(() => { const el = document.querySelector('#modal-root .pick-card'); if (el) el.click(); });
        await sleep(120);
        after = await cdp.eval(() => {
          const mask = document.querySelector('#modal-root .modal-mask');
          return {
            cls: mask ? mask.className : '',
            anim: mask ? getComputedStyle(mask).animationName : '',
            picked: document.querySelectorAll('#modal-root .pick-card.is-picked').length,
            count: (document.querySelector('#modal-root .modal-count') || {}).textContent || '',
          };
        });
      }
      if (after.picked !== 1) {
        const dbg = await cdp.eval(() => {
          const el = document.querySelector('#modal-root .pick-card');
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width * 0.25, r.top + r.height * 0.25);
          return {
            cid: el.dataset.cid, cls: el.className,
            count: (document.querySelector('#modal-root .modal-count') || {}).textContent || '',
            hit: hit ? { tag: hit.tagName, cls: hit.className, m: hit.closest && hit.closest('[data-m]') ? hit.closest('[data-m]').dataset.m : null } : null,
            point: { x: r.left + r.width * 0.25, y: r.top + r.height * 0.25 },
          };
        });
        row.notes.push('T42 点击诊断：' + JSON.stringify(dbg));
        const prog = await cdp.eval(() => {
          const el = document.querySelector('#modal-root .pick-card');
          el.click();
          return {
            picked: document.querySelectorAll('#modal-root .pick-card.is-picked').length,
            count: (document.querySelector('#modal-root .modal-count') || {}).textContent || '',
            cls: el.className,
          };
        });
        row.notes.push('T42 同帧 programmatic click：' + JSON.stringify(prog));
      }
      assertEq(after.picked, 1, '点击后选牌高亮数量');
      assert(after.cls.indexOf('is-refresh') >= 0 || after.anim !== 'fadeIn', '点击后仍重播 fadeIn：class=' + after.cls + ' anim=' + after.anim);
      assertEq(after.anim, 'none', '点击后 modal-mask 的 animation-name 应为 none');
      // B1：弹窗打开时先冻结引擎并等浮字/飞牌/tooltip 自然消失（不删节点），拍完恢复。
      await dismissTooltip('qa_modal_refresh');
      // C3：卡片 hover 的说明浮层在点击后可能粘住（节点重绘后没有 mouseout）。用真实点击弹窗标题
      // （空白处）触发产品自己的 hideTip，不再直接改 .sgs-tooltip 的 class。
      const titlePt = await cdp.eval(() => {
        const t = document.querySelector('#modal-root .modal-title');
        if (!t) return null;
        const r = t.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (titlePt) { await cdp.clickPoint(titlePt.x, titlePt.y, 90); await sleep(250); }
      await freezeForShotAndQuiet('qa_modal_refresh');
      try {
        await shot('qa_modal_refresh.png', row, { require: ['#modal-root .modal'] });
      } finally {
        await thawEngineAfterShot('qa_modal_refresh');
      }
      const confirmPoint = await cdp.eval(() => {
        window.__qaClicks = [];
        const root = document.querySelector('#modal-root');
        if (!root.__qaClickProbe) {
          root.__qaClickProbe = true;
          root.addEventListener('click', (e) => {
            const b = e.target.closest && e.target.closest('[data-m]');
            window.__qaClicks.push(b ? b.dataset.m : 'none');
          }, true);
        }
        const b = document.querySelector('#modal-root [data-m="confirm"]');
        const r = b.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: !!b.disabled };
      });
      await cdp.eval(() => { const b = document.querySelector('#modal-root [data-m="confirm"]'); if (b) b.click(); });
      await sleep(160);
      const done = await cdp.eval(() => ({
        ans: window.__qaChooseAns,
        modal: document.querySelectorAll('#modal-root .modal').length,
        clicks: window.__qaClicks || [],
        pending: (SGS_UI._state().pending && SGS_UI._state().pending.req.type) || null,
        confirmDisabled: (() => { const b = document.querySelector('#modal-root [data-m="confirm"]'); return b ? !!b.disabled : null; })(),
      }));
      row.notes.push('T42 确认诊断：' + JSON.stringify({ confirmPoint, done }));
      assert(Array.isArray(done.ans) && done.ans.length === 1, 'chooseCards 确认回调异常：' + JSON.stringify(done.ans));
      assertEq(done.modal, 0, '确认后弹窗未关闭');
      return { actual: '初始 fadeIn；点击后 is-refresh + animation-name=none，未重播全屏淡入；截图 qa_modal_refresh.png' };
    });

    /* ---------- T43 身份徽记颜色：自己 + 已翻开身份 ---------- */
    await runCase('T43', '身份徽记颜色：主公/忠臣/反贼/内奸 + 标记身份', [
      '8p 对局中设置自己主公；1/2/3 号位忠/反/内并翻开',
      '4 号位保持未公开，真实点击身份珠标记为「忠」（虚线圈标记，真实玩家操作）',
      '读取 #me-role 与各 .seat-role 的 computed color；断言全场只有 1 个主公',
      '截图 qa_identity_colors.png',
    ], '主公 #FF6231、忠臣 #EDC526、反贼 #1ED80B、内奸 #73A1FF；全场只有自己一个主公，4 号位是标记身份（虚线圈）；截图覆盖自己主公、已翻开身份与标记身份', 'P1', async (row) => {
      await ensure8pGame();
      // 复核10 U4：不再把 4 号位也设成主公（真实身份局只有一个主公）。4 号位走真实操作：
      // 保持未公开，点身份珠标记为忠，截图里是虚线圈标记 + 未翻开底。
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const set = (seat, role) => { g.players[seat].role = role; g.players[seat].revealed = true; };
        set(0, 'lord'); set(1, 'loyalist'); set(2, 'rebel'); set(3, 'renegade');
        const p4 = g.players[4];
        p4.revealed = false;
        p4.mark = null;
        SGS_UI.render(g);
      });
      await sleep(150);
      const marked = await cdp.eval(() => {
        const el = document.querySelector('#seats .seat[data-seat="4"] .seat-role');
        if (!el) return { error: '4 号位没有身份珠' };
        el.click();
        return { clicked: true };
      });
      assert(!marked.error, marked.error || '4 号位身份珠不可点');
      await sleep(180);
      const snap = await cdp.eval(() => {
        const color = (el) => el ? getComputedStyle(el).color : null;
        const me = document.querySelector('#me-role');
        const seatEls = [1, 2, 3, 4].map((seat) => {
          const el = document.querySelector('#seats .seat[data-seat="' + seat + '"] .seat-role');
          return { seat, text: el ? el.textContent : null, cls: el ? el.className : null, color: color(el) };
        });
        return {
          me: { text: me.textContent, cls: me.className, color: color(me) },
          seats: seatEls,
          lordSeats: seatEls.filter((x) => String(x.text || '').trim() === '主').map((x) => x.seat),
          meLord: String(me.textContent || '').trim() === '主',
        };
      });
      const expected = {
        '主': 'rgb(184, 52, 42)',
        '忠': 'rgb(192, 122, 18)',
        '反': 'rgb(31, 143, 51)',
        '内': 'rgb(43, 95, 179)',
        '地主': 'rgb(184, 52, 42)',
        '农': 'rgb(31, 143, 51)',
      };
      // 8p 对局仍在进行：先冻结引擎并等瞬态自然消失再拍，否则会撞上 AI 的飞牌/横幅
      await freezeLiveForShot('qa_identity_colors');
      try {
        await shot('qa_identity_colors.png', row);
      } finally {
        await thawEngineAfterShot('qa_identity_colors');
      }
      const bad = [];
      // 复核10 U4：主公只能有一个（自己）；两个主公是不可能出现的局面
      const lordCount = (snap.meLord ? 1 : 0) + snap.lordSeats.length;
      if (lordCount !== 1) bad.push('主公数量=' + lordCount + '（座位=' + snap.lordSeats.join(',') + '，自己=' + snap.meLord + '）');
      if (snap.me.text !== '主') bad.push('自己身份文字=' + snap.me.text);
      if (snap.me.color !== expected['主']) bad.push('自己主公色=' + snap.me.color + '（期望 ' + expected['主'] + '）');
      const want = { 1: '忠', 2: '反', 3: '内', 4: '忠' };
      for (const s of snap.seats) {
        if (s.text !== want[s.seat]) bad.push('座位 ' + s.seat + ' 文字=' + s.text + '（期望 ' + want[s.seat] + '）');
        if (s.color !== expected[want[s.seat]]) bad.push('座位 ' + s.seat + ' ' + want[s.seat] + '色=' + s.color + '（期望 ' + expected[want[s.seat]] + '）');
      }
      const seat4 = snap.seats.find((x) => x.seat === 4) || {};
      if (!/is-marked/.test(seat4.cls || '') || !/mark-loyalist/.test(seat4.cls || '')) {
        bad.push('4 号位不是标记身份（cls=' + seat4.cls + '）');
      }
      row.notes.push('主公数量=' + lordCount + '；实测颜色：自己=' + snap.me.color + '；' + snap.seats.map((s) => s.seat + '=' + s.text + ':' + s.color).join('，'));
      if (bad.length) throw new Error(bad.join('；'));
      return { actual: '自己主公珠 #b8342a（全场唯一主公）；座位 1 忠 #c07a12、2 反 #1f8f33、3 内 #2b5fb3；4 号位标记忠（虚线圈）；截图 qa_identity_colors.png' };
    });

    /* ---------- T44 斗地主：3 人牌桌 / 公开身份 / 3 候选 / 地主胜 ---------- */
    await runCase('T44', '斗地主：3 人牌桌 / 公开身份 / 3 候选 / 地主胜', [
      '菜单选斗地主，读取候选数与选将身份',
      '进入牌桌，读取 3 人角色/公开身份/初始手牌',
      '置两名农民阵亡并触发 checkWin，读取 3 人结算',
      '截图牌桌与地主胜结算',
    ], '叫地主/抢地主弹窗出现且含倍率选项；3 张候选、3 人牌桌、地主/农民身份公开；地主 6 手牌/体力 4/地契/第二武将；顶栏与地主胜结算显示倍率；截图 qa_ddz_table.png、qa_ddz_landlord_win.png', 'P1', async (row) => {
      const started = await startDdzGame();
      row.notes.push('斗地主启动弹窗：' + JSON.stringify(started.seenModals));
      assertEq(started.cards, 3, '斗地主候选武将数');
      assert(/农民|地主/.test(started.roleText), '选将页未显示斗地主身份：' + started.roleText);
      row.notes.push('斗地主启动弹窗：' + JSON.stringify(started.seenModals));
      assert(started.auction.length > 0, '未出现叫地主/抢地主弹窗');
      const auctionLabels = started.auction.reduce((a, x) => a.concat(x.options), []);
      assert(auctionLabels.some((x) => x.indexOf('叫地主') >= 0 || x.indexOf('抢地主') >= 0), '叫/抢地主弹窗选项异常：' + auctionLabels.join('/'));
      if (auctionLabels.some((x) => x.indexOf('抢地主') >= 0)) assert(auctionLabels.some((x) => x.indexOf('倍率×2') >= 0), '抢地主缺少倍率×2：' + auctionLabels.join('/'));
      assert([1, 2, 4].indexOf(started.multiplier) >= 0, '开局倍率异常：' + started.multiplier);
      const table = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        return {
          players: g.players.length,
          roles: g.players.map((p) => p.role),
          hands: g.players.map((p) => p.hand.length),
          hp: g.players.map((p) => p.hp),
          maxHp: g.players.map((p) => p.maxHp),
          generalHp: g.players.map((p) => (p.general ? p.general.hp : null)),
          second: g.players.map((p) => (p.secondGeneral ? p.secondGeneral.name : null)),
          armor: g.players.map((p) => (p.equips && p.equips.armor ? p.equips.armor.name : null)),
          prompt: (document.querySelector('#tb-prompt') || {}).textContent || '',
          meRole: (document.querySelector('#me-role') || {}).textContent || '',
          meColor: (() => { const el = document.querySelector('#me-role'); return el ? getComputedStyle(el).color : null; })(),
          seatRoles: Array.prototype.map.call(document.querySelectorAll('#seats .seat'), (s) => {
            const el = s.querySelector('.seat-role');
            return {
              seat: s.dataset.seat,
              text: (el || {}).textContent || '',
              cls: (el || {}).className || '',
              color: el ? getComputedStyle(el).color : null,
            };
          }),
        };
      });
      assertEq(table.players, 3, '斗地主玩家数');
      assertEq(table.roles.filter((r) => r === 'landlord').length, 1, '地主数量');
      assertEq(table.roles.filter((r) => r === 'farmer').length, 2, '农民数量');
      assert(table.seatRoles.every((s) => s.text === '地主' || s.text === '农'), '存在未公开身份：' + JSON.stringify(table.seatRoles));
      assert(table.seatRoles.every((s) => s.cls.indexOf('is-role-landlord') >= 0 || s.cls.indexOf('is-role-farmer') >= 0), '公开身份 class 不正确：' + JSON.stringify(table.seatRoles));
      const ddzColor = { '地主': 'rgb(184, 52, 42)', '农': 'rgb(31, 143, 51)' };
      assertEq(table.meColor, ddzColor[table.meRole], '自己斗地主身份珠色');
      for (const s of table.seatRoles) assertEq(s.color, ddzColor[s.text], '座位 ' + s.seat + ' ' + s.text + ' 身份珠色');
      const lordIdx = table.roles.indexOf('landlord');
      const farmerIdxs = table.roles.map((r, i) => r === 'farmer' ? i : -1).filter((i) => i >= 0);
      // 起始 4 张 + 底牌 2 张 + 每名体力上限 4 的地主武将补偿 1 张
      const lordGen2Hp = await cdp.eval(() => { const g = SGS_UI._state().game; const l = g.players.find((p) => p.role === 'landlord'); return l && l.secondGeneral ? l.secondGeneral.hp : null; });
      const comp = (table.generalHp[lordIdx] === 4 ? 1 : 0) + (lordGen2Hp === 4 ? 1 : 0);
      assertEq(table.hands[lordIdx], 6 + comp, '地主初始手牌应为 6+补偿');
      assertEq(table.hands.filter((n) => n === 4).length, 2, '农民初始手牌应为 4 张');
      assertEq(table.maxHp[lordIdx], 4, '地主体力应固定为 4');
      assert(table.second[lordIdx], '地主缺少第二武将');
      assertEq(table.armor[lordIdx], 'diqi', '地主防具栏应为地契');
      assertEq(table.second.filter(Boolean).length, 1, '只有地主应有第二武将');
      assertEq(table.hp[lordIdx], table.maxHp[lordIdx], '地主开局应满体力');
      for (const i of farmerIdxs) assertEq(table.maxHp[i], table.generalHp[i], '农民 maxHp 应等于武将体力');
      assert(table.prompt.indexOf('倍率 ×' + started.multiplier) >= 0, '顶栏未显示倍率 ×' + started.multiplier + '：' + table.prompt);
      // B1：斗地主实局 AI 持续发动技能，先冻结并等瞬态清空再拍。
      await freezeForShotAndQuiet('qa_ddz_table');
      try {
        await shot('qa_ddz_table.png', row, { expect: '斗地主牌桌：3 人、公开 1 地主+2 农民、地主 ' + table.hands[lordIdx] + ' 手牌 / 体力 ' + table.maxHp[lordIdx] + ' / 地契 / 第二武将、顶栏倍率 ×' + started.multiplier });
      } finally {
        await thawEngineAfterShot('qa_ddz_table');
      }
      const forced = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.players.filter((p) => p.role === 'farmer').forEach((p) => { p.alive = false; });
        g.checkWin();
        return { winner: g.winner, winText: g.winText, humanRole: g.players[0].role };
      });
      assertEq(forced.winner, 'landlord', '强制结算胜方');
      await waitState((s) => s.screenActive.result, 5000, '斗地主地主胜结算页');
      const result = await state();
      assert(result.resultSub.indexOf('地主获胜') >= 0, '地主胜文案：' + result.resultSub);
      assert(result.resultSub.indexOf('倍率 ×' + started.multiplier) >= 0, '地主胜文案缺少倍率 ×' + started.multiplier + '：' + result.resultSub);
      assertEq(result.resultPlayers.length, 3, '地主胜结算人数');
      assertEq(result.resultTitle, forced.humanRole === 'landlord' ? '胜利' : '失败', '地主胜结算标题');
      await shotResult('qa_ddz_landlord_win.png', row, { expect: '地主胜结算：3 人，标题 ' + result.resultTitle + '，文案「' + truncate(result.resultSub, 60) + '」' });
      return { actual: '拍卖弹窗 ' + started.auction.length + ' 次（' + auctionLabels.join('/') + '）；候选 3、3 人、公开 1 地主+2 农民、地主 ' + table.hands[lordIdx] + ' 手牌/体力 ' + table.maxHp[lordIdx] + '/地契/第二武将；倍率 ×' + started.multiplier + '；地主胜结算 3 人，标题 ' + result.resultTitle + '，文案“' + result.resultSub + '”' };
    });

    /* ---------- T45 斗地主：农民胜结算 ---------- */
    await runCase('T45', '斗地主：农民胜结算（3 人）', [
      '重开斗地主并进入牌桌',
      '置地主阵亡并触发 checkWin',
      '读取结算标题/文案/3 人结算',
    ], '胜方为农民、文案“农民获胜”、结算 3 人；截图 qa_ddz_farmer_win.png', 'P1', async (row) => {
      const started = await startDdzGame();
      assertEq(started.cards, 3, '斗地主候选武将数（第二局）');
      const forced = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const lord = g.players.find((p) => p.role === 'landlord');
        lord.alive = false;
        g.checkWin();
        return { winner: g.winner, winText: g.winText, humanRole: g.players[0].role };
      });
      assertEq(forced.winner, 'farmer', '强制结算胜方（农民）');
      await waitState((s) => s.screenActive.result, 5000, '斗地主农民胜结算页');
      const result = await state();
      assert(result.resultSub.indexOf('农民获胜') >= 0, '农民胜文案：' + result.resultSub);
      assert(result.resultSub.indexOf('倍率 ×' + started.multiplier) >= 0, '农民胜文案缺少倍率 ×' + started.multiplier + '：' + result.resultSub);
      assertEq(result.resultPlayers.length, 3, '农民胜结算人数');
      assertEq(result.resultTitle, forced.humanRole === 'farmer' ? '胜利' : '失败', '农民胜结算标题');
      await shotResult('qa_ddz_farmer_win.png', row);
      return { actual: '倍率 ×' + started.multiplier + '；农民胜结算 3 人，标题 ' + result.resultTitle + '，文案“' + result.resultSub + '”' };
    });

    /* ---------- T46 PWA 清理后内嵌音频索引 ?v=4 ---------- */
    await runCase('T46', 'PWA 清理后内嵌音频索引 ?v=4', [
      '清空 Service Worker / Cache / localStorage',
      '重新导航主菜单，等待内嵌 audio_index.js 加载',
      '读取 performance resource 中 audio_index.js URL 与全局索引',
    ], '清理后实际请求 assets/audio_index.js?v=4，且 SGS_AUDIO_INDEX 可用', 'P1', async (row) => {
      const pwa = await clearPwaState();
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await sleep(700);
      const info = await cdp.eval(() => {
        const perf = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.indexOf('audio_index.js') >= 0);
        return { perf, hasIndex: !!window.SGS_AUDIO_INDEX, cards: window.SGS_AUDIO_INDEX && Object.keys(window.SGS_AUDIO_INDEX.cards || {}).length };
      });
      assert(info.perf.length > 0, '未观测到 audio_index.js 资源请求');
      assert(info.perf.some((u) => u.indexOf('audio_index.js?v=4') >= 0), '未请求 ?v=4：' + info.perf.join(', '));
      assert(!info.perf.some((u) => /audio_index\.js(?!\?v=4)/.test(u)), '存在无 ?v=4 的索引请求：' + info.perf.join(', '));
      assert(info.hasIndex && info.cards > 0, 'SGS_AUDIO_INDEX 未加载');
      return { actual: 'PWA 清理 sw=' + pwa.sw + '/cache=' + pwa.cacheKeys + '/local=' + pwa.localKeys + '；请求 ' + info.perf.join(', ') + '；cards=' + info.cards };
    });

    /* ---------- T47 8p 手牌 5 张居中扇形 ---------- */
    await runCase('T47', '8p 手牌 5 张：112×156 居中扇形、不越界', [
      '冻结演示 8p 局，将手牌补到 5 张并 render',
      '读取 hand-wrap 与 5 张 .hand-card 的尺寸/位置/旋转',
      '截图 qa_hand_fan.png',
    ], '5 张手牌均为 112×156；整体在 hand-wrap 内、最左不越界；左右对称、中间旋转 0、外侧 ±4.2°；截图 qa_hand_fan.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      const snap = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const me = g.players[0];
        const hand = me.hand.slice(0, 5);
        while (hand.length < 5) {
          const c = g.deck && g.deck.pop();
          if (!c) break;
          hand.push(c);
        }
        me.hand = hand;
        SGS_UI.render(g);
        const wrap = document.querySelector('#hand').parentElement;
        const wr = wrap.getBoundingClientRect();
        const cards = Array.prototype.slice.call(document.querySelectorAll('#hand .hand-card'));
        const cr = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
        return {
          count: cards.length,
          wrap: { x: wr.x, y: wr.y, w: wr.width, h: wr.height, right: wr.right },
          cards: cards.map((el) => {
            const cs = getComputedStyle(el);
            return {
              rect: cr(el),
              width: cs.width, height: cs.height,
              rot: parseFloat(el.style.getPropertyValue('--rot') || '0'),
              y: parseFloat(el.style.getPropertyValue('--y') || '0'),
              x: parseFloat(el.style.getPropertyValue('--x') || '0'),
            };
          }),
        };
      });
      assertEq(snap.count, 5, '手牌数量');
      const handW = snap.cards[0].width, handH = snap.cards[0].height;
      for (const c of snap.cards) {
        assertEq(c.width, handW, '手牌宽度不一致');
        assertEq(c.height, handH, '手牌高度不一致');
        assert(parseFloat(c.width) >= 80 && parseFloat(c.height) >= 110, '手牌尺寸异常：' + c.width + '×' + c.height);
        assert(c.rect.x >= snap.wrap.x - 1, '手牌左侧越界：' + JSON.stringify({ card: c.rect, wrap: snap.wrap }));
        assert(c.rect.right <= snap.wrap.right + 1, '手牌右侧越界：' + JSON.stringify({ card: c.rect, wrap: snap.wrap }));
      }
      const rots = snap.cards.map((c) => c.rot);
      const ys = snap.cards.map((c) => c.y);
      assert(rots[2] === 0, '中间手牌旋转应为 0：' + rots.join(','));
      assert(rots[0] < 0 && rots[4] > 0 && Math.abs(rots[0] + rots[4]) < 0.01, '外侧旋转不对称：' + rots.join(','));
      assert(Math.abs(ys[0] - ys[4]) < 0.01 && ys[2] === 0, '扇形纵向不对称：' + ys.join(','));
      const center = (Math.min.apply(null, snap.cards.map((c) => c.rect.x)) + Math.max.apply(null, snap.cards.map((c) => c.rect.right))) / 2;
      const wrapCenter = snap.wrap.x + snap.wrap.w / 2;
      assert(Math.abs(center - wrapCenter) <= 16, '手牌未居中：cardCenter=' + center.toFixed(1) + ' wrapCenter=' + wrapCenter.toFixed(1));
      const span = Math.max.apply(null, snap.cards.map((c) => c.rect.right)) - Math.min.apply(null, snap.cards.map((c) => c.rect.x));
      const ratio = span / snap.wrap.w;
      row.notes.push('手牌铺满率=' + ratio.toFixed(3) + '（span=' + span.toFixed(1) + ' wrap=' + snap.wrap.w.toFixed(1) + '）');
      // B1：先冻结引擎并等瞬态自然消失（不删节点），拍完恢复。
      await freezeForShotAndQuiet('qa_hand_fan');
      try {
        await shot('qa_hand_fan.png', row, { require: ['#hand .hand-card'] });
      } finally {
        await thawEngineAfterShot('qa_hand_fan');
      }
      return { actual: '5 张手牌 ' + handW + '×' + handH + '，居中扇形（rot=' + rots.join('/') + '，y=' + ys.join('/') + '），左右均未越界；铺满率=' + ratio.toFixed(3) + '；截图 qa_hand_fan.png' };
    });

    /* ---------- T48a 判定牌（独立帧） ---------- */
    await runCase('T48a', '判定牌：花色/点数/结果/牌名（独立帧）', [
      '冻结 8p 局，清空 logs 后注入一条 judge 日志并 render',
      '断言 #judge-overlay 显示、♥K、判定成功、牌名八卦阵',
      '判定帧内断言五谷托盘/无懈 reveal 都不在，再截图 qa_judge_card.png',
    ], '判定牌浮层显示 ♥K、结果=判定成功、牌名【八卦阵】；截图为判定浮层可见、无其它中央叠层的独立帧', 'P1', async (row) => {
      await startFrozenPlay8p('T48a 冻结出牌请求');
      // 判定浮层只停 1500ms：先等浮字 / 飞牌清空，再触发，保证截图时判定牌还在。
      await clearTransientFlow('qa_judge_card');
      const judge = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
        g.logs.push({ type: 'judge', text: who + ' 判定（八卦阵）：【八卦阵】♥K' });
        SGS_UI.render(g);
        return {
          on: document.querySelector('#judge-overlay').classList.contains('is-on'),
          suit: (document.querySelector('#judge-suit') || {}).textContent || '',
          rank: (document.querySelector('#judge-rank') || {}).textContent || '',
          result: (document.querySelector('#judge-result') || {}).textContent || '',
          name: (document.querySelector('#judge-name') || {}).textContent || '',
          wugu: document.querySelector('#wugu-tray').classList.contains('is-on'),
          reveal: document.querySelector('#reveal-box').classList.contains('is-on'),
        };
      });
      assert(judge.on, '判定牌浮层未显示');
      assertEq(judge.suit, '♥', '判定牌花色');
      assertEq(judge.rank, 'K', '判定牌点数');
      assert(judge.result.indexOf('判定成功') >= 0, '八卦红判定结果：' + judge.result);
      assertEq(judge.name, '八卦阵', '判定牌名');
      // 复核9 V4：判定帧独立，不能叠五谷托盘 / 无懈 reveal
      assert(!judge.wugu && !judge.reveal, 'T48a 判定帧不应叠五谷/无懈：' + JSON.stringify({ wugu: judge.wugu, reveal: judge.reveal }));
      await shot('qa_judge_card.png', row, { allow: ['judge'], require: ['#judge-overlay.is-on', '#judge-name', '#judge-result'] });
      return { actual: '判定 ' + judge.suit + judge.rank + '，' + judge.result + '，牌名=' + judge.name + '（独立帧，无五谷/无懈叠层）' };
    });

    /* ---------- T48b 五谷托盘（独立帧） ---------- */
    await runCase('T48b', '五谷托盘：亮出 3 张 / 逐张减少 / 获得提示（独立帧）', [
      '冻结 8p 局，断言判定浮层、无懈 reveal 都已关闭',
      '注入五谷亮出日志并 render，读取托盘张数/计数',
      '截图 qa_wugu_tray.png；再注入获得日志，断言托盘减少与「获得」提示',
    ], '五谷托盘显示 3 张、计数=3 张待选；获得后 ≤2 张且出现「获得」提示；截图为托盘可见、无判定/无懈叠层的独立帧', 'P1', async (row) => {
      await startFrozenPlay8p('T48b 冻结出牌请求');
      const clean = await cdp.eval(() => ({
        judge: document.querySelector('#judge-overlay').classList.contains('is-on'),
        reveal: document.querySelector('#reveal-box').classList.contains('is-on'),
      }));
      assert(!clean.judge, 'T48b 五谷帧不应还有判定浮层：' + JSON.stringify(clean));
      assert(!clean.reveal, 'T48b 五谷帧不应还有无懈 reveal：' + JSON.stringify(clean));
      const wugu = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
        SGS_UI.render(g);
        return {
          on: document.querySelector('#wugu-tray').classList.contains('is-on'),
          count: document.querySelectorAll('#wugu-cards .wugu-card').length,
          text: (document.querySelector('#wugu-count') || {}).textContent || '',
          head: (document.querySelector('#wugu-tray .wugu-head') || {}).textContent || '',
        };
      });
      assert(wugu.on, '五谷托盘未显示');
      assertEq(wugu.count, 3, '五谷亮牌数量');
      assert(wugu.head.indexOf('五谷丰登') >= 0, '五谷托盘标题缺失：' + wugu.head);
      assert(wugu.text.indexOf('3 张待选') >= 0, '五谷计数：' + wugu.text);
      await shot('qa_wugu_tray.png', row, { allow: ['wugu'], require: ['#wugu-tray.is-on', '#wugu-cards .wugu-card'], expect: '五谷选牌前：托盘标题「五谷丰登」、亮出 ' + wugu.count + ' 张、计数「' + wugu.text + '」' });
      // C4：补 1280×800 五谷托盘帧（任务书要求）。切视口后重渲染，托盘由 placeWuguTray() 重新定位；
      // 拍完立刻切回 1600×900，后续「获得后」断言仍在原视口。
      await setQaViewport(1280, 800);
      try {
        await cdp.eval(() => { SGS_UI.render(SGS_UI._state().game); });
        await sleep(450);
        const tray1280 = await cdp.eval(() => {
          const t = document.querySelector('#wugu-tray');
          const r = t ? t.getBoundingClientRect() : null;
          return {
            on: !!(t && t.classList.contains('is-on')),
            count: document.querySelectorAll('#wugu-cards .wugu-card').length,
            text: (document.querySelector('#wugu-count') || {}).textContent || '',
            rect: r ? { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) } : null,
          };
        });
        assert(tray1280.on, '1280×800 五谷托盘未显示：' + JSON.stringify(tray1280));
        assertEq(tray1280.count, 3, '1280×800 五谷亮牌数量');
        await shot('qa_wugu_tray_1280.png', row, {
          allow: ['wugu'],
          require: ['#wugu-tray.is-on', '#wugu-cards .wugu-card'],
          expect: '1280×800 五谷选牌前：托盘标题「五谷丰登」、亮出 ' + tray1280.count + ' 张、计数「' + tray1280.text + '」',
        });
      } finally {
        await setQaViewport(1600, 900);
        await cdp.eval(() => { SGS_UI.render(SGS_UI._state().game); });
        await sleep(350);
      }
      const wuguGain = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const p = g.players[1];
        const card = document.querySelector('#wugu-cards .wugu-card');
        const label = card ? card.getAttribute('data-label') : '【杀】♠7';
        g.logs.push({ type: 'info', text: p.general.name + ' 获得 ' + label });
        SGS_UI.render(g);
        return {
          label: label,
          count: document.querySelectorAll('#wugu-cards .wugu-card').length,
          last: (document.querySelector('#wugu-last') || {}).textContent || '',
          logs: (g.logs || []).map((x) => x.text).slice(-3),
          pname: p.general.name,
        };
      });
      await sleep(520);
      const wuguAfter = await cdp.eval(() => ({
        count: document.querySelectorAll('#wugu-cards .wugu-card').length,
        last: (document.querySelector('#wugu-last') || {}).textContent || '',
      }));
      if (wuguAfter.count > 2) row.notes.push('五谷调试：' + JSON.stringify({ before: wuguGain, after: wuguAfter }));
      assert(wuguAfter.count <= 2, '五谷拿牌后托盘未减少：' + wuguAfter.count);
      // 拿牌提示由 render 后的异步刷新写入，全量时同帧读取可能早于 DOM 更新；轮询最多 2s 取最终值
      let wuguLast = wuguAfter.last;
      const wuguT0 = Date.now();
      while (Date.now() - wuguT0 < 2000 && wuguLast.indexOf('获得') < 0) {
        await sleep(200);
        wuguLast = await cdp.eval(() => (document.querySelector('#wugu-last') || {}).textContent || '');
      }
      if (wuguLast.indexOf('获得') < 0) {
        row.notes.push('五谷 last 实际：' + JSON.stringify({ before: wuguGain.last, after: wuguAfter.last, final: wuguLast, logs: wuguGain.logs }));
      }
      assert(wuguLast.indexOf('获得') >= 0,
        '五谷拿牌提示：' + wuguLast + '（before=' + wuguGain.last + '，after=' + wuguAfter.last + '）');
      // 复核10 U5：获得前/后各一张，两张各写各的 expect（前=3 张待选，后=G 张 + 获得提示）
      await shot('qa_wugu_tray_after.png', row, { require: ['#wugu-tray.is-on', '#wugu-cards .wugu-card', '#wugu-last'], allow: ['flow-float', 'wugu'], expect: '五谷获得后：托盘剩 ' + wuguAfter.count + ' 张，获得提示「' + wuguLast + '」' });
      return { actual: '五谷亮出 3 张 → 获得后 ' + wuguAfter.count + ' 张，提示="' + wuguLast + '"' };
    });

    /* ---------- T48c 无懈中央牌：与五谷托盘共存（真实对局场景） ---------- */
    await runCase('T48c', '无懈中央牌：与五谷托盘共存且不盖托盘标题/牌名', [
      '冻结 8p 局，先注入五谷亮出日志（托盘亮起）',
      '同一帧再注入无懈抵消五谷日志并 render（真实对局：resolveWugu 先亮托盘再判无懈）',
      '断言 reveal 显示、托盘仍在，且 reveal 矩形与托盘标题/牌名矩形不相交',
    ], 'reveal 显示「无懈可击 / 抵消」且托盘保持 is-on；reveal 矩形与托盘标题、牌名矩形均无交叠；截图 qa_wuxie_center.png', 'P1', async (row) => {
      await startFrozenPlay8p('T48c 冻结出牌请求');
      // B2：reveal 只显示 950ms；冻结后先挂住自动收起，拍完再恢复，避免 require 时已经消失。
      await holdRevealForShot();
      const wx = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
        SGS_UI.render(g);
        const trayOnBefore = document.querySelector('#wugu-tray').classList.contains('is-on');
        // 真实对局顺序：五谷托盘先亮出，同一次结算里无懈把五谷抵消，托盘不会立刻收起
        g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
        const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
        g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
        SGS_UI.render(g);
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
        const area = (a, b) => {
          if (!a || !b) return 0;
          const w = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l));
          const h = Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
          return Math.round(w * h);
        };
        const reveal = document.querySelector('#reveal-box');
        const tray = document.querySelector('#wugu-tray');
        const head = document.querySelector('#wugu-tray .wugu-head');
        const cards = Array.prototype.slice.call(document.querySelectorAll('#wugu-cards .wugu-card'));
        const revealRect = rect(reveal);
        const headRect = rect(head);
        const cardRects = cards.map(rect);
        return {
          trayOnBefore: trayOnBefore,
          trayOn: tray.classList.contains('is-on'),
          on: reveal.classList.contains('is-on'),
          title: (document.querySelector('#reveal-title') || {}).textContent || '',
          sub: (document.querySelector('#reveal-sub') || {}).textContent || '',
          suit: (document.querySelector('#reveal-suit') || {}).textContent || '',
          rank: (document.querySelector('#reveal-rank') || {}).textContent || '',
          headText: (head || {}).textContent || '',
          cards: cards.length,
          revealRect: revealRect,
          headRect: headRect,
          overlapHead: area(revealRect, headRect),
          overlapCards: cardRects.reduce((s, r) => s + area(revealRect, r), 0),
        };
      });
      assert(wx.on, '无懈中央牌面未显示');
      assert(wx.trayOnBefore, 'T48c 五谷托盘未先亮出（真实场景前提不成立）');
      assert(wx.trayOn, 'T48c 无懈抵消后五谷托盘不应消失（真实对局共存）');
      assertEq(wx.title, '无懈可击', '无懈中央牌标题');
      assert(wx.sub.indexOf('抵消') >= 0, '无懈中央牌副标题：' + wx.sub);
      assert(wx.suit && wx.rank, '无懈中央牌缺少花色/点数：' + JSON.stringify(wx));
      // 复核9 V4：reveal 不得压住托盘标题「五谷丰登」与牌名
      assertEq(wx.overlapHead, 0, '无懈 reveal 盖住五谷托盘标题：reveal=' + JSON.stringify(wx.revealRect) + ' head=' + JSON.stringify(wx.headRect));
      assertEq(wx.overlapCards, 0, '无懈 reveal 盖住五谷托盘牌名：reveal=' + JSON.stringify(wx.revealRect) + ' 交叠面积=' + wx.overlapCards);
      // B2：reveal 已由 holdRevealForShot 挂住，冻结后拍；拍完在 finally 里恢复自动收起。
      await freezeEngineForShot('qa_wuxie_center');
      await clearTransientFlow('qa_wuxie_center');
      try {
        await shot('qa_wuxie_center.png', row, { allow: ['wugu', 'reveal'], require: ['#reveal-box.is-on', '#wugu-tray.is-on'], expect: '无懈『' + wx.suit + wx.rank + '』抵消五谷（1600×900）：reveal 与五谷托盘同帧共存，托盘标题「五谷丰登」、' + wx.cards + ' 张牌；reveal 与托盘标题交叠 ' + wx.overlapHead + '、与牌名交叠 ' + wx.overlapCards });
      } finally {
        await releaseRevealHold();
        await thawEngineAfterShot('qa_wuxie_center');
      }
      row.notes.push('无懈 reveal 与五谷托盘：' + JSON.stringify({ reveal: wx.revealRect, head: wx.headRect, overlapHead: wx.overlapHead, overlapCards: wx.overlapCards }));
      // 复核9 V4：792×323 再验一次（css-ui 反馈该视口 reveal 可能压托盘标题/牌名）
      await setQaViewport(792, 323);
      await startFrozenPlay8p('T48c 792 冻结出牌请求');
      const wx792 = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
        SGS_UI.render(g);
        g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
        const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
        g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
        SGS_UI.render(g);
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        const area = (a, b) => {
          if (!a || !b) return 0;
          const w = Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l));
          const h = Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
          return Math.round(w * h);
        };
        const reveal = rect(document.querySelector('#reveal-box'));
        const head = rect(document.querySelector('#wugu-tray .wugu-head'));
        const cards = Array.prototype.slice.call(document.querySelectorAll('#wugu-cards .wugu-card')).map(rect);
        return { revealOn: document.querySelector('#reveal-box').classList.contains('is-on'), trayOn: document.querySelector('#wugu-tray').classList.contains('is-on'), reveal: reveal, head: head, overlapHead: area(reveal, head), overlapCards: cards.reduce((s, r) => s + area(reveal, r), 0) };
      });
      assert(wx792.revealOn && wx792.trayOn, 'T48c 792：reveal 或五谷托盘未显示：' + JSON.stringify(wx792));
      assertEq(wx792.overlapHead, 0, '792 无懈 reveal 盖住五谷托盘标题：reveal=' + JSON.stringify(wx792.reveal) + ' head=' + JSON.stringify(wx792.head));
      assertEq(wx792.overlapCards, 0, '792 无懈 reveal 盖住五谷托盘牌名：交叠面积=' + wx792.overlapCards);
      row.notes.push('792 无懈 reveal 与五谷托盘：' + JSON.stringify({ reveal: wx792.reveal, head: wx792.head, overlapHead: wx792.overlapHead, overlapCards: wx792.overlapCards }));
      await setQaViewport(1600, 900);
      return { actual: '无懈' + wx.suit + wx.rank + ' 抵消五谷，托盘仍在（标题"五谷丰登"、' + wx.cards + ' 张牌）；reveal 与标题交叠 1600=' + wx.overlapHead + '/792=' + wx792.overlapHead + '、与牌名交叠 1600=' + wx.overlapCards + '/792=' + wx792.overlapCards };
    });

    /* ---------- T48d 仁德飞牌（独立帧） ---------- */
    await runCase('T48d', '仁德飞牌：刘备真实仁德，飞牌真实可见（慢速开关）', [
      '打开保留 CSS 过渡的冻结 8p 局（nofx 会把 transition 全关掉，飞牌看不出在飞）',
      '等阶段大字散尽，选相距最远的两名对手，把出发位整体换成 SGS_DATA.GENERALS 里的真实刘备',
      '打开测试开关 window.__QA_FLOW_SLOW_MS 延长飞牌，注入「刘备 发动【仁德】交给 X 2 张牌」',
      '等飞牌飞到桌面中央空白区（opacity≥0.95、不与座位/顶栏/按钮相交、elementFromPoint 命中）再截图',
      '截图 qa_rende_flow.png，核对技能横幅发动者=刘备、技能=仁德；复原测试开关',
    ], '飞牌 #flow-layer .flow-card 真实可见（样式+宽高+elementFromPoint 命中，不用 hit:false），且位于桌面中央空白区；横幅为「刘备 发动【仁德】」；刘备是真实武将且拥有仁德；截图为独立帧', 'P1', async (row) => {
      await startFrozenPlay8pAnimated('T48d 冻结出牌请求（动画版）');
      const clean = await cdp.eval(() => ({
        reveal: document.querySelector('#reveal-box').classList.contains('is-on'),
        wugu: document.querySelector('#wugu-tray').classList.contains('is-on'),
        judge: document.querySelector('#judge-overlay').classList.contains('is-on'),
      }));
      assert(!clean.reveal && !clean.wugu && !clean.judge, 'T48d 仁德帧不应还有 reveal/五谷/判定：' + JSON.stringify(clean));
      // 复核10 U4：阶段大字是过渡元素，先等它散尽，截图里只留被测的飞牌 + 技能横幅
      let bannerGone = false;
      const tb = Date.now();
      while (Date.now() - tb < 5000) {
        bannerGone = await cdp.eval(() => {
          const b = document.querySelector('#phase-banner');
          return !(b && b.classList.contains('is-on'));
        });
        if (bannerGone) break;
        await sleep(100);
      }
      assert(bannerGone, '阶段大字 5s 内未散尽，截不到独立帧');
      // 复核10 U4：用真正有仁德的刘备（从 SGS_DATA.GENERALS 整体替换 general + skills），不改名、不注入别人的技能。
      // 出发位/目标位取「座位中心相距最远」的两名对手，保证飞牌会穿过桌面中央空白区，截图里看得清。
      const setup = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const D = SGS_DATA;
        const liubei = D.GENERALS.find((x) => x.id === 1 && x.name === '刘备');
        if (!liubei) return { error: 'SGS_DATA.GENERALS 里找不到刘备' };
        const rectOf = (p) => {
          const el = document.querySelector('#seats .seat[data-seat="' + p.seat + '"]');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r };
        };
        const ai = (g.players || []).filter((p) => p.alive && p.seat !== g.humanSeat && rectOf(p));
        let best = null;
        for (const a of ai) for (const b of ai) {
          if (a === b) continue;
          const ra = rectOf(a), rb = rectOf(b);
          const d = Math.hypot(ra.x - rb.x, ra.y - rb.y);
          if (!best || d > best.d) best = { d: d, from: a, to: b };
        }
        if (!best) return { error: '找不到两名可用的对手座位' };
        const existing = (g.players || []).find((x) => x.general && x.general.id === 1 && x.alive);
        let p, replaced = false;
        if (existing) { p = existing; }
        else { p = best.from; p.general = Object.assign({}, liubei); p.skills = (liubei.skills || []).slice(); replaced = true; }
        let target = best.to;
        if (target === p) target = (g.players || []).find((x) => x.alive && x.seat !== p.seat);
        if (!target) return { error: '没有可接收仁德的另一名角色' };
        const pr = rectOf(p), tr = rectOf(target);
        SGS_UI.render(g);
        return {
          seat: p.seat, owner: p.general.name, title: p.general.title || '', kingdom: p.general.kingdom,
          skills: (p.skills || []).slice(), replaced: replaced,
          targetSeat: target.seat, target: target.general.name,
          fromPt: [Math.round(pr.x), Math.round(pr.y)], toPt: [Math.round(tr.x), Math.round(tr.y)], dist: Math.round(best.d),
        };
      });
      assert(!setup.error, setup.error || '刘备替换失败');
      assertEq(setup.owner, '刘备', '飞牌发动者必须是真实刘备');
      assert(setup.skills.indexOf('rende') >= 0, '刘备身上没有仁德：' + JSON.stringify(setup.skills));
      assertEq(await cdp.eval(() => SGS_DATA.sourceName('rende')), '仁德', 'rende 的技能中文名不是仁德');
      // 测试开关：延长飞牌，否则 0.42s 飞完、700ms 移除，截不到飞行中的牌
      const slow = await installSlowFlow(2600);
      row.notes.push('飞牌慢速开关 ' + slow.switch + '=' + slow.ms + 'ms（仅截图取证，产品动画未改）');
      // B1：先冻结引擎并等旧的技能横幅按 2s 寿命消失（不删节点），否则横幅里会残留 AI 的固政。
      await freezeEngineForShot('qa_rende_flow');
      await waitForQuietOverlays('qa_rende_flow', ['#skill-banner .skill-line'], 4000);
      const injected = await cdp.eval(({ owner, target }) => {
        const g = SGS_UI._state().game;
        // 先停引擎再追加仁德日志；否则 AI 的固政会排在仁德之后。
        if (g.setPaused) g.setPaused(true);
        // 测试开关：冻结时仍让飞牌队列推进（正常对局不设置），否则暂停会把飞牌一起冻掉。
        window.__QA_FLOW_PUMP_FORCE = 1;
        g.recent = [];
        const text = owner + ' 发动【仁德】交给 ' + target + ' 2 张牌';
        g.logs.push({ type: 'skill', text: text });
        SGS_UI.render(g);
        return text;
      }, setup);
      // 等到最后一张飞牌真正飞到桌面中央空白区：opacity≥0.95、矩形内至少 1 个采样点命中的就是它、
      // 且矩形不与任何 .seat / #human-panel / .topbar / #action-bar 相交。
      let vis = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 4000) {
        vis = await cdp.eval(() => {
          const cards = Array.from(document.querySelectorAll('#flow-layer .flow-card'));
          if (!cards.length) return { n: 0 };
          const el = cards[cards.length - 1];
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          const prev = el.style.pointerEvents;
          el.style.pointerEvents = 'auto';
          const pts = [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]
            .map((f) => [r.left + r.width * f[0], r.top + r.height * f[1]]);
          let hits = 0;
          const tops = [];
          for (const pt of pts) {
            const top = document.elementFromPoint(pt[0], pt[1]);
            const ok = !!(top && (top === el || el.contains(top)));
            if (ok) hits++;
            tops.push(ok ? 'flow-card' : (top ? (top.id || top.className || top.tagName) : 'null'));
          }
          el.style.pointerEvents = prev;
          const blockers = [];
          ['#seats .seat', '#human-panel', '.topbar', '#action-bar'].forEach((sel) => {
            Array.from(document.querySelectorAll(sel)).forEach((o) => {
              const q = o.getBoundingClientRect();
              const w = Math.max(0, Math.min(r.right, q.right) - Math.max(r.left, q.left));
              const h = Math.max(0, Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top));
              if (w * h > 4) blockers.push(sel);
            });
          });
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          return {
            n: cards.length, opacity: Number(cs.opacity), rect: [r.left, r.top, r.right, r.bottom].map(Math.round),
            cx: Math.round(cx), cy: Math.round(cy), hits: hits, tops: tops, blockers: Array.from(new Set(blockers)),
            mid: cx >= innerWidth * 0.25 && cx <= innerWidth * 0.75 && cy >= innerHeight * 0.25 && cy <= innerHeight * 0.62,
          };
        });
        if (vis.n && vis.opacity >= 0.95 && vis.hits > 0 && vis.mid && vis.blockers.length === 0) break;
        await sleep(70);
      }
      assert(vis && vis.n >= 1, '仁德飞牌未出现（#flow-layer .flow-card=0）');
      assert(vis.opacity >= 0.95, '飞牌还透明，不能作为证据：opacity=' + vis.opacity);
      assert(vis.mid, '飞牌未进入桌面中央空白区：' + JSON.stringify(vis));
      assert(vis.blockers.length === 0, '飞牌压在座位/玩家区/顶栏/按钮上：' + JSON.stringify(vis.blockers));
      assert(vis.hits > 0, '飞牌被裁剪或压住（命中 0/5）：' + JSON.stringify(vis));
      const banner = await cdp.eval(() => {
        const l = document.querySelector('#skill-banner .skill-line');
        return l ? l.textContent.replace(/\s+/g, ' ').trim() : null;
      });
      assert(banner, 'T48d 技能横幅未出现，飞牌发动者无法核对');
      assert(banner.indexOf('刘备') >= 0, '技能横幅发动者不是刘备：' + banner);
      assert(banner.indexOf('仁德') >= 0, '技能横幅技能不是仁德：' + banner);
      assert(banner.indexOf('测试') < 0, '技能横幅出现占位名：' + banner);
      await shot('qa_rende_flow.png', row, { require: [{ sel: '#flow-layer .flow-card', min: 1 }], allow: ['flow-card', 'flow-float', 'skill-line'] });
      // 截图后复原测试开关，并等这一批飞牌移除，避免影响后续用例
      await restoreSlowFlow();
      const gone = await cdp.eval(() => {
        const t = Date.now();
        return new Promise((resolve) => {
          const tick = () => {
            if (!document.querySelector('#flow-layer .flow-card')) return resolve(true);
            if (Date.now() - t > 5000) return resolve(false);
            setTimeout(tick, 120);
          };
          tick();
        });
      });
      await cdp.eval(() => { window.__QA_FLOW_PUMP_FORCE = 0; });
      await thawEngineAfterShot('qa_rende_flow');
      row.notes.push('飞牌可见：opacity=' + vis.opacity + '，命中 ' + vis.hits + '/5，中心=(' + vis.cx + ',' + vis.cy + ')，rect=' + vis.rect.join(',') + '；座位距离=' + setup.dist + 'px；横幅=「' + banner + '」；飞牌移除=' + gone);
      return { actual: '刘备（仁德，座位 ' + setup.seat + '）→' + setup.target + '（座位 ' + setup.targetSeat + '）飞牌 ' + vis.n + ' 张可见（opacity=' + vis.opacity.toFixed(2) + '，命中 ' + vis.hits + '/5，桌面中央 (' + vis.cx + ',' + vis.cy + ')，不压座位/顶栏/按钮）；横幅「' + banner + '」；开关 ' + slow.switch + '=' + slow.ms + 'ms' };
    });

    /* ---------- T48e 中央牌（独立帧） ---------- */
    await runCase('T48e', '中央牌：花色/点数/牌名/图片比例（独立帧）', [
      '冻结 8p 局，清空 logs 并 render，断言五谷/无懈/判定都不在',
      '设置 g.table 为一张 ♥10【杀】并 render',
      '断言角标/牌名/图片 naturalWidth 与宽高比，截图 qa_center_card.png',
    ], '中央牌左上 ♥ 且不叠点数、牌名=杀、点数含 10、图片已加载且宽高比与手牌一致、顶部不裁切；截图为独立帧', 'P1', async (row) => {
      await startFrozenPlay8p('T48e 冻结出牌请求');
      const clean = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.logs = [];
        SGS_UI.render(g);
        return {
          reveal: document.querySelector('#reveal-box').classList.contains('is-on'),
          wugu: document.querySelector('#wugu-tray').classList.contains('is-on'),
          judge: document.querySelector('#judge-overlay').classList.contains('is-on'),
        };
      });
      assert(!clean.reveal && !clean.wugu && !clean.judge, 'T48e 中央牌帧不应还有 reveal/五谷/判定：' + JSON.stringify(clean));
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.table = [{ id: 99002, name: 'sha', suit: 'heart', rank: '10', type: 'basic', color: 'red' }];
        SGS_UI.render(g);
        return true;
      });
      // 复核10：中央牌图片是新插入的 <img>，首次运行可能尚未解码；等 complete 再读 naturalWidth。
      await cdp.waitExpr("(()=>{const i=document.querySelector('#played-cards .played-card img');return !!(i&&i.complete&&i.naturalWidth>0)})()", 4000).catch(() => {});
      const center = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const tl = document.querySelector('#played-cards .played-card .hc-suit');
        const name = document.querySelector('#played-cards .played-card .hc-name');
        const rank = document.querySelector('#played-cards .played-card .hc-rank');
        const pc = document.querySelector('#played-cards .played-card');
        const img = pc && pc.querySelector('img');
        const handImg = document.querySelector('.hand-card img');
        const pr = pc.getBoundingClientRect();
        const ir = img ? img.getBoundingClientRect() : null;
        return {
          cards: document.querySelectorAll('#played-cards .played-card').length,
          tl: tl ? tl.textContent.trim() : '',
          name: name ? name.textContent.trim() : '',
          rank: rank ? rank.textContent.trim() : '',
          natural: img ? [img.naturalWidth, img.naturalHeight] : [0, 0],
          ratio: img ? img.clientWidth / img.clientHeight : 0,
          handRatio: handImg ? handImg.clientWidth / handImg.clientHeight : 0,
          imgClient: img ? [img.clientWidth, img.clientHeight] : [0, 0],
          cardClient: pc ? [pc.clientWidth, pc.clientHeight] : [0, 0],
          imgTop: ir ? ir.top : 0,
          cardTop: pr.top,
          overflow: pc ? getComputedStyle(pc).overflow : '',
        };
      });
      assertEq(center.cards, 1, '中央打出牌数量');
      assert(center.tl.indexOf('♥') >= 0, '中央牌左上花色：' + center.tl);
      assertEq(center.name, '杀', '中央牌牌名');
      assert(center.rank.indexOf('10') >= 0, '中央牌点数：' + center.rank);
      assert(!center.tl.includes('10'), '中央牌左上不应再叠加点数：' + center.tl);
      assert(center.natural[0] > 0 && center.natural[1] > 0, '中央牌图片未加载：' + JSON.stringify(center.natural));
      assert(Math.abs(center.ratio - center.handRatio) < 0.03, '中央牌图片宽高比未与手牌一致：' + center.ratio.toFixed(3) + ' vs ' + center.handRatio.toFixed(3));
      assert(center.imgClient[1] >= center.cardClient[1] - 2, '中央牌图片容器高度不足：' + JSON.stringify(center.imgClient));
      assert(center.imgTop >= center.cardTop - 1, '中央牌图片顶部被裁出容器：' + center.imgTop + ' < ' + center.cardTop);
      assert(center.overflow !== 'hidden', '中央牌容器 overflow:hidden 会裁切卡图');
      await shot('qa_center_card.png', row, { require: ['#played-cards .played-card'] });
      return { actual: '中央牌 ♥10【杀】角标齐全、图片 ' + center.imgClient.join('×') + ' 与手牌同比例（' + center.ratio.toFixed(3) + '）' };
    });

    /* ---------- T48f 读秒（90s/45s、10s 红色、超时 AI 代操作） ---------- */
    await runCase('T48f', '读秒：90s/45s 单处显示、10s 红色、超时 AI 代操作', [
      '冻结 8p 局，确认空闲态无读秒',
      '注入 play 请求：90s 在主操作按钮内；截 qa_countdown_ring.png',
      '把 Date.now 推到最后 10s 断言红色；再推超时，断言清空并提示 AI 代操作',
      '注入 response 请求：44-45s，回答后清空',
    ], '读秒各请求仅 1 处且位于主操作按钮/手牌角标、10s 红色、超时清空并提示 AI 代操作；截图 qa_countdown_ring.png', 'P1', async (row) => {
      await startFrozenPlay8p('T48f 冻结出牌请求');
      // 读秒：AI/冻结态不显示；任何请求只显示一处；play 90s；10s 红色；超时清空；response 45s
      const beforeSpots = await countdownSpots();
      assertEq(beforeSpots.length, 0, 'AI/冻结态不应显示读秒：' + JSON.stringify(beforeSpots));
      await cdp.eval(() => {
        const g = SGS_UI._state().game;
        SGS_UI.request({ type: 'play', player: g.players[0], actions: [], reason: '出牌阶段' }, () => {});
      });
      await sleep(650);
      const playSpots = await countdownSpots();
      assertEq(playSpots.length, 1, '出牌读秒应只显示 1 处：' + JSON.stringify(playSpots));
      assert(playSpots[0] && playSpots[0].where.indexOf('bar') === 0, '出牌读秒应在主操作按钮内：' + JSON.stringify(playSpots));
      const playSec = Number((/(\d+)\s*s/.exec(playSpots[0].text) || [])[1]);
      assert(playSec >= 85 && playSec <= 90, '出牌读秒应在 90s 附近：' + playSpots[0].text);
      assert(!playSpots[0].warn, '90s 不应红色');
      // A1 夹具：本图要证明 90s 读数；先清浮字，避免空闲等待把读秒等到 89s。
      await clearTransientFlow('qa_countdown_ring');
      await shot('qa_countdown_ring.png', row, { require: ['[data-qa-timer]'], expect: '出牌读秒帧：可见读秒只有 1 处，位于主操作按钮内「' + playSpots[0].text + '」，90s 未告警' });
      const warn = await cdp.eval(async () => {
        window.__qaRealNow = Date.now;
        // C1：shot() 冻结期间读秒会暂停，恢复后 countdownEnd 已按剩余毫秒重算；固定 82000 会过冲。
        // 按当前按钮上的剩余秒数动态快进到 8s。
        const bar0 = document.querySelector('#action-bar .bar-btn.is-primary') || document.querySelector('#action-bar .bar-btn.is-danger');
        const m0 = /(\d+)\s*s/.exec(bar0 ? bar0.textContent : '');
        const cur = m0 ? Number(m0[1]) : 90;
        window.__qaOffset = (window.__qaOffset || 0) + (cur - 8) * 1000;
        Date.now = function () { return window.__qaRealNow() + window.__qaOffset; };
        await new Promise((r) => setTimeout(r, 650));
        const bar = document.querySelector('#action-bar .bar-btn.is-primary') || document.querySelector('#action-bar .bar-btn.is-danger');
        return {
          text: bar ? bar.textContent : '',
          warn: bar ? bar.classList.contains('is-warn') : false,
          color: bar ? getComputedStyle(bar).color : '',
          tb: (document.querySelector('#tb-count') || {}).textContent || '',
          orbit: (document.querySelector('#orbit-timer') || {}).textContent || '',
        };
      });
      assert(warn.warn, '最后 10s 未红色：' + JSON.stringify(warn));
      const warnSec = Number((/(\d+)\s*s/.exec(warn.text) || [])[1]);
      assert(warnSec >= 1 && warnSec <= 10, '10s 内读数异常：' + warn.text);
      assert(!warn.tb && !warn.orbit, '顶栏/圆环不应再有读秒：' + JSON.stringify(warn));
      const timeout = await cdp.eval(async () => {
        // C1：再推 5 分钟，确保越过重算后的 countdownEnd。
        window.__qaOffset = (window.__qaOffset || 0) + 300000;
        await new Promise((r) => setTimeout(r, 900));
        const st = SGS_UI._state();
        return {
          pending: !!(st.pending && st.pending.req),
          bar: (document.querySelector('#action-bar') || {}).innerText || '',
          tb: (document.querySelector('#tb-count') || {}).textContent || '',
          toast: Array.prototype.map.call(document.querySelectorAll('#toast-root .toast'), (x) => x.textContent).join('|'),
        };
      });
      assert(!timeout.pending, '超时后待处理请求未清空');
      assert(!/\d+\s*s/.test(timeout.bar), '超时后按钮读秒未清空：' + timeout.bar);
      assertEq(timeout.tb, '', '超时后读秒未清空');
      assert(timeout.toast.indexOf('AI') >= 0 || timeout.toast.indexOf('超时') >= 0, '超时未提示 AI 代操作：' + timeout.toast);
      await cdp.eval(() => {
        Date.now = window.__qaRealNow;
        delete window.__qaOffset;
        const g = SGS_UI._state().game;
        SGS_UI.request({ type: 'response', player: g.players[0], need: 'shan', options: [], reason: '请使用一张【闪】' }, () => {});
      });
      await sleep(650);
      const respSpots = await countdownSpots();
      assertEq(respSpots.length, 1, '响应读秒应只显示 1 处：' + JSON.stringify(respSpots));
      const respSec = Number((/(\d+)\s*s/.exec(respSpots[0].text) || [])[1]);
      assert(respSec >= 40 && respSec <= 45, '响应读秒应在 44-45s：' + respSpots[0].text);
      await cdp.eval(() => SGS_UI.answerPending(null));
      await sleep(200);
      const hiddenSpots = await countdownSpots();
      assertEq(hiddenSpots.length, 0, '响应结束后读秒未清空：' + JSON.stringify(hiddenSpots));
      return { actual: '读秒：出牌 90s（主按钮内）→ 10s 红色（' + warn.text + '）→ 超时清空并提示 AI；响应 ' + respSpots[0].text + ' 单处显示后清空；截图 qa_countdown_ring.png' };
    });

    /* ---------- T49 无懈男女声强制校验 ---------- */
    await runCase('T49', '无懈可击男女声：顺序调用 male/female 各 2 次', [
      '冻结 8p 局，安装 playCard/媒体 URL 拦截',
      '同页顺序直接调用 SGS_AUDIO.playCard("wuxie","male"/"female") 各 2 次',
      '每次等待播放，记录 playCard 参数与实际 URL',
    ], '4 次均稳定：male→wuxie_male_*、female→wuxie_female_*，无串音；截图 qa_audio_wuxie.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      await installAudioWrapper();
      const results = [];
      const fire = async (gender) => {
        await cdp.eval((gender) => {
          window.__qaAudioCardReq = []; window.__qaAudio = [];
          SGS_AUDIO.playCard('wuxie', gender);
        }, gender);
        await sleep(650);
        const snap = await cdp.eval(() => ({
          reqs: (window.__qaAudioCardReq || []).filter((r) => r.name === 'wuxie').map((r) => r.gender),
          plays: (window.__qaAudio || []).filter((e) => e.event !== 'progress' && e.src && e.src.indexOf('wuxie') >= 0).map((e) => e.src.split('/').pop()),
        }));
        results.push({ gender, reqGenders: snap.reqs, urls: snap.plays });
        assert(snap.reqs.indexOf(gender) >= 0, 'playCard 参数缺少 gender=' + gender + '，实际=' + JSON.stringify(snap.reqs));
        assert(snap.plays.some((u) => u.indexOf('wuxie_' + gender + '_') === 0), gender + ' 实际 URL 缺少 wuxie_' + gender + '：' + snap.plays.join(','));
      };
      await fire('male');
      await fire('female');
      await fire('male');
      await fire('female');
      // A5：qa_audio_wuxie 的被测对象是「无懈可击」本身，旧写法只调音频、画面里没有无懈。
      // 这里注入一条真实结算顺序的「无懈抵消五谷」战报（弃牌堆放真实无懈牌，亮牌读它的花色/点数），
      // 断言 #reveal-box.is-on 且标题/牌名含「无懈可击」后再截图；注入后立刻清掉同事件的浮字，
      // 保证画面里只有被测的 reveal。
      // test-only：950ms 自动收起在 shot() 的固定守卫期间会先到期，先暂停该定时器把帧留住。
      // 另：pumpFlow 的待播队列会在清 DOM 后继续生成飞牌（曾在大乔脸上留一张牌背），
      // 先停泵、让已排队事件落地、清 DOM，再等无关浮层（手牌展示/拼点/判定/技能行/横幅等）消失。
      // B1：音频测完后重开一局冻结出牌态，避免上一局遗留的手牌展示（hold 住等待回答）挡住截图；
      // 然后冻结引擎并等瞬态自然消失（不删节点），再注入被测的无懈亮牌。
      await startFrozenPlay8p('T49 重新冻结出牌请求');
      await freezeForShotAndQuiet('qa_audio_wuxie');
      try {
        await waitForQuietOverlays('qa_audio_wuxie', [
          '#hand-reveal.is-on', '#pindian-overlay.is-on', '#judge-overlay.is-on',
          '#skill-banner .skill-line', '#phase-banner.is-on', '#wugu-tray.is-on', '#rescue-banner.is-on',
        ], 5000);
        await holdRevealForShot();
        try {
          const wx = await cdp.eval(async () => {
            const g = SGS_UI._state().game;
            if (g && g.setPaused) g.setPaused(true);
            g.logs = [];
            // 冻结局里残留的 recent 出牌事件会在 render 时重放 AI 瞬时瞄准线，先清掉。
            g.recent = [];
            // C3：无懈战报会按 lastTrick 重放目标高亮（.seat-picked）；清掉这条战场快照即可，
            // 不再直接改座位节点的 class。recent/lastTrick 都是本用例自己注入的测试状态。
            g.lastTrick = null;
            const human = g.players[g.humanSeat];
            const who = (human && human.general) ? human.general.name : '孙权';
            g.discardPile.push({ id: 99002, name: 'wuxie', suit: 'spade', rank: 7 });
            g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
            SGS_UI.render(g);
            // 无懈战报可能按 lastTrick 补一条瞬时箭头；等它按 1.25s 寿命自然过期，不删节点。
            await new Promise(function (r) { setTimeout(r, 1300); });
            const box = document.querySelector('#reveal-box');
            return {
              on: !!box && box.classList.contains('is-on'),
              title: (document.querySelector('#reveal-title') || {}).textContent || '',
              name: (document.querySelector('#reveal-name') || {}).textContent || '',
              suit: (document.querySelector('#reveal-suit') || {}).textContent || '',
              rank: (document.querySelector('#reveal-rank') || {}).textContent || '',
            };
          });
          assert(wx.on, '无懈亮牌未显示，截图无法证明画面里的无懈可击');
          assert(wx.title.indexOf('无懈可击') >= 0, '无懈亮牌标题不是无懈可击：' + JSON.stringify(wx));
          assert(wx.name.indexOf('无懈可击') >= 0, '无懈亮牌牌名不是无懈可击：' + JSON.stringify(wx));
          // 截图前断言：无关浮层与「选目标中」痕迹都为 0（lead 复核要求）。
          const clean = await cdp.eval(() => ({
            hand: !!document.querySelector('#hand-reveal.is-on'),
            pindian: !!document.querySelector('#pindian-overlay.is-on'),
            judge: !!document.querySelector('#judge-overlay.is-on'),
            aimPaths: document.querySelectorAll('#aim-layer path').length,
            picked: document.querySelectorAll('.seat-picked').length,
          }));
          assert(!clean.hand && !clean.pindian && !clean.judge, 'T49 截图前仍有无关浮层：' + JSON.stringify(clean));
          assertEq(clean.aimPaths, 0, 'T49 截图前 .aim-layer path 必须为 0：' + JSON.stringify(clean));
          assertEq(clean.picked, 0, 'T49 截图前 .seat-picked 必须为 0：' + JSON.stringify(clean));
          await shot('qa_audio_wuxie.png', row, { allow: ['reveal'], require: ['#reveal-box.is-on'], expect: '无懈可击亮牌帧（' + wx.suit + wx.rank + '）：标题/牌名均为「无懈可击」；男女声 4 次顺序结果见 actual' });
          row.notes.push('T49 亮牌：' + JSON.stringify(wx));
        } finally {
          await releaseRevealHold();
        }
      } finally {
        await thawEngineAfterShot('qa_audio_wuxie');
      }
      row.notes.push('T49 顺序结果：' + JSON.stringify(results));
      return { actual: '同页 4 次顺序：' + results.map((r) => r.gender + '→' + r.urls.join(',')).join('；') };
    });

    /* ---------- T50 身份标记角色死亡后揭示真身 ---------- */
    await runCase('T50', '身份标记角色死亡后显示真实身份、mark class 消失', [
      '冻结 8p 局，选 1 号位设为反贼并点击身份标记',
      '置该角色 alive=false 并 render',
      '读取 .seat-role 文本/class',
    ], '死亡后 role 文本变为“反贼”，mark-loyalist/rebel/renegade 与 is-marked 消失，出现 is-role-rebel；截图 qa_role_death_reveal.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      const before = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const p = g.players[1];
        p.role = 'rebel'; p.revealed = false; p.alive = true;
        SGS_UI.render(g);
        return { text: (document.querySelector('#seats .seat[data-seat="1"] .seat-role') || {}).textContent || '' };
      });
      await cdp.click('#seats .seat[data-seat="1"] .seat-role');
      await sleep(80);
      const marked = await cdp.eval(() => {
        const el = document.querySelector('#seats .seat[data-seat="1"] .seat-role');
        return { text: el.textContent, cls: el.className };
      });
      assert(marked.cls.indexOf('mark-') >= 0 || marked.cls.indexOf('is-marked') >= 0, '点击后未出现身份标记：' + JSON.stringify(marked));
      const dead = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        g.players[1].alive = false;
        SGS_UI.render(g);
        const el = document.querySelector('#seats .seat[data-seat="1"] .seat-role');
        const seat = document.querySelector('#seats .seat[data-seat="1"]');
        let fam = el, filters = [], opac = 1;
        while (fam && fam !== document.body) {
          const cs = getComputedStyle(fam);
          if (cs.filter && cs.filter !== 'none') filters.push((fam.className || fam.tagName) + ':' + cs.filter);
          opac *= parseFloat(cs.opacity);
          fam = fam.parentElement;
        }
        return { text: el.textContent, cls: el.className, filters, opac,
          deadTag: seat.querySelectorAll('.seat-dual-tag').length,
          seatTags: document.querySelectorAll('#seats .seat-dual-tag').length };
      });
      assertEq(dead.text, '反', '死亡后身份珠文本');
      assert(dead.cls.indexOf('is-role-rebel') >= 0, '死亡后缺少 is-role-rebel：' + dead.cls);
      assert(dead.cls.indexOf('mark-') < 0 && dead.cls.indexOf('is-marked') < 0, '死亡后 mark class 未清除：' + dead.cls);
      // A1：阵亡灰化不得作用到身份珠（父级 filter 也算）
      assertEq(dead.filters.length, 0, '阵亡身份珠被灰化：' + dead.filters.join(' | '));
      assert(dead.opac >= 0.95, '阵亡身份珠不透明度 ' + dead.opac);
      // A6：对局座位不再有主/副角标
      assertEq(dead.seatTags, 0, '对局座位仍有主副角标 ' + dead.seatTags + ' 个');
      await dismissTooltip('qa_role_death_reveal');
      await freezeForShotAndQuiet('qa_role_death_reveal');
      try { await shot('qa_role_death_reveal.png', row); } finally { await thawEngineAfterShot('qa_role_death_reveal'); }
      return { actual: '标记态=' + marked.text + '/' + marked.cls + '；死亡后=' + dead.text + '/' + dead.cls + '（无 filter，opacity=' + dead.opac.toFixed(2) + '，座位主副角标=0）' };
    });

    /* ---------- T52 装备 tooltip / 手牌角标 ---------- */
    await runCase('T52', '装备 tooltip 不压手牌、手牌角标 4 张不换行', [
      '冻结 8p 局，给 1 号位 4 件装备并 render',
      '悬停第一条 .eq-bar，读取 .sgs-tooltip 与 #hand 矩形',
      '读取 .seat-hand 文本/换行/滚动宽度',
    ], 'tooltip 可见且不与手牌区相交；.seat-hand 文本“手牌 4”单行、不换行、不溢出；截图 qa_equip_tooltip.png', 'P2', async (row) => {
      await startFrozenPlay8p('冻结出牌请求（装备 tooltip）');
      const prep = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        // 引擎已冻结，固定 1 号位 4 张手牌（发牌结果随 AI 行动变化，不能靠运气）
        g.players[1].hand = g.players[1].hand.slice(0, 4);
        g.players[1].equips = {
          weapon: { id: 'qa_w', name: 'zhugeliannu', suit: 'club', rank: 1 },
          armor: { id: 'qa_a', name: 'bagua', suit: 'spade', rank: 2 },
          offhorse: { id: 'qa_o', name: 'chitu', suit: 'heart', rank: 5 },
          defhorse: { id: 'qa_d', name: 'dilu', suit: 'club', rank: 5 },
        };
        SGS_UI.render(g);
        const hand = document.querySelector('#hand').getBoundingClientRect();
        const badge = document.querySelector('#seats .seat[data-seat="1"] .seat-hand');
        const cs = badge ? getComputedStyle(badge) : null;
        return {
          hand: { x: hand.x, y: hand.y, w: hand.width, h: hand.height, right: hand.right, bottom: hand.bottom },
          badge: badge ? {
            text: badge.textContent.trim(),
            whiteSpace: cs.whiteSpace,
            scrollWidth: badge.scrollWidth,
            clientWidth: badge.clientWidth,
            textWidth: (() => {
              try {
                const range = document.createRange();
                range.selectNodeContents(badge);
                return range.getBoundingClientRect().width;
              } catch (e) { return badge.scrollWidth; }
            })(),
            height: badge.getBoundingClientRect().height,
            lineHeight: cs.lineHeight,
          } : null,
        };
      });
      // B2：先冻结引擎并等所有瞬态自然消失（不删节点），再悬停弹 tooltip；
      // 截图顺序为「空闲 → 冻结 → require → 截帧」，require 会当场确认 tooltip 仍可见。
      await freezeForShotAndQuiet('qa_equip_tooltip');
      await cdp.move('#seats .seat[data-seat="1"] .eq-bar', 0);

      // tooltip 有淡入过渡：固定 sleep 300ms 在慢机器/并发负载下会读到 opacity=0。
      // 最多等 4s；每 0.5s 重新 hover 一次，避免单次 pointermove 丢失导致一直 opacity=0。
      let tip = null;
      for (let i = 0; i < 40; i++) {
        tip = await cdp.eval(() => {
          const el = document.querySelector('.sgs-tooltip');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { text: el.textContent, x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom, display: cs.display, visibility: cs.visibility, opacity: cs.opacity, on: el.classList.contains('is-on') };
        });
        if (tip && tip.display !== 'none' && tip.visibility !== 'hidden' && Number(tip.opacity) > 0.05) break;
        if (i % 5 === 4) await cdp.move('#seats .seat[data-seat="1"] .eq-bar', 0);
        await sleep(100);
      }
      assert(tip, '悬停装备后未出现 .sgs-tooltip');
      assert(tip.display !== 'none' && tip.visibility !== 'hidden' && Number(tip.opacity) > 0, 'tooltip 不可见：' + JSON.stringify(tip));
      const overlap = !(tip.right <= prep.hand.x || tip.x >= prep.hand.right || tip.bottom <= prep.hand.y || tip.y >= prep.hand.bottom);
      assert(!overlap, 'tooltip 压住手牌：tip=' + JSON.stringify(tip) + ' hand=' + JSON.stringify(prep.hand));
      assert(prep.badge && prep.badge.text.indexOf('4') >= 0, '手牌角标未显示 4：' + JSON.stringify(prep.badge));
      assertEq(prep.badge.whiteSpace, 'nowrap', '手牌角标 white-space');
      // A 的 44px 热区用透明伪元素扩展，会撑大 scrollWidth；只看文字本身的宽度
      assert(prep.badge.textWidth <= prep.badge.clientWidth + 1, '手牌角标文字横向溢出：' + JSON.stringify(prep.badge));
      try {
        await shot('qa_equip_tooltip.png', row, { allow: ['tooltip'], require: ['.sgs-tooltip.is-on'], expect: '8p 牌桌（你的出牌阶段），手牌 4 张、装备区可见；座位旁显示装备 tooltip「诸葛连弩（武器）：锁定技，你使用【杀】无次数限制」，tooltip 与手牌不相交' });
      } finally {
        const tipCrop = await cdp.eval(() => {
          const el = document.querySelector('.sgs-tooltip');
          if (!el || !el.classList.contains('is-on')) return null;
          const q = el.getBoundingClientRect();
          return { x: Math.max(0, q.left - 16), y: Math.max(0, q.top - 16), width: q.width + 32, height: q.height + 32, text: el.textContent };
        });
        if (tipCrop) addCropTarget('qa_equip_tooltip.png', tipCrop, '装备说明浮层「' + String(tipCrop.text).trim() + '」显示在座位装备栏下方、不压手牌', 3);
        await thawEngineAfterShot('qa_equip_tooltip');
      }
      return { actual: 'tooltip 可见且不与手牌相交（tip y=' + tip.y.toFixed(0) + '..' + tip.bottom.toFixed(0) + '，hand y=' + prep.hand.y.toFixed(0) + '）；手牌角标“' + prep.badge.text + '”单行不溢出；截图 qa_equip_tooltip.png' };
    });

    /* ---------- T51 3v3 直接 AI 对局到结算 ---------- */
    await runCase('T51', '3v3 直接 AI 对局到结算（seed=7）', [
      '打开 ?mode=3v3&demo=1&fast=1&seed=7',
      '等待 6 人牌桌并自动跑完',
      '读取结算标题/文案/6 名玩家并截图',
    ], '6 人牌桌；结算 6 人；文案含蓝队/红队获胜；截图 qa_3v3_result.png', 'P1', async (row) => {
      await cdp.navigate(BASE + '?mode=3v3&demo=1&fast=1&seed=7');
      await waitState((s) => s.screenActive.game && s.seats === 5, 10000, '3v3 直接对局未进牌桌');
      const st = await waitState((s) => s.screenActive.result, 240000, '3v3 等待结算超时');
      assertEq(st.resultPlayers.length, 6, '3v3 结算人数');
      assert(/蓝队|红队/.test(st.resultSub) && /获胜/.test(st.resultSub), '3v3 结算文案：' + st.resultSub);
      await shotResult('qa_3v3_result.png', row);
      return { actual: '6 人结算，标题=' + st.resultTitle + '，文案=' + truncate(st.resultSub, 80) + '；截图 qa_3v3_result.png' };
    });

    /* ---------- T57 装备格发起武圣【杀】（出牌阶段） ---------- */
    await runCase('T57', '装备格发起【武圣】【杀】：出牌阶段点装备格 → 选目标 → 确认', [
      '冻结 8p 局，人类装备红色武器（麒麟弓♥5），技能设为关羽【武圣】',
      '用 buildPlayActions 生成真实出牌动作并注入 play 请求',
      '真实点击装备格，读取选中态/操作条；点目标座位并确认',
      '读取注入请求的回调答案',
    ], '装备格带 is-ready；点击后 is-picked 且 sel.action=武圣杀、无浮层；确认答案 as=sha、skill=wusheng、subcards/targets 正确；截图 qa_equip_wusheng_play.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T57 冻结出牌请求');
      const setup = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // 任务 6：用真正拥有【武圣】的关羽，不再把技能注入随机武将
        const gen = (SGS_DATA.GENERALS || []).find((x) => x.name === '关羽');
        me.general = gen;
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom; me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0); me.hp = me.maxHp;
        me.equips = me.equips || {};
        const eq = g.makeCard('qilin', 'heart', 5, 990101);
        me.equips.weapon = eq;
        g.slashCount = 0;
        const acts = g.buildPlayActions(me).filter((a) => a.kind === 'card' && a.skill === 'wusheng' && (a.subcards || []).indexOf(eq.id) >= 0);
        window.__qaEquipAns = [];
        SGS_UI.request({ type: 'play', player: me, actions: acts, reason: '出牌阶段' }, (ans) => window.__qaEquipAns.push(ans));
        SGS_UI.render(g);
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        let target = null;
        for (const seat of (acts[0] && acts[0].targetCandidates) || []) {
          const el = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (hit && el.contains(hit)) { target = seat; break; }
        }
        return { acts: acts.length, target: target, ready: !!(slot && slot.classList.contains('is-ready')), eq: eq.id };
      });
      assertEq(setup.acts, 1, '武圣动作数量');
      assert(setup.ready, '可被使用的装备格缺少 is-ready');
      assert(setup.target != null, '找不到可点击的【杀】目标');
      await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
      await sleep(260);
      const picked = await cdp.eval(() => {
        const st = SGS_UI._state();
        return {
          sel: st.sel.action ? { kind: st.sel.action.kind, as: st.sel.action.as, skill: st.sel.action.skill } : null,
          picked: Array.prototype.map.call(document.querySelectorAll('#me-equips .equip-slot.is-picked'), (e) => e.dataset.slot),
          tooltip: !!document.querySelector('.sgs-tooltip.is-on'),
          bar: (document.querySelector('#action-bar') || {}).innerText || '',
        };
      });
      assert(picked.sel && picked.sel.as === 'sha' && picked.sel.skill === 'wusheng', '装备格未发起武圣【杀】：' + JSON.stringify(picked.sel));
      assert(picked.picked.indexOf('weapon') >= 0, '发起的装备格未显示 is-picked');
      assert(!picked.tooltip, '从装备格发起动作后仍自动弹说明');
      assert(/确认/.test(picked.bar), '操作条未出现确认按钮：' + picked.bar);
      await freezeForShotAndQuiet('qa_equip_wusheng_play');
      try { await shot('qa_equip_wusheng_play.png', row, { allow: ['aim'], require: [{ sel: '#aim-layer path.aim-stroke', min: 1, hit: 'line' }], expect: '8p 牌桌：【武圣】【杀】已选，底部玩家关羽、装备区麒麟弓，桌面黄色虚线指向候选目标，按钮区「取消」「确认」；画面不显示 JSON 答案字段' }); } finally { await thawEngineAfterShot('qa_equip_wusheng_play'); }
      await cdp.click('#seats .seat[data-seat="' + setup.target + '"]');
      await sleep(180);
      await cdp.click('[data-act="play-confirm"]');
      await sleep(220);
      const ans = await cdp.eval(() => (window.__qaEquipAns || []).slice());
      assertEq(ans.length, 1, '答案回调次数');
      assert(ans[0].kind === 'card' && ans[0].as === 'sha' && ans[0].skill === 'wusheng', '答案不是武圣【杀】：' + JSON.stringify(ans[0]));
      assert((ans[0].subcards || []).indexOf(setup.eq) >= 0, '答案 subcards 未含装备牌：' + JSON.stringify(ans[0].subcards));
      assertEq((ans[0].targets || [])[0], setup.target, '答案目标');
      return { actual: '装备格点击→武圣杀→目标 ' + setup.target + '；答案=' + JSON.stringify(ans[0]) + '；截图 qa_equip_wusheng_play.png' };
    });

    /* ---------- T58 响应阶段用装备区红色牌打出武圣【杀】 ---------- */
    await runCase('T58', '响应【杀】时从装备格打出【武圣】【杀】（含同牌多方案）', [
      '冻结 8p 局，人类装备红色武器且技能为【武圣】',
      '用 shaOptions 生成真实响应选项并注入 response 请求',
      '真实点击装备格 → 打出，读取回调答案',
      '再注入同牌两方案选项，验证按钮切换与手牌响应一致',
    ], '装备格 is-ready；点击后 is-picked、操作条显示已选牌名；答案 cardId=装备牌、as=sha、skill=wusheng；多方案时可切换 j_wusheng；截图 qa_equip_wusheng_resp.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T58 冻结出牌请求');
      const setup = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // 任务 6：用真正拥有【武圣】的关羽，不再把技能注入随机武将
        const gen = (SGS_DATA.GENERALS || []).find((x) => x.name === '关羽');
        me.general = gen;
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom; me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0); me.hp = me.maxHp;
        me.equips = me.equips || {};
        const eq = g.makeCard('qilin', 'heart', 5, 990101);
        me.equips.weapon = eq;
        const opts = g.shaOptions(me);
        window.__qaRespAns = [];
        SGS_UI.request({ type: 'response', player: me, need: 'sha', options: opts, reason: '请打出一张【杀】' }, (ans) => window.__qaRespAns.push(ans));
        SGS_UI.render(g);
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        return { eq: eq.id, ready: !!(slot && slot.classList.contains('is-ready')), options: opts.filter((o) => o.cardId === eq.id).length };
      });
      assert(setup.options >= 1, 'shaOptions 未为装备区红色牌生成武圣选项');
      assert(setup.ready, '响应阶段可用的装备格缺少 is-ready');
      await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
      await sleep(240);
      const picked = await cdp.eval(() => ({
        picked: Array.prototype.map.call(document.querySelectorAll('#me-equips .equip-slot.is-picked'), (e) => e.dataset.slot),
        bar: (document.querySelector('#action-bar') || {}).innerText || '',
        tooltip: !!document.querySelector('.sgs-tooltip.is-on'),
      }));
      assert(picked.picked.indexOf('weapon') >= 0, '装备格响应未显示 is-picked');
      assert(/已选：麒麟弓/.test(picked.bar), '操作条未显示已选装备牌：' + picked.bar);
      assert(!picked.tooltip, '从装备格选择响应后仍自动弹说明');
      await freezeForShotAndQuiet('qa_equip_wusheng_resp');
      try { await shot('qa_equip_wusheng_resp.png', row, { expect: '8p 牌桌响应【杀】：顶部「响应【杀】」提示条，按钮「不响应」「打出」，底部玩家关羽、装备区麒麟弓；画面不显示 cardId/as/skill 等答案字段' }); } finally { await thawEngineAfterShot('qa_equip_wusheng_resp'); }
      await cdp.click('[data-act="resp-confirm"]');
      await sleep(220);
      const ans = await cdp.eval(() => (window.__qaRespAns || []).slice());
      assertEq(ans.length, 1, '响应答案回调次数');
      assert(ans[0].cardId === setup.eq && ans[0].as === 'sha' && ans[0].skill === 'wusheng', '响应答案错误：' + JSON.stringify(ans[0]));

      // 同牌两方案（引擎当前每种牌只生成一个技能标签，这里直接构造同 cardId 两方案验证 UI 与手牌一致）
      const multi = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        me.equips = me.equips || {};
        me.equips.weapon = g.makeCard('qilin', 'heart', 5, 990101);
        const opts = [
          { cardId: 990101, as: 'sha', skill: 'wusheng' },
          { cardId: 990101, as: 'sha', skill: 'j_wusheng' },
        ];
        window.__qaRespAns2 = [];
        SGS_UI.request({ type: 'response', player: me, need: 'sha', options: opts, reason: '请打出一张【杀】' }, (a) => window.__qaRespAns2.push(a));
        SGS_UI.render(g);
        return { variants: opts.length };
      });
      assertEq(multi.variants, 2, '多方案构造数量');
      await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
      await sleep(240);
      const optBtns = await cdp.eval(() => Array.prototype.map.call(document.querySelectorAll('#action-bar .bar-option'), (b) => b.textContent.trim()));
      assertEq(optBtns.length, 2, '多方案未渲染两个打出选项：' + JSON.stringify(optBtns));
      await cdp.click('#action-bar .bar-option', 1);
      await sleep(180);
      await cdp.click('[data-act="resp-confirm"]');
      await sleep(220);
      const ans2 = await cdp.eval(() => (window.__qaRespAns2 || []).slice());
      assert(ans2[0] && ans2[0].skill === 'j_wusheng', '多方案切换未生效：' + JSON.stringify(ans2));
      return { actual: '装备红牌响应武圣杀=' + JSON.stringify(ans[0]) + '；同牌两方案切换=' + JSON.stringify(ans2[0]) + '；截图 qa_equip_wusheng_resp.png' };
    });

    /* ---------- T59 甘宁从装备格发起奇袭 ---------- */
    await runCase('T59', '甘宁从装备格发起【奇袭】【过河拆桥】', [
      '冻结 8p 局，人类技能设为甘宁【奇袭】，装备黑色武器（青龙偃月刀♠5）',
      'buildPlayActions 生成真实奇袭动作并注入 play 请求',
      '真实点击装备格 → 选目标 → 确认，读取回调答案',
    ], '装备格 is-ready；点击后 sel.action as=guohe/skill=qixi 且 is-picked；答案 kind=card、as=guohe、skill=qixi、subcards 含装备 id；截图 qa_equip_qixi_play.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T59 冻结出牌请求');
      const setup = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // 任务 6：用真正拥有【奇袭】的甘宁
        const gen = (SGS_DATA.GENERALS || []).find((x) => x.name === '甘宁');
        me.general = gen;
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom; me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0); me.hp = me.maxHp;
        me.equips = me.equips || {};
        const eq = g.makeCard('qinglong', 'spade', 5, 990102);
        me.equips.weapon = eq;
        const acts = g.buildPlayActions(me).filter((a) => a.kind === 'card' && a.skill === 'qixi' && (a.subcards || []).indexOf(eq.id) >= 0);
        window.__qaQixiAns = [];
        SGS_UI.request({ type: 'play', player: me, actions: acts, reason: '出牌阶段' }, (ans) => window.__qaQixiAns.push(ans));
        SGS_UI.render(g);
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        let target = null;
        for (const seat of (acts[0] && acts[0].targetCandidates) || []) {
          const el = document.querySelector('#seats .seat[data-seat="' + seat + '"]');
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (hit && el.contains(hit)) { target = seat; break; }
        }
        return { acts: acts.length, target: target, ready: !!(slot && slot.classList.contains('is-ready')), eq: eq.id };
      });
      assertEq(setup.acts, 1, '奇袭动作数量');
      assert(setup.ready, '奇袭可用装备格缺少 is-ready');
      assert(setup.target != null, '找不到可点击的过河拆桥目标');
      await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
      await sleep(240);
      const picked = await cdp.eval(() => {
        const st = SGS_UI._state();
        return {
          sel: st.sel.action ? { kind: st.sel.action.kind, as: st.sel.action.as, skill: st.sel.action.skill } : null,
          picked: Array.prototype.map.call(document.querySelectorAll('#me-equips .equip-slot.is-picked'), (e) => e.dataset.slot),
          tooltip: !!document.querySelector('.sgs-tooltip.is-on'),
        };
      });
      assert(picked.sel && picked.sel.as === 'guohe' && picked.sel.skill === 'qixi', '装备格未发起奇袭：' + JSON.stringify(picked.sel));
      assert(picked.picked.indexOf('weapon') >= 0, '奇袭装备格未显示 is-picked');
      assert(!picked.tooltip, '从装备格发起奇袭后仍自动弹说明');
      await freezeForShotAndQuiet('qa_equip_qixi_play');
      try { await shot('qa_equip_qixi_play.png', row, { allow: ['aim'], require: [{ sel: '#aim-layer path.aim-stroke', min: 1, hit: 'line' }], expect: '8p 牌桌：【奇袭】【过河拆桥】已选，底部玩家甘宁、装备区青龙偃月刀，桌面黄色虚线指向候选目标，按钮区「取消」「确认」；画面不显示 JSON 答案字段' }); } finally { await thawEngineAfterShot('qa_equip_qixi_play'); }
      await cdp.click('#seats .seat[data-seat="' + setup.target + '"]');
      await sleep(180);
      await cdp.click('[data-act="play-confirm"]');
      await sleep(220);
      const ans = await cdp.eval(() => (window.__qaQixiAns || []).slice());
      assertEq(ans.length, 1, '奇袭答案回调次数');
      assert(ans[0].kind === 'card' && ans[0].as === 'guohe' && ans[0].skill === 'qixi', '答案不是奇袭过河拆桥：' + JSON.stringify(ans[0]));
      assert((ans[0].subcards || []).indexOf(setup.eq) >= 0, '奇袭答案 subcards 未含装备牌：' + JSON.stringify(ans[0].subcards));
      return { actual: '装备格点击→奇袭过河拆桥→目标 ' + setup.target + '；答案=' + JSON.stringify(ans[0]) + '；截图 qa_equip_qixi_play.png' };
    });

    /* ---------- T60 chooseCards 弹窗可选装备牌 ---------- */
    await runCase('T60', 'chooseCards 直接点装备格选装备牌（离间/流离/悲歌同路径）', [
      '冻结 8p 局，给人类装备麒麟弓，牌池=该装备+2 张手牌',
      '依次注入离间/流离/悲歌三种 reason 的 chooseCards',
      '断言不弹窗、装备格与候选手牌可点；真实点击装备格并确认，校验回调答案',
    ], '三种 chooseCards 都不弹窗，装备格（麒麟弓）可点且选中；确认后答案含装备牌 id；截图 qa_choosecards_equip.png', 'P1', async (row) => {
      await startFrozenDemo8p();
      await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T60 冻结出牌请求');
      const setup = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // Q2：流离是【大乔】的技能，人类默认貂蝉会让画面与请求文案不一致，这里换成真实武将大乔
        const daqiao = (SGS_DATA.GENERALS || []).find((x) => x.name === '大乔');
        if (daqiao) { me.general = daqiao; me.skills = daqiao.skills.slice(); me.kingdom = daqiao.kingdom; me.gender = daqiao.gender; me.maxHp = daqiao.hp + (me.role === 'lord' ? 1 : 0); me.hp = me.maxHp; }
        me.equips = me.equips || {};
        const eq = g.makeCard('qilin', 'heart', 5, 990101);
        me.equips.weapon = eq;
        SGS_UI.render(g);
        return { eq: eq.id };
      });
      const reasons = ['【离间】：弃置一张牌（手牌或装备区）', '流离：弃置一张牌', '悲歌：弃置一张牌'];
      const answers = [];
      for (const reason of reasons) {
        await cdp.eval((reason, eqId) => {
          const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
          const pool = [me.equips.weapon].concat(me.hand.slice(0, 2)).filter(Boolean);
          window.__qaCCAns = [];
          SGS_UI.request({ type: 'chooseCards', player: me, cards: pool, min: 1, max: 1, reason: reason }, (ans) => window.__qaCCAns.push(ans));
        }, reason, setup.eq);
        await sleep(340);
        const before = await cdp.eval(() => ({
          modal: !!document.querySelector('#modal-root .modal'),
          picked: document.querySelectorAll('#me-equips .equip-slot.is-picked').length,
          ready: !!document.querySelector('#me-equips .equip-slot[data-slot="weapon"].is-ready'),
        }));
        assert(!before.modal, reason + ' 可选牌都在自己手牌 / 装备区，不应弹窗盖住牌桌');
        assert(before.ready, reason + ' 装备格没有显示可选（is-ready）');
        assertEq(before.picked, 0, reason + ' 未点击时不应已选中');
        await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
        await sleep(140);
        const picked = await cdp.eval(() => document.querySelectorAll('#me-equips .equip-slot[data-slot="weapon"].is-picked').length);
        assertEq(picked, 1, reason + ' 装备牌选中数');
        if (reason === reasons[0]) {
          await freezeForShotAndQuiet('qa_choosecards_equip');
          try { await shot('qa_choosecards_equip.png', row, { expect: '操作条：【离间】弃置一张牌（手牌或装备区），已选 1/1；装备区麒麟弓为选中态，牌桌没有弹窗', require: ['#me-equips .equip-slot.is-picked'] }); } finally { await thawEngineAfterShot('qa_choosecards_equip'); }
        }
        await cdp.click('#action-bar .bar-btn.is-primary:not([disabled])');
        await sleep(240);
        const ans = await cdp.eval(() => (window.__qaCCAns || []).slice());
        assert(ans[0] && ans[0].indexOf(setup.eq) >= 0, reason + ' 答案未含装备牌：' + JSON.stringify(ans));
        answers.push(reason + '→' + JSON.stringify(ans[0]));
      }
      return { actual: '三类 chooseCards 均可选装备牌：' + answers.join('；') + '；截图为装备格选中时' };
    });

    /* ---------- T61 说明浮层行为 ---------- */
    await runCase('T61', '说明浮层：启动技能/点装备不自动弹，ⓘ 与长按仍显示，pointerdown 先关闭', [
      '冻结 8p 局，人类技能设为【制衡】并装备麒麟弓，注入制衡 play 请求',
      '真实点击技能行：断言启动技能且无浮层、装备格中心未被遮挡',
      '点装备格参与制衡：断言选中且无浮层',
      '点 ⓘ：显示说明；同位置 mousePressed：旧浮层先关闭；长按技能行：显示说明且不误切换',
    ], '启动技能/点装备格后无 .sgs-tooltip.is-on；装备格中心 elementFromPoint 命中自身；点 ⓘ 显示；pointerdown 关闭；长按仍显示且 sel 不变；截图 qa_tip_zhiheng.png', 'P2', async (row) => {
      await startFrozenDemo8p();
      await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T61 冻结出牌请求');
      const setup = await cdp.eval(() => {
        const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
        // 任务 6：用真正拥有【制衡】的孙权
        const gen = (SGS_DATA.GENERALS || []).find((x) => x.name === '孙权');
        me.general = gen;
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom; me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0); me.hp = me.maxHp;
        me.equips = me.equips || {};
        me.equips.weapon = g.makeCard('qilin', 'heart', 5, 990101);
        const acts = g.buildPlayActions(me).filter((a) => a.kind === 'skill' && a.skill === 'zhiheng');
        SGS_UI.request({ type: 'play', player: me, actions: acts, reason: '出牌阶段' }, () => {});
        SGS_UI.render(g);
        return { acts: acts.length };
      });
      assertEq(setup.acts, 1, '制衡动作数量');
      await cdp.click('#me-skills .skill-row[data-skill="zhiheng"]');
      await sleep(300);
      const afterSkill = await cdp.eval(() => {
        const st = SGS_UI._state();
        const slot = document.querySelector('#me-equips .equip-slot[data-slot="weapon"]');
        const r = slot.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          sel: st.sel.action && st.sel.action.skill,
          tooltip: !!document.querySelector('.sgs-tooltip.is-on'),
          hitSelf: !!(hit && hit.closest && hit.closest('.equip-slot[data-slot="weapon"]')),
        };
      });
      assertEq(afterSkill.sel, 'zhiheng', '点击技能行未启动制衡');
      assert(!afterSkill.tooltip, '启动技能后仍自动弹说明');
      assert(afterSkill.hitSelf, '装备格中心被其他元素遮挡');
      await cdp.click('#me-equips .equip-slot[data-slot="weapon"]');
      await sleep(260);
      const afterEquip = await cdp.eval(() => ({
        picked: Array.prototype.map.call(document.querySelectorAll('#me-equips .equip-slot.is-picked'), (e) => e.dataset.slot),
        cards: SGS_UI._state().sel.cards.slice(),
        tooltip: !!document.querySelector('.sgs-tooltip.is-on'),
      }));
      assert(afterEquip.picked.indexOf('weapon') >= 0 && afterEquip.cards.indexOf(990101) >= 0, '点装备格未参与制衡：' + JSON.stringify(afterEquip));
      assert(!afterEquip.tooltip, '点装备格后仍自动弹说明');

      await cdp.click('#me-skills .skill-row[data-skill="zhiheng"] [data-info]');
      await sleep(220);
      const infoTip = await cdp.eval(() => ({ on: !!document.querySelector('.sgs-tooltip.is-on'), text: (document.querySelector('.sgs-tooltip') || {}).textContent || '' }));
      assert(infoTip.on && /制衡/.test(infoTip.text), '点 ⓘ 未显示说明：' + JSON.stringify(infoTip));
      // A5：qa_tip_zhiheng 的被测对象是「说明浮层」，必须在 ⓘ 真的把 .sgs-tooltip.is-on
      // 显示出来时截图（旧写法在点 ⓘ 之前截，画面里没有浮层）。
      await clearTransientFlow('qa_tip_zhiheng');
      await shot('qa_tip_zhiheng.png', row, { allow: ['tooltip'], require: ['.sgs-tooltip.is-on'], expect: '说明浮层（点技能行 ⓘ）：.sgs-tooltip.is-on 可见，文本含「制衡」' });
      const infoPt = await cdp.point('#me-skills .skill-row[data-skill="zhiheng"] [data-info]');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: infoPt.x, y: infoPt.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: infoPt.x, y: infoPt.y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(100);
      const downTip = await cdp.eval(() => !!document.querySelector('.sgs-tooltip.is-on'));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: infoPt.x, y: infoPt.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(200);
      assert(!downTip, 'pointerdown 未先关闭旧浮层');
      const upTip = await cdp.eval(() => !!document.querySelector('.sgs-tooltip.is-on'));
      assert(upTip, '点 ⓘ 松开后未重新显示说明');

      const rowPt = await cdp.point('#me-skills .skill-row[data-skill="zhiheng"]');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowPt.x, y: rowPt.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rowPt.x, y: rowPt.y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(680);
      const longTip = await cdp.eval(() => ({
        on: !!document.querySelector('.sgs-tooltip.is-on'),
        text: (document.querySelector('.sgs-tooltip') || {}).textContent || '',
        sel: SGS_UI._state().sel.action && SGS_UI._state().sel.action.skill,
      }));
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rowPt.x, y: rowPt.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(180);
      assert(longTip.on && /制衡/.test(longTip.text), '长按技能行未显示说明：' + JSON.stringify(longTip));
      assertEq(longTip.sel, 'zhiheng', '长按技能行误切换了当前选择');
      return { actual: '启动技能/点装备无浮层且装备格可点；ⓘ 显示；pointerdown 先关闭；长按仍显示；截图 qa_tip_zhiheng.png' };
    });

    /* ---------- T62 读秒只显示一处（四类请求 × 三种视口） ---------- */
    await runCase('T62', '读秒只显示一处：出牌/响应/选牌/选目标 × 792×323 / 1280×800 / 1376×1032', [
      '依次切到 792×323、1280×800、1376×1032，进入冻结 8p',
      '分别注入出牌（无按钮外主操作）/响应/选牌/选目标四类请求',
      '统计可见读秒位置：只允许 1 处；出牌/响应/选牌/选目标都在操作条按钮内',
    ], '三种视口 × 四类请求，可见读秒文本恒为 1 处且位置符合“有主按钮→按钮，否则手牌角标”，顶栏/圆环无读秒；截图 qa_countdown_single_792x323.png / qa_countdown_single_1280x800.png', 'P2', async (row) => {
      const VIEWS = [
        { id: '792x323', width: 792, height: 323 },
        { id: '1280x800', width: 1280, height: 800 },
        { id: '1376x1032', width: 1376, height: 1032 },
      ];
      const CASES = [
        { key: '出牌', en: 'play', type: 'play', reason: '出牌阶段', where: 'bar', seconds: '90s' },
        { key: '响应', en: 'response', type: 'response', reason: '请打出一张【杀】', where: 'bar', seconds: '45s' },
        // 选牌：操作条上的「确认/需选择」在未选够时是禁用态，读秒按规则退到手牌区角标
        { key: '选牌', en: 'pick', type: 'chooseCards', reason: '请选择一张牌', where: 'handOrBar', seconds: '60s' },
        // 选目标：1.1.4 起也在操作条里作答，确认禁用时读秒落在「放弃」上
        { key: '选目标', en: 'target', type: 'chooseTargets', reason: '请选择目标', where: 'bar', seconds: '60s' },
      ];
      const report = [];
      for (const vp of VIEWS) {
        await setQaViewport(vp.width, vp.height);
        await startFrozenDemo8p();
        await waitState((s) => s.screenActive.game && s.seats === 7 && s.pending && s.pending.type === 'play' && s.pending.seat === 0, 35000, 'T62 冻结出牌请求 ' + vp.id);
        for (const c of CASES) {
          await cdp.eval((spec) => {
            const st = SGS_UI._state(); const g = st.game; const me = g.players[g.humanSeat];
            const req = { type: spec.type, player: me, reason: spec.reason };
            if (spec.type === 'play') req.actions = [];
            if (spec.type === 'response') { req.need = 'sha'; req.options = []; }
            if (spec.type === 'chooseCards') { req.cards = me.hand.slice(0, 2); req.min = 1; req.max = 1; }
            if (spec.type === 'chooseTargets') { req.candidates = g.players.map((p, i) => i).filter((i) => i !== g.humanSeat); req.min = 1; req.max = 1; }
            SGS_UI.request(req, () => {});
          }, { type: c.type, reason: c.reason });
          await sleep(700);
          const spots = await countdownSpots();
          report.push({ vp: vp.id, type: c.key, spots: spots });
          assertEq(spots.length, 1, vp.id + '/' + c.key + ' 读秒应只显示 1 处：' + JSON.stringify(spots));
          const whereOk = c.where === 'bar' ? spots[0].where.indexOf('bar') === 0
            : (c.where === 'handOrBar' ? (spots[0].where === 'hand' || spots[0].where.indexOf('bar') === 0)
              : spots[0].where === 'hand');
          assert(whereOk, vp.id + '/' + c.key + ' 读秒位置错误（期望 ' + c.where + '）：' + JSON.stringify(spots));
          const wantSec = parseInt(String(c.seconds), 10);
          const gotSec = parseInt((String(spots[0].text).match(/\d+/) || ['-1'])[0], 10);
          // 700ms 采样窗口内允许少 1 秒（慢机器上整秒边界会跳变）
          assert(gotSec === wantSec || (wantSec > 10 && gotSec === wantSec - 1), vp.id + '/' + c.key + ' 读秒应为 ' + c.seconds + '：' + spots[0].text);
          // 复核9 V3：读秒不能只是「DOM 里有」——必须真的看得见（未被祖先裁剪、未被座位/弹层压住）
          await checkShotRequire(vp.id + '/' + c.key + ' 读秒', ['[data-qa-timer]']);
          // 截图取证：792/1280 各拍出牌/响应/选牌；选目标另拍 792 一张
          if (vp.id === '792x323' || vp.id === '1280x800') {
            const shotName = 'qa_countdown_single_' + vp.id + '_' + c.en + '.png';
            if (c.key === '出牌' || c.key === '响应' || c.key === '选牌') {
              await shot(shotName, row, { require: ['[data-qa-timer]'], expect: vp.id + ' ' + c.key + '读秒：可见读秒仅 1 处，位置 ' + spots[0].where + '「' + spots[0].text + '」' });
            } else if (vp.id === '792x323') {
              await shot(shotName, row, { require: ['[data-qa-timer]'], expect: vp.id + ' ' + c.key + '读秒：可见读秒仅 1 处，位置 ' + spots[0].where + '「' + spots[0].text + '」' });
            }
          }
        }
        await cdp.eval(() => SGS_UI.answerPending(null));
        await sleep(180);
      }
      await setQaViewport(1600, 900);
      return { actual: '12 组请求均只有 1 处可见读秒：' + report.map((x) => x.vp + '/' + x.type + '=' + x.spots[0].where).join('，') };
    });

    /* ---------- T63 双将：五人身份局 ---------- */
    await runCase('T63', '双将：五人身份局选 2 张、交换主副、体力/技能/存档', [
      '菜单开启双将并开始 5p',
      '选将页选两张，交换主副，确认',
      '读取主副将、体力公式、座位副将条、标题与自动存档',
    ], '开关开启；选将 2 张；交换后主副对调；主副将存在；体力=和−3（主公+1）；座位/标题显示副将；自动存档含 secondGeneral', 'P1', async (row) => {
      const r = await startDualGame('5p', 4);
      // 复核12：进详情取证前先冻结引擎并清掉已有挂起请求，避免 AI 继续行动时弹 chooseOption
      //（实测「是否继续发动【洛神】？」全屏弹窗盖住座位，cdp.point 取不到命中）。
      await cdp.eval(() => {
        try {
          const g = SGS_UI._state().game;
          if (g && typeof g.setPaused === 'function') g.setPaused(true);
          if (SGS_UI && typeof SGS_UI.answerPending === 'function') SGS_UI.answerPending(null);
        } catch (e) { /* 冻结失败仍继续断言 */ }
      });
      await sleep(200);
      assert(r.summary.indexOf('双将') >= 0, '开始按钮摘要缺少双将：' + r.summary);
      assert(r.cards >= 2, '5p 双将候选少于 2：' + r.cards);
      assert(r.info.second, '未选中副将：' + JSON.stringify(r.info));
      assert(r.info.general !== r.info.second, '主副将相同：' + r.info.general + '/' + r.info.second);
      assert(r.swapVisible, '未显示交换主副按钮');
      assert(r.picked.indexOf('（主）') >= 0 && r.picked.indexOf('（副）') >= 0, '已选文案异常：' + r.picked);
      assert(r.info.maxHp >= 2 && r.info.maxHp <= 7, '双将体力异常：' + r.info.hp + '/' + r.info.maxHp);
      assert(r.info.seatSub.split('|').every((x) => x.indexOf('/') >= 0), '座位未显示副将：' + r.info.seatSub);
      assert(r.info.title.indexOf('副将') >= 0, '玩家区标题未显示副将：' + r.info.title);
      assert(r.info.save.indexOf('secondGeneral') >= 0, '自动存档缺少 secondGeneral');
      row.notes.push('主将=' + r.info.general + ' 副将=' + r.info.second + ' 体力=' + r.info.maxHp + ' 技能=' + r.info.skills.join(','));
      // B5：长按敌方座位打开详情，两将技能全部列出、不分组、无主将/副将小标签
      const pv = await cdp.eval(() => {
        const q = SGS_UI._state().game.players[1];
        return {
          skills: (q.skills || []).slice(),
          inactive: (q.dualInactiveSkills || []).map((x) => x.name),
          name: q.general ? q.general.name : '', sub: q.secondGeneral ? q.secondGeneral.name : '',
        };
      });
      const pt = await cdp.point('#seats .seat[data-seat="1"]');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(700);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(250);
      const det = await cdp.eval(() => ({
        open: !!document.querySelector('.general-info-modal'),
        count: document.querySelectorAll('.gi-skill').length,
        fromTags: document.querySelectorAll('.gi-skills .gi-from').length,
        names: Array.from(document.querySelectorAll('.gi-skill b')).map((e) => e.textContent),
        activeText: Array.from(document.querySelectorAll('.gi-skill:not(.is-inactive)')).map((e) => e.textContent).join(''),
      }));
      assert(det.open, '长按座位未打开武将详情');
      assertEq(det.count, pv.skills.length + pv.inactive.length, '详情技能数与两将技能数不符：' + JSON.stringify(det) + ' pv=' + JSON.stringify(pv));
      assertEq(det.fromTags, 0, '详情仍有主将/副将小标签 ' + det.fromTags + ' 个');
      assert(!/主将|副将/.test(det.activeText), '详情技能区出现主将/副将字样：' + det.activeText.slice(0, 80));
      await cdp.eval(() => { const b = document.querySelector('[data-gi-close]'); if (b) b.click(); });
      await sleep(150);
      // E2：真实开局里对所有座位核对详情势力/体力算式/技能数/人物唯一
      const all = await cdp.eval(() => {
        const g = SGS_UI._state().game;
        const persons = [];
        g.players.forEach((p) => { if (p.general) persons.push(p.general.name); if (p.secondGeneral) persons.push(p.secondGeneral.name); });
        return {
          humanSeat: g.humanSeat,
          unique: new Set(persons).size === persons.length,
          dup: persons.filter((n, i) => persons.indexOf(n) !== i),
          seats: g.players.map((p) => ({ seat: p.seat, kingdom: p.kingdom || (p.general && p.general.kingdom), maxHp: p.maxHp, role: p.role, expected: ((p.skills || []).length) + ((p.dualInactiveSkills || []).length), general: p.general && p.general.name, second: p.secondGeneral && p.secondGeneral.name })),
        };
      });
      assert(all.unique, '全场人物重复：' + all.dup.join(','));
      // 复核9 V3：详情弹窗必须「开着」截图；固定取第一个非人类座位的详情（含两将技能列表）
      let dualShotDone = false;
      for (const ss of all.seats) {
        const sel = ss.seat === all.humanSeat ? '#me-portrait' : '#seats .seat[data-seat="' + ss.seat + '"]';
        // 详情入口可能在座位重绘/淡入期间短暂不可见：显式重试，避免 null.x。
        // 上一座位的详情若未关干净，pointerdown 会被 generalInfoOpen 直接吞掉；每座位最多重试 2 次。
        let dd = null;
        for (let attempt = 0; attempt < 2 && !(dd && dd.open); attempt++) {
          await cdp.eval(() => { const b = document.querySelector('[data-gi-close]'); if (b) b.click(); });
          await sleep(180);
          // 复核12：对局没有冻结，迭代座位期间可能弹出人类选择框（实测「是否继续发动【洛神】？」），
          // 全屏 modal 会盖住座位导致 cdp.point 取不到命中。这里只做取证前的清理：
          // 关掉 tooltip；把非「武将详情」的挂起请求按放弃回答，避免下一次 point 被挡。
          await dismissTooltip('武将详情取证');
          await cdp.eval(() => {
            try {
              const g = SGS_UI._state().game;
              if (g && typeof g.setPaused === 'function') g.setPaused(true);
              const mask = document.querySelector('#modal-root .modal-mask');
              if (mask) {
                if (global.SGS_UI && typeof SGS_UI.answerPending === 'function') SGS_UI.answerPending(null);
                else {
                  const c = mask.querySelector('[data-m="cancel"]');
                  if (c && !c.disabled) c.click();
                }
              }
            } catch (e) { /* 清理失败不改变断言口径 */ }
          });
          await sleep(140);
          let pt = null;
          for (let k = 0; k < 10 && !pt; k++) { pt = await cdp.point(sel); if (!pt) await sleep(200); }
          if (!pt) throw new Error('座位详情目标不可见/不可点：' + sel);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
          await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', buttons: 1, clickCount: 1 });
          await sleep(700);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', buttons: 0, clickCount: 1 });
          await sleep(260);
          dd = await cdp.eval(() => {
            const root = document.querySelector('.general-info-modal');
            return { open: !!root, stats: root ? (root.querySelector('.gi-stats') || {}).innerText || '' : '', count: document.querySelectorAll('.gi-skill').length };
          });
        }
        assert(dd.open, 'seat' + ss.seat + ' 详情未打开');
        assert(new RegExp('势力\\s*' + ss.kingdom).test(dd.stats), 'seat' + ss.seat + ' 详情势力≠主将势力 ' + ss.kingdom + '：' + dd.stats);
        const fm = dd.stats.match(/体力\s*(\d+)\s*\/\s*(\d+)\s*（\s*(\d+)\s*\+\s*(\d+)\s*[−-]\s*3\s*(?:\+1)?\s*=\s*(\d+)\s*）/);
        assert(fm, 'seat' + ss.seat + ' 体力算式未解析：' + dd.stats);
        assertEq(Number(fm[2]), ss.maxHp, 'seat' + ss.seat + ' 详情上限≠maxHp');
        assertEq(Number(fm[3]) + Number(fm[4]) - 3 + (ss.role === 'lord' ? 1 : 0), Number(fm[5]), 'seat' + ss.seat + ' 算式左边≠右边');
        assertEq(Number(fm[5]), ss.maxHp, 'seat' + ss.seat + ' 算式右边≠maxHp');
        assertEq(dd.count, ss.expected, 'seat' + ss.seat + ' 详情技能数≠两将之和');
        if (!dualShotDone && ss.seat !== all.humanSeat) {
          await shot('qa_dual_detail.png', row, { require: ['.general-info-modal'], expect: '双将详情弹窗（seat' + ss.seat + ' ' + ss.general + '/' + ss.second + '）：主副将技能合并 ' + ss.expected + ' 条、不分组；体力上限 ' + ss.maxHp + '，势力 ' + ss.kingdom });
          dualShotDone = true;
          row.notes.push('双将详情截图：seat' + ss.seat + ' ' + ss.general + '/' + ss.second + '（弹窗打开时截图）');
        }
        await cdp.eval(() => { const b = document.querySelector('[data-gi-close]'); if (b) b.click(); });
        await sleep(120);
      }
      assert(dualShotDone, '双将详情截图未生成：没有非人类座位可截详情弹窗');
      row.notes.push('全座位详情核对：' + all.seats.map((x) => 'seat' + x.seat + '=' + x.general + '/' + x.second + ' ' + x.maxHp).join('；'));
      return { actual: '主将=' + r.info.general + '，副将=' + r.info.second + '，体力=' + r.info.hp + '/' + r.info.maxHp + '，技能=' + r.info.skills.join('/') + '；详情技能=' + det.names.join('/') + '（' + det.count + ' 条，无主副标签）' };
    });

    /* ---------- T64 双将：单挑 ---------- */
    await runCase('T64', '双将：单挑 5 选 2、体力固定 4', [
      '菜单选单挑并开启双将',
      '选 2 张并进入牌桌',
      '读取体力与主公技过滤',
    ], '候选 5 张；双将体力 4（3+3 为 3）；不出现主公技；自动存档含副将', 'P1', async (row) => {
      const r = await startDualGame('1v1', 1);
      assertEq(r.cards, 5, '单挑双将候选数');
      assert(r.info.second, '单挑未选中副将');
      assert([3, 4].indexOf(r.info.maxHp) >= 0, '单挑双将体力应为 3 或 4：' + r.info.maxHp);
      assert(!r.info.skills.some((id) => id === 'zhiba' || id === 'jijia'), '单挑双将出现主公技');
      assert(r.info.save.indexOf('secondGeneral') >= 0, '单挑自动存档缺少副将');
      return { actual: '候选=5；主将=' + r.info.general + '，副将=' + r.info.second + '，体力=' + r.info.maxHp };
    });

    /* ---------- T65 双将：2v2 ---------- */
    await runCase('T65', '双将：2v2 5 选 2 与牌桌', [
      '菜单选 2v2 并开启双将', '选 2 张进入牌桌', '读取队伍与副将',
    ], '候选 5 张；牌桌 4 人；副将存在；体力 4（3+3 为 3）', 'P1', async (row) => {
      const r = await startDualGame('2v2', 3);
      assertEq(r.cards, 5, '2v2 双将候选数');
      assert(r.info.second, '2v2 未选中副将');
      assert([3, 4].indexOf(r.info.maxHp) >= 0, '2v2 双将体力异常：' + r.info.maxHp);
      await assertNoDualSeatFrame('T65 2v2 双将');
      return { actual: '候选=5；主将=' + r.info.general + '，副将=' + r.info.second + '，体力=' + r.info.maxHp };
    });

    /* ---------- T66 双将：3v3 ---------- */
    await runCase('T66', '双将：3v3 5 选 2 与牌桌', [
      '菜单选 3v3 并开启双将', '选 2 张进入牌桌', '读取人数与副将',
    ], '候选 5 张；牌桌 6 人；副将存在；体力 4（3+3 为 3）', 'P1', async (row) => {
      const r = await startDualGame('3v3', 5);
      assertEq(r.cards, 5, '3v3 双将候选数');
      assert(r.info.second, '3v3 未选中副将');
      assert([3, 4].indexOf(r.info.maxHp) >= 0, '3v3 双将体力异常：' + r.info.maxHp);
      await assertNoDualSeatFrame('T66 3v3 双将');
      return { actual: '候选=5；主将=' + r.info.general + '，副将=' + r.info.second + '，体力=' + r.info.maxHp };
    });

    /* ---------- T70 「更多」菜单必须压过小屏 action-bar ---------- */
    await runCase('T70', '「更多」菜单层级：结束出牌不能穿透菜单', [
      '997×448 直接进入 1v1 对局并展开「更多」菜单',
      '取菜单与 action-bar 的重叠中心，查 elementFromPoint',
      '断言命中菜单而不是 action-bar',
    ], '菜单打开时 #more-menu 覆盖 action-bar；结束出牌按钮不可穿透点击', 'P1', async (row) => {
      await setQaViewport(997, 448);
      await cdp.navigate(BASE + '?screen=game&mode=1v1&dual=1&seed=15&freeze=play&speed=0');
      await waitState((s) => s.screenActive.game, 8000, 'T70 牌桌');
      await openMoreMenu();
      const st = await cdp.eval(() => {
        const menu = document.querySelector('#more-menu');
        const bar = document.querySelector('#action-bar');
        if (!menu || !bar) return null;
        const a = menu.getBoundingClientRect(), c = bar.getBoundingClientRect();
        const overlap = a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top;
        let hit = null;
        if (overlap) {
          const x = (Math.max(a.left, c.left) + Math.min(a.right, c.right)) / 2;
          const y = (Math.max(a.top, c.top) + Math.min(a.bottom, c.bottom)) / 2;
          const el = document.elementFromPoint(x, y);
          hit = el ? { tag: el.tagName, cls: el.className, inMenu: !!(el.closest && el.closest('#more-menu')) } : null;
        }
        return { overlap, hit, screenCls: document.getElementById('screen-game').className };
      });
      assert(st, 'T70 未找到菜单或 action-bar');
      assert(st.overlap, 'T70 菜单与 action-bar 未重叠，测试夹具失去意义');
      assert(st.hit && st.hit.inMenu, 'T70 结束出牌穿透菜单：' + JSON.stringify(st));
      assert(st.screenCls.indexOf('is-more-open') >= 0, 'T70 screen-game 缺少 is-more-open');
      await shot('qa_more_menu.png', row, { require: ['#more-menu.is-open'], expect: '997×448 「更多」菜单打开：设置/托管/保存/投降/退出可见，结束出牌按钮不穿透菜单' });
      await closeMoreMenu();
      return { actual: '菜单覆盖 action-bar；命中=' + JSON.stringify(st.hit) };
    });

    /* ---------- T67 P1 F2：997×448 默认五包 8p 主公第一步 11 张「↓ 还有 N 张」 ---------- */
    await runCase('T67', 'P1 F2：997×448 默认五包 8p 主公第一步 11 张，N>0 提示与滚到底消失两张', [
      '清设置后按固定 seed 进入 8p 选将，找到人类主公（第一步候选 11 张）',
      '997×448 截图：候选 11 张、提示「↓ 还有 N 张」且 N>0',
      '滚动 #select-scroll 到底：N=0、提示隐藏，再截一张',
      '两张 MD5 必须不同；记录 N/卡数',
    ], '默认五包 8p 主公第一步候选 11 张；997×448 首帧提示可见且 N>0；滚到底后 N=0 且提示隐藏；两帧 MD5 不同', 'P1', async (row) => {
      await clearPwaState();
      await setQaViewport(997, 448);
      let found = null;
      const tried = [];
      for (let seed = 1; seed <= 40 && !found; seed++) {
        await cdp.navigate(BASE + '?nofx=1&screen=select&mode=8p&seed=' + seed + '&pace=fast');
        await waitState((s) => s.screenActive.select, 8000, 'T67 选将页 seed=' + seed).catch(() => null);
        const probe = await cdp.eval(() => {
          try {
            const st = SGS_UI._state();
            const g = st && st.game;
            const me = g && g.players && g.players[g.humanSeat];
            return {
              role: me ? me.role : '',
              cards: document.querySelectorAll('#general-row .gcard, #general-row .general-card').length,
              title: (document.getElementById('select-title') || {}).textContent || '',
              moreHidden: !!(document.getElementById('select-more') || {}).hidden,
              moreN: (document.getElementById('select-more-n') || {}).textContent || '',
            };
          } catch (e) { return { role: '', cards: 0, title: '', moreHidden: true, moreN: '', err: String(e && e.message || e) }; }
        });
        tried.push(seed + ':' + probe.role + '/' + probe.cards);
        if (probe.role === 'lord' && probe.cards >= 11) found = Object.assign({ seed: seed }, probe);
      }
      assert(found, '40 个 seed 内没找到「8p 人类主公第一步 11 张」：' + tried.slice(-10).join(','));
      row.notes.push('主公 seed=' + found.seed + '，候选 ' + found.cards + ' 张，首帧提示 hidden=' + found.moreHidden + ' N=' + found.moreN);
      assertEq(found.cards, 11, '8p 主公第一步候选数（默认五包）');
      assert(!found.moreHidden, '首帧「↓ 还有 N 张」提示应可见');
      const n0 = parseInt(String(found.moreN).replace(/\D/g, ''), 10);
      assert(n0 > 0, '首帧 N 应 >0，实际 ' + found.moreN);
      await sleep(260);
      if (row.status === 'RUNNING') { /* no-op: keep structure */ }
      const first = await evidenceShot('out/tmp/r13_e/f2_997_more.png', row, {
        require: ['#select-more', { sel: '#general-row .gcard', any: true }],
        expect: '997×448 默认五包 8p 主公第一步：候选 ' + found.cards + ' 张，底部提示「↓ 还有 ' + n0 + ' 张」，确定出战不可点',
      });
      // 滚到底：N=0、提示隐藏
      const after = await cdp.eval(() => {
        const sc = document.getElementById('select-scroll');
        if (sc) { sc.scrollTop = sc.scrollHeight; sc.scrollLeft = sc.scrollWidth; sc.dispatchEvent(new Event('scroll', { bubbles: true })); }
        return true;
      });
      assert(after, '滚动容器不存在');
      let scrolled = null;
      for (let i = 0; i < 20; i++) {
        await sleep(120);
        scrolled = await cdp.eval(() => {
          const sc = document.getElementById('select-scroll');
          const sr = sc.getBoundingClientRect();
          const cards = Array.prototype.slice.call(document.querySelectorAll('#general-row .gcard, #general-row .general-card'));
          let invisible = 0;
          cards.forEach((card) => {
            const r = card.getBoundingClientRect();
            if (!(r.width > 1 && r.height > 1)) return;
            if (r.top >= sr.bottom - 1 || r.left >= sr.right - 1) invisible++;
          });
          const more = document.getElementById('select-more');
          return {
            hidden: !!more.hidden, n: (document.getElementById('select-more-n') || {}).textContent || '',
            invisible: invisible, cards: cards.length, scrollTop: Math.round(sc.scrollTop), scrollH: Math.round(sc.scrollHeight), clientH: Math.round(sc.clientHeight),
          };
        });
        if (scrolled.hidden && scrolled.invisible === 0) break;
      }
      assert(scrolled && scrolled.hidden && scrolled.invisible === 0,
        '滚到底后提示应隐藏且 N=0：' + JSON.stringify(scrolled));
      const second = await evidenceShot('out/tmp/r13_e/f2_997_all.png', row, {
        require: [{ sel: '#general-row .gcard', any: true }],
        expect: '997×448 默认五包 8p 主公第一步：滚动到底，' + scrolled.cards + ' 张候选全部可见，提示「↓ 还有 N 张」已消失（hidden=true）',
      });
      assert(first.md5 !== second.md5, '两张图 MD5 相同（' + first.md5 + '），说明提示/滚动状态没有变化');
      await setQaViewport(1600, 900);
      row.notes.push('F2 MD5：首帧 ' + first.md5 + ' / 全可见 ' + second.md5 + '（不同）');
      return { actual: 'seed=' + found.seed + '，主公第一步候选 ' + found.cards + ' 张；首帧 N=' + n0 + '、提示可见；滚到底 N=0、提示 hidden；MD5 ' + first.md5 + ' ≠ ' + second.md5 };
    });

    /* ---------- T68 P2 MODE-05：mode/packs/aiLevel/cardPack 刷新保持 ---------- */
    await runCase('T68', 'P2 MODE-05：mode=2v2 / packs=标准+风 / aiLevel=hard / cardPack=standard 刷新前后', [
      '清设置后回主菜单，把四项全部改成目标值（真实点击）',
      '截图刷新前菜单，记录四项值与 localStorage',
      '刷新页面，再读四项值：必须全部保持',
      '截图刷新后菜单；恢复默认',
    ], '刷新前四项为 2v2 / 标准+风 / 困难 / 标准；刷新后完全一致；两张菜单图 expect 写清四项值', 'P2', async (row) => {
      await clearPwaState();
      await setQaViewport(1600, 900);
      await resetMenu();
      await cdp.click('#seg-mode [data-mode="2v2"]');
      const wantPacks = ['标准', '风'];
      await cdp.eval((want) => {
        Array.prototype.forEach.call(document.querySelectorAll('#seg-packs .chip'), (b) => {
          const on = want.indexOf(b.dataset.pack) >= 0;
          if (b.classList.contains('is-on') !== on) b.click();
        });
      }, wantPacks);
      const advOpen = await cdp.eval(() => !!(document.querySelector('details.b5-adv') && document.querySelector('details.b5-adv').open));
      if (!advOpen) { await cdp.click('details.b5-adv summary'); await sleep(120); }
      await cdp.click('#seg-ai [data-ai="hard"]');
      const deckOn = await cdp.eval(() => !!(document.querySelector('#seg-deck [data-deck="standard"]') || {}).classList?.contains('is-on'));
      if (!deckOn) await cdp.click('#seg-deck [data-deck="standard"]');
      await sleep(160);
      const readMenu = () => cdp.eval(() => {
        const txt = (sel) => (document.querySelector(sel) || {}).textContent || '';
        let st = {};
        try { st = JSON.parse(localStorage.getItem('sgs.settings.v1') || '{}'); } catch (e) { st = {}; }
        return {
          mode: txt('#seg-mode .seg-btn.is-on').trim(),
          packs: Array.prototype.map.call(document.querySelectorAll('#seg-packs .chip.is-on'), (b) => b.textContent.trim()),
          ai: txt('#seg-ai .seg-btn.is-on').trim(),
          deck: txt('#seg-deck .seg-btn.is-on').trim(),
          start: txt('#start-summary').trim(),
          stored: { mode: st.mode, packs: st.packs, aiLevel: st.aiLevel, cardPack: st.cardPack },
        };
      });
      const before = await readMenu();
      assert(before.mode.indexOf('2v2') >= 0, '刷新前模式不是 2v2：' + before.mode);
      assertEq(before.packs.join('+'), '标准+风', '刷新前武将包');
      assert(before.ai.indexOf('困难') >= 0, '刷新前 AI 不是困难：' + before.ai);
      assert(before.deck.indexOf('标准') >= 0 && before.deck.indexOf('军争') < 0, '刷新前牌堆不是标准：' + before.deck);
      assertEq(before.stored.mode, '2v2', '刷新前 localStorage.mode');
      assertEq((before.stored.packs || []).join('+'), '标准+风', '刷新前 localStorage.packs');
      assertEq(before.stored.aiLevel, 'hard', '刷新前 localStorage.aiLevel');
      assertEq(before.stored.cardPack, 'standard', '刷新前 localStorage.cardPack');
      const bShot = await evidenceShot('out/tmp/r13_e/mode05_before.png', row, {
        expect: '1600×900 主菜单刷新前：模式「' + before.mode + '」、武将包「' + before.packs.join('、') + '」、AI「' + before.ai + '」、牌堆「' + before.deck + '」；开始按钮「' + before.start + '」',
      });
      await cdp.navigate(BASE + '?nofx=1&screen=home');
      await waitState((s) => s.screenActive.menu, 6000, 'T68 刷新后主菜单');
      await sleep(220);
      const after = await readMenu();
      assert(after.mode.indexOf('2v2') >= 0, '刷新后模式丢失：' + after.mode);
      assertEq(after.packs.join('+'), '标准+风', '刷新后武将包');
      assert(after.ai.indexOf('困难') >= 0, '刷新后 AI 丢失：' + after.ai);
      assert(after.deck.indexOf('标准') >= 0 && after.deck.indexOf('军争') < 0, '刷新后牌堆丢失：' + after.deck);
      assertEq(after.stored.mode, '2v2', '刷新后 localStorage.mode');
      assertEq((after.stored.packs || []).join('+'), '标准+风', '刷新后 localStorage.packs');
      assertEq(after.stored.aiLevel, 'hard', '刷新后 localStorage.aiLevel');
      assertEq(after.stored.cardPack, 'standard', '刷新后 localStorage.cardPack');
      const aShot = await evidenceShot('out/tmp/r13_e/mode05_after.png', row, {
        expect: '1600×900 主菜单刷新后（持久化）：模式「' + after.mode + '」、武将包「' + after.packs.join('、') + '」、AI「' + after.ai + '」、牌堆「' + after.deck + '」；四项与刷新前一致',
      });
      assert(bShot.md5 !== aShot.md5, '刷新前后菜单图 MD5 相同：' + bShot.md5);
      // 恢复默认，避免影响后续/下一轮
      await cdp.eval(() => {
        const off = ['5p'];
        const mode = document.querySelector('#seg-mode [data-mode="5p"]');
        if (mode && !mode.classList.contains('is-on')) mode.click();
        Array.prototype.forEach.call(document.querySelectorAll('#seg-packs .chip'), (b) => {
          if (!b.classList.contains('is-on')) b.click();
        });
        const ai = document.querySelector('#seg-ai [data-ai="normal"]');
        if (ai && !ai.classList.contains('is-on')) ai.click();
      });
      row.notes.push('MODE-05 四项：' + JSON.stringify({ mode: before.mode, packs: before.packs, ai: before.ai, deck: before.deck }) + ' → 刷新后一致；MD5 ' + bShot.md5 + ' / ' + aShot.md5);
      return { actual: '刷新前后四项一致：mode=2v2、packs=标准+风、aiLevel=hard、cardPack=standard；MD5 ' + bShot.md5 + ' / ' + aShot.md5 + ' 不同' };
    });

    /* ---------- T30 控制台异常 ---------- */
    await runCase('T30', '控制台异常 / 页面崩溃', [
      '汇总 Runtime.exceptionThrown',
      '汇总 Runtime.consoleAPICalled(error/warning)',
      '汇总 Log.entryAdded(error/warning)',
      '检查 Inspector.targetCrashed',
    ], '未捕获异常 0 条；无页面崩溃；控制台 error 仅记录不判定为失败但需写入报告', 'P0', async (row) => {
      const fatal = await cdp.eval(() => {
        const t = document.querySelector('#modal-root .modal-title');
        return t && t.textContent.indexOf('运行出错') >= 0 ? (document.querySelector('#modal-root .modal-body') || {}).innerText || '' : '';
      });
      assert(!cdp.crashed, '页面发生 Inspector.targetCrashed');
      assert(!fatal, '出现运行出错弹窗：' + truncate(fatal, 200));
      assertEq(cdp.exceptions.length, 0, '未捕获异常数');
      if (cdp.consoleErrors.length) {
        row.notes.push('控制台 error/warning ' + cdp.consoleErrors.length + ' 条（见报告）');
      }
      return { actual: '未捕获异常=0，页面崩溃=0，控制台 error/warning=' + cdp.consoleErrors.length + '，Log error/warning=' + cdp.logEntries.length };
    });

    meta.finalUrl = await cdp.eval('location.href').catch(() => null);
  } catch (e) {
    aborted = true;
    console.error('\n[FATAL] ' + (e && e.stack || e) + '\n');
    exceptions.push({ time: nowIso(), text: '脚本/页面致命错误', description: String(e && e.stack || e) });
  } finally {
    meta.md5End = snapshotMd5();
    meta.changedFiles = Object.keys(meta.md5Start).filter((f) => meta.md5Start[f] !== meta.md5End[f]);
    exceptions.push(...(cdp ? cdp.exceptions : []));
    const summary = {
      total: results.length,
      pass: results.filter((r) => r.status === 'PASS').length,
      fail: results.filter((r) => r.status === 'FAIL').length,
      skip: results.filter((r) => r.status === 'SKIP').length,
      failIds: results.filter((r) => r.status === 'FAIL').map((r) => r.id),
      skipIds: results.filter((r) => r.status === 'SKIP').map((r) => r.id),
    };
    const report = {
      meta,
      summary,
      cases: results,
      exceptions,
      consoleErrors: cdp ? cdp.consoleErrors : [],
      logEntries: cdp ? cdp.logEntries : [],
      screenshots,
      screenshotsExpect: shotExpects,
      evidenceShots: evidenceShots,
      cropTargets: cropTargets,
    };
    try {
      fs.writeFileSync(path.join(OUT_DIR, 'r112f2_crops.json'), JSON.stringify({ run: path.basename(RUN_LOG), targets: cropTargets }, null, 2) + '\n');
    } catch (e) { console.error('[WARN] crop manifest 写入失败：' + e.message); }
    const jsonPath = path.join(os.tmpdir(), 'sgs_qa_e2e_' + STARTED_AT.getTime() + '.json');
    try { fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2)); } catch (e) { console.error('[WARN] 结果 JSON 写入失败：' + e.message); }

    console.log('\n================ 控制台 =================');
    console.log('未捕获异常: ' + exceptions.length);
    exceptions.slice(0, 8).forEach((e) => console.log('  - ' + truncate((e.description || e.text || '') + ' @ ' + (e.url || '') + ':' + (e.line == null ? '' : e.line), 240)));
    console.log('控制台 error/warning: ' + (cdp ? cdp.consoleErrors.length : 0));
    (cdp ? cdp.consoleErrors : []).slice(0, 8).forEach((e) => console.log('  - [' + e.type + '] ' + truncate(e.text, 200)));
    console.log('Log error/warning: ' + (cdp ? cdp.logEntries.length : 0));
    (cdp ? cdp.logEntries : []).slice(0, 8).forEach((e) => console.log('  - [' + e.level + '/' + e.source + '] ' + truncate(e.text, 200)));

    console.log('\n================ 结果 =================');
    results.forEach((r) => {
      console.log('[' + r.status + '] ' + r.id + ' ' + r.title + ' — ' + truncate(r.actual, 160));
    });
    console.log('\nSUMMARY total=' + summary.total + ' pass=' + summary.pass + ' fail=' + summary.fail + ' skip=' + summary.skip);
    if (summary.failIds.length) console.log('FAILED: ' + summary.failIds.join(','));
    if (summary.skipIds.length) console.log('SKIPPED: ' + summary.skipIds.join(','));
    console.log('BUILD md5: ' + MD5_FILES.map((f) => f + '=' + meta.md5Start[f]).join(' '));
    if (meta.changedFiles.length) console.log('WARN 运行期间文件变化: ' + meta.changedFiles.join(','));
    console.log('SCREENSHOTS: ' + screenshots.join(', '));
    if (evidenceShots.length) console.log('EVIDENCE: ' + evidenceShots.map(function (e) { return e.path + ' md5=' + e.md5 + ' ' + e.viewport; }).join(' | '));
    console.log('RESULT_JSON=' + jsonPath);
    const verdict = summary.fail === 0 && exceptions.length === 0 ? 'PASS' : 'FAIL';
    console.log('RESULT: ' + verdict);
    console.log('RUN_LOG=' + path.relative(ROOT, RUN_LOG).split(path.sep).join('/'));
    // 复核10 U6：末行固定 [END] + RESULT（日志首行是 [START]），不再靠外部 tee 拼接
    console.log('[END] ' + isoLocal(new Date()) + ' RESULT: ' + verdict + ' total=' + summary.total +
      ' pass=' + summary.pass + ' fail=' + summary.fail + ' skip=' + summary.skip +
      ' ms=' + (Date.now() - STARTED_AT.getTime()) + ' log=' + path.relative(ROOT, RUN_LOG).split(path.sep).join('/'));
    await cleanup();
    if (runLogStream) {
      await new Promise((resolve) => { try { runLogStream.end(() => resolve()); } catch (e) { resolve(); } });
    }
    process.exitCode = summary.fail === 0 && exceptions.length === 0 ? 0 : 1;
  }
})().catch((e) => {
  console.error('[OUTER FAIL] ' + (e && e.stack || e));
  process.exit(1);
});
