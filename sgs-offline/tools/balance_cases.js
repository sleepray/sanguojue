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
 * 附加护栏：
 *   B7 8p 内奸对反贼仍一律压反（本轮不改 8p）
 *   B8 5p 双将内奸用控制牌压制主公（双将专属策略）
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
    relEmergency === 'enemy' && vShaEmergency > 0 && relCalm === 'neutral' && vShaCalm <= 0 && vLebuCalm > 0,
    `主公2血：关系=${relEmergency}，杀价值=${vShaEmergency}；主公4血：关系=${relCalm}，杀价值=${vShaCalm}，乐价值=${vLebuCalm}`);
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

// ---------- B8 5p 双将：内奸用控制牌压制主公 ----------
{
  const g = mkGame('5p', 7006, true);
  const lord = g.players.find((p) => p.role === 'lord');
  const ren = g.players.find((p) => p.role === 'renegade');
  lord.hp = 4;
  const ai = new SGS.AI(g, ren.seat, { speed: 0 });
  const vLebu = ai.targetValue(lord, 'lebu', lebuCtx(g));
  const vBing = ai.targetValue(lord, 'bingliang', { card: g.makeCard('bingliang', 'spade', 10, ++cardId), color: 'black', nature: 'normal', a: {} });
  const vSha = ai.targetValue(lord, 'sha', shaCtx(g));
  t('B8', '5p 双将内奸用控制牌压制主公（不直接击杀）', vLebu > 0 && vBing > 0 && vSha <= 0, `对主：乐=${vLebu}，兵粮=${vBing}，杀=${vSha}`);
}

// ---------- 汇总 ----------
const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
console.log(`\nbalance_cases: ${passed}/${results.length} PASS, ${failed} FAIL`);
if (failed) {
  console.log('FAILED:', results.filter((r) => !r.pass).map((r) => r.id).join(', '));
  process.exit(1);
}
