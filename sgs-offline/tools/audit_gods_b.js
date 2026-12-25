/* 神周瑜 / 神诸葛亮（gods-b.js）引擎自测 —— 不入库 */
const path = require('path');
const ROOT = path.join(__dirname, '..');
const base = path.join(ROOT, 'js');
require(path.join(base, 'skilldesc.js'));
require(path.join(base, 'data.js'));
require(path.join(base, 'game.js'));
require(path.join(base, 'cards.js'));
require(path.join(base, 'skills.js'));
require(path.join(base, 'gods-a.js'));
require(path.join(base, 'gods-b.js'));
require(path.join(base, 'gods-c.js'));
require(path.join(base, 'gods-b.js'));
require(path.join(base, 'ai.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
let seq = 5000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name];
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color, nature: def.nature || 'normal' };
};
function P(spec, seat) {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat, name: spec.name || ('P' + seat), role: spec.role || 'loyalist', isHuman: false,
    general: { id: 900 + seat, name: spec.name || ('P' + seat), kingdom: '神', gender: 'male', hp: maxHp, skills: spec.skills || [], pack: 'x' },
    kingdom: '神', gender: 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {},
    revealed: false, givenRende: 0, slashCount: 0, skills: (spec.skills || []).slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.players.forEach((p) => { if (p.role === 'lord') g.lordSeat = p.seat; });
  g.currentSeat = 0; g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {}; g.checkWin = () => {};
  g._asks = []; g._damages = [];
  g.handler = async () => null;
  g.ask = async (p, req) => {
    req.player = p; req._askerAlive = p.alive; g._asks.push(req);
    g.pendingRequest = req;
    let r;
    try { r = await g.handler(p, req); } finally { g.pendingRequest = null; }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || g.allCardsOf(p).find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  const od = g.damage.bind(g);
  g.damage = async (o) => {
    g._damages.push({ source: o && o.source && o.source.name, target: o && o.target && o.target.name, amount: o && o.amount, nature: o && o.nature });
    return od(o);
  };
  g.rng = () => 0;
  return g;
}
const results = [];
function t(id, name, cond, detail) {
  results.push({ id, name, pass: !!cond, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail);
}
const names = (p) => p.hand.map((c) => c.name + '/' + c.suit + c.rank).join(',');

(async () => {
  // ---------- 琴音 ----------
  {
    const g = game([{ name: '周瑜', skills: ['shen_qinyin'], hp: 3, maxHp: 4 }, { name: '甲', skills: [], hp: 3, maxHp: 4 }]);
    g.handler = async (p, req) => {
      if (req.type === 'chooseCards' && /弃牌阶段/.test(req.reason || '')) return p.hand.slice(0, 2).map((c) => c.id);
      if (req.type === 'chooseOption' && /琴音/.test(req.reason || '')) return 'heal';
      return null;
    };
    g.players[0].hand = ['sha', 'shan', 'tao', 'sha', 'shan'].map((n, i) => C(n, i === 1 ? 'heart' : 'spade', 7 + i));
    await g.phaseDiscard(g.players[0]);
    t('Y1', '琴音回复：一次弃 2 张手牌后所有角色各回复 1', g.players[0].hp === 4 && g.players[1].hp === 4,
      '官方：所有角色各回复 1 点。实际 hp=' + g.players[0].hp + '/' + g.players[1].hp + '（应 4/4）');
  }
  {
    const g = game([{ name: '周瑜', skills: ['shen_qinyin'], hp: 2, maxHp: 4 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    g.handler = async (p, req) => {
      if (req.type === 'chooseCards' && /弃牌阶段/.test(req.reason || '')) return p.hand.slice(0, 2).map((c) => c.id);
      if (req.type === 'chooseOption' && /琴音/.test(req.reason || '')) return 'lose';
      return null;
    };
    g.players[0].hand = ['sha', 'shan', 'tao', 'sha', 'shan'].map((n, i) => C(n, i === 1 ? 'heart' : 'spade', 7 + i));
    await g.phaseDiscard(g.players[0]);
    t('Y2', '琴音失去：所有角色各失去 1 点体力（非 damage）', g.players[0].hp === 1 && g.players[1].hp === 3 && g._damages.length === 0,
      '官方：失去体力不是伤害。实际 hp=' + g.players[0].hp + '/' + g.players[1].hp + '（应 1/3），damage 次数=' + g._damages.length + '（应 0）');
  }
  {
    const g = game([{ name: '周瑜', skills: ['shen_qinyin'], hp: 2, maxHp: 4 }, { name: '甲', skills: [] }]);
    g.handler = async () => null; // AI/超时未给有效选择
    let err = null;
    try { await g.afterLoseCards(g.players[0], [C('sha', 'spade', 1), C('sha', 'club', 2)], true); } catch (e) { err = e; }
    t('Y3', '琴音：askOption 返回空视为不发动且不崩', !err && g.players[0].hp === 2 && g.players[1].hp === 4,
      '实际未抛错=' + !err + '，hp=' + g.players[0].hp + '/' + g.players[1].hp + '（应不变 2/4）');
  }

  // ---------- 业炎 ----------
  {
    const g = game([
      { name: '周瑜', skills: ['shen_yeyan', 'shen_qinyin'], hp: 4, maxHp: 4 },
      { name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] },
    ]);
    g.handler = async (p, req) => {
      if (req.type === 'chooseTargets' && /业炎/.test(req.reason)) return [1, 2, 3];
      if (req.type === 'chooseOption' && /业炎/.test(req.reason)) return '1';
      return null;
    };
    const act = g.buildPlayActions(g.players[0]).find((a) => a.skill === 'shen_yeyan');
    const okAct = !!act && act.label.indexOf('业炎') >= 0 && act.maxTargets === 3 && act.minTargets === 1;
    await g.executeAction(g.players[0], act);
    t('Y4', '业炎：3 人各 1 点火焰伤害且无代价', okAct && g.players[1].hp === 3 && g.players[2].hp === 3 && g.players[3].hp === 3
      && g.players[0].hp === 4 && g.players[0].hand.length === 0,
      '动作=' + okAct + '，伤害=' + g._damages.map((d) => d.target + ':' + d.amount + '/' + d.nature).join(',') +
      '，目标 hp=' + [1, 2, 3].map((i) => g.players[i].hp).join('/') + '（应 3/3/3），周瑜 hp=' + g.players[0].hp + '（应 4）');
  }
  {
    const g = game([{ name: '周瑜', skills: ['shen_yeyan', 'shen_qinyin'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }]);
    g.players[0].hand = [C('sha', 'spade', 7), C('shan', 'heart', 2)]; // 只有 2 张，花色不足
    g.handler = async (p, req) => {
      if (req.type === 'chooseTargets' && /业炎/.test(req.reason)) return [1];
      if (req.type === 'chooseOption' && /业炎/.test(req.reason)) return '2';
      return null;
    };
    const act = g.buildPlayActions(g.players[0]).find((a) => a.skill === 'shen_yeyan');
    await g.executeAction(g.players[0], act);
    const logText = g.logs.map((l) => l.text).join('\n');
    t('Y5', '业炎：花色不足时回退为每名至多 1 点，不弃 4 张、不失去体力',
      /改为每名目标至多 1 点/.test(logText) && !!g.players[0].once.shen_yeyan && !!g.players[0].used.shen_yeyan
      && g.players[1].hp === 3 && g.players[0].hp === 4 && g.players[0].hand.length === 2 && g._damages.length === 1 && g._damages[0].amount === 1,
      '日志含回退=' + /改为每名目标至多 1 点/.test(logText) + '，once=' + !!g.players[0].once.shen_yeyan +
      '，目标 hp=' + g.players[1].hp + '（应3），手牌=' + names(g.players[0]) + '（应保留 2 张）');
  }
  {
    const g = game([{ name: '周瑜', skills: ['shen_yeyan', 'shen_qinyin'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const hand = [C('sha', 'spade', 7), C('shan', 'heart', 2), C('sha', 'club', 8), C('shan', 'diamond', 3)];
    g.players[0].hand = hand.slice();
    let alloc = 0;
    g.handler = async (p, req) => {
      if (req.type === 'chooseTargets' && /业炎/.test(req.reason)) return [1, 2];
      if (req.type === 'chooseOption' && /业炎/.test(req.reason)) { alloc += 1; return alloc === 1 ? '2' : '0'; }
      if (req.type === 'chooseOption' && /琴音/.test(req.reason)) return null; // 代价弃 4 张会触发琴音，这里不发动
      if (req.type === 'chooseCards' && /业炎/.test(req.reason || '')) return req.cards.map((c) => c.id);
      return null;
    };
    const act = g.buildPlayActions(g.players[0]).find((a) => a.skill === 'shen_yeyan');
    await g.executeAction(g.players[0], act);
    t('Y6', '业炎：花色足够时弃 4 张 + 失去 3 点体力 + 造成 2 点火焰伤害',
      g.discardPile.length === 4 && g.players[0].hand.length === 0 && g.players[0].hp === 1
      && g.players[1].hp === 2 && g.players[2].hp === 4
      && g._damages.length === 1 && g._damages[0].nature === 'fire' && g._damages[0].amount === 2
      && g.players[0].once.shen_yeyan === true && g.players[0].used.shen_yeyan === true,
      '弃牌=' + g.discardPile.length + '（应4），手牌=' + g.players[0].hand.length + '（应0），hp=' + g.players[0].hp +
      '（应1），甲 hp=' + g.players[1].hp + '（应2），乙 hp=' + g.players[2].hp + '（应4），damage=' +
      JSON.stringify(g._damages) + '，once=' + !!g.players[0].once.shen_yeyan);
    const acts = g.buildPlayActions(g.players[0]);
    t('Y7', '业炎：发动后不再出现在出牌阶段动作里（限定技）', !acts.some((a) => a.skill === 'shen_yeyan'),
      '剩余动作数=' + acts.length + '，含业炎=' + acts.some((a) => a.skill === 'shen_yeyan'));
  }

  // ---------- 七星：开局 ----------
  {
    const g = new SGS.Game({ mode: '8p', seed: 42, humanSeat: -1, onUpdate() {} });
    g.setup = () => {
      g.players = [P({ name: '诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], maxHp: 3 }, 0), P({ name: '甲', skills: [] }, 1)];
      g.lordSeat = -1;
    };
    g.draft = async () => {};
    g.mulliganPhase = async () => {};
    g.runLoop = async () => {};
    g.pause = async () => {};
    g.checkWin = () => {};
    g.handler = async () => null;
    await g.start();
    const p = g.players[0];
    const stars = p.marks.stars || [];
    const handIds = new Set(g.players.flatMap((q) => q.hand.map((c) => c.id)));
    const overlap = stars.filter((c) => handIds.has(c.id)).length;
    const totalDeck = D.DECK_STANDARD.length + D.DECK_MANEUVERING.length;
    t('Y8', '七星：开局将牌堆顶 7 张扣置于武将牌上', stars.length === 7 && overlap === 0
      && g.deck.length === totalDeck - 7 - 8 && g.players[0].hand.length === 4 && g.players[1].hand.length === 4,
      '星=' + stars.length + '（应7），与手牌重叠=' + overlap + '（应0），牌堆=' + g.deck.length +
      '（应 ' + (totalDeck - 15) + '），手牌=' + g.players[0].hand.length + '/' + g.players[1].hand.length + '（应4/4）');
  }

  // ---------- 七星：摸牌阶段替换 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_qixing'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.marks.stars = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4), C('sha', 'spade', 5), C('sha', 'spade', 6), C('sha', 'spade', 7)];
    const h0 = C('tao', 'heart', 5); const h1 = C('shan', 'diamond', 6);
    p.hand = [h0, h1];
    g.deck = [C('sha', 'club', 8), C('sha', 'club', 9)];
    g.handler = async (pp, req) => {
      if (req.type === 'chooseOption' && /七星/.test(req.reason)) return 'yes';
      if (req.type === 'chooseCards' && /七星/.test(req.reason)) return [h1.id];
      return null;
    };
    await g.phaseDraw(p);
    t('Y9', '七星：摸牌阶段用 1 张手牌换 1 张星，然后照常摸 2',
      p.hand.length === 4 && p.marks.stars.length === 7 && p.marks.stars.some((c) => c.id === h1.id)
      && p.hand.some((c) => c.id === h0.id) && g.deck.length === 0,
      '手牌=' + names(p) + '（应含桃+1星+2摸=4张），星=' + p.marks.stars.length +
      '（应7，含换入的' + h1.suit + h1.rank + '=' + p.marks.stars.some((c) => c.id === h1.id) + '），牌堆=' + g.deck.length + '（应0）');
  }

  // ---------- 狂风 / 大雾：结束阶段授予 ----------
  {
    const g = game([
      { name: '诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], hp: 3, maxHp: 3 },
      { name: '甲', skills: [] },
    ]);
    const p = g.players[0];
    p.marks.stars = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4)];
    g.turnCount = 1;
    g.handler = async (pp, req) => {
      if (req.type === 'chooseOption' && /狂风/.test(req.reason)) return 'yes';
      if (req.type === 'chooseTargets' && /狂风/.test(req.reason)) return [1];
      if (req.type === 'chooseOption' && /大雾/.test(req.reason)) return '1';
      if (req.type === 'chooseTargets' && /大雾/.test(req.reason)) return [1];
      return null;
    };
    await g.phaseEnd(p);
    const q = g.players[1];
    t('Y10', '狂风+大雾：结束阶段各发动一次，共弃 2 张星并挂标记',
      q.marks.kuangfeng === 1 && q.marks.dawu === 1 && p.marks.stars.length === 2
      && g.discardPile.length === 2 && q.marks.kuangfengFromSeat === 0 && q.marks.kuangfengFromTurn === 1
      && q.marks.dawuFromSeat === 0 && q.marks.dawuFromTurn === 1,
      '狂风=' + q.marks.kuangfeng + '，大雾=' + q.marks.dawu + '，星=' + p.marks.stars.length +
      '（应2），弃牌堆=' + g.discardPile.length + '（应2）');
    // 官方：持续到神诸葛亮的下个回合开始；目标回合结束不清
    g.turnCount = 2;
    await g.phaseEnd(q);
    const kept = q.marks.kuangfeng === 1 && q.marks.dawu === 1;
    g.turnCount = 3;
    await g.phaseStart(p); // 神诸葛亮下回合开始：清除其上一轮授予的标记
    t('Y11', '狂风/大雾：目标回合末保留，神诸葛亮下回合开始清除',
      kept && q.marks.kuangfeng === undefined && q.marks.dawu === undefined && typeof q.marks === 'object',
      '目标回合末保留=' + kept + '，之后 kuangfeng=' + q.marks.kuangfeng + '，dawu=' + q.marks.dawu);
  }

  // ---------- 狂风：火焰伤害 +1 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_kuangfeng'], hp: 3, maxHp: 3 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    const q = g.players[1];
    q.marks.kuangfeng = 1; q.marks.kuangfengFrom = 0;
    await g.damage({ source: g.players[0], target: q, amount: 1, nature: 'fire' });
    const fireHp = q.hp;
    q.hp = 4;
    await g.damage({ source: g.players[0], target: q, amount: 1, nature: 'normal' });
    const normalHp = q.hp;
    t('Y12', '狂风：火焰伤害 +1，非火焰不加成', fireHp === 2 && normalHp === 3,
      '火焰后 hp=' + fireHp + '（应2，1+1），普通后 hp=' + normalHp + '（应3）');
  }

  // ---------- 大雾：防止非雷电伤害 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_dawu'], hp: 3, maxHp: 3 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    const q = g.players[1];
    q.marks.dawu = 1; q.marks.dawuFrom = 0;
    const rNormal = await g.damage({ source: g.players[0], target: q, amount: 1, nature: 'normal' });
    const afterNormal = q.hp;
    const rFire = await g.damage({ source: g.players[0], target: q, amount: 2, nature: 'fire' });
    const afterFire = q.hp;
    await g.damage({ source: g.players[0], target: q, amount: 1, nature: 'thunder' });
    const afterThunder = q.hp;
    t('Y13', '大雾：防止普通/火焰伤害（返回 0），雷电伤害正常', rNormal === 0 && rFire === 0 && afterNormal === 4 && afterFire === 4 && afterThunder === 3,
      '普通返回=' + rNormal + '，火焰返回=' + rFire + '，hp 普通/火焰/雷电后=' + afterNormal + '/' + afterFire + '/' + afterThunder + '（应 4/4/3）');
  }

  // ---------- 大雾 + 狂风 同目标：先 +1 再防止 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_kuangfeng', 'shen_dawu'], hp: 3, maxHp: 3 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    const q = g.players[1];
    q.marks.dawu = 1; q.marks.dawuFrom = 0; q.marks.kuangfeng = 1; q.marks.kuangfengFrom = 0;
    const r = await g.damage({ source: g.players[0], target: q, amount: 1, nature: 'fire' });
    t('Y14', '大雾与狂风同时存在：先 +1 再整次防止', r === 0 && q.hp === 4,
      '返回=' + r + '（应0），hp=' + q.hp + '（应4）');
  }

  // ---------- 琴音：不满足条件不触发 ----------
  {
    const g = game([{ name: '周瑜', skills: ['shen_qinyin'], hp: 2, maxHp: 4 }, { name: '甲', skills: [] }]);
    let asked = 0;
    g.handler = async (p, req) => { if (/琴音/.test(req.reason)) asked += 1; return 'heal'; };
    await g.afterLoseCards(g.players[0], [C('sha', 'spade', 1)], true);                 // 只有 1 张
    await g.afterLoseCards(g.players[0], [C('sha', 'spade', 2), C('sha', 'club', 3)], false, true); // 判定区
    await g.afterLoseCards(g.players[0], [C('sha', 'spade', 4), C('sha', 'club', 5)]);  // 无 fromHand
    t('Y15', '琴音：不足 2 张 / 判定区 / 未标记手牌时不触发', asked === 0 && g.players[0].hp === 2,
      '询问次数=' + asked + '（应0），hp=' + g.players[0].hp + '（应2）');
  }

  // ---------- 七星：空选择（AI min=0 路径）不崩、照常摸 2 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_qixing'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.marks.stars = [1, 2, 3, 4, 5, 6, 7].map((i) => C('sha', 'spade', i));
    p.hand = [C('tao', 'heart', 5)];
    g.deck = [C('sha', 'club', 8), C('sha', 'club', 9)];
    g.handler = async (pp, req) => {
      if (req.type === 'chooseOption' && /七星/.test(req.reason)) return 'yes';
      if (req.type === 'chooseCards' && /七星/.test(req.reason)) return [];
      return null;
    };
    let err = null;
    try { await g.phaseDraw(p); } catch (e) { err = e; }
    t('Y16', '七星：未选牌（AI 空选择）时不崩且照常摸 2', !err && p.hand.length === 3 && p.marks.stars.length === 7 && g.deck.length === 0,
      '抛错=' + (err && err.message) + '，手牌=' + names(p) + '（应 1+2=3），星=' + p.marks.stars.length + '（应7）');
  }

  // ---------- 七星：重复初始化幂等（斗地主双将补挂 / 重开）----------
  {
    const g = game([{ name: '诸葛亮', skills: [], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    g.deck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => C('sha', 'spade', (i % 13) + 1));
    g.ddzMode = true;
    g.players[0].skills = ['shen_qixing']; // 模拟地主双将第二武将
    g.shenInitStars();
    const first = (g.players[0].marks.stars || []).length;
    g.shenInitStars(); // 再来一次不应再扣 7 张
    const second = (g.players[0].marks.stars || []).length;
    t('Y17', '七星：开局初始化幂等，不会重复扣置 7 张', first === 7 && second === 7 && g.deck.length === 3,
      '第一次=' + first + '，第二次=' + second + '（均应7），牌堆余=' + g.deck.length + '（应3）');
  }


  // ---------- 狂风：贴给自己时不会被当回合清理 ----------
  {
    const g = game([{ name: '诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.marks.stars = [1, 2].map((i) => C('sha', 'spade', i));
    g.turnCount = 3;
    g.handler = async (pp, req) => {
      if (req.type === 'chooseOption' && /狂风/.test(req.reason)) return 'yes';
      if (req.type === 'chooseTargets' && /狂风/.test(req.reason)) return [0]; // 目标选自己
      return null;
    };
    await g.phaseEnd(p);
    t('Y18', '狂风：贴给自己时保留到神诸葛亮下回合开始', p.marks.kuangfeng === 1 && p.marks.kuangfengFromSeat === 0 && p.marks.kuangfengFromTurn === 3,
      '自己狂风=' + p.marks.kuangfeng + '（应1），FromSeat=' + p.marks.kuangfengFromSeat + '，FromTurn=' + p.marks.kuangfengFromTurn + '（应0/3）');
  }

  // ---------- T316 业炎：四种花色由玩家自选 ----------
  {
    const g = game([{ name: '神周瑜', skills: ['shen_qinyin', 'shen_yeyan'] }, { name: '甲' }]);
    const p = g.players[0], tgt = g.players[1];
    const cards = [C('sha', 'spade', 3), C('sha', 'heart', 4), C('sha', 'club', 5), C('sha', 'diamond', 6), C('sha', 'spade', 7)];
    p.hand = cards.slice();
    let costAsked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseTargets') return [tgt.seat];
      if (req.type === 'chooseOption' && /业炎/.test(req.reason || '')) return '2';
      if (req.type === 'chooseCards' && /业炎/.test(req.reason || '')) {
        costAsked++;
        const want = new Set(['spade', 'heart', 'club', 'diamond']);
        const picked = [];
        for (const c of req.cards) { if (want.has(c.suit)) { want.delete(c.suit); picked.push(c.id); } }
        return picked;
      }
      return null;
    };
    await g.shenYeyan(p, { targets: [tgt.seat] });
    const paid = p.hand.length === 1;
    t('Y19', '业炎四花色由玩家选择', costAsked === 1 && paid,
      '选牌询问=' + costAsked + '（应1），付代价后手牌=' + p.hand.length + '（应1）');
  }

  // ===== 1.1.4：神诸葛亮阵亡 → 狂风/大雾立即消失，「星」进弃牌堆 =====
  {
    const g = game([{ name: '神诸葛', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], hp: 3, role: 'rebel' }, { name: '甲' }, { name: '乙' }]);
    const [z, a, b] = g.players;
    z.marks.stars = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    const ids = z.marks.stars.map((c) => c.id);
    g.turnCount = 3;
    a.marks.dawu = 1; a.marks.dawuFromSeat = 0; a.marks.dawuFromTurn = 3;
    b.marks.kuangfeng = 1; b.marks.kuangfengFromSeat = 0; b.marks.kuangfengFromTurn = 3;
    await g.kill(z, null);
    t('Y20', '神诸葛亮阵亡：狂风/大雾立即消失', !a.marks.dawu && !b.marks.kuangfeng, '大雾=' + a.marks.dawu + ' 狂风=' + b.marks.kuangfeng + '（都应为空）');
    const hp = a.hp;
    await g.damage({ source: b, target: a, amount: 1 });
    t('Y21', '神诸葛亮阵亡后原大雾角色照常受伤', a.hp === hp - 1, 'hp ' + hp + '→' + a.hp + '（应-1）');
    t('Y22', '神诸葛亮阵亡：「星」置入弃牌堆', (z.marks.stars || []).length === 0 && ids.every((id) => g.discardPile.filter((c) => c.id === id).length === 1),
      '残留星=' + (z.marks.stars || []).length + '（应0），弃牌堆含星=' + ids.filter((id) => g.discardPile.some((c) => c.id === id)).length + '（应2）');
  }
  {
    // 两名来源（如双将）：只清阵亡者自己给的标记
    const g = game([{ name: '神诸葛', skills: ['shen_dawu'], hp: 3 }, { name: '甲' }, { name: '另一神诸葛', skills: ['shen_dawu'] }]);
    g.turnCount = 3;
    g.players[1].marks.dawu = 1; g.players[1].marks.dawuFromSeat = 2; g.players[1].marks.dawuFromTurn = 3;
    await g.kill(g.players[0], null);
    t('Y23', '阵亡只清除自己来源的标记', g.players[1].marks.dawu === 1, '大雾=' + g.players[1].marks.dawu + '（应1）');
  }
  {
    // 失去技能（断肠）后，自己的下个回合开始仍要清除此前给出的标记
    const g = game([{ name: '神诸葛', skills: [], hp: 3 }, { name: '甲' }]);
    g.turnCount = 5;
    g.players[1].marks.dawu = 1; g.players[1].marks.dawuFromSeat = 0; g.players[1].marks.dawuFromTurn = 3;
    await g.phaseStart(g.players[0]);
    t('Y24', '失去技能后标记仍在其下个回合开始时消失', !g.players[1].marks.dawu, '大雾=' + g.players[1].marks.dawu + '（应为空）');
  }

  // ===== 1.1.4：读回选将阶段存档，七星照常扣置 7 张 =====
  {
    const g = new SGS.Game({ mode: '5p', seed: 11, humanSeat: -1, packs: ['标准', '神'], onUpdate() {} });
    g.pause = async () => {};
    g.setup();
    g._draftActive = true; // 模拟读回的选将档：resume() 走 draft → beginPlay，不经过 start()
    g.draft = async function () { this._draftActive = false; this.players.forEach((p, i) => this.initGeneral(p, D.GENERALS.find((x) => x.id === (i === 1 ? 204 : [1, 1, 2, 3, 4][i])))); };
    g.runLoop = async () => {};
    g.agents = g.players.map((_, i) => new SGS.AI(g, i, { speed: 0 }));
    await g.resume();
    const z = g.players[1];
    t('Y25', '读选将档续跑：神诸葛亮有 7 张星', z.skills.includes('shen_qixing') && (z.marks.stars || []).length === 7 && z.hand.length === 4,
      '星=' + (z.marks.stars || []).length + '（应7），手牌=' + z.hand.length + '（应4）');
  }

  // ===== 1.1.4：业炎花色不足 4 种时直接回退，不再要求弃 4 张 =====
  {
    const g = game([{ name: '神周瑜', skills: ['shen_yeyan'], hp: 4 }, { name: '甲' }]);
    const [p, q] = g.players;
    p.hand = [C('sha', 'spade', 7), C('sha', 'club', 7)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /业炎/.test(req.reason || '')) return '2';
      if (req.type === 'chooseCards' && /业炎/.test(req.reason || '')) { asked += 1; return []; }
      return null;
    };
    await g.shenYeyan(p, { targets: [1] });
    const fall = g.logs.filter((l) => /无法支付 4 花色/.test(l.text)).length;
    t('Y26', '业炎花色不足：不弹选牌、只提示一次', asked === 0 && fall === 1 && q.hp === 3 && p.hand.length === 2,
      '选牌询问=' + asked + '（应0），回退提示=' + fall + '（应1），目标hp=' + q.hp + '（应3），手牌=' + p.hand.length + '（应2）');
  }

  // ===== 1.1.4：琴音 / 业炎从神周瑜起按行动顺序结算 =====
  for (const pick of ['lose', 'heal']) {
    const g = game([{ name: 'P0', hp: 3 }, { name: 'P1', hp: 3 }, { name: '神周瑜', skills: ['shen_qinyin'], hp: 3 }, { name: 'P3', hp: 3 }]);
    const order = [];
    const ol = g.loseHp.bind(g), or = g.recover.bind(g);
    g.loseHp = async (p, ...r) => { order.push(p.seat); return ol(p, ...r); };
    g.recover = async (p, ...r) => { order.push(p.seat); return or(p, ...r); };
    g.handler = async (pl, req) => (/琴音/.test(req.reason || '') ? pick : null);
    await g.shenQinyin(g.players[2]);
    t('Y27', '琴音（' + (pick === 'lose' ? '失去' : '回复') + '）从神周瑜起按座次结算', order.join() === '2,3,0,1', '顺序=' + order.join() + '（应2,3,0,1）');
  }
  {
    const g = game([{ name: 'P0' }, { name: 'P1' }, { name: '神周瑜', skills: ['shen_yeyan'], hp: 4 }, { name: 'P3' }]);
    g.handler = async (pl, req) => (/业炎/.test(req.reason || '') ? '1' : null);
    await g.shenYeyan(g.players[2], { targets: [1, 0, 3] });
    const order = g._damages.map((d) => d.target).join();
    t('Y28', '业炎从神周瑜起按座次结算', order === 'P3,P0,P1', '顺序=' + order + '（应P3,P0,P1）');
  }

  const pass = results.filter((r) => r.pass).length;
  const fail = results.length - pass;
  console.log('\nSUMMARY pass=' + pass + ' fail=' + fail + ' total=' + results.length);
  if (fail) process.exitCode = 1;
})().catch((e) => { console.error('FATAL', e); process.exitCode = 2; });
