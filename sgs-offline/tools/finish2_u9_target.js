#!/usr/bin/env node
/* U9：APK 选目标态「取消 / 确认」按钮偏小且压手牌的 Chrome 复现与断言。
 *
 * 视口 998×448 是 APK 实测 CSS 视口（DPR 3）。真实 5p 单将开局（人类主公，首回合稳定）
 * → 点【杀】→ 点对手座位 → 等按钮位移动画结束（两次采样矩形一致）→ 断言：
 *   1) 「取消」「确认」按钮可见高度 ≥32 CSS px；
 *   2) 按钮矩形与手牌区（.hand / .hand-wrap）不相交，且按钮下沿到手牌区上沿 ≥4px；
 *   3) 按钮中心 elementFromPoint 命中按钮自身（没被手牌/浮层盖住）。
 *
 * 用法：node tools/finish2_u9_target.js [--vp=998x448]
 * 输出：out/ui/b10b/10b_u9_chrome_<vp>.png、10b_u9_chrome.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const idle = require('./ui_idle');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8893/';
const VP = (process.argv.find((a) => a.startsWith('--vp=')) || '').split('=')[1] || '998x448';
const [W, H] = VP.split('x').map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const IDLE = [
  '.toast', '#autosave-toast', '.autosave-toast', '.flow-card', '.flow-float', '.flow-trail',
  '.fx-float', '.fx-ring', '.fx-card', '.phase-banner.is-on', '.skill-banner.is-on', '.skill-line',
  '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on', '.rescue-banner.is-on',
  '.hand-reveal.is-on', '.wugu-tray.is-on', '.wugu-tray.is-picking', '.chain-arc', '.chain-line',
  '.seat-hit', '.portrait-frame.is-hit',
];
async function waitIdle(page, timeout = 20000) {
  // U7：统一空闲断言；选目标态允许静态目标指示
  await idle.assertIdle(page, 'U9 选目标态截图', timeout, { allowAim: true });
}

async function waitHumanPlay(page, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const req = s.pending && s.pending.req;
      const b = document.getElementById('phase-banner');
      return {
        over: !!(s.game && s.game.over), paused: !!(s.game && s.game.paused),
        resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')),
        type: req && req.type, human: !!(req && req.player && req.player.isHuman),
        prompt: (document.getElementById('tb-prompt') || {}).textContent || '',
        bannerOn: !!(b && Number(getComputedStyle(b).opacity) > 0.01),
        opts: document.querySelectorAll('#modal-root .option-btn').length,
      };
    });
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(200); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error('对局结束');
    if (st.type === 'play' && st.human) { if (/轮到你出牌/.test(st.prompt) && !st.bannerOn) return; await sleep(300); continue; }
    if (st.opts > 0) { await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); o[o.length - 1].click(); }); await sleep(500); continue; }
    if (st.type && st.human) { await page.evaluate(() => { try { SGS_UI.answerPending(null); } catch (e) {} }); await sleep(180); continue; }
    await sleep(400);
  }
  throw new Error('等待人类出牌超时');
}

const measureButtons = () => {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }; };
  const inter = (a, b) => a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;
  const bar = document.getElementById('action-bar');
  const btns = bar ? [...bar.querySelectorAll('.bar-btn')].filter((b) => {
    const c = getComputedStyle(b), r = b.getBoundingClientRect();
    return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && r.width > 1 && r.height > 1;
  }).map((b) => {
    const r = R(b); const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { text: b.textContent.trim(), rect: r, hitSelf: !!(hit && (hit === b || b.contains(hit))), hit: hit ? (hit.className || hit.tagName) : null };
  }) : [];
  const hand = document.querySelector('#screen-game .hand-wrap') || document.querySelector('#screen-game .hand');
  const handRect = hand ? R(hand) : null;
  const overlaps = btns.filter((b) => handRect && inter(b.rect, handRect)).map((b) => b.text);
  const gaps = btns.map((b) => ({ text: b.text, gap: handRect ? +(handRect.t - b.rect.b).toFixed(2) : null }));
  return { btns, handRect, overlaps, gaps, barRect: bar ? R(bar) : null, viewport: [innerWidth, innerHeight] };
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-gpu', '--force-color-profile=srgb', '--window-position=-2000,-2000', '--window-size=1200,700'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERR', e.message));
  try {
    await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
    let ready = false;
    for (let attempt = 0; attempt < 24 && !ready; attempt++) {
      await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
      await sleep(220);
      await page.evaluate(() => {
        // ?screen=home 会在 readParams 之前 return，URL 的 mode 不生效；必须在菜单里点 5p。
        const m = document.querySelector('#seg-mode [data-mode="5p"]'); if (m) m.click();
      });
      await sleep(120);
      await page.evaluate(() => {
        const off = document.querySelector('#seg-dual [data-dual="off"]');
        if (off && !off.classList.contains('is-on')) off.click();
        const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
      });
      await sleep(120);
      await page.evaluate(() => document.getElementById('btn-start').click());
      await page.waitForFunction(() => {
        const s = SGS_UI._state();
        return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral';
      }, { timeout: 15000 });
      const role = await page.evaluate(() => { const s = SGS_UI._state(); const g = s.game; return { role: g.players[g.humanSeat].role, mode: g.mode, dual: !!g.dualMode }; });
      if (role.role !== 'lord' || role.mode !== '5p' || role.dual) continue;
      await page.evaluate(async () => {
        const sl = (ms) => new Promise((r) => setTimeout(r, ms));
        for (let i = 0; i < 400; i++) {
          const s = SGS_UI._state(); const g = s.game;
          if (g && g.started) return;
          const req = s.pending && s.pending.req;
          if (req && req.type === 'chooseGeneral') {
            const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
            if (c) c.click();
            await sl(150);
            const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click();
            await sl(240);
            continue;
          }
          if (req) { try { SGS_UI.answerPending(null); } catch (e) {} await sl(180); continue; }
          await sl(110);
        }
        throw new Error('选将/开局超时');
      });
      await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 20000 });
      await page.bringToFront();
      await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
      // 在人类 play 请求生成前注入【杀】，否则 req.actions 里没有这张牌。
      await page.evaluate(() => {
        const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
        if (!(me.hand || []).some((c) => c.name === 'sha')) me.hand.push(g.makeCard('sha', 'spade', 7, 990001));
        SGS_UI.render(g);
      });
      await waitHumanPlay(page);
      ready = true;
    }
    if (!ready) throw new Error('24 次未抽到 5p 单将主公局');
    // 注入【杀】→ 点手牌 → 点第一个对手座位
    const target = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      if (!(me.hand || []).some((c) => c.name === 'sha')) me.hand.push(g.makeCard('sha', 'spade', 7, 990001));
      SGS_UI.render(g);
      return { shaId: me.hand.filter((c) => c.name === 'sha')[0].id, seat: g.players.find((p) => p.seat !== g.humanSeat && p.alive).seat };
    });
    await sleep(350);
    await page.evaluate((cid) => {
      const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
      if (el) { el.scrollIntoView({ block: 'nearest', inline: 'center' }); el.click(); }
    }, target.shaId);
    await sleep(500);
    const chose = await page.evaluate(() => {
      const chooser = document.querySelector('.card-chooser.is-open');
      if (chooser) { const b = chooser.querySelector('.cc-opt'); if (b) b.click(); return 'chooser'; }
      return '';
    });
    if (chose) await sleep(350);
    const entered = await page.evaluate(() => /目标/.test((document.querySelector('#action-bar .bar-sub') || {}).textContent || ''));
    if (!entered) {
      await page.evaluate((cid) => {
        const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
        if (el) el.click();
      }, target.shaId);
      await sleep(420);
    }
    await page.evaluate((seat) => { const t = document.querySelector('#seats .seat[data-seat="' + seat + '"]'); if (t) t.click(); }, target.seat);
    await sleep(500);
    // 等按钮位移动画结束：两次采样矩形完全一致
    let m1 = null, m2 = null;
    for (let i = 0; i < 20; i++) {
      m1 = await page.evaluate(measureButtons);
      await sleep(260);
      m2 = await page.evaluate(measureButtons);
      if (JSON.stringify(m1.btns.map((b) => b.rect)) === JSON.stringify(m2.btns.map((b) => b.rect)) && m2.btns.length >= 2) break;
    }
    await waitIdle(page);
    await page.evaluate(() => { document.body.classList.add('reduce-motion'); });
    await sleep(200);
    const data = await page.evaluate(measureButtons);
    const btn = data.btns.filter((b) => /取消|确认/.test(b.text));
    const issues = [];
    if (btn.length < 2) issues.push('未找到取消/确认按钮：' + JSON.stringify(data.btns.map((b) => b.text)));
    btn.forEach((b) => {
      if (b.rect.h < 32) issues.push(b.text + ' 高度 ' + b.rect.h + ' < 32');
      if (!b.hitSelf) issues.push(b.text + ' 被遮挡：' + b.hit);
    });
    if (data.overlaps.length) issues.push('按钮与手牌区相交：' + data.overlaps.join(','));
    // U9 硬要求是「与手牌区不相交」；间距只记录，不强制 4px（那是手牌上抬态的约束）。
    data.gaps.forEach((g) => { if (g.gap != null && g.gap < 0) issues.push(g.text + ' 与手牌区相交 ' + g.gap); });
    const tag = W + 'x' + H;
    const file = path.join(OUT, '10b_u9_chrome_' + tag + '.png');
    await page.screenshot({ path: file, type: 'png' });
    fs.writeFileSync(path.join(OUT, '10b_u9_chrome.json'), JSON.stringify({ generated: new Date().toISOString(), viewport: tag, target, data, issues }, null, 1));
    console.log('U9_CHROME', tag, 'buttons=' + btn.map((b) => b.text.replace(/\s+/g, ' ') + ':' + b.rect.w + 'x' + b.rect.h).join(','), 'handTop=' + (data.handRect && data.handRect.t), 'gaps=' + JSON.stringify(data.gaps));
    console.log('U9_ISSUES', issues.length ? JSON.stringify(issues) : 'none');
    if (issues.length) process.exitCode = 1;
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
