#!/usr/bin/env node
/* 1.1.0 收尾1 · 任务 3.4 只读取证：9f_god_* 是否「同一局面换武将」
 *
 * 不启动浏览器，直接用 js/ 引擎复现 tools/finish3_gods.js 的开局参数：
 *   finish3_gods.js: ?mode=5p&screen=select&seed=3
 *   → new Game({ mode:'5p', seed:3, humanSeat:0, cardPack:'standard',
 *                packs:['标准','风','火','林','山'], mulligan:false })
 *   人类（座位 0）在 chooseGeneral 时把候选第 1 张替换为指定神将并选它（与旧脚本完全一致），
 *   冻结在人类首个 play 请求，打印座次 / 手牌 / 牌堆。
 *
 * 用法：
 *   node tools/finish1_god_seed_check.js                      # 201/203/205，同 seed=3
 *   node tools/finish1_god_seed_check.js --ids=201,202,203    # 指定神将
 *   node tools/finish1_god_seed_check.js --seed=3             # 指定同局 seed
 *   node tools/finish1_god_seed_check.js --no-independent     # 只跑同 seed，不跑独立 seed 对照
 *
 * 输出：每将一行 JSON（god / role / seats / hand / deckTop / deckLeft / turn），
 *       随后给出同 seed 两两对照和「独立 seed（每将各自开局）」对照。
 * 只读：不修改任何 js/、不跑浏览器、不写文件。
 */
'use strict';
const path = require('path');

const BASE = path.join(__dirname, '..', 'js');
[
  'skilldesc.js', 'data.js', 'game.js', 'cards.js', 'skills.js',
  'gods-a.js', 'gods-b.js', 'gods-c.js', 'ai.js',
].forEach((f) => require(path.join(BASE, f)));

const SGS = globalThis.SGS;
const D = globalThis.SGS_DATA;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ARGS = process.argv.slice(2);
function arg(name, def) {
  const hit = ARGS.find((a) => a === '--' + name || a.startsWith('--' + name + '='));
  if (!hit) return def;
  const eq = hit.indexOf('=');
  return eq >= 0 ? hit.slice(eq + 1) : true;
}
const BASE_SEED = Number(arg('seed', 3));
const IDS = String(arg('ids', '201,203,205'))
  .split(',').map((x) => Number(String(x).trim())).filter((x) => Number.isFinite(x) && x > 0);
const RUN_INDEPENDENT = arg('no-independent', false) === false;

const MODE = '5p';
const HUMAN_SEAT = 0;
const N = 5;
const PACKS = ['标准', '风', '火', '林', '山'];
const cardText = (c) => {
  if (!c) return '';
  const name = (D.sourceName && D.sourceName(c.name)) || c.name;
  const suit = (D.SUITS && D.SUITS[c.suit] && D.SUITS[c.suit].name) || c.suit;
  const rank = (D.RANK_CN && D.RANK_CN[c.rank]) || c.rank;
  return name + '/' + suit + rank;
};
const baseName = (n) => String(n || '').replace(/^(界|神|SP|谋)[·.]?/, '');

// 用相同 seed、只替换人类候选第 1 张为指定神将；行为对齐 finish3_gods.js
async function capture(gid, seed) {
  const god = D.GENERALS.find((x) => x.id === gid);
  if (!god) throw new Error('找不到神将 id=' + gid);
  const g = new SGS.Game({
    mode: MODE,
    seed,
    humanSeat: HUMAN_SEAT,
    cardPack: 'standard',
    packs: PACKS,
    dual: false,
    dualGod: false,
    mulligan: false, // main.js 正常开局传 mulligan:false（手气卡默认关闭）
    paceFactor: 0,
    onUpdate() {},
  });
  // finish3_gods.js 的截图流程会冻结引擎；这里跳过所有演出停顿
  g.pause = async () => {};

  const state = { frozen: null, error: null, replaced: false, askTypes: [], candidates: null, role: null };
  const human = {
    decide(req) {
      state.askTypes.push(req.type);
      if (req.type === 'chooseGeneral') {
        // 与旧脚本一致：只替换候选列表第 1 张，不注入其他候选、不改 seed
        req.candidates[0] = god;
        if (req.player && Array.isArray(req.player.candidates)) req.player.candidates[0] = god;
        state.replaced = true;
        state.role = req.player && req.player.role;
        state.candidates = req.candidates.map((x) => (x ? x.name : null));
        return Promise.resolve({ index: 0 });
      }
      if (req.type === 'play') {
        state.frozen = req;
        return new Promise(() => {});
      }
      // 与 finish3_gods.js 的 SGS_UI.answerPending(null) 一致：其他可选请求一律不响应
      return Promise.resolve(null);
    },
  };
  const agents = [human];
  for (let seat = 1; seat < N; seat++) agents.push(new SGS.AI(g, seat, { speed: 0 }));
  g.agents = agents;
  g.start().catch((e) => { state.error = e; });

  const end = Date.now() + 20000;
  while (!state.frozen && !state.error && Date.now() < end) await sleep(10);
  if (state.error) throw state.error;
  if (!state.frozen) {
    throw new Error('未走到人类首个 play 请求 gid=' + gid + '（已询问：' + state.askTypes.join(',') + '）');
  }

  const me = g.players[g.humanSeat];
  return {
    gid,
    seed,
    god: god.name,
    replaced: state.replaced,
    humanSeat: g.humanSeat,
    humanRole: me.role,
    candidateFirst4: (state.candidates || []).slice(0, 4),
    seats: g.players.map((p) => ({
      seat: p.seat,
      role: p.role,
      general: p.general ? p.general.name : null,
      second: p.secondGeneral ? p.secondGeneral.name : null,
      maxHp: p.maxHp,
      handCount: p.hand.length,
    })),
    hand: me.hand.map(cardText),
    deckTop: g.deck.slice(-12).map(cardText),
    deckLeft: g.deck.length,
    discard: g.discardPile.length,
    turn: g.turnCount,
    currentSeat: g.currentSeat,
  };
}

// 只比较「局面」：座次身份、其他玩家武将、手牌、牌堆顶、牌堆数、回合/当前座位。
// 人类武将按设计不同，不参与 key；人类体力随武将不同，也不参与。
function boardKey(r) {
  return JSON.stringify({
    seats: r.seats.map((s) => [s.seat, s.role, s.seat === r.humanSeat ? null : s.general,
      s.seat === r.humanSeat ? null : s.second, s.seat === r.humanSeat ? null : s.maxHp,
      s.seat === r.humanSeat ? null : s.handCount]),
    hand: r.hand,
    deckTop: r.deckTop,
    deckLeft: r.deckLeft,
    turn: r.turn,
    currentSeat: r.currentSeat,
  });
}
function sameHandDeck(a, b) {
  return a.hand.join('|') === b.hand.join('|') &&
    a.deckTop.join('|') === b.deckTop.join('|') &&
    a.deckLeft === b.deckLeft;
}
// 座次对照只比「座位身份 + 其他玩家武将」，人类武将按设计不同、体力随武将不同，不参与。
function sameSeats(a, b) {
  const strip = (r) => r.seats.map((s) => [s.seat, s.role,
    s.seat === r.humanSeat ? null : s.general, s.seat === r.humanSeat ? null : s.second,
    s.seat === r.humanSeat ? null : s.maxHp, s.seat === r.humanSeat ? null : s.handCount]);
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
}

function brief(r) {
  return {
    god: '神·' + r.god,
    role: r.humanRole,
    hand: r.hand,
    deckTop: r.deckTop.slice(0, 6),
    deckLeft: r.deckLeft,
    seats: r.seats.map((s) => s.seat + ':' + s.role + ':' + (s.general || '') + (s.second ? '+' + s.second : '')),
    turn: r.turn,
  };
}

function printPairs(results, label) {
  let anySameHandDeck = false;
  for (let i = 0; i < results.length; i++) {
    for (let j = i + 1; j < results.length; j++) {
      const a = results[i], b = results[j];
      const hd = sameHandDeck(a, b);
      const st = sameSeats(a, b);
      const full = boardKey(a) === boardKey(b);
      if (hd) anySameHandDeck = true;
      console.log('PAIR ' + label + ' ' + a.gid + '/' + b.gid +
        ' 手牌+牌堆相同=' + hd + ' 座次/其他武将相同=' + st + ' 局面key相同=' + full +
        ' （' + a.god + ' vs ' + b.god + '）');
    }
  }
  return anySameHandDeck;
}

(async () => {
  console.log('== 同 seed 复现（seed=' + BASE_SEED + '，mode=5p，humanSeat=0，packs=' + PACKS.join('/') + '）==');
  const sameSeed = [];
  for (const id of IDS) {
    const r = await capture(id, BASE_SEED);
    sameSeed.push(r);
    console.log('RUN seed=' + BASE_SEED + ' ' + JSON.stringify(brief(r)));
  }
  const sameHd = printPairs(sameSeed, 'same-seed');

  console.log('\n== 结论证据 ==');
  if (sameSeed.length >= 2 && sameHd) {
    console.log('SAME_BOARD_SAME_SEED=true —— 固定 seed 下只替换人类武将，至少两名神将的手牌与牌堆完全相同；');
    console.log('即 9f_god_* 是「同一局面换武将」，不是各自独立开局。');
  } else if (sameSeed.length >= 2) {
    console.log('SAME_BOARD_SAME_SEED=false —— 本组同 seed 下未出现完全相同的手牌+牌堆。');
  }
  console.log('座次（同 seed）：');
  sameSeed.forEach((r) => console.log('  ' + r.gid + ' ' + r.god + ': ' + r.seats.map((s) => s.seat + ':' + s.role + ':' + (s.general || '')).join(' | ')));

  if (RUN_INDEPENDENT && IDS.length) {
    console.log('\n== 独立 seed 对照（每将各自开局，seed=' + BASE_SEED + '*1000+gid）==');
    const indep = [];
    for (const id of IDS) {
      const seed = BASE_SEED * 1000 + id;
      const r = await capture(id, seed);
      indep.push(r);
      console.log('RUN seed=' + seed + ' ' + JSON.stringify(brief(r)));
    }
    const indepHd = printPairs(indep, 'independent-seed');
    console.log('INDEPENDENT_SEED_DISTINCT=' + (!indepHd));
    if (!indepHd && indep.length >= 2) {
      console.log('改法验证：每个神将使用独立 seed 后，手牌/牌堆不再完全相同。');
      console.log('建议（不改旧脚本）：finish3_gods.js 的每个神将传各自的 seed，例如 ' +
        IDS.map((id) => id + '→' + (BASE_SEED * 1000 + id)).join('，') + '。');
    }
  }

  console.log('\nJSON_EVIDENCE=' + JSON.stringify({
    seed: BASE_SEED,
    ids: IDS,
    sameSeed: sameSeed.map((r) => ({ gid: r.gid, god: r.god, hand: r.hand, deckTop: r.deckTop, deckLeft: r.deckLeft, seats: r.seats, turn: r.turn, humanRole: r.humanRole })),
    sameHandDeck: sameHd,
  }));
  process.exit(0);
})().catch((e) => {
  console.error('FAILED', e && e.stack || e);
  process.exit(1);
});
