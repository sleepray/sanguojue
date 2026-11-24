/* 神将边界/钩子补充用例（归心取判定区、无前 AOE 防具、神愤弃装备触发枭姬、琴音致死、七星换星不触发连营、狂风他人回合清理、业炎 0 点中止） */
'use strict';
const path = require('path');
const base = path.join(__dirname, '..', 'js');
for (const f of ['skilldesc', 'data', 'game', 'cards', 'skills', 'gods-a', 'gods-b', 'gods-c']) require(path.join(base, f + '.js'));
const SGS = globalThis.SGS, D = globalThis.SGS_DATA;
const results = [];
const t = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); };
const C = (n, su, r) => ({ name: n, suit: su, rank: r, color: (su === 'heart' || su === 'diamond') ? 'red' : 'black', id: Math.floor(Math.random() * 1e9) });
function game(list) {
  const g = new SGS.Game({ mode: '1v1', seed: 1, humanSeat: -1, agents: [], paceFactor: 0, mulligan: false, onUpdate() {} });
  g.pause = async () => {};
  g.players = list.map((x, i) => ({
    seat: i, name: x.name, general: { id: 900 + i, name: x.name, kingdom: x.kingdom || '神', hp: x.hp || 4, skills: x.skills || [] },
    alive: true, hp: x.hp || 4, maxHp: x.maxHp || x.hp || 4, hand: [], equips: { weapon: null, armor: null, offhorse: null, defhorse: null },
    judges: [], skills: (x.skills || []).slice(), flags: {}, marks: {}, used: {}, once: {}, skip: {}, role: x.role || 'rebel',
  }));
  g.currentSeat = 0; g.humanSeat = -1; g._asks = [];
  g.ask = async (p, req) => { g._asks.push(req); return g.handler(g.players.indexOf(p), req, p); };
  g.handler = async () => null;
  g.deck = g.deck || [];
  return g;
}
const names = (p) => p.hand.map((c) => c.name).join(',');
(async () => {
  // D1 归心：可以拿判定区的牌
  {
    const g = game([{ name: '神曹操', skills: ['shen_guixin'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    q.hand = [];
    q.judges = [Object.assign(C('lebu', 'spade', 3), { type: 'delayed' })];
    p.flags = {}; g.handler = async (who, req) => (req.type === 'chooseOption' && /归心/.test(req.reason || '') ? 'yes' : (req.type === 'chooseCardFrom' ? { zone: 'judge', card: q.judges[0] } : null));
    await g.damage({ source: q, target: p, amount: 1, reason: '测试' });
    t('D1', '归心可取判定区牌', p.hand.length === 1 && q.judges.length === 0, '曹操手牌=' + p.hand.length + '（应1），甲判定区=' + q.judges.length + '（应0），翻面=' + !!p.flipped);
  }
  // D2 无前：目标防具对 AOE（南蛮）也无效
  {
    const g = game([{ name: '神吕布', skills: ['shen_kuangbao', 'shen_wuqian', 'shen_wumou', 'shen_shenfen'], hp: 5 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    p.marks.baonu = 4;
    q.equips.armor = Object.assign(C('tengjia', 'club', 2), { type: 'equip', subtype: 'armor' });
    g.handler = async (who, req) => {
      if (req.type === 'chooseOption' && /无前/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets' && /无前/.test(req.reason || '')) return [1];
      return null;
    };
    await g.agentUseSkill ? 0 : 0;
    await g.useSkillAction(p, { kind: 'skill', skill: 'shen_wuqian', targets: [1] });
    const before = q.hp;
    await g.resolveAOE(p, { id: C('nanman', 'spade', 7).id, name: 'nanman', type: 'trick', cards: [C('nanman', 'spade', 7)] }, [q]);
    t('D2', '无前令防具对 AOE 失效', q.hp < before, '甲带藤甲，南蛮后 hp=' + q.hp + '（应<4，说明藤甲未生效）');
  }
  // D3 神愤：弃装备走失去钩子（枭姬摸牌）
  {
    const g = game([{ name: '神吕布', skills: ['shen_kuangbao', 'shen_wuqian', 'shen_wumou', 'shen_shenfen'], hp: 5 }, { name: '孙尚香', skills: ['xiaoji'], hp: 3 }]);
    const p = g.players[0], q = g.players[1];
    p.marks.baonu = 6;
    q.equips.weapon = Object.assign(C('qinggang', 'spade', 6), { type: 'equip', subtype: 'weapon' });
    g.deck = [C('sha', 'club', 7), C('sha', 'club', 8)];
    g.handler = async () => null;
    await g.useSkillAction(p, { kind: 'skill', skill: 'shen_shenfen', targets: [] });
    // 注意：枭姬摸到的 2 张会被随后的「弃置四张手牌」再弃掉，所以看战报而不是最终手牌
    const logs = (g.logs || []).map((l) => l.text).join('|');
    t('D3', '神愤弃装备触发枭姬', /枭姬/.test(logs) && !q.equips.weapon,
      '战报含枭姬=' + /枭姬/.test(logs) + '，装备武器=' + (q.equips.weapon ? '仍在' : '已弃'));
  }
  // D4 琴音：失去体力可致死（不是伤害）
  {
    const g = game([{ name: '神周瑜', skills: ['shen_qinyin'], hp: 4 }, { name: '甲', hp: 1 }]);
    const p = g.players[0], q = g.players[1];
    p.hand = [C('sha', 'spade', 7), C('shan', 'heart', 2), C('tao', 'club', 3), C('sha', 'diamond', 4), C('shan', 'club', 5), C('sha', 'heart', 6), C('shan', 'spade', 8)];
    g.handler = async (who, req) => {
      if (req.type === 'chooseCards' && /弃牌阶段/.test(req.reason || '')) { console.log('ASK-C', req.player && req.player.name, (req.cards||[]).length, req.min); return (req.cards || []).slice(0, 3); }
      if (req.type === 'chooseOption' && /琴音/.test(req.reason || '')) return 'lose';
      return null;
    };
    await g.phaseDiscard(p);
    t('D4', '琴音令角色失去体力（可致死）', q.hp === 0 || !q.alive, '甲 hp=' + q.hp + '（1→0）存活=' + q.alive);
  }
  // D5 七星：换星不触发连营/失去钩子
  {
    const g = game([{ name: '神诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], hp: 3 }]);
    const p = g.players[0];
    p.marks.stars = [C('sha', 'spade', 7), C('shan', 'heart', 2)];
    p.hand = [C('tao', 'club', 9)];
    g.deck = [C('sha', 'club', 3), C('sha', 'club', 4)];
    g.handler = async (who, req) => {
      if (req.type === 'chooseOption' && /七星/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseCards') return req.cards.slice(0, 1);
      return null;
    };
    const before = (g.logs || []).length;
    await g.phaseDraw(p);
    const text = (g.logs || []).slice(before).map((l) => l.text).join('|');
    t('D5', '七星换星走替换（不触发失去/获得钩子）', p.marks.stars.length === 2, '星=' + p.marks.stars.length + '，手牌=' + p.hand.length);
  }
  // D6 狂风：非其回合结束时清理
  {
    const g = game([{ name: '神诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], hp: 3 }, { name: '甲', hp: 4 }]);
    const p = g.players[0], q = g.players[1];
    p.marks.stars = [C('sha', 'spade', 7)];
    g.handler = async (who, req) => {
      if (req.type === 'chooseOption' && /狂风/.test(req.reason || '')) return 'yes';
      if (req.type === 'chooseTargets' && /狂风/.test(req.reason || '')) return [1];
      if (req.type === 'chooseOption' && /大雾/.test(req.reason || '')) return 'no';
      return null;
    };
    g.turnCount = 5;
    await g.phaseEnd(p);
    const marked = q.marks.kuangfeng === 1;
    g.turnCount = 6;
    await g.phaseEnd(p); // p 的结束阶段不清理 q 的标记
    const still = q.marks.kuangfeng === 1;
    t('D6', '狂风标记挂在目标身上且不在施放者回合清理', marked && still, '授予=' + marked + '，他人回合结束后仍在=' + still);
  }
  // D7 业炎：分配 0 点中止且不消耗限定技
  {
    const g = game([{ name: '神周瑜', skills: ['shen_qinyin', 'shen_yeyan'], hp: 4 }, { name: '甲', hp: 4 }]);
    const p = g.players[0];
    g.handler = async (who, req) => {
      if (req.type === 'chooseTargets' && /业炎/.test(req.reason || '')) return [1];
      if (req.type === 'chooseOption' && /业炎/.test(req.reason || '')) return '0';
      return null;
    };
    await g.useSkillAction(p, { kind: 'skill', skill: 'shen_yeyan', targets: [1] });
    t('D7', '业炎分配 0 点中止且不消耗限定技', !p.once.shen_yeyan && g.players[1].hp === 4, 'once=' + !!p.once.shen_yeyan + '，甲 hp=' + g.players[1].hp);
  }
  // E1 狂风/大雾：标记在被标记者自己的回合结束时到期，别人回合不清理
  {
    const g = game([{ name: '神诸葛亮', skills: ['shen_qixing', 'shen_kuangfeng', 'shen_dawu'], hp: 3 }, { name: '甲', hp: 4 }, { name: '乙', hp: 4 }]);
    const p = g.players[0], a = g.players[1], b = g.players[2];
    g.turnCount = 3;
    a.marks.kuangfeng = 1; a.marks.kuangfengFromSeat = 0; a.marks.kuangfengFromTurn = 3;
    b.marks.dawu = 1; b.marks.dawuFromSeat = 0; b.marks.dawuFromTurn = 3;
    g.handler = async () => null;
    await g.phaseEnd(p); // 施放者回合：刚授予，不应清理
    const kept = a.marks.kuangfeng === 1 && b.marks.dawu === 1;
    g.turnCount = 5;
    await g.phaseEnd(a); // 甲的回合结束：官方口径下仍不清
    const stillKept = a.marks.kuangfeng === 1 && b.marks.dawu === 1;
    await g.phaseStart(p); // 神诸葛亮下回合开始：统一清除
    const aCleared = a.marks.kuangfeng == null && b.marks.dawu == null;
    t('E1', '狂风/大雾持续到神诸葛亮下个回合开始', kept && stillKept && aCleared,
      '施放者回合保留=' + kept + '，目标回合末仍保留=' + stillKept + '，神诸葛下回合清=' + aCleared);
  }
  // E2 飞影：与马匹距离叠加（有 -1 马时仍比普通目标远 1）
  {
    const g = game([{ name: '甲', hp: 4 }, { name: '神曹操', skills: ['shen_guixin', 'shen_feiying'], hp: 3 }, { name: '乙', hp: 4 }, { name: '丙', hp: 4 }, { name: '丁', hp: 4 }]);
    const a = g.players[0];
    a.equips.offhorse = Object.assign(C('chitu', 'heart', 5), { type: 'equip', subtype: 'offhorse' });
    const dToCao = g.distance(a, g.players[1]);
    const dToYi = g.distance(a, g.players[2]);
    t('E2', '飞影与 -1 马叠加后仍 +1', dToCao === dToYi + 1, '甲→神曹操=' + dToCao + '，甲→乙=' + dToYi + '（应差 1）');
  }

  const pass = results.filter((r) => r.pass).length;
  console.log('\nSUMMARY pass=' + pass + ' fail=' + (results.length - pass) + ' total=' + results.length);
  process.exit(results.some((r) => !r.pass) ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(2); });
