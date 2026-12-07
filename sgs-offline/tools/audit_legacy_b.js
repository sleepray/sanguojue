/* 复核11 R2b：docs/规则全量复核*.md 遗留条目逐条复测（只读审计，不改 js/css）
 *
 * 条目来源（R2a 已负责的 11 条不重复）：
 *   docs/规则全量复核.md（§2 偏差/待确认行、§4 牌堆）
 *   docs/规则全量复核-武将A.md（§4 注1/注2/注3）
 *   docs/规则全量复核-武将B.md（§4 差异表、§5 FAQ、§6 附录未收录技能）
 *   docs/规则全量复核-武将C.md（§三 差异 1-5、§四 服别差异）
 *   docs/规则全量复核-卡牌.md（§9 D1-D17、§10 待确认）
 *   docs/规则全量复核-技能清单.md（现状文案参照表，本身无差异标记）
 *
 * 口径：
 *  - 用例断言「当前实际行为」，所以断言全部 PASS；「与官方是否一致」写在 officialMatch。
 *  - method=runtime：固定 seed/手牌/武将，直接调真实入口（legalTargetsFor / skillAfterDamage /
 *    useSkillAction / useVirtualCard / shen* 等）；method=static：断言 js/ 源码或 data.js 文案
 *    （适合纯文案类，无法用局面体现）；method=blocked：无法构造，写明原因。
 *  - 官方出处优先 3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[]
 *    （c=技能名、o=官方描述）；卡牌取 BWIKI/规则集 3.0，抓取日 2026-11-23（文档记录）。
 *
 * 输出：out/tmp/r11/legacy_b.json + legacy_b.md
 */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const base = path.join(ROOT, 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c']) {
  require(path.join(base, f + '.js'));
}
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
const SD = globalThis.SGS_SKILL_DESC || {};

let seq = 130000;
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
const asksOf = (g, pred) => (g._asks || []).filter(pred);

const results = [];
let cur = null;
function startCase(meta) { cur = Object.assign({ asserts: [], details: [], blocked: false }, meta); }
function t(name, cond, detail) {
  cur.asserts.push({ name, pass: !!cond });
  cur.details.push(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${detail}`);
  if (!cond) cur.failed = true;
}
function endCase() {
  const r = Object.assign({}, cur);
  r.pass = !r.failed;
  results.push(r);
  cur = null;
}
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const descOf = (nm) => (D.CARDS[nm] && D.CARDS[nm].desc) || '';

// 复核12 M1：12 项官方文案（逐字），来源 docs/1.1.0-规则遗留清单.md
// B-B02/B04/B05/B07/B12/B13/B-C04/C09/C11/C12/C16/B-B22。
// 技能说明取自 3.7.4 list6.sgs spell[] o 字段；卡牌取自 BWIKI/规则集 3.0（抓取 2026-11-23）。
const M1_SD = {
  放逐: '当你受到伤害后，你可以令一名其他角色摸X张牌（X为你已损失的体力值），然后其翻面。',
  再起: '摸牌阶段，若你已受伤，你可以改为亮出牌堆顶X张牌（X为你已损失的体力值），其中每张红桃牌置入弃牌堆，然后你回复等量体力，并获得其余牌。',
  完杀: '锁定技，你的回合内，当一名角色进入濒死状态时，你令除你和其以外的角色不能对其使用【桃】直到此次濒死结算结束。',
  直谏: '出牌阶段，你可以将一张装备牌置入一名其他角色的装备区（不可替换原装备），然后摸一张牌。',
  狂风: '结束阶段，你可以移去一张「星」并选择一名角色，然后直到你的下个回合开始，当该角色受到火焰伤害时，此伤害+1。',
  大雾: '结束阶段，你可以移去任意张「星」并选择等量的角色，然后直到你的下个回合开始，当这些角色受到非雷电伤害时，防止此伤害。',
  天香: '当你受到伤害时，你可以弃置一张红桃手牌，防止此伤害并选择一名其他角色，你选择令其：1.受到伤害来源的1点伤害并摸X张牌（X为其已损失体力值且至多为5）；2.失去1点体力并获得你弃置的牌。',
  截辎: '锁定技，当一名其他角色跳过摸牌阶段后，你摸一张牌。',
};
const M1_CARD = {
  sha: '出牌阶段限一次，你可以选择一名攻击范围内的其他角色，对其造成1点伤害。',
  taoyuan: '出牌阶段，对所有角色使用。每名目标角色回复1点体力。◆对未受伤的角色无效。',
  wugu: '出牌阶段，对所有角色使用。你从牌堆顶亮出等同于现存角色数量的牌，每名目标角色依次选择并获得其中一张，结算结束后剩余牌置入弃牌堆。',
  shandian: '若判定结果为♠2~9，则当前回合角色受到3点无来源的雷电伤害',
  qinglong: '当你使用的【杀】被目标角色使用的【闪】抵消时，你可以对其再使用一张【杀】（无距离限制）。',
};
const m1Skill = (nm) => SD[nm] || '';


(async () => {
  // ============================================================
  // B 组：武将/技能
  // ============================================================

  // B01 断粮（主文档偏差 / 武将B §4；复核13 K1 按 3.7.4 官方版修距离口径）
  {
    startCase({
      id: 'B01', item: '徐晃·断粮', case: '断粮：转化范围与距离口径（复核13 K1 修后）',
      setup: 'seed=42；6 人座次：徐晃(duanliang) 座0 手牌2；乙座1 距离1 手牌0；丙座3 距离3 手牌3；丁座4 距离2 手牌1',
      assert: '距离1可选（乙，手牌少）；q.hand >= p.hand 的远处角色无距离限制可选（丙，距离3）；距离>1 且 q.hand < p.hand 不可选（丁，距离2，验证已删除 maxDist=2 放宽）；转化 test 允许黑色基本/装备牌',
      official: '你可以将一张黑色基本牌或黑色装备牌当【兵粮寸断】使用。你对手牌数不小于你的角色使用【兵粮寸断】无距离限制。',
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[] a=380 c=断粮 o 字段（d=DuanLiang1）',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review13 K1', impact: '低',
      impactReason: '复核13 K1 起按 3.7.4 官方版：距离1照常，对手牌数不小于你的角色无距离限制；删除移动版距离2放宽',
      officialMatch: '一致',
      fixFile: 'js/cards.js legalTargetsFor bingliang 分支', fixType: '机械实现',
    });
    const g = game([{ name: '徐晃', skills: ['duanliang'] }, { name: '乙' }, { name: '丙' }, { name: '丁' }, { name: '戊' }, { name: '己' }]);
    const p = g.players[0], b = g.players[1], c = g.players[3], d = g.players[4];
    p.hand = [C('sha', 'spade', 7), C('shan', 'club', 8)];
    b.hand = [];
    c.hand = [C('shan', 'heart', 2), C('sha', 'club', 9), C('shan', 'diamond', 4)];
    d.hand = [C('shan', 'heart', 5)];
    const seats = g.legalTargetsFor(p, 'bingliang', 'duanliang', [C('sha', 'spade', 7)]);
    t('距离1可选（乙手牌少）', seats.includes(b.seat), `seats=${seats}`);
    t('远处手牌多可选（丙距离3，hand3>=2）', seats.includes(c.seat), `distance(p,丙)=${g.distance(p, c)} hand=${c.hand.length}/${p.hand.length}`);
    t('远处手牌少不可选（丁距离2，hand1<2）', !seats.includes(d.seat), `distance(p,丁)=${g.distance(p, d)} hand=${d.hand.length}/${p.hand.length}`);
    const conv = src('js/cards.js').match(/skill: 'duanliang'.*test: \(c\) => ([^\n]+)/);
    t('转化范围为黑色非锦囊(基本/装备)', !!conv && /basic/.test(conv[1]) && /equip/.test(conv[1]) && /black/.test(conv[1]), conv ? conv[1] : '未匹配');
    endCase();
  }

  // B02 放逐（武将B §4）
  {
    startCase({
      id: 'B02', item: '曹丕·放逐', case: '放逐：摸牌在前、翻面在后（文案已逐字对齐）',
      setup: 'seed=42；曹丕(fangzhu) 0血已损2（maxHp4 hp2），乙座1；skillAfterDamage 触发选乙',
      assert: '选乙后乙手牌 +2（maxHp-hp），乙 flipped=true，日志 announce 顺序为「摸牌并翻面」；skilldesc 逐字为官方原文',
      official: M1_SD.放逐,
      officialSrc: '3.7.4 list6.sgs /cha_spell/GameSpells/spell[] c=放逐 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '引擎顺序已对齐（459d543）；详情文案在复核12 M1 按 list6.sgs 原文改为「摸X张牌，然后其翻面」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js（放逐）', fixType: '机械实现',
    });
    const g = game([{ name: '曹丕', skills: ['fangzhu'], hp: 2, maxHp: 4 }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption') return 'yes';
        if (req.type === 'chooseTargets') return [1];
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    g.deck = [C('sha', 'spade', 2), C('shan', 'club', 3)];
    const askOrder = [];
    const origAsk = g.ask;
    g.ask = async (pl, req) => { askOrder.push(req.type + ':' + (req.reason || '')); return origAsk(pl, req); };
    await g.skillAfterDamage(p, { source: null, amount: 1, card: null });
    t('乙摸2张', q.hand.length === 2, `hand=${q.hand.length}`);
    t('乙翻面', q.flipped === true, `flipped=${q.flipped}`);
    const drawAsk = askOrder.findIndex((s) => /chooseTargets/.test(s));
    t('公告为摸牌并翻面', logHas(g, /摸 \d+ 张牌并翻面/), (g.logs || []).map((l) => l.text).join(' / '));
    t('详情文案逐字为官方「摸牌然后翻面」', m1Skill('放逐') === M1_SD.放逐, (SD['放逐'] || '').slice(0, 48));
    endCase();
  }

  // B03 巨象（主文档待确认 / 武将B §4）
  {
    startCase({
      id: 'B03', item: '祝融·巨象', case: '巨象：结算结束置入弃牌堆时获得',
      setup: 'seed=42；使用者座0（非祝融），祝融(juxiang) 座1；南蛮入侵结算结束进入弃牌堆',
      assert: 'juxiangGain(使用者,[南蛮牌]) 返回 true，南蛮牌进入祝融手牌而非弃牌堆',
      official: '锁定技，①【南蛮入侵】对你无效；②当其他角色使用的【南蛮入侵】结算结束后置入弃牌堆时，你获得之。',
      officialSrc: '3.7.4 list6.sgs /cha_spell/GameSpells/spell[] c=巨象 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: '459d543', impact: '低',
      impactReason: '获得时机就是结算结束置入弃牌堆时，与官方限定一致',
      officialMatch: '一致',
      fixFile: 'js/cards.js:353-364', fixType: '机械实现',
    });
    const g = game([{ name: '使用者' }, { name: '祝融', skills: ['juxiang'] }]);
    const p = g.players[0], q = g.players[1];
    const nanman = C('nanman', 'spade', 7);
    const got = g.juxiangGain(p, [nanman]);
    t('返回已获得', got === true, `got=${got}`);
    t('南蛮进入祝融手牌', q.hand.some((c) => c.id === nanman.id), `hand=${q.hand.map((c) => c.name)}`);
    t('未进弃牌堆', !g.discardPile.some((c) => c.id === nanman.id), `discard=${g.discardPile.length}`);
    endCase();
  }

  // B04 再起（武将B §4）
  {
    startCase({
      id: 'B04', item: '孟获·再起', case: '再起：未受伤不能发动（前置条件；文案已逐字对齐）',
      setup: 'seed=42；孟获(zaiqi) hp4/maxHp4 未受伤；skillPhaseHook(draw)',
      assert: '未受伤时不出现【再起】询问、不发动；改成 hp3 后才询问；skilldesc 逐字含「若你已受伤」前置',
      official: M1_SD.再起,
      officialSrc: '3.7.4 list6.sgs spell[] c=再起 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '引擎已实现「若你已受伤」前置；详情文案在复核12 M1 按官方原文补齐前置与红桃牌置入弃牌堆的顺序',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js（再起）', fixType: '机械实现',
    });
    const g = game([{ name: '孟获', skills: ['zaiqi'] }, { name: '乙' }]);
    const p = g.players[0];
    g.deck = [C('sha', 'spade', 2), C('shan', 'club', 3), C('tao', 'heart', 4)];
    await g.skillDrawPhase(p);
    t('未受伤不询问再起', asksOf(g, (r) => /再起/.test(r.reason || '')).length === 0, `asks=${g._asks.length}`);
    p.hp = 3;
    g._asks = [];
    await g.skillDrawPhase(p);
    t('受伤后询问再起', asksOf(g, (r) => /再起/.test(r.reason || '')).length > 0, `asks=${g._asks.filter((r) => /再起/.test(r.reason || '')).length}`);
    t('详情文案逐字含「若你已受伤」前置', m1Skill('再起') === M1_SD.再起, (SD['再起'] || '').slice(0, 48));
    endCase();
  }

  // B05 完杀（主文档待确认 / 武将B §4）
  {
    startCase({
      id: 'B05', item: '贾诩·完杀', case: '完杀：仅除贾诩与其本人外不能用桃',
      setup: 'seed=42；当前回合角色座0=贾诩(wansha)，濒死座1，求桃者座2（有桃）；askForPeach(座2, 座1)',
      assert: '座2 的 askForPeach 返回 null 并写「完杀」日志；贾诩本人或濒死者本人不受限',
      official: '锁定技，你的回合内，当一名角色进入濒死状态时，你令除你和其以外的角色不能对其使用【桃】直到此次濒死结算结束。',
      officialSrc: '3.7.4 list6.sgs spell[] c=完杀 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '引擎作用对象已对齐；详情文案在复核12 M1 按官方原文改为「除你和其以外」，并补「直到此次濒死结算结束」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js（完杀）', fixType: '机械实现',
    });
    const g = game([{ name: '贾诩', skills: ['wansha'] }, { name: '濒死' }, { name: '求桃者' }], { currentSeat: 0 });
    const cur = g.players[0], dying = g.players[1], healer = g.players[2];
    g.handler = async (pl, req) => (req.type === 'response' && req.options && req.options.length ? { cardId: req.options[0].cardId } : null);
    dying.hp = 0; healer.hand = [C('tao', 'heart', 3)]; cur.hand = [C('tao', 'diamond', 5)];
    const r1 = await g.askForPeach(healer, dying);
    t('外人不能用桃', r1 === null && logHas(g, /完杀/), `r=${r1 ? 'card' : 'null'} log=${logHas(g, /完杀/)}`);
    const r2 = await g.askForPeach(cur, dying);
    t('贾诩本人可用桃', !!r2, `r=${r2 ? 'card' : 'null'}`);
    t('详情文案逐字为官方「除你和其以外」', m1Skill('完杀') === M1_SD.完杀, (SD['完杀'] || '').slice(0, 48));
    endCase();
  }

  // B06 激昂（武将B §4）
  {
    startCase({
      id: 'B06', item: '孙策·激昂', case: '激昂：使用/成为目标触发，打出不触发',
      setup: 'seed=42；孙策(jiang) 座0 空手牌；jiangTrigger(红杀,use) / (黑杀,use) / (决斗,target)',
      assert: '红杀 use 询问并摸1；黑杀不询问；决斗 target 询问并摸1；打出 side 不在函数入口内（仅 use/target 两路）',
      official: '当你使用【决斗】或红色【杀】指定目标后，或成为【决斗】或红色【杀】的目标后，你可以摸一张牌。',
      officialSrc: '3.7.4 list6.sgs spell[] c=激昂 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: '961b5a6', impact: '低',
      impactReason: '触发点（指定目标后/成为目标后）与「可以」都和官方一致，打出不触发',
      officialMatch: '一致',
      fixFile: 'js/cards.js:585-601', fixType: '机械实现',
    });
    const mk = () => game([{ name: '孙策', skills: ['jiang'] }, { name: '乙' }], {
      handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
    });
    let g = mk(); let p = g.players[0]; g.deck = [C('sha', 'club', 2)];
    const okRed = await g.jiangTrigger(p, { name: 'sha', color: 'red' }, 'use');
    t('红杀使用触发并摸1', okRed === true && p.hand.length === 1, `ok=${okRed} hand=${p.hand.length}`);
    g = mk(); p = g.players[0];
    const okBlack = await g.jiangTrigger(p, { name: 'sha', color: 'black' }, 'use');
    t('黑杀不触发', okBlack === false && p.hand.length === 0, `ok=${okBlack}`);
    g = mk(); p = g.players[0]; g.deck = [C('sha', 'club', 2)];
    const okDuel = await g.jiangTrigger(p, { name: 'juedou', color: 'black' }, 'target');
    t('决斗成为目标触发', okDuel === true && p.hand.length === 1, `ok=${okDuel}`);
    endCase();
  }

  // B07 直谏（武将B §4）
  {
    startCase({
      id: 'B07', item: '张昭张纮·直谏', case: '直谏：目标装备槽已有装备时不可替换',
      setup: 'seed=42；张昭张纮(zhijian) 手牌[青釭剑]，乙座1 装备区空 → 发动成功；再给乙同槽[寒冰剑] 后重试',
      assert: '第一次乙 weapon=青釭剑、张昭摸1；第二次乙 weapon 仍是青釭剑（不替换）且日志含「不可替换」；skilldesc 逐字含该括号',
      official: M1_SD.直谏,
      officialSrc: '3.7.4 list6.sgs spell[] c=直谏 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '引擎已实现「不可替换原装备」；详情文案在复核12 M1 按官方原文补「（不可替换原装备）」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js（直谏）', fixType: '机械实现',
    });
    const g = game([{ name: '张昭张纮', skills: ['zhijian'] }, { name: '乙' }]);
    const p = g.players[0], q = g.players[1];
    g.deck = [C('sha', 'club', 2)];
    const qinggang = C('qinggang', 'spade', 6);
    p.hand = [qinggang];
    await g.useSkillAction(p, { skill: 'zhijian', cards: [qinggang.id], targets: [1] });
    t('空槽置入成功并摸1', q.equips.weapon && q.equips.weapon.id === qinggang.id && p.hand.length === 1, `weapon=${q.equips.weapon && q.equips.weapon.name} hand=${p.hand.length}`);
    const hanbing = C('hanbing', 'spade', 2);
    p.hand = [hanbing];
    await g.useSkillAction(p, { skill: 'zhijian', cards: [hanbing.id], targets: [1] });
    t('已有装备不替换', q.equips.weapon.id === qinggang.id && p.hand.length === 1, `weapon=${q.equips.weapon.name}`);
    t('日志写明不可替换', logHas(g, /不可替换/), (g.logs || []).map((l) => l.text).join(' / '));
    t('详情文案逐字含「不可替换原装备」', m1Skill('直谏') === M1_SD.直谏, (SD['直谏'] || '').slice(0, 48));
    endCase();
  }

  // B08 武神（主文档偏差 / 武将B §4）
  {
    startCase({
      id: 'B08', item: '神关羽·武神', case: '武神 II：红桃杀无距离、不计次数、造成伤害后摸1',
      setup: 'seed=42；神关羽(shen_wushen) 座0 vs 乙座3（距离3，攻击范围1）；手牌[红桃杀 rank7]',
      assert: 'legalTargetsFor 含座3（无距离限制）；cardActionFor 带 ignoreSlashLimit；红桃杀造成伤害后摸1',
      official: '锁定技，①你的♥️手牌均视为【杀】；②你使用♥️【杀】无距离与次数限制，然后此【杀】造成伤害后，你摸一张牌。',
      officialSrc: '3.7.4 list6.sgs spell[] c=武神 o 字段（II 版）；武将B §4 引 BWIKI 神关羽页现行正文',
      method: 'runtime',
      conclusion: '已对齐', commit: 'd4f8d73', impact: '低',
      impactReason: 'II 版三项（无距离、不计次数、伤害后摸牌）都已在 gods-a.js 实现',
      officialMatch: '一致（采用 II 版）',
      fixFile: 'js/gods-a.js:20-100；js/cards.js:257、876', fixType: '机械实现',
    });
    const g = game([{ name: '神关羽', skills: ['shen_wushen'] }, { name: '甲' }, { name: '乙' }, { name: '丙' }]);
    const p = g.players[0], far = g.players[3];
    const heart = C('sha', 'heart', 7);
    p.hand = [heart];
    p.equips.weapon = C('qinggang', 'spade', 6); // range 2，仍够不到距离3
    const seats = g.legalTargetsFor(p, 'sha', 'shen_wushen', [heart]);
    t('红桃杀无距离限制', seats.includes(far.seat), `dist=${g.distance(p, far)} seats=${seats}`);
    p.slashCount = 1;
    const actNo = g.cardActionFor(p, [heart], 'sha', null);
    const act = g.cardActionFor(p, [heart], 'sha', 'shen_wushen', { ignoreSlashLimit: true });
    t('红桃杀不受次数限制（普通杀已不可用）', actNo === null && !!act, `noSkill=${actNo === null} wushen=${!!act}`);
    g.deck = [C('shan', 'club', 2)];
    const vc = { id: heart.id, name: 'sha', type: 'basic', suit: 'heart', color: 'red', cards: [heart], _wushen: true, nature: 'normal' };
    p.hand = []; g.table.push(vc);
    far.hp = 4; far.hand = [];
    await g.resolveSlash(p, vc, [far]);
    t('造成伤害后摸1', p.hand.length === 1, `hand=${p.hand.length} farHp=${far.hp}`);
    endCase();
  }

  // B09 武魂（武将B §4 / §5 FAQ）
  {
    startCase({
      id: 'B09', item: '神关羽·武魂', case: '武魂：梦魇最多者判定，非桃即死；有桃免责',
      setup: 'seed=42；神关羽(shen_hun) 座0 阵亡；乙座1 有梦魇3、丙座2 有梦魇1；判定依次为【杀】/【桃】',
      assert: '判定【杀】→ 乙阵亡、丙存活；判定【桃】→ 乙存活',
      official: '锁定技，当你死亡时，令拥有最多「梦魇」标记的一名角色进行判定，若结果不为【桃】，该角色死亡。',
      officialSrc: '3.7.4 list6.sgs spell[] c=武魂 o 字段；FAQ：并列最多由神关羽选（武将B §5-3）',
      method: 'runtime',
      conclusion: '已对齐', commit: 'a25d1aa / b7a7a82', impact: '低',
      impactReason: '判定与致死、桃免责、并列自选、终局不发动均已实现',
      officialMatch: '一致',
      fixFile: 'js/gods-a.js:110-205', fixType: '机械实现',
    });
    let g = game([{ name: '神关羽', skills: ['shen_hun'], alive: false }, { name: '乙' }, { name: '丙' }]);
    let q = g.players[1];
    q.marks.mengyan = 3; g.players[2].marks.mengyan = 1;
    await g.shenHunResolve(g.players[0]);
    t('非桃判定致死', q.alive === false, `alive=${q.alive}`);
    g = game([{ name: '神关羽', skills: ['shen_hun'], alive: false }, { name: '乙' }, { name: '丙' }]);
    q = g.players[1]; q.marks.mengyan = 3; g.players[2].marks.mengyan = 1;
    g.judge = async () => ({ card: C('tao', 'heart', 4), color: 'red' });
    await g.shenHunResolve(g.players[0]);
    t('桃判定免责', q.alive === true, `alive=${q.alive}`);
    endCase();
  }

  // B10 琴音（主文档偏差 / 武将B §4）
  {
    startCase({
      id: 'B10', item: '神周瑜·琴音', case: '琴音：弃牌阶段结束时，本阶段弃置≥2 张手牌才可发动',
      setup: 'seed=42；神周瑜(shen_qinyin) 座0 hp2/maxHp3，乙座1 hp2；discardPhaseHandLost=2，选「回复」',
      assert: 'shenQinyinEnd 返回 true，全体各回复1；discardPhaseHandLost=1 时不发动',
      official: '弃牌阶段结束时，若你本阶段弃置过至少两张手牌，你可以选择一项：1.令所有角色回复1点体力；2.令所有角色失去1点体力。',
      officialSrc: '3.7.4 list6.sgs spell[] c=琴音 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'b5cdbe7 / d4f8d73', impact: '低',
      impactReason: '时机已从「一次弃置≥2」改为「弃牌阶段结束且本阶段累计≥2」，与官方一致',
      officialMatch: '一致',
      fixFile: 'js/game.js:1880；js/gods-b.js:81-88', fixType: '机械实现',
    });
    const g = game([{ name: '神周瑜', skills: ['shen_qinyin'], hp: 2, maxHp: 3 }, { name: '乙', hp: 2, maxHp: 4 }], {
      handler: (pl, req) => (req.type === 'chooseOption' ? (req.options || []).some((o) => o.id === 'heal') ? 'heal' : 'yes' : null),
    });
    const p = g.players[0], q = g.players[1];
    p.flags.discardPhaseHandLost = 2;
    const ok = await g.shenQinyinEnd(p);
    t('≥2 张发动并全体回复', ok === true && p.hp === 3 && q.hp === 3, `ok=${ok} hp=${p.hp}/${q.hp}`);
    p.flags.discardPhaseHandLost = 1;
    const no = await g.shenQinyinEnd(p);
    t('少于2张不发动', no === false, `ok=${no}`);
    endCase();
  }

  // B11 七星（主文档待确认 / 武将B §4）
  {
    startCase({
      id: 'B11', item: '神诸葛亮·七星', case: '七星：开局替换 + 摸牌阶段结束时替换',
      setup: 'seed=42；神诸葛亮(shen_qixing) marks.stars=[3张]、手牌[2张]；shenQixingSwap 选 1 张替换',
      assert: '星数不变、手牌数不变，1 张手牌进星堆、1 张星进手牌；phaseDraw 末尾会调用 shenQixingSwap',
      official: '游戏开始时，你将牌堆顶的七张牌扣置于你的武将牌上，称为「星」，然后你可以用任意张手牌替换等量的「星」（摸牌阶段结束时，你可以用任意张手牌替换等量的「星」）。',
      officialSrc: '3.7.4 list6.sgs spell[] c=七星 o 字段；武将B §4 引 BWIKI 神诸葛亮页',
      method: 'runtime',
      conclusion: '已对齐', commit: 'd4f8d73', impact: '低',
      impactReason: '开局替换与「摸牌阶段结束时」替换都已实现，FAQ 缺一手问答不影响实现',
      officialMatch: '一致（官方 FAQ 缺，但正文实现一致）',
      fixFile: 'js/gods-b.js:300-350', fixType: '机械实现',
    });
    const g = game([{ name: '神诸葛亮', skills: ['shen_qixing'] }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption') return 'yes';
        if (req.type === 'chooseCards') return req.cards.length ? [req.cards[0].id] : null;
        return null;
      },
    });
    const p = g.players[0];
    const s1 = C('sha', 'spade', 2), s2 = C('shan', 'club', 3), s3 = C('tao', 'heart', 4);
    p.marks.stars = [s1, s2, s3];
    const h1 = C('wuzhong', 'diamond', 7), h2 = C('guohe', 'spade', 3);
    p.hand = [h1, h2];
    await g.shenQixingSwap(p);
    t('星数不变', p.marks.stars.length === 3, `stars=${p.marks.stars.length}`);
    t('手牌数不变', p.hand.length === 2, `hand=${p.hand.length}`);
    t('发生交换', p.marks.stars.some((c) => c.id === h1.id) && p.hand.some((c) => c.id === s1.id), `stars=${p.marks.stars.map((c) => c.name)} hand=${p.hand.map((c) => c.name)}`);
    const phaseDrawSrc = src('js/gods-b.js');
    t('摸牌阶段末尾触发替换', /proto\.phaseDraw[\s\S]{0,400}shenQixingSwap/.test(phaseDrawSrc), 'gods-b.js phaseDraw→shenQixingSwap');
    endCase();
  }

  // B12 狂风（主文档待确认 / 武将B §4）
  {
    startCase({
      id: 'B12', item: '神诸葛亮·狂风', case: '狂风：移去1张星，目标火伤+1，持续到「你的下个回合开始」',
      setup: 'seed=42；神诸葛亮(shen_kuangfeng) marks.stars=[2张]，选乙座1；乙受火焰伤害1',
      assert: '乙 marks.kuangfeng=1、星-1；乙受火伤实际 -2 点（1+1）；神诸葛回合开始清标记；skilldesc/公告逐字为「直到你的下个回合开始」',
      official: M1_SD.狂风,
      officialSrc: '3.7.4 list6.sgs spell[] c=狂风 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '行为（+1 火伤、你的下回合开始清除）已对齐；详情与公告文案在复核12 M1 改为「直到你的下个回合开始」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js、js/gods-b.js（狂风公告）', fixType: '机械实现',
    });
    const g = game([{ name: '神诸葛亮', skills: ['shen_kuangfeng'] }, { name: '乙' }, { name: '丙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption') return 'yes';
        if (req.type === 'chooseTargets') return [1];
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    p.marks.stars = [C('sha', 'spade', 2), C('shan', 'club', 3)];
    await g.shenKuangfeng(p);
    t('标记已挂且星-1', q.marks.kuangfeng === 1 && p.marks.stars.length === 1, `mark=${q.marks.kuangfeng} stars=${p.marks.stars.length}`);
    const hpBefore = q.hp;
    await g.damage({ source: null, target: q, amount: 1, nature: 'fire', reason: '测试火焰伤害' });
    t('火焰伤害+1', q.hp === hpBefore - 2, `hp ${hpBefore}→${q.hp}`);
    const gone = /clearShenMarksForOwner/.test(src('js/gods-b.js'));
    t('标记在神诸葛回合开始清除', gone, `clearShenMarksForOwner=${gone}`);
    t('详情文案逐字为官方「当该角色」', m1Skill('狂风') === M1_SD.狂风, (SD['狂风'] || '').slice(0, 48));
    t('公告不再写「直到其下回合结束」', !/直到其下回合结束/.test(src('js/gods-b.js')) && /【狂风】[\s\S]{0,200}直到你的下个回合开始/.test(src('js/gods-b.js')), 'gods-b.js 狂风公告');
    endCase();
  }

  // B13 大雾（主文档待确认 / 武将B §4）
  {
    startCase({
      id: 'B13', item: '神诸葛亮·大雾', case: '大雾：移去X张星，等量角色防非雷电伤害',
      setup: 'seed=42；神诸葛亮(shen_dawu) marks.stars=[2张]，选 X=1、目标乙；乙受普通/雷电伤害各1',
      assert: '乙 marks.dawu=1、星-1；普通伤害被防止（hp 不变）；雷电伤害仍生效；skilldesc 逐字为官方原文',
      official: M1_SD.大雾,
      officialSrc: '3.7.4 list6.sgs spell[] c=大雾 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '行为已对齐；详情文案在复核12 M1 按官方原文改为「当这些角色」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/skilldesc.js（大雾）', fixType: '机械实现',
    });
    const g = game([{ name: '神诸葛亮', skills: ['shen_dawu'] }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption') return '1';
        if (req.type === 'chooseTargets') return [1];
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    p.marks.stars = [C('sha', 'spade', 2), C('shan', 'club', 3)];
    await g.shenDawu(p);
    t('标记已挂且星-1', q.marks.dawu === 1 && p.marks.stars.length === 1, `mark=${q.marks.dawu} stars=${p.marks.stars.length}`);
    const hp1 = q.hp;
    await g.damage({ source: null, target: q, amount: 1, nature: 'normal', reason: '测试普通伤害' });
    t('普通伤害被防止', q.hp === hp1, `hp ${hp1}→${q.hp}`);
    await g.damage({ source: null, target: q, amount: 1, nature: 'thunder', reason: '测试雷电伤害' });
    t('雷电伤害不防止', q.hp === hp1 - 1, `hp ${hp1}→${q.hp}`);
    t('详情文案逐字为官方「当这些角色」', m1Skill('大雾') === M1_SD.大雾, (SD['大雾'] || '').slice(0, 48));
    endCase();
  }

  // B14 归心（武将B §4）
  {
    startCase({
      id: 'B14', item: '神曹操·归心', case: '归心：随机获得每名其他角色一张牌，然后翻面',
      setup: 'seed=42；神曹操(shen_guixin) 座0 无牌受1伤；乙座1 手牌2、丙座2 手牌1；选发动',
      assert: '神曹操从乙、丙各得1（共2张，随机不由其挑选），flipped 翻转；每点伤害询问一次',
      official: '当你受到1点伤害后，你可以随机获得每名其他角色区域里的一张牌，然后翻面。',
      officialSrc: '3.7.4 list6.sgs spell[] c=归心 o 字段',
      method: 'runtime',
      conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '「随机」已实现，翻面与按点数逐次询问符合官方 FAQ',
      officialMatch: '一致',
      fixFile: 'js/gods-c.js:60-85、355-370', fixType: '机械实现',
    });
    const g = game([{ name: '神曹操', skills: ['shen_guixin'] }, { name: '乙' }, { name: '丙' }], {
      handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
    });
    const p = g.players[0], q = g.players[1], r = g.players[2];
    q.hand = [C('sha', 'spade', 2), C('shan', 'club', 3)];
    r.hand = [C('tao', 'heart', 4)];
    await g.afterDamage(null, p, 1, null, 'normal');
    t('各获得一张', p.hand.length === 2 && q.hand.length === 1 && r.hand.length === 0, `p=${p.hand.length} q=${q.hand.length} r=${r.hand.length}`);
    t('翻面', p.flipped === true, `flipped=${p.flipped}`);
    endCase();
  }

  // B15 神愤（武将B §4 / §5 FAQ）
  {
    startCase({
      id: 'B15', item: '神吕布·神愤', case: '神愤：无牌可弃则不翻面（若如此做）',
      setup: 'seed=42；神吕布(shen_shenfen) marks.baonu=6，乙座1 无手牌无装备；useSkillAction(神愤)',
      assert: '乙受1伤；无任何牌可弃 → 神吕布不翻面、日志写「不翻面」；有牌可弃时才翻面',
      official: '出牌阶段限一次，你可以弃置6枚「暴怒」标记，对所有其他角色各造成1点伤害，然后所有其他角色弃置装备区里的牌，再弃置四张手牌，若如此做，你翻面。',
      officialSrc: '3.7.4 list6.sgs spell[] c=神愤 o 字段；FAQ：标记不足不能发动、手牌不足全弃（武将B §5-6/7）',
      method: 'runtime',
      conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '「若如此做」已实现（无牌可弃不翻面），标记不足与手牌不足也有分支',
      officialMatch: '一致',
      fixFile: 'js/gods-c.js:252-300', fixType: '机械实现',
    });
    let g = game([{ name: '神吕布', skills: ['shen_shenfen'] }, { name: '乙' }], {
      handler: () => null,
    });
    let p = g.players[0], q = g.players[1];
    p.marks.baonu = 6; q.hand = []; q.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
    await g.useSkillAction(p, { skill: 'shen_shenfen', cards: [], targets: [] });
    t('暴怒扣6', (p.marks.baonu || 0) === 0, `marks=${p.marks.baonu}`);
    t('无牌可弃不翻面', p.flipped === false && logHas(g, /不翻面/), `flipped=${p.flipped} log=${logHas(g, /不翻面/)}`);
    t('乙仍受1伤', q.hp === 3, `hp=${q.hp}`);
    g = game([{ name: '神吕布', skills: ['shen_shenfen'] }, { name: '乙' }], { handler: () => null });
    p = g.players[0]; q = g.players[1];
    p.marks.baonu = 6; q.hand = [C('sha', 'spade', 2)];
    await g.useSkillAction(p, { skill: 'shen_shenfen', cards: [], targets: [] });
    t('有牌可弃则翻面', p.flipped === true, `flipped=${p.flipped} qHand=${q.hand.length}`);
    endCase();
  }

  // B16 烈弓（武将C §三-1）
  {
    startCase({
      id: 'B16', item: '黄忠(61)·烈弓', case: '烈弓：已改为界黄忠 ①② 版（距离按杀点数）',
      setup: 'seed=42；黄忠(j_liegong) 座0，乙座3（距离3）攻击范围1；手牌[杀 rank10] vs [杀 rank2]',
      assert: 'rank10 时 legalTargetsFor 含乙（距离≤点数）；rank2 时不含；data.js 文案为 ①② 结构',
      official: '①你对你计算与其距离不大于【杀】的点数的其他角色使用此【杀】无距离限制；②当你使用【杀】指定一名角色为目标后，你可以执行符合条件的项：1.若你的手牌数不小于其，其不能使用【闪】响应此【杀】；2.若你的体力值不大于其，此【杀】对其造成的伤害+1。',
      officialSrc: 'BWIKI OL 界黄忠页（抓取 2026-11-23，武将C §三-1 引）；项目 data.js:469 已按此重写',
      method: 'runtime',
      conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '文档 §三-1 记的「旧版烈弓」在 HEAD 已被替换为 ①② 版',
      officialMatch: '一致',
      fixFile: 'js/data.js:469；js/cards.js:171、741', fixType: '机械实现',
    });
    const g = game([{ name: '黄忠', skills: ['j_liegong'] }, { name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }, { name: '戊' }]);
    const p = g.players[0], far = g.players[3];
    const hi = C('sha', 'spade', 10), lo = C('sha', 'spade', 2);
    p.hand = [hi, lo];
    const seatsHi = g.legalTargetsFor(p, 'sha', null, [hi]);
    const seatsLo = g.legalTargetsFor(p, 'sha', null, [lo]);
    t('点数10距离3可及', seatsHi.includes(far.seat), `dist=${g.distance(p, far)} seats=${seatsHi}`);
    t('点数2距离3不可及', !seatsLo.includes(far.seat), `seats=${seatsLo}`);
    const d = (D.SKILLS.j_liegong && D.SKILLS.j_liegong.desc) || '';
    t('data.js 为 ①② 版', /①/.test(d) && /②/.test(d) && /不能使用【闪】响应/.test(d), d.slice(0, 40) + '…');
    endCase();
  }

  // B17 吕布(319) 体力（武将C §三-2）
  {
    startCase({
      id: 'B17', item: '吕布(319) 体力', case: '界吕布体力：项目 5（文档记 4 为过时）',
      setup: 'static：data.js GENERALS 查 id=319',
      assert: 'GENERALS.find(id===319).maxHp === 5，技能 [wushuang, j_liyu]',
      official: 'OL 界吕布：群 5 体力，无双 + 利驭。',
      officialSrc: 'BWIKI OL 界吕布页（抓取 2026-11-23，武将C §三-2 引）',
      method: 'static',
      conclusion: '已对齐', commit: '459d543（初版即 5 体力）', impact: '低',
      impactReason: '文档「项目 4」与 HEAD 不符，现为 5',
      officialMatch: '一致',
      fixFile: 'js/data.js:300', fixType: '机械实现',
    });
    const g319 = (D.GENERALS || []).find((x) => x.id === 319);
    t('id=319 存在', !!g319, g319 ? g319.name : 'null');
    t('hp=5', !!g319 && g319.hp === 5, g319 ? `hp=${g319.hp}` : '');
    t('技能匹配', !!g319 && g319.skills.join(',') === 'wushuang,j_liyu', g319 ? g319.skills.join(',') : '');
    endCase();
  }

  // B18 赵云(108)（武将C §三-4）
  {
    startCase({
      id: 'B18', item: '赵云(108)', case: 'SP赵云 vs 界赵云：项目取 SP（群3血 龙胆+冲阵）',
      setup: 'static：data.js GENERALS 查 id=108 与 302',
      assert: '108=SP赵云 群3血 [longdan,j_chongzhen]；302=界赵云 蜀4血 [j_longdan,j_yajiao]',
      official: 'OL SP赵云：群 3 体力，龙胆 + 冲阵；OL 界赵云：蜀 4 体力，龙胆 + 涯角。',
      officialSrc: 'BWIKI OL SP赵云/界赵云页（抓取 2026-11-23，武将C §三-4 引）',
      method: 'static',
      conclusion: '已对齐', commit: '459d543（初版即按 OL 分版收录 108/302）', impact: '低',
      impactReason: '两套武将都已收录且各自吻合，文档结论「项目取 SP」正确，不是缺陷',
      officialMatch: '一致（按 OL 分版收录）',
      fixFile: 'js/data.js:280、302', fixType: '机械实现',
    });
    const g108 = (D.GENERALS || []).find((x) => x.id === 108);
    const g302 = (D.GENERALS || []).find((x) => x.id === 302);
    t('108=SP赵云 群3血', !!g108 && g108.name === 'SP赵云' && g108.kingdom === '群' && g108.hp === 3, g108 ? `${g108.name}/${g108.kingdom}/${g108.hp}` : 'null');
    t('108 技能=龙胆+冲阵', !!g108 && g108.skills.join(',') === 'longdan,j_chongzhen', g108 ? g108.skills.join(',') : '');
    t('302=界赵云 蜀4血', !!g302 && g302.name === '赵云' && g302.kingdom === '蜀' && g302.hp === 4, g302 ? `${g302.name}/${g302.kingdom}/${g302.hp}` : 'null');
    endCase();
  }

  // B19 措辞小差异（武将C §三-5）
  {
    startCase({
      id: 'B19', item: '裸衣/诈降/无双 措辞', case: '三处措辞差异（效果等价）',
      setup: 'static：data.js SKILLS 文案',
      assert: 'j_luoyi 写「摸牌阶段开始前」、j_zhaxiang 写「不能被抵消」、wushuang 写「与你【决斗】的角色」',
      official: '许褚裸衣：摸牌阶段开始时；黄盖诈降：不能被【闪】响应；吕布无双：使用/成为【决斗】目标后其响应需连续两张【杀】。',
      officialSrc: 'BWIKI OL 界许褚/界黄盖/界吕布页（抓取 2026-11-23，武将C §三-5 引）',
      method: 'static',
      conclusion: '已对齐', commit: '459d543（初版文案；三处仅表述差异）', impact: '低',
      impactReason: '触发时点与效果等价，仅表述不同，文档已自评「效果等价」',
      officialMatch: '效果一致；表述不同',
      fixFile: 'js/data.js（仅文案）', fixType: '机械实现',
    });
    const luoyi = (D.SKILLS.j_luoyi && D.SKILLS.j_luoyi.desc) || '';
    const zhaxiang = (D.SKILLS.j_zhaxiang && D.SKILLS.j_zhaxiang.desc) || '';
    const wushuang = (D.SKILLS.wushuang && D.SKILLS.wushuang.desc) || (D.SKILLS.j_wushuang && D.SKILLS.j_wushuang.desc) || '';
    t('裸衣写「开始前」', /开始前/.test(luoyi), luoyi.slice(0, 20) + '…');
    t('诈降写「不能被抵消」', /不能被抵消/.test(zhaxiang), zhaxiang.slice(0, 30) + '…');
    t('无双为决斗表述', /决斗/.test(wushuang), wushuang.slice(0, 30) + '…');
    endCase();
  }

  // B20 天香（武将A 注1；复核13 K2 按 3.7.4 标准小乔绑定版本 a=382 改为新版）
  {
    startCase({
      id: 'B20', item: '小乔·天香', case: '天香：3.7.4 新版「防止伤害+二选一」（复核13 K2）',
      setup: 'seed=42；小乔(tianxiang) 座0 hp3 手牌[红桃闪]，乙座1 maxHp4 hp4，伤害来源座2；对小乔造成 2 点伤害。选项1：确认发动→弃红桃→选乙→小乔选 1；选项2：同前，小乔选 2',
      assert: '小乔伤害被完全防止（amount=2 下 hp 不变，旧版会整次转移）；选项1：乙只受来源 1 点伤害并摸其已损体力 1 张（至多5）；选项2：乙失去 1 点体力并获得小乔弃置的红桃牌；每次发动一条公告',
      official: M1_SD.天香,
      officialSrc: '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[] a=382 c=天香 o 字段（d=TianXiang1）；将表 list1.sgs 标准小乔 a=30 j=382',
      method: 'runtime',
      conclusion: '已对齐', commit: 'review13 K2', impact: '低',
      impactReason: '复核13 K2 起按 3.7.4 标准小乔绑定的新版实现：防止伤害后二选一（1点伤害+摸X / 失去1点体力+获得弃牌），替换旧版整次转移',
      officialMatch: '一致',
      fixFile: 'js/game.js damage() 天香块；js/skilldesc.js（天香）', fixType: '机械实现',
    });
    const mkHandler = (pick) => (pl, req) => {
      if (req.type === 'chooseOption') {
        const ids = (req.options || []).map((o) => String(o.id));
        if (ids.indexOf('1') >= 0 || ids.indexOf('2') >= 0) return pick;
        return 'yes';
      }
      if (req.type === 'chooseCards') return req.cards.length ? [req.cards[0].id] : null;
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    // 选项1：受到伤害来源的1点伤害并摸X张牌
    {
      const g = game([{ name: '小乔', skills: ['tianxiang'], hp: 3, maxHp: 3 }, { name: '乙' }, { name: '伤害来源' }], { handler: mkHandler('1') });
      const p = g.players[0], q = g.players[1], s = g.players[2];
      const heart = C('shan', 'heart', 5);
      p.hand = [heart];
      const pHp = p.hp, qHp = q.hp;
      await g.damage({ source: s, target: p, amount: 2, nature: 'normal', reason: '测试伤害' });
      t('选项1：小乔伤害被防止（hp 不变）', p.hp === pHp, `hp ${pHp}→${p.hp}`);
      t('选项1：目标只受来源1点伤害（amount=2 未整次转移）', q.hp === qHp - 1, `qHp ${qHp}→${q.hp}`);
      t('选项1：目标摸其已损体力张数（1）', q.hand.length === 1, `hand=${q.hand.length} 乙 maxHp=${q.maxHp} hp=${q.hp}`);
      t('选项1：小乔红桃手牌已弃', !p.hand.some((c) => c.id === heart.id), `hand=${p.hand.length}`);
      t('选项1：公告含防止伤害/1点伤害', logHas(g, /天香[\s\S]*防止伤害/), (g.logs || []).map((l) => l.text).join(' / '));
    }
    // 选项2：失去1点体力并获得你弃置的牌
    {
      const g = game([{ name: '小乔', skills: ['tianxiang'], hp: 3, maxHp: 3 }, { name: '乙' }, { name: '伤害来源' }], { handler: mkHandler('2') });
      const p = g.players[0], q = g.players[1], s = g.players[2];
      const heart = C('shan', 'heart', 6);
      p.hand = [heart];
      const pHp = p.hp, qHp = q.hp;
      await g.damage({ source: s, target: p, amount: 2, nature: 'normal', reason: '测试伤害' });
      t('选项2：小乔伤害被防止（hp 不变）', p.hp === pHp, `hp ${pHp}→${p.hp}`);
      t('选项2：目标失去1点体力', q.hp === qHp - 1, `qHp ${qHp}→${q.hp}`);
      t('选项2：目标获得小乔弃置的红桃牌', q.hand.some((c) => c.id === heart.id), `qHand=${q.hand.map((c) => c.name).join(',')}`);
      t('选项2：公告含失去1点体力', logHas(g, /天香[\s\S]*失去 ?1 ?点体力/), (g.logs || []).map((l) => l.text).join(' / '));
    }
    endCase();
  }

  // B21 猛进（武将A 注2）
  {
    startCase({
      id: 'B21', item: '庞德·猛进', case: '猛进：杀被闪抵消后可弃目标一张牌',
      setup: 'static：js/cards.js 闪抵消分支含 mengjin 询问与 pickCardFrom',
      assert: 'cards.js 存在 p.skills.includes("mengjin") 的弃牌分支',
      official: '当你使用的【杀】被目标角色使用【闪】抵消时，你可以弃置其一张牌。',
      officialSrc: '移动版官网庞德页 https://www.sanguosha.cn/hero-detail-39.html（武将A 注2 引，抓取 2026-11-23）',
      method: 'static',
      conclusion: '已对齐', commit: '459d543（初版实现）', impact: '低',
      impactReason: '实现分支与官方一致；文档只记了 BWIKI 页面缺「猛进」的来源降级问题',
      officialMatch: '一致',
      fixFile: 'js/cards.js:785-795', fixType: '机械实现',
    });
    const code = src('js/cards.js');
    t('存在猛进分支', /mengjin/.test(code) && /pickCardFrom\(target, p, \{ zones: \['hand', 'equip'\], reason: '猛进/.test(code), 'cards.js:785');
    endCase();
  }

  // B22 截辎（武将B §6 附录）
  {
    startCase({
      id: 'B22', item: '徐晃·截辎（第二技能）', case: '截辎：技能 id 与会话文案已收录（触发由 core-bugs 实现）',
      setup: 'static：js/data.js GENERALS id=42 / SKILLS；js/skilldesc.js 截辎说明',
      assert: 'SKILLS.jiezi 存在且 name=截辎、locked=true；徐晃(42) 技能 [duanliang, jiezi]；skilldesc 逐字为官方原文',
      official: M1_SD.截辎,
      officialSrc: 'BWIKI 徐晃页第二技能（抓取 2026-11-23，武将B §6 附录）',
      method: 'static',
      conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '第二技能已收录：技能 id 统一为 jiezi，徐晃技能表/元数据/详情文案已补齐；触发逻辑由 core-bugs（task-19）写入 game/skills，行为用例见 tools/audit_review12_f1.js',
      officialMatch: '一致（数据与文案已收录）',
      fixFile: 'js/data.js（徐晃技能表、SKILLS.jiezi）、js/skilldesc.js（截辎）', fixType: '机械实现',
    });
    const xu = (D.GENERALS || []).find((x) => x.id === 42);
    t('徐晃技能含 jiezi', !!xu && xu.skills.join(',') === 'duanliang,jiezi', xu ? xu.skills.join(',') : 'null');
    t('SKILLS.jiezi 为锁定技截辎', !!D.SKILLS.jiezi && D.SKILLS.jiezi.name === '截辎' && D.SKILLS.jiezi.locked === true, JSON.stringify(D.SKILLS.jiezi || null));
    t('详情文案逐字为官方原文', m1Skill('截辎') === M1_SD.截辎, (SD['截辎'] || '').slice(0, 48));
    endCase();
  }

  // B23 博图（武将C §三-3 / 主文档待确认）
  {
    startCase({
      id: 'B23', item: '吕蒙(306)·博图', case: 'OL 界吕蒙第三技能未收录',
      setup: 'static：data.js GENERALS id=306 与 SKILLS；全文搜 botu/博图',
      assert: '306 技能 [keji, j_qinxue]，无 botu；代码无「博图」',
      official: '每轮限X次（X为存活角色数且至多为3），回合结束时，若本回合置入弃牌堆的牌中包含四种花色，你可以执行一个额外的回合。',
      officialSrc: 'BWIKI OL 界吕蒙页（抓取 2026-11-23，武将C §三-3 引）',
      method: 'static',
      conclusion: '仍简化', impact: '低',
      impactReason: '缺第三技能；项目吕蒙接近移动版/OL 旧版，如需对齐需补博图并把武将定位到 OL 当前版',
      officialMatch: '不一致（缺技能）',
      fixFile: 'js/data.js:288、js/skills.js', fixType: '需定口径',
    });
    const lm = (D.GENERALS || []).find((x) => x.id === 306);
    t('306 技能为克己+勤学', !!lm && lm.skills.join(',') === 'keji,j_qinxue', lm ? lm.skills.join(',') : 'null');
    const all = ['js/data.js', 'js/skills.js', 'js/game.js'].map(src).join('\n');
    t('无 botu 技能 id', !/botu/.test(all), 'grep botu=0');
    t('无「博图」实现', !/博图/.test(all), 'grep 博图=0');
    endCase();
  }


  // ============================================================
  // C 组：卡牌文案/结算差异（卡牌.md §9 D1-D17 去 D7 贯石斧（R2a）+ §10 待确认）
  // ============================================================

  // C01 酒（D1）
  {
    startCase({
      id: 'C01', item: '酒（D1）', case: '出牌阶段限一次',
      setup: 'seed=42；玩家座0 手牌[酒]；drank=0 时 cardActionFor 可用，drank=1 时返回 null',
      assert: 'desc 含「出牌阶段限一次」；第二次使用入口被关闭',
      official: '出牌阶段限一次，对你使用，令你此回合内使用的下一张【杀】伤害+1。',
      officialSrc: 'BWIKI 酒卡牌页 / 规则集 3.0 基本牌（抓取 2026-11-23，卡牌.md §8.1）',
      method: 'runtime', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '文案与引擎次数限制都已补上',
      officialMatch: '一致', fixFile: 'js/data.js:25；js/cards.js:115', fixType: '机械实现',
    });
    const g = game([{ name: '甲' }, { name: '乙' }]);
    const p = g.players[0];
    const jiu = C('jiu', 'spade', 9);
    p.hand = [jiu];
    const a1 = g.cardActionFor(p, [jiu], 'jiu', null);
    p.drank = 1;
    const a2 = g.cardActionFor(p, [jiu], 'jiu', null);
    t('文案含限一次', /出牌阶段限一次/.test(descOf('jiu')), descOf('jiu').slice(0, 18) + '…');
    t('第一次可用/第二次不可用', !!a1 && a2 === null, `a1=${!!a1} a2=${a2}`);
    endCase();
  }

  // C02 寒冰剑（D2）
  {
    startCase({
      id: 'C02', item: '寒冰剑（D2）', case: '若其有牌才可发动',
      setup: 'static：data.js desc + cards.js 命中分支 ownCardsOf(target).length > 0',
      assert: 'desc 含「若该角色有牌」；分支先判 ownCardsOf>0 再询问',
      official: '当你使用【杀】对目标角色造成伤害时，若该角色有牌，你可以防止此伤害，改为依次弃置其两张牌。',
      officialSrc: 'BWIKI 寒冰剑页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §8.2）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '发动条件与「依次弃两张」都已实现',
      officialMatch: '一致', fixFile: 'js/data.js:55；js/cards.js:852', fixType: '机械实现',
    });
    t('文案含若该角色有牌', /若该角色有牌/.test(descOf('hanbing')), descOf('hanbing').slice(0, 30) + '…');
    const code = src('js/cards.js');
    t('分支先判有牌', /hanbing' && this\.ownCardsOf\(target\)\.length > 0/.test(code), 'cards.js:852');
    t('依次弃两张', /for \(let i = 0; i < 2; i\+\+\)/.test(code) && /寒冰剑：弃置一张牌/.test(code), '两次 pickCardFrom');
    endCase();
  }

  // C03 八卦阵（D3）
  {
    startCase({
      id: 'C03', item: '八卦阵（D3）', case: '使用或打出【闪】',
      setup: 'static：data.js desc + cards.js askForShan 的 bagua 分支',
      assert: 'desc 写「使用或打出」；bagua 分支在统一 askForShan 内（打出场景同样可用）',
      official: '当你需要使用或打出【闪】时，你可以进行一次判定，若结果为红色，视为你使用或打出一张【闪】。',
      officialSrc: 'BWIKI 八卦阵页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §8.3）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '文案补了「打出」，实现走统一 askForShan',
      officialMatch: '一致', fixFile: 'js/data.js:58；js/cards.js:1155', fixType: '机械实现',
    });
    t('文案含使用或打出', /需要使用或打出【闪】/.test(descOf('bagua')), descOf('bagua').slice(0, 30) + '…');
    t('bagua 在 askForShan', /const hasBagua = .*bagua/.test(src('js/cards.js')), 'cards.js:1155');
    endCase();
  }

  // C04 青龙偃月刀（D4）
  {
    startCase({
      id: 'C04', item: '青龙偃月刀（D4）', case: '追加杀无距离限制：行为与文案均已对齐',
      setup: 'seed=42；关羽座0 装备[青龙偃月刀] 手牌[杀]；乙座1 出闪抵消后选「发动」',
      assert: '追加【杀】直接 resolveSlash([原目标])，不再校验距离；desc 逐字为官方原文（含「无距离限制」）',
      official: M1_CARD.qinglong,
      officialSrc: 'BWIKI 青龙偃月刀页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §9 D4）',
      method: 'static', conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '行为与官方一致（代码不查距离）；界面说明在复核12 M1 补「（无距离限制）」',
      officialMatch: '一致（文案逐字对齐）', fixFile: 'js/data.js（青龙偃月刀）', fixType: '机械实现',
    });
    const d = descOf('qinglong');
    t('文案逐字含「无距离限制」', d === M1_CARD.qinglong, d);
    t('代码追加杀直连原目标', /qinglong[\s\S]{0,2000}resolveSlash\(p, vc2, \[target\]\)/.test(src('js/cards.js')), 'cards.js 青龙分支');
    endCase();
  }

  // C05 朱雀羽扇（D5）
  {
    startCase({
      id: 'C05', item: '朱雀羽扇（D5）', case: '把视为使用【杀】改为火【杀】',
      setup: 'static：data.js desc + cards.js zhuque 转化分支',
      assert: 'desc 含「将视为使用【杀】改为视为使用火【杀】」；代码对装备 zhuque 的玩家补火杀动作',
      official: '你可以将一张普通【杀】当火【杀】使用；你可以将视为使用【杀】改为视为使用火【杀】。',
      officialSrc: '规则集 3.0 装备牌（抓取 2026-11-23；BWIKI 页当时被恶搞编辑，见卡牌.md §10-2）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '两条转化都实现了',
      officialMatch: '一致', fixFile: 'js/data.js:57；js/cards.js:91', fixType: '机械实现',
    });
    t('文案含视为使用杀改火杀', /视为使用【杀】改为视为使用火【杀】/.test(descOf('zhuque')), descOf('zhuque'));
    t('代码补火杀动作', /equips\.weapon\.name === 'zhuque'/.test(src('js/cards.js')), 'cards.js:91');
    endCase();
  }

  // C06 方天画戟（D6）
  {
    startCase({
      id: 'C06', item: '方天画戟（D6）', case: '额定目标数上限+2',
      setup: 'static：data.js desc + cards.js maxTargets=min(3, targets.length)',
      assert: 'desc 写「额定目标数上限+2」；代码在最后一张手牌时把 maxTargets 放宽到 3',
      official: '当你使用【杀】时，若你使用的【杀】是你最后的手牌，此【杀】额定目标数上限+2。',
      officialSrc: 'BWIKI 方天画戟页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §9 D6）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '文案与引擎上限都按「+2」处理',
      officialMatch: '一致', fixFile: 'js/data.js:53；js/cards.js:128', fixType: '机械实现',
    });
    t('文案为额定上限+2', /额定目标数上限\+2/.test(descOf('fangtian')), descOf('fangtian'));
    t('代码放宽到3', /maxTargets = Math\.min\(3, targets\.length\)/.test(src('js/cards.js')), 'cards.js:128');
    endCase();
  }

  // C07 雌雄双股剑（D8）
  {
    startCase({
      id: 'C07', item: '雌雄双股剑（D8）', case: '由目标角色选择一项',
      setup: 'static：data.js desc + cards.js 由 target 收到 chooseOption',
      assert: 'desc 写「令其选择一项」；代码 ask(target, chooseOption) 而不是由使用者决定',
      official: '当你使用【杀】指定与你性别不同的一名角色为目标后，你可以令其选择一项：1.弃置一张手牌；2.令你摸一张牌。',
      officialSrc: 'BWIKI 雌雄双股剑页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §9 D8）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '选择权归目标角色，与官方一致',
      officialMatch: '一致', fixFile: 'js/data.js:49；js/cards.js:702', fixType: '机械实现',
    });
    t('文案为令其选择一项', /令其选择一项/.test(descOf('cixiong')), descOf('cixiong'));
    t('由目标选择', /ask\(target, \{[\s\S]{0,120}雌雄双股剑/.test(src('js/cards.js')), 'cards.js:702');
    endCase();
  }

  // C08 铁索连环（D9）
  {
    startCase({
      id: 'C08', item: '铁索连环（D9）', case: '横置/重置应由目标角色选择；重铸是置入弃牌堆',
      setup: 'seed=42；使用者座0 对乙座1 使用【铁索连环】，乙未横置',
      assert: 'desc 未写「目标角色选择一项」，实现由使用者选目标后自动 toggle；重铸文案已写「置入弃牌堆」',
      official: '出牌阶段，对一至两名角色使用。目标角色选择一项：1.横置其武将牌；2.重置其武将牌。重铸：将此牌置入弃牌堆，然后摸一张牌。',
      officialSrc: '规则集 3.0 锦囊牌 / 用语·重铸（抓取 2026-11-23，卡牌.md §9 D9）',
      method: 'static', conclusion: '仍简化', impact: '中',
      impactReason: '官方由目标角色选横置或重置，项目由使用者决定目标并自动翻转状态；会影响已横置角色的意愿表达与交互',
      officialMatch: '不一致（选择方不同）', fixFile: 'js/cards.js:300、438；js/data.js:39', fixType: '需定口径',
    });
    const d = descOf('tiesuo');
    t('重铸文案已为置入弃牌堆', /置入弃牌堆/.test(d), d);
    t('使用文案未写目标选择（记录）', !/目标角色选择/.test(d), d);
    const code = src('js/cards.js');
    t('实现由使用者选目标后自动 toggle', /q\.chained = !q\.chained/.test(code), 'cards.js:438-443');
    endCase();
  }

  // C09 闪电（D10）
  {
    startCase({
      id: 'C09', item: '闪电（D10）', case: '无来源雷电伤害：行为与文案均已对齐',
      setup: 'static：game.js 判定命中 damage({source:null,...})，data.js desc 已写「无来源」',
      assert: '代码 source:null；desc 逐字含「3点无来源的雷电伤害」',
      official: '若判定结果为♠2~9，则当前回合角色受到3点无来源的雷电伤害。',
      officialSrc: 'BWIKI 闪电页 / 规则集 3.0 延时锦囊（抓取 2026-11-23，卡牌.md §9 D10）',
      method: 'static', conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '结算确为无来源，卖血/反伤类技能不会误触发；说明文案在复核12 M1 点明「无来源」',
      officialMatch: '一致（文案关键句对齐）',
      fixFile: 'js/data.js（闪电）', fixType: '机械实现',
    });
    t('代码为无来源伤害', /source: null, target: p, amount: 3, nature: 'thunder', card: jc/.test(src('js/game.js')), 'game.js 闪电命中');
    t('文案含「3点无来源的雷电伤害」', descOf('shandian').indexOf(M1_CARD.shandian) >= 0, descOf('shandian'));
    endCase();
  }

  // C10 无懈可击（D11；复核13 K4 按 OL 原文改文案，行为不变）
  {
    startCase({
      id: 'C10', item: '无懈可击（D11）', case: '无懈可击：文案按 OL 原文，逐目标抵消（复核13 K4）',
      setup: 'static：data.js desc + cards.js isNullified 按目标结算（multiTarget 名单内逐个目标询问）',
      assert: 'desc 逐字为 OL 原文「抵消目标锦囊牌对一名角色产生的效果，或抵消另一张【无懈可击】的效果」；实现按目标逐个 isNullified，可只让一个目标无效',
      official: '抵消目标锦囊牌对一名角色产生的效果，或抵消另一张【无懈可击】的效果。',
      officialSrc: 'OL 现行原文（复核13 K4 指定；项目内无独立 OL 记录）；3.7.4 list6.sgs a=13 为「抵消此牌对该角色的效果」另一版，不采用',
      method: 'static', conclusion: '已对齐', commit: 'review13 K4', impact: '低',
      impactReason: '复核13 K4 按 OL 原文改卡牌说明；实现本就按目标逐个 isNullified，与 OL「对一名角色」口径一致，行为未改',
      officialMatch: '一致（文案与实现均为逐目标口径）',
      fixFile: 'js/data.js:37', fixType: '机械实现',
    });
    t('文案为 OL 原文逐字', descOf('wuxie') === '抵消目标锦囊牌对一名角色产生的效果，或抵消另一张【无懈可击】的效果。', descOf('wuxie'));
    t('实现按目标结算', /multiTarget = \['nanman', 'wanjian', 'taoyuan', 'wugu', 'tiesuo'\]/.test(src('js/cards.js')), 'cards.js:516');
    endCase();
  }

  // C11 五谷丰登（D12）
  {
    startCase({
      id: 'C11', item: '五谷丰登（D12）', case: '结算结束剩余牌置入弃牌堆：行为与文案均已对齐',
      setup: 'static：cards.js resolveWugu 末尾 toDiscard(pool)',
      assert: '代码把未领取的牌 toDiscard；desc 逐字为官方原文（含「剩余牌置入弃牌堆」）',
      official: M1_CARD.wugu,
      officialSrc: 'BWIKI 五谷丰登页 / 规则集 3.0 锦囊牌（抓取 2026-11-23，卡牌.md §9 D12）',
      method: 'static', conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '剩余牌确实进弃牌堆；说明文案在复核12 M1 补齐「剩余牌置入弃牌堆」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/data.js（五谷丰登）', fixType: '机械实现',
    });
    t('剩余牌进弃牌堆', /this\.toDiscard\(pool\)/.test(src('js/cards.js')), 'cards.js resolveWugu 末尾');
    t('文案逐字含「剩余牌置入弃牌堆」', descOf('wugu') === M1_CARD.wugu, descOf('wugu'));
    endCase();
  }

  // C12 桃园结义（D13）
  {
    startCase({
      id: 'C12', item: '桃园结义（D13）', case: '未受伤角色无效：行为与文案均已对齐',
      setup: 'static：cards.js resolveVirtualCard 里 `if (q.hp < q.maxHp) recover`',
      assert: '满血角色不回复；desc 逐字为官方原文（含「对未受伤的角色无效」）',
      official: M1_CARD.taoyuan,
      officialSrc: '规则集 3.0 锦囊牌（抓取 2026-11-23，卡牌.md §9 D13）',
      method: 'static', conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '满血跳过已实现；说明文案在复核12 M1 补「◆对未受伤的角色无效」',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/data.js（桃园结义）', fixType: '机械实现',
    });
    t('满血角色跳过', /if \(q\.hp < q\.maxHp\) await this\.recover\(q, 1, p, '桃园结义'\)/.test(src('js/cards.js')), 'cards.js:425');
    t('文案逐字含「对未受伤的角色无效」', descOf('taoyuan') === M1_CARD.taoyuan, descOf('taoyuan'));
    endCase();
  }

  // C13 南蛮/万箭（D14）
  {
    startCase({
      id: 'C13', item: '南蛮入侵/万箭齐发（D14）', case: '伤害来源为使用者',
      setup: 'static：data.js desc 文案',
      assert: '南蛮写「你对其造成1点伤害」、万箭写「受到你对其造成的一点伤害」',
      official: '否则受到你造成的1点伤害。',
      officialSrc: 'BWIKI 南蛮入侵/万箭齐发页（抓取 2026-11-23，卡牌.md §9 D14）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '两条文案都补了伤害来源',
      officialMatch: '一致', fixFile: 'js/data.js:33-34', fixType: '机械实现',
    });
    t('南蛮写你对其造成', /你对其造成/.test(descOf('nanman')), descOf('nanman'));
    t('万箭写受到你造成', /受到你对其造成/.test(descOf('wanjian')), descOf('wanjian'));
    endCase();
  }

  // C14 白银狮子（D15）
  {
    startCase({
      id: 'C14', item: '白银狮子（D15）', case: '大于1点伤害改为1点',
      setup: 'static：data.js desc',
      assert: 'desc 写「受到大于1点的伤害时，将伤害值改为1点」和「失去装备区里的」',
      official: '锁定技，当你受到大于1点的伤害时，你将伤害值改为1点；当你失去装备区里的【白银狮子】后，你回复1点体力。',
      officialSrc: 'BWIKI 白银狮子页 / 规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §8.4）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '等价改写已按官方原文重写',
      officialMatch: '一致', fixFile: 'js/data.js:61', fixType: '机械实现',
    });
    t('文案为大于1点', /大于1点/.test(descOf('baiyinshizi')), descOf('baiyinshizi'));
    endCase();
  }

  // C15 桃/无中/酒 目标（D16）
  {
    startCase({
      id: 'C15', item: '桃/无中生有/酒（D16）', case: '按实体牌面「对你使用」',
      setup: 'static：data.js desc',
      assert: '桃「对自己使用」、无中「对你使用」、酒「对你使用」',
      official: '实体牌面作「对你使用」；规则集 3.0 作「包括你在内的一名（已受伤的）角色」——两者是既知差异。',
      officialSrc: '规则集 3.0 基本牌/锦囊牌（抓取 2026-11-23，卡牌.md §9 D16）',
      method: 'static', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '项目明确按实体牌面定调，文档已记该差异，不是缺陷',
      officialMatch: '按实体牌面一致（规则集差异已登记）',
      fixFile: 'js/data.js:23-25、38', fixType: '需定口径',
    });
    t('桃写对自己使用', /对自己使用/.test(descOf('tao')), descOf('tao'));
    t('无中写对你使用', /对你使用/.test(descOf('wuzhong')), descOf('wuzhong'));
    t('酒写对你使用', /对你使用/.test(descOf('jiu')), descOf('jiu').slice(0, 20) + '…');
    endCase();
  }

  // C16 杀（D17）
  {
    startCase({
      id: 'C16', item: '杀（D17）', case: '出牌阶段限一次：引擎与文案均已对齐',
      setup: 'seed=42；座0 slashCount=1 且无连弩；cardActionFor(杀) 返回 null；desc 已写「出牌阶段限一次」',
      assert: '次数限制由 canUseSlash 执行；desc 逐字为官方原文',
      official: M1_CARD.sha,
      officialSrc: '规则集 3.0 基本牌（抓取 2026-11-23，卡牌.md §9 D17）',
      method: 'runtime', conclusion: '已对齐', commit: 'review12 M1', impact: '低',
      impactReason: '引擎次数限制正确；说明文案在复核12 M1 补「出牌阶段限一次，你可以……」，与官方逐字一致',
      officialMatch: '一致（文案逐字对齐）',
      fixFile: 'js/data.js（杀）', fixType: '机械实现',
    });
    const g = game([{ name: '甲' }, { name: '乙' }]);
    const p = g.players[0];
    const sha = C('sha', 'spade', 7);
    p.hand = [sha];
    p.slashCount = 1;
    const blocked = g.cardActionFor(p, [sha], 'sha', null);
    t('超次数不可用', blocked === null, `act=${blocked ? 'yes' : 'null'}`);
    t('文案逐字含「出牌阶段限一次」', descOf('sha') === M1_CARD.sha, descOf('sha'));
    endCase();
  }

  // C17 坐骑逐字原文（卡牌.md §10-1）
  {
    startCase({
      id: 'C17', item: '6 匹坐骑逐字原文', case: '来源缺口（待确认）',
      setup: 'blocked：BWIKI 无独立坐骑卡牌页，项目牌面取自规则集【-1坐骑】/【+1坐骑】通名原文',
      assert: '无逐字原文可比；项目 6 张坐骑 desc 均为通名说明',
      official: '赤兔/大宛/紫骍/的卢/爪黄飞电/骅骝：+1 或 -1 坐骑，逐字牌面待补。',
      officialSrc: '规则集 3.0 装备牌·坐骑（抓取 2026-11-23，卡牌.md §10-1）',
      method: 'blocked', blocked: true,
      blockedReason: '官方逐字牌面不可得（BWIKI 同名页是「移马」武将），无法构造对照断言；只能确认项目有 6 张且在牌堆',
      conclusion: '仍简化', impact: '低',
      impactReason: '牌堆与效果正确，缺逐字文案来源，属证据缺口',
      officialMatch: '无法判定（来源缺口）',
      fixFile: 'js/data.js（坐骑 desc）', fixType: '需定口径',
    });
    const mounts = Object.keys(D.CARDS).filter((k) => ['chitu', 'dawan', 'zixing', 'dilu', 'zhuahuang', 'hualiu'].includes(k));
    t('6 张坐骑齐全', mounts.length === 6, mounts.join(','));
    endCase();
  }

  // C18 朱雀羽扇 BWIKI 页可信度（卡牌.md §10-2）
  {
    startCase({
      id: 'C18', item: '朱雀羽扇 BWIKI 页可信度', case: '来源缺口（待确认）',
      setup: 'blocked：抓取时 BWIKI 该页 wikitext 被恶搞（呆呆/棒棒糖/范围8/花色♦j），原文改引规则集',
      assert: '项目 desc 与规则集原文一致；BWIKI 出处待页面修复后复核',
      official: '你可以将一张普通【杀】当火【杀】使用；你可以将视为使用【杀】改为视为使用火【杀】。',
      officialSrc: '规则集 3.0 装备牌（抓取 2026-11-23，卡牌.md §10-2）',
      method: 'blocked', blocked: true,
      blockedReason: 'BWIKI 页面被破坏，无法给出可复核的 BWIKI 原文；规则集原文已足够支撑实现',
      conclusion: '已对齐', commit: '不适用（仅来源说明，无代码改动）', impact: '低',
      impactReason: '实现按规则集原文，仅二手出处待补',
      officialMatch: '一致（来源为规则集）',
      fixFile: '—（仅文档）', fixType: '需定口径',
    });
    t('desc 与规则集一致', /视为使用【杀】改为视为使用火【杀】/.test(descOf('zhuque')), descOf('zhuque'));
    endCase();
  }

  // C19 过河拆桥数量（卡牌.md §10-3）
  {
    startCase({
      id: 'C19', item: '过河拆桥张数', case: '项目 6 张，与官方牌表一致',
      setup: 'static：DECK_STANDARD 统计 guohe',
      assert: '标准包 guohe 恰 6 张（♠3/4/12、♣3/4、♥12）',
      official: '标准包【过河拆桥】6 张；BWIKI 单卡页「共4张」为笔误（漏记 ♠Q、♥Q 位置）。',
      officialSrc: 'BWIKI 标准包卡牌（抓取 2026-11-23，卡牌.md §1.1/§10-3）',
      method: 'static', conclusion: '已对齐', commit: '459d543', impact: '低',
      impactReason: '牌数与官方牌表一致，文档已判定 BWIKI 单卡页笔误',
      officialMatch: '一致', fixFile: 'js/data.js DECK_STANDARD', fixType: '机械实现',
    });
    const n = (D.DECK_STANDARD || []).filter((x) => x[0] === 'guohe').length;
    t('标准包 6 张', n === 6, `count=${n}`);
    endCase();
  }

  // C20 无懈可击花色（卡牌.md §10-4）
  {
    startCase({
      id: 'C20', item: '无懈可击·军争花色', case: '项目 ♠K，与官方牌表一致',
      setup: 'static：DECK_MANEUVERING 查 wuxie',
      assert: '军争包 wuxie 为 ♠13（K），不是 BWIKI 单卡页写的 ♠Q',
      official: '军争篇【无懈可击】♠K；BWIKI 单卡页「♠Q」与铁索页及官方牌表冲突，判为笔误。',
      officialSrc: 'BWIKI 军争篇卡牌（抓取 2026-11-23，卡牌.md §1.2/§10-4）',
      method: 'static', conclusion: '已对齐', commit: '459d543', impact: '低',
      impactReason: '项目牌堆正确',
      officialMatch: '一致', fixFile: 'js/data.js DECK_MANEUVERING', fixType: '机械实现',
    });
    const w = (D.DECK_MANEUVERING || []).filter((x) => x[0] === 'wuxie');
    t('军争无懈含♠K且无♠Q', w.some((x) => x[1] === 'spade' && x[2] === 13) && !w.some((x) => x[1] === 'spade' && x[2] === 12), JSON.stringify(w));
    endCase();
  }

  // C21 火攻可对自己（卡牌.md §10-5）
  {
    startCase({
      id: 'C21', item: '火攻目标', case: '可对自己使用',
      setup: 'seed=42；座0 手牌[火攻]、座1 有手牌；legalTargetsFor("huogong")',
      assert: '候选含自己（有手牌时）',
      official: '使用目标：一名有手牌的角色（未加「其他」）。',
      officialSrc: '规则集 3.0 锦囊牌（抓取 2026-11-23，卡牌.md §8.5/§10-5）',
      method: 'runtime', conclusion: '已对齐', commit: 'b7a7a82', impact: '低',
      impactReason: '实现已把自己列入候选，与规则集推定一致（无单句 FAQ 铁证）',
      officialMatch: '一致（推定）', fixFile: 'js/cards.js:206', fixType: '机械实现',
    });
    const g = game([{ name: '甲' }, { name: '乙' }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('huogong', 'heart', 2)];
    q.hand = [C('sha', 'spade', 2)];
    const seats = g.legalTargetsFor(p, 'huogong', null, [p.hand[0]]);
    t('候选含自己', seats.includes(p.seat), `seats=${seats}`);
    t('候选含有牌他人', seats.includes(q.seat), `seats=${seats}`);
    endCase();
  }

  // C22 寒冰剑「牌」的范围（卡牌.md §10-6）
  {
    startCase({
      id: 'C22', item: '寒冰剑「其有牌」范围', case: '项目按手牌+装备区，不含判定区',
      setup: 'static：game.js ownCardsOf = hand+equips；allCardsOf 才含 judges',
      assert: 'ownCardsOf 不含 judges；寒冰剑分支用 ownCardsOf',
      official: '「其有牌」是否含判定区未在规则集找到明确定义；项目按手牌+装备区判定。',
      officialSrc: '规则集 3.0 用语·区域（抓取 2026-11-23，卡牌.md §10-6）',
      method: 'static', conclusion: '仍简化', impact: '低',
      impactReason: '口径未定：判定区是否算「牌」缺官方明文；若官方口径含判定区则需调整',
      officialMatch: '待确认（项目自定口径）',
      fixFile: 'js/game.js:1185；js/cards.js:852', fixType: '需定口径',
    });
    t('ownCardsOf 不含判定区', /ownCardsOf\(p\) \{\s*return \[\.\.\.p\.hand, \.\.\.Object\.values\(p\.equips\)/.test(src('js/game.js')), 'game.js:1185');
    t('寒冰剑用 ownCardsOf', /hanbing' && this\.ownCardsOf\(target\)/.test(src('js/cards.js')), 'cards.js:852');
    endCase();
  }


  // B24 武将A 注3：四将「经典版本」区块额外列出的界将技能未收录
  {
    startCase({
      id: 'B24', item: '魏延/曹仁/周泰/庞德 额外界技能', case: '奇谋/解围/奋激/鞬出 未收录',
      setup: 'static：data.js GENERALS 只有基础武将（无界魏延/界曹仁/界周泰/界庞德），全文搜四个技能名',
      assert: '四将只带基础技能（狂骨/据守/不屈/马术+猛进）；奇谋、解围、奋激、鞬出 在 js/ 中无实现',
      official: '界魏延·奇谋、界曹仁·解围、界周泰·奋激、界庞德·鞬出——列于各将 BWIKI「经典版本」区块的额外技能行。',
      officialSrc: 'BWIKI 魏延/曹仁/周泰/庞德页经典版本区块（抓取 2026-11-23，武将A §4 注3）',
      method: 'static', conclusion: '仍简化', impact: '低',
      impactReason: '四个界将本身不在当前将池，缺的是变体武将而非规则错误；若后续加界将需一并补技能',
      officialMatch: '不一致（未收录，超出当前将池范围）',
      fixFile: 'js/data.js（新增界将条目 + SKILLS）；js/skills.js', fixType: '需定口径',
    });
    const all = ['js/data.js', 'js/skills.js', 'js/skilldesc.js'].map(src).join('\n');
    const missing = ['奇谋', '解围', '奋激', '鞬出'].filter((x) => !all.includes(x));
    t('四个界技能均未实现', missing.length === 4, `missing=${missing.join('、')}`);
    const base = (id) => (D.GENERALS || []).find((x) => x.id === id);
    t('四将只有基础技能', ['kuanggu', 'jushou', 'buqu'].every((sk, i) => base([27, 29, 31][i]).skills.includes(sk)) && base(39).skills.join(',') === 'mashu,mengjin',
      `${base(27).skills} | ${base(29).skills} | ${base(31).skills} | ${base(39).skills}`);
    endCase();
  }

  writeOutput();
})().catch((e) => { console.error(e); process.exit(1); });

function writeOutput() {
  const total = results.length;
  const passed = results.filter((r) => !r.failed).length;
  const blocked = results.filter((r) => r.blocked).length;
  const flat = results.flatMap((r) => r.asserts.map((a) => ({ case: r.id, ...a })));
  const failedAsserts = flat.filter((a) => !a.pass);
  const byConclusion = (k) => results.filter((r) => r.conclusion === k);
  const summary = {
    round: '复核11', task: 'R2b 规则全量复核文档遗留逐条复测',
    generatedAt: new Date().toISOString(), head: '655a2b7',
    cases: total, pass: passed, fail: total - passed, blocked,
    asserts: flat.length, assertPass: flat.length - failedAsserts.length,
    conclusions: {
      aligned: byConclusion('已对齐').length,
      simplified: byConclusion('仍简化').length,
      bug: byConclusion('有 bug').length,
    },
    impactHigh: byConclusion('高').map((r) => r),
    highImpact: results.filter((r) => r.impact === '高').map((r) => `${r.id} ${r.item}`),
    byMethod: {
      runtime: results.filter((r) => r.method === 'runtime').length,
      static: results.filter((r) => r.method === 'static').length,
      blocked: blocked,
    },
    docsWithoutFindings: ['docs/规则全量复核-技能清单.md'],
    docDistribution: [
      { doc: 'docs/规则全量复核.md', ids: ['B01', 'B03', 'B05', 'B08', 'B10', 'B11', 'B12', 'B13', 'B23'], note: '§2 偏差/待确认 10 条中除化身（R2a）9 条；§4 牌堆 0 差异' },
      { doc: 'docs/规则全量复核-武将A.md', ids: ['B20', 'B21', 'B22', 'B24'], note: '§4 注1 天香、注2 猛进、注3 额外界技能（截辎 B22 + 奇谋/解围/奋激/鞬出 B24）' },
      { doc: 'docs/规则全量复核-武将B.md', ids: ['B02', 'B04', 'B06', 'B07', 'B09', 'B14', 'B15'], note: '§4 差异表 15 条去掉与主文档/R2a 重复项后 7 条；§5 FAQ 并入 B09/B14/B15；§6 附录 截辎 计入 B22' },
      { doc: 'docs/规则全量复核-武将C.md', ids: ['B16', 'B17', 'B18', 'B19'], note: '§三 差异 1-5（第3条博图见 B23）；§四 服别差异结论=OL，无新增' },
      { doc: 'docs/规则全量复核-卡牌.md', ids: ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C14', 'C15', 'C16', 'C17', 'C18', 'C19', 'C20', 'C21', 'C22'], note: '§9 D1-D17 去掉 D7 贯石斧（R2a）16 条 + §10 待确认 6 条' },
      { doc: 'docs/规则全量复核-技能清单.md', ids: [], note: '无：该文件是自动生成的现状文案参照表（172 条），本身不含差异标记；其文案偏差已在武将B/卡牌各条中作为「清单写法」引用' },
    ],
    failedAsserts,
  };
  const outDir = path.join(ROOT, 'out', 'tmp', 'r11');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'legacy_b.json'), JSON.stringify({ summary, cases: results }, null, 2), 'utf8');

  const md = [];
  md.push('# 复核11 R2b：规则全量复核文档遗留逐条复测');
  md.push('');
  md.push(`- HEAD：\`655a2b7\`；生成时间：${summary.generatedAt}`);
  md.push(`- 条目/用例：${summary.cases}；PASS：${summary.pass}；blocked：${blocked}；断言：${summary.assertPass}/${summary.asserts}`);
  md.push(`- 结论分布：已对齐 ${summary.conclusions.aligned}、仍简化 ${summary.conclusions.simplified}、有 bug ${summary.conclusions.bug}`);
  md.push(`- 方法分布：runtime ${summary.byMethod.runtime}、static ${summary.byMethod.static}、blocked ${blocked}`);
  md.push(`- 影响高：${summary.highImpact.length ? summary.highImpact.join('；') : '无'}`);
  md.push('- 口径：用例断言「当前实际行为」，故全部 PASS；「与官方是否一致」见 officialMatch。R2a 已负责的 11 条（巧变、神速②、乱武、连营、崩坏、据守、化身、蛊惑、贯石斧、继往开来、新1V1将池）不重复。');
  md.push('');
  md.push('## 一、逐条');
  md.push('');
  for (const r of results) {
    md.push(`### ${r.id} ${r.item} —— ${r.case}`);
    md.push('');
    md.push(`- 构造：${r.setup}`);
    md.push(`- 断言：${r.assert}（method=${r.method}${r.blocked ? '，blocked' : ''}）`);
    md.push(`- 当前结果：${r.details.join('；')}`);
    md.push(`- 官方描述：${r.official}`);
    md.push(`- 出处：${r.officialSrc}`);
    md.push(`- 与官方是否一致：${r.officialMatch || '（见结论）'}`);
    md.push(`- 结论：${r.conclusion}${r.commit ? `（commit ${r.commit}）` : ''}`);
    md.push(`- 影响：${r.impact}（${r.impactReason}）`);
    md.push(`- 修复文件：${r.fixFile}；修复类型：${r.fixType}`);
    if (r.blockedReason) md.push(`- blocked 原因：${r.blockedReason}`);
    md.push('');
  }
  md.push('## 二、按文档分布');
  md.push('');
  md.push('| 文档 | 条目 | 编号 | 说明 |');
  md.push('| --- | --- | --- | --- |');
  for (const d of summary.docDistribution) {
    md.push(`| ${d.doc} | ${d.ids.length} | ${d.ids.join('、') || '无'} | ${d.note} |`);
  }
  md.push('');
  md.push('多处重复的条目只记在首个出处：断粮（主文档 §2 + 武将B §4）记 B01；巨象/完杀/激昂/直谏（主文档 + 武将B §4）记 B03/B05/B06/B07；武神/琴音/七星/狂风/大雾（主文档 + 武将B §4）记 B08/B10/B11/B12/B13；博图（主文档 §2 + 武将C §三-3）记 B23。');
  md.push('');
  md.push('## 三、结论口径与未覆盖项');
  md.push('');
  md.push('- 「已对齐」= 引擎行为与官方原文一致，且已定位修复 commit；「仍简化」= 行为或说明文案仍有缺口；「有 bug」= 与官方或自身文案互相矛盾且会产生错误结算。本次 0 条有 bug。');
  md.push('- 影响面均按实际结算后果评估，无「高」：复核12 M1 后 38 条已对齐、8 条仍简化（天香版本、铁索选择方、无懈逐目标 4 条口径待定，均中；博图、四个界技能未收录，寒冰剑「其有牌」范围口径未定、坐骑逐字来源缺口，均低）；断粮已于复核13 K1 按 3.7.4 官方版对齐。');
  md.push('- 复核12 M1 已把 B02/B04/B05/B07/B12/B13/B22/C04/C09/C11/C12/C16 共 12 条文案按规则遗留清单的官方描述逐字改齐（技能说明 js/skilldesc.js，卡牌说明 js/data.js，狂风公告 js/gods-b.js，徐晃截辎 id=jiezi 写入 js/data.js）。');
  md.push('- 2 条 blocked：C17 坐骑逐字原文（官方页面缺失）、C18 朱雀羽扇 BWIKI 页被破坏；均已写原因，未编造出处。');
  md.push('- 未覆盖：卡牌 §8.6 火计「原文不排除延时锦囊」属查实无差异项，未单列用例；神将主公体力上限 +1（武将B §5-8）属既有实现，不在差异清单内，未单独建用例。');
  md.push('');
  fs.writeFileSync(path.join(outDir, 'legacy_b.md'), md.join('\n'), 'utf8');

  for (const r of results) for (const d of r.details) console.log(d);
  console.log(`\n[audit_legacy_b] cases=${total} pass=${passed} fail=${total - passed} blocked=${blocked} asserts=${flat.length} assertPass=${flat.length - failedAsserts.length}`);
  if (failedAsserts.length) {
    console.log('FAILED ASSERTS:', JSON.stringify(failedAsserts, null, 2));
    process.exitCode = 1;
  }
}
