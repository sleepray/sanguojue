#!/usr/bin/env node
'use strict';
const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VPS = [[792,323],[915,412],[997,448],[1067,480],[1280,576],[1600,720],[720,619],[1280,800],[1376,1032],[412,915]];
(async () => {
  const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new', args: ['--no-sandbox'] });
  let p0 = 0, p1 = 0;
  for (const [w,h] of VPS) {
    const p = await b.newPage(); await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    await p.goto('http://127.0.0.1:8899/?mode=5p&seed=9&screen=home', { waitUntil: 'load' }); await sleep(500);
    await p.evaluate(() => { document.querySelector('#seg-mode [data-mode="5p"]').click(); document.querySelector('#seg-dual [data-dual="on"]').click(); document.getElementById('btn-start').click(); });
    await p.waitForFunction(() => SGS_UI._state().pending && SGS_UI._state().pending.req.type === 'chooseGeneral');
    await p.evaluate(() => { document.querySelectorAll('#general-row .general-card')[0].click(); document.querySelectorAll('#general-row .general-card')[1].click(); document.getElementById('btn-general-confirm').click(); });
    for (let i = 0; i < 60; i++) {
      const st = await p.evaluate(() => { const s = SGS_UI._state(); return { started: !!(s.game && s.game.started), game: s.screenActive && s.screenActive.game, modal: !!document.querySelector('#modal-root .modal') }; });
      if (st.started && st.game) break;
      await p.evaluate(() => { const b = document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn'); if (b && !b.disabled) b.click(); });
      await sleep(250);
    }
    await p.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.pause = () => new Promise(() => {}); SGS_UI.render(g); } });
    await sleep(700);
    const out = await p.evaluate(() => {
      const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      const overlap = (a, c) => a && c && Math.min(a.r, c.r) - Math.max(a.l, c.l) > 4 && Math.min(a.b, c.b) - Math.max(a.t, c.t) > 4;
      const hand = R(document.getElementById('hand')), bar = R(document.getElementById('action-bar'));
      const seats = [...document.querySelectorAll('#seats .seat')].map(R);
      const skills = R(document.getElementById('me-skills'));
      const bad = [];
      if (overlap(hand, bar)) bad.push('hand/action');
      for (const s of seats) if (overlap(s, hand)) bad.push('seat/hand');
      if (skills && skills.h > 2 && skills.b > innerHeight + 2) bad.push('skills/bottom');
      if (hand && (hand.l < -2 || hand.r > innerWidth + 2 || hand.b > innerHeight + 2)) bad.push('hand/out');
      if (bar && (bar.l < -2 || bar.r > innerWidth + 2 || bar.b > innerHeight + 2)) bad.push('bar/out');
      return { bad, hand, bar, skills };
    });
    console.log('VIEWPORT', w + 'x' + h, 'issues=' + JSON.stringify(out.bad));
    if (out.bad.some((x) => /hand\/action|seat\/hand|out/.test(x))) p1++; else if (out.bad.length) p0++;
    await p.close();
  }
  console.log('DUAL_LAYOUT P0=' + p0 + ' P1=' + p1 + ' viewports=' + VPS.length);
  await b.close();
  process.exit(p0 + p1 ? 1 : 0);
})().catch((e) => { console.error(e.stack); process.exit(1); });
