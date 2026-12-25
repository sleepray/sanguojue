#!/usr/bin/env node
/* 特殊模式（斗地主 / 1v1 / 3v3）与存档读档的引擎回归（1.1.4）。用法：node tools/audit_modes.js */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
let pass = 0, fail = 0;
const t = (id, name, cond, detail) => { if (cond) pass++; else fail++; console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + (detail || '')); };
const gen = (name) => D.GENERALS.find((g) => g.name === name && !g.variant && g.pack !== '神');
const god = (name) => D.GENERALS.find((g) => g.name === name && g.pack === '神');
let seq = 5000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name];
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color, nature: def.nature || 'normal' };
};
// 指定模式与武将的牌桌；不走选将，牌堆按真实规则构建，手牌与装备清空由用例布置
function table(mode, gens, opt = {}) {
  const g = new SGS.Game({ mode, seed: opt.seed || 42, humanSeat: -1, packs: ['标准', '风', '火', '林', '山', '神'], onUpdate() {} });
  g.pause = async () => {};
  g.setup();
  gens.forEach((x, i) => {
    const p = g.players[i];
    if (opt.roles) p.role = opt.roles[i];
    g.initGeneral(p, x); p.skip = {};
  });
  g.lordSeat = g.players.findIndex((p) => p.role === 'lord');
  g.buildDeck(); g.started = true; g.turnCount = 5; g.currentSeat = 0;
  g.handler = async () => null;
  g.ask = async (p, req) => { if (!p || !p.alive) return null; req.player = p; return g.handler(p, req); };
  return g;
}
const DDZ = ['landlord', 'farmer', 'farmer'];
const ID5 = ['lord', 'loyalist', 'rebel', 'rebel', 'renegade'];
const five = () => table('5p', ['刘备', '关羽', '张飞', '赵云', '马超'].map(gen), { roles: ID5 });
const snap = (g) => { try { return JSON.parse(JSON.stringify(g.snapshot())); } catch (e) { return null; } };
// 一张牌（按 id）所在的全部位置
function where(g, id) {
  const out = [];
  if (g.deck.some((c) => c.id === id)) out.push('牌堆');
  if (g.discardPile.some((c) => c.id === id)) out.push('弃牌堆');
  for (const p of g.players) {
    if (p.hand.some((c) => c.id === id)) out.push('手牌' + p.seat);
    if (p.judges.some((c) => c.id === id)) out.push('判定区' + p.seat);
    if (Object.values(p.equips).some((c) => c && c.id === id)) out.push('装备区' + p.seat);
  }
  return out.join('&') || '无';
}

(async () => {
  // ===== 闪电与存档 =====
  {
    const g = five();
    const sd = C('shandian', 'spade', 1);
    g.players[0].judges = [Object.assign({}, sd)];
    g.deck.push(C('sha', 'heart', 7));
    await g.phaseJudge(g.players[0]);
    const s = snap(g);
    t('M1', '闪电移动后仍能存档', where(g, sd.id) === '判定区1' && !!s, '闪电在=' + where(g, sd.id) + '（应判定区1），存档=' + (s ? '成功' : '抛异常'));
    t('M2', '闪电移动战报写出下家名字', g.logs.some((l) => /【闪电】移动到 关羽 的判定区/.test(l.text)), (g.logs.filter((l) => /闪电】移动/.test(l.text)).map((l) => l.text).join('；') || '无'));
    if (s) {
      const h = five(); h.restore(s); h.deck.push(C('sha', 'heart', 7));
      await h.phaseJudge(h.players[1]);
      t('M3', '读档后闪电继续流转', where(h, sd.id) === '判定区2' && !!snap(h), '闪电在=' + where(h, sd.id) + '（应判定区2）');
    } else t('M3', '读档后闪电继续流转', false, '无存档');
  }
  // 两张闪电：跳过已有闪电者；没有合法目标时留在原判定区（规则集 3.0 / FAQ）
  for (const byWuxie of [false, true]) {
    const g = table('1v1', [gen('关羽'), gen('张飞')]);
    const a = C('shandian', 'spade', 1), b = C('shandian', 'heart', 12);
    g.players[0].judges = [a]; g.players[1].judges = [b];
    g.isNullified = async () => byWuxie;
    g.deck.push(C('sha', 'heart', 7));
    await g.phaseJudge(g.players[0]);
    t(byWuxie ? 'M5' : 'M4', '两人都有闪电（' + (byWuxie ? '被无懈' : '判定未中') + '）留在原判定区', where(g, a.id) === '判定区0' && where(g, b.id) === '判定区1', 'A=' + where(g, a.id) + '（应判定区0），B=' + where(g, b.id) + '（应判定区1）');
    g.deck.push(C('sha', 'spade', 5));
    g.isNullified = async () => false;
    const hp = g.players[0].hp;
    if (g.players[0].judges.length) await g.phaseJudge(g.players[0]);
    t(byWuxie ? 'M5b' : 'M4b', '留下的闪电下回合照常判定', g.players[0].hp === hp - 3 && where(g, a.id) === '弃牌堆', 'hp ' + hp + '→' + g.players[0].hp + '（应-3），闪电在=' + where(g, a.id));
  }
  {
    const g = five();
    const a = C('shandian', 'spade', 1);
    g.players[0].judges = [a]; g.players[1].judges = [C('shandian', 'heart', 12)];
    g.deck.push(C('sha', 'heart', 7));
    await g.phaseJudge(g.players[0]);
    t('M6', '下家已有闪电则跳过传给再下家', where(g, a.id) === '判定区2', '闪电在=' + where(g, a.id) + '（应判定区2）');
  }

  // ===== 洗牌 =====
  {
    const g = five();
    const rest = [C('bagua', 'spade', 2), C('chitu', 'heart', 5)], dis = [C('sha', 'spade', 7), C('tao', 'heart', 3), C('shan', 'heart', 2)];
    g.deck = rest.slice(); g.discardPile = dis.slice();
    g.reshuffle();
    const top = [g.deck[g.deck.length - 1], g.deck[g.deck.length - 2]].map((c) => c.id).sort().join();
    t('M7', '牌堆未空时洗牌不丢剩余牌，且剩余牌仍在牌堆顶', g.deck.length === 5 && g.discardPile.length === 0 && top === rest.map((c) => c.id).sort().join(), '牌堆=' + g.deck.length + '（应5）');
  }
  {
    const g = five();
    const p = g.players[0];
    p.skills.push('jianyan');
    const eq = g.deck.filter((c) => D.CARDS[c.name].type === 'equip').slice(0, 10);
    const n0 = g.deck.length;
    g.discardPile = g.deck.filter((c) => !eq.includes(c)); g.deck = eq;
    g.handler = async (pl, req) => (req.type === 'chooseOption' ? 'basic' : null);
    await g.useSkillAction(p, { skill: 'jianyan', targets: [1] });
    const n1 = g.deck.length + g.discardPile.length + g.players.reduce((s, q) => s + q.hand.length, 0);
    t('M8', '荐言触发洗牌后总牌数不变', n1 === n0, '总牌数 ' + n0 + ' → ' + n1);
  }

  // ===== 地契：离开防具栏一律销毁 =====
  {
    const mk = (l, f) => {
      const g = table('ddz', [l, f, gen('赵云')], { roles: DDZ });
      g.players[0].equips.armor = g.makeCard('diqi', 'club', 13, 10001);
      return g;
    };
    const acts = {
      归心: [gen('张飞'), god('曹操'), async (g) => { const o = g.rand; g.rand = () => 0; g.handler = async (p, r) => (/归心/.test(r.reason || '') ? 'yes' : (r.type === 'chooseOption' ? 'no' : null)); await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); g.rand = o; }],
      神愤: [gen('张飞'), god('吕布'), async (g) => { g.handler = async (p, r) => (r.type === 'chooseOption' ? 'no' : null); g.players[1].marks.baonu = 6; await g.useSkillAction(g.players[1], { skill: 'shen_shenfen' }); }],
      涅槃: [gen('庞统'), gen('关羽'), async (g) => { g.handler = async (p, r) => (/涅槃/.test(r.reason || '') ? 'yes' : (r.type === 'chooseOption' ? 'no' : null)); await g.damage({ source: g.players[1], target: g.players[0], amount: 9 }); }],
      制衡: [gen('孙权'), gen('关羽'), async (g) => { const act = g.buildPlayActions(g.players[0]).find((a) => a.skill === 'zhiheng'); await g.useSkillAction(g.players[0], Object.assign({}, act, { cards: [10001] })); }],
    };
    for (const [k, [l, f, run]] of Object.entries(acts)) {
      const g = mk(l, f);
      await run(g);
      t('M9', '地契被' + k + '带走时销毁', where(g, 10001) === '无', '地契在=' + where(g, 10001) + '（应无）');
    }
    const g = mk(gen('张飞'), gen('关羽'));
    g.handler = async (p, r) => (r.type === 'chooseOption' ? 'no' : null);
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    t('M10', '对照：未离开防具栏的地契保留', where(g, 10001) === '装备区0', '地契在=' + where(g, 10001) + '（应装备区0）');
  }

  // ===== 斗地主：聚众 / 炸弹 / 共济 失去牌触发 =====
  for (const kind of ['juzhong', 'zhadan']) {
    const g = table('ddz', [gen('关羽'), gen('张飞'), gen('陆逊')], { roles: DDZ });
    const [l, a, b] = g.players;
    for (const p of [a, b]) p.skills.push('juzhong', 'gongji');
    const s = C('sha', 'spade', 7);
    const last = kind === 'juzhong' ? C('sha', 'club', 7) : C('zhadan', 'heart', 1);
    b.hand = [last];
    g.handler = async (p, r) => (r.type === 'chooseOption' ? ((kind === 'juzhong' ? /聚众/ : /炸弹/).test(r.reason || '') ? 'yes' : 'no') : null);
    if (kind === 'juzhong') { a.hand = [s]; g.currentSeat = 1; await g.useVirtualCard(a, [s], 'sha', null, [l]); }
    else { l.hand = [s]; await g.useVirtualCard(l, [s], 'sha', null, [a]); }
    t(kind === 'juzhong' ? 'M11' : 'M12', (kind === 'juzhong' ? '聚众' : '炸弹') + '用掉最后一张手牌触发连营', where(g, last.id) === '弃牌堆' && b.hand.length === 1, '用掉的牌在=' + where(g, last.id) + '，陆逊手牌=' + b.hand.length + '（应1）');
  }
  for (const zone of ['hand', 'equip']) {
    const g = table('ddz', [gen('关羽'), gen('张飞'), gen('孙尚香')], { roles: DDZ });
    const [l, a, b] = g.players;
    b.skills.push('juzhong', 'gongji');
    const eq = C('bagua', 'spade', 2);
    if (zone === 'hand') b.hand = [eq]; else b.equips.armor = eq;
    g.handler = async (p, r) => (r.type === 'chooseOption' ? (/共济/.test(r.reason || '') ? 'yes' : 'no') : r.type === 'chooseCards' ? r.cards.slice(0, 1) : null);
    await g.damage({ source: l, target: a, amount: 1 });
    const want = zone === 'hand' ? 0 : 2;
    t(zone === 'hand' ? 'M13' : 'M14', '共济弃' + (zone === 'hand' ? '手牌里的装备牌不触发枭姬' : '装备区的牌触发枭姬'), where(g, eq.id) === '弃牌堆' && b.hand.length === want, '孙尚香手牌=' + b.hand.length + '（应' + want + '）');
  }

  // ===== 读档兼容 =====
  {
    // 鏖战已公告：读档后不再重复公告；未到鏖战：读档后到点仍公告一次
    for (const [tc, want] of [[31, 0], [30, 1]]) {
      const g = table('ddz', [gen('关羽'), gen('张飞'), gen('赵云')], { roles: DDZ });
      g.turnCount = tc;
      const s = snap(g);
      const h = table('ddz', [gen('关羽'), gen('张飞'), gen('赵云')], { roles: DDZ });
      h.restore(s); h.logs = [];
      await h.takeTurn();
      const n = h.logs.filter((l) => /进入鏖战模式/.test(l.text)).length;
      t(want ? 'M16' : 'M15', '第 ' + tc + ' 回合存档读回后鏖战公告次数', n === want, '次数=' + n + '（应' + want + '）');
    }
  }
  {
    // 3v3 首轮存档：任一先手座位，读回后（含只有旧字段的快照）先手摸 1、其余摸 2
    const KEYS = ['v', 'mode', 'humanSeat', 'seed', 'dual', 'dualGod', 'rngState', 'cardPack', 'packs', 'duelPool', 'extras', 'turnCount', 'currentSeat', 'ddzMultiplier', 'ddzScene',
      'lordSeat', 'over', 'winner', 'winText', 'players', 'deck', 'discardPile', 'table', 'recent', 'logs', 'stats', 'draft']; // 1.1.3 的快照字段
    for (const start of [0, 2]) {
      const g = table('3v3', ['刘备', '关羽', '张飞', '赵云', '马超', '黄忠'].map(gen));
      g.turnCount = 0; g.currentSeat = start;
      const s = snap(g), old = {};
      for (const k of KEYS) if (s[k] !== undefined) old[k] = s[k];
      for (const p of old.players) delete p.duelFirstDraw;
      const h = new SGS.Game({ mode: '3v3', seed: 1, humanSeat: -1, onUpdate() {} });
      h.pause = async () => {}; h.ask = async () => null;
      h.restore(old);
      const got = [];
      h.agents = h.players.map((_, i) => new SGS.AI(h, i, { speed: 0 }));
      h.phasePlay = async () => {}; h.phaseDiscard = async () => {};
      const pd = h.phaseDraw;
      h.phaseDraw = async function (p) { const b = p.hand.length; await pd.call(this, p); got.push(p.seat + ':' + (p.hand.length - b)); if (got.length === 6) this.over = true; };
      await h.resume();
      const want = [0, 1, 2, 3, 4, 5].map((k) => ((start + k) % 6) + ':' + (k ? 2 : 1)).join();
      t('M17', '1.1.3 格式的 3v3 首轮存档可读，先手座位 ' + start, got.join() === want, got.join() + '（应' + want + '）');
    }
  }

  console.log('\nSUMMARY pass=' + pass + ' fail=' + fail + ' total=' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', (e && e.stack) || e); process.exit(2); });
