#!/usr/bin/env node
/* 逐局比对两个 balance_bench 结果 JSON（B7 逐局一致验收用）
 * 用法：node tools/balance_compare.js <A.json> <B.json> [--json]
 * 比对字段：winner / turns / winText / timedOut / 每座位 role、general、alive、hp、deathTurn。
 * 只比对两边都存在的 seed；输出共同局数、差异局数与前 10 条差异。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (args.length < 2) {
  console.error('用法：node tools/balance_compare.js <A.json> <B.json> [--json]');
  process.exit(2);
}
const A = JSON.parse(fs.readFileSync(path.resolve(args[0]), 'utf8'));
const B = JSON.parse(fs.readFileSync(path.resolve(args[1]), 'utf8'));
const JSON_OUT = process.argv.includes('--json');

function keyOf(r) {
  return JSON.stringify({
    winner: r.winner, turns: r.turns, winText: r.winText, timedOut: !!r.timedOut,
    players: (r.players || []).map((p) => [p.seat, p.role, p.general, p.alive, p.hp, p.deathTurn]),
  });
}
const mapA = new Map(A.results.map((r) => [r.seed, r]));
const mapB = new Map(B.results.map((r) => [r.seed, r]));
let common = 0, same = 0;
const diffs = [];
for (const [seed, a] of mapA) {
  const b = mapB.get(seed);
  if (!b) continue;
  common++;
  if (keyOf(a) === keyOf(b)) { same++; continue; }
  if (diffs.length < 10) {
    const fields = [];
    for (const f of ['winner', 'turns', 'winText']) if (a[f] !== b[f]) fields.push(`${f}: ${a[f]} != ${b[f]}`);
    if (!!a.timedOut !== !!b.timedOut) fields.push(`timedOut: ${a.timedOut} != ${b.timedOut}`);
    for (let i = 0; i < Math.max(a.players.length, b.players.length); i++) {
      const pa = a.players[i], pb = b.players[i];
      if (!pa || !pb) { fields.push(`seat${i}: 缺失`); continue; }
      for (const f of ['role', 'general', 'alive', 'hp', 'deathTurn']) {
        if (pa[f] !== pb[f]) fields.push(`seat${i}.${f}: ${pa[f]} != ${pb[f]}`);
      }
    }
    diffs.push({ seed, fields });
  }
}
const out = {
  a: path.basename(args[0]), b: path.basename(args[1]),
  aCommit: A.summary && A.summary.commit, bCommit: B.summary && B.summary.commit,
  aAiHash: A.summary && A.summary.aiHash, bAiHash: B.summary && B.summary.aiHash,
  common, same, diff: common - same,
  onlyA: mapA.size - common, onlyB: mapB.size - common,
  samples: diffs,
};
if (JSON_OUT) console.log(JSON.stringify(out, null, 2));
else {
  console.log(`A=${out.a} commit=${out.aCommit}`);
  console.log(`B=${out.b} commit=${out.bCommit}`);
  console.log(`共同局数 ${out.common}；逐局一致 ${out.same}；不一致 ${out.diff}；仅 A ${out.onlyA} 局、仅 B ${out.onlyB} 局`);
  for (const d of diffs) console.log(`  seed ${d.seed}: ${d.fields.join('; ')}`);
}
process.exit(out.diff === 0 ? 0 : 1);
