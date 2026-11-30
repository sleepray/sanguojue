#!/usr/bin/env node
/* 三国杀 1.0.8/1.1.0 阵营平衡统计
 * 用法：
 *   node tools/balance_bench.js --mode=5p --games=400 --seed=1000 --level=normal
 *   node tools/balance_bench.js --mode=8p --games=100 --seed=1000 --json
 *   node tools/balance_bench.js --mode=5p --games=1000 --dual=1 --seed=1000
 * 指标：胜方阵营/回合/超时、各阵营首个阵亡回合、主公阵亡分布、误伤率、
 * 主公濒死救主率（按机会四类）、AI 身份推断准确率/首次判断回合、
 * 内奸最后两人存活率、内奸压反活跃度（每回合伤害/削弱次数、首次出手回合）、风格（如有）。
 * 真实身份只在本工具里读取，AI 仍只使用自己的公开信息推断。
 *
 * --dual=1        双将口径（与单将同统计项）；省略同旧行为（单将）
 * --commit=xxx    记录 git commit（默认自动读工作区 HEAD，失败记 unknown）
 */
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS;
const Game = SGS.Game;

const argv = process.argv.slice(2);
const flags = {};
for (const a of argv) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) flags[m[1]] = m[2] == null ? true : m[2];
}
const MODE = flags.mode || '8p';
if (!['5p', '8p'].includes(MODE)) { console.error('mode 必须是 5p 或 8p'); process.exit(2); }
const GAMES = Math.max(1, Number(flags.games || 100));
const SEED = Number(flags.seed || flags.startSeed || 1000);
const LEVEL = flags.level || flags.difficulty || 'normal';
if (!['easy', 'normal', 'hard'].includes(LEVEL)) { console.error('level 必须是 easy/normal/hard'); process.exit(2); }
const JSON_OUT = !!flags.json;
const TIMEOUT = Math.max(1000, Number(flags.timeout || 30000));
const PLAYER_ROLE = flags['player-role'] || flags.playerRole || null;
if (PLAYER_ROLE && !['lord','loyalist','rebel','renegade'].includes(PLAYER_ROLE)) { console.error('player-role 必须是 lord/loyalist/rebel/renegade'); process.exit(2); }
const PROXY_LEVEL = flags.proxy || 'easy';
const DUAL = flags.dual === '1' || flags.dual === 'true' || flags.dual === true;
const WORKTREE_AI = path.join(base, 'ai.js');
const AI_FILE = flags.ai ? path.resolve(flags.ai) : WORKTREE_AI;
// commit 字段口径（B3）：统计时 js/ai.js 有未提交改动 → <hash>+dirty；
// 用 --ai=外部文件测变体 → <hash>+alt（提醒该结果不来自这个 commit 的代码）。
let COMMIT = flags.commit ? String(flags.commit) : null;
if (!COMMIT) {
  let head = 'unknown';
  try {
    head = require('child_process').execSync('git rev-parse --short HEAD', {
      cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'],
    }).toString().trim();
  } catch (e) { head = 'unknown'; }
  let suffix = '';
  if (AI_FILE !== WORKTREE_AI) suffix = '+alt';
  else {
    try {
      require('child_process').execSync('git diff --quiet HEAD -- js/ai.js', {
        cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch (e) { suffix = '+dirty'; }
  }
  COMMIT = head + suffix;
}
require(AI_FILE);
const AI_HASH = crypto.createHash('sha256').update(fs.readFileSync(AI_FILE)).digest('hex');
const TAG = flags.tag ? String(flags.tag).replace(/[^a-zA-Z0-9_-]/g, '') + '_' : '';
const OUTDIR = path.join(__dirname, '..', 'out', 'balance');
fs.mkdirSync(OUTDIR, { recursive: true });

const CAMP = { lord: 'lord', loyalist: 'lord', rebel: 'rebel', renegade: 'renegade' };
const ROLE_CN = { lord: '主公', loyalist: '忠臣', rebel: '反贼', renegade: '内奸' };
const HARM_AS = new Set(['sha', 'huosha', 'leisha', 'juedou', 'huogong', 'guohe', 'shunshou', 'lebu', 'bingliang']);
const HARM_SKILL = new Set(['qiangxi', 'tiaoxin', 'lijian', 'quhu', 'j_quhu', 'luanwu', 'luanji', 'nanman', 'wanjian']);
// P3 内奸活跃度拆分：伤害类 / 削弱类（拆牌、控制、判定）
const DAMAGE_AS = new Set(['sha', 'huosha', 'leisha', 'juedou', 'huogong']);
const WEAKEN_AS = new Set(['guohe', 'shunshou', 'lebu', 'bingliang']);
const DAMAGE_SKILL = new Set(['qiangxi', 'tiaoxin', 'lijian', 'quhu', 'j_quhu', 'luanwu', 'luanji', 'nanman', 'wanjian']);
// B1 硬要求口径：内奸对主公的「单体敌意行为」
const LORD_HOSTILE_CARD = new Set(['sha', 'huosha', 'leisha', 'juedou', 'huogong', 'guohe', 'shunshou', 'lebu', 'bingliang', 'jiedao']);
const LORD_HOSTILE_SKILL = new Set(['qiangxi', 'tiaoxin', 'quhu', 'j_quhu', 'lijian']);
const LORD_DAMAGE_CARD = new Set(['sha', 'huosha', 'leisha', 'juedou', 'huogong', 'jiedao']);
const LORD_DAMAGE_SKILL = new Set(['qiangxi', 'tiaoxin', 'lijian', 'quhu', 'j_quhu']);
// 群体锦囊/群体技能：要求 1 明确不算单体敌意，但必须单独计数
const GROUP_AOE = new Set(['nanman', 'wanjian', 'luanji', 'luanwu', 'shen_shenfen']);
const JUDGE_HARM = new Set(['lebu', 'bingliang', 'shandian']);
function aliveRebels(g) { let n = 0; for (const p of g.players) if (p.role === 'rebel' && p.alive) n++; return n; }
// 真实存活人数（统计工具允许读真实身份；AI 代码仍只读公开信息）
function aliveByRole(g, roles) {
  let n = 0;
  for (const p of g.players) if (p.alive && p.role && roles.indexOf(p.role) >= 0) n++;
  return n;
}
function aoeHitsLord(lordP, name, color) {
  if (!lordP) return false;
  if (name === 'nanman') return !lordP.skills.includes('juxiang') && !lordP.skills.includes('huoshou') && !(lordP.equips.armor && lordP.equips.armor.name === 'tengjia');
  if (name === 'wanjian') return !(lordP.equips.armor && lordP.equips.armor.name === 'tengjia') && !(lordP.skills.includes('weimu') && color === 'black');
  return true; // 乱击=万箭、乱武=强制杀、神愤=AOE，均可能波及主公
}
function hasTao(p) {
  if (!p) return false;
  const all = [...(p.hand || []), ...Object.values(p.equips || {}).filter(Boolean)];
  return all.some((c) => c && c.name === 'tao');
}
// 与 cards.js askForPeach() 的选项构造保持一致：桃 / 酒（自己或龙胆）/ 急救红牌
function peachOptionCount(g, healer, dying) {
  if (!healer || !dying) return 0;
  if (healer.flags && healer.flags.noHand) return 0;
  const cur = g.players[g.currentSeat];
  if (cur && cur.alive && (cur.skills || []).includes('wansha') && healer.seat !== dying.seat && healer.seat !== cur.seat) return 0;
  let n = 0;
  const skills = healer.skills || [];
  for (const c of [...(healer.hand || []), ...Object.values(healer.equips || {}).filter(Boolean)]) {
    if (!c) continue;
    if (c.name === 'tao') n++;
    else if (c.name === 'jiu' && (healer.seat === dying.seat || skills.includes('j_longdan'))) n++;
    else if (skills.includes('jijiu') && c.color === 'red' && healer.seat !== g.currentSeat) n++;
  }
  return n;
}
function finishRescueEpisode(b, ep) {
  const c = b.rescueCls;
  if (!ep.rg) { c.skippedRenDead++; return; }
  if (!ep.hadTao) { c.skippedNoTao++; return; }
  if (ep.aliveN <= 2) { c.cat1++; return; } // 只剩主公+内奸：规则本就不该救
  c.opportunities++;
  if (ep.violation) { c.cat3++; return; } // 被询问了、有桃、>2 人却不出桃 = P0
  if (ep.savedByRen) { c.saved++; return; }
  if (ep.savedBeforeRen) { c.cat2++; return; } // 轮到内奸前已被别人救回
  let reason;
  if (ep.blocked) reason = 'blocked_' + ep.blocked;
  else if (!ep.asked && ep.lordAlive && ep.lordHp > 0) reason = 'lord_escaped_by_skill'; // 涅槃/不屈等
  else if (!ep.asked && (!ep.lordAlive || ep.lordHp <= 0)) reason = 'lord_died_without_ask';
  else if (ep.saved && ep.savedByOther) reason = 'saved_after_ren_pass_no_tao';
  else reason = 'unclassified';
  c.cat4++;
  c.cat4Reasons[reason] = (c.cat4Reasons[reason] || 0) + 1;
}
function sameCamp(a, b) {
  if (a === 'lord' || a === 'loyalist') return b === 'lord' || b === 'loyalist';
  if (a === 'rebel') return b === 'rebel';
  return b === 'renegade';
}
function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
function ci(k, n) { const [a, b] = wilson(k, n); return { low: +(a * 100).toFixed(1), high: +(b * 100).toFixed(1) }; }
function pct(k, n) { return n ? +(100 * k / n).toFixed(1) : null; }

// ---- 全局钩子：误伤、救援、身份推断、内奸压反活跃度 ----
// B5：内奸拆/顺是否属于「协助拆判定」必须看引擎实际取走的牌（zone === 'judge' 且是乐/兵/闪电），
// 而不是只看主公判定区里有没有牌。包装 pickCardFrom 记录「谁从谁的哪个区域拿了什么」；
// 延时锦囊放置后按实体牌 id 给判定区的牌对象打 _placedBy（拿不到来源记 null，不伪造）。
// B9：内奸拆自己放的判定牌。放置与拆除时各记一次 renLead()（lord/rebel/even），
// 按「同一领先状态」「领先状态已变化」分别计数；只统计 judgePick.placedBy === 内奸自己。
// renLead() 只读公开信息（campStrength），无随机数、无状态写入，统计钩子不会改变对局结果。
function aiLeadOf(g, seat) {
  const ai = g && g.agents && g.agents[seat];
  if (!ai || typeof ai.renLead !== 'function') return null;
  try { return ai.renLead(); } catch (e) { return null; }
}

const origPickCardFrom = Game.prototype.pickCardFrom;
Game.prototype.pickCardFrom = async function (target, chooser, opts) {
  const b = this._balance;
  const judgeIds = target && Array.isArray(target.judges) ? new Set(target.judges.map((c) => c && c.id)) : null;
  const handIds = target && Array.isArray(target.hand) ? new Set(target.hand.map((c) => c && c.id)) : null;
  const equipIds = target && target.equips ? new Set(Object.values(target.equips).filter(Boolean).map((c) => c.id)) : null;
  // B9：取牌（拆除）时刻的领先状态，取 orig 之前 = AI 决策时刻
  const leadAtPick = chooser ? aiLeadOf(this, chooser.seat) : null;
  const card = await origPickCardFrom.call(this, target, chooser, opts);
  const stack = b && b._actionStack;
  if (card && target && chooser && Array.isArray(stack) && stack.length) {
    let zone = null;
    if (judgeIds && judgeIds.has(card.id)) zone = 'judge';
    else if (handIds && handIds.has(card.id)) zone = 'hand';
    else if (equipIds && equipIds.has(card.id)) zone = 'equip';
    stack[stack.length - 1].picks.push({
      chooser: chooser.seat, target: target.seat, zone,
      name: card.name, placedBy: card._placedBy == null ? null : card._placedBy,
      placedLead: card._placedLead == null ? null : card._placedLead, leadAtPick,
    });
  }
  return card;
};

function markJudgePlacer(g, p, act) {
  if (!p || !act || act.kind !== 'card') return;
  if (!JUDGE_HARM.has(act.as || '')) return;
  const ids = new Set((act.subcards || []).filter((x) => x != null));
  if (!ids.size) return;
  const targets = Array.isArray(act.targets) && act.targets.length ? act.targets : [p.seat];
  for (const s of targets) {
    const q = g.players[s];
    if (!q || !Array.isArray(q.judges)) continue;
    for (const c of q.judges) if (c && ids.has(c.id) && c._placedBy == null) {
      c._placedBy = p.seat;
      c._placedLead = aiLeadOf(g, p.seat); // B9：放置时刻的领先状态
      // B9 分母：内奸放在主公判定区的判定牌（按放置时领先状态分档）
      const rl = g._balance && g._balance.renLord;
      if (rl && p.role === 'renegade' && s === g.lordSeat) {
        rl.renJudgePlacedOnLord++;
        const k = c._placedLead || 'unknown';
        rl.renJudgePlacedOnLordByLead[k] = (rl.renJudgePlacedOnLordByLead[k] || 0) + 1;
      }
    }
  }
}

// 拆/顺在动作结算后才能判定是否协助：实际取走的是判定区的乐/兵/闪电才算协助。
// 口径（B5，效果口径）：违规只算「实际对主公产生了该窗口禁止的效果」——
//   取走判定区乐/兵/闪电 → 协助，不计敌意；
//   取走手牌/装备 → 敌意效果，按窗口计违规；
//   一张都没取到（被无懈抵消 / 无牌可取）→ 对主公没有任何效果，单列 judgeCleanupNullified，
//   既不计协助也不计违规（否则无懈由别人决定，违规数永远不可能为 0）。
function classifyLordAction(b, g, p, item, picks) {
  const rl = b.renLord;
  const onLord = (picks || []).filter((k) => k && k.chooser === p.seat && k.target === g.lordSeat);
  const judgePick = onLord.find((k) => k.zone === 'judge' && JUDGE_HARM.has(k.name)) || null;
  const actualCleanup = !!judgePick;
  const noEffect = !onLord.length;
  if (item.isSplit) {
    const wkey = item.win || 'none';
    if (item.oldCleanupIntent) {
      rl.judgeCleanupOld++;
      if (actualCleanup) {
        rl.judgeCleanupOldActualJudge++;
        rl.judgeCleanupOldActualJudgeWin[wkey] = (rl.judgeCleanupOldActualJudgeWin[wkey] || 0) + 1;
      } else if (onLord.length) {
        rl.judgeCleanupOldActualOther++;
        rl.judgeCleanupOldActualOtherWin[wkey] = (rl.judgeCleanupOldActualOtherWin[wkey] || 0) + 1;
        const k = onLord[0];
        const key = (k.zone || 'unknown') + ':' + (k.name || '?');
        rl.judgeCleanupOldOtherZones[key] = (rl.judgeCleanupOldOtherZones[key] || 0) + 1;
      } else {
        rl.judgeCleanupOldNoPick++;
        rl.judgeCleanupOldNoPickWin[wkey] = (rl.judgeCleanupOldNoPickWin[wkey] || 0) + 1;
      }
    }
    if (actualCleanup) {
      rl.judgeCleanup++;
      if (judgePick.placedBy === p.seat) {
        rl.judgeCleanupSelf++;
        // B9：内奸拆自己放的判定牌 —— 放置时与拆除时的领先状态比较
        const pl = judgePick.placedLead == null ? null : judgePick.placedLead;
        const cl = judgePick.leadAtPick == null ? null : judgePick.leadAtPick;
        const rec = {
          seed: b.seed, turn: g.turnCount, action: item.name, card: judgePick.name,
          placedLead: pl, cleanupLead: cl, win: item.win || 'none',
          lordHp: item.lordHp, lc: item.lc, rb: item.rb,
          lordJudges: (g.players[g.lordSeat] && g.players[g.lordSeat].judges || []).map((c) => c && c.name).join(','),
        };
        if (pl == null || cl == null) {
          rl.judgeCleanupSelfLeadUnknown++;
        } else if (pl === cl) {
          rl.judgeCleanupSelfSameLead++;
          if (rl.judgeCleanupSelfSameSeeds.length < 10) rl.judgeCleanupSelfSameSeeds.push(rec);
        } else {
          rl.judgeCleanupSelfChangedLead++;
          if (rl.judgeCleanupSelfChangedSeeds.length < 10) rl.judgeCleanupSelfChangedSeeds.push(rec);
        }
      } else if (judgePick.placedBy == null) rl.judgeCleanupUnknown++;
      else rl.judgeCleanupOther++;
      if (!item.oldCleanupIntent) rl.judgeCleanupNewOnly++;
    }
    if (noEffect) {
      rl.judgeCleanupNullified++;
      rl.judgeCleanupNullifiedWin[wkey] = (rl.judgeCleanupNullifiedWin[wkey] || 0) + 1;
      if (!item.oldCleanupIntent && rl.judgeCleanupNullifiedSeeds.length < 10) {
        rl.judgeCleanupNullifiedSeeds.push({
          seed: b.seed, turn: g.turnCount, action: item.name, win: wkey,
          lordHp: item.lordHp, lc: item.lc, rb: item.rb,
          lordJudges: (g.players[g.lordSeat] && g.players[g.lordSeat].judges || []).map((c) => c && c.name).join(','),
        });
      }
      return; // 对主公没有任何效果，不按窗口计违规
    }
  }
  if (actualCleanup) return; // 协助拆判定，不计入敌意口径
  if (item.win === 'req1') {
    rl.req1Violations++;
    if (rl.req1Seeds.length < 20) {
      rl.req1Seeds.push({
        seed: b.seed, turn: g.turnCount, action: item.name, lordHp: item.lordHp, lc: item.lc, rb: item.rb,
        pick: onLord.length ? (onLord[0].zone + ':' + onLord[0].name) : 'none',
      });
    }
  } else if (item.win === 'req2') {
    rl.req2Actions++;
    if (item.dmg) {
      rl.req2DamageViolations++;
      if (rl.req2Seeds.length < 20) rl.req2Seeds.push({ seed: b.seed, turn: g.turnCount, action: item.name, kind: 'damage', lordHp: item.lordHp, lc: item.lc, rb: item.rb });
    } else if (item.lordHp >= 3) rl.req2Control++;
    else {
      rl.req2LowHpViolations++;
      if (rl.req2Seeds.length < 20) rl.req2Seeds.push({ seed: b.seed, turn: g.turnCount, action: item.name, kind: 'control_lowhp', lordHp: item.lordHp, lc: item.lc, rb: item.rb });
    }
  } else if (item.win === 'other') {
    rl.otherLordHostile++;
  }
}

const origExecute = Game.prototype.executeAction;
Game.prototype.executeAction = async function (p, act) {
  const b = this._balance;
  if (!b || !act || !p || !p.role) return origExecute.call(this, p, act);
  // 需要按「实际取走的牌」判定的条目，动作结算后再分类（见 classifyLordAction）
  const pending = [];
  {
    const t = (act.kind === 'card' ? act.as : act.skill) || '';
    const harm = (act.kind === 'card' && HARM_AS.has(t)) || (act.kind === 'skill' && HARM_SKILL.has(t));
    if (harm) {
      const targets = Array.isArray(act.targets) ? act.targets : [];
      const actorCamp = CAMP[p.role];
      let anySame = false;
      targets.forEach(s => {
        const q = this.players[s];
        if (!q || q.seat === p.seat || !q.role) return;
        b.harmTargets++;
        const bc = b.harmByCamp[actorCamp] || (b.harmByCamp[actorCamp] = { targets: 0, same: 0 });
        bc.targets++;
        if (sameCamp(p.role, q.role)) { b.friendlyTargets++; bc.same++; anySame = true; }
      });
      if (targets.length) {
        b.harmActions++;
        if (anySame) b.friendlyActions++;
      }
    }
    // ---- P3：反贼清空之前，内奸主动伤害/削弱（真实反贼 + AI 当前判定） ----
    if (p.role === 'renegade' && aliveRebels(this) > 0) {
      const targets = Array.isArray(act.targets) ? act.targets : [];
      const cardT = act.kind === 'card' ? (act.as || '') : null;
      const skillT = act.kind === 'skill' ? (act.skill || '') : null;
      const isDamage = (cardT && (DAMAGE_AS.has(cardT) || cardT === 'nanman' || cardT === 'wanjian')) || (skillT && DAMAGE_SKILL.has(skillT));
      const isWeaken = !!(cardT && WEAKEN_AS.has(cardT));
      // B6：区分「直接打忠臣」与「群体锦囊波及」；直接伤害再区分是否被判定为推断忠臣
      const isAoe = !!(GROUP_AOE.has(cardT || skillT || '') || (skillT && (skillT === 'luanji' || skillT === 'nanman' || skillT === 'wanjian')));
      if (isDamage || isWeaken) {
        const ai = this.agents && this.agents[p.seat];
        if (b.ren.firstAction == null) {
          b.ren.firstAction = this.turnCount;
          b.ren.firstActionSum += this.turnCount;
          b.ren.firstActionCount++;
        }
        let onTrueRebel = false, onInferredEnemy = false, onAnyEnemy = false;
        try {
          const ld = ai && ai.renLead ? ai.renLead() : 'even';
          if (ld === 'lord') b.ren.leadLord++; else if (ld === 'rebel') b.ren.leadRebel++; else b.ren.leadEven++;
        } catch (e) { /* ignore */ }
        for (const s of targets) {
          const q = this.players[s];
          if (!q || q.seat === p.seat || !q.role) continue;
          let rel = 'neutral';
          try { rel = ai && ai.relation ? ai.relation(q) : 'neutral'; } catch (e) { rel = 'neutral'; }
          if (rel === 'enemy') onAnyEnemy = true;
          if (q.role === 'loyalist') {
            b.ren.loyalTargets++;
            if (isDamage) {
              b.ren.loyalDamage++;
              if (isAoe) b.ren.loyalDamageAoe++;
              else {
                b.ren.loyalDamageDirect++;
                let infL0 = false;
                try { infL0 = !!(ai && ai.inferredLoyalist && ai.inferredLoyalist(q)); } catch (e) { infL0 = false; }
                if (infL0) b.ren.loyalDamageInferred++; else b.ren.loyalDamageNonInferred++;
              }
            } else {
              b.ren.loyalControl++;
              if (isAoe) b.ren.loyalControlAoe++;
            }
            if (rel === 'enemy') b.ren.loyalEnemyTargets++;
            try { if (ai && ai.inferred && ai.inferred(q.seat) === 'friend') b.ren.loyalInferredFriendTargets++; } catch (e) { /* ignore */ }
          }
          if (q.role === 'rebel') {
            onTrueRebel = true;
            if (isDamage) b.ren.rebelDamage++; else b.ren.rebelControl++;
            let infRebel = false;
            try { infRebel = !!(ai && ai.inferred && ai.inferred(q.seat) === 'enemy'); } catch (e) { infRebel = false; }
            if (rel === 'enemy' || infRebel) onInferredEnemy = true;
          }
          // B6：内奸按「推断忠臣」打击的目标，与真实身份比对算误判率
          let infLoyal = false;
          try { infLoyal = !!(ai && ai.inferredLoyalist && ai.inferredLoyalist(q)); } catch (e) { infLoyal = false; }
          if (infLoyal) {
            b.ren.inferredLoyalTargets++;
            if (isDamage) b.ren.inferredLoyalDamage++; else b.ren.inferredLoyalControl++;
            if (q.role === 'rebel') b.ren.inferredLoyalOnRebel++;
            else if (q.role === 'loyalist') b.ren.inferredLoyalOnLoyal++;
            else b.ren.inferredLoyalOnOther++;
          }
        }
        if (onTrueRebel || onAnyEnemy) {
          const rn = b.ren;
          rn.actions++;
          if (isDamage) rn.damage++; else rn.weaken++;
          if (onTrueRebel) rn.trueRebelActions++; else rn.otherEnemyActions++;
          if (onInferredEnemy) {
            rn.inferredRebelActions++;
            if (rn.firstRebelTurn == null) {
              rn.firstRebelTurn = this.turnCount;
              rn.firstRebelTurnSum += this.turnCount;
              rn.firstRebelTurnCount++;
            }
          }
          if (onAnyEnemy) rn.enemyActions++;
          if (rn.firstTurn == null) {
            rn.firstTurn = this.turnCount;
            rn.firstTurnSum += this.turnCount;
            rn.firstTurnCount++;
          }
        }
      }
    }
    // ---- B1 硬要求：反贼清空前，内奸对主公的单体敌意行为（要求 1、2 必须 0 违规） ----
    if (p.role === 'renegade' && this.players[this.lordSeat]) {
      const lordP = this.players[this.lordSeat];
      const rb = aliveByRole(this, ['rebel']);
      const lc = aliveByRole(this, ['lord', 'loyalist']);
      const cardT = act.kind === 'card' ? (act.as || '') : null;
      const skillT = act.kind === 'skill' ? (act.skill || '') : null;
      const name = cardT || skillT || '';
      const targets = Array.isArray(act.targets) ? act.targets : [];
      const hitsLord = targets.indexOf(this.lordSeat) >= 0;
      const hostile = (cardT && LORD_HOSTILE_CARD.has(cardT)) || (skillT && LORD_HOSTILE_SKILL.has(skillT));
      const groupAoe = GROUP_AOE.has(name);
      const rl = b.renLord;
      const isSplit = cardT === 'guohe' || cardT === 'shunshou';
      // 旧口径（意图）：只看主公判定区当时有没有乐/兵/闪电。保留用于「修正前后对比」。
      const oldCleanupIntent = !!(hostile && hitsLord && isSplit &&
        Array.isArray(lordP.judges) && lordP.judges.some((c) => c && JUDGE_HARM.has(c.name)));
      // 动作发起时的窗口（结算后的血量/人数变化不影响口径判定）
      let win = 'none';
      if (lordP && lordP.alive && rb > 0) {
        if (lordP.hp > 2 && lc <= rb) win = 'req1';
        else if (lc > rb) win = 'req2';
        else win = 'other';
      }
      const dmg = (cardT && LORD_DAMAGE_CARD.has(cardT)) || (skillT && LORD_DAMAGE_SKILL.has(skillT));
      if (win === 'req1' && groupAoe) {
        // 要求 1：主公体力 >2 且主忠人数不多于反贼 → 不得有任何单体敌意行为（群体锦囊单列）
        rl.req1Aoe++;
        const sid = (act.subcards || [])[0];
        const used = sid == null ? null : ((p.hand || []).find((c) => c && c.id === sid) || Object.values(p.equips || {}).find((c) => c && c.id === sid));
        if (aoeHitsLord(lordP, name, used ? used.color : null)) rl.req1AoeHitLord++;
      } else if (win === 'req2' && groupAoe) {
        rl.req2Aoe++;
        const sid2 = (act.subcards || [])[0];
        const used2 = sid2 == null ? null : ((p.hand || []).find((c) => c && c.id === sid2) || Object.values(p.equips || {}).find((c) => c && c.id === sid2));
        if (aoeHitsLord(lordP, name, used2 ? used2.color : null)) rl.req2AoeHitLord++;
      }
      if (hitsLord && hostile && !groupAoe) {
        if (isSplit) {
          // 拆/顺：是否协助要看实际取走的牌 → 结算后分类
          pending.push({ isSplit: true, oldCleanupIntent, win, name, lordHp: lordP ? lordP.hp : 0, lc, rb, dmg: false });
        } else if (win === 'req1') {
          rl.req1Violations++;
          if (rl.req1Seeds.length < 20) rl.req1Seeds.push({ seed: b.seed, turn: this.turnCount, action: name, lordHp: lordP.hp, lc, rb });
        } else if (win === 'req2') {
          rl.req2Actions++;
          if (dmg) {
            rl.req2DamageViolations++;
            if (rl.req2Seeds.length < 20) rl.req2Seeds.push({ seed: b.seed, turn: this.turnCount, action: name, kind: 'damage', lordHp: lordP.hp, lc, rb });
          } else if (lordP.hp >= 3) rl.req2Control++;
          else {
            rl.req2LowHpViolations++;
            if (rl.req2Seeds.length < 20) rl.req2Seeds.push({ seed: b.seed, turn: this.turnCount, action: name, kind: 'control_lowhp', lordHp: lordP.hp, lc, rb });
          }
        } else if (win === 'other') {
          // 其余窗口（主公 ≤2 血且主忠不占优）：不属 B1 两条，单独记录便于报告解释
          rl.otherLordHostile++;
        }
      }
    }
    // 补充：反贼清空前，主公 AI 对内奸实际做出的敌意行动（玩家视角的“被怀疑”）
    if (p.role === 'lord' && this.players[this.lordSeat] && aliveRebels(this) > 0) {
      const renP = this.players.find((x) => x.alive && x.role === 'renegade');
      if (renP) {
        const cardT = act.kind === 'card' ? (act.as || '') : null;
        const skillT = act.kind === 'skill' ? (act.skill || '') : null;
        const targets = Array.isArray(act.targets) ? act.targets : [];
        const hostile = (cardT && LORD_HOSTILE_CARD.has(cardT)) || (skillT && LORD_HOSTILE_SKILL.has(skillT));
        if (hostile && targets.indexOf(renP.seat) >= 0) {
          b.renLord.lordHostileOnRen++;
          if (b.renLord.lordHostileOnRen === 1) b.renLord.lordHostileOnRenGames++;
        }
      }
    }
  }
  const entry = { seat: p.seat, picks: [] };
  b._actionStack.push(entry);
  let ret;
  try {
    ret = await origExecute.call(this, p, act);
  } finally {
    b._actionStack.pop();
  }
  // 判定牌放置者：延时锦囊结算后按实体牌 id 标记（拿不到来源记 null，不伪造）
  markJudgePlacer(this, p, act);
  // 拆/顺按实际取牌结果分类（协助拆判定 / 违规）
  for (const item of pending) classifyLordAction(b, this, p, item, entry.picks);
  return ret;
};

const origPeach = Game.prototype.askForPeach;
Game.prototype.askForPeach = async function (healer, dying) {
  const b = this._balance;
  let eligible = false;
  const lordDying = !!(b && healer && dying && dying.role === 'lord');
  if (lordDying && (healer.role === 'loyalist' || healer.role === 'renegade')) {
    const hasPeach = hasTao(healer);
    if (hasPeach) { b.rescueChances++; b.rescueByRole[healer.role] = b.rescueByRole[healer.role] || { chances: 0, success: 0 }; b.rescueByRole[healer.role].chances++; eligible = true; }
  }
  // P2 分类：内奸被询问时是否有桃、是否 >2 人（规则要求必救）
  const ep = b ? b._curEp : null;
  let renConsulted = false;
  let renHadPeach = false;
  if (lordDying && healer.role === 'renegade') {
    renHadPeach = peachOptionCount(this, healer, dying) > 0;
    if (renHadPeach) {
      const cur = this.players[this.currentSeat];
      const blockedWansha = !!(cur && cur.alive && (cur.skills || []).includes('wansha') && healer.seat !== dying.seat && healer.seat !== cur.seat);
      const blockedNoHand = !!(healer.flags && healer.flags.noHand);
      if (blockedWansha || blockedNoHand) {
        b.rescueCls.blockedWansha += blockedWansha ? 1 : 0;
        b.rescueCls.blockedNoHand += blockedNoHand ? 1 : 0;
        if (ep && !ep.blocked) ep.blocked = blockedWansha ? 'wansha' : 'noHand';
      } else {
        renConsulted = true;
        const aliveN = this.alivePlayers.length;
        if (aliveN > 2) { b.rescueCls.asksGt2++; if (ep) ep.askedGt2 = true; }
        else { b.rescueCls.asksLe2++; if (ep) ep.askedLe2 = true; }
        if (ep) ep.asked = true;
      }
    }
  }
  const r = await origPeach.call(this, healer, dying);
  if (renConsulted && renHadPeach) {
    const aliveN = this.alivePlayers.length;
    if (aliveN > 2) { if (r) b.rescueCls.asksGt2Saved++; else b.rescueCls.asksGt2Passed++; }
    else { if (r) b.rescueCls.asksLe2Saved++; else b.rescueCls.asksLe2Passed++; }
  }
  if (eligible && r) { b.rescueSuccess++; b.rescueByRole[healer.role].success++; }
  if (ep) {
    if (r) {
      ep.saved = true;
      if (healer.role === 'renegade') ep.savedByRen = true;
      else {
        ep.savedByOther = true;
        if (!ep.askedGt2 && !ep.askedLe2) ep.savedBeforeRen = true;
      }
    } else if (renConsulted && renHadPeach) {
      ep.passed = true;
      if (this.alivePlayers.length > 2) {
        ep.violation = true;
        if (b.rescueCls.cat3Seeds.length < 30) b.rescueCls.cat3Seeds.push({ seed: b.seed, turn: this.turnCount, alive: this.alivePlayers.length });
      }
    }
  }
  return r;
};

const origDying = Game.prototype.dying;
Game.prototype.dying = async function (p, source) {
  const b = this._balance;
  let ep = null;
  if (b && p && p.alive && p.hp <= 0 && p.role === 'lord') {
    const rg = this.players.find((x) => x.alive && x.role === 'renegade');
    ep = {
      rg: rg || null,
      aliveN: this.alivePlayers.length,
      hadTao: rg ? peachOptionCount(this, rg, p) > 0 : false,
      asked: false, askedGt2: false, askedLe2: false,
      saved: false, savedByRen: false, savedByOther: false, savedBeforeRen: false,
      passed: false, blocked: null, violation: false,
      lordAlive: false, lordHp: 0,
    };
    b.rescueCls.episodes++;
    b.rescueCls.lordDying++;
  }
  const prevEp = b ? b._curEp : null;
  if (b) b._curEp = ep;
  try {
    return await origDying.call(this, p, source);
  } finally {
    if (b) {
      b._curEp = prevEp;
      if (ep) {
        ep.lordAlive = !!(p && p.alive);
        ep.lordHp = p ? p.hp : 0;
        finishRescueEpisode(b, ep);
      }
    }
  }
};

const origKill = Game.prototype.kill;
Game.prototype.kill = async function (p, source) {
  const before = p && p.alive;
  const r = await origKill.call(this, p, source);
  if (before && p && !p.alive && this._balance) {
    this._balance.deathSeq++;
    p._balanceDeathOrder = this._balance.deathSeq;
  }
  return r;
};

const origTakeTurn = Game.prototype.takeTurn;
Game.prototype.takeTurn = async function () {
  const b = this._balance;
  const turnBefore = this.turnCount;
  if (b) {
    const p = this.players[this.currentSeat];
    if (p && p.alive && p.role === 'renegade' && aliveRebels(this) > 0) {
      b.ren.turns++;
      b.ren.games = 1;
    }
  }
  const r = await origTakeTurn.call(this);
  if (b && !this.over) {
    sampleInference(this);
    sampleLordJudge(this, turnBefore);
  }
  return r;
};

// B1 要求 3：反贼清空之前，主公 AI 把内奸判 enemy 的回合占比 / 首次判 enemy 回合。
// 只在主公自己的回合真正执行后采样（跳回合/阵亡不算），relation 与 inferred 分开记录。
function sampleLordJudge(g, turnBefore) {
  const b = g._balance;
  if (!b) return;
  if (g.turnCount === turnBefore) return; // 本回合被跳过（翻面/已阵亡）
  const lord = g.players[g.lordSeat];
  if (!lord || !lord.alive || lord.role !== 'lord') return;
  if (aliveRebels(g) <= 0) return;
  const ren = g.players.find((x) => x.alive && x.role === 'renegade');
  const ai = g.agents && g.agents[lord.seat];
  if (!ren || !ai) return;
  const rl = b.renLord;
  rl.lordTurns++;
  let rel = 'neutral', inf = 'neutral';
  try { rel = ai.relation ? ai.relation(ren) : 'neutral'; } catch (e) { rel = 'neutral'; }
  try { inf = ai.inferred ? ai.inferred(ren.seat) : 'neutral'; } catch (e) { inf = 'neutral'; }
  if (rel === 'enemy') {
    rl.lordEnemyTurns++;
    if (rl.lordFirstEnemyTurn == null) rl.lordFirstEnemyTurn = g.turnCount;
  }
  if (inf === 'enemy') {
    rl.lordInferEnemyTurns++;
    if (rl.lordFirstInferEnemyTurn == null) rl.lordFirstInferEnemyTurn = g.turnCount;
  }
}

function sampleInference(g) {
  const b = g._balance;
  if (!b || !g.agents) return;
  g.agents.forEach((ai, aiSeat) => {
    if (!ai || !ai.p || !ai.p.role) return;
    if (typeof ai.scanPublicEvents === 'function') { try { ai.scanPublicEvents(); } catch (e) { /* ignore */ } }
    for (const q of g.players) {
      if (!q || q.seat === aiSeat || !q.role || !q.alive) continue;
      let rel = 'neutral';
      try { rel = ai.inferred ? ai.inferred(q.seat) : 'neutral'; } catch (e) { /* ignore */ }
      if (rel !== 'friend' && rel !== 'enemy') continue;
      const truthFriend = sameCamp(ai.p.role, q.role);
      b.infer.total++;
      if ((rel === 'friend') === truthFriend) b.infer.correct++;
      const by = b.infer.byCamp[CAMP[ai.p.role]] || (b.infer.byCamp[CAMP[ai.p.role]] = { total: 0, correct: 0 });
      by.total++; if ((rel === 'friend') === truthFriend) by.correct++;
      b.infer.byRole[ai.p.role] = b.infer.byRole[ai.p.role] || { total: 0, correct: 0 };
      b.infer.byRole[ai.p.role].total++;
      if ((rel === 'friend') === truthFriend) b.infer.byRole[ai.p.role].correct++;
      const key = aiSeat + ':' + q.seat;
      if (!b.infer.first[key]) b.infer.first[key] = { turn: g.turnCount + 1, rel, aiRole: ai.p.role, targetRole: q.role };
    }
  });
}

function newBench(mode, seed) {
  return {
    mode, seed,
    harmTargets: 0, friendlyTargets: 0, harmActions: 0, friendlyActions: 0,
    harmByCamp: {}, rescueChances: 0, rescueSuccess: 0, rescueByRole: {}, deathSeq: 0,
    infer: { total: 0, correct: 0, byCamp: {}, byRole: {}, first: {} },
    // P2 救主机会四类
    rescueCls: {
      episodes: 0, lordDying: 0, opportunities: 0,
      skippedNoTao: 0, skippedRenDead: 0,
      cat1: 0, cat2: 0, cat3: 0, cat4: 0, saved: 0,
      asksGt2: 0, asksLe2: 0, asksGt2Saved: 0, asksGt2Passed: 0, asksLe2Saved: 0, asksLe2Passed: 0,
      blockedWansha: 0, blockedNoHand: 0,
      cat4Reasons: {}, cat3Seeds: [],
    },
    // P3 内奸压反活跃度（反贼清空之前）
    ren: {
      turns: 0, games: 0, actions: 0, damage: 0, weaken: 0,
      trueRebelActions: 0, inferredRebelActions: 0, enemyActions: 0, otherEnemyActions: 0,
      firstTurn: null, firstTurnSum: 0, firstTurnCount: 0,
      firstRebelTurn: null, firstRebelTurnSum: 0, firstRebelTurnCount: 0,
      firstAction: null, firstActionSum: 0, firstActionCount: 0,
      loyalTargets: 0, loyalEnemyTargets: 0, loyalInferredFriendTargets: 0,
      loyalControl: 0, loyalDamage: 0, loyalControlAoe: 0, loyalDamageAoe: 0, loyalDamageDirect: 0,
      loyalDamageInferred: 0, loyalDamageNonInferred: 0, rebelControl: 0, rebelDamage: 0,
      inferredLoyalTargets: 0, inferredLoyalControl: 0, inferredLoyalDamage: 0,
      inferredLoyalOnRebel: 0, inferredLoyalOnLoyal: 0, inferredLoyalOnOther: 0,
      leadLord: 0, leadRebel: 0, leadEven: 0,
    },
    // B1 硬要求：内奸→主公 / 主公判内奸
    renLord: {
      req1Violations: 0, req1Seeds: [], req1Aoe: 0, req1AoeHitLord: 0,
      // B5：协助拆判定分「旧口径（意图）」与「新口径（实际取走的牌）」两套计数
      judgeCleanup: 0, judgeCleanupOld: 0, judgeCleanupSelf: 0, judgeCleanupOther: 0,
      judgeCleanupUnknown: 0, judgeCleanupNewOnly: 0,
      judgeCleanupOldActualJudge: 0, judgeCleanupOldActualOther: 0, judgeCleanupOldNoPick: 0,
      judgeCleanupNullified: 0, judgeCleanupOldOtherZones: {},
    judgeCleanupOldActualJudgeWin: {}, judgeCleanupOldActualOtherWin: {},
    judgeCleanupOldNoPickWin: {}, judgeCleanupNullifiedWin: {}, judgeCleanupNullifiedSeeds: [],
      // B9：内奸拆自己放的判定牌时，放置/拆除领先状态是否相同
      judgeCleanupSelfSameLead: 0, judgeCleanupSelfChangedLead: 0, judgeCleanupSelfLeadUnknown: 0,
      judgeCleanupSelfSameSeeds: [], judgeCleanupSelfChangedSeeds: [],
      renJudgePlacedOnLord: 0, renJudgePlacedOnLordByLead: {},
      judgeCleanupOldActualJudgeWin: {}, judgeCleanupOldActualOtherWin: {},
      judgeCleanupOldNoPickWin: {}, judgeCleanupNullifiedWin: {}, judgeCleanupNullifiedSeeds: [],
      req2Aoe: 0, req2AoeHitLord: 0,
      req2Actions: 0, req2Control: 0, req2DamageViolations: 0, req2LowHpViolations: 0, req2Seeds: [],
      otherLordHostile: 0,
      lordTurns: 0, lordEnemyTurns: 0, lordFirstEnemyTurn: null,
      lordInferEnemyTurns: 0, lordFirstInferEnemyTurn: null,
      lordHostileOnRen: 0, lordHostileOnRenGames: 0,
    },
    _actionStack: [],
    _curEp: null,
  };
}

async function runOne(mode, seed) {
  const n = mode === '8p' ? 8 : 5;
  const g = new Game({ mode, seed, cardPack: 'full', humanSeat: -1, onUpdate() {}, dual: DUAL });
  const b = g._balance = newBench(mode, seed);
  if (PLAYER_ROLE) {
    // P4 玩家视角：把 seat 0 固定为 PLAYER_ROLE，但必须发生在 setup 分配候选之前，
    // 否则候选池/主公座位与角色不一致（旧实现先 setup 再换身份，lordSeat 会指向错人）。
    // 做法：setup 内只截获“角色数组”的那一次 shuffle，把 seat 0 与目标角色互换。
    const origSetup = g.setup.bind(g);
    g.setup = function () {
      const total = (this.modeDef && this.modeDef.roles) ? this.modeDef.roles.length : n;
      const origShuffle = this.shuffle.bind(this);
      let rolesDone = false;
      this.shuffle = (arr) => {
        if (!rolesDone && Array.isArray(arr) && arr.length === total && arr.indexOf('lord') >= 0) {
          rolesDone = true;
          const roles = arr.slice();
          const idx = roles.indexOf(PLAYER_ROLE);
          if (idx >= 0 && idx !== 0) { const t = roles[0]; roles[0] = roles[idx]; roles[idx] = t; }
          return roles;
        }
        return origShuffle(arr);
      };
      origSetup();
      this.shuffle = origShuffle;
    };
  }
  const agents = [];
  for (let i = 0; i < n; i++) agents.push(new SGS.AI(g, i, { speed: 0, level: (PLAYER_ROLE && i === 0) ? PROXY_LEVEL : LEVEL }));
  g.agents = agents;
  const t0 = Date.now();
  let timedOut = false, timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => { timedOut = true; try { g.over = true; } catch (e) { /* ignore */ } resolve(); }, TIMEOUT); });
  let crash = null;
  try { await Promise.race([g.start(), timeout]); } catch (e) { crash = String((e && e.stack) || e).slice(0, 600); try { g.over = true; } catch (e2) { /* ignore */ } }
  clearTimeout(timer);
  if (!g.over && !timedOut) { /* game.start should finish */ }
  if (!g.over) timedOut = true;
  try { sampleInference(g); } catch (e) { /* ignore */ }
  const players = g.players.map(p => ({
    seat: p.seat, role: p.role, camp: CAMP[p.role], general: p.general && p.general.name,
    alive: p.alive, hp: p.hp, deathTurn: p.deathTurn == null ? null : p.deathTurn,
    style: agents[p.seat] && (agents[p.seat].style || agents[p.seat].playStyle || agents[p.seat]._style) || null,
  }));
  const firstDeath = {};
  for (const p of players) if (p.deathTurn != null) {
    const c = p.camp;
    if (firstDeath[c] == null || p.deathTurn < firstDeath[c]) firstDeath[c] = p.deathTurn;
  }
  const lord = players.find(p => p.role === 'lord');
  const aliveCount = players.filter(p => p.alive).length;
  return {
    seed, mode, ms: Date.now() - t0, timedOut: !!(timedOut || /超时/.test(g.winText || '')), crash,
    winner: g.winner || null, winText: g.winText || '', turns: g.turnCount,
    firstDeath, lordDeathTurn: lord && !lord.alive ? lord.deathTurn : null,
    aliveCount, renegadeAlive: players.some(p => p.role === 'renegade' && p.alive),
    renegadeLastTwo: players.some(p => p.role === 'renegade' && p.alive) && aliveCount <= 2,
    renegadeFinalRank: (() => { const rp = g.players.find(x => x.role === 'renegade'); if (!rp) return null; if (g.winner === 'renegade') return 1; if (rp.alive) return Math.max(1, aliveCount); return Math.max(1, g.players.length - (rp._balanceDeathOrder || g.players.length) + 1); })(),
    players, stats: b,
    playerRole: PLAYER_ROLE || null,
    playerCamp: PLAYER_ROLE ? CAMP[PLAYER_ROLE] : null,
    playerWon: PLAYER_ROLE ? (g.winner === CAMP[PLAYER_ROLE] || (CAMP[PLAYER_ROLE] === 'lord' && g.winner === 'lord')) : null,
  };
}

async function main() {
const results = [];
for (let i = 0; i < GAMES; i++) {
  const seed = SEED + i;
  const r = await runOne(MODE, seed);
  results.push(r);
  if (!JSON_OUT && ((i + 1) % 10 === 0 || i === GAMES - 1)) process.stderr.write(`\r${i + 1}/${GAMES}`);
}
if (!JSON_OUT) process.stderr.write('\n');

function summarize() {
  const n = results.length;
  const wins = { lord: 0, rebel: 0, renegade: 0, draw: 0 };
  let timeouts = 0, crashes = 0, turns = 0, ms = 0;
  let harmTargets = 0, friendlyTargets = 0, harmActions = 0, friendlyActions = 0;
  let rescueChances = 0, rescueSuccess = 0;
  let inferTotal = 0, inferCorrect = 0;
  const inferByCamp = {};
  const rescueByRole = {};
  const lordDeaths = [];
  const firstDeathSum = { lord: [], rebel: [], renegade: [] };
  let renegadeLastTwo = 0;
  const renegadeRanks = [];
  const firstJudgeTurns = [];
  const firstJudgeByCamp = {};
  const styles = {};
  let playerWins = 0, playerGames = 0;
  const rescueCls = {
    episodes: 0, lordDying: 0, opportunities: 0,
    skippedNoTao: 0, skippedRenDead: 0,
    cat1: 0, cat2: 0, cat3: 0, cat4: 0, saved: 0,
    asksGt2: 0, asksLe2: 0, asksGt2Saved: 0, asksGt2Passed: 0, asksLe2Saved: 0, asksLe2Passed: 0,
    blockedWansha: 0, blockedNoHand: 0,
    cat4Reasons: {}, cat3Seeds: [],
  };
  const ren = {
    turns: 0, gamesWithTurn: 0, gamesWithAction: 0,
    actions: 0, damage: 0, weaken: 0,
    trueRebelActions: 0, inferredRebelActions: 0, enemyActions: 0, otherEnemyActions: 0,
    firstTurnSum: 0, firstTurnCount: 0,
    firstRebelTurnSum: 0, firstRebelTurnCount: 0,
    firstActionSum: 0, firstActionCount: 0,
    loyalTargets: 0, loyalEnemyTargets: 0, loyalInferredFriendTargets: 0,
    loyalControl: 0, loyalDamage: 0, loyalControlAoe: 0, loyalDamageAoe: 0, loyalDamageDirect: 0,
    loyalDamageInferred: 0, loyalDamageNonInferred: 0, rebelControl: 0, rebelDamage: 0,
    inferredLoyalTargets: 0, inferredLoyalControl: 0, inferredLoyalDamage: 0,
    inferredLoyalOnRebel: 0, inferredLoyalOnLoyal: 0, inferredLoyalOnOther: 0,
    leadLord: 0, leadRebel: 0, leadEven: 0,
  };
  const renLord = {
    req1Violations: 0, req1Aoe: 0, req1AoeHitLord: 0, req1Seeds: [],
    judgeCleanup: 0, judgeCleanupOld: 0, judgeCleanupSelf: 0, judgeCleanupOther: 0,
    judgeCleanupUnknown: 0, judgeCleanupNewOnly: 0,
    judgeCleanupOldActualJudge: 0, judgeCleanupOldActualOther: 0, judgeCleanupOldNoPick: 0,
    judgeCleanupNullified: 0, judgeCleanupOldOtherZones: {},
    judgeCleanupOldActualJudgeWin: {}, judgeCleanupOldActualOtherWin: {},
    judgeCleanupOldNoPickWin: {}, judgeCleanupNullifiedWin: {}, judgeCleanupNullifiedSeeds: [],
      judgeCleanupOldActualJudgeWin: {}, judgeCleanupOldActualOtherWin: {},
      judgeCleanupOldNoPickWin: {}, judgeCleanupNullifiedWin: {}, judgeCleanupNullifiedSeeds: [],
    // B9：内奸拆自己放的判定牌（放置/拆除领先状态）
    judgeCleanupSelfSameLead: 0, judgeCleanupSelfChangedLead: 0, judgeCleanupSelfLeadUnknown: 0,
    judgeCleanupSelfSameSeeds: [], judgeCleanupSelfChangedSeeds: [],
    renJudgePlacedOnLord: 0, renJudgePlacedOnLordByLead: {},
    req2Aoe: 0, req2AoeHitLord: 0,
    req2Actions: 0, req2Control: 0, req2DamageViolations: 0, req2LowHpViolations: 0, req2Seeds: [],
    otherLordHostile: 0,
    lordTurns: 0, lordEnemyTurns: 0,
    lordFirstEnemySum: 0, lordFirstEnemyGames: 0,
    lordInferEnemyTurns: 0, lordFirstInferEnemySum: 0, lordFirstInferEnemyGames: 0,
    lordHostileOnRen: 0, lordHostileOnRenGames: 0,
  };
  for (const r of results) {
    if (r.winner === 'lord' || r.winner === 'rebel' || r.winner === 'renegade') wins[r.winner]++; else wins.draw++;
    if (r.timedOut) timeouts++;
    if (r.crash) crashes++;
    turns += r.turns; ms += r.ms;
    if (r.lordDeathTurn != null) lordDeaths.push(r.lordDeathTurn);
    for (const c of Object.keys(firstDeathSum)) if (r.firstDeath[c] != null) firstDeathSum[c].push(r.firstDeath[c]);
    if (r.renegadeLastTwo) renegadeLastTwo++;
    if (r.playerRole) { playerGames++; if (r.playerWon) playerWins++; }
    if (r.renegadeFinalRank != null) renegadeRanks.push(r.renegadeFinalRank);
    for (const v of Object.values(r.stats.infer.first)) { firstJudgeTurns.push(v.turn); const fc = CAMP[v.aiRole]; firstJudgeByCamp[fc] = firstJudgeByCamp[fc] || []; firstJudgeByCamp[fc].push(v.turn); }
    const b = r.stats;
    harmTargets += b.harmTargets; friendlyTargets += b.friendlyTargets;
    harmActions += b.harmActions; friendlyActions += b.friendlyActions;
    rescueChances += b.rescueChances; rescueSuccess += b.rescueSuccess;
    for (const [k, v] of Object.entries(b.rescueByRole || {})) { const d = rescueByRole[k] || (rescueByRole[k] = { chances: 0, success: 0 }); d.chances += v.chances; d.success += v.success; }
    inferTotal += b.infer.total; inferCorrect += b.infer.correct;
    for (const [k, v] of Object.entries(b.infer.byCamp)) {
      const d = inferByCamp[k] || (inferByCamp[k] = { total: 0, correct: 0 });
      d.total += v.total; d.correct += v.correct;
    }
    for (const p of r.players) if (p.style) styles[p.style] = (styles[p.style] || 0) + 1;
    // P2
    const rc = b.rescueCls || {};
    for (const k of ['episodes', 'lordDying', 'opportunities', 'skippedNoTao', 'skippedRenDead', 'cat1', 'cat2', 'cat3', 'cat4', 'saved', 'asksGt2', 'asksLe2', 'asksGt2Saved', 'asksGt2Passed', 'asksLe2Saved', 'asksLe2Passed', 'blockedWansha', 'blockedNoHand']) {
      rescueCls[k] += rc[k] || 0;
    }
    for (const [k, v] of Object.entries(rc.cat4Reasons || {})) rescueCls.cat4Reasons[k] = (rescueCls.cat4Reasons[k] || 0) + v;
    if (Array.isArray(rc.cat3Seeds) && rc.cat3Seeds.length) rescueCls.cat3Seeds.push(...rc.cat3Seeds.slice(0, 5));
    // P3
    const rn = b.ren || {};
    ren.turns += rn.turns || 0;
    if ((rn.turns || 0) > 0) ren.gamesWithTurn++;
    if ((rn.actions || 0) > 0) {
      ren.gamesWithAction++;
      ren.firstTurnSum += rn.firstTurnSum || 0;
      ren.firstTurnCount += rn.firstTurnCount || 0;
    }
    ren.firstRebelTurnSum += rn.firstRebelTurnSum || 0;
    ren.firstRebelTurnCount += rn.firstRebelTurnCount || 0;
    ren.firstActionSum += rn.firstActionSum || 0;
    ren.firstActionCount += rn.firstActionCount || 0;
    ren.actions += rn.actions || 0; ren.damage += rn.damage || 0; ren.weaken += rn.weaken || 0;
    ren.trueRebelActions += rn.trueRebelActions || 0;
    ren.inferredRebelActions += rn.inferredRebelActions || 0;
    ren.enemyActions += rn.enemyActions || 0;
    ren.otherEnemyActions += rn.otherEnemyActions || 0;
    ren.loyalTargets += rn.loyalTargets || 0;
    ren.loyalEnemyTargets += rn.loyalEnemyTargets || 0;
    ren.loyalInferredFriendTargets += rn.loyalInferredFriendTargets || 0;
    for (const k of ['loyalControl', 'loyalDamage', 'loyalControlAoe', 'loyalDamageAoe', 'loyalDamageDirect', 'loyalDamageInferred', 'loyalDamageNonInferred', 'rebelControl', 'rebelDamage', 'inferredLoyalTargets', 'inferredLoyalControl', 'inferredLoyalDamage', 'inferredLoyalOnRebel', 'inferredLoyalOnLoyal', 'inferredLoyalOnOther', 'leadLord', 'leadRebel', 'leadEven']) {
      ren[k] += rn[k] || 0;
    }
    // B1
    const rl = b.renLord || {};
    for (const k of ['req1Violations', 'req1Aoe', 'req1AoeHitLord', 'judgeCleanup', 'judgeCleanupOld', 'judgeCleanupSelf', 'judgeCleanupOther', 'judgeCleanupUnknown', 'judgeCleanupNewOnly', 'judgeCleanupOldActualJudge', 'judgeCleanupOldActualOther', 'judgeCleanupOldNoPick', 'judgeCleanupNullified', 'req2Aoe', 'req2AoeHitLord', 'req2Actions', 'req2Control', 'req2DamageViolations', 'req2LowHpViolations', 'otherLordHostile', 'lordTurns', 'lordEnemyTurns', 'lordInferEnemyTurns', 'lordHostileOnRen', 'lordHostileOnRenGames', 'judgeCleanupSelfSameLead', 'judgeCleanupSelfChangedLead', 'judgeCleanupSelfLeadUnknown', 'renJudgePlacedOnLord']) {
      renLord[k] += rl[k] || 0;
    }
    for (const [k, v] of Object.entries(rl.renJudgePlacedOnLordByLead || {})) {
      renLord.renJudgePlacedOnLordByLead[k] = (renLord.renJudgePlacedOnLordByLead[k] || 0) + v;
    }
    for (const key of ['judgeCleanupSelfSameSeeds', 'judgeCleanupSelfChangedSeeds']) {
      if (Array.isArray(rl[key]) && rl[key].length && renLord[key].length < 10) renLord[key].push(...rl[key].slice(0, 3));
    }
    for (const [k, v] of Object.entries(rl.judgeCleanupOldOtherZones || {})) {
      renLord.judgeCleanupOldOtherZones[k] = (renLord.judgeCleanupOldOtherZones[k] || 0) + v;
    }
    for (const fld of ['judgeCleanupOldActualJudgeWin', 'judgeCleanupOldActualOtherWin', 'judgeCleanupOldNoPickWin', 'judgeCleanupNullifiedWin']) {
      for (const [k, v] of Object.entries(rl[fld] || {})) renLord[fld][k] = (renLord[fld][k] || 0) + v;
    }
    if (Array.isArray(rl.judgeCleanupNullifiedSeeds) && rl.judgeCleanupNullifiedSeeds.length && renLord.judgeCleanupNullifiedSeeds.length < 10) {
      renLord.judgeCleanupNullifiedSeeds.push(...rl.judgeCleanupNullifiedSeeds.slice(0, 3));
    }
    for (const key of ['req1Seeds', 'req2Seeds']) {
      if (Array.isArray(rl[key]) && rl[key].length && renLord[key].length < 30) renLord[key].push(...rl[key].slice(0, 3));
    }
    if (rl.lordFirstEnemyTurn != null) { renLord.lordFirstEnemySum += rl.lordFirstEnemyTurn; renLord.lordFirstEnemyGames++; }
    if (rl.lordFirstInferEnemyTurn != null) { renLord.lordFirstInferEnemySum += rl.lordFirstInferEnemyTurn; renLord.lordFirstInferEnemyGames++; }
  }
  const avg = arr => arr.length ? +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2) : null;
  const lordHist = {};
  lordDeaths.forEach(t => { const k = t <= 5 ? '1-5' : t <= 10 ? '6-10' : t <= 15 ? '11-15' : t <= 20 ? '16-20' : t <= 30 ? '21-30' : '31+'; lordHist[k] = (lordHist[k] || 0) + 1; });
  return {
    mode: MODE, games: n, seedStart: SEED, level: LEVEL, aiFile: AI_FILE, aiHash: AI_HASH,
    commit: COMMIT, dual: DUAL,
    wins, winRate: {
      lord: pct(wins.lord, n), rebel: pct(wins.rebel, n), renegade: pct(wins.renegade, n), draw: pct(wins.draw, n),
    },
    ci: { lord: ci(wins.lord, n), rebel: ci(wins.rebel, n), renegade: ci(wins.renegade, n) },
    avgTurns: avg(results.map(r => r.turns)), timeouts, timeoutRate: pct(timeouts, n), crashes,
    avgMs: n ? Math.round(ms / n) : 0,
    firstDeathAvg: { lord: avg(firstDeathSum.lord), rebel: avg(firstDeathSum.rebel), renegade: avg(firstDeathSum.renegade) },
    lordDeathAvg: avg(lordDeaths), lordDeathHist: lordHist,
    harm: {
      targetRate: pct(friendlyTargets, harmTargets), friendlyTargets, harmTargets,
      actionRate: pct(friendlyActions, harmActions), friendlyActions, harmActions,
      byCamp: Object.fromEntries(Object.entries((() => { const o = {}; for (const r of results) for (const [k, v] of Object.entries(r.stats.harmByCamp)) { o[k] = o[k] || { targets: 0, same: 0 }; o[k].targets += v.targets; o[k].same += v.same; } return o; })()).map(([k, v]) => [k, { rate: pct(v.same, v.targets), same: v.same, targets: v.targets }])),
    },
    rescue: { rate: pct(rescueSuccess, rescueChances), success: rescueSuccess, chances: rescueChances, byRole: Object.fromEntries(Object.entries(rescueByRole).map(([k, v]) => [k, { rate: pct(v.success, v.chances), success: v.success, chances: v.chances }])) },
    rescueClass: {
      ...rescueCls,
      decisionRate: pct(rescueCls.saved, rescueCls.opportunities),
      violationRate: pct(rescueCls.cat3, rescueCls.opportunities),
    },
    ren: {
      turns: ren.turns, gamesWithTurn: ren.gamesWithTurn, gamesWithAction: ren.gamesWithAction,
      gamesWithActionRate: pct(ren.gamesWithAction, n),
      actions: ren.actions, damage: ren.damage, weaken: ren.weaken,
      perTurn: ren.turns ? +(ren.actions / ren.turns).toFixed(3) : null,
      damagePerTurn: ren.turns ? +(ren.damage / ren.turns).toFixed(3) : null,
      weakenPerTurn: ren.turns ? +(ren.weaken / ren.turns).toFixed(3) : null,
      trueRebelActions: ren.trueRebelActions,
      trueRebelPerTurn: ren.turns ? +(ren.trueRebelActions / ren.turns).toFixed(3) : null,
      inferredRebelActions: ren.inferredRebelActions,
      inferredRebelPerTurn: ren.turns ? +(ren.inferredRebelActions / ren.turns).toFixed(3) : null,
      enemyActions: ren.enemyActions,
      otherEnemyActions: ren.otherEnemyActions,
      firstTurnAvg: ren.firstTurnCount ? +(ren.firstTurnSum / ren.firstTurnCount).toFixed(2) : null,
      firstTurnGames: ren.firstTurnCount,
      firstRebelTurnAvg: ren.firstRebelTurnCount ? +(ren.firstRebelTurnSum / ren.firstRebelTurnCount).toFixed(2) : null,
      firstRebelTurnGames: ren.firstRebelTurnCount,
      firstActionAvg: ren.firstActionCount ? +(ren.firstActionSum / ren.firstActionCount).toFixed(2) : null,
      firstActionGames: ren.firstActionCount,
      loyalTargets: ren.loyalTargets,
      loyalEnemyTargets: ren.loyalEnemyTargets,
      loyalInferredFriendTargets: ren.loyalInferredFriendTargets,
      loyalControl: ren.loyalControl, loyalDamage: ren.loyalDamage,
      loyalControlAoe: ren.loyalControlAoe, loyalDamageAoe: ren.loyalDamageAoe, loyalDamageDirect: ren.loyalDamageDirect,
      loyalDamageInferred: ren.loyalDamageInferred, loyalDamageNonInferred: ren.loyalDamageNonInferred,
      rebelControl: ren.rebelControl, rebelDamage: ren.rebelDamage,
      inferredLoyalTargets: ren.inferredLoyalTargets,
      inferredLoyalControl: ren.inferredLoyalControl, inferredLoyalDamage: ren.inferredLoyalDamage,
      inferredLoyalOnRebel: ren.inferredLoyalOnRebel, inferredLoyalOnLoyal: ren.inferredLoyalOnLoyal,
      inferredLoyalOnOther: ren.inferredLoyalOnOther,
      inferredLoyalMisjudgeRate: pct(ren.inferredLoyalOnRebel, ren.inferredLoyalTargets),
      lead: { lord: ren.leadLord, rebel: ren.leadRebel, even: ren.leadEven },
    },
    renLord: {
      req1Violations: renLord.req1Violations,
      req1Aoe: renLord.req1Aoe,
      req1AoeHitLord: renLord.req1AoeHitLord,
      judgeCleanup: renLord.judgeCleanup,
      judgeCleanupOld: renLord.judgeCleanupOld,
      judgeCleanupSelf: renLord.judgeCleanupSelf,
      judgeCleanupOther: renLord.judgeCleanupOther,
      judgeCleanupUnknown: renLord.judgeCleanupUnknown,
      judgeCleanupNewOnly: renLord.judgeCleanupNewOnly,
      judgeCleanupOldActualJudge: renLord.judgeCleanupOldActualJudge,
      judgeCleanupOldActualOther: renLord.judgeCleanupOldActualOther,
      judgeCleanupOldNoPick: renLord.judgeCleanupOldNoPick,
      judgeCleanupNullified: renLord.judgeCleanupNullified,
      judgeCleanupOldActualJudgeWin: renLord.judgeCleanupOldActualJudgeWin,
      judgeCleanupOldActualOtherWin: renLord.judgeCleanupOldActualOtherWin,
      judgeCleanupOldNoPickWin: renLord.judgeCleanupOldNoPickWin,
      judgeCleanupNullifiedWin: renLord.judgeCleanupNullifiedWin,
      judgeCleanupNullifiedSeeds: renLord.judgeCleanupNullifiedSeeds,
      judgeCleanupOldOtherZones: renLord.judgeCleanupOldOtherZones,
      // B9：内奸拆自己放的判定牌，按放置/拆除领先状态分类
      judgeCleanupSelfSameLead: renLord.judgeCleanupSelfSameLead,
      judgeCleanupSelfChangedLead: renLord.judgeCleanupSelfChangedLead,
      judgeCleanupSelfLeadUnknown: renLord.judgeCleanupSelfLeadUnknown,
      judgeCleanupSelfSameSeeds: renLord.judgeCleanupSelfSameSeeds,
      judgeCleanupSelfChangedSeeds: renLord.judgeCleanupSelfChangedSeeds,
      renJudgePlacedOnLord: renLord.renJudgePlacedOnLord,
      renJudgePlacedOnLordByLead: renLord.renJudgePlacedOnLordByLead,
      req2Aoe: renLord.req2Aoe,
      req2AoeHitLord: renLord.req2AoeHitLord,
      req1Seeds: renLord.req1Seeds,
      req2Actions: renLord.req2Actions,
      req2Control: renLord.req2Control,
      req2DamageViolations: renLord.req2DamageViolations,
      req2LowHpViolations: renLord.req2LowHpViolations,
      req2Seeds: renLord.req2Seeds,
      otherLordHostile: renLord.otherLordHostile,
      lordTurns: renLord.lordTurns,
      lordEnemyTurns: renLord.lordEnemyTurns,
      lordEnemyRate: pct(renLord.lordEnemyTurns, renLord.lordTurns),
      lordFirstEnemyTurnAvg: renLord.lordFirstEnemyGames ? +(renLord.lordFirstEnemySum / renLord.lordFirstEnemyGames).toFixed(2) : null,
      lordFirstEnemyGames: renLord.lordFirstEnemyGames,
      lordInferEnemyTurns: renLord.lordInferEnemyTurns,
      lordInferEnemyRate: pct(renLord.lordInferEnemyTurns, renLord.lordTurns),
      lordFirstInferEnemyTurnAvg: renLord.lordFirstInferEnemyGames ? +(renLord.lordFirstInferEnemySum / renLord.lordFirstInferEnemyGames).toFixed(2) : null,
      lordFirstInferEnemyGames: renLord.lordFirstInferEnemyGames,
      lordHostileOnRen: renLord.lordHostileOnRen,
      lordHostileOnRenGames: renLord.lordHostileOnRenGames,
    },
    inference: { accuracy: pct(inferCorrect, inferTotal), correct: inferCorrect, total: inferTotal, byCamp: Object.fromEntries(Object.entries(inferByCamp).map(([k, v]) => [k, { accuracy: pct(v.correct, v.total), correct: v.correct, total: v.total }])) },
    renegadeLastTwo: { rate: pct(renegadeLastTwo, n), count: renegadeLastTwo },
    renegadeRank: { avg: avg(renegadeRanks), values: renegadeRanks },
    firstJudge: { avgTurn: avg(firstJudgeTurns), histogram: (() => { const h = {}; firstJudgeTurns.forEach(t => { const k = t <= 3 ? '1-3' : t <= 6 ? '4-6' : t <= 10 ? '7-10' : t <= 15 ? '11-15' : '16+'; h[k] = (h[k] || 0) + 1; }); return h; })(), byCampAvg: Object.fromEntries(Object.entries(firstJudgeByCamp).map(([k, v]) => [k, avg(v)])) },
    styles,
    player: PLAYER_ROLE ? { role: PLAYER_ROLE, proxyLevel: PROXY_LEVEL, camp: CAMP[PLAYER_ROLE], wins: playerWins, games: playerGames, winRate: pct(playerWins, playerGames), ci: ci(playerWins, playerGames) } : null,
  };
}
const summary = summarize();
const out = { generated: new Date().toISOString(), summary, results };
const file = path.join(OUTDIR, `${TAG}${PLAYER_ROLE ? 'player_' + PLAYER_ROLE + '_' : ''}${MODE}_${LEVEL}_${SEED}_${GAMES}${DUAL ? '_dual' : ''}.json`);
fs.writeFileSync(file, JSON.stringify(out, null, 2));
if (JSON_OUT) {
  console.log(JSON.stringify({ file, summary }, null, 2));
} else {
  const s = summary;
  console.log(`\n== 平衡统计 ${MODE} ${LEVEL}${DUAL ? ' 双将' : ' 单将'} games=${s.games} seed=${s.seedStart} commit=${s.commit} ==`);
  console.log(`AI: ${s.aiFile}  sha256=${s.aiHash}`);
  console.log(`胜率：主公方 ${s.winRate.lord}% [${s.ci.lord.low}-${s.ci.lord.high}]  反贼 ${s.winRate.rebel}% [${s.ci.rebel.low}-${s.ci.rebel.high}]  内奸 ${s.winRate.renegade}% [${s.ci.renegade.low}-${s.ci.renegade.high}]  平局 ${s.winRate.draw}%`);
  console.log(`回合：平均 ${s.avgTurns}；超时 ${s.timeouts} (${s.timeoutRate}%)；崩溃 ${s.crashes}；平均耗时 ${s.avgMs}ms/局`);
  console.log(`首阵亡：主忠 ${s.firstDeathAvg.lord} / 反贼 ${s.firstDeathAvg.rebel} / 内奸 ${s.firstDeathAvg.renegade}`);
  console.log(`主公阵亡：平均 ${s.lordDeathAvg}，分布 ${JSON.stringify(s.lordDeathHist)}`);
  console.log(`误伤：目标率 ${s.harm.targetRate}% (${s.harm.friendlyTargets}/${s.harm.harmTargets})，动作率 ${s.harm.actionRate}% (${s.harm.friendlyActions}/${s.harm.harmActions})`);
  console.log(`救援：${s.rescue.rate}% (${s.rescue.success}/${s.rescue.chances})，按角色 ${JSON.stringify(s.rescue.byRole)}`);
  const rc = s.rescueClass;
  console.log(`救主分类：机会 ${rc.opportunities}（内奸有桃且场上>2人）= 救起 ${rc.saved} / 类2先被救 ${rc.cat2} / 类3违规 ${rc.cat3} / 类4其他 ${rc.cat4} ${JSON.stringify(rc.cat4Reasons)}；类1仅剩2人 ${rc.cat1}，内奸无桃 ${rc.skippedNoTao}，内奸已死 ${rc.skippedRenDead}；被询问>2人 ${rc.asksGt2} 次（出桃 ${rc.asksGt2Saved}/未出 ${rc.asksGt2Passed}），≤2人 ${rc.asksLe2} 次（出桃 ${rc.asksLe2Saved}）`);
  console.log(`内奸压反：每回合 ${s.ren.perTurn} 次（伤害 ${s.ren.damagePerTurn} / 削弱 ${s.ren.weakenPerTurn}；推断反贼 ${s.ren.inferredRebelPerTurn}；真反贼 ${s.ren.trueRebelPerTurn}），首次出手第 ${s.ren.firstTurnAvg} 回合，首次主动出手第 ${s.ren.firstActionAvg} 回合，首次压反第 ${s.ren.firstRebelTurnAvg} 回合，有出手 ${s.ren.gamesWithAction}/${s.games}`);
  console.log(`内奸削弱忠臣：对真忠臣出手 ${s.ren.loyalTargets} 次（控制 ${s.ren.loyalControl} / 伤害 ${s.ren.loyalDamage}；伤害拆分：直接 ${s.ren.loyalDamageDirect}（推断忠臣 ${s.ren.loyalDamageInferred} / 非推断 ${s.ren.loyalDamageNonInferred}）、AOE 波及 ${s.ren.loyalDamageAoe}；关系=enemy ${s.ren.loyalEnemyTargets}）`);
  console.log(`内奸对推断忠臣出手 ${s.ren.inferredLoyalTargets} 次（控制 ${s.ren.inferredLoyalControl} / 伤害 ${s.ren.inferredLoyalDamage}）；其中实际忠臣 ${s.ren.inferredLoyalOnLoyal}、实际反贼 ${s.ren.inferredLoyalOnRebel}、其他 ${s.ren.inferredLoyalOnOther}，误判率 ${s.ren.inferredLoyalMisjudgeRate}%；对真反贼控制 ${s.ren.rebelControl} / 伤害 ${s.ren.rebelDamage}；行动时领先方 ${JSON.stringify(s.ren.lead)}`);
  const lr = s.renLord;
  console.log(`B1 内奸→主公：要求1 违规 ${lr.req1Violations} 次（窗口=主公>2血且主忠≤反贼；群体锦囊 ${lr.req1Aoe} 次，其中命中主公 ${lr.req1AoeHitLord}）；要求2 控制 ${lr.req2Control} 次 / 伤害违规 ${lr.req2DamageViolations} / 低血违规 ${lr.req2LowHpViolations} / 群体锦囊 ${lr.req2Aoe} 次（命中 ${lr.req2AoeHitLord}）；其余窗口 ${lr.otherLordHostile}`);
  console.log(`B5 协助拆判定：新口径（实际取走判定区乐/兵/闪电）${lr.judgeCleanup} 次（自己放的 ${lr.judgeCleanupSelf} / 别人放的 ${lr.judgeCleanupOther} / 来源未知 ${lr.judgeCleanupUnknown}；旧口径未计入 ${lr.judgeCleanupNewOnly}）；旧口径（意图）${lr.judgeCleanupOld} 次 → 实际判定牌 ${lr.judgeCleanupOldActualJudge} / 实际非判定牌 ${lr.judgeCleanupOldActualOther} ${JSON.stringify(lr.judgeCleanupOldOtherZones)} / 无取牌(被无懈等) ${lr.judgeCleanupOldNoPick}`);
  console.log(`B5 无效果拆/顺（被无懈抵消或无牌可取，不计违规也不计协助）：${lr.judgeCleanupNullified} 次，按窗口 ${JSON.stringify(lr.judgeCleanupNullifiedWin)}`);
  console.log(`B9 内奸拆自己放的判定牌：${lr.judgeCleanupSelf} 次（同一领先状态 ${lr.judgeCleanupSelfSameLead} / 领先状态已变化 ${lr.judgeCleanupSelfChangedLead} / 领先状态未知 ${lr.judgeCleanupSelfLeadUnknown}）；内奸放在主公判定区的判定牌 ${lr.renJudgePlacedOnLord} 次，按放置时领先状态 ${JSON.stringify(lr.renJudgePlacedOnLordByLead)}`);
  console.log(`B5 旧口径排除按窗口：实际判定牌 ${JSON.stringify(lr.judgeCleanupOldActualJudgeWin)}；实际非判定牌 ${JSON.stringify(lr.judgeCleanupOldActualOtherWin)}；无取牌 ${JSON.stringify(lr.judgeCleanupOldNoPickWin)}`);
  console.log(`B1 主公判内奸：判 enemy ${lr.lordEnemyTurns}/${lr.lordTurns} 回合 (${lr.lordEnemyRate}%)，首次第 ${lr.lordFirstEnemyTurnAvg} 回合（${lr.lordFirstEnemyGames} 局）；推断 enemy ${lr.lordInferEnemyTurns}/${lr.lordTurns} (${lr.lordInferEnemyRate}%)，首次第 ${lr.lordFirstInferEnemyTurnAvg} 回合（${lr.lordFirstInferEnemyGames} 局）；主公对内奸敌意行动 ${lr.lordHostileOnRen} 次 / ${lr.lordHostileOnRenGames} 局`);
  console.log(`推断：${s.inference.accuracy}% (${s.inference.correct}/${s.inference.total})，按阵营 ${JSON.stringify(s.inference.byCamp)}`);
  console.log(`内奸最后两人存活：${s.renegadeLastTwo.rate}% (${s.renegadeLastTwo.count}/${s.games})，平均名次 ${s.renegadeRank.avg}`);
  console.log(`首次推断：平均第 ${s.firstJudge.avgTurn} 回合，分布 ${JSON.stringify(s.firstJudge.histogram)}，按阵营 ${JSON.stringify(s.firstJudge.byCampAvg)}`);
  console.log(`风格：${JSON.stringify(s.styles)}`);
  if (s.player) console.log(`玩家视角：${s.player.role} 阵营胜率 ${s.player.winRate}% [${s.player.ci.low}-${s.player.ci.high}] (${s.player.wins}/${s.player.games})，代理=${s.player.proxyLevel}`);
  console.log(`JSON: ${file}`);
}

}

main().catch(e => { console.error('FATAL', e && e.stack || e); process.exit(2); });
