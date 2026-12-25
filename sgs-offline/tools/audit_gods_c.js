/* 神曹操(205)/神吕布(206) 技能自测：只读引擎 + js/gods-c.js，不改仓库文件 */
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
require(path.join(base, 'ai.js'));
require(path.join(base, 'gods-c.js'));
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
    general: { id: 900 + seat, name: spec.name || ('P' + seat), kingdom: spec.kingdom || '群', gender: spec.gender || 'male', hp: maxHp, skills: spec.skills || [], pack: 'x' },
    kingdom: spec.kingdom || '群', gender: spec.gender || 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: spec.alive !== false,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {},
    revealed: false, givenRende: 0, slashCount: 0, skills: (spec.skills || []).slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.players.forEach((p) => { if (p.role === 'lord') g.lordSeat = p.seat; });
  g.currentSeat = opt.currentSeat == null ? 0 : opt.currentSeat;
  g.turnCount = opt.turnCount == null ? 3 : opt.turnCount;
  g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {};
  g.checkWin = () => {};
  g._asks = [];
  g.handler = async () => null;
  g.ask = async (p, req) => {
    req.player = p; g._asks.push(req); g.pendingRequest = req;
    let r;
    try { r = await g.handler(p, req); } finally { g.pendingRequest = null; }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  return g;
}
const results = [];
function t(id, name, cond, detail) { results.push({ id, name, pass: !!cond }); console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); }
const names = (p) => (p.hand || []).map((c) => c.name).join(',') || '空';
const GEN = (id) => JSON.parse(JSON.stringify(D.GENERALS.find((g) => g.id === id)));

(async () => {
  // ===== T1 飞影：其他角色到神曹操 +1，自己到自己不受影响 =====
  {
    const g = game([{ name: '神曹操', skills: ['shen_guixin', 'shen_feiying'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const cc = g.players[0], other = g.players[1];
    const b2a = g.distance(other, cc), a2b = g.distance(cc, other), self = g.distance(cc, cc);
    t('T1', '飞影：他人→神曹操距离+1', b2a === 2 && a2b === 1 && self === 0,
      `距离 甲→曹操=${b2a}（应2），曹操→甲=${a2b}（应1），曹操→曹操=${self}（应0）`);
  }

  // ===== T2 狂暴：游戏开始时 2 枚「暴怒」 =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_kuangbao', 'shen_wumou', 'shen_wuqian', 'shen_shenfen'], hp: 5, maxHp: 5 }]);
    const p = g.players[0];
    g.initGeneral(p, GEN(206));
    t('T2', '狂暴：开局/选将时获得 2 枚暴怒', p.marks.baonu === 2,
      `神吕布 marks.baonu=${p.marks.baonu}（应2），maxHp=${p.maxHp}`);
    const g2 = game([{ name: '神曹操', skills: ['shen_guixin', 'shen_feiying'], hp: 3, maxHp: 3 }]);
    g2.initGeneral(g2.players[0], GEN(205));
    t('T2b', '狂暴不会发给没有该技能的角色', g2.players[0].marks.baonu == null,
      `神曹操 marks.baonu=${g2.players[0].marks.baonu}（应 undefined）`);
  }

  // ===== T3 狂暴：造成/受到伤害各 +1/点 =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_kuangbao'], hp: 5, maxHp: 5 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    const lv = g.players[0], victim = g.players[1];
    lv.marks.baonu = 2;
    await g.afterDamage(lv, victim, 1, null, 'normal');           // 造成 1 点
    const afterDeal = lv.marks.baonu;
    await g.afterDamage(victim, lv, 2, null, 'normal');           // 受到 2 点
    const afterTake = lv.marks.baonu;
    t('T3', '狂暴：造成1点+1、受到2点+2', afterDeal === 3 && afterTake === 5,
      `造成后=${afterDeal}（应3），再受到2点后=${afterTake}（应5）`);
  }

  // ===== T4o 归心从使用者的下家开始按座次结算 =====
  {
    const g = game([{ name: '甲', skills: [] }, { name: '神曹操', skills: ['shen_guixin'], hp: 3, maxHp: 3 }, { name: '乙', skills: [] }]);
    const cc = g.players[1];
    g.players[0].hand = [C('sha', 'spade', 7)]; g.players[2].hand = [C('tao', 'heart', 3)];
    g.handler = async (p, req) => (req.type === 'chooseOption' && /归心/.test(req.reason || '')) ? 'yes' : null;
    await g.afterDamage(null, cc, 1, null, 'normal');
    t('T4o', '归心：从下家开始依次拿牌', cc.hand.map((c) => c.name).join() === 'tao,sha', cc.hand.map((c) => c.name).join());
  }

  // ===== T4 归心：受伤后获得每名其他角色各一张，然后翻面 =====
  {
    const g = game([
      { name: '神曹操', skills: ['shen_guixin', 'shen_feiying'], hp: 3, maxHp: 3 },
      { name: '甲', skills: [] }, { name: '乙', skills: [] },
    ]);
    const cc = g.players[0], a = g.players[1], b = g.players[2];
    a.hand = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    b.hand = [C('tao', 'heart', 3)];
    b.equips.armor = C('bagua', 'spade', 2);
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /归心/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') {
        const eq = (req.choices || []).find((x) => x.zone === 'equip');
        if (eq) return { zone: 'equip', slot: eq.slot };
        return { zone: 'hand', index: 0 };
      }
      return null;
    };
    await g.afterDamage(null, cc, 1, null, 'normal');
    const got = cc.hand.length;
    const gotEquip = cc.hand.some((c) => c.name === 'bagua');
    // 官方：随机获得每名其他角色区域里的一张牌（不再由神曹操挑选具体牌）
    const bLeft = b.hand.length + Object.values(b.equips).filter(Boolean).length;
    const lostFromA = 2 - a.hand.length;
    t('T4', '归心：每名其他角色随机各得一张并翻面',
      got === 2 && lostFromA === 1 && bLeft === 1 && cc.flipped === true,
      `曹操得牌=${got}（应2），甲失去=${lostFromA}（应1），乙剩余=${bLeft}（应1），曹操翻面=${cc.flipped}`);

    // 选“不发动”：不拿牌、不翻面
    const cc2 = g.players[0];
    cc2.flipped = false; cc2.hand = [];
    g.handler = async (p, req) => (req.type === 'chooseOption' && /归心/.test(req.reason || '')) ? 'no' : null;
    await g.afterDamage(null, cc2, 1, null, 'normal');
    t('T4b', '归心：选择不发动则无效果', cc2.hand.length === 0 && cc2.flipped === false,
      `手牌=${cc2.hand.length}（应0），翻面=${cc2.flipped}（应false）`);
  }

  // ===== T4c 归心 2 点伤害：每点触发一次（拿两次、翻两次回到正面） =====
  {
    const g = game([
      { name: '神曹操', skills: ['shen_guixin'], hp: 3, maxHp: 3 },
      { name: '甲', skills: [] }, { name: '乙', skills: [] },
    ]);
    const cc = g.players[0];
    g.players[1].hand = [C('sha', 'spade', 7), C('shan', 'heart', 2), C('tao', 'diamond', 3)];
    g.players[2].hand = [C('sha', 'club', 9), C('shan', 'diamond', 6), C('tao', 'club', 4)];
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /归心/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand', index: 0 };
      return null;
    };
    await g.afterDamage(null, cc, 2, null, 'normal');
    t('T4c', '归心：受到2点伤害触发2次（翻面两次回正面）',
      cc.hand.length === 4 && cc.flipped === false,
      `曹操得牌=${cc.hand.length}（应4），翻面=${cc.flipped}（应false，翻两次）`);
  }

  // ===== T4d 归心：AI 无应答（askOption 返回空）不崩、不发动 =====
  {
    const g = game([{ name: '神曹操', skills: ['shen_guixin'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const cc = g.players[0];
    g.players[1].hand = [C('sha', 'spade', 7)];
    g.handler = async () => null;
    await g.afterDamage(null, cc, 1, null, 'normal');
    t('T4d', '归心：AI 未应答时不发动且不崩', cc.hand.length === 0 && cc.flipped === false,
      `手牌=${cc.hand.length}（应0），翻面=${cc.flipped}（应false）`);
  }

  // ===== T5 无谋：非延时锦囊扣 1 标记；无标记失去 1 体力 =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_wumou'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }]);
    g.handler = async (p, req) => (req.type === 'chooseOption' && /无谋/.test(req.reason || '') ? 'mark' : null);
    const lv = g.players[0];
    lv.marks.baonu = 1;
    g.deck = [C('shan', 'heart', 2), C('tao', 'diamond', 3), C('sha', 'spade', 5)];
    lv.hand = [C('wuzhong', 'heart', 7)];
    await g.useVirtualCard(lv, [lv.hand[0]], 'wuzhong', null, [lv]);
    const m1 = lv.marks.baonu, hp1 = lv.hp;
    lv.hand = [C('wuzhong', 'heart', 8)];
    await g.useVirtualCard(lv, [lv.hand[0]], 'wuzhong', null, [lv]);
    const m2 = lv.marks.baonu, hp2 = lv.hp;
    t('T5', '无谋：有标记扣1；无标记失去1体力',
      m1 === 0 && hp1 === 4 && m2 === 0 && hp2 === 3,
      `第一次后 marks=${m1}（应0）hp=${hp1}（应4）；第二次后 marks=${m2}（应0）hp=${hp2}（应3）`);

    // 延时锦囊不触发
    const lebu = C('lebu', 'spade', 6);
    lv.hand = [lebu];
    await g.useVirtualCard(lv, [lebu], 'lebu', null, [g.players[1]]);
    t('T5b', '无谋：延时锦囊不扣标记', lv.marks.baonu === 0 && lv.hp === 3,
      `marks=${lv.marks.baonu}（应0）hp=${lv.hp}（应3）`);

    // 铁索重铸不是“使用”，不扣标记/体力
    const tiesuo = C('tiesuo', 'spade', 11);
    lv.hand = [tiesuo];
    g.deck = [C('sha', 'club', 9)];
    await g.useVirtualCard(lv, [tiesuo], 'tiesuo', null, []);
    t('T5c', '无谋：铁索重铸不触发', lv.marks.baonu === 0 && lv.hp === 3 && lv.hand.length === 1,
      `marks=${lv.marks.baonu}（应0）hp=${lv.hp}（应3）手牌=${lv.hand.length}（应1，重铸摸1）`);

    // 锁定技：义绝/铁骑的“非锁定技失效”不影响无谋
    const g2 = game([{ name: '神吕布', skills: ['shen_wumou'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }]);
    g2.handler = async (p, req) => (req.type === 'chooseOption' && /无谋/.test(req.reason || '') ? 'mark' : null);
    const lv2 = g2.players[0];
    lv2.marks.baonu = 1; lv2.flags.noSkills = true;
    g2.deck = [C('shan', 'heart', 2)];
    lv2.hand = [C('wuzhong', 'heart', 9)];
    await g2.useVirtualCard(lv2, [lv2.hand[0]], 'wuzhong', null, [lv2]);
    t('T5d', '无谋为锁定技，标记失效时仍扣标记', lv2.marks.baonu === 0,
      `marks=${lv2.marks.baonu}（应0）`);
  }

  // ===== T6 无前：弃 2 标记 → 拥有无双 + 目标防具无效 =====
  {
    const g = game([
      { name: '神吕布', skills: ['shen_wumou', 'shen_wuqian', 'shen_shenfen'], hp: 5, maxHp: 5 },
      { name: '甲', skills: [], hp: 4, maxHp: 4 },
    ]);
    const lv = g.players[0], tgt = g.players[1];
    lv.marks.baonu = 3;
    tgt.equips.armor = C('tengjia', 'club', 2);
    tgt.hand = [C('shan', 'heart', 2), C('shan', 'diamond', 3)];
    g.turnCount = 7;
    const acts = g.buildPlayActions(lv);
    const act = acts.find((a) => a.kind === 'skill' && a.skill === 'shen_wuqian');
    t('T6a', '无前出现在出牌动作里（暴怒≥2）', !!act,
      `动作=${acts.map((a) => a.skill || a.as || a.kind).join('/')}`);
    g.handler = async (p, req) => {
      if (req.type === 'response' && req.need === 'shan') {
        const opt = (req.options || [])[0];
        return opt ? { cardId: opt.cardId } : null;
      }
      return null;
    };
    await g.useSkillAction(lv, { kind: 'skill', skill: 'shen_wuqian', targets: [tgt.seat] });
    const marksAfter = lv.marks.baonu;
    const hasWs = lv.skills.includes('wushuang');
    const armorFlag = tgt.flags.armorDisabledTurn;
    const shanAsksBefore = g._asks.filter((r) => r.type === 'response' && r.need === 'shan').length;
    // 藤甲本应令普通杀死无效；无前后应正常结算，且无双需要两张闪
    await g.resolveSlash(lv, { id: -77, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [] }, [tgt]);
    const shanAsks = g._asks.filter((r) => r.type === 'response' && r.need === 'shan').length - shanAsksBefore;
    t('T6b', '无前：弃2标记、获得无双、目标防具失效',
      marksAfter === 1 && hasWs && armorFlag === 7 && shanAsks === 2 && tgt.hand.length === 0 && tgt.hp === 4 && tgt.equips.armor && tgt.equips.armor.name === 'tengjia',
      `marks=${marksAfter}（应1）有无双=${hasWs} armorDisabledTurn=${armorFlag}（应7）实际问闪次数=${shanAsks}（无双应2）目标手牌=${tgt.hand.length}（应0）hp=${tgt.hp}（应4，两张闪抵消）防具已还原=${tgt.equips.armor && tgt.equips.armor.name}`);

    // 回合结束清理（用翻面角色的 takeTurn 早退路径触发 finally）
    g.players[1].flipped = true; g.currentSeat = 1;
    await g.takeTurn();
    t('T6c', '无前：回合结束时移除临时无双与防具失效标记',
      !lv.skills.includes('wushuang') && tgt.flags.armorDisabledTurn == null,
      `无双=${lv.skills.includes('wushuang')}（应false）armorDisabledTurn=${tgt.flags.armorDisabledTurn}（应 undefined）`);

    // 标记不足 2 时不提供动作，也不扣标记
    const g2 = game([{ name: '神吕布', skills: ['shen_wuqian'], hp: 5, maxHp: 5 }, { name: '甲', skills: [] }]);
    g2.players[0].marks.baonu = 1;
    const acts2 = g2.buildPlayActions(g2.players[0]);
    await g2.useSkillAction(g2.players[0], { kind: 'skill', skill: 'shen_wuqian', targets: [1] });
    t('T6d', '无前：标记不足时不出现且不生效',
      !acts2.some((a) => a.skill === 'shen_wuqian') && g2.players[0].marks.baonu === 1 && !g2.players[0].skills.includes('wushuang'),
      `动作含无前=${acts2.some((a) => a.skill === 'shen_wuqian')}，marks=${g2.players[0].marks.baonu}，无双=${g2.players[0].skills.includes('wushuang')}`);
  }

  // ===== T7 神愤：6 标记 → 全场 1 伤 + 弃装备 + 弃4手牌 + 自己翻面 =====
  {
    const g = game([
      { name: '神吕布', skills: ['shen_shenfen'], hp: 5, maxHp: 5 },
      { name: '甲', skills: [], hp: 4, maxHp: 4 },
      { name: '乙', skills: [], hp: 4, maxHp: 4 },
    ]);
    const lv = g.players[0], a = g.players[1], b = g.players[2];
    lv.marks.baonu = 6;
    for (const q of [a, b]) {
      q.equips.weapon = C('qinggang', 'spade', 6);
      q.equips.armor = C('bagua', 'spade', 2);
      q.hand = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10), C('sha', 'spade', 11)];
    }
    g.handler = async (p, req) => {
      if (req.type === 'chooseCards') return (req.cards || []).slice(0, req.min || 1);
      return null;
    };
    const acts = g.buildPlayActions(lv);
    t('T7a', '神愤出现在出牌动作里（暴怒≥6）', acts.some((x) => x.skill === 'shen_shenfen'),
      `动作=${acts.map((x) => x.skill || x.as || x.kind).join('/')}`);
    await g.useSkillAction(lv, { kind: 'skill', skill: 'shen_shenfen' });
    const eqLeft = (q) => Object.values(q.equips).filter(Boolean).length;
    t('T7b', '神愤：全场1伤+弃装备+弃4手牌+自己翻面',
      a.hp === 3 && b.hp === 3 && eqLeft(a) === 0 && eqLeft(b) === 0 && a.hand.length === 1 && b.hand.length === 1 &&
      lv.flipped === true && lv.used.shen_shenfen === true && lv.marks.baonu === 0,
      `甲hp=${a.hp}（应3）乙hp=${b.hp}（应3）甲装备=${eqLeft(a)}（应0）乙装备=${eqLeft(b)}（应0）甲手牌=${a.hand.length}（应1）乙手牌=${b.hand.length}（应1）吕布翻面=${lv.flipped}（应true）used=${lv.used.shen_shenfen} marks=${lv.marks.baonu}（应0）`);

    // 限一次：即使补足标记也不再现
    lv.marks.baonu = 6;
    const acts2 = g.buildPlayActions(lv);
    t('T7c', '神愤：本回合已发动过则不再出现', !acts2.some((x) => x.skill === 'shen_shenfen'),
      `动作=${acts2.map((x) => x.skill || x.as || x.kind).join('/')}`);

    // 标记不足 6 不出现
    const g2 = game([{ name: '神吕布', skills: ['shen_shenfen'], hp: 5, maxHp: 5 }, { name: '甲', skills: [] }]);
    g2.players[0].marks.baonu = 5;
    const acts3 = g2.buildPlayActions(g2.players[0]);
    await g2.useSkillAction(g2.players[0], { kind: 'skill', skill: 'shen_shenfen' });
    t('T7d', '神愤：标记不足6时不出现且不生效',
      !acts3.some((x) => x.skill === 'shen_shenfen') && g2.players[0].marks.baonu === 5 && !g2.players[0].used.shen_shenfen,
      `动作含神愤=${acts3.some((x) => x.skill === 'shen_shenfen')}，marks=${g2.players[0].marks.baonu}`);
  }

  // ===== T8 神愤 + 狂暴：造成伤害的每点给神吕布回 1 枚暴怒 =====
  {
    const g = game([
      { name: '神吕布', skills: ['shen_kuangbao', 'shen_shenfen'], hp: 5, maxHp: 5 },
      { name: '甲', skills: [], hp: 4, maxHp: 4 }, { name: '乙', skills: [], hp: 4, maxHp: 4 },
    ]);
    const lv = g.players[0];
    lv.marks.baonu = 6;
    g.handler = async (p, req) => (req.type === 'chooseCards' ? (req.cards || []).slice(0, req.min || 1) : null);
    await g.useSkillAction(lv, { kind: 'skill', skill: 'shen_shenfen' });
    t('T8', '神愤+狂暴：造成2点伤害获得2枚暴怒', lv.marks.baonu === 2,
      `marks=${lv.marks.baonu}（应2 = 6-6+1+1）`);
  }

  // ===== T9 神愤：AI 未应答时强制弃牌兜底、不崩 =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_shenfen'], hp: 5, maxHp: 5 }, { name: '甲', skills: [], hp: 4, maxHp: 4 }]);
    const lv = g.players[0], a = g.players[1];
    lv.marks.baonu = 6;
    a.hand = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10), C('sha', 'spade', 11)];
    g.handler = async () => null;
    let crashed = null;
    try { await g.useSkillAction(lv, { kind: 'skill', skill: 'shen_shenfen' }); } catch (e) { crashed = e; }
    t('T9', '神愤：AI 无应答时兜底弃4张且不崩', !crashed && a.hand.length === 1 && lv.flipped === true,
      crashed ? `异常=${crashed.message}` : `甲手牌=${a.hand.length}（应1）吕布翻面=${lv.flipped}`);
  }

  // ===== 1.1.4：无前隐藏防具期间目标阵亡，防具照常进弃牌堆 / 可被行殇获得 =====
  for (const xs of [false, true]) {
    const g = game([{ name: '神吕布', skills: ['shen_wuqian'], hp: 5 }, { name: '甲', hp: 1 }, { name: '曹丕', skills: xs ? ['xingshang'] : [] }]);
    const [lv, q, cp] = g.players;
    const armor = C('tengjia', 'spade', 2), sha = C('sha', 'spade', 7);
    lv.marks.baonu = 2; lv.hand = [sha]; q.equips.armor = armor;
    g.handler = async (p, req) => (/行殇/.test(req.reason || '') ? 'yes' : null);
    await g.useSkillAction(lv, { skill: 'shen_wuqian', targets: [1] });
    await g.useVirtualCard(lv, [sha], 'sha', null, [q]);
    const inDis = g.discardPile.filter((c) => c.id === armor.id).length, inCp = cp.hand.filter((c) => c.id === armor.id).length;
    t(xs ? 'W10' : 'W9', '无前击杀：防具' + (xs ? '由行殇获得' : '进弃牌堆'), !q.alive && !q.equips.armor && (xs ? inCp === 1 && inDis === 0 : inDis === 1),
      `阵亡=${!q.alive} 死者防具=${q.equips.armor && q.equips.armor.name}（应空）弃牌堆=${inDis} 曹丕手牌=${inCp}`);
  }

  // ===== 1.1.4：神愤从神吕布下家起按座次结算 =====
  {
    const g = game([{ name: 'P0' }, { name: 'P1' }, { name: 'P2' }, { name: '神吕布', skills: ['shen_shenfen'], hp: 5 }, { name: 'P4' }], { currentSeat: 3 });
    const order = [];
    const od = g.damage.bind(g);
    g.damage = async (o) => { order.push(o.target.seat); return od(o); };
    g.players[3].marks.baonu = 6;
    await g.useSkillAction(g.players[3], { skill: 'shen_shenfen' });
    t('W11', '神愤从下家起按座次结算', order.join() === '4,0,1,2', '顺序=' + order.join() + '（应4,0,1,2）');
  }

  // ===== 1.1.4：斗地主地主第二武将为神吕布，也有 2 枚「暴怒」 =====
  for (const second of [206, 2]) {
    const g = new SGS.Game({ mode: 'ddz', seed: 3, humanSeat: -1, packs: ['标准', '神'], onUpdate() {} });
    g.pause = async () => {};
    g.setup();
    g.players.forEach((p, i) => g.initGeneral(p, GEN([1, 4, 5][i])));
    g.buildDeck();
    g.ask = async (p, req) => {
      if (req.type === 'chooseGeneral') return { index: req.candidates.findIndex((x) => x.id === second) };
      if (req.type === 'chooseOption') return req.options[0].id;
      return null;
    };
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    const want = second === 206 ? 2 : 0;
    t(second === 206 ? 'W12' : 'W13', '地主第二将' + (second === 206 ? '神吕布有 2 枚暴怒' : '非神吕布无暴怒'), lord.secondGeneral.id === second && (lord.marks.baonu || 0) === want,
      `第二将=${lord.secondGeneral.name} 暴怒=${lord.marks.baonu || 0}（应${want}）`);
  }

  const pass = results.filter((r) => r.pass).length;
  const fails = results.filter((r) => !r.pass);
  console.log(`\nSUMMARY pass=${pass} fail=${fails.length} total=${results.length}`);
  if (fails.length) console.log('FAILED: ' + fails.map((r) => r.id).join(','));
  // ===== 无谋：无懈可击也触发（统一入口） =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_wumou'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }]);
    const lv = g.players[0], foe = g.players[1];
    lv.marks.baonu = 1;
    const wx = C('wuxie', 'spade', 13);
    lv.hand = [wx];
    g.handler = async (p, req) => {
      if (req.type === 'response' && req.need === 'wuxie') return { cardId: wx.id, as: 'wuxie' };
      if (req.type === 'chooseOption' && /无谋/.test(req.reason || '')) return 'mark';
      return null;
    };
    const card = { name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [], virtual: false };
    await g.isNullified(card, lv, foe);
    t('T7', '无谋：无懈可击也触发（统一使用入口）', lv.marks.baonu === 0 && lv.hp === 4 && lv.hand.length === 0,
      `marks=${lv.marks.baonu}（应0）hp=${lv.hp}（应4）手牌=${lv.hand.length}（应0）`);
  }

  // ===== 无前：目标只能是其他角色 =====
  {
    const g = game([{ name: '神吕布', skills: ['shen_wuqian'], hp: 5, maxHp: 5 }, { name: '甲', skills: [] }]);
    const lv = g.players[0];
    lv.marks.baonu = 3;
    const acts = g.buildPlayActions(lv).filter((a) => a && a.skill === 'shen_wuqian');
    const cands = acts.length ? (acts[0].targetCandidates || []) : [];
    t('T8', '无前：目标不含自己', acts.length === 1 && cands.indexOf(lv.seat) < 0 && cands.indexOf(1) >= 0,
      `候选=${JSON.stringify(cands)}（不应含${lv.seat}，应含1）`);
  }

  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e && e.stack || e); process.exit(2); });
