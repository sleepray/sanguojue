/* 三国杀 · 神武将技能扩展（a 组）—— 通过 Object.assign(Game.prototype, …) 挂载
 * 本文件仅实现：神关羽（武神 / 武魂）、神吕蒙（涉猎 / 攻心）
 * 全部通过包装既有原型方法实现，不修改 cards.js / skills.js / game.js。
 */
(function (global) {
  'use strict';
  const Game = global.SGS && global.SGS.Game;
  if (!Game) return;
  const D = global.SGS_DATA || {};
  const SKILLS = D.SKILLS || {};
  const SUITS = D.SUITS || {};
  const proto = Game.prototype;

  // 与 skills.js 内部 has() 同口径：锁定技不受「非锁定技失效」影响
  const has = (p, s) => !!(
    p && p.alive && p.skills && p.skills.includes(s)
    && !(p.flags && p.flags.noSkills && !(SKILLS[s] && SKILLS[s].locked))
  );
  const suitCn = (suit) => (SUITS[suit] && SUITS[suit].name) || '';

  // ===================== 武神（神关羽，锁定技） =====================
  // 官方：你的红桃手牌视为【杀】；你使用红桃【杀】无距离限制。
  // 1) 出牌阶段：为红桃手牌补一份「当【杀】使用」的动作（使用路径）
  const origBuildPlayActions = proto.buildPlayActions;
  proto.buildPlayActions = function (p) {
    const acts = origBuildPlayActions.apply(this, arguments);
    if (!has(p, 'shen_wushen') || (p.flags && p.flags.noHand)) return acts;
    const extra = [];
    const heartIds = new Set();
    for (const c of p.hand) {
      if (this.suitOf(p, c) !== 'heart') continue;
      heartIds.add(c.id);
      // 武神 II：红桃【杀】不计入每回合次数限制
      const a = this.cardActionFor(p, [c], 'sha', 'shen_wushen', { ignoreSlashLimit: true });
      if (!a) continue;
      a.key = 'a' + (acts.length + extra.length);
      extra.push(a);
    }
    // 红桃手牌「均视为【杀】」：不能再按原牌名装备/使用（FAQ：红桃【赤兔】只能当【杀】）；
    // 本体就是【杀】的红桃牌同样换成武神动作，否则拿不到「造成伤害后摸一张牌」
    const filtered = acts.filter((a) => !(a && a.kind === 'card' && Array.isArray(a.subcards) && a.subcards.length === 1
      && heartIds.has(a.subcards[0])));
    // 保持「结束出牌」恒为最后一个动作
    if (extra.length) {
      const endIdx = filtered.findIndex((a) => a && a.kind === 'end');
      filtered.splice(endIdx < 0 ? filtered.length : endIdx, 0, ...extra);
    }
    return filtered;
  };

  // 2) 距离：红桃【杀】（含红桃牌转化）无距离限制；普通【杀】仍按攻击范围
  const origLegalTargetsFor = proto.legalTargetsFor;
  proto.legalTargetsFor = function (p, asName, skill, cards) {
    const res = origLegalTargetsFor.apply(this, arguments) || [];
    if (!['sha', 'huosha', 'leisha'].includes(asName)) return res;
    if (!has(p, 'shen_wushen')) return res;
    const c0 = cards && cards[0];
    if (!c0 || this.suitOf(p, c0) !== 'heart') return res;
    const out = res.slice();
    for (const q of this.alivePlayers) {
      if (q.seat === p.seat || out.includes(q.seat)) continue;
      if (q.skills.includes('kongcheng') && q.hand.length === 0) continue; // 【空城】仍不可成为目标
      out.push(q.seat);
    }
    return out;
  };

  // 3) 响应路径：南蛮 / 决斗 / 借刀等「打出【杀】」时，红桃手牌可当【杀】打出
  const origShaOptions = proto.shaOptions;
  proto.shaOptions = function (p) {
    const orig = origShaOptions.apply(this, arguments) || [];
    if (!has(p, 'shen_wushen') || (p.flags && p.flags.noHand)) return orig;
    // 单张红桃手牌（含本体【杀】）统一按武神【杀】打出；丈八两张牌的方案不动
    const opts = orig.filter((o) => o.cardId2 != null || !this.lockedAsSha(p, p.hand.find((c) => c.id === o.cardId)));
    for (const c of p.hand) {
      if (this.suitOf(p, c) !== 'heart') continue;
      opts.push({ cardId: c.id, as: 'sha', skill: 'shen_wushen' });
    }
    return opts;
  };

  // ===================== 武魂（神关羽，锁定技） =====================
  // 官方：当你受到 1 点伤害后，伤害来源获得 1 枚「梦魇」标记；
  //       当你死亡时，令拥有最多「梦魇」标记的一名角色判定，
  //       若结果不为【桃】或【桃园结义】，该角色死亡。
  const addMengyan = (game, source, n) => {
    if (!source || !n || n <= 0) return;
    source.marks = source.marks || {};
    source.marks.mengyan = (source.marks.mengyan || 0) + n;
    game.log(`${game.nameOf(source)} 获得 ${n} 枚「梦魇」标记（共 ${source.marks.mengyan} 枚）`, 'skill');
    game.emit();
  };

  // 记录本次伤害的扣血前体力：引擎的 afterDamage 在 kill 之后才跑，
  // 致死伤害需要靠这个上下文在阵亡结算前补记标记，否则武魂选不到本次伤害来源。
  const origDamage = proto.damage;
  proto.damage = async function (opts) {
    const prev = this._shenHunCtx;
    const target = opts && opts.target;
    this._shenHunCtx = (target && opts.source)
      ? { target, source: opts.source, hpBefore: target.hp, marked: false }
      : null;
    try {
      return await origDamage.apply(this, arguments);
    } finally {
      this._shenHunCtx = prev;
    }
  };

  // 受到伤害后累加「梦魇」标记（每 1 点伤害 1 枚）
  const origAfterDamage = proto.afterDamage;
  proto.afterDamage = async function (source, target, amount, card, nature) {
    const ctx = this._shenHunCtx;
    const alreadyMarked = !!(ctx && ctx.marked && ctx.target === target && ctx.source === source);
    if (!this.over && !alreadyMarked && source && amount > 0 && has(target, 'shen_hun')) {
      addMengyan(this, source, amount);
    }
    // 武魂 II：神关羽造成伤害时，受伤角色也获得等量「梦魇」
    if (!this.over && source && target && source !== target && amount > 0 && has(source, 'shen_hun')) {
      addMengyan(this, target, amount);
    }
    return origAfterDamage.apply(this, arguments);
  };

  const origSkillTrigger = proto.skillTrigger; // 供下方 onDeath 钩子使用

  // 记录进入濒死时的体力：濒死中吃过【桃】仍阵亡时，不能按回复后的体力少算伤害点数
  const origDying = proto.dying;
  proto.dying = async function (p) {
    const ctx = this._shenHunCtx;
    if (ctx && ctx.target === p && ctx.hpDying == null) ctx.hpDying = p.hp;
    return origDying.apply(this, arguments);
  };

  // 死亡入口：阵亡前补记致死伤害的标记（afterDamage 在 kill 之后才跑）
  const origKill = proto.kill;
  proto.kill = async function (p, source) {
    if (!p || !p.alive) return origKill.apply(this, arguments);
    const isHun = has(p, 'shen_hun');
    const ctx = this._shenHunCtx;
    if (isHun && source && ctx && !ctx.marked && ctx.target === p && ctx.source === source) {
      const dmg = ctx.hpBefore - (ctx.hpDying == null ? p.hp : ctx.hpDying);
      if (dmg > 0) { addMengyan(this, source, dmg); ctx.marked = true; }
    }
    const res = await origKill.apply(this, arguments);
    // 兜底：若技能层未加载（没有 skillTrigger 钩子），阵亡后再结算一次
    if (typeof origSkillTrigger !== 'function' && isHun && !this._shenHunResolving && !this.over) {
      await this.shenHunResolve(p);
    }
    return res;
  };

  // 武魂的死亡结算挂在「死亡技能」阶段：kill() 内的 skillTrigger('onDeath') 早于
  // 行殇/奖惩/胜负判定，因此 1v1 中也能先结算武魂再结束对局。
  if (typeof origSkillTrigger === 'function') {
    proto.skillTrigger = async function (event, p, data) {
      const res = await origSkillTrigger.apply(this, arguments);
      // 递归保护：武魂判定致死时不再触发被判定者的武魂（单层结算）
      if (event === 'onDeath' && p && p.skills && p.skills.includes('shen_hun')
        && !this._shenHunResolving && !this.over) {
        await this.shenHunResolve(p);
      }
      return res;
    };
  }

  Object.assign(proto, {
    // 武魂的死亡结算
    async shenHunResolve(dead) {
      if (this.over || this._shenHunResolving || !dead) return;
      const cands = this.alivePlayers.filter((q) => q.seat !== dead.seat && q.marks && (q.marks.mengyan || 0) > 0);
      if (!cands.length) {
        this.log('【武魂】：没有角色拥有「梦魇」标记', 'skill');
        this.emit();
        return;
      }
      let max = 0;
      for (const q of cands) max = Math.max(max, q.marks.mengyan);
      // 官方：由神关羽（阵亡者）选择一名拥有最多「梦魇」的角色；并列时必须由神关羽一方选择
      const tied = cands.filter((q) => q.marks.mengyan === max);
      let who = tied[0];
      if (tied.length > 1) {
        let sel = null;
        try {
          sel = await this.askDead(dead, {
            type: 'chooseTargets', player: dead, candidates: tied.map((q) => q.seat), min: 1, max: 1,
            reason: '武魂：选择一名拥有最多「梦魇」的角色进行判定',
          });
        } catch (e) { sel = null; }
        const picked = Array.isArray(sel) && sel.length ? this.players[sel[0]] : null;
        if (picked && picked.alive) who = picked;
      }
      this.announceSkill(dead, '武魂', `，令拥有最多「梦魇」标记（${max} 枚）的 ${this.nameOf(who)} 判定`);
      this.emit();
      const j = await this.judge(who, '武魂');
      const card = j && j.card;
      if (!card) return;
      if (card.name === 'tao' || card.name === 'taoyuan') {
        this.log(`【武魂】：${this.nameOf(who)} 判定为 ${this.cardText(card)}，不受影响`, 'skill');
        this.emit();
        return;
      }
      this.log(`【武魂】：${this.nameOf(who)} 判定为 ${this.cardText(card)}，不为【桃】或【桃园结义】，阵亡`, 'skill');
      this.emit();
      if (!who.alive) return;
      this._shenHunResolving = true;
      try {
        await this.kill(who, dead);
      } finally {
        this._shenHunResolving = false;
      }
    },
  });

  // ===================== 涉猎（神吕蒙） =====================
  // 官方：摸牌阶段，你可以改为亮出牌堆顶 5 张牌，然后获得其中每种花色的牌各一张。
  // 接在 skillTrigger('drawPhase') 上：此时跳过判断、巧变 / 神速等「阶段开始」入口都已处理完
  const drawPhaseTrigger = proto.skillTrigger;
  proto.skillTrigger = async function (event, p) {
    if (event === 'drawPhase' && has(p, 'shen_shelie')) {
      const r = await this.askOption(
        p,
        '【涉猎】：是否改为亮出牌堆顶 5 张牌，获得其中每种花色的牌各一张？',
        ['yes', 'no'],
        ['发动涉猎', '正常摸牌']
      );
      if (r === 'yes') {
        await this.shenShelie(p);
        return true;
      }
    }
    return drawPhaseTrigger.apply(this, arguments);
  };

  Object.assign(proto, {
    async shenShelie(p) {
      this.phase = 'draw';
      this.emit();
      await this.pause(350);
      const cards = [];
      for (let i = 0; i < 5; i++) {
        if (this.deck.length === 0) this.reshuffle();
        if (this.deck.length === 0) break;
        cards.push(this.deck.pop());
      }
      if (!cards.length) {
        this.announceSkill(p, '涉猎', `时牌堆为空`);
        this.emit();
        return;
      }
      this.announceSkill(p, '涉猎', `亮出：${cards.map((c) => this.cardText(c)).join('、')}`);
      this.emit();
      // 按花色分组：每种花色各取一张（同花色多张时由发动者选择）
      const bySuit = new Map();
      for (const c of cards) {
        const su = this.suitOf(p, c) || c.suit;
        if (!bySuit.has(su)) bySuit.set(su, []);
        bySuit.get(su).push(c);
      }
      const gained = [];
      for (const [su, list] of bySuit) {
        let pick = list[0];
        if (list.length > 1) {
          const sel = await this.ask(p, {
            type: 'chooseCards', player: p,
            reason: `涉猎：选择获得其中一张${suitCn(su)}牌`,
            cards: list.slice(), min: 1, max: 1,
          });
          const id = sel && sel.length ? (sel[0] && typeof sel[0] === 'object' ? sel[0].id : sel[0]) : null;
          const chosen = id == null ? null : list.find((c) => c.id === id);
          if (chosen) pick = chosen;
        }
        gained.push(pick);
      }
      const rest = cards.filter((c) => gained.indexOf(c) < 0);
      for (const c of gained) { p.hand.push(c); this.afterCardGain(p, [c]); }
      if (rest.length) this.toDiscard(rest);
      this.log(
        `${this.nameOf(p)} 发动【涉猎】获得 ${gained.length} 张（${gained.map((c) => this.cardText(c)).join('、')}），其余 ${rest.length} 张置入弃牌堆`,
        'skill'
      );
      this.emit();
    },
  });

  // ===================== 攻心（神吕蒙） =====================
  // 官方：出牌阶段限一次，你可以观看一名其他角色的手牌，
  //       然后展示其中一张红桃牌，选择弃置之或置于牌堆顶。
  const origBuildSkillActions = proto.buildSkillActions;
  proto.buildSkillActions = function (p, push) {
    const res = origBuildSkillActions.apply(this, arguments);
    if (has(p, 'shen_gongxin') && !(p.used && p.used.shen_gongxin)) {
      const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
      if (cands.length) {
        push({
          kind: 'skill', skill: 'shen_gongxin',
          label: '攻心：观看一名其他角色的手牌，展示一张红桃牌弃置或置于牌堆顶',
          targetCandidates: cands, minTargets: 1, maxTargets: 1,
        });
      }
    }
    return res;
  };

  const origUseSkillAction = proto.useSkillAction;
  proto.useSkillAction = async function (p, act) {
    if (!act || act.skill !== 'shen_gongxin') return origUseSkillAction.apply(this, arguments);
    const t = this.players[(act.targets || [])[0]];
    if (!t || !t.alive) return;
    p.used = p.used || {};
    p.used.shen_gongxin = true;
    this.announceSkill(p, '攻心', `，观看 ${this.nameOf(t)} 的手牌`);
    this.emit();
    if (!t.hand.length) {
      this.log('【攻心】结算完毕', 'info');
      this.emit();
      return;
    }
    const hearts = t.hand.filter((c) => this.suitOf(t, c) === 'heart');
    if (!hearts.length && !p.isHuman) {
      this.log('【攻心】结算完毕', 'info');
      this.emit();
      return;
    }
    const sel = await this.ask(p, {
      type: 'chooseCards', player: p, reason: '攻心：可以展示一张红桃牌',
      cards: hearts.slice(), view: t.hand.slice(), min: 0, max: Math.min(1, hearts.length),
    });
    const id = sel && sel.length ? (sel[0] && typeof sel[0] === 'object' ? sel[0].id : sel[0]) : null;
    const c = id == null ? null : hearts.find((x) => x.id === id);
    if (!c) return; // 取消选择则不处理
    const opt = await this.askOption(
      p,
      `【攻心】：展示 ${this.cardText(c)}，弃置此牌还是置于牌堆顶？`,
      ['discard', 'top'],
      ['弃置', '置于牌堆顶']
    );
    t.hand = t.hand.filter((x) => x.id !== c.id);
    // 牌堆顶 = 数组末尾（drawCards / judge 都用 deck.pop()）
    if (opt === 'top') this.deck.push(c);
    else this.toDiscard([c]);
    // 无论弃置还是置顶，目标都失去了这张手牌
    await this.afterLoseCards(t, [c], true);
    this.log(
      `${this.nameOf(p)} 发动【攻心】：${opt === 'top' ? '将 ' + this.cardText(c) + ' 置于牌堆顶' : '弃置 ' + this.cardText(c)}`,
      'skill'
    );
    this.emit();
  };
})(typeof window !== 'undefined' ? window : globalThis);
