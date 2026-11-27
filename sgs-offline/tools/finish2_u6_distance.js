#!/usr/bin/env node
/* U6：不可选座位「超距」角标的实际不透明度 / 对比度测量与前后取证。
 *
 * 实际不透明度 = 自身 opacity × 所有祖先 opacity × 所有祖先 filter 里的 brightness 乘积。
 * 要求 ≥0.85，且文字与自身背景的 WCAG 对比度 ≥4.5。
 *
 * 真实 5p 双将开局（人类主公）→ 人类出牌 → 注入【杀】→ 点选（进入选目标态）→
 * 等空闲（选目标态允许静态瞄准线）→ 逐座位测量 + 截图。
 *
 * 用法：
 *   node tools/finish2_u6_distance.js --phase=before          # 现状基线（不修）
 *   node tools/finish2_u6_distance.js --phase=after --assert  # 修复后断言 + 覆盖 10b_distance_after_*
 * 输出：out/ui/b10b/10b_u6_{before|after}_<vp>.jpg、10b_u6_distance.json、10b_u6_zoom.png（after）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui', 'b10b');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8893/';
const PHASE = (process.argv.find((a) => a.startsWith('--phase=')) || '').split('=')[1] || 'before';
const ASSERT = process.argv.includes('--assert');
const VPS = [[792, 323], [720, 619], [1280, 800]];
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
  const end = Date.now() + timeout;
  let bad = [];
  while (Date.now() < end) {
    bad = await page.evaluate((sels) => {
      const out = [];
      sels.forEach((sel) => document.querySelectorAll(sel).forEach((el) => {
        const r = el.getBoundingClientRect(), c = getComputedStyle(el);
        if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && out.indexOf(sel) < 0) out.push(sel);
      }));
      return out;
    }, IDLE).catch(() => ['<evaluate failed>']);
    bad = bad.filter((x) => x !== '.aim-layer path');
    if (!bad.length) return;
    await sleep(120);
  }
  throw new Error('空闲断言超时：' + bad.join(','));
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

async function openGame(page, vp) {
  await page.setViewport({ width: vp[0], height: vp[1], deviceScaleFactor: 1 });
  for (let attempt = 0; attempt < 24; attempt++) {
    await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
    await sleep(220);
    await page.evaluate(() => {
      // ?screen=home 会在 readParams 之前 return，URL 的 mode 不生效；必须在菜单里点 5p。
      const m = document.querySelector('#seg-mode [data-mode="5p"]'); if (m) m.click();
    });
    await sleep(120);
    await page.evaluate(() => {
      const d = document.querySelector('#seg-dual [data-dual="on"]'); if (d && !d.classList.contains('is-on')) d.click();
      const p = document.querySelector('#seg-pace [data-pace="fast"]'); if (p) p.click();
    });
    await sleep(120);
    await page.evaluate(() => document.getElementById('btn-start').click());
    await page.waitForFunction(() => {
      const s = SGS_UI._state();
      return document.getElementById('screen-select').classList.contains('is-active') && s.pending && s.pending.req && s.pending.req.type === 'chooseGeneral';
    }, { timeout: 15000 });
    const info = await page.evaluate(() => { const s = SGS_UI._state(); const g = s.game; return { role: g.players[g.humanSeat].role, mode: g.mode, dual: !!g.dualMode, players: g.players.length }; });
    if (info.role !== 'lord' || info.mode !== '5p' || !info.dual || info.players !== 5) { continue; }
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
    // 必须在人类 play 请求生成前注入【杀】：req.actions 在请求生成时按当时手牌算，
    // 出牌后再注入这张牌不会出现在可选动作里（点击会报「这张牌现在不能使用」）。
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      if (!(me.hand || []).some((c) => c.name === 'sha')) me.hand.push(g.makeCard('sha', 'spade', 7, 990001));
      SGS_UI.render(g);
    });
    await waitHumanPlay(page);
    await sleep(320);
    const shaId = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      const c = (me.hand || []).filter((x) => x.name === 'sha')[0]; return c ? c.id : null;
    });
    if (shaId == null) continue;
    let entered = false;
    for (let k = 0; k < 6 && !entered; k++) {
      await page.evaluate((cid) => {
        const el = document.querySelector('.hand-card[data-cid="' + cid + '"]');
        if (el) { el.scrollIntoView({ block: 'nearest', inline: 'center' }); el.click(); }
      }, shaId);
      await sleep(420);
      let st = await page.evaluate(() => {
        const bar = document.querySelector('#action-bar');
        const sub = (document.querySelector('#action-bar .bar-sub') || {}).textContent || '';
        const title = (document.querySelector('#action-bar .bar-title') || {}).textContent || '';
        const chooser = document.querySelector('.card-chooser.is-open');
        const cancel = !!(bar && bar.querySelector('[data-act="play-cancel"]'));
        const n = [...document.querySelectorAll('#seats .seat-distance')].filter((el) => {
          const c = getComputedStyle(el), r = el.getBoundingClientRect();
          return c.display !== 'none' && Number(c.opacity) > 0.2 && r.width > 2 && r.height > 2;
        }).length;
        return { title, sub, chooser: !!chooser, cancel, dists: n };
      });
      if (st.chooser) {
        await page.evaluate(() => { const b = document.querySelector('.card-chooser.is-open .cc-opt'); if (b) b.click(); });
        await sleep(380);
        st = await page.evaluate(() => {
          const sub = (document.querySelector('#action-bar .bar-sub') || {}).textContent || '';
          const n = [...document.querySelectorAll('#seats .seat-distance')].filter((el) => {
            const c = getComputedStyle(el), r = el.getBoundingClientRect();
            return c.display !== 'none' && Number(c.opacity) > 0.2 && r.width > 2 && r.height > 2;
          }).length;
          return { sub, dists: n };
        });
      }
      entered = /目标/.test(st.sub) && st.dists > 0;
      if (!entered) {
        console.log('U6_RETRY', vp.join('x'), 'k=' + k, JSON.stringify(st));
        if (st.cancel) {
          await page.evaluate(() => { const b = document.querySelector('#action-bar [data-act="play-cancel"]'); if (b) b.click(); });
          await sleep(220);
        }
      }
    }
    if (!entered) throw new Error(vp.join('x') + ' 无法进入选目标态');
    await page.mouse.move(2, 2);
    await page.evaluate(() => { document.body.classList.add('reduce-motion'); });
    await waitIdle(page);
    await page.evaluate(async () => {
      try { await document.fonts.ready; } catch (e) {}
      await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await sleep(250);
    return true;
  }
  throw new Error(vp.join('x') + ' 24 次未抽到主公 5p 双将');
}

const measure = () => {
  const parseFilter = (f) => {
    let b = 1;
    if (!f || f === 'none') return b;
    const re = /brightness\(([^)]+)\)/g; let m;
    while ((m = re.exec(f))) {
      const v = String(m[1]).trim();
      b *= v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v);
    }
    return b;
  };
  const eff = (el) => {
    let op = 1, bright = 1; const chain = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = getComputedStyle(n);
      const o = Number(c.opacity);
      const f = c.filter;
      if (Number.isFinite(o) && o !== 1) { op *= o; chain.push((n.id ? '#' + n.id : n.className || n.tagName) + ' op=' + o); }
      const bb = parseFilter(f);
      if (bb !== 1) { bright *= bb; chain.push((n.id ? '#' + n.id : n.className || n.tagName) + ' brightness=' + bb); }
    }
    return { effective: +(op * bright).toFixed(3), opacityProduct: +op.toFixed(3), brightnessProduct: +bright.toFixed(3), chain };
  };
  const lum = (rgb) => {
    const m = /rgba?\(([^)]+)\)/.exec(rgb); if (!m) return 0;
    const p = m[1].split(',').map((x) => parseFloat(x));
    const ch = p.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const contrast = (fg, bgA, bgB) => {
    // bgA（元素背景，含 alpha）叠在 bgB（座位/页面底色）上
    const ma = /rgba?\(([^)]+)\)/.exec(bgA); const mb = /rgba?\(([^)]+)\)/.exec(bgB);
    if (!ma || !mb) return 0;
    const a = ma[1].split(',').map(parseFloat), b = mb[1].split(',').map(parseFloat);
    const alpha = a.length > 3 ? a[3] : 1;
    const bg = [0, 1, 2].map((i) => Math.round(a[i] * alpha + b[i] * (1 - alpha)));
    const l1 = lum('rgb(' + bg.join(',') + ')'), l2 = lum(fg);
    return +((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2);
  };
  return [...document.querySelectorAll('#seats .seat .seat-distance')].map((el) => {
    const c = getComputedStyle(el), r = el.getBoundingClientRect();
    const visible = c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && r.width > 2 && r.height > 2;
    if (!visible) return null;
    const seat = el.closest('.seat');
    const seatBg = getComputedStyle(seat).backgroundColor || 'rgb(13,17,20)';
    const e = eff(el);
    return {
      seat: seat.dataset.seat, cls: seat.className, text: el.textContent.trim(),
      rect: { l: +r.left.toFixed(1), t: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
      ownOpacity: c.opacity, color: c.color, background: c.backgroundColor,
      ...e, contrast: contrast(c.color, c.backgroundColor, seatBg),
    };
  }).filter(Boolean);
};

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--hide-scrollbars', '--disable-gpu', '--force-color-profile=srgb', '--disable-lcd-text',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-position=-2000,-2000', '--window-size=900,700'],
  });
  const rows = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    for (const vp of VPS) {
      // 「超距」是 U6 的取证对象：若这局人类武将带马术/攻击范围加成导致全是「距 1」，重开一局。
      let data = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        await openGame(page, vp);
        data = await page.evaluate(measure);
        if (data.some((d) => d.text === '超距')) break;
        console.log('U6_RETRY_NO_OOR', vp.join('x'), 'attempt=' + attempt, data.map((d) => d.text).join(','));
        data = null;
      }
      if (!data) throw new Error(vp.join('x') + ' 6 局都没有「超距」角标');
      const tag = vp[0] + 'x' + vp[1];
      const file = path.join(OUT, '10b_u6_' + PHASE + '_' + tag + '.jpg');
      await page.screenshot({ path: file, type: 'jpeg', quality: 80 });
      const out = (PHASE === 'after') ? path.join(OUT, '10b_distance_after_' + tag + '.jpg') : null;
      if (out) await page.screenshot({ path: out, type: 'jpeg', quality: 78 });
      rows.push({ vp: tag, phase: PHASE, file: path.relative(ROOT, file), overwrite: out ? path.relative(ROOT, out) : null, distances: data });
      const bad = data.filter((d) => d.text === '超距');
      console.log('U6', tag, '超距=' + bad.length, bad.map((d) => 'eff=' + d.effective + ' contrast=' + d.contrast + ' op=' + d.ownOpacity + ' [' + d.chain.join(';') + ']').join(' | ') || '（本局无超距）');
      if (ASSERT && PHASE === 'after') {
        const low = data.filter((d) => d.effective < 0.85 || d.contrast < 4.5);
        if (low.length) throw new Error(tag + ' 距离角标可读性不达标：' + JSON.stringify(low));
      }
    }
    fs.writeFileSync(path.join(OUT, '10b_u6_distance.json'), JSON.stringify({ generated: new Date().toISOString(), phase: PHASE, rows }, null, 1));
    // 放大超距角标：after 阶段拼一张 4x 取证图
    if (PHASE === 'after') {
      const py = [
        'import json,sys',
        'from PIL import Image, ImageDraw',
        'rows=json.load(open(sys.argv[1]))["rows"]',
        'crops=[]',
        'for r in rows:',
        '  im=Image.open(sys.argv[2]+"/10b_u6_after_"+r["vp"]+".jpg")',
        '  ds=[d for d in r["distances"] if d["text"]=="超距"]',
        '  for d in ds[:2]:',
        '    x,y,w,h=d["rect"]["l"],d["rect"]["t"],d["rect"]["w"],d["rect"]["h"]',
        '    box=(max(0,int(x)-3),max(0,int(y)-3),min(im.width,int(x+w)+3),min(im.height,int(y+h)+3))',
        '    c=im.crop(box).resize(((box[2]-box[0])*4,(box[3]-box[1])*4),Image.NEAREST)',
        '    crops.append((r["vp"],c))',
        'if crops:',
        '  pad=8; label_h=18',
        '  W=sum(c.width+pad for _,c in crops)+pad; H=max(c.height for _,c in crops)+label_h+pad*2',
        '  out=Image.new("RGB",(W,H),(12,14,16)); dr=ImageDraw.Draw(out); x=pad',
        '  for tag,c in crops:',
        '    out.paste(c,(x,label_h+pad)); dr.text((x,4),tag,fill=(230,220,190)); x+=c.width+pad',
        '  out.save(sys.argv[2]+"/10b_u6_distance_zoom.png")',
      ].join('\n');
      execFileSync(process.env.PYTHON || 'python3', ['-c', py, path.join(OUT, '10b_u6_distance.json'), OUT], { encoding: 'utf8' });
      console.log('ZOOM out/ui/b10b/10b_u6_distance_zoom.png');
    }
    console.log('U6_SUMMARY', JSON.stringify({ phase: PHASE, rows: rows.length }));
  } finally { await browser.close(); }
})().catch((e) => { console.error('FAILED', e.stack || e); process.exit(1); });
