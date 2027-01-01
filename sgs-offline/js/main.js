/* 三国杀 · 单机版 — 启动与流程
 * 只负责创建 Game、注入 agent、菜单与演示模式；规则全部在引擎内。
 */
(function (global) {
  'use strict';

  const SGS = global.SGS;
  const D = global.SGS_DATA;
  const UI = global.SGS_UI;

  const BASE_PACKS = ['标准', '风', '火', '林', '山'];
  const GOD_PACK = '神';
  const EXTRA_PACK = 'extras';
  const ALL_PACKS = BASE_PACKS.concat([EXTRA_PACK, GOD_PACK]);
  const menu = { mode: '8p', cardPack: 'standard', packs: BASE_PACKS.slice(), pace: 'normal', aiLevel: 'normal', duelPool: 'classic', dualModes: { '5p': false, '8p': false, '1v1': false, '2v2': false, '3v3': false }, dualGod: false };
  // 复核14：按模式分开的最近 120 局主公，用于候选轮换/未上场补偿；
  // 存 sgs.settings.v1.lordHistory = { '5p': [], '8p': [] }。
  const lordHistories = { '5p': [], '8p': [] };
  // 整体节奏档位：AI 决策间隔、阶段停顿、托管速度一起缩放
  const PACE_PROFILES = {
    slow: { ai: 2200, pause: 1.70, trust: 760, label: '慢' },
    normal: { ai: 1500, pause: 1.35, trust: 560, label: '标准' },
    fast: { ai: 850, pause: 0.80, trust: 380, label: '快' },
  };
  const PACE_MS = { slow: PACE_PROFILES.slow.ai, normal: PACE_PROFILES.normal.ai, fast: PACE_PROFILES.fast.ai };
  function paceCfg(p) { return PACE_PROFILES[p] || PACE_PROFILES.normal; }
  function isDualMode(mode) { return !!menu.dualModes[mode || menu.mode]; }
  function dualAllowedMode(mode) { return mode === '5p' || mode === '8p' || mode === '1v1' || mode === '2v2' || mode === '3v3'; }
  let session = 0;
  let lastStart = null;
  let demoSession = 0;              // 自动演示所在的会话号；读档/新开局后自然失效
  let trusteeship = false;
  let currentAI = null;
  let battleBgmOn = false;
  // 手气卡默认关闭（玩家正常开局不弹）；仅 URL ?mulligan=1 显式开启，供 QA 验证真实流程
  let mulliganOptIn = false;

  function q(id) { return document.getElementById(id); }

  // MODE-05：SETTINGS_KEY 与 JSON 读写只在 js/ui.js 实现一次（sgs.settings.v1），
  // 这里只做转发，保证菜单设置与音量/静音等共用同一份存档。
  function readSettings() {
    return (UI && UI.readSettings) ? UI.readSettings() : {};
  }

  function writeSettings(patch) {
    if (UI && UI.writeSettings) UI.writeSettings(patch);
  }

  function loadLordHistories() {
    const h = readSettings().lordHistory;
    if (Array.isArray(h)) {
      // 旧版单数组：兼容迁移到两个模式，之后各走各的。
      lordHistories['5p'] = h.slice(-120);
      lordHistories['8p'] = h.slice(-120);
    } else if (h && typeof h === 'object') {
      ['5p', '8p'].forEach(function (k) {
        lordHistories[k] = Array.isArray(h[k]) ? h[k].slice(-120) : [];
      });
    } else {
      lordHistories['5p'] = [];
      lordHistories['8p'] = [];
    }
  }

  function lordHistoryOpts(track, mode) {
    const key = mode === '8p' ? '8p' : '5p';
    const use = mode === '5p' || mode === '8p';
    return {
      lordHistory: use ? lordHistories[key] : [],
      trackLordHistory: use && track !== false,
      onLordPicked: !use || track === false ? null : function () {
        writeSettings({
          lordHistory: {
            '5p': lordHistories['5p'].slice(-120),
            '8p': lordHistories['8p'].slice(-120),
          },
        });
      },
    };
  }

  // MODE-05：mode / packs / aiLevel / cardPack 四项改动后一起落盘，刷新后保持。
  function saveMenuSettings() {
    writeSettings({ mode: menu.mode, packs: menu.packs.slice(), aiLevel: menu.aiLevel, cardPack: menu.cardPack, duelPool: menu.duelPool });
  }

  // 静音与“后台/手动暂停”分离：静音只关闭音频总开关，不改变暂停态；
  // 暂停中的解除静音重新 suspend，避免在暂停遮罩下提前出声。
  function applyMute(muted, persist) {
    muted = !!muted;
    const A = global.SGS_AUDIO;
    if (A) {
      const want = !muted;
      if (A.enabled !== want) A.enabled = want;
      if (!muted && global.__SGS_LAST_PAUSE && typeof A.suspend === 'function') {
        try { A.suspend(); } catch (e) { /* ignore */ }
      }
    }
    const cb = q('set-mute');
    if (cb) cb.checked = muted;
    const seg = q('seg-mute');
    if (seg) Array.prototype.forEach.call(seg.querySelectorAll('[data-mute]'), function (b) {
      b.classList.toggle('is-on', (b.dataset.mute === 'on') === muted);
    });
    if (persist) writeSettings({ mute: muted });
  }

  function syncMuteSwitch() {
    const cb = q('set-mute');
    if (cb) cb.checked = !!readSettings().mute;
  }

  function initAudio() {
    try {
      applyMute(!!readSettings().mute, false);
      const A = global.SGS_AUDIO;
      if (!A) return;
      // 先挂起菜单 BGM，首次交互解锁后由 audio.js 播放
      if (A.playBgm) A.playBgm('menu');
      if (A.preload) A.preload();
      // 捕获阶段：先解锁/起菜单 BGM，再让按钮自身的 startGame 切战斗 BGM
      document.addEventListener('click', function () {
        try {
          if (A.unlock) A.unlock();
          if (A.playBgm) A.playBgm('menu');
          if (A.play) A.play('click');
        } catch (e) { /* ignore */ }
      }, { once: true, capture: true });
    } catch (e) { /* ignore */ }
  }

  // 存档：1 个自动档（每回合滚动）+ 3 个手动槽位；旧 sgs.save.v1 首次启动迁移为自动档
  const LEGACY_SAVE_KEY = 'sgs.save.v1';
  const SAVE_AUTO_KEY = 'sgs.save.auto';
  const SAVE_SLOT_KEYS = ['sgs.save.slot1', 'sgs.save.slot2', 'sgs.save.slot3'];
  const SAVE_VERSION = 2;
  const MODE_LABELS = { '8p': '八人身份局', '5p': '五人身份局', '1v1': '单挑', '2v2': '2v2', '3v3': '3v3', ddz: '斗地主' };
  let lastSnapshot = null;          // 最近一次“回合开始”快照（手动保存也用它）
  let autoOwner = 0;                // 自动档由哪个会话写入：只有写入它的那一局才能清掉它
  let autoInfo = { status: 'empty' };
  let slotInfo = [{ status: 'empty' }, { status: 'empty' }, { status: 'empty' }];
  let saveNotices = [];
  let autosaveFailed = false;
  let autosaveToastTimer = 0;
  let savesPanelMode = null;        // 'save' | 'load'
  let savesPanelEl = null;
  let pendingSlotAction = null;     // { type:'overwrite'|'delete', slot, until }
  let pendingSlotTimer = 0;

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function formatSaveTime(ms) {
    if (!ms) return '—';
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '—';
    return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function modeLabel(mode) { return MODE_LABELS[mode] || mode || '对局'; }
  // 继续游戏副标题：按可用宽度逐级缩短（先去掉「第」「回合」，再缩模式名，最后只留时间），
  // 日期和时间始终作为一个整体，不拆到两行（7.5）。
  const MODE_LABELS_SHORT = { '8p': '八人', '5p': '五人', '1v1': '单挑', '2v2': '2v2', '3v3': '3v3', ddz: '斗地主' };
  function continueMetaVariants(save) {
    const mode = modeLabel(save && save.mode);
    const short = MODE_LABELS_SHORT[save && save.mode] || mode;
    const m = (save && save.meta) || {};
    const turn = m.turn || 1;
    const time = formatSaveTime(save && save.time);
    return [
      mode + ' · 第 ' + turn + ' 回合 · ' + time,
      mode + ' · ' + turn + ' 回合 · ' + time,
      mode + ' · ' + time,
      short + ' · ' + time,
      time,
    ];
  }
  // 文本已由 CSS 设为 nowrap；这里只在可见且能量到宽度时才降级，隐藏时保留完整文本。
  function fitContinueMeta(el, variants) {
    if (!el) return;
    if (!variants || !variants.length) { el.textContent = ''; return; }
    if (!el.getClientRects().length || el.clientWidth <= 0) { el.textContent = variants[0]; return; }
    for (let i = 0; i < variants.length; i++) {
      el.textContent = variants[i];
      if (el.scrollWidth <= el.clientWidth + 1) return;
    }
    el.textContent = variants[variants.length - 1];
  }
  let continueMetaFitTimer = 0;
  function scheduleContinueMetaFit() {
    if (continueMetaFitTimer) clearTimeout(continueMetaFitTimer);
    continueMetaFitTimer = setTimeout(function () {
      continueMetaFitTimer = 0;
      if (autoInfo.status !== 'ok' || !autoInfo.save) return;
      fitContinueMeta(q('continue-meta'), continueMetaVariants(autoInfo.save));
    }, 60);
  }
  function byteLength(str) {
    try { return new TextEncoder().encode(String(str)).length; }
    catch (e) { return String(str).length * 2; }
  }

  function buildSaveMeta(snap, time) {
    const hs = snap && snap.humanSeat != null ? snap.humanSeat : 0;
    const me = snap && snap.players ? snap.players[hs] : null;
    return {
      mode: snap && snap.mode,
      turn: Math.max(1, Number(snap && snap.turnCount) || 0),
      general: me && me.general ? (SGS_DATA.generalLabel ? SGS_DATA.generalLabel(me.general) : me.general.name) : '—',
      time: time || Date.now(),
      // 身份标记是玩家私有笔记：只进信封 meta，不写 players
      marks: (UI && typeof UI.getSeatMarks === 'function') ? UI.getSeatMarks() : {},
    };
  }

  function makeSaveEnvelope(kind, snap, time) {
    const t = time || Date.now();
    return {
      v: SAVE_VERSION, kind: kind, time: t,
      mode: snap.mode, meta: buildSaveMeta(snap, t), snapshot: snap,
    };
  }

  function safeGetItem(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSetItem(key, raw) {
    try { global.localStorage.setItem(key, raw); return true; } catch (e) { return false; }
  }
  function safeRemoveItem(key) {
    try { global.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  // 返回 { status:'empty'|'ok'|'corrupt', save?, bytes? }
  function readSaveAt(key) {
    const raw = safeGetItem(key);
    if (!raw) return { status: 'empty' };
    let d = null;
    try { d = JSON.parse(raw); } catch (e) { return { status: 'corrupt', bytes: byteLength(raw) }; }
    if (!d || !SGS.validSnapshot(d.snapshot)) {
      return { status: 'corrupt', bytes: byteLength(raw) };
    }
    const snap = d.snapshot;
    return {
      status: 'ok', bytes: byteLength(raw),
      save: {
        v: d.v || 1, kind: d.kind || 'auto', time: Number(d.time) || 0,
        mode: SGS.MODES[d.mode] ? d.mode : snap.mode,
        meta: (d.meta && typeof d.meta === 'object') ? d.meta : buildSaveMeta(snap, Number(d.time) || Date.now()),
        snapshot: snap,
      },
    };
  }

  function writeSaveAt(key, env) {
    let raw = '';
    try { raw = JSON.stringify(env); } catch (e) { return { ok: false, bytes: 0 }; }
    if (!safeSetItem(key, raw)) return { ok: false, bytes: byteLength(raw) };
    return { ok: true, bytes: byteLength(raw) };
  }

  function pushSaveNotice(text) {
    if (text && saveNotices.indexOf(text) < 0) saveNotices.push(text);
  }

  function refreshAutoInfo() {
    const r = readSaveAt(SAVE_AUTO_KEY);
    if (r.status === 'corrupt') { safeRemoveItem(SAVE_AUTO_KEY); autoInfo = { status: 'empty' }; pushSaveNotice('存档损坏，已清除'); }
    else autoInfo = r;
    return autoInfo;
  }

  function refreshSlotInfo(index) {
    const r = readSaveAt(SAVE_SLOT_KEYS[index]);
    if (r.status === 'corrupt') { safeRemoveItem(SAVE_SLOT_KEYS[index]); slotInfo[index] = { status: 'empty' }; pushSaveNotice('存档损坏，已清除'); }
    else slotInfo[index] = r;
    return slotInfo[index];
  }

  function refreshAllSaves() {
    refreshAutoInfo();
    for (let i = 0; i < SAVE_SLOT_KEYS.length; i++) refreshSlotInfo(i);
    updateSaveButtons();
  }

  function updateSaveButtons() {
    const btn = q('btn-continue');
    const meta = q('continue-meta');
    const savesBtn = q('btn-saves');
    const okAuto = autoInfo.status === 'ok' && autoInfo.save;
    const wrap = q('continue-wrap');
    if (wrap) wrap.classList.toggle('is-hidden', !okAuto);
    if (btn) btn.classList.toggle('is-hidden', !okAuto);
    // 有自动档时「继续游戏」是主按钮，开始按钮退为次要并改名
    const startLabel = q('start-label');
    if (startLabel) startLabel.textContent = okAuto ? '开始新对局' : '开始游戏';
    if (meta) {
      meta.classList.toggle('is-hidden', !okAuto);
      if (okAuto) {
        fitContinueMeta(meta, continueMetaVariants(autoInfo.save));
      } else {
        meta.textContent = '';
      }
    }
    const anySlot = slotInfo.some(function (x) { return x.status === 'ok'; });
    if (savesBtn) savesBtn.classList.toggle('is-hidden', !(okAuto || anySlot));
  }

  function showAutoSaveToast(text, isError) {
    // 选将页左上角就是第一张候选卡，成功提示会盖住势力标；失败提示仍要显示
    const st = UI._state && UI._state();
    if (!isError && st && st.screen === 'select') return;
    let el = q('autosave-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'autosave-toast';
      el.className = 'autosave-toast';
      (document.getElementById('app') || document.body).appendChild(el);
    }
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
    el.classList.add('is-on');
    if (autosaveToastTimer) clearTimeout(autosaveToastTimer);
    autosaveToastTimer = setTimeout(function () {
      autosaveToastTimer = 0;
      el.classList.remove('is-on');
    }, isError ? 2600 : 1500);
  }

  function saveAuto(snap, opts) {
    if (!snap) return false;
    const env = makeSaveEnvelope('auto', snap);
    const w = writeSaveAt(SAVE_AUTO_KEY, env);
    if (w.ok) {
      autoInfo = { status: 'ok', save: env, bytes: w.bytes };
      autoOwner = session;
      autosaveFailed = false;
      if (!opts || !opts.silent) showAutoSaveToast('已自动保存');
    } else {
      // 写失败时保留上一次仍可用的自动档信息，不能把已有存档判成不可继续
      if (autosaveFailed) { /* 已在本次失败中提示过 */ }
      if (!autosaveFailed) {
        autosaveFailed = true;
        showAutoSaveToast('自动保存失败：存储空间不足', true);
        UI.toast('自动保存失败：存储空间不足或浏览器限制', true);
      }
    }
    updateSaveButtons();
    return w.ok;
  }

  function clearAuto() {
    safeRemoveItem(SAVE_AUTO_KEY);
    autoInfo = { status: 'empty' };
    lastSnapshot = null;
    updateSaveButtons();
  }

  // 判负 / 结算 / 回主菜单时用：自动档不是本局写的（演示、开局前就退出）就原样保留
  function clearOwnAuto() {
    if (autoOwner === session) clearAuto();
  }

  // 选将阶段的快照不写自动档：旧自动档保留到新局真正开始，「继续游戏」也不会回到选将半途
  function isDraftSnapshot(snap) { return !!(snap && snap.draft && snap.draft.active); }

  function migrateLegacySave() {
    const legacy = readSaveAt(LEGACY_SAVE_KEY);
    if (legacy.status === 'empty') return;
    if (legacy.status === 'corrupt') {
      safeRemoveItem(LEGACY_SAVE_KEY);
      pushSaveNotice('旧存档已损坏，已清除');
      return;
    }
    if (autoInfo.status === 'ok') {
      // 已经有自动档：旧 v1 只做清理，避免反向覆盖新档
      safeRemoveItem(LEGACY_SAVE_KEY);
      return;
    }
    const env = makeSaveEnvelope('auto', legacy.save.snapshot, legacy.save.time || Date.now());
    const w = writeSaveAt(SAVE_AUTO_KEY, env);
    if (w.ok) {
      autoInfo = { status: 'ok', save: env, bytes: w.bytes };
      safeRemoveItem(LEGACY_SAVE_KEY);
    } else {
      pushSaveNotice('旧存档迁移失败：存储空间不足');
    }
  }

  function saveSlotFromSnapshot(slot, snap) {
    const index = Number(slot) - 1;
    if (index < 0 || index >= SAVE_SLOT_KEYS.length) return { ok: false, bytes: 0 };
    if (!snap) return { ok: false, bytes: 0 };
    const env = makeSaveEnvelope('manual', snap);
    const w = writeSaveAt(SAVE_SLOT_KEYS[index], env);
    if (!w.ok) {
      UI.toast('保存失败：存储空间不足或浏览器限制', true);
      return { ok: false, bytes: 0 };
    }
    slotInfo[index] = { status: 'ok', save: env, bytes: w.bytes };
    updateSaveButtons();
    return { ok: true, bytes: w.bytes };
  }

  function deleteSaveSlot(slot) {
    if (slot === 'auto') {
      clearAuto();
      return true;
    }
    const index = Number(slot) - 1;
    if (index < 0 || index >= SAVE_SLOT_KEYS.length) return false;
    safeRemoveItem(SAVE_SLOT_KEYS[index]);
    slotInfo[index] = { status: 'empty' };
    updateSaveButtons();
    return true;
  }

  function saveStats() {
    const slots = SAVE_SLOT_KEYS.map(function (key) {
      const raw = safeGetItem(key);
      return raw ? byteLength(raw) : 0;
    });
    const autoRaw = safeGetItem(SAVE_AUTO_KEY);
    const autoBytes = autoRaw ? byteLength(autoRaw) : 0;
    return { auto: autoBytes, slots: slots, total: autoBytes + slots.reduce(function (a, b) { return a + b; }, 0) };
  }

  function loadAuto() {
    const r = readSaveAt(SAVE_AUTO_KEY);
    if (r.status === 'corrupt') {
      safeRemoveItem(SAVE_AUTO_KEY);
      autoInfo = { status: 'empty' };
      updateSaveButtons();
      UI.toast('存档损坏，已清除', true);
      return;
    }
    if (r.status !== 'ok') { UI.toast('没有可继续的存档', true); return; }
    loadGame(r.save, SAVE_AUTO_KEY);
  }

  function loadSlot(slot) {
    const index = Number(slot) - 1;
    if (index < 0 || index >= SAVE_SLOT_KEYS.length) return;
    const key = SAVE_SLOT_KEYS[index];
    const r = readSaveAt(key);
    if (r.status === 'corrupt') {
      safeRemoveItem(key);
      slotInfo[index] = { status: 'empty' };
      updateSaveButtons();
      pushSaveNotice('存档损坏，已清除');
      UI.toast('存档损坏，已清除', true);
      return;
    }
    if (r.status !== 'ok') { UI.toast('该槽位没有存档', true); return; }
    loadGame(r.save, key);
  }

  function loadGame(save, sourceKey) {
    if (!save || !save.snapshot) { UI.toast('没有可继续的存档', true); return; }
    const snap = save.snapshot;
    session += 1;
    const mySession = session;
    const n = (snap.players || []).length || 2;
    menu.mode = save.mode || snap.mode || '8p';
    if (Array.isArray(snap.packs)) {
      menu.packs = snap.packs.filter(function (p) { return ALL_PACKS.indexOf(p) >= 0; });
    }
    // 「再来一局」按读入的这一局来开：不再沿用上次的演示标记，双将 / 将池 / 牌堆跟随存档
    if (snap.dual != null && dualAllowedMode(menu.mode)) menu.dualModes[menu.mode] = !!snap.dual;
    if (snap.dualGod != null) menu.dualGod = !!snap.dualGod;
    if (snap.duelPool) menu.duelPool = snap.duelPool;
    if (snap.cardPack && menu.mode !== 'ddz' && menu.mode !== '1v1') menu.cardPack = snap.cardPack;
    lastStart = { demo: false };
    updateMenuUI();
    trusteeship = false;
    battleBgmOn = false;
    try { UI.setTrust(false); } catch (e) { /* ignore */ }
    let game = null;
    loadLordHistories();
    game = new SGS.Game({
      mode: menu.mode,
      dual: snap.dual != null ? !!snap.dual : (isDualMode(menu.mode) && dualAllowedMode(menu.mode)),
      dualGod: snap.dualGod != null ? !!snap.dualGod : !!menu.dualGod,
      cardPack: snap.cardPack || menu.cardPack,
      packs: (snap.packs || menu.packs).slice(),
      paceFactor: paceCfg(menu.pace).pause,
      mulligan: false,
      seed: snap.seed,
      humanSeat: snap.humanSeat == null ? 0 : snap.humanSeat,
      agents: [],
      ...lordHistoryOpts(true, menu.mode),
      onUpdate: function (g) {
        if (mySession !== session) return;
        if (g.over) global.SGS_RECORD.add(g, menu.aiLevel); // 先记战绩，结算页要显示累计
        try { UI.render(g); } catch (err) { console.error(err); UI.showError(err); }
        if (g.started && !battleBgmOn) {
          battleBgmOn = true;
          try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('battle'); } catch (e) { /* ignore */ }
        }
        if (g.over) clearOwnAuto();
      },
      onSnapshot: function (s) {
        if (mySession !== session || isDraftSnapshot(s)) return;
        lastSnapshot = s;
        saveAuto(s);
      },
    });
    game.agents = buildAgents(game, n, {}, mySession, paceCfg(menu.pace).ai);
    try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('battle'); } catch (e) { /* ignore */ }
    UI.bindGame(game);
    try {
      game.restore(snap);
    } catch (e) {
      console.error('[SGS] 读档失败', e);
      if (sourceKey) safeRemoveItem(sourceKey);
      if (sourceKey === SAVE_AUTO_KEY) autoInfo = { status: 'empty' };
      else if (sourceKey) {
        const idx = SAVE_SLOT_KEYS.indexOf(sourceKey);
        if (idx >= 0) slotInfo[idx] = { status: 'empty' };
      }
      updateSaveButtons();
      UI.toast('存档损坏，无法继续', true);
      UI.showScreen('menu');
      return;
    }
    if (save.meta && save.meta.marks && UI.applySeatMarks) {
      try { UI.applySeatMarks(save.meta.marks); } catch (e) { /* 标记恢复失败不影响读档 */ }
    }
    UI.render(game);
    // 手动档读入后，自动档从这一局继续滚动；同时让 lastSnapshot 立即可用
    lastSnapshot = game.snapshot();
    saveAuto(lastSnapshot, { silent: true });
    game.resume().then(function () {
      if (mySession !== session) return;
      UI.render(game);
    }).catch(function (err) {
      if (mySession !== session) return;
      console.error('[SGS] 读档异常', err);
      UI.showError(err);
    });
  }

  /* ============================================================
     存档面板（保存 / 读取）
     ============================================================ */
  function ensureSavesPanel() {
    if (savesPanelEl && document.body.contains(savesPanelEl)) return savesPanelEl;
    const el = document.createElement('div');
    el.id = 'saves-panel';
    el.className = 'saves-panel';
    el.innerHTML =
      '<div class="saves-mask" data-saves-close="1"></div>' +
      '<div class="saves-dialog" role="dialog" aria-modal="true" aria-labelledby="saves-title">' +
      '  <div class="saves-head"><h3 id="saves-title">存档</h3>' +
      '    <button id="saves-close" class="saves-x" type="button" aria-label="关闭">×</button></div>' +
      '  <p class="saves-sub" id="saves-sub"></p>' +
      '  <div class="saves-list" id="saves-list"></div>' +
      '  <div class="saves-foot"><button id="saves-cancel" class="btn btn-outline" type="button">关闭</button></div>' +
      '</div>';
    document.body.appendChild(el);
    el.addEventListener('click', onSavesPanelClick);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && savesPanelMode) { closeSavesPanel(); }
    });
    savesPanelEl = el;
    return el;
  }

  function saveRowHTML(slot, name, info) {
    const ok = info && info.status === 'ok' && info.save;
    let meta = '空槽位';
    if (ok) {
      const m = info.save.meta || {};
      meta = modeLabel(info.save.mode) + ' · 第 ' + (m.turn || 1) + ' 回合 · ' + (m.general || '—') +
        ' · ' + formatSaveTime(info.save.time) + ' · ' + Math.max(1, Math.round((info.bytes || 0) / 1024)) + 'KB';
    } else if (info && info.status === 'corrupt') {
      meta = '存档损坏';
    }
    const pending = pendingSlotAction && String(pendingSlotAction.slot) === String(slot);
    let acts = '';
    if (savesPanelMode === 'save') {
      if (slot !== 'auto') {
        acts = '<button type="button" class="saves-btn primary" data-act="save" data-slot="' + slot + '">' +
          (ok ? (pending && pendingSlotAction.type === 'overwrite' ? '确认覆盖' : '覆盖保存') : '保存') + '</button>';
      }
    } else if (ok) {
      acts = '<button type="button" class="saves-btn" data-act="load" data-slot="' + slot + '">读取</button>' +
        '<button type="button" class="saves-btn danger" data-act="delete" data-slot="' + slot + '">' +
        (pending && pendingSlotAction.type === 'delete' ? '确认删除' : '删除') + '</button>';
    }
    return '<div class="save-row' + (ok ? '' : ' is-empty') + '" data-slot="' + slot + '">' +
      '<div class="save-main"><b>' + name + '</b><span>' + meta + '</span></div>' +
      '<div class="save-acts">' + acts + '</div></div>';
  }

  function renderSavesPanel() {
    const el = ensureSavesPanel();
    if (!el) return;
    const isSave = savesPanelMode === 'save';
    const title = el.querySelector('#saves-title');
    const sub = el.querySelector('#saves-sub');
    const list = el.querySelector('#saves-list');
    if (title) title.textContent = isSave ? '保存进度' : '读取存档';
    if (sub) sub.textContent = isSave
      ? '保存的是本回合开始时的进度；覆盖已有槽位需要再次确认。'
      : '可读取自动存档或任意手动槽位；删除需要再次确认。';
    let html = '';
    if (!isSave) html += saveRowHTML('auto', '自动存档', autoInfo);
    for (let i = 0; i < SAVE_SLOT_KEYS.length; i++) html += saveRowHTML(String(i + 1), '槽位 ' + (i + 1), slotInfo[i]);
    if (list) list.innerHTML = html;
    el.classList.add('is-open');
  }

  function openSavesPanel(mode) {
    savesPanelMode = mode === 'save' ? 'save' : 'load';
    pendingSlotAction = null;
    if (pendingSlotTimer) { clearTimeout(pendingSlotTimer); pendingSlotTimer = 0; }
    const before = saveNotices.length;
    refreshAllSaves();
    if (saveNotices.length > before) {
      const notice = saveNotices[saveNotices.length - 1];
      saveNotices = [];
      try { UI.toast(notice, true); } catch (e) { /* ignore */ }
    }
    renderSavesPanel();
    const close = savesPanelEl && savesPanelEl.querySelector('#saves-close');
    if (close && close.focus) { try { close.focus(); } catch (e) { /* ignore */ } }
  }

  function closeSavesPanel() {
    if (savesPanelEl) savesPanelEl.classList.remove('is-open');
    savesPanelMode = null;
    pendingSlotAction = null;
    if (pendingSlotTimer) { clearTimeout(pendingSlotTimer); pendingSlotTimer = 0; }
  }

  function setPendingSlotAction(type, slot) {
    pendingSlotAction = { type: type, slot: slot, until: Date.now() + 4000 };
    if (pendingSlotTimer) clearTimeout(pendingSlotTimer);
    pendingSlotTimer = setTimeout(function () {
      pendingSlotTimer = 0;
      pendingSlotAction = null;
      if (savesPanelMode) renderSavesPanel();
    }, 4000);
    renderSavesPanel();
  }

  function onSavesPanelClick(e) {
    if (e.target.closest && e.target.closest('[data-saves-close],#saves-close,#saves-cancel')) {
      closeSavesPanel();
      return;
    }
    const btn = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    const act = btn.dataset.act;
    const slot = btn.dataset.slot;
    if (act === 'load') {
      closeSavesPanel();
      if (slot === 'auto') loadAuto(); else loadSlot(Number(slot));
      return;
    }
    if (act === 'save') {
      const idx = Number(slot) - 1;
      const occupied = slotInfo[idx] && slotInfo[idx].status === 'ok';
      const armed = pendingSlotAction && pendingSlotAction.type === 'overwrite' && String(pendingSlotAction.slot) === String(slot);
      if (occupied && !armed) { setPendingSlotAction('overwrite', slot); return; }
      if (!lastSnapshot) { UI.toast('本回合刚开始，暂无可保存进度', true); return; }
      const r = saveSlotFromSnapshot(Number(slot), lastSnapshot);
      if (r.ok) {
        pendingSlotAction = null;
        UI.toast('已保存到槽位 ' + slot + '（本回合开始进度）');
        renderSavesPanel();
      }
      return;
    }
    if (act === 'delete') {
      const armed = pendingSlotAction && pendingSlotAction.type === 'delete' && String(pendingSlotAction.slot) === String(slot);
      if (!armed) { setPendingSlotAction('delete', slot); return; }
      pendingSlotAction = null;
      deleteSaveSlot(slot);
      UI.toast(slot === 'auto' ? '已删除自动存档' : ('已删除槽位 ' + slot));
      renderSavesPanel();
    }
  }

  function bindMenu() {
    const segMode = q('seg-mode');
    const segDeck = q('seg-deck');
    const segPacks = q('seg-packs');

    if (segMode) {
      segMode.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-mode]');
        if (!btn) return;
        menu.mode = btn.dataset.mode;
        saveMenuSettings();
        updateMenuUI();
      });
    }
    if (segDeck) {
      segDeck.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-deck]');
        if (!btn) return;
        menu.cardPack = btn.dataset.deck;
        saveMenuSettings();
        updateMenuUI();
      });
    }
    const segDuel = q('seg-duel-pool');
    if (segDuel) {
      segDuel.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-duel]');
        if (!btn) return;
        menu.duelPool = btn.dataset.duel;
        saveMenuSettings();
        updateMenuUI();
      });
    }
    const segDual = q('seg-dual');
    if (segDual) {
      segDual.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-dual]');
        if (!btn) return;
        if (!dualAllowedMode(menu.mode)) return;
        menu.dualModes[menu.mode] = btn.dataset.dual === 'on';
        writeSettings({ dualModes: menu.dualModes });
        updateMenuUI();
      });
    }
    const dualGodToggle = q('toggle-dual-god');
    if (dualGodToggle) {
      dualGodToggle.addEventListener('change', function () {
        menu.dualGod = !!dualGodToggle.checked;
        writeSettings({ dualGod: menu.dualGod });
        updateMenuUI();
      });
    }
    const segAI = q('seg-ai');
    if (segAI) {
      segAI.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-ai]');
        if (!btn) return;
        menu.aiLevel = btn.dataset.ai;
        saveMenuSettings();
        updateMenuUI();
      });
    }
    const segPace = q('seg-pace');
    if (segPace) {
      segPace.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-pace]');
        if (!btn) return;
        menu.pace = btn.dataset.pace;
        writeSettings({ pace: menu.pace });
        updateMenuUI();
      });
    }
    const segMute = q('seg-mute');
    if (segMute) {
      segMute.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-mute]');
        if (btn) applyMute(btn.dataset.mute === 'on', true);
      });
    }
    if (segPacks) {
      segPacks.addEventListener('click', function (e) {
        const btn = e.target.closest('[data-pack]');
        if (!btn) return;
        const pack = btn.dataset.pack;
        const i = menu.packs.indexOf(pack);
        if (i >= 0) {
          if (menu.packs.length <= 1) {
            UI.toast('至少保留一个武将包', true);
            return;
          }
          menu.packs.splice(i, 1);
        } else {
          menu.packs.push(pack);
          menu.packs.sort(function (a, b) { return ALL_PACKS.indexOf(a) - ALL_PACKS.indexOf(b); });
        }
        saveMenuSettings();
        updateMenuUI();
      });
    }

    const extrasToggle = q('toggle-extras');
    if (extrasToggle) {
      extrasToggle.addEventListener('change', function () {
        const at = menu.packs.indexOf(EXTRA_PACK);
        if (this.checked) {
          if (at < 0) menu.packs.push(EXTRA_PACK);
        } else if (at >= 0) {
          menu.packs.splice(at, 1);
        }
        menu.packs.sort(function (a, b) { return ALL_PACKS.indexOf(a) - ALL_PACKS.indexOf(b); });
        saveMenuSettings();
        updateMenuUI();
      });
    }

    const btnSelectBack = q('btn-select-back');
    if (btnSelectBack) {
      btnSelectBack.addEventListener('click', function () {
        // 选将详情浮层打开时，返回键先关浮层（再按一次才回主菜单）
        const det = document.getElementById('select-detail-root');
        if (det && det.firstChild && UI.closeSelectDetail) { UI.closeSelectDetail(); return; }
        session += 1;
        try { UI.answerPending(null); } catch (e) { /* ignore */ }
        try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('menu'); } catch (e) { /* ignore */ }
        UI.showScreen('menu');
      });
    }
    q('btn-start').addEventListener('click', function () { startGame({ demo: false }); });
    q('btn-demo').addEventListener('click', function () { startGame({ demo: true, speed: 300 }); });
    const menuLeft = document.querySelector('#screen-menu .b5-left');
    if (menuLeft) menuLeft.addEventListener('scroll', scheduleMenuScrollHint, { passive: true });
    const adv = document.querySelector('#screen-menu .b5-adv');
    if (adv) adv.addEventListener('toggle', function () {
      // 小屏展开后把面板滚到眼前，不用自己找
      if (adv.open && menuLeft && menuLeft.scrollHeight > menuLeft.clientHeight + 12) adv.scrollIntoView({ block: 'start' });
      scheduleMenuScrollHint();
    });
    const btnSaves = q('btn-saves');
    if (btnSaves) btnSaves.addEventListener('click', function () { openSavesPanel('load'); });
    q('btn-record').addEventListener('click', global.SGS_RECORD.open);
  }

  /* 左列放不下时提示「下面还有」，滑到底就收起（scrollHeight 在下一帧才稳定） */
  function scheduleMenuScrollHint() {
    if (!global.requestAnimationFrame) return;
    global.requestAnimationFrame(function () {
      const box = document.querySelector('#screen-menu .b5-left');
      const hint = q('menu-scroll-hint');
      if (box && hint) hint.classList.toggle('is-on', box.scrollHeight - box.clientHeight - box.scrollTop > 12);
    });
  }

  function updateMenuUI() {
    const segMode = q('seg-mode');
    if (segMode) {
      Array.prototype.forEach.call(segMode.querySelectorAll('[data-mode]'), function (b) {
        b.classList.toggle('is-on', b.dataset.mode === menu.mode);
      });
    }
    const segDeck = q('seg-deck');
    if (segDeck) {
      Array.prototype.forEach.call(segDeck.querySelectorAll('[data-deck]'), function (b) {
        b.classList.toggle('is-on', b.dataset.deck === menu.cardPack);
      });
    }
    const segPacks = q('seg-packs');
    if (segPacks) {
      Array.prototype.forEach.call(segPacks.querySelectorAll('[data-pack]'), function (b) {
        b.classList.toggle('is-on', menu.packs.indexOf(b.dataset.pack) >= 0);
      });
    }
    const extrasOn = menu.packs.indexOf(EXTRA_PACK) >= 0;
    const extrasToggle = q('toggle-extras');
    if (extrasToggle) extrasToggle.checked = extrasOn;
    const extrasTitle = q('extras-title');
    if (extrasTitle) extrasTitle.textContent = extrasOn ? '变体扩展（已开启）' : '变体扩展（默认关闭）';
    const extrasStatus = q('extras-status');
    if (extrasStatus) {
      const extrasCount = D.GENERALS.filter(function (g) { return g.pack === EXTRA_PACK; }).length;
      extrasStatus.textContent = extrasOn
        ? (extrasCount ? ('已加入将池 · 当前 ' + extrasCount + ' 名变体武将') : '已加入将池 · 等待变体武将数据')
        : '开启后加入 30 名变体武将';
    }
    const segPace = q('seg-pace');
    if (segPace) {
      Array.prototype.forEach.call(segPace.querySelectorAll('[data-pace]'), function (b) {
        b.classList.toggle('is-on', b.dataset.pace === menu.pace);
      });
    }
    const segAI = q('seg-ai');
    if (segAI) {
      Array.prototype.forEach.call(segAI.querySelectorAll('[data-ai]'), function (b) {
        b.classList.toggle('is-on', b.dataset.ai === menu.aiLevel);
      });
    }
    // 双将开关：斗地主固定显示说明；只有身份局显示神将子开关
    const dualMode = dualAllowedMode(menu.mode);
    const dualOn = !!menu.dualModes[menu.mode];
    const rowDual = q('row-dual');
    if (rowDual) rowDual.classList.toggle('is-hidden', menu.mode === 'ddz');
    const rowDualDdz = q('row-dual-ddz');
    if (rowDualDdz) rowDualDdz.classList.toggle('is-hidden', menu.mode !== 'ddz');
    const segDual = q('seg-dual');
    if (segDual) {
      Array.prototype.forEach.call(segDual.querySelectorAll('[data-dual]'), function (b) {
        b.classList.toggle('is-on', b.dataset.dual === (dualOn ? 'on' : 'off'));
        b.disabled = !dualMode;
      });
    }
    const rowDualGod = q('row-dual-god');
    const dualIdentity = menu.mode === '5p' || menu.mode === '8p';
    if (rowDualGod) rowDualGod.classList.toggle('is-hidden', !(dualIdentity && dualOn));
    const dualGodToggle = q('toggle-dual-god');
    if (dualGodToggle) dualGodToggle.checked = !!menu.dualGod;
    const dualTitle = q('dual-title');
    if (dualTitle) dualTitle.textContent = dualOn ? '双将（已开启）' : '双将（默认关闭）';
    const dualStatus = q('dual-status');
    if (dualStatus) {
      dualStatus.textContent = (menu.mode === '1v1' || menu.mode === '2v2' || menu.mode === '3v3')
        ? '单挑/2v2/3v3：5 选 2，体力固定 4（3+3 为 3），禁用神将于吉吕蒙'
        : (dualOn ? '身份局：双明将，主公/其他角色各选 2 张，可交换主副' : '身份局：双明将，默认关闭');
    }

    // 1v1 / 3v3 使用独立将池，武将包勾选对它们无效：隐藏武将包行，避免误导
    const rowPacks = q('row-packs');
    const independentPool = menu.mode === '1v1' || menu.mode === '3v3';
    if (rowPacks) rowPacks.classList.toggle('is-hidden', independentPool);
    const rowIndependent = q('row-independent');
    if (rowIndependent) rowIndependent.classList.toggle('is-hidden', !independentPool);
    const independentHint = q('independent-hint');
    if (independentHint) {
      // N（复核12）：新1V1 为近似口径，用户 2026-12-04 决定接受，需在说明行明确告知。
      independentHint.textContent = menu.mode === '1v1'
        ? ('1v1 使用独立将池（经典/新1V1/全武将），不受武将包影响' +
          (menu.duelPool === 'new1v1' ? '。部分武将使用标准版技能，与官方新1V1 版本不完全相同' : ''))
        : '3v3 使用欢乐33 独立将池，不受武将包影响';
    }
    scheduleMenuScrollHint();
    const rowDuel = q('row-duel-pool');
    if (rowDuel) rowDuel.classList.toggle('is-hidden', menu.mode !== '1v1');
    const segDuel = q('seg-duel-pool');
    if (segDuel) {
      Array.prototype.forEach.call(segDuel.querySelectorAll('[data-duel]'), function (b) {
        b.classList.toggle('is-on', b.dataset.duel === menu.duelPool);
      });
    }
    const n = menu.mode === '8p' ? 8 : (menu.mode === '5p' ? 5 : (menu.mode === '1v1' ? 2 : (menu.mode === '2v2' ? 4 : (menu.mode === '3v3' ? 6 : 3))));
    const total = D.GENERALS.filter(function (g) { return menu.packs.indexOf(g.pack) >= 0; }).length;
    const ddz = menu.mode === 'ddz';
    const team = menu.mode === '2v2' || menu.mode === '3v3';
    // 候选数直接走引擎的同一套规则（含双将统一 5 选 2、独立将池、牌池不足降档），不在这里另写一份。
    const previewGame = new SGS.Game({
      mode: menu.mode,
      packs: menu.packs.slice(),
      dual: dualOn && dualAllowedMode(menu.mode),
      dualGod: !!menu.dualGod,
      duelPool: menu.duelPool,
      cardPack: menu.cardPack,
    });
    const per = previewGame.previewDraftPer();
    const logoSub = q('logo-sub');
    if (logoSub) logoSub.textContent = '身份局 · 标准与军争牌堆 · ' + total + ' 名武将';
    const note = q('menu-note');
    if (note) {
      const modeText = ddz ? '斗地主 1v2 · 每人 ' : (menu.mode === '1v1' ? '单挑 · 每人 ' : (n + ' 人' + (team ? (menu.mode === '2v2' ? ' 2v2' : ' 3v3') : '局') + '每人 '));
      const deckText = (menu.mode === '1v1' || ddz) ? (ddz ? '斗地主专属 108 张（固定）' : '军争剪裁 108 张（固定）') : (menu.cardPack === 'full' ? '标准+军争 160 张' : '标准 108 张');
      const poolText = menu.mode === '1v1'
        ? (' · 1v1 将池：' + (menu.duelPool === 'classic' ? '经典' : (menu.duelPool === 'new1v1' ? '新1V1（46/50，基础技能近似）' : '全武将')))
        : (menu.mode === '3v3' ? ' · 3v3 将池：欢乐33' : '');
      const head = independentPool
        ? ('独立将池（不受武将包影响）')
        : ('已选 ' + menu.packs.length + ' 个武将包 · ' + total + ' 名武将');
      // 身份局（复核10 U1）：per 是「主公选完后其他角色」的张数；双将另有主公第二步候选数。
      const identityDraft = menu.mode === '5p' || menu.mode === '8p';
      const subPer = previewGame.previewLordSubPer();
      const perText = per + ' 张候选' + (identityDraft
        ? (dualOn ? '（其他角色；主公第二步 ' + subPer + ' 张）' : '（其他角色）')
        : '');
      note.textContent = head + ' · ' + modeText + perText + ' · 牌堆 ' + deckText + ' · 节奏 ' +
        ({ slow: '慢', normal: '标准', fast: '快' }[menu.pace] || '标准') + ' · AI ' +
        ({ easy: '简单', normal: '普通', hard: '困难' }[menu.aiLevel] || '普通') + poolText + (extrasOn ? ' · 扩展已开启' : '') + (dualOn && menu.mode !== 'ddz' ? ' · 双将' + (dualIdentity && menu.dualGod ? '（神将副将）' : '') : '');
    }
    const deckRow = q('row-deck');
    const deckBtns = document.querySelectorAll('#seg-deck [data-deck]');
    const duel = menu.mode === '1v1';
    const deckLocked = duel || ddz;
    if (deckRow) {
      deckRow.classList.toggle('is-off', deckLocked);
      deckRow.setAttribute('data-lock', menu.mode === 'ddz' ? '（斗地主固定）' : (duel ? '（单挑固定）' : ''));
    }
    Array.prototype.forEach.call(deckBtns, function (b) { b.disabled = deckLocked; });
    const start = q('btn-start');
    const demo = q('btn-demo');
    const enough = ddz ? total >= n * 3 : total >= n;
    if (start) start.disabled = !enough;
    if (demo) demo.disabled = !enough;
    if (!enough && note) note.textContent = ddz ? '斗地主至少需要 ' + (n * 3) + ' 名武将，请多选武将包' : ('当前武将包不足以支撑 ' + n + ' 人局，请多选武将包');
  }

  /* ============================================================
     对局启动
     ============================================================ */
  function buildAgents(game, n, opts, mySession, speed) {
    const agents = [];
    const humanAI = new SGS.AI(game, 0, { speed: Math.max(320, Math.round((speed || 1000) * 0.35)), aiLevel: menu.aiLevel });
    currentAI = humanAI;
    for (let seat = 0; seat < n; seat++) {
      if (seat === 0 && !opts.demo) agents.push(humanAgent(mySession, humanAI));
      else if (seat === 0 && opts.demo) agents.push(demoAgent(game, mySession, opts, speed));
      else agents.push(new SGS.AI(game, seat, { speed: speed, aiLevel: menu.aiLevel }));
    }
    return agents;
  }

  function startGame(opts) {
    opts = opts || {};
    session += 1;
    const mySession = session;
    const n = menu.mode === '8p' ? 8 : (menu.mode === '5p' ? 5 : (menu.mode === '1v1' ? 2 : (menu.mode === '2v2' ? 4 : (menu.mode === '3v3' ? 6 : 3))));
    const seed = (opts.seed != null && !isNaN(opts.seed)) ? Number(opts.seed) : (Date.now() & 0x7fffffff);
    lastStart = {
      demo: !!opts.demo,
      fast: !!opts.fast,
      freeze: opts.freeze || null,
      speed: opts.speed,
      seed: null,
      preview: opts.preview || null,
    };

    trusteeship = false;
    battleBgmOn = false;
    try { UI.setTrust(false); } catch (e) { /* ignore */ }
    // 演示完全不读写玩家存档；正常新游戏到第一次对局快照才覆盖自动档，
    // 只进选将页就返回时旧自动档仍在。手动槽位一律保留。
    demoSession = opts.demo ? mySession : 0;
    lastSnapshot = null;
    loadLordHistories();
    const game = new SGS.Game({
      mode: menu.mode,
      dual: isDualMode(menu.mode) && dualAllowedMode(menu.mode),
      dualGod: !!menu.dualGod,
      cardPack: menu.mode === 'ddz' ? 'full' : menu.cardPack,
      packs: menu.packs.slice(),
      paceFactor: opts.demo ? 0.45 : paceCfg(menu.pace).pause,
      // 默认 false（玩家没有手气卡）；只有 URL ?mulligan=1 显式开启时，正常新开局才传入 true
      mulligan: !opts.demo && mulliganOptIn,
      duelPool: menu.duelPool,
      seed: seed,
      humanSeat: 0,
      agents: [],
      ...lordHistoryOpts(!opts.demo, menu.mode),
      onUpdate: function (g) {
        if (mySession !== session) return;
        if (g.over && !opts.demo) global.SGS_RECORD.add(g, menu.aiLevel);
        try { UI.render(g); } catch (err) { console.error(err); UI.showError(err); }
        if (g.started && !battleBgmOn) {
          battleBgmOn = true;
          try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('battle'); } catch (e) { /* ignore */ }
        }
        if (g.over && !opts.demo) clearOwnAuto();
      },
      onSnapshot: function (snap) {
        if (mySession !== session) return;
        if (opts.demo || isDraftSnapshot(snap)) return; // 自动演示不写任何存档；选将半途也不写
        lastSnapshot = snap;
        saveAuto(snap);
      },
    });

    const speed = (opts.speed != null && !isNaN(opts.speed)) ? Number(opts.speed) : (opts.demo ? 300 : paceCfg(menu.pace).ai);
    if (opts.fast) {
      // 截图/调试专用：跳过引擎演出停顿，让真实对局快速跑到终局
      game.pause = function () { return Promise.resolve(); };
    }
    game.agents = buildAgents(game, n, opts, mySession, speed);
    if (global.SGS_AUDIO && global.SGS_AUDIO.preloadGenerals) {
      setTimeout(function () {
        try {
          const ids = (game.players || []).map(function (p) { return p.general && p.general.id; }).filter(Boolean);
          global.SGS_AUDIO.preloadGenerals(ids);
        } catch (e) { /* ignore */ }
      }, 800);
    }

    UI.bindGame(game);
    UI.render(game);

    game.start().then(function () {
      if (mySession !== session) return;
      UI.render(game);
    }).catch(function (err) {
      if (mySession !== session) return;
      console.error('[SGS] 对局异常', err);
      UI.showError(err);
    });
  }

  function humanAgent(mySession, ai) {
    return {
      exportMemory: function () { return ai ? ai.exportMemory() : null; }, // 托管时替玩家出牌的电脑，记忆也随存档走
      importMemory: function (m) { if (ai) ai.importMemory(m); },
      decide: function (req) {
        if (mySession !== session) return Promise.resolve(null);
        const askHuman = function () {
          return new Promise(function (resolve) { UI.request(req, resolve); });
        };
        if (trusteeship && ai) {
          return Promise.resolve(ai.decide(req)).then(function (a) {
            // AI 思考期间玩家取消了托管：这一步交还给玩家
            return (mySession === session && !trusteeship) ? askHuman() : a;
          });
        }
        return askHuman();
      },
    };
  }

  function demoAgent(game, mySession, opts, speed) {
    const ai = new SGS.AI(game, 0, { speed: speed, aiLevel: menu.aiLevel });
    let frozen = false;
    return {
      decide: function (req) {
        if (mySession !== session) return Promise.resolve(null);
        if (!frozen && opts.freeze && req.type === opts.freeze && req.player && req.player.seat === 0) {
          frozen = true;
          UI.freeze(req);
          if (opts.preview) UI.preview(opts.preview);
          return new Promise(function () { /* 冻结画面用于截图 */ });
        }
        return ai.decide(req);
      },
    };
  }

  /* ============================================================
     查询参数（截图 / 调试）
     ============================================================ */
  function readParams() {
    const params = new URLSearchParams(global.location.search);
    if (params.has('mode')) {
      const mode = params.get('mode');
      menu.mode = ['5p', '1v1', '2v2', '3v3', 'ddz'].indexOf(mode) >= 0 ? mode : '8p';
    }
    if (params.has('deck')) {
      menu.cardPack = params.get('deck') === 'standard' ? 'standard' : 'full';
    }
    if (params.has('pace')) {
      const pace = params.get('pace');
      if (PACE_MS[pace]) menu.pace = pace;
    }
    if (params.has('packs')) {
      const list = params.get('packs').split(',').map(function (s) { return s.trim(); })
        .filter(function (s) { return ALL_PACKS.indexOf(s) >= 0; });
      if (list.length) menu.packs = list;
    }
    // 调试/截图入口：?dual=1 打开当前模式双将，便于 ?screen=select 直接复现选将页。
    if (params.get('dual') === '1' && dualAllowedMode(menu.mode)) menu.dualModes[menu.mode] = true;
    if (params.get('dualGod') === '1') menu.dualGod = true;
    if (params.get('mulligan') === '1') mulliganOptIn = true;
    updateMenuUI();

    const seed = params.has('seed') ? Number(params.get('seed')) : undefined;
    const speed = params.has('speed') ? Number(params.get('speed')) : undefined;
    const preview = params.get('preview') || null;

    if (params.has('demo')) {
      const freeze = params.get('freeze') || null;
      startGame({
        demo: true,
        freeze: freeze,
        preview: preview,
        seed: seed,
        speed: speed == null ? 300 : speed,
        fast: params.has('fast'),
      });
      return true;
    }
    if (params.get('screen') === 'select') {
      startGame({ demo: false, seed: seed, speed: speed });
      return true;
    }
    if (params.get('screen') === 'game') {
      startGame({ demo: true, freeze: 'play', preview: preview, seed: seed, speed: speed == null ? 0 : speed });
      return true;
    }
    if (params.get('screen') === 'result') {
      startGame({ demo: true, seed: seed, speed: speed == null ? 0 : speed, fast: true });
      return true;
    }
    return false;
  }

  // 手动暂停统一入口：冻结引擎/读秒，保留 BGM（不变量 4）
  function pauseGame() {
    const st = UI._state && UI._state();
    if (!st || !st.game || !st.game.started || st.game.over) return;
    if (global.SGS_APP_PAUSE) global.SGS_APP_PAUSE(true, { keepAudio: true });
  }

  /* ============================================================
     入口
     ============================================================ */
  function boot() {
    const bootParams = new URLSearchParams(global.location.search);
    if (bootParams.has('nofx')) document.body.classList.add('no-anim');
    UI.init({
      onPause: pauseGame,
      onQuit: function () {
        if (UI._state && UI._state().game && !UI._state().game.over) {
          const demo = demoSession === session;
          UI.confirmDialog(demo ? '结束演示，返回主菜单？' : '退出本局将判负，确定返回主菜单？', function () {
            clearOwnAuto(); // 判负退出只清本局的自动档，手动槽位保留
            UI.surrender();
            session += 1;
            UI.showScreen('menu');
            try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('menu'); } catch (e) { /* ignore */ }
          }, { okText: demo ? '结束演示' : '退出', danger: !demo });
          return;
        }
        session += 1;
        try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('menu'); } catch (e) { /* ignore */ }
        UI.showScreen('menu');
      },
      onSave: function () {
        if (!lastSnapshot) { UI.toast('本回合刚开始，暂无可保存进度', true); return; }
        openSavesPanel('save');
      },
      onContinue: function () { loadAuto(); },
      onSurrender: function () {
        UI.confirmDialog(demoSession === session ? '结束这局演示？' : '确定投降？本局将判负。', function () {
          clearOwnAuto(); // 投降判负只清本局的自动档，手动槽位保留
          UI.surrender();
        }, { okText: demoSession === session ? '结束演示' : '投降', danger: true });
      },
      onTrust: function () {
        trusteeship = !trusteeship;
        UI.setTrust(trusteeship);
        UI.toast(trusteeship ? '已开启托管，AI 将代你行动' : '已取消托管');
        if (trusteeship) {
          const st = UI._state && UI._state();
          const asked = st && st.pending;
          const req = asked && asked.req;
          if (req) {
            /* 让当前等待中的请求由 AI 立即处理 */
            const ans = currentAI ? currentAI.decide(req) : null;
            Promise.resolve(ans).then(function (a) {
              // 期间取消了托管、或请求已经换了：这个答案作废
              if (!trusteeship || UI._state().pending !== asked) return;
              try { UI.answerPending(a); } catch (e) { /* ignore */ }
            });
          }
        }
      },
      getPace: function () { return menu.pace; },
      onPaceChange: function (pace) {
        if (!PACE_MS[pace]) return;
        menu.pace = pace;
        updateMenuUI();
        // 当前对局已在行动的 AI：即时更新间隔
        try {
          const st = UI._state && UI._state();
          const g = st && st.game;
          if (g && g.agents) {
            const cfg = paceCfg(pace);
            if (typeof g.paceFactor === 'number') g.paceFactor = cfg.pause;
            g.agents.forEach(function (a) {
              if (a && typeof a.speed === 'number') a.speed = cfg.ai;
            });
            if (currentAI && typeof currentAI.speed === 'number') currentAI.speed = cfg.trust;
          }
        } catch (e) { /* ignore */ }
      },
      onAgain: function () {
        const prev = lastStart || { demo: false };
        if (prev.demo) {
          startGame({ demo: true, speed: 300, seed: undefined });
        } else {
          startGame({ demo: false, seed: undefined });
        }
      },
      onHome: function () {
        clearOwnAuto(); // 对局结束回主菜单：只清本局的自动档
        session += 1;
        try { if (global.SGS_AUDIO) global.SGS_AUDIO.playBgm('menu'); } catch (e) { /* ignore */ }
        UI.showScreen('menu');
      },
    });

    global.SGS_BACK = function () {
      try {
        const st = UI._state();
        if (!st) return false;
        const d = global.document;
        if (!d) return false;
        // 存档面板最上层，先关闭
        if (savesPanelMode) { closeSavesPanel(); return true; }
        if (global.SGS_RECORD.close()) return true;
        if (global.SGS_HERO && global.SGS_HERO.close()) return true;
        // 「更多」菜单最上层，先关闭
        const mm = d.getElementById('more-menu');
        if (mm && mm.classList.contains('is-open')) {
          const mb = d.getElementById('btn-more');
          if (mb) mb.click();
          return true;
        }
        // 暂停遮罩、详情、设置、战报优先关闭
        const resume = d.getElementById('resume-overlay');
        if (resume && resume.classList.contains('is-on')) return true;
        const gi = d.querySelector('.general-info-mask [data-gi-close]');
        if (gi) { gi.click(); return true; }
        if (d.querySelector('.settings-panel.is-open')) {
          const sc = d.getElementById('btn-settings-close'); if (sc) sc.click();
          return true;
        }
        if (UI.isLogOpen && UI.isLogOpen()) {
          const lc = d.getElementById('btn-log-close'); if (lc) lc.click();
          return true;
        }
        // 选目标/选牌中的“取消”优先消费返回键，避免直接弹退出确认
        const pickCancel = d.querySelector('#action-bar [data-act="target-cancel"]');
        if (pickCancel) { pickCancel.click(); return true; }
        // 必须选目标、发不发动这类询问不能用返回键跳过（与弹窗一致）
        if (d.querySelector('#action-bar [data-act="target-confirm"], #action-bar [data-act="option"]')) return true;
        const playCancel = d.querySelector('#action-bar [data-act="play-cancel"]');
        if (playCancel) { playCancel.click(); return true; }
        if (d.querySelector('.modal-mask')) {
          // 选择/确认弹窗不能用返回键退出，避免误放弃强制选择
          return true;
        }
        if (st.screen === 'result') {
          // 与「返回主菜单」按钮走同一条路：清自动档、结束会话、切回菜单音乐
          const bh = d.getElementById('btn-home'); if (bh) bh.click();
          return true;
        }
        if (st.screen === 'select') {
          const sb = d.getElementById('btn-select-back'); if (sb) sb.click();
          return true;
        }
        if (st.screen === 'game') {
          const bq = d.getElementById('btn-quit'); if (bq) bq.click();
          return true;
        }
        return false;
      } catch (e) { return false; }
    };

    global.SGS_APP_PAUSE = function (paused, opts) {
      opts = opts || {};
      try {
        if (global.console) global.console.log('[SGS_PAUSE]', !!paused, opts);
        global.__SGS_LAST_PAUSE = !!paused;
        const st = UI._state();
        if (st && st.game && st.game.setPaused) st.game.setPaused(!!paused);
        try { paused ? UI.pauseCountdown() : UI.resumeCountdown(); } catch (e) { /* ignore */ }
        if (global.SGS_AUDIO && (paused ? !opts.keepAudio : true)) {
          try { paused ? global.SGS_AUDIO.suspend() : global.SGS_AUDIO.resume(); } catch (e) { /* ignore */ }
        }
        const ov = document.getElementById('resume-overlay');
        if (ov) {
          const show = !!paused && st && (st.screen === 'game' || st.screen === 'select') && st.game && !st.game.over;
          ov.classList.toggle('is-on', show);
          const ti = document.getElementById('resume-title');
          const su = document.getElementById('resume-sub');
          if (ti) ti.textContent = '游戏已暂停';
          if (su) su.textContent = opts.keepAudio ? '牌局与读秒已暂停，背景音乐继续' : (opts.call ? '来电期间牌局已冻结' : '离开应用期间牌局已冻结');
        }
      } catch (e) { /* ignore */ }
    };
    if (global.document) {
      global.document.addEventListener('visibilitychange', function () {
        // 只暂停；牌局恢复必须由玩家点“继续游戏”，避免恢复瞬间快进
        if (global.document.hidden && global.SGS_APP_PAUSE) global.SGS_APP_PAUSE(true);
        else if (!global.document.hidden && global.SGS_APP_FOREGROUND) global.SGS_APP_FOREGROUND();
      });
    }

    // 回到前台：牌局仍暂停（遮罩在）就保持静音等玩家点继续；否则立刻恢复音频。
    // 没有这个入口时，在菜单/选将/AI 回合被切到后台会一直保持挂起，回到对局后仍然静音。
    global.SGS_APP_FOREGROUND = function () {
      const ov = document.getElementById('resume-overlay');
      const frozenByOverlay = !!(ov && ov.classList.contains('is-on'));
      if (frozenByOverlay) return;
      // 没有遮罩就不会再有人点「继续」，这里要清掉暂停标记，否则之后取消静音会被 applyMute 再次挂起
      global.__SGS_LAST_PAUSE = false;
      const A = global.SGS_AUDIO;
      if (A && typeof A.resume === 'function') { try { A.resume(); } catch (e) { /* ignore */ } }
    };
    const btnResume = q('btn-resume');
    if (btnResume) btnResume.addEventListener('click', function () {
      if (global.SGS_APP_PAUSE) global.SGS_APP_PAUSE(false);
    });
    const muteCb = q('set-mute');
    if (muteCb) {
      muteCb.checked = !!readSettings().mute;
      muteCb.addEventListener('change', function () { applyMute(!!muteCb.checked, true); });
    }
    const settingsBtn = q('btn-settings');
    if (settingsBtn) settingsBtn.addEventListener('click', syncMuteSwitch);
    applyMute(!!readSettings().mute, false);
    {
      const st = readSettings();
      // MODE-05：mode/packs/aiLevel/cardPack 与 dual* 同一个 SETTINGS_KEY；
      // 旧存档缺字段或值非法时保持默认值，不报错。
      if (['5p', '8p', '1v1', '2v2', '3v3', 'ddz'].indexOf(st.mode) >= 0) menu.mode = st.mode;
      if (st.cardPack === 'standard' || st.cardPack === 'full') menu.cardPack = st.cardPack;
      if (['easy', 'normal', 'hard'].indexOf(st.aiLevel) >= 0) menu.aiLevel = st.aiLevel;
      if (Array.isArray(st.packs)) {
        const packs = st.packs.filter(function (p) { return ALL_PACKS.indexOf(p) >= 0; });
        if (packs.length) menu.packs = packs;
      }
      if (st.dualModes && typeof st.dualModes === 'object') {
        for (const m of ['5p', '8p', '1v1', '2v2', '3v3']) if (st.dualModes[m] != null) menu.dualModes[m] = !!st.dualModes[m];
      }
      if (st.dualGod != null) menu.dualGod = !!st.dualGod;
      if (['classic', 'all', 'new1v1'].indexOf(st.duelPool) >= 0) menu.duelPool = st.duelPool;
    }
    bindMenu();
    updateMenuUI();
    refreshAllSaves();
    migrateLegacySave();
    updateSaveButtons();
    // 继续按钮副标题按实际宽度降级：窗口变化或字体就绪后重算（7.5）
    if (global.addEventListener) global.addEventListener('resize', scheduleContinueMetaFit);
    if (global.document && global.document.fonts && global.document.fonts.ready && global.document.fonts.ready.then) {
      global.document.fonts.ready.then(function () { scheduleContinueMetaFit(); }).catch(function () { /* ignore */ });
    }
    if (saveNotices.length) {
      const notice = saveNotices[0];
      saveNotices = [];
      setTimeout(function () { try { UI.toast(notice, true); } catch (e) { /* ignore */ } }, 350);
    }

    const params = new URLSearchParams(global.location.search);
    if (params.get('screen') === 'home' || params.get('screen') === 'menu') {
      UI.showScreen('menu');
      return;
    }
    readParams();
  }

  // 存档测试/调试接口（qa_e2e 使用；不参与正常游戏流程）
  global.SGS_SAVE = {
    version: SAVE_VERSION,
    keys: { auto: SAVE_AUTO_KEY, slots: SAVE_SLOT_KEYS.slice(), legacy: LEGACY_SAVE_KEY },
    refresh: function () { refreshAllSaves(); return saveStats(); },
    stats: saveStats,
    readAuto: function () {
      const r = readSaveAt(SAVE_AUTO_KEY);
      return r.status === 'ok' ? r.save : null;
    },
    readSlot: function (n) {
      const i = Number(n) - 1;
      if (i < 0 || i >= SAVE_SLOT_KEYS.length) return null;
      const r = readSaveAt(SAVE_SLOT_KEYS[i]);
      return r.status === 'ok' ? r.save : null;
    },
    saveSlot: function (n) { return saveSlotFromSnapshot(n, lastSnapshot); },
    deleteSlot: deleteSaveSlot,
    clearAuto: clearAuto,
    openSavePanel: function () { openSavesPanel('save'); },
    openLoadPanel: function () { openSavesPanel('load'); },
    closePanel: closeSavesPanel,
    migrateLegacy: migrateLegacySave,
    lastSnapshotBytes: function () {
      try { return lastSnapshot ? byteLength(JSON.stringify(lastSnapshot)) : 0; } catch (e) { return 0; }
    },
  };

  function registerSW() {
    try {
      if (!('serviceWorker' in global.navigator)) return;
      if (!/^https?:$/.test(global.location.protocol)) return;
      global.navigator.serviceWorker.register('sw.js').catch(function () { /* file:// 或不支持 */ });
    } catch (e) { /* ignore */ }
  }

  /* 挖孔屏左右翻转时页面尺寸不变，浏览器不会发 resize。
     用一个宽高等于左右让开宽度的隐形元素盯着，变了就补发一次，让座位等重新排。 */
  function watchCutout() {
    if (typeof global.ResizeObserver === 'undefined') return;
    const probe = document.createElement('i');
    probe.className = 'cut-probe';
    probe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(probe);
    let last = null;
    new global.ResizeObserver(function () {
      const now = probe.offsetWidth + ',' + probe.offsetHeight;
      if (last !== null && now !== last) global.dispatchEvent(new Event('resize'));
      last = now;
    }).observe(probe);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initAudio(); boot(); watchCutout(); registerSW(); });
  } else {
    boot(); watchCutout(); registerSW();
  }
})(typeof window !== 'undefined' ? window : globalThis);
