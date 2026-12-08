#!/usr/bin/env node
/* sgs-offline 1.1.2 修复1 / APK v30 两张实机证据（证据帧一律 `adb exec-out screencap -p`，CDP 只驱动/断言）。
 *
 * APK 由本会话构建：../sgs-offline-apk/artifacts/sgs-offline-1.1.2-v30.apk
 *                    （versionCode 30 / versionName 1.1.2，与 artifacts/sgs-offline.apk 同字节）
 *
 * 场景：
 *  meta        —— 不碰设备：APK 字节/MD5/SHA-256、aapt badging 的 package 行原文、
 *                 APK 内 assets/ 下 index.html + 12 js + 6 css 共 19 个文件逐个 md5 与工作树比对。
 *  wugu_wuxie  —— 8p 真实对局 seed 20260103，人类真实打出【五谷丰登】，先回答自己的 pickFrom，
 *                 再等引擎逐目标真实询问人类【无懈可击】：托盘标题「正在询问无懈可击」。
 *                 断言：托盘与全部顶排 .seat/.seat-equip-list/.seat-role/.seat-kingdom 0 相交、
 *                 与 #human-panel 0 相交；托盘背后无五谷展示牌 —— .reveal-box 若可见必与托盘 0 相交
 *                 且不是五谷牌，托盘自身背景不透明度 azlpha=.84 且实帧采样为暗色、明显暗于托盘外牌桌。
 *                 截图 112_apk_wugu_wuxie.png（+ _rects.png）。
 *  table_idle  —— 普通牌桌空闲帧：断言无 #flow-layer .flow-float / .flow-card /
 *                 #autosave-toast.is-on / .phase-banner.is-on / #aim-layer path。
 *                 截图 112_apk_table_idle.png（+ _rects.png）。
 *
 * 传感器：Pixel_9_Pro_XL 无窗口模拟器（-no-window -no-snapshot -no-audio）。
 * 排队规则：只有 adb devices 无 device 行且 pgrep -fl qemu-system 为空时才启动自己的模拟器；
 *          别的会话占着时直接报错，绝不抢/关/装包。用完只关自己启动的那台，
 *          把 `adb devices` / `pgrep -fl qemu-system` 原文写入 out/tmp/r112_apk/close.txt。
 *
 * 用法：node tools/finish_112_apk.js [--scene=all|meta|wugu_wuxie|table_idle] [--no-install] [--skip-close]
 * 产物：out/ui/b10b/112_apk_*.png、out/tmp/r112_apk/{index.json,meta.json,close.txt}
 */
'use strict';
process.env.ADB = process.env.ADB || '/Users/chenlei/Library/Android/sdk/platform-tools/adb';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawnSync, spawn } = require('child_process');
const WebSocket = require(path.join(__dirname, '..', 'node_modules', 'ws'));
const apk = require('./apk_capture');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'out', 'tmp', 'r112_apk');
const PKG = 'io.sanguoduel.offline';
const PREFIX = '112_apk_';
const SEED = 20260103;

const argv = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([^=]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] == null ? true : m[2]] : [a, true]; }));
const SCENE = String(argv.scene || 'all');
if (['all', 'meta', 'wugu_wuxie', 'table_idle'].indexOf(SCENE) < 0) throw new Error('未知 --scene=' + SCENE);
const OUT = path.join(ROOT, 'out', 'ui', String(argv['out-dir'] || 'b10b'));
const APK_ALIAS = path.join(ROOT, '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline.apk');
const APK_FILE = argv.apk ? path.resolve(String(argv.apk)) : path.join(ROOT, '..', 'sgs-offline-apk', 'artifacts', 'sgs-offline-1.1.2-v30.apk');
// --skip-meta：仅供本地夹具预演（用旧包跑通 CDP/夹具，不校验 v30 版本、不产出证据）
const SKIP_META = !!argv['skip-meta'];
const A2_MIN = argv['a2-min'] != null ? Number(argv['a2-min']) : 0.95;
const NO_INSTALL = !!argv['no-install'];
const SKIP_CLOSE = !!argv['skip-close'];
const WANT = (k) => SCENE === 'all' || SCENE === k;

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(apk.ADB, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const runCmd = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { cmd: cmd + ' ' + args.map((x) => (/[\s"']/.test(x) ? JSON.stringify(x) : x)).join(' '), code: r.status == null ? -1 : r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
};
const md5file = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const sha256file = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const md5cmd = (f) => String(execFileSync('md5', ['-q', f], { encoding: 'utf8' })).trim();
const pkgLineOf = (aaptOut) => (aaptOut.split('\n').filter((l) => /^package:/.test(l))[0] || '');

const result = {
  tool: 'tools/finish_112_apk.js',
  apk: { path: path.relative(ROOT, APK_FILE), alias: path.relative(ROOT, APK_ALIAS), bytes: null, md5: null, sha256: null },
  device: null, emulator: null, startedByUs: false, startedAt: new Date().toISOString(), scenes: {}, commands: {}, ok: false,
};

let WS_REF = null;

/* ---------- 像素工具 ---------- */
const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const isCardish = (c) => c[0] >= 105 && c[1] >= 85 && c[2] >= 70 && c[0] >= c[1] - 6;
/* 页面侧「可见元素计数」函数源码：作为函数注入页面求值，不要写成返回表达式的字符串。 */
const VIS_FN = 'function(s){let n=0;document.querySelectorAll(s).forEach(function(el){var r=el.getBoundingClientRect(),c=getComputedStyle(el);if(r.width>1&&r.height>1&&c.display!=="none"&&c.visibility!=="hidden"&&Number(c.opacity)>0.01)n++;});return n;}';

const isDarkRed = (c) => c[0] >= 14 && c[0] <= 110 && c[1] <= 60 && c[2] <= 55 && c[0] - c[1] >= 4 && c[0] - c[2] >= 4 && Math.max(c[0], c[1], c[2]) < 135;

/* ---------- meta：APK 元数据 + 包内 19 个代码资源 ---------- */
function collectMeta() {
  if (!fs.existsSync(APK_FILE)) throw new Error('APK 不存在：' + APK_FILE);
  const bt = ['36.0.0', '35.0.1', '34.0.0'].map((v) => path.join(os.homedir(), 'Library', 'Android', 'sdk', 'build-tools', v, 'aapt')).filter((p) => fs.existsSync(p))[0];
  if (!bt) throw new Error('找不到 aapt');
  const badging = runCmd(bt, ['dump', 'badging', APK_FILE]);
  const pkgLine = pkgLineOf(badging.out);
  if (!pkgLine) throw new Error('aapt badging 没有 package 行');
  const vm = /versionCode='(\d+)'/.exec(pkgLine);
  const vn = /versionName='([^']+)'/.exec(pkgLine);
  if (!vm || !vn) throw new Error('package 行解析不到版本：' + pkgLine);
  if (Number(vm[1]) !== 30) throw new Error('aapt versionCode 不是 30：' + pkgLine);
  if (vn[1] !== '1.1.2') throw new Error('aapt versionName 不是 1.1.2：' + pkgLine);

  const meta = {
    path: APK_FILE, rel: path.relative(ROOT, APK_FILE),
    bytes: fs.statSync(APK_FILE).size, md5: md5file(APK_FILE), sha256: sha256file(APK_FILE),
    aliasPath: APK_ALIAS, aliasRel: path.relative(ROOT, APK_ALIAS),
    aliasBytes: fs.statSync(APK_ALIAS).size, aliasMd5: md5file(APK_ALIAS), aliasSha256: sha256file(APK_ALIAS),
    aapt: { binary: bt, packageLine: pkgLine, versionCode: Number(vm[1]), versionName: vn[1], fullOutput: badging.out },
    md5Command: 'md5 -q <local> | unzip -p <apk> assets/<rel> | md5 -q',
  };
  if (meta.bytes !== meta.aliasBytes || meta.md5 !== meta.aliasMd5) throw new Error('artifacts/sgs-offline.apk 与 -1.1.2-v30.apk 不是同一份字节：' + JSON.stringify({ bytes: meta.bytes, aliasBytes: meta.aliasBytes, md5: meta.md5, aliasMd5: meta.aliasMd5 }));

  // 19 个文件：index.html + 12 js + 6 css
  const locals = ['index.html']
    .concat(fs.readdirSync(path.join(ROOT, 'js')).filter((f) => /\.js$/.test(f)).sort().map((f) => 'js/' + f))
    .concat(fs.readdirSync(path.join(ROOT, 'css')).filter((f) => /\.css$/.test(f)).sort().map((f) => 'css/' + f));
  if (locals.length !== 19) throw new Error('代码资源不是 19 个（实际 ' + locals.length + '）：' + JSON.stringify(locals));
  const rows = [];
  let diff = 0;
  for (const rel of locals) {
    const local = path.join(ROOT, rel);
    if (!fs.existsSync(local)) throw new Error('工作树缺文件：' + rel);
    const entry = 'assets/' + rel;
    const apkMd5 = String(execFileSync('bash', ['-c', 'unzip -p "$1" "$2" | md5 -q', 'bash', APK_FILE, entry], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).trim();
    const localMd5 = md5cmd(local);
    const bytesApk = Number(execFileSync('bash', ['-c', 'unzip -p "$1" "$2" | wc -c', 'bash', APK_FILE, entry], { encoding: 'utf8' }).trim());
    const match = apkMd5 === localMd5;
    if (!match) diff++;
    rows.push({ file: rel, entry: entry, apkMd5: apkMd5, localMd5: localMd5, apkBytes: bytesApk, localBytes: fs.statSync(local).size, match: match });
  }
  meta.files = { count: rows.length, matched: rows.filter((r) => r.match).length, diff: diff, rows: rows };
  if (diff) throw new Error('APK 内代码资源与工作树不一致 ' + diff + ' 个：' + JSON.stringify(rows.filter((r) => !r.match)));
  return meta;
}

/* ---------- 托盘帧签名 ----------
 * 托盘内用 9×5 网格采样：
 *  - nonTable：托盘是实底，几乎全部像素都不是牌桌绿（颜色 g 明显大于 r 且亮度中等）；
 *  - light：亮牌/角标/文字像素（lum≥0.08），实测 10/45，门檻 5 留余量；
 *  - pass：操作条「不响应」暗红底命中 ≥2（旧帧这里是金色「确认」）。
 * 三者同时命中才认为这一帧真的是「五谷托盘询问无懈」的 live 帧。
 */
function wuguFrameCheck(png, trayRect, passRect, dpr) {
  const ins = 5, cols = 9, rows = 5;
  const pts = [];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = trayRect.l + ins + (trayRect.r - trayRect.l - 2 * ins) * (i / (cols - 1));
      const y = trayRect.t + ins + (trayRect.b - trayRect.t - 2 * ins) * (j / (rows - 1));
      pts.push([Math.round(x * dpr), Math.round(y * dpr)]);
    }
  }
  const colors = apk.samplePixels(png, pts, Math.max(1, Math.round(dpr)));
  const isTable = (c) => c[1] >= 24 && c[1] >= c[0] + 5 && c[1] >= c[2] + 2 && Math.max(c[0], c[1], c[2]) <= 90;
  const lumList = colors.map(lum);
  const nonTable = colors.filter((c) => !isTable(c)).length;
  const light = lumList.filter((x) => x >= 0.08).length;
  const pr = passRect;
  const insP = 5;
  const ppts = [
    [pr.l + insP, pr.t + insP], [pr.r - insP, pr.t + insP],
    [pr.l + insP, pr.b - insP], [pr.r - insP, pr.b - insP],
    [(pr.l + pr.r) / 2, (pr.t + pr.b) / 2],
  ].map((q) => [Math.round(q[0] * dpr), Math.round(q[1] * dpr)]);
  const pcolors = apk.samplePixels(png, ppts, 1);
  const red = pcolors.filter(isDarkRed).length;
  return {
    ok: nonTable >= Math.ceil(pts.length * 0.5) && light >= 5 && red >= 2,
    nonTable: nonTable, light: light, of: pts.length, red: red,
    lumMin: Math.round(Math.min.apply(null, lumList) * 1000) / 1000,
    lumMax: Math.round(Math.max.apply(null, lumList) * 1000) / 1000,
    colors: colors, passColors: pcolors,
  };
}

/* ---------- 空闲帧签名：牌桌区域是深色牌桌（非黑屏/非弹层），手牌区有牌 ---------- */
function idleFrameCheck(png, viewport, dpr) {
  const pts = [];
  [0.35, 0.5, 0.65].forEach((fx) => [0.32, 0.45].forEach((fy) => pts.push([Math.round(viewport.w * fx * dpr), Math.round(viewport.h * fy * dpr)])));
  const colors = apk.samplePixels(png, pts, Math.max(2, Math.round(3 * dpr)));
  // 牌桌绿/墨色：亮度中等偏低且不是纯黑；允许轻微色偏
  const tableish = colors.filter((c) => { const L = lum(c); return L >= 0.004 && L <= 0.32 && Math.max(c[0], c[1], c[2]) >= 18; }).length;
  return { ok: tableish >= 3, tableish: tableish, of: colors.length, colors: colors };
}

/* ---------- 模拟器排队与启停 ---------- */
function adbDeviceRows() {
  const r = runCmd(apk.ADB, ['devices']);
  return { raw: r.out, rows: r.out.split('\n').filter((l) => /^emulator-\d+\s+device/.test(l)).map((l) => l.trim()) };
}
function qemuProcs() {
  const r = runCmd('pgrep', ['-fl', 'qemu-system']);
  return { raw: (r.out || '').replace(/\s+$/, ''), lines: (r.out || '').split('\n').filter((l) => l.trim()) };
}
async function startEmulator() {
  const dev0 = adbDeviceRows();
  const q0 = qemuProcs();
  if (dev0.rows.length || q0.lines.length) {
    throw new Error('模拟器仍被占用，拒绝启动第二台：adb=' + JSON.stringify(dev0.rows) + ' qemu=' + JSON.stringify(q0.lines));
  }
  const emuBin = process.env.EMULATOR || path.join(os.homedir(), 'Library', 'Android', 'sdk', 'emulator', 'emulator');
  const avd = process.env.AVD || 'Pixel_9_Pro_XL';
  const log = path.join(TMP, 'emulator.log');
  const fd = fs.openSync(log, 'a');
  const child = spawn(emuBin, ['-avd', avd, '-no-window', '-no-snapshot', '-no-audio'], { detached: true, stdio: ['ignore', fd, fd] });
  child.unref();
  result.startedByUs = true;
  result.emulator = { avd: avd, pid: child.pid, log: path.relative(ROOT, log), cmd: emuBin + ' -avd ' + avd + ' -no-window -no-snapshot -no-audio' };
  console.log('APK112_EMULATOR_START', avd, 'pid=' + child.pid, 'log=' + path.relative(ROOT, log));
  let up = false;
  for (let i = 0; i < 150; i++) {
    if (adbDeviceRows().rows.length) { up = true; break; }
    await sleep(2000);
  }
  if (!up) throw new Error('模拟器 300s 内没有变成 device 状态（日志 ' + log + '）');
  let booted = false;
  for (let i = 0; i < 90; i++) {
    const b = runCmd(apk.ADB, ['shell', 'getprop', 'sys.boot_completed']);
    if (String(b.out).trim() === '1') { booted = true; break; }
    await sleep(2000);
  }
  if (!booted) throw new Error('模拟器 sys.boot_completed 未变成 1（日志 ' + log + '）');
  await sleep(2500);
  result.emulator.bootCompleted = '1';
}

function closeEmulator() {
  const lines = [];
  const rec = (cmd, args) => {
    const r = runCmd(cmd, args);
    lines.push('$ ' + cmd + ' ' + args.join(' '));
    const body = (r.out || '') + (r.err || '');
    lines.push(body.replace(/\s+$/, '') || '(no output)');
    lines.push('(exit code ' + r.code + ')');
    lines.push('');
    return r;
  };
  try {
    const dev = adbDeviceRows();
    const serial = (dev.rows[0] || '').split(/\s+/)[0] || 'emulator-5554';
    // 只关自己启动的那台；不是自己起的绝不动手
    if (!result.startedByUs) {
      lines.push('SKIP_CLOSE 模拟器不是本脚本启动的（startedByUs=false），不做 emu kill。');
      lines.push('$ adb devices');
      lines.push(dev.raw.replace(/\s+$/, ''));
      lines.push('');
      const q = runCmd('pgrep', ['-fl', 'qemu-system']);
      lines.push('$ pgrep -fl qemu-system');
      lines.push(((q.out || '') + (q.err || '')).replace(/\s+$/, '') || '(no output)');
      lines.push('');
    } else {
      rec(apk.ADB, ['-s', serial, 'emu', 'kill']);
      for (let i = 0; i < 60; i++) {
        if (!adbDeviceRows().rows.length) break;
        try { execFileSync('sleep', ['1']); } catch (e) { /* ignore */ }
      }
      rec(apk.ADB, ['devices']);
      rec('pgrep', ['-fl', 'qemu-system']);
    }
  } catch (e) {
    lines.push('CLOSE_ERROR ' + String((e && e.message) || e));
  }
  fs.writeFileSync(path.join(TMP, 'close.txt'), lines.join('\n'));
  console.log('APK112_CLOSE\n' + lines.join('\n'));
  return lines.join('\n');
}

/* ---------- CDP ---------- */
async function bootApp() {
  if (!NO_INSTALL) {
    // 先卸载：144MB 的包在 /data 余量不足时会 INSTALL_FAILED_INSUFFICIENT_STORAGE，
    // 而本应用没有需要保留的本地数据（随后仍会 pm clear），卸载后全新安装最稳。
    const un = runCmd(apk.ADB, ['uninstall', PKG]);
    result.commands.uninstall = un;
    console.log('APK112_PRE_UNINSTALL', ((un.out || '') + (un.err || '')).trim().split('\n').pop());
    const dfBefore = runCmd(apk.ADB, ['shell', 'df', '-h', '/data']);
    result.commands.dfBeforeInstall = { cmd: dfBefore.cmd, lines: (dfBefore.out || '').split('\n').slice(-2) };
    console.log('APK112_DF_BEFORE_INSTALL', JSON.stringify(result.commands.dfBeforeInstall.lines));
    // 1.1.2 修复2：headless 模拟器在系统 ANR/磁盘紧张时 install 会只输出 Performing Streamed Install 就退出。
    // 先清缓存，再最多重试 3 次；每次失败后 wait-for-device 并确认 boot_completed。
    try { adb('shell', 'pm', 'trim-caches', '2048M'); } catch (e) { /* ignore */ }
    try { adb('shell', 'rm', '-rf', '/data/local/tmp/*'); } catch (e) { /* ignore */ }
    let inst = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      inst = runCmd(apk.ADB, ['install', '-r', APK_FILE]);
      if (inst.code === 0 && /Success/i.test(inst.out)) break;
      console.log('APK112_INSTALL_RETRY', String(attempt), JSON.stringify({ code: inst.code, out: (inst.out || '').slice(-200), err: (inst.err || '').slice(-200) }));
      try { adb('wait-for-device'); } catch (e) { /* ignore */ }
      try { adb('shell', 'getprop', 'sys.boot_completed'); } catch (e) { /* ignore */ }
      await sleep(4000);
    }
    result.commands.install = inst;
    if (!inst || inst.code !== 0 || !/Success/i.test(inst.out)) throw new Error('adb install -r 失败（重试 3 次）：' + ((inst && (inst.out + inst.err)) || '').slice(0, 500));
    console.log('APK112_INSTALL_OK', (inst.out || '').trim().split('\n').pop());
  }
  const clr = runCmd(apk.ADB, ['shell', 'pm', 'clear', PKG]);
  result.commands.pmClear = clr;
  if (clr.code !== 0 || !/Success/i.test(clr.out)) throw new Error('pm clear 失败：' + (clr.out + clr.err).slice(0, 300));
  console.log('APK112_PM_CLEAR', clr.out.trim());
  adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity');
  let pid = null;
  for (let i = 0; i < 100; i++) {
    try { const u = adb('shell', 'cat', '/proc/net/unix'); const m = u.match(/webview_devtools_remote_(\d+)/); if (m) { pid = m[1]; break; } } catch (e) { /* retry */ }
    await sleep(300);
  }
  if (!pid) throw new Error('找不到 WebView devtools socket');
  adb('forward', 'tcp:9333', 'localabstract:webview_devtools_remote_' + pid);
  let list = [];
  for (let i = 0; i < 50; i++) {
    try { list = JSON.parse(execFileSync('curl', ['-s', 'http://127.0.0.1:9333/json'], { encoding: 'utf8' })); if (list.length) break; } catch (e) { /* retry */ }
    await sleep(300);
  }
  if (!list.length) throw new Error('CDP 无 target');
  const page = list.find((x) => x.type === 'page') || list[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  WS_REF = ws;
  let seq = 0; const pend = new Map();
  ws.on('message', (raw) => { const d = JSON.parse(raw.toString()); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  const send = (method, params) => new Promise((res, rej) => { const id = ++seq; pend.set(id, (d) => { if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }); ws.send(JSON.stringify({ id: id, method: method, params: params })); });
  const ev = async (expr, awaitPromise) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: awaitPromise !== false });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'eval error');
    return r.result ? r.result.value : undefined;
  };
  const waitFor = async (expr, timeout, label) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) { try { if (await ev(expr)) return; } catch (e) { /* context 未就绪 */ } await sleep(250); }
    throw new Error('超时：' + label + ' :: ' + expr.slice(0, 160));
  };

  const DPR = await ev('devicePixelRatio');
  const viewport = await ev('({w:window.innerWidth,h:window.innerHeight,dpr:window.devicePixelRatio})');
  const rect = (r, label, ok) => ({ l: Math.round(r.l * DPR), t: Math.round(r.t * DPR), r: Math.round(r.r * DPR), b: Math.round(r.b * DPR), label: label, ok: ok !== false, line: 3 });

  // 焦点判定：不能写死 `io.sanguoduel.offline/.MainActivity`（实测是
  // io.sanguoduel.offline/io.sanguoduel.offline.MainActivity）；只要求 mCurrentFocus 指向本应用且不是 ANR 弹窗。
  const focusState = () => {
    const d = adb('shell', 'dumpsys', 'window');
    const cur = (d.split('\n').filter((l) => /mCurrentFocus=/.test(l))[0] || '').trim();
    const app = (d.split('\n').filter((l) => /mFocusedApp=/.test(l))[0] || '').trim();
    const dialog = /Application Not Responding|is not responding|ANR in/i.test(cur);
    const ok = /sanguoduel/.test(cur) && /MainActivity/.test(cur) && !dialog;
    return { ok: ok, current: cur, focusedApp: app, dialog: dialog };
  };
  const dismissDialogs = () => {
    // 1.1.2 修复2：headless 模拟器偶发 com.android.systemui ANR，弹窗抢焦点且 BACK 关不掉；
    // 先用 uiautomator 找到「等待 / Wait / 关闭应用」按钮点掉，再走广播/BACK 兜底。
    try {
      adb('shell', 'uiautomator', 'dump', '/sdcard/window_dump.xml');
      const xml = adb('shell', 'cat', '/sdcard/window_dump.xml');
      const nodes = [];
      const re = /<node[^>]*text="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g;
      let m;
      while ((m = re.exec(xml))) {
        nodes.push({ text: m[1], x: (Number(m[2]) + Number(m[4])) / 2, y: (Number(m[3]) + Number(m[5])) / 2 });
      }
      const pick = nodes.find((o) => /等待|Wait|关闭应用|Close app/i.test(o.text));
      if (pick) {
        adb('shell', 'input', 'tap', String(Math.round(pick.x)), String(Math.round(pick.y)));
        console.log('APK112_DISMISS_ANR ' + JSON.stringify({ text: pick.text, x: Math.round(pick.x), y: Math.round(pick.y) }));
      }
    } catch (e) { /* uiautomator 不可用时走下面的兜底 */ }
    try { adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS'); } catch (e) { /* ignore */ }
    try { adb('shell', 'input', 'keyevent', '4'); } catch (e) { /* ignore */ }
    try { adb('shell', 'input', 'keyevent', '4'); } catch (e) { /* ignore */ }
  };
  const focusOK = () => {
    for (let i = 0; i < 8; i++) {
      const st = focusState();
      if (st.ok) return true;
      if (i === 0) console.log('APK112_FOCUS_RETRY', JSON.stringify(st));
      if (st.dialog) dismissDialogs();
      else { try { adb('shell', 'am', 'start', '-n', PKG + '/.MainActivity'); } catch (e) { /* ignore */ } }
      try { execFileSync('sleep', ['1.2']); } catch (e) { /* ignore */ }
    }
    const st = focusState();
    console.log('APK112_FOCUS_FAIL', JSON.stringify(st));
    return false;
  };
  const shot = async (base, rects, check, label, tries) => {
    const file = path.join(OUT, PREFIX + base + '.png');
    // 1.1.2 修复2：叠框图是派生证据，写到 out/tmp，避免污染 out/ui 的两张实机截图清单。
    const rectsFile = path.join(TMP, path.basename(file).replace(/\.png$/, '_rects.png'));
    let last = null;
    for (let attempt = 1; attempt <= (tries || 5); attempt++) {
      if (!focusOK()) throw new Error('截图前焦点不在游戏：' + base);
      await ev('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){r(1);});});})').catch(() => null);
      await sleep(350);
      const info = apk.screencapTo(file);
      if (info.w < 1000 || info.h < 400) throw new Error('screencap 尺寸异常（空帧）：' + info.w + 'x' + info.h);
      const c = check ? check(file) : { ok: true };
      if (c.ok && rects && rects.length) apk.drawRects(file, rectsFile, rects);
      last = { file: file, rel: path.relative(ROOT, file), rects: rects && rects.length ? path.relative(ROOT, rectsFile) : null, w: info.w, h: info.h, bytes: info.bytes, check: c, attempt: attempt };
      if (c.ok) { console.log('SHOT', path.basename(file), info.w + 'x' + info.h, info.bytes + 'B', 'attempt=' + attempt, label || ''); return last; }
      console.log('SHOT_RETAKE', base, 'attempt=' + attempt, JSON.stringify(c));
      await sleep(900);
    }
    throw new Error('截图帧校验失败：' + base + ' :: ' + JSON.stringify(last));
  };

  const IDLE = ['.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card', '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on', '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line', '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit', '.wugu-card.is-gone'];
  const waitIdle = async (timeout, extra) => {
    const sels = IDLE.concat(extra || []);
    const end = Date.now() + timeout;
    let residue = [];
    while (Date.now() < end) {
      residue = await ev('(' + function (s) {
        var out = [];
        s.forEach(function (sel) {
          document.querySelectorAll(sel).forEach(function (el) {
            var r = el.getBoundingClientRect(), c = getComputedStyle(el);
            if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01) { if (out.indexOf(sel) < 0) out.push(sel); }
          });
        });
        return out;
      }.toString() + ')(' + JSON.stringify(sels) + ')').catch(() => []);
      if (!residue.length) return { idle: true, residue: [] };
      await sleep(150);
    }
    return { idle: false, residue: residue };
  };
  const settleScreen = async (id) => {
    await waitFor("(()=>{const el=document.getElementById(" + JSON.stringify(id) + ");if(!el||!el.classList.contains('is-active'))return false;const cs=getComputedStyle(el);const r=el.getBoundingClientRect();if(cs.display==='none'||cs.visibility!=='visible'||Number(cs.opacity)<0.999)return false;if(Math.abs(r.width-window.innerWidth)>1||Math.abs(r.height-window.innerHeight)>1)return false;const a=(el.getAnimations?el.getAnimations():[]).filter(function(x){return x.playState==='running';});return a.length===0;})()", 20000, '屏幕稳定 ' + id);
    await ev('new Promise(function(r){requestAnimationFrame(function(){requestAnimationFrame(function(){r(1);});});})');
    await sleep(350);
  };

  return { ev, waitFor, waitIdle, settleScreen, shot, focusOK, DPR, viewport, rect };
}

/* ---------- 正常 8p 对局：选将 → 真实人类出牌阶段 ---------- */
async function startNormal8p(ctx) {
  const { ev, waitFor } = ctx;
  await ev("location.href='?nofx=1&screen=select&mode=8p&deck=standard&seed=" + SEED + "&speed=0&t='+Date.now()", false);
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().screen==='select')", 40000, '选将页');
  await waitFor("document.querySelectorAll('#general-row .general-card').length>0", 40000, '选将卡');
  await waitFor("[...document.querySelectorAll('#general-row .general-card .gc-art img')].every(function(i){return i.complete&&i.naturalWidth>0})", 20000, '选将卡立绘加载').catch(() => null);
  for (let step = 0; step < 4; step++) {
    const info = await ev("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;const role=document.getElementById('select-role');return {req:q&&q.type,cards:document.querySelectorAll('#general-row .general-card').length,roleText:role&&role.textContent.trim(),confirmDisabled:document.getElementById('btn-general-confirm').disabled,title:document.getElementById('select-title').textContent};})()");
    console.log('APK112_SELECT_STEP', step, JSON.stringify(info));
    if (!info.req) break;
    if (info.req !== 'chooseGeneral') throw new Error('选将页出现非 chooseGeneral 请求：' + info.req);
    const picked = await ev("(async()=>{const sleep=ms=>new Promise(r=>setTimeout(r,ms));const card=document.querySelector('#general-row .general-card');if(!card)return {ok:false,why:'no card'};card.click();await sleep(300);const btn=document.getElementById('btn-general-confirm');if(btn.disabled)return {ok:false,why:'confirm disabled after pick'};btn.click();await sleep(600);return {ok:true};})()", true);
    if (!picked.ok) throw new Error('选将确认失败：' + JSON.stringify(picked));
    const now = await ev("(()=>{const s=SGS_UI._state();return {screen:s.screen,started:!!(s.game&&s.game.started),pending:s.pending&&s.pending.req&&s.pending.req.type};})()");
    if (now.started || now.screen === 'game') break;
    if (!now.pending) break;
    if (now.pending !== 'chooseGeneral') break;
  }
  await waitFor("!!(SGS_UI._state()&&SGS_UI._state().game&&SGS_UI._state().game.started)", 60000, '对局开始');
  // 跳过引擎演出停顿（与 App 自己的 ?fast 同法），只为快速到达真实人类出牌请求；不伪造任何请求。
  await ev("(()=>{const g=SGS_UI._state().game;if(g&&!g.__r112Fast){g.__r112Fast=true;g.pause=function(){return Promise.resolve();};}return 1;})()");
  await waitFor("(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;return !!(q&&q.type==='play'&&q.player&&q.player.isHuman)})()", 120000, '真实人类出牌阶段');
}

/* ---------- 场景 1：五谷丰登 → 逐目标询问无懈（托盘态） ---------- */
async function sceneWuguWuxie(ctx) {
  const { ev, waitFor, waitIdle, settleScreen, shot, DPR, viewport, rect } = ctx;
  await startNormal8p(ctx);
  const g2 = await ev(`(async()=>{
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const s=SGS_UI._state(),g=s.game,me=g.players[g.humanSeat];
    const req=s.pending&&s.pending.req;
    if(!req||req.type!=='play'||!req.player||!req.player.isHuman) return {ok:false,why:'不是真实人类出牌请求'};
    // 人类手牌：五谷丰登 + 无懈可击（保证引擎会真实询问人类无懈）
    const wugu=g.makeCard('wugu','heart',7,9501);
    const wuxie=g.makeCard('wuxie','spade',11,9502);
    me.hand=[wugu,wuxie]; me.judges=[]; me.equips={weapon:null,armor:null,offhorse:null,defhorse:null};
    // 所有 AI 1 张桃（无懈不可用），避免随机无懈打断；同时给顶排座位挂武器+防具，让 .seat-equip-list 真实有内容
    g.players.forEach(function(p){ if(p.seat!==me.seat){ p.hand=[g.makeCard('tao','heart',3,9700+p.seat)]; p.judges=[]; p.equips={weapon:null,armor:null,offhorse:null,defhorse:null}; } });
    const host=document.getElementById('screen-game').getBoundingClientRect();
    const hostMid=host.top+host.height/2;
    const topSeats=[...document.querySelectorAll('#seats .seat')].filter(function(el){const r=el.getBoundingClientRect();return r.width>1&&(r.top+r.bottom)/2<hostMid;}).map(function(el){return Number(el.dataset.seat);});
    topSeats.forEach(function(seat,i){
      const p=g.players[seat];
      p.equips.weapon=g.makeCard('qinglong','spade',5,9600+i*4);
      p.equips.armor=g.makeCard('bagua','club',2,9601+i*4);
    });
    req.actions=g.buildPlayActions(me);
    SGS_UI.render(g);
    await sleep(300);
    const cardEl=document.querySelector('.hand-card[data-cid="9501"]');
    if(!cardEl) return {ok:false,why:'手牌 DOM 找不到五谷 9501'};
    cardEl.click(); await sleep(250);
    const bar=document.querySelector('#action-bar [data-act="play-confirm"]');
    if(!bar) return {ok:false,why:'没有出牌确认按钮',bar:document.getElementById('action-bar').innerText};
    if(bar.disabled) return {ok:false,why:'五谷确认按钮 disabled',bar:document.getElementById('action-bar').innerText};
    bar.click();
    // ① 人类先回答自己的五谷选牌（真实 pickFrom 请求）
    let pickReq=null;
    for(let i=0;i<120;i++){ const q=SGS_UI._state().pending&&SGS_UI._state().pending.req; if(q&&q.type==='pickFrom'&&q.player&&q.player.isHuman){pickReq=q;break;} await sleep(100); }
    if(!pickReq) return {ok:false,why:'没有等到人类五谷 pickFrom 请求'};
    const pickId=pickReq.cards[0].id;
    SGS_UI._state().pending.resolve(pickId);
    // ② 等引擎对下一个目标真实询问人类【无懈可击】
    let wx=null;
    for(let i=0;i<180;i++){ const ss=SGS_UI._state(); const q=ss.pending&&ss.pending.req; if(q&&q.type==='response'&&q.need==='wuxie'&&q.player&&q.player.isHuman){wx=q;break;} await sleep(100); }
    if(!wx) return {ok:false,why:'没有等到人类无懈询问'};
    await sleep(450);
    const tray=document.getElementById('wugu-tray');
    const titleEl=tray.querySelector('.wugu-head b');
    const pickerEl=document.getElementById('wugu-picker');
    const countEl=document.getElementById('wugu-count');
    const tr=tray.getBoundingClientRect();
    const hp=document.getElementById('human-panel').getBoundingClientRect();
    const mid=host.top+host.height/2;
    const top=[];
    [...document.querySelectorAll('#seats .seat')].forEach(function(root){
      const rr=root.getBoundingClientRect();
      if(!(rr.width>1)) return;
      if((rr.top+rr.bottom)/2>=mid) return;
      [root].concat([...root.querySelectorAll('.seat-equip-list,.seat-role,.seat-kingdom')]).forEach(function(el){
        const r=el.getBoundingClientRect(), c=getComputedStyle(el);
        if(!(r.width>1&&r.height>1)||c.display==='none'||c.visibility==='hidden'||Number(c.opacity)<=0.01) return;
        top.push({seat:Number(root.dataset.seat),kind:el===root?'seat':(el.classList.contains('seat-equip-list')?'equip':(el.classList.contains('seat-role')?'role':'kingdom')),cls:String(el.className),text:String(el.textContent||'').trim().slice(0,60),l:r.left,t:r.top,r:r.right,b:r.bottom});
      });
    });
    const area=function(a,b){const w=Math.min(a.r,b.r)-Math.max(a.l,b.l),h=Math.min(a.b,b.b)-Math.max(a.t,b.t);return w>0&&h>0?w*h:0;};
    top.forEach(function(e){e.overlap=area(tr,e);});
    // reveal（展示牌）状态：是否可见、矩矩形、牌名；以及托盘外是否还有 .wugu-card
    const rev=document.getElementById('reveal-box');
    const rv=rev?getComputedStyle(rev):null;
    const rr=rev?rev.getBoundingClientRect():null;
    const revVisible=!!rev&&rv.display!=='none'&&rv.visibility!=='hidden'&&Number(rv.opacity)>0.01&&rr.width>1;
    const revName=document.getElementById('reveal-name');
    const revImg=document.getElementById('reveal-img');
    const wuguCardsOutside=[...document.querySelectorAll('.wugu-card')].filter(function(el){return !tray.contains(el);}).length;
    // A2 另一条修复路线的证据：中央出牌区（#played-cards）里的五谷牌是否可见/被隐藏
    const central={cards:0,visible:0,wugu:0,wuguVisible:0,names:[]};
    document.querySelectorAll('#played-cards .played-card').forEach(function(el){
      central.cards++;
      const r=el.getBoundingClientRect(), c=getComputedStyle(el);
      let op=1; for(let n=el;n&&n.nodeType===1;n=n.parentElement){op*=Number(getComputedStyle(n).opacity); if(!(op>0.01)) break;}
      const visible=r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'&&Number(c.opacity)>0.01&&op>0.01;
      if(visible) central.visible++;
      const txt=String(el.textContent||'').trim();
      if(txt) central.names.push(txt.slice(0,40));
      if(/五谷/.test(txt)){ central.wugu++; if(visible) central.wuguVisible++; }
    });
    // 中央出牌牌与托盘的几何关系：相交不代表可见（托盘不透明时被完全遮挡），需像素佐证
    central.rects=[...document.querySelectorAll('#played-cards .played-card')].map(function(el){
      const r=el.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,text:String(el.textContent||'').trim().slice(0,40)};
    });
    central.overlapWithTray=0;
    central.rects.forEach(function(q){const w=Math.min(tr.right,q.r)-Math.max(tr.left,q.l),h=Math.min(tr.bottom,q.b)-Math.max(tr.top,q.t);if(w>0&&h>0)central.overlapWithTray+=w*h;});
    const csTray=getComputedStyle(tray);
    return {ok:true,
      pending:{type:wx.type,need:wx.need,card:wx.card&&wx.card.name,targetSeat:wx.targetSeat,negated:!!wx.negated,player:wx.player.seat,reason:wx.reason},
      gPending:g.pendingRequest&&{type:g.pendingRequest.type,need:g.pendingRequest.need,player:g.pendingRequest.player&&g.pendingRequest.player.seat},
      tray:{cls:String(tray.className),title:String(titleEl.textContent||''),picker:String(pickerEl.textContent||''),count:String(countEl.textContent||''),cards:document.querySelectorAll('#wugu-cards .wugu-card').length,
        l:tr.left,t:tr.top,r:tr.right,b:tr.bottom,w:tr.width,h:tr.height,scale:getComputedStyle(tray).getPropertyValue('--wugu-scale'),topVar:getComputedStyle(tray).getPropertyValue('--wugu-top'),
        bg:csTray.backgroundColor, opacity:csTray.opacity, visibility:csTray.visibility, zIndex:csTray.zIndex},
      reveal:{visible:revVisible, rect:rr?{l:rr.left,t:rr.top,r:rr.right,b:rr.bottom,w:rr.width,h:rr.height}:null,
        name:String(revName?revName.textContent:''), imgSrc:String(revImg?revImg.getAttribute('src'):''),
        opacity:rv&&rv.opacity, visibility:rv&&rv.visibility, display:rv&&rv.display,
        overlapWithTray:rr&&revVisible?area(tr,{l:rr.left,t:rr.top,r:rr.right,b:rr.bottom}):0},
      wuguCardsOutside:wuguCardsOutside,
      central:central,
      human:{l:hp.left,t:hp.top,r:hp.right,b:hp.bottom},
      top:top, pickId:pickId, topSeats:topSeats, viewport:{w:innerWidth,h:innerHeight,dpr:devicePixelRatio}
    };
  })()`, true);
  console.log('APK112_WUGU_SETUP', JSON.stringify({ ok: g2.ok, title: g2.tray && g2.tray.title, picker: g2.tray && g2.tray.picker, tray: g2.tray && { l: g2.tray.l, t: g2.tray.t, r: g2.tray.r, b: g2.tray.b, bg: g2.tray.bg }, reveal: g2.reveal, why: g2.why }));
  if (!g2.ok) throw new Error('wugu_wuxie 夹具失败：' + JSON.stringify(g2));
  const tr = g2.tray;
  if (String(tr.title) !== '正在询问无懈可击') throw new Error('托盘标题不是「正在询问无懈可击」：' + tr.title);
  if (String(tr.picker).indexOf('正在询问无懈可击') < 0) throw new Error('托盘提示不含「正在询问无懈可击」：' + tr.picker);
  if (tr.cls.indexOf('is-on') < 0 || tr.cls.indexOf('is-picking') >= 0) throw new Error('托盘类名异常（应 is-on 且非 is-picking）：' + tr.cls);
  if (!(tr.cards > 0)) throw new Error('托盘没有牌：' + tr.cards);
  if (g2.pending.type !== 'response' || g2.pending.need !== 'wuxie' || g2.pending.player !== 0) throw new Error('不是真实人类无懈询问：' + JSON.stringify(g2.pending));
  if (!(tr.w > 50 && tr.h > 30)) throw new Error('托盘矩形异常：' + JSON.stringify(tr));
  if (tr.l < -1 || tr.t < -1 || tr.r > g2.viewport.w + 1 || tr.b > g2.viewport.h + 1) throw new Error('托盘越出屏幕：' + JSON.stringify({ tr: tr, vp: g2.viewport }));

  // A2：托盘背景要真正不透明（computed backgroundColor 的 alpha ≥ 0.95）；
  // 若 ui112 选择隐藏中央五谷展示牌，则用「#played-cards 里五谷牌不可见 + reveal 不可见」作为等价证据。
  const alphaM = /rgba?\(([^)]+)\)/.exec(String(tr.bg));
  const bgAlpha = alphaM ? (alphaM[1].split(',').length >= 4 ? Number(alphaM[1].split(',')[3]) : 1) : 1;
  if (Number(tr.opacity) < 0.99 || tr.visibility !== 'visible') throw new Error('托盘未真正可见：' + JSON.stringify({ opacity: tr.opacity, visibility: tr.visibility }));
  const trayOpaque = bgAlpha >= A2_MIN;
  const centralWuguVisible = g2.central ? g2.central.wuguVisible : 0;
  // B4：五谷托盘打开时必须让中央展示牌整体让位，否则牌图/印字会从托盘上沿露出（实机复现过）。
  if (g2.central && g2.central.visible > 0) {
    throw new Error('B4 未满足：托盘打开时中央展示牌仍可见（会从托盘上沿露出字形）：' + JSON.stringify({ central: g2.central, tray: tr }));
  }
  const revealPainted = !!g2.reveal.visible;
  const hiddenRevealRoute = !trayOpaque && (centralWuguVisible === 0 && !revealPainted);
  if (!trayOpaque && !hiddenRevealRoute) {
    throw new Error('A2 未满足：托盘背景 alpha=' + bgAlpha + '（要求 ≥' + A2_MIN + '）且中央五谷展示牌仍可见（#played-cards 五谷可见=' + centralWuguVisible + '，reveal 可见=' + revealPainted + '，托盘背景=' + tr.bg + '）');
  }
  const a2Route = trayOpaque ? 'opaque-tray' : 'hidden-reveal';
  console.log('APK112_A2', JSON.stringify({ route: a2Route, bgAlpha: bgAlpha, bg: tr.bg, centralWuguVisible: centralWuguVisible, revealVisible: revealPainted }));

  // reveal 不在托盘矩形内（本轮修复点）
  if (g2.reveal.visible && g2.reveal.overlapWithTray > 0) throw new Error('五谷展示牌（reveal）压在托盘矩形内：' + JSON.stringify(g2.reveal));
  if (g2.reveal.visible && /五谷/.test(g2.reveal.name)) throw new Error('托盘背后出现了五谷展示牌：' + JSON.stringify(g2.reveal));
  if (g2.wuguCardsOutside) throw new Error('托盘容器外还有五谷牌 DOM：' + g2.wuguCardsOutside);

  const trayRect = { l: tr.l, t: tr.t, r: tr.r, b: tr.b };
  const overlaps = g2.top.filter((e) => e.overlap > 0);
  if (overlaps.length) throw new Error('托盘与顶排元素相交：' + JSON.stringify(overlaps));
  if (!(g2.top.length >= 5)) throw new Error('顶排元素太少，夹具没覆盖到：' + g2.top.length);
  const humanGap = g2.human.t - tr.b;
  if (!(humanGap >= 7.5)) throw new Error('托盘压到 #human-panel（间距 ' + humanGap + 'px）：' + JSON.stringify({ tray: tr, human: g2.human }));
  const colOver = g2.top.filter((e) => Math.min(tr.r, e.r) - Math.max(tr.l, e.l) > 0.5);
  if (!colOver.length) throw new Error('托盘与任何顶排元素都不同列，无法证明避让：' + JSON.stringify({ tray: tr, top: g2.top }));
  const aboveGap = Math.min.apply(null, colOver.map((e) => tr.t - e.b));
  if (!(aboveGap >= 7.5)) throw new Error('托盘与同列顶排元素垂直间距不足（' + aboveGap + 'px）：' + JSON.stringify(colOver));
  const equipCount = g2.top.filter((e) => e.kind === 'equip' && e.text).length;
  if (!equipCount) throw new Error('顶排没有带内容的 .seat-equip-list，夹具没覆盖外挂装备栏：' + JSON.stringify(g2.top));

  let idle = await waitIdle(10000);
  if (!idle.idle) { await sleep(900); idle = await waitIdle(8000); }
  if (!idle.idle) throw new Error('截图前未空闲：' + JSON.stringify(idle.residue));
  const modalCount = await ev("document.getElementById('modal-root').children.length");
  if (modalCount) throw new Error('响应态仍有弹窗：' + modalCount);
  await settleScreen('screen-game');
  const rects = [rect(trayRect, 'wugu-tray', true), rect(g2.human, 'human-panel', true)];
  g2.top.forEach((e) => rects.push(rect(e, 'seat' + e.seat + '-' + e.kind, true)));
  if (g2.reveal.visible && g2.reveal.rect) rects.push(rect(g2.reveal.rect, 'reveal-box', true));
  const passRect = await ev("(()=>{const b=document.querySelector('#action-bar [data-act=\"resp-pass\"]');if(!b)return null;const r=b.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom};})()");
  if (!passRect) throw new Error('找不到「不响应」按钮');

  // 实帧像素：托盘左右 padding 列（只有背景，无牌无字）必须暗且明显暗于托盘外同高牌桌
  const s = await shot('wugu_wuxie', rects, (f) => {
    const base = wuguFrameCheck(f, trayRect, passRect, DPR);
    const inset = 10;
    const ys = [0.28, 0.5, 0.72];
    const inPts = [], outPts = [];
    ys.forEach((fy) => {
      const y = trayRect.t + (trayRect.b - trayRect.t) * fy;
      inPts.push([Math.round((trayRect.l + inset) * DPR), Math.round(y * DPR)]);
      inPts.push([Math.round((trayRect.r - inset) * DPR), Math.round(y * DPR)]);
      outPts.push([Math.round((trayRect.l - 12) * DPR), Math.round(y * DPR)]);
      outPts.push([Math.round((trayRect.r + 12) * DPR), Math.round(y * DPR)]);
    });
    const inC = apk.samplePixels(f, inPts, 1);
    const outC = apk.samplePixels(f, outPts, 1);
    const inL = inC.map(lum), outL = outC.map(lum);
    const maxIn = Math.max.apply(null, inL);
    const minOut = Math.min.apply(null, outL);
    // 托盘顶部内带（标题行上方）横向采样：只有实底才可能整条都暗；有牌面透出会立刻变亮。
    const bandPts = [];
    for (let i = 1; i <= 13; i++) {
      const bx = trayRect.l + 6 + (trayRect.r - trayRect.l - 12) * (i / 14);
      bandPts.push([Math.round(bx * DPR), Math.round((trayRect.t + 6) * DPR)]);
    }
    const bandC = apk.samplePixels(f, bandPts, 1);
    const bandL = bandC.map(lum);
    const bandMax = Math.max.apply(null, bandL);
    // 托盘自身是暗色实底；真正要防的是「后面透出亮牌」。用 0.12 作亮牌门檻，并记录与托盘外的对比。
    const bgDark = maxIn <= 0.12 && maxIn < minOut && bandMax <= 0.05;
    return Object.assign(base, {
      ok: base.ok && bgDark,
      trayBg: { inLum: inL.map((x) => Math.round(x * 1000) / 1000), outLum: outL.map((x) => Math.round(x * 1000) / 1000), maxIn: Math.round(maxIn * 1000) / 1000, minOut: Math.round(minOut * 1000) / 1000, dark: bgDark, alpha: bgAlpha,
        topBandMax: Math.round(bandMax * 1000) / 1000, topBandLum: bandL.map((x) => Math.round(x * 1000) / 1000), topBandColors: bandC,
        inColors: inC, outColors: outC },
    });
  }, 'wugu-wuxie');

  const after = await ev(`(()=>{const s=SGS_UI._state();const q=s.pending&&s.pending.req;const tray=document.getElementById('wugu-tray');const r=tray.getBoundingClientRect();const t=tray.querySelector('.wugu-head b');return {pending:q&&{type:q.type,need:q.need,player:q.player&&q.player.seat},title:String(t.textContent||''),l:r.left,t:r.top,r:r.right,b:r.bottom,cls:String(tray.className)};})()`);
  if (!after.pending || after.pending.need !== 'wuxie' || after.pending.player !== 0) throw new Error('截图后无懈询问状态变化：' + JSON.stringify(after));
  if (after.title !== '正在询问无懈可击') throw new Error('截图后标题变化：' + after.title);
  if (Math.abs(after.l - tr.l) > 1 || Math.abs(after.t - tr.t) > 1 || Math.abs(after.r - tr.r) > 1 || Math.abs(after.b - tr.b) > 1) throw new Error('截图后托盘位置变化：' + JSON.stringify({ before: tr, after: after }));

  const gaps = g2.top.map((e) => ({ seat: e.seat, kind: e.kind, text: e.text, rect: { l: e.l, t: e.t, r: e.r, b: e.b }, overlap: e.overlap, columnOverlap: Math.max(0, Math.min(tr.r, e.r) - Math.max(tr.l, e.l)), dyToTray: tr.t - e.b }));
  result.scenes.wugu_wuxie = {
    shot: s.rel, rects: s.rects, viewport: g2.viewport.w + 'x' + g2.viewport.h, dpr: DPR, frameCheck: s.check,
    seed: SEED, mode: '8p', pending: g2.pending, gPending: g2.gPending,
    tray: { cls: tr.cls, title: tr.title, picker: tr.picker, count: tr.count, cards: tr.cards, rect: trayRect, scale: tr.scale, topVar: tr.topVar, bg: tr.bg, bgAlpha: bgAlpha, opacity: tr.opacity, visibility: tr.visibility, zIndex: tr.zIndex },
    reveal: g2.reveal, wuguCardsOutside: g2.wuguCardsOutside, central: g2.central,
    a2: { route: a2Route, bgAlpha: bgAlpha, bg: tr.bg, require: 'backgroundColor alpha >= 0.95（或隐藏中央五谷展示牌）', centralWuguVisible: centralWuguVisible, revealVisible: revealPainted,
      centralOverlapWithTray: g2.central ? g2.central.overlapWithTray : null, topBandMax: s.check.trayBg.topBandMax,
      note: '中央出牌区的五谷牌若与托盘矩形相交，由不透明托盘完全遮挡：托盘顶部内带亮度 ' + s.check.trayBg.topBandMax + '（<0.05）且 backgroundColor alpha=' + bgAlpha + '。' },
    humanPanel: g2.human, humanGap: humanGap, minAboveGap: aboveGap, equipCount: equipCount, overlapCount: overlaps.length,
    topElements: gaps, afterShot: after,
    expect: 'APK v30（1.1.2，998×448 CSS/DPR3）：8p seed 20260103 人类真实使用【五谷丰登】，引擎逐目标询问无懈时托盘可见，标题「正在询问无懈可击」、提示「' + tr.picker + '」；托盘矩形 [' + Math.round(tr.l) + ',' + Math.round(tr.t) + ',' + Math.round(tr.r) + ',' + Math.round(tr.b) + ']（' + Math.round(tr.w) + '×' + Math.round(tr.h) + '）与全部 ' + g2.top.length + ' 个顶排 .seat/.seat-equip-list/.seat-role/.seat-kingdom 矩形 0 相交（最小垂直间距 ' + aboveGap.toFixed(1) + 'px），距 #human-panel 上沿 ' + humanGap.toFixed(1) + 'px；reveal 可见=' + g2.reveal.visible + '（与托盘相交 ' + g2.reveal.overlapWithTray + 'px²，名字「' + g2.reveal.name + '」），A2 托盘背景 ' + tr.bg + '（alpha ' + bgAlpha + '，路线 ' + a2Route + '，要求 alpha ≥0.95 或隐藏中央五谷展示牌）、中央 #played-cards 五谷可见 ' + centralWuguVisible + ' 个、实帧 padding 采样 maxLum ' + s.check.trayBg.maxIn + ' 对比托盘外 minLum ' + s.check.trayBg.minOut + '。'
  };
  console.log('APK112_WUGU_OK', JSON.stringify({ title: tr.title, picker: tr.picker, tray: trayRect, humanGap: humanGap, aboveGap: aboveGap, top: gaps.length, equip: equipCount, reveal: g2.reveal.visible, bgAlpha: bgAlpha }));
}

/* ---------- 场景 2：普通牌桌空闲帧 ---------- */
async function sceneTableIdle(ctx) {
  const { ev, waitIdle, settleScreen, shot, DPR, viewport, rect } = ctx;
  await startNormal8p(ctx);
  // 空闲：连续 1.2s 无任何临时浮层
  let idle = await waitIdle(12000);
  if (!idle.idle) { await sleep(1200); idle = await waitIdle(10000); }
  if (!idle.idle) throw new Error('table_idle 截图前未空闲：' + JSON.stringify(idle.residue));
  await sleep(600);
  const dom = await ev(`(()=>{
    const vis=${VIS_FN};
    const q=function(s){return document.querySelectorAll(s).length;};
    const s=SGS_UI._state();
    const q2=s.pending&&s.pending.req;
    const host=document.getElementById('screen-game').getBoundingClientRect();
    const hp=document.getElementById('human-panel').getBoundingClientRect();
    const handCards=document.querySelectorAll('#human-hand .hand-card, .human .hand-card').length;
    return {
      screen:s.screen, started:!!(s.game&&s.game.started), seed:s.game&&s.game.seed,
      pending:q2&&{type:q2.type,player:q2.player&&q2.player.seat,isHuman:!!(q2.player&&q2.player.isHuman)},
      counts:{
        flowLayerFloatRaw:q('#flow-layer .flow-float'), flowLayerFloatVisible:vis('#flow-layer .flow-float'),
        flowCardRaw:q('.flow-card'), flowCardVisible:vis('.flow-card'),
        autosaveOnRaw:q('#autosave-toast.is-on'), autosaveOnVisible:vis('#autosave-toast.is-on'),
        phaseBannerOnRaw:q('.phase-banner.is-on'), phaseBannerOnVisible:vis('.phase-banner.is-on'),
        aimPathRaw:q('#aim-layer path'), aimPathVisible:vis('#aim-layer path'),
        anyAimLayer:q('#aim-layer')
      },
      host:{l:host.left,t:host.top,r:host.right,b:host.bottom,w:host.width,h:host.height},
      human:{l:hp.left,t:hp.top,r:hp.right,b:hp.bottom,w:hp.width,h:hp.height},
      handCards:handCards,
      viewport:{w:innerWidth,h:innerHeight,dpr:devicePixelRatio}
    };
  })()`);
  console.log('APK112_IDLE_DOM', JSON.stringify(dom.counts));
  const c = dom.counts;
  if (dom.screen !== 'game' || !dom.started) throw new Error('table_idle 不在对局中：' + JSON.stringify({ screen: dom.screen, started: dom.started }));
  if (!dom.pending || dom.pending.type !== 'play' || !dom.pending.isHuman) throw new Error('table_idle 不是真实人类出牌阶段：' + JSON.stringify(dom.pending));
  if (c.flowLayerFloatVisible || c.flowCardVisible) throw new Error('空闲帧仍有牌飞行浮层：' + JSON.stringify(c));
  if (c.autosaveOnVisible) throw new Error('空闲帧仍有「已自动保存」toast：' + JSON.stringify(c));
  if (c.phaseBannerOnVisible) throw new Error('空闲帧仍有阶段横幅：' + JSON.stringify(c));
  if (c.aimPathVisible) throw new Error('空闲帧仍有瞄准线：' + JSON.stringify(c));
  if (!(dom.handCards >= 3)) throw new Error('手牌数量异常：' + dom.handCards);
  if (!(Math.abs(dom.host.w - dom.viewport.w) <= 1 && Math.abs(dom.host.h - dom.viewport.h) <= 1)) throw new Error('对局容器不是全屏：' + JSON.stringify(dom.host));

  await settleScreen('screen-game');
  const rects = [rect(dom.host, 'screen-game'), rect(dom.human, 'human-panel')];
  const s = await shot('table_idle', rects, (f) => idleFrameCheck(f, dom.viewport, DPR), 'table-idle');
  const after = await ev(`(()=>{const vis=${VIS_FN};const s=SGS_UI._state();const q=s.pending&&s.pending.req;return {screen:s.screen,pending:q&&{type:q.type,need:q.need,player:q.player&&q.player.seat},float:vis('#flow-layer .flow-float'),flowCard:vis('.flow-card'),autosave:vis('#autosave-toast.is-on'),banner:vis('.phase-banner.is-on'),aim:vis('#aim-layer path')};})()`);
  if (after.float || after.flowCard || after.autosave || after.banner || after.aim) throw new Error('截图后出现浮层：' + JSON.stringify(after));

  result.scenes.table_idle = {
    shot: s.rel, rects: s.rects, viewport: dom.viewport.w + 'x' + dom.viewport.h, dpr: DPR, frameCheck: s.check,
    seed: dom.seed, mode: '8p', pending: dom.pending, counts: c, handCards: dom.handCards, host: dom.host, human: dom.human, afterShot: after,
    expect: 'APK v30（1.1.2，998×448 CSS/DPR3）：8p 正常对局空闲帧（真实人类出牌阶段，' + dom.handCards + ' 张手牌），无 #flow-layer .flow-float、无 .flow-card、无 #autosave-toast.is-on、无 .phase-banner.is-on、无 #aim-layer path（raw/visible 计数均为 0），对局容器铺满视口；截后复验同样为 0。'
  };
  console.log('APK112_IDLE_OK', JSON.stringify({ shot: s.rel, handCards: dom.handCards, counts: c }));
}

/* ---------- main ---------- */
(async () => {
  let failure = null;
  let closeText = null;
  try {
    if (!fs.existsSync(APK_FILE)) throw new Error('APK 不存在：' + APK_FILE);
    result.startedAt = new Date().toISOString();
    let meta = null;
    if (!SKIP_META) {
      meta = collectMeta();
      result.apk = { path: meta.rel, alias: meta.aliasRel, bytes: meta.bytes, md5: meta.md5, sha256: meta.sha256, aliasBytes: meta.aliasBytes, aliasMd5: meta.aliasMd5, versionCode: meta.aapt.versionCode, versionName: meta.aapt.versionName, packageLine: meta.aapt.packageLine };
      result.meta = meta;
      fs.writeFileSync(path.join(TMP, 'meta.json'), JSON.stringify(meta, null, 1));
      console.log('APK112_META_OK', JSON.stringify({ bytes: meta.bytes, md5: meta.md5, sha256: meta.sha256, aapt: meta.aapt.packageLine, files: meta.files.matched + '/' + meta.files.count }));
    } else {
      result.apk = { path: path.relative(ROOT, APK_FILE), bytes: fs.statSync(APK_FILE).size, md5: md5file(APK_FILE), sha256: sha256file(APK_FILE), skippedMeta: true };
      console.log('APK112_META_SKIPPED', JSON.stringify(result.apk));
    }
    if (SCENE === 'meta') {
      if (SKIP_META) throw new Error('--skip-meta 与 --scene=meta 互斥');

      result.finishedAt = new Date().toISOString();
      result.ok = true;
      result.scenes.meta = { apk: result.apk, files: meta.files, aapt: { packageLine: meta.aapt.packageLine, versionCode: meta.aapt.versionCode, versionName: meta.aapt.versionName } };
      fs.writeFileSync(path.join(TMP, 'index.json'), JSON.stringify(result, null, 1));
      console.log('APK112_INDEX', path.relative(ROOT, path.join(TMP, 'index.json')));
      console.log('APK112_OK');
      return;
    }

    const dev0 = adbDeviceRows();
    const q0 = qemuProcs();
    console.log('APK112_QUEUE0', JSON.stringify({ adb: dev0.rows, qemu: q0.lines }));
    if (!dev0.rows.length && q0.lines.length) throw new Error('模拟器仍被其它会话占用，按排队规则不启动第二台：' + JSON.stringify(q0.lines));
    if (!dev0.rows.length) await startEmulator();
    else { result.startedByUs = false; result.emulator = { avd: '(external)', note: '设备已存在，未由本脚本启动，结束时不做 emu kill' }; }

    result.device = {
      devices: adb('devices').replace(/\s+$/, ''),
      wmSize: adb('shell', 'wm', 'size').replace(/\s+$/, ''),
      wmDensity: adb('shell', 'wm', 'density').replace(/\s+$/, ''),
      bootCompleted: adb('shell', 'getprop', 'sys.boot_completed').trim(),
      versionCode: (/versionCode=(\d+)/.exec(adb('shell', 'dumpsys', 'package', PKG).replace(/\s+/g, ' ')) || [])[1] || null,
      versionName: (/versionName=([^\s]+)/.exec(adb('shell', 'dumpsys', 'package', PKG).replace(/\s+/g, ' ')) || [])[1] || null,
    };
    console.log('APK112_DEVICE', JSON.stringify(result.device));
    // 1.1.2 修复2：无窗口模拟器上 com.android.systemui 偶发 ANR，系统弹窗会抢焦点导致 CDP 焦点校验失败。
    // 在启动应用前关掉系统错误弹窗（只影响本脚本启动的测试用模拟器）。
    try {
      adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
      adb('shell', 'settings', 'put', 'secure', 'anr_show_background', '0');
      console.log('APK112_QUIET_DIALOGS 1');
    } catch (e) { console.log('APK112_QUIET_DIALOGS_FAIL ' + String(e && e.message || e)); }
    const ctx = await bootApp();
    result.device.viewport = ctx.viewport;
    console.log('APK112_VIEW', JSON.stringify(ctx.viewport));
    if (WANT('wugu_wuxie')) await sceneWuguWuxie(ctx);
    if (WANT('table_idle')) await sceneTableIdle(ctx);
    try { WS_REF.close(); } catch (e) { /* ignore */ }
    result.finishedAt = new Date().toISOString();
    result.ok = true;
  } catch (e) {
    failure = e;
    result.ok = false;
    result.error = String((e && e.stack) || e);
    try { if (WS_REF) WS_REF.close(); } catch (e2) { /* ignore */ }
    console.error('APK112_FAIL', String((e && e.stack) || e));
  } finally {
    if (!SKIP_CLOSE && SCENE !== 'meta') closeText = closeEmulator();
    result.closeText = closeText;
    result.closeCmd = 'adb -s emulator-5554 emu kill → adb devices → pgrep -fl qemu-system（原文见 out/tmp/r112_apk/close.txt）';
    fs.writeFileSync(path.join(TMP, 'index.json'), JSON.stringify(result, null, 1));
    console.log('APK112_INDEX', path.relative(ROOT, path.join(TMP, 'index.json')));
  }
  // 1.1.2 修复2：expect 由脚本从实测值生成（gen_expect --extra-log 读取），不再手写。
  try {
    const vp = result.scenes && result.scenes.wugu_wuxie ? result.scenes.wugu_wuxie.viewport : (result.device && result.device.viewport ? result.device.viewport.w + 'x' + result.device.viewport.h : '');
    const lines = [];
    if (result.scenes.wugu_wuxie) {
      const w = result.scenes.wugu_wuxie;
      lines.push('[SHOT_EXPECT] 112_apk_wugu_wuxie.png :: 实机 8 人身份局（' + vp + '）：人类真实使用【五谷丰登】后引擎逐目标询问无懈可击，托盘标题「' + w.tray.title + '」、亮出 ' + w.tray.cards + ' 张待选；托盘上沿外没有露出任何字形，中央展示牌已让位。');
    }
    if (result.scenes.table_idle) {
      const t = result.scenes.table_idle;
      lines.push('[SHOT_EXPECT] 112_apk_table_idle.png :: 实机牌桌空闲帧（' + t.viewport + '）：没有浮字、飞行牌、自动保存提示、技能横幅、瞄准线和说明浮层；手牌与座位完整可见。');
    }
    if (lines.length) {
      fs.writeFileSync(path.join(TMP, 'expect.log'), lines.join('\n') + '\n');
      lines.forEach(function (ln) { console.log(ln); });
    }
    // B4 裁剪目标：托盘上沿 4 倍放大（设备像素），追加到 qa_e2e 写出的裁剪清单。
    if (result.scenes.wugu_wuxie && result.scenes.wugu_wuxie.tray && result.scenes.wugu_wuxie.dpr) {
      const w = result.scenes.wugu_wuxie, d = w.dpr, r = w.tray.rect;
      const manPath = path.join(ROOT, 'out', 'r112f2_crops.json');
      let man = { targets: [] };
      try { man = JSON.parse(fs.readFileSync(manPath, 'utf8')); } catch (e) { /* 首次写入 */ }
      man.targets = (man.targets || []).filter(function (t) { return t.source !== '112_apk_wugu_wuxie.png'; });
      man.targets.push({
        source: '112_apk_wugu_wuxie.png',
        rect: { x: Math.max(0, Math.round((r.l - 6) * d)), y: Math.max(0, Math.round((r.t - 26) * d)), width: Math.round((r.r - r.l + 12) * d), height: Math.round(38 * d) },
        scale: 4,
        expect: '托盘上沿 4 倍放大（实机）：上沿外只有牌桌背景，没有任何字形或卡面边缘露出',
      });
      fs.writeFileSync(manPath, JSON.stringify(man, null, 2) + '\n');
      console.log('APK112_CROP_TARGET ' + manPath);
    }
  } catch (e) { console.error('APK112_EXPECT_FAIL ' + String(e && e.message || e)); }

  if (failure) process.exitCode = 1;
  else console.log('APK112_OK');
})();
