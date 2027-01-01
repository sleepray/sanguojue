/* 三国杀 · 单机版 — 规则引擎核心
 * 异步状态机：引擎在每个需要决策的点 await agent.decide(request)。
 * 人类 agent 由 UI 解析；AI agent 即时返回。
 */
(function (global) {
  'use strict';
  const D = global.SGS_DATA;
  const { CARDS, DECK_SPEC, GENERALS, SUITS, DUEL_POOL, NEW_DUEL_GENERALS, NEW_DUEL_BASE_NAMES } = D;

  // 桌面上每张牌是谁用的（只给界面标名字）。放在对局对象外面：不进存档，也不影响规则和推演副本
  const TABLE_SEAT = new WeakMap();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function mulberry32(a) {
    function rng() {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    // 存档需要把随机数生成器的当前位置一起序列化，读档后才能延续同一随机序列
    rng.getState = function () { return a | 0; };
    rng.setState = function (v) { a = v | 0; };
    return rng;
  }

  const MODES = {
    '8p': { roles: ['lord', 'loyalist', 'loyalist', 'rebel', 'rebel', 'rebel', 'rebel', 'renegade'], name: '八人身份局' },
    '5p': { roles: ['lord', 'loyalist', 'rebel', 'rebel', 'renegade'], name: '五人身份局' },
    '1v1': { roles: ['loyalist', 'rebel'], name: '单挑', duel: true },
    '2v2': { roles: ['team0', 'team1', 'team0', 'team1'], name: '2v2', team: true },
    '3v3': { roles: ['team0', 'team1', 'team0', 'team1', 'team0', 'team1'], name: '3v3', team: true },
    'ddz': { roles: ['landlord', 'farmer', 'farmer'], name: '斗地主', ddz: true },
  };

  // 武将强弱：id → [当反贼, 当主忠]，每 1 点约 3 个百分点胜率；由 tools/general_power.js 生成。
  // 只影响电脑选将的加权随机，每个候选仍都有机会。
  const GENERAL_POWER = {
    1: [-1, -1], 2: [-1, 0], 3: [-2, -2], 4: [-1, -2], 5: [0, 0], 6: [0, 0], 7: [-1, -1], 8: [-2, 0],
    9: [-4, -2], 10: [0, 0], 11: [-4, -4], 12: [-1, -1], 13: [-2, -2], 14: [-4, -3], 15: [1, 2], 16: [-1, -2],
    17: [0, 2], 18: [5, 4], 19: [-2, -3], 20: [0, 0], 21: [1, 0], 22: [2, 2], 23: [-1, 0], 24: [5, 4],
    25: [0, -1], 26: [-1, 0], 27: [-1, -1], 28: [-2, -1], 29: [-2, -1], 30: [-3, -4], 31: [0, -1], 32: [1, 0],
    33: [-3, -3], 34: [-1, -1], 35: [-1, -1], 36: [0, -2], 37: [-1, -2], 38: [-2, -2], 39: [0, 0], 40: [-3, -3],
    41: [-2, -4], 42: [1, 3], 43: [-3, -4], 44: [1, 0], 45: [-2, -4], 46: [0, 1], 47: [-1, 1], 48: [1, 0],
    49: [3, -1], 50: [0, 0], 51: [3, 2], 52: [0, 1], 53: [-1, 2], 54: [4, 7], 55: [1, 1], 56: [-2, -3],
    57: [-2, -2], 61: [3, 2], 108: [0, 0], 299: [-1, -1], 300: [2, 2], 301: [1, 2], 302: [-2, -1], 303: [2, 2],
    304: [-1, 0], 305: [-3, -3], 306: [0, 0], 307: [-3, -3], 308: [0, 0], 309: [2, 2], 310: [0, -1], 311: [3, 7],
    312: [1, 1], 313: [2, 1], 314: [3, 2], 315: [0, 3], 316: [1, 0], 318: [1, 1], 319: [4, 3], 320: [1, 2],
    440: [-2, -2], 441: [-2, -2], 442: [3, 3], 443: [2, 3], 444: [2, 1], 445: [6, 4], 446: [6, 4],
  };

  class Game {
    constructor(opts = {}) {
      this.mode = opts.mode || '8p';
      this.duelPool = opts.duelPool || 'classic';
      this.dualMode = !!opts.dual && this.mode !== 'ddz';
      this.dualGod = !!opts.dualGod;
      this.cardPack = opts.cardPack || 'full';
      this.paceFactor = opts.paceFactor == null ? 0 : Number(opts.paceFactor);
      this.mulliganEnabled = opts.mulligan !== false;
      this.packs = opts.packs || ['标准', '风', '火', '林', '山'];
      // 变体扩展包默认关闭：只有 packs 显式含 'extras' 或 opts.extras===true 时才进入将池
      this.extrasEnabled = opts.extras != null ? !!opts.extras : (this.packs || []).includes('extras');
      this.seed = opts.seed == null ? (Date.now() & 0x7fffffff) : opts.seed;
      this.rng = mulberry32(this.seed);
      this.onUpdate = opts.onUpdate || (() => {});
      this.onSnapshot = opts.onSnapshot || null;
      this.started = false;
      this.ddzMultiplier = 1;
      this.agents = opts.agents || [];
      this.humanSeat = opts.humanSeat == null ? 0 : opts.humanSeat;
      // 复核14：跨局主公历史，用于候选轮换和未上场补偿；不传则等价于空历史。
      this.lordHistory = Array.isArray(opts.lordHistory) ? opts.lordHistory : [];
      this.trackLordHistory = opts.trackLordHistory !== false;
      this.onLordPicked = typeof opts.onLordPicked === 'function' ? opts.onLordPicked : null;
      this.players = [];
      this.deck = [];
      this.discardPile = [];
      this.table = [];
      this.logs = [];
      this.turnCount = 0;
      this.currentSeat = 0;
      this.phase = 'init';
      this.over = false;
      this.winner = null;
      this.winText = '';
      this.pendingRequest = null;
      this.lordGeneral = null; // 主公已选武将（身份局，公开信息，供 UI 显示）
      // 构造函数里就要按模式给出身份局标记：菜单 previewLordSubPer() 在 setup 之前调用。
      this._isIdentityDraft = this.mode === '5p' || this.mode === '8p';
      this._draftPer = 5;          // 其他角色候选数（复核10 U1 公式）
      this._draftSubPer = 0;       // 双将主公第二步候选数
      this._lordCandidatesFixed = 0;
      // 身份局官方顺序选将（复核10 U1）：主公选完（双将两歩）后才给其他人发候选。
      this._draftActive = false;
      this._draftPhase = '';       // 'lord' | 'others'
      this._draftStep = '';        // 主公：'main' | 'sub'
      this._draftUnique = [];      // 本局去重后的完整将池（洗牌后，selection 顺序固定）
      this._draftPool = [];        // 未发放/已混回的公共池
      this._draftTaken = new Set();// 已被选走的人物名
      this._draftOrder = [];       // 发候选的座位顺序（主公下家起）
      this._draftIndex = 0;        // 下一个要选将的 order 下标
      this._draftLordMain = null;  // 主公已选主将（第二步用）
      this.recent = []; // 最近事件（UI 动画用）
      this.groupWaiting = [];
      this.paused = false;
      this._pauseWaiters = [];
      this.cardSeq = 0;
      this.ddzScene = opts.ddzScene || 'advanced'; // 基础场/高级场/练兵场
      this.ddzMaxMultiple = opts.ddzMaxMultiple || ((D.DDZ_SCENES || {})[this.ddzScene] || {}).maxMultiple || (D.DDZ_MAX_MULTIPLE || 4);
      this.ddzFierceAnnounced = false;
      this.stats = { damage: {}, kills: {} };
    }

    // ---------------- 基础工具 ----------------
    get modeDef() { return MODES[this.mode]; }
    rand(n) { return Math.floor(this.rng() * n); }
    pick(arr) { return arr[this.rand(arr.length)]; }
    shuffle(arr) { for (let i = arr.length - 1; i > 0; i--) { const j = this.rand(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; }
    player(seat) { return this.players[seat]; }
    get alivePlayers() { return this.players.filter((p) => p.alive); }
    get lord() { return this.players.find((p) => p.role === 'lord'); }
    get teamMode() { return !!(this.modeDef && this.modeDef.team); }
    get ddzMode() { return !!(this.modeDef && this.modeDef.ddz); }
    // 斗地主“轮”：每名角色各行动一次为一轮
    get ddzRound() { return Math.ceil((this.turnCount || 1) / Math.max(1, this.players.length || 1)); }
    // 第 11 轮起进入鏖战（list7: fierceTurnCount=11）
    get ddzFierce() { return this.ddzMode && this.ddzRound >= 11; }
    // ---------------- 变体扩展包门控 ----------------
    // 默认关闭；main/ui 可通过 packs:['...','extras'] 或 opts.extras / setExtras(true) 开启。
    // setExtras 必须在 start()（setup 构建选将池）之前调用。
    extrasOn() { return !!this.extrasEnabled; }
    setExtras(on) { this.extrasEnabled = !!on; return this.extrasEnabled; }
    // 当前可用武将池：未启用 extras 时彻底排除 pack==='extras' 的 30 名变体将
    availableGenerals() { return GENERALS.filter((g) => this.extrasEnabled || g.pack !== 'extras'); }
    // 斗地主农民可互看手牌（引擎层判定；UI/AI 接入另做）
    canSeeHand(observer, target) {
      if (!this.ddzMode || !observer || !target) return false;
      if (observer.seat === target.seat) return true;
      return observer.role === 'farmer' && target.role === 'farmer';
    }
    teamName(r) { return r === 'team0' ? '蓝队' : r === 'team1' ? '红队' : this.roleName(r); }
    aliveOrder(startSeat, includeStart = false) {
      const n = this.players.length;
      const out = [];
      // 走完整一圈即可；i<=n 会把起点重复一次（例如 2,3,4,0,1,2）
      for (let i = includeStart ? 0 : 1; i < n; i++) {
        const p = this.players[(startSeat + i) % n];
        if (p && p.alive) out.push(p);
      }
      return out;
    }
    nextAliveSeat(seat) {
      const n = this.players.length;
      for (let i = 1; i <= n; i++) {
        const s = (seat + i) % n;
        if (this.players[s].alive) return s;
      }
      return seat;
    }
    // 复核14：2v2/3v3 先随机队，再在队内随机一名先手；全座位等概率。
    teamStartSeat() {
      return this.rand(this.players.length);
    }
    log(text, type = 'info') {
      const entry = { text, type, turn: this.turnCount, time: Date.now() };
      this.logs.push(entry);
      if (this.logs.length > 400) this.logs.shift();
      return entry;
    }
    /* 技能播报统一入口（1.1.0 复核4）。
     * 所有技能发动——转化使用（useVirtualCard）、无懈（isNullified）、
     * 打出/响应（commitResponse，含求桃的急救/龙胆）、主动技能（useSkillAction）
     * 以及被动触发——都只在这里写一条 `X 发动【技能名】` 的 `skill` 战报。
     * UI 只认这种战报播技能语音和技能横幅，所以：
     *   1. 同一次发动只能调用一次（调用点负责，不做全局去重，洛神等可多次发动）；
     *   2. skill 可传技能 id，也可传中文名；传中文名时按 p.skills 解析本人真正持有的 id，
     *      同名技能（wusheng / j_wusheng 等）因此保留主将版本（p.skills 去重保证）；
     *   3. extra 原样拼在 `】` 后，用来保留原有补充说明（以「，」「：」开头）。
     */
    announceSkill(p, skill, extra) {
      if (!p || skill == null || skill === '') return null;
      const raw = String(skill);
      const own = (p.skills || []).slice();
      let id = null;
      if (own.indexOf(raw) >= 0) id = raw;                        // 直接传了本人持有的 id
      else {
        const byName = own.find((s) => D.SKILLS[s] && D.SKILLS[s].name === raw);
        if (byName) id = byName;                                  // 传中文名：取本人持有的版本
        else if (D.SKILLS[raw]) id = raw;                         // 技能表 id，本人未持有（化身/临时技能）
        else if (D.CARDS[raw]) id = raw;                          // 装备转化的“技能”名（丈八蛇矛、地契）
        else {
          const any = Object.keys(D.SKILLS).find((k) => D.SKILLS[k].name === raw);
          if (any) id = any;
        }
      }
      const name = (id && D.SKILLS[id] && D.SKILLS[id].name)
        || (id && D.CARDS[id] && D.CARDS[id].name)
        || raw;
      const tail = extra == null ? '' : String(extra);
      return this.log(`${this.nameOf(p)} 发动【${name}】${tail}`, 'skill');
    }
    // 把使用中的牌放到桌面，并记下使用者（借刀杀人等场合，使用者不是当前回合角色）
    putTable(card, player) {
      if (player) TABLE_SEAT.set(card, player.seat);
      this.table.push(card);
    }
    tableSeatOf(card) { return TABLE_SEAT.get(card); }
    emit() { try { this.onUpdate(this); } catch (e) { console.error(e); } }
    setPaused(v) {
      this.paused = !!v;
      if (!this.paused && this._pauseWaiters) {
        const ws = this._pauseWaiters.slice();
        this._pauseWaiters = [];
        ws.forEach((r) => { try { r(); } catch (e) { /* ignore */ } });
      }
    }
    async waitIfPaused() {
      while (this.paused) await new Promise((r) => this._pauseWaiters.push(r));
    }
    async pause(ms) {
      await this.waitIfPaused();
      const t = Math.round(ms * (this.paceFactor || 0));
      if (t > 0) await sleep(t);
      await this.waitIfPaused();
    }

    // ---------------- 设置 ----------------
    // 选将池构建：setup 与菜单预览共用，避免两处口径漂移。
    // 独立将池（1v1/3v3）不包含「神」与变体同名武将：
    // 经典/新1V1/33 都按“基础武将”组池，否则同名的神·周瑜/界·周瑜会混进经典池。
    draftPool() {
      const enabled = new Set(this.packs);
      let pool = this.availableGenerals().filter((g) => enabled.has(g.pack));
      const baseOnly = (g) => g.pack !== '神' && !g.variant;
      if (this.mode === '1v1') {
        if (this.duelPool === 'new1v1') {
          // New1V1 独立将池：7 名晋将 + 39 名项目可用基础将（46/50，技能近似）
          const base = (GENERALS || []).filter((g) => (NEW_DUEL_BASE_NAMES || []).includes(g.name) && baseOnly(g));
          pool = (NEW_DUEL_GENERALS || []).concat(base);
        } else {
          // 原版 1v1 为独立将池（全部免费），不受武将包勾选影响
          pool = this.availableGenerals().filter((g) => g.pack !== '神');
          if (this.duelPool === 'classic') {
            const classic = pool.filter((g) => DUEL_POOL.indexOf(g.name) >= 0 && baseOnly(g));
            if (classic.length >= 8) pool = classic; // 2 人 × 4 候选
          }
        }
      } else if (this.mode === '3v3') {
        // 原版欢乐33为独立将池，不受武将包勾选影响（排除神将）
        pool = this.availableGenerals().filter((g) => g.pack !== '神');
      }
      return this.dualFilterPool(pool);
    }

    // 身份局主公候选：全部主公技武将 + 恰好 2 名随机非主公武将（按人物去重）。
    // 返回候选数量口径与 setup 一致；菜单预览只关心数量，不消耗随机数。
    draftLordInfo(pool) {
      const unique = this.dedupeByPerson(Array.isArray(pool) ? pool : []);
      const lordBase = unique.filter((g) => this.hasLordSkill(g));
      const nonLord = unique.filter((g) => !this.hasLordSkill(g));
      return { unique: unique, lordBase: lordBase, nonLord: nonLord, extraCount: Math.min(2, nonLord.length) };
    }
    draftLordCandidateCount(pool) {
      const info = this.draftLordInfo(pool);
      return Math.min(info.unique.length, info.lordBase.length + info.extraCount);
    }

    // 候选数：牌池不足时自动降档，保证「所有人当前候选并集 ≤ 牌池」，互不重复。
    // 双将所有模式统一 5 选 2（用户 2026-12-01 决定，撤回 5p/8p 的 6 选 2）。
    // 身份局（复核10 U1，官方顺序）：主公先选完（双将 2 张、单将 1 张），未选中的主公候选
    // 全部混回公共池，再按座位顺序给 n-1 名其他角色连续发候选。因此
    //   其他角色 per = max(1, min(5, floor((去重将池 - 主公选走张数) / (n-1))))
    // 双将主公第二步的候选数单独按
    //   subPer = max(1, min(5, floor((去重将池 - 1) / n)))   （-1 = 已选主将，n = 其他角色数+1）
    draftPerFor(pool) {
      const isArray = Array.isArray(pool);
      const unique = isArray ? this.dedupeByPerson(pool) : null;
      const size = isArray ? unique.length : Math.max(0, Number(pool) || 0);
      const def = this.modeDef;
      const n = def.roles.length;
      const identity = this.mode === '5p' || this.mode === '8p';
      let per = Math.min(5, Math.max(1, Math.floor(size / n)));
      if (this.mode === '1v1' && !this.dualMode) per = Math.min(4, per);
      if (def.team) per = 3;
      if (def.ddz) per = 3;
      // 双将默认 5；独立将池只有标准包时 3v3（25/6）也必须降档，避免后置座位没有候选。
      if (this.dualMode) per = Math.min(5, Math.max(1, Math.floor(size / n)));
      if (identity) {
        const lordPicked = this.dualMode ? 2 : 1;
        per = Math.floor((size - lordPicked) / Math.max(1, n - 1));
      }
      return Math.max(1, Math.min(5, per));
    }

    // 双将主公第二步（副将）候选数，见上方公式；单将身份局没有第二步，返回 0。
    draftLordSubPer(pool) {
      if (!this._isIdentityDraft || !this.dualMode) return 0;
      const isArray = Array.isArray(pool);
      const size = isArray ? this.dedupeByPerson(pool).length : Math.max(0, Number(pool) || 0);
      const n = this.modeDef ? this.modeDef.roles.length : 8;
      return Math.max(1, Math.min(5, Math.floor((size - 1) / Math.max(1, n))));
    }

    // 菜单预览：不启动牌局，只按当前设置算实际候选数（其他角色张数）。
    previewDraftPer() {
      return this.draftPerFor(this.draftPool());
    }
    previewLordSubPer() {
      return this.draftLordSubPer(this.draftPool());
    }

    setup() {
      const def = this.modeDef;
      const n = def.roles.length;
      const roles = this.mode === 'ddz' ? ['farmer', 'farmer', 'farmer'] : ((this.mode === '1v1' || def.team) ? def.roles.slice() : this.shuffle(def.roles.slice()));
      // 武将池：先按人物去重，再按「互不重复」的连续切片发放（同一人物不会同时出现在两份候选里）。
      this._isIdentityDraft = this.mode === '5p' || this.mode === '8p';
      const unique = this.dedupeByPerson(this.shuffle(this.draftPool()));
      this._draftUnique = unique.slice();
      const per = this.draftPerFor(unique);
      this._draftPer = per;
      this._draftSubPer = this.draftLordSubPer(unique);
      this._lordCandidatesFixed = 0;
      this._draftActive = false;
      this._draftPhase = '';
      this._draftStep = '';
      this._draftPool = [];
      this._draftTaken = new Set();
      this._draftOrder = [];
      this._draftIndex = 0;
      this._draftLordMain = null;
      let candidates = [];
      if (this._isIdentityDraft) {
        // 原版身份局：主公候选 = 全部已启用主公技武将 + 恰好 2 名随机非主公武将（按人物去重）。
        const info = this.draftLordInfo(unique);
        const nonLord = info.nonLord.slice();
        // 优先让还没当过主公的非主公进候选；全部上过一轮后再回到全池随机。
        const seenLords = new Set(this.lordHistory || []);
        const freshNonLord = nonLord.filter((g) => !seenLords.has(g.name));
        const extraPool = freshNonLord.length ? freshNonLord : nonLord;
        const extra = [];
        while (extra.length < 2 && extraPool.length) {
          const idx = this.rand(extraPool.length);
          extra.push(extraPool.splice(idx, 1)[0]);
        }
        const lordCandidates = this.dedupeByPerson(info.lordBase.concat(extra));
        // 固定段 = 去重后仍带主公技的武将数（去重可能少掉同人物的另一个版本）
        this._lordCandidatesFixed = lordCandidates.filter((g) => this.hasLordSkill(g)).length;
        // 官方顺序（复核10 U1）：主公整份候选先扣掉，其他角色此刻一张都不发；
        // 主公两步选完、未选中的候选混回公共池后再按座位顺序连续发。
        const lordPersons = new Set(lordCandidates.map((g) => this.dualBaseName(g)));
        const rest = unique.filter((g) => !lordPersons.has(this.dualBaseName(g)));
        const lordSeat = roles.indexOf('lord');
        this._draftPool = rest.slice();
        for (let seat = 0; seat < n; seat++) {
          candidates[seat] = seat === lordSeat ? lordCandidates.slice() : [];
        }
        // 对照组（仅 tools/audit_dual.js 使用）：重放复核7 Z1 旧算法
        // 「主公候选不混回，setup 时就把剩余池按旧公式切给其他人」，用于证明新张数断言会报错。
        if (this._draftLegacyAllocation) {
          const legacyPer = Math.min(5, Math.max(1, Math.floor((unique.length - lordCandidates.length) / n)));
          let k = 0;
          for (let seat = 0; seat < n; seat++) {
            if (seat === lordSeat) continue;
            const slice = rest.slice(k * legacyPer, (k + 1) * legacyPer);
            candidates[seat] = this.fillCandidates(slice, rest, legacyPer);
            k++;
          }
        }
      } else {
        for (let i = 0; i < n; i++) candidates.push(unique.slice(i * per, (i + 1) * per));
      }
      // 双将降档到 2 张时，两名候选可能恰好是禁配对（标准包 8p 约 12%）。
      // 新流程在发牌阶段 dealIdentityCandidates() 里修；这里只处理非身份局 / 对照组。
      if (this.dualMode && per >= 2 && (!this._isIdentityDraft || this._draftLegacyAllocation)) {
        const hasPair = (list) => {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              if (!this.dualForbidden(list[i], list[j])) return true;
            }
          }
          return false;
        };
        const assigned = new Set();
        for (const list of candidates) for (const g of (list || [])) assigned.add(this.dualBaseName(g));
        const unused = unique.filter((g) => !assigned.has(this.dualBaseName(g)));
        for (let seat = 0; seat < n; seat++) {
          if (seat === roles.indexOf('lord')) continue;
          const list = candidates[seat] || [];
          if (list.length < 2 || hasPair(list)) continue;
          let fixed = false;
          for (let ui = 0; ui < unused.length && !fixed; ui++) {
            const x = unused[ui];
            for (let ci = 0; ci < list.length && !fixed; ci++) {
              const trial = list.slice();
              trial[ci] = x;
              if (!hasPair(trial)) continue;
              const oldName = this.dualBaseName(list[ci]);
              assigned.delete(oldName);
              assigned.add(this.dualBaseName(x));
              unused.splice(ui, 1);
              unused.push(list[ci]);
              list[ci] = x;
              fixed = true;
            }
          }
        }
      }
      this.players = [];
      for (let seat = 0; seat < n; seat++) {
        this.players.push({
          seat,
          name: seat === this.humanSeat ? '你' : `玩家${seat + 1}`,
          role: roles[seat],
          isHuman: seat === this.humanSeat,
          candidates: candidates[seat],
          lordCandidatesFixed: 0,
          lordPool: false,
          general: null,
          kingdom: '',
          gender: 'male',
          hp: 4,
          maxHp: 4,
          alive: true,
          hand: [],
          equips: { weapon: null, armor: null, offhorse: null, defhorse: null },
          judges: [],
          flags: {},
          used: {},
          once: {},
          chained: false,
          flipped: false,
          marks: {},
          revealed: false,
          givenRende: 0,
          slashCount: 0,
        });
      }
      const lordP = this.players.find((p) => p.role === 'lord');
      this.lordSeat = lordP ? lordP.seat : -1;
      this.lordGeneral = null;
      if (this._isIdentityDraft && lordP) {
        lordP.lordCandidatesFixed = this._lordCandidatesFixed;
        lordP.lordPool = true;
      }
      this.currentSeat = this.lordSeat;
    }

    // ---------------- 身份局官方顺序选将（复核10 U1） ----------------
    generalById(id) {
      if (id == null) return null;
      for (const arr of [GENERALS, NEW_DUEL_GENERALS || []]) {
        const hit = (arr || []).find((g) => g && g.id === id);
        if (hit) return hit;
      }
      return null;
    }

    // 选将阶段存档：主公开选前后、每个角色选完后各落一次，断电/刷新可续。
    _draftSave() {
      if (typeof this.onSnapshot !== 'function') return;
      try { this.onSnapshot(this.snapshot()); } catch (e) { console.error('[SGS] 存档失败', e); /* 选将存档失败不影响对局 */ }
    }

    // 非主公人类在主公选完前显示选将页等待态（沿用现有选将页组件）。
    draftWaiting() {
      if (!this._isIdentityDraft || !this._draftActive || this._draftPhase !== 'lord') return false;
      const me = (this.players || [])[this.humanSeat];
      const lord = (this.players || []).find((p) => p.role === 'lord');
      if (!me || !lord || me === lord || !lord.alive) return false;
      return !lord.general || (this.dualMode && !lord.secondGeneral);
    }

    // 主公不要的候选混回公共池（按人物去重），之后其他人/第二步都可能再抽到。
    // 混回位置随机（而不是一律追加到池尾），否则按顺序切片发牌时这些牌永远排在最后，
    // 看起来像「没有混回」。
    returnToDraftPool(list) {
      if (!this._draftPool) this._draftPool = [];
      const seen = new Set(this._draftPool.map((g) => this.dualBaseName(g)));
      for (const g of (list || [])) {
        if (!g) continue;
        const k = this.dualBaseName(g);
        if (seen.has(k)) continue;
        seen.add(k);
        const at = this._draftPool.length ? this.rand(this._draftPool.length + 1) : 0;
        this._draftPool.splice(at, 0, g);
      }
    }
    removeFromDraftPool(person) {
      if (!person || !this._draftPool) return;
      this._draftPool = this._draftPool.filter((g) => this.dualBaseName(g) !== person);
    }
    markDraftTaken(p) {
      if (!p) return;
      if (!this._draftTaken) this._draftTaken = new Set();
      for (const g of [p.general, p.secondGeneral]) if (g) this._draftTaken.add(this.dualBaseName(g));
    }

    // ---------------- 双将公共 ----------------
    // 人物名：不同版本（标准 / 界 / SP / 谋 / 神）算同一人物，如「神·关羽」=「关羽」。
    dualBaseName(g) {
      if (!g) return '';
      return String(g.name || '').replace(/^(界|神|SP|谋)[·.]?/, '');
    }

    // 同一人物在整局只能出现一次：候选列表内按人物去重，保留首个版本。
    dedupeByPerson(list) {
      const seen = new Set(), out = [];
      for (const g of (list || [])) {
        if (!g) continue;
        const k = this.dualBaseName(g);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(g);
      }
      return out;
    }

    // 候选分档：先按人物去重，数量不足 per 时从整池顺序补足（补位也保持列表内人物唯一）
    fillCandidates(slice, source, per) {
      const list = this.dedupeByPerson(slice);
      if (per <= 0 || list.length >= per) return list;
      const seen = new Set(list.map((g) => this.dualBaseName(g)));
      for (const g of (source || [])) {
        if (list.length >= per) break;
        const k = this.dualBaseName(g);
        if (seen.has(k)) continue;
        seen.add(k);
        list.push(g);
      }
      return list;
    }

    // 本局已被其他玩家选走的人物名集合
    takenPersons(exceptPlayer) {
      const set = new Set();
      for (const p of (this.players || [])) {
        if (!p || p === exceptPlayer) continue;
        for (const g of [p.general, p.secondGeneral]) if (g) set.add(this.dualBaseName(g));
      }
      return set;
    }

    // 某武将的人物是否已被其他玩家选走（供选将界面置灰 / 点击拦截）
    personTakenByOther(g, self) {
      if (!g) return false;
      return this.takenPersons(self).has(this.dualBaseName(g));
    }

    dualForbidden(a, b) {
      if (!a || !b) return false;
      const A = this.dualBaseName(a), B = this.dualBaseName(b);
      if (A === B) return true;
      if (this.dualMode && (this.mode === '1v1' || this.mode === '2v2' || this.mode === '3v3')) {
        const extra = (D.DUAL_BAN && D.DUAL_BAN.modeForbidden) || [];
        if (extra.some(([x, y]) => (x === A && y === B) || (x === B && y === A))) return true;
      }
      const list = (D.DUAL_BAN && D.DUAL_BAN.forbidden) || [];
      return list.some(([x, y]) => (x === A && y === B) || (x === B && y === A));
    }

    dualFilterPool(pool) {
      if (!this.dualMode) return pool;
      const ban = (D.DUAL_BAN && D.DUAL_BAN.singles) || [];
      const modeBan = (this.mode === '1v1' || this.mode === '2v2' || this.mode === '3v3')
        ? ((D.DUAL_BAN && D.DUAL_BAN.modeSingles) || []) : [];
      const identity = this.mode === '5p' || this.mode === '8p';
      const gods = (D.DUAL_GOD_FORBIDDEN || []);
      return pool.filter((g) => {
        if (!g) return false;
        const label = D.generalLabel ? D.generalLabel(g) : g.name;
        const names = [g.name, label, this.dualBaseName(g)];
        // 禁表历史写法不带「·」（如「界华雄」），显示名可能带「·」（界·华雄），两种都算命中
        const norm = (n) => String(n || '').replace(/·/g, '');
        if (names.some((n) => ban.indexOf(n) >= 0 || modeBan.indexOf(n) >= 0 ||
          ban.indexOf(norm(n)) >= 0 || modeBan.indexOf(norm(n)) >= 0)) return false;
        if (g.pack === '神') {
          if (!identity || !this.dualGod) return false;
          if (gods.indexOf(g.name) >= 0 || gods.indexOf('神' + g.name) >= 0 || gods.indexOf('神·' + g.name) >= 0) return false;
        }
        return true;
      });
    }

    skName(id) { return (D.SKILLS && D.SKILLS[id] && D.SKILLS[id].name) || id; }

    mergeSecondGeneral(p, g2) {
      if (!p || !g2) return;
      p.secondGeneral = g2;
      const has = new Set((p.skills || []).map((id) => this.skName(id)));
      const inactive = p.dualInactiveSkills || (p.dualInactiveSkills = []);
      for (const id of (g2.skills || [])) {
        const meta = D.SKILLS && D.SKILLS[id];
        if (meta && meta.lord) { inactive.push({ id, name: this.skName(id), from: g2.name, reason: '副将主公技不生效' }); continue; }
        if (has.has(this.skName(id))) continue; // 同名只保留主将版本
        has.add(this.skName(id));
        p.skills.push(id);
      }
    }

    // 武将是否带主公技（data.js SKILLS 中 lord:true，经 GENERAL.skills 关联）
    hasLordSkill(g) {
      if (!g || !Array.isArray(g.skills)) return false;
      return g.skills.some((s) => !!(D.SKILLS && D.SKILLS[s] && D.SKILLS[s].lord));
    }

    // 选将池：与 setup() 的分配口径保持一致；swapCandidates 只读它，不改变 setup。
    candidatePool() {
      const enabled = new Set(this.packs);
      let pool = this.availableGenerals().filter((g) => enabled.has(g.pack));
      if (this.mode === '1v1') {
        if (this.duelPool === 'new1v1') {
          const base = (GENERALS || []).filter((g) => (NEW_DUEL_BASE_NAMES || []).includes(g.name));
          pool = (NEW_DUEL_GENERALS || []).concat(base);
        } else {
          pool = this.availableGenerals();
          if (this.duelPool === 'classic') {
            const classic = pool.filter((g) => DUEL_POOL.indexOf(g.name) >= 0);
            if (classic.length >= 8) pool = classic;
          }
        }
      } else if (this.mode === '3v3') {
        pool = this.availableGenerals();
      }
      return this.dualFilterPool(pool);
    }

    // 主公第一步已选出主将：其余候选混回公共池（复核10 U1 官方顺序），第二步副将候选
    // 从回池后的池里发；主公选完后剩余的候选继续留在池里给其他角色。
    releaseLordFirstStep(lord, mainGeneral) {
      if (!lord) return;
      const mainKey = mainGeneral ? this.dualBaseName(mainGeneral) : '';
      const released = (lord.candidates || []).filter((g) => g && (!mainKey || this.dualBaseName(g) !== mainKey));
      if (mainKey) this.removeFromDraftPool(mainKey);
      this.returnToDraftPool(released);
      lord.candidates = mainGeneral ? [mainGeneral] : [];
    }

    // 身份局双将主公第二步（副将）候选：非主公技武将，数量按 draftLordSubPer()。
    // 动态生成，不写回 player.candidates（第一步的主将候选保持不变）。
    // 候选来自「第一步其余候选已混回」的公共池，按人物去重，排除已选主将、其他角色候选/已选人物；
    // 已选主将确定后再过滤掉与其禁配的武将，保证第二步只能选合法配将。
    lordSubCandidates(lord, mainGeneral) {
      if (!this._isIdentityDraft || !lord) return [];
      const per = this._draftSubPer || this.draftLordSubPer(this._draftUnique);
      if (per <= 0) return [];
      const exclude = new Set();
      if (mainGeneral) exclude.add(this.dualBaseName(mainGeneral));
      for (const g of [lord.general, lord.secondGeneral]) if (g) exclude.add(this.dualBaseName(g));
      for (const p of this.players) {
        if (!p || p === lord) continue;
        for (const g of [p.general, p.secondGeneral]) if (g) exclude.add(this.dualBaseName(g));
        // 其他人的整份候选也要排除，保证第二步候选与其他人候选互不重复。
        for (const g of (p.candidates || [])) exclude.add(this.dualBaseName(g));
      }
      for (const k of (this._draftTaken || [])) exclude.add(k);
      const base = (Array.isArray(this._draftPool) && this._draftPool.length)
        ? this._draftPool.slice()
        : this.candidatePool().slice();
      const pool = this.dedupeByPerson(this.shuffle(base))
        .filter((g) => g && !this.hasLordSkill(g) && !exclude.has(this.dualBaseName(g)));
      const legal = mainGeneral ? pool.filter((g) => !this.dualForbidden(mainGeneral, g)) : pool;
      return legal.slice(0, per);
    }

    // 换一批的只读校验：返回 { ok, reason, per, pool }；pool 是本次可抽取的池。
    candidateSwapState(player) {
      const fail = (reason, per) => ({ ok: false, reason: reason, per: per || 0, pool: null });
      if (!player || !this.players || this.players.indexOf(player) < 0) return fail('玩家不存在');
      if (!player.isHuman) return fail('只有人类玩家可以换一批');
      // 主公两步选将的第二步：候选是动态生成的副将列表，不能在这里换第一步的主将候选
      if (this.pendingRequest && this.pendingRequest.type === 'chooseGeneral' &&
          this.pendingRequest.player === player && this.pendingRequest.dualStep === 'sub') {
        return fail('副将选择中，不能更换主将候选', this._draftSubPer || this._draftPer || 0);
      }
      if (player.general || player.secondGeneral) return fail('已选定武将，无法更换');
      const current = Array.isArray(player.candidates) ? player.candidates : [];
      if (!current.length) return fail('当前没有候选武将');
      // 身份局主公：固定段（全部主公技武将）保留，只重抽后面的 2 名随机陪选
      const identityLord = (this.mode === '5p' || this.mode === '8p') &&
        player.lordPool === true && player.role === 'lord' && player.lordCandidatesFixed > 0;
      let per = current.length;
      let lordFixed = 0;
      if (identityLord) {
        lordFixed = Math.min(player.lordCandidatesFixed, current.length);
        per = current.length - lordFixed;
        if (per <= 0) return fail('没有更多可换的武将', per);
      }
      const used = new Set();
      const usedPersons = new Set();
      for (const p of this.players) {
        if (p === player) continue;
        // 主公已选定后，未选中的主公武将已回池：只排除其已选武将，不再占用整批候选
        if (p.general && p.role === 'lord') {
          used.add(p.general.id);
          usedPersons.add(this.dualBaseName(p.general));
          if (p.secondGeneral) { used.add(p.secondGeneral.id); usedPersons.add(this.dualBaseName(p.secondGeneral)); }
          continue;
        }
        for (const g of (p.candidates || [])) used.add(g.id);
        if (p.general) { used.add(p.general.id); usedPersons.add(this.dualBaseName(p.general)); }
        if (p.secondGeneral) { used.add(p.secondGeneral.id); usedPersons.add(this.dualBaseName(p.secondGeneral)); }
      }
      // 当前这一批也排除；旧批仍留在总池里，下一轮可重新抽到
      for (const g of current) used.add(g.id);
      // 选将进行中：只从「未发放/已混回」的公共池 + 当前这一批里换，避免把别人还没
      // 拿到的候选提前抽走；非选将流程（旧测试）仍用完整将池。
      const source = (this._draftActive && Array.isArray(this._draftPool))
        ? this._draftPool.concat(current)
        : this.candidatePool();
      // 同一人物全场唯一：已被选走的人物不再进入候选（不同版本一并排除）
      const pool = this.dedupeByPerson(source)
        .filter((g) => !used.has(g.id) && !usedPersons.has(this.dualBaseName(g)));
      if (pool.length < per) return fail('没有更多可换的武将', per);
      return { ok: true, reason: '', per: per, pool: pool, lordFixed: identityLord ? lordFixed : null };
    }

    // 给选将 UI 预判按钮是否置灰（不改状态）
    canSwapCandidates(player) {
      const st = this.candidateSwapState(player);
      return { ok: st.ok, reason: st.reason, per: st.per, available: st.pool ? st.pool.length : 0 };
    }

    // 换一批：只允许人类；旧批回池（下一轮可再抽到），但新批不与当前批/其他玩家候选或已选重复。
    // 返回 { ok, candidates, reason }；失败时不修改任何状态。使用 game.rand，同 seed 可复现。
    swapCandidates(player) {
      const st = this.candidateSwapState(player);
      if (!st.ok) {
        return { ok: false, candidates: player && Array.isArray(player.candidates) ? player.candidates.slice() : [], reason: st.reason };
      }
      const pool = st.pool.slice();
      const picked = [];
      const pickedPersons = new Set();
      while (picked.length < st.per && pool.length) {
        const idx = this.rand(pool.length);
        const g = pool.splice(idx, 1)[0];
        const k = this.dualBaseName(g);
        if (pickedPersons.has(k)) continue;
        pickedPersons.add(k);
        picked.push(g);
      }
      if (picked.length < st.per) {
        return { ok: false, candidates: player && Array.isArray(player.candidates) ? player.candidates.slice() : [], reason: '没有更多可换的武将' };
      }
      const fixed = st.lordFixed != null ? player.candidates.slice(0, st.lordFixed) : null;
      const oldBatch = player.candidates.slice();
      player.candidates = fixed ? fixed.concat(picked) : picked;
      if (this._draftActive && Array.isArray(this._draftPool)) {
        // 新一批从公共池移出，旧一批（不含固定段）混回池，保持「池 = 未发放武将」
        for (const g of picked) this.removeFromDraftPool(this.dualBaseName(g));
        this.returnToDraftPool(oldBatch.slice(fixed ? fixed.length : 0));
      }
      if (this.pendingRequest && this.pendingRequest.type === 'chooseGeneral' &&
          this.pendingRequest.player === player && this.pendingRequest.dualStep !== 'sub') {
        this.pendingRequest.candidates = player.candidates;
      }
      this.emit();
      return { ok: true, candidates: player.candidates.slice(), reason: '' };
    }

    // 一名玩家选定后：记录已选人物；未选中的候选混回公共池；其他人候选按人物去重并补足。
    // 兼容旧入口：主公选完后的同步仍可调用 syncOtherCandidatesAfterLord。
    syncCandidatesAfterPick(picker) {
      if (!picker || !picker.general) return;
      const per = this._draftPer || 0;
      if (!this._draftTaken) this._draftTaken = new Set();
      for (const g of [picker.general, picker.secondGeneral]) if (g) this._draftTaken.add(this.dualBaseName(g));
      // 复核10 U1：没选中的候选混回公共池，之后仍可能发给其他人。
      if (this._draftActive && Array.isArray(this._draftPool)) {
        this.returnToDraftPool((picker.candidates || []).filter((g) => g && !this._draftTaken.has(this.dualBaseName(g))));
      }
      for (const p of this.players) {
        if (p === picker || p.general) continue;
        const seen = new Set();
        p.candidates = (p.candidates || []).filter((g) => {
          const k = this.dualBaseName(g);
          if (this._draftTaken.has(k) || seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      }
      for (const p of this.players) {
        if (p === picker || p.general) continue;
        let guard = 0;
        while (p.candidates.length < per && guard++ < 80) {
          const seen = new Set(p.candidates.map((g) => this.dualBaseName(g)));
          // 补位不能拿其他人当前候选里的武将，否则会把「互不重复」重新破坏。
          const held = new Set();
          for (const q of this.players) {
            if (q === p || q === picker || q.general) continue;
            for (const g of (q.candidates || [])) held.add(this.dualBaseName(g));
          }
          // 选将进行中只从未发放的公共池补位；非选将流程仍用完整将池。
          const source = (this._draftActive && Array.isArray(this._draftPool)) ? this._draftPool : this.candidatePool();
          const pool = this.dedupeByPerson(source)
            .filter((g) => {
              const k = this.dualBaseName(g);
              return !this._draftTaken.has(k) && !seen.has(k) && !held.has(k);
            });
          if (!pool.length) break;
          const pick = pool[this.rand(pool.length)];
          p.candidates.push(pick);
          if (this._draftActive) this.removeFromDraftPool(this.dualBaseName(pick));
        }
      }
    }

    syncOtherCandidatesAfterLord(lord) {
      this.syncCandidatesAfterPick(lord);
    }

    // 非身份局：候选在 setup() 已一次性发定，按顺序选即可（行为与 1.1.0 原实现一致）。
    async draftAllPlayers() {
      this._draftTaken = new Set();
      for (const p of this.players) {
        p.candidates = this.dedupeByPerson(p.candidates).filter((g) => !this._draftTaken.has(this.dualBaseName(g)));
        const picked = await this.chooseGeneralFor(p, false);
        if (!picked || !picked.g) continue;
        this.initGeneral(p, picked.g, picked.g2 || null);
        this.syncCandidatesAfterPick(p);
      }
    }

    // 身份局/非身份局通用：给出该玩家本次的武将选择（人类走 ask，AI 用 aiGeneralScore）。
    async chooseGeneralFor(p, godsAllowed) {
      const dual = this.dualMode;
      const pairValid = (i, j) => {
        const a = p.candidates[i], b = p.candidates[j];
        if (!a || !b || i === j) return false;
        if (this.dualForbidden(a, b)) return false;
        if (godsAllowed && a.pack === '神') return false; // 神将只能做副将
        return true;
      };
      let choice = 0, choice2 = -1;
      if (p.isHuman) {
        const res = await this.ask(p, {
          type: 'chooseGeneral', player: p, candidates: p.candidates, dual: dual, dualGod: godsAllowed,
          reason: p.role === 'lord' ? (dual ? '你是主公，请选择两张武将（第一张为主将）' : '你是主公，请选择武将')
            : (dual ? '请选择两张武将（第一张为主将）' : '请选择武将'),
        });
        choice = res && res.index != null ? Number(res.index) : 0;
        if (dual) {
          choice2 = res && res.index2 != null ? Number(res.index2) : -1;
          if (choice2 < 0) {
            // UI 未给第二张时，引擎兜底选第一张合法配将
            for (let j = 0; j < p.candidates.length; j++) if (pairValid(choice, j)) { choice2 = j; break; }
          }
        }
      } else if (dual) {
        // AI：枚举合法组合，主将分数 + 副将分数，略加技能数协同
        const pairs = [];
        for (let i = 0; i < p.candidates.length; i++) {
          for (let j = 0; j < p.candidates.length; j++) {
            if (!pairValid(i, j)) continue;
            const a = p.candidates[i], b = p.candidates[j];
            const s = this.aiGeneralScore(p, a) + this.aiGeneralScore(p, b) + (b.skills || []).length * 0.4;
            pairs.push({ i, j, s });
          }
        }
        const pairPick = this.weightedPickByScore(pairs, (x) => x.s, null);
        if (pairPick >= 0) { choice = pairs[pairPick].i; choice2 = pairs[pairPick].j; }
        else { choice = 0; choice2 = p.candidates.length > 1 ? 1 : -1; }
      } else if (p.role === 'lord') {
        // AI 主公：前 3 名内随机，避免固定某一名将。
        choice = this.aiLordPickIndex(p, p.candidates);
        if (choice < 0) choice = 0;
      } else {
        // 非主公也全候选加权随机：忠臣/反贼的评分差只影响权重，不再固定最高分。
        choice = this.weightedPickByScore(p.candidates, (g) => this.aiGeneralScore(p, g), null);
        if (choice < 0) choice = 0;
      }
      if (!p.candidates.length) return { g: null, g2: null };
      const idx = Math.max(0, Math.min(choice, p.candidates.length - 1));
      const g = p.candidates[idx] || null;
      let g2 = null;
      if (dual && g) {
        if (choice2 < 0 || choice2 >= p.candidates.length || choice2 === choice || this.dualForbidden(g, p.candidates[choice2])) {
          choice2 = p.candidates.findIndex((x, i) => i !== choice && pairValid(choice, i));
        }
        if (choice2 >= 0) g2 = p.candidates[choice2] || null;
      }
      return { g: g, g2: g2 };
    }

    // 身份局官方顺序（复核10 U1）：主公先选（双将两步），选完后混回，再按座位顺序发其他人。
    // 整个过程可续跑：draft() 按 _draftPhase/_draftIndex 从存档位置继续。
    async draft() {
      if (!this._isIdentityDraft) {
        await this.draftAllPlayers();
        this.emit();
        return;
      }
      if (!this._draftActive) this.beginIdentityDraft();
      if (this._draftPhase === 'lord') await this.draftLordPhases();
      if (this._draftPhase === 'others') await this.draftOthersInOrder();
      this._draftActive = false;
      this.emit();
    }

    beginIdentityDraft() {
      this._draftActive = true;
      this._draftPhase = 'lord';
      this._draftStep = 'main';
      this._draftTaken = new Set();
      this._draftLordMain = null;
      this._draftIndex = 0;
      const lord = this.players.find((p) => p.role === 'lord');
      if (lord) lord.candidates = this.dedupeByPerson(lord.candidates || []);
      this._draftSave();
      this.emit();
    }

    async draftLordPhases() {
      const lord = this.players.find((p) => p.role === 'lord');
      if (!lord) { this._draftPhase = 'others'; this.dealIdentityCandidates(); return; }
      const godsAllowed = this.dualMode && this.dualGod;
      if (this._draftStep !== 'sub') {
        // 第一步：从主公候选选主将（单将也走这里，选完即结束主公阶段）
        let mainCands = lord.candidates || [];
        let mainIdx = 0;
        if (lord.isHuman) {
          const req = {
            type: 'chooseGeneral', player: lord, candidates: mainCands, dual: this.dualMode,
            reason: this.dualMode ? '你是主公，请选择主将' : '你是主公，请选择武将',
          };
          if (this.dualMode) { req.dualStep = 'main'; req.dualStepIndex = 1; req.dualStepTotal = 2; }
          const res = await this.ask(lord, req);
          mainIdx = res && res.index != null ? Number(res.index) : 0;
          // 第一步可能点过「换一批」：候选数组已被替换，索引要按最新候选解释
          mainCands = lord.candidates || [];
        } else {
          // 让非主公人类看得到「等待主公选将」；paceFactor=0 的测试/快进不受影响。
          await this.pause(600);
          const eligible = mainCands.filter((g) => !(godsAllowed && g.pack === '神')); // 神将只能做副将
          const pick = eligible[this.aiLordPickIndex(lord, eligible)];
          if (pick) mainIdx = mainCands.indexOf(pick);
          else mainIdx = 0;
        }
        if (!Number.isFinite(mainIdx) || mainIdx < 0 || mainIdx >= mainCands.length) mainIdx = 0;
        if (godsAllowed && mainCands[mainIdx] && mainCands[mainIdx].pack === '神') {
          const alt = mainCands.findIndex((g) => g.pack !== '神');
          if (alt >= 0) mainIdx = alt;
        }
        const gMain = mainCands[mainIdx] || null;
        this.releaseLordFirstStep(lord, gMain);
        this._draftLordMain = gMain;
        if (!this.dualMode || !gMain) {
          if (gMain) this.initGeneral(lord, gMain, null);
          this.markDraftTaken(lord);
          this._draftPhase = 'others';
          this._draftStep = '';
          this.dealIdentityCandidates();
          this._draftSave();
          this.emit();
          return;
        }
        this._draftStep = 'sub';
        this._draftSave();
        this.emit();
      }
      // 第二步：副将候选从「第一步其余候选已混回」的公共池发，过滤主公技、与主将禁配。
      const gMain = this._draftLordMain || null;
      const subCands = gMain ? this.lordSubCandidates(lord, gMain) : [];
      let gSub = null;
      if (gMain && subCands.length) {
        let subIdx = 0;
        if (lord.isHuman) {
          const res2 = await this.ask(lord, {
            type: 'chooseGeneral', player: lord, candidates: subCands, dual: true,
            dualStep: 'sub', dualStepIndex: 2, dualStepTotal: 2,
            reason: '请选择副将',
          });
          subIdx = res2 && res2.index != null ? Number(res2.index) : 0;
        } else {
          await this.pause(450);
          let best = -Infinity;
          for (let j = 0; j < subCands.length; j++) {
            const b = subCands[j];
            if (!b || this.dualBaseName(b) === this.dualBaseName(gMain)) continue;
            if (this.dualForbidden(gMain, b)) continue;
            const s = this.aiGeneralScore(lord, b) + (b.skills || []).length * 0.4;
            if (s > best) { best = s; subIdx = j; }
          }
        }
        if (!Number.isFinite(subIdx) || subIdx < 0 || subIdx >= subCands.length) subIdx = 0;
        const b = subCands[subIdx];
        if (b && this.dualBaseName(b) !== this.dualBaseName(gMain) && !this.dualForbidden(gMain, b)) gSub = b;
      }
      this.initGeneral(lord, gMain, gSub);
      this.markDraftTaken(lord);
      this._draftPhase = 'others';
      this._draftStep = '';
      this.dealIdentityCandidates();
      this._draftSave();
      this.emit();
    }

    // 主公选完后：从剩余（已混回）池按座位顺序连续发给其他角色；显示中候选按人物互不重复。
    dealIdentityCandidates() {
      const lord = this.players.find((p) => p.role === 'lord');
      const n = this.players.length;
      this._draftPer = this.draftPerFor(this._draftUnique && this._draftUnique.length ? this._draftUnique : this.draftPool());
      const per = this._draftPer;
      const lordSeat = lord ? lord.seat : -1;
      const order = [];
      for (let i = 1; i < n; i++) {
        const p = this.players[(lordSeat + i + n) % n];
        if (p && p !== lord) order.push(p);
      }
      this._draftOrder = order.map((p) => p.seat);
      this._draftIndex = 0;
      const pool = this.dedupeByPerson((this._draftPool || []).filter((g) => g && !this._draftTaken.has(this.dualBaseName(g))));
      let k = 0;
      for (const p of order) {
        p.candidates = pool.slice(k * per, (k + 1) * per);
        k++;
      }
      this._draftPool = pool.slice(order.length * per);
      // 双将恰好 2 张且两名候选互为禁配时，用池中未发放武将置换一张，保持张数与全局唯一。
      if (this.dualMode && per === 2) this.fixIllegalPairs(order);
    }

    fixIllegalPairs(order) {
      const hasPair = (list) => {
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) if (!this.dualForbidden(list[i], list[j])) return true;
        }
        return false;
      };
      for (const p of order) {
        const list = p.candidates || [];
        if (list.length < 2 || hasPair(list)) continue;
        let fixed = false;
        for (let ci = 0; ci < list.length && !fixed; ci++) {
          for (let ui = 0; ui < this._draftPool.length && !fixed; ui++) {
            const trial = list.slice();
            trial[ci] = this._draftPool[ui];
            if (!hasPair(trial)) continue;
            this._draftPool.splice(ui, 1);
            list[ci] = trial[ci];
            fixed = true;
          }
        }
      }
    }

    async draftOthersInOrder() {
      const godsAllowed = this.dualMode && this.dualGod;
      while (this._draftIndex < this._draftOrder.length) {
        const p = this.players[this._draftOrder[this._draftIndex]];
        if (!p) { this._draftIndex++; continue; }
        if (p.general) { this._draftIndex++; continue; }
        const picked = await this.chooseGeneralFor(p, godsAllowed);
        if (picked && picked.g) {
          this.initGeneral(p, picked.g, picked.g2 || null);
          this.markDraftTaken(p);
          this.syncCandidatesAfterPick(p);
        }
        this._draftIndex++;
        this._draftSave();
        this.emit();
      }
    }

    // 复核14：按分数加权随机，每项保底权重 1；bonus 用来给未上场主公候选补偿。
    weightedPickByScore(items, scoreFn, bonusFn) {
      if (!items || !items.length) return -1;
      const scored = items.map((x, i) => ({ i: i, x: x, s: scoreFn(x) }));
      const min = Math.min.apply(null, scored.map((q) => q.s));
      const weights = scored.map((q) => Math.max(1, q.s - min + 1) + (bonusFn ? bonusFn(q.x) : 0));
      let roll = this.rand(weights.reduce((a, b) => a + b, 0));
      for (let i = 0; i < scored.length; i++) {
        if (roll < weights[i]) return scored[i].i;
        roll -= weights[i];
      }
      return scored[scored.length - 1].i;
    }

    // 复核14：AI 主公对所有候选按分数加权随机；每个候选都有机会，不做固定前 N 名。
    aiLordPickIndex(p, list) {
      const seen = new Set(this.lordHistory || []);
      return this.weightedPickByScore(list, (g) => this.aiGeneralScore(p, g), (g) => (seen.has(g.name) ? 0 : 2));
    }

    aiGeneralScore(p, g) {
      // 复核14：高体力按 5 点封顶计分，避免 AI 主公永远选 8 血董卓；
      // 5 点以内仍按真实体力线性计分，董卓保留高体力优势。
      let s = Math.min(5, g.hp) * 2;
      // 武将强弱来自电脑自对弈统计（按身份分开算），见 GENERAL_POWER。主公先手亮将、要保持多样，
      // 只看体力；反贼、忠臣、内奸看过主公再选，按强弱加权。5p 反贼人少，更挑武将。
      const pw = GENERAL_POWER[g.id] || [0, 0];
      const power = p.role === 'rebel' ? pw[0] : (p.role === 'loyalist' ? pw[1] : (pw[0] + pw[1]) / 2);
      let bonus;
      if (p.role === 'lord') bonus = 0;
      else if (this.mode === '5p' && p.role === 'rebel') bonus = power > 0 ? power * power * 3 : power * 3;
      else if (this.mode === '8p' && this.dualMode && p.role === 'rebel') bonus = power * 0.4; // 8p 双将反贼有 4 人、每人两将，照 1.6 选会偏强
      else bonus = power * (this.mode === '5p' ? 0.6 : 1.6);
      s = s * 0.3 + bonus;
      if (p.role === 'renegade') s += 1;
      return s + this.rand(3);
    }

    initGeneral(p, g, g2) {
      p.general = g;
      p.secondGeneral = g2 || null;
      if (this.trackLordHistory && p.role === 'lord' && g) {
        if (!Array.isArray(this.lordHistory)) this.lordHistory = [];
        this.lordHistory.push(g.name);
        while (this.lordHistory.length > 120) this.lordHistory.shift();
        if (this.onLordPicked) { try { this.onLordPicked(g.name); } catch (e) { /* 存档失败不影响对局 */ } }
      }
      p.dualInactiveSkills = [];
      p.kingdom = g.kingdom;
      p.gender = g.gender;
      let hp = g.hp;
      if (g2) {
        if (this.ddzMode && p.role === 'landlord') hp = 4; // 官方：地主体力上限固定 4
        else if (this.mode === '5p' || this.mode === '8p') hp = Math.max(1, g.hp + g2.hp - 3);
        else hp = (g.hp <= 3 && g2.hp <= 3) ? 3 : 4; // 1v1 / 2v2 / 3v3 民间双将
      }
      p.maxHp = hp + (p.role === 'lord' ? 1 : 0);
      p.hp = p.maxHp;
      p.skills = g.skills.slice();
      p.marks = p.marks || {};
      if (g2) this.mergeSecondGeneral(p, g2);
      // 单挑 / 2v2 / 3v3 没有主公技：双将下也不保留
      if (this.dualMode && (this.mode === '1v1' || this.mode === '2v2' || this.mode === '3v3')) {
        p.skills = p.skills.filter((id) => {
          const meta = D.SKILLS && D.SKILLS[id];
          if (meta && meta.lord) { p.dualInactiveSkills.push({ id, name: this.skName(id), from: (p.general && p.general.name) || '', reason: '该模式无主公技' }); return false; }
          return true;
        });
      }
      if (p.skills.includes('j_xijue')) p.marks.jue = 4; // 袭爵：游戏开始时获得 4 枚“爵”
      if (p.role === 'lord') {
        p.revealed = true;
        this.lordGeneral = g;
      }
    }

    // ---------------- agent / 询问 ----------------
    agentOf(p) { return this.agents[p.seat] || this.agents[0]; }
    // 死亡瞬间仍需由死者本人做出的选择（如武魂并列时由神关羽选择）。
    // 与 ask() 的区别：不做 alive 检查，但仍然走该座位的 agent（人类走 UI）。
    async askDead(p, req) {
      if (!p) return null;
      const agent = this.agentOf(p);
      if (!agent || typeof agent.decide !== 'function') return null;
      await this.flushHooks();
      req.player = p;
      this.pendingRequest = req;
      this.emit();
      let res;
      try { res = await agent.decide(req); } finally { this.pendingRequest = null; }
      this.emit();
      return res;
    }
    async ask(p, req) {
      // 先把失去 / 获得牌的待结算钩子结算完，保证同一时刻只有一个未完成的询问
      await this.flushHooks();
      // 已阵亡角色不得再被询问（死亡技能/响应一律不再向死者发请求）
      if (!p || !p.alive) return null;
      req.player = p;
      this.pendingRequest = req;
      // noDelay 的 AI 询问瞬间完成，不必为它重绘两次界面
      if (!req.noDelay) this.emit();
      const agent = this.agentOf(p);
      let res;
      try {
        res = await agent.decide(req);
      } finally {
        this.pendingRequest = null;
      }
      if (req.type === 'chooseCards' && Array.isArray(res)) {
        const pool = (req.cards || []).slice();
        const p2 = req.player;
        res = res.map((x) => {
          if (x && typeof x === 'object') return x;
          return pool.find((c) => c.id === x) || (p2 ? this.allCardsOf(p2).find((c) => c.id === x) : null) || null;
        }).filter(Boolean);
      }
      if (!req.noDelay) this.emit();
      return res;
    }

    // ---------------- 牌堆 ----------------
    buildDeck() {
      const cards = [];
      let id = 1;
      let spec;
      if (this.ddzMode) {
        // 斗地主专属牌堆：108 张（含炸弹/继往开来/攻守兼备/进退自如），不影响其他模式
        spec = (D.DECK_DDZ || []).slice();
      } else if (this.mode === '1v1') {
        spec = D.DECK_STANDARD.concat(D.DECK_MANEUVERING);
        const ban = Object.assign({}, D.DECK_1V1_BAN || {});
        spec = spec.filter(([name]) => {
          if ((ban[name] || 0) > 0) { ban[name] -= 1; return false; }
          return true;
        });
      } else if (this.cardPack === 'standard') spec = D.DECK_STANDARD.slice();
      else spec = D.DECK_STANDARD.concat(D.DECK_MANEUVERING);
      for (const [name, suit, rank] of spec) {
        const def = CARDS[name];
        cards.push({
          id: id++, name, suit, rank,
          type: def.type, subtype: def.subtype || null,
          range: def.range || 0,
          color: SUITS[suit].color,
        });
      }
      this.deck = this.shuffle(cards);
    }

    drawCards(p, n, reason = '') {
      if (!p || !p.alive) return [];
      const got = [];
      for (let i = 0; i < n; i++) {
        if (this.deck.length === 0) this.reshuffle();
        if (this.deck.length === 0) break;
        const c = this.deck.pop();
        p.hand.push(c); got.push(c);
      }
      if (got.length) this.log(`${this.nameOf(p)} 摸了 ${got.length} 张牌${reason ? '（' + reason + '）' : ''}`, 'draw');
      this.afterCardGain(p, got);
      return got;
    }

    reshuffle() {
      if (this.discardPile.length === 0) return;
      // 牌堆可能还有牌（荐言/宴戏）：剩余的留在牌堆顶，洗好的弃牌堆垫在下面
      this.deck = this.shuffle(this.discardPile).concat(this.deck || []);
      this.discardPile = [];
      this.log('弃牌堆已洗入牌堆', 'system');
    }

    removeFromHand(p, ids) {
      const set = new Set(ids);
      const moved = p.hand.filter((c) => set.has(c.id));
      p.hand = p.hand.filter((c) => !set.has(c.id));
      return moved;
    }
    toDiscard(cards) {
      for (const c0 of [].concat(cards)) {
        if (!c0 || c0.id === -1) continue; // id=-1 是牌堆、弃牌堆都空时的判定占位牌
        const c = this.physOf(c0);
        if (c.id === -1) continue; // 无牌可判时的占位，不是实体牌
        if (c.name === 'diqi') { this.destroyDiqi(c); continue; }
        this.discardPile.push(c);
      }
    }
    // 判定区里放的是「当【乐不思蜀】使用」的牌面视图；离开判定区时还原成原来的实体牌
    physOf(c) { return (c && c._orig) ? c._orig : c; }
    // 记录一张牌从哪个区域移出（hand / equip / judge），供随后的 afterLoseCards 按区域结算
    markLostZone(p, id, zone) {
      if (!this._lostZone) this._lostZone = new Map();
      this._lostZone.set(p.seat + ':' + id, zone);
    }
    takeLostZone(p, id) {
      const k = p.seat + ':' + id;
      const z = this._lostZone && this._lostZone.get(k);
      if (z) this._lostZone.delete(k);
      return z || null;
    }
    // 「你的牌 / 其一张牌」= 手牌 + 装备区；判定区只在「区域里的牌」中计入
    // zones 可选：默认 hand+equip+judge（兼容旧调用），只取「自己的牌」时传 ['hand','equip']
    findCard(p, id, zones) {
      const z = zones || ['hand', 'equip', 'judge'];
      if (z.includes('hand')) {
        const c = p.hand.find((x) => x.id === id);
        if (c) return c;
      }
      if (z.includes('equip')) {
        const c = Object.values(p.equips).find((x) => x && x.id === id);
        if (c) return c;
      }
      if (z.includes('judge')) return (p.judges || []).find((x) => x.id === id);
      return undefined;
    }
    // 当前有效的防具：【无前】令其无效时视为没有，但牌仍在装备区（可以被弃置 / 获得）
    armorOf(p) {
      if (p.flags && p.flags.armorDisabledTurn === this.turnCount) return null;
      return p.equips.armor || null;
    }
    // 邓艾的「田」：判定牌实体，存放在武将牌上（p.marks.tian）；始终返回数组
    tianOf(p) {
      return (p && p.marks && Array.isArray(p.marks.tian)) ? p.marks.tian : [];
    }
    ownCardsOf(p) {
      return [...p.hand, ...Object.values(p.equips).filter(Boolean)];
    }
    allCardsOf(p) {
      return [...this.ownCardsOf(p), ...p.judges];
    }

    // ---------------- 主流程 ----------------
    async start() {
      this.setup();
      await this.draft();
      await this.beginPlay();
    }

    // 选将结束后的开局流程：发牌 → 换将 → （斗地主叫地主）→ 主公先手 → 开局快照 → 主循环。
    // 选将阶段的存档被读回时，resume() 续跑完 draft() 后也走这里。
    async beginPlay() {
      this.buildDeck();
      this._dealing = true;
      // 发牌：1v1 中 2 号位 +1；斗地主地主 +1
      // 3v3 的起手/首轮补偿按行动位次算，先手必须在发牌前定下（2v2 同一入口）
      const teamStart = this.teamMode ? this.teamStartSeat() : 0;
      for (const p of this.players) {
        let n = 4;
        if (this.mode === '1v1' && p.seat === 1) n = 5;
        // 原版欢乐33：六号位初始手牌 5 张，其他位置 4 张
        if (this.mode === '3v3' && p.seat === (teamStart + this.players.length - 1) % this.players.length) n = 5;
        this.drawCards(p, n, '初始手牌');
      }
      this._dealing = false;
      await this.mulliganPhase();
      if (this.ddzMode) await this.ddzAuction();
      this.started = true;
      this.log(`【${this.modeDef.name}】开始！${this.lord ? '主公是 ' + this.nameOf(this.lord) : '对局开始'}`, 'system');
      this.emit();
      await this.pause(300);
      let startSeat = 0;
      if (this.lordSeat >= 0) startSeat = this.lordSeat;
      else if (this.ddzMode) startSeat = (this.players.find((p) => p.role === 'landlord') || {}).seat || 0;
      else if (this.teamMode) {
        // 2v2/3v3：先随机队，再在队内随机一名；人类不再只可能第 1/最后。
        startSeat = teamStart;
      }
      this.currentSeat = startSeat;
      // 化身（左慈）：「游戏开始时」获得两张化身牌并展示一张，不等到他自己的首个回合
      for (const q of this.aliveOrder(startSeat, true)) {
        if (!q.skills.includes('huashen')) continue;
        this.initHuashen(q);
        await this.ensureHuashenSkill(q);
      }
      // 开局先落一次快照：若人类不是先手，刷新/关闭也能继续，而不是等到自己回合
      if (typeof this.onSnapshot === 'function') {
        try { this.onSnapshot(this.snapshot()); } catch (e) { console.error('[SGS] 存档失败', e); /* 存档失败不影响对局 */ }
      }
      await this.runLoop();
    }

    async runLoop() {
      let guard = 0;
      while (!this.over && guard++ < 400) {
        await this.waitIfPaused();
        // 每个回合开始都落一次快照（含 AI 回合），8 人局最多损失一个回合的进度
        if (typeof this.onSnapshot === 'function') {
          try { this.onSnapshot(this.snapshot()); } catch (e) { console.error('[SGS] 存档失败', e); /* 存档失败不影响对局 */ }
        }
        await this.takeTurn();
        if (this.over) break;
        let extra = 0;
        while (this.extraTurnSeat != null && extra++ < 50) {
          const s2 = this.extraTurnSeat; this.extraTurnSeat = null;
          if (this.players[s2] && this.players[s2].alive) {
            const backSeat = this.currentSeat; // 额外回合插在当前回合之后，之后仍从原回合角色的下家继续
            this.log(`${this.nameOf(this.players[s2])} 执行【放权】的额外回合`, 'turn');
            this.currentSeat = s2;
            await this.takeTurn();
            if (this.over) break;
            this.currentSeat = backSeat;
          }
        }
        if (this.over) break;
        this.currentSeat = this.nextAliveSeat(this.currentSeat);
      }
      if (!this.over) { this.over = true; this.winText = '对局超时（平局）'; }
      this.log(`对局结束：${this.winText}`, 'system');
      this.emit();
    }
    /* 困难档推演用：给 seat 一份「在他看来可能是这样」的对局副本，真实对局不变。
     * 看不见的牌（他人手牌、扣在武将牌上的牌、牌堆）先混在一起按 id 排序再重洗，
     * 未公开的身份也重新分配，所以副本与真实分布无关：AI 拿不到任何暗信息。
     * 随机数用自己的一路，不动 this.rng（否则会改变真实对局后面的摸牌和判定）。
     * scores：该角色对各座位的公开推断（正数偏主公方），只影响身份分配的倾向。 */
    imagineFor(seat, seed, scores) {
      const rng = mulberry32(seed >>> 0);
      const plain = (o) => JSON.parse(JSON.stringify(o));
      const mix = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
      const s = new Game({
        mode: this.mode, seed: (seed ^ 0x5bd1e995) >>> 0, humanSeat: -1, dual: this.dualMode, dualGod: this.dualGod,
        cardPack: this.cardPack, packs: this.packs, duelPool: this.duelPool, ddzScene: this.ddzScene,
        extras: this.extrasEnabled, trackLordHistory: false,
      });
      const me = this.players[seat];
      s.players = this.players.map((p) => {
        const q = Object.assign({}, p);
        q.candidates = [];
        for (const k of ['hand', 'equips', 'judges', 'marks', 'flags', 'used', 'skip', 'skills', 'dualInactiveSkills']) if (p[k]) q[k] = plain(p[k]);
        return q;
      });
      s.discardPile = plain(this.discardPile);
      const pool = plain(this.deck), slots = [];
      for (const q of s.players) {
        if (q.seat === seat || this.canSeeHand(me, this.players[q.seat])) continue;
        for (const [o, k] of [[q, 'hand'], [q.marks || {}, 'stars'], [q.marks || {}, 'exile']]) {
          if (Array.isArray(o[k]) && o[k].length) { slots.push([o, k, o[k].length]); pool.push(...o[k]); }
        }
        const h = q.marks && q.marks.huashen; // 左慈只留已亮出的化身，没亮的不公开
        if (h && Array.isArray(h.options)) { h.options = [h.options[h.active]].filter(Boolean); h.active = 0; }
      }
      pool.sort((a, b) => a.id - b.id);
      mix(pool);
      for (const [o, k, n] of slots) o[k] = pool.splice(0, n);
      s.deck = pool;
      if (this._isIdentityDraft) {
        const hid = s.players.filter((q) => q.seat !== seat && q.seat !== this.lordSeat && !q.revealed);
        const left = this.modeDef.roles.slice();
        for (const q of s.players) if (hid.indexOf(q) < 0) { const i = left.indexOf(q.role); if (i >= 0) left.splice(i, 1); }
        left.sort();
        const sign = me.role === 'rebel' ? -1 : 1;
        let best = null, top = -Infinity;
        for (let t = 0; t < 6; t++) { // 抽 6 种分配，按与公开推断相符的程度加权取一种
          const r = mix(left.slice());
          let v = 0;
          hid.forEach((q, i) => { const sc = ((scores && scores[q.seat]) || 0) * sign; v += r[i] === 'loyalist' ? sc : r[i] === 'rebel' ? -sc : 0; });
          v = v * 0.6 - Math.log(-Math.log(rng() || 1e-9));
          if (v > top) { top = v; best = r; }
        }
        hid.forEach((q, i) => { q.role = best[i]; });
      }
      s.lordSeat = this.lordSeat; s.lordGeneral = this.lordGeneral;
      s.turnCount = this.turnCount; s.currentSeat = this.currentSeat; s.cardSeq = this.cardSeq;
      s.ddzMultiplier = this.ddzMultiplier; s.ddzFierceAnnounced = true;
      s.started = true; s.phase = this.phase; s.extraTurnSeat = null;
      return s;
    }

    snapshot() {
      // 选将阶段（主公选将中 / 其他人选将中）存档必须保留 candidates，否则读档后选将页是空的；
      // 对局中的存档才清空候选，避免存档变大。
      const draftActive = !!this._draftActive;
      const players = this.players.map((p) => {
        const q = Object.assign({}, p);
        if (!draftActive) q.candidates = [];
        return q;
      });
      const snap = {
        v: 1, mode: this.mode, humanSeat: this.humanSeat, seed: this.seed,
        dual: !!this.dualMode, dualGod: !!this.dualGod,
        rngState: (this.rng && typeof this.rng.getState === 'function') ? this.rng.getState() : null,
        cardPack: this.cardPack, packs: (this.packs || []).slice(), duelPool: this.duelPool,
        extras: !!this.extrasEnabled,
        turnCount: this.turnCount, currentSeat: this.currentSeat, ddzMultiplier: this.ddzMultiplier || 1,
        ddzScene: this.ddzScene,
        lordSeat: this.lordSeat, over: this.over, winner: this.winner, winText: this.winText,
        players: JSON.parse(JSON.stringify(players)),
        deck: JSON.parse(JSON.stringify(this.deck || [])),
        discardPile: JSON.parse(JSON.stringify(this.discardPile || [])),
        table: [], recent: JSON.parse(JSON.stringify(this.recent || [])), logs: (this.logs || []).slice(-80),
        // 电脑对各家敌友的判断：不存的话读档后全部忘光
        ai: (this.agents || []).map((a) => (a && a.exportMemory ? a.exportMemory() : null)),
        stats: JSON.parse(JSON.stringify(this.stats || {})),
      };
      if (draftActive) {
        const ids = (arr) => (arr || []).map((g) => (g && g.id != null ? g.id : null)).filter((v) => v != null);
        snap.draft = {
          active: true,
          phase: this._draftPhase || '',
          step: this._draftStep || '',
          per: this._draftPer || 0,
          subPer: this._draftSubPer || 0,
          unique: ids(this._draftUnique),
          pool: ids(this._draftPool),
          taken: Array.from(this._draftTaken || []),
          order: (this._draftOrder || []).slice(),
          index: this._draftIndex || 0,
          lordMain: this._draftLordMain ? this._draftLordMain.id : null,
          lordCandidatesFixed: this._lordCandidatesFixed || 0,
        };
      }
      return snap;
    }

    restore(snap) {
      if (!snap || !snap.players) throw new Error('存档无效');
      this.mode = snap.mode || this.mode;
      this.humanSeat = snap.humanSeat == null ? 0 : snap.humanSeat;
      this.seed = snap.seed || this.seed;
      // 1.0.6 及更早的存档没有 rngState：保留按 seed 重建的序列即可
      if (snap.rngState != null && this.rng && typeof this.rng.setState === 'function') {
        this.rng.setState(snap.rngState);
      }
      this.cardPack = snap.cardPack || this.cardPack;
      this.duelPool = snap.duelPool || this.duelPool || 'classic';
      this.packs = (snap.packs || this.packs || []).slice();
      this.extrasEnabled = snap.extras != null ? !!snap.extras : (this.packs || []).includes('extras');
      this._isIdentityDraft = this.mode === '5p' || this.mode === '8p';
      // 选将阶段存档：恢复步骤、公共池、已选与显示中的候选；对局存档仍清空候选。
      const draft = (snap.draft && snap.draft.active) ? snap.draft : null;
      this.players = snap.players.map((p) => Object.assign({}, p, {
        candidates: draft ? (p.candidates || []).slice() : [],
      }));
      this._draftActive = !!draft;
      if (draft) {
        const byId = (id) => this.generalById(id);
        this._draftUnique = (draft.unique || []).map(byId).filter(Boolean);
        this._draftPool = (draft.pool || []).map(byId).filter(Boolean);
        this._draftTaken = new Set(draft.taken || []);
        this._draftPer = draft.per || this._draftPer;
        this._draftSubPer = draft.subPer || 0;
        this._draftPhase = draft.phase || 'lord';
        this._draftStep = draft.step || 'main';
        this._draftOrder = (draft.order || []).slice();
        this._draftIndex = draft.index || 0;
        this._draftLordMain = draft.lordMain != null ? byId(draft.lordMain) : null;
        this._lordCandidatesFixed = draft.lordCandidatesFixed || 0;
        if (!this._draftSubPer) this._draftSubPer = this.draftLordSubPer(this._draftUnique);
      } else {
        this._draftUnique = [];
        this._draftPool = [];
        this._draftTaken = new Set();
        this._draftOrder = [];
        this._draftIndex = 0;
        this._draftLordMain = null;
        this._draftPhase = '';
        this._draftStep = '';
      }
      for (const p of this.players) {
        if (!p.equips) p.equips = { weapon: null, armor: null, horseMinus: null, horsePlus: null };
      }
      this.deck = snap.deck || [];
      this.discardPile = snap.discardPile || [];
      // 旧存档里「田」只是数字（判定牌当时进了弃牌堆）：按数量从牌堆顶补成实体牌，总牌数不变
      for (const p of this.players) {
        if (!p.marks || typeof p.marks.tian !== 'number') continue;
        const n = p.marks.tian;
        p.marks.tian = [];
        for (let i = 0; i < n; i++) {
          if (!this.deck.length) this.reshuffle();
          if (!this.deck.length) break;
          p.marks.tian.push(this.deck.pop());
        }
      }
      this.table = [];
      // 旧存档没有这两项：电脑从零开始判断
      this.recent = Array.isArray(snap.recent) ? snap.recent.slice() : [];
      (Array.isArray(snap.ai) ? snap.ai : []).forEach((m, i) => { const a = this.agents[i]; if (a && a.importMemory) a.importMemory(m); });
      this.logs = snap.logs || [];
      this.stats = snap.stats || {};
      this.turnCount = snap.turnCount || 0;
      this.ddzMultiplier = snap.ddzMultiplier || 1;
      this.ddzFierceAnnounced = this.ddzFierce; // 已进入鏖战的存档必已公告过，读档后不重复（旧存档同样适用）
      if (snap.ddzScene) this.ddzScene = snap.ddzScene;
      this.ddzMaxMultiple = ((D.DDZ_SCENES || {})[this.ddzScene] || {}).maxMultiple || this.ddzMaxMultiple;
      this.currentSeat = snap.currentSeat == null ? 0 : snap.currentSeat;
      this.lordSeat = snap.lordSeat == null ? -1 : snap.lordSeat;
      const lordP = this.players[this.lordSeat];
      this.lordGeneral = lordP && lordP.general ? lordP.general : null;
      this.over = false;
      this.started = !this._draftActive; // 选将阶段存档还没开局，续跑完 draft 才算开始
      this.winner = null;
      this.winText = '';
      this.extraTurnSeat = null;
      this.phase = this._draftActive ? 'draft' : 'prepare';
      this.emit();
    }

    async resume() {
      this.emit();
      await this.pause(250);
      if (this._draftActive) {
        // 读回选将阶段存档：从保存的步骤继续（主公选将中 / 其他人选将中），再走开局流程。
        await this.draft();
        await this.beginPlay();
        return;
      }
      await this.runLoop();
    }

    async ddzAuction() {
      const order = [0, 1, 2].sort(() => this.rand(3) - 1.5);
      let caller = null;
      let mult = 1;
      for (const seat of order) {
        const p = this.players[seat];
        if (!p) continue;
        const isRob = !!caller;
        const ids = isRob ? ['rob', 'pass'] : ['call', 'pass'];
        const labels = isRob ? ['抢地主（倍率×2）', '不抢'] : ['叫地主', '不叫'];
        const reason = isRob
          ? `${this.nameOf(caller)} 已叫地主，当前倍率 ×${mult}。${this.nameOf(p)} 是否抢地主？`
          : `${this.nameOf(p)} 是否叫地主？`;
        const r = await this.askOption(p, reason, ids, labels);
        if (!isRob && r === 'call') {
          caller = p;
          mult = 1;
          this.log(`${this.nameOf(p)} 叫地主`, 'turn');
          this.recent.push({ kind: 'ddzAuction', seat: p.seat, action: 'call', rob: false, mult });
          this.emit();
        } else if (isRob && r === 'rob') {
          caller = p;
          mult *= 2;
          this.log(`${this.nameOf(p)} 抢地主，倍率 ×${mult}`, 'turn');
          this.recent.push({ kind: 'ddzAuction', seat: p.seat, action: 'rob', rob: true, mult });
          this.emit();
        } else {
          this.recent.push({ kind: 'ddzAuction', seat: p.seat, action: 'pass', rob: isRob, mult });
          this.emit();
        }
        if (this.recent.length > 200) this.recent.shift();
      }
      if (!caller) {
        // 三家都不叫：按手牌强度强制一人当地主，倍率保持 1
        caller = this.players.slice().sort((a, b) => this.ddzHandScore(b) - this.ddzHandScore(a))[0];
        this.log('三家不叫，按手牌强度指定地主', 'turn');
      }
      this.recent.push({ kind: 'ddzLandlord', seat: caller.seat, mult, forced: !caller });
      this.emit();
      if (this.recent.length > 200) this.recent.shift();
      this.players.forEach((p) => { p.role = 'farmer'; });
      caller.role = 'landlord';
      // 斗地主农民技能：聚众、共济（地主没有）
      this.players.forEach((p) => {
        p.skills = (p.skills || []).filter((s2) => s2 !== 'juzhong' && s2 !== 'gongji');
        if (p.role === 'farmer') p.skills.push('juzhong', 'gongji');
      });
      // 官方：地主体力上限固定 4（1.1.4 恢复；以前退回「第一武将 +2」是因为电脑总选董卓当副将，胜率只有 13%）
      caller.maxHp = 4;
      caller.hp = caller.maxHp;
      this.drawCards(caller, 2, '地主底牌');
      // 地契：游戏开始时置入地主的防具栏（原版 6104）
      caller.equips.armor = this.makeCard('diqi', 'club', 13, 10001);
      this.log(`${this.nameOf(caller)} 获得【地契】（置入防具栏）`, 'equip');
      this.ddzMultiplier = mult;
      this.currentSeat = caller.seat;
      this.log(`地主是 ${this.nameOf(caller)}，倍率 ×${mult}`, 'system');
      await this.ddzPickSecondGeneral(caller);
      // 官方补偿（线下《三国杀斗地主》2020）：地主两名武将中每有一张基础体力上限为 4 的武将牌，
      // 起始手牌 +1。第二将选完才结算；没有第二将（池空）时只按第一将算。
      let comp = 0;
      for (const g of [caller.general, caller.secondGeneral]) if (g && g.hp === 4) comp += 1;
      caller.ddzCompensation = comp;
      if (comp > 0) {
        const names = [caller.general, caller.secondGeneral]
          .filter((g) => g && g.hp === 4).map((g) => g.name).join('、');
        this.drawCards(caller, comp, '地主起始手牌补偿');
        this.log(`地主起始手牌补偿：${names} 基础体力上限为 4，起始手牌 +${comp}`, 'draw');
      }
      this.emit();
    }

    // 地主双将：叫/抢地主结束后，向地主再次发起 chooseGeneral（排除已选将）
    async ddzPickSecondGeneral(lord) {
      if (!this.ddzMode || !lord || lord.secondGeneral) return;
      const used = new Set();
      for (const p of this.players) {
        if (p.general) { used.add(p.general.id); used.add(p.general.name); }
      }
      const pool = this.availableGenerals().filter((g) => !used.has(g.id) && !used.has(g.name));
      if (!pool.length) return;
      const res = await this.ask(lord, {
        type: 'chooseGeneral', player: lord, candidates: pool,
        reason: '地主双将：请选择你的第二武将（技能合并，体力仍为 4）',
      });
      let idx = res && res.index != null ? Number(res.index) : 0;
      if (!Number.isFinite(idx) || idx < 0 || idx >= pool.length) idx = 0;
      const g2 = pool[idx];
      this.mergeSecondGeneral(lord, g2);
      const names = (g2.skills || []).map((s2) => D.sourceName(s2)).filter(Boolean).join('、');
      this.log(`${this.nameOf(lord)} 地主双将：第二武将 ${g2.name}，获得技能 ${names}（体力仍为 4）`, 'skill');
      this.emit();
    }

    ddzHandScore(p) {
      const val = { sha: 3, huosha: 4, leisha: 4, tao: 3, wuzhong: 4, juedou: 3, shunshou: 3, guohe: 2, wuxie: 2, jiu: 2 };
      let s = 0;
      (p.hand || []).forEach((c) => { s += val[c.name] || 1; });
      return s + this.rand(3);
    }

    async mulliganPhase() {
      // 产品默认关闭手气卡（opts.mulligan 未显式传 true 时直接跳过）；
      // 保留真实流程，供 QA 显式打开后验证弹窗与重摸，而不是留一段不可达代码。
      if (!this.mulliganEnabled || this.humanSeat < 0) return;
      const p = this.players[this.humanSeat];
      if (!p) return;
      let count = this.ddzMode ? 0 : (this.mode === '1v1' ? (p.seat === 0 ? 1 : 2) : (this.teamMode ? 1 : 3));
      while (count > 0) {
        const n = p.hand.length;
        const r = await this.askOption(p, `是否使用手气卡？弃置全部手牌并重摸 ${n} 张（剩余 ${count} 次）`, ['yes', 'no'], ['使用', '保留手牌']);
        if (r !== 'yes') break;
        count -= 1;
        this.toDiscard(p.hand.slice());
        p.hand = [];
        this._dealing = true;
        this.drawCards(p, n, '手气卡');
        this._dealing = false;
        this.emit();
      }
    }

    nameOf(p) {
      if (!p) return '无人';
      const label = p.general ? (D.generalLabel ? D.generalLabel(p.general) : p.general.name) : '';
      return p.isHuman ? `你（${label}）` : `${label || p.name}`;
    }

    async takeTurn() {
      const p = this.players[this.currentSeat];
      if (!p.alive) return;
      if (p.flipped) {
        p.flipped = false;
        this.log(`${this.nameOf(p)} 武将牌背面朝上，跳过本回合`, 'turn');
        this.emit();
        return;
      }
      this.turnCount++;
      if (this.ddzMode && this.ddzFierce && !this.ddzFierceAnnounced) {
        this.ddzFierceAnnounced = true;
        this.log('第 11 轮起进入鏖战模式：桃只能当【杀】或【闪】使用或打出，且不能聚众/响应聚众', 'system');
      }
      // 义绝/铁骑的“本回合”状态：新回合开始时清除上一回合的标记
      for (const q of this.players) {
        if (q.flags && (q.flags.noSkills || q.flags.noHand)) { delete q.flags.noSkills; delete q.flags.noHand; }
      }
      const tairan = p.flags && p.flags.tairan; // 泰然：上回合结束阶段的记录要留到本回合出牌阶段开始时结算
      p.flags = {};
      if (tairan) p.flags.tairan = tairan;
      p.used = {};
      p.slashCount = 0;
      p.givenRende = 0;
      p.damageBonus = 0;
      p.drank = 0;
      p.skip = {};
      this.log(`—— 第 ${this.turnCount} 回合：${this.nameOf(p)} ——`, 'turn');
      this.emit();
      try {
        await this.runPhases(p);
      } finally {
        // 「本回合」效果在回合结束时清除（含中途阵亡），不能留到回合外：裸衣 / 酒的增伤
        p.damageBonus = 0;
        p.drank = 0;
        p.jiuExtraDamage = 0;
        // 诈降 / 咆哮 / 义绝的「本回合」强化同样不能留到回合外（借刀、诛害等）
        for (const k of ['zhaxiang', 'zhaxiangCount', 'paoNext', 'yijueTargets']) delete p.flags[k];
      }
      // 谦逊：当前回合角色中途阵亡时走不到结束阶段，移出游戏的手牌也要在此归还
      if (!this.over) await this.returnExile();
      await this.flushHooks();
    }

    async runPhases(p) {
      await this.phaseStart(p);
      await this.flushHooks();
      if (this.over || !p.alive) return;
      await this.phaseJudge(p);
      await this.flushHooks();
      if (this.over || !p.alive) return;
      await this.phaseDraw(p);
      // 1v1 先手首回合少摸一张只看「首回合」：该阶段被跳过或改为其他摸法时，也不能顺延到下回合
      if (this.mode === '1v1' && p.seat === 0) p.duelFirstDraw = true;
      await this.flushHooks();
      if (this.over || !p.alive) return;
      if (!p.skip.play) await this.phasePlay(p);
      await this.flushHooks();
      if (this.over || !p.alive) return;
      if (!p.skip.discard) await this.phaseDiscard(p);
      await this.flushHooks();
      if (this.over || !p.alive) return;
      await this.phaseEnd(p);
      await this.flushHooks();
    }

    async phaseStart(p) {
      this.phase = 'start';
      this.emit();
      await this.pause(400);
      if (p.skills.includes('guanxing')) await this.skillGuanxing(p);
      if (p.skills.includes('luoshen') || p.skills.includes('j_luoshen')) await this.skillLuoshen(p, p.skills.includes('j_luoshen'));
      await this.skillTrigger('phaseStart', p);
      await this.fireHook('phaseStart', p);
    }

    async phaseJudge(p) {
      this.phase = 'judge';
      this.emit();
      await this.pause(450);
      if (!p.skip.judge) await this.skillPhaseHook(p, 'judge');
      if (p.skip.judge) { this.log(`${this.nameOf(p)} 跳过判定阶段`, 'turn'); return; }
      // 官方规则集 3.0：先结算最后置入判定区的延时锦囊
      const judges = p.judges.slice().reverse();
      for (const jc of judges) {
        if (!p.alive) return;
        if (!p.judges.find((c) => c.id === jc.id)) continue;
        const nullified = await this.isNullified(jc, p, null);
        // 询问【无懈可击】期间此牌可能已被弃置（如【涯角】），不能再结算或重复弃置
        if (!p.alive) return;
        if (!p.judges.includes(jc)) continue;
        if (nullified) {
          this.log(`【无懈可击】抵消了 ${this.cardText(jc)}`, 'wuxie');
          // 官方规则：闪电只有判定命中（黑桃2~9）才置入弃牌堆；被抵消后实体牌仍在判定区，
          // 结算结束须置入下家判定区（继续流转），不能直接弃置。
          if (jc.name === 'shandian') {
            const moved = this.moveLightningToNext(p, jc);
            if (moved) this.log(`【闪电】移动到 ${this.nameOf(moved)} 的判定区`, 'judge');
          } else {
            this.discardDelayed(p, jc);
          }
          this.emit();
          continue;
        }
        // 谦逊（陆逊 Po）：延时锦囊生效前，可将所有手牌移出游戏直到回合结束
        if (!p.flags.noSkills && p.skills.includes('j_qianxun') && p.hand.length) await this.qianxunExile(p);
        if (jc.name === 'lebu') {
          await this.delayedTrickJudge(p, jc, (card) => card.suit === 'heart', false);
          if (!p.alive) return;
          if (jc._bad) { p.skip.play = true; this.log(`${this.nameOf(p)} 判定为 ${this.cardText(jc._judgeCard)}，跳过出牌阶段`, 'judge'); }
        } else if (jc.name === 'bingliang') {
          await this.delayedTrickJudge(p, jc, (card) => card.suit === 'club', false);
          if (!p.alive) return;
          if (jc._bad) { p.skip.draw = true; this.log(`${this.nameOf(p)} 判定为 ${this.cardText(jc._judgeCard)}，跳过摸牌阶段`, 'judge'); }
        } else if (jc.name === 'shandian') {
          await this.delayedTrickJudge(p, jc, (card) => card.suit === 'spade' && card.rank >= 2 && card.rank <= 9, true);
          if (!p.alive) return;
          if (jc._bad) {
            this.log(`${this.nameOf(p)} 的【闪电】命中，受到 3 点雷电伤害`, 'judge');
            await this.damage({ source: null, target: p, amount: 3, nature: 'thunder', card: jc });
            if (!p.alive) return;
          } else if (jc._moved != null) {
            this.log(`【闪电】移动到 ${this.nameOf(this.players[jc._moved])} 的判定区`, 'judge');
          }
        }
      }
      p.judges = p.judges.filter((c) => !c._resolved);
      this.emit();
    }

    // 闪电：使用/判定结算结束后，若实体牌仍在判定区，置入下家的判定区；
    // 下家不是合法目标（已有【闪电】，或【帷幕】对黑色锦囊）则顺延，全场都不合法时留在原判定区。
    moveLightningToNext(p, jc) {
      let seat = this.nextAliveSeat(p.seat);
      let guard = 0;
      while (seat !== p.seat && guard++ < this.players.length) {
        const q = this.players[seat];
        const illegal = q.judges.some((c) => c.name === 'shandian') || (q.skills.includes('weimu') && jc.color === 'black');
        if (!illegal && q.alive) {
          p.judges = p.judges.filter((c) => c.id !== jc.id);
          jc._resolved = false;
          q.judges.push(jc);
          jc._moved = q.seat; // 只记座位号：挂玩家对象会形成循环引用，令 snapshot() 抛错、存档静默失败
          return q;
        }
        seat = this.nextAliveSeat(seat);
      }
      jc._resolved = false;
      jc._moved = null;
      this.log('没有可以接收【闪电】的角色，【闪电】留在原判定区', 'judge');
      return null;
    }

    // 结算完的延时锦囊：移出判定区并进弃牌堆；判定途中已被别的效果拿走的不再处理
    discardDelayed(p, jc) {
      jc._resolved = true;
      if (!p.judges.includes(jc)) return;
      p.judges = p.judges.filter((c) => c !== jc);
      this.toDiscard(jc);
    }

    async delayedTrickJudge(p, jc, successFn, isLightning) {
      const res = await this.judge(p, jc.name);
      jc._judgeCard = res.card;
      const success = successFn(res.card);
      if (isLightning) {
        jc._bad = success;
        if (success) this.discardDelayed(p, jc);
        else if (p.judges.includes(jc)) this.moveLightningToNext(p, jc);
      } else {
        jc._bad = !success;
        this.discardDelayed(p, jc);
      }
      this.emit();
    }

    // 截辎（徐晃，锁定技）：当一名其他角色跳过摸牌阶段后，你摸一张牌。
    // 只在真正的「跳过摸牌阶段」触发（兵粮寸断/神速/巧变/裸衣）；
    // 突袭/慧识/双雄等「放弃摸牌、改为……」不是跳过阶段，不触发；徐晃自己跳过也不触发。
    jieziAfterSkipDraw(skipper) {
      if (!skipper) return;
      for (const q of this.alivePlayers) {
        if (!q || q.seat === skipper.seat || !q.skills || !q.skills.includes('jiezi')) continue;
        this.announceSkill(q, '截辎');
        this.drawCards(q, 1, '截辎');
        this.emit();
      }
    }

    async phaseDraw(p) {
      this.phase = 'draw';
      this.emit();
      await this.pause(350);
      // 单挑先手首轮少摸 1 张：只认首个摸牌阶段；改用突袭 / 裸衣 / 慧识等也算用掉，不能顺延到下一回合
      const duelFirst = this.mode === '1v1' && p.seat === 0 && !p.duelFirstDraw;
      if (duelFirst) p.duelFirstDraw = true;
      const drawN = this.normalDrawCount(p, duelFirst);
      if (p.skip.draw) { this.log(`${this.nameOf(p)} 跳过摸牌阶段`, 'turn'); this.jieziAfterSkipDraw(p); return; }
      await this.skillPhaseHook(p, 'draw');
      if (p.skip.draw) { this.log(`${this.nameOf(p)} 跳过摸牌阶段`, 'turn'); this.jieziAfterSkipDraw(p); return; }
      const handled = await this.skillTrigger('drawPhase', p);
      if (handled) { this.emit(); return; }
      // 裸衣（许褚 Po）：摸牌阶段开始前亮出牌堆顶 3 张，可跳过摸牌并获得其中基本/武器/决斗
      if (p.skills.includes('j_luoyi')) {
        const r = await this.askOption(p, '【裸衣】：是否亮出牌堆顶三张牌？', ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          const cards = [];
          for (let i = 0; i < 3; i++) { if (this.deck.length === 0) this.reshuffle(); if (this.deck.length) cards.push(this.deck.pop()); }
          if (cards.length) {
            const eligible = cards.filter((c) => c.type === 'basic' || (c.type === 'equip' && c.subtype === 'weapon') || c.name === 'juedou');
            this.announceSkill(p, '裸衣', `亮出：${cards.map((c) => this.cardText(c)).join('、')}`);
            this.emit();
            const skip = await this.askOption(p, `【裸衣】：是否跳过摸牌阶段并获得其中 ${eligible.length} 张（基本牌/武器牌/【决斗】）？`, ['yes', 'no'], ['跳过并获得', '不跳过']);
            if (skip === 'yes') {
              for (const c of eligible) { p.hand.push(c); this.afterCardGain(p, [c]); }
              const rest = cards.filter((c) => eligible.indexOf(c) < 0);
              this.toDiscard(rest);
              p.flags = p.flags || {};
              p.flags.luoyiBonus = true;
              // 裸衣已在亮出时播报，这里是同一次发动的后续结算
              this.log(`${this.nameOf(p)} 因【裸衣】获得 ${eligible.length} 张牌，直到下回合开始【杀】/【决斗】伤害 +1`, 'info');
              this.emit();
              this.jieziAfterSkipDraw(p);
              return;
            }
            // 不跳过：按原顺序放回牌堆顶
            for (let i = cards.length - 1; i >= 0; i--) this.deck.push(cards[i]);
          }
        }
      }
      // 袭爵（张虎乐綝）：移除 1 枚“爵”发动突袭
      if (p.skills.includes('j_xijue') && (p.marks.jue || 0) > 0 && this.alivePlayers.some((q) => q.seat !== p.seat && q.hand.length)) {
        const r = await this.askOption(p, `【袭爵】：是否移除 1 枚“爵”（剩余 ${p.marks.jue}）发动【突袭】？`, ['yes', 'no'], ['发动', '不发动']);
        if (r === 'yes') {
          p.marks.jue -= 1;
          if (await this.tuxiPoEffect(p, drawN)) return;
          p.marks.jue += 1; // 未实际发动（选择少摸 0 张）则退回“爵”
        }
      }
      // 突袭（张辽 Po）：少摸任意张牌，获得等量其他角色的各一张手牌
      if (p.skills.includes('j_tuxi')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length > 0);
        if (cands.length) {
          const res = await this.ask(p, {
            type: 'chooseOption', player: p, reason: '是否发动【突袭】？你可以少摸任意张牌，并获得等量其他角色的各一张手牌',
            options: [{ id: 'yes', label: '发动突袭' }, { id: 'no', label: '正常摸牌' }],
          });
          if (res === 'yes' && await this.tuxiPoEffect(p, drawN)) return;
        }
      }
      // 突袭
      if (p.skills.includes('tuxi')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length > 0);
        if (cands.length) {
          const res = await this.ask(p, {
            type: 'chooseOption', player: p, reason: '是否发动【突袭】？放弃摸牌，改为获得至多两名其他角色的各一张手牌',
            options: [{ id: 'yes', label: '发动突袭' }, { id: 'no', label: '正常摸牌' }],
          });
          if (res === 'yes') {
            const t = await this.ask(p, {
              type: 'chooseTargets', player: p, reason: '突袭：选择至多两名有手牌的角色', candidates: cands.map((q) => q.seat), min: 1, max: 2,
            });
            const seats = (t || []).slice(0, 2);
            let told = false;
            for (const s of seats) {
              const q = this.players[s];
              if (q.hand.length) {
                const c = q.hand[this.rand(q.hand.length)];
                q.hand = q.hand.filter((x) => x.id !== c.id);
                p.hand.push(c);
                this.afterCardGain(p, [c]);
                await this.afterLoseCards(q, [c], true);
                if (!told) this.announceSkill(p, '突袭', `获得 ${this.nameOf(q)} 一张手牌`); // 一次发动只报一条，免得语音播两遍
                else this.log(`${this.nameOf(p)} 获得 ${this.nameOf(q)} 一张手牌`, 'info');
                told = true;
              }
            }
            this.emit();
            if (seats.length) return; // 没选目标＝未发动，照常摸牌
          }
        }
      }
      // 慧识（张春华）：改为观看牌堆顶 X 张，获得其中一半，其余置底
      if (p.skills.includes('j_huishi')) {
        const r = await this.askOption(p, '【慧识】：是否改为观看牌堆顶 X 张牌（X=牌堆数个数位），获得其中一半？', ['yes', 'no'], ['发动', '正常摸牌']);
        if (r === 'yes') { await this.huishi(p); this.emit(); return; }
      }
      let n = drawN;
      if (duelFirst) this.log('1 号位首轮摸牌 -1', 'info');
      if (p.skills.includes('yingzi') || p.skills.includes('j_yingzi')) this.announceSkill(p, '英姿', '，多摸一张牌');
      if (p.skills.includes('luoyi')) {
        const res = await this.ask(p, {
          type: 'chooseOption', player: p, reason: '是否发动【裸衣】？少摸一张牌，本回合你的【杀】和【决斗】伤害 +1',
          options: [{ id: 'yes', label: '发动裸衣' }, { id: 'no', label: '正常摸牌' }],
        });
        if (res === 'yes') { n = Math.max(0, n - 1); p.damageBonus = 1; this.announceSkill(p, '裸衣'); }
      }
      // 好施：在本次正常摸牌数上多摸两张，摸完再结算交牌
      const haoshi = await this.skillHaoshiAsk(p);
      if (haoshi) n += 2;
      this.drawCards(p, n, haoshi ? '好施' : '摸牌阶段');
      if (haoshi) await this.skillHaoshiGive(p);
      this.emit();
    }

    // 摸牌阶段的额定摸牌数（地主 / 英姿 +1，3v3 与单挑先手首轮 -1）
    normalDrawCount(p, duelFirst) {
      let n = 2;
      if (this.ddzMode && p.role === 'landlord') n += 1;
      // 原版欢乐33：首轮一号位（先手者，即全局第 1 个回合）摸牌 1 张，其他位置摸牌 2 张
      if (this.mode === '3v3' && this.turnCount === 1) n = 1;
      if (duelFirst) n = Math.max(0, n - 1);
      if (p.skills.includes('yingzi') || p.skills.includes('j_yingzi')) n += 1;
      return n;
    }

    // 突袭（张辽 Po / 袭爵）通用效果：少摸 k 张，获得 k 名角色各一张手牌；total 为本次额定摸牌数
    async tuxiPoEffect(p, total = 2) {
      const cands = this.alivePlayers.filter((q) => q.seat !== p.seat && q.hand.length > 0);
      if (!cands.length) return false;
      const maxK = Math.min(total, cands.length);
      if (maxK <= 0) return false;
      const opts = [];
      for (let k = 1; k <= maxK; k++) opts.push({ id: String(k), label: `少摸 ${k} 张，获得 ${k} 名角色各一张手牌` });
      opts.push({ id: '0', label: '不发动（正常摸牌）' });
      const kr = await this.ask(p, { type: 'chooseOption', player: p, reason: '【突袭】：选择少摸的张数', options: opts });
      const k = Number(kr) || 0;
      if (k <= 0) return false;
      const t = await this.ask(p, { type: 'chooseTargets', player: p, reason: `突袭：选择 ${k} 名有手牌的角色`, candidates: cands.map((q) => q.seat), min: k, max: k });
      if (!(t || []).length) return false; // 取消选目标：视为不发动，正常摸牌
      let got = 0, told = false;
      for (const seat of (t || []).slice(0, k)) {
        const q = this.players[seat];
        if (q && q.hand.length) {
          const c = q.hand[this.rand(q.hand.length)];
          q.hand = q.hand.filter((x) => x.id !== c.id);
          p.hand.push(c);
          this.afterCardGain(p, [c]);
          await this.afterLoseCards(q, [c], true);
          got++;
          if (!told) this.announceSkill(p, '突袭', `获得 ${this.nameOf(q)} 一张手牌`); // 一次发动只报一条，免得语音播两遍
          else this.log(`${this.nameOf(p)} 获得 ${this.nameOf(q)} 一张手牌`, 'info');
          told = true;
        }
      }
      this.drawCards(p, Math.max(0, total - got), '突袭');
      this.emit();
      return true;
    }

    // 慧识（张春华）：观看牌堆顶 X 张（X=牌堆数个数位），获得一半（向下取整），其余置底
    async huishi(p) {
      if (this.deck.length === 0) this.reshuffle();
      const x = this.deck.length % 10;
      const cards = [];
      for (let i = 0; i < x; i++) { const c = this.deck.pop(); if (c) cards.push(c); }
      const gain = Math.floor(cards.length / 2);
      let chosen = [];
      if (gain > 0) {
        const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: `慧识：选择获得其中 ${gain} 张牌`, cards: cards.slice(), min: gain, max: gain });
        chosen = (sel || []).slice(0, gain)
          .map((s2) => (s2 && typeof s2 === 'object' ? s2 : cards.find((c) => c.id === s2)))
          .filter(Boolean);
      }
      const rest = cards.filter((c) => !chosen.some((c2) => c2.id === c.id));
      for (const c of chosen) { p.hand.push(c); this.afterCardGain(p, [c]); }
      if (rest.length) this.deck.unshift(...rest);
      this.announceSkill(p, '慧识', `：观看 ${cards.length} 张，获得 ${chosen.length} 张，其余 ${rest.length} 张置于牌堆底`);
      this.emit();
    }

    async phasePlay(p) {
      this.phase = 'play';
      this.emit();
      await this.skillPhaseHook(p, 'play');
      if (p.skip.play) { this.log(`${this.nameOf(p)} 跳过出牌阶段`, 'turn'); return; }
      let guard = 0;
      while (p.alive && !this.over && !p.skip.play && guard++ < 100) {
        await this.flushHooks(); // 可用动作必须按结算完的手牌来算
        if (!p.alive || this.over || p.skip.play) break;
        const actions = this.buildPlayActions(p);
        const res = await this.ask(p, {
          type: 'play', player: p, actions, reason: '出牌阶段',
        });
        const action = res && res.action ? res.action : res;
        if (!action || action.kind === 'end') break;
        await this.executeAction(p, action);
        p.flags.playActed = true; // 放权是「跳过出牌阶段」，行动过就不能再跳过
        this.emit();
      }
    }

    async phaseDiscard(p) {
      this.phase = 'discard';
      this.emit();
      await this.pause(300);
      await this.skillPhaseHook(p, 'discard');
      if (p.skip.discard) { this.log(`${this.nameOf(p)} 跳过弃牌阶段`, 'turn'); return; }
      // 克己：未于出牌阶段使用/打出过【杀】时自动跳过弃牌阶段（不再弹窗询问）
      if (p.skills.includes('keji') && !p.flags.noSkills && p.slashCount === 0 && !p.flags.usedSha) {
        this.announceSkill(p, '克己', `，跳过弃牌阶段`);
        return;
      }
      let limit = Math.max(0, p.hp);
      // 英姿（周瑜 Po）：手牌上限为体力上限
      if (p.skills.includes('j_yingzi')) limit = Math.max(0, p.maxHp);
      // 洛神（甄姬 Po）：本回合以此法获得的牌不计入手牌上限
      if (p.skills.includes('j_luoshen') && Array.isArray(p.flags.luoshenIds)) {
        limit += p.hand.filter((c) => p.flags.luoshenIds.indexOf(c.id) >= 0).length;
      }
      // 集智（黄月英 Po）：本回合手牌上限 +X
      if (p.skills.includes('j_jizhi') && p.flags.jizhiLimit) limit += p.flags.jizhiLimit;
      // 清俭：令当前回合角色本回合手牌上限 +X
      if (p.flags.qingjianLimit) limit += p.flags.qingjianLimit;
      // 宴戏：本回合以此法获得的牌不计入手牌上限
      if (Array.isArray(p.flags.yanxiIds)) limit += p.hand.filter((c) => p.flags.yanxiIds.indexOf(c.id) >= 0).length;
      if (p.skills.includes('xueyi')) limit += 2 * this.alivePlayers.filter((q) => q.kingdom === '群' && q.seat !== p.seat).length;
      p.lastDiscarded = [];
      p.flags.discardPhaseHandLost = 0;
      const over = p.hand.length - limit;
      if (over > 0) {
        const cards = await this.ask(p, {
          type: 'chooseCards', player: p, reason: `弃牌阶段：请弃置 ${over} 张手牌`,
          cards: p.hand.slice(), min: over, max: over, from: 'hand',
        });
        const chosen = (cards || []).slice(0, over);
        const moved = this.removeFromHand(p, chosen.map((c) => c.id));
        this.toDiscard(moved);
        p.lastDiscarded = moved.slice();
        this.log(`${this.nameOf(p)} 弃置了 ${moved.length} 张牌`, 'discard');
        p.flags.discardPhaseHandLost = (p.flags.discardPhaseHandLost || 0) + moved.length;
        await this.afterLoseCards(p, moved, true);
      }
      this.emit();
      // 琴音：弃牌阶段结束时，若本阶段累计弃置≥2 张手牌
      if (p.alive && !this.over && typeof this.shenQinyinEnd === 'function') {
        await this.shenQinyinEnd(p);
      }
      await this.guzhengEnd(p);
    }

    // 固政（张昭张纮）：同为「弃牌阶段结束时」，排在当前回合角色自己的琴音之后，其余持有者按座次询问
    async guzhengEnd(p) {
      for (const gz of this.aliveOrder(p.seat)) {
        if (this.over || !p.alive) return;
        if (!gz.alive || !gz.skills.includes('guzheng') || (gz.flags && gz.flags.noSkills)) continue;
        // 弃牌后的钩子可能已把牌洗回牌堆或取走，只能处理仍在弃牌堆里的
        const inPile = () => (p.lastDiscarded || []).filter((c) => this.discardPile.includes(c));
        if (!inPile().length) return;
        const r = await this.askOption(gz, `【固政】：是否令 ${this.nameOf(p)} 获得其中一张，其余归你？`, ['yes', 'no'], ['发动', '放弃']);
        const moved = inPile();
        if (r !== 'yes' || !moved.length) continue;
        const sel = await this.ask(gz, { type: 'chooseCards', player: gz, reason: `固政：选择交给 ${this.nameOf(p)} 的一张牌`, cards: moved.slice(), min: 1, max: 1 });
        const give = (sel && sel.length && moved.find((c) => c.id === sel[0].id)) || moved[0];
        this.discardPile = this.discardPile.filter((c) => !moved.includes(c));
        p.hand.push(give);
        this.afterCardGain(p, [give]);
        for (const c of moved) if (c !== give) { gz.hand.push(c); this.afterCardGain(gz, [c]); }
        this.announceSkill(gz, '固政', `：${this.cardText(give)} 还给 ${this.nameOf(p)}，其余 ${moved.length - 1} 张归自己`);
        this.emit();
      }
    }

    async phaseEnd(p) {
      this.phase = 'end';
      this.emit();
      await this.pause(300);
      await this.skillTrigger('endPhase', p);
      await this.fireHook('phaseEnd', p);
      if (p.alive && p.flags.fangquan != null && p.flags.fangquan >= 0) {
        let t = this.players[p.flags.fangquan];
        // 官方在回合结束时才指定目标：预选的角色已阵亡时可另选一名
        const others = this.aliveOrder(p.seat);
        if (t && !t.alive && p.hand.length && others.length) {
          const ts = await this.ask(p, { type: 'chooseTargets', player: p, reason: '放权：原目标已阵亡，另选一名角色获得额外回合', candidates: others.map((q) => q.seat), min: 1, max: 1 });
          t = (ts && this.players[ts[0]]) || t;
        }
        if (t && t.alive && p.hand.length) {
          const r = await this.askOption(p, `【放权】：是否弃置一张手牌，令 ${this.nameOf(t)} 获得额外回合？`, ['yes', 'no'], ['发动', '放弃']);
          if (r === 'yes') {
            const sel = await this.ask(p, { type: 'chooseCards', player: p, reason: '放权：弃置一张手牌，令目标获得额外回合', cards: p.hand.slice(), min: 1, max: 1 });
            const c = sel && sel.length ? this.findCard(p, sel[0].id) : null;
            if (c) {
              p.hand = p.hand.filter((x) => x.id !== c.id);
              this.toDiscard([c]);
              await this.afterLoseCards(p, [c], true);
              this.extraTurnSeat = t.seat;
              this.announceSkill(p, '放权', `，${this.nameOf(t)} 将获得额外回合`);
            }
          }
        } else if (t && t.alive) {
          this.log(`【放权】${this.nameOf(p)} 没有手牌可弃，无法令 ${this.nameOf(t)} 获得额外回合`, 'info');
        }
        p.flags.fangquan = -1;
      }
      if (p.alive && !p.flags.noSkills && p.skills.includes('biyue')) {
        this.drawCards(p, 1, '闭月');
        this.announceSkill(p, '闭月', `摸一张牌`);
      }
      if (p.alive && p.skills.includes('j_biyue')) {
        const n = p.hand.length === 0 ? 2 : 1;
        this.drawCards(p, n, '闭月');
        this.announceSkill(p, '闭月', `摸 ${n} 张牌`);
      }
      // 泰然（司马师）：结束阶段回复所有体力，手牌摸至体力上限
      if (p.alive && p.skills.includes('j_tairan')) {
        const real = await this.recover(p, Math.max(0, p.maxHp - p.hp), p, '泰然');
        const want = Math.max(0, p.maxHp - p.hand.length);
        const drawn = want > 0 ? this.drawCards(p, want, '泰然') : [];
        p.flags = p.flags || {};
        p.flags.tairan = { hp: real, ids: (drawn || []).map((c) => c.id) };
        this.announceSkill(p, '泰然', `回复 ${real} 点体力并摸 ${(drawn || []).length} 张牌`);
        this.emit();
      }
      // 筹伐（司马昭）：效果持续到目标回合结束
      if (p.marks && p.marks.choufaType) delete p.marks.choufaType;
      // 谦逊：回合结束时将移出游戏的手牌移回
      await this.returnExile();
      this.emit();
    }

    // ---------------- 判定 ----------------
    async judge(who, reason) {
      if (this.deck.length === 0) this.reshuffle();
      let phys = this.deck.pop();
      if (!phys) { phys = { id: -1, name: '无', suit: 'spade', rank: 1, color: 'black' }; }
      // 红颜等改花色技能只影响本次判定视图，不改写牌堆里的实体牌
      let card = this.effCard(who, phys);
      const reasonKey = CARDS[reason] ? reason : Object.keys(CARDS).find((k) => CARDS[k].pinyin === reason);
      const reasonLabel = reasonKey ? CARDS[reasonKey].name : reason;
      this.log(`${this.nameOf(who)} 判定（${reasonLabel}）：${this.cardText(card)}`, 'judge');
      // 结构化判定事件：不依赖日志文本解析，延时锦囊/八卦/铁骑都走同一浮层
      this.recent.push({
        kind: 'judge', seat: who.seat,
        reason: reasonLabel,
        who: this.nameOf(who),
        card: { name: card.name, suit: card.suit, rank: card.rank, color: card.color },
      });
      if (this.recent.length > 200) this.recent.shift();
      this.emit();
      // 鬼才 / 鬼道：每名有此技能的角色各获得一次改判机会
      const canGuicai = (q) => {
        if (q.flags && q.flags.noSkills) return false;
        if (q.skills.includes('guicai') && q.hand.length) return true;
        if (q.skills.includes('j_guicai') && (q.hand.length || Object.values(q.equips).filter(Boolean).length)) return true;
        if (q.skills.includes('guidao')) {
          const pool = [...q.hand, ...Object.values(q.equips).filter(Boolean)];
          return pool.some((c) => this.colorOf(q, c) === 'black');
        }
        return false;
      };
      // 同一时机多名角色：从当前回合角色起按座次依次询问
      for (const guicai of this.aliveOrder(this.currentSeat, true)) {
        if (!guicai.alive || !canGuicai(guicai)) continue;
        const replaced = await this.skillGuicai(guicai, who, card, reason);
        if (replaced) {
          const usedSkill = this._judgeSkill;
          // 「代替」（鬼才）：原判定牌进弃牌堆；「替换」（鬼道）：发动者获得原判定牌
          if (usedSkill === '鬼道' && guicai.alive && phys.id >= 0) this.gainSpecific(guicai, phys, true);
          else this.toDiscard(phys);
          phys = replaced;
          card = this.effCard(who, replaced); // 改判后的牌同样按判定者的【红颜】等视为花色
          this.announceSkill(guicai, usedSkill, `：判定牌改为 ${this.cardText(card)}`);
          this.emit();
        }
      }
      // 颂威：魏势力角色判定为黑色，曹丕主公摸一张
      const songweiLord = this.lord;
      if (songweiLord && songweiLord.alive && !songweiLord.flags.noSkills && songweiLord.skills.includes('songwei') && who.alive && who.kingdom === '魏' && who.seat !== songweiLord.seat && card.color === 'black') {
        const r = await this.askOption(who, `【颂威】：是否令主公 ${this.nameOf(songweiLord)} 摸一张牌？`, ['yes', 'no'], ['发动', '放弃']);
        if (r === 'yes') {
          this.drawCards(songweiLord, 1, '颂威');
          this.announceSkill(songweiLord, '颂威', `，因 ${this.nameOf(who)} 的黑色判定摸一张牌`);
        }
      }
      await this.fireHook('judge', who, card, reason);
      // 天妒
      if (who.alive && !who.flags.noSkills && who.skills.includes('tiandu') && phys.id !== -1) {
        const res = await this.ask(who, {
          type: 'chooseOption', player: who, reason: '是否发动【天妒】获得此判定牌？',
          options: [{ id: 'yes', label: '获得判定牌' }, { id: 'no', label: '放弃' }],
        });
        if (res === 'yes') {
          who.hand.push(phys);
          this.afterCardGain(who, [phys]);
          this.announceSkill(who, '天妒', `获得判定牌`);
          this.emit();
          return { card, phys, gained: true };
        }
      }
      this.toDiscard(phys);
      return { card, phys, gained: false };
    }

    // ---------------- 伤害 / 回复 / 濒死 ----------------
    async recover(p, amount, source, reason = '') {
      if (!p.alive) return 0;
      // 救援（孙权 Po，主公技）：其他吴势力角色于其回合内回复体力时，若其体力≥主公，可改为令主公回复1并摸一张
      if (amount > 0 && p.hp < p.maxHp && !this._inJiuyuan && p.kingdom === '吴' && p.role !== 'lord' && this.currentSeat === p.seat) {
        const jl = this.lord;
        if (jl && jl.alive && !jl.flags.noSkills && jl.role === 'lord' && jl.skills.includes('j_jiuyuan') && p.hp >= jl.hp) {
          const r = await this.askOption(p, `【救援】：是否改为令主公 ${this.nameOf(jl)} 回复 1 点体力，然后你摸一张牌？`, ['yes', 'no'], ['发动', '不发动']);
          if (r === 'yes') {
            this._inJiuyuan = true;
            await this.recover(jl, 1, jl, '救援');
            this._inJiuyuan = false;
            this.drawCards(p, 1, '救援');
            this.announceSkill(p, '救援', `，令主公 ${this.nameOf(jl)} 回复 1 点体力并摸一张牌`);
            this.emit();
            return 0;
          }
        }
      }
      const before = p.hp;
      p.hp = Math.min(p.maxHp, p.hp + amount);
      const real = p.hp - before;
      if (real > 0) { this.trimBuqu(p); this.log(`${this.nameOf(p)} 回复 ${real} 点体力${reason ? '（' + reason + '）' : ''}`, 'heal'); }
      this.emit();
      return real;
    }

    // 体力上限减少统一入口（复核13 G1）
    // 官方规则：减体力上限后体力值不能超过新的上限；体力上限减到 0 的角色立即死亡（不是濒死求桃）。
    // 旧写法 `p.maxHp = Math.max(1, p.maxHp - 1)` 既不会把 hp 压到新上限，也永远减不到 0，故统一走这里。
    // source 可为造成变化的角色或技能名，仅用于死亡归因。
    async loseMaxHp(p, n, source = null) {
      if (!p || !p.alive) return 0;
      const dec = Math.max(0, Number(n) || 0);
      if (!dec) return 0;
      const before = p.maxHp;
      p.maxHp = Math.max(0, p.maxHp - dec);
      if (p.hp > p.maxHp) p.hp = p.maxHp;
      this.emit();
      if (p.maxHp <= 0) {
        p.hp = 0;
        this.emit();
        const killer = source && typeof source === 'object' && source !== p && source.seat != null ? source : null;
        await this.kill(p, killer);
      }
      return before - p.maxHp;
    }

    async loseHp(p, amount, reason = '') {
      if (!p.alive) return;
      p.hp -= amount;
      this.log(`${this.nameOf(p)} 失去 ${amount} 点体力${reason ? '（' + reason + '）' : ''}`, 'damage');

      // 诈降（黄盖 Po，锁定技）：失去 1 点体力后摸三张牌；出牌阶段额外获得本回合杀强化
      if (p.alive && p.skills.includes('j_zhaxiang') && amount > 0) {
        this.drawCards(p, 3 * amount, '诈降'); // 每失去 1 点体力摸三张
        if (this.phase === 'play' && this.currentSeat === p.seat) {
          p.flags = p.flags || {};
          p.flags.zhaxiang = true;
          p.flags.zhaxiangCount = (p.flags.zhaxiangCount || 0) + amount;
          this.announceSkill(p, '诈降', `：本回合【杀】次数 +${p.flags.zhaxiangCount}，红色【杀】无距离限制且不能被抵消`);
        } else {
          this.announceSkill(p, '诈降', `摸 ${3 * amount} 张牌`);
        }
        this.emit();
      }
      if (p.hp <= 0) await this.dying(p, null);
      // 失去体力同样会致死：濒死未被救回且无【不屈】豁免时须阵亡
      if (p.hp <= 0 && p.alive && !this.buquSafe(p)) await this.kill(p, null);
    }

    async damage(opts) {
      const { source, target, amount = 1, nature = 'normal', card = null, reason = '' } = opts;
      if (!target.alive || this.over) return 0;
      // 共济（限定技，斗地主农民）：队友受到伤害时，可弃一张牌将伤害转移给自己
      if (!opts.noGongji && this.ddzMode && target.role === 'farmer') {
        const mate = this.alivePlayers.find((q) => q.role === 'farmer' && q.seat !== target.seat && q.skills.includes('gongji') && !q.once.gongji && this.selectableCards(q).length);
        if (mate) {
          const r = await this.askOption(mate, `【共济（限定技）】：是否弃置一张牌，代替 ${this.nameOf(target)} 受到此次伤害？`, ['yes', 'no'], ['发动', '不发动']);
          if (r === 'yes') {
            const pool = this.selectableCards(mate);
            const sel = await this.ask(mate, { type: 'chooseCards', player: mate, reason: '共济：弃置一张牌', cards: pool, min: 1, max: 1 });
            const c = sel && sel.length ? this.findCard(mate, sel[0].id) : null;
            if (c) {
              mate.once.gongji = true;
              const inHand = mate.hand.some((x) => x.id === c.id);
              this.removeAnyCard(mate, c.id);
              this.toDiscard([c]);
              await this.afterLoseCards(mate, [c], inHand, false, !inHand);
              await this.juzhongAfterDiscard(mate);
              this.announceSkill(mate, '共济', `弃置 ${this.cardText(c)}，代替 ${this.nameOf(target)} 受到此伤害`);
              this.emit();
              return await this.damage({ source, target: mate, amount, nature, card, reason: reason || '共济', noGongji: true });
            }
          }
        }
      }
      // 天香（3.7.4 list6.sgs spell[a=382] 新版）：受到伤害时，可弃置一张红桃手牌，
      // 防止此伤害并选择一名其他角色，由小乔选择令其：
      // 1.受到伤害来源的 1 点伤害并摸 X 张牌（X=其已损失体力值，至多 5）；
      // 2.失去 1 点体力并获得小乔弃置的牌。
      if (!target.flags.noSkills && target.skills.includes('tianxiang') && !opts.noTianxiang && target.hand.some((c) => this.suitOf(target, c) === 'heart')) {
        const cands = this.alivePlayers.filter((q) => q.seat !== target.seat);
        if (cands.length) {
          const r = await this.ask(target, {
            type: 'chooseOption', player: target,
            reason: '是否发动【天香】弃一张红桃手牌，防止此伤害并选择一名其他角色？',
            options: [{ id: 'yes', label: '发动天香' }, { id: 'no', label: '承受伤害' }],
          });
          if (r === 'yes') {
            const hearts = target.hand.filter((c) => this.suitOf(target, c) === 'heart');
            const sel = await this.ask(target, { type: 'chooseCards', player: target, reason: '天香：弃置一张红桃手牌', cards: hearts, min: 1, max: 1 });
            const c = sel && sel.length ? target.hand.find((x) => x.id === sel[0].id) : null;
            if (c) {
              target.hand = target.hand.filter((x) => x !== c);
              this.toDiscard([c]);
              await this.afterLoseCards(target, [c], true);
              const ts = await this.ask(target, { type: 'chooseTargets', player: target, reason: '天香：选择一名其他角色', candidates: cands.map((q) => q.seat), min: 1, max: 1, must: true });
              const to = ts && this.players[ts[0]];
              if (to) {
                const mode = await this.ask(target, {
                  type: 'chooseOption', player: target,
                  reason: `天香：令 ${this.nameOf(to)} 受到 1 点伤害并摸已损失体力张牌，或失去 1 点体力并获得弃置的牌`,
                  options: [
                    { id: '1', label: '受伤并摸牌' },
                    { id: '2', label: '失去体力并得牌' },
                  ],
                });
                this.announceSkill(target, '天香', mode === '2'
                  ? `防止伤害，令 ${this.nameOf(to)} 失去 1 点体力并获得弃置的 ${this.cardText(c)}`
                  : `防止伤害，令 ${this.nameOf(to)} 受到伤害来源的 1 点伤害并摸X张牌`);
                if (mode === '2') {
                  await this.loseHp(to, 1, '天香');
                  if (to.alive) this.gainSpecific(to, c, true);
                } else {
                  await this.damage({ source, target: to, amount: 1, reason: '天香' });
                  const lost = Math.max(0, Math.min(5, to.maxHp - to.hp));
                  if (to.alive && lost > 0) this.drawCards(to, lost, '天香');
                }
                this.emit();
                return 0;
              }
            }
          }
        }
      }
      // 地契：受到伤害时，可以弃置此牌防止本次伤害（离开防具栏即销毁）
      if (this.ddzMode && this.armorOf(target) && this.armorOf(target).name === 'diqi') {
        const dq = await this.askOption(target, '【地契】：是否弃置此牌，防止本次伤害？', ['yes', 'no'], ['发动', '不发动']);
        if (dq === 'yes') {
          const card = target.equips.armor;
          target.equips.armor = null;
          this.destroyCard(card);
          this.announceSkill(target, '地契', `防止了本次伤害`);
          this.emit();
          return 0;
        }
      }
      let amt = amount;
      // 藤甲：火焰伤害 +1；白银狮子：伤害至多 1
      if (this.armorOf(target)) {
        const an = this.armorOf(target).name;
        if (opts.ignoreArmor) { /* 青釭剑：无视防具 */ }
        else if (an === 'tengjia' && nature === 'fire') { amt += 1; this.log('【藤甲】火焰伤害 +1', 'info'); }
        if (!opts.ignoreArmor && an === 'baiyinshizi' && amt > 1) { amt = 1; this.log('【白银狮子】将伤害减至 1 点', 'info'); }
      }
      // 夷灭（司马师）：造成伤害时可失去 1 点体力令伤害 +X，伤害后目标回复 X
      let yimieHeal = 0;
      if (source && source.alive && target !== source && !source.flags.noSkills && source.skills.includes('j_yimie')) {
        source.flags = source.flags || {};
        const x = Math.max(0, target.hp - amt);
        if (x > 0 && source.flags.yimieTurn !== this.turnCount) {
          const r = await this.askOption(source, `【夷灭】：是否失去 1 点体力，令此伤害 +${x}（造成伤害后目标回复 ${x} 点）？`, ['yes', 'no'], ['发动', '放弃']);
          if (r === 'yes') {
            source.flags.yimieTurn = this.turnCount;
            this.announceSkill(source, '夷灭', `，令此伤害 +${x}`);
            await this.loseHp(source, 1, '夷灭');
            if (source.alive) { amt += x; yimieHeal = x; }
          }
        }
      }
      // 狂骨的距离在扣减体力之前计算（目标可能因此次伤害阵亡或触发【义从】）
      const preDist = source && source.alive ? this.distance(source, target) : null;
      target.hp -= amt;
      // 本回合造成过伤害（诛害/袭爵等“结束阶段”判定用）：只记录当前回合角色在其自己回合内造成的伤害
      if (source && source.alive && this.currentSeat === source.seat) {
        source.flags = source.flags || {};
        source.flags.dealtDamage = true;
        source.flags.damageCount = (source.flags.damageCount || 0) + amt;
      }
      this.stats.damage[source ? source.seat : -1] = (this.stats.damage[source ? source.seat : -1] || 0) + amt;
      this.log(`${source ? this.nameOf(source) + ' 对 ' : ''}${this.nameOf(target)} 造成 ${amt} 点${nature === 'thunder' ? '雷电' : nature === 'fire' ? '火焰' : ''}伤害${card ? '（' + (CARDS[card.name] ? CARDS[card.name].name : card.name) + '）' : ''}`, 'damage');
      this.recent.push({ kind: 'damage', seat: target.seat, amount: amt, nature });
      this.emit();
      await this.pause(180);
      // 濒死/阵亡结算优先于“受到伤害后”技能：
      // 先求桃（可能被救回），未救回则阵亡；已阵亡角色不得再发动任何技能。
      if (target.hp <= 0 && target.alive) await this.dying(target, source);
      if (target.hp <= 0 && target.alive && !this.buquSafe(target)) await this.kill(target, source);
      if (yimieHeal > 0 && target.alive && !this.over) await this.recover(target, yimieHeal, source, '夷灭');
      // 此时仍存活（未致死 / 被救回 / 不屈）才结算自身“受到伤害后”技能；
      // 伤害来源与第三方的触发在 afterDamage 内单独处理，不要求目标存活。
      await this.afterDamage(source, target, amt, card, nature, preDist);
      await this.flushHooks();
      this.checkWin();
      // 铁索连环：属性伤害在横置角色间传导；无论是否有其他横置角色，
      // 受到属性伤害的横置角色都应在本轮结算后重置（官方“横置→重置”）。
      if (!opts.chain && nature !== 'normal' && target.chained && !this.over) {
        const chained = this.alivePlayers.filter((q) => q.chained);
        const others = chained.filter((q) => q !== target);
        if (others.length) this.log('【铁索连环】属性伤害开始传导', 'info');
        // 先把所有横置角色重置，避免递归传导/二次触发
        chained.forEach((q) => { q.chained = false; });
        target.chained = false;
        for (const q of others) {
          if (!q.alive) continue;
          await this.damage({ source, target: q, amount: amt, nature, card, chain: true });
        }
      }
      return amt;
    }

    // 激将（界刘备）：其他蜀势力角色于其回合外使用/打出/替主公使用【杀】后，可令主公摸一张牌（每回合限一次）
    async jijiangReward(ally) {
      if (!ally || !ally.alive) return;
      const lord = this.lord;
      if (!lord || !lord.alive || lord.seat === ally.seat) return;
      if (lord.flags && lord.flags.noSkills) return;
      if (!lord.skills || !lord.skills.includes('j_jijiang')) return;
      if (ally.kingdom !== '蜀') return;
      if (this.currentSeat === ally.seat) return; // 仅“于其回合外”
      lord.flags = lord.flags || {};
      if (lord.flags.jijiangTurn === this.turnCount) return;
      const r = await this.askOption(ally, `【激将】：是否令主公 ${this.nameOf(lord)} 摸一张牌？`, ['yes', 'no'], ['发动', '放弃']);
      if (r === 'yes') {
        lord.flags.jijiangTurn = this.turnCount;
        this.drawCards(lord, 1, '激将');
        this.log(`${this.nameOf(ally)} 响应【激将】，${this.nameOf(lord)} 摸一张牌`, 'skill');
        this.emit();
      }
    }

    // 护驾（曹操 Po，主公技）：其他魏势力角色于其回合外使用/打出【闪】后，可令主公摸一张（每回合一次）
    async hujiaReward(ally) {
      if (!ally || !ally.alive) return;
      const lord = this.lord;
      if (!lord || !lord.alive || lord.seat === ally.seat) return;
      if (lord.flags && lord.flags.noSkills) return;
      if (!lord.skills || !lord.skills.includes('j_hujia')) return;
      if (ally.kingdom !== '魏') return;
      if (this.currentSeat === ally.seat) return; // 仅于其回合外
      lord.flags = lord.flags || {};
      if (lord.flags.hujiaTurn === this.turnCount) return;
      const r = await this.askOption(ally, `【护驾】：是否令主公 ${this.nameOf(lord)} 摸一张牌？`, ['yes', 'no'], ['发动', '放弃']);
      if (r === 'yes') {
        lord.flags.hujiaTurn = this.turnCount;
        this.drawCards(lord, 1, '护驾');
        this.log(`${this.nameOf(ally)} 响应【护驾】，${this.nameOf(lord)} 摸一张牌`, 'skill');
        this.emit();
      }
    }

    // 谦逊（陆逊 Po）：所有手牌移出游戏直到回合结束
    async qianxunExile(p) {
      if (!p || !p.alive || !p.hand.length) return false;
      const r = await this.askOption(p, '【谦逊】：是否将所有手牌移出游戏直到回合结束？', ['yes', 'no'], ['发动', '不发动']);
      if (r !== 'yes') return false;
      p.marks = p.marks || {};
      const exiled = p.hand.slice();
      p.marks.exile = (p.marks.exile || []).concat(exiled);
      p.hand = [];
      // 官方（界）谦逊：把所有手牌扣置于武将牌上——这是「失去手牌」，
      // 因此会触发连营（失去最后的手牌/没有手牌），X 为此次扣置的张数。
      await this.afterLoseCards(p, exiled, true);
      this.announceSkill(p, '谦逊', `，将手牌移出游戏直到回合结束`);
      this.emit();
      return true;
    }

    async returnExile() {
      for (const q of this.players) {
        if (!q.marks || !Array.isArray(q.marks.exile) || !q.marks.exile.length) continue;
        const cards = q.marks.exile;
        q.marks.exile = [];
        if (q.alive) { q.hand.push(...cards); this.afterCardGain(q, cards); this.log(`${this.nameOf(q)} 的【谦逊】手牌移回`, 'skill'); }
        else this.toDiscard(cards);
      }
      this.emit();
    }

    // 冲阵（SP 赵云）：发动龙胆时，可获得对方一张手牌
    async chongzhenGain(p, opponent) {
      if (!p || !p.alive || !p.skills || !p.skills.includes('j_chongzhen')) return;
      if (!opponent || !opponent.alive || !opponent.hand.length) return;
      const r = await this.askOption(p, `【冲阵】：是否获得 ${this.nameOf(opponent)} 的一张手牌？`, ['yes', 'no'], ['发动', '放弃']);
      if (r !== 'yes') return;
      const c = opponent.hand[this.rand(opponent.hand.length)];
      if (!c) return;
      opponent.hand = opponent.hand.filter((x) => x.id !== c.id);
      await this.afterLoseCards(opponent, [c], true);
      p.hand.push(c);
      this.afterCardGain(p, [c]);
      this.announceSkill(p, '冲阵', `获得 ${this.nameOf(opponent)} 一张手牌`);
      this.emit();
    }

    async afterDamage(source, target, amount, card, nature, preDist) {
      if (this.over) return;
      await this.fireHook('damageDealt', source, target, amount, card, nature);
      await this.fireHook('damaged', target, source, amount, card, nature);
      // 受伤害角色自身的“受到伤害后”技能：仅在其存活（未因本次伤害阵亡）时触发。
      // 致命伤害的流程为：伤害 → 濒死求桃 → 未救回则 kill(alive=false) → 才轮到受伤后技能。
      if (target.alive) await this.afterDamageSelf(target, source, amount, card, nature);
      // —— 伤害来源 / 第三方的“造成伤害后”技能：不要求目标存活 ——
      // 狂骨：对距离 1 内角色每造成 1 点伤害后回复 1 点
      if (source && source.alive && source.skills.includes('kuanggu') && (preDist == null ? this.distance(source, target) : preDist) <= 1) {
        const points = Math.max(1, Number(amount) || 1);
        await this.recover(source, points, source, '狂骨');
        this.announceSkill(source, '狂骨', `，回复 ${points} 点体力`);
      }
      // 趫猛（公孙瓒）：使用【杀】造成伤害后，可弃置目标区域里的一张牌；若为坐骑牌则获得之
      if (source && source.alive && target.alive && !source.flags.noSkills && this.allCardsOf(target).length && source.skills.includes('qiaomeng') && card && ['sha', 'huosha', 'leisha'].includes(card.name)) {
        const r = await this.askOption(source, `【趫猛】：是否弃置 ${this.nameOf(target)} 区域里的一张牌？`, ['yes', 'no'], ['发动', '放弃']);
        if (r === 'yes') {
          const equipBefore = Object.values(target.equips).filter(Boolean);
          const handBefore = target.hand.length;
          const judgeBefore = (target.judges || []).slice();
          const picked = await this.pickCardFrom(target, source, { zones: ['hand', 'equip', 'judge'], reason: '趫猛：弃置其区域里的一张牌' });
          if (picked) {
            if (picked.type === 'equip' && ['offhorse', 'defhorse'].includes(picked.subtype)) {
              this.gainSpecific(source, picked);
              this.announceSkill(source, '趫猛', `获得 ${this.nameOf(target)} 的坐骑 ${this.cardText(picked)}`);
            } else {
              this.toDiscard([picked]);
              // 装备已在 pickCardFrom 内触发，避免枭姬双触发
              if (equipBefore.indexOf(picked) < 0) await this.afterLoseCards(target, [picked], target.hand.length === handBefore - 1, judgeBefore.indexOf(picked) >= 0);
              this.announceSkill(source, '趫猛', `弃置 ${this.nameOf(target)} 的 ${this.cardText(picked)}`);
            }
            this.emit();
          }
        }
      }
      // 利驭（吕布 Po）：杀造成伤害后获得其区域一张牌；非装备其摸一张，装备则视为对另一方使用决斗
      if (source && source.alive && target.alive && source !== target && !source.flags.noSkills && this.allCardsOf(target).length && source.skills.includes('j_liyu') && card && ['sha', 'huosha', 'leisha'].includes(card.name)) {
        const r = await this.askOption(source, `【利驭】：是否获得 ${this.nameOf(target)} 区域里的一张牌？`, ['yes', 'no'], ['发动', '放弃']);
        if (r === 'yes') {
          const equipBefore = Object.values(target.equips).filter(Boolean);
          const handBefore = target.hand.length;
          const judgeBefore = (target.judges || []).slice();
          const picked = await this.pickCardFrom(target, source, { zones: ['hand', 'equip', 'judge'], reason: '利驭：获得其区域里的一张牌' });
          if (picked) {
            this.gainSpecific(source, picked);
            if (equipBefore.indexOf(picked) < 0) await this.afterLoseCards(target, [picked], target.hand.length === handBefore - 1, judgeBefore.indexOf(picked) >= 0);
            this.announceSkill(source, '利驭', `获得 ${this.nameOf(target)} 的 ${this.cardText(picked)}`);
            if (picked.type !== 'equip') {
              this.drawCards(target, 1, '利驭');
              this.log(`${this.nameOf(target)} 因【利驭】摸一张牌`, 'skill');
            } else {
              const cands = this.alivePlayers.filter((q) => q.seat !== source.seat && q.seat !== target.seat && !(q.skills.includes('kongcheng') && !q.hand.length)).map((q) => q.seat);
              if (cands.length) {
                const ts = await this.ask(target, { type: 'chooseTargets', player: target, reason: '利驭：选择另一名角色，吕布视为对其使用【决斗】', candidates: cands, min: 1, max: 1, must: true });
                const victim = ts && this.players[ts[0]];
                if (victim && victim.alive) {
                  const vc = { id: -24, name: 'juedou', type: 'trick', subtype: null, nature: 'normal', suit: 'none', rank: 0, color: 'none', cards: [] };
                  this.putTable(vc, source);
                  await this.useAsDuel(source, vc, victim);
                  this.table = this.table.filter((c) => c !== vc);
                }
              }
            }
            this.emit();
          }
        }
      }
      // 潜心（徐庶，觉醒技）：造成伤害后若已受伤，减少 1 点体力上限并获得“荐言”
      if (source && source.alive && !source.flags.noSkills && source.skills.includes('qianxin') && !source.once.qianxin && source.hp < source.maxHp) {
        { // 觉醒技：满足条件必须觉醒，不询问
          source.once.qianxin = true;
          source.skills = source.skills.filter((s) => s !== 'qianxin');
          if (!source.skills.includes('jianyan')) source.skills.push('jianyan');
          await this.loseMaxHp(source, 1, '潜心');
          if (source.alive) {
            this.announceSkill(source, '潜心', `觉醒，体力上限 -1，获得【荐言】`);
            this.emit();
          }
        }
      }
      // 悲歌：任意角色受到【杀】伤害后，蔡文姬可发动
      if (card && ['sha', 'huosha', 'leisha'].includes(card.name)) {
        for (const q of this.aliveOrder(this.currentSeat, true)) {
          if (this.over || !target.alive) break; // 受伤角色已阵亡，没有可判定的对象
          if (!q.alive || !q.skills.includes('beige') || q.flags.noSkills) continue;
          if (!this.selectableCards(q).length) continue;
          const r = await this.askOption(q, `【悲歌】：是否弃一张牌令 ${this.nameOf(target)} 判定？`, ['yes', 'no'], ['发动', '放弃']);
          if (r !== 'yes') continue;
          const sel = await this.ask(q, { type: 'chooseCards', player: q, reason: '悲歌：弃置一张牌', cards: this.selectableCards(q), min: 1, max: 1 });
          if (!sel || !sel.length) continue;
          const moved = this.removeAnyCard(q, sel[0].id);
          if (moved) { this.toDiscard([moved]); await this.afterLoseCards(q, [moved]); }
          const j = await this.judge(target, '悲歌');
          const su = j.card.suit;
          this.announceSkill(q, '悲歌', `：令 ${this.nameOf(target)} 判定为 ${this.cardText(j.card)}`);
          if (su === 'heart') await this.recover(target, 1, q, '悲歌');
          else if (su === 'diamond') this.drawCards(target, 2, '悲歌');
          else if (su === 'club' && source && source.alive) {
            // 由伤害来源选择弃置两张牌（手牌或装备）
            const pool = this.selectableCards(source);
            const n = Math.min(2, pool.length);
            if (n > 0) {
              const sel = await this.ask(source, { type: 'chooseCards', player: source, reason: `悲歌：弃置 ${n} 张牌`, cards: pool, min: n, max: n });
              // 强制弃置：选择不足时按顺序补满
              const ids = Array.from(new Set((sel || []).concat(pool).filter((x) => pool.some((c) => c.id === x.id)).map((x) => x.id))).slice(0, n);
              const picked = ids.map((id) => this.removeAnyCard(source, id)).filter(Boolean);
              this.toDiscard(picked);
              await this.afterLoseCards(source, picked);
              this.log(`${this.nameOf(source)} 因【悲歌】弃置 ${picked.length} 张牌`, 'info');
            }
          } else if (su === 'spade' && source && source.alive) source.flipped = !source.flipped; // 翻面：背面朝上的翻回正面
        }
      }
      // 暴虐：群势力角色造成伤害后，可由该角色令董卓判定，黑桃则回复 1 点
      const blord = this.lord;
      if (source && source.alive && !source.flags.noSkills && source.kingdom === '群' && blord && blord.alive && blord.skills.includes('baonue') && blord.seat !== source.seat) {
        const r = await this.askOption(source, '【暴虐】：是否令主公董卓判定，若为黑桃则其回复 1 点体力？', ['yes', 'no'], ['发动', '放弃']);
        if (r === 'yes') {
          this.announceSkill(blord, '暴虐', `，令 ${this.nameOf(blord)} 判定`);
          const j = await this.judge(blord, '暴虐');
          if (j.card.suit === 'spade') await this.recover(blord, 1, blord, '暴虐');
        }
      }
    }

    // 受伤害角色自身的“受到伤害后”技能：仅在存活（未因本次伤害阵亡）时调用
    async afterDamageSelf(target, source, amount, card, nature) {
      if (!target.alive) return;
      // 奸雄：获得造成伤害的牌（虚拟多牌如“两张当万箭”应获得全部实体牌）
      if (!target.flags.noSkills && ((target.skills.includes('jianxiong') && card) || target.skills.includes('j_jianxiong'))) {
        const phys = !card ? [] : ((Array.isArray(card.cards) && card.cards.length) ? card.cards.filter(Boolean) : [card]);
        const holder = this.table.find((t) => Array.isArray(t.cards) && t.cards.some((x) => phys.includes(x)));
        // _inDiscard：打出后已进弃牌堆的牌（借刀、挑衅、乱击等），只有仍在弃牌堆才能获得
        const gain = phys.filter((c) => (!card._inDiscard && holder && holder.cards.includes(c)) || this.discardPile.some((x) => x.id === c.id));
        const jj = target.skills.includes('j_jianxiong');
        if (gain.length || jj) { // 界奸雄：拿不到牌时仍可发动摸一张
          const res = await this.ask(target, {
            type: 'chooseOption', player: target, reason: gain.length ? '是否发动【奸雄】获得造成伤害的牌？' : '是否发动【奸雄】摸一张牌？',
            options: [{ id: 'yes', label: '获得' }, { id: 'no', label: '放弃' }],
          });
          if (res === 'yes') {
            if (jj) this.drawCards(target, 1, '奸雄');
            for (const c of gain) {
              if (holder && Array.isArray(holder.cards)) holder.cards = holder.cards.filter((x) => x !== c);
              this.discardPile = this.discardPile.filter((x) => x.id !== c.id);
              this.table = this.table.filter((t) => t !== c);
              target.hand.push(c);
            }
            if (holder && Array.isArray(holder.cards) && holder.cards.length === 0) holder.keep = true;
            this.afterCardGain(target, gain);
            this.announceSkill(target, '奸雄', gain.length ? `获得 ${gain.map((c) => this.cardText(c)).join('、')}` : '摸一张牌');
            this.emit();
          }
        }
      }
      // 反馈（司马懿 Po）：每受到 1 点伤害后，可获得伤害来源一张牌
      if (!target.flags.noSkills && target.skills.includes('j_fankui') && source && source.alive) {
        const points = Math.max(1, Number(amount) || 1);
        for (let i = 0; i < points && target.alive && source.alive; i++) {
          if (!this.ownCardsOf(source).length) break;
          const res = await this.ask(target, {
            type: 'chooseOption', player: target, reason: `【反馈】：是否获得伤害来源的一张牌？（${i + 1}/${points}）`, otherSeat: source.seat,
            options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
          });
          if (res !== 'yes') break;
          const equipBefore = Object.values(source.equips).filter(Boolean);
          const handBefore = source.hand.length;
          const picked = await this.pickCardFrom(source, target, { zones: ['hand', 'equip'], reason: '反馈：选择一张牌获得' });
          if (picked) {
            this.gainSpecific(target, picked);
            if (equipBefore.indexOf(picked) < 0) await this.afterLoseCards(source, [picked], source.hand.length === handBefore - 1);
            this.announceSkill(target, '反馈', `获得 ${this.nameOf(source)} 一张牌`);
            this.emit();
          }
        }
      }
      // 反馈：获得伤害来源一张牌
      if (!target.flags.noSkills && target.skills.includes('fankui') && source && source.alive && this.ownCardsOf(source).length > 0) {
        const res = await this.ask(target, {
          type: 'chooseOption', player: target, reason: '是否发动【反馈】获得伤害来源的一张牌？', otherSeat: source.seat,
          options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
        });
        if (res === 'yes') {
          const equipBefore = Object.values(source.equips).filter(Boolean);
          const handBefore = source.hand.length;
          const picked = await this.pickCardFrom(source, target, { zones: ['hand', 'equip'], reason: '反馈：选择一张牌获得' });
          if (picked) {
            this.gainSpecific(target, picked);
            if (equipBefore.indexOf(picked) < 0) await this.afterLoseCards(source, [picked], source.hand.length === handBefore - 1);
            this.announceSkill(target, '反馈', `获得 ${this.nameOf(source)} 一张牌`);
            this.emit();
          }
        }
      }
      // 刚烈（夏侯惇 Po）：判定红色→伤害来源 1 点；黑色→弃置其一张牌
      if (!target.flags.noSkills && target.skills.includes('j_ganglie') && source && source.alive) {
        // 每受到 1 点伤害各可发动一次
        const points = Math.max(1, Number(amount) || 1);
        for (let i = 0; i < points && target.alive && source.alive && !target.flags.noSkills; i++) {
          const res = await this.ask(target, {
            type: 'chooseOption', player: target, reason: '是否发动【刚烈】？', otherSeat: source.seat,
            options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
          });
          if (res !== 'yes') break;
          {
            const j = await this.judge(target, '刚烈');
            if (j.card.color === 'red') {
              this.announceSkill(target, '刚烈', `：判定为红色，对 ${this.nameOf(source)} 造成 1 点伤害`);
              await this.damage({ source: target, target: source, amount: 1, reason: '刚烈' });
            } else {
              const equipBefore = Object.values(source.equips).filter(Boolean);
              const handBefore = source.hand.length;
              // 刚烈（界）：「弃置其一张牌」只含手牌+装备，判定区的牌不属于此范围
              const c = await this.pickCardFrom(source, target, { zones: ['hand', 'equip'], reason: '刚烈：弃置其一张牌' });
              if (c) {
                this.toDiscard([c]);
                if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(source, [c], source.hand.length === handBefore - 1);
                this.announceSkill(target, '刚烈', `：判定为 ${this.cardText(j.card)}，弃置 ${this.nameOf(source)} 一张牌`);
              }
            }
          }
        }
      }
      // 刚烈
      if (!target.flags.noSkills && target.skills.includes('ganglie') && source && source.alive) {
        const res = await this.ask(target, {
          type: 'chooseOption', player: target, reason: '是否发动【刚烈】？', otherSeat: source.seat,
          options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
        });
        if (res === 'yes') {
          const j = await this.judge(target, '刚烈');
          if (j.card.suit !== 'heart') {
            const opt = await this.ask(source, {
              type: 'chooseOption', player: source, reason: '【刚烈】：请选择弃置两张手牌或受到 1 点伤害',
              options: source.hand.length >= 2 ? [{ id: 'discard', label: '弃置两张手牌' }, { id: 'damage', label: '受到 1 点伤害' }] : [{ id: 'damage', label: '受到 1 点伤害' }],
            });
            if (opt === 'discard' && source.hand.length >= 2) {
              const sel = await this.ask(source, { type: 'chooseCards', player: source, reason: '刚烈：弃置两张手牌', cards: source.hand.slice(), min: 2, max: 2, from: 'hand' });
              const moved = this.removeFromHand(source, (sel || []).slice(0, 2).map((c) => c.id));
              this.toDiscard(moved);
              await this.afterLoseCards(source, moved, true);
              this.announceSkill(target, '刚烈', `：${this.nameOf(source)} 弃置两张手牌`);
            } else {
              this.announceSkill(target, '刚烈', `：判定为 ${this.cardText(j.card)}，${this.nameOf(source)} 受到 1 点伤害`);
              await this.damage({ source: target, target: source, amount: 1, reason: '刚烈' });
            }
          } else {
            this.announceSkill(target, '刚烈', '：判定为红桃，未生效');
          }
        }
      }
      // 遗计（郭嘉 Po）：摸两张，然后可交给至多两名其他角色共计至多两张手牌
      if (!target.flags.noSkills && target.skills.includes('j_yiji') && target.alive) {
        const points = Math.max(1, Number(amount) || 1);
        for (let i = 0; i < points && target.alive; i++) {
          const res = await this.ask(target, {
            type: 'chooseOption', player: target, reason: '是否发动【遗计】摸两张牌，然后交给至多两名其他角色共计至多两张手牌？',
            options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
          });
          if (res !== 'yes') break;
          const drawn = this.drawCards(target, 2, '遗计');
          const sel = await this.ask(target, { type: 'chooseCards', player: target, reason: '遗计：选择至多两张牌交给其他角色', cards: target.hand.slice(), min: 0, max: Math.min(2, target.hand.length) });
          const chosen = (sel || []).slice(0, 2).map((x) => this.findCard(target, x.id)).filter(Boolean);
          if (chosen.length) {
            const others = this.alivePlayers.filter((q) => q.seat !== target.seat).map((q) => q.seat);
            if (others.length) {
              const ts = await this.ask(target, { type: 'chooseTargets', player: target, reason: '遗计：选择交给的角色', candidates: others, min: 1, max: Math.min(2, chosen.length) });
              const seats = (ts || []).slice(0, Math.min(2, chosen.length));
              const given = [];
              for (let k = 0; k < chosen.length && seats.length; k++) {
                const q = this.players[seats[k % seats.length]];
                const c = chosen[k];
                if (!q || !q.alive || !c) continue;
                target.hand = target.hand.filter((x) => x.id !== c.id);
                q.hand.push(c);
                given.push(c);
                this.afterCardGain(q, [c]);
              }
              if (given.length) await this.afterLoseCards(target, given, true);
              this.announceSkill(target, '遗计', `交给 ${seats.map((s2) => this.nameOf(this.players[s2])).join('、')} ${chosen.length} 张牌`);
            }
          }
          this.emit();
        }
      }
      // 遗计：每受到 1 点伤害后触发一次
      if (!target.flags.noSkills && target.skills.includes('yiji') && target.alive) {
        const points = Math.max(1, Number(amount) || 1);
        for (let i = 0; i < points && target.alive; i++) {
          const res = await this.ask(target, {
            type: 'chooseOption', player: target, reason: '是否发动【遗计】观看牌堆顶两张牌并分配给任意角色？',
            options: [{ id: 'yes', label: '发动' }, { id: 'no', label: '放弃' }],
          });
          if (res !== 'yes') break;
          const seen = []; // 只是观看：分给别人不算失去手牌（不触发连营 / 屯田），留给自己的才是获得
          for (let k = 0; k < 2; k++) { if (this.deck.length === 0) this.reshuffle(); if (this.deck.length) seen.push(this.deck.pop()); }
          if (!seen.length) break;
          await this.distributeCards(target, seen, '遗计：分配这两张牌');
          this.announceSkill(target, '遗计');
          this.emit();
        }
      }
      // 节命/放逐/新生等（skills.js 的 skillAfterDamage）
      await this.skillTrigger('afterDamage', target, { source, amount, card, nature });
    }

    // ---------------- 不屈（周泰，旧风） ----------------
    // 官方规则集 3.0：每扣减 1 点体力翻一张「不屈」牌，体力 = 1 - 牌数；回复 1 点体力移去一张。
    // 重复点数的牌进弃牌堆，缺的每一张都要用一个【桃】补上。
    buquCount(p) { return p.skills.includes('buqu') && p.marks && Array.isArray(p.marks.buqu) ? p.marks.buqu.length : 0; }
    buquSafe(p) { return p.hp > 0 || (p.skills.includes('buqu') && this.buquCount(p) >= 1 - p.hp); }
    flipBuqu(p) {
      if (!p.skills.includes('buqu')) return false;
      p.marks = p.marks || {};
      const pile = p.marks.buqu = Array.isArray(p.marks.buqu) ? p.marks.buqu : [];
      for (let n = 1 - p.hp - pile.length; n > 0; n--) {
        if (!this.deck.length) this.reshuffle();
        const c = this.deck.pop();
        if (!c) break;
        const same = pile.some((x) => x.rank === c.rank);
        this.log(`${this.nameOf(p)} 的「不屈」牌：${this.cardText(c)}${same ? '（点数重复，置入弃牌堆）' : ''}`, 'skill');
        if (same) this.toDiscard([c]); else pile.push(c);
      }
      if (!this.buquSafe(p)) return false;
      this.log(`${this.nameOf(p)} 因【不屈】暂缓死亡`, 'skill');
      this.emit();
      return true;
    }
    // 回复体力后移去多出来的「不屈」牌；体力回到 1 点时全部移去
    trimBuqu(p) {
      const pile = p.marks && Array.isArray(p.marks.buqu) ? p.marks.buqu : [];
      const keep = p.hp > 0 ? 0 : 1 - p.hp;
      if (pile.length > keep) this.toDiscard(pile.splice(keep));
    }
    // 失去【不屈】（断肠、更换化身）：移去所有「不屈」牌，体力不足 1 点则进入濒死
    async loseBuqu(p) {
      const pile = p.marks && Array.isArray(p.marks.buqu) ? p.marks.buqu : [];
      if (p.skills.includes('buqu')) return;
      if (pile.length) this.toDiscard(pile.splice(0));
      if (p.alive && p.hp <= 0) { await this.dying(p, null); if (p.hp <= 0 && p.alive) await this.kill(p, null); }
    }

    async dying(p, source) {
      if (!p.alive || p.hp > 0) return;
      if (this.flipBuqu(p)) return; // 不屈：点数都不同就不进入濒死状态（完杀等濒死时机也不触发）
      // 完杀：锁定技，持有者回合内有其他角色进入濒死状态时播一次（每次濒死事件只播一次）
      {
        const cur = this.players[this.currentSeat];
        if (cur && cur.alive && cur.seat !== p.seat && !cur.flags.noSkills && cur.skills.includes('wansha')) {
          this.announceSkill(cur, '完杀', `：${this.nameOf(p)} 进入濒死状态`);
        }
      }
      await this.fireHook('dying', p, source);
      // 涅槃（限定技）：只有实际发动才消耗，选择“不发动”不消耗
      if (!p.flags.noSkills && p.skills.includes('niepan') && !p.once.niepan) {
        const r = await this.askOption(p, '是否发动【涅槃】？弃置所有牌，复原武将牌，摸三张牌，回复至 3 点体力', ['yes', 'no'], ['发动涅槃', '不发动']);
        if (r === 'yes') {
          p.once.niepan = true;
          const lostHand = [...p.hand];
          const lostEquip = Object.values(p.equips).filter(Boolean);
          const all = [...lostHand, ...lostEquip, ...p.judges];
          p.hand = []; p.judges = [];
          for (const k of Object.keys(p.equips)) p.equips[k] = null;
          this.toDiscard(all);
          // 弃置所有牌：手牌、装备分别走失去钩子（判定区不触发连营/枭姬）
          if (lostHand.length) await this.afterLoseCards(p, lostHand, true);
          if (lostEquip.length) await this.afterLoseCards(p, lostEquip, false, false, true);
          p.hp = Math.min(p.maxHp, 3);
          p.flipped = false; p.chained = false;
          this.drawCards(p, 3, '涅槃');
          this.announceSkill(p, '涅槃');
          this.emit();
          return;
        }
      }
      // 不屈翻到重复点数时，每张重复牌用一个【桃】即可脱险，不必回到 1 点体力
      const needPeach = () => (this.buquSafe(p) ? 0 : 1 - p.hp - this.buquCount(p));
      this.log(`${this.nameOf(p)} 进入濒死状态，需要 ${needPeach()} 个【桃】`, 'dying');
      this.emit();
      let guard = 0;
      while (needPeach() > 0 && p.alive && guard++ < 30) {
        let saved = false;
        for (const q of this.aliveOrder(this.currentSeat, true)) {
          if (needPeach() <= 0) break;
          this.recent.push({ kind: 'rescue', seat: q.seat, dyingSeat: p.seat, phase: 'ask' });
          if (this.recent.length > 200) this.recent.shift();
          this.emit();
          const peach = await this.askForPeach(q, p);
          this.recent.push({ kind: 'rescue', seat: q.seat, dyingSeat: p.seat, phase: peach ? 'save' : 'pass',
            card: peach ? peach.usedName : null, skill: peach ? (peach.skill || null) : null });
          if (this.recent.length > 200) this.recent.shift();
          this.emit();
          if (!peach) await this.pause(220);
          if (peach) {
            let heal = 1;
            // 聚众：酒当桃时，弃同名【酒】令回复量 +1
            if (peach.usedName === 'jiu' && this.ddzMode && q.role === 'farmer') {
              const holder = await this.juzhongEnhance(q, 'jiu');
              if (holder) { heal += 1; this.announceSkill(holder, '聚众', `令此【酒】回复量 +1`); }
            }
            // 救援：其他吴势力角色对主公使用【桃】时多回复 1 点
            if (p.skills.includes('jiuyuan') && p.role === 'lord' && q.kingdom === '吴' && q.seat !== p.seat) heal += 1;
            p.hp = Math.min(p.maxHp, p.hp + heal);
            this.trimBuqu(p);
            this.log(`${this.nameOf(q)} 使用【桃】救起 ${this.nameOf(p)}`, 'heal');
            this.emit();
            // 聚众：桃生效后，使用者摸两张牌
            if (peach.usedName === 'tao' && this.ddzMode && q.role === 'farmer') {
              const holder = await this.juzhongEnhance(q, 'tao');
              if (holder) { this.drawCards(q, 2, '聚众'); this.announceSkill(holder, '聚众', `令 ${this.nameOf(q)} 摸两张牌`); }
            }
            saved = true;
          }
        }
        if (!saved) break;
      }
      if (needPeach() > 0) {
        this.log(`${this.nameOf(p)} 濒死未被救回`, 'dying');
      }
      this.emit();
    }

    async kill(p, source) {
      if (!p.alive) return;
      p.alive = false;
      p.revealed = true;
      p.deathTurn = this.turnCount;
      this.log(`${this.nameOf(p)} 阵亡（身份：${this.roleName(p.role)}）`, 'death');
      // 先推事件再判胜负：决胜的阵亡也要有阵亡语音
      this.recent.push({ kind: 'death', seat: p.seat });
      if (this.recent.length > 200) this.recent.shift();
      // 官方 FAQ：阵亡时若已满足游戏结束条件，死亡技能（如武魂）不能再发动
      this.checkWin();
      if (this.over) { this.emit(); return; }
      await this.skillTrigger('onDeath', p, { killer: source, dead: p });
      for (const q of this.alivePlayers) { if (q.seat !== p.seat && !q.flags.noSkills && q.skills.includes('xingshang')) await this.skillXingshang(q, p); }
      this.emit();
      // 奖惩（单挑无奖惩）
      if (this.mode !== '1v1' && !this.teamMode && !this.ddzMode && source && source.alive && source.seat !== p.seat) {
        if (p.role === 'rebel') {
          this.drawCards(source, 3, '击杀反贼奖励');
          this.log(`${this.nameOf(source)} 击杀反贼，摸三张牌`, 'reward');
        } else if (p.role === 'loyalist' && source.role === 'lord') {
          const lostHand = [...source.hand];
          const lostEquip = Object.values(source.equips).filter(Boolean);
          source.hand = [];
          for (const k of Object.keys(source.equips)) source.equips[k] = null;
          this.toDiscard([...lostHand, ...lostEquip]);
          await this.afterLoseCards(source, lostHand, true);
          if (lostEquip.length) await this.afterLoseCards(source, lostEquip, false, false, true);
          this.log(`主公误杀忠臣，弃置所有手牌和装备`, 'punish');
        }
      }
      // 阵亡时弃置所有牌（地契离装销毁，不进弃牌堆）
      // 武将牌上的牌（不屈牌、谦逊扣置的手牌、田）同样置入弃牌堆
      const onGeneral = [];
      for (const k of ['buqu', 'exile', 'tian']) {
        if (p.marks && Array.isArray(p.marks[k])) { onGeneral.push(...p.marks[k]); p.marks[k] = []; }
      }
      const allRest = [...p.hand, ...Object.values(p.equips).filter(Boolean), ...p.judges, ...onGeneral];
      p.hand = []; p.judges = [];
      for (const k of Object.keys(p.equips)) p.equips[k] = null;
      const diqi = allRest.filter((c) => c && c.name === 'diqi');
      diqi.forEach((c) => this.destroyCard(c));
      this.toDiscard(allRest.filter((c) => !c || c.name !== 'diqi'));
      this.emit();
      this.checkWin();
    }

    checkWin() {
      if (this.over) return;
      const alive = this.alivePlayers;
      if (this.ddzMode) {
        const lord = this.players.find((p) => p.role === 'landlord');
        const farmers = alive.filter((p) => p.role !== 'landlord');
        // 斗地主：地主阵亡=农民胜；两名农民全部阵亡=地主胜。
        // 只死一名农民时游戏继续（由另一名农民继续对抗地主）。
        if (lord && !lord.alive) {
          this.endGame('farmer', '农民获胜！' + (this.ddzMultiplier ? ' · 倍率 ×' + this.ddzMultiplier : ''));
        } else if (this.players.some((p) => p.role === 'landlord') && farmers.length === 0) {
          this.endGame('landlord', '地主获胜！' + (this.ddzMultiplier ? ' · 倍率 ×' + this.ddzMultiplier : ''));
        }
        return;
      }
      if (this.teamMode) {
        const teams = new Set(alive.map((p) => p.role));
        if (teams.size <= 1) {
          const w = teams.values().next().value || 'team0';
          this.endGame(w, `${this.teamName(w)}获胜！`);
        }
        return;
      }
      if (this.mode === '1v1') {
        if (alive.length <= 1) {
          const w = alive[0];
          this.endGame(w ? w.role : 'rebel', `${w ? this.nameOf(w) : '胜者'}获胜！`);
        }
        return;
      }
      const lord = this.lord;
      const rebels = alive.filter((p) => p.role === 'rebel');
      const renegade = alive.filter((p) => p.role === 'renegade');
      const loyal = alive.filter((p) => p.role === 'loyalist');
      if (!lord.alive) {
        if (renegade.length === 1 && alive.length === 1) {
          this.endGame('renegade', '内奸获胜！');
        } else {
          this.endGame('rebel', '反贼获胜！');
        }
        return;
      }
      if (rebels.length === 0 && renegade.length === 0) {
        this.endGame('lord', '主公与忠臣获胜！');
      }
    }

    endGame(side, text) {
      if (this.over) return;
      this.over = true;
      this.winner = side;
      this.winText = text;
      this.log(text, 'system');
      this.emit();
    }

    surrender(seat) {
      if (this.over) return;
      const p = this.players[seat];
      let winner;
      if (this.ddzMode) winner = p.role === 'landlord' ? 'farmer' : 'landlord';
      else if (this.teamMode) winner = p.role === 'team0' ? 'team1' : 'team0';
      else if (this.mode === '1v1') winner = this.players[seat === 0 ? 1 : 0].role;
      else if (p.role === 'lord' || p.role === 'loyalist') winner = 'rebel';
      else if (p.role === 'rebel') winner = 'lord';
      else winner = 'lord';
      this.over = true;
      this.winner = winner;
      this.winText = `${p ? this.nameOf(p) : '玩家'} 投降`;
      this.log(this.winText, 'system');
      this.emit();
    }

    roleName(r) { return { lord: '主公', loyalist: '忠臣', rebel: '反贼', renegade: '内奸', team0: '蓝队', team1: '红队', landlord: '地主', farmer: '农民' }[r] || r; }

    // ---------------- 距离 ----------------
    distance(from, to) {
      if (from.seat === to.seat) return 0;
      const alive = this.players.filter((p) => p.alive).sort((a, b) => a.seat - b.seat);
      const i = alive.indexOf(from), j = alive.indexOf(to);
      const n = alive.length;
      const raw = Math.min((j - i + n) % n, (i - j + n) % n);
      let d = raw;
      if (to.equips.defhorse) d += 1;
      if (from.equips.offhorse) d -= 1;
      if (from.skills.includes('mashu')) d -= 1;
      // 义从（公孙瓒）：你计算与其他角色的距离-1；若你的体力值不大于 2，其他角色计算与你的距离+1
      if (from.skills.includes('yicong')) d -= 1;
      if (to.skills.includes('yicong') && to.hp <= 2) d += 1;
      if (from.skills.includes('tuntian')) d -= this.tianOf(from).length;
      return Math.max(1, d);
    }

    attackRange(p) {
      const w = p.equips.weapon;
      return Math.max(1, w ? w.range : 1);
    }

    inAttackRange(from, to) {
      return this.distance(from, to) <= this.attackRange(from);
    }

    // ---------------- 花色（红颜） ----------------
    // 红颜：小乔的黑桃牌视为红桃牌（手牌、装备区、判定牌均适用）
    suitOf(owner, card) {
      if (!card) return null;
      if (owner && owner.skills && owner.skills.includes('hongyan') && card.suit === 'spade') return 'heart';
      return card.suit;
    }
    colorOf(owner, card) {
      if (!card) return null;
      const s = this.suitOf(owner, card);
      if (s === 'spade' || s === 'club') return 'black';
      if (s === 'heart' || s === 'diamond') return 'red';
      return card.color;
    }
    effCard(owner, card) {
      if (!card) return card;
      const s = this.suitOf(owner, card);
      if (s === card.suit) return card;
      return Object.assign({}, card, { suit: s, color: this.colorOf(owner, card) });
    }

    // ---------------- 斗地主专属工具 ----------------
    // 构造一张卡牌对象（id 需由调用方保证不与牌堆冲突）
    makeCard(name, suit, rank, id) {
      const def = CARDS[name];
      if (!def) return null;
      return { id, name, suit, rank, type: def.type, subtype: def.subtype || null, range: def.range || 0, color: SUITS[suit].color, nature: def.nature || 'normal' };
    }
    // 销毁一张牌：从所有区域移除，不进入弃牌堆（地契“离装销毁”）
    destroyCard(card) {
      if (!card) return;
      const id = card.id;
      this.deck = (this.deck || []).filter((c) => c.id !== id);
      this.discardPile = (this.discardPile || []).filter((c) => c.id !== id);
      this.table = (this.table || []).filter((c) => c.id !== id);
      for (const p of this.players) {
        p.hand = p.hand.filter((c) => c.id !== id);
        p.judges = p.judges.filter((c) => c.id !== id);
        for (const k of Object.keys(p.equips || {})) if (p.equips[k] && p.equips[k].id === id) p.equips[k] = null;
      }
    }
    // 地契离开防具栏一律销毁：不进弃牌堆，也不能被任何角色获得
    destroyDiqi(card) {
      this.destroyCard(card);
      this.log('【地契】离开防具栏，销毁', 'info');
    }
    // 炸弹：底价加倍，不超过上限
    doubleDdzBase() {
      const before = this.ddzMultiplier || 1;
      this.ddzMultiplier = Math.min(before * 2, this.ddzMaxMultiple || 4);
      return this.ddzMultiplier;
    }
    // 聚众（斗地主农民）：队友使用基本牌时，弃一张同名基础牌强化；返回发动者或 null
    async juzhongEnhance(user, cardName) {
      if (!this.ddzMode || !user || user.role !== 'farmer') return null;
      if (!['sha', 'huosha', 'leisha', 'shan', 'tao', 'jiu'].includes(cardName)) return null;
      if (this.ddzFierce && cardName === 'tao') return null; // 鏖战：桃不能聚众/响应聚众
      const mates = this.alivePlayers.filter((q) => q.seat !== user.seat && q.role === 'farmer' && q.skills.includes('juzhong') && q.hand.some((c) => c.name === cardName));
      for (const q of mates) {
        const r = await this.askOption(q, `【聚众】：是否弃置一张【${CARDS[cardName].name}】，强化 ${this.nameOf(user)} 使用的此牌？`, ['yes', 'no'], ['发动', '不发动']);
        if (r !== 'yes') continue;
        const c = q.hand.find((x) => x.name === cardName);
        q.hand = q.hand.filter((x) => x !== c);
        this.toDiscard([c]);
        this.announceSkill(q, '聚众', `弃置 ${this.cardText(c)}`);
        await this.afterLoseCards(q, [c], true);
        this.emit();
        return q;
      }
      return null;
    }
    // 聚众（闪）：响应生效后，弃置一名角色一张牌
    async juzhongAfterShan(user) {
      const holder = await this.juzhongEnhance(user, 'shan');
      if (!holder) return;
      const cands = this.alivePlayers.filter((q) => q.seat !== holder.seat && this.ownCardsOf(q).length).map((q) => q.seat);
      if (!cands.length) return;
      const sel = await this.ask(holder, { type: 'chooseTargets', player: holder, reason: '聚众：选择一名角色弃置其一张牌', candidates: cands, min: 1, max: 1 });
      const t = sel && this.players[sel[0]];
      if (!t) return;
      const equipBefore = Object.values(t.equips).filter(Boolean);
      const handBefore = t.hand.length;
      const c = await this.pickCardFrom(t, holder, { zones: ['hand', 'equip'], reason: '聚众：弃置一张牌' });
      if (c) {
        this.toDiscard([c]);
        if (equipBefore.indexOf(c) < 0) await this.afterLoseCards(t, [c], t.hand.length === handBefore - 1);
        this.announceSkill(holder, '聚众', `弃置 ${this.nameOf(t)} 一张牌`);
        this.emit();
      }
    }
    // 共济弃牌后的通用钩子（当前无额外效果，保留扩展点）
    async juzhongAfterDiscard() {}

    // ---------------- 卡牌文本 ----------------
    cardText(c) {
      if (!c) return '';
      if (c.id === -1) return '无';
      const s = SUITS[c.suit] || { cn: '◇', color: 'none' };
      const r = D.RANK_CN[c.rank] || c.rank;
      const key = CARDS[c.name] ? c.name : Object.keys(CARDS).find((k) => CARDS[k].pinyin === c.name);
      return `【${key ? CARDS[key].name : c.name}】${s.cn}${r}`;
    }

    // ---------------- 获得/失去牌 ----------------
    gainSpecific(p, card, log = false) {
      if (!card) return;
      card = this.physOf(card);
      this.discardPile = this.discardPile.filter((c) => c.id !== card.id);
      this.table = this.table.filter((c) => c.id !== card.id);
      p.hand.push(card);
      this.afterCardGain(p, [card]);
      if (log) this.log(`${this.nameOf(p)} 获得 ${this.cardText(card)}`, 'gain');
    }

    afterCardGain(p, cards) {
      // 获得牌后的技能钩子（清俭等）先入队，由主流程在下一个等待点（flushHooks）结算；
      // 保持 afterCardGain 同步语义，调用方无需 await。
      // 结算前的多次获得合并为一次钩子（避免“逐张”导致清俭重复询问/只看到一张）。
      if (!p || !p.alive || !cards || !cards.length) return;
      // 牌重新到手：清掉它上次离开该角色时留下的区域登记（判定区移出不会消费登记）
      for (const c of cards) if (c) this.takeLostZone(p, c.id);
      const diqi = cards.find((c) => c && c.name === 'diqi');
      if (diqi) {
        this.destroyDiqi(diqi);
        cards = cards.filter((c) => c !== diqi);
        if (!cards.length) return;
      }
      // 防御：个别技能直接 hand.push 判定牌（判定牌此前已被 judge 放入弃牌堆/展示区）；
      // 以“已进手牌”为准清理同一 id 的陈旧副本，避免同一实体牌在弃牌堆与手牌同时存在、
      // 洗牌后变成两张相同 id 的牌（后续弃牌请求会误带他人牌）。
      for (const c of cards) {
        if (!c || c.id == null) continue;
        if ((p.hand || []).some((x) => x && x.id === c.id)) {
          this.discardPile = (this.discardPile || []).filter((x) => !x || x.id !== c.id);
          this.table = (this.table || []).filter((x) => !x || x.id !== c.id);
        }
      }
      if (this._dealing) return; // 分发起始手牌 / 手气卡重摸不是「获得牌」
      if (!p._gainBatch) {
        Object.defineProperty(p, '_gainBatch', { value: [], configurable: true, writable: true, enumerable: false });
        this.queueHook(async () => {
          const batch = p._gainBatch || [];
          p._gainBatch = null;
          if (batch.length) await this.afterCardGainHook(p, batch);
        });
      }
      for (const c of cards) if (c) p._gainBatch.push(c);
    }

    // cards 是从哪个区域失去的，决定了会不会触发连营/枭姬/白银狮子：
    //   fromHand=true 手牌；fromJudge=true 判定区（直接 return）；fromEquip=true 装备区。
    // 没传 fromEquip 时按旧行为兜底推断（fromHand===false 或装备牌型 → 视为装备区），
    // 避免 90+ 个旧调用点一次性改签名时静默丢钩子。
    afterLoseCards(p, cards, fromHand, fromJudge, fromEquip) {
      if (!p.alive) return this.hookBarrier();
      cards = (cards || []).filter(Boolean);
      if (!cards.length) return this.hookBarrier();
      // 判定区里的牌不是「失去手牌/装备」：不触发连营/枭姬/屯田等钩子（巧变移判定牌同理）
      if (fromJudge) return this.hookBarrier();
      let equipZone;
      if (fromEquip === true) equipZone = true;
      else if (fromEquip === false) equipZone = false;
      else if (fromHand === false) equipZone = true;
      else equipZone = !fromHand && cards.some((c) => c && c.type === 'equip');
      // 逐张确定来源区域：移出时登记过的以登记为准（removeAnyCard / pickCardFrom），
      // 否则按调用方传入的区域。混合批次（制衡、贯石斧、悲歌等）因此能各走各的钩子。
      const lostHand = [], lostEquip = [];
      for (const c of cards) {
        const z = this.takeLostZone(p, c.id) || (equipZone ? 'equip' : 'hand');
        if (z === 'judge') continue;
        (z === 'equip' ? lostEquip : lostHand).push(c);
      }
      if (!lostHand.length && !lostEquip.length) return this.hookBarrier();
      // 连营：失去最后一张手牌（按区域判断，不能用「牌是不是装备牌型」代理）
      if (!p.flags.noSkills && p.skills.includes('lianying') && p.hand.length === 0 && lostHand.length) {
        this.drawCards(p, 1, '连营');
        this.announceSkill(p, '连营', `摸一张牌`);
      }
      // 白银狮子：只有从装备区失去才回血（手牌里打出/弃置装备牌不算）
      if (lostEquip.some((c) => c.name === 'baiyinshizi') && p.hp < p.maxHp) {
        this.queueHook(() => this.recover(p, 1, null, '白银狮子'));
      }
      // 「是否回合外」等条件按失去牌的这一刻判断，不能等到结算时再看
      const lostSeat = this.currentSeat;
      this.queueHook(() => this.afterLoseCardsHook(p, lostHand.concat(lostEquip), lostHand, lostSeat));
      // 枭姬：失去装备区的牌
      if (!p.flags.noSkills && p.skills.includes('xiaoji') && lostEquip.length > 0 && !this._xiaojiBusy) {
        this._xiaojiBusy = true;
        this.drawCards(p, 2 * lostEquip.length, '枭姬');
        this.announceSkill(p, '枭姬', `摸牌`);
        this._xiaojiBusy = false;
      }
      return this.hookBarrier();
    }

    // ---------------- 失去 / 获得牌的钩子队列 ----------------
    // 屯田判定、界连营、清俭等会发起询问。过去它们是没人等待的 Promise，与主流程并发，
    // 两个询问会互相覆盖（界面只有一个待答槽），轻则漏发动、丢判定牌，重则对局卡死。
    // 现在只入队、不立即执行，由主流程逐个结算：
    //   ① await afterLoseCards(...)；② 下一次 ask() 之前；③ 出牌 / 技能 / 伤害 / 阶段结束时。
    // 主流程此时必然停在等待上，所以任何时刻最多只有一个未完成的询问。
    queueHook(fn) {
      if (!this._hookQueue) this._hookQueue = [];
      this._hookQueue.push(fn);
    }
    async flushHooks() {
      while (this._hookQueue && this._hookQueue.length) {
        // 整批取走再逐个执行：执行中新入队的（嵌套）先结算完，再轮到本批剩余的
        const batch = this._hookQueue;
        this._hookQueue = [];
        for (const fn of batch) {
          if (this.over) { this._hookQueue = []; return; }
          await fn();
        }
      }
    }
    // 惰性等待：只有真正 await 时才开始结算，没写 await 的调用点不会产生并发
    hookBarrier() {
      return { then: (ok, fail) => this.flushHooks().then(ok, fail) };
    }

    // 取牌答案是否指向一张确实可取的牌
    validPick(target, choices, res) {
      if (!res) return false;
      if (res.zone === 'hand') return choices.some((x) => x.zone === 'hand') && target.hand.length > 0;
      if (res.zone === 'equip') return choices.some((x) => x.zone === 'equip' && x.slot === res.slot) && !!target.equips[res.slot];
      if (res.zone === 'judge') {
        const id = res.cardId != null ? res.cardId : (res.card && res.card.id);
        return choices.some((x) => x.zone === 'judge' && x.card.id === id);
      }
      return false;
    }
    // 必须取牌却没有有效答案时的兜底：优先随机一张手牌，否则第一张可取的牌（尽量避开【奇才】保护的防具）
    autoPick(target, chooser, choices, opts) {
      if (!target.alive || !chooser.alive) return null;
      if (choices.some((x) => x.zone === 'hand') && target.hand.length) return { zone: 'hand', index: this.rand(target.hand.length) };
      const guarded = (x) => x.zone === 'equip' && x.slot === 'armor' && target.skills.includes('j_qicai') && /弃置/.test(opts.reason || '');
      const c = choices.find((x) => !guarded(x)) || choices[0];
      return c ? { zone: c.zone, slot: c.slot, cardId: c.card && c.card.id } : null;
    }
    // 从目标处选一张牌（顺手/过拆/反馈/精囊）
    async pickCardFrom(target, chooser, opts = {}) {
      // 已阵亡角色既不能作为取牌目标，也不能再主动选牌
      if (!target || !chooser || !target.alive || !chooser.alive) return null;
      const zones = opts.zones || ['hand', 'equip', 'judge'];
      const choices = [];
      if (zones.includes('hand') && target.hand.length) choices.push({ zone: 'hand', count: target.hand.length });
      for (const k of ['weapon', 'armor', 'offhorse', 'defhorse']) {
        if (zones.includes('equip') && target.equips[k] && (!opts.equipFilter || opts.equipFilter(target.equips[k]))) choices.push({ zone: 'equip', slot: k, card: target.equips[k] });
      }
      if (zones.includes('judge')) {
        for (const c of target.judges) if (!opts.judgeFilter || opts.judgeFilter(c)) choices.push({ zone: 'judge', card: c });
      }
      if (!choices.length) return null;
      // 统一走 chooseCardFrom：只有手牌时也由同一个弹窗显示牌背；
      // 回答可带 { zone:'hand', index }，直接取该位置，省掉第二次 chooseHiddenCard。
      // must：必须取一张（过河拆桥 / 顺手牵羊），界面据此隐藏「取消」
      let res = await this.ask(chooser, {
        type: 'chooseCardFrom', player: chooser, target, choices,
        reason: opts.reason || '选择一张牌', must: !!opts.must,
      });
      if (opts.must && !this.validPick(target, choices, res)) res = this.autoPick(target, chooser, choices, opts);
      if (!res) return null;
      if (res.zone === 'hand') {
        if (!target.hand.length) return null;
        let idx = (Number.isInteger(res.index) && res.index >= 0 && res.index < target.hand.length)
          ? res.index
          : await this.ask(chooser, {
            type: 'chooseHiddenCard', player: chooser, target,
            count: target.hand.length, reason: opts.reason || '选择一张手牌', must: !!opts.must,
          });
        if (opts.must && !(Number.isInteger(idx) && idx >= 0 && idx < target.hand.length)) idx = this.rand(target.hand.length);
        if (idx == null || idx < 0 || idx >= target.hand.length) return null;
        const c = target.hand.splice(idx, 1)[0];
        this.markLostZone(target, c.id, 'hand');
        this.recent.push({ kind: 'handReveal', seat: target.seat, card: { name: c.name, suit: c.suit, rank: c.rank, color: c.color }, reason: opts.reason || '选择手牌' });
        if (this.recent.length > 200) this.recent.shift();
        this.emit();
        this._lastPickZone = 'hand';
        return c;
      }
      if (res.zone === 'equip') {
        // 奇才（黄月英 Po）：防止其他角色弃置你的防具
        if (res.slot === 'armor' && target.skills.includes('j_qicai') && chooser.seat !== target.seat && /弃置/.test(opts.reason || '')) {
          this.announceSkill(target, '奇才', `：防止了防具被 ${this.nameOf(chooser)} 弃置`);
          return null;
        }
        const c = target.equips[res.slot];
        if (!c) return null;
        target.equips[res.slot] = null;
        if (c.name === 'diqi') { this.destroyCard(c); this.log('【地契】离开防具栏，销毁', 'info'); return null; }
        await this.afterLoseCards(target, [c], false, false, true);
        this._lastPickZone = 'equip';
        return c;
      }
      if (res.zone === 'judge') {
        const c = target.judges.find((x) => x.id === (res.cardId != null ? res.cardId : (res.card && res.card.id)));
        if (!c || (opts.judgeFilter && !opts.judgeFilter(c))) return null;
        target.judges = target.judges.filter((x) => x.id !== c.id);
        this.markLostZone(target, c.id, 'judge');
        this._lastPickZone = 'judge';
        // 巧变在判定区之间移动：保留「乐/兵」牌面；其余情况离开判定区即还原实体牌
        return opts.keepDelayed ? c : this.physOf(c);
      }
      return null;
    }

    // 把不属于任何区域的牌（如遗计观看的牌堆顶）分给存活角色；没分配或对象无效的归 giver
    async distributeCards(giver, cards, reason) {
      if (!cards.length) return;
      const res = await this.ask(giver, {
        type: 'distribute', player: giver, reason,
        // 已阵亡角色不能接收牌
        cards: cards.slice(), candidates: this.players.filter((p) => p.alive).map((p) => p.seat),
      });
      const plan = Array.isArray(res) ? res : [];
      const gains = new Map();
      for (const c of cards) {
        const item = plan.find((x) => x && x.cardId === c.id);
        const q = item && this.players[item.seat];
        const to = q && q.alive ? q : giver;
        if (!gains.has(to)) gains.set(to, []);
        gains.get(to).push(c);
      }
      for (const [to, got] of gains) {
        to.hand.push(...got);
        this.afterCardGain(to, got);
        this.log(`${this.nameOf(to)} 获得 ${got.length} 张牌`, 'info');
      }
      this.emit();
    }
  }

  global.SGS = global.SGS || {};
  // ===== 统一触发入口（1.0.9 收尾2）=====
  // 出牌/移牌路径只调用这些事件；技能通过 Game.registerHook 订阅，不再各路径零散调用。
  Game.HOOKS = { cardUsed: [], cardPlayed: [], cardTargeted: [], damageDealt: [], damaged: [] };
  Game.registerHook = function (event, fn) {
    if (!Game.HOOKS[event]) Game.HOOKS[event] = [];
    Game.HOOKS[event].push(fn);
  };
  Game.prototype.fireHook = async function (event, ...args) {
    const list = Game.HOOKS[event] || [];
    for (const fn of list) await fn(this, ...args);
  };
  // 同步上下文（如 commitResponse）用：按顺序调度，返回可 await 的 Promise
  Game.prototype.fireHookLater = function (event, ...args) {
    const list = Game.HOOKS[event] || [];
    return list.reduce((p, fn) => p.then(() => fn(this, ...args)), Promise.resolve());
  };

  global.SGS.Game = Game;
  global.SGS.MODES = MODES;
  // 存档能不能读：只查缺了就必然报错的字段，读档前先拦下来，好提示「存档损坏」
  global.SGS.validSnapshot = function (s) {
    const m = s && MODES[s.mode];
    if (!m || !Array.isArray(s.players) || s.players.length !== m.roles.length) return false;
    const seatOk = (v, min) => v == null || (Number.isInteger(v) && v >= min && v < s.players.length);
    if (!seatOk(s.currentSeat, 0) || !seatOk(s.lordSeat, -1)) return false;
    if (s.draft && s.draft.active) return s.players.every((p) => p && typeof p === 'object');
    if (!Array.isArray(s.deck) || !Array.isArray(s.discardPile)) return false;
    return s.players.every((p) => p && typeof p === 'object' && p.general && p.general.id != null &&
      Array.isArray(p.hand) && Array.isArray(p.judges) && Array.isArray(p.skills) && Number.isFinite(p.hp) && Number.isFinite(p.maxHp));
  };
  global.SGS.sleep = sleep;
})(typeof window !== 'undefined' ? window : globalThis);
