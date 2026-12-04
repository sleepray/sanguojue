/* 复核12 F1 + B-B22（只读审计，不改 js/）
 *
 * F1 界刘备【激将】j_jijiang：
 *   a) 出牌阶段主动入口：buildSkillActions 出 jijiang 动作 → useSkillAction 结算；
 *   b) 需要打出【杀】时的响应入口：resolveDuel / resolveVirtualCard(南蛮) 走 askForSha；
 *   c) 无蜀势力角色时入口不出现；
 *   d) 响应者摸一张；人类/AI 均可发动；
 *   e) 回归：标准刘备（jijiang）响应不额外摸牌（响应者摸牌只属于界激将①）。
 *
 * B-B22 徐晃·截辎 jiezi（锁定技）：
 *   f) 兵粮寸断判定失败 → 目标跳过摸牌阶段 → 徐晃摸一张；
 *   g) 技能跳过（巧变弃牌跳过摸牌阶段）→ 徐晃摸一张；
 *   h) 徐晃自己跳过摸牌阶段 → 不摸；
 *   i) 边界：双雄「改为判定」属于放弃摸牌而非跳过摸牌阶段 → 徐晃不摸
 *      （本项目口径，见 docs/1.1.0-规则遗留清单.md B-B22）。
 *
 * 全部通过真实入口驱动，不直接调用技能结算函数；技能用真实武将 id 注入
 * （引擎单测允许注入，CLAUDE.md 界面规则不适用于本脚本）。
 *
 * 输出：stdout 逐条 PASS/FAIL + 汇总；任一失败退出码 1。
 *       out/tmp/r12_f1/audit.json 为结构化明细。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'ai']) {
  require(path.join(base, f + '.js'));
}
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 730000;
const P = (spec, seat) => {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat,
    name: spec.name || ('P' + seat),
    role: spec.role || 'loyalist',
    isHuman: !!spec.isHuman,
    general: {
      id: 7000 + seat, name: spec.name || ('P' + seat), kingdom: spec.kingdom || '群',
      gender: spec.gender || 'male', hp: maxHp, skills: (spec.skills || []).slice(), pack: 'x',
    },
    kingdom: spec.kingdom || '群',
    gender: spec.gender || 'male',
    hp: spec.hp == null ? maxHp : spec.hp,
    maxHp,
    alive: spec.alive !== false,
    hand: [],
    equips: { weapon: null, armor: null, offhorse: null, defhorse: null },
    judges: [],
    flags: {}, used: {}, once: {}, marks: {}, skip: {},
    chained: false, flipped: false, revealed: false,
    slashCount: 0, givenRende: 0,
    skills: (spec.skills || []).slice(),
  };
};

function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  const lordIndex = specs.findIndex((s) => s.role === 'lord');
  g.lordSeat = lordIndex >= 0 ? lordIndex : 0;
  g.currentSeat = opt.currentSeat == null ? 0 : opt.currentSeat;
  g.turnCount = opt.turnCount == null ? 1 : opt.turnCount;
  g.deck = (opt.deck || []).slice();
  g.discardPile = [];
  g.table = [];
  g.logs = [];
  g.recent = [];
  g.groupWaiting = [];
  g.pause = async () => {};
  g.emit = () => {};
  g.checkWin = () => {};
  g._asks = [];
  g.handler = opt.handler || (async () => null);
  g.ask = async (p, req) => {
    if (!p || !p.alive) return null;
    req.player = p;
    g._asks.push(req);
    g.pendingRequest = req;
    let r;
    try {
      r = await g.handler(p, req);
    } finally {
      g.pendingRequest = null;
    }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  return g;
}

const mk = (g, name, suit, rank) => g.makeCard(name, suit, rank, seq++);
const logText = (g) => (g.logs || []).map((l) => l.text || '');
const logHas = (g, re) => logText(g).some((t) => re.test(t));
const nameOf = (g, p) => p.name;

const results = [];
function check(id, title, cond, detail, extra) {
  const row = { id, title, pass: !!cond, detail, extra: extra || null };
  results.push(row);
  console.log(`${cond ? 'PASS' : 'FAIL'} ${id} ${title} :: ${detail}`);
}

// 取 buildSkillActions 里的激将动作
function jijiangAction(g, p) {
  const acts = [];
  g.buildSkillActions(p, (a) => acts.push(a));
  return { acts, act: acts.find((a) => a.skill === 'jijiang' || a.skill === 'j_jijiang') || null };
}

/* ---------------------------------------------------------------
 * F1a 主动激将（人类界刘备 + AI 界刘备）
 * ------------------------------------------------------------- */
async function caseActive(seatHuman) {
  const tag = seatHuman ? 'F1a' : 'F1b';
  const title = seatHuman ? '主动激将（人类界刘备）' : '主动激将（AI 界刘备）';
  const g = game([
    { name: '界刘备', role: 'lord', kingdom: '蜀', isHuman: seatHuman, skills: ['j_rende', 'j_jijiang'] },
    { name: '关羽', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ], {
    handler: (pl, req) => {
      if (req.type === 'response' && req.need === 'sha' && pl.seat === 1) {
        const sha = g.players[1].hand.find((c) => c.name === 'sha');
        if (sha) return { cardId: sha.id, as: 'sha' };
      }
      return null;
    },
  });
  const p = g.players[0], ally = g.players[1], enemy = g.players[2];
  const sha = mk(g, 'sha', 'club', 7);
  ally.hand = [sha];
  p.hand = [mk(g, 'tao', 'heart', 3)];
  g.deck = [mk(g, 'shan', 'diamond', 4), mk(g, 'sha', 'spade', 8)];
  const { act } = jijiangAction(g, p);
  check(`${tag}-1`, `${title}入口可见`, !!act, `acts=${jijiangAction(g, p).acts.map((a) => a.skill).join(',') || '(none)'}`);
  if (!act) return;
  check(`${tag}-2`, `${title}目标候选合法`, (act.targetCandidates || []).includes(enemy.seat), `targetCandidates=${JSON.stringify(act.targetCandidates)} enemySeat=${enemy.seat}`);
  const lordHand0 = p.hand.length;
  await g.useSkillAction(p, Object.assign({}, act, { targets: [enemy.seat] }));
  check(`${tag}-3`, `${title}造成 1 点伤害`, enemy.hp === 3, `enemy.hp=${enemy.hp}`);
  check(`${tag}-4`, `${title}响应者摸一张`, ally.hand.length === 1 && !ally.hand.some((c) => c.id === sha.id), `ally.hand=${ally.hand.length} 含原杀=${ally.hand.some((c) => c.id === sha.id)}`);
  check(`${tag}-5`, `${title}界刘备本人不额外摸牌`, p.hand.length === lordHand0, `lord.hand=${p.hand.length}→${lordHand0}`);
  check(`${tag}-6`, `${title}战报含激将`, logHas(g, /发动【激将】/), 'log=' + logText(g).filter((t) => /激将/.test(t)).join(' | '));
}

/* ---------------------------------------------------------------
 * F1c 决斗中需要打出【杀】→ 激将代打
 * ------------------------------------------------------------- */
async function caseDuel() {
  const g = game([
    { name: '界刘备', role: 'lord', kingdom: '蜀', skills: ['j_rende', 'j_jijiang'] },
    { name: '关羽', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ], {
    handler: (pl, req) => {
      if (req.type === 'response' && req.need === 'sha' && pl.seat === 1) {
        const sha = g.players[1].hand.find((c) => c.name === 'sha');
        if (sha) return { cardId: sha.id, as: 'sha' };
      }
      return null;
    },
  });
  const p = g.players[0], ally = g.players[1], attacker = g.players[2];
  const sha = mk(g, 'sha', 'club', 9);
  ally.hand = [sha];
  p.hand = [];
  g.deck = [mk(g, 'tao', 'heart', 6)];
  const vc = mk(g, 'juedou', 'spade', 1);
  await g.resolveDuel(attacker, vc, p);
  check('F1c-1', '决斗中界刘备可激将代打', logHas(g, /发动【激将】/), 'log=' + logText(g).filter((t) => /激将|决斗/.test(t)).join(' | '));
  check('F1c-2', '决斗中代打后由许褚受伤', attacker.hp === 3, `attacker.hp=${attacker.hp}`);
  check('F1c-3', '决斗代打响应者摸一张', ally.hand.length === 1 && !ally.hand.some((c) => c.id === sha.id), `ally.hand=${ally.hand.length}`);
  check('F1c-4', '决斗代打界刘备未亲自出杀', p.hand.length === 0, `lord.hand=${p.hand.length}`);
}

/* ---------------------------------------------------------------
 * F1d 南蛮入侵需要打出【杀】→ 激将代打
 * ------------------------------------------------------------- */
async function caseNanman() {
  const g = game([
    { name: '界刘备', role: 'lord', kingdom: '蜀', skills: ['j_rende', 'j_jijiang'] },
    { name: '关羽', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ], {
    handler: (pl, req) => {
      if (req.type === 'response' && req.need === 'sha' && pl.seat === 1) {
        const sha = g.players[1].hand.find((c) => c.name === 'sha');
        if (sha) return { cardId: sha.id, as: 'sha' };
      }
      return null;
    },
  });
  const p = g.players[0], ally = g.players[1], user = g.players[2];
  const sha = mk(g, 'sha', 'club', 10);
  ally.hand = [sha];
  p.hand = [];
  g.deck = [mk(g, 'tao', 'heart', 7)];
  const vc = mk(g, 'nanman', 'spade', 7);
  await g.resolveVirtualCard(user, vc, [p], {});
  check('F1d-1', '南蛮中界刘备可激将代打', logHas(g, /发动【激将】/), 'log=' + logText(g).filter((t) => /激将|南蛮/.test(t)).join(' | '));
  check('F1d-2', '南蛮代打后界刘备不受伤', p.hp === 4, `lord.hp=${p.hp}`);
  check('F1d-3', '南蛮代打响应者摸一张', ally.hand.length === 1 && !ally.hand.some((c) => c.id === sha.id), `ally.hand=${ally.hand.length}`);
}

/* ---------------------------------------------------------------
 * F1g AI 实际决策：出牌阶段从动作列表里选中激将
 * ------------------------------------------------------------- */
async function caseAIDecision() {
  const g = game([
    { name: '界刘备', role: 'lord', kingdom: '蜀', skills: ['j_rende', 'j_jijiang'] },
    { name: '关羽', role: 'loyalist', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', role: 'rebel', kingdom: '魏', skills: [] },
  ]);
  const p = g.players[0], ally = g.players[1], enemy = g.players[2];
  // 敌我身份均已公开（AI 只用公开信息，不透视；未公开时 AI 把对方当中立，不会发动）
  ally.revealed = true;
  enemy.revealed = true;
  ally.hand = [mk(g, 'sha', 'club', 12)];
  p.hand = [mk(g, 'tao', 'heart', 4)];
  g.deck = [mk(g, 'shan', 'diamond', 9)];
  const acts = [];
  g.buildSkillActions(p, (a) => acts.push(a));
  const ai = new SGS.AI(g, 0, { level: 'normal', speed: 0 });
  const chosen = await ai.choosePlay({ actions: acts.concat([{ kind: 'end' }]) });
  check('F1g-1', 'AI 出牌阶段会选择激将', !!chosen && chosen.kind === 'skill' && (chosen.skill === 'jijiang' || chosen.skill === 'j_jijiang'), `chosen=${JSON.stringify({ kind: chosen && chosen.kind, skill: chosen && chosen.skill, targets: chosen && chosen.targets })}`);
  check('F1g-2', 'AI 激将目标为敌方', !!chosen && Array.isArray(chosen.targets) && chosen.targets.includes(enemy.seat), `targets=${JSON.stringify(chosen && chosen.targets)} 敌方座位=${enemy.seat}`);
}

/* ---------------------------------------------------------------
 * F1e 无蜀势力角色 → 入口不出现；标准刘备回归
 * ------------------------------------------------------------- */
function caseNoShu() {
  const g = game([
    { name: '界刘备', role: 'lord', kingdom: '蜀', skills: ['j_rende', 'j_jijiang'] },
    { name: '许褚', kingdom: '魏', skills: [] },
    { name: '张辽', kingdom: '魏', skills: [] },
  ]);
  const p = g.players[0];
  p.hand = [mk(g, 'tao', 'heart', 2)];
  g.deck = [mk(g, 'sha', 'club', 3)];
  const { acts, act } = jijiangAction(g, p);
  check('F1e-1', '无蜀势力时界刘备无激将入口', !act, `acts=${acts.map((a) => a.skill).join(',') || '(none)'}`);
  // 回归：标准刘备仍能出激将入口
  const g2 = game([
    { name: '刘备', role: 'lord', kingdom: '蜀', skills: ['rende', 'jijiang'] },
    { name: '关羽', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ]);
  const p2 = g2.players[0];
  p2.hand = [mk(g2, 'tao', 'heart', 2)];
  g2.deck = [mk(g2, 'sha', 'club', 3)];
  const r2 = jijiangAction(g2, p2);
  check('F1e-2', '标准刘备激将入口保持可用', !!r2.act, `acts=${r2.acts.map((a) => a.skill).join(',') || '(none)'}`);
}

/* ---------------------------------------------------------------
 * F1f 回归：标准刘备决斗代打，响应者不额外摸牌
 * ------------------------------------------------------------- */
async function caseStandardNoDraw() {
  const g = game([
    { name: '刘备', role: 'lord', kingdom: '蜀', skills: ['rende', 'jijiang'] },
    { name: '关羽', kingdom: '蜀', skills: ['wusheng'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ], {
    handler: (pl, req) => {
      if (req.type === 'response' && req.need === 'sha' && pl.seat === 1) {
        const sha = g.players[1].hand.find((c) => c.name === 'sha');
        if (sha) return { cardId: sha.id, as: 'sha' };
      }
      return null;
    },
  });
  const p = g.players[0], ally = g.players[1], attacker = g.players[2];
  const sha = mk(g, 'sha', 'club', 11);
  ally.hand = [sha];
  p.hand = [];
  g.deck = [mk(g, 'tao', 'heart', 8)];
  await g.resolveDuel(attacker, mk(g, 'juedou', 'spade', 2), p);
  check('F1f-1', '标准刘备决斗代打生效', logHas(g, /发动【激将】/), 'log=' + logText(g).filter((t) => /激将/.test(t)).join(' | '));
  check('F1f-2', '标准刘备代打响应者不额外摸牌', ally.hand.length === 0, `ally.hand=${ally.hand.length}`);
}

/* ---------------------------------------------------------------
 * B-B22 截辎
 * ------------------------------------------------------------- */
async function caseJieziBingliang() {
  const g = game([
    { name: '徐晃', kingdom: '魏', skills: ['duanliang', 'jiezi'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ]);
  const xh = g.players[0], victim = g.players[1];
  const bl = mk(g, 'bingliang', 'spade', 5);
  victim.judges = [bl];
  // 判定牌：黑桃 7（非梅花）→ 兵粮寸断生效 → 跳过摸牌阶段
  g.judge = async () => ({ card: mk(g, 'sha', 'spade', 7), color: 'black' });
  g.deck = [mk(g, 'tao', 'heart', 9), mk(g, 'shan', 'diamond', 3)];
  await g.phaseJudge(victim);
  check('B1-1', '兵粮寸断令目标跳过摸牌阶段', victim.skip.draw === true, `skip.draw=${victim.skip.draw}`);
  const hand0 = xh.hand.length;
  await g.phaseDraw(victim);
  check('B1-2', '兵粮跳过摸牌后徐晃摸一张', xh.hand.length === hand0 + 1, `徐晃 hand=${hand0}→${xh.hand.length}`);
  check('B1-3', '截辎战报', logHas(g, /发动【截辎】/), 'log=' + logText(g).filter((t) => /截辎/.test(t)).join(' | '));
  check('B1-4', '跳过者本人不摸牌', victim.hand.length === 0, `victim.hand=${victim.hand.length}`);
}

async function caseJieziSkillSkip() {
  const g = game([
    { name: '徐晃', kingdom: '魏', skills: ['duanliang', 'jiezi'] },
    { name: '张郃', kingdom: '魏', skills: ['qiaobian'] },
  ], {
    handler: (pl, req) => {
      if (req.type === 'chooseOption') return 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseTargets') return [];
      return null;
    },
  });
  const xh = g.players[0], zh = g.players[1];
  zh.hand = [mk(g, 'sha', 'club', 4), mk(g, 'tao', 'heart', 5)];
  xh.hand = [];
  g.deck = [mk(g, 'shan', 'diamond', 6), mk(g, 'wu', 'club', 1)];
  const hand0 = xh.hand.length;
  await g.phaseDraw(zh);
  check('B2-1', '巧变跳过摸牌阶段', zh.skip.draw === true, `skip.draw=${zh.skip.draw}`);
  check('B2-2', '技能跳过摸牌后徐晃摸一张', xh.hand.length === hand0 + 1, `徐晃 hand=${hand0}→${xh.hand.length}`);
  check('B2-3', '截辎战报', logHas(g, /发动【截辎】/), 'log=' + logText(g).filter((t) => /截辎/.test(t)).join(' | '));
}

async function caseJieziSelfSkip() {
  const g = game([
    { name: '徐晃', kingdom: '魏', skills: ['duanliang', 'jiezi'] },
    { name: '许褚', kingdom: '魏', skills: [] },
  ]);
  const xh = g.players[0];
  xh.skip.draw = true;
  g.deck = [mk(g, 'tao', 'heart', 10), mk(g, 'shan', 'diamond', 8)];
  const hand0 = xh.hand.length;
  await g.phaseDraw(xh);
  check('B3-1', '徐晃自己跳过摸牌阶段不触发截辎', xh.hand.length === hand0 && !logHas(g, /截辎/), `徐晃 hand=${hand0}→${xh.hand.length} 截辎战报=${logHas(g, /截辎/)}`);
}

async function caseJieziGiveUpDraw() {
  // 双雄：摸牌阶段「改为进行判定」，属于放弃摸牌而非跳过摸牌阶段 → 截辎不触发
  const g = game([
    { name: '徐晃', kingdom: '魏', skills: ['duanliang', 'jiezi'] },
    { name: '颜良文丑', kingdom: '群', skills: ['shuangxiong'] },
  ], {
    handler: (pl, req) => (req.type === 'chooseOption' ? 'yes' : null),
  });
  const xh = g.players[0], yl = g.players[1];
  yl.hand = [mk(g, 'sha', 'club', 6)];
  xh.hand = [];
  g.deck = [mk(g, 'tao', 'heart', 11)];
  g.judge = async () => ({ card: mk(g, 'shan', 'heart', 2), color: 'red' });
  const hand0 = xh.hand.length;
  await g.phaseDraw(yl);
  check('B4-1', '双雄“改为判定”不是跳过摸牌阶段', !yl.skip.draw, `skip.draw=${yl.skip.draw}`);
  check('B4-2', '放弃摸牌不触发截辎', xh.hand.length === hand0 && !logHas(g, /截辎/), `徐晃 hand=${hand0}→${xh.hand.length} 截辎战报=${logHas(g, /截辎/)}`);
}

(async () => {
  console.log('=== 复核12 F1 界刘备激将 + B-B22 徐晃截辎 审计 ===');
  console.log(`HEAD 技能表：jijiang=${!!D.SKILLS.jijiang} j_jijiang=${!!D.SKILLS.j_jijiang} jiezi=${!!D.SKILLS.jiezi}`);
  await caseActive(true);
  await caseActive(false);
  await caseAIDecision();
  await caseDuel();
  await caseNanman();
  caseNoShu();
  await caseStandardNoDraw();
  await caseJieziBingliang();
  await caseJieziSkillSkip();
  await caseJieziSelfSkip();
  await caseJieziGiveUpDraw();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS，${failed.length} FAIL ===`);
  if (failed.length) console.log('FAIL 明细：\n' + failed.map((r) => `- ${r.id} ${r.title} :: ${r.detail}`).join('\n'));

  const outDir = path.join(__dirname, '..', 'out', 'tmp', 'r12_f1');
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'audit.json'), JSON.stringify({
      head: 'e77b743', generatedAt: new Date().toISOString(),
      skills: { jijiang: !!D.SKILLS.jijiang, j_jijiang: !!D.SKILLS.j_jijiang, jiezi: !!D.SKILLS.jiezi },
      total: results.length, passed: results.length - failed.length, failed: failed.length, results,
    }, null, 2));
  } catch (e) {
    console.error('写 audit.json 失败：' + e.message);
  }
  process.exitCode = failed.length ? 1 : 0;
})().catch((e) => {
  console.error('审计脚本异常：', e);
  process.exitCode = 2;
});
