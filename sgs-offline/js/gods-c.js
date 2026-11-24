/* 三国杀 · 神武将技能扩展（c 组）—— 通过包装 Game.prototype 挂载
 * 神曹操（205）：归心 shen_guixin / 飞影 shen_feiying
 * 神吕布（206）：狂暴 shen_kuangbao / 无谋 shen_wumou / 无前 shen_wuqian / 神愤 shen_shenfen
 * 约束：只改本文件，引擎（game.js / cards.js / skills.js）、数据与 UI 均不修改。
 */
(function (global) {
  'use strict';
  const Game = global.SGS && global.SGS.Game;
  if (!Game) return;
  const proto = Game.prototype;
  const D = global.SGS_DATA || {};
  const CARDS = D.CARDS || {};
  const MARKS = 'baonu'; // 「暴怒」标记

  const marksOf = (p) => (p && p.marks ? (p.marks[MARKS] || 0) : 0);
  // 与 skills.js 的 has() 同口径：锁定技无视「非锁定技失效」，主动技受其影响
  const hasSkill = (p, s) => !!(p && p.alive && Array.isArray(p.skills) && p.skills.includes(s));
  const hasActiveSkill = (p, s) => hasSkill(p, s) && !(p.flags && p.flags.noSkills);
  const livePlayers = (game) => (game.players || []).filter((q) => q && q.alive);

  function addBaonu(game, p, n) {
    if (!p || !p.alive || n <= 0) return;
    p.marks = p.marks || {};
    p.marks[MARKS] = (p.marks[MARKS] || 0) + n;
    game.log(`${game.nameOf(p)} 获得 ${n} 枚「暴怒」（当前 ${p.marks[MARKS]}）`, 'skill');
    game.emit();
  }

  // ================= 飞影（锁定技）=================
  // 官方：其他角色计算与你的距离 +1。包装在最外层，座次/坐骑/马术修正之后再 +1。
  const origDistance = proto.distance;
  proto.distance = function (from, to) {
    const d = origDistance.apply(this, arguments);
    if (!from || !to || from.seat === to.seat || d <= 0) return d;
    if (to.skills && to.skills.includes('shen_feiying')) return d + 1;
    return d;
  };

  // ================= 狂暴（锁定技）=================
  // 官方：游戏开始时获得 2 枚「暴怒」；每造成或受到 1 点伤害后获得 1 枚。
  // 引擎的「游戏开始时」发放点是 initGeneral（game.js:402-415，袭爵在 410 行同样在此发标记）；
  // Game.prototype.start 的最后一个 await 是 runLoop（game.js:553），整局结束才返回，不能在那里发。
  const origInitGeneral = proto.initGeneral;
  proto.initGeneral = function (p, g) {
    const r = origInitGeneral.apply(this, arguments);
    if (p && p.skills && p.skills.includes('shen_kuangbao')) {
      p.flags = p.flags || {};
      if (!p.flags.shenBaonuInit) {
        p.flags.shenBaonuInit = true;
        addBaonu(this, p, 2);
      }
    }
    return r;
  };

  // ================= 归心（主动）：受到 1 点伤害后，获得每名其他角色区域里一张牌，然后翻面 =================
  async function doGuixin(game, p) {
    const others = livePlayers(game).filter((q) => q.seat !== p.seat && game.allCardsOf(q).length);
    let gained = 0;
    for (const q of others) {
      if (!q.alive) continue;
      // 官方：随机获得每名其他角色区域里的一张牌（不由神曹操挑选）
      const equipBefore = Object.values(q.equips || {}).filter(Boolean);
      const handBefore = q.hand.length;
      const judgeBefore = (q.judges || []).slice();
      const pool = [...q.hand, ...Object.values(q.equips || {}).filter(Boolean), ...(q.judges || [])];
      if (!pool.length) continue;
      const picked = pool[game.rand(pool.length)];
      if (!picked) continue;
      // removeAnyCard 只覆盖手牌/装备区；判定区的牌要单独移出
      if (judgeBefore.indexOf(picked) >= 0) q.judges = q.judges.filter((c) => c.id !== picked.id);
      else game.removeAnyCard(q, picked.id);
      game.gainSpecific(p, picked);
      await game.afterLoseCards(q, [picked], q.hand.length === handBefore - 1, judgeBefore.indexOf(picked) >= 0, equipBefore.indexOf(picked) >= 0);
      gained += 1;
    }
    p.flipped = !p.flipped;
    game.log(`${game.nameOf(p)} 发动【归心】获得 ${gained} 张牌，然后翻面${p.flipped ? '（背面朝上，将跳过下个回合）' : ''}`, 'skill');
    game.emit();
  }

  // ================= 无谋（锁定技）=================
  // 官方：当你使用非延时锦囊牌时，你须弃置 1 枚「暴怒」标记或失去 1 点体力。
  async function payWumouCost(game, p) {
    p.marks = p.marks || {};
    const n = p.marks[MARKS] || 0;
    // 官方「你选择一项」：即使有标记也可以选择失去体力保标记；没有标记时只能失血
    let choice = 'hp';
    if (n > 0) {
      choice = await game.askOption(p, '【无谋】：请选择一项（移去 1 枚「暴怒」标记 / 失去 1 点体力）', ['mark', 'hp'], ['移去 1 枚「暴怒」', '失去 1 点体力']);
    }
    if (choice === 'mark' && (p.marks[MARKS] || 0) > 0) {
      p.marks[MARKS] -= 1;
      game.log(`${game.nameOf(p)} 触发【无谋】移去 1 枚「暴怒」（剩余 ${p.marks[MARKS]}）`, 'skill');
      game.emit();
      return;
    }
    game.log(`${game.nameOf(p)} 触发【无谋】，失去 1 点体力`, 'skill');
    game.emit();
    await game.loseHp(p, 1, '无谋');
  }

  // 统一入口：任何「使用普通锦囊牌」路径都会触发（含无懈可击、转化锦囊）
  if (Game.registerHook) {
    Game.registerHook('cardUsed', async (g, p, vc) => {
      if (!p || !p.alive || !vc || !hasSkill(p, 'shen_wumou')) return;
      const def = CARDS[vc.name];
      const isRecast = vc.name === 'tiesuo' && (!vc.cards || !vc.cards.length);
      if (def && def.type === 'trick' && def.type !== 'delayed' && !isRecast) await payWumouCost(g, p);
    });
  }

  // ================= 无前（主动）=================
  // 官方：出牌阶段，你可以弃置 2 枚「暴怒」并选择一名角色，直到回合结束，
  // 你拥有【无双】且该角色的防具无效。
  async function doWuqian(game, p, act) {
    const seats = (act && act.targets) || [];
    const t = seats.map((s) => game.players[s]).filter((q) => q && q.alive)[0];
    if (!t) return;
    if (marksOf(p) < 2) {
      game.log(`${game.nameOf(p)} 的「暴怒」不足 2 枚，【无前】未发动`, 'info');
      return;
    }
    p.marks[MARKS] -= 2;
    p.flags = p.flags || {};
    // 你拥有【无双】直到回合结束：临时加入技能表，回合结束由 takeTurn 包装移除。
    // （resolveSlash 的闪数与 resolveDuel 的杀数都直接读 skills.includes('wushuang')）
    if (!p.skills.includes('wushuang')) {
      p.skills.push('wushuang');
      p.flags.shenWuqianWushuang = true;
    }
    // 该角色的防具无效直到回合结束：标记 + 在防具结算点临时隐藏装备区里的防具
    t.flags = t.flags || {};
    t.flags.armorDisabledTurn = game.turnCount;
    game.log(`${game.nameOf(p)} 发动【无前】：弃置 2 枚「暴怒」（剩余 ${p.marks[MARKS]}），本回合拥有【无双】，${game.nameOf(t)} 的防具无效`, 'skill');
    game.emit();
  }

  // 回合结束清理「无前」的临时效果
  function cleanupTurnEffects(game) {
    for (const q of (game.players || [])) {
      if (!q || !q.flags) continue;
      if (q.flags.shenWuqianWushuang) {
        q.skills = (q.skills || []).filter((s) => s !== 'wushuang');
        delete q.flags.shenWuqianWushuang;
      }
      delete q.flags.armorDisabledTurn;
    }
  }

  // 无前只持续到神吕布的「出牌阶段」结束（FAQ：第一个回合获得的无双下回合失效）
  const origPhasePlay = proto.phasePlay;
  proto.phasePlay = async function () {
    try {
      return await origPhasePlay.apply(this, arguments);
    } finally {
      cleanupTurnEffects(this);
    }
  };

  // 兜底：任何提前结束/跳过的回合也在 takeTurn 收尾清理，避免临时无双泄漏
  const origTakeTurnGuixin = proto.takeTurn;
  proto.takeTurn = async function () {
    try {
      return await origTakeTurnGuixin.apply(this, arguments);
    } finally {
      cleanupTurnEffects(this);
    }
  };

  // —— 防具无效：在引擎读 equips.armor 的三处结算前临时隐藏，结算后放回 ——
  // 不能走「摘下装备」方案：那会触发枭姬/白银狮子等失去装备钩子，与官方「防具无效」不符。
  function hideArmorOf(game, q, stashed) {
    if (!q || !q.alive || !q.flags || q.flags.armorDisabledTurn !== game.turnCount) return;
    if (!q.equips || !q.equips.armor || q._armorStash) return; // 嵌套调用时已隐藏
    q._armorStash = q.equips.armor;
    q.equips.armor = null;
    stashed.push(q);
  }
  function restoreArmor(stashed) {
    for (const q of stashed) {
      if (q._armorStash) { q.equips.armor = q._armorStash; q._armorStash = null; }
    }
  }

  // 杀：仁王盾/藤甲判定 + 八卦阵询问（askForShan）
  const origResolveSlash = proto.resolveSlash;
  proto.resolveSlash = async function (p, vc, targets) {
    const stashed = [];
    for (const q of (targets || [])) hideArmorOf(this, q, stashed);
    try {
      return await origResolveSlash.apply(this, arguments);
    } finally {
      restoreArmor(stashed);
    }
  };

  // 南蛮/万箭：藤甲免疫
  if (typeof proto.resolveAOE === 'function') {
    const origResolveAOE = proto.resolveAOE;
    proto.resolveAOE = async function (p, vc, targets) {
      const stashed = [];
      for (const q of (targets || [])) hideArmorOf(this, q, stashed);
      try {
        return await origResolveAOE.apply(this, arguments);
      } finally {
        restoreArmor(stashed);
      }
    };
  }

  // 伤害：藤甲火焰 +1、白银狮子伤害至多 1
  const origDamage = proto.damage;
  proto.damage = async function (opts) {
    const stashed = [];
    hideArmorOf(this, opts && opts.target, stashed);
    try {
      return await origDamage.apply(this, arguments);
    } finally {
      restoreArmor(stashed);
    }
  };

  // ================= 神愤（主动，出牌阶段限一次）=================
  // 官方：弃置 6 枚「暴怒」，对所有其他角色各造成 1 点伤害，
  // 然后所有其他角色弃置装备区里的所有牌，再弃置四张手牌，最后你翻面。
  async function discardHandForShenfen(game, q) {
    const n = Math.min(4, q.hand.length);
    if (!n) return;
    const pool = q.hand.slice();
    const sel = await game.ask(q, { type: 'chooseCards', player: q, reason: `神愤：弃置 ${n} 张手牌`, cards: pool, min: n, max: n });
    const picked = [];
    for (const x of (Array.isArray(sel) ? sel : [])) {
      const c = pool.find((y) => y.id === (x && x.id != null ? x.id : x));
      if (c && !picked.some((z) => z.id === c.id)) picked.push(c);
    }
    // 强制弃置：AI/界面未给出足够选择时按手牌顺序补齐，保证结算不中断
    for (const c of pool) {
      if (picked.length >= n) break;
      if (!picked.some((z) => z.id === c.id)) picked.push(c);
    }
    const lost = picked.slice(0, n);
    if (!lost.length) return;
    const ids = new Set(lost.map((c) => c.id));
    q.hand = q.hand.filter((c) => !ids.has(c.id));
    game.toDiscard(lost);
    await game.afterLoseCards(q, lost, true);
    game.log(`${game.nameOf(q)} 因【神愤】弃置 ${lost.length} 张手牌`, 'skill');
    game.emit();
  }

  async function doShenfen(game, p) {
    p.used = p.used || {};
    if (p.used.shen_shenfen) {
      game.log(`【神愤】本回合已发动过`, 'info');
      return;
    }
    if (marksOf(p) < 6) {
      game.log(`${game.nameOf(p)} 的「暴怒」不足 6 枚，【神愤】未发动`, 'info');
      return;
    }
    p.marks[MARKS] -= 6;
    p.used.shen_shenfen = true;
    game.log(`${game.nameOf(p)} 发动【神愤】：弃置 6 枚「暴怒」（剩余 ${p.marks[MARKS]}）`, 'skill');
    game.emit();
    const others = livePlayers(game).filter((q) => q.seat !== p.seat).slice();
    // 1) 对所有其他角色各造成 1 点伤害
    for (const q of others) {
      if (game.over || !p.alive) return;
      if (!q.alive) continue;
      await game.damage({ source: p, target: q, amount: 1, nature: 'normal', reason: '神愤' });
    }
    if (game.over || !p.alive) return;
    // 2) 所有其他角色弃置装备区里的所有牌
    let discardedAny = false;
    for (const q of others) {
      if (!q.alive || !q.equips) continue;
      const lost = Object.values(q.equips).filter(Boolean);
      if (!lost.length) continue;
      discardedAny = true;
      for (const k of Object.keys(q.equips)) q.equips[k] = null;
      game.toDiscard(lost);
      await game.afterLoseCards(q, lost, false, false, true);
      game.log(`${game.nameOf(q)} 因【神愤】弃置装备区的 ${lost.length} 张牌`, 'skill');
      game.emit();
    }
    // 3) 所有其他角色弃置四张手牌（不足则全弃）
    for (const q of others) {
      if (!q.alive || !q.hand.length) continue;
      const before = q.hand.length;
      await discardHandForShenfen(game, q);
      if (q.hand.length < before) discardedAny = true;
    }
    // 4) 最后你翻面（官方「若如此做」：没有任何角色弃牌时不翻面）
    if (!discardedAny) {
      game.log('【神愤】：其他角色均无牌可弃，不翻面', 'info');
      game.emit();
      return;
    }
    p.flipped = !p.flipped;
    game.log(`${game.nameOf(p)} 因【神愤】翻面${p.flipped ? '（背面朝上，将跳过下个回合）' : ''}`, 'skill');
    game.emit();
  }

  // ================= 出牌阶段入口：无前 / 神愤 =================
  const origBuildSkillActions = proto.buildSkillActions;
  proto.buildSkillActions = function (p, push) {
    origBuildSkillActions.apply(this, arguments);
    if (!p || !p.alive || typeof push !== 'function') return;
    if (hasActiveSkill(p, 'shen_wuqian') && marksOf(p) >= 2) {
      push({
        kind: 'skill', skill: 'shen_wuqian',
        label: '无前：弃 2 枚「暴怒」，本回合拥有【无双】且一名角色的防具无效',
        targetCandidates: livePlayers(this).filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1,
      });
    }
    if (hasActiveSkill(p, 'shen_shenfen') && !(p.used && p.used.shen_shenfen) && marksOf(p) >= 6) {
      push({
        kind: 'skill', skill: 'shen_shenfen',
        label: '神愤：弃 6 枚「暴怒」，对所有其他角色各造成 1 点伤害，然后其弃置装备与四张手牌，最后你翻面',
      });
    }
  };

  const origUseSkillAction = proto.useSkillAction;
  proto.useSkillAction = async function (p, act) {
    const S = act && act.skill;
    if (S === 'shen_wuqian') return doWuqian(this, p, act);
    if (S === 'shen_shenfen') return doShenfen(this, p);
    return origUseSkillAction.apply(this, arguments);
  };

  const origDying = proto.dying;
  proto.dying = async function (p, source) {
    if (p && p.flags) p.flags._guixinDyingThisDamage = true;
    return origDying.apply(this, arguments);
  };

  const origDamageGuixin = proto.damage;
  proto.damage = async function (opts) {
    const t = opts && opts.target;
    if (t && t.flags) delete t.flags._guixinDyingThisDamage;
    try {
      return await origDamageGuixin.apply(this, arguments);
    } finally {
      if (t && t.flags) delete t.flags._guixinDyingThisDamage;
    }
  };

  // ================= 伤害后：狂暴 / 归心 =================
  const origAfterDamage = proto.afterDamage;
  proto.afterDamage = async function (source, target, amount, card, nature) {
    const ret = await origAfterDamage.apply(this, arguments);
    if (this.over) return ret;
    const points = Math.max(1, Number(amount) || 1);
    // 狂暴：每点伤害，来源与目标各获得 1 枚「暴怒」（来源可为目标已阵亡的伤害）
    if (source && source.alive && hasSkill(source, 'shen_kuangbao')) addBaonu(this, source, points);
    if (target && target.alive && hasSkill(target, 'shen_kuangbao')) addBaonu(this, target, points);
    // 归心：官方「受到 1 点伤害后」，每点询问一次；本次伤害中进入濒死（即使被救回）不发动
    const wentDying = !!(target && target.flags && target.flags._guixinDyingThisDamage);
    if (target && target.flags) delete target.flags._guixinDyingThisDamage;
    if (target && target.alive && !wentDying && hasActiveSkill(target, 'shen_guixin')) {
      for (let i = 0; i < points; i++) {
        if (!target.alive || this.over) break;
        const n = points > 1 ? `（${i + 1}/${points}）` : '';
        const r = await this.askOption(target, `【归心】：是否获得每名其他角色区域里的一张牌，然后翻面？${n}`, ['yes', 'no'], ['发动', '不发动']);
        if (r !== 'yes') break;
        await doGuixin(this, target);
      }
    }
    return ret;
  };
})(typeof window !== 'undefined' ? window : globalThis);
