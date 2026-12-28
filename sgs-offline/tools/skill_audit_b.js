/* 风火林 24 名武将（id 26～49）技能审计用例。
 * 每条都走真实入口（useVirtualCard / useSkillAction / phaseXxx / damage / dying / askForXxx），不直接调用技能函数。
 * 用法：node tools/skill_audit_b.js [--probe=N]   N 为每名武将的随机对局数（默认 0，只跑用例）
 */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 70000;
const C = (name, suit, rank) => SGS.Game.prototype.makeCard.call(null, name, suit, rank, seq++);
const genOf = (id) => D.GENERALS.find((g) => g.id === id);
// spec：{ id } 用真实武将；{ id, id2 } 双将（走 mergeSecondGeneral）；否则白板角色
function P(spec, seat) {
  const g = spec.id ? genOf(spec.id) : { id: 900 + seat, name: spec.name || '白板' + seat, kingdom: spec.kingdom || '群', gender: spec.gender || 'male', hp: 4, skills: spec.skills || [], pack: 'x' };
  const maxHp = spec.maxHp || g.hp;
  return {
    seat, name: g.name, role: spec.role || 'loyalist', isHuman: false, general: g,
    kingdom: spec.kingdom || g.kingdom, gender: spec.gender || g.gender, hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {}, slashCount: 0, skills: g.skills.slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map(P);
  specs.forEach((s, i) => { if (s.id2) g.mergeSecondGeneral(g.players[i], genOf(s.id2)); });
  g.currentSeat = opt.cur || 0; g.turnCount = 3; g.phase = opt.phase || 'play';
  g.deck = Array.from({ length: 30 }, () => C('sha', 'club', 9)); g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {}; g.emit = () => {}; if (!opt.realWin) g.checkWin = () => {};
  g.asks = []; g.h = () => undefined;
  const dflt = (req) => {
    if (req.type === 'chooseOption') return (req.options.find((o) => o.id === 'no') || req.options[0]).id;
    if (req.type === 'chooseCards') return req.cards.slice(0, req.min || 0);
    if (req.type === 'chooseTargets') return req.candidates.slice(0, req.min || 0);
    if (req.type === 'pickFrom') return req.cards[0].id;
    if (req.type === 'play') return { kind: 'end' };
    if (req.type === 'arrange') return { top: req.cards.slice(), bottom: [] };
    return null;
  };
  g.agents = g.players.map((p) => ({ decide: async (req) => { g.asks.push(req); const r = g.h(p, req); return r === undefined ? dflt(req) : r; } }));
  return g;
}
const results = [];
function t(id, name, cond, detail) { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); }
const asked = (g, re, p) => g.asks.filter((r) => re.test(r.reason || '') && (!p || r.player === p));
const logHas = (g, re) => g.logs.some((l) => re.test(l.text || ''));
const inPile = (g, c) => g.discardPile.filter((x) => x.id === c.id).length;
const yes = (re) => (p, r) => (r.type === 'chooseOption' && re.test(r.reason) ? 'yes' : undefined);
const actsOf = (g, p, k) => g.buildPlayActions(p).filter((a) => a.skill === k || a.as === k);
const use = (g, p, c, as, skill, ts) => g.useVirtualCard(p, [].concat(c), as || c.name, skill || null, ts || [], {});
const skill = (g, p, s, cards, ts) => g.useSkillAction(p, { kind: 'skill', skill: s, cards: (cards || []).map((c) => c.id), targets: (ts || []).map((q) => q.seat) });
const cases = [];
const T = (id, fn) => cases.push([id, fn]);

// ---------------- 26 黄忠 烈弓 ----------------
T('26a', async () => {
  const run = async (hand, hp, phase, cur) => {
    const g = game([{ id: 26, hp }, {}], { phase, cur }); const [p, q] = g.players;
    q.hand = Array.from({ length: hand }, () => C('shan', 'heart', 2)); g.h = yes(/烈弓/);
    await use(g, p, (p.hand = [C('sha', 'spade', 7)])[0], 'sha', null, [q]);
    return asked(g, /烈弓/).length;
  };
  const r = [await run(4, 4), await run(3, 4), await run(1, 4), await run(2, 2)];
  t('26a', '烈弓条件：手牌≥体力 或 ≤攻击范围', r.join() === '1,0,1,1', r.join() + '（应1,0,1,1）');
});
T('26b', async () => { // 借刀在别人回合使用杀，不是「出牌阶段使用」
  const g = game([{}, { id: 26 }, {}]); const [a, p, q] = g.players;
  p.equips.weapon = C('qinggang', 'spade', 6); p.hand = [C('sha', 'spade', 7)]; a.hand = [C('jiedao', 'club', 12)];
  g.h = (pl, r) => (r.need === 'sha' ? { cardId: r.options[0].cardId, as: 'sha' } : undefined);
  await use(g, a, a.hand[0], 'jiedao', null, [p, q]);
  t('26b', '烈弓只在自己出牌阶段触发（借刀不触发）', q.hp === 3 && asked(g, /烈弓/).length === 0, `询问=${asked(g, /烈弓/).length}（应0） 目标体力=${q.hp}`);
});
// ---------------- 27 魏延 狂骨 ----------------
T('27a', async () => {
  const g = game([{ id: 27, hp: 1 }, { hp: 2 }, {}, {}]); const [p, q, r] = g.players;
  await g.damage({ source: p, target: q, amount: 2 }); const near = p.hp;
  await g.damage({ source: p, target: r, amount: 1 });
  t('27a', '狂骨按点回复、击杀也回复、距离2不回复', near === 3 && !q.alive && p.hp === (g.distance(p, r) <= 1 ? 4 : 3), `近=${near}（应3） 末=${p.hp}`);
});
T('27b', async () => {
  const g = game([{}, { id: 27, hp: 1 }]); const [q, p] = g.players; p.flags.noSkills = true;
  await g.damage({ source: p, target: q, amount: 1 });
  t('27b', '狂骨是锁定技，不受「非锁定技失效」影响', p.hp === 2, `体力=${p.hp}（应2）`);
});
// ---------------- 28 夏侯渊 神速 ----------------
T('28a', async () => {
  const g = game([{ id: 28 }, {}, {}]); const [p, q] = g.players; p.judges = [Object.assign(C('lebu', 'heart', 6), {})];
  g.h = (pl, r) => (/神速①/.test(r.reason) ? 'yes' : r.type === 'chooseTargets' ? [2] : undefined);
  await g.phaseJudge(p); await g.phaseDraw(p);
  t('28a', '神速①跳过判定+摸牌，无距离杀，不占次数', p.hand.length === 0 && p.judges.length === 1 && g.players[2].hp === 3 && !p.slashCount && q.hp === 4, `手牌=${p.hand.length} 判定区=${p.judges.length}`);
});
T('28b', async () => { // 「弃置一张装备牌」没有限定装备区
  const g = game([{ id: 28 }, {}]); const [p, q] = g.players; const w = C('qinggang', 'spade', 6); p.hand = [w];
  g.h = (pl, r) => (/神速②/.test(r.reason) && r.type === 'chooseOption' ? 'yes' : r.need === 'discardEquip' ? { cardId: r.options[0].cardId } : undefined);
  await g.phaseDraw(p); await g.phasePlay(p);
  t('28b', '神速②可弃置手牌里的装备牌', inPile(g, w) === 1 && q.hp === 3 && p.skip.play === true, `弃牌堆=${inPile(g, w)} 目标体力=${q.hp}（应3）`);
});
T('28c', async () => { // 装备区的装备：触发失去装备钩子；取消选牌不付代价
  const g = game([{ id: 28, id2: 0 }, {}]); const [p, q] = g.players; p.skills.push('xiaoji'); const w = C('qilin', 'heart', 5); p.equips.weapon = w;
  g.h = (pl, r) => (/神速②/.test(r.reason) && r.type === 'chooseOption' ? 'yes' : r.need === 'discardEquip' ? null : undefined);
  await g.phaseDraw(p); await g.phasePlay(p); const kept = p.equips.weapon === w && !p.skip.play && q.hp === 4;
  p.hand = []; g.h = (pl, r) => (/神速②/.test(r.reason) && r.type === 'chooseOption' ? 'yes' : r.need === 'discardEquip' ? { cardId: w.id } : undefined);
  await g.phaseDraw(p); await g.phasePlay(p);
  t('28c', '神速②取消不付代价；弃装备区触发枭姬、攻击范围回到1', kept && p.hand.length === 4 && g.attackRange(p) === 1, `取消后保留=${kept} 手牌=${p.hand.length}（枭姬2+摸2=4） 范围=${g.attackRange(p)}`);
});
T('28d', async () => { // 首回合跳过/替换摸牌后，-1 不得顺延到第二回合
  const out = [];
  for (const [id, re] of [[28, /神速①/], [40, /双雄/], [47, /再起/]]) {
    const g = game([{ id, hp: 2 }, {}], { mode: '1v1' }); const p = g.players[0];
    g.h = yes(re); await g.phaseJudge(p); await g.phaseDraw(p);
    p.skip = {}; p.flags = {}; p.hand = []; g.h = () => undefined; await g.phaseDraw(p); out.push(p.hand.length);
  }
  const g2 = game([{}, {}], { mode: '1v1' }); await g2.phaseDraw(g2.players[0]); const first = g2.players[0].hand.length;
  t('28d', '1v1 首回合少摸只作用于首回合（神速/双雄/再起）', out.join() === '2,2,2' && first === 1, `第二回合摸牌=${out.join()}（应2,2,2） 普通首回合=${first}（应1）`);
});
// ---------------- 29 曹仁 据守 ----------------
T('29a', async () => {
  const g = game([{ id: 29 }, {}]); const p = g.players[0];
  await g.phaseEnd(p); const no = p.hand.length === 0 && !p.flipped; g.h = yes(/据守/); await g.phaseEnd(p);
  const ok = p.hand.length === 3 && p.flipped; const tc = g.turnCount; await g.takeTurn();
  t('29a', '据守可不发动；摸3翻面；下回合跳过并翻回', no && ok && !p.flipped && g.turnCount === tc && p.hand.length === 3, `不发动=${no} 发动=${ok} 翻回=${!p.flipped}`);
});
// ---------------- 30 小乔 红颜（天香代价由主会话修，只查去向） ----------------
T('30a', async () => {
  const g = game([{ id: 30 }, {}, {}]); const [p, a, b] = g.players; const s = C('sha', 'spade', 3); p.hand = [s];
  g.h = (pl, r) => (/是否发动【天香】/.test(r.reason) ? 'yes' : r.type === 'chooseTargets' ? [2] : /^天香：令/.test(r.reason) ? '2' : undefined);
  await g.damage({ source: a, target: p, amount: 2 });
  t('30a', '天香：黑桃手牌可作红桃代价；防止伤害；②失去体力并获得弃牌', p.hp === 3 && b.hp === 3 && b.hand.includes(s) && !inPile(g, s), `小乔=${p.hp} 目标=${b.hp} 获得=${b.hand.includes(s)}`);
});
T('30b', async () => { // 天香只能用手牌
  const g = game([{ id: 30 }, {}]); const [p, a] = g.players; p.equips.armor = C('renwang', 'heart', 2);
  await g.damage({ source: a, target: p, amount: 1 });
  t('30b', '天香不能用装备区红桃牌', asked(g, /天香/).length === 0 && p.hp === 2, `询问=${asked(g, /天香/).length}`);
});
T('30c', async () => { // 红颜 × 转化技：黑桃视为红桃
  const mk = (id2) => { const g = game([{ id: 30, id2 }, {}, {}]); g.players[1].hand = [C('sha', 'club', 2)]; g.players[0].hand = [C('jiu', 'spade', 3)]; return g; };
  const k = mk(37); const kan = k.canPlayWuxie(k.players[0]); await k.askWuxie(k.players[0], { name: 'juedou', type: 'trick' }, k.players[1], false);
  const kanAsk = asked(k, /无懈可击/).reduce((n, r) => n + r.options.length, 0);
  const huo = actsOf(k, k.players[0], 'huoji').length;
  const s = mk(40); s.players[0].flags.shuangxiongColor = 'red'; const sx = actsOf(s, s.players[0], 'shuangxiong').length;
  const j = mk(45); const jc = actsOf(j, j.players[0], 'jiuchi').length;
  t('30c', '红颜：黑桃不能看破/酒池，可火计；双雄判红时不能当决斗', !kan && !kanAsk && huo === 1 && sx === 0 && jc === 0, `看破=${kan}/${kanAsk} 火计=${huo} 双雄=${sx} 酒池=${jc}`);
});
T('30d', async () => { // 红颜 × 乱击：黑桃+红桃视为同花色
  const g = game([{ id: 30, id2: 41 }, {}]); const [p, q] = g.players; const a = C('sha', 'spade', 3), b = C('tao', 'heart', 4); p.hand = [a, b];
  const act = actsOf(g, p, 'luanji').length; await skill(g, p, 'luanji', [a, b]);
  t('30d', '红颜：黑桃+红桃可乱击', act === 1 && q.hp === 3, `入口=${act} 目标体力=${q.hp}（应3）`);
});
T('30e', async () => { // 红颜 × 蛊惑：黑桃真牌被质疑，按红桃仍结算
  const g = game([{ id: 30, id2: 33 }, {}]); const [p, q] = g.players; const w = C('wuzhong', 'spade', 7); p.hand = [w];
  g.h = (pl, r) => (/声明一张牌/.test(r.reason) ? 'wuzhong' : /是否质疑/.test(r.reason) ? 'yes' : undefined);
  await skill(g, p, 'guhuo', [w]);
  t('30e', '红颜：蛊惑黑桃真牌被质疑仍结算', p.hand.length === 2 && q.hp === 3, `手牌=${p.hand.length}（应2） 质疑者=${q.hp}`);
});
// ---------------- 31 周泰 不屈 ----------------
T('31a', async () => {
  const g = game([{ id: 31, hp: 1 }, {}]); const [p, q] = g.players;
  g.deck.push(C('sha', 'spade', 5)); g.deck.push(C('sha', 'heart', 3));
  await g.damage({ source: q, target: p, amount: 1 }); const a = p.alive && p.marks.buqu.length === 1;
  await g.damage({ source: q, target: p, amount: 1 }); const b = p.alive && p.marks.buqu.length === 2;
  g.deck.push(C('tao', 'club', 5)); await g.damage({ source: q, target: p, amount: 1 });
  const dead = !p.alive && inPile(g, { id: 0 }) === 0 && p.marks.buqu.length === 0;
  t('31a', '不屈：不同点数不死、重复点数濒死阵亡，牌进弃牌堆', a && b && dead && g.discardPile.length === 3, `一=${a} 二=${b} 阵亡=${!p.alive} 弃牌堆=${g.discardPile.length}（应3）`);
});
T('31b', async () => {
  const g = game([{ id: 31, hp: 1 }, {}]); const [p, q] = g.players;
  await g.damage({ source: q, target: p, amount: 1 }); const kept = p.marks.buqu.length, kid = p.marks.buqu[0].id;
  const snap = JSON.parse(JSON.stringify(g.snapshot())); await g.recover(p, 1, p);
  const g2 = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, onUpdate() {} }); g2.restore(snap);
  t('31b', '不屈牌：读档保持；回复到 1 点体力时全部移去', p.hp === 1 && kept === 1 && !p.marks.buqu.length && g2.players[0].marks.buqu[0].id === kid, `体力=${p.hp} 不屈牌=${kept} 读档=${g2.players[0].marks.buqu.length}`);
});
// ---------------- 32 张角 雷击 / 鬼道 / 黄天 ----------------
T('32a', async () => { // 使用闪、打出闪、八卦阵、蛊惑闪都触发一次
  const n = [];
  { const g = game([{}, { id: 32 }]); const [a, p] = g.players; p.hand = [C('shan', 'heart', 2)]; const s = C('sha', 'spade', 7); a.hand = [s];
    g.h = (pl, r) => (r.need === 'shan' ? { cardId: r.options[0].cardId, as: 'shan' } : /雷击】/.test(r.reason) ? 'yes' : undefined);
    g.deck.push(C('sha', 'spade', 4)); await use(g, a, s, 'sha', null, [p]); n.push(asked(g, /【雷击】/).length, a.hp); }
  { const g = game([{}, { id: 32 }]); const [a, p] = g.players; p.equips.armor = C('bagua', 'spade', 2); const s = C('sha', 'club', 7); a.hand = [s];
    g.h = (pl, r) => (/八卦阵/.test(r.reason) ? 'yes' : undefined); g.deck.push(C('tao', 'heart', 4)); await use(g, a, s, 'sha', null, [p]); n.push(asked(g, /【雷击】/).length); }
  t('32a', '雷击：闪/八卦各触发一次，黑桃2点雷伤', n.join() === '1,2,1', n.join() + '（应1,2,1）');
});
T('32b', async () => { // 鬼道「替换」：张角获得原判定牌；鬼才「代替」：原判定牌进弃牌堆
  const g = game([{}, { id: 32 }]); const [a, p] = g.players; const eq = C('bagua', 'spade', 2), top = C('tao', 'heart', 5); p.equips.armor = eq; g.deck.push(top);
  g.h = (pl, r) => (r.need === 'guidao' ? { cardId: eq.id } : undefined);
  const j = await g.judge(a, '乐不思蜀');
  t('32b', '鬼道可用装备区黑牌，替换后获得原判定牌', j.card.id === eq.id && p.hand.includes(top) && !inPile(g, top) && inPile(g, eq) === 1 && !p.equips.armor, `判定=${j.card.name} 获得原判定牌=${p.hand.includes(top)}（应true） 弃牌堆原牌=${inPile(g, top)}`);
});
T('32c', async () => { // 改判从当前回合角色起按座次
  const g = game([{ id: 32 }, {}, { name: '司马', skills: ['guicai'] }], { cur: 1 }); g.players[0].hand = [C('sha', 'club', 3)]; g.players[2].hand = [C('sha', 'club', 4)];
  await g.judge(g.players[1], '乐不思蜀');
  const o = g.asks.map((r) => r.player.seat).join();
  t('32c', '改判次序从当前回合角色开始', o === '2,0', `次序=${o}（应2,0）`);
});
T('32d', async () => { // 双将 鬼才+鬼道
  const g = game([{}, { id: 32 }]); const p = g.players[1]; p.skills.push('guicai'); p.hand = [C('tao', 'heart', 3), C('sha', 'club', 4)];
  g.h = (pl, r) => (r.need === 'guidao' ? { cardId: r.options[0].cardId } : null);
  const j = await g.judge(g.players[0], '闪电');
  t('32d', '鬼才放弃后仍可鬼道，战报写鬼道', j.card.rank === 4 && logHas(g, /发动【鬼道】/) && !logHas(g, /发动【鬼才】/), `判定点数=${j.card.rank} 鬼道战报=${logHas(g, /发动【鬼道】/)}`);
});
T('32e', async () => {
  const g = game([{}, { id: 32, role: 'lord' }, { kingdom: '魏' }]); const [a, p, w] = g.players; const s = C('shan', 'diamond', 2), eq = C('shandian', 'spade', 1); a.hand = [s, eq]; w.hand = [C('shan', 'heart', 2)];
  const n1 = actsOf(g, a, 'huangtian').length; await skill(g, a, 'huangtian', [s]); const n2 = actsOf(g, a, 'huangtian').length;
  t('32e', '黄天：群势力限一次、给闪/闪电，魏势力无入口', n1 === 1 && n2 === 0 && p.hand.includes(s) && actsOf(g, w, 'huangtian').length === 0, `${n1},${n2} 获得=${p.hand.includes(s)}`);
});
// ---------------- 33 于吉 蛊惑 ----------------
T('33a', async () => {
  const run = async (real, suit, doubt) => {
    const g = game([{ id: 33 }, {}]); const [p, q] = g.players; const c = C(real, suit, 7); p.hand = [c];
    g.h = (pl, r) => (/声明一张牌/.test(r.reason) ? 'juedou' : /是否质疑/.test(r.reason) ? (doubt ? 'yes' : 'no') : undefined);
    await skill(g, p, 'guhuo', [c]); return [q.hp, q.hand.length, inPile(g, c)].join('/');
  };
  const r = [await run('sha', 'spade', false), await run('sha', 'spade', true), await run('juedou', 'spade', true), await run('juedou', 'heart', true)];
  t('33a', '蛊惑：无人质疑/假/真/真红桃', r.join() === '3/0/1,4/1/1,3/0/1,2/0/1', r.join());
});
T('33b', async () => { // 濒死时可蛊惑【桃】
  const g = game([{}, { id: 33, hp: 1 }]); const [q, p] = g.players; const c = C('sha', 'spade', 7); p.hand = [c];
  g.h = (pl, r) => (r.need === 'tao' ? { cardId: r.options[0].cardId, as: 'tao', skill: r.options[0].skill } : undefined);
  await g.damage({ source: q, target: p, amount: 1 });
  t('33b', '蛊惑：濒死可声明【桃】自救', p.alive && p.hp === 1 && inPile(g, c) === 1, `存活=${p.alive} 体力=${p.hp}（应1）`);
});
T('33d', async () => { // 响应：蛊惑【闪】【杀】，丈八/青龙不重复
  const g = game([{}, { id: 33 }]); const [a, p] = g.players; const s = C('sha', 'spade', 7), h = C('tao', 'heart', 3); a.hand = [s]; p.hand = [h];
  g.h = (pl, r) => (r.need === 'shan' ? { cardId: r.options[0].cardId, as: 'shan', skill: 'guhuo' } : undefined);
  await use(g, a, s, 'sha', null, [p]);
  t('33d', '蛊惑：响应【闪】生效，手牌只进弃牌堆一次', p.hp === 3 && inPile(g, h) === 1, `体力=${p.hp} 弃牌堆=${inPile(g, h)}`);
});
// ---------------- 34 典韦 强袭 ----------------
T('34a', async () => {
  const g = game([{ id: 34 }, {}]); const [p, q] = g.players; const w = C('zhangba', 'spade', 12); p.hand = [w, C('sha', 'club', 3)];
  g.h = (pl, r) => (/强袭/.test(r.reason) && r.options ? (r.options.some((o) => o.id === 'weapon') ? 'weapon' : 'hp') : undefined);
  await skill(g, p, 'qiangxi', [], [q]);
  t('34a', '强袭：可弃置手牌里的武器牌', p.hp === 4 && inPile(g, w) === 1 && q.hp === 3, `典韦=${p.hp}（应4） 武器弃置=${inPile(g, w)} 目标=${q.hp}`);
});
T('34b', async () => {
  const g = game([{ id: 34 }, {}]); const [p, q] = g.players; p.skills.push('xiaoji'); p.equips.weapon = C('zhangba', 'spade', 12);
  g.h = (pl, r) => (/强袭/.test(r.reason) && r.options ? 'weapon' : undefined);
  await skill(g, p, 'qiangxi', [], [q]);
  t('34b', '强袭：弃装备区武器触发失去装备，范围更新，限一次', p.hand.length === 2 && g.attackRange(p) === 1 && q.hp === 3 && actsOf(g, p, 'qiangxi').length === 0, `枭姬摸=${p.hand.length} 范围=${g.attackRange(p)}`);
});
T('34c', async () => {
  const g = game([{ id: 34, hp: 1 }, {}]); const [p, q] = g.players; await skill(g, p, 'qiangxi', [], [q]);
  t('34c', '强袭：失去体力致死则不造成伤害', !p.alive && q.hp === 4, `存活=${p.alive} 目标=${q.hp}`);
});
// ---------------- 35 荀彧 驱虎 / 节命 ----------------
T('35a', async () => {
  const run = async (mine, his) => {
    const g = game([{ id: 35 }, {}, {}, {}]); const [p, q] = g.players; p.hand = [C('sha', 'club', mine)]; q.hand = [C('sha', 'club', his)]; p.equips.weapon = C('qinggang', 'spade', 6);
    g.h = (pl, r) => (/选择被伤害/.test(r.reason) ? [2] : undefined); await skill(g, p, 'quhu', [], [q]);
    return [p.hp, g.players[2].hp, (asked(g, /选择被伤害/)[0] || { candidates: [] }).candidates.join('')].join('/');
  };
  const r = [await run(9, 5), await run(5, 5)];
  t('35a', '驱虎：赢→选其攻击范围内角色；平→自己受伤；代价为双方手牌', r.join() === '3/3/02,2/4/', r.join());
});
T('35b', async () => {
  const g = game([{ id: 35 }, {}]); const [p, q] = g.players; q.maxHp = 7;
  g.h = (pl, r) => (/是否令一名角色将手牌/.test(r.reason) ? 'yes' : /节命：选择/.test(r.reason) ? [asked(g, /节命：选择/).length - 1] : undefined);
  await g.damage({ source: null, target: p, amount: 2 });
  t('35b', '节命：按点触发、可无来源、补至上限且至多5', p.hand.length === 3 && q.hand.length === 5, `${p.hand.length},${q.hand.length}（应3,5）`);
});
// ---------------- 36 庞统 连环 / 涅槃 ----------------
T('36a', async () => {
  const g = game([{ id: 36 }, {}, { id: 48 }]); const [p, q, w] = g.players; const c = C('sha', 'club', 5), e = C('zhuge' in D.CARDS ? 'zhuge' : 'zhugeliannu', 'club', 1), c2 = C('sha', 'club', 6); p.hand = [c, c2]; p.equips.weapon = e;
  const a = actsOf(g, p, 'lianhuan'); await use(g, p, c, 'tiesuo', 'lianhuan', []); const re = p.hand.length; await use(g, p, c2, 'tiesuo', 'lianhuan', [q]);
  t('36a', '连环：只限手牌；可重铸/使用；不能指定帷幕', a.length === 2 && re === 2 && q.chained && !a[0].targetCandidates.includes(w.seat), `入口=${a.length}（应2） 重铸后手牌=${re} 横置=${q.chained}`);
});
T('36b', async () => {
  const g = game([{ id: 36, hp: 1 }, {}]); const [p, q] = g.players; const h = C('sha', 'club', 5), e = C('qinggang', 'spade', 6), j = C('lebu', 'heart', 6);
  p.hand = [h]; p.equips.weapon = e; p.judges = [j]; p.flipped = p.chained = true;
  await g.damage({ source: q, target: p, amount: 1 }); const dead = !p.alive;
  const g2 = game([{ id: 36, hp: 1 }, {}]); const p2 = g2.players[0]; p2.hand = [h]; p2.equips.weapon = e; p2.judges = [j]; p2.flipped = p2.chained = true; g2.h = yes(/涅槃/);
  await g2.damage({ source: g2.players[1], target: p2, amount: 1 });
  t('36b', '涅槃：可不发动；弃手牌+装备+判定区，复原，摸3，回复至3，限定', dead && p2.hp === 3 && p2.hand.length === 3 && !p2.judges.length && !p2.flipped && !p2.chained && [h, e, j].every((c) => inPile(g2, c) === 1) && p2.once.niepan, `体力=${p2.hp} 手牌=${p2.hand.length}`);
});
T('36c', async () => { // 非锁定技失效时不能涅槃、行殇、看破、雷击
  const g = game([{}, { id: 36, hp: 1 }]); g.h = yes(/涅槃/); g.players[1].flags.noSkills = true; await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
  const k = game([{}, { id: 37 }]); k.players[1].flags.noSkills = true; k.players[1].hand = [C('sha', 'spade', 3)]; await k.askWuxie(k.players[1], { name: 'juedou', type: 'trick' }, k.players[1], false);
  const kn = k.asks.reduce((n, r) => n + r.options.length, 0);
  const l = game([{}, { id: 32 }]); const p = l.players[1]; p.flags.noSkills = true; p.hand = [C('shan', 'heart', 2)]; await l.commitResponse(p, { cardId: p.hand[0].id, as: 'shan' });
  t('36c', '「非锁定技失效」对涅槃/看破/雷击有效', !g.players[1].alive && kn === 0 && asked(l, /雷击/).length === 0, `涅槃后存活=${g.players[1].alive} 看破选项=${kn} 雷击询问=${asked(l, /雷击/).length}`);
});
// ---------------- 37 卧龙 八阵 / 火计 / 看破 ----------------
T('37a', async () => {
  const run = async (armor, qinggang) => { const g = game([{}, { id: 37 }]); const [a, p] = g.players; if (armor) p.equips.armor = C('baiyinshizi', 'club', 1); if (qinggang) a.equips.weapon = C('qinggang', 'spade', 6);
    const s = C('sha', 'spade', 7); a.hand = [s]; g.deck.push(C('tao', 'heart', 3)); g.h = yes(/八卦阵/); await use(g, a, s, 'sha', null, [p]); return p.hp; };
  const r = [await run(), await run(true), await run(false, true)];
  t('37a', '八阵：无防具生效；有防具/青釭剑不生效', r.join() === '3,2,2', r.join() + '（应3,2,2）');
});
T('37b', async () => {
  const g = game([{ id: 37 }, {}]); const [p, q] = g.players; p.hand = [C('tao', 'heart', 3), C('sha', 'club', 3)]; q.hand = [C('sha', 'club', 2)]; p.equips.weapon = C('qilin', 'heart', 5); p.equips.offhorse = C('chitu', 'heart', 5);
  const huo = actsOf(g, p, 'huoji').length; p.equips.armor = C('tengjia', 'spade', 2); p.hand = [];
  await g.askWuxie(p, { name: 'juedou', type: 'trick' }, p, false); const k = g.asks.reduce((n, r) => n + r.options.length, 0);
  t('37b', '火计/看破只限手牌', huo === 1 && k === 0, `火计入口=${huo}（应1） 看破装备选项=${k}（应0）`);
});
// ---------------- 38 太史慈 天义 ----------------
T('38a', async () => {
  const mk = async (mine, his) => { const g = game([{ id: 38 }, {}, {}, {}, {}]); const [p, q] = g.players; p.hand = [C('sha', 'club', mine), C('sha', 'club', 2), C('sha', 'club', 3)]; q.hand = [C('sha', 'club', his)]; await skill(g, p, 'tianyi', [], [q]); return g; };
  const w = await mk(9, 5), l = await mk(5, 5); const a = actsOf(w, w.players[0], 'sha')[0]; const p = w.players[0];
  const lose = actsOf(l, l.players[0], 'sha').length; p.slashCount = 1; const second = w.canUseSlash(p); p.slashCount = 2;
  p.equips.weapon = C('zhangba', 'spade', 12); p.slashCount = 0; const zb = actsOf(w, p, 'zhangba')[0];
  t('38a', '天义：赢→次数+1/无距离/多一目标；没赢→不能用杀', a.maxTargets === 2 && a.targetCandidates.length === 4 && second && lose === 0, `目标上限=${a.maxTargets} 候选=${a.targetCandidates.length} 输后杀=${lose}`);
  t('38b', '天义：丈八蛇矛的【杀】同样多一目标', zb && zb.maxTargets === 2, `丈八目标上限=${zb && zb.maxTargets}（应2）`);
});
// ---------------- 39 庞德 猛进 ----------------
T('39a', async () => {
  const run = async (ans, zone, judgeOnly) => { const g = game([{ id: 39 }, {}]); const [p, q] = g.players; const s = C('sha', 'spade', 7); p.hand = [s]; const sh = C('shan', 'heart', 2), x = C('tao', 'heart', 4), e = C('chitu', 'heart', 5); q.hand = judgeOnly ? [sh] : [sh, x]; if (!judgeOnly) q.equips.offhorse = e; q.judges = [C('lebu', 'heart', 6)];
    g.h = (pl, r) => (r.need === 'shan' ? { cardId: sh.id, as: 'shan' } : /猛进】/.test(r.reason) ? ans : r.type === 'chooseCardFrom' ? { zone, slot: 'offhorse', index: 0 } : undefined);
    await use(g, p, s, 'sha', null, [q]); const zs = (g.asks.find((r) => r.type === 'chooseCardFrom') || { choices: [] }).choices.map((c) => c.zone); return [q.hand.length, Object.values(q.equips).filter(Boolean).length, q.judges.length, zs.join('+'), asked(g, /猛进】/).length].join('/'); };
  const r = [await run('no'), await run('yes', 'hand'), await run('yes', 'equip'), await run('yes', 'hand', true)];
  t('39a', '猛进：可不发动；可弃手牌/装备；只有判定牌时不询问', r.join() === '1/1/1//1,0/1/1/hand+equip/1,1/0/1/hand+equip/1,0/0/1//0', r.join());
});
// ---------------- 40 颜良文丑 双雄 ----------------
T('40a', async () => {
  const g = game([{ id: 40 }, {}]); const p = g.players[0]; const top = C('tao', 'heart', 5); g.deck.push(top); g.h = yes(/双雄/);
  await g.phaseDraw(p); const got = p.hand.length === 1 && p.hand[0] === top && !inPile(g, top);
  p.hand.push(C('sha', 'club', 3)); p.equips.weapon = C('qinggang', 'spade', 6); const a = actsOf(g, p, 'shuangxiong').length;
  g.h = () => undefined; await g.takeTurn(); const after = actsOf(g, p, 'shuangxiong').length;
  t('40a', '双雄：获得判定牌；异色手牌当决斗（装备不行）；下回合清除', got && a === 1 && after === 0, `获得=${got} 入口=${a}（应1） 下回合=${after}`);
});
// ---------------- 41 袁绍 乱击 / 血裔 ----------------
T('41a', async () => {
  const g = game([{ id: 41, role: 'lord' }, {}, { kingdom: '魏' }, { id: 48 }]); const [p, a, b, w] = g.players; const x = C('sha', 'spade', 3), y = C('shan', 'spade', 4); p.hand = [x, y];
  p.equips.weapon = C('qinggang', 'spade', 6); await skill(g, p, 'luanji', [x, y]);
  const ok = a.hp === 3 && b.hp === 3 && w.hp === 3 && inPile(g, x) === 1;
  p.hp = 4; p.hand = Array.from({ length: 12 }, () => C('sha', 'club', 3)); await g.phaseDiscard(p);
  t('41a', '乱击：两张同花手牌当万箭（黑色对帷幕无效）；血裔上限+2/群', ok && p.hand.length === 8, `万箭=${ok} 留牌=${p.hand.length}（应8）`);
});
// ---------------- 42 徐晃 断粮 / 截辎 ----------------
T('42a', async () => {
  const g = game([{ id: 42 }, {}, {}, {}, {}]); const [p, , far] = g.players; p.skills.push('xiaoji'); const e = C('qinggang', 'spade', 6); p.equips.weapon = e; p.hand = [C('sha', 'club', 3), C('guohe', 'spade', 3), C('tao', 'heart', 3)];
  const a = actsOf(g, p, 'duanliang'); const farNo = !a[0].targetCandidates.includes(2); far.hand = [1, 2, 3, 4].map(() => C('sha', 'club', 3)); const farYes = actsOf(g, p, 'duanliang')[0].targetCandidates.includes(2);
  await use(g, p, e, 'bingliang', 'duanliang', [far]); const jc = far.judges[0];
  t('42a', '断粮：黑色基本/装备（含装备区），锦囊不行；装备离区触发失去', a.length === 2 && farNo && farYes && jc && jc.name === 'bingliang' && !p.equips.weapon && p.hand.length === 5 && g.attackRange(p) === 1, `素材=${a.length}（应2） 远=${farNo}/${farYes} 枭姬后手牌=${p.hand.length}`);
  g.currentSeat = 2; await g.phaseJudge(far); await g.phaseDraw(far); // 牌堆顶梅花：判定失效
  const h1 = p.hand.length; far.skip.draw = true; await g.phaseDraw(far); const h2 = p.hand.length; p.skip.draw = true; await g.phaseDraw(p);
  t('42b', '截辎：他人跳过摸牌才摸1，自己跳过不摸；兵粮离区还原实体牌', h1 === 5 && h2 === 6 && p.hand.length === 6 && inPile(g, e) === 1, `${h1},${h2},${p.hand.length}（应5,6,6） 实体=${inPile(g, e)}`);
});
// ---------------- 43 曹丕 行殇 / 放逐 / 颂威 ----------------
T('43a', async () => {
  const run = async (ans) => { const g = game([{ id: 43 }, { role: 'rebel', hp: 1 }, {}]); const [p, q, k] = g.players; const h = C('sha', 'club', 3), e = C('qinggang', 'spade', 6), j = C('lebu', 'heart', 6), b = C('sha', 'club', 13); q.hand = [h]; q.equips.weapon = e; q.judges = [j]; q.marks.buqu = [b];
    g.h = yes(ans); await g.damage({ source: k, target: q, amount: 1 }); return [p.hand.length, [h, e, j, b].map((c) => inPile(g, c)).join(''), k.hand.length].join('/'); };
  const r = [await run(/行殇/), await run(/无/)];
  t('43a', '行殇：获得手牌+装备，判定区/武将牌上的牌进弃牌堆；可放弃；奖励照发', r.join() === '2/0011/3,0/1111/3', r.join());
});
T('43b', async () => {
  const g = game([{ id: 43 }, {}]); const [p, q] = g.players; q.flipped = true; g.h = yes(/放逐】/);
  await g.damage({ source: null, target: p, amount: 2 });
  t('43b', '放逐：一次伤害只触发一次，摸已损体力张并翻面', q.hand.length === 2 && !q.flipped, `摸=${q.hand.length}（应2） 翻回=${!q.flipped}`);
});
T('43c', async () => {
  const g = game([{ id: 43, role: 'lord' }, { kingdom: '魏' }, { kingdom: '蜀' }]); const [p, w, s] = g.players; g.h = yes(/颂威/);
  await g.judge(w, '乐不思蜀'); await g.judge(s, '乐不思蜀'); await g.judge(p, '乐不思蜀'); g.deck.push(C('tao', 'heart', 3)); await g.judge(w, '乐不思蜀');
  t('43c', '颂威：只对其他魏势力黑色判定，由判定者决定', p.hand.length === 1 && asked(g, /颂威/).every((r) => r.player === w), `曹丕手牌=${p.hand.length}（应1）`);
});
// ---------------- 44 孙坚 英魂 ----------------
T('44a', async () => {
  const g = game([{ id: 44, hp: 2 }, {}]); const [p, q] = g.players; const e = C('qinggang', 'spade', 6); q.equips.weapon = e; q.skills.push('xiaoji'); let pool = [];
  g.h = (pl, r) => { if (/【英魂】：已损/.test(r.reason)) return 'yes'; if (/【英魂】：令/.test(r.reason)) return 'draw'; if (/弃置/.test(r.reason) && r.type === 'chooseCards') { pool = r.cards; return r.cards.includes(e) ? [e] : [r.cards[0]]; } };
  await g.phaseStart(p);
  t('44a', '英魂：弃置一张牌可选装备区，并触发失去装备', pool.includes(e) && !q.equips.weapon && inPile(g, e) === 1 && q.hand.length === 4, `可选装备=${pool.includes(e)}（应true） 目标手牌=${q.hand.length}（应4）`);
});
T('44b', async () => {
  const g = game([{ id: 44, hp: 1 }, {}]); const [p, q] = g.players; q.equips.weapon = C('qinggang', 'spade', 6); q.equips.armor = C('bagua', 'spade', 2);
  g.h = (pl, r) => (/【英魂】：已损/.test(r.reason) ? 'yes' : /【英魂】：令/.test(r.reason) ? 'discard' : undefined); await g.phaseStart(p);
  const left = g.ownCardsOf(q).length; const g2 = game([{ id: 44 }, {}]); await g2.phaseStart(g2.players[0]);
  t('44b', '英魂：摸1弃X 计入装备区；未受伤不询问', left === 0 && asked(g2, /英魂/).length === 0, `剩余=${left}（1+2-3 应0）`);
});
// ---------------- 45 董卓 ----------------
T('45a', async () => {
  const g = game([{ id: 45 }, {}]); const [p] = g.players; p.hand = [C('sha', 'spade', 3), C('sha', 'club', 3)]; p.equips.weapon = C('qinggang', 'spade', 6);
  const n = actsOf(g, p, 'jiuchi').length; await use(g, p, p.hand[0], 'jiu', 'jiuchi', []); const again = actsOf(g, p, 'jiuchi').length;
  t('45a', '酒池：只限黑桃手牌，每回合一次', n === 1 && p.drank === 1 && again === 0, `入口=${n} 再次=${again}`);
});
T('45b', async () => {
  const g = game([{}, { id: 45, hp: 1 }]); const [q, p] = g.players; const s = C('sha', 'spade', 3); p.hand = [s, C('sha', 'club', 3)];
  g.h = (pl, r) => (r.need === 'tao' ? { cardId: r.options[0].cardId, as: 'tao', skill: r.options[0].skill } : undefined);
  await g.damage({ source: q, target: p, amount: 1 }); const opt = (asked(g, /濒死/)[0] || { options: [] }).options.length;
  t('45b', '酒池：濒死时黑桃手牌当【酒】自救', p.alive && p.hp === 1 && opt === 1 && inPile(g, s) === 1, `存活=${p.alive} 选项=${opt}（应1）`);
});
T('45c', async () => {
  const run = async (src, tgt, n) => { const g = game([src, tgt]); const [a, b] = g.players; const s = C('sha', 'spade', 7); a.hand = [s]; b.hand = Array.from({ length: n }, () => C('shan', 'heart', 2)); const h0 = b.hp;
    g.h = (pl, r) => (r.need === 'shan' ? { cardId: r.options[0].cardId, as: 'shan' } : undefined); await use(g, a, s, 'sha', null, [b]); return h0 - b.hp + '/' + b.hand.length; };
  const f = { gender: 'female' }; const r = [await run({ id: 45 }, f, 1), await run({ id: 45 }, f, 2), await run(f, { id: 45 }, 1), await run({ id: 45 }, {}, 1)];
  t('45c', '肉林：男董卓与女性互杀需两闪', r.join() === '1/0,0/0,1/0,0/0', r.join());
});
T('45d', async () => {
  const g = game([{ id: 45, hp: 5 }, { hp: 3 }]); const [p, q] = g.players; await g.phaseEnd(p); const a = [p.hp, p.maxHp].join('/'); g.h = yes(/崩坏/); await g.phaseEnd(p); const b = [p.hp, p.maxHp].join('/'); p.hp = 3; await g.phaseEnd(p);
  t('45d', '崩坏：非最小体力时二选一；并列最小不触发', a === '4/8' && b === '4/7' && p.hp === 3 && p.maxHp === 7 && q.alive, `${a} ${b} ${p.hp}/${p.maxHp}`);
});
T('45e', async () => {
  const g = game([{ id: 45, role: 'lord', hp: 4 }, {}, { kingdom: '魏' }]); const [p, q, w] = g.players; g.h = yes(/暴虐/); g.deck.push(C('sha', 'spade', 5));
  await g.damage({ source: q, target: w, amount: 2 }); const one = p.hp; await g.damage({ source: w, target: q, amount: 1 }); await g.damage({ source: p, target: q, amount: 1 });
  t('45e', '暴虐：其他群势力造成伤害后判定一次，黑桃回1', one === 5 && asked(g, /暴虐/).length === 1, `体力=${one} 询问=${asked(g, /暴虐/).length}`);
});
// ---------------- 46 祝融 巨象 / 烈刃 ----------------
T('46a', async () => {
  const g = game([{}, { id: 46 }, {}]); const [a, p, c] = g.players; const n = C('nanman', 'spade', 7), wx = C('wuxie', 'club', 12); a.hand = [n]; c.hand = [wx]; await use(g, a, n, 'nanman', null, []);
  const w = asked(g, /对 祝融 即将生效/).length;
  t('46a', '巨象：无效且结算后获得；免疫者不询问无懈', p.hp === 4 && c.hp === 3 && p.hand.includes(n) && !inPile(g, n) && w === 0, `获得=${p.hand.includes(n)} 对祝融询问无懈=${w}（应0）`);
});
T('46d', async () => { // 左慈化身等出现两个巨象：实体牌不能复制
  const g = game([{}, { id: 46 }, { skills: ['juxiang'] }]); const [a, p, c] = g.players; const n = C('nanman', 'spade', 7); a.hand = [n]; await use(g, a, n, 'nanman', null, []);
  const k = [p, c].filter((q) => q.hand.includes(n)).length;
  t('46d', '巨象：两名持有者时只有一人获得', k === 1 && p.hand.includes(n), `获得人数=${k}（应1）`);
});
T('46b', async () => {
  const mk = async (ans, id, setup) => { const g = game([{ id: 46 }, { id }, {}]); const [p, q] = g.players; const s = C('sha', 'club', 7), x = C('sha', 'club', 13), y = C('tao', 'heart', 2), e = C('chitu', 'heart', 5); p.hand = [s, x]; q.hand = [y]; q.equips.offhorse = e; if (setup) setup(g, p, q);
    g.h = (pl, r) => (/【烈刃】：|是否发动【烈刃】/.test(r.reason) && r.type === 'chooseOption' ? ans : /天香】弃/.test(r.reason) ? 'yes' : r.type === 'chooseTargets' ? [2] : r.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'offhorse' } : undefined);
    await use(g, p, s, 'sha', null, [q]); return { g, p, q, e }; };
  const a = await mk('yes'), b = await mk('no');
  t('46b', '烈刃：可不发动；赢则获得其手牌/装备', a.p.hand.includes(a.e) && !a.q.equips.offhorse && b.p.hand.length === 1 && b.q.hand.length === 1, `发动获得=${a.p.hand.includes(a.e)} 不发动后手牌=${b.p.hand.length}/${b.q.hand.length}（应1/1）`);
  const c = await mk('yes', 30, (g, p, q) => { q.hand.push(C('sha', 'club', 2)); });
  t('46c', '烈刃：伤害被天香防止时不触发', !logHas(c.g, /【烈刃】拼点/), `拼点=${logHas(c.g, /【烈刃】拼点/)}（应false）`);
});
// ---------------- 47 孟获 祸首 / 再起 ----------------
T('47a', async () => {
  const g = game([{}, { id: 47 }, { hp: 1, role: 'rebel' }]); const [a, p, c] = g.players; const n = C('nanman', 'spade', 7); a.hand = [n]; await use(g, a, n, 'nanman', null, []);
  t('47a', '祸首：对己无效，代替为伤害来源（击杀奖励归孟获）', p.hp === 4 && !c.alive && p.hand.length === 3 && a.hand.length === 0, `孟获手牌=${p.hand.length}（应3） 使用者=${a.hand.length}`);
});
T('47b', async () => { // 孟获在结算中途阵亡，后续伤害无来源，不能改回使用者
  const g = game([{}, {}, { id: 47, hp: 1 }, { hp: 1, role: 'rebel' }]); const [a, b, p, c] = g.players; const n = C('nanman', 'spade', 7); a.hand = [n]; b.skills.push('ganglie');
  const dmg = g.damage.bind(g); const src = []; g.damage = async (o) => { src.push(o.source ? o.source.seat : null); const r = await dmg(o); if (o.target === b) await g.kill(p, null); return r; };
  await use(g, a, n, 'nanman', null, []);
  t('47b', '祸首：孟获中途阵亡后伤害无来源', src.join() === '2,' && a.hand.length === 0, `来源=${JSON.stringify(src)}（应[2,null]） 使用者奖励=${a.hand.length}（应0）`);
  const g2 = game([{ id: 47 }, {}]); const x = C('nanman', 'club', 7); g2.players[0].hand = [x]; await use(g2, g2.players[0], x, 'nanman', null, []);
  t('47c', '祸首：自己使用南蛮不播报', !logHas(g2, /发动【祸首】/), `播报=${logHas(g2, /发动【祸首】/)}（应false）`);
});
T('47d', async () => {
  const g = game([{ id: 47, hp: 1 }, {}]); const p = g.players[0]; const h = C('tao', 'heart', 3), a = C('sha', 'club', 3), b = C('sha', 'spade', 3); g.deck.push(a, h, b); g.h = yes(/再起/); await g.phaseDraw(p);
  const g2 = game([{ id: 47 }, {}]); await g2.phaseDraw(g2.players[0]);
  t('47d', '再起：红桃弃置并回复，其余获得；未受伤不询问', p.hp === 2 && p.hand.length === 2 && inPile(g, h) === 1 && asked(g2, /再起/).length === 0, `体力=${p.hp} 手牌=${p.hand.length}`);
});
// ---------------- 48 贾诩 ----------------
T('48a', async () => {
  const g = game([{ id: 48 }, { hp: 1 }, {}]); const [p, q, r] = g.players; const x = C('tao', 'heart', 3); r.hand = [x]; q.hand = [];
  g.h = (pl, rq) => (rq.need === 'tao' ? { cardId: rq.options[0].cardId, as: 'tao' } : undefined); await g.damage({ source: null, target: q, amount: 1 }); const dead = !q.alive;
  const g2 = game([{ id: 48 }, { hp: 1 }, {}], { cur: 2 }); g2.players[2].hand = [x]; g2.h = g.h; await g2.damage({ source: null, target: g2.players[1], amount: 1 });
  t('48a', '完杀：贾诩回合内他人不能用桃；回合外可以', dead && g2.players[1].alive, `回合内阵亡=${dead} 回合外存活=${g2.players[1].alive}`);
});
T('48b', async () => {
  const g = game([{ id: 48 }, {}, {}, {}]); const [p, a, b, c] = g.players; const s = C('huosha', 'heart', 4); a.hand = [s]; b.hand = []; c.hand = [];
  g.h = (pl, r) => (r.need === 'sha' && pl === a ? { cardId: s.id, as: 'huosha' } : r.type === 'chooseTargets' ? [r.candidates.includes(2) ? 2 : r.candidates[0]] : undefined);
  await skill(g, p, 'luanwu'); t('48b', '乱武：依次对最近角色出杀或失去体力；限定', a.hp === 4 && b.hp === 2 && c.hp === 3 && p.hp === 3 && actsOf(g, p, 'luanwu').length === 0, `${a.hp},${b.hp},${c.hp}（应4,2,3）`);
});
T('48c', async () => { // 主公死于乱武后立即停止
  const g = game([{ id: 48, role: 'renegade' }, { role: 'lord', hp: 1 }, { role: 'rebel' }, { role: 'rebel' }], { realWin: true }); await skill(g, g.players[0], 'luanwu');
  const n = asked(g, /乱武/).filter((r) => r.player.seat > 1).length; t('48c', '乱武：游戏结束后不再继续', g.over && n === 0 && g.players[2].hp === 4, `结束=${g.over} 之后询问=${n}（应0） 3号体力=${g.players[2].hp}`);
});
T('48d', async () => {
  const g = game([{ id: 48 }, {}]); const [p, q] = g.players; p.hand = [C('shandian', 'spade', 1)]; const own = actsOf(g, p, 'shandian').length; p.hand = [C('shandian', 'heart', 12)]; const red = actsOf(g, p, 'shandian').length;
  q.hand = [C('juedou', 'spade', 1), C('juedou', 'diamond', 1), C('lebu', 'club', 6), C('bingliang', 'club', 4)]; const ts = g.buildPlayActions(q).filter((a) => a.kind === 'card').map((a) => a.as + a.targetCandidates.length).join();
  t('48d', '帷幕：黑色锦囊（含自己的黑色闪电）不能指定', own === 0 && red === 1 && ts === 'juedou1', `黑闪电=${own}（应0） 红闪电=${red} 他人=${ts}`);
});
T('48e', async () => {
  const g = game([{ id: 33 }, { id: 48, hp: 2 }]); const [p, w] = g.players; let cands = [];
  const go = async (dn) => { const c = C('sha', 'spade', 7); p.hand = [c]; g.h = (pl, r) => { if (/声明一张牌/.test(r.reason)) return dn; if (r.type === 'chooseTargets') { cands = r.candidates; return [r.candidates[0]]; } }; await skill(g, p, 'guhuo', [c]); };
  await go('tiesuo'); const ts = cands.includes(1); await go('taoyuan'); const ty = w.hp; await go('wugu');
  t('48e', '帷幕：蛊惑黑牌的铁索/桃园/五谷不含贾诩', !ts && ty === 2 && w.hand.length === 0, `铁索候选=${ts} 桃园后=${ty}（应2） 五谷得牌=${w.hand.length}（应0）`);
});
// ---------------- 49 鲁肃 好施 / 缔盟 ----------------
T('49a', async () => {
  const run = async (mode, id2, seat, role) => { const g = game([{ id: 49, id2, role }, {}, {}], { mode, cur: seat || 0 }); if (mode === '3v3') g.turnCount = 1; g.h = yes(/好施】/); await g.phaseDraw(g.players[0]); return g.players[0].hand.length; };
  const r = [await run('8p'), await run('8p', 12), await run('1v1'), await run('3v3'), await run('ddz', 0, 0, 'landlord')];
  t('49a', '好施：在正常摸牌数上 +2（英姿5/1v1首3/3v3首3/地主5）', genOf(12).skills.includes('yingzi') ? r.join() === '4,5,3,3,5' : false, r.join() + '（应4,5,3,3,5）');
});
T('49b', async () => {
  const g = game([{ id: 49 }, {}, {}, {}]); const [p, a, b, c] = g.players; p.hand = [1, 2, 3].map(() => C('tao', 'heart', 3)); a.hand = [C('sha', 'club', 3)];
  g.h = (pl, r) => (/【好施】/.test(r.reason) ? 'yes' : r.type === 'chooseTargets' ? [3] : undefined); await g.phaseDraw(p);
  t('49b', '好施：超过5张交一半（向下取整），手牌最少并列时由鲁肃选', p.hand.length === 4 && c.hand.length === 3 && b.hand.length === 0, `鲁肃=${p.hand.length} 乙=${b.hand.length} 丙=${c.hand.length}（应4,0,3）`);
});
T('49c', async () => {
  const g = game([{ id: 49 }, {}, {}]); const [p, a, b] = g.players; const e = C('qinggang', 'spade', 6); p.skills.push('xiaoji'); p.equips.weapon = e; a.hand = [C('sha', 'club', 3), C('sha', 'club', 4)]; b.hand = [C('tao', 'heart', 3)]; const ha = a.hand.slice();
  g.h = (pl, r) => (/缔盟/.test(r.reason) ? [e] : undefined); await skill(g, p, 'dimeng', [], [a, b]);
  t('49c', '缔盟：代价含装备区并触发失去；双方手牌互换', inPile(g, e) === 1 && b.hand.length === 2 && b.hand.every((c) => ha.includes(c)) && a.hand.length === 1 && p.hand.length === 2, `甲=${a.hand.length} 乙=${b.hand.length} 枭姬=${p.hand.length}`);
});
T('49d', async () => {
  const g = game([{ id: 49 }, {}, {}, {}]); const [p, a, b, c] = g.players; p.isHuman = true; p.hand = [C('sha', 'club', 3)]; a.hand = [1, 2, 3, 4].map(() => C('sha', 'club', 3)); b.hand = [C('sha', 'club', 3)]; c.hand = [];
  await skill(g, p, 'dimeng', [], [a, b]);
  t('49d', '缔盟：选了付不起的两人不消耗本回合次数', p.hand.length === 1 && !p.used.dimeng && actsOf(g, p, 'dimeng').length === 1, `已用=${!!p.used.dimeng}（应false）`);
});

// ---------------- 随机对局探针：每名武将固定 1 号位，检查异常 / 牌守恒 / 卡死 ----------------
async function probe(n) {
  let bad = 0, games = 0;
  for (let id = 26; id <= 49; id++) {
    for (let k = 0; k < n; k++) {
      const mode = ['8p', '5p', '1v1', '3v3', '2v2'][k % 5]; const dual = k % 2 === 1;
      const g = new SGS.Game({ mode, seed: id * 1000 + k, cardPack: 'full', humanSeat: -1, dualMode: dual, dual, onUpdate() {} });
      g.pause = async () => {}; const N = SGS.MODES[mode].roles.length;
      g.agents = Array.from({ length: N }, (_, i) => new SGS.AI(g, i, { speed: 0 })); g.agents.forEach((a) => { a.delay = async () => {}; });
      const init = g.initGeneral.bind(g); let put = false;
      g.initGeneral = (p, ge, g2) => { if (p.seat === 1 && !put) { put = true; ge = genOf(id); } return init(p, ge, g2); };
      const take = g.takeTurn.bind(g); let total = 0; const errs = [];
      g.takeTurn = async () => {
        await take(); if (g.over) return;
        const all = [...g.deck, ...g.discardPile, ...g.players.flatMap((p) => [...p.hand, ...Object.values(p.equips).filter(Boolean), ...p.judges, ...(p.marks.buqu || []), ...(p.marks.exile || []), ...(p.marks.tian || []), ...(p.marks.stars || [])])];
        const ids = new Set(all.map((c) => c.id)); if (!total) total = all.length;
        if (all.length !== total || ids.size !== total) errs.push(`回合${g.turnCount} 牌数=${all.length} 去重=${ids.size} 应=${total}`);
        for (const p of g.players) if (p.alive && p.hp <= 0 && !p.skills.includes('buqu')) errs.push(`${p.general.name} 体力${p.hp}仍存活`);
        if (g.turnCount > 400) { errs.push('超过400回合'); g.over = true; }
      };
      games++; let done = false; const guard = new Promise((r) => setTimeout(() => r('超时20秒'), 20000).unref());
      try { const r = await Promise.race([g.start().then(() => { done = true; }), guard]); if (!done) errs.push(r); } catch (e) { errs.push('异常 ' + (e && e.stack || e)); }
      g.over = true;
      if (!put) errs.push('武将未就位');
      if (errs.length) { bad++; console.log(`PROBE ${genOf(id).name} ${mode}${dual ? '双将' : ''} #${k}: ${errs.slice(0, 2).join(' | ')}`); }
    }
  }
  t('PROBE', '随机对局探针', bad === 0, `${games} 局，异常 ${bad} 局`);
}

(async () => {
  for (const [id, fn] of cases) { try { await fn(); } catch (e) { t(id, '用例异常', false, (e && e.stack || e).toString().split('\n').slice(0, 3).join(' ')); } }
  const m = process.argv.map((a) => /^--probe=(\d+)$/.exec(a)).find(Boolean); if (m) await probe(Number(m[1]));
  const pass = results.filter(Boolean).length; console.log(`\nSUMMARY pass=${pass} fail=${results.length - pass} total=${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
