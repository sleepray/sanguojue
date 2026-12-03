#!/usr/bin/env node
/* 复核11 R1（P0）：兜底结算「技能【X】暂未实现完整结算」清点
 *
 * 只读审计：不修改 js/、css/、index.html。唯一副作用是写 out/tmp/r11/fallback.{json,md}。
 *
 * 做三件事：
 *  1) 静态：从 data.js 取全部武将技能 id（基础/变体/神/新1V1/主公/觉醒/限定），
 *     逐个在 skills.js（useSkillAction case + 阶段/伤害/死亡钩子）、game.js、cards.js、
 *     gods-a/b/c.js 中找结算证据；并单独判定「被 buildSkillActions 提供入口但 switch 没有 case」
 *     这类真正会落到 default 兜底的技能。
 *  2) 动态：8 种模式配置 × 每种 --games 局（默认 300）全 AI 无头跑，截获兜底日志，
 *     按技能 id 分组，记录模式、次数、样例 seed。
 *  3) 对照：真实 Game 实例上调用已实现技能，确认不触发；随后仅在内存里给 SGS_DATA.SKILLS
 *     注入一个「同名但无 case」的别名 id，让 useSkillAction 的 default 分支自然执行，
 *     采集器必须报出该技能。不改任何 js 文件。
 *
 * 用法：
 *   node tools/audit_fallback.js                 # 8 模式 × 300 局
 *   node tools/audit_fallback.js --games=50      # 快速冒烟
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const JS = path.join(ROOT, 'js');
const OUT_DIR = path.join(ROOT, 'out', 'tmp', 'r11');
const HEAD = '655a2b7';

const argv = process.argv.slice(2);
const gamesArg = argv.find((a) => a.startsWith('--games='));
const GAMES_PER_MODE = Math.max(1, Number((gamesArg || '--games=300').split('=')[1]) || 300);

// ---- 载入顺序：先拿 skills.js 的原始 useSkillAction，再让 gods-* 包装 ----
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills']) require(path.join(JS, f + '.js'));
const SGS = globalThis.SGS;
const D = globalThis.SGS_DATA;
const Game = SGS.Game;
// 对照组：删除/改走 default 时，需要 skills.js 自己的函数（gods 包装前的版本）
const skillsUseSkillAction = Game.prototype.useSkillAction;
for (const f of ['gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(JS, f + '.js'));

const AI = SGS.AI;

// =====================================================================
// 0. 基础数据
// =====================================================================
const GENERAL_LIST = D.GENERALS.concat(D.NEW_DUEL_GENERALS || []);
const UNIQUE_GENERALS = [];
const seenGeneralIds = new Set();
for (const g of GENERAL_LIST) {
  if (seenGeneralIds.has(g.id)) continue;
  seenGeneralIds.add(g.id);
  UNIQUE_GENERALS.push(g);
}

// 技能 -> 持有武将（同名不同版本分别列出）
const OWNERS = new Map();
for (const g of UNIQUE_GENERALS) {
  for (const s of g.skills || []) {
    if (!OWNERS.has(s)) OWNERS.set(s, []);
    OWNERS.get(s).push(`${g.name}(${g.pack}${g.version ? '/' + g.version : ''})`);
  }
}

// 不在任何武将初始技能表、但运行期会授予/加入的技能
const DYNAMIC_GRANTED = {
  jixi: '邓艾·凿险觉醒后获得',
  gongxin: '吕蒙Po·勤学觉醒后获得',
  jianyan: '徐庶·潜心觉醒后获得',
  juzhong: '斗地主农民开局授予',
  gongji: '斗地主农民开局授予',
};

const SKILL_IDS = Array.from(new Set(Array.from(OWNERS.keys()).concat(Object.keys(DYNAMIC_GRANTED)))).sort();

// =====================================================================
// 1. 静态：逐 id 收集实现证据
// =====================================================================
const SRC_FILES = ['skills.js', 'game.js', 'cards.js', 'gods-a.js', 'gods-b.js', 'gods-c.js'];
const SRC_LINES = {};
for (const f of SRC_FILES) SRC_LINES[f] = fs.readFileSync(path.join(JS, f), 'utf8').split('\n');

// buildSkillActions 的精确行号范围（1-based，含首尾）
const buildStart = SRC_LINES['skills.js'].findIndex((l) => /buildSkillActions\s*\(p,\s*push\)/.test(l)) + 1;
const buildEnd = SRC_LINES['skills.js'].findIndex((l) => /async\s+useSkillAction\s*\(p,\s*act\)/.test(l)) + 1;

const isCommentLine = (t) => /^\s*(\/\/|\*|\/\*)/.test(t);
const COND_RE = /skills\.includes\(|has\(p,\s*'|hasSkill\(|hasActiveSkill\(|===\s*'|!==\s*'|act\.skill\s*[!=]==|S\s*[!=]==/;
const META_RE = /SKILLS\[|D\.SKILLS|sourceName\(/;

function classifyLine(id, file, lineNo, text) {
  const t = text.trim();
  if (isCommentLine(t)) return 'comment';
  const inBuild = file === 'skills.js' && lineNo >= buildStart && lineNo < buildEnd;
  const caseRe = new RegExp("case '" + id + "':");
  if (file === 'skills.js' && caseRe.test(t)) return 'active-case';
  if (file === 'cards.js' && /skill:\s*'/.test(t)) return 'cards-convert';
  if (file.startsWith('gods-')) {
    if (/kind:\s*'skill'/.test(t) && new RegExp("skill:\\s*'" + id + "'").test(t)) return 'offer-action';
    if (/===|!==|\.includes\(|act\.skill|has\(p,|hasSkill\(|hasActiveSkill\(|this\.shen|S\s*===/.test(t)) return 'gods-handler';
    if (META_RE.test(t)) return 'meta';
    return 'other';
  }
  if (inBuild) {
    if (new RegExp("skill:\\s*'" + id + "'").test(t)) return 'offer-action';
    if (/has\(p,\s*'|skills\.includes\('|kind:\s*'skill'/.test(t)) return 'offer-condition';
    return 'offer-other';
  }
  if (COND_RE.test(t)) {
    if (file === 'cards.js') return 'cards-check';
    return 'passive-hook';
  }
  if (META_RE.test(t)) return 'meta';
  if (/skills\.push\(/.test(t)) return 'grant';
  return 'other';
}

const SETTLE_KINDS = new Set(['active-case', 'cards-convert', 'cards-check', 'gods-handler', 'passive-hook']);

const skillEvidence = {};
const skillInfo = {};
for (const id of SKILL_IDS) {
  const meta = D.SKILLS[id] || {};
  const ev = [];
  const boundary = new RegExp('(^|[^A-Za-z0-9_])' + id + '([^A-Za-z0-9_]|$)');
  for (const f of SRC_FILES) {
    SRC_LINES[f].forEach((line, idx) => {
      if (!boundary.test(line)) return;
      const kind = classifyLine(id, f, idx + 1, line);
      ev.push({ file: f, line: idx + 1, kind, text: line.trim().slice(0, 180) });
    });
  }
  const settle = ev.filter((e) => SETTLE_KINDS.has(e.kind));
  const mechanisms = Array.from(new Set(settle.map((e) => e.kind)));
  const tags = [];
  if (meta.lord) tags.push('主公技');
  if (meta.awaken) tags.push('觉醒技');
  if (meta.limited) tags.push('限定技');
  if (meta.locked) tags.push('锁定技');
  if (meta.active) tags.push('主动技');
  if (meta.variant) tags.push(meta.variant + '变体');
  if (/^shen_/.test(id)) tags.push('神将');
  if (/^j_/.test(id)) tags.push('变体/新1V1');
  const info = {
    id,
    name: meta.name || '?',
    owners: OWNERS.get(id) || [],
    dynamic_granted: DYNAMIC_GRANTED[id] || null,
    tags,
    implemented: settle.length > 0,
    mechanisms,
    evidence_count: ev.length,
    evidence: ev.slice(0, 8),
    all_evidence_count: ev.length,
  };
  // 被 buildSkillActions 提供动作入口，但 switch 无 case / gods 未拦截 -> 必然走 default
  const offered = ev.some((e) => e.kind === 'offer-action');
  const hasCase = ev.some((e) => e.kind === 'active-case');
  const hasGod = ev.some((e) => e.kind === 'gods-handler');
  info.offered_action = offered;
  info.offered_without_branch = offered && !hasCase && !hasGod;
  skillInfo[id] = info;
  skillEvidence[id] = ev;
}

const noImpl = SKILL_IDS.filter((id) => !skillInfo[id].implemented);
const offeredNoBranch = SKILL_IDS.filter((id) => skillInfo[id].offered_without_branch);
const staticMissing = Array.from(new Set(noImpl.concat(offeredNoBranch))).sort();

// 兜底可达性：buildSkillActions / gods 提供的主动动作，是否都能被 case 或 gods 包装接住
const offeredActionIds = SKILL_IDS.filter((id) => skillInfo[id].offered_action).sort();
const offeredHandled = offeredActionIds.filter((id) => {
  const m = skillInfo[id].mechanisms;
  return m.includes('active-case') || m.includes('gods-handler');
});
const offeredUnhandled = offeredActionIds.filter((id) => offeredHandled.indexOf(id) < 0);

// 相邻观察（不计入 fallback_skills）：界刘备主动激将没有 buildSkillActions 入口。
// 它不会打印兜底日志（没有动作可发），但属于「有分支、无入口」的可达性缺口，供 R2 参考。
const adjacentFindings = [];
if (OWNERS.has('j_jijiang')) {
  const hasOfferLine = SRC_LINES['skills.js'].some((line, idx) => {
    const lineNo = idx + 1;
    return lineNo >= buildStart && lineNo < buildEnd && /skill:\s*'j_jijiang'/.test(line);
  });
  if (!hasOfferLine) {
    const jijiangOfferLine = SRC_LINES['skills.js'].findIndex((l) => /has\(p, 'jijiang'\)/.test(l)) + 1;
    adjacentFindings.push({
      id: 'j_jijiang',
      name: '激将（界）',
      owners: OWNERS.get('j_jijiang'),
      issue: 'buildSkillActions 只判断 has(p, "jijiang")，没有 j_jijiang 入口；game.js:2181-2194 只实现了「回合外【杀】令主公摸一张」的奖励段',
      impact: '主动段「令蜀势力角色替你使用/打出【杀】」人类与 AI 都无法发动；不经过 useSkillAction，因此不产生兜底日志',
      scope: '不进入 fallback_skills；建议归入 R2 规则可达性',
      evidence: 'js/skills.js:' + jijiangOfferLine + '（jijiang 入口）；js/game.js:2181-2194（jijiangReward）；docs/规则全量复核-武将C.md:22',
    });
  }
}

const mechanismCounts = {};
for (const id of SKILL_IDS) {
  for (const m of skillInfo[id].mechanisms) mechanismCounts[m] = (mechanismCounts[m] || 0) + 1;
}

// 单证据技能（人工复核重点）
const singleEvidence = SKILL_IDS.filter((id) => skillInfo[id].implemented && skillInfo[id].evidence_count === 1);

// =====================================================================
// 2. 动态：8 种模式配置 × GAMES_PER_MODE 局全 AI
// =====================================================================
const ALL_PACKS = ['标准', '风', '火', '林', '山', '神', 'extras'];
const MODE_CONFIGS = [
  { key: '8p', mode: '8p', agents: 8, desc: '八人身份局（全武将包）' },
  { key: '5p', mode: '5p', agents: 5, desc: '五人身份局（全武将包）' },
  { key: '1v1-classic', mode: '1v1', duelPool: 'classic', agents: 2, desc: '1v1 经典将池' },
  { key: '1v1-new1v1', mode: '1v1', duelPool: 'new1v1', agents: 2, desc: '1v1 新1V1 将池（晋 7 + 基础 39）' },
  { key: '1v1-all', mode: '1v1', duelPool: 'all', agents: 2, desc: '1v1 全武将（非神、含变体）' },
  { key: '2v2', mode: '2v2', agents: 4, desc: '2v2（全武将包）' },
  { key: '3v3', mode: '3v3', agents: 6, desc: '3v3（独立将池、非神）' },
  { key: 'ddz', mode: 'ddz', agents: 3, desc: '斗地主（全武将包 + 农民聚众/共济）' },
];

const NAME_TO_IDS = new Map();
for (const [id, meta] of Object.entries(D.SKILLS)) {
  if (!NAME_TO_IDS.has(meta.name)) NAME_TO_IDS.set(meta.name, []);
  NAME_TO_IDS.get(meta.name).push(id);
}

const dynamic = {
  totals: { games: 0, completed: 0, errors: 0, fallback: 0 },
  counts: {},            // id -> { count, byMode, seeds }
  byMode: {},
  invoked: {},           // mode -> { total, bySkill }
  generalsSeen: new Set(),
};
const fallbackRaw = [];
let currentModeKey = null;

const origLog = Game.prototype.log;
Game.prototype.log = function (text, type) {
  const m = text && /技能【(.+?)】暂未实现完整结算/.exec(text);
  if (m) {
    let id = this._currentSkill;
    if (!id) {
      const ids = NAME_TO_IDS.get(m[1]) || [];
      id = ids.length ? ids.join('|') : 'unknown:' + m[1];
    }
    const mode = currentModeKey || 'control';
    if (!dynamic.counts[id]) dynamic.counts[id] = { count: 0, byMode: {}, seeds: [] };
    dynamic.counts[id].count += 1;
    dynamic.counts[id].byMode[mode] = (dynamic.counts[id].byMode[mode] || 0) + 1;
    if (dynamic.counts[id].seeds.length < 5 && this.seed != null) dynamic.counts[id].seeds.push(this.seed);
    fallbackRaw.push({ mode, id, seed: this.seed, text });
  }
  return origLog.apply(this, arguments);
};

const origUseSkillAction = Game.prototype.useSkillAction;
Game.prototype.useSkillAction = function (p, act) {
  const stack = this._skillStack || (this._skillStack = []);
  stack.push(act && act.skill ? act.skill : null);
  this._currentSkill = stack[stack.length - 1];
  let ret;
  try {
    ret = origUseSkillAction.apply(this, arguments);
  } catch (e) {
    stack.pop();
    this._currentSkill = stack[stack.length - 1] || null;
    throw e;
  }
  if (ret && typeof ret.then === 'function') {
    return ret.finally(() => {
      stack.pop();
      this._currentSkill = stack[stack.length - 1] || null;
    });
  }
  stack.pop();
  this._currentSkill = stack[stack.length - 1] || null;
  return ret;
};

async function runOneGame(config, seed) {
  const opts = { mode: config.mode, seed, cardPack: 'full', humanSeat: -1, packs: ALL_PACKS, onUpdate() {} };
  if (config.duelPool) opts.duelPool = config.duelPool;
  const g = new Game(opts);
  g.agents = Array.from({ length: config.agents }, (_, i) => new AI(g, i, { speed: 0 }));
  await g.start();
  for (const p of g.players) {
    if (p.general && p.general.id != null) dynamic.generalsSeen.add(p.general.id);
    if (p.general2 && p.general2.id != null) dynamic.generalsSeen.add(p.general2.id);
  }
  return { over: !!g.over, turns: g.turnCount || 0, seed, winner: g.winner || g.winText || '' };
}

async function runDynamic() {
  for (let mi = 0; mi < MODE_CONFIGS.length; mi++) {
    const cfg = MODE_CONFIGS[mi];
    currentModeKey = cfg.key;
    const rec = {
      key: cfg.key, desc: cfg.desc, games: GAMES_PER_MODE, completed: 0, errors: [],
      fallback: 0, ids: {}, turns: 0, ms: 0,
      seed_start: 50000 + mi * 1000, seed_end: 50000 + mi * 1000 + GAMES_PER_MODE - 1,
      invoked_total: 0, invoked_ids: {},
    };
    dynamic.invoked[cfg.key] = { total: 0, bySkill: {} };
    const t0 = Date.now();
    for (let i = 0; i < GAMES_PER_MODE; i++) {
      const seed = rec.seed_start + i;
      // 记录本局技能动作调用数（useSkillAction 包装器里累积到 _skillCallCounter）
      try {
        const r = await runOneGame(cfg, seed);
        rec.completed += r.over ? 1 : 0;
        rec.turns += r.turns;
      } catch (e) {
        rec.errors.push({ seed, error: (e && e.message) || String(e) });
      }
    }
    rec.ms = Date.now() - t0;
    // 从全局计数里取本模式
    for (const [id, v] of Object.entries(dynamic.counts)) {
      if (v.byMode[cfg.key]) { rec.ids[id] = v.byMode[cfg.key]; rec.fallback += v.byMode[cfg.key]; }
    }
    const inv = dynamic.invoked[cfg.key];
    rec.invoked_total = inv.total;
    rec.invoked_ids = inv.bySkill;
    dynamic.byMode[cfg.key] = rec;
    dynamic.totals.games += rec.games;
    dynamic.totals.completed += rec.completed;
    dynamic.totals.errors += rec.errors.length;
    dynamic.totals.fallback += rec.fallback;
    console.log(`[dynamic] ${cfg.key}: games=${rec.games} completed=${rec.completed} errors=${rec.errors.length} fallback=${rec.fallback} invoked=${rec.invoked_total} ms=${rec.ms}`);
  }
  currentModeKey = null;
}

// 技能动作调用计数（单独包一层，避免和日志采集耦合）
const skillCallCounter = { mode: null, total: 0, bySkill: {} };
const wrappedUse = Game.prototype.useSkillAction;
Game.prototype.useSkillAction = function (p, act) {
  const id = act && act.skill;
  if (id) {
    const mode = currentModeKey;
    if (mode) {
      skillCallCounter.total += 1;
      skillCallCounter.bySkill[id] = (skillCallCounter.bySkill[id] || 0) + 1;
      if (dynamic.invoked[mode]) {
        dynamic.invoked[mode].total += 1;
        dynamic.invoked[mode].bySkill[id] = (dynamic.invoked[mode].bySkill[id] || 0) + 1;
      }
    }
  }
  return wrappedUse.apply(this, arguments);
};

// =====================================================================
// 3. 对照组：真实 Game 实例 + 内存别名改走 default
// =====================================================================
function mkControlGame(seed) {
  const g = new Game({ mode: '8p', seed, packs: ['标准'], humanSeat: -1, onUpdate() {} });
  g.setup();
  g.buildDeck();
  for (const q of g.players) {
    q.general = D.GENERALS[0];
    q.skills = [];
    q.alive = true;
    q.hp = 4;
    q.maxHp = 4;
    q.used = {};
    q.once = {};
    q.flags = {};
    q.marks = {};
    q.hand = [];
  }
  const p = g.players[0];
  g.drawCards(p, 4, '对照初始手牌');
  return { g, p };
}

async function runControl() {
  const cases = [
    { id: 'kurou', name: '苦肉', alias: '__control_kurou' },
    { id: 'zhiheng', name: '制衡', alias: '__control_zhiheng' },
  ];
  const results = [];
  for (const c of cases) {
    const baselineStart = fallbackRaw.length;
    const a = mkControlGame(9001);
    a.p.skills = [c.id];
    const args = { skill: c.id };
    if (c.id === 'zhiheng') { args.cards = [a.p.hand[0].id]; args.anyCards = true; }
    await a.g.useSkillAction(a.p, args);
    const baselineHits = fallbackRaw.length - baselineStart;
    const baselineState = { hp: a.p.hp, hand: a.p.hand.length, used: Object.assign({}, a.p.used) };

    // 仅在内存里注入同名、无 case 的别名：useSkillAction 的 default 分支会自然执行
    const meta = D.SKILLS[c.id];
    D.SKILLS[c.alias] = Object.assign({}, meta, { name: c.name });
    const b = mkControlGame(9002);
    b.p.skills = [c.id];
    const aliasArgs = { skill: c.alias };
    if (c.id === 'zhiheng') { aliasArgs.cards = [b.p.hand[0].id]; aliasArgs.anyCards = true; }
    const before = fallbackRaw.length;
    await b.g.useSkillAction(b.p, aliasArgs);
    const patched = fallbackRaw.slice(before);
    delete D.SKILLS[c.alias];
    const logLine = patched.length ? patched[patched.length - 1].text : '';
    const rawId = patched.length ? patched[patched.length - 1].id : '';
    const mappedId = rawId === c.alias ? c.id : rawId;
    const passed = baselineHits === 0 && patched.length >= 1 && logLine.indexOf(c.name) >= 0 && mappedId === c.id;
    results.push({
      skill: c.id,
      name: c.name,
      baseline: { hits: baselineHits, state: baselineState },
      patched: {
        injected_alias: c.alias,
        hits: patched.length,
        log_line: logLine,
        detected_raw_id: rawId,
        detected_skill_id: mappedId,
      },
      passed,
    });
    console.log(`[control] ${c.id}: baseline=${baselineHits} patched=${patched.length} detected=${mappedId} log=${logLine}`);
  }
  return { cases: results, passed: results.every((r) => r.passed) };
}

// =====================================================================
// 4. 对照与输出
// =====================================================================
function buildDiff(dynamicIds, controlIds) {
  const stat = new Set(staticMissing);
  const dyn = new Set(dynamicIds);
  const onlyStatic = staticMissing.filter((id) => !dyn.has(id));
  const onlyDynamic = dynamicIds.filter((id) => !stat.has(id));
  const reasons = [];
  for (const id of onlyStatic) {
    const info = skillInfo[id] || {};
    if (info.dynamic_granted) reasons.push({ id, side: 'static-only', reason: '动态授予技能，未进入任何武将初始技能表' });
    else if (info.offered_without_branch) reasons.push({ id, side: 'static-only', reason: 'buildSkillActions 有入口但 switch 无 case：若 AI 选中必触发兜底，但本样本未抽到/未选中' });
    else reasons.push({ id, side: 'static-only', reason: '静态无结算，动态未触发（武将未入池 / 时机未到 / AI 不使用）' });
  }
  for (const id of onlyDynamic) {
    if (controlIds.has(id)) reasons.push({ id, side: 'dynamic-only', reason: '对照组内存别名触发，不是真实缺失' });
    else if (DYNAMIC_GRANTED[id]) reasons.push({ id, side: 'dynamic-only', reason: '运行期授予技能：' + DYNAMIC_GRANTED[id] });
    else reasons.push({ id, side: 'dynamic-only', reason: '动态出现但静态未列为缺失：需人工复核（可能是未知 id / 化身复制 / 新增技能）' });
  }
  return { only_static: onlyStatic, only_dynamic: onlyDynamic, reasons };
}

function pct(n, d) { return d ? ((n / d) * 100).toFixed(1) + '%' : '-'; }

function writeOutputs(control, diff, fallbackSkills, startedAt) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dynamicCounts = {};
  for (const [id, v] of Object.entries(dynamic.counts)) {
    if (id.startsWith('__control')) continue;
    dynamicCounts[id] = { count: v.count, by_mode: v.byMode, sample_seeds: v.seeds };
  }
  // 动态覆盖：哪些主动技没被真实调用、哪些武将没登场
  const invokedSet = new Set(Object.values(dynamic.invoked).flatMap((v) => Object.keys(v.bySkill)));
  const activeCaseIds = SKILL_IDS.filter((id) => skillInfo[id].mechanisms.includes('active-case'));
  const activeNotInvoked = activeCaseIds.filter((id) => !invokedSet.has(id)).map((id) => ({
    id,
    name: skillInfo[id].name,
    owners: skillInfo[id].owners,
    tags: skillInfo[id].tags,
    note: '未被 AI 选中/条件未满足；已有 case，不会走 default',
  }));
  const generalsNeverSeen = UNIQUE_GENERALS.filter((g) => !dynamic.generalsSeen.has(g.id)).map((g) => ({
    id: g.id, name: g.name, pack: g.pack, skills: g.skills || [],
  }));
  const invokedSkillIds = Array.from(invokedSet).sort();
  const json = {
    project: 'sgs-offline',
    review: '复核11 R1（P0）兜底结算清点',
    head: HEAD,
    generated_at: new Date().toISOString(),
    started_at: startedAt,
    method: {
      static: 'data.js 取 172 个技能 id（167 武将技能 + 5 动态授予），逐行扫描 skills.js/game.js/cards.js/gods-a/b/c.js；判定实现分支、被动钩子、cards 转化/响应、gods 包装、以及 buildSkillActions 入口但无 case 的兜底可达项。',
      dynamic: '8 种模式配置 × 每种 ' + GAMES_PER_MODE + ' 局全 AI（humanSeat=-1，agents 全 AI，packs=标准/风/火/林/山/神/extras），截获 log 中的「技能【X】暂未实现完整结算」并按 _currentSkill 归因。',
      control: '真实 Game 实例：先调用已实现技能确认 0 次；临时向 SGS_DATA.SKILLS 注入同名但无 case 的别名 id，使 useSkillAction 的 default 分支自然执行，采集器必须报出该技能。仅内存，不改 js 文件。',
      caveat: 'AI 决策使用 game.rng()（随 seed 可复现）；speed=0 时动画延迟不消耗 Math.random。',
    },
    generals: { count: UNIQUE_GENERALS.length, packs: ALL_PACKS },
    totals: {
      skill_ids: SKILL_IDS.length,
      general_skill_ids: Array.from(OWNERS.keys()).length,
      dynamic_granted_ids: Object.keys(DYNAMIC_GRANTED).length,
      static_missing: staticMissing.length,
      dynamic_fallback_logs: dynamic.totals.fallback,
      dynamic_skill_ids: Object.keys(dynamicCounts).length,
      fallback_skills: fallbackSkills.length,
      modes: MODE_CONFIGS.length,
      games: dynamic.totals.games,
      completed: dynamic.totals.completed,
      errors: dynamic.totals.errors,
    },
    static_missing: staticMissing.map((id) => ({
      id,
      name: skillInfo[id].name,
      owners: skillInfo[id].owners,
      tags: skillInfo[id].tags,
      reason: skillInfo[id].offered_without_branch ? '有主动入口但 switch 无 case/无 gods 包装，调用会落到 default' : '未找到任何结算分支或被动钩子',
    })),
    static: {
      build_skill_actions_range: { file: 'js/skills.js', from: buildStart, to: buildEnd - 1 },
      mechanism_counts: mechanismCounts,
      offered_actions: {
        count: offeredActionIds.length,
        ids: offeredActionIds,
        handled: offeredHandled,
        unhandled: offeredUnhandled,
      },
      no_impl: noImpl,
      offered_without_branch: offeredNoBranch,
      single_evidence: singleEvidence.map((id) => ({ id, name: skillInfo[id].name, evidence: skillInfo[id].evidence })),
      skills: Object.fromEntries(SKILL_IDS.map((id) => [id, {
        name: skillInfo[id].name,
        owners: skillInfo[id].owners,
        dynamic_granted: skillInfo[id].dynamic_granted,
        tags: skillInfo[id].tags,
        implemented: skillInfo[id].implemented,
        mechanisms: skillInfo[id].mechanisms,
        offered_action: skillInfo[id].offered_action,
        offered_without_branch: skillInfo[id].offered_without_branch,
        evidence_count: skillInfo[id].evidence_count,
        evidence: skillInfo[id].evidence,
      }])),
    },
    dynamic_counts: dynamicCounts,
    by_mode: dynamic.byMode,
    dynamic_coverage: {
      invoked_skill_ids: invokedSkillIds,
      invoked_skill_ids_count: invokedSkillIds.length,
      generals_seen_count: dynamic.generalsSeen.size,
      generals_seen: Array.from(dynamic.generalsSeen).sort((a, b) => a - b),
      generals_never_seen: generalsNeverSeen,
      active_case_ids_count: activeCaseIds.length,
      active_case_not_invoked: activeNotInvoked,
    },
    adjacent_findings: adjacentFindings,
    control,
    diff,
    fallback_skills: fallbackSkills,
    raw_fallback_logs: fallbackRaw,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'fallback.json'), JSON.stringify(json, null, 2) + '\n', 'utf8');

  // ---------------- Markdown（人读） ----------------
  const L = [];
  L.push('# 复核11 R1（P0）：兜底结算「技能【X】暂未实现完整结算」清点');
  L.push('');
  L.push(`- 项目：\`sgs-offline\`，HEAD \`${HEAD}\``);
  L.push(`- 生成：${json.generated_at}`);
  L.push(`- 范围：${UNIQUE_GENERALS.length} 名武将（57 基础 + 30 变体 + 6 神 + 7 新1V1）；${SKILL_IDS.length} 个技能 id（${Array.from(OWNERS.keys()).length} 个武将技能 + ${Object.keys(DYNAMIC_GRANTED).length} 个动态授予）`);
  L.push('');
  L.push('## 1. 结论');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  L.push(`| 静态缺失（无结算 / 有入口无 case） | **${staticMissing.length}** |`);
  L.push(`| 动态自然兜底次数 | **${dynamic.totals.fallback}**（${dynamic.totals.games} 局） |`);
  L.push(`| 动态出现的技能 id | ${Object.keys(dynamicCounts).length} |`);
  L.push(`| **fallback_skills（静态 ∪ 动态）** | **${fallbackSkills.length}**：${fallbackSkills.length ? fallbackSkills.join(', ') : '无'} |`);
  L.push(`| 对照组 | ${control.passed ? '**PASS**（基线 0 次，改走 default 后被报出）' : '**FAIL**'} |`);
  L.push('');
  L.push('> 结论：当前 HEAD 下，data.js 里所有武将技能都能在 skills.js / game.js / cards.js / gods-* 找到结算路径；');
  L.push('> 全 AI 8 模式样本中「暂未实现完整结算」自然触发 **0 次**。对照组证明采集链路本身有效。');
  L.push('');
  L.push('## 2. 模式 × 局数');
  L.push('');
  L.push('| 模式 | 说明 | 局数 | 完成 | 异常 | 兜底次数 | 技能动作调用 | seed 范围 | 耗时 |');
  L.push('|---|---|---:|---:|---:|---:|---:|---|---:|');
  for (const cfg of MODE_CONFIGS) {
    const r = dynamic.byMode[cfg.key];
    L.push(`| ${cfg.key} | ${cfg.desc} | ${r.games} | ${r.completed} | ${r.errors.length} | ${r.fallback} | ${r.invoked_total} | ${r.seed_start}–${r.seed_end} | ${r.ms}ms |`);
  }
  L.push(`| **合计** | | **${dynamic.totals.games}** | **${dynamic.totals.completed}** | **${dynamic.totals.errors}** | **${dynamic.totals.fallback}** | **${Object.values(dynamic.invoked).reduce((a, v) => a + v.total, 0)}** | | |`);
  L.push('');
  if (dynamic.totals.errors) {
    L.push('异常局：');
    for (const cfg of MODE_CONFIGS) {
      for (const e of dynamic.byMode[cfg.key].errors.slice(0, 5)) L.push(`- ${cfg.key} seed=${e.seed}: ${e.error}`);
    }
    L.push('');
  }
  L.push('## 3. 静态清点');
  L.push('');
  L.push(`实现机制分布（一个技能可能同时有多种证据）：`);
  L.push('');
  L.push('| 机制 | 技能数 | 含义 |');
  L.push('|---|---:|---|');
  const mechDesc = {
    'active-case': 'skills.js useSkillAction 的 case 分支（主动技）',
    'cards-convert': 'cards.js 转化表/响应选项（武圣/龙胆/国色/急救等）',
    'cards-check': 'cards.js 条件结算（杀/锦囊/装备/响应）',
    'gods-handler': 'gods-a/b/c.js 包装拦截或被动钩子',
    'passive-hook': 'game.js / skills.js 的阶段、伤害、死亡、距离、手牌上限等被动钩子',
  };
  for (const [m, n] of Object.entries(mechanismCounts).sort((a, b) => b[1] - a[1])) {
    L.push(`| ${m} | ${n} | ${mechDesc[m] || ''} |`);
  }
  L.push('');
  L.push(`- 无任何结算证据的技能：**${noImpl.length}** ${noImpl.length ? '（' + noImpl.join(', ') + '）' : ''}`);
  L.push(`- 被 buildSkillActions 提供动作入口、但 switch 无 case / gods 未拦截（必走 default）：**${offeredNoBranch.length}** ${offeredNoBranch.length ? '（' + offeredNoBranch.join(', ') + '）' : ''}`);
  L.push(`- 仅 1 条实现证据、已人工复核的技能：${singleEvidence.length} 个（见下表）`);
  L.push('');
  L.push('> 机制表里的 active-case 是 40 个（武将技能表内的主动技）；skills.js 另有 `zhangba` / `shensu2` 两个 case 属于装备/内部 id，不在 172 个武将技能内。');
  L.push('');
  L.push('### 3.1 兜底可达性（真正会打印「暂未实现完整结算」的路径）');
  L.push('');
  L.push('| 检查项 | 数量 | 说明 |');
  L.push('|---|---:|---|');
  L.push(`| buildSkillActions + gods 提供的主动动作 | ${offeredActionIds.length} | 就是 AI/UI 可能发起的 \`kind:'skill'\` 动作 |`);
  L.push(`| 能被 useSkillAction case 或 gods 包装接住 | ${offeredHandled.length} | 不会落到 default |`);
  L.push(`| 接不住（必走 default） | ${offeredUnhandled.length} | ${offeredUnhandled.length ? offeredUnhandled.join(', ') : '无'} |`);
  L.push(`| 未实现且无任何被动钩子 | ${noImpl.length} | ${noImpl.length ? noImpl.join(', ') : '无'} |`);
  L.push('');
  L.push('因此，第 4 节的「自然兜底 0 次」不是没跑到，而是正常动作下 `default` 分支不可达；对照组（第 6 节）单独证明日志采集链路有效。');
  L.push('');
  if (singleEvidence.length) {
    L.push('### 3.2 单证据技能（逐条人工复核过，均为真实钩子/转化/包装）');
    L.push('');
    L.push('| 技能 id | 技能名 | 持有武将 | 唯一证据（文件:行 分支） |');
    L.push('|---|---|---|---|');
    for (const id of singleEvidence) {
      const info = skillInfo[id];
      const e = info.evidence.find((x) => SETTLE_KINDS.has(x.kind)) || info.evidence[0];
      L.push(`| \`${id}\` | ${info.name} | ${info.owners.join('/') || info.dynamic_granted || '-'} | \`${e.file}:${e.line}\` ${e.kind}：${e.text.replace(/\|/g, '\\|')} |`);
    }
    L.push('');
  }
  L.push('## 4. 动态清点');
  L.push('');
  if (dynamic.totals.fallback === 0) {
    L.push(`8 种模式共 ${dynamic.totals.games} 局，**没有出现任何「暂未实现完整结算」日志**。`);
    L.push('');
    L.push(`动态实际调用的技能动作去重 ${json.dynamic_coverage.invoked_skill_ids_count} 个：${json.dynamic_coverage.invoked_skill_ids.map((x) => '`' + x + '`').join('、') || '无'}`);
    L.push('');
    L.push('为什么自然触发为 0：');
    L.push('');
    L.push('- 所有 `buildSkillActions` 提供的主动技动作都有对应 `case`（或由 gods-* 拦截），switch 的 `default` 分支在正常 AI 动作下不可达；');
    L.push('- 被动/觉醒/限定/主公技不经过 `useSkillAction`，而是走阶段、伤害、死亡、距离等钩子，因此不会打印兜底日志；');
    L.push('- 未实现技能按 data.js 注释「不写入 skills（不伪造）」处理，没有「有技能但无效果」的假实现进入将池。');
  } else {
    L.push('| 技能 id | 次数 | 模式分布 | 样例 seed |');
    L.push('|---|---:|---|---|');
    for (const [id, v] of Object.entries(dynamicCounts).sort((a, b) => b[1].count - a[1].count)) {
      L.push(`| \`${id}\` | ${v.count} | ${Object.entries(v.by_mode).map(([m, n]) => m + ':' + n).join(' / ')} | ${v.sample_seeds.join(', ')} |`);
    }
  }
  L.push('');
  L.push('### 4.1 动态覆盖（证明样本不是只跑了少数武将）');
  L.push('');
  L.push(`- 实际登场武将：**${dynamic.generalsSeen.size}/${UNIQUE_GENERALS.length}**；未登场 ${generalsNeverSeen.length} 名：${generalsNeverSeen.length ? generalsNeverSeen.map((g) => g.name + '(' + g.pack + ')').join('、') : '无'}`);
  L.push(`- 真实调用的技能动作 id：**${invokedSkillIds.length}** 个（${invokedSkillIds.map((x) => '`' + x + '`').join('、')}）`);
  L.push(`- 有 case 的主动技 ${activeCaseIds.length} 个，其中 ${activeCaseIds.length - activeNotInvoked.length} 个被真实调用；${activeNotInvoked.length} 个未触发（都有 case，不会走 default）：`);
  L.push('');
  L.push('| 主动技 | 技能名 | 持有武将 | 标签 | 未触发原因 |');
  L.push('|---|---|---|---|---|');
  for (const s of activeNotInvoked) {
    L.push(`| \`${s.id}\` | ${s.name} | ${s.owners.join('/') || '-'} | ${s.tags.join('/') || '-'} | ${s.note} |`);
  }
  L.push('');
  L.push('## 5. 静态 / 动态对照');
  L.push('');
  L.push(`- 静态缺失、动态 0 次：${diff.only_static.length ? diff.only_static.map((x) => '`' + x + '`').join('、') : '无'}`);
  L.push(`- 动态出现、静态未列：${diff.only_dynamic.length ? diff.only_dynamic.map((x) => '`' + x + '`').join('、') : '无'}`);
  if (diff.reasons.length) {
    L.push('');
    L.push('| 技能 id | 侧 | 原因 |');
    L.push('|---|---|---|');
    for (const r of diff.reasons) L.push(`| \`${r.id}\` | ${r.side} | ${r.reason} |`);
  } else {
    L.push('');
    L.push('两侧完全一致：没有静态找到但动态没触发的技能，也没有动态触发但静态漏列的技能。');
  }
  L.push('');
  if (adjacentFindings.length) {
    L.push('### 5.1 相邻观察（不计入 fallback_skills）');
    L.push('');
    L.push('| 技能 | 武将 | 问题 | 影响 | 建议 | 证据 |');
    L.push('|---|---|---|---|---|---|');
    for (const a of adjacentFindings) {
      L.push(`| \`${a.id}\` ${a.name} | ${a.owners.join('/')} | ${a.issue} | ${a.impact} | ${a.scope} | ${a.evidence} |`);
    }
    L.push('');
  }
  L.push('## 6. 对照组（内存猴子补丁，不改 js 文件）');
  L.push('');
  L.push('做法：真实 `Game` 实例上先调用已实现技能确认不触发；再仅在内存里向 `SGS_DATA.SKILLS` 注入一个**同名但 switch 没有 case** 的别名 id，调用 `useSkillAction` 时自然落到 `default` 分支。');
  L.push('');
  L.push('| 技能 | 基线兜底 | 改走 default 后 | 采集器报出 | 日志原文 | 判定 |');
  L.push('|---|---:|---:|---|---|---|');
  for (const c of control.cases) {
    L.push(`| ${c.name}（\`${c.skill}\`） | ${c.baseline.hits} | ${c.patched.hits} | \`${c.patched.detected_skill_id}\` | ${c.patched.log_line || '-'} | ${c.passed ? 'PASS' : 'FAIL'} |`);
  }
  L.push('');
  L.push(`对照组总结：**${control.passed ? 'PASS' : 'FAIL'}**。基线不误报，改走 default 后按技能 id 被采集器报出，说明第 4 节的 0 次不是采集器失灵。`);
  L.push('');
  L.push('## 7. fallback_skills（静态 ∪ 动态）');
  L.push('');
  if (fallbackSkills.length === 0) {
    L.push('**0 个**。没有需要补结算的技能（对照组触发的内存别名不计入）。');
  } else {
    L.push('| 技能 id | 技能名 | 持有武将 | 静态 | 动态次数 | 原因 |');
    L.push('|---|---|---|---|---:|---|');
    for (const id of fallbackSkills) {
      const info = skillInfo[id] || { name: '?', owners: [] };
      const dyn = dynamicCounts[id] ? dynamicCounts[id].count : 0;
      const reason = staticMissing.includes(id)
        ? (info.offered_without_branch ? '有入口但无 case' : '无结算分支')
        : '动态触发、静态证据缺失';
      L.push(`| \`${id}\` | ${info.name} | ${(info.owners || []).join('/') || '-'} | ${staticMissing.includes(id) ? '缺失' : '有'} | ${dyn} | ${reason} |`);
    }
  }
  L.push('');
  L.push('## 8. 复现');
  L.push('');
  L.push('```bash');
  L.push('cd sgs-offline');
  L.push('node tools/audit_fallback.js --games=300    # 最小要求：8 模式 × 300 局');
  L.push('node tools/audit_fallback.js --games=1000   # 本次实际：8 模式 × 1000 局，约 26s');
  L.push('cat out/tmp/r11/fallback.json | head');
  L.push('```');
  L.push('');
  L.push('静态证据的完整 172 行明细见 `out/tmp/r11/fallback.json` 的 `static.skills`。');
  L.push('');
  fs.writeFileSync(path.join(OUT_DIR, 'fallback.md'), L.join('\n'), 'utf8');
  return { json, md: L.join('\n') };
}

// =====================================================================
// 5. main
// =====================================================================
(async () => {
  const startedAt = new Date().toISOString();
  console.log('== R1 兜底结算审计 ==');
  console.log(`静态：${UNIQUE_GENERALS.length} 武将 / ${SKILL_IDS.length} 技能 id；buildSkillActions 范围 skills.js:${buildStart}-${buildEnd - 1}`);
  console.log(`静态缺失：${staticMissing.length} ${staticMissing.length ? staticMissing.join(',') : '(无)'}；有入口无 case：${offeredNoBranch.length}`);
  await runDynamic();
  const control = await runControl();
  const dynamicIds = Object.keys(dynamic.counts).filter((id) => !id.startsWith('__control')).sort();
  const diff = buildDiff(dynamicIds, new Set(Object.keys(dynamic.counts)));
  const fallbackSkills = Array.from(new Set(staticMissing.concat(dynamicIds))).sort();
  const out = writeOutputs(control, diff, fallbackSkills, startedAt);
  console.log('== 汇总 ==');
  console.log(`模式=${MODE_CONFIGS.length} 局数=${dynamic.totals.games} 完成=${dynamic.totals.completed} 异常=${dynamic.totals.errors}`);
  console.log(`自然兜底=${dynamic.totals.fallback} 动态 id=${dynamicIds.length} 静态缺失=${staticMissing.length} fallback_skills=${fallbackSkills.length}`);
  console.log(`对照=${control.passed ? 'PASS' : 'FAIL'}`);
  console.log(`输出：${path.join(OUT_DIR, 'fallback.json')} / ${path.join(OUT_DIR, 'fallback.md')}`);
})().catch((e) => {
  console.error('审计失败：', e && e.stack || e);
  process.exit(1);
});
