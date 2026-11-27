#!/usr/bin/env node
/* 平衡统计结果汇总 / 逐局比对（只读 out/balance/*.json，纯 node）
 *
 * 用法：
 *   node tools/balance_summarize.js out/balance/base_*.json
 *       → markdown 表：阵营胜率 + 95% CI、平局、回合、救主四类、内奸压反活跃度
 *   node tools/balance_summarize.js --compare a.json b.json
 *       → 逐 seed 比对两局的 winner/turns/玩家终局状态，报告差异局数（8p 隔离验证用）
 *   node tools/balance_summarize.js --md a.json b.json
 *       → 只输出 markdown 表
 */
'use strict';
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const flags = {};
const files = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) { flags[m[1]] = m[2] == null ? true : m[2]; continue; }
  if (flags.compare && files.length < 2) { files.push(a); continue; }
  files.push(a);
}

function load(f) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  return { file: f, summary: j.summary, results: j.results || [] };
}
function fmtPct(v) { return v == null ? '—' : String(v); }
function ciText(s, key) {
  const c = s.ci && s.ci[key];
  return c ? `${fmtPct(s.winRate[key])}% [${c.low}–${c.high}]` : `${fmtPct(s.winRate[key])}%`;
}
function shortTag(f) {
  return path.basename(f).replace(/\.json$/, '');
}
function row(s) {
  const rc = s.rescueClass || {};
  const rn = s.ren || {};
  return {
    tag: shortTag(s.__file),
    mode: s.mode,
    dual: s.dual ? '双将' : '单将',
    level: s.level,
    games: s.games,
    commit: s.commit,
    aiHash: (s.aiHash || '').slice(0, 8),
    lord: ciText(s, 'lord'),
    rebel: ciText(s, 'rebel'),
    renegade: ciText(s, 'renegade'),
    draw: s.winRate.draw,
    avgTurns: s.avgTurns,
    timeoutRate: s.timeoutRate,
    rescueOpp: rc.opportunities,
    rescueSaved: rc.saved,
    resCat1: rc.cat1,
    resCat2: rc.cat2,
    resCat3: rc.cat3,
    resCat4: rc.cat4,
    rescueRate: rc.decisionRate,
    renPerTurn: rn.perTurn,
    renInferredPerTurn: rn.inferredRebelPerTurn,
    renTruePerTurn: rn.trueRebelPerTurn,
    renFirstTurn: rn.firstTurnAvg,
    renFirstRebelTurn: rn.firstRebelTurnAvg,
    renFirstAction: rn.firstActionAvg,
    renGamesAction: rn.gamesWithActionRate,
  };
}
function printTable(rows) {
  const cols = [
    ['tag', '结果文件'], ['commit', 'commit'], ['ai', 'ai'], ['mode', '模式'], ['dual', '口径'], ['level', '难度'], ['N', 'N'],
    ['lord', '主公方'], ['rebel', '反贼'], ['renegade', '内奸'], ['draw', '平局%'], ['turns', '平均回合'], ['timeout', '超时%'],
    ['resc', '救主机会/救起/类1/类2/类3/类4'], ['ren', '内奸压反每回合(推断/真反)'], ['renFirst', '首次对敌出手'], ['renFirstAction', '首次主动出手'], ['renFirstRebel', '首次压反回合'], ['renGames', '有出手局%'],
  ];
  const val = (r, k) => {
    switch (k) {
      case 'tag': return r.tag;
      case 'ai': return r.aiHash;
      case 'mode': return r.mode;
      case 'dual': return r.dual;
      case 'level': return r.level;
      case 'N': return r.games;
      case 'lord': return r.lord;
      case 'rebel': return r.rebel;
      case 'renegade': return r.renegade;
      case 'draw': return r.draw;
      case 'turns': return r.avgTurns;
      case 'timeout': return r.timeoutRate;
      case 'resc': return `${r.rescueOpp}/${r.rescueSaved}/${r.resCat1}/${r.resCat2}/${r.resCat3}/${r.resCat4}`;
      case 'ren': return `${r.renPerTurn} (${r.renInferredPerTurn}/${r.renTruePerTurn})`;
      case 'renFirst': return r.renFirstTurn;
      case 'renFirstAction': return r.renFirstAction;
      case 'renFirstRebel': return r.renFirstRebelTurn;
      case 'renGames': return r.renGamesAction;
      default: return '';
    }
  };
  console.log('| ' + cols.map((c) => c[1]).join(' | ') + ' |');
  console.log('|' + cols.map(() => '---').join('|') + '|');
  for (const r of rows) console.log('| ' + cols.map((c) => val(r, c[0])).join(' | ') + ' |');
}

if (flags.compare) {
  if (files.length < 2) { console.error('--compare 需要两个 JSON'); process.exit(2); }
  const A = load(files[0]), B = load(files[1]);
  const bySeed = (R) => new Map(R.results.map((r) => [r.seed, r]));
  const a = bySeed(A), b = bySeed(B);
  const seeds = [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y);
  const sig = (r) => JSON.stringify({
    winner: r.winner, turns: r.turns, winText: r.winText,
    players: (r.players || []).map((p) => [p.seat, p.role, p.general, p.alive, p.hp, p.deathTurn]),
  });
  const diffs = [];
  let missing = 0;
  for (const s of seeds) {
    const x = a.get(s), y = b.get(s);
    if (!x || !y) { missing++; continue; }
    if (sig(x) !== sig(y)) diffs.push({ seed: s, a: x, b: y });
  }
  console.log(`比对 A=${path.basename(files[0])}  B=${path.basename(files[1])}`);
  console.log(`共同 seed 数 ${seeds.length - missing}，缺失 ${missing}，逐局不一致 ${diffs.length}`);
  for (const d of diffs.slice(0, 10)) {
    console.log(`  seed=${d.seed}: A winner=${d.a.winner} turns=${d.a.turns} | B winner=${d.b.winner} turns=${d.b.turns}`);
    const pa = d.a.players || [], pb = d.b.players || [];
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = pa[i] || {}, y = pb[i] || {};
      if (JSON.stringify([x.role, x.general, x.alive, x.hp, x.deathTurn]) !== JSON.stringify([y.role, y.general, y.alive, y.hp, y.deathTurn])) {
        console.log(`    seat${i}: A=${JSON.stringify([x.role, x.general, x.alive, x.hp, x.deathTurn])} B=${JSON.stringify([y.role, y.general, y.alive, y.hp, y.deathTurn])}`);
      }
    }
  }
  process.exit(0);
}

if (!flags.md) {
  // 非 --md 也输出表，便于管道
}
const rows = files.map((f) => { const L = load(f); L.summary.__file = f; return row(L.summary); });
printTable(rows);
