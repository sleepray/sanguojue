#!/usr/bin/env node
/* 1.1.0 收尾1 · 任务 3.5 主菜单双将开关截图
 *
 * 792×323 / 1280×800 × 单挑(1v1) / 2v2 / 3v3 × 双将关/开 = 12 张：
 *   out/ui/b10b/10b_menu_dual_{mode}_{off|on}_{w}x{h}.jpg
 *
 * 保存前断言（失败不落盘）：
 *  1) 场景 = menu，且 #btn-start 可见；
 *  2) 菜单空闲：没有 toast / 阶段大字 / 飞牌 / 浮字 / 技能线等；
 *  3) 模式按钮 is-on 与文件名一致；
 *  4) 双将开关 is-on 与文件名一致，#dual-title 文案一致；
 *  5) #start-summary 可见，包含模式名；开启时包含「· 双将」，关闭时不包含；
 *  6) 792×323 开启双将：记录 .b5-left 的 scrollHeight/clientHeight，验证牌堆行可通过滚动到达，
 *     且滚动提示 #menu-scroll-hint 在需要滚动时可见；截图前滚回顶部保证取景一致。
 *
 * 额外：792×323 五人身份局开启双将，滚到底拍 10b_menu_dual_scroll_792x323.jpg。
 *   「双将神将」行按现有 UI 只在身份局（5p/8p）且双将开启时出现，单挑/2v2/3v3 下隐藏；
 *   因此该断言放在 5p 补充图里，不伪造其它模式的可见性。
 *
 * 说明：菜单模式/双将会被 localStorage('sgs.menu.b5') 记忆，每次导航前清掉该键，
 *       再显式点选目标模式与开关，避免上一张图的状态串到下一张。
 *
 * 只用 1 个 Chrome 实例、单页顺序执行；不启动游戏对局。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [[792, 323], [1280, 800]];
const MODES = [['1v1', '单挑'], ['2v2', '2v2'], ['3v3', '3v3']];
const MODE_NAME = { '1v1': '单挑', '2v2': '2v2', '3v3': '3v3', '5p': '五人身份局', '8p': '八人身份局' };
// 主菜单上不应出现的游戏内动画/浮层；命中任意一个就继续等，超时 FAIL
const MENU_IDLE = [
  '.toast', '.phase-banner.is-on', '.flow-card', '.flow-float', '.flow-trail',
  '.fx-float', '.fx-ring', '.skill-line', '.aim-layer path',
  '.wugu-tray.is-on', '.wugu-tray.is-picking', '#modal-root .modal',
];
const rows = [];
let browser = null;

async function waitMenuIdle(page, timeout = 6000) {
  const end = Date.now() + timeout;
  let residue = [];
  while (Date.now() < end) {
    residue = await page.evaluate((sels) => {
      const out = [];
      sels.forEach((s) => document.querySelectorAll(s).forEach((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(s) < 0) out.push(s);
      }));
      return out;
    }, MENU_IDLE);
    if (!residue.length) return { idle: true, residue: [] };
    await sleep(100);
  }
  return { idle: false, residue };
}

async function sceneOf(page) {
  return page.evaluate(() => {
    const on = document.querySelector('.screen.is-active');
    return on ? on.id.replace('screen-', '') : null;
  });
}

// 打一张图；保存前完成场景/开关/内容/空闲断言
async function capture(page, name, mode, dualOn, w, h, scrollEvidence) {
  // 12 张固定取景：先滚回顶部（滚动可达性由 assertScrollReachable 单独取证）
  await page.evaluate(() => {
    const box = document.querySelector('#screen-menu .b5-left');
    if (box) box.scrollTop = 0;
  });
  await sleep(120);
  const cur = await sceneOf(page);
  if (cur !== 'menu') throw new Error(name + ' 场景不符：期望 menu，实际 ' + cur);
  const idleRes = await waitMenuIdle(page);
  if (!idleRes.idle) throw new Error(name + ' 空闲断言失败：' + JSON.stringify(idleRes.residue));
  const st = await assertMenuState(page, mode, dualOn);
  if (!st.summaryVisible || !st.startVisible) throw new Error(name + ' 主按钮/摘要不可见：' + JSON.stringify(st));
  if (st.summary.indexOf(MODE_NAME[mode]) < 0) throw new Error(name + ' 摘要与模式不符：' + JSON.stringify(st.summary));
  const hasDualText = st.summary.indexOf('· 双将') >= 0;
  if (hasDualText !== dualOn) throw new Error(name + ' 摘要双将状态不符：' + JSON.stringify(st.summary));
  if (!st.dualInBox) throw new Error(name + ' 双将开关不在 .b5-left 可视区内：' + JSON.stringify({ scroll: st.box, bottomGap: st.dualBottomGap }));
  if (st.box && st.box.scrollTop !== 0) throw new Error(name + ' 截图前未滚回顶部：' + JSON.stringify(st.box));

  const file = path.join(OUT, name);
  await idle.assertIdle(page, name, 10000);
  await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
  const bytes = fs.statSync(file).size;
  if (bytes < 15 * 1024) {
    fs.unlinkSync(file);
    throw new Error(name + ' 画面异常（JPEG ' + bytes + 'B < 15360B，疑似空白帧）');
  }
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
  rows.push({
    file: 'out/ui/b10b/' + name,
    time: new Date().toISOString(),
    md5,
    bytes,
    viewport: w + 'x' + h,
    mode,
    dual: dualOn ? 'on' : 'off',
    scroll: st.box,
    scrollEvidence: scrollEvidence || null,
    scrollHintOn: st.hintOn,
    dualInBox: st.dualInBox,
    dualBottomGap: st.dualBottomGap,
    rowGodHidden: st.rowGodHidden,
    summary: st.summary,
    assertions: 'scene=menu; idle; mode=' + mode + '; dual=' + (dualOn ? 'on' : 'off') + '; summary含模式名' + (dualOn ? '+双将' : '不含双将') + '; start可见; jpeg>=15KB',
  });
  console.log('SHOT', name, md5, 'scroll=' + (st.box ? st.box.scrollTop + '/' + st.box.scrollHeight + '/' + st.box.clientHeight : 'n/a'), 'hint=' + st.hintOn);
  return st;
}

async function assertMenuState(page, mode, dualOn) {
  return page.evaluate(({ mode, dualOn }) => {
    const q = (s) => document.querySelector(s);
    const vis = (el) => {
      if (!el) return false;
      const c = getComputedStyle(el), r = el.getBoundingClientRect();
      return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && r.width > 1 && r.height > 1;
    };
    const screen = document.querySelector('.screen.is-active');
    const modeBtn = q('#seg-mode .is-on');
    const dualBtn = q('#seg-dual .is-on');
    const summary = q('#start-summary');
    const note = q('#menu-note');
    const dualTitle = q('#dual-title');
    const rowGod = q('#row-dual-god');
    const box = q('#screen-menu .b5-left');
    const hint = q('#menu-scroll-hint');
    const segDual = q('#seg-dual');
    const boxR = box ? box.getBoundingClientRect() : null;
    const dualR = segDual ? segDual.getBoundingClientRect() : null;
    const dualInBox = !!(boxR && dualR && dualR.bottom > boxR.top && dualR.top < boxR.bottom);
    return {
      screen: screen ? screen.id : null,
      mode: modeBtn ? modeBtn.dataset.mode : null,
      dual: dualBtn ? dualBtn.dataset.dual : null,
      dualTitle: dualTitle ? dualTitle.textContent.trim() : '',
      summary: summary ? summary.textContent.trim() : '',
      summaryVisible: vis(summary),
      note: note ? note.textContent.trim() : '',
      rowGodHidden: rowGod ? rowGod.classList.contains('is-hidden') : null,
      rowGodVisible: vis(rowGod),
      box: box ? { scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight } : null,
      hintOn: hint ? hint.classList.contains('is-on') : null,
      hintVisible: vis(hint),
      dualVisible: vis(segDual),
      dualInBox,
      dualBottomGap: boxR && dualR ? Math.round(boxR.bottom - dualR.bottom) : null,
      startVisible: vis(q('#btn-start')),
      viewport: { w: innerWidth, h: innerHeight },
      dpr: devicePixelRatio || 1,
    };
  }, { mode, dualOn });
}

// 打开菜单并显式设置模式/双将；mode='5p' 用于补充滚动图
async function openMenu(page, w, h, mode, dualOn) {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(BASE + '?screen=home', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    if (typeof globalThis.SGS_UI === 'undefined' || !document.getElementById('screen-menu')) return false;
    return document.getElementById('screen-menu').classList.contains('is-active');
  }, { timeout: 15000 });
  // 等 inline 菜单脚本的 boot()/load 监听跑完，避免它随后把模式重置为 5p
  await page.waitForFunction(() => document.readyState === 'complete', { timeout: 8000 });
  await sleep(300);
  await page.evaluate(({ mode, dualOn }) => {
    const mb = document.querySelector('#seg-mode [data-mode="' + mode + '"]');
    if (mb && !mb.classList.contains('is-on')) mb.click();
    const db = document.querySelector('#seg-dual [data-dual="' + (dualOn ? 'on' : 'off') + '"]');
    if (db && !db.classList.contains('is-on')) db.click();
  }, { mode, dualOn });
  // 等 main.js updateMenuUI 与 index.html 内联 summary() 的 setTimeout(0) 落定：
  // 直接等摘要同时出现「模式名」和正确的双将后缀，避免固定 sleep 在慢机器上不够。
  await page.waitForFunction(({ modeName, dualOn }) => {
    const el = document.getElementById('start-summary');
    const txt = el ? String(el.textContent || '') : '';
    return txt.indexOf(modeName) >= 0 && (txt.indexOf('· 双将') >= 0) === !!dualOn;
  }, { timeout: 4000 }, { modeName: MODE_NAME[mode], dualOn });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40)))));
  await sleep(150);
}

// 792×323：量 .b5-left 是否真的可滚、滚动提示是否一致、牌堆/双将神将能否滚到可见
async function assertScrollReachable(page, name, opts) {
  const requireScroll = !!opts.requireScroll;
  const needGodRow = !!opts.needGodRow;
  const waitHint = Date.now() + 2500;
  while (Date.now() < waitHint) {
    const ok = await page.evaluate(() => {
      const box = document.querySelector('#screen-menu .b5-left');
      const hint = document.getElementById('menu-scroll-hint');
      if (!box || !hint) return false;
      return (box.scrollHeight > box.clientHeight + 2) === hint.classList.contains('is-on');
    });
    if (ok) break;
    await sleep(80);
  }
  const top = await page.evaluate(() => {
    const box = document.querySelector('#screen-menu .b5-left');
    const hint = document.getElementById('menu-scroll-hint');
    const vis = (el) => {
      if (!el) return false;
      const c = getComputedStyle(el), r = el.getBoundingClientRect();
      return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && r.width > 1 && r.height > 1;
    };
    const rowGod = document.getElementById('row-dual-god');
    return {
      scrollTop: box ? box.scrollTop : null,
      scrollHeight: box ? box.scrollHeight : null,
      clientHeight: box ? box.clientHeight : null,
      hintOn: hint ? hint.classList.contains('is-on') : null,
      hintVisible: vis(hint),
      rowGodHidden: rowGod ? rowGod.classList.contains('is-hidden') : null,
      rowGodVisible: vis(rowGod),
    };
  });
  const scrollable = top.scrollHeight > top.clientHeight + 2;
  if (requireScroll && !scrollable) throw new Error(name + ' 期望可滚动但内容未溢出：' + JSON.stringify(top));
  if (scrollable && !top.hintOn) throw new Error(name + ' 可滚动但滚动提示未显示：' + JSON.stringify(top));
  if (scrollable && !top.hintVisible) throw new Error(name + ' 可滚动但滚动提示不可见：' + JSON.stringify(top));
  if (needGodRow && (top.rowGodHidden !== false || !top.rowGodVisible)) {
    throw new Error(name + ' 双将神将行未显示：' + JSON.stringify(top));
  }
  // 滚到底，确认牌堆（以及身份局的双将神将）在容器可视范围内
  const bottom = await page.evaluate(() => new Promise((resolve) => {
    const box = document.querySelector('#screen-menu .b5-left');
    box.scrollTop = box.scrollHeight;
    const measure = () => {
      const br = box.getBoundingClientRect();
      const inside = (id) => {
        const el = document.getElementById(id);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top - br.top), bottom: Math.round(r.bottom - br.top), fullyInside: r.top >= br.top - 1 && r.bottom <= br.bottom + 1 };
      };
      resolve({
        scrollTop: box.scrollTop,
        maxScroll: Math.max(0, box.scrollHeight - box.clientHeight),
        scrollHeight: box.scrollHeight,
        clientHeight: box.clientHeight,
        deck: inside('row-deck'),
        god: inside('row-dual-god'),
      });
    };
    requestAnimationFrame(() => requestAnimationFrame(measure));
  }));
  if (!bottom.deck || !bottom.deck.fullyInside) throw new Error(name + ' 牌堆行滚到底后仍不可见：' + JSON.stringify(bottom));
  if (needGodRow && (!bottom.god || !bottom.god.fullyInside)) throw new Error(name + ' 双将神将行滚到底后仍不可见：' + JSON.stringify(bottom));
  const texts = await page.evaluate(() => {
    const t = (id) => { const el = document.getElementById(id); return el ? String(el.textContent || '').trim() : ''; };
    return { god: t('row-dual-god'), deck: t('row-deck') };
  });
  if (texts.deck.indexOf('牌堆') < 0) throw new Error(name + ' 牌堆行文本异常：' + JSON.stringify(texts));
  if (needGodRow && texts.god.indexOf('双将神将') < 0) throw new Error(name + ' 双将神将行文本异常：' + JSON.stringify(texts));
  console.log('SCROLL', name, JSON.stringify({ top, bottom }));
  return { top, bottom };
}

(async () => {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'],
  });
  const page = await browser.newPage();
  // 菜单会记忆上次的模式/双将；每次导航前清掉，保证每张图都从显式设置的状态开始
  await page.evaluateOnNewDocument(() => {
    try { localStorage.removeItem('sgs.menu.b5'); } catch (e) { /* ignore */ }
  });

  for (const [w, h] of VIEWPORTS) {
    for (const [mode] of MODES) {
      for (const dualOn of [false, true]) {
        await openMenu(page, w, h, mode, dualOn);
        const st = await assertMenuState(page, mode, dualOn);
        if (st.mode !== mode) throw new Error('模式未生效：want=' + mode + ' got=' + JSON.stringify(st.mode));
        if (st.dual !== (dualOn ? 'on' : 'off')) throw new Error('双将开关未生效：want=' + (dualOn ? 'on' : 'off') + ' got=' + JSON.stringify(st.dual));
        if (st.dualTitle !== (dualOn ? '双将（已开启）' : '双将（默认关闭）')) throw new Error('双将文案不符：' + JSON.stringify(st.dualTitle));
        // 单挑/2v2/3v3 的双将神将行按现有 UI 隐藏；这里只记录，不伪造可见性
        const name = '10b_menu_dual_' + mode + '_' + (dualOn ? 'on' : 'off') + '_' + w + 'x' + h + '.jpg';
        let scrollEvidence = null;
        if (w === 792) scrollEvidence = await assertScrollReachable(page, name, { requireScroll: !!dualOn, needGodRow: false });
        await capture(page, name, mode, dualOn, w, h, scrollEvidence);
      }
    }
  }

  // 补充：792×323 五人身份局（唯一会显示「双将神将」行的模式）开启双将，滚到底完整取证
  {
    const w = 792, h = 323;
    await openMenu(page, w, h, '5p', true);
    const st = await assertMenuState(page, '5p', true);
    if (st.mode !== '5p' || st.dual !== 'on') throw new Error('5p 双将菜单状态不符：' + JSON.stringify(st));
    if (st.summary.indexOf('五人身份局') < 0 || st.summary.indexOf('· 双将') < 0) throw new Error('5p 双将摘要不符：' + JSON.stringify(st.summary));
    await page.waitForFunction(() => {
      const row = document.getElementById('row-dual-god');
      return !!row && !row.classList.contains('is-hidden');
    }, { timeout: 3000 });
    const scroll = await assertScrollReachable(page, '10b_menu_dual_scroll_792x323.jpg', { requireScroll: true, needGodRow: true });
    const idleRes = await waitMenuIdle(page);
    if (!idleRes.idle) throw new Error('滚动图空闲断言失败：' + JSON.stringify(idleRes.residue));
    const file = path.join(OUT, '10b_menu_dual_scroll_792x323.jpg');
    await idle.assertIdle(page, '10b_menu_dual_scroll_792x323.jpg', 10000);
    await page.screenshot({ path: file, type: 'jpeg', quality: 70 });
    const bytes = fs.statSync(file).size;
    if (bytes < 15 * 1024) { fs.unlinkSync(file); throw new Error('滚动图异常（JPEG ' + bytes + 'B）'); }
    const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
    rows.push({
      file: 'out/ui/b10b/10b_menu_dual_scroll_792x323.jpg',
      time: new Date().toISOString(),
      md5,
      bytes,
      viewport: '792x323',
      mode: '5p',
      dual: 'on',
      scroll: { top: scroll.top, bottom: scroll.bottom },
      assertions: 'scene=menu; idle; mode=5p; dual=on; 双将神将行可见; 牌堆行可见; 滚到底; jpeg>=15KB',
    });
    console.log('SHOT 10b_menu_dual_scroll_792x323.jpg', md5, JSON.stringify(scroll.bottom));
  }

  await browser.close();
  browser = null;
  fs.writeFileSync(path.join(OUT, 'index-menu-dual.json'), JSON.stringify(rows, null, 2));
  console.log('\nDONE ' + rows.length + ' menu shots -> ' + OUT);
})().catch(async (err) => {
  console.error(err && err.stack || err);
  if (browser) { try { await browser.close(); } catch (e) { /* ignore */ } }
  process.exit(1);
});
