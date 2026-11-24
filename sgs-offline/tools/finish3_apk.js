/* APK 1.0.9 收尾2 走查：CDP 驱动 WebView + adb 截图 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const WebSocket = require('/Users/chenlei/Documents/deepseek-harness/default-workspace/sgs-offline/node_modules/ws');

const ADB = '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const OUT = '/Users/chenlei/Documents/deepseek-harness/default-workspace/sgs-offline/out/ui/b9c';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...args) => execFileSync(ADB, args, { encoding: 'utf8' });
function shot(name) {
  const f = path.join(OUT, name);
  fs.writeFileSync(f, execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 40 * 1024 * 1024 }));
  console.log('SHOT ' + name + ' ' + fs.statSync(f).size);
  return f;
}

(async () => {
  const list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9222/json'], { encoding: 'utf8' }));
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const evalJs = (expr, awaitPromise) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, (m) => {
      if (m.error) return rej(new Error(JSON.stringify(m.error)));
      const r = m.result && m.result.result;
      res(r && r.value);
    });
    ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: !!awaitPromise, returnByValue: true } }));
  });
  const waitFor = async (expr, timeout) => {
    const end = Date.now() + (timeout || 15000);
    while (Date.now() < end) {
      if (await evalJs(expr)) return true;
      await sleep(300);
    }
    return false;
  };


  const idle = async (timeout) => {
    const sels = ['.flow-card','.flow-float','.flow-trail','.fx-float','.fx-ring','.fx-card','.toast','.phase-banner',
      '.judge-overlay.is-on','.reveal-box.is-on','.rescue-banner.is-on','.chain-arc','.chain-line','#aim-layer path','.wugu-tray.is-on'];
    const end = Date.now() + (timeout || 8000);
    while (Date.now() < end) {
      const bad = await evalJs(`(${JSON.stringify(sels)}).filter(s => [...document.querySelectorAll(s)].some(el => { const r=el.getBoundingClientRect(), c=getComputedStyle(el); return r.width>1 && r.height>1 && c.display!=='none' && c.visibility!=='hidden' && Number(c.opacity)>0.01; }))`);
      if (!bad.length) return;
      await sleep(120);
    }
    throw new Error('APK 截图空闲断言失败：' + JSON.stringify(bad));
  };
  const scene = () => evalJs(`([...document.querySelectorAll('.screen')].find(e=>e.classList.contains('is-active'))||{}).id`);
  const shotIdle = async (name, sc) => {
    await idle();
    const cur = await scene();
    if (sc && cur !== 'screen-' + sc) throw new Error(name + ' 场景不符：' + cur);
    return shot(name);
  };
  const settle = async () => {
    await evalJs(`(() => {
      const s = SGS_UI._state(); const g = s.game;
      if (g) { g.pause = async () => {}; try { SGS_UI.render(g); } catch (e) {} }
      document.querySelectorAll('#aim-layer path').forEach(el => el.remove());
      document.querySelectorAll('.flow-card,.flow-float,.flow-trail,.fx-float,.fx-ring,.fx-card,.toast,.reveal-box.is-on').forEach(el => el.remove());
      return true;
    })()`);
    await sleep(250);
  };

  // 0 菜单
  if (!(await waitFor(`!!document.getElementById('btn-start')`, 5000))) throw new Error('菜单未就绪');
  await evalJs(`(() => { try { SGS_UI.showScreen('menu'); } catch (e) {} return true; })()`);
  await sleep(600);
  // 先确保神包为关闭态，菜单截图与开启后截图可区分
  await evalJs(`(() => { const b = [...document.querySelectorAll('#seg-packs [data-pack="神"]')][0]; if (b && b.classList.contains('is-on')) b.click(); return true; })()`);
  await sleep(400);
  await shotIdle('9f_apk_menu.png', 'menu');

  // 1 开启神包并开始
  await evalJs(`(() => {
    const b = [...document.querySelectorAll('#seg-packs [data-pack]')].find(x => x.dataset.pack === '神');
    if (b && !b.classList.contains('is-on')) b.click();
    return true;
  })()`);
  await sleep(400);
  const packOn = await evalJs(`([...document.querySelectorAll('#seg-packs [data-pack="神"]')][0] || {}).classList ? [...document.querySelectorAll('#seg-packs [data-pack="神"]')][0].classList.contains('is-on') : false`);
  if (!packOn) throw new Error('神包未开启');
  await shotIdle('9f_apk_godpack.png', 'menu');
  await evalJs(`document.getElementById('btn-start').click()`);
  if (!(await waitFor(`document.getElementById('screen-select').classList.contains('is-active')`, 8000))) throw new Error('未进入选将');
  await sleep(500);
  await evalJs(`(() => {
    const s = SGS_UI._state(); const g = s.game; const req = s.pending && s.pending.req;
    const god = (SGS_DATA.GENERALS || []).find(x => x.id === 201);
    if (req && req.candidates) {
      const list = [god].concat(req.candidates.filter(x => x && x.id !== 201), SGS_DATA.GENERALS.filter(x => x.pack === '标准' || x.pack === '神'));
      const seen = new Set(), out = [];
      for (const x of list) { if (!x || seen.has(x.id)) continue; seen.add(x.id); out.push(x); if (out.length >= 11) break; }
      req.candidates = out;
      g.players[g.humanSeat].candidates = out;
      SGS_UI.render(g);
    }
    return true;
  })()`);
  await sleep(400);
  await evalJs(`Promise.all([...document.querySelectorAll('#screen-select .general-card img')].map(im => im.complete && im.naturalWidth > 0 ? 1 : new Promise(r => { im.onload = r; im.onerror = r; }).then(() => 1)))`, true);
  const art = await evalJs(`(() => { const im = document.querySelector('#screen-select .general-card img'); return im ? { src: im.getAttribute('src'), ok: !!(im.complete && im.naturalWidth > 0), w: im.naturalWidth } : null; })()`);
  console.log('SELECT_ART ' + JSON.stringify(art));
  if (!art || !art.ok) throw new Error('选将神将立绘未加载：' + JSON.stringify(art));
  await evalJs(`(() => { const sc = document.getElementById('select-scroll'); if (sc) sc.scrollTop = 0; return true; })()`);
  await sleep(250);
  await shotIdle('9f_apk_select.png', 'select');
  await evalJs(`(() => { const sc = document.getElementById('select-scroll'); if (sc) sc.scrollTop = sc.scrollHeight; return true; })()`);
  await sleep(400);
  const scrollInfo = await evalJs(`(() => { const sc = document.getElementById('select-scroll'); const cards = [...document.querySelectorAll('#screen-select .general-card')]; const last = cards[cards.length - 1]; const sr = sc.getBoundingClientRect(), lr = last.getBoundingClientRect(); return { top: Math.round(sc.scrollTop), max: Math.round(sc.scrollHeight - sc.clientHeight), lastBottom: Math.round(lr.bottom), scBottom: Math.round(sr.bottom) }; })()`);
  console.log('SELECT_SCROLL ' + JSON.stringify(scrollInfo));
  if (!(scrollInfo.max > 0) || scrollInfo.lastBottom > scrollInfo.scBottom + 1) throw new Error('选将未滚动到最后一张：' + JSON.stringify(scrollInfo));
  await shotIdle('9f_apk_select_scroll.png', 'select');
  const picked = await evalJs(`(() => {
    const s = SGS_UI._state(); const req = s.pending && s.pending.req;
    const idx = (req.candidates || []).findIndex(x => x && x.id === 201);
    const sc = document.getElementById('select-scroll'); if (sc) sc.scrollTop = 0;
    const c = document.querySelector('#screen-select .general-card[data-index="' + idx + '"]');
    if (!c) return { ok:false, idx };
    c.click();
    const btn = document.getElementById('btn-general-confirm');
    if (btn && !btn.disabled) btn.click();
    return { ok:true, idx, name: (c.querySelector('.gc-name') || {}).textContent };
  })()`);
  if (!picked || !picked.ok) throw new Error('选将失败：' + JSON.stringify(picked));
  if (!(await waitFor(`document.getElementById('screen-game').classList.contains('is-active') && SGS_UI._state().game && SGS_UI._state().game.started`, 15000))) throw new Error('未进入对局');
  // 换牌弹窗：点确认
  for (let i = 0; i < 8; i++) {
    await evalJs(`(() => { const b = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn'); if (b && !b.disabled) b.click(); })()`);
    await sleep(300);
  }
  const inj = await evalJs(`(() => {
    const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
    if (!me.general || me.general.id !== 201) throw new Error('选将未选中神关羽：' + (me.general && me.general.name));
    me.name = '神关羽';
    SGS_UI.render(g);
    return { name: me.name, general: me.general && me.general.name, skills: me.skills };
  })()`);
  console.log('INJECT ' + JSON.stringify(inj));
  await sleep(1200);
  await shotIdle('9f_apk_wushen_first.png', 'game');

  // 2 武神：红桃杀造成伤害后摸一张
  const wushen = await evalJs(`(async () => {
    const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
    g.pause = async () => {};
    me.general = SGS_DATA.GENERALS.find(x => x.id === 201) || me.general;
    me.skills = ['shen_wushen', 'shen_hun'];
    const foe = g.players.find(x => x.seat !== me.seat && x.alive);
    foe.hand = []; foe.hp = foe.maxHp;
    const sha = g.makeCard('sha', 'heart', 7, 771001);
    me.hand = [sha];
    me.slashCount = 0;
    const before = me.hand.length;
    await g.useVirtualCard(me, [sha], 'sha', 'shen_wushen', [foe]);
    SGS_UI.render(g);
    return { before, after: me.hand.length, foeHp: foe.hp, foeMax: foe.maxHp, logs: (g.logs || []).slice(-6).map(l => l.text) };
  })()`, true);
  console.log('WUSHEN ' + JSON.stringify(wushen));
  if (!wushen || !(wushen.foeHp < wushen.foeMax) || wushen.after !== 1) throw new Error('武神断言失败：' + JSON.stringify(wushen));
  await settle();
  await evalJs(`(() => { const p = document.getElementById('log-panel'); if (p) p.classList.add('is-open'); const l = document.getElementById('log-body'); if (l) l.scrollTop = l.scrollHeight; return true; })()`);
  await sleep(200);
  shot('9f_apk_wushen_draw.png');

  // 3 陆逊最后手牌无懈：连营
  const lianying = await evalJs(`(async () => {
    const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
    g.over = false; g.winner = null; g.winText = ''; SGS_UI.showScreen('game');
    g.pause = async () => {};
    me.general = { id: 9, name: '陆逊', kingdom: '吴', gender: 'male', hp: 3, skills: ['lianying'], pack: '标准' };
    me.name = '陆逊'; me.hp = 3; me.maxHp = 3;
    me.skills = ['lianying'];
    const foe = g.players.find(x => x.seat !== me.seat && x.alive);
    const wx = g.makeCard('wuxie', 'spade', 13, 772001);
    me.hand = [wx];
    g.deck = [g.makeCard('tao', 'club', 2, 772002), g.makeCard('shan', 'club', 3, 772003)];
    const origAsk = g.ask.bind(g);
    let answered = false;
    g.ask = async (p, req) => {
      if (p === me && req.type === 'response' && req.need === 'wuxie' && !answered) { answered = true; return { cardId: wx.id, as: 'wuxie' }; }
      return null;
    };
    try {
      await g.isNullified({ name: 'wanjian', type: 'trick', suit: 'heart', rank: 7, color: 'red', cards: [] }, me, foe);
    } finally { g.ask = origAsk; }
    SGS_UI.render(g);
    return { hand: me.hand.length, logs: (g.logs || []).slice(-8).map(l => l.text), answered };
  })()`, true);
  console.log('LIANYING ' + JSON.stringify(lianying));
  if (!lianying || !lianying.answered || lianying.hand !== 1 || !(lianying.logs || []).some((t) => /连营/.test(t))) throw new Error('连营断言失败：' + JSON.stringify(lianying));
  const lianIdx = lianying.logs.findIndex((t) => /连营/.test(t));
  const wxIdx = lianying.logs.findIndex((t) => /无懈可击/.test(t));
  if (wxIdx < 0 || lianIdx < 0 || wxIdx > lianIdx) throw new Error('战报顺序错误（应先无懈后连营）：' + JSON.stringify(lianying.logs));
  await settle();
  await evalJs(`(() => { const p = document.getElementById('log-panel'); if (p) p.classList.add('is-open'); const l = document.getElementById('log-body'); if (l) l.scrollTop = l.scrollHeight; return true; })()`);
  await sleep(200);
  await shotIdle('9f_apk_lianying.png', 'game');

  // 4 回菜单
  await evalJs(`SGS_UI.showScreen('menu')`);
  await sleep(1000);
  const back = await evalJs(`document.getElementById('screen-menu').classList.contains('is-active')`);
  if (!back) throw new Error('未回到菜单');
  await settle();
  await shotIdle('9f_apk_menu_back.png', 'menu');

  ws.close();
  console.log('APK_WALK_OK');
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
