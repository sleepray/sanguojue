#!/usr/bin/env node
/* 困难档推演检查（约 1 分钟）
 * 用法：node tools/audit_plan.js
 *   A 推演副本与真实暗牌、暗身份无关：打乱后副本和决定都不变
 *   B 推演不改真实对局，也不动真实对局的随机数
 *   C 只有困难档推演，内奸和 5p 单将主公不推演
 *   D 各模式整局推演不出错
 *   E 界面对局有思考时限；对局结束、推演出错时用规则首选
 * 每组都有对照：故意改坏时必须能查出来。
 */
'use strict';
const path = require('path');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'ai']) require(path.join(__dirname, '..', 'js', f + '.js'));
const SGS = globalThis.SGS, { Game, AI } = SGS;
let ok = 0, bad = 0;
const check = (name, pass, note) => { if (pass) ok++; else bad++; console.log((pass ? 'PASS ' : 'FAIL ') + name + (note ? ' | ' + note : '')); };

const state = (g) => JSON.stringify([g.players.map((p) => [p.hp, p.role, p.revealed, p.hand, p.equips, p.judges, p.marks, p.flags, p.used, p.skip, p.skills, p.alive]),
  g.deck, g.discardPile, g.turnCount, g.currentSeat, g.phase, g.over, g.cardSeq, g.logs.length, g.recent.length]);
const view = (s) => JSON.stringify([s.players.map((p) => [p.hp, p.role, p.hand, p.equips, p.marks]), s.deck, s.discardPile]);

// 打乱真实暗牌与暗身份（只动 seat 看不见的部分），返回还原函数
function scramble(g, seat) {
  const me = g.players[seat], undo = [], pool = g.deck.slice(), hands = [];
  const deck0 = g.deck; undo.push(() => { g.deck = deck0; });
  for (const q of g.players) {
    if (q.seat === seat || g.canSeeHand(me, q)) continue;
    for (const [o, k] of [[q, 'hand'], [q.marks, 'stars'], [q.marks, 'exile']]) {
      if (!o || !Array.isArray(o[k]) || !o[k].length) continue;
      const old = o[k]; hands.push([o, k, old.length]); pool.push(...old); undo.push(() => { o[k] = old; });
    }
  }
  pool.reverse(); pool.push(...pool.splice(0, 7));
  for (const [o, k, n] of hands) o[k] = pool.splice(0, n);
  g.deck = pool;
  if (g.mode === '5p' || g.mode === '8p') {
    const hid = g.players.filter((q) => q.seat !== seat && q.seat !== g.lordSeat && !q.revealed), r = hid.map((q) => q.role);
    hid.forEach((q, i) => { const old = q.role; q.role = r[(i + 1) % r.length]; undo.push(() => { q.role = old; }); });
  }
  return () => undo.forEach((f) => f());
}

// 跑一局普通档，在若干个出牌时机停下来做检查
async function visit(mode, seed, dual, every, fn) {
  const g = new Game({ mode, seed, humanSeat: -1, dual, cardPack: 'full' });
  let n = 0;
  g.agents = Array.from({ length: SGS.MODES[mode].roles.length }, (_, s) => {
    const ai = new AI(g, s, { speed: 0, level: 'normal' });
    return { decide: async (req) => { if (req.type === 'play' && ++n % every === 0) await fn(g, s, req, ai); return ai.decide(req); } };
  });
  await g.start();
  return g;
}
const hardAt = (g, s, ai) => { const h = new AI(g, s, { speed: 0, level: 'hard' }); h.infer = { scores: Object.assign({}, ai.infer && ai.infer.scores), seen: new WeakSet(), turn: g.turnCount }; return h; };
const candsOf = (h, req) => {
  h._playActions = req.actions || [];
  const r = h._playActions.filter((a) => a.kind !== 'end').map((a) => ({ a, s: h.scoreAction(a) })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s);
  return h.planCandidates(r);
};

(async () => {
  const real = Game.prototype.imagineFor;
  const GAMES = [['8p', 11, false], ['5p', 12, true], ['2v2', 13, false], ['3v3', 14, false], ['ddz', 15, false], ['1v1', 16, false]];
  let spots = 0, diffView = 0, diffPick = 0, picks = 0, mutated = 0, rngMoved = 0, ctlView = 0;
  // 对照：不重排、直接照搬真实暗牌的「偷看版」
  const peek = function (seat, seed, scores) {
    const s = real.call(this, seat, seed, scores);
    s.players.forEach((q, i) => { q.hand = JSON.parse(JSON.stringify(this.players[i].hand)); q.role = this.players[i].role; });
    s.deck = JSON.parse(JSON.stringify(this.deck));
    return s;
  };
  for (const [mode, seed, dual] of GAMES) {
    await visit(mode, seed, dual, 9, async (g, s, req, ai) => {
      spots++;
      const sc = Object.assign({}, ai.infer && ai.infer.scores), before = state(g), rng0 = g.rng;
      let used = 0; g.rng = function () { used++; return rng0(); };
      const a = view(g.imagineFor(s, 77, sc)), a2 = view(peek.call(g, s, 77, sc));
      let pa = null, cands = null;
      if (spots % 3 === 0 && !g.over) {
        const h = hardAt(g, s, ai); cands = candsOf(h, req); used = 0;
        if (cands.length > 1) { pa = JSON.stringify(await h.planPlay(cands)); picks++; }
      }
      if (state(g) !== before) mutated++;
      if (used) rngMoved++;
      const undo = scramble(g, s);
      if (view(g.imagineFor(s, 77, sc)) !== a) diffView++;
      if (view(peek.call(g, s, 77, sc)) !== a2) ctlView++;
      if (pa) { const p2 = JSON.stringify(await hardAt(g, s, ai).planPlay(cands)); if (p2 !== pa) diffPick++; }
      undo(); g.rng = rng0;
    });
  }
  check('A1 打乱暗牌和暗身份，推演副本不变', spots > 20 && diffView === 0, spots + ' 个局面，变化 ' + diffView);
  check('A2 打乱后最终决定不变', picks > 5 && diffPick === 0, picks + ' 次决定，变化 ' + diffPick);
  check('A3 对照：偷看版副本必须查得出', ctlView > spots * 0.9, ctlView + '/' + spots);
  check('B1 推演不改真实对局', mutated === 0, '被改 ' + mutated);
  check('B2 推演不动真实对局的随机数', rngMoved === 0, '被动 ' + rngMoved);
  {
    const g = new Game({ mode: '1v1', seed: 3, humanSeat: -1 }); g.agents = [0, 1].map((s) => new AI(g, s, { speed: 0 }));
    await g.start(); const b = state(g); g.players[0].hp += 1;
    check('B3 对照：真实对局被改必须查得出', state(g) !== b);
  }

  // C：整局统计哪些座位推演过
  const planned = async (level, force, mode, dual) => {
    const out = new Set(), p0 = AI.prototype.planPlay, s0 = AI.prototype.searches;
    AI.prototype.planPlay = async function (c) { out.add(this.p.role); return c[0]; };
    if (force) AI.prototype.searches = function () { return !!this.level.search; };
    try {
      for (const seed of [21, 22, 23]) {
        const g = new Game({ mode: mode || '8p', seed, humanSeat: -1, dual: !!dual });
        g.agents = Array.from({ length: SGS.MODES[g.mode].roles.length }, (_, s) => new AI(g, s, { speed: 0, level }));
        await g.start();
      }
    } finally { AI.prototype.planPlay = p0; AI.prototype.searches = s0; }
    return out;
  };
  const eh = await planned('hard'), en = await planned('normal'), ee = await planned('easy'), ef = await planned('hard', true);
  check('C1 困难档反贼推演', eh.has('rebel'), [...eh].join('、'));
  check('C2 内奸不推演', !eh.has('renegade'));
  check('C3 普通、简单档不推演', en.size === 0 && ee.size === 0);
  check('C4 对照：放开限制后内奸会被查到', ef.has('renegade'));
  const f1 = await planned('hard', false, '5p'), f2 = await planned('hard', false, '5p', true), f3 = await planned('hard', true, '5p');
  check('C5 只有 5p 单将的主公不推演', !f1.has('lord') && f1.has('rebel') && f1.has('loyalist') && f2.has('lord') && eh.has('lord'));
  check('C6 对照：放开限制后 5p 单将主公会被查到', f3.has('lord'));

  // D：各模式困难档整局
  Object.assign(AI.planStat, { calls: 0, changed: 0, cut: 0, errors: 0, maxMs: 0 });
  let over = 0;
  for (const [mode, seed, dual] of [['1v1', 31, false], ['ddz', 32, false], ['2v2', 33, true], ['5p', 34, false], ['1v1', 35, true]]) {
    const g = new Game({ mode, seed, humanSeat: -1, dual, cardPack: 'full' });
    g.agents = Array.from({ length: SGS.MODES[mode].roles.length }, (_, s) => new AI(g, s, { speed: 0, level: 'hard' }));
    await g.start(); if (g.over) over++;
  }
  const st = Object.assign({}, AI.planStat);
  check('D1 困难档整局正常结束且推演不出错', over === 5 && st.errors === 0 && st.calls > 50, JSON.stringify(st));
  check('D2 推演确实会改主意', st.changed > 0, st.changed + '/' + st.calls);

  // E：时限、结束、出错
  {
    let g0, seat0, cands0;
    await visit('5p', 41, false, 3, async (g, s, req, ai) => {
      if (cands0 || !hardAt(g, s, ai).searches()) return;
      const h = hardAt(g, s, ai), c = candsOf(h, req);
      if (c.length < 3) return;
      cands0 = c; g0 = g; seat0 = s;
      const live = hardAt(g, s, ai); live.speed = 1;
      Game.prototype.imagineFor = function (...a) { const t = Date.now(); while (Date.now() - t < 40) { /* 模拟很慢的手机 */ } return real.apply(this, a); };
      let beats = 0; const timer = setInterval(() => { beats++; }, 5);
      const t0 = Date.now(), r = await live.planPlay(c), ms = Date.now() - t0;
      clearInterval(timer);
      Game.prototype.imagineFor = real;
      check('E1 很慢的设备上到时限就停，并用规则首选', ms < 800 && r === c[0], ms + ' ms');
      check('E2 思考时让出主线程（界面不卡死）', beats >= 5, '期间定时器跑了 ' + beats + ' 次');
      Game.prototype.imagineFor = () => { throw new Error('故意出错'); };
      const w = console.warn; console.warn = () => {}; const e0 = AI.planStat.errors;
      const r2 = await hardAt(g, s, ai).planPlay(c);
      console.warn = w; Game.prototype.imagineFor = real;
      check('E3 推演出错时用规则首选，并记下错误', r2 === c[0] && AI.planStat.errors === e0 + 1);
    });
    const live = new AI(g0, seat0, { speed: 1, level: 'hard' });
    live.infer = { scores: {}, seen: new WeakSet(), turn: 0 };
    const slice = Date.now(), r = await live.planPlay(cands0);
    check('E4 对局已结束就立即停下', g0.over && r === cands0[0] && Date.now() - slice < 200, (Date.now() - slice) + ' ms');
  }
  console.log('[AUDIT-PLAN] ' + ok + ' passed, ' + bad + ' failed');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
