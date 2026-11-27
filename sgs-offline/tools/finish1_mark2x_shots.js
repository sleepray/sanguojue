#!/usr/bin/env node
/* E4：标记珠 2 倍图（deviceScaleFactor=2，PNG 裁切不放大），同位置普通「?」珠对照。
 * 真实 5p 双将局，只给一个非主公座位打「忠」标记，另一个保持未知。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPlay(page, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      return { over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', opts: document.querySelectorAll('#modal-root .option-btn').length };
    });
    if (st.over) throw new Error('对局结束');
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.type === 'play' && st.human && /轮到你出牌/.test(st.prompt)) return;
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(200); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(180); continue; }
    await sleep(200);
  }
  throw new Error('等待人类出牌超时');
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 792, height: 323, deviceScaleFactor: 2 });
  let ok = false;
  for (let seed = 2603; seed < 2620 && !ok; seed++) {
    try {
      await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 15000 });
      await page.evaluate(() => { try { localStorage.removeItem('sgs.menu.b5'); } catch (e) {} document.querySelector('#seg-mode [data-mode="5p"]').click(); const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d) d.click(); });
      await page.goto(BASE + '?screen=select&seed=' + seed + '&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral'; }, { timeout: 15000 });
      await page.evaluate(async () => {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 120; i++) {
          const s = SGS_UI._state(); const req = s.pending && s.pending.req;
          if (!req || req.type !== 'chooseGeneral') break;
          const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
          if (c) c.click(); await sleep(180);
          const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); await sleep(220);
        }
      });
      await page.bringToFront();
      await page.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
      await waitPlay(page);
      await page.evaluate(() => {
        const g = SGS_UI._state().game;
        const others = g.players.filter((p) => p.seat !== g.humanSeat && p.role !== 'lord');
        if (others[0]) SGS_UI._debugSeat(others[0].seat, { mark: 'loyalist', role: 'rebel', revealed: false, alive: true });
        if (others[1]) SGS_UI._debugSeat(others[1].seat, { mark: null, role: 'rebel', revealed: false, alive: true });
      });
      await sleep(1800);
      await page.mouse.move(2, 2);
      const crops = await page.evaluate(() => {
        const out = {};
        const g = SGS_UI._state().game;
        const others = g.players.filter((p) => p.seat !== g.humanSeat && p.role !== 'lord');
        const pick = (seat) => {
          const el = document.querySelector('#seats .seat[data-seat="' + seat + '"] .seat-role');
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: r.left - 8, y: r.top - 8, w: r.width + 16, h: r.height + 16, text: el.textContent, op: getComputedStyle(el).opacity, cls: el.className };
        };
        out.marked = pick(others[0].seat);
        out.unknown = pick(others[1].seat);
        return out;
      });
      if (!crops.marked || !crops.unknown) throw new Error('未找到珠子');
      await idle.assertIdle(page, '标记珠2x截图', 15000);
      await page.screenshot({ path: path.join(OUT, '_mark_full2x.png'), type: 'png' });
      const full = path.join(OUT, '_mark_full2x.png');
      const { execFileSync } = require('child_process');
      const py = `from PIL import Image\nimport json,sys\nim=Image.open(r"${full}")\nspec=json.loads(sys.argv[1])\nfor name in ["marked","unknown"]:\n c=spec[name]\n box=(round(c["x"]*2),round(c["y"]*2),round((c["x"]+c["w"])*2),round((c["y"]+c["h"])*2))\n im.crop(box).save(r"${OUT}/10b_mark2x_"+name+".png")\n`;
      execFileSync('python3', ['-c', py, JSON.stringify(crops)]);
      console.log('MARK2X', JSON.stringify(crops));
      fs.writeFileSync(path.join(OUT, '10b_mark2x.json'), JSON.stringify({ crops }, null, 1));
      ok = true;
    } catch (e) { console.log('RETRY seed=' + seed, e.message.slice(0, 80)); await sleep(300); }
  }
  await browser.close();
  if (!ok) { console.error('FAILED'); process.exit(1); }
  console.log('DONE');
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
