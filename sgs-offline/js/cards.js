/* 三国杀 · 单机版 — 卡牌使用、结算、响应询问
 * 依赖 game.js 中的 Game 类，加载后扩展其原型。
 */
(function (global) {
  'use strict';
  const D = global.SGS_DATA;
  const { CARDS, SUITS } = D;
  const Game = global.SGS.Game;

  const EQUIP_SLOT = { weapon: 'weapon', armor: 'armor', offhorse: 'offhorse', defhorse: 'defhorse' };

  // 转化技：手牌 → 视为某牌
  const CONVERSIONS = [
    { skill: 'wusheng', as: 'sha', hand: false, test: (c) => c.color === 'red' },
    { skill: 'longdan', as: 'sha', hand: true, test: (c) => c.name === 'shan' },
    { skill: 'qixi', as: 'guohe', hand: false, test: (c) => c.color === 'black' },
    { skill: 'guose', as: 'lebu', hand: false, test: (c) => c.suit === 'diamond' },
    { skill: 'huoji', as: 'huogong', hand: true, test: (c) => c.color === 'red' },
    { skill: 'lianhuan', as: 'tiesuo', hand: true, test: (c) => c.suit === 'club' },
    { skill: 'duanliang', as: 'bingliang', hand: false, test: (c) => c.color === 'black' && (c.type === 'basic' || c.type === 'equip') },
    { skill: 'jiuchi', as: 'jiu', hand: true, test: (c) => c.suit === 'spade' },
    // 界/Po 变体转化（只有 extras 变体携带 j_ 技能 id）
    { skill: 'j_wusheng', as: 'sha', hand: false, test: (c) => c.color === 'red' },
    { skill: 'j_longdan', as: 'sha', hand: true, test: (c) => c.name === 'shan' },
    { skill: 'j_longdan', as: 'tao', hand: true, test: (c) => c.name === 'jiu' },
    { skill: 'j_longdan', as: 'jiu', hand: true, test: (c) => c.name === 'tao' },
  ];

  // 牌的类别：延时锦囊也是锦囊牌
  const kindOf = (c) => { const t = (CARDS[c && c.name] || {}).type; return t === 'delayed' ? 'trick' : t; };
  const skillsOff = (p) => !!(p && p.flags && p.flags.noSkills); // 铁骑 / 义绝：非锁定技失效

  Object.assign(Game.prototype, {
    // ================= 出牌阶段：可用动作 =================
    buildPlayActions(p) {
      const acts = [];
      const push = (a) => { a.key = a.key || `a${acts.length}`; acts.push(a); };

      for (const c of p.hand) {
        const def = CARDS[c.name];
        // 普通使用
        const normal = this.cardActionFor(p, [c], c.name, null);
        if (normal) push(normal);
        // 斗地主鏖战：桃只能当【杀】或【闪】，出牌阶段提供“桃当杀”
        if (this.ddzFierce && c.name === 'tao') {
          const a = this.cardActionFor(p, [c], 'sha', null);
          if (a) { a.label = '杀（鏖战：桃当杀）'; push(a); }
        }
        // 转化（红颜等改花色技能按实际花色判定）
        const eff = this.effCard(p, c);
        if (p.flags && p.flags.noSkills) continue; // 义绝/铁骑：本回合非锁定技失效
        for (const conv of CONVERSIONS) {
          if (!p.skills.includes(conv.skill)) continue;
          if (!conv.test(eff)) continue;
          const a = this.cardActionFor(p, [c], conv.as, conv.skill);
          if (a) push(a);
        }
      }
      // 装备区的牌也可被转化（武圣/奇袭/国色/断粮）
      for (const c of Object.values(p.equips).filter(Boolean)) {
        if (p.flags && p.flags.noSkills) break; // 义绝/铁骑：本回合非锁定技失效
        const eff = this.effCard(p, c);
        for (const conv of CONVERSIONS) {
          if (!p.skills.includes(conv.skill) || conv.hand) continue;
          if (!conv.test(eff)) continue;
          const a = this.cardActionFor(p, [c], conv.as, conv.skill);
          if (a) push(a);
        }
      }
      // 双雄：与判定牌颜色不同的手牌当【决斗】
      if (p.skills.includes('shuangxiong') && !p.flags.noSkills && p.flags.shuangxiongColor) {
        for (const c of p.hand) {
          if (this.colorOf(p, c) !== p.flags.shuangxiongColor) {
            const a = this.cardActionFor(p, [c], 'juedou', 'shuangxiong');
            if (a) { a.label = '双雄：当【决斗】'; push(a); }
          }
        }
      }
      // 筹伐（司马昭）：目标手牌中与展示牌类型不同的牌均视为【杀】
      if (p.marks && p.marks.choufaType) {
        for (const c of p.hand) {
          const tp = kindOf(c);
          if (tp && tp !== p.marks.choufaType) {
            const a = this.cardActionFor(p, [c], 'sha', 'j_choufa');
            if (a) { a.label = '筹伐：视为【杀】'; push(a); }
          }
        }
      }
      // 丈八蛇矛：两张手牌当杀
      if (p.equips.weapon && p.equips.weapon.name === 'zhangba' && p.hand.length >= 2 && this.canUseSlash(p)) {
        const legal = this.legalTargetsFor(p, 'sha', null);
        if (legal.length) {
          push({ kind: 'skill', skill: 'zhangba', label: '丈八蛇矛：两张手牌当【杀】', needsCards: { min: 2, max: 2 }, targetCandidates: legal, minTargets: 1, maxTargets: p.flags && p.flags.tianyiWin ? Math.min(2, legal.length) : 1 });
        }
      }
      // 朱雀羽扇：普通杀当火杀
      if (p.equips.weapon && p.equips.weapon.name === 'zhuque') {
        for (const c of p.hand) {
          if (c.name === 'sha') {
            const a = this.cardActionFor(p, [c], 'huosha', 'zhuque');
            if (a) { a.label = '杀 → 火杀（朱雀羽扇）'; push(a); }
          }
        }
      }
      // 主动技能
      this.buildSkillActions(p, push);
      push({ kind: 'end', label: '结束出牌' });
      return acts;
    },

    // 某张（组）牌作为 asName 使用时的动作模板。
    // 用装备区的牌转化时，攻击范围、距离、连弩次数都按这张装备离开后计算。
    cardActionFor(p, cards, asName, skill, opts) {
      const def = CARDS[asName];
      if (!def) return null;
      if (asName === 'wuxie') return null; // 无懈只在响应时可用
      if (asName === 'zhadan') return null; // 炸弹只在响应时使用
      if (asName === 'diqi') return null;   // 地契由地主开局自动置入防具栏
      if (asName === 'tao' && this.ddzFierce) return null; // 鏖战：桃只能当杀/闪
      if (asName === 'shan') return null;
      // 官方规则集 3.0：检测合法性时视为素材已离开原区域。素材是装备区的武器 / 坐骑时，
      // 攻击范围、距离、【诸葛连弩】的次数都要按移走之后算
      const spent = cards.filter((c) => !p.hand.includes(c));
      if (def.type === 'basic' && ['sha', 'huosha', 'leisha'].includes(asName) && !(opts && opts.ignoreSlashLimit) && !this.withoutEquips(p, spent, () => this.canUseSlash(p))) return null;
      if (asName === 'jiu' && !this.canUseJiu(p)) return null;
      if (asName === 'tao' && p.hp >= p.maxHp) return null;
      // 帷幕：不能成为黑色锦囊牌的目标，包括自己使用的黑色【闪电】
      if (asName === 'shandian' && p.skills.includes('weimu') && this.colorOf(p, cards[0]) === 'black') return null;
      const targets = this.withoutEquips(p, spent, () => this.legalTargetsFor(p, asName, skill, cards));
      const needTarget = ['sha', 'huosha', 'leisha'].includes(asName) || ['juedou', 'guohe', 'shunshou', 'jiedao', 'lebu', 'bingliang', 'huogong', 'tiesuo'].includes(asName);
      if (needTarget && targets.length === 0 && !(asName === 'tiesuo')) return null;
      const a = {
        kind: 'card', subcards: cards.map((c) => c.id), as: asName, skill: skill || null,
        label: (skill && D.sourceName(skill) ? `【${D.sourceName(skill)}】` : '') + this.cardName(asName),
        targetCandidates: targets, minTargets: 0, maxTargets: 0, needsTargets: false,
      };
      if (['sha', 'huosha', 'leisha'].includes(asName)) {
        a.needsTargets = true; a.minTargets = 1; a.maxTargets = 1;
        // 方天画戟：最后一张手牌可多目标
        if (p.hand.length === 1 && !spent.length && p.equips.weapon && p.equips.weapon.name === 'fangtian') a.maxTargets = Math.min(3, targets.length);
        if (p.flags && p.flags.tianyiWin) a.maxTargets = Math.min(Math.max(a.maxTargets, 1) + 1, targets.length);
        if (p.skills.includes('tianyi') && p.flags.tianyiWin && !p.flags.tianyiUsed) { /* 天义额外目标由技能处理 */ }
      } else if (asName === 'jiedao') {
        a.needsTargets = true; a.minTargets = 2; a.maxTargets = 2;
        a.secondStage = 'jiedao';
        a.label = '借刀杀人：先选持武器者，再选被杀目标';
      } else if (asName === 'tiesuo') {
        a.needsTargets = true; a.minTargets = 0; a.maxTargets = 2;
        a.label = '铁索连环（不选目标则重铸摸一张）';
      } else if (['nanman', 'wanjian', 'taoyuan', 'wugu'].includes(asName)) {
        a.needsTargets = false;
      } else if (needTarget) {
        a.needsTargets = true; a.minTargets = 1; a.maxTargets = 1;
      }
      return a;
    },

    cardName(n) { return CARDS[n] ? '【' + CARDS[n].name + '】' : n; },

    // 酒：出牌阶段限一次（与【酒】的增伤是否已被【杀】消耗无关）
    canUseJiu(p) {
      return !(p.flags && p.flags.jiuUsed) && !(p.drank >= 1);
    },

    // 由实际打出的牌得到作为【杀】使用时的牌面：保留花色 / 点数 / 颜色 / 属性与实体牌。
    // 两张牌当一张：无花色无点数，颜色相同则为该颜色，否则无色。
    slashFace(p, phys) {
      phys = (phys || []).filter(Boolean);
      if (!phys.length) return { suit: 'none', rank: 0, color: 'none', cards: [] };
      const colors = new Set(phys.map((x) => this.colorOf(p, x)));
      const single = phys.length === 1;
      return {
        suit: single ? this.suitOf(p, phys[0]) : 'none', rank: single ? phys[0].rank : 0,
        color: colors.size === 1 ? Array.from(colors)[0] : 'none', cards: phys.slice(),
      };
    },
    // 响应结果（askForSha / askForNamedCard）→ 使用的【杀】
    slashFromResponse(id, r) {
      const face = r.face || { suit: 'none', rank: 0, color: 'none', cards: [] };
      const name = ['sha', 'huosha', 'leisha'].includes(r.name) ? r.name : 'sha';
      return Object.assign({ id, name, type: 'basic', nature: CARDS[name].nature || 'normal', skill: r.skill || null, _noCount: true, _inDiscard: true, _wushen: r.skill === 'shen_wushen' }, face, { cards: (face.cards || []).slice() });
    },

    canUseSlash(p) {
      if (p.flags && p.flags.tianyiLose) return false;
      if (p.skills.includes('paoxiao') || p.skills.includes('j_paoxiao')) return true;
      if (p.equips.weapon && p.equips.weapon.name === 'zhugeliannu') return true;
      let limit = 1 + (p.flags && p.flags.extraSlash ? p.flags.extraSlash : 0);
      if (p.skills.includes('j_zhaxiang') && p.flags && p.flags.zhaxiang) limit += p.flags.zhaxiangCount || 1; // 诈降：每失去 1 点体力，本回合杀次数+1
      return (p.slashCount || 0) < limit;
    },

    // 视为这些牌已离开装备区，同步计算 fn（只用于合法性判断，不改变实际状态）
    withoutEquips(p, cards, fn) {
      const ids = new Set((cards || []).map((c) => c.id));
      const equips = p.equips;
      if (!ids.size) return fn();
      p.equips = Object.assign({}, equips);
      for (const k of Object.keys(p.equips)) if (p.equips[k] && ids.has(p.equips[k].id)) p.equips[k] = null;
      try { return fn(); } finally { p.equips = equips; }
    },

    // 目标合法性
    legalTargetsFor(p, asName, skill, cards) {
      const others = this.alivePlayers.filter((q) => q.seat !== p.seat);
      const c0 = (cards && cards[0]) || null;
      const color = c0 ? this.colorOf(p, c0) : null;
      const isTrick = ['juedou','guohe','shunshou','jiedao','nanman','wanjian','taoyuan','wugu','huogong','lebu','bingliang','tiesuo'].includes(asName);
      const res = [];
      if (['sha', 'huosha', 'leisha'].includes(asName)) {
        const c1 = (cards && cards[0]) || null;
        const zhaRed = !!(p.skills.includes('j_zhaxiang') && p.flags && p.flags.zhaxiang && c1 && this.colorOf(p, c1) === 'red');
        const wsDiamond = !!(p.skills.includes('j_wusheng') && c1 && this.suitOf(p, c1) === 'diamond');
        for (const q of others) {
          if (q.skills.includes('kongcheng') && q.hand.length === 0) continue;
          // 界烈弓①：你对你计算与其距离不大于【杀】点数的其他角色使用此【杀】无距离限制
          const jLiegong = !!(p.skills.includes('j_liegong') && c1 && this.distance(p, q) <= (c1.rank || 0));
          if ((p.flags && p.flags.tianyiWin) || zhaRed || wsDiamond || jLiegong || this.inAttackRange(p, q)) res.push(q.seat);
        }
      } else if (asName === 'juedou') {
        for (const q of others) {
          if (q.skills.includes('kongcheng') && q.hand.length === 0) continue;
          if (q.skills.includes('weimu') && color === 'black') continue;
          res.push(q.seat);
        }
      } else if (asName === 'guohe') {
        for (const q of others) if (this.allCardsOf(q).length) res.push(q.seat);
      } else if (asName === 'shunshou') {
        const noDist = p.skills.includes('qicai') || p.skills.includes('j_qicai');
        for (const q of others) {
          if (!this.allCardsOf(q).length) continue;
          if (q.skills.includes('qianxun')) continue;
          if (!noDist && this.distance(p, q) > 1) continue;
          res.push(q.seat);
        }
      } else if (asName === 'lebu') {
        for (const q of others) {
          if (q.judges.some((c) => c.name === 'lebu')) continue;
          if (q.skills.includes('qianxun')) continue;
          res.push(q.seat);
        }
      } else if (asName === 'bingliang') {
        // 3.7.4 官方版（list6.sgs → cha_spell/GameSpells/spell[] a=380 c=断粮 o）：
        // 「你对手牌数不小于你的角色使用【兵粮寸断】无距离限制」。
        // 基准距离 1；只有装备断粮且目标手牌数不小于你时才无视距离（奇才仍对锦囊无距离限制）。
        // 复核13 K1 删除旧移动版「可对距离为2的角色使用」放宽。
        const noDist = p.skills.includes('qicai') || p.skills.includes('j_qicai');
        const duanliang = p.skills.includes('duanliang');
        for (const q of others) {
          if (q.judges.some((c) => c.name === 'bingliang')) continue;
          if (!noDist) {
            const dist = this.distance(p, q);
            const unlimited = duanliang && q.hand.length >= p.hand.length;
            if (dist > 1 && !unlimited) continue;
          }
          res.push(q.seat);
        }
      } else if (asName === 'huogong') {
        // 官方规则集 3.0：使用目标「一名有手牌的角色」，包括自己；使用的牌视为已离开手牌，
        // 所以最后一张手牌的【火攻】不能选自己
        const used = new Set((cards || []).map((c) => c.id));
        if (p.hand.some((c) => !used.has(c.id))) res.push(p.seat);
        for (const q of others) if (q.hand.length) res.push(q.seat);
      } else if (asName === 'jiedao') {
        for (const q of others) if (q.equips.weapon) res.push(q.seat);
      } else if (asName === 'tiesuo') {
        for (const q of this.alivePlayers) res.push(q.seat);
      }
      if (isTrick && color === 'black') return res.filter((s2) => !this.players[s2].skills.includes('weimu'));
      return res;
    },

    legalSecondTargetsFor(p, asName, firstSeat) {
      const a = this.players[firstSeat];
      if (asName === 'jiedao') {
        return this.alivePlayers.filter((q) => q.seat !== a.seat && this.inAttackRange(a, q) && !(q.skills.includes('kongcheng') && q.hand.length === 0)).map((q) => q.seat);
      }
      if (asName === 'lijian') {
        // 空城：没有手牌时不能成为【决斗】的目标（但可以由其发起）
        return this.alivePlayers.filter((q) => q.seat !== firstSeat && q.gender === 'male' && !(q.skills.includes('kongcheng') && q.hand.length === 0)).map((q) => q.seat);
      }
      return [];
    },

    // ================= 执行动作 =================
    async executeAction(p, act) {
      if (!act || act.kind === 'end') return;
      if (act.kind === 'card') return this.useCardAction(p, act);
      if (act.kind === 'skill') return this.useSkillAction(p, act);
    },

    async useCardAction(p, act) {
      const cards = act.subcards.map((id) => this.findCard(p, id)).filter(Boolean);
      if (!cards.length) return;
      let targets = (act.targets || []).map((s) => this.players[s]).filter((q) => q && q.alive);
      // 借刀：目标含第二个
      return this.useVirtualCard(p, cards, act.as, act.skill, targets, act);
    },

    async useVirtualCard(p, cards, asName, skill, targets, act) {
      const def = CARDS[asName];
      if (!def) return;
      const fromHand = cards.filter((c) => p.hand.some((x) => x.id === c.id));
      const fromEquip = cards.filter((c) => Object.keys(p.equips || {}).some((k) => p.equips[k] && p.equips[k].id === c.id));
      const usedSuit = this.suitOf(p, cards[0]);
      const vc = {
        id: cards[0].id, name: asName, type: def.type, subtype: def.subtype || null,
        suit: usedSuit, rank: cards[0].rank, color: this.colorOf(p, cards[0]),
        cards: cards.slice(), skill, nature: def.nature || 'normal', range: def.range || 0,
        virtual: cards.length > 1 || !!skill,
      };
      // 武神：红桃【杀】造成伤害后摸一张（在伤害结算处使用）
      vc._wushen = skill === 'shen_wushen' && ['sha', 'huosha', 'leisha'].includes(asName) && usedSuit === 'heart';
      // 统一入口：使用牌（含转化/视为使用）。无谋等「使用时」技能在此扣费；
      // 扣费致死则整张牌不结算，直接进弃牌堆。铁索重铸是置入弃牌堆，不是使用。
      const isRecastUse = asName === 'tiesuo' && (!targets || !targets.length);
      // 技能播报：所有 as 转化使用（武圣/龙胆/奇袭/国色/连环/火计/断粮/酒池…）
      // 统一在这里写一条「发动【技能】」战报；铁索重铸不是发动，不播报。
      if (skill && !isRecastUse) this.announceSkill(p, skill);
      // 移出手牌/装备
      for (const c of cards) this.removeAnyCard(p, c.id);
      this.log(`${this.nameOf(p)} 使用 ${this.cardText(vc)}${skill && D.sourceName(skill) ? '（' + D.sourceName(skill) + '）' : ''}${targets.length ? ' → ' + targets.map((q) => this.nameOf(q)).join('、') : ''}`, 'use');
      this.emit();
      await this.pause(120);
      // 牌一离开手牌 / 装备区就触发失去（连营、枭姬等），不等使用结算完
      if (fromHand.length) await this.afterLoseCards(p, fromHand, true, false, false);
      if (fromEquip.length) await this.afterLoseCards(p, fromEquip, false, false, true);
      // 「使用时」晚于失去牌：先摸【集智】的牌会让最后一张手牌的【连营】漏触发
      if (!isRecastUse) await this.fireHook('cardUsed', p, vc, targets);
      if (!p.alive) { this.toDiscard(cards); return; }
      // 涯角（赵云 Po）：回合外使用手牌时触发
      if (fromHand[0] && this.currentSeat !== p.seat) await this.yajiaoTrigger(p, fromHand[0]);
      // 装备
      if (def.type === 'equip') {
        this.recent.push({ kind: 'use', seat: p.seat, card: cards[0].name, targets: [], gender: p.gender, skill: skill || null });
        if (this.recent.length > 200) this.recent.shift();
        await this.installEquip(p, cards[0]);
        this.toDiscard(cards.slice(1));
        this.emit();
        return;
      }
      // 延时锦囊
      if (def.type === 'delayed') {
        const target = targets[0] || p;
        this.recent.push({ kind: 'use', seat: p.seat, card: asName, targets: [target.seat], gender: p.gender, skill: skill || null });
        if (this.recent.length > 200) this.recent.shift();
        target.judges.push(Object.assign({}, vc, { id: cards[0].id, cards: cards.slice(), _orig: cards[0] }));
        // 从手牌移入判定区，不从弃牌堆走
        this.toDiscard(cards.slice(1));
        this.log(`${this.cardText(vc)} 置于 ${this.nameOf(target)} 的判定区`, 'info');
        this.emit();
        return;
      }
      // 铁索重铸
      if (asName === 'tiesuo' && targets.length === 0) {
        // 重铸不是使用，不能推 use 事件；单独推 recast 让界面播「重铸」语音
        this.recent.push({ kind: 'recast', seat: p.seat, card: asName, gender: p.gender });
        if (this.recent.length > 200) this.recent.shift();
        this.toDiscard(cards);
        this.drawCards(p, 1, '铁索重铸');
        this.log(`${this.nameOf(p)} 重铸【铁索连环】摸一张牌`, 'info');
        this.emit();
        return;
      }
      // AOE / 群体
      if (['nanman', 'wanjian', 'taoyuan', 'wugu'].includes(asName)) {
        targets = this.alivePlayers.filter((q) => (asName === 'taoyuan' || asName === 'wugu') ? true : q.seat !== p.seat);
      }
      // 无中
      if (asName === 'wuzhong') targets = [p];
      if (asName === 'jiu') targets = [p];
      if (asName === 'tao') targets = targets.length ? targets : [p];
      if (targets && targets.length) {
        this.recent.push({ kind: 'use', seat: p.seat, card: asName, targets: targets.map((q) => q.seat), gender: p.gender, skill: skill || null });
        // 公开信息（供 AI 推断意图）：使用拆/顺时目标判定区里是否有延时锦囊
        if (asName === 'guohe' || asName === 'shunshou') this.recent[this.recent.length - 1].judgeAtUse = this.hasDelayed(targets[0]);
        if (this.recent.length > 200) this.recent.shift();
      }
      targets = await this.fenweiFilter(vc, targets);
      // 冲阵（SP 赵云）：龙胆转化使用时获得对方一张手牌
      if ((skill === 'longdan' || skill === 'j_longdan') && targets && targets[0] && targets[0] !== p) await this.chongzhenGain(p, targets[0]);
      this.putTable(vc, p);
      await this.resolveVirtualCard(p, vc, targets, act);
      this.table = this.table.filter((c) => c !== vc);
      if (asName === 'nanman' && !vc.keep) {
        if (this.juxiangGain(p, vc.cards)) vc.keep = true;
      }
      // 结算中可能已有部分实体牌被拿走（奸雄），只弃置剩余的
      if (!vc.keep) this.toDiscard(vc.cards);
      this.emit();
    },

    // 奋威（甘宁 Po，限定技）：锦囊指定多个目标后，可令其对任意个目标无效；返回仍有效的目标。
    // 所有「使用锦囊」的路径（出牌、乱击、蛊惑、斗地主组合锦囊）共用。借刀的第二个角色不是锦囊的目标。
    async fenweiFilter(vc, targets) {
      if (!vc || vc.type !== 'trick' || vc.name === 'jiedao' || !targets || targets.length < 2) return targets;
      for (const q of this.alivePlayers.slice()) {
        if (!q.alive || !q.skills.includes('j_fenwei') || q.once.fenwei || skillsOff(q)) continue;
        const r = await this.askOption(q, `【奋威（限定技）】：是否令 ${this.cardText(vc)} 对任意个目标无效？`, ['yes', 'no'], ['发动', '放弃']);
        if (r !== 'yes') continue;
        const ts = await this.ask(q, { type: 'chooseTargets', player: q, reason: '奋威：选择令哪些目标无效', candidates: targets.map((t) => t.seat), min: 1, max: targets.length });
        const removed = targets.filter((t) => (ts || []).includes(t.seat));
        if (!removed.length) continue; // 取消选择：不消耗限定技
        q.once.fenwei = true;
        targets = targets.filter((t) => !removed.includes(t));
        this.announceSkill(q, '奋威', `，令 ${this.cardText(vc)} 对 ${removed.length} 个目标无效`);
        this.emit();
        if (!targets.length) break;
      }
      return targets;
    },

    // 巨象：其他角色使用的【南蛮入侵】结算结束后，祝融获得之
    juxiangGain(user, cards) {
      // 同一张牌只能被一名角色获得：左慈化身等让场上出现两个【巨象】时，按使用者起的座次取第一名
      const owners = this.aliveOrder(user.seat, false).filter((q) => q.skills.includes('juxiang') && q.seat !== user.seat).slice(0, 1);
      if (!owners.length || !cards || !cards.length) return false;
      for (const q of owners) {
        for (const c of cards) { q.hand.push(c); this.afterCardGain(q, [c]); }
        this.announceSkill(q, '巨象', '，获得【南蛮入侵】');
      }
      return true;
    },

    async resolveVirtualCard(p, vc, targets, act) {
      // 祸首：其他角色使用【南蛮入侵】指定目标后，孟获代替其成为伤害来源（锁定技，每次使用播一次）
      if (vc.name === 'nanman' && !vc._huoshouAnnounced) {
        const huoshou = this.alivePlayers.find((q) => q.seat !== p.seat && q.skills.includes('huoshou'));
        if (huoshou) {
          vc._huoshouAnnounced = true;
          this.announceSkill(huoshou, '祸首', '，代替【南蛮入侵】的伤害来源');
        }
      }
      if (vc && vc.type === 'trick' && Array.isArray(targets)) vc._sole = targets.length === 1 || vc.name === 'jiedao'; // 供【谦逊】判断唯一目标
      const name = vc.name;
      const card = vc;
      switch (name) {
        case 'sha': case 'huosha': case 'leisha':
          await this.resolveSlash(p, vc, targets);
          break;
        case 'tao':
          await this.resolveTao(p, vc, targets[0] || p);
          break;
        case 'jiu': {
          p.drank = (p.drank || 0) + 1;
          p.flags = p.flags || {};
          p.flags.jiuUsed = true;
          this.log(`${this.nameOf(p)} 使用【酒】，本回合下一张【杀】伤害 +1`, 'info');
          // 聚众（农民）：队友使用【酒】时，可弃同名【酒】令下一张【杀】伤害额外 +1
          if (this.ddzMode && p.role === 'farmer') {
            const holder = await this.juzhongEnhance(p, 'jiu');
            if (holder) { p.jiuExtraDamage = (p.jiuExtraDamage || 0) + 1; this.announceSkill(holder, '聚众', `令下一张【杀】伤害额外 +1`); }
          }
          break;
        }
        case 'juedou':
          await this.resolveDuel(p, vc, targets[0]);
          break;
        case 'guohe':
          await this.resolveDismantle(p, vc, targets[0], false);
          break;
        case 'shunshou':
          await this.resolveDismantle(p, vc, targets[0], true);
          break;
        case 'wuzhong': {
          // 【无中生有】同样可被【无懈可击】抵消（无懈链对全体存活角色询问）
          const target = targets[0] || p;
          if (await this.isNullified(vc, target, p)) {
            this.log(`【无中生有】被【无懈可击】抵消，${this.nameOf(target)} 不摸牌`, 'wuxie');
            break;
          }
          this.drawCards(p, 2, '无中生有');
          break;
        }
        case 'jiedao':
          await this.resolveCollateral(p, vc, targets);
          break;
        case 'nanman':
          await this.resolveAOE(p, vc, targets, 'sha', 1);
          break;
        case 'wanjian':
          await this.resolveAOE(p, vc, targets, 'shan', 1);
          break;
        case 'taoyuan':
          for (const q of this.orderedAliveTargets(p.seat, targets)) {
            if (!q.alive) continue;
            if (await this.isNullified(vc, q, p)) continue;
            if (q.hp < q.maxHp) await this.recover(q, 1, p, '桃园结义');
          }
          break;
        case 'wugu':
          await this.resolveWugu(p, vc, targets);
          break;
        case 'huogong':
          await this.resolveFireAttack(p, vc, targets[0]);
          break;
        case 'tiesuo':
          for (const q of targets) {
            if (!q.alive) continue;
            if (await this.isNullified(vc, q, p)) continue;
            q.chained = !q.chained;
            this.log(`${this.nameOf(q)} ${q.chained ? '横置' : '重置'}`, 'info');
          }
          break;
        case 'lebu': case 'bingliang':
          // 已在 useVirtualCard 中放入判定区
          break;
        case 'wuxie':
          break;
        // ===== 斗地主专属牌（6100-6103）=====
        case 'gongshoujianbei': {
          const opt = await this.askOption(p, '【攻守兼备】：选择一项', ['wanjian', 'taoyuan'], ['当【万箭齐发】', '当【桃园结义】']);
          if (opt === 'taoyuan') await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'taoyuan' }), await this.fenweiFilter(Object.assign({}, vc, { name: 'taoyuan' }), this.alivePlayers.slice()), {});
          else await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'wanjian' }), await this.fenweiFilter(Object.assign({}, vc, { name: 'wanjian' }), this.alivePlayers.filter((q) => q.seat !== p.seat)), {});
          break;
        }
        case 'jintuiziru': {
          const opt = await this.askOption(p, '【进退自如】：选择一项', ['nanman', 'wugu'], ['当【南蛮入侵】', '当【五谷丰登】']);
          if (opt === 'wugu') await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'wugu' }), await this.fenweiFilter(Object.assign({}, vc, { name: 'wugu' }), this.alivePlayers.slice()), {});
          else await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'nanman' }), await this.fenweiFilter(Object.assign({}, vc, { name: 'nanman' }), this.alivePlayers.filter((q) => q.seat !== p.seat)), {});
          break;
        }
        case 'jiwangkailai': {
          // 官方（3.7.4 list6.sgs spell[1338]）：出牌阶段选择一项——
          //   1.对自己使用，弃置所有手牌，然后摸等量张牌；
          //   2.将所有手牌当一张普通锦囊牌使用（【炸弹】【继往开来】【进退自如】【攻守兼备】除外）。
          // 选项2 的声明池来自普通锦囊（spell[1338].w「请选择要发动的锦囊牌」），并过滤无合法目标的牌。
          const hand = p.hand.slice();
          const exclude = ['zhadan', 'jiwangkailai', 'jintuiziru', 'gongshoujianbei'];
          const trickPool = [];
          if (hand.length) {
            for (const n of Object.keys(CARDS)) {
              if (CARDS[n].type !== 'trick' || exclude.includes(n) || n === 'wuxie') continue; // 无懈只在响应时可用
              if (['juedou', 'guohe', 'shunshou', 'huogong', 'tiesuo', 'jiedao'].includes(n)) {
                const seats = this.legalTargetsFor(p, n, null, hand);
                if (!seats.length) continue;
                if (n === 'jiedao' && !seats.some((s) => this.legalSecondTargetsFor(p, 'jiedao', s).length)) continue;
              }
              trickPool.push(n);
            }
          }
          let opt = 'opt1';
          if (trickPool.length) {
            opt = await this.askOption(p, '【继往开来】请选择要进行的操作', ['opt1', 'opt2'],
              ['弃置所有手牌，然后摸等量张牌', '将所有手牌当一张普通锦囊牌使用']);
          }
          if (opt === 'opt2' && trickPool.length) {
            const declared = await this.askOption(p, '【继往开来】请选择要发动的锦囊牌', trickPool,
              trickPool.map((n) => this.cardName(n)));
            let used = false;
            if (declared && trickPool.includes(declared)) {
              let targets = [];
              if (['juedou', 'guohe', 'shunshou', 'huogong', 'tiesuo'].includes(declared)) {
                const seats = this.legalTargetsFor(p, declared, null, hand);
                const picked = await this.ask(p, {
                  type: 'chooseTargets', player: p, reason: `【继往开来】：为 ${this.cardName(declared)} 选择目标`,
                  candidates: seats, min: 1, max: declared === 'tiesuo' ? Math.min(2, seats.length) : 1, must: true,
                });
                targets = (picked || []).map((s) => this.players[s]).filter((q) => q && q.alive);
              } else if (declared === 'jiedao') {
                const first = await this.ask(p, {
                  type: 'chooseTargets', player: p, reason: '【继往开来】：为【借刀杀人】选择持武器角色',
                  candidates: this.legalTargetsFor(p, 'jiedao', null, hand), min: 1, max: 1, must: true,
                });
                const holder = this.players[(first || [])[0]];
                if (holder) {
                  const seconds = this.legalSecondTargetsFor(p, 'jiedao', holder.seat);
                  const second = await this.ask(p, {
                    type: 'chooseTargets', player: p, reason: `【继往开来】：令 ${this.nameOf(holder)} 对谁使用【杀】`,
                    candidates: seconds, min: 1, max: 1, must: true,
                  });
                  const victim = this.players[(second || [])[0]];
                  if (victim) targets = [holder, victim];
                }
              }
              const auto = ['nanman', 'wanjian', 'taoyuan', 'wugu', 'wuzhong'];
              if (targets.length || auto.includes(declared)) {
                // 所有手牌作为这一张锦囊的牌面，统一走出牌入口（含无懈与伤害/回复结算）
                await this.useVirtualCard(p, hand, declared, null, targets);
                used = true;
              }
            }
            if (!used) this.log('【继往开来】：未选择合法锦囊，此牌无额外效果', 'info');
            return; // 已选选项2：声明/目标取消时不回退到选项1
          }
          // 选项1
          if (hand.length) {
            p.hand = p.hand.filter((c) => !hand.some((x) => x.id === c.id));
            this.toDiscard(hand);
            await this.afterLoseCards(p, hand, true);
          }
          this.drawCards(p, hand.length, '继往开来');
          this.log(`【继往开来】：弃置 ${hand.length} 张手牌并摸 ${hand.length} 张`, 'skill');
          break;
        }
        default:
          break;
      }
    },

    // ===== 斗地主【炸弹】=====
    // 敌方角色一张牌生效前，可弃置炸弹抵消；使用后不能被无懈响应，底价加倍（不超上限）
    async askZhaden(card, source) {
      if (!this.ddzMode || !card || !source) return false;
      const srcIsLandlord = source.role === 'landlord';
      const owners = this.alivePlayers.filter((q) => {
        if (q.seat === source.seat) return false;
        if ((q.role === 'landlord') === srcIsLandlord) return false; // 只 Ask 敌方
        return q.hand.some((c) => c.name === 'zhadan' && !this.lockedAsSha(q, c));
      });
      for (const q of owners) {
        const r = await this.askOption(q, `【炸弹】：是否抵消 ${this.nameOf(source)} 的 ${this.cardText(card)}？（不能被无懈响应）`, ['yes', 'no'], ['使用炸弹', '不使用']);
        if (r !== 'yes') continue;
        const bomb = q.hand.find((c) => c.name === 'zhadan' && !this.lockedAsSha(q, c));
        q.hand = q.hand.filter((c) => c !== bomb);
        this.toDiscard([bomb]);
        await this.afterLoseCards(q, [bomb], true);
        const m = this.doubleDdzBase();
        this.log(`${this.nameOf(q)} 使用【炸弹】抵消了 ${this.cardText(card)}，底价加倍至 ×${m}`, 'skill');
        this.recent.push({ kind: 'use', seat: q.seat, card: 'zhadan', targets: [], gender: q.gender });
        if (this.recent.length > 200) this.recent.shift();
        this.emit();
        return true;
      }
      return false;
    },

    // ================= 无懈可击 =================
    async isNullified(card, target, source) {
      if (!['trick', 'delayed'].includes(card.type) || card.name === 'wuxie') return false;
      // 斗地主【炸弹】：敌方一张牌生效前抵消，且不能被【无懈可击】响应
      if (await this.askZhaden(card, source)) return true;
      let negated = false;
      let depth = 0;
      // 官方牌面（BWIKI）：一张锦囊牌对一个目标生效前，可以使用【无懈可击】抵消此锦囊牌。
      // 多目标锦囊逐个目标结算，出牌人可以替队友那一份出无懈；单目标锦囊则跳过出牌人本人。
      const multiTarget = ['nanman', 'wanjian', 'taoyuan', 'wugu', 'tiesuo'].includes(card.name);
      while (depth++ < 10) {
        let played = null;
        const asked = this.alivePlayers.filter((q) => !(source && q === source && !negated && !(multiTarget && target && target.seat !== source.seat)));
        // 每轮询问只统一停顿一次：逐人停顿时 8 人局一张桃园要干等四十多秒。
        // 停顿与谁手里有无懈无关，不泄露手牌；多目标锦囊逐目标结算，单次停顿取更短。
        const pacer = asked.map((q) => (q.isHuman ? null : this.agentOf(q))).find((a) => a && typeof a.delay === 'function');
        if (pacer) await pacer.delay(multiTarget ? 0.3 : 0.55);
        for (const q of asked) {
          if (!q.alive) continue;
          // 单目标锦囊不询问出牌人本人；多目标锦囊在结算「出牌人以外的目标」时照常询问。
          // 反无懈阶段仍询问自己（别人无懈你的牌，你可以再反无懈）。
          // 不按“手上是否有无懈”预先跳过：所有 AI 都走同一询问流程，
          // 避免通过“谁没有立刻被问/思考停顿”推断手牌。人类只在有可选项时弹窗。
          let r = await this.askWuxie(q, card, target, negated, source);
          // 蛊惑：声明【无懈可击】先结算质疑；为假则视为没有响应，可以再次选择
          while (r && r.skill === 'guhuo') {
            const phys = q_find(q, r.cards[0]);
            if (phys && await this.guhuoResponse(q, { cardId: phys.id }, 'wuxie')) { played = { q, r, phys }; break; }
            r = q.alive ? await this.askWuxie(q, card, target, negated, source) : null;
          }
          if (played) break;
          if (r) { played = { q, r }; break; }
        }
        if (!played) break;
        // 打出无懈
        const pr = played.phys ? [played.phys] : played.r.cards.map((id) => q_find(played.q, id)).filter(Boolean);
        if (!played.phys) { // 蛊惑的牌已在质疑结算时离开手牌
          played.q.hand = played.q.hand.filter((c) => !pr.some((x) => x.id === c.id));
          this.toDiscard(pr);
        }
        // 先记「使用无懈」再触发失去牌/使用牌钩子：连营等后续战报必须排在使用之后，
        // 否则回放出现「先连营、后无懈」的倒序。
        negated = !negated;
        // 技能播报：看破等把黑色手牌当【无懈可击】使用（无懈不走 useVirtualCard/commitResponse）
        if (played.r.skill && !played.phys) this.announceSkill(played.q, played.r.skill);
        const wt = target ? `（目标：${this.nameOf(target)}）` : '';
        this.log(`${this.nameOf(played.q)} 使用【无懈可击】${negated ? '抵消' : '反抵消'}了 ${this.cardText(card)}${wt}`, 'wuxie');
        this.recent.push({ kind: 'use', seat: played.q.seat, card: 'wuxie', targets: target ? [target.seat] : [], gender: played.q.gender, skill: played.r.skill || null });
        if (this.recent.length > 200) this.recent.shift();
        this.emit();
        // 打出【无懈可击】也是一次「失去手牌」：必须走失去牌钩子，
        // 否则连营（失去最后手牌）、枭姬（失去装备）、屯田等都不会触发。
        if (pr.length && !played.phys) await this.afterLoseCards(played.q, pr, true);
        // 统一入口：无懈也是「使用普通锦囊牌」（集智/无谋等在此触发）
        if (pr.length) {
          await this.fireHook('cardUsed', played.q, {
            name: 'wuxie', type: 'trick', suit: pr[0].suit, color: pr[0].color,
            cards: pr.slice(), skill: played.r.skill || null, virtual: !!played.r.skill,
          }, target ? [target] : []);
        }
        if (pr[0]) await this.yajiaoTrigger(played.q, pr[0]);
        await this.pause(160);
      }
      if (!negated) await this.qianxunOnEffect(card, target, source);
      return negated;
    },

    // 谦逊（陆逊 Po）：其他角色使用的普通锦囊「对你生效时」——即未被【无懈可击】抵消、开始结算前；须为唯一目标。
    // 离间 / 利驭 / 势斩 / 急袭等直接结算的单体锦囊没有 _sole 标记，按牌名判断。
    async qianxunOnEffect(card, target, source) {
      if (!card || card.type !== 'trick' || card.name === 'wuxie' || !target || !target.alive || !source || source === target) return;
      const sole = card._sole != null ? card._sole : ['juedou', 'guohe', 'shunshou', 'huogong', 'jiedao'].includes(card.name);
      if (sole && !skillsOff(target) && target.skills.includes('j_qianxun') && target.hand.length) await this.qianxunExile(target);
    },

    canPlayWuxie(q) {
      return q.hand.some((c) => c.name === 'wuxie') || (q.skills.includes('kanpo') && !(q.flags && q.flags.noSkills) && q.hand.some((c) => this.colorOf(q, c) === 'black'));
    },

    async askWuxie(q, card, target, negated, source) {
      if (q.flags && q.flags.noHand) return null; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      for (const c of q.hand) {
        if (c.name === 'wuxie' && !this.lockedAsSha(q, c)) opts.push({ cardId: c.id, as: 'wuxie', skill: null });
        else if (q.skills.includes('kanpo') && !(q.flags && q.flags.noSkills) && this.colorOf(q, c) === 'black') opts.push({ cardId: c.id, as: 'wuxie', skill: 'kanpo' });
        else if (q.isHuman && this.canSkill(q, 'guhuo')) opts.push({ cardId: c.id, as: 'wuxie', skill: 'guhuo' }); // 电脑不用蛊惑虚报【无懈可击】
      }
      if (!opts.length && q.isHuman) return null;
      // 只能拿蛊惑 / 看破转化时，可以选「本回合不再问」。真【无懈可击】、对自己生效的、自己的锦囊被抵消时照常问
      const canMute = q.isHuman && opts.every((o) => o.skill) && target !== q && !(negated && source === q);
      if (canMute && q.wuxieMuteTurn === this.turnCount) return null;
      const res = await this.ask(q, {
        type: 'response', player: q, need: 'wuxie', options: opts, canMute,
        reason: `${this.cardText(card)} 对 ${this.nameOf(target)} ${negated ? '已被抵消' : '即将生效'}，是否使用【无懈可击】？`,
        card, targetSeat: target.seat, negated,
        noDelay: !q.isHuman, // 停顿已由 isNullified 统一做过
      });
      if (res && res.mute) q.wuxieMuteTurn = this.turnCount;
      if (!res || res.cardId == null) return null;
      return { cards: [res.cardId], as: 'wuxie', skill: res.skill };
    },

    // ================= 杀 =================
    // 激昂（标准孙策）：当你使用【决斗】或红色【杀】指定目标后，或成为其目标后，你可以摸一张牌。
    // 官方原文（BWIKI 孙策·经典版本）：https://wiki.biligame.com/sgs/孙策
    // 「打出」不是「使用」，不触发。
    async jiangTrigger(pl, vc, side) {
      if (!pl || !pl.alive || pl.flags.noSkills || !pl.skills.includes('jiang')) return false;
      const nm = vc && vc.name;
      const red = vc && vc.color === 'red';
      const isJuedou = nm === 'juedou';
      const isRedSha = ['sha', 'huosha', 'leisha'].includes(nm) && red;
      if (!isJuedou && !isRedSha) return false;
      const cardCn = isJuedou ? '【决斗】' : '【杀】';
      const reason = side === 'target'
        ? `成为${cardCn}的目标，是否发动【激昂】摸一张牌？`
        : `使用${cardCn}指定目标后，是否发动【激昂】摸一张牌？`;
      const r = await this.askOption(pl, reason, ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return false;
      this.drawCards(pl, 1, '激昂');
      this.announceSkill(pl, '激昂', `摸一张牌`);
      this.emit();
      return true;
    },

    // 流离：弃置一张牌并把【杀】转移给攻击范围内的一名角色，返回最终目标。
    // 攻击范围按弃牌之后算（可能弃的正是武器 / -1 马）；选好牌和目标才弃牌，中途取消不付代价。
    async askLiuli(p, target) {
      if (target.flags.noSkills || !target.skills.includes('liuli')) return target;
      const seatsAfter = (c) => this.withoutEquips(target, [c], () => this.alivePlayers.filter((q) => q.seat !== target.seat && q.seat !== p.seat && this.inAttackRange(target, q) && !(q.skills.includes('kongcheng') && q.hand.length === 0)).map((q) => q.seat));
      const usable = this.selectableCards(target).filter((c) => seatsAfter(c).length);
      if (!usable.length) return target;
      const r = await this.ask(target, {
        type: 'chooseOption', player: target,
        reason: `你成为【杀】的目标，是否发动【流离】弃一张牌转移此【杀】？`, otherSeat: p.seat,
        options: [{ id: 'yes', label: '发动流离' }, { id: 'no', label: '不发动' }],
      });
      if (r !== 'yes') return target;
      const sel = await this.ask(target, { type: 'chooseCards', player: target, reason: '流离：弃置一张牌', cards: usable, min: 1, max: 1 });
      const cost = sel && sel[0] && usable.find((c) => c.id === sel[0].id);
      if (!cost) return target;
      const seats = seatsAfter(cost);
      const ts = await this.ask(target, { type: 'chooseTargets', player: target, reason: '流离：选择转移目标', candidates: seats, min: 1, max: 1 });
      const nt = ts && seats.includes(ts[0]) ? this.players[ts[0]] : null;
      if (!nt) return target;
      this.removeAnyCard(target, cost.id);
      this.toDiscard([cost]);
      await this.afterLoseCards(target, [cost]);
      this.announceSkill(target, '流离', `，将【杀】转移给 ${this.nameOf(nt)}`);
      return nt;
    },

    // 克己只看「出牌阶段内」使用或打出过【杀】；神速等其他阶段的【杀】不算
    markUsedSha(p) {
      if (['start', 'judge', 'draw', 'discard', 'end'].includes(this.phase)) return;
      p.flags = p.flags || {};
      p.flags.usedSha = true;
    },

    async resolveSlash(p, vc, targets) {
      // 酒（含聚众强化）对下一张【杀】的额外伤害，只在该【杀】结算时消耗
      const jiuExtra = p.jiuExtraDamage || 0;
      p.jiuExtraDamage = 0;
      const paoBonus = (p.skills.includes('j_paoxiao') && p.flags && p.flags.paoNext) ? 1 : 0;
      if (paoBonus && p.flags) p.flags.paoNext = false;
      const bonus = (p.damageBonus || 0) + (p.drank ? 1 : 0) + jiuExtra + paoBonus;
      if (p.drank) { p.drank = 0; this.log('【酒】效果生效', 'info'); }
      p.flags = p.flags || {};
      this.markUsedSha(p); // 克己：使用过【杀】
      // 只有出牌阶段空闲时间点使用的【杀】占用次数（神速、青龙追加、借刀、挑衅、乱武不占）
      if (!vc._noCount) p.slashCount = (p.slashCount || 0) + 1;
      // 斗地主【炸弹】：可抵消敌方使用的【杀】
      if (this.ddzMode && await this.askZhaden(vc, p)) return;
      // 聚众（农民）：队友使用【杀】时，可弃一张同名【杀】令此【杀】伤害 +1
      // 鏖战期由【桃】充当的【杀】不可聚众（“桃…不可聚众或响应聚众”）
      const physicalTao = this.ddzFierce && vc.cards && vc.cards[0] && vc.cards[0].name === 'tao';
      if (this.ddzMode && !physicalTao && ['sha', 'huosha', 'leisha'].includes(vc.name)) {
        const holder = await this.juzhongEnhance(p, vc.name);
        if (holder) { vc._juzhongBonus = 1; this.announceSkill(holder, '聚众', `令此【杀】伤害 +1`); }
      }
      await this.jijiangReward(p);
      for (let target of targets) {
        if (!target.alive) continue;
        let liegongDmg = 0; // 界烈弓②只对本次结算有效
        // 流离：成为【杀】的目标时结算，早于「指定目标后」的激昂 / 铁骑等，后者只对最终目标结算
        target = await this.askLiuli(p, target);
        // 统一入口：指定目标后 / 成为目标后（逐目标）
        await this.fireHook('cardTargeted', p, vc, target);
        // 铁骑（马超 Po）：令其本回合非锁定技失效并判定，未弃同花色牌则不能闪
        let noShan = false;
        if (!p.flags.noSkills && p.skills.includes('j_tieji')) {
          const inv = await this.askOption(p, `【铁骑】：是否令 ${this.nameOf(target)} 本回合非锁定技失效并判定？`, ['yes', 'no'], ['发动', '放弃']);
          if (inv === 'yes') {
            if (!target.flags) target.flags = {};
            target.flags.noSkills = true;
            const j = await this.judge(p, '铁骑');
            const suit = j.card.suit;
            const pool = [...target.hand, ...Object.values(target.equips).filter(Boolean)].filter((c) => this.suitOf(target, c) === suit);
            // 官方：可以弃置一张同花色牌令此【杀】可被【闪】响应；不弃则本【杀】不能使用【闪】。
            // 因此这里必须是「可选」询问（min:0），不能强制弃牌。
            let discarded = false;
            if (pool.length) {
              const sel = await this.ask(target, {
                type: 'chooseCards', player: target, cards: pool, min: 0, max: 1,
                reason: `铁骑：可弃置一张${D.SUITS[suit] ? D.SUITS[suit].name : ''}牌令此【杀】可被【闪】响应；不弃置则不能使用【闪】`,
              });
              const c = sel && sel.length ? this.findCard(target, sel[0].id) : null;
              if (c) {
                this.removeAnyCard(target, c.id);
                this.toDiscard([c]);
                await this.afterLoseCards(target, [c]);
                discarded = true;
              }
            }
            if (!discarded) noShan = true;
            this.announceSkill(p, '铁骑', `：判定为 ${this.cardText(j.card)}，${discarded ? `${this.nameOf(target)} 弃置同花色牌` : `${this.nameOf(target)} 不能使用【闪】`}`);
          }
        }
        // 铁骑
        if (!p.flags.noSkills && p.skills.includes('tieji')) {
          const inv = await this.askOption(p, '是否发动【铁骑】进行判定？', ['yes', 'no'], ['发动', '放弃']);
          if (inv === 'yes') {
            const j = await this.judge(p, '铁骑');
            if (j.card.color === 'red') noShan = true;
            this.announceSkill(p, '铁骑', j.card.color === 'red' ? '：判定为红色，目标不能使用【闪】' : `：判定为 ${this.cardText(j.card)}`);
          }
        }
        // 防具
        const armor = this.armorOf(target);
        const ignoreArmor = p.equips.weapon && p.equips.weapon.name === 'qinggang';
        if (armor && !ignoreArmor) {
          if (armor.name === 'renwang' && vc.color === 'black') { this.log(`【仁王盾】令黑色【杀】对 ${this.nameOf(target)} 无效`, 'info'); continue; }
          if (armor.name === 'tengjia' && vc.nature === 'normal') { this.log(`【藤甲】令普通【杀】对 ${this.nameOf(target)} 无效`, 'info'); continue; }
        }
        // 雌雄双股剑
        if (p.equips.weapon && p.equips.weapon.name === 'cixiong' && p.gender !== target.gender) {
          const r = await this.ask(target, {
            type: 'chooseOption', player: target, reason: '【雌雄双股剑】：弃置一张手牌，或令对方摸一张牌',
            options: target.hand.length ? [{ id: 'discard', label: '弃置一张手牌' }, { id: 'draw', label: '令对方摸牌' }] : [{ id: 'draw', label: '令对方摸牌' }],
          });
          if (r === 'discard' && target.hand.length) {
            const sel = await this.ask(target, { type: 'chooseCards', player: target, reason: '雌雄双股剑：弃置一张手牌', cards: target.hand.slice(), min: 1, max: 1 });
            const pick = (sel || []).map((x) => this.findCard(target, x.id)).filter(Boolean).slice(0, 1);
            if (pick.length) {
              this.removeAnyCard(target, pick[0].id);
              this.toDiscard(pick);
              await this.afterLoseCards(target, pick);
            }
          } else {
            this.drawCards(p, 1, '雌雄双股剑');
          }
        }
        // 享乐：成为【杀】目标后立即触发一次（官方台词在成为目标时播放）
        if (target.skills.includes('xiangle')) { // 锁定技，不受「非锁定技失效」影响
          this.announceSkill(target, '享乐', `：${this.nameOf(p)} 需弃置一张基本牌，否则此【杀】无效`);
          const basic = p.hand.filter((c) => c.type === 'basic');
          const r = await this.ask(p, {
            type: 'chooseOption', player: p, reason: `【享乐】：是否弃置一张基本牌？否则此【杀】对 ${this.nameOf(target)} 无效`,
            options: basic.length ? [{ id: 'discard', label: '弃置一张基本牌' }, { id: 'skip', label: '不弃置（杀无效）' }] : [{ id: 'skip', label: '不弃置（杀无效）' }],
          });
          if (r !== 'discard' || !basic.length) { this.log(`【享乐】令此【杀】对 ${this.nameOf(target)} 无效`, 'info'); continue; }
          const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '享乐：弃置一张基本牌', cards: basic, min: 1, max: 1 });
          if (!sel || !sel.length) continue;
          const bc = p.hand.find((c) => c.id === sel[0].id);
          p.hand = p.hand.filter((c) => c !== bc); this.toDiscard([bc]); await this.afterLoseCards(p, [bc], true);
        }
        // 烈弓：只在自己的出牌阶段使用【杀】时发动
        if (!p.flags.noSkills && p.skills.includes('liegong') && this.phase === 'play' && this.currentSeat === p.seat && (target.hand.length >= p.hp || target.hand.length <= this.attackRange(p))) {
          const r = await this.askOption(p, `【烈弓】：是否令 ${this.nameOf(target)} 不能使用【闪】？`, ['yes', 'no'], ['发动', '不发动']);
          if (r === 'yes') { noShan = true; this.announceSkill(p, '烈弓', `：${this.nameOf(target)} 不能使用【闪】`); }
        }
        // 烈弓（界黄忠，OL 界限突破）：
        // ① 对距离不大于【杀】点数的角色使用此【杀】无距离限制（在 legalTargetsFor 处理）
        // ② 指定目标后，可执行符合条件的项：1.你手牌数不小于其→其不能【闪】；2.你体力值不大于其→此【杀】伤害+1
        if (!p.flags.noSkills && p.skills.includes('j_liegong')) {
          const c1 = p.hand.length >= target.hand.length;
          const c2 = p.hp <= target.hp;
          if (c1 || c2) {
            const r = await this.askOption(p, `【烈弓】：是否对 ${this.nameOf(target)} 发动？${c1 ? '（其不能使用【闪】）' : ''}${c2 ? '（此【杀】伤害+1）' : ''}`, ['yes', 'no'], ['发动', '不发动']);
            if (r === 'yes') {
              if (c1) noShan = true;
              if (c2) liegongDmg = 1;
              this.announceSkill(p, '烈弓', `：${this.nameOf(target)}${c1 ? ' 不能使用【闪】' : ''}${c1 && c2 ? '，' : ''}${c2 ? ' 受到的此【杀】伤害 +1' : ''}`);
            }
          }
        }
        // 诈降：本回合红色【杀】不能被抵消
        if (p.skills.includes('j_zhaxiang') && p.flags && p.flags.zhaxiang && vc.color === 'red') {
          noShan = true;
          this.log('【诈降】：红色【杀】不能被抵消', 'skill');
        }
        // 询问闪
        let dodged = false;
        if (!noShan) {
          let need = (p.skills.includes('wushuang') ? 2 : 1);
          if (p.skills.includes('wushuang')) this.announceSkill(p, '无双', '：需要两张【闪】才能抵消');
          if ((target.skills.includes('rourin') && p.gender === 'female') || (p.skills.includes('rourin') && target.gender === 'female')) {
            need = 2;
            const rourinOwner = (target.skills.includes('rourin') && p.gender === 'female') ? target : p;
            vc._rourinAnnounced = vc._rourinAnnounced || new Set();
            if (!vc._rourinAnnounced.has(rourinOwner.seat)) {
              vc._rourinAnnounced.add(rourinOwner.seat);
              this.announceSkill(rourinOwner, '肉林', `：${this.nameOf(p)} 与 ${this.nameOf(target)} 的【杀】需两张【闪】`);
            }
          }
          dodged = true;
          for (let i = 0; i < need; i++) {
            const ok = await this.askForShan(target, { source: p, card: vc, ignoreArmor, reason: `对 ${this.nameOf(p)} 的【杀】使用【闪】${need > 1 ? `（${i + 1}/${need}）` : ''}` });
            if (!ok) { dodged = false; break; }
          }
        }
        if (dodged) {
          this.log(`${this.nameOf(target)} 抵消了【杀】`, 'info');
          if (p.skills.includes('j_paoxiao')) { // 锁定技，不受铁骑 / 义绝影响
            p.flags = p.flags || {};
            p.flags.paoNext = true;
            this.announceSkill(p, '咆哮', `，本回合下一张【杀】伤害+1`);
          }
          if (!p.flags.noSkills && p.skills.includes('mengjin') && this.ownCardsOf(target).length) {
            const r = await this.askOption(p, '是否发动【猛进】弃置目标一张牌？', ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
            if (r === 'yes') {
              this.announceSkill(p, '猛进', `，弃置 ${this.nameOf(target)} 一张牌`);
              const equipBefore = Object.values(target.equips).filter(Boolean);
              const handBefore = target.hand.length;
              const c = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '猛进：弃置一张牌' });
              if (c) { this.toDiscard([c]); if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(target, [c], target.hand.length === handBefore - 1); }
            }
          }
          // 青龙偃月刀
          const qlSha = p.hand.find((c) => ['sha', 'huosha', 'leisha'].includes(c.name));
          const qlWs = !qlSha && (this.canSkill(p, 'wusheng') || this.canSkill(p, 'j_wusheng')) ? p.hand.find((c) => this.colorOf(p, c) === 'red') : null;
          const qlWushen = !qlSha && !qlWs && p.skills.includes('shen_wushen') ? p.hand.find((c) => this.suitOf(p, c) === 'heart') : null;
          const qlLongdan = !qlSha && !qlWs && !qlWushen && (this.canSkill(p, 'longdan') || this.canSkill(p, 'j_longdan')) ? p.hand.find((c) => c.name === 'shan') : null;
          if (p.equips.weapon && p.equips.weapon.name === 'qinglong' && p.alive && target.alive && !(target.skills.includes('kongcheng') && target.hand.length === 0) && (qlSha || qlWs || qlWushen || qlLongdan)) {
            const r = await this.askOption(p, '是否发动【青龙偃月刀】对同一目标再使用一张【杀】？', ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
            if (r === 'yes') {
              let shaCard = qlSha || qlWs || qlWushen || qlLongdan;
              // 官方只写「使用一张【杀】」：由玩家从所有能当【杀】的手牌里挑；电脑优先用真【杀】
              if (p.isHuman) {
                const canWs = this.canSkill(p, 'wusheng') || this.canSkill(p, 'j_wusheng');
                const canLd = this.canSkill(p, 'longdan') || this.canSkill(p, 'j_longdan');
                const pool = p.hand.filter((c) => ['sha', 'huosha', 'leisha'].includes(c.name) || this.lockedAsSha(p, c)
                  || (canWs && this.colorOf(p, c) === 'red') || (canLd && c.name === 'shan'));
                if (pool.length > 1) {
                  const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '青龙偃月刀：选择要使用的【杀】', cards: pool, min: 1, max: 1 });
                  shaCard = (sel && sel.length && pool.find((c) => c.id === sel[0].id)) || shaCard;
                }
              }
              if (shaCard) {
                const wushenSha = this.lockedAsSha(p, shaCard);
                const realSha = ['sha', 'huosha', 'leisha'].includes(shaCard.name);
                const wsSha = !realSha && !wushenSha && this.colorOf(p, shaCard) === 'red' && (this.canSkill(p, 'wusheng') || this.canSkill(p, 'j_wusheng'));
                p.hand = p.hand.filter((c) => c.id !== shaCard.id);
                const longdanSha = !realSha && !wushenSha && !wsSha;
                const slName = ['sha', 'huosha', 'leisha'].includes(shaCard.name) ? shaCard.name : 'sha';
                // 属性取自牌名定义：真实牌堆里的牌没有 nature 字段，直接读会把火杀 / 雷杀当成普通【杀】
                const vc2 = Object.assign({ id: shaCard.id, name: slName, type: 'basic', nature: CARDS[slName].nature || 'normal', skill: wushenSha ? 'shen_wushen' : (longdanSha ? (p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan') : (wsSha ? (p.skills.includes('j_wusheng') ? 'j_wusheng' : 'wusheng') : null)), _noCount: true }, this.slashFace(p, [shaCard]));
                vc2._wushen = wushenSha;
                if (wushenSha) { vc2.name = 'sha'; vc2.nature = 'normal'; } // 红桃【火杀】也只按普通【杀】处理
                await this.afterLoseCards(p, [shaCard], true);
                await this.yajiaoTrigger(p, shaCard);
                this.putTable(vc2, p);
                await this.fireHook('cardUsed', p, vc2, [target]);
                // 技能播报：青龙追加的【杀】用龙胆/武圣转化时，同样算一次转化使用
                if (p.alive && vc2.skill) this.announceSkill(p, vc2.skill);
                if (longdanSha) await this.chongzhenGain(p, target);
                await this.resolveSlash(p, vc2, [target]);
                this.table = this.table.filter((c) => c !== vc2);
                if (!vc2.keep) this.toDiscard(vc2.cards);
              }
            }
          }
          // 贯石斧
          if (p.equips.weapon && p.equips.weapon.name === 'guanshi') {
            // 官方：弃置两张牌可包含贯石斧本身
            const pool = this.selectableCards(p);
            if (pool.length >= 2) {
              const r = await this.askOption(p, '是否发动【贯石斧】弃两张牌令此【杀】依然造成伤害？', ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
              if (r === 'yes') {
                const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '贯石斧：弃置两张牌', cards: pool, min: 2, max: 2 });
                const picked = (sel || []).slice(0, 2);
                const fromHand = picked.filter((c) => p.hand.some((x) => x.id === c.id)).map((c) => c.id);
                const fromEquip = picked.filter((c) => Object.values(p.equips || {}).some((x) => x && x.id === c.id)).map((c) => c.id);
                const moved = picked.map((c) => this.removeAnyCard(p, c.id)).filter(Boolean);
                this.toDiscard(moved);
                // 混合批次必须按区域分组，否则连营会把整批当成装备区
                const lostHand = moved.filter((c) => fromHand.includes(c.id));
                const lostEquip = moved.filter((c) => fromEquip.includes(c.id));
                if (lostHand.length) await this.afterLoseCards(p, lostHand, true, false, false);
                if (lostEquip.length) await this.afterLoseCards(p, lostEquip, false, false, true);
                dodged = false;
                // 官方战报（3.7.4 list6.sgs spell[27].ae）：{Source}发动了【贯石斧】，弃置{Card}强制造成伤害
                if (moved.length) this.log(`${this.nameOf(p)} 发动了【贯石斧】，弃置 ${moved.map((c) => this.cardText(c)).join('、')} 强制造成伤害`, 'skill');
              }
            }
          }
          if (dodged) continue;
        }
        // 命中
        let dmg = 1 + bonus + (vc._juzhongBonus || 0) + liegongDmg;
        if (p.skills.includes('j_luoyi') && p.flags && p.flags.luoyiBonus) dmg += 1; // 裸衣（许褚 Po）
        if (p.flags && p.flags.yijueTargets && p.flags.yijueTargets[target.seat] && vc.suit === 'heart') dmg += 1; // 义绝（黑）：红桃杀 +1
        if (p.equips.weapon && p.equips.weapon.name === 'gudingdao' && target.hand.length === 0) { dmg += 1; this.log('【古锭刀】目标无手牌，伤害 +1', 'info'); }
        // 寒冰剑
        if (p.equips.weapon && p.equips.weapon.name === 'hanbing' && this.ownCardsOf(target).length > 0) {
          const r = await this.askOption(p, '是否发动【寒冰剑】防止伤害，改为弃置目标两张牌？', ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
          if (r === 'yes') {
            for (let i = 0; i < 2; i++) {
              const equipBefore = Object.values(target.equips).filter(Boolean);
              const handBefore = target.hand.length;
              const pick = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '寒冰剑：弃置一张牌' });
              if (pick) { this.toDiscard([pick]); if (equipBefore.indexOf(pick) < 0) await this.afterLoseCards(target, [pick], target.hand.length === handBefore - 1); }
            }
            continue;
          }
        }
        // 麒麟弓
        if (p.equips.weapon && p.equips.weapon.name === 'qilin' && (target.equips.offhorse || target.equips.defhorse)) {
          const r = await this.askOption(p, '是否发动【麒麟弓】弃置目标一张坐骑？', ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
          if (r === 'yes') {
            const slot = target.equips.defhorse ? 'defhorse' : 'offhorse';
            const c = target.equips[slot];
            target.equips[slot] = null;
            this.toDiscard([c]);
            await this.afterLoseCards(target, [c], false, false, true);
          }
        }
        const dealt = await this.damage({ source: p, target, amount: dmg, nature: vc.nature || 'normal', card: vc, ignoreArmor: !!(p.equips.weapon && p.equips.weapon.name === 'qinggang') });
        if (dealt > 0 && vc._wushen) {
          this.drawCards(p, 1, '武神');
          // 武神已在转化使用时播报，这里只是同一次发动的后续效果，不再写 skill 战报
          this.log(`${this.nameOf(p)} 因【武神】摸一张牌`, 'info');
        }
        // 烈刃：造成伤害后（被防止 / 转移不算）可以拼点，双方都要有手牌
        if (dealt > 0 && target.alive && p.alive && !p.flags.noSkills && p.skills.includes('lieren') && p.hand.length && target.hand.length) {
          const lr = await this.askOption(p, `是否发动【烈刃】与 ${this.nameOf(target)} 拼点？若你赢，获得其一张牌`, ['yes', 'no'], ['发动', '放弃'], { otherSeat: target.seat });
          const win = lr === 'yes' && await this.pindian(p, target, '烈刃');
          if (win) {
            const equipBefore = Object.values(target.equips).filter(Boolean);
            const handBefore = target.hand.length;
            const c = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '烈刃：获得一张牌' });
            if (c) {
              p.hand.push(c); this.afterCardGain(p, [c]); this.announceSkill(p, '烈刃', `获得一张牌`);
              if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(target, [c], target.hand.length === handBefore - 1);
            }
          }
        }
      }
    },

    async resolveTao(p, vc, target) {
      if (await this.isNullified(vc, target, p)) return;
      let heal = 1;
      if (target.skills.includes('jiuyuan') && target.role === 'lord' && p.kingdom === '吴' && p.seat !== target.seat) heal += 1;
      const healed = await this.recover(target, heal, p, '桃');
      // 聚众（农民）：队友使用【桃】生效后，可弃同名【桃】令使用者摸两张牌
      if (healed > 0 && this.ddzMode && p.role === 'farmer') {
        const holder = await this.juzhongEnhance(p, 'tao');
        if (holder) { this.drawCards(p, 2, '聚众'); this.announceSkill(holder, '聚众', `令 ${this.nameOf(p)} 摸两张牌`); }
      }
    },

    // 「视为使用【决斗】」（离间 / 势斩 / 利驭）：同样是使用锦囊牌，先触发集智、无谋等「使用时」技能。
    // virtual 供「非转化」的界集智排除。
    async useAsDuel(p, vc, target) {
      vc.virtual = true;
      await this.fireHook('cardUsed', p, vc, [target]);
      if (p.alive && target.alive) await this.resolveDuel(p, vc, target);
    },

    async resolveDuel(p, vc, target) {
      if (!target || !target.alive) return;
      await this.fireHook('cardTargeted', p, vc, target); // 指定/成为目标后（统一入口）
      if (vc.id === -2) await this.qianxunOnEffect(vc, target, p); // 离间：不能被响应，但仍会对目标生效
      else if (await this.isNullified(vc, target, p)) return;
      if (p.skills.includes('wushuang')) this.announceSkill(p, '无双', '：决斗中对方每次需打出两张【杀】');
      let first = target, second = p;
      let guard = 0;
      while (guard++ < 30) {
        if (!first.alive) break;
        const need = second.skills.includes('wushuang') ? 2 : 1;
        let ok = true;
        for (let i = 0; i < need; i++) {
          const r = await this.askForSha(first, { reason: `【决斗】：对 ${this.nameOf(second)} 打出【杀】${need > 1 ? `（${i + 1}/${need}）` : ''}`, duel: true, opponent: second.seat });
          if (!r) { ok = false; break; }
        }
        if (!ok) break;
        [first, second] = [second, first];
      }
      const bonus = (second === p && p.damageBonus) ? p.damageBonus : 0;
      const luoyi = (second && second.flags && second.flags.luoyiBonus) ? 1 : 0; // 裸衣（许褚 Po）
      await this.damage({ source: second, target: first, amount: 1 + bonus + luoyi, card: vc });
    },

    // 判定区里是否有延时锦囊（乐不思蜀 / 兵粮寸断 / 闪电）
    hasDelayed(q) {
      return !!(q && (q.judges || []).some((x) => x && ['lebu', 'bingliang', 'shandian'].includes(x.name)));
    },

    async resolveDismantle(p, vc, target, gain) {
      if (!target || !target.alive) return;
      if (await this.isNullified(vc, target, p)) return;
      const equipBefore = Object.values(target.equips).filter(Boolean);
      const handBefore = target.hand.length;
      const judgeBefore = (target.judges || []).slice();
      const hadDelayed = this.hasDelayed(target);
      const card = await this.pickCardFrom(target, p, { must: true, reason: gain ? '顺手牵羊：选择获得一张牌' : '过河拆桥：选择弃置一张牌' });
      if (!card) return;
      this.recent.push({ kind: 'dismantle', seat: p.seat, target: target.seat, zone: this._lastPickZone || 'hand', judgeBefore: hadDelayed });
      if (this.recent.length > 200) this.recent.shift();
      if (gain) {
        p.hand.push(card);
        this.afterCardGain(p, [card]);
        this.log(`${this.nameOf(p)} 获得 ${this.nameOf(target)} 一张牌`, 'info');
      } else {
        this.toDiscard([card]);
        this.log(`${this.nameOf(p)} 弃置 ${this.nameOf(target)} 一张牌`, 'info');
      }
      // 装备已在 pickCardFrom 内触发失去钩子，避免枭姬双触发
      if (equipBefore.indexOf(card) < 0) await this.afterLoseCards(target, [card], target.hand.length === handBefore - 1, judgeBefore.indexOf(card) >= 0);
      this.emit();
    },

    async resolveCollateral(p, vc, targets) {
      const killer = targets[0], victim = targets[1];
      if (!killer || !killer.alive) return;
      if (await this.isNullified(vc, killer, p)) return;
      // 被借刀者不能反过来「杀自己」：必须另有目标
      if (victim && victim.seat === killer.seat) {
        this.log(`【借刀杀人】：${this.nameOf(killer)} 不能对自己使用【杀】`, 'info');
        return;
      }
      if (!victim || !victim.alive) {
        if (killer.equips.weapon) { await this.gainCardFromEquip(p, killer, 'weapon'); }
        return;
      }
      let used = false;
      // 空城：没有手牌时不能成为【杀】的目标，借刀无法生效
      const blocked = victim.skills.includes('kongcheng') && victim.hand.length === 0;
      if (blocked) this.log(`【借刀杀人】的目标 ${this.nameOf(victim)} 处于【空城】，无法对其使用【杀】`, 'info');
      if (!blocked && this.inAttackRange(killer, victim)) {
        const r = await this.askForSha(killer, { reason: `【借刀杀人】：对 ${this.nameOf(victim)} 使用一张【杀】，否则将武器交给 ${this.nameOf(p)}`, forcedTarget: victim.seat, mustUse: false, opponent: victim.seat });
        if (r) {
          used = true;
          const vc2 = this.slashFromResponse(-6, r);
          vc2._wushen = r.skill === 'shen_wushen' || (killer.skills.includes('shen_wushen') && vc2.suit === 'heart');
          this.putTable(vc2, killer);
          await this.resolveSlash(killer, vc2, [victim]);
          this.table = this.table.filter((c) => c !== vc2);
        }
      }
      if (!used && killer.equips.weapon) {
        await this.gainCardFromEquip(p, killer, 'weapon');
        this.log(`${this.nameOf(killer)} 未使用【杀】，武器交给 ${this.nameOf(p)}`, 'info');
      }
    },

    async gainCardFromEquip(to, from, slot) {
      const c = from.equips[slot];
      if (!c) return;
      from.equips[slot] = null;
      to.hand.push(c);
      this.afterCardGain(to, [c]);
      await this.afterLoseCards(from, [c], false, false, true);
      this.emit();
    },

    // 结算顺序：官方从使用者开始按行动顺序结算（五谷/桃园/南蛮/万箭等）
    orderedAliveTargets(anchorSeat, targets) {
      const set = new Set((targets || []).map((q) => q && q.seat));
      return this.aliveOrder(anchorSeat, true).filter((q) => set.has(q.seat));
    },

    async resolveAOE(p, vc, targets, need, dmg) {
      const list = this.orderedAliveTargets(p.seat, targets);
      // 祸首：指定目标后即确定伤害来源，结算中不再变化
      const hs = vc.name === 'nanman' ? this.alivePlayers.find((x) => x.seat !== p.seat && x.skills.includes('huoshou')) : null;
      this.groupWaiting = list.filter((q) => q.alive).map((q) => q.seat);
      this.emit();
      try {
        for (const q of list) {
          if (!q.alive) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          // 帷幕 / 巨象 / 祸首：本就不受影响，先于【无懈可击】判断，不让人白交无懈
          if (q.skills.includes('weimu') && vc.color === 'black') { this.log(`【帷幕】令 ${this.cardText(vc)} 对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (vc.name === 'nanman' && (q.skills.includes('juxiang') || q.skills.includes('huoshou'))) { this.log(`【${q.skills.includes('juxiang') ? '巨象' : '祸首'}】令【南蛮入侵】对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (await this.isNullified(vc, q, p)) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          const armor = this.armorOf(q);
          if (armor && armor.name === 'tengjia') { this.log(`【藤甲】令 ${this.cardText(vc)} 对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          let ok = false;
          if (need === 'sha') ok = !!(await this.askForSha(q, { reason: `【${CARDS[vc.name].name}】：打出一张【杀】，否则受到 1 点伤害`, opponent: p.seat }));
          else ok = await this.askForShan(q, { source: p, card: vc, reason: `【${CARDS[vc.name].name}】：使用一张【闪】，否则受到 1 点伤害` });
          if (!ok) {
            let src = p;
            if (hs) src = hs.alive ? hs : null; // 孟获中途阵亡：伤害无来源，不改回使用者
            await this.damage({ source: src, target: q, amount: dmg, card: vc });
          }
          this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat);
          this.emit();
        }
      } finally {
        this.groupWaiting = [];
        this.emit();
      }
    },

    async resolveWugu(p, vc, targets) {
      const n = targets.length;
      const reveal = [];
      for (let i = 0; i < n; i++) {
        if (this.deck.length === 0) this.reshuffle();
        if (!this.deck.length) break;
        reveal.push(this.deck.pop());
      }
      this.log(`【五谷丰登】亮出：${reveal.map((c) => this.cardText(c)).join('、')}`, 'info');
      this.emit();
      const pool = reveal.slice();
      // 官方：从使用【五谷丰登】的角色开始，按座位顺序依次选择
      const order = this.aliveOrder(p.seat, true).filter((q) => targets.indexOf(q) >= 0);
      const pickOrder = order.length ? order : targets;
      this.groupWaiting = pickOrder.filter((q) => q.alive).map((q) => q.seat);
      this.emit();
      try {
        for (const q of pickOrder) {
          if (!q.alive || !pool.length) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (await this.isNullified(vc, q, p)) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          const pickId = await this.ask(q, { type: 'pickFrom', player: q, cards: pool.slice(), reason: '五谷丰登：选择一张牌获得' });
          const idx = pool.findIndex((c) => c.id === pickId);
          const c = idx >= 0 ? pool.splice(idx, 1)[0] : pool.shift();
          q.hand.push(c);
          this.afterCardGain(q, [c]);
          this.log(`${this.nameOf(q)} 获得 ${this.cardText(c)}`, 'info');
          this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat);
          this.emit();
        }
      } finally {
        this.groupWaiting = [];
        this.emit();
      }
      this.toDiscard(pool);
      this.recent.push({ kind: 'wuguEnd' });
      if (this.recent.length > 200) this.recent.shift();
      this.emit();
    },

    async resolveFireAttack(p, vc, target) {
      if (!target || !target.hand.length) return;
      if (await this.isNullified(vc, target, p)) return;
      if (!target.hand.length) { this.log('【火攻】目标已无手牌，效果结束', 'info'); return; }
      // 目标自己选择展示哪一张手牌（原版由被火攻者选择，不能由系统随机）
      const pick = await this.ask(target, {
        type: 'chooseCards', player: target,
        reason: '火攻：请选择一张手牌展示',
        cards: target.hand.slice(), min: 1, max: 1,
      });
      const shown = (pick && pick.length) ? (target.hand.find((c) => c.id === pick[0].id) || pick[0]) : target.hand[0];
      if (!shown) return;
      const shownSuit = this.suitOf(target, shown);
      // 人类使用火攻且手里有同花色牌时，展示必须保持到弃牌选择结束；
      // 旧实现固定 1.1s 收起，玩家还没看清花色/点数就消失了（用户实测）。
      const pool = p.hand.filter((c) => this.suitOf(p, c) === shownSuit);
      const hold = !!(p && p.isHuman && pool.length);
      this.log(`${this.nameOf(target)} 展示了 ${this.cardText(shown)}${shownSuit !== shown.suit ? '（视为' + SUITS[shownSuit].name + '）' : ''}`, 'info');
      this.recent.push({ kind: 'handReveal', seat: target.seat, card: { name: shown.name, suit: shown.suit, rank: shown.rank, color: shown.color }, reason: '火攻 · 展示手牌', hold: hold, duration: 2200 });
      if (this.recent.length > 200) this.recent.shift();
      this.emit();
      if (!pool.length) { this.log(`${this.nameOf(p)} 没有同花色手牌，火攻未造成伤害`, 'info'); return; }
      const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: `火攻：弃置一张${SUITS[shownSuit].name}手牌以造成伤害（否则放弃）`, cards: pool, min: 0, max: 1 });
      if (sel && sel.length) {
        const c = p.hand.find((x) => x.id === sel[0].id);
        p.hand = p.hand.filter((x) => x !== c);
        this.toDiscard([c]);
        await this.afterLoseCards(p, [c], true);
        await this.damage({ source: p, target, amount: 1, nature: 'fire', card: vc });
      }
    },

    // ================= 装备 =================
    async installEquip(p, card) {
      const slot = card.subtype;
      if (!EQUIP_SLOT[slot]) { this.toDiscard([card]); return; }
      const old = p.equips[slot];
      if (old) {
        p.equips[slot] = null;
        if (old.name === 'diqi') { this.destroyCard(old); this.log('【地契】离开防具栏，销毁', 'info'); }
        else this.toDiscard([old]);
      }
      // 新装备先就位再结算失去旧装备的钩子，避免结算期间新装备不在任何区域
      p.equips[slot] = card;
      this.log(`${this.nameOf(p)} 装备 ${this.cardText(card)}`, 'equip');
      this.emit();
      if (old && old.name !== 'diqi') await this.afterLoseCards(p, [old], false, false, true);
    },

    selectableCards(p) {
      return [...p.hand, ...Object.values(p.equips).filter(Boolean)];
    },
    removeAnyCard(p, id) {
      const h = p.hand.find((c) => c.id === id);
      if (h) { p.hand = p.hand.filter((c) => c.id !== id); this.markLostZone(p, id, 'hand'); return h; }
      for (const k of Object.keys(p.equips)) {
        if (p.equips[k] && p.equips[k].id === id) { const c = p.equips[k]; p.equips[k] = null; this.markLostZone(p, id, 'equip'); return c; }
      }
      // 急袭使用的「田」在武将牌上，不是手牌 / 装备，移出时不触发失去牌
      const t = this.tianOf(p).find((c) => c.id === id);
      if (t) { p.marks.tian = this.tianOf(p).filter((c) => c !== t); return t; }
      return null;
    },

    // 响应牌语音事件（复核5 X2）：commitResponse 打出【闪】/【杀】/【桃】等后推一次。
    // UI 与 kind:'use' 共用规则：有技能语音素材时只播技能语音，否则按使用者性别播该牌一次。
    // 注意：濒死救人（askForPeach）不推 respond，统一由 rescue save 事件播，避免同一张牌叠两条语音。
    pushRespondEvent(p, card, skill) {
      if (!p || !card) return;
      this.recent.push({ kind: 'respond', seat: p.seat, card, gender: p.gender, skill: skill || null });
      if (this.recent.length > 200) this.recent.shift();
    },

    // 非 commitResponse 路径的响应牌（八卦阵/八阵视为使用闪）：仍用 use 事件，UI 会播卡牌/技能语音
    pushResponseCard(p, name, skill) {
      if (!p || !name) return;
      this.recent.push({ kind: 'use', seat: p.seat, card: name, targets: [], gender: p.gender, skill: skill || null });
      if (this.recent.length > 200) this.recent.shift();
      this.emit();
    },

    // ================= 响应：闪 =================
    async askForShan(target, ctx) {
      if (!target.alive) return false;
      // 八卦阵 / 八阵
      const armor = this.armorOf(target);
      const armorHidden = !!target.equips.armor; // 防具只是无效，不等于没有防具（八阵不生效）
      const hasBagua = (armor && armor.name === 'bagua') || (!armor && !armorHidden && target.skills.includes('bazhen'));
      if (hasBagua && !ctx.ignoreArmor) {
        const r = await this.askOption(target, '是否发动【八卦阵】进行判定，若为红色则视为使用【闪】？', ['yes', 'no'], ['发动八卦阵', '不发动']);
        if (r === 'yes') {
          const j = await this.judge(target, armor && armor.name === 'bagua' ? '八卦阵' : '八阵');
          if (j.card.color === 'red') {
            if (armor && armor.name === 'bagua') this.log(`【八卦阵】判定为红色，视为 ${this.nameOf(target)} 使用【闪】`, 'skill');
            else this.announceSkill(target, '八阵', '：判定为红色，视为使用【闪】');
            this.pushResponseCard(target, 'shan', armor && armor.name === 'bagua' ? null : 'bazhen');
            await this.hujiaReward(target);
            await this.fireHook('cardUsed', target, { name: 'shan', type: 'basic', virtual: true, suit: null, color: null, cards: [] }, []);
            return true;
          }
        }
      }
      // 护驾（主公技）
      if (!target.flags.noSkills && (target.skills.includes('hujia') || target.skills.includes('j_hujia')) && target.role === 'lord') {
        const helpers = this.aliveOrder(target.seat).filter((q) => q.kingdom === '魏');
        for (const h of helpers) {
          const card = await this.askForNamedCard(h, 'shan', `主公 ${this.nameOf(target)} 需要【闪】，是否替其打出？`);
          if (card) { this.announceSkill(target, '护驾', `，${this.nameOf(h)} 打出【闪】`); await this.hujiaReward(h); return true; }
        }
      }
      const opts = this.shanOptions(target);
      if (!opts.length) return false;
      const res = await this.ask(target, { type: 'response', player: target, need: 'shan', options: opts, reason: ctx.reason || '请使用一张【闪】', card: ctx.card, sourceSeat: ctx.source ? ctx.source.seat : null });
      if (!res || res.cardId == null) return false;
      const playedCard = this.findCard(target, res.cardId);
      if (res.skill === 'guhuo') return await this.guhuoResponse(target, res, 'shan');
      const fromHand = !!(playedCard && target.hand.some((c) => c.id === playedCard.id));
      const ok = await this.commitResponse(target, res);
      if (ok && fromHand) await this.yajiaoTrigger(target, playedCard);
      if (ok) await this.hujiaReward(target);
      if (ok && res.skill && /longdan/.test(res.skill)) await this.chongzhenGain(target, ctx.source);
      // 聚众（农民）：队友实际打出【闪】生效后，可弃同名【闪】弃置一名角色一张牌
      if (ok && this.ddzMode && playedCard && playedCard.name === 'shan') await this.juzhongAfterShan(target);
      return ok;
    },

    // 武神（神关羽，锁定技）：红桃手牌均视为【杀】，不能再按原牌名使用或打出
    lockedAsSha(p, c) {
      return !!(p && c && p.skills.includes('shen_wushen') && this.suitOf(p, c) === 'heart' && p.hand.some((x) => x.id === c.id));
    },

    // 非锁定技当前是否可用（义绝 / 铁骑会令其本回合失效）
    canSkill(p, s) { return p.skills.includes(s) && !(p.flags && p.flags.noSkills); },

    shanOptions(p) {
      if (p.flags && p.flags.noHand) return []; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      const on = !skillsOff(p); // 龙胆 / 倾国 / 蛊惑都不是锁定技
      for (const c of p.hand) {
        const locked = this.lockedAsSha(p, c);
        if (c.name === 'shan' && !locked) opts.push({ cardId: c.id, as: 'shan', skill: null });
        else if (['sha', 'huosha', 'leisha'].includes(c.name) && (this.canSkill(p, 'longdan') || this.canSkill(p, 'j_longdan'))) opts.push({ cardId: c.id, as: 'shan', skill: p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan' });
        else if (this.colorOf(p, c) === 'black' && this.canSkill(p, 'qingguo')) opts.push({ cardId: c.id, as: 'shan', skill: 'qingguo' });
        else if (this.ddzFierce && c.name === 'tao' && !locked) opts.push({ cardId: c.id, as: 'shan', skill: null });
        else if (this.canSkill(p, 'guhuo')) opts.push({ cardId: c.id, as: 'shan', skill: 'guhuo' });
      }
      return opts;
    },

    // ================= 响应：杀 =================
    async askForSha(p, ctx) {
      if (!p.alive) return null;
      // 激将：主公需要【杀】时可令蜀势力角色代打
      if (!p.flags.noSkills && p.skills.includes('jijiang') && p.role === 'lord') {
        for (const a of this.aliveOrder(p.seat)) {
          if (a.kingdom !== '蜀') continue;
          const ar = await this.ask(a, { type: 'response', player: a, need: 'sha', options: this.shaOptions(a), reason: `主公 ${this.nameOf(p)} 发动【激将】，是否替其打出【杀】？` });
          const pc = ar && ar.cardId != null ? this.findCard(a, ar.cardId) : null;
          const jjFace = ar && ar.cardId != null ? this.responseFace(a, ar) : null;
          const jijiangOk = !!(ar && ar.cardId != null && await this.commitResponse(a, ar));
          if (jijiangOk) {
            this.announceSkill(p, '激将', `，${this.nameOf(a)} 打出【杀】`);
            this.markUsedSha(p); // 视为主公打出【杀】
            await this.jijiangReward(a);
            if (pc) await this.yajiaoTrigger(a, pc);
            return Object.assign({ skill: 'jijiang' }, jjFace);
          }
        }
      }
      let opts = this.shaOptions(p);
      // 借刀 / 挑衅 / 乱武是「使用」【杀】：用装备区的武器 / 坐骑当【杀】时，移走后目标仍须在攻击范围内
      const forced = ctx.forcedTarget != null ? this.players[ctx.forcedTarget] : null;
      if (forced) opts = opts.filter((o) => {
        const eq = Object.values(p.equips).filter((x) => x && x.id === o.cardId);
        return !eq.length || this.withoutEquips(p, eq, () => this.inAttackRange(p, forced));
      });
      if (!opts.length) return null;
      const res = await this.ask(p, { type: 'response', player: p, need: 'sha', options: opts, reason: ctx.reason || '请打出一张【杀】', mustUse: ctx.mustUse, opponent: ctx.opponent });
      if (!res || res.cardId == null) return null;
      // 先取实际打出的牌名/属性，再 commitResponse 移牌
      const played = this.findCard(p, res.cardId);
      const rf = this.responseFace(p, res);
      if (res.skill === 'guhuo') {
        const ok = await this.guhuoResponse(p, res, 'sha');
        return ok ? { cards: [res.cardId], skill: 'guhuo', name: 'sha', nature: 'normal', suit: rf.suit, color: rf.color, face: rf.face } : null;
      }
      const asName = res.as || (played && played.name) || 'sha';
      const nature = asName === 'huosha' ? 'fire' : (asName === 'leisha' ? 'thunder' : 'normal');
      const fromHand = !!(played && p.hand.some((c) => c.id === played.id));
      const ok = await this.commitResponse(p, res);
      if (ok) await this.jijiangReward(p);
      if (ok && fromHand) await this.yajiaoTrigger(p, played);
      if (ok && res.skill && /longdan/.test(res.skill) && ctx.opponent != null) await this.chongzhenGain(p, this.players[ctx.opponent]);
      return ok ? { cards: [res.cardId], skill: res.skill, name: asName, nature, suit: rf.suit, color: rf.color, face: rf.face } : null;
    },

    // 打出前记录牌面：打出后实体牌已进弃牌堆，再查就查不到了
    responseFace(p, res) {
      const a = this.findCard(p, res.cardId);
      const b = res.cardId2 != null && res.cardId2 !== res.cardId ? this.findCard(p, res.cardId2) : null;
      const face = this.slashFace(p, [a, b]);
      const name = res.as || (a && a.name) || 'sha';
      return { cards: [res.cardId], name, suit: face.suit, color: face.color, face };
    },

    shaOptions(p) {
      if (p.flags && p.flags.noHand) return []; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      // 筹伐（司马昭）：与展示牌类型不同的手牌视为【杀】
      if (p.marks && p.marks.choufaType) {
        for (const c of p.hand) {
          const tp = kindOf(c);
          if (tp && tp !== p.marks.choufaType) opts.push({ cardId: c.id, as: 'sha', skill: 'j_choufa' });
        }
      }
      const all = [...p.hand, ...Object.values(p.equips).filter(Boolean)];
      const on = !skillsOff(p); // 龙胆 / 武圣 / 蛊惑都不是锁定技
      for (const c of all) {
        if (['sha', 'huosha', 'leisha'].includes(c.name)) opts.push({ cardId: c.id, as: c.name, skill: null });
        else if (c.name === 'shan' && (this.canSkill(p, 'longdan') || this.canSkill(p, 'j_longdan'))) opts.push({ cardId: c.id, as: 'sha', skill: p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan' });
        else if (this.colorOf(p, c) === 'red' && (this.canSkill(p, 'wusheng') || this.canSkill(p, 'j_wusheng'))) opts.push({ cardId: c.id, as: 'sha', skill: p.skills.includes('j_wusheng') ? 'j_wusheng' : 'wusheng' });
        else if (this.ddzFierce && c.name === 'tao') opts.push({ cardId: c.id, as: 'sha', skill: null });
        else if (this.canSkill(p, 'guhuo') && p.hand.includes(c)) opts.push({ cardId: c.id, as: 'sha', skill: 'guhuo' });
      }
      // 丈八蛇矛：响应【杀】时也可两张手牌当【杀】打出（每张手牌与相邻手牌组成一个方案）
      if (p.equips.weapon && p.equips.weapon.name === 'zhangba' && p.hand.length >= 2) {
        for (let i = 0; i < p.hand.length; i++) {
          const a = p.hand[i], b = p.hand[(i + 1) % p.hand.length];
          if (!a || !b || a.id === b.id) continue;
          opts.push({ cardId: a.id, cardId2: b.id, as: 'sha', skill: 'zhangba', label: '丈八蛇矛：两张手牌当【杀】' });
        }
      }
      return opts;
    },

    async commitResponse(p, res) {
      const c = this.findCard(p, res.cardId);
      if (!c) return false;
      const c2 = res.cardId2 != null ? this.findCard(p, res.cardId2) : null;
      const used = c2 && c2.id !== c.id ? [c, c2] : [c];
      const face = this.slashFace(p, used);
      const fromHand = used.every((x) => p.hand.some((h) => h.id === x.id));
      const fromEquip = used.some((x) => Object.keys(p.equips || {}).some((k) => p.equips[k] && p.equips[k].id === x.id));
      for (const x of used) this.removeAnyCard(p, x.id);
      this.toDiscard(used);
      await this.afterLoseCards(p, used, fromHand, false, fromEquip);
      // 技能播报：龙胆/倾国/武圣当闪/杀打出、急救/龙胆酒当桃等所有带 skill 的响应
      if (res.skill) this.announceSkill(p, res.skill);
      const asName = res.as || c.name;
      // 响应语音事件：同一次 commitResponse 只推一次；res.as 优先（丈八两张当杀按【杀】），物理牌名兜底。
      // 濒死救人由 askForPeach 置 suppressRespondVoice，改由 rescue save 事件播（见 game.js dying）。
      if (!res.suppressRespondVoice) this.pushRespondEvent(p, asName, res.skill);
      if (['sha', 'huosha', 'leisha'].includes(asName)) this.markUsedSha(p); // 打出不占使用次数，只影响克己
      this.log(`${this.nameOf(p)} 打出 ${used.map((x) => this.cardText(x)).join(' + ')}${res.skill && D.sourceName(res.skill) ? '（' + D.sourceName(res.skill) + '）' : ''}`, 'respond');
      // 统一入口：打出牌（响应杀/闪/桃/酒、借刀/决斗/南蛮等）
      await this.fireHook('cardPlayed', p, { name: asName, card: c, cards: used.slice(), skill: res.skill || null, virtual: !!res.skill, suit: c2 ? face.suit : c.suit, color: c2 ? face.color : c.color });
      this.emit();
      return true;
    },

    // 蛊惑响应：声明【闪】/【杀】，按官方质疑流程结算；返回是否生效
    async guhuoResponse(p, res, need) {
      const phys = this.findCard(p, res.cardId);
      if (!phys) return false;
      const dn = need;
      const doubters = [];
      for (const q of this.alivePlayers) {
        if (q.seat === p.seat || q.hp <= 0) continue; // 濒死角色不参与质疑
        const r = await this.askOption(q, `【蛊惑】：${this.nameOf(p)} 声明【${CARDS[dn] ? CARDS[dn].name : dn}】，是否质疑？`, ['yes', 'no'], ['质疑', '不质疑']);
        if (r === 'yes') doubters.push(q);
      }
      p.hand = p.hand.filter((c) => c.id !== phys.id);
      await this.afterLoseCards(p, [phys], true);
      this.announceSkill(p, '蛊惑', `，声明【${CARDS[dn] ? CARDS[dn].name : dn}】${doubters.length ? '，质疑者：' + doubters.map((q) => this.nameOf(q)).join('、') : '，无人质疑'}`);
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
      if (!resolve) { this.toDiscard([phys]); return false; }
      this.toDiscard([phys]);
      this.log(`${this.nameOf(p)} 蛊惑声明的【${CARDS[dn] ? CARDS[dn].name : dn}】生效`, 'skill');
      // 蛊惑按声明的牌名推一次响应语音事件（质疑结算不重复）
      if (need === 'sha') this.markUsedSha(p);
      if (need === 'wuxie') return true; // 「使用」事件由 isNullified 统一推送
      if (need !== 'tao') this.pushRespondEvent(p, need, 'guhuo'); // 救人语音由 rescue 事件播
      this.emit();
      await this.fireHook('cardPlayed', p, { name: dn, card: phys, skill: 'guhuo', virtual: true, suit: phys.suit, color: phys.color });
      return true;
    },

    async askForNamedCard(p, need, reason) {
      const opts = need === 'shan' ? this.shanOptions(p) : this.shaOptions(p);
      if (!opts.length) return null;
      const res = await this.ask(p, { type: 'response', player: p, need, options: opts, reason });
      if (!res || res.cardId == null) return null;
      const rf = this.responseFace(p, res);
      const played = p.hand.find((c) => c.id === res.cardId) || null; // 激将主动段 / 护驾代打：打出手牌同样触发涯角
      const ok = await this.commitResponse(p, res);
      if (ok && played) await this.yajiaoTrigger(p, played);
      return ok ? Object.assign({}, res, { name: rf.name, face: rf.face }) : null;
    },

    // ================= 响应：桃（濒死） =================
    async askForPeach(healer, dying) {
      if (!healer.alive) return null;
      if (healer.flags && healer.flags.noHand) return null; // 义绝（黑）：不能使用或打出手牌
      const cur = this.players[this.currentSeat];
      if (cur && cur.alive && cur.skills.includes('wansha') && healer.seat !== dying.seat && healer.seat !== cur.seat) {
        this.log(`【完杀】：${this.nameOf(healer)} 不能使用【桃】`, 'info');
        return null;
      }
      const opts = [];
      const all = [...healer.hand, ...Object.values(healer.equips).filter(Boolean)];
      for (const c of all) {
        if (this.ddzFierce && c.name === 'tao') continue; // 鏖战：桃不能当【桃】
        if (c.name === 'tao' && !this.lockedAsSha(healer, c)) opts.push({ cardId: c.id, as: 'tao', skill: null });
        // 酒当桃是濒死时的基本规则，不是技能转化；只有界赵云的龙胆才是技能（否则不写技能战报）
        else if (c.name === 'jiu' && (healer.seat === dying.seat || this.canSkill(healer, 'j_longdan'))) opts.push({ cardId: c.id, as: 'tao', skill: this.canSkill(healer, 'j_longdan') ? 'j_longdan' : null });
        else if (this.canSkill(healer, 'jijiu') && this.colorOf(healer, c) === 'red' && healer.seat !== this.currentSeat) opts.push({ cardId: c.id, as: 'tao', skill: 'jijiu' });
      }
      const noSkills = !!(healer.flags && healer.flags.noSkills);
      // 酒池：濒死时黑桃手牌可当【酒】自救
      if (healer.seat === dying.seat && !noSkills && healer.skills.includes('jiuchi')) {
        for (const c of healer.hand) if (this.suitOf(healer, c) === 'spade' && !opts.some((o) => o.cardId === c.id)) opts.push({ cardId: c.id, as: 'tao', skill: 'jiuchi' });
      }
      // 蛊惑：可声明【桃】。电脑手里有现成的救人牌时不走蛊惑，沿用原来的选牌
      if (!noSkills && healer.skills.includes('guhuo') && !this.ddzFierce && (healer.isHuman || !opts.length)) {
        for (const c of healer.hand) if (!opts.some((o) => o.cardId === c.id)) opts.push({ cardId: c.id, as: 'tao', skill: 'guhuo' });
      }
      if (!opts.length) return null;
      const res = await this.ask(healer, { type: 'response', player: healer, need: 'tao', options: opts, reason: `${this.nameOf(dying)} 濒死，是否使用【桃】？`, dyingSeat: dying.seat });
      if (!res || res.cardId == null) return null;
      const played = this.findCard(healer, res.cardId);
      const fromHand = !!(played && healer.hand.some((c) => c.id === played.id));
      if (res.skill === 'guhuo') {
        const gok = await this.guhuoResponse(healer, res, 'tao');
        return gok ? { cardId: res.cardId, usedName: 'tao', skill: 'guhuo' } : null;
      }
      // 救人语音统一由 rescue save 事件播（带 card/skill），commitResponse 不再推 respond，避免叠音
      res.suppressRespondVoice = true;
      const ok = await this.commitResponse(healer, res);
      if (ok && fromHand) await this.yajiaoTrigger(healer, played);
      return ok ? { cardId: res.cardId, usedName: played ? played.name : null, skill: res.skill || null } : null;
    },

    // 涯角（赵云 Po）：回合外使用/打出手牌时，展示牌堆顶并比对类型
    async yajiaoTrigger(p, card) {
      if (!p || !p.alive || skillsOff(p) || !p.skills || !p.skills.includes('j_yajiao')) return;
      if (this.currentSeat === p.seat) return; // 仅回合外
      if (!card) return;
      const r = await this.askOption(p, '【涯角】：是否展示牌堆顶一张牌？', ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return;
      if (this.deck.length === 0) this.reshuffle();
      const top = this.deck.pop();
      if (!top) return;
      this.announceSkill(p, '涯角', `展示牌堆顶 ${this.cardText(top)}`);
      this.emit();
      const t1 = kindOf(card), t2 = kindOf(top); // 延时锦囊与普通锦囊同类
      if (t1 && t1 === t2) {
        const cands = this.alivePlayers.map((q) => q.seat);
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '涯角：选择获得展示牌的角色', candidates: cands, min: 1, max: 1, must: true });
        const t = ts && this.players[ts[0]];
        if (t && t.alive) {
          t.hand.push(top);
          this.afterCardGain(t, [top]);
          this.log(`${this.nameOf(t)} 获得【涯角】展示的 ${this.cardText(top)}`, 'skill');
        } else this.deck.push(top);
      } else {
        this.deck.push(top); // 先放回牌堆顶：弃牌触发的摸牌（枭姬等）摸到的应是这张
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && this.allCardsOf(q).length && this.inAttackRange(q, p)).map((q) => q.seat);
        if (!cands.length) return;
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '涯角：选择攻击范围内包含你的角色', candidates: cands, min: 1, max: 1 });
        const q = ts && this.players[ts[0]];
        if (q && q.alive) {
          const equipBefore = Object.values(q.equips).filter(Boolean);
          const handBefore = q.hand.length;
          const judgeBefore = (q.judges || []).slice();
          const c = await this.pickCardFrom(q, p, { zones: ['hand', 'equip', 'judge'], reason: '涯角：弃置其一张牌' });
          if (c) { this.toDiscard([c]); if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(q, [c], q.hand.length === handBefore - 1, judgeBefore.indexOf(c) >= 0); this.announceSkill(p, '涯角', `弃置 ${this.nameOf(q)} 的 ${this.cardText(c)}`); }
        }
      }
      this.emit();
    },

    // ================= 小工具 =================
    // extra：附加到请求里的公开信息（如 otherSeat 对方座位号）
    async askOption(p, reason, ids, labels, extra) {
      return this.ask(p, Object.assign({}, extra, {
        type: 'chooseOption', player: p, reason,
        options: ids.map((id, i) => ({ id, label: labels ? labels[i] : id })),
      }));
    },
  });

  function q_find(q, id) { return q.hand.find((c) => c.id === id); }

  global.SGS.CONVERSIONS = CONVERSIONS;
})(typeof window !== 'undefined' ? window : globalThis);
