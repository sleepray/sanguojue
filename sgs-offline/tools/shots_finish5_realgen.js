/* sgs-offline 1.0.8 收尾5 · 任务 3/6：真武将重测截图
 *
 * 目标：用真正拥有技能的武将（关羽/甘宁/张飞，取自 SGS_DATA.GENERALS 的完整对象，
 * 含 id/kingdom/title/skills）重测：
 *   1) 武圣：红色手牌当【杀】（出牌阶段点手牌 → 选目标 → 确认）
 *   2) 武圣：红色装备当【杀】（出牌阶段点装备格 → 选目标 → 确认）
 *   3) 武圣：被【决斗】时从装备格打出【杀】（响应阶段，走引擎 resolveDuel 真实请求）
 *   4) 奇袭：装备区黑色牌当【过河拆桥】（出牌阶段点装备格）
 *   5) 八卦阵：防具栏装备八卦阵、判定浮层出现时截图（不改造武将）
 *
 * 截图规范：JPEG q70、deviceScaleFactor 1、out/ui/b8j/、9b_ 前缀；
 * 每张截图前走 tools/shots_idle.js 的 waitIdle + assertScreen。
 *
 * 用法：
 *   node tools/shots_finish5_realgen.js                 # 全部 9 张
 *   node tools/shots_finish5_realgen.js --only=hand      # 只跑某个场景
 *   QA_BASE=http://127.0.0.1:8899/ node tools/...        # 指定服务地址
 *
 * 证据：/tmp/shots_finish5_evidence.json（每张图的武将 id/技能/操作/几何/空闲断言）
 */
'use strict';

const path = require('path');
const fs = require('fs');
const puppeteer = require(path.join(__dirname, '..', 'node_modules', 'puppeteer-core'));
const idle = require('./shots_idle');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.QA_BASE || 'http://127.0.0.1:8899/';
const OUT_DIR = path.join(__dirname, '..', 'out', 'ui', 'b8j');
const EVIDENCE_PATH = '/tmp/shots_finish5_evidence.json';
const args = new Set(process.argv.slice(2));
const onlyArg = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';

const results = [];
let failures = 0;

function info(msg) { console.log('[info] ' + msg); }
function pass(name, detail) { console.log('[PASS] ' + name + (detail ? ' — ' + detail : '')); results.push({ level: 'PASS', name: name, detail: detail || '' }); }
function fail(name, detail) { failures += 1; console.log('[FAIL] ' + name + (detail ? ' — ' + detail : '')); results.push({ level: 'FAIL', name: name, detail: detail || '' }); }

async function newPage(browser, width, height) {
  const page = await browser.newPage();
  await page.setViewport({ width: width, height: height, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('[pageerror] ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[page-err] ' + m.text()); });
  return page;
}

async function openGame(page, mode, seed) {
  await page.goto(BASE + '?mode=' + mode + '&screen=game&seed=' + seed, { waitUntil: 'networkidle2' });
  const frozen = await idle.waitFrozen(page, 25000);
  if (!frozen.ok) throw new Error('游戏未进入冻结态（mode=' + mode + ' seed=' + seed + '）');
  info('冻结：type=' + frozen.type + ' seat=' + frozen.seat + ' phase=' + frozen.phase);
  const cleared = await idle.waitIdle(page, { timeoutMs: 15000 });
  if (!cleared.ok) throw new Error('冻结后仍有动画残留：' + cleared.residue.join(', '));
  return frozen;
}

/* 页面内测试辅助：只做状态准备和读取，不伪造技能/不改造武将 */
async function installHelpers(page) {
  await page.evaluate(() => {
    window.__f5 = {
      C(name, suit, rank, id) {
        const D = SGS_DATA;
        const def = D.CARDS[name];
        if (!def) throw new Error('未知卡牌 ' + name);
        return { id, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color, nature: def.nature || 'normal' };
      },
      me() { const s = SGS_UI._state(); return s.game.players[s.game.humanSeat]; },
      setGeneral(name) {
        const D = SGS_DATA;
        const gen = D.GENERALS.find((q) => q.name === name);
        if (!gen) throw new Error('SGS_DATA.GENERALS 中找不到 ' + name);
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        me.general = gen;                       // 完整武将对象：id/kingdom/title/skills 全部一致
        me.skills = gen.skills.slice();
        me.kingdom = gen.kingdom;
        me.gender = gen.gender;
        me.maxHp = gen.hp + (me.role === 'lord' ? 1 : 0);
        me.hp = me.maxHp;
        me.slashCount = 0;
        me.flags = me.flags || {};
        return { id: gen.id, name: gen.name, title: gen.title, kingdom: gen.kingdom, skills: gen.skills.slice(), hp: me.hp, maxHp: me.maxHp, pack: gen.pack };
      },
      setPlayState(spec) {
        const me = window.__f5.me();
        me.hand = (spec.hand || []).map((a) => window.__f5.C(a[0], a[1], a[2], a[3]));
        me.equips = {
          weapon: spec.weapon ? window.__f5.C(spec.weapon[0], spec.weapon[1], spec.weapon[2], spec.weapon[3]) : null,
          armor: spec.armor ? window.__f5.C(spec.armor[0], spec.armor[1], spec.armor[2], spec.armor[3]) : null,
          offhorse: spec.offhorse ? window.__f5.C(spec.offhorse[0], spec.offhorse[1], spec.offhorse[2], spec.offhorse[3]) : null,
          defhorse: spec.defhorse ? window.__f5.C(spec.defhorse[0], spec.defhorse[1], spec.defhorse[2], spec.defhorse[3]) : null,
        };
        me.judges = [];
        me.slashCount = 0;
        me.flags = me.flags || {};
        SGS_UI._state().game.emit();
        return { hand: me.hand.map((c) => c.name + '/' + c.suit + c.rank + '#' + c.id), equips: Object.keys(me.equips).filter((k) => me.equips[k]).map((k) => k + ':' + me.equips[k].name + '/' + me.equips[k].suit + me.equips[k].rank) };
      },
      requestPlay(reason) {
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        const acts = g.buildPlayActions(me);
        window.__f5.lastRequest = { actions: acts };
        SGS_UI.request({ type: 'play', player: me, actions: acts, reason: reason || '出牌阶段' }, (ans) => { window.__f5.lastAnswer = ans; });
        return acts.map((a) => ({ kind: a.kind, skill: a.skill || null, as: a.as || null, label: a.label, subcards: a.subcards || [], cands: (a.targetCandidates || []).slice(), minTargets: a.minTargets || 0, maxTargets: a.maxTargets || 0 }));
      },
      click(sel) { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; },
      clickTarget() {
        const el = document.querySelector('#seats .seat-targetable');
        if (!el) return null;
        const seat = el.getAttribute('data-seat');
        el.click();
        return seat;
      },
      clickConfirm() {
        const btn = Array.prototype.slice.call(document.querySelectorAll('#action-bar .bar-btn')).find((b) => /确认/.test(b.textContent) && !b.disabled);
        if (!btn) return false;
        btn.click();
        return true;
      },
      clickResponseConfirm() {
        const btn = document.querySelector('[data-act="resp-confirm"]') || Array.prototype.slice.call(document.querySelectorAll('#action-bar .bar-btn')).find((b) => /打出/.test(b.textContent) && !b.disabled);
        if (!btn) return false;
        btn.click();
        return true;
      },
      startDuel() {
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; const ai = g.players[1 - g.humanSeat] || g.players[1];
        ai.hand = [window.__f5.C('juedou', 'club', 7, 940001)];
        g.agents[g.humanSeat] = { decide: (req) => new Promise((res) => SGS_UI.request(req, res)) };
        g.emit();
        const jd = ai.hand[0];
        window.__f5.duelError = null;
        g.resolveDuel(ai, jd, me).catch((e) => { window.__f5.duelError = e && e.message; });
        return { source: ai.general && ai.general.name, card: jd.name + '/' + jd.suit + jd.rank };
      },
      startJudge(name, armorSpec, judgeSpec) {
        window.__f5.setGeneral(name);
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        me.equips.armor = window.__f5.C(armorSpec[0], armorSpec[1], armorSpec[2], armorSpec[3]);
        g.deck = [window.__f5.C(judgeSpec[0], judgeSpec[1], judgeSpec[2], judgeSpec[3])];
        g.emit();
        window.__f5.judgeError = null;
        g.judge(me, '八卦阵').catch((e) => { window.__f5.judgeError = e && e.message; });
        return { armor: me.equips.armor.name + '/' + me.equips.armor.suit + me.equips.armor.rank };
      },
      snap() {
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        const txt = (sel) => { const el = document.querySelector(sel); return el ? el.textContent.replace(/\s+/g, ' ').trim() : null; };
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
        const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
        const pending = s.pending && s.pending.req;
        return {
          screen: s.screen,
          phase: g.phase,
          general: me.general && { id: me.general.id, name: me.general.name, title: me.general.title, kingdom: me.general.kingdom, skills: me.general.skills },
          me: { name: txt('#me-name'), title: txt('#me-title'), kingdom: txt('#me-kingdom'), hp: me.hp, maxHp: me.maxHp, role: me.role },
          art: (document.querySelector('#me-art img') || {}).src || null,
          skills: Array.prototype.slice.call(document.querySelectorAll('#me-skills [data-skill]')).map((e) => ({ id: e.getAttribute('data-skill'), text: e.textContent.replace(/\s+/g, ' ').trim() })),
          hand: me.hand.map((c) => ({ id: c.id, name: c.name, suit: c.suit, rank: c.rank, color: c.color, cls: (document.querySelector('#hand .hand-card[data-cid="' + c.id + '"]') || {}).className || null })),
          equips: Object.keys(me.equips).filter((k) => me.equips[k]).map((k) => ({ slot: k, id: me.equips[k].id, name: me.equips[k].name, suit: me.equips[k].suit, rank: me.equips[k].rank })),
          equipSlots: Array.prototype.slice.call(document.querySelectorAll('#me-equips .equip-slot')).map((e) => ({ slot: e.getAttribute('data-slot'), cls: e.className, tip: (e.getAttribute('data-tip') || '').split('\n')[0], rect: rect(e) })),
          sel: s.sel && { skill: s.sel.action && s.sel.action.skill, as: s.sel.action && s.sel.action.as, cards: s.sel.cards, targets: s.sel.targets },
          pending: pending && { type: pending.type, need: pending.need, reason: pending.reason, options: (pending.options || []).map((o) => ({ cardId: o.cardId, as: o.as, skill: o.skill })) },
          lastAnswer: window.__f5.lastAnswer || s.lastAnswer || null,
          actionText: txt('#action-bar'),
          actionBtns: Array.prototype.slice.call(document.querySelectorAll('#action-bar .bar-btn')).map((b) => ({ text: b.textContent.replace(/\s+/g, ' ').trim(), disabled: b.disabled, primary: b.className.indexOf('is-primary') >= 0, rect: rect(b) })),
          aim: Array.prototype.slice.call(document.querySelectorAll('#aim-layer path')).filter((p) => p.getAttribute('class')).map((p) => p.getAttribute('class')),
          toast: Array.prototype.slice.call(document.querySelectorAll('.toast-root .toast')).filter(visible).map((t) => t.textContent),
          judge: (() => { const o = document.querySelector('#judge-overlay'); if (!o || !o.classList.contains('is-on')) return null; return { reason: txt('#judge-reason'), who: txt('#judge-who'), name: txt('#judge-name'), suit: txt('#judge-suit'), rank: txt('#judge-rank'), result: txt('#judge-result'), rect: rect(o) }; })(),
          phaseBanner: !!(document.querySelector('#phase-banner.is-on') && visible(document.querySelector('#phase-banner'))),
          lay: { seats: document.querySelectorAll('#seats .seat').length, seatTargetable: document.querySelectorAll('#seats .seat-targetable').length, seatPicked: document.querySelectorAll('#seats .seat-picked').length },
          logTail: (g.logs || []).slice(-6).map((l) => l.text),
        };
      },
    };
  });
}

async function captureScene(page, name, opts) {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, name);
  const snapBefore = await page.evaluate(() => __f5.snap());
  const cap = await idle.capture(page, file, Object.assign({ scene: 'game' }, opts));
  const snapAfter = await page.evaluate(() => __f5.snap());
  return { file: file, name: name, snapBefore: snapBefore, snapAfter: snapAfter, capture: cap };
}

function rel(p) { return path.relative(path.join(__dirname, '..'), p).split(path.sep).join('/'); }

function recordShot(sceneKey, vp, shot, checks, extra) {
  const ok = checks.every((c) => c.ok);
  const cap = shot.capture;
  const entry = {
    scene: sceneKey,
    viewport: vp,
    file: rel(shot.file),
    bytes: cap && cap.bytes,
    generatedAt: cap && cap.generatedAt,
    ok: ok && cap && cap.ok,
    screenshot: cap,
    checks: checks,
    state: shot.snapAfter,
    extra: extra || null,
  };
  return entry;
}

function C(list, cond, msg, detail) {
  return { ok: !!cond, msg: msg, detail: detail == null ? null : detail };
}

const IDENTITY = {
  '关羽': { id: 2, kingdom: '蜀', title: '美髯公', skills: ['wusheng'], art: '/002.png' },
  '甘宁': { id: 9, kingdom: '吴', title: '锦帆游侠', skills: ['qixi'], art: '/009.png' },
  '张飞': { id: 3, kingdom: '蜀', title: '万夫不当', skills: ['paoxiao'], art: '/003.png' },
};

function identityChecks(snap, expect, label) {
  const g = snap.general || {};
  const art = String(snap.art || '');
  return [
    C(null, g.id === expect.id, label + '：me.general.id 应为 ' + expect.id, g.id),
    C(null, g.name === label, label + '：me.general.name', g.name),
    C(null, g.kingdom === expect.kingdom, label + '：势力', g.kingdom),
    C(null, g.title === expect.title, label + '：称号', g.title),
    C(null, JSON.stringify((g.skills || []).slice()) === JSON.stringify(expect.skills), label + '：技能定义', (g.skills || []).slice()),
    C(null, art.indexOf(expect.art) >= 0, label + '：立绘应为 assets/big/' + expect.art.slice(1), art),
    C(null, snap.me && snap.me.name === label, label + '：头像下姓名', snap.me && snap.me.name),
    C(null, snap.me && snap.me.title === expect.title, label + '：头像下称号', snap.me && snap.me.title),
    C(null, snap.me && snap.me.kingdom === expect.kingdom, label + '：势力标记', snap.me && snap.me.kingdom),
    C(null, (snap.skills || []).some((s) => expect.skills.indexOf(s.id) >= 0), label + '：技能栏含 ' + expect.skills.join('/'), (snap.skills || []).map((s) => s.id)),
  ];
}

/* ============================ 场景 ============================ */

async function sceneHandWusheng(browser, vp) {
  const page = await newPage(browser, vp[0], vp[1]);
  try {
    await openGame(page, '1v1', 11);
    await installHelpers(page);
    const gen = await page.evaluate(() => __f5.setGeneral('关羽'));
    const state = await page.evaluate(() => __f5.setPlayState({ hand: [['shan', 'heart', 2, 930001], ['tao', 'diamond', 9, 930002]] }));
    info('手牌武圣：' + JSON.stringify(gen) + ' 手牌=' + state.hand.join('、'));
    const acts = await page.evaluate(() => __f5.requestPlay('出牌阶段'));
    const wusheng = acts.filter((a) => a.skill === 'wusheng' && a.as === 'sha');
    const preIdle = await idle.waitIdle(page, { timeoutMs: 15000 });
    const clicked = await page.evaluate(() => __f5.click('#hand .hand-card'));
    await idle.sleep(300);
    const afterCard = await page.evaluate(() => __f5.snap());
    const target = await page.evaluate(() => __f5.clickTarget());
    await idle.sleep(300);
    const afterTarget = await page.evaluate(() => __f5.snap());
    const strictAimProbe = await idle.idleResidue(page, {});
    const shot = await captureScene(page, '9b_wusheng_hand_' + vp[0] + 'x' + vp[1] + '.jpg', { allowSelectionAim: true });
    const confirmed = await page.evaluate(() => __f5.clickConfirm());
    await idle.sleep(250);
    const ans = await page.evaluate(() => window.__f5.lastAnswer || SGS_UI._state().lastAnswer);
    const checks = [
      C(null, preIdle.ok, '注入 play 请求后空闲', preIdle.residue),
      C(null, state.hand.length === 2 && state.hand[0].indexOf('shan/heart2') === 0 && state.hand[1].indexOf('tao/diamond9') === 0, '手牌为红色【闪】♥2、【桃】♦9', state.hand),
      C(null, wusheng.length === 2, '引擎 buildPlayActions 为两张红牌生成武圣【杀】动作', wusheng.map((a) => a.label + '#' + a.subcards.join(',') + ' cands=' + a.cands.join(','))),
      C(null, clicked, '点手牌', clicked),
      C(null, afterCard.sel && afterCard.sel.skill === 'wusheng' && afterCard.sel.as === 'sha', '点手牌后 sel.action = 武圣【杀】', afterCard.sel),
      C(null, /【武圣】【杀】/.test(afterCard.actionText || ''), '操作条显示【武圣】【杀】', afterCard.actionText),
      C(null, target != null && afterTarget.sel && afterTarget.sel.targets.length === 1, '选中目标座位', { target: target, sel: afterTarget.sel }),
      C(null, afterTarget.actionBtns.some((b) => /确认/.test(b.text) && !b.disabled), '确认按钮可点', afterTarget.actionBtns),
      C(null, afterTarget.hand[0].cls.indexOf('is-selected') >= 0, '手牌【闪】为选中态', afterTarget.hand[0].cls),
      C(null, shot.capture.ok, '截图空闲断言', shot.capture.idle && shot.capture.idle.residue),
      C(null, shot.capture.screen.ok, '场景断言 game', shot.capture.screen),
      C(null, confirmed, '点击确认提交', confirmed),
      C(null, ans && ans.as === 'sha' && ans.skill === 'wusheng' && ans.subcards && ans.subcards[0] === 930001 && ans.targets && ans.targets.length === 1, '提交答案 = 武圣【杀】+红桃【闪】+目标', ans),
      ...identityChecks(afterTarget, IDENTITY['关羽'], '关羽'),
      C(null, (afterTarget.toast || []).length === 0, '全程无「这张牌现在不能使用」等 toast', afterTarget.toast),
    ];
    return recordShot('wusheng_hand', vp.join('x'), shot, checks, { general: gen, actions: acts, target: target, answer: ans, strictIdleProbe: strictAimProbe.residue, strictIdleAim: strictAimProbe.detail.aim });
  } finally { await page.close(); }
}

async function sceneEquipWusheng(browser, vp) {
  const page = await newPage(browser, vp[0], vp[1]);
  try {
    await openGame(page, '1v1', 12);
    await installHelpers(page);
    const gen = await page.evaluate(() => __f5.setGeneral('关羽'));
    const state = await page.evaluate(() => __f5.setPlayState({ hand: [['tao', 'diamond', 3, 930011]], weapon: ['qilin', 'heart', 5, 930012] }));
    info('装备武圣：' + JSON.stringify(gen) + ' 装备=' + state.equips.join('、'));
    const acts = await page.evaluate(() => __f5.requestPlay('出牌阶段'));
    const equipAct = acts.find((a) => a.skill === 'wusheng' && a.as === 'sha' && a.subcards.indexOf(930012) >= 0);
    const preIdle = await idle.waitIdle(page, { timeoutMs: 15000 });
    const clicked = await page.evaluate(() => __f5.click('#me-equips [data-slot="weapon"]'));
    await idle.sleep(300);
    const afterCard = await page.evaluate(() => __f5.snap());
    const target = await page.evaluate(() => __f5.clickTarget());
    await idle.sleep(300);
    const afterTarget = await page.evaluate(() => __f5.snap());
    const strictAimProbe = await idle.idleResidue(page, {});
    const shot = await captureScene(page, '9b_wusheng_equip_play_' + vp[0] + 'x' + vp[1] + '.jpg', { allowSelectionAim: true });
    const confirmed = await page.evaluate(() => __f5.clickConfirm());
    await idle.sleep(250);
    const ans = await page.evaluate(() => window.__f5.lastAnswer || SGS_UI._state().lastAnswer);
    const weaponSlot = (afterTarget.equipSlots || []).find((s) => s.slot === 'weapon') || {};
    const checks = [
      C(null, preIdle.ok, '注入 play 请求后空闲', preIdle.residue),
      C(null, !!equipAct, '引擎为装备区麒麟弓♥5生成武圣【杀】动作', acts.filter((a) => a.skill === 'wusheng')),
      C(null, clicked, '点装备区武器格', clicked),
      C(null, afterCard.sel && afterCard.sel.skill === 'wusheng' && afterCard.sel.as === 'sha' && afterCard.sel.cards[0] === 930012, '点装备格后 sel = 武圣【杀】+装备牌 id', afterCard.sel),
      C(null, /【武圣】【杀】/.test(afterCard.actionText || ''), '操作条显示【武圣】【杀】', afterCard.actionText),
      C(null, /is-picked/.test(weaponSlot.cls || ''), '装备格为已选态 is-picked', weaponSlot),
      C(null, /麒麟弓/.test(weaponSlot.tip || ''), '装备格显示麒麟弓', weaponSlot.tip),
      C(null, target != null && afterTarget.sel.targets.length === 1, '选中目标座位', { target: target, sel: afterTarget.sel }),
      C(null, afterTarget.actionBtns.some((b) => /确认/.test(b.text) && !b.disabled), '确认按钮可点', afterTarget.actionBtns),
      C(null, shot.capture.ok, '截图空闲断言', shot.capture.idle && shot.capture.idle.residue),
      C(null, shot.capture.screen.ok, '场景断言 game', shot.capture.screen),
      C(null, confirmed, '点击确认提交', confirmed),
      C(null, ans && ans.as === 'sha' && ans.skill === 'wusheng' && ans.subcards && ans.subcards[0] === 930012 && ans.targets && ans.targets.length === 1, '提交答案 = 武圣【杀】+装备区麒麟弓♥5+目标', ans),
      ...identityChecks(afterTarget, IDENTITY['关羽'], '关羽'),
      C(null, (afterTarget.toast || []).length === 0, '全程无错误 toast', afterTarget.toast),
    ];
    return recordShot('wusheng_equip_play', vp.join('x'), shot, checks, { general: gen, actions: acts, target: target, answer: ans, strictIdleProbe: strictAimProbe.residue, strictIdleAim: strictAimProbe.detail.aim });
  } finally { await page.close(); }
}

async function sceneEquipResponse(browser, vp) {
  const page = await newPage(browser, vp[0], vp[1]);
  try {
    await openGame(page, '1v1', 13);
    await installHelpers(page);
    const gen = await page.evaluate(() => __f5.setGeneral('关羽'));
    const state = await page.evaluate(() => __f5.setPlayState({ hand: [['tao', 'diamond', 3, 930021]], weapon: ['qilin', 'heart', 5, 930022] }));
    const duel = await page.evaluate(() => __f5.startDuel());
    const ready = await idle.waitFor(page, () => page.evaluate(() => {
      const s = SGS_UI._state(); const r = s.pending && s.pending.req;
      return !!(r && r.type === 'response' && r.need === 'sha' && /决斗/.test(r.reason || ''));
    }), 8000, 100);
    const req = await page.evaluate(() => { const r = SGS_UI._state().pending.req; return { type: r.type, need: r.need, reason: r.reason, options: (r.options || []).map((o) => ({ cardId: o.cardId, as: o.as, skill: o.skill })) }; });
    info('决斗响应：' + JSON.stringify(duel) + ' pending=' + JSON.stringify(req));
    const clicked = await page.evaluate(() => __f5.click('#me-equips [data-slot="weapon"]'));
    await idle.sleep(300);
    const afterPick = await page.evaluate(() => __f5.snap());
    const shot = await captureScene(page, '9b_wusheng_equip_resp_' + vp[0] + 'x' + vp[1] + '.jpg', {});
    const submitted = await page.evaluate(() => __f5.clickResponseConfirm());
    const done = await idle.waitFor(page, () => page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      return !me.equips.weapon && (g.logs || []).some((l) => /打出/.test(l.text) && /武圣/.test(l.text));
    }), 4000, 100);
    const after = await page.evaluate(() => __f5.snap());
    const weaponSlot = (afterPick.equipSlots || []).find((s) => s.slot === 'weapon') || {};
    const checks = [
      C(null, ready, '引擎 resolveDuel 发出真实【决斗】响应请求', req),
      C(null, req.type === 'response' && req.need === 'sha' && /【决斗】/.test(req.reason || ''), '响应请求为【决斗】打出【杀】', req),
      C(null, req.options.some((o) => o.cardId === 930022 && o.as === 'sha' && o.skill === 'wusheng'), '响应选项含装备区麒麟弓的武圣【杀】', req.options),
      C(null, clicked, '点装备区武器格', clicked),
      C(null, /is-picked/.test(weaponSlot.cls || ''), '装备格为已选态 is-picked', weaponSlot),
      C(null, /已选：麒麟弓/.test(afterPick.actionText || ''), '操作条显示已选装备牌', afterPick.actionText),
      C(null, afterPick.actionBtns.some((b) => /打出/.test(b.text) && !b.disabled), '「打出」按钮可点', afterPick.actionBtns),
      C(null, shot.capture.ok, '截图空闲断言（响应态无瞄准线）', shot.capture.idle && shot.capture.idle.residue),
      C(null, shot.capture.screen.ok, '场景断言 game', shot.capture.screen),
      C(null, submitted, '点击「打出」', submitted),
      C(null, done, '引擎接受装备牌作为武圣【杀】并写入战报', after.logTail),
      C(null, after.lastAnswer && after.lastAnswer.cardId === 930022 && after.lastAnswer.as === 'sha' && after.lastAnswer.skill === 'wusheng', '响应答案 = 麒麟弓/当杀/武圣', after.lastAnswer),
      ...identityChecks(afterPick, IDENTITY['关羽'], '关羽'),
      C(null, (afterPick.toast || []).length === 0, '全程无错误 toast', afterPick.toast),
    ];
    return recordShot('wusheng_equip_resp', vp.join('x'), shot, checks, { general: gen, duel: duel, request: req, answer: after.lastAnswer, logTail: after.logTail, weaponAfter: (after.equips || []).map((e) => e.slot) });
  } finally { await page.close(); }
}

async function sceneEquipQixi(browser, vp) {
  const page = await newPage(browser, vp[0], vp[1]);
  try {
    await openGame(page, '1v1', 14);
    await installHelpers(page);
    const gen = await page.evaluate(() => __f5.setGeneral('甘宁'));
    const state = await page.evaluate(() => __f5.setPlayState({ hand: [['tao', 'diamond', 3, 930031]], weapon: ['qinggang', 'spade', 6, 930032] }));
    info('装备奇袭：' + JSON.stringify(gen) + ' 装备=' + state.equips.join('、'));
    const acts = await page.evaluate(() => __f5.requestPlay('出牌阶段'));
    const qixiAct = acts.find((a) => a.skill === 'qixi' && a.as === 'guohe' && a.subcards.indexOf(930032) >= 0);
    const preIdle = await idle.waitIdle(page, { timeoutMs: 15000 });
    const clicked = await page.evaluate(() => __f5.click('#me-equips [data-slot="weapon"]'));
    await idle.sleep(300);
    const afterCard = await page.evaluate(() => __f5.snap());
    const target = await page.evaluate(() => __f5.clickTarget());
    await idle.sleep(300);
    const afterTarget = await page.evaluate(() => __f5.snap());
    const strictAimProbe = await idle.idleResidue(page, {});
    const shot = await captureScene(page, '9b_qixi_equip_play_' + vp[0] + 'x' + vp[1] + '.jpg', { allowSelectionAim: true });
    const confirmed = await page.evaluate(() => __f5.clickConfirm());
    await idle.sleep(250);
    const ans = await page.evaluate(() => window.__f5.lastAnswer || SGS_UI._state().lastAnswer);
    const weaponSlot = (afterTarget.equipSlots || []).find((s) => s.slot === 'weapon') || {};
    const checks = [
      C(null, preIdle.ok, '注入 play 请求后空闲', preIdle.residue),
      C(null, state.equips.some((e) => /weapon:qinggang\/spade6/.test(e)), '武器栏为黑色青釭剑♠6', state.equips),
      C(null, !!qixiAct, '引擎为装备区黑牌生成奇袭【过河拆桥】动作', acts.filter((a) => a.skill === 'qixi')),
      C(null, clicked, '点装备区武器格', clicked),
      C(null, afterCard.sel && afterCard.sel.skill === 'qixi' && afterCard.sel.as === 'guohe' && afterCard.sel.cards[0] === 930032, '点装备格后 sel = 奇袭【过河拆桥】+装备牌 id', afterCard.sel),
      C(null, /【奇袭】【过河拆桥】/.test(afterCard.actionText || ''), '操作条显示【奇袭】【过河拆桥】', afterCard.actionText),
      C(null, /is-picked/.test(weaponSlot.cls || ''), '装备格为已选态 is-picked', weaponSlot),
      C(null, /青釭剑/.test(weaponSlot.tip || ''), '装备格显示青釭剑 ♠6', weaponSlot.tip),
      C(null, target != null && afterTarget.sel.targets.length === 1, '选中目标座位', { target: target, sel: afterTarget.sel }),
      C(null, afterTarget.actionBtns.some((b) => /确认/.test(b.text) && !b.disabled), '确认按钮可点', afterTarget.actionBtns),
      C(null, shot.capture.ok, '截图空闲断言', shot.capture.idle && shot.capture.idle.residue),
      C(null, shot.capture.screen.ok, '场景断言 game', shot.capture.screen),
      C(null, confirmed, '点击确认提交', confirmed),
      C(null, ans && ans.as === 'guohe' && ans.skill === 'qixi' && ans.subcards && ans.subcards[0] === 930032, '提交答案 = 奇袭【过河拆桥】+装备区黑牌', ans),
      ...identityChecks(afterTarget, IDENTITY['甘宁'], '甘宁'),
      C(null, (afterTarget.toast || []).length === 0, '全程无错误 toast', afterTarget.toast),
    ];
    return recordShot('qixi_equip_play', vp.join('x'), shot, checks, { general: gen, actions: acts, target: target, answer: ans, strictIdleProbe: strictAimProbe.residue, strictIdleAim: strictAimProbe.detail.aim });
  } finally { await page.close(); }
}

async function sceneJudgeBagua(browser, vp) {
  const page = await newPage(browser, vp[0], vp[1]);
  try {
    await openGame(page, '8p', 15);
    await installHelpers(page);
    const gen = await page.evaluate(() => __f5.setGeneral('张飞'));
    const started = await page.evaluate(() => __f5.startJudge('张飞', ['bagua', 'spade', 2, 930041], ['tao', 'heart', 9, 930042]));
    const shown = await idle.waitFor(page, () => page.evaluate(() => !!document.querySelector('#judge-overlay.is-on')), 5000, 50);
    await idle.sleep(560); // judgeFlipIn .48s
    const snap = await page.evaluate(() => __f5.snap());
    const shot = await captureScene(page, '9b_judge_bagua_' + vp[0] + 'x' + vp[1] + '.jpg', { allowJudge: true });
    const armorSlot = (snap.equipSlots || []).find((s) => s.slot === 'armor') || {};
    const checks = [
      C(null, shown, '判定浮层出现', shown),
      C(null, snap.judge && /八卦阵/.test(snap.judge.reason || ''), '判定浮层原因=八卦阵', snap.judge),
      C(null, snap.judge && snap.judge.name === '桃' && snap.judge.suit === '♥' && snap.judge.rank === '9', '判定牌=【桃】♥9', snap.judge),
      C(null, snap.judge && /判定成功/.test(snap.judge.result || ''), '判定结果=红色判定成功视为【闪】', snap.judge && snap.judge.result),
      C(null, /is-filled/.test(armorSlot.cls || ''), '八卦阵装备在防具栏', armorSlot),
      C(null, /八卦阵/.test(armorSlot.tip || ''), '防具栏 tooltip=八卦阵', armorSlot.tip),
      C(null, shot.capture.ok, '截图空闲断言（允许判定浮层）', shot.capture.idle && shot.capture.idle.residue),
      C(null, shot.capture.screen.ok, '场景断言 game', shot.capture.screen),
      ...identityChecks(snap, IDENTITY['张飞'], '张飞'),
      C(null, snap.phaseBanner === false, '无阶段大字', snap.phaseBanner),
    ];
    return recordShot('judge_bagua', vp.join('x'), shot, checks, { general: gen, armor: started.armor, judge: snap.judge });
  } finally { await page.close(); }
}

/* ============================ 主流程 ============================ */

(async () => {
  const t0 = Date.now();
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const tasks = [
    { key: 'hand', vps: [[1280, 800], [997, 448]], run: sceneHandWusheng },
    { key: 'equip', vps: [[1280, 800], [997, 448]], run: sceneEquipWusheng },
    { key: 'resp', vps: [[1280, 800], [997, 448]], run: sceneEquipResponse },
    { key: 'qixi', vps: [[1280, 800], [997, 448]], run: sceneEquipQixi },
    { key: 'judge', vps: [[1280, 800]], run: sceneJudgeBagua },
  ];
  try {
    for (const task of tasks) {
      if (onlyArg && task.key !== onlyArg) continue;
      for (const vp of task.vps) {
        console.log('\n=== ' + task.key + ' ' + vp.join('x') + ' ===');
        try {
          const entry = await task.run(browser, vp);
          const bad = (entry.checks || []).filter((c) => !c.ok);
          const label = task.key + ' ' + vp.join('x');
          if (bad.length) {
            failures += 1;
            const detail = bad.map((b) => b.msg + '=' + JSON.stringify(b.detail)).join('；');
            console.log('[FAIL] ' + label + ' — ' + detail);
            results.push({ level: 'FAIL', name: label, detail: detail, entry: entry });
          } else {
            pass(label, rel(entry.file) + ' (' + entry.bytes + ' bytes)');
            results.push({ level: 'PASS', name: label, detail: rel(entry.file), entry: entry });
          }
        } catch (e) {
          fail(task.key + ' ' + vp.join('x'), '异常：' + (e && e.message));
          console.error(e);
        }
      }
    }
  } finally {
    await browser.close();
  }

  const shots = results.filter((r) => r.entry).map((r) => r.entry);
  const evidence = {
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - t0,
    base: BASE,
    chrome: CHROME,
    outDir: rel(OUT_DIR),
    results: results.map((r) => ({ level: r.level, name: r.name, detail: r.detail })),
    shots: shots,
    failures: failures,
  };
  fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 1));
  console.log('\n===== 汇总 =====');
  shots.forEach((s) => console.log((s.ok ? 'PASS' : 'FAIL') + '  ' + s.file + '  ' + (s.bytes || 0) + 'B  ' + (s.generatedAt || '')));
  console.log('证据：' + EVIDENCE_PATH);
  console.log('用时：' + Math.round((Date.now() - t0) / 1000) + 's，失败 ' + failures);
  if (failures) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exit(1); });
