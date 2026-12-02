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
// D5b 候选数量：双将所有模式统一 5 选 2（2026-12-01 用户决定，撤回 5p/8p 的 6 选 2）
{
  for (const mode of ['1v1', '2v2', '3v3']) {
    const g = mk(mode);
    t('D5b ' + mode + ' 候选 5 张', g.players.every((p) => p.candidates.length === 5), g.players.map((p) => p.candidates.length).join(','));
  }
  const g5 = mk('5p');
  const lord5 = g5.players.find((p) => p.role === 'lord');
  const other = g5.players.find((p) => p.role !== 'lord');
  t('D5b 5p 非主公候选 5', other.candidates.length === 5, '非主公=' + other.candidates.length + ' 主公=' + lord5.candidates.length);
  const g8 = mk('8p');
  const other8 = g8.players.find((p) => p.role !== 'lord');
  t('D5b 8p 非主公候选 5', other8.candidates.length === 5, '非主公=' + other8.candidates.length);
}

// D5e 身份局双将候选：全局互不重复、按容量降档、菜单预览与实际一致（复核7 Z1）
{
  const DEFAULT = ['标准', '风', '火', '林', '山'];
  const cases = [
    ['5p', DEFAULT, 5, 10, '默认五包'],
    ['8p', DEFAULT, 5, 10, '默认五包'],
    ['5p', ['标准'], 4, 5, '只开标准包'],
    ['8p', ['标准'], 2, 5, '只开标准包'],
  ];
  const dupPersons = (g) => {
    const seen = new Map();
    const dup = [];
    for (const p of g.players) {
      for (const cand of (p.candidates || [])) {
        const k = g.dualBaseName(cand);
        const seat = seen.get(k);
        if (seat != null && seat !== p.seat) dup.push(k + ':' + seat + '=' + p.seat);
        else seen.set(k, p.seat);
      }
    }
    return dup;
  };
  for (const seed of [3, 7, 11]) {
    for (const [mode, packs, wantPer, wantLord, tag] of cases) {
      const g = new SGS.Game({ mode, dual: true, dualGod: false, humanSeat: 0, seed, packs: packs.slice(), onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      const lord = g.players.find((p) => p.role === 'lord');
      const others = g.players.filter((p) => p !== lord);
      const dup = dupPersons(g);
      t(`D5e ${tag} ${mode} seed=${seed} 所有候选互不重复`, dup.length === 0, dup.length ? dup.join(',') : '无重复');
      t(`D5e ${tag} ${mode} seed=${seed} 候选张数=${wantPer}`, g._draftPer === wantPer && others.every((p) => p.candidates.length === wantPer),
        'per=' + g._draftPer + ' others=' + others.map((p) => p.candidates.length).join(','));
      t(`D5e ${tag} ${mode} seed=${seed} 主公候选=${wantLord}`, lord.candidates.length === wantLord, 'lord=' + lord.candidates.length);
      t(`D5e ${tag} ${mode} seed=${seed} 菜单预览与实际一致`, g.previewDraftPer() === g._draftPer,
        'preview=' + g.previewDraftPer() + ' actual=' + g._draftPer);
      // 主公第二步：释放未选中的第一步候选后，副将候选仍与其他所有人（含主公主将）互不重复。
      const main = lord.candidates[0];
      g.releaseLordFirstStep(lord, main);
      const subs = g.lordSubCandidates(lord, main);
      const held = new Set([g.dualBaseName(main)]);
      for (const p of others) for (const cand of (p.candidates || [])) held.add(g.dualBaseName(cand));
      const subDup = subs.filter((x) => held.has(g.dualBaseName(x))).map((x) => g.dualBaseName(x));
      t(`D5e ${tag} ${mode} seed=${seed} 主公第二步候选=${wantPer} 且不与他人重复`,
        subs.length === wantPer && subDup.length === 0, 'subs=' + subs.length + ' dup=' + JSON.stringify(subDup));
    }
  }
  // 对照组：把旧算法（floor(pool/n)+1）加回去，并用旧「切片后从整池补足」分配，
  // 8p 标准包的候选必然跨玩家重复；主用例的去重断言必须能报错。
  {
    const g = new SGS.Game({ mode: '8p', dual: true, dualGod: false, humanSeat: 0, seed: 3, packs: ['标准'], onUpdate() {} });
    g.pause = async () => {};
    const oldPer = Math.min(5, Math.floor(g.draftPool().length / 8) + 1);
    g.draftPerFor = () => oldPer;
    g._draftLegacyAllocation = true;
    g.setup();
    const dup = dupPersons(g);
    t('D5e 对照组旧算法（8p 标准包 per=' + oldPer + '）必须产生跨玩家重复', dup.length > 0, dup.slice(0, 6).join(','));
  }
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
// D7 斗地主地主双将体力 = 第一武将体力 + 2（为平衡偏离官方固定 4），地契与手牌补偿保留
async function d7() {
  const g = new SGS.Game({ mode: 'ddz', humanSeat: 0, seed: 3, onUpdate() {} });
  g.pause = async () => {};
  g.setup();
  g.buildDeck();
  g.players.forEach((p, i) => {
    p.general = gen(i === 0 ? '刘备' : (i === 1 ? '张飞' : '黄盖'));
    p.secondGeneral = null;
    p.skills = (p.general.skills || []).slice();
    p.hand = [g.makeCard('sha', 'spade', 2), g.makeCard('sha', 'club', 3), g.makeCard('shan', 'heart', 4), g.makeCard('shan', 'diamond', 5)];
  });
  g.agents = [0, 1, 2].map((seat) => ({
    decide: async (req) => {
      if (req.type === 'chooseOption') return (seat === 0 && (req.options || []).some((o) => o.id === 'call')) ? 'call' : 'pass';
      if (req.type === 'chooseGeneral') {
        const idx = (req.candidates || []).findIndex((x) => x.name === '孙权');
        return { index: idx >= 0 ? idx : 0 };
      }
      return null;
    },
  }));
  await g.ddzAuction();
  const lord = g.players.find((p) => p.role === 'landlord');
  const base = gen('刘备').hp;
  t('D7 地主双将体力=第一将+2',
    !!lord && lord.maxHp === base + 2 && lord.hp === base + 2 && !!lord.secondGeneral && lord.secondGeneral.name === '孙权' &&
      !!lord.equips.armor && lord.equips.armor.name === 'diqi' && lord.ddzCompensation === 2,
    'maxHp=' + (lord && lord.maxHp) + '（应' + (base + 2) + '）第二将=' + (lord && lord.secondGeneral && lord.secondGeneral.name) +
      ' 地契=' + (lord && lord.equips.armor && lord.equips.armor.name) + ' 补偿=' + (lord && lord.ddzCompensation));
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

// D12 复核7 Z1：只开标准包、8p 双将，AI 整局 200 局；统计「同一局里出现相同武将」次数。
// 与 D8 不同：这里同时检查跨玩家候选并集，并真的把整局跑完（选将 + 牌局）。
async function d12() {
  const person = (g) => String((g && g.name) || '').replace(/^(界|神|SP|谋)[·.]?/, '');
  for (const mode of ['8p', '5p']) {
    let candDupGames = 0, pickDupGames = 0, badPairGames = 0, missingSecond = 0, badExample = '', over = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const g = new SGS.Game({ mode, dual: true, dualGod: false, humanSeat: -1, seed, packs: ['标准'], onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      const candSeen = new Set();
      let candDup = false;
      for (const p of g.players) {
        for (const c of (p.candidates || [])) {
          const k = person(c);
          if (candSeen.has(k)) { candDup = true; badExample = badExample || (mode + ' seed' + seed + ' 候选 ' + k); }
          candSeen.add(k);
        }
      }
      if (candDup) candDupGames++;
      for (const p of g.players) {
        const c = p.candidates || [];
        if (c.length < 2) continue;
        let ok = false;
        for (let i = 0; i < c.length && !ok; i++) for (let j = i + 1; j < c.length; j++) if (!g.dualForbidden(c[i], c[j])) { ok = true; break; }
        if (!ok) { badPairGames++; badExample = badExample || (mode + ' seed' + seed + ' 无合法配将'); }
      }
      g.agents = [];
      for (let i = 0; i < g.players.length; i++) g.agents.push(new SGS.AI(g, i, { speed: 0 }));
      await g.start();
      if (g.over) over++;
      const picked = new Set();
      let pickDup = false;
      for (const p of g.players) {
        if (p.general && !p.secondGeneral) { missingSecond++; badExample = badExample || (mode + ' seed' + seed + ' 缺副将'); }
        for (const gg of [p.general, p.secondGeneral]) {
          if (!gg) continue;
          const k = person(gg);
          if (picked.has(k)) { pickDup = true; badExample = badExample || (mode + ' seed' + seed + ' 阵容 ' + k); }
          picked.add(k);
        }
      }
      if (pickDup) pickDupGames++;
    }
    t('D12 只开标准包 ' + mode + ' 双将 200 局同局无相同武将',
      candDupGames === 0 && pickDupGames === 0 && badPairGames === 0 && missingSecond === 0 && over === 200,
      'candDupGames=' + candDupGames + ' pickDupGames=' + pickDupGames + ' badPairGames=' + badPairGames +
      ' missingSecond=' + missingSecond + ' over=' + over + '/200' + (badExample ? ' 例：' + badExample : ''));
  }
}

// D9 人类主公两步选将：请求契约、固定段、副将候选构成与全场人物唯一（5p/8p 各 150 局）
const D9_PACKS = ['标准', '风', '火', '林', '山'];
const personOf = (g) => String((g && g.name) || '').replace(/^(界|神|SP|谋)[·.]?/, '');
async function d9() {
  for (const mode of ['5p', '8p']) {
    let samples = 0, reqBad = '', candBad = '', dupBad = '', pickBad = '', swapBad = '', mainSwapBad = '';
    let subTotal = 0, fixedTotal = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const g = new SGS.Game({ mode, dual: true, dualGod: false, humanSeat: -1, seed, packs: D9_PACKS, onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      const lord = g.players.find((p) => p.role === 'lord');
      if (!lord) { reqBad = reqBad || (mode + ' seed' + seed + ' 无主公'); continue; }
      lord.isHuman = true;
      const per = g._draftPer;
      const fixed = lord.lordCandidatesFixed;
      const otherPer = g.players.find((p) => p !== lord).candidates.length;
      const reqs = [];
      let step1Ids = lord.candidates.map((x) => x.id).join(',');
      let step1Main = null;
      let subSwap = null, mainSwap = null;
      g.agents = [];
      g.agents[lord.seat] = {
        decide: async (req) => {
          if (req.type !== 'chooseGeneral') return null;
          reqs.push(req);
          if (req.dualStep === 'main') {
            // 第一步「换一批」后，引擎要按新候选解释 index（而不是 await 前的旧数组）
            const before = (req.candidates || []).map((x) => x.id).join(',');
            const sw = g.swapCandidates(lord);
            mainSwap = sw.ok
              ? { ok: true, changed: sw.candidates.map((x) => x.id).join(',') !== before, ids: sw.candidates.map((x) => x.id) }
              : { ok: false, reason: sw.reason };
            if (sw.ok) step1Ids = sw.candidates.map((x) => x.id).join(',');
            step1Main = (sw.ok ? sw.candidates : (req.candidates || []))[0] || null;
          }
          if (req.dualStep === 'sub') {
            // 第二步进行中：换一批必须被拒绝，且不能把动态副将候选写回第一步
            const before = (req.candidates || []).map((x) => x.id).join(',');
            const can = g.canSwapCandidates(lord);
            const sw = g.swapCandidates(lord);
            subSwap = { can: can.ok, sw: sw.ok, sameReq: (req.candidates || []).map((x) => x.id).join(',') === before,
              // 主将已选定：第一步其余候选按官方规则回池，第一步数组只保留已选主将，不能被副将候选覆盖
              sameStep1: lord.candidates.length === 1 && lord.candidates[0] === step1Main };
          }
          return { index: 0 };
        },
      };
      await g.draft();
      samples++;
      fixedTotal += fixed;
      if (reqs.length !== 2) { reqBad = reqBad || (mode + ' seed' + seed + ' 请求数=' + reqs.length); continue; }
      const [r1, r2] = reqs;
      if (r1.dualStep !== 'main' || r1.dualStepIndex !== 1 || r1.dualStepTotal !== 2 ||
          r1.reason !== '你是主公，请选择主将' || r1.dual !== true || r1.player !== lord) {
        reqBad = reqBad || (mode + ' seed' + seed + ' 第一步契约=' + JSON.stringify({ step: r1.dualStep, i: r1.dualStepIndex, t: r1.dualStepTotal, reason: r1.reason, dual: r1.dual }));
      }
      if (r2.dualStep !== 'sub' || r2.dualStepIndex !== 2 || r2.dualStepTotal !== 2 ||
          r2.reason !== '请选择副将' || r2.dual !== true || r2.player !== lord) {
        reqBad = reqBad || (mode + ' seed' + seed + ' 第二步契约=' + JSON.stringify({ step: r2.dualStep, i: r2.dualStepIndex, t: r2.dualStepTotal, reason: r2.reason, dual: r2.dual }));
      }
      const mainCands = r1.candidates || [];
      const subCands = r2.candidates || [];
      subTotal += subCands.length;
      // 第一步固定段：前 lordCandidatesFixed 张都带主公技
      const fixedOk = mainCands.length >= fixed && mainCands.slice(0, fixed).every((x) => g.hasLordSkill(x));
      if (!fixedOk) candBad = candBad || (mode + ' seed' + seed + ' 固定段=' + fixed + '/' + mainCands.length);
      // 第二步候选：全部非主公技、数量=其他角色候选数、与主将人物无重叠
      if (subCands.some((x) => g.hasLordSkill(x))) candBad = candBad || (mode + ' seed' + seed + ' 副将候选含主公武将');
      if (subCands.length !== per || subCands.length !== otherPer) candBad = candBad || (mode + ' seed' + seed + ' 副将候选数=' + subCands.length + '/' + per + '/' + otherPer);
      // 复核7 Z1：主公选定主将后，第一步未选中的候选按官方规则回池，可再次进入副将候选；
      // 这里只要求副将候选不含已选主将人物，且不与其他玩家候选重叠（后者由 D5e 的全局去重断言覆盖）。
      if (subCands.some((x) => personOf(x) === personOf(mainCands[0]))) candBad = candBad || (mode + ' seed' + seed + ' 副将候选含主将人物');
      // 第一步换一批后主将必须来自新候选（索引不按旧数组解释）
      if (!mainSwap || !mainSwap.ok || !mainSwap.changed || !lord.general || mainSwap.ids[0] !== lord.general.id) {
        mainSwapBad = mainSwapBad || (mode + ' seed' + seed + ' 第一步换批=' + JSON.stringify(mainSwap) +
          ' 落地=' + (lord.general && lord.general.id));
      }
      // 第二步进行中换一批被拒绝、第一步候选未被覆盖
      if (!subSwap || subSwap.can || subSwap.sw || !subSwap.sameReq || !subSwap.sameStep1 ||
          lord.candidates.length !== 1 || lord.candidates[0] !== step1Main) {
        swapBad = swapBad || (mode + ' seed' + seed + ' 第二步换批=' + JSON.stringify(subSwap));
      }
      // 两步都完成后：主/副正确落地，全场人物唯一
      if (lord.general !== mainCands[0] || lord.secondGeneral !== subCands[0]) pickBad = pickBad || (mode + ' seed' + seed + ' 主副落地不符');
      const seen = new Set();
      for (const p of g.players) {
        for (const x of [p.general, p.secondGeneral]) {
          if (!x) continue;
          const k = personOf(x);
          if (seen.has(k)) dupBad = dupBad || (mode + ' seed' + seed + ' 阵容人物重复=' + k);
          seen.add(k);
        }
      }
    }
    t('D9 ' + mode + ' 人类主公两步选将', samples === 150 && !reqBad && !candBad && !pickBad && !dupBad && !swapBad && !mainSwapBad,
      '样本=' + samples + ' 固定段均值=' + (fixedTotal / samples).toFixed(1) + ' 副将候选均值=' + (subTotal / samples).toFixed(1) +
      (reqBad ? ' 契约问题：' + reqBad : '') + (candBad ? ' 候选问题：' + candBad : '') +
      (pickBad ? ' 落地问题：' + pickBad : '') + (dupBad ? ' 重复问题：' + dupBad : '') +
      (swapBad ? ' 换批问题：' + swapBad : '') + (mainSwapBad ? ' 第一步换批问题：' + mainSwapBad : ''));
  }
}

// D10 AI 主公两步选将：第一步候选固定段、第二步动态候选、AI 主将选择与全场人物唯一（5p/8p 各 150 局）
async function d10() {
  for (const mode of ['5p', '8p']) {
    let samples = 0, bad = '';
    let mainLord = 0, mainExtra = 0, subTotal = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const g = new SGS.Game({ mode, dual: true, dualGod: false, humanSeat: -1, seed, packs: D9_PACKS, onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      const lord = g.players.find((p) => p.role === 'lord');
      if (!lord) { bad = bad || (mode + ' seed' + seed + ' 无主公'); continue; }
      const per = g._draftPer;
      const fixed = lord.lordCandidatesFixed;
      const otherPer = g.players.find((p) => p !== lord).candidates.length;
      const step1 = lord.candidates.slice();
      const seen = [];
      const orig = g.lordSubCandidates.bind(g);
      g.lordSubCandidates = (l, main) => {
        const subs = orig(l, main);
        seen.push({ main: main, subs: subs.slice() });
        return subs;
      };
      await g.draft();
      samples++;
      // 第一步固定段带主公技
      if (step1.length < fixed || step1.slice(0, fixed).some((x) => !g.hasLordSkill(x))) {
        bad = bad || (mode + ' seed' + seed + ' 固定段=' + fixed + '/' + step1.length);
      }
      if (seen.length !== 1) { bad = bad || (mode + ' seed' + seed + ' lordSubCandidates 调用=' + seen.length); continue; }
      const { main, subs } = seen[0];
      subTotal += subs.length;
      if (!main || !step1.includes(main)) bad = bad || (mode + ' seed' + seed + ' 主将不在第一步候选');
      if (main && main.pack === '神') bad = bad || (mode + ' seed' + seed + ' 神将作主将=' + main.name);
      if (main && !g.hasLordSkill(main)) mainExtra++;
      if (main && g.hasLordSkill(main)) mainLord++;
      if (lord.general !== main) bad = bad || (mode + ' seed' + seed + ' 主将未落地');
      if (!lord.secondGeneral || subs.indexOf(lord.secondGeneral) < 0) bad = bad || (mode + ' seed' + seed + ' 副将未落地');
      if (subs.length !== per || subs.length !== otherPer) bad = bad || (mode + ' seed' + seed + ' 副将候选数=' + subs.length + '/' + per + '/' + otherPer);
      if (subs.some((x) => g.hasLordSkill(x))) bad = bad || (mode + ' seed' + seed + ' 副将候选含主公武将');
      if (subs.some((x) => personOf(x) === personOf(main))) bad = bad || (mode + ' seed' + seed + ' 副将含主将人物');
      if (subs.some((x) => g.dualForbidden(main, x))) bad = bad || (mode + ' seed' + seed + ' 副将含与主将禁配');
      const seenP = new Set();
      for (const p of g.players) {
        for (const x of [p.general, p.secondGeneral]) {
          if (!x) continue;
          const k = personOf(x);
          if (seenP.has(k)) bad = bad || (mode + ' seed' + seed + ' 阵容人物重复=' + k);
          seenP.add(k);
        }
      }
    }
    t('D10 ' + mode + ' AI 主公两步选将', samples === 150 && !bad,
      '样本=' + samples + ' 主将带主公技=' + mainLord + ' 主将取随机陪选=' + mainExtra + ' 副将候选均值=' + (subTotal / samples).toFixed(1) +
      (bad ? ' 问题：' + bad : ''));
  }
}

// D11 斗地主地主起始手牌补偿：两名武将中每有一张基础体力上限 4 的武将牌，起始手牌 +1
async function d11() {
  const run = async ({ first, second, poolEmpty, expectComp }) => {
    const g = new SGS.Game({ mode: 'ddz', seed: 11, humanSeat: -1, onUpdate() {} });
    g.pause = async () => {};
    g.setup();
    g.buildDeck();
    const gens = [gen(first), gen('张飞'), gen('黄盖')];
    g.players.forEach((p, i) => {
      p.general = gens[i];
      p.secondGeneral = null;
      p.skills = (gens[i].skills || []).slice();
      p.hand = [g.makeCard('sha', 'spade', 2), g.makeCard('sha', 'club', 3), g.makeCard('shan', 'heart', 4), g.makeCard('shan', 'diamond', 5)];
    });
    const decide = async (p, req) => {
      if (req.type === 'chooseOption') {
        const call = (req.options || []).some((o) => o.id === 'call');
        return p.seat === 0 && call ? 'call' : 'pass';
      }
      if (req.type === 'chooseGeneral') {
        if (!second) return { index: 0 };
        const idx = (req.candidates || []).findIndex((x) => x.name === second);
        return { index: idx >= 0 ? idx : 0 };
      }
      return null;
    };
    g.agents = [0, 1, 2].map((seat) => ({ decide: (req) => decide(g.players[seat], req) }));
    if (poolEmpty) g.availableGenerals = () => [];
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    return { g, lord, expectComp };
  };
  // 4+4 → +2；4+3 → +1；3+3 → 0；4+池空 → +1
  for (const c of [
    { first: '刘备', second: '许褚', expectComp: 2 },
    { first: '刘备', second: '郭嘉', expectComp: 1 },
    { first: '甄姬', second: '郭嘉', expectComp: 0 },
    { first: '刘备', second: null, poolEmpty: true, expectComp: 1 },
  ]) {
    const { lord } = await run(c);
    const hand = lord ? lord.hand.length : -1;
    const comp = lord ? lord.ddzCompensation : -1;
    const wantHand = 4 + 2 + c.expectComp;
    const wantHp = gen(c.first).hp + 2;
    t('D11 地主手牌补偿 ' + c.first + '+' + (c.second || '池空') , !!lord && comp === c.expectComp && hand === wantHand && lord.maxHp === wantHp,
      'comp=' + comp + '（应' + c.expectComp + '）起手=' + hand + '（应' + wantHand + '）maxHp=' + (lord && lord.maxHp) + '（应' + wantHp + '）' +
      ' second=' + (lord && lord.secondGeneral && lord.secondGeneral.name));
  }
}

(async () => {
  await d7();
  await d8();
  await d12();
  await d9();
  await d10();
  await d11();
  console.log('\nSUMMARY pass=' + pass + ' fail=' + fail + ' total=' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
