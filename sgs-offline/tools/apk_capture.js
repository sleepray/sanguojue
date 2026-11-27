#!/usr/bin/env node
/* APK 截图证据公共模块（V1 / 复核3）。
 *
 * 规则（CLAUDE.md「APK 截图规则」）：
 *   - 证据帧一律 `adb exec-out screencap -p`（设备真实画面）；
 *     CDP 只用于驱动和断言，不用 Page.captureScreenshot 的 fromSurface:true，
 *     Android WebView 下它会把动作按钮这一层画错（U9 根因）。
 *   - 截图时的 DOM 状态必须和断言时一致：不允许断言后再改类名/加 reduce-motion。
 *   - 断言测到的按钮矩形要在截图像素上复验：中心及边内采样必须是按钮底色
 *     （确认=金色，结束出牌=暗红底+红框），否则 FAIL。
 *   - 另存 `<name>_rects.png`：把断言矩形画在截图副本上。
 *
 * 依赖：adb、python3+Pillow（tools/png_probe.py）。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ADB = process.env.ADB || path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb');
const PY = process.env.PYTHON || 'python3';
const PNG_PROBE = path.join(__dirname, 'png_probe.py');

function adbBin() {
  return execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 80 * 1024 * 1024 });
}

/* 设备真实画面；返回 Buffer。 */
function screencap() {
  return adbBin();
}

/* 设备真实画面；写入 file 并返回 { file, bytes, w, h }。 */
function screencapTo(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = adbBin();
  const { w, h } = pngSizeOf(buf);
  if (!w || !h) throw new Error('screencap 不是有效 PNG：' + file);
  fs.writeFileSync(file, buf);
  return { file: file, bytes: buf.length, w: w, h: h };
}

/* 解析 PNG IHDR，不依赖第三方库。 */
function pngSizeOf(buf) {
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return { w: 0, h: 0 };
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

function pngSize(file) {
  return pngSizeOf(fs.readFileSync(file));
}

function py(args) {
  const out = execFileSync(PY, [PNG_PROBE].concat(args), { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(out.trim());
}

/* points: [[x,y], ...]（物理像素）；box：N×N 均值。 */
function samplePixels(file, points, box) {
  const args = ['sample', file].concat(points.map((p) => Math.round(p[0]) + ',' + Math.round(p[1])));
  if (box && box > 1) args.push('--box=' + (box % 2 ? box : box + 1));
  return py(args);
}

/* rects: [{l,t,r,b,label,ok,line}]，物理像素。 */
function drawRects(file, outFile, rects) {
  const spec = path.join(os.tmpdir(), 'apk_rects_' + process.pid + '_' + Date.now() + '.json');
  fs.writeFileSync(spec, JSON.stringify(rects, null, 1));
  try {
    return py(['rects', file, outFile, spec]);
  } finally {
    try { fs.unlinkSync(spec); } catch (e) {}
  }
}

/* ---------- 颜色分类 ---------- */
/* 金色主按钮：渐变 #f2dda6 → #d8b36a → #b98f45，允许渐变/阴影/抗锯齿偏差。 */
function isGold(rgb) {
  const [r, g, b] = rgb;
  return r >= 165 && g >= 120 && b >= 45 && r - b >= 45 && g - b >= 20 && r >= g - 6;
}
/* 结束出牌 / 取消：rgba(28,12,10,.9) 深红底（叠在牌桌深色上）。 */
function isDarkRed(rgb) {
  const [r, g, b] = rgb;
  return r >= 14 && r <= 105 && g <= 58 && b <= 52 && r - g >= 4 && r - b >= 4 && max3(rgb) < 130;
}
/* 普通按钮（取消/不响应/不下牌）：手机档 rgba(8,11,13,.88) 深色底。 */
function isDarkNeutral(rgb) {
  const [r, g, b] = rgb;
  return max3(rgb) <= 70 && (max3(rgb) - Math.min(r, g, b)) <= 22 && r <= g + 8 && r <= b + 8;
}
/* 红框 rgba(178,58,50,.7) 叠底色后的红边。 */
function isRedBorder(rgb) {
  const [r, g, b] = rgb;
  return r >= 70 && r <= 230 && g <= 110 && b <= 105 && r - g >= 35 && r - b >= 35;
}
function max3(rgb) { return Math.max(rgb[0], rgb[1], rgb[2]); }

/* 采样点：按钮内部避开居中文字；danger 用四角内缩（文字几乎占满宽度）。 */
function probePoints(kind, rect, dpr) {
  const { l, t, r, b } = rect;
  const w = r - l, h = b - t;
  const inset = Math.min(8, Math.max(5, Math.round(6 * dpr / dpr)));
  const pts = [];
  if (kind === 'danger' || kind === 'plain') {
    pts.push([l + inset, t + inset]);
    pts.push([r - inset, t + inset]);
    pts.push([l + inset, b - inset]);
    pts.push([r - inset, b - inset]);
    pts.push([(l + r) / 2, t + h * 0.2]);
    pts.push([(l + r) / 2, b - h * 0.2]);
  } else {
    pts.push([(l + r) / 2, (t + b) / 2]);
    pts.push([l + w * 0.18, (t + b) / 2]);
    pts.push([r - w * 0.18, (t + b) / 2]);
    pts.push([(l + r) / 2, t + h * 0.2]);
    pts.push([(l + r) / 2, b - h * 0.2]);
  }
  return pts;
}

/* 单个按钮像素校验。
 * btn: { label, kind:'primary'|'danger', rect:{l,t,r,b} }  rect 为 CSS 像素。
 * 返回 { label, kind, ok, center, samples:[{x,y,rgb,ok}], border:[...], reason }。
 */
function checkButtonPixels(file, dpr, btn) {
  const rect = btn.rect;
  const phys = (p) => [p[0] * dpr, p[1] * dpr];
  const sampleBox = Math.max(1, Math.round(dpr));
  const pts = probePoints(btn.kind, rect, dpr).map(phys);
  const colors = samplePixels(file, pts, sampleBox);
  const matcher = btn.kind === 'primary' ? isGold : (btn.kind === 'danger' ? isDarkRed : isDarkNeutral);
  const samples = pts.map((p, i) => ({ x: Math.round(p[0]), y: Math.round(p[1]), rgb: colors[i], ok: matcher(colors[i]) }));
  const hit = samples.filter((s) => s.ok).length;
  const need = btn.kind === 'primary' ? 3 : 4;
  const center = samples[0].rgb;
  const border = [];
  if (btn.kind === 'danger') {
    // 上边框中心附近取 3 行，任一命中红框即可（1px 边框 + 抗锯齿）。
    const cx = ((rect.l + rect.r) / 2) * dpr;
    const rows = [];
    for (let dy = -1; dy <= 1; dy++) rows.push([cx, (rect.t * dpr) + dy]);
    const bcolors = samplePixels(file, rows, 1);
    rows.forEach((p, i) => border.push({ x: Math.round(p[0]), y: Math.round(p[1]), rgb: bcolors[i], ok: isRedBorder(bcolors[i]) }));
  }
  const borderOK = btn.kind === 'danger' ? border.some((x) => x.ok) : true;
  const ok = hit >= need && borderOK;
  let reason = '';
  if (!ok) {
    reason = btn.kind + ' 像素校验失败：底色命中 ' + hit + '/' + samples.length + '（需 ≥' + need + '）' +
      (btn.kind === 'danger' ? '，红框=' + (borderOK ? '命中' : '未命中') : '') +
      '，中心=' + JSON.stringify(center);
  }
  return { label: btn.label, kind: btn.kind, ok: ok, dpr: dpr, rectCss: rect, center: center, hit: hit, samples: samples, border: border, reason: reason };
}

/* 一次校验多个按钮 + 生成叠框图。返回 { ok, results, rectsFile }。 */
function validateButtons(pngFile, outRectsFile, dpr, buttons, opts) {
  opts = opts || {};
  const results = buttons.map((b) => Object.assign(checkButtonPixels(pngFile, dpr, b), { label: b.label }));
  const rects = buttons.map((b, i) => {
    const res = results[i];
    const p = (v) => Math.round(v * dpr);
    return {
      l: p(b.rect.l), t: p(b.rect.t), r: p(b.rect.r), b: p(b.rect.b),
      label: (b.label || b.kind).replace(/[^\x20-\x7e]/g, '') || b.kind,
      ok: res.ok,
      line: Math.max(2, Math.round(dpr)),
    };
  });
  drawRects(pngFile, outRectsFile, rects);
  return { ok: results.every((r) => r.ok), results: results, rectsFile: outRectsFile, rects: rects };
}


/* 可见动作按钮的 DOM 探测表达式（CSS 像素）；各 APK 脚本用自身 ev 求值后交给 validateButtons。 */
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

/* 通用：截图文件已落盘后，校验当前可见且未被遮挡的动作按钮。
 * ev 为 CDP 求值函数；返回 { ok, skipped, results, rectsFile }。 */
async function validateVisibleButtons(ev, pngFile, opts) {
  opts = opts || {};
  const bm = await ev(BTN_PROBE);
  const list = (bm.btns || []).filter((b) => b.hitSelf && b.rect.h >= (opts.minH || 24));
  if (!list.length) return { ok: true, skipped: true, results: [], rectsFile: null, buttons: [] };
  const rectsFile = pngFile.replace(/\.png$/, '_rects.png');
  const dv = validateButtons(pngFile, rectsFile, bm.dpr || 1, list.map((b) => ({ label: b.text, kind: b.kind, rect: b.rect })));
  return Object.assign(dv, { skipped: false, dpr: bm.dpr || 1, buttons: list });
}

module.exports = {
  ADB,
  adb: ADB,
  screencap,
  screencapTo,
  pngSizeOf,
  pngSize,
  samplePixels,
  drawRects,
  checkButtonPixels,
  validateButtons,
  isGold,
  isDarkRed,
  isDarkNeutral,
  isRedBorder,
  BTN_PROBE,
  validateVisibleButtons,
};
