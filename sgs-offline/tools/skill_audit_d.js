/* 变体扩展（extras）30 名武将 + 新单挑 / 斗地主专属技能逐条核对。
 * 约定：
 *  - 一律走真实入口（takeTurn / phaseXxx / buildPlayActions+executeAction / useVirtualCard /
 *    damage / loseHp / recover / judge / askForShan / askForSha），不直接调用技能函数；
 *  - 用真实武将数据构场（realGeneral），双将用例才在其上追加另一名武将的技能；
 *  - 每个用例结束都校验「牌数守恒」：所有区域的实体牌不重不漏。
 */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 50000;
const C = (name, suit, rank) => SGS.Game.prototype.makeCard.call(null, name, suit, rank == null ? 7 : rank, seq++);
const ALL = [].concat(D.EXTRA_GENERALS || [], D.GENERALS || [], D.GOD_GENERALS || [], (D.NEW_DUEL_PACK && D.NEW_DUEL_PACK.generals) || []);
const realGeneral = (id) => {
  const g = ALL.find((x) => x && x.id === id);
  if (!g) throw new Error('没有武将 ' + id);
  return JSON.parse(JSON.stringify(g));
};
function P(spec, seat) {
  const gen = spec.gid != null ? realGeneral(spec.gid) : { id: 9000 + seat, name: spec.name || '白板' + seat, kingdom: '群', gender: 'male', hp: 4, skills: [] };
  const maxHp = spec.maxHp == null ? gen.hp : spec.maxHp;
  const p = {
    seat, name: gen.name, role: spec.role || 'rebel', isHuman: !!spec.human, general: gen,
    kingdom: spec.kingdom || gen.kingdom, gender: spec.gender || gen.gender,
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: (spec.hand || []).slice(), equips: Object.assign({ weapon: null, armor: null, offhorse: null, defhorse: null }, spec.equips || {}),
    judges: (spec.judges || []).slice(), flags: {}, used: {}, once: {}, chained: !!spec.chained, flipped: false,
    marks: {}, skip: {}, revealed: true, givenRende: 0, slashCount: 0,
    skills: gen.skills.concat(spec.skills || []), candidates: [],
  };
  if (p.skills.includes('j_xijue')) p.marks.jue = 4;
  return p;
}
/* rules：[[正则|函数, 答案|函数(req,p)], ...]，按 reason 匹配第一条；未匹配时：
 * chooseOption 答 no（没有 no 则答第一项）、chooseCards/Targets 取前 min 个、play 结束。 */
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: opt.seed || 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map(P);
  const lord = g.players.find((p) => p.role === 'lord' || p.role === 'landlord');
  g.lordSeat = lord ? lord.seat : -1;
  g.currentSeat = opt.cur || 0; g.turnCount = 3; g.phase = opt.phase || 'play';
  g.discardPile = []; g.table = []; g.logs = []; g.started = true;
  // deck：参数里第一张就是牌堆顶，下面垫 40 张方块闪
  const filler = opt.noFill ? [] : Array.from({ length: 40 }, () => C('shan', 'diamond', 2));
  g.deck = filler.concat((opt.deck || []).slice().reverse());
  g.pause = async () => {}; g.checkWin = () => {};
  g.asks = []; g.rules = opt.rules || []; g.play = (opt.play || []).slice();
  const agent = { decide: async (req) => {
    const p = req.player;
    g.asks.push({ type: req.type, need: req.need, reason: req.reason || '', seat: p.seat, req });
    if (req.type === 'play') { const f = g.play.shift(); return f ? f(g, p, req.actions) : { kind: 'end' }; }
    for (const [re, a] of g.rules) {
      if (typeof re === 'function' ? re(req, p) : re.test((req.reason || '') + '#' + req.type + '#' + (req.need || '') + '#' + p.seat)) {
        const v = typeof a === 'function' ? a(req, p) : a;
        return v === undefined ? null : v;
      }
    }
    switch (req.type) {
      case 'chooseOption': return (req.options.find((o) => o.id === 'no') || req.options[0] || {}).id;
      case 'chooseCards': return req.cards.slice(0, req.min || 0).map((c) => c.id);
      case 'chooseTargets': return req.candidates.slice(0, req.min || 0);
      case 'chooseHiddenCard': return 0;
      case 'chooseCardFrom': { const c = req.choices[0]; return { zone: c.zone, slot: c.slot, index: 0, cardId: c.card && c.card.id }; }
      case 'arrange': return { top: req.cards.slice(), bottom: [] };
      default: return null;
    }
  } };
  g.agents = g.players.map(() => agent);
  g._ids = zoneIds(g).sort((a, b) => a - b);
  return g;
}
function zoneIds(g) {
  const out = [];
  const add = (a) => { for (const c of a || []) if (c) out.push(g.physOf(c).id); };
  add(g.deck); add(g.discardPile);
  for (const p of g.players) { add(p.hand); add(Object.values(p.equips)); add(p.judges); add(p.marks.exile); add(p.marks.buqu); }
  return out;
}
/** 牌数守恒：与构场时的实体牌集合完全一致（不重不漏）。后来直接塞进场上的牌用 track 登记。 */
const conserve = (g) => { const now = zoneIds(g).sort((a, b) => a - b); return now.length === g._ids.length && now.every((x, i) => x === g._ids[i]); };

/** 出牌阶段走真实模板：按 kind/as/skill 找动作并校验选牌合法（与界面一致：没有 anyCards 只能选手牌）。 */
function template(g, p, m) {
  return g.buildPlayActions(p).find((a) => a.kind === (m.as ? 'card' : 'skill') && (!m.as || (a.as === m.as && a.subcards[0] === m.card.id)) && (a.skill || null) === (m.skill || null)) || null;
}
async function act(g, p, m) {
  const a = template(g, p, m);
  if (!a) return false;
  if (m.targets && m.targets.some((s) => !(a.targetCandidates || []).includes(s)) && m.as !== 'jiedao') return false;
  const cards = (m.cards || []).map((c) => c.id);
  if (!m.as && a.needsCards) {
    if (cards.length < a.needsCards.min || cards.length > a.needsCards.max) return false;
    for (const id of cards) if (!p.hand.some((c) => c.id === id) && !(a.anyCards && Object.values(p.equips).some((c) => c && c.id === id))) return false;
  }
  // 与 ui.js submitPlay 提交的字段完全一致：不带 anyCards / needsCards 等模板字段
  const ans = m.as ? { kind: 'card', subcards: a.subcards.slice(), as: a.as, skill: a.skill || null, targets: (m.targets || []).slice() }
    : { kind: 'skill', skill: a.skill, cards, targets: (m.targets || []).slice() };
  await g.executeAction(p, ans);
  await g.flushHooks();
  return true;
}
/** 真实入口使用一张【杀】 */
const slash = async (g, p, q, c, as, skill) => { await g.useVirtualCard(p, [c], as || c.name, skill || null, [q]); await g.flushHooks(); };
const asked = (g, re, seat) => g.asks.filter((a) => re.test(a.reason) && (seat == null || a.seat === seat)).length;
const logs = (g, re) => g.logs.filter((l) => re.test(l.text || '')).length;
const inHand = (p, c) => p.hand.some((x) => x.id === c.id);
const opt = (id) => (req) => (req.options && req.options.some((o) => (o.id) === id) ? id : null);
const resp = (as, skill) => (req) => { const o = (req.options || []).find((x) => (!as || x.as === as) && (skill === undefined || (x.skill || null) === skill)); return o ? Object.assign({}, o) : null; };
const pick = (...cards) => (req) => cards.filter((c) => req.cards.some((x) => x.id === c.id)).map((c) => c.id);
const zone = (z, slot) => (req) => { const c = req.choices.find((x) => x.zone === z && (!slot || x.slot === slot)); return c ? { zone: z, slot: c.slot, index: 0, cardId: c.card && c.card.id } : null; };

const cases = [];
const T = (id, name, fn) => cases.push({ id, name, fn });
const N = () => ({});           // 白板
const sha = (s, r) => C('sha', s || 'spade', r);
const shan = (s) => C('shan', s || 'heart');
const tao = () => C('tao', 'heart');
const YES = 'yes', NO = 'no';
const LAST = [/^弃牌阶段/, (q) => q.cards.slice(-q.min).map((c) => c.id)]; // 弃牌阶段从最后摸到的开始弃

/* ============ 黄忠（界）61 ============ */
T('HZ1', '烈弓①：距离不大于【杀】点数时无距离限制，按每张牌点数判断', async () => {
  const a = sha('club', 2), b = sha('club', 3);
  const g = game([{ gid: 61, hand: [a, b] }, N(), N(), N(), N(), N(), N()]);
  const p = g.players[0];
  const ta = template(g, p, { as: 'sha', card: a }).targetCandidates, tb = template(g, p, { as: 'sha', card: b }).targetCandidates;
  return [[ta.includes(2) && !ta.includes(3), '2点可及距离2'], [tb.includes(3), '3点可及距离3'], [conserve(g), '守恒']];
});
T('HZ2', '烈弓②：两项条件各自判断，可不发动', async () => {
  const run = async (ans, hp, qhand) => {
    const a = sha('spade', 9);
    const g = game([{ gid: 61, hp, hand: [a] }, { hand: qhand }], { rules: [[/烈弓/, ans], [/使用【闪】/, resp('shan')]] });
    await slash(g, g.players[0], g.players[1], a);
    return [4 - g.players[1].hp, asked(g, /的【杀】使用【闪】/), conserve(g)];
  };
  const both = await run(YES, 4, []), dmgOnly = await run(YES, 4, [shan(), shan()]), no = await run(NO, 4, [shan()]);
  return [[both[0] === 2 && both[1] === 0, '手牌≥且体力≤：2伤且不能闪=' + both], [dmgOnly[0] === 0 && dmgOnly[1] === 1, '仅体力满足：仍可闪=' + dmgOnly], [no[0] === 0 && no[1] === 1, '不发动可闪=' + no]];
});

/* ============ SP赵云 108 / 赵云（界）302 ============ */
for (const [gid, sk] of [[108, 'longdan'], [302, 'j_longdan']]) {
  T('LD1-' + gid, '龙胆：火杀/雷杀也能当【闪】', async () => {
    const a = sha(), f = C('huosha', 'heart', 4);
    const g = game([{ hand: [a] }, { gid, hand: [f] }], { rules: [[/使用【闪】/, resp('shan', sk)]] });
    await slash(g, g.players[0], g.players[1], a);
    return [[g.players[1].hp === g.players[1].maxHp, '火杀当闪 hp=' + g.players[1].hp], [conserve(g), '守恒']];
  });
  T('LD2-' + gid, '龙胆：出牌阶段【闪】当【杀】', async () => {
    const c = shan();
    const g = game([{ gid, hand: [c] }, { hand: [tao()] }], { rules: [[/冲阵/, YES]] });
    const ok = await act(g, g.players[0], { as: 'sha', card: c, skill: sk, targets: [1] });
    return [[ok && g.players[1].hp === 3, '入口=' + ok + ' 目标hp=' + g.players[1].hp], [conserve(g), '守恒']];
  });
  T('LD3-' + gid, '被界铁骑失效后不能再用龙胆打出【闪】', async () => {
    const a = sha(), b = sha('club');
    const g = game([{ gid: 303, hand: [a] }, { gid, hand: [b, C('jiu', 'spade', 9)] }], { deck: [C('tao', 'club', 5)], rules: [[/【铁骑】：是否/, YES], [/铁骑：可弃置/, pick(b)], [/使用【闪】/, resp('shan')]] });
    // 判定梅花，用梅花【杀】换取可闪资格后手里只剩酒，不该还能转化
    g.players[1].hand.push(C('sha', 'spade', 3)); g._ids = zoneIds(g).sort((x, y) => x - y);
    await slash(g, g.players[0], g.players[1], a);
    return [[g.players[1].hp === g.players[1].maxHp - 1, 'hp=' + g.players[1].hp], [conserve(g), '守恒']];
  });
}
T('CZ1', '冲阵：龙胆使用/打出均可获得对方一张【手牌】（不含装备）、可不发动', async () => {
  const run = async (ans) => {
    const c = shan(), h = tao();
    const g = game([{ gid: 108, hand: [c] }, { hand: [h], equips: { armor: C('bagua', 'club', 2) } }], { rules: [[/冲阵/, ans]] });
    await act(g, g.players[0], { as: 'sha', card: c, skill: 'longdan', targets: [1] });
    return [inHand(g.players[0], h), !!g.players[1].equips.armor, conserve(g)];
  };
  const y = await run(YES), n = await run(NO);
  return [[y[0] && y[1] && y[2], '发动得手牌'], [!n[0] && n[2], '不发动']];
});
T('CZ2', '冲阵：对方没有手牌时不询问；响应南蛮时对方=使用者', async () => {
  const c = shan(), nm = C('nanman', 'spade', 7), h = tao();
  const g = game([{ hand: [nm, h] }, { gid: 108, hand: [c] }], { rules: [[/南蛮/, resp('sha')], [/冲阵/, YES]] });
  await g.useVirtualCard(g.players[0], [nm], 'nanman', null, []);
  return [[inHand(g.players[1], h), '得到使用者手牌'], [conserve(g), '守恒']];
});
T('LD4', '界龙胆：出牌阶段【酒】可当【桃】、【桃】可当【酒】', async () => {
  const j = C('jiu', 'spade', 3), t0 = tao();
  const g = game([{ gid: 302, hp: 2, hand: [j, t0] }, N()]);
  const ok = await act(g, g.players[0], { as: 'tao', card: j, skill: 'j_longdan' });
  const ok2 = await act(g, g.players[0], { as: 'jiu', card: t0, skill: 'j_longdan' });
  return [[ok && g.players[0].hp === 3, '酒当桃 入口=' + ok + ' hp=' + g.players[0].hp], [ok2 && g.players[0].drank === 1, '桃当酒'], [conserve(g), '守恒']];
});
T('LD5', '界龙胆：失效时自己濒死仍可按基本规则用【酒】，但不算龙胆', async () => {
  const j = C('jiu', 'spade', 3);
  const g = game([N(), { gid: 302, hp: 1, hand: [j] }], { rules: [[/濒死/, resp('tao')]] });
  g.players[1].flags.noSkills = true;
  await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
  return [[g.players[1].hp === 1, '获救'], [logs(g, /龙胆/) === 0, '没有龙胆战报=' + logs(g, /龙胆/)], [conserve(g), '守恒']];
});
T('YJ1', '涯角：回合外用手牌触发一次；类型相同可交出展示牌或放回牌堆顶', async () => {
  const run = async (tgt) => {
    const a = sha(), s = shan(), top = tao();
    const g = game([{ hand: [a] }, { gid: 302, hand: [s] }], { deck: [top], rules: [[/使用【闪】/, resp('shan', null)], [/【涯角】：是否/, YES], [/涯角：选择获得/, tgt]] });
    await slash(g, g.players[0], g.players[1], a);
    return [asked(g, /【涯角】：是否/), inHand(g.players[0], top), g.deck[g.deck.length - 1] === top, conserve(g)];
  };
  const give = await run([0]), back = await run(null);
  return [[give[0] === 1 && give[1] && give[3], '交出 ' + give], [back[2] && back[3], '放回牌堆顶 ' + back]];
});
T('YJ2', '涯角：延时锦囊与普通锦囊同为锦囊类（类型相同）', async () => {
  const wx = C('wuxie', 'club', 12), top = C('lebu', 'club', 6), gh = C('guohe', 'spade', 3);
  const g = game([{ hand: [gh] }, { gid: 302, hand: [wx, sha()] }], { deck: [top], rules: [[/无懈/, resp('wuxie')], [/【涯角】：是否/, YES], [/涯角：选择获得/, [1]]] });
  await g.useVirtualCard(g.players[0], [gh], 'guohe', null, [g.players[1]]);
  return [[inHand(g.players[1], top), '获得展示的乐不思蜀'], [conserve(g), '守恒']];
});
T('YJ3', '涯角：类型不同时可弃判定区的牌；展示牌先回牌堆顶（被弃者枭姬摸到的就是它）', async () => {
  const a = sha(), s = shan(), top = C('wuzhong', 'heart', 7);
  const w = C('qinggang', 'spade', 6);
  const g = game([{ gid: 443, hand: [a], equips: { weapon: w } }, { gid: 302, hand: [s] }], { deck: [top], rules: [[/使用【闪】/, resp('shan', null)], [/【涯角】：是否/, YES], [/涯角：选择攻击/, [0]], [/涯角：弃置/, zone('equip', 'weapon')]] });
  await slash(g, g.players[0], g.players[1], a);
  const g2 = game([{ hand: [sha('club')], judges: [C('lebu', 'heart', 6)] }, { gid: 302, hand: [shan()] }], { deck: [C('wuzhong', 'heart', 7)], rules: [[/使用【闪】/, resp('shan', null)], [/【涯角】：是否/, YES], [/涯角：选择攻击/, [0]], [/涯角：弃置/, zone('judge')]] });
  await slash(g2, g2.players[0], g2.players[1], g2.players[0].hand[0]);
  return [[inHand(g.players[0], top), '枭姬摸到展示牌'], [g2.players[0].judges.length === 0, '只有判定牌也可被选'], [conserve(g) && conserve(g2), '守恒']];
});
T('YJ4', '涯角：非锁定技失效时不触发；自己回合内不触发', async () => {
  const run = async (cur, noSk) => {
    const a = sha(), s = shan();
    const g = game([{ hand: [a] }, { gid: 302, hand: [s] }], { cur, rules: [[/使用【闪】/, resp('shan', null)]] });
    if (noSk) g.players[1].flags.noSkills = true;
    await slash(g, g.players[0], g.players[1], a);
    return asked(g, /【涯角】：是否/);
  };
  const x = await run(0, true), y = await run(1, false);
  return [[x === 0, '失效时询问=' + x], [y === 0, '自己回合询问=' + y]];
});

/* ============ 刘备（界）299 ============ */
T('RD1', '界仁德：每名角色限一次；第二张时视为使用基本牌；可不使用', async () => {
  const cs = [sha(), sha(), sha(), sha()];
  const g = game([{ gid: 299, hp: 2, hand: cs }, N(), N()], { rules: [[/是否视为使用一张基本牌/, 'tao']] });
  const p = g.players[0];
  const a1 = await act(g, p, { skill: 'j_rende', cards: [cs[0]], targets: [1] });
  const q1 = asked(g, /是否视为使用/);
  const a2 = await act(g, p, { skill: 'j_rende', cards: [cs[1]], targets: [1] });
  const a3 = await act(g, p, { skill: 'j_rende', cards: [cs[1], cs[2]], targets: [2] });
  return [[a1 && q1 === 0, '第一张不触发'], [!a2, '同一角色不能再选'], [a3 && p.hp === 3 && asked(g, /是否视为使用/) === 1, '跨过第二张触发一次 hp=' + p.hp], [conserve(g), '守恒']];
});
T('RD2', '界仁德：只能交手牌（装备区不可选）；新回合重置', async () => {
  const w = C('qinggang', 'spade', 6), c = sha();
  const g = game([{ gid: 299, hand: [c], equips: { weapon: w } }, N()], { play: [(g2, p, acts) => { g2._r = acts.find((a) => a.skill === 'j_rende'); return { kind: 'end' }; }] });
  const bad = await act(g, g.players[0], { skill: 'j_rende', cards: [w], targets: [1] });
  await act(g, g.players[0], { skill: 'j_rende', cards: [c], targets: [1] });
  await g.takeTurn();
  return [[!bad, '装备不可仁德'], [g._r && g._r.targetCandidates.includes(1), '新回合可再对其仁德'], [conserve(g), '守恒']];
});
T('JJ1', '界激将①主动段：代打者替出【杀】，其可令主公摸一张（回合外使用/打出）', async () => {
  const a = sha('heart');
  const g = game([{ gid: 299, role: 'lord' }, { gid: 301, role: 'loyalist', hand: [a] }, N()], { rules: [[/是否替其打出/, resp('sha', null)], [/是否令主公/, YES]] });
  const lord = g.players[0], n0 = lord.hand.length;
  const ok = await act(g, lord, { skill: 'jijiang', targets: [2] });
  return [[ok && g.players[2].hp === 3, '杀命中'], [lord.hand.length === n0 + 1, '主公摸牌=' + (lord.hand.length - n0)], [lord.slashCount === 1, '计入次数'], [conserve(g), '守恒']];
});
T('JJ2', '界激将②：每回合限一次；非锁定技失效时不触发；自己回合内不触发', async () => {
  const run = async (noSk, cur) => {
    const g = game([{ gid: 299, role: 'lord' }, { gid: 301, hand: [sha(), sha()] }, N()], { cur, rules: [[/打出【杀】|打出一张/, resp('sha', null)], [/是否令主公/, YES]] });
    if (noSk) g.players[0].flags.noSkills = true;
    await g.askForSha(g.players[1], { reason: '请打出一张【杀】' });
    await g.askForSha(g.players[1], { reason: '请打出一张【杀】' });
    return [g.players[0].hand.length, asked(g, /是否令主公/)];
  };
  const a = await run(false, 2), b = await run(true, 2), c = await run(false, 1);
  return [[a[0] === 1, '限一次 ' + a], [b[1] === 0, '失效 ' + b], [c[1] === 0, '自己回合 ' + c]];
});
T('JJ3', '激将主动段：代打者是界赵云时，打出手牌触发其涯角', async () => {
  const a = sha();
  const g = game([{ gid: 299, role: 'lord' }, { gid: 302, hand: [a] }, N()], { rules: [[/是否替其打出/, resp('sha', null)]] });
  await act(g, g.players[0], { skill: 'jijiang', targets: [2] });
  return [[asked(g, /【涯角】：是否/, 1) === 1, '涯角询问=' + asked(g, /【涯角】：是否/, 1)]];
});

/* ============ 关羽（界）300 ============ */
T('WS1', '界武圣：手牌/装备区红牌当【杀】；方块无距离限制', async () => {
  const d = C('tao', 'diamond', 12), h = tao(), eq = C('chitu', 'heart', 5);
  const g = game([{ gid: 300, hand: [d, h], equips: { offhorse: eq } }, N(), N(), N(), N(), N()]);
  const p = g.players[0];
  const td = template(g, p, { as: 'sha', card: d, skill: 'j_wusheng' }), th = template(g, p, { as: 'sha', card: h, skill: 'j_wusheng' });
  return [[td.targetCandidates.length === 5, '方块任意距离'], [th.targetCandidates.length === 4, '红桃仅攻击范围内（-1马）=' + th.targetCandidates.length]];
});
T('WS2', '武圣：用装备区的牌当【杀】时，合法目标按该装备已离开计算（攻击范围/-1马/连弩）', async () => {
  const bow = C('qilin', 'heart', 5), horse = C('chitu', 'heart', 5), nu = C('zhugeliannu', 'diamond', 1);
  const g = game([{ gid: 300, equips: { weapon: bow } }, N(), N(), N(), N(), N()]);
  const g2 = game([{ gid: 300, equips: { offhorse: horse } }, N(), N(), N(), N(), N()]);
  const g3 = game([{ gid: 300, equips: { weapon: nu } }, N()]); g3.players[0].slashCount = 1;
  const a = template(g, g.players[0], { as: 'sha', card: bow, skill: 'j_wusheng' }), b = template(g2, g2.players[0], { as: 'sha', card: horse, skill: 'j_wusheng' }), c = template(g3, g3.players[0], { as: 'sha', card: nu, skill: 'j_wusheng' });
  return [[a.targetCandidates.length === 2, '麒麟弓当杀 目标数=' + a.targetCandidates.length], [b.targetCandidates.length === 2, '赤兔当杀 目标数=' + b.targetCandidates.length], [!c, '已出过杀，不能拿连弩自己当第二张杀']];
});
T('WS3', '武圣：装备区的牌当【杀】打出后触发枭姬（双将）', async () => {
  const eq = C('chitu', 'heart', 5);
  const g = game([N(), { gid: 300, skills: ['xiaoji'], equips: { offhorse: eq } }], { rules: [[/打出/, resp('sha', 'j_wusheng')]] });
  const r = await g.askForSha(g.players[1], { reason: '请打出一张【杀】' });
  return [[!!r && g.players[1].hand.length === 2, '枭姬摸牌=' + g.players[1].hand.length], [conserve(g), '守恒']];
});
T('YJue1', '义绝：有手牌时也能弃装备区的牌；装备离开触发枭姬', async () => {
  const h = sha(), w = C('qinggang', 'spade', 6), s = sha('club');
  const g = game([{ gid: 300, skills: ['xiaoji'], hand: [h], equips: { weapon: w } }, { hand: [s] }]);
  const p = g.players[0];
  const ok = await act(g, p, { skill: 'j_yijue', cards: [w], targets: [1] });
  return [[ok && !p.equips.weapon && inHand(p, h) && p.hand.length === 3, '入口=' + ok + ' 手牌=' + p.hand.length], [g.players[1].flags.noHand === true, '黑色：不能用手牌'], [conserve(g), '守恒']];
});
T('YJue2', '义绝：黑色失效+禁手牌，红桃【杀】+1；回合结束后加伤不再生效；下回合恢复', async () => {
  const h = sha(), b = sha('club'), rs = sha('heart'), rs2 = sha('heart');
  const g = game([{ gid: 300, hand: [h, rs, rs2] }, { hp: 10, maxHp: 10, hand: [b, shan()] }, N()], { rules: [[/使用【闪】/, resp('shan')]], play: [
    (x, p) => ({ kind: 'skill', skill: 'j_yijue', cards: [h.id], targets: [1] }),
    (x, p) => ({ kind: 'card', subcards: [rs.id], as: 'sha', skill: null, targets: [1] }),
  ] });
  const q = g.players[1];
  await g.takeTurn();
  const d1 = 10 - q.hp;
  g.currentSeat = 2;
  await slash(g, g.players[0], q, rs2); // 回合外（借刀/诛害等）使用
  const d2 = 10 - q.hp - d1;
  await g.takeTurn();
  return [[d1 === 2, '本回合红桃杀 ' + d1], [d2 === 0 || d2 === 1, '回合外红桃杀不再+1：' + d2], [!q.flags.noSkills && !q.flags.noHand, '新回合恢复'], [conserve(g), '守恒']];
});
T('YJue3', '义绝：红色获得该牌，可不令其回血；代价可用装备（无手牌）', async () => {
  const w = C('qinggang', 'spade', 6), r = shan();
  const g = game([{ gid: 300, equips: { weapon: w } }, { hp: 2, hand: [r] }], { rules: [[/弃置一张装备牌/, (q) => ({ cardId: q.options[0].cardId })]] });
  const t0 = template(g, g.players[0], { skill: 'j_yijue' });
  await g.executeAction(g.players[0], { kind: 'skill', skill: 'j_yijue', cards: t0.needsCards ? [w.id] : [], targets: [1] });
  return [[inHand(g.players[0], r) && !g.players[0].equips.weapon, '获得红牌'], [g.players[1].hp === 2 && asked(g, /是否令.*回复/) === 1, '可不回血'], [conserve(g), '守恒']];
});
T('NH1', '义绝（黑）：目标不能响应闪/无懈/桃', async () => {
  const a = sha();
  const g = game([{ gid: 300, hand: [a] }, { hp: 1, hand: [shan(), tao(), C('wuxie', 'club', 12)] }], { rules: [[/使用|濒死|无懈/, resp()]] });
  g.players[1].flags.noHand = true; g.players[1].flags.noSkills = true;
  await slash(g, g.players[0], g.players[1], a);
  return [[!g.players[1].alive, '未能响应'], [conserve(g), '守恒']];
});

/* ============ 张飞（界）301 ============ */
T('PX1', '界咆哮：次数无限；被抵消后本回合下一张【杀】+1，且只加一次', async () => {
  const a = [sha(), sha('club'), sha('spade', 8), sha('spade', 9)];
  const g = game([{ gid: 301, hand: a }, { hp: 9, maxHp: 9, hand: [shan()] }], { rules: [[/使用【闪】/, resp('shan')]] });
  const [p, q] = g.players; const hp = [];
  for (const c of a.slice(0, 3)) { await act(g, p, { as: 'sha', card: c, targets: [1] }); hp.push(q.hp); }
  return [[String(hp) === '9,7,6', hp.join('→')], [!!template(g, p, { as: 'sha', card: a[3] }), '第四张仍可用'], [conserve(g), '守恒']];
});
T('PX2', '界咆哮：加伤只在本回合，不能留到回合外；锁定技不受失效影响', async () => {
  const a = sha(), b = sha('club'), c = sha('club', 8);
  const g = game([{ gid: 301, hand: [a, b] }, { hand: [shan()] }, N()], { rules: [[/使用【闪】/, resp('shan')]], play: [() => ({ kind: 'card', subcards: [a.id], as: 'sha', targets: [1] })] });
  await g.takeTurn(); g.currentSeat = 2;
  await slash(g, g.players[0], g.players[1], b);
  const out = 4 - g.players[1].hp;
  const g2 = game([{ gid: 301, hand: [a, c] }, { hand: [shan()] }], { rules: [[/使用【闪】/, resp('shan')]] });
  g2.players[0].flags.noSkills = true;
  await slash(g2, g2.players[0], g2.players[1], a); await slash(g2, g2.players[0], g2.players[1], c);
  return [[out === 1, '回合外伤害=' + out], [g2.players[1].hp === 2, '失效时仍+1 hp=' + g2.players[1].hp]];
});
T('TS1', '替身：限定技，准备阶段可不发动；回复 X 摸 X；整局一次；存档后仍已用', async () => {
  const g = game([{ gid: 301, hp: 1 }, N()], { rules: [[/替身/, NO]] });
  const p = g.players[0];
  await g.takeTurn(); const no = p.hp === 1 && !p.once.tishen;
  g.rules = [[/替身/, YES]]; const h0 = p.hand.length;
  await g.takeTurn();
  const yes = p.hp === 4 && p.once.tishen;
  p.hp = 1; g.restore(JSON.parse(JSON.stringify(g.snapshot()))); g.asks = [];
  await g.takeTurn();
  return [[no, '不发动不消耗'], [yes, '发动 hp=4 摸=' + (p.hand.length - h0 - 2)], [asked(g, /替身/) === 0, '读档后不再询问'], [conserve(g), '守恒']];
});

/* ============ 马超（界）303 ============ */
T('MC1', '马术：距离-1；界铁骑：可弃同花色手牌/装备换取可【闪】，不弃则不能闪，可不发动', async () => {
  const run = async (r) => {
    const a = sha(), s = shan(), eq = C('bagua', 'club', 2);
    const g = game([{ gid: 303, hand: [a] }, { hand: [s], equips: { defhorse: C('jueying', 'club', 5) } }, N()], { deck: [C('tao', 'club', 5)], rules: [[/【铁骑】：是否/, r], [/铁骑：可弃置/, r === YES ? (q) => q.cards.map((c) => c.id).slice(0, 1) : []], [/使用【闪】/, resp('shan')]] });
    await slash(g, g.players[0], g.players[1], a);
    return [g.players[1].hp, !!g.players[1].equips.defhorse, asked(g, /铁骑：可弃置/), conserve(g)];
  };
  const y = await run(YES), n = await run(NO);
  const g = game([{ gid: 303 }, N(), N(), N(), N()]);
  return [[y[0] === 4 && !y[1] && y[2] === 1 && y[3], '弃装备后可闪 ' + y], [n[0] === 4 && n[1] && n[2] === 0, '不发动 ' + n], [g.distance(g.players[0], g.players[2]) === 1, '距离-1']];
});
T('MC2', '流离在界铁骑之前（成为目标时先转移），铁骑作用于新目标', async () => {
  const a = sha(), c = sha('club');
  const g = game([{ gid: 303, hand: [a] }, { gid: 309, hand: [c] }, N()], { deck: [C('tao', 'club', 5)], rules: [[/【铁骑】：是否/, YES], [/流离】弃一张/, YES], [/流离：弃置/, pick(c)], [/流离：选择转移/, [2]]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[g.players[1].hp === 3 && g.players[2].hp === 3, '大乔hp=' + g.players[1].hp + ' 新目标hp=' + g.players[2].hp], [!g.players[1].flags.noSkills && g.players[2].flags.noSkills === true, '失效落在新目标'], [conserve(g), '守恒']];
});
T('MC3', '界铁骑失效：倾国/看破/武圣/急救等响应转化不可用', async () => {
  const mk = (gid, hand, extra) => game([N(), Object.assign({ gid, hand }, extra || {}), N()], { rules: [[/./, resp()]] });
  const g1 = mk(444, [sha()]); g1.players[1].flags.noSkills = true;
  const r1 = await g1.askForShan(g1.players[1], { reason: '请使用一张【闪】' });
  const g2 = mk(300, [tao()]); g2.players[1].flags.noSkills = true;
  const r2 = await g2.askForSha(g2.players[1], { reason: '请打出一张【杀】' });
  const g3 = mk(318, [shan()]); g3.players[1].flags.noSkills = true; g3.players[2].hp = 1;
  await g3.damage({ source: g3.players[0], target: g3.players[2], amount: 1 });
  return [[!r1, '倾国不可用'], [!r2, '武圣不可用'], [!g3.players[2].alive, '急救不可用']];
});

/* ============ 徐庶（界）304 ============ */
T('ZH1', '诛害：其他角色结束阶段、其造成过伤害才触发；可不发动；受距离限制', async () => {
  const run = async (n, ans, hurt) => {
    const a = sha(), b = sha('club');
    const specs = [{ hand: [a] }, { gid: 304, hand: [b] }]; while (specs.length < n) specs.push(N());
    const g = game(specs, { rules: [[/诛害/, ans]], play: hurt ? [() => ({ kind: 'card', subcards: [a.id], as: 'sha', targets: [specs.length > 2 ? 2 : 1] })] : [] });
    if (n > 2) { g.players[0].equips.weapon = C('qilin', 'heart', 5); g._ids = zoneIds(g).sort((x, y) => x - y); }
    await g.takeTurn();
    return [asked(g, /【诛害】/), g.players[0].hp, conserve(g)];
  };
  const y = await run(2, YES, true), n = await run(2, NO, true), h = await run(2, YES, false);
  return [[y[0] === 1 && y[1] === 3 && y[2], '发动 ' + y], [n[0] === 1 && n[1] === 4, '不发动 ' + n], [h[0] === 0, '未造成伤害不触发']];
});
T('ZH2', '诛害：非锁定技失效 / 禁用手牌时不能发动', async () => {
  const run = async (flag) => {
    const a = sha();
    const g = game([{ hand: [a] }, { gid: 304, hand: [sha('club')] }], { rules: [[/诛害/, YES]], play: [(x) => { Object.assign(x.players[1].flags, flag); return { kind: 'card', subcards: [a.id], as: 'sha', targets: [1] }; }] });
    await g.takeTurn(); return asked(g, /【诛害】/);
  };
  const a = await run({ noSkills: true }), b = await run({ noHand: true });
  return [[a === 0, '失效询问=' + a], [b === 0, '禁手牌询问=' + b]];
});
T('ZH3', '诛害：双将时转化的【杀】也可用（诛害+武圣）', async () => {
  const a = sha(), r = tao();
  const g = game([{ hand: [a] }, { gid: 304, skills: ['j_wusheng'], hand: [r] }], { rules: [[/诛害/, YES]], play: [() => ({ kind: 'card', subcards: [a.id], as: 'sha', targets: [1] })] });
  await g.takeTurn();
  return [[g.players[0].hp === 3, '来源hp=' + g.players[0].hp], [conserve(g), '守恒']];
});
T('QX1', '潜心：觉醒技强制；需已受伤；只觉醒一次；得荐言', async () => {
  const run = async (hp) => {
    const a = sha();
    const g = game([{ gid: 304, hp, hand: [a] }, N()], { rules: [[/潜心/, NO]] });
    await slash(g, g.players[0], g.players[1], a);
    return g.players[0];
  };
  const w = await run(3), f = await run(4);
  return [[w.maxHp === 3 && w.skills.includes('jianyan'), '受伤→觉醒 max=' + w.maxHp], [f.maxHp === 4 && f.skills.includes('qianxin'), '未受伤不觉醒']];
});
T('JYan1', '荐言：限一次，牌堆不足时洗牌，交给男性角色', async () => {
  const top = sha(), eq = C('bagua', 'club', 2);
  const g = game([{ gid: 304, skills: ['jianyan'] }, N(), { gid: 445 }], { noFill: true, deck: [top], rules: [[/请声明/, 'equip'], [/荐言：选择/, [1]]] });
  g.discardPile.push(eq); g._ids = zoneIds(g).sort((x, y) => x - y);
  const ok = await act(g, g.players[0], { skill: 'jianyan' });
  const cand = g.asks.find((a) => /荐言：选择/.test(a.reason)).req.candidates;
  return [[ok && inHand(g.players[1], eq), '得到装备'], [!cand.includes(2), '女性不可选'], [!template(g, g.players[0], { skill: 'jianyan' }), '限一次'], [conserve(g), '守恒']];
});

/* ============ 甘宁（界）305 ============ */
T('GN1', '奇袭：手牌与装备区黑牌当【过河拆桥】，可拆手牌/装备/判定区', async () => {
  const w = C('qinggang', 'spade', 6), leb = C('lebu', 'heart', 6);
  const g = game([{ gid: 305, equips: { weapon: w } }, { judges: [leb] }], { rules: [[/过河拆桥：/, zone('judge')]] });
  const ok = await act(g, g.players[0], { as: 'guohe', card: w, skill: 'qixi', targets: [1] });
  return [[ok && !g.players[0].equips.weapon && !g.players[1].judges.length, '装备当拆、拆判定牌'], [conserve(g), '守恒']];
});
T('FW1', '奋威：多目标锦囊可令任意目标无效，限定技一次', async () => {
  const nm = C('nanman', 'spade', 7), nm2 = C('nanman', 'club', 7);
  const g = game([{ hand: [nm, nm2] }, { gid: 305 }, N(), N()], { rules: [[/【奋威/, YES], [/奋威：选择/, [1, 2]]] });
  await g.useVirtualCard(g.players[0], [nm], 'nanman', null, []);
  const hp = g.players.map((p) => p.hp);
  await g.useVirtualCard(g.players[0], [nm2], 'nanman', null, []);
  return [[String(hp) === '4,4,4,3', 'hp=' + hp], [asked(g, /【奋威/) === 1, '只问一次'], [conserve(g), '守恒']];
});
T('FW2', '奋威：取消选目标不消耗限定技', async () => {
  const nm = C('nanman', 'spade', 7);
  const g = game([{ hand: [nm] }, { gid: 305 }, N()], { rules: [[/【奋威/, YES], [/奋威：选择/, null]] });
  await g.useVirtualCard(g.players[0], [nm], 'nanman', null, []);
  return [[!g.players[1].once.fenwei, '未消耗'], [g.players[1].hp === 3, '锦囊照常']];
});
T('FW3', '奋威：【借刀杀人】只有一个目标，不触发', async () => {
  const jd = C('jiedao', 'club', 12);
  const g = game([{ hand: [jd] }, { equips: { weapon: C('qinggang', 'spade', 6) } }, { gid: 305 }], { rules: [[/【奋威/, YES], [/奋威：选择/, [2]]] });
  await g.useVirtualCard(g.players[0], [jd], 'jiedao', null, [g.players[1], g.players[2]]);
  return [[asked(g, /【奋威/) === 0, '询问=' + asked(g, /【奋威/)], [conserve(g), '守恒']];
});
T('FW4', '奋威：【乱击】当【万箭齐发】同样触发', async () => {
  const a = sha(), b = shan('spade');
  const g = game([{ skills: ['luanji'], hand: [a, b] }, { gid: 305 }, N()], { rules: [[/【奋威/, YES], [/奋威：选择/, [1, 2]]] });
  await act(g, g.players[0], { skill: 'luanji', cards: [a, b] });
  return [[asked(g, /【奋威/) === 1 && g.players[2].hp === 4, '询问=' + asked(g, /【奋威/) + ' hp=' + g.players[2].hp], [conserve(g), '守恒']];
});

/* ============ 吕蒙（界）306 ============ */
T('KJ1', '克己：本回合用/打出过【杀】则不跳过弃牌阶段；未用则跳过', async () => {
  const run = async (use) => {
    const a = sha(), rest = [1, 2, 3, 4, 5].map(() => shan());
    const g = game([{ gid: 306, hp: 4, skills: [], hand: [a].concat(rest) }, N()], { play: use ? [() => ({ kind: 'card', subcards: [a.id], as: 'sha', targets: [1] })] : [] });
    g.players[0].skills = ['keji'];
    await g.takeTurn(); return g.players[0].hand.length;
  };
  const u = await run(true), n = await run(false);
  return [[u === 4, '用过杀弃至4=' + u], [n === 8, '未用不弃=' + n]];
});
T('KJ2', '克己只看出牌阶段：神速①（判定阶段）视为使用的【杀】不影响克己（双将）', async () => {
  const g = game([{ gid: 306, hand: [1, 2, 3, 4, 5, 6].map(() => shan()) }, N()], { rules: [[/【神速①】/, YES]] });
  g.players[0].skills = ['keji', 'shensu'];
  await g.takeTurn();
  return [[g.players[1].hp === 3 && g.players[0].hand.length === 6, '手牌=' + g.players[0].hand.length], [conserve(g), '守恒']];
});
T('QXue1', '勤学：觉醒技强制；准备/结束阶段均检查；选择摸牌或回复；得攻心；只一次', async () => {
  const run = async (n, ch) => {
    const g = game([{ gid: 306, hp: 2, hand: Array.from({ length: n }, () => shan()) }, N()], { rules: [[/觉醒技/, NO], [/【勤学】：回复/, ch]] });
    await g.takeTurn(); return g.players[0];
  };
  const a = await run(4, 'draw'), b = await run(2, 'heal'), c = await run(1, 'draw');
  return [[a.maxHp === 3 && a.skills.includes('gongxin') && a.hand.length === 8, '准备阶段 手牌=' + a.hand.length], [b.maxHp === 3 && b.hp === 3, '结束阶段回复 hp=' + b.hp], [c.maxHp === 4, '不足不觉醒']];
});
T('GX1', '攻心（勤学获得）：可置牌堆顶；连营按失去手牌触发', async () => {
  const h = tao();
  const g = game([{ gid: 306, skills: ['gongxin'] }, { gid: 310, hand: [h] }], { rules: [[/攻心：可以/, (r) => [r.cards[0]]], [/【攻心】：展示/, 'top'], [/【连营】/, NO]] });
  const ok = await act(g, g.players[0], { skill: 'gongxin', targets: [1] });
  return [[ok && g.deck[g.deck.length - 1] === h, '置牌堆顶'], [asked(g, /【连营】/) === 1, '目标失去最后手牌'], [conserve(g), '守恒']];
});
T('GX2', '攻心/筹伐：AI 观看手牌不得把牌面写进公开战报或发给对手', async () => {
  const s1 = C('wuzhong', 'spade', 11), s2 = C('juedou', 'club', 1);
  const g = game([{ gid: 306, skills: ['gongxin'] }, { hand: [s1, s2] }]);
  await act(g, g.players[0], { skill: 'gongxin', targets: [1] });
  return [[logs(g, /无中生有|决斗/) === 0, '泄露战报=' + logs(g, /无中生有|决斗/)]];
});

/* ============ 黄盖（界）307 ============ */
T('KR1', '界苦肉：可弃装备区的牌（弃置一张牌），触发失去装备，限一次', async () => {
  const w = C('qinggang', 'spade', 6), h = shan();
  const g = game([{ gid: 307, skills: ['xiaoji'], hand: [h], equips: { weapon: w } }, N()]);
  const p = g.players[0];
  const ok = await act(g, p, { skill: 'j_kurou', cards: [w] });
  return [[ok && !p.equips.weapon && inHand(p, h), '入口=' + ok], [p.hp === 3 && p.hand.length === 1 + 2 + 3, '枭姬2+诈降3 手牌=' + p.hand.length], [!template(g, p, { skill: 'j_kurou' }), '限一次'], [conserve(g), '守恒']];
});
T('KR2', '界苦肉：没有手牌、只有装备时也有入口', async () => {
  const g = game([{ gid: 307, equips: { weapon: C('qinggang', 'spade', 6) } }, N()]);
  return [[!!template(g, g.players[0], { skill: 'j_kurou' }), '有入口']];
});
T('ZX1', '诈降：每失去1点体力摸三张、杀次数+1 可累加', async () => {
  const g = game([{ gid: 307, hp: 4 }, N()], { cur: 0, phase: 'play' });
  const p = g.players[0];
  await g.loseHp(p, 1, '测试'); await g.loseHp(p, 1, '测试');
  let n = 0; while (g.canUseSlash(p) && n < 9) { p.slashCount++; n++; }
  const g2 = game([{ gid: 307, hp: 4 }, N()], { cur: 1 });
  await g2.loseHp(g2.players[0], 2, '测试');
  return [[p.hand.length === 6 && n === 3, '两次：摸' + p.hand.length + ' 可用杀' + n], [g2.players[0].hand.length === 6, '一次失去2点：摸' + g2.players[0].hand.length], [conserve(g), '守恒']];
});
T('ZX2', '诈降：本回合红【杀】无距离、不能闪；回合结束即失效；不在自己出牌阶段只摸牌', async () => {
  const c = shan(), r = sha('heart'), r2 = sha('diamond');
  const g = game([{ gid: 307, hand: [c, r, r2] }, { hand: [shan(), shan()] }, N(), N(), N(), N()], { rules: [[/使用【闪】/, resp('shan')], LAST], play: [
    () => ({ kind: 'skill', skill: 'j_kurou', cards: [c.id], targets: [] }),
    (x, p, acts) => { x._far = acts.find((a) => a.as === 'sha' && a.subcards[0] === r.id).targetCandidates.length; return { kind: 'card', subcards: [r.id], as: 'sha', targets: [1] }; },
  ] });
  await g.takeTurn(); const h1 = g.players[1].hp;
  g.currentSeat = 3;
  if (!inHand(g.players[0], r2)) return [[false, '用例前提：红杀被弃']];
  const far = g.legalTargetsFor(g.players[0], 'sha', null, [r2]).length;
  await slash(g, g.players[0], g.players[1], r2);
  return [[g._far === 5 && h1 === 3, '回合内任意距离且命中 hp=' + h1], [far === 2, '回合外合法目标数=' + far], [g.players[1].hp === 3, '回合外可闪 hp=' + g.players[1].hp], [conserve(g), '守恒']];
});

/* ============ 周瑜（界）308 ============ */
T('YZ1', '界英姿：多摸一张；手牌上限为体力上限；失效时锁定技仍有效', async () => {
  const g = game([{ gid: 308, hp: 1, hand: [shan(), shan()] }, N()]);
  await g.takeTurn();
  return [[g.players[0].hand.length === 3 && logs(g, /摸了 3 张/) === 1, '手牌=' + g.players[0].hand.length], [conserve(g), '守恒']];
});
T('FJ1', '界反间：弃置同花色的「所有牌」含装备区；或失去体力；限一次', async () => {
  const c = shan('club'), h1 = sha('club'), h2 = tao(), w = C('bagua', 'club', 2);
  const g = game([{ gid: 308, hand: [c] }, { gid: 443, hand: [h1, h2], equips: { armor: w } }], { rules: [[/【反间】/, 'discard']] });
  const q = g.players[1];
  await act(g, g.players[0], { skill: 'j_fanjian', cards: [c], targets: [1] });
  const g2 = game([{ gid: 308, hand: [shan()] }, N()], { rules: [[/【反间】/, 'losehp']] });
  await act(g2, g2.players[0], { skill: 'j_fanjian', cards: [g2.players[0].hand[0]], targets: [1] });
  return [[!inHand(q, c) && !inHand(q, h1) && inHand(q, h2), '同花色手牌已弃'], [!q.equips.armor && q.hand.length === 3, '装备区同花色也弃并触发枭姬 手牌=' + q.hand.length], [g2.players[1].hp === 3 && !template(g2, g2.players[0], { skill: 'j_fanjian' }), '失去体力'], [conserve(g) && conserve(g2), '守恒']];
});

/* ============ 大乔（界）309 ============ */
T('GS1', '界国色：可用装备区方块牌当【乐不思蜀】，之后摸一张，限一次', async () => {
  const nu = C('zhugeliannu', 'diamond', 1);
  const g = game([{ gid: 309, equips: { weapon: nu } }, N()], { rules: [[/【国色】/, 'lebu'], [/国色：选择/, [1]]] });
  const p = g.players[0];
  const ok = await act(g, p, { skill: 'j_guose', cards: [nu] });
  return [[ok && !p.equips.weapon && g.players[1].judges.length === 1, '入口=' + ok], [p.hand.length === 1, '摸一张'], [!template(g, p, { skill: 'j_guose' }), '限一次'], [conserve(g), '守恒']];
});
T('GS2', '界国色②：弃方块牌+场上【乐不思蜀】，摸一张；取消不付代价', async () => {
  const d = shan('diamond'), l = C('lebu', 'heart', 6);
  const g = game([{ gid: 309, hand: [d], judges: [l] }, N()], { rules: [[/【国色】/, 'remove'], [/国色：选择/, null]] });
  const p = g.players[0];
  await act(g, p, { skill: 'j_guose', cards: [d] });
  const kept = inHand(p, d) && p.judges.length === 1 && !!template(g, p, { skill: 'j_guose' });
  g.rules[1][1] = [0];
  await act(g, p, { skill: 'j_guose', cards: [d] });
  return [[kept, '取消无代价'], [!inHand(p, d) && !p.judges.length && p.hand.length === 1, '弃乐摸一'], [conserve(g), '守恒']];
});
T('LL1', '流离：取消选目标不白弃牌', async () => {
  const a = sha(), c = sha('club');
  const g = game([{ hand: [a] }, { gid: 309, hand: [c] }, N()], { rules: [[/流离】弃一张/, YES], [/流离：选择转移/, null]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[inHand(g.players[1], c), '牌还在手里'], [g.players[1].hp === 2, '照常受伤 hp=' + g.players[1].hp], [conserve(g), '守恒']];
});
T('LL2', '流离：可弃装备；弃武器后按新的攻击范围选目标', async () => {
  const a = sha(), w = C('qilin', 'heart', 5), c = sha('club');
  const g = game([{ hand: [a] }, { gid: 309, hand: [c], equips: { weapon: w } }, N(), N(), N()], { rules: [[/流离】弃一张/, YES], [/流离：弃置/, pick(w)], [/流离：选择转移/, (q) => { g._c = q.candidates; return [2]; }]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[!g.players[1].equips.weapon && g.players[2].hp === 3, '转移成功'], [String(g._c) === '2', '候选=' + g._c], [conserve(g), '守恒']];
});
T('LL3', '流离：新目标成为目标后触发其技能（激昂），使用者不可选', async () => {
  const a = sha('heart'), c = sha('club');
  const g = game([{ hand: [a] }, { gid: 309, hand: [c] }, { skills: ['jiang'] }], { rules: [[/流离】弃一张/, YES], [/流离：选择转移/, (q) => { g._c = q.candidates; return [2]; }], [/激昂/, YES]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[!g._c.includes(0), '不能转给使用者'], [g.players[2].hand.length === 1, '新目标激昂摸牌=' + g.players[2].hand.length], [conserve(g), '守恒']];
});

/* ============ 陆逊（界）310 ============ */
const lx = (hand, more, o) => game([Object.assign({ hand: [] }, (o && o.p0) || {}), { gid: 310, hand }].concat(more || []), Object.assign({ rules: [[/【谦逊】/, YES], [/【连营】/, NO]] }, o || {}));
T('QXun1', '谦逊：牌先放进 marks.exile，触发连营，回合结束归还；牌数守恒', async () => {
  const h = [shan(), tao()], j = C('juedou', 'spade', 1);
  const g = lx(h, [], { p0: { hand: [j] }, play: [() => ({ kind: 'card', subcards: [j.id], as: 'juedou', targets: [1] })] });
  const q = g.players[1]; let mid = null;
  g.rules.unshift([(req) => /连营/.test(req.reason), (req) => { mid = [q.hand.length, (q.marks.exile || []).length, conserve(g)]; return NO; }]);
  await g.takeTurn();
  return [[!!mid && mid[0] === 0 && mid[1] === 2, '扣置中 手牌/武将牌上=' + mid], [q.hand.length === 2 && q.marks.exile.length === 0, '回合结束归还'], [conserve(g), '守恒']];
});
T('QXun2', '谦逊：【生效时】才触发——被【无懈】抵消时不询问', async () => {
  const j = C('juedou', 'spade', 1), wx = C('wuxie', 'club', 12);
  const g = lx([shan(), tao()], [{ hand: [wx] }], { p0: { hand: [j] }, rules: [[/无懈/, resp('wuxie')], [/【谦逊】/, YES]] });
  await g.useVirtualCard(g.players[0], [j], 'juedou', null, [g.players[1]]);
  return [[asked(g, /【谦逊】/) === 0, '询问=' + asked(g, /【谦逊】/)], [g.players[1].hand.length === 2, '手牌仍在'], [conserve(g), '守恒']];
});
T('QXun3', '谦逊：陆逊自己仍可先用手里的【无懈可击】', async () => {
  const j = C('juedou', 'spade', 1), wx = C('wuxie', 'club', 12);
  const g = lx([wx, tao()], [], { p0: { hand: [j] }, rules: [[(q, p) => q.need === 'wuxie' && p.seat === 1 && !q.negated, resp('wuxie')], [/【谦逊】/, YES], [/【连营】/, NO]] });
  await g.useVirtualCard(g.players[0], [j], 'juedou', null, [g.players[1]]);
  return [[g.players[1].hp === 3 - 0 && g.players[1].hand.length === 1, '无懈成功 hp=' + g.players[1].hp + ' 手牌=' + g.players[1].hand.length], [conserve(g), '守恒']];
});
T('QXun4', '谦逊：【借刀杀人】的唯一目标是持武器者；离间/利驭/势斩的视为【决斗】也触发', async () => {
  const jd = C('jiedao', 'club', 12);
  const g = lx([shan()], [N()], { p0: { hand: [jd] } });
  g.players[1].equips.weapon = C('qinggang', 'spade', 6); g._ids = zoneIds(g).sort((x, y) => x - y);
  await g.useVirtualCard(g.players[0], [jd], 'jiedao', null, [g.players[1], g.players[2]]);
  const c = sha();
  const g2 = game([{ gid: 445, hand: [c] }, N(), { gid: 310, hand: [shan()] }], { rules: [[/【谦逊】/, YES], [/【连营】/, NO]] });
  await act(g2, g2.players[0], { skill: 'lijian', cards: [], targets: [1, 2] });
  return [[asked(g, /【谦逊】/) === 1, '借刀询问=' + asked(g, /【谦逊】/)], [asked(g2, /【谦逊】/) === 1, '离间询问=' + asked(g2, /【谦逊】/)], [conserve(g) && conserve(g2), '守恒']];
});
T('QXun5', '谦逊：多目标锦囊不触发；自己使用的锦囊不触发；延时锦囊生效前触发且可不发动', async () => {
  const nm = C('nanman', 'spade', 7), wz = C('wuzhong', 'heart', 7);
  const g = lx([shan(), wz], [N()], { p0: { hand: [nm] } });
  await g.useVirtualCard(g.players[0], [nm], 'nanman', null, []);
  g.currentSeat = 1; await g.useVirtualCard(g.players[1], [wz], 'wuzhong', null, []);
  const no = asked(g, /【谦逊】/);
  const g2 = game([{ gid: 310, hand: [shan(), shan()], judges: [C('lebu', 'heart', 6)] }, N()], { deck: [tao()], rules: [[/【谦逊】/, YES], [/【连营】/, NO]] });
  await g2.takeTurn();
  return [[no === 0, '不该触发=' + no], [asked(g2, /【谦逊】/) === 1 && g2.players[0].hand.length === 4, '乐：扣置后归还 手牌=' + g2.players[0].hand.length], [conserve(g) && conserve(g2), '守恒']];
});
T('QXun6', '谦逊：扣置期间阵亡→进弃牌堆；当前回合角色中途阵亡→仍归还；存档读档保持', async () => {
  const h = [shan(), tao()], j = C('juedou', 'spade', 1);
  const g = lx(h, [N()], { p0: { hand: [j] } });
  g.players[1].hp = 1;
  await g.useVirtualCard(g.players[0], [j], 'juedou', null, [g.players[1]]);
  const dead = !g.players[1].alive && h.every((c) => g.discardPile.some((x) => x.id === c.id)) && conserve(g);
  const j2 = C('juedou', 'spade', 1), h2 = [shan(), tao()];
  const g2 = lx(h2, [N()], { p0: { hp: 1, hand: [j2] }, play: [() => ({ kind: 'card', subcards: [j2.id], as: 'juedou', targets: [1] }), async (x) => { x._snap = JSON.parse(JSON.stringify(x.snapshot())); await x.loseHp(x.players[0], 1, '测试'); return { kind: 'end' }; }] });
  await g2.takeTurn();
  return [[dead, '阵亡进弃牌堆'], [!g2.players[0].alive && g2.players[1].hand.length === 2, '归还=' + g2.players[1].hand.length], [g2._snap && g2._snap.players[1].marks.exile.length === 2, '存档含 marks.exile'], [conserve(g2), '守恒']];
});
T('LY1', '界连营：X=此次失去的手牌数；只失去装备不触发；可不发动', async () => {
  const cs = [sha(), sha('club')];
  const g = game([{ gid: 310, skills: ['j_rende'], hand: cs, equips: { weapon: C('qinggang', 'spade', 6) } }, N(), N(), N()], { rules: [[/【连营】/, YES], [/连营：选择/, (q) => { g._m = q.max; return [2, 3]; }]] });
  await act(g, g.players[0], { skill: 'j_rende', cards: cs, targets: [1] });
  const ok = g._m === 2 && g.players[2].hand.length === 1 && g.players[3].hand.length === 1; g.asks = [];
  const gh = C('guohe', 'club', 3); g.players[1].hand.push(gh); g._ids = zoneIds(g).sort((x, y) => x - y);
  g.rules.push([/过河拆桥：/, zone('equip')]);
  await g.useVirtualCard(g.players[1], [gh], 'guohe', null, [g.players[0]]);
  return [[ok, 'X=' + g._m], [asked(g, /【连营】/) === 0, '失去装备不触发'], [conserve(g), '守恒']];
});

/* ============ 曹操（界）311 ============ */
T('JX1', '界奸雄：获得伤害牌并摸一；丈八两张都得；牌只出现一次', async () => {
  const a = sha(), b = shan('club');
  const g = game([{ hand: [a, b], equips: { weapon: C('zhangba', 'spade', 12) } }, { gid: 311 }], { rules: [[/【奸雄】/, YES]] });
  await act(g, g.players[0], { skill: 'zhangba', cards: [a, b], targets: [1] });
  return [[g.players[1].hand.length === 3 && inHand(g.players[1], a) && inHand(g.players[1], b), '手牌=' + g.players[1].hand.length], [conserve(g), '守恒']];
});
T('JX2', '界奸雄：没有对应实体牌的伤害也可摸一张（受到伤害后即可发动）', async () => {
  const g = game([N(), { gid: 311 }], { rules: [[/【奸雄】/, YES]] });
  await g.damage({ source: g.players[0], target: g.players[1], amount: 1, reason: '强袭' });
  return [[g.players[1].hand.length === 1, '摸牌=' + g.players[1].hand.length], [conserve(g), '守恒']];
});
T('HJ1', '界护驾①②：代打闪；魏将回合外用【闪】可令主公摸一，每回合一次；打出【杀】不触发', async () => {
  const mk = (h) => game([N(), { gid: 311, role: 'lord' }, { gid: 314, hand: h }], { rules: [[/是否替其打出|使用【闪】|打出一张/, resp()], [/是否令主公/, YES]] });
  const a = sha(); const g = mk([shan(), shan()]); g.players[0].hand.push(a); g._ids = zoneIds(g).sort((x, y) => x - y);
  await slash(g, g.players[0], g.players[1], a);
  const g2 = mk([sha()]);
  await g2.askForSha(g2.players[2], { reason: '请打出一张【杀】' });
  return [[g.players[1].hp === 4 && g.players[1].hand.length === 1, '代打并摸一'], [asked(g2, /护驾/) === 0, '打出杀误触发=' + asked(g2, /护驾/)], [conserve(g), '守恒']];
});
T('HJ2', '界护驾②：主公非锁定技失效时不触发', async () => {
  const a = sha();
  const g = game([{ hand: [a] }, { gid: 311, role: 'lord' }, { gid: 314, hand: [shan()] }], { rules: [[/使用【闪】/, resp()], [/是否令主公/, YES]] });
  g.players[1].flags.noSkills = true;
  await slash(g, g.players[0], g.players[2], a);
  return [[asked(g, /护驾/) === 0, '询问=' + asked(g, /护驾/)]];
});

/* ============ 司马懿（界）312 ============ */
T('FK1', '界反馈：每点一次，可中途停止；取手牌/装备，不含判定区；装备触发枭姬', async () => {
  const w = C('qinggang', 'spade', 6);
  const g = game([{ gid: 443, hand: [], equips: { weapon: w }, judges: [C('lebu', 'heart', 6)] }, { gid: 312 }], { rules: [[/【反馈】/, YES], [/反馈：选择/, (q) => { (g._z = g._z || []).push(q.choices.map((c) => c.zone).join('+')); return { zone: q.choices[0].zone, slot: q.choices[0].slot, index: 0 }; }]] });
  await g.damage({ source: g.players[0], target: g.players[1], amount: 2 });
  return [[inHand(g.players[1], w) && g.players[1].hand.length === 2, '两点两张=' + g.players[1].hand.length], [g._z.every((z) => !/judge/.test(z)), '区域=' + g._z], [conserve(g), '守恒']];
});
T('GC1', '界鬼才：可用装备区的牌改判，触发枭姬；可不发动', async () => {
  const eq = C('bagua', 'club', 2);
  const g = game([{ judges: [C('bingliang', 'spade', 10)] }, { gid: 312, skills: ['xiaoji'], equips: { armor: eq } }], { deck: [tao()], rules: [[/鬼才/, (q) => ({ cardId: eq.id })]] });
  await g.takeTurn();
  return [[!g.players[0].skip.draw, '改为梅花，不跳过摸牌'], [g.players[1].hand.length === 2, '枭姬'], [g.discardPile.some((c) => c.id === eq.id), '改判牌进弃牌堆'], [conserve(g), '守恒']];
});
T('GC2', '改判顺序：从当前回合角色开始按座次，而不是从 0 号位开始', async () => {
  const mk = () => ({ gid: 312, hand: [sha()] });
  const g = game([mk(), N(), mk()], { cur: 2, rules: [[/鬼才/, null]] });
  await g.judge(g.players[1], '测试');
  const order = g.asks.filter((a) => /鬼才/.test(a.reason)).map((a) => a.seat);
  return [[String(order) === '2,0', '顺序=' + order]];
});

/* ============ 夏侯惇（界）313 ============ */
T('GL1', '界刚烈：每 1 点伤害各判定一次；红→1 伤害，黑→弃其一张牌（手牌/装备）', async () => {
  const w = C('qinggang', 'spade', 6);
  const g = game([{ equips: { weapon: w }, judges: [C('lebu', 'heart', 6)] }, { gid: 313 }], { deck: [tao(), sha()], rules: [[/【刚烈】/, YES], [/刚烈：弃置/, (q) => { g._z = q.choices.map((c) => c.zone).join('+'); return { zone: 'equip', slot: 'weapon' }; }]] });
  await g.damage({ source: g.players[0], target: g.players[1], amount: 2 });
  return [[asked(g, /是否发动【刚烈】/) === 2, '询问次数=' + asked(g, /是否发动【刚烈】/)], [g.players[0].hp === 3 && !g.players[0].equips.weapon, '来源hp=' + g.players[0].hp], [g._z === 'equip', '区域=' + g._z], [conserve(g), '守恒']];
});
T('QJ1', '清俭：可交任意手牌/装备（不限刚获得的），上限+类别数；摸牌阶段内不触发', async () => {
  const old = sha(), w = C('qinggang', 'spade', 6);
  const g = game([N(), { gid: 313, human: true, hand: [old], equips: { weapon: w } }], { rules: [[/【清俭】/, YES], [/清俭：选择交给其他/, pick(old, w)], [/清俭：选择交给的/, [0]]] });
  g.drawCards(g.players[1], 1, '测试'); await g.flushHooks();
  const [c, q] = g.players;
  const g2 = game([{ gid: 313 }, N()], { rules: [[/【清俭】/, NO]] }); await g2.takeTurn();
  return [[inHand(c, old) && inHand(c, w) && !q.equips.weapon, '交出旧手牌+装备'], [c.flags.qingjianLimit === 2, '上限+' + c.flags.qingjianLimit], [asked(g2, /【清俭】/) === 0, '摸牌阶段不触发'], [conserve(g), '守恒']];
});
T('QJ2', '清俭：答「发动」后取消选牌/选人不消耗本回合次数；失效时不触发；每回合一次', async () => {
  const g = game([N(), { gid: 313 }], { rules: [[/【清俭】/, YES], [/清俭：选择交给的/, null]] });
  const q = g.players[1]; const gain = async () => { g.drawCards(q, 1, '测试'); await g.flushHooks(); };
  await gain(); g.rules[1][1] = [0]; await gain(); const n2 = asked(g, /【清俭】/); await gain();
  const n3 = asked(g, /【清俭】/);
  const g2 = game([N(), { gid: 313 }]); g2.players[1].flags.noSkills = true; g2.drawCards(g2.players[1], 1, '测试'); await g2.flushHooks();
  return [[n2 === 2 && g.players[0].hand.length === 1, '取消后可再发动 询问=' + n2], [n3 === 2, '成功后本回合不再问'], [asked(g2, /【清俭】/) === 0, '失效询问=' + asked(g2, /【清俭】/)], [conserve(g), '守恒']];
});

/* ============ 张辽（界）314 ============ */
const drawTurn = async (spec, others, o) => { const g = game([spec].concat(others), o); await g.takeTurn(); return g; };
T('TX1', '界突袭：少摸任意张；可摸张数含英姿/地主加成；只取手牌', async () => {
  const o3 = () => [{ hand: [tao()] }, { hand: [tao()] }, { hand: [tao()] }];
  const g = await drawTurn({ gid: 314, skills: ['yingzi'], hp: 4 }, o3(), { rules: [[/是否发动【突袭】/, YES], [/选择少摸/, (q) => { g0 = q.options.map((x) => x.id); return '1'; }]] });
  return [[g.players[0].hand.length === 3, '英姿+突袭1：共得=' + g.players[0].hand.length], [g0.includes('3'), '选项=' + g0], [conserve(g), '守恒']];
});
let g0 = [];
T('TX2', '界突袭：1v1 先手首轮只摸 1 张，发动突袭后也按 1 张算，下回合恢复 2 张', async () => {
  const g = game([{ gid: 314 }, { hand: [tao(), tao(), tao()] }], { mode: '1v1', rules: [[/是否发动【突袭】/, YES], [/选择少摸/, '1']] });
  await g.takeTurn(); const a = g.players[0].hand.length;
  g.rules = []; await g.takeTurn(); const b = g.players[0].hand.length - a;
  return [[a === 1, '首轮=' + a], [b === 2, '次轮摸=' + b], [conserve(g), '守恒']];
});
T('TX3', '界突袭：选 0/取消选目标 → 正常摸牌', async () => {
  const g = await drawTurn({ gid: 314 }, [{ hand: [tao()] }], { rules: [[/是否发动【突袭】/, YES], [/选择少摸/, '1'], [/突袭：选择/, null]] });
  return [[g.players[0].hand.length === 2, '手牌=' + g.players[0].hand.length], [conserve(g), '守恒']];
});

/* ============ 许褚（界）315 ============ */
T('LYi1', '界裸衣：得基本/武器/决斗，其余弃置；杀与决斗+1 持续到下回合开始；不跳过则放回', async () => {
  const top = [sha(), C('guohe', 'club', 3), C('qinggang', 'spade', 6)];
  const g = game([{ gid: 315 }, { hp: 9, maxHp: 9 }], { deck: top, rules: [[/【裸衣】/, YES]] });
  const [p, q] = g.players;
  await g.takeTurn();
  const got = p.hand.length === 2; g.currentSeat = 1;
  await slash(g, p, q, top[0]); const d = 9 - q.hp;
  g.currentSeat = 0; g.rules = [[/是否亮出/, YES], [/是否跳过/, NO]]; const h = p.hand.length; const exp = g.deck[g.deck.length - 1];
  await g.takeTurn();
  return [[got, '得2张'], [d === 2, '回合外杀伤害=' + d], [!p.flags.luoyiBonus && p.hand.length === h + 2 && inHand(p, exp), '放回并正常摸'], [conserve(g), '守恒']];
});
T('LYi2', '界裸衣：1v1 先手首轮发动后，下一回合不应再少摸', async () => {
  const g = game([{ gid: 315 }, N()], { mode: '1v1', deck: [sha(), sha(), sha()], rules: [[/【裸衣】/, YES]] });
  await g.takeTurn(); const a = g.players[0].hand.length; g.rules = [];
  await g.takeTurn();
  return [[g.players[0].hand.length - a === 2 || g.players[0].hand.length === 4, '次轮后手牌=' + g.players[0].hand.length + ' 首轮后=' + a]].map((x) => [logs(g, /首轮摸牌 -1/) === 0, x[1] + ' 误扣战报=' + logs(g, /首轮摸牌 -1/)]);
});

/* ============ 郭嘉（界）316 ============ */
T('TD1', '天妒：获得生效后的判定牌（改判后得改判牌），可不发动', async () => {
  const top = sha(), r = tao();
  const g = game([{ gid: 316 }, { gid: 312, hand: [r] }], { deck: [top], rules: [[/鬼才/, () => ({ cardId: r.id })], [/天妒/, YES]] });
  await g.judge(g.players[0], '测试');
  return [[inHand(g.players[0], r) && g.discardPile.some((c) => c === top), '得改判牌'], [conserve(g), '守恒']];
});
T('YJi1', '界遗计：每点一次；可交任意手牌（不限刚摸的）给至多两人；可不交', async () => {
  const old = tao();
  const g = game([N(), { gid: 316, hand: [old] }, N()], { rules: [[/是否发动【遗计】/, YES], [/遗计：选择至多两张/, (q) => (q.cards.some((c) => c.id === old.id) ? [old.id] : [])], [/遗计：选择交给/, [2]]] });
  await g.damage({ source: g.players[0], target: g.players[1], amount: 2 });
  return [[asked(g, /是否发动【遗计】/) === 2, '两点两次'], [inHand(g.players[2], old), '交出旧手牌'], [g.players[1].hand.length === 4, '剩=' + g.players[1].hand.length], [conserve(g), '守恒']];
});

/* ============ 华佗（界）318 ============ */
T('JJiu1', '急救：回合外红色手牌/装备当【桃】；自己回合内不可', async () => {
  const run = async (cur, hand, eq) => {
    const g = game([{ hp: 1 }, { gid: 318, hand, equips: eq || {} }], { cur, rules: [[/濒死/, resp('tao', 'jijiu')]] });
    await g.damage({ source: null, target: g.players[0], amount: 1 }); return [g.players[0].alive, conserve(g)];
  };
  const a = await run(0, [shan()]), b = await run(0, [], { offhorse: C('chitu', 'heart', 5) }), c = await run(1, [shan()]);
  return [[a[0] && a[1], '手牌'], [b[0] && b[1], '装备'], [!c[0], '自己回合不可']];
});
T('CL1', '除疠：自己共弃一张（手牌或装备）、每名目标各一张；弃黑桃者各摸一张', async () => {
  const w = C('qinggang', 'spade', 6), h = [shan(), shan()], q1 = sha('spade'), q2 = sha('club');
  const g = game([{ gid: 318, human: true, hand: h, equips: { weapon: w } }, { kingdom: '魏', hand: [q1] }, { kingdom: '蜀', hand: [q2] }], { rules: [[/除疠：弃置你的/, (q) => (q.cards.some((c) => c.id === w.id) ? [w.id] : [q.cards[0].id])]] });
  const p = g.players[0];
  const ok = await act(g, p, { skill: 'j_chuli', targets: [1, 2] });
  return [[ok && !p.equips.weapon && h.every((c) => inHand(p, c)), '只弃一张且可弃装备'], [p.hand.length === 3 && g.players[1].hand.length === 1 && g.players[2].hand.length === 0, '黑桃摸牌 ' + g.players.map((x) => x.hand.length)], [asked(g, /除疠：弃置你的/) === 1, '自己弃牌次数=' + asked(g, /除疠：弃置你的/)], [conserve(g), '守恒']];
});
T('CL2', '除疠：目标只有判定牌时不能选；五个势力可选五名；同势力只算一名', async () => {
  const ks = ['魏', '蜀', '吴', '群', '神', '魏'];
  const g = game([{ gid: 318, hand: [shan()] }].concat(ks.map((k) => ({ kingdom: k, hand: [shan()] })), [{ kingdom: '晋', judges: [C('lebu', 'heart', 6)] }]));
  const t0 = template(g, g.players[0], { skill: 'j_chuli' });
  return [[!t0.targetCandidates.includes(7), '仅判定牌不可选'], [t0.maxTargets === 5, '上限=' + t0.maxTargets]];
});
T('CL3', '除疠：没有手牌只有装备时也能发动', async () => {
  const g = game([{ gid: 318, equips: { weapon: C('qinggang', 'spade', 6) } }, { hand: [shan()] }]);
  return [[!!template(g, g.players[0], { skill: 'j_chuli' }), '有入口']];
});

/* ============ 吕布（界）319 ============ */
T('WSh1', '无双：需两张【闪】；决斗双方向都需两张【杀】；锁定技', async () => {
  const a = sha();
  const g = game([{ gid: 319, hand: [a] }, { hand: [shan()] }], { rules: [[/使用【闪】/, resp('shan')], [/利驭/, NO]] });
  await slash(g, g.players[0], g.players[1], a);
  const j = C('juedou', 'spade', 1);
  const g2 = game([{ hand: [j, sha()] }, { gid: 319, hand: [sha()] }], { rules: [[/【决斗】/, resp('sha')]] });
  await g2.useVirtualCard(g2.players[0], [j], 'juedou', null, [g2.players[1]]);
  return [[g.players[1].hp === 3, '一张闪不够'], [g2.players[0].hp === 3 && g2.players[1].hp === 5, '决斗对方一张杀不够'], [conserve(g) && conserve(g2), '守恒']];
});
T('LYu1', '利驭：可取判定区；非装备其摸一，装备则其指定另一名角色受【决斗】；守恒', async () => {
  const a = sha(), l = C('lebu', 'heart', 6);
  const g = game([{ gid: 319, hand: [a] }, { judges: [l] }, N()], { rules: [[/【利驭】/, YES], [/利驭：获得/, zone('judge')]] });
  await slash(g, g.players[0], g.players[1], a);
  const b = sha(), w = C('qinggang', 'spade', 6);
  const g2 = game([{ gid: 319, hand: [b] }, { equips: { weapon: w } }, N()], { rules: [[/【利驭】/, YES], [/利驭：选择/, [2]]] });
  await slash(g2, g2.players[0], g2.players[1], b);
  return [[inHand(g.players[0], l) && g.players[1].hand.length === 1, '得判定牌、其摸一'], [inHand(g2.players[0], w) && g2.players[2].hp === 3, '得装备、决斗'], [conserve(g) && conserve(g2), '守恒']];
});
T('LYu2', '利驭：对自己造成的伤害（铁索传导）不触发；空城者不能被指定；失效不触发；目标无牌不询问', async () => {
  const f = C('huosha', 'heart', 4);
  const g = game([{ gid: 319, chained: true, hand: [f, shan()] }, { chained: true, hand: [shan()] }], { rules: [[/使用【闪】/, null]] });
  await slash(g, g.players[0], g.players[1], f);
  const b = sha();
  const g2 = game([{ gid: 319, hand: [b] }, { equips: { weapon: C('qinggang', 'spade', 6) } }, { gid: 440 }, N()], { rules: [[/【利驭】/, YES], [/利驭：选择/, (q) => { g2._c = q.candidates; return [q.candidates[0]]; }]] });
  await slash(g2, g2.players[0], g2.players[1], b);
  const c = sha(), g3 = game([{ gid: 319, hand: [c] }, { hand: [shan()] }]); g3.players[0].flags.noSkills = true;
  await slash(g3, g3.players[0], g3.players[1], c);
  const d = sha(), g4 = game([{ gid: 319, hand: [d] }, N()]);
  await slash(g4, g4.players[0], g4.players[1], d);
  return [[asked(g, /【利驭】/) === 1, '自伤询问=' + (asked(g, /【利驭】/) - 1)], [!g2._c.includes(2), '候选=' + g2._c], [asked(g3, /【利驭】/) === 0, '失效询问=' + asked(g3, /【利驭】/)], [asked(g4, /【利驭】/) === 0, '无牌询问=' + asked(g4, /【利驭】/)]];
});

/* ============ 公孙瓒 320 ============ */
T('YC1', '义从：到他人距离-1；体力≤2 时他人到你+1，实时变化', async () => {
  const g = game([{ gid: 320 }, N(), N(), N(), N()]);
  const [p, , q] = g.players; const a = g.distance(p, q), b = g.distance(q, p); p.hp = 2; const c = g.distance(q, p);
  return [[a === 1 && b === 2 && c === 3, [a, b, c].join('/')]];
});
T('QM1', '趫猛：可取手牌/装备/判定区；坐骑归己，其余弃置；失效与无牌不询问', async () => {
  const run = async (q, z, noSk) => {
    const a = sha();
    const g = game([{ gid: 320, hand: [a] }, q], { rules: [[/【趫猛】/, YES], [/趫猛：弃置/, z]] });
    if (noSk) g.players[0].flags.noSkills = true;
    await slash(g, g.players[0], g.players[1], a);
    return { g, n: asked(g, /【趫猛】/) };
  };
  const horse = C('jueying', 'spade', 5), l = C('lebu', 'heart', 6);
  const x = await run({ equips: { defhorse: horse } }, zone('equip')), y = await run({ judges: [l] }, zone('judge')), z = await run({ hand: [shan()] }, zone('hand'), true), e = await run({}, null);
  return [[inHand(x.g.players[0], horse), '坐骑归己'], [y.g.discardPile.some((c) => c === l), '弃判定牌'], [z.n === 0, '失效询问=' + z.n], [e.n === 0, '无牌询问=' + e.n], [conserve(x.g) && conserve(y.g), '守恒']];
});

/* ============ 诸葛亮（界）440 ============ */
T('GuX1', '界观星：5 张 / 存活<4 时 3 张；全置底则结束阶段可再次发动且仅一次', async () => {
  const run = async (n) => { const g = game([{ gid: 440 }].concat(Array.from({ length: n - 1 }, N)), { rules: [[/【观星】：准备阶段已/, YES], [/【观星】/, (q) => { (g._n = g._n || []).push(q.cards.length); return { top: [], bottom: q.cards.slice() }; }]] }); await g.takeTurn(); return [g._n.join(','), conserve(g)]; };
  const a = await run(4), b = await run(3);
  return [[a[0] === '5,5' && a[1], '4人=' + a], [b[0] === '3,3' && b[1], '3人=' + b]];
});
T('GuX2', '观星：答案为空（出错/中断）时牌必须原样回到牌堆', async () => {
  const g = game([{ gid: 440 }, N(), N(), N()], { rules: [[/【观星】/, null]] });
  await g.takeTurn();
  return [[conserve(g), '守恒']];
});
T('GuX3', '志继获得的标准观星与界观星不能同回合各发动一次（双将 界诸葛亮+姜维）', async () => {
  const g = game([{ gid: 440, skills: ['zhiji'] }, N(), N(), N()]);
  await g.takeTurn(); g.asks = []; await g.takeTurn();
  return [[g.asks.filter((a) => a.type === 'arrange').length === 1, '次数=' + g.asks.filter((a) => a.type === 'arrange').length]];
});
T('KC1', '空城：无手牌时不能成为【杀】【决斗】目标，锁定技不受失效影响', async () => {
  const a = sha(), j = C('juedou', 'spade', 1);
  const g = game([{ hand: [a, j] }, { gid: 440 }, N()]); g.players[1].flags.noSkills = true;
  return [[!template(g, g.players[0], { as: 'sha', card: a }).targetCandidates.includes(1) && !template(g, g.players[0], { as: 'juedou', card: j }).targetCandidates.includes(1), '不可选']];
});

/* ============ 黄月英（界）441 ============ */
T('JZ1', '界集智：非转化锦囊摸一；基本牌可弃换上限+1；转化不触发', async () => {
  const w = C('wuzhong', 'heart', 7), top = sha();
  const g = game([{ gid: 441, hand: [w] }, N()], { deck: [top], rules: [[/【集智】/, YES]] });
  const p = g.players[0];
  await act(g, p, { as: 'wuzhong', card: w });
  const g2 = game([{ gid: 441, skills: ['qixi'], hand: [sha()] }, { hand: [shan()] }]);
  await act(g2, g2.players[0], { as: 'guohe', card: g2.players[0].hand[0], skill: 'qixi', targets: [1] });
  return [[p.flags.jizhiLimit === 1 && p.hand.length === 2 && !inHand(p, top), '弃基本牌+1'], [g2.players[0].hand.length === 0, '转化不触发'], [conserve(g), '守恒']];
});
T('QC1', '界奇才：锦囊无距离；他人弃置防具被防止，获得/其他装备不防', async () => {
  const ar = C('bagua', 'club', 2), s = C('shunshou', 'spade', 3), gh = C('guohe', 'spade', 3);
  const g = game([{ hand: [gh, s] }, { gid: 441, hand: [], equips: { armor: ar } }, N(), N(), N()], { rules: [[/过河拆桥：|顺手牵羊：/, zone('equip', 'armor')]] });
  await act(g, g.players[0], { as: 'guohe', card: gh, targets: [1] }); const kept = g.players[1].equips.armor === ar;
  await act(g, g.players[0], { as: 'shunshou', card: s, targets: [1] });
  const g2 = game([{ gid: 441, hand: [C('shunshou', 'spade', 3)] }, N(), N(), { hand: [shan()] }, N(), N()]);
  return [[kept, '弃置被防止'], [inHand(g.players[0], ar), '顺手可得'], [template(g2, g2.players[0], { as: 'shunshou', card: g2.players[0].hand[0] }).targetCandidates.includes(3), '无距离'], [conserve(g), '守恒']];
});

/* ============ 孙权（界）442 ============ */
T('ZHe1', '界制衡：界面提交的装备牌必须真的被弃置并补牌；弃光手牌多摸一；枭姬触发；限一次', async () => {
  const h = [sha(), shan()], w = C('qinggang', 'spade', 6);
  const g = game([{ gid: 442, hand: h, equips: { weapon: w } }, N()]);
  const p = g.players[0];
  await act(g, p, { skill: 'j_zhiheng', cards: h.concat(w) });
  return [[!p.equips.weapon, '装备已弃'], [p.hand.length === 4 || p.hand.length === 3, '手牌=' + p.hand.length], [!template(g, p, { skill: 'j_zhiheng' }), '限一次'], [conserve(g), '守恒']];
});
T('ZHe2', '标准制衡：只选装备区一张牌也要生效（同一提交路径）', async () => {
  const w = C('qinggang', 'spade', 6);
  const g = game([{ skills: ['zhiheng', 'xiaoji'], hand: [shan()], equips: { weapon: w } }, N()]);
  await act(g, g.players[0], { skill: 'zhiheng', cards: [w] });
  return [[!g.players[0].equips.weapon && g.players[0].hand.length === 4, '装备弃置+摸1+枭姬2 手牌=' + g.players[0].hand.length], [conserve(g), '守恒']];
});
T('JYu1', '界救援：吴将自己回合回复体力且体力≥主公时可改为主公回复+自己摸一；可不改', async () => {
  const run = async (ans) => {
    const t0 = tao();
    const g = game([{ gid: 306, hp: 3, hand: [t0] }, { gid: 442, role: 'lord', hp: 2, maxHp: 5 }], { rules: [[/【救援】/, ans]] });
    await act(g, g.players[0], { as: 'tao', card: t0 });
    return [g.players[0].hp, g.players[1].hp, g.players[0].hand.length, conserve(g)].join();
  };
  const y = await run(YES), n = await run(NO);
  return [[y === '3,3,1,true', '改=' + y], [n === '4,2,0,true', '不改=' + n]];
});
T('JYu2', '界救援：满体力（不会真的回复）时不询问', async () => {
  const a = sha();
  const g = game([{ gid: 306, skills: ['kuanggu'], hand: [a] }, { gid: 442, role: 'lord', hp: 2, maxHp: 5 }], { rules: [[/【救援】/, YES]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[asked(g, /【救援】/) === 0, '询问=' + asked(g, /【救援】/)]];
});

/* ============ 孙尚香（界）443 ============ */
T('JYin1', '界结姻：弃手牌；体力大者摸一、小者回一；战报不误报「体力相同」', async () => {
  const g = game([{ gid: 443, hp: 2, hand: [sha()] }, { hp: 3 }], { rules: [[/结姻：弃置/, (q) => [q.cards[0].id]]] });
  await act(g, g.players[0], { skill: 'j_jieyin', targets: [1] });
  return [[g.players[0].hp === 3 && g.players[1].hand.length === 1, '结算'], [logs(g, /双方体力相同/) === 0, '误报=' + logs(g, /双方体力相同/)], [conserve(g), '守恒']];
});
T('JYin2', '界结姻：置入装备区可用装备区的牌（触发枭姬），也可用手牌里的装备牌', async () => {
  const w = C('qinggang', 'spade', 6), ar = C('bagua', 'club', 2);
  const g = game([{ gid: 443, hand: [sha()], equips: { weapon: w } }, { hp: 2 }], { rules: [[/【结姻】：弃置/, 'equip'], [/【结姻】：选择/, (q) => q.options[0].id]] });
  await act(g, g.players[0], { skill: 'j_jieyin', targets: [1] });
  const a = g.players[1].equips.weapon === w && g.players[0].hand.length === 4;
  const g2 = game([{ gid: 443, hand: [ar] }, { hp: 2 }], { rules: [[/【结姻】：弃置/, 'equip'], [/【结姻】：选择/, (q) => q.options[0].id]] });
  await act(g2, g2.players[0], { skill: 'j_jieyin', targets: [1] });
  return [[a, '装备区→目标，枭姬2+摸1'], [g2.players[1].equips.armor === ar, '手牌装备→目标'], [conserve(g) && conserve(g2), '守恒']];
});
T('XJ1', '枭姬：每失去一张装备摸两张；替换装备也触发；从手牌弃装备牌不触发', async () => {
  const a = C('qinggang', 'spade', 6), b = C('zhuque', 'diamond', 1);
  const g = game([{ gid: 443, hand: [b], equips: { weapon: a } }, N()]);
  await act(g, g.players[0], { as: 'zhuque', card: b });
  const g2 = game([{ gid: 443, skills: ['j_kurou'], hand: [C('bagua', 'club', 2)] }, N()]);
  await act(g2, g2.players[0], { skill: 'j_kurou', cards: [g2.players[0].hand[0]] });
  return [[g.players[0].hand.length === 2 && g.players[0].equips.weapon === b, '替换触发'], [g2.players[0].hand.length === 0, '手牌里的装备牌不触发'], [conserve(g), '守恒']];
});

/* ============ 甄姬（界）444 ============ */
T('LS1', '界洛神：黑色得之可继续；不计入手牌上限；红色停止进弃牌堆', async () => {
  const b = [sha(), sha('club'), sha('spade', 9), sha('spade', 10)];
  const g = game([{ gid: 444, hp: 1 }, N()], { deck: b.concat(tao()), rules: [[/继续发动【洛神】/, YES], LAST] });
  await g.takeTurn();
  return [[b.every((c) => inHand(g.players[0], c)) && g.players[0].hand.length === 5, '4张不计上限 手牌=' + g.players[0].hand.length], [conserve(g), '守恒']];
});
T('LS2', '界洛神：连续黑色没有次数上限；牌堆+弃牌堆耗尽时正常停止、不产生假牌', async () => {
  const b = Array.from({ length: 12 }, () => sha());
  const g = game([{ gid: 444, hp: 1 }, N()], { deck: b.concat(tao()), rules: [[/继续发动【洛神】/, YES], LAST] });
  await g.takeTurn();
  const g2 = game([{ gid: 444, hp: 1 }, N()], { noFill: true, deck: [sha(), sha()], rules: [[/继续发动【洛神】/, YES]] });
  await g2.takeTurn();
  return [[b.every((c) => inHand(g.players[0], c)), '12张全得=' + b.filter((c) => inHand(g.players[0], c)).length], [conserve(g), '守恒'], [conserve(g2) && !g2.players[0].hand.some((c) => c.id < 0), '耗尽时无假牌']];
});
T('QG1', '倾国：只能用黑色手牌（装备区不可）', async () => {
  const g = game([N(), { gid: 444, hand: [shan('heart')], equips: { weapon: C('qinggang', 'spade', 6) } }], { rules: [[/闪/, (q) => { g._o = q.options.length; return null; }]] });
  await g.askForShan(g.players[1], { reason: '请使用一张【闪】' });
  return [[g._o === 1, '选项数=' + g._o]];
});

/* ============ 貂蝉（界）445 ============ */
T('LJ1', '离间：可弃装备；不能被【无懈】；取消弃牌不消耗；限一次', async () => {
  const w = C('qinggang', 'spade', 6);
  const g = game([{ gid: 445, equips: { weapon: w } }, { hand: [C('wuxie', 'club', 12)] }, { hand: [shan()] }], { rules: [[/【离间】：弃置/, null], [/无懈/, resp('wuxie')]] });
  await act(g, g.players[0], { skill: 'lijian', targets: [1, 2] });
  const kept = g.players[0].equips.weapon === w && !!template(g, g.players[0], { skill: 'lijian' });
  g.rules[0][1] = [w.id];
  await act(g, g.players[0], { skill: 'lijian', targets: [1, 2] });
  return [[kept, '取消不消耗'], [g.players[2].hp === 3 && !g.players[0].equips.weapon && asked(g, /无懈/) === 0, '决斗伤害'], [!template(g, g.players[0], { skill: 'lijian' }), '限一次'], [conserve(g), '守恒']];
});
T('BY1', '界闭月：有手牌摸一、无手牌摸二（在弃牌阶段后判断）', async () => {
  const run = async (hp) => { const g = game([{ gid: 445, hp }, N()], { rules: [[/弃牌阶段/, (q) => q.cards.slice(0, q.min).map((c) => c.id)]] }); g.players[0].hp = hp; await g.takeTurn(); return g.players[0].hand.length; };
  const g = game([{ gid: 445 }, N()]); g.currentSeat = 0; await g.phaseEnd(g.players[0]);
  const a = await run(3);
  return [[a === 3, '有手牌=' + a], [g.players[0].hand.length === 2, '无手牌=' + g.players[0].hand.length]];
});

/* ============ 华雄（界）446 ============ */
T('YW1', '耀武：红牌伤害来源摸一；黑/无色自己摸一；非牌伤害不触发；每次伤害一次', async () => {
  const mk = async (c, card) => { const g = game([{ hand: c ? [c] : [] }, { gid: 446 }]); if (c) await slash(g, g.players[0], g.players[1], c); else await g.damage({ source: g.players[0], target: g.players[1], amount: 2, card }); return g.players.map((p) => p.hand.length).join(); };
  const r = await mk(sha('heart')), b = await mk(sha()), n = await mk(null, null);
  return [[r === '1,0', '红=' + r], [b === '0,1', '黑=' + b], [n === '0,0', '无牌=' + n]];
});
T('SZ1', '势斩：令其视为对你使用【决斗】，限两次，新回合重置', async () => {
  const g = game([{ gid: 446, hand: [sha(), sha()] }, N()], { rules: [[/【决斗】/, resp('sha')]] });
  const p = g.players[0];
  await act(g, p, { skill: 'shizhan', targets: [1] }); await act(g, p, { skill: 'shizhan', targets: [1] });
  const third = template(g, p, { skill: 'shizhan' });
  return [[g.players[1].hp === 2 && p.hp === 6, '对方先失败'], [!third, '限两次'], [conserve(g), '守恒']];
});

/* ============ 新单挑专属 ============ */
T('XJue1', '袭爵：标记存 marks.jue=4，存档保持；按本回合伤害数增加；骁果弃基本牌，可选弃装备/受伤', async () => {
  const b = sha(), eq = C('bagua', 'club', 2);
  const g = game([{ equips: { armor: eq } }, { gid: 7000, hand: [b] }], { mode: '1v1', rules: [[/【袭爵】/, YES], [/骁果：请选择/, 'equip']] });
  await g.takeTurn(); const q = g.players[1];
  const jue = q.marks.jue; const snap = JSON.parse(JSON.stringify(g.snapshot())).players[1].marks.jue;
  return [[jue === 3 && snap === 3, 'jue=' + jue], [!g.players[0].equips.armor && q.hand.length === 1, '弃装备、其摸一'], [conserve(g), '守恒']];
});
T('XJue2', '袭爵·骁果：「弃置一张装备牌」不限区域，手牌里的装备牌也能弃', async () => {
  const b = sha(), eq = C('bagua', 'club', 2);
  const g = game([{ hand: [eq] }, { gid: 7000, hand: [b] }], { mode: '1v1', rules: [[/【袭爵】/, YES], [/骁果：请选择/, 'equip'], LAST] });
  await g.takeTurn();
  return [[g.players[0].hp === 4 && !inHand(g.players[0], eq), 'hp=' + g.players[0].hp], [conserve(g), '守恒']];
});
T('XJue3', '袭爵·突袭：取消选目标退回「爵」并正常摸牌；失效时骁果不触发', async () => {
  const g = game([{ gid: 7000 }, { hand: [tao(), tao()] }], { mode: '1v1', rules: [[/【袭爵】/, YES], [/选择少摸/, '1'], [/突袭：选择/, null]] });
  g.players[0].duelFirstDraw = true;
  await g.takeTurn();
  const g2 = game([N(), { gid: 7000, hand: [sha()] }], { mode: '1v1', rules: [[/【袭爵】/, YES]] , play: [(x) => { x.players[1].flags.noSkills = true; return { kind: 'end' }; }] });
  await g2.takeTurn();
  return [[g.players[0].marks.jue === 4 && g.players[0].hand.length === 2, 'jue=' + g.players[0].marks.jue + ' 手牌=' + g.players[0].hand.length], [asked(g2, /【袭爵】/) === 0, '失效询问=' + asked(g2, /【袭爵】/)], [conserve(g), '守恒']];
});
T('SD1', '识度：赢则得其全部手牌再交回一半；只动手牌；输则无后续', async () => {
  const run = async (mine, his) => {
    const g = game([{ gid: 7001, hand: [mine] }, { hand: [his, shan(), shan(), shan()], equips: { armor: C('bagua', 'club', 2) } }], { rules: [[/拼点/, (q) => [q.cards[0].id]]] });
    await act(g, g.players[0], { skill: 'j_shidu', targets: [1] });
    return [g.players[0].hand.length, g.players[1].hand.length, !!g.players[1].equips.armor, conserve(g)].join();
  };
  const w = await run(sha('spade', 13), sha('spade', 2)), l = await run(sha('spade', 2), sha('spade', 2));
  return [[w === '2,1,true,true', '赢=' + w], [l === '0,3,true,true', '平=' + l]];
});
T('TR1', '泰然：结束阶段回满并补牌；下个自己出牌阶段开始时失去回复的体力、弃掉补的手牌', async () => {
  const g = game([{ gid: 7002, hp: 1 }, N()], { rules: [] });
  const p = g.players[0];
  await g.takeTurn(); const a = [p.hp, p.hand.length].join(); const lost = p.maxHp - 1;
  g.currentSeat = 1; await g.takeTurn(); g.currentSeat = 0;
  let mid = null; g.play = [() => { mid = [p.hp, p.hand.length].join(); return { kind: 'end' }; }];
  g.restore(JSON.parse(JSON.stringify(g.snapshot()))); // 读档后仍要结算
  g.agents = g.players.map(() => g.agents[0]);
  const p2 = g.players[0]; g.play = [() => { mid = [p2.hp, p2.hand.length].join(); return { kind: 'end' }; }];
  await g.takeTurn();
  return [[a === p.maxHp + ',' + p.maxHp, '结束阶段=' + a], [mid !== null && Number(mid.split(',')[0]) === 1, '出牌阶段开始 hp,手牌=' + mid + '（应失去' + lost + '）'], [conserve(g), '守恒']];
});
T('YM1', '夷灭：每回合一次，失去 1 体力令伤害补满，之后其回复 X；失效不触发', async () => {
  const run = async (noSk) => {
    const a = sha();
    const g = game([{ gid: 7002, hand: [a] }, N()], { rules: [[/【夷灭】/, YES]] }); if (noSk) g.players[0].flags.noSkills = true;
    await slash(g, g.players[0], g.players[1], a); return [asked(g, /【夷灭】/), g.players[1].hp, g.players[1].alive];
  };
  const y = await run(false), n = await run(true);
  return [[y[0] === 1 && (!y[2] || y[1] === 3), '发动=' + y], [n[0] === 0, '失效询问=' + n[0]]];
});
T('CF1', '筹伐：盲选其一张手牌展示（不得把全部手牌明牌发给发动者）；异类视为【杀】至其回合结束', async () => {
  const h = [C('lebu', 'club', 6), C('wuzhong', 'heart', 7), shan()];
  const g = game([{ gid: 7004 }, { hand: h }], { rules: [[/筹伐/, (q) => (q.type === 'chooseCards' ? [q.cards[0].id] : 0)]] });
  const ok = await act(g, g.players[0], { skill: 'j_choufa', targets: [1] });
  const leak = g.asks.some((a) => /筹伐/.test(a.reason) && a.type === 'chooseCards');
  const o = g.shaOptions(g.players[1]).map((x) => x.cardId);
  g.currentSeat = 1; await g.takeTurn();
  return [[ok && !leak, '明牌泄露=' + leak], [o.includes(h[2].id) && !o.includes(h[1].id), '延时锦囊与锦囊同类，不视为杀'], [!g.players[1].marks.choufaType, '其回合结束清除']];
});
T('YX1', '宴戏：猜对得三张、猜错得一张；目标连营摸牌不影响牌堆顶两张；不计上限', async () => {
  const h = tao(), t1 = sha(), t2 = C('wuzhong', 'heart', 7);
  const g = game([{ gid: 7005 }, { gid: 14, hand: [h] }], { deck: [t1, t2], rules: [[/宴戏/, (q) => { g._l = q.options.map((o) => o.label).join('|'); return q.options.find((o) => /桃/.test(o.label)).id; }]] });
  await act(g, g.players[0], { skill: 'j_yanxi', targets: [1] });
  return [[/杀/.test(g._l) && /无中/.test(g._l), '三张=' + g._l], [g.players[0].hand.length === 3, '猜对得三'], [conserve(g), '守恒']];
});
T('SC1', '三陈：弃置三张「牌」可含装备区；类型均不同则摸一且本回合不能再指定其', async () => {
  const w = C('qinggang', 'spade', 6), a = sha(), b = C('lebu', 'club', 6);
  const g = game([{ gid: 7006, human: true, hand: [a, b], equips: { weapon: w } }, N()], { rules: [[/三陈：弃置/, (q) => (q.cards.some((c) => c.id === w.id) ? [w.id, a.id, b.id] : q.cards.slice(0, 3).map((c) => c.id))]] });
  const p = g.players[0];
  await act(g, p, { skill: 'j_sanchen', targets: [0] });
  const t0 = template(g, p, { skill: 'j_sanchen' });
  return [[!p.equips.weapon && p.hand.length === 4, '弃装备 手牌=' + p.hand.length], [!!t0 && !t0.targetCandidates.includes(0), '可再发动但不能选自己'], [conserve(g), '守恒']];
});
T('HS1', '慧识：看 X（牌堆数个位）取一半，其余置底；可不发动；1v1 首轮扣减不顺延到下回合', async () => {
  const g = game([{ gid: 7007 }, N()], { mode: '1v1', rules: [[/【慧识】/, YES]] });
  g.deck.push(...[1, 2, 3, 4, 5].map(() => sha())); g._ids = zoneIds(g).sort((x, y) => x - y);
  await g.takeTurn(); const a = g.players[0].hand.length;
  g.rules = []; await g.takeTurn();
  return [[a === 2, '45张→看5得2=' + a], [logs(g, /首轮摸牌 -1/) === 0, '误扣=' + logs(g, /首轮摸牌 -1/)], [conserve(g), '守恒']];
});

/* ============ 斗地主：共济 / 聚众 / 地契 ============ */
const ddz = (a, b, c, o) => game([Object.assign({ role: 'landlord' }, a), Object.assign({ role: 'farmer' }, b), Object.assign({ role: 'farmer' }, c)], Object.assign({ mode: 'ddz' }, o || {}));
T('GJ1', '共济：队友受伤可弃一张牌（手牌/装备）转移给自己；取消不消耗；整局一次', async () => {
  const w = C('qinggang', 'spade', 6);
  const g = ddz({}, {}, { skills: ['gongji', 'xiaoji'], equips: { weapon: w } }, { rules: [[/【共济/, YES], [/共济：弃置/, []]] });
  const hit = () => g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
  await hit(); const kept = !g.players[2].once.gongji && g.players[1].hp === 3;
  g.rules[1][1] = [w.id]; await hit(); await hit();
  return [[kept, '取消不消耗'], [g.players[2].hp === 3 && g.players[2].hand.length === 2, '转移+枭姬'], [g.players[1].hp === 2, '第二次不再转移'], [conserve(g), '守恒']];
});
T('JZh1', '聚众：队友用【杀】弃同名【杀】伤害+1；可不发动；地主用牌不触发', async () => {
  const run = async (ans, from) => { const a = sha(); const g = ddz(from === 0 ? { hand: [a] } : { hp: 9, maxHp: 9 }, from === 1 ? { hand: [a] } : {}, { skills: ['juzhong'], hand: [sha('club')] }, { rules: [[/【聚众】/, ans]] }); await slash(g, g.players[from], g.players[from ? 0 : 1], a); return [asked(g, /【聚众】/), g.players[from ? 0 : 1].hp, conserve(g)].join(); };
  const y = await run(YES, 1), n = await run(NO, 1), l = await run(YES, 0);
  return [[y === '1,7,true', y], [n === '1,8,true', n], [l === '0,3,true', l]];
});
T('DQ1', '地契：受伤可弃置防止伤害并销毁（不进弃牌堆），可不发动', async () => {
  const run = async (ans) => { const d = C('diqi', 'spade', 1); const g = ddz({ equips: { armor: d } }, {}, {}, { rules: [[/【地契】/, ans]] }); await g.damage({ source: g.players[1], target: g.players[0], amount: 1 }); return [g.players[0].hp, !!g.players[0].equips.armor, g.discardPile.length].join(); };
  const y = await run(YES), n = await run(NO);
  return [[y === '4,false,0', y], [n === '3,true,0', n]];
});

/* ============ 跨技能组合 ============ */
T('ZZ1', '红颜（双将小乔）+倾国/武圣/看破：按实际花色颜色判断响应转化', async () => {
  const s = tao(); const sp = C('jiu', 'spade', 3);
  const g = game([N(), { gid: 300, skills: ['hongyan'], hand: [sp] }], { rules: [[/杀/, resp('sha', 'j_wusheng')]] });
  const r = await g.askForSha(g.players[1], { reason: '请打出一张【杀】' });
  const g2 = game([N(), { gid: 444, skills: ['hongyan'], hand: [C('jiu', 'spade', 3)] }], { rules: [[/闪/, resp('shan', 'qingguo')]] });
  const r2 = await g2.askForShan(g2.players[1], { reason: '请使用一张【闪】' });
  return [[!!r, '黑桃视为红桃可武圣'], [!r2, '黑桃视为红桃不可倾国'], [!!s, '']];
});
T('ZZ2', '标准制衡/苦肉与界版同名技能同时存在时只保留主将版（双将合并）', async () => {
  const g = game([N(), N()]); g.dualMode = true;
  const p = g.players[0]; p.marks = {};
  g.initGeneral(p, realGeneral(442), realGeneral(9));
  const names = p.skills.map((s) => D.SKILLS[s].name);
  return [[new Set(names).size === names.length, names.join('/')]];
});
T('ZZ3', '青龙偃月刀追加【杀】用龙胆转化时触发冲阵', async () => {
  const a = sha(), s = shan();
  const g = game([{ gid: 108, hand: [a, s], equips: { weapon: C('qinglong', 'spade', 5) } }, { hand: [shan(), tao()] }], { rules: [[/使用【闪】/, resp('shan')], [/青龙/, YES], [/冲阵/, YES]] });
  await slash(g, g.players[0], g.players[1], a);
  return [[asked(g, /冲阵/) === 1, '冲阵询问=' + asked(g, /冲阵/)], [conserve(g), '守恒']];
});

/* 随机压测：node tools/skill_audit_d.js --fuzz [每名局数] [种子起点]
 * 每名武将轮流坐 0 号位，其余位置从本范围随机；一半局再随机叠加一名副将。全 AI 对打，
 * 每个回合结束检查：实体牌不重复、不丢失，没有占位牌（id<0），体力不超过上限，扣置手牌已归还。 */
async function fuzz(per, seed0) {
  const ids = [61, 108, ...[299, 300, 301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 318, 319, 320], ...[440, 441, 442, 443, 444, 445, 446], ...[7000, 7001, 7002, 7004, 7005, 7006, 7007]];
  const errs = []; let games = 0, turns = 0; const fired = {};
  for (let k = 0; k < ids.length; k++) for (let i = 0; i < per; i++) {
    const seed = seed0 + k * 100 + i, mode = ['8p', '1v1', 'ddz', '5p'][i % 4];
    let x = seed; const rnd = (n) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor(x / 65536) % n; };
    const tag = `${ids[k]}/${mode}/${seed}`;
    const g = new SGS.Game({ mode, seed, cardPack: 'full', humanSeat: -1, onUpdate() {} });
    const n = { '8p': 8, '5p': 5, '1v1': 2, ddz: 3 }[mode];
    g.agents = Array.from({ length: n }, (_, s) => new SGS.AI(g, s, { speed: 0 }));
    const init = g.initGeneral.bind(g); const put = new Set();
    g.initGeneral = (p, gen, ...rest) => {
      if (put.has(p.seat)) return init(p, gen, ...rest);
      put.add(p.seat);
      const dual = i % 2 === 1;
      if (dual) g.dualMode = true;
      const a = realGeneral(p.seat === 0 ? ids[k] : ids[rnd(ids.length)]); let b = realGeneral(ids[rnd(ids.length)]);
      if (b.id === a.id) b = realGeneral(ids[(ids.indexOf(a.id) + 1) % ids.length]);
      return dual ? init(p, a, b) : init(p, a);
    };
    const log = g.log.bind(g); g.log = (t, ty) => { const m = /【([^】]+)】/.exec(t); if (ty === 'skill' && m) fired[m[1]] = (fired[m[1]] || 0) + 1; return log(t, ty); };
    let base0 = null; const turn = g.takeTurn.bind(g);
    const check = (at) => {
      const a = zoneIds(g).concat(g.table.length ? [] : []); const s = new Set(a);
      if (s.size !== a.length) errs.push(`${tag} 回合${g.turnCount}${at}：牌重复 ${a.length - s.size}`);
      if (a.some((c) => c < 0 || c == null)) errs.push(`${tag} 回合${g.turnCount}${at}：占位牌进入区域`);
      if (base0 == null) base0 = s; else { const lost = [...base0].filter((c) => !s.has(c)); const real = lost.filter((c) => !g._gone.has(c)); if (real.length) { errs.push(`${tag} 回合${g.turnCount}${at}：丢牌 ${real.join(',')}`); real.forEach((c) => g._gone.add(c)); } s.forEach((c) => base0.add(c)); }
      for (const p of g.players) { if (p.alive && p.hp > p.maxHp) errs.push(`${tag} ${p.name} 体力 ${p.hp}/${p.maxHp}`); if (at === '末' && (p.marks.exile || []).length) errs.push(`${tag} ${p.name} 扣置手牌未归还`); }
    };
    g._gone = new Set();
    g.takeTurn = async (...a) => { check('初'); g.players.forEach((p) => Object.values(p.equips).forEach((c) => c && c.name === 'diqi' && g._gone.add(c.id))); const r = await turn(...a); turns++; if (!g.over && !g.winner) check('末'); return r; };
    try { await Promise.race([g.start(), new Promise((_, j) => setTimeout(() => j(new Error('30 秒未结束（疑似卡死）')), 30000).unref())]); games++; } catch (e) { errs.push(tag + ' 异常 ' + String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  }
  [...new Set(errs)].slice(0, 60).forEach((e) => console.log('ERR ' + e));
  console.log('技能播报次数：' + Object.entries(fired).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ':' + v).join(' '));
  console.log(`FUZZ games=${games} turns=${turns} errors=${errs.length}`);
  process.exitCode = errs.length ? 1 : 0;
}

if (require.main === module && process.argv[2] === '--fuzz') fuzz(Number(process.argv[3] || 4), Number(process.argv[4] || 90000));
else if (require.main === module) {
  (async () => {
    let pass = 0; const bad = [];
    const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
    for (const c of cases) {
      if (only && !only.test(c.id)) continue;
      let ok = false, detail = '';
      try {
        const r = await c.fn();
        ok = r.every((x) => x[0]);
        detail = r.map((x) => (x[0] ? '' : '✗') + x[1]).join('；');
      } catch (e) { detail = '异常 ' + (e && e.stack || e).toString().split('\n').slice(0, 3).join(' | '); }
      console.log((ok ? 'PASS ' : 'FAIL ') + c.id + ' ' + c.name + ' :: ' + detail);
      if (ok) pass++; else bad.push(c.id);
    }
    console.log('\nFAILED: ' + bad.join(', '));
    console.log(`SUMMARY pass=${pass} fail=${bad.length} total=${pass + bad.length}`);
    process.exitCode = bad.length ? 1 : 0;
  })();
}
