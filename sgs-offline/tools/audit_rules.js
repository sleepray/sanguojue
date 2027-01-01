/* 只读审计脚本：受控场景验证技能/卡牌实际行为，不改引擎 */
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const base = path.join(__dirname, '..', 'js');
require(path.join(base, 'skilldesc.js'));
require(path.join(base, 'data.js'));
require(path.join(base, 'game.js'));
require(path.join(base, 'cards.js'));
require(path.join(base, 'skills.js'));
require(path.join(base, 'ai.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
let seq = 1000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name];
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color, nature: def.nature || 'normal' };
};
function P(spec, seat) {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat, name: spec.name || ('P' + seat), role: spec.role || 'loyalist', isHuman: false,
    general: { id: 999 + seat, name: spec.name || ('P' + seat), kingdom: spec.kingdom || '群', gender: spec.gender || 'male', hp: maxHp, skills: spec.skills || [], pack: 'x' },
    kingdom: spec.kingdom || '群', gender: spec.gender || 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {},
    revealed: false, givenRende: 0, slashCount: 0, skills: (spec.skills || []).slice(),
  };
}
function game(specs, opt = {}) {
  const g = new SGS.Game({ mode: opt.mode || '8p', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.players.forEach((p) => { if (p.role === 'lord') g.lordSeat = p.seat; });
  g.currentSeat = 0; g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {}; g.checkWin = () => {};
  g._asks = []; g._damages = [];
  g.handler = async () => null;
  g.ask = async (p, req) => {
    if (g.flushHooks) await g.flushHooks(); // 与 Game.ask 一致：询问前先结算待处理钩子
    req.player = p; req._askerAlive = p.alive; g._asks.push(req);
    g.pendingRequest = req; // 与 Game.ask 一致，便于断言“人类收到的 pending request”
    let r;
    try {
      r = await g.handler(p, req);
    } finally {
      g.pendingRequest = null;
    }
    if (req.type === 'chooseHiddenCard' && (r == null || r === false)) r = 0;
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || g.allCardsOf(p).find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  const od = g.damage.bind(g);
  g.damage = async (o) => { g._damages.push({ source: o.source && o.source.name, target: o.target && o.target.name, amount: o.amount }); return od(o); };
  g.rng = () => 0; // 确定性
  return g;
}
const results = [];
const skips = [];
function t(id, name, cond, detail) { results.push({ id, name, pass: !!cond, detail }); console.log((cond ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); }
function skip(id, name, detail) { skips.push({ id, name, detail }); console.log('SKIP ' + id + ' ' + name + ' :: ' + detail); }

/* ================= TEST-01：T215 环境自足 =================
 * 不再依赖外部 8899 / 已启动的 Chrome：跑 T215 时自己挑一个空闲端口
 * spawn `python3 tools/serve.py <port>`，再把 SGS_BASE_URL 传给 pause_check（无头 Chrome 由其启动），
 * 跑完（成功/失败/超时）都在 finally 里关掉服务。服务或 Chrome 起不来 → FAIL，不再 SKIP。
 */
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function startLocalServer() {
  const python = process.env.SGS_PYTHON || 'python3';
  const port = await pickFreePort();
  const child = spawn(python, [path.join(__dirname, 'serve.py'), String(port)], {
    cwd: path.join(__dirname, '..'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '', err = '', exited = false, code = null;
  child.stdout.on('data', (d) => { out += String(d); });
  child.stderr.on('data', (d) => { err += String(d); });
  child.once('exit', (c) => { exited = true; code = c; });
  child.once('error', (e) => { exited = true; code = 'spawn-error'; err += String((e && e.message) || e); });
  // 进程被信号打断时也别把 python 留在后台
  process.once('exit', () => { try { if (!exited) child.kill('SIGKILL'); } catch (e) { /* ignore */ } });
  const url = 'http://127.0.0.1:' + port + '/';
  const kill = () => { try { if (!exited) child.kill('SIGKILL'); } catch (e) { /* ignore */ } };
  const stop = async () => {
    if (exited) return;
    try { child.kill('SIGTERM'); } catch (e) { /* ignore */ }
    const t0 = Date.now();
    while (!exited && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 50));
    if (!exited) kill();
  };
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('serve.py 启动失败（exit=' + code + '）' + (err.trim().slice(0, 300) || out.trim().slice(0, 300)));
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (resp.ok) return { url, port, pid: child.pid, stop };
    } catch (e) { /* 还没起来，继续等 */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  kill();
  throw new Error('serve.py 启动超时（15s，port=' + port + '）' + (err.trim().slice(0, 300) || ''));
}
const names = (p) => p.hand.map((c) => c.name + '/' + c.suit + c.rank).join(',');

// ---- 技能语音矩阵公共工具（1.1.0 复核4）----
// 用 SGS_DATA 里真正拥有该技能的武将整张武将牌构场（不改名、不注入别人的技能）。
function realGeneralById(id) {
  const pool = [].concat(D.EXTRA_GENERALS || [], D.GENERALS || [], D.GOD_GENERALS || []);
  const g = pool.find((x) => x && x.id === id);
  return g ? JSON.parse(JSON.stringify(g)) : null;
}
function voiceGame(specs, opt) {
  const built = specs.map((sp) => {
    const gen = sp.gid ? realGeneralById(sp.gid) : null;
    return {
      name: gen ? gen.name : sp.name,
      role: sp.role,
      kingdom: gen ? gen.kingdom : sp.kingdom,
      gender: gen ? gen.gender : sp.gender,
      hp: sp.hp == null && gen ? gen.hp : sp.hp,
      maxHp: sp.maxHp == null && gen ? gen.hp : sp.maxHp,
      skills: sp.skills || (gen ? gen.skills : []),
    };
  });
  const g = game(built, opt || {});
  g.players.forEach((p, i) => {
    const sp = specs[i];
    const gen = sp.gid ? realGeneralById(sp.gid) : null;
    if (gen) { p.general = gen; p.skills = (gen.skills || []).slice(); }
    if (sp.secondGid) { const sg = realGeneralById(sp.secondGid); if (sg) p.secondGeneral = sg; }
  });
  return g;
}
function voiceReports(g, name) {
  const re = new RegExp('发动【' + name + '】');
  return (g.logs || []).filter((l) => l.type === 'skill' && re.test(l.text || ''));
}
// 断言恰好 1 条「X 发动【技能名】」的 skill 战报，且发动者正确
function checkVoice(id, g, name, owner, detail) {
  const hits = voiceReports(g, name);
  const prefix = owner ? (g.nameOf(owner) + ' 发动【' + name + '】') : null;
  const ok = hits.length === 1 && (!prefix || String(hits[0].text).indexOf(prefix) === 0);
  t(id, (detail || name) + '：恰好 1 条技能战报且发动者正确', ok,
    '命中=' + hits.length + ' 文本=' + (hits.map((h) => h.text).join('|') || '无') + (prefix ? ' 期望前缀=' + prefix : ''));
  return hits;
}
function lastUseRecent(g, card) {
  return (g.recent || []).filter((r) => r.kind === 'use' && (!card || r.card === card)).pop() || null;
}
// 语音事件（use/respond 同属卡牌语音来源；救人另有 rescue save）
function lastVoiceRecent(g, card) {
  return (g.recent || []).filter((r) => (r.kind === 'use' || r.kind === 'respond') && (!card || r.card === card)).pop() || null;
}
function lastRescueSave(g) {
  return (g.recent || []).filter((r) => r.kind === 'rescue' && r.phase === 'save').pop() || null;
}

(async () => {
  // T1 再起：红桃应弃、非红桃应获得
  {
    const g = game([{ name: '孟获', skills: ['zaiqi'], hp: 1, maxHp: 4 }]);
    g.deck = [C('shan', 'diamond', 3), C('tao', 'heart', 2), C('tao', 'heart', 1)];
    g.handler = async (p, req) => req.type === 'chooseOption' ? 'yes' : null;
    await g.skillDrawPhase(g.players[0]);
    t('T1', '再起红桃处置', g.players[0].hand.length === 1 && g.players[0].hand[0].suit !== 'heart' && g.players[0].hp === 3, '官方应弃红桃、获得非红桃；实际手牌=' + (names(g.players[0]) || '空') + '，hp=' + g.players[0].hp);
  }
  // T2 行殇：曹丕应获得死者所有牌
  {
    const g = game([{ name: '曹丕', skills: ['xingshang'], role: 'lord' }, { name: '死者', skills: [], role: 'rebel' }]);
    const deadCard = C('sha', 'spade', 7);
    g.players[1].hand = [deadCard];
    g.handler = async (p, req) => (/行殇/.test(req.reason || '') && req.type === 'chooseOption') ? 'yes' : null;
    await g.kill(g.players[1], g.players[0]);
    const got = g.players[0].hand.some((c) => c.id === deadCard.id);
    t('T2', '行殇触发者', got, '其他角色死亡时曹丕应获得其牌；实际是否拿到死者那张=' + got + '，曹丕手牌=' + g.players[0].hand.length);
  }
  // T3 狂骨：魏延造成伤害应回复；受伤不应回复
  {
    const g = game([{ name: '魏延', skills: ['kuanggu'], hp: 2, maxHp: 4 }, { name: '甲', skills: [] }]);
    await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
    const afterDeal = g.players[0].hp;
    g.players[0].hp = 2; g.players[1].hp = 4;
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    const afterTaken = g.players[0].hp;
    t('T3', '狂骨触发方向', afterDeal === 3 && afterTaken === 1, '官方：魏延造成伤害才回血。实际造成伤害后hp=' + afterDeal + '（应3），受伤后hp=' + afterTaken + '（应1）');
  }
  // T4 不屈：周泰0血不应死亡
  {
    const g = game([{ name: '周泰', skills: ['buqu'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    g.deck = [C('sha', 'spade', 1), C('shan', 'heart', 2), C('sha', 'club', 3)];
    g.handler = async (p, req) => null;
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    t('T4', '不屈挡死', g.players[0].alive === true, '官方：不屈判定成功则不死亡（hp≤0但存活）。实际 alive=' + g.players[0].alive + '，hp=' + g.players[0].hp);
  }
  // T5 悲歌：任意角色受杀伤害都应可触发
  {
    const g = game([{ name: '蔡文姬', skills: ['beige'] }, { name: '受害者', skills: [] }, { name: '凶手', skills: [] }]);
    g.players[0].hand = [C('shan', 'heart', 2)];
    await g.damage({ source: g.players[2], target: g.players[1], amount: 1, card: C('sha', 'spade', 7) });
    const asked = g._asks.some((r) => /悲歌/.test(r.reason || ''));
    t('T5', '悲歌触发范围', asked, '官方：一名角色受到杀伤害即可发动。实际是否询问悲歌=' + asked);
  }
  // T6 放逐：X=已损失体力，目标应为其他角色
  {
    // 注意：需为“未致死”的受伤（致命伤害会先进入濒死/阵亡，不再触发受伤后技能）
    const g = game([{ name: '曹丕', skills: ['fangzhu'], hp: 2, maxHp: 4 }, { name: '甲', skills: [] }]);
    for (let i = 0; i < 8; i++) g.deck.push(C('sha', 'spade', 7));
    let targetCands = null;
    g.handler = async (p, req) => {
      if (/放逐/.test(req.reason || '') && req.type === 'chooseOption') return 'yes';
      if (req.type === 'chooseTargets' && /放逐/.test(req.reason || '')) { targetCands = req.candidates; return [1]; }
      return null;
    };
    const before = g.players[1].hand.length;
    await g.damage({ source: null, target: g.players[0], amount: 1 });
    const drawn = g.players[1].hand.length - before;
    t('T6', '放逐X与目标', drawn === 3 && targetCands && targetCands.indexOf(0) < 0, '官方：X=已损失体力(此处3)，目标为一名其他角色。实际摸=' + drawn + '，候选=' + JSON.stringify(targetCands));
  }
  // T7 好施：摸牌阶段才发动，play 阶段设置后新回合是否保留
  {
    const g = game([{ name: '鲁肃', skills: ['haoshi'] }]);
    const acts = g.buildPlayActions(g.players[0]);
    const act = acts.find((a) => a.skill === 'haoshi');
    let hasAct = !!act;
    if (act) await g.executeAction(g.players[0], act);
    const flagInPlay = !!g.players[0].flags.haoshi;
    g.players[0].flags = {}; // 新回合 takeTurn 会重置 flags
    const before = g.players[0].hand.length;
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10)];
    g.handler = async () => null;
    const handled = await g.skillDrawPhase(g.players[0]);
    const drawn = g.players[0].hand.length - before;
    t('T7', '好施时机', !hasAct && flagInPlay === false, '官方：摸牌阶段发动。实际play阶段动作=' + hasAct + '，flag=' + flagInPlay + '，新回合摸牌=' + drawn + '，handled=' + handled);
  }
  // T8 天义：赢后次数+1/无距离，输后禁杀
  {
    const g = game([{ name: '太史慈', skills: ['tianyi'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], t0 = g.players[1];
    p.hand = [C('sha', 'spade', 10)]; t0.hand = [C('sha', 'heart', 5)];
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g.useSkillAction(p, { skill: 'tianyi', cards: [], targets: [1] });
    const winFlag = p.flags.tianyiWin;
    p.slashCount = 1;
    const canAfterWin = g.canUseSlash(p);
    p.flags = {}; p.slashCount = 0; p.hand = [C('sha', 'spade', 5)]; t0.hand = [C('sha', 'heart', 10)];
    await g.useSkillAction(p, { skill: 'tianyi', cards: [], targets: [1] });
    const loseFlag = p.flags.tianyiLose;
    const canAfterLose = g.canUseSlash(p);
    t('T8', '天义胜负效果', winFlag === true && canAfterWin === true && loseFlag === true && canAfterLose === false,
      '赢后应可再杀：canUseSlash=' + canAfterWin + '（应true）；输后应禁杀：canUseSlash=' + canAfterLose + '（应false）');
  }
  // T9 屯田：田应减距离；仅回合外触发
  {
    const g = game([{ name: '邓艾', skills: ['tuntian'] }, { name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }, { name: '丁', skills: [] }]);
    const d0 = g.distance(g.players[0], g.players[3]);
    g.players[0].marks.tian = [C('sha', 'spade', 2), C('sha', 'club', 3), C('sha', 'club', 4)];
    const d3 = g.distance(g.players[0], g.players[3]);
    g.currentSeat = 0; // 邓艾自己的回合
    g.deck = [C('sha', 'spade', 7)];
    const before = g.players[0].marks.tian.length;
    await g.afterLoseCardsHook(g.players[0], [C('shan', 'heart', 2)]);
    const inTurnGain = g.players[0].marks.tian.length - before;
    t('T9', '屯田距离与回合外', d3 === Math.max(1, d0 - 3) && inTurnGain === 0, '3田后距离应2→1（实际' + d0 + '→' + d3 + '）；自己回合失去牌不应得田（实际+' + inTurnGain + '）');
  }
  // T10 丈八蛇矛
  {
    const g = game([{ name: '张飞', skills: [] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.equips.weapon = C('zhangba', 'spade', 12);
    p.hand = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    const acts = g.buildPlayActions(p);
    const act = acts.find((a) => a.skill === 'zhangba');
    if (act) await g.executeAction(p, Object.assign({}, act, { cards: p.hand.map((c) => c.id), targets: [1] }));
    const unimplemented = g.logs.some((l) => /暂未实现/.test(l.text));
    t('T10', '丈八蛇矛转换', act && !unimplemented, '官方：两张手牌当杀。实际动作=' + !!act + '，日志未实现=' + unimplemented + '，目标hp=' + g.players[1].hp);
  }
  // T11 酒池花色
  {
    const conv = SGS.CONVERSIONS.find((c) => c.skill === 'jiuchi');
    const spade = conv.test(C('sha', 'spade', 5)), club = conv.test(C('sha', 'club', 5));
    t('T11', '酒池花色', spade === true && club === false, '官方：黑桃手牌当酒。实际黑桃=' + spade + '，梅花=' + club);
  }
  // T12 暴虐判定花色
  {
    const g = game([{ name: '董卓', skills: ['baonue'], role: 'lord', kingdom: '群', maxHp: 8, hp: 3 }, { name: '群甲', skills: [], kingdom: '群' }, { name: '乙', skills: [] }]);
    g.deck = [C('sha', 'club', 7)];
    g.handler = async (p, req) => { if (/暴虐/.test(req.reason || '')) return 'yes'; return null; };
    await g.damage({ source: g.players[1], target: g.players[2], amount: 1 });
    t('T12', '暴虐判定花色', g.players[0].hp === 3, '官方：判定为黑桃才回复。梅花判定后实际hp=' + g.players[0].hp + '（应3）');
  }
  // T13 断粮距离（3.7.4 官方版，复核13 K1；旧「距离2放宽」已删除）：
  // 距离 1 照常；对手牌数不小于徐晃手牌数的角色无距离限制；距离>1 且目标手牌更少时不可选。
  {
    const g = game([{ name: '徐晃', skills: ['duanliang'] }, { name: '乙' }, { name: '丙' }, { name: '丁' }, { name: '戊' }, { name: '己' }]);
    const p = g.players[0], b = g.players[1], c = g.players[3], d = g.players[4];
    p.hand = [C('sha', 'spade', 7), C('shan', 'club', 8)];
    b.hand = [];
    c.hand = [C('shan', 'heart', 2), C('sha', 'club', 9), C('shan', 'diamond', 4)];
    d.hand = [C('shan', 'heart', 5)];
    const tg = g.legalTargetsFor(p, 'bingliang', 'duanliang', [C('sha', 'spade', 7)]);
    t('T13', '断粮距离1可选', tg.includes(b.seat),
      '徐晃手牌=' + p.hand.length + '，乙手牌=' + b.hand.length + '，距离=' + g.distance(p, b) + '，可选=' + JSON.stringify(tg));
    t('T13b', '断粮远处手牌多可选', tg.includes(c.seat),
      '丙距离=' + g.distance(p, c) + '，手牌=' + c.hand.length + '>=' + p.hand.length + '，可选=' + JSON.stringify(tg));
    t('T13c', '断粮远处手牌少不可选', !tg.includes(d.seat),
      '丁距离=' + g.distance(p, d) + '，手牌=' + d.hand.length + '<' + p.hand.length + '，可选=' + JSON.stringify(tg));
  }
  // T14 奇才兵粮无距离
  {
    const g = game([{ name: '黄月英', skills: ['jizhi', 'qicai'] }, { name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }]);
    const tg = g.legalTargetsFor(g.players[0], 'bingliang', null, null);
    t('T14', '奇才兵粮距离', tg.indexOf(2) >= 0 || tg.indexOf(3) >= 0, '官方：奇才令锦囊无距离限制。实际可选=' + JSON.stringify(tg));
  }
  // T15 裸衣决斗伤害
  {
    const g = game([{ name: '许褚', skills: ['luoyi'] }, { name: '甲', skills: [] }]);
    g.players[0].damageBonus = 1;
    g.handler = async (p, req) => req.type === 'response' ? null : null;
    await g.resolveDuel(g.players[0], { id: -9, name: 'juedou', type: 'trick', suit: 'none', rank: 0, color: 'none', cards: [] }, g.players[1]);
    const d = g._damages[g._damages.length - 1];
    t('T15', '裸衣决斗+1', d && d.amount === 2, '官方：裸衣本回合杀/决斗伤害+1。实际决斗伤害=' + (d && d.amount));
  }
  // T16 白银狮子失去时回血
  {
    const g = game([{ name: '甲', skills: [], hp: 2, maxHp: 4 }]);
    const p = g.players[0];
    const armor = C('baiyinshizi', 'club', 1);
    p.equips.armor = armor;
    p.equips.armor = null; g.toDiscard([armor]); await g.afterLoseCards(p, [armor]);
    const afterLose = p.hp;
    const armor2 = C('baiyinshizi', 'club', 1); p.equips.armor = armor2;
    await g.installEquip(p, C('bagua', 'spade', 2));
    t('T16', '白银狮子失去回血', afterLose === 3, '官方：失去此牌回复1点。实际被弃置后hp=' + afterLose + '（应3）；替换装备时才回血=' + p.hp);
  }
  // T17 洛神判定可被鬼才改判
  {
    const g = game([{ name: '甄姬', skills: ['luoshen'] }, { name: '司马懿', skills: ['guicai'] }]);
    g.players[1].hand = [C('sha', 'club', 3)];
    g.deck = [C('sha', 'spade', 7), C('sha', 'heart', 9)];
    g.handler = async (p, req) => { if (req.type === 'chooseOption') return 'no'; return null; };
    await g.skillLuoshen(g.players[0]);
    const guicaiAsked = g._asks.some((r) => /鬼才/.test(r.reason || ''));
    t('T17', '洛神判定改判', guicaiAsked, '官方：洛神是判定，鬼才可改。实际是否询问鬼才=' + guicaiAsked);
  }
  // T18 延时锦囊生效时可无懈
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[1].hand = [C('wuxie', 'spade', 11)];
    const lebu = C('lebu', 'spade', 6); lebu.type = 'delayed';
    g.players[0].judges = [lebu];
    g.deck = [C('sha', 'spade', 7)];
    g.handler = async () => null;
    await g.phaseJudge(g.players[0]);
    const wuxieAsked = g._asks.some((r) => r.need === 'wuxie');
    t('T18', '延时锦囊无懈窗口', wuxieAsked, '官方：延时锦囊生效前可用无懈。实际是否询问无懈=' + wuxieAsked);
  }
  // T19 神速阶段与模式
  {
    const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '甲', skills: [] }]);
    const acts = g.buildPlayActions(g.players[0]);
    const inPlay = !!acts.find((a) => a.skill === 'shensu');
    const g2 = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '甲', skills: [] }]);
    g2.players[0].hand = [C('sha', 'spade', 7)];
    g2.players[0].equips.weapon = C('qinglong', 'spade', 5);
    g2.deck = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    let opts = null;
    g2.handler = async (p, req) => { if (req.type === 'chooseOption') { opts = opts || req.options.map((o) => o.id); return 'no'; } return null; };
    await g2.skillPhaseStart(g2.players[0]);
    t('T19', '神速时机与模式', inPlay === false, '官方：神速只在判定/出牌阶段开始触发，且有模式2（弃装备）。实际play阶段出现=' + inPlay + '，准备阶段选项=' + JSON.stringify(opts));
  }
  // T20 涅槃限定技
  {
    const g = game([{ name: '庞统', skills: ['niepan'], hp: 1, maxHp: 4 }]);
    g.handler = async (p, req) => /涅槃/.test(req.reason || '') ? 'yes' : null;
    g.players[0].hp = 0;
    await g.dying(g.players[0], null);
    const first = g.players[0].hp;
    g.players[0].used = {}; // 新回合 takeTurn 清空 used
    g.players[0].hp = 0;
    await g.dying(g.players[0], null);
    const second = g.players[0].hp;
    t('T20', '涅槃限定一次', first === 3 && second === 0, '官方：限定技全场一次。实际第一次复活hp=' + first + '，清空used后第二次hp=' + second + '（应0=不可再发动）');
  }
  // T21 红颜：黑桃判定视为红桃
  {
    const g = game([{ name: '小乔', skills: ['tianxiang', 'hongyan'] }, { name: '甲', skills: [] }]);
    const lebu = C('lebu', 'spade', 6); lebu.type = 'delayed';
    g.players[0].judges = [lebu];
    g.deck = [C('sha', 'spade', 5)];
    g.handler = async () => null;
    await g.phaseJudge(g.players[0]);
    t('T21', '红颜改判花色', g.players[0].skip.play !== true, '官方：小乔黑桃牌视为红桃。黑桃判定后实际skip.play=' + g.players[0].skip.play + '（应false）');
  }
  // T22 克己：响应打出杀后不可发动
  {
    const g = game([{ name: '吕蒙', skills: ['keji'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10), C('sha', 'spade', 11), C('sha', 'club', 12)];
    g.handler = async (pl, req) => { if (req.type === 'response' && req.options && req.options.length) return { cardId: req.options[0].cardId }; return 'no'; };
    await g.askForSha(p, { reason: 'test' });
    const marked = p.flags.usedSha === true && p.slashCount === 0; // 打出【杀】只影响克己，不占使用次数
    let kejiAsked = false;
    g.handler = async (pl, req) => { if (/克己/.test(req.reason || '')) { kejiAsked = true; return 'yes'; } return null; };
    await g.phaseDiscard(p);
    const skipped = g.logs.some((l) => /克己/.test(l.text || ''));
    t('T22', '克己响应杀', marked && kejiAsked === false && !skipped, '官方：使用或打出过杀即不可克己。打出标记=' + marked + '（应true），仍跳过弃牌=' + skipped + '（应false）');
  }
  // T23 连营只应因失去手牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'] }]);
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    const p = g.players[0];
    p.hand = []; const armor = C('bagua', 'spade', 2); p.equips.armor = armor; p.equips.armor = null;
    await g.afterLoseCards(p, [armor]);
    t('T23', '连营触发条件', p.hand.length === 0, '官方：失去最后的手牌才摸。实际失去装备后手牌=' + p.hand.length + '（应0）');
  }
  // T24 急救/武圣 装备区红牌
  {
    const g = game([{ name: '华佗', skills: ['jijiu'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    g.players[0].equips.weapon = C('sha', 'heart', 7);
    g.currentSeat = 1;
    g.handler = async (p, req) => {
      if (req.type === 'response' && req.need === 'tao' && req.options && req.options.length) return { cardId: req.options[0].cardId, as: 'tao', skill: req.options[0].skill };
      return null;
    };
    const r = await g.askForPeach(g.players[0], g.players[1]);
    const g2 = game([{ name: '关羽', skills: ['wusheng'] }, { name: '甲', skills: [] }]);
    g2.players[0].equips.weapon = C('sha', 'diamond', 6);
    const shaOpts = g2.shaOptions(g2.players[0]);
    t('T24', '急救/武圣装备区', r !== null && shaOpts.length > 0, '官方：红色牌/红色装备可转化。实际急救可用=' + (r !== null) + '，武圣响应选项=' + shaOpts.length);
  }
  // T25 挑衅方向
  {
    const g = game([{ name: '姜维', skills: ['tiaoxin'] }, { name: '甲' }, { name: '乙', skills: [] }, { name: '丙' }, { name: '丁' }]);
    g.players[2].equips.weapon = C('qilin', 'heart', 5); // 攻击范围5
    const acts = g.buildPlayActions(g.players[0]);
    const act = acts.find((a) => a.skill === 'tiaoxin');
    t('T25', '挑衅目标方向', act && act.targetCandidates.indexOf(2) >= 0, '官方：目标攻击范围包含姜维即可。实际候选=' + (act ? JSON.stringify(act.targetCandidates) : 'null'));
  }
  // T26 制霸方向
  {
    const g = game([{ name: '孙策', skills: ['jiang', 'hunzi', 'zhiba'] }, { name: '张飞', skills: [] }]);
    const acts = g.buildPlayActions(g.players[0]);
    const act = acts.find((a) => a.skill === 'zhiba');
    t('T26', '制霸发动方', !act, '官方：由其他吴势力角色发起，孙策不应有主动动作。实际动作=' + (act ? JSON.stringify(act.targetCandidates) : 'null'));
  }
  // T27 巧变移动牌
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    const armor = C('bagua', 'spade', 2);
    q.equips.armor = armor;
    p.hand = [C('sha', 'spade', 7)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) return 'play';
      if (req.type === 'chooseTargets') return [1];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.useSkillAction(p, { skill: 'qiaobian', cards: [p.hand[0].id], targets: [] });
    const inHand = p.hand.some((c) => c.id === armor.id);
    const inDiscard = g.discardPile.some((c) => c.id === armor.id);
    const onField = q.equips.armor && q.equips.armor.id === armor.id;
    t('T27', '巧变移动牌归属', onField || inHand || inDiscard, '官方：移动场上一张牌到另一角色区域。实际：原区=' + !!onField + '，张郃手牌=' + inHand + '，弃牌堆=' + inDiscard + '（三处皆无=牌凭空消失）');
  }
  // T28 缔盟费用
  {
    const g = game([{ name: '鲁肃', skills: ['haoshi', 'dimeng'] }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], a = g.players[1], b = g.players[2];
    p.hand = [C('sha', 'spade', 7)];
    for (let i = 0; i < 4; i++) a.hand.push(C('shan', 'heart', 2));
    b.hand = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => { if (req.type === 'chooseCards') return [req.cards[0].id]; return null; };
    await g.useSkillAction(p, { skill: 'dimeng', cards: [], targets: [1, 2] });
    const swapped = a.hand.length === 1 && b.hand.length === 4;
    t('T28', '缔盟费用钳制', swapped === false, '官方：须弃X张(X=手牌差3)，不足则不能发动。实际仅1张就完成交换=' + swapped);
  }
  // T29 乱武最近目标按距离
  {
    const g = game([{ name: '贾诩', skills: ['wansha', 'luanwu', 'weimu'] }, { name: '甲', skills: [] }, { name: '乙' }, { name: '丙' }, { name: '丁' }]);
    g.players[3].equips.defhorse = C('dilu', 'club', 5); // seat3 与 seat2 距离+1
    const nearest = g.nearestPlayers(g.players[2]).map((q) => q.seat);
    const byDist = g.alivePlayers.filter((q) => q.seat !== 2).map((q) => ({ s: q.seat, d: g.distance(g.players[2], q) })).sort((x, y) => x.d - y.d);
    const minSeats = byDist.filter((x) => x.d === byDist[0].d).map((x) => x.s);
    const chosen = nearest[0];
    t('T29', '乱武最近角色', minSeats.indexOf(chosen) >= 0, '官方：对距离最近者出杀。实际实现固定选nearest[0]=' + chosen + '，真正最近=' + JSON.stringify(minSeats) + '（nearest=' + JSON.stringify(nearest) + '）');
  }
  // T30 铁索传导
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[0].chained = true; g.players[1].chained = true;
    await g.damage({ source: null, target: g.players[0], amount: 1, nature: 'fire' });
    t('T30', '铁索属性传导', g.players[1].hp === 3, '官方：横置角色同受属性伤害。实际乙hp=' + g.players[1].hp + '（应3）');
  }
  // T31 藤甲/白银
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[0].equips.armor = C('tengjia', 'spade', 2);
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1, nature: 'fire' });
    const tengjiaHp = g.players[0].hp;
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g2.players[0].equips.armor = C('baiyinshizi', 'club', 1);
    await g2.damage({ source: g2.players[1], target: g2.players[0], amount: 3, nature: 'normal' });
    t('T31', '藤甲火伤+1/白银减伤', tengjiaHp === 2 && g2.players[0].hp === 3, '藤甲应4-2=2（实际' + tengjiaHp + '）；白银应4-1=3（实际' + g2.players[0].hp + '）');
  }
  // T32 酒/古锭刀/仁王盾
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[0].drank = 1;
    await g.resolveSlash(g.players[0], C('sha', 'spade', 7), [g.players[1]]);
    const jiuDmg = g._damages[g._damages.length - 1].amount;
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g2.players[0].equips.weapon = C('gudingdao', 'spade', 1);
    await g2.resolveSlash(g2.players[0], C('sha', 'spade', 7), [g2.players[1]]);
    const gdDmg = g2._damages[g2._damages.length - 1].amount;
    const g3 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g3.players[1].equips.armor = C('renwang', 'club', 2);
    await g3.resolveSlash(g3.players[0], C('sha', 'spade', 7), [g3.players[1]]);
    t('T32', '酒/古锭刀/仁王盾', jiuDmg === 2 && gdDmg === 2 && g3.players[1].hp === 4, '酒杀=' + jiuDmg + '(应2)，古锭刀=' + gdDmg + '(应2)，仁王盾后hp=' + g3.players[1].hp + '(应4)');
  }
  // T33 黄天次数
  {
    const g = game([{ name: '张角', skills: ['leiji', 'guidao', 'huangtian'], role: 'lord', kingdom: '群', hp: 3, maxHp: 3 }, { name: '群甲', skills: [], kingdom: '群' }]);
    const p = g.players[1];
    p.hand = [C('shan', 'heart', 2), C('shan', 'diamond', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'play') return { action: req.actions.find((a) => a.skill === 'huangtian') };
      if (req.needsCards) return { cards: [req.needsCards.filterCards ? req.needsCards.filterCards[0] : p.hand[0].id] };
      if (req.type === 'chooseCards') return [req.cards[0].id];
      return null;
    };
    const acts1 = g.buildPlayActions(p);
    const a1 = acts1.find((a) => a.skill === 'huangtian');
    if (a1) await g.executeAction(p, Object.assign({}, a1, { cards: [p.hand[0].id], targets: [] }));
    const acts2 = g.buildPlayActions(p);
    const a2 = acts2.find((a) => a.skill === 'huangtian');
    t('T33', '黄天限一次', !a2, '官方：出牌阶段限一次。实际第二次仍可发动=' + !!a2);
  }
  // T34 白银狮子古锭刀 combo? 跳过
  // T35 集智/奇才/铁骑 快速功能检查
  {
    const g = game([{ name: '黄月英', skills: ['jizhi', 'qicai'] }]);
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10)];
    const before = g.players[0].hand.length;
    await g.useVirtualCard(g.players[0], [C('wuzhong', 'heart', 7)], 'wuzhong', null, []);
    const after = g.players[0].hand.length;
    t('T35', '集智摸牌', after - before === 3, '官方：使用普通锦囊摸1，无中再摸2。实际净增=' + (after - before) + '(应3)');
  }

  // ================= 第二批：卡牌与高频技能 =================
  // T36 天香（3.7.4 a=382 新版）：受到伤害时弃一张红桃手牌，防止此伤害并选择一名其他角色，
  // 由小乔选择令其：1.受到伤害来源的1点伤害并摸X张牌（X=其已损失体力，至多5）；
  // 2.失去1点体力并获得弃置的牌。旧版「整次转移伤害+摸已损体力」应被这些断言判 FAIL。
  {
    const g = game([{ name: '小乔', skills: ['tianxiang', 'hongyan'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1], src = g.players[2];
    p.hand = [C('tao', 'heart', 3), C('shan', 'diamond', 4)];
    q.hp = 4; q.maxHp = 5;
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8), C('shan', 'heart', 9), C('shan', 'diamond', 10), C('tao', 'club', 11), C('sha', 'heart', 12)];
    let effectAskSeat = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /天香/.test(req.reason || '')) {
        if (req.options && req.options.some((o) => String(o.id) === '1')) { effectAskSeat = req.player.seat; return '1'; }
        return 'yes';
      }
      if (req.type === 'chooseCards' && /天香/.test(req.reason || '')) return [req.cards[0].id];
      if (req.type === 'chooseTargets' && /天香/.test(req.reason || '')) return [1];
      return null;
    };
    await g.damage({ source: src, target: p, amount: 2 });
    t('T36', '天香新版：防止伤害+选项1（1点伤害并摸X）',
      p.hp === 3 && p.hand.length === 1 && q.hp === 3 && q.hand.length === 2 && effectAskSeat === 0 && g._damages.length === 2,
      '小乔hp=' + p.hp + '(应3=伤害被防止)，甲hp=' + q.hp + '(应3：只受来源1点而非原伤害2)，甲摸牌=' + q.hand.length +
      '(应2=已损体力5-3)，二选一询问给小乔=' + (effectAskSeat === 0) + '，damage次数=' + g._damages.length + '(应2=原伤害+选项1)');
  }
  // K2-a 天香选项1：X 为该目标「受到1点伤害后」的已损体力，且至多为 5
  {
    const g = game([{ name: '小乔', skills: ['tianxiang', 'hongyan'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1], src = g.players[2];
    p.hand = [C('tao', 'heart', 3)];
    q.hp = 2; q.maxHp = 9; // 受1点后已损 8，应封顶 5
    g.deck = Array.from({ length: 8 }, (_, i) => C('shan', 'heart', i + 2));
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /天香/.test(req.reason || '')) {
        if (req.options && req.options.some((o) => String(o.id) === '1')) return '1';
        return 'yes';
      }
      if (req.type === 'chooseCards' && /天香/.test(req.reason || '')) return [req.cards[0].id];
      if (req.type === 'chooseTargets' && /天香/.test(req.reason || '')) return [1];
      return null;
    };
    await g.damage({ source: src, target: p, amount: 1 });
    t('K2-a', '天香选项1：X=目标已损体力且至多5',
      p.hp === 3 && q.hp === 1 && q.hand.length === 5,
      '小乔hp=' + p.hp + '(应3)，甲hp=' + q.hp + '(应1)，甲摸牌=' + q.hand.length + '(应5=9-1后已损8 封顶5)');
  }
  // K2-b 天香选项2：目标失去 1 点体力（不是受到伤害）并获得小乔弃置的那张牌
  {
    const g = game([{ name: '小乔', skills: ['tianxiang', 'hongyan'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1], src = g.players[2];
    const heart = C('tao', 'heart', 3);
    p.hand = [heart];
    q.hp = 3; q.maxHp = 4;
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /天香/.test(req.reason || '')) {
        if (req.options && req.options.some((o) => String(o.id) === '2')) return '2';
        return 'yes';
      }
      if (req.type === 'chooseCards' && /天香/.test(req.reason || '')) return [req.cards[0].id];
      if (req.type === 'chooseTargets' && /天香/.test(req.reason || '')) return [1];
      return null;
    };
    await g.damage({ source: src, target: p, amount: 2 });
    const gained = q.hand.some((c) => c.id === heart.id);
    t('K2-b', '天香选项2：目标失去1体力并获得弃置的牌',
      p.hp === 3 && q.hp === 2 && gained && q.hand.length === 1 && !g.discardPile.some((c) => c.id === heart.id) && g._damages.length === 1,
      '小乔hp=' + p.hp + '(应3=伤害被防止)，甲hp=' + q.hp + '(应2=失去1体力)，甲获得弃置牌=' + gained +
      '，甲手牌=' + q.hand.map((c) => c.name).join(',') + '，弃牌堆仍有弃牌=' + g.discardPile.some((c) => c.id === heart.id) +
      '，damage次数=' + g._damages.length + '(应1=只有被防止的原伤害，选项2不是伤害)');
  }
  // T37 方天画戟
  {
    const specs = [{ name: '甲', skills: [] }]; for (let i = 0; i < 4; i++) specs.push({ name: '乙' + i, skills: [] });
    const g = game(specs);
    const p = g.players[0];
    p.equips.weapon = C('fangtian', 'diamond', 12);
    p.hand = [C('sha', 'spade', 7)];
    const act = g.buildPlayActions(p).find((a) => a.kind === 'card' && a.as === 'sha');
    t('T37', '方天画戟多目标', act && act.maxTargets === 3, '最后手牌方天杀应可指定至多3目标。实际maxTargets=' + (act && act.maxTargets));
  }
  // T38 贯石斧
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.equips.weapon = C('guanshi', 'diamond', 5);
    p.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    q.hand = [C('shan', 'diamond', 2)];
    g.handler = async (pl, req) => {
      if (pl.seat === 1 && req.type === 'response' && req.options && req.options.length) return { cardId: req.options[0].cardId };
      if (pl.seat === 0 && req.type === 'chooseOption' && /贯石斧/.test(req.reason || '')) return 'yes';
      if (pl.seat === 0 && req.type === 'chooseCards') return req.cards.slice(0, 2).map((c) => c.id);
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    t('T38', '贯石斧强制命中', q.hp === 3, '闪后弃两张应仍造成伤害。实际乙hp=' + q.hp + '(应3)');
  }
  // T39 青龙偃月刀
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.equips.weapon = C('qinglong', 'spade', 5);
    p.hand = [C('sha', 'club', 8)];
    q.hand = [C('shan', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (pl.seat === 1 && req.type === 'response' && req.options && req.options.length) return { cardId: req.options[0].cardId };
      if (pl.seat === 0 && req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    t('T39', '青龙偃月刀二次杀', q.hp === 3, '闪后应可再杀。实际乙hp=' + q.hp + '(应3)，slashCount=' + p.slashCount + '，canUseSlash=' + g.canUseSlash(p));
  }
  // T40 寒冰剑
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.equips.weapon = C('hanbing', 'spade', 2);
    q.hand = [C('shan', 'heart', 2), C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (pl.seat === 0 && req.type === 'chooseOption' && /寒冰剑/.test(req.reason || '')) return 'yes';
      if (pl.seat === 0 && req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    t('T40', '寒冰剑防止伤害', q.hp === 4 && q.hand.length === 0, '应防止伤害并弃2牌。实际乙hp=' + q.hp + '(应4)，手牌=' + q.hand.length + '(应0)');
  }
  // T41 麒麟弓
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.equips.weapon = C('qilin', 'heart', 5);
    q.equips.defhorse = C('dilu', 'club', 5);
    g.handler = async (pl, req) => {
      if (pl.seat === 0 && req.type === 'chooseOption' && /麒麟弓/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    t('T41', '麒麟弓弃坐骑', q.hp === 3 && q.equips.defhorse === null, '应弃坐骑并造成伤害。实际乙hp=' + q.hp + '(应3)，坐骑=' + !!q.equips.defhorse);
  }
  // T42 八卦阵
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const q = g.players[1];
    q.equips.armor = C('bagua', 'spade', 2);
    g.deck = [C('shan', 'heart', 2)]; // 红
    g.handler = async (pl, req) => {
      if (pl.seat === 1 && req.type === 'chooseOption' && /八卦阵/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.resolveSlash(g.players[0], C('sha', 'spade', 7), [q]);
    t('T42', '八卦阵判定闪', q.hp === 4, '红色判定应视为闪。实际乙hp=' + q.hp + '(应4)');
  }
  // T43 藤甲免南蛮
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const q = g.players[1];
    q.equips.armor = C('tengjia', 'spade', 2);
    await g.resolveAOE(g.players[0], { id: -30, name: 'nanman', type: 'trick', suit: 'spade', color: 'black', cards: [] }, [q], 'sha', 1);
    t('T43', '藤甲免南蛮', q.hp === 4, '官方：南蛮对藤甲无效。实际乙hp=' + q.hp + '(应4)');
  }
  // T44 乐/兵粮/闪电判定
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const lebu = C('lebu', 'spade', 6); lebu.type = 'delayed';
    p.judges = [lebu]; g.deck = [C('tao', 'heart', 3)];
    g.handler = async () => null;
    await g.phaseJudge(p);
    const lebuOk = p.skip.play !== true;
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const b = C('bingliang', 'spade', 10); b.type = 'delayed';
    g2.players[0].judges = [b]; g2.deck = [C('sha', 'club', 7)];
    await g2.phaseJudge(g2.players[0]);
    const blOk = g2.players[0].skip.draw !== true;
    const g3 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const sd = C('shandian', 'heart', 12); sd.type = 'delayed';
    g3.players[0].judges = [sd]; g3.deck = [C('sha', 'spade', 5)];
    g3.handler = async () => null;
    await g3.phaseJudge(g3.players[0]);
    t('T44', '延时锦囊判定', lebuOk && blOk && g3.players[0].hp === 1, '乐红桃不跳=' + lebuOk + '，兵粮梅花不跳=' + blOk + '，闪电黑桃2-9应3伤后hp=' + g3.players[0].hp + '(应1)');
  }
  // T45 桃园/五谷
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[0].hp = 3; g.players[1].hp = 2;
    await g.resolveVirtualCard(g.players[0], { id: -31, name: 'taoyuan', type: 'trick', color: 'heart', cards: [] }, [g.players[0], g.players[1]], {});
    const taoyuanOk = g.players[0].hp === 4 && g.players[1].hp === 3;
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g2.deck = [C('sha', 'spade', 7), C('tao', 'heart', 3)];
    g2.handler = async (pl, req) => req.type === 'pickFrom' ? req.cards[0].id : null;
    await g2.resolveWugu(g2.players[0], { id: -32, name: 'wugu', type: 'trick', color: 'heart', cards: [] }, [g2.players[0], g2.players[1]]);
    t('T45', '桃园/五谷', taoyuanOk && g2.players[0].hand.length === 1 && g2.players[1].hand.length === 1, '桃园回血=' + taoyuanOk + '，五谷各得1=' + (g2.players[0].hand.length + '/' + g2.players[1].hand.length));
  }
  // T46 仁德回血
  {
    const g = game([{ name: '刘备', skills: ['rende'], hp: 3, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    await g.useSkillAction(p, { skill: 'rende', cards: [p.hand[0].id], targets: [1] });
    await g.useSkillAction(p, { skill: 'rende', cards: [p.hand[0].id], targets: [1] });
    t('T46', '仁德回血', p.hp === 4 && q.hand.length === 2, '给2张应回复1点。实际刘备hp=' + p.hp + '(应4)，甲手牌=' + q.hand.length);
  }
  // T47 离间不可无懈
  {
    const g = game([{ name: '貂蝉', skills: ['lijian', 'biyue'] }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 7)];
    g.players[1].hand = [C('wuxie', 'spade', 11)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'sha') return null;
      if (req.type === 'chooseCards') return [req.cards[0].id];
      return null;
    };
    await g.useSkillAction(p, { skill: 'lijian', cards: [p.hand[0].id], targets: [1, 2] });
    const wuxie = g._asks.some((r) => r.need === 'wuxie');
    t('T47', '离间决斗不可无懈', wuxie === false, '官方：离间决斗不能被无懈。实际询问无懈=' + wuxie);
  }
  // T48 空城
  {
    const g = game([{ name: '甲', skills: [] }, { name: '诸葛亮', skills: ['guanxing', 'kongcheng'] }]);
    g.players[1].hand = [];
    const tg = g.legalTargetsFor(g.players[0], 'sha', null, null);
    t('T48', '空城', tg.indexOf(1) < 0, '空城无手牌不能成为杀目标。实际可选=' + JSON.stringify(tg));
  }
  // T49 谦逊
  {
    const g = game([{ name: '甲', skills: [] }, { name: '陆逊', skills: ['qianxun', 'lianying'] }]);
    g.players[1].hand = [C('shan', 'heart', 2)];
    const s1 = g.legalTargetsFor(g.players[0], 'shunshou', null, null);
    const s2 = g.legalTargetsFor(g.players[0], 'lebu', null, null);
    t('T49', '谦逊', s1.indexOf(1) < 0 && s2.indexOf(1) < 0, '不能成为顺手/乐目标。实际顺=' + JSON.stringify(s1) + '，乐=' + JSON.stringify(s2));
  }
  // T50 枭姬
  {
    const g = game([{ name: '孙尚香', skills: ['jieyin', 'xiaoji'] }]);
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8), C('sha', 'heart', 9), C('sha', 'diamond', 10)];
    const p = g.players[0];
    const e1 = C('bagua', 'spade', 2), e2 = C('renwang', 'club', 2);
    p.equips.armor = e1; p.equips.weapon = e2; p.equips.armor = null; p.equips.weapon = null;
    await g.afterLoseCards(p, [e1, e2]);
    t('T50', '枭姬', p.hand.length === 4, '失去2张装备应摸4。实际摸=' + p.hand.length);
  }
  // T51 反间
  {
    const g = game([{ name: '周瑜', skills: ['yingzi', 'fanjian'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('sha', 'spade', 7)];
    g.handler = async (pl, req) => {
      if (pl.seat === 1 && req.type === 'chooseOption') return 'heart';
      return null;
    };
    await g.useSkillAction(p, { skill: 'fanjian', cards: [p.hand[0].id], targets: [1] });
    t('T51', '反间', q.hp === 3 && q.hand.length === 1, '花色不符应受伤。实际甲hp=' + q.hp + '(应3)，得牌=' + q.hand.length);
  }
  // T52 铁骑
  {
    const g = game([{ name: '马超', skills: ['mashu', 'tieji'] }, { name: '乙', skills: [] }]);
    const q = g.players[1];
    q.hand = [C('shan', 'diamond', 2)];
    g.deck = [C('tao', 'heart', 3)];
    let shanAsked = false;
    g.handler = async (pl, req) => {
      if (pl.seat === 0 && req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'shan') { shanAsked = true; return { cardId: req.options[0].cardId }; }
      return null;
    };
    await g.resolveSlash(g.players[0], C('sha', 'spade', 7), [q]);
    t('T52', '铁骑红判定禁闪', q.hp === 3 && shanAsked === false, '红色判定目标不能闪。实际乙hp=' + q.hp + '(应3)，询问闪=' + shanAsked);
  }
  // T53 烈弓
  {
    const g = game([{ name: '黄忠', skills: ['liegong'] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    for (let i = 0; i < 4; i++) q.hand.push(C('shan', 'heart', 2));
    g.phase = 'play'; // 烈弓只在自己的出牌阶段发动
    let shanAsked = false;
    g.handler = async (pl, req) => {
      if (pl.seat === 0 && req.type === 'chooseOption' && /烈弓/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'shan') { shanAsked = true; return { cardId: req.options[0].cardId }; }
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    t('T53', '烈弓禁闪', q.hp === 3, '手牌≥体力应可禁闪。实际乙hp=' + q.hp + '(应3)，询问闪=' + shanAsked);
  }
  // T54 完杀
  {
    const g = game([{ name: '贾诩', skills: ['wansha', 'luanwu', 'weimu'], role: 'lord' }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.currentSeat = 0;
    g.players[1].hand = [C('tao', 'heart', 3)];
    const r = await g.askForPeach(g.players[1], g.players[2]);
    t('T54', '完杀', r === null, '贾诩回合内其他角色不能用桃。实际可用=' + (r !== null));
  }
  // T55 帷幕
  {
    const g = game([{ name: '甲', skills: [] }, { name: '贾诩', skills: ['wansha', 'luanwu', 'weimu'] }]);
    const black = C('juedou', 'spade', 1);
    const tg = g.legalTargetsFor(g.players[0], 'juedou', null, [black]);
    const red = C('juedou', 'heart', 1);
    const tg2 = g.legalTargetsFor(g.players[0], 'juedou', null, [red]);
    t('T55', '帷幕黑锦囊', tg.indexOf(1) < 0 && tg2.indexOf(1) >= 0, '不能成为黑锦囊目标。实际黑=' + JSON.stringify(tg) + '，红=' + JSON.stringify(tg2));
  }
  // T56 无懈链
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[0].hand = [C('wuxie', 'spade', 11)];
    g.players[1].hand = [C('wuxie', 'club', 12)];
    let n = 0;
    g.handler = async (pl, req) => { if (req.need === 'wuxie' && req.options && req.options.length) { n++; return { cardId: req.options[0].cardId }; } return null; };
    const vc = { id: -40, name: 'guohe', type: 'trick', suit: 'spade', color: 'black', cards: [] };
    const res = await g.isNullified(vc, g.players[0], g.players[1]);
    t('T56', '无懈链反抵消', n === 2 && res === false, '两张无懈应互相抵消。实际询问次数=' + n + '，结果=' + res);
  }
  // T57 借刀
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const p = g.players[0], killer = g.players[1], victim = g.players[2];
    killer.equips.weapon = C('qinglong', 'spade', 5);
    killer.hand = [C('sha', 'spade', 7)];
    g.handler = async (pl, req) => {
      if (pl.seat === 1 && req.type === 'response' && req.options && req.options.length) return { cardId: req.options[0].cardId };
      return null;
    };
    await g.resolveCollateral(p, { id: -41, name: 'jiedao', type: 'trick', color: 'club', cards: [] }, [killer, victim]);
    t('T57', '借刀杀人', victim.hp === 3 && killer.equips.weapon !== null, '借刀应令其出杀并保留武器。实际丙hp=' + victim.hp + '(应3)，武器=' + !!killer.equips.weapon);
  }
  // T58 化身只取第一个技能
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    g.initHuashen(g.players[0]);
    await g.ensureHuashenSkill(g.players[0]);
    const p = g.players[0];
    const added = p.skills.filter((s) => !['huashen', 'xinsheng'].includes(s));
    t('T58', '化身技能数', added.length === 1, '官方：获得化身牌上的一个技能。实际新增技能=' + JSON.stringify(added) + '（刘备含2技能，应只1个）');
  }


  // ================= 第三批：卡牌细则 =================
  // T59 属性杀与藤甲
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.players[1].equips.armor = C('tengjia', 'spade', 2);
    await g.resolveSlash(g.players[0], C('huosha', 'heart', 4), [g.players[1]]);
    const fireHp = g.players[1].hp;
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g2.players[1].equips.armor = C('tengjia', 'spade', 2);
    await g2.resolveSlash(g2.players[0], C('leisha', 'spade', 4), [g2.players[1]]);
    const thunderHp = g2.players[1].hp;
    t('T59', '属性杀与藤甲', fireHp === 2 && thunderHp === 3, '火杀应命中并+1（hp2），雷杀应命中（hp3）。实际火杀后=' + fireHp + '，雷杀后=' + thunderHp);
  }
  // T60 朱雀羽扇
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    p.equips.weapon = C('zhuque', 'diamond', 1);
    p.hand = [C('sha', 'spade', 7)];
    const act = g.buildPlayActions(p).find((a) => a.skill === 'zhuque' && a.as === 'huosha');
    t('T60', '朱雀羽扇', !!act, '应提供“普通杀→火杀”动作。实际=' + !!act);
  }
  // T61 铁索重铸
  {
    const g = game([{ name: '甲', skills: [] }]);
    const p = g.players[0];
    const ts = C('tiesuo', 'spade', 11);
    p.hand = [ts];
    g.deck = [C('sha', 'spade', 7)];
    await g.useVirtualCard(p, [ts], 'tiesuo', null, []);
    t('T61', '铁索重铸', p.hand.length === 1 && g.discardPile.indexOf(ts) >= 0, '重铸应弃铁索摸1。实际手牌=' + p.hand.length + '，弃牌堆有铁索=' + (g.discardPile.indexOf(ts) >= 0));
  }
  // T62 火攻
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('shan', 'heart', 2)];
    q.hand = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g.resolveFireAttack(p, { id: -50, name: 'huogong', type: 'trick', suit: 'heart', color: 'red', cards: [] }, q);
    t('T62', '火攻', q.hp === 3, '展示红桃后弃同花色应造成1点火焰伤害。实际乙hp=' + q.hp + '(应3)');
  }
  // T321 火攻展示手牌：人类有同花色可弃时 hold=true，保持到弃牌选择结束；无可弃时仍按时收起
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    p.isHuman = true;
    p.hand = [C('shan', 'heart', 2)];
    q.hand = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g.resolveFireAttack(p, { id: -51, name: 'huogong', type: 'trick', suit: 'heart', color: 'red', cards: [] }, q);
    const ev = (g.recent || []).filter((x) => x && x.kind === 'handReveal').pop();
    const g2 = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p2 = g2.players[0], q2 = g2.players[1];
    p2.isHuman = true;
    p2.hand = [C('shan', 'heart', 2)];
    q2.hand = [C('tao', 'club', 3)];
    g2.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g2.resolveFireAttack(p2, { id: -52, name: 'huogong', type: 'trick', suit: 'heart', color: 'red', cards: [] }, q2);
    const ev2 = (g2.recent || []).filter((x) => x && x.kind === 'handReveal').pop();
    t('T324', '火攻展示手牌保持到选牌结束', !!(ev && ev.hold === true) && !!(ev2 && ev2.hold === false) && ev.duration === 2200 && ev2.duration === 2200, '有同花色可弃 hold=' + (ev && ev.hold) + '（应true）；无同花色 hold=' + (ev2 && ev2.hold) + '（应false）；duration=' + (ev && ev.duration) + '/' + (ev2 && ev2.duration) + '（应2200）');
  }
  // T63 酒跨回合残留
  {
    const g = game([{ name: '甲', skills: [] }]);
    g.players[0].drank = 1;
    ['phaseStart', 'phaseJudge', 'phaseDraw', 'phasePlay', 'phaseDiscard', 'phaseEnd'].forEach((m) => { g[m] = async () => {}; });
    await g.takeTurn();
    t('T63', '酒跨回合残留', g.players[0].drank === 0, '酒状态应在新回合清空。实际新回合后 drank=' + g.players[0].drank + '（>0 会屏蔽再次用酒并给下一张杀+1）');
  }


  // T64 1v1 胜负判定应按身份而非座位
  {
    const g = new SGS.Game({ mode: '1v1', seed: 1, humanSeat: -1, onUpdate() {} });
    g.players = [P({ name: '甲', role: 'rebel' }, 0), P({ name: '乙', role: 'loyalist' }, 1)];
    g.players[0].alive = false; g.players[1].alive = true;
    g.over = false; g.winner = null;
    g.checkWin();
    t('T64', '1v1胜负判定', g.winner === 'loyalist', '1号位反贼阵亡、2号位忠臣存活，胜方应为忠臣。实际 winner=' + g.winner);
  }
  // T65 1v1 座次身份应固定
  {
    let rebelAt0 = 0;
    for (let i = 0; i < 40; i++) {
      const g = new SGS.Game({ mode: '1v1', seed: i, humanSeat: -1, onUpdate() {} });
      g.setup();
      if (g.players[0].role === 'rebel') rebelAt0++;
    }
    t('T65', '1v1座次身份', rebelAt0 === 0, '官方：忠臣固定1号位、反贼2号位。40次 setup 中1号位为反贼 ' + rebelAt0 + ' 次');
  }


  // T66 火攻 + 无懈：目标手牌被无懈打空后崩溃
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const p = g.players[0], q = g.players[1], r = g.players[2];
    p.hand = [C('shan', 'heart', 2)];
    q.hand = [C('wuxie', 'spade', 11)];
    r.hand = [C('wuxie', 'club', 12)];
    g.handler = async (pl, req) => {
      if (req.need === 'wuxie') {
        if (pl.seat === 1 && !req.negated && req.options && req.options.length) return { cardId: req.options[0].cardId };
        if (pl.seat === 2 && req.negated && req.options && req.options.length) return { cardId: req.options[0].cardId };
      }
      return null;
    };
    let err = null;
    try {
      await g.resolveFireAttack(p, { id: -60, name: 'huogong', type: 'trick', suit: 'heart', color: 'red', cards: [] }, q);
    } catch (e) { err = e.message; }
    t('T66', '火攻+无懈崩溃', err === null, '目标用【无懈】后手牌为空，火攻仍取手牌应不崩溃。实际=' + (err || '正常'));
  }

  // T67 无中生有：第三方持有【无懈可击】应被询问并可抵消
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const user = g.players[0], human = g.players[1];
    const wz = C('wuzhong', 'heart', 7);
    user.hand = [wz];
    human.hand = [C('wuxie', 'spade', 11)];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    let asked = false, pending = null;
    g.handler = async (pl, req) => {
      if (req.need === 'wuxie' && pl.seat === 1 && !req.negated) {
        asked = true;
        pending = g.pendingRequest ? g.pendingRequest.type + '/' + g.pendingRequest.need : 'null';
        return req.options && req.options.length ? { cardId: req.options[0].cardId } : null;
      }
      return null;
    };
    await g.useVirtualCard(user, [wz], 'wuzhong', null, [user], {});
    const canceled = g.logs.some((e) => /【无中生有】被【无懈可击】抵消/.test(e.text));
    t('T67', '无中生有可被无懈', asked && pending === 'response/wuxie' && user.hand.length === 0 && canceled,
      '第三方被询问=' + asked + '，pending=' + pending + '（应 response/wuxie），用无懈后Caster手牌=' + user.hand.length + '（应0：无中被弃且未摸牌），抵消日志=' + canceled);
  }

  // T68 无中生有：无人使用无懈时应正常摸两张
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const user = g.players[0], human = g.players[1];
    const wz = C('wuzhong', 'heart', 7);
    user.hand = [wz];
    human.hand = [C('wuxie', 'spade', 11)];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    let asked = false;
    g.handler = async (pl, req) => { if (req.need === 'wuxie') asked = true; return null; };
    await g.useVirtualCard(user, [wz], 'wuzhong', null, [user], {});
    t('T68', '无中生有未被无懈', asked && user.hand.length === 2,
      '应被询问=' + asked + '，拒绝后Caster手牌=' + user.hand.length + '（应2：用掉无中后摸两张）');
  }

  // T69 无中生有：无懈本身被反无懈 -> 无中恢复生效
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const user = g.players[0], human = g.players[1], other = g.players[2];
    const wz = C('wuzhong', 'heart', 7);
    user.hand = [wz];
    human.hand = [C('wuxie', 'spade', 11)];
    other.hand = [C('wuxie', 'club', 12)];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    g.handler = async (pl, req) => {
      if (req.need === 'wuxie') {
        if (pl.seat === 1 && !req.negated && req.options && req.options.length) return { cardId: req.options[0].cardId };
        if (pl.seat === 2 && req.negated && req.options && req.options.length) return { cardId: req.options[0].cardId };
      }
      return null;
    };
    await g.useVirtualCard(user, [wz], 'wuzhong', null, [user], {});
    const counter = g.logs.some((e) => /反抵消/.test(e.text));
    t('T69', '无中对无懈链', counter && user.hand.length === 2,
      '无懈被反无懈后无中应生效：反抵消日志=' + counter + '，Caster手牌=' + user.hand.length + '（应2）');
  }

  // T70 看破：黑色手牌当【无懈可击】抵消无中生有
  {
    const g = game([{ name: '甲', skills: [] }, { name: '于吉', skills: ['kanpo'] }, { name: '丙', skills: [] }]);
    const user = g.players[0], human = g.players[1];
    const wz = C('wuzhong', 'heart', 7);
    user.hand = [wz];
    human.hand = [C('sha', 'spade', 5)];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    let opt = null;
    g.handler = async (pl, req) => {
      if (req.need === 'wuxie' && pl.seat === 1 && !req.negated) {
        opt = req.options[0];
        return { cardId: opt.cardId, as: opt.as, skill: opt.skill };
      }
      return null;
    };
    await g.useVirtualCard(user, [wz], 'wuzhong', null, [user], {});
    const canceled = g.logs.some((e) => /【无中生有】被【无懈可击】抵消/.test(e.text));
    t('T70', '看破当无懈', !!opt && opt.skill === 'kanpo' && user.hand.length === 0 && canceled,
      '看破选项skill=' + (opt && opt.skill) + '（应kanpo），Caster手牌=' + user.hand.length + '（应0），抵消日志=' + canceled);
  }


  // ================= 第三批：死亡后触发审计 =================
  // T71 司马懿 1 血被致命伤害：不应再询问【反馈】，且直接阵亡
  {
    const g = game([{ name: '司马懿', skills: ['fankui', 'guicai'], hp: 1, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0], src = g.players[1];
    src.hand = [C('sha', 'spade', 7), C('tao', 'heart', 2)];
    let asked = false;
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) { asked = true; return 'yes'; } return null; };
    await g.damage({ source: src, target: p, amount: 1, card: C('sha', 'club', 5) });
    const toDead = g._asks.filter((r) => r._askerAlive === false).length;
    t('T71', '死亡后不发动反馈', !asked && p.alive === false && p.hand.length === 0 && toDead === 0,
      '致命伤害未救回：询问反馈=' + asked + '（应false），alive=' + p.alive + '（应false），获得牌=' + p.hand.length + '（应0），死者收到请求=' + toDead + '（应0）');
  }

  // T72 司马懿未致死：受伤后技能正常发动
  {
    const g = game([{ name: '司马懿', skills: ['fankui', 'guicai'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0], src = g.players[1];
    src.hand = [C('sha', 'spade', 7)];
    let asked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) { asked = true; return 'yes'; }
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.damage({ source: src, target: p, amount: 1, card: C('sha', 'club', 5) });
    t('T72', '未致死正常反馈', asked && p.alive === true && p.hp === 2 && p.hand.length === 1,
      '非致命伤害：询问反馈=' + asked + '（应true），hp=' + p.hp + '（应2），获得牌=' + p.hand.length + '（应1）');
  }

  // T73 濒死被救回后仍可发动反馈
  {
    const g = game([{ name: '司马懿', skills: ['fankui', 'guicai'], hp: 1, maxHp: 3 }, { name: '乙', skills: [] }, { name: '甲', skills: [] }]);
    const p = g.players[0], healer = g.players[1], src = g.players[2];
    const tao = C('tao', 'heart', 2);
    healer.hand = [tao]; src.hand = [C('sha', 'spade', 7)];
    let asked = false;
    g.handler = async (pl, req) => {
      if (req.need === 'tao') return { cardId: tao.id };
      if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) { asked = true; return 'yes'; }
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.damage({ source: src, target: p, amount: 1, card: C('sha', 'club', 5) });
    t('T73', '救回后可反馈', p.alive === true && p.hp === 1 && asked && p.hand.length === 1,
      '濒死被【桃】救回：alive=' + p.alive + '，hp=' + p.hp + '（应1），询问反馈=' + asked + '，获得牌=' + p.hand.length);
  }

  // T74 曹操致命伤：不应发动【奸雄】获得伤害牌
  {
    const g = game([{ name: '曹操', skills: ['jianxiong'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const phys = C('sha', 'spade', 7);
    const vc = { id: phys.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [phys] };
    g.table.push(vc);
    let asked = false;
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /奸雄/.test(req.reason || '')) { asked = true; return 'yes'; } return null; };
    await g.damage({ source: g.players[1], target: p, amount: 1, card: vc });
    t('T74', '死亡后不发动奸雄', !asked && p.alive === false && !p.hand.some((c) => c.id === phys.id),
      '致命伤害：询问奸雄=' + asked + '（应false），alive=' + p.alive + '，是否获得伤害牌=' + p.hand.some((c) => c.id === phys.id) + '（应false）');
  }

  // T75 夏侯惇致命伤：不应发动【刚烈】反伤来源
  {
    const g = game([{ name: '夏侯惇', skills: ['ganglie'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0], src = g.players[1];
    let asked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /刚烈/.test(req.reason || '')) { asked = true; return 'yes'; }
      if (req.type === 'chooseOption') return 'damage';
      return null;
    };
    await g.damage({ source: src, target: p, amount: 1 });
    t('T75', '死亡后不发动刚烈', !asked && p.alive === false && src.hp === 4,
      '致命伤害：询问刚烈=' + asked + '（应false），夏侯惇alive=' + p.alive + '，来源hp=' + src.hp + '（应4，未被反伤）');
  }

  // T76 失去体力致死：必须真正阵亡；onDeath 只触发一次；不再向死者发请求
  {
    const g = game([{ name: '甲', skills: [], hp: 1, maxHp: 4 }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    g.handler = async () => null;
    let deathEvents = 0;
    const orig = g.skillTrigger.bind(g);
    g.skillTrigger = async (ev, pl, data) => { if (ev === 'onDeath') deathEvents++; return orig(ev, pl, data); };
    await g.loseHp(p, 1, '测试');
    const toDead = g._asks.filter((r) => r._askerAlive === false).length;
    t('T76', '失去体力致死与onDeath一次', p.alive === false && deathEvents === 1 && toDead === 0,
      '失去体力致死：alive=' + p.alive + '（应false），onDeath触发=' + deathEvents + '（应1），死者收到请求=' + toDead + '（应0）');
  }

  // T77 已阵亡角色不得再收到 ask 请求（Game.ask 守卫）
  {
    const g = new SGS.Game({ mode: '8p', seed: 42, humanSeat: -1, onUpdate() {} });
    g.players = [{ name: '甲' }, { name: '乙' }].map((s, i) => P(s, i));
    g.currentSeat = 0; g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
    g.pause = async () => {}; g.checkWin = () => {};
    let agentCalls = 0;
    g.agents = [{ decide: async () => { agentCalls++; return 'yes'; } }, { decide: async () => { agentCalls++; return 'yes'; } }];
    const dead = g.players[0];
    dead.alive = false;
    dead.hand = [C('wuxie', 'spade', 11)];
    const r = await g.ask(dead, { type: 'chooseOption', player: dead, reason: '测试', options: [{ id: 'yes', label: '是' }] });
    t('T77', '死亡后不再询问', r === null && agentCalls === 0,
      '对已阵亡角色调用 ask：返回=' + JSON.stringify(r) + '（应null），agent 被调用=' + agentCalls + '（应0）');
  }


  // ================= 第四批：限定技/死亡触发/队伍数值/独立将池 =================
  // T78 涅槃：选择“不发动”不应消耗限定技
  {
    const g = game([{ name: '庞统', skills: ['niepan'], hp: 1, maxHp: 4 }]);
    const p = g.players[0];
    g.deck = [C('shan', 'heart', 2), C('shan', 'club', 3), C('sha', 'spade', 4)];
    let stage = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /涅槃/.test(req.reason || '')) return stage === 0 ? 'no' : 'yes';
      return null;
    };
    p.hp = 0;
    stage = 0; await g.dying(p, null);
    const declined = { alive: p.alive, hp: p.hp, used: !!p.once.niepan };
    stage = 1; await g.dying(p, null);
    t('T78', '涅槃拒绝不消耗', declined.alive === true && declined.hp <= 0 && declined.used === false && p.hp === 3,
      '首次拒绝：alive=' + declined.alive + '，hp=' + declined.hp + '，已消耗=' + declined.used + '（应false）；再次发动后hp=' + p.hp + '（应3）');
  }

  // T79 遗计：分配候选不能包含已阵亡角色
  {
    const g = game([{ name: '郭嘉', skills: ['yiji'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '死者', skills: [] }]);
    g.players[3].alive = false;
    let cands = null, asked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /遗计/.test(req.reason || '')) return 'yes';
      if (req.type === 'distribute') { asked = true; cands = (req.candidates || []).slice(); return (req.cards || []).map((c) => ({ cardId: c.id, seat: 0 })); }
      return null;
    };
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    t('T79', '遗计只分配存活角色', asked && Array.isArray(cands) && cands.indexOf(3) < 0 && cands.length === 3,
      '遗计分配候选=' + JSON.stringify(cands) + '（应不含已阵亡座位3，共3名存活）');
  }

  // T80 不屈：判定失败的牌不应留在「不屈」区
  {
    const g = game([{ name: '周泰', skills: ['buqu'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const old = C('sha', 'club', 5), fail = C('sha', 'spade', 5);
    p.marks.buqu = [old];
    g.deck = [fail];
    g.handler = async () => null;
    p.hp = -1; // 已有 1 张（体力 0），再扣 1 点
    await g.dying(p, null);
    const onMark = p.marks.buqu.some((c) => c.id === fail.id);
    const inDiscard = g.discardPile.some((c) => c.id === fail.id);
    t('T80', '不屈失败牌不进不屈区', onMark === false && inDiscard === true && p.marks.buqu.length === 1,
      '失败牌在不屈区=' + onMark + '（应false），进弃牌堆=' + inDiscard + '（应true），不屈牌数=' + p.marks.buqu.length + '（应1）');
  }

  // T81/T82 按「行动位次」断言：复核14 起 2v2/3v3 全座位随机先手，座位 0 不再等于一号位。
  // T81 欢乐33：六号位（最后行动者）起手 5 张，其他位置 4 张
  {
    const rows = [], seen = new Set();
    let ok = true;
    for (let i = 0; i < 24; i++) {
      const g = new SGS.Game({ mode: '3v3', seed: 7 + i, humanSeat: -1, onUpdate() {} });
      g.agents = Array.from({ length: 6 }, (_, k) => new SGS.AI(g, k, { speed: 0 }));
      g.runLoop = async () => {}; // 只走 setup/draft/发牌
      await g.start();
      const start = g.currentSeat, last = (start + 5) % 6;
      seen.add(start);
      const hands = g.players.map((p) => p.hand.length);
      if (!hands.every((n, s) => n === (s === last ? 5 : 4))) { ok = false; rows.push('先手' + start + ' 起手' + JSON.stringify(hands)); }
    }
    t('T81', '欢乐33六号位起手5张', ok && seen.size === 6,
      '24 局先手座位=' + [...seen].sort().join() + '（应覆盖0-5），不符的局=' + (rows.slice(0, 3).join('；') || '无') + '（末位应5、其余4）');
  }

  // T82 欢乐33：首轮一号位（先手者）摸 1 张，其他位置摸 2 张；先手者第二轮起正常摸 2 张
  {
    const rows = [];
    let ok = true;
    for (const start of [0, 3]) {
      const g = game([{ seat: 0 }, { seat: 1 }, { seat: 2 }, { seat: 3 }, { seat: 4 }, { seat: 5 }], { mode: '3v3' });
      g.deck = Array.from({ length: 20 }, () => C('sha', 'spade', 7));
      const got = [];
      for (let k = 0; k < 7; k++) {
        const p = g.players[(start + k) % 6];
        g.turnCount = k + 1; g.currentSeat = p.seat;
        const b = p.hand.length;
        await g.phaseDraw(p);
        got.push(p.hand.length - b);
      }
      if (got.join() !== '1,2,2,2,2,2,2') ok = false;
      rows.push('先手座位' + start + '：' + got.join());
    }
    t('T82', '欢乐33首轮摸牌', ok, rows.join('；') + '（都应 1,2,2,2,2,2,2）');
  }

  // T83 欢乐33：双方阵营随机一方先手
  {
    const starts = {};
    for (let i = 0; i < 12; i++) {
      const g = new SGS.Game({ mode: '3v3', seed: 300 + i, humanSeat: -1, onUpdate() {} });
      g.agents = Array.from({ length: 6 }, (_, j) => new SGS.AI(g, j, { speed: 0 }));
      let first = null;
      g.runLoop = async () => { first = g.currentSeat; };
      await g.start();
      starts[first] = (starts[first] || 0) + 1;
    }
    t('T83', '欢乐33随机先手', !!starts[0] && !!starts[1], '12 局首手座位分布=' + JSON.stringify(starts) + '（应 0/1 都出现）');
  }

  // T84 化身：结束阶段也可替换展示的化身牌
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    g.initHuashen(p);
    const activeBefore = p.marks.huashen.active;
    let asked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /是否替换/.test(req.reason || '')) { asked = true; return 'yes'; }
      if (req.type === 'chooseOption' && /选择要展示的化身牌/.test(req.reason || '')) return String((activeBefore + 1) % p.marks.huashen.options.length);
      if (req.type === 'chooseOption' && /选择获得/.test(req.reason || '')) return (req.options[0] || {}).id;
      return null;
    };
    await g.skillEndPhase(p);
    t('T84', '化身结束阶段可替换', asked && p.marks.huashen.active !== activeBefore,
      '结束阶段询问=' + asked + '，active ' + activeBefore + '→' + p.marks.huashen.active + '（应变化）');
  }

  // T85 斗地主：地主死→农民胜；两名农民都死→地主胜；只死一名农民游戏继续
  {
    const mk = () => {
      const gg = game([{ name: '地主', role: 'landlord' }, { name: '农1', role: 'farmer' }, { name: '农2', role: 'farmer' }], { mode: 'ddz' });
      gg.checkWin = SGS.Game.prototype.checkWin.bind(gg);
      return gg;
    };
    const g1 = mk();
    await g1.kill(g1.players[1], null);
    const oneFarmerAlive = g1.over === false;
    await g1.kill(g1.players[2], null);
    const bothFarmersDead = g1.over === true && g1.winner === 'landlord';
    const g2 = mk();
    await g2.kill(g2.players[0], null);
    const lordDead = g2.over === true && g2.winner === 'farmer';
    t('T85', '斗地主：死一名农民不结束', oneFarmerAlive && bothFarmersDead && lordDead,
      '死1农民继续=' + oneFarmerAlive + '，死2农民地主胜=' + bothFarmersDead + '，地主死农民胜=' + lordDead);
  }

  // T86 1v1：独立将池（不受武将包勾选影响）；经典池仅含原版 59 池中可用者
  {
    let sawNonStandard = false, classicOk = true;
    for (let i = 0; i < 20; i++) {
      const g = new SGS.Game({ mode: '1v1', seed: 500 + i, humanSeat: -1, packs: ['标准'], duelPool: 'all', onUpdate() {} });
      g.setup();
      if (g.players.some((p) => p.candidates.some((c) => c.pack !== '标准'))) sawNonStandard = true;
      const gc = new SGS.Game({ mode: '1v1', seed: 600 + i, humanSeat: -1, packs: ['标准'], duelPool: 'classic', onUpdate() {} });
      gc.setup();
      if (!gc.players.every((p) => p.candidates.every((c) => D.DUEL_POOL.indexOf(c.name) >= 0))) classicOk = false;
    }
    t('T86', '1v1独立将池', sawNonStandard && classicOk,
      '仅勾选标准包时"全武将"池出现非标准候选=' + sawNonStandard + '（应true）；经典池仅含经典武将=' + classicOk);
  }

  // T87 1v1：军争剪裁 108 张（52 禁牌表）
  {
    const g = new SGS.Game({ mode: '1v1', seed: 1, humanSeat: -1, onUpdate() {} });
    g.setup(); g.buildDeck();
    const count = (n) => g.deck.filter((c) => c.name === n).length;
    const total = g.deck.length, uniq = new Set(g.deck.map((c) => c.id)).size;
    const sha = count('sha'), shan = count('shan'), tao = count('tao'), wuxie = count('wuxie'), tiesuo = count('tiesuo'), shun = count('shunshou'), jiu = count('jiu');
    t('T87', '1v1军争剪裁108张', total === 108 && uniq === 108 && sha === 18 && shan === 14 && tao === 8 && wuxie === 4 && tiesuo === 3 && shun === 3 && jiu === 3,
      '总数=' + total + '(108)，去重=' + uniq + '，杀=' + sha + '(18) 闪=' + shan + '(14) 桃=' + tao + '(8) 无懈=' + wuxie + '(4) 铁索=' + tiesuo + '(3) 顺手=' + shun + '(3) 酒=' + jiu + '(3)');
  }


  // T88 觉醒技【魂姿】只发动一次
  {
    const g = game([{ name: '孙策', skills: ['hunzi'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /英魂/.test(req.reason || '')) return 'no'; return null; };
    await g.skillPhaseStart(p);
    const hp1 = p.maxHp, once1 = !!p.once.hunzi;
    await g.skillPhaseStart(p);
    t('T88', '魂姿觉醒只一次', once1 && hp1 === 3 && p.maxHp === 3 && p.skills.includes('yingzi') && p.skills.includes('yinghun'),
      '第一次后 maxHp=' + hp1 + '（应3）且获得英姿英魂；再次准备阶段 maxHp=' + p.maxHp + '（应仍3），once=' + once1);
  }

  // T89 觉醒技【凿险】授予【急袭】并可用
  {
    const g = game([{ name: '邓艾', skills: ['tuntian', 'zaoxian'], hp: 4, maxHp: 4 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    g.players[1].hand = [C('sha', 'heart', 2)];
    p.marks.tian = [C('sha', 'spade', 2), C('sha', 'club', 3), C('sha', 'club', 4)];
    g.handler = async () => null;
    await g.skillPhaseStart(p);
    const gained = p.skills.includes('jixi');
    const acts = g.buildPlayActions(p);
    const act = acts.find((a) => a.skill === 'jixi');
    t('T89', '凿险觉醒授予急袭', gained && p.maxHp === 3 && !!act,
      '获得急袭=' + gained + '，maxHp=' + p.maxHp + '（应3），出牌阶段急袭动作=' + !!act);
  }

  // ================= 复核13 G1：体力上限减少统一入口 Game.loseMaxHp =================
  // 修前 Game.prototype.loseMaxHp 不存在：spy 安装失败、calls=0，用例记 FAIL 而不是让脚本崩掉。
  // 用真实技能入口（skillPhaseStart/skillEndPhase/damage）触发，不直接改 hp/maxHp；只 spy 新入口是否被走到。
  function spyLoseMaxHp(g) {
    const proto = SGS.Game.prototype.loseMaxHp;
    const out = { installed: typeof proto === 'function', calls: [] };
    if (!out.installed) return out;
    g.loseMaxHp = async function (p, n, source) {
      const before = { hp: p.hp, maxHp: p.maxHp };
      const ret = await proto.call(this, p, n, source);
      out.calls.push({ seat: p.seat, n, source: typeof source === 'string' ? source : (source && source.name) || null, before, hp: p.hp, maxHp: p.maxHp, alive: p.alive, ret });
      return ret;
    };
    return out;
  }
  const g1Detail = (spy, p) => 'loseMaxHp入口=' + spy.installed + '，调用次数=' + spy.calls.length +
    (spy.calls.length ? '（n=' + spy.calls[0].n + '，source=' + spy.calls[0].source + '，' + spy.calls[0].before.hp + '/' + spy.calls[0].before.maxHp + '→' + spy.calls[0].hp + '/' + spy.calls[0].maxHp + '）' : '') +
    '，最终 hp/maxHp=' + p.hp + '/' + p.maxHp + '，alive=' + p.alive;

  // G1a 牵心（徐庶，觉醒技）：造成伤害后若已受伤 → 减 1 点体力上限。牵心必须先受伤才能触发，
  // 故用 3/4 构造：减上限后 3/3（hp=maxHp；修前也是 3/3，靠「走统一入口」断言区分）。
  {
    const g = game([{ name: '徐庶', skills: ['qianxin'], hp: 3, maxHp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    const spy = spyLoseMaxHp(g);
    g.handler = async (pl, req) => (/潜心/.test(req.reason || '') ? 'yes' : null);
    await g.damage({ source: p, target: q, amount: 1, card: C('sha', 'spade', 2) });
    t('G1-qianxin', '牵心减上限后 hp=maxHp（真实伤害入口，走 loseMaxHp）',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 3 && p.hp === 3 && p.alive,
      g1Detail(spy, p) + '（应 3/3、调用 1 次）');
  }

  // G1b 勤学（界吕蒙，觉醒技）：手牌数≥体力+2 → 减 1 点体力上限。满血 3/3、5 手牌，
  // 觉醒选「摸两张牌」（不选回复，避免 recover 顺手把 hp 压回上限而掩盖问题）。
  {
    const g = game([{ name: '吕蒙', skills: ['keji', 'j_qinxue'], hp: 3, maxHp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('shan', 'heart', 2), C('tao', 'heart', 3), C('sha', 'club', 4), C('shan', 'diamond', 5)];
    const spy = spyLoseMaxHp(g);
    g.handler = async (pl, req) => {
      if (req.type !== 'chooseOption') return null;
      if (/勤学/.test(req.reason || '') && /回复 1 点体力，或摸两张牌/.test(req.reason || '')) return 'draw';
      if (/勤学/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.skillPhaseStart(p);
    t('G1-qinxue', '勤学满血减上限后 hp=maxHp（走 loseMaxHp）',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 2 && p.hp === 2 && p.alive && p.skills.includes('gongxin'),
      g1Detail(spy, p) + '（应 2/2、获得攻心）');
  }

  // G1c 凿险（邓艾，觉醒技）：4/4 满血、「田」满 3 → 准备阶段觉醒，4/4 应变为 3/3。
  {
    const g = game([{ name: '邓艾', skills: ['tuntian', 'zaoxian'], hp: 4, maxHp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0];
    p.marks.tian = [C('sha', 'spade', 2), C('sha', 'club', 3), C('sha', 'club', 4)];
    const spy = spyLoseMaxHp(g);
    g.handler = async () => null;
    await g.skillPhaseStart(p);
    t('G1-zaoxian', '邓艾 4/4 田满 3 凿险觉醒后 3/3',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 3 && p.hp === 3 && p.alive && p.skills.includes('jixi'),
      g1Detail(spy, p) + '（应 4/4→3/3、获得急袭）');
  }

  // G1d 志继（姜维，觉醒技）：无手牌 → 准备阶段减 1 点体力上限。满血 4/4，选「摸两张牌」。
  {
    const g = game([{ name: '姜维', skills: ['tiaoxin', 'zhiji'], hp: 4, maxHp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const spy = spyLoseMaxHp(g);
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /志继/.test(req.reason || '')) return /回复 1 点体力/.test(req.reason || '') ? 'draw' : 'yes';
      return null;
    };
    await g.skillPhaseStart(p);
    t('G1-zhiji', '志继满血减上限后 hp=maxHp（走 loseMaxHp）',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 3 && p.hp === 3 && p.alive && p.skills.includes('guanxing'),
      g1Detail(spy, p) + '（应 4/4→3/3、获得观星）');
  }

  // G1e 魂姿（孙策，觉醒技）：体力值为 1 时减 1 点体力上限。构造 1/1「满血」：
  // 上限减到 0 必须按官方规则死亡——修前 Math.max(1, ...) 会留下 1 点上限且不死。
  {
    const g = game([{ name: '孙策', skills: ['hunzi'], hp: 1, maxHp: 1 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const spy = spyLoseMaxHp(g);
    g.handler = async () => null;
    await g.skillPhaseStart(p);
    t('G1-hunzi', '魂姿 1/1 减上限到 0 立即死亡（hp=maxHp=0）',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 0 && p.hp === 0 && !p.alive,
      g1Detail(spy, p) + '（应 0/0 且 alive=false）');
  }

  // G1f 崩坏（董卓，结束阶段）：hp 高于全场最低 → 选择减 1 点体力上限。满血 4/4，
  // 其他角色 3/3，减上限后应 3/3（修前 maxHp=3 但 hp 仍是 4，hp>maxHp）。
  {
    const g = game([{ name: '董卓', skills: ['bengqiang'], hp: 4, maxHp: 4 }, { name: '甲', hp: 3 }, { name: '乙', hp: 3 }]);
    const p = g.players[0];
    const spy = spyLoseMaxHp(g);
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /崩坏/.test(req.reason || '') ? 'yes' : null);
    await g.skillEndPhase(p);
    t('G1-bengqiang', '崩坏满血减上限后 hp=maxHp（走 loseMaxHp）',
      spy.installed && spy.calls.length === 1 && spy.calls[0].n === 1 && p.maxHp === 3 && p.hp === 3 && p.alive,
      g1Detail(spy, p) + '（应 4/4→3/3）');
  }

  // G1g 统一入口本身：1/1 减 1 点上限 → 上限 0、hp 0、立即阵亡；不得保留 1 点上限。
  {
    const g = game([{ name: '甲', hp: 1, maxHp: 1 }, { name: '乙', hp: 4 }]);
    const p = g.players[0];
    let ok = false, detail = 'Game.loseMaxHp 不存在（修前）';
    if (typeof g.loseMaxHp === 'function') {
      const ret = await g.loseMaxHp(p, 1, '测试');
      ok = ret === 1 && p.maxHp === 0 && p.hp === 0 && !p.alive;
      detail = '返回值=' + ret + '，hp/maxHp=' + p.hp + '/' + p.maxHp + '，alive=' + p.alive + '（应 0/0、false）';
    }
    t('G1-zero', 'loseMaxHp 上限减到 0 立即死亡', ok, detail);
  }

  // ================= 复核13 K9：新生不再限制 4 张化身牌 =================
  // 左慈初始 2 张化身牌，连续受 6 点伤害（6 次 1 点真实伤害入口），每次逐点询问「新生」，
  // 修前第 5 次起被 h.options.length >= 4 截断，只到 4 张；修后 2+6=8 张，且仍可逐次放弃。
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 8, maxHp: 8 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], src = g.players[1];
    g.initHuashen(p);
    const init = p.marks.huashen.options.length;
    let asks = 0, declineMode = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /新生/.test(req.reason || '')) {
        asks++;
        return declineMode ? 'no' : 'yes';
      }
      return null;
    };
    for (let i = 0; i < 6; i++) await g.damage({ source: src, target: p, amount: 1, card: C('sha', 'spade', 3), nature: 'normal' });
    const after6 = p.marks.huashen.options.length;
    declineMode = true;
    await g.damage({ source: src, target: p, amount: 1, card: C('sha', 'spade', 4), nature: 'normal' });
    const afterDecline = p.marks.huashen.options.length;
    t('K9-xinsheng', '新生连续受 6 点伤害得 6 张化身牌（去掉 4 张上限，可逐次放弃）',
      init === 2 && after6 === init + 6 && afterDecline === after6 && asks === 7,
      '初始=' + init + '，6 点伤害后=' + after6 + '（应 ' + (init + 6) + '），放弃 1 次后=' + afterDecline +
      '，新生询问次数=' + asks + '（应 7=6 次发动+1 次放弃）');
  }

  // T90 斗地主：叫地主后抢地主每次 ×2，地主 +2 体力/起手 6 张
  {
    const g = game([{ name: 'P0', skills: [], role: 'farmer' }, { name: 'P1', skills: [], role: 'farmer' }, { name: 'P2', skills: [], role: 'farmer' }], { mode: 'ddz' });
    for (const p of g.players) p.hand = [C('sha', 'spade', 2), C('sha', 'club', 3), C('shan', 'heart', 4), C('shan', 'diamond', 5)];
    g.deck = [C('tao', 'heart', 6), C('tao', 'heart', 7)];
    let asked = 0;
    g.handler = async (pl, req) => { if (req.type === 'chooseOption') { asked++; return asked === 1 ? 'call' : 'rob'; } return null; };
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    t('T90', '斗地主叫抢倍率', g.ddzMultiplier === 4 && !!lord && lord.maxHp === 4 && lord.hand.length === 6,
      '叫+两次抢后倍率=' + g.ddzMultiplier + '（应4），地主 maxHp=' + (lord && lord.maxHp) + '（应4），起手=' + (lord && lord.hand.length) + '（应6）');
  }


  // T91 致命伤后：节命/放逐/新生均不得触发（死亡后触发审计）
  {
    const mk = (name, skill) => {
      const g = game([{ name, skills: [skill], hp: 1, maxHp: 3 }, { name: '甲', skills: [] }]);
      g.handler = async (pl, req) => (req.type === 'chooseOption' ? 'yes' : null);
      return g;
    };
    const g1 = mk('荀彧', 'jieming');
    await g1.damage({ source: g1.players[1], target: g1.players[0], amount: 1 });
    const g2 = mk('曹丕', 'fangzhu');
    await g2.damage({ source: g2.players[1], target: g2.players[0], amount: 1 });
    const g3 = mk('左慈', 'xinsheng');
    g3.players[0].marks.huashen = { options: [{ general: { id: 1, name: '占位', hp: 4, kingdom: '群', gender: 'male', skills: [] }, skill: 'rende' }], active: 0 };
    await g3.damage({ source: g3.players[1], target: g3.players[0], amount: 1 });
    const asked = (g, re) => g._asks.some((r) => re.test(r.reason || '') || re.test(String(r.type || '')));
    const xinSheng = g3.players[0].marks.huashen.options.length === 1 && !/新生/.test((g3.logs || []).map((e) => e.text).join('|'));
    t('T91', '死亡后不触发节命/放逐/新生', !asked(g1, /节命/) && !asked(g2, /放逐/) && xinSheng && !g1.players[0].alive && !g2.players[0].alive && !g3.players[0].alive,
      '节命询问=' + asked(g1, /节命/) + '（应false），放逐询问=' + asked(g2, /放逐/) + '（应false），新生未新增加身=' + xinSheng + '，三人存活=' + [g1, g2, g3].map((g) => g.players[0].alive).join('/'));
  }


  // ================= 第五批：蛊惑声明表 / 化身选技能 =================
  // T92 蛊惑声明表覆盖全部基本牌+普通锦囊，排除装备/延时锦囊
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const phys = C('shan', 'diamond', 6);
    p.hand = [phys];
    let decl = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && req.options && req.options.some((o) => o.id === 'yes')) return 'no';
      if (req.type === 'chooseOption' && /声明一张牌/.test(req.reason || '')) { decl = req.options.map((o) => o.id); return 'wuzhong'; }
      return null;
    };
    g.deck = [C('sha', 'club', 2), C('sha', 'club', 3)]; p.hp = 2; g.players[1].hand = [C('sha', 'club', 9)]; g.players[1].equips.weapon = C('qilin', 'heart', 5); // 让每种牌都有合法目标
    await g.useSkillAction(p, { skill: 'guhuo', cards: [phys.id], targets: [] });
    const need = ['wugu', 'jiu', 'jiedao', 'huogong', 'tiesuo', 'sha', 'tao', 'wuzhong', 'guohe', 'shunshou', 'juedou', 'nanman', 'wanjian', 'taoyuan', 'huosha', 'leisha'];
    const hasAll = need.every((n) => decl && decl.indexOf(n) >= 0);
    const noBad = !decl || !decl.some((n) => ['lebu', 'bingliang', 'qinglong', 'bagua', 'shan', 'wuxie', 'zhadan'].indexOf(n) >= 0);
    t('T92', '蛊惑声明表', hasAll && noBad && p.hand.length === 2,
      '声明选项数=' + (decl ? decl.length : 0) + '，含全部基本/普通锦囊=' + hasAll + '，排除装备/延时/响应牌=' + noBad + '，无中生有后手牌=' + p.hand.length + '（应2）');
  }

  // T93 蛊惑声明真牌红桃被质疑：质疑者失1体力，仍按红桃结算
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const phys = C('wuzhong', 'heart', 7);
    p.hand = [phys]; g.deck = [C('sha', 'club', 2), C('sha', 'club', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /声明一张牌/.test(req.reason || '')) return 'wuzhong';
      if (req.type === 'chooseOption' && /是否质疑/.test(req.reason || '')) return pl.seat === 1 ? 'yes' : 'no';
      return null;
    };
    await g.useSkillAction(p, { skill: 'guhuo', cards: [phys.id], targets: [] });
    t('T93', '蛊惑真牌红桃被质疑仍结算', g.players[1].hp === 3 && g.discardPile.some((c) => c.id === phys.id) && p.hand.length === 2,
      '真牌红桃被质疑：甲hp=' + g.players[1].hp + '（应3，扣1），牌进弃牌堆=' + g.discardPile.some((c) => c.id === phys.id) + '，红桃仍结算：摸牌后手牌=' + p.hand.length + '（应2）');
  }

  // T94 蛊惑声明【五谷丰登】真牌非红桃被质疑：质疑者失1体力，但不结算
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const phys = C('wugu', 'spade', 7);
    p.hand = [phys];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /声明一张牌/.test(req.reason || '')) return 'wugu';
      if (req.type === 'chooseOption' && /是否质疑/.test(req.reason || '')) return pl.seat === 1 ? 'yes' : 'no';
      if (req.type === 'pickFrom') return (req.cards[0] || {}).id;
      return null;
    };
    await g.useSkillAction(p, { skill: 'guhuo', cards: [phys.id], targets: [] });
    const resolved = /【五谷丰登】亮出/.test(g.logs.map((e) => e.text).join('|'));
    t('T94', '蛊惑五谷真非红桃', g.players[1].hp === 3 && !resolved && g.players[2].hand.length === 0,
      '真牌非红桃被质疑：甲hp=' + g.players[1].hp + '（应3），五谷未结算=' + !resolved + '，乙未得牌=' + (g.players[2].hand.length === 0));
  }

  // T95 蛊惑声明【酒】假牌被质疑：质疑者摸1，酒不生效
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const phys = C('sha', 'spade', 7);
    p.hand = [phys];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /声明一张牌/.test(req.reason || '')) return 'jiu';
      if (req.type === 'chooseOption' && /是否质疑/.test(req.reason || '')) return pl.seat === 1 ? 'yes' : 'no';
      return null;
    };
    await g.useSkillAction(p, { skill: 'guhuo', cards: [phys.id], targets: [] });
    t('T95', '蛊惑酒假牌质疑', g.players[1].hand.length === 1 && !p.drank && g.discardPile.some((c) => c.id === phys.id),
      '假牌被质疑：甲手牌=' + g.players[1].hand.length + '（应1，摸1），于吉酒状态=' + (p.drank || 0) + '（应0），牌进弃牌堆=' + g.discardPile.some((c) => c.id === phys.id));
  }

  // T96 蛊惑声明【五谷丰登】真牌无人质疑：正常结算
  {
    const g = game([{ name: '于吉', skills: ['guhuo'], hp: 3, maxHp: 3 }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const phys = C('wugu', 'heart', 7);
    p.hand = [phys];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3), C('tao', 'heart', 4), C('shan', 'diamond', 5), C('tao', 'heart', 6)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /声明一张牌/.test(req.reason || '')) return 'wugu';
      if (req.type === 'chooseOption' && /是否质疑/.test(req.reason || '')) return 'no';
      if (req.type === 'pickFrom') return (req.cards[0] || {}).id;
      return null;
    };
    await g.useSkillAction(p, { skill: 'guhuo', cards: [phys.id], targets: [] });
    const hands = g.players.map((q) => q.hand.length);
    t('T96', '蛊惑五谷无人质疑', hands.every((n) => n === 1) && g.logs.some((e) => /五谷丰登/.test(e.text)),
      '无人质疑：三人手牌=' + JSON.stringify(hands) + '（应各1），五谷日志=' + g.logs.some((e) => /五谷丰登/.test(e.text)));
  }

  // T97 化身：从化身牌技能中选一个（2 选 1）
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    const p = g.players[0];
    p.marks.huashen = { options: [{ general: { id: 991, name: '测试武将', hp: 4, kingdom: '蜀', gender: 'male', skills: ['rende', 'jizhi'], pack: 'x' }, skill: null }], active: 0 };
    let cands = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /选择获得/.test(req.reason || '')) { cands = (req.options || []).map((o) => o.id); return 'jizhi'; }
      return null;
    };
    await g.ensureHuashenSkill(p);
    const added = p.skills.filter((s2) => !['huashen', 'xinsheng'].includes(s2));
    t('T97', '化身自选一个技能', Array.isArray(cands) && cands.length === 2 && added.length === 1 && added[0] === 'jizhi',
      '技能候选=' + JSON.stringify(cands) + '（应2项），获得技能=' + JSON.stringify(added) + '（应只 jizhi）');
  }

  // T98 化身替换：移除旧技能、获得新技能
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    const p = g.players[0];
    const A = { id: 992, name: 'A', hp: 4, kingdom: '蜀', gender: 'male', skills: ['rende'], pack: 'x' };
    const B = { id: 993, name: 'B', hp: 4, kingdom: '蜀', gender: 'male', skills: ['jizhi'], pack: 'x' };
    p.marks.huashen = { options: [{ general: A, skill: null }, { general: B, skill: null }], active: 0 };
    await g.applyHuashen(p, 0);
    const afterA = p.skills.includes('rende');
    await g.applyHuashen(p, 1);
    t('T98', '化身替换技能', afterA && !p.skills.includes('rende') && p.skills.includes('jizhi') && p.marks.huashen.active === 1,
      '首个化身获得rende=' + afterA + '；替换后 rende移除=' + !p.skills.includes('rende') + '，jizhi获得=' + p.skills.includes('jizhi'));
  }

  // T99 新生：加入化身池但不预授予技能
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    const p = g.players[0];
    const A = { id: 994, name: 'A', hp: 4, kingdom: '蜀', gender: 'male', skills: ['rende'], pack: 'x' };
    const B = { id: 995, name: 'B', hp: 4, kingdom: '蜀', gender: 'male', skills: ['jijiang'], pack: 'x' };
    p.marks.huashen = { options: [{ general: A, skill: null }, { general: B, skill: null }], active: 0 };
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /新生/.test(req.reason || '') ? 'yes' : null);
    await g.skillAfterDamage(p, { source: null, amount: 1 });
    const h = p.marks.huashen;
    const newOpt = h.options[2];
    t('T99', '新生加入化身池', h.options.length === 3 && !!newOpt && newOpt.skill === null,
      '新生后化身池=' + h.options.length + '（应3），新牌未预授予技能=' + (!!newOpt && newOpt.skill === null));
  }

  // T99b 新生：每 1 点伤害各触发一次，且可以选择放弃
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    const p = g.players[0];
    p.marks.huashen = { options: [], active: null };
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /新生/.test(req.reason || '')) { asked++; return 'yes'; }
      return null;
    };
    await g.skillAfterDamage(p, { source: null, amount: 2 });
    const got = p.marks.huashen.options.length;
    const g2 = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 3, maxHp: 3 }]);
    const p2 = g2.players[0];
    p2.marks.huashen = { options: [], active: null };
    g2.handler = async (pl, req) => (req.type === 'chooseOption' && /新生/.test(req.reason || '') ? 'no' : null);
    await g2.skillAfterDamage(p2, { source: null, amount: 1 });
    const declined = p2.marks.huashen.options.length === 0;
    t('T99b', '新生每点伤害触发且可放弃', asked === 2 && got === 2 && declined,
      '询问次数=' + asked + '（应2），获得=' + got + '（应2），放弃后=' + p2.marks.huashen.options.length + '（应0）');
  }

  // T100 化身不能声明觉醒技（魂姿）
  {
    const g = game([{ name: '左慈', skills: ['huashen', 'xinsheng'], hp: 1, maxHp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.marks.huashen = { options: [{ general: { id: 996, name: '孙策', hp: 4, kingdom: '吴', gender: 'male', skills: ['jiang', 'hunzi', 'zhiba'], pack: 'x' }, skill: null }], active: 0 };
    let cands = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /选择获得.*技能/.test(req.reason || '')) { cands = (req.options || []).map((o) => o.id); return req.options[0].id; }
      return null;
    };
    await g.skillPhaseStart(p);
    t('T100', '化身不能声明觉醒技/主公技', !p.skills.includes('hunzi') && !p.skills.includes('zhiba') && p.skills.includes('jiang') && p.maxHp === 3,
      '获得技能=' + JSON.stringify(p.skills.filter((x) => !['huashen', 'xinsheng'].includes(x))) + '（应仅 jiang），maxHp=' + p.maxHp + '（应3）');
  }

  // T102 节命/遗计按每点伤害触发
  {
    const g = game([{ name: '荀彧', skills: ['jieming'], hp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    let asks = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /节命/.test(req.reason || '')) { asks++; return 'yes'; }
      if (req.type === 'chooseTargets' && /节命/.test(req.reason || '')) return [0];
      return null;
    };
    await g.damage({ source: g.players[1], target: p, amount: 2, nature: 'normal' });
    t('T102', '节命按每点伤害触发', asks === 2, '受2点伤害，节命询问次数=' + asks + '（应2）');
  }

  // T101 askForSha 保留火杀/雷杀属性
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const fire = C('huosha', 'heart', 10);
    const thunder = C('leisha', 'spade', 9);
    p.hand = [fire, thunder];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'sha') return { cardId: fire.id, as: 'huosha' };
      return null;
    };
    const r1 = await g.askForSha(p, { reason: 'test' });
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'sha') return { cardId: thunder.id, as: 'leisha' };
      return null;
    };
    const r2 = await g.askForSha(p, { reason: 'test' });
    t('T101', 'askForSha 保留属性', !!r1 && r1.name === 'huosha' && r1.nature === 'fire' && !!r2 && r2.name === 'leisha' && r2.nature === 'thunder',
      '火杀返回=' + JSON.stringify(r1) + '，雷杀返回=' + JSON.stringify(r2));
  }


  // ================= 第六批：斗地主专用牌（6100-6105） =================
  // T103 斗地主专属牌堆：108 张，含炸弹/继往/攻守/进退，不影响 8p
  {
    const g = new SGS.Game({ mode: 'ddz', seed: 1, humanSeat: -1, onUpdate() {} });
    g.setup(); g.buildDeck();
    const cnt = (n) => g.deck.filter((c) => c.name === n).length;
    const uniq = new Set(g.deck.map((c) => c.id)).size;
    const special = ['zhadan', 'jiwangkailai', 'gongshoujianbei', 'jintuiziru'].every((n) => cnt(n) === 2);
    const noDelayed = cnt('lebu') === 0 && cnt('bingliang') === 0;
    const g8 = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, onUpdate() {} });
    g8.setup(); g8.buildDeck();
    const isolated = g8.deck.length === 160 && g8.deck.every((c) => c.name !== 'zhadan' && c.name !== 'diqi');
    t('T103', '斗地主专属牌堆', g.deck.length === 108 && uniq === 108 && cnt('sha') === 29 && cnt('shan') === 16 && cnt('tao') === 8 && special && noDelayed && isolated,
      '牌堆=' + g.deck.length + '(108)，去重=' + uniq + '，杀=' + cnt('sha') + '(29) 闪=' + cnt('shan') + '(16) 桃=' + cnt('tao') + '(8)；炸弹/继往/攻守/进退各2=' + special + '；无延时锦囊=' + noDelayed + '；8p仍160且无专属牌=' + isolated);
  }

  // T104 炸弹：抵消敌方锦囊、底价加倍、且不再询问无懈
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: [] }], { mode: 'ddz' });
    const src = g.players[0], farmer = g.players[1];
    const wsp = C('wuzhong', 'heart', 7);
    farmer.hand = [C('zhadan', 'spade', 1)];
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /炸弹/.test(req.reason || '')) return 'yes'; return null; };
    const vc = { id: wsp.id, name: 'wuzhong', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [wsp] };
    const neg = await g.isNullified(vc, src, src);
    const wuxieAsked = g._asks.some((r) => r.need === 'wuxie');
    t('T104', '炸弹抵消锦囊', neg === true && farmer.hand.length === 0 && g.ddzMultiplier === 2 && !wuxieAsked,
      '被抵消=' + neg + '（应true），农民手牌=' + farmer.hand.length + '（炸弹已用，应0），倍率=' + g.ddzMultiplier + '（应2），询问无懈=' + wuxieAsked + '（应false）');
  }

  // T105 炸弹：可抵消敌方【杀】，且倍率封顶
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: [] }], { mode: 'ddz' });
    const src = g.players[0], farmer = g.players[1];
    farmer.hand = [C('zhadan', 'spade', 1)];
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /炸弹/.test(req.reason || '')) return 'yes'; return null; };
    const sha = C('sha', 'spade', 7);
    await g.resolveSlash(src, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [farmer]);
    const hpAfter = farmer.hp;
    // 上限封顶：倍率已达上限再用炸弹不再增加
    g.ddzMultiplier = 4;
    const farmer2 = g.players[2];
    farmer2.hand = [C('zhadan', 'heart', 1)];
    const neg2 = await g.isNullified({ id: 99999, name: 'guohe', type: 'trick', suit: 'club', rank: 3, color: 'black', cards: [] }, src, src);
    t('T105', '炸弹抵消杀与上限', hpAfter === 4 && g.ddzMultiplier === 4 && neg2 === true,
      '杀被抵消后hp=' + hpAfter + '（应4），倍率封顶=' + g.ddzMultiplier + '（应4），二次炸弹=' + neg2);
  }

  // T106 地契：地主开局自动置入防具栏
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: [] }], { mode: 'ddz' });
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption') { asked++; return req.options.some((o) => o.id === 'call') ? 'call' : 'pass'; }
      return null;
    };
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    t('T106', '地契开局置入地主防具', !!lord && lord.equips.armor && lord.equips.armor.name === 'diqi',
      '地主=' + (lord && lord.nameOf ? lord.nameOf : (lord && lord.name)) + '，防具=' + (lord && lord.equips.armor && lord.equips.armor.name) + '（应diqi）');
  }

  // T107 地契：受伤可弃置防止伤害（离装销毁）
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民', role: 'farmer', skills: [] }], { mode: 'ddz' });
    const lord = g.players[0];
    const diqi = g.makeCard('diqi', 'club', 13, 9001);
    lord.equips.armor = diqi;
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /地契/.test(req.reason || '') ? 'yes' : null);
    await g.damage({ source: g.players[1], target: lord, amount: 1 });
    t('T107', '地契防止伤害并销毁', lord.hp === 4 && lord.equips.armor === null && !g.discardPile.some((c) => c.id === 9001),
      '地主hp=' + lord.hp + '（应4），防具=' + lord.equips.armor + '（应null），弃牌堆含地契=' + g.discardPile.some((c) => c.id === 9001) + '（应false，销毁）');
  }

  // T108 地契：被替换/离开防具栏时销毁，不进弃牌堆
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民', role: 'farmer', skills: [] }], { mode: 'ddz' });
    const lord = g.players[0];
    const diqi = g.makeCard('diqi', 'club', 13, 9002);
    lord.equips.armor = diqi;
    g.installEquip(lord, C('bagua', 'spade', 2));
    t('T108', '地契离装销毁', lord.equips.armor && lord.equips.armor.name === 'bagua' && !g.discardPile.some((c) => c.id === 9002) && !lord.hand.some((c) => c.id === 9002),
      '新防具=' + (lord.equips.armor && lord.equips.armor.name) + '（应bagua），弃牌堆含地契=' + g.discardPile.some((c) => c.id === 9002) + '（应false），手牌含地契=' + lord.hand.some((c) => c.id === 9002));
  }

  // T109 攻守兼备：当【万箭齐发】结算
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }], { mode: 'ddz' });
    const p = g.players[0];
    p.role = 'landlord'; g.players[1].role = 'farmer'; g.players[2].role = 'farmer';
    const card = C('gongshoujianbei', 'spade', 10);
    p.hand = [card];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /攻守兼备/.test(req.reason || '')) return 'wanjian';
      if (req.type === 'response') return null; // 不出闪
      return null;
    };
    await g.useVirtualCard(p, [card], 'gongshoujianbei', null, [], {});
    t('T109', '攻守兼备当万箭', g.players[1].hp === 3 && g.players[2].hp === 3,
      '乙hp=' + g.players[1].hp + '（应3），丙hp=' + g.players[2].hp + '（应3）');
  }

  // T110 进退自如：当【五谷丰登】结算
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }], { mode: 'ddz' });
    const p = g.players[0];
    const card = C('jintuiziru', 'club', 4);
    p.hand = [card];
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3), C('tao', 'heart', 4), C('shan', 'diamond', 5), C('tao', 'heart', 6)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /进退自如/.test(req.reason || '')) return 'wugu';
      if (req.type === 'pickFrom') return (req.cards[0] || {}).id;
      return null;
    };
    await g.useVirtualCard(p, [card], 'jintuiziru', null, [], {});
    const hands = g.players.map((q) => q.hand.length);
    t('T110', '进退自如当五谷', hands.every((n) => n === 1),
      '三人手牌=' + JSON.stringify(hands) + '（应各1）');
  }

  // T111 继往开来：弃置所有手牌摸等量
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }], { mode: 'ddz' });
    const p = g.players[0];
    const jw = C('jiwangkailai', 'spade', 6);
    const s1 = C('sha', 'spade', 2), s2 = C('tao', 'heart', 3);
    p.hand = [jw, s1, s2];
    g.deck = [C('sha', 'club', 4), C('shan', 'heart', 5)];
    await g.useVirtualCard(p, [jw], 'jiwangkailai', null, [], {});
    t('T111', '继往开来弃手摸等量', p.hand.length === 2 && !p.hand.some((c) => c.id === s1.id) && !p.hand.some((c) => c.id === s2.id) && g.discardPile.some((c) => c.id === s1.id) && g.discardPile.some((c) => c.id === s2.id),
      '手牌=' + p.hand.length + '（应2），原两张已弃=' + (!p.hand.some((c) => c.id === s1.id) && !p.hand.some((c) => c.id === s2.id)));
  }


  // ================= 第七批：斗地主农民技能 聚众/共济 =================
  // T112 地主无技能，两名农民获得【聚众】【共济】
  {
    const g = game([{ name: 'P0', role: 'farmer', skills: [] }, { name: 'P1', role: 'farmer', skills: [] }, { name: 'P2', role: 'farmer', skills: [] }], { mode: 'ddz' });
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    g.handler = async (pl, req) => { if (req.type === 'chooseOption') return req.options.some((o) => o.id === 'call') ? 'call' : 'pass'; return null; };
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    const farmers = g.players.filter((p) => p.role === 'farmer');
    const farmersOk = farmers.length === 2 && farmers.every((p) => p.skills.includes('juzhong') && p.skills.includes('gongji'));
    const lordOk = lord && !lord.skills.includes('juzhong') && !lord.skills.includes('gongji');
    t('T112', '斗地主农民技能授予', farmersOk && lordOk,
      '农民技能=' + farmers.map((p) => p.skills.filter((s2) => s2 === 'juzhong' || s2 === 'gongji').join('+')).join(' / ') + '；地主有聚众/共济=' + (!!lord && lord.skills.some((s2) => s2 === 'juzhong' || s2 === 'gongji')));
  }

  // T113 聚众（杀）：队友弃同名【杀】令此杀伤害+1
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const sha = C('sha', 'spade', 7);
    A.hand = [sha];
    B.hand = [C('sha', 'heart', 8)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /聚众/.test(req.reason || '') ? 'yes' : null);
    await g.resolveSlash(A, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [L]);
    t('T113', '聚众杀伤害+1', L.hp === 2 && B.hand.length === 0,
      '地主hp=' + L.hp + '（应2），B手牌=' + B.hand.length + '（同名杀已弃，应0）');
  }

  // T114 聚众（杀）：没有同名【杀】时不触发
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const sha = C('sha', 'spade', 7);
    A.hand = [sha];
    B.hand = [C('shan', 'heart', 8)];
    let asked = 0;
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) asked++; return 'yes'; };
    await g.resolveSlash(A, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [L]);
    t('T114', '聚众无同名牌不触发', L.hp === 3 && asked === 0 && B.hand.length === 1,
      '地主hp=' + L.hp + '（应3），聚众询问=' + asked + '（应0），B手牌=' + B.hand.length + '（应保留）');
  }

  // T115 聚众（闪）：队友实际【闪】生效后弃一名角色一张牌
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const shanA = C('shan', 'diamond', 2);
    A.hand = [shanA];
    B.hand = [C('shan', 'club', 3)];
    L.hand = [C('tao', 'heart', 4), C('sha', 'spade', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan' && pl.seat === A.seat) return { cardId: shanA.id };
      if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets' && /聚众/.test(req.reason || '')) return [L.seat];
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    const sha = C('sha', 'spade', 9);
    await g.resolveSlash(L, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 9, color: 'black', cards: [sha] }, [A]);
    t('T115', '聚众闪弃牌', A.hp === 4 && B.hand.length === 0 && L.hand.length === 1,
      'A hp=' + A.hp + '（闪生效应4），B手牌=' + B.hand.length + '（同名闪已弃，应0），地主手牌=' + L.hand.length + '（被弃1，应1）');
  }

  // T116 聚众（桃）：桃生效后使用者摸两张
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [], hp: 3 }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const A = g.players[1], B = g.players[2];
    const tao = C('tao', 'heart', 4);
    A.hand = [tao];
    B.hand = [C('tao', 'heart', 5)];
    g.deck = [C('sha', 'spade', 6), C('sha', 'club', 7)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /聚众/.test(req.reason || '') ? 'yes' : null);
    await g.useVirtualCard(A, [tao], 'tao', null, [A], {});
    t('T116', '聚众桃摸两张', A.hp === 4 && A.hand.length === 2 && B.hand.length === 0,
      'A hp=' + A.hp + '（应4），A手牌=' + A.hand.length + '（摸2，应2），B手牌=' + B.hand.length + '（同名桃已弃，应0）');
  }

  // T117 聚众（酒）：弃同名【酒】令下一张【杀】伤害额外+1
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const jiu = C('jiu', 'spade', 3), sha = C('sha', 'spade', 7);
    A.hand = [jiu, sha];
    B.hand = [C('jiu', 'club', 4)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /聚众/.test(req.reason || '') ? 'yes' : null);
    await g.useVirtualCard(A, [jiu], 'jiu', null, [A], {});
    await g.resolveSlash(A, { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [L]);
    t('T117', '聚众酒强化杀', L.hp === 1 && B.hand.length === 0,
      '地主hp=' + L.hp + '（酒1+酒强化1+基础1=3伤害，应1），B手牌=' + B.hand.length + '（同名酒已弃，应0）');
  }

  // T118 共济：队友受伤前弃一张牌转移伤害，限定一次
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['gongji'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    B.hand = [C('shan', 'heart', 2)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /共济/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'chooseCards' && /共济/.test(req.reason || '')) return [req.cards[0].id];
      return null;
    };
    await g.damage({ source: L, target: A, amount: 1 });
    const first = { aHp: A.hp, bHp: B.hp, once: !!B.once.gongji, asked };
    await g.damage({ source: L, target: A, amount: 1 });
    t('T118', '共济转移与限定一次', first.aHp === 4 && first.bHp === 3 && first.once === true && asked === 1 && A.hp === 3,
      '第一次：A hp=' + first.aHp + '（应4），B hp=' + first.bHp + '（应3），once=' + first.once + '，询问=' + first.asked + '（应1）；第二次 A hp=' + A.hp + '（应3，不再转移）');
  }


  // T119 聚众（酒·濒死当桃）：弃同名【酒】令回复量 +1
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [], hp: 4 }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const jiuA = C('jiu', 'spade', 3);
    A.hp = 0; A.hand = [jiuA];
    B.hand = [C('jiu', 'club', 4)];
    g.handler = async (pl, req) => {
      if (req.need === 'tao') return { cardId: jiuA.id, as: 'tao', skill: 'jiu' };
      if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.dying(A, L);
    t('T119', '聚众酒濒死回复+1', A.alive === true && A.hp === 2 && B.hand.length === 0,
      'A hp=' + A.hp + '（酒当桃1+聚众1=2，应2），B手牌=' + B.hand.length + '（同名酒已弃，应0）');
  }

  // T120 聚众（桃·濒死）：救回后使用者摸两张
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [], hp: 4 }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const taoA = C('tao', 'heart', 4);
    A.hp = 0; A.hand = [taoA];
    B.hand = [C('tao', 'heart', 5)];
    g.deck = [C('sha', 'spade', 6), C('sha', 'club', 7)];
    g.handler = async (pl, req) => {
      if (req.need === 'tao') return { cardId: taoA.id, as: 'tao' };
      if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.dying(A, L);
    t('T120', '聚众桃濒死摸两张', A.alive === true && A.hp === 1 && A.hand.length === 2 && B.hand.length === 0,
      'A hp=' + A.hp + '（应1），A手牌=' + A.hand.length + '（救回后摸2，应2），B手牌=' + B.hand.length + '（同名桃已弃，应0）');
  }


  // ================= 第八批：斗地主模式级规则 =================
  // T121 地主初始体力固定 4（官方，1.1.4 起恢复）
  {
    const g = game([{ name: 'P0', role: 'farmer', skills: [], maxHp: 3 }, { name: 'P1', role: 'farmer', skills: [] }, { name: 'P2', role: 'farmer', skills: [] }], { mode: 'ddz' });
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    g.handler = async (pl, req) => { if (req.type === 'chooseOption') return (pl.seat === 0 && req.options.some((o) => o.id === 'call')) ? 'call' : 'pass'; return null; };
    await g.ddzAuction();
    const lord = g.players.find((p) => p.role === 'landlord');
    t('T121', '地主初始体力固定 4', !!lord && lord.seat === 0 && lord.maxHp === 4 && lord.hp === 4,
      '地主座位=' + (lord && lord.seat) + '，maxHp=' + (lord && lord.maxHp) + '（应4），hp=' + (lord && lord.hp) + '（应4）');
  }

  // T122 场次倍率上限：基础场2 / 高级场4 / 练兵场2
  {
    const mk = (scene) => new SGS.Game({ mode: 'ddz', seed: 1, humanSeat: -1, ddzScene: scene, onUpdate() {} });
    const out = {};
    for (const s2 of ['basic', 'advanced', 'practice']) {
      const g = mk(s2);
      g.ddzMultiplier = 1;
      g.doubleDdzBase(); const m1 = g.ddzMultiplier;
      g.doubleDdzBase(); g.doubleDdzBase(); const m2 = g.ddzMultiplier;
      out[s2] = [g.ddzMaxMultiple, m1, m2];
    }
    t('T122', '斗地主场次倍率上限', out.basic.join() === '2,2,2' && out.advanced.join() === '4,2,4' && out.practice.join() === '2,2,2',
      '基础场=' + JSON.stringify(out.basic) + '（上限2），高级场=' + JSON.stringify(out.advanced) + '（上限4），练兵场=' + JSON.stringify(out.practice) + '（上限2）');
  }

  // T123 第 11 轮进入鏖战
  {
    const g = game([{ name: 'P0', role: 'farmer', skills: [] }, { name: 'P1', role: 'farmer', skills: [] }, { name: 'P2', role: 'landlord', skills: [] }], { mode: 'ddz' });
    g.turnCount = 30; // 3 人：第 10 轮
    const r10 = g.ddzRound, f10 = g.ddzFierce;
    g.turnCount = 31; // 第 11 轮
    const r11 = g.ddzRound, f11 = g.ddzFierce;
    const g8 = game([{ name: 'A', skills: [] }, { name: 'B', skills: [] }], { mode: '8p' });
    g8.turnCount = 99;
    t('T123', '第11轮鏖战', r10 === 10 && f10 === false && r11 === 11 && f11 === true && g8.ddzFierce === false,
      'turn30→轮' + r10 + '/fierce=' + f10 + '（应10/false）；turn31→轮' + r11 + '/fierce=' + f11 + '（应11/true）；8p fierce=' + g8.ddzFierce);
  }

  // T124 鏖战：桃不能当【桃】（不能用于濒死求桃）
  {
    const g = game([{ name: 'P0', role: 'farmer', skills: [] }, { name: 'P1', role: 'farmer', skills: [] }, { name: 'P2', role: 'landlord', skills: [] }], { mode: 'ddz' });
    const healer = g.players[1], dying = g.players[0];
    const tao = C('tao', 'heart', 3);
    healer.hand = [tao];
    g.handler = async (pl, req) => (req.need === 'tao' ? { cardId: tao.id, as: 'tao' } : null);
    g.turnCount = 1;
    const normal = await g.askForPeach(healer, dying);
    g.turnCount = 31;
    const fierce = await g.askForPeach(healer, dying);
    t('T124', '鏖战桃不能当桃', normal && normal.cardId === tao.id && fierce === null,
      '非鏖战可出桃=' + !!normal + '；鏖战 askForPeach=' + JSON.stringify(fierce) + '（应null）');
  }

  // T125 鏖战：桃可当【杀】或【闪】
  {
    const g = game([{ name: 'P0', role: 'farmer', skills: [] }, { name: 'P1', role: 'farmer', skills: [] }, { name: 'P2', role: 'landlord', skills: [] }], { mode: 'ddz' });
    const p = g.players[1];
    const tao = C('tao', 'heart', 3);
    p.hand = [tao];
    g.turnCount = 1;
    const actsNormal = g.buildPlayActions(p);
    const shanNormal = g.shanOptions(p).some((o) => o.cardId === tao.id && o.as === 'shan');
    g.turnCount = 31;
    const actsFierce = g.buildPlayActions(p);
    const asSha = actsFierce.some((a) => a.kind === 'card' && a.as === 'sha' && (a.subcards || []).includes(tao.id));
    const noTao = !actsFierce.some((a) => a.kind === 'card' && a.as === 'tao');
    const shanFierce = g.shanOptions(p).some((o) => o.cardId === tao.id && o.as === 'shan');
    const shaFierce = g.shaOptions(p).some((o) => o.cardId === tao.id && o.as === 'sha');
    t('T125', '鏖战桃当杀闪', !actsNormal.some((a) => a.as === 'sha' && (a.subcards || []).includes(tao.id)) && !shanNormal && asSha && noTao && shanFierce && shaFierce,
      '非鏖战桃当杀=' + actsNormal.some((a) => a.as === 'sha') + '/当闪=' + shanNormal + '（应false）；鏖战桃当杀=' + asSha + '，无桃动作=' + noTao + '，可当闪=' + shanFierce + '，可当杀响应=' + shaFierce);
  }

  // T126 农民互看手牌（引擎判定）
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农A', role: 'farmer', skills: [] }, { name: '农B', role: 'farmer', skills: [] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const g8 = game([{ name: 'A', skills: [] }, { name: 'B', skills: [] }], { mode: '8p' });
    t('T126', '农民互看手牌', g.canSeeHand(A, B) === true && g.canSeeHand(B, A) === true && g.canSeeHand(A, L) === false && g.canSeeHand(L, A) === false && g8.canSeeHand(g8.players[0], g8.players[1]) === false,
      '农A看农B=' + g.canSeeHand(A, B) + '，农B看农A=' + g.canSeeHand(B, A) + '，农看地主=' + g.canSeeHand(A, L) + '，地看农=' + g.canSeeHand(L, A) + '，8p=' + g8.canSeeHand(g8.players[0], g8.players[1]));
  }


  // T127 鏖战：桃当【杀】时不可聚众
  {
    const g = game([{ name: '地主', role: 'landlord', skills: [] }, { name: '农民A', role: 'farmer', skills: [] }, { name: '农民B', role: 'farmer', skills: ['juzhong'] }], { mode: 'ddz' });
    const L = g.players[0], A = g.players[1], B = g.players[2];
    const tao = C('tao', 'heart', 3);
    A.hand = [tao];
    B.hand = [C('sha', 'spade', 4)];
    g.turnCount = 31;
    let asked = 0;
    g.handler = async (pl, req) => { if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) { asked++; return 'yes'; } return null; };
    await g.resolveSlash(A, { id: tao.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'heart', rank: 3, color: 'red', cards: [tao] }, [L]);
    t('T127', '鏖战桃当杀不可聚众', asked === 0 && B.hand.length === 1 && L.hp === 3,
      '聚众询问=' + asked + '（应0），B手牌=' + B.hand.length + '（应保留），地主hp=' + L.hp + '（应3）');
  }


  // ================= 第九批：地主双将 =================
  // 公共构造：座位0地主（handler 只让 0 号叫地主），第二将选郭嘉（3体力/2技能）
  const ddzDualSetup = async (secondName) => {
    const g = game([
      { name: '甄姬', role: 'farmer', skills: ['qingguo', 'luoshen'], gender: 'female' },
      { name: '甲', role: 'farmer', skills: [] },
      { name: '乙', role: 'farmer', skills: [] },
    ], { mode: 'ddz' });
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3)];
    let secondReq = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption') {
        if (req.options.some((o) => o.id === 'call')) return pl.seat === 0 ? 'call' : 'pass';
        return 'pass';
      }
      if (req.type === 'chooseGeneral') {
        secondReq = req;
        const idx = (req.candidates || []).findIndex((x) => x.name === secondName);
        return { index: idx >= 0 ? idx : 0 };
      }
      return null;
    };
    await g.ddzAuction();
    return { g, secondReq, lord: g.players.find((p) => p.role === 'landlord') };
  };

  // T128 地主双将：第二将技能全量合并、体力固定4、性别取第一将
  {
    const { g, secondReq, lord } = await ddzDualSetup('郭嘉');
    const names = (secondReq && secondReq.candidates || []).map((c) => c.name);
    const skills = lord.skills || [];
    const uniq = new Set(skills).size === skills.length;
    const merged = ['yiji', 'tiandu'].every((s2) => skills.includes(s2)) && skills.includes('qingguo') && skills.includes('luoshen');
    t('T128', '地主双将技能合并', !!lord.secondGeneral && lord.secondGeneral.name === '郭嘉' && lord.general.name === '甄姬' && lord.gender === 'female' && lord.maxHp === 4 && merged && uniq && names.indexOf('甄姬') < 0,
      '第二将=' + (lord.secondGeneral && lord.secondGeneral.name) + '，仍显示第一将=' + lord.general.name + '，性别=' + lord.gender + '，maxHp=' + lord.maxHp + '（应4），技能=' + JSON.stringify(skills) + '，候选已排除甄姬=' + (names.indexOf('甄姬') < 0) + '，无重复=' + uniq);
  }

  // T129 AI 地主自动选第二将
  {
    const g = new SGS.Game({ mode: 'ddz', seed: 7, humanSeat: -1, onUpdate() {} });
    g.agents = Array.from({ length: 3 }, (_, i) => new SGS.AI(g, i, { speed: 0 }));
    await g.start();
    const lord = g.players.find((p) => p.role === 'landlord');
    const inactive = (lord && lord.dualInactiveSkills) || [];
    const ok = !!lord && !!lord.secondGeneral && lord.secondGeneral.id !== (lord.general && lord.general.id) && (lord.secondGeneral.skills || []).every((s2) => lord.skills.includes(s2) || inactive.some((x) => x.id === s2));
    t('T129', 'AI地主自动双将', ok, '地主=' + (lord && lord.general.name) + '，第二将=' + (lord && lord.secondGeneral && lord.secondGeneral.name) + '，技能已合并=' + ok);
  }

  // T130 快照/restore 保留 secondGeneral 与合并技能
  {
    const { g, lord } = await ddzDualSetup('郭嘉');
    const snap = g.snapshot();
    const g2 = new SGS.Game({ mode: 'ddz', seed: 1, humanSeat: -1, onUpdate() {} });
    g2.restore(snap);
    const lord2 = g2.players.find((p) => p.role === 'landlord');
    const sameSkills = JSON.stringify([...(lord2.skills || [])].sort()) === JSON.stringify([...(lord.skills || [])].sort());
    t('T130', '双将存档恢复', !!lord2.secondGeneral && lord2.secondGeneral.name === '郭嘉' && lord2.general.name === '甄姬' && lord2.maxHp === 4 && lord2.gender === 'female' && sameSkills,
      'restore 后 secondGeneral=' + (lord2.secondGeneral && lord2.secondGeneral.name) + '，第一将=' + lord2.general.name + '，maxHp=' + lord2.maxHp + '（应4），技能一致=' + sameSkills);
  }

  // T131 非斗地主模式不受影响（无 secondGeneral）
  {
    const g = new SGS.Game({ mode: '8p', seed: 5, humanSeat: -1, onUpdate() {} });
    g.setup();
    await g.draft();
    const anySecond = g.players.some((p) => p.secondGeneral);
    t('T131', '双将仅斗地主', g.ddzMode === false && !anySecond, '8p 出现 secondGeneral=' + anySecond + '（应false）');
  }

  // T132 双将不触发第二将的主公技（地主不是 lord 身份）
  {
    const { g, lord } = await ddzDualSetup('刘备');
    const acts = g.buildPlayActions(lord);
    const jijiangAct = acts.some((a) => a.skill === 'jijiang');
    t('T132', '双将不触发主公技', !(lord.skills || []).includes('jijiang') && !jijiangAct && lord.role === 'landlord',
      '第二将刘备技能含jijiang=' + (lord.skills || []).includes('jijiang') + '（应false），出牌动作含激将=' + jijiangAct + '（应false），role=' + lord.role);
  }


  // ================= 第十批：神速/巧变阶段时机 =================
  // T133 神速①：判定阶段开始时发动（准备阶段不再触发），跳过判定+摸牌
  {
    const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    let startAsk = 0, judgeAsk = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /神速/.test(req.reason || '')) {
        if (/神速①/.test(req.reason || '')) { judgeAsk++; return 'yes'; }
        startAsk++;
      }
      if (req.type === 'chooseTargets' && /神速/.test(req.reason || '')) return [1];
      return null;
    };
    await g.skillPhaseStart(p);
    const startAfter = startAsk;
    await g.phaseJudge(p);
    t('T133', '神速①改为判定阶段开始', startAfter === 0 && judgeAsk === 1 && p.skip.judge === true && p.skip.draw === true && p.flags.shensuUsed === true && q.hp === 3,
      '准备阶段询问=' + startAfter + '（应0），判定阶段询问=' + judgeAsk + '（应1），skip.judge/draw=' + p.skip.judge + '/' + p.skip.draw + '，甲hp=' + q.hp + '（应3）');
  }

  // T134 神速②：摸牌阶段与出牌阶段之间发动，弃装备+视为杀+跳过出牌，摸牌仍正常
  {
    const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    const eq = C('qinglong', 'spade', 5);
    p.equips.weapon = eq;
    g.deck = [C('sha', 'spade', 2), C('sha', 'club', 3), C('sha', 'heart', 4)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /神速②/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'response' && req.need === 'discardEquip') return { cardId: eq.id };
      if (req.type === 'chooseTargets' && /神速②/.test(req.reason || '')) return [1];
      return null;
    };
    await g.phaseDraw(p); const early = asked;
    await g.phasePlay(p);
    t('T134', '神速②在摸牌之后、出牌之前', early === 0 &&  asked === 1 && p.equips.weapon === null && p.skip.play === true && p.flags.shensu2Used === true && q.hp === 3 && p.hand.length === 2,
      '询问=' + asked + '（应1），武器=' + p.equips.weapon + '（应null），skip.play=' + p.skip.play + '，甲hp=' + q.hp + '，摸牌后手牌=' + p.hand.length + '（应2）');
  }

  // T135 神速同回合不重复：第二次判定阶段不再询问
  {
    const g = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /神速①/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'chooseTargets' && /神速/.test(req.reason || '')) return [1];
      return null;
    };
    await g.skillPhaseHook(p, 'judge');
    await g.skillPhaseHook(p, 'judge');
    t('T135', '神速同回合不重复', asked === 1 && p.flags.shensuUsed === true, '两次判定阶段钩子询问次数=' + asked + '（应1），已用标记=' + p.flags.shensuUsed);
  }

  // T136 巧变：判定阶段开始弃牌跳过判定
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const c1 = C('sha', 'spade', 7), c2 = C('tao', 'heart', 2);
    p.hand = [c1, c2];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /巧变/.test(req.reason || '')) return [c1.id];
      return null;
    };
    await g.phaseJudge(p);
    t('T136', '巧变跳过判定', p.skip.judge === true && p.hand.length === 1 && g.discardPile.some((c) => c.id === c1.id),
      'skip.judge=' + p.skip.judge + '，手牌=' + p.hand.length + '（应1），弃牌堆含所选=' + g.discardPile.some((c) => c.id === c1.id));
  }

  // T137 巧变：摸牌阶段跳过并至多获得两名角色各一张手牌
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], a = g.players[1], b = g.players[2];
    p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 2)];
    a.hand = [C('sha', 'club', 3)];
    b.hand = [C('shan', 'diamond', 4)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'chooseCards' && /巧变/.test(req.reason || '')) return [p.hand[0].id];
      if (req.type === 'chooseTargets' && /巧变/.test(req.reason || '')) return [1, 2];
      return null;
    };
    await g.phaseDraw(p);
    t('T137', '巧变跳过摸牌并获得手牌', asked === 1 && p.skip.draw === true && a.hand.length === 0 && b.hand.length === 0 && p.hand.length === 3,
      '询问=' + asked + '，skip.draw=' + p.skip.draw + '，甲乙手牌=' + a.hand.length + '/' + b.hand.length + '（应0/0），张郃手牌=' + p.hand.length + '（弃1得2=3）');
  }

  // T138 巧变：出牌阶段跳过并移动场上一张牌
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], a = g.players[1], b = g.players[2];
    p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 2)];
    const armor = C('bagua', 'spade', 2);
    a.equips.armor = armor;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /巧变/.test(req.reason || '')) return [p.hand[0].id];
      if (req.type === 'chooseTargets' && /选择要移动其场上牌的角色/.test(req.reason || '')) return [1];
      if (req.type === 'chooseTargets' && /选择移动到的角色/.test(req.reason || '')) return [2];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.phasePlay(p);
    t('T138', '巧变跳过出牌并移牌', p.skip.play === true && a.equips.armor === null && b.equips.armor && b.equips.armor.id === armor.id,
      'skip.play=' + p.skip.play + '，甲防具=' + a.equips.armor + '（应null），乙防具=' + (b.equips.armor && b.equips.armor.name) + '（应bagua）');
  }

  // T139 巧变：弃牌阶段跳过弃牌
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'], hp: 1, maxHp: 4 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 2), C('sha', 'club', 3), C('tao', 'heart', 4), C('shan', 'diamond', 5), C('sha', 'heart', 6)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /巧变/.test(req.reason || '')) return [p.hand[0].id];
      return null;
    };
    await g.phaseDiscard(p);
    t('T139', '巧变跳过弃牌', p.skip.discard === true && p.hand.length === 4,
      'skip.discard=' + p.skip.discard + '，手牌=' + p.hand.length + '（弃1后4，未再弃到体力上限）');
  }

  // T140 非对应技能/模式不误触发；出牌阶段不再有神速②/巧变入口
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.handler = async () => null;
    await g.phaseJudge(g.players[0]);
    const noAsk = g._asks.length === 0;
    const g2 = game([{ name: '夏侯渊', skills: ['shensu'] }, { name: '张郃', skills: ['qiaobian'] }]);
    const acts = g2.buildPlayActions(g2.players[0]).concat(g2.buildPlayActions(g2.players[1]));
    const noSkillActs = !acts.some((a) => a.skill === 'shensu2' || a.skill === 'qiaobian');
    t('T140', '阶段钩子按技能/模式触发', noAsk && noSkillActs,
      '无技能判定阶段询问=' + g._asks.length + '（应0），出牌阶段神速②/巧变入口=' + !noSkillActs + '（应false）');
  }

  // T141 巧变没有次数限制：跳过判定后仍可跳过摸牌阶段
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 7), C('tao', 'heart', 2)];
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /巧变/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'chooseCards' && /巧变/.test(req.reason || '')) return [p.hand[0].id];
      return null;
    };
    await g.skillPhaseHook(p, 'judge');
    await g.skillPhaseHook(p, 'draw');
    t('T141', '巧变不同阶段可各发动一次', asked === 2 && p.skip.draw === true,
      '询问次数=' + asked + '（应2），skip.draw=' + p.skip.draw + '（应true）');
  }

  // ================= 变体扩展包（默认关闭） =================
  // T142 数据完整性：30 名、pack=extras、技能可解析、无 id 冲突、按原版性别/体力
  {
    const ids = D.EXTRA_GENERALS.map((g) => g.id);
    const expected = [61, 108, 299, 300, 301, 302, 303, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 318, 319, 320, 440, 441, 442, 443, 444, 445, 446];
    const idOk = ids.length === 30 && expected.every((id) => ids.includes(id));
    const packOk = D.EXTRA_GENERALS.every((g) => g.pack === 'extras' && g.variant === true);
    const skillOk = D.EXTRA_GENERALS.every((g) => g.skills.every((id) => !!D.SKILLS[id]));
    const baseOk = D.EXTRA_GENERALS.every((g) => g.baseGeneral == null || D.GENERALS.some((b) => b.id === g.baseGeneral && b.pack !== 'extras'));
    const hw = (id) => { const g = D.GENERALS.find((x) => x.id === id); return g && [g.name, g.kingdom, g.hp, g.gender].join('/'); };
    const hwOk = hw(446) === '华雄/群/6/male' && hw(108) === 'SP赵云/群/3/male' && hw(309) === '大乔/吴/3/female' && hw(299) === '刘备/蜀/4/male';
    const noDup = new Set(D.GENERALS.map((g) => g.id)).size === D.GENERALS.length;
    t('T142', '变体扩展数据完整性', idOk && packOk && skillOk && baseOk && hwOk && noDup && D.EXTRAS_PACK.defaultEnabled === false,
      `ids=${ids.length}/30，pack=${packOk}，技能可解析=${skillOk}，baseGeneral 可解析=${baseOk}，` +
      `446=${hw(446)}，108=${hw(108)}，309=${hw(309)}，id 不重复=${noDup}，默认关闭=${!D.EXTRAS_PACK.defaultEnabled}`);
  }

  // T143 默认关闭：8p/1v1/3v3 选将池与化身池都看不到变体将
  {
    let leak = 0, total = 0;
    for (const mode of ['8p', '1v1', '3v3']) {
      for (let seed = 1; seed <= 3; seed++) {
        const g = new SGS.Game({ mode, seed, humanSeat: -1, onUpdate() {} });
        g.setup();
        const cands = g.players.reduce((a, p) => a.concat(p.candidates || []), []);
        total += cands.length;
        if (cands.some((x) => x.pack === 'extras')) leak++;
      }
    }
    // 斗地主地主双将池：默认也不含变体
    const gd = new SGS.Game({ mode: 'ddz', seed: 9, humanSeat: -1, onUpdate() {} });
    gd.players = [P({ name: '地主', role: 'landlord', skills: [] }, 0), P({ name: '甲', role: 'farmer', skills: [] }, 1), P({ name: '乙', role: 'farmer', skills: [] }, 2)];
    gd.players.forEach((p, i) => { p.general = { id: 900 + i, name: '测试' + i, kingdom: '群', gender: 'male', hp: 4, skills: [], pack: 'x' }; });
    const pool = gd.availableGenerals().filter((x) => !gd.players.some((p) => p.general.id === x.id || p.general.name === x.name));
    const ddzLeak = pool.some((x) => x.pack === 'extras');
    // 化身：未开启时池内不得出现变体
    const gh = new SGS.Game({ mode: '8p', seed: 5, humanSeat: -1, onUpdate() {} });
    gh.players = [P({ name: '左慈', skills: ['huashen'] }, 0)];
    gh.initHuashen(gh.players[0]);
    const hsLeak = gh.players[0].marks.huashen.options.some((o) => o.general.pack === 'extras');
    t('T143', '默认关闭时各模式将池无变体', leak === 0 && !ddzLeak && !hsLeak,
      `8p/1v1/3v3 共 ${total} 张候选泄漏=${leak}，地主双将池泄漏=${ddzLeak}，化身池泄漏=${hsLeak}`);
  }

  // T144 开启 extras 后进入 8p 与 3v3 将池，draft 实际可选到
  {
    const g = game([], {});
    g.packs = ['标准', '风', '火', '林', '山', 'extras'];
    g.extrasEnabled = true;
    const avail = g.availableGenerals();
    g.shuffle = (arr) => arr.slice().sort((a, b) => ((a.pack === 'extras' ? 0 : 1) - (b.pack === 'extras' ? 0 : 1)) || a.id - b.id);
    g.setup();
    const cands = g.players.reduce((a, p) => a.concat(p.candidates || []), []);
    const visible = cands.filter((x) => x.pack === 'extras').length;
    g.handler = async () => null;
    await g.draft();
    const drafted = g.players.filter((p) => p.general && p.general.pack === 'extras').length;

    const g3 = game([], {});
    g3.mode = '3v3';
    g3.packs = ['标准', '风', '火', '林', '山', 'extras'];
    g3.extrasEnabled = true;
    g3.shuffle = (arr) => arr.slice().sort((a, b) => ((a.pack === 'extras' ? 0 : 1) - (b.pack === 'extras' ? 0 : 1)) || a.id - b.id);
    g3.setup();
    const c3 = g3.players.reduce((a, p) => a.concat(p.candidates || []), []);
    const v3 = c3.filter((x) => x.pack === 'extras').length;
    t('T144', '开启 extras 后变体进入将池且可被选到', avail.filter((x) => x.pack === 'extras').length === 30 && visible > 0 && drafted > 0 && v3 > 0,
      `可用将池=${avail.length}（含变体 ${avail.filter((x) => x.pack === 'extras').length}），8p 候选含变体=${visible}，draft 选中变体人数=${drafted}，3v3 候选含变体=${v3}`);
  }

  // T145 门控 API：packs 含 extras / opts.extras / setExtras，显式 false 优先
  {
    const a = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, packs: ['标准', 'extras'], onUpdate() {} });
    const b = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, packs: ['标准'], extras: true, onUpdate() {} });
    const c = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, packs: ['标准', 'extras'], extras: false, onUpdate() {} });
    const d = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, packs: ['标准'], onUpdate() {} });
    const e = D.isExtrasEnabled(['标准', 'extras']) === true && D.isExtrasEnabled(['标准']) === false;
    d.setExtras(true);
    const f = d.extrasOn() === true && d.availableGenerals().some((x) => x.pack === 'extras');
    d.setExtras(false);
    const h = d.extrasOn() === false && !d.availableGenerals().some((x) => x.pack === 'extras');
    t('T145', '变体扩展门控 API', a.extrasOn() && b.extrasOn() && !c.extrasOn() && e && f && h,
      `packs含extras=${a.extrasOn()}，opts.extras=${b.extrasOn()}，显式false=${!c.extrasOn()}，` +
      `isExtrasEnabled=${e}，setExtras(true→false)=${f}/${h}`);
  }

  // T146 地主双将：开启 extras 时第二武将可取变体，技能去重合并
  {
    const g = game([
      { name: '地主', role: 'landlord', skills: ['rende', 'jijiang'] },
      { name: '甲', role: 'farmer', skills: [] },
      { name: '乙', role: 'farmer', skills: [] },
    ], { mode: 'ddz' });
    g.extrasEnabled = true;
    g.players[0].general = { id: 299, name: '刘备', kingdom: '蜀', gender: 'male', hp: 4, skills: ['rende', 'jijiang'], pack: 'extras' };
    g.players[1].general = { id: 2, name: '关羽', kingdom: '蜀', gender: 'male', hp: 4, skills: ['wusheng'], pack: '标准' };
    g.players[2].general = { id: 3, name: '张飞', kingdom: '蜀', gender: 'male', hp: 4, skills: ['paoxiao'], pack: '标准' };
    let pool = null;
    g.handler = async (p, req) => {
      if (req.type === 'chooseGeneral') {
        pool = req.candidates;
        const i = pool.findIndex((x) => x.id === 446);
        return { index: i };
      }
      return null;
    };
    await g.ddzPickSecondGeneral(g.players[0]);
    const lord = g.players[0];
    const sk = lord.skills;
    const merged = lord.secondGeneral && lord.secondGeneral.id === 446 && sk.includes('j_yaowu') && sk.includes('shizhan') && sk.includes('rende') && sk.includes('jijiang');
    const noDup = new Set(sk).size === sk.length;
    const poolLeak = pool ? pool.some((x) => x.pack === 'extras') : false;
    t('T146', '地主双将合并变体技能', merged && noDup && poolLeak,
      `第二武将=${lord.secondGeneral && lord.secondGeneral.name}(${lord.secondGeneral && lord.secondGeneral.pack})，技能=${sk.join(',')}，无重复=${noDup}，双将池含变体=${poolLeak}`);
  }

  // T147 存档：extras 开关写入快照并可恢复
  {
    const g = game([{ name: '甲', skills: [] }]);
    g.extrasEnabled = true;
    const snap = g.snapshot();
    const g2 = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, onUpdate() {} });
    g2.restore(JSON.parse(JSON.stringify(snap)));
    const g3 = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, onUpdate() {} });
    const snap3 = g3.snapshot();
    const g4 = new SGS.Game({ mode: '8p', seed: 1, humanSeat: -1, onUpdate() {} });
    g4.restore(JSON.parse(JSON.stringify(snap3)));
    t('T147', '变体扩展开关进入存档', snap.extras === true && g2.extrasOn() === true && snap3.extras === false && g4.extrasOn() === false,
      `开启快照=${snap.extras}→恢复=${g2.extrasOn()}，默认快照=${snap3.extras}→恢复=${g4.extrasOn()}`);
  }

  // T148 义从：距离 -1；体力≤2 时他人计算与你的距离 +1
  {
    const g = game([{ name: '公孙瓒', skills: ['yicong'], hp: 4 }, { name: '甲' }, { name: '乙' }, { name: '丙', skills: ['yicong'] }, { name: '丁' }]);
    const [a, b, c, d] = g.players;
    const base = g.distance(b, c); // 无技能基准：相邻 = 1
    const far = g.distance(a, c);  // 原始 2，义从 -1
    d.hp = 4;
    const healthy = g.distance(a, d); // 原始 2，义从 -1 = 1
    d.hp = 2;
    const wounded = g.distance(a, d); // 原始 2 -1(自己) +1(对方受伤) = 2
    t('T148', '义从距离修正', base === 1 && far === 1 && healthy === 1 && wounded === 2,
      `基准相邻=${base}（应1），公孙瓒对隔位=${far}（应1），对方满血=${healthy}（应1），对方体力2=${wounded}（应2）`);
  }

  // T149 趫猛：杀造成伤害后弃目标区域一张牌；坐骑牌则获得之
  {
    const g = game([{ name: '公孙瓒', skills: ['qiaomeng'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙' }]);
    const [a, b] = g.players;
    const sha = C('sha', 'spade', 7);
    a.hand = [sha];
    b.equips.offhorse = C('dilu', 'club', 5);
    const mountId = b.equips.offhorse.id;
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /趫猛/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'offhorse' };
      return null;
    };
    await g.damage({ source: a, target: b, amount: 1, card: sha });
    const gained = a.hand.some((x) => x.id === mountId) && b.equips.offhorse === null;
    // 非坐骑：应当弃置
    b.equips.armor = C('bagua', 'club', 2);
    const armorId = b.equips.armor.id;
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /趫猛/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.damage({ source: a, target: b, amount: 1, card: sha });
    const discarded = g.discardPile.some((x) => x.id === armorId) && !a.hand.some((x) => x.id === armorId);
    t('T149', '趫猛弃牌/获得坐骑', gained && discarded,
      `获得坐骑=${gained}（${b.equips.offhorse ? '仍在原处' : '已离开装备区'}），非坐骑进弃牌堆=${discarded}`);
  }

  // T150 耀武（华雄 Po）：红色伤害牌→来源摸一张；非红→华雄摸一张
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '华雄', skills: ['j_yaowu'], hp: 6 }]);
    const [a, b] = g.players;
    g.deck = [C('shan', 'diamond', 3), C('sha', 'club', 4), C('tao', 'heart', 5)];
    const a0 = a.hand.length;
    await g.damage({ source: a, target: b, amount: 1, card: C('sha', 'heart', 5) });
    const redDraw = a.hand.length === a0 + 1;
    const b0 = b.hand.length;
    await g.damage({ source: a, target: b, amount: 1, card: C('sha', 'spade', 6) });
    const blackDraw = b.hand.length === b0 + 1;
    t('T150', '耀武红色/非红摸牌', redDraw && blackDraw,
      `红色伤害牌：甲手牌 ${a0}→${a.hand.length}（应+1）；非红：华雄手牌 ${b0}→${b.hand.length}（应+1）`);
  }

  // T151 诛害：其他角色结束阶段若本回合造成过伤害，可用【杀】
  {
    const g = game([{ name: '徐庶', skills: ['zhuhai'], hp: 4 }, { name: '甲', hp: 4 }]);
    const [x, p1] = g.players;
    g.currentSeat = 1;
    const sha = C('sha', 'spade', 9);
    x.hand = [sha];
    p1.flags.dealtDamage = true;
    let asked = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /诛害/.test(req.reason || '')) { asked++; return 'yes'; }
      if (req.type === 'chooseCards' && /诛害/.test(req.reason || '')) return [sha.id];
      return null;
    };
    await g.skillEndPhase(p1);
    const hit = p1.hp === 3 && x.hand.length === 0 && asked === 1;
    // 未造成过伤害时不触发
    const g2 = game([{ name: '徐庶', skills: ['zhuhai'], hp: 4 }, { name: '甲', hp: 4 }]);
    g2.currentSeat = 1;
    g2.players[0].hand = [C('sha', 'spade', 10)];
    g2.players[1].flags.dealtDamage = false;
    let asked2 = 0;
    g2.handler = async (pl, req) => { if (/诛害/.test(req.reason || '')) asked2++; return null; };
    await g2.skillEndPhase(g2.players[1]);
    t('T151', '诛害结束阶段触发', hit && asked2 === 0,
      `造成伤害后：询问=${asked}，甲 hp=${p1.hp}（应3），徐庶手牌=${x.hand.length}（应0）；未造成伤害询问=${asked2}（应0）`);
  }

  // T152 潜心觉醒获得荐言；荐言限一次并把牌堆顶第一张符合的牌交给男性角色
  {
    const g = game([{ name: '徐庶', skills: ['zhuhai', 'qianxin'], hp: 3, maxHp: 4 }, { name: '甲', hp: 4 }]);
    const [x, t1] = g.players;
    g.currentSeat = 0;
    const sha = C('sha', 'spade', 7);
    x.hand = [sha];
    let dive = 0;
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /潜心/.test(req.reason || '')) { dive++; return 'yes'; }
      return null;
    };
    await g.damage({ source: x, target: t1, amount: 1, card: sha });
    const awake = x.skills.includes('jianyan') && !x.skills.includes('qianxin') && x.maxHp === 3 && dive === 0; // 觉醒技强制，不询问
    // 荐言：牌堆顶（数组尾部）放一张基本牌
    const basic = C('sha', 'diamond', 6);
    g.deck = [C('guohe', 'spade', 3), basic];
    t1.hand = [];
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /荐言/.test(req.reason || '')) return 'basic';
      return null;
    };
    await g.useSkillAction(x, { skill: 'jianyan', targets: [1] });
    const gave = t1.hand.some((c) => c.id === basic.id);
    const acts = [];
    g.buildSkillActions(x, (a) => acts.push(a));
    const once = !acts.some((a) => a.skill === 'jianyan');
    t('T152', '潜心觉醒与荐言', awake && gave && once,
      `觉醒=${awake}（maxHp=${x.maxHp}，技能=${x.skills.join(',')}），交付基本牌=${gave}（甲手牌 ${t1.hand.length}），限一次=${once}`);
  }

  // T153 响应杀/闪/桃写入出牌事件（卡牌语音）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    const sha = C('sha', 'spade', 7), shan = C('shan', 'heart', 2), tao = C('tao', 'heart', 3);
    p.hand = [sha];
    g.handler = async () => ({ cardId: sha.id, as: 'sha' });
    await g.askForSha(p, {});
    const shaEvent = g.recent[g.recent.length - 1];
    p.hand = [shan];
    g.handler = async () => ({ cardId: shan.id, as: 'shan' });
    await g.askForShan(p, {});
    const shanEvent = g.recent[g.recent.length - 1];
    // 濒死救人的语音事件由 dying() 推 rescue save（带物理牌名），askForPeach 本身不推 respond
    p.hand = [tao];
    q.hp = 0;
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao') ? { cardId: tao.id, as: 'tao' } : null;
    await g.dying(q);
    const taoEvent = lastRescueSave(g);
    t('T153', '响应杀/闪/桃写出牌事件',
      shaEvent && shaEvent.kind === 'respond' && shaEvent.card === 'sha' && shanEvent && shanEvent.kind === 'respond' && shanEvent.card === 'shan' && taoEvent && taoEvent.card === 'tao',
      'sha=' + JSON.stringify(shaEvent) + ' shan=' + JSON.stringify(shanEvent) + ' tao=' + JSON.stringify(taoEvent));
  }

  // ================= 界/Po 变体差异化技能 =================
  // T154 隔离与覆盖：j_ 技能只在 extras 变体上，基础 57 将不受影响
  {
    const jIds = ['j_rende','j_jijiang','j_wusheng','j_paoxiao','j_tishen','j_longdan','j_qinxue','gongxin','j_lianying','j_jianxiong','j_yiji','j_guicai','j_fankui','j_ganglie','j_zhiheng','j_biyue','j_guanxing','j_kurou','j_zhaxiang','j_tuxi','j_yaowu','shizhan','j_fanjian','j_yijue','j_tieji','j_yingzi','j_guose','j_luoyi','j_luoshen','j_jieyin','j_jizhi','j_qicai','j_jiuyuan','j_liyu','j_chuli'];
    const base = D.GENERALS.filter((g) => g.pack !== 'extras');
    const baseLeak = base.some((g) => g.skills.some((s) => s.startsWith('j_') || s === 'gongxin' || s === 'shizhan'));
    const defs = jIds.every((id) => D.SKILLS[id] && D.SKILLS[id].desc);
    const used = new Set(D.EXTRA_GENERALS.reduce((a, g) => a.concat(g.skills), []));
    const allUsed = jIds.filter((id) => id !== 'gongxin').every((id) => used.has(id)) && !!D.SKILLS.gongxin; // 攻心由勤学觉醒授予
    const baseSpot = [['1','rende,jijiang'],['4','guanxing,kongcheng'],['8','zhiheng,jiuyuan'],['10','keji'],['12','yingzi,fanjian'],['15','jianxiong,hujia'],['16','fankui,guicai'],['17','ganglie'],['18','tuxi'],['20','tiandu,yiji'],['22','jijiu,qingnang'],['24','lijian,biyue'],['26','liegong']]
      .every(([id, sk]) => { const g = D.GENERALS.find((x) => x.id === Number(id)); return g && g.skills.join(',') === sk; });
    t('T154', '变体技能隔离与覆盖', !baseLeak && defs && allUsed && baseSpot,
      `基础将含变体技能=${baseLeak}（应false），j_ 定义/文案=${defs}，全部被变体引用=${allUsed}，基础 13 将技能未变=${baseSpot}`);
  }

  // T155 仁德（界）：每名角色限一次；给出第二张时可视为使用基本牌
  {
    const g = game([{ name: '刘备', skills: ['j_rende'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0];
    const s1 = C('sha', 'spade', 1), s2 = C('sha', 'spade', 2), s3 = C('sha', 'spade', 3);
    p.hand = [s1, s2, s3];
    g.currentSeat = 0; g.phase = 'play';
    let basicAsks = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /仁德/.test(req.reason || '')) { basicAsks++; return 'sha'; }
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_rende', cards: [s1.id], targets: [1] });
    await g.useSkillAction(p, { skill: 'j_rende', cards: [s2.id], targets: [2] });
    const virtualHit = basicAsks === 1 && g.players[1].hp === 3;
    const onceTarget = g.players[1].hand.length === 1 && g.players[2].hand.length === 1;
    const before = p.hand.length;
    await g.useSkillAction(p, { skill: 'j_rende', cards: [p.hand[0].id], targets: [1] });
    const blocked = p.hand.length === before;
    t('T155', '仁德（界）每角色限一次+第二张基本牌', virtualHit && onceTarget && blocked,
      `第二次给牌触发基本牌=${basicAsks}，甲 hp=${g.players[1].hp}（应3），甲/乙手牌=${g.players[1].hand.length}/${g.players[2].hand.length}（应1/1），重复目标被拒=${blocked}`);
  }

  // T156 激将（界）：蜀势力角色回合外打出【杀】可令主公摸一张，每回合一次
  {
    const g = game([{ name: '主公', role: 'lord', kingdom: '蜀', skills: ['j_jijiang'], hp: 4 }, { name: '蜀将', kingdom: '蜀', skills: [], hp: 4 }, { name: '他', kingdom: '群', skills: [], hp: 4 }]);
    const lord = g.players[0], ally = g.players[1];
    g.currentSeat = 2;
    ally.hand = [C('sha', 'spade', 1), C('sha', 'club', 2)];
    g.deck = [C('shan', 'diamond', 3)];
    let asks = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.options && req.options.length) return { cardId: req.options[0].cardId };
      if (req.type === 'chooseOption' && /激将/.test(req.reason || '')) { asks++; return 'yes'; }
      return null;
    };
    const l0 = lord.hand.length;
    await g.askForSha(ally, { reason: '测试' });
    const drew = lord.hand.length === l0 + 1 && asks === 1;
    await g.askForSha(ally, { reason: '测试' });
    const once = asks === 1 && lord.hand.length === l0 + 1;
    t('T156', '激将（界）回合外杀摸牌', drew && once,
      `第一次询问=${asks}，主公手牌 ${l0}→${lord.hand.length}（应+1）；同回合第二次不触发=${once}`);
  }

  // T157 武圣（界）：方块【杀】无距离限制
  {
    const g = game([{ name: '关羽', skills: ['j_wusheng'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('shan', 'diamond', 5)];
    const acts = g.buildPlayActions(p);
    const a = acts.find((x) => x.kind === 'card' && x.as === 'sha' && x.skill === 'j_wusheng');
    const dist = a && a.targetCandidates.includes(2);
    const g2 = game([{ name: '关羽', skills: ['wusheng'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }]);
    g2.players[0].hand = [C('shan', 'diamond', 5)];
    const a2 = g2.buildPlayActions(g2.players[0]).find((x) => x.kind === 'card' && x.as === 'sha' && x.skill === 'wusheng');
    const baseNoDist = a2 && !a2.targetCandidates.includes(2);
    t('T157', '武圣（界）方块杀无距离', !!dist && !!baseNoDist,
      `界武圣可选隔位=${!!dist}，基础武圣不可选隔位=${!!baseNoDist}`);
  }

  // T158 咆哮（界）：杀被抵消后，本回合下一张杀伤害+1；且杀无次数限制
  {
    const g = game([{ name: '张飞', skills: ['j_paoxiao'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    const shan = C('shan', 'diamond', 1);
    tgt.hand = [shan];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'shan') ? { cardId: shan.id } : null;
    await g.resolveSlash(p, { id: 201, name: 'sha', type: 'basic', suit: 'spade', rank: 2, color: 'black', cards: [] }, [tgt]);
    const dodged = tgt.hp === 4 && p.flags.paoNext === true;
    await g.resolveSlash(p, { id: 202, name: 'sha', type: 'basic', suit: 'spade', rank: 3, color: 'black', cards: [] }, [tgt]);
    const bonus = tgt.hp === 2;
    const unlimited = g.canUseSlash(p) === true && p.slashCount === 2;
    t('T158', '咆哮（界）抵消补偿与无次数', dodged && bonus && unlimited,
      `首杀被闪后标记=${dodged}，第二杀伤害=${4 - tgt.hp}（应2），杀次数限制=${unlimited}`);
  }

  // T159 替身：准备阶段回复所有体力并摸等量
  {
    const g = game([{ name: '张飞', skills: ['j_tishen'], hp: 2, maxHp: 4 }]);
    g.deck = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /替身/.test(req.reason || '')) ? 'yes' : null;
    await g.skillPhaseStart(g.players[0]);
    const p = g.players[0];
    t('T159', '替身回复并摸牌', p.hp === 4 && p.hand.length === 2 && p.once.tishen === true,
      `hp=${p.hp}（应4），摸牌=${p.hand.length}（应2），限定技已用=${!!p.once.tishen}`);
  }

  // T160 龙胆（界）：酒当桃、桃当酒
  {
    const g = game([{ name: '赵云', skills: ['j_longdan'], hp: 4 }, { name: '甲', hp: 4 }]);
    g.players[0].hand = [C('tao', 'heart', 3)];
    const a = g.buildPlayActions(g.players[0]).find((x) => x.kind === 'card' && x.as === 'jiu' && x.skill === 'j_longdan');
    // 酒当桃：可救其他濒死角色
    const g2 = game([{ name: '赵云', skills: ['j_longdan'], hp: 4 }, { name: '濒死', hp: 0 }]);
    const jiu = C('jiu', 'spade', 9);
    g2.players[0].hand = [jiu];
    g2.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao') ? { cardId: req.options[0].cardId } : null;
    const saved = await g2.askForPeach(g2.players[0], g2.players[1]);
    t('T160', '龙胆（界）酒桃互转', !!a && !!saved && saved.usedName === 'jiu',
      `桃当酒入口=${!!a}，酒当桃救他人=${!!saved}（usedName=${saved && saved.usedName}）`);
  }

  // T161 勤学觉醒获得攻心；攻心可观看手牌并置顶红桃
  {
    const g = game([{ name: '吕蒙', skills: ['keji', 'j_qinxue'], hp: 2, maxHp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4)];
    g.handler = async (pl, req) => {
      if (req.type !== 'chooseOption') return null;
      if (/觉醒技/.test(req.reason || '')) return 'yes';
      if (/回复 1 点体力/.test(req.reason || '')) return 'heal';
      return null;
    };
    await g.skillPhaseStart(p);
    const awake = p.maxHp === 2 && p.skills.includes('gongxin') && !p.skills.includes('j_qinxue');
    const heart = C('tao', 'heart', 6), spade = C('sha', 'spade', 7);
    g.players[1].hand = [heart, spade];
    g.deck = [C('shan', 'club', 8)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards' && /攻心/.test(req.reason || '')) return [heart.id];
      if (req.type === 'chooseOption' && /攻心/.test(req.reason || '')) return 'top';
      return null;
    };
    await g.useSkillAction(p, { skill: 'gongxin', targets: [1] });
    const top = g.deck[g.deck.length - 1].id === heart.id && g.players[1].hand.length === 1 && p.used.gongxin === true;
    t('T161', '勤学觉醒+攻心置顶', awake && top,
      `觉醒=${awake}（maxHp=${p.maxHp}，技能=${p.skills.join(',')}），攻心置顶=${top}`);
  }

  // T162 奸雄（界）：摸一张并获得伤害牌
  {
    const g = game([{ name: '曹操', skills: ['j_jianxiong'], hp: 4 }, { name: '甲', hp: 4 }]);
    const sha = C('sha', 'spade', 7);
    g.discardPile = [sha];
    g.deck = [C('shan', 'diamond', 1)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /奸雄/.test(req.reason || '')) ? 'yes' : null;
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1, card: sha });
    const p = g.players[0];
    t('T162', '奸雄（界）摸牌并获得伤害牌', p.hand.length === 2 && p.hand.some((c) => c.id === sha.id),
      `手牌=${p.hand.length}（应2），含伤害牌=${p.hand.some((c) => c.id === sha.id)}`);
  }

  // T163 遗计（界）：摸两张，交给至多两名其他角色共计至多两张
  {
    const g = game([{ name: '郭嘉', skills: ['j_yiji'], hp: 4 }, { name: '甲', hp: 4 }]);
    g.deck = [C('sha', 'spade', 1), C('shan', 'diamond', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /遗计/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return (req.cards || []).map((c) => c.id).slice(0, 2);
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    const p = g.players[0], q = g.players[1];
    t('T163', '遗计（界）限两张牌', p.hand.length === 0 && q.hand.length === 2,
      `郭嘉手牌=${p.hand.length}（应0），甲手牌=${q.hand.length}（应2）`);
  }

  // T164 鬼才（界）：可用装备区的牌改判
  {
    const g = game([{ name: '司马懿', skills: ['j_guicai'], hp: 3 }, { name: '甲', hp: 4 }]);
    const bagua = C('bagua', 'club', 2);
    g.players[0].equips.armor = bagua;
    g.deck = [C('sha', 'spade', 5), C('tao', 'heart', 6)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'guicai') ? { cardId: bagua.id } : null;
    const res = await g.judge(g.players[1], '测试');
    t('T164', '鬼才（界）装备改判', res.card.id === bagua.id && g.players[0].equips.armor === null,
      `判定牌=${res.card && res.card.name}（应bagua），装备区=${g.players[0].equips.armor}`);
  }

  // T165 反馈（界）：每点伤害各获得一张
  {
    const g = game([{ name: '司马懿', skills: ['j_fankui'], hp: 4 }, { name: '甲', hp: 4 }]);
    g.players[1].hand = [C('sha', 'spade', 1), C('shan', 'diamond', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.damage({ source: g.players[1], target: g.players[0], amount: 2 });
    t('T165', '反馈（界）每点伤害各获一张', g.players[0].hand.length === 2 && g.players[1].hand.length === 0,
      `司马懿手牌=${g.players[0].hand.length}（应2），甲手牌=${g.players[1].hand.length}（应0）`);
  }

  // T166 刚烈（界）：红色→伤害来源 1 点；黑色→弃其一张牌
  {
    const red = game([{ name: '夏侯惇', skills: ['j_ganglie'], hp: 4 }, { name: '甲', hp: 4 }]);
    red.deck = [C('sha', 'spade', 1), C('tao', 'heart', 2)];
    red.handler = async (pl, req) => (req.type === 'chooseOption' && /刚烈/.test(req.reason || '')) ? 'yes' : null;
    await red.damage({ source: red.players[1], target: red.players[0], amount: 1 });
    const redOk = red.players[1].hp === 3;
    const black = game([{ name: '夏侯惇', skills: ['j_ganglie'], hp: 4 }, { name: '甲', hp: 4 }]);
    black.deck = [C('tao', 'heart', 1), C('sha', 'spade', 2)];
    black.players[1].hand = [C('sha', 'club', 3)];
    black.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /刚烈/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await black.damage({ source: black.players[1], target: black.players[0], amount: 1 });
    const blackOk = black.players[1].hand.length === 0 && black.players[0].hp === 3; // 攻击造成1点 + 刚烈弃牌
    t('T166', '刚烈（界）红伤/黑弃', redOk && blackOk,
      `红色判定来源 hp=${red.players[1].hp}（应3），黑色判定来源手牌=${black.players[1].hand.length}（应0）`);
  }

  // T167 制衡（界）：弃光手牌额外摸 1
  {
    const g = game([{ name: '孙权', skills: ['j_zhiheng'], hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('sha', 'spade', 2)];
    g.deck = [C('shan', 'diamond', 3), C('shan', 'diamond', 4), C('tao', 'heart', 5)];
    g.handler = async () => null;
    await g.useSkillAction(p, { skill: 'j_zhiheng', cards: p.hand.map((c) => c.id), targets: [] });
    t('T167', '制衡（界）弃光额外摸1', p.hand.length === 3 && p.used.j_zhiheng === true,
      `弃2光手牌后手牌=${p.hand.length}（应3）`);
  }

  // T168 闭月（界）：无手牌摸2，否则摸1
  {
    const g = game([{ name: '貂蝉', skills: ['j_biyue'], hp: 3 }]);
    g.deck = [C('sha', 'spade', 1), C('shan', 'diamond', 2)];
    await g.phaseEnd(g.players[0]);
    const empty = g.players[0].hand.length === 2;
    const g2 = game([{ name: '貂蝉', skills: ['j_biyue'], hp: 3 }]);
    g2.players[0].hand = [C('tao', 'heart', 3)];
    g2.deck = [C('sha', 'spade', 4), C('shan', 'diamond', 5)];
    await g2.phaseEnd(g2.players[0]);
    const one = g2.players[0].hand.length === 2;
    t('T168', '闭月（界）0手牌摸2/否则摸1', empty && one,
      `空手牌后=${g.players[0].hand.length}（应2），有1手牌后=${g2.players[0].hand.length}（应2）`);
  }

  // T169 观星（界）：全部置底后结束阶段可再次发动
  {
    const g = game([{ name: '诸葛亮', skills: ['j_guanxing'], hp: 3 }, { name: '甲', hp: 4 }]);
    g.deck = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4)];
    let arranges = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'arrange') { arranges++; return { top: [], bottom: (req.cards || []).slice() }; }
      if (req.type === 'chooseOption' && /观星/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g.skillPhaseStart(g.players[0]);
    const first = arranges === 1 && g.players[0].flags.guanxingAllBottom === true;
    await g.skillEndPhase(g.players[0]);
    t('T169', '观星（界）全置底结束再发动', first && arranges === 2,
      `准备阶段发动=${first}，总发动次数=${arranges}（应2）`);
  }

  // T170 苦肉（界）+诈降：弃牌失血摸3，红杀强化
  {
    const g = game([{ name: '黄盖', skills: ['j_kurou', 'j_zhaxiang'], hp: 4 }]);
    const p = g.players[0];
    const cost = C('sha', 'spade', 1);
    p.hand = [cost];
    g.deck = [C('shan', 'diamond', 2), C('shan', 'diamond', 3), C('sha', 'spade', 4)];
    g.phase = 'play'; g.currentSeat = 0;
    await g.useSkillAction(p, { skill: 'j_kurou', cards: [cost.id], targets: [] });
    const base = p.hp === 3 && p.hand.length === 3 && p.flags.zhaxiang === true && p.used.j_kurou === true;
    p.slashCount = 1;
    const extra = g.canUseSlash(p) === true;
    t('T170', '苦肉/诈降（界）', base && extra,
      `失血后 hp=${p.hp}（应3），摸牌=${p.hand.length}（应3），诈降标记=${!!p.flags.zhaxiang}，杀次数+1=${extra}`);
  }

  // T171 突袭（界）：少摸任意张，获得等量角色各一张
  {
    const g = game([{ name: '张辽', skills: ['j_tuxi'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }]);
    const p = g.players[0];
    g.players[1].hand = [C('sha', 'spade', 1)];
    g.players[2].hand = [C('shan', 'diamond', 2)];
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /是否发动【突袭】/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseOption' && /少摸的张数/.test(req.reason || '')) return '2';
      if (req.type === 'chooseTargets') return [1, 2];
      return null;
    };
    await g.phaseDraw(p);
    t('T171', '突袭（界）少摸等量获得', p.hand.length === 2 && g.players[1].hand.length === 0 && g.players[2].hand.length === 0,
      `张辽手牌=${p.hand.length}（应2），甲/乙手牌=${g.players[1].hand.length}/${g.players[2].hand.length}（应0/0）`);
  }

  // T172 反间（界）：同花色弃置 或 失去1体力
  {
    const g = game([{ name: '周瑜', skills: ['j_fanjian'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    const heart = C('tao', 'heart', 3), h2 = C('shan', 'heart', 4), spade = C('sha', 'spade', 5);
    p.hand = [heart]; tgt.hand = [h2, spade];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /反间/.test(req.reason || '')) ? 'discard' : null;
    await g.useSkillAction(p, { skill: 'j_fanjian', cards: [heart.id], targets: [1] });
    const discardOk = tgt.hand.length === 1 && tgt.hand[0].id === spade.id && p.hand.length === 0;
    const g2 = game([{ name: '周瑜', skills: ['j_fanjian'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p2 = g2.players[0], t2 = g2.players[1];
    const c2 = C('tao', 'heart', 6);
    p2.hand = [c2]; t2.hand = [C('sha', 'spade', 7)];
    g2.handler = async (pl, req) => (req.type === 'chooseOption' && /反间/.test(req.reason || '')) ? 'losehp' : null;
    await g2.useSkillAction(p2, { skill: 'j_fanjian', cards: [c2.id], targets: [1] });
    const loseOk = t2.hp === 3;
    t('T172', '反间（界）弃同花色/失血', discardOk && loseOk,
      `弃花色后甲手牌=${tgt.hand.length}（应1剩黑桃），失血分支 hp=${t2.hp}（应3）`);
  }

  // T173 势斩：令其他角色视为对你使用决斗，每阶段两次
  {
    const g = game([{ name: '华雄', skills: ['shizhan'], hp: 6 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    g.phase = 'play'; g.currentSeat = 0;
    g.handler = async () => null;
    await g.useSkillAction(p, { skill: 'shizhan', targets: [1] });
    const hpFirst = p.hp;
    const once = p.hp === 5 && p.used.shizhan === 1;
    const collect = () => { const arr = []; g.buildSkillActions(p, (a) => arr.push(a)); return arr; };
    const acts1 = collect();
    const available1 = acts1.some((a) => a.skill === 'shizhan');
    await g.useSkillAction(p, { skill: 'shizhan', targets: [1] });
    const twice = p.hp === 4 && p.used.shizhan === 2;
    const acts2 = collect();
    const exhausted = !acts2.some((a) => a.skill === 'shizhan');
    t('T173', '势斩两次决斗', once && available1 && twice && exhausted,
      `第一次后 hp=${hpFirst}（应5），两次后 hp=${p.hp}（应4），用尽后无入口=${exhausted}`);
  }

  // T174 连营（界）：失去所有手牌后令至多X名角色各摸一张
  {
    const g = game([{ name: '陆逊', skills: ['qianxun', 'j_lianying'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    p.hand = [];
    const lost = [C('sha', 'spade', 1), C('shan', 'diamond', 2)];
    g.deck = [C('sha', 'club', 3), C('shan', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /连营/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets') return [0, 1];
      return null;
    };
    await g.afterLoseCardsHook(p, lost);
    const ok = p.hand.length === 1 && g.players[1].hand.length === 1;
    t('T174', '连营（界）失去手牌令X人摸牌', ok,
      `陆逊手牌=${p.hand.length}（应1），甲手牌=${g.players[1].hand.length}（应1）`);
  }

  // ================= P2 变体技能 =================
  // T175 数据与隔离：P2 新技能全部独立且只挂 extras
  {
    const ids = ['j_yijue','j_tieji','j_yingzi','j_guose','j_luoyi','j_luoshen','j_jieyin','j_jizhi','j_qicai','j_jiuyuan','j_liyu','j_chuli'];
    const defs = ids.every((id) => D.SKILLS[id] && D.SKILLS[id].desc);
    const used = new Set(D.EXTRA_GENERALS.reduce((a, g) => a.concat(g.skills), []));
    const usedOk = ids.every((id) => used.has(id));
    const baseLeak = D.GENERALS.filter((g) => g.pack !== 'extras').some((g) => g.skills.some((sid) => ids.includes(sid)));
    const map = [[300, 'j_wusheng,j_yijue'], [303, 'mashu,j_tieji'], [308, 'j_yingzi,j_fanjian'], [309, 'j_guose,liuli'], [315, 'j_luoyi'], [318, 'jijiu,j_chuli'], [319, 'wushuang,j_liyu'], [441, 'j_jizhi,j_qicai'], [442, 'j_zhiheng,j_jiuyuan'], [443, 'j_jieyin,xiaoji'], [444, 'j_luoshen,qingguo']];
    const mapOk = map.every(([id, sk]) => { const gg = D.GENERALS.find((x) => x.id === id); return gg && gg.skills.join(',') === sk; });
    t('T175', 'P2 技能数据与隔离', defs && usedOk && !baseLeak && mapOk,
      `定义/文案=${defs}，全部被引用=${usedOk}，基础将泄漏=${baseLeak}（应false），11 将技能指向=${mapOk}`);
  }

  // T176 英姿（周瑜 Po）：多摸一张；手牌上限=体力上限
  {
    const g = game([{ name: '周瑜', skills: ['j_yingzi'], hp: 2, maxHp: 4 }]);
    const p = g.players[0];
    g.deck = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4), C('sha', 'spade', 5)];
    g.handler = async () => null;
    await g.phaseDraw(p);
    const drew = p.hand.length === 3;
    p.hand = p.hand.concat([C('tao', 'heart', 6)]);
    await g.phaseDiscard(p);
    const limit = p.hand.length === 4; // 体力2但上限4，不应弃到2
    t('T176', '英姿（界）多摸+手牌上限', drew && limit,
      `摸牌阶段手牌=${drew ? 3 : p.hand.length}（应3），弃牌阶段后手牌=${p.hand.length}（应4）`);
  }

  // T177 洛神（甄姬 Po）：黑色获得并记录不计入手牌上限
  {
    const g = game([{ name: '甄姬', skills: ['j_luoshen'], hp: 1, maxHp: 3 }]);
    const p = g.players[0];
    g.deck = [C('tao', 'heart', 2), C('sha', 'spade', 5)]; // 顶部为黑桃
    let cont = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /继续发动【洛神】/.test(req.reason || '')) { cont++; return 'no'; }
      return null;
    };
    await g.phaseStart(p);
    const got = p.hand.length === 1 && Array.isArray(p.flags.luoshenIds) && p.flags.luoshenIds.length === 1;
    const gainedId = p.flags.luoshenIds[0];
    p.hand = p.hand.concat([C('shan', 'diamond', 7), C('tao', 'heart', 8)]);
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g.phaseDiscard(p);
    const limitOk = p.hand.length === 2; // hp1 + 洛神1 = 2
    t('T177', '洛神（界）获得牌不计上限', got && limitOk && cont === 1,
      `获得牌/记录=${got}，弃牌后手牌=${p.hand.length}（应2，含洛神牌）`);
  }

  // T178 集智（黄月英 Po）：非转化锦囊摸一张，基本牌可弃置换手牌上限+1
  {
    const g = game([{ name: '黄月英', skills: ['j_jizhi', 'j_qicai'], hp: 3 }]);
    const p = g.players[0];
    const wu = C('wuzhong', 'heart', 3);
    p.hand = [wu];
    g.deck = [C('shan', 'diamond', 1), C('tao', 'heart', 2)]; // 顶为基本牌
    let asks = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /集智/.test(req.reason || '')) { asks++; return 'yes'; }
      return null;
    };
    await g.useVirtualCard(p, [wu], 'wuzhong', null, [p]);
    t('T178', '集智（界）摸牌与上限+1', asks === 1 && p.flags.jizhiLimit === 1,
      `集智询问=${asks}（应1），手牌上限加成=${p.flags.jizhiLimit}（应1）`);
  }

  // T179 奇才：锦囊无距离；防止其他角色弃置防具
  {
    const g = game([{ name: '黄月英', skills: ['j_qicai'], hp: 3 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }]);
    const p = g.players[0];
    g.players[2].hand = [C('sha', 'spade', 1)];
    const noDist = g.legalTargetsFor(p, 'shunshou', null).includes(2);
    const bagua = C('bagua', 'club', 2);
    g.players[1].equips.armor = bagua;
    g.players[1].skills = ['j_qicai'];
    g.handler = async (pl, req) => req.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'armor' } : null;
    const got = await g.pickCardFrom(g.players[1], g.players[0], { zones: ['equip'], reason: '过河拆桥：选择弃置一张牌' });
    const prevented = got === null && g.players[1].equips.armor && g.players[1].equips.armor.id === bagua.id;
    t('T179', '奇才无距离/防具保护', noDist && prevented,
      `顺手可选隔位=${noDist}，弃防具被防止=${prevented}`);
  }

  // T180 救援（孙权 Po）：吴势力角色回合内回复可改为主公回复并摸牌（须真的能回复，满体力不触发）
  {
    const g = game([{ name: '孙权', role: 'lord', kingdom: '吴', skills: ['j_jiuyuan'], hp: 3, maxHp: 4 }, { name: '周瑜', kingdom: '吴', skills: [], hp: 3, maxHp: 4 }]);
    const lord = g.players[0], ally = g.players[1];
    g.currentSeat = 1;
    g.deck = [C('sha', 'spade', 1)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /救援/.test(req.reason || '')) ? 'yes' : null;
    await g.recover(ally, 1, ally, '测试');
    const ok = lord.hp === 4 && ally.hp === 3 && ally.hand.length === 1;
    t('T180', '救援改为主公回复并摸牌', ok,
      `主公 hp=${lord.hp}（应4），吴将 hp=${ally.hp}（应3），吴将手牌=${ally.hand.length}（应1）`);
  }

  // T181 裸衣：亮3张，跳过摸牌获得基本/武器/决斗，杀伤害+1
  {
    const g = game([{ name: '许褚', skills: ['j_luoyi'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    g.deck = [C('tao', 'heart', 1), C('zhugeliannu', 'club', 2), C('guohe', 'spade', 3), C('sha', 'spade', 4)];
    g.handler = async (pl, req) => {
      if (req.type !== 'chooseOption' || !/裸衣/.test(req.reason || '')) return null;
      return 'yes';
    };
    await g.phaseDraw(p);
    const gained = p.hand.length === 2 && p.flags.luoyiBonus === true;
    await g.resolveSlash(p, { id: 401, name: 'sha', type: 'basic', suit: 'spade', rank: 9, color: 'black', cards: [] }, [tgt]);
    const bonus = tgt.hp === 2;
    t('T181', '裸衣亮牌跳过摸牌+伤害', gained && bonus,
      `获得${p.hand.length}张（应2），裸衣标记=${!!p.flags.luoyiBonus}，杀伤害=${4 - tgt.hp}（应2）`);
  }

  // T182 国色（大乔 Po）：方块当乐不思蜀并摸一张
  {
    const g = game([{ name: '大乔', skills: ['j_guose', 'liuli'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    const diamond = C('shan', 'diamond', 5), other = C('sha', 'spade', 6);
    p.hand = [diamond, other];
    g.deck = [C('tao', 'heart', 7)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /国色/.test(req.reason || '')) return 'lebu';
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_guose', cards: [diamond.id], targets: [] });
    const ok = g.players[1].judges.some((c) => c.name === 'lebu') && p.used.j_guose === true && p.hand.length === 2;
    t('T182', '国色方块当乐并摸牌', ok,
      `目标判定区乐=${g.players[1].judges.some((c) => c.name === 'lebu')}，已发动=${!!p.used.j_guose}，手牌=${p.hand.length}（应2）`);
  }

  // T183 结姻（孙尚香 Po）：弃手牌后体力大者摸、小者回
  {
    const g = game([{ name: '孙尚香', gender: 'female', skills: ['j_jieyin', 'xiaoji'], hp: 3, maxHp: 4 }, { name: '甲', gender: 'male', hp: 4, maxHp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    p.hand = [C('sha', 'spade', 1)];
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [req.cards[0].id] : null;
    await g.useSkillAction(p, { skill: 'j_jieyin', cards: [], targets: [1] });
    const ok = p.hp === 4 && tgt.hand.length === 1 && p.used.j_jieyin === true;
    t('T183', '结姻体力大摸/小回', ok,
      `孙尚香 hp=${p.hp}（应4），甲手牌=${tgt.hand.length}（应1）`);
  }

  // T184 铁骑（马超 Po）：判定同花色弃牌可闪；未弃则不能闪且非锁定技失效
  {
    const g = game([{ name: '马超', skills: ['mashu', 'j_tieji'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    const spade = C('sha', 'spade', 7), shan = C('shan', 'diamond', 8);
    tgt.hand = [spade, shan];
    g.deck = [C('tao', 'heart', 1), C('sha', 'spade', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /铁骑/.test(req.reason || '')) return [spade.id];
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id };
      return null;
    };
    await g.resolveSlash(p, { id: 402, name: 'sha', type: 'basic', suit: 'spade', rank: 6, color: 'black', cards: [] }, [tgt]);
    const discardDodge = tgt.hp === 4 && !tgt.hand.some((c) => c.id === spade.id);
    // 无同花色牌：不能闪 + 刚烈被失效
    const g2 = game([{ name: '马超', skills: ['mashu', 'j_tieji'], hp: 4 }, { name: '甲', skills: ['ganglie'], hp: 4 }]);
    const p2 = g2.players[0], t2 = g2.players[1];
    t2.hand = [C('shan', 'diamond', 9)];
    g2.deck = [C('sha', 'spade', 1), C('tao', 'heart', 2)]; // 判红桃
    g2.handler = async (pl, req) => (req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) ? 'yes' : null;
    await g2.resolveSlash(p2, { id: 403, name: 'sha', type: 'basic', suit: 'spade', rank: 6, color: 'black', cards: [] }, [t2]);
    const noShan = t2.hp === 3 && t2.flags.noSkills === true && p2.hp === 4;
    t('T184', '铁骑弃同花色/封锁闪与技能', discardDodge && noShan,
      `弃牌后可闪=${discardDodge}，无同花色不能闪=${t2.hp === 3}，非锁定技失效=${!!t2.flags.noSkills}，刚烈未触发=${p2.hp === 4}`);
  }

  // T185 义绝（关羽 Po）：黑牌封锁手牌/技能；红牌获得并可令其回血
  {
    const g = game([{ name: '关羽', skills: ['j_wusheng', 'j_yijue'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    p.hand = [C('sha', 'spade', 1)];
    tgt.hand = [C('tao', 'spade', 2)];
    g.handler = async (pl, req) => {
      if (req.type !== 'chooseCards') return null;
      if (pl === p) return [p.hand[0].id];
      return [tgt.hand[0].id];
    };
    await g.useSkillAction(p, { skill: 'j_yijue', cards: [p.hand[0].id], targets: [1] });
    const black = tgt.flags.noSkills === true && tgt.flags.noHand === true && p.flags.yijueTargets && p.flags.yijueTargets[1] === true && g.shanOptions(tgt).length === 0;
    const g2 = game([{ name: '关羽', skills: ['j_wusheng', 'j_yijue'], hp: 4 }, { name: '甲', hp: 3, maxHp: 4 }]);
    const p2 = g2.players[0], t2 = g2.players[1];
    p2.hand = [C('sha', 'spade', 3)];
    t2.hand = [C('tao', 'heart', 4)];
    g2.handler = async (pl, req) => {
      if (req.type === 'chooseCards') { if (pl === p2) return [p2.hand[0].id]; return [t2.hand[0].id]; }
      if (req.type === 'chooseOption' && /义绝/.test(req.reason || '')) return 'yes';
      return null;
    };
    await g2.useSkillAction(p2, { skill: 'j_yijue', cards: [p2.hand[0].id], targets: [1] });
    const red = p2.hand.some((c) => c.name === 'tao') && t2.hp === 4 && t2.hand.length === 0;
    t('T185', '义绝黑封锁/红获得', black && red,
      `黑牌：封锁技能=${!!tgt.flags.noSkills}，禁手牌=${!!tgt.flags.noHand}，无闪可选=${g.shanOptions(tgt).length === 0}；红牌：获得=${p2.hand.some((c) => c.name === 'tao')}，目标回血=${t2.hp === 4}`);
  }

  // T186 除疠（华佗 Po）：选不同势力角色，各弃一张，黑桃摸牌
  {
    const g = game([{ name: '华佗', skills: ['jijiu', 'j_chuli'], hp: 3 }, { name: '甲', kingdom: '魏', hp: 4 }, { name: '乙', kingdom: '蜀', hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('sha', 'heart', 2)];
    g.players[1].hand = [C('tao', 'club', 3)];
    g.players[2].hand = [C('shan', 'diamond', 4)];
    g.deck = [C('tao', 'heart', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_chuli', cards: [], targets: [1, 2] });
    const ok = g.players[1].hand.length === 0 && g.players[2].hand.length === 0 && p.hand.length === 2 && p.used.j_chuli === true; // 自己共弃 1 张（黑桃，补 1 张）
    t('T186', '除疠多势力弃牌', ok,
      `甲/乙手牌=${g.players[1].hand.length}/${g.players[2].hand.length}（应0/0），华佗手牌=${p.hand.length}（应2：只弃1张，黑桃补1张）`);
  }

  // T187 利驭（吕布 Po）：获得装备后由目标指定角色决斗
  {
    const g = game([{ name: '吕布', skills: ['wushuang', 'j_liyu'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1], victim = g.players[2];
    const weapon = C('qinglong', 'spade', 5);
    tgt.equips.weapon = weapon;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /利驭/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'weapon' };
      if (req.type === 'chooseTargets') return [2];
      return null;
    };
    const sha = C('sha', 'spade', 7);
    await g.damage({ source: p, target: tgt, amount: 1, card: sha });
    const ok = p.hand.some((c) => c.id === weapon.id) && victim.hp === 3;
    t('T187', '利驭获得装备并决斗', ok,
      `吕布获得武器=${p.hand.some((c) => c.id === weapon.id)}，被指定者 hp=${victim.hp}（应3）`);
  }

  // ================= P3 变体技能 =================
  // T188 数据与隔离
  {
    const ids = ['j_yajiao','j_fenwei','j_qianxun','j_hujia','j_qingjian','j_chongzhen','j_liegong'];
    const defs = ids.every((id) => D.SKILLS[id] && D.SKILLS[id].desc);
    const used = new Set(D.EXTRA_GENERALS.reduce((a, g) => a.concat(g.skills), []));
    const usedOk = ids.every((id) => used.has(id));
    const baseLeak = D.GENERALS.filter((g) => g.pack !== 'extras').some((g) => g.skills.some((sid) => ids.includes(sid)));
    const map = [[61, 'j_liegong'], [108, 'longdan,j_chongzhen'], [302, 'j_longdan,j_yajiao'], [305, 'qixi,j_fenwei'], [310, 'j_qianxun,j_lianying'], [311, 'j_jianxiong,j_hujia'], [313, 'j_ganglie,j_qingjian']];
    const mapOk = map.every(([id, sk]) => { const gg = D.GENERALS.find((x) => x.id === id); return gg && gg.skills.join(',') === sk; });
    t('T188', 'P3 技能数据与隔离', defs && usedOk && !baseLeak && mapOk,
      `定义/文案=${defs}，全部被引用=${usedOk}，基础将泄漏=${baseLeak}（应false），7 将指向=${mapOk}`);
  }

  // T189 烈弓（界黄忠，OL 现行）：①距离≤杀点数无距离限制；②手牌数/体力条件分别生效
  {
    const g = game([{ name: '黄忠', skills: ['j_liegong'], hp: 4, maxHp: 4 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }]);
    const p = g.players[0], a = g.players[1], b = g.players[2];
    // 无武器，攻击范围 1；乙距离为 2
    const sha2 = C('sha', 'spade', 2), sha1 = C('sha', 'spade', 1);
    p.hand = [sha2, sha1];
    const legalSha2 = g.legalTargetsFor(p, 'sha', null, [sha2]);
    const legalSha1 = g.legalTargetsFor(p, 'sha', null, [sha1]);
    const distOk = legalSha2.indexOf(b.seat) >= 0 && legalSha1.indexOf(b.seat) < 0;
    // ② 手牌数不小于其 + 体力值不大于其：不能闪 + 伤害+1
    p.hand = [sha2, C('sha', 'club', 3), C('sha', 'club', 4)];
    a.hand = [C('shan', 'heart', 2)];
    p.hp = 4; a.hp = 4;
    let shanAsked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /烈弓/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'shan') { shanAsked = true; return { cardId: a.hand[0].id, as: 'shan' }; }
      return null;
    };
    await g.resolveSlash(p, { id: 501, name: 'sha', type: 'basic', suit: 'spade', rank: 2, color: 'black', cards: [sha2] }, [a]);
    const effectOk = !shanAsked && a.hp === 2;
    t('T189', '界烈弓：距离与两项效果', distOk && effectOk,
      `距离≤2可杀=${legalSha2.indexOf(b.seat) >= 0}，距离>1的杀不可杀=${legalSha1.indexOf(b.seat) < 0}；未问闪=${!shanAsked}，甲hp=${a.hp}（应2）`);
  }

  // T190 涯角：回合外使用牌，类型相同给牌；不同弃攻击范围内角色一张
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '赵云', skills: ['j_yajiao'], hp: 4 }]);
    const p = g.players[1];
    g.currentSeat = 0;
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /涯角/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets') return [0];
      return null;
    };
    await g.yajiaoTrigger(p, C('sha', 'spade', 1));
    const same = g.players[0].hand.length === 1;
    const g2 = game([{ name: '甲', hp: 4 }, { name: '赵云', skills: ['j_yajiao'], hp: 4 }]);
    const p2 = g2.players[1];
    g2.currentSeat = 0;
    g2.players[0].hand = [C('sha', 'club', 4)];
    g2.deck = [C('guohe', 'spade', 3)];
    g2.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /涯角/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets') return [0];
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g2.yajiaoTrigger(p2, C('sha', 'spade', 5));
    const diff = g2.players[0].hand.length === 0;
    t('T190', '涯角同类型给牌/不同类型弃牌', same && diff,
      `类型相同给牌=${same}，类型不同弃牌=${diff}`);
  }

  // T191 奋威：多目标锦囊指定目标后令任意目标无效，限定一次
  {
    const g = game([{ name: '甘宁', skills: ['qixi'], hp: 4 }, { name: '甲', hp: 4 }, { name: '乙', skills: ['j_fenwei'], hp: 4 }]);
    const src = g.players[0];
    const nm = C('nanman', 'spade', 7), nm2 = C('nanman', 'club', 8);
    src.hand = [nm, nm2];
    let asks = 0;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /奋威/.test(req.reason || '')) { asks++; return 'yes'; }
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.useVirtualCard(src, [nm], 'nanman', null, []);
    const hp1First = g.players[1].hp, hp2First = g.players[2].hp;
    const first = asks === 1 && hp1First === 4 && hp2First === 3 && g.players[2].once.fenwei === true;
    await g.useVirtualCard(src, [nm2], 'nanman', null, []);
    const once = asks === 1 && g.players[1].hp === 3;
    t('T191', '奋威令目标无效/限定一次', first && once,
      `首次：甲 hp=${hp1First}（应4）、乙 hp=${hp2First}（应3）；第二次奋威询问=${asks}（应1），甲/乙 hp=${g.players[1].hp}/${g.players[2].hp}`);
  }

  // T192 谦逊：普通锦囊唯一目标时移出所有手牌，回合结束移回
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '陆逊', skills: ['j_qianxun', 'j_lianying'], hp: 3 }]);
    const src = g.players[0], tgt = g.players[1];
    tgt.hand = [C('sha', 'spade', 1), C('tao', 'heart', 2)];
    g.currentSeat = 0;
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /谦逊/.test(req.reason || '')) ? 'yes' : null;
    const vc = { id: 601, name: 'guohe', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] };
    await g.resolveVirtualCard(src, vc, [tgt], {});
    const exiled = tgt.hand.length === 0 && Array.isArray(tgt.marks.exile) && tgt.marks.exile.length === 2;
    await g.phaseEnd(src);
    const returned = tgt.hand.length === 2 && tgt.marks.exile.length === 0;
    t('T192', '谦逊移出手牌并移回', exiled && returned,
      `移出=${exiled}（手牌${tgt.hand.length}），回合结束移回=${returned}（手牌${tgt.hand.length}）`);
  }

  // T193 护驾（曹操 Po）：魏将替主公出闪后主公摸牌，每回合一次
  {
    const g = game([{ name: '曹操', role: 'lord', kingdom: '魏', skills: ['j_jianxiong', 'j_hujia'], hp: 4 }, { name: '魏将', kingdom: '魏', skills: [], hp: 4 }, { name: '刺客', kingdom: '群', skills: [], hp: 4 }]);
    const lord = g.players[0], ally = g.players[1], atk = g.players[2];
    const shan = C('shan', 'diamond', 1), shan2 = C('shan', 'heart', 2);
    ally.hand = [shan, shan2];
    g.currentSeat = 2;
    g.deck = [C('sha', 'spade', 3), C('sha', 'spade', 4)];
    let rewardAsks = 0;
    g.handler = async (pl, req) => {
      if (pl === ally && req.type === 'response' && req.need === 'shan') return { cardId: req.options[0].cardId };
      if (req.type === 'chooseOption' && /护驾/.test(req.reason || '')) { rewardAsks++; return 'yes'; }
      return null;
    };
    const vc = { id: 602, name: 'sha', type: 'basic', suit: 'spade', rank: 5, color: 'black', cards: [] };
    const ok = await g.askForShan(lord, { source: atk, card: vc, reason: '测试' });
    const first = ok && lord.hand.length === 1 && ally.hand.length === 1 && rewardAsks === 1;
    await g.askForShan(lord, { source: atk, card: vc, reason: '测试' });
    const once = rewardAsks === 1 && lord.hand.length === 1;
    t('T193', '护驾回合外闪摸牌/每回合一次', first && once,
      `首次主公摸牌=${lord.hand.length}（应1），询问=${rewardAsks}（应1）；第二次同回合不再摸=${once}`);
  }

  // T194 清俭：摸牌阶段外获得牌→交牌，当前回合角色上限+X；同回合一次
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '夏侯惇', skills: ['j_ganglie', 'j_qingjian'], hp: 4 }]);
    const p = g.players[1], cur = g.players[0];
    const basic = C('sha', 'spade', 1), equip = C('bagua', 'club', 2);
    p.hand = [basic, equip];
    g.phase = 'play'; g.currentSeat = 0; g.turnCount = 1;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /清俭/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return req.cards.map((c) => c.id);
      if (req.type === 'chooseTargets') return [0];
      return null;
    };
    await g.afterCardGainHook(p, [basic, equip]);
    const first = p.hand.length === 0 && cur.hand.length === 2 && cur.flags.qingjianLimit === 2;
    let asks = 0;
    g.handler = async (pl, req) => { if (/清俭/.test(req.reason || '')) asks++; return null; };
    const extra = C('tao', 'heart', 3);
    p.hand = [extra];
    await g.afterCardGainHook(p, [extra]);
    const once = asks === 0 && p.hand.length === 1;
    t('T194', '清俭交牌/上限+X/每回合一次', first && once,
      `交牌后甲手牌=${cur.hand.length}（应2），当前回合上限+X=${cur.flags.qingjianLimit}（应2），二次询问=${asks}（应0）`);
  }

  // T195 清俭上限参与弃牌阶段
  {
    const g = game([{ name: '夏侯惇', skills: ['j_ganglie', 'j_qingjian'], hp: 1, maxHp: 3 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('sha', 'spade', 2), C('sha', 'spade', 3), C('sha', 'spade', 4), C('sha', 'spade', 5)];
    p.flags.qingjianLimit = 2;
    g.handler = async (pl, req) => req.type === 'chooseCards' ? req.cards.slice(0, req.min).map((c) => c.id) : null;
    await g.phaseDiscard(p);
    t('T195', '清俭手牌上限参与弃牌', p.hand.length === 3,
      `hp1+清俭2=上限3，弃牌后手牌=${p.hand.length}（应3）`);
  }

  // T196 冲阵：发动龙胆时获得对方一张手牌
  {
    const g = game([{ name: '刺客', hp: 4 }, { name: '赵云', skills: ['longdan', 'j_chongzhen'], hp: 4 }]);
    const atk = g.players[0], p = g.players[1];
    atk.hand = [C('tao', 'heart', 3)];
    const sha = C('sha', 'spade', 4);
    p.hand = [sha];
    g.handler = async (pl, req) => {
      if (pl === p && req.type === 'response' && req.need === 'shan') return { cardId: sha.id, as: 'shan', skill: 'longdan' };
      if (req.type === 'chooseOption' && /冲阵/.test(req.reason || '')) return 'yes';
      return null;
    };
    const vc = { id: 603, name: 'sha', type: 'basic', suit: 'spade', rank: 6, color: 'black', cards: [] };
    const ok = await g.askForShan(p, { source: atk, card: vc, reason: '测试' });
    const gained = ok && p.hand.length === 1 && p.hand[0].name === 'tao' && atk.hand.length === 0;
    t('T196', '冲阵发动龙胆获得对方手牌', gained,
      `赵云手牌=${p.hand.length}（应1张桃），刺客手牌=${atk.hand.length}（应0）`);
  }

  // T197 火攻：目标自己选择展示牌
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    const heart = C('tao', 'heart', 2), clubShown = C('sha', 'club', 3), clubPay = C('sha', 'club', 4);
    q.hand = [heart, clubShown]; p.hand = [clubPay];
    let targetAsked = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards' && pl === q && /火攻/.test(req.reason || '')) {
        targetAsked = true;
        return [clubShown.id];
      }
      if (req.type === 'chooseCards' && pl === p && /火攻/.test(req.reason || '')) return [clubPay.id];
      return null;
    };
    await g.resolveFireAttack(p, { id: -50, name: 'huogong', type: 'trick', suit: 'heart', color: 'red', cards: [] }, q);
    t('T197', '火攻目标自选展示牌', targetAsked && q.hp === 3, '目标展示询问=' + targetAsked + '，乙hp=' + q.hp + '（应3）');
  }

  // T198 判定结构化事件（延时锦囊/八卦共用）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    g.deck = [C('sha', 'spade', 7)];
    const before = g.recent.length;
    await g.judge(p, 'lebu');
    const ev = g.recent[g.recent.length - 1];
    t('T198', '判定发出结构化事件', g.recent.length > before && ev && ev.kind === 'judge' && ev.reason === '乐不思蜀' && ev.card && ev.card.name === 'sha' && ev.card.suit === 'spade',
      'event=' + JSON.stringify(ev));
  }

  // ================= New1V1 独立将池 =================
  // T199 数据与隔离：7 人、晋、pack=new1v1、技能已定义、不进入 GENERALS/普通池
  {
    const ids = [7000, 7001, 7002, 7004, 7005, 7006, 7007];
    const names = ['张虎乐綝', '夏侯徽', '司马师', '司马昭', '王元姬', '杜预', '张春华'];
    const ng = D.NEW_DUEL_GENERALS || [];
    const dataOk = ng.length === 7 && ids.every((id) => ng.some((g) => g.id === id && g.pack === 'new1v1' && g.kingdom === '晋')) && names.every((n) => ng.some((g) => g.name === n));
    const notInPool = ng.every((g) => !D.GENERALS.some((x) => x.id === g.id));
    const skillOk = ng.every((g) => g.skills.every((sid) => D.SKILLS[sid] && D.SKILLS[sid].desc));
    const hp = ng.find((g) => g.id === 7000).hp === 4 && ng.find((g) => g.id === 7001).gender === 'female' && ng.find((g) => g.id === 7006).hp === 4;
    const color = Object.prototype.hasOwnProperty.call(D.KINGDOM_COLOR, '晋');
    t('T199', 'New1V1 数据与隔离', dataOk && notInPool && skillOk && hp && color,
      `7人/晋/pack=${dataOk}，不在 GENERALS=${notInPool}，技能可解析=${skillOk}，体力性别抽查=${hp}，晋势力色=${color}`);
  }

  // T200 池门控：普通 8p/1v1(all/classic)/3v3 不含 New1V1；仅 duelPool='new1v1' 使用
  {
    const newIds = new Set(D.NEW_DUEL_GENERALS.map((g) => g.id));
    let leak = 0;
    for (const cfg of [{ mode: '8p' }, { mode: '3v3' }, { mode: '1v1', duelPool: 'all' }, { mode: '1v1', duelPool: 'classic' }]) {
      const g = new SGS.Game(Object.assign({ seed: 31, humanSeat: -1, onUpdate() {} }, cfg));
      g.setup();
      if (g.players.some((p) => (p.candidates || []).some((c) => newIds.has(c.id)))) leak++;
    }
    const gn = new SGS.Game({ mode: '1v1', duelPool: 'new1v1', seed: 32, humanSeat: -1, onUpdate() {} });
    gn.setup();
    const cands = gn.players.reduce((a, p) => a.concat(p.candidates || []), []);
    const baseNames = new Set(D.NEW_DUEL_BASE_NAMES || []);
    const all = cands.every((c) => newIds.has(c.id) || baseNames.has(c.name));
    const distinct = new Set(cands.map((c) => c.id)).size === cands.length;
    const count = cands.length === 8;
    t('T200', 'New1V1 池门控/候选', leak === 0 && all && distinct && count,
      `普通池泄漏=${leak}（应0），新池候选=${cands.length}（46将取4×2=8），全为新将/基础成员=${all}，不重复=${distinct}`);
  }

  // T201 袭爵：4爵；结束阶段按伤害数加爵；摸牌阶段移除1爵发动突袭
  {
    const g = game([{ name: '张虎乐綝', skills: ['j_xijue'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    p.marks.jue = 4;
    p.flags.damageCount = 2;
    await g.skillEndPhase(p);
    const gained = p.marks.jue === 6;
    tgt.hand = [C('sha', 'spade', 1)];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /袭爵/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseOption' && /少摸的张数/.test(req.reason || '')) return '1';
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.phaseDraw(p);
    const tuxi = p.marks.jue === 5 && p.hand.length === 2 && tgt.hand.length === 0;
    t('T201', '袭爵加爵/突袭', gained && tuxi,
      `结束阶段爵=${p.marks.jue === 5 ? 5 : (p.marks.jue + 1)}（加爵=${gained}），突袭后爵=${p.marks.jue}（应5），手牌=${p.hand.length}（应2）`);
  }

  // T202 识度：拼点赢→获得其所有手牌，交回一半（向下取整）
  {
    const g = game([{ name: '夏侯徽', skills: ['j_shidu'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    p.hand = [C('tao', 'heart', 12), C('shan', 'diamond', 2)];
    tgt.hand = [C('sha', 'spade', 3), C('shan', 'club', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') {
        if (/拼点/.test(req.reason || '')) {
          if (pl === p) return [p.hand.find((c) => c.rank === 12).id];
          return [tgt.hand[0].id];
        }
        return [req.cards[0].id];
      }
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_shidu', targets: [1] });
    t('T202', '识度拼点获得并交回一半', p.hand.length === 1 && tgt.hand.length === 1 && p.used.j_shidu === true,
      `夏侯徽手牌=${p.hand.length}（应1），甲手牌=${tgt.hand.length}（应1）`);
  }

  // T203 夷灭：失去1体力使伤害+X，伤害后目标回复X
  {
    const g = game([{ name: '司马师', skills: ['j_yimie'], hp: 3, maxHp: 4 }, { name: '甲', hp: 2, maxHp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    const tao = C('tao', 'heart', 5);
    tgt.hand = [tao];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /夷灭/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'tao') return { cardId: tao.id };
      return null;
    };
    await g.damage({ source: p, target: tgt, amount: 1, card: C('sha', 'spade', 6) });
    const dmgLog = g.logs.some((l) => /造成 2 点伤害/.test(l.text));
    t('T203', '夷灭加伤与回复', p.hp === 2 && tgt.hp === 2 && dmgLog,
      `司马师 hp=${p.hp}（应2），甲 hp=${tgt.hp}（应2），伤害日志为2点=${dmgLog}`);
  }

  // T204 泰然：结束阶段回复+摸至上限；出牌阶段开始失去/弃置
  {
    const g = game([{ name: '司马师', skills: ['j_yimie', 'j_tairan'], hp: 2, maxHp: 3 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1)];
    g.deck = [C('sha', 'spade', 2), C('shan', 'diamond', 3), C('tao', 'heart', 4)];
    g.handler = async () => null;
    await g.phaseEnd(p);
    const endOk = p.hp === 3 && p.hand.length === 3 && p.flags.tairan && p.flags.tairan.hp === 1;
    await g.skillPhaseHook(p, 'play');
    t('T204', '泰然回复/摸牌后回退', endOk && p.hp === 2 && p.hand.length === 1 && !p.flags.tairan,
      `结束阶段 hp=${endOk ? 3 : p.hp}/手牌=${endOk ? 3 : p.hand.length}，出牌阶段后 hp=${p.hp}（应2）/手牌=${p.hand.length}（应1）`);
  }

  // T205 筹伐：展示一张手牌后，其不同类型手牌视为【杀】
  {
    const g = game([{ name: '司马昭', skills: ['j_choufa'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    const sha = C('sha', 'spade', 1), guohe = C('guohe', 'club', 2), bagua = C('bagua', 'spade', 3);
    tgt.hand = [sha, guohe, bagua];
    g.handler = async (pl, req) => req.type === 'chooseCards' ? [sha.id] : null;
    await g.useSkillAction(p, { skill: 'j_choufa', targets: [1] });
    const opts = g.shaOptions(tgt);
    const ok = tgt.marks.choufaType === 'basic' && opts.some((o) => o.cardId === guohe.id) && opts.some((o) => o.cardId === bagua.id);
    t('T205', '筹伐异类型手牌视为杀', ok,
      `展示牌类型=${tgt.marks.choufaType}（basic），可用杀选项=${opts.length}（含原【杀】+2张视为杀）`);
  }

  // T206 宴戏：猜中得三张；猜错得选中一张
  {
    const g = game([{ name: '王元姬', skills: ['j_yanxi'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    tgt.hand = [C('tao', 'heart', 1)];
    g.deck = [C('sha', 'spade', 2), C('guohe', 'club', 3)];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /宴戏/.test(req.reason || '')) ? '2' : null;
    await g.useSkillAction(p, { skill: 'j_yanxi', targets: [1] });
    const right = p.hand.length === 3 && tgt.hand.length === 0 && g.deck.length === 0;
    const g2 = game([{ name: '王元姬', skills: ['j_yanxi'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p2 = g2.players[0], t2 = g2.players[1];
    t2.hand = [C('tao', 'heart', 4)];
    g2.deck = [C('sha', 'spade', 5), C('guohe', 'club', 6)];
    g2.handler = async (pl, req) => (req.type === 'chooseOption' && /宴戏/.test(req.reason || '')) ? '0' : null;
    await g2.useSkillAction(p2, { skill: 'j_yanxi', targets: [1] });
    const wrong = p2.hand.length === 1;
    t('T206', '宴戏猜中得三/猜错得一张', right && wrong,
      `猜中得牌=${right}（手牌3），猜错得牌=${p2.hand.length}（应1）`);
  }

  // T207 三陈：摸三弃三，类型均不同→摸一、技能视为未发动、目标本回合禁用
  {
    const g = game([{ name: '杜预', skills: ['j_sanchen'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], tgt = g.players[1];
    g.deck = [C('sha', 'spade', 1), C('guohe', 'club', 2), C('bagua', 'spade', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') return req.cards.map((c) => c.id);
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_sanchen', targets: [1] });
    const ok = tgt.hand.length === 1 && p.used.j_sanchen === false && p.flags.sanchenBanned && p.flags.sanchenBanned.indexOf(1) >= 0 && p.marks.sanchenCount === 1;
    t('T207', '三陈类型均不同重置/禁目标', ok,
      `甲手牌=${tgt.hand.length}（应1），视为未发动=${p.used.j_sanchen === false}，禁用目标=${!!(p.flags.sanchenBanned && p.flags.sanchenBanned.indexOf(1) >= 0)}`);
  }

  // T208 慧识：X=牌堆数个数位，获得一半（向下取整），其余置底
  {
    const g = game([{ name: '张春华', skills: ['j_huishi'], hp: 3 }]);
    const p = g.players[0];
    const deck = [];
    for (let i = 0; i < 13; i++) deck.push(C('sha', 'spade', (i % 13) + 1));
    g.deck = deck.slice();
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /慧识/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      return null;
    };
    await g.phaseDraw(p);
    t('T208', '慧识观看X张获得一半', p.hand.length === 1 && g.deck.length === 12,
      `手牌=${p.hand.length}（应1），牌堆=${g.deck.length}（13→12）`);
  }

  // T209 朱雀羽扇/火杀/雷杀统一受出杀次数限制
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const c = C('sha', 'spade', 7);
    p.equips.weapon = { id: 1, name: 'zhuque', type: 'equip', subtype: 'weapon', suit: 'spade', rank: 1, color: 'black' };
    p.hand = [c];
    p.flags = p.flags || {}; p.flags.tianyiWin = true;
    p.slashCount = 1;
    const blocked = g.cardActionFor(p, [c], 'huosha', 'zhuque') === null && g.cardActionFor(p, [c], 'leisha', null) === null;
    p.slashCount = 0;
    const allowed = !!g.cardActionFor(p, [c], 'huosha', 'zhuque');
    t('T209', '朱雀火杀受出杀次数限制', blocked && allowed, 'limit=1时火/雷杀=' + blocked + '，limit=0时火杀=' + allowed);
  }

  // T210 AI 不透视暗身份
  {
    const g = game([{ name: '主公', skills: [] }, { name: '反贼', skills: [] }, { name: '忠臣', skills: [] }, { name: '内奸', skills: [] }]);
    g.mode = '8p';
    g.players[0].role = 'lord'; g.players[0].revealed = true;
    g.players[1].role = 'rebel'; g.players[1].revealed = false;
    g.players[2].role = 'loyalist'; g.players[2].revealed = false;
    g.players[3].role = 'renegade'; g.players[3].revealed = false;
    const lordAI = new SGS.AI(g, 0, {});
    const rebelAI = new SGS.AI(g, 1, {});
    const noSnoop = !lordAI.isEnemy(g.players[1]) && !lordAI.isEnemy(g.players[2]) && !rebelAI.isEnemy(g.players[2]);
    const knownLord = rebelAI.isEnemy(g.players[0]);
    g.players[1].revealed = true;
    const revealed = lordAI.isEnemy(g.players[1]);
    t('T210', 'AI 不透视暗身份', noSnoop && knownLord && revealed, '未揭示不敌对=' + noSnoop + '，反贼识主=' + knownLord + '，揭示后敌对=' + revealed);
  }

  // T211 陆逊最后一张手牌装备触发连营
  {
    const g = game([{ name: '陆逊', skills: ['lianying'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const eq = C('qinggang', 'spade', 1);
    const draw = C('sha', 'club', 2);
    p.hand = [eq];
    g.deck = [draw];
    await g.useVirtualCard(p, [eq], 'qinggang', null, [], {});
    const ok = p.hand.length === 1 && p.hand[0].id === draw.id && g.logs.some((l) => /发动【连营】摸一张牌/.test(l.text));
    t('T211', '陆逊最后手牌装备触发连营', ok, '手牌=' + p.hand.length + '，连营日志=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T212 1v1 先手只首回合少摸，不是每回合都少摸
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    g.mode = '1v1';
    const p = g.players[0];
    p.seat = 0; p.hand = []; p.skills = [];
    g.deck = []; for (let i = 0; i < 12; i++) g.deck.push(C('sha', 'spade', (i % 9) + 2, i));
    p.flags = {};
    await g.phaseDraw(p);
    const first = p.hand.length;
    p.hand = [];
    await g.phaseDraw(p);
    const second = p.hand.length;
    t('T212', '1v1 先手仅首回合少摸', first === 1 && second === 2, '首回合=' + first + '（应1），次回合=' + second + '（应2）');
  }

  // T213 张辽突袭偷走陆逊最后一张手牌，触发连营
  {
    const g = game([{ name: '张辽', skills: ['tuxi'] }, { name: '陆逊', skills: ['lianying'] }]);
    const p = g.players[0], q = g.players[1];
    p.hand = []; q.hand = [C('sha', 'club', 5)];
    g.deck = [C('tao', 'heart', 3)];
    g.handler = async (who, req) => req.type === 'chooseOption' ? 'yes' : req.type === 'chooseTargets' ? [1] : null;
    await g.phaseDraw(p);
    const ok = p.hand.length === 1 && q.hand.length === 1 && q.hand[0].name === 'tao' && g.logs.some((l) => /连营/.test(l.text));
    t('T213', '张辽突袭触发陆逊连营', ok, '张辽手牌=' + p.hand.length + '，陆逊手牌=' + q.hand.length + '，连营=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T214 拼音卡名统一显示中文
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const txt = g.cardText({ name: 'shandian', suit: 'spade', rank: 2 });
    t('T214', '拼音卡名归一化', txt.indexOf('闪电') >= 0 && txt.indexOf('shandian') < 0, txt);
  }

  // T215 暂停冻结（不变量 3/4）：调用 pause_check.js 驱动真实页面
  // 出牌阶段 + 求桃询问 × 后台暂停/手动暂停 keepAudio，共 28 条断言（实际 30 条）
  // TEST-01：服务与无头 Chrome 由本用例自起自关；起不来判 FAIL，不 SKIP。
  {
    let server = null;
    let ok = false;
    let detail = '';
    let r = null;
    let parsed = null;
    try {
      server = await startLocalServer();
      r = spawnSync(process.execPath, [path.join(__dirname, 'pause_check.js'), '--json'], {
        encoding: 'utf8', cwd: path.join(__dirname, '..'), timeout: 180000,
        env: Object.assign({}, process.env, { SGS_BASE_URL: server.url }),
      });
      const lines = String(r.stdout || '').trim().split('\n');
      try { parsed = JSON.parse(lines[lines.length - 1]); } catch (e) { parsed = null; }
      ok = r.status === 0 && !!parsed && parsed.ok && parsed.total >= 28;
      if (parsed) {
        detail = 'pause_check ' + parsed.pass + '/' + parsed.total + ' base=' + server.url + '（自起服务 pid=' + server.pid + '，无头 Chrome 由 pause_check 启动）';
      } else {
        const errText = String(r.stderr || '').trim();
        detail = 'exit=' + (r.status == null ? 'null' : r.status) + (r.error ? ' error=' + r.error.message : '') + ' base=' + server.url +
          ' stderr=' + (errText.slice(0, 240) || '（空）');
      }
    } catch (e) {
      ok = false;
      detail = '自起服务/Chrome 失败：' + String((e && e.message) || e);
    } finally {
      if (server) {
        try { await server.stop(); } catch (e) { /* ignore */ }
      }
    }
    t('T215', '暂停冻结（出牌/求桃 × 后台/手动）', ok, detail);
  }

  // ================= 牌移动钩子回归 =================
  // T216 枭姬：装备被【过河拆桥】拆掉只应摸 2 张（pickCardFrom 已触发，调用方不得重复）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 1), C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => req.type === 'chooseCardFrom' ? { zone: 'equip', slot: 'armor' } : null;
    const vc = { id: 7001, name: 'guohe', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] };
    await g.resolveDismantle(p, vc, q, false);
    t('T216', '枭姬-过拆装备只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T217 枭姬：挑衅弃置装备只应摸 2 张
  {
    const g = game([{ name: '张辽', skills: ['tiaoxin'] }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.equips.weapon = C('qinglong', 'spade', 5);
    g.deck = [C('tao', 'heart', 1), C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'response') return null;
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'weapon' };
      return null;
    };
    await g.useSkillAction(p, { skill: 'tiaoxin', targets: [1] });
    t('T217', '枭姬-挑衅装备只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T218 枭姬：趫猛弃置非坐骑装备只应摸 2 张
  {
    const g = game([{ name: '公孙瓒', skills: ['qiaomeng'], hp: 4 }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 1), C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /趫猛/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.damage({ source: p, target: q, amount: 1, card: C('sha', 'spade', 7) });
    t('T218', '枭姬-趫猛装备只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T219 枭姬：刚烈（界）黑判定弃装备只应摸 2 张
  {
    const g = game([{ name: '夏侯惇', skills: ['j_ganglie'], hp: 4 }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 1), C('tao', 'heart', 2), C('tao', 'heart', 3), C('sha', 'spade', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /刚烈/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1 });
    t('T219', '枭姬-刚烈装备只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T220 连营：仁德交出最后手牌应触发
  {
    const g = game([{ name: '刘备', skills: ['rende', 'lianying'] }, { name: '甲' }]);
    const p = g.players[0];
    const c = C('sha', 'spade', 1);
    p.hand = [c];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async () => null;
    await g.useSkillAction(p, { skill: 'rende', cards: [c.id], targets: [1] });
    t('T220', '连营-仁德交出最后手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T221 连营：反间交出最后手牌应触发
  {
    const g = game([{ name: '周瑜', skills: ['fanjian', 'lianying'] }, { name: '甲' }]);
    const p = g.players[0];
    const c = C('sha', 'spade', 1);
    p.hand = [c];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => req.type === 'chooseOption' ? 'spade' : null;
    await g.useSkillAction(p, { skill: 'fanjian', cards: [c.id], targets: [1] });
    t('T221', '连营-反间交出最后手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T222 连营：蛊惑最后一张手牌应触发
  {
    const g = game([{ name: '于吉', skills: ['guhuo', 'lianying'] }, { name: '甲' }]);
    const p = g.players[0];
    const c = C('tao', 'heart', 3);
    p.hand = [c];
    g.deck = [C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /质疑/.test(req.reason || '')) return 'no';
      if (/声明一张牌/.test(req.reason || '')) return 'taoyuan';
      return null;
    };
    await g.useSkillAction(p, { skill: 'guhuo', cards: [c.id], targets: [] });
    t('T222', '连营-蛊惑最后手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T223 连营：丈八最后两张手牌当杀应触发
  {
    const g = game([{ name: '甲', skills: ['zhangba', 'lianying'] }, { name: '乙' }]);
    const p = g.players[0];
    const c1 = C('sha', 'spade', 1), c2 = C('shan', 'club', 2);
    p.hand = [c1, c2];
    g.deck = [C('tao', 'heart', 3)];
    g.handler = async () => null;
    await g.useSkillAction(p, { skill: 'zhangba', cards: [c1.id, c2.id], targets: [1] });
    t('T223', '连营-丈八最后两张手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T224 连营：火攻弃置最后手牌应触发
  {
    const g = game([{ name: '甲', skills: ['huogong', 'lianying'] }, { name: '乙' }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('tao', 'heart', 1)];
    q.hand = [C('sha', 'heart', 2)];
    g.deck = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      if (req.type === 'chooseHiddenCard') return 0;
      if (req.type === 'chooseCards') return [req.cards[0].id];
      return null;
    };
    const vc = { id: 7002, name: 'huogong', type: 'trick', suit: 'heart', rank: 9, color: 'red', cards: [] };
    await g.resolveVirtualCard(p, vc, [q], {});
    t('T224', '连营-火攻弃最后手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T225 连营：反馈获得陆逊最后一张手牌应触发
  {
    const g = game([{ name: '司马懿', skills: ['fankui'], hp: 4 }, { name: '陆逊', skills: ['lianying'], hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [C('tao', 'heart', 1)];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption') return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      if (req.type === 'chooseHiddenCard') return 0;
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1 });
    t('T225', '连营-反馈获得最后手牌', q.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '陆逊手牌=' + q.hand.length + '（应1）');
  }

  // T226 连营：识度获得目标全部手牌应触发目标连营
  {
    const g = game([{ name: '夏侯徽', skills: ['j_shidu'] }, { name: '陆逊', skills: ['lianying'], hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('tao', 'heart', 12), C('shan', 'diamond', 2)];
    q.hand = [C('sha', 'spade', 3), C('shan', 'club', 4)];
    g.deck = [C('tao', 'heart', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') {
        if (/拼点/.test(req.reason || '')) return pl === p ? [p.hand.find((c) => c.rank === 12).id] : [q.hand[0].id];
        return [req.cards[0].id];
      }
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_shidu', targets: [1] });
    t('T226', '连营-识度获得全部手牌', g.logs.some((l) => /连营/.test(l.text)), '连营日志=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T227 连营：宴戏取走目标最后一张手牌应触发目标连营
  {
    const g = game([{ name: '王元姬', skills: ['j_yanxi'], hp: 3 }, { name: '陆逊', skills: ['lianying'], hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [C('tao', 'heart', 1)];
    g.deck = [C('sha', 'spade', 2), C('guohe', 'club', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => req.type === 'chooseOption' ? '2' : null;
    await g.useSkillAction(p, { skill: 'j_yanxi', targets: [1] });
    t('T227', '连营-宴戏取走最后手牌', g.logs.some((l) => /连营/.test(l.text)), '连营日志=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T228 连营：清俭交出最后手牌应触发
  {
    const g = game([{ name: '夏侯惇', skills: ['j_qingjian', 'lianying'] }, { name: '甲' }]);
    const p = g.players[0];
    const c = C('sha', 'spade', 1);
    p.hand = [c];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /清俭/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.afterCardGainHook(p, [c]);
    t('T228', '连营-清俭交出最后手牌', p.hand.length === 1 && g.logs.some((l) => /连营/.test(l.text)), '手牌=' + p.hand.length + '（应1）');
  }

  // T229 连营：界遗计把摸到的最后两张手牌给出后应触发
  {
    const g = game([{ name: '郭嘉', skills: ['j_yiji', 'lianying'], hp: 4 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    g.deck = [C('sha', 'spade', 1), C('shan', 'diamond', 2), C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /遗计/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return req.cards.map((c) => c.id);
      if (req.type === 'chooseTargets') return [1];
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1 });
    t('T229', '连营-界遗计交出最后手牌', g.logs.some((l) => /连营/.test(l.text)), '连营日志=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T230 好施交给目标牌应触发目标的获得牌钩子（清俭）
  {
    const g = game([{ name: '鲁肃', skills: ['haoshi'], hp: 3 }, { name: '夏侯惇', skills: ['j_qingjian'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1), C('sha', 'spade', 2)];
    g.deck = [C('tao', 'heart', 11), C('tao', 'heart', 12), C('shan', 'diamond', 13), C('shan', 'diamond', 14), C('sha', 'club', 5), C('sha', 'club', 6)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') return req.cards.slice(0, req.min || 1).map((c) => c.id);
      if (req.type === 'chooseTargets') return [2];
      if (req.type === 'chooseOption') return 'yes';
      return null;
    };
    g.players[2].hand = [C('sha', 'club', 8)]; // 手牌最少的只剩夏侯惇，避免并列
    await g.phaseDraw(p);
    await new Promise((r) => setTimeout(r, 30));
    const qjAsks = g._asks.filter((r) => r.type === 'chooseOption' && /清俭/.test(r.reason || '')).length;
    t('T230', '好施交牌触发清俭获得钩子', g.logs.some((l) => /清俭/.test(l.text)) && qjAsks === 1, '清俭日志=' + g.logs.some((l) => /清俭/.test(l.text)) + '，清俭询问=' + qjAsks + '（应1）');
  }

  // T231 基础遗计是「观看牌堆顶两张再交给」（官方规则集 3.0），看的牌不是手牌，全分给别人不触发连营
  // （旧用例按「先摸再给」断言会触发；界遗计才是先摸两张，见 T229）
  {
    const g = game([{ name: '郭嘉', skills: ['yiji', 'lianying'], hp: 4 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    g.deck = [C('sha', 'spade', 1), C('shan', 'diamond', 2), C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption') return 'yes';
      if (req.type === 'distribute') return (req.cards || []).map((c) => ({ cardId: c.id, seat: 1 }));
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1 });
    t('T231', '基础遗计分牌给别人不触发连营', p.hand.length === 0 && q.hand.length === 2 && !g.logs.some((l) => /连营/.test(l.text)), '郭嘉手牌=' + p.hand.length + '（应0），对方=' + q.hand.length + '（应2）');
  }

  // T235 过河拆桥让邓艾失去最后手牌应触发屯田（回合外失去牌）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '邓艾', skills: ['tuntian'], hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [C('tao', 'heart', 2)];
    g.currentSeat = 0;
    g.deck = [C('tao', 'heart', 3), C('sha', 'spade', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      if (req.type === 'chooseHiddenCard') return 0;
      return null;
    };
    const vc = { id: 7003, name: 'guohe', type: 'trick', suit: 'spade', rank: 3, color: 'black', cards: [] };
    await g.resolveDismantle(p, vc, q, false);
    for (let i = 0; i < 30 && !q.marks.tian; i++) await new Promise((r) => setTimeout(r, 20));
    t('T235', '过拆丢最后手牌触发屯田', !!q.marks.tian && q.marks.tian.length === 1 && g.logs.some((l) => /屯田/.test(l.text)), '田=' + (q.marks.tian || []).length + '（应1），屯田日志=' + g.logs.some((l) => /屯田/.test(l.text)));
  }

  // ================= 第二轮规则口径（手牌/装备离开必须钩；判定区不钩；置入装备不算获得） =================
  // T236 涅槃弃置所有牌：手牌、装备分别触发连营/枭姬
  {
    const g = game([{ name: '庞统', skills: ['niepan', 'lianying', 'xiaoji'], hp: 0 }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 1)];
    p.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5), C('tao', 'heart', 6), C('tao', 'heart', 7)];
    g.handler = async (pl, req) => req.type === 'chooseOption' && /涅槃/.test(req.reason || '') ? 'yes' : null;
    await g.dying(p, null);
    t('T236', '涅槃分别触发连营/枭姬', g.logs.some((l) => /连营/.test(l.text)) && g.logs.some((l) => /枭姬/.test(l.text)),
      '连营=' + g.logs.some((l) => /连营/.test(l.text)) + '，枭姬=' + g.logs.some((l) => /枭姬/.test(l.text)));
  }

  // T237 主公误杀忠臣：手牌/装备分别触发连营/枭姬
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji', 'lianying'], gender: 'female', hp: 3 }, { name: '忠臣', role: 'loyalist' }, { name: '甲' }]);
    const p = g.players[0], dead = g.players[1];
    p.role = 'lord';
    p.hand = [C('sha', 'spade', 1)];
    p.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5)];
    g.handler = async () => null;
    await g.kill(dead, p);
    t('T237', '误杀忠臣分别触发连营/枭姬', g.logs.some((l) => /连营/.test(l.text)) && g.logs.some((l) => /枭姬/.test(l.text)),
      '连营=' + g.logs.some((l) => /连营/.test(l.text)) + '，枭姬=' + g.logs.some((l) => /枭姬/.test(l.text)));
  }

  // T238 巧变移动装备：原持有者枭姬触发一次；置入目标装备不算获得（不触发清俭）
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }, { name: '夏侯惇', skills: ['j_qingjian'] }]);
    const p = g.players[0], q = g.players[1], dest = g.players[2];
    const bagua = C('bagua', 'club', 2);
    q.equips.armor = bagua;
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseTargets') return req.reason && /移动其场上牌/.test(req.reason) ? [1] : [2];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.qiaobianMove(p);
    await new Promise((r) => setTimeout(r, 20));
    const xiao = q.hand.length === 2;
    const moved = dest.equips.armor && dest.equips.armor.id === bagua.id;
    const noQing = !g.logs.some((l) => /清俭/.test(l.text));
    t('T238', '巧变装备：原主枭姬、目标不触发清俭', xiao && moved && noQing,
      '原主摸牌=' + q.hand.length + '（应2），装备已移动=' + !!moved + '，无清俭=' + noQing);
  }

  // T239 巧变移动判定区牌：不触发连营
  {
    const g = game([{ name: '张郃', skills: ['qiaobian'] }, { name: '陆逊', skills: ['lianying'], hp: 3 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    q.judges.push(C('lebu', 'heart', 6));
    g.deck = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseTargets') return req.reason && /移动其场上牌/.test(req.reason) ? [1] : [2];
      if (req.type === 'chooseCardFrom') return { zone: 'judge', cardId: q.judges[0].id };
      return null;
    };
    await g.qiaobianMove(p);
    t('T239', '巧变判定区牌不触发连营', !g.logs.some((l) => /连营/.test(l.text)) && q.judges.length === 0, '连营=' + g.logs.some((l) => /连营/.test(l.text)) + '，原判定区=' + q.judges.length);
  }

  // T240 pickCardFrom 判定区：不触发连营
  {
    const g = game([{ name: '甲' }, { name: '陆逊', skills: ['lianying'], hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.judges.push(C('lebu', 'heart', 7));
    g.deck = [C('tao', 'heart', 3)];
    g.handler = async (pl, req) => req.type === 'chooseCardFrom' ? { zone: 'judge', cardId: q.judges[0].id } : null;
    const c = await g.pickCardFrom(q, p, { zones: ['judge'] });
    t('T240', 'pickCardFrom 判定区不触发连营', !!c && !g.logs.some((l) => /连营/.test(l.text)), '取牌=' + !!c + '，连营=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T241 直谏置入装备不触发清俭
  {
    const g = game([{ name: '张昭张纮', skills: ['zhijian'], hp: 3 }, { name: '夏侯惇', skills: ['j_qingjian'], hp: 4 }, { name: '甲' }]);
    const p = g.players[0];
    const bagua = C('bagua', 'club', 2);
    p.hand = [bagua];
    g.handler = async (pl, req) => req.type === 'chooseTargets' ? [1] : (req.type === 'chooseCards' ? [req.cards[0].id] : null);
    await g.useSkillAction(p, { skill: 'zhijian', cards: [bagua.id], targets: [1] });
    await new Promise((r) => setTimeout(r, 20));
    t('T241', '直谏置入装备不触发清俭', !g.logs.some((l) => /清俭/.test(l.text)), '清俭=' + g.logs.some((l) => /清俭/.test(l.text)));
  }

  // T242 界结姻置入装备不触发清俭
  {
    const g = game([{ name: '孙尚香', gender: 'female', skills: ['j_jieyin'], hp: 3 }, { name: '夏侯惇', skills: ['j_qingjian'], hp: 3 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const bagua = C('bagua', 'club', 2);
    p.equips.armor = bagua;
    g.handler = async (pl, req) => req.type === 'chooseOption' && /结姻/.test(req.reason || '') ? 'equip' : null;
    await g.useSkillAction(p, { skill: 'j_jieyin', targets: [1] });
    await new Promise((r) => setTimeout(r, 20));
    t('T242', '界结姻置入装备不触发清俭', !g.logs.some((l) => /清俭/.test(l.text)), '清俭=' + g.logs.some((l) => /清俭/.test(l.text)));
  }

  // T243 猛进弃装备：枭姬只触发一次
  {
    const g = game([{ name: '庞德', skills: ['mengjin'], hp: 4 }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    q.equips.armor = C('bagua', 'club', 2);
    q.hand = [C('shan', 'diamond', 8)];
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return { cardId: req.options[0].cardId };
      if (req.type === 'chooseOption' && /猛进/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.resolveSlash(p, { id: 8001, name: 'sha', type: 'basic', suit: 'spade', rank: 7, color: 'black', cards: [] }, [q]);
    t('T243', '猛进弃装备枭姬只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T244 寒冰剑弃两件装备：枭姬各一次共4
  {
    const g = game([{ name: '庞德', hp: 4 }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    p.equips.weapon = C('hanbing', 'spade', 5);
    q.equips.armor = C('bagua', 'club', 2);
    q.equips.weapon = C('qinglong', 'spade', 4);
    q.hand = [C('tao', 'heart', 9)];
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 6), C('tao', 'heart', 7)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /寒冰剑/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') {
        const eq = (req.choices || []).filter((c) => c.zone === 'equip');
        return eq.length ? { zone: 'equip', slot: eq[0].slot } : { zone: 'hand' };
      }
      return null;
    };
    await g.resolveSlash(p, { id: 8002, name: 'sha', type: 'basic', suit: 'spade', rank: 8, color: 'black', cards: [] }, [q]);
    t('T244', '寒冰剑两装备枭姬共4', q.hand.length === 5, '摸牌=' + q.hand.length + '（原手牌1+枭姬4=5）');
  }

  // T245 聚众弃装备：枭姬只触发一次
  {
    const g = game([{ name: '农民', skills: ['juzhong'] }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }, { name: '队友', role: 'farmer' }], { mode: 'ddz' });
    const p = g.players[0], q = g.players[1], user = g.players[2];
    p.role = 'farmer'; p.skills = ['juzhong']; p.hand = [C('shan', 'heart', 2)];
    q.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseTargets') return [1];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.juzhongAfterShan(user);
    t('T245', '聚众弃装备枭姬只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T246 涯角弃装备：枭姬只触发一次
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }, { name: '赵云', skills: ['j_yajiao'], hp: 4 }]);
    const q = g.players[0], p = g.players[1];
    q.equips.armor = C('bagua', 'club', 2);
    g.currentSeat = 0;
    g.deck = [C('tao', 'heart', 4), C('tao', 'heart', 5), C('guohe', 'spade', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /涯角/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets') return [0];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.yajiaoTrigger(p, C('sha', 'spade', 1));
    t('T246', '涯角弃装备枭姬只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T247 除疠弃装备：枭姬只触发一次
  {
    const g = game([{ name: '华佗', skills: ['jijiu', 'j_chuli'], hp: 3 }, { name: '孙尚香', skills: ['xiaoji'], gender: 'female', hp: 3 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('sha', 'spade', 1), C('tao', 'heart', 2)];
    q.equips.armor = C('bagua', 'club', 2);
    g.deck = [C('tao', 'heart', 3), C('tao', 'heart', 4)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseCardFrom') return { zone: 'equip', slot: 'armor' };
      return null;
    };
    await g.useSkillAction(p, { skill: 'j_chuli', cards: [], targets: [1] });
    t('T247', '除疠弃装备枭姬只触发一次', q.hand.length === 2, '摸牌=' + q.hand.length + '（应2）');
  }

  // T248 烈刃获得目标最后手牌：目标连营
  {
    const g = game([{ name: '祝融', skills: ['lieren'], hp: 4 }, { name: '陆逊', skills: ['lianying'], hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('tao', 'heart', 12), C('shan', 'diamond', 2)];
    q.hand = [C('sha', 'spade', 3), C('shan', 'club', 4)];
    g.deck = [C('tao', 'heart', 5)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /烈刃/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return pl === p ? [p.hand.find((c) => c.rank === 12).id] : [q.hand[0].id];
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      if (req.type === 'chooseHiddenCard') return 0;
      return null;
    };
    await g.resolveSlash(p, { id: 8003, name: 'sha', type: 'basic', suit: 'spade', rank: 9, color: 'black', cards: [] }, [q]);
    t('T248', '烈刃获得最后手牌触发连营', g.logs.some((l) => /连营/.test(l.text)), '连营=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // T249 利驭获得目标最后手牌：目标连营
  {
    const g = game([{ name: '吕布', skills: ['wushuang', 'j_liyu'], hp: 4 }, { name: '陆逊', skills: ['lianying'], hp: 4 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [C('tao', 'heart', 1)];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /利驭/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      if (req.type === 'chooseHiddenCard') return 0;
      return null;
    };
    await g.damage({ source: p, target: q, amount: 1, card: C('sha', 'spade', 3) });
    t('T249', '利驭获得最后手牌触发连营', g.logs.some((l) => /连营/.test(l.text)), '连营=' + g.logs.some((l) => /连营/.test(l.text)));
  }

  // ================= AI 主动技（识度/筹伐/宴戏/三陈） =================
  // T250 识度：敌方手牌多且己方有高点，AI 应发动
  {
    const g = game([{ name: '夏侯徽', skills: ['j_shidu'], hp: 3 }, { name: '甲', role: 'rebel', hp: 4 }], { mode: '1v1' });
    const p = g.players[0], q = g.players[1];
    p.role = 'loyalist';
    p.hand = [C('tao', 'heart', 12), C('shan', 'diamond', 2)];
    q.hand = [C('sha', 'spade', 3), C('sha', 'club', 4), C('shan', 'heart', 5), C('tao', 'diamond', 6), C('sha', 'heart', 7)];
    g.currentSeat = 0; g.phase = 'play';
    const ai = new SGS.AI(g, 0, { speed: 0, aiLevel: 'normal' });
    const ans = await ai.decide({ type: 'play', player: p, actions: g.buildPlayActions(p) });
    t('T250', 'AI 使用识度', ans && ans.kind === 'skill' && ans.skill === 'j_shidu', 'AI=' + (ans && ans.kind) + '/' + (ans && ans.skill));
  }

  // T251 筹伐：敌方有手牌，AI 应发动
  {
    const g = game([{ name: '司马昭', skills: ['j_choufa'], hp: 3 }, { name: '甲', role: 'rebel', hp: 4 }], { mode: '1v1' });
    const p = g.players[0], q = g.players[1];
    p.role = 'loyalist';
    p.hand = [C('shan', 'diamond', 2)];
    q.hand = [C('sha', 'spade', 3), C('sha', 'club', 4), C('shan', 'heart', 5)];
    g.currentSeat = 0; g.phase = 'play';
    const ai = new SGS.AI(g, 0, { speed: 0, aiLevel: 'normal' });
    const ans = await ai.decide({ type: 'play', player: p, actions: g.buildPlayActions(p) });
    t('T251', 'AI 使用筹伐', ans && ans.kind === 'skill' && ans.skill === 'j_choufa', 'AI=' + (ans && ans.kind) + '/' + (ans && ans.skill));
  }

  // T252 宴戏：敌方有手牌，AI 应发动
  {
    const g = game([{ name: '王元姬', skills: ['j_yanxi'], hp: 3 }, { name: '甲', role: 'rebel', hp: 4 }], { mode: '1v1' });
    const p = g.players[0], q = g.players[1];
    p.role = 'loyalist';
    p.hand = [C('shan', 'diamond', 2)];
    q.hand = [C('sha', 'spade', 3), C('tao', 'heart', 4)];
    g.deck = [C('tao', 'heart', 5), C('sha', 'club', 6)];
    g.currentSeat = 0; g.phase = 'play';
    const ai = new SGS.AI(g, 0, { speed: 0, aiLevel: 'normal' });
    const ans = await ai.decide({ type: 'play', player: p, actions: g.buildPlayActions(p) });
    t('T252', 'AI 使用宴戏', ans && ans.kind === 'skill' && ans.skill === 'j_yanxi', 'AI=' + (ans && ans.kind) + '/' + (ans && ans.skill));
  }

  // T253 三陈：己方手牌少/质量差，AI 应发动并选自己
  {
    const g = game([{ name: '杜预', skills: ['j_sanchen'], hp: 4 }, { name: '甲', role: 'rebel', hp: 4 }], { mode: '1v1' });
    const p = g.players[0], q = g.players[1];
    p.role = 'loyalist';
    p.hand = [C('shan', 'diamond', 2), C('shan', 'heart', 3)];
    q.hand = [C('sha', 'spade', 4), C('sha', 'club', 5)];
    g.currentSeat = 0; g.phase = 'play';
    const ai = new SGS.AI(g, 0, { speed: 0, aiLevel: 'normal' });
    const ans = await ai.decide({ type: 'play', player: p, actions: g.buildPlayActions(p) });
    t('T253', 'AI 使用三陈并选自己', ans && ans.kind === 'skill' && ans.skill === 'j_sanchen' && ans.targets && ans.targets[0] === 0, 'AI=' + (ans && ans.kind) + '/' + (ans && ans.skill) + ' targets=' + JSON.stringify(ans && ans.targets));
  }

  // T254 存档一致性：手牌顺序/装备/判定/牌堆/弃牌/回合/座位/状态/标记/revealed/duelFirstDraw
  {
    const g = game([
      { name: '甲', role: 'lord', skills: ['rende'], hp: 3, maxHp: 4 },
      { name: '乙', role: 'loyalist', skills: [], hp: 4 },
      { name: '丙', role: 'rebel', skills: [], hp: 2 },
    ], { mode: '8p' });
    const p = g.players[0];
    p.isHuman = true; g.humanSeat = 0;
    p.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2), C('tao', 'diamond', 3)];
    p.equips = { weapon: C('qinggang', 'spade', 6), armor: C('bagua', 'club', 2), offhorse: C('chitu', 'heart', 5), defhorse: C('dilu', 'club', 5) };
    p.judges = [C('lebu', 'spade', 3), C('bingliang', 'club', 4)];
    p.marks = { buqu: 2, tian: [C('sha', 'club', 6)], jue: 1, choufaType: 'sha', sanchenCount: 2, huashen: { id: 7, name: '化身' }, exile: 1 };
    p.chained = true; p.flipped = true; p.revealed = true; p.duelFirstDraw = true;
    g.players[1].hand = [C('wuzhong', 'heart', 7)];
    g.players[2].hand = [];
    g.deck = [C('sha', 'club', 8), C('shan', 'diamond', 9), C('tao', 'heart', 10)];
    g.discardPile = [C('guohe', 'spade', 3), C('shunshou', 'diamond', 4)];
    g.currentSeat = 2; g.turnCount = 7; g.lordSeat = 0; g.phase = 'play';
    g.logs = [{ text: '第 7 回合', type: 'turn', turn: 7 }];
    g.stats = { damage: { 0: 3 }, kills: { 0: 1 } };
    const snap = JSON.parse(JSON.stringify(g.snapshot()));
    const g2 = game([{ name: 'x' }, { name: 'y' }, { name: 'z' }], { mode: '8p' });
    g2.restore(JSON.parse(JSON.stringify(snap)));
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const checks = [
      eq(g2.mode, '8p'), eq(g2.players.length, 3),
      eq(g2.players[0].hand, p.hand), eq(g2.players[0].equips, p.equips),
      eq(g2.players[0].judges, p.judges), eq(g2.players[0].marks, p.marks),
      g2.players[0].chained === true && g2.players[0].flipped === true && g2.players[0].revealed === true && g2.players[0].duelFirstDraw === true,
      eq(g2.deck, g.deck), eq(g2.discardPile, g.discardPile),
      g2.currentSeat === 2 && g2.turnCount === 7 && g2.lordSeat === 0,
      eq(g2.stats, g.stats),
    ];
    t('T254', '存档全字段一致性', checks.every(Boolean),
      '字段通过 ' + checks.filter(Boolean).length + '/' + checks.length + '；手牌=' + g2.players[0].hand.length + ' 装备=' + Object.values(g2.players[0].equips).filter(Boolean).length + ' 判定=' + g2.players[0].judges.length + ' 牌堆=' + g2.deck.length + ' 回合=' + g2.turnCount);
  }

  // T255 RNG 状态写入快照并恢复：读档后的随机序列与连续游玩一致
  {
    const g = new SGS.Game({ mode: '1v1', seed: 123456789, humanSeat: 0, agents: [], onUpdate() {} });
    g.players = [P({ name: '甲' }, 0), P({ name: '乙', role: 'rebel' }, 1)];
    g.started = true; g.pause = async () => {};
    for (let i = 0; i < 7; i++) g.rand(1000);
    const snap = JSON.parse(JSON.stringify(g.snapshot()));
    const expected = [];
    for (let i = 0; i < 20; i++) expected.push(g.rand(1000));
    const g2 = new SGS.Game({ mode: '1v1', seed: snap.seed, humanSeat: 0, agents: [], onUpdate() {} });
    g2.players = [P({ name: '甲' }, 0), P({ name: '乙', role: 'rebel' }, 1)];
    g2.started = true; g2.pause = async () => {};
    g2.restore(JSON.parse(JSON.stringify(snap)));
    const actual = [];
    for (let i = 0; i < 20; i++) actual.push(g2.rand(1000));
    t('T255', 'RNG 状态读档后延续', snap.rngState != null && JSON.stringify(actual) === JSON.stringify(expected),
      'rngState=' + snap.rngState + '，前 5 个随机数=' + actual.slice(0, 5).join(',') + '（期望 ' + expected.slice(0, 5).join(',') + '）');
  }

  // T256 六种模式的快照/恢复
  {
    const modes = [['8p', 8], ['5p', 5], ['1v1', 2], ['2v2', 4], ['3v3', 6], ['ddz', 3]];
    const bad = [];
    const details = [];
    for (const [mode, count] of modes) {
      const g = new SGS.Game({ mode, seed: 77, humanSeat: 0, agents: [], onUpdate() {} });
      g.players = Array.from({ length: count }, (_, i) => P({ name: 'P' + i, role: i === 0 ? (mode === 'ddz' ? 'landlord' : 'lord') : (mode === 'ddz' ? 'farmer' : 'rebel') }, i));
      g.started = true; g.pause = async () => {};
      g.turnCount = 3 + count; g.currentSeat = count - 1;
      if (mode === 'ddz') { g.ddzMultiplier = 4; g.players[0].secondGeneral = { id: 88, name: '副将', skills: [] }; }
      if (mode === '1v1') g.players[1].duelFirstDraw = true;
      const snap = JSON.parse(JSON.stringify(g.snapshot()));
      const g2 = new SGS.Game({ mode, seed: 77, humanSeat: 0, agents: [], onUpdate() {} });
      g2.players = Array.from({ length: count }, (_, i) => P({ name: 'X' + i }, i));
      g2.started = true; g2.pause = async () => {};
      try { g2.restore(JSON.parse(JSON.stringify(snap))); } catch (e) { bad.push(mode + ':' + e.message); continue; }
      const ok = g2.mode === mode && g2.players.length === count &&
        g2.turnCount === g.turnCount && g2.currentSeat === g.currentSeat &&
        (mode !== 'ddz' || g2.ddzMultiplier === 4) &&
        (mode !== '1v1' || g2.players[1].duelFirstDraw === true);
      if (!ok) bad.push(mode);
      details.push(mode + '=' + g2.players.length + '人/回合' + g2.turnCount);
    }
    t('T256', '六模式快照/恢复', bad.length === 0, '异常=' + (bad.join(',') || '无') + '；' + details.join('，'));
  }

  // T257 1.0.6 存档（无 rngState）兼容读取
  {
    const g = game([{ name: '甲', role: 'lord', hp: 4 }, { name: '乙', role: 'rebel', hp: 4 }], { mode: '1v1' });
    g.turnCount = 4; g.currentSeat = 1;
    const snap = JSON.parse(JSON.stringify(g.snapshot()));
    delete snap.rngState; // 1.0.6 的 snapshot 没有这个字段
    const g2 = game([{ name: 'x' }, { name: 'y' }], { mode: '1v1' });
    let err = null;
    try { g2.restore(snap); } catch (e) { err = e; }
    t('T257', '1.0.6 无 rngState 存档兼容', !err && g2.turnCount === 4 && g2.currentSeat === 1 && g2.players.length === 2,
      err ? ('异常：' + err.message) : ('回合=' + g2.turnCount + ' 座位=' + g2.currentSeat + ' 人数=' + g2.players.length));
  }

  // T258 非法快照在引擎层拒绝
  {
    const g = game([{ name: '甲' }, { name: '乙' }], { mode: '1v1' });
    let e1 = null, e2 = null;
    try { g.restore(null); } catch (e) { e1 = e; }
    try { g.restore({ mode: '1v1' }); } catch (e) { e2 = e; }
    t('T258', '非法快照拒绝', !!e1 && !!e2, 'null=' + (e1 && e1.message) + '，缺 players=' + (e2 && e2.message));
  }

  // T259 每个回合开始都写快照（含 AI 回合）
  {
    const seats = [];
    const g = new SGS.Game({ mode: '8p', seed: 5, humanSeat: 0, agents: [], onUpdate() {}, onSnapshot: function () { seats.push(this.currentSeat); } });
    g.players = [P({ name: '甲' }, 0), P({ name: '乙' }, 1)];
    g.started = true; g.pause = async () => {};
    g.takeTurn = async function () { this.turnCount += 1; if (this.turnCount >= 3) this.over = true; };
    await g.runLoop();
    t('T259', '每回合开始写快照（含 AI）', seats.length >= 3 && seats.indexOf(0) >= 0 && seats.indexOf(1) >= 0,
      '快照座位序列=' + JSON.stringify(seats));
  }

  // T260 单档大小（8 人局典型快照，字节）——只记录、不设硬阈值
  {
    const g = game([
      { name: '甲', role: 'lord' }, { name: '乙' }, { name: '丙' }, { name: '丁' },
      { name: '戊' }, { name: '己' }, { name: '庚' }, { name: '辛' },
    ], { mode: '8p' });
    g.players.forEach((p, i) => { p.hand = [C('sha', 'spade', 3 + i), C('shan', 'heart', 2), C('tao', 'diamond', 3), C('wuzhong', 'club', 4)]; });
    g.deck = Array.from({ length: 40 }, (_, i) => C('sha', 'spade', (i % 13) + 1));
    const json = JSON.stringify(g.snapshot());
    const bytes = Buffer.byteLength(json, 'utf8');
    t('T260', '8 人局快照大小记录', bytes > 0 && bytes < 512 * 1024, '单档=' + bytes + ' 字节（' + (bytes / 1024).toFixed(1) + ' KB）');
  }

  // T261 AI 视野 Proxy 回归（每个模式少量；完整 50 局用 node tools/ai_vision_check.js）
  {
    let vr = null, err = null;
    try {
      const vision = require(path.join(__dirname, 'ai_vision_check.js'));
      vr = await vision.runVisionAudit({ games: 2, modes: ['8p', '5p', '3v3', 'ddz', '1v1'] });
    } catch (e) { err = e; }
    t('T261', 'AI 视野 Proxy 回归', !err && vr && vr.violations.length === 0 && vr.errors.length === 0,
      err ? ('异常：' + err.message) : ('games=' + vr.games + ' 违规=' + vr.violations.length + ' 错误=' + vr.errors.length));
  }

  // T262 公开行为推断：连续两次对主公出杀，忠臣视角 enemy / 反贼视角 friend
  {
    const g = game([
      { name: '观察忠', role: 'loyalist', hp: 4 },
      { name: '行为人', role: 'rebel', hp: 4 },
      { name: '主公', role: 'lord', hp: 4 },
      { name: '观察反', role: 'rebel', hp: 4 },
    ], { mode: '8p' });
    g.lordSeat = 2;
    g.recent = [
      { kind: 'use', seat: 1, card: 'sha', targets: [2] },
      { kind: 'use', seat: 1, card: 'sha', targets: [2] },
    ];
    const loyal = new SGS.AI(g, 0, { speed: 0 });
    const rebel = new SGS.AI(g, 3, { speed: 0 });
    loyal.scanPublicEvents(); rebel.scanPublicEvents();
    const lr = loyal.relation(g.players[1]);
    const rr = rebel.relation(g.players[1]);
    t('T262', '公开行为推断：攻主公→忠敌反友', lr === 'enemy' && rr === 'friend',
      '忠臣视角=' + lr + '，反贼视角=' + rr + '（行为人真实身份=' + g.players[1].role + '，未被读取）');
  }

  // T263 公开行为推断：援助主公 / 救主公 → 忠臣视角 friend、反贼视角 enemy
  {
    const g = game([
      { name: '观察忠', role: 'loyalist', hp: 4 },
      { name: '行为人', role: 'rebel', hp: 4 },
      { name: '主公', role: 'lord', hp: 4 },
      { name: '观察反', role: 'rebel', hp: 4 },
    ], { mode: '8p' });
    g.lordSeat = 2;
    g.recent = [
      { kind: 'use', seat: 1, card: 'tao', targets: [2] },
      { kind: 'use', seat: 1, card: 'tao', targets: [2] },
    ];
    const loyal = new SGS.AI(g, 0, { speed: 0 });
    const rebel = new SGS.AI(g, 3, { speed: 0 });
    loyal.scanPublicEvents(); rebel.scanPublicEvents();
    const lr = loyal.relation(g.players[1]);
    const rr = rebel.relation(g.players[1]);
    const g2 = game([
      { name: '观察忠2', role: 'loyalist', hp: 4 },
      { name: '救人者', role: 'rebel', hp: 4 },
      { name: '主公2', role: 'lord', hp: 4 },
      { name: '观察反2', role: 'rebel', hp: 4 },
    ], { mode: '8p' });
    g2.lordSeat = 2;
    g2.recent = [{ kind: 'rescue', seat: 1, dyingSeat: 2, phase: 'save' }];
    const l2 = new SGS.AI(g2, 0, { speed: 0 }); l2.scanPublicEvents();
    t('T263', '公开行为推断：援助/救主→忠友反敌', lr === 'friend' && rr === 'enemy' && l2.relation(g2.players[1]) === 'friend',
      '桃援助：忠=' + lr + '/反=' + rr + '；救主：忠=' + l2.relation(g2.players[1]));
  }

  // T264 AI 打牌逻辑：不伤友、不帮敌、不救敌、无懈方向、空城/帷幕、结束出牌
  {
    const g = game([
      { name: 'AI', role: 'loyalist', hp: 4, skills: [] },
      { name: '友', role: 'loyalist', hp: 2, skills: [] },
      { name: '敌', role: 'rebel', hp: 2, skills: [] },
      { name: '主', role: 'lord', hp: 3, skills: [] },
    ], { mode: '8p' });
    g.lordSeat = 3;
    g.players[1].revealed = true;
    g.players[2].revealed = true;
    const ai = new SGS.AI(g, 0, { speed: 0 });
    const friend = g.players[1], enemy = g.players[2], lord = g.players[3];
    const sha = C('sha', 'spade', 7);
    g.players[0].hand = [sha, C('tao', 'heart', 2), C('wuxie', 'spade', 3)];
    const ctx = { card: sha, color: 'black', nature: 'normal', a: {} };
    const vf = ai.targetValue(friend, 'sha', ctx);
    const ve = ai.targetValue(enemy, 'sha', ctx);
    const killTargets = (() => {
      g.players[0].hand = [C('sha', 'spade', 7)];
      return ai.chooseTargets({ type: 'chooseTargets', player: g.players[0], candidates: [0, 1, 2], min: 1, max: 1, reason: '杀的目标' });
    })();
    const healTargets = ai.chooseTargets({ type: 'chooseTargets', player: g.players[0], candidates: [0, 1, 2], min: 1, max: 1, reason: '回复' });
    g.players[0].hand = [C('tao', 'heart', 2), C('tao', 'diamond', 2), C('wuxie', 'spade', 3)];
    const taoId = g.players[0].hand[0].id;
    const saveEnemy = ai.choosePeachResponse({ dyingSeat: 2, options: [{ cardId: taoId }] });
    const saveLord = ai.choosePeachResponse({ dyingSeat: 3, options: [{ cardId: taoId }] });
    const saveFriend = ai.choosePeachResponse({ dyingSeat: 1, options: [{ cardId: taoId }] });
    const wuxieId = g.players[0].hand[2].id;
    const wxFriend = ai.chooseWuxie({ card: { name: 'juedou' }, targetSeat: 1, negated: false, options: [{ cardId: wuxieId }] });
    const wxEnemy = ai.chooseWuxie({ card: { name: 'juedou' }, targetSeat: 2, negated: false, options: [{ cardId: wuxieId }] });
    const wxEnemyCounter = ai.chooseWuxie({ card: { name: 'juedou' }, targetSeat: 2, negated: true, options: [{ cardId: wuxieId }] });
    // 空城：诸葛亮空手时【杀】不再指定
    g.players[2].skills = ['kongcheng']; g.players[2].hand = [];
    const vKong = ai.targetValue(g.players[2], 'sha', ctx);
    // 帷幕：黑锦囊 AOE 对贾诩无效
    g.players[2].skills = ['weimu'];
    const weimuImmune = ai.aoeImmune(g.players[2], 'nanman', 'black');
    const emptyPlay = await ai.choosePlay({ type: 'play', player: g.players[0], actions: [] });
    const ok = vf <= 0 && ve > vf && killTargets.length === 1 && killTargets[0] === 2 &&
      healTargets.length === 1 && healTargets[0] !== 2 &&
      saveEnemy === null && !!saveLord && !!saveFriend &&
      !!wxFriend && wxEnemy === null && !!wxEnemyCounter &&
      vKong === -100 && weimuImmune === true && emptyPlay && emptyPlay.kind === 'end';
    t('T264', 'AI 不伤友/不帮敌/救主/无懈方向/空城帷幕/结束', ok,
      '杀目标=' + JSON.stringify(killTargets) + ' 回复目标=' + JSON.stringify(healTargets) +
      ' 救敌=' + (saveEnemy === null ? '拒绝' : '救') + ' 救主=' + (!!saveLord) + ' 救友=' + (!!saveFriend) +
      ' 无懈友=' + (!!wxFriend) + ' 无懈敌=' + (!!wxEnemy) + ' 反无懈=' + (!!wxEnemyCounter) +
      ' 空城=' + vKong + ' 帷幕=' + weimuImmune + ' 空动作=' + (emptyPlay && emptyPlay.kind));
  }

  // T265 推断随行为调整 + 内奸均势目标
  {
    const g = game([
      { name: '观察忠', role: 'loyalist', hp: 4 },
      { name: '行为人', role: 'rebel', hp: 4 },
      { name: '主公', role: 'lord', hp: 4 },
      { name: '观察反', role: 'rebel', hp: 4 },
    ], { mode: '8p' });
    g.lordSeat = 2;
    g.recent = [
      { kind: 'use', seat: 1, card: 'sha', targets: [2] },
      { kind: 'use', seat: 1, card: 'sha', targets: [2] },
      { kind: 'rescue', seat: 1, dyingSeat: 2, phase: 'save' },
      { kind: 'rescue', seat: 1, dyingSeat: 2, phase: 'save' },
      { kind: 'rescue', seat: 1, dyingSeat: 2, phase: 'save' },
    ];
    const loyal = new SGS.AI(g, 0, { speed: 0 });
    loyal.scanPublicEvents();
    const adjusted = loyal.relation(g.players[1]);
    // 内奸：反贼仍在时保主公，反贼清空后与主公为敌
    const rg = game([
      { name: '内奸', role: 'renegade', hp: 4 },
      { name: '反贼', role: 'rebel', hp: 4 },
      { name: '主公', role: 'lord', hp: 4 },
    ], { mode: '5p' });
    rg.lordSeat = 2;
    rg.players[1].revealed = true; // 反贼身份已公开，内奸才能按均势判断
    const renegade = new SGS.AI(rg, 0, { speed: 0 });
    const lordFriend = renegade.relation(rg.players[2]);
    rg.players[1].alive = false;
    const lordEnemy = renegade.relation(rg.players[2]);
    t('T265', '推断随行为调整 / 内奸均势', adjusted === 'friend' && lordFriend === 'friend' && lordEnemy === 'enemy',
      '攻击2次+救主3次后忠臣视角=' + adjusted + '；内奸：反贼存活时对主公=' + lordFriend + '，反贼清空后=' + lordEnemy);
  }

  // T266 无懈询问不按手牌预先跳过（避免“谁没被问/谁停顿”泄露有无无懈）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    g.handler = async () => null;
    const vc = { id: -70, name: 'guohe', type: 'trick', suit: 'spade', color: 'black', cards: [] };
    await g.isNullified(vc, g.players[0], g.players[1]);
    const asks = g._asks.filter((r) => r && r.need === 'wuxie');
    const seats = Array.from(new Set(asks.map((r) => r.player && r.player.seat))).sort();
    // 规则更新：自己的牌不询问自己（source=seat1），其余所有 AI 仍逐个询问，不按手牌预跳过
    t('T266', '无懈对除施法者外的 AI 走询问', seats.length === 2 && seats.indexOf(1) < 0 && asks.every((r) => Array.isArray(r.options)),
      '询问座位=' + JSON.stringify(seats) + '，询问次数=' + asks.length + '（除施法者外均无无懈仍应各问一次）');
  }

  // T267 风格可复现：同 seed+seat+role+level+mode；不同 seat 可不同；读档同座位不变
  {
    const a1 = SGS.AI.styleFor(20261118, 2, 'rebel', 'normal', '8p');
    const a2 = SGS.AI.styleFor(20261118, 2, 'rebel', 'normal', '8p');
    let diffSeat = null, diffSeed = null;
    for (let seed = 1; seed < 400 && !diffSeat; seed++) {
      for (const role of ['rebel', 'loyalist', 'lord', 'renegade']) {
        const s0 = SGS.AI.styleFor(seed, 0, role, 'normal', '8p');
        const s1 = SGS.AI.styleFor(seed, 1, role, 'normal', '8p');
        if (s0 !== s1) { diffSeat = { seed, role, s0, s1 }; break; }
      }
    }
    for (let seed = 1; seed < 400 && !diffSeed; seed++) {
      if (SGS.AI.styleFor(seed, 2, 'rebel', 'normal', '8p') !== SGS.AI.styleFor(seed, 2, 'rebel', 'hard', '8p')) {
        diffSeed = { seed };
      }
    }
    const g = game([
      { name: '甲', role: 'lord' }, { name: '乙', role: 'loyalist' },
      { name: '丙', role: 'rebel', hp: 4 }, { name: '丁', role: 'renegade' },
    ], { mode: '8p' });
    g.seed = 20261118;
    const ai = new SGS.AI(g, 2, { speed: 0 });
    ai.ensureStyle();
    const before = ai.style;
    const snap = JSON.parse(JSON.stringify(g.snapshot()));
    const g2 = game([
      { name: '甲', role: 'lord' }, { name: '乙', role: 'loyalist' },
      { name: '丙', role: 'rebel', hp: 4 }, { name: '丁', role: 'renegade' },
    ], { mode: '8p' });
    g2.restore(snap);
    const ai2 = new SGS.AI(g2, 2, { speed: 0 });
    ai2.ensureStyle();
    t('T267', '风格可复现/座位差异/读档不变', a1 === a2 && !!diffSeat && !!diffSeed && before === ai2.style,
      '同参数两次=' + a1 + '/' + a2 + '；不同座位=' + JSON.stringify(diffSeat) + '；不同难度有差异 seed=' + JSON.stringify(diffSeed) + '；读档前/后=' + before + '/' + ai2.style);
  }

  // T268 风格私有：不在 snapshot.players / 玩家对象中
  {
    const g = game([
      { name: '甲', role: 'lord' }, { name: '乙', role: 'loyalist' },
      { name: '丙', role: 'rebel' }, { name: '丁', role: 'renegade' },
    ], { mode: '8p' });
    g.seed = 20261118;
    const ai = new SGS.AI(g, 2, { speed: 0 });
    ai.ensureStyle();
    const snap = g.snapshot();
    const playerStyle = Object.prototype.hasOwnProperty.call(g.players[2], 'style');
    const raw = JSON.stringify(snap);
    t('T268', '风格不写入玩家数据/快照', !playerStyle && raw.indexOf('"style"') < 0,
      '玩家 style 字段=' + playerStyle + '；snapshot 含 "style"=' + (raw.indexOf('"style"') >= 0) + '；AI 私有 style=' + ai.style);
  }

  // T269 濒死救主护栏：反贼（含潜伏）不救；忠臣（含暗忠）救；内奸按存活人数
  {
    const specs = [
      { name: '主公', role: 'lord', hp: 1 }, { name: '暗忠', role: 'loyalist' },
      { name: '潜伏反', role: 'rebel' }, { name: '内奸', role: 'renegade' }, { name: '另一个', role: 'loyalist' },
    ];
    const g = game(specs, { mode: '5p' });
    const opt = (seat) => {
      const p = g.players[seat];
      const tao = C('tao', 'heart', 2);
      p.hand = [tao];
      return [{ cardId: tao.id }];
    };
    const rebelAI = new SGS.AI(g, 2, { speed: 0 });
    rebelAI.style = 'rebel_hidden';
    const rebelSave = rebelAI.choosePeachResponse({ dyingSeat: 0, options: opt(2) });
    const rebelAI2 = new SGS.AI(g, 2, { speed: 0 });
    rebelAI2.style = 'rebel_aggressive';
    const rebelSave2 = rebelAI2.choosePeachResponse({ dyingSeat: 0, options: opt(2) });
    const loyalAI = new SGS.AI(g, 1, { speed: 0 });
    loyalAI.style = 'loyal_hidden';
    const loyalSave = loyalAI.choosePeachResponse({ dyingSeat: 0, options: opt(1) });
    const loyalAI2 = new SGS.AI(g, 1, { speed: 0 });
    loyalAI2.style = 'loyal_open';
    const loyalSave2 = loyalAI2.choosePeachResponse({ dyingSeat: 0, options: opt(1) });
    const renAI = new SGS.AI(g, 3, { speed: 0 });
    const renSave3 = renAI.choosePeachResponse({ dyingSeat: 0, options: opt(3) });
    // 只剩主公+内奸
    g.players[1].alive = false; g.players[2].alive = false; g.players[4].alive = false;
    const renSave2 = renAI.choosePeachResponse({ dyingSeat: 0, options: opt(3) });
    t('T269', '救主护栏（反/忠/内奸）', rebelSave === null && rebelSave2 === null && !!loyalSave && !!loyalSave2 && !!renSave3 && renSave2 === null,
      '潜伏反=' + (rebelSave ? '救' : '拒绝') + '，普通反=' + (rebelSave2 ? '救' : '拒绝') +
      '；暗忠=' + (loyalSave ? '救' : '拒绝') + '，普通忠=' + (loyalSave2 ? '救' : '拒绝') +
      '；内奸3人=' + (renSave3 ? '救' : '拒绝') + '，2人=' + (renSave2 ? '救' : '拒绝'));
  }

  // T270 潜伏反贼不击杀已确认反贼队友
  {
    const g = game([
      { name: '主公', role: 'lord' }, { name: '潜伏反', role: 'rebel' },
      { name: '已确认反', role: 'rebel' },
    ], { mode: '8p' });
    g.players[2].revealed = true;
    g.players[0].hp = 2; // 跳过潜伏反贼的观望期，单独验证“不杀已确认队友”
    const ai = new SGS.AI(g, 1, { speed: 0 });
    ai.style = 'rebel_hidden';
    const ctx = { card: C('sha', 'spade', 7), color: 'black', nature: 'normal', a: {} };
    const vAlly = ai.targetValue(g.players[2], 'sha', ctx);
    const vLord = ai.targetValue(g.players[0], 'sha', ctx);
    const targets = ai.chooseTargets({ type: 'chooseTargets', player: g.players[1], candidates: [0, 2], min: 1, max: 1, reason: '杀的目标' });
    t('T270', '潜伏反不击杀已确认反贼队友', vAlly <= 0 && vLord > 0 && targets.length === 1 && targets[0] === 0,
      '对已确认反=' + vAlly + '；对主公=' + vLord + '；杀目标=' + JSON.stringify(targets));
  }

  // T271 反贼全灭后：内奸不攻击主公、优先削忠臣；只剩两人时攻击主公
  {
    const g = game([
      { name: '主公', role: 'lord' }, { name: '忠臣', role: 'loyalist' },
      { name: '死反1', role: 'rebel' }, { name: '死反2', role: 'rebel' },
      { name: '内奸', role: 'renegade' },
    ], { mode: '5p' });
    g.players[2].alive = false; g.players[2].revealed = true;
    g.players[3].alive = false; g.players[3].revealed = true;
    const ai = new SGS.AI(g, 4, { speed: 0 });
    const ctx = { card: C('sha', 'spade', 7), color: 'black', nature: 'normal', a: {} };
    const vLord = ai.targetValue(g.players[0], 'sha', ctx);
    const vLoyal = ai.targetValue(g.players[1], 'sha', ctx);
    const pick3 = ai.chooseTargets({ type: 'chooseTargets', player: g.players[4], candidates: [0, 1], min: 1, max: 1, reason: '杀的目标' });
    g.players[1].alive = false;
    const vLord2 = ai.targetValue(g.players[0], 'sha', ctx);
    const pick2 = ai.chooseTargets({ type: 'chooseTargets', player: g.players[4], candidates: [0], min: 1, max: 1, reason: '杀的目标' });
    t('T271', '内奸反贼清空后目标', vLord <= 0 && vLoyal > 0 && pick3.length === 1 && pick3[0] === 1 && vLord2 > 0 && pick2[0] === 0,
      '3人：对主=' + vLord + '，对忠=' + vLoyal + '，目标=' + JSON.stringify(pick3) + '；2人：对主=' + vLord2 + '，目标=' + JSON.stringify(pick2));
  }

  // T272 主公把握不足不攻击疑似忠臣（反贼清空但主忠人数不明）
  {
    const g = game([
      { name: '主公', role: 'lord' }, { name: '未表态', role: 'loyalist' },
      { name: '死反1', role: 'rebel' }, { name: '死反2', role: 'rebel' },
      { name: '内奸', role: 'renegade' },
    ], { mode: '5p' });
    g.players[2].alive = false; g.players[2].revealed = true;
    g.players[3].alive = false; g.players[3].revealed = true;
    const ai = new SGS.AI(g, 0, { speed: 0 });
    const rel = ai.relation(g.players[1]);
    const v = ai.targetValue(g.players[1], 'sha', { card: C('sha', 'spade', 7), color: 'black', nature: 'normal', a: {} });
    t('T272', '主公不误杀疑似忠臣', rel !== 'enemy' && v <= 0,
      '关系=' + rel + '；对疑似忠臣杀价值=' + v);
  }

  // 建一个只有候选、未 draft 的 Game（humanSeat=0），用于换批测试
  function draftGame(opts) {
    const g = new SGS.Game({
      mode: (opts && opts.mode) || '8p',
      seed: (opts && opts.seed) || 20261119,
      humanSeat: 0,
      agents: [],
      packs: opts && opts.packs,
      duelPool: opts && opts.duelPool,
      onUpdate() {},
    });
    g.pause = async () => {};
    g.setup();
    return g;
  }
  const idsOf = (arr) => (arr || []).map((g) => g.id);

  // T273 换一批：数量不变、与其他候选/上一批无交集、20 连换、旧批回池、同 seed 可复现
  // 复核10 U1：身份局 setup 不再给其他人发候选，夹具改为取主公，并只对「固定主公技段之后的随机陪选」
  // 断言换批（固定段按规则保留，不属于被换掉的那一批）。
  {
    const g = draftGame({ mode: '8p', seed: 20261119 });
    const p = g.players.find((x) => x.role === 'lord');
    p.isHuman = true; // 换批只对人类开放；本夹具用主公当作人类玩家
    const fixed = p.lordCandidatesFixed || 0;
    const oldIds = idsOf(p.candidates);
    const otherIds = new Set();
    for (const q of g.players) if (q !== p) for (const x of (q.candidates || [])) otherIds.add(x.id);
    const can1 = g.canSwapCandidates(p);
    const r1 = g.swapCandidates(p);
    const newIds = idsOf(r1.candidates);
    const newEx = newIds.slice(fixed);
    const noOther = newEx.every((id) => !otherIds.has(id));
    const noOld = newEx.every((id) => oldIds.indexOf(id) < 0);
    const unique = new Set(newIds).size === newIds.length;
    const poolHasOld = newEx.every((id) => g.candidatePool().some((x) => x.id === id));
    // pending chooseGeneral 同步
    const fakeReq = { type: 'chooseGeneral', player: p, candidates: p.candidates.slice() };
    g.pendingRequest = fakeReq;
    const rSync = g.swapCandidates(p);
    const reqSync = fakeReq.candidates && idsOf(fakeReq.candidates).join(',') === idsOf(rSync.candidates).join(',');
    g.pendingRequest = null;
    // 连续 20 次：每次都成功，且与上一批/其他候选无交集
    let prev = idsOf(p.candidates);
    let swaps = 0, bad = null;
    for (let i = 0; i < 20; i++) {
      const r = g.swapCandidates(p);
      if (!r.ok) { bad = '第' + (i + 1) + '次失败:' + r.reason; break; }
      const cur = idsOf(r.candidates);
      const curEx = cur.slice(fixed), prevEx = prev.slice(fixed);
      if (cur.length !== prev.length) { bad = '数量变化'; break; }
      if (curEx.some((id) => prevEx.indexOf(id) >= 0)) { bad = '与上一批重叠'; break; }
      if (curEx.some((id) => otherIds.has(id))) { bad = '与其他候选重叠'; break; }
      swaps++;
      prev = cur;
    }
    // 同 seed 两个新局、各 5 次换批，逐次一致
    const ga = draftGame({ mode: '8p', seed: 778899 });
    const gb = draftGame({ mode: '8p', seed: 778899 });
    const lordOf = (gg) => gg.players.find((x) => x.role === 'lord');
    const seq = (gg) => {
      const out = [];
      for (let i = 0; i < 5; i++) out.push(idsOf(gg.swapCandidates(lordOf(gg)).candidates).join(','));
      return out;
    };
    const sa = seq(ga), sb = seq(gb);
    t('T273', '换一批/20连换/旧批回池/同seed可复现',
      can1.ok && r1.ok && newIds.length === oldIds.length && noOther && noOld && unique && poolHasOld && reqSync && swaps === 20 && !bad && sa.join('|') === sb.join('|'),
      'canSwap=' + can1.ok + '；新批=' + newIds.length + '；与其他候选无交集=' + noOther + '；与上一批无交集=' + noOld + '；旧批仍在池=' + poolHasOld +
      '；pending同步=' + reqSync + '；20连换=' + swaps + (bad ? ('（' + bad + '）') : '') + '；同seed序列一致=' + (sa.join('|') === sb.join('|')));
  }

  // T274 不足一批/非人类：标准包 8p 失败且不改状态；AI 不得换
  // 复核7 Z1 后标准包 8p 每人只有 2 张、池里仍有余量，正常是可换的；
  // 这里让其他玩家把剩余池全部占住（测试夹具），构造真正的「没有更多」分支。
  {
    const g = draftGame({ mode: '8p', seed: 20261119, packs: ['标准'] });
    // 复核10 U1：取主公（其他人此时没有候选），再把剩余池全塞给其他玩家制造「没有更多」。
    const p = g.players.find((x) => x.role === 'lord'), before = idsOf(p.candidates);
    p.isHuman = true;
    {
      const mine = new Set(p.candidates.map((x) => x.id));
      const rest = g.candidatePool().filter((x) => !mine.has(x.id));
      for (const q of g.players) if (q !== p) q.candidates = rest.slice();
    }
    const can = g.canSwapCandidates(p);
    const r = g.swapCandidates(p);
    const unchanged = before.join(',') === idsOf(p.candidates).join(',');
    const ai = g.players[1];
    const aiBefore = idsOf(ai.candidates);
    const ra = g.swapCandidates(ai);
    const aiUnchanged = aiBefore.join(',') === idsOf(ai.candidates).join(',');
    t('T274', '候选不足失败/仅人类可换',
      !can.ok && can.reason.indexOf('没有更多') >= 0 && !r.ok && r.reason.indexOf('没有更多') >= 0 && unchanged && !ra.ok && aiUnchanged,
      '标准包8p：can=' + can.ok + '/' + can.reason + ' available=' + can.available + '；swap ok=' + r.ok + ' reason=' + r.reason + ' 状态不变=' + unchanged +
      '；AI：ok=' + ra.ok + ' reason=' + ra.reason + ' 状态不变=' + aiUnchanged);
  }

  // T275 主公 / 1v1 将池
  {
    const g = draftGame({ mode: '8p', seed: 20261119 });
    // 复核10 U1：取真正的主公；固定主公技段按规则保留，只断言随机陪选被换掉。
    const lord = g.players.find((x) => x.role === 'lord');
    lord.isHuman = true; // 换批只对人类开放；本夹具用主公当作人类玩家
    const fixed = lord.lordCandidatesFixed || 0;
    const old = idsOf(lord.candidates);
    const other = new Set();
    for (const q of g.players) if (q !== lord) for (const x of (q.candidates || [])) other.add(x.id);
    const r = g.swapCandidates(lord);
    const okLord = r.ok && r.candidates.length === old.length &&
      r.candidates.slice(fixed).every((x) => old.indexOf(x.id) < 0 && !other.has(x.id)) &&
      r.candidates.slice(0, fixed).every((x) => old.indexOf(x.id) >= 0);
    const g1 = draftGame({ mode: '1v1', seed: 20261119, duelPool: 'classic' });
    const p1 = g1.players[0];
    const old1 = idsOf(p1.candidates);
    const r1 = g1.swapCandidates(p1);
    const poolNames = new Set((D.DUEL_POOL || []));
    const ok1v1 = r1.ok && r1.candidates.length === old1.length && r1.candidates.every((x) => poolNames.has(x.name) && old1.indexOf(x.id) < 0);
    t('T275', '主公/1v1 换批', okLord && ok1v1,
      '主公：ok=' + r.ok + ' 数量=' + r.candidates.length + '；1v1：ok=' + r1.ok + ' 数量=' + r1.candidates.length + ' 均为经典池=' + r1.candidates.every((x) => poolNames.has(x.name)));
  }

  // T276 sourceName 统一来源名称：技能表/卡牌表都能得到中文，且不回显内部 id
  {
    const canon = {
      zhangba: '丈八蛇矛', bagua: '八卦阵', wusheng: '武圣', longdan: '龙胆',
      qingguo: '倾国', guose: '国色', qixi: '奇袭', duanliang: '断粮',
      huoji: '火计', kanpo: '看破', guhuo: '蛊惑', shuangxiong: '双雄',
      luanji: '乱击', hanbing: '寒冰剑', qinglong: '青龙偃月刀',
      guanshi: '贯石斧', qilin: '麒麟弓', cixiong: '雌雄双股剑', gudingdao: '古锭刀',
    };
    // 提示词里给的 4 个长拼音 id 在 CARDS 中不存在，真实内部 id 如下；两者都检查，长 id 至少不能回显。
    const alias = { hanbingjian: 'hanbing', guanshifu: 'guanshi', qilingong: 'qilin', cixiongjian: 'cixiong' };
    const taskIds = ['zhangba', 'bagua', 'wusheng', 'longdan', 'qingguo', 'guose', 'qixi', 'duanliang', 'huoji', 'kanpo',
      'guhuo', 'shuangxiong', 'luanji', 'hanbingjian', 'qinglong', 'guanshifu', 'qilingong', 'cixiongjian', 'gudingdao'];
    const bad = [], echoed = [];
    const warn = console.warn;
    console.warn = () => {};
    try {
      taskIds.forEach((raw) => {
        const key = alias[raw] || raw;
        const got = D.sourceName(key);
        if (!got || got === key || !/[\u4e00-\u9fff]/.test(got)) bad.push(raw + '→' + key + '=' + JSON.stringify(got));
        if (got !== canon[key]) bad.push(key + ' 期望 ' + JSON.stringify(canon[key]) + ' 实得 ' + JSON.stringify(got));
        const echo = D.sourceName(raw);
        if (echo && echo === raw) echoed.push(raw);
      });
    } finally {
      console.warn = warn;
    }
    const aliasNote = Object.keys(alias).map((k) => k + '→' + alias[k]).join('、');
    t('T276', 'sourceName 装备/技能来源均为中文', bad.length === 0 && echoed.length === 0,
      '检查 ' + taskIds.length + ' 个；真实 id 全中文且与卡名一致=' + (bad.length === 0) +
      (bad.length ? '（' + bad.join('；') + '）' : '') +
      '；任务列出的 4 个长拼音 id 数据中不存在，按真实 id 校验：' + aliasNote +
      '；内部 id 回显=' + JSON.stringify(echoed));
  }

  // T277 真实战报文本不含内部拼音（中文来源名允许，拼音 id 不允许）
  {
    const logs = [];
    const collect = (g) => {
      (g.logs || []).forEach((l) => logs.push(l.text));
    };
    // 丈八蛇矛：两张手牌当【杀】
    {
      const g = game([{ name: '典韦', skills: [] }, { name: '甲', skills: [] }]);
      const p = g.players[0];
      p.equips.weapon = C('zhangba', 'spade', 12);
      p.hand = [C('sha', 'spade', 7), C('sha', 'club', 8)];
      const act = g.buildPlayActions(p).find((a) => a.skill === 'zhangba');
      if (act) await g.executeAction(p, Object.assign({}, act, { cards: p.hand.map((c) => c.id), targets: [1] }));
      collect(g);
    }
    // 武圣：红牌当【杀】
    {
      const g = game([{ name: '关羽', skills: ['wusheng'] }, { name: '甲', skills: [] }]);
      const p = g.players[0];
      p.hand = [C('sha', 'heart', 7)];
      const act = g.buildPlayActions(p).find((a) => a.skill === 'wusheng');
      if (act) await g.executeAction(p, Object.assign({}, act, { cards: [p.hand[0].id], targets: [1] }));
      collect(g);
    }
    // 八卦阵：判定为红色视为【闪】
    {
      const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
      const q = g.players[0];
      q.equips.armor = C('bagua', 'spade', 2);
      g.deck = [C('tao', 'heart', 2)];
      g.handler = async (p, req) => (req.type === 'chooseOption' ? 'yes' : null);
      await g.askForShan(q, {});
      collect(g);
    }
    const text = logs.join('\n');
    const py = /(?:zhangba|wusheng|bagua|longdan|qingguo|guose|qixi|duanliang|huoji|kanpo|guhuo|shuangxiong|luanji|hanbing|guanshi|qilin|cixiong|gudingdao)/i;
    const hit = text.match(py);
    const hasCn = /丈八蛇矛/.test(text) && /武圣/.test(text) && /八卦阵/.test(text);
    t('T277', '真实战报不含内部拼音来源', text.length > 0 && hasCn && !hit,
      '日志 ' + logs.length + ' 行，中文来源齐备=' + hasCn + '，拼音命中=' + (hit ? hit[0] : '无') +
      '；样例=' + JSON.stringify(logs.slice(0, 4)));
  }

  // T278 主公选将：候选构成（5p/8p）+ 非身份局候选数不变
  {
    const bad = [];
    const stats = [];
    for (const mode of ['5p', '8p']) {
      for (let seed = 1000; seed < 1005; seed++) {
        const g = new SGS.Game({ mode, seed, humanSeat: -1, onUpdate() {} });
        g.setup();
        const enabled = new Set(g.packs);
        const lordGens = g.availableGenerals().filter((x) => enabled.has(x.pack) && g.hasLordSkill(x));
        const lord = g.players.find((p) => p.role === 'lord');
        if (!lord) { bad.push(mode + '/' + seed + ' 无主公'); continue; }
        const fixed = lord.lordCandidatesFixed;
        const cand = lord.candidates || [];
        const fixedNames = cand.slice(0, fixed).map((x) => x.name);
        const extra = cand.slice(fixed);
        if (cand.length !== lordGens.length + 2) bad.push(mode + '/' + seed + ' 候选数=' + cand.length + ' 期望=' + (lordGens.length + 2));
        if (fixed !== lordGens.length) bad.push(mode + '/' + seed + ' 固定段=' + fixed + ' 期望=' + lordGens.length);
        if (lordGens.some((x) => fixedNames.indexOf(x.name) < 0)) bad.push(mode + '/' + seed + ' 固定段缺主公武将');
        if (extra.length !== 2) bad.push(mode + '/' + seed + ' 随机段=' + extra.length);
        if (extra.some((x) => g.hasLordSkill(x))) bad.push(mode + '/' + seed + ' 随机段含主公武将');
        stats.push(mode + ':' + cand.length + '/' + fixed);
      }
    }
    const counts = [];
    for (const [mode, want] of [['1v1', 4], ['3v3', 3], ['2v2', 3], ['ddz', 3]]) {
      const g = new SGS.Game({ mode, seed: 7, humanSeat: -1, onUpdate() {} });
      g.setup();
      const got = g.players.map((p) => (p.candidates || []).length);
      if (got.some((n) => n !== want)) bad.push(mode + ' 候选数=' + JSON.stringify(got));
      counts.push(mode + ':' + got.join('/'));
    }
    t('T278', '主公候选=全部主公武将+2随机；非身份局不变', bad.length === 0,
      '5p/8p 样本=' + stats.slice(0, 4).join(',') + '…；非身份局=' + counts.join(',') + '；问题=' + JSON.stringify(bad.slice(0, 5)));
  }

  // T279 主公先选、他人候选排除主公已选、主公换批只换随机段
  {
    const bad = [];
    const detail = [];
    for (const mode of ['5p', '8p']) {
      // 换批只对人类开放：单独构造一个人类主公的 setup
      const gs = new SGS.Game({ mode, seed: 1099, humanSeat: -1, onUpdate() {} });
      gs.setup();
      const lordSwap = gs.players.find((p) => p.role === 'lord');
      lordSwap.isHuman = true;
      const fixed = lordSwap.lordCandidatesFixed;
      const before = lordSwap.candidates.map((x) => x.name);
      const st = gs.canSwapCandidates(lordSwap);
      if (!st.ok) bad.push(mode + ' 主公换批不可用：' + st.reason);
      else {
        gs.swapCandidates(lordSwap);
        const after = lordSwap.candidates.map((x) => x.name);
        if (after.length !== before.length) bad.push(mode + ' 换批后数量=' + after.length);
        if (JSON.stringify(after.slice(0, fixed)) !== JSON.stringify(before.slice(0, fixed))) bad.push(mode + ' 固定段被改动');
        detail.push(mode + ' 固定=' + fixed + ' 换批前=' + before.slice(fixed).join('/') + ' 后=' + after.slice(fixed).join('/'));
      }
      // 选将顺序/排除：全 AI 局
      const g = new SGS.Game({ mode, seed: 1100, humanSeat: -1, onUpdate() {} });
      g.setup();
      const order = [];
      const orig = g.initGeneral.bind(g);
      g.initGeneral = function (p, gen) { order.push(p.role); return orig(p, gen); };
      const lord = g.players.find((p) => p.role === 'lord');
      await g.draft();
      if (!g.lordGeneral || !g.lordGeneral.name) bad.push(mode + ' lordGeneral 未设置');
      if (order[0] !== 'lord') bad.push(mode + ' 首位选将=' + order[0]);
      if (g.players.some((p) => !p.general)) bad.push(mode + ' 有人未选将');
      const lordName = g.lordGeneral && g.lordGeneral.name;
      const others = g.players.filter((p) => p !== lord);
      if (others.some((p) => (p.candidates || []).some((x) => x.name === lordName))) bad.push(mode + ' 他人候选含主公已选');
    }
    t('T279', '主公先选/他人排除已选/换批只换随机段', bad.length === 0,
      detail.join('；') + '；问题=' + JSON.stringify(bad.slice(0, 5)));
  }

  // T280 制衡只弃手牌/装备；提交判定区的牌被忽略
  {
    const bad = [];
    for (const skill of ['zhiheng', 'j_zhiheng']) {
      const g = game([{ name: '孙权', skills: [skill] }, { name: '甲', skills: [] }]);
      const p = g.players[0];
      const h1 = C('sha', 'spade', 7), h2 = C('shan', 'heart', 2);
      const eq = C('qinggang', 'spade', 6), jd = C('lebu', 'spade', 3);
      p.hand = [h1, h2];
      p.equips.weapon = eq;
      p.judges = [jd];
      // 预置牌堆，避免摸牌时把刚弃的牌洗回手里影响断言
      g.deck = [C('sha', 'club', 8), C('shan', 'club', 9), C('tao', 'club', 10)];
      const act = (g.buildPlayActions(p) || []).find((a) => a.skill === skill);
      if (!act) { bad.push(skill + ' 无可用动作'); continue; }
      if (!act.anyCards) bad.push(skill + ' 未标记 anyCards');
      await g.executeAction(p, Object.assign({}, act, { cards: [h1.id, eq.id, jd.id] }));
      if (!p.used[skill]) bad.push(skill + ' 未标记已发动');
      if (p.hand.some((c) => c.id === h1.id)) bad.push(skill + ' 手牌未弃');
      if (p.equips.weapon) bad.push(skill + ' 装备未弃');
      if ((p.judges || []).length !== 1 || p.judges[0].id !== jd.id) bad.push(skill + ' 判定区被改动');
      const discarded = (g.discardPile || []).filter((c) => c && [h1.id, eq.id].includes(c.id)).length;
      if (discarded !== 2) bad.push(skill + ' 手牌/装备弃牌数=' + discarded + '（应2）');
      if ((g.discardPile || []).some((c) => c && c.id === jd.id)) bad.push(skill + ' 判定牌被弃置');

      // 只提交判定区的牌：整体被过滤，不发动、不摸牌、判定区不变
      const gOnly = game([{ name: '孙权', skills: [skill] }, { name: '甲', skills: [] }]);
      const pOnly = gOnly.players[0];
      const oh = C('sha', 'diamond', 4), oeq = C('qinggang', 'club', 6), ojd = C('lebu', 'club', 3);
      pOnly.hand = [oh]; pOnly.equips.weapon = oeq; pOnly.judges = [ojd];
      gOnly.deck = [C('sha', 'club', 8), C('shan', 'club', 9)];
      await gOnly.useSkillAction(pOnly, { skill, cards: [ojd.id], targets: [] });
      if (pOnly.used[skill]) bad.push(skill + ' 仅判定牌仍标记已发动');
      if (pOnly.hand.length !== 1 || pOnly.hand[0].id !== oh.id) bad.push(skill + ' 仅判定牌时手牌被改动');
      if (!pOnly.equips.weapon || pOnly.equips.weapon.id !== oeq.id) bad.push(skill + ' 仅判定牌时装备被改动');
      if ((pOnly.judges || []).length !== 1 || pOnly.judges[0].id !== ojd.id) bad.push(skill + ' 仅判定牌时判定区被改动');
      if ((gOnly.discardPile || []).length) bad.push(skill + ' 仅判定牌时弃牌堆=' + gOnly.discardPile.length + '（应0）');

      // 只有判定牌、没有手牌/装备时，不应给出制衡入口
      const gNone = game([{ name: '孙权', skills: [skill] }, { name: '甲', skills: [] }]);
      gNone.players[0].judges = [C('lebu', 'spade', 3)];
      if ((gNone.buildPlayActions(gNone.players[0]) || []).some((a) => a.skill === skill)) bad.push(skill + ' 无手牌/装备仍给出入口');
    }
    // 界制衡：弃光手牌额外摸 1（日志 摸 3）
    const g2 = game([{ name: '孙权', skills: ['j_zhiheng'] }, { name: '甲', skills: [] }]);
    const p2 = g2.players[0];
    p2.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    g2.deck = [C('sha', 'club', 8), C('shan', 'club', 9), C('tao', 'club', 10)];
    const a2 = (g2.buildPlayActions(p2) || []).find((a) => a.skill === 'j_zhiheng');
    await g2.executeAction(p2, Object.assign({}, a2, { cards: p2.hand.map((c) => c.id) }));
    // 战报已统一走 announceSkill（统一入口），技能名按技能表规范化为【制衡】，仍校验额外摸 3 张
    if (!(g2.logs || []).some((l) => l.type === 'skill' && /发动【制衡】.*摸 3 张/.test(l.text || ''))) bad.push('界制衡弃光手牌未额外摸 1');
    t('T280', '制衡只弃手牌/装备，判定牌被拒绝', bad.length === 0,
      bad.length ? JSON.stringify(bad) : '手牌+装备正常弃置；提交判定牌被忽略且不发动；界制衡弃光手牌摸 3');
  }

  // T281 反馈/寒冰剑/猛进/烈刃只取手牌+装备：目标只有判定区有牌时不得询问/取牌
  {
    const bad = [];
    // 反馈、界反馈
    for (const skill of ['fankui', 'j_fankui']) {
      const g = game([{ name: '司马懿', skills: [skill], hp: 4 }, { name: '甲', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      q.judges = [jd];
      let asked = 0;
      g.handler = async (pl, req) => {
        if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) { asked++; return 'yes'; }
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.damage({ source: q, target: p, amount: 1 });
      if (asked) bad.push(skill + ' 判定区 only 仍询问反馈 ' + asked + ' 次');
      if (!q.judges.some((c) => c.id === jd.id)) bad.push(skill + ' 取走了判定牌');
      if (p.hand.length) bad.push(skill + ' 获得了 ' + p.hand.length + ' 张牌');
    }
    // 寒冰剑
    {
      const g = game([{ name: '甲' }, { name: '乙' }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      p.equips.weapon = C('hanbing', 'spade', 2);
      q.judges = [jd];
      let asked = 0;
      g.handler = async (pl, req) => {
        if (req.type === 'chooseOption' && /寒冰剑/.test(req.reason || '')) { asked++; return 'yes'; }
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.resolveSlash(p, { id: 8101, name: 'sha', type: 'basic', suit: 'spade', rank: 7, color: 'black', cards: [] }, [q]);
      if (asked) bad.push('寒冰剑 判定区 only 仍询问 ' + asked + ' 次');
      if (q.hp !== 3) bad.push('寒冰剑 应正常造成伤害，乙hp=' + q.hp + '（应3）');
      if (!q.judges.some((c) => c.id === jd.id)) bad.push('寒冰剑 取走了判定牌');
    }
    // 猛进：乙用手牌【闪】抵消后只剩判定牌
    {
      const g = game([{ name: '庞德', skills: ['mengjin'], hp: 4 }, { name: '乙', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      q.hand = [C('shan', 'diamond', 8)];
      q.judges = [jd];
      let asked = 0;
      g.handler = async (pl, req) => {
        if (req.type === 'response' && req.need === 'shan') return { cardId: req.options[0].cardId };
        if (req.type === 'chooseOption' && /猛进/.test(req.reason || '')) { asked++; return 'yes'; }
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.resolveSlash(p, { id: 8102, name: 'sha', type: 'basic', suit: 'spade', rank: 7, color: 'black', cards: [] }, [q]);
      if (asked) bad.push('猛进 抵消后只剩判定牌仍询问 ' + asked + ' 次');
      if (!q.judges.some((c) => c.id === jd.id)) bad.push('猛进 弃走了判定牌');
      if (q.hand.length) bad.push('猛进 后乙手牌=' + q.hand.length + '（应0，闪已打出）');
    }
    // 烈刃：拼点赢后不得从判定区取牌
    {
      const g = game([{ name: '祝融', skills: ['lieren'], hp: 4 }, { name: '乙', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      p.hand = [C('tao', 'heart', 12)];
      q.hand = [C('sha', 'spade', 3)];
      q.judges = [jd];
      g.handler = async (pl, req) => {
        if (req.type === 'chooseCards') return [req.cards[0].id];
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.resolveSlash(p, { id: 8103, name: 'sha', type: 'basic', suit: 'spade', rank: 9, color: 'black', cards: [] }, [q]);
      if (!q.judges.some((c) => c.id === jd.id)) bad.push('烈刃 拼点赢后从判定区取走了牌');
      if (p.hand.some((c) => c.id === jd.id)) bad.push('烈刃 判定牌进入了祝融手牌');
      if (q.hp !== 3) bad.push('烈刃 乙hp=' + q.hp + '（应3）');
    }
    // 烈刃：目标只有判定牌（无手牌可拼点）时不应询问/取牌
    {
      const g = game([{ name: '祝融', skills: ['lieren'], hp: 4 }, { name: '乙', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      p.hand = [C('tao', 'heart', 12)];
      q.judges = [jd];
      g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'judge' } : null);
      await g.resolveSlash(p, { id: 8104, name: 'sha', type: 'basic', suit: 'spade', rank: 9, color: 'black', cards: [] }, [q]);
      if (g._asks.some((r) => /烈刃/.test(r.reason || ''))) bad.push('烈刃 无手牌仍询问');
      if (!q.judges.some((c) => c.id === jd.id)) bad.push('烈刃 无手牌仍取走判定牌');
    }
    t('T281', '反馈/寒冰剑/猛进/烈刃不取判定区', bad.length === 0,
      bad.length ? JSON.stringify(bad) : '四类技能在目标只剩判定牌时均不询问、不取牌');
  }

  // T282 过河拆桥/顺手牵羊仍可取判定区的牌
  {
    const bad = [];
    for (const gain of [false, true]) {
      const g = game([{ name: '甲' }, { name: '陆逊', skills: ['lianying'], hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      q.judges = [jd];
      g.deck = [C('tao', 'heart', 1), C('tao', 'heart', 2)];
      g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'judge', cardId: jd.id } : null);
      const legal = g.legalTargetsFor(p, gain ? 'shunshou' : 'guohe', null);
      if (!legal.includes(q.seat)) bad.push((gain ? '顺手牵羊' : '过河拆桥') + ' 未把仅判定区有牌的角色列为合法目标');
      const vc = {
        id: 8200 + (gain ? 1 : 0), name: gain ? 'shunshou' : 'guohe', type: 'trick', subtype: null,
        nature: 'normal', suit: 'spade', rank: 3, color: 'black', cards: [],
      };
      await g.resolveDismantle(p, vc, q, gain);
      if (q.judges.some((c) => c.id === jd.id)) bad.push((gain ? '顺手牵羊' : '过河拆桥') + ' 未取走判定牌');
      if (gain && !p.hand.some((c) => c.id === jd.id)) bad.push('顺手牵羊 未获得判定牌');
      if (!gain && !(g.discardPile || []).some((c) => c.id === jd.id)) bad.push('过河拆桥 未弃置判定牌');
      if (g.logs.some((l) => /连营/.test(l.text || ''))) bad.push((gain ? '顺手牵羊' : '过河拆桥') + ' 判定区移牌触发了连营');
    }
    t('T282', '过河拆桥/顺手牵羊可取判定牌', bad.length === 0,
      bad.length ? JSON.stringify(bad) : '仅判定区有牌时仍为合法目标，且可取走判定牌、不触发连营');
  }

  // T283 聚众/除疠/刚烈（界）/挑衅只取手牌+装备：目标只有判定区有牌时不得取判定牌
  {
    const bad = [];
    // 聚众（斗地主农民）：【闪】响应后弃一名角色一张牌，目标只有判定牌时不应询问
    {
      const g = game([{ name: '农民', skills: ['juzhong'] }, { name: '乙', hp: 4 }, { name: '队友', role: 'farmer' }], { mode: 'ddz' });
      const holder = g.players[0], q = g.players[1], user = g.players[2];
      holder.role = 'farmer'; holder.hand = [C('shan', 'heart', 2)];
      q.judges = [C('lebu', 'spade', 3)];
      let asked = 0;
      g.handler = async (pl, req) => {
        if (req.type === 'chooseOption' && /聚众/.test(req.reason || '')) return 'yes';
        if (req.type === 'chooseTargets' && /聚众/.test(req.reason || '')) { asked++; return [1]; }
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.juzhongAfterShan(user);
      if (asked) bad.push('聚众 目标只剩判定牌仍询问选目标');
      if (q.judges.length !== 1) bad.push('聚众 取走了判定牌');
    }
    // 除疠：目标只有判定牌时不应给出技能入口
    {
      const g = game([{ name: '华佗', skills: ['jijiu', 'j_chuli'], hp: 3 }, { name: '乙', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      p.hand = [C('sha', 'spade', 1)];
      q.judges = [C('lebu', 'spade', 3)];
      if ((g.buildPlayActions(p) || []).some((a) => a.skill === 'j_chuli')) bad.push('除疠 目标只剩判定牌仍给出入口');
    }
    // 刚烈（界）：黑色判定后「弃置其一张牌」，伤害来源只有判定牌时不得取走
    {
      const g = game([{ name: '夏侯惇', skills: ['j_ganglie'], hp: 4 }, { name: '甲', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      q.judges = [jd];
      g.deck = [C('tao', 'heart', 1), C('sha', 'spade', 2)]; // 判定为黑色
      g.handler = async (pl, req) => {
        if (req.type === 'chooseOption' && /刚烈/.test(req.reason || '')) return 'yes';
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.damage({ source: q, target: p, amount: 1 });
      if (q.judges.length !== 1) bad.push('刚烈（界）取走了判定牌');
    }
    // 挑衅：目标只有判定牌时不能弃置判定牌
    {
      const g = game([{ name: '姜维', skills: ['tiaoxin'], hp: 4 }, { name: '甲', hp: 4 }]);
      const p = g.players[0], q = g.players[1];
      const jd = C('lebu', 'spade', 3);
      q.judges = [jd];
      g.handler = async (pl, req) => {
        if (req.type === 'chooseCardFrom') {
          const jc = (req.choices || []).find((x) => x.zone === 'judge');
          return jc ? { zone: 'judge', cardId: jc.card.id } : null;
        }
        return null;
      };
      await g.useSkillAction(p, { skill: 'tiaoxin', targets: [1] });
      if (q.judges.length !== 1) bad.push('挑衅 取走了判定牌');
    }
    t('T283', '聚众/除疠/刚烈/挑衅不取判定区', bad.length === 0,
      bad.length ? JSON.stringify(bad) : '目标只剩判定牌时聚众不询问、除疠无入口、界刚烈/挑衅不取判定牌');
  }

  // T284 陆逊【无懈可击】也是失去手牌，应触发【连营】
  {
    const g = game([{ name: '陆逊', skills: ['qianxun', 'lianying'] }, { name: '甲', skills: [] }]);
    const lu = g.players[0];
    const wuxie = C('wuxie', 'spade', 11);
    lu.hand = [wuxie];
    const lebu = C('lebu', 'spade', 6); lebu.type = 'delayed';
    lu.judges = [lebu];
    g.deck = [C('sha', 'spade', 7)];
    let playedWuxie = false;
    g.handler = async (p2, req) => {
      if (req && req.type === 'response' && req.need === 'wuxie') {
        const opt = (req.options || []).find((o) => o.cardId === wuxie.id);
        if (opt) { playedWuxie = true; return { cardId: wuxie.id, as: 'wuxie' }; }
      }
      return null;
    };
    await g.phaseJudge(lu);
    const drewByLianying = (lu.hand || []).length === 1;
    const logHas = (g.logs || []).some((l) => /连营/.test(l.text || ''));
    t('T284', '陆逊无懈后连营', playedWuxie && drewByLianying && logHas,
      '官方：打出无懈即失去手牌，失去最后手牌触发连营摸一张。实际打出=' + playedWuxie +
      '，手牌=' + (lu.hand || []).length + '（应1），战报含连营=' + logHas);
  }

  // T285 激昂（标准孙策，官方 BWIKI 经典版）
  // 「当你使用【决斗】或红色【杀】指定目标后，或成为【决斗】或红色【杀】的目标后，你可以摸一张牌。」
  {
    const mk = (answer) => {
      const gg = game([{ name: '孙权', skills: [] }, { name: '孙策', skills: ['jiang'] }]);
      gg.players[1].hand = [];
      gg.deck = [C('sha', 'spade', 7), C('sha', 'club', 8), C('tao', 'heart', 2), C('shan', 'diamond', 4), C('sha', 'heart', 5), C('sha', 'heart', 6)];
      gg.handler = async (pl, req) => {
        if (req.type === 'chooseOption' && /激昂/.test(req.reason || '')) return answer;
        return null;
      };
      return gg;
    };
    // 1) 成为红色【杀】的目标：可选摸
    const g1 = mk('yes');
    await g1.useVirtualCard(g1.players[0], [C('sha', 'heart', 9)], 'sha', null, [g1.players[1]]);
    const onTarget = g1.players[1].hand.length;
    // 2) 选择不发动：不摸
    const g2 = mk('no');
    await g2.useVirtualCard(g2.players[0], [C('sha', 'heart', 9)], 'sha', null, [g2.players[1]]);
    const onDecline = g2.players[1].hand.length;
    // 3) 自己使用红色【杀】指定目标：可选摸
    const g3 = mk('yes');
    g3.players[1].hand = [C('sha', 'heart', 10)];
    await g3.useVirtualCard(g3.players[1], [g3.players[1].hand[0]], 'sha', null, [g3.players[0]]);
    const onUse = g3.players[1].hand.length;
    // 4) 「打出」红色【杀】（响应南蛮）：不触发
    const g4 = mk('yes');
    const played = C('sha', 'heart', 11);
    g4.players[1].hand = [played];
    g4.commitResponse(g4.players[1], { cardId: played.id, as: 'sha' });
    const onPlayOut = g4.players[1].hand.length;
    t('T285', '激昂：使用/成为目标可摸、打出不摸',
      onTarget === 1 && onDecline === 0 && onUse === 1 && onPlayOut === 0,
      '成为目标摸=' + onTarget + '（应1），放弃=' + onDecline + '（应0），使用红杀摸=' + onUse + '（应1），打出=' + onPlayOut + '（应0）');
  }

  // T285b 激昂：青龙偃月刀追加的红色【杀】也属于「使用」
  {
    const g = game([{ name: '孙权', skills: [] }, { name: '孙策', skills: ['jiang'] }]);
    const sun = g.players[1], quan = g.players[0];
    const sha1 = C('sha', 'heart', 7), sha2 = C('sha', 'heart', 8);
    sun.hand = [sha1, sha2];
    sun.equips.weapon = Object.assign(C('qinglong', 'spade', 5), { type: 'equip', subtype: 'weapon', range: 3 });
    quan.hand = [C('shan', 'diamond', 6)];
    g.deck = [C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4)];
    const shan = quan.hand[0];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseOption' && /激昂/.test(req.reason || '')) return 'yes';
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      return null;
    };
    const before = sun.hand.length;
    await g.useVirtualCard(sun, [sha1], 'sha', null, [quan]);
    // 使用红杀 + 青龙追加红杀各触发一次激昂：净手牌 = 2（用掉 2 张杀、摸 2 张）
    const drew = (sun.hand.length - (before - 2));
    t('T285b', '激昂覆盖青龙追加红杀', drew === 2,
      '激昂摸牌次数=' + drew + '（应2：首次使用 + 青龙追加）');
  }

  // T286 枭姬：手牌里打出装备牌不算「失去装备」
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji'] }, { name: 'B', skills: [] }]);
    const bagua = C('bagua', 'spade', 2);
    g.players[0].hand = [bagua];
    await g.useVirtualCard(g.players[0], [bagua], 'bagua', null, []);
    t('T286', '枭姬不因手牌出装备触发', g.players[0].hand.length === 0,
      '官方：失去装备区里的牌才摸 2。实际手牌=' + g.players[0].hand.length + '（应0）');
  }

  // T287 连营：最后一张是「装备牌型」的手牌，失去后仍应摸牌
  {
    const g = game([{ name: '陆逊', skills: ['lianying'] }, { name: 'B', skills: [] }]);
    const bagua = C('bagua', 'spade', 2);
    const p = g.players[0];
    p.hand = [bagua];
    g.deck = [C('sha', 'spade', 7)];
    p.hand = p.hand.filter((c) => c !== bagua);
    g.toDiscard([bagua]);
    g.afterLoseCards(p, [bagua], true);
    t('T287', '连营覆盖装备牌型手牌', p.hand.length === 1,
      '官方：失去最后一张手牌即摸。实际手牌=' + p.hand.length + '（应1）');
  }

  // T288 拼点弃牌也应触发连营
  {
    const g = game([{ name: '陆逊', skills: ['lianying'] }, { name: 'B', skills: [] }]);
    g.players[0].hand = [C('sha', 'spade', 5)];
    g.players[1].hand = [C('sha', 'heart', 3)];
    g.deck = [C('tao', 'heart', 1)];
    g.handler = async (p2, req) => (req && req.type === 'chooseCards' ? req.cards.slice(0, 1) : null);
    await g.pindian(g.players[0], g.players[1], '天义');
    t('T288', '拼点失去手牌触发连营', g.players[0].hand.length === 1,
      '官方：拼点牌置入弃牌堆属于失去手牌。实际手牌=' + g.players[0].hand.length + '（应1）');
  }

  // T289 白银狮子：只有从装备区失去才回血；手牌打出不回
  {
    const g = game([{ name: '甲', skills: [] }, { name: 'B', skills: [] }]);
    const p = g.players[0];
    p.maxHp = 4; p.hp = 3;
    const baiyin = C('baiyinshizi', 'club', 2);
    p.hand = [baiyin];
    await g.useVirtualCard(p, [baiyin], 'baiyinshizi', null, []);
    const hpAfterHand = p.hp;
    const g2 = game([{ name: '甲', skills: [] }, { name: 'B', skills: [] }]);
    const p2 = g2.players[0];
    p2.maxHp = 4; p2.hp = 3;
    const b2 = C('baiyinshizi', 'club', 2);
    p2.equips.armor = b2;
    p2.equips.armor = null;
    await g2.afterLoseCards(p2, [b2], false, false, true);
    t('T289', '白银狮子只在装备区失去时回血', hpAfterHand === 3 && p2.hp === 4,
      '官方：失去装备区里的白银狮子回 1。实际手牌打出后 hp=' + hpAfterHand + '（应3），装备区失去后 hp=' + p2.hp + '（应4）');
  }

  // T290 装备区牌被转化使用（奇袭）：失去装备要触发枭姬
  {
    const g = game([{ name: '孙尚香', skills: ['xiaoji'] }, { name: 'B', skills: [] }]);
    const p = g.players[0];
    const qinggang = C('qinggang', 'spade', 6);
    p.equips.weapon = qinggang;
    g.deck = [C('sha', 'spade', 7), C('sha', 'club', 8)];
    await g.useVirtualCard(p, [qinggang], 'guohe', 'xiaoji', [g.players[1].seat]);
    t('T290', '转化使用装备区牌触发枭姬', p.hand.length >= 2,
      '官方：装备区的牌离手即失去装备，枭姬摸 2。实际手牌=' + p.hand.length + '（应≥2）');
  }

  // T291 鬼道替换判定牌只入弃牌堆一次（牌数守恒）
  {
    const g = game([{ name: '张角', skills: ['guidao'] }, { name: '甲', skills: [] }]);
    const black = C('sha', 'spade', 7);
    g.players[0].hand = [black];
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (p, req) => (req && req.need === 'guidao' ? { cardId: black.id } : null);
    await g.judge(g.players[1], '测试');
    const dup = g.discardPile.filter((c) => c.id === black.id).length;
    t('T291', '鬼道替换牌只弃一次', dup === 1, '官方/守恒：同一张实体牌只能进弃牌堆一次。实际=' + dup + '（应1）');
  }

  // T292 集智：使用【无懈可击】也是使用普通锦囊
  {
    const g = game([{ name: '黄月英', skills: ['jizhi'] }, { name: '甲', skills: [] }]);
    const wx = C('wuxie', 'spade', 2);
    g.players[0].hand = [wx];
    g.deck = [C('sha', 'club', 7), C('sha', 'club', 8)];
    g.handler = async (p, req) => (req && req.need === 'wuxie' ? { cardId: wx.id } : null);
    await g.isNullified(C('guohe', 'spade', 3), g.players[1], g.players[0]);
    t('T292', '集智在无懈路径触发', g.players[0].hand.length === 1,
      '官方：使用普通锦囊摸一张，无懈是普通锦囊。实际手牌=' + g.players[0].hand.length + '（应1）');
  }

  // T293 流离（成为目标时）先于铁骑（指定目标后）：铁骑只对转移后的目标询问一次，不发动则新目标可以【闪】
  {
    const g = game([{ name: '马超', skills: ['tieji'] }, { name: '大乔', skills: ['liuli'] }, { name: '丙', skills: [] }]);
    const sha = C('sha', 'spade', 7), cost = C('shan', 'diamond', 2), s3 = C('shan', 'club', 9);
    g.players[0].hand = [sha]; g.players[1].hand = [cost]; g.players[2].hand = [s3];
    g.deck = [C('tao', 'heart', 5)];
    let askedNew = false, order = '';
    g.handler = async (who, req) => {
      if (req && req.type === 'chooseOption' && /流离/.test(req.reason || '')) { order += '流离'; return 'yes'; }
      if (req && req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) { order += '铁骑'; return 'no'; }
      if (req && req.type === 'chooseCards' && /流离/.test(req.reason || '')) return [cost];
      if (req && req.type === 'chooseTargets' && /流离/.test(req.reason || '')) return [2];
      if (req && req.need === 'shan') {
        if (who && who.seat === 2) { askedNew = true; return { cardId: s3.id }; }
        return null;
      }
      return null;
    };
    await g.resolveSlash(g.players[0], { id: sha.id, name: 'sha', type: 'basic', nature: 'normal', suit: 'spade', rank: 7, color: 'black', cards: [sha] }, [g.players[1]]);
    t('T293', '流离先于铁骑，铁骑只问最终目标', order === '流离铁骑' && askedNew && g.players[2].hp === 4,
      '询问顺序=' + order + '（应流离铁骑），新目标被问闪=' + askedNew + '，hp=' + g.players[2].hp + '（应4）');
  }

  // T294 界陆逊【谦逊】扣置手牌＝失去手牌，应触发【连营】
  {
    const g = game([{ name: '陆逊', skills: ['j_qianxun', 'lianying'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    g.deck = [C('tao', 'club', 9)];
    g.handler = async () => 'yes';
    await g.qianxunExile(p);
    t('T294', '谦逊扣置手牌触发连营', p.hand.length === 1 && p.marks.exile.length === 2,
      '官方（界谦逊）：扣置于武将牌上属于失去手牌，连营摸 1。实际手牌=' + p.hand.length + '（应1），扣置=' + p.marks.exile.length + '（应2）');
  }

  // T295 断粮（3.7.4 官方版：list6.sgs → cha_spell/GameSpells/spell[] a=380 c=断粮 o）：
  // 距离 1 照常；「你对手牌数不小于你的角色使用【兵粮寸断】无距离限制」，与目标距离无关。
  // 旧「距离上限为 2」口径已删除。8 人局全部用真实 distance() 计算，不 mock。
  {
    const specs = [{ name: '徐晃', skills: ['duanliang'] }];
    for (const nm of ['甲', '乙', '丙', '丁', '戊', '己', '庚']) specs.push({ name: nm, skills: [] });
    const g = game(specs);
    const p = g.players[0];
    // 8 人局 0 号位（无装备、全存活）：1/7 距离1，2/6 距离2，3/5 距离3，4 距离4
    const s1 = g.players[1], s2 = g.players[2], s3 = g.players[3], s4 = g.players[4];
    p.hand = [C('shan', 'heart', 2), C('sha', 'club', 7)]; // 徐晃 2 张
    s1.hand = []; // 距离1，手牌0
    s2.hand = [C('tao', 'heart', 3)]; // 距离2，手牌1 < 徐晃2
    s3.hand = [C('shan', 'club', 4), C('sha', 'spade', 5)]; // 距离3，手牌2 >= 徐晃2
    s4.hand = [C('tao', 'heart', 6), C('tao', 'heart', 7), C('shan', 'diamond', 8)]; // 距离4，手牌3 >= 徐晃2
    const seats = g.legalTargetsFor(p, 'bingliang', 'duanliang', [C('sha', 'spade', 10)]); // 黑色非锦囊
    const d1 = g.distance(p, s1), d2 = g.distance(p, s2), d3 = g.distance(p, s3), d4 = g.distance(p, s4);
    const farOk = d3 >= 3 && d4 >= 3; // 前置：真实距离确实≥3，保证不是空跑
    const a1 = farOk && seats.includes(s3.seat) && seats.includes(s4.seat);
    const a2 = d2 >= 2 && s2.hand.length < p.hand.length && !seats.includes(s2.seat);
    const a3 = d1 === 1 && seats.includes(s1.seat);
    const desc = '实算距离/手牌：甲' + d1 + '/' + s1.hand.length + '、乙' + d2 + '/' + s2.hand.length
      + '、丙' + d3 + '/' + s3.hand.length + '、丁' + d4 + '/' + s4.hand.length
      + '；徐晃手牌=' + p.hand.length + '；可选=' + JSON.stringify(seats);
    t('T295', '断粮距离≥3且手牌≥徐晃可选（3.7.4 a=380）', a1, desc + '（应含距离3/4的丙、丁）');
    t('T295b', '断粮距离≥2且手牌<徐晃不可选', a2, desc + '（应不含乙）');
    t('T295c', '断粮距离1照常可选', a3, desc + '（应含甲）');
  }

  // T296 闪电被无懈抵消：不造成伤害，且闪电传给下家（不能直接弃置）
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const a = g.players[0];
    const sd = Object.assign(C('shandian', 'spade', 1), { type: 'delayed' });
    a.judges = [sd];
    g.players[1].hand = [C('wuxie', 'club', 3)];
    g.deck = [C('sha', 'heart', 5)];
    let played = false;
    g.askWuxie = async (q, card, target, negated) => {
      if (!played && q.seat === 1) { const c = q.hand.find((x) => x.name === 'wuxie'); played = true; return { cardId: c.id, cards: [c.id] }; }
      return null;
    };
    await g.phaseJudge(a);
    const moved = g.players[1].judges.some((c) => c.name === 'shandian');
    t('T296', '无懈抵消闪电后传给下家', a.judges.length === 0 && moved && a.hp === 4,
      '甲判定区=' + a.judges.length + '（应0），乙判定区含闪电=' + moved + '（应true），甲hp=' + a.hp + '（应4）');
  }

  // T297 无懈被反无懈：闪电判定生效，3 点雷电伤害，闪电弃置
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const a = g.players[0];
    const sd = Object.assign(C('shandian', 'spade', 8), { type: 'delayed' });
    a.judges = [sd];
    g.players[1].hand = [C('wuxie', 'club', 3)];
    g.players[2].hand = [C('wuxie', 'diamond', 4)];
    g.judge = async () => ({ card: C('sha', 'spade', 9) });
    let n = 0;
    g.askWuxie = async (q, card, target, negated) => {
      if (n === 0 && q.seat === 1) { n++; return { cardId: q.hand[0].id, cards: [q.hand[0].id] }; }
      if (n === 1 && q.seat === 2) { n++; return { cardId: q.hand[0].id, cards: [q.hand[0].id] }; }
      return null;
    };
    await g.phaseJudge(a);
    t('T297', '无懈被反无懈后闪电判定生效', a.hp === 1, '甲 hp=' + a.hp + '（4-3=1），判定区=' + a.judges.length);
  }

  // T298 界铁骑：可以拒绝弃同花色牌，不弃则不能使用【闪】
  {
    const g = game([{ name: '界马超', skills: ['mashu', 'j_tieji'] }, { name: '甲', skills: [] }]);
    const ma = g.players[0], tgt = g.players[1];
    const sha = C('sha', 'spade', 7);
    const shan = C('shan', 'heart', 2);
    const spade = C('sha', 'spade', 6);
    ma.hand = [sha]; tgt.hand = [shan, spade];
    g.judge = async () => ({ card: C('sha', 'spade', 9) });
    let asked = false;
    g.handler = async (seat, req) => {
      if (req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /铁骑/.test(req.reason || '')) { asked = true; return []; } // 拒绝弃牌
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      return null;
    };
    await g.useVirtualCard(ma, [sha], 'sha', null, [tgt]);
    t('T298', '界铁骑可拒绝弃同花色牌', asked && tgt.hand.some((c) => c.id === spade.id) && tgt.hp === 3,
      '询问=' + asked + '（应true，说明给了选项），黑桃仍在手=' + tgt.hand.some((c) => c.id === spade.id) + '（应true），甲hp=' + tgt.hp + '（应3，未闪避）');
  }

  // T299 界铁骑：弃置同花色牌后可以使用【闪】
  {
    const g = game([{ name: '界马超', skills: ['mashu', 'j_tieji'] }, { name: '甲', skills: [] }]);
    const ma = g.players[0], tgt = g.players[1];
    const sha = C('sha', 'spade', 7);
    const shan = C('shan', 'heart', 2);
    const spade = C('sha', 'spade', 6);
    ma.hand = [sha]; tgt.hand = [shan, spade];
    g.judge = async () => ({ card: C('sha', 'spade', 9) });
    g.handler = async (seat, req) => {
      if (req.type === 'chooseOption' && /铁骑/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards' && /铁骑/.test(req.reason || '')) return [spade.id];
      if (req.type === 'response' && req.need === 'shan') return { cardId: shan.id, as: 'shan' };
      return null;
    };
    await g.useVirtualCard(ma, [sha], 'sha', null, [tgt]);
    t('T299', '界铁骑弃同花色牌后可闪', !tgt.hand.some((c) => c.id === spade.id) && tgt.hp === 4,
      '黑桃已弃=' + !tgt.hand.some((c) => c.id === spade.id) + '（应true），甲hp=' + tgt.hp + '（应4，闪避成功）');
  }

  // T300 1v1 经典池不得混入神将/变体同名将（按名字过滤的老问题）
  {
    let bad = [];
    for (let seed = 1; seed <= 8; seed++) {
      const g = new (require('../js/game.js') && SGS.Game)({ mode: '1v1', seed, humanSeat: -1, agents: [], paceFactor: 0, mulligan: false, packs: ['标准', '风', '火', '林', '山', '神'], extras: true, duelPool: 'classic', onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      g.players.forEach((q) => (q.candidates || []).forEach((c) => {
        if (c.pack === '神' || c.variant) bad.push(c.name + '(' + c.pack + ')');
      }));
    }
    t('T300', '1v1 经典池不含神将/变体', bad.length === 0, '混入=' + JSON.stringify(bad.slice(0, 6)));
  }

  // T301 克己：未出杀自动跳过弃牌；出过杀才正常弃牌
  {
    const mk = (skill, slashCount, hand) => {
      const g = game([{ name: '吕蒙', skills: [skill] }, { name: '甲', skills: [] }]);
      const p = g.players[0];
      p.hp = 3; p.maxHp = 3; p.slashCount = slashCount;
      p.hand = hand.map((i) => C('sha', 'club', 2 + i));
      g.handler = async (seat, req) => (req.type === 'chooseCards' ? req.cards.slice(0, req.min || 0).map((c) => c.id) : null);
      return { g, p };
    };
    const a = mk('keji', 0, [1, 2, 3, 4, 5]);
    await a.g.phaseDiscard(a.p);
    const skip = a.p.hand.length === 5;
    const b = mk('keji', 1, [1, 2, 3, 4, 5]);
    await b.g.phaseDiscard(b.p);
    const discard = b.p.hand.length === 3;
    t('T301', '克己满足条件自动跳过、不弹窗', skip && discard,
      '未出杀手牌=' + a.p.hand.length + '（应5，自动跳过），出过杀手牌=' + b.p.hand.length + '（应3，正常弃牌）');
  }

  // T303 乐不思蜀被无懈抵消：弃置且不跳过出牌阶段
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const a = g.players[0];
    const lebu = Object.assign(C('lebu', 'spade', 6), { type: 'delayed' });
    a.judges = [lebu];
    g.players[1].hand = [C('wuxie', 'club', 3)];
    g.deck = [C('sha', 'heart', 5)];
    let played = false;
    g.askWuxie = async (q, card, target, negated) => {
      if (!played && q.seat === 1) { played = true; return { cardId: q.hand[0].id, cards: [q.hand[0].id] }; }
      return null;
    };
    await g.phaseJudge(a);
    t('T303', '乐被无懈后弃置且不跳过出牌', a.judges.length === 0 && !a.skip.play,
      '判定区=' + a.judges.length + '（应0），跳过出牌=' + !!a.skip.play + '（应false）');
  }

  // T305 3v3 独立池不含神将
  {
    let gods = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const g = new SGS.Game({ mode: '3v3', seed, humanSeat: -1, packs: ['标准', '神'], extras: true, onUpdate() {} });
      g.pause = async () => {};
      g.setup();
      g.players.forEach((q) => (q.candidates || []).forEach((c) => { if (c.pack === '神') gods++; }));
    }
    t('T305', '3v3 独立池不含神将', gods === 0, '混入神将数=' + gods);
  }

  // T306 aliveOrder 不再重复起点
  {
    const g = game([{ name: 'P0', skills: [] }, { name: 'P1', skills: [] }, { name: 'P2', skills: [] }, { name: 'P3', skills: [] }, { name: 'P4', skills: [] }]);
    const a = g.aliveOrder(2, true).map((p) => p.seat);
    const b = g.aliveOrder(2, false).map((p) => p.seat);
    t('T306', 'aliveOrder 不重复起点', JSON.stringify(a) === '[2,3,4,0,1]' && JSON.stringify(b) === '[3,4,0,1]',
      'includeStart=' + JSON.stringify(a) + '（应[2,3,4,0,1]），exclude=' + JSON.stringify(b) + '（应[3,4,0,1]）');
  }

  // T307 五谷丰登：从使用者开始按座位顺序选，且人类选中的牌会被正确获得
  {
    const g = game([{ name: 'P0', skills: [] }, { name: 'P1', skills: [] }, { name: 'P2', skills: [] }, { name: 'P3', skills: [] }, { name: 'P4', skills: [] }]);
    const order = [];
    let pickerId = null;
    g.deck = [C('sha', 'spade', 7), C('shan', 'heart', 2), C('tao', 'club', 9), C('wuzhong', 'diamond', 4), C('juedou', 'club', 5)];
    g.askWuxie = async () => null;
    g.handler = async (p, req) => {
      if (req.type === 'pickFrom') {
        order.push(p.seat);
        const c = p.seat === 2 ? req.cards[1] : req.cards[0];
        if (p.seat === 2) pickerId = c.id;
        return c.id;
      }
      return null;
    };
    const vc = { name: 'wugu', type: 'trick', id: -2 };
    await g.resolveWugu(g.players[2], vc, g.players.slice());
    const p2 = g.players[2];
    const gotSecond = p2.hand.length === 1 && p2.hand[0].id === pickerId;
    t('T307', '五谷从使用者起顺序取牌且选中生效', JSON.stringify(order) === '[2,3,4,0,1]' && gotSecond,
      '询问顺序=' + JSON.stringify(order) + '（应[2,3,4,0,1]），P2 选中第二张=' + gotSecond);
  }

  // T308 借刀杀人：被杀者不能是持武器者本人
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const a = g.players[0], b = g.players[1];
    b.equips.weapon = Object.assign(C('qinggang', 'spade', 6), { type: 'equip', subtype: 'weapon' });
    const legal = g.legalSecondTargetsFor(a, 'jiedao', b.seat);
    const vc = { name: 'jiedao', type: 'trick', id: -3 };
    const hpBefore = b.hp;
    await g.resolveCollateral(a, vc, [b, b]);
    t('T308', '借刀不能令持刀者杀自己', legal.indexOf(b.seat) < 0 && b.hp === hpBefore && !b.alive === false,
      '合法第二目标=' + JSON.stringify(legal) + '（不应含' + b.seat + '），乙hp=' + b.hp + '（应' + hpBefore + '不变）');
  }

  // T309 借刀：使用者空城无手牌时第二目标为空（界面不能回退成持刀者本人）
  {
    const g = game([{ name: '甲', skills: ['kongcheng'] }, { name: '乙', skills: [] }]);
    const a = g.players[0], b = g.players[1];
    a.hand = [];
    b.equips.weapon = Object.assign(C('qinggang', 'spade', 6), { type: 'equip', subtype: 'weapon' });
    const legal = g.legalSecondTargetsFor(a, 'jiedao', b.seat);
    t('T309', '借刀第二目标为空时不回退到持刀者', legal.length === 0,
      '合法第二目标=' + JSON.stringify(legal) + '（应空数组）');
  }

  // T310 无懈可击：自己使用的牌不询问自己；但别人无懈后可反无懈
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const p0 = g.players[0];
    const asked1 = [];
    g.askWuxie = async (q) => { asked1.push(q.seat); return null; };
    const r1 = await g.isNullified({ name: 'wuzhong', type: 'trick' }, p0, p0);
    const noSelf = asked1.indexOf(0) < 0;
    const asked2 = [];
    let playedBy1 = false;
    g.askWuxie = async (q, card, target, negated) => {
      asked2.push({ seat: q.seat, negated: !!negated });
      if (!playedBy1 && q.seat === 1) { playedBy1 = true; return { cardId: q.hand[0].id, cards: [q.hand[0].id] }; }
      return null;
    };
    g.players[1].hand = [C('wuxie', 'club', 3)];
    const r2 = await g.isNullified({ name: 'wuzhong', type: 'trick' }, p0, p0);
    const counterAskedSelf = asked2.some((x) => x.seat === 0 && x.negated);
    t('T310', '无懈不询问自己的牌、反无懈仍可响应', r1 === false && noSelf && r2 === true && counterAskedSelf,
      '首轮询问=' + JSON.stringify(asked1) + '（不含0），反无懈阶段询问自己=' + counterAskedSelf + '，最终抵消=' + r2);
  }

  // T312 无懈可击：多目标锦囊可替队友那一份出无懈；自己那一份不问自己
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }, { name: '丙', skills: [] }]);
    const p0 = g.players[0];
    let asked = [];
    g.askWuxie = async (q) => { asked.push(q.seat); return null; };
    const vc = { name: 'wanjian', type: 'trick', id: -5, color: 'red' };
    await g.isNullified(vc, g.players[1], p0); // 结算到队友（非使用者）的那一份
    const askOnOther = asked.indexOf(0) >= 0;
    asked = [];
    await g.isNullified(vc, p0, p0); // 结算到自己那一份
    const skipOnSelf = asked.indexOf(0) < 0;
    t('T312', '无懈：多目标锦囊可替队友出、自己那份不问', askOnOther && skipOnSelf,
      '结算队友时询问出牌人=' + askOnOther + '（应true），结算自己时跳过=' + skipOnSelf + '（应true）');
  }

  // T311 南蛮/万箭从使用者开始按座位顺序结算
  {
    const g = game([{ name: 'P0', skills: [] }, { name: 'P1', skills: [] }, { name: 'P2', skills: [] }, { name: 'P3', skills: [] }, { name: 'P4', skills: [] }]);
    const order = [];
    g.askForSha = async (q) => { order.push(q.seat); return null; };
    g.damage = async () => {};
    await g.resolveAOE(g.players[2], { name: 'nanman', type: 'trick', id: -4, color: 'black' }, g.alivePlayers.filter((q) => q.seat !== 2), 'sha', 1);
    t('T311', '南蛮从使用者起顺序结算', JSON.stringify(order) === '[3,4,0,1]',
      '询问顺序=' + JSON.stringify(order) + '（应[3,4,0,1]）');
  }

  // T313 火计：红色延时锦囊也可当【火攻】（官方规则集：一张红色手牌）
  {
    const g = game([{ name: '卧龙诸葛亮', skills: ['bazhen', 'huoji', 'kanpo'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const redLebu = g.makeCard('lebu', 'heart', 6, 9101);
    p.hand = [redLebu]; g.players[1].hand = [C('sha', 'club', 3)]; // 最后一张手牌不能对自己用【火攻】
    const acts = g.buildPlayActions(p);
    const ok = acts.some((a) => a && a.as === 'huogong' && (a.subcards || []).indexOf(redLebu.id) >= 0);
    t('T313', '火计可用红色延时锦囊', ok, '红色【乐不思蜀】可当火攻=' + ok);
  }

  // T314 制霸：已觉醒的孙策可以拒绝拼点
  {
    const g = game([{ name: '甘宁', skills: ['zhiba'] }, { name: '孙策', skills: ['jiang', 'hunzi', 'zhiba'], role: 'lord' }]);
    g.lordSeat = 1;
    const user = g.players[0], lord = g.players[1];
    lord.once.hunzi = true;
    const c1 = g.makeCard('sha', 'spade', 3, 9201);
    user.hand = [c1];
    lord.hand = [g.makeCard('shan', 'heart', 3, 9202)]; // 拼点双方都要有手牌，否则没有入口
    let pindianAsked = 0, refused = false;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /制霸/.test(req.reason || '')) { refused = true; return 'yes'; }
      if (req.type === 'chooseCards') { pindianAsked++; return req.cards && req.cards[0] ? [req.cards[0].id] : []; }
      return null;
    };
    await g.useSkillAction(user, { kind: 'skill', skill: 'zhiba', cards: [c1.id], targets: [] });
    t('T314', '制霸：觉醒后可拒绝拼点', refused && pindianAsked === 0,
      '出现拒绝询问=' + refused + '，拼点选牌=' + pindianAsked + '（应0）');
  }

  // T315 琴音：可以选择不发动
  {
    const g = game([{ name: '神周瑜', skills: ['shen_qinyin', 'shen_yeyan'] }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hp = 3;
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /琴音/.test(req.reason || '') ? 'no' : null);
    await g.afterLoseCards(p, [g.makeCard('sha', 'spade', 3, 9301), g.makeCard('sha', 'club', 4, 9302)], true);
    t('T315', '琴音有不发动入口', p.hp === 3, '选择不发动后 hp=' + p.hp + '（应3）');
  }

  // T318 神将当主公：体力上限 +1
  {
    const g = game([{ name: '甲', skills: [], role: 'lord' }]);
    const god = D.GENERALS.find((x) => x.id === 201);
    g.initGeneral(g.players[0], god);
    t('T318', '神将主公体力上限 +1', g.players[0].maxHp === god.hp + 1,
      '神关羽主公 maxHp=' + g.players[0].maxHp + '（应' + (god.hp + 1) + '）');
  }

  // T320 火攻：可以对有手牌的自己使用（官方规则集：一名有手牌的角色）
  {
    const g = game([{ name: '卧龙诸葛亮', skills: ['huoji'], hp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const hg = g.makeCard('huogong', 'club', 5, 9601);
    p.hand = [hg, g.makeCard('sha', 'club', 6, 9602)];
    const legal = g.legalTargetsFor(p, 'huogong', null, [hg]);
    t('T320', '火攻可对自己使用', legal.indexOf(p.seat) >= 0, '合法目标=' + JSON.stringify(legal) + '（应含' + p.seat + '）');
  }

  // T321 直谏：目标同栏已有装备时不可替换
  {
    const mk = (occupied) => {
      const g = game([{ name: '孙乾', skills: ['zhijian'] }, { name: '甲', skills: [] }]);
      const p = g.players[0], q = g.players[1];
      const eq = g.makeCard('bagua', 'spade', 2, 9701);
      p.hand = [eq];
      q.equips.armor = occupied ? g.makeCard('renwang', 'club', 2, 9702) : null;
      g.handler = async (pl, req) => {
        if (req.type === 'chooseTargets') return [q.seat];
        if (req.type === 'chooseCards') return [eq.id];
        return null;
      };
      return { g, p, q, eq };
    };
    const a = mk(true);
    await a.g.useSkillAction(a.p, { kind: 'skill', skill: 'zhijian', cards: [a.eq.id], targets: [a.q.seat] });
    const blocked = a.p.hand.some((c) => c.id === a.eq.id) && a.q.equips.armor.name === 'renwang';
    const b = mk(false);
    await b.g.useSkillAction(b.p, { kind: 'skill', skill: 'zhijian', cards: [b.eq.id], targets: [b.q.seat] });
    const placed = !b.p.hand.some((c) => c.id === b.eq.id) && b.q.equips.armor && b.q.equips.armor.name === 'bagua';
    t('T321', '直谏不可替换原装备', blocked && placed,
      '已有装备时被阻止=' + blocked + '，空栏可置入=' + placed);
  }

  // 汇总（SKIP 不计入失败，单独统计）
  // T322 化身：限定技/觉醒技/主公技不可声明；性别势力随化身
  {
    const g = game([{ name: '左慈', skills: ['huashen'], hp: 3 }, { name: '甲', skills: [] }]);
    const p = g.players[0];
    const ids = g.huashenSkillIds({ general: { skills: ['niepan', 'jijiang', 'zaoxian', 'wusheng', 'jizhi'] } });
    t('T322', '化身排除限定/觉醒/主公技', ids.length === 2 && ids.includes('wusheng') && ids.includes('jizhi'),
      '可声明=' + JSON.stringify(ids) + '（应仅 wusheng/jizhi）');
  }

  // T323 巨象：其他角色使用的南蛮结算后置入弃牌堆时获得
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '祝融', skills: ['juxiang', 'huoshou'], hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0], r = g.players[1];
    const nm = g.makeCard('nanman', 'spade', 7, 991001);
    p.hand = [nm];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'sha' ? null : null);
    await g.useVirtualCard(p, [nm], 'nanman', null, []);
    t('T323', '巨象：获得结算后的南蛮', r.hand.some((c) => c.name === 'nanman') || g.discardPile.some((c) => c.name === 'nanman') === false,
      '祝融手牌=' + r.hand.map((c) => c.name).join(',') + '，弃牌堆南蛮=' + g.discardPile.filter((c) => c.name === 'nanman').length);
  }

  /* ================= 技能语音矩阵（1.1.0 复核4） =================
   * 目标：所有「发动【X】」播报都走 Game.announceSkill，同一次发动恰好 1 条 skill 战报，
   * 发动者正确；转化出牌的 recent use 事件带 skill，供 UI 抑制卡牌语音。
   * 覆盖路径：无懈 / 使用转化 / 打出响应 / 求桃 / 主动技 / 被动触发 / 延时锦囊转化。
   * 每个用例都用真正拥有该技能的武将（realGeneralById），不注入别人的技能。
   */
  // V1 看破当无懈（卧龙诸葛亮，无懈路径）
  {
    const gid = D.GENERALS.find((x) => x.skills && x.skills.includes('kanpo')).id;
    const g = voiceGame([{ gid }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    g.deck = [C('tao', 'club', 2)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'wuxie')
      ? (req.options || []).find((o) => o.skill === 'kanpo') : null;
    await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, p, q);
    checkVoice('V1', g, '看破', p, '看破当无懈');
    const rec = lastUseRecent(g, 'wuxie');
    t('V1r', '看破：无懈 recent 带 skill', !!(rec && rec.skill === 'kanpo'), 'recent.skill=' + (rec && rec.skill));
  }

  // V2 武圣当杀（界关羽，使用转化路径 + 变体语音映射）
  {
    const g = voiceGame([{ gid: 300 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const red = C('tao', 'heart', 8);
    p.hand = [red];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async () => null;
    await g.useVirtualCard(p, [red], 'sha', 'j_wusheng', [q]);
    checkVoice('V2', g, '武圣', p, '武圣当杀（界关羽）');
    const rec = lastUseRecent(g, 'sha');
    t('V2r', '武圣：转化 use recent 带 skill', !!(rec && rec.skill === 'j_wusheng'), 'recent.skill=' + (rec && rec.skill));
    const info = typeof D.skillVoiceInfo === 'function' ? D.skillVoiceInfo('j_wusheng') : null;
    t('V2m', '变体语音映射 j_wusheng→原版', !!(info && info.generalId === 2 && info.skillKey === 'wusheng'), 'info=' + JSON.stringify(info));
  }

  // V2n 同名同 id 的变体技能（SP赵云 龙胆）也要回落到原版武将 5
  {
    const info = typeof D.skillVoiceInfo === 'function' ? D.skillVoiceInfo('longdan') : null;
    t('V2n', '同名同 id 变体语音映射 longdan→赵云(5)', !!(info && info.generalId === 5 && info.skillKey === 'longdan'), 'info=' + JSON.stringify(info));
  }

  // V3 倾国当闪（双将副将甄姬，打出响应路径）
  {
    const g = voiceGame([{ gid: 1 }, { name: '甲' }]); // 主将刘备，副将甄姬
    const p = g.players[0];
    p.secondGeneral = realGeneralById(21);
    p.skills = ['rende', 'jijiang', 'qingguo', 'luoshen'];
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'shan')
      ? (req.options || []).find((o) => o.skill === 'qingguo') : null;
    const ok = await g.askForShan(p, {});
    checkVoice('V3', g, '倾国', p, '倾国当闪（副将甄姬）');
    const rec = lastVoiceRecent(g, 'shan');
    t('V3r', '倾国：响应 recent 带 skill', ok === true && !!(rec && rec.skill === 'qingguo'),
      'ok=' + ok + ' recent=' + JSON.stringify(rec));
  }

  // V4 急救救人（华佗，求桃路径）
  {
    const g = voiceGame([{ gid: 22 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    g.currentSeat = 1; // 回合外才能发动急救
    const red = C('shan', 'heart', 2);
    p.hand = [red];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao')
      ? (req.options || []).find((o) => o.skill === 'jijiu') : null;
    q.hp = 0;
    await g.dying(q); // 真实濒死入口：rescue save 事件带 card/skill
    const saved = lastRescueSave(g);
    checkVoice('V4', g, '急救', p, '急救救人');
    t('V4r', '急救：救人 rescue save 带 card/skill', !!saved && saved.card === 'shan' && saved.skill === 'jijiu',
      'rescue=' + JSON.stringify(saved));
  }

  // V5 主动技：制衡（孙权）
  {
    const g = voiceGame([{ gid: 8 }, { name: '甲' }]);
    const p = g.players[0];
    const c1 = C('sha', 'spade', 7), c2 = C('shan', 'heart', 2);
    p.hand = [c1, c2];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async () => null;
    await g.useSkillAction(p, { kind: 'skill', skill: 'zhiheng', cards: [c1.id, c2.id] });
    checkVoice('V5', g, '制衡', p, '主动技制衡');
  }

  // V6 被动触发：洛神（甄姬，准备阶段真实入口）
  {
    const g = voiceGame([{ gid: 21 }, { name: '甲' }]);
    const p = g.players[0];
    g.deck = [C('tao', 'heart', 2), C('sha', 'spade', 7)]; // 牌堆顶为黑桃
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /继续发动【洛神】/.test(req.reason || '')) ? 'no' : null;
    await g.phaseStart(p);
    checkVoice('V6', g, '洛神', p, '被动触发洛神');
  }

  // V7 被动触发：遗计（郭嘉，受伤后真实入口）
  {
    const g = voiceGame([{ gid: 20 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    g.deck = [C('tao', 'club', 2), C('tao', 'club', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /遗计/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [];
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1, reason: '测试伤害' });
    checkVoice('V7', g, '遗计', p, '被动触发遗计');
  }

  // V8 被动触发：反馈（司马懿，受伤后真实入口）
  {
    const g = voiceGame([{ gid: 16 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [C('shan', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /反馈/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.damage({ source: q, target: p, amount: 1, reason: '测试伤害' });
    checkVoice('V8', g, '反馈', p, '被动触发反馈');
  }

  // V9 龙胆当闪（赵云，打出响应路径，基础技能）
  {
    const g = voiceGame([{ gid: 5 }, { name: '甲' }]);
    const p = g.players[0];
    const sha = C('sha', 'spade', 7);
    p.hand = [sha];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'shan')
      ? (req.options || []).find((o) => o.skill === 'longdan') : null;
    await g.askForShan(p, {});
    checkVoice('V9', g, '龙胆', p, '龙胆当闪（响应打出）');
  }

  // V10 奇袭转化（甘宁，黑色牌当【过河拆桥】使用）
  {
    const g = voiceGame([{ gid: 9 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    q.hand = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => (req.type === 'chooseCardFrom' ? { zone: 'hand' } : null);
    await g.useVirtualCard(p, [black], 'guohe', 'qixi', [q]);
    checkVoice('V10', g, '奇袭', p, '奇袭当过河拆桥');
  }

  // V11 国色转化（大乔，方块牌当【乐不思蜀】使用，延时锦囊路径）
  {
    const g = voiceGame([{ gid: 13 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const dia = C('sha', 'diamond', 7);
    p.hand = [dia];
    g.handler = async () => null;
    await g.useVirtualCard(p, [dia], 'lebu', 'guose', [q]);
    checkVoice('V11', g, '国色', p, '国色当乐不思蜀');
    const rec = lastUseRecent(g, 'lebu');
    t('V11r', '国色：延时锦囊 recent 带 skill', !!(rec && rec.skill === 'guose'), 'recent.skill=' + (rec && rec.skill));
  }

  // V13 普通「酒当桃」是濒死基本规则，不是技能转化：不得写「发动【酒】」
  {
    const g = voiceGame([{ gid: 2 }, { name: '甲' }]); // 关羽（无龙胆/急救）
    const p = g.players[0];
    g.currentSeat = 1;
    p.hand = [C('jiu', 'spade', 7)];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao')
      ? (req.options || []).find((o) => o.as === 'tao') : null;
    const saved = await g.askForPeach(p, p); // 濒死者自救
    const skillLogs = (g.logs || []).filter((l) => l.type === 'skill');
    const rec = lastUseRecent(g, 'jiu');
    t('V13', '普通酒当桃不产生技能战报', !!saved && skillLogs.length === 0 && !(rec && rec.skill),
      'saved=' + !!saved + ' skill 战报=' + (skillLogs.map((l) => l.text).join('|') || '无') + ' recent.skill=' + (rec && rec.skill));
  }


  /* ================= 响应/救人卡牌语音（1.1.0 复核5 X2） ================= */
  // T324 普通闪/杀响应各推一条 respond（性别/技能字段），不再用 use 事件
  {
    const g = game([{ name: '甲', skills: [] }, { name: '乙', skills: [] }]);
    const p = g.players[0];
    const shan = C('shan', 'heart', 2), sha = C('sha', 'spade', 7);
    p.hand = [shan];
    g.handler = async () => ({ cardId: shan.id, as: 'shan' });
    await g.askForShan(p, {});
    p.hand = [sha];
    g.handler = async () => ({ cardId: sha.id, as: 'sha' });
    await g.askForSha(p, {});
    const rs = (g.recent || []).filter((r) => r.kind === 'respond');
    const s1 = rs.find((r) => r.card === 'shan'), s2 = rs.find((r) => r.card === 'sha');
    t('T324', '响应闪/杀各推一条 respond（性别/技能正确）',
      rs.length === 2 && !!s1 && s1.gender === p.gender && s1.skill === null && !!s2 && s2.gender === p.gender && s2.skill === null,
      'respond=' + JSON.stringify(rs));
  }
  // T325 丈八蛇矛两张手牌当【杀】：按 res.as 推 respond('sha') 一次
  {
    const g = voiceGame([{ gid: 46 }, { name: '甲' }]);
    const p = g.players[0];
    p.equips.weapon = C('zhangba', 'spade', 12);
    const a = C('tao', 'heart', 3), b = C('shan', 'diamond', 2);
    p.hand = [a, b];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'sha')
      ? (req.options || []).find((o) => o.skill === 'zhangba') : null;
    await g.askForSha(p, {});
    const rs = (g.recent || []).filter((r) => r.kind === 'respond');
    t('T325', '丈八两张当杀按【杀】推 respond 一次',
      rs.length === 1 && rs[0].card === 'sha' && rs[0].skill === 'zhangba',
      'respond=' + JSON.stringify(rs));
  }
  // T326 酒自救：rescue save 带物理牌名 jiu；askForPeach 不另推 respond（同一次只播一次）
  {
    const g = game([{ name: '甲', skills: [] }]);
    const p = g.players[0];
    p.hp = 0;
    const jiu = C('jiu', 'spade', 9);
    p.hand = [jiu];
    g.currentSeat = 0;
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'tao')
      ? (req.options || []).find((o) => o.cardId === jiu.id) : null;
    await g.dying(p);
    const save = lastRescueSave(g);
    const rs = (g.recent || []).filter((r) => r.kind === 'respond');
    t('T326', '酒自救 rescue save 带 jiu 且无重复 respond',
      !!save && save.card === 'jiu' && save.skill === null && rs.length === 0,
      'rescue=' + JSON.stringify(save) + ' respond=' + JSON.stringify(rs));
  }
  // T327 倾国当闪：只推一条 respond（不再叠加 pushResponseCard 的 use）
  {
    const g = voiceGame([{ gid: 1 }, { name: '甲' }]);
    const p = g.players[0];
    p.secondGeneral = realGeneralById(21);
    p.skills = ['rende', 'qingguo'];
    const black = C('sha', 'spade', 7);
    p.hand = [black];
    g.handler = async (pl, req) => (req.type === 'response' && req.need === 'shan')
      ? (req.options || []).find((o) => o.skill === 'qingguo') : null;
    await g.askForShan(p, {});
    const rs = (g.recent || []).filter((r) => (r.kind === 'respond' || r.kind === 'use') && r.card === 'shan');
    t('T327', '倾国当闪只推一条 respond（无重复 use）',
      rs.length === 1 && rs[0].kind === 'respond' && rs[0].skill === 'qingguo',
      '事件=' + JSON.stringify(rs));
  }
  // T328 蛊惑响应：按声明的牌名（need）推一次 respond；质疑结算不重复
  {
    const g = game([{ name: '于吉', skills: ['guhuo'] }, { name: '甲', skills: [] }]);
    const p = g.players[0], q = g.players[1];
    const heartShan = C('shan', 'heart', 2);
    p.hand = [heartShan];
    g.handler = async (pl, req) => {
      if (pl.seat === q.seat && req.type === 'chooseOption' && /质疑/.test(req.reason || '')) return 'yes';
      return null;
    };
    const ok = await g.guhuoResponse(p, { cardId: heartShan.id }, 'shan');
    const rs = (g.recent || []).filter((r) => r.kind === 'respond');
    t('T328', '蛊惑响应按声明牌名推一条 respond',
      ok === true && rs.length === 1 && rs[0].card === 'shan' && rs[0].skill === 'guhuo',
      'ok=' + ok + ' respond=' + JSON.stringify(rs));
  }

  /* ================= 剩余 20 行技能语音（1.1.0 复核5 X3） ================= */
  // V14 英姿：摸牌阶段多摸一张
  {
    const g = voiceGame([{ gid: 12 }, { name: '甲' }]);
    const p = g.players[0];
    g.deck = [C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5)];
    g.handler = async () => null;
    await g.phaseDraw(p);
    checkVoice('V14', g, '英姿', p, '英姿摸牌阶段');
  }
  // V15 狂骨：造成伤害后回复 1 点
  {
    const g = voiceGame([{ gid: 27 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    p.hp = 3;
    g.handler = async () => null;
    await g.afterDamage(p, q, 1, C('sha', 'spade', 7));
    checkVoice('V15', g, '狂骨', p, '狂骨造成伤害后回血');
    t('V15h', '狂骨实际回复 1 点体力', p.hp === 4, 'hp=' + p.hp + '（应 4）');
  }
  // V16 节命：受伤后选人补牌；2 点伤害同一次结算只播一次
  {
    const g = voiceGame([{ gid: 35 }, { name: '甲' }]);
    const p = g.players[0], src = g.players[1];
    p.hp = 2;
    g.deck = [C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5)];
    g.handler = async (pl, req) => req.type === 'chooseOption' ? 'yes' : (req.type === 'chooseTargets' ? [p.seat] : null);
    await g.afterDamage(src, p, 1, C('sha', 'spade', 7));
    checkVoice('V16', g, '节命', p, '节命受伤后选人补牌');
    const g2 = voiceGame([{ gid: 35 }, { name: '甲' }]);
    const p2 = g2.players[0], src2 = g2.players[1];
    p2.hp = 4; p2.maxHp = 4;
    g2.deck = [C('tao', 'heart', 2), C('tao', 'heart', 3), C('tao', 'heart', 4), C('tao', 'heart', 5), C('tao', 'heart', 6), C('tao', 'heart', 7)];
    g2.handler = async (pl, req) => req.type === 'chooseOption' ? 'yes' : (req.type === 'chooseTargets' ? [p2.seat] : null);
    await g2.afterDamage(src2, p2, 2, C('sha', 'spade', 7));
    checkVoice('V16b', g2, '节命', p2, '节命 2 点伤害同一次结算只播一次');
  }
  // V17 猛进：杀被闪抵消后弃目标一张牌
  {
    const g = voiceGame([{ gid: 39 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    const shan = C('shan', 'diamond', 2);
    q.hand = [shan, C('tao', 'heart', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'response' && req.need === 'shan') return (req.options || []).find((o) => o.cardId === shan.id);
      if (req.type === 'chooseOption' && /猛进/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCardFrom') return { zone: 'hand' };
      return null;
    };
    await g.resolveSlash(p, C('sha', 'spade', 7), [q]);
    checkVoice('V17', g, '猛进', p, '猛进杀被闪后弃牌');
  }
  // V18 颂威：其他魏势力黑色判定后，曹丕摸一张（语音归属曹丕）
  {
    const g = voiceGame([{ gid: 43, role: 'lord' }, { name: '魏甲', kingdom: '魏' }]);
    const lord = g.players[0], who = g.players[1];
    g.deck = [C('sha', 'spade', 7)];
    g.handler = async (pl, req) => req.type === 'chooseOption' ? 'yes' : null;
    await g.judge(who, '测试判定');
    checkVoice('V18', g, '颂威', lord, '颂威其他魏黑色判定后曹丕摸牌');
  }
  // V19 享乐：成为【杀】目标时触发
  {
    const g = voiceGame([{ gid: 53 }, { name: '甲' }]);
    const tgt = g.players[0], atk = g.players[1];
    g.handler = async (pl, req) => (req.type === 'chooseOption' && /享乐/.test(req.reason || '')) ? 'skip' : null;
    await g.resolveSlash(atk, C('sha', 'spade', 7), [tgt]);
    checkVoice('V19', g, '享乐', tgt, '享乐成为杀目标');
  }
  // V20 完杀：持有者回合内有其他角色进入濒死；每次濒死事件一次，自己濒死不播
  {
    const g = voiceGame([{ gid: 48 }, { name: '甲' }]);
    const p = g.players[0], q = g.players[1];
    g.currentSeat = p.seat;
    q.hp = 0;
    g.handler = async () => null;
    await g.dying(q);
    checkVoice('V20', g, '完杀', p, '完杀进入濒死每事件一次');
    const g2 = voiceGame([{ gid: 48 }, { name: '甲' }]);
    const p2 = g2.players[0];
    g2.currentSeat = p2.seat;
    p2.hp = 0;
    g2.handler = async () => null;
    await g2.dying(p2);
    t('V20b', '完杀：自己濒死不播', voiceReports(g2, '完杀').length === 0,
      '战报=' + (voiceReports(g2, '完杀').map((l) => l.text).join('|') || '无'));
  }
  // V21 化身：选择化身技能时播一次
  {
    const g = voiceGame([{ gid: 56 }, { name: '甲' }]);
    const p = g.players[0];
    g.initHuashen(p);
    p.marks.huashen.options = [{ general: { id: 9001, name: '测试化身', gender: 'male', kingdom: '群', skills: ['wusheng', 'jizhi'] }, skill: null }];
    p.marks.huashen.active = 0;
    g.handler = async (pl, req) => req.type === 'chooseOption' ? 'wusheng' : null;
    await g.ensureHuashenSkill(p);
    checkVoice('V21', g, '化身', p, '化身选择技能');
    t('V21h', '化身实际获得所选技能', p.skills.includes('wusheng'), 'skills=' + JSON.stringify(p.skills));
  }
  // V22 肉林：一次杀多个女性目标只播一次
  {
    const g = voiceGame([{ gid: 45 }, { name: '甲', gender: 'female' }, { name: '乙', gender: 'female' }]);
    const p = g.players[0];
    const q1 = g.players[1], q2 = g.players[2];
    g.handler = async () => null;
    await g.resolveSlash(p, C('sha', 'spade', 7), [q1, q2]);
    checkVoice('V22', g, '肉林', p, '肉林一次杀多目标只播一次');
  }
  // V23 暴虐：群势力造成伤害后令董卓判定
  {
    const g = voiceGame([{ gid: 45, role: 'lord' }, { name: '群甲', kingdom: '群' }, { name: '乙' }]);
    const lord = g.players[0], src = g.players[1], tgt = g.players[2];
    g.deck = [C('sha', 'spade', 7)];
    g.handler = async (pl, req) => req.type === 'chooseOption' ? 'yes' : null;
    await g.afterDamage(src, tgt, 1, C('sha', 'spade', 8));
    checkVoice('V23', g, '暴虐', lord, '暴虐群势力造成伤害后判定');
  }
  // V24 祸首：南蛮伤害来源变为孟获，每次使用只播一次
  {
    const g = voiceGame([{ gid: 47 }, { name: '甲' }, { name: '乙' }]);
    const p = g.players[0];
    const user = g.players[1];
    const nm = C('nanman', 'spade', 7);
    user.hand = [nm];
    g.handler = async () => null;
    await g.useVirtualCard(user, [nm], 'nanman', null, []);
    checkVoice('V24', g, '祸首', p, '祸首南蛮伤害来源');
  }
  // V25 放逐：受伤后选人摸牌翻面；不再有「被【放逐】」效果行
  {
    const g = voiceGame([{ gid: 43 }, { name: '甲' }, { name: '乙' }]);
    const p = g.players[0], src = g.players[1], tgt = g.players[2];
    p.hp = 2;
    g.deck = [C('tao', 'heart', 2)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption') return 'yes';
      if (req.type === 'chooseTargets') return [tgt.seat];
      return null;
    };
    await g.afterDamage(src, p, 1, C('sha', 'spade', 7));
    checkVoice('V25', g, '放逐', p, '放逐受伤后选人摸牌翻面');
    const oldRows = (g.logs || []).filter((l) => l.type === 'skill' && /被【放逐】/.test(l.text || ''));
    t('V25r', '放逐旧效果行已改成「发动【放逐】」', oldRows.length === 0, '旧效果行=' + oldRows.length);
  }
  // V26 巨象：其他角色南蛮结算后获得之
  {
    const g = voiceGame([{ gid: 46 }, { name: '甲' }, { name: '乙' }]);
    const r = g.players[0];
    const user = g.players[1];
    const nm = C('nanman', 'spade', 7);
    user.hand = [nm];
    g.handler = async () => null;
    await g.useVirtualCard(user, [nm], 'nanman', null, []);
    checkVoice('V26', g, '巨象', r, '巨象获得南蛮');
    t('V26h', '巨象实际获得【南蛮入侵】', r.hand.some((c) => c.name === 'nanman'),
      '祝融手牌=' + r.hand.map((c) => c.name).join(','));
  }
  // V27 断肠：死亡时杀死者失去所有技能；改成「发动【断肠】」格式
  {
    const g = voiceGame([{ gid: 57 }, { name: '甲' }]);
    const p = g.players[0], killer = g.players[1];
    p.role = 'loyalist'; killer.role = 'rebel';
    g.handler = async () => null;
    await g.kill(p, killer);
    checkVoice('V27', g, '断肠', p, '断肠死亡时杀者失去技能');
    t('V27h', '断肠实际清空杀死者技能', killer.skills.length === 0, 'killer.skills=' + JSON.stringify(killer.skills));
  }
  // V28 纯静态技能：真实入口执行后不产生技能战报（空城/马术/帷幕/红颜）
  {
    const g1 = voiceGame([{ gid: 4 }, { name: '甲' }]);
    g1.players[0].hand = [];
    const tg1 = g1.legalTargetsFor(g1.players[1], 'sha', null, null);
    const g2 = voiceGame([{ gid: 6 }, { name: '甲' }]);
    const dist = g2.distance(g2.players[0], g2.players[1]);
    const g3 = voiceGame([{ gid: 48 }, { name: '甲' }]);
    const tg3 = g3.legalTargetsFor(g3.players[1], 'juedou', null, [C('juedou', 'spade', 1)]);
    const g4 = voiceGame([{ gid: 30 }, { name: '甲' }]);
    const suit = g4.suitOf(g4.players[0], C('sha', 'spade', 7));
    const staticNames = ['空城', '马术', '帷幕', '红颜'];
    const anyVoice = (g) => (g.logs || []).some((l) => l.type === 'skill' && staticNames.some((n) => String(l.text).includes('【' + n + '】')));
    t('V28', '纯静态技能不播（空城/马术/帷幕/红颜）',
      tg1.indexOf(0) < 0 && dist === 1 && tg3.indexOf(0) < 0 && suit === 'heart' &&
      !anyVoice(g1) && !anyVoice(g2) && !anyVoice(g3) && !anyVoice(g4),
      '空城目标=' + JSON.stringify(tg1) + ' 马术距离=' + dist + ' 帷幕黑决斗=' + JSON.stringify(tg3) + ' 红颜黑桃=' + suit);
  }


  // T326 2v2/3v3 先手：先随机队，再在队内随机一名；人类第 1..N 位都能出现
  {
    const rows = [];
    let ok = true;
    for (const [mode, n] of [['2v2', 4], ['3v3', 6]]) {
      const positions = new Set();
      let teamOk = true;
      for (let seed = 1000; seed < 1060; seed++) {
        const g = new SGS.Game({ mode, seed, humanSeat: 0, onUpdate() {} });
        g.setup();
        const s = g.teamStartSeat();
        positions.add(((0 - s + n) % n) + 1);
        for (let k = 0; k < n; k += 2) teamOk = teamOk && g.players[k].role === g.players[0].role;
        for (let k = 1; k < n; k += 2) teamOk = teamOk && g.players[k].role === g.players[1].role;
        teamOk = teamOk && g.players[0].role !== g.players[1].role;
      }
      ok = ok && positions.size === n && teamOk;
      rows.push(mode + '=' + Array.from(positions).sort((a, b) => a - b).join('/') + (teamOk ? '' : ' teamBAD'));
    }
    t('T326', '2v2/3v3 两队内先手随机覆盖 1..N 位', ok, rows.join('；'));
  }


  // T328 5p AI 主公：所有候选按分数加权随机，不再固定某一名将
  {
    const picks = {};
    let total = 0;
    for (let seed = 1000; seed < 1200; seed++) {
      const g = new SGS.Game({ mode: '5p', seed, humanSeat: -1, onUpdate() {} });
      g.setup();
      const lord = g.players.find((p) => p.role === 'lord');
      if (!lord) continue;
      const idx = g.aiLordPickIndex(lord, lord.candidates || []);
      const best = (lord.candidates || [])[idx];
      if (best) { picks[best.name] = (picks[best.name] || 0) + 1; total++; }
    }
    const names = Object.keys(picks);
    const max = Math.max.apply(null, Object.values(picks));
    t('T328', '5p AI 主公不再固定某一名将', total > 0 && names.length >= 5 && max / total < 0.5,
      '主公选择=' + JSON.stringify(picks) + '，最高占比=' + (max / total).toFixed(2));
  }

  // T329 主公候选轮换：未上场的非主公优先进入候选，并在选将后写入历史
  {
    const probe = new SGS.Game({ mode: '5p', seed: 7, humanSeat: -1, onUpdate() {} });
    const unique = probe.dedupeByPerson(probe.draftPool());
    const nonLord = unique.filter((g) => !probe.hasLordSkill(g)).map((g) => g.name);
    const target = nonLord.slice(-2);
    const history = nonLord.slice(0, -2);
    const g = new SGS.Game({ mode: '5p', seed: 7, humanSeat: -1, loreHistory: [], lordHistory: history, onUpdate() {} });
    g.setup();
    const lord = g.players.find((p) => p.role === 'lord');
    const candNames = (lord.candidates || []).map((c) => c.name);
    const both = target.every((n) => candNames.indexOf(n) >= 0);
    const before = g.lordHistory.length;
    g.initGeneral(lord, lord.candidates[0], null);
    const appended = g.lordHistory.length === before + 1 && g.lordHistory[g.lordHistory.length - 1] === lord.candidates[0].name;
    t('T329', '主公候选轮换与历史写入', both && appended,
      '未上场=' + JSON.stringify(target) + ' 候选=' + JSON.stringify(candNames) + ' history写入=' + appended);
  }


  // T330 5p/8p 非主公 AI 也全候选加权随机：不固定最高分武将
  {
    const counts = {};
    let total = 0;
    for (let seed = 1000; seed < 1100; seed++) {
      const g = new SGS.Game({ mode: '5p', seed, humanSeat: -1, onUpdate() {} });
      g.setup();
      g.agents = Array.from({ length: 5 }, (_, i) => new SGS.AI(g, i, { speed: 0 }));
      await g.draft();
      for (const p of g.players) {
        if (p.role === 'lord' || !p.general) continue;
        counts[p.general.name] = (counts[p.general.name] || 0) + 1;
        total++;
      }
    }
    const names = Object.keys(counts);
    const max = Math.max.apply(null, Object.values(counts));
    t('T330', '非主公 AI 选将也覆盖全候选', total > 0 && names.length >= 40 && max / total < 0.12,
      '非主公选择=' + JSON.stringify(counts) + '，最高占比=' + (max / total).toFixed(3));
  }

  // T331 无懈询问每个目标只统一停顿一次：逐人停顿时 8p 一张桃园要等四十多秒
  {
    const g = new SGS.Game({ mode: '8p', seed: 1003, humanSeat: -1, onUpdate() {} });
    g.setup();
    g.agents = Array.from({ length: 8 }, (_, i) => new SGS.AI(g, i, { speed: 0 }));
    await g.draft();
    let delays = 0, asked = 0;
    g.players.forEach((p) => { p.hand = []; });
    g.agents.forEach((a) => {
      a.delay = async () => { delays++; };
      const o = a.decide.bind(a);
      a.decide = (req) => { asked++; return o(req); };
    });
    const src = g.players[0];
    const list = g.alivePlayers.slice();
    for (const q of list) await g.isNullified(g.makeCard('taoyuan', 'heart', 1), q, src);
    t('T331', '无懈询问每目标只停顿一次且仍逐人询问', delays === list.length && asked > list.length * 5,
      '目标=' + list.length + ' 停顿=' + delays + ' 询问=' + asked);
  }

  // T332 AI 思考途中暂停：停顿结束后不得行动，恢复后才继续
  {
    const g = new SGS.Game({ mode: '1v1', seed: 5, humanSeat: -1, onUpdate() {} });
    const a = new SGS.AI(g, 0, { speed: 20 });
    let done = false;
    const pr = a.delay(1).then(() => { done = true; });
    g.setPaused(true);
    await SGS.sleep(150);
    const held = !done;
    g.setPaused(false);
    await pr;
    t('T332', 'AI 思考途中暂停会停住，恢复后继续', held && done, '暂停中已行动=' + !held + ' 恢复后完成=' + done);
  }

  // ============ 引擎排查修复（2026-12-25）T333 起 ============
  // R()：与 buildDeck 一致的真牌（没有 nature 字段）；X()：只带技能的角色
  const R = (name, suit, rank) => { const c = C(name, suit, rank); delete c.nature; return c; };
  const X = (...skills) => ({ name: '甲乙丙丁戊己'[X.n++ % 6] + X.n, skills });
  X.n = 0;
  const at = (g, id) => {
    const o = []; const hit = (c) => c && c.id === id;
    if (g.deck.some(hit)) o.push('牌堆');
    g.discardPile.filter(hit).forEach(() => o.push('弃牌堆'));
    g.players.forEach((p) => {
      if (p.hand.some(hit)) o.push(p.seat + '手牌');
      if (Object.values(p.equips).some(hit)) o.push(p.seat + '装备');
      if (p.judges.some(hit)) o.push(p.seat + '判定区');
      if (Array.isArray(p.marks && p.marks.tian) && p.marks.tian.some(hit)) o.push(p.seat + '田');
    });
    return o.join('+') || '无';
  };
  // 常用应答：选项类一律「是」，响应类打第一张，选牌取前 min 张，选目标取第一个
  const auto = (over) => async (p, r) => {
    const v = over && over(p, r);
    if (v !== undefined) return v;
    if (r.type === 'chooseOption') return (r.options.find((o) => o.id === 'yes') || r.options[0]).id;
    if (r.type === 'response') return r.options && r.options[0] ? r.options[0] : null;
    if (r.type === 'chooseCards') return (r.cards || []).slice(0, r.min);
    if (r.type === 'chooseTargets') return r.candidates.slice(0, r.min);
    if (r.type === 'chooseCardFrom') return r.choices[0].zone === 'hand' ? { zone: 'hand', index: 0 } : Object.assign({ cardId: r.choices[0].card.id }, r.choices[0]);
    return null;
  };
  const asCard = (cards, as, targets, skill) => ({ kind: 'card', subcards: cards.map((c) => c.id), as, skill: skill || null, targets });
  // 真实 Game.ask + 复刻界面「只有一个待答槽」：后来的询问会顶掉前一个，被顶掉的永远得不到回答
  const singleSlot = (g, answers) => {
    delete g.ask;
    const st = { lost: [], pending: 0, overlap: 0 };
    const wait = (n) => new Promise((r) => setTimeout(r, n));
    g.agents = g.players.map((p) => ({
      slot: null,
      decide(req) {
        if (st.pending > 0) st.overlap++;
        st.pending++;
        return new Promise((res) => {
          if (this.slot) st.lost.push(this.slot.reason);
          const me = this.slot = { reason: req.reason };
          setTimeout(async () => { if (this.slot !== me) return; this.slot = null; st.pending--; res(await answers(p, req)); }, 5);
        });
      },
    }));
    st.run = (pr, ms) => Promise.race([pr.then(() => true), wait(ms).then(() => false)]);
    return st;
  };

  // T333 屯田判定的改判询问不能被「出牌阶段」顶掉（真人司马懿过拆邓艾）
  {
    const g = game([X('guicai'), X('tuntian')]);
    const gc = R('guohe', 'spade', 3); const j = R('sha', 'club', 9);
    g.players[0].hand = [gc, R('shan', 'heart', 9)]; g.players[1].hand = [R('shan', 'heart', 5)];
    g.deck = [R('tao', 'heart', 1), j];
    let n = 0;
    const st = singleSlot(g, auto((p, r) => (r.type === 'play' ? (n++ ? { kind: 'end' } : asCard([gc], 'guohe', [1])) : r.need === 'guicai' ? { cardId: null } : undefined)));
    const done = await st.run(g.phasePlay(g.players[0]), 800);
    t('T333', '屯田判定（含鬼才询问）等待完成后才回到出牌', done && !st.lost.length && !st.overlap && g.tianOf(g.players[1]).length === 1 && at(g, j.id) === '1田',
      `出牌阶段结束=${done}，被顶掉的询问=${st.lost.length}（应0），重叠=${st.overlap}（应0），田=${g.tianOf(g.players[1]).length}（应1），判定牌在${at(g, j.id)}`);
  }
  // T334 多名改判者时对局不能卡死
  {
    const g = game([X('guidao'), X('guicai'), X('tuntian')]);
    const gc = R('guohe', 'spade', 3);
    g.currentSeat = 1;
    g.players[0].hand = [R('sha', 'spade', 4)]; g.players[1].hand = [gc, R('shan', 'heart', 9)]; g.players[2].hand = [R('shan', 'heart', 5)];
    g.deck = [R('tao', 'heart', 1), R('sha', 'club', 9)];
    let n = 0;
    const st = singleSlot(g, auto((p, r) => (r.type === 'play' ? (n++ ? { kind: 'end' } : asCard([gc], 'guohe', [2])) : /guicai|guidao/.test(r.need || '') ? { cardId: null } : undefined)));
    const done = await st.run(g.phasePlay(g.players[1]), 800);
    t('T334', '过拆邓艾且有两名改判者时不卡死', done && !st.lost.length && !st.overlap, `出牌阶段结束=${done}，被顶掉=${st.lost.length}，重叠=${st.overlap}`);
  }
  // T335 清俭先结算完，再计算出牌阶段可用的牌
  {
    const g = game([X('j_qingjian'), X()]);
    const w = R('qinglong', 'spade', 5); const jd = R('shunshou', 'spade', 3);
    g.phase = 'play'; g.players[0].hand = [jd]; g.players[1].equips.weapon = w;
    let n = 0;
    const st = singleSlot(g, auto((p, r) => {
      if (r.type === 'play') {
        if (n++ === 0) return asCard([jd], 'shunshou', [1]);
        const a = r.actions.find((x) => x.subcards && x.subcards[0] === w.id);
        return a ? asCard([w], 'qinglong', []) : { kind: 'end' };
      }
      return r.type === 'chooseCards' ? [w] : undefined;
    }));
    const done = await st.run(g.phasePlay(g.players[0]), 800);
    t('T335', '清俭结算完才继续出牌，同一张牌不会出现在两处', done && !st.overlap && at(g, w.id) === '1手牌', `青龙在 ${at(g, w.id)}（应只在1手牌），重叠=${st.overlap}`);
  }
  // T336 发起始手牌不触发清俭
  {
    const g = game([X('j_qingjian'), X()]);
    g.mode = '1v1'; g.runLoop = async () => {}; g.mulliganPhase = async () => {};
    await g.beginPlay(); await new Promise((r) => setTimeout(r, 5)); if (g.flushHooks) await g.flushHooks();
    const n = g._asks.filter((r) => /清俭/.test(r.reason || '')).length;
    t('T336', '分发起始手牌不触发清俭', g.players[0].hand.length > 0 && n === 0, `起始手牌=${g.players[0].hand.length}，清俭询问=${n}（应0）`);
  }
  // T337 转化的延时锦囊离开判定区后还原实体牌
  {
    const g = game([X('guose'), X(), X()]);
    const a = R('shan', 'diamond', 5), b = R('shan', 'diamond', 6), sh = R('shunshou', 'spade', 3);
    g.players[0].hand = [a, b]; g.players[2].hand = [sh]; g.players[2].skills = ['qicai'];
    g.handler = auto((p, r) => (r.type === 'chooseCardFrom' ? { zone: 'judge', cardId: a.id } : r.type === 'response' ? null : undefined));
    await g.useCardAction(g.players[0], asCard([a], 'lebu', [1], 'guose'));
    const asLebu = g.players[1].judges[0].name === 'lebu';
    await g.useCardAction(g.players[2], asCard([sh], 'shunshou', [1]));
    const got = g.players[2].hand.find((c) => c.id === a.id);
    await g.useCardAction(g.players[0], asCard([b], 'lebu', [1], 'guose'));
    g.deck = [R('sha', 'spade', 1)]; g.currentSeat = 1;
    await g.phaseJudge(g.players[1]);
    const dis = g.discardPile.find((c) => c.id === b.id);
    t('T337', '国色的【乐】被顺走 / 判定后还原为原牌', asLebu && got && got.name === 'shan' && dis && dis.name === 'shan',
      `顺到=${got && got.name}（应shan），弃牌堆=${dis && dis.name}（应shan）`);
  }
  // T338 / T339 / T340 奸雄拿走实体牌后不能再进弃牌堆
  {
    const a = R('tiesuo', 'club', 12), b = R('wuxie', 'diamond', 12);
    const g = game([X(), X('jianxiong')]);
    g.players[0].hand = [a, b]; g.players[0].equips.weapon = R('zhangba', 'spade', 12);
    g.handler = auto();
    await g.useSkillAction(g.players[0], { kind: 'skill', skill: 'zhangba', cards: [a.id, b.id], targets: [1] });
    t('T338', '丈八出杀被奸雄：两张牌只在曹操手里', at(g, a.id) === '1手牌' && at(g, b.id) === '1手牌', `${at(g, a.id)}；${at(g, b.id)}`);
  }
  {
    const s1 = R('sha', 'spade', 7), s2 = R('sha', 'spade', 8);
    const g = game([X(), X('jianxiong')]);
    g.players[0].hand = [s1, s2]; g.players[0].equips.weapon = R('qinglong', 'spade', 5); g.players[1].hand = [R('shan', 'heart', 2), R('tao', 'heart', 3)];
    let dodged = 0;
    g.handler = auto((p, r) => (r.need === 'shan' ? (dodged++ ? null : r.options[0]) : undefined));
    await g.useCardAction(g.players[0], asCard([s1], 'sha', [1]));
    t('T339', '青龙追加的【杀】被奸雄：只在曹操手里', at(g, s2.id) === '1手牌', at(g, s2.id));
  }
  {
    const x = R('shan', 'heart', 2);
    const g = game([X('guhuo'), X('jianxiong')]);
    g.players[0].hand = [x];
    g.handler = auto((p, r) => (/声明一张牌/.test(r.reason || '') ? 'juedou' : /质疑/.test(r.reason || '') ? 'no' : undefined));
    await g.useSkillAction(g.players[0], { kind: 'skill', skill: 'guhuo', cards: [x.id], targets: [] });
    t('T340', '蛊惑声明的【决斗】被奸雄：只在曹操手里', at(g, x.id) === '1手牌', at(g, x.id));
  }
  // T341 蛊惑只能扣置手牌
  {
    const g = game([X(), X('guhuo')]); const w = R('zhangba', 'spade', 12);
    g.players[1].equips.weapon = w; g.handler = auto((p, r) => (/质疑/.test(r.reason || '') ? 'no' : undefined));
    const r = await g.askForSha(g.players[1], { reason: '决斗' });
    t('T341', '装备区的牌不能蛊惑响应【杀】', !r && at(g, w.id) === '1装备', `打出=${!!r}（应false），丈八在 ${at(g, w.id)}`);
  }
  // T342 制霸需双方有手牌，且不能拿到上一次的拼点牌
  {
    const g = game([Object.assign(X('zhiba'), { role: 'lord', kingdom: '吴' }), Object.assign(X(), { kingdom: '吴' }), Object.assign(X(), { kingdom: '吴' })]);
    const a = R('sha', 'spade', 13);
    g.players[0].hand = [R('sha', 'club', 1)]; g.players[1].hand = [a]; g.handler = auto();
    await g.useSkillAction(g.players[1], { kind: 'skill', skill: 'zhiba', cards: [], targets: [0] });
    g.discardPile = []; g.players[1].hand = [a]; g.players[0].hand = [];
    const offer = g.buildPlayActions(g.players[2]).some((x) => x.skill === 'zhiba');
    await g.useSkillAction(g.players[2], { kind: 'skill', skill: 'zhiba', cards: [], targets: [0] });
    t('T342', '没有手牌不能发动制霸', !offer && g.players[0].hand.length === 0 && at(g, a.id) === '1手牌', `入口=${offer}（应false），孙策凭空得牌=${g.players[0].hand.length}（应0）`);
  }
  // T343 不屈：重复点数时不沿用上一次的豁免
  {
    const g = game([X(), X('buqu')]); const z = g.players[1]; z.hp = 1;
    g.deck = [R('sha', 'club', 5), R('sha', 'spade', 5)];
    await g.damage({ source: g.players[0], target: z, amount: 1 }); const first = z.alive;
    await g.damage({ source: g.players[0], target: z, amount: 1 });
    t('T343', '不屈翻到重复点数且无人救 → 阵亡', first && !z.alive, `第一次后存活=${first}，第二次后存活=${z.alive}（应false）`);
  }
  // T344 放权额外回合后从原回合角色的下家继续
  {
    const g = game([X(), X(), X(), X(), X()]); const order = []; let n = 0;
    g.takeTurn = async function () { order.push(this.currentSeat); if (n++ === 0) this.extraTurnSeat = 3; if (n >= 5) this.over = true; };
    await g.runLoop();
    t('T344', '放权额外回合不跳过中间角色', order.join() === '0,3,1,2,3', order.join('→') + '（应0→3→1→2→3）');
  }
  // T345 丈八计入次数限制；一红一黑为无色
  {
    const g = game([X(), X()]); const p = g.players[0];
    p.equips.weapon = R('zhangba', 'spade', 12); p.hand = [R('shan', 'heart', 2), R('sha', 'spade', 7), R('sha', 'spade', 8), R('sha', 'spade', 9)];
    g.players[1].equips.armor = R('renwang', 'club', 2); g.players[1].hp = 4; g.handler = auto();
    const [a, b] = [p.hand[1], p.hand[0]];
    await g.useSkillAction(p, { kind: 'skill', skill: 'zhangba', cards: [a.id, b.id], targets: [1] });
    const hit = g.players[1].hp === 3;
    const again = g.buildPlayActions(p).some((x) => x.skill === 'zhangba');
    t('T345', '丈八：红+黑为无色【杀】，且受次数限制', hit && !again, `穿过仁王盾=${hit}（应true），用过后仍可再用=${again}（应false）`);
  }
  // T346 蛊惑声明【杀】【酒】同样受次数限制
  {
    const g = game([X('guhuo'), X()]); const p = g.players[0]; const jiu = R('jiu', 'spade', 3), sha = R('sha', 'spade', 7);
    p.hand = [jiu, sha, R('shan', 'heart', 2)]; let names = [];
    g.handler = auto((q, r) => { if (/声明一张牌/.test(r.reason || '')) { names = r.options.map((o) => o.id); return 'wuzhong'; } if (/质疑/.test(r.reason || '')) return 'no'; return r.type === 'response' ? null : undefined; });
    await g.useCardAction(p, asCard([jiu], 'jiu', [])); await g.useCardAction(p, asCard([sha], 'sha', [1]));
    await g.useSkillAction(p, { kind: 'skill', skill: 'guhuo', cards: [p.hand[0].id], targets: [] });
    const bad = ['sha', 'huosha', 'leisha', 'jiu'].filter((x) => names.includes(x));
    t('T346', '蛊惑不能突破【杀】【酒】的次数限制', names.length > 0 && !bad.length, `仍可声明：${bad.join('、') || '无'}（应无）`);
  }
  // T347 酒每回合限一次
  {
    const g = game([X('paoxiao'), X()]); const p = g.players[0]; const j1 = R('jiu', 'spade', 3), s = R('sha', 'spade', 7);
    p.hand = [j1, s, R('jiu', 'club', 9)]; g.handler = auto((q, r) => (r.type === 'response' ? null : undefined));
    await g.useCardAction(p, asCard([j1], 'jiu', [])); await g.useCardAction(p, asCard([s], 'sha', [1]));
    const again = g.buildPlayActions(p).some((x) => x.as === 'jiu');
    t('T347', '【酒】被【杀】消耗后本回合不能再用', !again, `仍可用酒=${again}（应false）`);
  }
  // T348 决斗中打出【杀】不占使用次数，但克己不再跳过弃牌
  {
    const g = game([X('keji'), X()]); const p = g.players[0]; const d = R('juedou', 'spade', 1);
    p.hand = [d, R('sha', 'spade', 7), R('sha', 'spade', 8)]; g.players[1].hand = [R('sha', 'club', 7)];
    g.handler = auto(); await g.useCardAction(p, asCard([d], 'juedou', [1]));
    const can = g.buildPlayActions(p).some((x) => x.as === 'sha');
    p.hp = 0; p.alive = true; await g.phaseDiscard(p);
    const asked = g._asks.some((r) => /弃牌阶段/.test(r.reason || ''));
    t('T348', '决斗打出的【杀】不占次数，克己仍失效', can && asked, `仍可使用【杀】=${can}（应true），需要弃牌=${asked}（应true）`);
  }
  // T349 / T350 神速①：无距离限制；不占出牌阶段的次数
  {
    const g = game([X('shensu'), X(), X(), X(), X()]); const p = g.players[0]; let cand = [];
    p.hand = [R('sha', 'spade', 7)];
    g.handler = auto((q, r) => (/神速/.test(r.reason || '') && r.type === 'chooseTargets' ? (cand = r.candidates, [2]) : r.type === 'response' ? null : undefined));
    await g.phaseJudge(p);
    t('T349', '神速①可选攻击范围外的角色', cand.join() === '1,2,3,4', `候选=${cand}（应1,2,3,4）`);
    const can = g.buildPlayActions(p).some((x) => x.as === 'sha');
    t('T350', '神速①后出牌阶段仍可使用【杀】', can, `可用【杀】=${can}（应true）`);
  }
  // T351 方天画戟 / 天义对火杀、雷杀同样生效
  {
    const g = game([X('tianyi'), X(), X(), X()]); const p = g.players[0];
    p.hand = [R('huosha', 'heart', 4)]; p.equips.weapon = R('fangtian', 'diamond', 12);
    const a = g.buildPlayActions(p).find((x) => x.as === 'huosha');
    p.equips.weapon = null; p.hand.push(R('leisha', 'spade', 4)); p.flags.tianyiWin = true;
    const b = g.buildPlayActions(p).find((x) => x.as === 'leisha');
    t('T351', '方天/天义的额外目标适用于火杀、雷杀', a.maxTargets === 3 && b.maxTargets === 2, `方天火杀=${a.maxTargets}（应3），天义雷杀=${b.maxTargets}（应2）`);
  }
  // T352 裸衣 / 酒只在本回合有效（含中途阵亡以外的正常结束）
  {
    const g = game([X(), X()]); const p = g.players[0];
    g.phaseStart = g.phaseJudge = g.phaseDraw = g.phaseDiscard = async () => {};
    const j = R('jiu', 'spade', 3); p.hand = [j];
    g.phasePlay = async (q) => { q.damageBonus = 1; await g.useCardAction(q, asCard([j], 'jiu', [])); };
    await g.takeTurn(); g.currentSeat = 1;
    const jd = R('jiedao', 'club', 12); g.players[1].hand = [jd]; p.hand = [R('sha', 'spade', 7)]; p.equips.weapon = R('zhangba', 'spade', 12);
    g.players.push(P({ name: '丙', skills: [] }, 2)); g.handler = auto((q, r) => (r.need === 'shan' ? null : r.need === 'wuxie' ? null : undefined));
    await g.useCardAction(g.players[1], asCard([jd], 'jiedao', [0, 2]));
    t('T352', '裸衣与【酒】的增伤不带到回合外', g.players[2].hp === 3, `回合外被借刀出杀伤害=${4 - g.players[2].hp}（应1）`);
  }
  // T353 / T354 狂骨
  {
    const g = game([X('kuanggu'), X()]); g.players[0].hp = 1;
    await g.damage({ source: g.players[0], target: g.players[1], amount: 2 });
    t('T353', '狂骨：每造成 1 点伤害回复 1 点', g.players[0].hp === 3, `体力 1→${g.players[0].hp}（应3）`);
    const g2 = game([X(), X(), X(), X('kuanggu'), X(), X()]); const w = g2.players[3]; w.hp = 1; g2.players[2].hp = 1;
    await g2.damage({ source: w, target: g2.players[2], amount: 1 });
    t('T354', '狂骨：杀死相邻角色也回复（距离按扣减体力前计算）', w.hp === 2 && !g2.players[2].alive, `体力 1→${w.hp}（应2）`);
  }
  // T355 青釭剑无视藤甲的火伤与白银狮子
  {
    const mk = async (armor, name, drank) => {
      const g = game([X(), X()]); const s = R(name, 'heart', 4); g.players[0].hand = [s]; g.players[0].drank = drank;
      g.players[0].equips.weapon = R('qinggang', 'spade', 6); g.players[1].equips.armor = R(armor, 'club', 1);
      g.handler = auto((q, r) => (r.type === 'response' ? null : undefined));
      await g.useCardAction(g.players[0], asCard([s], name, [1])); return 4 - g.players[1].hp;
    };
    const a = await mk('tengjia', 'huosha', 0), b = await mk('baiyinshizi', 'sha', 1);
    t('T355', '青釭剑无视防具的增减伤', a === 1 && b === 2, `火杀打藤甲=${a}（应1），酒杀打白银狮子=${b}（应2）`);
  }
  // T356 / T357 青龙追加：保留属性；空城不能被追加
  {
    const s1 = R('huosha', 'heart', 4), s2 = R('huosha', 'heart', 7); const g = game([X(), X()]);
    g.players[0].hand = [s1, s2]; g.players[0].equips.weapon = R('qinglong', 'spade', 5);
    g.players[1].hand = [R('shan', 'heart', 2)]; g.players[1].equips.armor = R('tengjia', 'spade', 2); g.handler = auto();
    await g.useCardAction(g.players[0], asCard([s1], 'huosha', [1]));
    t('T356', '青龙追加的火杀仍是火焰伤害', g.players[1].hp === 2, `藤甲受到=${4 - g.players[1].hp}（应2）`);
    const g2 = game([X(), X('kongcheng')]); const k1 = R('sha', 'spade', 7);
    g2.players[0].hand = [k1, R('sha', 'spade', 8)]; g2.players[0].equips.weapon = R('qinglong', 'spade', 5); g2.players[1].hand = [R('shan', 'heart', 2)]; g2.handler = auto();
    await g2.useCardAction(g2.players[0], asCard([k1], 'sha', [1]));
    t('T357', '空城角色打出最后一张【闪】后不能被青龙追加', g2.players[1].hp === 4, `体力=${g2.players[1].hp}（应4）`);
  }
  // T358 / T359 雷击由目标判定；改判后的牌按判定者的红颜视为花色
  {
    const g = game([X('leiji'), X('hongyan')]); const s = R('shan', 'heart', 2); g.players[0].hand = [s]; g.deck = [R('sha', 'spade', 7)]; g.handler = auto();
    await g.askForShan(g.players[0], { source: g.players[1], reason: 'x' });
    t('T358', '雷击由目标角色判定（红颜视黑桃为红桃）', g.players[1].hp === 4, `小乔体力=${g.players[1].hp}（应4）`);
    const g2 = game([X('hongyan'), X('guicai')]); g2.players[0].judges = [Object.assign(R('lebu', 'spade', 6))]; g2.players[1].hand = [R('sha', 'spade', 9)]; g2.deck = [R('sha', 'club', 7)];
    g2.handler = auto((p, r) => (r.need === 'guicai' ? { cardId: r.options[0].cardId } : r.type === 'response' ? null : undefined));
    await g2.phaseJudge(g2.players[0]);
    t('T359', '鬼才改判成黑桃，红颜仍视为红桃', !g2.players[0].skip.play, `跳过出牌=${!!g2.players[0].skip.play}（应false）`);
  }
  // T360 翻面：背面朝上的翻回正面
  {
    const g = game([X('fangzhu'), X()]); g.players[1].flipped = true; g.players[0].hp = 3; g.handler = auto();
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    const a = g.players[1].flipped;
    const g2 = game([X('jushou')]); g2.players[0].flipped = true; g2.handler = auto(); await g2.phaseEnd(g2.players[0]);
    const g3 = game([X('beige'), X(), X()]); g3.players[0].hand = [R('shan', 'heart', 3)]; g3.players[1].flipped = true; g3.deck = [R('sha', 'spade', 7)];
    const s = R('sha', 'club', 7); g3.players[1].hand = [s]; g3.currentSeat = 1; g3.handler = auto((p, r) => (r.type === 'response' ? null : undefined));
    await g3.useCardAction(g3.players[1], asCard([s], 'sha', [2]));
    t('T360', '放逐/据守/悲歌对背面朝上者：翻回正面', !a && !g2.players[0].flipped && !g3.players[1].flipped, `放逐后=${a} 据守后=${g2.players[0].flipped} 悲歌后=${g3.players[1].flipped}（均应false）`);
  }
  // T361 挑衅 / 乱武 / 激将使用的【杀】保留颜色与属性
  {
    const g = game([X('tiaoxin'), X()]); g.players[0].equips.armor = R('renwang', 'club', 2); g.players[1].hand = [R('sha', 'spade', 7)]; g.handler = auto((p, r) => (r.need === 'shan' ? null : undefined));
    await g.useSkillAction(g.players[0], { kind: 'skill', skill: 'tiaoxin', cards: [], targets: [1] });
    const g2 = game([X('luanwu'), X(), Object.assign(X(), {})]); g2.players[1].hand = [R('huosha', 'heart', 4)]; g2.players[2].hand = [R('shan', 'heart', 4)]; g2.players[2].equips.armor = R('tengjia', 'spade', 2);
    g2.handler = auto((p, r) => (r.need === 'shan' ? null : r.type === 'chooseTargets' ? [r.candidates.includes(2) ? 2 : r.candidates[0]] : undefined));
    await g2.useSkillAction(g2.players[0], { kind: 'skill', skill: 'luanwu', cards: [], targets: [] });
    const fire = g2._damages.find((d) => d.target === g2.players[2].name);
    const g3 = game([Object.assign(X('jijiang'), { role: 'lord', kingdom: '蜀' }), X(), Object.assign(X(), { kingdom: '蜀' })]); g3.players[2].hand = [R('sha', 'spade', 9)]; g3.players[1].equips.armor = R('renwang', 'club', 2); g3.handler = auto((p, r) => (r.need === 'shan' ? null : undefined));
    await g3.useSkillAction(g3.players[0], { kind: 'skill', skill: 'jijiang', cards: [], targets: [1] });
    t('T361', '挑衅/激将的黑杀被仁王盾挡住，乱武的火杀仍是火杀', g.players[0].hp === 4 && !!fire && g2.players[2].hp <= 2 && g3.players[1].hp === 4, `挑衅后=${g.players[0].hp}（应4），藤甲剩=${g2.players[2].hp}（应≤2），激将后=${g3.players[1].hp}（应4）`);
  }
  // T362 借刀的【杀】可被奸雄获得
  {
    const s = R('sha', 'spade', 7), j = R('jiedao', 'club', 12); const g = game([X(), X(), X('jianxiong')]);
    g.players[0].hand = [j]; g.players[1].hand = [s]; g.players[1].equips.weapon = R('zhangba', 'spade', 12); g.handler = auto((p, r) => (r.need === 'shan' ? null : undefined));
    await g.useCardAction(g.players[0], asCard([j], 'jiedao', [1, 2]));
    t('T362', '奸雄可获得借刀使用的【杀】', at(g, s.id) === '2手牌', at(g, s.id));
  }
  // T363 驱虎 / 天义需双方有手牌
  {
    const g = game([X('quhu', 'tianyi'), X(), X()]); g.players[0].hp = 2; g.players[0].hand = [R('sha', 'spade', 7)]; g.players[2].hand = [R('sha', 'spade', 8)];
    const f = (k) => ((g.buildPlayActions(g.players[0]).find((x) => x.skill === k) || {}).targetCandidates || []).join();
    const a = f('quhu'), b = f('tianyi'); g.players[0].hand = []; const c = f('quhu') + f('tianyi');
    t('T363', '拼点技能只能选有手牌的角色，自己也须有手牌', a === '2' && b === '2' && c === '', `驱虎候选=${a}，天义候选=${b}（应2），自己无手牌时=${c || '无入口'}`);
  }
  // T364 手牌里的装备牌被弃：不触发枭姬 / 白银狮子
  {
    const g = game([X('jieyin', 'xiaoji'), X()]); const p = g.players[0]; g.players[1].hp = 2; p.hand = [R('renwang', 'club', 2), R('bagua', 'spade', 2)]; g.deck = [1, 2, 3, 4, 5].map((i) => R('shan', 'heart', i));
    await g.useSkillAction(p, { kind: 'skill', skill: 'jieyin', cards: p.hand.map((c) => c.id), targets: [1] });
    const g2 = game([X('zhiheng'), X()]); const q = g2.players[0]; q.hp = 1; const b = R('baiyinshizi', 'club', 1), w = R('zhangba', 'spade', 12); q.hand = [b]; q.equips.weapon = w; g2.deck = [1, 2, 3].map((i) => R('shan', 'heart', i));
    await g2.useSkillAction(q, { kind: 'skill', skill: 'zhiheng', cards: [b.id, w.id], targets: [], anyCards: true });
    const g3 = game([X('lijian'), X(), X()]); const d = g3.players[0]; d.hp = 1; const b3 = R('baiyinshizi', 'club', 1); d.hand = [b3]; g3.handler = auto((p2, r) => (r.type === 'response' ? null : undefined));
    await g3.useSkillAction(d, { kind: 'skill', skill: 'lijian', cards: [b3.id], targets: [1, 2] });
    t('T364', '弃手牌里的装备不触发枭姬/白银狮子', p.hand.length === 0 && q.hp === 1 && d.hp === 1, `结姻后手牌=${p.hand.length}（应0），制衡后体力=${q.hp}（应1），离间后体力=${d.hp}（应1）`);
  }
  // T365 / T366 连营：手牌里的装备也算手牌；使用最后一张手牌时立即触发
  {
    const g = game([X(), X('lianying')]); const s = R('sha', 'spade', 7); g.players[0].hand = [s]; g.players[0].gender = 'female'; g.players[0].equips.weapon = R('cixiong', 'spade', 2); g.players[1].hand = [R('renwang', 'club', 2)]; g.deck = [R('shan', 'heart', 1)];
    g.handler = auto((p, r) => (r.type === 'chooseOption' && /雌雄/.test(r.reason) ? 'discard' : r.type === 'response' ? null : undefined));
    await g.useCardAction(g.players[0], asCard([s], 'sha', [1]));
    t('T365', '弃掉最后一张手牌（装备牌）触发连营', g.players[1].hand.length === 1, `手牌=${g.players[1].hand.length}（应1）`);
    const g2 = game([X('lianying'), X()]); const w = R('wuzhong', 'heart', 7); g2.players[0].hand = [w]; g2.deck = [1, 2, 3, 4].map((i) => R('shan', 'heart', i));
    await g2.useCardAction(g2.players[0], asCard([w], 'wuzhong', [0]));
    t('T366', '用最后一张手牌【无中生有】：连营 1 + 无中 2', g2.players[0].hand.length === 3, `手牌=${g2.players[0].hand.length}（应3）`);
  }
  // T367 武将牌上的牌在阵亡时进弃牌堆
  {
    const g = game([X(), X('buqu')]); const z = g.players[1]; const a = R('sha', 'spade', 3), b = R('sha', 'club', 4);
    z.marks.buqu = [a]; z.marks.exile = [b]; z.hp = 0; z.maxHp = 1; g.deck = [R('sha', 'heart', 3)];
    await g.loseHp(z, 1, '测试');
    t('T367', '周泰阵亡后不屈牌进弃牌堆', !z.alive && at(g, a.id) === '弃牌堆' && at(g, b.id) === '弃牌堆', `${at(g, a.id)}；${at(g, b.id)}`);
  }
  // T368 / T369 / T370 判定区
  {
    const l = R('shandian', 'spade', 1); const g = game([X(), X('weimu'), X()]); g.players[0].judges = [l]; g.deck = [R('sha', 'heart', 1)];
    await g.phaseJudge(g.players[0]);
    const one = at(g, l.id); const l2 = R('shandian', 'spade', 1); const g2 = game([X(), X('weimu')]); g2.players[0].judges = [l2]; g2.deck = [R('sha', 'heart', 1)];
    await g2.phaseJudge(g2.players[0]);
    t('T368', '黑色【闪电】跳过帷幕；无合法角色时留在原处', one === '2判定区' && at(g2, l2.id) === '0判定区', `${one}（应2判定区）；${at(g2, l2.id)}（应0判定区）`);
    const g3 = game([X(), X()]); const lb = R('lebu', 'spade', 6), bl = R('bingliang', 'club', 4); g3.players[0].judges = [lb, bl]; g3.deck = [R('sha', 'heart', 1), R('sha', 'club', 1)];
    await g3.phaseJudge(g3.players[0]);
    t('T369', '后置入判定区的延时锦囊先判定', !g3.players[0].skip.play && !g3.players[0].skip.draw, `先判兵粮得♣、后判乐得♥：跳过摸牌=${!!g3.players[0].skip.draw} 跳过出牌=${!!g3.players[0].skip.play}（均应false）`);
    const g4 = game([X('qiaobian'), X(), X()]); const a = R('lebu', 'spade', 6), b = R('lebu', 'heart', 6), c = R('shan', 'heart', 2);
    g4.players[0].hand = [c]; g4.players[1].judges = [a]; g4.players[2].judges = [b]; let i = 0;
    g4.handler = auto((p, r) => (r.type === 'play' ? { kind: 'end' } : r.type === 'chooseTargets' ? (i++ ? [2] : [1]) : r.type === 'chooseCardFrom' ? { zone: 'judge', cardId: a.id } : undefined));
    await g4.phasePlay(g4.players[0]);
    t('T370', '巧变不能把【乐】移给已有【乐】的角色', g4.players[2].judges.length === 1 && at(g4, a.id) === '1判定区', `丙判定区=${g4.players[2].judges.length} 张（应1）`);
  }
  // T371 急袭不能对谦逊角色使用
  {
    const g = game([X('jixi'), X('qianxun')]); g.players[0].marks.tian = [R('sha', 'club', 9)]; g.players[1].hand = [R('sha', 'spade', 7)];
    const offer = g.buildPlayActions(g.players[0]).some((x) => x.skill === 'jixi');
    t('T371', '急袭（当【顺手牵羊】）不能指定谦逊角色', !offer, `入口=${offer}（应false）`);
  }
  // T372 行殇不含判定区
  {
    const g = game([X('xingshang'), X()]); const l = R('lebu', 'spade', 6), h = R('sha', 'spade', 7); g.players[1].judges = [l]; g.players[1].hand = [h]; g.players[1].hp = 1; g.handler = auto((p, r) => (r.type === 'response' ? null : undefined));
    await g.damage({ source: null, target: g.players[1], amount: 1 });
    t('T372', '行殇只获得手牌与装备', at(g, h.id) === '0手牌' && at(g, l.id) === '弃牌堆', `手牌在${at(g, h.id)}，乐在${at(g, l.id)}（应弃牌堆）`);
  }
  // T373 界烈弓的伤害 +1 不残留到下一张【杀】
  {
    const g = game([X('j_liegong'), X(), X()]); const s1 = R('sha', 'spade', 7), s2 = R('sha', 'spade', 8); g.players[0].hand = [s1]; g.players[2].hand = [s2]; g.players[1].hand = [R('shan', 'heart', 2), R('sha', 'heart', 3), R('sha', 'heart', 4)];
    let k = 0; g.handler = auto((p, r) => (r.need === 'shan' ? (k++ ? null : r.options[0]) : undefined));
    await g.useCardAction(g.players[0], asCard([s1], 'sha', [1])); g.currentSeat = 2;
    await g.useCardAction(g.players[2], asCard([s2], 'sha', [1]));
    t('T373', '界烈弓增伤被闪后不残留', g.players[1].hp === 3, `下一张别人的【杀】伤害=${4 - g.players[1].hp}（应1）`);
  }
  // T374 界谦逊移出的手牌：当前回合角色中途阵亡也归还
  {
    const g = game([X(), X('j_qianxun')]); const h = R('shan', 'heart', 5); g.players[1].marks.exile = [h];
    g.phaseStart = g.phaseJudge = g.phaseDraw = async () => {}; g.phasePlay = async (p) => { await g.kill(p, null); };
    await g.takeTurn();
    t('T374', '谦逊手牌在回合角色阵亡后归还', at(g, h.id) === '1手牌', at(g, h.id));
  }
  // T375 洗牌不丢弃牌堆里剩余的牌（荐言找不到类型时会提前洗牌）
  {
    const g = game([X('jianyan'), X()]); const left = R('guohe', 'spade', 4), basic = R('sha', 'club', 2); g.deck = [left]; g.discardPile = [basic];
    g.handler = auto((p, r) => (/声明/.test(r.reason || '') ? 'basic' : undefined));
    await g.useSkillAction(g.players[0], { kind: 'skill', skill: 'jianyan', cards: [], targets: [0] });
    t('T375', '牌堆未空时洗牌，剩余的牌不丢失', at(g, left.id) === '牌堆' && at(g, basic.id) === '0手牌', `剩余牌在${at(g, left.id)}（应牌堆）`);
  }
  // T376 / T377 供 AI 使用的公开信息
  {
    const g = game([X('mengjin'), X('fankui', 'ganglie', 'liuli'), X()]); const s = R('sha', 'spade', 7); g.players[0].hand = [s, R('tao', 'heart', 1)]; g.players[1].hand = [R('shan', 'heart', 2), R('tao', 'club', 2)]; g.players[0].equips.weapon = R('qinglong', 'spade', 5); g.players[0].hand.push(R('sha', 'club', 8));
    g.handler = auto((p, r) => (/流离/.test(r.reason || '') ? 'no' : /猛进/.test(r.reason || '') ? 'no' : undefined)); g.deck = [R('sha', 'club', 3)];
    await g.useCardAction(g.players[0], asCard([s], 'sha', [1])); await g.damage({ source: g.players[0], target: g.players[1], amount: 1 });
    const seat = (re) => (g._asks.find((r) => r.type === 'chooseOption' && re.test(r.reason || '')) || {}).otherSeat;
    const got = [seat(/流离/), seat(/猛进/), seat(/青龙/), seat(/是否发动【反馈】/), seat(/是否发动【刚烈】/)];
    t('T376', '询问带对方座位号 otherSeat', got.join() === '0,1,1,0,0', `流离/猛进/青龙/反馈/刚烈=${got}（应0,1,1,0,0）`);
    const g2 = game([X(), X()]); const gc = R('guohe', 'spade', 3); g2.players[0].hand = [gc]; g2.players[1].judges = [R('lebu', 'spade', 6)]; g2.players[1].hand = [R('shan', 'heart', 2)];
    g2.recent = []; g2.handler = auto((p, r) => (r.type === 'chooseCardFrom' ? { zone: 'judge', cardId: g2.players[1].judges[0].id } : r.type === 'response' ? null : undefined));
    await g2.useCardAction(g2.players[0], asCard([gc], 'guohe', [1]));
    const use = g2.recent.find((e) => e.kind === 'use'), dis = g2.recent.find((e) => e.kind === 'dismantle');
    t('T377', '拆/顺事件带取牌区域与判定区状态', !!use && use.judgeAtUse === true && !!dis && dis.seat === 0 && dis.target === 1 && dis.zone === 'judge' && dis.judgeBefore === true, JSON.stringify(dis || null) + ' judgeAtUse=' + (use && use.judgeAtUse));
  }

  // T378 拆/顺必须取一张：答案为空或无效时自动取牌，不能白用；反馈等「可以」类不受影响
  {
    const mk = async (as, setup, answer) => {
      const g = game([X(), X()]); const k = R(as, 'spade', 3); g.players[0].hand = [k]; setup(g.players[1]);
      g.handler = auto((p, r) => (r.type === 'chooseCardFrom' || r.type === 'chooseHiddenCard' ? answer : r.type === 'response' ? null : undefined));
      await g.useCardAction(g.players[0], asCard([k], as, [1]));
      return g;
    };
    const h = R('shan', 'heart', 2), w = R('zhangba', 'spade', 12), lb = R('lebu', 'spade', 6);
    const g1 = await mk('guohe', (q) => { q.hand = [h]; q.equips.weapon = w; }, null);
    const g2 = await mk('shunshou', (q) => { q.equips.weapon = w; }, { zone: 'hand', index: 0 });
    const g3 = await mk('guohe', (q) => { q.judges = [lb]; }, { zone: 'judge', cardId: -99 });
    const req = g1._asks.find((r) => r.type === 'chooseCardFrom');
    const g4 = game([X(), X('fankui')]); g4.players[0].hand = [R('sha', 'club', 3)];
    g4.handler = auto((p, r) => (r.type === 'chooseCardFrom' ? null : undefined));
    await g4.damage({ source: g4.players[0], target: g4.players[1], amount: 1 });
    const fk = g4._asks.find((r) => r.type === 'chooseCardFrom');
    t('T378', '拆/顺取牌必须选一张，取消时自动取牌', req.must === true && at(g1, h.id) === '弃牌堆' && at(g1, w.id) === '1装备' && at(g2, w.id) === '0手牌' && at(g3, lb.id) === '弃牌堆' && !!fk && !fk.must && g4.players[0].hand.length === 1,
      `must=${req.must}，过拆取消→手牌${at(g1, h.id)}，顺手无效→武器${at(g2, w.id)}，判定区→${at(g3, lb.id)}，反馈must=${!!(fk && fk.must)}（应false）`);
  }
  // T379 双雄 + 天妒：判定牌只获得一次；红颜 + 双雄：获得的是原花色的实体牌
  {
    const c = R('sha', 'club', 10); const g = game([X('tiandu', 'shuangxiong'), X()]); g.deck = [c]; g.handler = auto();
    await g.phaseDraw(g.players[0]);
    const s = R('sha', 'spade', 9); const g2 = game([X('hongyan', 'shuangxiong'), X()]); g2.deck = [s]; g2.handler = auto();
    await g2.phaseDraw(g2.players[0]); const got = g2.players[0].hand[0];
    t('T379', '双雄获得判定牌不重复、不改花色', g.players[0].hand.length === 1 && at(g, c.id) === '0手牌' && got && got.suit === 'spade' && at(g2, s.id) === '0手牌',
      `天妒双雄手牌=${g.players[0].hand.length}（应1），红颜双雄得到花色=${got && got.suit}（应spade），位置=${at(g2, s.id)}`);
  }

  // T380 延时锦囊在无懈询问期间已被弃置（涯角）：不能重复进弃牌堆
  {
    const lb = R('lebu', 'spade', 6), wx = R('wuxie', 'club', 12), top = R('sha', 'club', 9);
    const g = game([X(), X('j_yajiao')]); g.players[0].judges = [lb]; g.players[1].hand = [wx]; g.deck = [top];
    g.handler = auto((p, r) => (r.type === 'chooseTargets' ? [r.candidates[0]] : r.type === 'chooseCardFrom' ? { zone: 'judge', cardId: lb.id } : undefined));
    await g.phaseJudge(g.players[0]);
    t('T380', '判定牌在无懈询问期间被涯角弃置：只进弃牌堆一次', g._asks.some((r) => /涯角/.test(r.reason || '')) && at(g, lb.id) === '弃牌堆', at(g, lb.id));
  }

  // T381 最后一名角色阵亡（对局随即结束）也要有阵亡事件，否则没有阵亡语音；每人只推一次
  {
    const g = game([X(), X()], { mode: '1v1' }); g.players[0].role = 'loyalist'; g.players[1].role = 'rebel';
    g.checkWin = () => { g.over = true; };
    await g.kill(g.players[1], g.players[0]);
    const n = g.recent.filter((e) => e.kind === 'death' && e.seat === 1).length;
    t('T381', '决胜的阵亡也推 death 事件且只推一次', g.over && n === 1, `over=${g.over}，death 事件=${n}（应1）`);
  }

  // T382 突袭拿两个人的牌：一次发动只报一条，否则语音播两遍
  for (const id of ['tuxi', 'j_tuxi'].filter((k) => D.SKILLS[k])) {
    const g = game([X(id), X(), X()]); const p = g.players[0];
    g.players[1].hand = [R('sha', 'spade', 7)]; g.players[2].hand = [R('shan', 'heart', 2)];
    g.deck = [R('tao', 'heart', 3), R('tao', 'heart', 4)];
    g.handler = auto((pl, q) => (q.type === 'chooseOption' ? ((q.options.find((o) => o.id === 'yes' || o.id === '2') || q.options[0]).id) : q.type === 'chooseTargets' ? [1, 2] : undefined));
    await g.phaseDraw(p);
    const n = g.logs.filter((l) => l.type === 'skill' && /发动【突袭】/.test(l.text)).length;
    t('T382' + id, '突袭两个目标只报一次发动', n === 1 && !g.players[1].hand.length && !g.players[2].hand.length, `发动战报=${n}（应1），手牌=${p.hand.length}`);
  }

  // T383 「本回合不再问」：只收起用转化牌（蛊惑 / 看破）的无懈询问；真无懈、对自己生效、自己的锦囊被抵消都照常问；下回合恢复
  for (const sk of ['guhuo', 'kanpo']) {
    const g = game([X(sk), X(), X()]); const [me, a, b] = g.players;
    me.isHuman = true; g.turnCount = 5; me.hand = [R('sha', 'spade', 7)];
    let n = 0; g.handler = (pl, q) => { if (q.need === 'wuxie' && pl === me) { n++; return { mute: true }; } return null; };
    const ask = async (src, tgt, neg) => { const k = n; await g.askWuxie(me, R('guohe', 'spade', 3), tgt, !!neg, src); return n - k; };
    const first = await ask(a, b), again = await ask(b, a), self = await ask(a, me), mine = await ask(me, a, true);
    me.hand.push(R('wuxie', 'spade', 11)); const real = await ask(a, b); me.hand.pop();
    g.turnCount = 6; const next = await ask(a, b);
    t('T383' + sk, '本回合不再问转化无懈', first === 1 && again === 0 && self === 1 && mine === 1 && real === 1 && next === 1,
      `首次=${first} 再次=${again}(应0) 对自己=${self} 自己的牌被抵消=${mine} 有真无懈=${real} 下回合=${next}（其余应1）`);
  }

  // T384 夷灭发动要报技能名（否则没有语音和横幅）；不发动不报
  for (const yes of [true, false]) {
    const g = game([X('j_yimie'), X()]); const [p, q] = g.players; p.hp = p.maxHp = 3; q.hp = q.maxHp = 4;
    g.handler = auto((pl, r) => (/夷灭/.test(r.reason || '') ? (yes ? 'yes' : 'no') : undefined));
    await g.damage({ source: p, target: q, amount: 1 });
    const n = g.logs.filter((l) => l.type === 'skill' && /发动【夷灭】/.test(l.text)).length;
    t('T384' + (yes ? 'a' : 'b'), '夷灭' + (yes ? '发动报一次' : '不发动不报'), n === (yes ? 1 : 0), `战报=${n}`);
  }

  // T385 存档带上电脑的敌友判断：读档后的下一回合要和不读档时一模一样；对照组去掉这份记忆，必须不一样
  {
    const mk = (o) => { const g = new SGS.Game(Object.assign({ mode: '5p', cardPack: 'full', humanSeat: -1, onUpdate() {} }, o)); g.agents = [0, 1, 2, 3, 4].map((i) => new SGS.AI(g, i, { speed: 0 })); return g; };
    const strip = (s) => JSON.stringify(Object.assign({}, s, { logs: 0, players: s.players.map((p) => Object.assign({}, p, { candidates: 0 })) }));
    const saves = []; const g = mk({ seed: 500, onSnapshot(s) { if (!s.draft) saves.push(JSON.stringify(s)); } });
    await g.start();
    const next = async (raw, drop) => {
      const s = JSON.parse(raw), got = []; if (drop) { delete s.ai; s.recent = []; }
      const h = mk({ seed: s.seed, onSnapshot(x) { got.push(JSON.stringify(x)); if (got.length > 1) h.over = true; } });
      h.restore(s); await h.resume(); return got[1];
    };
    let n = 0, same = 0, lost = 0, bad = 0;
    for (let i = 4; i < saves.length - 1 && n < 16; i += 2) {
      n++; const want = JSON.parse(saves[i + 1]), full = await next(saves[i]), blank = await next(saves[i], true);
      if (full && strip(JSON.parse(full)) === strip(want)) same++;
      const cards = (x) => JSON.stringify([x.deck, x.discardPile, x.players.map((p) => [p.hp, p.hand])]);
      if (!blank) bad++; else if (cards(JSON.parse(blank)) !== cards(want)) lost++;
    }
    t('T385', '读档后电脑记得敌友', n >= 10 && same === n && lost > 0 && !bad, `抽查=${n} 一致=${same} 对照组走样=${lost}（应>0） 旧存档读不了=${bad}（应0）`);
  }

  // T386 损坏存档读档前就能认出来；完好的、没有电脑记忆的旧存档照常放行
  {
    const g = new SGS.Game({ mode: '5p', cardPack: 'full', humanSeat: -1, seed: 7, onUpdate() {}, onSnapshot(s) { if (!s.draft) { raw = raw || JSON.stringify(s); g.over = true; } } });
    let raw = null; g.agents = [0, 1, 2, 3, 4].map((i) => new SGS.AI(g, i, { speed: 0 })); await g.start();
    const ok = (fn) => { const s = JSON.parse(raw); fn(s); return SGS.validSnapshot(s); };
    const good = ok(() => {}) && ok((s) => { delete s.ai; delete s.recent; delete s.rngState; });
    const broken = { 模式未知: (s) => { s.mode = 'abc'; }, 少一人: (s) => { s.players.pop(); }, 座位越界: (s) => { s.currentSeat = 99; }, 缺武将: (s) => { s.players[2].general = null; }, 缺手牌: (s) => { delete s.players[1].hand; }, 缺牌堆: (s) => { delete s.deck; }, 体力不是数: (s) => { s.players[0].hp = null; } };
    const miss = Object.keys(broken).filter((k) => ok(broken[k])).concat(SGS.validSnapshot(null) || SGS.validSnapshot({}) ? ['空'] : []);
    t('T386', '损坏存档读档前认出', good && !miss.length, `完好放行=${good} 漏掉=${miss.join('、') || '无'}`);
  }

  const pass = results.filter((r) => r.pass).length;
  const fails = results.filter((r) => !r.pass);
  const total = results.length + skips.length;
  console.log('\nSUMMARY pass=' + pass + ' fail=' + fails.length + ' skip=' + skips.length + ' total=' + total);
  console.log('FAILED: ' + fails.map((r) => r.id).join(','));
  if (skips.length) console.log('SKIPPED: ' + skips.map((r) => r.id + '(' + r.detail + ')').join(','));
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e && e.stack || e); process.exit(2); });
