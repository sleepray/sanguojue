/* 三国杀 · 单机版 — Web 对局界面
 * 纯原生 DOM，不依赖任何框架。所有交互只通过引擎 request / answer 协议。
 */
(function (global) {
  'use strict';

  const D = global.SGS_DATA || {};
  const CARDS = D.CARDS || {};
  const SUITS = D.SUITS || {};
  const SKILLS = D.SKILLS || {};

  const PHASE_CN = {
    init: '准备', start: '准备阶段', judge: '判定阶段', draw: '摸牌阶段',
    play: '出牌阶段', discard: '弃牌阶段', end: '结束阶段',
  };
  const TYPE_TITLE = {
    chooseGeneral: '选择武将', play: '出牌阶段', response: '请响应',
    chooseCards: '选择牌', chooseTargets: '选择目标', chooseOption: '请选择',
    chooseCardFrom: '选择一张牌', arrange: '调整牌序', pickFrom: '选择一张牌',
    chooseHiddenCard: '选择手牌',
    distribute: '分配牌',
  };
  const SLOTS = ['weapon', 'armor', 'defhorse', 'offhorse'];
  const SLOT_CN = { weapon: '武器', armor: '防具', offhorse: '-1 马', defhorse: '+1 马' };
  const SLOT_GLYPH = { weapon: '武', armor: '防', offhorse: '−', defhorse: '+' };
  const JUDGE_SHORT = { lebu: '乐', bingliang: '兵', shandian: '电', '乐不思蜀': '乐', '兵粮寸断': '兵', '闪电': '电' };

  // 对手座位坐标（百分比，围绕上方与左右两侧）
  // U4：平板 8p 左右侧列上下两个座位原间隙仅 3.3px（1280×800），下方座位的判定块
  // （骑上沿、高 18px）会压住上方座位的名字条/手牌数，且被座位遮住。把侧列上下各外移 1.8%，
  // 1280×800 实测间隙 3.3→20px（≥判定块 18px + 2），顶排与中央/动作按钮不变。
  const POS_8 = [[12, 75.8], [11, 29.2], [30, 26], [50, 26], [70, 26], [89, 29.2], [88, 75.8]];
  const POS_5 = [[15, 72], [34, 26], [66, 26], [85, 72]];
  const POS_1 = [[50, 25]];
  const POS_2 = [[26, 25], [74, 25]];
  const POS_4 = [[22, 62], [50, 26], [78, 62]];
  const POS_6 = [[8, 62], [28, 26], [50, 25], [72, 26], [92, 62]];
  const POS_8_P = [[9, 80], [9, 52], [24, 26], [50, 26], [76, 26], [91, 52], [91, 80]];
  const POS_5_P = [[12, 72], [28, 26], [72, 26], [88, 72]];
  const POS_4_P = [[20, 65], [50, 26], [80, 65]];
  const POS_6_P = [[8, 70], [25, 26], [50, 25], [75, 26], [92, 70]];
  const POS_2_P = [[22, 26], [78, 26]];
  const POS_8_L = [[6, 78], [6, 32], [22, 26], [50, 26], [78, 26], [94, 32], [94, 78]];
  const POS_5_L = [[6, 76], [24, 28], [76, 28], [94, 76]];
  const POS_4_L = [[18, 70], [50, 28], [82, 70]];
  const POS_6_L = [[5, 74], [22, 28], [50, 28], [78, 28], [95, 74]];
  const POS_2_L = [[22, 30], [78, 30]];

  const els = {};
  const seatEls = new Map();
  const last = {
    handSig: '', skillSig: '', equipSig: '', judgeSig: '__init__',
    logLen: -1, logTail: null, recentLen: 0, recentTail: null, tableSig: '',
    ddzAuctionGame: null, ddzAuctionLen: 0,
    sfxLogLen: 0, sfxLogTail: null, judgeSig: '', judgeAt: 0,
    judgeLogLen: 0, judgeLogTail: null,
    flowLogLen: 0, flowLogTail: null,
    hp: {}, actionHTML: '', modalHTML: '',
  };

  let game = null;
  let seatGame = null;
  let humanSeat = 0;
  let screen = 'menu';
  let pending = null;
  let hooks = {};
  let selectIdx = -1;
  let selectSig = '';
  let dualSel = [];
  const sel = { action: null, cards: [], targets: [] };
  let respSel = null;
  let respCardId = null;
  let chooser = null;
  let modalReq = null;
  let m = null;
  let fatalError = null;
  let lastFatalHTML = '';
  let resultFor = null;
  let seatMarks = {};
  let seatEqSeen = {};
  let seatEqFlash = {};
  let seatFlashTimer = 0;
  let hoverSeat = null;
  let tablePick = null;
  let requestAt = 0; // 当前请求出现的时间
  let confirmOpen = false;
  let transientAim = [];
  let flashAimTimer = 0;
  const SETTINGS_KEY = 'sgs.settings.v1';
  let countdownTimer = 0;
  let countdownEnd = 0;
  let countdownReq = null;
  let countdownPaused = false;
  let countdownRemainMs = 0;
  let countdownTotalSecs = 0;
  let pindianTimer = 0;
  let handRevealTimer = 0;
  let effectsGame = null;
  let tooltipEl = null;
  let generalInfoOpen = false;
  let seatPressTimer = 0;
  let seatPressInfo = null;
  let suppressSeatClick = { seat: null, until: 0 };
  let selfPress = false;
  let suppressSelfClickUntil = 0;
  let handPressTimer = 0;
  let handPressInfo = null;
  let suppressHandClickUntil = 0;
  let meArtKey = '';
  let handDirty = false;
  let logOpen = false;
  let settingsOpen = false;
  let moreOpen = false;
  let skillsExpanded = false;
  let meJudgeHome = null;
  let meJudgeMobileHost = null;
  let toastSeq = 0;
  let lastAnswer = null;
  let lastPhaseShown = null;
  let phaseTimer = 0;
  let heldBarHTML = '';
  let holdUntil = 0;
  let holdTimer = 0;
  let skillBannerTimer = 0;
  let pickState = null;
  let wuguState = null;
  let wuguTimer = 0;
  // 五谷托盘标题的原版默认值（index.html 里的静态文案），询问无懈结束后恢复。
  let wuguDefaultTitle = '';
  let flowQueue = [];
  let flowPumpTimer = 0;
  let revealQueue = [];
  let revealShownAt = 0;
  let revealTimer = 0;
  let revealShowing = false;
  let lastTrick = null;
  let judgeQueue = [];
  let judgeShownAt = 0;
  let judgeTimer = 0;
  let judgeShowing = false;
  let stageSeq = 0;
  let handLayoutTimer = 0;
  let logNewCount = 0;
  let flowSeenLogs = new WeakSet();
  let flowRecentSig = { key: '', t: 0 };

  /* ============================================================
     基础工具
     ============================================================ */
  function q(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function cardDef(name) {
    let def = CARDS[name];
    if (!def && name != null) {
      const key = Object.keys(CARDS).find(function (k) { return CARDS[k].pinyin === name || CARDS[k].name === name; });
      if (key) def = CARDS[key];
    }
    return def || { name: name || '？', pinyin: 'sha', type: 'basic', desc: '' };
  }
  function cardDisplayName(name) { return cardDef(name).name; }
  function cardImg(name) { const d = cardDef(name); return d && d.noArt ? '' : ('assets/cards/' + d.pinyin + '.png'); }
  function cardImgOf(c) { return cardImg(c && c.name); }
  function cardImgTag(c) { const src = cardImgOf(c); return src ? '<img src="' + src + '" alt="" onerror="this.onerror=null;this.style.display=&quot;none&quot;">' : '<span class="card-noimg"></span>'; }
  // 手牌/中央牌共用的牌面组件：左上花色小图标、底部左牌名、底部右点数框
  function cardFaceHTML(c) {
    const def = cardDef(c.name);
    const s = suitOf(c);
    return cardImgTag(c) +
      (s ? '<span class="hc-suit" style="color:' + suitColor(c) + '">' + s.cn + '</span>' : '') +
      '<span class="hc-name">' + esc(def.name) + '</span>' +
      '<span class="hc-rank">' + esc(rankCn(c.rank)) + '</span>';
  }
  function cardCornersHTML(c, topOnly) {
    const s = suitOf(c);
    if (!s) return '';
    const rank = rankCn(c.rank);
    const color = s.color === 'red' ? '#b3261e' : '#1b1b1b';
    return '<span class="card-corner cc-tl" style="color:' + color + '">' + s.cn + '<b>' + esc(rank) + '</b></span>' +
      (topOnly ? '' : '<span class="card-corner cc-br" style="color:' + color + '">' + s.cn + '<b>' + esc(rank) + '</b></span>');
  }
  function seatImg(id) { return 'assets/seat/' + String(id).padStart(3, '0') + '.png'; }
  function bigImg(id) { return 'assets/big/' + String(id).padStart(3, '0') + '.png'; }
  // 分屏立绘横向焦点（0～100，默认 50）：保证左/右半张都能看到脸
  function artFocus(gen) {
    const v = gen && D.FOCUS ? D.FOCUS[gen.id] : null;
    return (typeof v === 'number' && v >= 0 && v <= 100) ? v : 50;
  }
  function kingdomColor(k) { return (D.KINGDOM_COLOR || {})[k] || '#6b6250'; }
  // 势力珠底色过亮时改用深色字（A7：群提亮后仍需 12px 可读）
  function isBrightColor(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return false;
    const r = parseInt(m[1].slice(0, 2), 16) / 255;
    const g = parseInt(m[1].slice(2, 4), 16) / 255;
    const b = parseInt(m[1].slice(4, 6), 16) / 255;
    const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) > 0.45;
  }
  function labelOfGeneral(g) {
    if (!g) return '';
    try { if (D.generalLabel) return D.generalLabel(g); } catch (e) { /* ignore */ }
    return g.name || '';
  }
  // 武将包显示名统一走数据层映射，禁止把内部标识（extras 等）渲染给玩家
  function packNameOf(pack) {
    return D.packDisplayName ? D.packDisplayName(pack) : '';
  }
  function displayName(p) {
    if (!p) return '无人';
    if (p.general) return labelOfGeneral(p.general);
    return p.isHuman ? '你' : (p.name || ('玩家' + (p.seat + 1)));
  }
  // 双将底栏/玩家区「主将名 / 副将名」：过长时副将名缩为人物名前两字，
  // 不能出现「副··」这类无法辨认的截断（神·关羽 → 关羽）。
  function shortDualSub(g, mainName, subGen) {
    if (!subGen) return '';
    const sub = labelOfGeneral(subGen);
    const base = g && g.dualBaseName ? g.dualBaseName(subGen) : sub;
    return (String(mainName || '').length + sub.length >= 5) ? base.slice(0, 2) : sub;
  }
  function rankCn(r) { return (D.RANK_CN || {})[r] || (r || ''); }
  function suitOf(c) { return c && SUITS[c.suit] ? SUITS[c.suit] : null; }
  // 界面显示统一走这里：接受内部 id（spade/heart/…）或已转好的符号，禁止把内部 id 显示给玩家
  function suitCnOf(c) {
    const raw = c && c.suit != null ? String(c.suit) : '';
    if (!raw) return '';
    if (SUITS[raw]) return SUITS[raw].cn;
    const hit = Object.keys(SUITS).find(function (k) { return SUITS[k].cn === raw; });
    return hit ? raw : '';
  }
  function suitColor(c) {
    const s = suitOf(c);
    return s && s.color === 'red' ? '#ff8270' : '#e9e1cf';
  }
  function sourceName(id) {
    if (D.sourceName) return D.sourceName(id);
    if (SKILLS[id] && SKILLS[id].name) return SKILLS[id].name;
    const key = Object.keys(CARDS).find(function (k) { return CARDS[k].name === id || CARDS[k].pinyin === id; });
    if (key) return CARDS[key].name;
    if (window.console && console.warn) console.warn('[SGS] 未找到名称来源：' + id);
    return '';
  }
  function skillName(id) { return sourceName(id); }
  function skillDesc(id) { return (SKILLS[id] && SKILLS[id].desc) || ''; }
  function typeCn(def) {
    if (!def) return '';
    if (def.type === 'basic') return '基本牌';
    if (def.type === 'trick') return '锦囊牌';
    if (def.type === 'delayed') return '延时锦囊';
    if (def.type === 'equip') return '装备牌 · ' + (SLOT_CN[def.subtype] || '');
    return '';
  }
  function cardTip(c) {
    if (!c) return '';
    const def = cardDef(c.name);
    const s = suitOf(c);
    const rank = rankCn(c.rank);
    const head = '【' + def.name + '】' + (s ? ' ' + s.cn + rank : '');
    const extra = [];
    if (def.type === 'equip' && def.range) extra.push('攻击范围 ' + def.range);
    return head + ' · ' + typeCn(def) + (extra.length ? ' · ' + extra.join(' · ') : '') + '\n' + (def.desc || '');
  }
  function hpClass(hp, maxHp) { return hp >= maxHp ? ' is-healthy' : ''; }
  // 体力显示分档（用户决定）：手机档（短横屏，max-height:640）上限 >5 才用数字；
  // 平板/大屏一律勾玉，同屏统一。数字行用勾玉图标代替原来的「♥」。
  function hpPhoneTier() { return global.innerHeight <= 640; }
  function hpUseNumber(maxHp) { return hpPhoneTier() && (maxHp || 0) > 5; }
  function hpNumHTML(hp, maxHp) {
    return '<span class="hp-num"><i class="bead on"></i>' + Math.max(0, hp) + '/' + maxHp + '</span>';
  }
  function beadsHTML(hp, maxHp, extra) {
    const max = Math.max(1, maxHp || 1);
    let h = '<span class="beads">';
    for (let i = 0; i < max; i++) {
      h += '<i class="bead' + (i < hp ? ' on' : '') + (extra || '') + '"></i>';
    }
    return h + '</span>';
  }
  function setHTML(el, html) {
    if (!el) return;
    if (el._lastHTML === html) return;
    el._lastHTML = html;
    el.innerHTML = html;
  }
  function toast(text, warn) {
    if (!els.toastRoot || !text) return;
    const node = document.createElement('div');
    node.className = 'toast' + (warn ? ' is-warn' : '');
    node.textContent = text;
    els.toastRoot.appendChild(node);
    const id = ++toastSeq;
    setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
      if (id === toastSeq) { /* no-op */ }
    }, 2600);
  }
  function playSfxKey(key) {
    try {
      const A = global.SGS_AUDIO;
      if (A && typeof A.play === 'function') A.play(key);
    } catch (e) { /* 静默 */ }
  }

  function sfx(name, arg1, arg2, arg3) {
    try {
      const A = global.SGS_AUDIO;
      if (!A || typeof A[name] !== 'function') return;
      if (name === 'playGeneral') A.playGeneral(arg1, arg2, arg3);
      else A[name](arg1, arg2);
    } catch (e) { /* 音效失败静默 */ }
  }

  /* ============================================================
     提示气泡
     ============================================================ */
  let suppressTipUntil = 0;
  let hoverTipTarget = null; // 悬停弹出的说明属于哪个元素；点击 / 长按弹出的不记
  function showTip(text, target, force) {
    if (!tooltipEl || !text || !target) return;
    // 刚发动技能/点装备格发起动作时，重绘会触发一次 hover，不应自动弹说明；
    // 显式操作（点 ⓘ、长按、点装备格查看）不受抑制。
    if (!force && Date.now() < suppressTipUntil) return;
    hoverTipTarget = force ? null : target;
    tooltipEl.textContent = text;
    tooltipEl.classList.add('is-on');
    const r = target.getBoundingClientRect();
    const w = Math.min(window.innerWidth <= 700 ? 280 : 330, window.innerWidth - 24);
    tooltipEl.style.width = w + 'px';
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(12, Math.min(window.innerWidth - w - 12, left));
    tooltipEl.style.left = left + 'px';
    tooltipEl.style.top = (r.bottom + 9) + 'px';
    const h = tooltipEl.offsetHeight;
    let top = r.bottom + 9;
    if (top + h > window.innerHeight - 10) top = Math.max(10, r.top - h - 9);
    tooltipEl.style.top = top + 'px';
  }
  function hideTip() { hoverTipTarget = null; if (tooltipEl) tooltipEl.classList.remove('is-on'); }

  /* ---------- 武将详情：长按 550ms / 右键 ---------- */
  function closeGeneralInfo() {
    generalInfoOpen = false;
    if (els.generalInfoRoot) els.generalInfoRoot.innerHTML = '';
  }

  function cancelSeatPress() {
    if (seatPressTimer) { clearTimeout(seatPressTimer); seatPressTimer = 0; }
    seatPressInfo = null;
    selfPress = false;
  }

  function isMobileActionUI() {
    return global.innerWidth <= 1100;
  }

  function canMarkSeat(seat) {
    if (!game || !game.players || !game.players[seat]) return false;
    const p = game.players[seat];
    return game.mode !== '1v1' && !game.ddzMode && !game.teamMode && !game.over &&
      p.alive && p.role !== 'lord' && !p.revealed;
  }

  function openSeatAction(seat) {
    if (isMobileActionUI() && canMarkSeat(seat)) openRoleMark(seat);
    else openGeneralInfo(seat);
  }

  function openRoleMark(seat) {
    if (!game || !game.players || !game.players[seat] || !els.generalInfoRoot) return;
    const p = game.players[seat];
    const gen = p.general;
    const cur = seatMarks[seat] || '';
    const opts = [
      { id: 'loyalist', label: '忠臣' },
      { id: 'rebel', label: '反贼' },
      { id: 'renegade', label: '内奸' },
    ];
    const body = '<div class="role-mark-target">' + esc(gen ? labelOfGeneral(gen) : displayName(p)) +
      ' · 身份未知 · 仅自己可见</div>' +
      '<div class="role-mark-options">' + opts.map(function (o) {
        return '<button class="role-mark-btn' + (cur === o.id ? ' is-on' : '') +
          '" data-role-mark="' + o.id + '" data-seat="' + seat + '">' + o.label + '</button>';
      }).join('') +
      '<button class="role-mark-btn is-clear' + (!cur ? ' is-on' : '') +
        '" data-role-mark="" data-seat="' + seat + '">清空</button></div>' +
      '<div class="role-mark-hint">长按敌方座位可再次调整标记</div>';
    els.generalInfoRoot.innerHTML = '<div class="modal-mask general-info-mask">' +
      '<div class="modal role-mark-modal" role="dialog" aria-modal="true" aria-label="身份标记">' +
      '<div class="modal-head"><span class="modal-title">身份标记</span>' +
      '<button class="gi-close" data-gi-close aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' + body + '</div>' +
      '<div class="modal-foot">' +
      '<button class="btn btn-outline" data-gi-info="' + seat + '" style="margin-right:auto">武将详情</button>' +
      '<button class="btn btn-outline" data-gi-close>关闭</button></div>' +
      '</div></div>';
    generalInfoOpen = true;
  }

  function openGeneralInfo(seat) {
    if (!game || !game.players || !game.players[seat]) return;
    const p = game.players[seat];
    const gen = p.general;
    const gen2 = p.secondGeneral;
    const name = gen ? labelOfGeneral(gen) : displayName(p);
    const kingdom = p.kingdom || (gen && gen.kingdom) || '—';
    const color = kingdomColor(kingdom);
    const title = (gen && gen.title ? gen.title : '—') + (gen2 ? ' · 副将 ' + labelOfGeneral(gen2) : '');
    const role = roleLabelFor(game, p) || '？';
    let hpText = Math.max(0, p.hp) + ' / ' + p.maxHp;
    if (gen2) {
      const formula = (game.mode === '5p' || game.mode === '8p')
        ? (gen.hp + '+' + gen2.hp + '−3' + (p.role === 'lord' ? '+1' : '') + '=' + p.maxHp)
        : (gen.hp + '+' + gen2.hp + '→' + p.maxHp + '（双将固定 4，双方≤3 为 3）');
      hpText += '（' + formula + '）';
    }
    const hp = hpText;
    const roleCls = roleClassOf(game, p);
    let skills = (p.skills && p.skills.length) ? p.skills.slice() : ((gen && gen.skills) ? gen.skills.slice() : []);
    skills = skills.filter(function (id, i) { return skills.indexOf(id) === i; });
    // 详情同样不区分主将/副将：两将技能合并，主将在前、副将在后；只保留副将主公技的划线说明。
    const skillHTML = skills.length ? skills.map(function (id) {
      const desc = skillDesc(id) || '暂无描述';
      return '<div class="gi-skill"><b>' + esc(skillName(id)) + '</b><p>' + esc(desc) + '</p></div>';
    }).join('') + ((p.dualInactiveSkills || []).map(function (x) {
      return '<div class="gi-skill is-inactive"><b>' + esc(x.name) + '</b><p>' + esc(x.reason || '副将主公技不生效') + '</p></div>';
    }).join('')) : '<div class="gi-empty">暂无技能</div>';
    const art = gen
      ? '<img src="' + bigImg(gen.id) + '" alt="" onerror="this.onerror=null;this.src=\'' + seatImg(gen.id) + '\'">' +
        (gen2 ? '<div class="gi-dual-art"><img src="' + bigImg(gen2.id) + '" alt="" onerror="this.onerror=null;this.src=\'' + seatImg(gen2.id) + '\'"><span>副将</span></div>' : '')
      : '<div class="gi-empty" style="padding:22px;text-align:center">未选择武将</div>';
    // 当前装备 / 判定 / 手牌数 / 状态
    const equipped = SLOTS.filter(function (slot) { return p.equips && p.equips[slot]; });
    const equipChips = equipped.length ? equipped.map(function (slot) {
      const c = p.equips[slot];
      const su = suitOf(c);
      const def = cardDef(c.name);
      return '<span class="gi-chip"><b>' + esc(SLOT_CN[slot]) + '</b> ' + esc(def.name) +
        (su ? '<em style="color:' + (su.color === 'red' ? '#ff8270' : '#e9e1cf') + '">' + su.cn + rankCn(c.rank) + '</em>' : '') +
        (def.type === 'equip' && def.range ? '<i class="gi-range">攻击范围 ' + def.range + '</i>' : '') + '</span>';
    }).join('') : '<span class="gi-chip is-empty">无</span>';
    const judgeChips = (p.judges || []).length
      ? p.judges.map(function (c) { return '<span class="gi-chip">' + esc(cardDef(c.name).name) + '</span>'; }).join('')
      : '<span class="gi-chip is-empty">无</span>';
    const piles = pilesOf(p).filter(function (x) { return x.key !== 'huashen'; }); // 化身另有一栏
    const pileRows = piles.filter(function (x) { return x.isPile; }).map(function (x) {
      const chips = x.cards ? x.cards.map(function (c) {
        const su = suitOf(c);
        return '<span class="gi-chip">' + esc(cardDef(c.name).name) + (su ? '<em style="color:' + (su.color === 'red' ? '#ff8270' : '#e9e1cf') + '">' + su.cn + rankCn(c.rank) + '</em>' : '') + '</span>';
      }).join('') : '<span class="gi-chip">' + x.n + ' 张（扣置）</span>';
      return '<div class="gi-live-row"><span class="gi-live-label">' + esc(x.label) + '</span><div class="gi-live-chips">' + chips + '</div></div>';
    }).join('');
    const markChips = piles.filter(function (x) { return !x.isPile; }).map(function (x) {
      return '<span class="gi-chip">' + esc(x.label) + (x.flag ? '' : ' × ' + x.n) + '</span>';
    }).join('');
    const liveHTML = '<div class="gi-live">' +
      (equipped.length ? '<div class="gi-live-row"><span class="gi-live-label">装备</span><div class="gi-live-chips">' + equipChips + '</div></div>' : '') +
      '<div class="gi-live-row"><span class="gi-live-label">判定</span><div class="gi-live-chips">' + judgeChips + '</div></div>' +
      pileRows +
      (markChips ? '<div class="gi-live-row"><span class="gi-live-label">标记</span><div class="gi-live-chips">' + markChips + '</div></div>' : '') +
      '<div class="gi-live-row"><span class="gi-live-label">手牌</span><div class="gi-live-chips"><span class="gi-chip">' + (p.hand ? p.hand.length : 0) + ' 张</span>' +
      (p.chained ? '<span class="gi-chip is-warn">横置</span>' : '') + (p.flipped ? '<span class="gi-chip is-warn">翻面</span>' : '') +
      (p.drank ? '<span class="gi-chip is-warn">酒</span>' : '') + '</div></div></div>';
    // 复核13 K9：左慈【化身】可累积到 8 张以上，长按详情面板必须能完整查看。
    // 复用 .gi-chip 现有组件，整块随 .modal-body 滚动，不新建弹层；看其他角色只显示已展示的
    // 那张化身牌（暗置化身牌属于隐藏信息，不在别人的详情里泄露）。
    const hs = p.marks && p.marks.huashen;
    let huashenHTML = '';
    if (hs && Array.isArray(hs.options) && hs.options.length) {
      const mineHS = seat === humanSeat;
      const hsRows = mineHS
        ? hs.options.map(function (o, i) { return { o: o, i: i }; })
        : (hs.options[hs.active] ? [{ o: hs.options[hs.active], i: hs.active }] : []);
      huashenHTML = '<div class="gi-huashen">' +
        '<div class="gi-huashen-head">化身 <b>' + hs.options.length + '</b> 张' +
        (mineHS ? '' : '<span>仅显示已展示</span>') + '</div>' +
        '<div class="gi-huashen-list">' + hsRows.map(function (it) {
          const nm = it.o && it.o.general ? it.o.general.name : '—';
          return '<span class="gi-chip gi-huashen-chip' + (it.i === hs.active ? ' is-active' : '') + '">' +
            esc(nm) + (it.i === hs.active ? '<em>展示中</em>' : '') + '</span>';
        }).join('') + '</div></div>';
    }
    if (!els.generalInfoRoot) return;
    els.generalInfoRoot.innerHTML = '<div class="modal-mask general-info-mask">' +
      '<div class="modal general-info-modal" role="dialog" aria-modal="true" aria-label="武将详情">' +
      '<div class="modal-head"><span class="modal-title">武将详情</span>' +
      '<button class="gi-close" data-gi-close aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="gi-top"><div class="gi-art">' + art + '</div>' +
      '<div class="gi-meta">' +
      '<div class="gi-name">' + esc(name) + '<em class="gi-k" style="--gi-k:' + color + '">' + esc(kingdom) + '</em></div>' +
      '<div class="gi-sub">称号 · ' + esc(title) + '</div>' +
      '<div class="gi-stats"><span>势力 <b>' + esc(kingdom) + '</b></span>' +
      '<span>体力 <b>' + hp + '</b></span>' +
      '<span class="gi-role ' + roleCls + '">身份 <b>' + esc(role) + '</b></span>' +
      (p.alive ? '' : '<span style="color:#e07062">已阵亡</span>') + '</div>' +
      '</div></div>' +
      liveHTML +
      huashenHTML +
      '<div class="gi-skills">' + skillHTML + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-outline" data-gi-close>关闭</button></div>' +
      '</div></div>';
    generalInfoOpen = true;
  }

  function onGeneralInfoClick(e) {
    if (!generalInfoOpen) return;
    const mark = e.target.closest && e.target.closest('[data-role-mark]');
    if (mark) {
      e.preventDefault();
      e.stopPropagation();
      const seat = Number(mark.dataset.seat);
      const val = mark.dataset.roleMark;
      if (val) seatMarks[seat] = val;
      else delete seatMarks[seat];
      closeGeneralInfo();
      if (game) render(game);
      return;
    }
    const info = e.target.closest && e.target.closest('[data-gi-info]');
    if (info) {
      e.preventDefault();
      e.stopPropagation();
      openGeneralInfo(Number(info.dataset.giInfo));
      return;
    }
    const close = e.target.closest && e.target.closest('[data-gi-close]');
    const mask = e.target.classList && e.target.classList.contains('general-info-mask');
    if (close || mask) {
      e.preventDefault();
      e.stopPropagation();
      closeGeneralInfo();
    }
  }

  function onSeatPointerDown(e) {
    if (generalInfoOpen) return;
    if (e.button != null && e.button !== 0) return;
    // 身份珠有自己的点击标记逻辑，不能启动座位长按；否则按住身份珠会同时弹出武将详情。
    if (e.target.closest && e.target.closest('.seat-role')) { cancelSeatPress(); return; }
    const selfEl = e.target.closest ? e.target.closest('#me-portrait') : null;
    if (selfEl) {
      cancelSeatPress();
      hideTip();
      selfPress = true;
      seatPressInfo = { seat: humanSeat, x: e.clientX, y: e.clientY };
      seatPressTimer = setTimeout(function () {
        seatPressTimer = 0;
        seatPressInfo = null;
        selfPress = false;
        suppressSelfClickUntil = Date.now() + 1000;
        openGeneralInfo(humanSeat);
      }, 550);
      return;
    }
    selfPress = false;
    const seatEl = e.target.closest ? e.target.closest('.seat') : null;
    if (!seatEl) return;
    cancelSeatPress();
    hideTip();
    seatPressInfo = { seat: Number(seatEl.dataset.seat), x: e.clientX, y: e.clientY };
    seatPressTimer = setTimeout(function () {
      seatPressTimer = 0;
      const seat = seatPressInfo ? seatPressInfo.seat : null;
      seatPressInfo = null;
      if (seat == null) return;
      suppressSeatClick = { seat: seat, until: Date.now() + 1000 };
      hideTip();
      openSeatAction(seat);
    }, 550);
  }

  function onSeatPointerMove(e) {
    if (!seatPressInfo) return;
    if (Math.abs(e.clientX - seatPressInfo.x) > 8 || Math.abs(e.clientY - seatPressInfo.y) > 8) cancelSeatPress();
  }

  function onSeatPressEnd() {
    cancelSeatPress();
  }

  function onSeatContextMenu(e) {
    const seatEl = e.target.closest ? e.target.closest('.seat') : null;
    if (!seatEl) return;
    e.preventDefault();
    cancelSeatPress();
    hideTip();
    suppressSeatClick = { seat: Number(seatEl.dataset.seat), until: Date.now() + 800 };
    openSeatAction(Number(seatEl.dataset.seat));
  }

  function onSeatClickCapture(e) {
    if (!suppressSeatClick.seat || Date.now() > suppressSeatClick.until) {
      if (suppressSeatClick.seat) suppressSeatClick = { seat: null, until: 0 };
      return;
    }
    const seatEl = e.target.closest ? e.target.closest('.seat') : null;
    if (!seatEl || Number(seatEl.dataset.seat) !== suppressSeatClick.seat) return;
    suppressSeatClick = { seat: null, until: 0 };
    e.preventDefault();
    e.stopPropagation();
  }


  /* ============================================================
     初始化
     ============================================================ */
  function applyViewportScale() {
    const s = Math.min(1.3, Math.max(1, Math.min(global.innerWidth / 997, global.innerHeight / 448)));
    document.documentElement.style.setProperty('--ui-scale', String(Math.round(s * 1000) / 1000));
  }

  function init(h) {
    applyViewportScale();
    hooks = h || {};
    els.app = q('app');
    els.screenMenu = q('screen-menu');
    els.screenSelect = q('screen-select');
    els.screenGame = q('screen-game');
    els.screenResult = q('screen-result');
    els.generalRow = q('general-row');
    els.selectTitle = q('select-title');
    els.selectRole = q('select-role');
    els.selectGoal = q('select-goal');
    els.selectLord = q('select-lord');
    els.selectReason = q('select-reason');
    els.selectHint = q('select-hint');
    els.selectPicked = q('select-picked');
    els.selectScroll = q('select-scroll');
    els.selectMore = q('select-more');
    els.selectMoreN = q('select-more-n');
    els.selectDetailRoot = q('select-detail-root');
    els.btnSelectBack = q('btn-select-back');
    els.btnSwapCandidates = q('btn-swap-candidates');
    els.btnGeneralConfirm = q('btn-general-confirm');
    els.btnSwapDual = q('btn-swap-dual');
    els.selectDualHp = q('select-dual-hp');
    els.tbDeck = q('tb-deck');
    els.tbDiscard = q('tb-discard');
    els.tbTurn = q('tb-turn');
    els.tbPhase = q('tb-phase');
    els.tbPrompt = q('tb-prompt');
    els.tbCount = q('tb-count');
    els.handTimer = q('hand-timer');
    els.actionProgress = q('action-progress');
    els.btnPause = q('btn-pause');
    els.btnLog = q('btn-log');
    els.btnLogClose = q('btn-log-close');
    els.btnMore = q('btn-more');
    els.moreWrap = q('more-wrap');
    els.moreMenu = q('more-menu');
    els.btnSettings = q('btn-settings');
    els.settingsPanel = q('settings-panel');
    els.btnSettingsClose = q('btn-settings-close');
    els.setBgm = q('set-bgm');
    els.setBgmVal = q('set-bgm-val');
    els.setSfx = q('set-sfx');
    els.setSfxVal = q('set-sfx-val');
    els.setAnim = q('set-anim');
    els.setPace = q('set-pace');
    els.btnQuit = q('btn-quit');
    els.btnSurrender = q('btn-surrender');
    els.btnTrust = q('btn-trust');
    els.btnSave = q('btn-save');
    els.btnContinue = q('btn-continue');
    els.phaseBanner = q('phase-banner');
    els.phaseBannerTitle = q('phase-banner-title');
    els.phaseBannerSub = q('phase-banner-sub');
    els.skillBanner = q('skill-banner');
    els.skillBannerTitle = q('skill-banner-title');
    els.skillBannerSub = q('skill-banner-sub');
    els.judgeOverlay = q('judge-overlay');
    els.judgeFace = q('judge-face');
    els.judgeImg = q('judge-img');
    els.judgeSuit = q('judge-suit');
    els.judgeRank = q('judge-rank');
    els.judgeName = q('judge-name');
    els.judgeReason = q('judge-reason');
    els.judgeWho = q('judge-who');
    els.judgeResult = q('judge-result');
    els.flowLayer = q('flow-layer');
    els.wuguTray = q('wugu-tray');
    els.wuguTitle = els.wuguTray ? els.wuguTray.querySelector('.wugu-head b') : null;
    if (els.wuguTitle) wuguDefaultTitle = els.wuguTitle.textContent;
    els.wuguCards = q('wugu-cards');
    els.wuguCount = q('wugu-count');
    els.wuguPicker = q('wugu-picker');
    els.wuguLast = q('wugu-last');
    els.revealBox = q('reveal-box');
    els.revealCard = q('reveal-card');
    els.revealImg = q('reveal-img');
    els.revealSuit = q('reveal-suit');
    els.revealRank = q('reveal-rank');
    els.revealName = q('reveal-name');
    els.revealTitle = q('reveal-title');
    els.revealSub = q('reveal-sub');
    els.table = q('table');
    els.seats = q('seats');
    els.aim = q('aim-layer');
    els.dragon = q('dragon-layer');
    els.chain = q('chain-layer');
    els.phaseOrbit = q('phase-orbit');
    els.orbitPhase = q('orbit-phase');
    els.orbitSub = q('orbit-sub');
    els.orbitTimer = q('orbit-timer');
    els.played = q('played-cards');
    els.fx = q('fx-layer');
    els.mePortrait = q('me-portrait');
    els.meArt = q('me-art');
    els.meRole = q('me-role');
    els.meKingdom = q('me-kingdom');
    els.meName = q('me-name');
    els.meTitle = q('me-title');
    els.meStatus = q('me-status');
    els.meHp = q('me-hp');
    els.meSkills = q('me-skills');
    els.meEquips = q('me-equips');
    els.meJudges = q('me-judges');
    meJudgeHome = els.meJudges ? els.meJudges.parentElement : null;
    // E8：手机短横屏把自己的判定区放到玩家面板底部（手牌区下方空白带右侧）
    meJudgeMobileHost = document.querySelector('#human-panel .human-mid');
    els.meMarks = q('me-marks');
    els.mePiles = q('me-piles');
    els.actionBar = q('action-bar');
    els.hand = q('hand');
    els.handMoreL = q('hand-more-left');
    els.handMoreR = q('hand-more-right');
    els.chooser = q('card-chooser');
    els.logPanel = q('log-panel');
    els.logBody = q('log-body');
    els.logNew = q('log-new');
    els.modalRoot = q('modal-root');
    els.generalInfoRoot = q('general-info-root');
    els.toastRoot = q('toast-root');
    els.resultTitle = q('result-title');
    els.resultSub = q('result-sub');
    els.resultPlayers = q('result-players');
    els.btnAgain = q('btn-again');
    els.btnHome = q('btn-home');

    tooltipEl = document.createElement('div');
    tooltipEl.className = 'sgs-tooltip';
    document.body.appendChild(tooltipEl);

    bindEvents();
    placeActionBar();
    loadSettings();
    showScreen('menu');
  }

  function placeActionBar() {
    if (!els.actionBar) return;
    const host = (global.innerWidth > 1100 && global.innerHeight > 640) ? document.querySelector('.human-mid') : document.querySelector('.table');
    if (!host || els.actionBar.parentElement === host) return;
    if (host.classList.contains('human-mid')) host.insertBefore(els.actionBar, host.firstChild);
    else host.appendChild(els.actionBar);
  }

  // 7.8：手机横屏按钮组默认上移 15px×scale 给手牌上抬留空间；
  // 若上移后按钮（含向上 12px 热区）与右下座位外挂栏间距 <4px，改为「兜底留空位」：
  // 按钮保持原位，手牌区右侧留出按钮宽度，手牌不铺到按钮正下方。
  function updateBarGuard() {
    const scr = document.getElementById('screen-game');
    if (!scr || !els.actionBar) return;
    const shortL = global.innerWidth > global.innerHeight && global.innerHeight <= 640 && global.innerWidth <= 1400;
    if (!shortL) {
      scr.classList.remove('bar-noshift');
      scr.style.removeProperty('--bar-reserve');
      return;
    }
    const table = document.querySelector('#screen-game .table');
    const scale = parseFloat(global.getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
    const bar = (els.actionBar.querySelector('.bar-btns') || els.actionBar).getBoundingClientRect(); // 提示文字不占手牌留白
    if (!table || bar.width < 2) { scr.classList.remove('bar-noshift'); scr.style.removeProperty('--bar-reserve'); return; }
    // 用桌面底边推出「未上移」的按钮位置，避免读取当前（可能已上移）位置造成判定漂移
    const tr = table.getBoundingClientRect();
    const unshiftBottom = tr.bottom - 4;
    const unshiftTop = unshiftBottom - 32 * scale;
    const shiftedTop = unshiftTop - 15 * scale;
    const hotTop = shiftedTop - 12 * scale;
    let conflict = false;
    Array.prototype.forEach.call(document.querySelectorAll('.seat .seat-equip-list'), function (rail) {
      const r = rail.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      if (!(r.left < bar.right && r.right > bar.left)) return;
      // 外挂栏与「按钮体 + 向上热区」任一相交都算冲突（play1/play5 的栏可能压到按钮体下沿）
      // 外挂栏会随座位缩放/动画下移，留 28px 预判余量，避免首判通过后贴到按钮
      if (r.bottom > hotTop - 28 && r.top < bar.bottom + 4) conflict = true;
    });
    const hadNoShift = scr.classList.contains('bar-noshift');
    if (conflict) {
      scr.classList.add('bar-noshift');
      // 792 这类极窄横屏没有横向空间可留：不缩手牌，改用更低的选中上抬（CSS 同断点）避免压住按钮
      // 留白从手牌区「没留白时的右边界」算到按钮左沿；不能从屏幕右边算，否则会把技能列的宽度也重复扣掉
      const wrap = els.hand && els.hand.parentElement;
      const wrapRight = wrap ? wrap.getBoundingClientRect().right + (parseFloat(global.getComputedStyle(wrap).marginRight) || 0) : global.innerWidth;
      const reserve = global.innerWidth < 900 ? 0 : Math.max(0, Math.round(wrapRight - bar.left + 4));
      scr.style.setProperty('--bar-reserve', String(reserve));
    } else {
      scr.classList.remove('bar-noshift');
      scr.style.removeProperty('--bar-reserve');
    }
    // 留白变化后必须重排手牌：JS 绝对定位不会因 margin-right 变化自动回排
    if (!!conflict !== hadNoShift) {
      if (global.requestAnimationFrame) global.requestAnimationFrame(function () { layoutHand(); scheduleLayout(); });
      else { layoutHand(); scheduleLayout(); }
    }
  }

  // MODE-05：设置只有一个 key（sgs.settings.v1），读写也只在 ui.js 这一份实现，
  // main.js 通过 SGS_UI.readSettings / writeSettings 复用，避免两处各写一份 JSON。
  function readSettings() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(SETTINGS_KEY);
      const st = raw ? JSON.parse(raw) : null;
      return st && typeof st === 'object' ? st : {};
    } catch (e) { return {}; }
  }

  function writeSettings(patch) {
    try {
      const st = readSettings();
      Object.keys(patch || {}).forEach(function (k) { st[k] = patch[k]; });
      global.localStorage.setItem(SETTINGS_KEY, JSON.stringify(st));
    } catch (e) { /* ignore */ }
  }

  function loadSettings() {
    try {
      const st = readSettings();
      const A = audioApi();
      if (A) {
        if (typeof st.bgm === 'number') A.bgmVolume = st.bgm / 100;
        if (typeof st.sfx === 'number') A.volume = st.sfx / 100;
      }
      // 没在游戏里设过「动画」就跟随系统的「减弱动画」；设过以游戏内为准
      const mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
      const follow = function () {
        const set = readSettings().anim;
        document.body.classList.toggle('reduce-motion', typeof set === 'boolean' ? !set : !!(mq && mq.matches));
        if (els.setAnim) els.setAnim.checked = !document.body.classList.contains('reduce-motion');
      };
      follow();
      if (mq && mq.addEventListener) mq.addEventListener('change', follow);
      if (st.pace && hooks.onPaceChange) hooks.onPaceChange(st.pace);
    } catch (e) { /* ignore */ }
  }

  function saveSettings(patch) { writeSettings(patch); }

  function bindEvents() {
    els.hand.addEventListener('click', onHandClick);
    els.hand.addEventListener('pointerdown', onHandPressDown);
    els.hand.addEventListener('pointermove', onHandPressMove);
    els.hand.addEventListener('pointerup', onHandPressEnd);
    els.hand.addEventListener('pointercancel', onHandPressEnd);
    els.hand.addEventListener('pointerleave', onHandPressEnd);
    els.hand.addEventListener('contextmenu', onHandContextMenu);
    if (els.hand.parentElement) els.hand.parentElement.addEventListener('scroll', function () {
      handScroll = els.hand.parentElement.scrollLeft || 0;
      updateHandClip();
    }, { passive: true });
    els.seats.addEventListener('click', onSeatsClick);
    els.seats.addEventListener('click', onSeatClickCapture, true);
    els.seats.addEventListener('pointerdown', onSeatPointerDown);
    els.seats.addEventListener('pointermove', onSeatPointerMove);
    els.seats.addEventListener('pointerup', onSeatPressEnd);
    els.seats.addEventListener('pointercancel', onSeatPressEnd);
    els.seats.addEventListener('pointerleave', onSeatPressEnd);
    els.seats.addEventListener('contextmenu', onSeatContextMenu);
    if (els.generalInfoRoot) els.generalInfoRoot.addEventListener('click', onGeneralInfoClick);
    els.mePortrait.addEventListener('click', function (e) {
      if (Date.now() < suppressSelfClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
      onSeatPick(humanSeat);
    });
    els.mePortrait.addEventListener('pointerdown', onSeatPointerDown);
    els.mePortrait.addEventListener('pointermove', onSeatPointerMove);
    els.mePortrait.addEventListener('pointerup', onSeatPressEnd);
    els.mePortrait.addEventListener('pointercancel', onSeatPressEnd);
    els.mePortrait.addEventListener('pointerleave', onSeatPressEnd);
    els.mePortrait.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      cancelSeatPress();
      suppressSelfClickUntil = Date.now() + 800;
      openGeneralInfo(humanSeat);
    });
    els.actionBar.addEventListener('click', onActionBarClick);
    if (els.logBody) els.logBody.addEventListener('scroll', onLogScroll);
    // F2/UI-01：滚动候选区时实时更新「↓ 还有 N 张」。
    if (els.selectScroll) els.selectScroll.addEventListener('scroll', updateSelectMore, { passive: true });
    if (els.logNew) els.logNew.addEventListener('click', function () { els.logBody.scrollTop = els.logBody.scrollHeight; logNewCount = 0; showLogNew(0); });
    els.meSkills.addEventListener('click', onSkillClick);
    els.meSkills.addEventListener('pointerdown', onSkillPressDown);
    els.meSkills.addEventListener('pointermove', onSkillPressMove);
    els.meSkills.addEventListener('pointerup', onSkillPressEnd);
    els.meSkills.addEventListener('pointercancel', onSkillPressEnd);
    els.meSkills.addEventListener('pointerleave', onSkillPressEnd);
    els.meEquips.addEventListener('click', onEquipClick);
    if (els.meJudges) els.meJudges.addEventListener('click', onJudgeClick);
    els.generalRow.addEventListener('click', onGeneralClick);
    els.generalRow.addEventListener('pointerdown', onGeneralPointerDown);
    els.generalRow.addEventListener('pointermove', onGeneralPointerMove);
    els.generalRow.addEventListener('pointerup', clearLongPress);
    els.generalRow.addEventListener('pointercancel', clearLongPress);
    els.generalRow.addEventListener('pointerleave', clearLongPress);
    els.generalRow.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    if (els.btnSwapCandidates) els.btnSwapCandidates.addEventListener('click', onSwapCandidates);
    if (els.selectDetailRoot) els.selectDetailRoot.addEventListener('click', onSelectDetailClick);
    els.btnGeneralConfirm.addEventListener('click', onGeneralConfirm);
    if (els.btnSwapDual) els.btnSwapDual.addEventListener('click', onSwapDual);
    els.modalRoot.addEventListener('click', onModalClick);
    els.chooser.addEventListener('click', onChooserClick);
    els.btnLog.addEventListener('click', function () { setLog(!logOpen); });
    if (els.btnPause) els.btnPause.addEventListener('click', triggerPause);
    if (els.btnMore) els.btnMore.addEventListener('click', function (e) {
      e.stopPropagation();
      setMore(!moreOpen);
    });
    if (els.moreMenu) els.moreMenu.addEventListener('click', function (e) {
      const item = e.target.closest ? e.target.closest('button') : null;
      if (item) setMore(false);
    });
    if (els.btnSettings) els.btnSettings.addEventListener('click', function () { setSettings(!settingsOpen); });
    if (els.btnSettingsClose) els.btnSettingsClose.addEventListener('click', function () { setSettings(false); });
    if (els.setBgm) els.setBgm.addEventListener('input', onBgmVolume);
    if (els.setSfx) els.setSfx.addEventListener('input', onSfxVolume);
    if (els.setAnim) els.setAnim.addEventListener('change', onAnimToggle);
    if (els.setPace) els.setPace.addEventListener('click', onPacePick);
    els.btnLogClose.addEventListener('click', function () { setLog(false); });
    els.btnQuit.addEventListener('click', function () { if (hooks.onQuit) hooks.onQuit(); });
    if (els.btnSurrender) els.btnSurrender.addEventListener('click', function () { if (hooks.onSurrender) hooks.onSurrender(); });
    if (els.btnTrust) els.btnTrust.addEventListener('click', function () { if (hooks.onTrust) hooks.onTrust(); });
    if (els.btnSave) els.btnSave.addEventListener('click', function () { if (hooks.onSave) hooks.onSave(); });
    if (els.btnContinue) els.btnContinue.addEventListener('click', function () { if (hooks.onContinue) hooks.onContinue(); });
    els.btnAgain.addEventListener('click', function () { if (hooks.onAgain) hooks.onAgain(); });
    els.btnHome.addEventListener('click', function () { if (hooks.onHome) hooks.onHome(); });

    // 触摸点击后浏览器会补发 mouseover：说明浮层只给真鼠标悬停用
    let touchPointer = false;
    document.addEventListener('pointerover', function (e) { touchPointer = e.pointerType === 'touch'; }, true);
    document.addEventListener('mouseover', function (e) {
      if (touchPointer) return;
      const t = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!t) {
        // 鼠标底下的元素重画后不会再收到 mouseout：移到没有说明的地方时补收一次
        if (hoverTipTarget) hideTip();
        return;
      }
      // 选牌/选目标时，座位上的武将介绍不得弹出
      const seat = t.closest && t.closest('.seat');
      if (seat && (sel.action || tablePick) && !t.closest('.eq-bar')) { hideTip(); return; }
      showTip(t.getAttribute('data-tip'), t);
    });
    // 手机触摸没有 mouseout：点击/触摸任何区域先关闭旧浮层（点到另一个 data-tip 元素也一样，
    // 新的说明只由 ⓘ 单击或长按重新弹出）
    document.addEventListener('pointerdown', function () {
      hideTip();
    }, true);
    // 「更多」菜单：点外部关闭（顶栏按钮/菜单内部不触发）
    document.addEventListener('pointerdown', function (e) {
      if (!moreOpen) return;
      if (els.moreWrap && e.target && els.moreWrap.contains(e.target)) return;
      setMore(false);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') hideTip();
    });
    document.addEventListener('mouseout', function (e) {
      const t = e.target.closest ? e.target.closest('[data-tip]') : null;
      if (!t) return;
      const to = e.relatedTarget;
      if (to && t.contains(to)) return;
      hideTip();
    });
    document.addEventListener('click', function (e) {
      if (!chooser) return;
      if (e.target.closest && (e.target.closest('.card-chooser') || e.target.closest('.hand-card'))) return;
      closeChooser();
    }, true);
    window.addEventListener('resize', function () {
      applyViewportScale();
      placeActionBar();
      updateBarGuard();
      layoutJudgeOverlay();
      if (screen === 'select') { try { layoutSelectCards(); } catch (e) { /* ignore */ } }
      // 横竖屏切换时座位坐标/尺寸需要重算；重建座位后保持原事件绑定
      seatGame = null;
      if (game && screen === 'game') {
        try { render(game); } catch (e) { /* ignore */ }
      }
      scheduleLayout();
      drawAim();
      hideTip();
    });
    if (typeof ResizeObserver !== 'undefined' && els.hand && els.hand.parentElement) {
      try { new ResizeObserver(function () { scheduleLayout(); }).observe(els.hand.parentElement); } catch (e) { /* ignore */ }
    }
    document.addEventListener('keydown', onKeyDown);
  }

  // 弹层打开时按键只归弹层：Esc 关掉最上面一层，Enter 不落到底下的牌桌
  // （焦点在弹层按钮上时，Enter 仍由浏览器触发该按钮）。返回 true 表示已处理。
  function overlayKey(esc) {
    const saves = document.querySelector('.saves-panel.is-open'); // 存档、战绩
    if (saves) { if (esc) { const b = saves.querySelector('.saves-x'); if (b) b.click(); } return true; }
    if (esc && global.SGS_HERO && global.SGS_HERO.close()) return true;
    if (fatalError) return true;
    if (confirmOpen) { if (esc) { const b = els.modalRoot.querySelector('[data-c="0"]'); if (b) b.click(); } return true; }
    // 暂停遮罩只能点「继续游戏」解除（与返回键一致）
    if (document.querySelector('#resume-overlay.is-on')) return true;
    if (generalInfoOpen) { if (esc) closeGeneralInfo(); return true; }
    if (settingsOpen) { if (esc) setSettings(false); return true; }
    if (logOpen) { if (esc) setLog(false); return true; }
    if (moreOpen) { if (esc) setMore(false); return true; }
    if (els.selectDetailRoot && els.selectDetailRoot.firstChild) { if (esc) closeSelectDetail(); return true; }
    return false;
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' && e.key !== 'Enter') return;
    if (overlayKey(e.key === 'Escape')) return;
    if (e.key === 'Escape') {
      if (chooser) { closeChooser(); return; }
      const req = pending && pending.req;
      if (req && req.type === 'play' && sel.action) { cancelPlay(); return; }
      if (req && req.type === 'response') { resolveAnswer(null); return; }
      if (req && req.type === 'chooseTargets') { cancelTargets(); return; }
      if (barOptionMode(req)) {
        const no = req.options.find(isDeclineOption);
        if (no) resolveAnswer(no.id);
        return;
      }
      if (req && ['chooseCards', 'chooseCardFrom', 'chooseHiddenCard', 'arrange', 'pickFrom', 'distribute'].includes(req.type)) {
        const min = req.min || 0;
        if (min === 0 && !req.must) resolveAnswer(defaultEmpty(req));
      }
      return;
    }
    if (e.key === 'Enter') {
      const req = pending && pending.req;
      if (!req) return;
      if (req.type === 'play') { if (playReady()) submitPlay(); }
      else if (req.type === 'response') { if (respSel) submitResponse(); }
      else if (req.type === 'chooseGeneral') { if (selectIdx >= 0) onGeneralConfirm(); }
      else if (req.type === 'chooseCards' && handPickMode(req)) {
        if (!confirmHandPick()) toast('请按要求选择手牌', true);
      }
      else if (req.type === 'chooseTargets') { if (!confirmTargets()) toast('请先点击牌桌上的角色', true); }
      else if (['chooseCards', 'chooseCardFrom', 'chooseHiddenCard', 'arrange', 'pickFrom', 'distribute'].includes(req.type)) {
        modalConfirm();
      }
    }
  }

  function defaultEmpty(req) {
    if (req.type === 'chooseCards' || req.type === 'chooseTargets') return [];
    if (req.type === 'chooseCardFrom') return null;
    return null;
  }

  /* ============================================================
     屏幕 / 游戏绑定
     ============================================================ */
  function showScreen(name) {
    screen = name;
    const map = { menu: els.screenMenu, select: els.screenSelect, game: els.screenGame, result: els.screenResult };
    Object.keys(map).forEach(function (k) {
      const el = map[k];
      if (el) el.classList.toggle('is-active', k === name);
    });
    if (name !== 'game') {
      closeChooser(); setLog(false); setSettings(false); setMore(false);
      if (els.aim) els.aim.innerHTML = '';
      if (els.skillBanner) els.skillBanner.classList.remove('is-on');
      hideHandReveal();
      clearJudgeOverlay();
      clearFlowFx();
      closeGeneralInfo();
    }
    // 遮罩在各页之外，离开对局时要自己收起
    if (name !== 'game' && name !== 'select') {
      const ov = document.getElementById('resume-overlay');
      if (ov) ov.classList.remove('is-on');
    }
    if (name === 'game') { handDirty = false; scheduleLayout(); }
  }

  function bindGame(g) {
    game = g;
    last.damageMuteUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1500;
    humanSeat = g && g.humanSeat != null ? g.humanSeat : 0;
    if (els.screenGame) {
      els.screenGame.classList.toggle('mode-1v1', !!(g && g.mode === '1v1'));
      ['8p', '5p', '3v3', '2v2', 'ddz'].forEach(function (m) {
        els.screenGame.classList.toggle('mode-' + m, !!(g && g.mode === m));
      });
    }
    lastPhaseShown = null;
    hoverSeat = null;
    heldBarHTML = ''; holdUntil = 0;
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
    if (skillBannerTimer) { clearTimeout(skillBannerTimer); skillBannerTimer = 0; }
    hideHandReveal();
    if (els.skillBanner) { els.skillBanner.classList.remove('is-on'); els.skillBanner.innerHTML = ''; }
    if (els.aim) els.aim.innerHTML = '';
    pending = null;
    tablePick = null;
    sel.action = null; sel.cards = []; sel.targets = [];
    respSel = null; respCardId = null;
    chooser = null;
    modalReq = null; m = null;
    pickState = null;
    fatalError = null; lastFatalHTML = '';
    resultFor = null;
    clearCountdown();
    seatMarks = {};
    seatEqSeen = {};
    seatEqFlash = {};
    effectsGame = null;
    seatGame = null;
    seatEls.clear();
    if (els.seats) els.seats.innerHTML = '';
    if (els.modalRoot) els.modalRoot.innerHTML = '';
    if (els.hand) els.hand.innerHTML = '';
    if (els.played) { els.played.innerHTML = ''; els.played.classList.remove('is-cover'); }
    if (els.fx) els.fx.innerHTML = '';
    last.handSig = ''; last.skillSig = ''; last.equipSig = ''; last.judgeSig = '__init__';
    last.logLen = -1; last.logTail = null; last.recentLen = 0; last.recentTail = null; last.recentInit = true;
    last.sfxLogLen = 0; last.sfxLogTail = null;
    last.judgeLogLen = 0; last.judgeLogTail = null;
    last.flowLogLen = 0; last.flowLogTail = null;
    lastTrick = null;
    cancelSeatPress();
    closeGeneralInfo();
    clearJudgeOverlay();
    clearFlowFx();
    last.tableSig = ''; last.tableCards = null; if (els.played) els.played.innerHTML = ''; last.hp = {}; last.actionHTML = ''; last.modalHTML = '';
    meArtKey = ''; handDirty = false;
    if (els.logBody) els.logBody.innerHTML = '';
    try {
      if (new URLSearchParams(global.location.search).get('log') === '1') setLog(true);
    } catch (e) { /* ignore */ }
    showScreen('game');
    render(g);
  }

  function request(req, resolve) {
    clearCountdown(); // 切换请求先清掉上一请求的读秒宿主，避免残留「结束出牌 60s」
    // 弹窗/选牌类请求没有可点的操作条按钮：先恢复按钮原文，读秒只留手牌区角标
    if (needsModal(req)) resetBarCountdown();
    pending = { req: req, resolve: resolve };
    requestAt = Date.now();
    sel.action = null; sel.cards = []; sel.targets = [];
    respSel = null; respCardId = null; chooser = null;
    modalReq = null; m = null;
    last.actionHTML = ''; last.modalHTML = '';
    tablePick = (req.type === 'chooseTargets') ? { req: req, selected: [] } : null;
    hideTip();
    if (req.type === 'chooseGeneral') {
      selectIdx = -1;
      selectSig = '';
      showScreen('select');
      renderSelect(game);
    } else {
      if (screen !== 'game') showScreen('game');
      render(game);
    }
    startCountdown(req);
  }

  function pauseCountdown() {
    if (!countdownReq || countdownPaused) return;
    countdownRemainMs = Math.max(0, countdownEnd - Date.now());
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    countdownPaused = true;
  }
  function resumeCountdown() {
    if (!countdownPaused || !countdownReq) return;
    countdownPaused = false;
    countdownEnd = Date.now() + countdownRemainMs;
    runCountdown(countdownReq);
  }

  // 读秒只在「当前可点的主操作按钮」里：先操作条的主按钮，
  // 主按钮不可点时退到同组可点按钮（不响应/取消），都没有才用手牌区角标。
  let countdownHost = null;

  function countdownCandidates() {
    const list = [];
    const push = function (b) { if (b) list.push(b); };
    if (els.actionBar) {
      Array.prototype.forEach.call(els.actionBar.querySelectorAll('.bar-btn'), push);
    }
    return list;
  }

  function activeCountdownButton() {
    const list = countdownCandidates().filter(function (b) {
      const r = b.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    });
    if (!list.length) return null;
    const primary = list.find(function (b) {
      return !b.disabled && (b.classList.contains('is-primary') || b.classList.contains('is-danger') ||
        b.classList.contains('btn-primary'));
    });
    if (primary) return primary;
    const anyEnabled = list.find(function (b) { return !b.disabled; });
    if (anyEnabled) return anyEnabled;
    // 必选的选牌（弃牌等）没选够时只有一个禁用的主按钮：读秒仍放在它里面，不退到手牌角标压牌名
    return list.find(function (b) { return b.dataset.act === 'pick-confirm' || b.dataset.act === 'target-confirm'; }) || null;
  }

  // 清掉主操作按钮上的读秒后缀，恢复按钮原文
  function resetBarCountdown() {
    countdownCandidates().forEach(function (b) {
      if (b.dataset.base) { b.textContent = b.dataset.base; delete b.dataset.base; }
      b.classList.remove('is-warn');
      b.removeAttribute('title');
    });
  }

  function clearCountdown() {
    countdownHost = null;
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    countdownEnd = 0;
    countdownReq = null;
    countdownPaused = false;
    countdownRemainMs = 0;
    resetBarCountdown();
    if (els.tbCount) {
      els.tbCount.textContent = '';
      els.tbCount.classList.remove('is-warn');
    }
    if (els.handTimer) {
      els.handTimer.textContent = '';
      els.handTimer.classList.remove('is-on', 'is-warn');
    }
    if (els.actionProgress) { els.actionProgress.style.width = '0%'; els.actionProgress.classList.remove('is-warn'); }
    if (els.orbitTimer) {
      els.orbitTimer.textContent = '';
      els.orbitTimer.classList.remove('is-on', 'is-warn');
    }
  }

  // 读秒只显示一处：有主操作按钮时只写按钮，否则退到手牌区角标。
  // 顶栏 tb-count 与桌面中央 orbit-timer 一律清空，避免同一时刻出现多处读秒。
  function setCountdownDisplay(left) {
    const warn = left <= 10;
    const label = '剩余 ' + left + 's';
    if (els.actionProgress) {
      const pct = countdownTotalSecs ? Math.max(0, Math.min(100, (left / countdownTotalSecs) * 100)) : 0;
      els.actionProgress.style.width = pct.toFixed(1) + '%';
      els.actionProgress.classList.toggle('is-warn', warn);
    }
    const modalReq = !!(pending && needsModal(pending.req));
    const main = modalReq ? null : activeCountdownButton();
    // 换宿主按钮时先把上一个按钮的读秒后缀清掉，保证任何时刻只有一处读秒
    if (countdownHost && countdownHost !== main) {
      if (countdownHost.dataset.base) {
        countdownHost.textContent = countdownHost.dataset.base;
        delete countdownHost.dataset.base;
      }
      countdownHost.classList.remove('is-warn');
      countdownHost.removeAttribute('title');
    }
    countdownHost = main || null;
    if (main) {
      const base = main.dataset.base || main.textContent.replace(/\s+\d+s$/, '');
      main.dataset.base = base;
      main.textContent = base + ' ' + left + 's';
      main.classList.toggle('is-warn', warn);
      main.title = warn ? '剩余时间不足 10 秒，超时由 AI 代操作' : '剩余操作时间，超时由 AI 代操作';
    }
    if (els.tbCount) {
      els.tbCount.textContent = '';
      els.tbCount.classList.remove('is-warn');
    }
    if (els.orbitTimer) {
      els.orbitTimer.textContent = '';
      els.orbitTimer.classList.remove('is-on', 'is-warn');
    }
    if (els.handTimer) {
      if (main) {
        els.handTimer.textContent = '';
        els.handTimer.classList.remove('is-on', 'is-warn');
      } else {
        els.handTimer.textContent = '⏱ ' + label;
        els.handTimer.classList.add('is-on');
        els.handTimer.classList.toggle('is-warn', warn);
      }
    }
  }

  function defaultAnswer(req) {
    if (!req) return null;
    switch (req.type) {
      case 'play': return { kind: 'end' };
      case 'response': return null;
      case 'chooseCards': return (req.cards || []).slice(0, req.min || 0).map(function (c) { return c.id; });
      case 'chooseTargets': return (req.candidates || []).slice(0, req.min || 0);
      case 'chooseOption': {
        const list = req.options || [];
        const no = list.find(function (o) { return o.id === 'no' || o.id === 'cancel'; });
        return no ? no.id : (list[0] ? list[0].id : null);
      }
      case 'chooseCardFrom': {
        const ch = req.must && (req.choices || [])[0];
        if (!ch) return null;
        return ch.zone === 'hand' ? { zone: 'hand', index: 0 } : (ch.zone === 'equip' ? { zone: 'equip', slot: ch.slot } : { zone: 'judge', cardId: ch.card.id });
      }
      case 'arrange': return { top: (req.cards || []).slice(), bottom: [] };
      case 'pickFrom': return req.cards && req.cards[0] ? req.cards[0].id : null;
      case 'distribute': return (req.cards || []).map(function (c) { return { cardId: c.id, seat: humanSeat }; });
      case 'chooseGeneral': return { index: 0 };
      default: return null;
    }
  }

  function autoActForHuman(req) {
    if (!req) return;
    let ai = null;
    try {
      if (global.SGS && global.SGS.AI && game) {
        ai = new global.SGS.AI(game, humanSeat, { speed: 0, aiLevel: 'normal' });
      }
    } catch (e) { ai = null; }
    const fallback = function () {
      if (!pending || pending.req !== req) return;
      resolveAnswer(defaultAnswer(req));
    };
    if (!ai) { fallback(); return; }
    Promise.resolve(ai.decide(req)).then(function (ans) {
      if (!pending || pending.req !== req) return;
      resolveAnswer(ans == null ? defaultAnswer(req) : ans);
    }).catch(function () {
      fallback();
    });
  }

  function tickCountdown(req) {
    if (countdownPaused || !req) return;
    const left = Math.max(0, Math.ceil((countdownEnd - Date.now()) / 1000));
    setCountdownDisplay(left);
    if (left <= 0) {
      if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
      if (pending && pending.req === req) {
        toast('操作超时，AI 已代你行动');
        autoActForHuman(req);
      }
    }
  }
  function runCountdown(req) {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = 0; }
    tickCountdown(req);
    countdownTimer = setInterval(function () { tickCountdown(req); }, 500);
  }
  function startCountdown(req) {
    clearCountdown();
    // 选将页不显示读秒；人类出牌/响应是 UI 读秒（引擎没有超时机制，仅展示）
    if (!req || req.type === 'chooseGeneral') return;
    const secs = req.type === 'play' ? 90 : (req.type === 'response' ? 45 : 60);
    countdownReq = req;
    countdownPaused = false;
    countdownRemainMs = secs * 1000;
    countdownTotalSecs = secs;
    countdownEnd = Date.now() + countdownRemainMs;
    // 暂停期间才到达的请求：只显示满额读秒，等 resumeCountdown() 再开始走
    if (game && game.paused) {
      countdownPaused = true;
      setCountdownDisplay(secs);
      return;
    }
    runCountdown(req);
  }

  function freeze(req) {
    tablePick = req.type === 'chooseTargets' ? { req: req, selected: [] } : null;
    pending = { req: req, resolve: function () {} };
    sel.action = null; sel.cards = []; sel.targets = [];
    respSel = null; respCardId = null; chooser = null;
    modalReq = null; m = null;
    last.actionHTML = ''; last.modalHTML = '';
    if (req.type === 'chooseGeneral') {
      selectIdx = -1; selectSig = '';
      showScreen('select');
      renderSelect(game);
    } else {
      showScreen('game');
      render(game);
    }
  }

  function resolveAnswer(ans) {
    clearCountdown();
    lastAnswer = ans;
    const p = pending;
    if (screen === 'game' && p && p.req && (p.req.type === 'play' || p.req.type === 'response') && els.actionBar) {
      heldBarHTML = els.actionBar.innerHTML;
      holdUntil = Date.now() + 650;
    }
    pending = null;
    tablePick = null;
    hideHandReveal();
    sel.action = null; sel.cards = []; sel.targets = [];
    respSel = null; respCardId = null; chooser = null;
    modalReq = null; m = null;
    pickState = null;
    hideChooser();
    if (p && typeof p.resolve === 'function') {
      try { p.resolve(ans); } catch (e) { console.error(e); }
    }
    if (screen === 'select') showScreen('game');
    if (game) render(game);
  }

  function showError(err) {
    fatalError = err || new Error('未知错误');
    console.error('[SGS-UI]', err);
    if (!els.modalRoot) return;
    renderFatal();
    if (err && err.message) toast('运行错误：' + err.message, true);
  }

  /* ============================================================
     主渲染
     ============================================================ */
  // 进入对局前预加载本局用到的武将头像与手牌卡图，避免首帧空白
  function preloadGameAssets(g) {
    if (!g || !g.players || !global.Image) return;
    const urls = [];
    g.players.forEach(function (p) {
      if (p && p.general && p.general.id != null) urls.push('assets/seat/' + String(p.general.id).padStart(3, '0') + '.png');
    });
    // 玩家区/对局头像用的是大立绘：提前解码，避免进入对局时空白一瞬
    const me = g.players[g.humanSeat];
    if (me && me.general && me.general.id != null) urls.push(bigImg(me.general.id));
    (g.players || []).forEach(function (p) {
      (p.hand || []).slice(0, 12).forEach(function (c) {
        const def = cardDef(c.name);
        if (def && !def.noArt && def.pinyin) urls.push('assets/cards/' + def.pinyin + '.png');
      });
    });
    urls.forEach(function (u) {
      if (preloaded[u]) return;
      preloaded[u] = true;
      const img = new global.Image();
      img.decoding = 'async';
      img.src = u;
    });
  }
  const preloaded = {};

  function render(g) {
    detectDdzAuction(g);
    if (!g) return;
    game = g;
    if (fatalError) { renderFatal(); return; }
    if (g.over) { showResult(g); return; }
    // 复核10 U1：身份局选将期间（主公先选）人类没有请求时显示等待态。
    const waitingLord = typeof g.draftWaiting === 'function' && g.draftWaiting();
    const humanAskInFlight = !!(g.pendingRequest && g.pendingRequest.type === 'chooseGeneral' &&
      g.pendingRequest.player && g.pendingRequest.player.isHuman);
    const pendingSelect = !!(pending && pending.req && pending.req.type === 'chooseGeneral');
    if (waitingLord) {
      if (screen !== 'select') showScreen('select');
      renderSelectWaiting(g, 'lord');
      return;
    }
    const meNow = g.players ? g.players[g.humanSeat] : null;
    const humanIsLord = !!(meNow && meNow.role === 'lord');
    // 当前该选将的座位不是人类时才显示「等待轮到你选将」；人类刚点确定、引擎还没应用答案的
    // 那一帧属于人类自己的回合，不能再把刚切到 game 的 screen 切回 select（复核10 U1）。
    const draftTurnSeat = (g._draftOrder || [])[g._draftIndex];
    if (g._draftActive && !humanIsLord && meNow && !meNow.general &&
        draftTurnSeat !== g.humanSeat && !humanAskInFlight && !pendingSelect) {
      if (screen !== 'select') showScreen('select');
      renderSelectWaiting(g, 'turn');
      return;
    }
    if (screen === 'select') {
      // 选将已结束（例如 demo/自动推进走完，没有 chooseGeneral 请求）时不能停在选将页，
      // 否则对局渲染/特效/语音整条链路都不会执行（复核10 U1 回归）。
      if (g.started && !pendingSelect && !g._draftActive) {
        showScreen('game');
      } else {
        renderSelect(g);
        return;
      }
    }
    if (screen !== 'game') return;

    renderTop(g);
    if (g.phase && g.phase !== 'init' && g.phase !== lastPhaseShown) {
      lastPhaseShown = g.phase;
      showPhaseBanner(g);
    }
    preloadGameAssets(g);
    renderSeats(g);
    clampSeatBeads();
    renderMe(g);
    renderHand(g);
    layoutHand();
    scheduleLayout();
    if (handLayoutTimer) clearTimeout(handLayoutTimer);
    handLayoutTimer = setTimeout(function () { handLayoutTimer = 0; layoutHand(); }, 90);
    renderActionBar(g);
    updateBarGuard();
    // 外挂栏可能在首帧后才完成布局/缩放：稍后再判一次，避免按钮与栏贴边漏判
    if (global.setTimeout) { global.setTimeout(updateBarGuard, 80); global.setTimeout(updateBarGuard, 220); }
    renderCenter(g);
    renderLog(g);
    renderModal(g);
    detectEffects(g);
  }

  /* ---------- 阶段横幅 ---------- */
  // 复核13 G3：斗地主叫/抢/地主动画的稳定状态类。与 FX 定时器同寿命（横幅 780ms），
  // 供 qa_e2e 的 shot idle 断言直接查询「动画是否还在播」，不新增 UI 组件。
  const DDZ_FX_CLASSES = ['is-ddz-call', 'is-ddz-rob', 'is-ddz-landlord', 'is-ddz-pass'];
  function clearDdzFxClasses(el) {
    if (!el) return;
    DDZ_FX_CLASSES.forEach(function (c) { el.classList.remove(c); });
  }
  function showBannerText(title, sub, fxCls) {
    if (!els.phaseBanner || !title) return;
    els.phaseBannerTitle.textContent = title;
    els.phaseBannerSub.textContent = sub || '';
    els.phaseBanner.classList.remove('is-on');
    clearDdzFxClasses(els.phaseBanner);
    if (fxCls) String(fxCls).split(/\s+/).forEach(function (c) {
      if (c && DDZ_FX_CLASSES.indexOf(c) >= 0) els.phaseBanner.classList.add(c);
    });
    if (els.phaseOrbit) els.phaseOrbit.classList.add('is-suppressed');
    void els.phaseBanner.offsetWidth;
    els.phaseBanner.classList.add('is-on');
    placeSkillBanner();
    if (phaseTimer) clearTimeout(phaseTimer);
    phaseTimer = setTimeout(function () {
      if (els.phaseBanner) { els.phaseBanner.classList.remove('is-on'); clearDdzFxClasses(els.phaseBanner); }
      if (els.phaseOrbit) els.phaseOrbit.classList.remove('is-suppressed');
    }, 780);
  }

  function showPhaseBanner(g) {
    if (!els.phaseBanner || !g) return;
    const name = PHASE_CN[g.phase];
    if (!name) return;
    const cur = g.players && g.players[g.currentSeat];
    showBannerText(name, cur ? (cur.isHuman ? '你的回合' : displayName(cur)) : '');
  }

  // 斗地主叫/抢地主：阶段大字 + 座位浮字/光圈（引擎只发 recent 事件）
  function detectDdzAuction(g) {
    if (!g || !g.ddzMode) return;
    const list = g.recent || [];
    if (last.ddzAuctionGame !== g) {
      last.ddzAuctionGame = g;
      last.ddzAuctionLen = g.started ? list.length : 0;
    }
    if (list.length < last.ddzAuctionLen) last.ddzAuctionLen = 0;
    for (let i = last.ddzAuctionLen; i < list.length; i++) {
      const ev = list[i];
      if (!ev) continue;
      if (ev.kind === 'ddzAuction') {
        const nm = (g.players[ev.seat] && displayName(g.players[ev.seat])) || '';
        if (ev.action === 'call') {
          showBannerText('叫地主', nm, 'is-ddz-call');
          if (ev.seat != null) { floatAt(ev.seat, '叫地主', 'is-info', 'is-ddz-call'); ringAt(ev.seat, 'gold', 'is-ddz-call'); }
          playSfxKey('click');
        } else if (ev.action === 'rob') {
          showBannerText('抢地主', nm + (ev.mult > 1 ? ' · 倍率 ×' + ev.mult : ''), 'is-ddz-rob');
          if (ev.seat != null) { floatAt(ev.seat, '×' + ev.mult, 'is-info', 'is-ddz-rob'); ringAt(ev.seat, 'gold', 'is-ddz-rob'); }
          playSfxKey('click');
        } else {
          showBannerText(ev.rob ? '不抢' : '不叫', nm, 'is-ddz-pass');
        }
      } else if (ev.kind === 'ddzLandlord') {
        const nm = (g.players[ev.seat] && displayName(g.players[ev.seat])) || '';
        showBannerText(ev.forced ? '指定地主' : '地主', nm + ' · 倍率 ×' + ev.mult, 'is-ddz-landlord');
        if (ev.seat != null) { floatAt(ev.seat, '地主', 'is-info', 'is-ddz-landlord'); ringAt(ev.seat, 'gold', 'is-ddz-landlord'); }
      }
    }
    last.ddzAuctionLen = list.length;
  }

  function cardInfoOfText(text) {
    const m = /【(.+?)】([♠♥♣♦])(A|10|[2-9]|J|Q|K)/.exec(String(text || ''));
    if (!m) return null;
    const name = m[1], suit = m[2], rank = m[3];
    const key = Object.keys(CARDS).find(function (k) { return CARDS[k].name === name; });
    return {
      name: name, suit: suit, rank: rank,
      color: (suit === '♥' || suit === '♦') ? 'red' : 'black',
      label: '【' + name + '】' + suit + rank,
      img: key && !CARDS[key].noArt ? ('assets/cards/' + CARDS[key].pinyin + '.png') : '',
    };
  }

  function cardInfoByName(name) {
    const key = Object.keys(CARDS).find(function (k) { return CARDS[k].name === name; });
    if (!key) return null;
    return { name: name, suit: '', rank: '', color: '', label: '【' + name + '】', img: (!CARDS[key] || CARDS[key].noArt) ? '' : ('assets/cards/' + CARDS[key].pinyin + '.png') };
  }

  function flowSeatOf(name) {
    if (!game || !name) return null;
    const n = String(name).trim();
    for (const p of (game.players || [])) {
      const gen = p.general;
      const names = [];
      if (p.isHuman) { names.push('你'); if (gen) names.push('你（' + gen.name + '）'); }
      if (gen) { names.push(gen.name); names.push(labelOfGeneral(gen)); }
      if (p.name) names.push(p.name);
      if (names.indexOf(n) >= 0) return p.seat;
    }
    return null;
  }

  function flowPoint(seat) {
    if (!els.flowLayer) return null;
    let el = null;
    if (seat == null) {
      el = q('table-center');
    } else if (seat === humanSeat) {
      el = els.mePortrait;
    } else {
      const root = seatEls.get(seat);
      el = root || null;
    }
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const lr = els.flowLayer.getBoundingClientRect();
    if (!r.width && !r.height) return { x: lr.width / 2, y: lr.height / 2 };
    return { x: r.left - lr.left + r.width / 2, y: r.top - lr.top + r.height * 0.45 };
  }

  function wuguSourcePoint() {
    if (!els.flowLayer) return null;
    const el = els.wuguCards || els.wuguTray;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const lr = els.flowLayer.getBoundingClientRect();
    return { x: r.left - lr.left + r.width / 2, y: r.top - lr.top + r.height / 2 };
  }

  function setWuguPicker(seat) {
    seatEls.forEach(function (root, s) {
      root.classList.toggle('is-wugu-picker', s === seat);
    });
    if (els.mePortrait) els.mePortrait.classList.toggle('is-wugu-picker', seat === humanSeat);
  }

  function flowFloatAt(seat, text, cls, lift) {
    if (!els.flowLayer || seat == null) return;
    let pt = flowPoint(seat);
    if (!pt) return;
    let humanFloat = false;
    // 手机/窄屏：浮字放到头像右侧/座位上方，不遮脸
    const lr = els.flowLayer.getBoundingClientRect();
    if (global.innerWidth <= 1100) {
      if (seat === humanSeat && els.mePortrait) {
        const pr = els.mePortrait.getBoundingClientRect();
        pt = { x: pr.right - lr.left + 26, y: pr.top - lr.top + 20 };
        humanFloat = true;
      } else {
        const el = seatEls.get(seat);
        if (el) {
          const r = el.getBoundingClientRect();
          pt = { x: r.left - lr.left + r.width / 2, y: r.top - lr.top - 8 };
        }
      }
    }
    const node = document.createElement('div');
    node.className = 'flow-float ' + (cls || '') + (humanFloat ? ' is-human' : '');
    node.textContent = text;
    node.style.left = pt.x + 'px';
    node.style.top = (pt.y - (lift ? 24 : 10)) + 'px';
    els.flowLayer.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 1250);
  }

  function queueFlow(ev) {
    if (!ev || (ev.from == null && ev.to == null)) return;
    flowQueue.push(ev);
    if (!flowPumpTimer) pumpFlow();
  }

  /* 1.1.2 修复2 B1：引擎暂停时冻结浮字/飞牌队列。
   * 修复1 的截图空闲断言被架空，根因之一是 pumpFlow 只按时间推进、不看暂停：
   * 游戏已 setPaused(true)（后台/手动暂停/截图冻结）时，队列仍每 280/640ms 生成新节点，
   * 表现为「暂停后 #flow-layer 不断冒浮字」。这里让队列原地等待，恢复后自动续播。 */
  function pumpFlow() {
    if (!flowQueue.length) { flowPumpTimer = 0; return; }
    // __QA_FLOW_PUMP_FORCE 是取证脚本的测试开关（正常对局不设置）：飞牌取证需要冻结引擎、
    // 但保留飞牌动画时用它绕过节流；产品行为不变。
    if (game && game.paused && !global.__QA_FLOW_PUMP_FORCE) {
      flowPumpTimer = setTimeout(function () {
        flowPumpTimer = 0;
        pumpFlow();
      }, 120);
      return;
    }
    const ev = flowQueue.shift();
    animateFlow(ev);
    flowPumpTimer = setTimeout(function () {
      flowPumpTimer = 0;
      pumpFlow();
    }, flowQueue.length > 2 ? 140 : (ev.kind === 'gain' ? 640 : 280)); // 积压时加快，别落后对局太多
  }

  function animateFlow(ev) {
    if (!els.flowLayer) return;
    const wuguSource = (ev.from == null && ev.kind === 'gain' && wuguState) ? wuguSourcePoint() : null;
    if (wuguState && ev.kind === 'gain' && ev.cardLabel) removeWuguCard(ev.cardLabel, ev.to);
    const a = wuguSource || flowPoint(ev.from);
    const b = flowPoint(ev.to);
    if (!a || !b) return;
    if (wuguSource) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const trail = document.createElement('div');
      trail.className = 'flow-trail';
      trail.style.left = a.x + 'px';
      trail.style.top = a.y + 'px';
      trail.style.width = dist + 'px';
      trail.style.transform = 'rotate(' + (Math.atan2(dy, dx) * 180 / Math.PI) + 'deg)';
      els.flowLayer.appendChild(trail);
      setTimeout(function () { if (trail.parentNode) trail.parentNode.removeChild(trail); }, 720);
    }
    const n = Math.max(1, Math.min(ev.count || 1, 3));
    for (let i = 0; i < n; i++) {
      const card = document.createElement('div');
      card.className = 'flow-card' + (wuguSource ? ' is-wugu' : '');
      card.style.left = a.x + 'px';
      card.style.top = a.y + 'px';
      card.style.setProperty('--dx', (b.x - a.x) + 'px');
      card.style.setProperty('--dy', (b.y - a.y) + 'px');
      card.style.setProperty('--rot', ((i % 2 ? 1 : -1) * (3 + i * 2)) + 'deg');
      card.style.transitionDelay = (i * 55) + 'ms';
      els.flowLayer.appendChild(card);
      requestAnimationFrame(function () { card.classList.add('is-fly'); });
      // 到位后淡出，不要突然消失
      const land = (wuguSource ? 640 : 480) + i * 55;
      setTimeout(function () { card.style.transitionDelay = '0ms'; card.classList.add('is-landed'); }, land);
      setTimeout(function () { if (card.parentNode) card.parentNode.removeChild(card); }, land + 220);
    }
    if (ev.to != null) {
      let label = '';
      if (ev.kind === 'discard') label = '-' + (ev.count || 1) + ' 牌';
      else if (ev.kind === 'equip') label = '';
      else if (ev.kind === 'swap') label = '交换手牌';
      else if (ev.cardLabel) label = '获得 ' + ev.cardLabel;
      else label = '+' + (ev.count || 1) + ' 牌' + (ev.label ? ' · ' + ev.label : '');
      // 同一角色接连摸牌：合并成一条「+N 牌」，不叠两条；别的角色各显示各的
      if (ev.kind === 'draw') {
        let sum = ev.count || 1;
        Array.prototype.forEach.call(els.flowLayer.querySelectorAll('.flow-float.is-draw'), function (n) {
          if (n._seat === ev.to) { sum += n._drawn || 0; n.parentNode.removeChild(n); }
        });
        flowFloatAt(ev.to, '+' + sum + ' 牌', 'is-draw', false);
        const mine = els.flowLayer.lastChild;
        if (mine && mine.classList.contains('is-draw')) { mine._seat = ev.to; mine._drawn = sum; }
      } else if (label) flowFloatAt(ev.to, label, ev.kind === 'discard' ? 'is-discard' : (ev.kind === 'gain' ? 'is-gain' : 'is-give'), !!wuguSource);
    } else if (ev.from != null) {
      flowFloatAt(ev.from, '-' + (ev.count || 1) + ' 牌', 'is-discard');
    }
  }

  function parseFlowLog(text) {
    const t = String(text || '').trim();
    const out = [];
    let m;
    // 摸牌
    m = /^(.+?) 摸了 (\d+) 张牌(?:（(.+?)）)?$/.exec(t);
    if (m) { const seat = flowSeatOf(m[1]); if (seat != null) out.push({ from: null, to: seat, count: +m[2], label: m[3] || '摸牌', kind: 'draw' }); return out; }
    // 仁德/交给
    m = /^(.+?) 发动【(.+?)】交给 (.+?) (\d+) 张牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]), b = flowSeatOf(m[3]); if (a != null && b != null) out.push({ from: a, to: b, count: +m[4], label: m[2], kind: 'give' }); return out; }
    m = /^(.+?) 将 (\d+) 张牌交给 (.+?)$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]), b = flowSeatOf(m[3]); if (a != null && b != null) out.push({ from: a, to: b, count: +m[2], label: '交给', kind: 'give' }); return out; }
    m = /^(.+?) 发动【黄天】交给主公 (.+)$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); const lord = game && game.lord; if (a != null && lord) out.push({ from: a, to: lord.seat, count: 1, label: '黄天', kind: 'give' }); return out; }
    // 从某角色获得一张
    m = /^(.+?) (?:发动【(.+?)】)?获得 (.+?) 一张(?:手)?牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]), b = flowSeatOf(m[3]); if (a != null && b != null) out.push({ from: b, to: a, count: 1, label: m[2] || '获得', kind: 'gain' }); return out; }
    // 获得 N 张牌
    m = /^(.+?) (?:发动【(.+?)】)?获得 (\d+) 张牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: null, to: a, count: +m[3], label: m[2] || '获得', kind: 'gain' }); return out; }
    // 获得具体牌（可能多张）
    m = /^(.+?) (?:发动【(.+?)】)?获得 (【.+)$/.exec(t);
    if (m) {
      const a = flowSeatOf(m[1]);
      const ci = cardInfoOfText(m[3]);
      if (a != null && ci) out.push({ from: null, to: a, count: Math.max(1, (m[3].match(/【/g) || []).length), label: m[2] || '获得', kind: 'gain', cardLabel: ci.label });
      return out;
    }
    // 弃置某角色一张
    m = /^(.+?) 弃置 (.+?) 一张(?:手)?牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[2]); if (a != null) out.push({ from: a, to: null, count: 1, label: '弃置', kind: 'discard' }); return out; }
    // 弃置 N 张
    m = /^(.+?) 弃置了 (\d+) 张牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: a, to: null, count: +m[2], label: '弃置', kind: 'discard' }); return out; }
    m = /^(.+?) 因【(.+?)】弃置 (\d+) 张牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: a, to: null, count: +m[3], label: m[2], kind: 'discard' }); return out; }
    // 制衡：弃牌（摸牌另有日志）
    m = /^(.+?) 发动【制衡】弃 (\d+) 张摸 (\d+) 张$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: a, to: null, count: +m[2], label: '制衡', kind: 'discard' }); return out; }
    // 反间
    m = /^(.+?) 对 (.+?) 发动【反间】/.exec(t);
    if (m) { const a = flowSeatOf(m[1]), b = flowSeatOf(m[2]); if (a != null && b != null) out.push({ from: a, to: b, count: 1, label: '反间', kind: 'give' }); return out; }
    // 缔盟
    m = /^(.+?) 发动【缔盟】交换 (.+?) 与 (.+?) 的手牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[2]), b = flowSeatOf(m[3]); if (a != null && b != null) { out.push({ from: a, to: b, count: 1, label: '缔盟', kind: 'swap' }); out.push({ from: b, to: a, count: 1, label: '缔盟', kind: 'swap' }); } return out; }
    // 装备
    m = /^(.+?) 装备 (【.+)$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); const ci = cardInfoOfText(m[2]); if (a != null) out.push({ from: null, to: a, count: 1, label: '装备', kind: 'equip', cardLabel: ci ? ci.label : '' }); return out; }
    // 替换弃置
    m = /^(.+?) 的 (【.+?) 被替换弃置$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: a, to: null, count: 1, label: '替换', kind: 'discard' }); return out; }
    // 巧变移动
    m = /^(.+?) 发动【巧变】将 (.+?) 的 .+ 移到 (.+?) 的/.exec(t);
    if (m) { const a = flowSeatOf(m[2]), b = flowSeatOf(m[3]); if (a != null && b != null) out.push({ from: a, to: b, count: 1, label: '巧变', kind: 'give' }); return out; }
    // 铁索重铸
    m = /^(.+?) 重铸【铁索连环】摸一张牌$/.exec(t);
    if (m) { const a = flowSeatOf(m[1]); if (a != null) out.push({ from: null, to: a, count: 1, label: '重铸', kind: 'draw' }); return out; }
    return out;
  }

  function renderWuguList(list) {
    if (!list || !list.length) return;
    wuguState = { cards: list, total: list.length };
    if (els.wuguCards) {
      els.wuguCards.innerHTML = list.map(function (c, i) {
        return '<div class="wugu-card" data-i="' + i + '" data-label="' + esc(c.label) + '">' +
          (c.img ? '<img src="' + c.img + '" alt="">' : '') +
          '<span class="wc-suit" style="color:' + (c.color === 'red' ? '#ff8270' : '#e9e1cf') + '">' + (SUITS[c.suit] ? SUITS[c.suit].cn : (c.suit || '')) + '</span>' +
          '<span class="wc-rank">' + c.rank + '</span>' +
          '<span class="wc-name">' + esc(c.name) + '</span></div>';
      }).join('');
    }
    if (els.wuguCount) els.wuguCount.textContent = list.length + ' 张待选';
    if (els.wuguLast) els.wuguLast.textContent = '';
    if (els.wuguTray) els.wuguTray.classList.add('is-on');
    if (wuguTimer) clearTimeout(wuguTimer);
    // 无懈/逐人选牌可能持续超过 15 秒，不能无条件关闭
    wuguTimer = setTimeout(function () { wuguTimer = 0; clearWugu(); }, 60000);
  }
  function showWuguReveal(text) {
    const raw = String(text || '').split('：').slice(1).join('：');
    const list = raw.split('、').map(function (x) { return cardInfoOfText(x); }).filter(Boolean);
    if (list.length) renderWuguList(list);
  }
  function showWuguFromCards(cards) {
    const list = (cards || []).map(function (c) {
      const def = cardDef(c.name);
      return {
        name: c.name, suit: suitCnOf(c), rank: c.rank == null ? '' : rankCn(c.rank),
        color: (c.color === 'red' || c.suit === '♥' || c.suit === '♦') ? 'red' : 'black',
        label: '【' + c.name + '】' + (c.suit || '') + (c.rank == null ? '' : c.rank),
        img: def && !def.noArt ? ('assets/cards/' + def.pinyin + '.png') : '',
      };
    }).filter(function (c) { return c.name; });
    if (list.length) renderWuguList(list);
  }

  function removeWuguCard(label, toSeat) {
    if (!wuguState) return;
    const idx = wuguState.cards.findIndex(function (c) { return c.label === label; });
    if (idx < 0) return;
    wuguState.cards.splice(idx, 1);
    const p = toSeat != null && game ? game.players[toSeat] : null;
    if (els.wuguLast) els.wuguLast.textContent = (p ? displayName(p) : '角色') + ' 获得 ' + label;
    if (els.wuguCards) {
      const node = Array.prototype.find.call(els.wuguCards.children, function (n) { return n.getAttribute('data-label') === label; });
      if (node) { node.classList.add('is-gone'); setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 340); }
    }
    if (els.wuguCount) els.wuguCount.textContent = wuguState.cards.length + ' 张待选';
    if (!wuguState.cards.length) {
      if (wuguTimer) clearTimeout(wuguTimer);
      wuguTimer = setTimeout(function () { wuguTimer = 0; clearWugu(); }, 800);
    }
  }

  function clearWugu() {
    if (wuguTimer) { clearTimeout(wuguTimer); wuguTimer = 0; }
    wuguState = null;
    setWuguPicker(null);
    if (els.wuguTray) els.wuguTray.classList.remove('is-on');
    if (els.wuguCards) els.wuguCards.innerHTML = '';
    if (els.wuguLast) els.wuguLast.textContent = '';
    if (els.wuguPicker) els.wuguPicker.textContent = '';
    // 清层时恢复标题，防止询问无懈被中断后标题停在「正在询问无懈可击」。
    if (els.wuguTitle) els.wuguTitle.textContent = wuguDefaultTitle || '五谷丰登 · 亮出';
  }

  /* 桌面中央一次只放一样：亮牌和判定牌按先来后到轮流显示，期间桌面牌先收起。
     两边各有队列，info.stageNo 是到达顺序；任一边还有排队时，正在显示的那张缩短停留。 */
  function stageWaiting() { return revealQueue.length + judgeQueue.length; }
  function pumpStage() {
    if (revealShowing || judgeShowing) return;
    const r = revealQueue[0], j = judgeQueue[0];
    if (els.played) els.played.classList.toggle('is-cover', !!(r || j));
    if (j && (!r || j.stageNo < r.stageNo)) showNextJudge();
    else if (r) showNextReveal();
  }
  function onStageQueued() {
    if (revealTimer) armRevealTimer();
    if (judgeTimer) armJudgeTimer();
    pumpStage();
  }

  function queueReveal(info) {
    if (!info) return;
    info.stageNo = ++stageSeq;
    revealQueue.push(info);
    onStageQueued();
  }

  /* 1.1.2 修复1 A2/A3：收集当前真实可见的座位内容矩形。
     口径 = 座位本体 + 名字条/手牌数/体力/判定块/外挂装备栏 + 身份珠 + 势力珠，
     包含下半场侧座；A2 的 reveal 避让与 A3 的托盘边界共用这一份，避免两处口径漂移。 */
  function seatContentRects() {
    const out = [];
    document.querySelectorAll('#seats .seat').forEach(function (root) {
      [root].concat(Array.prototype.slice.call(root.querySelectorAll('.seat-name,.seat-hand,.seat-hp,.seat-judges,.seat-equip-list,.seat-role,.seat-kingdom'))).forEach(function (el) {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (!(r.width > 0 && r.height > 0) || c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.01) return;
        out.push(r);
      });
    });
    return out;
  }

  /* 把 [top,bottom] 去掉若干障碍区间后剩下的可用竖带。 */
  function freeBands(top, bottom, blocked) {
    let segs = [[top, bottom]];
    blocked.forEach(function (b) {
      const next = [];
      segs.forEach(function (a) {
        const b0 = Math.max(a[0], b[0]), b1 = Math.min(a[1], b[1]);
        if (b1 <= b0 + 0.5) { next.push(a); return; }
        if (b[0] > a[0]) next.push([a[0], Math.min(b[0], a[1])]);
        if (b[1] < a[1]) next.push([Math.max(b[1], a[0]), a[1]]);
      });
      segs = next;
    });
    return segs.filter(function (s) { return s[1] - s[0] > 1; });
  }

  /* 1.1.2 修复1 A2：宽度 ≥1100 且托盘上下都放不下 reveal 时，改放托盘左侧或右侧空白区。
     做法：每一侧从 1.0 起按 2.5% 递减试缩放，并在该侧枚举所有可用竖槽——
       左侧：右沿贴托盘左沿，或贴任一障碍左沿，或贴牌桌左沿；
       右侧：左沿贴托盘右沿，或贴任一障碍右沿，或贴牌桌右沿。
     竖槽的纵向可用带 = 顶栏下沿..玩家区上沿，减去与该列横向相交的所有座位内容（各留 GAP）；
     取能容纳候选高度的最大缩放。两侧都记录后按「缩放大 → 可用带高 → 离托盘中心近」选一侧。
     返回 null 表示两侧任何竖槽都放不下。 */
  function placeRevealBeside(tr, hr, GAP, w, h, parts, humanTop) {
    const topbar = document.querySelector('#screen-game .topbar');
    const topLimit = Math.max(hr.top, topbar ? topbar.getBoundingClientRect().bottom : hr.top) + GAP;
    const bottomLimit = Math.min(hr.bottom, humanTop) - GAP;
    if (bottomLimit - topLimit <= 1) return null;
    const trayMid = (tr.top + tr.bottom) / 2;
    const found = [];
    ['left', 'right'].forEach(function (side) {
      for (let i = 0; i <= 27; i++) {
        const s = 1 - i * 0.025;
        if (s < 0.32) break;
        const ws = w * s, hs = h * s;
        const anchors = side === 'left' ? [tr.left - GAP] : [tr.right + GAP];
        parts.forEach(function (r) {
          if (side === 'left' && r.right < tr.left - 1) anchors.push(r.left - GAP);
          else if (side === 'right' && r.left > tr.right + 1) anchors.push(r.right + GAP);
        });
        anchors.push(side === 'left' ? hr.left + GAP + ws : hr.right - GAP - ws);
        const seen = {};
        let hit = null;
        anchors.forEach(function (anchor) {
          const x0 = side === 'left' ? anchor - ws : anchor;
          const x1 = x0 + ws;
          if (x0 < hr.left + GAP - 0.5 || x1 > hr.right - GAP + 0.5) return;
          if (side === 'left' && x1 > tr.left - GAP + 0.5) return;
          if (side === 'right' && x0 < tr.right + GAP - 0.5) return;
          const key = x0.toFixed(1);
          if (seen[key]) return;
          seen[key] = 1;
          const blocked = [];
          parts.forEach(function (r) {
            if (r.right <= x0 + 0.5 || r.left >= x1 - 0.5) return;
            blocked.push([r.top - GAP, r.bottom + GAP]);
          });
          let best = null;
          freeBands(topLimit, bottomLimit, blocked).forEach(function (band) {
            const bandH = band[1] - band[0];
            if (bandH < hs) return;
            const y = Math.max(band[0] + hs / 2, Math.min(trayMid, band[1] - hs / 2));
            const dist = Math.abs(y - trayMid);
            if (!best || dist < best.dist - 0.01) best = { y: y, dist: dist, bandH: bandH };
          });
          if (best && !hit) hit = { side: side, s: s, x: (x0 + x1) / 2, y: best.y, bandH: best.bandH, dist: best.dist };
        });
        if (hit) { found.push(hit); break; }
      }
    });
    if (!found.length) return null;
    found.sort(function (a, b) { return (b.s - a.s) || (b.bandH - a.bandH) || (a.dist - b.dist); });
    return found[0];
  }

  /* 复核10 U3 + 1.1.2 修复1 A2：五谷托盘可见时的 reveal 位置（唯一算位置的地方）。
     上界 = 与 reveal 横向相交的座位内容（座位 + 名字条 + 手牌数 + 体力 + 判定块 +
     外挂装备栏 + 身份珠 + 势力珠）下沿；下界 = 托盘下沿之下的座位内容上沿；
     宽度 ≥1100 时再把 #human-panel 上沿作为硬下界。
     空间够就贴边放，不够整体缩放（--reveal-scale）；宽度 ≥1100 且上下都不足最小高度时，
     改放托盘左/右空白区（--reveal-left/--reveal-top），两侧仍放不下再按可用带整体缩放。
     宽度 <1100 完全保持旧逻辑与旧位置（不写 --reveal-left）。 */
  function placeRevealForWugu() {
    const box = els.revealBox, tray = els.wuguTray;
    if (!box) return;
    box.style.removeProperty('--reveal-top');
    box.style.removeProperty('--reveal-left');
    box.style.removeProperty('--reveal-scale');
    if (!tray || !tray.classList.contains('is-on')) return;
    const tr = tray.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    if (!(br.width > 1 && br.height > 1) || !(tr.height > 1)) return;
    const cur = parseFloat(getComputedStyle(box).getPropertyValue('--reveal-scale')) || 1;
    const h = br.height / cur, w = br.width / cur;
    const host = box.offsetParent || document.getElementById('screen-game');
    const hr = host ? host.getBoundingClientRect() : { top: 0, left: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
    const GAP = 6;
    const wide = hr.width >= 1100;
    const human = document.getElementById('human-panel');
    const humanTop = human ? human.getBoundingClientRect().top : hr.top + hr.height;
    const parts = seatContentRects();
    const left = hr.left + (hr.width - w) / 2;
    let topBound = hr.top, bottomBound = hr.top + hr.height;
    parts.forEach(function (r) {
      if (r.right <= left || r.left >= left + w) return; // 横向不相交的座位压不到 reveal
      if (r.bottom <= tr.top) { if (r.bottom > topBound) topBound = r.bottom; }
      else if (r.top >= tr.bottom) { if (r.top < bottomBound) bottomBound = r.top; }
      else if (r.bottom > topBound) topBound = r.bottom;
    });
    if (wide && humanTop < bottomBound) bottomBound = humanTop;
    const above = tr.top - GAP - (topBound + GAP);
    const below = bottomBound - GAP - (tr.bottom + GAP);
    const minS = 0.55;
    if (above >= h) {
      box.style.setProperty('--reveal-scale', '1');
      box.style.setProperty('--reveal-top', (topBound + GAP + h / 2 - hr.top).toFixed(1) + 'px');
      return;
    }
    if (above >= h * minS || below >= h * minS) {
      let s, top;
      if (above >= h * minS) { s = +(above / h).toFixed(3); top = topBound + GAP; }
      else { s = +Math.min(1, below / h).toFixed(3); top = tr.bottom + GAP; }
      box.style.setProperty('--reveal-scale', String(s));
      box.style.setProperty('--reveal-top', (top + (h * s) / 2 - hr.top).toFixed(1) + 'px');
      return;
    }
    if (!wide) {
      // 宽度 <1100：保持 HEAD 的原逻辑与原位置（不引入侧放，不动 --reveal-left）。
      let s, top;
      if (above >= below) { s = +Math.max(0.4, above / h).toFixed(3); top = topBound + GAP; }
      else { s = +Math.max(0.4, below / h).toFixed(3); top = tr.bottom + GAP; }
      box.style.setProperty('--reveal-scale', String(s));
      box.style.setProperty('--reveal-top', (top + (h * s) / 2 - hr.top).toFixed(1) + 'px');
      return;
    }
    const beside = placeRevealBeside(tr, hr, GAP, w, h, parts, humanTop);
    if (beside && beside.s >= 0.6) {
      box.style.setProperty('--reveal-scale', String(beside.s));
      box.style.setProperty('--reveal-left', (beside.x - hr.left).toFixed(1) + 'px');
      box.style.setProperty('--reveal-top', (beside.y - hr.top).toFixed(1) + 'px');
      return;
    }
    /* ② 左右竖槽都太窄（<.6，1280×800 这类「顶排低、玩家区高、侧座夹住」的矮桌面）时，
       临时把托盘等比缩小（仍在顶排与玩家区之间、不压任何座位），把 reveal 以 .55 放到托盘正上方。
       比贴在屏幕边缘的 70px 小牌更易读；reveal 收起后由 showNextReveal() 调 placeWuguTray() 恢复。 */
    {
      const curT = parseFloat(tray.style.getPropertyValue('--wugu-scale')) || 1;
      const ht = tr.height / curT;
      const sR = 0.55;
      const wsr = w * sR;
      const cx = tr.left + tr.width / 2;
      let tb2 = hr.top;
      parts.forEach(function (r) {
        if (r.right <= cx - wsr / 2 || r.left >= cx + wsr / 2) return;
        if (r.bottom <= tr.top && r.bottom > tb2) tb2 = r.bottom;
      });
      const trayRoom = humanTop - GAP - (tb2 + GAP + h * sR + GAP);
      const sT = Math.min(curT, +(trayRoom / ht).toFixed(3));
      if (sT >= 0.6) {
        const revealTop = tb2 + GAP;
        const trayTop = revealTop + h * sR + GAP;
        tray.style.setProperty('--wugu-scale', String(sT));
        tray.style.setProperty('--wugu-top', (trayTop + (ht * sT) / 2 - hr.top).toFixed(1) + 'px');
        box.style.setProperty('--reveal-scale', String(sR));
        box.style.setProperty('--reveal-left', (cx - hr.left).toFixed(1) + 'px');
        box.style.setProperty('--reveal-top', (revealTop + (h * sR) / 2 - hr.top).toFixed(1) + 'px');
        return;
      }
    }
    if (beside) {
      box.style.setProperty('--reveal-scale', String(beside.s));
      box.style.setProperty('--reveal-left', (beside.x - hr.left).toFixed(1) + 'px');
      box.style.setProperty('--reveal-top', (beside.y - hr.top).toFixed(1) + 'px');
      return;
    }
    // 两侧都放不下：在上下两条可用带里取更大的一条，按可用带精确缩放（不加 .4 下限，避免压托盘）。
    const band = Math.max(above, below);
    if (band > 2) {
      const s = +Math.max(0.2, Math.min(1, band / h)).toFixed(3);
      const top = above >= below ? topBound + GAP : tr.bottom + GAP;
      box.style.setProperty('--reveal-scale', String(s));
      box.style.setProperty('--reveal-top', (top + (h * s) / 2 - hr.top).toFixed(1) + 'px');
      return;
    }
    box.style.setProperty('--reveal-scale', '0.4');
    box.style.setProperty('--reveal-top', (hr.top + hr.height / 2 - hr.top).toFixed(1) + 'px');
  }

  /* 复核13 G2 + 1.1.2 修复1 A3：五谷托盘（含选牌中 is-picking / 逐目标询问无懈态）的唯一位置来源。
     CLAUDE.md「全屏浮层用同一套实测约束」：
       纵向：上界 = 与托盘列横向相交、且位于托盘带以上的座位内容最大下沿（含外挂装备栏、
             身份珠、势力珠）；下界 = 玩家区 #human-panel 上沿；可用高度不足整体缩放；
       横向：与托盘竖向带相交的座位内容（含下半场侧座）用来收窄左右边界——列宽不够整体缩放，
             列仍放得下时在边界内平移；不再按「上半场/下半场」把侧座排除在外。
     位置只写 --wugu-left/--wugu-top/--wugu-scale；CSS 不再按视口写死 top。 */
  const WUGU_GAP = 8;
  const WUGU_TOP_RATIO = 0.52; // 唯一基准位置（居中 y = 浮层宿主 #screen-game 高度 52%），不是各视口各写一条
  function placeWuguTray() {
    const tray = els.wuguTray;
    if (!tray) return;
    if (!tray.classList.contains('is-on')) {
      tray.style.removeProperty('--wugu-left');
      tray.style.removeProperty('--wugu-top');
      tray.style.removeProperty('--wugu-scale');
      return;
    }
    const tr = tray.getBoundingClientRect();
    if (!(tr.width > 1 && tr.height > 1)) return;
    const cur = parseFloat(tray.style.getPropertyValue('--wugu-scale')) || 1;
    const w = tr.width / cur, h = tr.height / cur;
    const host = tray.offsetParent || q('screen-game');
    const hr = host ? host.getBoundingClientRect() : { top: 0, left: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
    const human = document.getElementById('human-panel');
    const humanTop = human ? human.getBoundingClientRect().top : hr.top + hr.height;
    const parts = seatContentRects();
    const cx0 = hr.left + hr.width / 2;
    const bottomLimit = Math.min(hr.bottom, humanTop) - WUGU_GAP;
    let s = 1;
    let centerX = cx0;
    let centerY = hr.top + hr.height * WUGU_TOP_RATIO;
    for (let iter = 0; iter < 3; iter++) {
      const ws = w * s, hs = h * s;
      let bandT = centerY - hs / 2, bandB = centerY + hs / 2;
      // 横向：与托盘候选带「实质相交」的座位内容，按在托盘中心的左右侧收窄可用边界。
      // 只擦到边（如顶排外挂装备栏下探几个像素）不算侧向障碍，否则会把 792 的列宽误判收窄。
      let leftBound = hr.left, rightBound = hr.right;
      parts.forEach(function (r) {
        const ov = Math.min(r.bottom, bandB) - Math.max(r.top, bandT);
        if (ov <= 0.5) return;
        if (ov < Math.min(r.bottom - r.top, hs) * 0.25) return;
        if ((r.left + r.right) / 2 < centerX) leftBound = Math.max(leftBound, r.right + WUGU_GAP);
        else rightBound = Math.min(rightBound, r.left - WUGU_GAP);
      });
      const availW = Math.max(0, rightBound - leftBound);
      if (availW > 1 && ws > availW) s = Math.max(0.35, availW / w);
      const nws = w * s;
      const low = leftBound + nws / 2, high = rightBound - nws / 2;
      centerX = low <= high ? Math.max(low, Math.min(cx0, high)) : (leftBound + rightBound) / 2;
      // 纵向：与最终列横向相交、且整段在托盘带以上的座位内容取最大下沿；跨进带内的按压住处理。
      const colL = centerX - nws / 2, colR = centerX + nws / 2;
      let topBound = hr.top;
      parts.forEach(function (r) {
        if (r.right <= colL + 0.5 || r.left >= colR - 0.5) return;
        if (r.bottom <= bandT + 0.5) { if (r.bottom > topBound) topBound = r.bottom; }
        else if (r.top < bandT + 0.5 && r.bottom > topBound) topBound = r.bottom;
      });
      const topLimit = topBound + WUGU_GAP;
      const availH = bottomLimit - topLimit;
      const nh = h * s;
      if (availH > 1 && nh > availH) s = Math.max(0.35, availH / h);
      const nh2 = h * s;
      centerY = nh2 / 2 <= bottomLimit - topLimit
        ? Math.max(topLimit + nh2 / 2, Math.min(hr.top + hr.height * WUGU_TOP_RATIO, bottomLimit - nh2 / 2))
        : (topLimit + bottomLimit) / 2;
    }
    tray.style.setProperty('--wugu-scale', String(+s.toFixed(3)));
    tray.style.setProperty('--wugu-left', (centerX - hr.left).toFixed(1) + 'px');
    tray.style.setProperty('--wugu-top', (centerY - hr.top).toFixed(1) + 'px');
  }

  function showNextReveal() {
    if (!els.revealBox || !revealQueue.length) return;
    revealShowing = true;
    const sg = q('screen-game');
    if (sg) sg.classList.add('is-revealing');
    const info = revealQueue.shift();
    const card = info.card;
    if (els.revealTitle) els.revealTitle.textContent = info.title || '亮牌';
    if (els.revealSub) els.revealSub.textContent = info.sub || '';
    if (els.revealSuit) {
      els.revealSuit.textContent = suitCnOf(card);
      els.revealSuit.style.color = (card.color === 'red' || suitColor(card) === '#ff8270') ? '#ff8270' : '#e9e1cf';
    }
    if (els.revealRank) els.revealRank.textContent = card.rank || '';
    if (els.revealName) els.revealName.textContent = card.name || '';
    if (els.revealImg) {
      if (card.img) {
        els.revealImg.style.display = '';
        els.revealImg.onerror = function () { this.onerror = null; this.style.display = 'none'; };
        els.revealImg.src = card.img;
      } else {
        els.revealImg.removeAttribute('src');
        els.revealImg.style.display = 'none';
      }
    }
    els.revealBox.classList.remove('is-on');
    void els.revealBox.offsetWidth;
    els.revealBox.classList.add('is-on');
    placeRevealForWugu();
    placeSkillBanner();
    revealShownAt = Date.now();
    armRevealTimer();
  }
  // 后面还有牌等着亮时每张只停 600ms，免得动画落后对局好几秒；最后一张照常 950ms
  function armRevealTimer() {
    if (revealTimer) clearTimeout(revealTimer);
    const hold = stageWaiting() ? 600 : 950;
    revealTimer = setTimeout(function () {
      revealTimer = 0;
      if (els.revealBox) els.revealBox.classList.remove('is-on');
      setTimeout(function () {
        if (!revealShowing) return;
        revealShowing = false;
        const sg = q('screen-game');
        if (sg && !revealQueue.length) sg.classList.remove('is-revealing');
        // 1.1.2 修复1 A2：reveal 可能临时缩过托盘（见 placeRevealForWugu 的 ② 分支），收层后恢复。
        if (!revealQueue.length) placeWuguTray();
        pumpStage();
      }, stageWaiting() ? 80 : 160);
    }, Math.max(0, revealShownAt + hold - Date.now()));
  }

  function handleRevealLog(lg) {
    const text = String(lg && lg.text || '');
    if (lg && lg.type === 'respond') {
      const m = /^(.+?) 打出 (.+)$/.exec(text);
      if (m) {
        const card = cardInfoOfText(m[2]);
        if (card) queueReveal({ title: '响应', sub: m[1] + ' 打出 ' + card.label, card: card });
      }
      return;
    }
    if (lg && lg.type === 'wuxie') {
      const m = /^(.+?) 使用【无懈可击】(抵消|反抵消)了 (.+)$/.exec(text);
      if (m) {
        const raw = m[3];
        const tm = /（目标：(.+?)）$/.exec(raw);
        const targetName = tm ? tm[1] : '';
        const cardText = raw.replace(/（目标：.+?）$/, '');
        const victim = cardInfoOfText(cardText);
        const usedWuxie = (game && game.discardPile ? game.discardPile : []).filter(function (c) { return c && c.name === 'wuxie'; });
        const wc = usedWuxie.length ? usedWuxie[usedWuxie.length - 1] : null;
        const ws = wc ? suitOf(wc) : null;
        const card = wc && ws
          ? { name: '无懈可击', suit: ws.cn, rank: rankCn(wc.rank), color: ws.color, img: 'assets/cards/wuxie.png' }
          : (cardInfoByName('无懈可击') || { name: '无懈可击', suit: '', rank: '', color: '', img: '' });
        const arrow = targetName ? (m[1] + ' → ' + targetName + '：') : (m[1] + '：');
        // 战报里的名字可能是「你（卧龙诸葛亮）」/「卧龙诸葛亮」/玩家名，需统一解析出施法者，
        // 否则 playCard 拿不到性别会落到男女混合音频，随机播成异性声音。
        const casterName = String(m[1] || '').replace(/^你（(.+)）$/, '$1').trim();
        const caster = game && game.players ? game.players.find(function (p) {
          if (!p) return false;
          if (p.name === m[1] || p.name === casterName) return true;
          if (!p.general) return false;
          return p.general.name === casterName || labelOfGeneral(p.general) === casterName;
        }) : null;
        // 无懈音频以战报为准：自用/对人用都走这里，避免 recent 路径漏播。
        // 看破等转化出牌时，技能语音已在 announceSkill 战报里播过，这里不再叠卡牌语音；
        // 没有技能语音素材时仍退回「无懈可击」卡牌语音。
        const recentWuxie = (game && game.recent ? game.recent : []).slice().reverse().find(function (ev) {
          return ev && ev.kind === 'use' && ev.card === 'wuxie' && (!caster || ev.seat === caster.seat);
        });
        const wPlayer = caster || (recentWuxie && game && game.players ? game.players[recentWuxie.seat] : null);
        const wInfo = recentWuxie && recentWuxie.skill && wPlayer ? skillVoiceTarget(wPlayer, recentWuxie.skill) : null;
        if (!wInfo || !skillVoiceAvailable(wInfo)) {
          try { sfx('playCard', 'wuxie', caster ? caster.gender : undefined); } catch (e) { /* ignore */ }
        }
        queueReveal({
          title: '无懈可击',
          sub: arrow + m[2] + ' ' + (victim ? victim.label : cardText),
          card: card,
        });
        const sourceSeat = flowSeatOf(m[1]);
        let targetSeat = targetName ? flowSeatOf(targetName) : null;
        if (targetSeat == null && lastTrick && (lastTrick.targets || []).length === 1) {
          targetSeat = lastTrick.targets[0];
        }
        if (sourceSeat != null) markWuxieSeat(sourceSeat, 'seat-wuxie-src');
        if (targetSeat != null) {
          markWuxieSeat(targetSeat, 'seat-wuxie-tgt'); // 只高亮；晃动泛红只表示受伤
          flowFloatAt(targetSeat, '被无懈', 'is-discard');
        }
        if (sourceSeat != null && targetSeat != null && sourceSeat !== targetSeat) {
          const now = Date.now();
          transientAim = transientAim.filter(function (a) { return a.until > now; });
          transientAim.push({ from: sourceSeat, to: targetSeat, until: now + (Number(global.__AIM_TRANSIENT_MS) || 1200) });
          drawAim();
        }
      }
    }
  }

  function clearFlowFx() {
    if (flowPumpTimer) { clearTimeout(flowPumpTimer); flowPumpTimer = 0; }
    flowQueue = [];
    if (els.flowLayer) els.flowLayer.innerHTML = '';
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = 0; }
    revealQueue = [];
    revealShowing = false;
    if (els.revealBox) els.revealBox.classList.remove('is-on');
    if (els.played) els.played.classList.remove('is-cover');
    if (els.screenGame) els.screenGame.classList.remove('is-revealing');
    clearWugu();
  }

  // UI-02（复核12）：五谷结算逐目标询问无懈。原版 OL 3.7.4 WuGuFengDengWindow 常量：
  //   WuGu_Select_Card_Title_Wait_WuXie =「正在询问无懈可击」
  //   WuGu_Select_Card_WuXie1 =「{0}即将选牌，正在询问无懈可击」
  //   WuGu_Select_Card_WuXie2 =「{0}即将被跳过选牌，正在询问无懈可击」
  // req.negated=false 表示本张五谷尚未被无懈；true 表示已有一张无懈生效、正在询问反无懈。
  function wuguWuxieInfo(pr) {
    if (!pr || pr.type !== 'response' || pr.need !== 'wuxie' || !pr.card) return null;
    if (pr.card.name !== 'wugu' || pr.targetSeat == null) return null;
    return { targetSeat: pr.targetSeat, negated: !!pr.negated };
  }

  function setWuguWuxie(info) {
    if (els.wuguTitle) {
      els.wuguTitle.textContent = info ? '正在询问无懈可击' : (wuguDefaultTitle || '五谷丰登 · 亮出');
    }
    if (!info) return;
    const p = game && game.players ? game.players[info.targetSeat] : null;
    const nm = p ? displayName(p) : '角色';
    if (els.wuguPicker) {
      els.wuguPicker.textContent = nm +
        (info.negated ? '即将被跳过选牌，正在询问无懈可击' : '即将选牌，正在询问无懈可击');
    }
  }

  function updateWuguPicker(g) {
    if (!els.wuguTray) return;
    const pr = g.pendingRequest;
    const wuxie = wuguWuxieInfo(pr);
    if (!wuguState) {
      if (pr && pr.type === 'pickFrom' && /五谷/.test(pr.reason || '') && pr.cards && pr.cards.length) {
        showWuguFromCards(pr.cards);
      } else {
        setWuguPicker(null);
        if (els.wuguPicker) els.wuguPicker.textContent = '';
        setWuguWuxie(null);
        return;
      }
    }
    if (wuxie) {
      // 询问无懈期间换标题/提示；暂停 60s 自动清层，避免无懈询问超过 60s 时托盘先消失。
      if (wuguTimer) { clearTimeout(wuguTimer); wuguTimer = 0; }
      els.wuguTray.classList.remove('is-picking');
      setWuguPicker(null);
      setWuguWuxie(wuxie);
      return;
    }
    setWuguWuxie(null);
    if (pr && pr.type === 'pickFrom' && /五谷/.test(pr.reason || '') && pr.player) {
      if (wuguTimer) { clearTimeout(wuguTimer); wuguTimer = 0; }
      els.wuguTray.classList.add('is-picking');
      setWuguPicker(pr.player.seat);
      if (els.wuguPicker) els.wuguPicker.textContent = displayName(pr.player) + ' 选牌中…';
    } else {
      els.wuguTray.classList.remove('is-picking');
      setWuguPicker(null);
      if (els.wuguPicker) els.wuguPicker.textContent = '';
    }
  }

  function showRescue(ev) {
    const ov = q('rescue-banner');
    if (!ov) return;
    const p = game && game.players ? game.players[ev.seat] : null;
    const d = game && game.players ? game.players[ev.dyingSeat] : null;
    const nm = q('rescue-name'), tx = q('rescue-text');
    if (nm) nm.textContent = p ? displayName(p) : '角色';
    if (tx) tx.textContent = ev.phase === 'ask' ? ' 正在决定是否救援 ' + (d ? displayName(d) : '濒死角色')
      : ev.phase === 'save' ? ' 使用【桃】救援' : ' 没有救援';
    ov.classList.remove('is-on', 'is-pass', 'is-save');
    if (ev.phase === 'pass') ov.classList.add('is-pass');
    if (ev.phase === 'save') ov.classList.add('is-save');
    ov.classList.add('is-on');
    placeSkillBanner();
    clearTimeout(showRescue._t);
    showRescue._t = setTimeout(function () { ov.classList.remove('is-on'); }, ev.phase === 'ask' ? 700 : 800);
  }

  function hideHandReveal() {
    if (handRevealTimer) { clearTimeout(handRevealTimer); handRevealTimer = 0; }
    const ov = q('hand-reveal');
    if (ov) ov.classList.remove('is-on', 'is-reveal');
  }

  function showHandReveal(ev) {
    if (!ev || !ev.card) return;
    const ov = q('hand-reveal');
    if (!ov) return;
    hideHandReveal();
    const c = ev.card;
    const def = cardDef(c.name);
    const img = q('hr-img');
    if (img) {
      img.onerror = function () { this.style.visibility = 'hidden'; };
      img.style.visibility = '';
      img.src = def && !def.noArt ? ('assets/cards/' + def.pinyin + '.png') : '';
    }
    if (q('hr-suit')) q('hr-suit').textContent = suitCnOf(c);
    if (q('hr-rank')) q('hr-rank').textContent = c.rank == null ? '' : rankCn(c.rank);
    if (q('hr-name')) q('hr-name').textContent = def ? def.name : (c.name || '');
    if (q('hr-caption')) q('hr-caption').textContent = ev.reason || '展示手牌';
    ov.classList.remove('is-on', 'is-reveal');
    void ov.offsetWidth;
    ov.classList.add('is-on');
    setTimeout(function () { if (ov.classList.contains('is-on')) ov.classList.add('is-reveal'); }, 30);
    // 火攻等「展示后马上要玩家选牌」的场景由事件带 hold：不按 1.1s 收起，
    // 等这张待处理请求被回答时再收起（见 resolveAnswer），否则玩家记不住花色。
    // 火攻等展示牌：无后续人类选牌时给足 2.2s；有 hold 时保持到请求回答。
    if (!ev.hold) { handRevealTimer = setTimeout(hideHandReveal, ev.duration || 1100); return; }
    // 托管 / 演示时不会有人类请求来收起它：过了展示时长仍没有待回答的请求就自动收起
    const release = function () {
      handRevealTimer = 0;
      if (!ov.classList.contains('is-on')) return;
      if (pending && !(game && game.paused)) return; // 交给 resolveAnswer 收起
      if (game && game.paused) { handRevealTimer = setTimeout(release, 400); return; }
      hideHandReveal();
    };
    handRevealTimer = setTimeout(release, ev.duration || 2200);
  }

  function showPindian(ev) {
    if (!ev || !ev.a || !ev.b) return;
    const ov = q('pindian-overlay');
    if (!ov) return;
    const fill = function (side, data) {
      const c = data.card || {};
      const def = cardDef(c.name);
      const nm = q('pd-' + side + '-name'), img = q('pd-' + side + '-img');
      if (nm) nm.textContent = data.name || '';
      if (img) {
        img.onerror = function () { this.style.visibility = 'hidden'; };
        img.style.visibility = '';
        img.src = def && !def.noArt ? ('assets/cards/' + def.pinyin + '.png') : '';
      }
      if (q('pd-' + side + '-suit')) q('pd-' + side + '-suit').textContent = suitCnOf(c);
      if (q('pd-' + side + '-rank')) q('pd-' + side + '-rank').textContent = c.rank == null ? '' : rankCn(c.rank);
      if (q('pd-' + side + '-cname')) q('pd-' + side + '-cname').textContent = def ? def.name : (c.name || '');
    };
    fill('a', ev.a); fill('b', ev.b);
    const res = q('pd-result');
    if (res) {
      const reason = ev.reason || '拼点';
      res.className = 'pd-result ' + (ev.tie ? 'is-tie' : ev.win ? 'is-win' : 'is-lose');
      res.textContent = reason + ' · ' + (ev.tie ? '平局' : ev.win ? (ev.a.name + ' 胜利') : (ev.b.name + ' 胜利'));
    }
    if (pindianTimer) clearTimeout(pindianTimer);
    ov.classList.remove('is-reveal', 'is-result');
    ov.classList.add('is-on');
    try { sfx('card_flip'); } catch (e) { /* ignore */ }
    void ov.offsetWidth;
    ov.classList.add('is-reveal');
    setTimeout(function () { if (ov.classList.contains('is-on')) ov.classList.add('is-result'); }, 620);
    pindianTimer = setTimeout(function () { pindianTimer = 0; ov.classList.remove('is-on', 'is-reveal', 'is-result'); }, 1650);
  }

  function handleEffectLog(lg) {
    if (!lg) return;
    // 同一日志对象只生成一次浮字/飞牌；render 重放或冻结局刷新时不重复
    if (flowSeenLogs && flowSeenLogs.has(lg)) return;
    if (flowSeenLogs) flowSeenLogs.add(lg);
    const text = String(lg.text || '');
    // 同一类事件在极短时间内重复（引擎补发/同一 log 文本）只保留一次浮字
    const sig = lg.type + '|' + text + '|' + lg.turn;
    const nowT = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (flowRecentSig.key === sig && nowT - flowRecentSig.t < 500) return;
    flowRecentSig = { key: sig, t: nowT };
    if (/（初始手牌）|（手气卡）|（地主底牌）/.test(text)) return;
    if (/^【五谷丰登】亮出：/.test(text)) showWuguReveal(text);
    if (lg.type === 'respond' || lg.type === 'wuxie') handleRevealLog(lg);
    const events = parseFlowLog(text);
    for (const ev of events) queueFlow(ev);
  }

  function parseJudgeLog(text) {
    const m = /^(.*?)\s*判定（(.+?)）：(.+)$/.exec(String(text || ''));
    if (!m) return null;
    const who = m[1].trim();
    const reasonRaw = m[2].trim();
    const reason = (CARDS[reasonRaw] && CARDS[reasonRaw].name) || reasonRaw;
    const cardText = m[3].trim();
    const cm = /【(.+?)】([♠♥♣♦])(A|10|[2-9]|J|Q|K)/.exec(cardText);
    if (!cm) return null;
    const name = cardDisplayName(cm[1]);
    const suit = cm[2];
    const rank = cm[3];
    const key = Object.keys(CARDS).find(function (k) { return CARDS[k].name === name; });
    const color = (suit === '♥' || suit === '♦') ? 'red' : 'black';
    let result = (color === 'red' ? '红色' : '黑色') + ' · ' + suit + rank;
    if (reason.indexOf('八卦') >= 0 || reason.indexOf('八阵') >= 0) {
      result = color === 'red' ? '红色 · 判定成功，视为使用【闪】' : '黑色 · 判定失败';
    } else if (reason.indexOf('闪电') >= 0) {
      result = (suit === '♠' && ['2', '3', '4', '5', '6', '7', '8', '9'].indexOf(rank) >= 0)
        ? '黑桃 ' + rank + ' · 闪电命中' : '未命中 · 闪电移至下家';
    } else if (reason.indexOf('乐不思蜀') >= 0) {
      result = suit === '♥' ? '红桃 · 判定通过' : '非红桃 · 跳过出牌阶段';
    } else if (reason.indexOf('兵粮') >= 0) {
      result = suit === '♣' ? '梅花 · 判定通过' : '非梅花 · 跳过摸牌阶段';
    } else if (reason.indexOf('铁骑') >= 0) {
      result = color === 'red' ? '红色 · 铁骑生效，目标不能出闪' : '黑色 · 铁骑未生效';
    }
    return {
      who: who, reason: reason, name: name, suit: suit, rank: rank,
      color: color, result: result,
      img: key && !CARDS[key].noArt ? ('assets/cards/' + CARDS[key].pinyin + '.png') : '',
    };
  }

  function clearJudgeOverlay() {
    if (judgeTimer) { clearTimeout(judgeTimer); judgeTimer = 0; }
    judgeQueue = [];
    judgeShowing = false;
    if (els.judgeOverlay) els.judgeOverlay.classList.remove('is-on', 'is-red', 'is-black');
  }

  function queueJudge(info) {
    if (!info) return;
    const sig = [info.who || '', info.reason || '', info.name || '', info.suit || '', info.rank || ''].join('|');
    const now = Date.now();
    if (sig === last.judgeSig && now - (last.judgeAt || 0) < 1500) return;
    last.judgeSig = sig; last.judgeAt = now;
    if (/闪电/.test(info.reason || '')) {
      try { sfx('playCard', 'shandian'); } catch (e) { /* ignore */ }
    }
    info.stageNo = ++stageSeq;
    judgeQueue.push(info);
    onStageQueued();
  }

  // 判定浮层统一布局：顶排座位（含外挂栏）下沿 +4 与玩家区上沿 -6 之间居中；
  // 空间不足时整体等比缩小。不再按视口写 top 百分比（1.0.8 收尾3 / 1.1、1.2）。
  function layoutJudgeOverlay() {
    const overlay = els.judgeOverlay;
    const screenEl = els.screenGame;
    const humanEl = document.getElementById('human-panel');
    if (!overlay || !screenEl || !humanEl) return;
    const sr = screenEl.getBoundingClientRect();
    const hr = humanEl.getBoundingClientRect();
    if (!sr.width || !hr.height) return;
    const topbar = screenEl.querySelector('.topbar');
    const tr = topbar ? topbar.getBoundingClientRect() : null;
    const ow = overlay.offsetWidth || 140;
    const oh = overlay.offsetHeight || 180;
    const cx = sr.left + sr.width / 2;
    const half = Math.max(70, ow / 2) + 6;
    let topBound = Math.max(tr ? tr.bottom : sr.top, sr.top) + 6;
    const seats = screenEl.querySelectorAll('#seats .seat');
    Array.prototype.forEach.call(seats, function (seat) {
      const r = seat.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (r.right < cx - half || r.left > cx + half) return; // 只看与判定层横向相交的座位
      if (r.top > hr.top) return;
      let bottom = r.bottom;
      const rail = seat.querySelector('.seat-equip-list');
      if (rail) {
        const rr = rail.getBoundingClientRect();
        if (rr.width > 0 && rr.height > 0) bottom = Math.max(bottom, rr.bottom);
      }
      topBound = Math.max(topBound, bottom + 4);
    });
    const bottomBound = hr.top - 6;
    const avail = Math.max(40, bottomBound - topBound);
    const scale = Math.max(0.42, Math.min(1, avail / oh));
    const center = topBound + avail / 2;
    overlay.style.setProperty('--judge-top', Math.round(center - sr.top) + 'px');
    overlay.style.setProperty('--judge-scale', String(Math.round(scale * 1000) / 1000));
  }

  function showNextJudge() {
    if (!els.judgeOverlay || !judgeQueue.length) return;
    judgeShowing = true;
    const info = judgeQueue.shift();
    if (els.judgeReason) els.judgeReason.textContent = info.reason || '判定';
    if (els.judgeWho) els.judgeWho.textContent = info.who ? (info.who + ' 的判定') : '';
    if (els.judgeResult) els.judgeResult.textContent = info.result || '';
    if (els.judgeSuit) {
      els.judgeSuit.textContent = info.suit || '';
      els.judgeSuit.style.color = info.color === 'red' ? '#ff8270' : '#e9e1cf';
    }
    if (els.judgeRank) els.judgeRank.textContent = info.rank || '';
    if (els.judgeName) els.judgeName.textContent = info.name || '';
    if (els.judgeImg) {
      if (info.img) {
        els.judgeImg.style.display = '';
        els.judgeImg.onerror = function () { this.onerror = null; this.style.display = 'none'; };
        els.judgeImg.src = info.img;
      } else {
        els.judgeImg.removeAttribute('src');
        els.judgeImg.style.display = 'none';
      }
    }
    els.judgeOverlay.classList.remove('is-on', 'is-red', 'is-black');
    els.judgeOverlay.classList.add(info.color === 'red' ? 'is-red' : 'is-black');
    layoutJudgeOverlay();
    void els.judgeOverlay.offsetWidth;
    els.judgeOverlay.classList.add('is-on');
    placeSkillBanner();

    judgeShownAt = Date.now();
    armJudgeTimer();
  }
  // 连续判定（洛神等）：后面还有时每张停 850ms，最后一张照常 1.5s
  function armJudgeTimer() {
    if (judgeTimer) clearTimeout(judgeTimer);
    const hold = stageWaiting() ? 850 : 1500;
    judgeTimer = setTimeout(function () {
      judgeTimer = 0;
      if (els.judgeOverlay) els.judgeOverlay.classList.remove('is-on');
      setTimeout(function () {
        if (judgeShowing) { judgeShowing = false; pumpStage(); }
      }, stageWaiting() ? 80 : 180);
    }, Math.max(0, judgeShownAt + hold - Date.now()));
  }

  // 技能语音归属（复核4）：双将按技能在 p.skills 里的真实归属选主将/副将；
  // 变体武将（界/SP 等）优先播自己的独立录音；该技能确实没录音时才通过
  // D.skillVoiceInfo 回落到 baseGeneral + 原版技能 key。映射表唯一一份在 js/data.js。
  function skillVoiceTarget(p, skillId) {
    if (!p || !skillId) return null;
    const main = p.general;
    const sub = p.secondGeneral;
    const mainHas = !!(main && (main.skills || []).indexOf(skillId) >= 0);
    const subHas = !!(sub && (sub.skills || []).indexOf(skillId) >= 0);
    const owner = mainHas ? main : (subHas ? sub : null);
    if (!owner || !owner.id) return null;
    const own = { generalId: owner.id, skillKey: skillId };
    const alt = D.skillVoiceInfo ? D.skillVoiceInfo(skillId) : null;
    // 原版武将（没有 baseGeneral）只用自己的 id，不能被同名变体映射带跑。
    if (!owner.baseGeneral) return own;
    // 变体：优先播自己的独立录音（本次从原版包补的 108/300…446）。
    // 只有该技能在本武将索引里确实没有时，才回落到 baseGeneral 的原版语音。
    const A = audioApi();
    if (A && typeof A.hasGeneralSkill === 'function') {
      const has = A.hasGeneralSkill(own.generalId, own.skillKey);
      if (has === false && alt && alt.generalId != null) return alt;
    }
    return own;
  }
  // 有技能语音时只播技能语音；没有（素材缺失/武将无该技能音）时退回卡牌语音。
  // 索引尚未加载时 hasGeneralSkill 返回 null，按“有”处理，避免两条语音叠在一起。
  function skillVoiceAvailable(info) {
    if (!info || info.generalId == null) return false;
    const A = audioApi();
    if (!A || typeof A.hasGeneralSkill !== 'function') return false;
    return A.hasGeneralSkill(info.generalId, info.skillKey) !== false;
  }
  // 卡牌语音事件（复核5 X2）：kind:'use' / kind:'respond' / rescue save 共用同一规则——
  // 有技能语音素材时只播技能语音（技能语音由 skill 战报负责），否则按使用者性别播该牌一次。
  function playCardVoiceEvent(ev, player) {
    if (!ev || !ev.card) return;
    const info = ev.skill ? skillVoiceTarget(player, ev.skill) : null;
    if (info && skillVoiceAvailable(info)) return;
    sfx('playCard', ev.card, ev.gender || (player && player.gender));
  }

  // 技能文字避开同时出现的阶段大字、亮牌、判定牌、濒死提示：实测后依次试它们的下方、上方、左侧、右侧，取不碰武将的位置。
  // 移开后不再移回，直到这几行消失（避免文字来回跳）。
  function placeSkillBanner() {
    const el = els.skillBanner;
    if (!el || !el.children.length || !els.screenGame) return;
    const boxOf = function (n) { const r = n.getBoundingClientRect(); return r.width && r.height ? r : null; };
    const obs = [];
    if (els.phaseBanner && els.phaseBanner.classList.contains('is-on') && !els.screenGame.classList.contains('is-revealing')) obs.push(boxOf(els.phaseBanner));
    if (els.revealBox && els.revealBox.classList.contains('is-on')) obs.push(boxOf(els.revealBox));
    if (els.judgeOverlay && els.judgeOverlay.classList.contains('is-on')) obs.push(boxOf(els.judgeOverlay));
    const rescue = q('rescue-banner');
    if (rescue && rescue.classList.contains('is-on')) obs.push(boxOf(rescue));
    const list = obs.filter(Boolean);
    if (!list.length) return;
    const me = boxOf(el);
    if (!me) return;
    const gap = 6;
    if (!list.some(function (o) { return me.top < o.bottom + 2 && me.bottom > o.top - 2 && me.left < o.right && me.right > o.left; })) return;
    const top = Math.min.apply(null, list.map(function (o) { return o.top; }));
    const bottom = Math.max.apply(null, list.map(function (o) { return o.bottom; }));
    const panel = q('human-panel'), bar = q('action-bar');
    let floor = panel ? panel.getBoundingClientRect().top : global.innerHeight;
    const br = bar && boxOf(bar);
    if (br && br.left < me.right && br.right > me.left && getComputedStyle(bar).visibility !== 'hidden') floor = Math.min(floor, br.top);
    const tb = document.querySelector('#screen-game .topbar');
    const ceil = tb ? tb.getBoundingClientRect().bottom : 0;
    const shift = function (key, px) {
      el.style[key] = ((parseFloat(el.style[key]) || 0) + px / (el.currentCSSZoom || 1)).toFixed(1) + 'px';
    };
    const left = Math.min.apply(null, list.map(function (o) { return o.left; }));
    const right = Math.max.apply(null, list.map(function (o) { return o.right; }));
    const seats = Array.prototype.map.call(document.querySelectorAll('#seats .seat, #seats .seat-equip-list'), boxOf).filter(Boolean);
    // 依次试 下、上、左、右，取第一个不出界、不碰武将的；都不行就放下方
    const spots = [[0, bottom + gap - me.top], [0, top - gap - me.height - me.top], [left - gap - me.right, 0], [right + gap - me.left, 0]];
    const fit = spots.find(function (d) {
      const l = me.left + d[0], r = me.right + d[0], t = me.top + d[1], b = me.bottom + d[1];
      return t >= ceil && b <= floor && l >= 0 && r <= global.innerWidth &&
        !seats.some(function (o) { return l < o.right && r > o.left && t < o.bottom && b > o.top; });
    }) || spots[0];
    if (fit[0]) shift('marginLeft', fit[0]);
    if (fit[1]) shift('marginTop', fit[1]);
  }

  function showSkillBanner(text) {
    if (!els.skillBanner) return;
    const m = /(.+?)\s*发动【(.+?)】/.exec(String(text || ''));
    if (!m) return;
    const owner = m[1].trim();
    const skill = m[2];
    // 原版：最多 3 行并发，纯文字、无底板，2000ms 后逐行消失
    const line = document.createElement('div');
    line.className = 'skill-line';
    line.innerHTML = '<span class="sl-owner">' + esc(owner) + '</span> 发动【<b>' + esc(skill) + '</b>】';
    if (!els.skillBanner.children.length) els.skillBanner.style.marginTop = els.skillBanner.style.marginLeft = '';
    els.skillBanner.appendChild(line);
    while (els.skillBanner.children.length > 3) els.skillBanner.removeChild(els.skillBanner.firstChild);
    placeSkillBanner();
    setTimeout(function () {
      if (!line.parentNode) return;
      line.classList.add('is-out');
      setTimeout(function () { if (line.parentNode) line.parentNode.removeChild(line); }, 260);
    }, 2000);
  }

  // 选牌 / 选目标还差多少：手机不显示操作条文字，写在顶栏提示里
  function rangeText(min, max) { return min === max ? String(max) : (min + '–' + max); }
  function pickProgress(t) {
    let out = '';
    if (!isPhoneLandscape()) return out; // 平板的操作条里已经写了
    const need = t.needsCards;
    if (need) {
      // 张数不限（制衡等）时只报已选几张，不写「1/1–99」
      if (need.max >= 99) out += sel.cards.length < need.min ? ' · 请选牌' : ' · 已选 ' + sel.cards.length + ' 张';
      else out += ' · ' + (sel.cards.length < need.min ? '请选牌 ' : '选牌 ') + sel.cards.length + '/' + rangeText(need.min, need.max);
    }
    const min = t.minTargets || 0, max = t.maxTargets || 0;
    if (max > 0) out += ' · ' + (sel.targets.length < min ? '请选目标 ' : '目标 ') + sel.targets.length + '/' + rangeText(min, max);
    return out;
  }
  function handPickProgress(req) {
    if (req.type === 'chooseTargets' && tablePick && isPhoneLandscape()) {
      return ' · 目标 ' + tablePick.selected.length + '/' + rangeText(req.min || 0, req.max == null ? (req.candidates || []).length : req.max);
    }
    const st = req.type === 'chooseCards' && isPhoneLandscape() ? handPickState() : null;
    if (!st) return '';
    return ' · 已选 ' + st.selected.length + '/' + rangeText(req.min || 0, req.max == null ? (req.cards || []).length : req.max);
  }

  /* ---------- 顶栏 ---------- */
  function renderTop(g) {
    if (!els.tbDeck) return;
    els.tbDeck.textContent = (g.deck || []).length;
    els.tbDiscard.textContent = (g.discardPile || []).length;
    els.tbTurn.textContent = g.turnCount || 0;
    const phase = PHASE_CN[g.phase] || '准备';
    els.tbPhase.textContent = phase;

    let prompt = '';
    const req = pending && pending.req;
    if (req) {
      if (req.type === 'play') prompt = sel.action ? ('已选：' + sel.action.label + pickProgress(sel.action)) : ((g.mode === '1v1' ? '单挑 · ' : (g.mode === 'ddz' ? '斗地主 · ' : '')) + '轮到你出牌');
      else prompt = (req.reason || TYPE_TITLE[req.type] || '请操作') + handPickProgress(req);
    } else if (!g.players || !g.players.length) {
      prompt = '正在整备牌局…';
    } else {
      const cur = g.players[g.currentSeat];
      if (!cur) prompt = '等待开始…';
      else if (!cur.alive) prompt = '等待其他角色行动…';
      else prompt = (cur.isHuman ? '你的回合' : displayName(cur) + ' 的' + phase + ' · 思考中…');
    }
    if (g.ddzMode && g.ddzMultiplier) prompt += ' · 倍率 ×' + g.ddzMultiplier;
    if (g.ddzMode && g.ddzFierce) prompt += ' · 鏖战';
    if (els.tbPrompt.textContent !== prompt) els.tbPrompt.textContent = prompt;
    els.tbPrompt.title = prompt;
    // 顶栏放不下时先去掉「已选：」，保证后面的进度看得见
    if (/^已选：/.test(prompt) && els.tbPrompt.scrollWidth > els.tbPrompt.clientWidth + 1) els.tbPrompt.textContent = prompt.slice(3);

    els.tbPhase.classList.toggle('is-yours', !!(req && req.type !== 'chooseGeneral'));
  }

  /* ---------- 对手座位 ---------- */
  function ensureSeats(g) {
    if (seatGame === g) return;
    seatGame = g;
    seatEls.clear();
    els.seats.innerHTML = '';
    if (!g.players || !g.players.length) return;
    const opp = g.players.filter(function (p) { return p.seat !== humanSeat; });
    const phonePortrait = global.innerWidth <= 480 && global.innerHeight > global.innerWidth;
    const phoneLandscape = global.innerWidth > global.innerHeight && global.innerHeight <= 640 && global.innerWidth <= 1400;
    const P = phonePortrait;
    const L = phoneLandscape;
    const pos = L
      ? (opp.length === 7 ? POS_8_L : opp.length === 4 ? POS_5_L : opp.length === 2 ? POS_2_L : opp.length === 3 ? POS_4_L : opp.length === 5 ? POS_6_L : opp.length === 1 ? POS_1 : null)
      : P
        ? (opp.length === 7 ? POS_8_P : opp.length === 4 ? POS_5_P : opp.length === 2 ? POS_2_P : opp.length === 3 ? POS_4_P : opp.length === 5 ? POS_6_P : opp.length === 1 ? POS_1 : null)
        : (opp.length === 7 ? POS_8 : (opp.length === 4 ? POS_5 : (opp.length === 2 ? POS_2 : (opp.length === 3 ? POS_4 : (opp.length === 5 ? POS_6 : (opp.length === 1 ? POS_1 : null))))));
    opp.forEach(function (p, i) {
      let x = 50, y = 50;
      if (pos && pos[i]) { x = pos[i][0]; y = pos[i][1]; }
      else {
        const ang = Math.PI / 2 + (i + 1) * (Math.PI * 2 / (opp.length + 1));
        x = 50 + Math.cos(ang) * 38;
        y = 48 - Math.sin(ang) * 34;
      }
      const root = document.createElement('div');
      root.className = 'seat';
      root.dataset.seat = String(p.seat);
      root.style.setProperty('--x', x + '%');
      root.style.setProperty('--y', y + '%');
      // 装备挂件朝牌桌中心一侧：左座挂右、右座挂左、中座挂下
      root.classList.toggle('eq-right', x < 38);
      root.classList.toggle('eq-left', x > 62);
      root.classList.toggle('eq-bottom', x >= 38 && x <= 62);
      root.innerHTML =
        '<div class="seat-art">' +
        '  <div class="seat-half is-main"><img alt=""></div>' +
        '  <div class="seat-half is-sub"><img alt=""></div>' +
        '</div>' +
        '<div class="seat-veil"></div>' +
        '<i class="seat-split" aria-hidden="true"></i>' +
        '<div class="seat-frame"></div>' +
        '<div class="seat-role"></div>' +
        '<div class="seat-hand"></div>' +
        '<div class="seat-mid">' +
        '  <div class="seat-eqs"></div>' +
        '  <div class="seat-jds"></div>' +
        '  <div class="seat-badges"></div>' +
        '</div>' +
        '<div class="seat-piles"></div>' +
        '<div class="seat-hp"></div>' +
        '<div class="seat-name"></div>' +
        '<div class="seat-kingdom"></div>' +
        '<div class="seat-equip-list"></div>' +
        '<div class="seat-distance"></div>' +
        '<div class="seat-target-order"></div>';
      root.__ref = {
        mainImg: root.querySelector('.seat-half.is-main img'),
        subImg: root.querySelector('.seat-half.is-sub img'),
        role: root.querySelector('.seat-role'),
        hand: root.querySelector('.seat-hand'),
        eqs: root.querySelector('.seat-equip-list'),
        jds: root.querySelector('.seat-jds'),
        badges: root.querySelector('.seat-badges'),
        piles: root.querySelector('.seat-piles'),
        hp: root.querySelector('.seat-hp'),
        name: root.querySelector('.seat-name'),
        kd: root.querySelector('.seat-kingdom'),
        dist: root.querySelector('.seat-distance'),
        order: root.querySelector('.seat-target-order'),
      };
      const roleEl = root.querySelector('.seat-role');
      if (roleEl) {
        roleEl.title = (game && game.mode === 'ddz') ? '身份公开' : ((game && game.teamMode) ? '队伍身份' : '点击标记身份（仅自己可见）');
        roleEl.addEventListener('click', function (e) {
          // 选目标/出牌指定目标流程中，点击座位（含身份牌）用于选目标，不弹标记菜单
          const targetingNow = !!(pending && pending.req && (
            pending.req.type === 'chooseTargets' ||
            (pending.req.type === 'play' && sel.action && actionHasTargets(sel.action))
          ));
          if (targetingNow) return;
          e.stopPropagation();
          if (!game || game.mode === '1v1' || game.mode === 'ddz' || game.teamMode || game.over) return;
          const order = ['', 'loyalist', 'rebel', 'renegade'];
          const cur = seatMarks[p.seat] || '';
          seatMarks[p.seat] = order[(order.indexOf(cur) + 1) % order.length];
          render(game);
        });
      }
      root.addEventListener('mouseenter', function () { hoverSeat = p.seat; drawAim(); });
      root.addEventListener('mouseleave', function () { if (hoverSeat === p.seat) { hoverSeat = null; drawAim(); } });
      els.seats.appendChild(root);
      seatEls.set(p.seat, root);
    });
    drawAim();
  }

  function roleLabelFor(g, p) {
    if (!p) return '';
    if (g && (g.mode === 'ddz' || g.ddzMode)) return g.roleName(p.role);
    if (g && g.mode === '1v1') return '';
    if (g && g.teamMode) return g.teamName(p.role);
    if (p.isHuman) return g.roleName(p.role);
    if (p.role === 'lord' || p.revealed || !p.alive) return g.roleName(p.role);
    const mk = seatMarks[p.seat];
    if (mk) return { loyalist: '忠', rebel: '反', renegade: '内' }[mk] || '？';
    return '？';
  }

  // 座位/玩家区身份珠：单字珠（地主两字竖叠），title 保留全称
  const ROLE_BEAD = { '主公': '主', '忠臣': '忠', '反贼': '反', '内奸': '内', '地主': '地主', '农民': '农', '红队': '红', '蓝队': '蓝', '？': '?' };
  function roleBeadOf(full) {
    const f = String(full || '').replace('？', '?');
    return ROLE_BEAD[f] || f.slice(0, 1);
  }
  // 这个座位的身份字是玩家自己标的（不是公开身份）
  function isMyMark(g, p) {
    return !!(g && !g.teamMode && !g.ddzMode && g.mode !== 'ddz' && g.mode !== '1v1' && p && !p.isHuman &&
      p.alive && !p.revealed && p.role !== 'lord' && seatMarks[p.seat]);
  }
  function roleTitleOf(g, p, full, mk) {
    if (!full) return '';
    if (mk && p && p.alive && !p.revealed && p.role !== 'lord') {
      return ({ loyalist: '忠臣', rebel: '反贼', renegade: '内奸' }[mk] || mk) + '（我的标记）';
    }
    const f = String(full).replace('？', '?');
    if (f === '?') return '身份未知（长按/点击标记）';
    return f;
  }

  function roleClassOf(g, p) {
    if (!p) return '';
    // 队伍/斗地主身份是公开信息，优先按公开阵营着色
    if (g.teamMode) return p.role === 'team0' ? ' is-team0' : p.role === 'team1' ? ' is-team1' : '';
    if (g.ddzMode) return p.role === 'landlord' ? ' is-role-landlord' : ' is-role-farmer';
    if (!p.alive || p.isHuman || p.role === 'lord' || p.revealed) {
      return p.role ? ' is-role-' + p.role : '';
    }
    // 玩家自己标记的身份：珠子按标记身份着色（忠橙/反绿/内蓝），虚线圈+降透明表示未证实
    const mk = seatMarks[p.seat];
    if (mk) return ' is-role-' + mk;
    return ' is-role-unknown';
  }

  function actionHasTargets(t) {
    return !!(t && ((t.targetCandidates && t.targetCandidates.length > 0) || (t.minTargets || 0) > 0 || (t.maxTargets || 0) > 0));
  }

  function aimAnchor(seat) {
    if (seat === humanSeat) return els.mePortrait;
    return seatEls.get(seat);
  }

  function anchorPoint(el, layerRect) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left - layerRect.left + r.width / 2, y: r.top - layerRect.top + r.height * 0.40 };
  }

  /* ============================================================
     复核9 V1：瞄准线一律直线（取代复核5～8 的弧线 / 终点多候选 / 绕行 / 顶栏钳制）
     - 方向 = 起点座位（自己是 #me-portrait）DOM 矩形中心 → 目标座位矩形中心；
       起点 = 起点矩形外沿沿该方向外推 AIM_START_PAD(4)；
       终点 = 目标矩形外沿沿同方向外推 AIM_END_PAD(6)。
     - 线 path 的终点按箭头像素回缩，固定像素 marker 的箭头尖正好落在终点（离目标座位外沿 6px）。
     - 允许直接压过手牌、提示条、装备标签、其他座位：不再避让、不再换终点候选、不再绕行、不钳顶栏。
     - 两座位贴太近（直线长度 < 箭头长度 + 8px）也画直线，只记 skippedNear，不得外鼓成弧。
     ============================================================ */
  const AIM_ARROW_PHONE = 11;        // 手机线宽 5px：11 ≥ 5+6，落在任务口径 11～12
  const AIM_ARROW_TABLET = 16;       // 平板线宽 9px：16 ≥ 9+6，落在任务口径 15～16
  const AIM_HOVER_PHONE = 12;        // 悬停线宽 6px：12 ≥ 6+6
  const AIM_CAND_ARROW_PHONE = 9;
  const AIM_CAND_ARROW_TABLET = 12;
  const AIM_START_PAD = 4;           // 起点外沿外 4px（任务口径 4～6）
  const AIM_END_PAD = 6;             // 箭头尖在目标座位外沿外 6px

  // 复核9 V1：统计只剩 drawn / skippedNear；fallback / softMiss / ends / lastEnds 等随避让逻辑一并删除。
  let aimStats = { drawn: 0, skippedNear: 0, drawSeq: 0 };
  let aimDrawSeq = 0;

  function aimIsPhone() { return global.innerHeight <= 640; }
  function aimArrowPx() { return aimIsPhone() ? AIM_ARROW_PHONE : AIM_ARROW_TABLET; }
  function aimHoverArrowPx() { return aimIsPhone() ? AIM_HOVER_PHONE : AIM_ARROW_TABLET; }
  function aimCandArrowPx() { return aimIsPhone() ? AIM_CAND_ARROW_PHONE : AIM_CAND_ARROW_TABLET; }
  function aimHasClass(cls, name) { return new RegExp('(^|\\s)' + name + '(\\s|$)').test(String(cls || '')); }

  function aimStatReset() {
    aimDrawSeq += 1;
    aimStats = { drawn: 0, skippedNear: 0, drawSeq: aimDrawSeq };
  }

  function aimLocalRect(el) {
    const r = el.getBoundingClientRect();
    const lr = els.aim.getBoundingClientRect();
    return { l: r.left - lr.left, t: r.top - lr.top, r: r.right - lr.left, b: r.bottom - lr.top, w: r.width, h: r.height };
  }
  function aimVisEl(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
  }
  function aimSeatRect(seat) {
    const el = seatEls.get(seat);
    if (!el || !aimVisEl(el)) return null;
    return aimLocalRect(el);
  }
  function aimActorRect(seat) {
    if (seat === humanSeat) {
      const pr = els.mePortrait;
      if (!pr) return null;
      return aimLocalRect(pr);
    }
    return aimSeatRect(seat);
  }

  function aimRayPoint(r, dx, dy, pad) {
    const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
    const p = pad == null ? AIM_END_PAD : pad;
    const tx = Math.abs(dx) > 1e-6 ? (r.w / 2 + p) / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 1e-6 ? (r.h / 2 + p) / Math.abs(dy) : Infinity;
    const t = Math.min(tx, ty);
    return { x: cx + dx * t, y: cy + dy * t };
  }
  // 从 rect 外沿外 pad 出发、朝向 (towardX,towardY) 的点（seatEdgePoint 用）。
  function aimEdgeFromRect(r, towardX, towardY, pad) {
    const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
    let dx = towardX - cx, dy = towardY - cy;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    return aimRayPoint(r, dx / d, dy / d, pad);
  }

  // 射线打在矩形对角处会落在角上（离外沿 8px+，超出「箭头尖离外沿 6px」口径）：
  // 只把落点收到离 rect 最近外沿 pad px —— 方向不变、只收距离，不是换候选。
  function aimPadSnap(r, x, y, pad) {
    const nx = Math.min(Math.max(x, r.l), r.r), ny = Math.min(Math.max(y, r.t), r.b);
    const dx = x - nx, dy = y - ny;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (!(d > 0) || d <= pad + 0.5) return { x: x, y: y };
    return { x: nx + dx / d * pad, y: ny + dy / d * pad };
  }

  // 复核9 V1：单段直线几何 —— 方向取两座位矩形中心连线，两端点落在各自矩形外沿外 pad px。
  function aimLine(fromRect, targetRect, arrow) {
    const acx = (fromRect.l + fromRect.r) / 2, acy = (fromRect.t + fromRect.b) / 2;
    const bcx = (targetRect.l + targetRect.r) / 2, bcy = (targetRect.t + targetRect.b) / 2;
    let dx = bcx - acx, dy = bcy - acy;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    dx /= d; dy /= d;
    const rawS = aimRayPoint(fromRect, dx, dy, AIM_START_PAD);
    const s = aimPadSnap(fromRect, rawS.x, rawS.y, AIM_START_PAD);
    const rawE = aimRayPoint(targetRect, -dx, -dy, AIM_END_PAD);
    const e = aimPadSnap(targetRect, rawE.x, rawE.y, AIM_END_PAD);
    // 两座位贴太近（立绘与相邻座位只隔 9px 时 4+6 会越界）：终点至少留在起点前方 1.5px，
    // 线永远朝目标方向，只画「很短的线 + 箭头」，绝不外鼓成弧。
    let ex = e.x, ey = e.y;
    const fwd = (ex - s.x) * dx + (ey - s.y) * dy;
    const near = fwd < (arrow || 0) + 8;
    if (!(fwd > 1.5)) { ex = s.x + dx * 1.5; ey = s.y + dy * 1.5; }
    const dist = Math.sqrt((ex - s.x) * (ex - s.x) + (ey - s.y) * (ey - s.y));
    return { p0: [s.x, s.y], p1: [ex, ey], ux: dx, uy: dy, dist: dist, near: near };
  }

  function aimLineD(p0, p1) {
    return 'M ' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + ' L ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1);
  }
  // 仅测试对照：window.__AIM_FORCE_CURVE = true 时把一条 picked 线画成二次贝塞尔，
  // 供 layout_check 证明「单段直线」断言会报错。默认 false，线上永远画直线。
  function aimForcedCurveD(p0, p1) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const bend = Math.min(90, Math.max(18, len * 0.35));
    const cx = (p0[0] + p1[0]) / 2 + (-dy / len) * bend;
    const cy = (p0[1] + p1[1]) / 2 + (dx / len) * bend;
    return 'M ' + p0[0].toFixed(1) + ' ' + p0[1].toFixed(1) + ' Q ' + cx.toFixed(1) + ' ' + cy.toFixed(1) +
      ' ' + p1[0].toFixed(1) + ' ' + p1[1].toFixed(1);
  }
  function aimPathHtml(d, cls, marker) {
    return '<path d="' + d + '" class="aim-stroke ' + cls + '"' +
      (marker ? ' marker-end="url(#' + marker + ')"' : '') + '/>';
  }

  function aimDrawPair(fromRect, targetRect, cls, arrow, marker) {
    if (!fromRect || !targetRect) return '';
    const ln = aimLine(fromRect, targetRect, arrow);
    // 贴太近也画直线（可只画箭头 / 很短的线），只计数，绝不外鼓成弧。
    if (ln.near) aimStats.skippedNear += 1;
    let p0 = ln.p0;
    // 仅测试对照：window.__AIM_TRANSIENT_RAISE_TOPBAR = true 时把瞬时线起点抬进顶栏文字块中心，
    // 供 layout_check 的「瞬时线不压顶栏文字」断言做对照组（顶栏文字之间有空隙，只抬 y 不保证命中）。默认 false。
    if (global.__AIM_TRANSIENT_RAISE_TOPBAR && aimHasClass(cls, 'is-transient') && els.aim) {
      const tb = document.querySelector('#screen-game .topbar');
      if (tb) {
        const lr = els.aim.getBoundingClientRect();
        let best = null;
        Array.prototype.forEach.call(tb.querySelectorAll('.tb-phase,.tb-prompt,.tb-count,.tb-item'), function (el) {
          const r = el.getBoundingClientRect();
          if (!(r.width > 1 && r.height > 1)) return;
          const cx = (r.left + r.right) / 2;
          const d = Math.abs(cx - (lr.left + p0[0]));
          if (!best || d < best.d) best = { d: d, x: cx, y: (r.top + r.bottom) / 2 };
        });
        if (best) p0 = [best.x - lr.left, best.y - lr.top];
      }
    }
    // 线终点回缩 arrow 像素：固定像素 marker（refX=0）的箭头尖因此正好落在终点。
    const retract = arrow > 0 ? Math.min(arrow, Math.max(0, ln.dist - 2)) : 0;
    const end = [ln.p1[0] - ln.ux * retract, ln.p1[1] - ln.uy * retract];
    const forceCurve = !!global.__AIM_FORCE_CURVE && aimHasClass(cls, 'is-picked');
    aimStats.drawn += 1;
    const html = aimPathHtml(forceCurve ? aimForcedCurveD(p0, end) : aimLineD(p0, end), cls, marker);
    // 候选线保持虚线，不叠实心白芯；picked/hover/transient 保留白芯（再回缩 2px，线帽不压三角形）。
    if (aimHasClass(cls, 'is-candidate')) return html;
    let coreRetract = arrow > 0 ? retract + 2 : 0;
    if (coreRetract > ln.dist - 1) coreRetract = Math.max(0, ln.dist - 1);
    const coreEnd = [ln.p1[0] - ln.ux * coreRetract, ln.p1[1] - ln.uy * coreRetract];
    if (Math.sqrt((coreEnd[0] - p0[0]) * (coreEnd[0] - p0[0]) + (coreEnd[1] - p0[1]) * (coreEnd[1] - p0[1])) < 0.5) return html;
    return html + aimPathHtml(aimLineD(p0, coreEnd), 'is-core', null);
  }
  // V8 保留：终点 = 目标座位边缘向外 pad px（箭头落在这里），seatEdgePoint 同款射线求交。
  function seatEdgePoint(seat, fromX, fromY, pad) {
    const r = aimSeatRect(seat);
    if (!r) return null;
    return aimEdgeFromRect(r, fromX, fromY, pad == null ? AIM_END_PAD : pad);
  }

  function flashArrows(fromSeat, toSeats) {
    if (!toSeats || !toSeats.length || !els.aim) return;
    const now = Date.now();
    transientAim = transientAim.filter(function (a) { return a.until > now; });
    toSeats.forEach(function (to) {
      if (to == null || to === fromSeat) return;
      transientAim.push({ from: fromSeat, to: to, until: now + (Number(global.__AIM_TRANSIENT_MS) || 900) });
    });
    drawAim();
  }

  function aimDefs() {
    const a = aimArrowPx(), c = aimCandArrowPx();
    // markerUnits=userSpaceOnUse：markerWidth 就是 CSS px；refX=10 让箭头尖对齐线的回缩终点，
    // 线本身按箭头长度回缩（X1），所以箭头尖外不再有线帽。
    const tri = 'M0,0 L10,5 L0,10 z';
    return '<defs>' +
      '<marker id="aimArrowGold" viewBox="0 0 10 10" refX="0" refY="5" markerUnits="userSpaceOnUse" markerWidth="' + a + '" markerHeight="' + a + '" orient="auto"><path class="aim-marker-fill" d="' + tri + '" fill="#FFD66E" stroke="none"/></marker>' +
      '<marker id="aimArrowWhite" class="aim-marker-white" viewBox="0 0 10 10" refX="0" refY="5" markerUnits="userSpaceOnUse" markerWidth="' + a + '" markerHeight="' + a + '" orient="auto"><path class="aim-marker-fill" d="' + tri + '" fill="#FFFAE6" stroke="none"/></marker>' +
      '<marker id="aimArrowHover" viewBox="0 0 10 10" refX="0" refY="5" markerUnits="userSpaceOnUse" markerWidth="' + aimHoverArrowPx() + '" markerHeight="' + aimHoverArrowPx() + '" orient="auto"><path class="aim-marker-fill" d="' + tri + '" fill="#FFE49A" stroke="none"/></marker>' +
      '<marker id="aimArrowCand" class="aim-marker-cand" viewBox="0 0 10 10" refX="0" refY="5" markerUnits="userSpaceOnUse" markerWidth="' + c + '" markerHeight="' + c + '" orient="auto"><path class="aim-marker-fill" d="' + tri + '" fill="#E4BD26" stroke="none"/></marker>' +
      '</defs>';
  }

  function drawAim() {
    if (!els.aim) return;
    const now = Date.now();
    const trans = transientAim.filter(function (a) { return a.until > now; });
    // 每次重画都按「最早到期的那条」重新定时，保证最后一条线也一定有人来清
    if (flashAimTimer) { clearTimeout(flashAimTimer); flashAimTimer = 0; }
    if (trans.length) {
      const next = Math.min.apply(null, trans.map(function (a) { return a.until; }));
      flashAimTimer = setTimeout(function () { flashAimTimer = 0; drawAim(); }, Math.max(0, next - now) + 20);
    }
    const req = pending && pending.req;
    const active = req && req.type === 'play' && sel.action && actionHasTargets(sel.action);
    if ((!active && !trans.length) || !game || screen !== 'game' || (els.modalRoot && els.modalRoot.children.length)) {
      aimStatReset();
      if (els.aim.childNodes.length) els.aim.innerHTML = '';
      if (els.dragon && els.dragon.childNodes.length) els.dragon.innerHTML = '';
      return;
    }
    aimStatReset();
    const lr = els.aim.getBoundingClientRect();
    let html = aimDefs();
    // AI / 人类出牌的瞬时箭头：从发出者外沿指向目标外沿，同样画单段直线、同样收在箭头底边。
    trans.forEach(function (t) {
      const fromR = aimActorRect(t.from), toR = aimActorRect(t.to);
      if (!fromR || !toR) return;
      // 复核14：瞬时线也按设计补箭头（固定像素 marker + orient=auto），方向由起点→终点决定。
      html += aimDrawPair(fromR, toR, 'is-transient', aimArrowPx(), 'aimArrowGold');
    });
    if (active && sel.action && sel.action.as === 'tiesuo') {
      els.aim.innerHTML = html;
      return;
    }
    const pr = els.mePortrait ? aimLocalRect(els.mePortrait) : null;
    const arrow = aimArrowPx();
    const candArrow = aimCandArrowPx();
    if (sel.action && sel.action.as === 'jiedao' && sel.targets.length >= 1) {
      // 借刀：人类 → 持武器者，持武器者 → 被杀者/候选；两段都收到座位外沿。
      const holder = sel.targets[0];
      const holderRect = aimSeatRect(holder);
      if (pr && holderRect) {
        html += aimDrawPair(pr, holderRect, 'is-picked', arrow, 'aimArrowGold');
        const second = sel.targets[1] != null ? sel.targets[1] : null;
        const secondRect = second != null ? aimSeatRect(second) : null;
        if (secondRect) {
          html += aimDrawPair(holderRect, secondRect, 'is-picked', arrow, 'aimArrowGold');
        } else {
          const cands = targetCandidates();
          const hover = (hoverSeat != null && cands.indexOf(hoverSeat) >= 0 && hoverSeat !== holder) ? hoverSeat : null;
          cands.forEach(function (seat) {
            if (seat === holder || seat === hover) return;
            const r = aimSeatRect(seat); if (!r) return;
            html += aimDrawPair(holderRect, r, 'is-candidate', candArrow, 'aimArrowCand');
          });
          if (hover != null) {
            const r = aimSeatRect(hover);
            if (r) {
              html += aimDrawPair(holderRect, r, 'is-hover', aimHoverArrowPx(), 'aimArrowHover');
            }
          }
        }
      }
    } else if (pr) {
      const cands = targetCandidates();
      const picked = sel.targets.slice();
      const hover = (hoverSeat != null && cands.indexOf(hoverSeat) >= 0 && picked.indexOf(hoverSeat) < 0) ? hoverSeat : null;
      cands.forEach(function (seat) {
        if (picked.indexOf(seat) >= 0 || seat === hover) return;
        const r = aimSeatRect(seat); if (!r) return;
        html += aimDrawPair(pr, r, 'is-candidate', candArrow, 'aimArrowCand');
      });
      picked.forEach(function (seat) {
        const r = aimSeatRect(seat); if (!r) return;
        html += aimDrawPair(pr, r, 'is-picked', arrow, 'aimArrowGold');
      });
      if (hover != null) {
        const r = aimSeatRect(hover);
        if (r) {
          html += aimDrawPair(pr, r, 'is-hover', aimHoverArrowPx(), 'aimArrowHover');
        }
      }
    }
    els.aim.innerHTML = html;
    drawDragons(trans, lr);
  }

  function drawDragons(trans, lr) {
    if (!els.dragon) return;
    els.dragon.innerHTML = '';
    if (!trans || !trans.length) return;
    trans.forEach(function (t) {
      const src = game && game.players ? game.players[t.from] : null;
      const gen = src && src.general;
      // 原版：Seat.Gradation >= MinLineEffectGradation(4) 才叠金龙
      if (!gen || (gen.gradation || 0) < 4) return;
      const a = anchorPoint(aimAnchor(t.from), lr);
      const b = anchorPoint(aimAnchor(t.to), lr);
      if (!a || !b) return;
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const ang = Math.atan2(dy, dx) * 180 / Math.PI;
      const w = Math.min(Math.max(dist * 0.58, 80), 240);
      const h = Math.min(96, Math.max(40, w * 0.45));
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const el = document.createElement('div');
      el.className = 'aim-dragon';
      el.style.left = cx + 'px';
      el.style.top = cy + 'px';
      el.style.width = w + 'px';
      el.style.height = h + 'px';
      el.style.transform = 'translate(-50%,-50%) rotate(' + ang + 'deg) scaleX(-1)';
      els.dragon.appendChild(el);
    });
  }

  function targetCandidates() {
    const t = sel.action;
    if (!t || !game || !game.players) return [];
    let base = (t.targetCandidates || []).slice();
    if (t.secondStage === 'jiedao' && sel.targets.length >= 1 && typeof game.legalSecondTargetsFor === 'function') {
      // 第二目标必须严格用合法集合；为空时不能回退到第一阶段的持刀者列表，
      // 否则「持刀者自己」会被当成可选的被杀目标。
      base = game.legalSecondTargetsFor(game.players[humanSeat], 'jiedao', sel.targets[0]) || [];
    } else if (t.ordered && sel.targets.length >= 1 && (t.as === 'lijian' || t.skill === 'lijian') && typeof game.legalSecondTargetsFor === 'function') {
      // 同为两段目标：严格使用第二段合法集合，不能回退到第一段候选
      base = game.legalSecondTargetsFor(game.players[humanSeat], 'lijian', sel.targets[0]) || [];
    }
    return base.filter(function (s) { return game.players[s] && game.players[s].alive; });
  }

  function targetRejectInfo(seat) {
    const t = sel.action;
    const me = game && game.players ? game.players[humanSeat] : null;
    const p = game && game.players ? game.players[seat] : null;
    if (!t || !me || !p) return { text: '无法指定该角色为目标' };
    if (seat === humanSeat) return { text: '不能以自己为目标' };
    if (!p.alive) return { text: '该角色已阵亡' };
    const as = t.as || '';
    const skill = t.skill || '';
    const d = game.distance(me, p);
    const range = game.attackRange(me);
    const skills = p.skills || [];
    const shaLike = ['sha', 'huosha', 'leisha'].indexOf(as) >= 0;
    if (shaLike && d > range) {
      return { distance: true, d: d, range: range, text: '距离不足：' + displayName(p) + ' 距离 ' + d + '，你的攻击范围 ' + range };
    }
    if (as === 'shunshou' && d > 1 && (me.skills || []).indexOf('qicai') < 0) {
      return { distance: true, d: d, range: 1, text: '距离不足：顺手牵羊只能指定距离 1 内的角色' };
    }
    if (as === 'bingliang' && d > 1) {
      return { distance: true, d: d, range: 1, text: '距离不足：兵粮寸断只能指定距离 1 内的角色' };
    }
    if (t.secondStage === 'jiedao' && sel.targets.length >= 1) {
      return { text: '该角色不在持刀者的攻击范围内' };
    }
    if (skill === 'lijian') return { text: '离间只能指定男性角色' };
    if (skill === 'jieyin') return { text: '结姻只能指定已受伤的男性角色' };
    if (skill === 'qingnang') return { text: '该角色体力已满，无需回复' };
    if (skill === 'quhu') return { text: '驱虎只能指定体力高于你的角色' };
    if ((skill === 'qiangxi' || skill === 'tiaoxin') && d > range) {
      return { distance: true, d: d, range: range, text: '距离不足：该角色不在你的攻击范围内' };
    }
    if (skill === 'zhiba') return { text: '制霸只能对主公孙策发动' };
    if (as === 'guohe' || as === 'shunshou') {
      if (!p.hand.length && !Object.values(p.equips || {}).some(Boolean) && !(p.judges || []).length) {
        return { text: '该角色区域内没有可选的牌' };
      }
    }
    if (as === 'jiedao') return { text: '该角色没有装备武器牌' };
    if (as === 'huogong' && !p.hand.length) return { text: '该角色没有手牌，无法火攻' };
    if (as === 'lebu' && (p.judges || []).some(function (c) { return c.name === 'lebu'; })) {
      return { text: '该角色判定区已有【乐不思蜀】' };
    }
    if (as === 'bingliang' && (p.judges || []).some(function (c) { return c.name === 'bingliang'; })) {
      return { text: '该角色判定区已有【兵粮寸断】' };
    }
    if (skills.indexOf('kongcheng') >= 0 && !p.hand.length && (as === 'sha' || as === 'juedou')) {
      return { text: '【空城】使该角色不能成为目标' };
    }
    if (skills.indexOf('weimu') >= 0 && as && CARDS[as] && CARDS[as].type === 'trick') {
      return { text: '【帷幕】使该角色不能成为黑色锦囊目标' };
    }
    if (skills.indexOf('qianxun') >= 0 && (as === 'lebu' || as === 'shunshou')) {
      return { text: '【谦逊】使该角色不能成为目标' };
    }
    return { text: '无法指定该角色为目标' };
  }

  // 单将名字完整显示且不小于 12px：放不下就让名字条独占底栏、手牌数角标上移
  // （与双将座位同一套摆法）；整行仍放不下（窄屏五字名）才按需微调字号，最低 7px。
  function fitSingleName(root, ref, name) {
    const el = ref.name;
    const fonts = global.document && global.document.fonts ? global.document.fonts.status : '';
    const key = [name, global.innerWidth, global.innerHeight, fonts].join('|');
    if (ref.nameFitKey === key) return;
    root.classList.remove('is-long-name');
    el.style.removeProperty('font-size');
    if (!el.clientWidth) return; // 座位还没显示，下次重绘再量
    const shrink = function (min) {
      let fs = parseFloat(global.getComputedStyle(el).fontSize) || 12;
      let guard = 0;
      while (el.scrollWidth > el.clientWidth && fs > min && guard++ < 20) {
        fs = Math.max(min, Math.round((fs - 0.5) * 10) / 10);
        el.style.setProperty('font-size', fs + 'px', 'important');
      }
      return el.scrollWidth <= el.clientWidth;
    };
    // 先保住 12px：放不下就让名字独占底栏（手牌数上移），整行仍放不下才缩字号
    if (el.scrollWidth > el.clientWidth) {
      root.classList.add('is-long-name');
      shrink(7);
    }
    ref.nameFitKey = key;
  }

  // v6：外挂装备栏按“放不放得下”逐列降级，完整牌名 → 两字简称 → 仅类型色块
  function fitSeatRails() {
    if (!els.seats) return;
    const seats = Array.prototype.slice.call(els.seats.querySelectorAll('.seat'));
    if (!seats.length) return;
    seats.forEach(function (s) { s.classList.remove('rail-short', 'rail-type-only'); });
    void els.seats.offsetWidth;
    const rect = function (el) { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
    const rails = seats.map(function (s) {
      return { s: s, el: s.querySelector('.seat-equip-list') };
    }).filter(function (x) { return x.el && x.el.children.length; });
    for (let pass = 0; pass < 3; pass++) {
      const seatRects = seats.map(rect);
      const railRects = rails.map(function (x) { return rect(x.el); });
      let changed = false;
      rails.forEach(function (x, i) {
        const rr = railRects[i];
        let bad = rr.l < 2 || rr.r > global.innerWidth - 2;
        seats.forEach(function (s, j) {
          if (s === x.s) return;
          const sr = seatRects[j];
          if (rr.l < sr.r && rr.r > sr.l && rr.t < sr.b && rr.b > sr.t) bad = true;
        });
        rails.forEach(function (y, j) {
          if (j === i) return;
          const or = railRects[j];
          if (rr.l < or.r && rr.r > or.l && rr.t < or.b && rr.b > or.t) bad = true;
        });
        if (bad) {
          if (!x.s.classList.contains('rail-short')) { x.s.classList.add('rail-short'); changed = true; }
          else if (!x.s.classList.contains('rail-type-only')) { x.s.classList.add('rail-type-only'); changed = true; }
        }
      });
      if (!changed) break;
      void els.seats.offsetWidth;
    }
  }

  // 靠屏幕边缘/顶栏的座位：珠子向内收，避免被裁切或压顶栏文字（其余座位保持骑边）
  let beadClampRaf = 0;
  function clampSeatBeads() {
    if (beadClampRaf) cancelAnimationFrame(beadClampRaf);
    beadClampRaf = requestAnimationFrame(function () {
      beadClampRaf = 0;
      const tb = document.querySelector('#screen-game .topbar');
      const tbBottom = tb ? tb.getBoundingClientRect().bottom : 0;
      const list = Array.prototype.slice.call(document.querySelectorAll('#seats .seat'));
      list.forEach(function (s) {
        const r = s.getBoundingClientRect();
        s.classList.toggle('bead-clamp-left', r.left < 12);
        s.classList.toggle('bead-clamp-right', r.right > innerWidth - 12);
        s.classList.toggle('bead-clamp-top', r.top < tbBottom + 9);
      });
      // 相邻座位很紧时，珠子伸出会压住旁边座位：只对该座位把珠子收到座位内沿
      list.forEach(function (s) {
        const role = s.querySelector('.seat-role'), kd = s.querySelector('.seat-kingdom');
        const rr = role && role.getBoundingClientRect(), kr = kd && kd.getBoundingClientRect();
        list.forEach(function (t) {
          if (t === s) return;
          const tr = t.getBoundingClientRect();
          const hit = (a) => a && a.left < tr.right - 0.5 && a.right > tr.left + 0.5 && a.top < tr.bottom - 0.5 && a.bottom > tr.top + 0.5;
          if (hit(rr)) { s.classList.add('bead-clamp-right'); s.classList.add('bead-clamp-top'); }
          if (hit(kr)) { s.classList.add('bead-clamp-left'); s.classList.add('bead-clamp-top'); }
        });
      });
      // Y4：双将势力珠只保留两档位置，由实测空间决定。
      // 首选左上外侧骑边；外挂装备栏在左（eq-left）、贴屏边或左侧放不下时，改座位下沿外侧居中。
      // Y4：双将势力珠位置用碰撞感知在两档内选：左上骑边 / 座位下沿居中。
      // 逐候选实测：压立绘超过半珠、压名字/手牌数/装备/判定、压顶栏、出屏、被邻座盖住都计分。
      const seatList = list.slice();
      const panel = document.getElementById('human-panel');
      const panelR = panel ? panel.getBoundingClientRect() : null;
      const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const hit = (a, b) => !!(a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5);
      list.forEach(function (s) {
        const p = game && game.players ? game.players[Number(s.dataset.seat)] : null;
        const kdEl = s.querySelector('.seat-kingdom');
        if (!p || !p.secondGeneral || !kdEl) {
          s.classList.remove('kd-below', 'kd-left-out', 'kd-left-clamp');
          return;
        }
        const sr = R(s), kd = kdEl.getBoundingClientRect().width || 24;
        const art = s.querySelector('.seat-art');
        const name = s.querySelector('.seat-name');
        const hand = s.querySelector('.seat-hand');
        const hp = s.querySelector('.seat-hp');
        const rail = s.querySelector('.seat-equip-list');
        const jd = s.querySelector('.seat-jds');
        const others = seatList.filter((x) => x !== s && x.querySelector('.seat-art')).map((x) => ({ el: x, art: x.querySelector('.seat-art') }));
        const cands = [];
        const evaluate = function (cls) {
          s.classList.remove('kd-below', 'kd-left-out', 'kd-left-clamp');
          s.classList.add(cls);
          void s.offsetWidth;
          const kr = R(kdEl);
          let score = 0;
          if (kr.l < 2 || kr.t < tbBottom + 2 || kr.r > innerWidth - 2 || kr.b > innerHeight - 2) score += 40;
          const ar = art ? R(art) : null;
          if (ar) {
            const ix = Math.min(kr.r, ar.r) - Math.max(kr.l, ar.l);
            const iy = Math.min(kr.b, ar.b) - Math.max(kr.t, ar.t);
            if (ix > kd / 2 + 3 || iy > kd / 2 + 3) score += 30;
          }
          [[name, 8], [hand, 8], [hp, 8], [rail, 10], [jd, 10]].forEach(([el, w]) => {
            if (!el) return;
            const rr = el.getBoundingClientRect();
            if (rr.width < 1 || rr.height < 1) return;
            const rr2 = R(el); if (hit(kr, { l: rr2.l - 2, t: rr2.t - 2, r: rr2.r + 2, b: rr2.b + 2 })) score += w;
          });
          if (panelR && hit(kr, panelR)) score += 15;
          others.forEach((o) => {
            const oa = R(o.art);
            if (kr.l + kr.w / 2 > oa.l && kr.l + kr.w / 2 < oa.r && kr.t + kr.h / 2 > oa.t && kr.t + kr.h / 2 < oa.b) score += 15;
          });
          return { cls: cls, score: score };
        };
        cands.push(evaluate('kd-left-out'));
        const belowCand = evaluate('kd-below');
        const belowRoom = sr.b + kd <= (panelR ? panelR.top : innerHeight) + 2;
        const hasRail = !!(rail && rail.querySelector('.eq-bar'));
        if (s.classList.contains('eq-left') && hasRail && belowRoom) belowCand.score -= 6;
        cands.push(belowCand);
        cands.push(evaluate('kd-left-clamp'));
        cands.sort(function (a, b) { return a.score - b.score; });
        s.classList.remove('kd-below', 'kd-left-out', 'kd-left-clamp');
        s.classList.add(cands[0].cls);
      });
      // V5：外挂装备栏在座位外侧，首条正好落在骑边身份珠下方之前时会叠放
      //（手机 bar-noshift 上移 14px、平板 bead 44px 都会触发）。按实测把栏压到珠子下沿 +2px；
      // 每次先清内联值再按 CSS 基线重量，避免多帧累加。
      list.forEach(function (s) {
        const rail = s.querySelector('.seat-equip-list');
        if (!rail || !rail.children.length) return;
        rail.style.removeProperty('top');
        const beads = [s.querySelector('.seat-role'), s.querySelector('.seat-kingdom')].filter(Boolean);
        if (!beads.length) return;
        const lr = rail.getBoundingClientRect();
        let bottom = -Infinity, hit = false;
        beads.forEach((b) => {
          const rr = b.getBoundingClientRect();
          if (rr.left < lr.right - 0.5 && rr.right > lr.left + 0.5 && rr.top < lr.bottom - 0.5 && rr.bottom > lr.top + 0.5) hit = true;
          bottom = Math.max(bottom, rr.bottom);
        });
        if (!hit) return;
        const baseTop = parseFloat(getComputedStyle(rail).top) || 0;
        let shift = (bottom + 2) - lr.top;
        if (shift <= 0) return;
        let newTop = baseTop + shift;
        const panelTop = panelR ? panelR.top : innerHeight;
        if (newTop + lr.height > panelTop - 4) newTop = baseTop - shift;
        rail.style.setProperty('top', newTop.toFixed(1) + 'px', 'important');
      });
    });
  }
  window.addEventListener('resize', clampSeatBeads);

  /* E8（手机短横屏）：判定块默认贴座位下沿外 2px 居中横排（12×12），
     若座位底边到下方障碍物（玩家区上沿 / 下方邻座 / 屏幕底边）不足 14px，
     则加 .jd-outer-left / .jd-outer-right 移到座位外侧竖排：装备挂件在右的座位放左侧，
     在左的放右侧，中间座位（装备挂下）默认放左侧、左侧不够再翻到右侧。
     座位带 0.22s transform 过渡，resize 重建座位后先等一帧，再在过渡结束后复算一次。 */
  let judgePlaceRaf = 0;
  let judgePlaceTimer = 0;
  function placeSeatJudgesNow() {
    const seats = Array.prototype.slice.call(document.querySelectorAll('#seats .seat'));
    if (!seats.length) return;
    const phone = global.innerWidth <= 1400 && global.innerWidth > global.innerHeight && global.innerHeight <= 640;
    if (!phone) {
      seats.forEach(function (s) {
        s.classList.remove('jd-below', 'jd-outer', 'jd-outer-left', 'jd-outer-right');
        s.style.removeProperty('--jd-out-gap');
      });
      return;
    }
    const human = document.getElementById('human-panel');
    const humanTop = human ? human.getBoundingClientRect().top : global.innerHeight;
    const vw = global.innerWidth, vh = global.innerHeight;
    const rows = seats.map(function (s) {
      return { s: s, r: s.getBoundingClientRect(), block: s.querySelector('.seat-jds') };
    });
    rows.forEach(function (d) {
      d.s.classList.remove('jd-outer', 'jd-outer-left', 'jd-outer-right');
      d.s.style.removeProperty('--jd-out-gap');
      const n = d.block ? d.block.children.length : 0;
      if (!n) { d.s.classList.remove('jd-below'); return; }
      const r = d.r;
      const w = n * 12 + (n - 1); // 12px 方块 + 1px 间距
      const cx = r.left + r.width / 2;
      const bl = cx - w / 2, br = cx + w / 2;
      let limit = vh;
      if (humanTop > r.bottom) limit = Math.min(limit, humanTop);
      rows.forEach(function (o) {
        if (o === d) return;
        const or = o.r;
        if (or.top < r.bottom - 0.5) return; // 只算下方座位
        // 邻座珠子会向上/向内伸出座位：伸进判定带宽度的珠子也要算障碍
        let top = null;
        if (!(or.right <= bl || or.left >= br)) top = or.top;
        ['role', 'kingdom'].forEach(function (sel) {
          const b = o.s.querySelector('.seat-' + sel);
          if (!b) return;
          const bst = global.getComputedStyle(b);
          if (bst.display === 'none' || bst.visibility === 'hidden') return;
          const br2 = b.getBoundingClientRect();
          if (br2.width < 0.5 || br2.height < 0.5) return;
          if (br2.right <= bl || br2.left >= br) return;
          if (top === null || br2.top < top) top = br2.top;
        });
        if (top !== null && top < limit) limit = top;
      });
      if (limit - r.bottom >= 14) { d.s.classList.add('jd-below'); return; }
      let side = d.s.classList.contains('eq-right') ? 'left'
        : d.s.classList.contains('eq-left') ? 'right' : 'left';
      let leftRoom = r.left, rightRoom = vw - r.right;
      if (side === 'left' && leftRoom < 13 && rightRoom > leftRoom) side = 'right';
      else if (side === 'right' && rightRoom < 13 && leftRoom > rightRoom) side = 'left';
      const room = side === 'left' ? leftRoom : rightRoom;
      d.s.style.setProperty('--jd-out-gap', Math.max(0, Math.min(2, room - 12)) + 'px');
      d.s.classList.add('jd-outer');
      d.s.classList.add(side === 'left' ? 'jd-outer-left' : 'jd-outer-right');
    });
  }
  // 屯牌标签贴着手牌数角标 / 体力珠的上沿放：手牌数在长名字 / 双将座位会上移，写死数值会撞上
  function placeSeatPiles() {
    if (!els.seats) return;
    Array.prototype.forEach.call(els.seats.querySelectorAll('.seat'), function (s) {
      const piles = s.querySelector('.seat-piles'), hand = s.querySelector('.seat-hand');
      if (!piles || !piles.firstChild || !hand || !hand.offsetHeight) return;
      const hp = s.querySelector('.seat-hp');
      const left = piles.offsetLeft + Math.min.apply(null, Array.prototype.map.call(piles.children, function (t) { return t.offsetLeft; }));
      // 体力珠排得长、和标签横向相交时，再抬到体力珠之上
      const top = hp && hp.offsetLeft + hp.offsetWidth > left ? Math.min(hand.offsetTop, hp.offsetTop) : hand.offsetTop;
      const b = (s.clientHeight - top) + 'px';
      if (piles.style.bottom !== b) piles.style.bottom = b;
    });
  }

  function placeSeatJudges() {
    if (judgePlaceRaf) cancelAnimationFrame(judgePlaceRaf);
    judgePlaceRaf = requestAnimationFrame(function () {
      judgePlaceRaf = 0;
      placeSeatPiles();
      placeSeatJudgesNow();
    });
    if (judgePlaceTimer) clearTimeout(judgePlaceTimer);
    judgePlaceTimer = setTimeout(function () {
      judgePlaceTimer = 0;
      placeSeatPiles();
      placeSeatJudgesNow();
    }, 260);
  }
  window.addEventListener('resize', placeSeatJudges);

  function renderSeats(g) {
    if (!g.players || !g.players.length) return;
    ensureSeats(g);
    const ctReq = pending && pending.req && pending.req.type === 'chooseTargets' ? pending.req : null;
    const targeting = (pending && pending.req && pending.req.type === 'play' && sel.action && actionHasTargets(sel.action)) || !!ctReq;
    const cands = ctReq ? (ctReq.candidates || []) : (targeting ? targetCandidates() : []);
    const pickedSeats = ctReq && tablePick ? tablePick.selected : sel.targets;
    g.players.forEach(function (p) {
      if (p.seat === humanSeat) return;
      const root = seatEls.get(p.seat);
      if (!root) return;
      const ref = root.__ref;
      const gen = p.general;
      const color = kingdomColor(p.kingdom || (gen && gen.kingdom));

      const dual = !!p.secondGeneral;
      root.classList.toggle('seat-dual', dual);
      if (gen) {
        const want = seatImg(gen.id);
        if (ref.mainImg.getAttribute('src') !== want) ref.mainImg.setAttribute('src', want);
        ref.mainImg.style.visibility = '';
        ref.mainImg.style.objectPosition = (dual ? artFocus(gen) : 50) + '% 13%';
      } else {
        ref.mainImg.removeAttribute('src');
        ref.mainImg.style.visibility = 'hidden';
      }
      if (dual && p.secondGeneral) {
        const want2 = seatImg(p.secondGeneral.id);
        if (ref.subImg.getAttribute('src') !== want2) ref.subImg.setAttribute('src', want2);
        ref.subImg.style.visibility = '';
        ref.subImg.style.objectPosition = artFocus(p.secondGeneral) + '% 13%';
      } else {
        ref.subImg.removeAttribute('src');
        ref.subImg.style.visibility = 'hidden';
      }

      root.style.setProperty('--k', color);
      root.classList.toggle('seat-dead', !p.alive);
      root.classList.toggle('seat-dying', !!(p.alive && p.hp <= 0));
      root.classList.toggle('is-chained', !!p.chained);
      root.classList.toggle('is-flipped', !!p.flipped);
      root.classList.toggle('seat-active', !g.over && g.currentSeat === p.seat && p.alive);
      const groupWaiting = g.groupWaiting || [];
      const waitReq = pending && pending.req && pending.req.type === 'response' ? pending.req : null;
      root.classList.toggle('seat-group-wait', groupWaiting.indexOf(p.seat) >= 0);
      root.classList.toggle('seat-waiting', !!(waitReq && waitReq.player === p));

      const roleTxt = roleLabelFor(g, p);
      const roleBead = roleBeadOf(roleTxt);
      if (ref.role.textContent !== roleBead) ref.role.textContent = roleBead;
      const mk = seatMarks[p.seat];
      ref.role.className = 'seat-role' + roleClassOf(g, p) +
        (p.role === 'lord' ? ' is-lord' : '') +
        (!p.alive ? ' is-dead' : '') +
        ((roleBead === '?' || roleBead === '？') ? ' is-unknown' : '') +
        (mk && p.alive && !p.revealed && p.role !== 'lord' ? ' is-marked mark-' + mk : '') +
        (roleBead.length > 1 ? ' is-vertical' : '');
      ref.role.title = roleTitleOf(g, p, roleTxt, mk);
      if (!ref.role.querySelector('.role-hit')) {
        const hit = document.createElement('span');
        hit.className = 'role-hit';
        hit.setAttribute('aria-hidden', 'true');
        ref.role.appendChild(hit);
      }
      ref.role.style.cursor = (g.mode !== '1v1' && !g.teamMode && p.alive && p.role !== 'lord') ? 'pointer' : '';

      const handCount = p.hand ? p.hand.length : 0;
      setHTML(ref.hand, String(handCount));
      // 斗地主农民互看：队友手牌可悬停查看，地主/非 ddz 不暴露
      let seeHand = false;
      try { seeHand = !!(game.canSeeHand && game.canSeeHand(game.players[humanSeat], p)); } catch (e) { seeHand = false; }
      ref.hand.classList.toggle('is-open-hand', seeHand && p.seat !== humanSeat);
      if (seeHand && p.seat !== humanSeat) {
        const names = (p.hand || []).map(function (c) {
          const d = cardDef(c.name); const su = suitOf(c);
          return (d.name || c.name) + (su ? su.cn + rankCn(c.rank) : '');
        });
        const tip = names.length ? '队友手牌：' + names.join('、') : '队友手牌：无';
        ref.hand.setAttribute('data-tip', tip);
        ref.hand.title = tip;
      } else {
        ref.hand.removeAttribute('data-tip');
        ref.hand.title = '手牌 ' + handCount;
      }
      const seatHpNum = hpUseNumber(p.maxHp);
      setHTML(ref.hp, seatHpNum ? hpNumHTML(p.hp, p.maxHp) : beadsHTML(Math.max(0, p.hp), p.maxHp, ''));
      // U5：平板勾玉按「均衡换行」定每行颗数：n≤5 一行；n>5 先按最多 5 颗分行再均分
      // （9 颗 → 5+4，不能 4+1；6 颗 → 3+3）。CSS 用 --hp-cols 换算 max-width。
      if (seatHpNum) {
        ref.hp.removeAttribute('data-cols');
        ref.hp.style.removeProperty('--hp-cols');
      } else {
        const hpTotal = Math.max(1, p.maxHp || 1);
        const hpCols = hpTotal <= 5 ? hpTotal : Math.ceil(hpTotal / Math.ceil(hpTotal / 5));
        ref.hp.dataset.cols = String(hpCols);
        ref.hp.style.setProperty('--hp-cols', String(hpCols));
      }
      const mainName = displayName(p);
      let nameHTML = esc(mainName);
      if (p.secondGeneral) {
        const shortSub = shortDualSub(g, mainName, p.secondGeneral);
        nameHTML = '<span class="seat-name-dual"><b class="seat-main-name">' + esc(mainName) + '</b>' +
          '<i>/</i><span class="seat-sub-name">' + esc(shortSub) + '</span></span>';
      }
      setHTML(ref.name, nameHTML);
      // 双将名字完整显示：宽度不够时从当前字号向下微调（最低 7px），不用省略号截断
      if (p.secondGeneral) {
        ref.name.style.removeProperty('font-size');
        let fs = parseFloat(global.getComputedStyle(ref.name).fontSize) || 12;
        let guard = 0;
        while (ref.name.scrollWidth > ref.name.clientWidth + 1 && fs > 7 && guard++ < 16) {
          fs = Math.round((fs - 0.5) * 10) / 10;
          ref.name.style.setProperty('font-size', fs + 'px', 'important');
        }
        root.classList.remove('is-long-name');
        ref.nameFitKey = '';
      } else {
        fitSingleName(root, ref, mainName);
      }
      root.classList.toggle('is-hp-num', seatHpNum);
      const kdName = p.kingdom || (gen && gen.kingdom) || '';
      if (ref.kd.textContent !== kdName) {
        ref.kd.textContent = kdName;
        ref.kd.style.background = color;
      }
      ref.kd.classList.toggle('is-bright', isBrightColor(color));

      const eqSig = SLOTS.map(function (slot) { const c = p.equips && p.equips[slot]; return c ? c.id : '-'; }).join(',');
      const prevSig = seatEqSeen[p.seat];
      const fresh = {};
      if (prevSig && prevSig !== eqSig) {
        SLOTS.forEach(function (slot, i) {
          if (prevSig.split(',')[i] !== eqSig.split(',')[i] && p.equips && p.equips[slot]) fresh[slot] = Date.now();
        });
      }
      seatEqSeen[p.seat] = eqSig;
      Object.keys(fresh).forEach(function (slot) { seatEqFlash[p.seat + ':' + slot] = fresh[slot]; });
      const eqHTML = SLOTS.map(function (slot) {
        const c = p.equips && p.equips[slot];
        if (!c) return '';
        const su = suitOf(c);
        const fl = seatEqFlash[p.seat + ':' + slot];
        const isNew = fl && Date.now() - fl < 1300;
        if (fl && !isNew) delete seatEqFlash[p.seat + ':' + slot];
        return '<span class="eq-bar' + (isNew ? ' is-new' : '') + '" data-slot="' + slot + '" data-short="' + esc(cardDef(c.name).name.slice(0, 2)) + '" data-tip="' + esc(cardDef(c.name).name + '（' + SLOT_CN[slot] + '）：' + cardDef(c.name).desc) + '">' +
          '<i class="eq-type">' + SLOT_GLYPH[slot] + '</i>' +
          '<img class="eq-ico" src="' + cardImgOf(c) + '" alt="">' +
          '<b class="eq-sr" style="color:' + suitColor(c) + '">' + (su ? su.cn : '') + rankCn(c.rank) + '</b>' +
          '<em class="eq-name">' + esc(cardDef(c.name).name) + '</em></span>';
      }).join('');
      setHTML(ref.eqs, eqHTML);
      if (eqHTML.indexOf('is-new') >= 0 && !seatFlashTimer) {
        seatFlashTimer = setTimeout(function () {
          seatFlashTimer = 0;
          if (!els.seats) return;
          Array.prototype.forEach.call(els.seats.querySelectorAll('.eq-bar.is-new'), function (b) { b.classList.remove('is-new'); });
        }, 1300);
      }

      const jdHTML = (p.judges || []).map(function (c) {
        const def = cardDef(c.name);
        return '<i class="jd-dot" data-tip="' + esc(cardTip(c)) + '" data-ch="' + esc(JUDGE_SHORT[c.name] || def.name.slice(0, 1)) + '"></i>';
      }).join('');
      setHTML(ref.jds, jdHTML);

      const badges = [];
      if (p.chained) badges.push('<span class="badge-mini is-chain">横置</span>');
      if (!p.isHuman && !g.over && g.currentSeat === p.seat) badges.push('<span class="badge-mini is-thinking"><i></i>思考中</span>');
      setHTML(ref.badges, badges.join(''));
      setHTML(ref.piles, pileTagsHTML(p));

      const isCand = cands.indexOf(p.seat) >= 0 && p.alive;
      const isPicked = pickedSeats.indexOf(p.seat) >= 0;
      root.classList.toggle('seat-targetable', !!targeting && isCand && !isPicked);
      root.classList.toggle('seat-picked', isPicked);
      root.classList.toggle('seat-dim', !!targeting && !isCand && !isPicked);
      if (targeting && p.alive && !isCand) {
        const reject = targetRejectInfo(p.seat);
        ref.dist.textContent = reject.distance ? '超距' : '不可选';
        ref.dist.title = reject.text || '';
        ref.dist.setAttribute('data-tip', reject.text || '无法指定该角色为目标');
        ref.dist.classList.add('is-warn');
      } else {
        ref.dist.textContent = isCand ? '距' + g.distance(g.players[humanSeat], p) : '';
        ref.dist.title = '';
        ref.dist.removeAttribute('data-tip');
        ref.dist.classList.remove('is-warn');
      }
      ref.dist.style.opacity = (isCand || (targeting && p.alive)) ? '1' : '0';
      ref.order.textContent = isPicked ? String(pickedSeats.indexOf(p.seat) + 1) : '';

      const tip = (gen ? labelOfGeneral(gen) + ' · ' + gen.kingdom + ' · 体力 ' + Math.max(0, p.hp) + '/' + p.maxHp : '未选将') +
        (gen && gen.title ? '\n' + gen.title : '') +
        (p.secondGeneral ? '\n副将：' + p.secondGeneral.name : '') +
        (p.isHuman ? '' : '\n身份：' + roleLabelFor(g, p) + (isMyMark(g, p) ? '（我的标记）' : '')) +
        ((gen && gen.skills || []).length ? '\n技能：' + gen.skills.map(function (id) { return skillName(id); }).join('、') : '') +
        '\n长按/右键查看技能';
      root.setAttribute('data-tip', tip);
    });
    fitSeatRails();
    drawAim();
    clampSeatBeads();
    placeSeatJudges();
  }

  /* ---------- 自己 ---------- */
  // 技能列：技能不区分主将 / 副将（用户决定），按主将在前、副将在后的顺序平铺；
  // 只有「副将主公技不生效」保留灰字删除线标注。默认按可用高度尽量展开，
  // 平板放不下才折叠为「更多技能」；手机横屏全部列出，直接上下滑动。
  function skillItemsOf(me) {
    const gen = me.general;
    const active = (me.skills && me.skills.length ? me.skills : (gen && gen.skills) || []).slice();
    const inactive = (me.dualInactiveSkills || []).slice();
    const seen = new Set();
    const ids = [];
    active.forEach(function (id) {
      if (!id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    });
    const list = [];
    inactive.forEach(function (x) {
      if (!x || !x.id || seen.has('in:' + x.id)) return;
      seen.add('in:' + x.id);
      list.push(x);
    });
    return { ids: ids, inactive: list };
  }

  // 手机技能列滚动提示：上/下还有技能时在对应边缘显示渐隐小箭头
  function updateSkillScrollHint() {
    const block = els.meSkills && els.meSkills.closest ? els.meSkills.closest('.me-skills-block') : null;
    if (!block) return;
    const on = isPhoneLandscape();
    const max = block.scrollHeight - block.clientHeight;
    block.classList.toggle('has-skill-above', on && max > 2 && block.scrollTop > 4);
    block.classList.toggle('has-skill-below', on && max > 2 && block.scrollTop < max - 4);
  }

  // 手机横屏：全部技能直接列出，技能块自身滚动。重绘保留滚动位置；换了技能则回到顶部；
  // 可发动技能变化、且一个都不在可视区时，自动滚到第一个可发动技能。
  function layoutPhoneSkills(block, ids, top) {
    if (!block) return;
    const idKey = ids.join(',');
    block.scrollTop = idKey === last.skillIdKey ? top : 0;
    last.skillIdKey = idKey;
    const ready = Array.prototype.slice.call(els.meSkills.querySelectorAll('.skill-row.is-ready'));
    const readyKey = ready.map(function (r) { return r.dataset.skill; }).join(',');
    if (readyKey !== last.skillReadyKey) {
      last.skillReadyKey = readyKey;
      const b = block.getBoundingClientRect();
      const seen = ready.some(function (r) {
        const x = r.getBoundingClientRect();
        return x.top >= b.top - 1 && x.bottom <= b.bottom + 1;
      });
      if (ready.length && !seen) {
        const r = ready[0].getBoundingClientRect();
        block.scrollTop += r.top < b.top ? r.top - b.top : r.bottom - b.bottom;
      }
    }
    if (!block.dataset.scrollHint) {
      block.dataset.scrollHint = '1';
      block.addEventListener('scroll', function () { cancelSkillPress(); hideTip(); updateSkillScrollHint(); }, { passive: true });
    }
    updateSkillScrollHint();
  }

  function isPhoneLandscape() {
    return global.innerWidth <= 1400 && global.innerHeight <= 640 && global.innerWidth > global.innerHeight;
  }

  function renderSkillList(me, playTmpl) {
    const flat = skillItemsOf(me);
    const totalSkills = flat.ids.length + flat.inactive.length;
    if (!totalSkills) {
      setHTML(els.meSkills, '<span class="judge-empty">无</span>');
      return;
    }
    const skillHTML = function (id, inactiveInfo) {
      const meta = (typeof SKILLS !== 'undefined' && SKILLS[id]) || {};
      const desc = skillDesc(id);
      const tip = skillName(id) + (desc ? '：' + desc : '') +
        (inactiveInfo ? '（' + (inactiveInfo.reason || '副将主公技不生效') + '）' : '');
      if (inactiveInfo) {
        return '<div class="skill-row skill-btn is-inactive" data-skill="' + esc(id) + '" data-tip="' + esc(tip) + '" role="button" tabindex="0">' +
          '<span class="sk-name">' + esc(skillName(id)) +
          '<em class="sk-note">' + esc(inactiveInfo.reason || '副将主公技不生效') + '</em></span>' +
          '<span class="sk-info" data-info="1" title="查看说明">ⓘ</span></div>';
      }
      const ready = !!playTmpl[id] && me.alive;
      const active = !!meta.active;
      return '<div class="skill-row skill-btn' + (active ? ' is-active' : ' is-passive') + (ready ? ' is-ready' : '') +
        '" data-skill="' + esc(id) + '" data-tip="' + esc(tip) + '" role="button" tabindex="0">' +
        '<span class="sk-name">' + esc(skillName(id)) + '</span>' +
        '<span class="sk-info" data-info="1" title="查看说明">ⓘ</span></div>';
    };
    const items = [];
    flat.ids.forEach(function (id) { items.push({ kind: 'skill', id: id }); });
    flat.inactive.forEach(function (x) { items.push({ kind: 'inactive', info: x }); });
    const block = els.meSkills.closest ? els.meSkills.closest('.me-skills-block') : null;
    const panel = document.getElementById('human-panel');
    // 只预留「技能块下方且与技能块同列」的兄弟高度。宽而矮视口（1280×576 / 1067×480）里
    // 装备区、判定区是与技能列并列的网格列，旧实现把它们的高度也算成垂直预留，于是
    // 第 1 行技能永远放不下，循环一路裁到 0 行只剩「更多技能」（V2 根因）。
    const verticalReserve = function () {
      if (!block) return 0;
      const bb = block.getBoundingClientRect();
      let h = 0;
      let sib = block.nextElementSibling;
      while (sib) {
        const r = sib.getBoundingClientRect ? sib.getBoundingClientRect() : null;
        if (r && r.height > 0 && r.top >= bb.top + 4 && r.left < bb.right - 1 && r.right > bb.left + 1) h += r.height + 4;
        sib = sib.nextElementSibling;
      }
      return h;
    };
    const fits = function () {
      if (!block) return true;
      if (block.scrollHeight > block.clientHeight + 2) return false;
      if (panel) {
        const bb = block.getBoundingClientRect(), pb = panel.getBoundingClientRect();
        if (bb.bottom > pb.bottom - 2 - verticalReserve()) return false;
      }
      return true;
    };
    const paint = function (list, hidden, phone) {
      let html = list.map(function (item) {
        if (item.kind === 'inactive') return skillHTML(item.info.id, item.info);
        return skillHTML(item.id, null);
      }).join('');
      if (hidden > 0) html += '<div class="skill-more" data-more-skills="1">更多技能（' + hidden + '）</div>';
      else if (!phone && skillsExpanded && totalSkills > 4) html += '<div class="skill-more" data-more-skills="1">收起技能</div>';
      els.meSkills.innerHTML = html;
    };
    if (block) block.classList.remove('is-skill-min1');
    if (isPhoneLandscape()) {
      const top = block ? block.scrollTop : 0;
      if (panel) panel.classList.remove('is-skill-compact');
      paint(items, 0, true);
      layoutPhoneSkills(block, flat.ids, top);
      return;
    }
    if (block) block.classList.remove('has-skill-above', 'has-skill-below');
    if (skillsExpanded) { if (panel) panel.classList.remove('is-skill-compact'); paint(items, 0); return; }
    // 从完整列表往下裁，但至少保留首行（和手机档一致）；
    // 放不下时先压缩装备区 / 空判定区，绝不压缩技能按钮高度。
    const tryFit = function (compact) {
      if (panel) panel.classList.toggle('is-skill-compact', !!compact);
      for (let n = items.length; n >= 1; n--) {
        paint(items.slice(0, n), totalSkills - n);
        if (fits()) return n;
      }
      return 0;
    };
    if (tryFit(false) > 0) return;
    if (tryFit(true) > 0) return;
    // 兜底：任何视口都必须有技能按钮（≥1 行）。极端情况下让技能块自身滚动，
    // 不再出现「有技能但一个按钮都没有、下方留一大块空白」。
    if (panel) panel.classList.add('is-skill-compact');
    paint(items.slice(0, 1), totalSkills - 1);
    if (block) block.classList.add('is-skill-min1');
  }

  function renderMe(g) {
    if (!els.meName) return;
    const me = g.players[humanSeat];
    if (!me) return;
    const gen = me.general;
    const humanPanel = document.getElementById('human-panel');
    if (humanPanel) humanPanel.classList.toggle('is-dual-human', !!me.secondGeneral);
    const artKey = gen ? [gen.id, gen.name, me.secondGeneral ? me.secondGeneral.id : '', me.secondGeneral ? me.secondGeneral.name : ''].join('|') : 'none';
    if (artKey !== meArtKey) {
      meArtKey = artKey;
      if (!gen) {
        els.meArt.innerHTML = '';
      } else if (!me.secondGeneral) {
        els.meArt.innerHTML = '<img src="' + bigImg(gen.id) + '" alt="" onerror="this.onerror=null;this.src=\'' + seatImg(gen.id) + '\'">';
      } else {
        // 玩家区头像同样左右分屏：左主将、右副将，中间细金线
        els.meArt.innerHTML =
          '<div class="pf-half is-main"><img src="' + bigImg(gen.id) + '" alt="" style="object-position:' + artFocus(gen) + '% 8%" onerror="this.onerror=null;this.src=\'' + seatImg(gen.id) + '\'"></div>' +
          '<div class="pf-half is-sub"><img src="' + bigImg(me.secondGeneral.id) + '" alt="" style="object-position:' + artFocus(me.secondGeneral) + '% 8%" onerror="this.onerror=null;this.src=\'' + seatImg(me.secondGeneral.id) + '\'"></div>' +
          '<i class="pf-split" aria-hidden="true"></i>';
      }
    }
    const meLabel = gen ? labelOfGeneral(gen) : '—';
    if (me.secondGeneral) {
      const subLabel = shortDualSub(g, meLabel, me.secondGeneral);
      const nameHTML = '<span class="pf-main-name">' + esc(meLabel) + '</span><i>/</i><span class="pf-sub-name">' + esc(subLabel) + '</span>';
      if (els.meName.innerHTML !== nameHTML) els.meName.innerHTML = nameHTML;
    } else if (els.meName.textContent !== meLabel) {
      els.meName.textContent = meLabel;
    }
    els.meName.classList.toggle('is-dual-name', !!me.secondGeneral);
    els.meName.style.removeProperty('font-size');
    if (me.secondGeneral) {
      // 玩家区「主将名 / 副将名」放不下时从当前字号向下微调（最低 13px），不截断名字
      let fs = parseFloat(global.getComputedStyle(els.meName).fontSize) || 19;
      let guard = 0;
      while (els.meName.scrollWidth > els.meName.clientWidth && fs > 8 && guard++ < 24) {
        fs = Math.round((fs - 0.5) * 10) / 10;
        els.meName.style.setProperty('font-size', fs + 'px', 'important');
      }
    }
    els.meTitle.textContent = gen ? ((gen.title || '') + (me.secondGeneral ? ' · 副将 ' + me.secondGeneral.name : '')) : '';
    els.meKingdom.textContent = gen ? gen.kingdom : '';
    els.meKingdom.title = gen ? ('势力：' + gen.kingdom) : '';
    const meKColor = kingdomColor(gen && gen.kingdom);
    els.meKingdom.style.background = meKColor;
    els.meKingdom.classList.toggle('is-bright', isBrightColor(meKColor));
    els.mePortrait.style.setProperty('--k', meKColor);
    els.meArt.classList.toggle('has-general', !!gen);
    // 手机横屏：自己的判定移到玩家面板底部（手牌区下方空白带右侧）；平板恢复到右侧面板
    if (els.meJudges && els.mePortrait && meJudgeHome) {
      const mobile = global.innerWidth <= 1400 && global.innerHeight <= 640;
      const host = mobile ? (meJudgeMobileHost || els.mePortrait) : meJudgeHome;
      if (els.meJudges.parentElement !== host) host.appendChild(els.meJudges);
    }

    const roleTxt = g.mode === '1v1' ? '' : roleLabelFor(g, me);
    const roleBead = roleBeadOf(roleTxt);
    if (els.meRole.textContent !== roleBead) els.meRole.textContent = roleBead;
    els.meRole.title = roleTitleOf(g, me, roleTxt, '');
    const meLordLike = me.role === 'lord' || (g.mode === 'ddz' && me.role === 'landlord');
    els.meRole.className = 'pf-role' + roleClassOf(g, me) + (meLordLike ? ' is-lord' : '') + (!me.alive ? ' is-dead' : '') + (roleBead.length > 1 ? ' is-vertical' : '');
    els.meKingdom.title = gen ? ('势力：' + gen.kingdom) : '';

    const meHpNum = hpUseNumber(me.maxHp);
    setHTML(els.meHp, meHpNum ? hpNumHTML(me.hp, me.maxHp) : beadsHTML(Math.max(0, me.hp), me.maxHp, ''));
    els.meHp.classList.toggle('is-hp-num', meHpNum);

    const st = [];
    if (me.chained) st.push('<span class="badge-mini is-chain">横置</span>');
    if (me.alive && me.hp <= 0) st.push('<span class="badge-mini is-buqu">濒死</span>');
    setHTML(els.meStatus, st.join(''));

    const ctReqMe = pending && pending.req && pending.req.type === 'chooseTargets' ? pending.req : null;
    const targeting = (pending && pending.req && pending.req.type === 'play' && sel.action && actionHasTargets(sel.action)) || !!ctReqMe;
    const cands = ctReqMe ? (ctReqMe.candidates || []) : (targeting ? targetCandidates() : []);
    const isCand = cands.indexOf(me.seat) >= 0 && me.alive;
    const isPicked = (ctReqMe && tablePick ? tablePick.selected : sel.targets).indexOf(me.seat) >= 0;
    els.mePortrait.classList.toggle('is-active', !g.over && g.currentSeat === me.seat && me.alive);
    els.mePortrait.classList.toggle('is-flipped', !!me.flipped);
    const groupWaitingMe = g.groupWaiting || [];
    const waitReqMe = pending && pending.req && pending.req.type === 'response' ? pending.req : null;
    els.mePortrait.classList.toggle('is-group-wait', groupWaitingMe.indexOf(me.seat) >= 0);
    els.mePortrait.classList.toggle('is-waiting', !!(waitReqMe && waitReqMe.player === me));
    els.mePortrait.classList.toggle('is-targetable', !!targeting && isCand && !isPicked);
    els.mePortrait.classList.toggle('is-picked', isPicked);
    els.mePortrait.classList.toggle('is-dead', !me.alive);

    // 技能
    const skills = (me.skills || (gen && gen.skills) || []).slice();
    const playTmpl = {};
    if (pending && pending.req && pending.req.type === 'play') {
      (pending.req.actions || []).forEach(function (a) { if (a.kind === 'skill') { playTmpl[a.skill] = a; if (a.skill === 'jijiang') playTmpl.j_jijiang = a; } });
    }
    const skillsBlock = els.meSkills.closest ? els.meSkills.closest('.me-skills-block') : null;
    if (skillsBlock) skillsBlock.classList.toggle('is-dual', !!me.secondGeneral);
    const skillSig = skills.join(',') + '|' + Object.keys(playTmpl).join(',') + '|' + me.alive + '|' + (pending && pending.req ? pending.req.type : '') + '|' + g.phase + '|' + skillsExpanded +
      '|g2:' + (me.secondGeneral ? me.secondGeneral.id : '') +
      '|in:' + (me.dualInactiveSkills || []).map(function (x) { return x.id; }).join(',') +
      '|bh:' + Math.round((skillsBlock ? skillsBlock.clientHeight : 0) / 8) +
      '|vp:' + window.innerWidth + 'x' + window.innerHeight;
    if (skillSig !== last.skillSig) {
      last.skillSig = skillSig;
      renderSkillList(me, playTmpl);
    }

    // 装备
    const eqReq = pending && pending.req;
    const eqPickedSig = SLOTS.map(function (s2) {
      const c = me.equips && me.equips[s2];
      if (!c) return '-';
      return equipPicked(c) ? '1' : '0';
    }).join('');
    const eqReadySig = SLOTS.map(function (s2) {
      const c = me.equips && me.equips[s2];
      return c && equipUsable(c, eqReq) ? '1' : '0';
    }).join('');
    const eqSig = SLOTS.map(function (s2) { return me.equips && me.equips[s2] ? me.equips[s2].id : '-'; }).join(',') + '|' + eqPickedSig + '|' + eqReadySig;
    if (eqSig !== last.equipSig) {
      last.equipSig = eqSig;
      els.meEquips.innerHTML = SLOTS.map(function (slot) {
        const c = me.equips && me.equips[slot];
        if (c) {
          const def = cardDef(c.name);
          const su = suitOf(c);
          const tip = cardTip(c);
          const ready = equipUsable(c, eqReq);
          const picked = equipPicked(c);
          return '<div class="equip-slot is-filled' + (ready ? ' is-ready' : '') + (picked ? ' is-picked' : '') + '" data-slot="' + slot + '" data-tip="' + esc(tip) + '">' +
            '<i class="eq-type">' + SLOT_GLYPH[slot] + '</i>' +
            '<img class="eq-ico" src="' + cardImgOf(c) + '" alt="">' +
            '<span class="eq-name">' + esc(def.name) + '</span>' +
            '<span class="eq-short">' + esc(def.name.slice(0, 2)) + '</span>' +
            '<b class="eq-sr" style="color:' + suitColor(c) + '">' + (su ? su.cn : '') + rankCn(c.rank) + '</b></div>';
        }
        return '<div class="equip-slot is-empty" data-slot="' + slot + '" data-tip="' + SLOT_CN[slot] + '：空"><span class="eq-glyph">' + SLOT_GLYPH[slot] + '</span><span class="eq-label">' + SLOT_CN[slot] + '</span></div>';
      }).join('');
    }

    // 判定区
    const jdSig = (me.judges || []).map(function (c) { return c.id; }).join(',');
    if (jdSig !== last.judgeSig) {
      last.judgeSig = jdSig;
      const judgeBlock = els.meJudges.closest ? els.meJudges.closest('.me-block') : null;
      if (judgeBlock) judgeBlock.classList.toggle('is-judge-empty', !(me.judges || []).length);
      if (!(me.judges || []).length) {
        els.meJudges.innerHTML = '<span class="judge-empty">无</span>';
      } else {
        els.meJudges.innerHTML = me.judges.map(function (c) {
          const def = cardDef(c.name);
          const ch = JUDGE_SHORT[c.name] || def.name.slice(0, 1);
          return '<div class="judge-chip" data-jid="' + c.id + '" data-tip="' + esc(cardTip(c)) + '">' +
            '<img class="jd-ico" src="' + cardImgOf(c) + '" alt="">' +
            '<span class="jd-ch">' + esc(ch) + '</span>' +
            '<span class="jd-name">' + esc(def.name) + '</span></div>';
        }).join('');
      }
    }

    setHTML(els.mePiles, pileTagsHTML(me));
    const marks = [];
    pilesOf(me).forEach(function (x) {
      marks.push(x.label + (x.flag ? '' : ' × ' + x.n));
      if (x.cards && x.key !== 'exile') x.cards.forEach(function (c) { marks.push(x.label + ' ' + suitCnOf(c) + rankCn(c.rank)); });
    });
    setHTML(els.meMarks, marks.length
      ? '<span class="badge-mini is-mark-label">武将牌上</span>' + marks.map(function (t) { return '<span class="badge-mini">' + esc(t) + '</span>'; }).join('')
      : '');
  }

  // 武将牌上的牌和标记：座位、自己头像、武将详情共用这一份。
  // cards 只在看得见牌面时给出：田、不屈是明置的；星、谦逊移出的手牌扣置，只有本人能看。
  function pilesOf(p) {
    const mk = (p && p.marks) || {};
    const mine = !!p && p.seat === humanSeat;
    const out = [];
    const pile = function (key, label, list, open) {
      if (Array.isArray(list) && list.length) out.push({ key: key, label: label, n: list.length, cards: open ? list : null, isPile: true });
    };
    const mark = function (key, label, n) { if (n > 0) out.push({ key: key, label: label, n: n }); };
    pile('tian', '田', mk.tian, true);
    pile('buqu', '不屈', mk.buqu, true);
    pile('stars', '星', mk.stars, mine);
    pile('exile', '移出', mk.exile, mine);
    if (mk.huashen && Array.isArray(mk.huashen.options)) mark('huashen', '化身', mk.huashen.options.length);
    mark('baonu', '暴怒', mk.baonu);
    mark('mengyan', '梦魇', mk.mengyan);
    mark('jue', '爵', mk.jue);
    if (mk.choufaType) out.push({ key: 'choufa', label: '筹伐', n: 1, flag: true });
    if (mk.kuangfeng) out.push({ key: 'kuangfeng', label: '狂风', n: 1, flag: true });
    if (mk.dawu) out.push({ key: 'dawu', label: '大雾', n: 1, flag: true });
    return out;
  }
  const PILE_SHORT = { tian: '田', buqu: '屈', stars: '星', exile: '移', huashen: '化', baonu: '怒', mengyan: '魇', jue: '爵', choufa: '伐', kuangfeng: '风', dawu: '雾' };
  function pileTagsHTML(p) {
    const list = pilesOf(p);
    // 手机和矮屏座位小：两个以上时用单字横排，免得叠到身份珠
    return list.map(function (x) {
      const many = list.length > 1 && global.innerHeight <= 790;
      return '<span class="pile-tag is-' + x.key + (many ? ' is-short' : '') + '">' + esc(many ? PILE_SHORT[x.key] : x.label) + (x.flag ? '' : '<b>' + x.n + '</b>') + '</span>';
    }).join('');
  }

  /* ---------- 手牌 ---------- */
  function renderHand(g) {
    if (!els.hand) return;
    const me = g.players[humanSeat];
    if (!me) return;
    const hand = me.hand || [];
    const sig = hand.map(function (c) { return c.id; }).join(',');
    if (sig !== last.handSig) {
      last.handSig = sig;
      els.hand.innerHTML = hand.map(function (c) {
        const def = cardDef(c.name);
        const s = suitOf(c);
        return '<div class="hand-card" data-cid="' + c.id + '">' +
          cardFaceHTML(c) +
          '<span class="hc-check">✓</span>' +
          '</div>';
      }).join('');
      const wrap = els.hand.parentElement;
      if (wrap && wrap.clientWidth > 60) { layoutHand(); handDirty = false; }
      else handDirty = true;
    }
    syncHandClasses(g, hand);
    if (handDirty && screen === 'game') { layoutHand(); handDirty = false; }
  }

  function actionCardSet(g) {
    const req = pending && pending.req;
    if (!req || req.type !== 'play') return null;
    if (!sel.action) {
      const set = new Set();
      (req.actions || []).forEach(function (a) {
        if (a.kind === 'card' && a.subcards) a.subcards.forEach(function (id) { set.add(id); });
      });
      return set;
    }
    if (sel.action.kind === 'card') return new Set(sel.action.subcards || []);
    if (sel.action.needsCards) return null; // 技能选牌：全部可选（同花色另判）
    return new Set();
  }

  // 出牌阶段：某张牌（含装备区的牌）可作为哪些「使用」动作的素材
  function playTemplatesForCard(req, cid) {
    if (!req || req.type !== 'play') return [];
    return (req.actions || []).filter(function (a) {
      return a.kind === 'card' && (a.subcards || []).indexOf(cid) >= 0;
    });
  }

  function equipPicked(card) {
    const st = handPickState();
    return sel.cards.indexOf(card.id) >= 0 || !!(respSel && respSel.cardId === card.id) || !!(st && st.selected.indexOf(card.id) >= 0);
  }

  // 装备区的牌当前是否可点用（与手牌可用态同源：出牌转化 / 响应选项 / 任意张牌技能 / 丈八蛇矛）
  function equipUsable(card, req) {
    if (!card || !req) return false;
    if (req.type === 'chooseCards') return handPickMode(req) && req.cards.some(function (c) { return c.id === card.id; });
    if (req.type === 'play') {
      if (card.name === 'zhangba' && (req.actions || []).some(function (a) { return a.kind === 'skill' && a.skill === 'zhangba'; })) return true;
      if (sel.action) return !!(sel.action.kind === 'skill' && sel.action.anyCards);
      return playTemplatesForCard(req, card.id).length > 0;
    }
    if (req.type === 'response') {
      return (req.options || []).some(function (o) { return o.cardId === card.id; });
    }
    return false;
  }

  function syncHandClasses(g, hand) {
    const req = pending && pending.req;
    const playSet = actionCardSet(g);
    const alone = !req;
    const responseOpts = req && req.type === 'response' ? req.options || [] : [];
    const respSet = new Set(responseOpts.map(function (o) { return o.cardId; }));
    const firstSuit = (sel.action && sel.action.sameSuit && sel.cards.length)
      ? (hand.find(function (c) { return c.id === sel.cards[0]; }) || {}).suit : null;

    Array.prototype.forEach.call(els.hand.children, function (el) {
      const cid = Number(el.dataset.cid);
      const card = hand.find(function (c) { return c.id === cid; });
      let selected = sel.cards.indexOf(cid) >= 0 || (respSel && respSel.cardId === cid);
      let usable = false;
      let unusable = false;
      let dim = false;

      if (alone) {
        usable = false;
      } else if (req.type === 'response') {
        usable = respSet.has(cid);
        unusable = !usable;
      } else if (req.type === 'chooseCards' && handPickMode(req)) {
        const pickSet = new Set((req.cards || []).map(function (c) { return c.id; }));
        selected = !!(handPickState() && handPickState().selected.indexOf(cid) >= 0);
        usable = pickSet.has(cid);
        unusable = !usable;
      } else if (req.type === 'play') {
        if (!sel.action) {
          usable = !!(playSet && playSet.has(cid));
          unusable = !usable;
        } else if (sel.action.kind === 'skill' && sel.action.needsCards) {
          usable = true;
          if (sel.action.sameSuit && firstSuit && card && card.suit !== firstSuit && !selected) { dim = true; unusable = true; }
        } else if (sel.action.kind === 'card') {
          dim = !selected;
        } else {
          dim = true;
        }
      }
      el.classList.toggle('is-selected', !!selected);
      el.classList.toggle('is-usable', !!usable && !selected);
      el.classList.toggle('is-unusable', !!unusable && !selected);
      el.classList.toggle('is-dim', !!dim && !selected);
    });
    // 手牌区按需向上扩展，给选中上抬留空间（1.0.8 收尾3 / 0c）
    const wrap = els.hand && els.hand.parentElement;
    const lifting = !!els.hand.querySelector('.hand-card.is-selected');
    if (wrap) wrap.classList.toggle('is-hand-lift', lifting);
    // 要选多张时，已选的牌保持原来的叠放次序：否则会整张盖住右边那张，紧挨着的两张选不全
    const pickMax = !req ? 0 : (req.type === 'chooseCards' && handPickMode(req)
      ? (req.max == null ? (req.cards || []).length : req.max)
      : (req.type === 'play' && sel.action && sel.action.needsCards ? sel.action.needsCards.max : 0));
    if (wrap) wrap.classList.toggle('is-multi-pick', pickMax > 1);
    const humanEl = document.getElementById('human-panel');
    if (humanEl) humanEl.classList.toggle('is-hand-lift', lifting);
    const midEl = wrap && wrap.parentElement;
    if (midEl) midEl.classList.toggle('is-hand-lift', lifting);
  }

  let layoutRaf = 0;
  let handScroll = 0;
  function scheduleLayout() {
    if (layoutRaf) return;
    layoutRaf = global.requestAnimationFrame(function () {
      layoutRaf = 0;
      if (screen === 'game') layoutHand();
    });
  }

  function updateHandClip() {
    if (!els.hand) return;
    const wrap = els.hand.parentElement;
    if (!wrap) return;
    const cw = els.hand.children.length ? els.hand.children[0].offsetWidth : 0;
    const sl = wrap.scrollLeft || 0;
    Array.prototype.forEach.call(els.hand.children, function (el) {
      const x = parseFloat(el.style.getPropertyValue('--x')) || 0;
      const left = x - sl;
      // 只隐藏完全在外面的牌；露出一部分的由手牌区自身裁切，让人看得出后面还有
      el.style.visibility = (left + cw <= 0 || left >= wrap.clientWidth) ? 'hidden' : '';
    });
    updateHandMore(wrap);
  }

  // 手牌溢出时左右边缘的「还有牌」提示（做法同技能列的 has-skill-above / below）
  function updateHandMore(wrap) {
    if (!els.handMoreL || !els.handMoreR) return;
    const max = wrap.classList.contains('is-scroll') ? wrap.scrollWidth - wrap.clientWidth : 0;
    const sl = wrap.scrollLeft || 0;
    els.handMoreL.classList.toggle('is-on', max > 2 && sl > 4);
    els.handMoreR.classList.toggle('is-on', max > 2 && sl < max - 4);
    if (max <= 2) return;
    [els.handMoreL, els.handMoreR].forEach(function (el) {
      el.style.top = wrap.offsetTop + 'px';
      el.style.height = wrap.offsetHeight + 'px';
    });
    els.handMoreL.style.left = wrap.offsetLeft + 'px';
    els.handMoreR.style.left = (wrap.offsetLeft + wrap.offsetWidth - els.handMoreR.offsetWidth) + 'px';
  }

  function layoutHand() {
    if (!els.hand) return;
    const wrap = els.hand.parentElement;
    const cards = Array.prototype.slice.call(els.hand.children);
    const n = cards.length;
    if (!wrap || !n) return;
    if (wrap.clientWidth < 60) return;
    if (wrap.scrollLeft > 0) handScroll = wrap.scrollLeft;
    const cw = cards[0].offsetWidth || 104;
    // 兜底留白用 margin-right 实现，clientWidth 已反映；不要再重复扣一次
    const availW = Math.max(60, wrap.clientWidth);
    const avail = Math.max(cw + 8, availW - 24);
    let gap = n > 1 ? Math.max(-cw, Math.min(2, (avail - cw * n) / (n - 1))) : 0;
    // v6：15 张时每张至少露出 36px，放不下则手牌区横向滚动
    const minStep = Math.min(cw, 36);
    if (n > 1 && cw + gap < minStep) gap = minStep - cw;
    const step = cw + gap;
    const total = cw + step * (n - 1);
    const overflow = total > avail;
    wrap.classList.toggle('is-scroll', overflow);
    wrap.classList.toggle('is-overlap', n > 1 && step < cw - 1);
    if (!overflow) handScroll = 0;
    if (overflow) {
      // 手牌容器本身止于手牌区右边界，溢出牌由横向滚动承载，避免压住右侧技能列
      els.hand.style.width = availW + 'px';
      els.hand.style.right = 'auto';
    } else {
      els.hand.style.width = '';
      els.hand.style.right = '0';
    }
    const start = overflow ? 10 : Math.max(2, (avail - total) / 2) + 10;
    const mid = (n - 1) / 2;
    cards.forEach(function (el, i) {
      const off = i - mid;
      const rot = Math.max(-8, Math.min(8, off * 2.1));
      const y = Math.min(17, Math.abs(off) * 2.4);
      el.style.setProperty('--x', (start + step * i).toFixed(1) + 'px');
      el.style.setProperty('--rot', rot.toFixed(2) + 'deg');
      el.style.setProperty('--y', y.toFixed(1) + 'px');
      el.style.zIndex = String(10 + i);
      el.style.setProperty('--z', String(10 + i));
      const left = start + step * i - (overflow ? handScroll : 0);
      // 溢出时手牌区横向滚动（.hand-wrap.is-scroll），牌不能被隐藏，否则滚不到也点不到
      el.style.visibility = (!overflow && (left + cw <= 0 || left >= availW)) ? 'hidden' : '';
    });
    if (overflow && wrap.scrollLeft !== handScroll) wrap.scrollLeft = handScroll;
    updateHandClip();
    global.setTimeout(updateHandClip, 60);
    global.setTimeout(updateHandClip, 260);
  }

  /* ---------- 操作条 ---------- */
  // 发不发动、二选一：选项少而短时放操作条，与选手牌、选目标同一处；牌桌不被弹窗盖住。
  // 手气卡要看牌、叫 / 抢地主在开打前，仍用弹窗。
  function barOptionMode(req) {
    if (!req || req.type !== 'chooseOption') return false;
    const opts = req.options || [];
    if (!opts.length || opts.length > 3 || /手气卡|叫地主|抢地主/.test(req.reason || '')) return false;
    return opts.every(function (o) { return String(o.label || '').length <= 10; }) &&
      opts.reduce(function (n, o) { return n + String(o.label || '').length; }, 0) <= 22;
  }

  // 需要弹窗的请求；其余都在手牌上方的操作条里完成
  function needsModal(req) {
    if (!req) return false;
    if (req.type === 'chooseOption') return !barOptionMode(req);
    if (req.type === 'chooseCards') return !handPickMode(req);
    return ['play', 'response', 'chooseGeneral', 'chooseTargets'].indexOf(req.type) < 0;
  }

  // 可选的牌都在自己的手牌或装备区：直接点手牌 / 装备格，不弹窗
  function handPickMode(req) {
    if (!req || req.type !== 'chooseCards' || !game) return false;
    const cards = req.cards || [];
    if (!cards.length) return false;
    const me = game.players[humanSeat];
    if (!me || !me.hand) return false;
    const ids = new Set(me.hand.map(function (c) { return c.id; }));
    SLOTS.forEach(function (slot) { const c = me.equips && me.equips[slot]; if (c) ids.add(c.id); });
    return cards.every(function (c) { return ids.has(c.id); });
  }

  function handPickState() {
    const req = pending && pending.req;
    if (!handPickMode(req)) {
      if (pickState && (!pending || pickState.req !== (pending.req))) pickState = null;
      return null;
    }
    if (!pickState || pickState.req !== req) pickState = { req: req, selected: [] };
    return pickState;
  }

  function toggleHandPick(cid) {
    const st = handPickState();
    if (!st || !st.req.cards.some(function (c) { return c.id === cid; })) return;
    const i = st.selected.indexOf(cid);
    if (i >= 0) st.selected.splice(i, 1);
    else {
      const max = st.req.max == null ? st.req.cards.length : st.req.max;
      if (st.selected.length >= max) { toast('最多选择 ' + max + ' 张牌', true); return; }
      st.selected.push(cid);
    }
    render(game);
  }

  function confirmHandPick() {
    const st = handPickState();
    if (!st) return false;
    const req = st.req;
    const min = req.min || 0;
    const max = req.max == null ? (req.cards || []).length : req.max;
    if (st.selected.length < min || st.selected.length > max) return false;
    resolveAnswer(st.selected.slice());
    return true;
  }

  function cancelHandPick() {
    const st = handPickState();
    if (!st) return false;
    if ((st.req.min || 0) > 0) return false;
    resolveAnswer([]);
    return true;
  }

  function renderActionBar(g) {
    if (!els.actionBar) return;
    const req = pending && pending.req;
    const me = g.players[humanSeat];
    if (!req && heldBarHTML && Date.now() < holdUntil) {
      els.actionBar.classList.add('is-holding');
      setHTML(els.actionBar, heldBarHTML);
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = setTimeout(function () {
        holdTimer = 0;
        if (game) renderActionBar(game);
      }, Math.max(40, holdUntil - Date.now() + 20));
      return;
    }
    els.actionBar.classList.remove('is-holding');
    let html = '';

    if (!me || !g.players.length) {
      html = barStatic('准备中', '正在整备牌局…');
    } else if (!me.alive || g.over) {
      html = barStatic('观战', '你已阵亡，等待本局结束');
    } else if (!req) {
      const cur = g.players[g.currentSeat];
      const who = cur ? (cur.isHuman ? '你' : displayName(cur)) : '—';
      html = barStatic('等待行动', who + ' 正在' + (PHASE_CN[g.phase] || '行动'));
    } else if (req.type === 'play') {
      html = barPlay(req);
    } else if (req.type === 'response') {
      html = barResponse(req);
    } else if (req.type === 'chooseGeneral') {
      html = barStatic('选择武将', '请在上方选择你的武将');
    } else if (req.type === 'chooseCards' && handPickMode(req)) {
      html = barHandPick(req);
    } else if (req.type === 'chooseTargets') {
      html = barTargets(req);
    } else if (barOptionMode(req)) {
      html = barOptions(req);
    } else {
      html = barModalPrompt(req);
    }
    // 手机操作条平时只有按钮；要玩家作答时把问题写在按钮旁边，不必去看顶栏
    els.actionBar.classList.toggle('has-ask', !!req && req.type !== 'play' && req.type !== 'chooseGeneral' && !needsModal(req));
    setHTML(els.actionBar, html);
    // 操作条重绘会丢按钮内的读秒后缀，立即按当前剩余时间补回（仍只显示一处）
    if (countdownReq && !countdownPaused) {
      const left = Math.max(0, Math.ceil((countdownEnd - Date.now()) / 1000));
      setCountdownDisplay(left);
    }
  }

  function barStatic(title, sub) {
    return '<div class="bar-prompt"><div class="bar-icon">令</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(title) + '</div>' +
      '<div class="bar-sub">' + esc(sub) + '</div></div></div>';
  }

  function barPlay(req) {
    const t = sel.action;
    let title, sub, btns;
    if (!t) {
      title = '出牌阶段 · 轮到你行动';
      sub = '点击手牌选择使用，或点击右侧技能；也可以直接结束出牌';
      btns = '<button class="bar-btn is-danger" data-act="play-end">结束出牌</button>';
    } else {
      title = t.label;
      const parts = [];
      if (t.needsCards) {
        parts.push(t.needsCards.max >= 99 ? '已选 <b>' + sel.cards.length + '</b> 张' : '选牌 <b>' + sel.cards.length + '</b> / ' + rangeText(t.needsCards.min, t.needsCards.max));
        if (t.sameSuit) parts.push('需同花色');
      }
      if ((t.maxTargets || 0) > 0 || (t.minTargets || 0) > 0) {
        parts.push('目标 <b>' + sel.targets.length + '</b> / ' + (t.minTargets || 0) + '–' + (t.maxTargets || 0));
        if (t.secondStage === 'jiedao' && sel.targets.length === 1) parts.push('再选被杀目标');
      }
      sub = parts.join(' · ') || '确认后使用';
      const ready = playReady();
      btns = '<button class="bar-btn" data-act="play-cancel">取消</button>' +
        '<button class="bar-btn is-primary" data-act="play-confirm"' + (ready ? '' : ' disabled') + '>确认</button>';
    }
    return '<div class="bar-prompt"><div class="bar-icon">杀</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(title) + '</div>' +
      '<div class="bar-sub">' + sub + '</div></div></div>' +
      '<div class="bar-btns">' + btns + '</div>';
  }

  function barResponse(req) {
    const opts = req.options || [];
    // 濒死求桃是「使用」不是「打出」，放弃也要写明白
    const rescue = req.dyingSeat != null;
    let optionBtns = '';
    if (respCardId != null) {
      const variants = opts.filter(function (o) { return o.cardId === respCardId; });
      if (variants.length > 1) {
        optionBtns = variants.map(function (o, i) {
          return '<button class="bar-option" data-act="resp-pick" data-idx="' + i + '">' +
            (o.skill ? '以【' + esc(skillName(o.skill)) + '】' : '') + (rescue ? '使用' : '打出') + '</button>';
        }).join('');
      }
    }
    let selTip = opts.length ? '点击高亮手牌或装备选择响应' : '没有可用的响应牌';
    if (respSel) {
      const me = game.players[humanSeat];
      const picked = ((me && me.hand) || []).find(function (c) { return c.id === respSel.cardId; }) ||
        Object.values((me && me.equips) || {}).filter(Boolean).find(function (c) { return c.id === respSel.cardId; });
      selTip = '已选：' + (picked ? cardDef(picked.name).name : '一张牌') + (respSel.skill ? '（' + skillName(respSel.skill) + '）' : '');
    }
    return '<div class="bar-prompt"><div class="bar-icon">应</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(req.reason || '请响应') + '</div>' +
      '<div class="bar-sub">' + esc(selTip) + '</div></div></div>' +
      // 按钮顺序统一：次要/放弃在左，主操作在右（与选牌条、弹窗、结算一致）
      '<div class="bar-btns">' + optionBtns +
      (req.canMute ? '<button class="bar-btn" data-act="resp-mute">本回合不问</button>' : '') +
      '<button class="bar-btn is-danger" data-act="resp-pass">' + (rescue ? '不使用' : '不响应') + '</button>' +
      '<button class="bar-btn is-primary" data-act="resp-confirm"' + (respSel ? '' : ' disabled') + '>' + (rescue ? '使用' : '打出') + '</button></div>';
  }

  function barHandPick(req) {
    const st = handPickState();
    const selected = st ? st.selected : [];
    const min = req.min || 0;
    const max = req.max == null ? (req.cards || []).length : req.max;
    const me = game.players[humanSeat];
    const hasEquip = (req.cards || []).some(function (c) { return !me.hand.some(function (h) { return h.id === c.id; }); });
    const isDiscard = /弃牌阶段|弃置/.test(req.reason || '');
    const ready = selected.length >= min && selected.length <= max;
    const sub = '已选 <b>' + selected.length + '</b> / ' + (max === min ? min : (min + '–' + max)) +
      ' · ' + (selected.length ? '再次点击取消' : (hasEquip ? '点击手牌或装备选择' : '点击下方手牌选择'));
    // 必选时没有「放弃」可点，就不画这个按钮
    const cancel = min > 0 ? '' : '<button class="bar-btn" data-act="pick-cancel">放弃</button>';
    return '<div class="bar-prompt"><div class="bar-icon">' + (isDiscard ? '弃' : '选') + '</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(req.reason || ('请选择 ' + min + ' 张手牌')) + '</div>' +
      '<div class="bar-sub">' + sub + '</div></div></div>' +
      '<div class="bar-btns">' + cancel +
      '<button class="bar-btn is-primary" data-act="pick-confirm"' + (ready ? '' : ' disabled') + '>' + (isDiscard ? '弃牌' : '确认') + '</button></div>';
  }

  // 技能中途选目标：点座位，确认按钮与出牌时同一处
  function barTargets(req) {
    const min = req.min || 0;
    const max = req.max == null ? (req.candidates || []).length : req.max;
    const n = tablePick ? tablePick.selected.length : 0;
    // must：代价已付或效果必须结算，不给放弃
    const cancel = req.must ? '' : '<button class="bar-btn" data-act="target-cancel">放弃</button>';
    return '<div class="bar-prompt"><div class="bar-icon">选</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(req.reason || '选择目标') + '</div>' +
      '<div class="bar-sub">目标 <b>' + n + '</b> / ' + rangeText(min, max) + ' · ' + (n ? '再次点击取消' : '点击牌桌上的角色') + '</div></div></div>' +
      '<div class="bar-btns">' + cancel +
      '<button class="bar-btn is-primary" data-act="target-confirm"' + (n >= Math.max(1, min) && n <= max ? '' : ' disabled') + '>确认</button></div>';
  }

  function isDeclineOption(o) { return o.id === 'no' || o.id === 'cancel'; }
  function barOptions(req) {
    const opts = req.options || [];
    const decline = opts.filter(isDeclineOption);
    const rest = opts.filter(function (o) { return !isDeclineOption(o); });
    const btn = function (o, cls) {
      return '<button class="bar-btn' + cls + '" data-act="option" data-id="' + esc(o.id) + '">' + esc(o.label) + '</button>';
    };
    // 放弃在左、发动在右；没有放弃项的二选一两边同等，不替玩家突出某一个
    return '<div class="bar-prompt"><div class="bar-icon">择</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(req.reason || '请选择') + '</div></div></div>' +
      '<div class="bar-btns">' + decline.map(function (o) { return btn(o, ''); }).join('') +
      rest.map(function (o) { return btn(o, decline.length && rest.length === 1 ? ' is-primary' : ' is-choice'); }).join('') + '</div>';
  }

  function confirmTargets() {
    if (!tablePick) return false;
    const req = tablePick.req;
    const n = tablePick.selected.length;
    if (n < Math.max(1, req.min || 0) || (req.max != null && n > req.max)) return false;
    resolveAnswer(tablePick.selected.slice());
    return true;
  }
  function cancelTargets() {
    if (!tablePick || tablePick.req.must) return false;
    resolveAnswer(null);
    return true;
  }

  function barModalPrompt(req) {
    return '<div class="bar-prompt"><div class="bar-icon">择</div><div class="bar-text">' +
      '<div class="bar-title">' + esc(req.reason || TYPE_TITLE[req.type] || '请操作') + '</div>' +
      '<div class="bar-sub">请在弹出的面板中完成选择</div></div></div>';
  }

  /* ---------- 操作逻辑 ---------- */
  function onActionBarClick(e) {
    const btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'play-end') { resolveAnswer({ kind: 'end' }); return; }
    if (act === 'play-cancel') { cancelPlay(); return; }
    if (act === 'play-confirm') {
      if (!playReady()) { toast('还没有满足出牌条件', true); return; }
      submitPlay();
      return;
    }
    if (act === 'resp-confirm') { submitResponse(); return; }
    if (act === 'resp-pass') { resolveAnswer(null); return; }
    if (act === 'resp-mute') { toast('本回合不再询问，对你使用的锦囊仍会问'); resolveAnswer({ mute: true }); return; }
    if (act === 'pick-confirm') { confirmHandPick(); return; }
    if (act === 'pick-cancel') { cancelHandPick(); return; }
    if (act === 'target-confirm') { confirmTargets(); return; }
    if (act === 'target-cancel') { cancelTargets(); return; }
    if (act === 'option') {
      // 询问刚冒出来时，手指可能正按着同一位置的上一个按钮
      if (Date.now() - requestAt < 250) return;
      resolveAnswer(btn.dataset.id);
      return;
    }
    if (act === 'resp-pick') {
      const req = pending && pending.req;
      if (!req) return;
      const variants = (req.options || []).filter(function (o) { return o.cardId === respCardId; });
      const o = variants[Number(btn.dataset.idx)];
      if (o) { respSel = o; render(game); }
    }
  }

  function handCardById(cid) {
    if (!game || !game.players) return null;
    const me = game.players[humanSeat];
    return me && me.hand ? me.hand.find(function (c) { return c.id === cid; }) : null;
  }
  let handLongPressed = false;
  function onHandPressDown(e) {
    handLongPressed = false;
    if (e.button != null && e.button !== 0) return;
    const el = e.target.closest ? e.target.closest('.hand-card') : null;
    if (!el) return;
    cancelHandPress();
    handPressInfo = { cid: Number(el.dataset.cid), x: e.clientX, y: e.clientY };
    handPressTimer = setTimeout(function () {
      handPressTimer = 0;
      const info = handPressInfo;
      handPressInfo = null;
      if (!info) return;
      const card = handCardById(info.cid);
      if (!card) return;
      const target = document.querySelector('.hand-card[data-cid="' + info.cid + '"]') || el;
      suppressHandClickUntil = Date.now() + 900;
      handLongPressed = true;
      showTip(cardTip(card), target, true);
    }, 550);
  }
  function onHandPressMove(e) {
    if (!handPressInfo) return;
    if (Math.abs(e.clientX - handPressInfo.x) > 8 || Math.abs(e.clientY - handPressInfo.y) > 8) cancelHandPress();
  }
  function cancelHandPress() {
    if (handPressTimer) { clearTimeout(handPressTimer); handPressTimer = 0; }
    handPressInfo = null;
  }
  function onHandPressEnd() {
    // 长按多久都行：从松手起再挡一下随后的 click，避免看完说明误选牌
    if (handLongPressed) { handLongPressed = false; suppressHandClickUntil = Date.now() + 350; }
    cancelHandPress();
  }
  function onHandContextMenu(e) {
    const el = e.target.closest ? e.target.closest('.hand-card') : null;
    if (!el) return;
    e.preventDefault();
    cancelHandPress();
    const card = handCardById(Number(el.dataset.cid));
    if (card) showTip(cardTip(card), el, true);
  }

  function onHandClick(e) {
    if (Date.now() < suppressHandClickUntil) { e.preventDefault(); e.stopPropagation(); return; }
    const cardEl = e.target.closest ? e.target.closest('.hand-card') : null;
    if (!cardEl) return;
    const cid = Number(cardEl.dataset.cid);
    const req = pending && pending.req;
    if (!req) return;
    // 视觉已选中的牌再次点击：无论 action 结构如何都取消
    if (cardEl.classList.contains('is-selected')) {
      if (req.type === 'play') { cancelPlay(); return; }
      if (req.type === 'response') { respSel = null; respCardId = null; render(game); return; }
      if (req.type === 'chooseCards' && handPickMode(req)) {
        const st0 = handPickState();
        if (st0) { const i0 = st0.selected.indexOf(cid); if (i0 >= 0) st0.selected.splice(i0, 1); }
        render(game); return;
      }
    }

    if (req.type === 'chooseCards' && handPickMode(req)) {
      toggleHandPick(cid);
      return;
    }

    if (req.type === 'response') {
      const variants = (req.options || []).filter(function (o) { return o.cardId === cid; });
      if (!variants.length) { toast('这张牌不能用于本次响应'); return; }
      if (variants.length === 1 && respSel && respSel.cardId === cid) {
        respSel = null; respCardId = null;
      } else {
        respSel = variants[0];
        respCardId = cid;
      }
      render(game);
      return;
    }

    if (req.type === 'play') {
      if (sel.action && sel.action.kind === 'skill' && sel.action.needsCards) {
        toggleSkillCard(cid);
        return;
      }
      const tmpls = playTemplatesForCard(req, cid);
      if (!tmpls.length) {
        toast('这张牌现在不能使用');
        return;
      }
      if (sel.action && sel.action.kind === 'card' && (sel.action.subcards || []).indexOf(cid) >= 0) {
        cancelPlay();
        return;
      }
      if (tmpls.length === 1) {
        if (sel.action === tmpls[0]) { cancelPlay(); return; }
        selectPlayAction(tmpls[0]);
        return;
      }
      chooser = { cid: cid, options: tmpls, anchor: cardEl };
      renderChooser();
      return;
    }
  }

  function toggleSkillCard(cid) {
    const t = sel.action;
    if (!t || !t.needsCards) return;
    const idx = sel.cards.indexOf(cid);
    if (idx >= 0) { sel.cards.splice(idx, 1); suppressTipUntil = Date.now() + 700; render(game); return; }
    if (sel.cards.length >= t.needsCards.max) { toast('最多选择 ' + t.needsCards.max + ' 张牌', true); return; }
    if (t.sameSuit && sel.cards.length) {
      const g = game;
      const me = g.players[humanSeat];
      const first = me.hand.find(function (c) { return c.id === sel.cards[0]; });
      const card = me.hand.find(function (c) { return c.id === cid; });
      if (first && card && first.suit !== card.suit) { toast('需要选择相同花色的牌', true); return; }
    }
    sel.cards.push(cid);
    suppressTipUntil = Date.now() + 700;
    render(game);
  }

  function selectPlayAction(t) {
    // 新出牌动作开始：上一手（如借刀）的瞬时指向不能继续叠在新目标线上。
    transientAim = [];
    if (flashAimTimer) { clearTimeout(flashAimTimer); flashAimTimer = 0; }
    sel.action = t;
    sel.cards = (t.kind === 'card' && t.subcards) ? t.subcards.slice() : [];
    sel.targets = [];
    chooser = null;
    closeChooser();
    suppressTipUntil = Date.now() + 700;
    hideTip();
    render(game);
  }

  function cancelPlay() {
    transientAim = [];
    if (flashAimTimer) { clearTimeout(flashAimTimer); flashAimTimer = 0; }
    sel.action = null; sel.cards = []; sel.targets = [];
    chooser = null; closeChooser();
    render(game);
  }

  function playReady() {
    const t = sel.action;
    if (!t) return false;
    const need = t.needsCards;
    if (need) {
      if (sel.cards.length < need.min || sel.cards.length > need.max) return false;
      if (t.sameSuit && sel.cards.length > 1) {
        const me = game.players[humanSeat];
        const suits = sel.cards.map(function (id) {
          const c = me.hand.find(function (x) { return x.id === id; });
          return c ? c.suit : null;
        });
        if (suits.some(function (s) { return s !== suits[0]; })) return false;
      }
    } else if (t.kind === 'card') {
      if (!t.subcards || !t.subcards.length) return false;
      if (sel.cards.length !== t.subcards.length) return false;
    }
    const min = t.minTargets || 0;
    const max = t.maxTargets || 0;
    if (sel.targets.length < min || sel.targets.length > max) return false;
    return true;
  }

  function submitPlay() {
    const t = sel.action;
    if (!t) return;
    let ans;
    if (t.kind === 'card') {
      ans = { kind: 'card', subcards: sel.cards.slice(), as: t.as, skill: t.skill || null, targets: sel.targets.slice() };
    } else {
      ans = { kind: 'skill', skill: t.skill, cards: sel.cards.slice(), targets: sel.targets.slice() };
    }
    // 借刀确认后短暂保留两段指向：人类→持武器者、持武器者→被杀者
    if (t.kind === 'card' && t.as === 'jiedao' && t.secondStage === 'jiedao' && sel.targets.length === 2) {
      const now = Date.now();
      transientAim = transientAim.filter(function (a) { return a.until > now; });
      transientAim.push({ from: humanSeat, to: sel.targets[0], until: now + (Number(global.__AIM_TRANSIENT_MS) || 1500) });
      transientAim.push({ from: sel.targets[0], to: sel.targets[1], until: now + (Number(global.__AIM_TRANSIENT_MS) || 1500) });
      drawAim();
    }
    resolveAnswer(ans);
  }

  function submitResponse() {
    if (!respSel) { toast('请先选择一张牌'); return; }
    resolveAnswer({ cardId: respSel.cardId, as: respSel.as, skill: respSel.skill || null });
  }

  let skillPressTimer = 0;
  let skillPressInfo = null;
  let suppressSkillClickUntil = 0;

  function onSkillClick(e) {
    if (e.target.closest && e.target.closest('[data-more-skills]')) {
      skillsExpanded = !skillsExpanded;
      if (game) render(game);
      return;
    }
    const row = e.target.closest ? e.target.closest('[data-skill]') : null;
    if (!row) return;
    const id = row.dataset.skill;
    const tip = row.getAttribute('data-tip') || skillName(id);
    if (e.target.closest && e.target.closest('[data-info]')) {
      showTip(tip, row, true);
      return;
    }
    // 长按已经展示说明：抑制随后的单击，避免误发动技能
    if (Date.now() < suppressSkillClickUntil) return;
    const req = pending && pending.req;
    const t = req && req.type === 'play' ? (req.actions || []).find(function (a) { return a.kind === 'skill' && (a.skill === id || (id === 'j_jijiang' && a.skill === 'jijiang')); }) : null;
    if (!t) { hideTip(); return; }
    hideTip();
    selectPlayAction(t);
  }

  let skillLongPressed = false;
  function onSkillPressDown(e) {
    skillLongPressed = false;
    if (e.button != null && e.button !== 0) return;
    if (e.target.closest && e.target.closest('[data-info]')) return;
    const row = e.target.closest ? e.target.closest('[data-skill]') : null;
    if (!row) return;
    cancelSkillPress();
    skillPressInfo = { row: row, x: e.clientX, y: e.clientY };
    skillPressTimer = setTimeout(function () {
      skillPressTimer = 0;
      const info = skillPressInfo;
      skillPressInfo = null;
      if (!info) return;
      const tip = info.row.getAttribute('data-tip') || skillName(info.row.dataset.skill);
      suppressSkillClickUntil = Date.now() + 900;
      skillLongPressed = true;
      hideTip();
      showTip(tip, info.row, true);
    }, 550);
  }
  function onSkillPressMove(e) {
    if (!skillPressInfo) return;
    if (Math.abs(e.clientX - skillPressInfo.x) > 8 || Math.abs(e.clientY - skillPressInfo.y) > 8) cancelSkillPress();
  }
  function cancelSkillPress() {
    if (skillPressTimer) { clearTimeout(skillPressTimer); skillPressTimer = 0; }
    skillPressInfo = null;
  }
  function onSkillPressEnd() {
    if (skillLongPressed) { skillLongPressed = false; suppressSkillClickUntil = Date.now() + 350; }
    cancelSkillPress();
  }

  function onEquipClick(e) {
    const slot = e.target.closest ? e.target.closest('[data-slot]') : null;
    if (!slot) return;
    const me = game && game.players[humanSeat];
    const card = me && me.equips && me.equips[slot.dataset.slot];
    const req = pending && pending.req;
    // 技能要求弃 / 给一张牌：装备区的牌与手牌一样点选
    if (card && req && req.type === 'chooseCards' && equipUsable(card, req)) {
      suppressTipUntil = Date.now() + 700;
      hideTip();
      toggleHandPick(card.id);
      return;
    }
    // 制衡等“任意张牌”技能：装备区的牌也可点选
    if (card && sel.action && sel.action.kind === 'skill' && sel.action.anyCards) {
      suppressTipUntil = Date.now() + 700;
      hideTip();
      toggleSkillCard(card.id);
      return;
    }
    // 出牌阶段：装备区的牌可作为转化素材（武圣/奇袭/国色/断粮）
    if (card && req && req.type === 'play') {
      const tmpls = playTemplatesForCard(req, card.id);
      if (tmpls.length) {
        if (sel.action && sel.action.kind === 'card' && (sel.action.subcards || []).indexOf(card.id) >= 0) {
          cancelPlay();
          return;
        }
        if (tmpls.length === 1) {
          if (sel.action === tmpls[0]) { cancelPlay(); return; }
          hideTip();
          selectPlayAction(tmpls[0]);
          return;
        }
        hideTip();
        chooser = { cid: card.id, options: tmpls, anchor: slot };
        renderChooser();
        return;
      }
    }
    // 响应阶段：与手牌响应同一套 respSel/respCardId 逻辑
    if (card && req && req.type === 'response') {
      const variants = (req.options || []).filter(function (o) { return o.cardId === card.id; });
      if (variants.length) {
        suppressTipUntil = Date.now() + 700;
        hideTip();
        if (variants.length === 1 && respSel && respSel.cardId === card.id) {
          respSel = null; respCardId = null;
        } else {
          respSel = variants[0];
          respCardId = card.id;
        }
        render(game);
        return;
      }
    }
    // 丈八蛇矛：点击武器格发动「两张手牌当杀」
    if (card && card.name === 'zhangba' && req && req.type === 'play') {
      const t = (req.actions || []).find(function (a) { return a.kind === 'skill' && a.skill === 'zhangba'; });
      if (t) {
        hideTip();
        selectPlayAction(t);
        return;
      }
    }
    const tip = slot.getAttribute('data-tip') || (card ? cardDef(card.name).name + '：' + cardDef(card.name).desc : '');
    if (tip) showTip(tip, slot, true);
  }

  // 判定区的牌不属于「你的牌」：制衡等 anyCards 技能不提供判定区入口（点击只显示说明）
  function onJudgeClick(e) {
    const chip = e.target.closest ? e.target.closest('.judge-chip') : null;
    if (!chip) return;
    // 制衡等「弃任意张牌」技能正在选牌时，判定区的牌不属于「你的牌」，给出准确原因而不是通用提示
    if (sel.action && sel.action.kind === 'skill' && sel.action.needsCards) {
      hideTip();
      toast('判定区的牌不能被制衡');
      return;
    }
    const tip = chip.getAttribute('data-tip') || '';
    if (tip) showTip(tip, chip);
  }

  function onSeatsClick(e) {
    const eq = e.target.closest ? e.target.closest('.eq-bar') : null;
    if (eq && !sel.action && !tablePick) {
      e.preventDefault();
      e.stopPropagation();
      const tip = eq.getAttribute('data-tip') || '';
      if (tip) showTip(tip, eq, true);
      return;
    }
    const seatEl = e.target.closest ? e.target.closest('.seat') : null;
    if (!seatEl) return;
    onSeatPick(Number(seatEl.dataset.seat));
  }

  function onSeatPick(seat) {
    if (tablePick) {
      const req = tablePick.req;
      const cands = (req.candidates || []).filter(function (s) { return game.players[s] && game.players[s].alive; });
      if (cands.indexOf(seat) < 0) return;
      const i = tablePick.selected.indexOf(seat);
      if (i >= 0) tablePick.selected.splice(i, 1);
      else {
        const max = req.max == null ? cands.length : req.max;
        if (tablePick.selected.length >= max) tablePick.selected.shift();
        tablePick.selected.push(seat);
      }
      render(game);
      return;
    }
    const req = pending && pending.req;
    if (!req || req.type !== 'play') return;
    if (!sel.action) { toast('请先选择一张牌或技能，再点击目标'); return; }
    const t = sel.action;
    if (!actionHasTargets(t)) { toast('这张牌/技能不需要指定目标'); return; }
    const idx = sel.targets.indexOf(seat);
    if (idx >= 0) {
      sel.targets.splice(idx, 1);
      render(game);
      return;
    }
    const cands = targetCandidates();
    if (cands.indexOf(seat) < 0) {
      const info = targetRejectInfo(seat);
      toast(info.text || '无法指定该角色为目标', true);
      hoverSeat = seat;
      drawAim();
      return;
    }
    const max = t.maxTargets || 0;
    if (max <= 0) return;
    if (sel.targets.length >= max) sel.targets.pop();
    sel.targets.push(seat);
    render(game);
  }

  /* ---------- 手牌使用方式选择 ---------- */
  function placeChooser() {
    if (!chooser || !els.chooser) return;
    els.chooser.classList.add('is-floating');
    const anchor = chooser.anchor && chooser.anchor.isConnected ? chooser.anchor : els.hand;
    const r = anchor.getBoundingClientRect();
    const w = els.chooser.offsetWidth;
    const h = els.chooser.offsetHeight;
    const vw = global.innerWidth || document.documentElement.clientWidth;
    const vh = global.innerHeight || document.documentElement.clientHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(vw - w - 8, left));
    let top = r.top - h - 8;
    if (top < 8) top = Math.max(8, Math.min(vh - h - 8, r.bottom + 8));
    els.chooser.style.left = left + 'px';
    els.chooser.style.top = top + 'px';
  }
  function renderChooser() {
    if (!chooser || !els.chooser) return;
    const me = game.players[humanSeat];
    const card = (me.hand || []).find(function (c) { return c.id === chooser.cid; }) ||
      Object.values(me.equips || {}).filter(Boolean).find(function (c) { return c.id === chooser.cid; });
    const head = '<div class="cc-head">' + (card ? esc(cardDef(card.name).name) : '') + ' · 选择使用方式</div>';
    const opts = chooser.options.map(function (t, i) {
      return '<button class="cc-opt" data-cc="' + i + '"><span class="cc-as">' + (t.as ? esc(cardDef(t.as).name) : '技能') + '</span>' +
        esc(t.label || '使用') + '</button>';
    }).join('');
    els.chooser.innerHTML = head + opts;
    els.chooser.classList.add('is-open');
    placeChooser();
  }
  function onChooserClick(e) {
    const btn = e.target.closest ? e.target.closest('[data-cc]') : null;
    if (!btn || !chooser) return;
    const t = chooser.options[Number(btn.dataset.cc)];
    if (t) selectPlayAction(t);
  }
  function closeChooser() {
    chooser = null;
    if (els.chooser) {
      els.chooser.classList.remove('is-open', 'is-floating');
      els.chooser.style.left = '';
      els.chooser.style.top = '';
      els.chooser.innerHTML = '';
    }
  }
  function hideChooser() { closeChooser(); }

  /* ---------- 中央出牌 / 阶段 ---------- */
  // 新打出的牌从使用者那里飞到桌面：自己从手牌区，别人从座位
  function flyPlayedCard(node, seat) {
    const src = seat === humanSeat ? els.hand && els.hand.parentElement : seatEls.get(seat);
    const a = src && src.getBoundingClientRect(), b = node.getBoundingClientRect();
    if (a && a.width && b.width) {
      const k = b.width / (node.offsetWidth || b.width); // 页面有缩放时换回本地像素
      node.style.setProperty('--fly-x', Math.round((a.left + a.width / 2 - b.left - b.width / 2) / k) + 'px');
      node.style.setProperty('--fly-y', Math.round((a.top + a.height / 2 - b.top - b.height / 2) / k) + 'px');
    }
    node.classList.add('is-new');
  }

  function renderCenter(g) {
    const phase = PHASE_CN[g.phase] || '准备';
    if (els.orbitPhase.textContent !== phase) els.orbitPhase.textContent = phase;
    const cur = g.players && g.players[g.currentSeat];
    const sub = cur ? (cur.isHuman ? '你的回合' : displayName(cur)) : '';
    if (els.orbitSub.textContent !== sub) els.orbitSub.textContent = sub;

    const table = g.table || [];
    const sig = table.map(function (c) { return c.id; }).join(',') + '|' + table.length;
    if (sig !== last.tableSig) {
      last.tableSig = sig;
      if (!table.length) {
        els.played.innerHTML = '';
      } else {
        const recentUse = (g.recent || []).slice().reverse().find(function (e) { return e.kind === 'use'; });
        const useSeat = recentUse && recentUse.seat != null ? recentUse.seat : g.currentSeat;
        const before = last.tableCards || [];
        const shown = table.slice(-4);
        els.played.classList.toggle('is-stacked', table.length > 4);
        // 只增删有变化的牌：还在桌上的牌保留原节点，不重播入场
        const kept = new Map();
        Array.prototype.slice.call(els.played.children).forEach(function (n) {
          if (n._card && shown.indexOf(n._card) >= 0) kept.set(n._card, n);
          else els.played.removeChild(n);
        });
        shown.forEach(function (c, i) {
          if (kept.has(c)) return;
          const own = g.tableSeatOf ? g.tableSeatOf(c) : null;
          const srcSeat = own != null ? own : useSeat;
          const srcName = srcSeat != null && g.players[srcSeat] ? displayName(g.players[srcSeat]) : '';
          const def = cardDef(c.name);
          const tag = c.skill ? sourceName(c.skill) : (c.virtual ? '转化' : '');
          const srcLabel = [srcName, tag].filter(Boolean).join(' · ');
          const box = document.createElement('div');
          box.innerHTML = '<div class="played-card' + (def.name.length >= 4 ? ' is-four' : '') + '" data-tip="' + esc(cardTip(c)) + '">' +
            (srcLabel ? '<span class="pc-src">' + esc(srcLabel) + '</span>' : '') +
            cardFaceHTML(c) +
            (!srcName && tag ? '<span class="pc-tag">' + esc(tag) + '</span>' : '') + '</div>';
          const node = box.firstChild;
          node._card = c;
          els.played.insertBefore(node, els.played.children[i] || null);
          // 牌多时被挤出去、又重新露出来的旧牌不算新牌
          if (before.indexOf(c) < 0) flyPlayedCard(node, srcSeat);
        });
        // 出牌音效统一由 recent use 事件驱动（覆盖 AI/装备/锦囊）
      }
      last.tableCards = table.slice();
    }
  }

  /* ---------- 战报 ---------- */
  function audioApi() {
    try { return global.SGS_AUDIO || null; } catch (e) { return null; }
  }

  function setMore(open) {
    moreOpen = !!open;
    // 小屏 HUD 的 action-bar 是 z140，topbar 默认只有 6；菜单打开时整体抬 topbar，
    // 否则「结束出牌」会压在菜单上。
    const gameScreen = document.getElementById('screen-game');
    if (gameScreen) gameScreen.classList.toggle('is-more-open', moreOpen);
    if (els.moreMenu) els.moreMenu.classList.toggle('is-open', moreOpen);
    if (els.btnMore) {
      els.btnMore.classList.toggle('is-on', moreOpen);
      els.btnMore.setAttribute('aria-expanded', moreOpen ? 'true' : 'false');
    }
    if (moreOpen) {
      if (settingsOpen) setSettings(false);
      if (logOpen) setLog(false);
    }
  }

  function closePanels() {
    setSettings(false);
    setLog(false);
    setMore(false);
  }

  // 暂停入口统一走这里：先收起所有浮层，再交给 main.js 的 onPause
  function triggerPause() {
    closePanels();
    if (hooks.onPause) { try { hooks.onPause(); } catch (e) { console.error(e); } }
  }

  function setSettings(open) {
    if (!els.settingsPanel) return;
    settingsOpen = !!open;
    els.settingsPanel.classList.toggle('is-open', settingsOpen);
    if (els.btnSettings) els.btnSettings.classList.toggle('is-on', settingsOpen);
    if (settingsOpen) {
      setMore(false);
      if (logOpen) {
        logOpen = false;
        if (els.logPanel) els.logPanel.classList.remove('is-open');
      }
      syncSettings();
    }
  }

  function syncSettings() {
    if (!els.setBgm) return;
    const A = audioApi();
    let bgm = 35;
    let sfx = 100;
    try {
      if (A && typeof A.bgmVolume === 'number') bgm = Math.round(A.bgmVolume * 100);
      if (A && typeof A.volume === 'number') sfx = Math.round(A.volume * 100);
    } catch (e) { /* ignore */ }
    els.setBgm.value = bgm;
    els.setSfx.value = sfx;
    if (els.setBgmVal) els.setBgmVal.textContent = bgm + '%';
    if (els.setSfxVal) els.setSfxVal.textContent = sfx + '%';
    if (els.setAnim) els.setAnim.checked = !document.body.classList.contains('reduce-motion');
    const pace = (hooks.getPace && hooks.getPace()) || 'normal';
    if (els.setPace) {
      Array.prototype.forEach.call(els.setPace.querySelectorAll('[data-pace]'), function (b) {
        b.classList.toggle('is-on', b.dataset.pace === pace);
      });
    }
  }

  function onBgmVolume(e) {
    const v = Number(e.target.value) || 0;
    if (els.setBgmVal) els.setBgmVal.textContent = v + '%';
    const A = audioApi();
    try { if (A) A.bgmVolume = v / 100; } catch (err) { /* ignore */ }
    saveSettings({ bgm: v });
  }

  function onSfxVolume(e) {
    const v = Number(e.target.value) || 0;
    if (els.setSfxVal) els.setSfxVal.textContent = v + '%';
    const A = audioApi();
    try { if (A) A.volume = v / 100; } catch (err) { /* ignore */ }
    saveSettings({ sfx: v });
  }

  function onAnimToggle(e) {
    document.body.classList.toggle('reduce-motion', !e.target.checked);
    saveSettings({ anim: !!e.target.checked });
  }

  function onPacePick(e) {
    const btn = e.target.closest ? e.target.closest('[data-pace]') : null;
    if (!btn) return;
    const pace = btn.dataset.pace;
    if (hooks.onPaceChange) {
      try { hooks.onPaceChange(pace); } catch (err) { console.error(err); }
    }
    saveSettings({ pace: pace });
    syncSettings();
  }

  function setLog(open) {
    logOpen = !!open;
    if (logOpen) {
      setMore(false);
      settingsOpen = false;
      if (els.settingsPanel) els.settingsPanel.classList.remove('is-open');
      if (els.btnSettings) els.btnSettings.classList.remove('is-on');
    }
    if (els.logPanel) els.logPanel.classList.toggle('is-open', logOpen);
    if (logOpen) {
      if (els.logBody) els.logBody.scrollTop = els.logBody.scrollHeight;
      logNewCount = 0;
      showLogNew(0);
    }
  }

  function logNearBottom() {
    if (!els.logBody) return true;
    return els.logBody.scrollHeight - els.logBody.scrollTop - els.logBody.clientHeight < 42;
  }

  function onLogScroll() {
    if (logNearBottom()) { logNewCount = 0; showLogNew(0); }
  }

  function showLogNew(count) {
    if (!els.logNew) return;
    if (count > 0) {
      els.logNew.hidden = false;
      els.logNew.innerHTML = '↓ 新消息 <b>' + count + '</b>';
    } else {
      els.logNew.hidden = true;
    }
  }

  function renderLog(g) {
    if (!els.logBody) return;
    const logs = g.logs || [];
    let rebuild = false;
    if (last.logLen < 0) rebuild = true;
    else if (logs.length < last.logLen) rebuild = true;
    else if (logs.length === last.logLen && last.logTail && logs[last.logLen - 1] !== last.logTail) rebuild = true;
    if (rebuild) {
      els.logBody.innerHTML = '';
      last.logLen = 0;
      last.logTail = null;
    }
    if (logs.length > last.logLen) {
      const added = logs.length - last.logLen;
      const frag = document.createDocumentFragment();
      for (let i = last.logLen; i < logs.length; i++) {
        const entry = logs[i];
        const div = document.createElement('div');
        div.className = 'log-line t-' + (entry.type || 'info');
        div.innerHTML = '<span class="log-turn">#' + (entry.turn || 0) + '</span>' + esc(entry.text || '');
        frag.appendChild(div);
      }
      els.logBody.appendChild(frag);
      last.logLen = logs.length;
      last.logTail = logs[logs.length - 1] || null;
      while (els.logBody.children.length > 400) els.logBody.removeChild(els.logBody.firstChild);
      if (logOpen) {
        if (logNearBottom()) {
          els.logBody.scrollTop = els.logBody.scrollHeight;
          logNewCount = 0;
          showLogNew(0);
        } else {
          // 用户正在翻历史：保持当前滚动位置，只提示有新消息
          logNewCount += added;
          showLogNew(logNewCount);
        }
      } else {
        logNewCount = 0;
        showLogNew(0);
      }
    }
  }

  /* ============================================================
     选将
     ============================================================ */
  /* ============================================================
     选将（b8g：横版卡 / 顶部身份 / 底部操作栏 / 长按详情 / 换一批）
     ============================================================ */
  // 觉醒/限定技在发动后会获得的新技能（用于详情浮层补充说明）
  const SEL_GAIN_SKILLS = {
    zhiji: ['guanxing'],
    zaoxian: ['jixi'],
    ruoyu: ['jijiang'],
    hunzi: ['yingzi', 'yinghun'],
    j_qinxue: ['gongxin'],
    qianxin: ['jianyan'],
  };

  const SEL_GOAL = {
    lord: '目标：消灭所有反贼与内奸',
    loyalist: '目标：保护主公，消灭反贼与内奸',
    rebel: '目标：击杀主公',
    renegade: '目标：最后只剩自己',
    team0: '目标：击败红队',
    team1: '目标：击败蓝队',
    landlord: '目标：击败两名农民',
    farmer: '目标：击败地主',
  };

  let selectLayoutTimer = 0;
  let detailIdx = -1;
  let swapLock = false;
  let lpTimer = 0;
  let lpPress = null;
  let lpFired = false;

  function teamModeOf(g) {
    return !!(g && (g.teamMode || g.mode === '2v2' || g.mode === '3v3'));
  }

  function selectGoalText(g, me) {
    if (!g || !me) return '';
    if (g.mode === '1v1') return '';
    return SEL_GOAL[me.role] || '';
  }

  function selectRoleText(g, me) {
    if (!g || !me) return '身份：—';
    if (g.mode === '1v1') return '';
    if (g.mode === 'ddz') return (g.roleName ? g.roleName(me.role) : '—');
    if (teamModeOf(g)) return (g.teamName ? g.teamName(me.role) : (g.roleName ? g.roleName(me.role) : '—'));
    return g.roleName ? g.roleName(me.role) : '身份：—';
  }

  function selectRoleClass(g, me) {
    if (!g || !me) return '';
    if (me.role === 'lord' || me.role === 'landlord') return 'lord';
    if (me.role === 'loyalist') return 'loyalist';
    if (me.role === 'rebel') return 'rebel';
    if (me.role === 'renegade') return 'renegade';
    if (me.role === 'team0') return 'team0';
    if (me.role === 'team1') return 'team1';
    if (me.role === 'farmer') return 'farmer';
    return '';
  }

  function isLordRole(g, me) {
    return !!(me && (me.role === 'lord' || (g && g.mode === 'ddz' && me.role === 'landlord')));
  }

  // 官方文案常以「锁定技，…」开头；详情浮层已有类型标签，卡片里去掉前缀避免重复
  function stripSkillTypePrefix(desc) {
    return String(desc || '').replace(/^(锁定技|限定技|觉醒技|主公技|转换技)\s*[，,：:]\s*/, '');
  }

  function skillTypeTags(id) {
    const meta = (typeof SKILLS !== 'undefined' && SKILLS[id]) || {};
    const tags = [];
    if (meta.lord) tags.push({ cls: 'is-lord', text: '主公技' });
    if (meta.awaken) tags.push({ cls: 'is-awaken', text: '觉醒技' });
    if (meta.limited) tags.push({ cls: 'is-limited', text: '限定技' });
    if (meta.locked) tags.push({ cls: 'is-locked', text: '锁定技' });
    if (!tags.length) tags.push({ cls: '', text: '一般技' });
    return tags;
  }

  // 复核10 U1：身份局官方顺序选将期间，人类还没收到 chooseGeneral 请求时停留在选将页。
  // 沿用现有选将页组件（标题/提示/身份/底栏），不新建组件。
  // kind='lord'：主公还在选将；kind='turn'：主公已选完，等待轮到本人选择。
  function renderSelectWaiting(g, kind) {
    const me = g && g.players ? g.players[humanSeat] : null;
    selectIdx = -1;
    dualSel = [];
    selectSig = '';
    closeSelectDetail();
    if (els.selectTitle) els.selectTitle.textContent = kind === 'lord' ? '等待主公选将' : '等待轮到你选将';
    if (els.selectHint) {
      els.selectHint.textContent = kind === 'lord'
        ? '主公正在选将，请稍候…'
        : '主公已选完，即将轮到你选择，请稍候…';
    }
    if (els.selectRole) {
      const roleText = selectRoleText(g, me);
      els.selectRole.textContent = roleText;
      els.selectRole.dataset.role = selectRoleClass(g, me);
      els.selectRole.hidden = !roleText;
    }
    if (els.selectGoal) { els.selectGoal.textContent = ''; els.selectGoal.hidden = true; }
    if (els.selectLord) { els.selectLord.textContent = ''; els.selectLord.hidden = true; }
    if (els.selectReason) { els.selectReason.textContent = ''; els.selectReason.hidden = true; }
    if (els.generalRow && els.generalRow.children.length) els.generalRow.innerHTML = '';
    if (els.selectMore) els.selectMore.hidden = true;
    if (els.selectPicked) els.selectPicked.textContent = '已选：—';
    if (els.selectDualHp) els.selectDualHp.hidden = true;
    if (els.btnGeneralConfirm) { els.btnGeneralConfirm.disabled = true; els.btnGeneralConfirm.textContent = '等待主公'; }
    if (els.btnSwapCandidates) { els.btnSwapCandidates.disabled = true; els.btnSwapCandidates.hidden = true; }
    if (els.btnSwapDual) els.btnSwapDual.hidden = true;
  }

  function renderSelect(g) {
    if (!pending || pending.req.type !== 'chooseGeneral') return;
    const req = pending.req;
    const me = g && g.players ? g.players[humanSeat] : null;
    const duel = !!(g && g.mode === '1v1');
    const dualStep = req.dualStep || '';
    if (els.selectTitle) {
      els.selectTitle.textContent = dualStep === 'main' ? '选择主将' : (dualStep === 'sub' ? '选择副将' : '选择武将');
    }
    if (els.selectHint) {
      els.selectHint.textContent = dualStep === 'main' ? '点击卡片选择主将 · 长按查看完整描述'
        : (dualStep === 'sub' ? '点击卡片选择副将 · 长按查看完整描述' : '点击卡片选择 · 长按查看完整描述');
    }

    if (els.selectRole) {
      const roleText = selectRoleText(g, me);
      els.selectRole.textContent = roleText;
      els.selectRole.dataset.role = selectRoleClass(g, me);
      els.selectRole.hidden = duel || !roleText;
    }
    // 主公已选武将：仅身份局（5p/8p）且自己不是主公时显示，便于据此选将
    const lordGen = g && g.lordGeneral;
    const showLord = !duel && !!(g && (g.mode === '5p' || g.mode === '8p') && me && me.role !== 'lord' && lordGen && lordGen.name);
    if (els.selectGoal) {
      const goal = selectGoalText(g, me);
      els.selectGoal.textContent = goal;
      els.selectGoal.hidden = !goal || showLord;
    }
    if (els.selectLord) {
      els.selectLord.textContent = showLord ? ('主公：' + lordGen.name) : '';
      els.selectLord.hidden = !showLord;
    }
    if (els.selectReason) {
      const reason = req.reason || '';
      const meaningful = reason && reason !== '请选择武将';
      els.selectReason.textContent = meaningful ? reason : '';
      els.selectReason.hidden = !meaningful;
    }

    const sig = dualStep + '|' + (req.candidates || []).map(function (x) { return x.id; }).join(',');
    if (sig !== selectSig) {
      selectSig = sig;
      selectIdx = -1;
      dualSel = [];
      renderGeneralCards(req, me);
    }
    updateSelectUI();
    // 首帧时 #screen-select 可能还没 is-active，clientHeight 不稳；
    // 切屏后下一帧与 80ms 各补算一次，保证 --card-h / --desc-lines 与实际可用高度一致。
    layoutSelectCards();
    if (global.requestAnimationFrame) global.requestAnimationFrame(function () { layoutSelectCards(); });
    if (selectLayoutTimer) clearTimeout(selectLayoutTimer);
    selectLayoutTimer = setTimeout(function () { selectLayoutTimer = 0; layoutSelectCards(); }, 80);
  }

  function generalCardHTML(gen, i, g, me) {
    const lord = isLordRole(g, me);
    const totalHp = gen.hp + (lord ? 1 : 0);
    const skills = gen.skills || [];
    const descHTML = skills.map(function (id) {
      const desc = stripSkillTypePrefix(skillDesc(id) || '');
      return '<span class="sk"><b>' + esc(skillName(id)) + '</b>' + (desc ? ' ' + esc(desc) : '') + '</span>';
    }).join('');
    const titleParts = [gen.title || '', packNameOf(gen.pack)].filter(Boolean);
    return '<button class="gcard general-card" data-index="' + i + '" style="--k:' + kingdomColor(gen.kingdom) + '" aria-pressed="false">' +
      '<span class="gc-art">' +
      '<img src="' + bigImg(gen.id) + '" alt="" onerror="this.onerror=null;this.src=\'' + seatImg(gen.id) + '\'">' +
      '<span class="gc-k">' + esc(gen.kingdom) + '</span>' +
      '</span>' +
      '<span class="gc-main">' +
      '<span class="gc-head">' +
      '<b class="gc-name">' + esc(labelOfGeneral(gen)) + '</b>' +
      '<em class="gc-gender">' + (gen.gender === 'female' ? '♀' : '♂') + '</em>' +
      '<span class="gc-hp">♥ <b>' + totalHp + '</b>/' + totalHp + '</span>' +
      '</span>' +
      '<span class="gc-title">' + esc(titleParts.join(' · ')) + '</span>' +
      '<span class="gc-skills">' + descHTML + '</span>' +
      // V4：角标 / 禁用原因占卡内独立底行，绝不覆盖技能描述；行高计入 --desc-lines 的可用高度
      '<span class="gc-tags"><span class="gc-picked-mark">已选择</span><span class="gc-disabled-reason" hidden></span></span>' +
      '</span>' +
      '</button>';
  }

  function renderGeneralCards(req, me) {
    const g = game;
    els.generalRow.innerHTML = (req.candidates || []).map(function (gen, i) {
      return generalCardHTML(gen, i, g, me);
    }).join('');
    layoutSelectCards();
  }

  /* 卡片高度按可用高度均分（最低 110），并据此推算描述行数 */
  function layoutSelectCards() {
    const scroll = els.selectScroll;
    const grid = els.generalRow;
    if (!scroll || !grid) return;
    const n = grid.children.length;
    if (!n) return;
    const cs = global.getComputedStyle ? global.getComputedStyle(grid) : null;
    let cols = 2;
    if (cs) {
      const tpl = cs.gridTemplateColumns || '';
      const parts = tpl.split(' ').filter(function (x) { return x && x !== 'none'; });
      if (parts.length) cols = parts.length;
    }
    const availH = Math.max(120, scroll.clientHeight - 2);
    const rows = Math.ceil(n / Math.max(1, cols));
    const gap = 8;
    let cardH = Math.floor((availH - gap * (rows - 1)) / rows);
    cardH = Math.max(110, Math.min(cardH, 250));
    grid.style.setProperty('--card-h', cardH + 'px');
    // 卡片高度统一由 --card-h 控制（style.css 旧选将规则已清理，不再需要内联 !important）
    // 用首张卡实测「头部 + 称号 + 内边距」占高，再推行数；
    // 不同视口字体/行高会变，固定常数会算多一行导致末行被横向切断。
    const first = grid.children[0];
    let lines = 3;
    if (first) {
      const main = first.querySelector('.gc-main');
      const head = first.querySelector('.gc-head');
      const title = first.querySelector('.gc-title');
      const sk = first.querySelector('.gc-skills');
      const mcs = main ? global.getComputedStyle(main) : null;
      const padT = mcs ? parseFloat(mcs.paddingTop) || 0 : 6;
      const padB = mcs ? parseFloat(mcs.paddingBottom) || 0 : 7;
      const headH = head ? head.offsetHeight : 18;
      const titleH = title ? title.offsetHeight : 15;
      const tags = first.querySelector('.gc-tags');
      const tagsH = tags ? tags.offsetHeight + 2 : 0;
      const lh = sk ? (parseFloat(global.getComputedStyle(sk).lineHeight) || 16.08) : 16.08;
      const avail = cardH - padT - padB - headH - titleH - tagsH - 4;
      lines = Math.max(1, Math.floor(avail / lh));
    }
    grid.style.setProperty('--desc-lines', String(Math.min(lines, 9)));
    // 1.5：内容不足一屏时卡片区垂直居中，避免两行卡片下方空出一大片
    const contentH = rows * cardH + gap * Math.max(0, rows - 1);
    grid.classList.toggle('is-fill', contentH <= scroll.clientHeight - 4);
    updateSelectMore();
  }

  function updateSelectMore() {
    const scroll = els.selectScroll;
    const grid = els.generalRow;
    if (!scroll || !grid || !els.selectMore) return;
    // F2/UI-01（复核12）：N 只数「当前滚动位置下完全看不见、还在下方（或右侧）没出现」的候选，
    // 已经滚过去的卡不算，所以「滚到底」必然 N=0、提示消失；部分露出也不算。
    // 平板 6 列横向溢出时同样按右侧未出现的卡计数。
    const sr = scroll.getBoundingClientRect();
    const cards = Array.prototype.slice.call(grid.children);
    let invisible = 0;
    cards.forEach(function (card) {
      const r = card.getBoundingClientRect();
      if (!(r.width > 1 && r.height > 1)) return; // 不参与布局的卡（display:none 等）
      const below = r.top >= sr.bottom - 1;
      const right = r.left >= sr.right - 1;
      if (below || right) invisible++;
    });
    // 全部可见（N=0）时隐藏；这同时覆盖「滚到底」与「一屏放得下」。
    els.selectMore.hidden = invisible <= 0;
    if (els.selectMoreN) els.selectMoreN.textContent = String(invisible);
  }

  function clearLongPress() {
    if (lpTimer) { clearTimeout(lpTimer); lpTimer = 0; }
    lpPress = null;
    if (els.generalRow) {
      Array.prototype.forEach.call(els.generalRow.children, function (el) { el.classList.remove('is-pressing'); });
    }
  }

  function onGeneralPointerDown(e) {
    if (!e || e.button > 0) return;
    const card = e.target.closest ? e.target.closest('.gcard') : null;
    if (!card || !pending || pending.req.type !== 'chooseGeneral') return;
    clearLongPress();
    lpFired = false;
    lpPress = { x: e.clientX, y: e.clientY, idx: Number(card.dataset.index) };
    card.classList.add('is-pressing');
    lpTimer = setTimeout(function () {
      lpTimer = 0;
      if (!lpPress) return;
      lpFired = true;
      const idx = lpPress.idx;
      clearLongPress();
      openSelectDetail(idx);
    }, 450);
  }

  function onGeneralPointerMove(e) {
    if (!lpPress) return;
    const dx = e.clientX - lpPress.x;
    const dy = e.clientY - lpPress.y;
    if (Math.sqrt(dx * dx + dy * dy) > 10) clearLongPress();
  }

  function onGeneralClick(e) {
    if (lpFired) { lpFired = false; return; }
    const card = e.target.closest ? e.target.closest('.gcard') : null;
    if (!card || !pending || pending.req.type !== 'chooseGeneral') return;
    toggleGeneral(Number(card.dataset.index), card);
  }

  // 点卡片与详情里的「选择此武将」共用：同一人物 / 禁配 / 神将检查只有这一份
  function toggleGeneral(idx, card) {
    const req = pending.req;
    if (req.dualStep) {
      // 主公两步选将：每一步只选一名，已选再点取消
      if (card.classList.contains('is-dual-disabled')) {
        toast(card.dataset.banReason || '该武将不可选', true);
        return;
      }
      const picked = dualSel.indexOf(idx);
      if (picked >= 0) { dualSel = []; selectIdx = -1; updateSelectUI(); return; }
      dualSel = [idx];
      selectIdx = idx;
      updateSelectUI();
      return;
    }
    if (req.dual) {
      const cands = req.candidates || [];
      const picked = dualSel.indexOf(idx);
      if (picked >= 0) { dualSel.splice(picked, 1); selectIdx = dualSel.length ? dualSel[0] : -1; updateSelectUI(); return; }
      if (dualSel.length >= 2) { toast('最多选择两名武将', true); return; }
      const a = dualSel.length ? cands[dualSel[0]] : null;
      const b = cands[idx];
      const chooser = req.player || (game && game.players ? game.players[humanSeat] : null);
      if (game && game.personTakenByOther && game.personTakenByOther(b, chooser)) {
        toast('同一人物本局只能出现一次', true);
        return;
      }
      if (!a && b && b.pack === '神') { toast('双将中神将只能做副将', true); return; }
      if (a && (game.dualForbidden(a, b) || (a.name || '').replace(/^[界神SP谋]/, '') === (b.name || '').replace(/^[界神SP谋]/, ''))) { toast('这两名武将不能组成双将', true); return; }
      dualSel.push(idx);
      selectIdx = dualSel[0];
      updateSelectUI();
      return;
    }
    selectIdx = idx;
    updateSelectUI();
  }

  function updateSelectUI() {
    if (!els.generalRow) return;
    const req = pending && pending.req;
    const dual = !!(req && req.dual);
    const dualStep = req && req.dualStep ? req.dualStep : '';
    const subStep = dualStep === 'sub';
    const cands = (req && req.candidates) || [];
    const first = dual && !dualStep && dualSel.length ? cands[dualSel[0]] : null;
    Array.prototype.forEach.call(els.generalRow.children, function (el) {
      const i = Number(el.dataset.index);
      const on = dual ? dualSel.indexOf(i) >= 0 : i === selectIdx;
      const isMainMark = !!dual && !!dualSel.length && dualSel[0] === i && !subStep;
      const isSubMark = !!dual && ((subStep && dualSel[0] === i) || (!dualStep && dualSel[1] === i));
      el.classList.toggle('is-picked', on);
      el.classList.toggle('is-dual-main', isMainMark);
      el.classList.toggle('is-dual-sub', isSubMark);
      const g = cands[i];
      let disabled = false, banReason = '';
      if (dual && !on && g) {
        const chooser = req.player || (game && game.players ? game.players[humanSeat] : null);
        const samePerson = !!(first && game.dualBaseName && game.dualBaseName(first) === game.dualBaseName(g));
        const taken = !!(game.personTakenByOther && game.personTakenByOther(g, chooser));
        if (samePerson || taken) {
          disabled = true; banReason = '同一人物';
        } else if (!dualStep && !first && g.pack === '神') {
          // 神将只能做副将：未选主将前置灰并注明原因
          disabled = true; banReason = '神将只能做副将';
        } else if (first && game.dualForbidden && game.dualForbidden(first, g)) {
          disabled = true; banReason = '与' + labelOfGeneral(first) + '禁配';
        }
      }
      el.classList.toggle('is-dual-disabled', disabled);
      el.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.title = banReason || '';
      el.setAttribute('data-ban-reason', banReason || '');
      const reasonEl = el.querySelector('.gc-disabled-reason');
      if (reasonEl) {
        reasonEl.hidden = !banReason;
        if (banReason) reasonEl.textContent = banReason;
      }
      const mark = el.querySelector('.gc-picked-mark');
      if (mark) mark.textContent = isMainMark ? '主将' : (isSubMark ? '副将' : '已选择');
    });
    if (els.btnGeneralConfirm) {
      els.btnGeneralConfirm.disabled = dualStep ? (selectIdx < 0 || swapLock) : (dual ? dualSel.length !== 2 : (selectIdx < 0 || swapLock));
      els.btnGeneralConfirm.textContent = dualStep === 'main' ? '确定主将' : (dualStep === 'sub' ? '确定副将' : '确定出战');
    }
    if (els.selectPicked) {
      if (dualStep) {
        const g = cands[selectIdx];
        els.selectPicked.innerHTML = g
          ? ('已选：<b>' + esc(labelOfGeneral(g)) + '</b>（' + (subStep ? '副将' : '主将') + '）')
          : '已选：—';
      } else if (dual) {
        const names = dualSel.map((i) => cands[i]).filter(Boolean).map((x) => esc(labelOfGeneral(x)));
        // 底栏固定一行：双将用「已选：刘备（主） / 关羽（副）」紧凑写法，名字过长时整体省略而不是换行
        els.selectPicked.innerHTML = names.length
          ? ('已选：<b>' + names[0] + '</b>（主）' + (names[1] ? ' / <b>' + names[1] + '</b>（副）' : ''))
          : '已选：—';
      } else {
        const g = cands[selectIdx];
        els.selectPicked.innerHTML = g ? '已选：<b>' + esc(labelOfGeneral(g)) + '</b>' : '已选：—';
      }
    }
    if (els.btnSwapDual) els.btnSwapDual.hidden = !(dual && !dualStep && dualSel.length === 2);
    if (els.selectDualHp) {
      if (dual && !dualStep && dualSel.length === 2) {
        els.selectDualHp.hidden = false;
        const a = cands[dualSel[0]], b = cands[dualSel[1]];
        let hp;
        const isLord = game.players && game.players[humanSeat] && game.players[humanSeat].role === 'lord';
        if (game.mode === '5p' || game.mode === '8p') hp = Math.max(1, a.hp + b.hp - 3) + (isLord ? 1 : 0);
        else hp = (a.hp <= 3 && b.hp <= 3) ? 3 : 4;
        // 底栏空间有限：只显示结论，完整公式放 title / 详情里
        els.selectDualHp.textContent = '体力预览 ' + hp;
        els.selectDualHp.title = '体力 ' + hp + '（' + a.hp + '+' + b.hp + (game.mode === '5p' || game.mode === '8p' ? '−3' : '') + (isLord ? '+1' : '') + '）';
      } else { els.selectDualHp.hidden = true; }
    }
    if (els.btnSwapCandidates) els.btnSwapCandidates.hidden = subStep;
    refreshSwapButton();
  }

  function refreshSwapButton() {
    const btn = els.btnSwapCandidates;
    if (!btn) return;
    const me = game && game.players ? game.players[humanSeat] : null;
    const hasApi = !!(game && typeof game.canSwapCandidates === 'function' && typeof game.swapCandidates === 'function');
    let ok = hasApi && !!me && !!pending && pending.req.type === 'chooseGeneral';
    let reason = '';
    if (hasApi && me) {
      try {
        const info = game.canSwapCandidates(me);
        if (info && typeof info.ok === 'boolean') { ok = ok && info.ok; reason = info.reason || ''; }
      } catch (err) { ok = false; }
    }
    btn.disabled = !ok || swapLock;
    btn.title = ok ? '换一批候选武将（不限次数）' : (reason || '没有更多可换的武将');
    btn.textContent = (!ok && reason === '没有更多可换的武将') ? '无可换武将' : '换一批';
  }

  function onSwapCandidates() {
    if (swapLock) return;
    if (!pending || pending.req.type !== 'chooseGeneral') return;
    const me = game && game.players ? game.players[humanSeat] : null;
    if (!me || !game || typeof game.swapCandidates !== 'function') {
      if (typeof toast === 'function') toast('当前版本不支持换一批');
      return;
    }
    if (typeof game.canSwapCandidates === 'function') {
      const info = game.canSwapCandidates(me);
      if (!info || !info.ok) {
        refreshSwapButton();
        if (typeof toast === 'function') toast((info && info.reason) || '没有更多可换的武将');
        return;
      }
    }
    swapLock = true;
    refreshSwapButton();
    let res = null;
    try { res = game.swapCandidates(me); } catch (err) { res = null; }
    if (!res || !res.ok) {
      swapLock = false;
      refreshSwapButton();
      if (typeof toast === 'function') toast((res && res.reason) || '换一批失败');
      return;
    }
    pending.req.candidates = res.candidates || (me.candidates || []);
    selectIdx = -1;
    selectSig = '';           // 强制重渲染
    renderSelect(game);
    if (els.generalRow) {
      els.generalRow.classList.remove('is-swapping');
      void els.generalRow.offsetWidth;
      els.generalRow.classList.add('is-swapping');
    }
    setTimeout(function () {
      if (els.generalRow) els.generalRow.classList.remove('is-swapping');
      swapLock = false;
      updateSelectUI();
    }, 480);
  }

  function closeSelectDetail() {
    detailIdx = -1;
    if (els.selectDetailRoot) els.selectDetailRoot.innerHTML = '';
    return true;
  }

  function openSelectDetail(idx) {
    const req = pending && pending.req;
    if (!req || req.type !== 'chooseGeneral') return;
    const gen = (req.candidates || [])[idx];
    if (!gen || !els.selectDetailRoot) return;
    const g = game;
    const me = g && g.players ? g.players[humanSeat] : null;
    const lord = isLordRole(g, me);
    const totalHp = gen.hp + (lord ? 1 : 0);
    const skills = (gen.skills || []).map(function (id) {
      const meta = (typeof SKILLS !== 'undefined' && SKILLS[id]) || {};
      const disabled = !!meta.lord && !lord;
      const tags = skillTypeTags(id).map(function (t) {
        return '<span class="sd-tag ' + t.cls + '">' + t.text + '</span>';
      }).join('');
      let extra = '';
      if (meta.lord) {
        extra += '<div class="sd-note">仅在你为主公时生效' + (lord ? '' : '（当前身份不是主公，该技能不生效）') + '</div>';
      }
      const gainIds = SEL_GAIN_SKILLS[id] || [];
      if (gainIds.length) {
        extra += gainIds.map(function (gid) {
          const gname = skillName(gid);
          const gdesc = skillDesc(gid) || '暂无描述';
          return '<div class="sd-gain"><b>发动后获得【' + esc(gname) + '】</b>：' + esc(gdesc) + '</div>';
        }).join('');
      }
      return '<div class="sd-skill' + (disabled ? ' is-disabled' : '') + '">' +
        '<div class="sd-skill-head"><span class="sd-skill-name">' + esc(skillName(id)) + '</span>' + tags + '</div>' +
        '<div class="sd-skill-desc">' + esc(stripSkillTypePrefix(skillDesc(id)) || '暂无描述') + '</div>' +
        extra + '</div>';
    }).join('');
    const metaParts = [
      '势力 <b>' + esc(gen.kingdom || '—') + '</b>',
      '性别 <b>' + (gen.gender === 'female' ? '女' : '男') + '</b>',
      '体力 <b>' + totalHp + '</b>',
      '武将包 <b>' + esc(packNameOf(gen.pack) || '—') + '</b>',
    ];
    els.selectDetailRoot.innerHTML = '<div class="sel-detail-mask" data-sd-mask>' +
      '<div class="sel-detail' + (skills.length > 2 ? ' is-tall' : '') + '" role="dialog" aria-modal="true" aria-label="武将详情">' +
      '<div class="sd-head">' +
      '<span class="sd-k" style="--k:' + kingdomColor(gen.kingdom) + '">' + esc(gen.kingdom) + '</span>' +
      '<span class="sd-name">' + esc(labelOfGeneral(gen)) + '</span>' +
      '<span class="sd-gender">' + (gen.gender === 'female' ? '♀' : '♂') + '</span>' +
      '<button class="sd-close" data-sd-close aria-label="关闭">×</button>' +
      '</div>' +
      '<div class="sd-body">' +
      '<div class="sd-meta">' + metaParts.join('<span>·</span>') + '</div>' +
      (gen.title ? '<div class="sd-meta" style="border:0;padding-top:6px">称号 <b>' + esc(gen.title) + '</b></div>' : '') +
      (skills || '<div class="sd-skill-desc">暂无技能</div>') +
      '</div>' +
      '<div class="sd-foot">' +
      '<button class="btn btn-outline" data-sd-close>关闭</button>' +
      '<button class="btn btn-primary sd-pick" data-sd-pick="' + idx + '">选择此武将</button>' +
      '</div></div></div>';
    detailIdx = idx;
  }

  function onSelectDetailClick(e) {
    const root = els.selectDetailRoot;
    if (!root || !root.firstChild) return;
    const t = e.target;
    if (t.closest && t.closest('[data-sd-close]')) { e.preventDefault(); closeSelectDetail(); return; }
    const pick = t.closest ? t.closest('[data-sd-pick]') : null;
    if (pick) {
      e.preventDefault();
      const idx = Number(pick.dataset.sdPick);
      closeSelectDetail();
      if (!pending || pending.req.type !== 'chooseGeneral') return;
      const picked = pending.req.dual ? dualSel.indexOf(idx) >= 0 : selectIdx === idx;
      const card = els.generalRow.querySelector('.gcard[data-index="' + idx + '"]');
      if (!picked && card) toggleGeneral(idx, card); // 已选中的不反向取消
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-sd-mask')) { closeSelectDetail(); }
  }

  function onGeneralConfirm() {
    if (!pending || pending.req.type !== 'chooseGeneral' || selectIdx < 0) return;
    const req = pending.req;
    closeSelectDetail();
    if (req.dualStep) {
      resolveAnswer({ index: selectIdx });
      return;
    }
    if (req.dual) {
      if (dualSel.length !== 2) return;
      resolveAnswer({ index: dualSel[0], index2: dualSel[1] });
      return;
    }
    resolveAnswer({ index: selectIdx });
  }

  function onSwapDual() {
    if (!pending || pending.req.type !== 'chooseGeneral' || dualSel.length !== 2) return;
    const req = pending.req;
    const cands = req.candidates || [];
    const nextMain = cands[dualSel[1]];
    if (nextMain && nextMain.pack === '神') { toast('神将只能做副将，不能交换为主将', true); return; }
    dualSel = [dualSel[1], dualSel[0]];
    selectIdx = dualSel[0];
    updateSelectUI();
  }

  /* ============================================================
     弹窗：十类请求
     ============================================================ */
  function resetModalState(req) {
    m = {
      cards: [], choice: null, pick: null, hiddenPick: null,
      top: (req.type === 'arrange' ? (req.cards || []).slice() : []),
      bottom: [],
      assign: {}, activeCard: (req.type === 'distribute' && req.cards && req.cards[0]) ? req.cards[0].id : null,
    };
  }

  function renderModal(g) {
    if (confirmOpen) return;
    if (!els.modalRoot) return;
    const req = pending && pending.req;
    if (!needsModal(req)) {
      if (els.modalRoot.innerHTML !== '') els.modalRoot.innerHTML = '';
      els.modalRoot._lastHTML = '';
      modalReq = null;
      return;
    }
    if (modalReq !== req) { modalReq = req; resetModalState(req); last.modalHTML = ''; }
    if (!m) resetModalState(req);
    const html = modalHTML(req);
    if (html !== last.modalHTML || els.modalRoot.innerHTML !== html) {
      last.modalHTML = html;
      els.modalRoot.innerHTML = html;
      els.modalRoot._lastHTML = html;
    }
    layoutPickZone();
  }

  // 取牌弹窗手牌行分档（任务 4.1）：按可用宽度算，每张至少露出 24px×--ui-scale。
  // 平铺 → 单行叠放 → 两行叠放（牌背缩小一档）→ 两行横向滚动（两端渐隐 + 共 N 张）。
  function pickZoneScale() {
    const v = parseFloat(global.getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'));
    return (v > 0 && isFinite(v)) ? v : 1;
  }

  function layoutPickZone() {
    const wrap = document.querySelector('#modal-root .pz-wrap');
    const hand = wrap && wrap.querySelector('.pz-hand');
    const track = hand && hand.querySelector('.pz-track');
    if (!track) return;
    const cards = Array.prototype.slice.call(track.querySelectorAll('.hidden-card'));
    if (!cards.length) return;
    const zone = wrap.querySelector('.pz-zone');
    const sep = wrap.querySelector('.pz-sep');
    const scale = pickZoneScale();
    const S = Math.max(1, Math.min(1.6, scale)); // 平板按 --ui-scale 放大牌背
    const MIN = 24 * scale;
    const NEED = Math.ceil(MIN); // 露出宽度按整数像素校验，避免四舍五入后差 1px
    const GAP = 8;
    const n = cards.length;
    const sideCount = zone ? zone.children.length : 0;
    const sepW = sep ? ((sep.offsetWidth || 1) + 14) : 0;
    const capW = Math.min(780, global.innerWidth * 0.94) - 40;
    const W1 = Math.round(64 * S), H1 = Math.round(90 * S);
    const W2 = Math.round(42 * S), H2 = Math.round(60 * S);
    // 装备/判定牌面与牌背同尺寸：尺寸变量放在整行容器上，两侧一起变，
    // 这样可用宽度可以按目标尺寸直接算出，不会因为先量旧尺寸反复抖动。
    function sideW(w) { return sideCount ? sideCount * w + (sideCount - 1) * GAP + sepW + 14 : 0; }
    function availFor(w) { return Math.max(150, capW - sideW(w)); }

    function apply(w, h, perRow, step, scroll) {
      const rows = Math.ceil(n / perRow);
      const rowGap = 6;
      wrap.style.setProperty('--pz-w', w + 'px');
      wrap.style.setProperty('--pz-h', h + 'px');
      track.style.width = Math.round(step * (perRow - 1) + w) + 'px';
      track.style.height = Math.round(rows * h + (rows - 1) * rowGap) + 'px';
      cards.forEach(function (c, i) {
        const row = Math.floor(i / perRow);
        const col = i % perRow;
        c.style.left = Math.round(col * step) + 'px';
        c.style.top = Math.round(row * (h + rowGap)) + 'px';
        c.style.zIndex = String(10 + i);
      });
      hand.classList.toggle('is-two-row', rows > 1);
      hand.classList.toggle('is-tight', n > 1 && step < w + 0.5);
      hand.classList.toggle('is-overlap', n > 1 && step < w + 0.5);
      hand.classList.toggle('is-scroll', !!scroll);
      updatePickZoneCount(n, scroll ? n : 0);
    }

    // 1) 平铺
    if (n * W1 + (n - 1) * GAP <= availFor(W1)) { apply(W1, H1, n, W1 + GAP, false); return; }
    // 2) 单行叠放（每张至少露出 MIN）
    if (n > 1) {
      const step = Math.floor((availFor(W1) - W1) / (n - 1));
      if (step >= NEED) { apply(W1, H1, n, step, false); return; }
    }
    // 3) 两行叠放，牌背缩小一档
    const perRow = Math.ceil(n / 2);
    if (perRow > 1) {
      const step = Math.floor((availFor(W2) - W2) / (perRow - 1));
      if (step >= NEED) { apply(W2, H2, perRow, step, false); return; }
    }
    // 4) 两行仍放不下：横向滚动，两端渐隐，显示总张数
    apply(W2, H2, perRow, NEED, true);
  }

  function updatePickZoneCount(total, scrollTotal) {
    const wrap = document.querySelector('#modal-root .pz-wrap');
    if (!wrap) return;
    const el = wrap.querySelector('.pz-count');
    if (!el) return;
    const on = scrollTotal > 0;
    el.textContent = on ? '共 ' + scrollTotal + ' 张，可横向滑动' : '';
    el.hidden = !on;
  }

  function modalFrame(req, title, body, foot, opts) {
    opts = opts || {};
    const refresh = !!last.modalHTML;
    return '<div class="modal-mask' + (refresh ? ' is-refresh' : '') + '"><div class="modal' + (opts.wide ? ' is-wide' : '') + (opts.pickzone ? ' is-pickzone' : '') + '">' +
      '<div class="modal-head"><span class="modal-title">' + esc(title) + '</span>' +
      (opts.count ? '<span class="modal-count">' + opts.count + '</span>' : '') + '</div>' +
      '<div class="modal-reason">' + esc(req.reason || '') + '</div>' +
      '<div class="modal-body">' + body + '</div>' +
      '<div class="modal-foot">' + foot + '</div>' +
      '</div></div>';
  }

  function modalHTML(req) {
    switch (req.type) {
      case 'chooseCards': return modalChooseCards(req);
      case 'chooseOption': return modalChooseOption(req);
      case 'chooseCardFrom': return modalChooseCardFrom(req);
      case 'arrange': return modalArrange(req);
      case 'pickFrom': return modalPickFrom(req);
      case 'chooseHiddenCard': return modalChooseHiddenCard(req);
      case 'distribute': return modalDistribute(req);
      default: return modalFrame(req, TYPE_TITLE[req.type] || '请操作', '<div class="judge-empty">等待处理…</div>', '');
    }
  }

  function pickCardHTML(c, picked, off) {
    const def = cardDef(c.name);
    const s = suitOf(c);
    return '<button class="pick-card' + (picked ? ' is-picked' : '') + (off ? ' is-off' : '') + '"' + (off ? ' aria-disabled="true"' : ' data-m="card"') + ' data-cid="' + c.id + '" data-tip="' + esc(cardTip(c)) + '">' +
      cardImgTag(c) +
      (s ? '<span class="pc-suit" style="color:' + suitColor(c) + '">' + s.cn + '</span>' : '') +
      '<span class="pc-rank">' + esc(rankCn(c.rank)) + '</span>' +
      '<span class="pc-name">' + esc(def.name) + '</span></button>';
  }

  function modalChooseCards(req) {
    const cards = req.cards || [];
    const min = req.min || 0;
    const max = req.max == null ? cards.length : req.max;
    const n = m.cards.length;
    // view：观看的全部牌（攻心看整手牌），不在 cards 里的只能看、不能选
    const shown = req.view || cards;
    const body = shown.length
      ? '<div class="cards-grid">' + shown.map(function (c) { return pickCardHTML(c, m.cards.indexOf(c.id) >= 0, !cards.some(function (x) { return x.id === c.id; })); }).join('') + '</div>'
      : '<div class="judge-empty">没有可选的牌</div>';
    if (req.view && !cards.length) {
      return modalFrame(req, '观看手牌', body, '<span class="modal-hint">没有可以选择的牌</span>' +
        '<button class="btn btn-primary" data-m="cancel">看完了</button>');
    }
    const canConfirm = n >= min && n <= max;
    const foot = '<span class="modal-hint">' + (req.from === 'hand' ? '仅手牌' : '可选牌') + ' · 需要 ' + min + (max !== min ? '–' + max : '') + ' 张</span>' +
      '<button class="btn btn-ghost" data-m="cancel"' + (min > 0 ? ' disabled' : '') + '>' + (min > 0 ? '请选择' : '放弃') + '</button>' +
      '<button class="btn btn-primary" data-m="confirm"' + (canConfirm ? '' : ' disabled') + '>确认</button>';
    return modalFrame(req, '选择牌', body, foot, { count: '已选 <b>' + n + '</b> / ' + max });
  }

  function modalChooseOption(req) {
    const options = req.options || [];
    let body = '';
    if (/手气卡/.test(req.reason || '') && game && game.players && game.players[humanSeat]) {
      const hand = game.players[humanSeat].hand || [];
      body += '<div class="mul-preview">' + hand.map(function (c) {
        return '<span class="mul-card" data-tip="' + esc(cardTip(c)) + '">' + cardImgTag(c) +
          '<i class="mul-name">' + esc(cardDef(c.name).name) + '</i></span>';
      }).join('') + '</div>';
    }
    // 复核13 K9：左慈【化身】可达 8 张以上，选项多时改两列，避免单列把弹窗撑到必须滚动
    const optMany = options.length > 6;
    body += '<div class="option-grid' + (optMany ? ' is-many' : '') + '">' + options.map(function (o) {
      return '<button class="option-btn" data-m="option" data-id="' + esc(o.id) + '">' + esc(o.label) + '</button>';
    }).join('') + '</div>';
    const reasonText = String(req.reason || '');
    const title = /抢地主/.test(reasonText) ? '抢地主' : (/叫地主/.test(reasonText) ? '叫地主' : '请选择');
    return modalFrame(req, title, body, '<span class="modal-hint">选择后立即生效</span>');
  }

  // 取牌弹窗（任务 3）：手牌牌背 + 装备/判定牌面放在同一个弹窗，选中后确认，共 2 次点击。
  // 沿用现有 .modal 外框、.hidden-card 牌背、.zone-icon.is-card 卡图，不新建组件。
  function modalChooseCardFrom(req) {
    const target = req.target;
    const choices = req.choices || [];
    const handCh = choices.find(function (c) { return c.zone === 'hand'; });
    const sideCh = choices.filter(function (c) { return c.zone !== 'hand'; });
    const handPick = (handCh && m.hiddenPick != null && m.hiddenPick >= 0) ? m.hiddenPick : null;
    let handHTML = '';
    if (handCh) {
      const n = Math.max(0, handCh.count || 0);
      handHTML = '<div class="pz-hand"><div class="pz-track">' + Array.from({ length: n }, function (_, i) {
        return '<button class="hidden-card' + (handPick === i ? ' is-picked' : '') + '" data-m="zhand" data-idx="' + i + '">' +
          '<span class="hc-back"><i>手牌</i></span><span class="hc-pos">' + (i + 1) + '</span></button>';
      }).join('') + '</div></div>';
    }
    const sideHTML = sideCh.map(function (ch, i) {
      const picked = m.choice && m.choice.key === choiceKey(ch);
      const label = ch.zone === 'equip' ? (SLOT_CN[ch.slot] || '装备') : '延时锦囊';
      return '<button class="pz-pick' + (picked ? ' is-picked' : '') + '" data-m="zpick" data-idx="' + i + '">' +
        '<span class="zone-icon is-card pz-face"><img src="' + cardImgOf(ch.card) + '" alt=""></span>' +
        '<span class="pz-label">' + esc(label) + '</span></button>';
    }).join('');
    const body = '<div class="pz-wrap">' + (handHTML ? handHTML : '') +
      '<div class="pz-count" hidden></div>' +
      (handHTML && sideHTML ? '<i class="pz-sep" aria-hidden="true"></i>' : '') +
      (sideHTML ? '<div class="pz-zone">' + sideHTML + '</div>' : '') +
      '</div>';
    const targetHead = '<div class="pz-target">目标：<b>' + esc(target ? displayName(target) : '—') +
      '</b> · 手牌 ' + (target ? target.hand.length : 0) + ' 张</div>';
    let pickedName = '';
    if (handPick != null) pickedName = '手牌第 ' + (handPick + 1) + ' 张';
    else if (m.choice && m.choice.zone === 'equip') pickedName = cardDef(m.choice.card.name).name;
    else if (m.choice && m.choice.zone === 'judge') pickedName = cardDef(m.choice.card.name).name;
    const hint = pickedName
      ? '已选：<b style="color:#f2dda6">' + esc(pickedName) + '</b>'
      : '选择一张牌' + (target ? '（手牌内容不可见）' : '');
    const foot = '<span class="modal-hint">' + hint + '</span>' +
      (req.must ? '' : '<button class="btn btn-ghost" data-m="cancel">取消</button>') +
      '<button class="btn btn-primary" data-m="confirm"' + (pickedName ? '' : ' disabled') + '>确认</button>';
    return modalFrame(req, '选择一张牌', targetHead + body, foot, { pickzone: true });
  }

  function choiceKey(ch) {
    if (ch.zone === 'hand') return 'hand';
    if (ch.zone === 'equip') return 'equip:' + ch.slot;
    return 'judge:' + (ch.card && ch.card.id);
  }

  function modalArrange(req) {
    const top = m.top || [];
    const bottom = m.bottom || [];
    function chips(list, zone) {
      return list.map(function (c, i) {
        return '<button class="arrange-chip" data-m="arr" data-zone="' + zone + '" data-cid="' + c.id + '">' +
          cardImgTag(c) +
          '<span class="ac-order">' + (i + 1) + '</span>' +
          '<span class="ac-name">' + esc(cardDef(c.name).name) + '</span></button>';
      }).join('');
    }
    const body = '<div class="arrange-wrap">' +
      '<div class="arrange-col"><div class="arrange-head">牌堆顶 <span>点击移到底部</span></div>' +
      '<div class="arrange-list">' + (top.length ? chips(top, 'top') : '<div class="arrange-empty">暂无牌 · 从右侧点击移入</div>') + '</div></div>' +
      '<div class="arrange-col"><div class="arrange-head">牌堆底 <span>点击移回顶部</span></div>' +
      '<div class="arrange-list">' + (bottom.length ? chips(bottom, 'bottom') : '<div class="arrange-empty">暂无牌</div>') + '</div></div>' +
      '</div>';
    const foot = '<span class="modal-hint">从上到下即为摸牌顺序 · 顶部 ' + top.length + ' 张 / 底部 ' + bottom.length + ' 张</span>' +
      '<button class="btn btn-ghost" data-m="arr-all-top">全部置顶</button>' +
      '<button class="btn btn-ghost" data-m="arr-all-bottom">全部置底</button>' +
      '<button class="btn btn-primary" data-m="confirm">确认</button>';
    return modalFrame(req, '调整牌序', body, foot, { wide: true });
  }

  function modalChooseHiddenCard(req) {
    const hr = q('hand-reveal');
    if (hr) hr.classList.remove('is-on', 'is-reveal');
    const n = Math.max(0, req.count || 0);
    const target = req.target;
    const body = '<div class="hidden-hand-head">目标 <b>' + esc(target ? displayName(target) : '对手') +
      '</b> · 手牌 <b>' + n + '</b> 张</div>' +
      '<div class="hidden-hand-row">' + Array.from({ length: n }, function (_, i) {
        return '<button class="hidden-card' + (m.hiddenPick === i ? ' is-picked' : '') + '" data-m="hidden" data-idx="' + i + '">' +
          '<span class="hc-back"><i>手牌</i></span><span class="hc-pos">' + (i + 1) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="hidden-hand-hint">牌面不可见，选择后展示该牌</div>';
    const foot = '<span class="modal-hint">' + (m.hiddenPick == null ? '请选择一张手牌' : '已选择第 ' + (m.hiddenPick + 1) + ' 张') + '</span>' +
      (req.must ? '' : '<button class="btn btn-ghost" data-m="cancel">取消</button>') +
      '<button class="btn btn-primary" data-m="confirm"' + (m.hiddenPick == null ? ' disabled' : '') + '>确认选择</button>';
    return modalFrame(req, '选择手牌', body, foot, { wide: true });
  }

  function modalPickFrom(req) {
    const cards = req.cards || [];
    const body = '<div class="cards-grid">' + cards.map(function (c) { return pickCardHTML(c, m.pick === c.id); }).join('') + '</div>';
    const foot = '<span class="modal-hint">选中后点「确认」' + (/获得/.test(req.reason || '') ? '获得' : '') + '</span>' +
      (req.cancelable ? '<button class="btn btn-ghost" data-m="cancel">放弃</button>' : '') +
      '<button class="btn btn-primary" data-m="confirm"' + (m.pick != null ? '' : ' disabled') + '>确认</button>';
    return modalFrame(req, '选择一张牌', body, foot);
  }

  function modalDistribute(req) {
    const cards = req.cards || [];
    const cands = (req.candidates || []).filter(function (s) { return game.players[s] && game.players[s].alive; });
    const assigned = Object.keys(m.assign).length;
    const cardsHTML = cards.map(function (c) {
      const seat = m.assign[c.id];
      const p = seat == null ? null : game.players[seat];
      return '<button class="dist-card' + (m.activeCard === c.id ? ' is-active' : '') + '" data-m="dist-card" data-cid="' + c.id + '">' +
        '<span class="dist-thumb">' + cardImgTag(c) + '</span>' +
        '<span class="dist-name">' + esc(cardDef(c.name).name) + ' <b style="color:' + suitColor(c) + '">' + suitCnOf(c) + rankCn(c.rank) + '</b></span>' +
        '<span class="dist-assign' + (p ? '' : ' is-none') + '">' + (p ? '→ ' + esc(displayName(p)) : '未分配') + '</span></button>';
    }).join('');
    const seatsHTML = cands.map(function (s) {
      const p = game.players[s];
      const gen = p.general;
      return '<button class="dist-seat" data-m="dist-seat" data-seat="' + s + '">' +
        (gen ? '<img src="' + seatImg(gen.id) + '" alt="">' : '') +
        '<span class="ds-name">' + esc(displayName(p)) + '</span></button>';
    }).join('');
    const body = '<div class="dist-wrap"><div class="dist-cards">' + cardsHTML + '</div>' +
      '<div><div class="mini-title" style="margin-bottom:6px">分配给</div><div class="dist-seats">' + seatsHTML + '</div>' +
      '</div></div>';
    const canConfirm = assigned === cards.length;
    const foot = '<span class="modal-hint">已分配 ' + assigned + ' / ' + cards.length + ' 张</span>' +
      (canConfirm ? '' : '<button class="btn btn-ghost" data-m="dist-self">剩余全给自己</button>') +
      '<button class="btn btn-primary" data-m="confirm"' + (canConfirm ? '' : ' disabled') + '>确认</button>';
    return modalFrame(req, '分配牌', body, foot, { wide: true });
  }

  /* ---------- 弹窗交互 ---------- */
  function onModalClick(e) {
    if (fatalError) {
      if (e.target.closest && e.target.closest('[data-m="close-error"]')) {
        fatalError = null; lastFatalHTML = '';
        els.modalRoot.innerHTML = ''; els.modalRoot._lastHTML = '';
        if (game) render(game);
      }
      return;
    }
    const btn = e.target.closest ? e.target.closest('[data-m]') : null;
    if (!btn || !pending) return;
    const req = pending.req;
    const act = btn.dataset.m;

    if (act === 'card') {
      if (req.type === 'chooseCards') {
        const cid = Number(btn.dataset.cid);
        const i = m.cards.indexOf(cid);
        if (i >= 0) m.cards.splice(i, 1);
        else {
          const max = req.max == null ? (req.cards || []).length : req.max;
          if (m.cards.length >= max) m.cards.shift();
          m.cards.push(cid);
        }
        render(game);
      } else if (req.type === 'pickFrom') {
        m.pick = Number(btn.dataset.cid);
        render(game);
      }
      return;
    }
    if (act === 'hidden') {
      if (req.type !== 'chooseHiddenCard') return;
      m.hiddenPick = Number(btn.dataset.idx);
      render(game);
      return;
    }
    // 取牌弹窗：手牌按位置选，装备/判定按项选，二选一
    if (act === 'zhand') {
      if (req.type !== 'chooseCardFrom') return;
      const i = Number(btn.dataset.idx);
      m.hiddenPick = (m.hiddenPick === i) ? null : i;
      m.choice = null;
      render(game);
      return;
    }
    if (act === 'zpick') {
      if (req.type !== 'chooseCardFrom') return;
      const sideCh = (req.choices || []).filter(function (c) { return c.zone !== 'hand'; });
      const ch = sideCh[Number(btn.dataset.idx)];
      if (!ch) return;
      m.hiddenPick = null;
      const on = m.choice && m.choice.key === choiceKey(ch);
      m.choice = on ? null : Object.assign({ key: choiceKey(ch) }, ch);
      render(game);
      return;
    }
    if (act === 'option') {
      if (req.type === 'chooseOption') resolveAnswer(btn.dataset.id);
      return;
    }
    if (act === 'choice') {
      const idx = Number(btn.dataset.idx);
      const ch = (req.choices || [])[idx];
      if (!ch) return;
      m.choice = Object.assign({ key: choiceKey(ch) }, ch);
      render(game);
      return;
    }
    if (act === 'arr') {
      const cid = Number(btn.dataset.cid);
      const zone = btn.dataset.zone;
      const from = zone === 'top' ? m.top : m.bottom;
      const to = zone === 'top' ? m.bottom : m.top;
      const i = from.findIndex(function (c) { return c.id === cid; });
      if (i < 0) return;
      const card = from.splice(i, 1)[0];
      to.push(card);
      render(game);
      return;
    }
    if (act === 'arr-all-top') {
      m.top = m.top.concat(m.bottom); m.bottom = []; render(game); return;
    }
    if (act === 'arr-all-bottom') {
      m.bottom = m.bottom.concat(m.top); m.top = []; render(game); return;
    }
    if (act === 'dist-card') {
      m.activeCard = Number(btn.dataset.cid);
      render(game);
      return;
    }
    if (act === 'dist-seat') {
      const seat = Number(btn.dataset.seat);
      let cid = m.activeCard;
      if (cid == null) {
        const un = (req.cards || []).find(function (c) { return m.assign[c.id] == null; });
        if (un) cid = un.id;
      }
      if (cid == null) return;
      m.assign[cid] = seat;
      const next = (req.cards || []).find(function (c) { return m.assign[c.id] == null; });
      m.activeCard = next ? next.id : null;
      render(game);
      return;
    }
    if (act === 'dist-self') {
      (req.cards || []).forEach(function (c) { if (m.assign[c.id] == null) m.assign[c.id] = humanSeat; });
      m.activeCard = null;
      render(game);
      return;
    }
    if (act === 'confirm') { modalConfirm(); return; }
    if (act === 'cancel') { modalCancel(); return; }
  }

  function modalConfirm() {
    if (!pending || !m) return;
    const req = pending.req;
    if (req.type === 'chooseCards') {
      const min = req.min || 0, max = req.max == null ? (req.cards || []).length : req.max;
      if (m.cards.length < min || m.cards.length > max) return;
      resolveAnswer(m.cards.slice());
      return;
    }
    if (req.type === 'chooseCardFrom') {
      if (m.hiddenPick != null && m.hiddenPick >= 0) { resolveAnswer({ zone: 'hand', index: m.hiddenPick }); return; }
      if (!m.choice) return;
      if (m.choice.zone === 'equip') resolveAnswer({ zone: 'equip', slot: m.choice.slot });
      else if (m.choice.zone === 'judge') resolveAnswer({ zone: 'judge', cardId: m.choice.card.id });
      return;
    }
    if (req.type === 'arrange') {
      resolveAnswer({ top: m.top.slice(), bottom: m.bottom.slice() });
      return;
    }
    if (req.type === 'pickFrom') {
      if (m.pick == null) return;
      resolveAnswer(m.pick);
      return;
    }
    if (req.type === 'chooseHiddenCard') {
      if (m.hiddenPick == null) return;
      resolveAnswer(m.hiddenPick);
      return;
    }
    if (req.type === 'distribute') {
      const cards = req.cards || [];
      if (cards.some(function (c) { return m.assign[c.id] == null; })) return;
      resolveAnswer(cards.map(function (c) { return { cardId: c.id, seat: m.assign[c.id] }; }));
    }
  }

  function modalCancel() {
    if (!pending || !m) return;
    const req = pending.req;
    if (req.must) return;
    if (req.type === 'chooseCards') {
      if ((req.min || 0) > 0) return;
      resolveAnswer([]);
      return;
    }
    if (req.type === 'chooseCardFrom') { resolveAnswer(null); return; }
    if (req.type === 'arrange') { resolveAnswer({ top: (req.cards || []).slice(), bottom: [] }); return; }
    if (req.type === 'pickFrom') { resolveAnswer(null); return; }
    if (req.type === 'chooseHiddenCard') { resolveAnswer(null); return; }
    if (req.type === 'distribute') { resolveAnswer([]); return; }
  }

  function renderFatal() {
    if (!els.modalRoot) return;
    const err = fatalError;
    const msg = err && (err.stack || err.message) ? (err.stack || err.message) : String(err);
    const html = '<div class="modal-mask"><div class="modal">' +
      '<div class="modal-head"><span class="modal-title">运行出错</span></div>' +
      '<div class="modal-reason">界面已停止渲染，请将下面的信息反馈给开发者</div>' +
      '<div class="modal-body"><pre style="white-space:pre-wrap;word-break:break-word;font-size:11px;line-height:1.6;color:#e6a29a;margin:0">' + esc(msg) + '</pre></div>' +
      '<div class="modal-foot"><button class="btn btn-outline" data-m="close-error">关闭</button></div>' +
      '</div></div>';
    if (html !== lastFatalHTML) {
      lastFatalHTML = html;
      els.modalRoot.innerHTML = html;
      els.modalRoot._lastHTML = html;
    }
  }

  /* ============================================================
     特效
     ============================================================ */
  function seatAnchor(seat) {
    if (seat === humanSeat) return els.mePortrait;
    const root = seatEls.get(seat);
    return root || null;
  }

  /* 复核13 G3：fx 浮字/光圈是 DOM 节点，存在即「动画在播」。
     .is-active 是稳定标记（不是 CSS 样式），语义类 is-ddz-* 供 qa shot idle 断言精确匹配；
     节点移除时间与 CSS 动画时长对齐（浮字 1.15s→1200ms，光圈 .6s→650ms）。 */
  function floatAt(seat, text, cls, fxCls) {
    const target = seatAnchor(seat);
    if (!target || !els.fx) return;
    const r = target.getBoundingClientRect();
    const lr = els.fx.getBoundingClientRect();
    const node = document.createElement('div');
    node.className = 'fx-float ' + (cls || '') + ' is-active' + (fxCls ? ' ' + fxCls : '');
    node.textContent = text;
    node.style.left = (r.left - lr.left + r.width / 2) + 'px';
    node.style.top = (r.top - lr.top + r.height * 0.42) + 'px';
    els.fx.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 1200);
  }

  function ringAt(seat, color, fxCls) {
    const target = seatAnchor(seat);
    if (!target || !els.fx) return;
    const r = target.getBoundingClientRect();
    const lr = els.fx.getBoundingClientRect();
    const node = document.createElement('div');
    node.className = 'fx-ring is-active' + (fxCls ? ' ' + fxCls : '');
    node.style.left = (r.left - lr.left + r.width / 2) + 'px';
    node.style.top = (r.top - lr.top + r.height * 0.5) + 'px';
    if (color) node.style.borderColor = color;
    els.fx.appendChild(node);
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 650);
  }

  function markWuxieSeat(seat, cls) {
    const el = seatAnchor(seat);
    if (!el) return;
    el.classList.add(cls);
    setTimeout(function () { el.classList.remove(cls); }, 1200);
  }

  function flashSeat(seat) {
    const target = seatAnchor(seat);
    if (!target) return;
    // 连续受伤：上一次还没晃完也要重新晃，否则第二下没有反应
    target.classList.remove('is-hit', 'seat-hit');
    void target.offsetWidth;
    target.classList.add(seat === humanSeat ? 'is-hit' : 'seat-hit');
    clearTimeout(target._hitTimer);
    target._hitTimer = setTimeout(function () { target.classList.remove('is-hit', 'seat-hit'); }, 520);
  }

  function chainFx(seats) {
    if (!els.chain || !game) return;
    els.chain.innerHTML = '';
    const list = (seats || []).filter(function (s) { return game.players[s]; });
    if (!list.length) return;
    const cr = els.chain.getBoundingClientRect();
    const anchors = list.map(function (s) {
      const el = aimAnchor(s);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { seat: s, x: r.left - cr.left + r.width / 2, y: r.top - cr.top + r.height * 0.42, w: r.width, h: r.height };
    }).filter(Boolean);
    anchors.forEach(function (a) {
      const arc = document.createElement('div');
      arc.className = 'chain-arc';
      arc.style.left = a.x + 'px';
      arc.style.top = a.y + 'px';
      arc.style.width = (a.w * 1.15) + 'px';
      arc.style.height = (a.h * 1.15) + 'px';
      els.chain.appendChild(arc);
    });
    if (anchors.length >= 2) {
      const a = anchors[0], b = anchors[1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const line = document.createElement('div');
      line.className = 'chain-line';
      line.style.left = ((a.x + b.x) / 2) + 'px';
      line.style.top = ((a.y + b.y) / 2) + 'px';
      line.style.width = dist + 'px';
      line.style.transform = 'translate(-50%,-50%) rotate(' + (Math.atan2(dy, dx) * 180 / Math.PI) + 'deg)';
      els.chain.appendChild(line);
    }
    clearTimeout(chainFx._t);
    chainFx._t = setTimeout(function () { if (els.chain) els.chain.innerHTML = ''; }, 1800);
  }

  // 刚发生的这次掉血是火焰还是雷电伤害；失去体力和普通伤害返回空
  function newDamageNature(g, seat) {
    const list = g.recent || [];
    const from = last.recentTail ? list.lastIndexOf(last.recentTail) + 1 : 0;
    for (let i = list.length - 1; i >= from; i--) {
      const ev = list[i];
      if (ev && ev.kind === 'damage' && ev.seat === seat) return ev.nature === 'fire' || ev.nature === 'thunder' ? ev.nature : '';
    }
    return '';
  }

  // 阵亡：褪色、浮出「阵亡」、翻出身份。只在刚阵亡时播，读档进来的不播
  function playDeath(seat) {
    const el = seatAnchor(seat);
    if (!el) return;
    el.classList.add('is-dying');
    setTimeout(function () { el.classList.remove('is-dying'); }, 1000);
  }

  function detectEffects(g) {
    if (!g.players || !g.players.length) return;
    if (effectsGame !== g) {
      effectsGame = g;
      last.recentLen = (g.recent || []).length;
      last.recentTail = (g.recent || [])[last.recentLen - 1] || null;
      last.hp = {};
      g.players.forEach(function (p) { last.hp[p.seat] = p.hp; });
      const initLogs = g.logs || [];
      initLogs.forEach(function (l) { try { flowSeenLogs.add(l); } catch (e) {} });
      last.sfxLogLen = initLogs.length;
      last.sfxLogTail = initLogs.length ? initLogs[initLogs.length - 1] : null;
      last.judgeLogLen = initLogs.length;
      last.judgeLogTail = initLogs.length ? initLogs[initLogs.length - 1] : null;
      last.flowLogLen = initLogs.length;
      last.flowLogTail = initLogs.length ? initLogs[initLogs.length - 1] : null;
      return;
    }

    // 选将/发牌阶段只同步血量，不播受伤反馈（初始 4 血选到 3 血武将不是掉血）
    if (!g.started) {
      g.players.forEach(function (p) { last.hp[p.seat] = p.hp; });
      const preLogs = g.logs || [];
      preLogs.forEach(function (l) { try { flowSeenLogs.add(l); } catch (e) {} });
      last.sfxLogLen = preLogs.length;
      last.sfxLogTail = preLogs.length ? preLogs[preLogs.length - 1] : null;
      last.judgeLogLen = preLogs.length;
      last.judgeLogTail = preLogs.length ? preLogs[preLogs.length - 1] : null;
      last.flowLogLen = preLogs.length;
      last.flowLogTail = preLogs.length ? preLogs[preLogs.length - 1] : null;
      last.recentLen = (g.recent || []).length;
      last.recentTail = (g.recent || [])[last.recentLen - 1] || null;
      return;
    }
    // HP 变化 → 飘字
    g.players.forEach(function (p) {
      const prev = last.hp[p.seat];
      if (prev != null && p.hp !== prev) {
        const diff = p.hp - prev;
        if (diff < 0) {
          const nature = newDamageNature(g, p.seat);
          floatAt(p.seat, '-' + (-diff), 'is-damage' + (nature ? ' is-' + nature : '') + (diff <= -2 ? ' is-big' : ''));
          ringAt(p.seat, nature === 'fire' ? 'rgba(255,161,78,.9)' : nature === 'thunder' ? 'rgba(154,212,255,.9)' : 'rgba(255,92,72,.85)');
          const gen = p.general;
          // 开局 1.5s 内只同步血量/飘字，不播受伤语音，避免进入牌局误触发
          const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
          if (gen && now >= (last.damageMuteUntil || 0)) sfx('playGeneral', gen.id, 'damage');
        } else if (diff > 0) {
          floatAt(p.seat, '+' + diff, 'is-heal');
        }
        last.hp[p.seat] = p.hp;
      }
    });

    // 技能语音：独立游标扫描新增战报（不与 last.logLen 混用）
    const logs = g.logs || [];
    if (last.sfxLogLen == null || logs.length < last.sfxLogLen) last.sfxLogLen = 0;
    else if (last.sfxLogTail) {
      const tailIdx = logs.lastIndexOf(last.sfxLogTail);
      last.sfxLogLen = tailIdx >= 0 ? tailIdx + 1 : 0;
    }
    for (let i = last.sfxLogLen; i < logs.length; i++) {
      const lg = logs[i];
      if (!lg || lg.type !== 'skill') continue;
      showSkillBanner(lg.text);
      const m = /【(.+?)】/.exec(lg.text || '');
      if (!m) continue;
      const skillName = m[1];
      // 同名技能可能有多个 id（如 luoshen / j_luoshen），必须按 owner 实际技能 id 选
      const nm = /^(.+?)\s*发动【/.exec(lg.text || '');
      const ownerName = nm ? nm[1].trim() : '';
      // 自己的战报写作「你（武将名）」，要用引擎同一个取名函数比对
      let owner = ownerName ? g.players.find(function (p) { return g.nameOf(p) === ownerName || displayName(p) === ownerName; }) : null;
      if (!owner) {
        owner = g.players.find(function (p) {
          return p.alive && p.skills && p.skills.some(function (id) { return D.SKILLS[id] && D.SKILLS[id].name === skillName; });
        });
      }
      if (!owner || !owner.general) continue;
      const ownKey = (owner.skills || []).find(function (id) { return D.SKILLS[id] && D.SKILLS[id].name === skillName; });
      // 袭爵借用突袭 / 骁果：战报写的是借用的技能名，按技能表找到专属录音
      const parts = D.SKILL_VOICE_PARTS || {};
      const viaKey = ownKey ? null : (owner.skills || []).find(function (id) { return parts[id] && parts[id][skillName]; });
      if (!ownKey && !viaKey) continue;
      const vinfo = skillVoiceTarget(owner, ownKey || viaKey);
      if (vinfo && viaKey) vinfo.skillKey = parts[viaKey][skillName];
      if (!vinfo) continue;
      sfx('playGeneral', vinfo.generalId, 'skill', vinfo.skillKey);
    }
    last.sfxLogLen = logs.length;
    last.sfxLogTail = logs.length ? logs[logs.length - 1] : null;

    // 判定牌浮层：扫描新增的 judge 日志（引擎暂无 lastJudge 字段）
    const judgeLogs = g.logs || [];
    if (last.judgeLogLen == null || judgeLogs.length < last.judgeLogLen) last.judgeLogLen = 0;
    else if (last.judgeLogTail) {
      const jtailIdx = judgeLogs.lastIndexOf(last.judgeLogTail);
      last.judgeLogLen = jtailIdx >= 0 ? jtailIdx + 1 : 0;
    }
    for (let ji = last.judgeLogLen; ji < judgeLogs.length; ji++) {
      const jl = judgeLogs[ji];
      if (!jl || jl.type !== 'judge') continue;
      const info = parseJudgeLog(jl.text || '');
      if (info) queueJudge(info);
    }
    last.judgeLogLen = judgeLogs.length;
    last.judgeLogTail = judgeLogs.length ? judgeLogs[judgeLogs.length - 1] : null;
    pumpStage();

    // 通用卡牌流动效 / 五谷亮牌 / 响应亮牌
    const flowLogs = g.logs || [];
    if (last.flowLogLen == null || flowLogs.length < last.flowLogLen) last.flowLogLen = 0;
    else if (last.flowLogTail) {
      const ftailIdx = flowLogs.lastIndexOf(last.flowLogTail);
      last.flowLogLen = ftailIdx >= 0 ? ftailIdx + 1 : 0;
    }
    for (let fi = last.flowLogLen; fi < flowLogs.length; fi++) handleEffectLog(flowLogs[fi]);
    last.flowLogLen = flowLogs.length;
    last.flowLogTail = flowLogs.length ? flowLogs[flowLogs.length - 1] : null;
    updateWuguPicker(g);

    // recent 事件 → 闪红 / 阵亡提示
    const recent = g.recent || [];
    // 页面重载/读档后的首帧：历史 recent 事件只用于渲染，不再重播铁索/瞄准等一次性特效
    if (last.recentInit) { last.recentLen = recent.length; last.recentInit = false; }
    // 引擎只留最近 200 条、从头部删旧的，长度会停住不变；所以按「上次最后一条」的位置找新事件，不能只比长度
    else if (last.recentTail) last.recentLen = recent.lastIndexOf(last.recentTail) + 1;
    else if (recent.length < last.recentLen) last.recentLen = 0;
    for (let i = last.recentLen; i < recent.length; i++) {
      const ev = recent[i];
      if (!ev) continue;
      if (ev.kind === 'pindian') { showPindian(ev); continue; }
      if (ev.kind === 'handReveal') { showHandReveal(ev); continue; }
      if (ev.kind === 'wuguEnd') { clearWugu(); continue; }
      if (ev.kind === 'rescue') {
        showRescue(ev);
        // 濒死救人：save 事件带桃/酒的物理牌名；有技能语音（急救/龙胆）时只播技能语音。
        if (ev.phase === 'save' && ev.card) playCardVoiceEvent(ev, g.players[ev.seat]);
        continue;
      }
      if (ev.kind === 'recast') {
        // 重铸：没有找到官方录音，播语音合成的「重铸」（按性别各一条）。
        sfx('playCard', 'chongzhu', ev.gender);
        continue;
      }
      if (ev.kind === 'respond') {
        // 打出响应（闪/杀/桃/酒、丈八两张当杀、蛊惑声明的牌）：与 use 共用规则，同一次打出只播一次。
        playCardVoiceEvent(ev, g.players[ev.seat]);
        continue;
      }
      if (ev.kind === 'use') {
        // 转化出牌（武圣/龙胆/奇袭/国色……）：有技能语音时只播技能语音；
        // 素材缺失时退回该牌名的卡牌语音，避免彻底没声。
        const evPlayer = g.players[ev.seat];
        if (ev.card !== 'wuxie') playCardVoiceEvent(ev, evPlayer);
        if (ev.card !== 'wuxie') lastTrick = { card: ev.card, seat: ev.seat, targets: (ev.targets || []).slice() };
        if (ev.card === 'tiesuo') chainFx(ev.targets);
        // 借刀杀人是两段指向（使用者→持刀者→被杀者），不能走通用箭头（会多出「使用者→被杀者」）。
        // 自己手动使用时 submitPlay 已画；电脑使用、托管时在这里画。
        else if (ev.card === 'jiedao') {
          const tg = ev.targets || [], nowAim = Date.now();
          const drawn = transientAim.some(function (a) { return a.until > nowAim && a.from === tg[0] && a.to === tg[1]; });
          if (!drawn) { flashArrows(ev.seat, [tg[0]]); if (tg[1] != null) flashArrows(tg[0], [tg[1]]); }
        }
        else flashArrows(ev.seat, ev.targets || []);
      } else if (ev.kind === 'damage') {
        // 受伤语音由 HP 变化分支播武将语音；这里不再叠通用掉血声，避免“错牌/嘈杂”
        flashSeat(ev.seat);
      } else if (ev.kind === 'judge') {
        const c = ev.card || {};
        const su = SUITS[c.suit] || null;
        const cname = cardDef(c.name).name;
        const txt = (ev.who || '') + ' 判定（' + (ev.reason || '判定') + '）：【' + cname + '】' + (su ? su.cn : (c.suit || '')) + rankCn(c.rank);
        const info = parseJudgeLog(txt);
        if (info) queueJudge(info);
      } else if (ev.kind === 'death') {
        delete seatMarks[ev.seat];
        playDeath(ev.seat);
        const p = g.players[ev.seat];
        const name = p ? displayName(p) : '角色';
        toast(name + ' 阵亡');
        const gen = p && p.general;
        if (gen) sfx('playGeneral', gen.id, 'death');
      }
    }
    last.recentLen = recent.length;
    last.recentTail = recent[recent.length - 1] || null;
    placeWuguTray();
    // 1.1.2 修复1 A2：reveal 先于 placeWuguTray() 被摆放（renderLog → showNextReveal），
    // 而托盘标题/内容（如「正在询问无懈可击」、选牌人名字）可能在同一次 render 里变宽变高；
    // 托盘定位完再复算一次，保证 reveal 用的是最终托盘矩形。
    if (els.revealBox && els.revealBox.classList.contains('is-on')) placeRevealForWugu();
  }

  /* ============================================================
     结算
     ============================================================ */
  function showResult(g) {
    if (resultFor === g && screen === 'result') return;
    resultFor = g;
    hideTip();
    closeChooser();
    const duel = g.mode === '1v1';
    const ddz = g.mode === 'ddz';
    const won = global.SGS_RECORD.outcome(g, humanSeat);
    const outcome = won < 0 ? '平局' : won ? '胜利' : '失败';
    if (els.resultPlayers) { els.resultPlayers.classList.toggle('is-duel', duel); els.resultPlayers.classList.toggle('is-ddz', ddz); }
    playSfxKey(outcome === '胜利' ? 'win' : outcome === '失败' ? 'lose' : 'draw');
    els.resultTitle.textContent = outcome;
    els.resultTitle.className = 'result-title' + (outcome === '胜利' ? ' is-win' : outcome === '失败' ? ' is-lose' : '');
    let mvpText = '';
    try {
      const dmg = (g.stats && g.stats.damage) || {};
      let bestSeat = null, best = 0;
      Object.keys(dmg).forEach(function (k) { const s2 = Number(k); if (dmg[k] > best) { best = dmg[k]; bestSeat = s2; } });
      if (bestSeat != null && best > 0 && g.players[bestSeat]) mvpText = ' · MVP：' + displayName(g.players[bestSeat]) + '（' + best + ' 点伤害）';
    } catch (e) { /* ignore */ }
    els.resultSub.textContent = (g.winText || '对局结束') + ' · 共 ' + (g.turnCount || 0) + ' 回合' + mvpText;

    const recordEl = q('result-record');
    if (recordEl) recordEl.textContent = global.SGS_RECORD.line(g);

    const winnerRoles = g.winner === 'lord' ? ['lord', 'loyalist'] : [g.winner];
    els.resultPlayers.innerHTML = (g.players || []).map(function (p) {
      const gen = p.general;
      const win = winnerRoles.indexOf(p.role) >= 0;
      return '<div class="result-player' + (p.isHuman ? ' is-you' : '') + (!p.alive ? ' is-dead' : '') + (win ? ' is-winner' : '') + '">' +
        (gen ? '<img src="' + bigImg(gen.id) + '" alt="" onerror="this.onerror=null;this.src=\'' + seatImg(gen.id) + '\'">' : '') +
        '<div class="rp-veil"></div>' +
        '<span class="rp-role">' + esc(duel ? ((p.seat === 0 ? '1 号位' : '2 号位')) : g.roleName(p.role)) + '</span>' +
        '<span class="rp-name">' + esc(gen ? labelOfGeneral(gen) : displayName(p)) + '</span>' +
        '<span class="rp-info">' + (p.alive ? '存活' : '阵亡') + ' · ' + (gen ? gen.kingdom : '') + ' · ' + Math.max(0, p.hp) + '/' + p.maxHp + '</span>' +
        '</div>';
    }).join('');
    clearCountdown();
    clearJudgeOverlay();
    clearFlowFx();
    if (els.phaseBanner) els.phaseBanner.classList.remove('is-on');
    if (els.skillBanner) els.skillBanner.classList.remove('is-on');
    setLog(false);
    setSettings(false);
    showScreen('result');
  }

  /* ============================================================
     调试预览（截图用，不影响引擎）
     ============================================================ */
  function preview(kind) {
    if (!game || !game.players || !game.players.length) return;
    const me = game.players[humanSeat];
    const alive = game.alivePlayers || [];
    const others = alive.filter(function (p) { return p.seat !== humanSeat; });
    const hand = (me && me.hand) || [];
    let req = null;
    if (kind === 'response') {
      req = {
        type: 'response', player: me, need: 'shan',
        options: hand.slice(0, 3).map(function (c) { return { cardId: c.id, as: 'shan', skill: null }; }),
        reason: (others[0] ? displayName(others[0]) : '对手') + ' 对你使用了【杀】，是否使用【闪】？',
      };
    } else if (kind === 'chooseCards') {
      req = { type: 'chooseCards', player: me, cards: hand.slice(0, 5), min: 2, max: 2, reason: '弃牌阶段：请弃置 2 张手牌' };
    } else if (kind === 'chooseTargets') {
      req = { type: 'chooseTargets', player: me, candidates: alive.map(function (p) { return p.seat; }), min: 1, max: 2, reason: '请选择至多两名角色' };
    } else if (kind === 'chooseOption') {
      req = { type: 'chooseOption', player: me, options: [{ id: 'yes', label: '发动技能' }, { id: 'no', label: '放弃' }], reason: '是否发动技能？' };
    } else if (kind === 'chooseCardFrom') {
      const t = others[0] || me;
      const choices = [{ zone: 'hand', count: (t.hand || []).length }];
      SLOTS.forEach(function (slot) { if (t.equips && t.equips[slot]) choices.push({ zone: 'equip', slot: slot, card: t.equips[slot] }); });
      (t.judges || []).forEach(function (c) { choices.push({ zone: 'judge', card: c }); });
      req = { type: 'chooseCardFrom', player: me, target: t, choices: choices, reason: '过河拆桥：选择一张牌' };
    } else if (kind === 'arrange') {
      req = { type: 'arrange', player: me, cards: hand.slice(0, 4), reason: '【观星】：观看牌堆顶 4 张牌，决定置于牌堆顶或牌堆底' };
    } else if (kind === 'pickFrom') {
      req = { type: 'pickFrom', player: me, cards: hand.slice(0, 3), reason: '五谷丰登：选择一张牌获得' };
    } else if (kind === 'distribute') {
      req = { type: 'distribute', player: me, cards: hand.slice(0, 2), candidates: alive.map(function (p) { return p.seat; }), reason: '【遗计】摸两张牌并分配给任意角色' };
    }
    if (!req) return;
    pending = { req: req, resolve: function () {} };
    sel.action = null; sel.cards = []; sel.targets = [];
    respSel = null; respCardId = null;
    modalReq = null; m = null; last.actionHTML = ''; last.modalHTML = '';
    showScreen('game');
    render(game);
  }

  function confirmDialog(message, onOk, opts) {
    opts = opts || {};
    const root = els.modalRoot;
    if (!root) { if (global.confirm(message)) onOk(); return; }
    const okText = opts.okText || '确定';
    const danger = !!opts.danger;
    confirmOpen = true;
    root.innerHTML = '<div class="modal-mask"><div class="modal modal-confirm">' +
      '<div class="modal-head"><span class="modal-title">提示</span></div>' +
      '<div class="modal-reason">' + esc(message) + '</div>' +
      '<div class="modal-body"></div>' +
      '<div class="modal-foot"><button class="btn btn-outline" data-c="0">取消</button>' +
      '<button class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" data-c="1">' + esc(okText) + '</button></div>' +
      '</div></div>';
    function close() {
      confirmOpen = false;
      root.innerHTML = '';
      last.modalHTML = '';
      if (game) { try { render(game); } catch (e) { /* ignore */ } }
    }
    const cancel = root.querySelector('[data-c="0"]');
    const ok = root.querySelector('[data-c="1"]');
    if (cancel) cancel.onclick = close;
    if (ok) ok.onclick = function () { close(); try { onOk(); } catch (e) { console.error(e); } };
  }

  function setTrust(on) {
    if (els.btnTrust) {
      els.btnTrust.textContent = on ? '取消托管' : '托管';
      els.btnTrust.classList.toggle('is-on', !!on);
    }
  }

  function surrender() {
    if (!game || game.over) return;
    if (pending && pending.req) resolveAnswer(defaultAnswer(pending.req));
    try { game.surrender(humanSeat); } catch (e) { console.error(e); }
  }

  // 身份标记（玩家私有笔记）：只随存档信封 meta 持久化，不写玩家数据、不进 AI 视野。
  // 读档时丢弃主公/已揭示/已死/非法座位，以及 1v1/斗地主/团队模式的标记。
  function getSeatMarks() {
    const out = {};
    Object.keys(seatMarks).forEach(function (k) {
      const seat = Number(k);
      if (Number.isInteger(seat) && seat >= 0) out[seat] = seatMarks[seat];
    });
    return out;
  }
  function applySeatMarks(marks) {
    seatMarks = {};
    if (marks && typeof marks === 'object' && game && game.players) {
      Object.keys(marks).forEach(function (k) {
        const seat = Number(k);
        if (!Number.isInteger(seat) || seat < 0 || !game.players[seat]) return;
        const p = game.players[seat];
        if (!p.alive) return;
        if (game.mode === '1v1' || game.ddzMode || game.teamMode) return;
        if (p.role === 'lord' || p.revealed) return;
        const v = marks[k];
        if (v !== 'loyalist' && v !== 'rebel' && v !== 'renegade') return;
        seatMarks[seat] = v;
      });
    }
    if (game) render(game);
  }

  /* ============================================================
     对外接口
     ============================================================ */
  global.SGS_UI = {
    init: init,
    // MODE-05：设置唯一读写入口（key = sgs.settings.v1），main.js 复用这两个函数。
    readSettings: readSettings,
    writeSettings: writeSettings,
    bindGame: bindGame,
    getSeatMarks: getSeatMarks,
    applySeatMarks: applySeatMarks,
    request: request,
    freeze: freeze,
    render: render,
    // 测试/截图专用：直接改座位身份并重绘（不触发胜负结算），用于覆盖主公/未知/标记/阵亡四态
    _debugSeat: function (seat, patch) {
      if (!game || !game.players || !game.players[seat]) return;
      const p = game.players[seat];
      Object.keys(patch || {}).forEach(function (k) {
        if (k === 'mark') { if (patch.mark) seatMarks[seat] = patch.mark; else delete seatMarks[seat]; }
        else p[k] = patch[k];
      });
      render(game);
    },
    showScreen: showScreen,
    showResult: showResult,
    showError: showError,
    surrender: surrender,
    setTrust: setTrust,
    confirmDialog: confirmDialog,
    answerPending: function (ans) { if (pending) resolveAnswer(ans); },
    preview: preview,
    toast: toast,
    isLogOpen: function () { return logOpen; },
    pauseCountdown: pauseCountdown,
    resumeCountdown: resumeCountdown,
    _layoutHand: layoutHand,
    closeSelectDetail: closeSelectDetail,
    openSelectDetail: openSelectDetail,
    _layoutSelect: layoutSelectCards,
    _state: function () {
      return { game: game, pending: pending, sel: sel, screen: screen, lastAnswer: lastAnswer };
    },
    // 复核9 V1 测试用：最近一次瞄准线绘制的统计（只剩 drawn / skippedNear）。
    // 旧 fallback / softMiss / ends / lastEnds 等字段随弧线/避让逻辑一并删除。
    _aimStats: function () { return aimStats; },
    // 复核9 V1 测试用：不重绘整页，只重算瞄准线（性能测量与对照组共用）。
    _redrawAim: function () { drawAim(); },
    // 复核9 V1 测试用：几何常量，断言按同一口径重算起点/终点距离。
    _aimGeom: function () {
      return { startPad: AIM_START_PAD, endPad: AIM_END_PAD, arrowPhone: AIM_ARROW_PHONE, arrowTablet: AIM_ARROW_TABLET, hoverPhone: AIM_HOVER_PHONE, candPhone: AIM_CAND_ARROW_PHONE, candTablet: AIM_CAND_ARROW_TABLET };
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
