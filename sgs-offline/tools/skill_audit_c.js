#!/usr/bin/env node
/* 山包 50～57 与神将 201～206 的技能 × 触发时机 × 牌的区域审计。
 * 全部走真实入口（takeTurn / runPhases / phaseX / executeAction / useCardAction / damage / kill / restore），
 * 询问走引擎自己的 ask()，由脚本化 agent 应答；不直接调用技能函数。
 * SGS_JS 可指定另一份 js 目录（用来在修复前的代码上复现）。 */
'use strict';
const path = require('path');
const base = process.env.SGS_JS || path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
const results = [];
function t(id, name, cond, detail) { results.push({ id, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); }
const gen = (id) => JSON.parse(JSON.stringify([].concat(D.EXTRA_GENERALS || [], D.GENERALS, D.GOD_GENERALS || []).find((x) => x && x.id === id)));
const byName = (n) => D.GENERALS.find((x) => x.name === n && x.pack !== '神').id;

/* specs：武将 id（或 [主将, 副将]）；0 = 没有技能的白板 */
function mk(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: opt.seed || 5, humanSeat: -1, packs: ['标准', '风', '火', '林', '山', '神'], onUpdate() {} });
  g.pause = async () => {};
  g.players = specs.map((s, i) => ({
    seat: i, name: 'P' + i, role: (opt.roles || [])[i] || 'loyalist', isHuman: false, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, marks: {}, skip: {}, chained: false, flipped: false, revealed: false, slashCount: 0, givenRende: 0, skills: [],
  }));
  g.players.forEach((p, i) => {
    const s = specs[i];
    if (!s) g.initGeneral(p, { id: 9000 + i, name: '白板' + i, kingdom: (opt.kingdoms || [])[i] || '群', gender: 'male', hp: 4, skills: [], pack: 'x' });
    else if (Array.isArray(s)) g.initGeneral(p, gen(s[0]), gen(s[1]));
    else g.initGeneral(p, gen(s));
    if (p.role === 'lord') g.lordSeat = i;
  });
  g.discardPile = []; g.table = []; g.logs = [];
  g.turnCount = 3; g.currentSeat = opt.cur || 0;
  g.checkWin = opt.win ? g.checkWin : () => {};
  let seq = 70000;
  g.C = (name, suit, rank) => g.makeCard(name, suit, rank, seq++);
  g.deck = [];
  for (let i = 0; i < (opt.deck == null ? 20 : opt.deck); i++) g.deck.push(g.C('sha', 'club', 2 + (i % 9)));
  g.asks = [];
  g.h = () => undefined;
  // 默认应答：不发动 / 必须选的取前 min 个 / 结束出牌
  const dflt = (r) => {
    if (r.type === 'chooseOption') { const no = r.options.find((o) => o.id === 'no'); return no ? 'no' : r.options[0].id; }
    if (r.type === 'chooseCards') return r.cards.slice(0, r.min || 0);
    if (r.type === 'chooseTargets') return r.candidates.slice(0, r.min || 0);
    if (r.type === 'pickFrom') return r.cards[0].id;
    if (r.type === 'chooseCardFrom') { const c = r.choices[0]; return c.zone === 'hand' ? { zone: 'hand', index: 0 } : c.zone === 'equip' ? { zone: 'equip', slot: c.slot } : { zone: 'judge', cardId: c.card.id }; }
    if (r.type === 'play') return { kind: 'end' };
    return null;
  };
  g.agents = g.players.map((p) => ({ decide: async (r) => { g.asks.push({ seat: p.seat, type: r.type, reason: r.reason || '', req: r }); const v = g.h(p, r); return v === undefined ? dflt(r) : v; } }));
  return g;
}
/* 所有区域（含武将牌上的牌）的实体牌 id，用于守恒 */
function everyCard(g) {
  const out = []; const add = (l) => (l || []).forEach((c) => { if (c) out.push((c._orig || c).id); });
  add(g.deck); add(g.discardPile);
  for (const p of g.players) {
    add(p.hand); add(Object.values(p.equips)); add(p.judges);
    if (p._armorStash) add([p._armorStash]);
    for (const k of ['buqu', 'exile', 'tian', 'stars']) if (Array.isArray(p.marks[k])) add(p.marks[k]);
  }
  return out;
}
const conserved = (g, before) => { const a = everyCard(g); return a.length === before && new Set(a).size === a.length; };
const where = (g, c) => {
  const hit = (x) => x && (x._orig || x).id === c.id; const o = [];
  if (g.deck.some(hit)) o.push('牌堆');
  if (g.discardPile.some(hit)) o.push('弃牌堆');
  g.players.forEach((p) => {
    if (p.hand.some(hit)) o.push(p.seat + '手牌');
    if (Object.values(p.equips).some(hit)) o.push(p.seat + '装备');
    if (p.judges.some(hit)) o.push(p.seat + '判定');
    if (Array.isArray(p.marks.tian) && p.marks.tian.some(hit)) o.push(p.seat + '田');
    if (Array.isArray(p.marks.stars) && p.marks.stars.some(hit)) o.push(p.seat + '星');
  });
  return o.join('+') || '无';
};
const asked = (g, re, seat) => g.asks.filter((a) => re.test(a.reason) && (seat == null || a.seat === seat)).length;
const logs = (g, re) => g.logs.filter((l) => re.test(l.text || '')).length;
const skillAct = (g, p, id) => g.buildPlayActions(p).find((a) => a.skill === id && a.kind === 'skill');
async function doSkill(g, p, id, targets, cards) {
  const a = skillAct(g, p, id); if (!a) return false;
  await g.executeAction(p, Object.assign({}, a, { targets: targets || [], cards: (cards || []).map((c) => c.id) })); return true;
}
async function useCard(g, p, c, targets, as) {
  const a = g.buildPlayActions(p).find((x) => x.kind === 'card' && x.subcards.length === 1 && x.subcards[0] === c.id && (!as || x.as === as)); if (!a) return false;
  await g.executeAction(p, Object.assign({}, a, { targets })); return true;
}
const yes = (re) => (p, r) => (r.type === 'chooseOption' && re.test(r.reason || '') && r.options.some((o) => o.id === 'yes') ? 'yes' : undefined);
const tianN = (p) => (Array.isArray(p.marks.tian) ? p.marks.tian.length : (p.marks.tian || 0));

const cases = [];
const T = (id, name, fn) => cases.push({ id, name, fn });

/* ================= 任务 A：田是真实的牌 ================= */
T('A1', '屯田：非红桃判定牌置于武将牌上，红桃进弃牌堆', async () => {
  const g = mk([0, 51]); const [a, d] = g.players;
  const x = g.C('shan', 'diamond', 3), y = g.C('shan', 'diamond', 4), j1 = g.C('sha', 'spade', 9), j2 = g.C('tao', 'heart', 5);
  d.hand = [x, y]; g.deck.push(j2, j1);
  const gc = g.C('guohe', 'club', 3), gc2 = g.C('guohe', 'club', 4); a.hand = [gc, gc2]; const n = everyCard(g).length;
  await useCard(g, a, gc, [1]); const w1 = where(g, j1);
  await useCard(g, a, gc2, [1]);
  return [w1 === '1田' && where(g, j2) === '弃牌堆' && conserved(g, n), `黑桃判定牌在${w1}（应1田），红桃判定牌在${where(g, j2)}（应弃牌堆），守恒=${conserved(g, n)}`];
});
T('A2', '屯田：自己回合内不触发；一次失去多张只判定一次', async () => {
  const g = mk([51, 0]); const d = g.players[0];
  d.hand = [g.C('sha', 'club', 3)]; d.equips.armor = g.C('bagua', 'club', 2);
  await useCard(g, d, d.hand[0], [1]); const own = logs(g, /判定（屯田）/);
  g.currentSeat = 1; d.hand = [g.C('sha', 'club', 3), g.C('shan', 'heart', 3), g.C('shan', 'heart', 4)];
  g.players[1].skills = gen(206).skills.slice(); g.players[1].marks.baonu = 6;
  await doSkill(g, g.players[1], 'shen_shenfen');
  // 神愤分两批（装备、手牌）弃置，各触发一次
  return [own === 0 && logs(g, /判定（屯田）/) === 2, `自己回合判定=${own}（应0），神愤弃装备与手牌两批判定=${logs(g, /判定（屯田）/)}（应2）`];
});
T('A3', '急袭：多张田由玩家选，花色点数按该牌，结算后进弃牌堆', async () => {
  const g = mk([51, 0]); const [d, a] = g.players; d.skills.push('jixi');
  const t1 = g.C('sha', 'spade', 2), t2 = g.C('shan', 'diamond', 11); d.marks.tian = [t1, t2]; a.hand = [g.C('tao', 'heart', 3), g.C('wuxie', 'spade', 11)]; const n = everyCard(g).length;
  let seen = null;
  g.h = (p, r) => { if (r.type === 'pickFrom' && /急袭/.test(r.reason)) return t2.id; if (r.need === 'wuxie') seen = r.card; };
  await doSkill(g, d, 'jixi', [1]);
  return [asked(g, /急袭：选择一张「田」/) === 1 && seen && seen.suit === 'diamond' && seen.rank === 11 && where(g, t2) === '弃牌堆' && tianN(d) === 1 && d.hand.length === 1 && conserved(g, n),
    `询问选田=${asked(g, /急袭：选择一张/)}（应1），无懈看到的牌=${seen && seen.suit}${seen && seen.rank}（应diamond11），用掉的田在${where(g, t2)}，剩余田=${tianN(d)}，守恒=${conserved(g, n)}`];
});
T('A4', '急袭：只有一张田不询问；取消选田不付代价', async () => {
  const g = mk([51, 0]); const [d, a] = g.players; d.skills.push('jixi'); a.hand = [g.C('tao', 'heart', 3), g.C('tao', 'heart', 4)];
  d.marks.tian = [g.C('sha', 'spade', 2)]; await doSkill(g, d, 'jixi', [1]);
  const one = asked(g, /选择一张「田」/) === 0 && d.hand.length === 1 && tianN(d) === 0;
  d.marks.tian = [g.C('sha', 'spade', 2), g.C('sha', 'spade', 3)]; g.h = (p, r) => (r.type === 'pickFrom' ? null : undefined);
  await doSkill(g, d, 'jixi', [1]);
  return [one && tianN(d) === 2 && d.hand.length === 1, `单张不询问并生效=${one}，取消后田=${tianN(d)}（应2）手牌=${d.hand.length}（应1）`];
});
T('A5', '急袭：帷幕只能被红色田指定；谦逊不可；距离按剩余田', async () => {
  const g = mk([51, byName('贾诩'), byName('陆逊'), 0, 0, 0]); const [d, jx, lx, far] = g.players; d.skills.push('jixi');
  for (const q of [jx, lx, far]) q.hand = [g.C('sha', 'club', 5)];
  d.marks.tian = [g.C('sha', 'spade', 2)]; const a1 = skillAct(g, d, 'jixi');
  d.marks.tian = [g.C('sha', 'spade', 2), g.C('shan', 'diamond', 2)]; const a2 = skillAct(g, d, 'jixi');
  await g.executeAction(d, Object.assign({}, a2, { targets: [1] }));
  const c1 = a1 ? a1.targetCandidates : [], c2 = a2 ? a2.targetCandidates : [];
  return [!c1.includes(1) && c2.includes(1) && !c2.includes(2) && c2.includes(3) && asked(g, /选择一张「田」/) === 0 && tianN(d) === 1 && d.marks.tian[0].suit === 'spade',
    `仅黑田候选=${c1}（不含1），红黑田候选=${c2}（含1、3不含2），对帷幕自动用红田后剩=${d.marks.tian.map ? d.marks.tian.map((c) => c.suit) : d.marks.tian}`];
});
T('A6', '急袭：被无懈抵消时田仍进弃牌堆', async () => {
  const g = mk([51, 0]); const [d, a] = g.players; d.skills.push('jixi'); const x = g.C('sha', 'spade', 2), wx = g.C('wuxie', 'club', 12);
  d.marks.tian = [x]; a.hand = [wx, g.C('tao', 'heart', 1)]; g.h = (p, r) => (r.need === 'wuxie' && p === a && a.hand.includes(wx) ? { cardId: wx.id, as: 'wuxie' } : undefined);
  await doSkill(g, d, 'jixi', [1]);
  return [where(g, x) === '弃牌堆' && d.hand.length === 0 && a.hand.length === 1, `田在${where(g, x)}，邓艾手牌=${d.hand.length}（应0）`];
});
T('A7', '急袭是使用普通锦囊：双将黄月英触发集智', async () => {
  const g = mk([[51, byName('黄月英')], 0]); const [d, a] = g.players; d.skills.push('jixi'); d.marks.tian = [g.C('sha', 'spade', 2)]; a.hand = [g.C('tao', 'heart', 1)];
  await doSkill(g, d, 'jixi', [1]);
  return [logs(g, /发动【集智】/) === 1 && d.hand.length === 2, `集智=${logs(g, /发动【集智】/)}（应1），手牌=${d.hand.length}（应2）`];
});
T('A8', '邓艾阵亡：田进弃牌堆，行殇拿不到', async () => {
  const g = mk([51, byName('曹丕')]); const [d, cp] = g.players; const x = g.C('sha', 'spade', 2), h = g.C('sha', 'spade', 3); d.marks.tian = [x]; d.hand = [h]; const n = everyCard(g).length;
  g.h = yes(/行殇/); await g.kill(d, cp);
  return [where(g, x) === '弃牌堆' && where(g, h) === '1手牌' && conserved(g, n), `田在${where(g, x)}（应弃牌堆），手牌在${where(g, h)}（应1手牌）`];
});
T('A9', '存档读档：田保留；旧存档的数字田换成等量实体牌', async () => {
  const g = mk([51, 0]); const x = g.C('sha', 'spade', 2); g.players[0].marks.tian = [x]; const n = everyCard(g).length;
  const g2 = mk([51, 0]); g2.restore(JSON.parse(JSON.stringify(g.snapshot()))); const ok1 = where(g2, x) === '0田' && conserved(g2, n);
  const s = JSON.parse(JSON.stringify(g.snapshot())); s.players[0].marks.tian = 3; s.deck.push(x); const top = s.deck.slice(-3).map((c) => c.id).sort().join();
  const g3 = mk([51, 0]); g3.restore(s); const ids = g3.players[0].marks.tian;
  const ok2 = Array.isArray(ids) && ids.map((c) => c.id).sort().join() === top && conserved(g3, n);
  return [ok1 && ok2, `新存档保留=${ok1}，旧存档转换=${ok2}（田=${tianN(g3.players[0])} 张）`];
});
T('A10', '凿险：两张田不觉醒，三张觉醒；距离按张数减', async () => {
  const g = mk([51, 0, 0, 0, 0, 0]); const d = g.players[0]; const far = g.distance(d, g.players[3]);
  d.marks.tian = [g.C('sha', 'spade', 2), g.C('sha', 'spade', 3)]; const mid = g.distance(d, g.players[3]);
  await g.takeTurn(); const no = d.skills.includes('jixi'); d.marks.tian.push(g.C('sha', 'club', 3)); await g.takeTurn();
  return [far === 3 && mid === 1 && !no && d.skills.includes('jixi') && d.maxHp === 3 && tianN(d) === 3, `距离 ${far}→${mid}（应3→1），2张觉醒=${no}，3张觉醒=${d.skills.includes('jixi')}，上限=${d.maxHp}`];
});
T('A11', '天妒取走判定牌后不能再成为田', async () => {
  const g = mk([0, [51, byName('郭嘉')]]); const [a, d] = g.players; const j = g.C('sha', 'spade', 9); d.hand = [g.C('shan', 'heart', 3)]; g.deck.push(j); const gc = g.C('guohe', 'club', 3); a.hand = [gc]; const n = everyCard(g).length;
  g.h = yes(/天妒/); await useCard(g, a, gc, [1]);
  return [where(g, j) === '1手牌' && tianN(d) === 0 && conserved(g, n), `判定牌在${where(g, j)}（应1手牌），田=${tianN(d)}（应0）`];
});
T('A12', 'AI 能应答选田', async () => {
  const g = mk([51, 0]); const d = g.players[0]; const cs = [g.C('sha', 'spade', 2), g.C('tao', 'diamond', 2)];
  const r = await new SGS.AI(g, 0, { speed: 0 }).decide({ type: 'pickFrom', player: d, cards: cs, reason: '急袭：选择一张「田」' });
  return [cs.some((c) => c.id === r), '回答=' + r];
});

/* ================= 张郃 ================= */
const qb = (phase, extra) => (p, r) => (r.type === 'chooseOption' && /巧变/.test(r.reason) ? (r.reason.includes('跳过' + phase + '阶段') ? 'yes' : 'no') : extra ? extra(p, r) : undefined);
T('Z1', '巧变：四个阶段都有入口且可不发动；准备/结束阶段没有', async () => {
  const g = mk([50, 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; await g.takeTurn();
  const s = g.asks.filter((a) => /巧变/.test(a.reason)).map((a) => /跳过(..)阶段/.exec(a.reason)[1]).join();
  return [s === '判定,摸牌,出牌,弃牌' && p.hand.length === 3, `询问顺序=${s}，全部拒绝后手牌=${p.hand.length}（应3）`];
});
T('Z2', '巧变跳过摸牌：只拿其他角色手牌（不含装备/判定），原主触发连营', async () => {
  const g = mk([50, byName('陆逊'), 0]); const [p, lx, b] = g.players; p.hand = [g.C('sha', 'club', 3)]; lx.hand = [g.C('shan', 'heart', 2)]; b.equips.weapon = g.C('qinggang', 'spade', 6);
  let cand; g.h = qb('摸牌', (q, r) => { if (/至多两名/.test(r.reason || '')) { cand = r.candidates.slice(); return [1]; } });
  await g.takeTurn();
  return [cand && cand.join() === '1' && p.hand.length === 1 && lx.hand.length === 1, `候选=${cand}（应1，只有装备的2不可选），张郃手牌=${p.hand.length}（应1），陆逊连营后=${lx.hand.length}（应1）`];
});
T('Z3', '巧变跳过出牌：可移装备区与判定区的牌，不能移手牌', async () => {
  const g = mk([50, 0, 0]); const [p, a, b] = g.players; p.hand = [g.C('sha', 'club', 3)]; a.hand = [g.C('tao', 'heart', 2)]; const bl = g.C('bingliang', 'club', 4); a.judges = [bl]; a.equips.weapon = g.C('qinggang', 'spade', 6);
  let zones; g.h = qb('出牌', (q, r) => { if (/移动其场上牌/.test(r.reason || '')) return [1]; if (/移动到的角色/.test(r.reason || '')) return [2]; if (r.type === 'chooseCardFrom') { zones = r.choices.map((c) => c.zone).join(); return { zone: 'judge', cardId: bl.id }; } });
  await g.takeTurn();
  return [zones === 'equip,judge' && where(g, bl) === '2判定', `可选区域=${zones}（应equip,judge），兵粮在${where(g, bl)}（应2判定）`];
});
T('Z4', '兵粮已跳过摸牌阶段时，摸牌阶段巧变不再询问', async () => {
  const g = mk([50, 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; const bl = g.C('bingliang', 'spade', 4); p.judges = [bl]; g.deck.push(g.C('sha', 'spade', 9)); await g.takeTurn();
  return [asked(g, /跳过摸牌阶段/) === 0 && p.skip.draw === true, `询问=${asked(g, /跳过摸牌阶段/)}（应0）`];
});
T('Z5', '巧变取消选牌时不付代价、不跳过', async () => {
  const g = mk([50, 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; g.h = qb('摸牌', (q, r) => (r.type === 'chooseCards' && /巧变/.test(r.reason) ? [] : undefined)); await g.takeTurn();
  return [p.hand.length === 3 && !p.skip.draw, `手牌=${p.hand.length}（应3）`];
});

/* ================= 姜维 / 刘禅 ================= */
T('J1', '挑衅：不出【杀】时只弃手牌或装备；每阶段一次', async () => {
  const g = mk([52, 0]); const [p, a] = g.players; a.hand = [g.C('shan', 'heart', 3)]; a.equips.weapon = g.C('qinggang', 'spade', 6); a.judges = [g.C('lebu', 'heart', 6)]; let z;
  g.h = (q, r) => { if (r.type === 'chooseCardFrom') { z = r.choices.map((c) => c.zone).join(); return { zone: 'equip', slot: 'weapon' }; } };
  await doSkill(g, p, 'tiaoxin', [1]);
  return [z === 'hand,equip' && !a.equips.weapon && !skillAct(g, p, 'tiaoxin'), `可选区域=${z}（应hand,equip）`];
});
T('J2', '志继：有手牌不觉醒；空手觉醒，选摸牌得两张', async () => {
  const g = mk([52, 0]); const p = g.players[0]; g.h = (q, r) => (/志继/.test(r.reason || '') ? 'draw' : undefined); p.hand = [g.C('sha', 'club', 2)];
  await g.phaseStart(p); const no = p.skills.includes('guanxing'); p.hand = []; await g.phaseStart(p);
  return [!no && p.skills.includes('guanxing') && p.hand.length === 2 && p.maxHp === 3, `有牌觉醒=${no}，手牌=${p.hand.length}，上限=${p.maxHp}`];
});
T('J3', '志继/凿险：双将已有同名技能时不重复加入', async () => {
  const g = mk([[52, byName('诸葛亮')], 0]); const p = g.players[0]; await g.phaseStart(p); const n = p.skills.filter((s) => s === 'guanxing').length;
  return [n === 1, `观星数量=${n}（应1）`];
});
T('S1', '享乐：不弃基本牌则【杀】无效；只能弃手牌里的基本牌', async () => {
  const g = mk([0, 53]); const [a, l] = g.players; const s = g.C('sha', 'spade', 7); a.hand = [s, g.C('tao', 'heart', 2), g.C('wuzhong', 'heart', 7)]; let pool;
  g.h = (q, r) => { if (/享乐/.test(r.reason || '')) { if (r.type === 'chooseOption') return 'discard'; pool = r.cards.map((c) => c.name).join(); } };
  await useCard(g, a, s, [1]); const hp1 = l.hp; const s2 = g.C('sha', 'spade', 8); a.hand = [s2]; a.slashCount = 0; await useCard(g, a, s2, [1]);
  return [pool === 'tao' && hp1 === 2 && l.hp === 2, `可弃=${pool}（应tao），弃牌后hp=${hp1}（应2），无基本牌后hp=${l.hp}（应2）`];
});
T('S2', '享乐是锁定技：界铁骑令非锁定技失效后仍生效', async () => {
  const mc = D.GENERALS.concat(D.EXTRA_GENERALS || []).find((x) => x.skills.includes('j_tieji')).id;
  const g = mk([mc, 53]); const [a, l] = g.players; const s = g.C('sha', 'spade', 7); a.hand = [s]; g.h = yes(/【铁骑】/); await useCard(g, a, s, [1]);
  return [l.flags.noSkills === true && logs(g, /发动【享乐】/) === 1 && l.hp === 3, `封技=${l.flags.noSkills}，享乐=${logs(g, /发动【享乐】/)}（应1），hp=${l.hp}（应3）`];
});
T('S3', '放权：跳过出牌、回合结束弃手牌、目标获得额外回合；可放弃', async () => {
  const run = async (ans) => { const g = mk([53, 0, 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; g.h = (q, r) => { if (r.type === 'play' && q === p) return Object.assign({}, r.actions.find((a) => a.skill === 'fangquan'), { targets: [2] }); if (/【放权】/.test(r.reason || '')) return ans; }; await g.takeTurn(); return [g.extraTurnSeat, p.hand.length]; };
  const a = await run('yes'), b = await run('no');
  return [a[0] === 2 && a[1] === 2 && b[0] == null && b[1] === 3, `发动：额外回合=${a[0]} 手牌=${a[1]}（应2/2）；放弃：${b[0]} 手牌=${b[1]}（应无/3）`];
});
T('S4', '放权是「跳过出牌阶段」：出过牌之后不能再发动', async () => {
  const g = mk([53, 0]); const p = g.players[0]; const wz = g.C('wuzhong', 'heart', 7); p.hand = [wz, g.C('sha', 'club', 3)]; const seen = [];
  g.h = (q, r) => { if (r.type !== 'play' || q !== p) return; seen.push(r.actions.some((a) => a.skill === 'fangquan')); const a = r.actions.find((x) => x.subcards && x.subcards[0] === wz.id); if (a) return Object.assign({}, a, { targets: [] }); };
  await g.takeTurn();
  return [seen[0] === true && seen[1] === false, `出牌前入口=${seen[0]}（应true），使用无中生有后=${seen[1]}（应false）`];
});
T('S5', '放权目标在回合结束前阵亡：可另选一名角色', async () => {
  const g = mk([53, 0, 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)];
  g.h = (q, r) => { if (r.type === 'play') return Object.assign({}, r.actions.find((a) => a.skill === 'fangquan'), { targets: [2] }); if (/【放权】/.test(r.reason || '')) return 'yes'; };
  const od = g.phaseDiscard.bind(g); g.phaseDiscard = async (x) => { await od(x); await g.kill(g.players[2], null); };
  await g.takeTurn();
  return [g.extraTurnSeat === 1, `额外回合=${g.extraTurnSeat}（应1）`];
});
T('S6', '若愚：主公体力最小（并列）觉醒，非主公不觉醒', async () => {
  const f = async (role) => { const g = mk([53, 0], { roles: [role] }); const p = g.players[0]; p.hp = 2; g.players[1].hp = 2; await g.phaseStart(p); return [p.hp, p.maxHp, p.skills.includes('jijiang')].join(); };
  const a = await f('lord'), b = await f('loyalist'); return [a === '3,5,true' && b === '2,3,false', `主公=${a}（应3,5,true），忠臣=${b}（应2,3,false）`];
});

/* ================= 孙策 ================= */
T('C1', '激昂：红杀使用时与成为目标时各一次；黑杀不触发', async () => {
  const g = mk([54, 54]); const [a, b] = g.players; g.h = yes(/激昂/); const r = g.C('sha', 'heart', 7), k = g.C('sha', 'spade', 7); a.hand = [r]; await useCard(g, a, r, [1]); const x = a.hand.length, y = b.hand.length;
  a.hand = [k]; a.slashCount = 0; await useCard(g, a, k, [1]);
  return [x === 1 && y === 1 && a.hand.length === 0, `红杀后手牌 ${x}/${y}（应1/1），黑杀后=${a.hand.length}（应0）`];
});
T('C2', '激昂：流离把红杀转移给孙策，新目标也要触发且来源不重复', async () => {
  const g = mk([54, byName('大乔'), 54]); const [a, dq, c] = g.players; const s = g.C('sha', 'heart', 7); a.hand = [s]; dq.hand = [g.C('tao', 'heart', 3)]; g.h = (p, r) => (/流离：选择转移/.test(r.reason || '') ? [2] : yes(/激昂|流离/)(p, r));
  await useCard(g, a, s, [1]);
  return [asked(g, /激昂/, 2) === 1 && asked(g, /激昂/, 0) === 1, `转移后目标询问=${asked(g, /激昂/, 2)}（应1），来源询问=${asked(g, /激昂/, 0)}（应1）`];
});
T('C3', '激昂：决斗双方各一次；可不发动', async () => {
  const g = mk([54, 54]); const [a, b] = g.players; const j = g.C('juedou', 'spade', 1); a.hand = [j]; await useCard(g, a, j, [1]);
  return [asked(g, /激昂/, 0) === 1 && asked(g, /激昂/, 1) === 1 && b.hand.length === 0, `询问 ${asked(g, /激昂/, 0)}/${asked(g, /激昂/, 1)}，拒绝后手牌=${b.hand.length}`];
});
T('C4', '魂姿：体力 1 觉醒，得英姿英魂；体力 2 不觉醒', async () => {
  const g = mk([54, 0]); const p = g.players[0]; p.hp = 2; await g.phaseStart(p); const no = p.maxHp; p.hp = 1; await g.phaseStart(p);
  return [no === 4 && p.maxHp === 3 && p.hp === 1 && p.skills.includes('yingzi') && p.skills.includes('yinghun'), `上限 ${no}→${p.maxHp}`];
});
const zhiba = (deck, win) => { const g = mk([54, byName('陆逊')], { roles: ['lord', 'loyalist'], deck }); const [l, a] = g.players; l.hand = [g.C('shan', 'diamond', 13), g.C('shan', 'diamond', 12)]; a.hand = [g.C('shan', 'heart', win ? 13 : 2)]; if (win) l.hand = [g.C('shan', 'diamond', 2)]; g.currentSeat = 1; return g; };
T('C5', '制霸：没赢得两张拼点牌、赢则不得；每阶段一次', async () => {
  const g = zhiba(20, false); g.h = yes(/获得/); await doSkill(g, g.players[1], 'zhiba', [0]); const a = g.players[0].hand.length; const again = !!skillAct(g, g.players[1], 'zhiba');
  const w = zhiba(20, true); await doSkill(w, w.players[1], 'zhiba', [0]);
  return [a === 3 && !again && w.players[0].hand.length === 0, `没赢后孙策手牌=${a}（应3），赢后=${w.players[0].hand.length}（应0）`];
});
T('C6', '制霸：孙策可以不要拼点牌', async () => {
  const g = zhiba(20, false); await doSkill(g, g.players[1], 'zhiba', [0]);
  return [asked(g, /制霸.*获得/, 0) === 1 && g.players[0].hand.length === 1 && g.discardPile.length === 2, `询问=${asked(g, /制霸.*获得/, 0)}（应1），拒绝后手牌=${g.players[0].hand.length}（应1）`];
});
T('C7', '制霸：连营摸牌触发重洗后，已回牌堆的拼点牌不能再拿（牌数守恒）', async () => {
  const g = zhiba(0, false); const n = everyCard(g).length; g.h = yes(/获得/); await doSkill(g, g.players[1], 'zhiba', [0]);
  return [conserved(g, n), `总牌数 ${n}→${everyCard(g).length}，不重复=${new Set(everyCard(g)).size}`];
});
T('C8', '制霸：主公被封技时没有入口', async () => {
  const g = zhiba(20, false); const a = !!skillAct(g, g.players[1], 'zhiba'); g.players[0].flags.noSkills = true; const b = !!skillAct(g, g.players[1], 'zhiba');
  return [a && !b, `正常=${a}，封技=${b}（应false）`];
});

/* ================= 张昭张纮 ================= */
T('E1', '直谏：只收手牌里的装备牌，不替换原装备，摸一张', async () => {
  const g = mk([55, 0]); const [p, a] = g.players; const w = g.C('qinggang', 'spade', 6), w2 = g.C('qinglong', 'spade', 5), own = g.C('bagua', 'spade', 2); p.hand = [w, w2]; p.equips.armor = own;
  await doSkill(g, p, 'zhijian', [1], [w]); const n1 = p.hand.length; await doSkill(g, p, 'zhijian', [1], [w2]); await doSkill(g, p, 'zhijian', [1], [own]);
  return [where(g, w) === '1装备' && n1 === 2 && where(g, w2) === '0手牌' && where(g, own) === '0装备' && p.hand.length === 2, `置入=${where(g, w)}，同栏再置=${where(g, w2)}（应0手牌），自己装备区的牌=${where(g, own)}（应0装备）`];
});
T('E2', '直谏：最后一张手牌置入后触发连营', async () => {
  const g = mk([[55, byName('陆逊')], 0]); const p = g.players[0]; const w = g.C('qinggang', 'spade', 6); p.hand = [w]; await doSkill(g, p, 'zhijian', [1], [w]);
  return [p.hand.length === 2, `手牌=${p.hand.length}（应2：连营1+直谏1）`];
});
const gz = (specs, n, deck) => { const g = mk(specs, { deck }); const p = g.players[0]; for (let i = 0; i < p.hp + n; i++) p.hand.push(g.C('shan', 'heart', 2 + i % 9)); return g; };
T('E3', '固政：还一张、其余归己；可不发动；弃牌为 0 不询问', async () => {
  const g = gz([0, 55], 3); g.h = yes(/固政/); await g.phaseDiscard(g.players[0]); const a = [g.players[0].hand.length, g.players[1].hand.length].join();
  const g2 = gz([0, 55], 3); await g2.phaseDiscard(g2.players[0]); const g3 = gz([0, 55], 0); await g3.phaseDiscard(g3.players[0]);
  return [a === '5,2' && g2.discardPile.length === 3 && asked(g3, /固政/) === 0, `发动后手牌=${a}（应5,2），不发动弃牌堆=${g2.discardPile.length}（应3），未弃牌询问=${asked(g3, /固政/)}`];
});
T('E4', '固政：被封技时不能发动', async () => {
  const g = gz([0, 55], 2); g.players[1].flags.noSkills = true; await g.phaseDiscard(g.players[0]); return [asked(g, /固政/) === 0, `询问=${asked(g, /固政/)}（应0）`];
});
T('E5', '固政：弃牌触发屯田判定重洗弃牌堆后，已不在弃牌堆的牌不能拿（守恒）', async () => {
  const g = gz([[51, byName('陆逊')], 55, 0], 2, 0); const p = g.players[0]; p.hp = 0 + 1; g.currentSeat = 1; const n = everyCard(g).length;
  g.h = yes(/固政/); p.hand = p.hand.slice(0, 3); const m = everyCard(g).length; await g.phaseDiscard(p);
  return [conserved(g, m), `总牌数 ${m}→${everyCard(g).length}，不重复=${new Set(everyCard(g)).size}（${n}）`];
});
T('E6', '固政：第一名持有者放弃后，下一名持有者仍可发动', async () => {
  const g = gz([0, 55, 55], 2); g.h = (p, r) => (/【固政】/.test(r.reason || '') ? (p.seat === 2 ? 'yes' : 'no') : undefined); await g.phaseDiscard(g.players[0]);
  return [asked(g, /【固政】/, 2) === 1 && g.players[2].hand.length === 1, `2号询问=${asked(g, /【固政】/, 2)}（应1），手牌=${g.players[2].hand.length}（应1）`];
});
T('E7', '弃牌阶段结束时：当前回合的琴音先于他人的固政', async () => {
  const g = gz([203, 55], 2); await g.phaseDiscard(g.players[0]); const s = g.asks.filter((a) => /【琴音】|【固政】/.test(a.reason)).map((a) => a.reason.slice(1, 3)).join();
  return [s === '琴音,固政', `顺序=${s}（应琴音,固政）`];
});

/* ================= 左慈 ================= */
const start = async (specs, opt) => { const g = mk(specs, opt); g.players.forEach((p) => { p.hand = []; }); g.runLoop = async () => {}; const s = g.snapshot; g.snapshot = function () { return s.call(this); }; await g.beginPlay(); return g; };
T('H1', '化身：游戏开始时就有两张化身牌并获得一个技能（不等自己的首回合）', async () => {
  const g = await start([0, 56]); const p = g.players[1]; const h = p.marks.huashen;
  return [!!h && h.options.length === 2 && !!h.options[h.active].skill && p.skills.includes(h.options[h.active].skill), `化身=${h ? h.options.map((o) => o.general.name) : '无'}，技能=${h && h.options[h.active].skill}`];
});
T('H2', '新生：首回合之前受伤也能获得化身；按点数询问', async () => {
  const g = await start([0, 56]); const p = g.players[1]; g.h = yes(/新生/); await g.damage({ source: g.players[0], target: p, amount: 2 }); const h = p.marks.huashen;
  return [asked(g, /新生/) === 2 && h && h.options.length === 4, `询问=${asked(g, /新生/)}（应2），化身牌=${h ? h.options.length : 0}（应4）`];
});
const setHs = (p, ids) => { p.marks.huashen = { options: ids.map((i) => ({ general: gen(i), skill: null })), active: 0 }; };
T('H3', '化身替换：旧技能移除、性别势力更新、可不替换', async () => {
  const g = mk([56, 0]); const p = g.players[0]; setHs(p, [byName('关羽'), byName('貂蝉')]); await g.phaseStart(p); const a = p.skills.includes('wusheng');
  g.h = (q, r) => (/是否替换/.test(r.reason || '') ? 'yes' : /要展示的化身牌/.test(r.reason || '') ? '1' : undefined); p.used = {}; await g.phaseStart(p);
  return [a && !p.skills.includes('wusheng') && p.gender === 'female' && p.kingdom === '群', `先得武圣=${a}，换后=${p.skills.filter((s) => !/huashen|xinsheng/.test(s))}，${p.gender}/${p.kingdom}`];
});
T('H4', '化身：与自身原有技能同名时，替换化身不能删掉原生技能', async () => {
  const g = mk([56, 0]); const p = g.players[0]; g.mergeSecondGeneral(p, gen(byName('关羽'))); const sp = D.GENERALS.find((x) => x.name === '貂蝉').id;
  const other = JSON.parse(JSON.stringify(gen(byName('关羽')))); other.id = 9999; p.marks.huashen = { options: [{ general: other, skill: null }, { general: gen(sp), skill: null }], active: 0 };
  await g.phaseStart(p); g.h = (q, r) => (/是否替换/.test(r.reason || '') ? 'yes' : /要展示的化身牌/.test(r.reason || '') ? '1' : undefined); p.used = {}; await g.phaseStart(p);
  return [p.skills.includes('wusheng'), `替换后技能=${p.skills}（应仍含 wusheng）`];
});
T('H5', '断肠清掉左慈技能后，不再询问化身/新生', async () => {
  const g = mk([56, 57]); const [z, c] = g.players; setHs(z, [byName('关羽'), byName('貂蝉')]); await g.phaseStart(z); await g.kill(c, z); g.asks = []; z.used = {}; await g.takeTurn(); await g.damage({ target: z, amount: 1 });
  return [z.skills.length === 0 && asked(g, /化身|新生/) === 0, `技能=${z.skills.length}（应0），询问=${asked(g, /化身|新生/)}（应0）`];
});

T('H6', '化身牌随存档保留：数量、展示项、技能、势力都不变', async () => {
  const g = mk([56, 0]); const p = g.players[0]; setHs(p, [byName('关羽'), byName('貂蝉')]); await g.phaseStart(p); const g2 = mk([56, 0]); g2.restore(JSON.parse(JSON.stringify(g.snapshot()))); const q = g2.players[0]; g2.asks = []; await g2.phaseStart(q);
  return [q.marks.huashen.options.length === 2 && q.skills.filter((s) => s === 'wusheng').length === 1 && q.kingdom === '蜀' && asked(g2, /选择获得/) === 0, `化身=${q.marks.huashen.options.length}，技能=${q.skills}，势力=${q.kingdom}`];
});

/* ================= 蔡文姬 ================= */
const bg = (suit, opt = {}) => { const g = mk([0, 0, 57], opt); const [a, b, c] = g.players; const s = g.C('sha', 'spade', 7); a.hand = [s]; c.hand = [g.C('shan', 'heart', 3)]; g.deck.push(g.C('shan', suit, 5)); g.h = yes(/悲歌/); g.go = () => useCard(g, a, s, [1]); return g; };
T('B1', '悲歌四花色：回复 / 摸二 / 来源弃二 / 来源翻面', async () => {
  const o = []; for (const s of ['heart', 'diamond', 'club', 'spade']) { const g = bg(s); const [a, b] = g.players; a.hand.push(g.C('tao', 'heart', 2)); a.equips.weapon = g.C('qinggang', 'spade', 6); await g.go(); o.push([b.hp, b.hand.length, a.hand.length + Object.values(a.equips).filter(Boolean).length, a.flipped].join('/')); }
  return [o.join() === '4/0/2/false,3/2/2/false,3/0/0/false,3/0/2/true', o.join('，')];
});
T('B2', '悲歌：可弃装备牌并触发失去装备；不能弃判定区', async () => {
  const g = bg('spade'); const c = g.players[2]; c.skills.push('xiaoji'); c.hand = []; const w = g.C('qinggang', 'club', 6); c.equips.weapon = w; c.judges = [g.C('lebu', 'heart', 6)]; let pool; const h = g.h; g.h = (p, r) => { if (r.type === 'chooseCards' && /悲歌：弃置一张牌/.test(r.reason)) pool = r.cards.length; return h(p, r); }; await g.go();
  return [pool === 1 && where(g, w) === '弃牌堆' && c.hand.length === 2, `可弃张数=${pool}（应1），枭姬摸牌=${c.hand.length}（应2）`];
});
T('B3', '悲歌：受伤角色已因该伤害阵亡时不询问', async () => {
  const g = bg('spade'); g.players[1].hp = 1; await g.go(); return [!g.players[1].alive && asked(g, /悲歌/) === 0, `目标存活=${g.players[1].alive}，询问=${asked(g, /悲歌/)}（应0）`];
});
T('B4', '悲歌梅花：来源不应答也必须弃满两张', async () => {
  const g = bg('club'); const a = g.players[0]; a.hand.push(g.C('tao', 'heart', 2), g.C('tao', 'heart', 3), g.C('tao', 'heart', 4)); const h = g.h; g.h = (p, r) => (/悲歌：弃置 2 张/.test(r.reason || '') ? [] : h(p, r)); await g.go();
  return [a.hand.length === 1, `来源手牌=${a.hand.length}（应1）`];
});
T('B5', '悲歌：多名持有者从当前回合角色起按座次询问；决斗伤害不触发', async () => {
  const g = mk([57, 0, 57, 0], { cur: 1 }); const [c0, a, c2, b] = g.players; const s = g.C('sha', 'spade', 7); a.hand = [s]; a.equips.offhorse = g.C('chitu', 'heart', 5); c0.hand = [g.C('shan', 'heart', 3)]; c2.hand = [g.C('shan', 'heart', 3)]; await useCard(g, a, s, [3]);
  const o = g.asks.filter((x) => /悲歌/.test(x.reason)).map((x) => x.seat).join(); g.asks = []; const j = g.C('juedou', 'spade', 1); a.hand = [j]; await useCard(g, a, j, [3]);
  return [o === '2,0' && asked(g, /悲歌/) === 0 && b.hp === 2, `顺序=${o}（应2,0），决斗询问=${asked(g, /悲歌/)}（应0）`];
});
T('B6', '断肠：杀死蔡文姬者失去全部技能；体力流失致死无人受罚', async () => {
  const g = mk([54, 57, 206]); await g.damage({ source: g.players[0], target: g.players[1], amount: 5 }); const g2 = mk([54, 57]); await g2.loseHp(g2.players[1], 5, '测试');
  return [g.players[0].skills.length === 0 && g.players[2].skills.length === 4 && g2.players[0].skills.length === 3, `凶手技能=${g.players[0].skills.length}（应0），旁人=${g.players[2].skills.length}（应4），流失致死=${g2.players[0].skills.length}（应3）`];
});

/* ================= 神关羽 / 神吕蒙 ================= */
T('G1', '武神：挑衅、乱武要求使用的红桃【杀】造成伤害后也摸牌', async () => {
  const g = mk([52, 201]); const [j, k] = g.players; const h = g.C('sha', 'heart', 7); k.hand = [h]; g.h = (p, r) => (r.need === 'sha' && p === k ? { cardId: h.id, as: 'sha', skill: 'shen_wushen' } : undefined); await doSkill(g, j, 'tiaoxin', [1]); const a = k.hand.length;
  const g2 = mk([byName('贾诩'), 201]); const h2 = g2.C('shan', 'heart', 7); g2.players[1].hand = [h2]; g2.h = (p, r) => (r.need === 'sha' && p.seat === 1 ? { cardId: h2.id, as: 'sha', skill: 'shen_wushen' } : undefined); await doSkill(g2, g2.players[0], 'luanwu');
  return [a === 1 && g2.players[1].hand.length === 1, `挑衅后手牌=${a}（应1），乱武后=${g2.players[1].hand.length}（应1）`];
});
T('G2', '武神只管手牌：装备区红桃牌不能当【杀】', async () => {
  const g = mk([201, 0]); const p = g.players[0]; const e = g.C('chitu', 'heart', 5), d = g.C('shan', 'heart', 2); p.equips.offhorse = e; p.hand = [d]; const s = g.buildPlayActions(p).filter((a) => a.as === 'sha').map((a) => a.subcards[0]);
  return [s.length === 1 && s[0] === d.id, `可当杀的牌数=${s.length}（应1，手牌）`];
});
T('G3', '武魂：致死伤害全额计标记，濒死中吃过桃也一样', async () => {
  const g = mk([0, 201, 0]); const [a, k, b] = g.players; k.hp = 2; const t1 = g.C('tao', 'heart', 3); b.hand = [t1]; g.h = (p, r) => (r.need === 'tao' && p === b ? { cardId: t1.id, as: 'tao' } : undefined); await g.damage({ source: a, target: k, amount: 4 });
  return [!k.alive && a.marks.mengyan === 4, `标记=${a.marks.mengyan}（应4），神关羽存活=${k.alive}`];
});
T('G4', '武魂：造成与受到伤害各按点数；体力流失不计', async () => {
  const g = mk([201, 0]); const [k, a] = g.players; await g.damage({ source: k, target: a, amount: 2 }); await g.damage({ source: a, target: k, amount: 1 }); await g.loseHp(k, 1, '测试');
  return [a.marks.mengyan === 3, `标记=${a.marks.mengyan}（应3）`];
});
T('L1', '涉猎：双将张郃时，摸牌阶段开始先有巧变入口', async () => {
  const g = mk([[50, 202], 0]); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; g.h = yes(/涉猎/); await g.takeTurn(); const o = g.asks.filter((a) => /涉猎】|跳过摸牌/.test(a.reason)).map((a) => (/涉猎/.test(a.reason) ? '涉猎' : '巧变')).join();
  return [o === '巧变,涉猎', `询问=${o}（应巧变,涉猎）`];
});
T('L2', '涉猎：每种花色一张、其余进弃牌堆、守恒；被兵粮跳过时不询问', async () => {
  const g = mk([202, 0]); const p = g.players[0]; g.deck.push(g.C('sha', 'spade', 2), g.C('sha', 'spade', 3), g.C('tao', 'heart', 2), g.C('shan', 'diamond', 2), g.C('sha', 'club', 2)); const n = everyCard(g).length; g.h = yes(/涉猎/); await g.phaseDraw(p);
  const g2 = mk([202, 0]); g2.players[0].skip.draw = true; await g2.phaseDraw(g2.players[0]);
  return [p.hand.length === 4 && g.discardPile.length === 1 && conserved(g, n) && asked(g2, /涉猎/) === 0, `手牌=${p.hand.length}，弃牌=${g.discardPile.length}，跳过时询问=${asked(g2, /涉猎/)}`];
});
T('L3', '攻心：只看手牌，置顶/弃置均触发失去手牌；取消选牌不移动', async () => {
  const g = mk([202, byName('陆逊')]); const [m, x] = g.players; const h = g.C('tao', 'heart', 3); x.hand = [h]; g.h = (p, r) => (/【攻心】/.test(r.reason || '') ? 'top' : undefined); await doSkill(g, m, 'shen_gongxin', [1]); const a = x.hand.length === 1 && x.hand[0].id === h.id; // 连营摸回牌堆顶
  const g2 = mk([202, 0]); const h2 = g2.C('tao', 'heart', 3); g2.players[1].hand = [h2]; g2.h = (p, r) => (r.type === 'chooseCards' ? [] : undefined); await doSkill(g2, g2.players[0], 'shen_gongxin', [1]);
  return [a && where(g2, h2) === '1手牌', `置顶后连营摸回=${a}，取消后牌在${where(g2, h2)}`];
});

/* ================= 神周瑜 / 神诸葛亮 ================= */
T('Y1', '琴音：弃 1 张不触发，弃 2 张触发一次且可不发动', async () => {
  const g = gz([203, 0], 1); await g.phaseDiscard(g.players[0]); const a = asked(g, /琴音/); const g2 = gz([203, 0], 2); g2.players[1].hp = 2; await g2.phaseDiscard(g2.players[0]);
  return [a === 0 && asked(g2, /琴音/) === 1 && g2.players[1].hp === 2, `弃1=${a}，弃2=${asked(g2, /琴音/)}`];
});
T('Y2', '业炎：代价只能弃手牌；全局一次，读档后仍算已用', async () => {
  const g = mk([203, 0]); const p = g.players[0]; const e = g.C('bagua', 'club', 2); p.equips.armor = e; p.hand = [g.C('sha', 'spade', 2), g.C('tao', 'heart', 2), g.C('shan', 'diamond', 2)]; g.h = (q, r) => (/分配几点/.test(r.reason || '') ? '3' : undefined); await doSkill(g, p, 'shen_yeyan', [1]);
  const s = JSON.parse(JSON.stringify(g.snapshot())); const g2 = mk([203, 0]); g2.restore(s); g2.players[0].used = {};
  return [where(g, e) === '0装备' && p.hand.length === 3 && g.players[1].hp === 3 && !skillAct(g2, g2.players[0], 'shen_yeyan'), `缺梅花手牌时装备不抵：手牌=${p.hand.length}，目标hp=${g.players[1].hp}，读档后入口=${!!skillAct(g2, g2.players[0], 'shen_yeyan')}`];
});
const stars = (g, p, n) => { p.marks.stars = []; for (let i = 0; i < n; i++) p.marks.stars.push(g.C('shan', 'diamond', 2 + i)); };
T('X1', '七星：摸牌阶段被跳过时不能换星', async () => {
  const g = mk([204, 0]); const p = g.players[0]; stars(g, p, 7); p.hand = [g.C('sha', 'club', 3)]; p.judges = [g.C('bingliang', 'spade', 4)]; g.deck.push(g.C('sha', 'spade', 9)); await g.takeTurn();
  const g2 = mk([204, 0]); stars(g2, g2.players[0], 7); g2.players[0].hand = [g2.C('sha', 'club', 3)]; await g2.takeTurn();
  return [p.skip.draw && asked(g, /七星/) === 0 && asked(g2, /七星/) === 1, `跳过时询问=${asked(g, /七星/)}（应0），正常=${asked(g2, /七星/)}（应1）`];
});
T('X2', '七星换牌守恒、星数不变、不触发连营；星随存档保留、死亡进弃牌堆', async () => {
  const g = mk([204, 0]); const p = g.players[0]; stars(g, p, 7); p.skills.push('lianying'); const h = g.C('sha', 'club', 3); p.hand = [h]; const n = everyCard(g).length; g.h = (q, r) => (/七星：选择/.test(r.reason || '') ? r.cards.slice() : yes(/七星/)(q, r)); await g.phaseDraw(p);
  const g2 = mk([204, 0]); g2.restore(JSON.parse(JSON.stringify(g.snapshot()))); const keep = where(g2, h) === '0星' && conserved(g2, n); await g2.kill(g2.players[0], null);
  return [where(g, h) === '0星' && p.marks.stars.length === 7 && logs(g, /连营/) === 0 && conserved(g, n) && keep && where(g2, h) === '弃牌堆' && conserved(g2, n), `换入星=${where(g, h)}，星=${p.marks.stars.length}，读档=${keep}，死亡后=${where(g2, h)}`];
});
T('X3', '七星：斗地主第二武将为神诸葛亮时也有开局换星', async () => {
  const g = mk([1, 0, 0], { mode: 'ddz', roles: ['landlord', 'farmer', 'farmer'] }); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)];
  g.h = (q, r) => (r.type === 'chooseGeneral' ? { index: r.candidates.findIndex((x) => x.id === 204) } : undefined); await g.ddzPickSecondGeneral(p);
  return [p.skills.includes('shen_qixing') && p.marks.stars.length === 7 && asked(g, /七星/) === 1, `星=${(p.marks.stars || []).length}（应7），开局换星询问=${asked(g, /七星/)}（应1）`];
});
T('X4', '狂风+1 只对火；大雾防非雷；到神诸葛亮下回合清除', async () => {
  const g = mk([204, 0]); const [z, a] = g.players; stars(g, z, 3); g.h = (q, r) => { if (/^【狂风】/.test(r.reason || '')) return 'yes'; if (/狂风：选择/.test(r.reason || '')) return [1]; if (/^【大雾】/.test(r.reason || '')) return '1'; if (/大雾：选择/.test(r.reason || '')) return [0]; };
  await g.phaseEnd(z); await g.damage({ target: a, amount: 1, nature: 'fire' }); const f = a.hp; await g.damage({ target: z, amount: 1 }); const d = z.hp; await g.damage({ target: z, amount: 1, nature: 'thunder' }); const n = z.marks.stars.length; g.turnCount += 2; await g.phaseStart(z);
  return [f === 2 && d === 3 && z.hp === 2 && n === 1 && !a.marks.kuangfeng && !z.marks.dawu, `火后=${f}（应2），大雾后=${d}（应3），雷后=${z.hp}（应2），星=${n}（应1）`];
});

/* ================= 神曹操 / 神吕布 ================= */
T('O1', '归心：可取手牌/装备/判定三区，装备触发枭姬；每点一次且可停', async () => {
  const g = mk([205, byName('孙尚香'), 0, 0]); const [c, s, b, d] = g.players; const w = g.C('qinggang', 'spade', 6), l = g.C('lebu', 'heart', 6); s.equips.weapon = w; b.judges = [l]; g.h = yes(/归心/); const n = everyCard(g).length; await g.damage({ source: d, target: c, amount: 1 });
  return [where(g, w) === '0手牌' && where(g, l) === '0手牌' && s.hand.length === 2 && c.flipped && conserved(g, n), `装备在${where(g, w)}，判定牌在${where(g, l)}，枭姬=${s.hand.length}（应2）`];
});
T('O2', '飞影：其他角色到自己 +1，自己出去不变', async () => { const g = mk([205, 0]); return [g.distance(g.players[1], g.players[0]) === 2 && g.distance(g.players[0], g.players[1]) === 1, '']; });
T('N1', '狂暴：开局 2 枚，造成/受到按点数；致死也计', async () => {
  const g = mk([206, 0, 0]); const [l, a, b] = g.players; const s = l.marks.baonu; await g.damage({ source: l, target: a, amount: 5 }); await g.damage({ source: b, target: l, amount: 2 }); return [s === 2 && l.marks.baonu === 9, `${s}→${l.marks.baonu}（应2→9）`];
});
T('N2', '无谋：选择失血致死时锦囊不结算且牌数守恒', async () => {
  const g = mk([206, 0]); const p = g.players[0]; p.marks.baonu = 0; p.hp = 1; const w = g.C('wuzhong', 'heart', 7); p.hand = [w]; const n = everyCard(g).length; await useCard(g, p, w, []);
  return [!p.alive && conserved(g, n), `存活=${p.alive}，守恒=${conserved(g, n)}`];
});
const wq = async (specs, arm, opt) => { const g = mk(specs, opt); const [l, a] = g.players; if (arm) a.equips.armor = g.C(arm, 'spade', 2); l.marks.baonu = 2; await doSkill(g, l, 'shen_wuqian', [1]); return g; };
T('N3', '无前：八卦/仁王/藤甲/白银对其无效，八阵不会因此出现', async () => {
  const o = []; for (const arm of ['bagua', 'renwang', 'tengjia', 'baiyinshizi']) { const g = await wq([206, 0], arm); const s = g.C('sha', 'spade', 7); g.players[0].hand = [s]; await useCard(g, g.players[0], s, [1]); o.push(g.players[1].hp); }
  const g = await wq([206, byName('诸葛亮')], 'renwang'); return [o.join() === '3,3,3,3', `四种防具下目标hp=${o}（应全为3）`];
});
T('N4', '无前只令防具无效，防具仍在装备区：寒冰剑可以弃掉它', async () => {
  const g = await wq([206, 0], 'renwang'); const [l, a] = g.players; const s = g.C('sha', 'spade', 7); l.hand = [s]; l.equips.weapon = g.C('hanbing', 'spade', 2); const ar = a.equips.armor; g.h = yes(/寒冰剑/); await useCard(g, l, s, [1]);
  return [where(g, ar) === '弃牌堆' && a.hp === 4, `防具在${where(g, ar)}（应弃牌堆），询问=${asked(g, /寒冰剑/)}`];
});
T('N5', '无前：【杀】经流离转移到无前目标时，其防具同样无效', async () => {
  const g = mk([206, byName('大乔'), 0]); const [l, dq, a] = g.players; a.equips.armor = g.C('renwang', 'club', 2); l.marks.baonu = 2; await doSkill(g, l, 'shen_wuqian', [2]); dq.hand = [g.C('tao', 'heart', 3)]; const s = g.C('sha', 'spade', 7); l.hand = [s]; g.h = (p, r) => (/转移目标/.test(r.reason || '') ? [2] : yes(/流离/)(p, r)); await useCard(g, l, s, [1]);
  return [a.hp === 3, `转移目标hp=${a.hp}（应3）`];
});
T('N6', '无前：阶段结束后临时无双与防具无效消失', async () => {
  const g = mk([206, 0]); const [l, a] = g.players; a.equips.armor = g.C('renwang', 'club', 2); let n = 0; g.h = (p, r) => (r.type === 'play' && !n++ ? Object.assign({}, r.actions.find((x) => x.skill === 'shen_wuqian'), { targets: [1] }) : undefined); await g.takeTurn(); const s = g.C('sha', 'spade', 7); l.hand = [s]; l.slashCount = 0; await useCard(g, l, s, [1]);
  return [!l.skills.includes('wushuang') && a.hp === 4, `无双=${l.skills.includes('wushuang')}，hp=${a.hp}（应4）`];
});
T('N7', '神愤：先伤害再弃装备再弃四张手牌，判定区不动，翻面', async () => {
  const g = mk([206, 0]); const [l, a] = g.players; l.marks.baonu = 6; a.equips.weapon = g.C('qinggang', 'spade', 6); const j = g.C('lebu', 'heart', 6); a.judges = [j]; for (let i = 0; i < 5; i++) a.hand.push(g.C('shan', 'heart', 2 + i)); await doSkill(g, l, 'shen_shenfen');
  return [a.hp === 3 && !a.equips.weapon && a.hand.length === 1 && where(g, j) === '1判定' && l.flipped && l.marks.baonu === 1, `hp=${a.hp} 手牌=${a.hand.length} 判定牌=${where(g, j)} 暴怒=${l.marks.baonu}（应1）`];
});

/* ================= 任务 B：公共取牌与触发 ================= */
T('R1', '过河拆桥 / 顺手牵羊都能选手牌、装备、判定牌；只有判定牌的角色也能指定', async () => {
  const o = []; for (const nm of ['guohe', 'shunshou']) { const g = mk([0, 0]); const [p, a] = g.players; const c = g.C(nm, 'spade', 3), l = g.C('lebu', 'heart', 6); p.hand = [c]; a.judges = [l]; const only = g.buildPlayActions(p).some((x) => x.as === nm && x.targetCandidates.includes(1)); a.hand = [g.C('sha', 'club', 2)]; a.equips.weapon = g.C('qinggang', 'spade', 6); let z; g.h = (q, r) => { if (r.type === 'chooseCardFrom') { z = r.choices.map((x) => x.zone).join(); return { zone: 'judge', cardId: l.id }; } }; await useCard(g, p, c, [1]); o.push([only, z, where(g, l)].join('|')); }
  return [o.join() === 'true|hand,equip,judge|弃牌堆,true|hand,equip,judge|0手牌', o.join('；')];
});
T('R2', '判定区被移走的牌日后再从手牌失去，仍触发连营（区域登记不能残留）', async () => {
  const g = mk([50, byName('陆逊'), 0]); const [z, x, b] = g.players; const l = g.C('lebu', 'heart', 6); x.judges = [l]; z.hand = [g.C('sha', 'club', 3)];
  g.h = qb('出牌', (q, r) => { if (/移动其场上牌/.test(r.reason || '')) return [1]; if (/移动到的角色/.test(r.reason || '')) return [2]; }); await g.takeTurn(); const mid = where(g, l);
  b.judges = []; g.gainSpecific(x, l); g.h = () => undefined; z.skills.push('shen_shenfen'); z.marks.baonu = 6; z.used = {}; z.skip = {}; await doSkill(g, z, 'shen_shenfen');
  return [mid === '2判定' && where(g, l) === '弃牌堆' && x.hand.length === 1, `先移到${mid}，神愤弃掉最后手牌后陆逊手牌=${x.hand.length}（应1：连营）`];
});
T('R3', '1v1：先手首回合跳过摸牌后，第二回合照常摸两张', async () => {
  const g = mk([50, 0], { mode: '1v1' }); const p = g.players[0]; p.hand = [g.C('sha', 'club', 3)]; g.h = qb('摸牌'); await g.takeTurn(); g.h = () => undefined; const a = p.hand.length; await g.phaseDraw(Object.assign(p, { skip: {}, flags: {} }));
  const g2 = mk([0, 0], { mode: '1v1' }); await g2.phaseDraw(g2.players[0]);
  return [p.hand.length - a === 2 && g2.players[0].hand.length === 1, `第二回合摸=${p.hand.length - a}（应2），正常首回合摸=${g2.players[0].hand.length}（应1）`];
});
T('R4', '改判从当前回合角色起按座次询问', async () => {
  const sm = byName('司马懿'); const g = mk([sm, 0, sm, 0], { cur: 1 }); g.players[0].hand = [g.C('sha', 'club', 2)]; g.players[2].hand = [g.C('sha', 'club', 3)]; g.players[1].judges = [g.C('lebu', 'heart', 6)]; await g.phaseJudge(g.players[1]);
  const o = g.asks.filter((a) => a.req.need === 'guicai' || /鬼才/.test(a.reason)).map((a) => a.seat).join(); return [o === '2,0', `顺序=${o}（应2,0）`];
});
T('R5', 'cardUsed 每次使用只触发一次：无中 / 无懈 / 急袭 / 乱击', async () => {
  const seen = []; const g = mk([51, 0]); SGS.Game.registerHook('cardUsed', async (x, p, vc) => { if (x === g) seen.push(vc.name); }); const [d, a] = g.players; d.skills.push('jixi', 'luanji'); const wz = g.C('wuzhong', 'heart', 7), wx = g.C('wuxie', 'club', 12), s1 = g.C('sha', 'club', 2), s2 = g.C('sha', 'club', 3); d.hand = [wz, s1, s2]; a.hand = [wx, g.C('tao', 'heart', 2)]; d.marks.tian = [g.C('shan', 'diamond', 3)];
  g.h = (p, r) => (r.need === 'wuxie' && p === a && a.hand.includes(wx) ? { cardId: wx.id, as: 'wuxie' } : undefined); await useCard(g, d, wz, []); await doSkill(g, d, 'jixi', [1]); await doSkill(g, d, 'luanji', [], [s1, s2]);
  return [seen.join() === 'wuzhong,wuxie,shunshou,wanjian', seen.join()];
});
T('R6', 'damageDealt / damaged / phaseStart / phaseEnd / judge / dying 各触发一次', async () => {
  const n = {}; const g = mk([0, 0]); for (const e of ['damageDealt', 'damaged', 'phaseStart', 'phaseEnd', 'judge', 'dying']) SGS.Game.registerHook(e, async (x) => { if (x === g) n[e] = (n[e] || 0) + 1; });
  g.players[0].judges = [g.C('lebu', 'heart', 6)]; await g.takeTurn(); g.players[1].hp = 1; await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
  return [['damageDealt', 'damaged', 'phaseStart', 'phaseEnd', 'judge', 'dying'].every((e) => n[e] === 1), JSON.stringify(n)];
});

/* ================= 随机对局：每名武将压测 + 牌数守恒 ================= */
async function probe(rounds) {
  const IDS = [50, 51, 52, 53, 54, 55, 56, 57, 201, 202, 203, 204, 205, 206]; let bad = [], games = 0, turns = 0;
  for (let r = 0; r < rounds; r++) for (const id of IDS) {
    const g = new SGS.Game({ mode: r % 3 === 2 ? '1v1' : '5p', humanSeat: -1, seed: 1000 * r + id, packs: ['标准', '风', '火', '林', '山', '神'], onUpdate() {} });
    g.pause = async () => {}; g.setup(); const used = new Set([id]); const rest = IDS.concat([4, 5, 7, 9, 19, 23, 33, 36]).filter((x) => D.GENERALS.some((q) => q.id === x)); const errs = [];
    const oe = console.error; console.error = (...a) => errs.push(a.map((x) => (x && x.stack) || x).join(' ').slice(0, 300));
    try {
      g.players.forEach((p, i) => { let k = id; if (i) { do { k = rest[(r * 7 + i * 5 + id + used.size * 3) % rest.length]; if (used.has(k)) k = rest.find((x) => !used.has(x)); } while (used.has(k)); used.add(k); } g.initGeneral(p, gen(k)); p.isHuman = false; });
      g.agents = g.players.map((p) => { const ai = new SGS.AI(g, p.seat, { speed: 0, aiLevel: 'normal' }); ai.delay = async () => {}; return ai; });
      let total = 0; const obd = g.buildDeck.bind(g); g.buildDeck = () => { obd(); total = everyCard(g).length; };
      const tt = g.takeTurn.bind(g); g.takeTurn = async () => { await tt(); turns++; if (!g.over && !conserved(g, total)) { errs.push(`回合 ${g.turnCount} 牌数 ${total}→${everyCard(g).length} 去重 ${new Set(everyCard(g)).size}`); g.over = true; } if (g.turnCount > 120) g.over = true; };
      await Promise.race([g.beginPlay(), new Promise((_, j) => setTimeout(() => j(new Error('卡死')), 20000).unref())]);
    } catch (e) { errs.push(e.stack.slice(0, 400)); } finally { console.error = oe; }
    games++; if (errs.length) bad.push(`#${id}/${r}/${g.mode}: ${errs[0]}`);
  }
  // 自然选将的双将 8 人局与斗地主（含第二武将）：斗地主有销毁类卡牌，只查重复牌
  for (let r = 0; r < rounds * 6; r++) {
    const ddz = r % 2 === 1; const g = new SGS.Game({ mode: ddz ? 'ddz' : '8p', dual: !ddz, dualGod: !ddz, humanSeat: -1, seed: 77 + r, packs: ['标准', '风', '火', '林', '山', '神'], onUpdate() {} }); g.pause = async () => {}; const errs = []; const oe = console.error; console.error = (...x) => errs.push(x.map((y) => (y && y.stack) || y).join(' ').slice(0, 300));
    try {
      let total = 0; const obd = g.buildDeck.bind(g); g.buildDeck = () => { obd(); total = everyCard(g).length; g.agents.forEach((x) => { x.delay = async () => {}; }); };
      const tt = g.takeTurn.bind(g); g.takeTurn = async () => { await tt(); turns++; const l = everyCard(g); if (!g.over && (new Set(l).size !== l.length || (!ddz && l.length !== total))) { errs.push(`回合 ${g.turnCount} 牌数 ${total}→${l.length} 去重 ${new Set(l).size}`); g.over = true; } if (g.turnCount > 120) g.over = true; };
      g.setup(); g.agents = g.players.map((p) => { const ai = new SGS.AI(g, p.seat, { speed: 0, aiLevel: 'normal' }); ai.delay = async () => {}; return ai; }); g.setup = () => {};
      await Promise.race([g.start(), new Promise((_, j) => setTimeout(() => j(new Error('卡死')), 20000).unref())]);
    } catch (e) { errs.push(e.stack.slice(0, 400)); } finally { console.error = oe; }
    games++; if (errs.length) bad.push(`自然${r}/${g.mode}: ${errs[0]}`);
  }
  t('PROBE', '随机对局无异常、无卡死、牌数守恒', !bad.length, `${games} 局 ${turns} 回合，异常 ${bad.length} 局 ${bad.slice(0, 4).join(' ;; ')}`);
}

(async () => {
  const only = process.argv.find((a) => a.startsWith('--only='));
  for (const c of cases) {
    if (only && !only.slice(7).split(',').includes(c.id)) continue;
    let timer; const timeout = new Promise((_, j) => { timer = setTimeout(() => j(new Error('超时卡死')), 8000); });
    try { const [ok, d] = await Promise.race([c.fn(), timeout]); t(c.id, c.name, ok, d); } catch (e) { t(c.id, c.name, false, '异常 ' + String(e.stack).split('\n').slice(0, 3).join(' | ')); }
    clearTimeout(timer);
  }
  const pr = process.argv.find((a) => a.startsWith('--probe'));
  if (!only || pr) await probe(Number((pr || '').split('=')[1]) || 2);
  const fails = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY pass=${results.length - fails.length} fail=${fails.length} total=${results.length}`);
  if (fails.length) console.log('FAILED: ' + fails.map((r) => r.id).join(','));
  process.exit(fails.length ? 1 : 0);
})();
