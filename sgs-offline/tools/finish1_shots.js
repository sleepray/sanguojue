/* 1.0.9 收尾1 截图：全部带空闲断言 + 场景校验，输出 out/ui/b9a/9d_*.jpg */
// E3：本脚本用 SGS_UI.freeze 伪造请求，默认退役；仅复现历史缺陷时 LEGACY_FREEZE=1 运行。
if (process.env.LEGACY_FREEZE !== '1') { console.log('SKIP legacy freeze script (E3)：历史证据脚本已退役，不作为本轮证据'); process.exit(0); }
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b9a');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const IDLE = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line',
  '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit',
  '.wugu-card.is-gone', '.wugu-tray.is-on', '.wugu-tray.is-picking',
];

async function waitIdle(page, timeout) {
  const end = Date.now() + (timeout || 6000);
  let residue = [];
  while (Date.now() < end) {
    residue = await page.evaluate((sels) => {
      const out = [];
      sels.forEach((s) => document.querySelectorAll(s).forEach((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(s) < 0) out.push(s);
      }));
      return out;
    }, IDLE).catch(() => ['<evaluate failed>']);
    if (!residue.length) return { idle: true, residue: [] };
    await sleep(100);
  }
  return { idle: false, residue: residue };
}

async function shot(page, name, scene, opts) {
  opts = opts || {};
  if (!/^9d_[a-z0-9_]+\.jpg$/.test(name)) throw new Error('截图名不合规: ' + name);
  const cur = await page.evaluate(() => {
    const on = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active'));
    return on ? on.id.replace('screen-', '') : null;
  });
  if (scene && cur !== scene) throw new Error(name + ' 场景不符：期望 ' + scene + '，实际 ' + cur);
  let idle = { idle: true, residue: [] };
  if (opts.allowPhase) {
    const end = Date.now() + 6000;
    let bad = [];
    while (Date.now() < end) {
      bad = await page.evaluate((sels) => {
        const out = [];
        sels.forEach((s) => document.querySelectorAll(s).forEach((el) => {
          if (el.closest && el.closest('.phase-banner')) return;
          const r = el.getBoundingClientRect(), c = getComputedStyle(el);
          if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(s) < 0) out.push(s);
        }));
        return out;
      }, IDLE).catch(() => ['<evaluate failed>']);
      if (!bad.length) break;
      await sleep(100);
    }
    if (bad.length) throw new Error(name + ' 空闲断言失败（允许大字）：' + bad.join(','));
    idle = { idle: true, residue: [], note: 'allowPhase=true：允许阶段大字' };
  } else if (!opts.allowAim) {
    idle = await waitIdle(page, opts.timeout || 6000);
    if (!idle.idle) throw new Error(name + ' 空闲断言失败：' + idle.residue.join(','));
  } else {
    // 选目标请求态：允许静态目标指示，但其余动画必须结束
    const end = Date.now() + 6000;
    let bad = [];
    while (Date.now() < end) {
      bad = await page.evaluate((sels) => {
        const out = [];
        sels.forEach((s) => document.querySelectorAll(s).forEach((el) => {
          const r = el.getBoundingClientRect(), c = getComputedStyle(el);
          if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(s) < 0) out.push(s);
        }));
        return out;
      }, IDLE).catch(() => ['<evaluate failed>']);
      if (!bad.length) break;
      await sleep(100);
    }
    if (bad.length) throw new Error(name + ' 空闲断言失败（选目标态）：' + bad.join(','));
    idle = { idle: true, residue: [], note: 'allowAim=true：允许静态目标指示' };
  }
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
  return { file: path.relative(path.join(__dirname, '..'), file), md5, idle: idle.residue.length ? idle.residue : 'ok', note: idle.note || '' };
}

async function skipDdzAuction(p) {
  // 轮询到「叫/抢地主结束且开局」：期间不断点最后一个选项（不叫/不抢）
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const st = await p.evaluate(() => ({
      modal: !!document.querySelector('#modal-root .modal'),
      started: !!(SGS_UI._state().game && SGS_UI._state().game.started),
    }));
    if (!st.modal && st.started) return;
    if (st.modal) {
      await p.evaluate(() => {
        const card = document.querySelector('#modal-root .general-card');
        if (card) {
          card.click();
          const ok = document.querySelector('#modal-root [data-m="confirm"], #modal-root .modal-foot .btn-primary, #modal-root .modal-foot .btn');
          if (ok && !ok.disabled) ok.click();
          return;
        }
        const b = [...document.querySelectorAll('#modal-root .option-btn')];
        if (b.length) b[b.length - 1].click();
      });
    }
    await sleep(400);
  }
}

async function openPage(browser, vp) {
  const p = await browser.newPage();
  await p.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  p.on('pageerror', (e) => console.error('PAGEERR', vp.join('x'), String(e).slice(0, 160)));
  return p;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const rows = [];

  // 1) 菜单：默认 / 1v1 / 3v3（792×323）
  {
    const p = await openPage(browser, [792, 323]);
    await p.goto(BASE, { waitUntil: 'load' }); await sleep(900);
    const d0 = await p.evaluate(() => ({
      deck: [...document.querySelectorAll('#seg-deck [data-deck]')].filter((b) => b.classList.contains('is-on')).map((b) => b.dataset.deck),
      packs: getComputedStyle(document.getElementById('row-packs')).display,
    }));
    if (d0.deck[0] !== 'standard') throw new Error('牌堆默认不是标准 108：' + JSON.stringify(d0.deck));
    rows.push(await shot(p, '9d_menu_default_792x323.jpg', 'menu'));
    await p.evaluate(() => [...document.querySelectorAll('#seg-mode [data-mode]')].find((b) => b.dataset.mode === '1v1').click());
    await sleep(500);
    const d1 = await p.evaluate(() => ({
      packs: getComputedStyle(document.getElementById('row-packs')).display,
      duel: getComputedStyle(document.getElementById('row-duel-pool')).display,
    }));
    if (d1.packs !== 'none' || d1.duel === 'none') throw new Error('1v1 菜单显隐不符：' + JSON.stringify(d1));
    rows.push(await shot(p, '9d_menu_1v1_792x323.jpg', 'menu'));
    await p.evaluate(() => [...document.querySelectorAll('#seg-mode [data-mode]')].find((b) => b.dataset.mode === '3v3').click());
    await sleep(500);
    const d2 = await p.evaluate(() => getComputedStyle(document.getElementById('row-packs')).display);
    if (d2 !== 'none') throw new Error('3v3 武将包行未隐藏');
    rows.push(await shot(p, '9d_menu_3v3_792x323.jpg', 'menu'));
    await p.close();
  }

  // 2) 平板取牌：34 张手牌 + 2 装备
  {
    const p = await openPage(browser, [1376, 1032]);
    await p.goto(BASE + '?mode=5p&screen=select&seed=3&packs=standard', { waitUntil: 'load' }); await sleep(800);
    await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
    await sleep(2200);
    const info = await p.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; if (!g) return { err: 'no game' };
      const me = g.players[g.humanSeat], t = g.players.find((q) => q.seat !== g.humanSeat);
      t.hand = []; const suits = ['spade', 'heart', 'club', 'diamond'];
      for (let i = 0; i < 34; i++) t.hand.push(g.makeCard('sha', suits[i % 4], (i % 13) + 1, 8800 + i));
      t.equips.weapon = g.makeCard('qinggang', 'spade', 6, 8899);
      t.equips.armor = g.makeCard('bagua', 'club', 2, 8898);
      SGS_UI.freeze({
        type: 'chooseCardFrom', player: me, target: t,
        choices: [{ zone: 'hand', count: 34 }, { zone: 'equip', slot: 'weapon', card: t.equips.weapon }, { zone: 'equip', slot: 'armor', card: t.equips.armor }],
        reason: '顺手牵羊：选择一张牌',
      });
      return new Promise((res) => setTimeout(() => {
        const modal = document.querySelector('#modal-root .modal.is-pickzone');
        const card = document.querySelector('.pz-hand .hidden-card');
        const r = card ? card.getBoundingClientRect() : { width: 0, height: 0 };
        res({ modalW: modal ? Math.round(modal.getBoundingClientRect().width) : null, cardW: Math.round(r.width), cardH: Math.round(r.height), scroll: !!document.querySelector('.pz-hand.is-scroll') });
      }, 400));
    });
    rows.push({ ...(await shot(p, '9d_pick34_1376x1032.jpg', 'game', { allowAim: true, timeout: 8000 })), detail: info });
    await p.close();
  }

  // 3) 不屈 / 武将牌上标注
  {
    const p = await openPage(browser, [1376, 1032]);
    await p.goto(BASE + '?mode=5p&screen=select&seed=8&packs=standard', { waitUntil: 'load' }); await sleep(800);
    await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
    await sleep(2400);
    const info = await p.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      const zt = SGS_DATA.GENERALS.find((x) => x.name === '周泰');
      me.general = Object.assign({}, zt); me.skills = zt.skills.slice(); me.hp = 0; me.maxHp = 4;
      me.marks = me.marks || {};
      me.marks.buqu = [g.makeCard('sha', 'spade', 3, 8861), g.makeCard('shan', 'heart', 7, 8862), g.makeCard('tao', 'club', 13, 8863)];
      SGS_UI.render(g);
      return (document.getElementById('me-marks').innerText || '').replace(/\s+/g, ' ');
    });
    rows.push({ ...(await shot(p, '9d_buqu_1376x1032.jpg', 'game')), detail: info });
    await p.close();
  }

  // 4) 借刀两段箭头（选目标请求态）
  {
    const p = await openPage(browser, [1376, 1032]);
    await p.goto(BASE + '?mode=5p&screen=select&seed=3&packs=standard', { waitUntil: 'load' }); await sleep(800);
    await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
    await sleep(2500);
    let ok = false;
    for (let i = 0; i < 200; i++) {
      ok = await p.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return !!(r && r.type === 'play'); });
      if (ok) break;
      await sleep(400);
    }
    if (ok) {
      await p.evaluate(() => {
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        const holder = g.players.find((q) => q.seat !== me.seat && q.alive);
        holder.equips.weapon = g.makeCard('qinggang', 'spade', 6, 8852);
        window.__holder = holder; window.__me = me;
        document.querySelector('[data-act="play-end"]').click();
      });
      await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; g.players[g.humanSeat].hand = [g.makeCard('jiedao', 'club', 5, 8851)]; });
      let next = false;
      for (let i = 0; i < 400; i++) {
        next = await p.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return !!(r && r.type === 'play' && !r.__s); });
        if (next) break;
        await sleep(400);
      }
      if (next) {
        await p.evaluate(() => { const s = SGS_UI._state(); s.pending.req.__s = true; document.querySelector('#hand .hand-card').click(); });
        await sleep(350);
        await p.evaluate(() => { document.querySelector('.seat[data-seat="' + window.__holder.seat + '"]').click(); });
        await sleep(350);
        await p.evaluate(() => { const me = window.__me.seat, h = window.__holder.seat; const el = [...document.querySelectorAll('.seat[data-seat]')].find((e) => { const x = Number(e.dataset.seat); return x !== me && x !== h; }); if (el) el.click(); });
        await sleep(450);
        const paths = await p.evaluate(() => {
          const a = document.getElementById('aim-layer');
          return { n: a ? a.querySelectorAll('path').length : 0, targets: (SGS_UI._state().sel || {}).targets };
        });
        rows.push({ ...(await shot(p, '9d_jiedao_aim_1376x1032.jpg', 'game', { allowAim: true })), detail: paths });
      }
    }
    await p.close();
  }

  // 5) 斗地主专属牌手牌图（炸弹/继往开来/攻守兼备/进退自如/地契）
  {
    const p = await openPage(browser, [1376, 1032]);
    await p.goto(BASE + '?mode=ddz&screen=select&seed=11', { waitUntil: 'load' }); await sleep(900);
    await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
    await sleep(2200);
    await skipDdzAuction(p);
    const info = await p.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; if (!g) return { err: 'no game' };
      const me = g.players[g.humanSeat];
      me.hand = ['zhadan', 'jiwangkailai', 'gongshoujianbei', 'jintuiziru', 'diqi'].map((n, i) => g.makeCard(n, ['spade', 'heart', 'club', 'diamond', 'spade'][i], i + 1, 9100 + i));
      SGS_UI.render(g);
      return new Promise((res) => setTimeout(() => {
        const cards = [...document.querySelectorAll('#hand .hand-card img')].map((im) => ({ src: im.getAttribute('src'), ok: im.complete && im.naturalWidth > 0 }));
        res({ n: cards.length, cards });
      }, 500));
    });
    rows.push({ ...(await shot(p, '9d_ddz_cards_1376x1032.jpg', 'game', { timeout: 9000 })), detail: info });
    await p.close();
  }

  // 6) 抢地主大字（注入 recent 事件，验证表现层接线）
  {
    const p = await openPage(browser, [1376, 1032]);
    await p.goto(BASE + '?mode=ddz&screen=select&seed=12', { waitUntil: 'load' }); await sleep(900);
    await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
    await sleep(2200);
    await skipDdzAuction(p);
    await sleep(1300); // 让「准备阶段」大字先结束，避免盖住抢地主大字
    const info = await p.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      g.ddzMode = true;
      g.pause = function () { return new Promise(function () {}); }; // 冻住引擎，避免后续 render 覆盖大字
      SGS_UI.render(g); // 先让「出牌阶段」等真实阶段大字消耗掉
      return new Promise((res) => setTimeout(() => {
        g.recent.push({ kind: 'ddzAuction', seat: g.players[g.humanSeat].seat, action: 'rob', rob: true, mult: 2 });
        g.recent.push({ kind: 'ddzLandlord', seat: g.players[g.humanSeat].seat, mult: 2, forced: false });
        SGS_UI.render(g);
        setTimeout(() => {
          const b = document.getElementById('phase-banner');
          res({ on: !!(b && b.classList.contains('is-on')), title: (document.getElementById('phase-banner-title') || {}).textContent, sub: (document.getElementById('phase-banner-sub') || {}).textContent });
        }, 120);
      }, 900));
    });
    // 动画帧：不做 idle 等待（否则会等到大字/浮字结束），只校验场景后直接截
    await sleep(240);
    const curScene = await p.evaluate(() => { const on = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active')); return on ? on.id.replace('screen-', '') : null; });
    if (curScene !== 'game') throw new Error('9d_ddz_auction 场景不符：' + curScene);
    const fileA = path.join(OUT, '9d_ddz_auction_1376x1032.jpg');
    await p.screenshot({ path: fileA, type: 'jpeg', quality: 70 });
    rows.push({ file: path.relative(path.join(__dirname, '..'), fileA), md5: crypto.createHash('md5').update(fs.readFileSync(fileA)).digest('hex'), idle: 'animation-frame', note: '允许阶段大字/浮字/光圈', detail: info });
    await p.close();
  }

  await browser.close();
  fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(rows, null, 2));
  console.log(JSON.stringify(rows, null, 2));
})().catch((e) => { console.error('FAIL', e && e.message || e); process.exit(1); });
