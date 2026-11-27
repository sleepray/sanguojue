#!/usr/bin/env node
/* 1.1.0 收尾1 · APK 走查（全部重拍，保存前做场景 + 内容 + 空闲断言）
 *
 * 断言失败 → 抛错且不落盘，避免再出现「文件名与画面不符」。
 *  - menu_*   必须是主菜单，且 #btn-start 可见；menu_continue 还要求继续按钮可见
 *  - select_* 必须是选将页，.gcard>0、底栏单行；select_two 还要求已选两张。
 *             任务 0.1：不注入 candidates，只在真实候选里点合法组合；找不到就「换一批」，
 *             多次仍找不到则回主菜单换种子重开。主公候选固定段必须 >0 且全部带主公技。
 *             任务 4.2 后兼容 req.dualStep==='main'/'sub' 的两步选将（每步各截一张）。
 *             主公两步选将取证：FORCE_LORD=1 / --force-lord（默认按自然身份，优先覆盖副将主公技详情）。
 *  - detail   必须存在 .general-info-mask + [data-gi-close]，双将还要求 .gi-dual-art
 *  - game_*   必须是对局页，座位数=玩家数，#me-portrait 可见；任务 0.2 还要求先等到
 *             玩家自己的 play 请求（顶栏文案「轮到你出牌」）或明确的玩家请求态，
 *             并等手牌布局稳定，不能在 AI 准备阶段/动画中拍摄
 *
 * 输出：out/ui/b10b/10b_apk_*.png + index-apk.json（路径 / 时间 / MD5 / 断言）
 */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const idle = require('./ui_idle');
const apk = require('./apk_capture');

const ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const OUT = path.join(__dirname, '..', 'out', 'ui', 'b10b');
const APK = process.env.APK || path.join(__dirname, '..', '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline.apk');
const PKG = 'io.sanguoduel.offline';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
const rows = [];
const COMMIT = (() => { try { return require('child_process').execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, encoding: 'utf8' }).trim(); } catch (e) { return null; } })();
let adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024 });
const adbBin = (...a) => execFileSync(ADB, a, { maxBuffer: 40 * 1024 * 1024 });

let lastShotMd5 = null;
// adb screencap 是设备真实画面。对局里倒计时/AI 状态会持续动，不能要求多帧完全一致；
// 这里延时等界面落定后取单帧，只拦截「与上一张完全相同」的卡帧。
async function saveShot(name) {
  const file = path.join(OUT, name);
  await sleep(1200);
  let buf = null, md5 = '';
  for (let i = 0; i < 6; i++) {
    buf = adbBin('exec-out', 'screencap', '-p');
    md5 = crypto.createHash('md5').update(buf).digest('hex');
    if (md5 !== lastShotMd5) break;
    await sleep(450);
  }
  if (md5 === lastShotMd5) throw new Error(name + ' 截图与上一张相同（疑似卡帧）');
  fs.writeFileSync(file, buf);
  lastShotMd5 = md5;
  console.log('SHOT', name, md5);
  return md5;
}

(async () => {
  // 1) 安装并启动（模拟器 /data 紧张时 -r 覆盖安装可能报 INSUFFICIENT_STORAGE；
  //    已安装同包时继续走查，最后用 versionName 记录实际版本）
  if (fs.existsSync(APK)) {
    console.log('INSTALL', APK, fs.statSync(APK).size + 'B');
    try { adb('install', '-r', APK); } catch (e) {
      console.log('WARN 覆盖安装失败，改为卸载后全新安装：' + String(e.message || e).split('\n')[0]);
      try { adb('uninstall', PKG); } catch (e2) { /* 未安装 */ }
      adb('install', APK);
    }
  }
  const installed = (() => { try { return adb('shell', 'pm', 'path', PKG).trim(); } catch (e) { return ''; } })();
  if (!installed) throw new Error('APK 未安装且覆盖安装失败');
  console.log('INSTALLED', installed);
  adb('shell', 'am', 'force-stop', PKG);
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
  await sleep(2500);
  let pid = '';
  for (let i = 0; i < 30; i++) {
    try { pid = adb('shell', 'pidof', PKG).trim(); } catch (e) { pid = ''; }
    if (pid) break;
    await sleep(500);
  }
  if (!pid) throw new Error('未拿到 WebView 进程 pid');
  adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + pid);
  await sleep(800);

  // 2) 连接 WebView CDP（force-stop 重启后需要重新 attach）
  async function attach() {
    let page = null;
    for (let i = 0; i < 60; i++) {
      try {
        const list = JSON.parse(execFileSync('curl', ['-s', '--max-time', '3', 'http://127.0.0.1:9222/json'], { encoding: 'utf8' }));
        page = list.find((x) => x.type === 'page') || list[0];
        if (page) break;
      } catch (e) { /* retry */ }
      await sleep(750);
    }
    if (!page) throw new Error('WebView CDP 不可用');
    console.log('CDP page', page.url || page.id);
    const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
    let id = 0; const pending = new Map();
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP WebSocket 连接超时')), 15000);
      ws.on('open', () => { clearTimeout(t); res(); });
      ws.on('error', (e) => { clearTimeout(t); rej(e); });
    });
    const ev = (expr, awaitP) => new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => { pending.delete(i); rej(new Error('CDP eval 超时: ' + String(expr).slice(0, 60))); }, 15000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) return rej(new Error(JSON.stringify(m.error))); res(m.result && m.result.result && m.result.result.value); });
      ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: !!awaitP, returnByValue: true } }));
    });
    const waitFor = async (expr, timeout = 15000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await ev(expr)) return true; await sleep(250); } return false; };
    const call = (method, params) => new Promise((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => { pending.delete(i); rej(new Error('CDP call 超时: ' + method)); }, 20000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) return rej(new Error(JSON.stringify(m.error))); res(m.result); });
      ws.send(JSON.stringify({ id: i, method, params: params || {} }));
    });
    return { ws, ev, waitFor, call };
  }
  let cdp = await attach();
  const ev = (a, b) => cdp.ev(a, b);
  const waitFor = (a, b) => cdp.waitFor(a, b);
  // 退出应用再进入：force-stop 不会清自动档，主菜单应出现「继续游戏」
  const relaunch = async () => {
    try { cdp.ws.close(); } catch (e) { /* ignore */ }
    adb('forward', '--remove', 'tcp:9222');
    adb('shell', 'am', 'force-stop', PKG);
    await sleep(600);
    adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
    await sleep(2500);
    let p2 = '';
    for (let i = 0; i < 30; i++) { try { p2 = adb('shell', 'pidof', PKG).trim(); } catch (e) { p2 = ''; } if (p2) break; await sleep(500); }
    if (!p2) throw new Error('重启后未拿到 pid');
    adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + p2);
    await sleep(800);
    cdp = await attach();
    const ok = await waitFor(`(()=>typeof SGS_UI!=='undefined'&&!!SGS_UI._state&&document.readyState==='complete')()`, 20000);
    if (!ok) throw new Error('重启后页面未就绪');
    // onPageFinished 后才淡出原生启动图（220ms）；DOM 就绪可能更早，必须等原生层收尾
    await sleep(2200);
  };

  // 3.3 空闲断言：阶段大字 / 飞行牌 / 浮字 / 瞄准线 / 五谷 / toast / 全屏结算层 / 技能线。
  // 手牌在 DOM 里是 .hand-card，代码中没有 `.hand .card.is-dealt` 这类发牌动画类，
  // 所以「手牌未排好」改用 waitHandStable() 的几何稳定断言兜底，不写不存在的选择器。
  // U7：空闲断言统一走 tools/ui_idle.js（APK 侧用 CDP 求值）
  const idleCheck = async () => {
    await idle.assertIdleCdp(ev, 'APK 截图', 12000);
  };
  const scene = () => ev(`([...document.querySelectorAll('.screen')].find(e=>e.classList.contains('is-active'))||{}).id`);
  const waitAnimations = async () => {
    for (let i = 0; i < 24; i++) {
      const n = await ev(`(()=>{try{return document.getAnimations().filter(a=>a.playState==='running').length}catch(e){return 0}})()`);
      if (!n) return;
      await sleep(120);
    }
  };
  const handSig = () => ev(`(()=>{const hs=[...document.querySelectorAll('#screen-game .hand-card')];const w=document.querySelector('#screen-game .hand-wrap');const wr=w?w.getBoundingClientRect():{width:0,height:0};return hs.length+'|'+Math.round(wr.width)+'x'+Math.round(wr.height)+'|'+hs.map(el=>{const r=el.getBoundingClientRect();return [Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)].join(',')}).join(';')})()`);
  // 手牌布局稳定：连续两次采样（160ms）数量/位置/尺寸完全一致，避免「手牌未排好」时拍摄。
  const waitHandStable = async (timeout = 4000) => {
    const end = Date.now() + timeout;
    let prev = '';
    while (Date.now() < end) {
      const cur = await handSig();
      if (cur && cur === prev) return cur;
      prev = cur;
      await sleep(160);
    }
    throw new Error('手牌布局未稳定：' + prev);
  };
  // 0.2：对局首帧必须落在玩家自己的操作请求上（优先 play），顶栏文案必须是对应请求，
  // 不能是「X 的准备阶段 · 思考中…」「等待开始…」。
  const ACTION_TYPES = ['play', 'response', 'chooseCards', 'chooseTargets', 'chooseOption', 'chooseCardFrom', 'arrange', 'pickFrom', 'chooseHiddenCard', 'distribute'];
  const WAIT_BAD_PROMPT = ['准备阶段', '判定阶段', '摸牌阶段', '弃牌阶段', '结束阶段', '思考中', '等待开始', '等待其他角色行动'];
  const waitForPlayerAction = async (timeout = 45000, opts = {}) => {
    const requirePlay = !!opts.requirePlay;
    const declineOthers = !!opts.declineOthers;
    const declined = [];
    const end = Date.now() + timeout;
    let last = null;
    while (Date.now() < end) {
      const st = await ev(`(()=>{const s=SGS_UI._state();const req=s.pending&&s.pending.req;const g=s.game;
        const pr=document.getElementById('tb-prompt');
        const prompt=pr?String(pr.textContent||'').trim():'';
        const banner=document.getElementById('phase-banner');
        let bannerOn=false;
        if(banner){const c=getComputedStyle(banner);const r=banner.getBoundingClientRect();bannerOn=!(c.display==='none'||c.visibility==='hidden'||Number(c.opacity)<=0.01)&&r.width>1&&r.height>1;}
        return{type:(req&&req.type)||null,human:!!(req&&req.player&&(req.player.isHuman||(g&&req.player.seat===g.humanSeat))),prompt,bannerOn,started:!!(g&&g.started),over:!!(g&&g.over),turn:g&&g.turnCount};})()`);
      last = st;
      if (!st || !st.started) { await sleep(200); continue; }
      if (st.over) throw new Error('对局已结束，未等到玩家操作：' + JSON.stringify(st));
      if (!st.human) { await sleep(200); continue; }
      if (WAIT_BAD_PROMPT.some((t) => st.prompt.indexOf(t) >= 0)) { await sleep(200); continue; }
      if (st.type === 'play') {
        if (st.prompt.indexOf('轮到你出牌') < 0) { await sleep(200); continue; } // 顶栏可能晚一帧刷新
        if (st.bannerOn) { await sleep(150); continue; }
        return Object.assign({ declined: declined.slice() }, st);
      }
      if (ACTION_TYPES.indexOf(st.type) >= 0) {
        if (!st.prompt) { await sleep(200); continue; }
        if (requirePlay && declineOthers) {
          // 玩家回合外的可选响应（如无懈）：按「不响应」放行，继续等自己的出牌请求
          declined.push({ type: st.type, prompt: st.prompt });
          if (st.type === 'chooseOption') {
            // 技能可选发动：选最后一项（通常为「不发动/取消」），避免 null 不生效导致卡住
            await ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req;const o=(req&&req.options)||[];const last=o[o.length-1];const ans=last&&last.id!=null?last.id:null;try{SGS_UI.answerPending(ans)}catch(e){try{SGS_UI.answerPending(null)}catch(e2){}}return true})()`);
          } else {
            await ev(`(()=>{try{SGS_UI.answerPending(null)}catch(e){};return true})()`);
          }
          await sleep(250);
          continue;
        }
        if (requirePlay) { await sleep(200); continue; }
        return Object.assign({ declined: declined.slice() }, st);
      }
      await sleep(200);
    }
    throw new Error('等待玩家操作超时（' + timeout + 'ms）：' + JSON.stringify(last));
  };
  // 0.1：只在真实候选里选；不写 req.candidates / me.candidates。
  const selectReq = () => ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req,g=s.game;if(!req)return null;const me=g&&g.players?g.players[g.humanSeat]:null;return{type:req.type,dual:!!req.dual,dualStep:req.dualStep||null,count:(req.candidates||[]).length,reason:req.reason||'',humanRole:me&&me.role};})()`);
  const lordCandidateCheck = () => ev(`(()=>{const s=SGS_UI._state(),g=s.game;const lord=g.players.find(p=>p.role==='lord');if(!lord)return{skip:true,reason:'非身份局'};
    const has=(x)=>typeof g.hasLordSkill==='function'?g.hasLordSkill(x):!!(x&&Array.isArray(x.skills)&&x.skills.some(id=>SGS_DATA.SKILLS[id]&&SGS_DATA.SKILLS[id].lord));
    const fixed=lord.lordCandidatesFixed|0,cands=lord.candidates||[],bad=[];
    for(let i=0;i<Math.min(fixed,cands.length);i++){if(!has(cands[i]))bad.push(i);}
    return{skip:false,fixed,total:cands.length,bad,names:cands.slice(0,fixed).map(x=>x&&x.name)};})()`);
  const assertLordCandidates = async (tag) => {
    const r = await lordCandidateCheck();
    if (!r || r.skip) { console.log('LORD_CANDIDATES_SKIP', tag, r && r.reason); return r; }
    if (!(r.fixed > 0)) throw new Error(tag + ' 主公候选固定段为空：' + JSON.stringify(r));
    if (r.bad.length) throw new Error(tag + ' 主公候选固定段混入无主公技武将：' + JSON.stringify(r));
    console.log('LORD_CANDIDATES_OK', tag, 'fixed=' + r.fixed + '/' + r.total, JSON.stringify(r.names));
    return r;
  };
  // 返回真实候选里的合法点选方案；只读，不写 candidates。
  const legalSelection = () => ev(`(()=>{const s=SGS_UI._state(),g=s.game,req=s.pending&&s.pending.req;if(!req||req.type!=='chooseGeneral')return{err:'非选将请求'};
    const cands=req.candidates||[];
    const base=x=>String((x&&x.name)||'').replace(/^(界|神|SP|谋)[·.]?/,'');
    const taken=(typeof g.takenPersons==='function')?g.takenPersons(g.players[g.humanSeat]):new Set();
    const single=[];
    for(let i=0;i<cands.length;i++){const a=cands[i];if(!a)continue;if(taken.has(base(a)))continue;single.push(i);}
    const hasLord=x=>!!(x&&Array.isArray(x.skills)&&x.skills.some(id=>SGS_DATA.SKILLS[id]&&SGS_DATA.SKILLS[id].lord));
    const pairs=[];
    if(req.dual){
      for(let i=0;i<cands.length;i++)for(let j=0;j<cands.length;j++){
        if(i===j)continue;const a=cands[i],b=cands[j];if(!a||!b)continue;
        if(taken.has(base(a)))continue;
        if(a.pack==='神')continue;
        if(b.pack==='神'&&!req.dualGod)continue;
        if(base(a)===base(b))continue;
        if(taken.has(base(b)))continue;
        if(g.dualForbidden&&g.dualForbidden(a,b))continue;
        pairs.push([i,j]);
      }
      // 非主公双将优先让副将带主公技：这样详情里能稳定覆盖「副将主公技不生效」标注。
      pairs.sort((p,q)=>(hasLord(cands[q[1]])?1:0)-(hasLord(cands[p[1]])?1:0));
    }
    return{dual:!!req.dual,dualStep:req.dualStep||null,single,pairs:pairs.slice(0,24),count:cands.length,names:cands.map(x=>x&&x.name)};})()`);
  const clickSwapCandidates = async () => {
    const before = await ev(`(()=>{const r=SGS_UI._state().pending&&SGS_UI._state().pending.req;return ((r&&r.candidates)||[]).map(x=>x&&x.id).join(',')})()`);
    const clicked = await ev(`(()=>{const b=document.getElementById('btn-swap-candidates');if(!b||b.disabled)return false;b.click();return true})()`);
    if (!clicked) return false;
    const changed = await waitFor(`(()=>{const r=SGS_UI._state().pending&&SGS_UI._state().pending.req;return ((r&&r.candidates)||[]).map(x=>x&&x.id).join(',')!==${JSON.stringify(before)}})()`, 6000);
    await sleep(300);
    return changed;
  };
  // 找一对合法双将（或单将）组合；找不到就换一批，最多 maxSwaps 次。返回 null 表示需要换种子重开。
  const findSelectPlan = async (tag, maxSwaps = 8) => {
    let swaps = 0;
    for (let attempt = 0; attempt <= maxSwaps; attempt++) {
      if (attempt > 0) {
        if (!(await clickSwapCandidates())) return null;
        swaps += 1;
      }
      const st = await legalSelection();
      if (!st || st.err) throw new Error(tag + ' 读取真实候选失败：' + JSON.stringify(st));
      if (!st.dual) {
        if (st.single.length) return { mode: 'single', idx: [st.single[0]], names: [st.names[st.single[0]]], swaps, total: st.count };
        console.log('WARN', tag, '单将候选全部被占，换一批');
        continue;
      }
      if (st.pairs.length) {
        const pair = st.pairs[0];
        return { mode: 'pair', idx: [pair[0], pair[1]], names: [st.names[pair[0]], st.names[pair[1]]], swaps, total: st.count };
      }
      console.log('SWAP_TRY', tag, '第 ' + (attempt + 1) + ' 次：候选无合法双将组合', JSON.stringify({ count: st.count, dualStep: st.dualStep }));
    }
    return null;
  };
  const applySelectPlan = async (plan) => {
    if (!plan) throw new Error('选将方案为空');
    await ev(`(()=>{const cs=[...document.querySelectorAll('#general-row .gcard')];const want=${JSON.stringify(plan.idx)};want.forEach(i=>{if(cs[i])cs[i].click()});return true})()`);
    await sleep(320);
    if (plan.mode === 'pair') {
      const got = await ev(`(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return m&&s?[Number(m.dataset.index),Number(s.dataset.index)]:null})()`);
      if (!got || got[0] !== plan.idx[0] || got[1] !== plan.idx[1]) throw new Error('双将点选结果与计划不符：want=' + JSON.stringify(plan.idx) + ' got=' + JSON.stringify(got));
    } else {
      const n = await ev(`document.querySelectorAll('#general-row .gcard.is-picked').length`);
      if (n !== 1) throw new Error('单将点选数量异常：' + n);
    }
  };
  const confirmSelect = async (tag) => {
    const st = await ev(`(()=>{const b=document.getElementById('btn-general-confirm');return b?{found:true,disabled:!!b.disabled}:{found:false}})()`);
    if (!st || !st.found) throw new Error(tag + ' 缺少确认按钮');
    if (st.disabled) throw new Error(tag + ' 确认按钮仍禁用（所选组合不合法或未选够）');
    await ev(`(()=>{document.getElementById('btn-general-confirm').click();return true})()`);
    await sleep(300);
  };
  const pickOneForStep = async (tag, step, depth = 0) => {
    const info = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,req=s.pending&&s.pending.req;if(!req)return null;
      const cands=req.candidates||[];
      const main=req.mainGeneral||req.main||req.mainPick||null;
      const base=x=>String((x&&x.name)||'').replace(/^(界|神|SP|谋)[·.]?/,'');
      const taken=(typeof g.takenPersons==='function')?g.takenPersons(g.players[g.humanSeat]):new Set();
      const mainName=main?base(main):'';
      const out=[];
      for(let i=0;i<cands.length;i++){const c=cands[i];if(!c)continue;if(taken.has(base(c)))continue;
        if(${JSON.stringify(step)}==='main'&&c.pack==='神')continue;
        if(${JSON.stringify(step)}==='sub'&&mainName&&base(c)===mainName)continue;
        out.push({i,name:c.name,pack:c.pack});}
      return{step:req.dualStep||null,mainName,out};})()`);
    if (!info || !info.out.length) {
      if (depth > 0) return null;
      const swapped = await clickSwapCandidates();
      if (!swapped) return null;
      return pickOneForStep(tag, step, depth + 1);
    }
    const pick = info.out[0];
    await ev(`(()=>{const cs=[...document.querySelectorAll('#general-row .gcard')];if(cs[${pick.i}])cs[${pick.i}].click();return true})()`);
    await sleep(260);
    return pick;
  };
  // 兼容任务 4.2 的两步选将：有 dualStep 就按步点选，否则点两张。
  const autoSelectCurrent = async (tag) => {
    const req = await selectReq();
    if (!req || req.type !== 'chooseGeneral') return false;
    if (req.dualStep === 'main' || req.dualStep === 'sub') {
      const one = await pickOneForStep(tag, req.dualStep);
      if (!one) return false;
      await confirmSelect(tag + ' ' + req.dualStep);
      return true;
    }
    const plan = await findSelectPlan(tag, 4);
    if (!plan) return false;
    await applySelectPlan(plan);
    await confirmSelect(tag);
    return true;
  };
  const selectAllGenerals = async (tag, max = 3) => {
    let n = 0;
    for (; n < max; n++) {
      const req = await selectReq();
      if (!req || req.type !== 'chooseGeneral') return n;
      if (!(await autoSelectCurrent(tag + '#' + (n + 1)))) return -1;
      await sleep(300);
    }
    return n;
  };
  const waitGameStarted = async (tag, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      // 只把「可见」弹窗算阻塞：选将结束后的隐藏 .modal 节点仍留在 DOM 里，
      // 按节点存在判断会一直点隐藏按钮，导致 waits 超时（1v1 复现）。
      const st = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;const m=document.querySelector('#modal-root .modal');let vis=false;if(m){const r=m.getBoundingClientRect(),c=getComputedStyle(m);vis=r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01;}return{started:!!(g&&g.started),modal:vis}})()`);
      if (st.started && !st.modal) return st;
      if (st.modal) await ev(`(()=>{const m=document.querySelector('#modal-root .modal');if(!m)return true;const btns=[...m.querySelectorAll('button')].filter(b=>!b.disabled&&b.getBoundingClientRect().width>1);const b=btns.find(x=>/确认|确定|关闭|继续|换牌|出战/.test(x.textContent))||btns.find(x=>/btn-primary/.test(x.className))||btns[btns.length-1];if(b)b.click();return true})()`);
      await sleep(250);
    }
    throw new Error(tag + ' 等待开局超时：' + JSON.stringify(await ev(`(()=>{const s=SGS_UI._state(),g=s.game;const m=document.querySelector('#modal-root .modal');let vis=false;if(m){const r=m.getBoundingClientRect(),c=getComputedStyle(m);vis=r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01;}return{started:!!(g&&g.started),modal:vis,modalText:m?m.innerText.slice(0,120):null}})()`)));
  };
  let lastAction = '';
  /* V1：动作按钮矩形（CSS px），截图后按 DPR 在设备真实帧上取色校验。 */
  const BTN_PROBE = `(() => {
    const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
    const vis = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
    const bar = document.getElementById('action-bar');
    const btns = bar ? [...bar.querySelectorAll('.bar-btn')].filter(vis).map((b) => {
      const r = R(b); const hit = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2);
      return { text: b.textContent.trim(), kind: b.classList.contains('is-primary') ? 'primary' : (b.classList.contains('is-danger') ? 'danger' : 'plain'), rect: r, hitSelf: !!(hit && (hit === b || b.contains(hit))), hit: hit ? (hit.className || hit.tagName) : null };
    }) : [];
    return { btns: btns, dpr: window.devicePixelRatio || 1 };
  })()`;
  const saveAsserted = async (name, want, extraCheck, extraLabel) => {
    await idleCheck();
    await waitAnimations();
    if (want === 'game') { await waitHandStable(); await idleCheck(); }
    const cur = await scene();
    if (cur !== 'screen-' + want) throw new Error(name + ' 场景不符：期望 ' + want + '，实际 ' + cur);
    if (extraCheck) {
      const ok = await ev(extraCheck);
      if (!ok) throw new Error(name + ' 内容断言失败：' + extraLabel);
    }
    // V1：断言时量按钮；截图后按同一矩形取像素。被弹层遮住的按钮（hitSelf=false）不校验颜色。
    let btnProbe = null;
    if (want === 'game') {
      try {
        const bm = await ev(BTN_PROBE);
        const list = (bm.btns || []).filter((b) => b.hitSelf && b.rect.h >= 24);
        if (list.length) btnProbe = { dpr: bm.dpr || 1, buttons: list.map((b) => ({ label: b.text, kind: b.kind, rect: b.rect })) };
      } catch (e) { btnProbe = null; }
    }
    const md5 = await saveShot(name);
    let pixelLabel = '';
    if (btnProbe) {
      const dv = apk.validateButtons(path.join(OUT, name), path.join(OUT, name.replace(/\.png$/, '_rects.png')), btnProbe.dpr, btnProbe.buttons);
      if (!dv.ok) throw new Error(name + ' 像素校验失败：' + dv.results.filter((r) => !r.ok).map((r) => r.reason).join('；'));
      pixelLabel = 'pixelOK(' + dv.results.map((r) => r.label.replace(/[0-9]+s$/, '')).join('/') + ')';
    }
    // 像素层兜底：原生启动图 / 空白帧的 PNG 会非常小，DOM 断言看不到原生 splash
    const minBytes = want === 'menu' ? 150 * 1024 : (want === 'select' ? 300 * 1024 : 250 * 1024);
    const fsize = fs.statSync(path.join(OUT, name)).size;
    if (fsize < minBytes) { fs.unlinkSync(path.join(OUT, name)); throw new Error(name + ' 画面内容异常（PNG ' + fsize + 'B < ' + minBytes + 'B，疑似原生启动图/空白帧）'); }
    const asserts = ['scene=' + want, 'idle', want === 'game' ? 'handStable' : '', extraLabel || '', pixelLabel, want === 'game' && lastAction ? 'action=' + lastAction : '', 'png>=' + minBytes + 'B'].filter(Boolean).join('; ');
    rows.push({ file: 'out/ui/b10b/' + name, time: new Date().toISOString(), commit: COMMIT, md5, bytes: fsize, scene: want, action: want === 'game' ? (lastAction || null) : null, assertions: asserts });
  };
  const menu = async () => { lastAction = ''; await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`); await sleep(700); };

  // 3) 主菜单（等页面脚本就绪，避免在启动图/空 WebView 上断言）
  const ready = await waitFor(`(()=>typeof SGS_UI!=='undefined'&&typeof SGS_DATA!=='undefined'&&document.readyState==='complete'&&!!SGS_UI._state)()`, 20000);
  if (!ready) throw new Error('页面脚本未就绪：' + JSON.stringify(await ev(`({ready:document.readyState,ui:typeof SGS_UI,href:location.href})`)));
  await menu();
  await waitFor(`(()=>{const m=document.getElementById('screen-menu');return !!(m&&m.classList.contains('is-active'))})()`, 8000);
  await saveAsserted('10b_apk_menu.png', 'menu', `(()=>{const m=document.getElementById('screen-menu');const b=document.getElementById('btn-start');return !!(m&&m.classList.contains('is-active')&&b&&b.getBoundingClientRect().width>40)})()`, '主菜单 + #btn-start 可见');

  // 4) 5p 双将选将（任务 0.1：真实候选，不注入；任务 0.2：首帧等玩家出牌请求）
  const enter5pDualSelect = async () => {
    await menu();
    await ev(`(()=>{const b=document.querySelector('#seg-mode [data-mode="5p"]');if(b&&!b.classList.contains('is-on'))b.click();const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();document.getElementById('btn-start').click();return true})()`);
    if (!(await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.dual)`, 12000))) throw new Error('未进入双将选将');
    await sleep(400);
  };
  const footOneRow = `(()=>{const f=document.querySelector('#screen-select .sel-foot');if(!f)return false;const fb=f.getBoundingClientRect();const ks=[...f.children].filter(el=>{const c=getComputedStyle(el);return c.display!=='none'&&el.getBoundingClientRect().width>1&&c.position!=='absolute'});const ys=ks.map(el=>el.getBoundingClientRect());const top=Math.min(...ys.map(r=>r.top)),bot=Math.max(...ys.map(r=>r.bottom));const pk=document.getElementById('select-picked');return (bot-top)<=52&&ys.every(r=>r.left>=fb.left-1&&r.right<=fb.right+1)&&(!pk||pk.scrollWidth<=pk.clientWidth+1)})()`;
  let selectFlow = null;
  // 任务 5 要「主公两步选将」截图，但 4.2 的主公副将候选排除了主公技武将，
  // 强制主公会导致 10b_apk_detail 无法出现「副将主公技不生效」标注（0.3/3.1 的取证点）。
  // 因此强制主公改为可选：FORCE_LORD=1 / --force-lord 时最多重开 24 次拿主公；
  // 默认按自然身份走（非主公时走真实候选双将，并优先选副将带主公技的组合以覆盖 0.3）。
  const FORCE_LORD = /^(1|true|yes|on)$/i.test(String(process.env.FORCE_LORD || '')) || process.argv.indexOf('--force-lord') >= 0;
  const MAX_SELECT_TRIES = FORCE_LORD ? 24 : 3;
  for (let gameTry = 0; gameTry < MAX_SELECT_TRIES && !selectFlow; gameTry++) {
    await enter5pDualSelect();
    const req0 = await selectReq();
    if (!req0) throw new Error('双将选将请求缺失');
    console.log('SELECT_REQ', JSON.stringify(req0));
    if (FORCE_LORD && req0.humanRole !== 'lord') {
      console.log('WARN 5p 人类不是主公（' + req0.humanRole + '），换种子重开以取证主公两步选将（第 ' + (gameTry + 1) + ' 次）');
      await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`);
      await sleep(600);
      continue;
    }
    // 0.1 断言：主公候选固定段（带主公技的卡）数量 >0，且这些卡全部带主公技。
    await assertLordCandidates('10b_apk_select');
    if (req0.dualStep === 'main' || req0.dualStep === 'sub') {
      // 任务 4.2 之后：主公两步选将。每步「点选 → 截图（含主/副角标与已选文案）→ 确定」。
      const step = req0.dualStep;
      const stepMain = async () => {
        const one = await pickOneForStep('10b_apk_select', 'main');
        if (!one) throw new Error('两步选将找不到合法主将候选：' + JSON.stringify(req0));
        console.log('STEP_PICK', 'main', one.name);
        await saveAsserted('10b_apk_select.png', 'select',
          `(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req;const c=document.querySelectorAll('#general-row .gcard').length;const f=document.querySelector('#screen-select .sel-foot');const title=(document.getElementById('select-title')||{}).textContent||'';const m=document.querySelector('#general-row .gcard.is-dual-main');const picked=(document.getElementById('select-picked')||{}).textContent||'';return !!(r&&r.dualStep==='main'&&c>0&&title.indexOf('主将')>=0&&m&&picked.indexOf('主将')>=0&&f&&getComputedStyle(f).display!=='none')})()&&${footOneRow}`,
          '双将第一步：已选主将（真实候选） + 主将角标 + 底栏单行');
        await confirmSelect('10b_apk_select');
        return one.name;
      };
      const stepSub = async (shotName) => {
        const sub = await pickOneForStep(shotName, 'sub');
        if (!sub) throw new Error('两步选将找不到合法副将候选');
        console.log('STEP_PICK', 'sub', sub.name);
        await saveAsserted(shotName, 'select',
          `(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req;const c=document.querySelectorAll('#general-row .gcard').length;const f=document.querySelector('#screen-select .sel-foot');const title=(document.getElementById('select-title')||{}).textContent||'';const m=document.querySelector('#general-row .gcard.is-dual-sub');const picked=(document.getElementById('select-picked')||{}).textContent||'';return !!(r&&r.dualStep==='sub'&&c>0&&title.indexOf('副将')>=0&&m&&picked.indexOf('副将')>=0&&f&&getComputedStyle(f).display!=='none')})()&&${footOneRow}`,
          '双将第二步：已选副将（主将已选，真实候选） + 副将角标 + 底栏单行');
        await confirmSelect(shotName);
        return sub.name;
      };
      if (step === 'main') {
        const mainName = await stepMain();
        if (!(await waitFor(`(()=>{const s=SGS_UI._state(),r=s.pending&&s.pending.req,g=s.game;return !!((r&&r.dualStep==='sub')||(g&&g.started))})()`, 12000))) throw new Error('主公第一步确认后未进入第二步/对局');
        const reqSub = await selectReq();
        const picks = [mainName];
        if (reqSub && reqSub.dualStep === 'sub') picks.push(await stepSub('10b_apk_select_two.png'));
        selectFlow = { mode: 'two-step', picks };
      } else {
        // 兼容从第二步进入（例如重开/恢复）：只截副将这一步
        const subName = await stepSub('10b_apk_select.png');
        selectFlow = { mode: 'two-step', picks: [subName] };
      }
      console.log('SWAP_SKIP 两步选将没有「同时选两张」状态，交换主副按钮不可用');
    } else {
      // 现行（任务 4.2 之前）：一次选两张。先找真实候选里的合法组合，找不到就换一批；
      // 连续多次仍无合法组合 → 回主菜单换种子重开（最多 3 次），绝不注入候选。
      await saveAsserted('10b_apk_select.png', 'select',
        `(()=>{const c=document.querySelectorAll('#general-row .gcard').length;const f=document.querySelector('#screen-select .sel-foot');return c>0&&f&&getComputedStyle(f).display!=='none'})()&&${footOneRow}`,
        '双将选将（真实候选，未注入） + 选将卡>0 + 底栏单行');
      const plan = await findSelectPlan('10b_apk_select');
      if (!plan) {
        console.log('WARN 真实候选无合法双将组合，换种子重开（第 ' + (gameTry + 1) + ' 次）');
        await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`);
        await sleep(600);
        continue;
      }
      console.log('SELECT_PLAN', JSON.stringify(plan));
      // 换批后固定段必须仍然全是主公技武将（候选未被注入/未被换掉固定段）
      if (plan.swaps > 0) await assertLordCandidates('10b_apk_select(换批后)');
      await applySelectPlan(plan);
      await saveAsserted('10b_apk_select_two.png', 'select',
        `(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');const n=document.querySelectorAll('#general-row .gcard.is-picked').length;return !!(n===2&&m&&s&&m.dataset.index===${JSON.stringify(String(plan.idx[0]))}&&s.dataset.index===${JSON.stringify(String(plan.idx[1]))})})()&&${footOneRow}`,
        '已选 2 张（真实候选：' + plan.names.join(' + ') + '；换批 ' + plan.swaps + ' 次） + 底栏单行');
      const orderBefore = await ev(`(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return m&&s?[m.dataset.index,s.dataset.index]:null})()`);
      await ev(`document.getElementById('btn-swap-dual').click()`);
      await sleep(350);
      const orderAfter = await ev(`(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return m&&s?[m.dataset.index,s.dataset.index]:null})()`);
      console.log('SWAP', JSON.stringify(orderBefore), '->', JSON.stringify(orderAfter));
      if (!orderBefore || !orderAfter || orderBefore[0] === orderAfter[0]) throw new Error('交换主副未生效');
      await saveAsserted('10b_apk_swap.png', 'select', `(()=>{const m=document.querySelector('#general-row .gcard.is-dual-main'),s=document.querySelector('#general-row .gcard.is-dual-sub');return !!(m&&s&&m.dataset.index===${JSON.stringify(String(orderAfter[0]))}&&s.dataset.index===${JSON.stringify(String(orderAfter[1]))})})()&&${footOneRow}`, '主/副角标已互换 + 底栏单行');
      await confirmSelect('10b_apk_select_two');
      selectFlow = { mode: 'pair', picks: plan.names, swaps: plan.swaps };
    }
    await waitGameStarted('5p 选将确认');
  }
  if (!selectFlow) throw new Error(MAX_SELECT_TRIES + ' 次开局未拿到可用双将组合' + (FORCE_LORD ? '（FORCE_LORD=1 需要人类主公）' : '') + '（候选未注入）');
  console.log('SELECT_FLOW', JSON.stringify(selectFlow));
  // 等开局自动档落盘（不能先覆盖 g.pause：start() 会在 await pause(300) 处卡住，onSnapshot 不触发）
  await waitFor(`(()=>{try{return !!localStorage.getItem('sgs.save.auto')}catch(e){return false}})()`, 8000);
  // 0.2：首帧必须等到玩家自己的出牌请求；玩家回合外的可选响应按「不响应」放行，继续等。
  const action5p = await waitForPlayerAction(90000, { requirePlay: true, declineOthers: true });
  console.log('ACTION_5P', JSON.stringify(action5p));
  lastAction = action5p.type + ' / ' + action5p.prompt;
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(900);
  const gameInfo = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];const names=g.players.map(p=>[p.general&&p.general.name,p.secondGeneral&&p.secondGeneral.name]).flat().filter(Boolean);const inactive=(me.dualInactiveSkills||[]).map(x=>({name:x.name,from:x.from,reason:x.reason}));return{general:me.general&&me.general.name,second:me.secondGeneral&&me.secondGeneral.name,hp:me.maxHp,seats:g.players.length,domSeats:document.querySelectorAll('#screen-game .seat').length,names,inactive}})()`);
  console.log('DUAL', JSON.stringify(gameInfo));
  if (!gameInfo.second) throw new Error('APK 未进入双将：' + JSON.stringify(gameInfo));
  const norm = (n) => String(n || '').replace(/^(界|神|SP|谋)[·.]?/, '');
  const seen = new Set();
  for (const n of gameInfo.names) { const k = norm(n); if (seen.has(k)) throw new Error('APK 阵容重复人物：' + k); seen.add(k); }
  await saveAsserted('10b_apk_game.png', 'game', `(()=>{const n=document.querySelectorAll('#screen-game .seat').length;const me=document.getElementById('me-portrait');return n>=4&&me&&me.getBoundingClientRect().width>20})()`, '座位数>0 + 玩家区立绘可见 + 阵容无重复人物');

  // 5) 长按详情（必须断言详情弹层真实存在；且仍停在玩家出牌请求上）
  // B5：详情技能数=主将技能数+副将技能数，且不出现「主将」「副将」小标签
  const apkSkillCount = await ev(`(()=>{const s=SGS_UI._state(),me=s.game.players[s.game.humanSeat];window.__apkSkillCount=(me.skills||[]).length+(me.dualInactiveSkills||[]).length;return window.__apkSkillCount})()`);
  console.log('DETAIL_SKILL_COUNT', apkSkillCount);
  const stillPlay = await ev(`(()=>{const r=SGS_UI._state().pending&&SGS_UI._state().pending.req;return !!(r&&r.type==='play'&&r.player&&r.player.isHuman)})()`);
  if (!stillPlay) throw new Error('长按详情前玩家出牌请求已丢失（详情截图会与首帧状态不一致）');
  // 长按详情：触摸坐标要乘 DPR；偶发被当成点击，重试最多 3 次并每次重新取坐标
  let detailOpen = false;
  for (let attempt = 0; attempt < 3 && !detailOpen; attempt++) {
    await idleCheck();
    const r = await ev(`(()=>{const e=document.getElementById('me-portrait'),b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2,dpr:window.devicePixelRatio||1}})()`);
    const cx = Math.round(r.x * r.dpr), cy = Math.round(r.y * r.dpr);
    console.log('LONGPRESS', attempt + 1, cx, cy, 'dpr=' + r.dpr);
    adb('shell', 'input', 'swipe', String(cx), String(cy), String(cx), String(cy), '900');
    await sleep(900);
    detailOpen = await ev(`(()=>{const m=document.querySelector('.general-info-mask');return !!(m&&m.checkVisibility())})()`);
  }
  if (!detailOpen) throw new Error('长按 3 次仍未打开武将详情');
  const detailNames = [gameInfo.general, gameInfo.second].filter(Boolean).map((x) => String(x).replace(/^(界|神|SP|谋)[·.]?/, ''));
  // 0.3/3.1：副将带主公技时，详情必须出现「<技能名>」和「副将主公技不生效」标注。
  const expectInactive = (gameInfo.inactive || []).filter((x) => x && x.name && String(x.reason || '').indexOf('副将主公技') >= 0);
  if (expectInactive.length) console.log('DETAIL_INACTIVE', JSON.stringify(expectInactive));
  else console.log('WARN 当前副将没有主公技，10b_apk_detail 无法验证「副将主公技不生效」标注（0.3/3.1）；可用非主公双将组合重跑');
  await saveAsserted('10b_apk_detail.png', 'game', `(()=>{const m=document.querySelector('.general-info-mask');if(!m||!m.checkVisibility())return false;const c=document.querySelector('[data-gi-close]');const art=document.querySelector('.gi-dual-art');const t=(m.innerText||'');const need=${JSON.stringify(expectInactive)};const cnt=document.querySelectorAll('.gi-skill').length;const labels=document.querySelectorAll('.gi-from').length;return !!(c&&art&&cnt===(window.__apkSkillCount||0)&&labels===0&&${JSON.stringify(detailNames)}.every(n=>t.indexOf(n)>=0)&&need.every(x=>t.indexOf(x.name)>=0&&t.indexOf(x.reason)>=0))})()`, '详情弹层存在 + 关闭按钮 + 副将小图 + 两将名字 + 技能数=' + apkSkillCount + ' 且无主副标签' + (expectInactive.length ? ' + 副将主公技不生效标注' : '（副将无主公技，标注 SKIP）'));
  await ev(`(()=>{const b=document.querySelector('[data-gi-close]');if(b)b.click();return true})()`);
  await sleep(400);

  // 6) 退出到主菜单（继续游戏）
  await relaunch();
  await saveAsserted('10b_apk_menu_continue.png', 'menu', `(()=>{const w=document.getElementById('continue-wrap');const b=document.getElementById('btn-continue');return !!(b&&w&&!w.classList.contains('is-hidden')&&b.getBoundingClientRect().width>40)})()`, '主菜单 + 继续按钮可见');
  await ev(`document.getElementById('btn-continue').click()`);
  // 0.2：读档后同样要等到玩家自己的操作请求（读档快照可能在 AI 回合/阶段动画中）
  const actionLoaded = await waitForPlayerAction(90000, { requirePlay: true, declineOthers: true });
  console.log('ACTION_LOADED', JSON.stringify(actionLoaded));
  lastAction = actionLoaded.type + ' / ' + actionLoaded.prompt;
  const loaded = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;if(!g)return null;const me=g.players[g.humanSeat];return{second:me.secondGeneral&&me.secondGeneral.name,general:me.general&&me.general.name}})()`);
  console.log('LOAD', JSON.stringify(loaded));
  if (!loaded || !loaded.second) throw new Error('读档丢副将：' + JSON.stringify(loaded));
  await ev(`(()=>{const s=SGS_UI._state();if(s.game){s.game.pause=()=>new Promise(()=>{});SGS_UI.render(s.game);}return true})()`);
  await sleep(600);
  await saveAsserted('10b_apk_loaded.png', 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, '读档后对局 + 玩家区可见（副将已恢复） + 玩家出牌请求');

  // 7) 斗地主首帧（真实候选 + 玩家出牌请求）
  await menu();
  const enterDdz = async () => {
    await ev(`(()=>{document.querySelector('#seg-mode [data-mode="ddz"]').click();document.getElementById('btn-start').click();return true})()`);
    if (!(await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req)`, 10000))) throw new Error('斗地主未进入流程');
    await sleep(400);
  };
  await enterDdz();
  let ddzRestarts = 0;
  for (let i = 0; i < 160; i++) {
    const st = await ev(`(()=>{const s=SGS_UI._state(),g=s.game;const lord=g&&g.players.find(p=>p.role==='landlord');const req=s.pending&&s.pending.req;const mod=document.querySelector('#modal-root .modal');const opts=[...document.querySelectorAll('#modal-root .modal .btn,#modal-root .modal [data-c],#modal-root .modal .option-btn,#modal-root .option-btn')];return{started:!!(g&&g.started),second:!!(lord&&lord.secondGeneral),req:req&&req.type,modal:!!mod,opts:opts.length}})()`);
    if (st.started && st.second && (!st.req || st.req === 'play')) break;
    if (st.req === 'chooseGeneral') {
      const picks = await selectAllGenerals('ddz', 2);
      if (picks < 0) {
        ddzRestarts += 1;
        if (ddzRestarts > 3) throw new Error('斗地主选将 3 次仍无合法方案（候选未注入）');
        console.log('WARN 斗地主选将无合法方案，换种子重开（第 ' + ddzRestarts + ' 次）');
        await menu();
        await enterDdz();
      }
    } else if (st.req === 'chooseOption') {
      // 农民限定技（共济等）可选：选最后一项「不发动/取消」
      await ev(`(()=>{const s=SGS_UI._state(),req=s.pending&&s.pending.req;const o=(req&&req.options)||[];const last=o[o.length-1];try{SGS_UI.answerPending(last&&last.id!=null?last.id:null)}catch(e){try{SGS_UI.answerPending(null)}catch(e2){}}return true})()`);
    } else if (st.req === 'chooseCards') {
      // 共济弃牌：点第一张可选牌再点确认，让流程继续走向玩家出牌
      await ev(`(()=>{const c=document.querySelector('#modal-root .hand-pick-card,#modal-root .hc-card,#modal-root .pick-card,#modal-root .hidden-card');if(c)c.click();const b=document.querySelector('#modal-root .modal-foot .btn-primary,#modal-root .modal-foot .btn');if(b&&!b.disabled)b.click();return true})()`);
    } else if (st.modal && st.opts > 0) {
      await ev(`(()=>{const o=[...document.querySelectorAll('#modal-root .modal .btn,#modal-root .modal [data-c],#modal-root .modal .option-btn,#modal-root .option-btn')];if(o.length)o[o.length-1].click();return true})()`);
    }
    await sleep(250);
  }
  await waitGameStarted('斗地主开局', 30000);
  // 0.2：斗地主首帧同样要等玩家自己的出牌请求，不能在抢地主/发牌动画中拍
  const actionDdz = await waitForPlayerAction(90000, { requirePlay: true, declineOthers: true });
  console.log('ACTION_DDZ', JSON.stringify(actionDdz));
  lastAction = actionDdz.type + ' / ' + actionDdz.prompt;
  await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
  await sleep(700);
  const ddz = await ev(`(()=>{const g=SGS_UI._state().game,lord=g.players.find(p=>p.role==='landlord');return{hp:lord.maxHp,baseHp:lord.general&&lord.general.hp,second:lord.secondGeneral&&lord.secondGeneral.name,armor:lord.equips.armor&&lord.equips.armor.name,hand:lord.hand.length}})()`);
  console.log('DDZ', JSON.stringify(ddz));
  // 任务 4.1 在「官方固定 4」与「退回首将体力 + 2」之间二选一：两种都算已确认方案，
  // 这里只拦截既不是 4、也不是首将体力 + 2 的异常值（NaN / 未结算），并在证据里记录实际公式。
  const ddzHpOk = ddz.hp === 4 || ddz.hp === (ddz.baseHp + 2);
  if (!ddz.second || !ddz.armor || !ddzHpOk) throw new Error('斗地主双将/地契/体力异常：' + JSON.stringify(ddz));
  if (ddz.armor !== 'diqi') console.log('WARN 地主防具已不是地契（' + ddz.armor + '），可能已被对局中替换；首帧截图仍有效');
  const ddzHpLabel = ddz.hp === 4 ? '体力4（官方固定）' : ('体力' + ddz.hp + '（首将' + ddz.baseHp + '+2）');
  console.log('DDZ_HP', ddzHpLabel);
  await saveAsserted('10b_apk_ddz.png', 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, '斗地主首帧（地主双将/地契/' + ddzHpLabel + '） + 玩家出牌请求');

  // 8) 单挑 / 2v2 / 3v3 双将首帧（真实候选 + 玩家出牌请求）
  for (const [mode, name] of [['1v1', '10b_apk_1v1.png'], ['2v2', '10b_apk_2v2.png'], ['3v3', '10b_apk_3v3.png']]) {
    let ready = false;
    for (let gameTry = 0; gameTry < 3 && !ready; gameTry++) {
      await menu();
      await ev(`(()=>{const mb=document.querySelector('#seg-mode [data-mode="${mode}"]');if(mb&&!mb.classList.contains('is-on'))mb.click();const d=document.querySelector('#seg-dual [data-dual="on"]');if(d&&!d.classList.contains('is-on'))d.click();document.getElementById('btn-start').click();return true})()`);
      if (!(await waitFor(`!!(SGS_UI._state().pending&&SGS_UI._state().pending.req&&SGS_UI._state().pending.req.type==='chooseGeneral')`, 10000))) throw new Error(mode + ' 未进入选将');
      await sleep(350);
      const req = await selectReq();
      console.log('MODE_SELECT', mode, JSON.stringify(req));
      if (!req || !req.dual) throw new Error(mode + ' 未进入双将选将：' + JSON.stringify(req));
      const picks = await selectAllGenerals(mode + ' select', 3);
      if (picks <= 0) {
        console.log('WARN ' + mode + ' 真实候选无合法双将组合，换种子重开（第 ' + (gameTry + 1) + ' 次）');
        await ev(`(()=>{try{SGS_UI.showScreen('menu')}catch(e){};return true})()`);
        await sleep(600);
        continue;
      }
      ready = true;
    }
    if (!ready) throw new Error(mode + ' 重开 3 次仍无合法双将组合（候选未注入）');
    await waitGameStarted(mode + ' 开局');
    // 0.2：首帧等玩家自己的出牌请求；玩家回合外的可选响应按「不响应」放行
    const act = await waitForPlayerAction(180000, { requirePlay: true, declineOthers: true }); // 3v3 在模拟器上 AI 回合慢
    console.log('ACTION_MODE', mode, JSON.stringify(act));
    lastAction = act.type + ' / ' + act.prompt;
    await ev(`(()=>{const g=SGS_UI._state().game;g.pause=()=>new Promise(()=>{});SGS_UI.render(g);return true})()`);
    await sleep(700);
    const info = await ev(`(()=>{const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];return{mode:g.mode,second:me.secondGeneral&&me.secondGeneral.name,hp:me.maxHp}})()`);
    console.log('MODE', mode, JSON.stringify(info));
    if (info.mode !== mode || !info.second) throw new Error(mode + ' 双将首帧异常：' + JSON.stringify(info));
    await saveAsserted(name, 'game', `(()=>{const me=document.getElementById('me-portrait');return !!me&&me.getBoundingClientRect().width>20})()`, mode + ' 双将首帧 + 玩家出牌请求');
  }

  cdp.ws.close();
  fs.writeFileSync(path.join(OUT, 'index-apk.json'), JSON.stringify(rows, null, 2));
  console.log('\nDONE ' + rows.length + ' APK shots -> ' + OUT);
  console.log('DUAL_APK_OK');
})().catch((e) => { console.error('FAILED', e && e.stack || e); process.exit(1); });
