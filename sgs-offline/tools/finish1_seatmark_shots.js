#!/usr/bin/env node
// 任务 6 / 收尾1 复核：座位角标截图
// - 身份局（5p 双将，真实武将，不注入任何武将/身份）：主公、未知「?」、玩家标记、阵亡揭示
// - 斗地主：地主双将 / 农民（地主本来就是双将时不注入）
// - B4：主公两步选将（第一步主将 / 第二步副将），792×323 与 1376×1032
// - E3：全部等真实人类出牌，不再 SGS_UI.freeze 伪造请求；副将主公技 fixture 已删除（见 finish1_sub_lord_skill_shots.js）
// 用法：node tools/finish1_seatmark_shots.js [--only=792x323] [--skip=ddz,lordstep,fixture]
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE || 'http://127.0.0.1:8899/';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const VPS = [
  [792, 323], [720, 619], [997, 448], [1280, 800], [1376, 1032], [1600, 720],
];
const LORDSELECT_VPS = [[792, 323], [1376, 1032]];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argOf = (name) => {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.split('=')[1] : '';
};

async function waitIdle(page, label) {
  await page.mouse.move(2, 2).catch(() => {});
  let lastIdle = null;
  for (let i = 0; i < 40; i++) {
    const idle = await page.evaluate(() => {
      const vis = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => {
        const c = getComputedStyle(e), r = e.getBoundingClientRect();
        return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.05 && r.width > 2 && r.height > 2;
      });
      return {
        screen: document.querySelector('.screen.is-active') && document.querySelector('.screen.is-active').id,
        banner: vis('.phase-banner,.skill-banner').length,
        float: vis('.flow-float,.fx-float').length,
        flow: vis('.flow-card,.fx-card,.aim-layer path').length,
        toast: vis('.toast').length,
        tip: vis('.sgs-tooltip.is-on').length,
        overlay: vis('.reveal-box.is-on,.judge-overlay.is-on,.pindian-overlay.is-on,.rescue-banner.is-on,.hand-reveal.is-on,.wugu-tray.is-on,.wugu-tray.is-picking').length,
        prompt: (document.querySelector('#tb-prompt') || {}).textContent || '',
        pending: (() => { const s = SGS_UI._state(); return s.pending && s.pending.req && s.pending.req.type; })(),
        autosave: vis('#autosave-toast').length,
        orbit: (() => {
          const o = document.querySelector('.phase-orbit .orbit-phase, .phase-orbit .orbit-sub');
          if (!o) return '';
          const c = getComputedStyle(o);
          if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.05) return '';
          return String(o.textContent || '').trim();
        })(),
        humanName: (() => {
          const s = SGS_UI._state(); const g = s.game; if (!g) return '';
          const me = g.players[g.humanSeat]; const gen = me && me.general;
          return gen ? (SGS_DATA.generalLabel ? SGS_DATA.generalLabel(gen) : gen.name) : '';
        })(),
        otherNames: (() => {
          const s = SGS_UI._state(); const g = s.game; if (!g) return [];
          return g.players.filter((p) => p.seat !== g.humanSeat && p.general).map((p) => (SGS_DATA.generalLabel ? SGS_DATA.generalLabel(p.general) : p.general.name));
        })(),
      };
    });
    lastIdle = idle;
    // 中央阶段文字只能是通用阶段名（如「出牌阶段」）或指向人类；出现其他玩家名 = 仍是别人的回合
    const orbitOther = (idle.otherNames || []).some((n) => n && idle.orbit.indexOf(n) >= 0);
    const orbitOk = !idle.orbit || !orbitOther || idle.orbit.indexOf('你') >= 0 || (idle.humanName && idle.orbit.indexOf(idle.humanName) >= 0);
    if (idle.screen === 'screen-game' && !idle.banner && !idle.float && !idle.flow && !idle.toast && !idle.tip && !idle.overlay && !idle.autosave && orbitOk &&
        idle.pending === 'play' && /轮到你出牌/.test(idle.prompt)) return idle;
    await sleep(150);
  }
  throw new Error(label + ' 未进入空闲出牌态：' + JSON.stringify(lastIdle));
}

// E3：不再用 SGS_UI.freeze 伪造出牌请求。让对局自然推进，等引擎真正把人类出牌请求送上来；
// 期间人类的其他请求（选将第二步/可选技能/响应）按“不发动/不响应”放行。
async function waitHumanPlay(page, label, timeout) {
  const end = Date.now() + (timeout || 90000);
  let last = null;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      const g = s.game;
      const req = s.pending && s.pending.req;
      const pr = document.getElementById('tb-prompt');
      const b = document.getElementById('phase-banner');
      const bc = b ? getComputedStyle(b) : null;
      const bannerOn = !!(b && Number(bc.opacity) > 0.01 && bc.display !== 'none' && bc.visibility !== 'hidden');
      const modal = !!document.querySelector('#modal-root .modal');
      const opts = document.querySelectorAll('#modal-root .option-btn').length;
      return {
        paused: !!(s.game && s.game.paused),
        resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')),
        started: !!(g && g.started), over: !!(g && g.over),
        type: req && req.type, human: !!(req && req.player && req.player.isHuman),
        step: req && req.dualStep, prompt: (pr && pr.textContent) || '', bannerOn, modal, opts, vis: document.visibilityState, focus: document.hasFocus(),
      };
    });
    last = st;
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error(label + ' 对局已结束');
    if (st.started) {
      if (st.type === 'play' && st.human && !st.bannerOn) return st;
      if (st.type === 'chooseGeneral' && st.human) {
        // 主公两步第二步 / 斗地主地主第二将：选第一张合法卡并确定
        await page.evaluate(() => {
          const ok = (c) => c && c.getAttribute('aria-disabled') !== 'true';
          const c = [...document.querySelectorAll('#general-row .gcard')].find(ok);
          if (c) c.click();
          const b = document.getElementById('btn-general-confirm');
          if (b && !b.disabled) b.click();
        });
        await sleep(300);
        continue;
      }
      if (st.type && st.human) {
        await page.evaluate(() => {
          const s = SGS_UI._state(); const req = s.pending && s.pending.req;
          if (req && req.type === 'chooseOption') {
            const o = req.options || []; const last = o[o.length - 1];
            try { SGS_UI.answerPending(last && last.id != null ? last.id : null); } catch (e) { try { SGS_UI.answerPending(null); } catch (e2) {} }
          } else {
            try { SGS_UI.answerPending(null); } catch (e) {}
          }
        });
        await sleep(250);
        continue;
      }
    }
    if (st.modal && st.opts > 0) {
      await page.evaluate(() => { const o = document.querySelectorAll('#modal-root .option-btn'); if (o.length) o[o.length - 1].click(); });
      await sleep(250);
      continue;
    }
    await sleep(250);
  }
  throw new Error(label + ' 等待真实人类出牌超时：' + JSON.stringify(last));
}

async function shot(page, file, row) {
  // 移开鼠标，避免 hover tooltip 进入截图
  await page.mouse.move(2, 2).catch(() => {});
  await sleep(180);
  await page.screenshot({ path: file, type: 'jpeg', quality: 74 });
  const st = fs.statSync(file);
  row.push({ file: path.relative(path.join(__dirname, '..'), file), bytes: st.size });
}

async function openMenu(page, mode, dual) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('#screen-menu') && document.querySelector('#screen-menu').classList.contains('is-active'), { timeout: 20000 });
  if (mode !== '5p') await page.click('#seg-mode [data-mode="' + mode + '"]');
  else await page.click('#seg-mode [data-mode="5p"]');
  if (dual) await page.click('#seg-dual [data-dual="on"]');
  const pace = await page.$('#seg-pace [data-pace="fast"]');
  if (pace) await pace.click();
  await page.click('#btn-start');
  await page.waitForFunction(() => document.querySelector('#screen-select') && document.querySelector('#screen-select').classList.contains('is-active'), { timeout: 20000 });
  await sleep(200);
}

async function stateOf(page) {
  return page.evaluate(() => {
    const s = SGS_UI._state();
    return {
      screen: s.screen,
      role: s.game && s.game.players[s.game.humanSeat] ? s.game.players[s.game.humanSeat].role : '',
      step: s.pending && s.pending.req ? (s.pending.req.dualStep || '') : '',
      pending: s.pending && s.pending.req ? s.pending.req.type : '',
    };
  });
}

async function confirmTwoStep(page) {
  // 主公两步：主将 → 确定 → 副将 → 确定
  let st = await stateOf(page);
  if (st.step === 'main') {
    await page.click('#general-row .general-card');
    await page.click('#btn-general-confirm');
    await sleep(300);
    st = await stateOf(page);
    if (st.step === 'sub') {
      await page.click('#general-row .general-card');
      await page.click('#btn-general-confirm');
      await sleep(300);
    }
  }
}

async function enterGame(page, players) {
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      return {
        overlay: !!document.querySelector('#modal-root .option-btn'),
        reason: (document.querySelector('#modal-root .modal-reason, #modal-root .modal-title') || {}).textContent || '',
        game: !!document.querySelector('#screen-game') && document.querySelector('#screen-game').classList.contains('is-active'),
        seats: s.game && s.game.players ? s.game.players.length : 0,
      };
    });
    if (st.game && st.seats === players) return true;
    if (st.overlay) {
      const n = await page.evaluate(() => document.querySelectorAll('#modal-root .option-btn').length);
      if (n > 0) await page.evaluate(() => document.querySelectorAll('#modal-root .option-btn')[document.querySelectorAll('#modal-root .option-btn').length - 1].click());
      await sleep(200);
      continue;
    }
    await sleep(120);
  }
  return false;
}

async function startDualGame(page, mode, opts) {
  opts = opts || {};
  for (let attempt = 0; attempt < 10; attempt++) {
    await openMenu(page, mode, true);
    const st = await page.evaluate(() => {
      const s = SGS_UI._state();
      return { role: s.game.players[s.game.humanSeat].role, step: s.pending && s.pending.req ? s.pending.req.dualStep : '' };
    });
    const wantLord = opts.lord === true, wantNonLord = opts.lord === false;
    if ((wantLord && st.role !== 'lord') || (wantNonLord && st.role === 'lord')) { await page.reload(); continue; }
    if (st.step) await confirmTwoStep(page);
    else {
      await page.click('#general-row .general-card');
      await page.click('#general-row .general-card:nth-of-type(2)');
      await page.click('#btn-general-confirm');
    }
    const ok = await enterGame(page, opts.seats != null ? opts.seats : 5);
    if (ok) return;
  }
  throw new Error('双将开局失败：' + mode);
}

function setupStates(page) {
  return page.evaluate(() => {
    const g = SGS_UI._state().game;
    const lord = g.players.find((p) => p.role === 'lord');
    const others = g.players.filter((p) => p.seat !== g.humanSeat && p.role !== 'lord');
    const [a, b, c] = others;
    const applied = [];
    if (a) { SGS_UI._debugSeat(a.seat, { role: 'rebel', revealed: false, alive: true, hp: Math.max(1, a.hp), mark: null }); applied.push({ seat: a.seat, state: 'unknown' }); }
    if (b) { SGS_UI._debugSeat(b.seat, { role: 'rebel', revealed: false, alive: true, hp: Math.max(1, b.hp), mark: 'loyalist' }); applied.push({ seat: b.seat, state: 'marked' }); }
    if (c) { SGS_UI._debugSeat(c.seat, { role: 'rebel', revealed: true, alive: false, hp: 1, mark: null }); applied.push({ seat: c.seat, state: 'dead' }); }
    return { lord: lord ? lord.seat : null, applied };
  });
}

async function assertSeatShot(page) {
  return page.evaluate(() => {
    const g = SGS_UI._state().game;
    const D = window.SGS_DATA || {};
    const persons = [];
    g.players.forEach((p) => {
      if (p.general && p.general.name) persons.push(p.general.name);
      if (p.secondGeneral && p.secondGeneral.name) persons.push(p.secondGeneral.name);
    });
    const dup = persons.filter((n, i) => persons.indexOf(n) !== i);
    const seatKd = Array.from(document.querySelectorAll('#seats .seat')).map((s) => {
      const seat = Number(s.dataset.seat);
      const q = g.players[seat];
      return { seat, bead: (s.querySelector('.seat-kingdom') || {}).textContent || '', kingdom: q ? (q.kingdom || (q.general && q.general.kingdom) || '') : '' };
    });
    const lordBeads = Array.from(document.querySelectorAll('#seats .seat-role')).filter((e) => (e.textContent || '').trim() === '主').map((e) => {
      const s = e.closest('.seat'); const seat = Number(s && s.dataset.seat);
      return { seat, role: g.players[seat] ? g.players[seat].role : null };
    });
    const pfLord = document.querySelector('.pf-role') && document.querySelector('.pf-role').textContent.trim() === '主';
    const dead = Array.from(document.querySelectorAll('#seats .seat.seat-dead')).map((s) => {
      const e = s.querySelector('.seat-role'); const cs = e ? getComputedStyle(e) : null;
      return { seat: Number(s.dataset.seat), filter: cs ? cs.filter : null, opacity: cs ? Number(cs.opacity) : null };
    });
    return { unique: dup.length === 0, dup, seatKd, lordBeads, pfLord, humanRole: g.players[g.humanSeat].role, dead };
  });
}

(async () => {
  const only = argOf('only');
  const skip = (argOf('skip') || '').split(',').filter(Boolean);
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--hide-scrollbars', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const report = [];
  const problems = [];

  for (const [w, h] of VPS) {
    const tag = w + 'x' + h;
    if (only && only !== tag) continue;
    if (skip.indexOf('identity') < 0) {
      let page = null;
      for (let attempt = 0; attempt < 20 && !page; attempt++) {
        const p2 = await browser.newPage();
        await p2.setCacheEnabled(false);
        await p2.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
        try {
          await startDualGame(p2, '5p', { seats: 5 });
          await p2.bringToFront();
          await p2.evaluate(() => { const g = SGS_UI._state().game; if (g && g.started) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
          await waitHumanPlay(p2, tag + ' identity');
          page = p2;
        } catch (e) {
          console.log('RETRY', tag, 'identity', e.message);
          await p2.close().catch(() => {});
        }
      }
      if (!page) throw new Error(tag + ' identity 20 次开局失败');
      const st = await setupStates(page);
      // 冻结出牌请求后可能还有排队中的 +N 牌/飞牌动画：等一次空闲后再隔 900ms 复检，
      // 两次都空闲才拍，避免动画进行中截图（B2）。
      await sleep(900);
      let idle = await waitIdle(page, tag + ' identity');
      await sleep(900);
      idle = Object.assign({}, idle, await waitIdle(page, tag + ' identity(复检)'));
      const check = await assertSeatShot(page);
      if (!check.unique) problems.push(tag + ' identity 人物重复：' + check.dup.join(','));
      check.seatKd.forEach((x) => { if (x.bead !== x.kingdom) problems.push(tag + ' seat' + x.seat + ' 势力珠=' + x.bead + ' 主将势力=' + x.kingdom); });
      check.lordBeads.forEach((x) => { if (x.role !== 'lord') problems.push(tag + ' 主公珠在 seat' + x.seat + ' role=' + x.role); });
      if (check.lordBeads.length !== 1 || check.pfLord) problems.push(tag + ' 主公珠数量异常：seats=' + check.lordBeads.length + ' pf=' + check.pfLord);
      check.dead.forEach((x) => { if (x.filter !== 'none' || x.opacity < 0.95) problems.push(tag + ' 阵亡珠 filter/opacity 异常：' + JSON.stringify(x)); });
      const files = [];
      await shot(page, path.join(OUT, '10b_seatmark_' + tag + '_identity.jpg'), files);
      report.push({ tag, scene: 'identity', idle, states: st, check, files });
      await page.close();
      console.log('OK identity', tag);
    }

    if (skip.indexOf('ddz') < 0) {
      let done = false;
      for (let attempt = 0; attempt < 6 && !done; attempt++) {
        const p2 = await browser.newPage();
        try {
          await p2.setCacheEnabled(false);
          await p2.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
          await openMenu(p2, 'ddz', false);
          await p2.click('#general-row .general-card');
          await p2.click('#btn-general-confirm');
          await p2.bringToFront();
          // 叫/抢地主：优先点「叫地主/抢地主」，让人做地主，保证首回合是人类出牌
          for (let i = 0; i < 40; i++) {
            const st = await p2.evaluate(() => {
              const s = SGS_UI._state(); const req = s.pending && s.pending.req;
              const opts = [...document.querySelectorAll('#modal-root .option-btn')].map((b) => b.textContent.trim());
              return { type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '', opts };
            });
            if (st.type === 'play' && st.human) break;
            if (st.type === 'chooseGeneral' && st.human) {
              await p2.evaluate(() => {
                const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
                if (c) c.click();
                const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click();
              });
              await sleep(350); continue;
            }
            if (st.opts.length) {
              await p2.evaluate(() => {
                const bs = [...document.querySelectorAll('#modal-root .option-btn')];
                const pick = bs.find((b) => /叫地主|抢地主|叫|抢/.test(b.textContent) && !/不叫|不抢/.test(b.textContent)) || bs[bs.length - 1];
                if (pick) pick.click();
              });
              await sleep(350); continue;
            }
            await sleep(250);
          }
          await waitHumanPlay(p2, tag + ' ddz', 40000);
          const info = await p2.evaluate(() => {
            const g = SGS_UI._state().game;
            const l = g.players.find((q) => q.role === 'landlord');
            const persons = []; g.players.forEach((p) => { if (p.general) persons.push(p.general.name); if (p.secondGeneral) persons.push(p.secondGeneral.name); });
            return {
              landlordSecond: !!(l && l.secondGeneral),
              landlord: l ? ((l.general && l.general.name) + '/' + (l.secondGeneral && l.secondGeneral.name)) : '',
              unique: new Set(persons).size === persons.length,
              persons,
            };
          });
          if (!info.landlordSecond) problems.push(tag + ' 斗地主地主不是双将');
          if (!info.unique) problems.push(tag + ' ddz 人物重复：' + info.persons.join(','));
          const idle = await waitIdle(p2, tag + ' ddz');
          const files = [];
          await shot(p2, path.join(OUT, '10b_seatmark_' + tag + '_ddz.jpg'), files);
          report.push({ tag, scene: 'ddz', idle, info, files });
          done = true;
        } catch (e) {
          console.log('RETRY', tag, 'ddz', e.message.slice(0, 80));
        } finally { await p2.close().catch(() => {}); }
      }
      if (!done) problems.push(tag + ' ddz 8 次开局失败');
    }
  }

  // B4：主公两步选将
  if (skip.indexOf('lordstep') < 0) {
    for (const [w, h] of LORDSELECT_VPS) {
      const tag = w + 'x' + h;
      if (only && only !== tag) continue;
      const page = await browser.newPage();
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      let ok = false;
      for (let attempt = 0; attempt < 10 && !ok; attempt++) {
        await openMenu(page, '5p', true);
        const st = await stateOf(page);
        if (st.role !== 'lord') { await page.reload(); continue; }
        ok = true;
      }
      if (!ok) { problems.push(tag + ' lordstep 未随机到主公'); await page.close(); continue; }
      const step1 = await page.evaluate(() => {
        const s = SGS_UI._state(); const r = s.pending && s.pending.req ? s.pending.req : {};
        const cands = (r.candidates || []).map((c) => ({ name: c.name, lord: (c.skills || []).some((id) => SGS_DATA.SKILLS[id] && SGS_DATA.SKILLS[id].lord) }));
        const returnBtn = document.querySelector('#general-row .general-card');
        return { step: r.dualStep, title: (document.querySelector('#select-title') || {}).textContent || '', cands, hasReturn: !!returnBtn, confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '' };
      });
      if (step1.step !== 'main') problems.push(tag + ' 第一步不是 main：' + step1.step);
      if (!/选择主将/.test(step1.title)) problems.push(tag + ' 第一步标题=' + step1.title);
      const files = [];
      await shot(page, path.join(OUT, '10b_lordstep_main_' + tag + '.jpg'), files);
      await page.click('#general-row .general-card');
      await page.click('#btn-general-confirm');
      await sleep(400);
      const step2 = await page.evaluate(() => {
        const s = SGS_UI._state(); const r = s.pending && s.pending.req ? s.pending.req : {};
        return {
          step: r.dualStep, title: (document.querySelector('#select-title') || {}).textContent || '',
          cands: (r.candidates || []).map((c) => ({ name: c.name, lord: (c.skills || []).some((id) => SGS_DATA.SKILLS[id] && SGS_DATA.SKILLS[id].lord) })),
          confirm: (document.getElementById('btn-general-confirm') || {}).textContent || '',
        };
      });
      if (step2.step !== 'sub') problems.push(tag + ' 第二步不是 sub：' + step2.step);
      if (!/选择副将/.test(step2.title)) problems.push(tag + ' 第二步标题=' + step2.title);
      if (step2.cands.some((c) => c.lord)) problems.push(tag + ' 第二步候选含主公技武将：' + step2.cands.filter((c) => c.lord).map((c) => c.name).join(','));
      await shot(page, path.join(OUT, '10b_lordstep_sub_' + tag + '.jpg'), files);
      report.push({ tag, scene: 'lordstep', step1, step2, files });
      await page.close();
      console.log('OK lordstep', tag);
    }
  }

  fs.writeFileSync(path.join(OUT, '10b_seatmark_shots.json'), JSON.stringify({ generated: new Date().toISOString(), problems, report }, null, 1));
  if (problems.length) {
    console.error('PROBLEMS', JSON.stringify(problems, null, 1));
    process.exitCode = 1;
  }
  console.log('DONE', report.length);
  await browser.close();
})().catch((e) => { console.error(e.stack || e); process.exit(1); });
