const puppeteer = require('puppeteer-core');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
(async () => {
  const w = Number(process.argv[2] || 1280), h = Number(process.argv[3] || 800);
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
  await p.goto('http://127.0.0.1:8899/?demo=1&freeze=play&seed=20261116&speed=0&nofx=1&mode=5p', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await p.waitForFunction(() => { const s = window.SGS_UI && SGS_UI._state && SGS_UI._state(); return !!(s && s.game && s.game.players && s.game.players.length); }, { timeout: 30000 });
  await new Promise(r => setTimeout(r, 800));
  const info = await p.evaluate(() => {
    const g = SGS_UI._state().game;
    const D = window.SGS_DATA;
    const find = (n) => { const k = Object.keys(D.GENERALS).find((x) => D.GENERALS[x].name === n); return k ? D.GENERALS[k] : null; };
    const me = g.players[g.humanSeat];
    const a = find('太史慈'), b = find('卧龙诸葛亮');
    me.general = Object.assign({}, a); me.general.skills = (a.skills || []).slice();
    me.name = a.name; me.skills = me.general.skills.slice();
    me.secondGeneral = null; me.dualInactiveSkills = [];
    if (g.mergeSecondGeneral) g.mergeSecondGeneral(me, Object.assign({}, b, { skills: (b.skills || []).slice() }));
    me.maxHp = 4; me.hp = 4;
    SGS_UI.render(g);
    return null;
  });
  await new Promise(r => setTimeout(r, 500));
  const out = await p.evaluate(() => {
    const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { t: +r.top.toFixed(1), b: +r.bottom.toFixed(1), h: +r.height.toFixed(1), scrollH: e.scrollHeight, clientH: e.clientHeight, ov: cs.overflowY, display: cs.display }; };
    const block = document.querySelector('.me-skills-block');
    const list = document.querySelector('#me-skills');
    const panel = document.querySelector('#human-panel');
    const sibs = [];
    if (block) { let s = block.nextElementSibling; while (s) { sibs.push({ cls: s.className, ...R(s) }); s = s.nextElementSibling; } }
    return { block: R(block), list: R(list), panel: R(panel), sibs, children: [...document.querySelector('#me-skills').children].map((e)=>e.className+'@'+e.getBoundingClientRect().height.toFixed(0)),
    judgeBlock: (()=>{const b=[...document.querySelectorAll('#human-panel .human-right .me-block')][2]; return b?b.outerHTML.slice(0,400):null;})(),
    panelKids: [...document.querySelector('#human-panel').querySelectorAll('.human-right > *')].map((e)=>({cls:e.className, h:+e.getBoundingClientRect().height.toFixed(1), txt:(e.innerText||'').replace(/\s+/g,' ').slice(0,30)})),
    rows: [...document.querySelectorAll('#me-skills .skill-row')].map((e) => { const r=e.getBoundingClientRect(); return e.textContent.trim().slice(0,12)+'@'+r.height.toFixed(0); }), more: [...document.querySelectorAll('#me-skills .skill-more')].map((e) => e.textContent), moreR: (()=>{const m=document.querySelector('.skill-more'); if(!m) return null; const r=m.getBoundingClientRect(); return {t:+r.top.toFixed(1),h:+r.height.toFixed(1)};})() };
  });
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})();
