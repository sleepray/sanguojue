/* 三国杀 · 单机版 — 武将技能
 * 分为：出牌阶段主动技 / 触发技钩子 / 转化与被动（在 cards.js 中判定）
 */
(function (global) {
  'use strict';
  const D = global.SGS_DATA;
  const { CARDS, SKILLS } = D;
  const Game = global.SGS.Game;

  const has = (p, s) => p && p.alive && p.skills.includes(s) && !(p.flags && p.flags.noSkills && !(SKILLS[s] && SKILLS[s].locked));

  // 代价可以从装备区支付的主动技（说明写「弃置一张牌 / 一张♦牌」）。
  // 界面与 AI 提交动作时只带 { kind, skill, cards, targets }，不带模板上的 anyCards，必须按技能判断。
  const ANY_CARD_SKILLS = new Set(['zhiheng', 'j_zhiheng', 'j_kurou', 'j_yijue', 'j_guose']);
  const kindOf = (c) => { const t = (CARDS[c && c.name] || {}).type; return t === 'delayed' ? 'trick' : t; };

  Object.assign(Game.prototype, {
    // ================= 判定改判：鬼才 / 鬼道 =================
    // 返回替换用的牌；_judgeSkill 记实际发动的技能，在失去牌的钩子之后写，免得被途中的【屯田】等判定改掉
    async skillGuicai(p, who, card, reason) {
      if (p.skills.includes('guicai') && p.hand.length) {
        const opts = p.hand.map((c) => ({ cardId: c.id, label: this.cardText(c) }));
        const res = await this.ask(p, {
          type: 'response', player: p, need: 'guicai', options: opts,
          reason: `【鬼才】：是否打出一张手牌替换 ${this.cardText(card)}？`,
        });
        if (res && res.cardId != null) {
          const c = p.hand.find((x) => x.id === res.cardId);
          if (c) { p.hand = p.hand.filter((x) => x.id !== c.id); await this.afterLoseCards(p, [c], true); this._judgeSkill = '鬼才'; return c; }
        }
      }
      // 鬼才（司马懿 Po）：可用手牌或装备区的任意一张牌替换判定牌
      if (p.skills.includes('j_guicai')) {
        const pool = [...p.hand, ...Object.values(p.equips).filter(Boolean)];
        const opts = pool.map((c) => ({ cardId: c.id, label: this.cardText(c) }));
        if (!opts.length) return null;
        const res = await this.ask(p, {
          type: 'response', player: p, need: 'guicai', options: opts,
          reason: `【鬼才】：是否用一张牌替换 ${this.cardText(card)}？`,
        });
        if (res && res.cardId != null) {
          const c = this.findCard(p, res.cardId);
          if (c) { this.removeAnyCard(p, c.id); await this.afterLoseCards(p, [c]); this._judgeSkill = '鬼才'; return c; }
        }
      }
      if (p.skills.includes('guidao')) {
        // 鬼道可用手牌或装备区的黑色牌（官方：打出一张黑色牌）
        const pool = [...p.hand, ...Object.values(p.equips).filter(Boolean)].filter((c) => this.colorOf(p, c) === 'black');
        const opts = pool.map((c) => ({ cardId: c.id, label: this.cardText(c) }));
        if (!opts.length) return null;
        const res = await this.ask(p, {
          type: 'response', player: p, need: 'guidao', options: opts,
          reason: `【鬼道】：是否打出一张黑色牌替换 ${this.cardText(card)}？`,
        });
        if (res && res.cardId != null) {
          const c = this.findCard(p, res.cardId);
          // 替换牌由 judge() 收尾统一弃置（与鬼才一致）；这里再弃一次会让同一张牌在弃牌堆出现两份
          if (c) { this.removeAnyCard(p, c.id); await this.afterLoseCards(p, [c]); this._judgeSkill = '鬼道'; return c; }
        }
      }
      return null;
    },

    // ================= 准备阶段 =================
    async skillGuanxing(p) {
      const n = Math.min(this.alivePlayers.length, 5);
      const cards = [];
      for (let i = 0; i < n; i++) { if (this.deck.length === 0) this.reshuffle(); if (this.deck.length) cards.push(this.deck.pop()); }
      if (!cards.length) return;
      const res = await this.ask(p, { type: 'arrange', player: p, cards, reason: `【观星】：观看牌堆顶 ${cards.length} 张牌，决定置于牌堆顶或牌堆底` });
      const top = ((res && res.top) || []).slice(), bottom = (res && res.bottom) || [];
      for (const c of cards) if (!top.includes(c) && !bottom.includes(c)) top.push(c); // 没有安排的牌按原顺序留在牌堆顶
      for (let i = bottom.length - 1; i >= 0; i--) this.deck.unshift(bottom[i]);
      for (let i = top.length - 1; i >= 0; i--) this.deck.push(top[i]);
      this.announceSkill(p, '观星', `：${top.length} 张置顶，${bottom.length} 张置底`);
      this.emit();
    },

    async skillLuoshen(p, variant) {
      this.announceSkill(p, '洛神');
      this.emit();
      while (p.alive) {
        const res = await this.judge(p, '洛神');
        const c = res.card;
        if (!c || c.id === -1) break; // 牌堆与弃牌堆都空了
        if (c && c.color === 'black') {
          if (!p.hand.some((x) => x.id === c.id)) {
            this.discardPile = this.discardPile.filter((x) => x.id !== c.id);
            p.hand.push(res.phys || c); this.afterCardGain(p, [res.phys || c]); // 获得实体牌，不是改了花色的判定视图
            if (variant) {
              p.flags = p.flags || {};
              p.flags.luoshenIds = p.flags.luoshenIds || [];
              p.flags.luoshenIds.push(c.id);
            }
          }
          this.log(`${this.nameOf(p)} 获得 ${this.cardText(c)}，可以继续发动洛神`, 'skill');
          this.emit();
          const r = await this.askOption(p, '是否继续发动【洛神】？', ['yes', 'no'], ['继续', '停止']);
          if (r !== 'yes') break;
        } else break;
      }
    },

    // 观星（诸葛亮 Po）：观看 5 张（存活<4 时 3 张）
    async skillGuanxingJ(p) {
      const n = this.alivePlayers.length < 4 ? 3 : 5;
      const cards = [];
      for (let i = 0; i < n; i++) { if (this.deck.length === 0) this.reshuffle(); if (this.deck.length) cards.push(this.deck.pop()); }
      if (!cards.length) return;
      const res = await this.ask(p, { type: 'arrange', player: p, cards, reason: `【观星】：观看牌堆顶 ${cards.length} 张牌，决定置于牌堆顶或牌堆底` });
      const top = ((res && res.top) || []).slice(), bottom = (res && res.bottom) || [];
      for (const c of cards) if (!top.includes(c) && !bottom.includes(c)) top.push(c); // 没有安排的牌按原顺序留在牌堆顶
      for (let i = bottom.length - 1; i >= 0; i--) this.deck.unshift(bottom[i]);
      for (let i = top.length - 1; i >= 0; i--) this.deck.push(top[i]);
      p.flags = p.flags || {};
      p.flags.guanxingAllBottom = top.length === 0;
      this.announceSkill(p, '观星', `：${top.length} 张置顶，${bottom.length} 张置底`);
      this.emit();
    },

    // 勤学（吕蒙 Po，觉醒技）：减少 1 点体力上限，回复 1 点或摸两张，获得【攻心】
    async awakenQinxue(p) {
      // 觉醒技：满足条件必须觉醒，只选择回复或摸牌
      p.once.qinxue = true;
      p.skills = p.skills.filter((s) => s !== 'j_qinxue');
      await this.loseMaxHp(p, 1, '勤学');
      if (!p.alive) return;
      const ch = await this.askOption(p, '【勤学】：回复 1 点体力，或摸两张牌？', ['heal', 'draw'], ['回复 1 点体力', '摸两张牌']);
      if (ch === 'heal') await this.recover(p, 1, p, '勤学');
      else this.drawCards(p, 2, '勤学');
      if (!p.skills.includes('gongxin')) p.skills.push('gongxin');
      this.announceSkill(p, '勤学', '（觉醒），体力上限 -1，获得【攻心】');
      this.emit();
    },

    // 仁德（刘备 界）：本阶段给出第二张牌时，可视为使用一张基本牌（杀有次数限制）
    async rendeVirtualBasic(p) {
      const opts = [];
      if (this.canUseSlash(p) && this.legalTargetsFor(p, 'sha', null).length) opts.push({ id: 'sha', label: '视为使用【杀】' });
      if (p.hp < p.maxHp) opts.push({ id: 'tao', label: '视为使用【桃】' });
      if (this.canUseJiu(p)) opts.push({ id: 'jiu', label: '视为使用【酒】' });
      if (!opts.length) return;
      opts.push({ id: 'no', label: '不使用' });
      const ch = await this.ask(p, { type: 'chooseOption', player: p, reason: '【仁德】：本阶段已给出第二张牌，是否视为使用一张基本牌？', options: opts });
      if (!ch || ch === 'no') return;
      const vc = { id: -23, name: ch, type: 'basic', subtype: null, nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [] };
      if (ch === 'sha') {
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '仁德：选择【杀】的目标', candidates: this.legalTargetsFor(p, 'sha', null), min: 1, max: 1 });
        const t = ts && this.players[ts[0]];
        if (!t) return;
        this.putTable(vc, p);
        await this.resolveSlash(p, vc, [t]);
        this.table = this.table.filter((c) => c !== vc);
      } else if (ch === 'tao') {
        this.putTable(vc, p);
        await this.resolveTao(p, vc, p);
        this.table = this.table.filter((c) => c !== vc);
      } else {
        p.drank = (p.drank || 0) + 1;
        p.flags.jiuUsed = true;
      }
      // 仁德已在交牌时播报，视为使用基本牌是同一次发动的后续，不再写第二条 skill 战报
      this.log(`${this.nameOf(p)} 因【仁德】视为使用【${ch === 'sha' ? '杀' : ch === 'tao' ? '桃' : '酒'}】`, 'info');
      this.emit();
    },

    // ================= 出牌阶段主动技 =================
    buildSkillActions(p, push) {
      const once = (k) => !p.used[k];
      if (has(p, 'rende')) {
        push({ kind: 'skill', skill: 'rende', label: '仁德：交给其他角色任意张手牌', needsCards: { min: 1, max: 99 }, targetCandidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_rende')) {
        const given = p.flags.rendeGiven || {};
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && !given[q.seat]).map((q) => q.seat);
        if (cands.length && p.hand.length) push({ kind: 'skill', skill: 'j_rende', label: '仁德（界）：交给一名其他角色任意张手牌（每名角色限一次）', needsCards: { min: 1, max: 99 }, targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'zhiheng') && once('zhiheng') && this.ownCardsOf(p).length) {
        push({ kind: 'skill', skill: 'zhiheng', label: '制衡：弃任意张牌摸等量（限一次）', needsCards: { min: 1, max: 99 }, anyCards: true });
      }
      if (has(p, 'j_zhiheng') && once('j_zhiheng') && this.ownCardsOf(p).length) {
        push({ kind: 'skill', skill: 'j_zhiheng', label: '制衡（界）：弃任意张牌摸等量，弃光手牌额外摸 1（限一次）', needsCards: { min: 1, max: 99 }, anyCards: true });
      }
      if (has(p, 'kurou')) {
        push({ kind: 'skill', skill: 'kurou', label: '苦肉：失去 1 点体力摸两张牌' });
      }
      if (has(p, 'j_kurou') && once('j_kurou') && this.ownCardsOf(p).length) {
        push({ kind: 'skill', skill: 'j_kurou', label: '苦肉（界）：弃置一张牌，然后失去 1 点体力', needsCards: { min: 1, max: 1 }, anyCards: true });
      }
      if (has(p, 'gongxin') && once('gongxin')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'gongxin', label: '攻心：观看一名其他角色的手牌，可展示一张红桃牌弃置或置于牌堆顶', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'shizhan') && (p.used.shizhan || 0) < 2) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'shizhan', label: '势斩：令一名其他角色视为对你使用【决斗】（限两次）', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'qingnang') && once('qingnang')) {
        const wounded = this.alivePlayers.filter((q) => q.hp < q.maxHp).map((q) => q.seat);
        if (wounded.length) push({ kind: 'skill', skill: 'qingnang', label: '青囊：弃一张手牌令一名角色回复 1 点体力', needsCards: { min: 1, max: 1 }, targetCandidates: wounded, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'jianyan') && once('jianyan')) {
        const males = this.alivePlayers.filter((q) => q.gender === 'male');
        if (males.length) push({ kind: 'skill', skill: 'jianyan', label: '荐言：声明牌型或颜色，将牌堆顶第一张符合的牌交给一名男性角色' });
      }
      if (has(p, 'fanjian') && once('fanjian')) {
        push({ kind: 'skill', skill: 'fanjian', label: '反间：令一名角色选择花色并获得你一张手牌', targetCandidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_fanjian') && once('j_fanjian') && p.hand.length) {
        push({ kind: 'skill', skill: 'j_fanjian', label: '反间（界）：交给一名其他角色一张手牌，其弃置同花色或失去 1 点体力', needsCards: { min: 1, max: 1 }, targetCandidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_yijue') && once('j_yijue') && (p.hand.length || Object.values(p.equips).some(Boolean))) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (cands.length) {
          const act2 = { kind: 'skill', skill: 'j_yijue', label: '义绝：弃一张牌令其展示手牌；黑色则非锁定技失效/不能用手牌，红色则获得之并可令其回血', targetCandidates: cands, minTargets: 1, maxTargets: 1 };
          if (p.hand.length) { act2.needsCards = { min: 1, max: 1 }; act2.anyCards = true; } // 没有手牌时改为单独询问弃哪件装备
          push(act2);
        }
      }
      if (has(p, 'j_guose') && once('j_guose') && this.ownCardsOf(p).some((c) => this.suitOf(p, c) === 'diamond')) {
        push({ kind: 'skill', skill: 'j_guose', label: '国色（界）：方块当【乐不思蜀】，或弃方块+场上【乐不思蜀】，然后摸一张', needsCards: { min: 1, max: 1 }, anyCards: true });
      }
      if (has(p, 'j_jieyin') && once('j_jieyin') && (p.hand.length || Object.values(p.equips).some(Boolean))) {
        const males = this.alivePlayers.filter((q) => q.seat !== p.seat && q.gender === 'male').map((q) => q.seat);
        if (males.length) push({ kind: 'skill', skill: 'j_jieyin', label: '结姻（界）：弃手牌或置入装备，体力大者摸一张、小者回复 1 点', targetCandidates: males, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_shidu') && once('j_shidu')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (cands.length && p.hand.length) push({ kind: 'skill', skill: 'j_shidu', label: '识度：拼点，赢则获得其所有手牌并交回一半（向下取整）', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_choufa') && once('j_choufa')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'j_choufa', label: '筹伐：展示其一张手牌，其不同类型手牌视为【杀】直到其回合结束', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_yanxi') && once('j_yanxi')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'j_yanxi', label: '宴戏：混合其一张手牌与牌堆顶两张，猜中得全部三张', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_sanchen') && once('j_sanchen')) {
        const banned = p.flags.sanchenBanned || [];
        const cands = this.alivePlayers.filter((q) => banned.indexOf(q.seat) < 0).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'j_sanchen', label: '三陈：令一名角色摸三弃三；类型均不同则摸一且技能视为未发动', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'j_chuli') && once('j_chuli') && this.ownCardsOf(p).length) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && this.ownCardsOf(q).length).map((q) => q.seat);
        if (cands.length) push({ kind: 'skill', skill: 'j_chuli', label: '除疠：选择势力各不相同的其他角色，弃置你与其各一张牌（黑桃摸牌）', targetCandidates: cands, minTargets: 1, maxTargets: new Set(this.alivePlayers.filter((q) => q.seat !== p.seat && this.ownCardsOf(q).length).map((q) => q.kingdom)).size });
      }
      if (has(p, 'lijian') && once('lijian')) {
        // 空城且无手牌者不能当【决斗】的目标，但可以由其发起：只要还有一名能当目标的男性即可
        const males = this.alivePlayers.filter((q) => q.gender === 'male').map((q) => q.seat);
        const canBeTarget = males.some((s) => !(this.players[s].skills.includes('kongcheng') && this.players[s].hand.length === 0));
        if (males.length >= 2 && canBeTarget && this.selectableCards(p).length) push({ kind: 'skill', skill: 'lijian', label: '离间：弃一张牌（手牌或装备）令两名男性角色决斗', targetCandidates: males, minTargets: 2, maxTargets: 2, ordered: true });
      }
      if (has(p, 'jieyin') && once('jieyin')) {
        const woundedMale = this.alivePlayers.filter((q) => q.seat !== p.seat && q.gender === 'male' && q.hp < q.maxHp).map((q) => q.seat);
        if (woundedMale.length) push({ kind: 'skill', skill: 'jieyin', label: '结姻：弃两张手牌，你与一名受伤男性各回复 1 点', needsCards: { min: 2, max: 2 }, targetCandidates: woundedMale, minTargets: 1, maxTargets: 1 });
      }
      if ((has(p, 'jijiang') || has(p, 'j_jijiang')) && p.role === 'lord' && this.canUseSlash(p)) {
        const targets = this.alivePlayers.filter((q) => q.seat !== p.seat && q.kingdom === '蜀').map((q) => q.seat);
        const inRange = this.legalTargetsFor(p, 'sha', null);
        if (targets.length && inRange.length) {
          // 复核12 F1：动作仍用 jijiang（AI 评分/结算按此 id），UI 对 j_jijiang 做别名映射。
          push({ kind: 'skill', skill: 'jijiang', label: '激将：令其他蜀势力角色替你使用【杀】', targetCandidates: inRange, minTargets: 1, maxTargets: 1 });
        }
      }
      // 以下为扩展包主动技
      if (has(p, 'qiangxi') && once('qiangxi')) {
        const targets = this.alivePlayers.filter((q) => q.seat !== p.seat && this.inAttackRange(p, q)).map((q) => q.seat);
        if (targets.length) push({ kind: 'skill', skill: 'qiangxi', label: '强袭：失去 1 点体力或弃武器，对攻击范围内角色造成 1 点伤害', targetCandidates: targets, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'quhu') && once('quhu') && p.hand.length) {
        const targets = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hp > p.hp && q.hand.length).map((q) => q.seat);
        if (targets.length) push({ kind: 'skill', skill: 'quhu', label: '驱虎：与一名体力高于你的角色拼点', targetCandidates: targets, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'tianyi') && once('tianyi') && !p.flags.tianyiLose && p.hand.length) {
        const targets = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
        if (targets.length) push({ kind: 'skill', skill: 'tianyi', label: '天义：与一名角色拼点，赢则本回合额外【杀】且无距离', targetCandidates: targets, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'luanji')) {
        const bySuit = {};
        for (const c of p.hand) { const su = this.suitOf(p, c); (bySuit[su] = bySuit[su] || []).push(c); } // 红颜等按视为花色
        if (Object.values(bySuit).some((a) => a.length >= 2)) {
          push({ kind: 'skill', skill: 'luanji', label: '乱击：两张同花色手牌当【万箭齐发】', needsCards: { min: 2, max: 2 }, sameSuit: true });
        }
      }
      if (has(p, 'tiaoxin') && once('tiaoxin')) {
        const targets = this.alivePlayers.filter((q) => q.seat !== p.seat && this.inAttackRange(q, p)).map((q) => q.seat);
        if (targets.length) push({ kind: 'skill', skill: 'tiaoxin', label: '挑衅：令一名角色对你使用【杀】，否则你弃其一张牌', targetCandidates: targets, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'fangquan') && !p.flags.fangquan && !p.flags.playActed && p.hand.length) {
        push({ kind: 'skill', skill: 'fangquan', label: '放权：跳过出牌阶段，本回合结束时弃一张手牌令一名其他角色获得额外回合', targetCandidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'zhijian')) {
        push({ kind: 'skill', skill: 'zhijian', label: '直谏：将一张手牌置入其他角色装备区，然后摸一张', needsCards: { min: 1, max: 1 }, targetCandidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'luanwu') && !p.once.luanwu) {
        push({ kind: 'skill', skill: 'luanwu', label: '乱武（限定技）：所有其他角色对最近角色使用【杀】或失去 1 点体力' });
      }
      if (has(p, 'niepan') && !p.once.niepan) {
        // 涅槃只在濒死时使用，不列入常规动作
      }
      if (has(p, 'tuntian')) { /* 失去牌时判定，见 afterLoseCards */ }
      if (has(p, 'jixi') && this.tianOf(p).length) {
        // 目标合法性与普通【顺手牵羊】同一套（距离 / 奇才 / 谦逊 / 帷幕），逐张田按真实花色判断
        const seats = new Set();
        for (const c of this.tianOf(p)) for (const s2 of this.legalTargetsFor(p, 'shunshou', 'jixi', [c])) seats.add(s2);
        const cands = this.alivePlayers.map((q) => q.seat).filter((s2) => seats.has(s2));
        if (cands.length) push({ kind: 'skill', skill: 'jixi', label: '急袭：将一张「田」当【顺手牵羊】', targetCandidates: cands, minTargets: 1, maxTargets: 1 });
      }
      if (has(p, 'guhuo') && p.hand.length) {
        push({ kind: 'skill', skill: 'guhuo', label: '蛊惑：声明一张基本牌或普通锦囊，扣置一张手牌', needsCards: { min: 1, max: 1 } });
      }
      if (p.kingdom === '吴' && p.role !== 'lord' && !p.used.zhiba && p.hand.length) {
        const lord = this.lord;
        if (lord && lord.alive && lord.hand.length && has(lord, 'zhiba')) push({ kind: 'skill', skill: 'zhiba', label: '制霸：与主公孙策拼点', targetCandidates: [lord.seat], minTargets: 1, maxTargets: 1 });
      }
      // 黄天（主公技）：其他群势力角色把【闪】/【闪电】交给主公张角（出牌阶段限一次）
      if (p.kingdom === '群' && p.role !== 'lord' && !p.used.huangtian && p.hand.some((c) => c.name === 'shan' || c.name === 'shandian')) {
        const lord = this.lord;
        if (lord && lord.alive && lord.seat !== p.seat && lord.skills.includes('huangtian')) {
          push({ kind: 'skill', skill: 'huangtian', label: '黄天：将一张【闪】或【闪电】交给张角', needsCards: { min: 1, max: 1 } });
        }
      }
      // 缔盟：仅在存在“有牌差且付得起”的目标组合时给出入口
      if (has(p, 'dimeng') && once('dimeng')) {
        const others = this.alivePlayers.filter((q) => q.seat !== p.seat);
        const pay = this.selectableCards(p).length;
        let ok = false;
        for (let i = 0; i < others.length && !ok; i++) for (let j = i + 1; j < others.length; j++) {
          const diff = Math.abs(others[i].hand.length - others[j].hand.length);
          if (diff <= pay && (others[i].hand.length || others[j].hand.length)) { ok = true; break; }
        }
        if (ok) push({ kind: 'skill', skill: 'dimeng', label: '缔盟：弃 X 张牌交换两名其他角色的手牌（X 为手牌数之差）', targetCandidates: others.map((q) => q.seat), minTargets: 2, maxTargets: 2 });
      }
      if (has(p, 'huashen')) this.initHuashen(p);
    },


    async useSkillAction(p, act) {
      const S = act.skill;
      const cards = (act.cards || []).map((id) => (act.anyCards || ANY_CARD_SKILLS.has(S) ? this.findCard(p, id, ['hand', 'equip']) : p.hand.find((c) => c.id === id))).filter(Boolean);
      const targets = (act.targets || []).map((s2) => this.players[s2]);
      switch (S) {
        case 'rende': {
          if (!cards.length) return;
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          targets[0].hand.push(...cards);
          for (const c of cards) this.afterCardGain(targets[0], [c]);
          await this.afterLoseCards(p, cards, true);
          p.givenRende = (p.givenRende || 0) + cards.length;
          this.announceSkill(p, '仁德', `交给 ${this.nameOf(targets[0])} ${cards.length} 张牌`);
          if (p.givenRende >= 2 && !p.flags.rendeHealed) { p.flags.rendeHealed = true; await this.recover(p, 1, p, '仁德'); }
          this.emit();
          return;
        }
        case 'j_rende': {
          const t = targets[0];
          if (!cards.length || !t) return;
          p.flags = p.flags || {};
          p.flags.rendeGiven = p.flags.rendeGiven || {};
          if (p.flags.rendeGiven[t.seat]) { this.log(`【仁德】本阶段已对 ${this.nameOf(t)} 发动过`, 'info'); return; }
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          t.hand.push(...cards);
          for (const c of cards) this.afterCardGain(t, [c]);
          await this.afterLoseCards(p, cards, true);
          p.flags.rendeGiven[t.seat] = true;
          const prev = p.flags.rendeCount || 0;
          p.flags.rendeCount = prev + cards.length;
          this.announceSkill(p, '仁德', `交给 ${this.nameOf(t)} ${cards.length} 张牌`);
          this.emit();
          if (prev < 2 && p.flags.rendeCount >= 2) await this.rendeVirtualBasic(p);
          return;
        }
        case 'zhiheng': {
          // 制衡只弃手牌+装备区的牌；判定区的牌已在 cards 过滤阶段排除
          if (!cards.length) return;
          const moved = [];
          for (const c of cards) {
            const h = p.hand.find((x) => x.id === c.id);
            if (h) { this.removeAnyCard(p, c.id); moved.push(h); continue; }
            const slot = Object.keys(p.equips).find((k) => p.equips[k] && p.equips[k].id === c.id);
            if (slot) moved.push(this.removeAnyCard(p, c.id));
          }
          if (!moved.length) return;
          p.used.zhiheng = true;
          this.toDiscard(moved);
          await this.afterLoseCards(p, moved); // 区域由 removeAnyCard 逐张登记（混合批次）
          this.drawCards(p, moved.length, '制衡');
          this.announceSkill(p, '制衡', `弃 ${moved.length} 张摸 ${moved.length} 张`);
          return;
        }
        case 'j_zhiheng': {
          // 制衡（界）只弃手牌+装备区的牌；判定区的牌已在 cards 过滤阶段排除
          if (!cards.length) return;
          const handIds = new Set(p.hand.map((x) => x.id));
          const allHand = cards.length === p.hand.length && cards.every((c) => handIds.has(c.id));
          const moved = [];
          for (const c of cards) {
            const h = p.hand.find((x) => x.id === c.id);
            if (h) { this.removeAnyCard(p, c.id); moved.push(h); continue; }
            const slot = Object.keys(p.equips).find((k) => p.equips[k] && p.equips[k].id === c.id);
            if (slot) moved.push(this.removeAnyCard(p, c.id));
          }
          if (!moved.length) return;
          p.used.j_zhiheng = true;
          this.toDiscard(moved);
          await this.afterLoseCards(p, moved); // 区域由 removeAnyCard 逐张登记（混合批次）
          const n = moved.length + (allHand ? 1 : 0);
          this.drawCards(p, n, '制衡');
          this.announceSkill(p, 'j_zhiheng', `弃 ${moved.length} 张摸 ${n} 张${allHand ? '（弃光手牌额外摸 1）' : ''}`);
          return;
        }
        case 'kurou': {
          this.announceSkill(p, '苦肉');
          await this.loseHp(p, 1, '苦肉');
          if (p.alive) this.drawCards(p, 2, '苦肉');
          return;
        }
        case 'j_kurou': {
          if (!cards.length) return;
          p.used.j_kurou = true;
          for (const c of cards) this.removeAnyCard(p, c.id);
          this.toDiscard(cards);
          await this.afterLoseCards(p, cards);
          this.announceSkill(p, 'j_kurou', `弃置 ${cards.length} 张牌`);
          await this.loseHp(p, 1, '苦肉');
          return;
        }
        case 'gongxin': {
          const t = targets[0];
          if (!t || !t.hand.length) return;
          p.used.gongxin = true;
          this.announceSkill(p, '攻心', `观看 ${this.nameOf(t)} 的手牌${p.isHuman ? '：' + t.hand.map((c) => this.cardText(c)).join('、') : ''}`);
          this.emit();
          const hearts = t.hand.filter((c) => this.suitOf(t, c) === 'heart');
          if (!hearts.length && !p.isHuman) return;
          const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '攻心：可以展示一张红桃牌', cards: hearts, view: t.hand.slice(), min: 0, max: Math.min(1, hearts.length) });
          const c = sel && sel.length ? this.findCard(t, sel[0].id) : null;
          if (!c) return;
          const opt = await this.askOption(p, `【攻心】：展示 ${this.cardText(c)}，弃置此牌还是置于牌堆顶？`, ['discard', 'top'], ['弃置', '置于牌堆顶']);
          t.hand = t.hand.filter((x) => x.id !== c.id);
          if (opt === 'top') this.deck.push(c);
          else this.toDiscard([c]);
          // 攻心：无论置于牌堆顶还是弃置，目标都失去了这张手牌
          await this.afterLoseCards(t, [c], true);
          this.announceSkill(p, '攻心', `：${opt === 'top' ? '将' : '弃置'} ${this.cardText(c)}${opt === 'top' ? '置于牌堆顶' : ''}`);
          this.emit();
          return;
        }
        case 'shizhan': {
          const t = targets[0];
          if (!t || !t.alive) return;
          p.used.shizhan = (p.used.shizhan || 0) + 1;
          const vc = { id: -22, name: 'juedou', type: 'trick', subtype: null, nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [] };
          this.announceSkill(p, '势斩', `，令 ${this.nameOf(t)} 视为对其使用【决斗】`);
          this.putTable(vc, t);
          await this.useAsDuel(t, vc, p);
          this.table = this.table.filter((c) => c !== vc);
          return;
        }
        case 'j_shidu': {
          const t = targets[0];
          if (!t || !t.alive || !t.hand.length || !p.hand.length) return;
          p.used.j_shidu = true;
          const win = await this.pindian(p, t, '识度');
          if (!win) { this.log(`【识度】${this.nameOf(p)} 拼点未赢，无后续效果`, 'skill'); return; }
          const all = t.hand.splice(0);
          for (const c of all) { p.hand.push(c); this.afterCardGain(p, [c]); }
          if (all.length) await this.afterLoseCards(t, all, true);
          const give = Math.floor(p.hand.length / 2);
          if (give > 0) {
            const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: `识度：交给其 ${give} 张手牌`, cards: p.hand.slice(), min: give, max: give });
            const cs = (sel || []).slice(0, give).map((x) => this.findCard(p, x.id)).filter(Boolean);
            p.hand = p.hand.filter((c) => cs.indexOf(c) < 0);
            for (const c of cs) { t.hand.push(c); this.afterCardGain(t, [c]); }
            if (cs.length) await this.afterLoseCards(p, cs, true);
            this.announceSkill(p, '识度', `获得 ${this.nameOf(t)} 全部手牌，交回 ${cs.length} 张`);
          } else {
            this.announceSkill(p, '识度', `获得 ${this.nameOf(t)} 全部手牌`);
          }
          this.emit();
          return;
        }
        case 'j_choufa': {
          const t = targets[0];
          if (!t || !t.alive || !t.hand.length) return;
          // 盲选：发动者看不到其手牌，请求里只带张数
          const idx = await this.ask(p, { type: 'chooseHiddenCard', player: p, target: t, count: t.hand.length, reason: '筹伐：展示其一张手牌' });
          const c = Number.isInteger(idx) ? t.hand[idx] : null;
          if (!c) return;
          p.used.j_choufa = true;
          const tp = kindOf(c) || 'basic';
          const cn = { basic: '基本牌', trick: '锦囊牌', equip: '装备牌' }[tp] || tp;
          t.marks = t.marks || {};
          t.marks.choufaType = tp;
          this.announceSkill(p, '筹伐', `展示 ${this.nameOf(t)} 的 ${this.cardText(c)}（${cn}）；其不同类型手牌视为【杀】直到其回合结束`);
          this.emit();
          return;
        }
        case 'j_yanxi': {
          const t = targets[0];
          if (!t || !t.alive || !t.hand.length) return;
          if (this.deck.length < 2) this.reshuffle();
          if (this.deck.length < 2) return;
          p.used.j_yanxi = true;
          const handCard = t.hand[this.rand(t.hand.length)];
          t.hand = t.hand.filter((c) => c.id !== handCard.id);
          const c1 = this.deck.pop(), c2 = this.deck.pop(); // 先取牌堆顶两张，再结算其失去手牌（连营会摸牌）
          await this.afterLoseCards(t, [handCard], true);
          const cards = [handCard, c1, c2].filter(Boolean);
          this.shuffle(cards);
          this.announceSkill(p, '宴戏', `展示三张牌：${cards.map((c) => this.cardText(c)).join('、')}`);
          const opts = cards.map((c, i) => ({ id: String(i), label: this.cardText(c) }));
          const guess = await this.ask(p, { type: 'chooseOption', player: p, reason: '宴戏：猜测哪一张来自其手牌', options: opts });
          let idx = Number(guess);
          if (!Number.isFinite(idx) || idx < 0 || idx >= cards.length) idx = 0;
          const correct = cards[idx] && cards[idx].id === handCard.id;
          const gained = correct ? cards.slice() : [cards[idx]].filter(Boolean);
          for (const c of gained) {
            p.hand.push(c);
            this.afterCardGain(p, [c]);
            p.flags = p.flags || {};
            p.flags.yanxiIds = p.flags.yanxiIds || [];
            p.flags.yanxiIds.push(c.id);
          }
          const rest = cards.filter((c) => gained.indexOf(c) < 0);
          if (rest.length) this.toDiscard(rest);
          this.announceSkill(p, '宴戏', `${correct ? '猜对，获得全部三张牌' : '猜错，获得选中的一张牌'}`);
          this.emit();
          return;
        }
        case 'j_sanchen': {
          const t = targets[0];
          if (!t || !t.alive) return;
          p.used.j_sanchen = true;
          p.marks = p.marks || {};
          p.marks.sanchenCount = (p.marks.sanchenCount || 0) + 1;
          this.drawCards(t, 3, '三陈');
          // 「弃置三张牌」= 手牌 + 装备区；AI 仍只从手牌里选，不拆自己的装备
          const pool = t.isHuman ? this.selectableCards(t) : t.hand.slice();
          const n = Math.min(3, pool.length);
          let discarded = [];
          if (n > 0) {
            const sel = await this.ask(t, { type: 'chooseCards', player: t, reason: `三陈：弃置 ${n} 张牌`, cards: pool, min: n, max: n });
            discarded = (sel || []).slice(0, n).map((x) => this.removeAnyCard(t, x.id)).filter(Boolean);
            this.toDiscard(discarded);
            await this.afterLoseCards(t, discarded);
          }
          const types = new Set(discarded.map((c) => { const d = CARDS[c.name] || {}; return d.type === 'delayed' ? 'trick' : d.type; }));
          const success = discarded.length === 3 && types.size === 3;
          if (success) {
            this.drawCards(t, 1, '三陈');
            p.used.j_sanchen = false; // 视为未发动，可再次使用
            p.flags = p.flags || {};
            p.flags.sanchenBanned = p.flags.sanchenBanned || [];
            p.flags.sanchenBanned.push(t.seat);
            this.announceSkill(p, '三陈', `：${this.nameOf(t)} 弃置三张类型均不同，摸一张；本技能视为未发动`);
          } else {
            this.announceSkill(p, '三陈', `：${this.nameOf(t)} 摸三弃 ${discarded.length} 张`);
          }
          this.emit();
          return;
        }
        case 'j_yijue': {
          const t = targets[0];
          if (!t || !t.alive || !t.hand.length) return;
          let cost = cards[0] || null;
          if (!cost) {
            const eqs = Object.values(p.equips).filter(Boolean).map((c) => ({ cardId: c.id, label: this.cardText(c) }));
            if (!eqs.length) return;
            const r = await this.ask(p, { type: 'response', player: p, need: 'yijueCost', options: eqs, reason: '义绝：弃置一张装备牌' });
            if (r && r.cardId != null) cost = this.findCard(p, r.cardId);
          }
          if (!cost) return;
          p.used.j_yijue = true;
          this.removeAnyCard(p, cost.id);
          this.toDiscard([cost]);
          await this.afterLoseCards(p, [cost]);
          const sel = await this.ask(t, { type: 'chooseCards', player: t, reason: '义绝：请展示一张手牌', cards: t.hand.slice(), min: 1, max: 1 });
          const shown = sel && sel.length ? this.findCard(t, sel[0].id) : null;
          if (!shown) return;
          this.announceSkill(p, '义绝', `，${this.nameOf(t)} 展示 ${this.cardText(shown)}`);
          this.emit();
          if (this.colorOf(t, shown) === 'red') {
            t.hand = t.hand.filter((c) => c.id !== shown.id);
            await this.afterLoseCards(t, [shown], true);
            p.hand.push(shown);
            this.afterCardGain(p, [shown]);
            this.log(`${this.nameOf(p)} 获得 ${this.nameOf(t)} 展示的 ${this.cardText(shown)}`, 'skill');
            const r = await this.askOption(p, `【义绝】：是否令 ${this.nameOf(t)} 回复 1 点体力？`, ['yes', 'no'], ['发动', '不发动']);
            if (r === 'yes') await this.recover(t, 1, p, '义绝');
          } else {
            t.flags = t.flags || {};
            t.flags.noSkills = true;
            t.flags.noHand = true;
            p.flags = p.flags || {};
            p.flags.yijueTargets = p.flags.yijueTargets || {};
            p.flags.yijueTargets[t.seat] = true;
            this.log(`【义绝】：${this.nameOf(t)} 本回合非锁定技失效且不能使用或打出手牌；${this.nameOf(p)} 对其红桃【杀】伤害 +1`, 'skill');
          }
          this.emit();
          return;
        }
        case 'j_guose': {
          const c = cards[0];
          if (!c || this.suitOf(p, c) !== 'diamond') return;
          const lebus = [];
          for (const q of this.alivePlayers) for (const jc of q.judges) if (jc.name === 'lebu') lebus.push({ seat: q.seat, card: jc });
          const modeOpts = [{ id: 'lebu', label: '将方块牌当【乐不思蜀】使用' }];
          if (lebus.length) modeOpts.push({ id: 'remove', label: '弃置方块牌和场上一张【乐不思蜀】' });
          // 场上没有【乐不思蜀】时只有一种用法，不必再问
          const mode = modeOpts.length === 1 ? 'lebu' : await this.askOption(p, '【国色】：请选择一项（结算后摸一张牌）', modeOpts.map((o) => o.id), modeOpts.map((o) => o.label));
          if (mode === 'lebu') {
            const cands = this.legalTargetsFor(p, 'lebu', null);
            if (!cands.length) return;
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '国色：选择【乐不思蜀】的目标', candidates: cands, min: 1, max: 1 });
            const t = ts && this.players[ts[0]];
            if (!t) return;
            p.used.j_guose = true;
            await this.useVirtualCard(p, [c], 'lebu', 'j_guose', [t]);
            this.drawCards(p, 1, '国色');
            // 国色已在 useVirtualCard 使用方块牌时播报，这里只是结算后的摸牌说明
            this.log(`${this.nameOf(p)} 的【国色】结算后摸一张牌`, 'info');
            return;
          }
          if (mode !== 'remove' || !lebus.length) return;
          const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '国色：选择场上一张【乐不思蜀】', candidates: lebus.map((x) => x.seat), min: 1, max: 1 });
          const entry = ts && lebus.find((x) => x.seat === ts[0]);
          if (!entry) return;
          p.used.j_guose = true;
          this.removeAnyCard(p, c.id);
          this.toDiscard([c]);
          await this.afterLoseCards(p, [c]);
          const q = this.players[entry.seat];
          if (q) { const leb = q.judges.find((x) => x.name === 'lebu'); if (leb) { q.judges = q.judges.filter((x) => x !== leb); this.toDiscard([leb]); } }
          this.drawCards(p, 1, '国色');
          this.announceSkill(p, '国色', `弃置 ${this.cardText(c)} 和一张【乐不思蜀】，摸一张牌`);
          return;
        }
        case 'j_jieyin': {
          const t = targets[0];
          if (!t || !t.alive || t.gender !== 'male') return;
          // 「将一张装备牌置入其装备区」：装备区的牌与手牌里的装备牌都可以
          const slotCn = { weapon: '武器', armor: '防具', offhorse: '坐骑-1', defhorse: '坐骑+1' };
          // 装备只能置入空的装备栏，不能顶替（官方规则集 3.0「置入装备区」）
          const eqs = Object.keys(p.equips).filter((k) => p.equips[k] && p.equips[k].name !== 'diqi' && !t.equips[k]).map((k) => ({ id: k, label: slotCn[k] || k, card: p.equips[k] }))
            .concat(p.hand.filter((c) => c.type === 'equip' && slotCn[c.subtype] && !t.equips[c.subtype]).map((c) => ({ id: 'hand:' + c.id, label: `手牌 ${this.cardText(c)}`, card: c })));
          const hasHand = p.hand.length > 0;
          if (!hasHand && !eqs.length) return;
          let mode;
          if (hasHand && eqs.length) mode = await this.askOption(p, '【结姻】：弃置一张手牌，或将一张装备牌置入其装备区', ['hand', 'equip'], ['弃置手牌', '置入装备']);
          else mode = hasHand ? 'hand' : 'equip';
          if (mode === 'hand') {
            const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '结姻：弃置一张手牌', cards: p.hand.slice(), min: 1, max: 1 });
            const c = sel && sel.length ? this.findCard(p, sel[0].id) : null;
            if (!c) return;
            p.hand = p.hand.filter((x) => x.id !== c.id);
            this.toDiscard([c]);
            await this.afterLoseCards(p, [c], true);
          } else {
            const ch = await this.askOption(p, '【结姻】：选择要置入其装备区的装备', eqs.map((e) => e.id), eqs.map((e) => e.label));
            const picked = eqs.find((e) => e.id === ch);
            if (!picked) return;
            const c = this.removeAnyCard(p, picked.card.id);
            if (!c) return;
            const slot = c.subtype;
            t.equips[slot] = c;
            await this.afterLoseCards(p, [c]);
          }
          p.used.j_jieyin = true;
          const same = p.hp === t.hp; // 回复之后再比会误报「体力相同」
          if (p.hp > t.hp) { this.drawCards(p, 1, '结姻'); await this.recover(t, 1, p, '结姻'); }
          else if (t.hp > p.hp) { this.drawCards(t, 1, '结姻'); await this.recover(p, 1, p, '结姻'); }
          this.announceSkill(p, '结姻', same ? '双方体力相同，无摸牌/回复' : '');
          this.emit();
          return;
        }
        case 'j_chuli': {
          const seen = new Set();
          const chosen = [];
          for (const t of targets) {
            if (!t || !t.alive || seen.has(t.kingdom)) continue;
            seen.add(t.kingdom); chosen.push(t);
          }
          // 弃置你和这些角色的各一张牌（自己共弃一张），全部弃完后，被弃置黑桃牌的角色各摸一张
          const own = p.isHuman || !p.hand.length ? this.selectableCards(p) : p.hand.slice(); // AI 有手牌时不拆自己的装备
          const sel = own.length && chosen.length ? await this.ask(p, { type: 'chooseCards', player: p, reason: '除疠：弃置你的一张牌', cards: own, min: 1, max: 1 }) : null;
          const mc = sel && sel.length ? this.findCard(p, sel[0].id, ['hand', 'equip']) : null;
          if (!mc) return;
          p.used.j_chuli = true;
          const spades = [];
          const mine = this.suitOf(p, mc);
          this.removeAnyCard(p, mc.id);
          this.toDiscard([mc]);
          await this.afterLoseCards(p, [mc]);
          if (mine === 'spade') spades.push(p);
          for (const t of chosen) {
            if (!p.alive) break;
            const equipBefore = Object.values(t.equips).filter(Boolean);
            const handBefore = t.hand.length;
            const tc = await this.pickCardFrom(t, p, { zones: ['hand', 'equip'], must: true, reason: '除疠：弃置其一张牌' });
            if (!tc) continue;
            this.toDiscard([tc]);
            if (equipBefore.indexOf(tc) < 0) await this.afterLoseCards(t, [tc], t.hand.length === handBefore - 1);
            if (this.suitOf(t, tc) === 'spade') spades.push(t);
          }
          for (const q of spades) this.drawCards(q, 1, '除疠');
          this.announceSkill(p, '除疠', `，共选择 ${chosen.length} 名不同势力角色`);
          this.emit();
          return;
        }
        case 'j_fanjian': {
          const t = targets[0];
          if (!cards.length || !t) return;
          p.used.j_fanjian = true;
          const c = cards[0];
          p.hand = p.hand.filter((x) => x.id !== c.id);
          const suit = this.suitOf(p, c);
          t.hand.push(c);
          this.afterCardGain(t, [c]);
          await this.afterLoseCards(p, [c], true);
          this.announceSkill(p, '反间', `，对 ${this.nameOf(t)} 展示并交给 ${this.cardText(c)}（${D.SUITS[suit] ? D.SUITS[suit].name : '?'}）`);
          this.emit();
          const opt = await this.askOption(t, '【反间】：展示所有手牌并弃置与此牌相同花色的牌，或失去 1 点体力', ['discard', 'losehp'], ['展示手牌并弃置同花色', '失去 1 点体力']);
          if (opt === 'discard') {
            this.log(`${this.nameOf(t)} 展示手牌：${t.hand.map((x) => this.cardText(x)).join('、')}`, 'info');
            // 弃置同花色的「所有牌」：手牌与装备区都算
            const same = this.selectableCards(t).filter((x) => x.name !== 'diqi' && this.suitOf(t, x) === suit);
            for (const x of same) this.removeAnyCard(t, x.id);
            this.toDiscard(same);
            await this.afterLoseCards(t, same);
            this.log(`${this.nameOf(t)} 因【反间】弃置 ${same.length} 张同花色牌`, 'skill');
          } else {
            await this.loseHp(t, 1, '反间');
          }
          return;
        }
        case 'qingnang': {
          if (!cards.length || !targets[0]) return;
          p.used.qingnang = true;
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          this.toDiscard(cards);
          await this.afterLoseCards(p, cards, true);
          await this.recover(targets[0], 1, p, '青囊');
          this.announceSkill(p, '青囊');
          return;
        }
        case 'jianyan': {
          p.used.jianyan = true;
          const decl = await this.askOption(p, '【荐言】：请声明一种牌的类型或颜色', ['basic', 'trick', 'equip', 'red', 'black'], ['基本牌', '锦囊牌', '装备牌', '红色', '黑色']);
          const match = (c) => {
            if (!c) return false;
            const def = CARDS[c.name] || {};
            if (decl === 'basic') return def.type === 'basic';
            if (decl === 'trick') return def.type === 'trick' || def.type === 'delayed';
            if (decl === 'equip') return def.type === 'equip';
            const color = c.color || (D.SUITS[c.suit] || {}).color;
            return color === decl;
          };
          let picked = null;
          for (let pass = 0; pass < 2 && !picked; pass++) {
            for (let i = this.deck.length - 1; i >= 0; i--) {
              if (match(this.deck[i])) { picked = this.deck.splice(i, 1)[0]; break; }
            }
            if (!picked && pass === 0) this.reshuffle();
          }
          if (!picked) { this.log(`【荐言】没有找到符合条件的牌`, 'info'); return; }
          let t = targets[0];
          if (!t || !t.alive) {
            const males = this.alivePlayers.filter((q) => q.gender === 'male').map((q) => q.seat);
            if (!males.length) { this.deck.push(picked); this.log('【荐言】场上没有男性角色，牌放回牌堆顶', 'info'); return; }
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '荐言：选择获得此牌的一名男性角色', candidates: males, min: 1, max: 1, must: true });
            t = ts && this.players[ts[0]];
          }
          if (!t || !t.alive) { this.deck.push(picked); return; }
          t.hand.push(picked);
          this.afterCardGain(t, [picked]);
          const declName = { basic: '基本牌', trick: '锦囊牌', equip: '装备牌', red: '红色', black: '黑色' }[decl] || decl;
          this.announceSkill(p, '荐言', `声明${declName}，将 ${this.cardText(picked)} 交给 ${this.nameOf(t)}`);
          return;
        }
        case 'fanjian': {
          if (!p.hand.length || !targets[0]) return;
          p.used.fanjian = true;
          const suit = await this.ask(targets[0], { type: 'chooseOption', player: targets[0], reason: '【反间】：请选择一种花色', options: Object.keys(D.SUITS).map((s2) => ({ id: s2, label: D.SUITS[s2].name })) });
          // 「该角色获得你的一张手牌」：由目标在看不见牌面的情况下抽取
          const c = await this.pickCardFrom(p, targets[0], { zones: ['hand'], must: true, reason: '反间：获得其一张手牌' });
          if (!c) return;
          targets[0].hand.push(c);
          this.afterCardGain(targets[0], [c]);
          await this.afterLoseCards(p, [c], true);
          this.announceSkill(p, '反间', `，对 ${this.nameOf(targets[0])} 展示 ${this.cardText(c)}（选择：${D.SUITS[suit] ? D.SUITS[suit].name : '?'}）`);
          this.emit();
          const effSuit = this.suitOf(targets[0], c); // 先获得再展示：此时已是对方的牌（小乔的黑桃视为红桃）
          if (effSuit !== suit) await this.damage({ source: p, target: targets[0], amount: 1, reason: '反间' });
          return;
        }
        case 'lijian': {
          if (targets.length < 2) return;
          // 空城：没有手牌时不能成为【决斗】的目标，只能由其对另一名角色发起
          const kong = (q) => q && q.skills.includes('kongcheng') && q.hand.length === 0;
          if (kong(targets[1]) && !kong(targets[0])) targets.reverse();
          const duelTarget = targets[1];
          if (!targets[0].alive || !duelTarget || !duelTarget.alive) return;
          if (duelTarget.gender !== 'male' || targets[0].gender !== 'male') { this.log('【离间】只能选择两名男性角色', 'info'); return; }
          if (kong(duelTarget)) { this.log(`【离间】${this.nameOf(duelTarget)} 处于【空城】，不能成为【决斗】目标`, 'info'); return; }
          // 费用：一张手牌或装备区的牌
          let cost = (act.cards || []).map((id) => this.findCard(p, id)).filter(Boolean);
          if (!cost.length) {
            const pool = this.selectableCards(p);
            if (!pool.length) { this.log('【离间】没有可弃置的牌', 'info'); return; }
            const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '【离间】：弃置一张牌（手牌或装备区）', cards: pool, min: 1, max: 1 });
            cost = (sel || []).map((x) => this.findCard(p, x.id)).filter(Boolean);
          }
          if (!cost.length) return;
          p.used.lijian = true;
          const spent = cost[0];
          this.removeAnyCard(p, spent.id);
          this.toDiscard([spent]);
          await this.afterLoseCards(p, [spent]);
          this.announceSkill(p, '离间', `：${this.nameOf(targets[0])} 与 ${this.nameOf(targets[1])} 决斗`);
          await this.useAsDuel(targets[0], { id: -2, name: 'juedou', type: 'trick', suit: 'none', rank: 0, color: 'none', cards: [] }, targets[1]);
          return;
        }
        case 'jieyin': {
          if (cards.length < 2 || !targets[0]) return;
          p.used.jieyin = true;
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          this.toDiscard(cards);
          await this.afterLoseCards(p, cards, true);
          await this.recover(p, 1, p, '结姻');
          await this.recover(targets[0], 1, p, '结姻');
          this.announceSkill(p, '结姻');
          return;
        }
        case 'jijiang':
        case 'j_jijiang': {
          const allies = this.aliveOrder(p.seat).filter((q) => q.kingdom === '蜀');
          for (const a of allies) {
            const r = await this.askForNamedCard(a, 'sha', `主公 ${this.nameOf(p)} 发动【激将】，是否替其打出【杀】？`);
            if (r) {
              // 使用的是与响应者打出的牌相同牌面、相同实体牌的【杀】
              const c = Object.assign(this.slashFromResponse(-3, Object.assign({}, r, { skill: 'jijiang' })), { _noCount: false });
              this.announceSkill(p, '激将', `，${this.nameOf(a)} 打出【杀】`);
              // 界刘备【激将】①：因响应此技能打出【杀】的角色摸一张牌
              if (p.skills.includes('j_jijiang')) {
                this.drawCards(a, 1, '激将');
                this.log(`${this.nameOf(a)} 响应【激将】，摸一张牌`, 'skill');
                await this.jijiangReward(a); // ②：回合外打出【杀】可令主公摸一张
              }
              this.putTable(c, p);
              await this.resolveSlash(p, c, targets);
              this.table = this.table.filter((x) => x !== c);
              return;
            }
          }
          this.announceSkill(p, '激将', '，无蜀势力角色响应');
          return;
        }
        case 'qiangxi': {
          p.used.qiangxi = true;
          this.announceSkill(p, '强袭');
          // 「弃置一张武器牌」含手牌里的武器牌
          const weapons = this.selectableCards(p).filter((c) => c.subtype === 'weapon');
          const hasWeapon = weapons.length > 0;
          const opt = await this.askOption(p, '【强袭】：失去 1 点体力，或弃置武器牌', hasWeapon ? ['hp', 'weapon'] : ['hp'], ['失去 1 点体力', '弃置武器']);
          if (opt === 'weapon' && hasWeapon) {
            const sel = weapons.length > 1 ? await this.ask(p, { type: 'chooseCards', player: p, reason: '强袭：弃置一张武器牌', cards: weapons, min: 1, max: 1 }) : null;
            const w = this.removeAnyCard(p, ((sel && sel[0]) || weapons[0]).id);
            if (w) { this.toDiscard([w]); await this.afterLoseCards(p, [w]); }
          }
          else await this.loseHp(p, 1, '强袭');
          if (p.alive && targets[0] && targets[0].alive) await this.damage({ source: p, target: targets[0], amount: 1, reason: '强袭' });
          return;
        }
        case 'quhu': {
          const t = targets[0];
          // 拼点需要双方各扣置一张手牌
          if (!t || !t.alive || !p.hand.length || !t.hand.length) return;
          p.used.quhu = true;
          this.announceSkill(p, '驱虎', `，与 ${this.nameOf(t)} 拼点`);
          const win = await this.pindian(p, t, '驱虎');
          if (win) {
            const cands = this.alivePlayers.filter((q) => q.seat !== t.seat && this.inAttackRange(t, q)).map((q) => q.seat);
            if (cands.length) {
              const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '驱虎：选择被伤害的角色', candidates: cands, min: 1, max: 1, must: true });
              if (sel && sel[0] != null) await this.damage({ source: t, target: this.players[sel[0]], amount: 1, reason: '驱虎' });
            }
          } else await this.damage({ source: t, target: p, amount: 1, reason: '驱虎' });
          return;
        }
        case 'tianyi': {
          const t = targets[0];
          // 拼点需要双方各扣置一张手牌
          if (!t || !t.alive || !p.hand.length || !t.hand.length) return;
          p.used.tianyi = true;
          this.announceSkill(p, '天义');
          this.emit();
          const win = await this.pindian(p, t, '天义');
          if (win) { p.flags.tianyiWin = true; p.flags.extraSlash = (p.flags.extraSlash || 0) + 1; this.log(`${this.nameOf(p)} 赢下【天义】，本回合可额外使用一张【杀】且无距离限制`, 'skill'); }
          else { p.flags.tianyiLose = true; this.log(`${this.nameOf(p)} 未赢下【天义】，本回合不能使用【杀】`, 'skill'); }
          return;
        }
        case 'luanji': {
          if (cards.length < 2 || this.suitOf(p, cards[0]) !== this.suitOf(p, cards[1])) return;
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          this.toDiscard(cards);
          await this.afterLoseCards(p, cards, true);
          const vc = { id: cards[0].id, name: 'wanjian', type: 'trick', suit: this.suitOf(p, cards[0]), rank: cards[0].rank, color: this.colorOf(p, cards[0]), cards: cards.slice(), skill: 'luanji', _inDiscard: true };
          this.announceSkill(p, '乱击');
          this.putTable(vc, p);
          // 统一入口：乱击是「使用普通锦囊牌」，集智/无谋/奋威等必须触发
          await this.fireHook('cardUsed', p, vc, this.alivePlayers.filter((q) => q.seat !== p.seat));
          await this.resolveAOE(p, vc, await this.fenweiFilter(vc, this.alivePlayers.filter((q) => q.seat !== p.seat)), 'shan', 1);
          this.table = this.table.filter((c) => c !== vc);
          return;
        }
        case 'tiaoxin': {
          p.used.tiaoxin = true;
          const t = targets[0];
          if (!t) return;
          this.announceSkill(p, '挑衅', `，令 ${this.nameOf(t)} 使用【杀】`);
          const r = await this.askForSha(t, { reason: `【挑衅】：对 ${this.nameOf(p)} 使用一张【杀】，否则其弃你一张牌`, mustUse: false, forcedTarget: p.seat, opponent: p.seat });
          if (r) {
            const vc = this.slashFromResponse(-7, r);
            this.putTable(vc, t);
            await this.resolveSlash(t, vc, [p]);
            this.table = this.table.filter((c) => c !== vc);
          } else {
            const equipBefore = Object.values(t.equips).filter(Boolean);
            const handBefore = t.hand.length;
            // 挑衅：「弃置其一张牌」只含手牌+装备，判定区的牌不属于此范围
            const c = await this.pickCardFrom(t, p, { zones: ['hand', 'equip'], reason: '挑衅：弃置其一张牌' });
            if (c) { this.toDiscard([c]); if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(t, [c], t.hand.length === handBefore - 1); this.log(`${this.nameOf(p)} 弃置 ${this.nameOf(t)} 一张牌`, 'skill'); }
          }
          return;
        }
        case 'fangquan': { p.flags.fangquan = targets[0] ? targets[0].seat : -1; p.skip.play = true; this.announceSkill(p, '放权', `，跳过出牌阶段`); return; }
        case 'zhijian': {
          if (!cards.length || !targets[0]) return;
          const c = cards[0];
          const slot = c.subtype;
          if (!slot || c.type !== 'equip') { this.log('【直谏】只能置入装备牌', 'info'); return; }
          // 官方：不可替换原装备（目标对应装备槽必须为空）
          if (targets[0].equips[slot]) {
            this.log(`【直谏】：${this.nameOf(targets[0])} 该装备栏已有装备，不可替换`, 'info');
            this.emit();
            return;
          }
          p.hand = p.hand.filter((x) => x.id !== c.id);
          targets[0].equips[slot] = c;
          await this.afterLoseCards(p, [c], true);
          this.drawCards(p, 1, '直谏');
          this.announceSkill(p, '直谏', `，对 ${this.nameOf(targets[0])}`);
          return;
        }
        case 'luanwu': {
          p.once.luanwu = true;
          this.announceSkill(p, '乱武');
          for (const q of this.alivePlayers) {
            if (this.over) break;
            if (q.seat === p.seat || !q.alive) continue;
            // 空城：没有手牌的角色不能成为【杀】的目标，不能作为“最近角色”被指定
            const nearest = this.nearestPlayers(q).filter((x) => !(x.skills.includes('kongcheng') && x.hand.length === 0));
            if (!nearest.length) {
              this.log(`【乱武】：${this.nameOf(q)} 最近的角色均无法成为【杀】目标，失去 1 点体力`, 'skill');
              await this.loseHp(q, 1, '乱武');
              continue;
            }
            const ts = await this.ask(q, { type: 'chooseTargets', player: q, reason: '【乱武】：选择最近的一名角色作为【杀】的目标', candidates: nearest.map((x) => x.seat), min: 1, max: 1, must: true });
            const tgt = (ts && nearest.find((x) => x.seat === ts[0])) || nearest[0];
            const r = await this.askForSha(q, { reason: `【乱武】：对 ${this.nameOf(tgt)} 使用一张【杀】，否则失去 1 点体力`, mustUse: false, forcedTarget: tgt.seat, opponent: tgt.seat });
            if (r) {
              const vc = this.slashFromResponse(-8, r);
              this.putTable(vc, q);
              await this.resolveSlash(q, vc, [tgt]);
              this.table = this.table.filter((c) => c !== vc);
            } else await this.loseHp(q, 1, '乱武');
          }
          return;
        }
        case 'shensu': {
          p.flags.shensuUsed = true;
          p.skip.judge = true; p.skip.draw = true;
          const vc = { id: -4, name: 'sha', type: 'basic', nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [], _noCount: true };
          this.announceSkill(p, '神速', `，视为使用一张无距离限制的【杀】`);
          await this.resolveSlash(p, vc, targets);
          return;
        }
        case 'jushou': { p.flags.jushou = true; this.drawCards(p, 3, '据守'); p.flipped = !p.flipped; this.announceSkill(p, '据守', `摸三张并翻面`); return; }
        case 'dimeng': {
          if (targets.length < 2 || !targets[0] || !targets[1]) return;
          // 选的两人不满足条件时不算发动；电脑仍标记，避免反复尝试
          if (!p.isHuman) p.used.dimeng = true;
          const diff = Math.abs(targets[0].hand.length - targets[1].hand.length);
          if (!targets[0].hand.length && !targets[1].hand.length) { this.log('【缔盟】两名角色都没有手牌，无牌可换', 'info'); return; }
          if (this.selectableCards(p).length < diff) { this.log(`【缔盟】需要弃 ${diff} 张牌，牌不足无法发动`, 'info'); return; }
          const need = diff;
          const sel = !need ? [] : await this.ask(p, { type: 'chooseCards', player: p, reason: `缔盟：弃 ${need} 张牌`, cards: this.selectableCards(p), min: need, max: need });
          if (!sel || sel.length < need) return;
          p.used.dimeng = true;
          const paid = sel.map((c) => this.removeAnyCard(p, c.id)).filter(Boolean);
          this.toDiscard(paid);
          await this.afterLoseCards(p, paid); // 同时弃置，按登记的区域分组
          const h0 = targets[0].hand.slice(), h1 = targets[1].hand.slice();
          targets[0].hand = h1.slice(); targets[1].hand = h0.slice();
          // 交换后补失去/获得钩子
          for (const c of h1) this.afterCardGain(targets[0], [c]);
          for (const c of h0) this.afterCardGain(targets[1], [c]);
          if (h0.length) await this.afterLoseCards(targets[0], h0, true);
          if (h1.length) await this.afterLoseCards(targets[1], h1, true);
          this.announceSkill(p, '缔盟', `交换 ${this.nameOf(targets[0])} 与 ${this.nameOf(targets[1])} 的手牌`);
          this.emit();
          return;
        }
        case 'huashen': {
          const opts = p.marks.huashen.options;
          const idx = await this.ask(p, {
            type: 'chooseOption', player: p, reason: '化身：选择要展示的化身牌',
            options: opts.map((o, i) => ({ id: String(i), label: o.general.name })),
          });
          if (idx != null && opts[Number(idx)]) await this.applyHuashen(p, Number(idx));
          return;
        }
        case 'zhiba': {
          const lord = this.lord;
          if (!lord || !lord.alive || !p.hand.length || !lord.hand.length) return;
          p.used.zhiba = true;
          this.announceSkill(p, '制霸', `，与主公 ${this.nameOf(lord)} 拼点`);
          // 官方（BWIKI 孙策·经典）：若你已觉醒，你可以拒绝此拼点
          if (lord.once && lord.once.hunzi) {
            const refuse = await this.askOption(lord, '【制霸】：是否拒绝此拼点？', ['yes', 'no'], ['拒绝', '接受']);
            if (refuse === 'yes') {
              this.log(`${this.nameOf(lord)} 拒绝 ${this.nameOf(p)} 的【制霸】拼点`, 'info');
              this.emit();
              return;
            }
          }
          const win = await this.pindian(p, lord, '制霸');
          const pi = this._pindianCards || [];
          if (!pi.length) { this.log('【制霸】拼点未进行', 'info'); return; }
          if (!win) {
            // 拼点后的钩子可能已把弃牌堆洗回牌堆，只能拿仍在弃牌堆里的
            const inPile = () => pi.filter((c) => this.discardPile.includes(c));
            const take = lord.alive && inPile().length
              ? await this.askOption(lord, '【制霸】：是否获得拼点的牌？', ['yes', 'no'], ['获得', '放弃']) : 'no';
            if (take !== 'yes') return;
            const got = inPile();
            for (const c of got) {
              this.discardPile = this.discardPile.filter((x) => x.id !== c.id);
              lord.hand.push(c);
              this.afterCardGain(lord, [c]);
            }
            this.log(`${this.nameOf(p)} 未赢下【制霸】，${this.nameOf(lord)} 获得 ${got.length} 张拼点牌`, 'info');
          } else this.log(`${this.nameOf(p)} 赢下【制霸】`, 'info');
          return;
        }
        case 'jixi': {
          const t = targets[0];
          if (!t) return;
          // 只列出能对该目标使用的田（黑色田不能指定【帷幕】角色）；只有一张时不必询问
          const pool = this.tianOf(p).filter((c) => this.legalTargetsFor(p, 'shunshou', 'jixi', [c]).includes(t.seat));
          if (!pool.length) return;
          let pick = pool[0];
          if (pool.length > 1) {
            const id = await this.ask(p, { type: 'pickFrom', player: p, cards: pool.slice(), reason: '急袭：选择一张「田」', cancelable: true });
            pick = pool.find((c) => c.id === id);
            if (!pick) return; // 取消：田留在武将牌上
          }
          // 走统一的使用牌入口：集智 / 无谋 / 谦逊（界）/ 无懈等与普通【顺手牵羊】一致，结算后该牌进弃牌堆
          await this.useVirtualCard(p, [pick], 'shunshou', 'jixi', [t], act);
          return;
        }
        case 'shensu2': {
          const eqs = Object.values(p.equips).filter(Boolean).map((c) => ({ cardId: c.id, label: this.cardText(c) }));
          if (!eqs.length) return;
          const r = await this.ask(p, { type: 'response', player: p, need: 'discardEquip', options: eqs, reason: '神速②：弃置一张装备牌' });
          if (!r || r.cardId == null) return;
          const c = this.findCard(p, r.cardId);
          if (c) { this.removeAnyCard(p, c.id); this.toDiscard([c]); await this.afterLoseCards(p, [c]); }
          p.flags.shensu2Used = true;
          p.skip.play = true;
          const vc = { id: -10, name: 'sha', type: 'basic', nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [], _noCount: true };
          this.announceSkill(p, 'shensu', `（第二段），视为使用一张无距离【杀】`);
          await this.resolveSlash(p, vc, targets);
          return;
        }
        case 'guhuo': {
          if (!cards.length) return;
          const phys = cards[0];
          // 可声明：全部基本牌 + 全部普通锦囊（自动排除装备与延时锦囊）
          const names = Object.keys(CARDS).filter((n) => {
            const d = CARDS[n];
            if (!d || (d.type !== 'basic' && d.type !== 'trick')) return false;
            // 声明的牌同样受出牌阶段使用次数限制
            if (['sha', 'huosha', 'leisha'].includes(n) && !this.canUseSlash(p)) return false;
            if (n === 'jiu' && !this.canUseJiu(p)) return false;
            // 只能声明此刻能使用的牌：响应牌不行，【桃】要已受伤，单体牌要有合法目标
            if (['shan', 'wuxie'].includes(n) || d.responseOnly) return false;
            if (n === 'tao' && p.hp >= p.maxHp) return false;
            if (['sha', 'huosha', 'leisha', 'juedou', 'guohe', 'shunshou', 'huogong'].includes(n)) return this.legalTargetsFor(p, n, 'guhuo', [phys]).length > 0;
            if (n === 'jiedao') return this.legalTargetsFor(p, n, 'guhuo', [phys]).some((k) => this.legalSecondTargetsFor(p, n, k).length);
            return true;
          });
          const declared = await this.ask(p, {
            type: 'chooseOption', player: p, reason: '【蛊惑】：声明一张牌',
            options: names.map((n) => ({ id: n, label: CARDS[n].name })),
          });
          const dn = declared;
          if (!names.includes(dn)) return;
          const ONE = ['sha', 'huosha', 'leisha', 'juedou', 'guohe', 'shunshou', 'huogong'];
          const AOE = ['nanman', 'wanjian'];
          const GLOBAL = ['taoyuan', 'wugu'];
          const SELF = ['wuzhong', 'tao', 'jiu'];
          let tgt = [];
          // 帷幕：黑色锦囊不能指定
          const legalFor = (q) => !(q.skills.includes('weimu') && CARDS[dn].type === 'trick' && this.colorOf(p, phys) === 'black');
          if (dn === 'jiedao') {
            const first = this.legalTargetsFor(p, 'jiedao', 'guhuo', [phys]);
            if (!first.length) { this.log('【蛊惑】没有可指定的持武器角色', 'info'); return; }
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '蛊惑：选择持武器的角色', candidates: first, min: 1, max: 1, must: true });
            const killer = this.players[(ts || [])[0]];
            if (!killer) return;
            const second = this.legalSecondTargetsFor(p, 'jiedao', killer.seat);
            if (!second.length) { this.log('【蛊惑】没有可被借刀杀人的目标', 'info'); return; }
            const ts2 = await this.ask(p, { type: 'chooseTargets', player: p, reason: '蛊惑：选择【杀】的目标', candidates: second, min: 1, max: 1, must: true });
            const victim = this.players[(ts2 || [])[0]];
            if (!victim) return;
            tgt = [killer, victim];
          } else if (dn === 'tiesuo') {
            const cands = this.alivePlayers.filter(legalFor).map((q) => q.seat);
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '蛊惑：选择至多两名角色横置/重置', candidates: cands, min: 1, max: 2, must: true });
            tgt = (ts || []).map((s2) => this.players[s2]).filter(Boolean);
          } else if (ONE.includes(dn)) {
            const cands = this.legalTargetsFor(p, dn, 'guhuo', [phys]);
            if (!cands.length) { this.log(`【蛊惑】声明【${CARDS[dn].name}】没有合法目标`, 'info'); return; }
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: `蛊惑：为【${CARDS[dn].name}】选择目标`, candidates: cands, min: 1, max: 1, must: true });
            tgt = (ts || []).map((s2) => this.players[s2]).filter(Boolean);
          } else if (AOE.includes(dn)) {
            tgt = this.alivePlayers.filter((q) => q.seat !== p.seat);
          } else if (GLOBAL.includes(dn)) {
            tgt = this.alivePlayers.filter(legalFor);
          } else if (SELF.includes(dn)) {
            tgt = [p];
          }
          // 质疑
          const doubters = [];
          for (const q of this.alivePlayers) {
            if (q.seat === p.seat) continue;
            const r = await this.askOption(q, `【蛊惑】：${this.nameOf(p)} 声明【${CARDS[dn].name}】，是否质疑？`, ['yes', 'no'], ['质疑', '不质疑']);
            if (r === 'yes') doubters.push(q);
          }
          p.hand = p.hand.filter((c) => c.id !== phys.id);
          await this.afterLoseCards(p, [phys], true);
          this.announceSkill(p, '蛊惑', `，声明【${CARDS[dn].name}】${doubters.length ? '，质疑者：' + doubters.map((q) => this.nameOf(q)).join('、') : '，无人质疑'}`);
          this.emit();
          let resolve = doubters.length === 0;
          if (doubters.length) {
            this.log(`展示：${this.cardText(phys)}`, 'info');
            const real = phys.name === dn;
            if (real) {
              for (const q of doubters) await this.loseHp(q, 1, '蛊惑');
              resolve = this.suitOf(p, phys) === 'heart';
            } else {
              for (const q of doubters) this.drawCards(q, 1, '蛊惑');
              resolve = false;
            }
          }
          if (!resolve) { this.toDiscard([phys]); return; }
          const vc = { id: phys.id, name: dn, type: CARDS[dn].type, suit: this.suitOf(p, phys), rank: phys.rank, color: this.colorOf(p, phys), cards: [phys], skill: 'guhuo', nature: CARDS[dn].nature || 'normal' };
          await this.fireHook('cardUsed', p, vc, tgt ? [tgt] : []);
          if (!p.alive) { this.toDiscard([phys]); return; }
          this.putTable(vc, p);
          await this.resolveVirtualCard(p, vc, await this.fenweiFilter(vc, tgt), {});
          this.table = this.table.filter((c) => c !== vc);
          // 巨象：蛊惑声明的【南蛮入侵】结算结束后由祝融获得
          const jxGain = dn === 'nanman' ? this.juxiangGain(p, vc.cards) : false;
          // 奸雄等已拿走实体牌时不能再弃置一次
          if (!jxGain && !vc.keep) this.toDiscard(vc.cards);
          return;
        }
        case 'zhangba': {
          if (cards.length < 2 || !this.canUseSlash(p)) return;
          p.hand = p.hand.filter((c) => !cards.some((x) => x.id === c.id));
          await this.afterLoseCards(p, cards, true);
          const vc = Object.assign({ id: cards[0].id, name: 'sha', type: 'basic', nature: 'normal', skill: 'zhangba' }, this.slashFace(p, cards));
          this.putTable(vc, p);
          await this.resolveSlash(p, vc, targets);
          this.table = this.table.filter((c) => c !== vc);
          if (!vc.keep) this.toDiscard(vc.cards);
          this.announceSkill(p, '丈八蛇矛', `将两张手牌当【杀】`);
          return;
        }
        case 'huangtian': {
          const lord = this.lord;
          if (!lord || !lord.alive || lord.seat === p.seat) return;
          const give = cards[0];
          if (!give || (give.name !== 'shan' && give.name !== 'shandian')) { this.log('【黄天】只能将【闪】或【闪电】交给张角', 'info'); return; }
          p.used.huangtian = true;
          p.hand = p.hand.filter((c) => c.id !== give.id);
          await this.afterLoseCards(p, [give], true);
          lord.hand.push(give);
          this.afterCardGain(lord, [give]);
          this.announceSkill(p, '黄天', `交给主公 ${this.cardText(give)}`);
          return;
        }
        case 'qiaobian': {
          if (!cards.length) return;
          const cost = cards[0];
          const opt = await this.askOption(p, '【巧变】：弃置一张手牌并选择跳过的阶段', ['play', 'discard', 'no'], ['跳过出牌阶段（并移动场上一张牌）', '跳过弃牌阶段', '不发动']);
          if (opt === 'no') return;
          p.used.qiaobian = true;
          p.hand = p.hand.filter((c) => c.id !== cost.id);
          this.toDiscard([cost]);
          await this.afterLoseCards(p, [cost], true);
          if (opt === 'discard') {
            p.skip.discard = true;
            this.announceSkill(p, '巧变', `跳过弃牌阶段`);
            return;
          }
          p.skip.play = true;
          this.announceSkill(p, '巧变', `跳过出牌阶段`);
          await this.qiaobianMove(p);
          return;
        }
        default: {
          this.log(`技能【${SKILLS[S] ? SKILLS[S].name : S}】暂未实现完整结算`, 'info');
          return;
        }
      }
    },

    async pindian(p, t, reason) {
      this._pindianCards = null; // 拼点未进行时不能让后续效果拿到上一次的拼点牌
      if (!p.hand.length || !t.hand.length) return false;
      const a = await this.ask(p, { type: 'chooseCards', player: p, reason: `【${reason}】拼点：选择一张手牌`, cards: p.hand.slice(), min: 1, max: 1 });
      const b = await this.ask(t, { type: 'chooseCards', player: t, reason: `【${reason}】拼点：选择一张手牌`, cards: t.hand.slice(), min: 1, max: 1 });
      if (!a || !a.length || !b || !b.length) return false;
      const ca = p.hand.find((c) => c.id === a[0].id), cb = t.hand.find((c) => c.id === b[0].id);
      if (!ca || !cb) return false;
      p.hand = p.hand.filter((c) => c !== ca); t.hand = t.hand.filter((c) => c !== cb);
      this._pindianCards = [ca, cb];
      this.toDiscard([ca, cb]);
      // 拼点牌也是失去手牌：连营/屯田等钩子必须触发（业界口径：拼点后置入弃牌堆）
      await this.afterLoseCards(p, [ca], true);
      await this.afterLoseCards(t, [cb], true);
      const win = ca.rank > cb.rank;
      const tie = ca.rank === cb.rank;
      this.log(`【${reason}】拼点：${this.nameOf(p)} ${this.cardText(ca)} vs ${this.nameOf(t)} ${this.cardText(cb)} → ${tie ? '平局' : win ? this.nameOf(p) + ' 赢' : this.nameOf(t) + ' 赢'}`, 'pindian');
      const cardInfo = (c) => ({ name: c.name, suit: c.suit, rank: c.rank, color: c.color });
      this.recent.push({
        kind: 'pindian', reason: reason,
        a: { seat: p.seat, name: this.nameOf(p), card: cardInfo(ca) },
        b: { seat: t.seat, name: this.nameOf(t), card: cardInfo(cb) },
        win: win, tie: tie,
      });
      if (this.recent.length > 200) this.recent.shift();
      this.emit();
      await this.pause(1700);
      return win;
    },

    nearestPlayers(p) {
      const others = this.alivePlayers.filter((q) => q.seat !== p.seat);
      if (!others.length) return [];
      const min = Math.min(...others.map((q) => this.distance(p, q)));
      return others.filter((q) => this.distance(p, q) === min);
    },

    async skillTrigger(event, p, data) {
      // 只有【死亡时】允许已阵亡角色触发；其余事件不再向死者派发技能
      if (!p || (event !== 'onDeath' && !p.alive)) return null;
      switch (event) {
        case 'phaseStart': return this.skillPhaseStart(p);
        case 'drawPhase': return this.skillDrawPhase(p);
        case 'endPhase': return this.skillEndPhase(p);
        case 'afterDamage': return this.skillAfterDamage(p, data);
        case 'onDeath': return this.skillOnDeath(p, data);
        default: return null;
      }
    },

    // 神速：视为使用无距离限制的【杀】，只受空城等合法性限制
    shensuTargets(p) {
      return this.alivePlayers.filter((q) => q.seat !== p.seat && !(q.skills.includes('kongcheng') && q.hand.length === 0)).map((q) => q.seat);
    },

    // ================= 阶段开始钩子：神速 / 巧变 =================
    // 神速①：判定阶段开始时；神速②：摸牌阶段与出牌阶段之间；
    // 巧变：判定/摸牌/出牌/弃牌阶段开始时，每个阶段各可发动一次。
    async skillPhaseHook(p, phase) {
      // 泰然（司马师）：出牌阶段开始时，失去以此法回复的体力并弃置以此法获得的手牌
      if (phase === 'play' && has(p, 'j_tairan') && p.flags && p.flags.tairan) {
        const tr = p.flags.tairan;
        delete p.flags.tairan;
        if (tr.hp > 0) await this.loseHp(p, tr.hp, '泰然');
        if (!p.alive) return;
        const cards = (tr.ids || []).map((id) => this.findCard(p, id)).filter(Boolean);
        if (cards.length) {
          p.hand = p.hand.filter((c) => cards.indexOf(c) < 0);
          this.toDiscard(cards);
          await this.afterLoseCards(p, cards, true);
        }
        this.announceSkill(p, '泰然', `，失去 ${tr.hp} 点体力并弃置 ${cards.length} 张牌`);
        this.emit();
      }
      // 神速①：跳过判定+摸牌，视为使用无距离【杀】
      if (phase === 'judge' && has(p, 'shensu') && !p.flags.shensuUsed) {
        const cands = this.shensuTargets(p);
        if (cands.length) {
          const r = await this.askOption(p, '【神速①】：是否跳过判定阶段和摸牌阶段，视为使用一张无距离限制的【杀】？', ['yes', 'no'], ['发动', '不发动']);
          if (r === 'yes') {
            p.flags.shensuUsed = true;
            p.skip.judge = true; p.skip.draw = true;
            const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '神速：选择【杀】的目标', candidates: cands, min: 1, max: 1, must: true });
            const t = sel && this.players[sel[0]];
            if (t) await this.resolveSlash(p, { id: -5, name: 'sha', type: 'basic', nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [], _noCount: true }, [t]);
            this.announceSkill(p, 'shensu', `（第一段），跳过判定与摸牌阶段`);
            this.emit();
            return;
          }
        }
      }
      // 神速②：摸牌阶段与出牌阶段之间，弃一张装备，视为使用无距离【杀】并跳过出牌阶段
      if (phase === 'play' && !p.skip.play && has(p, 'shensu') && !p.flags.shensu2Used && this.selectableCards(p).some((c) => c.type === 'equip')) {
        const cands = this.shensuTargets(p);
        if (cands.length) {
          const r = await this.askOption(p, '【神速②】：是否弃置一张装备牌，视为使用一张无距离限制的【杀】并跳过出牌阶段？', ['yes', 'no'], ['发动', '不发动']);
          if (r === 'yes') {
            // 「弃置一张装备牌」含手牌里的装备牌
            const eqs = this.selectableCards(p).filter((c) => c.type === 'equip').map((c) => ({ cardId: c.id, label: this.cardText(c) }));
            const er = await this.ask(p, { type: 'response', player: p, need: 'discardEquip', options: eqs, reason: '神速②：弃置一张装备牌' });
            const ec = er && er.cardId != null ? this.findCard(p, er.cardId) : null;
            if (ec) {
              this.removeAnyCard(p, ec.id);
              this.toDiscard([ec]);
              await this.afterLoseCards(p, [ec]);
              p.flags.shensu2Used = true;
              p.skip.play = true;
              const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '神速②：选择【杀】的目标', candidates: cands, min: 1, max: 1, must: true });
              const t = sel && this.players[sel[0]];
              if (t) await this.resolveSlash(p, { id: -10, name: 'sha', type: 'basic', nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [], _noCount: true }, [t]);
              this.announceSkill(p, 'shensu', `（第二段），弃置 ${this.cardText(ec)}，跳过出牌阶段`);
              this.emit();
            }
          }
        }
      }
      if (!p.alive || this.over || p.skip[phase]) return;
      // 巧变：阶段开始时弃一张手牌跳过该阶段；原文没有次数限制，不同阶段可各发动一次
      const QIAO = { judge: '判定', draw: '摸牌', play: '出牌', discard: '弃牌' };
      if (QIAO[phase] && has(p, 'qiaobian') && p.hand.length) {
        const r = await this.askOption(p, `【巧变】：是否弃置一张手牌，跳过${QIAO[phase]}阶段？`, ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '巧变：弃置一张手牌', cards: p.hand.slice(), min: 1, max: 1 });
          const c = sel && sel.length ? this.findCard(p, sel[0].id) : null;
          if (c) {
            p.hand = p.hand.filter((x) => x.id !== c.id);
            this.toDiscard([c]);
            await this.afterLoseCards(p, [c], true);
            p.skip[phase] = true;
            this.announceSkill(p, '巧变', `弃置 ${this.cardText(c)}，跳过${QIAO[phase]}阶段`);
            if (phase === 'draw') {
              const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length).map((q) => q.seat);
              if (cands.length) {
                const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '巧变：选择至多两名角色各获得一张手牌', candidates: cands, min: 1, max: 2 });
                for (const s2 of (ts || []).slice(0, 2)) {
                  const q = this.players[s2];
                  if (q && q.hand.length) {
                    const got = q.hand[this.rand(q.hand.length)];
                    q.hand = q.hand.filter((x) => x !== got);
                    await this.afterLoseCards(q, [got], true);
                    p.hand.push(got);
                    this.afterCardGain(p, [got]);
                  }
                }
              }
            } else if (phase === 'play') {
              await this.qiaobianMove(p);
            }
            this.emit();
          }
        }
      }
    },

    async skillPhaseStart(p) {
      // 化身优先结算：回合开始时先确定/替换展示的化身牌及技能，
      // 这样本阶段后续的觉醒技等检查能看到化身获得的技能。
      if (has(p, 'huashen')) {
        this.initHuashen(p);
        await this.ensureHuashenSkill(p);
        await this.tryHuashenSwap(p, 'huashen');
      }
      if (has(p, 'yinghun') && p.hp < p.maxHp) {
        const lost = p.maxHp - p.hp;
        const r = await this.askOption(p, `【英魂】：已损失 ${lost} 点体力，是否发动？`, ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '英魂：选择一名其他角色', candidates: this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat), min: 1, max: 1 });
          const t = sel && this.players[sel[0]];
          if (t) {
            // 由孙坚选择模式，由目标决定弃置哪些牌
            const mode = await this.askOption(p, `【英魂】：令 ${this.nameOf(t)} 摸 ${lost} 张后弃 1 张，还是摸 1 张后弃 ${lost} 张？`, ['draw', 'discard'], ['摸牌后弃 1 张', '摸 1 张后弃牌']);
            this.announceSkill(p, '英魂', `（${mode === 'draw' ? `摸${lost}弃1` : `摸1弃${lost}`}）`);
            if (mode === 'draw') {
              this.drawCards(t, lost, '英魂');
              if (this.selectableCards(t).length) {
                const ds = await this.ask(t, { type: 'chooseCards', player: t, reason: '英魂：弃置一张牌', cards: this.selectableCards(t), min: 1, max: 1 });
                const dc = (ds || []).map((x) => this.findCard(t, x.id)).filter(Boolean)[0];
                if (dc) { this.removeAnyCard(t, dc.id); this.toDiscard([dc]); await this.afterLoseCards(t, [dc]); }
              }
            } else {
              this.drawCards(t, 1, '英魂');
              const n = Math.min(lost, this.selectableCards(t).length);
              if (n > 0) {
                const ds = await this.ask(t, { type: 'chooseCards', player: t, reason: `英魂：弃置 ${n} 张牌`, cards: this.selectableCards(t), min: n, max: n });
                const picked = (ds || []).slice(0, n).map((x) => this.findCard(t, x.id)).filter(Boolean);
                for (const dc of picked) { this.removeAnyCard(t, dc.id); this.toDiscard([dc]); }
                if (picked.length) await this.afterLoseCards(t, picked); // 按登记的区域分组
              }
            }
            this.emit();
          }
        }
      }
      if (has(p, 'zaoxian') && !p.once.zaoxian && this.tianOf(p).length >= 3) {
        p.once.zaoxian = true;
        await this.loseMaxHp(p, 1, '凿险');
        if (!p.alive) { this.emit(); return; }
        if (!p.skills.includes('jixi')) p.skills.push('jixi');
        this.announceSkill(p, '凿险', '（觉醒），获得【急袭】');
        this.emit();
      }
      if (has(p, 'zhiji') && !p.once.zhiji && p.hand.length === 0) {
        p.once.zhiji = true;
        await this.loseMaxHp(p, 1, '志继');
        if (!p.alive) { this.emit(); return; }
        const ch = await this.askOption(p, '【志继】：回复 1 点体力，或摸两张牌？', ['heal', 'draw'], ['回复 1 点体力', '摸两张牌']);
        if (ch === 'heal') await this.recover(p, 1, p, '志继'); else this.drawCards(p, 2, '志继');
        if (!p.skills.includes('guanxing') && !p.skills.includes('j_guanxing')) p.skills.push('guanxing'); // 双将已有界观星：同名技能不重复获得
        this.announceSkill(p, '志继', '（觉醒），获得【观星】'); this.emit();
      }
      if (has(p, 'ruoyu') && !p.once.ruoyu && p.role === 'lord') {
        const minHp = Math.min(...this.alivePlayers.map((q) => q.hp));
        if (p.hp === minHp) { p.once.ruoyu = true; p.maxHp += 1; await this.recover(p, 1, p, '若愚'); if (!p.skills.includes('jijiang')) p.skills.push('jijiang'); this.announceSkill(p, '若愚', '（觉醒），获得【激将】'); this.emit(); }
      }
      if (has(p, 'hunzi') && !p.once.hunzi && p.hp === 1) {
        p.once.hunzi = true;
        await this.loseMaxHp(p, 1, '魂姿');
        if (!p.alive) { this.emit(); return; }
        for (const s of ['yingzi', 'yinghun']) if (!p.skills.includes(s)) p.skills.push(s); // 双将可能已有
        this.announceSkill(p, '魂姿', '（觉醒），获得【英姿】和【英魂】');
        this.emit();
      }
      // 观星（诸葛亮 Po）：准备阶段观看 5 张（存活<4 时 3 张），可全部置底后在结束阶段再发动
      if (has(p, 'j_guanxing')) await this.skillGuanxingJ(p);
      // 替身（张飞 Po，限定技）：回复所有体力并摸等量牌
      if (has(p, 'j_tishen') && !p.once.tishen && p.hp < p.maxHp) {
        const r = await this.askOption(p, '【替身（限定技）】：是否回复所有体力，然后摸X张牌（X为回复的体力值）？', ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          p.once.tishen = true;
          const real = await this.recover(p, p.maxHp - p.hp, p, '替身');
          if (real > 0) this.drawCards(p, real, '替身');
          this.announceSkill(p, '替身', `，回复 ${real} 点体力并摸 ${real} 张牌`);
          this.emit();
        }
      }
      // 勤学（吕蒙 Po，觉醒技）：准备阶段手牌数比体力值多 2 或更多
      if (has(p, 'j_qinxue') && !p.once.j_qinxue && p.hand.length >= p.hp + 2) await this.awakenQinxue(p);
    },

    // 好施：是否发动（在正常摸牌数确定后询问，双将英姿 / 模式摸牌修正都按原数再 +2）
    async skillHaoshiAsk(p) {
      if (!has(p, 'haoshi')) return false;
      const r = await this.askOption(p, '【好施】：是否额外摸两张牌？若手牌超过 5 张，需将一半交给手牌最少的角色', ['yes', 'no'], ['发动', '正常摸牌']);
      if (r !== 'yes') return false;
      this.announceSkill(p, '好施', '：额外摸两张牌');
      return true;
    },
    // 好施：手牌多于 5 张时，将一半（向下取整）交给手牌最少的其他角色；并列时由鲁肃选择
    async skillHaoshiGive(p) {
      if (!p.alive || p.hand.length <= 5) return;
      const half = Math.floor(p.hand.length / 2);
      const others = this.alivePlayers.filter((q) => q.seat !== p.seat);
      if (!others.length) return;
      const least = Math.min(...others.map((q) => q.hand.length));
      const cands = others.filter((q) => q.hand.length === least);
      let t = cands[0];
      if (cands.length > 1) {
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: `好施：选择一名手牌最少的角色，交给其 ${half} 张牌`, candidates: cands.map((q) => q.seat), min: 1, max: 1 });
        t = (ts && cands.find((q) => q.seat === ts[0])) || t;
      }
      const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: `好施：交给 ${this.nameOf(t)} ${half} 张牌`, cards: p.hand.slice(), min: half, max: half });
      if (!sel) return;
      const ids = sel.map((x) => x.id);
      const moved = p.hand.filter((c) => ids.includes(c.id));
      p.hand = p.hand.filter((c) => !ids.includes(c.id));
      t.hand.push(...moved);
      for (const c of moved) this.afterCardGain(t, [c]);
      await this.afterLoseCards(p, moved, true);
      this.log(`${this.nameOf(p)} 将 ${moved.length} 张牌交给 ${this.nameOf(t)}`, 'skill');
    },

    async skillDrawPhase(p) {
      if (has(p, 'shuangxiong') && !p.flags.shuangxiong) {
        const r = await this.askOption(p, '【双雄】：是否改为进行判定并获得判定牌？', ['yes', 'no'], ['发动', '正常摸牌']);
        if (r === 'yes') {
          p.flags.shuangxiong = true;
          const j = await this.judge(p, '双雄');
          // 获得的是实体牌（红颜等只改判定视图）；已被【天妒】拿走时不再重复获得
          if (!j.gained && j.phys && j.phys.id >= 0) this.gainSpecific(p, j.phys);
          p.flags.shuangxiongColor = j.card.color;
          this.announceSkill(p, '双雄', `，本回合可将${j.card.color === 'red' ? '黑' : '红'}色手牌当【决斗】`);
          this.emit();
          return true;
        }
      }
      if (has(p, 'zaiqi') && p.hp < p.maxHp) {
        const r = await this.askOption(p, '【再起】：是否亮出牌堆顶 X 张牌（X 为已损失体力）？', ['yes', 'no'], ['发动', '正常摸牌']);
        if (r === 'yes') {
          const x = p.maxHp - p.hp;
          let heal = 0;
          for (let i = 0; i < x; i++) {
            if (this.deck.length === 0) this.reshuffle();
            const c = this.deck.pop(); if (!c) break;
            if (c.suit === 'heart') { heal++; this.toDiscard([c]); }
            else { p.hand.push(c); this.afterCardGain(p, [c]); }
          }
          if (heal) await this.recover(p, heal, p, '再起');
          this.announceSkill(p, '再起');
          this.emit();
          return true;
        }
      }
      return false;
    },

    async skillEndPhase(p) {
      // 袭爵（张虎乐綝）：结束阶段获得本回合造成伤害数的“爵”
      if (has(p, 'j_xijue')) {
        const x = p.flags.damageCount || 0;
        p.marks = p.marks || {};
        p.marks.jue = (p.marks.jue || 0) + x;
        this.announceSkill(p, '袭爵', `获得 ${x} 枚“爵”（当前 ${p.marks.jue}）`);
        this.emit();
      }
      // 袭爵（其他角色结束阶段）：移除 1 枚“爵”发动【骁果】
      for (const q of this.alivePlayers.slice()) {
        if (q.seat === p.seat || !p.alive || !has(q, 'j_xijue') || (q.marks.jue || 0) <= 0) continue;
        const basics = q.hand.filter((c) => c.type === 'basic');
        if (!basics.length) continue;
        const r = await this.askOption(q, `【袭爵】：是否移除 1 枚“爵”（剩余 ${q.marks.jue}）发动【骁果】？`, ['yes', 'no'], ['发动', '不发动']);
        if (r !== 'yes') continue;
        const sel = await this.ask(q, { type: 'chooseCards', player: q, reason: '骁果：弃置一张基本牌', cards: basics, min: 1, max: 1 });
        const c = sel && sel.length ? this.findCard(q, sel[0].id) : null;
        if (!c) continue;
        q.marks.jue -= 1;
        q.hand = q.hand.filter((x) => x.id !== c.id);
        this.toDiscard([c]);
        await this.afterLoseCards(q, [c], true);
        this.announceSkill(q, '骁果', `弃置 ${this.cardText(c)}`);
        // 「弃置一张装备牌」没有限定区域：手牌里的装备牌也可以弃
        const eqs = this.selectableCards(p).filter((x) => x.type === 'equip');
        const opts = eqs.length ? [{ id: 'equip', label: '弃置一张装备牌，其摸一张' }, { id: 'damage', label: '受到 1 点伤害' }] : [{ id: 'damage', label: '受到 1 点伤害' }];
        const ch = await this.ask(p, { type: 'chooseOption', player: p, reason: '骁果：请选择', options: opts });
        if (ch === 'equip' && eqs.length) {
          const es = eqs.length === 1 ? eqs : await this.ask(p, { type: 'chooseCards', player: p, reason: '骁果：弃置一张装备牌', cards: eqs, min: 1, max: 1 });
          const card = this.removeAnyCard(p, ((es && es[0]) || eqs[0]).id);
          if (card) { this.toDiscard([card]); await this.afterLoseCards(p, [card]); this.drawCards(q, 1, '骁果'); }
        } else {
          await this.damage({ source: q, target: p, amount: 1, reason: '骁果' });
        }
      }
      // 诛害（徐庶）：其他角色的结束阶段，若其本回合造成过伤害，可对其使用一张【杀】
      if (p.alive && p.flags && p.flags.dealtDamage) {
        for (const q of this.alivePlayers.slice()) {
          if (q.seat === p.seat || !has(q, 'zhuhai') || !p.alive) continue;
          // 真【杀】与转化的【杀】（双将武圣 / 龙胆等）都可用；禁用手牌时 shaOptions 为空。AI 有真【杀】时不拿别的牌转化
          let opts = this.shaOptions(q).filter((o) => o.cardId2 == null && o.skill !== 'guhuo')
            .map((o) => ({ as: o.as, skill: o.skill, card: this.findCard(q, o.cardId) }))
            .filter((o) => { const a = o.card && this.cardActionFor(q, [o.card], o.as, o.skill, { ignoreSlashLimit: true }); return !!a && a.targetCandidates.includes(p.seat); });
          if (!q.isHuman && opts.some((o) => !o.skill)) opts = opts.filter((o) => !o.skill);
          if (!opts.length) continue;
          const r = await this.askOption(q, `【诛害】：${this.nameOf(p)} 本回合造成过伤害，是否对其使用一张【杀】？`, ['yes', 'no'], ['发动', '放弃'], { otherSeat: p.seat });
          if (r !== 'yes') continue;
          let use = opts[0];
          if (opts.length > 1) {
            const sel = await this.ask(q, { type: 'chooseCards', player: q, reason: '诛害：选择一张【杀】', cards: opts.map((o) => o.card), min: 1, max: 1 });
            use = sel && sel.length ? opts.find((o) => o.card.id === sel[0].id) : null;
            if (!use) continue; // 取消选牌即不发动
          }
          this.announceSkill(q, '诛害', `对 ${this.nameOf(p)} 使用【杀】`);
          await this.useVirtualCard(q, [use.card], use.as, use.skill, [p]);
        }
      }
      if (has(p, 'bengqiang')) {
        const alive = this.alivePlayers;
        const minHp = Math.min(...alive.map((q) => q.hp));
        if (p.hp > minHp) {
          const r = await this.askOption(p, '【崩坏】：是否减少 1 点体力上限？', ['yes', 'no'], ['减体力上限', '失去体力']);
          // 官方为随机选择；此处默认减体力上限
          if (r === 'yes') {
            await this.loseMaxHp(p, 1, '崩坏');
            if (!p.alive) { this.emit(); return; }
            this.announceSkill(p, '崩坏', `，体力上限 -1`);
          } else await this.loseHp(p, 1, '崩坏');
        }
      }
      if (has(p, 'jushou') && !p.flags.jushou) {
        const r = await this.askOption(p, '【据守】：是否摸三张牌并翻面？', ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          p.flags.jushou = true;
          this.drawCards(p, 3, '据守');
          p.flipped = !p.flipped;
          this.announceSkill(p, '据守');
        }
      }
      // 勤学（吕蒙 Po，觉醒技）：结束阶段手牌数比体力值多 2 或更多
      if (has(p, 'j_qinxue') && !p.once.j_qinxue && p.hand.length >= p.hp + 2) {
        await this.awakenQinxue(p);
        if (!p.alive) return; // 体力上限减到 0 阵亡后，本阶段后续钩子不再执行
      }
      // 观星（诸葛亮 Po）：若准备阶段全部置于牌堆底，结束阶段可再次发动（本回合仅一次）
      if (has(p, 'j_guanxing') && p.flags && p.flags.guanxingAllBottom && !p.flags.guanxingEndUsed) {
        const r = await this.askOption(p, '【观星】：准备阶段已将牌全部置于牌堆底，是否再次发动？', ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          p.flags.guanxingEndUsed = true;
          p.flags.guanxingAllBottom = false;
          await this.skillGuanxingJ(p);
        }
      }
      // 化身：结束阶段也可以替换展示的化身牌及技能（与回合开始各限一次）
      await this.tryHuashenSwap(p, 'huashenEnd');
      return false;
    },

    async skillAfterDamage(p, data) {
      const { source, amount, card, nature } = data || {};
      if (!p.alive) return;
      // 耀武（华雄 Po，锁定技）：受到伤害时，造成伤害的牌为红色→来源摸一张；否则→华雄摸一张
      if (has(p, 'j_yaowu') && card) {
        const red = card.color === 'red' || ['heart', 'diamond'].includes(card.suit);
        if (red) {
          if (source && source.alive) this.drawCards(source, 1, '耀武');
          this.announceSkill(p, '耀武', `：${source ? this.nameOf(source) : '伤害来源'} 摸一张牌`);
        } else {
          this.drawCards(p, 1, '耀武');
          this.announceSkill(p, '耀武', `摸一张牌`);
        }
        this.emit();
      }
      if (has(p, 'jieming')) {
        const points = Math.max(1, Number(amount) || 1);
        let jiemingAnnounced = false; // 同一次伤害结算只播一次（2 点伤害触发两次也不刷屏）
        for (let i = 0; i < points && p.alive; i++) {
          const r = await this.askOption(p, '【节命】：是否令一名角色将手牌补至体力上限？', ['yes', 'no'], ['发动', '放弃']);
          if (r !== 'yes') break;
          if (!jiemingAnnounced) { jiemingAnnounced = true; this.announceSkill(p, '节命', '，令一名角色将手牌补至体力上限'); }
          const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '节命：选择一名角色', candidates: this.alivePlayers.map((q) => q.seat), min: 1, max: 1, must: true });
          const t = sel && this.players[sel[0]];
          if (t) { const n = Math.max(0, Math.min(t.maxHp, 5) - t.hand.length); if (n > 0) this.drawCards(t, n, '节命'); }
        }
      }
      if (has(p, 'fangzhu')) {
        const r = await this.askOption(p, '【放逐】：是否令一名角色摸 X 张牌并翻面？', ['yes', 'no'], ['发动', '放弃']);
        if (r === 'yes') {
          const cands = this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat);
          const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '放逐：选择一名其他角色', candidates: cands, min: 1, max: 1 });
          const t = sel && this.players[sel[0]];
          if (t) {
            const n = Math.max(0, p.maxHp - p.hp);
            this.drawCards(t, n, '放逐');
            t.flipped = !t.flipped; // 翻面：背面朝上的翻回正面
            this.announceSkill(p, '放逐', `，令 ${this.nameOf(t)} 摸 ${n} 张牌并翻面`);
          }
        }
      }
      // 新生（左慈）：官方「当你受到 1 点伤害后，你可以随机获得一张新的『化身』牌」
      // → 每 1 点伤害各触发一次，且可以不发动（BWIKI 左慈·经典版本）。
      // 官方未设化身牌数量上限（旧实现截断在 4 张），只有化身池已空时才停止。
      if (has(p, 'xinsheng') && p.marks.huashen) {
        const h = p.marks.huashen;
        const points = Math.max(1, Number(amount) || 1);
        for (let i = 0; i < points; i++) {
          if (!p.alive) break;
          const r = await this.askOption(p, '【新生】：是否随机获得一张新的「化身」牌？', ['yes', 'no'], ['发动', '放弃']);
          if (r !== 'yes') break;
          const pool = this.huashenPool();
          if (!pool.length) break;
          const g = pool[this.rand(pool.length)];
          h.options.push({ general: g, skill: null }); // 具体技能在展示时选择
          this.announceSkill(p, '新生', `，获得新的化身：${g.name}`);
          this.emit();
        }
      }
      if (has(p, 'tuntian')) { /* 失去牌时判定 */ }
    },

    async skillXingshang(q, dead) {
      // 「其所有牌」= 手牌 + 装备区；判定区里的牌不为任何角色所拥有
      const cards = [...dead.hand, ...Object.values(dead.equips).filter(Boolean)];
      if (!cards.length) return;
      const r = await this.askOption(q, `【行殇】：是否获得阵亡的 ${this.nameOf(dead)} 的所有牌？`, ['yes', 'no'], ['获得', '放弃']);
      if (r !== 'yes') return;
      dead.hand = [];
      for (const k of Object.keys(dead.equips)) dead.equips[k] = null;
      for (const c of cards) { q.hand.push(c); this.afterCardGain(q, [c]); }
      this.announceSkill(q, '行殇', `获得 ${cards.length} 张牌`);
      this.emit();
    },

    async skillOnDeath(p, data) {
      const killer = data && data.killer;
      // 已阵亡角色不再满足 has()（要求 alive），死亡时技能直接查 p.skills；
      // 这也是复核5 前【断肠】从未触发的原因。
      if (p && p.skills && p.skills.includes('duanchang') && killer && killer.seat !== p.seat) {
        const hadBuqu = killer.skills.includes('buqu');
        killer.skills = [];
        this.announceSkill(p, '断肠', `，${this.nameOf(killer)} 失去所有技能`);
        if (hadBuqu) await this.loseBuqu(killer);
      }
    },

    // ================= 失去牌后的触发（屯田） =================
    // 获得牌后的异步钩子：清俭（夏侯惇 Po）
    async afterCardGainHook(p, cards) {
      if (!has(p, 'j_qingjian')) return;
      if (p._qingjianBusy) return;
      p._qingjianBusy = true;
      try {
        await this._afterCardGainHookInner(p, cards);
      } finally {
        p._qingjianBusy = false;
      }
    },

    async _afterCardGainHookInner(p, cards) {
      if (this.phase === 'draw' && this.currentSeat === p.seat) return; // 摸牌阶段外
      p.flags = p.flags || {};
      if (p.flags.qingjianTurn === this.turnCount) return;
      // 「任意张牌」不限刚获得的：手牌与装备区都可以；AI 仍只交刚获得的牌
      const pool = p.isHuman ? this.selectableCards(p).filter((c) => c.name !== 'diqi') : (cards || []).filter((c) => c && p.hand.some((x) => x.id === c.id));
      if (!pool.length) return;
      const r = await this.askOption(p, '【清俭】：是否展示并交给一名其他角色任意张牌，令当前回合角色本回合手牌上限 +X？', ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return;
      const others = this.alivePlayers.filter((q) => q.seat !== p.seat).map((q) => q.seat);
      if (!others.length) return;
      const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '清俭：选择交给其他角色的牌', cards: pool, min: 1, max: pool.length });
      const chosen = (sel || []).slice(0, pool.length).map((x) => this.findCard(p, x.id)).filter(Boolean);
      if (!chosen.length) return;
      const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '清俭：选择交给的角色', candidates: others, min: 1, max: 1 });
      const t = ts && this.players[ts[0]];
      if (!t || !t.alive) return;
      p.flags.qingjianTurn = this.turnCount; // 真正交出牌才算用掉本回合的次数
      const types = new Set(chosen.map((c) => { const d = CARDS[c.name] || {}; return d.type === 'delayed' ? 'trick' : d.type; }));
      const x = types.size;
      for (const c of chosen) {
        this.removeAnyCard(p, c.id);
        t.hand.push(c);
        this.afterCardGain(t, [c]);
      }
      await this.afterLoseCards(p, chosen);
      const cur = this.players[this.currentSeat];
      if (cur && cur.alive) { cur.flags = cur.flags || {}; cur.flags.qingjianLimit = (cur.flags.qingjianLimit || 0) + x; }
      this.announceSkill(p, '清俭', `交给 ${this.nameOf(t)} ${chosen.length} 张牌，当前回合角色手牌上限 +${x}`);
      this.emit();
    },

    // lostSeat：失去牌那一刻的当前回合座位（入队结算时回合可能已经变化）
    async afterLoseCardsHook(p, cards, lostHand, lostSeat) {
      const turnSeat = lostSeat == null ? this.currentSeat : lostSeat;
      if (!p.alive || !cards.length) return;
      if (!Array.isArray(lostHand)) lostHand = lostHand === false ? [] : cards.slice(); // 直接调用时的兜底
      if (has(p, 'tuntian') && turnSeat !== p.seat) {
        const lost = cards.filter((c) => c && c.type !== 'delay');
        if (!lost.length) return;
        const j = await this.judge(p, '屯田');
        // 判定牌若已被【天妒】等取走，就不能再成为「田」
        if (p.alive && j.card.suit !== 'heart' && !j.gained && j.phys && j.phys.id !== -1) {
          this.discardPile = this.discardPile.filter((c) => c.id !== j.phys.id);
          p.marks.tian = this.tianOf(p).concat([this.physOf(j.phys)]);
          this.announceSkill(p, '屯田', `将 ${this.cardText(j.phys)} 置于武将牌上，称为「田」（共 ${p.marks.tian.length} 张）`);
        }
      }
      // 连营（陆逊 Po）：失去所有手牌后，令至多 X 名角色各摸一张（X=失去的手牌数）
      if (has(p, 'j_lianying') && p.hand.length === 0 && lostHand.length && !this._inLianying) {
        const x = lostHand.length; // 手牌里的装备牌也算失去的手牌
        this._inLianying = true;
        try {
          const r = await this.askOption(p, `【连营】：是否令至多 ${x} 名角色各摸一张牌？`, ['yes', 'no'], ['发动', '放弃']);
          if (r === 'yes') {
            const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: `连营：选择至多 ${x} 名角色`, candidates: this.alivePlayers.map((q) => q.seat), min: 1, max: x });
            const seats = (ts || []).slice(0, x);
            for (const seat of seats) { const q = this.players[seat]; if (q && q.alive) this.drawCards(q, 1, '连营'); }
            this.announceSkill(p, '连营', `令 ${seats.length} 名角色各摸一张牌`);
          }
        } finally {
          this._inLianying = false;
        }
      }
    },

    async skillLeiji(p) {
      const targets = this.alivePlayers.filter((q) => q.seat !== p.seat);
      if (!targets.length) return;
      const r = await this.askOption(p, '【雷击】：是否发动？令一名角色判定，若为黑桃则受到 2 点雷电伤害', ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return;
      const sel = await this.ask(p, { type: 'chooseTargets', player: p, reason: '雷击：选择目标', candidates: targets.map((q) => q.seat), min: 1, max: 1 });
      const t = sel && this.players[sel[0]];
      if (!t) return;
      const j = await this.judge(t, '雷击'); // 由目标角色判定
      this.announceSkill(p, '雷击', j.card.suit === 'spade'
        ? `：判定为黑桃，${this.nameOf(t)} 受到 2 点雷电伤害`
        : `：判定为 ${this.cardText(j.card)}，未生效`);
      if (j.card.suit === 'spade') {
        await this.damage({ source: p, target: t, amount: 2, nature: 'thunder', reason: '雷击' });
      }
    },

    // 巧变：将一名角色装备区/判定区的一张牌移动到另一名角色的对应区域
    async qiaobianMove(mover) {
      // 官方规则集 3.0「置入」：装备只能放进空的装备栏；延时锦囊要求目标对它合法
      // （没有同名牌，黑色牌不能给【帷幕】，【乐不思蜀】不能给【谦逊】），不检测距离
      const canTake = (q, x) => (x.type === 'equip' ? !q.equips[x.subtype]
        : !q.judges.some((y) => y.name === x.name) && !(q.skills.includes('weimu') && x.color === 'black') && !(q.skills.includes('qianxun') && x.name === 'lebu'));
      const fieldOf = (q) => Object.values(q.equips).filter((x) => x && x.name !== 'diqi').concat(q.judges);
      const srcCands = this.alivePlayers.filter((q) => fieldOf(q).some((x) => this.alivePlayers.some((r) => r !== q && canTake(r, x))));
      if (!srcCands.length) { this.log('【巧变】：场上没有可移动的牌', 'info'); return; }
      const sel = await this.ask(mover, { type: 'chooseTargets', player: mover, reason: '巧变：选择要移动其场上牌的角色', candidates: srcCands.map((q) => q.seat), min: 1, max: 1 });
      const from = sel && this.players[sel[0]];
      if (!from || !from.alive) { this.log('【巧变】：未选择来源角色', 'info'); return; }
      // 先确定目标区域，避免牌被移出后无处安放
      const destCands = this.alivePlayers.filter((q) => q.seat !== from.seat && fieldOf(from).some((x) => canTake(q, x)));
      if (!destCands.length) { this.log('【巧变】：没有其他角色的区域可以安置这张牌', 'info'); return; }
      const dsel = await this.ask(mover, { type: 'chooseTargets', player: mover, reason: '巧变：选择移动到的角色', candidates: destCands.map((q) => q.seat), min: 1, max: 1 });
      const dest = dsel && this.players[dsel[0]];
      if (!dest || !dest.alive || dest.seat === from.seat) { this.log('【巧变】：目标区域不合法，牌留在原处', 'info'); return; }
      const card = await this.pickCardFrom(from, mover, { zones: ['equip', 'judge'], reason: '巧变：选择要移动的牌', keepDelayed: true, equipFilter: (x) => x.name !== 'diqi' && canTake(dest, x), judgeFilter: (x) => canTake(dest, x) });
      if (!card) return;
      if (card.type === 'equip' && card.subtype) {
        dest.equips[card.subtype] = card;
      } else if (card.type === 'delayed') {
        dest.judges.push(card);
      } else {
        dest.hand.push(card);
        this.afterCardGain(dest, [card]);
      }
      this.announceSkill(mover, '巧变', `将 ${this.nameOf(from)} 的 ${this.cardText(card)} 移到 ${this.nameOf(dest)} 的${card.type === 'equip' ? '装备区' : '判定区'}`);
      this.emit();
    },

    // 化身：回合开始/结束时替换展示的化身牌及技能（原版两处各限一次）
    async tryHuashenSwap(p, usedKey) {
      if (!has(p, 'huashen') || !p.marks.huashen || p.marks.huashen.options.length <= 1 || p.used[usedKey]) return;
      const r = await this.askOption(p, '【化身】：是否替换当前展示的化身牌？', ['yes', 'no'], ['替换', '不替换']);
      if (r !== 'yes') return;
      p.used[usedKey] = true;
      const sel = await this.ask(p, {
        type: 'chooseOption', player: p, reason: '化身：选择要展示的化身牌',
        options: p.marks.huashen.options.map((o, i) => ({ id: String(i), label: o.general.name })),
      });
      if (sel != null && p.marks.huashen.options[Number(sel)]) await this.applyHuashen(p, Number(sel));
    },

    // ================= 化身 =================
    // 官方：化身牌取自「游戏外的武将牌」，场上角色的武将和已有的化身牌都不在内
    huashenPool() {
      const used = new Set();
      for (const q of this.players) {
        for (const g of [q.general, q.secondGeneral]) if (g) used.add(g.id);
        for (const o of (q.marks && q.marks.huashen && q.marks.huashen.options) || []) used.add(o.general.id);
      }
      return this.availableGenerals().filter((g) => !used.has(g.id));
    },
    initHuashen(p) {
      if (p.marks.huashen) return;
      const pool = this.huashenPool();
      const picks = [];
      while (picks.length < 2 && pool.length) picks.push(pool.splice(this.rand(pool.length), 1)[0]);
      // 只建「化身」池，具体获得哪个技能在展示时选择（见 ensureHuashenSkill）
      p.marks.huashen = { options: picks.map((g) => ({ general: g, skill: null })), active: 0 };
    },
    huashenSkillIds(option) {
      if (!option || !option.general) return [];
      // 官方：限定技、觉醒技、主公技不可作为化身技能声明
      return (option.general.skills || []).filter((s) => {
        const def = SKILLS[s];
        return !!def && !def.limited && !def.awaken && !def.lord;
      });
    },
    // 从当前展示的「化身」牌中选一个技能获得（官方：获得此化身牌上的一个技能）
    async ensureHuashenSkill(p) {
      const h = p.marks.huashen;
      if (!h || !h.options[h.active]) return;
      const cur = h.options[h.active];
      if (cur.skill && p.skills.includes(cur.skill)) return;
      // 性别与势力视为与化身牌相同（如化身女性武将可响应结姻），与该牌有没有可选技能无关
      if (cur.general.gender) p.gender = cur.general.gender;
      if (cur.general.kingdom) p.kingdom = cur.general.kingdom;
      const ids = this.huashenSkillIds(cur);
      if (!ids.length) return;
      let chosen = ids[0];
      if (ids.length > 1) {
        const sel = await this.ask(p, {
          type: 'chooseOption', player: p,
          reason: `【化身】：选择获得 ${cur.general.name} 的一个技能`,
          options: ids.map((id) => ({ id, label: SKILLS[id].name })),
        });
        if (ids.includes(sel)) chosen = sel;
      }
      cur.skill = chosen;
      cur.own = p.skills.includes(chosen); // 本来就有的技能，替换化身时不能删
      if (!cur.own) p.skills.push(chosen);
      // 效果行用 info；语音/横幅只走「发动【化身】」一条，避免 UI 按【获得技能】播成别人的台词
      this.log(`${this.nameOf(p)} 化身展示：${cur.general.name}（获得【${SKILLS[chosen].name}】）`, 'info');
      this.announceSkill(p, '化身', `，展示 ${cur.general.name}（获得【${SKILLS[chosen].name}】）`);
      this.emit();
    },
    async applyHuashen(p, idx) {
      const h = p.marks.huashen;
      if (!h || !h.options[idx]) return;
      const old = h.options[h.active];
      if (old && old.skill && !old.own && p.skills.includes(old.skill)) p.skills = p.skills.filter((s) => s !== old.skill);
      h.active = idx;
      h.options[idx].skill = null;
      h.options[idx].own = false;
      await this.ensureHuashenSkill(p);
      if (old && old.skill === 'buqu') await this.loseBuqu(p);
    },
  });

  // ===== 界刘备【激将】响应入口（复核12 F1）=====
  // cards.js 的 askForSha 只识别标准刘备的 jijiang；界刘备（j_jijiang）需要同一响应入口。
  // cards.js 不在本轮修改范围，故在其后加载的本文件里包一层：先按激将询问其他蜀势力角色，
  // 有人代打则复用同一结算（commitResponse + 界刘备①响应者摸一张 + ②回合外奖励钩子），
  // 无人响应时回落到原 askForSha，界刘备仍可自己打出【杀】。
  const baseAskForSha = Game.prototype.askForSha;
  if (typeof baseAskForSha === 'function') {
    Game.prototype.jijiangResponseSha = async function (p) {
      for (const a of this.aliveOrder(p.seat)) {
        if (a.kingdom !== '蜀') continue;
        const ar = await this.ask(a, {
          type: 'response', player: a, need: 'sha', options: this.shaOptions(a),
          reason: `主公 ${this.nameOf(p)} 发动【激将】，是否替其打出【杀】？`,
        });
        if (!(ar && ar.cardId != null)) continue;
        const played = this.findCard(a, ar.cardId);
        const rf = this.responseFace(a, ar);
        if (!(await this.commitResponse(a, ar))) continue;
        this.announceSkill(p, '激将', `，${this.nameOf(a)} 打出【杀】`);
        this.markUsedSha(p); // 视为主公打出【杀】
        // 界刘备【激将】①：因响应此技能打出【杀】的角色摸一张牌
        this.drawCards(a, 1, '激将');
        this.log(`${this.nameOf(a)} 响应【激将】，摸一张牌`, 'skill');
        await this.jijiangReward(a);
        if (played) await this.yajiaoTrigger(a, played);
        return Object.assign({ skill: 'jijiang' }, rf);
      }
      return null;
    };
    Game.prototype.askForSha = async function (p, ctx) {
      if (p && p.alive && !(p.flags && p.flags.noSkills) && p.role === 'lord'
        && p.skills && p.skills.includes('j_jijiang') && !p.skills.includes('jijiang')) {
        const r = await this.jijiangResponseSha(p);
        if (r) return r;
      }
      return baseAskForSha.apply(this, arguments);
    };
  }

  // ===== 统一触发入口订阅（1.0.9 收尾2）=====
  if (Game && Game.registerHook) {
    // 激昂：使用【决斗】/红【杀】指定目标后，或成为其目标后
    Game.registerHook('cardTargeted', async (g, src, vc, tgt) => {
      if (src) await g.jiangTrigger(src, vc, 'source');
      if (tgt) await g.jiangTrigger(tgt, vc, 'target');
    });
    // 集智：非延时锦囊（含无懈、转化锦囊），所有使用路径都走 cardUsed
    Game.registerHook('cardUsed', async (g, p, vc) => {
      if (!p || !p.alive || (p.flags && p.flags.noSkills) || !vc) return;
      const def = CARDS[vc.name] || {};
      if (def.type !== 'trick' && def.type !== 'delayed') return;
      if (p.skills.includes('jizhi') && def.type === 'trick') {
        g.drawCards(p, 1, '集智');
        g.announceSkill(p, '集智', '摸一张牌');
      }
      // 界集智：非转化的「锦囊牌」，含延时锦囊
      if (p.skills.includes('j_jizhi') && !vc.skill && !vc.virtual) {
        const drawn = g.drawCards(p, 1, '集智');
        g.announceSkill(p, '集智', '摸一张牌');
        if (drawn && drawn[0] && drawn[0].type === 'basic' && p.hand.some((c) => c.id === drawn[0].id)) {
          const r = await g.askOption(p, `【集智】：是否弃置刚摸到的 ${g.cardText(drawn[0])}，令本回合手牌上限 +1？`, ['yes', 'no'], ['弃置并+1', '保留']);
          if (r === 'yes') {
            const c = drawn[0];
            p.hand = p.hand.filter((x) => x.id !== c.id);
            g.toDiscard([c]);
            await g.afterLoseCards(p, [c], true);
            p.flags = p.flags || {};
            p.flags.jizhiLimit = (p.flags.jizhiLimit || 0) + 1;
            // 集智已在摸牌时播报，弃牌换手牌上限是同一次发动的后续
            g.log(`${g.nameOf(p)} 因【集智】弃置 ${g.cardText(c)}，手牌上限 +1`, 'info');
          }
        }
      }
    });
    // 雷击：使用或打出【闪】（含八卦/八阵视为使用、护驾代出）
    const leiji = async (g, p, vc) => {
      if (!p || !p.alive || !vc || vc.name !== 'shan') return;
      if (p.skills.includes('leiji') && !(p.flags && p.flags.noSkills)) await g.skillLeiji(p);
    };
    Game.registerHook('cardPlayed', (g, p, vc) => leiji(g, p, vc));
    Game.registerHook('cardUsed', (g, p, vc) => leiji(g, p, vc));
  }
})(typeof window !== 'undefined' ? window : globalThis);
