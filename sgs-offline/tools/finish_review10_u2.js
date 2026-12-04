#!/usr/bin/env node
/*
 * 复核10 U2：792 翻面名字条证据与像素对比度断言 —— 总入口（抢锁 → 断言 → 重拍 → 对照组 → 校验）。
 *
 * 背景（复核9 根因）：最后的 `--v5-control` 对照组用同名 r6_flip_<state>_<vp>.jpg 覆盖了正常证据图，
 * 于是复核9 交上来的 12 张 r6_flip_* 是「浅字压浅底」的对照帧。U2 把两组分开命名并钉哈希：
 *   正常帧  r6_flip_<state>_<vp>.jpg        （layout_check.js 正常 run 永远写这个名）
 *   对照帧  r10_u2_control_<state>_<vp>.jpg （--v5-control 只写这个名）
 *   清单    out/ui/latest/r6_flip_shots.json（文件名 → mode/ts/sha256/实测对比度）
 * 校验入口：node tools/layout_check.js --scene=flip --verify-flip-shots
 *
 * 本脚本做的事（全部实际跑，不复制旧图）：
 *   1) 9 视口 × 3 场景正常断言（--no-shot），要求 0 P0/P1，输出 36 行对比度表
 *      （27 个「视口×场景」；双将座位另出主/副将两行）；
 *   2) 4 视口（792×323 / 997×448 / 1280×800 / 1376×1032）× 3 场景重拍 12 张 r6_flip_*；
 *   3) 792×323 双将 / 单将名字条 4 倍放大：正常帧 → r10_u2_after_*；对照组 → r10_u2_before_*；
 *   4) --v5-control 对照组（792×323 三场景）必须报 P1（对比度 <4.5:1），且不得改动正常证据图；
 *   5) --verify-flip-shots 逐张复核 sha256，确认 12 张正常图未被覆盖；
 *   6) 写 out/ui/latest/r10_u2_summary.json 并打印表格。
 *
 * 用法：
 *   node tools/finish_review10_u2.js                # 全量（约 12～15 分钟）
 *   node tools/finish_review10_u2.js --skip-nine    # 跳过 9 视口断言，只重拍/对照组/校验
 *   node tools/finish_review10_u2.js --skip-shots   # 只跑 9 视口断言 + 校验（不重拍）
 * 浏览器锁：脚本自己 mkdir out/.browser.lock 抢锁（最多等 30 分钟），结束后 rmdir。
 * 只读页面，不改业务源码；不 git commit。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LATEST = path.join(ROOT, 'out', 'ui', 'latest');
const LOCK = path.join(ROOT, 'out', '.browser.lock');
const LAYOUT = path.join(ROOT, 'tools', 'layout_check.js');
const SHOT_VPS = ['792x323', '997x448', '1280x800', '1376x1032'];
const STATES = ['seat', 'dual', 'self'];
const ARGS = process.argv.slice(2);
const SKIP_NINE = ARGS.indexOf('--skip-nine') >= 0;
const SKIP_SHOTS = ARGS.indexOf('--skip-shots') >= 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function acquireLock() {
  const end = Date.now() + 30 * 60 * 1000;
  let waited = 0;
  while (Date.now() < end) {
    try { fs.mkdirSync(LOCK); return { waitedMs: waited }; } catch (e) { /* 被占用 */ }
    waited += 5000;
    if (waited % 60000 === 0) console.log('[LOCK] 等待 out/.browser.lock …', waited / 1000, 's');
    await sleep(5000);
  }
  throw new Error('抢锁超时（30 分钟）：out/.browser.lock 一直没释放');
}
function releaseLock() { try { fs.rmdirSync(LOCK); } catch (e) { /* ignore */ } }

function runLayout(args) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [LAYOUT].concat(args), { cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  return { code: r.status, out: out, ms: Date.now() - t0, args: args };
}
function lines(out, tag) { return out.split(/\r?\n/).filter((l) => l.indexOf(tag) === 0); }
function jsonAfter(line, tag) {
  try { return JSON.parse(line.slice(tag.length).trim()); } catch (e) { return null; }
}
function collectContrast(out) {
  const rows = [];
  lines(out, 'V5_CONTRAST').forEach((l) => {
    const m = /^V5_CONTRAST (\S+) (\S+) (\{.*\})$/.exec(l);
    if (!m) return;
    const d = jsonAfter(m[3], '');
    if (!d) return;
    (d.colors || []).forEach((c) => rows.push({
      viewport: m[1], state: m[2], label: d.label, text: d.text,
      role: c.role, textColor: c.textColor, glyphPixels: c.glyphPixels, corePixels: c.corePixels,
      alphaMin: c.alphaMin, alphaMedian: c.alphaMedian, p10: c.p10, median: c.median,
      p10Rendered: c.p10Rendered, medianRendered: c.medianRendered, bgLocal: c.bgLocal,
    }));
  });
  return rows;
}
function summaryOf(out) {
  const l = lines(out, 'FLIP_SUMMARY')[0];
  return l ? jsonAfter(l, 'FLIP_SUMMARY') : null;
}
function p1Lines(out) { return out.split(/\r?\n/).filter((l) => l.indexOf('P1 ') === 0); }

function fileInfo(rel) {
  const f = path.join(ROOT, rel || '');
  if (!fs.existsSync(f)) return { path: rel, exists: false };
  const st = fs.statSync(f);
  return { path: rel, exists: true, bytes: st.size, mtime: st.mtime.toISOString(), mtimeMs: st.mtimeMs };
}

(async () => {
  fs.mkdirSync(LATEST, { recursive: true });
  const startedAt = new Date().toISOString();
  const lock = await acquireLock();
  console.log('[LOCK] 已获得 out/.browser.lock（等待 ' + lock.waitedMs / 1000 + 's）');
  const result = { startedAt, normalNine: null, shots: null, control: null, verify: null, problems: [] };
  try {
    /* 1) 9 视口正常断言（不截图） */
    if (!SKIP_NINE) {
      console.log('[1/4] 9 视口 × 3 场景正常断言 …');
      const r = runLayout(['--scene=flip', '--no-shot']);
      const rows = collectContrast(r.out);
      result.normalNine = { code: r.code, ms: r.ms, contrast: rows, summary: summaryOf(r.out), p1: p1Lines(r.out), states: lines(r.out, 'FLIP_STATE').map((l) => jsonAfter(l, 'FLIP_STATE')).filter(Boolean) };
      console.log('      9 视口对比度行数=' + rows.length + '  P1=' + result.normalNine.p1.length + '  exit=' + r.code);
      if (r.code !== 0) result.problems.push('9 视口正常断言失败（exit=' + r.code + '）：' + result.normalNine.p1.slice(0, 10).join(' || '));
      const uniq = {};
      rows.forEach((r) => { uniq[r.viewport + '/' + r.state] = 1; });
      if (Object.keys(uniq).length !== 27) result.problems.push('9 视口对比度应覆盖 27 个「视口×场景」组合，实际 ' + Object.keys(uniq).length);
      if (rows.length < 27) result.problems.push('9 视口对比度行数异常（应 ≥27，含主/副将角色行），实际 ' + rows.length);
      rows.filter((x) => x.p10 < 4.5).forEach((x) => result.problems.push('正常组对比度不足 ' + x.viewport + ' ' + x.state + ' ' + x.role + ' 核心p10=' + x.p10));
      rows.filter((x) => x.corePixels < 8).forEach((x) => result.problems.push('正常组核心字形像素不足 ' + x.viewport + ' ' + x.state + ' ' + x.role + ' corePixels=' + x.corePixels));
    }

    /* 1b) 复核12 E4 对照组：故意把两个座位放成曹仁，flip 重名断言必须报错 */
    console.log('[1b/4] E4 重名对照组 --e4-control（故意两个曹仁）…');
    const e4 = runLayout(['--scene=flip', '--viewport=792x323', '--no-shot', '--e4-control']);
    const e4Dir = path.join(ROOT, 'out', 'tmp', 'r12_e4');
    fs.mkdirSync(e4Dir, { recursive: true });
    const e4File = path.join(e4Dir, 'duplicate_control.txt');
    const e4Lines = e4.out.split(/\r?\n/);
    const e4Markers = e4Lines.filter((l) => l.indexOf('E4_DUPLICATE_CONTROL') === 0);
    const e4DupP1 = e4Lines.filter((l) => l.indexOf('P1 ') === 0 && l.indexOf('全场武将名重复') >= 0);
    const e4Caught = e4Markers.some((l) => l.indexOf('CAUGHT') >= 0) && e4DupP1.length > 0;
    fs.writeFileSync(e4File, [
      '# 复核12 E4 对照组：故意放两个曹仁，layout_check flip 重名断言必须报错',
      '# 命令：node tools/layout_check.js --scene=flip --viewport=792x323 --no-shot --e4-control',
      '# 时间：' + new Date().toISOString(),
      '# exit=' + e4.code,
      '# 结论：' + (e4Caught ? 'CAUGHT（断言生效）' : 'MISSED（断言未生效）'),
      '',
      e4.out,
    ].join('\n'));
    result.e4 = { code: e4.code, caught: e4Caught, p1: e4DupP1, marker: e4Markers, file: path.relative(ROOT, e4File) };
    console.log('      E4 对照组 exit=' + e4.code + ' 命中=' + e4Caught + ' 重名P1=' + e4DupP1.length + ' → ' + path.relative(ROOT, e4File));
    if (!e4Caught) result.problems.push('E4 对照组（故意两个曹仁）没有被重名断言拦下');
    if (e4.code !== 1) result.problems.push('E4 对照组应 exit=1（重名 P1），实际 ' + e4.code);

    /* 2) 4 视口重拍 12 张正常证据图 */
    if (!SKIP_SHOTS) {
      console.log('[2/4] 4 视口 × 3 场景重拍 r6_flip_* …');
      const attempt = [];
      for (const vp of SHOT_VPS) {
        let r = runLayout(['--scene=flip', '--viewport=' + vp]);
        let shotLines = lines(r.out, 'FLIP_SHOT');
        // 截图要求「空闲」；偶发技能横幅/阶段大字退场慢，重试一次（不复制旧图，重新跑）
        if (shotLines.length < 3) {
          console.log('      ' + vp + ' 只出 ' + shotLines.length + '/3 张，重试一次');
          r = runLayout(['--scene=flip', '--viewport=' + vp]);
          shotLines = lines(r.out, 'FLIP_SHOT');
        }
        const p1 = p1Lines(r.out);
        attempt.push({ viewport: vp, code: r.code, ms: r.ms, shots: shotLines, p1: p1, contrast: collectContrast(r.out), summary: summaryOf(r.out) });
        console.log('      ' + vp + ' 截图=' + shotLines.length + '/3 P1=' + p1.length + ' exit=' + r.code);
        if (shotLines.length !== 3) result.problems.push(vp + ' 正常截图只出 ' + shotLines.length + '/3 张');
        if (p1.length) result.problems.push(vp + ' 正常截图 run 报 P1：' + p1.slice(0, 4).join(' || '));
      }
      const files = [];
      SHOT_VPS.forEach((vp) => STATES.forEach((s) => files.push(fileInfo('out/ui/latest/r6_flip_' + s + '_' + vp + '.jpg'))));
      result.shots = { runs: attempt, files: files };
      const runStartMs = new Date(startedAt).getTime();
      files.filter((f) => !f.exists).forEach((f) => result.problems.push('缺少正常证据图 ' + f.path));
      // 证据图必须是本次运行写出的新文件（防止拿旧轮次/被覆盖的图当证据）
      files.filter((f) => f.exists && f.mtimeMs < runStartMs - 2000).forEach((f) => result.problems.push('正常证据图不是本次运行产出（旧图）：' + f.path + ' ' + f.mtime));
    }

    /* 3) 对照组：792×323 三场景（--v5-control），必须报 P1 且只能写 r10_u2_control_* */
    console.log('[3/4] 792×323 对照组 --v5-control …');
    const ctl = runLayout(['--scene=flip', '--viewport=792x323', '--v5-control']);
    const ctlRows = collectContrast(ctl.out);
    const ctlP1 = p1Lines(ctl.out);
    const ctlShots = lines(ctl.out, 'FLIP_SHOT');
    result.control = { code: ctl.code, ms: ctl.ms, contrast: ctlRows, p1: ctlP1, shots: ctlShots, summary: summaryOf(ctl.out), states: lines(ctl.out, 'FLIP_STATE').map((l) => jsonAfter(l, 'FLIP_STATE')).filter(Boolean) };
    // 复核11 Q4：4 张 4 倍放大图各自的 expect（单将/双将、改前/改后分开写，数字用本次实测 p10）。
    // 注意：--skip-nine 时没有正常组实测，写「未测得」，重拍请跑全量。
    const pickP10 = (rows, state, role) => {
      const r = (rows || []).find((x) => x.viewport === '792x323' && x.state === state && x.role === role);
      return r && typeof r.p10 === 'number' ? r.p10 : null;
    };
    const p10txt = (v) => (v == null ? '未测得' : v.toFixed(3));
    const nineRows = (result.normalNine && result.normalNine.contrast) || [];
    const afterSeat = pickP10(nineRows, 'seat', 'main');
    const afterDualMain = pickP10(nineRows, 'dual', 'main');
    const afterDualSub = pickP10(nineRows, 'dual', 'sub');
    const beforeSeat = pickP10(ctlRows, 'seat', 'main');
    const beforeDualMain = pickP10(ctlRows, 'dual', 'main');
    const beforeDualSub = pickP10(ctlRows, 'dual', 'sub');
    // 复核12 E4：双将夹具改成固定曹仁/马超（全场不重名），expect 用实测到的武将名，不写死。
    const setupOf = (states, vp, state) => {
      const row = (states || []).find((x) => x && x.vp === vp && x.state === state);
      return (row && row.setup) || null;
    };
    const dualSetup = setupOf(result.normalNine && result.normalNine.states, '792x323', 'dual') || setupOf(result.control && result.control.states, '792x323', 'dual') || {};
    const dualMain = dualSetup.general || '曹仁';
    const dualSub = dualSetup.second || '马超';
    const dualLabel = dualMain + ' / ' + dualSub;
    result.fixture = { dualMain: dualMain, dualSub: dualSub, table: dualSetup.table || [] };
    result.expects = {
      'r10_u2_after_seat_792x323_4x.png': '792 单将翻面名字条 4 倍放大（裁切 200×104）：深色底上亮字「' + ((setupOf(result.normalNine && result.normalNine.states, '792x323', 'seat') || {}).general || '曹仁') + '」清晰可读，实测对比度 ' + p10txt(afterSeat) + ':1（只写单将）',
      'r10_u2_after_dual_792x323_4x.png': '792 双将翻面名字条 4 倍放大（裁切 272×104）：深色底上「' + dualLabel + '」，主将白字、副将蓝字，实测 ' + p10txt(afterDualMain) + ' / ' + p10txt(afterDualSub) + ':1（只写双将两组）',
      'r10_u2_before_seat_792x323_4x.png': '对照组 792 单将翻面名字条 4 倍放大：撤掉深色底后浅字压浅底，「' + ((setupOf(result.control && result.control.states, '792x323', 'seat') || {}).general || '曹仁') + '」可读性差，实测 ' + p10txt(beforeSeat) + ':1（只写单将）',
      'r10_u2_before_dual_792x323_4x.png': '对照组 792 双将翻面名字条 4 倍放大：浅字压浅底，「' + dualLabel + '」可读性差，实测 ' + p10txt(beforeDualMain) + ' / ' + p10txt(beforeDualSub) + ':1（只写双将）',
      // 复核12 E2：三张 --v5-control 的对照组帧按各自画面写；self 处牌背本身是深色底，不夹带「浅字压浅底」。
      'r10_u2_control_seat_792x323.jpg': 'U2 对照组 792×323 单将翻面名字条：撤掉深色底后浅字压浅底，「' + ((setupOf(result.control && result.control.states, '792x323', 'seat') || {}).general || '曹仁') + '」可读性差',
      'r10_u2_control_dual_792x323.jpg': 'U2 对照组 792×323 双将翻面名字条：撤掉深色底后浅字压浅底，「' + dualLabel + '」可读性差',
      'r10_u2_control_self_792x323.jpg': 'U2 对照组 792×323 自己区翻面名字条：牌背本身是深色底，撤掉深色条后名字仍可读',
    };

    const contrastP1 = ctlP1.filter((l) => l.indexOf('翻面名字对比度不足') >= 0);
    console.log('      对照组 exit=' + ctl.code + ' 对比度 P1=' + contrastP1.length + ' 截图=' + ctlShots.length);
    if (ctl.code !== 1) result.problems.push('对照组应报错 exit=1，实际 ' + ctl.code);
    if (contrastP1.length < 2) result.problems.push('对照组 792 对比度 P1 少于 2 条（seat+dual 至少各 1）：' + contrastP1.join(' || '));
    ctlShots.forEach((l) => { if (l.indexOf('r10_u2_control_') < 0) result.problems.push('对照组写了非 r10_u2_control_ 文件名：' + l); });
    const runStartMs2 = new Date(startedAt).getTime();
    ['dual', 'seat'].forEach((s) => {
      const ctlFile = fileInfo('out/ui/latest/r10_u2_control_' + s + '_792x323.jpg');
      const before = fileInfo('out/ui/latest/r10_u2_before_' + s + '_792x323_4x.png');
      const after = fileInfo('out/ui/latest/r10_u2_after_' + s + '_792x323_4x.png');
      if (!ctlFile.exists) result.problems.push('缺少对照帧 ' + ctlFile.path);
      if (!before.exists) result.problems.push('缺少改前 4 倍放大图 ' + before.path);
      if (!after.exists) result.problems.push('缺少改后 4 倍放大图 ' + after.path);
      [ctlFile, before, after].forEach((f) => {
        if (f.exists && f.mtimeMs < runStartMs2 - 2000) result.problems.push('U2 对照/放大图不是本次运行产出（旧图）：' + f.path + ' ' + f.mtime);
      });
    });

    /* 4) 证据图哈希校验：12 张 r6_flip_* 必须仍是正常 run 写的文件 */
    console.log('[4/4] --verify-flip-shots 复核 12 张正常证据图未被覆盖 …');
    const ver = runLayout(['--scene=flip', '--verify-flip-shots']);
    const rows = lines(ver.out, 'FLIP_SHOT_VERIFY').map((l) => jsonAfter(l, 'FLIP_SHOT_VERIFY')).filter(Boolean);
    const vsum = jsonAfter(lines(ver.out, 'FLIP_SHOT_VERIFY_SUMMARY')[0] || '', 'FLIP_SHOT_VERIFY_SUMMARY');
    result.verify = { code: ver.code, rows: rows, summary: vsum, intact: lines(ver.out, 'FLIP_SHOTS_INTACT').length > 0 };
    console.log('      校验 exit=' + ver.code + ' OK=' + (vsum && vsum.ok) + '/' + (vsum && vsum.rows) + ' intact=' + result.verify.intact);
    if (ver.code !== 0 || !result.verify.intact) result.problems.push('证据图校验失败：' + rows.filter((r) => r.status !== 'OK').map((r) => r.name + '=' + r.status).join(', '));

    /* 汇总 */
    const outFile = path.join(LATEST, 'r10_u2_summary.json');
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2));

    const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - String(s).length));
    console.log('\n===== U2 结果 =====');
    if (result.normalNine) {
      console.log('9 视口（正常）：');
      console.log(pad('视口', 11) + pad('场景', 7) + pad('角色', 5) + pad('字形px', 7) + pad('核心px', 7) + pad('αmin', 7) + pad('核心p10', 8) + '渲染p10');
      result.normalNine.contrast.forEach((c) => console.log(pad(c.viewport, 11) + pad(c.state, 7) + pad(c.role, 5) + pad(c.glyphPixels, 7) + pad(c.corePixels, 7) + pad(c.alphaMin, 7) + pad(c.p10, 8) + c.p10Rendered));
    }
    if (result.control) {
      console.log('\n对照组 792×323（--v5-control，撤掉深色底）：');
      result.control.contrast.forEach((c) => console.log(pad(c.viewport, 11) + pad(c.state, 7) + pad(c.role, 5) + pad(c.glyphPixels, 7) + pad(c.corePixels, 7) + pad(c.alphaMin, 7) + pad(c.p10, 8) + c.p10Rendered));
      result.control.p1.forEach((l) => console.log('  ' + l));
    }
    if (result.shots) {
      console.log('\n12 张正常证据图：');
      result.shots.files.forEach((f) => console.log('  ' + (f.exists ? 'OK  ' : 'MISS') + ' ' + f.path + (f.exists ? '  ' + f.bytes + 'B  ' + f.mtime : '')));
    }
    console.log('\n4 张 4 倍放大（改前/改后）：');
    ['dual', 'seat'].forEach((s) => {
      ['before', 'after'].forEach((k) => {
        const f = fileInfo('out/ui/latest/r10_u2_' + k + '_' + s + '_792x323_4x.png');
        console.log('  ' + (f.exists ? 'OK  ' : 'MISS') + ' ' + f.path + (f.exists ? '  ' + f.bytes + 'B' : ''));
      });
    });
    console.log('\nE4 夹具：双将 = ' + dualLabel + '；全场 = ' + (result.fixture.table || []).map((t) => '座位' + (t.seat + 1) + ' ' + t.main + (t.sub ? '/' + t.sub : '') + '（' + t.kingdom + '）').join('、'));
    console.log('\nEXPECTS ' + JSON.stringify(result.expects, null, 2));
    console.log('\nSUMMARY', JSON.stringify({ problems: result.problems.length, ok: result.problems.length === 0, e4_control: result.e4 && result.e4.caught }));
    if (result.problems.length) {
      console.log('\n问题：');
      result.problems.forEach((p) => console.log('  - ' + p));
      console.log('REPORT', path.relative(ROOT, outFile));
      process.exitCode = 1;
    } else {
      console.log('U2_ALL_PASS');
      console.log('REPORT', path.relative(ROOT, outFile));
    }
  } finally {
    releaseLock();
    console.log('[LOCK] 已释放 out/.browser.lock');
  }
})().catch((e) => { console.error('U2 失败：', e && e.stack || e); releaseLock(); process.exit(1); });
