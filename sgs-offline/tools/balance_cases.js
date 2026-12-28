#!/usr/bin/env node
/* sgs-offline 1.1.0 5 人局平衡护栏用例（纯 node，不依赖浏览器/8899）
 *
 * 用法：node tools/balance_cases.js
 *
 * 覆盖任务书 P5 的 6 条：
 *   B1 场上多于 2 人时，内奸在主公濒死时出桃
 *   B2 只剩主公和内奸时，内奸不救主公
 *   B3 反贼占优时，5p 内奸压反（直接攻击；均势时改为控制牌压制）
 *   B4 主忠占优时，5p 内奸不再一律压反
 *   B5 反贼清空后，内奸不攻击主公
 *   B6 只剩主公和内奸时，内奸全力攻击主公
 * 附加护栏（1.1.0 平衡第二轮）：
 *   B7 8p 内奸对反贼仍一律压反
 *   B8 硬要求 1：5p 均势（主公 >2 血）时，内奸不得对主公使用杀/乐/兵/拆/顺/决斗
 *   B9 硬要求 2：主忠领先且主公 ≥3 血只能控制、主公 ≤2 血连控制也不行、任何窗口不造成伤害
 *   B10 主忠领先时，内奸会削弱“救过主公”的推断忠臣，但只用控制牌、不用伤害（B6）
 *   B11 硬要求 2：5p 内奸在主忠领先时不使用会波及主公的群体锦囊
 *   B12 8p 单将三档使用同一套专用风格分布（不再按难度改阵营偏向）
 *   B13 8p 双将仍走原难度风格表（专用表不误伤双将）
 * 平衡第三轮（B6 统一 5p 内奸规则）新增：
 *   B14 推断忠臣必须有公开行为证据（无证据不削弱）
 *   B15 均势时保存自己：实力接近时对忠臣/反贼都不用控制牌
 *   B16 推断忠臣门槛单将比双将更严（2 次 vs 3 次打已判定反贼）
 *   B17 B5 口径：要求 1 窗口内主公判定区没有乐/兵/闪电时不对主公拆/顺，有则优先取判定牌
 * 复核4（B9）新增：
 *   B18 领先状态没变时不拆自己放的判定牌；领先状态变了才允许拆回
 *
 *   B19 8p 内奸只剩 1～2 名反贼且主忠领先时「养反削忠」，主公危险时回头压反
 *
 * 用例全部通过真实引擎对象 + AI 公开信息接口构造，不注入未公开身份给 AI；
 * 统计口径允许读真实 role，但 AI 代码路径只调用 relation()/targetValue()/choosePeachResponse()。
 */
'use strict';

const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS;
const Game = SGS.Game;

let cardId = 90000;
const results = [];
function t(id, name, cond, detail) {
  results.push({ id, name, pass: !!cond, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail);
}

// 建一局真实 setup 的身份局（角色/座位/公开人数口径与正式对局一致），只用于引擎层断言。
function mkGame(mode, seed, dual) {
  const g = new Game({ mode, seed, humanSeat: -1, dual: !!dual, onUpdate() {} });
  g.setup();
  // setup() 只分配角色/候选；引擎层用例需要 distance() 等读取 skills，补一套无技能的测试武将。
  g.players.forEach((p) => {
    p.general = { id: 8000 + p.seat, name: '测试武将' + p.seat, kingdom: '群', gender: 'male', hp: 4, skills: [], pack: 'x' };
    if (!p.skills) p.skills = [];
    p.kingdom = '群'; p.gender = 'male';
    p.maxHp = 4; if (p.hp == null || p.hp > 4) p.hp = 4;
  });
  g.over = false;
  return g;
}
function roleSeat(g, role, pickSecond) {
  const list = g.players.filter((p) => p.role === role);
  return list.length > (pickSecond ? 1 : 0) ? list[pickSecond ? 1 : 0].seat : (list[0] ? list[0].seat : -1);
}
function shaCtx(g) {
  return { card: g.makeCard('sha', 'spade', 7, ++cardId), color: 'black', nature: 'normal', a: {} };
}
function lebuCtx(g) {
  return { card: g.makeCard('lebu', 'spade', 6, ++cardId), color: 'black', nature: 'normal', a: {} };
}

// ---------- B1/B2 救主硬规则 ----------
{
  const g = mkGame('5p', 7001);
  const lord = g.players.find((p) => p.role === 'lord');
  const ren = g.players.find((p) => p.role === 'renegade');
  const tao = g.makeCard('tao', 'heart', 2, ++cardId);
  ren.hand = [tao];
  const renAI = new SGS.AI(g, ren.seat, { speed: 0 });
  const alive3 = g.players.filter((p) => p.alive).length;
  const save3 = renAI.choosePeachResponse({ dyingSeat: lord.seat, options: [{ cardId: tao.id, as: 'tao' }] });
  // 只剩主公 + 内奸
  for (const p of g.players) if (p.seat !== lord.seat && p.seat !== ren.seat) p.alive = false;
  const save2 = renAI.choosePeachResponse({ dyingSeat: lord.seat, options: [{ cardId: tao.id, as: 'tao' }] });
  t('B1', '场上 >2 人时内奸救主公', !!save3 && save3.cardId === tao.id, `存活 ${alive3} 人（含主公+内奸）→ ${save3 ? '出桃' : '不出桃'}`);
  t('B2', '只剩主公+内奸时内奸不救主公', save2 === null, `存活 ${g.players.filter((p) => p.alive).length} 人 → ${save2 ? '出桃（违规）' : '不出桃'}`);
}

// ---------- B3 反贼占优：5p 内奸压反 ----------
{
  const g = mkGame('5p', 7002);
  const lord = g.players.find((p) => p.role === 'lord');
  const loyal = g.players.find((p) => p.role === 'loyalist');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  // 忠臣已公开阵亡 → 反贼 2 / 主忠 1，反贼占优
  loyal.alive = false; loyal.revealed = true;
  rebels[0].revealed = true; // 身份已公开，内奸可按公开信息判断
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  lord.hp = 2; // 主公危急：直接压反
  const relEmergency = ai.relation(rebels[0]);
  const vShaEmergency = ai.targetValue(rebels[0], 'sha', shaCtx(g));
  lord.hp = 4; // 主公健康：不直接攻击，改用控制牌压制
  const relCalm = ai.relation(rebels[0]);
  const vShaCalm = ai.targetValue(rebels[0], 'sha', shaCtx(g));
  const vLebuCalm = ai.targetValue(rebels[0], 'lebu', lebuCtx(g));
  t('B3', '反贼占优时 5p 内奸压反',
    relEmergency === 'enemy' && vShaEmergency > 0 && relCalm === 'neutral' && vLebuCalm > 0,
    `主公2血：关系=${relEmergency}，杀价值=${vShaEmergency}；主公4血：关系=${relCalm}，杀价值=${vShaCalm}（单将强度参数允许补刀），乐价值=${vLebuCalm}`);
}

// ---------- B4 主忠占优：5p 内奸不再一律压反 ----------
{
  const g = mkGame('5p', 7003);
  const lord = g.players.find((p) => p.role === 'lord');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[1].alive = false; rebels[1].revealed = true; // 反贼剩 1 / 主忠 2
  rebels[0].revealed = true;
  lord.hp = 4;
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const rel = ai.relation(rebels[0]);
  const vSha = ai.targetValue(rebels[0], 'sha', shaCtx(g));
  t('B4', '主忠占优时 5p 内奸不再一律压反', rel === 'neutral' && vSha <= 0, `关系=${rel}，杀价值=${vSha}`);
}

// ---------- B5/B6 反贼清空后的目标 ----------
{
  const g = mkGame('5p', 7004);
  const lord = g.players.find((p) => p.role === 'lord');
  const loyal = g.players.find((p) => p.role === 'loyalist');
  const ren = g.players.find((p) => p.role === 'renegade');
  for (const p of g.players) if (p.role === 'rebel') { p.alive = false; p.revealed = true; }
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const rel5 = ai.relation(lord);
  const vLord5 = ai.targetValue(lord, 'sha', shaCtx(g));
  t('B5', '反贼清空后内奸不攻击主公（>2 人）', rel5 === 'friend' && vLord5 <= 0, `存活 ${g.players.filter((p) => p.alive).length} 人：对主关系=${rel5}，杀价值=${vLord5}`);
  // 只剩主公 + 内奸
  loyal.alive = false;
  const rel2 = ai.relation(lord);
  const vLord2 = ai.targetValue(lord, 'sha', shaCtx(g));
  const picks = ai.chooseTargets({ type: 'chooseTargets', player: g.players[ren.seat], candidates: [lord.seat], min: 1, max: 1, reason: '杀的目标' });
  t('B6', '只剩主公+内奸时内奸全力攻击主公', rel2 === 'enemy' && vLord2 > 0 && picks.length === 1 && picks[0] === lord.seat,
    `关系=${rel2}，杀价值=${vLord2}，目标=${JSON.stringify(picks)}`);
}

// ---------- B7 8p 内奸压反逻辑不变 ----------
{
  const g = mkGame('8p', 7005);
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[0].revealed = true;
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const rel = ai.relation(rebels[0]);
  const vSha = ai.targetValue(rebels[0], 'sha', shaCtx(g));
  t('B7', '8p 内奸对反贼仍一律压反（本轮不改 8p）', rel === 'enemy' && vSha > 0, `关系=${rel}，杀价值=${vSha}`);
}

// ---------- B8 硬要求 1：5p 均势（2v2、主公 >2 血）不碰主公 ----------
{
  const g = mkGame('5p', 7007);
  const lord = g.players.find((p) => p.role === 'lord');
  const ren = g.players.find((p) => p.role === 'renegade');
  lord.hp = 4; // 主公体力 >2，且 5p 开局就是 2 对 2
  lord.judges = [];
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const vals = {
    sha: ai.targetValue(lord, 'sha', shaCtx(g)),
    juedou: ai.targetValue(lord, 'juedou', { card: g.makeCard('juedou', 'spade', 1, ++cardId), color: 'black', nature: 'normal', a: {} }),
    bingliang: ai.targetValue(lord, 'bingliang', { card: g.makeCard('bingliang', 'spade', 10, ++cardId), color: 'black', nature: 'normal', a: {} }),
    lebu: ai.targetValue(lord, 'lebu', lebuCtx(g)),
    guohe: ai.targetValue(lord, 'guohe', { card: g.makeCard('guohe', 'spade', 3, ++cardId), color: 'black', nature: 'normal', a: {} }),
    shunshou: ai.targetValue(lord, 'shunshou', { card: g.makeCard('shunshou', 'spade', 3, ++cardId), color: 'black', nature: 'normal', a: {} }),
  };
  const ok = Object.values(vals).every((v) => v <= 0);
  t('B8', '硬要求1：5p 均势（主公>2血）内奸不对主公出手', ok,
    `主公4血/2对2：${JSON.stringify(vals)}（全部必须 <=0）`);
}

// ---------- B9 硬要求 2：主忠领先时的控制/伤害边界 ----------
{
  const g = mkGame('5p', 7008, true);
  const lord = g.players.find((p) => p.role === 'lord');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[1].alive = false; rebels[1].revealed = true; // 反贼剩1 / 主忠2 → 主忠领先
  lord.judges = [];
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  lord.hp = 4;
  const atkHigh = {
    sha: ai.targetValue(lord, 'sha', shaCtx(g)),
    juedou: ai.targetValue(lord, 'juedou', { card: g.makeCard('juedou', 'spade', 1, ++cardId), color: 'black', nature: 'normal', a: {} }),
  };
  const ctrlHigh = {
    lebu: ai.targetValue(lord, 'lebu', lebuCtx(g)),
    bingliang: ai.targetValue(lord, 'bingliang', { card: g.makeCard('bingliang', 'spade', 10, ++cardId), color: 'black', nature: 'normal', a: {} }),
  };
  lord.hp = 2;
  const ctrlLow = {
    lebu: ai.targetValue(lord, 'lebu', lebuCtx(g)),
    bingliang: ai.targetValue(lord, 'bingliang', { card: g.makeCard('bingliang', 'spade', 10, ++cardId), color: 'black', nature: 'normal', a: {} }),
    guohe: ai.targetValue(lord, 'guohe', { card: g.makeCard('guohe', 'spade', 3, ++cardId), color: 'black', nature: 'normal', a: {} }),
  };
  const ok = atkHigh.sha <= 0 && atkHigh.juedou <= 0 && ctrlHigh.lebu > 0 && ctrlHigh.bingliang > 0
    && ctrlLow.lebu <= 0 && ctrlLow.bingliang <= 0 && ctrlLow.guohe <= 0;
  t('B9', '硬要求2：主忠领先只能控制、主公≤2血不控制、从不伤害', ok,
    `主公4血 攻击=${JSON.stringify(atkHigh)} 控制=${JSON.stringify(ctrlHigh)}；主公2血 控制=${JSON.stringify(ctrlLow)}`);
}

// ---------- B10 主忠领先时削弱推断忠臣 ----------
{
  const g = mkGame('5p', 7009);
  const lord = g.players.find((p) => p.role === 'lord');
  const loyal = g.players.find((p) => p.role === 'loyalist');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[1].alive = false; rebels[1].revealed = true; // 主忠 2 / 反贼 1，主忠领先
  lord.hp = 4;
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  // 只通过公开事件（忠臣救主公）让内奸推断出忠臣，不直接读身份
  ai.observePublicEvent({ kind: 'rescue', seat: loyal.seat, dyingSeat: lord.seat, phase: 'save' });
  ai.observePublicEvent({ kind: 'rescue', seat: loyal.seat, dyingSeat: lord.seat, phase: 'save' });
  const inf = ai.inferred(loyal.seat);
  const rel = ai.relation(loyal);
  const vSha = ai.targetValue(loyal, 'sha', shaCtx(g));
  const vLebu = ai.targetValue(loyal, 'lebu', lebuCtx(g));
  t('B10', '主忠领先时内奸用控制牌削弱推断忠臣、不用伤害', inf === 'friend' && rel === 'neutral' && vSha <= 0 && vLebu > 0,
    `公开救主两次 → 推断=${inf}，关系=${rel}，杀价值=${vSha}（应<=0），乐价值=${vLebu}（应>0）`);
}

// ---------- B11 硬要求 2：主忠领先时不放波及主公的 AOE ----------
{
  const g = mkGame('5p', 7010);
  const lord = g.players.find((p) => p.role === 'lord');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[1].alive = false; rebels[1].revealed = true;
  lord.hp = 4; lord.judges = [];
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const vNanman = ai.scoreAoe('nanman', 'black');
  const vWanjian = ai.scoreAoe('wanjian', 'red');
  t('B11', '硬要求2：主忠领先时内奸不放会波及主公的 AOE', vNanman === 0 && vWanjian === 0,
    `南蛮=${vNanman}，万箭=${vWanjian}（均应为 0）`);
}

// ---------- B12 8p 单将专用风格分布 ----------
{
  const allowed = {
    rebel: ['rebel_aggressive', 'rebel_hidden'],
    loyalist: ['loyal_open', 'loyal_hidden'],
    lord: ['lord_active', 'lord_steady'],
    renegade: ['ren_loyal', 'ren_neutral'],
  };
  const bad = [];
  let ok = true;
  for (const level of ['easy', 'normal', 'hard']) {
    const g = mkGame('8p', 7011);
    g.players.forEach((p, i) => {
      const ai = new SGS.AI(g, i, { speed: 0, level });
      const st = ai.ensureStyle();
      if (!allowed[p.role] || allowed[p.role].indexOf(st) < 0) { ok = false; bad.push(`${level}:${p.role}=${st}`); }
    });
  }
  t('B12', '8p 单将三档使用同一套专用风格分布', ok, ok ? '三档抽取到的风格都在专用表内（无反贼 watch）' : bad.join(','));
}

// ---------- B13 8p 双将仍走原难度风格表 ----------
{
  let sawWatch = false;
  for (let seed = 7012; seed < 7072 && !sawWatch; seed++) {
    const g = mkGame('8p', seed, true);
    g.players.forEach((p, i) => {
      if (p.role !== 'rebel') return;
      const ai = new SGS.AI(g, i, { speed: 0, level: 'easy' });
      if (ai.ensureStyle() === 'rebel_watch') sawWatch = true;
    });
  }
  t('B13', '8p 双将仍按难度抽取风格（专用表不误伤双将）', sawWatch, sawWatch ? '双将 easy 反贼抽到了 rebel_watch' : '60 个 seed 内未抽到 rebel_watch');
}

// ---------- B14 推断忠臣必须有公开行为证据 ----------
{
  const g = mkGame('5p', 7013, true);
  const lord = g.players.find((p) => p.role === 'lord');
  const loyal = g.players.find((p) => p.role === 'loyalist');
  const ren = g.players.find((p) => p.role === 'renegade');
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const before = ai.inferredLoyalist(loyal);
  ai.observePublicEvent({ kind: 'rescue', seat: loyal.seat, dyingSeat: lord.seat, phase: 'save' });
  const after = ai.inferredLoyalist(loyal);
  t('B14', '推断忠臣必须有公开行为证据（救主/打过已判定反贼）', before === false && after === true,
    `无证据=${before}，救主一次后=${after}`);
}

// ---------- B15 均势时保存自己 ----------
{
  const g = mkGame('5p', 7014);
  const lord = g.players.find((p) => p.role === 'lord');
  const loyal = g.players.find((p) => p.role === 'loyalist');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  const ren = g.players.find((p) => p.role === 'renegade');
  rebels[0].revealed = true;
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const lead = ai.renLead();
  ai.observePublicEvent({ kind: 'rescue', seat: loyal.seat, dyingSeat: lord.seat, phase: 'save' });
  const vLoyal = ai.targetValue(loyal, 'lebu', lebuCtx(g));
  const vRebel = ai.targetValue(rebels[0], 'lebu', lebuCtx(g));
  t('B15', '均势时保存自己：不主动削弱任何一方', lead === 'even' && vLoyal <= 0 && vRebel <= 0,
    `实力判定=${lead}；对推断忠臣乐价值=${vLoyal}，对反贼乐价值=${vRebel}（均应<=0）`);
}

// ---------- B16 推断忠臣门槛单将更严 ----------
{
  function probe(dual) {
    const g = mkGame('5p', 7015, dual);
    const loyal = g.players.find((p) => p.role === 'loyalist');
    const rebels = g.players.filter((p) => p.role === 'rebel');
    const ren = g.players.find((p) => p.role === 'renegade');
    rebels[0].revealed = true;
    const ai = new SGS.AI(g, ren.seat, { speed: 0 });
    for (let i = 0; i < 2; i++) ai.noteRenPublicSignal({ kind: 'use', card: 'sha', targets: [rebels[0].seat], seat: loyal.seat });
    return { ai, loyal };
  }
  const d = probe(true), s = probe(false);
  const dInf = d.ai.inferredLoyalist(d.loyal);
  const sInf = s.ai.inferredLoyalist(s.loyal);
  t('B16', '推断忠臣门槛单将比双将更严（2 次打已判定反贼：双将算、单将不算）', dInf === true && sInf === false,
    `2 次打已判定反贼 → 双将推断忠臣=${dInf}（门槛 2），单将推断忠臣=${sInf}（门槛 3）`);
}

// ---------- B17 B5 口径：拆/顺对主公只能拿判定区的牌 ----------
{
  const g = mkGame('5p', 7016);
  const lord = g.players.find((p) => p.role === 'lord');
  const ren = g.players.find((p) => p.role === 'renegade');
  lord.hp = 4; // 要求 1 窗口：主公 >2 血、2 对 2
  lord.judges = [];
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const guoheCtx = { card: g.makeCard('guohe', 'spade', 3, ++cardId), color: 'black', nature: 'normal', a: {} };
  const vNoJudge = ai.targetValue(lord, 'guohe', guoheCtx);
  const lebuCard = g.makeCard('lebu', 'spade', 6, ++cardId);
  lebuCard.type = 'delayed';
  lord.judges = [lebuCard];
  const vJudge = ai.targetValue(lord, 'guohe', guoheCtx);
  const pick = ai.chooseCardFrom({
    type: 'chooseCardFrom', player: g.players[ren.seat], target: lord,
    choices: [{ zone: 'hand', count: 2 }, { zone: 'judge', card: lebuCard }],
    reason: '过河拆桥：选择弃置一张牌',
  });
  t('B17', 'B5 口径：判定区没有乐/兵/闪电时不对主公拆/顺，有则优先取判定牌',
    vNoJudge <= 0 && vJudge > 0 && !!pick && pick.zone === 'judge',
    `判定区空：拆价值=${vNoJudge}（应<=0）；判定区有乐：拆价值=${vJudge}（应>0），实际取牌区域=${pick && pick.zone}`);
}

// ---------- B18 B9：领先状态没变时不拆自己放的判定牌 ----------
{
  const g = mkGame('5p', 7017);
  const lord = g.players.find((p) => p.role === 'lord');
  const ren = g.players.find((p) => p.role === 'renegade');
  const loy = g.players.find((p) => p.role === 'loyalist');
  const rebels = g.players.filter((p) => p.role === 'rebel');
  // 主忠领先：主公 6 血，反贼 1 血空手
  lord.hp = 6; lord.hand = [];
  rebels.forEach((q) => { q.hp = 1; q.hand = []; });
  loy.hp = 4; loy.hand = [];
  ren.hp = 4; ren.hand = [];
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  // 修复前的 ai.js 没有这两个方法：直接记 FAIL，不要抛异常（否则用例区分不出「旧代码」和「真 bug」）
  const hasApi = typeof ai.noteOwnJudgePlacement === 'function' && typeof ai.keepOwnJudge === 'function';
  const lebuCard = g.makeCard('lebu', 'spade', 6, ++cardId);
  lebuCard.type = 'delayed';
  const leadPlaced = ai.renLead();
  if (hasApi) ai.noteOwnJudgePlacement({ kind: 'card', as: 'lebu', subcards: [lebuCard.id], targets: [lord.seat] });
  const rec = ai._ownJudge && ai._ownJudge[lebuCard.id];
  lord.judges = [lebuCard];
  const guoheCtx = { card: g.makeCard('guohe', 'spade', 3, ++cardId), color: 'black', nature: 'normal', a: {} };
  const keepSame = hasApi ? ai.keepOwnJudge(lebuCard) : false;
  const vSame = ai.targetValue(lord, 'guohe', guoheCtx);
  const pickSame = ai.chooseCardFrom({
    type: 'chooseCardFrom', player: g.players[ren.seat], target: lord,
    choices: [{ zone: 'judge', card: lebuCard }], reason: '过河拆桥：选择弃置一张牌',
  });
  // 领先状态变化：反贼回满、主公残血 → 反贼领先
  rebels.forEach((q) => { q.hp = 4; q.hand = []; for (let i = 0; i < 6; i++) q.hand.push(g.makeCard('sha', 'spade', 7, ++cardId)); });
  lord.hp = 1; loy.hp = 1;
  const leadNow = ai.renLead();
  const keepChanged = hasApi ? ai.keepOwnJudge(lebuCard) : false;
  const pickChanged = ai.chooseCardFrom({
    type: 'chooseCardFrom', player: g.players[ren.seat], target: lord,
    choices: [{ zone: 'judge', card: lebuCard }], reason: '过河拆桥：选择弃置一张牌',
  });
  t('B18', 'B9 领先状态没变时不拆自己放的判定牌，领先变了才允许拆',
    hasApi && leadPlaced === 'lord' && !!rec && rec.lead === 'lord' && keepSame === true && vSame <= 0 && pickSame == null &&
    leadNow === 'rebel' && keepChanged === false && !!pickChanged && pickChanged.zone === 'judge',
    `AI 有 keepOwnJudge=${hasApi}；放置时领先=${leadPlaced}（记录=${rec && rec.lead}）；同一状态 keep=${keepSame} 拆价值=${vSame} 取牌=${pickSame && pickSame.zone}；` +
    `领先变为 ${leadNow} keep=${keepChanged} 取牌=${pickChanged && pickChanged.zone}`);
}

// ---------- B19 8p 内奸「养反削忠」 ----------
for (const dual of [false, true]) {
  const g = mkGame('8p', 11, dual);
  const by = (r) => g.players.filter((p) => p.role === r);
  const lord = by('lord')[0], ren = by('renegade')[0], loys = by('loyalist'), rebels = by('rebel');
  g.players.forEach((p) => { p.hp = p.maxHp = 4; p.hand = []; });
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  ai.ensureStyle(); if (!ai.infer) ai.infer = { scores: {} };
  rebels.forEach((q) => { ai.infer.scores[q.seat] = -9; });
  const look = () => ({ 反: ai.relation(rebels[3]), 忠: ai.relation(loys[0]), 主: ai.relation(lord) });
  const four = look();                                  // 4 名反贼都在：一律压反
  rebels.slice(0, 2).forEach((q) => { q.alive = false; q.revealed = true; });
  const two = look();                                   // 剩 2 名、主忠领先：留反贼打忠臣，不碰主公
  ai.infer.scores[rebels[3].seat] = 0;
  const unsure = ai.relation(loys[0]);                  // 反贼没认全：不打没表态的人
  ai.infer.scores[rebels[3].seat] = -9;
  lord.hp = 1; const danger = look();                   // 主公危险：回头压反
  t('B19' + (dual ? '双将' : '单将'), '8p 内奸剩两名反贼且主忠领先时先削忠臣，始终不碰主公',
    four.反 === 'enemy' && four.忠 !== 'enemy' && two.反 === 'neutral' && two.忠 === 'enemy' && unsure !== 'enemy' &&
    danger.反 === 'enemy' && danger.忠 !== 'enemy' && [four, two, danger].every((x) => x.主 === 'friend'),
    JSON.stringify({ four, two, unsure, danger }));
}

// ---------- 汇总 ----------
const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
console.log(`\nbalance_cases: ${passed}/${results.length} PASS, ${failed} FAIL`);
if (failed) {
  console.log('FAILED:', results.filter((r) => !r.pass).map((r) => r.id).join(', '));
  process.exit(1);
}
