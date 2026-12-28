/* 标准包 25 名武将（id 1～25）技能与触发时机专项审计
 * 全部走真实入口：buildPlayActions → executeAction、phaseXxx / takeTurn、damage、askForShan 等，不直接调用技能函数。
 * 用法：node tools/skill_audit_a.js [用例号]
 *       node tools/skill_audit_a.js --probe=8   每名武将各跑 8 局随机对局（含双将、随机取消、存读档、牌守恒）
 * A 开头是技能时机，Z 开头是「牌的区域」（手牌 / 装备区 / 判定区），R 开头是 2026-12-28 对齐官方规则集的口径（含其他包武将）。
 */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 1000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name];
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color };
};
const ALL = [].concat(D.GENERALS, D.EXTRA_GENERALS || []);
const G = (id) => ALL.find((x) => x.id === id);
const withSkill = (s) => D.GENERALS.find((x) => x.skills.includes(s)).id;

// spec：{ ids:[武将 id...], role, hp, maxHp } —— 技能取自真实武将牌；ids 为空是白板
function P(spec, seat) {
  const gens = (spec.ids || []).map(G);
  const g0 = gens[0] || { id: 990 + seat, name: '白板' + seat, kingdom: '群', gender: 'male', hp: 4, skills: [] };
  const maxHp = spec.maxHp == null ? g0.hp : spec.maxHp;
  const skills = [];
  for (const g of gens) for (const s of g.skills) if (!skills.includes(s)) skills.push(s);
  return {
    seat, name: g0.name, role: spec.role || 'rebel', isHuman: false,
    general: Object.assign({}, g0), secondGeneral: gens[1] || null,
    kingdom: spec.kingdom || g0.kingdom, gender: spec.gender || g0.gender,
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {},
    revealed: false, givenRende: 0, slashCount: 0, skills,
  };
}
// rules：[[/原因|需要|类型 正则/, 答案或函数]...]，函数返回 undefined 表示不处理；都未命中走默认答案（不发动 / 不响应 / 最少张数）
function game(specs, rules = [], opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s || {}, i));
  g.players.forEach((p) => { if (p.role === 'lord') g.lordSeat = p.seat; });
  g.currentSeat = opt.cur || 0; g.phase = opt.phase || 'play'; g.turnCount = 3;
  g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {};
  g.checkWin = () => {};
  g.asks = [];
  const agent = {
    async decide(req) {
      const p = req.player; g.asks.push({ seat: p.seat, type: req.type, need: req.need, reason: req.reason || '', req });
      for (const [re, ans] of rules) {
        if (!re.test((req.reason || '') + '|' + (req.need || '') + '|' + req.type)) continue;
        const r = typeof ans === 'function' ? ans(p, req, g) : ans;
        if (r !== undefined) return r;
      }
      switch (req.type) {
        case 'play': return { kind: 'end' };
        case 'chooseCards': return (req.cards || []).slice(0, req.min || 0);
        case 'chooseTargets': return (req.candidates || []).slice(0, req.min || 0);
        case 'chooseOption': { const no = req.options.find((o) => o.id === 'no'); return no ? 'no' : req.options[0].id; }
        case 'chooseCardFrom': { const c = req.choices[0]; return c.zone === 'hand' ? { zone: 'hand', index: 0 } : c.zone === 'equip' ? { zone: 'equip', slot: c.slot } : { zone: 'judge', cardId: c.card.id }; }
        case 'chooseHiddenCard': return 0;
        case 'arrange': return { top: req.cards.slice(), bottom: [] };
        case 'pickFrom': return req.cards[0].id;
        case 'distribute': return req.cards.map((c) => ({ cardId: c.id, seat: p.seat }));
        default: return null;
      }
    },
  };
  g.agents = g.players.map(() => agent);
  for (let i = 0; i < 30; i++) g.deck.push(C('sha', 'club', (i % 13) + 1)); // 默认牌堆：全是梅花【杀】
  // 记录每次「失去牌」真正按哪个区域结算（afterLoseCardsHook 拿到的分组）以及「获得牌」
  g.lost = []; g.gained = [];
  const h0 = g.afterLoseCardsHook, g0 = g.afterCardGain;
  g.afterLoseCardsHook = function (p, all, hand, ...r) { all.forEach((c) => g.lost.push(`${p.seat}:${hand.includes(c) ? 'hand' : 'equip'}:${c.id}`)); return h0.call(g, p, all, hand, ...r); };
  g.afterCardGain = function (p, cs) { (cs || []).forEach((c) => g.gained.push(`${p.seat}:${c.id}`)); return g0.call(g, p, cs); };
  return g;
}
const top = (g, ...cards) => { for (const c of cards.slice().reverse()) g.deck.push(c); return cards; };
const asked = (g, re) => g.asks.filter((a) => re.test(a.reason));
const resp = (skill) => (p, req) => { const o = (req.options || []).find((x) => !skill || x.skill === skill); return o ? { cardId: o.cardId, cardId2: o.cardId2, as: o.as, skill: o.skill } : null; };
const logN = (g, re) => g.logs.filter((l) => re.test(l.text)).length;
const YES = (p, r) => (r.type === 'chooseOption' ? 'yes' : undefined);
// 从真实可用动作里找一个并执行；找不到或目标不合法返回 false
function find(g, seat, want) {
  return g.buildPlayActions(g.players[seat]).find((x) => (want.skill === undefined || (x.skill || null) === want.skill) && (want.as === undefined || x.as === want.as) && (!want.card || (x.subcards || []).includes(want.card.id)));
}
async function act(g, seat, want, targets = [], cards = []) {
  const a = find(g, seat, want);
  if (!a) return false;
  if (a.targetCandidates && a.as !== 'jiedao' && targets.some((s) => !a.targetCandidates.includes(s))) return false;
  await g.executeAction(g.players[seat], Object.assign({}, a, { targets, cards: cards.map((c) => c.id) }));
  await g.flushHooks();
  return true;
}
// 牌守恒：同一 id 不得出现在两处
function dup(g) {
  const seen = new Map(), bad = [];
  const add = (c, z) => { if (!c) return; if (seen.has(c.id)) bad.push(`${c.name}#${c.id}@${seen.get(c.id)}+${z}`); seen.set(c.id, z); };
  g.deck.forEach((c) => add(c, '牌堆')); g.discardPile.forEach((c) => add(c, '弃牌堆'));
  for (const p of g.players) { p.hand.forEach((c) => add(c, p.seat + '手')); Object.values(p.equips).forEach((c) => add(c, p.seat + '装')); p.judges.forEach((c) => add(c, p.seat + '判')); }
  return bad;
}
const delayed = (name, suit, rank) => { const c = C(name, suit, rank); return Object.assign({}, c, { cards: [c], _orig: c }); };
const results = [];
function t(id, name, cond, detail) { results.push({ id, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); }
const cases = [];
const T = (id, name, fn) => cases.push({ id, name, fn });

// ===================== 1 刘备 =====================
T('A01', '仁德：给出第二张起回 1 点，每阶段只回一次', async (id, n) => {
  const g = game([{ ids: [1], hp: 1 }, {}, {}]); const p = g.players[0];
  const cs = [0, 1, 2, 3, 4].map((i) => C('shan', 'diamond', i + 2)); p.hand = cs.slice();
  await act(g, 0, { skill: 'rende' }, [1], [cs[0]]); const h1 = p.hp;
  await act(g, 0, { skill: 'rende' }, [2], [cs[1]]); const h2 = p.hp;
  await act(g, 0, { skill: 'rende' }, [1], [cs[2], cs[3]]);
  t(id, n, h1 === 1 && h2 === 2 && p.hp === 2 && g.players[1].hand.length === 3 && !dup(g).length, `hp=${h1}/${h2}/${p.hp}（应1/2/2）`);
});
T('A02', '激将（出牌）：无人响应不占次数；响应后按其牌面结算并占次数', async (id, n) => {
  const g = game([{ ids: [1], role: 'lord' }, { ids: [2] }, {}], [[/激将/, (p, r) => (g.go ? resp()(p, r) : null)]]);
  g.players[1].hand = [C('huosha', 'heart', 4)];
  await act(g, 0, { skill: 'jijiang' }, [2]); const c0 = g.players[0].slashCount, keep = !!find(g, 0, { skill: 'jijiang' });
  g.go = true; await act(g, 0, { skill: 'jijiang' }, [2]);
  t(id, n, c0 === 0 && keep && g.players[0].slashCount === 1 && g.players[2].hp === 3 && !dup(g).length, `未响应次数=${c0} 响应后次数=${g.players[0].slashCount} 目标hp=${g.players[2].hp}`);
});
T('A03', '激将/护驾：从主公下家起按座次询问', async (id, n) => {
  const g = game([{ ids: [2] }, { ids: [1], role: 'lord' }, { ids: [3] }], [], { cur: 1 });
  g.players[0].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('sha', 'spade', 8)];
  await g.askForSha(g.players[1], { reason: '南蛮' });
  const o1 = asked(g, /激将/).map((a) => a.seat).join();
  g.asks.length = 0; await act(g, 1, { skill: 'jijiang' }, [0]); const o3 = asked(g, /激将/).map((a) => a.seat).join();
  const h = game([{ ids: [17] }, { ids: [15], role: 'lord' }, { ids: [18] }], [], { cur: 1 });
  h.players[0].hand = [C('shan', 'heart', 7)]; h.players[2].hand = [C('shan', 'heart', 8)];
  await h.askForShan(h.players[1], { reason: '杀' });
  const o2 = asked(h, /需要【闪】/).map((a) => a.seat).join();
  t(id, n, o1 === '2,0' && o2 === '2,0' && o3 === '2,0', `激将响应=${o1} 激将出牌=${o3} 护驾=${o2}（应2,0）`);
});
// ===================== 2 关羽 =====================
T('A04', '武圣：装备区红牌可使用与打出，失去装备触发枭姬', async (id, n) => {
  const g = game([{ ids: [2, 25] }, {}], [[/决斗/, resp('wusheng')]]); const p = g.players[0];
  p.equips.defhorse = C('zhuahuang', 'heart', 13);
  const ok = await act(g, 0, { skill: 'wusheng', card: p.equips.defhorse }, [1]);
  const h1 = p.hand.length; p.equips.offhorse = C('chitu', 'heart', 5); p.hand = [];
  const r = await g.askForSha(p, { reason: '决斗' });
  t(id, n, ok && h1 === 2 && g.players[1].hp === 3 && !!r && !p.equips.offhorse && p.hand.length === 2 && !dup(g).length, `使用=${ok} 枭姬摸=${h1}（应2） 打出=${!!r} 枭姬摸=${p.hand.length}（应2）`);
});
T('A05', '红颜 + 武圣/倾国/急救：响应时按改后的花色判断', async (id, n) => {
  const xq = withSkill('hongyan');
  const g = game([{ ids: [xq, 2] }, { ids: [xq, 21] }, { ids: [xq, 22] }, { hp: 0 }], [], { cur: 3 });
  for (const i of [0, 1, 2]) g.players[i].hand = [C('shandian', 'spade', 1)];
  const play = !!find(g, 0, { skill: 'wusheng' });
  await g.askForSha(g.players[0], { reason: '南蛮' }); await g.askForShan(g.players[1], { reason: '万箭' }); await g.askForPeach(g.players[2], g.players[3]);
  const [a, b, c] = [/南蛮/, /万箭/, /濒死/].map((re) => asked(g, re).length);
  t(id, n, play && a === 1 && b === 0 && c === 1, `黑桃视为红桃：出牌武圣=${play} 响应武圣=${a}（应1） 倾国=${b}（应0） 急救=${c}（应1）`);
});
T('A06', '青龙追杀用武圣转化：播报【武圣】', async (id, n) => {
  const g = game([{ ids: [2] }, {}], [[/青龙/, YES], [/\|shan\|/, resp()]]);
  const p = g.players[0]; p.equips.weapon = C('qinglong', 'spade', 5); const s = C('sha', 'spade', 9);
  p.hand = [s, C('tao', 'heart', 3)]; g.players[1].hand = [C('shan', 'diamond', 2)];
  await act(g, 0, { as: 'sha', card: s, skill: null }, [1]);
  t(id, n, g.players[1].hp === 3 && logN(g, /发动【武圣】/) === 1, `hp=${g.players[1].hp}（应3） 武圣播报=${logN(g, /发动【武圣】/)}（应1）`);
});
// ===================== 3 张飞 / 5 赵云 =====================
T('A07', '咆哮：不限次数；普通角色出过一次就没有杀动作', async (id, n) => {
  const r = [];
  for (const ids of [[3], []]) { const g = game([{ ids }, {}]); g.players[0].hand = [C('sha', 'spade', 7), C('sha', 'spade', 8)]; await act(g, 0, { as: 'sha' }, [1]); r.push(await act(g, 0, { as: 'sha' }, [1])); }
  t(id, n, r[0] === true && r[1] === false, `张飞第二张=${r[0]} 白板第二张=${r[1]}`);
});
T('A08', '龙胆：【杀】【火杀】【雷杀】都能当【闪】，【闪】当【杀】可使用可打出', async (id, n) => {
  const got = [];
  for (const nm of ['sha', 'huosha', 'leisha']) {
    const g = game([{}, { ids: [5] }], [[/\|shan\|/, resp('longdan')]]);
    g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C(nm, 'club', 5)];
    await act(g, 0, { as: 'sha' }, [1]); got.push(nm + ':' + g.players[1].hp);
  }
  const g = game([{ ids: [5] }, {}], [[/南蛮/, resp('longdan')]]); g.players[0].hand = [C('shan', 'heart', 2)];
  const u = await act(g, 0, { skill: 'longdan' }, [1]); g.players[0].hand = [C('shan', 'heart', 3)];
  const r = await g.askForSha(g.players[0], { reason: '南蛮' });
  t(id, n, got.every((x) => x.endsWith(':' + G(5).hp)) && u && g.players[1].hp === 3 && !!r, `当闪后hp ${got.join(' ')}（应全为${G(5).hp}） 使用=${u} 打出=${!!r}`);
});
// ===================== 4 诸葛亮 =====================
T('A09', '观星：张数=min(存活,5)，牌堆顶/底顺序正确', async (id, n) => {
  let seen = null;
  const g = game([{ ids: [4] }, {}, {}], [[/观星/, (p, r) => { seen = r.cards.map((c) => c.id); return { top: [r.cards[2]], bottom: [r.cards[0], r.cards[1]] }; }]]);
  const [a, b, c] = top(g, C('tao', 'heart', 1), C('tao', 'heart', 2), C('tao', 'heart', 3));
  await g.phaseStart(g.players[0]);
  t(id, n, seen.join() === [a.id, b.id, c.id].join() && g.deck[g.deck.length - 1].id === c.id && g.deck[0].id === a.id && g.deck[1].id === b.id && !dup(g).length, `看${seen.length}张 顶=${g.deck[g.deck.length - 1].rank} 底=${g.deck[0].rank},${g.deck[1].rank}`);
});
T('A10', '空城：无手牌不能成为杀/决斗/借刀第二目标，有手牌可以', async (id, n) => {
  const g = game([{}, { ids: [4] }, {}]); const p = g.players[0]; p.hand = [C('sha', 'spade', 7), C('juedou', 'spade', 1)];
  const f = () => [g.legalTargetsFor(p, 'sha').includes(1), g.legalTargetsFor(p, 'juedou').includes(1), g.legalSecondTargetsFor(p, 'jiedao', 2).includes(1)].join();
  const e = f(); g.players[1].hand = [C('shan', 'heart', 2)]; const h = f();
  t(id, n, e === 'false,false,false' && h === 'true,true,true', `空手=${e} 有手=${h}`);
});
// ===================== 6 马超 =====================
T('A11', '马术 -1 距离；铁骑红色禁闪、黑色照常、可不发动', async (id, n) => {
  const run = async (suit, yes) => {
    const g = game([{ ids: [6] }, {}, {}, {}, {}], [[/铁骑/, yes ? 'yes' : 'no'], [/\|shan\|/, resp()]]); top(g, C('shan', suit, 3));
    g.players[0].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('shan', 'heart', 2)];
    const ok = await act(g, 0, { as: 'sha' }, [2]); return [ok, g.players[2].hp].join();
  };
  const a = await run('heart', true), b = await run('club', true), c = await run('heart', false);
  t(id, n, a === 'true,3' && b === 'true,4' && c === 'true,4', `距离2可杀且 红=${a} 黑=${b} 不发动=${c}`);
});
T('A12', '流离先于铁骑：转移后对新目标询问铁骑，红色判定则新目标不能闪', async (id, n) => {
  const g = game([{ ids: [6] }, { ids: [13] }, {}], [[/流离|铁骑/, YES], [/流离.*chooseTargets/, [2]], [/\|shan\|/, resp()]]);
  g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C('tao', 'heart', 4)]; g.players[2].hand = [C('shan', 'heart', 2)];
  top(g, C('tao', 'heart', 9)); await act(g, 0, { as: 'sha' }, [1]);
  const order = g.asks.filter((a) => a.type === 'chooseOption').map((a) => (/流离/.test(a.reason) ? '流离' : '铁骑')).join('>');
  t(id, n, order === '流离>铁骑' && g.players[2].hp === 3 && g.players[1].hp === 3, `询问顺序=${order} 新目标hp=${g.players[2].hp}（应3）`);
});
// ===================== 7 黄月英 =====================
T('A13', '集智：普通锦囊/无懈各摸 1；延时锦囊、重铸、装备不摸', async (id, n) => {
  const cnt = (g) => logN(g, /摸了 1 张牌（集智）/);
  const run = async (nm, tg) => { const g = game([{ ids: [7] }, {}]); g.players[1].hand = [C('shan', 'heart', 2)]; g.players[0].hand = [C(nm, 'club', 7)]; await act(g, 0, { as: nm }, tg); return cnt(g); };
  const r = [await run('guohe', [1]), await run('nanman', []), await run('lebu', [1]), await run('tiesuo', []), await run('zhugeliannu', [])];
  const g = game([{}, { ids: [7] }], [[/\|wuxie\|/, resp()]]); g.players[0].hand = [C('wuzhong', 'heart', 7)]; g.players[1].hand = [C('wuxie', 'club', 12)];
  await act(g, 0, { as: 'wuzhong' }, []); r.push(cnt(g));
  t(id, n, r.join() === '1,1,0,0,0,1', `过拆/南蛮/乐/重铸/装备/无懈=${r}（应1,1,0,0,0,1）`);
});
T('A14', '集智 + 连营：最后一张手牌是锦囊时两者都触发', async (id, n) => {
  const g = game([{ ids: [7, 14] }, {}]); g.players[1].hand = [C('shan', 'heart', 2)]; g.players[0].hand = [C('guohe', 'club', 7)];
  await act(g, 0, { as: 'guohe' }, [1]);
  t(id, n, g.players[0].hand.length === 2, `手牌=${g.players[0].hand.length}（应2） 连营=${logN(g, /（连营）/)} 集智=${logN(g, /（集智）/)}`);
});
T('A15', '奇才：顺手 / 兵粮无距离限制', async (id, n) => {
  const f = (ids) => { const g = game([{ ids }, {}, {}, {}, {}, {}]); g.players[3].hand = [C('shan', 'heart', 2)]; return [g.legalTargetsFor(g.players[0], 'shunshou').includes(3), g.legalTargetsFor(g.players[0], 'bingliang').includes(3)].join(); };
  t(id, n, f([7]) === 'true,true' && f([]) === 'false,false', `月英=${f([7])} 白板=${f([])}`);
});
// ===================== 8 孙权 =====================
T('A16', '制衡：手牌+装备混弃摸等量，限一次，下回合重置', async (id, n) => {
  const g = game([{ ids: [8] }, {}]); const p = g.players[0]; const a = C('shan', 'heart', 2); p.hand = [a]; p.equips.armor = C('bagua', 'spade', 2);
  await act(g, 0, { skill: 'zhiheng' }, [], [a, p.equips.armor]); const h = p.hand.length; const again = !!find(g, 0, { skill: 'zhiheng' });
  await g.takeTurn();
  t(id, n, h === 2 && !again && !p.used.zhiheng && !dup(g).length, `摸后=${h} 再次=${again} 重置=${!p.used.zhiheng}`);
});
T('A17', '救援：吴将救濒死主公 +1；非吴、非主公不加', async (id, n) => {
  const run = async (kd, role) => { const g = game([{ ids: [8], role, hp: 0, maxHp: 5 }, { kingdom: kd }], [[/濒死/, (p, r) => (p.seat === 1 ? resp()(p, r) : null)]]); g.players[1].hand = [C('tao', 'heart', 3)]; await g.dying(g.players[0]); return g.players[0].hp; };
  const r = [await run('吴', 'lord'), await run('魏', 'lord'), await run('吴', 'rebel')];
  t(id, n, r.join() === '2,1,1', `吴/魏/非主公=${r}`);
});
// ===================== 9 甘宁 / 10 吕蒙 =====================
T('A18', '奇袭：黑色手牌与装备可当过拆，红色不可；失去装备触发枭姬', async (id, n) => {
  const g = game([{ ids: [9, 25] }, {}]); const p = g.players[0]; g.players[1].hand = [C('shan', 'heart', 2)];
  p.hand = [C('shan', 'heart', 5)]; p.equips.armor = C('bagua', 'spade', 2);
  const red = !!find(g, 0, { skill: 'qixi', card: p.hand[0] });
  const ok = await act(g, 0, { skill: 'qixi', card: p.equips.armor }, [1]);
  t(id, n, !red && ok && g.players[1].hand.length === 0 && p.hand.length === 3 && !dup(g).length, `红=${red} 装备=${ok} 手牌=${p.hand.length}（应3）`);
});
T('A19', '克己：未出杀跳过弃牌；出牌阶段使用/打出过杀则正常弃牌', async (id, n) => {
  const run = async (f) => {
    const g = game([{ ids: [10], hp: 1 }, {}], [[/决斗.*\|sha\|/, resp()]]); const p = g.players[0];
    p.hand = [C('shan', 'heart', 2), C('shan', 'heart', 3), C('shan', 'heart', 4)]; if (f) await f(g, p);
    await g.phaseDiscard(p); return logN(g, /跳过弃牌阶段/) > 0;
  };
  const none = await run();
  const use = await run(async (g, p) => { p.hand.push(C('sha', 'spade', 7)); await act(g, 0, { as: 'sha' }, [1]); });
  const duel = await run(async (g, p) => { p.hand.push(C('sha', 'spade', 7), C('juedou', 'spade', 1)); g.players[1].hand = [C('sha', 'spade', 9)]; await act(g, 0, { as: 'juedou' }, [1]); });
  t(id, n, none && !use && !duel, `未出=${none} 使用=${use} 决斗打出=${duel}`);
});
T('A20', '克己 + 神速：出牌阶段外使用的【杀】不影响克己', async (id, n) => {
  const g = game([{ ids: [10, withSkill('shensu')], hp: 1 }, {}], [[/神速/, (p, r) => (r.type === 'chooseOption' && !g.done ? ((g.done = 1), 'yes') : undefined)]]); const p = g.players[0]; p.hand = [2, 3, 4].map((r) => C('shan', 'heart', r));
  await g.takeTurn();
  t(id, n, g.players[1].hp === 3 && p.hand.length === 3 && logN(g, /发动【克己】/) === 1, `神速命中=${g.players[1].hp === 3} 手牌=${p.hand.length}（应3） 克己=${logN(g, /发动【克己】/)}（应1）`);
});
T('A21', '激将代打视为主公打出过【杀】（刘备+吕蒙）', async (id, n) => {
  const g = game([{ ids: [1, 10], role: 'lord', hp: 1 }, { ids: [2] }, {}], [[/激将/, resp()], [/决斗.*\|sha\|/, resp()]]); const p = g.players[0];
  p.hand = [C('juedou', 'spade', 1), C('shan', 'heart', 2), C('shan', 'heart', 3)]; g.players[1].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('sha', 'spade', 8)];
  await act(g, 0, { as: 'juedou' }, [2]); await g.phaseDiscard(p);
  t(id, n, g.players[2].hp === 3 && p.hand.length === 1, `决斗赢=${g.players[2].hp === 3} 弃牌后手牌=${p.hand.length}（应1）`);
});
// ===================== 11 黄盖 =====================
T('A22', '苦肉：失去体力后摸 2；失去至死不摸；濒死被救后仍摸', async (id, n) => {
  const run = async (hp, save) => { const g = game([{ ids: [11], hp }, {}], save ? [[/濒死/, resp()]] : []); g.players[1].hand = [C('tao', 'heart', 3)]; await act(g, 0, { skill: 'kurou' }); return `${g.players[0].alive}/${g.players[0].hp}/${g.players[0].hand.length}`; };
  const r = [await run(2), await run(1), await run(1, true)];
  t(id, n, r[0] === 'true/1/2' && /^false.*\/0$/.test(r[1]) && r[2] === 'true/1/2', r.join(' '));
});
// ===================== 12 周瑜 =====================
T('A23', '英姿摸 3；跳过摸牌不摸', async (id, n) => {
  const g = game([{ ids: [12] }, {}]); const p = g.players[0]; await g.phaseDraw(p); const a = p.hand.length; p.skip = { draw: true }; await g.phaseDraw(p);
  t(id, n, a === 3 && p.hand.length === 3, `摸=${a} 跳过后=${p.hand.length}`);
});
T('A24', '反间：猜错受伤、猜对不受伤、都获得牌、限一次', async (id, n) => {
  const run = async (s) => { const g = game([{ ids: [12] }, {}], [[/反间.*chooseOption/, s]]); const c = C('shan', 'heart', 2); g.players[0].hand = [c, C('sha', 'club', 3)]; await act(g, 0, { skill: 'fanjian' }, [1], [c]); return [g.players[1].hp, g.players[1].hand.length, !!find(g, 0, { skill: 'fanjian' })].join(); };
  const a = await run('heart'), b = await run('spade');
  t(id, n, a === '4,1,false' && b === '3,1,false', `猜对=${a} 猜错=${b}`);
});
T('A25', '反间 × 红颜：小乔获得黑桃牌后视为红桃', async (id, n) => {
  const xq = withSkill('hongyan');
  const g = game([{ ids: [12] }, { ids: [xq] }], [[/反间/, 'heart']]); const c = C('sha', 'spade', 7); g.players[0].hand = [c];
  await act(g, 0, { skill: 'fanjian' }, [1], [c]);
  t(id, n, g.players[1].hp === G(xq).hp, `小乔选红桃、获得黑桃：hp=${g.players[1].hp}（应${G(xq).hp}）`);
});
// ===================== 13 大乔 =====================
T('A26', '国色：方块装备当乐；判定后实体牌进弃牌堆', async (id, n) => {
  const g = game([{ ids: [13] }, {}]); const e = C('zhuque', 'diamond', 1); g.players[0].equips.weapon = e;
  const ok = await act(g, 0, { skill: 'guose' }, [1]); const inJ = g.players[1].judges.map((c) => c.name).join(); await g.phaseJudge(g.players[1]);
  const back = g.discardPile.find((c) => c.id === e.id);
  t(id, n, ok && inJ === 'lebu' && g.players[1].skip.play === true && back && back.name === 'zhuque' && !dup(g).length, `判定区=${inJ} 跳过=${g.players[1].skip.play} 弃牌堆牌名=${back && back.name}`);
});
T('A27', '流离：取消选目标时不弃牌，【杀】仍以大乔为目标', async (id, n) => {
  const g = game([{}, { ids: [13] }, {}], [[/流离/, YES], [/流离.*chooseTargets/, () => null]]);
  g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C('tao', 'heart', 4)]; await act(g, 0, { as: 'sha' }, [1]);
  t(id, n, g.players[1].hand.length === 1 && g.players[1].hp === 2, `手牌=${g.players[1].hand.length}（应1） hp=${g.players[1].hp}（应2）`);
});
T('A28', '流离：弃武器 / -1 马时按弃置后的攻击范围选目标', async (id, n) => {
  const run = async (slot, card, far) => {
    let cand = null;
    const g = game([{}, { ids: [13] }, {}, {}, {}, {}], [[/流离/, YES], [/流离.*chooseCards/, (p, r) => (r.cards.some((c) => c.id === card.id) ? [card] : undefined)], [/流离.*chooseTargets/, (p, r) => { cand = r.candidates.slice(); return [cand[cand.length - 1]]; }]]);
    g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].equips[slot] = card; if (far) g.players[2].equips.defhorse = C('dilu', 'club', 5);
    await act(g, 0, { as: 'sha' }, [1]); return { cand: (cand || []).join(), keep: !!g.players[1].equips[slot], hp: g.players[1].hp };
  };
  const a = await run('weapon', C('qilin', 'heart', 5)), b = await run('offhorse', C('chitu', 'heart', 5), true);
  t(id, n, a.cand === '2' && b.cand === '' && b.keep && b.hp === 2, `弃麒麟弓后候选=${a.cand}（应2）；弃赤兔后无人在范围内：候选=${b.cand || '无'}（应无） 马还在=${b.keep}`);
});
// ===================== 14 陆逊 =====================
T('A29', '谦逊：不能成为顺手/乐的目标；过拆可以', async (id, n) => {
  const g = game([{}, { ids: [14] }]); g.players[1].hand = [C('shan', 'heart', 2)];
  const r = ['shunshou', 'lebu', 'guohe'].map((x) => g.legalTargetsFor(g.players[0], x).includes(1)).join();
  t(id, n, r === 'false,false,true', r);
});
T('A30', '连营：使用/响应/被拆/装备 各路径失去最后手牌各摸 1', async (id, n) => {
  const r = [];
  let g = game([{ ids: [14] }, {}]); g.players[0].hand = [C('sha', 'spade', 7)]; await act(g, 0, { as: 'sha' }, [1]); r.push(g.players[0].hand.length);
  g = game([{}, { ids: [14] }], [[/\|shan\|/, resp()]]); g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C('shan', 'heart', 2)]; await act(g, 0, { as: 'sha' }, [1]); r.push(g.players[1].hand.length);
  g = game([{}, { ids: [14] }]); g.players[0].hand = [C('guohe', 'spade', 3)]; g.players[1].hand = [C('shan', 'heart', 2)]; await act(g, 0, { as: 'guohe' }, [1]); r.push(g.players[1].hand.length);
  g = game([{ ids: [14] }, {}]); g.players[0].hand = [C('qilin', 'heart', 5)]; await act(g, 0, { as: 'qilin' }); r.push(g.players[0].hand.length);
  t(id, n, r.join() === '1,1,1,1', `使用/响应/被拆/装备=${r}`);
});
// ===================== 15 曹操 =====================
T('A31', '奸雄：杀/南蛮/决斗/丈八两张都获得；致死与离间不询问', async (id, n) => {
  const r = [];
  for (const nm of ['sha', 'nanman', 'juedou']) { const g = game([{}, { ids: [15] }], [[/奸雄/, 'yes']]); g.players[0].hand = [C(nm, 'spade', 7)]; await act(g, 0, { as: nm }, nm === 'nanman' ? [] : [1]); r.push(g.players[1].hand.length + (dup(g).length ? '重复' : '')); }
  let g = game([{}, { ids: [15] }], [[/奸雄/, 'yes']]); const cs = [C('tao', 'heart', 3), C('shan', 'heart', 4)]; g.players[0].hand = cs.slice(); g.players[0].equips.weapon = C('zhangba', 'spade', 12);
  await act(g, 0, { skill: 'zhangba' }, [1], cs); r.push(g.players[1].hand.length + (dup(g).length ? '重复' : ''));
  g = game([{}, { ids: [15], hp: 1 }], [[/奸雄/, 'yes']]); g.players[0].hand = [C('sha', 'spade', 7)]; await act(g, 0, { as: 'sha' }, [1]); r.push(asked(g, /奸雄/).length);
  g = game([{ ids: [24] }, { ids: [15] }, {}], [[/奸雄/, 'yes']]); g.players[0].hand = [C('sha', 'spade', 7)]; await act(g, 0, { skill: 'lijian' }, [2, 1]); r.push(asked(g, /奸雄/).length + '/' + g.players[1].hp);
  t(id, n, r.join() === `1,1,1,2,0,0/${G(15).hp - 1}`, `${r}`);
});
T('A32', '护驾：魏将代出闪；非主公无效', async (id, n) => {
  const run = async (role) => { const g = game([{}, { ids: [15], role }, { ids: [17] }], [[/需要【闪】/, resp()]]); g.players[0].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('shan', 'heart', 2)]; await act(g, 0, { as: 'sha' }, [1]); return g.players[1].hp + '/' + g.players[2].hand.length; };
  const a = await run('lord'), b = await run('rebel');
  t(id, n, a === '4/0' && b === '3/1', `主公=${a} 非主公=${b}`);
});
// ===================== 16 司马懿 =====================
T('A33', '反馈：2 点伤害只触发一次；来源无牌不询问', async (id, n) => {
  const g = game([{}, { ids: [16] }], [[/是否发动【反馈】/, 'yes']]); g.players[0].hand = [C('shan', 'heart', 2)];
  await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
  const h = game([{}, { ids: [16], maxHp: 5 }], [[/是否发动【反馈】/, 'yes']]); h.players[0].hand = [C('shan', 'heart', 2), C('shan', 'heart', 3)]; await h.damage({ source: h.players[0], target: h.players[1], amount: 2 });
  t(id, n, g.players[1].hand.length === 1 && asked(g, /是否发动【反馈】/).length === 1 && h.players[1].hand.length === 1, `无牌后询问共=${asked(g, /是否发动【反馈】/).length}（应1） 2点伤害获得=${h.players[1].hand.length}（应1）`);
});
T('A34', '改判：从当前回合角色起按座次询问，最后改判者生效', async (id, n) => {
  const g = game([{ ids: [16] }, {}, { ids: [withSkill('guidao')] }], [[/鬼才|鬼道/, resp()]], { cur: 1 }); g.players[0].hand = [C('tao', 'heart', 3)]; g.players[2].hand = [C('sha', 'spade', 9)];
  g.players[1].judges = [delayed('lebu', 'spade', 6)]; await g.phaseJudge(g.players[1]);
  const o = g.asks.filter((a) => /鬼才|鬼道/.test(a.reason)).map((a) => a.seat).join();
  t(id, n, o === '2,0' && !g.players[1].skip.play, `询问座次=${o}（应2,0） 最后改成红桃，跳过出牌=${!!g.players[1].skip.play}（应false）`);
});
T('A35', '司马懿+张角：没有手牌时不弹空的鬼才选项，播报的是鬼道', async (id, n) => {
  const g = game([{ ids: [16, withSkill('guidao')] }, {}], [[/鬼道/, resp()]]); g.players[0].equips.weapon = C('qinggang', 'spade', 6);
  g.players[1].judges = [delayed('lebu', 'spade', 6)]; await g.phaseJudge(g.players[1]);
  const empty = g.asks.filter((a) => a.need === 'guicai' && !a.req.options.length).length;
  t(id, n, empty === 0 && logN(g, /发动【鬼道】/) === 1 && logN(g, /发动【鬼才】/) === 0 && !dup(g).length, `空鬼才询问=${empty}（应0） 鬼道播报=${logN(g, /发动【鬼道】/)} 鬼才播报=${logN(g, /发动【鬼才】/)}（应0）`);
});
// ===================== 17 夏侯惇 =====================
T('A36', '刚烈：红桃无效；非红桃弃两张或受伤；不足两张只能受伤；无来源不触发', async (id, n) => {
  const run = async (suit, hand, opt) => { const g = game([{}, { ids: [17] }], [[/是否发动【刚烈】/, 'yes'], [/【刚烈】：请选择/, (p, r) => (r.options.some((o) => o.id === opt) ? opt : r.options[0].id)]]); top(g, C('shan', suit, 4)); for (let i = 0; i < hand; i++) g.players[0].hand.push(C('shan', 'heart', i + 2)); await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); return g.players[0].hp + '/' + g.players[0].hand.length; };
  const r = [await run('heart', 3, 'discard'), await run('spade', 3, 'discard'), await run('spade', 3, 'damage'), await run('spade', 1, 'discard')];
  const g = game([{}, { ids: [17] }]); await g.damage({ source: null, target: g.players[1], amount: 1 });
  t(id, n, r.join() === '4/3,4/1,3/3,3/1' && asked(g, /刚烈/).length === 0, `${r}（应4/3,4/1,3/3,3/1）`);
});
// ===================== 18 张辽 =====================
T('A37', '突袭：至多两名各一张且不摸牌；不发动正常摸', async (id, n) => {
  const g = game([{ ids: [18] }, {}, {}, {}], [[/是否发动【突袭】/, 'yes'], [/chooseTargets/, [1, 2]]]); for (const i of [1, 2, 3]) g.players[i].hand = [C('shan', 'heart', i + 1), C('shan', 'heart', i + 5)];
  await g.phaseDraw(g.players[0]); const h = game([{ ids: [18] }, {}]); h.players[1].hand = [C('shan', 'heart', 2)]; await h.phaseDraw(h.players[0]);
  const r = g.players.map((p) => p.hand.length).join(), s = h.players.map((p) => p.hand.length).join();
  t(id, n, r === '2,1,1,2' && s === '2,1', `突袭后=${r} 不发动=${s}`);
});
T('A38', '突袭：选目标时取消，改为正常摸牌', async (id, n) => {
  const g = game([{ ids: [18] }, {}], [[/是否发动【突袭】/, 'yes'], [/chooseTargets/, () => null]]); g.players[1].hand = [C('shan', 'heart', 2)]; await g.phaseDraw(g.players[0]);
  t(id, n, g.players[0].hand.length === 2 && g.players[1].hand.length === 1, `取消后手牌=${g.players[0].hand.length}（应2）`);
});
// ===================== 19 许褚 =====================
T('A39', '裸衣：少摸 1，杀/决斗 +1，南蛮不加，回合结束清除', async (id, n) => {
  const g = game([{ ids: [19] }, { maxHp: 9 }], [[/裸衣/, 'yes']]); const p = g.players[0], q = g.players[1]; await g.phaseDraw(p); const d = p.hand.length; const r = [];
  for (const nm of ['sha', 'juedou', 'nanman']) { const b = q.hp; p.hand = [C(nm, 'spade', 7)]; await act(g, 0, { as: nm }, nm === 'nanman' ? [] : [1]); r.push(b - q.hp); }
  await g.takeTurn();
  t(id, n, d === 1 && r.join() === '2,2,1' && !p.damageBonus, `摸=${d} 伤害=${r} 回合后加成=${p.damageBonus}`);
});
// ===================== 20 郭嘉 =====================
T('A40', '天妒：获得改判后的判定牌，不重复进弃牌堆', async (id, n) => {
  const g = game([{ ids: [20] }, { ids: [16] }], [[/天妒/, 'yes'], [/鬼才/, resp()]]); const x = C('tao', 'heart', 3); g.players[1].hand = [x]; g.players[0].judges = [delayed('lebu', 'spade', 6)];
  await g.phaseJudge(g.players[0]);
  t(id, n, g.players[0].hand.length === 1 && g.players[0].hand[0].id === x.id && !dup(g).length, `获得=${g.players[0].hand.map((c) => c.name)} 重复=${dup(g).length}`);
});
T('A41', '遗计：每点伤害一次，可分给他人与自己', async (id, n) => {
  const g = game([{}, { ids: [20] }, {}], [[/是否发动【遗计】/, 'yes'], [/distribute/, (p, r) => [{ cardId: r.cards[0].id, seat: 2 }, { cardId: r.cards[1].id, seat: 1 }]]]);
  await g.damage({ source: g.players[0], target: g.players[1], amount: 2 });
  t(id, n, asked(g, /是否发动【遗计】/).length === 2 && g.players[2].hand.length === 2 && g.players[1].hand.length === 2 && !dup(g).length, `询问=${asked(g, /是否发动【遗计】/).length} 他人=${g.players[2].hand.length} 自己=${g.players[1].hand.length}`);
});
T('A42', '遗计 + 连营/屯田：观看的牌不是手牌，分给别人不算失去手牌', async (id, n) => {
  const mk = async (ids) => { const g = game([{}, { ids, maxHp: 4 }, {}], [[/是否发动【遗计】|屯田/, 'yes'], [/distribute/, (p, r) => r.cards.map((c) => ({ cardId: c.id, seat: 2 }))]]); await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); await g.flushHooks(); return g; };
  const a = await mk([20, 14]), b = await mk([20, withSkill('tuntian')]);
  t(id, n, a.players[1].hand.length === 0 && a.players[2].hand.length === 2 && logN(b, /屯田/) === 0 && !dup(a).length, `连营误摸=${a.players[1].hand.length}（应0） 屯田判定=${logN(b, /屯田/)}（应0）`);
});
T('A43', '遗计：取消分配 / 指向死者时牌归自己，不丢牌', async (id, n) => {
  const r = [];
  for (const ans of ['empty', 'null', 'dead']) { const g = game([{}, { ids: [20] }, {}], [[/是否发动【遗计】/, 'yes'], [/distribute/, (p, q) => (ans === 'dead' ? q.cards.map((c) => ({ cardId: c.id, seat: 2 })) : ans === 'null' ? null : [])]]); g.players[2].alive = false; const b = g.deck.length; await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); r.push(g.players[1].hand.length + '/' + (b - g.deck.length)); }
  t(id, n, r.join() === '2/2,2/2,2/2', `手牌/牌堆减少=${r}`);
});
// ===================== 21 甄姬 =====================
T('A44', '洛神：黑色连续获得、红色停止，次数不设上限', async (id, n) => {
  const g = game([{ ids: [21] }, {}], [[/洛神/, 'yes']]); const cs = []; for (let i = 0; i < 12; i++) cs.push(C('sha', i % 2 ? 'spade' : 'club', i + 1)); top(g, ...cs, C('tao', 'heart', 3));
  await g.phaseStart(g.players[0]);
  t(id, n, g.players[0].hand.length === 12 && !dup(g).length, `连续 12 张黑色：获得=${g.players[0].hand.length}（应12）`);
});
T('A45', '判定时牌堆与弃牌堆都空：不凭空产生牌', async (id, n) => {
  const g = game([{ ids: [21, 20] }, {}], [[/洛神|天妒/, 'yes']]); g.deck = []; g.discardPile = []; await g.phaseStart(g.players[0]);
  t(id, n, g.players[0].hand.length === 0 && g.discardPile.length === 0, `手牌=${g.players[0].hand.map((c) => c.name)} 弃牌堆=${g.discardPile.map((c) => c.name)}（应都空）`);
});
// ===================== 22 华佗 =====================
T('A46', '急救：回合外红色装备当桃；自己回合内不可', async (id, n) => {
  const run = async (cur) => { const g = game([{ hp: 1 }, { ids: [22] }], [[/濒死/, resp('jijiu')]], { cur }); g.players[1].equips.offhorse = C('chitu', 'heart', 5); await g.damage({ source: null, target: g.players[0], amount: 1 }); return g.players[0].alive; };
  const a = await run(0), b = await run(1); t(id, n, a === true && b === false, `回合外=${a} 回合内=${b}`);
});
T('A47', '青囊：弃一手牌回 1，可对自己，限一次', async (id, n) => {
  const g = game([{ ids: [22], hp: 1 }, {}]); const c = C('sha', 'spade', 7); g.players[0].hand = [c, C('sha', 'spade', 8)]; const ok = await act(g, 0, { skill: 'qingnang' }, [0], [c]);
  t(id, n, ok && g.players[0].hp === 2 && !find(g, 0, { skill: 'qingnang' }), `hp=${g.players[0].hp} 再次=${!!find(g, 0, { skill: 'qingnang' })}`);
});
// ===================== 23 吕布 =====================
T('A48', '无双：杀需两闪；决斗无论谁发起，对方每次需两杀', async (id, n) => {
  const g = game([{ ids: [23] }, {}], [[/\|shan\|/, resp()]]); g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C('shan', 'heart', 2)]; await act(g, 0, { as: 'sha' }, [1]); const a = g.players[1].hp;
  const L = G(23).hp;
  const d = async (lb) => { const h = game(lb === 0 ? [{ ids: [23] }, {}] : [{}, { ids: [23] }], [[/决斗.*\|sha\|/, resp()]]); h.players[0].hand = [C('juedou', 'spade', 1)]; const o = h.players[1 - lb]; o.hand.push(C('sha', 'spade', 5), C('sha', 'spade', 6)); if (lb === 1) h.players[1].hand = [C('sha', 'club', 4)]; await act(h, 0, { as: 'juedou' }, [1]); return `${h.players[lb].hp}/${o.hp}:${o.hand.length}`; };
  const x = await d(0), y = await d(1);
  t(id, n, a === 3 && x === `${L - 1}/4:0` && y === `${L - 1}/4:0`, `一闪hp=${a}；吕布发起=${x}；吕布被决斗=${y}（应${L - 1}/4:0）`);
});
// ===================== 24 貂蝉 =====================
T('A49', '离间：后者为决斗目标，不可无懈，限一次', async (id, n) => {
  const g = game([{ ids: [24] }, {}, {}], [[/\|wuxie\|/, resp()]]); g.players[0].hand = [C('shan', 'heart', 5)]; g.players[1].hand = [C('wuxie', 'club', 12)];
  const ok = await act(g, 0, { skill: 'lijian' }, [1, 2]);
  t(id, n, ok && g.players[2].hp === 3 && g.players[1].hand.length === 1 && !find(g, 0, { skill: 'lijian' }), `hp=${g.players.map((p) => p.hp)} 无懈剩=${g.players[1].hand.length}`);
});
T('A50', '离间 × 空城：无手牌的诸葛亮不能当决斗目标，但可以由他发起', async (id, n) => {
  const run = async (tg) => { const g = game([{ ids: [24] }, { ids: [4] }, {}]); g.players[0].hand = [C('shan', 'heart', 5)]; const ok = await act(g, 0, { skill: 'lijian' }, tg); return `${ok}/${G(4).hp - g.players[1].hp}/${4 - g.players[2].hp}`; };
  const g = game([{ ids: [24] }, { ids: [4] }, {}]); const sec = g.legalSecondTargetsFor(g.players[0], 'lijian', 2).includes(1);
  const a = await run([1, 2]), b = await run([2, 1]);
  t(id, n, a === 'true/0/1' && b === 'true/0/1' && !sec, `诸葛亮在前=${a} 诸葛亮在后=${b}（应都由诸葛亮发起 true/0/1） 可选为第二名=${sec}（应false）`);
});
T('A51', '闭月：结束阶段摸 1；翻面跳过的回合不触发', async (id, n) => {
  const g = game([{ ids: [24] }, {}]); await g.phaseEnd(g.players[0]); const a = g.players[0].hand.length; g.players[0].flipped = true; await g.takeTurn();
  t(id, n, a === 1 && g.players[0].hand.length === 1 && !g.players[0].flipped, `${a}/${g.players[0].hand.length}`);
});
// ===================== 25 孙尚香 =====================
T('A52', '结姻：双方各回 1；限一次；目标须是受伤的男性', async (id, n) => {
  const g = game([{ ids: [25], hp: 1 }, { hp: 2 }, { hp: 2, gender: 'female' }, {}]); const cs = [C('sha', 'spade', 7), C('sha', 'spade', 8)]; g.players[0].hand = cs.slice();
  const cand = find(g, 0, { skill: 'jieyin' }).targetCandidates.join(); await act(g, 0, { skill: 'jieyin' }, [1], cs);
  t(id, n, cand === '1' && g.players[0].hp === 2 && g.players[1].hp === 3 && !find(g, 0, { skill: 'jieyin' }), `候选=${cand} hp=${g.players.map((p) => p.hp)}`);
});
T('A53', '枭姬：替换/被拆/被借刀各摸 2 且不重复', async (id, n) => {
  const r = []; let g = game([{ ids: [25] }, {}]); g.players[0].equips.weapon = C('qilin', 'heart', 5); g.players[0].hand = [C('qinggang', 'spade', 6)]; await act(g, 0, { as: 'qinggang' }); r.push(g.players[0].hand.length);
  g = game([{}, { ids: [25] }]); g.players[0].hand = [C('guohe', 'spade', 3)]; g.players[1].equips.armor = C('bagua', 'spade', 2); await act(g, 0, { as: 'guohe' }, [1]); r.push(g.players[1].hand.length);
  g = game([{}, { ids: [25] }, {}]); g.players[0].hand = [C('jiedao', 'club', 12)]; g.players[1].equips.weapon = C('qilin', 'heart', 5); await act(g, 0, { as: 'jiedao' }, [1, 2]); r.push(g.players[1].hand.length);
  t(id, n, r.join() === '2,2,2', `替换/被拆/借刀=${r}`);
});
// ===================== 非锁定技失效（界马超铁骑 / 界关羽义绝）=====================
T('A54', '非锁定技失效时，响应里也不能用龙胆/倾国/武圣/急救', async (id, n) => {
  const g = game([{ ids: [5] }, { ids: [21] }, { ids: [2] }, { ids: [22] }, { hp: 0 }], [], { cur: 4 });
  for (const p of g.players) p.flags.noSkills = true;
  g.players[0].hand = [C('sha', 'spade', 7)]; g.players[1].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('tao', 'heart', 3)]; g.players[3].hand = [C('shan', 'heart', 3)];
  await g.askForShan(g.players[0], { reason: '甲' }); await g.askForShan(g.players[1], { reason: '乙' }); await g.askForSha(g.players[2], { reason: '丙' }); await g.askForPeach(g.players[3], g.players[4]);
  const r = [/甲/, /乙/, /丙/, /濒死/].map((re) => asked(g, re).length).join();
  t(id, n, r === '0,0,0,0', `龙胆/倾国/武圣/急救 询问次数=${r}（应全0）`);
});
T('A56', '非锁定技失效时，当前回合角色的克己/闭月也不发动', async (id, n) => {
  const g = game([{ ids: [10, 24], hp: 1 }, {}]); const p = g.players[0]; p.hand = [2, 3, 4].map((r) => C('shan', 'heart', r)); p.flags.noSkills = true;
  await g.phaseDiscard(p); const a = p.hand.length; await g.phaseEnd(p);
  t(id, n, a === 1 && p.hand.length === 1, `弃牌后=${a}（应1） 结束后=${p.hand.length}（应1）`);
});
T('A55', '存读档：限次标记与回合标记保留', async (id, n) => {
  const g = game([{ ids: [8] }, {}]); g.players[0].used.zhiheng = true; g.players[0].flags.usedSha = true; g.players[0].damageBonus = 1;
  const s = JSON.parse(JSON.stringify(g.snapshot())); const h = game([{}, {}]); h.restore(s); const p = h.players[0];
  t(id, n, p.used.zhiheng === true && p.flags.usedSha === true && p.damageBonus === 1 && p.skills.includes('jiuyuan'), '限次、克己、裸衣标记都在');
});

// ===================== 牌的区域 =====================
const EQ = () => ({ weapon: C('zhuque', 'diamond', 1), armor: C('bagua', 'spade', 2), offhorse: C('chitu', 'heart', 5), defhorse: C('dilu', 'club', 5) });
const zoneOf = (g, seat, c) => { const x = g.lost.filter((s) => s.startsWith(seat + ':') && s.endsWith(':' + c.id)).map((s) => s.split(':')[1]); return x.length === 1 ? x[0] : x.length ? '重复' + x : '无'; };
T('Z01', '转化出牌的素材区域：武圣/奇袭/国色含装备区；龙胆只限手牌', async (id, n) => {
  const row = (ids, sk) => { const g = game([{ ids }, {}]); const p = g.players[0]; p.equips = EQ(); g.players[1].hand = [C('shan', 'heart', 2)]; p.hand = [C('shan', 'heart', 9), C('shan', 'diamond', 9), C('sha', 'spade', 9)]; const cs = new Set(g.buildPlayActions(p).filter((a) => a.skill === sk).flatMap((a) => a.subcards)); return Object.keys(p.equips).filter((k) => cs.has(p.equips[k].id)).join('+') + '|' + p.hand.filter((c) => cs.has(c.id)).length; };
  const r = [row([2], 'wusheng'), row([9], 'qixi'), row([13], 'guose'), row([5], 'longdan')];
  t(id, n, r.join(' ') === 'weapon+offhorse|2 armor+defhorse|1 weapon|1 |2', `武圣/奇袭/国色/龙胆 = ${r.join(' ')}`);
});
T('Z02', '响应素材区域：武圣/急救含装备区；倾国/龙胆/鬼才只限手牌', async (id, n) => {
  const run = async (ids, f) => { const g = game([{ ids }, { hp: 0 }], [], { cur: 1 }); const p = g.players[0]; p.equips = EQ(); p.hand = [C('sha', 'club', 9), C('shan', 'heart', 9)]; await f(g, p); const a = g.asks.find((x) => x.seat === 0); const s = new Set((a ? a.req.options : []).map((o) => o.cardId)); return Object.values(p.equips).filter((c) => s.has(c.id)).length + '/' + p.hand.filter((c) => s.has(c.id)).length; };
  const r = [await run([2], (g, p) => g.askForSha(p, {})), await run([22], (g, p) => g.askForPeach(p, g.players[1])), await run([21], (g, p) => g.askForShan(p, { ignoreArmor: true })), await run([5], (g, p) => g.askForShan(p, { ignoreArmor: true })), await run([16], (g) => g.judge(g.players[1], '测试'))];
  t(id, n, r.join() === '2/2,2/1,0/2,0/2,0/2', `武圣/急救/倾国/龙胆/鬼才 装备/手牌可选数 = ${r}（应2/2,2/1,0/2,0/2,0/2）`);
});
T('Z03', '主动技代价区域：制衡/离间含装备区；仁德/青囊/结姻/反间拒收装备区的牌', async (id, n) => {
  const out = [];
  for (const [ids, sk, tg, k] of [[[1], 'rende', [1], 1], [[22], 'qingnang', [1], 1], [[25], 'jieyin', [1], 2], [[12], 'fanjian', [1], 1]]) {
    const g = game([{ ids, hp: 1 }, { hp: 2 }]); const p = g.players[0]; p.equips = EQ(); p.hand = [C('shan', 'heart', 9), C('shan', 'heart', 8)];
    await act(g, 0, { skill: sk }, tg, Object.values(p.equips).slice(0, k)); out.push(sk + ':' + Object.values(p.equips).filter(Boolean).length);
  }
  const g = game([{ ids: [24] }, {}, {}], [[/离间.*chooseCards/, (p, r) => { g.pool = r.cards.length; return [p.equips.weapon]; }]]); g.players[0].equips = EQ(); g.players[0].hand = [C('shan', 'heart', 9)]; const w = g.players[0].equips.weapon;
  await act(g, 0, { skill: 'lijian' }, [1, 2]); out.push('lijian:' + g.pool + zoneOf(g, 0, w));
  const z = game([{ ids: [8] }, {}]); z.players[0].equips = EQ(); const h = C('shan', 'heart', 9), a = z.players[0].equips.armor; z.players[0].hand = [h]; z.players[0].judges = [delayed('lebu', 'spade', 6)];
  await act(z, 0, { skill: 'zhiheng' }, [], [h, a, z.players[0].judges[0]]); out.push(`zhiheng:${zoneOf(z, 0, h)}+${zoneOf(z, 0, a)}+判定区剩${z.players[0].judges.length}`);
  t(id, n, out.join() === 'rende:4,qingnang:4,jieyin:4,fanjian:4,lijian:5equip,zhiheng:hand+equip+判定区剩1', out.join());
});
T('Z04', '武圣/青龙：素材是正在生效的武器或 -1 马时，按移走后的距离与次数判断', async (id, n) => {
  const tg = (eq, slot, extra) => { const g = game([{ ids: [2] }, {}, {}, {}, {}, {}]); const p = g.players[0]; p.equips[slot] = eq; if (extra) extra(g, p); const a = find(g, 0, { skill: 'wusheng', card: eq }); return a ? a.targetCandidates.join('') : '无'; };
  const r = [tg(C('qilin', 'heart', 5), 'weapon'), tg(C('chitu', 'heart', 5), 'offhorse'), tg(C('zhugeliannu', 'diamond', 1), 'weapon', (g, p) => { p.slashCount = 1; }), tg(C('zhuahuang', 'heart', 13), 'defhorse', (g, p) => { p.equips.weapon = C('hanbing', 'spade', 2); })];
  t(id, n, r.join() === '15,15,无,1245', `麒麟弓/赤兔/已出过杀的连弩/爪黄飞电（装寒冰剑） 可选目标=${r}（应15,15,无,1245）`);
});
T('Z05', '方天画戟：最后一张【手牌】才能多目标，装备区的牌当杀不算', async (id, n) => {
  const g = game([{ ids: [2] }, {}, {}]); const p = g.players[0]; const h = C('shan', 'heart', 3); p.hand = [h]; p.equips.weapon = C('fangtian', 'diamond', 12); p.equips.offhorse = C('chitu', 'heart', 5);
  const m = [h, p.equips.weapon, p.equips.offhorse].map((c) => find(g, 0, { skill: 'wusheng', card: c }).maxTargets).join();
  t(id, n, m === '2,1,1', `手牌/方天自身/赤兔 最多目标数=${m}（应2,1,1）`);
});
T('Z06', '过河拆桥/顺手牵羊：目标只有判定牌时可用，牌还原为实体牌，不触发连营/枭姬/屯田', async (id, n) => {
  const out = [];
  for (const nm of ['guohe', 'shunshou']) {
    // 孙尚香 + 邓艾：判定区的牌不是「你的牌」，被拿走不触发任何失去牌的技能
    const g = game([{ ids: [13] }, { ids: [25, withSkill('tuntian')] }, {}], [[/屯田/, 'yes']]); const e = C('zhuque', 'diamond', 1); g.players[0].hand = [e]; await act(g, 0, { skill: 'guose' }, [1]);
    const c = C(nm, 'spade', 3); g.players[0].hand = [c]; const ok = await act(g, 0, { as: nm }, [1]);
    const q = g.asks.find((a) => a.type === 'chooseCardFrom'); const where = (nm === 'guohe' ? g.discardPile : g.players[0].hand).find((x) => x.id === e.id);
    out.push([ok, q && q.req.choices.map((x) => x.zone).join('+'), where && where.name, g.players[1].judges.length, g.players[1].hand.length, logN(g, /屯田|枭姬/), dup(g).length].join('/'));
  }
  t(id, n, out.every((x) => x === 'true/judge/zhuque/0/0/0/0'), out.join(' '));
});
T('Z07', '过河拆桥/顺手牵羊：手牌、装备、判定三区都列出，失去区域正确', async (id, n) => {
  const out = [];
  for (const nm of ['guohe', 'shunshou']) for (const zone of ['hand', 'equip', 'judge']) {
    const g = game([{}, {}], [[/chooseCardFrom/, (p, r) => { const c = r.choices.find((x) => x.zone === zone); g.zs = r.choices.map((x) => x.zone).join('+'); return { zone, index: 0, slot: c.slot, cardId: c.card && c.card.id }; }]]); const q = g.players[1];
    const cs = { hand: C('shan', 'heart', 2), equip: C('bagua', 'spade', 2), judge: delayed('bingliang', 'club', 4) }; q.hand = [cs.hand]; q.equips.armor = cs.equip; q.judges = [cs.judge]; g.players[0].hand = [C(nm, 'spade', 3)];
    await act(g, 0, { as: nm }, [1]); out.push(`${g.zs}>${zoneOf(g, 1, cs[zone])}${g.gained.includes('0:' + cs[zone].id) ? '得' : ''}${dup(g).length ? '重复' : ''}`);
  }
  t(id, n, out.join() === ['hand', 'equip', '无'].map((z) => `hand+equip+judge>${z}`).concat(['hand', 'equip', '无'].map((z) => `hand+equip+judge>${z}得`)).join(), out.join());
});
T('Z08', '无牌可取时不能指定：过拆/顺手（三区皆空）、突袭（无手牌）、反馈（只剩判定牌）', async (id, n) => {
  const g = game([{}, {}]); const a = ['guohe', 'shunshou'].map((x) => g.legalTargetsFor(g.players[0], x).length).join();
  const h = game([{ ids: [18] }, {}]); h.players[1].equips = EQ(); h.players[1].judges = [delayed('lebu', 'spade', 6)]; await h.phaseDraw(h.players[0]);
  const f = game([{}, { ids: [16] }]); f.players[0].judges = [delayed('lebu', 'spade', 6)]; await f.damage({ source: f.players[0], target: f.players[1], amount: 1 });
  t(id, n, a === '0,0' && asked(h, /突袭/).length === 0 && asked(f, /反馈/).length === 0, `过拆/顺手目标数=${a} 突袭询问=${asked(h, /突袭/).length} 反馈询问=${asked(f, /反馈/).length}`);
});
T('Z09', '反馈：可选手牌+装备区，不含判定区；失去区域正确', async (id, n) => {
  const out = [];
  for (const zone of ['hand', 'equip']) { const g = game([{ ids: [25, 14] }, { ids: [16] }], [[/是否发动【反馈】/, 'yes'], [/chooseCardFrom/, (p, r) => { g.zs = r.choices.map((x) => x.zone).join('+'); return { zone, index: 0, slot: 'armor' }; }]]); const p = g.players[0]; const cs = { hand: C('shan', 'heart', 2), equip: C('bagua', 'spade', 2) }; p.hand = [cs.hand]; p.equips.armor = cs.equip; p.judges = [delayed('lebu', 'spade', 6)]; await g.damage({ source: p, target: g.players[1], amount: 1 }); await g.flushHooks(); out.push(`${g.zs}>${zoneOf(g, 0, cs[zone])}:${p.hand.length}`); }
  t(id, n, out.join() === 'hand+equip>hand:1,hand+equip>equip:3', `${out}（取手牌→连营摸1；取装备→枭姬摸2）`);
});
T('Z10', '给出/弃置最后手牌都走失去手牌：仁德/反间/青囊/结姻/突袭/刚烈/鬼才 + 连营', async (id, n) => {
  const out = []; const c1 = () => C('shan', 'heart', 9);
  for (const [ids, sk, k] of [[[1, 14], 'rende', 1], [[12, 14], 'fanjian', 1], [[22, 14], 'qingnang', 1], [[25, 14], 'jieyin', 2]]) { const g = game([{ ids, hp: 1 }, { hp: 2 }]); const cs = k === 2 ? [c1(), c1()] : [c1()]; g.players[0].hand = cs.slice(); await act(g, 0, { skill: sk }, [1], cs); out.push(sk + g.players[0].hand.length + zoneOf(g, 0, cs[0])); }
  let g = game([{ ids: [18] }, { ids: [14] }], [[/突袭/, YES]]); let c = c1(); g.players[1].hand = [c]; await g.phaseDraw(g.players[0]); await g.flushHooks(); out.push('tuxi' + g.players[1].hand.length + zoneOf(g, 1, c));
  g = game([{ ids: [14] }, { ids: [17] }], [[/是否发动【刚烈】/, 'yes']]); c = c1(); g.players[0].hand = [c, c1()]; await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); await g.flushHooks(); out.push('ganglie' + g.players[0].hand.length + zoneOf(g, 0, c));
  g = game([{ ids: [16, 14] }, {}], [[/鬼才/, resp()]]); c = c1(); g.players[0].hand = [c]; await g.judge(g.players[1], '测试'); await g.flushHooks(); out.push('guicai' + g.players[0].hand.length + zoneOf(g, 0, c));
  t(id, n, out.every((x) => /1hand$/.test(x)), out.join());
});
T('Z11', '流离弃牌区域：手牌+装备区，失去区域正确', async (id, n) => {
  const g = game([{}, { ids: [13, 25] }, {}], [[/流离/, YES], [/流离.*chooseCards/, (p, r) => { g.pool = r.cards.length; return [p.equips.armor]; }], [/流离.*chooseTargets/, [2]]]); const p = g.players[1]; const a = C('bagua', 'spade', 2);
  g.players[0].hand = [C('sha', 'spade', 7)]; p.hand = [C('shan', 'heart', 2)]; p.equips.armor = a; p.judges = [delayed('lebu', 'spade', 6)]; await act(g, 0, { as: 'sha' }, [1]);
  t(id, n, g.pool === 2 && zoneOf(g, 1, a) === 'equip' && p.hand.length === 3 && g.players[2].hp === 3, `可选=${g.pool}（应2，不含判定牌） 失去区域=${zoneOf(g, 1, a)} 枭姬后手牌=${p.hand.length}（应3） 新目标hp=${g.players[2].hp}`);
});
T('Z12', '奸雄/天妒/洛神/遗计/制衡获得的牌都走获得牌入口', async (id, n) => {
  const out = [];
  let g = game([{}, { ids: [15] }], [[/奸雄/, 'yes']]); let c = C('sha', 'spade', 7); g.players[0].hand = [c]; await act(g, 0, { as: 'sha' }, [1]); out.push(g.gained.filter((x) => x === '1:' + c.id).length);
  g = game([{ ids: [20] }, {}], [[/天妒/, 'yes']]); [c] = top(g, C('tao', 'heart', 3)); g.players[0].judges = [delayed('lebu', 'spade', 6)]; await g.phaseJudge(g.players[0]); out.push(g.gained.filter((x) => x === '0:' + c.id).length);
  g = game([{ ids: [21] }, {}], [[/洛神/, 'yes']]); [c] = top(g, C('sha', 'spade', 3), C('tao', 'heart', 3)); await g.phaseStart(g.players[0]); out.push(g.gained.filter((x) => x === '0:' + c.id).length);
  g = game([{}, { ids: [20] }], [[/是否发动【遗计】/, 'yes']]); [c] = top(g, C('tao', 'heart', 3)); await g.damage({ source: null, target: g.players[1], amount: 1 }); out.push(g.gained.filter((x) => x === '1:' + c.id).length);
  t(id, n, out.join() === '1,1,1,1', `奸雄/天妒/洛神/遗计 获得次数=${out}（应各1）`);
});
T('Z14', '贯石斧：可弃手牌+装备区（含自身），两区各走各的失去', async (id, n) => {
  const g = game([{ ids: [14, 25] }, {}], [[/贯石斧/, YES], [/贯石斧.*chooseCards/, (p, r) => { g.pool = r.cards.length; return [p.equips.weapon, p.hand[0]]; }], [/\|shan\|/, resp()]]); const p = g.players[0]; const w = C('guanshi', 'diamond', 5), h = C('tao', 'heart', 3), s = C('sha', 'spade', 7);
  p.equips.weapon = w; p.hand = [s, h]; p.judges = [delayed('lebu', 'spade', 6)]; g.players[1].hand = [C('shan', 'heart', 2)]; await act(g, 0, { as: 'sha', card: s }, [1]);
  t(id, n, g.pool === 2 && zoneOf(g, 0, w) === 'equip' && zoneOf(g, 0, h) === 'hand' && p.hand.length === 3 && g.players[1].hp === 3 && !dup(g).length, `可选=${g.pool}（应2） 自身=${zoneOf(g, 0, w)} 手牌=${zoneOf(g, 0, h)} 连营1+枭姬2=${p.hand.length} 目标hp=${g.players[1].hp}`);
});
T('Z13', '借刀杀人：用装备区的武器当【杀】时，移走后目标仍须在攻击范围内', async (id, n) => {
  const run = async (seat) => { const g = game([{}, { ids: [2] }, {}, {}, {}, {}], [[/借刀/, resp('wusheng')]]); const w = C('qilin', 'heart', 5); g.players[0].hand = [C('jiedao', 'club', 12)]; g.players[1].equips.weapon = w; await act(g, 0, { as: 'jiedao' }, [1, seat]); return `${g.players[seat].hp}/${g.players[0].hand.some((c) => c.id === w.id)}`; };
  const near = await run(2), far = await run(4);
  t(id, n, near === '3/false' && far === '4/true', `距离1=${near}（应3/false） 距离3=${far}（应4/true，武器交出）`);
});

// ===================== 随机对局探针 =====================
// 全场只用这 25 名武将，因此没有「武将牌上的牌」，每个回合结束时可以严格核对牌守恒。
// ===================== R：2026-12-28 用户同意的规则口径（官方规则集 3.0） =====================
T('R01', '神速②：摸牌之后、出牌阶段之前发动；摸牌阶段被跳过时仍可发动', async (id, n) => {
  const run = async (skip) => {
    let at = null;
    const g = game([{ ids: [28] }, {}], [[/神速②.*是否/, (p) => { at = p.hand.length; return 'yes'; }], [/discardEquip/, resp()]]);
    const p = g.players[0]; p.hand = [C('bagua', 'spade', 2)]; if (skip) p.skip.draw = true;
    await g.runPhases(p); return { at, hp: g.players[1].hp, play: p.skip.play, plays: g.asks.filter((a) => a.type === 'play').length };
  };
  const a = await run(false), b = await run(true);
  t(id, n, a.at === 3 && a.hp === 3 && a.play && a.plays === 0 && b.at === 1 && b.hp === 3, `询问时手牌=${a.at}/${b.at}（应3/1） 目标hp=${a.hp}/${b.hp}（应3/3） 出牌请求=${a.plays}（应0）`);
});
T('R02', '不屈：扣几点翻几张；回复 1 点移去一张；重复点数每张要一个【桃】', async (id, n) => {
  const g = game([{ ids: [31], hp: 1 }, {}]); const [p, q] = g.players;
  top(g, C('sha', 'spade', 5), C('sha', 'heart', 3));
  await g.damage({ source: q, target: p, amount: 2 }); const a = p.marks.buqu.length, ah = p.hp, live = p.alive;
  await g.recover(p, 1, p); const b = p.marks.buqu.length, bh = p.hp;
  await g.recover(p, 1, p); const c = p.marks.buqu.length, ch = p.hp;
  const g2 = game([{ ids: [31], hp: 1 }, {}], [[/tao/, (x, r) => (x.seat === 0 ? resp()(x, r) : null)]]); const [p2, q2] = g2.players;
  p2.hand = [C('tao', 'heart', 9), C('tao', 'heart', 10)]; top(g2, C('sha', 'spade', 5), C('sha', 'heart', 5), C('sha', 'heart', 6));
  await g2.damage({ source: q2, target: p2, amount: 3 }); // 5、5、6：一张重复，用一个【桃】即脱险
  t(id, n, live && a === 2 && ah === -1 && b === 1 && bh === 0 && c === 0 && ch === 1 && p2.alive && p2.hand.length === 1 && p2.hp === -1 && p2.marks.buqu.length === 2 && !dup(g).length,
    `翻=${a}（应2） 回1=${b}/${bh}（应1/0） 回2=${c}/${ch}（应0/1） 重复：存活=${p2.alive} 剩桃=${p2.hand.length}（应1） hp=${p2.hp} 创=${p2.marks.buqu.length}`);
});
T('R03', '不屈：因断肠失去技能时移去「不屈」牌并进入濒死', async (id, n) => {
  const g = game([{ ids: [31], hp: 0 }, { ids: [57], hp: 1 }]); const [p, c] = g.players; p.marks.buqu = [C('sha', 'spade', 5)];
  await g.damage({ source: p, target: c, amount: 1 });
  t(id, n, !c.alive && !p.alive && !(p.marks.buqu || []).length, `周泰存活=${p.alive}（应false）`);
});
T('R04', '蛊惑：能当【无懈可击】使用；满体力不能声明【桃】，出牌阶段不能声明【闪】【无懈可击】', async (id, n) => {
  const g = game([{ ids: [33] }, {}, {}], [[/是否使用【无懈可击】/, (p, r) => (p.seat === 0 ? resp('guhuo')(p, r) : null)]]);
  g.players[0].isHuman = true; g.players[0].hand = [C('sha', 'club', 8)]; g.players[1].hand = [C('juedou', 'spade', 1)];
  g.currentSeat = 1; await act(g, 1, { as: 'juedou' }, [2]);
  const nul = g.players[2].hp === 4 && !g.players[0].hand.length && !dup(g).length;
  let ids = null;
  const g2 = game([{ ids: [33] }, {}], [[/声明一张牌/, (p, r) => { ids = r.options.map((o) => o.id); return 'wuzhong'; }]]); g2.players[0].hand = [C('sha', 'club', 8)];
  await act(g2, 0, { skill: 'guhuo' }, [], [g2.players[0].hand[0]]); const full = ids;
  g2.players[0].hp = 1; g2.players[0].hand = [C('sha', 'club', 9)]; await act(g2, 0, { skill: 'guhuo' }, [], [g2.players[0].hand[0]]);
  t(id, n, nul && !['tao', 'shan', 'wuxie', 'huogong', 'jiedao', 'zhadan'].some((x) => full.includes(x)) && ids.includes('tao'), `无懈生效=${nul} 满血可声明=${full}`);
});
T('R05', '蛊惑当【无懈可击】被质疑为假：不抵消，质疑者摸一张', async (id, n) => {
  const g = game([{ ids: [33] }, {}, {}], [[/是否使用【无懈可击】/, (p, r) => (p.seat === 0 ? resp('guhuo')(p, r) : null)], [/是否质疑/, (p) => (p.seat === 2 ? 'yes' : 'no')]]);
  g.players[0].isHuman = true; g.players[0].hand = [C('sha', 'club', 8)]; g.players[1].hand = [C('juedou', 'spade', 1)];
  g.currentSeat = 1; await act(g, 1, { as: 'juedou' }, [2]);
  t(id, n, g.players[2].hp === 3 && g.players[2].hand.length === 1 && !g.players[0].hand.length, `目标hp=${g.players[2].hp}（应3） 摸牌=${g.players[2].hand.length}（应1）`);
});
T('R06', '火攻：最后一张手牌是【火攻】时不能选自己', async (id, n) => {
  const g = game([{}, {}]); const p = g.players[0]; g.players[1].hand = [C('sha', 'club', 2)];
  const h = C('huogong', 'heart', 2); p.hand = [h]; const a = find(g, 0, { as: 'huogong' }).targetCandidates.slice();
  p.hand = [h, C('sha', 'club', 3)]; const b = find(g, 0, { as: 'huogong' }).targetCandidates.slice();
  t(id, n, a.join() === '1' && b.join() === '0,1', `只剩火攻=${a}（应1） 还有别的牌=${b}（应0,1）`);
});
T('R07', '巧变：不能顶替装备；黑色延时锦囊不能移给贾诩，【乐】不能移给标准陆逊', async (id, n) => {
  const jx = withSkill('weimu'), lx = withSkill('qianxun');
  const g = game([{ ids: [50] }, {}, {}, { ids: [jx] }, { ids: [lx] }], [[/选择要移动其场上牌/, [1]]]); const pl = g.players;
  pl[1].equips.weapon = C('qinggang', 'spade', 6); pl[2].equips.weapon = C('qilin', 'heart', 5); pl[1].judges = [delayed('bingliang', 'spade', 10), delayed('lebu', 'heart', 6)];
  let dest = null, pick = null; g.agents[0].decide = ((old) => async (r) => { if (/移动到的角色/.test(r.reason)) { dest = r.candidates.slice(); return [g.to]; } if (r.type === 'chooseCardFrom') { pick = r.choices.map((c) => c.card.name); return null; } return old(r); })(g.agents[0].decide);
  const seen = {}; for (const to of [2, 3, 4]) { g.to = to; pick = null; await g.qiaobianMove(pl[0]); seen[to] = (pick || []).join(); }
  t(id, n, seen[2] === 'bingliang,lebu' && seen[3] === 'qinggang,lebu' && seen[4] === 'qinggang,bingliang' && pl[2].equips.weapon.name === 'qilin', `到已有武器者=${seen[2]} 到贾诩=${seen[3]} 到陆逊=${seen[4]} 候选=${dest}`);
});
T('R08', '巧变：一回合内不同阶段可各发动一次', async (id, n) => {
  const g = game([{ ids: [50] }, {}], [[/巧变】：是否弃置/, 'yes']]); const p = g.players[0]; p.hand = [2, 3, 4, 5, 6].map((r) => C('sha', 'club', r));
  await g.runPhases(p);
  t(id, n, p.skip.judge && p.skip.draw && p.skip.play && p.skip.discard && p.hand.length === 1, `跳过=${JSON.stringify(p.skip)} 手牌=${p.hand.length}（应1）`);
});
T('R09', '界结姻：只能置入对方的空装备栏', async (id, n) => {
  let opts = null; const g = game([{ ids: [443], hp: 2 }, {}], [[/弃置一张手牌，或将/, 'equip'], [/要置入其装备区/, (p, r) => { opts = r.options.map((o) => o.id); return opts[0]; }]]); const [p, q] = g.players;
  p.equips.weapon = C('qinggang', 'spade', 6); p.equips.armor = C('bagua', 'club', 2); p.hand = [C('sha', 'club', 3)]; q.equips.weapon = C('qilin', 'heart', 5);
  await act(g, 0, { skill: 'j_jieyin' }, [1]);
  t(id, n, opts && opts.join() === 'armor' && q.equips.weapon.name === 'qilin' && q.equips.armor, `可置入=${opts}（应armor）`);
});
T('R10', '青龙偃月刀：由玩家选择追加哪张【杀】', async (id, n) => {
  const g = game([{}, {}], [[/是否发动【青龙/, 'yes'], [/青龙偃月刀：选择/, (p, r) => [r.cards.find((c) => c.name === 'huosha')]], [/shan/, (p, r) => (g.once ? null : ((g.once = 1), resp()(p, r)))]]); const [p, q] = g.players;
  p.isHuman = true; const s1 = C('sha', 'club', 3), s2 = C('sha', 'club', 4), h = C('huosha', 'heart', 4); p.hand = [s1, s2, h]; p.equips.weapon = C('qinglong', 'spade', 5); q.hand = [C('shan', 'diamond', 2)];
  await act(g, 0, { as: 'sha', card: s1 }, [1]);
  t(id, n, q.hp === 3 && p.hand.length === 1 && p.hand[0].id === s2.id, `剩余手牌=${p.hand.map((c) => c.name)}（应sha）`);
});
T('R11', '业炎：可以选自己', async (id, n) => {
  const g = game([{ ids: [203] }, {}], [[/【业炎】：为/, '1']]); const a = find(g, 0, { skill: 'shen_yeyan' });
  await act(g, 0, { skill: 'shen_yeyan' }, [0, 1]);
  t(id, n, a.targetCandidates.includes(0) && g.players[0].hp === 3 && g.players[1].hp === 3, `候选=${a.targetCandidates} hp=${g.players.map((p) => p.hp)}（应3,3）`);
});
T('R12', '攻心：观看全部手牌，只有红桃可选；没有红桃时人类玩家也能看到；可以不展示', async (id, n) => {
  const run = async (sk, ids, hand) => { const g = game([{ ids }, {}], [[/攻心：/, []]]); const [p, q] = g.players; p.isHuman = true; if (!p.skills.includes(sk)) p.skills.push(sk); q.hand = hand; await act(g, 0, { skill: sk }, [1]); const a = g.asks.find((x) => /攻心：/.test(x.reason)); return a && { v: (a.req.view || []).length, c: a.req.cards.length, min: a.req.min, left: q.hand.length }; };
  const mk = (h) => [C('sha', 'club', 3), C('shan', h, 2)]; const o = [];
  for (const [sk, ids] of [['shen_gongxin', [202]], ['gongxin', []]]) { o.push(await run(sk, ids, mk('heart')), await run(sk, ids, mk('diamond'))); }
  t(id, n, o.every((x, i) => x && x.v === 2 && x.min === 0 && x.left === 2 && x.c === (i % 2 ? 0 : 1)), JSON.stringify(o));
});
T('R13', '化身 / 新生：不会抽到场上已有的武将', async (id, n) => {
  let bad = 0; const keep = [56, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 25; i++) {
    const g = game([{ ids: [56] }, { ids: [1, 5] }, { ids: [2, 6] }, { ids: [3, 7] }, { ids: [4] }], [[/新生/, 'yes']]); g.seed = i; const p = g.players[0];
    g.availableGenerals = () => D.GENERALS.filter((x) => keep.includes(x.id) || x.id >= 8 && x.id <= 12);
    for (let k = 0; k < i; k++) g.rand(7);
    g.initHuashen(p); await g.skillTrigger('afterDamage', p, { source: g.players[1], amount: 3 });
    bad += p.marks.huashen.options.filter((o) => keep.includes(o.general.id)).length;
  }
  t(id, n, bad === 0, `抽到场上武将 ${bad} 次（应0）`);
});
T('R14', '离间 / 势斩的「视为使用」【决斗】：触发标准集智、无谋，不触发界集智', async (id, n) => {
  const run = async (src, ids) => { const g = game([{ ids: [src] }, { ids, gender: 'male' }, {}]); const q = g.players[1]; q.marks.baonu = 2; const c = C('sha', 'club', 3); g.players[0].hand = src === 24 ? [c] : []; await act(g, 0, { skill: src === 24 ? 'lijian' : 'shizhan' }, src === 24 ? [1, 2] : [1], src === 24 ? [c] : []); return { draw: g.gained.filter((x) => x.startsWith('1:')).length, wm: logN(g, /无谋/) }; };
  const a = await run(24, [7]), b = await run(446, [7]), c = await run(24, [206]), d = await run(24, [441]);
  t(id, n, a.draw === 1 && b.draw === 1 && c.wm > 0 && d.draw === 0, `离间集智=${a.draw} 势斩集智=${b.draw}（应1/1） 无谋战报=${c.wm} 界集智=${d.draw}（应0）`);
});
T('R15', '界集智：使用延时锦囊也摸牌；标准集智不摸', async (id, n) => {
  const run = async (gid) => { const g = game([{ ids: [gid] }, {}]); const l = C('lebu', 'heart', 6); g.players[0].hand = [l]; await act(g, 0, { as: 'lebu' }, [1]); return g.players[0].hand.length; };
  const a = await run(441), b = await run(7); t(id, n, a === 1 && b === 0, `界=${a}（应1） 标准=${b}（应0）`);
});
T('R16', '反间：目标先选花色，再从周瑜手牌中暗抽一张', async (id, n) => {
  const g = game([{ ids: [12] }, {}], [[/选择一种花色/, 'spade'], [/反间.*chooseCardFrom/, { zone: 'hand', index: 1 }]]); const [p, q] = g.players;
  const c1 = C('sha', 'spade', 3), c2 = C('shan', 'heart', 2); p.hand = [c1, c2]; const a = find(g, 0, { skill: 'fanjian' });
  await act(g, 0, { skill: 'fanjian' }, [1]);
  const who = g.asks.filter((x) => /反间/.test(x.reason)).map((x) => x.seat + ':' + x.type).join();
  t(id, n, a && !a.needsCards && who === '1:chooseOption,1:chooseCardFrom' && q.hand.some((c) => c.id === c2.id) && p.hand[0].id === c1.id && q.hp === 3 && !dup(g).length, `询问=${who} 目标hp=${q.hp}（应3）`);
});
T('R17', '骁果：可以弃手牌里的装备；没有装备只能受伤', async (id, n) => {
  const run = async (hand) => { let o = null; const g = game([{}, {}], [[/【袭爵】/, 'yes'], [/骁果：请选择/, (p, r) => { o = r.options.map((x) => x.id); return o[0]; }]]); const [p, q] = g.players; q.skills.push('j_xijue'); q.marks.jue = 2; q.hand = [C('sha', 'club', 3)]; p.hand = hand; await g.phaseEnd(p); return { o, hp: p.hp, hand: p.hand.length, got: q.hand.length }; };
  const a = await run([C('bagua', 'club', 2)]), b = await run([C('sha', 'club', 2)]);
  t(id, n, a.o && a.o.includes('equip') && a.hand === 0 && a.hp === 4 && a.got === 1 && b.o.join() === 'damage' && b.hp === 3, JSON.stringify({ a, b }));
});
T('R18', '缔盟：手牌数相等也能发动，弃 0 张；两人都没有手牌时不能', async (id, n) => {
  const g = game([{ ids: [49] }, {}, {}]); const [p, a, b] = g.players; const none = !find(g, 0, { skill: 'dimeng' });
  const x = C('sha', 'club', 2), y = C('tao', 'heart', 3); a.hand = [x]; b.hand = [y];
  const ok = await act(g, 0, { skill: 'dimeng' }, [1, 2]);
  t(id, n, none && ok && a.hand[0].id === y.id && b.hand[0].id === x.id && !p.hand.length && !asked(g, /缔盟/).length, `无牌时无入口=${none} 交换=${a.hand[0].name}/${b.hand[0].name}`);
});

async function probe(per) {
  require(path.join(base, 'ai.js'));
  const std = []; for (let i = 1; i <= 25; i++) std.push(i);
  const bad = {}, used = {}; let games = 0, turns = 0, resumed = 0, unfinished = 0;
  const note = (k, d) => { (bad[k] = bad[k] || []).push(d); };
  for (const main of std) for (let k = 0; k < per; k++) {
    const seed = main * 1000 + k, dual = k % 2 === 1, mode = ['5p', '8p', '1v1', '2v2'][k % 4 === 3 ? 3 : k % 4];
    const tag = `${G(main).name} seed=${seed} ${mode}${dual ? ' 双将' : ''}`;
    let rs = seed; const rnd = () => { rs = (rs * 1103515245 + 12345) % 2147483648; return rs / 2147483648; };
    let total = 0, snap = null, act = null;
    const wire = (g) => {
      g.pause = async () => {};
      g.agents = g.players.map((_, i) => {
        const ai = new SGS.AI(g, i, { speed: 0 });
        // 一成询问模拟玩家点「取消」：界面对选牌 / 选目标 / 响应都可能交回空答案
        return { decide: async (req) => { if (rnd() < 0.1 && ['chooseTargets', 'response', 'distribute'].includes(req.type)) return req.type === 'distribute' ? [] : null; return ai.decide(req); } };
      });
      const tt = g.takeTurn.bind(g), ann = g.announceSkill.bind(g);
      g.announceSkill = (p, sk, ...r) => { const nm = (D.SKILLS[sk] && D.SKILLS[sk].name) || sk; used[nm] = (used[nm] || 0) + 1; return ann(p, sk, ...r); };
      g.takeTurn = async () => {
        await tt(); turns++;
        if (g.turnCount > 400) { unfinished++; g.over = true; }
        const d = dup(g); if (d.length) { note('重复牌', `${tag} T${g.turnCount} ${d[0]}`); g.over = true; }
        const n = g.deck.length + g.discardPile.length + g.players.reduce((x, p) => x + p.hand.length + p.judges.length + Object.values(p.equips).filter(Boolean).length, 0);
        if (n !== total) { note('牌数变化', `${tag} T${g.turnCount} ${total}→${n}`); total = n; }
        if (g.players.some((p) => p.alive && (p.hp > p.maxHp || p.hp <= 0))) note('体力异常', `${tag} T${g.turnCount}`);
        if (g._hookQueue && g._hookQueue.length) note('钩子残留', `${tag} T${g.turnCount}`);
        if (!g.over && g.turnCount === 6 && k % 4 === 1 && !snap) snap = JSON.stringify(g.snapshot());
      };
    };
    try {
      act = new SGS.Game({ mode, seed, cardPack: 'full', humanSeat: -1, onUpdate() {} });
      act.pause = async () => {};
      act.agents = Array.from({ length: 8 }, (_, i) => new SGS.AI(act, i, { speed: 0 }));
      const begin = act.beginPlay.bind(act);
      act.beginPlay = async () => {
        const pool = std.filter((x) => x !== main).sort(() => rnd() - 0.5); const at = Math.floor(rnd() * act.players.length);
        act.players.forEach((p, i) => {
          const g1 = G(i === at ? main : pool.pop()), g2 = dual && pool.length > act.players.length ? G(pool.pop()) : null;
          p.general = Object.assign({}, g1); p.secondGeneral = g2; p.name = g1.name; p.kingdom = g1.kingdom; p.gender = g1.gender;
          p.skills = Array.from(new Set(g1.skills.concat(g2 ? g2.skills : []))); p.maxHp = g1.hp + (p.role === 'lord' ? 1 : 0); p.hp = p.maxHp;
        });
        wire(act);
        const bd = act.buildDeck.bind(act); act.buildDeck = () => { bd(); total = act.deck.length; };
        await begin();
      };
      games++; await act.start();
      if (snap) {
        const h = new SGS.Game({ mode, seed, cardPack: 'full', humanSeat: -1, onUpdate() {} }); h.restore(JSON.parse(snap)); wire(h);
        await h.resume(); resumed++;
      }
    } catch (e) { note('异常', `${tag} ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')}`); }
  }
  const kinds = Object.keys(bad);
  for (const x of kinds) console.log(`FAIL ${x} ×${bad[x].length}：${bad[x].slice(0, 5).join(' ；')}`);
  const names = Array.from(new Set(std.flatMap((i) => G(i).skills))).map((s) => D.SKILLS[s].name);
  console.log('技能播报次数：' + names.map((x) => `${x}${used[x] || 0}`).join(' '));
  console.log(`PROBE games=${games} resumed=${resumed} turns=${turns} over400=${unfinished} problems=${kinds.reduce((n, x) => n + bad[x].length, 0)}`);
  process.exit(kinds.length ? 1 : 0);
}

(async () => {
  const pa = process.argv.find((a) => a.startsWith('--probe'));
  if (pa) return probe(Number(pa.split('=')[1]) || 8);
  const only = process.argv[2];
  for (const c of cases) {
    if (only && c.id !== only) continue;
    try { await c.fn(c.id, c.name); } catch (e) { t(c.id, c.name, false, '异常 ' + String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')); }
  }
  const f = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY pass=${results.length - f.length} fail=${f.length} total=${results.length}`);
  if (f.length) console.log('FAILED: ' + f.map((r) => r.id).join(','));
  process.exit(f.length ? 1 : 0);
})();
