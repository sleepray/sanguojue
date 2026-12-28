/* 数据自检：牌堆张数/牌名、武将、技能、素材文件 */
const path = require('path');
const fs = require('fs');
const base = path.join(__dirname, '..');
require(path.join(base, 'js', 'skilldesc.js'));
require(path.join(base, 'js', 'data.js'));
const D = globalThis.SGS_DATA;
let fail = 0;
function ok(cond, msg) { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; }

const count = (spec) => spec.reduce((m, [n]) => (m[n] = (m[n] || 0) + 1, m), {});
const std = count(D.DECK_STANDARD), man = count(D.DECK_MANEUVERING), all = count(D.DECK_STANDARD.concat(D.DECK_MANEUVERING));
ok(D.DECK_STANDARD.length === 108, `标准牌堆 108（实际 ${D.DECK_STANDARD.length}）`);
ok(D.DECK_MANEUVERING.length === 52, `军争牌堆 52（实际 ${D.DECK_MANEUVERING.length}）`);
ok(D.DECK_STANDARD.length + D.DECK_MANEUVERING.length === 160, '合计 160');
const ban = Object.assign({}, D.DECK_1V1_BAN);
const duel = D.DECK_STANDARD.concat(D.DECK_MANEUVERING).filter(([n]) => { if ((ban[n] || 0) > 0) { ban[n] -= 1; return false; } return true; });
ok(duel.length === 108, `1v1 牌堆 108（实际 ${duel.length}）`);
ok(Object.values(ban).every((v) => v === 0), '1v1 禁牌表全部命中');
ok(D.GENERALS.length === 93, `武将 57+30 变体+6 神（实际 ${D.GENERALS.length}）`);
ok(D.EXTRA_GENERALS.length === 30 && D.EXTRAS_PACK.defaultEnabled === false, `变体扩展 30 名，默认关闭（实际 ${D.EXTRA_GENERALS.length}）`);
ok(D.GENERALS.every((g) => g.gradation === 0), '默认 0 阶（金龙关闭，g gradation=0）');
const packs = {};
D.GENERALS.forEach((g) => { packs[g.pack] = (packs[g.pack] || 0) + 1; });
ok(packs['标准'] === 25 && packs['风'] === 8 && packs['火'] === 8 && packs['林'] === 8 && packs['山'] === 8 && packs['神'] === 6, `分包 ${JSON.stringify(packs)}`);
// 包名显示映射：玩家可见文本不得回落到英文内部标识（extras 必须显示「变体扩展」）
ok(typeof D.packDisplayName === 'function' && D.packDisplayName('extras') === '变体扩展', `extras 显示名 = ${D.packDisplayName ? D.packDisplayName('extras') : '(缺失)'}`);
const displayPacks = new Set();
D.GENERALS.concat(D.NEW_DUEL_GENERALS || []).forEach((g) => displayPacks.add(g.pack));
const badPacks = [];
displayPacks.forEach((p) => {
  const shown = D.packDisplayName(p);
  if (!shown || /^[A-Za-z]/.test(shown) || !/[\u4e00-\u9fa5]/.test(shown)) badPacks.push(p + '→' + (shown || '(空)'));
});
ok(badPacks.length === 0, `武将包显示名全部为中文（${displayPacks.size} 种）` + (badPacks.length ? '：' + badPacks.join('、') : ''));
const uiSrc = fs.readFileSync(path.join(base, 'js', 'ui.js'), 'utf8');
const rawPackLines = uiSrc.split('\n').map((line, i) => [i + 1, line])
  .filter(([, line]) => /gen\.pack\b/.test(line) && !/packNameOf\s*\(/.test(line))
  .map(([n]) => 'ui.js:' + n);
ok(rawPackLines.length === 0, '界面渲染 gen.pack 均经包名映射' + (rawPackLines.length ? '：' + rawPackLines.join('、') : ''));
// 武将显示名 / 称号 / 版本标题：不得重复前缀，也不得出现内部标识
const displayBad = [];
const INTERNAL_WORD = /\b(extras|new1v1|lord|rebel|loyalist|renegade|landlord|farmer|team\d+|undefined|null|NaN)\b/;
D.GENERALS.concat(D.NEW_DUEL_GENERALS || []).forEach((g) => {
  const label = D.generalLabel(g);
  const m = /^(SP|OL|界|神|谋)·(.+)$/.exec(label);
  if (m && m[2].indexOf(m[1]) === 0) displayBad.push(g.id + ' 重复前缀:' + label);
  if (INTERNAL_WORD.test(label)) displayBad.push(g.id + ' 名字含内部词:' + label);
  const meta = [g.title, g.versionTitle].filter(Boolean).join(' ');
  if (INTERNAL_WORD.test(meta)) displayBad.push(g.id + ' 称号/版本含内部词:' + meta);
});
ok(displayBad.length === 0, `武将显示名/称号/版本无内部标识（${D.GENERALS.length} 名）` + (displayBad.length ? '：' + displayBad.slice(0, 6).join('、') : ''));
const skillIds = new Set();
D.GENERALS.forEach((g) => g.skills.forEach((s) => skillIds.add(s)));
let noDesc = 0, noImpl = 0;
skillIds.forEach((s) => { if (!D.SKILLS[s] || !D.SKILLS[s].desc) noDesc++; });
ok(noDesc === 0, `技能文案缺失 ${noDesc}`);
const cardKeys = new Set(Object.keys(D.CARDS));
let missing = 0;
for (const n of cardKeys) if (!fs.existsSync(path.join(base, 'assets', 'cards', D.CARDS[n].pinyin + '.png'))) { missing++; console.log('  缺牌图', n); }
ok(missing === 0, `牌图缺失 ${missing}`);
let missSeat = 0, missBig = 0;
for (const g of D.GENERALS) {
  const id = String(g.id).padStart(3, '0');
  if (!fs.existsSync(path.join(base, 'assets', 'seat', id + '.png'))) { missSeat++; console.log('  缺座位图', id); }
  if (!fs.existsSync(path.join(base, 'assets', 'big', id + '.png'))) missBig++;
}
ok(missSeat === 0, `座位立绘缺失 ${missSeat}`);
console.log('INFO 大立绘缺失 ' + missBig + '（031/032/033，用座位图兜底）');
// 任务 0：界面可见文本不得出现考据批注/出处
const badText = /[〔〕]|原文|出处|BWIKI|https?:\/\//;
let badHits = [];
Object.keys(D.CARDS).forEach((k) => {
  const c = D.CARDS[k] || {};
  if (badText.test(c.desc || '') || badText.test(c.name || '')) badHits.push('卡牌 ' + (c.name || k));
});
Object.keys(D.SKILLS).forEach((id) => {
  const sk = D.SKILLS[id] || {};
  if (badText.test(sk.desc || '') || badText.test(sk.name || '')) badHits.push('技能 ' + (sk.name || id));
});
const SD = globalThis.SGS_SKILL_DESC || globalThis.SKILLDESC || {};
Object.keys(SD).forEach((id) => {
  const v = typeof SD[id] === 'string' ? SD[id] : (SD[id] && (SD[id].desc || '')) || '';
  if (badText.test(v)) badHits.push('技能说明 ' + id);
});
ok(badHits.length === 0, '界面文本无考据批注 ' + (badHits.length ? badHits.slice(0, 8).join('、') : ''));
// 收尾2：神将当前正文关键句必须与实现口径一致（防止只改代码不改说明）
const godText = {
  武神: ['次数限制', '摸一张牌'],
  武魂: ['造成或受到', '梦魇'],
  琴音: ['弃牌阶段结束时', '至少两张'],
  业炎: ['至多三名', '四张花色各不相同'],
  七星: ['摸牌阶段结束时', '替换等量'],
  狂风: ['你的下个回合开始'],
  大雾: ['你的下个回合开始', '非雷电'],
  无谋: ['普通锦囊牌', '选择一项'],
  无前: ['其他角色', '本阶段'],
};
let godBad = [];
for (const [name, keys] of Object.entries(godText)) {
  const txt = SD[name] || '';
  for (const k of keys) if (txt.indexOf(k) < 0) godBad.push(name + ' 缺「' + k + '」');
}
ok(godBad.length === 0, '神将说明与现行口径一致' + (godBad.length ? '：' + godBad.join('、') : ''));

// 复核13 K1：断粮说明必须是 3.7.4 官方版（无距离限制口径），不得残留移动版「距离为2」
const duanliangTxt = SD['断粮'] || '';
const duanliangKeys = ['黑色基本牌或黑色装备牌', '你对手牌数不小于你的角色使用【兵粮寸断】无距离限制'];
const duanliangMiss = duanliangKeys.filter((k) => duanliangTxt.indexOf(k) < 0);
ok(duanliangMiss.length === 0 && duanliangTxt.indexOf('距离为2') < 0,
  '断粮说明为 3.7.4 官方版关键句' + (duanliangMiss.length ? '：缺 ' + duanliangMiss.join('、') : '（无残留移动版距离2）'));

ok(/回复1点体力后，你移去一张「不屈」牌/.test(SD['不屈'] || ''), '不屈说明写明回复后移去「不屈」牌');

// 复核13 K2：天香按 3.7.4 标准小乔绑定版本（list1.sgs a=30 j=382 → list6.sgs a=382）新版文案
const tianxiangTxt = SD['天香'] || '';
const tianxiangKeys = ['防止此伤害', '受到伤害来源的1点伤害并摸X张牌', '失去1点体力并获得你弃置的牌', '至多为5'];
const tianxiangMiss = tianxiangKeys.filter((k) => tianxiangTxt.indexOf(k) < 0);
ok(tianxiangMiss.length === 0 && tianxiangTxt.indexOf('转移') < 0,
  '天香说明为 3.7.4 新版关键句（a=382，二选一）' + (tianxiangMiss.length ? '：缺 ' + tianxiangMiss.join('、') : '（无旧版「转移」措辞）'));

// 复核13 K4：无懈可击按 OL 原文（行为不变）；3.7.4 客户端 spells 文本为另一版，不采用
const wuxieTxt = (D.CARDS.wuxie && D.CARDS.wuxie.desc) || '';
const wuxieKeys = ['抵消目标锦囊牌对一名角色产生的效果', '抵消另一张【无懈可击】的效果'];
const wuxieMiss = wuxieKeys.filter((k) => wuxieTxt.indexOf(k) < 0);
ok(wuxieMiss.length === 0, '无懈可击说明为 OL 原文关键句' + (wuxieMiss.length ? '：缺 ' + wuxieMiss.join('、') : ''));

// 复核13 K7：6 条坐骑说明逐字取 3.7.4 list6.sgs spell[] o 字段
const mountOfficial = [
  ['chitu', '赤兔', '锁定技，你计算与其他角色的距离-1。'],
  ['dawan', '大宛', '锁定技，你计算与其他角色的距离-1。'],
  ['zixing', '紫骍', '锁定技，你计算与其他角色的距离-1。'],
  ['dilu', '的卢', '锁定技，其他角色计算与你的距离+1。'],
  ['zhuahuang', '爪黄飞电', '锁定技，其他角色计算与你的距离+1。'],
  ['hualiu', '骅骝', '锁定技，其他角色计算与你的距离+1。'],
];
for (const [key, nm, txt] of mountOfficial) {
  const got = (D.CARDS[key] && D.CARDS[key].desc) || '';
  ok(got === txt, `坐骑【${nm}】说明为 3.7.4 原文` + (got === txt ? '' : '（实际：' + got + '）'));
}

const audioIdx = JSON.parse(fs.readFileSync(path.join(base, 'assets', 'audio_index.json'), 'utf8'));
ok(audioIdx && Object.keys(audioIdx.generals || {}).length >= 50, `武将语音 ${Object.keys(audioIdx.generals || {}).length}/57`);
// 音频文件与索引一致：索引引用的文件必须存在；目录里新增的、索引未引用的文件必须报错。
// 历史遗留的 general_XXX_skillN/deathN（audio.js 索引缺失时的命名兜底）和
// general_XXX_[2-9]skillN_N/[2-9]deadN（旧版皮肤语音，UI 尚未使用）允许保留，
// 它们从 1.0.7 就存在；除此之外的未引用文件（如以前 299_3deda01 的拼写错误）一律 FAIL。
const audioDir = path.join(base, 'assets', 'audio', 'general');
const audioRefs = new Set();
(function walk(v) {
  if (typeof v === 'string') {
    const m = /(?:^|\/)general\/([^/]+\.mp3)$/.exec(v);
    if (m) audioRefs.add(m[1]);
  } else if (Array.isArray(v)) v.forEach(walk);
  else if (v && typeof v === 'object') Object.values(v).forEach(walk);
})(audioIdx);
// 每名武将只用一套皮肤的录音（不同皮肤是不同演员）；旧命名文件来源不明，不得再引用
{
  const mixed = [], old = [], badDeath = [];
  for (const [gid, m] of Object.entries(audioIdx.generalSkills || {})) {
    const files = [].concat(...Object.values(m));
    const skins = new Set(files.map((f) => (/_(\d+)(?:skill|dead)/.exec(f) || [])[1] || '旧'));
    if (skins.size > 1 && !['14', '108'].includes(gid)) mixed.push(gid); // 陆逊、SP 赵云的官方默认录音跨两个文件号
    if (skins.has('旧')) old.push(gid);
    if (JSON.stringify((audioIdx.generals[gid] || {}).death || []) !== JSON.stringify(m.death || [])) badDeath.push(gid);
  }
  // 官方默认录音（配置里 b=-1）：1～25 号技能多为 2skill 文件；1skill 标的是 -2，用户真机听出不是官方语音
  const notDef = Object.keys(audioIdx.generalSkills || {}).filter((g) => +g <= 25 && +g !== 14 &&
    [].concat(...Object.values(audioIdx.generalSkills[g])).some((f) => !/_2(?:skill|dead)/.test(f)));
  ok(!notDef.length, '1～25 号用官方默认录音' + (notDef.length ? '；不是默认：' + notDef.join('、') : ''));
  ok(!mixed.length, '每名武将只用一套皮肤的语音' + (mixed.length ? '；混用：' + mixed.join('、') : ''));
  ok(!old.length, '不引用来源不明的旧录音' + (old.length ? '；' + old.join('、') : ''));
  ok(!badDeath.length, '阵亡语音两处索引一致' + (badDeath.length ? '；' + badDeath.join('、') : ''));
  // 界华雄与新 1V1 晋将：每个技能（含袭爵借用的突袭 / 骁果）都要有官方录音，晋将要有大立绘
  const lack = [];
  D.GENERALS.filter((g) => g.id === 446).concat(D.NEW_DUEL_GENERALS || []).forEach((g) => {
    const m = (audioIdx.generalSkills || {})[g.id] || {};
    g.skills.concat(...g.skills.map((s) => Object.values((D.SKILL_VOICE_PARTS || {})[s] || {})), 'death')
      .forEach((k) => { if (!(m[k] || []).length) lack.push(g.name + ':' + k); });
    if (!fs.existsSync(path.join(base, 'assets', 'big', g.id + '.png'))) lack.push(g.name + ':大立绘');
  });
  ok(!lack.length && !!(D.SKILL_VOICE_PARTS || {}).j_xijue, '界华雄与晋将语音、立绘齐全' + (lack.length ? '；缺：' + lack.join('、') : ''));
  const jsIdx = JSON.parse(fs.readFileSync(path.join(base, 'assets', 'audio_index.js'), 'utf8').replace(/^[^{]*/, '').replace(/;\s*$/, ''));
  ok(JSON.stringify(jsIdx) === JSON.stringify(audioIdx), 'audio_index.js 与 .json 内容一致');
}
const audioFiles = fs.readdirSync(audioDir).filter((f) => /\.mp3$/i.test(f));
const legacyAudio = /^general_\d+_(?:\d+)?(?:skill\d+|death\d+|dead\d+)(?:_[12])?(?:~\d+)?\.mp3$/;
const unrefAudio = audioFiles.filter((f) => !audioRefs.has(f));
const badUnref = unrefAudio.filter((f) => !legacyAudio.test(f));
const missingAudio = [...audioRefs].filter((f) => audioFiles.indexOf(f) < 0);
ok(badUnref.length === 0 && missingAudio.length === 0,
  `武将音频索引一致（文件 ${audioFiles.length}，索引引用 ${audioRefs.size}，历史兜底/皮肤 ${unrefAudio.length - badUnref.length}）` +
  (badUnref.length ? '；未被索引引用：' + badUnref.slice(0, 8).join('、') : '') +
  (missingAudio.length ? '；索引缺失文件：' + missingAudio.slice(0, 8).join('、') : ''));
// 离线清单必须覆盖 index.html 引用的全部本地样式/脚本，否则首次打开后断网会散架
{
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const core = new Set(JSON.parse(/const CORE=(\[[^\]]*\]);/.exec(sw)[1]));
  const refs = [...html.matchAll(/(?:<link rel="stylesheet" href|<script src)="([^"]+)"/g)].map((m) => m[1].split('?')[0]);
  const miss = refs.filter((f) => !core.has(f));
  ok(refs.length > 10 && miss.length === 0, `离线缓存清单覆盖页面引用（${refs.length} 个）` + (miss.length ? '；缺：' + miss.join('、') : ''));
}
console.log(fail ? ('\nFAILED ' + fail) : '\nALL PASS');
process.exit(fail ? 1 : 0);
