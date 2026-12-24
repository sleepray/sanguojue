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
    { skill: 'j_longdan', as: 'jiu', hand: true, test: (c) => c.name === 'tao' },
  ];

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
      if (p.skills.includes('shuangxiong') && p.flags.shuangxiongColor) {
        for (const c of p.hand) {
          if (c.color !== p.flags.shuangxiongColor) {
            const a = this.cardActionFor(p, [c], 'juedou', 'shuangxiong');
            if (a) { a.label = '双雄：当【决斗】'; push(a); }
          }
        }
      }
      // 筹伐（司马昭）：目标手牌中与展示牌类型不同的牌均视为【杀】
      if (p.marks && p.marks.choufaType) {
        for (const c of p.hand) {
          const tp = (CARDS[c.name] || {}).type;
          if (tp && tp !== p.marks.choufaType) {
            const a = this.cardActionFor(p, [c], 'sha', 'j_choufa');
            if (a) { a.label = '筹伐：视为【杀】'; push(a); }
          }
        }
      }
      // 丈八蛇矛：两张手牌当杀
      if (p.equips.weapon && p.equips.weapon.name === 'zhangba' && p.hand.length >= 2) {
        const legal = this.legalTargetsFor(p, 'sha', null);
        if (legal.length) {
          push({ kind: 'skill', skill: 'zhangba', label: '丈八蛇矛：两张手牌当【杀】', needsCards: { min: 2, max: 2 }, targetCandidates: legal, minTargets: 1, maxTargets: 1 });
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

    // 某张（组）牌作为 asName 使用时的动作模板
    cardActionFor(p, cards, asName, skill, opts) {
      const def = CARDS[asName];
      if (!def) return null;
      if (asName === 'wuxie') return null; // 无懈只在响应时可用
      if (asName === 'zhadan') return null; // 炸弹只在响应时使用
      if (asName === 'diqi') return null;   // 地契由地主开局自动置入防具栏
      if (asName === 'tao' && this.ddzFierce) return null; // 鏖战：桃只能当杀/闪
      if (asName === 'shan') return null;
      if (def.type === 'basic' && ['sha', 'huosha', 'leisha'].includes(asName) && !(opts && opts.ignoreSlashLimit) && !this.canUseSlash(p)) return null;
      if (asName === 'jiu' && (p.drank || 0) >= 1) return null;
      if (asName === 'tao' && p.hp >= p.maxHp) return null;
      const targets = this.legalTargetsFor(p, asName, skill, cards);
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
        if (asName === 'sha' && p.hand.length === 1 && p.equips.weapon && p.equips.weapon.name === 'fangtian') a.maxTargets = Math.min(3, targets.length);
        if (asName === 'sha' && p.flags && p.flags.tianyiWin) a.maxTargets = Math.min(Math.max(a.maxTargets, 1) + 1, targets.length);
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

    canUseSlash(p) {
      if (p.flags && p.flags.tianyiLose) return false;
      if (p.skills.includes('paoxiao') || p.skills.includes('j_paoxiao')) return true;
      if (p.equips.weapon && p.equips.weapon.name === 'zhugeliannu') return true;
      let limit = 1 + (p.flags && p.flags.extraSlash ? p.flags.extraSlash : 0);
      if (p.skills.includes('j_zhaxiang') && p.flags && p.flags.zhaxiang) limit += 1; // 诈降：本回合杀次数+1
      return (p.slashCount || 0) < limit;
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
        // 官方规则集 3.0：使用目标「一名有手牌的角色」，包括自己
        for (const q of [p].concat(others)) if (q.hand.length) res.push(q.seat);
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
        return this.alivePlayers.filter((q) => q.seat !== firstSeat && q.gender === 'male').map((q) => q.seat);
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
      // 扣费致死则整张牌不结算，牌仍留在原区域。铁索重铸是置入弃牌堆，不是使用。
      const isRecastUse = asName === 'tiesuo' && (!targets || !targets.length);
      if (!isRecastUse) await this.fireHook('cardUsed', p, vc, targets);
      if (!p.alive) return;
      // 技能播报：所有 as 转化使用（武圣/龙胆/奇袭/国色/连环/火计/断粮/酒池…）
      // 统一在这里写一条「发动【技能】」战报；铁索重铸不是发动，不播报。
      if (skill && !isRecastUse) this.announceSkill(p, skill);
      // 移出手牌/装备
      for (const c of cards) this.removeAnyCard(p, c.id);
      this.log(`${this.nameOf(p)} 使用 ${this.cardText(vc)}${skill && D.sourceName(skill) ? '（' + D.sourceName(skill) + '）' : ''}${targets.length ? ' → ' + targets.map((q) => this.nameOf(q)).join('、') : ''}`, 'use');
      this.emit();
      await this.pause(120);
      // 涯角（赵云 Po）：回合外使用手牌时触发
      if (fromHand[0] && this.currentSeat !== p.seat) await this.yajiaoTrigger(p, fromHand[0]);
      // 装备
      if (def.type === 'equip') {
        this.recent.push({ kind: 'use', seat: p.seat, card: cards[0].name, targets: [], gender: p.gender, skill: skill || null });
        if (this.recent.length > 200) this.recent.shift();
        this.installEquip(p, cards[0]);
        this.toDiscard(cards.slice(1));
        if (fromHand.length) await this.afterLoseCards(p, fromHand, true);
        // 转化自装备区（武圣/奇袭等用装备当牌）：失去装备也要触发枭姬/白银狮子
        if (fromEquip.length) await this.afterLoseCards(p, fromEquip, false, false, true);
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
        if (fromHand.length) await this.afterLoseCards(p, fromHand, true);
        if (fromEquip.length) await this.afterLoseCards(p, fromEquip, false, false, true);
        this.emit();
        return;
      }
      // 铁索重铸
      if (asName === 'tiesuo' && targets.length === 0) {
        this.toDiscard(cards);
        // 先结算失去牌（连营等看的是「失去后手牌为空」），再摸重铸的牌
        if (fromHand.length) await this.afterLoseCards(p, fromHand, true);
        if (fromEquip.length) await this.afterLoseCards(p, fromEquip, false, false, true);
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
        if (this.recent.length > 200) this.recent.shift();
      }
      // 奋威（甘宁 Po，限定技）：锦囊指定多个目标后，可令任意个目标无效
      if (def.type === 'trick' && targets && targets.length > 1) {
        for (const q of this.alivePlayers.slice()) {
          if (!q.alive || !q.skills.includes('j_fenwei') || q.once.fenwei) continue;
          if (q.flags && q.flags.noSkills) continue;
          const r = await this.askOption(q, `【奋威（限定技）】：是否令 ${this.cardText(vc)} 对任意个目标无效？`, ['yes', 'no'], ['发动', '放弃']);
          if (r !== 'yes') continue;
          q.once.fenwei = true;
          const ts = await this.ask(q, { type: 'chooseTargets', player: q, reason: '奋威：选择令哪些目标无效', candidates: targets.map((t) => t.seat), min: 1, max: targets.length });
          const invalid = (ts || []).slice();
          const removed = targets.filter((t) => invalid.includes(t.seat));
          targets = targets.filter((t) => !invalid.includes(t.seat));
          this.announceSkill(q, '奋威', `，令 ${this.cardText(vc)} 对 ${removed.length} 个目标无效`);
          this.emit();
          if (!targets.length) break;
        }
      }
      // 冲阵（SP 赵云）：龙胆转化使用时获得对方一张手牌
      if ((skill === 'longdan' || skill === 'j_longdan') && targets && targets[0] && targets[0] !== p) await this.chongzhenGain(p, targets[0]);
      this.table.push(vc);
      await this.resolveVirtualCard(p, vc, targets, act);
      this.table = this.table.filter((c) => c !== vc);
      if (asName === 'nanman' && !vc.keep) {
        if (this.juxiangGain(p, cards)) vc.keep = true;
      }
      if (!vc.keep) this.toDiscard(cards);
      if (fromHand.length) await this.afterLoseCards(p, fromHand, true);
      if (fromEquip.length) await this.afterLoseCards(p, fromEquip, false, false, true);
      this.emit();
    },

    // 巨象：其他角色使用的【南蛮入侵】结算结束后，祝融获得之
    juxiangGain(user, cards) {
      const owners = this.alivePlayers.filter((q) => q.skills.includes('juxiang') && q.seat !== user.seat);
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
        const huoshou = this.alivePlayers.find((q) => q.skills.includes('huoshou') && !(q.flags && q.flags.noSkills));
        if (huoshou) {
          vc._huoshouAnnounced = true;
          this.announceSkill(huoshou, '祸首', '，代替【南蛮入侵】的伤害来源');
        }
      }
      // 谦逊（陆逊 Po）：其他角色的普通锦囊以你为唯一目标并生效时
      if (vc && vc.type === 'trick' && vc.name !== 'wuxie' && Array.isArray(targets) && targets.length === 1) {
        const qt = targets[0];
        if (qt && qt !== p && qt.alive && !qt.flags.noSkills && qt.skills.includes('j_qianxun') && qt.hand.length) await this.qianxunExile(qt);
      }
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
          if (opt === 'taoyuan') await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'taoyuan' }), this.alivePlayers.slice(), {});
          else await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'wanjian' }), this.alivePlayers.filter((q) => q.seat !== p.seat), {});
          break;
        }
        case 'jintuiziru': {
          const opt = await this.askOption(p, '【进退自如】：选择一项', ['nanman', 'wugu'], ['当【南蛮入侵】', '当【五谷丰登】']);
          if (opt === 'wugu') await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'wugu' }), this.alivePlayers.slice(), {});
          else await this.resolveVirtualCard(p, Object.assign({}, vc, { name: 'nanman' }), this.alivePlayers.filter((q) => q.seat !== p.seat), {});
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
                  candidates: seats, min: 1, max: declared === 'tiesuo' ? Math.min(2, seats.length) : 1,
                });
                targets = (picked || []).map((s) => this.players[s]).filter((q) => q && q.alive);
              } else if (declared === 'jiedao') {
                const first = await this.ask(p, {
                  type: 'chooseTargets', player: p, reason: '【继往开来】：为【借刀杀人】选择持武器角色',
                  candidates: this.legalTargetsFor(p, 'jiedao', null, hand), min: 1, max: 1,
                });
                const holder = this.players[(first || [])[0]];
                if (holder) {
                  const seconds = this.legalSecondTargetsFor(p, 'jiedao', holder.seat);
                  const second = await this.ask(p, {
                    type: 'chooseTargets', player: p, reason: `【继往开来】：令 ${this.nameOf(holder)} 对谁使用【杀】`,
                    candidates: seconds, min: 1, max: 1,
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
            await this.afterLoseCards(p, hand);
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
        return q.hand.some((c) => c.name === 'zhadan');
      });
      for (const q of owners) {
        const r = await this.askOption(q, `【炸弹】：是否抵消 ${this.nameOf(source)} 的 ${this.cardText(card)}？（不能被无懈响应）`, ['yes', 'no'], ['使用炸弹', '不使用']);
        if (r !== 'yes') continue;
        const bomb = q.hand.find((c) => c.name === 'zhadan');
        q.hand = q.hand.filter((c) => c !== bomb);
        this.toDiscard([bomb]);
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
          const r = await this.askWuxie(q, card, target, negated);
          if (r) { played = { q, r }; break; }
        }
        if (!played) break;
        // 打出无懈
        const pr = played.r.cards.map((id) => q_find(played.q, id)).filter(Boolean);
        played.q.hand = played.q.hand.filter((c) => !pr.some((x) => x.id === c.id));
        this.toDiscard(pr);
        // 先记「使用无懈」再触发失去牌/使用牌钩子：连营等后续战报必须排在使用之后，
        // 否则回放出现「先连营、后无懈」的倒序。
        negated = !negated;
        // 技能播报：看破等把黑色手牌当【无懈可击】使用（无懈不走 useVirtualCard/commitResponse）
        if (played.r.skill) this.announceSkill(played.q, played.r.skill);
        const wt = target ? `（目标：${this.nameOf(target)}）` : '';
        this.log(`${this.nameOf(played.q)} 使用【无懈可击】${negated ? '抵消' : '反抵消'}了 ${this.cardText(card)}${wt}`, 'wuxie');
        this.recent.push({ kind: 'use', seat: played.q.seat, card: 'wuxie', targets: target ? [target.seat] : [], gender: played.q.gender, skill: played.r.skill || null });
        if (this.recent.length > 200) this.recent.shift();
        this.emit();
        // 打出【无懈可击】也是一次「失去手牌」：必须走失去牌钩子，
        // 否则连营（失去最后手牌）、枭姬（失去装备）、屯田等都不会触发。
        if (pr.length) this.afterLoseCards(played.q, pr, true);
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
      return negated;
    },

    canPlayWuxie(q) {
      return q.hand.some((c) => c.name === 'wuxie') || (q.skills.includes('kanpo') && q.hand.some((c) => c.color === 'black'));
    },

    async askWuxie(q, card, target, negated) {
      if (q.flags && q.flags.noHand) return null; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      for (const c of q.hand) {
        if (c.name === 'wuxie') opts.push({ cardId: c.id, as: 'wuxie', skill: null });
        else if (q.skills.includes('kanpo') && c.color === 'black') opts.push({ cardId: c.id, as: 'wuxie', skill: 'kanpo' });
      }
      if (!opts.length && q.isHuman) return null;
      const res = await this.ask(q, {
        type: 'response', player: q, need: 'wuxie', options: opts,
        reason: `${this.cardText(card)} 对 ${this.nameOf(target)} ${negated ? '已被抵消' : '即将生效'}，是否使用【无懈可击】？`,
        card, targetSeat: target.seat, negated,
        noDelay: !q.isHuman, // 停顿已由 isNullified 统一做过
      });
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

    async resolveSlash(p, vc, targets) {
      // 酒（含聚众强化）对下一张【杀】的额外伤害，只在该【杀】结算时消耗
      const jiuExtra = p.jiuExtraDamage || 0;
      p.jiuExtraDamage = 0;
      const paoBonus = (p.skills.includes('j_paoxiao') && p.flags && p.flags.paoNext) ? 1 : 0;
      if (paoBonus && p.flags) p.flags.paoNext = false;
      const bonus = (p.damageBonus || 0) + (p.drank ? 1 : 0) + jiuExtra + paoBonus;
      if (p.drank) { p.drank = 0; this.log('【酒】效果生效', 'info'); }
      p.slashCount = (p.slashCount || 0) + 1;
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
        // 流离：成为【杀】的目标时结算，早于「指定目标后」的铁骑
        // 流离
        if (!target.flags.noSkills && target.skills.includes('liuli') && target.hand.length + Object.values(target.equips).filter(Boolean).length > 0) {
          const liuliTargets = this.alivePlayers.filter((q) => q.seat !== target.seat && q.seat !== p.seat && this.inAttackRange(target, q) && !(q.skills.includes('kongcheng') && q.hand.length === 0));
          if (liuliTargets.length) {
            const r = await this.ask(target, {
              type: 'chooseOption', player: target,
              reason: `你成为【杀】的目标，是否发动【流离】弃一张牌转移此【杀】？`,
              options: [{ id: 'yes', label: '发动流离' }, { id: 'no', label: '不发动' }],
            });
            if (r === 'yes') {
              const cards = await this.ask(target, { type: 'chooseCards', player: target, reason: '流离：弃置一张牌', cards: this.selectableCards(target), min: 1, max: 1 });
              if (cards && cards.length) {
                const chosen = cards[0];
                const moved = this.removeAnyCard(target, chosen.id);
                if (moved) { this.toDiscard([moved]); this.afterLoseCards(target, [moved]); }
                else this.log(`流离选牌失败：${chosen && chosen.id}`, 'info');
                const t2 = await this.ask(target, { type: 'chooseTargets', player: target, reason: '流离：选择转移目标', candidates: liuliTargets.map((q) => q.seat), min: 1, max: 1 });
                const nt = t2 && this.players[t2[0]];
                if (nt) {
                  this.announceSkill(target, '流离', `，将【杀】转移给 ${this.nameOf(nt)}`);
                  target = nt;
                  // 铁骑的「不能使用【闪】」只作用于原目标，转移后不能由新目标继承
                  noShan = false;
                }
              }
            }
          }
        }
        // 防具
        const armor = target.equips.armor;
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
              this.afterLoseCards(target, pick);
            }
          } else {
            this.drawCards(p, 1, '雌雄双股剑');
          }
        }
        // 享乐：成为【杀】目标后立即触发一次（官方台词在成为目标时播放）
        if (!target.flags.noSkills && target.skills.includes('xiangle')) {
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
          p.hand = p.hand.filter((c) => c !== bc); this.toDiscard([bc]); this.afterLoseCards(p, [bc]);
        }
        // 烈弓
        if (!p.flags.noSkills && p.skills.includes('liegong') && (target.hand.length >= p.hp || target.hand.length <= this.attackRange(p))) {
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
              if (c2) { target.flags = target.flags || {}; target.flags._liegongDmg = 1; }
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
          if (!p.flags.noSkills && p.skills.includes('j_paoxiao')) {
            p.flags = p.flags || {};
            p.flags.paoNext = true;
            this.announceSkill(p, '咆哮', `，本回合下一张【杀】伤害+1`);
          }
          if (p.skills.includes('mengjin') && this.ownCardsOf(target).length) {
            const r = await this.askOption(p, '是否发动【猛进】弃置目标一张牌？', ['yes', 'no'], ['发动', '放弃']);
            if (r === 'yes') {
              this.announceSkill(p, '猛进', `，弃置 ${this.nameOf(target)} 一张牌`);
              const equipBefore = Object.values(target.equips).filter(Boolean);
              const handBefore = target.hand.length;
              const c = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '猛进：弃置一张牌' });
              if (c) { this.toDiscard([c]); if (equipBefore.indexOf(c) < 0) this.afterLoseCards(target, [c], target.hand.length === handBefore - 1); }
            }
          }
          // 青龙偃月刀
          const qlSha = p.hand.find((c) => ['sha', 'huosha', 'leisha'].includes(c.name));
          const qlWs = !qlSha && (p.skills.includes('wusheng') || p.skills.includes('j_wusheng')) ? p.hand.find((c) => c.color === 'red') : null;
          const qlWushen = !qlSha && !qlWs && p.skills.includes('shen_wushen') ? p.hand.find((c) => this.suitOf(p, c) === 'heart') : null;
          const qlLongdan = !qlSha && !qlWs && !qlWushen && (p.skills.includes('longdan') || p.skills.includes('j_longdan')) ? p.hand.find((c) => c.name === 'shan') : null;
          if (p.equips.weapon && p.equips.weapon.name === 'qinglong' && (qlSha || qlWs || qlWushen || qlLongdan)) {
            const r = await this.askOption(p, '是否发动【青龙偃月刀】对同一目标再使用一张【杀】？', ['yes', 'no'], ['发动', '放弃']);
            if (r === 'yes') {
              const shaCard = qlSha || qlWs || qlWushen || qlLongdan;
              if (shaCard) {
                p.hand = p.hand.filter((c) => c.id !== shaCard.id);
                const wushenSha = !!qlWushen;
                const longdanSha = !!qlLongdan;
                const vc2 = { id: shaCard.id, name: ['sha', 'huosha', 'leisha'].includes(shaCard.name) ? shaCard.name : 'sha', type: 'basic', nature: shaCard.nature || 'normal', suit: shaCard.suit, rank: shaCard.rank, color: shaCard.color, cards: [shaCard], skill: wushenSha ? 'shen_wushen' : (longdanSha ? (p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan') : null) };
                vc2._wushen = wushenSha;
                await this.afterLoseCards(p, [shaCard], true);
                this.table.push(vc2);
                await this.fireHook('cardUsed', p, vc2, [target]);
                // 技能播报：青龙追加的【杀】用龙胆/武圣转化时，同样算一次转化使用
                if (p.alive && vc2.skill) this.announceSkill(p, vc2.skill);
                await this.resolveSlash(p, vc2, [target]);
                this.table = this.table.filter((c) => c !== vc2);
                this.toDiscard([shaCard]);
              }
            }
          }
          // 贯石斧
          if (p.equips.weapon && p.equips.weapon.name === 'guanshi') {
            // 官方：弃置两张牌可包含贯石斧本身
            const pool = this.selectableCards(p);
            if (pool.length >= 2) {
              const r = await this.askOption(p, '是否发动【贯石斧】弃两张牌令此【杀】依然造成伤害？', ['yes', 'no'], ['发动', '放弃']);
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
        let dmg = 1 + bonus + (vc._juzhongBonus || 0) + (target.flags && target.flags._liegongDmg ? 1 : 0);
        if (target.flags && target.flags._liegongDmg) target.flags._liegongDmg = 0;
        if (p.skills.includes('j_luoyi') && p.flags && p.flags.luoyiBonus) dmg += 1; // 裸衣（许褚 Po）
        if (p.flags && p.flags.yijueTargets && p.flags.yijueTargets[target.seat] && vc.suit === 'heart') dmg += 1; // 义绝（黑）：红桃杀 +1
        if (p.equips.weapon && p.equips.weapon.name === 'gudingdao' && target.hand.length === 0) { dmg += 1; this.log('【古锭刀】目标无手牌，伤害 +1', 'info'); }
        // 寒冰剑
        if (p.equips.weapon && p.equips.weapon.name === 'hanbing' && this.ownCardsOf(target).length > 0) {
          const r = await this.askOption(p, '是否发动【寒冰剑】防止伤害，改为弃置目标两张牌？', ['yes', 'no'], ['发动', '放弃']);
          if (r === 'yes') {
            for (let i = 0; i < 2; i++) {
              const equipBefore = Object.values(target.equips).filter(Boolean);
              const handBefore = target.hand.length;
              const pick = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '寒冰剑：弃置一张牌' });
              if (pick) { this.toDiscard([pick]); if (equipBefore.indexOf(pick) < 0) this.afterLoseCards(target, [pick], target.hand.length === handBefore - 1); }
            }
            continue;
          }
        }
        // 麒麟弓
        if (p.equips.weapon && p.equips.weapon.name === 'qilin' && (target.equips.offhorse || target.equips.defhorse)) {
          const r = await this.askOption(p, '是否发动【麒麟弓】弃置目标一张坐骑？', ['yes', 'no'], ['发动', '放弃']);
          if (r === 'yes') {
            const slot = target.equips.defhorse ? 'defhorse' : 'offhorse';
            const c = target.equips[slot];
            target.equips[slot] = null;
            this.toDiscard([c]);
            this.afterLoseCards(target, [c]);
          }
        }
        const dealt = await this.damage({ source: p, target, amount: dmg, nature: vc.nature || 'normal', card: vc });
        if (dealt > 0 && vc._wushen) {
          this.drawCards(p, 1, '武神');
          // 武神已在转化使用时播报，这里只是同一次发动的后续效果，不再写 skill 战报
          this.log(`${this.nameOf(p)} 因【武神】摸一张牌`, 'info');
        }
        if (target.alive && p.alive && p.skills.includes('lieren') && this.ownCardsOf(target).length) {
          const win = await this.pindian(p, target, '烈刃');
          if (win) {
            const equipBefore = Object.values(target.equips).filter(Boolean);
            const handBefore = target.hand.length;
            const c = await this.pickCardFrom(target, p, { zones: ['hand', 'equip'], reason: '烈刃：获得一张牌' });
            if (c) {
              p.hand.push(c); this.afterCardGain(p, [c]); this.announceSkill(p, '烈刃', `获得一张牌`);
              if (equipBefore.indexOf(c) < 0) this.afterLoseCards(target, [c], target.hand.length === handBefore - 1);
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

    async resolveDuel(p, vc, target) {
      if (!target || !target.alive) return;
      await this.fireHook('cardTargeted', p, vc, target); // 指定/成为目标后（统一入口）
      if (vc.id !== -2 && await this.isNullified(vc, target, p)) return;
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

    async resolveDismantle(p, vc, target, gain) {
      if (!target || !target.alive) return;
      if (await this.isNullified(vc, target, p)) return;
      const equipBefore = Object.values(target.equips).filter(Boolean);
      const handBefore = target.hand.length;
      const judgeBefore = (target.judges || []).slice();
      const card = await this.pickCardFrom(target, p, { reason: gain ? '顺手牵羊：选择获得一张牌' : '过河拆桥：选择弃置一张牌' });
      if (!card) return;
      if (gain) {
        p.hand.push(card);
        this.afterCardGain(p, [card]);
        this.log(`${this.nameOf(p)} 获得 ${this.nameOf(target)} 一张牌`, 'info');
      } else {
        this.toDiscard([card]);
        this.log(`${this.nameOf(p)} 弃置 ${this.nameOf(target)} 一张牌`, 'info');
      }
      // 装备已在 pickCardFrom 内触发失去钩子，避免枭姬双触发
      if (equipBefore.indexOf(card) < 0) this.afterLoseCards(target, [card], target.hand.length === handBefore - 1, judgeBefore.indexOf(card) >= 0);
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
        if (killer.equips.weapon) { this.gainCardFromEquip(p, killer, 'weapon'); }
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
          const forcedCard = r.cardId != null ? this.findCard(killer, r.cardId) : null;
          const forcedSuit = forcedCard ? forcedCard.suit : (r.suit || 'none');
          const forcedColor = forcedCard ? (forcedCard.color || ((forcedSuit === 'heart' || forcedSuit === 'diamond') ? 'red' : 'black')) : (r.color || 'none');
          const vc2 = { id: -6, name: r.name || 'sha', type: 'basic', nature: r.nature || 'normal', suit: forcedSuit, rank: forcedCard ? forcedCard.rank : 0, color: forcedColor, cards: forcedCard ? [forcedCard] : [], skill: r.skill || null };
          vc2._wushen = !!(forcedCard && killer.skills.includes('shen_wushen') && forcedSuit === 'heart');
          this.table.push(vc2);
          await this.resolveSlash(killer, vc2, [victim]);
          this.table = this.table.filter((c) => c !== vc2);
        }
      }
      if (!used && killer.equips.weapon) {
        this.gainCardFromEquip(p, killer, 'weapon');
        this.log(`${this.nameOf(killer)} 未使用【杀】，武器交给 ${this.nameOf(p)}`, 'info');
      }
    },

    gainCardFromEquip(to, from, slot) {
      const c = from.equips[slot];
      if (!c) return;
      from.equips[slot] = null;
      to.hand.push(c);
      this.afterCardGain(to, [c]);
      this.afterLoseCards(from, [c]);
      this.emit();
    },

    // 结算顺序：官方从使用者开始按行动顺序结算（五谷/桃园/南蛮/万箭等）
    orderedAliveTargets(anchorSeat, targets) {
      const set = new Set((targets || []).map((q) => q && q.seat));
      return this.aliveOrder(anchorSeat, true).filter((q) => set.has(q.seat));
    },

    async resolveAOE(p, vc, targets, need, dmg) {
      const list = this.orderedAliveTargets(p.seat, targets);
      this.groupWaiting = list.filter((q) => q.alive).map((q) => q.seat);
      this.emit();
      try {
        for (const q of list) {
          if (!q.alive) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (await this.isNullified(vc, q, p)) { this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          const armor = q.equips.armor;
          if (armor && armor.name === 'tengjia') { this.log(`【藤甲】令 ${this.cardText(vc)} 对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (q.skills.includes('weimu') && vc.color === 'black') { this.log(`【帷幕】令 ${this.cardText(vc)} 对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          if (vc.name === 'nanman' && (q.skills.includes('juxiang') || q.skills.includes('huoshou'))) { this.log(`【${q.skills.includes('juxiang') ? '巨象' : '祸首'}】令【南蛮入侵】对 ${this.nameOf(q)} 无效`, 'info'); this.groupWaiting = this.groupWaiting.filter((x) => x !== q.seat); this.emit(); continue; }
          let ok = false;
          if (need === 'sha') ok = !!(await this.askForSha(q, { reason: `【${CARDS[vc.name].name}】：打出一张【杀】，否则受到 1 点伤害`, opponent: p.seat }));
          else ok = await this.askForShan(q, { source: p, card: vc, reason: `【${CARDS[vc.name].name}】：使用一张【闪】，否则受到 1 点伤害` });
          if (!ok) {
            let src = p;
            if (vc.name === 'nanman') { const hs = this.alivePlayers.find((x) => x.skills.includes('huoshou')); if (hs && hs.seat !== q.seat) src = hs; }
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
    installEquip(p, card) {
      const slot = card.subtype;
      if (!EQUIP_SLOT[slot]) { this.toDiscard([card]); return; }
      const old = p.equips[slot];
      if (old) {
        p.equips[slot] = null;
        if (old.name === 'diqi') { this.destroyCard(old); this.log('【地契】离开防具栏，销毁', 'info'); }
        else { this.toDiscard([old]); this.afterLoseCards(p, [old]); }
      }
      p.equips[slot] = card;
      this.log(`${this.nameOf(p)} 装备 ${this.cardText(card)}`, 'equip');
      this.emit();
    },

    selectableCards(p) {
      return [...p.hand, ...Object.values(p.equips).filter(Boolean)];
    },
    removeAnyCard(p, id) {
      const h = p.hand.find((c) => c.id === id);
      if (h) { p.hand = p.hand.filter((c) => c.id !== id); return h; }
      for (const k of Object.keys(p.equips)) {
        if (p.equips[k] && p.equips[k].id === id) { const c = p.equips[k]; p.equips[k] = null; return c; }
      }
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
      const armor = target.equips.armor;
      const armorHidden = !!(target._armorStash || (target.flags && target.flags._armorHidden));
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
        const helpers = this.alivePlayers.filter((q) => q.seat !== target.seat && q.kingdom === '魏');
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

    shanOptions(p) {
      if (p.flags && p.flags.noHand) return []; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      for (const c of p.hand) {
        if (c.name === 'shan') opts.push({ cardId: c.id, as: 'shan', skill: null });
        else if (c.name === 'sha' && (p.skills.includes('longdan') || p.skills.includes('j_longdan'))) opts.push({ cardId: c.id, as: 'shan', skill: p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan' });
        else if (c.color === 'black' && p.skills.includes('qingguo')) opts.push({ cardId: c.id, as: 'shan', skill: 'qingguo' });
        else if (this.ddzFierce && c.name === 'tao') opts.push({ cardId: c.id, as: 'shan', skill: null });
        else if (p.skills.includes('guhuo')) opts.push({ cardId: c.id, as: 'shan', skill: 'guhuo' });
      }
      return opts;
    },

    // ================= 响应：杀 =================
    async askForSha(p, ctx) {
      if (!p.alive) return null;
      // 激将：主公需要【杀】时可令蜀势力角色代打
      if (!p.flags.noSkills && p.skills.includes('jijiang') && p.role === 'lord') {
        for (const a of this.alivePlayers) {
          if (a.seat === p.seat || a.kingdom !== '蜀') continue;
          const ar = await this.ask(a, { type: 'response', player: a, need: 'sha', options: this.shaOptions(a), reason: `主公 ${this.nameOf(p)} 发动【激将】，是否替其打出【杀】？` });
          const pc = ar && ar.cardId != null ? this.findCard(a, ar.cardId) : null;
          const jijiangOk = !!(ar && ar.cardId != null && await this.commitResponse(a, ar));
          if (jijiangOk) {
            this.announceSkill(p, '激将', `，${this.nameOf(a)} 打出【杀】`);
            await this.jijiangReward(a);
            if (pc) await this.yajiaoTrigger(a, pc);
            await this.hujiaReward(a);
            return { cards: [], skill: 'jijiang' };
          }
        }
      }
      const opts = this.shaOptions(p);
      if (!opts.length) return null;
      const res = await this.ask(p, { type: 'response', player: p, need: 'sha', options: opts, reason: ctx.reason || '请打出一张【杀】', mustUse: ctx.mustUse });
      if (!res || res.cardId == null) return null;
      // 先取实际打出的牌名/属性，再 commitResponse 移牌
      const played = this.findCard(p, res.cardId);
      if (res.skill === 'guhuo') {
        const ok = await this.guhuoResponse(p, res, 'sha');
        return ok ? { cards: [res.cardId], skill: 'guhuo', name: 'sha', nature: 'normal', suit: played && played.suit, color: played && played.color } : null;
      }
      const asName = res.as || (played && played.name) || 'sha';
      const nature = asName === 'huosha' ? 'fire' : (asName === 'leisha' ? 'thunder' : 'normal');
      const fromHand = !!(played && p.hand.some((c) => c.id === played.id));
      const ok = await this.commitResponse(p, res);
      if (ok) await this.jijiangReward(p);
      if (ok && fromHand) await this.yajiaoTrigger(p, played);
      if (ok) await this.hujiaReward(p);
      if (ok && res.skill && /longdan/.test(res.skill) && ctx.opponent != null) await this.chongzhenGain(p, this.players[ctx.opponent]);
      return ok ? { cards: [res.cardId], skill: res.skill, name: asName, nature, suit: played && played.suit, color: played && played.color } : null;
    },

    shaOptions(p) {
      if (p.flags && p.flags.noHand) return []; // 义绝（黑）：不能使用或打出手牌
      const opts = [];
      // 筹伐（司马昭）：与展示牌类型不同的手牌视为【杀】
      if (p.marks && p.marks.choufaType) {
        for (const c of p.hand) {
          const tp = (CARDS[c.name] || {}).type;
          if (tp && tp !== p.marks.choufaType) opts.push({ cardId: c.id, as: 'sha', skill: 'j_choufa' });
        }
      }
      const all = [...p.hand, ...Object.values(p.equips).filter(Boolean)];
      for (const c of all) {
        if (['sha', 'huosha', 'leisha'].includes(c.name)) opts.push({ cardId: c.id, as: c.name, skill: null });
        else if (c.name === 'shan' && (p.skills.includes('longdan') || p.skills.includes('j_longdan'))) opts.push({ cardId: c.id, as: 'sha', skill: p.skills.includes('j_longdan') ? 'j_longdan' : 'longdan' });
        else if (c.color === 'red' && (p.skills.includes('wusheng') || p.skills.includes('j_wusheng'))) opts.push({ cardId: c.id, as: 'sha', skill: p.skills.includes('j_wusheng') ? 'j_wusheng' : 'wusheng' });
        else if (this.ddzFierce && c.name === 'tao') opts.push({ cardId: c.id, as: 'sha', skill: null });
        else if (p.skills.includes('guhuo')) opts.push({ cardId: c.id, as: 'sha', skill: 'guhuo' });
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
      if (asName === 'sha' || ['sha', 'huosha', 'leisha'].includes(c.name)) p.slashCount = (p.slashCount || 0) + 1;
      this.log(`${this.nameOf(p)} 打出 ${used.map((x) => this.cardText(x)).join(' + ')}${res.skill && D.sourceName(res.skill) ? '（' + D.sourceName(res.skill) + '）' : ''}`, 'respond');
      // 统一入口：打出牌（响应杀/闪/桃/酒、借刀/决斗/南蛮等）
      await this.fireHook('cardPlayed', p, { name: asName, card: c, cards: used.slice(), skill: res.skill || null, virtual: !!res.skill, suit: c.suit, color: c.color });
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
        if (q.seat === p.seat) continue;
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
      this.pushRespondEvent(p, need, 'guhuo');
      this.emit();
      await this.fireHook('cardPlayed', p, { name: dn, card: phys, skill: 'guhuo', virtual: true, suit: phys.suit, color: phys.color });
      return true;
    },

    async askForNamedCard(p, need, reason) {
      const opts = need === 'shan' ? this.shanOptions(p) : this.shaOptions(p);
      if (!opts.length) return null;
      const res = await this.ask(p, { type: 'response', player: p, need, options: opts, reason });
      if (!res || res.cardId == null) return null;
      const ok = await this.commitResponse(p, res);
      return ok ? res : null;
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
        if (c.name === 'tao') opts.push({ cardId: c.id, as: 'tao', skill: null });
        // 酒当桃是濒死时的基本规则，不是技能转化；只有界赵云的龙胆才是技能（否则不写技能战报）
        else if (c.name === 'jiu' && (healer.seat === dying.seat || healer.skills.includes('j_longdan'))) opts.push({ cardId: c.id, as: 'tao', skill: healer.skills.includes('j_longdan') ? 'j_longdan' : null });
        else if (healer.skills.includes('jijiu') && c.color === 'red' && healer.seat !== this.currentSeat) opts.push({ cardId: c.id, as: 'tao', skill: 'jijiu' });
      }
      if (!opts.length) return null;
      const res = await this.ask(healer, { type: 'response', player: healer, need: 'tao', options: opts, reason: `${this.nameOf(dying)} 濒死，是否使用【桃】？`, dyingSeat: dying.seat });
      if (!res || res.cardId == null) return null;
      const played = this.findCard(healer, res.cardId);
      const fromHand = !!(played && healer.hand.some((c) => c.id === played.id));
      // 救人语音统一由 rescue save 事件播（带 card/skill），commitResponse 不再推 respond，避免叠音
      res.suppressRespondVoice = true;
      const ok = await this.commitResponse(healer, res);
      if (ok && fromHand) await this.yajiaoTrigger(healer, played);
      return ok ? { cardId: res.cardId, usedName: played ? played.name : null, skill: res.skill || null } : null;
    },

    // 涯角（赵云 Po）：回合外使用/打出手牌时，展示牌堆顶并比对类型
    async yajiaoTrigger(p, card) {
      if (!p || !p.alive || !p.skills || !p.skills.includes('j_yajiao')) return;
      if (this.currentSeat === p.seat) return; // 仅回合外
      if (!card) return;
      const r = await this.askOption(p, '【涯角】：是否展示牌堆顶一张牌？', ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return;
      if (this.deck.length === 0) this.reshuffle();
      const top = this.deck.pop();
      if (!top) return;
      this.announceSkill(p, '涯角', `展示牌堆顶 ${this.cardText(top)}`);
      this.emit();
      const t1 = (CARDS[card.name] || {}).type;
      const t2 = (CARDS[top.name] || {}).type;
      if (t1 && t1 === t2) {
        const cands = this.alivePlayers.map((q) => q.seat);
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '涯角：选择获得展示牌的角色', candidates: cands, min: 1, max: 1 });
        const t = ts && this.players[ts[0]];
        if (t && t.alive) {
          t.hand.push(top);
          this.afterCardGain(t, [top]);
          this.log(`${this.nameOf(t)} 获得【涯角】展示的 ${this.cardText(top)}`, 'skill');
        } else this.deck.push(top);
      } else {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && this.allCardsOf(q).length && this.inAttackRange(q, p)).map((q) => q.seat);
        if (!cands.length) { this.deck.push(top); return; }
        const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '涯角：选择攻击范围内包含你的角色', candidates: cands, min: 1, max: 1 });
        const q = ts && this.players[ts[0]];
        if (q && q.alive) {
          const equipBefore = Object.values(q.equips).filter(Boolean);
          const handBefore = q.hand.length;
          const judgeBefore = (q.judges || []).slice();
          const c = await this.pickCardFrom(q, p, { zones: ['hand', 'equip', 'judge'], reason: '涯角：弃置其一张牌' });
          if (c) { this.toDiscard([c]); if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(q, [c], q.hand.length === handBefore - 1, judgeBefore.indexOf(c) >= 0); this.announceSkill(p, '涯角', `弃置 ${this.nameOf(q)} 的 ${this.cardText(c)}`); }
        }
        this.deck.push(top);
      }
      this.emit();
    },

    // ================= 小工具 =================
    async askOption(p, reason, ids, labels) {
      return this.ask(p, {
        type: 'chooseOption', player: p, reason,
        options: ids.map((id, i) => ({ id, label: labels ? labels[i] : id })),
      });
    },
  });

  function q_find(q, id) { return q.hand.find((c) => c.id === id); }

  global.SGS.CONVERSIONS = CONVERSIONS;
})(typeof window !== 'undefined' ? window : globalThis);
