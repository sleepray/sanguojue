#!/usr/bin/env node
/* 电脑出牌行为用例：摆好局面，直接问 AI 会怎么选。node tools/audit_ai.js [--ai=旧版ai.js] */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills']) require(path.join(base, f + '.js'));
const m = process.argv.map((a) => /^--ai=(.*)$/.exec(a)).find(Boolean);
require(m ? path.resolve(m[1]) : path.join(base, 'ai.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
let pass = 0; const fails = [];
const t = (id, name, ok, info) => { if (ok) pass++; else fails.push(id); console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name}${info ? ' :: ' + info : ''}`); };

// 5p 局面：座位 0 主公；roles 可改；所有人清空手牌、技能，等待布置
function setup(names, roles, mode = '5p') {
  const g = new SGS.Game({ mode, seed: 7, cardPack: 'full', humanSeat: -1, onUpdate() {} });
  g.setupPlayers ? g.setupPlayers() : g.setup();
  g.players.forEach((p, i) => {
    const gen = D.GENERALS.find((x) => x.name === (names[i] || '曹仁') && x.id < 100);
    p.general = gen; p.id = gen.id; p.kingdom = gen.kingdom; p.gender = gen.gender; p.skills = gen.skills.slice();
    p.role = roles[i]; p.revealed = p.role === 'lord'; p.maxHp = gen.hp + (p.role === 'lord' ? 1 : 0); p.hp = p.maxHp;
    p.hand = []; p.equips = { weapon: null, armor: null, offhorse: null, defhorse: null, treasure: null }; p.judges = []; p.flags = {}; p.marks = {}; p.skip = {}; p.alive = true;
  });
  g.lordSeat = roles.indexOf('lord'); g.currentSeat = 0; g.phase = 'play'; g.turnCount = 6;
  g.buildDeck(); // 要有正常牌堆：困难档会推演后几回合，空牌堆里【无中生有】确实不值得用
  return g;
}
const mk = (g, name, suit, rank) => g.makeCard(name, suit, rank);
const ai = (g, seat) => new SGS.AI(g, seat, { speed: 0, level: 'hard' });
const play = (g, seat) => { const p = g.players[seat]; g.currentSeat = seat; return ai(g, seat).decide({ type: 'play', player: p, actions: g.buildPlayActions(p) }); };
const R5 = ['lord', 'rebel', 'loyalist', 'renegade', 'rebel'];

(async () => {
  {
    const g = setup(['曹操'], R5); const p = g.players[1];
    const sha = mk(g, 'sha', 'spade', 7), wz = mk(g, 'wuzhong', 'heart', 7);
    p.hand = [sha, wz];
    const r = await play(g, 1);
    t('AI1', '先用【无中生有】再出【杀】', r.as === 'wuzhong', r.as);
  }
  {
    const g = setup(['曹操'], R5); const p = g.players[1];
    p.hand = [mk(g, 'sha', 'spade', 7), mk(g, 'guohe', 'spade', 3)];
    g.players[0].hand = [mk(g, 'shan', 'heart', 2)];
    const r = await play(g, 1);
    t('AI2', '先拆掉目标的手牌再出【杀】', r.as === 'guohe', r.as);
  }
  {
    const g = setup(['曹操', '关羽'], R5); const p = g.players[1];
    p.hp = 1; p.hand = [mk(g, 'tao', 'heart', 3)];
    const r = await play(g, 1);
    t('AI3', '关羽残血不把【桃】当【杀】', !(r.as === 'sha'), r.as || r.kind);
  }
  {
    const g = setup(['曹操', '曹仁', '曹仁'], R5); const p = g.players[2];
    const c = mk(g, 'sha', 'spade', 7); p.hand = [c];
    const r = await ai(g, 2).decide({ type: 'response', player: p, need: 'sha', options: [{ cardId: c.id, as: 'sha' }], reason: '【决斗】：对 主公 打出【杀】', opponent: 0 });
    t('AI4', '忠臣在主公的【决斗】里不还手', r == null, JSON.stringify(r));
    const r2 = await ai(g, 1).decide({ type: 'response', player: g.players[1], need: 'sha', options: [], reason: '【决斗】：对 主公 打出【杀】', opponent: 0 });
    t('AI5', '没有【杀】时决斗响应为空', r2 == null);
  }
  {
    const g = setup(['曹操', '张郃'], R5); const p = g.players[1];
    p.hand = [mk(g, 'sha', 'spade', 7), mk(g, 'shan', 'heart', 2)];
    const ask = (ph) => ai(g, 1).decide({ type: 'chooseOption', player: p, options: [{ id: 'yes' }, { id: 'no' }], reason: `【巧变】：是否弃置一张手牌，跳过${ph}阶段？` });
    const a = await ask('判定');
    p.judges = [mk(g, 'bingliang', 'club', 4)];
    const b = await ask('判定');
    t('AI6', '张郃没有判定牌时不白弃牌，有【兵粮寸断】时才跳过', a === 'no' && b === 'yes', `${a}/${b}`);
  }
  {
    const g = setup(['诸葛亮'], R5); const p = g.players[0];
    g.phase = 'start'; g.currentSeat = 0;
    p.judges = [mk(g, 'lebu', 'spade', 6)];
    const heart = mk(g, 'shan', 'heart', 2);
    const cards = [mk(g, 'wuzhong', 'spade', 7), mk(g, 'tao', 'diamond', 12), heart, mk(g, 'sha', 'club', 3)];
    const r = await ai(g, 0).decide({ type: 'arrange', player: p, cards });
    t('AI7', '观星把红桃放到最上面躲【乐不思蜀】', r.top[0] === heart || r.top[0] === heart.id, r.top.map((c) => c.name || c).join());
  }
  {
    const g = setup(['曹操', '司马懿', '曹仁'], R5); const p = g.players[2];
    p.skills = ['fankui'];
    const q = (o) => ai(g, 2).decide({ type: 'chooseOption', player: p, options: [{ id: 'yes' }, { id: 'no' }], reason: '是否发动【反馈】？', otherSeat: o });
    g.players[1].revealed = true;
    t('AI8', '反馈不拿主公的牌，拿反贼的牌', (await q(0)) === 'no' && (await q(1)) === 'yes');
  }
  {
    // 5p 主公：两名反贼和内奸都已对主公表态 → 剩下那名没表态的按排除法是忠臣
    const g = setup(['曹操'], R5); const a = ai(g, 0);
    a.ensureStyle(); a.scanPublicEvents();
    for (const s of [1, 3, 4]) a.noteInference(s, -4);
    t('AI9', '排除法认出忠臣', a.relation(g.players[2]) === 'friend', a.relation(g.players[2]));
    const b = ai(g, 0); b.ensureStyle(); b.scanPublicEvents();
    t('AI10', '没有公开证据时不判断身份', b.relation(g.players[1]) === 'neutral' && b.relation(g.players[2]) === 'neutral');
  }
  {
    const g = setup(['曹操', '曹仁'], R5); const p = g.players[1];
    const w = mk(g, 'wuxie', 'spade', 11); p.hand = [w];
    const q = (name, seat) => ai(g, 1).decide({ type: 'response', player: p, need: 'wuxie', options: [{ cardId: w.id, as: 'wuxie' }], card: { name }, targetSeat: seat, sourceSeat: 0, negated: false, reason: '' });
    t('AI11', '唯一的【无懈】不挡【五谷丰登】，但挡自己的【乐不思蜀】', (await q('wugu', 0)) == null && !!(await q('lebu', 1)));
  }
  {
    // 主公 1 血、没有手牌：先放【断粮】会把能斩杀的【杀】当成本用掉
    const g = setup(['曹操', '徐晃'], R5); const p = g.players[1];
    g.players[0].hp = 1; p.hand = [mk(g, 'sha', 'club', 10), mk(g, 'shan', 'heart', 8)];
    const r = await play(g, 1);
    t('AI12', '能斩主公时先出【杀】，不把它当【兵粮寸断】用掉', r.as === 'sha' && r.targets[0] === 0, (r.as || r.kind) + '→' + r.targets);
  }
  console.log(`SUMMARY pass=${pass} fail=${fails.length} total=${pass + fails.length}${fails.length ? ' FAILED: ' + fails.join() : ''}`);
  process.exit(fails.length ? 1 : 0);
})();
