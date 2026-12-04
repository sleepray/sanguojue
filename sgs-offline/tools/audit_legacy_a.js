/* 复核11 R2a（P0）：已知简化逐条实测（只读审计，不改 js/）
 *
 * 每条用例固定 seed / 手牌 / 武将 / 阶段，走真实入口：
 *   skillPhaseHook（阶段开始钩子）、skillTrigger('endPhase'/'afterDamage')、
 *   useSkillAction（主动技）、useVirtualCard / resolveSlash（出牌与结算）。
 * 用例断言的是「当前实际行为」，所以本轮全部 PASS；
 * 「与官方是否一致」写在 cases[].officialMatch，不混进断言。
 *
 * 官方出处优先 3.7.4 解包配置：
 *   /Users/chenlei/WorkBuddy/2026-10-26-13-50-39/sgs_offline/assets/AppCfgData/list6.sgs
 *   → /cha_spell/GameSpells/spell[]，字段 c=技能名、o=官方描述、v=提示文案
 * 其次 list3.sgs /sys_h5_shop/root/itemtips[].e（奇门八阵道具说明，同文案）。
 *
 * 输出：out/tmp/r11/legacy_a.json + legacy_a.md（不提交 git）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 120000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name] || { type: 'basic' };
  return {
    id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null,
    range: def.range || 0, nature: def.nature || 'normal',
    color: (suit === 'heart' || suit === 'diamond') ? 'red' : 'black',
  };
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
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: opt.seed == null ? 42 : opt.seed, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.currentSeat = opt.currentSeat == null ? 0 : opt.currentSeat;
  g.turnCount = 3;
  g.deck = (opt.deck || []).slice();
  g.discardPile = []; g.table = []; g.logs = []; g.recent = [];
  g.pause = async () => {};
  g.emit = () => {};
  g.checkWin = () => {};
  g._asks = [];
  g.handler = opt.handler || (async () => null);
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
  g.judge = async () => ({ card: C('sha', 'spade', 7), color: 'black' });
  return g;
}
const logHas = (g, re) => (g.logs || []).some((l) => re.test(l.text || ''));
const logsOf = (g) => (g.logs || []).map((l) => l.text);
const asksOf = (g, pred) => (g._asks || []).filter(pred);

const results = [];
let cur = null;
function startCase(meta) { cur = Object.assign({ asserts: [], details: [] }, meta); }
function t(name, cond, detail) {
  cur.asserts.push({ name, pass: !!cond });
  cur.details.push(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${detail}`);
  if (!cond) cur.failed = true;
}
function endCase() { results.push(cur); cur = null; }

const SK = (id) => (D.SKILLS[id] || {}).name || id;
const SKEYS = (ids) => (ids || []).map((s) => SK(s));

(async () => {
  // ============================================================
  // L1 巧变：只能出牌阶段？四个阶段开始前都能跳吗？
  // 官方：list6.sgs /cha_spell/GameSpells/spell[121]
  //   「你可以弃置一张手牌并跳过一个阶段（准备阶段和结束阶段除外）……」
  // ============================================================
  {
    const qiaoHandler = (answers) => (pl, req) => {
      if (req.type === 'chooseOption') return answers.opt || 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseTargets') return answers.targets || [1];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'weapon' };
      return null;
    };
    // L1a 判定阶段
    {
      startCase({
        id: 'L1a', item: '巧变', case: '巧变：判定阶段开始时弃1手牌跳过判定',
        setup: 'seed=42；张郃(qiaobian) 手牌[黑桃7杀,红桃3桃]；乙 4血',
        assert: 'skillPhaseHook(judge) 后 p.skip.judge===true、flags.qiaobian===true、手牌 -1、日志含「巧变/判定」',
        official: '你可以弃置一张手牌并跳过一个阶段（准备阶段和结束阶段除外）',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[121]，c=巧变，o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({}) });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
      g.deck = [C('sha', 'club', 2), C('shan', 'diamond', 2)];
      const before = p.hand.length;
      await g.skillPhaseHook(p, 'judge');
      t('判定阶段可跳过', p.skip.judge === true && p.flags.qiaobian === true && p.hand.length === before - 1, `skip.judge=${p.skip.judge} flags=${p.flags.qiaobian} hand=${p.hand.length}→${before - 1}`);
      t('日志含判定阶段', logHas(g, /巧变/) && logHas(g, /判定/), `logs=${logsOf(g).join(' | ')}`);
      endCase();
    }
    // L1b 摸牌阶段
    {
      startCase({
        id: 'L1b', item: '巧变', case: '巧变：摸牌阶段开始时弃1手牌跳过摸牌并各拿两名角色一张手牌',
        setup: 'seed=42；张郃 手牌[杀,桃]；乙 手牌[闪,杀]',
        assert: 'skillPhaseHook(draw) 后 skip.draw===true、手牌净 -1+1、乙手牌 -1',
        official: '若为：摸牌阶段，你可以获得至多两名角色各一张手牌',
        officialSrc: '同上 spell[121] o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({ targets: [1] }) });
      const p = g.players[0], q = g.players[1];
      p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
      q.hand = [C('shan', 'club', 5), C('sha', 'club', 6)];
      const qn = q.hand.length;
      await g.skillPhaseHook(p, 'draw');
      t('摸牌阶段可跳过', p.skip.draw === true && p.flags.qiaobian === true, `skip.draw=${p.skip.draw}`);
      t('获得乙一张手牌', q.hand.length === qn - 1 && p.hand.length === 2, `p.hand=${p.hand.length} q.hand=${q.hand.length}`);
      endCase();
    }
    // L1c 出牌阶段
    {
      startCase({
        id: 'L1c', item: '巧变', case: '巧变：出牌阶段开始时弃1手牌跳过出牌并移动场上一张牌',
        setup: 'seed=42；张郃 手牌[杀,桃]；乙 装备区[青釭剑]',
        assert: 'skillPhaseHook(play) 后 skip.play===true、青釭剑从乙装备区移到张郃装备区',
        official: '若跳过出牌阶段，你可以移动场上的一张牌',
        officialSrc: '同上 spell[121] o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({ targets: [1] }) });
      const p = g.players[0], q = g.players[1];
      p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
      q.equips.weapon = C('qinggang', 'spade', 6);
      const eq = q.equips.weapon;
      // 第一次 chooseTargets=来源(乙 seat1)，第二次 chooseTargets=目的(张郃 seat0)
      let tn = 0;
      g.handler = (pl, req) => {
        if (req.type === 'chooseOption') return 'yes';
        if (req.type === 'chooseCards') return [req.cards[0].id];
        if (req.type === 'chooseTargets') return (++tn === 1 ? [1] : [0]);
        if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'weapon' };
        return null;
      };
      await g.skillPhaseHook(p, 'play');
      t('出牌阶段可跳过', p.skip.play === true && p.flags.qiaobian === true, `skip.play=${p.skip.play}`);
      t('移动场上一张牌', q.equips.weapon === null && p.equips.weapon && p.equips.weapon.id === eq.id, `q.weapon=${q.equips.weapon} p.weapon=${p.equips.weapon && p.equips.weapon.name}`);
      endCase();
    }
    // L1d 弃牌阶段
    {
      startCase({
        id: 'L1d', item: '巧变', case: '巧变：弃牌阶段开始时弃1手牌跳过弃牌',
        setup: 'seed=42；张郃 手牌[杀,桃]',
        assert: 'skillPhaseHook(discard) 后 skip.discard===true、手牌 -1',
        official: '你可以弃置一张手牌并跳过一个阶段（准备阶段和结束阶段除外）',
        officialSrc: '同上 spell[121] o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({}) });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
      await g.skillPhaseHook(p, 'discard');
      t('弃牌阶段可跳过', p.skip.discard === true && p.flags.qiaobian === true && p.hand.length === 1, `skip.discard=${p.skip.discard} hand=${p.hand.length}`);
      endCase();
    }
    // L1e 准备/结束阶段不触发
    {
      startCase({
        id: 'L1e', item: '巧变', case: '巧变：准备/结束阶段不提供跳过',
        setup: 'seed=42；张郃 手牌[杀]',
        assert: 'skillPhaseHook("end") 与 "start" 不产生任何询问、不设置 skip',
        official: '（准备阶段和结束阶段除外）',
        officialSrc: '同上 spell[121] o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({}) });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7)];
      await g.skillPhaseHook(p, 'end');
      await g.skillPhaseHook(p, 'start');
      t('结束/准备阶段无询问', g._asks.length === 0 && !p.skip.end && !p.skip.start, `asks=${g._asks.length} skip=${JSON.stringify(p.skip)}`);
      endCase();
    }
    // L1f 每回合一次
    {
      startCase({
        id: 'L1f', item: '巧变', case: '巧变：每回合限一次（判定跳过后再到摸牌阶段不再询问）',
        setup: 'seed=42；张郃 判定阶段已发动巧变',
        assert: 'flags.qiaobian===true 后 skillPhaseHook(draw) 不再产生 chooseOption',
        official: '（每回合限一次，按项目实现；官方原文未写次数，见备注）',
        officialSrc: 'list6.sgs spell[121] o 字段（未写限一次）；项目用 flags.qiaobian 限一次',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }], { handler: qiaoHandler({}) });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
      g.deck = [C('sha', 'club', 2)];
      await g.skillPhaseHook(p, 'judge');
      g._asks = [];
      await g.skillPhaseHook(p, 'draw');
      t('同回合只一次', g._asks.length === 0 && !p.skip.draw, `asks=${g._asks.length} skip.draw=${p.skip.draw}`);
      endCase();
    }
    // L1g 出牌阶段主动技入口
    {
      startCase({
        id: 'L1g', item: '巧变', case: '巧变：出牌阶段主动技入口是否存在',
        setup: 'seed=42；张郃 手牌[杀]',
        assert: 'buildSkillActions 不生成 qiaobian 主动项（只有阶段钩子路径）',
        official: '官方为「跳过一个阶段」的触发式技能，不是出牌阶段主动技',
        officialSrc: '同上 spell[121] o 字段',
      });
      const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '乙' }]);
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7)];
      const acts = [];
      g.buildSkillActions(p, (a) => acts.push(a));
      t('无主动技入口', !acts.some((a) => a.skill === 'qiaobian'), `actions=${acts.map((a) => a.skill).join(',')}`);
      endCase();
    }
  }

  // ============================================================
  // L2 神速②：时机
  // 官方：list6.sgs spell[72] c=神速
  //   「你可以：1.跳过判定阶段和摸牌阶段；2.跳过出牌阶段并弃置一张装备牌。
  //     当你执行以上一项后，你视为使用一张无距离限制的【杀】。」
  // ============================================================
  {
    // L2a 判定阶段只问①，不问②
    {
      startCase({
        id: 'L2a', item: '神速②', case: '神速②：判定阶段不询问（②只在摸牌阶段开始）',
        setup: 'seed=42；夏侯渊(shensu) 装备[青釭剑]；乙 4血',
        assert: 'skillPhaseHook(judge) 且对①答「不发动」时，不出现 discardEquip 询问、不设置 skip.play',
        official: '2.跳过出牌阶段并弃置一张装备牌',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[72]，c=神速，o 字段',
      });
      const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '乙' }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'no' : null),
      });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7)];
      p.equips.weapon = C('qinggang', 'spade', 6);
      await g.skillPhaseHook(p, 'judge');
      const disc = asksOf(g, (r) => r.type === 'response' && r.need === 'discardEquip');
      t('判定阶段不问②', disc.length === 0 && !p.skip.play && !p.flags.shensu2Used, `discardEquip asks=${disc.length} skip.play=${p.skip.play}`);
      endCase();
    }
    // L2b 摸牌阶段触发②
    {
      startCase({
        id: 'L2b', item: '神速②', case: '神速②：摸牌阶段开始时弃装备、跳过出牌、视为无距离杀',
        setup: 'seed=42；夏侯渊 装备[青釭剑]、手牌[杀]；乙 4血无闪',
        assert: 'skillPhaseHook(draw) 后 skip.play===true、shensu2Used===true、青釭剑进弃牌堆、乙 -1 体力',
        official: '2.跳过出牌阶段并弃置一张装备牌。当你执行以上一项后，你视为使用一张无距离限制的【杀】。',
        officialSrc: '同上 spell[72] o 字段',
      });
      const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '乙' }], {
        handler: (pl, req) => {
          if (req.type === 'chooseOption') return 'yes';
          if (req.type === 'response' && req.need === 'discardEquip') return { cardId: g.players[0].equips.weapon.id };
          if (req.type === 'chooseTargets') return [1];
          if (req.type === 'response' && req.need === 'shan') return null;
          return null;
        },
      });
      const p = g.players[0], q = g.players[1];
      p.hand = [C('sha', 'spade', 7)];
      p.equips.weapon = C('qinggang', 'spade', 6);
      const eqId = p.equips.weapon.id;
      g.deck = [C('sha', 'club', 2)];
      await g.skillPhaseHook(p, 'draw');
      t('摸牌阶段触发②', p.skip.play === true && p.flags.shensu2Used === true, `skip.play=${p.skip.play} used=${p.flags.shensu2Used}`);
      t('弃置装备并造成伤害', p.equips.weapon === null && g.discardPile.some((c) => c.id === eqId) && q.hp === 3, `weapon=${p.equips.weapon} q.hp=${q.hp}`);
      endCase();
    }
    // L2c 无装备不触发
    {
      startCase({
        id: 'L2c', item: '神速②', case: '神速②：没有装备牌时不询问',
        setup: 'seed=42；夏侯渊 无装备、手牌[杀]；乙 4血',
        assert: 'skillPhaseHook(draw) 不产生 chooseOption/response',
        official: '弃置一张装备牌（无装备则不能执行）',
        officialSrc: '同上 spell[72] o 字段',
      });
      const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '乙' }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
      });
      const p = g.players[0];
      p.hand = [C('sha', 'spade', 7)];
      await g.skillPhaseHook(p, 'draw');
      t('无装备不询问', g._asks.length === 0 && !p.skip.play && !p.flags.shensu2Used, `asks=${g._asks.length}`);
      endCase();
    }
  }

  // ============================================================
  // L3 乱武：能否出属性【杀】
  // 官方：list6.sgs spell[117] c=乱武
  //   「限定技，出牌阶段，你可以令所有其他角色依次选择一项：
  //     1.对其距离最近的另一名角色使用一张【杀】；2.失去1点体力。」
  // ============================================================
  {
    startCase({
      id: 'L3', item: '乱武', case: '乱武：被令角色可打出属性【杀】（火杀）并按其属性结算',
      setup: 'seed=42；贾诩(luanwu) 4血；乙 手牌[红桃火杀,梅花闪]；乙最近角色=贾诩',
      assert: '乙对贾诩打出火杀：resolveSlash 收到 vc.name==="huosha"、vc.nature==="fire"，贾诩 -1 体力',
      official: '1.对其距离最近的另一名角色使用一张【杀】',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[117]，c=乱武，o 字段',
    });
    const g = game([{ name: '贾诩', skills: ['luanwu'] }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseTargets') return [0]; // 乙最近 = 贾诩
        if (req.type === 'response' && req.need === 'sha') return { cardId: g.players[1].hand[0].id };
        if (req.type === 'response' && req.need === 'shan') return null;
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    q.hand = [C('huosha', 'heart', 4), C('shan', 'club', 2)];
    g.deck = [C('sha', 'club', 9)];
    let captured = null;
    const orig = g.resolveSlash.bind(g);
    g.resolveSlash = async (src, vc, tg) => { captured = { src: src.seat, name: vc.name, nature: vc.nature }; return orig(src, vc, tg); };
    await g.useSkillAction(p, { skill: 'luanwu', cards: [], targets: [] });
    t('属性杀按火属性结算', captured && captured.name === 'huosha' && captured.nature === 'fire', `captured=${JSON.stringify(captured)}`);
    t('火杀造成伤害', p.hp === 3, `贾诩 hp=${p.hp}（应3）`);
    endCase();
  }

  // ============================================================
  // L4 连营：最后一张手牌是装备牌、被装备时是否触发
  // 官方：list6.sgs spell[58] c=连营「当你失去最后的手牌后，你可以摸一张牌。」
  // ============================================================
  {
    startCase({
      id: 'L4', item: '连营', case: '连营：最后一张手牌是装备牌，装备后触发摸牌',
      setup: 'seed=42；陆逊(lianying) 手牌[青釭剑]；牌堆顶[杀]',
      assert: 'useVirtualCard 装备青釭剑后：装备区=青釭剑、手牌=1（连营摸1）、日志含连营',
      official: '当你失去最后的手牌后，你可以摸一张牌。',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[58]，c=连营，o 字段',
    });
    const g = game([{ name: '陆逊', skills: ['lianying'] }, { name: '乙' }]);
    const p = g.players[0];
    p.hand = [C('qinggang', 'spade', 6)];
    const card = p.hand[0];
    g.deck = [C('sha', 'club', 2)];
    await g.useVirtualCard(p, [card], 'qinggang', null, []);
    t('装备后手牌为1（摸1）', p.equips.weapon && p.equips.weapon.id === card.id && p.hand.length === 1, `weapon=${p.equips.weapon && p.equips.weapon.name} hand=${p.hand.length}`);
    t('日志含连营', logHas(g, /连营/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L5 崩坏：随机还是玩家选
  // 官方：list6.sgs spell[110] c=崩坏
  //   「锁定技，结束阶段，若你不是体力值最小的角色，你失去1点体力或减少1点体力上限。」
  // ============================================================
  {
    // L5a 玩家选择：减上限
    {
      startCase({
        id: 'L5a', item: '崩坏', case: '崩坏：由玩家选择「减体力上限」',
        setup: 'seed=42；董卓(bengqiang) 5/5 体力；乙 3血；结束阶段',
        assert: 'skillTrigger("endPhase") 询问 chooseOption[yes=减上限/no=失去体力]，选 yes 后 maxHp=4、hp=5',
        official: '你失去1点体力或减少1点体力上限（玩家选择）',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[110]，c=崩坏，o 字段',
      });
      const g = game([{ name: '董卓', skills: ['bengqiang'], hp: 5, maxHp: 5 }, { name: '乙', hp: 3 }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
      });
      const p = g.players[0];
      await g.skillTrigger('endPhase', p);
      const opt = asksOf(g, (r) => r.type === 'chooseOption');
      t('是玩家选择而非随机', opt.length === 1 && opt[0].options.map((o) => o.id).join(',') === 'yes,no', `asks=${opt.length} ids=${opt[0] && opt[0].options.map((o) => o.id)}`);
      t('选减上限生效', p.maxHp === 4 && p.hp === 5, `hp/maxHp=${p.hp}/${p.maxHp}`);
      endCase();
    }
    // L5b 玩家选择：失去体力
    {
      startCase({
        id: 'L5b', item: '崩坏', case: '崩坏：由玩家选择「失去1点体力」',
        setup: 'seed=42；董卓 5/5；乙 3血；结束阶段，选项选 no',
        assert: '选 no 后 hp=4、maxHp=5',
        official: '你失去1点体力或减少1点体力上限（玩家选择）',
        officialSrc: '同上 spell[110] o 字段',
      });
      const g = game([{ name: '董卓', skills: ['bengqiang'], hp: 5, maxHp: 5 }, { name: '乙', hp: 3 }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'no' : null),
      });
      const p = g.players[0];
      await g.skillTrigger('endPhase', p);
      t('选失去体力生效', p.hp === 4 && p.maxHp === 5, `hp/maxHp=${p.hp}/${p.maxHp}`);
      endCase();
    }
    // L5c 体力最小则不触发
    {
      startCase({
        id: 'L5c', item: '崩坏', case: '崩坏：体力值最小时不触发',
        setup: 'seed=42；董卓 3/5；乙 3血（并列最小）',
        assert: 'skillTrigger("endPhase") 不产生 chooseOption',
        official: '若你不是体力值最小的角色',
        officialSrc: '同上 spell[110] o 字段',
      });
      const g = game([{ name: '董卓', skills: ['bengqiang'], hp: 3, maxHp: 5 }, { name: '乙', hp: 3 }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
      });
      const p = g.players[0];
      await g.skillTrigger('endPhase', p);
      t('非最小才触发', g._asks.length === 0 && p.hp === 3 && p.maxHp === 5, `asks=${g._asks.length}`);
      endCase();
    }
  }

  // ============================================================
  // L6 据守：摸牌数/翻面是否固定
  // 官方：list6.sgs spell[73] c=据守「结束阶段开始时，你可以摸三张牌并翻面。」
  // ============================================================
  {
    startCase({
      id: 'L6', item: '据守', case: '据守：结束阶段固定摸3张并翻面（无数量选择）',
      setup: 'seed=42；曹仁(jushou) 手牌0；牌堆10张',
      assert: 'skillTrigger("endPhase") 后手牌=3、flipped=true；只询问一次 yes/no，不询问数量',
      official: '结束阶段开始时，你可以摸三张牌并翻面。',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[73]，c=据守，o 字段',
    });
    const deck = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4), C('sha', 'spade', 5),
      C('sha', 'spade', 6), C('sha', 'spade', 7), C('sha', 'spade', 8), C('sha', 'spade', 9), C('sha', 'spade', 10)];
    const g = game([{ name: '曹仁', skills: ['jushou'] }, { name: '乙' }], {
      deck, handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
    });
    const p = g.players[0];
    await g.skillTrigger('endPhase', p);
    const opt = asksOf(g, (r) => r.type === 'chooseOption');
    t('固定摸3张', p.hand.length === 3, `hand=${p.hand.length}`);
    t('固定翻面', p.flipped === true, `flipped=${p.flipped}`);
    t('不询问数量', opt.length === 1 && opt[0].options.map((o) => o.id).join(',') === 'yes,no', `asks=${opt.length}`);
    endCase();
  }

  // ============================================================
  // L7 化身 / 新生
  // 官方：list6.sgs spell[134] c=化身 / spell[135] c=新生
  //   化身「游戏开始时，你随机获得两张武将牌作为「化身」牌，然后展示其中一张，
  //        获得此「化身」牌上的一个技能。回合开始时和回合结束后，你可以替换展示的
  //        「化身」牌及因此获得的技能。」
  //   新生「当你受到1点伤害后，你可以获得一张新的「化身」牌。」
  // ============================================================
  {
    // L7a 化身牌数量
    {
      startCase({
        id: 'L7a', item: '化身', case: '化身：游戏开始时随机获得2张化身牌',
        setup: 'seed=42；左慈(huashen,xinsheng)',
        assert: 'initHuashen 后 marks.huashen.options.length===2',
        official: '你随机获得两张武将牌作为「化身」牌',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[134]，c=化身，o 字段',
      });
      const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'] }, { name: '乙' }]);
      const p = g.players[0];
      g.initHuashen(p);
      t('化身牌=2', p.marks.huashen && p.marks.huashen.options.length === 2, `options=${p.marks.huashen && p.marks.huashen.options.length}`);
      endCase();
    }
    // L7b 技能只取一个 + 性别/势力
    {
      startCase({
        id: 'L7b', item: '化身', case: '化身：展示一张化身牌、只获得该牌上的一个技能，性别/势力随之变化',
        setup: 'seed=42；左慈；展示第1张化身牌',
        assert: 'ensureHuashenSkill 后 p.skills 新增且只新增1个技能；p.gender/p.kingdom 等于该化身牌',
        official: '展示其中一张，获得此「化身」牌上的一个技能',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[134]，c=化身，o 字段；性别/势力见 BWIKI 左慈页（抓取 2026-12-03）',
      });
      const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'] }, { name: '乙' }], {
        handler: (pl, req) => {
          if (req.type === 'chooseOption') return req.options[0].id;
          return null;
        },
      });
      const p = g.players[0];
      g.initHuashen(p);
      const opt = p.marks.huashen.options[0];
      const before = p.skills.slice();
      await g.ensureHuashenSkill(p);
      const added = p.skills.filter((s) => !before.includes(s));
      t('只获得1个技能', added.length === 1 && p.marks.huashen.options[0].skill === added[0], `added=${added} skill=${p.marks.huashen.options[0].skill}`);
      t('性别/势力随化身牌', p.gender === opt.general.gender && p.kingdom === opt.general.kingdom, `gender=${p.gender}/${opt.general.gender} kingdom=${p.kingdom}/${opt.general.kingdom}`);
      endCase();
    }
    // L7c 限定/觉醒/主公技排除
    {
      startCase({
        id: 'L7c', item: '化身', case: '化身：限定技/觉醒技/主公技不可作为化身技能',
        setup: '构造化身牌技能集合 [乱武(限定), 志继(觉醒), 护驾(主公), 仁德(普通)]',
        assert: 'huashenSkillIds 只返回 ["rende"]',
        official: '获得此「化身」牌上的一个技能（官方规则排除限定/觉醒/主公技）',
        officialSrc: 'BWIKI 左慈页经典版本「限定技、觉醒技、主公技除外」https://wiki.biligame.com/sgs/左慈（抓取 2026-12-03；页面更新 2026-08-03）；3.7.4 list6.sgs spell[134] o 字段未写明该排除',
      });
      const g = game([{ name: '左慈', skills: ['huashen'] }, { name: '乙' }]);
      const ids = g.huashenSkillIds({ general: { skills: ['luanwu', 'zhiji', 'hujia', 'rende'] } });
      t('排除限定/觉醒/主公技', ids.length === 1 && ids[0] === 'rende', `ids=${ids}`);
      endCase();
    }
    // L7d 新生上限
    {
      startCase({
        id: 'L7d', item: '化身/新生', case: '新生：每受1点伤害获得1张化身牌，上限4张',
        setup: 'seed=42；左慈 已有2张化身牌；连续 5 次 afterDamage(amount=1)',
        assert: '第1/2次后 options=3/4；第3次起不再增加（上限4）',
        official: '当你受到1点伤害后，你可以获得一张新的「化身」牌。（官方未写上限）',
        officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[135]，c=新生，o 字段',
      });
      const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'] }, { name: '乙' }], {
        handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
      });
      const p = g.players[0];
      g.initHuashen(p);
      const seqLen = [];
      for (let i = 0; i < 5; i++) {
        await g.skillTrigger('afterDamage', p, { amount: 1, source: g.players[1] });
        seqLen.push(p.marks.huashen.options.length);
      }
      t('新生每次+1且上限4', seqLen.join(',') === '3,4,4,4,4', `len序列=${seqLen.join(',')}`);
      endCase();
    }
  }

  // ============================================================
  // L8 蛊惑：可声明牌名范围
  // 官方：list6.sgs spell[80] c=蛊惑
  //   「你可以声明一张基本牌或普通锦囊牌的牌名并扣置使用或打出一张手牌……」
  // ============================================================
  {
    startCase({
      id: 'L8', item: '蛊惑', case: '蛊惑：声明范围=全部基本牌+全部普通锦囊，排除装备与延时锦囊',
      setup: 'seed=42；于吉(guhuo) 手牌[桃]；乙 4血无闪；声明【杀】',
      assert: 'chooseOption 选项恰为 CARDS 中 type=basic(6)+trick(12) 的 18 个牌名；不含 lebu/shandian/bingliang/qinggang/chitu',
      official: '你可以声明一张基本牌或普通锦囊牌的牌名',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[80]，c=蛊惑，o 字段',
    });
    const g = game([{ name: '于吉', skills: ['guhuo'] }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption') {
          if (req.reason && /蛊惑/.test(req.reason) && req.options.some((o) => o.id === 'sha')) return 'sha';
          return 'no'; // 质疑者一律不质疑
        }
        if (req.type === 'chooseTargets') return [1];
        if (req.type === 'response' && req.need === 'shan') return null;
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    p.hand = [C('tao', 'heart', 3)];
    g.deck = [C('sha', 'club', 2)];
    await g.useSkillAction(p, { skill: 'guhuo', cards: [p.hand[0].id], targets: [] });
    const declared = asksOf(g, (r) => r.type === 'chooseOption' && r.reason && /蛊惑/.test(r.reason) && r.options.some((o) => o.id === 'sha'));
    const ids = declared.length ? declared[0].options.map((o) => o.id) : [];
    const basic = Object.keys(D.CARDS).filter((n) => D.CARDS[n].type === 'basic');
    const trick = Object.keys(D.CARDS).filter((n) => D.CARDS[n].type === 'trick');
    const expect = basic.concat(trick);
    t('声明范围=基本+普通锦囊', ids.length === expect.length && expect.every((n) => ids.includes(n)), `ids=${ids.length} expect=${expect.length} missing=${expect.filter((n) => !ids.includes(n))}`);
    t('排除装备/延时锦囊', !ids.includes('lebu') && !ids.includes('shandian') && !ids.includes('bingliang') && !ids.includes('qinggang') && !ids.includes('chitu'), `含延时/装备=${ids.filter((n) => ['lebu', 'shandian', 'bingliang', 'qinggang', 'chitu'].includes(n))}`);
    endCase();
  }

  // ============================================================
  // L9 贯石斧：弃掉斧本身后的结算与文案
  // 官方：list6.sgs spell[27] c=贯石斧
  //   o「……你可以弃置两张牌。若如此做，此【杀】依然会造成伤害。」
  //   ae「{Source}发动了【贯石斧】，弃置{Card}强制造成伤害」
  // ============================================================
  {
    startCase({
      id: 'L9', item: '贯石斧', case: '贯石斧：弃置的两张牌可以包含斧本身，且仍造成伤害',
      setup: 'seed=42；甲 装备[贯石斧]、手牌[杀,桃]；乙 手牌[闪]；甲杀乙、乙闪、甲发动斧弃[斧+桃]',
      assert: '乙 -1 体力；斧从装备区进弃牌堆；chooseCards 候选包含斧本身；日志含官方 ae 文案「发动了【贯石斧】…强制造成伤害」',
      official: '当你使用的【杀】被目标角色使用的【闪】抵消后，你可以弃置两张牌。若如此做，此【杀】依然会造成伤害。',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[27]，c=贯石斧，o/ae 字段',
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'response' && req.need === 'shan') return { cardId: g.players[1].hand[0].id };
        if (req.type === 'chooseOption' && req.reason && /贯石斧/.test(req.reason)) return 'yes';
        if (req.type === 'chooseCards' && req.reason && /贯石斧/.test(req.reason)) {
          const axe = g.players[0].equips.weapon;
          const other = g.players[0].hand.find((c) => c.name === 'tao');
          return [axe.id, other.id];
        }
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    const axe = C('guanshi', 'spade', 5);
    p.equips.weapon = axe;
    const sha = C('sha', 'spade', 7);
    p.hand = [sha, C('tao', 'heart', 3)];
    q.hand = [C('shan', 'club', 2)];
    g.deck = [C('sha', 'club', 9)];
    await g.resolveSlash(p, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [q]);
    const pick = asksOf(g, (r) => r.type === 'chooseCards' && r.reason && /贯石斧/.test(r.reason));
    t('候选包含斧本身', pick.length === 1 && pick[0].cards.some((c) => c.id === axe.id), `cards=${pick[0] && pick[0].cards.map((c) => c.name)}`);
    t('弃斧后仍造成伤害', q.hp === 3, `乙 hp=${q.hp}`);
    t('斧进弃牌堆', p.equips.weapon === null && g.discardPile.some((c) => c.id === axe.id), `weapon=${p.equips.weapon}`);
    const officialLine = logsOf(g).some((x) => /发动了【贯石斧】/.test(x) && /强制造成伤害/.test(x));
    t('日志含官方 ae 文案', officialLine === true, `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L10 继往开来：第二个选项
  // 官方：list6.sgs spell[1338] c=继往开来
  //   「出牌阶段，选择一项：1.对自己使用，弃置所有手牌，然后摸等量张牌；
  //     2.将所有手牌当一张普通锦囊牌使用（【炸弹】【继往开来】【进退自如】【攻守兼备】除外）。」
  // ============================================================
  {
    startCase({
      id: 'L10', item: '继往开来', case: '继往开来：选项2「所有手牌当普通锦囊」未实现，只执行选项1',
      setup: 'seed=42；甲 手牌[继往开来,无中,杀]；牌堆3张',
      assert: '使用后不出现 chooseOption 二选一；只执行选项1（使用牌离手后弃剩余2摸2）；日志含「未实现」',
      official: '选择一项：1.……弃置所有手牌，然后摸等量张牌；2.将所有手牌当一张普通锦囊牌使用（……除外）。',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[1338]，c=继往开来，o 字段',
    });
    const g = game([{ name: '甲' }, { name: '乙' }]);
    const p = g.players[0];
    const jw = C('jiwangkailai', 'spade', 6);
    p.hand = [jw, C('wuzhong', 'heart', 7), C('sha', 'spade', 8)];
    g.deck = [C('sha', 'club', 2), C('shan', 'club', 3), C('tao', 'club', 4)];
    const before = p.hand.length;
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, []);
    const opts = asksOf(g, (r) => r.type === 'chooseOption');
    t('弹出二选一询问', opts.length === 1 && (opts[0].options || []).length === 2, `chooseOption asks=${opts.length} options=${(opts[0] && opts[0].options || []).join('/')}`);
    // 牌本身已离手，选项1 弃置剩余 2 张再摸 2 张，故终态手牌 = before - 1
    t('只执行选项1', p.hand.length === before - 1, `hand=${p.hand.length}（原${before}，使用牌离手后剩 ${before - 1}）`);
    t('不再标记未实现', !logHas(g, /未实现/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L11 新1V1 将池：46/50 将逐将技能对照
  // 官方：list1.sgs /character/GameCharacters/character[574..624] 的 j/k 字段（技能 id）
  //       技能名与描述：list6.sgs /cha_spell/GameSpells/spell[] 的 a→c/o
  // 项目：js/data.js NEW_DUEL_GENERALS（7 晋）+ NEW_DUEL_BASE_NAMES（39 基础）
  // ============================================================
  {
    startCase({
      id: 'L11', item: '新1V1将池', case: '新1V1：46 名可用武将逐将技能对照（官方新1V1版本 vs 项目实现）',
      setup: 'js/game.js:206-215 draftPool() duelPool==="new1v1"；data.js:333-380。官方 list1.sgs character[574..624] 共 51 条（含同名司马懿 2 条），项目取 46 将',
      assert: '逐将列出：项目技能、官方新1V1技能、缺/多/版本差异；合计 46 将',
      official: 'list1.sgs character[574..624]（官方新1V1 50 人，含 1 个重复司马懿）；技能名 list6.sgs spell[]',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list1.sgs → /character/GameCharacters/character[574..624]，j/k 字段；list6.sgs → /cha_spell/GameSpells/spell[]，a/c/o 字段',
    });
    const officialNew = {
      '曹操': ['奸雄'], '司马懿': ['反馈', '鬼才'], '夏侯惇': ['刚烈'], '张辽': ['突袭'],
      '许褚': ['裸衣', '挟缠'], '郭嘉': ['天妒', '遗计'], '甄姬': ['洛神', '倾国'],
      '夏侯渊': ['神速', '肃资'], '徐晃': ['断粮'], '曹仁': ['据守'], '典韦': ['强袭'],
      '刘备': ['仁望'], '关羽': ['武圣', '虎威'], '张飞': ['咆哮'], '诸葛亮': ['观星', '空城'],
      '赵云': ['龙胆'], '马超': ['铁骑', '骁袭'], '黄月英': ['集智', '藏机'], '黄忠': ['烈弓'],
      '魏延': ['狂骨'], '姜维': ['挑衅'], '孟获': ['再起', '蛮裔'], '祝融': ['烈刃', '蛮裔'],
      '孙权': ['制衡'], '甘宁': ['奇袭'], '吕蒙': ['慎拒', '博图'], '黄盖': ['苦肉'],
      '周瑜': ['英姿', '反间'], '大乔': ['国色', '婉容'], '陆逊': ['谦逊', '连营'],
      '孙尚香': ['枭姬', '姻礼'], '孙坚': ['英魂'], '小乔': ['天香', '红颜'], '周泰': ['不屈'],
      '华佗': ['急救', '普济'], '吕布': ['无双'], '貂蝉': ['闭月', '翩仪'], '庞德': ['猛进', '骁袭'],
      '张角': ['雷击', '鬼道'],
      '张虎乐綝': ['袭爵'], '夏侯徽': ['宜室', '识度'], '司马师': ['夷灭', '泰然'],
      '司马昭': ['筹伐', '昭然'], '王元姬': ['宴戏'], '杜预': ['三陈', '昭讨'], '张春华': ['慧识', '清冷'],
    };
    const versionNotes = {
      '周泰': '不屈版本不同：项目=经典77（扣体力后置牌判定），官方新1V1=466（濒死时置「创」并回复至1点）',
      '魏延': '狂骨版本不同：项目=界295（造成伤害后回复或摸牌），官方新1V1=4068（造成伤害后判定黑则回血）；另多奇谋',
      '夏侯渊': '神速(73)一致；缺「肃资」(4056)',
      '徐晃': '经典版技能表为「断粮+截辎」（复核12 M1 收录，id=jiezi）；官方新1V1 徐晃仅「断粮」',
      '曹操': '仅多「护驾」主公技：1v1 无其他魏势力，实际不生效',
      '孙权': '仅多「救援」主公技：1v1 无其他吴势力，实际不生效',
      '张角': '仅多「黄天」主公技：1v1 无群势力可交【闪】，实际不生效',
    };
    const pool = [];
    const baseNames = D.NEW_DUEL_BASE_NAMES || [];
    for (const name of baseNames) {
      const g = D.GENERALS.find((x) => x.name === name && x.pack !== '神' && !x.variant);
      if (!g) { pool.push({ name, project: [], official: officialNew[name] || [], missing: officialNew[name] || [], extra: [], status: '缺失武将' }); continue; }
      pool.push({ name, project: SKEYS(g.skills), projectIds: g.skills.slice(), official: officialNew[name] || [] });
    }
    for (const g of (D.NEW_DUEL_GENERALS || [])) {
      pool.push({ name: g.name, project: SKEYS(g.skills), projectIds: g.skills.slice(), official: officialNew[g.name] || [] });
    }
    let same = 0, approx = 0;
    for (const row of pool) {
      const proj = row.project;
      const off = row.official;
      const missing = off.filter((s) => !proj.includes(s));
      const extra = proj.filter((s) => !off.includes(s));
      const note = versionNotes[row.name] || '';
      row.missing = missing; row.extra = extra; row.note = note;
      row.status = (!missing.length && !extra.length && !note) ? '技能一致' : '近似';
      if (row.status === '技能一致') same++; else approx++;
    }
    const inertLord = ['曹操', '孙权', '张角'];
    const functionalApprox = pool.filter((r) => r.status === '近似' && !inertLord.includes(r.name)).length;
    const excluded = ['颜良&文丑', '何进', '牛金', '韩遂', '司马懿(晋)'];
    t('将池合计46将', pool.length === 46, `pool=${pool.length}；官方 51 条，未入池：${excluded.join('、')}`);
    t('逐将已比对', pool.every((r) => r.official && r.official.length), `official缺失=${pool.filter((r) => !r.official.length).map((r) => r.name)}`);
    t('一致+近似=46', same + approx === 46, `一致=${same} 近似=${approx}（其中仅多主公技、1v1 实际不生效 ${inertLord.length} 将；功能性差异 ${functionalApprox} 将）`);
    cur.newDuel = pool;
    cur.newDuelSummary = { total: pool.length, same, approx, inertLord, functionalApprox };
    endCase();
  }

  // ============================================================
  // 结论 / 影响 / 修复字段（与断言分开：断言只证明「当前行为」）
  // ============================================================
  const META = {
    L1a: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（判定阶段可跳过）', impact: '中', impactReason: '巧变是张郃唯一技能，跳过哪个阶段直接决定整回合节奏；1v1 与身份局都常见', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1b: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（摸牌阶段跳过并获得至多两名角色各一张手牌）', impact: '中', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1c: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（出牌阶段跳过并移动场上一张牌）', impact: '中', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1d: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（弃牌阶段可跳过）', impact: '中', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1e: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（准备/结束阶段除外）', impact: '低', impactReason: '仅边界确认', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1f: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（官方「一个阶段」=每回合最多跳一个）', impact: '中', impactReason: '限一次决定能否连跳多个阶段', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L1g: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（触发式，非出牌阶段主动技）', impact: '低', impactReason: '入口形态确认', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L2a: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（②只在摸牌阶段开始）', impact: '中', impactReason: '神速②时机错会多/少一次无距离杀并改变跳过出牌阶段', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L2b: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（弃装备、跳出牌、视为无距离杀）', impact: '中', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L2c: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（无装备不能执行②）', impact: '低', impactReason: '边界确认', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L3: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（可用属性【杀】，按火/雷属性结算）', impact: '中', impactReason: '乱武是贾诩限定技，属性杀影响藤甲/铁索与伤害类型', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L4: { conclusion: '已对齐', commit: '8c35a428', officialMatch: '一致（最后一张手牌被装备也算失去手牌）', impact: '中', impactReason: '连营是陆逊核心过牌，装备牌当最后手牌很常见', fixFile: 'js/game.js', fixType: '机械实现（已实现，区域化修复）' },
    L5a: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（玩家二选一；代码注释「官方为随机选择」已过时，行为本身正确）', impact: '低', impactReason: '董卓（崩坏）在标准/风包出场率低，但选择结果影响生存', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L5b: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（玩家二选一）', impact: '低', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L5c: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（体力值最小不触发）', impact: '低', impactReason: '边界确认', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L6: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（固定摸三张并翻面）', impact: '中', impactReason: '据守是曹仁核心防御，摸牌数/翻面固定与否直接影响强度', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L7a: { conclusion: '已对齐', commit: 'd4f8d739', officialMatch: '一致（2 张化身牌）', impact: '中', impactReason: '化身是左慈唯一玩法，数量/技能/性别势力都影响技能可用性', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L7b: { conclusion: '已对齐', commit: 'd4f8d739', officialMatch: '一致（3.7.4 配置：展示一张、获得一个技能）；性别/势力变化符合 BWIKI 经典版', impact: '中', impactReason: '同上', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L7c: { conclusion: '已对齐', commit: 'd4f8d739', officialMatch: '一致（限定/觉醒/主公技排除）', impact: '中', impactReason: '若排除失效，左慈可拿到限定技，强度失控', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L7d: { conclusion: '仍简化', commit: null, officialMatch: '不一致（官方未写上限，项目硬编码 4 张）', impact: '低', impactReason: '左慈出场率低，且 4 张后新生不再生效只影响长局', fixFile: 'js/skills.js', fixType: '需定口径（是否保留 4 张上限、依据是什么）' },
    L8: { conclusion: '已对齐', commit: '459d543', officialMatch: '一致（基本牌+普通锦囊，排除装备/延时锦囊）', impact: '中', impactReason: '蛊惑可声明范围决定于吉的爆发上限', fixFile: 'js/skills.js', fixType: '机械实现（已实现）' },
    L9: { conclusion: '已对齐', commit: 'R12_M2', officialMatch: '一致（结算+官方 ae 战报）', impact: '低', impactReason: '只影响战报可读性，不影响结算', fixFile: 'js/cards.js', fixType: '机械实现（补一条 ae 文案即可）' },
    L10: { conclusion: '已对齐', commit: 'R12_M2', officialMatch: '一致（二选一；选项2 排除 4 张牌名）', impact: '中', impactReason: '继往开来是斗地主专属牌，选项2 是其核心玩法之一', fixFile: 'js/cards.js', fixType: '机械实现（需补普通锦囊选择与目标，排除 4 张牌名）' },
    L11: { conclusion: '仍简化', commit: null, officialMatch: '近似（25/46 将技能集与官方新1V1 不同）', impact: '高', impactReason: '新1V1 是独立模式，25/46 将技能近似会系统性改变该模式平衡（吕蒙/刘备整套技能不同，夏侯渊等缺专属技能，徐晃多经典版截辎）', fixFile: 'js/data.js、js/skills.js', fixType: '需定口径（逐将补齐新1V1 专属技能，或明确接受近似）' },
  };
  for (const r of results) Object.assign(r, META[r.id] || {});
  // 「影响」指当前遗留差异的影响：已对齐 = 无遗留（低），原风险写进括号备查。
  for (const r of results) {
    if (r.conclusion === '已对齐') {
      r.impact = '低';
      r.impactReason = `已对齐、无遗留差异（原风险：${r.impactReason}）`;
    }
  }

  // ============================================================
  // 汇总输出
  // ============================================================
  const total = results.length;
  const passed = results.filter((r) => !r.failed).length;
  const flat = results.flatMap((r) => r.asserts.map((a) => ({ case: r.id, ...a })));
  const failedAsserts = flat.filter((a) => !a.pass);
  const summary = {
    round: '复核11',
    task: 'R2a 已知简化逐条实测',
    generatedAt: new Date().toISOString(),
    head: '655a2b7',
    cases: total,
    pass: passed,
    fail: total - passed,
    asserts: flat.length,
    assertPass: flat.length - failedAsserts.length,
    conclusions: {
      aligned: results.filter((r) => r.conclusion === '已对齐').length,
      simplified: results.filter((r) => r.conclusion === '仍简化').length,
      bug: results.filter((r) => r.conclusion === '有 bug').length,
    },
    highImpact: results.filter((r) => r.impact === '高').map((r) => r.id),
    newDuel: (results.find((r) => r.id === 'L11') || {}).newDuelSummary || null,
    failedAsserts,
  };

  const outDir = path.join(__dirname, '..', 'out', 'tmp', 'r11');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'legacy_a.json'), JSON.stringify({ summary, cases: results }, null, 2), 'utf8');

  // Markdown
  const align = results.filter((r) => r.conclusion === '已对齐').length;
  const simplified = results.filter((r) => r.conclusion === '仍简化').length;
  const buggy = results.filter((r) => r.conclusion === '有 bug').length;
  const high = results.filter((r) => r.impact === '高').map((r) => `${r.id} ${r.case}`);
  const md = [];
  md.push('# 复核11 R2a（P0）：已知简化逐条实测');
  md.push('');
  md.push(`- HEAD：\`655a2b7\`；生成时间：${summary.generatedAt}`);
  md.push(`- 用例：${summary.cases}；PASS：${summary.pass}；断言：${summary.assertPass}/${summary.asserts}`);
  md.push(`- 结论：已对齐 ${align}、仍简化 ${simplified}、有 bug ${buggy}`);
  md.push(`- 影响高的条目：${high.length ? high.join('；') : '无'}`);
  md.push('- 口径：用例断言「当前实际行为」，故全部 PASS；「与官方是否一致」见每条的 officialMatch 字段。');
  md.push('- 官方出处优先 3.7.4 解包配置 `list6.sgs → /cha_spell/GameSpells/spell[]`（c/o/v 字段）；其次 `list3.sgs` 奇门八阵道具说明。');
  md.push('');
  md.push('## 一、逐条用例');
  md.push('');
  for (const r of results) {
    md.push(`### ${r.id} ${r.case}`);
    md.push('');
    md.push(`- 构造：${r.setup}`);
    md.push(`- 断言：${r.assert}`);
    md.push(`- 当前结果：${r.details.join('；')}`);
    md.push(`- 官方描述：${r.official}`);
    md.push(`- 出处：${r.officialSrc}`);
    md.push(`- 与官方是否一致：${r.officialMatch || '（见结论）'}`);
    md.push(`- 结论：${r.conclusion}${r.commit ? `（commit ${r.commit}）` : ''}`);
    md.push(`- 影响：${r.impact}（${r.impactReason}）`);
    md.push(`- 修复文件：${r.fixFile}；修复类型：${r.fixType}`);
    md.push('');
  }
  md.push('## 二、新1V1 将池逐将对照');
  md.push('');
  md.push('> 「技能一致」指技能集与官方新1V1 配置（list1.sgs 的 j/k 技能 id → list6.sgs 技能名）相同；具体结算细节不在本条范围内，见各技能既有回归与 R2b。');
  md.push('');
  md.push('| 武将 | 项目技能 | 官方新1V1技能 | 缺失 | 多出 | 结论 | 备注 |');
  md.push('| --- | --- | --- | --- | --- | --- | --- |');
  const nd = results.find((r) => r.id === 'L11');
  for (const row of nd.newDuel) {
    md.push(`| ${row.name} | ${row.project.join('/') || '—'} | ${row.official.join('/')} | ${row.missing.join('/') || '—'} | ${row.extra.join('/') || '—'} | ${row.status} | ${row.note || '—'} |`);
  }
  md.push('');
  md.push(`合计：${nd.newDuelSummary.total} 将，技能一致 ${nd.newDuelSummary.same}，近似 ${nd.newDuelSummary.approx}（其中仅多主公技、1v1 实际不生效 ${nd.newDuelSummary.inertLord.length} 将；功能性差异 ${nd.newDuelSummary.functionalApprox} 将）。`);
  md.push('');
  fs.writeFileSync(path.join(outDir, 'legacy_a.md'), md.join('\n'), 'utf8');

  for (const r of results) {
    for (const d of r.details) console.log(d);
  }
  console.log(`\n[audit_legacy_a] cases=${total} pass=${passed} fail=${total - passed} asserts=${flat.length} assertPass=${flat.length - failedAsserts.length}`);
  if (failedAsserts.length) {
    console.log('FAILED ASSERTS:', JSON.stringify(failedAsserts, null, 2));
    process.exitCode = 1;
  }
})().catch((e) => { console.error(e); process.exit(1); });
