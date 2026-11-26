#!/usr/bin/env node
/* 1.1.0 收尾1 复核 A9：体力上限 6 与最大上限 7 的平板/大屏取证
 *
 * 真实 5p 双将开局（武将/身份不注入），只把人类座位的 maxHp/hp 设为 6 / 7，
 * 验证平板档「一律勾玉、勾玉数=上限、无数字」。
 * 输出：10b_hp_6_<vp>.jpg、10b_hp_max_<vp>.jpg
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VIEWPORTS = [[1280, 800], [1600, 720], [792, 323], [720, 619]];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function waitIdle(page, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const bad = await page.evaluate(() => {
      const sels = ['.phase-banner', '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.toast', '.sgs-tooltip.is-on', '.aim-layer path', '.wugu-tray.is-on'];
      return sels.filter((s) => [...document.querySelectorAll(s)].some((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
      }));
    });
    if (!bad.length) return true;
    await sleep(200);
  }
  throw new Error('空闲断言超时');
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'], defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 } });
  const rows = [];
  try {
    for (const [w, h] of VIEWPORTS) {
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await page.goto(BASE, { waitUntil: 'load' });
      await page.evaluate(() => { localStorage.removeItem('sgs.menu.b5'); document.querySelector('#seg-mode [data-mode="5p"]').click(); const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d && !d.classList.contains('is-on')) d.click(); document.getElementById('btn-start').click(); });
      // 选将：真实候选里选两张合法卡
      for (let i = 0; i < 120; i++) {
        const st = await page.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return { req: r && r.type, step: r && r.dualStep, cards: document.querySelectorAll('#general-row .gcard').length }; });
        if (st.req === 'chooseGeneral' && st.cards) {
          const need = st.step ? 1 : 2;
          for (let k = 0; k < need; k++) {
            const hit = await page.evaluate(() => { const ok = (c) => c && c.getAttribute('aria-disabled') !== 'true' && !c.classList.contains('is-picked'); const c = [...document.querySelectorAll('#general-row .gcard')].find(ok); if (!c) return false; c.click(); return true; });
            if (hit) await sleep(260);
          }
          await page.evaluate(() => { const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
        }
        // 手气卡/其它弹窗
        const modal = await page.evaluate(() => { const m = document.querySelector('#modal-root .modal'); const o = [...document.querySelectorAll('#modal-root .option-btn')]; return { on: !!m, opts: o.length }; });
        if (modal.on && modal.opts) await page.evaluate(() => { const o = [...document.querySelectorAll('#modal-root .option-btn')]; o[o.length - 1].click(); });
        const started = await page.evaluate(() => { const s = SGS_UI._state(); return !!(s.game && s.game.started && document.getElementById('screen-game').classList.contains('is-active')); });
        if (started) break;
        await sleep(250);
      }
      // 等人类出牌请求，并冻结
      const end = Date.now() + 60000;
      while (Date.now() < end) {
        const st = await page.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return { type: r && r.type, human: !!(r && r.player && r.player.isHuman) }; });
        if (st.type === 'play' && st.human) break;
        if (st.type && st.type !== 'play') await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} });
        await sleep(250);
      }
      await page.evaluate(() => { const g = SGS_UI._state().game; g.pause = () => new Promise(() => {}); SGS_UI.render(g); });
      await sleep(1200);
      const baseNames = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#seats .seat[data-seat]')].map((s) => [s.dataset.seat, parseFloat(getComputedStyle(s.querySelector('.seat-name')).fontSize)])));
      for (const [tag, hp] of [['6', 6], ['max', 7]]) {
        await page.evaluate((v) => { const s = SGS_UI._state(); s.game.players.forEach((p) => { p.maxHp = v; p.hp = v; }); SGS_UI.render(s.game); }, hp);
        await sleep(800);
        await waitIdle(page);
        const phone = h <= 640;
        const chk = await page.evaluate((phone) => {
          const seats = [...document.querySelectorAll('#seats .seat[data-seat]')].map((seat) => {
            const host = seat.querySelector('.seat-hp');
            const sr = seat.getBoundingClientRect();
            const beads = host ? host.querySelectorAll('.bead').length : -1;
            const name = seat.querySelector('.seat-name');
            const hand = seat.querySelector('.seat-hand');
            const nr = name && name.getBoundingClientRect();
            const hr = host && host.getBoundingClientRect();
            const hdr = hand && hand.getBoundingClientRect();
            const num = seat.querySelector('.hp-num');
            const nvis = !!(num && num.getBoundingClientRect().width > 1 && getComputedStyle(num).display !== 'none');
            const nr2 = num ? num.getBoundingClientRect() : null;
            return {
              seat: seat.dataset.seat, beads, num: nvis, text: num ? String(num.textContent || '').trim() : '',
              trunc: !!(num && num.scrollWidth > num.clientWidth + 1),
              inSeat: !!(nr2 && nr2.left >= sr.left - 0.6 && nr2.right <= sr.right + 0.6),
              overlapName: !!(nr && hr && hr.bottom > nr.top + 1 && hr.top < nr.bottom - 1),
              overlapHand: !!(hr && hdr && hr.left < hdr.right - 0.5 && hr.right > hdr.left + 0.5 && hr.top < hdr.bottom - 0.5 && hr.bottom > hdr.top + 0.5),
              nameFont: name ? parseFloat(getComputedStyle(name).fontSize) : 0,
              beadW: host && host.querySelector('.bead') ? host.querySelector('.bead').getBoundingClientRect().width : 0,
            };
          });
          const meHp = document.getElementById('me-hp');
          const me = { beads: meHp ? meHp.querySelectorAll('.bead').length : -1, num: !!(meHp && meHp.classList.contains('is-hp-num')), text: meHp ? String(meHp.textContent || '').trim() : '' };
          const numVisible = [...document.querySelectorAll('.hp-num,.is-hp-num')].some((el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; });
          return { seats, me, numVisible };
        }, phone);
        if (!chk.seats.length) throw new Error(w + 'x' + h + ' 未找到座位');
        if (!phone) {
          if (chk.numVisible) throw new Error(w + 'x' + h + ' 平板档出现数字体力 ' + JSON.stringify(chk));
          const bad = chk.seats.filter((x) => x.beads !== hp);
          if (bad.length) throw new Error(w + 'x' + h + ' 座位勾玉数 ' + JSON.stringify(bad) + ' ≠ 上限 ' + hp);
          if (chk.me.beads !== hp) throw new Error(w + 'x' + h + ' 玩家区勾玉数 ' + chk.me.beads + ' ≠ 上限 ' + hp);
          if (chk.seats.some((x) => x.overlapName || x.overlapHand)) throw new Error(w + 'x' + h + ' 体力压名字/手牌 ' + JSON.stringify(chk.seats));
          if (chk.seats.some((x) => x.beadW < 7.9)) throw new Error(w + 'x' + h + ' 勾玉直径<8 ' + JSON.stringify(chk.seats.map((x) => x.beadW)));
        } else {
          const bad = chk.seats.filter((x) => !x.num || x.text.indexOf(hp + '/' + hp) < 0 || x.trunc || !x.inSeat || x.overlapHand || x.beads < 1);
          if (bad.length) throw new Error(w + 'x' + h + ' 手机体力数字异常 ' + JSON.stringify(bad));
          if (!chk.me.num || chk.me.text.indexOf(hp + '/' + hp) < 0) throw new Error(w + 'x' + h + ' 玩家区手机体力数字异常 ' + JSON.stringify(chk.me));
          const nameChanged = chk.seats.filter((x) => baseNames[x.seat] != null && Math.abs(x.nameFont - baseNames[x.seat]) > 0.1);
          if (nameChanged.length) throw new Error(w + 'x' + h + ' 体力改数字后名字字号变化 ' + JSON.stringify(nameChanged));
        }
        const meInfo = await page.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; return { name: me.general && me.general.name, second: me.secondGeneral && me.secondGeneral.name, skills: me.skills, inactive: me.dualInactiveSkills || [], rows: [...document.querySelectorAll('#me-skills .skill-row')].map((x) => x.textContent.replace(/ⓘ/g, '').trim()) }; });
        console.log('ME', w + 'x' + h, JSON.stringify(meInfo));
        const file = path.join(OUT, '10b_hp_' + tag + '_' + w + 'x' + h + '.jpg');
        await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
        const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
        console.log('SHOT', path.relative(path.join(__dirname, '..'), file), md5, JSON.stringify({ hp, seats: chk.seats.length }));
        rows.push({ file: path.relative(path.join(__dirname, '..'), file), hp, tag, md5, w, h, seats: chk.seats.length });
      }
      await page.close();
    }
    fs.writeFileSync(path.join(OUT, '10b_hp_shots.json'), JSON.stringify(rows, null, 1));
    console.log('HP_OK', rows.length);
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
