/* 三国杀 · 神武将技能扩展（b 组）—— 通过包装 Game.prototype 上已有的方法接入
 *   神周瑜（203）：琴音 / 业炎（限定技）
 *   神诸葛亮（204）：七星 / 狂风 / 大雾
 * 只改本文件：不新增数据、不改引擎、不改 UI；所有询问都走 this.ask / this.askOption。
 */
(function (global) {
  'use strict';
  const Game = global.SGS && global.SGS.Game;
  if (!Game) return;
  const proto = Game.prototype;

  // ---------------- 通用小工具 ----------------
  // 技能是否可用：存活 + 拥有 + 未被「义绝/铁骑」类效果封锁
  function hasSkill(p, id) {
    return !!(p && p.alive && p.skills && p.skills.includes(id) && !(p.flags && p.flags.noSkills));
  }
  // 「星」存放于 p.marks.stars；始终返回数组，避免过期清理把它设成 undefined
  function starsOf(p) {
    if (!p) return [];
    if (!p.marks) p.marks = {};
    if (!Array.isArray(p.marks.stars)) p.marks.stars = [];
    return p.marks.stars;
  }
  // 狂风 / 大雾：官方持续到「神诸葛亮的下个回合开始」。
  // 授予时记录来源座位与回合序号；到来源的下个回合开始时统一清除。
  // 神诸葛亮阵亡时（force）立即清除：FAQ「神诸葛死亡则狂风大雾效果即刻消失」。
  proto.clearShenMarksForOwner = function (p, force) {
    if (!p || !p.marks || this.over) return;
    const NAMES = { kuangfeng: '狂风', dawu: '大雾' };
    for (const q of this.players) {
      if (!q || !q.marks) continue;
      for (const key of Object.keys(NAMES)) {
        if (!q.marks[key]) continue;
        if (q.marks[key + 'FromSeat'] !== p.seat) continue;
        if (!force && (q.marks[key + 'FromTurn'] || 0) >= this.turnCount) continue;
        delete q.marks[key];
        delete q.marks[key + 'FromSeat'];
        delete q.marks[key + 'FromTurn'];
        this.log(`${this.nameOf(q)} 的「${NAMES[key]}」标记消失`, 'info');
      }
    }
  };

  // =====================================================================
  // 琴音（神周瑜）：一次弃置至少两张手牌后，令所有角色各回复 / 各失去 1 点体力
  // =====================================================================
  proto.shenQinyin = async function (p) {
    if (!p || !p.alive || this.over) return false;
    const pick = await this.askOption(
      p,
      '【琴音】：是否令所有角色各回复 1 点体力，或令所有角色各失去 1 点体力？',
      ['heal', 'lose', 'no'], ['所有角色各回复 1 点体力', '所有角色各失去 1 点体力', '不发动'],
    );
    // 超时 / AI 未给出有效选择（null、undefined、空串）一律视为不发动
    if (pick !== 'heal' && pick !== 'lose') return false;
    if (this.over) return false;
    if (pick === 'heal') {
      let n = 0;
      for (const q of this.aliveOrder(p.seat, true)) { // 从神周瑜起按座次结算
        if (!q.alive || this.over) continue;
        if (q.hp >= q.maxHp) continue;
        if (await this.recover(q, 1, p, '琴音')) n += 1;
      }
      this.announceSkill(p, '琴音', `：所有角色各回复 1 点体力（实际回复 ${n} 名角色）`);
    } else {
      // 「失去体力」用 loseHp，不是 damage：不触发伤害/防具/狂风大雾等结算
      let n = 0;
      for (const q of this.aliveOrder(p.seat, true)) { // 从神周瑜起按座次结算
        if (!q.alive) continue;
        if (this.over) break;
        await this.loseHp(q, 1, '琴音');
        n += 1;
      }
      this.announceSkill(p, '琴音', `：所有角色各失去 1 点体力（${n} 名角色）`);
    }
    this.emit();
    return true;
  };

  // 琴音只在弃牌阶段结束时结算（由 game.js phaseDiscard 尾部调用），
  // 其他任何失去手牌的路径（过拆/顺手/神愤/业炎代价等）都不触发。
  proto.shenQinyinEnd = async function (p) {
    if (!p || !p.alive || this.over || !p.flags) return false;
    const n = p.flags.discardPhaseHandLost || 0;
    p.flags.discardPhaseHandLost = 0;
    if (n >= 2 && hasSkill(p, 'shen_qinyin')) return this.shenQinyin(p);
    return false;
  };

  // =====================================================================
  // 业炎（神周瑜，限定技）：出牌阶段，选 1~3 名角色分配至多共 3 点火焰伤害；
  // 若对一名角色分配 ≥2 点，须先弃 4 张不同花色手牌并失去 3 点体力。
  // =====================================================================
  // 取 4 张不同花色的手牌（花色走 suitOf，兼容红颜等改花色技能）；不足 4 张返回不足量
  proto.shenYeyanCostCards = function (p) {
    const used = new Set();
    const out = [];
    for (const c of (p.hand || [])) {
      const s = (typeof this.suitOf === 'function') ? this.suitOf(p, c) : (c && c.suit);
      if (!s || used.has(s)) continue;
      used.add(s);
      out.push(c);
      if (out.length >= 4) break;
    }
    return out;
  };

  proto.shenYeyan = async function (p, act) {
    if (!p || !p.alive || this.over) return;
    if ((p.once && p.once.shen_yeyan) || (p.used && p.used.shen_yeyan)) {
      this.log('【业炎】本局已经发动过（限定技）', 'info');
      return;
    }
    const cands = this.alivePlayers.filter((q) => q.seat !== p.seat);
    if (!cands.length) return;
    let chosen = ((act && act.targets) || [])
      .map((s) => this.players[s])
      .filter((q) => q && q.alive && q.seat !== p.seat)
      .filter((q, i, arr) => arr.findIndex((x) => x.seat === q.seat) === i)
      .slice(0, 3);
    if (!chosen.length) {
      const ts = await this.ask(p, {
        type: 'chooseTargets', player: p, min: 1, max: Math.min(3, cands.length),
        candidates: cands.map((q) => q.seat),
        reason: '业炎：选择一至三名角色，分配至多 3 点火焰伤害',
      });
      chosen = (ts || [])
        .map((s) => this.players[s])
        .filter((q) => q && q.alive && q.seat !== p.seat)
        .filter((q, i, arr) => arr.findIndex((x) => x.seat === q.seat) === i)
        .slice(0, 3);
    }
    if (!chosen.length) { this.log('【业炎】：未选择目标，取消发动', 'info'); return; }
    // FAQ：业炎伤害从神周瑜起按行动顺序结算，与点选目标的先后无关
    chosen = this.aliveOrder(p.seat).filter((q) => chosen.includes(q));

    // 逐目标分配点数（总和 ≤3）。选项按 1..n 再 0 排列：AI 无对应分支时默认取首项，
    // 会自然选择「每名目标各 1 点」，不会因为默认 0 点而白废限定技。
    let remain = 3;
    const alloc = [];
    for (const q of chosen) {
      if (remain <= 0) { alloc.push(0); continue; }
      const maxN = Math.min(remain, 3);
      const ids = [];
      const labels = [];
      for (let n = 1; n <= maxN; n++) {
        ids.push(String(n));
        labels.push(`分配 ${n} 点火焰伤害`);
      }
      ids.push('0');
      labels.push('不分配伤害');
      const v = await this.askOption(
        p, `【业炎】：为 ${this.nameOf(q)} 分配几点伤害？（剩余 ${remain} 点）`, ids, labels,
      );
      const n = (v == null || v === '') ? 0 : Math.max(0, Math.min(maxN, Math.floor(Number(v)) || 0));
      alloc.push(n);
      remain -= n;
    }
    let total = alloc.reduce((a, b) => a + b, 0);
    if (total <= 0) { this.log('【业炎】：未分配伤害，取消发动', 'info'); this.emit(); return; }

    // 代价校验：任一目标 ≥2 点 → 需要 4 张不同花色手牌；不足则整次中止、不消耗限定技
    let needCost = alloc.some((n) => n >= 2);
    let cost = [];
    // 官方：付不出代价就不能那样分配，但仍可每名角色各 1 点（回退，而非整次取消）
    const fallbackAlloc = () => {
      for (let i = 0; i < alloc.length; i++) alloc[i] = Math.min(1, alloc[i] || 0);
      needCost = false;
      this.log('【业炎】：无法支付 4 花色 + 失去 3 点体力，改为每名目标至多 1 点', 'info');
    };
    if (needCost) {
      // 官方：弃置四种花色的手牌各一张——由玩家自己选，不由引擎自动挑
      const suitsInHand = new Set((p.hand || []).map((c) => this.suitOf(p, c)).filter(Boolean));
      if (suitsInHand.size < 4) {
        fallbackAlloc();
      }
      for (let attempt = 0; needCost && attempt < 3 && !cost.length; attempt++) {
        const pool = (p.hand || []).slice();
        const sel = await this.ask(p, {
          type: 'chooseCards', player: p, cards: pool, min: 4, max: 4,
          reason: '业炎：弃置四种花色的手牌各一张（共 4 张）',
        });
        const picked = (Array.isArray(sel) ? sel : [])
          .map((x) => this.findCard ? this.findCard(p, x && x.id != null ? x.id : x) : x)
          .filter(Boolean);
        const suits = new Set(picked.map((c) => this.suitOf(p, c)));
        if (picked.length === 4 && suits.size === 4) cost = picked;
        else if (attempt < 2) this.log('业炎：需要四种不同花色的手牌各一张，请重新选择', 'info');
      }
      if (needCost && cost.length < 4) fallbackAlloc();
    }
    total = alloc.reduce((a, b) => a + b, 0);

    // 通过校验后才消耗限定技：used 供本回合动作过滤，once 供「每局一次」的永久判断
    p.used.shen_yeyan = true;
    if (!p.once) p.once = {};
    p.once.shen_yeyan = true;

    if (needCost) {
      const moved = this.removeFromHand(p, cost.map((c) => c.id));
      this.toDiscard(moved);
      this.announceSkill(p, '业炎', `：弃置 4 张不同花色的手牌（${moved.map((c) => this.cardText(c)).join('、')}）`);
      // 弃 4 张手牌走失去钩子（连营等仍触发；琴音只在弃牌阶段结束时结算）
      await this.afterLoseCards(p, moved, true);
      if (this.over) { this.emit(); return; }
      if (p.alive) await this.loseHp(p, 3, '业炎');
      if (this.over) { this.emit(); return; }
    } else {
      this.announceSkill(p, '业炎', `：向 ${chosen.length} 名角色分配共 ${total} 点火焰伤害`);
    }

    for (let i = 0; i < chosen.length; i++) {
      const n = alloc[i] || 0;
      const q = chosen[i];
      if (n <= 0 || !q || !q.alive) continue;
      if (this.over) break;
      await this.damage({ source: p, target: q, amount: n, nature: 'fire', reason: '业炎' });
    }
    this.emit();
  };

  const origBuildSkillActions = proto.buildSkillActions;
  proto.buildSkillActions = function (p, push) {
    if (typeof origBuildSkillActions === 'function') origBuildSkillActions.apply(this, arguments);
    if (!p || !p.alive || typeof push !== 'function') return;
    if (!hasSkill(p, 'shen_yeyan')) return;
    if ((p.once && p.once.shen_yeyan) || (p.used && p.used.shen_yeyan)) return;
    const cands = this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat);
    if (!cands.length) return;
    push({
      kind: 'skill', skill: 'shen_yeyan',
      label: '业炎（限定技）：分配至多3点火焰伤害',
      targetCandidates: cands, minTargets: 1, maxTargets: Math.min(3, cands.length),
    });
  };

  const origUseSkillAction = proto.useSkillAction;
  proto.useSkillAction = function (p, act) {
    if (act && act.skill === 'shen_yeyan') return this.shenYeyan(p, act);
    if (typeof origUseSkillAction === 'function') return origUseSkillAction.apply(this, arguments);
    return undefined;
  };

  // =====================================================================
  // 七星（神诸葛亮）：游戏开始时牌堆顶 7 张扣置于武将牌上（p.marks.stars）；
  // 摸牌阶段可用任意张手牌替换等量的「星」，然后照常摸牌。
  // =====================================================================
  proto.shenInitStars = function () {
    if (!this.players) return;
    let inited = 0;
    for (const p of this.players) {
      if (!p || !p.alive || !p.skills || !p.skills.includes('shen_qixing')) continue;
      if (!p.marks) p.marks = {};
      // 已经有「星」（读档 / 重开）就不重复扣置
      if (Array.isArray(p.marks.stars) && p.marks.stars.length) continue;
      if (!Array.isArray(this.deck) || !this.deck.length) continue;
      const n = Math.min(7, this.deck.length);
      const cards = this.deck.splice(this.deck.length - n, n);
      p.marks.stars = cards;
      inited += 1;
      this.announceSkill(p, '七星', `：将牌堆顶 ${cards.length} 张牌扣置于武将牌上，称为「星」`);
    }
    if (inited) this.emit();
  };

  // 斗地主地主双将：第二武将是在 buildDeck 之后才确定的，若其为神诸葛亮需补挂「星」
  const origDdzPickSecondGeneral = proto.ddzPickSecondGeneral;
  if (typeof origDdzPickSecondGeneral === 'function') {
    proto.ddzPickSecondGeneral = async function (lord) {
      const ret = await origDdzPickSecondGeneral.apply(this, arguments);
      try { this.shenInitStars(); } catch (e) { console.error(e); }
      // 「游戏开始时」的换星在 mulliganPhase 里，早于选第二武将，这里补一次
      if (lord && lord.secondGeneral && hasSkill(lord, 'shen_qixing') && !lord.flags.qixingStartSwapped) {
        lord.flags.qixingStartSwapped = true;
        await this.shenQixingSwap(lord);
      }
      return ret;
    };
  }

  // 七星在「牌堆构建完成、发初始手牌之前」结算。挂在 buildDeck 上，
  // 新开局（start）与读回选将阶段存档（resume → beginPlay）都会经过。
  const origBuildDeck = proto.buildDeck;
  proto.buildDeck = function () {
    const r = origBuildDeck.apply(this, arguments);
    try { this.shenInitStars(); } catch (e) { console.error(e); }
    return r;
  };

  proto.shenQixingSwap = async function (p) {
    const stars = starsOf(p);
    if (!stars.length || !p.hand.length) return;
    const max = Math.min(p.hand.length, stars.length);
    const r = await this.askOption(
      p,
      `【七星】：是否用任意张手牌替换等量的「星」？（「星」${stars.length} 张，手牌 ${p.hand.length} 张）`,
      ['yes', 'no'], ['替换', '不替换'],
    );
    if (r !== 'yes') return;
    const sel = await this.ask(p, {
      type: 'chooseCards', player: p, cards: p.hand.slice(), min: 0, max,
      from: 'hand', reason: `七星：选择要替换的手牌（0–${max} 张）`,
    });
    const chosen = (sel || []).slice(0, max);
    if (!chosen.length) { this.log(`【七星】：${this.nameOf(p)} 未选择要替换的牌`, 'info'); return; }
    const handCards = this.removeFromHand(p, chosen.map((c) => c.id));
    if (!handCards.length) return;
    // 手牌 → 星堆；等量的星 → 手牌（交换是「替换」，不是弃置/获得，故不触发弃牌类钩子）
    const taken = stars.splice(0, handCards.length);
    for (const c of handCards) stars.push(c);
    for (const c of taken) p.hand.push(c);
    this.announceSkill(p, '七星', `：以 ${handCards.length} 张手牌替换 ${taken.length} 张「星」`);
    this.emit();
  };

  const origPhaseDraw = proto.phaseDraw;
  proto.phaseDraw = async function (p) {
    const ret = (typeof origPhaseDraw === 'function') ? await origPhaseDraw.apply(this, arguments) : undefined;
    // 七星：摸牌阶段「结束时」替换（先摸牌，再换星）；跳过摸牌阶段时没有这个时机
    if (p && p.alive && !this.over && !(p.skip && p.skip.draw) && hasSkill(p, 'shen_qixing')) {
      try { await this.shenQixingSwap(p); } catch (e) { console.error(e); }
    }
    return ret;
  };

  // 七星：游戏开始时（发完初始手牌后）的一次替换
  const origMulliganPhase = proto.mulliganPhase;
  if (typeof origMulliganPhase === 'function') {
    proto.mulliganPhase = async function () {
      const ret = await origMulliganPhase.apply(this, arguments);
      for (const p of this.players) {
        if (!p || !p.alive || !hasSkill(p, 'shen_qixing') || (p.flags && p.flags.qixingStartSwapped)) continue;
        p.flags = p.flags || {};
        p.flags.qixingStartSwapped = true;
        if (Array.isArray(p.marks && p.marks.stars) && p.marks.stars.length) {
          try { await this.shenQixingSwap(p); } catch (e) { console.error(e); }
        }
      }
      return ret;
    };
  }

  // =====================================================================
  // 狂风 / 大雾（神诸葛亮）：结束阶段，消耗「星」给角色挂标记
  // =====================================================================
  proto.shenKuangfeng = async function (p) {
    const stars = starsOf(p);
    if (!stars.length) return;
    const r = await this.askOption(
      p,
      `【狂风】：是否将一张「星」置入弃牌堆，令一名角色获得「狂风」标记（受到火焰伤害时此伤害 +1，直到你的下个回合开始）？（剩余「星」${stars.length} 张）`,
      ['yes', 'no'], ['发动', '不发动'],
    );
    if (r !== 'yes') return;
    const ts = await this.ask(p, {
      type: 'chooseTargets', player: p, min: 1, max: 1,
      candidates: this.alivePlayers.map((q) => q.seat),
      reason: '狂风：选择一名角色，其受到火焰伤害时伤害 +1',
    });
    const q = ts && ts.length ? this.players[ts[0]] : null;
    if (!q || !q.alive) { this.log('【狂风】：未选择目标，取消发动', 'info'); return; }
    if (!stars.length) return;
    this.toDiscard([stars.shift()]);
    q.marks = q.marks || {};
    q.marks.kuangfeng = 1;
    q.marks.kuangfengFromSeat = p.seat;
      q.marks.kuangfengFromTurn = this.turnCount;
    this.announceSkill(p, '狂风', `：将一张「星」置入弃牌堆，令 ${this.nameOf(q)} 获得「狂风」标记（受到火焰伤害 +1，直到你的下个回合开始）`);
    this.emit();
  };

  proto.shenDawu = async function (p) {
    const stars = starsOf(p);
    if (!stars.length) return;
    const maxX = stars.length;
    const ids = [];
    const labels = [];
    for (let x = 1; x <= maxX; x++) {
      ids.push(String(x));
      labels.push(`置入 ${x} 张「星」，令至多 ${x} 名角色获得「大雾」`);
    }
    ids.push('0');
    labels.push('不发动');
    const xr = await this.askOption(
      p,
      `【大雾】：是否将 X 张「星」置入弃牌堆，令至多 X 名角色获得「大雾」标记（受到非雷电伤害时防止此伤害，直到你的下个回合开始）？（可用「星」${maxX} 张）`,
      ids, labels,
    );
    const x = Math.max(0, Math.min(maxX, Math.floor(Number(xr)) || 0));
    if (x <= 0) return;
    const ts = await this.ask(p, {
      type: 'chooseTargets', player: p, min: 1, max: x,
      candidates: this.alivePlayers.map((q) => q.seat),
      reason: `大雾：选择至多 ${x} 名角色获得「大雾」标记（受到非雷电伤害时防止此伤害）`,
    });
    const chosen = (ts || [])
      .map((s) => this.players[s])
      .filter((q) => q && q.alive)
      .slice(0, Math.min(x, stars.length));
    if (!chosen.length) { this.log('【大雾】：未选择目标，取消发动', 'info'); return; }
    const cost = stars.splice(0, chosen.length);
    this.toDiscard(cost);
    const names = [];
    for (const q of chosen) {
      q.marks = q.marks || {};
      q.marks.dawu = 1;
      q.marks.dawuFromSeat = p.seat;
      q.marks.dawuFromTurn = this.turnCount;
      names.push(this.nameOf(q));
    }
    this.announceSkill(p, '大雾', `：将 ${cost.length} 张「星」置入弃牌堆，令 ${names.join('、')} 获得「大雾」标记（受到非雷电伤害时防止此伤害，直到你的下个回合开始）`);
    this.emit();
  };

  const origPhaseStart = proto.phaseStart;
  proto.phaseStart = async function (p) {
    // 神诸葛亮自己的回合开始：清理上一轮授予的狂风/大雾（按来源座位清，期间失去技能也要清）
    if (p) {
      try { this.clearShenMarksForOwner(p); } catch (e) { console.error(e); }
    }
    return (typeof origPhaseStart === 'function') ? origPhaseStart.apply(this, arguments) : undefined;
  };

  // 神诸葛亮阵亡：狂风/大雾即刻消失，剩余的「星」置入弃牌堆（行殇不能获得）
  const origSkillTrigger = proto.skillTrigger;
  proto.skillTrigger = async function (name, p) {
    if (name === 'onDeath' && p && !p.alive) {
      this.clearShenMarksForOwner(p, true);
      const stars = (p.marks && Array.isArray(p.marks.stars)) ? p.marks.stars.splice(0) : [];
      if (stars.length) {
        this.toDiscard(stars);
        this.log(`${this.nameOf(p)} 的 ${stars.length} 张「星」置入弃牌堆`, 'info');
      }
    }
    return (typeof origSkillTrigger === 'function') ? origSkillTrigger.apply(this, arguments) : undefined;
  };

  const origPhaseEnd = proto.phaseEnd;
  proto.phaseEnd = async function (p) {
    const ret = (typeof origPhaseEnd === 'function')
      ? await origPhaseEnd.apply(this, arguments)
      : undefined;
    if (p && p.alive && !this.over) {
      try {
        if (hasSkill(p, 'shen_kuangfeng')) await this.shenKuangfeng(p);
        if (p.alive && !this.over && hasSkill(p, 'shen_dawu')) await this.shenDawu(p);
      } catch (e) { console.error(e); }
    }
    return ret;
  };

  // =====================================================================
  // 伤害结算：狂风 +1（先加成）→ 大雾防止非雷电伤害（后判定）
  // =====================================================================
  const origDamage = proto.damage;
  proto.damage = async function (opts) {
    if (!opts || !opts.target || typeof origDamage !== 'function') {
      return typeof origDamage === 'function' ? origDamage.apply(this, arguments) : 0;
    }
    const target = opts.target;
    if (this.over || !target.alive) return 0;
    const nature = opts.nature || 'normal';
    let amount = opts.amount == null ? 1 : opts.amount;
    // 狂风：该角色受到火焰伤害时 +1（只在此处加一次，非火焰不加）
    if (target.marks && target.marks.kuangfeng && nature === 'fire') {
      amount += 1;
      this.log(`【狂风】令 ${this.nameOf(target)} 受到的火焰伤害 +1`, 'skill');
    }
    // 大雾：防止非雷电伤害（含普通伤害）；闪电等雷电伤害不受影响。
    // 先加成后判断，二者可同时存在（狂风 +1 后整次伤害被大雾防止）。
    if (target.marks && target.marks.dawu && nature !== 'thunder') {
      this.log(`【大雾】防止了 ${this.nameOf(target)} 受到的这次${nature === 'fire' ? '火焰' : ''}伤害`, 'skill');
      this.emit();
      return 0;
    }
    return origDamage.call(this, Object.assign({}, opts, { amount }));
  };
})(typeof window !== 'undefined' ? window : globalThis);
