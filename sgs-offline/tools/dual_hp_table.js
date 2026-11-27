#!/usr/bin/env node
/* U2：枚举所有合法双将组合，重做「模式 × 包配置 × 单将/双将」体力上限表。
 *
 * 口径与 js/game.js 一致（不手写名单）：
 *   - 将池：菜单启用的包（标准/风/火/林/山，可选 extras / 神）
 *   - DUAL_BAN.singles（董卓/周泰/左慈/界华雄，显示名带「·」也命中）
 *   - DUAL_BAN.forbidden 禁配（按人物基础名比较）
 *   - 同一人物唯一（界/神/SP/谋 与基础版同名）
 *   - 神将只能做副将（仅身份局 & dualGod，且排除 DUAL_GOD_FORBIDDEN）
 *   - 主公两步候选：主将 = 主公技武将 ∪ 随机 2 名非主公技武将（跨种子可能覆盖全部非主公）；
 *     副将 = 非主公技武将、不与主将同人物/禁配、不与第一步候选人物重复
 *   - 体力：单将 g.hp（主公 +1）；身份双将 a+b−3（主公 +1）；1v1/2v2/3v3 双将固定 4（双方≤3 为 3）；
 *     斗地主地主 = 第一武将 hp + 2（第二将不改体力），农民单将
 *
 * 用法：node tools/dual_hp_table.js [--json=out/dual_hp.json]
 */
'use strict';
const fs = require('fs');
const path = require('path');
require(path.join(__dirname, '..', 'js', 'data.js'));
const D = globalThis.SGS_DATA;

const norm = (s) => String(s || '').replace(/·/g, '');
const baseName = (g) => String((g && g.name) || '').replace(/^(界|神|SP|谋)[·.]?/, '');
const label = (g) => D.generalLabel(g);
const hasLordSkill = (g) => !!(g && (g.skills || []).some((s) => D.SKILLS[s] && D.SKILLS[s].lord));
const namesOf = (g) => [g.name, label(g), baseName(g)].concat([norm(g.name), norm(label(g)), norm(baseName(g))]);
const inList = (g, list) => namesOf(g).some((n) => list.indexOf(n) >= 0);
const SINGLES = (D.DUAL_BAN && D.DUAL_BAN.singles) || [];
const MODE_SINGLES = (D.DUAL_BAN && D.DUAL_BAN.modeSingles) || [];
const FORBIDDEN = (D.DUAL_BAN && D.DUAL_BAN.forbidden) || [];
const MODE_FORBIDDEN = (D.DUAL_BAN && D.DUAL_BAN.modeForbidden) || [];
const GOD_FORBIDDEN = D.DUAL_GOD_FORBIDDEN || [];
const GOD_FORBIDDEN_LABELS = GOD_FORBIDDEN.concat(GOD_FORBIDDEN.map((n) => '神·' + n));

const CONFIGS = [
  { id: 'default', name: '默认包（标准/风/火/林/山）', packs: ['标准', '风', '火', '林', '山'], god: false },
  { id: 'extras', name: '默认包 + 变体扩展', packs: ['标准', '风', '火', '林', '山', 'extras'], god: false },
  { id: 'god', name: '默认包 + 神将副将', packs: ['标准', '风', '火', '林', '山', '神'], god: true },
  { id: 'extras_god', name: '默认包 + 变体扩展 + 神将副将', packs: ['标准', '风', '火', '林', '山', 'extras', '神'], god: true },
];

function poolFor(mode, cfg, dual) {
  let pool = D.GENERALS.filter((g) => cfg.packs.indexOf(g.pack) >= 0);
  if (mode === '1v1') {
    const classic = pool.filter((g) => D.DUEL_POOL.indexOf(g.name) >= 0);
    if (classic.length >= 8) pool = classic;
  }
  if (!dual) return pool; // 单将不受双将禁表约束
  const identity = mode === '5p' || mode === '8p';
  const teamMode = mode === '1v1' || mode === '2v2' || mode === '3v3';
  return pool.filter((g) => {
    if (inList(g, SINGLES)) return false;
    if (teamMode && inList(g, MODE_SINGLES)) return false;
    if (g.pack === '神') {
      if (!identity || !cfg.god) return false;
      if (inList(g, GOD_FORBIDDEN) || inList(g, GOD_FORBIDDEN_LABELS)) return false;
    }
    return true;
  });
}

function forbiddenPair(a, b, mode) {
  const A = baseName(a), B = baseName(b);
  if (A === B) return true;
  if ((mode === '1v1' || mode === '2v2' || mode === '3v3') &&
    MODE_FORBIDDEN.some(([x, y]) => (x === A && y === B) || (x === B && y === A))) return true;
  return FORBIDDEN.some(([x, y]) => (x === A && y === B) || (x === B && y === A));
}

function dualMax(mode, cfg) {
  const pool = poolFor(mode, cfg, true);
  const identity = mode === '5p' || mode === '8p';
  const teamMode = mode === '1v1' || mode === '2v2' || mode === '3v3';
  const pairs = [];
  if (identity) {
    const lordPool = pool.filter(hasLordSkill);
    // 主公第一步候选 = 主公技武将 ∪ 2 名随机非主公（跨种子可覆盖全部非主公）
    const mainPool = pool.filter((g) => g.pack !== '神');
    const subPool = pool.filter((g) => !hasLordSkill(g));
    for (const a of mainPool) {
      for (const b of subPool) {
        if (forbiddenPair(a, b, mode)) continue;
        const hp = Math.max(1, a.hp + b.hp - 3) + 1;
        pairs.push({ main: a, sub: b, hp });
      }
    }
    // 非主公：任意合法双将（主将不能是神将）
    const anyMain = pool.filter((g) => g.pack !== '神');
    for (const a of anyMain) {
      for (const b of pool) {
        if (forbiddenPair(a, b, mode)) continue;
        const hp = Math.max(1, a.hp + b.hp - 3);
        pairs.push({ main: a, sub: b, hp, nonLord: true });
      }
    }
  } else if (teamMode) {
    for (const a of pool) {
      for (const b of pool) {
        if (forbiddenPair(a, b, mode)) continue;
        pairs.push({ main: a, sub: b, hp: (a.hp <= 3 && b.hp <= 3) ? 3 : 4 });
      }
    }
  }
  const max = pairs.reduce((m, p) => (p.hp > m.hp ? p : m), { hp: 0 });
  const lordMax = identity ? pairs.filter((p) => !p.nonLord).reduce((m, p) => (p.hp > m.hp ? p : m), { hp: 0 }) : null;
  const nonLordMax = identity ? pairs.filter((p) => p.nonLord).reduce((m, p) => (p.hp > m.hp ? p : m), { hp: 0 }) : null;
  return { pool: pool.length, pairs: pairs.length, max, lordMax, nonLordMax };
}

function singleMax(mode, cfg) {
  const pool = poolFor(mode, cfg, false);
  const bonus = (mode === '5p' || mode === '8p') ? 1 : 0; // 主公 +1（身份局）
  const ddzBonus = mode === 'ddz' ? 2 : 0;               // 斗地主地主
  const maxPool = pool.reduce((m, g) => (g.hp > m.hp ? g : m), { hp: 0 });
  return { pool: pool.length, max: { general: maxPool, hp: maxPool.hp + bonus + ddzBonus } };
}

const MODES = [
  { id: '5p', name: '5p 身份（非主公 / 主公）' },
  { id: '8p', name: '8p 身份（非主公 / 主公）' },
  { id: '1v1', name: '1v1' },
  { id: '2v2', name: '2v2' },
  { id: '3v3', name: '3v3' },
  { id: 'ddz', name: '斗地主（地主 / 农民）' },
];

const rows = [];
const detail = {};
for (const mode of MODES) {
  for (const cfg of CONFIGS) {
    const single = singleMax(mode.id, cfg);
    const dual = (mode.id === 'ddz') ? null : dualMax(mode.id, cfg);
    const gm = (m) => (m && m.general ? label(m.general) + '(' + m.general.hp + ')' : '—');
    const pm = (p) => (p && p.main ? label(p.main) + '(' + p.main.hp + ') + ' + label(p.sub) + '(' + p.sub.hp + ')' : '—');
    const row = {
      mode: mode.id, config: cfg.id,
      singlePool: single.pool,
      singleMax: single.max.hp, singleMaxGeneral: gm(single.max),
      dualPool: dual ? dual.pool : null,
      dualPairs: dual ? dual.pairs : null,
      dualMax: dual ? dual.max.hp : null,
      dualMaxPair: dual ? pm(dual.max) : '（地主第二将不改体力：第一武将 ' + single.max.hp + ' + 2）',
      lordDualMax: dual && dual.lordMax ? dual.lordMax.hp : null,
      lordDualPair: dual && dual.lordMax ? pm(dual.lordMax) : null,
      nonLordDualMax: dual && dual.nonLordMax ? dual.nonLordMax.hp : null,
      nonLordDualPair: dual && dual.nonLordMax ? pm(dual.nonLordMax) : null,
    };
    rows.push(row);
    detail[mode.id + '/' + cfg.id] = { row, dual };
  }
}

console.log('模式\t包配置\t单将上限\t单将最大武将\t双将上限\t双将最大组合\t主公双将上限\t非主公双将上限');
rows.forEach((r) => {
  console.log([r.mode, r.config, r.singleMax, r.singleMaxGeneral, r.dualMax == null ? '—' : r.dualMax, r.dualMaxPair,
    r.lordDualMax == null ? '—' : r.lordDualMax, r.nonLordDualMax == null ? '—' : r.nonLordDualMax].join('\t'));
});

// 专门确认：变体华雄（6 体力）是否就是禁表里的「界华雄」
const hx = D.GENERALS.filter((g) => g.name === '华雄');
console.log('\n华雄条目：' + hx.map((g) => `${g.id} ${label(g)} hp=${g.hp} pack=${g.pack} → 双将池${poolFor('5p', CONFIGS[1], true).some((x) => x.id === g.id) ? '保留' : '被禁'}`).join('；'));
console.log('DUAL_BAN.singles=' + JSON.stringify(SINGLES));

const outFile = (process.argv.find((a) => a.startsWith('--json=')) || '').split('=')[1];
if (outFile) {
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(path.resolve(outFile), JSON.stringify({ generated: new Date().toISOString(), rows, detail, watcher: hx.map((g) => ({ id: g.id, label: label(g), hp: g.hp, pack: g.pack })) }, null, 1));
  console.log('JSON ' + outFile);
}
