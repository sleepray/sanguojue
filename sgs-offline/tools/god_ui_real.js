/* 神将真实对局 UI 探测：无前/神愤、业炎、狂风/大雾
 * 依赖：python3 tools/serve.py 8899 已启动；node tools/god_ui_real.js
 */
'use strict';
const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.SGS_BASE || 'http://127.0.0.1:8899';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const t = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log((pass ? 'PASS ' : 'FAIL ') + id + ' ' + name + ' :: ' + detail); };

async function startWith(p, wantName) {
  for (let seed = 1; seed <= 60; seed++) {
    await p.goto(BASE + '/?mode=5p&screen=select&seed=' + seed + '&packs=神', { waitUntil: 'load' });
    await sleep(700);
    const nm = await p.evaluate(() => { const e = document.querySelector('#screen-select .gc-name'); return e ? e.textContent.trim() : null; });
    if (nm === wantName) {
      await p.evaluate(() => { const c = document.querySelector('#screen-select .general-card') || document.querySelector('#screen-select .gcard'); if (c) c.click(); const ok = document.getElementById('btn-general-confirm'); if (ok && !ok.disabled) ok.click(); });
      await sleep(2400);
      return { seed };
    }
  }
  return { err: 'no-seed' };
}
const waitMyPlay = async (p, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await p.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return !!(r && r.type === 'play'); }); if (v) return true; await sleep(400); } return false; };
const expand = async (p) => { await p.evaluate(() => { const m = document.querySelector('.skill-more[data-more-skills]'); if (m) m.click(); }); await sleep(250); };
const waitPick = async (p, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await p.evaluate(() => !!document.querySelector('#action-bar [data-act="target-confirm"]'))) return true; await sleep(250); } return false; };
const pickSeats = async (p, n, excludeHuman) => {
  await p.evaluate((cnt, excl) => { const s = SGS_UI._state(); const me = s.game.humanSeat; const els = [...document.querySelectorAll('.seat[data-seat]')].filter((e) => { const q = s.game.players[Number(e.dataset.seat)]; return q && q.alive && (!excl || Number(e.dataset.seat) !== me); }).slice(0, cnt); els.forEach((e) => e.click()); }, n, !!excludeHuman);
  await sleep(300);
  await p.evaluate(() => { const ok = document.querySelector('#action-bar [data-act="target-confirm"]'); if (ok && !ok.disabled) ok.click(); });
  await sleep(500);
};
const waitModal = async (p, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const o = await p.evaluate(() => [...document.querySelectorAll('.modal .option-btn, #action-bar [data-act="option"]')].map((b) => b.dataset.id)); if (o.length) return o; await sleep(250); } return null; };
const useSkill = async (p, id, seats) => {
  await expand(p);
  const ready = await p.evaluate((k) => { const r = document.querySelector('[data-skill="' + k + '"]'); return r ? /is-ready/.test(r.className) : false; }, id);
  if (!ready) return { err: 'not-ready' };
  await p.evaluate((k) => { const r = document.querySelector('[data-skill="' + k + '"]'); if (r) r.click(); }, id);
  await sleep(500);
  if (seats) { await pickSeats(p, seats, true); }
  await p.evaluate(() => { const b = document.querySelector('[data-act="play-confirm"]'); if (b && !b.disabled) b.click(); });
  await sleep(1200);
  return { ok: true };
};

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  // ---------- A 神愤（真实对局） ----------
  {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    const started = await startWith(p, '神·吕布');
    if (started.err) t('R1', '神愤真实点通', false, '找不到神吕布候选');
    else {
      await p.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; me.marks = me.marks || {}; me.marks.baonu = 6; SGS_UI.render(s.game); });
      let acts = null;
      for (let i = 0; i < 200; i++) {
        acts = await p.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return r && r.type === 'play' ? r.actions.map((a) => a.skill || a.kind) : null; });
        if (acts && acts.includes('shen_shenfen')) break;
        if (acts) { await p.evaluate(() => { const b = document.querySelector('[data-act="play-end"]'); if (b) b.click(); }); await p.evaluate(() => { const s = SGS_UI._state(); s.game.players[s.game.humanSeat].marks.baonu = 6; }); }
        await sleep(400);
      }
      await expand(p);
      // 先点【无前】（暴怒 6 枚时它与神愤同时在动作里）
      const wq = await useSkill(p, 'shen_wuqian', 1);
      await sleep(600);
      const wqFlag = await p.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; return !!me.flags.shenWuqianWushuang; });
      t('R0', '无前真实点通', !!(wq && wq.ok && wqFlag), '动作可点=' + !!(wq && wq.ok) + '，无双标记=' + wqFlag);
      await p.screenshot({ path: 'out/ui/b9/real_wuqian_done.png' });
      // 重新攒 6 枚，结束本回合，等新回合再点神愤
      await p.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; me.marks.baonu = 6; if (s.pending && s.pending.req) s.pending.req.__seen = true; });
      await p.evaluate(() => { const b = document.querySelector('[data-act="play-end"]'); if (b) b.click(); });
      for (let i = 0; i < 300; i++) {
        const fresh = await p.evaluate(() => { const s = SGS_UI._state(); return !!(s.pending && s.pending.req && s.pending.req.type === 'play' && !s.pending.req.__seen); });
        if (fresh) break;
        await sleep(400);
      }
      await expand(p);
      await p.screenshot({ path: 'out/ui/b9/real_shenfen_bar.png' });
      await useSkill(p, 'shen_shenfen', 0);
      await sleep(1800);
      const fin = await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; return { used: !!(me.used && me.used.shen_shenfen), others: g.players.filter((q) => q.seat !== me.seat).map((q) => q.hp) }; });
      const log = await p.evaluate(() => { const s = SGS_UI._state(); return s.game.logs.slice(-12).map((l) => l.text).join('|'); });
      t('R1', '神愤真实点通', fin.used && /【神愤】/.test(log), 'used=' + fin.used + '，其他人 hp=' + JSON.stringify(fin.others));
      await p.screenshot({ path: 'out/ui/b9/real_shenfen_done.png' });
      await p.close();
    }
  }
  // ---------- B 业炎（真实对局，两段选目标 + 分配） ----------
  {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    const started = await startWith(p, '神·周瑜');
    if (started.err) t('R2', '业炎真实点通', false, '找不到神周瑜候选');
    else {
      await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; me.hand = [g.makeCard('sha', 'spade', 7, 993001), g.makeCard('shan', 'heart', 2, 993002), g.makeCard('tao', 'club', 9, 993003), g.makeCard('wuzhong', 'diamond', 4, 993004)]; SGS_UI.render(g); });
      let ok = false;
      for (let i = 0; i < 300; i++) { const a = await p.evaluate(() => { const s = SGS_UI._state(); const r = s.pending && s.pending.req; return r && r.type === 'play' ? r.actions.map((x) => x.skill || x.kind) : null; }); if (a && a.includes('shen_yeyan')) { ok = true; break; } await sleep(400); }
      await expand(p);
      await p.evaluate(() => { const r = document.querySelector('[data-skill="shen_yeyan"]'); if (r) r.click(); });
      await sleep(500);
      await pickSeats(p, 2, true); // 第一段：出牌栏选目标
      await sleep(300);
      await p.evaluate(() => { const b = document.querySelector('[data-act="play-confirm"]'); if (b && !b.disabled) b.click(); });
      await sleep(900);
      await waitPick(p, 5000);      // 第二段：引擎再发 chooseTargets
      await pickSeats(p, 2, true);
      const allocs = [];
      for (let i = 0; i < 4; i++) {
        const opts = await waitModal(p, 2500);
        if (!opts) break;
        allocs.push(opts);
        await p.evaluate(() => { const b = document.querySelector('.modal .option-btn[data-id="1"], #action-bar [data-act="option"][data-id="1"]'); if (b) b.click(); });
        await sleep(800);
      }
      const fin = await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; return { once: !!(me.once && me.once.shen_yeyan), hp: me.hp, log: g.logs.slice(-10).map((l) => l.text).join('|') }; });
      t('R2', '业炎真实点通', ok && fin.once && /【业炎】/.test(fin.log), '动作出现=' + ok + '，once=' + fin.once + '，分配次数=' + allocs.length + '，hp=' + fin.hp);
      await p.screenshot({ path: 'out/ui/b9/real_yeyan_done.png' });
      await p.close();
    }
  }
  // ---------- C 狂风/大雾（真实对局，结束阶段） ----------
  {
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    const started = await startWith(p, '神·诸葛亮');
    if (started.err) t('R3', '狂风/大雾真实点通', false, '找不到神诸葛亮候选');
    else {
      const stars0 = await p.evaluate(() => { const s = SGS_UI._state(); const me = s.game.players[s.game.humanSeat]; return (me.marks.stars || []).length; });
      if (await waitMyPlay(p, 150000)) {
        await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; me.hand = me.hand.slice(0, Math.max(0, Math.min(me.hand.length, me.hp))); SGS_UI.render(g); });
        await sleep(200);
        await p.evaluate(() => { const b = document.querySelector('[data-act="play-end"]'); if (b) b.click(); });
      }
      await sleep(600);
      const kfOpts = await waitModal(p, 10000);
      await p.screenshot({ path: 'out/ui/b9/real_kuangfeng_prompt.png' });
      if (kfOpts) { await p.evaluate(() => { const b = document.querySelector('.modal .option-btn[data-id="yes"], #action-bar [data-act="option"][data-id="yes"]'); if (b) b.click(); }); await sleep(500); await pickSeats(p, 1, false); }
      const dwOpts = await waitModal(p, 8000);
      await p.screenshot({ path: 'out/ui/b9/real_dawu_prompt.png' });
      if (dwOpts) { await p.evaluate(() => { const b = document.querySelector('.modal .option-btn[data-id="2"], #action-bar [data-act="option"][data-id="2"]'); if (b) b.click(); }); await sleep(500); await pickSeats(p, 2, false); }
      await sleep(1000);
      const fin = await p.evaluate(() => { const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat]; return { stars: (me.marks.stars || []).length, marks: g.players.map((q) => ({ kf: q.marks && q.marks.kuangfeng, dw: q.marks && q.marks.dawu })), log: g.logs.slice(-8).map((l) => l.text).join('|') }; });
      const kf = fin.marks.some((m) => m.kf) && /【狂风】/.test(fin.log);
      const dw = fin.marks.filter((m) => m.dw).length >= 1 && /【大雾】/.test(fin.log);
      t('R3', '狂风/大雾真实点通', !!(kfOpts && dwOpts && kf && dw), '狂风弹窗=' + !!kfOpts + '，大雾弹窗=' + !!dwOpts + '，星 ' + stars0 + '→' + fin.stars + '，标记=' + JSON.stringify(fin.marks.filter((m) => m.kf || m.dw)));
      await p.screenshot({ path: 'out/ui/b9/real_dawu_done.png' });
      await p.close();
    }
  }
  const pass = results.filter((r) => r.pass).length;
  console.log('\nSUMMARY pass=' + pass + ' fail=' + (results.length - pass) + ' total=' + results.length);
  await browser.close();
  process.exit(results.some((r) => !r.pass) ? 1 : 0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(2); });
