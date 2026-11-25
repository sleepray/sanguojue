#!/usr/bin/env node
/* focus_manifest.js — 从 js/data.js 生成分屏立绘焦点计算用的武将清单。
 *
 * 用法:
 *   node tools/focus_manifest.js [--out /tmp/generals_manifest.json]
 *
 * 输出: [{"id":1,"name":"刘备","file":"assets/seat/001.png"}, ...]（按 id 升序）
 *
 * 说明: GENERALS 已包含 EXTRA_GENERALS 与 GOD_GENERALS（data.js 里 push 进去），
 *       这里再显式合并一次并按 id 去重，NEW_DUEL_GENERALS 是独立数组需要单独加。
 *       seat 图缺失时回退 assets/big/{id}.png。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
require(path.join(ROOT, 'js/data.js'));
const D = globalThis.SGS_DATA;

const args = process.argv.slice(2);
let outPath = '/tmp/generals_manifest.json';
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) outPath = args[++i];
}

const seatDir = path.join(ROOT, 'assets/seat');
const bigDir = path.join(ROOT, 'assets/big');
const has = (dir, id) => fs.existsSync(path.join(dir, String(id).padStart(3, '0') + '.png'));

const seen = new Set();
const list = [];
for (const arr of [D.GENERALS, D.EXTRA_GENERALS, D.GOD_GENERALS, D.NEW_DUEL_GENERALS]) {
  for (const g of arr) {
    if (seen.has(g.id)) continue;
    seen.add(g.id);
    const seat = `assets/seat/${String(g.id).padStart(3, '0')}.png`;
    const big = `assets/big/${String(g.id).padStart(3, '0')}.png`;
    list.push({ id: g.id, name: g.name, file: has(seatDir, g.id) ? seat : big });
  }
}
list.sort((a, b) => a.id - b.id);
fs.writeFileSync(outPath, JSON.stringify(list, null, 1) + '\n');
console.error(`manifest: ${list.length} generals -> ${outPath}`);
