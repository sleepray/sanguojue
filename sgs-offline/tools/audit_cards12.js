/* 复核12 M2：L-L10【继往开来】二选一 + L-L9【贯石斧】官方发动战报
 *
 * 只读审计（不改 js/），断言的是「当前实际行为」，因此：
 *   修前：L10a/L10b/L10c/L9 失败（无二选一、选项2 未实现、无 ae 战报）
 *   修后：全部 PASS
 *
 * 官方出处（3.7.4 解包，逐字）：
 *   /Users/chenlei/Workbuddy/2026-10-26-13-50-39/sgs_offline/assets/AppCfgData/list6.sgs
 *   → /cha_spell/GameSpells/spell[1338]  c=继往开来
 *       o「出牌阶段，选择一项：1.对自己使用，弃置所有手牌，然后摸等量张牌；
 *          2.将所有手牌当一张普通锦囊牌使用（【炸弹】【继往开来】【进退自如】【攻守兼备】除外）。」
 *       v「【继往开来】请选择要进行的操作」  w「请选择要发动的锦囊牌」
 *   → /cha_spell/GameSpells/spell[27]    c=贯石斧
 *       o「攻击范围：3 …当你使用的【杀】被目标角色使用的【闪】抵消后，你可以弃置两张牌。
 *          若如此做，此【杀】依然会造成伤害。」
 *       ae「{Source}发动了【贯石斧】，弃置{Card}强制造成伤害」
 *
 * 输出：out/tmp/r12_m2/result_<tag>.json（tag 由 --tag=before|after 指定）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'ai']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

const argTag = process.argv.find((a) => a.startsWith('--tag='));
const TAG = argTag ? argTag.slice(6) : 'run';
const OUT = path.join(__dirname, '..', 'out', 'tmp', 'r12_m2');

// 官方 spell[1338] 明确排除的 4 张牌（中文名→项目 id）
const EXCLUDE_IDS = ['zhadan', 'jiwangkailai', 'jintuiziru', 'gongshoujianbei'];
const EXCLUDE_NAMES = EXCLUDE_IDS.map((n) => (D.CARDS[n] || {}).name || n);

let seq = 120000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name] || { type: 'basic' };
  return {
    id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null,
    range: def.range || 0, nature: def.nature || 'normal',
    color: (suit === 'heart' || suit === 'diamond') ? 'red' : 'black',
  };
};
function P(spec, seat) {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat, name: spec.name || ('P' + seat), role: spec.role || 'loyalist', isHuman: false,
    general: { id: 900 + seat, name: spec.name || ('P' + seat), kingdom: spec.kingdom || '群', gender: spec.gender || 'male', hp: maxHp, skills: spec.skills || [], pack: 'x' },
    kingdom: spec.kingdom || '群', gender: spec.gender || 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: spec.alive !== false,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {}, slashCount: 0,
    skills: (spec.skills || []).slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: opt.seed == null ? 42 : opt.seed, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.currentSeat = opt.currentSeat == null ? 0 : opt.currentSeat;
  g.turnCount = 3;
  g.deck = (opt.deck || []).slice();
  g.discardPile = []; g.table = []; g.logs = []; g.recent = [];
  g.pause = async () => {};
  g.emit = () => {};
  g.checkWin = () => {};
  g._asks = [];
  g.handler = opt.handler || (async () => null);
  g.ask = async (p, req) => {
    if (!p || !p.alive) return null;
    req.player = p; g._asks.push(req); g.pendingRequest = req;
    let r;
    try { r = await g.handler(p, req); } finally { g.pendingRequest = null; }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  g.judge = async () => ({ card: C('sha', 'spade', 7), color: 'black' });
  return g;
}
const logHas = (g, re) => (g.logs || []).some((l) => re.test(l.text || ''));
const logsOf = (g) => (g.logs || []).map((l) => l.text);
const asksOf = (g, pred) => (g._asks || []).filter(pred);

const results = [];
let cur = null;
function startCase(meta) { cur = Object.assign({ asserts: [], details: [] }, meta); }
function t(name, cond, detail) {
  cur.asserts.push({ name, pass: !!cond });
  cur.details.push(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${detail}`);
  if (!cond) cur.failed = true;
}
function endCase() { results.push(cur); cur = null; }

const OFFICIAL_L10 = '出牌阶段，选择一项：1.对自己使用，弃置所有手牌，然后摸等量张牌；2.将所有手牌当一张普通锦囊牌使用（【炸弹】【继往开来】【进退自如】【攻守兼备】除外）。';
const OFFICIAL_L9 = '当你使用的【杀】被目标角色使用的【闪】抵消后，你可以弃置两张牌。若如此做，此【杀】依然会造成伤害。';
const OFFICIAL_L9_AE = '{Source}发动了【贯石斧】，弃置{Card}强制造成伤害';
const SRC_L10 = '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[1338]，c=继往开来，o/v/w 字段';
const SRC_L9 = '3.7.4 解包 assets/AppCfgData/list6.sgs → /cha_spell/GameSpells/spell[27]，c=贯石斧，o/ae 字段';

(async () => {
  // ============================================================
  // L10a 继往开来 选项1：弃置所有手牌，然后摸等量张牌
  // ============================================================
  {
    startCase({
      id: 'L10a', item: '继往开来', case: '选项1：弹二选一；弃置所有手牌后摸等量张牌',
      setup: 'seed=42；甲 手牌[继往开来,无中,杀]；牌堆3张；chooseOption→opt1',
      assert: '出现【继往开来】chooseOption 且 2 个选项；甲弃 2 摸 2（终态手牌 2）；日志无「未实现」',
      official: OFFICIAL_L10, officialSrc: SRC_L10,
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption' && /继往开来/.test(req.reason || '')) return 'opt1';
        return null;
      },
    });
    const p = g.players[0];
    const jw = C('jiwangkailai', 'spade', 6);
    const wz = C('wuzhong', 'heart', 7);
    const sha = C('sha', 'spade', 8);
    p.hand = [jw, wz, sha];
    g.deck = [C('sha', 'club', 2), C('shan', 'club', 3), C('tao', 'club', 4)];
    const before = p.hand.length;
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, []);
    const asks = asksOf(g, (r) => r.type === 'chooseOption' && /继往开来/.test(r.reason || ''));
    const opt = asks.length ? asks[0].options : [];
    t('弹出二选一询问', asks.length === 1 && opt.length === 2,
      `chooseOption asks=${asks.length} options=${opt.map((o) => o.id + '/' + o.label).join(' | ')}`);
    t('选项文案为官方两项', opt.some((o) => /弃置所有手牌/.test(o.label)) && opt.some((o) => /普通锦囊牌/.test(o.label)),
      `labels=${opt.map((o) => o.label).join(' / ')}`);
    t('选项1：弃置全部手牌并摸等量', p.hand.length === before - 1 && g.discardPile.some((c) => c.id === wz.id) && g.discardPile.some((c) => c.id === sha.id),
      `hand=${p.hand.length}（原${before}，牌本身离手）discard=${g.discardPile.map((c) => c.name).join(',')}`);
    t('选项1：摸牌战报', logHas(g, /摸了 2 张牌（继往开来）/), `logs=${logsOf(g).join(' | ')}`);
    t('不再标记「未实现」', !logHas(g, /未实现/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L10b 继往开来 选项2：所有手牌当一张普通锦囊（群伤，无目标询问）
  // ============================================================
  {
    startCase({
      id: 'L10b', item: '继往开来', case: '选项2：所有手牌当【万箭齐发】使用',
      setup: 'seed=42；甲 手牌[继往开来,无中,杀]；乙/丙 无手牌 4 血；chooseOption→opt2；锦囊声明→wanjian',
      assert: '弹出锦囊声明且排除 4 张官方牌名；声明池不含延时/装备/无懈；乙/丙各 -1 体力；甲手牌用尽；日志为【万箭齐发】',
      official: OFFICIAL_L10, officialSrc: SRC_L10,
    });
    const g = game([{ name: '甲' }, { name: '乙' }, { name: '丙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption' && /请选择要进行的操作/.test(req.reason || '')) return 'opt2';
        if (req.type === 'chooseOption' && /请选择要发动的锦囊牌/.test(req.reason || '')) return 'wanjian';
        return null;
      },
    });
    const p = g.players[0], q1 = g.players[1], q2 = g.players[2];
    const jw = C('jiwangkailai', 'spade', 6);
    const wz = C('wuzhong', 'heart', 7);
    const sha = C('sha', 'spade', 8);
    p.hand = [jw, wz, sha];
    q1.hand = []; q2.hand = [];
    g.deck = [C('sha', 'club', 2), C('shan', 'club', 3), C('tao', 'club', 4)];
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, []);
    const asks = asksOf(g, (r) => r.type === 'chooseOption' && /请选择要发动的锦囊牌/.test(r.reason || ''));
    const ids = asks.length ? asks[0].options.map((o) => o.id) : [];
    const labels = asks.length ? asks[0].options.map((o) => o.label).join(' ') : '';
    t('选项2：弹出锦囊声明', asks.length === 1 && ids.length > 0, `asks=${asks.length} pool=${ids.join(',')}`);
    t('排除官方 4 张牌名', EXCLUDE_IDS.every((n) => !ids.includes(n)) && EXCLUDE_NAMES.every((n) => !labels.includes(n)),
      `excluded=${EXCLUDE_NAMES.join('、')}；pool=${ids.join(',')}`);
    t('声明池为普通锦囊（不含延时/装备/无懈）',
      ids.includes('wanjian') && ids.includes('wuzhong') && ids.every((n) => D.CARDS[n] && D.CARDS[n].type === 'trick') &&
      !ids.includes('wuxie') && !ids.includes('lebu') && !ids.includes('shandian') && !ids.includes('bingliang') && !ids.includes('qinggang') && !ids.includes('guohe'),
      `pool=${ids.map((n) => (D.CARDS[n] || {}).name || n).join('、')}；乙/丙无手牌 →【过河拆桥】无合法目标已被过滤`);
    t('所有手牌当一张锦囊结算（2 目标各 -1）', q1.hp === 3 && q2.hp === 3, `乙 hp=${q1.hp} 丙 hp=${q2.hp}`);
    t('所有手牌离手', p.hand.length === 0 && g.discardPile.some((c) => c.id === wz.id) && g.discardPile.some((c) => c.id === sha.id),
      `hand=${p.hand.length} discard=${g.discardPile.map((c) => c.name).join(',')}`);
    t('使用牌战报为【万箭齐发】', logHas(g, /使用 【万箭齐发】/), `logs=${logsOf(g).join(' | ')}`);
    t('不再标记「未实现」', !logHas(g, /未实现/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L10c 继往开来 选项2：需要目标的普通锦囊（过河拆桥）
  // ============================================================
  {
    startCase({
      id: 'L10c', item: '继往开来', case: '选项2：所有手牌当【过河拆桥】使用（含目标询问）',
      setup: 'seed=42；甲 手牌[继往开来,桃,闪]；乙 手牌[杀]；chooseOption→opt2；锦囊声明→guohe；目标→乙',
      assert: '出现 chooseTargets（候选=乙）；乙手牌被弃置；甲手牌用尽；日志为【过河拆桥】',
      official: OFFICIAL_L10, officialSrc: SRC_L10,
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption' && /请选择要进行的操作/.test(req.reason || '')) return 'opt2';
        if (req.type === 'chooseOption' && /请选择要发动的锦囊牌/.test(req.reason || '')) return 'guohe';
        if (req.type === 'chooseTargets' && /继往开来/.test(req.reason || '')) return [g.players[1].seat];
        if (req.type === 'chooseCardFrom') return { zone: 'hand', index: 0 };
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    const jw = C('jiwangkailai', 'heart', 6);
    const tao = C('tao', 'heart', 3);
    const shan = C('shan', 'club', 2);
    p.hand = [jw, tao, shan];
    const qCard = C('sha', 'spade', 9);
    q.hand = [qCard];
    g.deck = [C('sha', 'club', 9)];
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, []);
    const targetAsks = asksOf(g, (r) => r.type === 'chooseTargets' && /继往开来|过河拆桥/.test(r.reason || ''));
    t('选项2：出现目标询问', targetAsks.length >= 1 && targetAsks[0].candidates.includes(q.seat),
      `chooseTargets=${targetAsks.length} candidates=${targetAsks.length ? targetAsks[0].candidates : ''}`);
    t('过河拆桥结算：乙失去手牌', q.hand.length === 0 && g.discardPile.some((c) => c.id === qCard.id),
      `乙 hand=${q.hand.length} discard=${g.discardPile.map((c) => c.name).join(',')}`);
    t('所有手牌离手', p.hand.length === 0, `hand=${p.hand.length}`);
    t('使用牌战报为【过河拆桥】', logHas(g, /使用 【过河拆桥】/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L10d 继往开来 选项2：取消锦囊声明 → 不回退执行选项1
  // ============================================================
  {
    startCase({
      id: 'L10d', item: '继往开来', case: '选项2：取消锦囊声明后不执行选项1',
      setup: 'seed=42；甲 手牌[继往开来,无中,杀]；chooseOption→opt2；锦囊声明→null（取消）',
      assert: '手牌保持 2 张未被弃置；不摸牌；日志说明此牌无额外效果',
      official: OFFICIAL_L10, officialSrc: SRC_L10,
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'chooseOption' && /请选择要进行的操作/.test(req.reason || '')) return 'opt2';
        return null; // 取消锦囊声明
      },
    });
    const p = g.players[0];
    const jw = C('jiwangkailai', 'spade', 6);
    const wz = C('wuzhong', 'heart', 7);
    const sha = C('sha', 'spade', 8);
    p.hand = [jw, wz, sha];
    g.deck = [C('sha', 'club', 2), C('shan', 'club', 3), C('tao', 'club', 4)];
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, []);
    t('取消声明不回退选项1', p.hand.length === 2 && p.hand.some((c) => c.id === wz.id) && p.hand.some((c) => c.id === sha.id),
      `hand=${p.hand.length}（${p.hand.map((c) => c.name).join(',')}）`);
    t('取消声明不摸牌', !logHas(g, /摸了 .* 张牌（继往开来）/), `logs=${logsOf(g).join(' | ')}`);
    t('取消声明有说明日志', logHas(g, /无额外效果/), `logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // L9 贯石斧：官方 ae 战报（结算不变）
  // ============================================================
  {
    startCase({
      id: 'L9', item: '贯石斧', case: '发动【贯石斧】后补官方 ae 战报，结算不变',
      setup: 'seed=42；甲 装备[贯石斧♦5]、手牌[杀♠7,桃♥3]；乙 手牌[闪♣2]；甲杀乙、乙闪、甲弃[斧+桃]',
      assert: '候选含斧本身；乙 -1 体力；斧进弃牌堆；日志含 spell[27].ae 原文（发动了【贯石斧】，弃置…强制造成伤害）',
      official: OFFICIAL_L9, officialSrc: SRC_L9,
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {
      handler: (pl, req) => {
        if (req.type === 'response' && req.need === 'shan') return { cardId: g.players[1].hand[0].id };
        if (req.type === 'chooseOption' && /贯石斧/.test(req.reason || '')) return 'yes';
        if (req.type === 'chooseCards' && /贯石斧/.test(req.reason || '')) {
          const axe = g.players[0].equips.weapon;
          const other = g.players[0].hand.find((c) => c.name === 'tao');
          return [axe.id, other.id];
        }
        return null;
      },
    });
    const p = g.players[0], q = g.players[1];
    const axe = C('guanshi', 'spade', 5);
    p.equips.weapon = axe;
    const sha = C('sha', 'spade', 7);
    p.hand = [sha, C('tao', 'heart', 3)];
    q.hand = [C('shan', 'club', 2)];
    g.deck = [C('sha', 'club', 9)];
    await g.resolveSlash(p, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [q]);
    const pick = asksOf(g, (r) => r.type === 'chooseCards' && /贯石斧/.test(r.reason || ''));
    t('候选包含斧本身', pick.length === 1 && pick[0].cards.some((c) => c.id === axe.id),
      `cards=${pick[0] ? pick[0].cards.map((c) => c.name) : 'none'}`);
    t('弃斧后仍造成伤害（结算不变）', q.hp === 3, `乙 hp=${q.hp}`);
    t('斧进弃牌堆', p.equips.weapon === null && g.discardPile.some((c) => c.id === axe.id), `weapon=${p.equips.weapon}`);
    const aeLine = logsOf(g).find((x) => /发动了【贯石斧】/.test(x));
    t('日志含官方 ae 原文', !!aeLine && /强制造成伤害/.test(aeLine) && /弃置/.test(aeLine) && aeLine.includes('【桃】'),
      `aeLine=${aeLine || '(无)'}；logs=${logsOf(g).join(' | ')}`);
    endCase();
  }

  // ============================================================
  // AI 通道：真实 SGS.AI 能回答二选一与锦囊声明（不要求它选选项2）
  // ============================================================
  {
    startCase({
      id: 'AI', item: '继往开来', case: 'AI 通过统一 ask 通道收到二选一与锦囊声明',
      setup: '真实 SGS.AI(seat=0)；直接投递两条 chooseOption 请求',
      assert: 'AI 对二选一返回 opt1/opt2；对锦囊声明返回声明池内的牌名（不抛异常）',
      official: OFFICIAL_L10, officialSrc: SRC_L10,
    });
    const g = game([{ name: '甲' }, { name: '乙' }], {});
    g.agents = [new SGS.AI(g, 0, { speed: 0, aiLevel: 'normal' }), new SGS.AI(g, 1, { speed: 0, aiLevel: 'normal' })];
    g.ask = SGS.Game.prototype.ask.bind(g); // 真实路由：Game.ask → agentOf → AI.decide
    const p = g.players[0];
    p.hand = [C('wuzhong', 'heart', 7)];
    const optRes = await g.ask(p, {
      type: 'chooseOption', player: p, reason: '【继往开来】请选择要进行的操作',
      options: [{ id: 'opt1', label: '弃置所有手牌，然后摸等量张牌' }, { id: 'opt2', label: '将所有手牌当一张普通锦囊牌使用' }],
    });
    t('AI 二选一返回合法项', optRes === 'opt1' || optRes === 'opt2',
      `AI 返回=${optRes}（真实 Game.ask 路由；ai.js chooseOption 无该分支，兜底取第一项=opt1；返回 opt2 即走选项2，见 L10b）`);
    const pool = ['wanjian', 'wuzhong', 'guohe'];
    const declRes = await g.ask(p, {
      type: 'chooseOption', player: p, reason: '【继往开来】请选择要发动的锦囊牌',
      options: pool.map((n) => ({ id: n, label: '【' + D.CARDS[n].name + '】' })),
    });
    t('AI 声明锦囊返回合法项', pool.includes(declRes), `AI 返回=${declRes}`);
    endCase();
  }

  // ============================================================
  // 汇总输出
  // ============================================================
  const flat = results.flatMap((r) => r.asserts.map((a) => ({ case: r.id, ...a })));
  const failed = flat.filter((a) => !a.pass);
  const summary = {
    round: '复核12', task: 'M2 继往开来选项2 + 贯石斧战报', tag: TAG,
    generatedAt: new Date().toISOString(),
    gitHead: (() => { try { return require('child_process').execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..') }).toString().trim(); } catch (e) { return ''; } })(),
    cases: results.length,
    pass: results.filter((r) => !r.failed).length,
    fail: results.filter((r) => r.failed).length,
    asserts: flat.length, assertPass: flat.length - failed.length,
    failedAsserts: failed.map((a) => `${a.case} ${a.name}`),
    official: {
      L10: { spell: 1338, c: '继往开来', o: OFFICIAL_L10, v: '【继往开来】请选择要进行的操作', w: '请选择要发动的锦囊牌' },
      L9: { spell: 27, c: '贯石斧', o: OFFICIAL_L9, ae: OFFICIAL_L9_AE },
    },
    excludedNames: EXCLUDE_NAMES,
    casesDetail: results,
  };
  fs.mkdirSync(OUT, { recursive: true });
  const jsonPath = path.join(OUT, `result_${TAG}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2));

  console.log(`复核12 M2 继往开来选项2 + 贯石斧战报（tag=${TAG} head=${summary.gitHead}）`);
  for (const r of results) {
    console.log(`\n== ${r.id} ${r.item} :: ${r.case}`);
    for (const d of r.details) console.log('  ' + d);
  }
  console.log(`\n汇总：cases=${summary.cases} pass=${summary.pass} fail=${summary.fail} asserts=${summary.asserts} assertFail=${failed.length}`);
  if (failed.length) console.log('失败断言：\n  ' + failed.map((a) => `${a.case} ${a.name}`).join('\n  '));
  console.log(`JSON → ${jsonPath}`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('AUDIT CRASH:', e && e.stack || e);
  process.exit(2);
});
