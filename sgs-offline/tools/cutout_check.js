#!/usr/bin/env node
/* 挖孔屏检测：914×411、摄像头分别在左侧和右侧，6 个画面
 *   1) 可点、可读的内容不得落进摄像头所在的方块（侧边正中 48×48）
 *   2) 底色必须铺到屏幕两边：牌桌、顶栏、玩家区左右都贴边
 *   3) 摄像头换边（左右翻转手机）后页面自动重排
 *   node tools/cutout_check.js [--shots=目录]
 *   node tools/cutout_check.js --control        # 对照组：停用 css/cutout.css，必须报错
 *   node tools/cutout_check.js --control=push   # 对照组：把整个页面往里推（旧做法），必须报错
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const BASE = process.env.QA_BASE || 'http://127.0.0.1:8899/';
const arg = (k) => { const a = process.argv.find(x => x === '--' + k || x.startsWith('--' + k + '=')); return a ? (a.split('=')[1] || 'on') : null; };
const CONTROL = arg('control'), SHOTS = arg('shots');
const CUT = 49, W = 914, H = 411;
const GAME = '?demo=1&freeze=play&seed=20261116&speed=0&nofx=1&mode=';
const SCENES = { menu: '?screen=menu&hero=23', select: '?screen=select', '5p': GAME + '5p', '8p': GAME + '8p', '1v1': GAME + '1v1', '3v3': GAME + '3v3' };

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const launch = () => puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--mute-audio'] });
  let pass = 0, fail = 0;
  const run = async (browser, name) => {
    const page = await browser.newPage();
    await page.setBypassServiceWorker(true);
    await page.setViewport({ width: W, height: H, deviceScaleFactor: 2 });
    await page.goto(BASE + SCENES[name] + '&cb=' + Date.now(), { waitUntil: 'load' });
    await new Promise(r => setTimeout(r, 1800));
    for (const side of ['left', 'right']) {
      const bad = await page.evaluate(async (side, CUT, control) => {
        const st = document.documentElement.style;
        st.setProperty('--cut-l', (side === 'left' ? CUT : 0) + 'px');
        st.setProperty('--cut-r', (side === 'right' ? CUT : 0) + 'px');
        if (control === 'on') document.querySelector('link[href*="cutout"]').disabled = true;
        if (control === 'push') { const a = document.getElementById('app').style; a.left = side === 'left' ? CUT + 'px' : 0; a.right = side === 'right' ? CUT + 'px' : 0; }
        // 换边后页面必须自己重排：这里不手动发 resize，只数它有没有发
        let fired = 0;
        const onResize = () => { fired++; };
        window.addEventListener('resize', onResize);
        // 飘字、飞牌的位置在出现时就定了，等它们播完再量
        for (let i = 0; i < 40 && (i < 6 || document.querySelector('.flow-float, .flow-card')); i++) await new Promise(r => setTimeout(r, 100));
        window.removeEventListener('resize', onResize);
        const out = [], cy = innerHeight / 2, x0 = side === 'left' ? 0 : innerWidth - 48;
        document.querySelectorAll('.screen.is-active *').forEach(e => {
          const r = e.getBoundingClientRect();
          if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') return;
          const text = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
          if (!text && !e.matches('button, .seat, .gcard, .hand-card, .portrait-frame, img')) return;
          if (r.left < x0 + 48 && r.right > x0 && r.top < cy + 24 && r.bottom > cy - 24) out.push('压住摄像头：' + (e.className || e.tagName));
        });
        document.querySelectorAll('.screen.is-active, .screen.is-active > .table, .screen.is-active > .topbar, .screen.is-active > .human').forEach(e => {
          const r = e.getBoundingClientRect();
          if (r.left > 0.5 || r.right < innerWidth - 0.5) out.push('没有铺满：' + (e.id || e.className));
        });
        if (!fired) out.push('换边后没有重排');
        return out;
      }, side, CUT, CONTROL);
      if (bad.length) fail++; else pass++;
      console.log((bad.length ? '[FAIL] ' : '[PASS] ') + name + ' 摄像头在' + (side === 'left' ? '左' : '右') + (bad.length ? ' — ' + bad.slice(0, 4).join('；') : ''));
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '_' + side + '.png') });
    }
    await page.close();
  };
  const names = Object.keys(SCENES);
  await Promise.all([names.filter((_, i) => i % 2), names.filter((_, i) => !(i % 2))].map(async l => {
    // 每路用自己的浏览器：后台标签页不渲染，换边监听不会触发
    const browser = await launch();
    for (const n of l) await run(browser, n);
    await browser.close();
  }));
  console.log('CUTOUT ' + JSON.stringify({ pass, fail }));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
