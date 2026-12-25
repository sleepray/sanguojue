#!/usr/bin/env node
/* 用电脑自对弈统计各武将强弱，生成 js/game.js 里的 GENERAL_POWER 表。
 * 用法：node tools/general_power.js [--games=9000] [--procs=4]
 * 做法：5p、8p 各跑 N 局，全部随机选将；按「当反贼 / 当主忠」分开统计相对该身份平均胜率的差值，
 * 样本少的向 0 收缩，每 1 点约 3 个百分点，限制在 -4～7。改了 AI 或技能规则后重跑，把输出贴回去。
 */
'use strict';
const cp = require('child_process'), path = require('path');
const base = path.join(__dirname, '..', 'js');
const flags = {};
for (const a of process.argv.slice(2)) { const m = /^--([^=]+)=(.*)$/.exec(a); if (m) flags[m[1]] = m[2]; }
const GAMES = Number(flags.games || 9000), PROCS = Number(flags.procs || 4);

async function worker(mode, part, n) {
  for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'ai']) require(path.join(base, f + '.js'));
  const SGS = globalThis.SGS, st = {};
  for (let i = 0; i < n; i++) {
    const g = new SGS.Game({ mode, seed: 400000 + part * 100000 + i, cardPack: 'full', humanSeat: -1,
      packs: ['标准', '风', '火', '林', '山', 'extras'], onUpdate() {} });
    g.aiGeneralScore = () => 1; // 随机选将，避免选将偏好影响统计
    g.agents = Array.from({ length: SGS.MODES[mode].roles.length }, (_, s) => new SGS.AI(g, s, { speed: 0 }));
    await g.start();
    const lordWin = g.winner === 'lord' || g.winner === 'loyalist';
    for (const p of g.players) {
      if (p.role === 'renegade') continue;
      const c = p.role === 'rebel' ? 0 : 1, k = p.general.id + '|' + p.role;
      const e = st[k] = st[k] || [0, 0];
      e[1]++;
      if (c === 1 ? lordWin : g.winner === 'rebel') e[0]++;
    }
  }
  await new Promise((ok) => process.stdout.write(JSON.stringify(st), ok));
  process.exit(0);
}

async function main() {
  if (flags.mode) return worker(flags.mode, Number(flags.part), Number(flags.n));
  const acc = {};
  for (const mode of ['5p', '8p']) {
    const parts = await Promise.all(Array.from({ length: PROCS }, (_, k) => new Promise((ok, no) =>
      cp.execFile(process.execPath, [__filename, `--mode=${mode}`, `--part=${k}`, `--n=${Math.ceil(GAMES / PROCS)}`],
        { maxBuffer: 1 << 28 }, (e, so) => e ? no(e) : ok(JSON.parse(so))))));
    const t = {}, avg = {};
    for (const x of parts) for (const k in x) {
      const r = k.split('|')[1];
      for (const [o, key] of [[t, k], [avg, r]]) { o[key] = o[key] || [0, 0]; o[key][0] += x[k][0]; o[key][1] += x[k][1]; }
    }
    for (const k in t) {
      const [id, r] = k.split('|'), c = r === 'rebel' ? 0 : 1;
      const e = acc[id] = acc[id] || { w: [0, 0], n: [0, 0] };
      e.w[c] += t[k][0] - t[k][1] * avg[r][0] / avg[r][1];
      e.n[c] += t[k][1];
    }
  }
  const ids = Object.keys(acc).map(Number).sort((a, b) => a - b);
  const cells = ids.map((id) => {
    const e = acc[id], all = 100 * (e.w[0] + e.w[1]) / (e.n[0] + e.n[1] + 80);
    const v = [0, 1].map((c) => Math.max(-4, Math.min(7, Math.round((100 * e.w[c] + 120 * all) / (e.n[c] + 120) / 3) + 0)));
    return `${id}: [${v[0]}, ${v[1]}],`;
  });
  for (let i = 0; i < cells.length; i += 8) console.log('    ' + cells.slice(i, i + 8).join(' '));
}
main();
