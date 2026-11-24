/* 临时自测：神关羽（武神/武魂）、神吕蒙（涉猎/攻心）
 * 用法：node /tmp/gods-a-test.js
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');
const base = path.join(ROOT, 'js');
require(path.join(base, 'skilldesc.js'));
require(path.join(base, 'data.js'));
require(path.join(base, 'game.js'));
require(path.join(base, 'cards.js'));
require(path.join(base, 'skills.js'));
require(path.join(base, 'gods-a.js'));
require(path.join(base, 'gods-b.js'));
require(path.join(base, 'gods-c.js'));
require(path.join(base, 'gods-a.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;

let seq = 5000;
const C = (name, suit, rank) => {
  const def = D.CARDS[name];
  return { id: seq++, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: D.SUITS[suit].color, nature: def.nature || 'normal' };
};
function P(spec, seat) {
  const maxHp = spec.maxHp == null ? 4 : spec.maxHp;
  return {
    seat, name: spec.name || ('P' + seat), role: spec.role || 'loyalist', isHuman: false,
    general: { id: 900 + seat, name: spec.name || ('P' + seat), kingdom: '神', gender: 'male', hp: maxHp, skills: (spec.skills || []).slice(), pack: 'x' },
    kingdom: '神', gender: 'male',
    hp: spec.hp == null ? maxHp : spec.hp, maxHp, alive: true,
    hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null }, judges: [],
    flags: {}, used: {}, once: {}, chained: false, flipped: false, marks: {}, skip: {},
    revealed: false, givenRende: 0, slashCount: 0, skills: (spec.skills || []).slice(),
  };
}
function game(specs) {
  const g = new SGS.Game({ mode: '1v1', seed: 42, humanSeat: -1, onUpdate() {} });
  g.players = specs.map((s, i) => P(s, i));
  g.currentSeat = 0; g.deck = []; g.discardPile = []; g.table = []; g.logs = [];
  g.pause = async () => {};
  g.handler = async () => null;
  g.ask = async (p, req) => {
    if (!p || !p.alive) return null;
    req.player = p; g.pendingRequest = req;
    let r;
    try { r = await g.handler(p, req); } finally { g.pendingRequest = null; }
    if (req.type === 'chooseCards' && Array.isArray(r)) {
      const pool = (req.cards || []).slice();
      r = r.map((x) => (x && typeof x === 'object') ? x : (pool.find((c) => c.id === x) || null)).filter(Boolean);
    }
    return r;
  };
  g.emit = () => {};
  g.askDead = async (p, req) => { req.player = p; return g.handler(p, req); };
  return g;
}
let pass = 0, fail = 0;
function t(name, cond, detail) {
  if (cond) pass++; else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name} :: ${detail}`);
}
const suitsOf = (p) => [...new Set(p.hand.map((c) => c.suit))].join(',');

(async () => {
  // ---------- T1 武神：红桃闪当杀 + 无距离；黑桃杀仍受距离限制 ----------
  {
    const g = game([
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 },
      { name: '甲' }, { name: '乙' }, { name: '丙' },
    ]);
    const p0 = g.players[0];
    const heartShan = C('shan', 'heart', 2);
    const spadeSha = C('sha', 'spade', 7);
    const heartSha = C('sha', 'heart', 10);
    p0.hand = [heartShan, spadeSha, heartSha];
    const acts = g.buildPlayActions(p0);
    const ws = acts.find((a) => a.kind === 'card' && a.as === 'sha' && a.skill === 'shen_wushen' && a.subcards[0] === heartShan.id);
    const ns = acts.find((a) => a.kind === 'card' && a.as === 'sha' && a.subcards[0] === spadeSha.id);
    t('武神 红桃闪可当【杀】使用', !!ws, `动作存在=${!!ws}，标签=${ws ? ws.label : '无'}`);
    t('武神 红桃杀无距离限制', !!ws && ws.targetCandidates.includes(2), `目标候选=${ws ? JSON.stringify(ws.targetCandidates) : '无'}（含距离2的座位2）`);
    t('普通【杀】仍受距离限制', !!ns && !ns.targetCandidates.includes(2), `黑桃杀候选=${ns ? JSON.stringify(ns.targetCandidates) : '无'}（不含距离2的座位2）`);
    const hs = acts.find((a) => a.kind === 'card' && a.as === 'sha' && a.subcards[0] === heartSha.id);
    t('武神 本体红桃【杀】同样无距离', !!hs && hs.targetCandidates.includes(2), `红桃杀候选=${hs ? JSON.stringify(hs.targetCandidates) : '无'}（含座位2）`);
    t('武神 动作插入到「结束出牌」之前', acts.length > 0 && acts[acts.length - 1].kind === 'end' && acts.some((a) => a.skill === 'shen_wushen') && acts.indexOf(ws) < acts.length - 1, `动作数=${acts.length}，末位=${acts[acts.length - 1].kind}`);
  }

  // ---------- T2 武神：打出路径（南蛮/决斗响应） ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲' }]);
    const p0 = g.players[0];
    const heartTao = C('tao', 'heart', 3);
    const spadeSha = C('sha', 'spade', 9);
    p0.hand = [heartTao, spadeSha];
    const opts = g.shaOptions(p0);
    const heartOpt = opts.find((o) => o.cardId === heartTao.id);
    const shaOpt = opts.find((o) => o.cardId === spadeSha.id);
    t('武神 红桃手牌可当【杀】打出', !!heartOpt && heartOpt.as === 'sha' && heartOpt.skill === 'shen_wushen', `红桃选项=${JSON.stringify(heartOpt)}`);
    t('武神 本体【杀】仍按原样打出', !!shaOpt && shaOpt.as === 'sha' && !shaOpt.skill, `黑桃杀选项=${JSON.stringify(shaOpt)}`);
  }

  // ---------- T3 武魂：受到伤害给来源加「梦魇」 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲' }, { name: '乙' }]);
    await g.damage({ source: g.players[1], target: g.players[0], amount: 2 });
    const marks = g.players[1].marks.mengyan || 0;
    t('武魂 受伤 2 点给来源 2 枚标记', marks === 2 && g.players[0].hp === 3, `来源标记=${marks}，神关羽 hp=${g.players[0].hp}（应 3）`);
  }

  // ---------- T4 武魂：致死伤害也记标记，判定非桃 -> 判定者死亡 ----------
  {
    const g = game([
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 1 },
      { name: '甲' }, { name: '乙' }, { name: '丙' },
    ]);
    const p0 = g.players[0], p1 = g.players[1];
    g.deck = [C('sha', 'club', 5)]; // deck.pop() = 牌堆顶 = 梅花杀
    await g.damage({ source: p1, target: p0, amount: 2 });
    t('武魂 致死伤害也补记标记', (p1.marks.mengyan || 0) === 2, `来源标记=${p1.marks.mengyan || 0}（应 2）`);
    t('武魂 判定非【桃】/【桃园结义】则死亡', !p0.alive && !p1.alive, `神关羽存活=${p0.alive}，甲存活=${p1.alive}（均应 false）`);
    t('武魂 记录判定与死亡日志', g.logs.some((l) => /【武魂】/.test(l.text)) && g.logs.some((l) => /阵亡/.test(l.text)), `武魂日志=${g.logs.filter((l) => /【武魂】/.test(l.text)).map((l) => l.text).join(' | ')}`);
  }

  // ---------- T5 武魂：判定为【桃】则不死亡 ----------
  {
    const g = game([
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 1 },
      { name: '甲' }, { name: '乙' }, { name: '丙' },
    ]);
    const p0 = g.players[0], p1 = g.players[1];
    g.deck = [C('tao', 'heart', 3)]; // 判定为桃
    await g.damage({ source: p1, target: p0, amount: 1 });
    t('武魂 判定为【桃】时判定者存活', !p0.alive && p1.alive, `神关羽存活=${p0.alive}（应 false），甲存活=${p1.alive}（应 true）`);
  }

  // ---------- T6 武魂：无人有标记时安全空过 ----------
  {
    const g = game([
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 1 },
      { name: '甲' }, { name: '乙' },
    ]);
    await g.damage({ source: null, target: g.players[0], amount: 1 });
    t('武魂 无标记时不判定不崩溃', !g.players[0].alive && g.logs.some((l) => /没有角色拥有「梦魇」标记/.test(l.text)), `日志=${g.logs.filter((l) => /武魂/.test(l.text)).map((l) => l.text).join(' | ')}`);
  }

  // ---------- T7 武魂：双神关羽不无限递归 ----------
  {
    const g = game([
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 1 },
      { name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 },
      { name: '乙' }, { name: '丙' },
    ]);
    const p0 = g.players[0], p1 = g.players[1];
    g.deck = [C('sha', 'spade', 8)];
    await g.damage({ source: p1, target: p0, amount: 1 });
    t('武魂 判定致死不再连锁（单层结算）', !p0.alive && !p1.alive && g.players[2].alive && g.players[3].alive, `存活=${g.players.map((p) => p.alive).join(',')}`);
  }

  // ---------- T8 涉猎：亮 5 张，每花色各得一张，其余弃置 ----------
  {
    const g = game([{ name: '神吕蒙', skills: ['shen_shelie', 'shen_gongxin'], hp: 4 }, { name: '甲' }]);
    const p0 = g.players[0];
    const c1 = C('tao', 'heart', 2), c2 = C('tao', 'heart', 3), c3 = C('shan', 'diamond', 4),
      c4 = C('sha', 'club', 5), c5 = C('sha', 'spade', 6);
    g.deck = [c1, c2, c3, c4, c5];
    g.handler = async (p, req) => {
      if (req.type === 'chooseOption' && /涉猎/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return [req.cards[0].id];
      return null;
    };
    await g.phaseDraw(p0);
    t('涉猎 获得每种花色各一张', p0.hand.length === 4 && new Set(p0.hand.map((c) => c.suit)).size === 4, `手牌=${p0.hand.length} 张，花色=${suitsOf(p0)}`);
    t('涉猎 其余牌置入弃牌堆', g.discardPile.length === 1, `弃牌=${g.discardPile.length} 张（应 1）`);
    t('涉猎 日志亮出 5 张', g.logs.some((l) => /发动【涉猎】亮出/.test(l.text)), `日志=${g.logs.filter((l) => /涉猎/.test(l.text)).map((l) => l.text).join(' | ')}`);
  }

  // ---------- T9 涉猎：AI 返回 null 时按不发动处理，正常摸 2 ----------
  {
    const g = game([{ name: '神吕蒙', skills: ['shen_shelie', 'shen_gongxin'], hp: 4 }, { name: '甲' }]);
    const p0 = g.players[0];
    p0.duelFirstDraw = true; // 排除 1v1 一号位首回合少摸一张的规则
    g.deck = [C('sha', 'spade', 1), C('shan', 'diamond', 2), C('sha', 'club', 3)];
    g.handler = async () => null;
    await g.phaseDraw(p0);
    t('涉猎 无应答时回退正常摸牌', p0.hand.length === 2, `手牌=${p0.hand.length}（应 2）`);
  }

  // ---------- T10 攻心：入口 + 弃置 ----------
  {
    const g = game([{ name: '神吕蒙', skills: ['shen_shelie', 'shen_gongxin'], hp: 4 }, { name: '甲' }, { name: '乙' }]);
    const p0 = g.players[0], p1 = g.players[1];
    const heartTao = C('tao', 'heart', 3), clubSha = C('sha', 'club', 7);
    p1.hand = [heartTao, clubSha];
    const acts = [];
    g.buildSkillActions(p0, (a) => acts.push(a));
    const ga = acts.find((a) => a.skill === 'shen_gongxin');
    t('攻心 出牌阶段出现技能入口', !!ga && ga.targetCandidates.includes(1), `入口=${!!ga} 候选=${ga ? JSON.stringify(ga.targetCandidates) : '无'}`);
    g.handler = async (p, req) => {
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseOption') return 'discard';
      return null;
    };
    await g.useSkillAction(p0, { kind: 'skill', skill: 'shen_gongxin', targets: [1] });
    t('攻心 展示红桃并弃置', p0.used.shen_gongxin === true && p1.hand.length === 1 && g.discardPile.some((c) => c.id === heartTao.id),
      `used=${p0.used.shen_gongxin} 目标手牌=${p1.hand.length} 弃牌含红桃=${g.discardPile.some((c) => c.id === heartTao.id)}`);
  }

  // ---------- T11 攻心：置于牌堆顶 ----------
  {
    const g = game([{ name: '神吕蒙', skills: ['shen_shelie', 'shen_gongxin'], hp: 4 }, { name: '甲' }]);
    const p0 = g.players[0], p1 = g.players[1];
    const heartTao = C('tao', 'heart', 4);
    p1.hand = [heartTao, C('sha', 'club', 8)];
    g.handler = async (p, req) => {
      if (req.type === 'chooseCards') return [req.cards[0].id];
      if (req.type === 'chooseOption') return 'top';
      return null;
    };
    await g.useSkillAction(p0, { kind: 'skill', skill: 'shen_gongxin', targets: [1] });
    const top = g.deck[g.deck.length - 1];
    t('攻心 红桃牌置于牌堆顶', !!top && top.id === heartTao.id && !g.discardPile.some((c) => c.id === heartTao.id),
      `牌堆顶=${top ? top.name + '/' + top.suit : '空'} 弃牌堆=${g.discardPile.length}`);
    const acts2 = [];
    g.buildSkillActions(p0, (a) => acts2.push(a));
    t('攻心 每回合限一次', !acts2.some((a) => a.skill === 'shen_gongxin'), `再次入口=${acts2.some((a) => a.skill === 'shen_gongxin')}（应 false）`);
  }

  // ---------- T12 攻心：目标无手牌 / 无红桃时不崩溃 ----------
  {
    const g = game([{ name: '神吕蒙', skills: ['shen_shelie', 'shen_gongxin'], hp: 4 }, { name: '甲' }]);
    const p0 = g.players[0], p1 = g.players[1];
    let ok = true;
    try {
      p1.hand = [];
      await g.useSkillAction(p0, { kind: 'skill', skill: 'shen_gongxin', targets: [1] });
      p1.hand = [C('sha', 'club', 9)];
      await g.useSkillAction(p0, { kind: 'skill', skill: 'shen_gongxin', targets: [1] });
    } catch (e) { ok = false; console.log('  异常：' + (e && e.stack || e)); }
    const settled = g.logs.filter((l) => /【攻心】结算完毕/.test(l.text)).length;
    t('攻心 目标无手牌/无红桃时安全返回（不泄露手牌）', ok && settled === 2 && !g.logs.some((l) => /手牌：/.test(l.text)),
      `未抛异常=${ok} 结算=${settled}（应2） 日志=${g.logs.filter((l) => /攻心/.test(l.text)).map((l) => l.text).join(' | ')}`);
  }

  // ---------- T13 武魂 1v1：已满足游戏结束条件时不能发动（官方 FAQ） ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 1 }, { name: '甲' }]);
    g.deck = [C('sha', 'club', 5)];
    await g.damage({ source: g.players[1], target: g.players[0], amount: 1 });
    t('武魂 已结束的对局不能发动', !g.players[0].alive && g.players[1].alive && g.over === true && !g.logs.some((l) => /【武魂】/.test(l.text)),
      `神关羽存活=${g.players[0].alive} 甲存活=${g.players[1].alive} over=${g.over} 有武魂=${g.logs.some((l) => /【武魂】/.test(l.text))}`);
  }

  // ---------- T14 武魂：并列最多「梦魇」时由神关羽选择 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲' }, { name: '乙' }]);
    const dead = g.players[0], a = g.players[1], b = g.players[2];
    dead.alive = false;
    a.marks.mengyan = 3; b.marks.mengyan = 3;
    let chose = null;
    g.handler = async (pl, req) => {
      if (req.type === 'chooseTargets' && /武魂/.test(req.reason || '')) { chose = b.seat; return [b.seat]; }
      return null;
    };
    g.deck = [C('tao', 'heart', 3)];
    g.judge = async () => ({ card: C('tao', 'heart', 3) });
    await g.shenHunResolve(dead);
    t('武魂 并列由神关羽选择', chose === b.seat, `选择目标=${chose}（应${b.seat}，而非按座位取甲）`);
  }

  // ---------- 武神 II：红桃杀无次数限制 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲' }]);
    const p = g.players[0];
    p.hand = [C('sha', 'heart', 7)];
    p.slashCount = 1; // 本回合已使用过一张杀
    const acts = g.buildPlayActions(p);
    const asSha = acts.filter((a) => a && a.as === 'sha' && (a.subcards || []).length === 1 && a.subcards[0] === p.hand[0].id);
    t('武神 红桃杀不受次数限制', asSha.length === 1, `用杀次数=1 时仍可出红桃杀：动作数=${asSha.length}（应1）`);
    // 普通黑杀仍受次数限制
    p.hand = [C('sha', 'spade', 8)];
    const acts2 = g.buildPlayActions(p);
    t('武神 普通杀仍受次数限制', !acts2.some((a) => a && a.as === 'sha'), '黑杀动作数=' + acts2.filter((a) => a && a.as === 'sha').length + '（应0）');
  }

  // ---------- 武神 II：红桃杀造成伤害后摸一张 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲', hp: 2 }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('sha', 'heart', 7)];
    g.deck = [C('tao', 'club', 2), C('shan', 'club', 3)];
    g.handler = async (pl, req) => {
      if (req.type === 'chooseOption' && /青龙/.test(req.reason || '')) return 'no';
      return null;
    };
    const before = p.hand.length;
    await g.useVirtualCard(p, [p.hand[0]], 'sha', 'shen_wushen', [q]);
    t('武神 红桃杀伤害后摸牌', p.hand.length === 1 && q.hp === 1,
      `手牌 ${before}→${p.hand.length}（用1摸1应1），目标 hp=${q.hp}（应1）`);
  }

  // ---------- 武神 II：红桃装备牌只能当杀，不能装备 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲' }]);
    const p = g.players[0];
    const bagua = C('bagua', 'heart', 2);
    p.hand = [bagua];
    const acts = g.buildPlayActions(p);
    t('武神 红桃装备不能装备', !acts.some((a) => a && a.as === 'bagua') && acts.some((a) => a && a.as === 'sha'),
      '含装备动作=' + acts.some((a) => a && a.as === 'bagua') + '，含当杀=' + acts.some((a) => a && a.as === 'sha'));
  }

  // ---------- 武魂 II：神关羽造成伤害也给受伤角色梦魇 ----------
  {
    const g = game([{ name: '神关羽', skills: ['shen_wushen', 'shen_hun'], hp: 5 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    await g.damage({ source: p, target: q, amount: 2, reason: '测试' });
    t('武魂 造成伤害也给梦魇', (q.marks.mengyan || 0) === 2 && (p.marks.mengyan || 0) === 0,
      `甲梦魇=${q.marks.mengyan}（应2），神关羽梦魇=${p.marks.mengyan || 0}（应0）`);
  }

  console.log(`\nSUMMARY pass=${pass} fail=${fail} total=${pass + fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
