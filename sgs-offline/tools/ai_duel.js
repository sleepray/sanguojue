#!/usr/bin/env node
/* 新旧 AI 对打：按阵营分配两份 ai.js，用胜率衡量改动是否真的让电脑变强。
 * 用法：
 *   node tools/ai_duel.js --base=旧版ai.js --mode=8p --games=400 --new=rebel
 *   node tools/ai_duel.js --base=旧版ai.js --mode=1v1 --games=1000 --new=half
 *   --new   lord（主忠）| rebel | renegade | all | none | half（1v1/2v2/3v3/ddz：偶数局换边，直接看新版胜率）
 *   --ai=   新版文件（默认工作区 js/ai.js）；--level；--level-new / --level-base 分别指定两边难度；--dual=1；--seed；--procs 并行进程数；--json
 * 两份 AI 都只在各自座位上运行，互不共享状态。
 */
'use strict';
const path = require('path');
const cp = require('child_process');
const base = path.join(__dirname, '..', 'js');
const flags = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) flags[m[1]] = m[2] == null ? true : m[2];
}
const MODE = flags.mode || '8p';
const GAMES = Number(flags.games || 200);
const SEED = Number(flags.seed || 1000);
const LEVEL = flags.level || 'normal';
const LEVEL_NEW = flags['level-new'] || LEVEL;
const LEVEL_BASE = flags['level-base'] || LEVEL;
const NEW = flags.new || 'all';
const PROCS = Math.max(1, Number(flags.procs || 1));
const DUAL = flags.dual === '1' || flags.dual === true;
const NEW_FILE = path.resolve(flags.ai || path.join(base, 'ai.js'));
const BASE_FILE = path.resolve(flags.base || NEW_FILE);
const TIMEOUT = Number(flags.timeout || 30000);

function loadAI(file) {
  delete require.cache[require.resolve(file)];
  require(file);
  return globalThis.SGS.AI;
}

async function worker(from, to) {
  for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills']) require(path.join(base, f + '.js'));
  const SGS = globalThis.SGS;
  const OldAI = loadAI(BASE_FILE), NewAI = loadAI(NEW_FILE);
  const rows = [];
  for (let i = from; i < to; i++) {
    const seed = SEED + i;
    const g = new SGS.Game({ mode: MODE, seed, cardPack: 'full', humanSeat: -1, dual: DUAL, onUpdate() {} });
    const swap = i % 2 === 1;
    const useNew = (p) => {
      if (NEW === 'all') return true;
      if (NEW === 'none') return false;
      const r = p.role;
      if (NEW === 'half') {
        const sideA = MODE === '1v1' ? p.seat === 0 : (MODE === 'ddz' ? r === 'landlord' : r === g.players[0].role);
        return swap ? !sideA : sideA;
      }
      if (NEW === 'lord') return r === 'lord' || r === 'loyalist';
      return r === NEW;
    };
    // 身份在 setup/叫分后才确定，所以每次决策时再选用哪一份
    g.agents = Array.from({ length: SGS.MODES[MODE].roles.length }, (_, s) => {
      const o = new OldAI(g, s, { speed: 0, level: LEVEL_BASE }), n = new NewAI(g, s, { speed: 0, level: LEVEL_NEW });
      return { decide: (req) => (useNew(g.players[s]) ? n : o).decide(req) };
    });
    let timer;
    const res = await Promise.race([
      g.start().then(() => 'ok', (e) => 'err:' + (e && e.stack || e)),
      new Promise((r) => { timer = setTimeout(() => r('timeout'), TIMEOUT); }),
    ]);
    clearTimeout(timer);
    let newWin = null;
    if (NEW === 'half' && g.over) newWin = g.players.some((p) => useNew(p) && (p.role === g.winner || p.seat === g.winner || (g.isWinner && g.isWinner(p))));
    rows.push({ seed, res, winner: String(g.winner), turns: g.turnCount, newWin });
  }
  // 等管道写完再退出，否则大输出会被截断
  await new Promise((ok) => process.stdout.write(JSON.stringify(rows) + '\n', ok));
}

const pct = (k, n) => {
  if (!n) return '-';
  const p = k / n, z = 1.96, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return `${(p * 100).toFixed(1)}% [${((c - h) * 100).toFixed(1)}, ${((c + h) * 100).toFixed(1)}]`;
};

async function main() {
  if (flags.range) { const [a, b] = flags.range.split(':').map(Number); await worker(a, b); process.exit(0); }
  const per = Math.ceil(GAMES / PROCS);
  const jobs = [];
  for (let k = 0; k < PROCS; k++) {
    const a = k * per, b = Math.min(GAMES, a + per);
    if (a < b) jobs.push(new Promise((ok, no) => cp.execFile(process.execPath, [__filename, ...process.argv.slice(2), `--range=${a}:${b}`],
      { maxBuffer: 1 << 28 }, (e, so, se) => e ? no(new Error(se || e)) : ok(JSON.parse(so.trim().split('\n').pop())))));
  }
  const rows = (await Promise.all(jobs)).flat();
  const win = {};
  for (const r of rows) win[r.winner] = (win[r.winner] || 0) + 1;
  const bad = rows.filter((r) => r.res !== 'ok');
  const out = { mode: MODE, dual: DUAL, level: LEVEL, new: NEW, games: rows.length, turns: +(rows.reduce((s, r) => s + r.turns, 0) / rows.length).toFixed(1), bad: bad.length };
  for (const k of Object.keys(win).sort()) out[k] = pct(win[k], rows.length);
  if (NEW === 'half') out.newWin = pct(rows.filter((r) => r.newWin).length, rows.length);
  console.log(flags.json ? JSON.stringify(out) : Object.entries(out).map(([k, v]) => `${k}=${v}`).join('  '));
  if (bad.length) console.log('异常样本', JSON.stringify(bad.slice(0, 3)));
}
main().catch((e) => { console.error(e); process.exit(1); });
