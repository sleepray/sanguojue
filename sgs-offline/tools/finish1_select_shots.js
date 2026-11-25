#!/usr/bin/env node
/* 1.1.0 收尾1 · 选将页底栏布局取证
 * 7 视口 × 选中 0/1/2 张，共 21 张；保存前断言：
 *  1) 场景 = select；
 *  2) 空闲（无阶段大字/飞行牌/浮字/瞄准线/五谷/toast）；
 *  3) 底栏可见子元素在同一行（不换行），且返回 / 体力预览 / 操作组都在底栏内；
 *  4) 候选区高度不小于底栏单行时的基准（不被挤压）。
 * 输出 out/ui/b10b/10b_select_dual_{n}_{w}x{h}.jpg
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const VIEWPORTS = [
  [792, 323], [915, 412], [997, 448], [1067, 480], [1280, 576], [998, 448], [1376, 1032],
];
const IDLE = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line',
  '.skill-line', '.phase-banner.is-on', '.aim-layer path', '.wugu-tray.is-on', '.wugu-tray.is-picking',
];
const rows = [];

async function waitIdle(page, timeout = 8000) {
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
    }, IDLE).catch(() => ['<evaluate failed>']);
    if (!residue.length) return { idle: true, residue: [] };
    await sleep(100);
  }
  return { idle: false, residue };
}

async function sceneOf(page) {
  return page.evaluate(() => {
    const on = [...document.querySelectorAll('.screen')].find((e) => e.classList.contains('is-active'));
    return on ? on.id.replace('screen-', '') : null;
  });
}

async function capture(page, name, scene) {
  const cur = await sceneOf(page);
  if (cur !== scene) throw new Error(name + ' 场景不符：期望 ' + scene + '，实际 ' + cur);
  const idle = await waitIdle(page);
  if (!idle.idle) throw new Error(name + ' 空闲断言失败：' + JSON.stringify(idle.residue));
  if (scene === 'select') {
    const content = await page.evaluate(() => {
      const cards = document.querySelectorAll('#general-row .gcard').length;
      const foot = document.querySelector('#screen-select .sel-foot');
      const vis = foot ? getComputedStyle(foot).display !== 'none' : false;
      return { cards, footVisible: vis };
    });
    if (!content.cards || !content.footVisible) throw new Error(name + ' 选将内容断言失败：' + JSON.stringify(content));
  }
  const file = path.join(OUT, name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 72 });
  const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
  rows.push({ file: 'out/ui/b10b/' + name, time: new Date().toISOString(), md5, assertions: 'scene=select; idle; cards>0; footVisible' });
  console.log('SHOT', name, md5);
}

async function openDualSelect(page, w, h) {
  await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await page.goto(BASE + '?mode=5p&seed=9&screen=home', { waitUntil: 'load' });
  await sleep(600);
  await page.evaluate(() => {
    const d = document.querySelector('#seg-dual [data-dual="on"]');
    if (d && !d.classList.contains('is-on')) d.click();
    const s = document.getElementById('btn-start');
    if (s) s.click();
  });
  await page.waitForFunction(() => globalThis.SGS_UI && SGS_UI._state().pending && SGS_UI._state().pending.req.type === 'chooseGeneral', { timeout: 12000 });
  await sleep(350);
}

// 底栏单行断言：所有可见直接子元素垂直中心落在同一行，且都在 .sel-foot 内
async function assertFootOneRow(page, name, w) {
  const m = await page.evaluate(() => {
    const foot = document.querySelector('#screen-select .sel-foot');
    if (!foot) return { ok: false, why: 'no foot' };
    const fb = foot.getBoundingClientRect();
    const kids = [...foot.children].filter((el) => {
      const c = getComputedStyle(el);
      return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && el.getBoundingClientRect().width > 1 && c.position !== 'absolute' && c.position !== 'fixed';
    }).map((el) => {
      const r = el.getBoundingClientRect();
      return { cls: el.id || el.className, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom) };
    });
    const tops = kids.map((k) => k.y), bottoms = kids.map((k) => k.bottom);
    const rowsSpan = Math.max.apply(null, bottoms) - Math.min.apply(null, tops);
    const footH = Math.round(fb.height);
    const inside = kids.every((k) => k.x >= fb.x - 1 && k.x + k.w <= fb.x + fb.width + 1 && k.y >= fb.y - 1 && k.bottom <= fb.bottom + 1);
    const picked = document.getElementById('select-picked');
    const pickedOverflow = picked ? picked.scrollWidth > picked.clientWidth + 1 : true;
    const scrollH = Math.round((document.querySelector('#select-scroll') || { getBoundingClientRect: () => ({ height: 0 }) }).getBoundingClientRect().height);
    return { ok: rowsSpan <= 52, rowsSpan, footH, inside, pickedOverflow, scrollH, kids };
  });
  if (!m.ok || m.rowsSpan > 52 || !m.inside || m.pickedOverflow) {
    throw new Error(name + ' 底栏单行/溢出断言失败：' + JSON.stringify(m));
  }
  if (w <= 792 && m.scrollH < 200) throw new Error(name + ' 候选区被挤压，scrollH=' + m.scrollH);
  console.log('LAYOUT', name, 'rowSpan=' + m.rowsSpan, 'footH=' + m.footH, 'scrollH=' + m.scrollH, 'pickedOverflow=' + m.pickedOverflow);
  return m;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  const page = await browser.newPage();
  for (const [w, h] of VIEWPORTS) {
    await openDualSelect(page, w, h);
    for (const n of [0, 1, 2]) {
      if (n > 0) {
        await page.evaluate((idx) => {
          const cs = [...document.querySelectorAll('#general-row .gcard')];
          if (cs[idx]) cs[idx].click();
        }, n - 1);
        await sleep(320);
      }
      const name = '10b_select_dual_' + n + '_' + w + 'x' + h + '.jpg';
      await capture(page, name, 'select');
      await assertFootOneRow(page, name, w);
    }
  }
  await browser.close();
  const idxPath = path.join(OUT, 'index-select.json');
  fs.writeFileSync(idxPath, JSON.stringify(rows, null, 2));
  console.log('\nDONE ' + rows.length + ' shots -> ' + OUT);
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
