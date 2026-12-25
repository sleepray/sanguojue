#!/usr/bin/env node
/* 双将（1.1.0）引擎回归：体力、技能合并、禁用、神将、存档 */
'use strict';
const path = require('path');
const fs = require('fs');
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
  // 复核10 U1：身份局 setup() 只发主公候选，其他人等主公选完才发。
  for (const mode of ['5p', '8p']) {
    const g = mk(mode);
    const lord = g.players.find((p) => p.role === 'lord');
    const others = g.players.filter((p) => p !== lord);
    t('D5b ' + mode + ' 主公候选 10、其他角色 0（主公选完前）',
      lord.candidates.length === 10 && others.every((p) => p.candidates.length === 0),
      '主公=' + lord.candidates.length + ' 其他=' + others.map((p) => p.candidates.length).join(','));
    t('D5b ' + mode + ' 菜单预览=其他角色 5、主公第二步 5',
      g.previewDraftPer() === 5 && g.previewLordSubPer() === 5,
      'preview=' + g.previewDraftPer() + ' sub=' + g.previewLordSubPer());
  }
}

// D5e 身份局官方顺序选将（复核10 U1）：{默认五包,只开标准包}×{5p,8p}×{单将,双将}×固定 seed 3/7/11。
// 断言：主公选完前其他人无候选；主公不要的候选混回且「再发放」必须命中；
// 显示中候选按人物互不重复；每人张数=公式；菜单 previewDraftPer()/previewLordSubPer() 与实际一致；
// 最终阵容人物唯一。
// TEST-02：固定种子 + 固定池，逐局断言「混回后再发放至少命中一次」，单局 0 次即 FAIL；
// 脚本内猴子补丁去掉混回（g.returnToDraftPool = no-op）后 D5e 必须整片 FAIL，
// 对照组逐局输出 out/tmp/r12_test/d5e_control.txt。
// 显示中候选（含主公第二步）按人物互不重复的检查器。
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

async function runD5eCase({ seed, tag, packs, mode, dual, disableMixBack }) {
  const label = tag + ' ' + mode + (dual ? ' 双将' : ' 单将') + ' seed=' + seed;
  const g = new SGS.Game({ mode, dual, dualGod: false, humanSeat: -1, seed, packs: packs.slice(), onUpdate() {} });
  g.pause = async () => {};
  // 对照组专用猴子补丁：移除「主公不要的候选混回公共池」这一步（其余流程不变）。
  let mixBackCalls = 0;
  if (disableMixBack) g.returnToDraftPool = () => { mixBackCalls++; };
  g.setup();
  const n = g.players.length, m = n - 1;
  const U = g._draftUnique.length;
  const expectedPer = Math.max(1, Math.min(5, Math.floor((U - (dual ? 2 : 1)) / m)));
  const expectedSub = dual ? Math.max(1, Math.min(5, Math.floor((U - 1) / n))) : 0;
  const lord = g.players.find((p) => p.role === 'lord');
  const others = g.players.filter((p) => p !== lord);
  const beforeOk = others.every((p) => p.candidates.length === 0);
  const lordCand = lord.candidates.length;
  // 记录每个选将存档点的显示内容（主公两步期间其他人必须一直 0 张）
  const states = [];
  const origSave = g._draftSave.bind(g);
  g._draftSave = () => {
    origSave();
    states.push({
      phase: g._draftPhase, step: g._draftStep, index: g._draftIndex,
      others: others.map((p) => p.candidates.length),
      candPersons: g.players.map((p) => (p.candidates || []).map((c) => g.dualBaseName(c))),
    });
  };
  let subCands = null, releasedSeen = [], poolAfterRelease = [];
  const origSub = g.lordSubCandidates.bind(g);
  g.lordSubCandidates = (l, main) => {
    const r = origSub(l, main);
    subCands = r.map((x) => g.dualBaseName(x));
    return r;
  };
  const origRelease = g.releaseLordFirstStep.bind(g);
  g.releaseLordFirstStep = (l, main) => {
    const before = (l.candidates || []).map((x) => g.dualBaseName(x));
    const mainKey = main ? g.dualBaseName(main) : '';
    origRelease(l, main);
    releasedSeen = before.filter((k) => k !== mainKey);
    poolAfterRelease = g._draftPool.map((x) => g.dualBaseName(x));
  };
  g.agents = [];
  for (let i = 0; i < g.players.length; i++) g.agents.push(new SGS.AI(g, i, { speed: 0 }));
  await g.draft();
  // 1) 主公选完前其他人无候选
  const lordPhaseNoCand = states.filter((s) => s.phase === 'lord').every((s) => s.others.every((x) => x === 0));
  // 2) 张数=公式、菜单预览=实际
  const perOk = others.every((p) => p.candidates.length === expectedPer) && g._draftPer === expectedPer;
  const previewOk = g.previewDraftPer() === expectedPer;
  const subOk = dual ? (subCands && subCands.length === expectedSub) : (subCands === null);
  const subPreviewOk = dual ? g.previewLordSubPer() === expectedSub : true;
  // 3) 主公不要的候选全部混回池，且至少一张再次出现在第二步或其他人的候选里
  const poolHasAllReleased = releasedSeen.every((k) => poolAfterRelease.indexOf(k) >= 0);
  const otherUnion = new Set(others.flatMap((p) => (p.candidates || []).map((c) => g.dualBaseName(c))));
  const reused = releasedSeen.filter((k) => otherUnion.has(k) || (subCands || []).indexOf(k) >= 0);
  // 混回判定：全部回到公共池（确定性）；「再发出去」逐局必中（TEST-02，固定种子 + 固定池）。
  const mixOk = releasedSeen.length === 0 || poolHasAllReleased;
  const reuseOk = reused.length > 0;
  // 4) 任意显示时刻的候选并集按人物互不重复
  let stateDup = '';
  for (const s of states) {
    const seen = new Set();
    for (const list of s.candPersons) {
      for (const k of list) {
        if (seen.has(k)) stateDup = stateDup || k;
        seen.add(k);
      }
    }
  }
  const dupNow = dupPersons(g);
  // 5) 最终阵容人物唯一
  const finalSeen = new Set();
  let finalDup = '';
  for (const p of g.players) {
    for (const x of [p.general, p.secondGeneral]) {
      if (!x) continue;
      const k = g.dualBaseName(x);
      if (finalSeen.has(k)) finalDup = finalDup || k;
      finalSeen.add(k);
    }
  }
  const ok = beforeOk && lordPhaseNoCand && perOk && previewOk && subOk && subPreviewOk &&
    mixOk && reuseOk && !stateDup && !dupNow.length && !finalDup;
  const table = '其他=' + (others[0] ? others[0].candidates.length : 0) + '/公式' + expectedPer +
    (dual ? ' 第二步=' + (subCands || []).length + '/公式' + expectedSub : '') + ' 主公=' + lordCand;
  const detail = 'U=' + U + ' 主公候选=' + lordCand + ' 其他=' + (others[0] && others[0].candidates.length) + '/公式' + expectedPer +
    ' 第二步=' + (dual ? (subCands || []).length : '-') + '/公式' + (dual ? expectedSub : '-') +
    ' 混回池=' + mixOk + ' 混回再发=' + reused.length + '次/' + releasedSeen.length + '张' +
    ' 状态去重=' + !stateDup + ' 预览=' + (previewOk && subPreviewOk) +
    (!ok ? (' 详情：前无候选=' + beforeOk + ' 主公阶段=' + lordPhaseNoCand + ' 张数=' + perOk +
      ' dup=' + dupNow.slice(0, 4).join(',') + ' stateDup=' + stateDup + ' finalDup=' + finalDup) : '');
  return { label, ok, detail, table, mixReuse: reused.length, releasedCount: releasedSeen.length, poolHasAllReleased, mixBackCalls };
}

async function d5e() {
  const DEFAULT = ['标准', '风', '火', '林', '山'];
  const packsCases = [['默认五包', DEFAULT], ['只开标准包', ['标准']]];
  const cases = [];
  for (const seed of [3, 7, 11]) {
    for (const [tag, packs] of packsCases) {
      for (const mode of ['5p', '8p']) {
        for (const dual of [false, true]) cases.push({ seed, tag, packs, mode, dual });
      }
    }
  }
  const table = {};
  const rows = [];
  for (const c of cases) {
    let row;
    try {
      row = await runD5eCase(c);
    } catch (e) {
      row = {
        label: c.tag + ' ' + c.mode + (c.dual ? ' 双将' : ' 单将') + ' seed=' + c.seed, ok: false,
        detail: '异常：' + String((e && e.stack) || e), mixReuse: 0, releasedCount: 0, poolHasAllReleased: false, mixBackCalls: 0,
      };
    }
    rows.push(row);
    if (row.table) table[c.tag + ' ' + c.mode + ' ' + (c.dual ? '双将' : '单将')] = row.table;
    t('D5e ' + row.label + ' 官方顺序（前无候选/混回后再发/去重/张数/预览）', row.ok, row.detail);
  }
  console.log('D5E_TABLE ' + JSON.stringify(table));
  const reuseRuns = rows.filter((r) => r.mixReuse > 0).length;
  t('D5e 汇总：' + cases.length + ' 组合每局「混回后再发放」都必须至少命中一次',
    rows.length === cases.length && reuseRuns === cases.length && rows.every((r) => r.poolHasAllReleased),
    '命中组合=' + reuseRuns + '/' + cases.length + '，固定种子 3/7/11 + 固定池；单局 0 次即该局 FAIL');

  // 对照组：脚本内猴子补丁移除「混回」，D5e 必须全部 FAIL。
  // 逐局输出 out/tmp/r12_test/d5e_control.txt，证明该断言确实能拦住「不混回」的实现。
  const controlRows = [];
  for (const c of cases) {
    let row;
    try {
      row = await runD5eCase({ ...c, disableMixBack: true });
    } catch (e) {
      row = {
        label: c.tag + ' ' + c.mode + (c.dual ? ' 双将' : ' 单将') + ' seed=' + c.seed, ok: false,
        detail: '异常：' + String((e && e.stack) || e), mixReuse: 0, releasedCount: 0, poolHasAllReleased: false, mixBackCalls: 0,
      };
    }
    controlRows.push(row);
  }
  const controlFail = controlRows.filter((r) => !r.ok).length;
  const controlReuse0 = controlRows.filter((r) => r.mixReuse === 0).length;
  const controlPatched = controlRows.filter((r) => r.mixBackCalls > 0).length;
  const controlDir = path.join(__dirname, '..', 'out', 'tmp', 'r12_test');
  fs.mkdirSync(controlDir, { recursive: true });
  const controlLines = [
    '# D5e 对照组：脚本内猴子补丁移除「混回」（g.returnToDraftPool = () => {}）',
    '# 生成命令：node tools/audit_dual.js（task-26 TEST-02；seed 3/7/11 × 默认五包/只开标准包 × 5p/8p × 单将/双将）',
    '# 组合数=' + cases.length,
  ];
  for (const r of controlRows) controlLines.push((r.ok ? 'PASS' : 'FAIL') + ' D5e ' + r.label + ' :: ' + r.detail);
  controlLines.push('SUMMARY control fail=' + controlFail + '/' + controlRows.length +
    '，混回再发=0 的组合=' + controlReuse0 + '/' + controlRows.length +
    '，补丁生效组合=' + controlPatched + '/' + controlRows.length);
  controlLines.push('结论：' + (controlFail === controlRows.length && controlReuse0 === controlRows.length
    ? '移除混回后 ' + controlRows.length + ' 个组合全部 FAIL，D5e 的「混回后再发」断言有效'
    : '对照组未全部 FAIL，断言无效'));
  fs.writeFileSync(path.join(controlDir, 'd5e_control.txt'), controlLines.join('\n') + '\n');
  t('D5e 对照组「移除混回」：' + cases.length + ' 组合全部必须 FAIL',
    controlFail === cases.length && controlReuse0 === cases.length && controlPatched === cases.length,
    'control fail=' + controlFail + '/' + cases.length + '，混回再发=0=' + controlReuse0 + '/' + cases.length +
    '，补丁生效=' + controlPatched + '/' + cases.length + ' → out/tmp/r12_test/d5e_control.txt');

  // 对照组：模拟旧算法「主公不要的牌不混回」——setup 时把主公整份候选扣掉，
  // 其他人直接按旧公式 floor((去重池 - 主公候选)/n) 切片。只开标准包 8p 双将：
  // 旧公式 2 张、新公式 3 张，新 D5e 的张数断言必须报错。
  {
    const probe = new SGS.Game({ mode: '8p', dual: true, humanSeat: -1, seed: 3, packs: ['标准'], onUpdate() {} });
    probe.pause = async () => {};
    probe.setup();
    const U = probe._draftUnique.length;
    const lordCand = probe.players.find((p) => p.role === 'lord').candidates.length;
    const newPer = Math.max(1, Math.min(5, Math.floor((U - 2) / 7)));
    const oldPer = Math.max(1, Math.min(5, Math.floor((U - lordCand) / 8)));
    const g = new SGS.Game({ mode: '8p', dual: true, humanSeat: -1, seed: 3, packs: ['标准'], onUpdate() {} });
    g.pause = async () => {};
    g._draftLegacyAllocation = true;
    g.draftPerFor = () => oldPer;
    g.setup();
    const others = g.players.filter((p) => p.role !== 'lord');
    const legacyCounts = others.map((p) => p.candidates.length);
    // 把新的张数断言原样作用在旧算法结果上，必须为 false
    const assertionWouldPass = others.every((p) => p.candidates.length === newPer) && g.previewDraftPer() === newPer;
    t('D5e 对照组「主公不要的不混回」旧算法 8p 标准包：张数=2，新断言必须报错',
      oldPer === 2 && newPer === 3 && legacyCounts.every((x) => x === 2) && !assertionWouldPass,
      '旧per=' + oldPer + ' 旧实际=' + legacyCounts.join(',') + ' 新公式=' + newPer + ' 新断言会通过=' + assertionWouldPass);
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
// D7 斗地主地主双将体力固定 4（官方，1.1.4 起恢复），地契与手牌补偿保留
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
  t('D7 地主双将体力固定 4',
    !!lord && lord.maxHp === 4 && lord.hp === 4 && !!lord.secondGeneral && lord.secondGeneral.name === '孙权' &&
      !!lord.equips.armor && lord.equips.armor.name === 'diqi' && lord.ddzCompensation === 2,
    'maxHp=' + (lord && lord.maxHp) + '（应4）第二将=' + (lord && lord.secondGeneral && lord.secondGeneral.name) +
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
    found++;
    g.agents = [];
    for (let i = 0; i < g.players.length; i++) g.agents.push(new SGS.AI(g, i, { speed: 0 }));
    // 复核14：AI 主公已改为加权随机，测试需直接钉住主公选择，不能依赖概率。
    g.aiLordPickIndex = (p, list) => {
      const idx = (list || []).findIndex((c) => person(c) === '刘备');
      return idx >= 0 ? idx : 0;
    };
    // 强制主公第一步选刘备：其余角色候选由主公选完后从「混回池」按顺序发放。
    g.agents[lord.seat] = {
      decide: async (req) => {
        if (req.type !== 'chooseGeneral') return null;
        if (req.dualStep === 'main') {
          const idx = (req.candidates || []).findIndex((c) => person(c) === '刘备');
          return { index: idx >= 0 ? idx : 0 };
        }
        return { index: 0 };
      },
    };
    await g.draft();
    if (!lord.general || person(lord.general) !== '刘备') { bad = bad || ('seed' + seed + ' 主公未选到刘备'); continue; }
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

// D12 复核10 U1：只开标准包，5p/8p × 单将/双将各 200 局 AI 整局；
// 统计「同一局出现相同武将」=0、「无合法配将」=0，并要求 200/200 正常结束。
async function d12() {
  const person = (g) => String((g && g.name) || '').replace(/^(界|神|SP|谋)[·.]?/, '');
  for (const mode of ['5p', '8p']) {
    for (const dual of [true, false]) {
      let samePersonGames = 0, noLegalPairGames = 0, missingSecond = 0, candDupGames = 0, over = 0;
      let badExample = '';
      for (let seed = 1; seed <= 200; seed++) {
        const g = new SGS.Game({ mode, dual, dualGod: false, humanSeat: -1, seed, packs: ['标准'], onUpdate() {} });
        g.pause = async () => {};
        g.setup();
        // 发牌那一刻：每组候选至少一对合法配将，且显示中候选跨玩家按人物互不重复。
        const origDeal = g.dealIdentityCandidates.bind(g);
        g.dealIdentityCandidates = () => {
          origDeal();
          const seen = new Set();
          for (const p of g.players) {
            for (const c of (p.candidates || [])) {
              const k = person(c);
              if (seen.has(k)) { candDupGames++; badExample = badExample || (mode + ' seed' + seed + ' 候选重复 ' + k); }
              seen.add(k);
            }
          }
          if (!dual) return;
          for (const p of g.players) {
            if (p.role === 'lord') continue;
            const c = p.candidates || [];
            if (c.length < 2) continue;
            let ok = false;
            for (let i = 0; i < c.length && !ok; i++) {
              for (let j = i + 1; j < c.length; j++) if (!g.dualForbidden(c[i], c[j])) { ok = true; break; }
            }
            if (!ok) { noLegalPairGames++; badExample = badExample || (mode + ' seed' + seed + ' 候选无合法配将'); }
          }
        };
        g.agents = [];
        for (let i = 0; i < g.players.length; i++) g.agents.push(new SGS.AI(g, i, { speed: 0 }));
        await g.start();
        if (g.over) over++;
        const picked = new Set();
        let pickDup = false;
        for (const p of g.players) {
          if (dual) {
            if (!p.secondGeneral) { missingSecond++; badExample = badExample || (mode + ' seed' + seed + ' 缺副将'); }
            else if (g.dualForbidden(p.general, p.secondGeneral)) {
              noLegalPairGames++; badExample = badExample || (mode + ' seed' + seed + ' 主副禁配');
            }
          }
          for (const x of [p.general, p.secondGeneral]) {
            if (!x) continue;
            const k = person(x);
            if (picked.has(k)) pickDup = true;
            picked.add(k);
          }
        }
        if (pickDup) samePersonGames++;
      }
      t('D12 只开标准包 ' + mode + ' ' + (dual ? '双将' : '单将') + ' 200 局同局无相同武将/无非法配将',
        samePersonGames === 0 && noLegalPairGames === 0 && missingSecond === 0 && candDupGames === 0 && over === 200,
        'samePersonGames=' + samePersonGames + ' noLegalPairGames=' + noLegalPairGames + ' missingSecond=' + missingSecond +
        ' candDupGames=' + candDupGames + ' over=' + over + '/200' + (badExample ? ' 例：' + badExample : ''));
    }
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
      // 复核10 U1：第二步候选数按 draftLordSubPer 公式；其他人张数走菜单预览。
      const per = g._draftSubPer;
      const fixed = lord.lordCandidatesFixed;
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
      if (subCands.length !== per || subCands.length !== g.previewLordSubPer()) candBad = candBad || (mode + ' seed' + seed + ' 副将候选数=' + subCands.length + '/' + per + '/' + g.previewLordSubPer());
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
      // 复核10 U1：第二步候选数按 draftLordSubPer 公式；其他人张数走菜单预览。
      const per = g._draftSubPer;
      const fixed = lord.lordCandidatesFixed;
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
      if (subs.length !== per || subs.length !== g.previewLordSubPer()) bad = bad || (mode + ' seed' + seed + ' 副将候选数=' + subs.length + '/' + per + '/' + g.previewLordSubPer());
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
    const wantHp = 4;
    t('D11 地主手牌补偿 ' + c.first + '+' + (c.second || '池空') , !!lord && comp === c.expectComp && hand === wantHand && lord.maxHp === wantHp,
      'comp=' + comp + '（应' + c.expectComp + '）起手=' + hand + '（应' + wantHand + '）maxHp=' + (lord && lord.maxHp) + '（应' + wantHp + '）' +
      ' second=' + (lord && lord.secondGeneral && lord.secondGeneral.name));
  }
}

// D13 1.1.4：同一判定牌只能获得一次；觉醒获得已有技能不重复
async function d13() {
  for (const td of ['yes', 'no']) {
    const { g, p } = initPair('2v2', '颜良文丑', '郭嘉');
    g.players.slice(1).forEach((q) => { g.initGeneral(q, gen('关羽'), gen('张飞')); });
    const jc = g.makeCard('shandian', 'spade', 1, 9001);
    g.deck = [jc]; g.discardPile = []; p.hand = []; p.flags = {}; p.skip = {};
    g.ask = async (pl, req) => (req.type !== 'chooseOption' ? null : (/天妒/.test(req.reason || '') ? td : 'yes'));
    await g.phaseDraw(p);
    const n = p.hand.filter((c) => c.id === 9001).length, d = g.discardPile.filter((c) => c.id === 9001).length;
    t('D13 双雄+天妒（天妒' + (td === 'yes' ? '发动' : '不发动') + '）判定牌只获得一次', n === 1 && d === 0 && p.flags.shuangxiongColor === 'black', '手牌中份数=' + n + '（应1），弃牌堆=' + d + '（应0），双雄颜色=' + p.flags.shuangxiongColor);
  }
  for (const mate of ['孙坚', '周瑜']) {
    const { g, p } = initPair('2v2', '孙策', mate);
    g.players.slice(1).forEach((q) => { g.initGeneral(q, gen('关羽'), gen('张飞')); });
    if (!p.skills.includes('hunzi')) p.skills.push('hunzi');
    p.hp = 1; p.hand = []; p.flags = {}; p.skip = {};
    g.ask = async () => null;
    await g.phaseStart(p);
    const cnt = (s) => p.skills.filter((x) => x === s).length;
    t('D13 孙策+' + mate + ' 魂姿觉醒技能不重复', cnt('yingzi') === 1 && cnt('yinghun') === 1, '英姿=' + cnt('yingzi') + ' 英魂=' + cnt('yinghun') + '（都应1）');
  }
}

(async () => {
  await d5e();
  await d7();
  await d8();
  await d12();
  await d9();
  await d10();
  await d11();
  await d13();
  console.log('\nSUMMARY pass=' + pass + ' fail=' + fail + ' total=' + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
