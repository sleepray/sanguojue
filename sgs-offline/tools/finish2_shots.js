/* 1.0.9 收尾2 网页截图：out/ui/b9b/9e_*.jpg，带场景断言 + 空闲断言（链特效除外） */
// E3：本脚本用 SGS_UI.freeze 伪造请求，默认退役；仅复现历史缺陷时 LEGACY_FREEZE=1 运行。
if (process.env.LEGACY_FREEZE !== '1') { console.log('SKIP legacy freeze script (E3)：历史证据脚本已退役，不作为本轮证据'); process.exit(0); }
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b9b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const IDLE = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.phase-banner', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.skill-line', '.phase-banner.is-on',
  '.seat-hit', '.portrait-frame.is-hit', '.wugu-card.is-gone', '.wugu-tray.is-on', '.wugu-tray.is-picking',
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
  return { idle: false, residue };
}

async function shot(page, name, scene, opts) {
  opts = opts || {};
  if (!/^9e_[a-z0-9_]+\.jpg$/.test(name)) throw new Error('截图名不合规: ' + name);
  const cur = await page.evaluate(() => {
    const on = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active'));
    return on ? on.id.replace('screen-', '') : null;
  });
  if (scene && cur !== scene) throw new Error(name + ' 场景不符：期望 ' + scene + '，实际 ' + cur);
  if (!opts.skipIdle) {
    const idle = await waitIdle(page, opts.timeout || 6000);
    if (!idle.idle) throw new Error(name + ' 空闲断言失败：' + idle.residue.join(','));
  }
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
  const meta = await page.evaluate(() => {
    const bar = document.querySelector('#screen-game .hand-wrap');
    const scr = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active'));
    return {
      bar: bar ? { w: Math.round(bar.getBoundingClientRect().width), h: Math.round(bar.getBoundingClientRect().height) } : null,
      noShift: scr ? scr.classList.contains('bar-noshift') : null,
      reserve: scr ? getComputedStyle(scr).getPropertyValue('--bar-reserve').trim() : null,
    };
  });
  return { file: path.relative(path.join(__dirname, '..'), file), md5, scene: cur, ...meta };
}

async function openGame(page, vp, mode) {
  await page.goto(BASE + '?mode=' + (mode || '5p') + '&screen=select&seed=3&packs=standard', { waitUntil: 'load' });
  await sleep(700);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const active = [...document.querySelectorAll('.screen')].filter((e) => e.classList.contains('is-active')).map((e) => e.id);
      const g = (SGS_UI._state() || {}).game;
      const modal = document.querySelector('#modal-root .modal');
      return { active, started: !!(g && g.started), modal: !!modal };
    });
    if (st.started && st.active.indexOf('screen-game') >= 0 && !st.modal) break;
    await page.evaluate(() => {
      const card = document.querySelector('#screen-select .general-card');
      if (card) card.click();
      const ok = document.getElementById('btn-general-confirm');
      if (ok && !ok.disabled) ok.click();
      // 换牌/确认类弹窗：点主按钮
      const btn = document.querySelector('#modal-root .modal-foot .btn-primary, #modal-root [data-m="confirm"], #modal-root .modal-foot .btn');
      if (btn && !btn.disabled) btn.click();
    });
    await sleep(250);
  }
  // 等首帧布局稳定（手牌区有宽度）；后台标签页可能不触发 resize，主动渲染一次
  await page.evaluate(() => {
    try { const g = (SGS_UI._state() || {}).game; if (g) SGS_UI.render(g); } catch (e) {}
    window.dispatchEvent(new Event('resize'));
  });
  for (let i = 0; i < 20; i++) {
    const w = await page.evaluate(() => {
      const el = document.querySelector('#screen-game .hand-wrap');
      return el ? Math.round(el.getBoundingClientRect().width) : 0;
    });
    if (w > 100) break;
    await sleep(200);
  }
  // 等人类出牌请求：阶段大字/自动演出结束，画面才是稳定证据
  for (let i = 0; i < 120; i++) {
    const ok = await page.evaluate(() => {
      const s = SGS_UI._state();
      const req = s.pending && s.pending.req;
      const banner = document.getElementById('phase-banner');
      const bc = banner ? getComputedStyle(banner) : null;
      const bannerOn = !!(banner && Number(bc.opacity) > 0.01 && bc.display !== 'none' && bc.visibility !== 'hidden');
      return !!(req && req.type === 'play' && !bannerOn);
    });
    if (ok) break;
    await sleep(250);
  }
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const rows = [];
  try {
    // 菜单：默认 / 3v3
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 792, height: 323, deviceScaleFactor: 1 });
      await p.goto(BASE, { waitUntil: 'load' }); await sleep(900);
      rows.push(await shot(p, '9e_menu_default_792x323.jpg', 'menu'));
      await p.evaluate(() => [...document.querySelectorAll('#seg-mode [data-mode]')].find((b) => b.dataset.mode === '3v3').click());
      await sleep(600);
      const sum = await p.evaluate(() => ({
        packs: getComputedStyle(document.getElementById('row-packs')).display,
        summary: document.getElementById('start-summary').textContent,
      }));
      if (sum.packs !== 'none' || !/3v3 · 独立将池 · 108 张/.test(sum.summary)) throw new Error('3v3 菜单状态不符：' + JSON.stringify(sum));
      rows.push({ ...(await shot(p, '9e_menu_3v3_792x323.jpg', 'menu')), summary: sum.summary });
      await p.close();
    }

    // 提升条：792×323 / 997×448
    for (const vp of [[792, 323], [997, 448]]) {
      const p = await browser.newPage();
      await p.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
      await openGame(p, vp, '8p');
      // 造出右侧外挂装备栏：给右半场的两名角色各挂 4 件装备
      await p.evaluate(() => {
        const g = SGS_UI._state().game;
        const right = g.players.filter((q) => q.seat !== g.humanSeat).slice(-2);
        for (const q of right) {
          q.equips.weapon = g.makeCard('qinglong', 'spade', 5, 6600 + q.seat * 10);
          q.equips.armor = g.makeCard('bagua', 'club', 2, 6601 + q.seat * 10);
          q.equips.offhorse = g.makeCard('dilu', 'club', 5, 6602 + q.seat * 10);
          q.equips.defhorse = g.makeCard('jueying', 'spade', 5, 6603 + q.seat * 10);
        }
        // 手牌固定为 桃/闪/杀，选中桃，用于「按钮与上抬手牌间距」证据
        const me = g.players[g.humanSeat];
        me.hand = [g.makeCard('tao', 'heart', 3, 6701), g.makeCard('shan', 'diamond', 4, 6702), g.makeCard('sha', 'spade', 7, 6703)];
        SGS_UI.render(g);
        window.dispatchEvent(new Event('resize'));
      });
      await sleep(900);
      const info = await p.evaluate(() => {
        const bar = document.querySelector('#screen-game .hand-wrap');
        const r = bar ? bar.getBoundingClientRect() : { width: 0, height: 0 };
        const cards = document.querySelectorAll('#screen-game .hand-card').length;
        const selected = document.querySelector('#screen-game .hand-card.is-selected');
        const end = document.querySelector('#screen-game [data-act="play-end"]') || document.querySelector('#screen-game .bar-btn.is-danger');
        const sr = selected ? selected.getBoundingClientRect() : null;
        const er = end ? end.getBoundingClientRect() : null;
        return {
          barW: Math.round(r.width), barH: Math.round(r.height), cards, h: innerHeight,
          selected: !!selected,
          gap: (sr && er) ? Math.round(sr.top - er.bottom) : null,
        };
      });
      if (!info.barW || info.barW < 100) {
        const dbg = await p.evaluate(() => {
          const el = document.querySelector('.hand');
          const c = el ? getComputedStyle(el) : null;
          return { active: [...document.querySelectorAll('.screen')].filter((e) => e.classList.contains('is-active')).map((e) => e.id), started: !!((SGS_UI._state() || {}).game || {}).started, cls: el ? el.className : null, display: c && c.display, vis: c && c.visibility, modal: !!document.querySelector('#modal-root .modal') };
        });
        await p.screenshot({ path: '/tmp/b9b_fail.png' });
        throw new Error('提升条不存在：' + JSON.stringify(info) + ' ' + JSON.stringify(dbg));
      }
      rows.push({ ...(await shot(p, '9e_liftbar_' + vp[0] + 'x' + vp[1] + '.jpg', 'game')), detail: info });
      await p.close();
    }

    // 铁索链特效：997×448，注入后 300ms 抓帧
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 997, height: 448, deviceScaleFactor: 1 });
      await openGame(p, [997, 448]);
      await p.evaluate(() => {
        const g = SGS_UI._state().game;
        // 冻结引擎，防止真实结算把注入的链特效顶掉
        g.pause = () => new Promise(() => {});
        g.recent = [];
        SGS_UI.render(g);
        document.querySelector('#aim-layer').innerHTML = '';
        g.recent.push({ kind: 'use', seat: 0, card: 'tiesuo', targets: [1, 2] });
        SGS_UI.render(g);
      });
      const chain = await p.evaluate(() => ({
        arcs: document.querySelectorAll('#chain-layer .chain-arc').length,
        lines: document.querySelectorAll('#chain-layer .chain-line').length,
        aim: document.querySelectorAll('#aim-layer path').length,
      }));
      if (chain.arcs !== 2 || chain.lines < 1 || chain.aim !== 0) throw new Error('链特效不符：' + JSON.stringify(chain));
      await sleep(120);
      const chain2 = await p.evaluate(() => ({
        arcs: document.querySelectorAll('#chain-layer .chain-arc').length,
        lines: document.querySelectorAll('#chain-layer .chain-line').length,
        aim: document.querySelectorAll('#aim-layer path').length,
      }));
      if (chain2.arcs !== 2) throw new Error('抓帧时链特效已消失：' + JSON.stringify(chain2));
      rows.push({ ...(await shot(p, '9e_chain_997x448.jpg', 'game', { skipIdle: true })), detail: chain2 });
      await p.close();
    }

    // 六名神将首帧（真实武将数据，1376×1032）
    {
      const p = await browser.newPage();
      await p.setViewport({ width: 1376, height: 1032, deviceScaleFactor: 1 });
      await openGame(p, [1376, 1032], '5p');
      // 清掉 AI/响应请求与一次性动画，保证神将首帧是空闲桌面
      for (let i = 0; i < 60; i++) {
        const st = await p.evaluate(() => {
          const s = SGS_UI._state();
          return { pending: s.pending && s.pending.req ? s.pending.req.type : null, banner: !!document.querySelector('.phase-banner') };
        });
        if (st.pending && st.pending !== 'play') {
          await p.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} });
          await sleep(300);
          continue;
        }
        if (!st.banner) break;
        await sleep(300);
      }
      for (const id of [201, 202, 203, 204, 205, 206]) {
        await p.evaluate((gid) => {
          const g = SGS_UI._state().game;
          g.pause = () => new Promise(() => {});
          const gen = SGS_DATA.GENERALS.find((x) => x.id === gid);
          const me = g.players[g.humanSeat];
          me.general = Object.assign({}, gen);
          me.name = (SGS_DATA.generalLabel ? SGS_DATA.generalLabel(gen) : gen.name);
          me.skills = (gen.skills || []).slice();
          me.hp = gen.hp; me.maxHp = gen.hp;
          SGS_UI.render(g);
        }, id);
        await sleep(700);
        rows.push(await shot(p, '9e_god_' + id + '_1376x1032.jpg', 'game'));
      }
      await p.close();
    }

    // 移动端取牌弹窗：412×915（竖屏已按用户决定移出检测/截图范围，默认不拍；
    // 需要复现历史缺陷时设 SHOT_PORTRAIT=1）
    if (process.env.SHOT_PORTRAIT === '1') {
      const p = await browser.newPage();
      await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 1 });
      await openGame(p, [412, 915]);
      const info = await p.evaluate(() => {
        const s = SGS_UI._state(); const g = s.game;
        const me = g.players[g.humanSeat], t = g.players.find((q) => q.seat !== g.humanSeat);
        t.hand = []; const suits = ['spade', 'heart', 'club', 'diamond'];
        for (let i = 0; i < 34; i++) t.hand.push(g.makeCard('sha', suits[i % 4], (i % 13) + 1, 7700 + i));
        t.equips.weapon = g.makeCard('qinggang', 'spade', 6, 7799);
        t.equips.armor = g.makeCard('bagua', 'club', 2, 7798);
        SGS_UI.freeze({
          type: 'chooseCardFrom', player: me, target: t,
          choices: [{ zone: 'hand', count: 34 }, { zone: 'equip', slot: 'weapon', card: t.equips.weapon }, { zone: 'equip', slot: 'armor', card: t.equips.armor }],
          reason: '顺手牵羊：选择一张牌',
        });
        return new Promise((res) => setTimeout(() => {
          const modal = document.querySelector('#modal-root .modal.is-pickzone');
          const card = document.querySelector('.pz-hand .hidden-card');
          const mr = modal ? modal.getBoundingClientRect() : { width: 0, height: 0 };
          const cr = card ? card.getBoundingClientRect() : { width: 0, height: 0 };
          res({ modalW: Math.round(mr.width), modalH: Math.round(mr.height), cardW: Math.round(cr.width), cardH: Math.round(cr.height), scroll: !!document.querySelector('.pz-hand.is-scroll') });
        }, 500));
      });
      rows.push({ ...(await shot(p, '9e_pick_mobile_412x915.jpg', 'game', { timeout: 8000 })), detail: info });
      await p.close();
    }
  } finally {
    await browser.close();
  }
  const idx = path.join(OUT, 'index.json');
  let old = {};
  try { old = JSON.parse(fs.readFileSync(idx, 'utf8')); } catch (e) {}
  old.finish2 = rows;
  fs.writeFileSync(idx, JSON.stringify(old, null, 1));
  rows.forEach((r) => console.log((r.file || r) + ' ' + (r.md5 || '')));
  console.log('SHOTS ' + rows.length);
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
