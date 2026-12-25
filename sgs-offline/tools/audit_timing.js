/* 触发时机 × 出牌/移牌路径回归（1.0.9 收尾2 任务 2）
 * 每个用例都走真实入口（useVirtualCard / isNullified / commitResponse / resolveDismantle /
 * resolveCollateral / useSkillAction / askForShan / phaseDiscard），不直接调用技能函数。
 */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 90000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name] || { type: 'basic' };
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: (suit === 'heart' || suit === 'diamond') ? 'red' : 'black', nature: def.nature || 'normal' };
};
function P(spec, seat) {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat, name: spec.name || ('P' + seat), role: spec.role || 'loyalist', isHuman: false,
    general: { id: 900 + seat, name: spec.name || ('P' + seat), kingdom: spec.kingdom || '群', gender: spec.gender || 'male', hp: maxHp, skills: spec.skills || [], pack: 'x' },
    kingdom: spec.kingdom || '群', gender: spec.gender || 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: spec.alive !== false,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {}, slashCount: 0,
    skills: (spec.skills || []).slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.currentSeat = opt.currentSeat == null ? 0 : opt.currentSeat;
  g.turnCount = opt.turnCount == null ? 3 : opt.turnCount;
  g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {};
  g.emit = () => {};
  g.checkWin = () => {};
  g._asks = [];
  g.handler = async () => null;
  g.ask = async (p, req) => {
    if (!p || !p.alive) return null;
    req.player = p; g._asks.push(req); g.pendingRequest = req;
    let r;
    try { r = await g.handler(p, req); } finally { g.pendingRequest = null; }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  g.judge = async () => { const c = C('sha', 'spade', 7); return { card: c, phys: c, gained: false, color: 'black' }; };
  return g;
}
const results = [];
function t(id, name, cond, detail) {
  results.push({ id, name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail);
}
const logHas = (g, re) => (g.logs || []).some((l) => re.test(l.text || ''));
// ---- 技能语音（1.1.0 复核4）：真实武将 + 真实入口 ----
const realGeneralById = (id) => {
  const pool = [].concat(D.EXTRA_GENERALS || [], D.GENERALS || [], D.GOD_GENERALS || []);
  const g = pool.find((x) => x && x.id === id);
  return g ? JSON.parse(JSON.stringify(g)) : null;
};
const adoptGeneral = (p, id) => {
  const gen = realGeneralById(id);
  if (!gen) return null;
  p.general = gen;
  p.skills = (gen.skills || []).slice();
  p.kingdom = gen.kingdom || p.kingdom;
  p.gender = gen.gender || p.gender;
  p.maxHp = gen.hp || p.maxHp;
  p.hp = Math.min(p.hp, p.maxHp);
  return gen;
};
const skillLogs = (g, name) => (g.logs || []).filter((l) => l.type === 'skill' && new RegExp('发动【' + name + '】').test(l.text || ''));

(async () => {
  // L1 连营：无懈可击打出最后一张手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    const wx = C('wuxie', 'spade', 13);
    p.hand = [wx];
    g.deck = [C('sha', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'wuxie' ? { cardId: wx.id, as: 'wuxie' } : null);
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    t('L1', '连营：无懈打出最后手牌', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1=摸1）连营日志=${logHas(g, /连营/)}`);
  }

  // L2 连营：打出【闪】最后一张手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const shan = C('shan', 'heart', 2);
    p.hand = [shan];
    g.deck = [C('tao', 'club', 3)];
    await g.commitResponse(p, { cardId: shan.id, as: 'shan' });
    t('L2', '连营：打出闪最后手牌', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1）连营=${logHas(g, /连营/)}`);
  }

  // L3 连营：被【过河拆桥】拆掉最后手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    const c = C('tao', 'heart', 5);
    p.hand = [c];
    g.deck = [C('sha', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'hand', index: 0 } : null);
    await g.resolveDismantle(q, { name: 'guohe', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] }, p, false);
    t('L3', '连营：被过河拆桥拆掉最后手牌', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1）连营=${logHas(g, /连营/)}`);
  }

  // L4 连营：被【顺手牵羊】拿走最后手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    const c = C('tao', 'heart', 5);
    p.hand = [c];
    g.deck = [C('sha', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'hand', index: 0 } : null);
    await g.resolveDismantle(q, { name: 'shunshou', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] }, p, true);
    t('L4', '连营：被顺手拿走最后手牌', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1）连营=${logHas(g, /连营/)}`);
  }

  // L5 连营：制衡最后一张手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying', 'zhiheng'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const c = C('sha', 'spade', 7);
    p.hand = [c];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'chooseCards' ? [c] : null);
    await g.useSkillAction(p, { kind: 'skill', skill: 'zhiheng', cards: [c.id] });
    t('L5', '连营：制衡最后一张手牌', p.hand.length === 2 && logHas(g, /连营/),
      `手牌=${p.hand.length}（制衡摸1+连营摸1=2）连营=${logHas(g, /连营/)}`);
  }

  // L6 连营：重铸铁索（最后一张）
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const ts = C('tiesuo', 'spade', 11);
    p.hand = [ts];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    await g.useVirtualCard(p, [ts], 'tiesuo', null, []);
    t('L6', '连营：重铸铁索失去最后手牌', p.hand.length === 2 && logHas(g, /连营/),
      `手牌=${p.hand.length}（重铸1+连营1=2）连营=${logHas(g, /连营/)}`);
  }

  // X1 枭姬：装备被过河拆桥
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji'], hp: 3 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    const eq = C('bagua', 'spade', 2);
    p.equips.armor = eq; p.hand = [C('tao', 'club', 4)];
    g.deck = [C('sha', 'club', 5), C('sha', 'club', 6)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'armor' } : null);
    await g.resolveDismantle(q, { name: 'guohe', type: 'trick', suit: 'heart', rank: 3, color: 'red', cards: [] }, p, false);
    t('X1', '枭姬：装备被拆', p.hand.length === 3 && logHas(g, /枭姬/),
      `手牌=${p.hand.length}（原1+摸2=3）枭姬=${logHas(g, /枭姬/)}`);
  }

  // X2 枭姬：装备被顺手
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji'], hp: 3 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    p.equips.armor = C('bagua', 'spade', 2);
    g.deck = [C('sha', 'club', 5), C('sha', 'club', 6)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'armor' } : null);
    await g.resolveDismantle(q, { name: 'shunshou', type: 'trick', suit: 'heart', rank: 3, color: 'red', cards: [] }, p, true);
    t('X2', '枭姬：装备被顺走', p.hand.length === 2 && logHas(g, /枭姬/),
      `手牌=${p.hand.length}（应2）枭姬=${logHas(g, /枭姬/)}`);
  }

  // B1 白银狮子：被拆回复 1
  {
    const g = game([{ name: 'A', skills: [], hp: 2, maxHp: 4 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    p.equips.armor = C('baiyinshizi', 'club', 1);
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'armor' } : null);
    await g.resolveDismantle(q, { name: 'guohe', type: 'trick', suit: 'heart', rank: 3, color: 'red', cards: [] }, p, false);
    t('B1', '白银狮子：失去装备回复1', p.hp === 3, `hp=${p.hp}（2→3）`);
  }

  // J1 集智：无懈可击（响应路径）
  {
    const g = game([{ name: '黄月英', skills: ['jizhi'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    const wx = C('wuxie', 'spade', 13);
    p.hand = [wx];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'wuxie' ? { cardId: wx.id, as: 'wuxie' } : null);
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    t('J1', '集智：无懈可击触发', p.hand.length === 1 && logHas(g, /集智/),
      `手牌=${p.hand.length}（应1）集智=${logHas(g, /集智/)}`);
  }

  // J2 集智：转化锦囊（火计）触发
  {
    const g = game([{ name: '黄月英', skills: ['jizhi', 'huoji'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    const red = C('tao', 'heart', 5);
    p.hand = [red];
    g.deck = [C('sha', 'club', 2)];
    g.handler = async (pl, req) => (req.type === 'chooseCards' ? [red] : null);
    await g.useVirtualCard(p, [red], 'huogong', 'huoji', [q]);
    t('J2', '集智：转化锦囊触发', logHas(g, /集智/), `集智=${logHas(g, /集智/)}（火计转化的火攻）`);
  }

  // W1 无谋：无懈可击触发并移去标记
  {
    const g = game([{ name: '神吕布', skills: ['shen_wumou'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    p.marks.baonu = 1;
    const wx = C('wuxie', 'spade', 13);
    p.hand = [wx];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'wuxie') return { cardId: wx.id, as: 'wuxie' };
      if (req.type === 'chooseOption' && /无谋/.test(req.reason || '')) return 'mark';
      return null;
    };
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    t('W1', '无谋：无懈可击触发', p.marks.baonu === 0 && logHas(g, /无谋/),
      `marks=${p.marks.baonu}（应0）无谋=${logHas(g, /无谋/)}`);
  }

  // Q1 激昂：青龙追加红杀
  {
    const g = game([{ name: '孙策', skills: ['jiang'], hp: 4 }, { name: '甲', hp: 5 }]);
    const p = g.players[0], q = g.players[1];
    const s1 = C('sha', 'heart', 7), s2 = C('sha', 'heart', 8);
    p.hand = [s1, s2];
    p.equips.weapon = Object.assign(C('qinglong', 'spade', 5), { type: 'equip', subtype: 'weapon', range: 3 });
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3), C('tao', 'club', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseOption' && /激昂/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.useVirtualCard(p, [s1], 'sha', null, [q]);
    const jc = (g.logs || []).filter((l) => /激昂/.test(l.text || '')).length;
    t('Q1', '激昂：青龙追加红杀也触发', jc === 2, `激昂日志=${jc}（首次+追加，应2）`);
  }

  // Q2 激昂：成为转化【决斗】的目标
  {
    const g = game([{ name: '甲', skills: [], hp: 4 }, { name: '孙策', skills: ['jiang'], hp: 4 }]);
    const p = g.players[0], sun = g.players[1];
    sun.hand = [C('sha', 'club', 3), C('sha', 'club', 4)];
    g.deck = [C('tao', 'club', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /激昂/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'sha') return { cardId: req.options[0].cardId, as: 'sha' };
      return null;
    };
    await g.resolveDuel(p, { name: 'juedou', type: 'trick', suit: 'club', rank: 1, color: 'black', cards: [] }, sun);
    t('Q2', '激昂：成为决斗目标触发', logHas(g, /激昂/), `激昂=${logHas(g, /激昂/)}`);
  }

  // T1 雷击：八卦阵判定红色视为使用闪
  {
    const g = game([{ name: '张角', skills: ['leiji'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    p.equips.armor = C('bagua', 'spade', 2);
    p.hand = [C('sha', 'spade', 3)];
    g.judge = async () => ({ card: C('shan', 'heart', 8), color: 'red' });
    let leijiAsked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /八卦/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseOption' && /雷击/.test(req.reason || '')) { leijiAsked += 1; return 'yes'; }
      if (req.type === 'chooseTargets' && /雷击/.test(req.reason || '')) return [1];
      return null;
    };
    await g.askForShan(p, { reason: '测试闪' });
    t('T1', '雷击：八卦阵视为使用闪', leijiAsked === 1, `雷击询问=${leijiAsked}（应1）`);
  }

  // T2 雷击：万箭响应打出闪
  {
    const g = game([{ name: '张角', skills: ['leiji'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const shan = C('shan', 'heart', 2);
    p.hand = [shan];
    g.deck = [C('tao', 'club', 3)];
    let leijiAsked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      if (req.type === 'chooseOption' && /雷击/.test(req.reason || '')) { leijiAsked += 1; return 'yes'; }
      if (req.type === 'chooseTargets' && /雷击/.test(req.reason || '')) return [1];
      return null;
    };
    await g.askForShan(p, { reason: '万箭齐发', card: { name: 'wanjian', type: 'trick' } });
    t('T2', '雷击：响应万箭打出闪', leijiAsked === 1, `雷击询问=${leijiAsked}（应1）`);
  }

  // D1 屯田：回合外被拆
  {
    const g = game([{ name: '邓艾', skills: ['tuntian'], hp: 4 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    const c = C('tao', 'heart', 5);
    p.hand = [c];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'hand', index: 0 } : (req.type === 'chooseOption' && /屯田/.test(req.reason || '') ? 'yes' : null));
    await g.resolveDismantle(q, { name: 'guohe', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] }, p, false);
    t('D1', '屯田：回合外被拆触发', logHas(g, /屯田/), `屯田=${logHas(g, /屯田/)}`);
  }

  // L7 连营：青龙追加杀吃掉最后手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 5 }]);
    const p = g.players[0], q = g.players[1];
    const s1 = C('sha', 'spade', 7), s2 = C('sha', 'spade', 8);
    p.hand = [s1, s2];
    p.equips.weapon = Object.assign(C('qinglong', 'spade', 5), { type: 'equip', subtype: 'weapon', range: 3 });
    const shan = C('shan', 'heart', 2);
    q.hand = [shan];
    g.deck = [C('tao', 'club', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      if (req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.useVirtualCard(p, [s1], 'sha', null, [q]);
    t('L7', '连营：青龙追加杀失去最后手牌', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1：连营摸1）连营=${logHas(g, /连营/)} logs=` + (g.logs || []).map((l) => l.text).slice(-6).join('|'));
  }

  // Q3 激昂：借刀杀人强制出的红杀
  {
    const g = game([{ name: '甲', skills: [], hp: 4 }, { name: '孙策', skills: ['jiang'], hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0], sun = g.players[1], vic = g.players[2];
    sun.equips.weapon = Object.assign(C('qinggang', 'spade', 6), { type: 'equip', subtype: 'weapon', range: 2 });
    const redSha = C('sha', 'heart', 7);
    sun.hand = [redSha];
    g.deck = [C('tao', 'club', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'sha') return { cardId: redSha.id, as: 'sha' };
      if (req.type === 'chooseOption' && /激昂/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.resolveCollateral(p, { name: 'jiedao', type: 'trick', suit: 'club', rank: 5, color: 'black', cards: [] }, [sun, vic]);
    t('Q3', '激昂：借刀强制红杀', logHas(g, /激昂/), `激昂=${logHas(g, /激昂/)} asks=` + (g._asks||[]).map((r)=>r.type+':'+(r.need||'')+':'+(r.reason||'').slice(0,16)).join('|'));
  }

  // T3 雷击：护驾代出闪
  {
    const g = game([{ name: '曹操', skills: ['hujia'], hp: 4, role: 'lord', kingdom: '魏' }, { name: '张角', skills: ['leiji'], hp: 3, kingdom: '魏' }]);
    const lord = g.players[0], zj = g.players[1];
    const shan = C('shan', 'heart', 3);
    zj.hand = [shan];
    let leijiAsked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      if (req.type === 'chooseOption' && /雷击/.test(req.reason || '')) { leijiAsked += 1; return 'yes'; }
      if (req.type === 'chooseTargets' && /雷击/.test(req.reason || '')) return [0];
      return null;
    };
    await g.askForShan(lord, { reason: '测试护驾' });
    t('T3', '雷击：护驾代出闪', leijiAsked === 1, `雷击询问=${leijiAsked}（应1）`);
  }

  // T4 雷击：龙胆把杀当闪打出
  {
    const g = game([{ name: '张角', skills: ['leiji', 'longdan'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const sha = C('sha', 'spade', 9);
    p.hand = [sha];
    g.deck = [C('tao', 'club', 2)];
    let leijiAsked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: sha.id, as: 'shan', skill: 'longdan' };
      if (req.type === 'chooseOption' && /雷击/.test(req.reason || '')) { leijiAsked += 1; return 'yes'; }
      if (req.type === 'chooseTargets' && /雷击/.test(req.reason || '')) return [1];
      return null;
    };
    await g.askForShan(p, { reason: '测试龙胆' });
    t('T4', '雷击：龙胆杀当闪', leijiAsked === 1, `雷击询问=${leijiAsked}（应1）`);
  }

  // X3 枭姬：制衡装备
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji', 'zhiheng'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const eq = C('bagua', 'spade', 2);
    p.equips.armor = eq;
    g.deck = [C('sha', 'club', 5), C('sha', 'club', 6)];
    await g.useSkillAction(p, { kind: 'skill', skill: 'zhiheng', cards: [eq.id], anyCards: true });
    t('X3', '枭姬：制衡装备', p.hand.length === 3 && logHas(g, /枭姬/),
      `手牌=${p.hand.length}（应3：制衡1+枭姬2）枭姬=${logHas(g, /枭姬/)}`);
  }

  // J3 集智：铁索连环（转化/目标使用）
  {
    const g = game([{ name: '黄月英', skills: ['jizhi'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    const ts = C('tiesuo', 'club', 10);
    p.hand = [ts];
    g.deck = [C('tao', 'club', 2)];
    await g.useVirtualCard(p, [ts], 'tiesuo', null, [q]);
    t('J3', '集智：铁索连环触发', p.hand.length === 1 && logHas(g, /集智/),
      `手牌=${p.hand.length}（应1）集智=${logHas(g, /集智/)}`);
  }

  // D2 屯田：回合外被顺手
  {
    const g = game([{ name: '邓艾', skills: ['tuntian'], hp: 4 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    p.hand = [C('tao', 'heart', 5)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'hand', index: 0 } : (req.type === 'chooseOption' && /屯田/.test(req.reason || '') ? 'yes' : null));
    await g.resolveDismantle(q, { name: 'shunshou', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] }, p, true);
    t('D2', '屯田：回合外被顺手触发', logHas(g, /屯田/), `屯田=${logHas(g, /屯田/)}`);
  }

  // H1 统一事件：judge 每次判定恰好 1 次
  {
    const g = game([{ name: 'A', hp: 4 }, { name: 'B', hp: 4 }]);
    let n = 0;
    const fn = () => { n += 1; };
    SGS.Game.registerHook('judge', fn);
    const stub = g.judge;
    g.judge = Object.getPrototypeOf(g).judge;
    try { await g.judge(g.players[0], '测试'); } finally {
      g.judge = stub;
      const list = SGS.Game.HOOKS.judge; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1);
    }
    t('H1', '统一事件 judge 恰好 1 次', n === 1, `触发=${n}（应1）`);
  }

  // H2 统一事件：damageDealt / damaged 各 1 次
  {
    const g = game([{ name: 'A', hp: 4 }, { name: 'B', hp: 4 }]);
    let a = 0, b = 0;
    const fa = () => { a += 1; }, fb = () => { b += 1; };
    SGS.Game.registerHook('damageDealt', fa); SGS.Game.registerHook('damaged', fb);
    try { await g.damage({ source: g.players[0], target: g.players[1], amount: 1 }); } finally {
      for (const [ev, fn] of [['damageDealt', fa], ['damaged', fb]]) { const l = SGS.Game.HOOKS[ev]; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
    }
    t('H2', '统一事件 damageDealt/damaged 各 1 次', a === 1 && b === 1, `damageDealt=${a} damaged=${b}（各应1）`);
  }

  // H3 统一事件：dying 恰好 1 次
  {
    const g = game([{ name: 'A', hp: 0 }, { name: 'B', hp: 4 }]);
    let n = 0;
    const fn = () => { n += 1; };
    SGS.Game.registerHook('dying', fn);
    g.handler = async () => null;
    try { await g.dying(g.players[0]); } catch (e) {}
    const l = SGS.Game.HOOKS.dying; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
    t('H3', '统一事件 dying 恰好 1 次', n === 1, `触发=${n}（应1）`);
  }

  // H4 统一事件：阶段开始 / 结束各 1 次
  {
    const g = game([{ name: 'A', hp: 4 }, { name: 'B', hp: 4 }]);
    let s0 = 0, e0 = 0;
    const fs = () => { s0 += 1; }, fe = () => { e0 += 1; };
    SGS.Game.registerHook('phaseStart', fs); SGS.Game.registerHook('phaseEnd', fe);
    try {
      await g.phaseStart(g.players[0]);
      g.phase = 'end';
      await g.phaseEnd(g.players[0]);
    } finally {
      for (const [ev, fn] of [['phaseStart', fs], ['phaseEnd', fe]]) { const l = SGS.Game.HOOKS[ev]; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); }
    }
    t('H4', '统一事件 phaseStart/phaseEnd 各 1 次', s0 === 1 && e0 === 1, `start=${s0} end=${e0}（各应1）`);
  }

  // G3 贯石斧混合弃牌：手牌 + 装备分批触发连营
  {
    const g = game([{ name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲', hp: 5 }]);
    const p = g.players[0], q = g.players[1];
    const last = C('tao', 'heart', 5);
    p.hand = [last];
    p.equips.weapon = Object.assign(C('guanshi', 'spade', 5), { type: 'equip', subtype: 'weapon', range: 3 });
    const armor = Object.assign(C('bagua', 'club', 2), { type: 'equip', subtype: 'armor' });
    p.equips.armor = armor;
    const shan = C('shan', 'heart', 2);
    q.hand = [shan];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      if (req.type === 'chooseOption' && /贯石斧/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [last.id, armor.id];
      return null;
    };
    await g.useVirtualCard(p, [C('sha', 'spade', 7)], 'sha', null, [q]);
    t('G3', '贯石斧混合弃牌：连营按手牌区域触发', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1）连营=${logHas(g, /连营/)}`);
  }

  // G10 青龙追加：龙胆【闪】当【杀】可被追加
  {
    const g = game([{ name: '赵云', skills: ['longdan'], hp: 4 }, { name: '甲', hp: 5 }]);
    const p = g.players[0], q = g.players[1];
    const s1 = C('sha', 'spade', 7), shan = C('shan', 'heart', 8);
    p.hand = [s1, shan];
    p.equips.weapon = Object.assign(C('qinglong', 'spade', 5), { type: 'equip', subtype: 'weapon', range: 3 });
    const qs = C('shan', 'heart', 2);
    q.hand = [qs];
    g.deck = [C('tao', 'club', 2)];
    let longdan = 0;
    const fn = (gg, pl, vc) => { if (vc && vc.skill === 'longdan') longdan += 1; };
    SGS.Game.registerHook('cardUsed', fn);
    try {
      g.handler = async (pl2, req) => {
        if (req.type === 'response' && req.need === 'shan') return { cardId: qs.id, as: 'shan' };
        if (req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'yes';
        return null;
      };
      await g.useVirtualCard(p, [s1], 'sha', null, [q]);
    } finally {
      const l = SGS.Game.HOOKS.cardUsed; const i = l.indexOf(fn); if (i >= 0) l.splice(i, 1);
    }
    t('G10', '青龙追加：龙胆闪当杀', longdan === 1, `龙胆追加=${longdan}（应1）`);
  }

  // G12 乱击：作为使用普通锦囊触发集智
  {
    const g = game([{ name: '袁绍', skills: ['luanji', 'jizhi'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const a = C('sha', 'heart', 7), b = C('sha', 'heart', 8);
    p.hand = [a, b];
    g.handler = async () => null;
    await g.useSkillAction(p, { kind: 'skill', skill: 'luanji', cards: [a.id, b.id], targets: [1] });
    t('G12', '乱击：走 cardUsed 触发集智', logHas(g, /集智/), `集智=${logHas(g, /集智/)}`);
  }

  // G11 丈八：响应【杀】时两张手牌当【杀】打出
  {
    const g = game([{ name: '甲', skills: [], hp: 4 }, { name: '乙', skills: [], hp: 4 }]);
    const p = g.players[0];
    const a = C('tao', 'heart', 5), b = C('shan', 'club', 6);
    p.hand = [a, b];
    p.equips.weapon = Object.assign(C('zhangba', 'spade', 12), { type: 'equip', subtype: 'weapon', range: 3 });
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'sha') return (req.options || []).find((o) => o.skill === 'zhangba') || null;
      return null;
    };
    const r = await g.askForSha(p, {});
    t('G11', '丈八：响应杀可两张手牌当杀', !!r && p.hand.length === 0 && logHas(g, /丈八蛇矛/),
      `返回=${!!r} 手牌=${p.hand.length} 日志=${(g.logs || []).map((l) => l.text).slice(-3).join('|')}`);
  }

  // G13 蛊惑：响应【闪】时任意手牌可声明为闪
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0];
    const c = C('tao', 'club', 5);
    p.hand = [c];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return (req.options || []).find((o) => o.skill === 'guhuo') || null;
      if (req.type === 'chooseOption' && /蛊惑/.test(req.reason || '')) return 'no';
      return null;
    };
    const ok = await g.askForShan(p, {});
    t('G13', '蛊惑：响应闪可用任意手牌声明', ok === true && p.hand.length === 0 && logHas(g, /蛊惑/),
      `生效=${ok} 手牌=${p.hand.length} 日志=${(g.logs || []).map((l) => l.text).slice(-4).join('|')}`);
  }

  // L-D1 双将：副将技能连营与主将技能合并后，最后一张无懈仍触发
  {
    const g = game([{ name: '陆逊', skills: ['lianying', 'rende'], hp: 3 }, { name: '甲', hp: 4 }]);
    g.dualMode = true;
    const p = g.players[0], q = g.players[1];
    p.secondGeneral = { id: 901, name: '刘备', kingdom: '蜀', hp: 4, skills: ['rende'] };
    const wx = C('wuxie', 'spade', 13);
    p.hand = [wx];
    g.deck = [C('sha', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'wuxie' ? { cardId: wx.id, as: 'wuxie' } : null);
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    t('L-D1', '双将：连营合并技能仍触发', p.hand.length === 1 && logHas(g, /连营/),
      `手牌=${p.hand.length}（应1）连营=${logHas(g, /连营/)}`);
  }

  // L-D2 双将：副将卧龙的火计与主将集智合并，转化锦囊触发集智
  {
    const g = game([{ name: '黄月英', skills: ['jizhi', 'huoji'], hp: 3 }, { name: '甲', hp: 4 }]);
    g.dualMode = true;
    const p = g.players[0], q = g.players[1];
    p.secondGeneral = { id: 902, name: '卧龙诸葛亮', kingdom: '蜀', hp: 3, skills: ['huoji', 'kanpo'] };
    const red = C('tao', 'heart', 5);
    p.hand = [red];
    g.deck = [C('sha', 'club', 2)];
    g.handler = async (pl, req) => (req.type === 'chooseCards' ? [red] : null);
    await g.useVirtualCard(p, [red], 'huogong', 'huoji', [q]);
    t('L-D2', '双将：集智+火计合并触发', logHas(g, /集智/), `集智=${logHas(g, /集智/)}`);
  }

  // ================= 技能语音（1.1.0 复核4，真实入口，不直接调技能函数）=================
  // S1 看破当无懈：isNullified（无懈路径）
  {
    const g = game([{ name: '卧龙', skills: ['huoji', 'kanpo'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    adoptGeneral(p, 37);
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    g.deck = [C('tao', 'club', 2)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'wuxie')
      ? (req.options || []).find((o) => o.skill === 'kanpo') : null;
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    const hits = skillLogs(g, '看破');
    const rec = (g.recent || []).filter((r) => r.kind === 'use' && r.card === 'wuxie').pop();
    t('S1', '看破当无懈：恰好 1 条技能战报 + recent.skill', hits.length === 1 && hits[0].text.indexOf(g.nameOf(p) + ' 发动【看破】') === 0 && !!(rec && rec.skill === 'kanpo'),
      `命中=${hits.length} 文本=${hits.map((h) => h.text).join('|') || '无'} recent.skill=${rec && rec.skill}`);
  }
  // S2 武圣当杀：useVirtualCard（使用转化路径，界关羽）
  {
    const g = game([{ name: '关羽', skills: ['j_wusheng', 'j_yijue'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    adoptGeneral(p, 300);
    const red = C('tao', 'heart', 8);
    p.hand = [red];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    await g.useVirtualCard(p, [red], 'sha', 'j_wusheng', [q]);
    const hits = skillLogs(g, '武圣');
    const rec = (g.recent || []).filter((r) => r.kind === 'use' && r.card === 'sha').pop();
    t('S2', '武圣当杀：恰好 1 条技能战报 + recent.skill', hits.length === 1 && !!(rec && rec.skill === 'j_wusheng'),
      `命中=${hits.length} 文本=${hits.map((h) => h.text).join('|') || '无'} recent.skill=${rec && rec.skill}`);
  }
  // S3 倾国当闪：askForShan（打出响应路径，副将甄姬）
  {
    const g = game([{ name: '刘备', skills: ['rende', 'jijiang'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    adoptGeneral(p, 1);
    p.secondGeneral = realGeneralById(21);
    p.skills = ['rende', 'jijiang', 'qingguo', 'luoshen'];
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'shan')
      ? (req.options || []).find((o) => o.skill === 'qingguo') : null;
    const ok = await g.askForShan(p, {});
    const hits = skillLogs(g, '倾国');
    // 复核5 X2：打出响应从 use 改成 respond（同一次 commitResponse 只推一条）
    const rec = (g.recent || []).filter((r) => r.kind === 'respond' && r.card === 'shan').pop();
    t('S3', '倾国当闪：恰好 1 条技能战报 + recent.skill', ok === true && hits.length === 1 && !!(rec && rec.skill === 'qingguo'),
      `ok=${ok} 命中=${hits.length} recent.skill=${rec && rec.skill}`);
  }
  // S4 急救救人：askForPeach（求桃路径）
  {
    const g = game([{ name: '华佗', skills: ['jijiu', 'qingnang'], hp: 3 }, { name: '甲', hp: 4 }], { currentSeat: 1 });
    const p = g.players[0], q = g.players[1];
    adoptGeneral(p, 22);
    p.hand = [C('shan', 'heart', 2)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao')
      ? (req.options || []).find((o) => o.skill === 'jijiu') : null;
    const saved = await g.askForPeach(p, q);
    const hits = skillLogs(g, '急救');
    t('S4', '急救救人：恰好 1 条技能战报', !!saved && hits.length === 1,
      `saved=${!!saved} 命中=${hits.length} 文本=${hits.map((h) => h.text).join('|') || '无'}`);
  }
  // S5 国色当乐不思蜀：useVirtualCard（延时锦囊转化路径）
  {
    const g = game([{ name: '大乔', skills: ['guose', 'liuli'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    adoptGeneral(p, 13);
    const dia = C('sha', 'diamond', 7);
    p.hand = [dia];
    await g.useVirtualCard(p, [dia], 'lebu', 'guose', [q]);
    const hits = skillLogs(g, '国色');
    const rec = (g.recent || []).filter((r) => r.kind === 'use' && r.card === 'lebu').pop();
    t('S5', '国色当乐不思蜀：恰好 1 条技能战报 + recent.skill', hits.length === 1 && !!(rec && rec.skill === 'guose'),
      `命中=${hits.length} recent.skill=${rec && rec.skill}`);
  }

  // 汇总必须在全部用例之后计算（L-D1/L-D2 与技能语音 S 用例同样计入退出码）
  const fails = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY pass=${results.length - fails.length} fail=${fails.length} total=${results.length}`);
  if (fails.length) console.log('FAILED: ' + fails.map((r) => r.id).join(','));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(2); });
