#!/usr/bin/env node
/* 双将（1.1.0）引擎回归：体力、技能合并、禁用、神将、存档 */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
let pass = 0, fail = 0;
const t = (name, cond, detail) => { if (cond) { pass++; console.log('PASS ' + name + ' :: ' + (detail || '')); } else { fail++; console.log('FAIL ' + name + ' :: ' + (detail || '')); } };
const gen = (name) => D.GENERALS.find((g) => g.name === name);
function mk(mode, opt = {}) {
  const g = new SGS.Game({ mode, dual: true, dualGod: !!opt.dualGod, humanSeat: 0, seed: opt.seed || 7, packs: opt.packs || ['标准','风','火','林','山','神'], onUpdate() {} });
  g.pause = async () => {};
  g.setup();
  return g;
}
function initPair(mode, aName, bName, opt = {}) {
  const g = mk(mode, opt);
  const p = g.players[0];
  const a = gen(aName), b = gen(bName);
  g.initGeneral(p, a, b);
  return { g, p, a, b };
}

// D1 体力公式
{
  for (const [a, b, hp] of [['刘备','孙权',5],['刘备','甄姬',4],['甄姬','陆逊',3]]) {
    const { p } = initPair('8p', a, b, { dualGod: true });
    t('D1 8p 体力 ' + a + '+' + b, p.maxHp === hp, 'maxHp=' + p.maxHp + '（应' + hp + '）');
  }
  {
    const g = mk('8p', { dualGod: true });
    const p = g.players[0];
    const godLv = D.GENERALS.find((x) => x.id === 206);
    g.initGeneral(p, gen('关羽'), godLv);
    t('D1 8p 体力 关羽+神吕布', p.maxHp === 6, 'maxHp=' + p.maxHp + '（应6）');
  }
  {
    const g = mk('5p');
    const p = g.players[0];
    p.role = 'lord';
    g.initGeneral(p, gen('刘备'), gen('甄姬'));
    t('D1 主公 +1', p.maxHp === 5, 'maxHp=' + p.maxHp + '（应5）');
  }
}
// D2 单挑/2v2/3v3 固定 4，3+3=3
{
  for (const [a,b,hp] of [['刘备','孙权',4],['刘备','甄姬',4],['甄姬','陆逊',3]]) {
    const { p } = initPair('1v1', a, b);
    t('D2 1v1 体力 ' + a + '+' + b, p.maxHp === hp, 'maxHp=' + p.maxHp + '（应' + hp + '）');
  }
}
// D3 势力/性别随主将
{
  const { p } = initPair('8p', '甄姬', '刘备');
  t('D3 势力/性别随主将', p.kingdom === '魏' && p.gender === 'female', p.kingdom + '/' + p.gender);
}
// D4 技能合并 + 同名去重 + 副将主公技不生效
{
  const { p } = initPair('8p', '刘备', '孙权');
  t('D4 技能合并', p.skills.includes('rende') && p.skills.includes('zhiheng'), p.skills.join(','));
  const { p: p2 } = initPair('8p', '甄姬', '界甄姬');
  const luoshen = p2.skills.filter((id) => D.SKILLS[id] && D.SKILLS[id].name === '洛神');
  t('D4 同名只留主将版本', luoshen.length === 1 && luoshen[0] === 'luoshen', luoshen.join(','));
  const { p: p3 } = initPair('1v1', '孙策', '孙坚');
  t('D4 单挑无主公技', !p3.skills.includes('zhiba'), p3.skills.join(','));
  const { p: p4 } = initPair('8p', '刘备', '孙权');
  t('D4 副将主公技标记', (p4.dualInactiveSkills || []).some((x) => x.name === '救援'), JSON.stringify(p4.dualInactiveSkills));
}
// D5 禁配 / 同人物 / 神将
{
  const g = mk('8p', { dualGod: true });
  const jieLiu = D.GENERALS.find((x) => x.name === '刘备' && x.id !== gen('刘备').id);
  t('D5 同人物不同版本禁配', !!jieLiu && g.dualForbidden(gen('刘备'), jieLiu), '刘备/界刘备');
  t('D5 刘备+陆逊禁配', g.dualForbidden(gen('刘备'), gen('陆逊')), '刘备/陆逊');
  t('D5 黄盖+孙权禁配', g.dualForbidden(gen('黄盖'), gen('孙权')), '黄盖/孙权');
  t('D5 合法组合', !g.dualForbidden(gen('关羽'), gen('张飞')), '关羽/张飞');
  const pool = g.dualFilterPool(D.GENERALS);
  t('D5 单禁不出现在池', !pool.some((x) => ['董卓','周泰','左慈','界华雄'].includes(x.name)), '');
  t('D5 神将默认排除', mk('8p').dualFilterPool(D.GENERALS).every((x) => x.pack !== '神'), '');
  const godPool = mk('8p', { dualGod: true }).dualFilterPool(D.GENERALS);
  t('D5 神将开关含神', godPool.some((x) => x.pack === '神'), '神数=' + godPool.filter((x) => x.pack === '神').length);
  t('D5 神曹操单禁', !godPool.some((x) => x.name === '曹操' && x.pack === '神'), '');
  const pool1 = mk('1v1').dualFilterPool(D.GENERALS);
  t('D5 单挑禁于吉/吕蒙/神', !pool1.some((x) => ['于吉','吕蒙'].includes(x.name) || x.pack === '神'), '');
}
// D5b 候选数量：单挑/2v2/3v3 3 张，身份局其他角色 +1
{
  for (const mode of ['1v1', '2v2', '3v3']) {
    const g = mk(mode);
    t('D5b ' + mode + ' 候选 3 张', g.players.every((p) => p.candidates.length === 3), g.players.map((p) => p.candidates.length).join(','));
  }
  const g5 = mk('5p');
  const lord5 = g5.players.find((p) => p.role === 'lord');
  const other = g5.players.find((p) => p.role !== 'lord');
  t('D5b 5p 非主公候选 +1', other.candidates.length >= 4, '非主公=' + other.candidates.length + ' 主公=' + lord5.candidates.length);
}
// D5c 快照恢复副将
{
  const { g, p } = initPair('8p', '刘备', '陆逊');
  const snap = g.snapshot();
  const g2 = new SGS.Game({ mode: '8p', dual: true, humanSeat: 0, seed: 1, onUpdate() {} });
  g2.restore(JSON.parse(JSON.stringify(snap)));
  const q = g2.players.find((x) => x.seat === p.seat);
  t('D5c 读档保留副将', !!(q.secondGeneral && q.secondGeneral.name === '陆逊') && q.maxHp === p.maxHp,
    JSON.stringify({ g2: q.secondGeneral && q.secondGeneral.name, hp: q.maxHp }));
}
// D5d 6 技能合并与界华雄单禁
{
  const g = mk('8p', { dualGod: true });
  const p = g.players[0];
  g.initGeneral(p, D.GENERALS.find((x) => x.id === 206), gen('黄月英'));
  const names = p.skills.map((id) => D.SKILLS[id] && D.SKILLS[id].name);
  t('D5d 双将 6 技能', p.skills.length >= 6, p.skills.length + ':' + names.join(','));
  const pool = mk('8p').dualFilterPool(D.GENERALS);
  const hua = pool.filter((x) => x.name === '华雄' && String(D.generalLabel(x)).replace(/·/g, '') === '界华雄');
  t('D5d 界华雄单禁', hua.length === 0, hua.length ? '仍在池：' + D.generalLabel(hua[0]) : '池中无界华雄');
}

// D6 存档保留副将
{
  const { g, p } = initPair('8p', '刘备', '陆逊');
  const snap = g.snapshot();
  const raw = JSON.parse(JSON.stringify(snap));
  const q = raw.players.find((x) => x.seat === p.seat);
  t('D6 快照含副将', !!(q.secondGeneral && q.secondGeneral.name === '陆逊') && q.maxHp === p.maxHp, JSON.stringify({ g2: q.secondGeneral && q.secondGeneral.name, hp: q.maxHp }));
}
// D7 斗地主地主双将体力 4
{
  const g = new SGS.Game({ mode: 'ddz', humanSeat: 0, seed: 3, onUpdate() {} });
  g.pause = async () => {};
  g.setup();
  const p = g.players[0];
  p.role = 'landlord';
  g.initGeneral(p, gen('刘备'), gen('孙权'));
  t('D7 地主双将体力 4', p.maxHp === 4, 'maxHp=' + p.maxHp);
}
// D8 全场同一人物只能出现一次（标准/界/SP/神按人物名合并），5 模式 × 200 次开局
// 覆盖双将与单将：候选列表内不重复、最终阵容跨玩家不重复。
async function d8() {
  const person = (g) => String((g && g.name) || '').replace(/^(界|神|SP|谋)[·.]?/, '');
  const packs = ['标准', '风', '火', '林', '山', '神', 'extras'];
  const runMode = async (mode, dual) => {
    let badCand = 0, badPick = 0, badExample = '';
    for (let seed = 1; seed <= 200; seed++) {
      const g = new SGS.Game({ mode, dual, dualGod: false, humanSeat: -1, seed, packs, onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      for (const p of g.players) {
        const seen = new Set();
        for (const c of (p.candidates || [])) {
          const k = person(c);
          if (seen.has(k)) { badCand++; badExample = badExample || (mode + ' seed' + seed + ' 候选 ' + k); }
          seen.add(k);
        }
      }
      await g.draft();
      const seen = new Set();
      for (const p of g.players) {
        for (const gg of [p.general, p.secondGeneral]) {
          if (!gg) continue;
          const k = person(gg);
          if (seen.has(k)) { badPick++; badExample = badExample || (mode + ' seed' + seed + ' 阵容 ' + k); }
          seen.add(k);
        }
      }
    }
    t('D8 ' + mode + (dual ? ' 双将' : ' 单将') + ' 200 局无重复人物',
      badCand === 0 && badPick === 0,
      'candDup=' + badCand + ' pickDup=' + badPick + (badExample ? ' 例：' + badExample : ''));
  };
  for (const mode of ['5p', '8p', '2v2', '3v3', '1v1']) await runMode(mode, true);
  for (const mode of ['5p', '8p', '2v2', '3v3', '1v1']) await runMode(mode, false);

  // D8b 主公选刘备后：其他角色候选与最终阵容都不得再出现刘备（标准/界/神任一版本）
  let found = 0, bad = '', checked = 0;
  for (let seed = 1; seed <= 120 && found < 20; seed++) {
    const g = new SGS.Game({ mode: '5p', dual: true, dualGod: true, humanSeat: -1, seed, packs, onUpdate() {} });
    g.pause = async () => {};
    g.setup();
    const lord = g.players.find((p) => p.role === 'lord');
    if (!lord || !(lord.candidates || []).some((c) => person(c) === '刘备')) continue;
    const liu = lord.candidates.find((c) => person(c) === '刘备');
    const mate = lord.candidates.find((c) => person(c) !== '刘备' && !g.dualForbidden(liu, c));
    if (!mate) continue;
    found++;
    g.initGeneral(lord, liu, mate);
    g.syncCandidatesAfterPick(lord);
    for (const p of g.players) {
      if (p === lord) continue;
      checked++;
      if ((p.candidates || []).some((c) => person(c) === '刘备')) bad = 'seed' + seed + ' 候选仍有刘备';
      if (person(p.general) === '刘备' || person(p.secondGeneral) === '刘备') bad = 'seed' + seed + ' 阵容仍有刘备';
    }
  }
  t('D8b 主公刘备后其他角色候选/阵容无刘备', found >= 20 && !bad,
    '样本=' + found + ' 检查角色=' + checked + (bad ? ' ' + bad : ' 无刘备'));
}

d8().then(() => {
  console.log('\nSUMMARY pass=' + pass + ' fail=' + fail + ' total=' + (pass + fail));
  process.exit(fail ? 1 : 0);
}).catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
