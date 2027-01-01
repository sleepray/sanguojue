#!/usr/bin/env node
/*
 * 1.0.7 子 agent A：移动端/平板 UI 布局检查
 * 用法：
 *   node tools/layout_check.js                     # 10 视口全量（会滚动 latest/prev）
 *   node tools/layout_check.js --viewport=792x323 --scene=play5,target
 *   node tools/layout_check.js --viewport=323x792 --scene=all --no-shot
 *   node tools/layout_check.js --scene=judge       # 只跑判定浮层，遍历全部 10 个视口
 *   node tools/layout_check.js --scene=menu        # 主菜单 全部视口 × 6 模式可达性 + b8j/9b 截图
 *   node tools/layout_check.js --scene=menu --viewport=998x448 --no-shot
 *   node tools/layout_check.js --scene=realtarget --mode=5p --viewport=792x323 --no-shot
 *     # 复核9 V1：目标线必须是单段直线（M x y L x y），箭头尖距目标外沿 6px±1；
 *     # --curve-control 把 picked 线强制画成二次贝塞尔（对照组，必须报 P1「不是单段直线」）。
 *   node tools/layout_check.js --scene=transient --mode=3v3 --viewport=792x323 --transient-control
 *     # 复核9 V1 对照组：瞬时线端点抬进顶栏文字中心（必须报 P1「AI 瞬时指示线压顶栏文字」）。
 *   node tools/layout_check.js --scene=seatmax_rail --mode=8p --viewport=792x323 --v2-control --no-shot
 *     # 复核9 V2 对照组：全部座位满 4 件装备，eq-right 栏回旧位置
 *     #（792 必须报 P1「座位外挂装备栏超出牌桌 / 压玩家区」）。
 *   node tools/layout_check.js --scene=judge --viewport=792x323 --v4-control --no-shot
 *     # 复核9 V4 对照组：判定标签回 left:6/bottom:6（必须报 P1「判定标签压牌名文字」）。
 *   node tools/layout_check.js --scene=flip --viewport=792x323 --v5-control --no-shot
 *   node tools/layout_check.js --scene=play15 --viewport=792x323 --cover-control --no-shot   # 对照组：盖住手牌露出的左端，必须报「遮挡」
 *     # 复核9 V5 对照组：去掉翻面名字条深色底（792 对比度必须 <4.5:1，报 P1）。
 *   node tools/layout_check.js --scene=wugu_tray            # 9 视口 × 五谷亮出/选牌中/询问无懈，G2 托盘断言
 *   node tools/layout_check.js --scene=wugu_tray --viewport=792x323 --no-shot
 *   node tools/layout_check.js --scene=wugu_tray --g2-control       # 对照组：注入旧 CSS 位置，792 必须 P1
 *   node tools/layout_check.js --scene=wugu_tray --g2-control=top   # 对照组：注入旧 top 百分比（792=46%）
 *   node tools/layout_check.js --scene=wugu_tray --wugu-control=toprow --viewport=720x619 --no-shot
 *     # 1.1.2 A3 对照组：按旧「只算顶排」上界重摆托盘，720×619 侧座身份珠必须重新交叠（P1）
 *   node tools/layout_check.js --scene=wugu_tray --reveal-control=below --viewport=1600x900 --no-shot
 *     # 1.1.2 A2 对照组：强制 reveal 紧贴托盘正下方，1600×900 必须与 #human-panel 相交（P1）
 * 说明：puppeteer-core 启动本机 Chrome，不下载 Chromium；只读页面，不修改业务源码。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'out', 'ui');
const TMP_OUT = path.join(ROOT, 'out', 'tmp');
const LATEST = path.join(OUT, 'latest');
const PREV = path.join(OUT, 'prev');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.QA_BASE || 'http://127.0.0.1:8899/';
const PROFILE = path.join(ROOT, 'out', '.chrome-profile');
const WHITE = path.join(__dirname, 'layout_whitelist.json');

const VIEWPORTS = [
  { id: '792x323', width: 792, height: 323 },
  // 1440×3200 挖孔屏（小米 15 Ultra 一类）：摄像头分别在左、右侧，由 CUTS 模拟安全区；宽度差 1 只为区分两档
  { id: '914x411', width: 914, height: 411 },
  { id: '913x411', width: 913, height: 411 },
  { id: '915x412', width: 915, height: 412 },
  { id: '997x448', width: 997, height: 448 },
  { id: '1067x480', width: 1067, height: 480 },
  { id: '1280x576', width: 1280, height: 576 },
  { id: '1600x720', width: 1600, height: 720 },
  { id: '720x619', width: 720, height: 619 },
  { id: '1280x800', width: 1280, height: 800 },
  { id: '1376x1032', width: 1376, height: 1032 },
];
const CUTS = { '914x411': [49, 0], '913x411': [0, 49] };
// 挖孔档：按视口给页面写入 css/cutout.css 用的 --cut-l / --cut-r
function installCuts(page) {
  return page.evaluateOnNewDocument((cuts) => {
    const set = () => {
      const c = cuts[innerWidth + 'x' + innerHeight] || null, st = document.documentElement.style;
      ['--cut-l', '--cut-r'].forEach((k, i) => { if (c) st.setProperty(k, c[i] + 'px'); else st.removeProperty(k); });
    };
    document.addEventListener('DOMContentLoaded', set);
    window.addEventListener('resize', set, true);
  }, CUTS);
}
const OLD_MOBILE_IDS = ['792x323', '914x411', '913x411', '915x412', '997x448', '720x619'];
const HIGH_RES_IDS = ['1067x480', '1280x576', '1600x720'];
const MOBILE_LANDSCAPE = OLD_MOBILE_IDS.concat(HIGH_RES_IDS);
const FULL_MODES = ['8p', '3v3'];
const MINI_MODES = ['1v1', '5p', '2v2'];
const FULL_SCENES = ['play1', 'play5', 'play10', 'play15', 'target', 'response', 'discard', 'wugu', 'rescue', 'pindian', 'hidden', 'judge', 'intro', 'skilldesc', 'log', 'settings', 'pause', 'dying', 'liftbar', 'dual', 'skill4', 'skills', 'dead', 'realtarget', 'judges', 'maxhp', 'hpwrap'];
const MINI_SCENES = ['play5', 'target', 'dual', 'skill4', 'dead']; // realtarget/judges/maxhp 只适用于 5p/8p 身份局
const SELECTOR_TEXT = '.seat-name,.seat-role,.seat-hand,.seat-hp,.seat-distance,.tb-item,.tb-btn,.bar-title,.bar-sub,.skill-btn,.equip-slot,.gc-name,.gc-skill,.gc-skill-descs,.gc-pack,.modal-title,.modal-reason,.modal-body,.modal-foot,.option-btn,.rp-name,.rp-info,.rp-role,.result-title,.result-sub,.log-line,.wugu-card,.judge-card,.judge-meta,.pindian-card,.rescue-banner,.hand-reveal,#skill-banner,.select-title,.select-meta,.menu-label';
const SELECTOR_INTERACTIVE = 'button,.btn,.tb-btn,.skill-btn,.equip-slot,.hand-card,.seat,.gc-skill,.role-mark-btn';
const SELECTOR_KEY = '.seat,.hand-card,.hand,.hand-wrap,.action-bar,.topbar,.tb-right,.human,.human-left,.human-mid,.human-right,.modal,.modal-foot,.modal-body,.wugu-tray.is-on,.judge-overlay.is-on,.pindian-overlay.is-on,.rescue-banner.is-on,.hand-reveal.is-on,.settings-panel.is-open,.log-panel.is-open,.general-info-modal,.resume-overlay,.result-wrap,.result-player';
const OVERLAY_SEL = '.reveal-box,.judge-overlay,.pindian-overlay,.rescue-banner,.hand-reveal,.wugu-tray,.chain-layer,.flow-layer,.fx-layer,#resume-overlay';

function args() {
  const out = {};
  process.argv.slice(2).forEach(a => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (!m) return;
    out[m[1]] = m[2] == null ? true : m[2];
  });
  return out;
}
const A = args();
const full = !A.viewport && !A.scene && !A['before-shots'] && !A['after-shots'];
const ONLY_MODE = A.mode && ['8p','3v3','1v1','5p','2v2'].indexOf(String(A.mode)) >= 0 ? String(A.mode) : null;
// V5：特殊场景默认人类主公（历史基线）；--role=nonlord 改为人类非主公，用于「主公/非主公各一遍」。
const ROLE_REQ = A.role === 'nonlord' ? 'nonlord' : (A.role === 'any' ? 'any' : 'lord');
const onlyVp = A.viewport ? VIEWPORTS.filter(v => v.id === A.viewport || String(v.width) === A.viewport) : VIEWPORTS;
const onlyScene = A.scene && A.scene !== 'all' ? String(A.scene).split(',') : null;

/* 10.2 主菜单矩阵：792×323～1067×480 短横屏，六种模式。
   998×448 是 APK 实测 CSS 视口，正好踩在 (orientation:landscape) and (min-width:998px)
   断点上，与 997×448 规则不同，必须单独覆盖。 */
const MENU_MODES = ['5p', '8p', '1v1', '2v2', '3v3', 'ddz'];
const MENU_VPS = [
  { id: '792x323', width: 792, height: 323 },
  { id: '914x411', width: 914, height: 411 },
  { id: '913x411', width: 913, height: 411 },
  { id: '915x412', width: 915, height: 412 },
  { id: '997x448', width: 997, height: 448 },
  { id: '998x448', width: 998, height: 448 },
  { id: '1067x480', width: 1067, height: 480 },
  { id: '1280x576', width: 1280, height: 576 },
  { id: '1600x720', width: 1600, height: 720 },
  { id: '720x619', width: 720, height: 619 },
  { id: '1280x800', width: 1280, height: 800 },
  { id: '1376x1032', width: 1376, height: 1032 },
];

function ensureDirs() {
  fs.mkdirSync(OUT, { recursive: true });
  if (full && !A['no-rotate']) {
    if (fs.existsSync(LATEST)) {
      if (fs.existsSync(PREV)) fs.rmSync(PREV, { recursive: true, force: true });
      fs.renameSync(LATEST, PREV);
    }
    fs.mkdirSync(LATEST, { recursive: true });
  } else {
    fs.mkdirSync(LATEST, { recursive: true });
  }
  try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* Chrome may still hold profile */ }
}
function readWhitelist() {
  try { return JSON.parse(fs.readFileSync(WHITE, 'utf8')); } catch (e) { return []; }
}
/* ---------- 复核9 V2/V4/V5 对照组：把「撤掉修复」的覆盖写成 CSS，在每个新文档里注入 ----------
 * 只影响检测进程，不写业务源码；覆盖内容与 tools/finish_review9_v4.js / v5.js 头注释一致。
 *   --v2-control：792 档 eq-right 外挂栏回 left:calc(100% + 2px)/top:10px（会被身份珠下推、越桌底）
 *   --v4-control：判定标签回 left:6/bottom:6（重新压住底部居中的牌名文字）
 *   --v5-control：去掉翻面名字条的深色底/描边/阴影，文字回浅色（对比度必须 <4.5:1）
 */
function controlCss() {
  const css = [];
  if (A['v2-control']) {
    css.push('#screen-game #seats .seat.eq-right .seat-equip-list{left:calc(100% + 2px)!important;top:10px!important}');
  }
  if (A['v4-control']) {
    css.push('#screen-game .judge-stamp{top:auto!important;bottom:6px!important;left:6px!important}');
  }
  if (A['v5-control']) {
    css.push('#screen-game .seat.is-flipped .seat-name,#screen-game .seat.is-flipped .seat-name *,#screen-game #me-portrait.is-flipped .pf-name,#screen-game #me-portrait.is-flipped .pf-name *{background:transparent!important;box-shadow:none!important;color:#f4ecd8!important;text-shadow:0 2px 5px #000!important}');
  }
  return css.join('\n');
}
async function installControls(page) {
  const css = controlCss();
  if (!css) return;
  await page.evaluateOnNewDocument((cssText) => {
    const add = () => {
      if (document.getElementById('__layout_control_css__')) return;
      const st = document.createElement('style');
      st.id = '__layout_control_css__';
      st.textContent = cssText;
      (document.head || document.documentElement).appendChild(st);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add);
    else add();
  }, css);
}

/* ---------- 复核10 U2：翻面证据图命名 + 防覆盖校验 ----------
 * 复核9 根因：controlCss() 在 --v5-control 时注入对照样式（见本文件 controlCss），
 * 而翻面截图统一写 r6_flip_<state>_<vp>.jpg（不留 mode 区分），最后一次对照组把 12 张
 * 正常证据图整体覆盖成「浅字压浅底」。修复：
 *   - 正常 run 永远写 r6_flip_*，对照组永远写 r10_u2_control_*（互不覆盖）；
 *   - 写前查清单记录的模式不一致就拒绝写并报 P1；
 *   - 写后把 sha256 钉进 r6_flip_shots.json，复核哈希不一致即判定证据图被覆盖。
 */
const FLIP_SHOT_MANIFEST = path.join(LATEST, 'r6_flip_shots.json');
function sha256Of(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function loadShotManifest() { try { return JSON.parse(fs.readFileSync(FLIP_SHOT_MANIFEST, 'utf8')); } catch (e) { return { shots: {} }; } }
function saveShotManifest(m) { fs.mkdirSync(LATEST, { recursive: true }); fs.writeFileSync(FLIP_SHOT_MANIFEST, JSON.stringify(m, null, 2)); }
function flipShotName(state, vpId, control) {
  return (control ? 'r10_u2_control_' : 'r6_flip_') + state + '_' + vpId + '.jpg';
}
function recordFlipShot(file, buf, meta) {
  const name = path.basename(file);
  const mode = meta.mode;
  const expectPrefix = mode === 'control' ? 'r10_u2_control_' : 'r6_flip_';
  if (name.indexOf(expectPrefix) !== 0) throw new Error('防覆盖校验失败：' + mode + ' 模式不得写 ' + name);
  const m = loadShotManifest();
  const prev = m.shots[name];
  if (prev && prev.mode && prev.mode !== mode) throw new Error('防覆盖校验失败：' + name + ' 清单记录 mode=' + prev.mode + '，本次 mode=' + mode);
  if (mode === 'normal') {
    // 同名文件存在但不在清单里：旧轮次遗留（可能被对照组污染），本次正常帧写入即为纠正，记 legacy 标记
    if (fs.existsSync(file) && !prev) console.log('[WARN] 覆盖无清单同名证据图', name, '（旧轮次遗留，本次写入正常帧）');
  }
  m.shots[name] = {
    file: path.relative(ROOT, file), mode: mode, viewport: meta.viewport, state: meta.state,
    ts: new Date().toISOString(), bytes: buf.length, sha256: sha256Of(buf),
    glyphPixels: meta.glyphPixels, minP10: meta.minP10, contrast: meta.contrast,
  };
  saveShotManifest(m);
  return { prev: prev || null };
}
function verifyFlipShots() {
  const m = loadShotManifest();
  const bad = [], rows = [];
  Object.keys(m.shots).sort().forEach((name) => {
    if (name.indexOf('r6_flip_') !== 0) return; // 只校验正常证据图；对照组图另名
    const e = m.shots[name];
    const f = path.join(ROOT, e.file || path.join('out', 'ui', 'latest', name));
    const row = { name: name, mode: e.mode, viewport: e.viewport, state: e.state, minP10: e.minP10, corePixels: e.glyphPixels };
    if (e.mode !== 'normal') { bad.push(name + ' 由 ' + e.mode + ' 模式写入'); rows.push(Object.assign(row, { status: 'CONTROL' })); return; }
    if (!fs.existsSync(f)) { bad.push(name + ' 缺失'); rows.push(Object.assign(row, { status: 'MISSING' })); return; }
    const h = sha256Of(fs.readFileSync(f));
    const ok = h === e.sha256;
    rows.push(Object.assign(row, { status: ok ? 'OK' : 'CHANGED', sha256: h.slice(0, 12), pinned: String(e.sha256).slice(0, 12) }));
    if (!ok) bad.push(name + ' 哈希与写入时不一致（已被覆盖） ' + h.slice(0, 12) + ' != ' + String(e.sha256).slice(0, 12));
  });
  return { rows: rows, bad: bad };
}

/* ---------- 复核9 V5：PNG 像素解码 + WCAG 2.x 相对亮度 / 对比度 ----------
 * 只用 Node 自带 zlib，不引入第三方图像库；Chrome 截图是 8bit 非隔行 RGB/RGBA。
 */
const zlib = require('zlib');
const crypto = require('crypto');
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not png');
  let pos = 8; let width = 0, height = 0, bitDepth = 0, colorType = 0; const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced png unsupported');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bit depth ' + bitDepth + ' unsupported');
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!ch) throw new Error('color type ' + colorType + ' unsupported');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const out = Buffer.alloc(height * stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const rowStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[p++];
      const a = x >= ch ? out[rowStart + x - ch] : 0;
      const b = y > 0 ? out[rowStart - stride + x] : 0;
      const c = (x >= ch && y > 0) ? out[rowStart - stride + x - ch] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + a;
      else if (filter === 2) v = cur + b;
      else if (filter === 3) v = cur + ((a + b) >> 1);
      else if (filter === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v = cur + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c));
      } else throw new Error('png filter ' + filter);
      out[rowStart + x] = v & 0xff;
    }
  }
  return { width: width, height: height, channels: ch, data: out };
}
function srgbChannel(v) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function wcagLum(rgb) {
  return 0.2126 * srgbChannel(rgb[0]) + 0.7152 * srgbChannel(rgb[1]) + 0.0722 * srgbChannel(rgb[2]);
}
function contrastRatio(a, b) {
  const la = wcagLum(a), lb = wcagLum(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}
function parseRgb(str) {
  const m = /rgba?\(([^)]+)\)/.exec(String(str || ''));
  if (!m) return null;
  const parts = m[1].split(',').map((x) => parseFloat(x));
  if (parts.length < 3 || parts.some((x) => isNaN(x))) return null;
  return [parts[0], parts[1], parts[2]];
}
function medianOf(vals) {
  if (!vals.length) return 0;
  const a = vals.slice().sort((x, y) => x - y);
  const n = a.length;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}
/* ---------- 复核10 U2：字形 mask 上的像素级 WCAG 对比度 ----------
 * 取样方法（不再用「整条矩形平均色 + 声明文字色」的口径）：
 *   1) 「开」帧：文字可见时把名字条矩形裁成 PNG；
 *   2) 「关」帧：注入 color:transparent + text-shadow:none（不改布局、不改背景）后再裁同一矩形；
 *   3) 两帧逐像素差（RGB 最大通道差 > GLYPH_DIFF_MIN）得到字形 mask，mask 像素数 = 字形像素数；
 *   4) 每个字形像素的「局部背景」= 关帧中以它为中心的 5×5 窗口内非 mask 像素的中位色
 *      （窗口内背景不足 3 像素时扩到 7×7 → 9×9），算的是该字实际压着的底色；
 *   5) 对比度 = WCAG 文字像素（开帧实际颜色；取核心字形像素 diff ≥ 60% 峰值，避开抗锯齿边缘）
 *      vs 局部背景；另给「声明文字色 vs 局部背景」口径（intended）交叉校验；
 *   6) 断言逐像素 p10 ≥ 4.5:1，并断言字形像素数/占比 > 阈值，防止空白或被整块盖住也算通过。
 * 角色分配：主将/副将按 DOM 里副将名字的 x 起点切分（没有副将时全部算主将）。
 */
const GLYPH_DIFF_MIN = 10;      // 开/关帧 RGB 最大通道差阈值
const GLYPH_MIN_PIXELS = 40;    // 字形像素数下限（名字条 2 个汉字 9px 约 100+）
const GLYPH_MIN_RATIO = 0.03;   // 字形像素 / 裁剪像素占比下限
function cropRect(nameRect, pad) {
  const clip = { x: Math.max(0, Math.floor(nameRect.x - pad)), y: Math.max(0, Math.floor(nameRect.y - pad)) };
  clip.width = Math.max(1, Math.min(PageViewportWidth() - clip.x, Math.ceil(nameRect.w + pad * 2)));
  clip.height = Math.max(1, Math.min((PAGE_VIEWPORT.height || 4000) - clip.y, Math.ceil(nameRect.h + pad * 2)));
  return clip;
}
async function cropPng(page, nameRect, pad) {
  const clip = cropRect(nameRect, pad);
  const b64 = await page.screenshot({ encoding: 'base64', type: 'png', clip: clip });
  return { clip: clip, img: decodePng(Buffer.from(b64, 'base64')) };
}
function pxAt(img, x, y) {
  const i = (y * img.width + x) * img.channels;
  return img.channels >= 3 ? [img.data[i], img.data[i + 1], img.data[i + 2]] : [img.data[i], img.data[i], img.data[i]];
}
function pct(sorted, q) {
  if (!sorted.length) return 0;
  const i = q <= 0 ? 0 : Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[i];
}
function glyphContrast(onImg, offImg, roles) {
  if (onImg.width !== offImg.width || onImg.height !== offImg.height) throw new Error('开/关帧尺寸不一致 ' + onImg.width + 'x' + onImg.height + ' vs ' + offImg.width + 'x' + offImg.height);
  const W = onImg.width, H = onImg.height;
  const mask = new Uint8Array(W * H);
  const diff = new Float32Array(W * H);
  let maxDiff = 0, glyphPixels = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const a = pxAt(onImg, x, y), b = pxAt(offImg, x, y);
      const d = Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
      const i = y * W + x;
      diff[i] = d;
      if (d > maxDiff) maxDiff = d;
      if (d > GLYPH_DIFF_MIN) { mask[i] = 1; glyphPixels += 1; }
    }
  }
  const out = { clip: null, size: [W, H], pixels: W * H, glyphPixels: glyphPixels, glyphRatio: +(glyphPixels / Math.max(1, W * H)).toFixed(4), maxDiff: maxDiff, colors: [] };
  if (!glyphPixels) return out;
  // 每个字形像素：局部背景 + 覆盖率 α（渲染色在「局部背景 → 文字本色」连线上的投影比例）。
  // α 就是该像素被文字覆盖的比例；抗锯齿边缘 α 低，核心字形像素 α≥CORE_ALPHA。
  const buckets = roles.map(() => ({ samples: [] }));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!mask[i]) continue;
      // 局部背景：关帧里以该字形像素为中心的非 mask 像素中位色（3→5→7→9 邻域）
      let bg = null;
      for (let win = 2; win <= 4 && !bg; win++) {
        const ch = [[], [], []];
        for (let yy = Math.max(0, y - win); yy <= Math.min(H - 1, y + win); yy++) {
          for (let xx = Math.max(0, x - win); xx <= Math.min(W - 1, x + win); xx++) {
            if (mask[yy * W + xx]) continue;
            const p = pxAt(offImg, xx, yy);
            ch[0].push(p[0]); ch[1].push(p[1]); ch[2].push(p[2]);
          }
        }
        if (ch[0].length >= 3) bg = ch.map((v) => Math.round(medianOf(v)));
      }
      if (!bg) bg = [0, 0, 0];
      // 角色：按副将名字 x 起点切分，切不到时按 x 最近的角色
      let k = roles.findIndex((r) => x >= r.from && x < r.to);
      if (k < 0) {
        let best = Infinity;
        roles.forEach((r, idx) => { const d = x < r.from ? r.from - x : x - r.to + 1; if (d < best) { best = d; k = idx; } });
      }
      if (k < 0) k = 0;
      const r = roles[k];
      const on = pxAt(onImg, x, y);
      const d0 = [on[0] - bg[0], on[1] - bg[1], on[2] - bg[2]];
      const dt = [r.rgb[0] - bg[0], r.rgb[1] - bg[1], r.rgb[2] - bg[2]];
      const dd = dt[0] * dt[0] + dt[1] * dt[1] + dt[2] * dt[2];
      const alpha = dd > 0 ? Math.max(0, Math.min(1, (d0[0] * dt[0] + d0[1] * dt[1] + d0[2] * dt[2]) / dd)) : 0;
      buckets[k].samples.push({ bg: bg, alpha: alpha, rendered: on, diff: diff[i] });
    }
  }
  // 核心字形像素：mask 内覆盖率 α 最高的 30%（至少 8 个）。
  // 不按 α≥0.8 硬筛：14px 楷体笔画只有 1px 宽，实测字形中心覆盖率也只有 0.55～0.72，
  // 硬筛会得到 0 个核心像素；按 α 排序取顶部则稳定覆盖到真正的字形主体，抗锯齿边缘自然被排除。
  const CORE_FRACTION = 0.3;
  const CORE_MIN = 8;
  const CORE_ALPHA_MIN = 0.25;
  roles.forEach((r, k) => {
    const b = buckets[k];
    if (!b || !b.samples.length) return;
    const byAlpha = b.samples.slice().sort((a, z) => z.alpha - a.alpha);
    const nCore = Math.max(CORE_MIN, Math.ceil(byAlpha.length * CORE_FRACTION));
    const core = byAlpha.slice(0, Math.min(byAlpha.length, nCore));
    const use = core;
    const coreCoverage = core.map((s) => s.alpha).sort((a, z) => a - z);
    const bgMed = [0, 1, 2].map((c) => Math.round(medianOf(use.map((s) => s.bg[c]))));
    // WCAG 口径：文字本色（computed color）vs 该字形像素的局部背景
    const ratios = use.map((s) => contrastRatio(r.rgb, s.bg)).sort((a, z) => a - z);
    // 诊断口径：截图里的实际渲染像素（含抗锯齿）vs 局部背景
    const rendered = use.map((s) => contrastRatio(s.rendered, s.bg)).sort((a, z) => a - z);
    const alphas = use.map((s) => s.alpha).sort((a, z) => a - z);
    out.colors.push({
      role: r.role,
      textColor: r.textColor,
      glyphPixels: b.samples.length,
      corePixels: core.length,
      coreUsedAll: b.samples.length < CORE_MIN,
      alphaMin: +coreCoverage[0].toFixed(3),
      alphaMedian: +pct(coreCoverage, 0.5).toFixed(3),
      coverageMin: +alphas[0].toFixed(3),
      from: r.from,
      to: r.to,
      bgLocal: bgMed,
      p10: +pct(ratios, 0.1).toFixed(3),
      median: +pct(ratios, 0.5).toFixed(3),
      max: +ratios[ratios.length - 1].toFixed(3),
      p10Rendered: +pct(rendered, 0.1).toFixed(3),
      medianRendered: +pct(rendered, 0.5).toFixed(3),
    });
  });
  return out;
}
let PAGE_VIEWPORT = { width: 0, height: 0 };
function PageViewportWidth() { return PAGE_VIEWPORT.width || 4000; }
function setPageViewport(vp) { PAGE_VIEWPORT = { width: vp.width, height: vp.height }; }
/* 3 倍放大图：把截图裁块画到 canvas 再导出 PNG（不依赖 PIL / sharp）。 */
async function saveZoom(page, rect, outFile, scale) {
  const pad = 6;
  const clip = {
    x: Math.max(0, Math.floor(rect.x - pad)),
    y: Math.max(0, Math.floor(rect.y - pad)),
  };
  clip.width = Math.max(1, Math.min(PAGE_VIEWPORT.width - clip.x, Math.ceil(rect.w + pad * 2)));
  clip.height = Math.max(1, Math.ceil(rect.h + pad * 2));
  const b64 = await page.screenshot({ encoding: 'base64', type: 'png', clip: clip });
  const zoomB64 = await page.evaluate(async (arg) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + arg.b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth * arg.scale;
    c.height = img.naturalHeight * arg.scale;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png').split(',')[1];
  }, { b64: b64, scale: scale });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, Buffer.from(zoomB64, 'base64'));
  return { clip: clip, file: path.relative(ROOT, outFile), bytes: fs.statSync(outFile).size };
}

function cssPath(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return '#' + el.id;
  let parts = [];
  let n = el;
  while (n && n.nodeType === 1 && parts.length < 7) {
    let s = n.tagName.toLowerCase();
    if (n.className && typeof n.className === 'string') {
      const c = n.className.trim().split(/\s+/).slice(0, 2).map(x => '.' + x.replace(/[^\w-]/g, '')).join('');
      s += c;
    }
    const parent = n.parentElement;
    if (parent) {
      const same = Array.prototype.filter.call(parent.children, x => x.tagName === n.tagName);
      if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
    }
    parts.unshift(s);
    n = parent;
  }
  return parts.join(' > ');
}

/* ---------- 10.2 主菜单「视口 × 模式」可达性 ----------
 * 每个模式下主菜单关键项（开始游戏 / 牌堆 / 节奏，1v1 另加单挑将池）必须：
 *   visible    = 完整落在「视口 ∩ 所有 overflow!=visible 祖先的 client 区」内，且中心点 elementFromPoint 命中自身或子元素
 *   scrollable = 不满足上面时，在其可滚动祖先（overflow auto/scroll 且真的溢出）内 scrollIntoView 后必须满足
 *   unreachable= 以上都失败（P1）
 * 同时检查：.screen 唯一且为 menu、模式真的切换成功、整框内容不被裁、左列内容溢出时必须能滚。
 * 只在页面上下文执行，不引用外部函数，供 page.evaluate(auditMenuMatrix, {mode}) 调用。
 */
function auditMenuMatrix(arg) {
  const out = { screen: '', mode: '', issues: [], groups: {}, keys: [], left: {}, frame: {} };
  const add = (level, type, selector, measure) => out.issues.push({ level, type, selector, measure: measure || '' });
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) };
  };

  // 1) 屏幕唯一且就是主菜单
  const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
  if (screens.length !== 1) add('P0', '.screen 同时可见数量不为1', '.screen', 'count=' + screens.length + ' visible=' + screens.map((e) => '#' + e.id).join(','));
  else out.screen = screens[0].id;
  if (screens.length === 1 && screens[0].id !== 'screen-menu') add('P0', '主菜单未激活', '.screen', screens[0].id);

  // 2) 模式真的切过去了；1v1 必须多出「单挑将池」
  const on = document.querySelector('#seg-mode .seg-btn.is-on');
  out.mode = on ? on.dataset.mode : '';
  if (out.mode !== arg.mode) add('P1', '菜单模式未切换', '#seg-mode', 'want=' + arg.mode + ' got=' + out.mode);
  const duel = document.getElementById('row-duel-pool');
  const duelVis = vis(duel);
  if (arg.mode === '1v1' && !duelVis) add('P1', '单挑模式未显示单挑将池', '#row-duel-pool', duel ? 'display=' + getComputedStyle(duel).display : 'missing');
  if (arg.mode !== '1v1' && duelVis) add('P1', '非单挑模式显示单挑将池', '#row-duel-pool', 'mode=' + arg.mode);

  const menu = document.getElementById('screen-menu');
  const frame = document.querySelector('#screen-menu .b5-menu');
  const left = document.querySelector('#screen-menu .b5-left');
  const fcs = getComputedStyle(frame), lcs = getComputedStyle(left);
  out.frame = Object.assign(rect(frame), {
    cssHeight: fcs.height, maxHeight: fcs.maxHeight, rows: fcs.gridTemplateRows, alignItems: fcs.alignItems,
    zoom: fcs.zoom || '1', scrollHeight: frame.scrollHeight, clientHeight: frame.clientHeight, overflow: fcs.overflow,
  });
  out.left = Object.assign(rect(left), { scrollHeight: left.scrollHeight, clientHeight: left.clientHeight, overflowY: lcs.overflowY, minHeight: lcs.minHeight, canScroll: false, maxScroll: 0 });

  // 3) 整框内容被裁：内容高于可视高度（#screen-menu 多为 overflow:hidden）
  if (frame.scrollHeight > frame.clientHeight + 1) add('P1', '主菜单内容被裁切', '.b5-menu', `scrollH=${frame.scrollHeight} clientH=${frame.clientHeight} overflow=${fcs.overflow}`);

  // 4) 左列内容溢出时必须真的能滚动（scrollTop 可变化）
  if (left.scrollHeight > left.clientHeight + 1) {
    const t = left.scrollTop;
    left.scrollTop = 1e6;
    out.left.canScroll = left.scrollTop > 0;
    out.left.maxScroll = Math.round(left.scrollTop);
    left.scrollTop = t;
    if (!out.left.canScroll) add('P1', '左列内容溢出但不可滚动', '.b5-left', `scrollH=${left.scrollHeight} clientH=${left.clientHeight} overflowY=${lcs.overflowY}`);
  }

  // 5) 裁剪区 = 视口 ∩ 所有 overflow!=visible 祖先的 client 区
  const clipOf = (el) => {
    const r = { t: 0, l: 0, b: innerHeight, r: innerWidth };
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (c.overflowX !== 'visible' || c.overflowY !== 'visible') {
        const b = n.getBoundingClientRect();
        r.t = Math.max(r.t, b.top); r.l = Math.max(r.l, b.left);
        r.b = Math.min(r.b, b.bottom); r.r = Math.min(r.r, b.right);
      }
    }
    return r;
  };
  const fullyIn = (el, clip) => {
    // 容差 1.5px：1067×480 的 .b5-menu 带 zoom:1.07，滚到底时 scrollTop 取整会留下 <1px
    // 的亚像素差（实测 0.69px），元素本体已完整可点，不应判为不可达。
    const TOL = 1.5;
    const b = el.getBoundingClientRect();
    return b.top >= clip.t - TOL && b.bottom <= clip.b + TOL && b.left >= clip.l - TOL && b.right <= clip.r + TOL;
  };
  const hitSelf = (el) => {
    const b = el.getBoundingClientRect(), clip = clipOf(el);
    const x = Math.min(Math.max(b.left + b.width / 2, clip.l + 1), clip.r - 1);
    const y = Math.min(Math.max(b.top + b.height / 2, clip.t + 1), clip.b - 1);
    const hit = document.elementFromPoint(x, y);
    return !!(hit && (hit === el || el.contains(hit)));
  };
  const scrollersOf = (el) => {
    const list = [];
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (/(auto|scroll)/.test(c.overflowY) && n.scrollHeight > n.clientHeight + 1) list.push(n);
    }
    return list;
  };
  const checkKey = (name, sel) => {
    const el = document.querySelector(sel);
    if (!el || !vis(el)) return { name, sel, state: 'hidden' };
    let state = 'unreachable';
    if (fullyIn(el, clipOf(el)) && hitSelf(el)) state = 'visible';
    else {
      const scrollers = scrollersOf(el);
      if (scrollers.length) {
        const saved = scrollers.map((s) => s.scrollTop);
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        state = (fullyIn(el, clipOf(el)) && hitSelf(el)) ? 'scrollable' : 'unreachable';
        scrollers.forEach((s, i) => { s.scrollTop = saved[i]; });
      }
    }
    if (state === 'unreachable') add('P1', '菜单关键项不可达', sel, name + ' ' + JSON.stringify(rect(el)));
    return { name, sel, state, rect: rect(el) };
  };
  out.keys.push(checkKey('开始游戏', '#btn-start'));
  // 首屏必须直接看得到：AI 难度、对局设置；展开后牌堆 / 节奏 / 声音要能滚到
  out.keys.push(checkKey('AI 难度', '#seg-ai'));
  out.keys.push(checkKey('对局设置', '#screen-menu .b5-adv summary'));
  const adv = document.querySelector('#screen-menu .b5-adv');
  adv.open = true;
  out.keys.push(checkKey('牌堆', '#row-deck'));
  out.keys.push(checkKey('节奏', '#seg-pace'));
  out.keys.push(checkKey('声音', '#seg-mute'));
  ['#row-deck', '#seg-pace', '#seg-mute'].forEach((q) => { if (!vis(document.querySelector(q))) add('P1', '对局设置展开后缺项', q, ''); });
  adv.open = false;
  if (arg.mode === '1v1') out.keys.push(checkKey('单挑将池', '#row-duel-pool'));

  // 6) 分组可见性（报告素材）
  const groups = { modes: '#seg-mode', packs: '#seg-packs', duel: '#row-duel-pool', deck: '#row-deck', pace: '#screen-menu .b5-adv', actions: '#screen-menu .b5-actions' };
  Object.keys(groups).forEach((k) => {
    const el = document.querySelector(groups[k]);
    if (!el || !vis(el)) { out.groups[k] = { visible: false }; return; }
    out.groups[k] = { visible: true, fully: fullyIn(el, clipOf(el)), rect: rect(el) };
  });

  // 截图/读数都从顶部开始
  if (left) left.scrollTop = 0;
  if (menu) menu.scrollTop = 0;
  return out;
}

/* 复核12 F5：场景隔离。部分场景（skills/skill4）通过 startAnyRealGame 点菜单开双将局，
   js/main.js 会把 dualModes 写进 localStorage 的 sgs.settings.v1；同一浏览器 profile 下
   下一个场景 boot 时会读回双将态，导致 dead 场景动作条下移/外挂栏左伸而假报 P1。
   每个场景前快照设置、场景后恢复，保证场景之间互不影响（只动检测进程的存储，不改业务代码）。 */
async function snapshotSettings(page) {
  try { return await page.evaluate(() => localStorage.getItem('sgs.settings.v1')); } catch (e) { return null; }
}
async function restoreSettings(page, value) {
  try {
    await page.evaluate((v) => {
      if (v == null) localStorage.removeItem('sgs.settings.v1');
      else localStorage.setItem('sgs.settings.v1', v);
    }, value == null ? null : value);
  } catch (e) { /* 页面已关闭时忽略 */ }
}

async function main() {
  ensureDirs();
  const whitelist = readWhitelist();
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    // 复核13：证据脚本只允许无头。
    headless: true,
    protocolTimeout: 120000,
    userDataDir: PROFILE,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hidden-scrollbars', '--force-device-scale-factor=1'],
  });
  let page = await browser.newPage();
  // 持久 profile 里的旧 Service Worker 会继续吐旧 JS/CSS，必须先绕过，否则测到的不是当前代码。
  try { await page.setBypassServiceWorker(true); } catch (e) { /* 旧 puppeteer */ }
  try { await page.setCacheEnabled(false); } catch (e) { /* 旧 puppeteer */ }
  await installControls(page);
  await installCuts(page);
  const _goto = page.goto.bind(page);
  page.goto = (u, o) => _goto(String(u) + (String(u).indexOf('?') >= 0 ? '&' : '?') + 'cb=' + Date.now() + Math.random().toString(36).slice(2, 6), o);
  page.on('pageerror', e => console.error('PAGEERROR', e.message));
  let report = { generated: new Date().toISOString(), viewports: [], issues: [], notes: [], audits: [], seatmax: [], highres: [], judgeShots: [], shots8: [], judgeGeo: [], skillMatrix: [] };
  if (!full) {
    try {
      const old = JSON.parse(fs.readFileSync(path.join(LATEST, 'layout-report.json'), 'utf8'));
      if (old && Array.isArray(old.issues) && Array.isArray(old.viewports)) {
        const ids = new Set(onlyVp.map(v => v.id));
        report = {
          generated: new Date().toISOString(),
          viewports: old.viewports.filter(v => !ids.has(v.id)),
          issues: old.issues.filter(i => !ids.has(i.viewport)),
          notes: (old.notes || []).filter(n => !ids.has(n.viewport)),
          audits: (old.audits || []).filter(a => !ids.has(a.viewport)),
          seatmax: (old.seatmax || []).filter(a => !ids.has(a.viewport)),
          highres: (old.highres || []).filter(a => !ids.has(a.viewport)),
          judgeShots: (old.judgeShots || []).filter(a => !ids.has(a.viewport)),
          shots8: (old.shots8 || []).filter(a => !ids.has(a.viewport)),
          judgeGeo: (old.judgeGeo || []).filter(a => a && a.viewport != null).map(a => {
            if (Array.isArray(a.viewport)) a.viewport = a.viewport[0] + 'x' + a.viewport[1];
            return a;
          }).filter(a => !ids.has(a.viewport)),
          skillMatrix: (old.skillMatrix || []).filter(a => !ids.has(a.viewport)),
        };
      }
    } catch (e) { /* first incremental run */ }
  }
  /* 10.2：主菜单 × 模式矩阵。用法：
   *   node tools/layout_check.js --scene=menu                  # 全部视口 × 6 模式
   *   node tools/layout_check.js --scene=menu --viewport=997x448 --no-shot
   * 截图写 out/ui/b8j/9b_menu_<mode>_<vp>.jpg（JPEG q70、dsf=1，拍前断言 menu + 空闲）。
   * 注意：?mode= 会被 index.html 末尾内联启动脚本按 localStorage 覆盖，这里按真实用户
   * 操作点 #seg-mode 的模式按钮，确保测到的就是画面上的模式。 */
  if (A.scene === 'menu') {
    const menuVps = A.viewport ? MENU_VPS.filter(v => v.id === A.viewport || String(v.width) === A.viewport) : MENU_VPS;
    if (!menuVps.length) { console.error('MENU: 未知视口', A.viewport, '可选', MENU_VPS.map(v => v.id).join(',')); process.exit(2); }
    const B8J = path.join(OUT, 'b8j');
    fs.mkdirSync(B8J, { recursive: true });
    const matrix = [], menuIssues = [], shots = [];
    for (const vp of menuVps) {
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
      for (const mode of MENU_MODES) {
        await page.goto(BASE + '?screen=menu', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForFunction(() => document.querySelector('#screen-menu.is-active'), { timeout: 15000 }).catch(() => {});
        await sleep(250);
        const clicked = await page.evaluate((m) => {
          const b = document.querySelector('#seg-mode [data-mode="' + m + '"]');
          if (!b) return false;
          if (!b.classList.contains('is-on')) b.click();
          return b.classList.contains('is-on');
        }, mode);
        await sleep(350);
        const idle = await waitForIdle(page, 4000);
        const m = await page.evaluate(auditMenuMatrix, { mode });
        m.issues.forEach(i => { i.viewport = vp.id; i.mode = mode; i.scene = 'menu'; menuIssues.push(i); });
        if (!clicked) menuIssues.push({ level: 'P1', type: '菜单模式未切换', selector: '#seg-mode', measure: mode, viewport: vp.id, mode, scene: 'menu' });
        if (!idle.idle) menuIssues.push({ level: 'P1', type: '主菜单截图非空闲', selector: '.screen', measure: 'residue=' + idle.residue.join(','), viewport: vp.id, mode, scene: 'menu' });
        // 截图：断言只有一个 .screen 且为 menu、无 toast / 阶段大字，且动画已空闲
        if (!A['no-shot']) {
          const cond = await page.evaluate(() => {
            const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
            const live = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => {
              const r = e.getBoundingClientRect(), c = getComputedStyle(e);
              return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
            }).length;
            return { screens: screens.map((e) => e.id), toast: live('.toast'), banner: live('.phase-banner.is-on'), flow: live('.flow-card,.fx-card,.fx-float') };
          });
          const okShot = idle.idle && cond.screens.length === 1 && cond.screens[0] === 'screen-menu' && !cond.toast && !cond.banner && !cond.flow;
          if (okShot) {
            const f = path.join(B8J, `9b_menu_${mode}_${vp.id}.jpg`);
            await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
            shots.push({ viewport: vp.id, mode, path: path.relative(ROOT, f), bytes: fs.statSync(f).size, idle: true, screen: 'screen-menu' });
          } else {
            menuIssues.push({ level: 'P1', type: '主菜单截图条件不满足', selector: '.screen', measure: JSON.stringify(cond), viewport: vp.id, mode, scene: 'menu' });
          }
        }
        matrix.push({ viewport: vp.id, width: vp.width, height: vp.height, mode, clicked, idle: idle.idle, screen: m.screen, frame: m.frame, left: m.left, groups: m.groups, keys: m.keys });
        console.log('MENU_MATRIX', JSON.stringify({
          vp: vp.id, mode,
          frame: { h: m.frame.cssHeight, maxH: m.frame.maxHeight, rows: m.frame.rows, scrollH: m.frame.scrollHeight, clientH: m.frame.clientHeight, overflow: m.frame.overflow },
          left: { clientH: m.left.clientHeight, scrollH: m.left.scrollHeight, canScroll: m.left.canScroll, maxScroll: m.left.maxScroll, overflowY: m.left.overflowY },
          keys: m.keys.map(k => k.state[0] + ':' + k.name).join(' '),
        }));
      }
    }
    const outFile = path.join(B8J, 'menu-matrix.json');
    fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), viewports: menuVps.map(v => v.id), modes: MENU_MODES, matrix, issues: menuIssues, shots }, null, 2));
    const bad = menuIssues.filter(x => x.level === 'P0' || x.level === 'P1');
    console.log('MENU_SUMMARY', JSON.stringify({ rows: matrix.length, shots: shots.length, P0: bad.filter(x => x.level === 'P0').length, P1: bad.filter(x => x.level === 'P1').length }));
    if (bad.length) {
      bad.slice(0, 80).forEach(i => console.log(i.level, i.type, i.viewport, i.mode, i.selector, i.measure));
      process.exitCode = 1;
    } else {
      console.log('MENU_NO_P0_P1', 'rows=' + matrix.length);
    }
    shots.forEach(s => console.log('SHOT', s.path));
    console.log('REPORT', path.relative(ROOT, outFile));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  /* 复核6 Y2：选将页 9 视口 × 7 状态矩阵。
   *   node tools/layout_check.js --scene=select
   * 状态：1v1/3v3/5p/8p 双将 5 张、身份局主公第一步、主公第二步、禁配态。
   * 每个状态断言卡片完整可点、底栏单行、「还有 N 张」按复核12 F2 口径计数
   * （只数当前滚动位置完全看不见、且还在下方/右侧未出现的候选；部分露出/已滚过不算），并各拍 1 张图。 */
  if (A.scene === 'select') {
    const animOff = A.anim === 'off' || A['no-anim'];
    const states = [
      { state: '1v1', mode: '1v1', seed: 3, dual: true, expectCards: 5 },
      { state: '3v3', mode: '3v3', seed: 3, dual: true, expectCards: 5 },
      { state: '5p', mode: '5p', seed: 1, dual: true, expectCards: 5 },
      { state: '8p', mode: '8p', seed: 1, dual: true, expectCards: 5 },
      { state: 'lord-main', mode: '8p', seed: 8, dual: true, lord: true, expectCards: 10 },
      { state: 'lord-sub', mode: '8p', seed: 8, dual: true, lord: true, expectCards: 5 },
      { state: 'ban', mode: '8p', seed: 1, dual: true, expectMin: 4 },
    ];
    const vps = A.viewport ? VIEWPORTS.filter(v => v.id === A.viewport || String(v.width) === A.viewport) : VIEWPORTS;
    if (!vps.length) { console.error('SELECT: 未知视口', A.viewport); process.exit(2); }
    const issues = [], rows = [], shots = [];
    for (const vp of vps) {
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
      for (const st of states) {
        const one = await runSelectScene(page, vp, animOff, Object.assign({}, st, { shot: true, noV4: true }));
        one.issues.forEach(i => issues.push(Object.assign({}, i, { viewport: vp.id, state: st.state, scene: 'select' })));
        const row = { viewport: vp.id, width: vp.width, height: vp.height, state: st.state, mode: st.mode, cards: one.select.cards, role: one.select.role, more: one.select.more, idle: !!(one.idle && one.idle.idle), shot: one.shotPath };
        rows.push(row);
        if (one.shotPath) shots.push(one.shotPath);
        console.log('SELECT_STATE', JSON.stringify({ vp: vp.id, state: st.state, cards: row.cards, role: row.role, more: row.more, idle: row.idle, shot: row.shot }));
      }
    }
    const outFile = path.join(LATEST, 'r6_select_matrix.json');
    fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), viewports: vps.map(v => v.id), states, rows, issues, shots }, null, 2));
    const bad = issues.filter(x => x.level === 'P0' || x.level === 'P1');
    console.log('SELECT_SUMMARY', JSON.stringify({ rows: rows.length, shots: shots.length, P0: bad.filter(x => x.level === 'P0').length, P1: bad.filter(x => x.level === 'P1').length }));
    if (bad.length) {
      bad.slice(0, 120).forEach(i => console.log(i.level, i.type, i.viewport, i.state, i.selector, i.measure));
      process.exitCode = 1;
    } else {
      console.log('SELECT_NO_P0_P1', 'rows=' + rows.length);
    }
    console.log('REPORT', path.relative(ROOT, outFile));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  /* 复核6 Y1：翻面 9 视口 × {单将座位、双将座位、自己}；珠子命中 + 单处「翻面」+ 对照组。
     复核10 U2：对比度改为字形 mask 像素口径；正常图 r6_flip_*、对照图 r10_u2_control_* 分开命名，
     清单钉哈希；--verify-flip-shots 复核证据图未被覆盖。 */
  if (A.scene === 'flip') {
    if (A['verify-flip-shots']) {
      const v = verifyFlipShots();
      v.rows.forEach((r) => console.log('FLIP_SHOT_VERIFY', JSON.stringify(r)));
      console.log('FLIP_SHOT_VERIFY_SUMMARY', JSON.stringify({ rows: v.rows.length, ok: v.rows.filter((r) => r.status === 'OK').length, bad: v.bad.length }));
      if (v.bad.length) { v.bad.forEach((b) => console.log('P1 翻面证据图校验失败', b)); process.exitCode = 1; }
      else console.log('FLIP_SHOTS_INTACT');
      await browser.close();
      try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
      return;
    }
    const states = A['e4-control']
      ? [{ state: 'dual', label: '双将座位翻面（E4 重名对照）' }]
      : [
        { state: 'seat', label: '单将座位翻面' },
        { state: 'dual', label: '双将座位翻面' },
        { state: 'self', label: '自己翻面' },
      ];
    const vps = A.viewport ? VIEWPORTS.filter(v => v.id === A.viewport || String(v.width) === A.viewport) : VIEWPORTS;
    if (!vps.length) { console.error('FLIP: 未知视口', A.viewport); process.exit(2); }
    const issues = [], rows = [], shots = [];
    const shotVps = ['792x323', '997x448', '1280x800', '1376x1032'];
    for (const vp of vps) {
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
      for (let i = 0; i < states.length; i++) {
        const st = states[i];
        const wantShot = shotVps.indexOf(vp.id) >= 0 && (st.state === 'seat' || st.state === 'self' || st.state === 'dual');
        const one = await runFlipScene(page, vp, st.state, { shot: wantShot, control: i === 0, e4Control: !!A['e4-control'] });
        one.issues.forEach(([label, msg]) => issues.push({ level: 'P1', type: msg, selector: label, viewport: vp.id, state: st.state, scene: 'flip', measure: '' }));
        const row = {
          viewport: vp.id, state: st.state, mode: A['v5-control'] ? 'control' : 'normal',
          count: one.count, idle: one.idle, shot: one.shotPath, setup: one.setup,
          states: one.states.map(s => ({ label: s.label, dual: s.dual, name: s.name, issues: s.issues, pseudo: s.pseudo, nameStacks: s.nameStacks, nameCovered: s.nameCovered, contrast: s.contrast && { glyphPixels: s.contrast.glyphPixels, glyphRatio: s.contrast.glyphRatio, colors: (s.contrast.colors || []).map(c => ({ role: c.role, textColor: c.textColor, glyphPixels: c.glyphPixels, corePixels: c.corePixels, alphaMin: c.alphaMin, alphaMedian: c.alphaMedian, coverageMin: c.coverageMin, p10: c.p10, median: c.median, p10Rendered: c.p10Rendered, bgLocal: c.bgLocal })) } })),
          control: one.control,
        };
        rows.push(row);
        if (one.shotPath) shots.push(one.shotPath);
        console.log('FLIP_STATE', JSON.stringify({ vp: vp.id, state: st.state, mode: row.mode, count: one.count, idle: one.idle, shot: one.shotPath, issues: one.issues.length, setup: one.setup }));
      }
    }
    const outFile = A['e4-control']
      ? path.join(ROOT, 'out', 'tmp', 'r12_e4', 'duplicate_matrix.json')
      : path.join(LATEST, A['v5-control'] ? 'r10_u2_control_matrix.json' : 'r6_flip_matrix.json');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), mode: A['v5-control'] ? 'control' : 'normal', viewports: vps.map(v => v.id), states, rows, issues, shots }, null, 2));
    const bad = issues.filter(x => x.level === 'P0' || x.level === 'P1');
    console.log('FLIP_SUMMARY', JSON.stringify({ rows: rows.length, shots: shots.length, P0: bad.filter(x => x.level === 'P0').length, P1: bad.filter(x => x.level === 'P1').length }));
    if (bad.length) { bad.slice(0, 120).forEach(i => console.log(i.level, i.type, i.viewport, i.state, i.selector, i.measure)); process.exitCode = 1; }
    else console.log('FLIP_NO_P0_P1', 'rows=' + rows.length);
    console.log('REPORT', path.relative(ROOT, outFile));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  /* 复核10 U3：无懈 reveal 与五谷托盘 / 顶排座位共存 —— 4 视口断言 + 对照组。 */
  if (A.scene === 'wugu_reveal') {
    const control = !!A['u3-control'];
    const rows = [], issues = [], shots = [];
    for (const vp of U3_VPS) {
      const one = await runWuguRevealScene(page, vp, { control: control, shot: !control && vp.shot });
      one.issues.forEach((msg) => issues.push({ level: 'P1', type: msg, selector: 'reveal', viewport: vp.id, scene: 'wugu_reveal', measure: '' }));
      const m = one.measure || {};
      rows.push({
        viewport: vp.id, control: control, reveal: m.reveal, tray: m.tray, headText: m.headText,
        topSeats: m.topSeats, hitSeats: m.hitSeats, hitTitle: m.hitTitle, hitCards: m.hitCards,
        withinViewport: m.withinViewport, css: m.css, issues: one.issues, shot: one.shotPath,
      });
      if (one.shotPath) shots.push(one.shotPath);
      console.log('U3_STATE', JSON.stringify({
        vp: vp.id, control: control,
        gaps: (m.topSeats || []).map((x) => ({ seat: x.seat, gap: x.gap })),
        reveal: m.reveal, hitSeats: (m.hitSeats || []).length, hitTitle: m.hitTitle,
        hitCards: m.hitCards, issues: one.issues.length, css: m.css && { topVar: m.css.topVar, scaleVar: m.css.scaleVar },
      }));
    }
    const outFile = path.join(LATEST, control ? 'r10_u3_control_matrix.json' : 'r10_u3_matrix.json');
    fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), control: control, rows: rows, issues: issues, shots: shots }, null, 2));
    // 避让断言必须至少有一个「横向与 reveal 列相交的顶排座位」样本，否则等于空断言
    const colliding = rows.reduce((n, r) => n + ((r.topSeats || []).filter((x) => x.collides).length), 0);
    if (!control && !colliding) issues.push({ level: 'P1', type: '所有视口都没有与 reveal 列横向相交的顶排座位，避让断言无效', selector: 'reveal', viewport: '-', scene: 'wugu_reveal', measure: '' });
    const bad = issues.filter((x) => x.level === 'P0' || x.level === 'P1');
    console.log('U3_SUMMARY', JSON.stringify({ rows: rows.length, shots: shots.length, control: control, collidingSeatSamples: colliding, P0: bad.filter((x) => x.level === 'P0').length, P1: bad.filter((x) => x.level === 'P1').length }));
    if (control) {
      const c = rows.find((r) => r.viewport === '1600x900');
      if (!c || !c.issues.length) { console.log('P1 对照组 1600x900 没有报错（检测无效）'); process.exitCode = 1; }
      else console.log('U3_CONTROL_AS_EXPECTED', '1600x900', c.issues.join(' | '));
    } else if (bad.length) {
      bad.slice(0, 40).forEach((i) => console.log(i.level, i.type, i.viewport, i.selector, i.measure));
      process.exitCode = 1;
    } else {
      console.log('U3_NO_P0_P1', 'rows=' + rows.length);
    }
    console.log('REPORT', path.relative(ROOT, outFile));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  /* 复核13 G2 + 1.1.2 A2/A3：五谷托盘与所有座位内容、玩家区不相交 —— 9 视口 × 3 态 + 两组对照组。
   * 1.1.2 A3：托盘避障从「只算顶排」改为「所有座位」—— .seat / .seat-equip-list / .seat-role /
   *   .seat-kingdom 任一与托盘相交即 P1（含侧座/下半场；复核13 720×619 侧座身份珠 93.8px² 被旧口径放过）。
   * 1.1.2 A2：wuxie 态真实触发 .reveal-box.is-on，宽度 ≥1100 时 reveal（含 .reveal-meta 说明框）不得与
   *   #human-panel、.wugu-tray、顶排座位内容相交；宽度 <1100 只记「已决定维持现状」，不报 P1。
   * 对照组：--wugu-control=toprow 按旧「只算顶排」上界重摆托盘（720×619 必须 P1）；
   *         --reveal-control=below 强制 reveal 紧贴托盘正下方（1600×900 必须 P1，压玩家区）。 */
  if (A.scene === 'wugu_tray' || A.scene === 'g2') {
    const controlMode = A['wugu-control'] === 'toprow'
      ? 'toprow'
      : (A['g2-control'] ? (A['g2-control'] === 'top' ? 'top' : 'old') : null);
    const control = !!controlMode;
    const revealControl = A['reveal-control'] === 'below' ? 'below' : null;
    let vps = A.viewport ? VIEWPORTS.filter((v) => v.id === A.viewport || String(v.width) === A.viewport) : VIEWPORTS;
    if (A.viewport && !vps.length) {
      // 对照组专用视口（任务书要求 --reveal-control=below --viewport=1600x900，1600×900 不在标准 9 视口内）
      const mx = /^(\d+)x(\d+)$/.exec(String(A.viewport));
      if (mx) vps = [{ id: A.viewport, width: Number(mx[1]), height: Number(mx[2]) }];
    }
    if (!vps.length) { console.error('G2: 未知视口', A.viewport); process.exit(2); }
    fs.mkdirSync(G2_OUT, { recursive: true });
    const rows = [], issues = [];
    for (const vp of vps) {
      const one = await runWuguTrayScene(page, vp, { controlMode: controlMode, revealControl: revealControl });
      one.issues.forEach((i) => issues.push(i));
      const stateRows = one.rows.map((r) => ({
        state: r.state,
        controlSpec: r.control ? r.control.spec : null,
        revealControlSpec: r.revealControl ? r.revealControl.spec : null,
        tray: r.measure ? r.measure.tray : null,
        topBound: r.measure ? r.measure.topBound : null,
        topSeats: r.measure ? r.measure.topSeats : null,
        topCands: r.measure ? (r.measure.topCands || []).slice(0, 8) : null,
        allHits: r.measure ? r.measure.allHits : null,
        hits: r.measure ? r.measure.hits : null,
        otherHits: r.measure ? r.measure.otherHits : null,
        hostMid: r.measure ? r.measure.hostMid : null,
        humanTop: r.measure && r.measure.human ? r.measure.human.t : null,
        band: r.measure ? r.measure.band : null,
        naturalH: r.measure ? r.measure.naturalH : null,
        scale: r.measure ? r.measure.scale : null,
        scaleW: r.measure ? r.measure.scaleW : null,
        scaleH: r.measure ? r.measure.scaleH : null,
        scaleVar: r.measure ? r.measure.scaleVar : null,
        cards: r.measure ? r.measure.cards : null,
        picking: r.measure ? r.measure.picking : null,
        title: r.measure ? r.measure.title : null,
        picker: r.measure ? r.measure.picker : null,
        withinTable: r.measure ? r.measure.withinTable : null,
        withinViewport: r.measure ? r.measure.withinViewport : null,
        host: r.measure ? r.measure.host : null,
        human: r.measure ? r.measure.human : null,
        css: r.measure ? r.measure.css : null,
        revealOn: r.measure ? r.measure.revealOn : null,
        revealName: r.measure ? r.measure.revealName : null,
        revealTitle: r.measure ? r.measure.revealTitle : null,
        reveal: r.measure ? r.measure.reveal : null,
        revealCard: r.measure ? r.measure.revealCard : null,
        revealMeta: r.measure ? r.measure.revealMeta : null,
        revealUnion: r.measure ? r.measure.revealUnion : null,
        revealHitHuman: r.measure ? r.measure.revealHitHuman : null,
        revealHitTray: r.measure ? r.measure.revealHitTray : null,
        revealHitTop: r.measure ? r.measure.revealHitTop : null,
        revealHitAll: r.measure ? r.measure.revealHitAll : null,
        revealWithinViewport: r.measure ? r.measure.revealWithinViewport : null,
        revealSkipped: r.measure ? r.measure.revealSkipped : null,
        judge: r.judge,
      }));
      rows.push({ viewport: vp.id, width: vp.width, height: vp.height, control: control, controlMode: controlMode, revealControl: revealControl, controlSpec: one.controlSpec, revealControlSpec: one.revealControlSpec, setup: one.setup, draft: one.draft, states: stateRows, issues: one.issues });
      stateRows.forEach((s) => console.log('G2_STATE', JSON.stringify({
        vp: vp.id, state: s.state, control: controlMode, controlSpec: s.controlSpec,
        tray: s.tray, topBound: s.topBound, humanTop: s.humanTop, band: s.band,
        naturalH: s.naturalH, scale: s.scale, scaleVar: s.scaleVar, cards: s.cards,
        picking: s.picking, title: s.title, withinTable: s.withinTable,
        allHits: (s.allHits || []).length, topHits: (s.hits || []).length, otherHits: (s.otherHits || []).length,
        reveal: s.revealUnion, revealName: s.revealName, revealHitHuman: s.revealHitHuman, revealHitTray: s.revealHitTray,
        revealTopHits: (s.revealHitTop || []).length, revealSkipped: s.revealSkipped, issues: s.judge.length,
      })));
    }
    const outFile = path.join(G2_OUT, revealControl ? 'g2_112_control_reveal_below_matrix.json'
      : (controlMode === 'toprow' ? 'g2_112_control_toprow_matrix.json'
        : (controlMode === 'top' ? 'g2_112_control_top_matrix.json'
          : (controlMode === 'old' ? 'g2_112_control_matrix.json' : 'g2_112_matrix.json'))));
    fs.writeFileSync(outFile, JSON.stringify({ generated: new Date().toISOString(), scene: 'wugu_tray', version: '1.1.2', control: control, controlMode: controlMode, revealControl: revealControl, viewports: vps.map((v) => v.id), rows: rows, issues: issues }, null, 2));
    const bad = issues.filter((x) => x.level === 'P0' || x.level === 'P1');
    const skipped = [];
    rows.forEach((r) => r.states.forEach((s) => { if (s.revealSkipped && s.state === 'wuxie') skipped.push({ vp: r.viewport, state: s.state, reason: s.revealSkipped }); }));
    rows.forEach((r) => console.log('G2_VP', JSON.stringify({
      vp: r.viewport,
      P1: r.issues.length,
      states: r.states.map((s) => ({ state: s.state, allHits: (s.allHits || []).length, reveal: s.revealSkipped ? 'skipped' : (s.revealUnion ? { hitHuman: s.revealHitHuman, hitTray: s.revealHitTray, hitTop: (s.revealHitTop || []).length } : null), p1: s.judge.length })),
    })));
    console.log('G2_SUMMARY', JSON.stringify({ rows: rows.length, states: rows.length * G2_STATES.length, control: control, controlMode: controlMode, revealControl: revealControl, revealSkipped: skipped.length, P0: bad.filter((x) => x.level === 'P0').length, P1: bad.filter((x) => x.level === 'P1').length }));
    skipped.forEach((s) => console.log('G2_REVEAL_SKIP', JSON.stringify(s)));
    const expected = [];
    if (controlMode === 'toprow') {
      const c = rows.find((r) => r.viewport === '720x619');
      if (!c || !c.issues.length) { console.log('P1 对照组 toprow 720x619 没有报错（检测无效）'); process.exitCode = 1; }
      else expected.push('toprow 720x619 P1=' + c.issues.length + ' ' + c.issues.slice(0, 3).map((x) => x.type).join(' | '));
    } else if (controlMode) {
      const c = rows.find((r) => r.viewport === '792x323');
      if (!c || !c.issues.length) { console.log('P1 对照组 792x323 没有报错（检测无效）'); process.exitCode = 1; }
      else expected.push(controlMode + ' 792x323 P1=' + c.issues.length + ' ' + c.issues.slice(0, 3).map((x) => x.type).join(' | '));
    }
    if (revealControl) {
      const c = rows.find((r) => r.viewport === '1600x900');
      if (!c || !c.issues.length) { console.log('P1 对照组 reveal-below 1600x900 没有报错（检测无效）'); process.exitCode = 1; }
      else expected.push('reveal-below 1600x900 P1=' + c.issues.length + ' ' + c.issues.slice(0, 3).map((x) => x.type).join(' | '));
    }
    if (control || revealControl) {
      bad.slice(0, 30).forEach((i) => console.log(i.level, i.type, i.viewport, i.state, i.selector));
      expected.forEach((t) => console.log('G2_CONTROL_AS_EXPECTED', t));
    } else if (bad.length) {
      bad.slice(0, 60).forEach((i) => console.log(i.level, i.type, i.viewport, i.state, i.selector));
      process.exitCode = 1;
    } else {
      console.log('G2_NO_P0_P1', 'rows=' + rows.length + ' states=' + (rows.length * G2_STATES.length));
    }
    console.log('REPORT', path.relative(ROOT, outFile));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  if (A.menu) {

    const B5 = path.join(OUT, 'b6');
    fs.mkdirSync(B5, { recursive: true });
    const menuIssues = [];
    for (const vp of onlyVp) {
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
      await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForFunction(() => document.querySelector('#screen-menu.is-active'), { timeout: 10000 }).catch(() => {});
      await sleep(600);
      const idle = await waitForIdle(page, 5000);
      const res = await page.evaluate(() => {
        const out = [];
        const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
        if (screens.length !== 1) out.push({ level: 'P0', type: '.screen 同时可见数量不为1', selector: '.screen', measure: 'count=' + screens.length + ' visible=' + screens.map((e) => '#' + e.id).join(',') });
        const vis = (e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden'; };
        const actions = document.querySelector('.b5-actions,.menu-actions');
        if (!actions || !vis(actions)) out.push({ level: 'P1', type: '菜单右栏不可见', selector: '.b5-actions', measure: '' });
        else { const r = actions.getBoundingClientRect(); if (r.right > innerWidth + 1 || r.left < -1) out.push({ level: 'P1', type: '菜单右栏越界', selector: '.b5-actions', measure: `${Math.round(r.left)}..${Math.round(r.right)} vw=${innerWidth}` }); }
        ['#btn-start', '#btn-continue', '#btn-demo', '#btn-saves'].forEach(sel => {
          const b = document.querySelector(sel); if (!b || !vis(b)) return;
          const r = b.getBoundingClientRect();
          if (r.height < 44) out.push({ level: 'P1', type: '菜单按钮高度<44', selector: sel, measure: `${Math.round(r.width)}x${Math.round(r.height)}` });
          if (r.right > innerWidth + 1 || r.left < -1) out.push({ level: 'P1', type: '菜单按钮越界', selector: sel, measure: `${Math.round(r.left)}..${Math.round(r.right)} vw=${innerWidth}` });
        });
        const uiScale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
        const head = document.querySelector('.b5-head,.menu-head');
        const left = document.querySelector('.b5-left,.menu-panel');
        if (head) {
          const hr = head.getBoundingClientRect();
          const hrH = hr.height / uiScale;
          if (hrH < 44 || hrH > 56) out.push({ level: 'P1', type: '菜单标题高度非48', selector: '.b5-head', measure: `${Math.round(hr.width / uiScale)}x${Math.round(hrH)} (scale ${uiScale})` });
          if (left) { const lr = left.getBoundingClientRect(); if (Math.abs(hr.left - lr.left) > 4) out.push({ level: 'P1', type: '菜单标题未左对齐', selector: '.b5-head', measure: `head=${Math.round(hr.left)} left=${Math.round(lr.left)}` }); }
        }
        const sub = document.querySelector('.b5-btn-sub');
        if (sub) { const ls = getComputedStyle(sub).letterSpacing; if (ls && ls !== 'normal' && parseFloat(ls) > 1) out.push({ level: 'P1', type: '菜单第二行字距过大', selector: '.b5-btn-sub', measure: ls }); }
        const saves = document.querySelector('#btn-saves');
        if (saves && vis(saves)) {
          const disabled = saves.disabled || saves.getAttribute('aria-disabled') === 'true' || /暂无存档/.test(saves.textContent);
          if (!disabled) out.push({ level: 'P1', type: '无档读取存档未禁用', selector: '#btn-saves', measure: saves.textContent.trim() });
        }
        if (document.documentElement.scrollWidth > innerWidth + 1) out.push({ level: 'P1', type: '主菜单横向滚动', selector: 'document', measure: `scrollWidth=${document.documentElement.scrollWidth} vw=${innerWidth}` });
        return out;
      });
      const f = path.join(B5, 'menu_' + vp.id + '.jpg');
      await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
      res.forEach(i => { i.viewport = vp.id; menuIssues.push(i); });
      console.log('MENU', vp.id, 'issues=' + res.length, path.relative(ROOT, f));
      if (!idle.idle) report.notes.push({ viewport: vp.id, scene: 'menu', note: 'waitForIdle timeout residue=' + idle.residue.join(',') });
    }
    fs.writeFileSync(path.join(B5, 'menu-report.json'), JSON.stringify({ generated: new Date().toISOString(), issues: menuIssues }, null, 2));
    console.log('MENU_SUMMARY', JSON.stringify({ count: menuIssues.length, issues: menuIssues }));
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  if (A['before-shots'] || A['after-shots']) {
    const prefix = A['after-shots'] ? 'after' : 'before';
    for (const vp of onlyVp.filter(v => [792, 915, 997].indexOf(v.width) >= 0)) {
      await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
      for (const mode of ['1v1', '5p', '8p']) {
        await page.goto(BASE + '?demo=1&freeze=play&seed=20261116&speed=0&mode=' + mode + ((A.anim === 'off' || A['no-anim']) ? '&nofx=1' : ''), { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForFunction(() => {
          const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
          return !!(s && s.game && s.game.players && s.game.players.length);
        }, { timeout: 30000 });
        await sleep(1300);
        await waitForIdle(page, 5000);
        const f = path.join(LATEST, `${prefix}_${mode}_${vp.id}.jpg`);
        try {
          await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
          console.log('SHOT', path.relative(ROOT, f));
        } catch (e) {
          report.notes.push({ viewport: vp.id, mode, note: prefix + ' shot failed: ' + e.message });
        }
      }
    }
    await browser.close();
    try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* ignore */ }
    return;
  }
  let shotIndex = 0;
  const runJudgeVps = new Set();
  for (const vp of onlyVp) {
    await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
    setPageViewport(vp);
    // 尝试 safe-area；Chrome 不支持时记录，不影响检查。
    let safeOK = false;
    try {
      const cdp = await page.createCDPSession();
      await cdp.send('Emulation.setSafeAreaInsets', { insets: { top: 24, left: 0, right: 0, bottom: 20 } });
      safeOK = true;
      await cdp.detach();
    } catch (e) { report.notes.push({ viewport: vp.id, note: 'Emulation.setSafeAreaInsets unsupported: ' + e.message }); }
    const vpres = { id: vp.id, width: vp.width, height: vp.height, safeArea: safeOK, scenes: [], p0: 0, p1: 0, p2: 0 };
    let vpShot = false;
    let vpJudgeShot = false;
    const modes = FULL_MODES.concat(MINI_MODES).filter(m => !ONLY_MODE || m === ONLY_MODE);
    for (const mode of modes) {
      const scenes = (mode === '5p' || mode === '8p')
        ? FULL_SCENES
        : (mode === '1v1' ? MINI_SCENES.concat(['central4']) : MINI_SCENES);
      // 复核8：允许按 --scene 直接跑未列入 FULL_SCENES 的定向场景（transient）。
      if (onlyScene) onlyScene.forEach((s) => { if (scenes.indexOf(s) < 0) scenes.push(s); });
      for (const scene of scenes) {
        if (onlyScene && !onlyScene.includes(scene)) continue;
        let one;
        const settingsSnap = await snapshotSettings(page);
        try {
          one = await runScene(page, vp, mode, scene, whitelist);
        } catch (e) {
          report.notes.push({ viewport: vp.id, mode, scene, note: 'scene error: ' + e.message });
          if (/detached|Target closed|Session closed/i.test(e.message)) {
            try {
              await page.close().catch(() => {});
              page = await browser.newPage();
              try { await page.setBypassServiceWorker(true); } catch (e) { /* 旧 puppeteer */ }
              try { await page.setCacheEnabled(false); } catch (e) { /* 旧 puppeteer */ }
              await installControls(page);
              await installCuts(page);
              const _goto2 = page.goto.bind(page);
              page.goto = (u, o) => _goto2(String(u) + (String(u).indexOf('?') >= 0 ? '&' : '?') + 'cb=' + Date.now() + Math.random().toString(36).slice(2, 6), o);
              page.on('pageerror', err => console.error('PAGEERROR', err.message));
              await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
              one = await runScene(page, vp, mode, scene, whitelist);
            } catch (e2) {
              report.notes.push({ viewport: vp.id, mode, scene, note: 'scene skipped after retry: ' + e2.message });
              one = { issues: [{ level: 'P1', type: '场景执行失败', selector: '', measure: e2.message, rect: null }] };
            }
          } else {
            report.notes.push({ viewport: vp.id, mode, scene, note: 'scene skipped: ' + e.message });
            one = { issues: [{ level: 'P1', type: '场景执行失败', selector: '', measure: e.message, rect: null }] };
          }
        }
        await restoreSettings(page, settingsSnap);
        if (one.idle && !one.idle.idle) report.notes.push({ viewport: vp.id, mode, scene, note: 'waitForIdle timeout residue=' + one.idle.residue.join(',') });
        vpres.scenes.push({ mode, scene, count: one.issues.length, p0: one.issues.filter(x => x.level === 'P0').length, p1: one.issues.filter(x => x.level === 'P1').length, p2: one.issues.filter(x => x.level === 'P2').length });
        one.issues.forEach(i => { i.viewport = vp.id; i.mode = mode; i.scene = scene; report.issues.push(i); });
        if (one.beadAudit && one.beadAudit.length) report.notes.push({ viewport: vp.id, mode, scene, beadAudit: one.beadAudit });
        if (one.judgeGeo) {
          runJudgeVps.add(vp.id);
          report.judgeGeo.push(Object.assign({}, one.judgeGeo, { viewport: vp.id, mode: mode, scene: scene }));
        }
        if (one.skillMatrix && one.skillMatrix.length) {
          one.skillMatrix.forEach((m) => report.skillMatrix.push(Object.assign({}, m, { viewport: vp.id, mode: mode })));
        }
        if (one.skillMore) {
          report.skillMore = report.skillMore || [];
          report.skillMore.push(Object.assign({}, one.skillMore, { viewport: vp.id, mode: mode, scene: scene }));
        }
        if (!vpShot && !A['no-shot']) {
          try {
            fs.mkdirSync(TMP_OUT, { recursive: true });
            await page.screenshot({ path: path.join(TMP_OUT, `full_${vp.id}.jpg`), type: 'jpeg', quality: 70, fullPage: false });
            vpShot = true;
            if (HIGH_RES_IDS.indexOf(vp.id) >= 0) {
              const B8 = path.join(OUT, 'b8'); fs.mkdirSync(B8, { recursive: true });
              const hf = path.join(B8, 'highres_' + vp.id + '.png');
              await page.screenshot({ path: hf, type: 'png', fullPage: false });
              report.highres = report.highres || []; report.highres.push({ viewport: vp.id, path: path.relative(ROOT, hf) });
            }
            const SHOT8 = { '997x448': '8x_mobile_997x448.png', '1067x480': '8x_mobile_1067x480.png', '1280x576': '8x_mobile_1280x576.png', '1280x800': '8x_tablet_1280x800.png', '1376x1032': '8x_tablet_1376x1032.png', '1600x720': '8x_tablet_1600x720.png' };
            if (SHOT8[vp.id]) {
              const B8F = path.join(OUT, 'b8f'); fs.mkdirSync(B8F, { recursive: true });
              const sf = path.join(B8F, SHOT8[vp.id]);
              await page.screenshot({ path: sf, type: 'png', fullPage: false });
              report.shots8 = report.shots8 || []; report.shots8.push({ viewport: vp.id, path: path.relative(ROOT, sf) });
            }
          } catch (e) { report.notes.push({ viewport: vp.id, note: 'screenshot failed: ' + e.message }); }
        }
        if (!A['no-shot'] && HIGH_RES_IDS.indexOf(vp.id) >= 0 && scene === 'judge' && !vpJudgeShot) {
          const B8 = path.join(OUT, 'b8'); fs.mkdirSync(B8, { recursive: true });
          const jf = path.join(B8, 'judge_' + vp.id + '.png');
          try { await page.screenshot({ path: jf, type: 'png', fullPage: false }); vpJudgeShot = true; report.judgeShots = report.judgeShots || []; report.judgeShots.push({ viewport: vp.id, path: path.relative(ROOT, jf) }); } catch (e) { report.notes.push({ viewport: vp.id, scene, note: 'judge shot failed: ' + e.message }); }
        }
        for (const it of one.issues.filter(x => x.level === 'P0' || x.level === 'P1')) {
          if (A['no-shot'] || !it.rect) continue;
          const clip = { x: Math.max(0, it.rect.left - 40), y: Math.max(0, it.rect.top - 40), width: Math.min(vp.width, it.rect.width + 80), height: Math.min(vp.height, it.rect.height + 80) };
          if (clip.width < 1 || clip.height < 1) continue;
          const f = path.join(LATEST, `issue_${vp.id}_${++shotIndex}.jpg`);
          try { await page.screenshot({ path: f, type: 'jpeg', quality: 70, clip }); it.screenshot = path.relative(ROOT, f); } catch (e) { /* ignore */ }
        }
        // 第三轮 seat-max 截图：792/997/1280 三视口
        if (!A['no-shot'] && mode === '8p' && scene.indexOf('seatmax') === 0 && [792, 997, 1280].indexOf(vp.width) >= 0) {
          const f = path.join(LATEST, `seatmax_${scene.replace('seatmax_', '')}_${vp.id}.jpg`);
          try {
            await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
            report.seatmax.push({ viewport: vp.id, scene, path: path.relative(ROOT, f) });
          } catch (e) { report.notes.push({ viewport: vp.id, scene, note: 'seatmax shot failed: ' + e.message }); }
        }
        // 任务3校准：8p 出牌/技能描述/武将介绍 各 1 张人工抽查图
        if (!A['no-shot'] && mode === '8p' && ['play5', 'skilldesc', 'intro'].indexOf(scene) >= 0) {
          const f = path.join(LATEST, `audit_${vp.id}_${scene}.jpg`);
          try {
            await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
            report.audits.push({ viewport: vp.id, scene, path: path.relative(ROOT, f) });
          } catch (e) { report.notes.push({ viewport: vp.id, scene, note: 'audit shot failed: ' + e.message }); }
        }
      }
    }
    vpres.p0 = report.issues.filter(x => x.viewport === vp.id && x.level === 'P0').length;
    vpres.p1 = report.issues.filter(x => x.viewport === vp.id && x.level === 'P1').length;
    vpres.p2 = report.issues.filter(x => x.viewport === vp.id && x.level === 'P2').length;
    report.viewports.push(vpres);
    console.log('VIEWPORT', vp.id, 'P0=' + vpres.p0, 'P1=' + vpres.p1, 'P2=' + vpres.p2);
  }
  // 同一选择器/级别/类型在不同场景重复命中只保留一条，附 scenes/count；报告体积与验收口径都以去重后为准。
  const rawIssues = report.issues;
  const groups = new Map();
  rawIssues.forEach(i => {
    const key = [i.level, i.type, i.viewport, i.selector].join('||');
    if (!groups.has(key)) groups.set(key, Object.assign({}, i, { scenes: [], count: 0, measures: [] }));
    const g = groups.get(key);
    if (g.scenes.indexOf(i.scene) < 0) g.scenes.push(i.scene);
    if (i.mode && g.scenes.indexOf(i.mode + '/' + i.scene) < 0) g.scenes.push(i.mode + '/' + i.scene);
    g.count += 1;
    if (g.measures.length < 3 && g.measures.indexOf(i.measure) < 0) g.measures.push(i.measure);
  });
  report.rawCount = rawIssues.length;
  report.issues = Array.from(groups.values());
  for (const vp of report.viewports) {
    vp.p0 = report.issues.filter(i => i.viewport === vp.id && i.level === 'P0').length;
    vp.p1 = report.issues.filter(i => i.viewport === vp.id && i.level === 'P1').length;
    vp.p2 = report.issues.filter(i => i.viewport === vp.id && i.level === 'P2').length;
  }
  const outFile = path.join(LATEST, 'layout-report.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  await browser.close();
  // 复核8 X5：full_*.jpg 只是每次运行的中间帧，写到 out/tmp/ 并在结束时删除。
  try { fs.readdirSync(TMP_OUT).filter((f) => /^full_.*\.jpg$/.test(f)).forEach((f) => fs.rmSync(path.join(TMP_OUT, f), { force: true })); } catch (e) { /* ignore */ }
  try { fs.rmSync(PROFILE, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch (e) { /* Chrome may still hold profile */ }
  const judgeVps = Array.from(new Set((report.judgeGeo || []).map(g => g.viewport)));
  console.log('JUDGE_COVERAGE', JSON.stringify({
    ran: runJudgeVps.size, targeted: onlyVp.length, complete: runJudgeVps.size === onlyVp.length,
    ranViewports: Array.from(runJudgeVps),
    reportCount: judgeVps.length, total: VIEWPORTS.length, reportViewports: judgeVps,
    missingInReport: VIEWPORTS.map(v => v.id).filter(id => judgeVps.indexOf(id) < 0),
    records: (report.judgeGeo || []).length,
  }));
  const bad = report.issues.filter(x => x.level === 'P0' || x.level === 'P1');
  console.log('SUMMARY', JSON.stringify({ viewports: report.viewports.map(v => ({ id: v.id, P0: v.p0, P1: v.p1, P2: v.p2 })), P0: bad.filter(x => x.level === 'P0').length, P1: bad.filter(x => x.level === 'P1').length, P2: report.issues.filter(x => x.level === 'P2').length }));
  console.log('REPORT', path.relative(ROOT, outFile));
  if (bad.length) {
    console.log('FIRST_ISSUES', '(deduped ' + bad.length + ' / raw ' + report.rawCount + ')');
    const list = A.explain ? bad : bad.slice(0, 80);
    list.forEach(i => console.log(i.level, i.type, i.viewport, i.mode, i.scene, i.selector, i.measure, i.text ? ('| ' + i.text.slice(0, 60)) : ''));
    process.exitCode = 1;
  } else {
    console.log('NO_P0_P1', 'raw=' + report.rawCount);
  }
}

/* ---------- 选将界面场景（b8g / 1.0.8 收尾2 任务 1.9） ----------
 * 断言：卡片完整可见或可滚到、描述不硬切、文字 >= 12px、底部三按钮完整可点。
 * 独立于对局流程，直接以 ?screen=select 进入，不依赖 freeze/play 请求。
 */
async function runSelectScene(page, vp, animOff, opts) {
  opts = opts || {};
  const issues = [];
  const push = (level, type, selector, measure) => issues.push({ level, type, selector, measure: measure || '', rect: null });
  const seed = opts.seed || 20261119;
  const mode = opts.mode || '8p';
  const q = ['screen=select', 'seed=' + seed, 'mode=' + encodeURIComponent(mode)];
  if (opts.dual) q.push('dual=1');
  if (opts.dualGod) q.push('dualGod=1');
  if (opts.packs && opts.packs.length) q.push('packs=' + encodeURIComponent(opts.packs.join(',')));
  const url = BASE + '?' + q.join('&') + (animOff ? '&nofx=1' : '');
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('#general-row .gcard', { timeout: 15000 });
  await sleep(400);
  let idle = await waitForIdle(page, 4000);
  // 主公两步：第一步选一张并确定，进入第二步副将候选
  if (opts.state === 'lord-sub') {
    await page.evaluate(() => { const c = document.querySelector('#general-row .gcard'); if (c) c.click(); });
    await sleep(180);
    const entered = await page.evaluate(() => {
      const b = document.getElementById('btn-general-confirm');
      if (!b || b.disabled) return false;
      b.click(); return true;
    });
    if (!entered) push('P1', '主公第二步：第一步卡片/确定按钮不可用', '#btn-general-confirm', '');
    try {
      await page.waitForFunction(() => {
        const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
        return !!(s && s.pending && s.pending.req && s.pending.req.dualStep === 'sub');
      }, { timeout: 10000 });
    } catch (e) { push('P1', '主公第二步请求未出现', '#general-row', String(e.message || e)); }
    await sleep(320);
    idle = await waitForIdle(page, 4000);
  }
  // 禁配态：注入一组必含禁配组合的候选，点第一张后让其余卡显示禁用原因
  if (opts.state === 'ban') {
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      const all = Object.keys(SGS_DATA.GENERALS || {}).map((k) => SGS_DATA.GENERALS[k]).filter((x) => x && x.name && Array.isArray(x.skills));
      const by = (n) => all.find((x) => x.name === n);
      const taken = (g.takenPersons && g.takenPersons(me)) || new Set();
      const pairs = (SGS_DATA.DUAL_BAN && SGS_DATA.DUAL_BAN.forbidden) || [];
      const pair = pairs.find((p) => p && by(p[0]) && by(p[1]) && !taken.has(p[0]) && !taken.has(p[1])) || ['刘备', '陆逊'];
      const cands = [by(pair[0]), by(pair[1]), by('关羽'), by('张飞'), by('赵云')].filter(Boolean);
      SGS_UI.request({ type: 'chooseGeneral', player: me, candidates: cands, dual: true, count: 2, reason: '禁配态布局自检' }, function () {});
    });
    await sleep(320);
    await page.evaluate(() => { const c = document.querySelectorAll('#general-row .gcard')[0]; if (c) c.click(); });
    await sleep(260);
  }

  const r = await page.evaluate(() => {
    const out = { cards: 0, issues: [], more: null, fonts: [], buttons: {} };
    const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
    if (screens.length !== 1) out.issues.push(['P0', '.screen 同时可见数量不为1', '.screen', 'count=' + screens.length + ' visible=' + screens.map((e) => '#' + e.id).join(',')]);
    const scroll = document.getElementById('select-scroll');
    const grid = document.getElementById('general-row');
    const cards = [...document.querySelectorAll('#general-row .gcard')];
    out.cards = cards.length;
    if (!scroll || !grid) { out.issues.push(['P0', '选将结构缺失', '#select-scroll', '']); return out; }
    const sr = scroll.getBoundingClientRect();
    // 1) 卡片必须完整可见，或滚动容器可滚到
    const canScroll = scroll.scrollHeight > scroll.clientHeight + 1;
    cards.forEach((c, i) => {
      const b = c.getBoundingClientRect();
      if (b.height < 110 - 0.5) out.issues.push(['P1', '卡片高度<110', '.gcard#' + i, Math.round(b.height) + 'px']);
      if (b.width < 120) out.issues.push(['P1', '卡片宽度过窄', '.gcard#' + i, Math.round(b.width) + 'px']);
      const fullyIn = b.top >= sr.top - 1 && b.bottom <= sr.bottom + 1;
      if (!fullyIn && !canScroll) out.issues.push(['P1', '卡片被裁且不可滚', '.gcard#' + i,
        `card=${Math.round(b.top)}..${Math.round(b.bottom)} box=${Math.round(sr.top)}..${Math.round(sr.bottom)}`]);
    });
    // 7.3 平板竖版：候选超过 5 张时要么一屏放下，要么可滚且带「还有 N 张」提示
    out.role = (document.getElementById('select-role') || {}).textContent || '';
    const tabletVertical = innerWidth >= 1100 && innerHeight >= 641;
    out.tabletVertical = tabletVertical;
    if (tabletVertical && cards.length > 5) {
      const notIn = cards.filter((c) => {
        const b = c.getBoundingClientRect();
        return b.top < sr.top - 1 || b.bottom > sr.bottom + 1 || b.left < sr.left - 1 || b.right > sr.right + 1;
      }).length;
      out.cardsNotIn = notIn;
      if (notIn > 0) {
        const moreEl = document.getElementById('select-more');
        const hintVisible = !!(moreEl && !moreEl.hidden && getComputedStyle(moreEl).display !== 'none' && getComputedStyle(moreEl).visibility !== 'hidden');
        if (!canScroll) out.issues.push(['P1', '平板选将候选被裁且不可滚', '.gcard', `notIn=${notIn}/${cards.length} scroll=no`]);
        else if (!hintVisible) out.issues.push(['P1', '平板选将候选需滚动但无提示', '#select-more', `notIn=${notIn}/${cards.length}`]);
      }
    }
    // 2) 描述不能被硬切：必须有 line-clamp，或内容本身放得下
    cards.forEach((c, i) => {
      const sk = c.querySelector('.gc-skills');
      if (!sk) return;
      const cs = getComputedStyle(sk);
      const clamp = cs.webkitLineClamp;
      const clipped = sk.scrollHeight > sk.clientHeight + 1;
      const clamped = clamp && clamp !== 'none' && clamp !== '0';
      if (clipped && !clamped) out.issues.push(['P0', '技能描述硬切（无省略号）', '.gcard#' + i + ' .gc-skills',
        `scrollH=${sk.scrollHeight} clientH=${sk.clientHeight} clamp=${clamp}`]);
      if (cs.maxHeight !== 'none' && parseFloat(cs.maxHeight) > 0 && !clamped) {
        out.issues.push(['P2', '描述被 max-height 裁剪', '.gcard#' + i + ' .gc-skills', 'maxH=' + cs.maxHeight]);
      }
    });
    // 3) 所有可见文字 >= 12px
    const textEls = [...document.querySelectorAll('#general-row .gcard *, .sel-head *, .sel-foot *')];
    const seen = new Set();
    textEls.forEach(el => {
      if (!el.childNodes.length) return;
      const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length);
      if (!hasText) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const fs = parseFloat(cs.fontSize);
      const key = el.className + '|' + fs;
      if (seen.has(key)) return;
      seen.add(key);
      if (fs < 12 - 0.01) out.issues.push(['P1', '文字<12px', el.className || el.tagName, fs + 'px']);
    });
    // 4) 底部三按钮：完整可见、高度 >=44、可点
    const btnIds = ['btn-select-back', 'btn-swap-candidates', 'btn-general-confirm'];
    btnIds.forEach(id => {
      const b = document.getElementById(id);
      if (!b) { out.issues.push(['P0', '底部按钮缺失', '#' + id, '']); return; }
      const r2 = b.getBoundingClientRect();
      // 切换主副只在普通双将选满两张时出现；两步选将/未选满时隐藏是设计行为。
      if (id === 'btn-swap-candidates' && (b.hidden || r2.width < 1 || r2.height < 1 || getComputedStyle(b).display === 'none')) {
        out.buttons[id] = { hidden: true };
        return;
      }
      out.buttons[id] = { w: Math.round(r2.width), h: Math.round(r2.height), disabled: !!b.disabled };
      if (r2.height < 44 - 0.5) out.issues.push(['P1', '按钮高度<44', '#' + id, Math.round(r2.height) + 'px']);
      if (r2.left < -1 || r2.right > innerWidth + 1 || r2.top < -1 || r2.bottom > innerHeight + 1) {
        out.issues.push(['P1', '按钮越界', '#' + id, `${Math.round(r2.left)},${Math.round(r2.top)} ${Math.round(r2.width)}x${Math.round(r2.height)}`]);
      }
      const cx = r2.left + r2.width / 2, cy = r2.top + r2.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || !(hit === b || b.contains(hit))) out.issues.push(['P1', '按钮被遮挡/不可点', '#' + id, hit ? hit.className || hit.tagName : 'null']);
    });
    if (document.getElementById('btn-select-back')) {
      const bk = document.getElementById('btn-select-back').getBoundingClientRect();
      if (bk.width < 88 - 0.5) out.issues.push(['P1', '返回按钮宽度<88', '#btn-select-back', Math.round(bk.width) + 'px']);
    }
    // 5) 「还有 N 张」提示与滚动状态一致（复核12 F2/UI-01 新口径）：
    //    N 只数「当前滚动位置下完全看不见、且还在下方/右侧未出现」的候选；
    //    部分露出不算、已滚到视口上方/左侧的不算；全部可见或滚到底 → 隐藏。
    const more = document.getElementById('select-more');
    if (more) {
      const want = cards.filter((c) => {
        const b = c.getBoundingClientRect();
        if (!(b.width > 1 && b.height > 1)) return false;
        return b.top >= sr.bottom - 1 || b.left >= sr.right - 1;
      }).length;
      out.more = { hidden: more.hidden, text: more.textContent.trim(), want: want, clippedCards: want, canScroll: canScroll };
      if (!more.hidden && !canScroll) out.issues.push(['P2', '提示还有N张但不可滚', '#select-more', more.textContent.trim()]);
      if (canScroll && want > 0 && more.hidden) out.issues.push(['P2', '可滚动但无「还有N张」提示', '#select-more', 'want=' + want + '/' + cards.length]);
      if (want === 0 && !more.hidden) out.issues.push(['P2', '全部候选可见但仍显示「还有N张」', '#select-more', more.textContent.trim()]);
      if (!more.hidden) {
        const nEl = document.getElementById('select-more-n');
        const n = nEl ? Number(nEl.textContent) : NaN;
        if (n !== want) out.issues.push(['P2', '还有N张计数不符', '#select-more-n', 'shown=' + (nEl ? nEl.textContent : '?') + ' want=' + want]);
      }
    }
    out.banReasons = Array.from(document.querySelectorAll('#general-row .gcard .gc-disabled-reason')).filter((e) => {
      const cs = getComputedStyle(e), b = e.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && b.width > 1 && b.height > 1;
    }).map((e) => String(e.textContent || '').trim());
    return out;
  });

  r.issues.forEach(([level, type, sel, measure]) => push(level, type, sel, measure));
  // V4（复核3）：角标/禁用原因矩形 vs 技能描述各行（Range.getClientRects），7 视口都跑。
  // 用 SGS_UI.request 注入一组真实武将（刘备 / 神关羽 / 陆逊 / 关羽）分别制造
  // 「主将角标」「副将角标」「神将只能做副将」「与刘备禁配」四种标签。
  const auditTagRects = () => {
    const out = [];
    const cards = Array.from(document.querySelectorAll('#general-row .gcard'));
    let tagCount = 0;
    cards.forEach((c, i) => {
      const cr = c.getBoundingClientRect();
      const tags = Array.from(c.querySelectorAll('.gc-picked-mark,.gc-disabled-reason')).filter((t) => {
        const cs = getComputedStyle(t), tr = t.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01 && tr.width > 1 && tr.height > 1;
      });
      tagCount += tags.length;
      let lines = [];
      const desc = c.querySelector('.gc-skills');
      if (desc) {
        const range = document.createRange();
        range.selectNodeContents(desc);
        const box = desc.getBoundingClientRect();
        // -webkit-line-clamp 只裁显示，Range 仍会返回被裁掉的行框；只取完全落在描述可见框内的行，
        // 否则会把「标签下方被裁掉的隐藏行」当成可见描述，误报标签压字。
        lines = Array.from(range.getClientRects()).filter((x) => x.width > 1 && x.height > 1 &&
          x.top >= box.top - 0.5 && x.bottom <= box.bottom + 0.5);
      }
      tags.forEach((t) => {
        const tr = t.getBoundingClientRect();
        const label = String(t.textContent || '').trim().slice(0, 12);
        const fmt = (x) => [x.left, x.top, x.right, x.bottom].map((v) => Math.round(v)).join(',');
        if (tr.left < cr.left - 0.5 || tr.right > cr.right + 0.5 || tr.top < cr.top - 0.5 || tr.bottom > cr.bottom + 0.5) {
          out.push(['P1', '角标/禁用原因超出卡片', '.gcard#' + i, label + ' tag=' + fmt(tr) + ' card=' + fmt(cr)]);
        }
        const hit = lines.find((lr) => tr.left < lr.right - 0.5 && tr.right > lr.left + 0.5 && tr.top < lr.bottom - 0.5 && tr.bottom > lr.top + 0.5);
        if (hit) out.push(['P1', '角标/禁用原因压技能描述', '.gcard#' + i, label + ' tag=' + fmt(tr) + ' line=' + fmt(hit)]);
      });
    });
    return { issues: out, cards: cards.length, tags: tagCount };
  };
  // 截图在状态断言之后、V4 注入之前拍，保证画面就是被检测的那一态。
  let shotPath = '';
  if (opts.shot && !A['no-shot']) {
    const cond = await page.evaluate(() => {
      const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
      const live = (sel) => Array.from(document.querySelectorAll(sel)).filter((e) => {
        const r = e.getBoundingClientRect(), c = getComputedStyle(e);
        return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
      }).length;
      return { screens: screens.map((e) => e.id), cards: document.querySelectorAll('#general-row .gcard').length, toast: live('.toast'), banner: live('.phase-banner.is-on') };
    });
    const okShot = idle.idle && cond.screens.length === 1 && cond.screens[0] === 'screen-select' && cond.cards > 0 && !cond.toast && !cond.banner;
    if (!okShot) {
      push('P1', '选将截图条件不满足', '#screen-select', JSON.stringify({ idle: idle.idle, cond }));
    } else {
      const f = path.join(LATEST, 'r6_select_' + (opts.state || 'base') + '_' + vp.id + '.jpg');
      await page.screenshot({ path: f, type: 'jpeg', quality: 70, fullPage: false });
      shotPath = path.relative(ROOT, f);
      console.log('SELECT_SHOT', shotPath);
    }
  }
  let v4a = { issues: [], cards: r.cards, tags: 0 }, v4b = { issues: [], cards: r.cards, tags: 0 }, v4c = { issues: [], cards: r.cards, tags: 0 };
  if (!opts.noV4) {
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
      const all = Object.keys(SGS_DATA.GENERALS || {}).map((k) => SGS_DATA.GENERALS[k]).filter((x) => x && x.name && Array.isArray(x.skills));
      const by = (n) => all.find((x) => x.name === n);
      const cands = [by('刘备'), by('神关羽') || by('神吕布'), by('陆逊'), by('关羽')].filter(Boolean);
      SGS_UI.request({ type: 'chooseGeneral', player: me, candidates: cands, dual: true, count: 2, reason: 'V4 布局自检' }, function () {});
    });
    await sleep(320);
    v4a = await page.evaluate(auditTagRects);
    await page.evaluate(() => { const c = document.querySelectorAll('#general-row .gcard')[0]; if (c) c.click(); });
    await sleep(240);
    v4b = await page.evaluate(auditTagRects);
    await page.evaluate(() => { const cs = document.querySelectorAll('#general-row .gcard'); if (cs[3]) cs[3].click(); });
    await sleep(240);
    v4c = await page.evaluate(auditTagRects);
    [v4a, v4b, v4c].forEach((x, idx) => x.issues.forEach(([level, type, sel, measure]) => push(level, type, sel, 'phase=' + 'ABC'[idx] + ' ' + measure)));
    if (!v4a.tags && !v4b.tags && !v4c.tags) push('P1', 'V4 取证未出现角标/禁用原因', '#general-row', 'A/B/C 三态均无可见标签');
    console.log('SELECT_V4', vp.id, JSON.stringify({ cards: v4a.cards, tags: [v4a.tags, v4b.tags, v4c.tags] }));
  }
  // 7.3 场景自检：种子必须落在主公身份，候选数量不能退化成普通 5 张
  if (opts.lord && !/主公/.test(r.role || '')) push('P1', '选将场景不是主公', '#select-role', String(r.role || '').trim());
  if (opts.expectMin && r.cards < opts.expectMin) push('P1', '候选数不足', '#general-row', 'cards=' + r.cards);
  if (opts.expectCards != null && r.cards !== opts.expectCards) push('P1', '候选数不符', '#general-row', 'cards=' + r.cards + ' want=' + opts.expectCards);
  if (opts.state === 'ban') {
    const bans = r.banReasons || [];
    if (!bans.some((x) => /禁配/.test(x))) push('P1', '禁配态未显示「与X禁配」', '#general-row', JSON.stringify(bans));
  }
  return { issues, idle, shotPath, banReasons: r.banReasons || [], select: { cards: r.cards, role: String(r.role || '').trim(), more: r.more, cardsNotIn: r.cardsNotIn, tabletVertical: r.tabletVertical, v4Tags: [v4a.tags, v4b.tags, v4c.tags] } };
}

/* 复核10 U2：翻面场景必须能自己跑到牌桌。历史实现依赖 ?demo=1&freeze=play 由 demoAgent 替人类
 * 自动选将；选将流程改动后 demo 可能停在 screen-select（#seats 为空 → audit.count=0，被误报成
 * 「截图条件不满足」）。这里把选将按真实 UI 点完（点一张可用卡 → 确定；双将/两步按需要再点一张），
 * 直到 #screen-game.is-active 且 #seats 有座位。只点界面上真实存在的卡片，不注入/伪造选将结果。 */
async function finishDraftIfNeeded(page, maxSteps) {
  const steps = maxSteps || 16;
  for (let i = 0; i < steps; i++) {
    const st = await page.evaluate(() => {
      const act = (id) => { const el = document.getElementById(id); return !!(el && el.classList.contains('is-active')); };
      return {
        game: act('screen-game'), select: act('screen-select'),
        seats: document.querySelectorAll('#seats .seat').length,
        cards: document.querySelectorAll('#general-row .gcard').length,
      };
    });
    if (st.game && st.seats > 0) return { ok: true, steps: i, seats: st.seats };
    if (!st.select) { await sleep(500); continue; }
    if (!st.cards) { await sleep(500); continue; } // 等待「等待主公选将」等态自己过去
    const picked = await page.evaluate(() => {
      const usable = Array.from(document.querySelectorAll('#general-row .gcard')).filter((c) =>
        !c.disabled && !c.classList.contains('is-disabled') && !c.classList.contains('is-taken') &&
        !c.classList.contains('is-banned') && !c.classList.contains('is-same-person') && !c.classList.contains('is-locked'));
      if (!usable.length) return 0;
      usable[0].click();
      const btn = document.getElementById('btn-general-confirm');
      if (btn && btn.disabled && usable[1]) { usable[1].click(); } // 双将 5 选 2：再点一张才允许确定
      return usable.length;
    });
    await sleep(250);
    if (!picked) { await sleep(400); continue; }
    await page.evaluate(() => { const b = document.getElementById('btn-general-confirm'); if (b && !b.disabled) b.click(); });
    await sleep(450);
  }
  const st = await page.evaluate(() => {
    const el = document.getElementById('screen-game');
    return { game: !!(el && el.classList.contains('is-active')), seats: document.querySelectorAll('#seats .seat').length };
  });
  return { ok: !!(st.game && st.seats > 0), steps: steps, seats: st.seats };
}

/* 复核6 Y1：翻面场景。用曹仁【据守】真实触发 p.flipped（不直接改 p.flipped），
 * 再断言牌背只盖立绘、珠子/名字条在牌背之上、DOM 里没有第二处「翻面」文字。
 * 对照组：把牌背 z-index 临时提到 12，珠子命中检测必须报错。 */
async function runFlipScene(page, vp, state, opts) {
  opts = opts || {};
  setPageViewport(vp);
  const mode = state === 'dual' ? '5p' : '8p';
  const dual = state === 'dual' ? 1 : 0;
  const seed = 3;
  const url = BASE + '?demo=1&freeze=play&mode=' + mode + '&seed=' + seed + '&speed=0&nofx=1' + (dual ? '&dual=1' : '');
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => {
    const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
    return !!(s && s.game && s.game.players && s.game.players.length);
  }, { timeout: 25000 });
  await sleep(700);
  // 复核10 U2：demo 可能停在选将页，先按真实 UI 把选将点完，否则 #seats 为空 → count=0 假失败。
  const draft = await finishDraftIfNeeded(page);
  if (!draft.ok) {
    const why = '选将未完成：#seats=' + draft.seats + '，翻面场景无法进入牌桌';
    return { issues: [['draft', why]], setup: { ok: false, why: why }, idle: false, count: 0, states: [], control: null, shotPath: '' };
  }
  await sleep(300);
  /* 复核12 E4：全场武将名（含双将副将）不重复，且势力珠与主将势力一致。
     目标仍用曹仁【据守】真实翻面；主将固定曹仁、双将副将固定马超（群），
     这样势力珠必须显示主将的「魏」而不是副将的「群」，能真正验证取势口径。
     其余座位从固定去重池按座位顺序发放，池内不含曹仁/马超，保证任何视口/场景全家不重名。 */
  const setup = await page.evaluate(async (state, e4Control) => {
    const s = SGS_UI._state(), g = s.game;
    const all = Object.keys(SGS_DATA.GENERALS).map((k) => SGS_DATA.GENERALS[k]).filter((x) => x && x.name);
    const byName = (n) => all.find((x) => x.name === n) || null;
    const caoren = byName('曹仁');
    const target = state === 'self' ? g.players[g.humanSeat] : g.players.find((x) => !x.isHuman && x.alive);
    if (!target || !caoren) return { ok: false, why: 'no target/caoren' };
    const POOL = ['刘备', '关羽', '张飞', '赵云', '诸葛亮', '黄月英', '曹操', '司马懿', '夏侯惇', '张辽', '许褚', '郭嘉', '甄姬', '孙权', '甘宁', '吕蒙', '黄盖', '周瑜', '大乔', '陆逊', '华佗', '吕布', '貂蝉', '袁绍', '华雄', '张角'];
    const pool = POOL.map(byName).filter(Boolean);
    if (!pool.length) return { ok: false, why: 'no fixture pool' };
    let pi = 0;
    const next = () => pool[(pi++) % pool.length];
    g.players.forEach((q) => {
      if (q === target) return;
      q.general = next();
      q.secondGeneral = state === 'dual' ? next() : null;
      q.kingdom = q.general.kingdom;
      q.skills = [];
    });
    target.general = caoren;
    target.kingdom = caoren.kingdom;
    target.secondGeneral = state === 'dual' ? byName('马超') : null;
    if (state === 'dual' && !target.secondGeneral) return { ok: false, why: 'no machao' };
    target.skills = ['jushou'];
    target.flipped = false;
    target.flags = target.flags || {};
    if (state !== 'dual') { target.maxHp = 4; target.hp = 4; }
    // E4 对照组：故意把另一个座位的主将也改成曹仁，断言必须报「全场武将名重复」。
    if (e4Control) {
      const other = g.players.find((x) => x !== target && x.alive && x.general);
      if (other) { other.general = caoren; other.kingdom = caoren.kingdom; }
    }
    const origAsk = g.ask, origOpt = g.askOption;
    g.ask = async () => null;
    g.askOption = async (_p, text) => (/据守/.test(String(text || '')) ? 'yes' : null);
    try { await g.phaseEnd(target); } finally { g.ask = origAsk; g.askOption = origOpt; g.setPaused(true); }
    // 冻结后给一个稳定的顶栏提示，避免截图停在 AI「思考中」；翻面结果不因此改变。
    g.phase = 'play'; g.currentSeat = g.humanSeat;
    SGS_UI.render(g);
    return {
      ok: true, seat: target.seat, isHuman: !!target.isHuman, flipped: !!target.flipped,
      dual: !!target.secondGeneral, general: target.general.name, second: target.secondGeneral && target.secondGeneral.name,
      control: !!e4Control,
      table: g.players.map((q) => ({ seat: q.seat, main: q.general && q.general.name, sub: q.secondGeneral && q.secondGeneral.name, kingdom: q.kingdom, mainKingdom: q.general && q.general.kingdom })),
    };
  }, state, !!A['e4-control']);
  // 等阶段大字退场；翻面状态本身保持。
  await sleep(2600);
  // 翻面由真实【据守】触发，技能横幅/阶段大字退场时间有抖动：等不到空闲就再等一轮，
  // 仍不空闲才判失败（并把残留选择器写进证据，避免「刚好差 100ms」被记成截图失败）。
  let idle = await waitForIdle(page, 6000);
  if (!idle.idle) { await sleep(1200); idle = await waitForIdle(page, 8000); }
  const audit = await page.evaluate(() => {
    const issues = [];
    const live = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect(), c = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01;
    };
    const hitInside = (el, art) => {
      if (!live(el)) return { ok: false, hit: 'hidden' };
      const r = el.getBoundingClientRect();
      let x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (art) {
        // 珠子骑在座位外沿，中心可能落在立绘外；取珠子与立绘的交集中心，才能真正测到「牌背压珠」。
        const a = art.getBoundingClientRect();
        const ix = Math.max(r.left, a.left), iy = Math.max(r.top, a.top);
        const ax = Math.min(r.right, a.right), ay = Math.min(r.bottom, a.bottom);
        if (ax > ix + 1 && ay > iy + 1) { x = (ix + ax) / 2; y = (iy + ay) / 2; }
      }
      const hit = document.elementFromPoint(x, y);
      return { ok: !!(hit && (hit === el || el.contains(hit))), hit: hit ? (hit.className || hit.tagName) : 'null', point: [Math.round(x), Math.round(y)] };
    };
    const items = [];
    document.querySelectorAll('#seats .seat.is-flipped').forEach((root) => items.push({ kind: 'seat', root, art: root.querySelector('.seat-art'), role: root.querySelector('.seat-role'), king: root.querySelector('.seat-kingdom'), name: root.querySelector('.seat-name') }));
    const mp = document.getElementById('me-portrait');
    if (mp && mp.classList.contains('is-flipped')) items.push({ kind: 'me', root: mp, art: document.getElementById('me-art'), role: mp.querySelector('.pf-role'), king: mp.querySelector('.pf-kingdom'), name: mp.querySelector('.pf-name') });
    const states = [];
    items.forEach((it) => {
      const label = it.kind + ':' + (it.root.dataset.seat != null ? 'seat' + it.root.dataset.seat : 'me');
      const st = { label, kind: it.kind, dual: it.root.classList.contains('seat-dual') || it.root.classList.contains('is-dual-human'), name: it.name ? it.name.textContent.trim() : '', issues: [] };
      st.nameRect = it.name ? (function () { const r = it.name.getBoundingClientRect(); return { x: +r.left.toFixed(2), y: +r.top.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }; })() : null;
      const subEl = it.name ? it.name.querySelector('.seat-sub-name,.pf-sub-name') : null;
      st.subRect = subEl ? (function () { const r = subEl.getBoundingClientRect(); return { x: +r.left.toFixed(2), y: +r.top.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }; })() : null;
      st.nameColors = (function () {
        if (!it.name) return [];
        const arr = [{ role: 'main', color: getComputedStyle(it.name).color }];
        const sub = it.name.querySelector('.seat-sub-name,.pf-sub-name');
        if (sub) arr.push({ role: 'sub', color: getComputedStyle(sub).color });
        return arr;
      })();
      const pseudo = it.kind === 'me' ? '::before' : '::after';
      const cs = getComputedStyle(it.art, pseudo);
      st.pseudo = { z: cs.zIndex, bg: cs.backgroundImage, content: cs.content, w: cs.width, h: cs.height };
      if (!/fanmian_card\.png/.test(cs.backgroundImage)) st.issues.push('牌背不是 fanmian_card：' + cs.backgroundImage.slice(0, 80));
      if (parseInt(cs.zIndex, 10) > 1) st.issues.push('牌背 z-index=' + cs.zIndex + '，应不高于 1');
      const artRect = it.art.getBoundingClientRect();
      if (cs.width && parseFloat(cs.width) > 0 && Math.abs(parseFloat(cs.width) - artRect.width) > 2) st.issues.push('牌背宽度未覆盖立绘：' + cs.width + '/' + artRect.width);
      [['identity', it.role], ['kingdom', it.king]].forEach(([kind, el]) => {
        const h = hitInside(el, it.art);
        st[kind + 'Hit'] = h.hit;
        if (!h.ok) st.issues.push((kind === 'identity' ? '身份珠' : '势力珠') + '中心命中 ' + h.hit + '，不是珠子本身');
      });
      if (!live(it.name)) st.issues.push('名字条不可见');
      else if (!String(it.name.textContent || '').trim()) st.issues.push('名字条为空');
      // 名字条必须真的在最上层：3 个采样点用 elementsFromPoint 取命中栈，名字条要在栈里，
      // 且栈中位于它上方的不透明/渐变遮挡层数量为 0（透明描边层 .seat-veil/.seat-frame 不算）。
      if (live(it.name) && String(it.name.textContent || '').trim()) {
        // 采样点取「文字紧框」（Range）而不是整条矩形：手牌数角标本来就叠在名字条右端（座位内信息层），
        // 采条边会误报；文字紧框内的点被盖住才是真的遮字。
        const range = document.createRange();
        range.selectNodeContents(it.name);
        let nr = range.getBoundingClientRect();
        if (!(nr.width > 1 && nr.height > 1)) nr = it.name.getBoundingClientRect();
        const pts = [
          [nr.left + Math.min(6, nr.width * 0.25), nr.top + nr.height / 2],
          [nr.left + nr.width / 2, nr.top + nr.height / 2],
          [nr.right - Math.min(6, nr.width * 0.25), nr.top + nr.height / 2],
        ];
        const cls = (e) => String((e && e.className) || (e && e.tagName) || '');
        // 名字条自身是 pointer-events:none（css/style.css:2051，意图是不抢座位点击），
        // elementFromPoint 会整体忽略它；测量时临时开成 auto，测完同一帧内还原，不改布局与绘制。
        const restorePe = getComputedStyle(it.name).pointerEvents === 'none';
        if (restorePe) it.name.style.setProperty('pointer-events', 'auto');
        const stacks = pts.map(([x, y]) => (document.elementsFromPoint(x, y) || []).slice(0, 6).map((e) => ({ c: cls(e), z: getComputedStyle(e).zIndex })));
        st.nameStacks = stacks;
        const missing = [], blocked = [];
        pts.forEach(([x, y], idx) => {
          const stack = document.elementsFromPoint(x, y) || [];
          const at = stack.findIndex((e) => e === it.name || it.name.contains(e));
          if (at < 0) { missing.push(idx); return; }
          const above = stack.slice(0, at).filter((e) => {
            if (e === it.name || it.name.contains(e) || e.contains(it.name)) return false;
            const c = getComputedStyle(e);
            if (Number(c.opacity) < 0.05) return false;
            const m = /rgba?\(([^)]+)\)/.exec(c.backgroundColor || '');
            const parts = m ? m[1].split(',').map((v) => parseFloat(v)) : [];
            const alpha = parts.length >= 4 ? parts[3] : 1;
            if (c.backgroundImage && c.backgroundImage !== 'none') return true;
            return m && alpha >= 0.5;
          });
          if (above.length) blocked.push(idx + ':' + above.map(cls).join('+'));
        });
        if (restorePe) it.name.style.removeProperty('pointer-events');
        st.nameCovered = missing.length + blocked.length;
        if (missing.length) st.issues.push('名字条不在命中栈（被完全挡住/不可点） ' + missing.length + '/3 点 stack=' + JSON.stringify(stacks));
        if (blocked.length) st.issues.push('名字条被上层遮挡 ' + blocked.join(' | '));
      }
      // 牌背只盖立绘：珠子/名字条/体力/手牌数/距离/判定/装备都必须可见
      const info = it.root.querySelectorAll('.seat-hp,.seat-hand,.seat-distance,.seat-judges,.seat-equip-list,.seat-name');
      st.infoVisible = Array.from(info).filter(live).length;
      // 双将：左右两半立绘都被牌背覆盖（seat-half 存在且不可见 img），名字仍可读
      if (st.dual) {
        const halves = it.root.querySelectorAll('.seat-half,.pf-half');
        st.halves = halves.length;
        if (halves.length < 2) st.issues.push('双将翻面缺少左右两半');
        halves.forEach((h) => { if (!live(h)) st.issues.push('双将翻面某一半不可见'); });
        if (!/[\u4e00-\u9fa5]/.test(st.name)) st.issues.push('双将名字条不可读：' + st.name);
      }
      // DOM 里不得再出现「翻面」文字（官方牌背自带文字，重复即叠字）
      const walker = document.createTreeWalker(it.root, NodeFilter.SHOW_TEXT);
      let n, texts = [];
      while ((n = walker.nextNode())) if (/翻\s*面/.test(n.nodeValue || '')) texts.push(n.nodeValue.trim());
      st.domFlipTexts = texts;
      if (texts.length) st.issues.push('DOM 内仍有「翻面」文字：' + texts.join('|'));
      states.push(st);
      st.issues.forEach((x) => issues.push([label, x]));
    });

    /* 复核12 E4：全场武将名（含双将副将）不重复。按人物名合并（「神·关羽」=「关羽」），
       数据层读 p.general / p.secondGeneral，避免名字条缩写（短横屏只取前两字）造成误判。
       同时断言每个座位/玩家区的势力珠文字 = 主将势力（双将取主将，不取副将）。 */
    const normPerson = (name) => String(name || '').replace(/^神[·・]/, '').trim();
    const seen = {};
    const names = [];
    const s2 = window.SGS_UI && SGS_UI._state();
    const g2 = s2 && s2.game;
    if (g2 && g2.players) {
      g2.players.forEach((p) => {
        const who = '座位' + (p.seat + 1) + (p.isHuman ? '（自己）' : '');
        [['主将', p.general], ['副将', p.secondGeneral]].forEach(([role, gen]) => {
          if (!gen) return;
          const k = normPerson(gen.name);
          if (!k) return;
          names.push({ seat: p.seat, role: role, name: gen.name, key: k, who: who, kingdom: gen.kingdom });
          (seen[k] = seen[k] || []).push(who + role + '「' + gen.name + '」');
        });
        if (p.general && p.kingdom !== p.general.kingdom) {
          issues.push(['kingdom:' + who, '势力珠与武将势力不一致：珠子=' + p.kingdom + '，主将=' + p.general.name + '（' + p.general.kingdom + '）']);
        }
      });
      Object.keys(seen).forEach((k) => {
        if (seen[k].length > 1) issues.push(['table', '全场武将名重复：' + k + ' ×' + seen[k].length + '（' + seen[k].join('、') + '）']);
      });
      // 珠子文字必须等于主将势力（座位用 .seat-kingdom，自己区用 .pf-kingdom）
      g2.players.forEach((p) => {
        if (!p || !p.general) return;
        let bead = null;
        const root = document.querySelector('#seats .seat[data-seat="' + p.seat + '"]');
        if (root) bead = root.querySelector('.seat-kingdom');
        if (p.isHuman) {
          const mp = document.getElementById('me-portrait');
          const kd = mp && mp.querySelector('.pf-kingdom');
          if (kd) bead = kd;
        }
        if (!bead) return;
        const txt = String(bead.textContent || '').trim();
        if (txt !== p.general.kingdom) issues.push(['kingdom:座位' + (p.seat + 1), '势力珠文字「' + txt + '」与主将势力「' + p.general.kingdom + '」不一致']);
      });
    }
    const dupGroups = Object.keys(seen).filter((k) => seen[k].length > 1).map((k) => ({ key: k, at: seen[k] }));
    return { count: items.length, states, issues, names: names, duplicates: dupGroups };
  });
  // 复核12 E4 对照组标记：故意两个曹仁时，必须在这里打出 CAUGHT 且随后以 P1 退出。
  if (opts.e4Control) {
    const dups = (audit.duplicates || []);
    if (dups.length) console.log('E4_DUPLICATE_CONTROL CAUGHT', JSON.stringify(dups));
    else console.log('E4_DUPLICATE_CONTROL MISSED');
  }

  /* 复核10 U2：翻面名字条字形像素对比度（WCAG 2.x），9 视口都断言。
     取样 = 开帧（文字可见）/ 关帧（color:transparent + text-shadow:none，不改布局）两张截图
     逐像素差得到字形 mask，逐字形像素取 5×5 局部背景算对比度；断言 p10 ≥4.5:1、
     字形像素数/占比 > 阈值（空白或被整块盖住直接报 P1）。对照组 --v5-control 去掉深色底，
     792 双将名条必须报 P1。 */
  const nameContrast = [];
  if (audit.states.length) {
    // 1) 「开」帧：文字可见
    const onFrames = [];
    for (const st of audit.states) {
      if (!st.nameRect || !(st.nameRect.w > 1) || !(st.nameRect.h > 1)) { onFrames.push(null); continue; }
      try { onFrames.push(await cropPng(page, st.nameRect, 2)); }
      catch (e) { onFrames.push({ error: e.message }); }
    }
    // 2) 「关」帧：隐藏文字与文字阴影（布局、背景不变）
    await page.evaluate(() => {
      if (document.getElementById('__v5_hide_name__')) return;
      const el = document.createElement('style');
      el.id = '__v5_hide_name__';
      el.textContent = '#screen-game .seat.is-flipped .seat-name,#screen-game .seat.is-flipped .seat-name *,#screen-game #me-portrait.is-flipped .pf-name,#screen-game #me-portrait.is-flipped .pf-name *{color:transparent !important;text-shadow:none !important}';
      document.head.appendChild(el);
    });
    const offFrames = [];
    for (let i = 0; i < audit.states.length; i++) {
      const st = audit.states[i];
      if (!onFrames[i] || onFrames[i].error) { offFrames.push(null); continue; }
      try { offFrames.push(await cropPng(page, st.nameRect, 2)); }
      catch (e) { offFrames.push({ error: e.message }); }
    }
    await page.evaluate(() => { const el = document.getElementById('__v5_hide_name__'); if (el) el.remove(); });
    // 3) 字形 mask 上的逐像素对比度 + 断言
    for (let i = 0; i < audit.states.length; i++) {
      const st = audit.states[i];
      if (!onFrames[i] || onFrames[i].error || !offFrames[i] || offFrames[i].error) continue;
      const clip = onFrames[i].clip;
      const roles = (st.nameColors || []).map((c) => {
        let from = 0, to = clip.width;
        if (st.subRect) {
          if (c.role === 'main') to = Math.max(0, Math.min(clip.width, Math.round(st.subRect.x - clip.x)));
          if (c.role === 'sub') from = Math.max(0, Math.min(clip.width, Math.round(st.subRect.x - clip.x)));
        }
        return { role: c.role, textColor: c.color, rgb: parseRgb(c.color), from: from, to: to };
      }).filter((r) => r.rgb);
      let res = null;
      try { res = glyphContrast(onFrames[i].img, offFrames[i].img, roles); }
      catch (e) { res = { error: e.message }; }
      st.contrast = res;
      nameContrast.push({ label: st.label, text: st.name, rect: st.nameRect, glyphPixels: res && res.glyphPixels, glyphRatio: res && res.glyphRatio, colors: (res && res.colors) || [] });
      if (!res || res.error) { audit.issues.push([st.label, '翻面名字对比度测量失败：' + (res && res.error)]); continue; }
      if (res.glyphPixels < GLYPH_MIN_PIXELS || res.glyphRatio < GLYPH_MIN_RATIO) {
        audit.issues.push([st.label, '翻面字形像素不足 glyphPixels=' + res.glyphPixels + ' ratio=' + res.glyphRatio + ' <阈值 ' + GLYPH_MIN_PIXELS + '/' + GLYPH_MIN_RATIO + '（名字条可能空白或被盖住）']);
      }
      (res.colors || []).forEach((c) => {
        if (c.glyphPixels < 8) { audit.issues.push([st.label, '翻面名字 ' + c.role + ' 字形像素过少 glyphPixels=' + c.glyphPixels]); return; }
        if (c.corePixels < 8 || c.coreUsedAll) {
          audit.issues.push([st.label, '翻面名字 ' + c.role + ' 核心字形像素不足 corePixels=' + c.corePixels + '（mask 内覆盖率最高的 30%），字形可能被裁掉/被盖住 glyphPixels=' + c.glyphPixels]);
          if (c.coreUsedAll) return;
        }
        // 覆盖率下限：核心像素至少要真的有 25% 被文字覆盖，否则是「几乎没画出来」而不是对比度问题
        if (c.alphaMin < 0.25) {
          audit.issues.push([st.label, '翻面名字 ' + c.role + ' 核心字形覆盖率过低 alphaMin=' + c.alphaMin + '（字形未真正画出/被遮挡）']);
        }
        // WCAG 口径 = 文字本色（computed color）vs 核心字形像素的局部背景；渲染像素（含抗锯齿）只作诊断。
        if (c.p10 < 4.5) {
          audit.issues.push([st.label, '翻面名字对比度不足 ' + c.role + ' 核心p10=' + c.p10 + ':1 核心median=' + c.median + ':1 <4.5:1 corePixels=' + c.corePixels + ' alphaMin=' + c.alphaMin + ' p10Rendered=' + c.p10Rendered + ':1 localBg=' + JSON.stringify(c.bgLocal) + ' textColor=' + c.textColor]);
        }
      });
    }
    // 792×323 双将/单将名字条 4 倍放大：对照组那次是 before，正常跑是 after（文件分开命名）。
    if (opts.shot && vp.id === '792x323' && (state === 'dual' || state === 'seat')) {
      const st = audit.states[0];
      if (st && st.nameRect && st.nameRect.w > 1) {
        const outName = (A['v5-control'] ? 'r10_u2_before_' : 'r10_u2_after_') + state + '_792x323_4x.png';
        try {
          const z = await saveZoom(page, st.nameRect, path.join(LATEST, outName), 4);
          console.log('V5_ZOOM', outName, JSON.stringify(z), 'label=' + st.label);
        } catch (e) { audit.issues.push([st.label, '翻面名字条放大图失败：' + e.message]); }
      }
    }
    nameContrast.forEach((c) => console.log('V5_CONTRAST', vp.id, state, JSON.stringify(c)));
  }

  let controlCaught = null;
  if (opts.control) {
    controlCaught = await page.evaluate(() => {
      const st = document.createElement('style');
      st.id = '__flip_control__';
      st.textContent = '#screen-game .seat.is-flipped .seat-art{z-index:12!important;overflow:visible!important}#screen-game .seat.is-flipped .seat-art::after,#screen-game #me-portrait.is-flipped #me-art::before{z-index:12!important}';
      document.head.appendChild(st);
      const out = [];
      document.querySelectorAll('#seats .seat.is-flipped').forEach((root) => {
        const role = root.querySelector('.seat-role'), king = root.querySelector('.seat-kingdom');
        const art = root.querySelector('.seat-art');
        [role, king].forEach((el) => {
          if (!el || !art) return;
          const r = el.getBoundingClientRect(), a = art.getBoundingClientRect();
          const ix = Math.max(r.left, a.left), iy = Math.max(r.top, a.top);
          const ax = Math.min(r.right, a.right), ay = Math.min(r.bottom, a.bottom);
          const x = ax > ix + 1 ? (ix + ax) / 2 : r.left + r.width / 2;
          const y = ay > iy + 1 ? (iy + ay) / 2 : r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          out.push({ ok: !!(hit && (hit === el || el.contains(hit))), hit: hit ? (hit.className || hit.tagName) : 'null' });
        });
      });
      st.remove();
      return out;
    });
    if (controlCaught.length && controlCaught.every((x) => x.ok)) {
      audit.issues.push(['control', '对照组（牌背 z-index=12）没有被珠子命中检测拦住']);
    }
  }

  let shotPath = '';
  if (opts.shot) {
    const okShot = idle.idle && audit.count > 0;
    if (!okShot) audit.issues.push(['shot', '翻面截图条件不满足 idle=' + idle.idle + ' count=' + audit.count + ' residue=' + JSON.stringify(idle.residue || [])]);
    else {
      const control = !!A['v5-control'];
      const mode = control ? 'control' : 'normal';
      const f = path.join(LATEST, flipShotName(state, vp.id, control));
      const name = path.basename(f);
      const prev = loadShotManifest().shots[name];
      if (prev && prev.mode && prev.mode !== mode) {
        // 复核10 U2 防覆盖：同名文件被另一种模式占用，拒绝写入（正常证据图不得被对照组覆盖）
        audit.issues.push(['shot', '防覆盖校验失败：' + name + ' 清单记录 mode=' + prev.mode + '，本次 mode=' + mode + '，已拒绝写入']);
      } else {
        const buf = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false });
        fs.writeFileSync(f, buf);
        shotPath = path.relative(ROOT, f);
        const plats = nameContrast.reduce((acc, c) => acc.concat((c.colors || []).map((x) => x.p10)), []);
        recordFlipShot(f, buf, {
          mode: mode, viewport: vp.id, state: state,
          glyphPixels: nameContrast.reduce((n, c) => n + (c.glyphPixels || 0), 0),
          minP10: plats.length ? +Math.min.apply(null, plats).toFixed(3) : null,
          contrast: nameContrast.map((c) => ({ label: c.label, text: c.text, glyphPixels: c.glyphPixels, colors: (c.colors || []).map((x) => ({ role: x.role, p10: x.p10, median: x.median, p10Rendered: x.p10Rendered, corePixels: x.corePixels, glyphPixels: x.glyphPixels })) })),
        });
        console.log('FLIP_SHOT', shotPath, 'mode=' + mode);
      }
    }
  }
  return { issues: audit.issues, setup, idle: idle.idle, count: audit.count, states: audit.states, names: audit.names, duplicates: audit.duplicates, control: controlCaught, shotPath };
}

/* ---------- 复核10 U3：无懈 reveal 与五谷托盘 / 顶排座位共存 ----------
 * 真实路径：8p 冻结演示 → g.logs 推【五谷丰登】→ .wugu-tray.is-on → 再推【无懈可击】→ .reveal-box.is-on
 * （js/cards.js resolveWugu() 先亮出、再逐目标 isNullified()，这是真实对局可共存场景）。
 * 断言：reveal 与「每个座位的内容并集」（座位 + 名字条 + 手牌数 + 体力 + 判定块 + 外挂装备栏）不相交；
 *       与托盘标题文字（.wugu-head b）和每张牌名文字（.wc-name）不相交；完整落在视口内。
 * 对照组 --u3-control：注入复核9 V4 的原位置（top:63%/34%、桌面 bottom:calc(36%+100px)），
 *       1600×900 必须报 P1（压顶排座位），否则检测无效。 */
const U3_VPS = [
  { id: '1600x900', width: 1600, height: 900, shot: true },
  { id: '1280x800', width: 1280, height: 800, shot: true },
  { id: '997x448', width: 997, height: 448, shot: true },
  { id: '792x323', width: 792, height: 323, shot: true },
];
function measureWuguRevealInPage() {
  const R = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.01 || r.width <= 0 || r.height <= 0) return null;
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const textR = (el) => {
    if (!el) return null;
    const rg = document.createRange();
    rg.selectNodeContents(el);
    const r = rg.getBoundingClientRect();
    if (!(r.width > 0.5 && r.height > 0.5)) return R(el);
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const hit = (a, b) => !!(a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5);
  const union = (list) => {
    const arr = list.filter(Boolean);
    if (!arr.length) return null;
    return { l: Math.min.apply(null, arr.map((x) => x.l)), t: Math.min.apply(null, arr.map((x) => x.t)), r: Math.max.apply(null, arr.map((x) => x.r)), b: Math.max.apply(null, arr.map((x) => x.b)) };
  };
  const tray = document.getElementById('wugu-tray');
  const rev = document.getElementById('reveal-box');
  const trayOn = !!(tray && tray.classList.contains('is-on'));
  const revealOn = !!(rev && rev.classList.contains('is-on'));
  if (!trayOn || !revealOn) return { trayOn: trayOn, revealOn: revealOn, ok: false };
  const rr = R(rev);
  const trayRect = R(tray);
  const headText = textR(tray.querySelector('.wugu-head b'));
  const cardNames = Array.prototype.map.call(tray.querySelectorAll('.wugu-card .wc-name'), (el) => textR(el));
  const seats = Array.prototype.map.call(document.querySelectorAll('#seats .seat'), (root) => {
    const parts = { seat: R(root), name: textR(root.querySelector('.seat-name')), hand: R(root.querySelector('.seat-hand')), hp: R(root.querySelector('.seat-hp')), judges: R(root.querySelector('.seat-judges')), equip: R(root.querySelector('.seat-equip-list')) };
    return { id: root.dataset.seat, parts: parts, union: union([parts.seat, parts.name, parts.hand, parts.hp, parts.judges, parts.equip]) };
  });
  // 顶排 = 上沿在「托盘下沿」以上（手机档托盘偏高时座位会横跨托盘上沿，用上沿判据才能覆盖到）
  const topSeats = seats.filter((x) => x.union && trayRect && x.union.t <= trayRect.b + 0.5);
  const hitSeats = seats.filter((x) => hit(rr, x.union)).map((x) => ({ seat: x.id, union: x.union, area: +((Math.min(rr.r, x.union.r) - Math.max(rr.l, x.union.l)) * (Math.min(rr.b, x.union.b) - Math.max(rr.t, x.union.t))).toFixed(1) }));
  return {
    trayOn: trayOn, revealOn: revealOn, reveal: rr, tray: trayRect, headText: headText, cardNames: cardNames,
    topSeats: topSeats.map((x) => ({
      seat: x.id, union: x.union, gap: +(rr.t - x.union.b).toFixed(2),
      // 横向是否与 reveal 的列相交：只有相交的座位才真的可能被压到，间距数字只对它们有意义
      collides: !!(x.union.r > rr.l && x.union.l < rr.r),
    })),
    hitSeats: hitSeats, hitTitle: hit(rr, headText), hitCards: cardNames.map((c) => hit(rr, c)),
    withinViewport: !!(rr && rr.l >= -0.5 && rr.t >= -0.5 && rr.r <= innerWidth + 0.5 && rr.b <= innerHeight + 0.5),
    css: { top: getComputedStyle(rev).top, topVar: getComputedStyle(rev).getPropertyValue('--reveal-top').trim(), scaleVar: getComputedStyle(rev).getPropertyValue('--reveal-scale').trim(), transform: getComputedStyle(rev).transform },
  };
}
function judgeWuguReveal(m, vpId) {
  const issues = [];
  if (!m || !m.reveal) return ['reveal 未与托盘同时显示（无法断言共存）'];
  m.hitSeats.forEach((h) => issues.push('reveal 压住座位 ' + h.seat + ' 交叠 ' + h.area + 'px² union=[' + h.union.l + ',' + h.union.t + ',' + h.union.r + ',' + h.union.b + ']'));
  if (m.hitTitle) issues.push('reveal 压住托盘标题「五谷丰登」文字');
  m.hitCards.forEach((h, i) => { if (h) issues.push('reveal 压住托盘第 ' + (i + 1) + ' 张牌名文字'); });
  if (!m.withinViewport) issues.push('reveal 超出视口 [' + [m.reveal.l, m.reveal.t, m.reveal.r, m.reveal.b].join(',') + '] vp=' + vpId);
  if (!m.topSeats.length) issues.push('未找到顶排座位，无法证明避开顶排');
  return issues;
}
async function runWuguRevealScene(page, vp, opts) {
  opts = opts || {};
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
  await page.goto(BASE + '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 40000 });
  // U1 选将改动后 demo 进牌桌可能到 ~11s，这里给足 45s，并自己把选将点完。
  await page.waitForFunction(() => {
    if (typeof SGS_UI === 'undefined' || !SGS_UI._state) return false;
    const s = SGS_UI._state();
    return !!(s.game && s.game.started);
  }, { timeout: 45000, polling: 150 });
  await finishDraftIfNeeded(page);
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return !!(s.pending && s.pending.req && s.pending.req.type === 'play' && document.querySelectorAll('#seats .seat').length >= 4);
  }, { timeout: 45000, polling: 150 });
  const draft = await page.evaluate(() => ({ seats: document.querySelectorAll('#seats .seat').length }));
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()));
  await sleep(300);
  // 托盘：五谷亮出
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.logs = [];
    g.logs.push({ type: 'info', text: '【五谷丰登】亮出：【杀】♠7、【闪】♥2、【桃】♦3' });
    SGS_UI.render(g);
  });
  await sleep(450);
  // 无懈 reveal：与托盘真实共存
  await page.evaluate(() => {
    const g = SGS_UI._state().game;
    g.discardPile.push({ id: 99001, name: 'wuxie', suit: 'spade', rank: 7 });
    g.logs = [];
    const who = (g.players[g.humanSeat] && g.players[g.humanSeat].general) ? g.players[g.humanSeat].general.name : '孙权';
    g.logs.push({ type: 'wuxie', text: who + ' 使用【无懈可击】抵消了 【五谷丰登】' });
    SGS_UI.render(g);
  });
  await sleep(300);
  if (opts.control) {
    await page.evaluate(() => {
      if (document.getElementById('__u3_control__')) return;
      const st = document.createElement('style');
      st.id = '__u3_control__';
      st.textContent = [
        '@media (min-width:1101px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:auto!important;bottom:calc(36% + 100px)!important;transform:translate(-50%,0)!important}}',
        '@media (min-width:1101px) and (max-height:820px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{transform:translate(-50%,0) scale(.85)!important}}',
        '@media (max-width:1100px) and (orientation:landscape) and (max-height:520px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:calc(100% - 177px)!important;bottom:auto!important;transform:translate(-50%,0) scale(.85)!important}}',
        '@media (max-width:1100px) and (orientation:landscape) and (min-height:521px) and (max-height:640px){#screen-game:has(.wugu-tray.is-on) .reveal-box.is-on{top:calc(46% + 83px)!important;bottom:auto!important;transform:translate(-50%,0) scale(.85)!important}}',
      ].join('\n');
      document.head.appendChild(st);
    });
    await sleep(150);
  }
  const m = await page.evaluate(measureWuguRevealInPage);
  const issues = judgeWuguReveal(m, vp.id);
  // 证据图统一由 tools/finish_review10_u3.js 产出（它负责抢 reveal 的 950ms 亮牌窗口 + 像素校验），
  // layout_check 只负责断言，避免两个入口写同名 r10_u3_* 图互相覆盖（U2 的教训）。
  return { issues: issues, measure: m, draft: draft, shotPath: '' };
}

/* ---------- 复核13 G2 + 1.1.2 A2/A3：五谷托盘（含选牌中 / 询问无懈）与所有座位内容、玩家区不相交 ----------
 * 场景：8p 真实牌桌（demo freeze=play）→ 给顶排座位注入 4 件装备，让 .seat-equip-list 真实出现
 *       → g.logs 推【五谷丰登】（8 张 = 8p 真实张数）→ .wugu-tray.is-on，再依次测三态：
 *         show  亮出（无 pending）；wuxie 逐目标询问无懈（g.pendingRequest={type:'response',need:'wuxie',
 *         card:{name:'wugu'},targetSeat,...}）+ 同帧推一条真实无懈战报触发 .reveal-box.is-on；
 *         pick 选牌中（g.pendingRequest={type:'pickFrom',reason:'五谷丰登：选择一张牌获得'}
 *         + SGS_UI.request()，出现 .wugu-tray.is-picking）。
 * 断言（9 视口 × 3 态，全部 P1）：
 *   1) A3：托盘矩形与 **所有座位**（顶排 + 侧座/下半场）的 .seat / .seat-equip-list / .seat-kingdom /
 *      .seat-role 均不相交；allHits 任一非空即 P1（复核13 720×619 侧座身份珠 93.8px² 旧口径漏报）；
 *   2) 托盘下沿 ≤ #human-panel 上沿（不压玩家区），且矩形不相交；
 *   3) 托盘完整落在 #screen-game 牌桌内、视口内；
 *   4) 自然高 > 「顶排下沿..玩家区上沿」可用带高时，必须整体等比缩放（rect/offset 实测），缩放后仍落在带内；
 *   5) A2：wuxie 态的 reveal（.reveal-box + .reveal-card + .reveal-meta 并集）在视口宽 ≥1100 时不得与
 *      #human-panel、.wugu-tray、顶排座位内容相交，也不得出视口；宽 <1100 只记 skipped_reveal
 *      「已决定维持现状」，不报 P1（997/792/915/1067/720）。
 * 对照组（都要求「撤掉修复」后重新报 P1，否则检测无效）：
 *   --wugu-control=toprow：清 --wugu-top/--wugu-scale 后按旧「只算顶排」算法重摆托盘，720×619 必须 P1；
 *   --g2-control[=top]   ：按旧 css/style.css 的媒体查询优先级注入旧位置（旧对照组，792×323 必须 P1）；
 *   --reveal-control=below：清 --reveal-top/--reveal-scale 后强制 reveal 紧贴托盘下沿 +6，
 *     1600×900（临时视口，不在标准 9 视口内）必须 P1（与 #human-panel 相交）。
 * 证据写 out/tmp/r112_layout/g2_112_*.json（不复用不复核13 的 r13_layout 旧文件），控制台 g2_112_*.log 由调用方 tee。
 */
const G2_OUT = path.join(TMP_OUT, 'r112_layout');
const G2_STATES = ['show', 'wuxie', 'pick'];

function measureWuguTrayInPage() {
  const R = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    if (c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.01 || r.width <= 0 || r.height <= 0) return null;
    return { l: +r.left.toFixed(2), t: +r.top.toFixed(2), r: +r.right.toFixed(2), b: +r.bottom.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
  };
  const union = (list) => {
    const u = list.filter(Boolean);
    if (!u.length) return null;
    const o = {
      l: +Math.min.apply(null, u.map((x) => x.l)).toFixed(2),
      t: +Math.min.apply(null, u.map((x) => x.t)).toFixed(2),
      r: +Math.max.apply(null, u.map((x) => x.r)).toFixed(2),
      b: +Math.max.apply(null, u.map((x) => x.b)).toFixed(2),
    };
    o.w = +(o.r - o.l).toFixed(2);
    o.h = +(o.b - o.t).toFixed(2);
    return o;
  };
  const tray = document.getElementById('wugu-tray');
  const host = document.getElementById('screen-game');
  const human = document.getElementById('human-panel');
  const out = {
    on: !!(tray && tray.classList.contains('is-on')),
    picking: !!(tray && tray.classList.contains('is-picking')),
    trayCls: tray ? tray.className : null,
    title: '', picker: '', cards: 0,
    vpWidth: innerWidth, vpHeight: innerHeight,
  };
  if (!out.on) return out;
  const tr = R(tray);
  out.tray = tr;
  if (!tr) return out;
  out.title = tray.querySelector('.wugu-head b') ? tray.querySelector('.wugu-head b').textContent.trim() : '';
  const pickerEl = tray.querySelector('#wugu-picker');
  out.picker = pickerEl ? pickerEl.textContent.trim() : '';
  out.cards = tray.querySelectorAll('.wugu-card').length;
  out.offset = { w: tray.offsetWidth, h: tray.offsetHeight };
  const cs = getComputedStyle(tray);
  out.css = { top: cs.top, bottom: cs.bottom, transform: cs.transform, topVar: cs.getPropertyValue('--wugu-top').trim(), scaleVar: cs.getPropertyValue('--wugu-scale').trim() };
  const hr = R(human), sr = R(host);
  out.human = hr;
  out.host = sr;
  const seats = [];
  Array.prototype.forEach.call(document.querySelectorAll('#seats .seat'), (root) => {
    const rr = R(root);
    if (!rr) return;
    const parts = {
      seat: rr,
      equip: R(root.querySelector('.seat-equip-list')),
      kingdom: R(root.querySelector('.seat-kingdom')),
      role: R(root.querySelector('.seat-role')),
    };
    seats.push({ id: root.dataset.seat, centerY: (rr.t + rr.b) / 2, parts: parts });
  });
  out.seats = seats;
  out.seatCount = seats.length;
  const hitX = (a) => !!(a && a.r > tr.l && a.l < tr.r);
  const hit2 = (a, b) => !!(a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5);
  const area = (a, b) => +((Math.min(a.r, b.r) - Math.max(a.l, b.l)) * (Math.min(a.b, b.b) - Math.max(a.t, b.t))).toFixed(1);
  const hostMid = sr ? (sr.t + sr.b) / 2 : innerHeight / 2; // 牌桌竖中线：中心在它下方的下半场座位不是顶排
  out.hostMid = +hostMid.toFixed(2);
  const isTopSeat = (s) => !!hr && s.centerY < hr.t && s.centerY < hostMid;
  /* 旧口径（只算顶排）样本：保留给对照组与证据，不再作为唯一断言 */
  const topCands = [];
  seats.forEach((s) => {
    if (!isTopSeat(s)) return;
    Object.keys(s.parts).forEach((k) => {
      const r = s.parts[k];
      if (!r || !hitX(r)) return;
      topCands.push({ seat: s.id, part: k, rect: r, bottom: r.b });
    });
  });
  topCands.sort((a, b) => b.bottom - a.bottom);
  out.topCands = topCands;
  out.topBound = topCands.length ? topCands[0].bottom : null;
  out.topSeats = Array.prototype.slice.call(new Set(topCands.map((c) => c.seat)));
  /* A3：所有座位（含侧座/下半场）的四类内容都算障碍，任一相交即 P1 */
  const allHits = [];
  seats.forEach((s) => {
    Object.keys(s.parts).forEach((k) => {
      const r = s.parts[k];
      if (!r || !hit2(tr, r)) return;
      allHits.push({ seat: s.id, part: k, area: area(tr, r), rect: r, top: isTopSeat(s) });
    });
  });
  allHits.sort((a, b) => b.area - a.area);
  out.allHits = allHits;
  out.hits = allHits.filter((h) => h.top);        // 兼容旧证据字段：顶排命中
  out.otherHits = allHits.filter((h) => !h.top);  // 兼容旧证据字段：侧座/下半场命中
  out.overlapHuman = hit2(tr, hr);
  out.withinViewport = !!(tr.l >= -0.5 && tr.t >= -0.5 && tr.r <= innerWidth + 0.5 && tr.b <= innerHeight + 0.5);
  out.withinTable = !!(sr && tr.l >= sr.l - 0.5 && tr.t >= sr.t - 0.5 && tr.r <= sr.r + 0.5 && tr.b <= sr.b + 0.5);
  const scaleVar = parseFloat(out.css.scaleVar);
  out.scaleVar = isFinite(scaleVar) ? +scaleVar.toFixed(3) : null;
  out.scaleW = out.offset.w > 0 ? +(tr.w / out.offset.w).toFixed(3) : null;
  out.scaleH = out.offset.h > 0 ? +(tr.h / out.offset.h).toFixed(3) : null;
  out.scale = out.scaleW != null ? out.scaleW : 1; // 视觉实测缩放（rect / 布局尺寸），控制组也适用
  out.scaleUniform = (out.scaleW != null && out.scaleH != null) ? Math.abs(out.scaleW - out.scaleH) <= 0.02 : null;
  out.naturalH = out.offset.h;
  out.band = (hr && out.topBound != null) ? +(hr.t - out.topBound).toFixed(2) : null;
  /* A2：无懈 reveal（wuxie 态）—— .reveal-box 与牌面 / 说明框并集 */
  const rev = document.getElementById('reveal-box');
  out.revealOn = !!(rev && rev.classList.contains('is-on'));
  out.revealCls = rev ? rev.className : null;
  out.revealName = rev ? ((rev.querySelector('.reveal-name') || {}).textContent || '').trim() : '';
  out.revealTitle = rev ? ((rev.querySelector('.reveal-meta b') || {}).textContent || '').trim() : '';
  out.reveal = R(rev);
  out.revealCard = rev ? R(rev.querySelector('.reveal-card')) : null;
  out.revealMeta = rev ? R(rev.querySelector('.reveal-meta')) : null;
  const ru = union([out.reveal, out.revealCard, out.revealMeta]);
  out.revealUnion = ru;
  if (ru) {
    out.revealHitHuman = hit2(ru, hr);
    out.revealHitTray = hit2(ru, tr);
    const rTop = [], rAll = [];
    seats.forEach((s) => {
      Object.keys(s.parts).forEach((k) => {
        const r = s.parts[k];
        if (!r || !hit2(ru, r)) return;
        const h = { seat: s.id, part: k, area: area(ru, r), rect: r, top: isTopSeat(s) };
        rAll.push(h);
        if (h.top) rTop.push(h);
      });
    });
    out.revealHitTop = rTop;
    out.revealHitAll = rAll;
    out.revealWithinViewport = !!(ru.l >= -0.5 && ru.t >= -0.5 && ru.r <= innerWidth + 0.5 && ru.b <= innerHeight + 0.5);
    // A2 只对宽度 ≥1100 断言；窄屏（997/792/915/1067/720）已由用户决定维持现状
    out.revealSkipped = innerWidth >= 1100 ? null : '已决定维持现状（宽度 ' + innerWidth + ' < 1100，不报 P1）';
  }
  return out;
}

function judgeWuguTray(m, vpId, state) {
  const issues = [];
  const tag = '[' + state + '] ';
  const fmt = (r) => r ? [r.l, r.t, r.r, r.b].join(',') : '-';
  if (!m || !m.on) return [tag + '五谷托盘未显示（.wugu-tray.is-on 缺失，场景未就绪）'];
  if (!m.tray) return [tag + '托盘矩形为空'];
  if (state === 'pick' && !m.picking) issues.push(tag + '选牌中态缺少 .wugu-tray.is-picking');
  if (state === 'wuxie' && !/询问无懈/.test(m.title || '')) issues.push(tag + '询问无懈标题未出现（title=' + (m.title || '') + '）');
  if (state === 'show' && m.picking) issues.push(tag + '五谷亮出态不应带 .is-picking');
  if (!m.withinViewport) issues.push(tag + '托盘超出视口 tray=[' + fmt(m.tray) + '] vp=' + vpId);
  if (!m.withinTable) issues.push(tag + '托盘超出牌桌 #screen-game tray=[' + fmt(m.tray) + '] host=[' + fmt(m.host) + ']');
  if (!m.seatCount) issues.push(tag + '没有任何座位矩形样本，托盘避让断言无效');
  /* A3：所有座位（顶排 + 侧座/下半场）的四类内容都不得与托盘相交 */
  (m.allHits || []).forEach((h) => issues.push(tag + '托盘压住' + (h.top ? '顶排' : '侧座/下半场') + '座位内容 seat=' + h.seat + ' ' + h.part + ' 交叠 ' + h.area + 'px² rect=[' + fmt(h.rect) + ']'));
  if (!m.human) issues.push(tag + '缺少 #human-panel');
  else if (m.overlapHuman) issues.push(tag + '托盘与玩家区 #human-panel 相交 tray=[' + fmt(m.tray) + '] human=[' + fmt(m.human) + ']');
  else if (m.tray.b > m.human.t + 0.5) issues.push(tag + '托盘下沿 ' + m.tray.b + ' 低于玩家区上沿 ' + m.human.t + '（压 ' + (m.tray.b - m.human.t).toFixed(2) + 'px）');
  if (m.band != null && m.naturalH > m.band + 1) {
    if (!(m.scale < 0.995)) issues.push(tag + '空间不足未整体缩放 naturalH=' + m.naturalH + ' band=' + m.band + ' scale=' + m.scale);
    else if (m.scaleUniform === false) issues.push(tag + '缩放非等比 scaleW=' + m.scaleW + ' scaleH=' + m.scaleH);
  }
  /* A2：reveal（含 .reveal-meta 说明框）只在 wuxie 态断言，且只对宽度 ≥1100 生效 */
  if (state === 'wuxie') {
    if (!m.revealOn || !m.revealUnion) {
      issues.push(tag + '无懈 reveal 未出现（.reveal-box.is-on / .reveal-name 夹具未就绪）');
    } else {
      if (m.revealName !== '无懈可击') issues.push(tag + 'reveal 牌名不是「无懈可击」（ reveal-name=' + (m.revealName || '') + '）');
      if (m.revealSkipped) {
        // 已决定维持现状（宽度 <1100）：不报 P1，记录在 evidence.revealSkipped
      } else {
        if (m.revealHitHuman) issues.push(tag + 'reveal 压住玩家区 #human-panel reveal=[' + fmt(m.revealUnion) + '] human=[' + fmt(m.human) + ']');
        if (m.revealHitTray) issues.push(tag + 'reveal 压住五谷托盘 reveal=[' + fmt(m.revealUnion) + '] tray=[' + fmt(m.tray) + ']');
        (m.revealHitTop || []).forEach((h) => issues.push(tag + 'reveal 压住顶排座位内容 seat=' + h.seat + ' ' + h.part + ' 交叠 ' + h.area + 'px² rect=[' + fmt(h.rect) + ']'));
        if (m.revealWithinViewport === false) issues.push(tag + 'reveal 超出视口 reveal=[' + fmt(m.revealUnion) + '] vp=' + vpId);
      }
    }
  }
  return issues;
}


/* 对照组：注入旧 css/style.css 的定位。mode='old' 按旧媒体查询优先级还原（792 的旧规则是 bottom:168px）；
 * mode='top' 只注入旧「top 百分比」档（忽略 bottom 规则，792 = 46%）。两种都必须让 792 报 P1。 */
function applyG2ControlInPage(mode) {
  const tray = document.getElementById('wugu-tray');
  if (!tray) return { ok: false, spec: null };
  const mq = (s) => window.matchMedia(s).matches;
  let spec;
  if (mode === 'top') {
    if (mq('(min-width:1101px)')) spec = { mode: 'top', value: '64%' };
    else if (mq('(max-height:700px)')) spec = { mode: 'top', value: '46%' };
    else if (mq('(max-width:1100px)') && mq('(max-aspect-ratio:1/1)')) spec = { mode: 'top', value: '38%' };
    else if (mq('(max-width:1200px)')) spec = { mode: 'top', value: '52%' };
    else spec = { mode: 'top', value: '31%' };
  } else if (mq('(min-width:1101px)')) spec = { mode: 'top', value: '64%' };
  else if (mq('(orientation:landscape)') && mq('(max-height:520px)') && mq('(max-width:1400px)')) spec = { mode: 'bottom', value: '168px' };
  else if (mq('(max-width:480px)') && mq('(orientation:portrait)')) spec = { mode: 'bottom', value: '300px' };
  else if (mq('(max-height:700px)')) spec = { mode: 'top', value: '46%' };
  else if (mq('(max-width:1100px)') && mq('(max-aspect-ratio:1/1)')) spec = { mode: 'top', value: '38%' };
  else if (mq('(max-width:1200px)')) spec = { mode: 'top', value: '52%' };
  else spec = { mode: 'top', value: '31%' };
  tray.style.removeProperty('--wugu-top');
  tray.style.removeProperty('--wugu-scale');
  tray.style.setProperty('left', '50%', 'important');
  if (spec.mode === 'top') {
    tray.style.setProperty('top', spec.value, 'important');
    tray.style.setProperty('bottom', 'auto', 'important');
    tray.style.setProperty('transform', 'translate(-50%,-50%)', 'important');
  } else {
    tray.style.setProperty('top', 'auto', 'important');
    tray.style.setProperty('bottom', spec.value, 'important');
    tray.style.setProperty('transform', 'translateX(-50%)', 'important');
  }
  return { ok: true, spec: spec };
}

/* 1.1.2 A3 对照组：按旧「只算顶排」的算法重新摆托盘（清 --wugu-top/--wugu-scale 后注入旧结果）。
 * 旧算法 = 复核13 placeWuguTray()：中心 y 在牌桌中线以上的座位才参与上界，下半场侧座不参与；
 * 720×619 的侧座身份珠因此会重新与托盘左沿交叠（复核13 实测 93.8px²）。修复后按旧上界摆必须 FAIL。 */
function applyWuguTopRowControlInPage() {
  const tray = document.getElementById('wugu-tray');
  if (!tray || !tray.classList.contains('is-on')) return { ok: false, spec: null };
  // 注入前的位置（页面现行算法的结果），用于证明对照组确实重新摆过托盘
  const pr = tray.getBoundingClientRect();
  const prev = { topVar: tray.style.getPropertyValue('--wugu-top').trim(), rect: { l: +pr.left.toFixed(2), t: +pr.top.toFixed(2), w: +pr.width.toFixed(2), h: +pr.height.toFixed(2) } };
  ['--wugu-left', '--wugu-top', '--wugu-scale', 'top', 'bottom', 'left', 'transform'].forEach((k) => tray.style.removeProperty(k));
  const tr = tray.getBoundingClientRect();
  if (!(tr.width > 1 && tr.height > 1)) return { ok: false, spec: null };
  const host = tray.offsetParent || document.getElementById('screen-game');
  const hr = host ? host.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
  const human = document.getElementById('human-panel');
  const humanTop = human ? human.getBoundingClientRect().top : hr.top + hr.height;
  const hostMid = hr.top + hr.height / 2;
  const w = tr.width, h = tr.height;
  const GAP = 8;
  const colL = hr.left + hr.width / 2 - w / 2 - GAP;
  const colR = hr.left + hr.width / 2 + w / 2 + GAP;
  let topBound = hr.top;
  Array.prototype.forEach.call(document.querySelectorAll('#seats .seat'), (root) => {
    const rr = root.getBoundingClientRect();
    if (!(rr.width > 0 && rr.height > 0)) return;
    if ((rr.top + rr.bottom) / 2 >= hostMid) return; // 旧口径：下半场座位不参与上界
    [root].concat(Array.prototype.slice.call(root.querySelectorAll('.seat-equip-list,.seat-role,.seat-kingdom'))).forEach((el) => {
      const r = el.getBoundingClientRect(), c = getComputedStyle(el);
      if (!(r.width > 0 && r.height > 0) || c.display === 'none' || c.visibility === 'hidden' || Number(c.opacity) <= 0.01) return;
      if (r.right <= colL || r.left >= colR) return;
      if (r.bottom > topBound) topBound = r.bottom;
    });
  });
  const topLimit = topBound + GAP;
  const bottomLimit = humanTop - GAP;
  const avail = bottomLimit - topLimit;
  let s = 1;
  if (h > avail) s = Math.max(0.35, +(avail / h).toFixed(3));
  const scaledH = h * s;
  let center = hr.top + hr.height * 0.52;
  const minCenter = topLimit + scaledH / 2;
  const maxCenter = bottomLimit - scaledH / 2;
  if (center < minCenter) center = minCenter;
  if (center > maxCenter) center = maxCenter;
  if (maxCenter < minCenter) center = (minCenter + maxCenter) / 2;
  const topPx = (center - hr.top).toFixed(1) + 'px';
  tray.style.setProperty('--wugu-top', topPx);
  tray.style.setProperty('--wugu-scale', String(s));
  tray.style.setProperty('top', topPx, 'important');
  tray.style.setProperty('bottom', 'auto', 'important');
  tray.style.setProperty('left', '50%', 'important');
  tray.style.setProperty('transform', 'translate(-50%,-50%) scale(' + s + ')', 'important');
  return { ok: true, spec: { mode: 'toprow', topBound: +topBound.toFixed(2), top: topPx, scale: s, humanTop: +humanTop.toFixed(2), prev: prev } };
}

/* 1.1.2 A2 对照组：把 reveal 放回「紧贴托盘正下方」的旧位置（清 --reveal-top/--reveal-scale，
 * 设 top = 托盘下沿 + 6）。1600×900 必须与 #human-panel 相交 → P1。 */
function applyRevealBelowControlInPage() {
  const box = document.getElementById('reveal-box');
  if (!box) return { ok: false, spec: null };
  // 注入前的位置（页面现行算法的结果），用于证明对照组确实重新摆过 reveal
  const pr = box.getBoundingClientRect();
  const prev = { topVar: box.style.getPropertyValue('--reveal-top').trim(), rect: { l: +pr.left.toFixed(2), t: +pr.top.toFixed(2), w: +pr.width.toFixed(2), h: +pr.height.toFixed(2) } };
  ['--reveal-left', '--reveal-top', '--reveal-scale', 'top', 'bottom', 'left', 'transform'].forEach((k) => box.style.removeProperty(k));
  const br = box.getBoundingClientRect();
  if (!(br.width > 1 && br.height > 1)) return { ok: false, spec: null };
  const tray = document.getElementById('wugu-tray');
  const tr = tray ? tray.getBoundingClientRect() : null;
  const host = box.offsetParent || document.getElementById('screen-game');
  const hr = host ? host.getBoundingClientRect() : { top: 0, height: innerHeight };
  const topEdge = (tr && tr.height > 1 ? tr.bottom : hr.top + hr.height * 0.5) + 6;
  const center = topEdge + br.height / 2;
  const topPx = (center - hr.top).toFixed(1) + 'px';
  box.style.setProperty('top', topPx, 'important');
  box.style.setProperty('bottom', 'auto', 'important');
  box.style.setProperty('left', '50%', 'important');
  box.style.setProperty('transform', 'translate(-50%,-50%) scale(1)', 'important');
  return { ok: true, spec: { mode: 'below', top: topPx, topEdge: +topEdge.toFixed(2), h: +br.height.toFixed(2), prev: prev } };
}

async function runWuguTrayScene(page, vp, opts) {
  opts = opts || {};
  const controlMode = opts.controlMode || null;
  const revealControl = opts.revealControl || null;
  const control = !!controlMode;
  await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1, isMobile: vp.width < 800, hasTouch: vp.width < 800 });
  await page.goto(BASE + '?nofx=1&demo=1&freeze=play&mode=8p&seed=2026&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 40000 });
  await page.waitForFunction(() => {
    if (typeof SGS_UI === 'undefined' || !SGS_UI._state) return false;
    const s = SGS_UI._state();
    return !!(s.game && s.game.started);
  }, { timeout: 45000, polling: 150 });
  const draft = await finishDraftIfNeeded(page);
  await page.waitForFunction(() => {
    const s = SGS_UI._state();
    return !!(s.game && document.querySelectorAll('#seats .seat').length >= 4);
  }, { timeout: 30000, polling: 150 });
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()));
  await sleep(250);
  // 稳定夹具：给顶排座位注入 4 件装备（武器/防具/+1 马/-1 马），让 .seat-equip-list 真实下探
  const setup = await page.evaluate(() => {
    const g = SGS_UI._state().game;
    const human = document.getElementById('human-panel');
    const humanTop = human ? human.getBoundingClientRect().top : window.innerHeight;
    const seats = Array.prototype.slice.call(document.querySelectorAll('#seats .seat'));
    const equipped = [];
    let seatCount = 0;
    seats.forEach((s, i) => {
      seatCount += 1;
      const r = s.getBoundingClientRect();
      if (!(r.bottom <= humanTop * 0.85)) return; // 只装备顶排（不与玩家区同层）
      const p = g.players[Number(s.dataset.seat)];
      if (!p || !p.equips) return;
      const mk = (n, su, rk, id) => g.makeCard(n, su, rk, id);
      p.equips.weapon = mk('qinggang', 'spade', 6, 9100 + i * 10);
      p.equips.armor = mk('bagua', 'club', 2, 9101 + i * 10);
      p.equips.defhorse = mk('dilu', 'club', 5, 9102 + i * 10);
      p.equips.offhorse = mk('chitu', 'heart', 5, 9103 + i * 10);
      equipped.push(Number(s.dataset.seat));
    });
    if (equipped.length) SGS_UI.render(g);
    return { seats: seatCount, equipped: equipped, humanTop: +humanTop.toFixed(2) };
  });
  await sleep(350); // clampSeatBeads 的 rAF 已完成（外挂栏 top 按珠子实测下移）
  // 把测量/对照组函数注入页面，让「造态 → render → 实测」在同一个同步 evaluate 内完成：
  // demo 模式引擎会继续推进并覆盖 g.pendingRequest（实测会把询问无懈换成真实【过河拆桥】请求），
  // 同步执行可消除竞态，测到的就是该状态当帧的真实布局。
  await page.evaluate((src) => { window.__g2Measure = (new Function('return (' + src + ')'))(); }, measureWuguTrayInPage.toString());
  await page.evaluate((src) => { window.__g2Control = (new Function('return (' + src + ')'))(); }, applyG2ControlInPage.toString());
  await page.evaluate((src) => { window.__wuguTopRowControl = (new Function('return (' + src + ')'))(); }, applyWuguTopRowControlInPage.toString());
  await page.evaluate((src) => { window.__revealBelowControl = (new Function('return (' + src + ')'))(); }, applyRevealBelowControlInPage.toString());
  const rows = await page.evaluate(({ controlMode, revealControl }) => {
    const g = SGS_UI._state().game;
    const M = window.__g2Measure;
    const C = controlMode === 'toprow' ? window.__wuguTopRowControl : window.__g2Control;
    const RC = revealControl === 'below' ? window.__revealBelowControl : null;
    const out = [];
    const N = Math.max(1, Math.min(8, g.players.filter((p) => p && p.alive !== false).length));
    const names = ['杀', '闪', '桃', '过河拆桥', '顺手牵羊', '决斗', '南蛮入侵', '万箭齐发'].slice(0, N);
    const suits = ['♠7', '♥2', '♦3', '♣4', '♦5', '♥K', '♠2', '♥A'].slice(0, N);
    // show：五谷亮出
    g.pendingRequest = null;
    g.logs = [];
    g.logs.push({ type: 'info', text: '【五谷丰登】亮出：' + names.map((n, i) => '【' + n + '】' + suits[i]).join('、') });
    SGS_UI.render(g);
    out.push({ state: 'show', control: controlMode ? C(controlMode) : null, revealControl: null, measure: M() });
    // wuxie：逐目标询问无懈（真实请求形状：type=response need=wuxie card.name=wugu）
    // 同帧再推一条真实无懈战报（js/ui.js handleRevealLog 的正则口径），触发 .reveal-box.is-on：
    // 950ms 定时器在同步 evaluate 内不会触发，所以 render 后立刻测量就是 reveal 的真实当帧位置。
    const t = g.players.find((p) => p && !p.isHuman && p.alive !== false);
    g.pendingRequest = { type: 'response', need: 'wuxie', card: { name: 'wugu' }, targetSeat: t ? t.seat : 0, negated: false };
    const caster = t && t.general && t.general.name ? t.general.name : '貂蝉';
    g.logs.push({ type: 'wuxie', text: caster + ' 使用【无懈可击】抵消了 【五谷丰登】' });
    SGS_UI.render(g);
    // A2 对照组：清掉 --reveal-top/--reveal-scale，强制 reveal 紧贴托盘正下方（旧位置）
    const rc = RC ? RC() : null;
    out.push({ state: 'wuxie', control: controlMode ? C(controlMode) : null, revealControl: rc, measure: M() });
    // pick：五谷选牌中（.is-picking）
    const me = g.players[g.humanSeat];
    const mk = (n, s, r, id) => g.makeCard(n, s, r, id);
    const cards = [mk('sha', 'spade', 7, 93001), mk('shan', 'heart', 2, 93002), mk('tao', 'diamond', 3, 93003)];
    const req = { type: 'pickFrom', player: me, cards: cards, reason: '五谷丰登：选择一张牌获得' };
    g.pendingRequest = req;
    SGS_UI.request(req, function () {});
    out.push({ state: 'pick', control: controlMode ? C(controlMode) : null, revealControl: null, measure: M() });
    return out;
  }, { controlMode: controlMode, revealControl: revealControl });
  rows.forEach((row) => { row.judge = judgeWuguTray(row.measure, vp.id, row.state); });
  const issues = [];
  rows.forEach((row) => row.judge.forEach((msg) => issues.push({ level: 'P1', type: msg, selector: '.wugu-tray.is-on', viewport: vp.id, state: row.state, scene: 'wugu_tray', measure: '' })));
  return { viewport: vp.id, width: vp.width, height: vp.height, control: control, controlMode: controlMode, revealControl: revealControl, controlSpec: rows[0] && rows[0].control ? rows[0].control.spec : null, revealControlSpec: (rows[1] && rows[1].revealControl) ? rows[1].revealControl.spec : null, setup: setup, draft: draft, rows: rows, issues: issues, shotPath: '' };
}

// E1/E8/E9：新增场景需要真实对局（等引擎把人类出牌请求送上来），不再用 demo/freeze 伪造。
async function startRealGameForScene(page, mode, dual, seed, _attempt = 0, roleReq) {
  roleReq = roleReq || ROLE_REQ;
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ mode, dual }) => {
    const m = document.querySelector('#seg-mode [data-mode="' + mode + '"]');
    if (m) m.click();
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (dual && d && !d.classList.contains('is-on')) d.click();
    const pace = document.querySelector('#seg-pace [data-pace="fast"]');
    if (pace) pace.click();
    document.getElementById('btn-start').click();
  }, { mode, dual });
  await page.waitForFunction(() => document.getElementById('screen-select') && document.getElementById('screen-select').classList.contains('is-active'), { timeout: 20000 });
  // 特殊场景默认要求人类主公（主公首回合，前面没有 AI 行动）；
  // --role=nonlord 时改为要求非主公，用于 V5「修完后人类主公 / 非主公各跑一遍」。
  if (mode === '5p' || mode === '8p') {
    const role = await page.evaluate(() => { const s = SGS_UI._state(); const g = s.game; return g && g.players && g.players[g.humanSeat] && g.players[g.humanSeat].role; });
    const bad = roleReq === 'lord' ? role !== 'lord' : (roleReq === 'nonlord' ? role === 'lord' : false);
    if (bad) {
      if (_attempt < 29) { await sleep(80); return startRealGameForScene(page, mode, dual, seed, _attempt + 1, roleReq); }
      throw new Error('特景开局 30 次未拿到人类 ' + roleReq + '（最后 ' + role + '）');
    }
  }
  await page.evaluate(async ({ dual }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 240; i++) {
      const s = SGS_UI._state();
      const g = s.game;
      if (g && g.started && document.getElementById('screen-game').classList.contains('is-active')) return;
      const req = s.pending && s.pending.req;
      if (req && req.type === 'chooseGeneral') {
        const need = req.dualStep ? 1 : (req.dual ? (dual ? 2 : 1) : 1);
        for (let k = 0; k < need; k++) {
          const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
          if (c) c.click();
          await sleep(80);
        }
        const b = document.getElementById('btn-general-confirm');
        if (b && !b.disabled) b.click();
        await sleep(120);
        continue;
      }
      const o = document.querySelectorAll('#modal-root .option-btn');
      if (o.length) { o[o.length - 1].click(); await sleep(120); continue; }
      // 发不发动这类询问在操作条：点左侧的「不发动」；刚出现的 250ms 内不认点击
      const bo = document.querySelector('#action-bar [data-act="option"]:not(.is-primary)');
      if (bo) { await sleep(270); bo.click(); await sleep(120); continue; }
      await sleep(120);
    }
    throw new Error('选将/开局超时');
  }, { dual });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 20000 });
  // 让 AI 回合自然推进到人类出牌；期间人类的可选请求按“不发动/不响应”放行
  const end = Date.now() + 90000;
  let last = null;
  while (Date.now() < end) {
    const st = await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game; const req = s.pending && s.pending.req;
      return { over: !!(g && g.over), paused: !!(g && g.paused), resume: !!(document.getElementById('resume-overlay') && document.getElementById('resume-overlay').classList.contains('is-on')), type: req && req.type, human: !!(req && req.player && req.player.isHuman), prompt: (document.getElementById('tb-prompt') || {}).textContent || '' };
    });
    last = st;
    if (st.resume) { await page.evaluate(() => { const b = document.getElementById('btn-resume'); if (b) b.click(); }); await sleep(250); continue; }
    if (st.paused) { await page.evaluate(() => { try { SGS_UI._state().game.setPaused(false); } catch (e) {} }); await sleep(120); continue; }
    if (st.over) throw new Error('对局在等待出牌前结束');
    if (st.type === 'play' && st.human) {
      // 人类出牌请求只等阶段大字消失，绝不能 answerPending —— 否则会把人类回合直接过掉。
      if (/轮到你出牌/.test(st.prompt)) return;
      await sleep(300); continue;
    }
    if (st.type && st.human) {
      await page.evaluate(() => { const s = SGS_UI._state(), r = s.pending && s.pending.req; if (r && r.type === 'chooseOption') { const o = r.options || []; const l = o[o.length - 1]; try { SGS_UI.answerPending(l && l.id != null ? l.id : null); } catch (e) { try { SGS_UI.answerPending(null); } catch (e2) {} } } else { try { SGS_UI.answerPending(null); } catch (e) {} } });
      await sleep(220); continue;
    }
    await sleep(220);
  }
  throw new Error('等待真实人类出牌超时：' + JSON.stringify(last));
}

/* V2：技能列矩阵场景。真实 5p 双将开局后，用真实武将逐组替换人类武将
 * （单将 3/4 技能；双将 3/4/5/6 技能；单将真实数据最大 4 技能，5/6 只能双将覆盖），
 * 每组重渲染并跑一次 auditPage（scene='skills'），断言「有技能就至少显示首行」。 */
async function startAnyRealGame(page, mode, dual, seed) {
  await page.goto(BASE + '?screen=home&t=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => document.getElementById('screen-menu') && document.getElementById('screen-menu').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(({ mode, dual }) => {
    const m = document.querySelector('#seg-mode [data-mode="' + mode + '"]');
    if (m) m.click();
    const d = document.querySelector('#seg-dual [data-dual="' + (dual ? 'on' : 'off') + '"]');
    if (dual && d && !d.classList.contains('is-on')) d.click();
    const pace = document.querySelector('#seg-pace [data-pace="fast"]');
    if (pace) pace.click();
    document.getElementById('btn-start').click();
  }, { mode, dual });
  await page.waitForFunction(() => document.getElementById('screen-select') && document.getElementById('screen-select').classList.contains('is-active'), { timeout: 20000 });
  await page.evaluate(async ({ dual }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 240; i++) {
      const s = SGS_UI._state();
      if (s.game && s.game.started && document.getElementById('screen-game').classList.contains('is-active')) return;
      const req = s.pending && s.pending.req;
      if (req && req.type === 'chooseGeneral') {
        const need = req.dualStep ? 1 : (req.dual ? (dual ? 2 : 1) : 1);
        for (let k = 0; k < need; k++) {
          const c = [...document.querySelectorAll('#general-row .gcard')].find((x) => x.getAttribute('aria-disabled') !== 'true' && !x.classList.contains('is-picked'));
          if (c) c.click();
          await sleep(80);
        }
        const b = document.getElementById('btn-general-confirm');
        if (b && !b.disabled) b.click();
        await sleep(120);
        continue;
      }
      const o = document.querySelectorAll('#modal-root .option-btn');
      if (o.length) { o[o.length - 1].click(); await sleep(120); continue; }
      // 发不发动这类询问在操作条：点左侧的「不发动」；刚出现的 250ms 内不认点击
      const bo = document.querySelector('#action-bar [data-act="option"]:not(.is-primary)');
      if (bo) { await sleep(270); bo.click(); await sleep(120); continue; }
      await sleep(120);
    }
    throw new Error('选将/开局超时');
  }, { dual });
  await page.waitForFunction(() => { const s = SGS_UI._state(); return s.game && s.game.started; }, { timeout: 20000 });
  await page.evaluate(() => { const g = SGS_UI._state().game; if (g) { g.paceFactor = 0; g.pause = () => Promise.resolve(); } });
}

const SKILL_FIXTURES = [
  { label: 'single-3', dual: false, main: '张角' },
  { label: 'single-4', dual: false, main: '董卓' },
  { label: 'dual-3', dual: true, main: '刘备', sub: '关羽' },
  { label: 'dual-4', dual: true, main: '刘备', sub: '诸葛亮' },
  { label: 'dual-5', dual: true, main: '刘备', sub: '张角' },
  { label: 'dual-6', dual: true, main: '张角', sub: '卧龙诸葛亮' },
];

async function runSkillMatrixScene(page, vp, mode, scene, whitelist) {
  if (mode !== '5p') return { issues: [], beadAudit: [], idle: { idle: true, residue: [] }, skillMatrix: [] };
  let started = false, lastErr = null;
  for (let attempt = 0; attempt < 3 && !started; attempt++) {
    try { await startAnyRealGame(page, '5p', true, 20261127 + attempt); started = true; }
    catch (e) { lastErr = e; await sleep(300); }
  }
  if (!started) throw lastErr;
  // 定住对局：不然检查途中电脑还在出牌，换上的武将可能弹出观星等面板盖住牌桌，造成误报
  await page.evaluate(async () => {
    const g = SGS_UI._state().game;
    g.agents.forEach((a) => { a.decide = () => new Promise(() => {}); });
    if (SGS_UI._state().pending) SGS_UI.answerPending(null);
    await new Promise((r) => setTimeout(r, 400));
  });
  const issues = [], matrix = [];
  for (const fx of SKILL_FIXTURES) {
    const meta = await page.evaluate(({ fx }) => {
      const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat];
      const all = Object.keys(SGS_DATA.GENERALS || {}).map((k) => SGS_DATA.GENERALS[k]).filter((x) => x && x.name && Array.isArray(x.skills));
      const byName = (n) => all.find((x) => x.name === n);
      const a = byName(fx.main), b = fx.dual ? byName(fx.sub) : null;
      if (!a || (fx.dual && !b)) return { error: 'fixture 武将不存在：' + fx.main + (fx.dual ? '/' + fx.sub : '') };
      me.general = Object.assign({}, a); me.general.skills = (a.skills || []).slice();
      me.name = a.name; me.skills = (a.skills || []).slice();
      me.secondGeneral = null; me.dualInactiveSkills = [];
      if (b && g.mergeSecondGeneral) g.mergeSecondGeneral(me, Object.assign({}, b, { skills: (b.skills || []).slice() }));
      if (g.grantSkills) g.grantSkills(me);
      SGS_UI.render(g);
      return { total: (me.skills || []).length + (me.dualInactiveSkills || []).length, names: me.name + (me.secondGeneral ? '/' + me.secondGeneral.name : ''), skills: (me.skills || []).slice() };
    }, { fx });
    if (meta.error) throw new Error(meta.error);
    await sleep(260);
    const geo = await page.evaluate(() => {
      const R = (el) => { const r = el.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), h: +r.height.toFixed(1) }; };
      const vis = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
      const rows = Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(vis).map((e) => ({ text: e.textContent.trim().slice(0, 8), rect: R(e) }));
      const more = document.querySelector('#me-skills .skill-more');
      const block = document.querySelector('.me-skills-block');
      const panel = document.getElementById('human-panel');
      return { rows: rows, more: more ? more.textContent.trim() : null, block: block ? R(block) : null, panel: panel ? R(panel) : null, compact: panel ? panel.classList.contains('is-skill-compact') : null, clipped: block ? block.scrollHeight > block.clientHeight + 2 : false };
    });
    const opts2 = { whitelist, keySel: SELECTOR_KEY, textSel: SELECTOR_TEXT, clickSel: SELECTOR_INTERACTIVE, overlaySel: OVERLAY_SEL, scene: 'skills', mode, mobile: OLD_MOBILE_IDS.indexOf(vp.id) >= 0, mobileLandscape: MOBILE_LANDSCAPE.indexOf(vp.id) >= 0, highres: HIGH_RES_IDS.indexOf(vp.id) >= 0, vp: { width: vp.width, height: vp.height }, fixture: { label: fx.label, total: meta.total, dual: !!fx.dual, names: meta.names } };
    const found = await page.evaluate(auditPage, opts2);
    found.issues.forEach((i) => { i.skillFixture = fx.label; issues.push(i); });
    matrix.push({ fixture: fx.label, total: meta.total, names: meta.names, shown: geo.rows.length, heights: geo.rows.map((r) => +r.rect.h.toFixed(1)), more: geo.more, compact: geo.compact, clipped: geo.clipped, block: geo.block, panel: geo.panel });
  }
  return { issues: issues, beadAudit: [], idle: { idle: true, residue: [] }, skillMatrix: matrix };
}

/* X1/X6（复核5）：选目标态瞄准线断言。
 * - X1：每个实际画出的 marker 内 path 计算样式必须 fill≠none、stroke=none、filter=none；
 *   三角形几何（3 点闭合、2px 处宽度 ≤ 底边 0.5）、底边 ≥ 实际线宽 + 6px；线 path 必须带 .aim-stroke。
 * - X6：层在座位/玩家区之上、按钮/横幅/弹窗之下；起点自己立绘外沿外 4～8px（不在立绘内）；
 *   箭头尖在目标座位外沿外 4～8px；膨胀后的线不得与目标序号/脸/名字条、途中座位脸/名字条、
 *   选中手牌牌名区相交；近目标必须有 picked 线和三角（不足以画时才可省略）；避让退回要计数。
 * - 保留原有目标序号可见/不压名字条/压脸/尺寸断言。
 */
function auditAimState(opts) {
  const out = [];
  // page.evaluate 只序列化本函数，内部工具必须定义在函数体内。
  const glowFromFilter = (filter) => {
    const m = String(filter || '').match(/(\d+(?:\.\d+)?)px/g) || [];
    let best = 0;
    m.forEach((x) => { const v = parseFloat(x); if (v > best) best = v; });
    return best;
  };
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const inter = (a, b) => a && b && a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5;
  const distToRect = (x, y, r) => { const dx = Math.max(r.l - x, 0, x - r.r); const dy = Math.max(r.t - y, 0, y - r.b); return Math.sqrt(dx * dx + dy * dy); };
  const inRect = (x, y, r) => x > r.l && x < r.r && y > r.t && y < r.b;
  const phone = innerHeight <= 640;
  const layer = document.getElementById('aim-layer');
  if (!layer) return { issues: [['P1', '瞄准线层缺失', '#aim-layer', '']], meta: null };
  const L = layer.getBoundingClientRect();
  const localRect = (r) => ({ l: r.l - L.left, t: r.t - L.top, r: r.r - L.left, b: r.b - L.top, w: r.w, h: r.h });
  const paths = Array.from(layer.querySelectorAll('path')).filter((p) => !p.closest('defs'));
  const linePaths = paths.filter((p) => /(^|\s)aim-stroke(\s|$)/.test(String(p.getAttribute('class') || '')));
  const pickedSeats = Array.from(document.querySelectorAll('#seats .seat.seat-picked'));
  const allSeats = Array.from(document.querySelectorAll('#seats .seat')).filter(vis);
  const portrait = document.getElementById('me-portrait');
  const pr = portrait ? R(portrait) : null;

  /* ---------- 目标序号（保留 W1/W2 断言） ---------- */
  pickedSeats.forEach((seat) => {
    const order = seat.querySelector('.seat-target-order');
    if (!order || !vis(order)) { out.push(['P1', '选目标态序号不可见', '#seats .seat-target-order', 'seat=' + seat.dataset.seat + ' phase=' + opts.phase]); return; }
    const or = R(order), cx = (or.l + or.r) / 2, cy = (or.t + or.b) / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!(hit && (hit === order || order.contains(hit)))) out.push(['P1', '目标序号中心被遮挡', '#seats .seat[data-seat="' + seat.dataset.seat + '"] .seat-target-order', 'hit=' + (hit ? (hit.className || hit.tagName) : 'null') + ' phase=' + opts.phase]);
    const name = seat.querySelector('.seat-name');
    if (name && vis(name) && inter(or, R(name))) out.push(['P1', '目标序号压名字条', '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'phase=' + opts.phase]);
    if (phone) {
      const sr = R(seat);
      const face = { l: sr.l + sr.w * 0.2, r: sr.l + sr.w * 0.8, t: sr.t + sr.h * 0.15, b: sr.t + sr.h * 0.7 };
      if (inter(or, face)) out.push(['P1', '手机目标序号压立绘', '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'phase=' + opts.phase + ' order=' + JSON.stringify(or)]);
      if (or.w < 18 || or.w > 22) out.push(['P2', '手机目标序号尺寸非 20px', '#seats .seat-target-order', or.w.toFixed(1) + 'px phase=' + opts.phase]);
    } else {
      const sr = R(seat);
      const face = { l: sr.l + sr.w * 0.2, r: sr.l + sr.w * 0.8, t: sr.t + sr.h * 0.15, b: sr.t + sr.h * 0.7 };
      if (or.w < 26 || or.w > 28) out.push(['P2', '平板目标序号尺寸非 27px', '#seats .seat-target-order', or.w.toFixed(1) + 'px phase=' + opts.phase]);
      const fs = parseFloat(getComputedStyle(order).fontSize) || 0;
      if (fs < 13) out.push(['P2', '平板目标序号字号<13px', '#seats .seat-target-order', fs.toFixed(1) + 'px phase=' + opts.phase]);
      if (inter(or, face)) out.push(['P1', '平板目标序号压立绘', '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'phase=' + opts.phase + ' order=' + JSON.stringify(or)]);
      if (Math.abs((or.t + or.b) / 2 - sr.t) > 6) out.push(['P2', '平板目标序号未骑座位上沿', '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'phase=' + opts.phase + ' orderY=' + ((or.t + or.b) / 2).toFixed(1) + ' seatTop=' + sr.t.toFixed(1)]);
      [['身份珠', '.seat-role'], ['势力珠', '.seat-kingdom']].forEach((pair) => {
        const bead = seat.querySelector(pair[1]);
        if (bead && vis(bead) && inter(or, R(bead))) out.push(['P1', '平板目标序号压' + pair[0], '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'phase=' + opts.phase]);
      });
    }
  });

  /* ---------- 线 path 必须都带 .aim-stroke（X1 样式隔离） ---------- */
  paths.forEach((p) => {
    if (/(^|\s)aim-stroke(\s|$)/.test(String(p.getAttribute('class') || ''))) return;
    out.push(['P1', '瞄准线 path 缺少 aim-stroke 类', '#screen-game .aim-layer path', 'class=' + (p.getAttribute('class') || '') + ' phase=' + opts.phase]);
  });

  /* ---------- 复核9 V1：目标线必须是单段直线 M x y L x y，不得含 Q/C/A ----------
     picked / hover / candidate / transient / 借刀两段、以及白芯 is-core 全部按同一口径。
     --curve-control 时 UI 用 __AIM_FORCE_CURVE 把 picked 线画成二次贝塞尔，本断言必须报 P1。 */
  let straightOk = 0, straightBad = 0;
  const straightSamples = [];
  linePaths.forEach((p) => {
    const d = String(p.getAttribute('d') || '').trim();
    if (/^M\s*-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+L\s*-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?$/.test(d)) { straightOk += 1; return; }
    straightBad += 1;
    if (straightSamples.length < 3) straightSamples.push(d);
    out.push(['P1', '瞄准线不是单段直线（含曲线或多余段）', '#screen-game .aim-layer path.aim-stroke', 'd=' + d + ' phase=' + opts.phase]);
  });

  /* ---------- marker：计算样式 + 三角形几何 + 底边尺寸 ---------- */
  const markerSeen = new Set();
  const markerInfo = [];
  const triangleInfo = (mp) => {
    const d = String(mp.getAttribute('d') || '');
    const nums = d.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || nums.length !== 6) return null;
    const pts = [[+nums[0], +nums[1]], [+nums[2], +nums[3]], [+nums[4], +nums[5]]];
    const zClosed = /z\s*$/i.test(d);
    const dist = (a, b) => Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]));
    const ab = dist(pts[0], pts[1]), bc = dist(pts[1], pts[2]), ca = dist(pts[2], pts[0]);
    const sides = [{ a: pts[1], b: pts[2], apex: pts[0], len: bc }, { a: pts[2], b: pts[0], apex: pts[1], len: ca }, { a: pts[0], b: pts[1], apex: pts[2], len: ab }];
    sides.forEach((sd) => {
      const mid = [(sd.a[0] + sd.b[0]) / 2, (sd.a[1] + sd.b[1]) / 2];
      const ux = sd.b[0] - sd.a[0], uy = sd.b[1] - sd.a[1];
      const ul = Math.max(1e-6, Math.sqrt(ux * ux + uy * uy));
      sd.height = Math.abs((sd.apex[0] - sd.a[0]) * uy - (sd.apex[1] - sd.a[1]) * ux) / ul;
    });
    sides.sort((x, y) => y.height - x.height);
    const base = sides[0];
    const mid = [(base.a[0] + base.b[0]) / 2, (base.a[1] + base.b[1]) / 2];
    const symmetry = Math.abs(dist(base.a, base.apex) - dist(base.b, base.apex)) / Math.max(base.len, 1);
    return { pts: pts, closed: zClosed, base: base.len, height: base.height, symmetry: symmetry, area: Math.abs((pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[2][0] - pts[0][0]) * (pts[1][1] - pts[0][1])) / 2 };
  };
  let arrowCount = 0;
  const markerById = {};
  linePaths.forEach((p) => {
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    if (!mm) return;
    markerById[mm[1]] = p;
  });
  Object.keys(markerById).forEach((id) => {
    const p = markerById[id];
    const cls = String(p.getAttribute('class') || '');
    const mk = document.getElementById(id);
    const mp = mk && mk.querySelector('path');
    if (!mk || !mp) { out.push(['P1', '瞄准箭头 marker 缺失', '#' + id, 'phase=' + opts.phase]); return; }
    markerSeen.add(id);
    arrowCount += 1;
    const mc = getComputedStyle(mp);
    const fillNone = !mc.fill || mc.fill === 'none' || /rgba\([^)]*,\s*0\)/.test(mc.fill);
    const strokeOn = mc.stroke && mc.stroke !== 'none';
    const filterOn = mc.filter && mc.filter !== 'none';
    if (fillNone || strokeOn || filterOn) {
      out.push(['P1', '箭头被线条样式命中', '#' + id, 'fill=' + mc.fill + ' stroke=' + mc.stroke + ' filter=' + mc.filter + ' phase=' + opts.phase]);
    }
    const tri = triangleInfo(mp);
    if (!tri || !tri.closed || tri.area < 1 || tri.symmetry > 0.08 || fillNone || strokeOn || filterOn) {
      out.push(['P1', '箭头形状不是三角形', '#' + id, 'd=' + (mp.getAttribute('d') || '') + ' fill=' + mc.fill + ' stroke=' + mc.stroke + ' strokeWidth=' + mc.strokeWidth + ' filter=' + mc.filter + ' phase=' + opts.phase]);
    }
    const units = mk.getAttribute('markerUnits') || 'strokeWidth';
    if (units !== 'userSpaceOnUse') out.push(['P1', '瞄准箭头未使用固定像素', '#' + id, 'markerUnits=' + units + ' phase=' + opts.phase]);
    const vb = String(mk.getAttribute('viewBox') || '0 0 10 10').trim().split(/\s+/).map(Number);
    const mw = parseFloat(mk.getAttribute('markerWidth')) || 0;
    const mh = parseFloat(mk.getAttribute('markerHeight')) || mw;
    const sw = parseFloat(getComputedStyle(p).strokeWidth) || 0;
    const cand = /(^|\s)is-candidate(\s|$)/.test(cls);
    let bb = null;
    try { bb = mp.getBBox(); } catch (e) { bb = null; }
    if (!bb || !(vb[2] > 0) || !(vb[3] > 0)) return;
    const base = bb.height * mh / vb[3];
    const len = bb.width * mw / vb[2];
    if (base < sw + 6 - 0.1) out.push(['P1', '箭头底边不足线宽+6px', '#' + id, 'base=' + base.toFixed(1) + ' sw=' + sw.toFixed(1) + ' phase=' + opts.phase]);
    if (!cand) {
      const band = phone ? [10.9, 12.6] : [15, 16.6];
      if (base < band[0] - 0.1 || base > band[1] + 0.1) out.push(['P1', '瞄准箭头超出档位尺寸', '#' + id, 'base=' + base.toFixed(1) + ' band=' + band.join('~') + ' units=' + units + ' phase=' + opts.phase]);
    } else {
      const main = phone ? 12 : 16;
      if (base > main + 0.6) out.push(['P2', '候选箭头大于主箭头', '#' + id, 'base=' + base.toFixed(1) + ' main=' + main + ' phase=' + opts.phase]);
    }
    // 形状像素口径的 DOM 等价检查：2px 处垂直宽度 ≤ 底边 × 0.5
    const basePx = tri ? tri.base * mh / vb[3] : 0;
    const heightPx = tri ? tri.height * mw / vb[2] : 0;
    const widthAt2 = tri && heightPx > 0 ? basePx * (2 / heightPx) : 999;
    if (widthAt2 > basePx * 0.5 + 0.6) out.push(['P1', '箭头尖端2px宽度超过底边一半', '#' + id, 'w2=' + widthAt2.toFixed(1) + ' base=' + basePx.toFixed(1) + ' phase=' + opts.phase]);
    markerInfo.push({ id: id, cls: cls, base: base, len: len, sw: sw, fill: mc.fill, stroke: mc.stroke, filter: mc.filter, tri: !!tri });
  });

  /* ---------- 起点 / 终点 / 箭头尖 ---------- */
  const startChecks = [];
  const endChecks = [];
  linePaths.forEach((p) => {
    const cls = String(p.getAttribute('class') || '');
    if (!/(^|\s)(is-picked|is-hover|is-candidate)(\s|$)/.test(cls)) return;
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    if (!total) return;
    const s0 = p.getPointAtLength(0);
    const vx = L.left + s0.x, vy = L.top + s0.y;
    if (pr) {
      const d = distToRect(vx, vy, pr);
      const inside = inRect(vx, vy, pr);
      if (inside || d < 2.5) out.push(['P1', '起点在立绘内', '#screen-game .aim-layer path', 'start=' + Math.round(vx) + ',' + Math.round(vy) + ' portrait=' + Math.round(pr.l) + ',' + Math.round(pr.t) + ' phase=' + opts.phase]);
      else if (d <= 10) {
        if (d < 4 - 0.1 || d > 8 + 0.1) out.push(['P1', '起点不在立绘外沿外4~8px', '#screen-game .aim-layer path', 'd=' + d.toFixed(2) + ' phase=' + opts.phase]);
      } else if (opts.phase === 'jiedao') {
        let best = Infinity;
        allSeats.forEach((seat) => { best = Math.min(best, distToRect(vx, vy, R(seat))); });
        if (best < 4 - 0.1 || best > 8 + 0.1) out.push(['P1', '借刀第二段起点不在持刀者外沿4~8px', '#screen-game .aim-layer path', 'd=' + best.toFixed(2) + ' phase=' + opts.phase]);
      } else {
        out.push(['P1', '起点不在自己立绘外沿', '#screen-game .aim-layer path', 'd=' + d.toFixed(2) + ' phase=' + opts.phase]);
      }
      startChecks.push(+d.toFixed(2));
    }
    const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
    if (!mm) return;
    const mk = document.getElementById(mm[1]);
    if (!mk) return;
    const mw = parseFloat(mk.getAttribute('markerWidth')) || 0;
    const e0 = p.getPointAtLength(total), back = p.getPointAtLength(Math.max(0, total - 1.5));
    const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
    const tipX = L.left + e0.x + Math.cos(ang) * mw, tipY = L.top + e0.y + Math.sin(ang) * mw;
    let bestSeat = null, bestD = Infinity;
    allSeats.forEach((seat) => { const d = distToRect(tipX, tipY, R(seat)); if (d < bestD) { bestD = d; bestSeat = seat; } });
    if (bestD > 60) { out.push(['P1', '瞄准线终点不在目标座位外沿附近', '#screen-game .aim-layer path', 'tip=' + Math.round(tipX) + ',' + Math.round(tipY) + ' bestD=' + bestD.toFixed(1) + ' phase=' + opts.phase]); return; }
    /* V1：两座位过近（直线 < 8px）时 UI 只能画「很短的线/只画箭头」，箭头尖必然落进目标边沿，
       这是 spec 允许的降级；正常长度线段（≥8px）仍严格断言尖端在目标外沿外 6px±1。 */
    const shortLine = total < 8;
    if (!shortLine) {
      if (inRect(tipX, tipY, R(bestSeat))) out.push(['P1', '箭头尖落在座位内', '#seats .seat[data-seat="' + bestSeat.dataset.seat + '"]', 'tip=' + Math.round(tipX) + ',' + Math.round(tipY) + ' phase=' + opts.phase]);
      else if (bestD < 5 - 0.1 || bestD > 7 + 0.1) out.push(['P1', '箭头尖不在目标外沿外5~7px（6±1）', '#seats .seat[data-seat="' + bestSeat.dataset.seat + '"]', 'tipD=' + bestD.toFixed(2) + ' phase=' + opts.phase]);
    }
    // 起点到终点不足「箭头长度 + 8px」才允许不画；足够长却没有 picked 线时由近目标断言兜住。
    endChecks.push({ tipD: +bestD.toFixed(2), seat: bestSeat.dataset.seat, mw: mw, short: shortLine });
  });

  /* ---------- 复核8 X1：AI 瞬时指示线（is-transient）不得与顶栏文字矩形相交 ----------
     顶栏文字包含阶段/提示/读秒/左右两侧计数。膨胀口径与 Y3 相同（线宽/2 + 发光 + 2px）。 */
  const topbarTexts = [];
  if (opts.assertTopbar) {
    const topbar = document.querySelector('#screen-game .topbar');
    if (topbar) {
      Array.prototype.forEach.call(topbar.querySelectorAll('.tb-phase,.tb-prompt,.tb-count,.tb-item'), (el) => {
        if (vis(el)) topbarTexts.push({ kind: '顶栏文字', r: R(el), text: String(el.textContent || '').trim().slice(0, 24) });
      });
    }
  }
  let transientLines = 0, transientTopbarHits = 0, transientTopbarSample = null;
  if (opts.assertTopbar) {
    linePaths.forEach((p) => {
      const cls = String(p.getAttribute('class') || '');
      if (!/(^|\s)is-transient(\s|$)/.test(cls)) return;
      transientLines += 1;
      const total = p.getTotalLength ? p.getTotalLength() : 0;
      if (!total) return;
      const cs = getComputedStyle(p);
      const sw = parseFloat(cs.strokeWidth) || 0;
      const glow = glowFromFilter(cs.filter);
      const inflate = sw / 2 + glow + 2;
      const n = Math.max(12, Math.ceil(total / 2));
      let bad = null, at = null;
      for (let i = 0; i <= n && !bad; i++) {
        const pt = p.getPointAtLength(total * i / n);
        const x = L.left + pt.x, y = L.top + pt.y;
        for (let k = 0; k < topbarTexts.length; k++) {
          const r = topbarTexts[k].r;
          if (x > r.l - inflate && x < r.r + inflate && y > r.t - inflate && y < r.b + inflate) {
            bad = topbarTexts[k]; at = [Math.round(x), Math.round(y)];
            break;
          }
        }
      }
      if (bad) {
        transientTopbarHits += 1;
        if (!transientTopbarSample) transientTopbarSample = { text: bad.text, at: at, cls: cls };
        out.push(['P1', 'AI 瞬时指示线压顶栏文字', '#screen-game .aim-layer path.is-transient', 'text="' + bad.text + '" at=' + at.join(',') + ' inflate=' + inflate.toFixed(1) + ' cls=' + cls + ' phase=' + opts.phase]);
      }
    });
  }
  /* ---------- 层级：层在座位/玩家区之上、按钮/横幅/弹窗之下 ---------- */
  const zOf = (sel) => { const el = document.querySelector(sel); if (!el) return null; const z = parseInt(getComputedStyle(el).zIndex, 10); return isNaN(z) ? null : z; };
  const layerZ = zOf('#aim-layer');
  const seatZ = zOf('#seats .seat') || zOf('#seats');
  const humanZ = zOf('#human-panel');
  const actionZ = zOf('#action-bar');
  const bannerZ = zOf('#skill-banner') || zOf('.skill-banner');
  const modalZ = zOf('#modal-root') || zOf('.modal-root');
  const toastZ = zOf('#toast-root') || zOf('.toast-root');
  if (layerZ == null) out.push(['P1', '瞄准线层没有 z-index', '#aim-layer', 'phase=' + opts.phase]);
  else {
    if ((seatZ != null && layerZ <= seatZ) || (humanZ != null && layerZ <= humanZ)) {
      out.push(['P1', '瞄准线被座位或玩家区遮挡', '#aim-layer', 'layerZ=' + layerZ + ' seatZ=' + seatZ + ' humanZ=' + humanZ + ' phase=' + opts.phase]);
    }
    if ((actionZ != null && layerZ >= actionZ) || (bannerZ != null && layerZ >= bannerZ) || (modalZ != null && layerZ >= modalZ) || (toastZ != null && layerZ >= toastZ)) {
      out.push(['P1', '瞄准线层盖住按钮或弹窗', '#aim-layer', 'layerZ=' + layerZ + ' actionZ=' + actionZ + ' bannerZ=' + bannerZ + ' modalZ=' + modalZ + ' toastZ=' + toastZ + ' phase=' + opts.phase]);
    }
  }
  /* 沿线每 4px 取样：除按钮/横幅/弹窗覆盖点外必须命中本 path。 */
  const ALLOW = '.action-bar,.skill-banner,.phase-banner,.modal-root,.modal,.toast-root,.toast,.reveal-box,.judge-overlay,.pindian-overlay,.rescue-banner,.hand-reveal,.wugu-tray,#resume-overlay,.card-chooser,.hand-card:hover,.topbar,#result-wrap';
  let hitSelf = 0, hitMiss = 0, hitAllowed = 0, firstMiss = null;
  linePaths.forEach((p) => {
    const cls = String(p.getAttribute('class') || '');
    if (!/(^|\s)(is-picked|is-hover)(\s|$)/.test(cls)) return;
    const total = p.getTotalLength ? p.getTotalLength() : 0;
    if (total < 2) return;
    const prev = p.style.pointerEvents;
    p.style.pointerEvents = 'stroke';
    try {
      const n = Math.max(2, Math.ceil(total / 4));
      for (let i = 0; i < n; i++) {
        const pt = p.getPointAtLength(Math.min(total, (i + 0.5) * total / n));
        const el = document.elementFromPoint(L.left + pt.x, L.top + pt.y);
        if (el === p) hitSelf += 1;
        else if (el && el.closest && el.closest(ALLOW)) hitAllowed += 1;
        else { hitMiss += 1; if (!firstMiss) firstMiss = { x: Math.round(L.left + pt.x), y: Math.round(L.top + pt.y), hit: el ? (el.id || el.className || el.tagName) : 'null', cls: cls }; }
      }
    } finally { p.style.pointerEvents = prev; }
  });
  if (hitMiss > 0) out.push(['P1', '瞄准线被座位或玩家区遮挡', '#screen-game .aim-layer path', 'miss=' + hitMiss + ' first=' + JSON.stringify(firstMiss) + ' phase=' + opts.phase]);

  /* ---------- 近目标：足够长就必须有 picked 线和三角 ----------
     V1 起 UI 不再避让障碍（只画起点→目标外沿的单段直线），因此只统计 drawn/skippedNear。 */
  const stats = (typeof SGS_UI !== 'undefined' && SGS_UI._aimStats) ? SGS_UI._aimStats() : null;
  if (opts.phase === 'single') {
    const pickedLineSeats = new Set();
    linePaths.forEach((p) => {
      const cls = String(p.getAttribute('class') || '');
      if (!/(^|\s)is-picked(\s|$)/.test(cls)) return;
      const total = p.getTotalLength ? p.getTotalLength() : 0;
      if (total < 2) return;
      const mm = /url\(#([^)]+)\)/.exec(String(p.getAttribute('marker-end') || ''));
      const mk = mm ? document.getElementById(mm[1]) : null;
      const mw = mk ? parseFloat(mk.getAttribute('markerWidth')) || 0 : 0;
      const e0 = p.getPointAtLength(total), back = p.getPointAtLength(Math.max(0, total - 1.5));
      const ang = Math.atan2(e0.y - back.y, e0.x - back.x);
      const tipX = L.left + e0.x + Math.cos(ang) * mw, tipY = L.top + e0.y + Math.sin(ang) * mw;
      let best = null, bestD = Infinity;
      allSeats.forEach((seat) => { const d = distToRect(tipX, tipY, R(seat)); if (d < bestD) { bestD = d; best = seat; } });
      if (best && bestD < 60) pickedLineSeats.add(best.dataset.seat);
    });
    const geom = (typeof SGS_UI !== 'undefined' && SGS_UI._aimGeom) ? SGS_UI._aimGeom() : { startPad: 4, endPad: 6, arrowPhone: 11, arrowTablet: 16 };
    const rayPoint = (r, towardX, towardY, pad) => {
      const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2;
      let dx = towardX - cx, dy = towardY - cy;
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= l; dy /= l;
      const tx = Math.abs(dx) > 1e-6 ? (r.w / 2 + pad) / Math.abs(dx) : Infinity;
      const ty = Math.abs(dy) > 1e-6 ? (r.h / 2 + pad) / Math.abs(dy) : Infinity;
      const t = Math.min(tx, ty);
      return { x: cx + dx * t, y: cy + dy * t };
    };
    pickedSeats.forEach((seat) => {
      if (pickedLineSeats.has(seat.dataset.seat)) return;
      const sr = R(seat);
      const srr = { l: sr.l, t: sr.t, r: sr.r, b: sr.b, w: sr.w, h: sr.h };
      let nearD = 0;
      if (pr) {
        const prr = { l: pr.l, t: pr.t, r: pr.r, b: pr.b, w: pr.w, h: pr.h };
        const start = rayPoint(prr, (sr.l + sr.r) / 2, (sr.t + sr.b) / 2, geom.startPad);
        const tip = rayPoint(srr, start.x, start.y, geom.endPad);
        nearD = Math.sqrt((tip.x - start.x) * (tip.x - start.x) + (tip.y - start.y) * (tip.y - start.y));
      }
      const need = (phone ? geom.arrowPhone : geom.arrowTablet) + 8;
      if (nearD >= need - 0.2) {
        out.push(['P1', '近目标应有完整短线+三角但未画', '#seats .seat[data-seat="' + seat.dataset.seat + '"]', 'startToTip=' + nearD.toFixed(1) + ' need>=' + need + ' phase=' + opts.phase]);
      }
    });
  }

  const meta = { arrowCount: arrowCount, markers: markerInfo, startChecks: startChecks, endChecks: endChecks, straight: { ok: straightOk, bad: straightBad, samples: straightSamples, lines: linePaths.length }, hierarchy: { hitSelf: hitSelf, hitAllowed: hitAllowed, hitMiss: hitMiss }, layerZ: layerZ, seatZ: seatZ, humanZ: humanZ, actionZ: actionZ, bannerZ: bannerZ, modalZ: modalZ, toastZ: toastZ, stats: stats, topbarTexts: topbarTexts.map((t) => ({ text: t.text, r: t.r })), transientLines: transientLines, transientTopbarHits: transientTopbarHits, transientTopbarSample: transientTopbarSample };
  return { issues: out, meta: meta };
}
async function runSpecialScene(page, vp, mode, scene, whitelist) {
  if ((scene === 'realtarget' || scene === 'judges' || scene === 'hpwrap') && mode !== '5p' && mode !== '8p') return { issues: [], beadAudit: [], idle: { idle: true, residue: [] } };
  const dual = true; // 判定牌/选目标都按双将覆盖，单将由 maxhp 场景另行覆盖
  // V1 定向夹具：--aim8p 把 8p 候选扩到最近两个座位；--curve-control 让 picked 线画成
  // 二次贝塞尔（对照组，直线断言必须报 P1）。旧的 --aim-far / --aim-control 随避让断言一起删除。
  let started = false, lastErr = null;
  for (let attempt = 0; attempt < 3 && !started; attempt++) {
    try { await startRealGameForScene(page, mode, dual, 20261126 + attempt, 0, ROLE_REQ); started = true; }
    catch (e) { lastErr = e; await sleep(300); }
  }
  if (!started) throw lastErr;
  await page.evaluate(async (arg) => {
    const scene = arg.scene, mode = arg.mode, aim8p = !!arg.aim8p;
    if (scene === 'realtarget' && mode === '8p' && arg.aim8p) {
      // W1 8p 候选态夹具：只验瞄准线，隐藏本轮不归属 W1 的距离角标（792/720 的 8p
      // 全座位距离角标与手牌数/珠子有既有几何，不混进箭头断言；单独记录在报告里）。
      const st = document.createElement('style');
      st.id = 'aim8p-fixture';
      st.textContent = '#screen-game .seat-distance{display:none !important}';
      document.head.appendChild(st);
    }
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const s = SGS_UI._state(); const g = s.game; const me = g.players[g.humanSeat];
    function mk(name, suit, rank) { window.__r2seq = (window.__r2seq || 990000) + 1; return g.makeCard(name, suit || 'spade', rank || 3, window.__r2seq); }
    if (scene === 'realtarget') {
      // 注入的【杀】不在开局 req.actions 里会被判 is-unusable；同步补一条与引擎同构的 card 动作
      //（targetCandidates 按当前局面真实计算，保持历史「距离 1 内目标」场景）。这是布局 fixture，
      // 不伪造请求类型；无合法目标时不补动作（8p 人类主公首回合常常距离不够，维持原基线）。
      const sha = mk('sha', 'spade', 7);
      me.hand.push(sha);
      const req = s.pending && s.pending.req;
      const cands = g.players.filter((q) => q.seat !== me.seat && q.alive && g.distance(me, q) <= g.attackRange(me)).map((q) => q.seat);
      // 5p 保持历史「距离内目标」；8p 首回合常常一个合法目标都没有，8p 候选态由
      // `--aim8p` 定向夹具覆盖（见 README/报告），默认特殊场景不注入，避免 8p 所有存活座位
      // 同时显示距离角标时，既有「距离角标压手牌数」几何混进 W1 断言。
      const allAlive = g.players.filter((q) => q.seat !== me.seat && q.alive);
      const fixtureCands = (mode === '8p' && aim8p)
        ? allAlive.slice().sort((a, b) => g.distance(me, a) - g.distance(me, b)).slice(0, 2).map((q) => q.seat)
        : cands;
      if ((mode === '5p' || (mode === '8p' && aim8p)) && req && Array.isArray(req.actions) && fixtureCands.length) {
        req.actions.push({ kind: 'card', subcards: [sha.id], as: 'sha', skill: null, label: '【杀】', targetCandidates: fixtureCands, minTargets: 1, maxTargets: 1, needsTargets: true });
      }
      SGS_UI.render(g);
      await sleep(150);
      const el = document.querySelector('.hand-card[data-cid="' + sha.id + '"]');
      if (el) { el.click(); window.__aimDbg = { found: true, cls: el.className, vis: getComputedStyle(el).visibility }; }
      else window.__aimDbg = { found: false, hand: me.hand.length, cards: document.querySelectorAll('.hand-card').length };
      await sleep(250);
    } else if (scene === 'judges') {
      const js = [mk('lebu', 'spade', 3), mk('bingliang', 'club', 4), mk('shandian', 'spade', 5)];
      g.players.forEach((q) => { q.judges = js.map((c) => Object.assign({}, c, { id: c.id + q.seat * 100 + Math.floor(Math.random() * 100) })); });
      SGS_UI.render(g);
      await sleep(300);
    } else if (scene === 'maxhp') {
      g.players.forEach((q) => { q.maxHp = 10; q.hp = 10; });
      SGS_UI.render(g);
      await sleep(300);
    } else if (scene === 'hpwrap') {
      // U5：覆盖 5～10 体力上限，验证「≤5 单行、换行末行 ≥floor(n/2)」
      const caps = [5, 6, 7, 8, 9, 10];
      g.players.forEach((q, i) => { q.maxHp = caps[i % caps.length]; q.hp = q.maxHp; });
      SGS_UI.render(g);
      await sleep(300);
    }
  }, { scene: scene, mode: mode, aim8p: !!A.aim8p });
  await sleep(350);
  const found = await page.evaluate(auditPage, { whitelist, keySel: SELECTOR_KEY, textSel: SELECTOR_TEXT, clickSel: SELECTOR_INTERACTIVE, overlaySel: OVERLAY_SEL, scene, mode, coverControl: !!A['cover-control'], mobile: OLD_MOBILE_IDS.indexOf(vp.id) >= 0, mobileLandscape: MOBILE_LANDSCAPE.indexOf(vp.id) >= 0, highres: HIGH_RES_IDS.indexOf(vp.id) >= 0, vp: { width: vp.width, height: vp.height } });
  found.idle = { idle: true, residue: [] };
  if (found.railAudit) console.log('V2_RAIL', vp.id, mode, scene, JSON.stringify(found.railAudit));
  if (scene === 'realtarget' && mode === '5p') {
    const aimIssues = [];
    const aimDbg = () => page.evaluate(() => {
      const layer = document.getElementById('aim-layer');
      const lr = layer ? layer.getBoundingClientRect() : { left: 0, top: 0 };
      const exposed = (p) => {
        const total = p.getTotalLength ? p.getTotalLength() : 0;
        if (!total) return 0;
        const n = Math.max(8, Math.ceil(total / 2));
        let v = 0;
        for (let i = 0; i < n; i++) {
          const pt = p.getPointAtLength(Math.min(total, total * (i + 0.5) / n));
          const el = document.elementFromPoint(lr.left + pt.x, lr.top + pt.y);
          if (!el || !el.closest || !el.closest('.seat, #human-panel')) v += total / n;
        }
        return +v.toFixed(1);
      };
      return {
        picked: document.querySelectorAll('#seats .seat-picked').length,
        orders: Array.from(document.querySelectorAll('#seats .seat-target-order')).filter((e) => Number(getComputedStyle(e).opacity) > 0.5).length,
        paths: document.querySelectorAll('#aim-layer > path').length,
        markers: document.querySelectorAll('#aim-layer path[marker-end]').length,
        detail: Array.from(document.querySelectorAll('#aim-layer > path')).map((p) => ({
          cls: String(p.getAttribute('class') || ''), len: +(p.getTotalLength ? p.getTotalLength() : 0).toFixed(1), exposed: exposed(p),
        })),
      };
    });
    const pushAim = (arr) => (arr || []).forEach((it) => aimIssues.push({ level: it[0], type: it[1], selector: it[2], measure: it[3], rect: null }));
    const runAudit = async (phase) => {
      const res = await page.evaluate(auditAimState, { phase: phase });
      pushAim(res && res.issues);
      const m = res && res.meta;
      if (m) console.log('AIM_AUDIT', vp.id, phase, JSON.stringify({ arrows: m.arrowCount, straight: m.straight, start: m.startChecks, end: m.endChecks, hit: m.hierarchy, z: [m.layerZ, m.seatZ, m.humanZ, m.actionZ, m.bannerZ, m.modalZ, m.toastZ], stats: m.stats && { drawn: m.stats.drawn, skipped: m.stats.skippedNear } }));
      return res;
    };
    const clickTargetable = () => page.evaluate(() => {
      const list = Array.from(document.querySelectorAll('#seats .seat.seat-targetable'));
      if (!list.length) return false;
      list[0].click(); return true;
    });
    await runAudit('candidate');
    console.log('AIM_STATE candidate', vp.id, JSON.stringify(await aimDbg()));
    if (await clickTargetable()) {
      await sleep(340);
      await runAudit('single');
      console.log('AIM_STATE single', vp.id, JSON.stringify(await aimDbg()));
    } else {
      const dbg = await page.evaluate(() => { const s = SGS_UI._state(); return { sel: !!(s.sel && s.sel.action), as: s.sel && s.sel.action && s.sel.action.as, req: s.pending && s.pending.req && s.pending.req.type, actions: (s.pending && s.pending.req && (s.pending.req.actions || []).length) || 0, targetable: document.querySelectorAll('#seats .seat-targetable').length, pickedCards: (s.sel && s.sel.cards || []).length, mode: s.game && s.game.mode, dbg: window.__aimDbg }; });
      aimIssues.push({ level: 'P1', type: '选目标态没有可点候选座位', selector: '#seats .seat-targetable', measure: 'phase=single ' + JSON.stringify(dbg), rect: null });
    }
    // V1 对照组：--curve-control 时把 picked 线强制画成二次贝塞尔，直线断言必须报 P1。
    // 在 picked 线还没被取消前做，断完立即恢复直线；没画出 picked 线就没法证明断言有效，记 P1。
    let caughtCurve = null;
    if (A['curve-control']) {
      const pickedN = await page.evaluate(() => document.querySelectorAll('#aim-layer path.is-picked').length);
      await page.evaluate(() => { window.__AIM_FORCE_CURVE = true; if (SGS_UI._redrawAim) SGS_UI._redrawAim(); });
      await sleep(140);
      const curveAudit = await page.evaluate(auditAimState, { phase: 'control-curve' });
      const curveD = (((curveAudit && curveAudit.meta) || {}).straight || {});
      const curveIssues = ((curveAudit && curveAudit.issues) || []).filter((i) => i[1] === '瞄准线不是单段直线（含曲线或多余段）');
      caughtCurve = curveIssues.length > 0;
      // 对照组命中的 P1 原样计入本次结果：这是「检测有效」的正向证据，不是产品回归。
      curveIssues.forEach((it) => aimIssues.push({ level: it[0], type: it[1], selector: it[2], measure: it[3], rect: null }));
      console.log('V1_CURVE_CONTROL', vp.id, JSON.stringify({ pickedLines: pickedN, caught: caughtCurve, straight: curveD, sample: (curveIssues[0] || [])[3] || null }));
      await page.evaluate(() => { window.__AIM_FORCE_CURVE = false; if (SGS_UI._redrawAim) SGS_UI._redrawAim(); });
      if (!caughtCurve) aimIssues.push({ level: 'P1', type: 'V1 曲线对照组未被直线断言拦住', selector: '#aim-layer path.aim-stroke', measure: 'pickedLines=' + pickedN + ' straight=' + JSON.stringify(curveD) + ' phase=control-curve', rect: null });
    }
    // 借刀两目标：给一名 AI 真实武器 + 人类手牌加借刀
    await page.evaluate(() => { const b = document.querySelector('#action-bar [data-act="play-cancel"]'); if (b) b.click(); });
    await sleep(300);
    const jdSetup = await page.evaluate(() => {
      const s = SGS_UI._state(), g = s.game, me = g.players[g.humanSeat];
      const foe = g.players.find((q) => q.seat !== me.seat && q.alive);
      if (!foe) return false;
      foe.equips = foe.equips || {};
      if (!foe.equips.weapon) foe.equips.weapon = g.makeCard('qinglong', 'spade', 5, 992301);
      const jd = g.makeCard('jiedao', 'club', 4, 992302);
      me.hand.push(jd);
      const req = s.pending && s.pending.req;
      const holders = g.players.filter((q) => q.seat !== me.seat && q.alive && q.equips && q.equips.weapon).map((q) => q.seat);
      if (req && Array.isArray(req.actions)) {
        req.actions.push({ kind: 'card', subcards: [jd.id], as: 'jiedao', skill: null, label: '借刀杀人：先选持武器者，再选被杀目标', targetCandidates: holders, minTargets: 2, maxTargets: 2, needsTargets: true, secondStage: 'jiedao' });
      }
      SGS_UI.render(g);
      const el = document.querySelector('.hand-card[data-cid="' + jd.id + '"]');
      if (!el) return false;
      el.click();
      return true;
    });
    await sleep(420);
    if (jdSetup) {
      const h1 = await clickTargetable();
      await sleep(360);
      const h2 = h1 ? await clickTargetable() : false;
      await sleep(360);
      if (h2) { await runAudit('jiedao'); console.log('AIM_STATE jiedao', vp.id, JSON.stringify(await aimDbg())); }
      else aimIssues.push({ level: 'P1', type: '借刀两目标未取到', selector: '#seats .seat-targetable', measure: 'first=' + h1 + ' second=' + h2, rect: null });
    } else {
      aimIssues.push({ level: 'P1', type: '借刀场景构造失败', selector: '#hand', measure: 'weapon/jiedao 注入失败', rect: null });
    }
    // X1/X6 对照组：三个「旧写法」必须分别被断言拦住，证明检测不是永远 PASS；断完立即恢复现场。
    // 1) 旧线条样式 .aim-layer path{fill:none;stroke...}：现在 marker 内有更具体规则；用 !important
    //    复现「旧层叠结果」（当时没有 marker 专用规则），必须报「箭头被线条样式命中 / 形状不是三角形」。
    await page.evaluate(() => {
      const st = document.createElement('style');
      st.id = 'aim-control-oldcss';
      st.textContent = '.aim-layer path{fill:none !important;stroke:#E47816 !important;stroke-width:9px !important;stroke-linecap:round !important;filter:drop-shadow(0 0 16px rgba(228,120,22,.55)) !important}';
      document.head.appendChild(st);
      const layer = document.getElementById('aim-layer');
      if (layer) {
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', 'M 2 120 L 102 120');
        p.setAttribute('class', 'aim-stroke aim-control-line');
        p.setAttribute('marker-end', 'url(#aimArrowGold)');
        p.setAttribute('data-aim-control', 'css');
        layer.appendChild(p);
      }
    });
    const oldCssAudit = await page.evaluate(auditAimState, { phase: 'control-oldcss' });
    const caughtHitStyle = ((oldCssAudit && oldCssAudit.issues) || []).some((i) => i[1] === '箭头被线条样式命中');
    const caughtShape = ((oldCssAudit && oldCssAudit.issues) || []).some((i) => i[1] === '箭头形状不是三角形');
    await page.evaluate(() => {
      const st = document.getElementById('aim-control-oldcss');
      if (st) st.remove();
      const p = document.querySelector('#aim-layer [data-aim-control="css"]');
      if (p) p.remove();
    });
    // 2) 线层 z-index 回到 1：必须报「瞄准线被座位或玩家区遮挡」。
    await page.evaluate(() => {
      const st = document.createElement('style');
      st.id = 'aim-control-z1';
      st.textContent = '#screen-game .aim-layer{z-index:1 !important}';
      document.head.appendChild(st);
    });
    const z1Audit = await page.evaluate(auditAimState, { phase: 'control-z1' });
    const caughtZ = ((z1Audit && z1Audit.issues) || []).some((i) => i[1] === '瞄准线被座位或玩家区遮挡');
    await page.evaluate(() => { const st = document.getElementById('aim-control-z1'); if (st) st.remove(); });
    // 3) 起点临时改回立绘上沿中点：必须报「起点在立绘内」。
    const startPrepared = await page.evaluate(() => {
      const pf = document.getElementById('me-portrait'), layer = document.getElementById('aim-layer');
      if (!pf || !layer) return false;
      const r = pf.getBoundingClientRect(), lr = layer.getBoundingClientRect();
      const x = r.left - lr.left + r.width / 2, y = r.top - lr.top;
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', 'M ' + x.toFixed(1) + ' ' + y.toFixed(1) + ' L ' + (x + 8).toFixed(1) + ' ' + (y - 60).toFixed(1));
      p.setAttribute('class', 'aim-stroke is-picked');
      p.setAttribute('data-aim-control', 'start');
      layer.appendChild(p);
      return true;
    });
    const startAudit = await page.evaluate(auditAimState, { phase: 'control-start' });
    const caughtStart = ((startAudit && startAudit.issues) || []).some((i) => i[1] === '起点在立绘内');
    await page.evaluate(() => { const p = document.querySelector('#aim-layer [data-aim-control="start"]'); if (p) p.remove(); });
    console.log('AIM_CONTROL', vp.id, JSON.stringify({ oldCss: caughtHitStyle && caughtShape, caughtHitStyle: caughtHitStyle, caughtShape: caughtShape, z1: caughtZ, start: caughtStart, startPrepared: startPrepared, curve: caughtCurve }));
    if (!caughtHitStyle || !caughtShape || !caughtZ || !caughtStart || (A['curve-control'] && !caughtCurve)) {
      aimIssues.push({ level: 'P1', type: 'X1/X6 对照组未被断言拦住', selector: '#aim-layer', measure: JSON.stringify({ caughtHitStyle: caughtHitStyle, caughtShape: caughtShape, caughtZ: caughtZ, caughtStart: caughtStart, caughtCurve: caughtCurve }) + ' phase=control', rect: null });
    }
    aimIssues.forEach((it) => found.issues.push(it));
  }
  // W1：8p 只到候选态（选目标态另有与 V8 无关的 dim/distance 既有几何），
  // 但候选态的箭头同样必须是固定像素，不能因为只画候选线就漏检。
  if (scene === 'realtarget' && mode === '8p') {
    const cAudit = await page.evaluate(auditAimState, { phase: 'candidate' });
    ((cAudit && cAudit.issues) || []).forEach((it) => found.issues.push({ level: it[0], type: it[1], selector: it[2], measure: it[3], rect: null }));
    if (cAudit && cAudit.meta) console.log('AIM_AUDIT', vp.id, 'candidate-8p', JSON.stringify({ arrows: cAudit.meta.arrowCount, straight: cAudit.meta.straight, start: cAudit.meta.startChecks, end: cAudit.meta.endChecks, hit: cAudit.meta.hierarchy, z: [cAudit.meta.layerZ, cAudit.meta.seatZ, cAudit.meta.humanZ, cAudit.meta.actionZ, cAudit.meta.bannerZ, cAudit.meta.modalZ, cAudit.meta.toastZ], stats: cAudit.meta.stats && { drawn: cAudit.meta.stats.drawn, skipped: cAudit.meta.stats.skippedNear } }));
    const cDbg = await page.evaluate(() => {
      const s = SGS_UI._state(), req = s.pending && s.pending.req;
      return {
        paths: document.querySelectorAll('#aim-layer > path').length,
        markers: document.querySelectorAll('#aim-layer > path[marker-end]').length,
        markerUnits: document.getElementById('aimArrowGold') ? document.getElementById('aimArrowGold').getAttribute('markerUnits') : null,
        targetable: document.querySelectorAll('#seats .seat-targetable').length,
        aimDbg: window.__aimDbg || null,
        sel: s.sel && { cards: s.sel.cards, action: s.sel.action && s.sel.action.as, targets: s.sel.targets },
        req: req && { type: req.type, actions: (req.actions || []).length },
      };
    });
    console.log('AIM_STATE candidate 8p', vp.id, JSON.stringify(cDbg));
  }
  return found;
}

/* V10（用户实测 2026-11-28）：「更多技能」展开后必须能滚动。
 * 手机短横屏技能块可视高度约 136px，双将 4/5 技能展开后内容更高；
 * 旧规则 overflow:visible 会让后面的行和「收起技能」直接伸出屏幕下沿。
 * 这里真实点击展开，逐行设置 scrollTop，要求每一行与收起按钮都能完整进入
 * 技能块可视区；不靠「元素存在」冒充「用户看得到」。
 * 1.1.3 起手机横屏不再折叠：不得出现「更多技能」，全部技能直接列出、上下滑动可达，
 * 且放不下时必须有「下面还有」的提示（has-skill-below）。
 */
function auditExpandedSkillMore() {
  const R = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01; };
  const out = { issues: [], metrics: null };
  const add = (type, measure) => out.issues.push({ level: 'P1', type, selector: '#me-skills', measure });
  const block = document.querySelector('.me-skills-block');
  const more0 = document.querySelector('#me-skills .skill-more');
  const phone = innerWidth <= 1400 && innerHeight <= 640 && innerWidth > innerHeight;
  if (!block) return out;
  if (phone && more0) add('手机技能列仍有折叠按钮', String(more0.textContent || '').trim());
  if (!more0 || !vis(more0)) { if (!phone) return out; }
  const st = (window.SGS_UI && SGS_UI._state) ? SGS_UI._state() : null;
  const g = st && st.game, me = g && g.players[g.humanSeat];
  const want = me ? ((me.skills || []).length + (me.dualInactiveSkills || []).length) : 0;
  const wasExpanded = !more0 || /收起/.test(String(more0.textContent || ''));
  if (!wasExpanded) more0.click();
  const rows = Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(vis);
  const more = document.querySelector('#me-skills .skill-more');
  const br = R(block);
  const cs = getComputedStyle(block);
  const maxScroll = Math.max(0, block.scrollHeight - block.clientHeight);
  const clipped = block.scrollHeight > block.clientHeight + 2;
  const metrics = { expanded: true, want: want, rows: rows.length, hasMore: !!more, clipped: clipped, overflowY: cs.overflowY, scrollHeight: block.scrollHeight, clientHeight: block.clientHeight };
  if (want && rows.length !== want) add('展开后技能行数与武将技能数不符', `rows=${rows.length} want=${want} more=${more ? String(more.textContent || '').trim() : 'none'}`);
  if (clipped && !/^(auto|scroll)$/.test(cs.overflowY)) add('展开后技能列被裁切且不可滚动', `overflowY=${cs.overflowY} scroll=${block.scrollHeight} client=${block.clientHeight}`);
  if (phone && clipped && block.scrollTop < maxScroll - 4 && !block.classList.contains('has-skill-below')) add('技能列可滑动但没有「下面还有」提示', block.className);
  const reach = (el, label) => {
    if (!el) return;
    const cur = block.scrollTop;
    const topInBlock = el.getBoundingClientRect().top - br.t + cur;
    block.scrollTop = Math.max(0, Math.min(maxScroll, topInBlock));
    const r = R(el), b2 = R(block);
    const ok = r.t >= b2.t - 0.5 && r.b <= b2.b + 0.5 && r.l >= b2.l - 0.5 && r.r <= b2.r + 0.5;
    if (!ok) add('展开后技能行/收起按钮无法滚到可视区', `${label} row=${JSON.stringify(r)} block=${JSON.stringify(b2)} scrollTop=${block.scrollTop}/${maxScroll}`);
    block.scrollTop = cur;
  };
  rows.forEach((row, i) => reach(row, 'row' + (i + 1) + ':' + String(row.textContent || '').replace(/ⓘ/g, '').trim().slice(0, 8)));
  if (more) reach(more, 'more:' + String(more.textContent || '').trim());
  block.scrollTop = 0;
  metrics.reachable = out.issues.length === 0;
  out.metrics = metrics;
  return out;
}

/* 复核8 X1：AI 瞬时指示线（demo 模式真实 AI 出多目标牌）对顶栏文字的断言场景。
 *   node tools/layout_check.js --scene=transient --mode=3v3 --viewport=792x323 --no-shot
 *   node tools/layout_check.js --scene=transient --mode=3v3 --viewport=792x323 --no-shot --transient-control
 * 控制组把瞬时线端点抬进顶栏文字中心（__AIM_TRANSIENT_RAISE_TOPBAR），同一场景必须报
 * 「AI 瞬时指示线压顶栏文字」；V1 起线一律直线，两端都在顶栏下方的直线天然不压文字。 */
async function runTransientScene(page, vp, mode, scene, whitelist) {
  const empty = { issues: [], beadAudit: [], idle: { idle: true, residue: [] } };
  if (['3v3', '5p', '8p'].indexOf(mode) < 0) return empty;
  const control = !!A['transient-control'];
  const seeds = [20261201, 7, 101, 202, 303, 404, 505, 606];
  const issues = [];
  let audited = null, usedSeed = null, sawTransient = 0;
  for (let si = 0; si < seeds.length && !audited; si++) {
    usedSeed = seeds[si];
    try {
      await page.goto(BASE + '?demo=1&mode=' + mode + '&pace=fast&seed=' + usedSeed, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForFunction(() => {
        const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
        return !!(s && s.game && s.game.started);
      }, { timeout: 20000 });
    } catch (e) { continue; }
    const deadline = Date.now() + (control ? 70000 : 45000);
    while (Date.now() < deadline && !audited) {
      const n = await page.evaluate(() => document.querySelectorAll('#aim-layer path.is-transient').length);
      if (n > 0) {
        sawTransient += 1;
        if (control) {
          // 撤掉顶栏钳制后重画同一批瞬时线，再审计；命中一次即可证明断言有效。
          await page.evaluate(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = true; SGS_UI._redrawAim(); });
          const res = await page.evaluate(auditAimState, { phase: 'transient-control', assertTopbar: true });
          const hit = ((res && res.issues) || []).some((i) => i[1] === 'AI 瞬时指示线压顶栏文字');
          if (hit) { audited = { res, hit: true }; break; }
          // 未命中说明这一帧本来就不穿顶栏，恢复钳制继续等下一帧。
          await page.evaluate(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = false; SGS_UI._redrawAim(); });
        } else {
          // 非对照组：不是只看第一帧，而是在 6s 内持续审计有瞬时线的帧，取最差结果。
          const merged = [];
          const seen = new Set();
          const until = Math.min(deadline, Date.now() + 6000);
          let frames = 0;
          while (Date.now() < until) {
            const n2 = await page.evaluate(() => document.querySelectorAll('#aim-layer path.is-transient').length);
            if (n2 > 0) {
              const res2 = await page.evaluate(auditAimState, { phase: 'transient', assertTopbar: true });
              frames += 1;
              ((res2 && res2.issues) || []).forEach((it) => {
                const key = it[1] + '|' + it[3];
                if (!seen.has(key)) { seen.add(key); merged.push([it[0], it[1], it[2], it[3]]); }
              });
              if (merged.some((x) => x[1] === 'AI 瞬时指示线压顶栏文字')) break;
            }
            await sleep(120);
          }
          audited = { res: { issues: merged, meta: { transientLines: frames, transientTopbarHits: merged.filter((x) => x[1] === 'AI 瞬时指示线压顶栏文字').length, sample: (merged.find((x) => x[1] === 'AI 瞬时指示线压顶栏文字') || [])[3] || null } }, hit: merged.some((x) => x[1] === 'AI 瞬时指示线压顶栏文字') };
        }
      }
      if (!audited) await sleep(35);
    }
  }
  if (control) {
    if (!audited || !audited.hit) {
      issues.push({ level: 'P1', type: 'X1 对照组未被断言拦住', selector: '#screen-game .aim-layer path.is-transient', measure: 'seed=' + usedSeed + ' sawTransient=' + sawTransient + ' 未找到撤掉钳制后仍压顶栏文字的帧', rect: null });
    } else {
      // 对照组按预期报错：把命中的 P1 原样计入本次结果（这是检测有效的正向证据，不是产品回归）。
      ((audited.res && audited.res.issues) || []).filter((it) => it[1] === 'AI 瞬时指示线压顶栏文字').forEach((it) => issues.push({ level: it[0], type: it[1], selector: it[2], measure: it[3] + ' phase=control', rect: null }));
      await page.evaluate(() => { window.__AIM_TRANSIENT_RAISE_TOPBAR = false; SGS_UI._redrawAim(); }).catch(() => {});
      console.log('X1_CONTROL_CAUGHT', vp.id, mode, 'seed=' + usedSeed, JSON.stringify(audited.res.meta && audited.res.meta.transientTopbarSample));
    }
  } else if (!audited) {
    issues.push({ level: 'P1', type: '未捕获 AI 多目标瞬时线', selector: '#screen-game .aim-layer path.is-transient', measure: 'seed=' + usedSeed + ' mode=' + mode + ' vp=' + vp.id, rect: null });
  } else {
    ((audited.res && audited.res.issues) || []).forEach((it) => issues.push({ level: it[0], type: it[1], selector: it[2], measure: it[3], rect: null }));
    const m = audited.res.meta || {};
    console.log('AIM_TRANSIENT', vp.id, mode, JSON.stringify({ seed: usedSeed, lines: m.transientLines, topbarHits: m.transientTopbarHits, sample: m.transientTopbarSample, texts: (m.topbarTexts || []).map((t) => t.text), stats: m.stats && { drawn: m.stats.drawn, skippedNear: m.stats.skippedNear } }));
  }
  return { issues, beadAudit: [], idle: { idle: true, residue: [] } };
}

async function runScene(page, vp, mode, scene, whitelist) {
  const animOff = A.anim === 'off' || A['no-anim'];
  if (scene === 'skills') return runSkillMatrixScene(page, vp, mode, scene, whitelist);
  if (scene === 'transient') return runTransientScene(page, vp, mode, scene, whitelist);
  if (scene === 'realtarget' || scene === 'judges' || scene === 'maxhp' || scene === 'hpwrap') {
    return runSpecialScene(page, vp, mode, scene, whitelist);
  }
  // 选将场景独立于对局流程，直接 ?screen=select；原先 select 场景没有接进 runScene（死代码）
  if (scene === 'select' || scene === 'select11') {
    return runSelectScene(page, vp, animOff, scene === 'select11'
      ? { seed: 20261100, lord: true, expectMin: 7 }
      : { seed: 20261119 });
  }
  const url = BASE + '?demo=1&freeze=play&seed=20261116&speed=0&mode=' + mode + (animOff ? '&nofx=1' : '');
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => {
    const s = window.SGS_UI && SGS_UI._state && SGS_UI._state();
    return !!(s && s.game && s.game.players && s.game.players.length);
  }, { timeout: 30000 });
  try {
    await page.waitForFunction(() => {
      const s = SGS_UI._state();
      return !!(s.pending && s.pending.req && s.pending.req.type === 'play');
    }, { timeout: 20000 });
  } catch (e) {
    // 某些模式启动/演示冻结会错过 play 请求；用 UI 公开请求强制进入出牌态，仅测试布局。
    await page.evaluate(() => {
      const s = SGS_UI._state(); const g = s.game;
      if (g && g.players && g.players[0]) SGS_UI.request({ type: 'play', player: g.players[0], actions: [], reason: '布局检查冻结' }, () => {});
    });
    await sleep(250);
  }
  await sleep(150);
  if (animOff) await page.evaluate(() => document.body.classList.add('reduce-motion'));
  await page.evaluate(async (o) => {
    const scene = o.scene;
    const g = SGS_UI._state().game;
    const p = g.players[0];
    const D = window.SGS_DATA || {};
    const CARDS = D.CARDS || {};
    const SKILLS = D.SKILLS || {};
    let seq = 900000;
    function C(name, suit, rank) {
      const def = Object.keys(CARDS).find(k => CARDS[k].name === name) || name;
      const d = CARDS[def] || {};
      return { id: seq++, name: def, suit: suit || 'spade', rank: rank || 1, type: d.type, subtype: d.subtype || null, range: d.range || 0, color: (suit === 'heart' || suit === 'diamond') ? 'red' : 'black' };
    }
    function setHand(n) {
      const cards = [];
      const pool = (g.deck || []).slice(0, n);
      while (cards.length < n) {
        const c = pool[cards.length] || (p.hand && p.hand[cards.length]) || { name: 'sha', suit: 'spade', rank: 1 };
        cards.push(Object.assign({}, c, { id: 800000 + cards.length }));
      }
      p.hand = cards;
    }
    const allGens = Object.keys(D.GENERALS || {}).map(k => D.GENERALS[k]).filter(g => g && g.name && Array.isArray(g.skills));
    const byName = function (name) { return allGens.find(g => g.name === name) || null; };
    const longNameGen = allGens.slice().sort((a, b) => b.name.length - a.name.length)[0] || null;
    const generalSkillDescLen = function (g) {
      return Math.max.apply(null, (g.skills || []).map(function (id) { return ((SKILLS[id] || {}).desc || '').length; }).concat([0]));
    };
    const longDescGen = allGens.slice().sort((a, b) => generalSkillDescLen(b) - generalSkillDescLen(a))[0] || longNameGen;
    const useGen = scene === 'skilldesc' ? longDescGen : longNameGen;
    if (useGen) {
      p.general = Object.assign({}, useGen);
      p.name = useGen.name;
      p.general.skills = (useGen.skills || []).slice();
      p.skills = (useGen.skills || []).slice();
    }
    if (scene === 'dual' || scene === 'dead' || scene === 'skill4') {
      // 双将座位分屏：全部玩家配两名武将，优先用名字最长的组合，覆盖底栏/角标挤压
      const longPairs = ['卧龙诸葛亮', '张昭张纮', '颜良文丑', '孙尚香', '诸葛亮', '夏侯渊', '甄姬', '华佗', '甘宁', '吕蒙'];
      const genOf = function (name) { return byName(name); };
      g.players.forEach(function (q, idx) {
        if (!q) return;
        const mainGen = genOf(longPairs[(idx * 2) % longPairs.length]);
        const subGen = genOf(longPairs[(idx * 2 + 1) % longPairs.length]);
        if (!mainGen || !subGen) return;
        q.general = Object.assign({}, mainGen);
        q.general.skills = (mainGen.skills || []).slice();
        q.skills = q.general.skills.slice();
        q.name = mainGen.name;
        q.secondGeneral = null;
        q.dualInactiveSkills = [];
        if (g.mergeSecondGeneral) g.mergeSecondGeneral(q, Object.assign({}, subGen, { skills: (subGen.skills || []).slice() }));
        else { q.secondGeneral = subGen; q.skills = q.skills.concat(subGen.skills || []); }
        if (g.mode === '1v1' || g.mode === '2v2' || g.mode === '3v3') {
          q.skills = q.skills.filter(function (id) {
            const meta = SKILLS[id];
            if (meta && meta.lord) {
              q.dualInactiveSkills.push({ id: id, name: meta.name || id, from: mainGen.name, reason: '该模式无主公技' });
              return false;
            }
            return true;
          });
        }
        let hp;
        if (g.mode === '5p' || g.mode === '8p') hp = Math.max(1, mainGen.hp + subGen.hp - 3) + (q.role === 'lord' ? 1 : 0);
        else hp = (mainGen.hp <= 3 && subGen.hp <= 3) ? 3 : 4;
        q.maxHp = hp;
        q.hp = Math.min(q.hp || hp, hp);
        q.kingdom = mainGen.kingdom;
        q.gender = mainGen.gender;
      });
      // B0：太史慈 + 卧龙 4 个技能，验证平板/大屏技能列全部展开
      if (scene === 'skill4') {
        const h = g.players[0];
        const taishi = byName('太史慈'), wolong = byName('卧龙诸葛亮');
        if (h && taishi && wolong) {
          h.general = Object.assign({}, taishi); h.general.skills = (taishi.skills || []).slice();
          h.name = taishi.name; h.skills = h.general.skills.slice();
          h.secondGeneral = null; h.dualInactiveSkills = [];
          if (g.mergeSecondGeneral) g.mergeSecondGeneral(h, Object.assign({}, wolong, { skills: (wolong.skills || []).slice() }));
        }
      }
      // 阵亡揭示：A1 需要检查阵亡座位的身份珠不被父级 filter 灰化。
      if (scene === 'dead') {
        const victim = g.players.find(q => q && q.seat !== 0 && q.role !== 'lord') || g.players[1];
        if (victim) {
          victim.alive = false; victim.revealed = true; if (victim.hp > 0) victim.hp = 1;
          // 真实对局阵亡会弃置装备/判定牌；夹具保留装备会造出「阵亡座位外挂栏压动作条」的假 P1。
          victim.equips = { weapon: null, armor: null, offhorse: null, defhorse: null };
          victim.judges = [];
        }
        // A2：另找一个存活、未公开的座位加「忠」标记，覆盖标记珠透明度断言
        const marked = g.players.find(q => q && q !== victim && q.seat !== 0 && q.role !== 'lord' && q.alive);
        if (marked && !g.teamMode && !g.ddzMode) {
          marked.revealed = false;
          if (SGS_UI._debugSeat) SGS_UI._debugSeat(marked.seat, { mark: 'loyalist' });
        }
      }
    }
    let n = scene === 'play1' ? 1 : scene === 'play10' ? 10 : scene === 'play15' ? 15 : scene === 'play20' ? 20 : scene === 'play34' ? 34 : 5;
    setHand(n);
    p.equips = {
      weapon: C('qinggang', 'spade', 6), armor: C('bagua', 'spade', 2),
      offhorse: C('chitu', 'heart', 5), defhorse: C('dilu', 'club', 5),
    };
    p.judges = [C('lebu', 'spade', 3), C('bingliang', 'club', 4)];
    p.hp = Math.max(1, p.maxHp || 4);
    if (String(scene).indexOf('seatmax') === 0) {
      function fullEquips(q) {
        q.equips = { weapon: C('qinggang', 'spade', 6), armor: C('bagua', 'spade', 2), offhorse: C('chitu', 'heart', 5), defhorse: C('dilu', 'club', 5) };
      }
      function hand15(q) {
        const arr = [];
        while (arr.length < 15) {
          const base = (g.deck && g.deck[arr.length]) || (p.hand && p.hand[arr.length]) || { name: 'sha', suit: 'spade', rank: 1 };
          arr.push(Object.assign({}, base, { id: 850000 + arr.length }));
        }
        q.hand = arr;
      }
      function judge3(q) { q.judges = [C('lebu', 'spade', 3), C('bingliang', 'club', 4), C('shandian', 'spade', 5)]; }
      function marks(q, which) {
        q.marks = q.marks || {};
        if (which === 'buqu') q.marks.buqu = [{ name: 'buqu' }, { name: 'buqu2' }, { name: 'buqu3' }];
        if (which === 'tian') q.marks.tian = [C('sha', 'spade', 2), C('sha', 'club', 3), C('sha', 'club', 4)];
        if (which === 'huashen') q.marks.huashen = { options: [{ name: '化身1' }, { name: '化身2' }] };
      }
      const top = g.players[3] || g.players[1];
      const side = g.players[1] || g.players[2];
      const extra = g.players[4] || side;
      const longNames = ['卧龙诸葛亮', '颜良文丑', '张昭张纮', '张虎乐綝'];
      const longGens = longNames.map(function (n) { return byName(n); }).filter(Boolean);
      const targets = [top, side, p, extra];
      targets.forEach((q, i) => {
        if (!q) return;
        const gen = longGens[i] || longNames[i] && byName(longNames[i]) || null;
        if (gen) {
          q.general = Object.assign({}, gen);
          q.general.skills = (gen.skills || []).slice();
          q.skills = (gen.skills || []).slice();
          q.name = gen.name;
        }
        q.maxHp = i === 0 ? 10 : i === 1 ? 9 : 9;
        q.hp = i === 0 ? 10 : i === 1 ? 9 : 3;
        q.alive = true;
        q.chained = true; q.flipped = true;
        q.role = i === 0 ? 'landlord' : i === 1 ? 'lord' : q.role;
        fullEquips(q); judge3(q); hand15(q); marks(q, i === 0 ? 'buqu' : i === 1 ? 'tian' : 'huashen');
      });
      const focus = String(scene).slice('seatmax_'.length);
      const swapGeneral = function (q, name) {
        const g2 = byName(name); if (!q || !g2) return;
        q.general = Object.assign({}, g2); q.general.skills = (g2.skills || []).slice(); q.skills = (g2.skills || []).slice(); q.name = g2.name;
      };
      if (focus === 'side') swapGeneral(side, '颜良文丑');
      if (focus === 'human') swapGeneral(p, '张昭张纮');
      // 7.4：所有座位都满 4 件，覆盖右下座位外挂栏末行与「结束出牌」的间距
      if (focus === 'rail') g.players.forEach(function (q) { if (q) fullEquips(q); });
    }
    SGS_UI.render(g);
    if (scene === 'target') {
      // 真实出牌选目标：优先用当前 play 请求里的目标动作；没有则补一张【顺手牵羊】动作，仍走真实 action-bar/手牌/座位点击。
      let acts = (SGS_UI._state().pending && SGS_UI._state().pending.req.actions) || [];
      let a = acts.find(function (x) { return x.kind === 'card' && x.subcards && x.subcards.length === 1 && x.targetCandidates && x.targetCandidates.length && (p.hand || []).some(function (c) { return c.id === x.subcards[0]; }) && document.querySelector('.hand-card[data-cid="' + x.subcards[0] + '"]'); });
      if (!a) {
        const c = C('shunshou', 'spade', 3);
        p.hand = [c].concat(p.hand || []);
        a = { kind: 'card', subcards: [c.id], as: 'shunshou', skill: null, label: '顺手牵羊', needsTargets: true, minTargets: 1, maxTargets: 1,
          targetCandidates: g.players.filter(function (x) { return x.seat !== p.seat && x.alive; }).map(function (x) { return x.seat; }) };
        SGS_UI.request({ type: 'play', player: p, actions: [a], reason: '布局检查：真实选目标' }, function () {});
      }
      SGS_UI.render(g);
      const cardEl = document.querySelector('.hand-card[data-cid="' + a.subcards[0] + '"]');
      if (cardEl) cardEl.click();
      await new Promise(r2 => setTimeout(r2, 80));
      const cand = (a.targetCandidates || [])[0];
      const seatEl = cand != null ? document.querySelector('.seat[data-seat="' + cand + '"]') : null;
      if (seatEl) seatEl.click();
    } else if (scene === 'dying') {
      const q = g.players[3] || g.players[1];
      if (q) { q.hp = 0; q.alive = true; }
      SGS_UI.render(g);
    } else if (scene === 'response') {
      SGS_UI.preview('response');
    } else if (scene === 'discard') {
      SGS_UI.preview('chooseCards');
    } else if (scene === 'central4') {
      // 走真实 renderCenter：g.table + recent use，避免手工伪造旧 DOM。
      const names = ['sha', 'shan', 'tao', 'wuxie'];
      g.table = names.map(function (n, i) { return C(n, i % 2 ? 'heart' : 'spade', 3 + i); });
      g.recent = g.recent || [];
      g.recent.push({ kind: 'use', seat: 1, card: g.table[0] });
      SGS_UI.render(g);
    } else if (scene === 'wugu') {
      g.log('【五谷丰登】亮出：【桃】♥3、【杀】♠7、【闪】♦9、【无懈可击】♣4、【决斗】♥K', 'info'); g.emit();
    } else if (scene === 'rescue') {
      g.recent = g.recent || [];
      g.recent.push({ kind: 'rescue', seat: 1, dyingSeat: 0, phase: 'ask' });
      SGS_UI.render(g);
    } else if (scene === 'pindian') {
      g.recent = g.recent || [];
      g.recent.push({ kind: 'pindian', reason: '拼点检查', tie: false, win: true,
        a: { name: '刘备', card: { name: 'sha', suit: 'spade', rank: 7 } },
        b: { name: '曹操', card: { name: 'shan', suit: 'heart', rank: 9 } } });
      SGS_UI.render(g);
    } else if (scene === 'hidden') {
      SGS_UI.request({ type: 'chooseHiddenCard', player: p, target: g.players[1], count: 2, reason: '暗手牌检查：选择一张手牌' }, () => {});
    } else if (scene === 'judge') {
      g.log('你（' + (p.general.name || '角色') + '） 判定（八卦阵）：【桃】♦2', 'judge'); g.emit();
    } else if (scene === 'intro') {
      const el = document.querySelector('.seat[data-seat="3"]') || document.querySelector('.seat');
      if (el) {
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 7, pointerType: 'touch', clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
        await new Promise(r2 => setTimeout(r2, 580));
        el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'touch' }));
        const info = document.querySelector('[data-gi-info]');
        if (info) info.click();
      }
    } else if (scene === 'liftbar') {
      // 7.8：手牌上抬与桌面右下角操作按钮的关系。依次选最左、中间、最右、全部。
      // 任务 7：手牌要足够多，最右一张才会横向落在右下角按钮正下方（997×448 用 10 张、792×323 用 8 张）
      const liftN = innerWidth >= 900 ? 10 : 8;
      setHand(liftN);
      SGS_UI.render(g);
      const cardsNow = p.hand.map(function (c) { return c.id; });
      SGS_UI.request({ type: 'chooseCards', player: p, cards: p.hand.slice(), min: 1, max: 6, reason: '布局检查：手牌上抬' }, () => {});
      await new Promise(r2 => setTimeout(r2, 120));
      const sc = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
      const R = function (e) { if (!e) return null; const x = e.getBoundingClientRect(); return { l: x.left, t: x.top, r: x.right, b: x.bottom, w: x.width, h: x.height }; };
      const barBtns = () => Array.from(document.querySelectorAll('#action-bar .bar-btn')).filter(function (b) {
        const x = b.getBoundingClientRect(); return x.width > 2 && x.height > 2;
      });
      const seats = Array.from(document.querySelectorAll('.seat')).map(function (st) {
        return { seat: st.dataset.seat, box: R(st), rail: R(st.querySelector('.seat-equip-list')) };
      });
      const steps = [];
      const pick = async function (label, idxs) {
        const els = Array.from(document.querySelectorAll('#hand .hand-card'));
        els.forEach(function (el) { el.click(); });
        await new Promise(r2 => setTimeout(r2, 40));
        const els2 = Array.from(document.querySelectorAll('#hand .hand-card'));
        (idxs === 'all' ? els2 : idxs.map(function (i) { return els2[i]; })).forEach(function (el) { if (el) el.click(); });
        await new Promise(r2 => setTimeout(r2, 500)); // 等座位/外挂栏/手牌过渡结束再量，避免半程几何
        const sel = Array.from(document.querySelectorAll('#hand .hand-card.is-selected')).map(R);
        const btns = barBtns().map(R);
        const wrap = document.querySelector('.hand-wrap');
        const wr = R(wrap);
        const lift = wrap && wrap.classList.contains('is-hand-lift');
        steps.push({ label: label, count: sel.length, sel: sel, btns: btns, scale: sc,
          handTop: lift ? wr.t + 20 * sc : (wr ? wr.t : null), lift: !!lift,
          seats: seats, progShown: !!document.querySelector('.action-progress') });
      };
      await pick('left', [0]);
      await pick('mid', [Math.floor(cardsNow.length / 2)]);
      await pick('right', [cardsNow.length - 1]);
      await pick('all', 'all');
      window.__liftRes = steps;
      window.__liftOverlapX = (function () {
        const cards = Array.from(document.querySelectorAll('#hand .hand-card'));
        const last = cards[cards.length - 1];
        const btns = Array.from(document.querySelectorAll('#action-bar .bar-btn')).filter(function (b) {
          const r = b.getBoundingClientRect(); return r.width > 2 && r.height > 2;
        });
        if (!last || !btns.length) return false;
        const cr = last.getBoundingClientRect();
        return btns.some(function (b) {
          const br = b.getBoundingClientRect();
          return cr.left < br.right && cr.right > br.left;
        });
      })();
    } else if (scene === 'skilldesc') {
      const portrait = document.querySelector('#me-portrait');
      if (portrait) portrait.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    }
    await new Promise(r => setTimeout(r, 260));
    if (scene === 'log') document.querySelector('#btn-log') && document.querySelector('#btn-log').click();
    if (scene === 'settings' || scene === 'pause') {
      document.querySelector('#btn-settings') && document.querySelector('#btn-settings').click();
      await new Promise(r => setTimeout(r, 80));
      if (scene === 'pause') document.querySelector('#btn-pause') && document.querySelector('#btn-pause').click();
    }
  }, { scene, mode });

  // V10：技能列展开后的可滚动性。只在 skill4（太史慈+卧龙 4 技能）上真实点「更多技能」，
  // 覆盖 1v1/2v2/3v3/5p/8p 与全部视口；测完收起，避免影响后续截图/几何断言。
  let skillMoreAudit = null;
  if (scene === 'skill4' || scene === 'dual') {
    try {
      skillMoreAudit = await page.evaluate(auditExpandedSkillMore);
      await page.evaluate(() => {
        const m = document.querySelector('#me-skills .skill-more');
        if (m && /收起/.test(String(m.textContent || ''))) m.click();
        const b = document.querySelector('.me-skills-block');
        if (b) b.scrollTop = 0;
      });
      await sleep(120);
    } catch (e) {
      skillMoreAudit = { issues: [{ level: 'P1', type: '技能列展开审计失败', selector: '#me-skills', measure: e.message, rect: null }], metrics: null };
    }
  }

  // 判定浮层只显示 1.5s，而 waitForIdle 会等它消失；必须在窗口内先测几何。
  let judgeMeasured = null;
  if (scene === 'judge') {
    await page.waitForFunction(() => {
      const o = document.querySelector('#judge-overlay.is-on');
      if (!o) return false;
      const c = getComputedStyle(o);
      return c.display !== 'none' && c.visibility !== 'hidden';
    }, { timeout: 2500 }).catch(() => {});
    await sleep(120);
    judgeMeasured = await page.evaluate(measureJudgeGeometry).catch(() => null);
    if (judgeMeasured && judgeMeasured.geo) {
      console.log('JUDGE_GEO', vp.id, mode, JSON.stringify({
        card: judgeMeasured.geo.card, meta: judgeMeasured.geo.meta,
        topRow: judgeMeasured.geo.topRowNames, human: judgeMeasured.geo.human,
        stamp: judgeMeasured.geo.judgeStamp, nameText: judgeMeasured.geo.judgeNameText, name: judgeMeasured.geo.judgeNameTextValue,
      }));
    }
  }

  await sleep(scene === 'pause' ? 900 : 350);
  if (scene === 'judge' && !A['no-shot'] && [997,1067,1280,1600].indexOf(vp.width) >= 0) {
    await sleep(700);
    const B8F = path.join(OUT, 'b8f'); fs.mkdirSync(B8F, { recursive: true });
    try { await page.screenshot({ path: path.join(B8F, '8x_judge_' + vp.id + '.png'), type: 'png', fullPage: false }); } catch (e) { /* ignore */ }
  }
  const idle = await waitForIdle(page, 5000);
  await sleep(80);
  const found = await page.evaluate(auditPage, { whitelist, keySel: SELECTOR_KEY, textSel: SELECTOR_TEXT, clickSel: SELECTOR_INTERACTIVE, overlaySel: OVERLAY_SEL, scene, mode, coverControl: !!A['cover-control'], mobile: OLD_MOBILE_IDS.indexOf(vp.id) >= 0, mobileLandscape: MOBILE_LANDSCAPE.indexOf(vp.id) >= 0, highres: HIGH_RES_IDS.indexOf(vp.id) >= 0, vp: { width: vp.width, height: vp.height } });
  found.idle = idle;
  if (found.railAudit) console.log('V2_RAIL', vp.id, mode, scene, JSON.stringify(found.railAudit));
  if (skillMoreAudit) {
    if (skillMoreAudit.issues && skillMoreAudit.issues.length) found.issues = found.issues.concat(skillMoreAudit.issues);
    found.skillMore = skillMoreAudit.metrics;
  }
  if (judgeMeasured) {
    if (judgeMeasured.issues && judgeMeasured.issues.length) found.issues = judgeMeasured.issues.concat(found.issues);
    found.judgeGeo = judgeMeasured.geo;
    if (!judgeMeasured.geo) {
      found.issues.push({ level: 'P1', type: '判定浮层未显示/无法测几何', selector: '#judge-overlay', measure: JSON.stringify(judgeMeasured.visible), rect: null });
    }
  } else if (scene === 'judge') {
    found.issues.push({ level: 'P1', type: '判定浮层未显示/无法测几何', selector: '#judge-overlay', measure: 'measure=null', rect: null });
  }
  return found;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const IDLE_SELECTORS = [
  '.flow-card', '.flow-float', '.flow-trail', '.fx-float', '.fx-ring', '.fx-card',
  '.toast', '.reveal-box.is-on', '.judge-overlay.is-on', '.pindian-overlay.is-on',
  '.rescue-banner.is-on', '.hand-reveal.is-on', '.chain-arc', '.chain-line',
  '.skill-line', '.phase-banner.is-on', '.seat-hit', '.portrait-frame.is-hit',
  '.wugu-card.is-gone', '.aim-layer path', '.wugu-tray.is-on', '.wugu-tray.is-picking'
];
async function waitForIdle(page, timeoutMs) {
  const end = Date.now() + (timeoutMs || 5000);
  let residue = [];
  while (Date.now() < end) {
    residue = await page.evaluate((sels) => {
      const out = [];
      sels.forEach(sel => {
        document.querySelectorAll(sel).forEach(el => {
          const r = el.getBoundingClientRect(), c = getComputedStyle(el);
          if (r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01) {
            if (out.indexOf(sel) < 0) out.push(sel);
          }
        });
      });
      return out;
    }, IDLE_SELECTORS).catch(() => []);
    if (!residue.length) return { idle: true, waitedMs: 5000 - Math.max(0, end - Date.now()), residue: [] };
    await sleep(100);
  }
  return { idle: false, residue };
}

/* 判定浮层几何：必须在 .judge-overlay.is-on 的 1.5s 窗口内调用（runScene 在 waitForIdle 前单独测）。
 * 输出精确 rect：judge overlay / judge-card / judge-meta / 顶排 seat 名 / #human-panel。
 * 口径：判定牌与说明框不得压顶排 .seat 的姓名区，也不得压 #human-panel 上沿。
 */
function measureJudgeGeometry() {
  const issues = [];
  const rect = (e) => {
    const r = e.getBoundingClientRect();
    return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) };
  };
  const visible = (e) => {
    if (!e || !e.getBoundingClientRect) return false;
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.01 && r.width > 1 && r.height > 1;
  };
  const intersects = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
  const fmt = (r) => r ? '[' + r.left + ',' + r.top + ',' + r.right + ',' + r.bottom + ']' : 'null';
  const ov = document.querySelector('#judge-overlay.is-on');
  const card = document.querySelector('#judge-card');
  const meta = document.querySelector('#judge-overlay .judge-meta');
  const human = document.getElementById('human-panel');
  const seen = { overlay: visible(ov), card: visible(card), meta: visible(meta), human: visible(human) };
  if (!seen.overlay || !seen.card || !seen.meta || !seen.human) return { issues: issues, geo: null, visible: seen };

  const o = rect(ov), cr = rect(card), mr = rect(meta), hr = rect(human);
  const seats = Array.from(document.querySelectorAll('.seat')).filter(visible)
    .map((s) => ({ seat: s.dataset.seat || '', el: s, r: rect(s) }));
  const minTop = seats.length ? Math.min.apply(null, seats.map((s) => s.r.top)) : 0;
  const topRow = seats.filter((s) => Math.abs(s.r.top - minTop) <= 24);
  const names = [];
  topRow.forEach((s) => {
    const name = s.el.querySelector('.seat-name');
    if (visible(name)) names.push({ seat: s.seat, rect: rect(name) });
  });
  /* 复核9 V4：「判定」标签矩形不得与底部居中的牌名文字矩形相交。
     牌名用 Range 紧框（文字本身），不用 .judge-name 的 padding/渐变背景盒，
     否则标签贴到渐变色也会误报；对照组 --v4-control 把标签放回 left:6/bottom:6。 */
  const stamp = document.querySelector('#judge-card .judge-stamp');
  const jname = document.getElementById('judge-name');
  const tightTextRect = (el) => {
    if (!el) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const rs = Array.from(range.getClientRects()).filter((r) => r.width > 0.5 && r.height > 0.5);
    if (!rs.length) return null;
    const l = Math.min.apply(null, rs.map((r) => r.left)), t = Math.min.apply(null, rs.map((r) => r.top));
    const rr = Math.max.apply(null, rs.map((r) => r.right)), b = Math.max.apply(null, rs.map((r) => r.bottom));
    return { left: +l.toFixed(1), top: +t.toFixed(1), right: +rr.toFixed(1), bottom: +b.toFixed(1), width: +(rr - l).toFixed(1), height: +(b - t).toFixed(1) };
  };
  const stampR = stamp ? rect(stamp) : null;
  const nameTextR = tightTextRect(jname);
  const nameBoxR = jname ? rect(jname) : null;
  const geo = { overlay: o, card: cr, meta: mr, human: hr, topRowSeats: topRow.map((s) => s.seat), topRowNames: names, judgeStamp: stampR, judgeNameText: nameTextR, judgeNameBox: nameBoxR, judgeNameTextValue: jname ? String(jname.textContent || '').trim() : '', size: [innerWidth, innerHeight] };
  if (stampR && nameTextR && intersects(stampR, nameTextR)) {
    issues.push({ level: 'P1', type: '判定标签压牌名文字', selector: '#judge-card .judge-stamp',
      measure: 'stamp=' + fmt(stampR) + ' | nameText=' + fmt(nameTextR) + ' | name="' + String(jname.textContent || '').trim() + '"', rect: stampR });
  }

  names.forEach((n) => {
    if (intersects(cr, n.rect)) {
      issues.push({ level: 'P1', type: '判定牌压顶排座位名', selector: '.seat[data-seat="' + n.seat + '"] .seat-name',
        measure: 'judge.card=' + fmt(cr) + ' | seat' + n.seat + '.name=' + fmt(n.rect) + ' | human=' + fmt(hr), rect: cr });
    }
    if (intersects(mr, n.rect)) {
      issues.push({ level: 'P1', type: '判定说明压顶排座位名', selector: '.seat[data-seat="' + n.seat + '"] .seat-name',
        measure: 'judge.meta=' + fmt(mr) + ' | seat' + n.seat + '.name=' + fmt(n.rect) + ' | human=' + fmt(hr), rect: mr });
    }
  });
  if (o.bottom > hr.top + 0.5) {
    issues.push({ level: 'P1', type: '判定浮层压玩家区上沿', selector: '#judge-overlay',
      measure: 'judge.overlay=' + fmt(o) + ' | human=' + fmt(hr) + ' | topRowNames=' + JSON.stringify(names), rect: o });
  }
  if (cr.bottom > hr.top + 0.5) {
    issues.push({ level: 'P1', type: '判定牌压玩家区上沿', selector: '#judge-card',
      measure: 'judge.card=' + fmt(cr) + ' | human=' + fmt(hr), rect: cr });
  }
  if (mr.bottom > hr.top + 0.5) {
    issues.push({ level: 'P1', type: '判定说明压玩家区上沿', selector: '.judge-meta',
      measure: 'judge.meta=' + fmt(mr) + ' | human=' + fmt(hr), rect: mr });
  }
  return { issues: issues, geo: geo, visible: seen };
}

/* 页面内审计，必须在页面上下文执行；不要引用 Node。 */
function auditPage(opts) {
  const issues = [];
  const beadAudit = [];
  const mode = opts.mode || '';
  const vw = innerWidth, vh = innerHeight;
  const W = opts.whitelist || [];
  function add(level, type, selector, measure, extra) {
    issues.push(Object.assign({ level, type, selector: selector || '', measure: measure || '', rect: null }, extra || {}));
  }
  // 0) 全局不变量：同一时刻可见的 .screen 必须恰好 1 个（1.0.8 收尾3 / 任务0）
  {
    const screens = Array.from(document.querySelectorAll('.screen')).filter((e) => getComputedStyle(e).display !== 'none');
    if (screens.length !== 1) {
      add('P0', '.screen 同时可见数量不为1', '.screen',
        'count=' + screens.length + ' visible=' + screens.map((e) => '#' + e.id).join(','));
    }
  }
  function visible(e) {
    if (!e || !e.getBoundingClientRect) return false;
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (e.closest && e.closest('.settings-panel:not(.is-open),.log-panel:not(.is-open),.modal-root:empty,.general-info-root:empty')) return false;
    if (e.matches && e.matches('.judge-overlay:not(.is-on),.hand-reveal:not(.is-on),.pindian-overlay:not(.is-on),.reveal-box:not(.is-on),.wugu-tray:not(.is-on),.rescue-banner:not(.is-on)')) return false;
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.01 && r.width > 1 && r.height > 1;
  }
  function rect(e) { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }
  function hasHot32(el) {
    // 身份珠视觉只有 20px，但内部 .role-hit 是真实的 34×34 可点区；优先按真实热区判定，
    // 避免珠子骑边/贴屏幕时 elementFromPoint 采样点落到相邻座位而误报。
    const hit = el.querySelector && el.querySelector('.role-hit');
    if (hit) {
      const hr = rect(hit);
      if (hr.width >= 32 && hr.height >= 32) return true;
    }
    const r = rect(el);
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pts = [[cx - 15, cy - 15], [cx + 15, cy - 15], [cx - 15, cy + 15], [cx + 15, cy + 15]];
    return pts.every(p => {
      const t = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, p[0])), Math.max(0, Math.min(innerHeight - 1, p[1])));
      return t && (t === el || el.contains(t) || (t.closest && t.closest('.seat-role') === el));
    });
  }
  function contentRect(e) {
    const r = rect(e), c = getComputedStyle(e);
    const bl = parseFloat(c.borderLeftWidth) || 0, bt = parseFloat(c.borderTopWidth) || 0;
    const br = parseFloat(c.borderRightWidth) || 0, bb = parseFloat(c.borderBottomWidth) || 0;
    const pl = parseFloat(c.paddingLeft) || 0, pt = parseFloat(c.paddingTop) || 0;
    const pr = parseFloat(c.paddingRight) || 0, pb = parseFloat(c.paddingBottom) || 0;
    return { left: r.left + bl + pl, top: r.top + bt + pt, right: r.right - br - pr, bottom: r.bottom - bb - pb,
      width: Math.max(0, r.width - bl - br - pl - pr), height: Math.max(0, r.height - bt - bb - pt - pb) };
  }
  function pathOf(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    const parts = []; let n = el;
    while (n && n.nodeType === 1 && parts.length < 7) {
      let s = n.tagName.toLowerCase();
      if (n.className && typeof n.className === 'string') {
        const cs = n.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(x => '.' + x.replace(/[^\w-]/g, ''));
        s += cs.join('');
      }
      const par = n.parentElement;
      if (par) { const same = Array.prototype.filter.call(par.children, x => x.tagName === n.tagName); if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(n) + 1) + ')'; }
      parts.unshift(s); n = par;
    }
    return parts.join(' > ');
  }
  function intersects(a, b) { return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1; }
  function zOf(el) { try { return getComputedStyle(el).zIndex; } catch (e) { return ''; } }
  function isWhitelist(a, b, parent) {
    return W.some(w => {
      const pp = w.parent || ''; const aa = w.a || ''; const bb = w.b || '';
      const pm = !pp || (parent && parent.matches && parent.matches(pp));
      const am = !aa || (a.matches && a.matches(aa));
      const bm = !bb || bb === '*' || (b.matches && b.matches(bb));
      return pm && ((am && bm) || (w.symmetric && !am && b.matches && b.matches(aa)));
    });
  }
  // 顶层上下文：模态/抽屉/中央浮层打开时，背景座位被遮盖是预期，只查顶层
  const pauseOpen = Array.from(document.querySelectorAll('.resume-overlay.is-on')).some(visible);
  const modalOpen = Array.from(document.querySelectorAll('.modal-mask')).some(visible);
  const drawerOpen = Array.from(document.querySelectorAll('.settings-panel.is-open,.log-panel.is-open')).some(visible);
  const overlayOpen = Array.from(document.querySelectorAll('.wugu-tray.is-on,.judge-overlay.is-on,.pindian-overlay.is-on,.rescue-banner.is-on,.hand-reveal.is-on,.reveal-box.is-on')).some(visible);
  const context = pauseOpen ? 'pause' : modalOpen ? 'modal' : drawerOpen ? 'drawer' : overlayOpen ? 'overlay' : 'game';
  function inContext(el) {
    if (context === 'pause') return !!(el.closest && el.closest('.resume-overlay'));
    if (context === 'modal') return !!(el.closest && el.closest('.modal'));
    if (context === 'drawer') return !!(el.closest && el.closest('.settings-panel,.log-panel'));
    if (context === 'overlay') {
      if (el.closest && el.closest('.wugu-tray,.judge-overlay,.pindian-overlay,.rescue-banner,.hand-reveal,.reveal-box')) return true;
      return !!(el.matches && el.matches('.topbar,.hand,.hand-wrap,.action-bar,.human,.human-left,.human-mid,.human-right'));
    }
    return true;
  }
  // 场景会用到的浮层才纳入检查；避免初始隐藏层干扰
  function overlayAllowed(el) {
    if (el.matches('.resume-overlay')) return opts.scene === 'pause';
    if (el.matches('.judge-overlay')) return opts.scene === 'judge';
    if (el.matches('.wugu-tray')) return opts.scene === 'wugu';
    if (el.matches('.pindian-overlay')) return opts.scene === 'pindian';
    if (el.matches('.rescue-banner')) return opts.scene === 'rescue';
    if (el.matches('.hand-reveal,.reveal-box')) return opts.scene === 'hidden' || opts.scene === 'wugu' || opts.scene === 'judge';
    if (el.matches('.settings-panel')) return opts.scene === 'settings' || opts.scene === 'pause';
    if (el.matches('.log-panel')) return opts.scene === 'log';
    return true;
  }
  // 1) 关键元素越界/遮挡/尺寸/字号/截断
  const key = Array.from(document.querySelectorAll(opts.keySel)).filter(e => visible(e) && overlayAllowed(e) && inContext(e));
  // 对照组 --cover-control：拿一块板盖住手牌区露出来的左端，必须报「遮挡」
  if (opts.coverControl) {
    const w = rect(document.querySelector('.hand-wrap')), b = document.createElement('div');
    b.id = '__cover_control__';
    b.style.cssText = `position:fixed;z-index:9999;left:${w.left}px;top:${w.top}px;width:${Math.round((w.right - w.left) * 0.25)}px;height:${w.bottom - w.top}px`;
    document.body.appendChild(b);
  }
  key.forEach(e => {
    const r = rect(e), c = getComputedStyle(e);
    const outX = r.left < -2 || r.right > vw + 2;
    const outY = r.top < -2 || r.bottom > vh + 2;
    if (outX || outY) {
      const lvl = /button|\.btn|\.tb-btn|\.modal|\.result-player/.test((e.className || '') + ' ' + e.tagName) ? 'P0' : 'P1';
      add(lvl, '越界', pathOf(e), `rect=${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} vp=${vw}x${vh}`);
      issues[issues.length - 1].rect = r;
    }
    // title/ellipsis/clipped text
    const txt = (e.innerText || '').trim();
    const clipped = e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1;
    const eff = c.overflow + ' ' + c.textOverflow + ' ' + c.webkitLineClamp;
    if (txt && clipped && (c.overflow === 'hidden' || c.textOverflow === 'ellipsis' || c.webkitLineClamp !== 'none')) {
      add('P1', '文字截断', pathOf(e), `scroll=${e.scrollWidth}x${e.scrollHeight} client=${e.clientWidth}x${e.clientHeight} ${eff}`, { text: txt });
    }
    // 文字越出父框（只对文本叶子/直接文本节点，容器不计）
    const leafText = e.matches(opts.textSel) && (e.children.length === 0 || /^(SPAN|B|EM|SMALL|BUTTON|P|I)$/.test(e.tagName));
    const pe = e.parentElement;
    if (leafText && pe && visible(pe)) {
      const pr = rect(pe);
      if (r.left < pr.left - 4 || r.right > pr.right + 4 || r.top < pr.top - 4 || r.bottom > pr.bottom + 4) {
        if (txt) add('P1', '文字越界', pathOf(e), `child=${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} parent=${Math.round(pr.left)},${Math.round(pr.top)},${Math.round(pr.right)},${Math.round(pr.bottom)}`, { text: txt });
      }
    }
    // 非交互展示层 pointer-events:none 会穿透，不能作为遮挡问题
    if (getComputedStyle(e).pointerEvents === 'none') return;
    // elementFromPoint center + corners；浮层/抽屉容器有透明边角，只检查中心
    const isOverlayBox = e.matches('.wugu-tray,.judge-overlay,.pindian-overlay,.rescue-banner,.hand-reveal,.reveal-box,.log-panel,.settings-panel,.modal,.modal-mask,.resume-overlay');
    // 横向滚动的手牌区会裁掉两端的牌：只在露出来的那部分取点，整张都在外面的不查（滚动后能看到）
    let v = r;
    const wrap = e.matches('.hand-card') && e.closest('.hand-wrap');
    if (wrap && getComputedStyle(wrap).overflowX !== 'visible') {
      const w = rect(wrap); v = { left: Math.max(r.left, w.left), right: Math.min(r.right, w.right), top: r.top, bottom: r.bottom };
      if (v.right - v.left < 5) return;
    }
    const pts = [[(v.left + v.right) / 2, (v.top + v.bottom) / 2], [v.left + 2, v.top + 2], [v.right - 2, v.top + 2], [v.left + 2, v.bottom - 2], [v.right - 2, v.bottom - 2]];
    pts.forEach((pt, i) => {
      if (isOverlayBox && i > 0) return;
      const x = Math.max(0, Math.min(vw - 1, pt[0])), y = Math.max(0, Math.min(vh - 1, pt[1]));
      const top = document.elementFromPoint(x, y);
      if (!top) return;
      // 操作条的提示文字区故意不拦点击（pointer-events:none，不挡后面的武将），这里只认按钮是否被盖
      if (e.id === 'action-bar' && !Array.from(e.querySelectorAll('button')).some((b) => { const q = b.getBoundingClientRect(); return x >= q.left && x <= q.right && y >= q.top && y <= q.bottom; })) return;
      const pass = top === e || e.contains(top) || top.contains(e) || (e.matches('.hand-card') && top.closest && (top.closest('.hand') || (e.matches('.hand-card.is-selected') && top.closest('.seats,.table'))));
      if (!pass) add('P1', '遮挡', pathOf(e), `pt${i}=${Math.round(x)},${Math.round(y)} top=${pathOf(top)} z=${zOf(top)}`);
    });
    // image checks
    if (e.tagName === 'IMG') {
      if (!e.complete || e.naturalWidth === 0) add('P1', '图片加载失败', pathOf(e), `natural=${e.naturalWidth}x${e.naturalHeight}`, { rect: r });
      else {
        const ratio = e.naturalWidth / e.naturalHeight, br = (r.width / r.height);
        const fit = getComputedStyle(e).objectFit;
        if (Math.abs(ratio - br) / ratio > 0.05 && (!fit || fit === 'fill')) add('P1', '图片拉伸', pathOf(e), `natural=${ratio.toFixed(2)} box=${br.toFixed(2)} fit=${fit}`);
      }
    }
  });
  // 1b) 手机横屏：玩家区占比、内部纵向空白、关键元素横向越界、座位名字号/被压
  function effectiveFont(el) {
    let fs = parseFloat(getComputedStyle(el).fontSize) || 0;
    let n = el;
    while (n && n !== document.body) {
      const t = getComputedStyle(n).transform;
      if (t && t !== 'none') {
        const m = t.match(/matrix\(([^)]+)\)/);
        if (m) {
          const v = m[1].split(',').map(Number);
          const sx = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
          const sy = Math.sqrt(v[2] * v[2] + v[3] * v[3]);
          fs *= Math.max(sx || 1, sy || 1);
        }
      }
      n = n.parentElement;
    }
    return fs;
  }
  if (opts.mobileLandscape) {
    const human = document.querySelector('.human');
    if (human && visible(human)) {
      const hr = rect(human);
      const ratio = hr.height / vh;
      if (ratio > 0.35) add('P1', '玩家区高度>35%', pathOf(human), `${Math.round(hr.height)}px=${(ratio * 100).toFixed(1)}% of ${vh}`);
    }
    const gapCheck = vw < 1600;
    const action = document.querySelector('.action-bar');
    const handCards = Array.from(document.querySelectorAll('.hand-card')).filter(visible);
    if (gapCheck && action && visible(action) && handCards.length) {
      const ar = rect(action);
      const top = Math.min.apply(null, handCards.map(e => rect(e).top));
      const gap = top - ar.bottom;
      // 7.8：手机横屏按钮组整体上移，按钮下沿与手牌区之间预留「上抬高度+4px」，
      // 这段是给选中上抬手牌留的空间，不算无意义空白（预留量 = 15px×scale + 4px，另有 16px 常规容差）。
      const sc = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
      const liftReserve = 15 * sc + 4 + 16;
      if (gap > liftReserve) add('P1', '玩家区纵向空白>16px', pathOf(action), `${Math.round(gap)}px 状态条→手牌顶（预留上限 ${Math.round(liftReserve)}px）`);
    }
    const gapGroups = [
      ['.human-mid', '.action-bar,.hand-wrap'],
      ['.human-right', '.me-block,.me-marks'],
    ];
    if (gapCheck) gapGroups.forEach(([parentSel, childSel]) => {
      const parent = document.querySelector(parentSel);
      if (!parent || !visible(parent)) return;
      const kids = Array.from(parent.querySelectorAll(':scope > ' + childSel)).filter(visible)
        .map(e => ({ e, r: rect(e) })).sort((a, b) => a.r.top - b.r.top);
      for (let i = 1; i < kids.length; i++) {
        const gap = kids[i].r.top - kids[i - 1].r.bottom;
        if (gap > 16) add('P1', '玩家区纵向空白>16px', pathOf(parent), `${Math.round(gap)}px ${pathOf(kids[i - 1].e)}→${pathOf(kids[i].e)}`);
      }
    });
    document.querySelectorAll('.seat').forEach(seat => {
      if (!visible(seat)) return;
      const sr = rect(seat);
      if (sr.left < 0 || sr.right > vw) add('P1', '关键元素横向越界', pathOf(seat), `left=${Math.round(sr.left)} right=${Math.round(sr.right)} vw=${vw}`);
      const name = seat.querySelector('.seat-name');
      if (name && visible(name)) {
        const nr = contentRect(name), fs = effectiveFont(name);
        // 手机短横屏的双将名字条只有 58～72px 宽，底栏要完整显示「主将名 / 副将名」，
        // 允许按收尾1续规则从 12px 向下微调（最低 7px）；单将名字仍须 ≥12。
        const dualMobile = seat.classList.contains('seat-dual') && (innerWidth <= 760 || innerHeight <= 640);
        if (fs < 12 && !dualMobile) add('P1', '座位名字号<12', pathOf(name), `effective=${fs.toFixed(2)}px computed=${getComputedStyle(name).fontSize}`);
        const others = Array.from(seat.querySelectorAll('.seat-hand,.seat-hp,.seat-role,.seat-equip-list,.seat-distance,.seat-mid,.seat-badges')).filter(visible);
        others.forEach(o => {
          const or = contentRect(o);
          if (nr.left < or.right - 1 && nr.right > or.left + 1 && nr.top < or.bottom - 1 && nr.bottom > or.top + 1) {
            add('P1', '座位名被同座位元素覆盖', pathOf(name), '覆盖者=' + pathOf(o));
          }
        });
      }
    });
    Array.from(document.querySelectorAll('.seat-name,.seat-name *')).filter(visible).forEach(n => {
      const r = rect(n);
      if (r.left < 0 || r.right > vw) add('P1', '关键元素横向越界', pathOf(n), `left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`);
    });
  }
  // 1b2) 1.0.8 收尾：平板右侧面板 / 1v1 / 自己名字 / 判定不压装备
  {
    const tablet = vw >= 1101 && vh >= 641;
    const is1v1 = !!document.querySelector('#screen-game.mode-1v1');
    const eqNameEls = Array.from(document.querySelectorAll('#me-equips .equip-slot.is-filled .eq-name')).filter(visible);
    if (tablet && eqNameEls.length) {
      eqNameEls.forEach(n => {
        if (!String(n.textContent || '').trim()) add('P1', '平板装备缺少牌名', pathOf(n), '有装备但牌名为空');
      });
    }
    if (tablet) {
      const skillEls = Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(visible);
      skillEls.forEach(n => {
        const sr = rect(n), cs = getComputedStyle(n);
        if (sr.height + 0.5 < 44) add('P1', '平板技能按钮高度<44', pathOf(n), `${Math.round(sr.height)}px`);
        if (cs.display !== 'flex' && cs.display !== 'inline-flex' && cs.display !== 'grid') add('P1', '平板技能不是按钮', pathOf(n), `display=${cs.display}`);
      });
      Array.from(document.querySelectorAll('#me-skills-block .mini-title,#me-equips-block .mini-title,#me-judges-block .mini-title,.human-right .mini-title')).filter(visible).forEach(n => {
        const fs = parseFloat(getComputedStyle(n).fontSize) || 0;
        if (fs < 12) add('P1', '平板面板标题<12px', pathOf(n), `${fs}px`);
      });
    }
    const je = document.querySelector('#me-judges');
    const ee = document.querySelector('#me-equips');
    if (je && ee && visible(je) && visible(ee)) {
      const a = rect(je), b = rect(ee);
      if (a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1) {
        add('P1', '自己判定压装备列', pathOf(je), `judge=${Math.round(a.left)},${Math.round(a.top)},${Math.round(a.right)},${Math.round(a.bottom)} equip=${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)},${Math.round(b.bottom)}`);
      }
    }
    const meName = document.querySelector('#me-portrait .pf-name');
    if (meName && visible(meName)) {
      const mr = rect(meName), fs = parseFloat(getComputedStyle(meName).fontSize) || 0;
      if (meName.scrollWidth > meName.clientWidth + 1 || /…/.test(meName.textContent || '')) {
        add('P1', '自己武将名被截断', pathOf(meName), `${Math.round(mr.width)}px scroll=${meName.scrollWidth} text=${String(meName.textContent || '').trim()}`);
      }
      // 双将「主将名 / 副将名」按可用宽度从 19px 向下微调（设计允许，下限 8px）；
      // 单将名字仍须 ≥12px，双将只校验不被截断（上面 scrollWidth 那条）。
      const longDualName = meName.classList.contains('is-dual-name');
      if ((is1v1 || tablet) && fs < 12 && !longDualName) add('P1', '自己武将名字号<12', pathOf(meName), `${fs}px`);
    }
    if (is1v1) {
      Array.from(document.querySelectorAll('#screen-game.mode-1v1 .seat-role')).filter(visible).forEach(n => {
        if (!String(n.textContent || '').trim()) add('P1', '1v1 空白身份框', pathOf(n), 'role 元素可见但无内容');
      });
    }
  }
  // 1b3) B8g：技能完整、红字判定、平板内容、判定浮层边界、头像左边距
  {
    const tablet = vw >= 1101 && vh >= 641;
    const modalOpen = Array.from(document.querySelectorAll('#resume-overlay.is-on,.modal-mask,.settings-panel.is-open,.log-panel.is-open')).some(visible);
    const humanEl = document.querySelector('.human');
    const hr = humanEl ? rect(humanEl) : null;
    if (opts.mobileLandscape && vw <= 1400) {
      const rows = Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(visible);
      // 1.1.3：技能列直接滑动，未滚到的行由 auditExpandedSkillMore 逐行验证可达；这里只查当前完整可见的行
      const sb = document.querySelector('.me-skills-block');
      const sbr = sb && /^(auto|scroll)$/.test(getComputedStyle(sb).overflowY) && sb.scrollHeight > sb.clientHeight + 2 ? rect(sb) : null;
      rows.forEach(n => {
        const r = rect(n);
        if (sbr && (r.top < sbr.top - 1 || r.bottom > sbr.bottom + 1)) return;
        if (hr && (r.top < hr.top - 1 || r.bottom > hr.bottom + 1 || r.left < hr.left - 1 || r.right > hr.right + 1)) {
          add('P1', '技能按钮被裁切', pathOf(n), `row=${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} human=${Math.round(hr.left)},${Math.round(hr.top)},${Math.round(hr.right)},${Math.round(hr.bottom)}`);
        }
        if (!modalOpen) {
          const cx = Math.min(vw - 1, Math.max(0, (r.left + r.right) / 2)), cy = Math.min(vh - 1, Math.max(0, (r.top + r.bottom) / 2));
          const top = document.elementFromPoint(cx, cy);
          if (!top || !(top === n || n.contains(top))) add('P1', '技能按钮中心不可点', pathOf(n), `top=${top ? pathOf(top) : 'null'}`);
        }
      });
    }
    if (opts.mobileLandscape && vw <= 1400) {
      const chips = Array.from(document.querySelectorAll('#me-portrait #me-judges .judge-chip')).filter(visible);
      chips.forEach(n => {
        const ch = n.querySelector('.jd-ch'), ico = n.querySelector('.jd-ico');
        if (!ch || !visible(ch) || parseFloat(getComputedStyle(ch).fontSize) < 14) add('P1', '手机自己判定非红字/字号<14', pathOf(n), ch ? getComputedStyle(ch).fontSize : 'no jd-ch');
        if (ico && visible(ico)) add('P1', '手机自己判定仍显示缩略图', pathOf(n), 'jd-ico visible');
      });
    }
    if (tablet && hr) {
      ['#me-equips', '#me-judges'].forEach(sel => {
        const e = document.querySelector(sel);
        if (e && visible(e)) { const r = rect(e); if (r.bottom > hr.bottom + 1) add('P1', '平板右侧面板内容超出玩家区', pathOf(e), `bottom=${Math.round(r.bottom)} human.bottom=${Math.round(hr.bottom)}`); }
      });
    }
    if (opts.highres) {
      const pf = document.querySelector('#me-portrait');
      if (pf && visible(pf)) { const r = rect(pf); if (r.left < 6) add('P1', '自己头像贴左边缘', pathOf(pf), `left=${Math.round(r.left)}`); }
    }
    if (opts.scene === 'judge') {
      const ov = document.querySelector('#judge-overlay.is-on');
      if (ov && visible(ov) && hr) {
        const o = rect(ov);
        if (o.bottom > hr.top + 1) add('P1', '判定浮层压玩家区', pathOf(ov), `bottom=${Math.round(o.bottom)} human.top=${Math.round(hr.top)}`);
        Array.from(document.querySelectorAll('.seat')).filter(visible).forEach(seat => {
          const sr = rect(seat);
          if (o.left < sr.right - 1 && o.right > sr.left + 1 && o.top < sr.bottom - 1 && o.bottom > sr.top + 1) add('P1', '判定浮层压座位', pathOf(ov), 'seat=' + pathOf(seat));
        });
        const banner = document.querySelector('#skill-banner');
        if (banner && visible(banner)) {
          const br = rect(banner);
          if (o.left < br.right - 1 && o.right > br.left + 1 && o.top < br.bottom - 1 && o.bottom > br.top + 1) add('P1', '判定浮层压中央事件文字', pathOf(ov), 'banner=' + pathOf(banner));
        }
        const card = document.querySelector('#judge-card'), meta = document.querySelector('#judge-overlay .judge-meta');
        if (card && meta && visible(card) && visible(meta)) {
          const cr = rect(card), mr = rect(meta);
          if (cr.bottom > mr.top + 1) add('P1', '判定牌压说明框', pathOf(card), `card.bottom=${Math.round(cr.bottom)} meta.top=${Math.round(mr.top)}`);
        }
      }
    }
  }
  // 1c) 工具控件：手机横屏 <44x44 或 <12px → P1；桌面不强制 44
  if (opts.mobile) {
    const INTERACTIVE = '.topbar button,.topbar .tb-btn,.tb-btn,.more-menu button,.more-menu [role=button],.more-item,#more-menu button,#more-menu [role=button],.settings-panel button,.settings-panel input[type=range],.settings-panel .switch,.settings-panel .switch-mute,.settings-panel .setting-row button,#btn-pause';
    const seen = new Set();
    Array.from(document.querySelectorAll(INTERACTIVE)).filter(e => visible(e) && inContext(e)).forEach(e => {
      if (seen.has(e)) return; seen.add(e);
      const r = rect(e), fs = parseFloat(getComputedStyle(e).fontSize);
      if (r.width < 44 || r.height < 44) add('P1', '点击区<44', pathOf(e), `${Math.round(r.width)}x${Math.round(r.height)}`);
      if (fs && fs < 12) add('P1', '字号<12', pathOf(e), `font=${fs}px`);
    });
  }
  const fullOverlayOpen = Array.from(document.querySelectorAll('#resume-overlay.is-on,.modal-mask,.settings-panel.is-open,.log-panel.is-open')).some(visible);
  // 1d-0) 座位内角标禁止 backdrop-filter/filter（1.1）
  // 只约束骑边角标本身：阵亡灰化按设计作用在立绘/信息层（.seat-art、名字、体力、手牌数），
  // 不是角标；身份珠/势力珠/热区一旦带 filter 就会被灰掉或糊掉，必须保持 none。
  Array.from(document.querySelectorAll('.seat-role,.seat-role *,.seat-kingdom,.role-hit,.seat-distance,.seat-target-order')).forEach(e => {
    if (!visible(e)) return;
    const c = getComputedStyle(e);
    const bf = c.backdropFilter || c.webkitBackdropFilter || 'none';
    if (bf !== 'none' || (c.filter && c.filter !== 'none')) {
      add('P1', '座位内滤镜模糊', pathOf(e), `backdrop-filter=${bf} filter=${c.filter}`);
    }
  });
  // 1d) 所有动作栏状态：按钮中心+四角可点、右边界、不与技能列/手牌/座位/中央牌重叠（仅顶层 game；弹窗/暂停下动作栏本就被遮罩）
  if (context === 'game' && !fullOverlayOpen && (opts.mobileLandscape || vw >= 1100)) {
    const ab = document.querySelector('.action-bar');
    const buttons = ab ? Array.from(ab.querySelectorAll('[data-act]')).filter(visible) : [];
    if (opts.scene === 'target') {
      const names = buttons.map(b => b.dataset.act);
      if (names.indexOf('play-confirm') < 0 || names.indexOf('play-cancel') < 0) add('P1', 'target action-bar缺失', '.action-bar [data-act]', '未找到 play-confirm/play-cancel');
    }
    buttons.forEach(btn => {
      const r = rect(btn), name = btn.dataset.act;
      if (r.left < 0 || r.right > vw || r.top < 0 || r.bottom > vh) add('P1', '动作按钮越界', pathOf(btn), `${name} ${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.right)},${Math.round(r.bottom)} vp=${vw}x${vh}`);
      const inset = Math.max(6, Math.min(10, Math.round(r.height * 0.15)));
      const pts = [[r.left + r.width / 2, r.top + r.height / 2], [r.left + inset, r.top + inset], [r.right - inset, r.top + inset], [r.left + inset, r.bottom - inset], [r.right - inset, r.bottom - inset]];
      pts.forEach((pt, i) => {
        const top = document.elementFromPoint(Math.max(0, Math.min(vw - 1, pt[0])), Math.max(0, Math.min(vh - 1, pt[1])));
        if (!top) return;
        const pass = top === btn || btn.contains(top);
        if (!pass) add('P1', '动作按钮被遮挡', pathOf(btn), `${name} pt${i} top=${pathOf(top)} z=${getComputedStyle(top).zIndex}`);
      });
      // 手牌选中上抬时，容器顶部是透明、不可点击的预留区（按钮 z-index 更高），不算遮挡
      const isHandLift = (el) => el.classList.contains('is-hand-lift') || (el.matches('.hand') && el.closest('.hand-wrap.is-hand-lift'));
      const blockers = Array.from(document.querySelectorAll('.me-skills-block,.skill-list,.human-right,.hand,.hand-wrap,.seat,.played-cards,.seat-attach,.seat-equip-bar,.seat-external-equips')).filter(visible).filter((el) => !isHandLift(el));
      blockers.forEach(sk => {
        const sr = rect(sk);
        if (r.left < sr.right - 1 && r.right > sr.left + 1 && r.top < sr.bottom - 1 && r.bottom > sr.top + 1) {
          add('P1', '动作按钮与其它区域重叠', pathOf(btn), `${name} ∩ ${pathOf(sk)}`);
        }
      });
    });
  }
  // 1e) 中央 2–4 张出牌：不压座位/外挂栏/动作栏；牌名与点数不重叠
  if (opts.scene === 'central4' && !fullOverlayOpen && (opts.mobileLandscape || vw >= 1100)) {
    const played = Array.from(document.querySelectorAll('.played-cards .played-card')).filter(visible);
    const pc = document.querySelector('.played-cards');
    if (pc && played.length) {
      const handEl = document.querySelector('.hand-card');
      const handH = handEl ? rect(handEl).height : 88;
      const requiredH = vw <= 800 ? 66 : handH * 0.9;
      if (played.length > 4) add('P1', '中央牌超过4张', '.played-cards', String(played.length));
      played.forEach(card => {
        const ch = rect(card).height;
        if (ch + 0.5 < requiredH) add('P1', '中央牌高度不足', pathOf(card), `${Math.round(ch)}px < ${Math.round(requiredH)}px (handH=${Math.round(handH)})`);
        if (handH && ch > handH * 1.05 + 1) add('P1', '中央牌高度过大', pathOf(card), `${Math.round(ch)}px > ${Math.round(handH)}px`);
        const img = card.querySelector('img');
        if (img) {
          const ir = rect(img);
          const top40 = ir.top + ir.height * 0.4;
          card.querySelectorAll('[class*="suit"],[class*="rank"],.cc-tl,.card-corner').forEach(x => {
            const xr = rect(x);
            if (xr.left < ir.right && xr.right > ir.left && xr.top < top40 && xr.bottom > ir.top) add('P1', '中央花色点数压卡图上方40%', pathOf(x), `y=${Math.round(xr.top)}..${Math.round(xr.bottom)} top40=${Math.round(top40)}`);
          });
        }
        const from = card.querySelector('.pc-src,.pc-player,.played-player,.pc-from');
        if (!from) add('P1', '中央牌缺少出牌人', pathOf(card), '未找到 pc-src');
        else { const fs = parseFloat(getComputedStyle(from).fontSize); if (fs < 11.5 || fs > 12.5) add('P1', '出牌人字号非12', pathOf(from), `${fs}px`); }
      });
      const handFace = document.querySelector('.hand-card .card-face');
      const playedFace = document.querySelector('.played-card .card-face');
      const hc = function (root) { return !!(root && root.querySelector('.hc-suit') && root.querySelector('.hc-name') && root.querySelector('.hc-rank')); };
      const handHC = hc(document.querySelector('.hand-card'));
      const playedHC = hc(document.querySelector('.played-card'));
      if (!(handFace && playedFace) && !(handHC && playedHC)) add('P1', '中央牌未复用手牌牌面组件', '.played-card', `handFace=${!!handFace} playedFace=${!!playedFace} handHC=${handHC} playedHC=${playedHC}`);
      const pr = rect(pc);
      if (pr.left < 0 || pr.right > vw) add('P1', '中央出牌区越界', '.played-cards', `left=${Math.round(pr.left)} right=${Math.round(pr.right)}`);
      ['.seat', '.seat-attach', '.seat-equip-bar', '.seat-external-equips', '.action-bar'].forEach(sel => {
        Array.from(document.querySelectorAll(sel)).filter(visible).forEach(e => { if (intersects(pr, rect(e))) add('P1', '中央出牌区压住区域', '.played-cards', pathOf(e)); });
      });
      played.forEach(card => {
        const nm = card.querySelector('.pc-name'), su = card.querySelector('.pc-suit'), rk = card.querySelector('.pc-rank');
        if (nm && su && intersects(rect(nm), rect(su))) add('P1', '中央牌名/点数重叠', pathOf(nm), 'pc-suit');
        if (nm && rk && intersects(rect(nm), rect(rk))) add('P1', '中央牌名/点数重叠', pathOf(nm), 'pc-rank');
      });
    }
  }
  // 1f) 15 手牌：每张露出宽度≥36（792 等手机横屏）
  // 7.8：手牌上抬 vs 操作按钮
  if (opts.scene === 'liftbar') {
    if (!window.__liftOverlapX) add('P2', '上抬场景未覆盖按钮正下方', '#hand .hand-card', '最右手牌与按钮无横向交集');
    const res = window.__liftRes || [];
    res.forEach(function (st) {
      const overlap = function (a, b) { return a.l < b.r - 0.5 && a.r > b.l + 0.5 && a.t < b.b - 0.5 && a.b > b.t + 0.5; };
      const noshift = !!(document.getElementById('screen-game') || {}).classList && document.getElementById('screen-game').classList.contains('bar-noshift');
      const hot = st.btns.map(function (b) {
        return noshift
          ? { l: b.l, t: b.t, r: b.r, b: b.b + 12 * st.scale, w: b.w, h: b.h }
          : { l: b.l, t: b.t - 12 * st.scale, r: b.r, b: b.b, w: b.w, h: b.h };
      });
      st.sel.forEach(function (c, i) {
        st.btns.forEach(function (b) {
          if (overlap(c, b)) add('P1', '上抬手牌压住操作按钮(' + st.label + '#' + i + ')', 'hand-card.is-selected', 'bar-btn');
        });
        // 横向有交集时，牌顶与按钮下沿至少 4px
        st.btns.forEach(function (b) {
          if (c.l < b.r && c.r > b.l && c.t >= b.b) {
            const gap = c.t - b.b;
            if (gap < 4) add('P1', '上抬手牌贴近操作按钮(' + st.label + ')，间距<4px', 'hand-card.is-selected', 'gap=' + gap.toFixed(1) + ' bar-btn');
          }
        });
      });
      // 按钮（含向上 12px 透明热区）与右侧座位/外挂栏间距 ≥4px
      hot.forEach(function (h) {
        if (h.w < 2) return;
        st.seats.forEach(function (sd) {
          ['box', 'rail'].forEach(function (k) {
            const t = sd[k];
            if (!t || t.w < 2 || t.h < 2) return;
            if (overlap(h, t)) add('P1', '按钮热区压住右侧座位/外挂栏(' + st.label + ')', 'bar-btn::before', 'seat ' + sd.seat + ' ' + k);
            else {
              const hx = h.l < t.r && h.r > t.l;
              const vy = h.t < t.b && h.b > t.t;
              if (hx) {
                const gap = Math.min(Math.abs(t.t - h.b), Math.abs(h.t - t.b));
                if (gap < 4 && vy === false) add('P1', '按钮热区贴近座位/外挂栏(' + st.label + ')，间距<4px', 'bar-btn::before', k + ' gap=' + gap.toFixed(1));
              }
            }
          });
        });
      });
    });
  }

  if (opts.scene === 'play15' && opts.mobileLandscape) {
    const cards = Array.from(document.querySelectorAll('.hand-card')).filter(visible).map(e => ({ e, r: rect(e) })).sort((a, b) => a.r.left - b.r.left);
    for (let i = 0; i < cards.length; i++) {
      const exposed = i + 1 < cards.length ? cards[i + 1].r.left - cards[i].r.left : cards[i].r.width;
      if (exposed > 0 && exposed < 35.5) add('P1', '15手牌露出<36', pathOf(cards[i].e), `exposed=${Math.round(exposed)}px`);
    }
  }
  // 1f-2) 4.2 多手牌：20/34 张时每张露出 ≥24×scale；溢出必须能横向滚动到，否则记 P2（平板待修）
  if (opts.scene === 'play20' || opts.scene === 'play34') {
    const wrap = document.querySelector('.hand-wrap');
    if (!wrap) add('P1', '手牌容器缺失', '.hand-wrap', '');
    else {
      const wr = rect(wrap);
      const scale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
      const minExposed = 24 * scale;
      const cards = Array.from(document.querySelectorAll('.hand-card')).filter(visible).map(e => ({ e, r: rect(e) })).sort((a, b) => a.r.left - b.r.left);
      for (let i = 0; i < cards.length; i++) {
        const exposed = i + 1 < cards.length ? cards[i + 1].r.left - cards[i].r.left : cards[i].r.width;
        if (exposed > 0 && exposed < minExposed - 0.5) add('P1', '多手牌露出不足', pathOf(cards[i].e), `exposed=${Math.round(exposed)}px <${Math.round(minExposed)} n=${cards.length}`);
        if (cards[i].r.top < wr.top - 4 || cards[i].r.bottom > wr.bottom + 4) add('P1', '手牌纵向溢出容器', pathOf(cards[i].e), `card=${Math.round(cards[i].r.top)}..${Math.round(cards[i].r.bottom)} wrap=${Math.round(wr.top)}..${Math.round(wr.bottom)}`);
      }
      const ox = getComputedStyle(wrap).overflowX;
      const overflow = wrap.scrollWidth > wrap.clientWidth + 1;
      const scrollable = /auto|scroll/.test(ox);
      if (overflow && !scrollable) {
        // 平板竖版（≥1101 且 ≥641）手牌区没有横向滚动，layoutHand() 会把越界牌 visibility:hidden，
        // 20 张丢 2 张、34 张丢 16 张且无法点到；修复需与 7.8 手牌上抬/按钮一起做，先记 P2 防回归。
        add('P2', '手牌溢出但无横向滚动', pathOf(wrap), `sw=${wrap.scrollWidth} cw=${wrap.clientWidth} overflowX=${ox} n=${cards.length}`);
      } else if (scrollable && overflow) {
        const before = wrap.scrollLeft;
        wrap.scrollLeft = wrap.scrollWidth;
        const after = wrap.scrollLeft;
        if (!(after > before)) add('P1', '手牌横向滚动无效', pathOf(wrap), `before=${before} after=${after}`);
        wrap.scrollLeft = before;
      }
      const all = Array.from(document.querySelectorAll('.hand-card'));
      const hiddenCards = all.filter(e => getComputedStyle(e).visibility === 'hidden').length;
      if (hiddenCards > 0 && !scrollable) add('P2', '手牌多张被隐藏不可点', '.hand-card', `hidden=${hiddenCards}/${all.length}`);
    }
  }
  // 1g) 身份/判定/手牌数角标：不重叠、热区≥32（手机横屏）
  if (opts.mobileLandscape) {
    // 口径对齐 v6：只有身份牌/身份按钮要求独立热区≥32；手牌数/势力/判定点击座位即可。
    const roles = (opts.scene === 'hidden' || fullOverlayOpen) ? [] : Array.from(document.querySelectorAll('.seat-role,.seat-role-btn')).filter(visible);
    roles.forEach(b => {
      const r = rect(b);
      if ((r.width < 32 || r.height < 32) && !hasHot32(b)) add('P1', '身份热区<32', pathOf(b), `${Math.round(r.width)}x${Math.round(r.height)}`);
    });
    const badges = Array.from(document.querySelectorAll('.seat-role,.seat-hand,.seat-jds .jd-dot,.seat-jds .judge-chip,.judge-list .jd-mini,.seat-judges .jd-mini,.seat-judge-icon,.seat-judge,.seat-badge')).filter(visible);
    for (let i = 0; i < badges.length; i++) for (let j = i + 1; j < badges.length; j++) {
      if (badges[i].closest('.seat') === badges[j].closest('.seat') && intersects(contentRect(badges[i]), contentRect(badges[j]))) add('P1', '身份/判定/手牌角标重叠', pathOf(badges[i]), pathOf(badges[j]));
    }
    // 4.2 座位手牌数两位数：角标内文本不裁切（用 Range 测文本宽，避免 ::after 热区把 scrollWidth 撑大）
    Array.from(document.querySelectorAll('.seat-hand')).filter(visible).forEach(el => {
      const t = String(el.textContent || '').trim();
      if (t.length < 2) return;
      const r = rect(el);
      let textW = 0;
      try { const range = document.createRange(); range.selectNodeContents(el); textW = range.getBoundingClientRect().width; } catch (e) { /* ignore */ }
      const inner = r.width - 2;
      if (textW > 0 && textW > inner + 0.5) add('P1', '座位手牌两位数裁切', pathOf(el), `text=${textW.toFixed(1)} inner=${Math.round(inner)}`);
      if (r.width < 22) add('P1', '座位手牌角标过窄', pathOf(el), Math.round(r.width) + 'px');
    });
  }
  // 1h) 外挂装备栏：仅手机横屏/平板 v6；不越界，不压相邻座位/相邻栏/中央牌/动作栏，不盖名字/头像，牌名不截断
  if (!fullOverlayOpen && (opts.mobileLandscape || vw >= 1100)) {
    const rails = Array.from(document.querySelectorAll('.seat-equip-list,.seat-rail,.seat-attach,.seat-equip-bar')).filter(visible);
    const railEls = rails.map(e => ({ e, r: rect(e), seat: e.closest('.seat') })).filter(x => x.r.width > 2 && x.r.height > 2);
    railEls.forEach(x => {
      const r = x.r;
      if (r.left < 0 || r.right > vw) add('P1', '外挂栏越界', pathOf(x.e), `left=${Math.round(r.left)} right=${Math.round(r.right)} vw=${vw}`);
      const name = x.seat && x.seat.querySelector('.seat-name');
      if (name && visible(name) && intersects(r, rect(name))) add('P1', '外挂栏压座位名', pathOf(x.e), pathOf(name));
      const art = x.seat && x.seat.querySelector('.seat-art');
      if (art && visible(art) && intersects(r, rect(art))) add('P1', '外挂栏压头像', pathOf(x.e), pathOf(art));
      railEls.forEach(y => { if (x !== y && x.seat !== y.seat && intersects(r, y.r)) add('P1', '外挂栏互相重叠', pathOf(x.e), pathOf(y.e)); });
      Array.from(document.querySelectorAll('.seat')).filter(e => e !== x.seat && visible(e)).forEach(seat => {
        if (intersects(r, rect(seat))) add('P1', '外挂栏压相邻座位', pathOf(x.e), pathOf(seat));
      });
      ['.played-cards', '.action-bar'].forEach(sel => {
        Array.from(document.querySelectorAll(sel)).filter(visible).forEach(e => { if (intersects(r, rect(e))) add('P1', '外挂栏压关键区域', pathOf(x.e), pathOf(e)); });
      });
      // 7.4：外挂栏与动作按钮（含 12px×scale 透明热区）上下相邻时至少留 4px；0–4px 贴边也记 P1。
      // 兜底视口（bar-noshift）热区改为向下扩，这里按实际方向计算。
      const scrEl = document.getElementById('screen-game');
      const noShift = !!(scrEl && scrEl.classList.contains('bar-noshift'));
      const uiScale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
      const hotExt = 12 * uiScale;
      Array.from(document.querySelectorAll('.action-bar')).filter(visible).forEach(ab => {
        const ar = rect(ab);
        if (ar.width < 2 || ar.height < 2) return;
        const hot = noShift ? { left: ar.left, right: ar.right, top: ar.top, bottom: ar.bottom + hotExt }
          : { left: ar.left, right: ar.right, top: ar.top - hotExt, bottom: ar.bottom };
        if (!(r.left < hot.right && r.right > hot.left)) return;
        const overlapY = r.bottom > hot.top && r.top < hot.bottom;
        if (overlapY) { add('P1', '外挂栏压按钮热区', pathOf(x.e), pathOf(ab)); return; }
        let gap = null;
        if (r.bottom <= hot.top) gap = hot.top - r.bottom;
        else if (r.top >= hot.bottom) gap = r.top - hot.bottom;
        if (gap != null && gap < 4) add('P1', '外挂栏贴动作按钮', pathOf(x.e), `gap=${gap.toFixed(1)}px <4 ${pathOf(ab)}`);
      });
      const typeOnly = x.seat && (x.seat.classList.contains('rail-short') || x.seat.classList.contains('rail-type-only'));
      x.e.querySelectorAll('.eq-name,.eq-label').forEach(t => {
        if (!visible(t) || typeOnly) return;
        if (t.scrollWidth > t.clientWidth + 1) add('P1', '外挂栏牌名截断', pathOf(t), `${t.scrollWidth}/${t.clientWidth}`, { text: t.innerText });
      });
    });
  }
  // 1i) 装备顺序/花色点数/无攻击范围 + 判定居中/字号/裁切 + 濒死描边
  {
    const st = window.SGS_UI && SGS_UI._state ? SGS_UI._state() : null;
    const g = st && st.game;
    const suitMap = { spade: '♠', heart: '♥', club: '♣', diamond: '♦' };
    const rankMap = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' };
    const order = ['weapon', 'armor', 'defhorse', 'offhorse'];
    if (g) {
      Array.from(document.querySelectorAll('.seat[data-seat]')).forEach(seat => {
        const p = g.players.find(x => String(x.seat) === seat.dataset.seat);
        if (!p) return;
        const bars = Array.from(seat.querySelectorAll('.seat-equip-list .eq-bar'));
        const got = bars.map(b => b.dataset.slot);
        const want = order.filter(sl => p.equips && p.equips[sl]);
        if (got.join(',') !== want.join(',')) add('P1', '外挂栏装备顺序错误', pathOf(seat.querySelector('.seat-equip-list') || seat), `got=${got.join(',')} want=${want.join(',')}`);
        bars.forEach(b => {
          const sl = b.dataset.slot, c = p.equips && p.equips[sl];
          if (!c) return;
          const sr = b.querySelector('.eq-sr');
          if (sr) {
            const exp = (suitMap[c.suit] || '') + (rankMap[c.rank] || c.rank);
            if (sr.textContent.replace(/\s/g, '') !== exp) add('P1', '外挂栏花色点数不符', pathOf(sr), `text=${sr.textContent} expect=${exp}`);
          }
        });
        const range = seat.querySelector('.seat-equip-list .eq-range');
        if (range && visible(range)) add('P1', '外挂栏显示攻击范围', pathOf(range), range.textContent);
        const jds = seat.querySelector('.seat-jds');
        if (jds && visible(jds) && jds.children.length) {
          const jr = rect(jds), sr = rect(seat);
          const phone = matchMedia('(orientation: landscape) and (max-height: 640px) and (max-width: 1400px)').matches;
          const outer = seat.classList.contains('jd-outer-left') || seat.classList.contains('jd-outer-right');
          const off = Math.abs((jr.left + jr.right) / 2 - (sr.left + sr.right) / 2);
          // 手机档默认下沿居中；外侧竖排（jd-outer-*）按设计不居中，跳过居中断言
          if (!phone || !outer) { if (off > 2) add('P1', '判定图标未居中', pathOf(jds), `offset=${off.toFixed(1)}px`); }
          Array.from(jds.children).forEach(d => {
            const c = getComputedStyle(d), dr = rect(d);
            const minFont = phone ? 9 : 14, minSize = phone ? 12 : 14;
            if (parseFloat(c.fontSize) < minFont) add('P1', phone ? '判定图标字号<9' : '判定图标字号<14', pathOf(d), c.fontSize);
            if (dr.width < minSize || dr.height < minSize) add('P1', '判定图标裁切', pathOf(d), `${Math.round(dr.width)}x${Math.round(dr.height)}`);
            const oc = c.overflow + ' ' + c.overflowX + ' ' + c.overflowY;
            if (/hidden|clip/.test(oc) && (d.scrollWidth > d.clientWidth + 1 || d.scrollHeight > d.clientHeight + 1)) add('P1', '判定图标裁切', pathOf(d), `scroll=${d.scrollWidth}x${d.scrollHeight} overflow=${oc}`);
          });
        }
      });
      const ownSlots = Array.from(document.querySelectorAll('.human-right .equip-slot[data-slot]'));
      const ownGot = ownSlots.map(b => b.dataset.slot);
      const meP = g.players[g.humanSeat] || g.players[0];
      const ownWant = order; // 四个装备槽始终按武器/防具/-1马/+1马渲染；空槽也有 data-slot
      if (ownGot.join(',') !== ownWant.join(',')) add('P1', '自己装备顺序错误', '.human-right .equip-slot', `got=${ownGot.join(',')} want=${ownWant.join(',')}`);
      const ownRange = document.querySelector('.human-right .equip-slot .eq-range');
      if (ownRange && visible(ownRange)) add('P1', '自己装备显示攻击范围', pathOf(ownRange), ownRange.textContent);
    }
    if (opts.scene === 'dying') {
      const dy = Array.from(document.querySelectorAll('.seat')).find(s => {
        const cls = s.className || '';
        if (/dying|is-dying/.test(cls)) return true;
        const c = getComputedStyle(s);
        return /rgb\(178,\s*58,\s*50\)|red/.test(c.borderColor + ' ' + c.boxShadow);
      });
      if (!dy) add('P1', '濒死座位无红描边', '.seat', '未找到 is-dying / 红色 border');
    }
  }
  // 2) 外框重叠
  function boxes(sel) { return Array.from(document.querySelectorAll(sel)).filter(visible).map(e => ({ e, r: rect(e) })); }
  const seats = context === 'overlay' || context === 'modal' || context === 'drawer' ? [] : boxes('.seat');
  const centers = context === 'overlay' || context === 'modal' || context === 'drawer' ? [] : boxes('.played-cards,.phase-orbit');
  seats.forEach(s => centers.forEach(c => { if (intersects(s.r, c.r)) add('P1', '外框重叠', pathOf(s.e), 'seat∩' + pathOf(c.e) + ' area'); }));
  const hand = context === 'game' ? boxes('.hand,.hand-wrap') : [];
  const bars = context === 'game' ? boxes('.action-bar,.tb-right') : [];
  const liftHand = (el) => el.classList.contains('is-hand-lift') || (el.matches('.hand') && el.closest('.hand-wrap.is-hand-lift'));
  hand.forEach(h => bars.forEach(b => {
    // 上抬预留区与动作栏的空隙重叠是预期（透明、不拦截点击），不记 P1
    if (liftHand(h.e) && b.e.classList.contains('action-bar')) return;
    if (intersects(h.r, b.r)) add('P1', '外框重叠', pathOf(h.e), 'hand∩' + pathOf(b.e));
  }));
  const topbar = boxes('.topbar');
  topbar.forEach(t => seats.forEach(s => { if (intersects(t.r, s.r)) add('P0', '外框重叠', pathOf(s.e), 'seat∩topbar'); }));
  // 3) 座位内部子元素重叠（白名单）
  seats.forEach(s => {
    const kids = Array.from(s.e.querySelectorAll('.seat-kingdom,.seat-role,.seat-name,.seat-hand,.seat-hp,.seat-equip-list,.seat-distance,.seat-art,.seat-frame,.seat-veil,.seat-mid,.seat-badges')).filter(visible);
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const a = kids[i], b = kids[j];
      const ar = rect(a), br = rect(b);
      if (intersects(ar, br) && !isWhitelist(a, b, s.e)) add('P2', '座位内子元素重叠', pathOf(a), pathOf(b), { text: 'parent=' + pathOf(s.e) });
    }
  });
  // 4) 动画残留 / 浮层
  const overlays = Array.from(document.querySelectorAll(opts.overlaySel)).filter(e => visible(e) && overlayAllowed(e) && !(e.id === 'resume-overlay' && opts.scene === 'pause'));
  overlays.forEach(e => { const c = getComputedStyle(e); if (c.pointerEvents !== 'none') add('P2', '动画/浮层残留', pathOf(e), 'pointer=' + c.pointerEvents + ' opacity=' + c.opacity); });
  // 4b) 图片（所有可见图片）
  Array.from(document.querySelectorAll('img')).filter(e => visible(e) && inContext(e)).forEach(img => {
    const r = rect(img);
    if (!img.complete || img.naturalWidth === 0) add('P1', '图片加载失败', pathOf(img), `natural=${img.naturalWidth}x${img.naturalHeight}`, { rect: r });
    else {
      const ratio = img.naturalWidth / img.naturalHeight, box = r.width / Math.max(1, r.height);
      const fit = getComputedStyle(img).objectFit;
      if (Math.abs(ratio - box) / ratio > 0.05 && (!fit || fit === 'fill')) add('P1', '图片拉伸', pathOf(img), `natural=${ratio.toFixed(2)} box=${box.toFixed(2)} fit=${fit}`, { rect: r });
    }
  });
  // 5) 字体/拼音
  if (document.fonts && document.fonts.status !== 'loaded') add('P2', '字体未就绪', 'document.fonts', document.fonts.status);
  if (opts.highres && document.documentElement.scrollWidth > innerWidth + 1) add('P1', '横向滚动', 'document.documentElement', `scrollWidth=${document.documentElement.scrollWidth} vw=${innerWidth}`);
  const texts = Array.from(document.querySelectorAll(opts.textSel)).filter(e => visible(e) && inContext(e));
  const py = /(?:^|[^a-z])(dayuan|sha|shan|tao|zhuge|qinggang|bagua|chitu|dilu|guohe|wuxie|juedou|wugu|lebu|bingliang|shandian|jiedao|tiesuo|huogong|shunshou|cixiong|qingnang|zhangba|fangtian|qilin|hanbing|tengjia|renwang|jueying|zhuahuang|dawan|zhuque)(?:$|[^a-z])/i;
  const pinyinEls = Array.from(document.querySelectorAll(opts.textSel + ',.eq-bar,.eq-short,.eq-name,.eq-type,.judge-chip')).filter(e => visible(e) && inContext(e));
  pinyinEls.forEach(e => { const t = (e.innerText || '').trim(); if (t && py.test(t)) add('P1', '纯拼音卡名', pathOf(e), t.slice(0, 50)); });

  // 5b) 内部文字：花色英文 / undefined / null / NaN / 技能内部 id
  // 扫描平面：中央出牌区、战报、弹窗、toast、玩家区、座位、判定浮层
  const internalEls = Array.from(document.querySelectorAll(
    '.played-card,.played-cards,#log-body .log-line,#modal-root,.toast,.tip,.judge-overlay,.wugu-tray,.purchase,.reveal-box,.hand-reveal,' +
    '#human-panel,#seats,.action-bar,.me-skills,.me-equips,.judge-list'
  )).filter(e => visible(e));
  // 紧连写法也要命中（真实 case：「diamondQ」叠在中央牌上）；后面跟小写字母才不算（diamonds/healthy 之类）
  // 紧连写法也要命中（真实 case：「diamondQ」叠在中央牌上）：后面紧跟点数（JQKA2-9）也算命中；
  // 后面跟小写字母（diamonds/healthy）不算。故意不加 /i，避免字符类被大小写折叠。
  const suitEn = /(?:^|[^a-zA-Z])(?:spade|heart|club|diamond)(?=$|[^a-zA-Z]|[JQKA0-9])/;
  const junk = /(?:^|[^a-zA-Z])(undefined|null|NaN)(?:$|[^a-zA-Z])/;
  const annotation = /[〔〕]|原文|出处|BWIKI|https?:\/\//; // 任务 0：界面不得出现考据批注
  const skillIds = Object.keys((window.SGS_DATA && window.SGS_DATA.SKILLS) || {});
  internalEls.forEach(e => {
    const t = (e.innerText || '').trim();
    if (!t) return;
    if (suitEn.test(t)) add('P1', '内部花色英文', pathOf(e), t.slice(0, 60));
    if (junk.test(t)) add('P1', '内部占位文字', pathOf(e), t.slice(0, 60));
    if (annotation.test(t)) add('P1', '考据批注外露', pathOf(e), t.slice(0, 60));
    // 技能内部 id：只在整段文本等于某个 id 或形如「技能 id」时判定，避免误伤正常中文
    const hit = skillIds.find(id => t === id || new RegExp('(?:^|[^a-zA-Z_])' + id + '(?:$|[^a-zA-Z_])').test(t));
    if (hit && /^[a-z_][a-z0-9_]*$/.test(hit)) add('P1', '技能内部 id', pathOf(e), hit + ' | ' + t.slice(0, 40));
  });
  // 6) 座位角标：手机视口身份珠/势力珠骑边位置、未知「?」可见、标记透明度
  if (context === 'game' && !fullOverlayOpen) {
    // A6：对局座位不再有「主 / 副」角标（用户决定，主副由分屏位置 + 底栏名字区分）
    const dualTags = Array.from(document.querySelectorAll('#seats .seat-dual-tag'));
    if (dualTags.length) add('P1', '座位仍有主副角标', pathOf(dualTags[0]), 'count=' + dualTags.length);
  }
  // A8/A9：体力分档（平板/大屏一律勾玉；手机 >5 才数字）与平板双将名字字号
  if (context === 'game' && !fullOverlayOpen) {
    const st = (window.SGS_UI && SGS_UI._state && SGS_UI._state()) || {};
    const gg = st.game;
    const maxOf = (q) => (q && (q.maxHp || (q.general && q.general.hp) || 0)) || 0;
    const tablet = innerHeight > 640;
    const checkHp = (host, q, label) => {
      if (!host || !q) return;
      const maxHp = maxOf(q);
      const numEl = host.querySelector('.hp-num');
      const beads = Array.from(host.querySelectorAll('.bead'));
      const numVisible = !!(numEl && visible(numEl));
      const wantNum = !tablet && maxHp > 5;
      if (tablet) {
        if (numVisible) add('P1', '平板/大屏仍用数字体力', label, 'maxHp=' + maxHp + ' seat=' + q.seat);
        if (beads.length !== maxHp) add('P1', '勾玉数量≠体力上限', label, 'beads=' + beads.length + ' maxHp=' + maxHp + ' seat=' + q.seat);
      } else if (wantNum) {
        if (!numVisible) add('P1', '手机高体力未显示数字', label, 'maxHp=' + maxHp + ' seat=' + q.seat);
        else {
          const nr = numEl.getBoundingClientRect();
          if (nr.width < 1 || nr.height < 1) add('P1', '手机体力数字不可见', label, 'rect=' + JSON.stringify(nr));
          if (numEl.scrollWidth > numEl.clientWidth + 1) add('P1', '手机体力数字被截断', label, 'sw=' + numEl.scrollWidth + ' cw=' + numEl.clientWidth);
        }
      } else {
        if (beads.length !== maxHp) add('P1', '勾玉数量≠体力上限', label, 'beads=' + beads.length + ' maxHp=' + maxHp + ' seat=' + q.seat);
        if (numVisible) add('P1', '手机低体力仍显示数字', label, 'maxHp=' + maxHp + ' seat=' + q.seat);
      }
    };
    if (gg && gg.players) {
      Array.from(document.querySelectorAll('#seats .seat')).filter(visible).forEach((s) => {
        const q = gg.players[Number(s.dataset.seat)];
        if (!q) return;
        const hp = s.querySelector('.seat-hp');
        if (!hp || !visible(hp)) return;
        checkHp(hp, q, pathOf(hp));
        // A7：平板档（1101～1440 宽）势力珠 ≥24px、字号 ≥12px
        if (innerWidth >= 1101 && innerWidth <= 1440) {
          const kdEl = s.querySelector('.seat-kingdom');
          // 双将势力标识按复核5 X6 附改为座位外窄竖条（不压立绘），不受单将势力珠 ≥24px 约束
          if (kdEl && visible(kdEl) && !(s.classList.contains('seat-dual') && document.getElementById('screen-game') && document.getElementById('screen-game').classList.contains('mode-8p'))) {
            const kr = kdEl.getBoundingClientRect();
            const kfs = parseFloat(getComputedStyle(kdEl).fontSize);
            if (kr.width < 24 - 0.5 || kfs < 12 - 0.01) add('P1', '平板势力珠过小', pathOf(kdEl), `w=${kr.width.toFixed(1)} font=${kfs}`);
          }
        }
        const nm = s.querySelector('.seat-name');
        const hd = s.querySelector('.seat-hand');
        const hr = rect(hp);
        if (nm && visible(nm) && intersects(hr, rect(nm))) add('P1', '体力区压名字', pathOf(hp), pathOf(nm));
        if (hd && visible(hd) && intersects(hr, rect(hd))) add('P1', '体力区压手牌数', pathOf(hp), pathOf(hd));
        // A8：平板/大屏双将名字不得小于同视口单将名字字号的 85%
        if (tablet && s.classList.contains('seat-dual') && nm) {
          const attr = nm.getAttribute('style');
          const cur = parseFloat(getComputedStyle(nm).fontSize);
          if (attr) nm.removeAttribute('style');
          const base = parseFloat(getComputedStyle(nm).fontSize);
          const needShrink = nm.scrollWidth > nm.clientWidth + 1;
          if (attr) nm.setAttribute('style', attr);
          if (cur < base * 0.85 - 0.01) add('P1', '平板双将名字字号过小', pathOf(nm), 'cur=' + cur + ' base=' + base + ' ratio=' + (cur / base).toFixed(2));
          if (cur < base - 0.01 && !needShrink) add('P1', '双将名字无必要缩小', pathOf(nm), 'cur=' + cur + ' base=' + base + ' 未溢出');
        }
      });
      const meHp = document.querySelector('.me-hp');
      const meSeat = Number.isInteger(gg.humanSeat) ? gg.humanSeat : 0;
      if (meHp && visible(meHp) && gg.players[meSeat]) checkHp(meHp, gg.players[meSeat], pathOf(meHp));
      const meName = document.querySelector('.pf-name');
      const me = gg.players[meSeat];
      if (tablet && meName && me && me.secondGeneral) {
        // 玩家区只要求「确实放不下才缩」：基准字号下不溢出就不允许缩
        const attr = meName.getAttribute('style');
        const cur = parseFloat(getComputedStyle(meName).fontSize);
        if (attr) meName.removeAttribute('style');
        const base = parseFloat(getComputedStyle(meName).fontSize);
        const needShrink = meName.scrollWidth > meName.clientWidth + 1;
        if (attr) meName.setAttribute('style', attr);
        if (cur < base - 0.01 && !needShrink) add('P1', '玩家区双将名字无必要缩小', pathOf(meName), 'cur=' + cur + ' base=' + base + ' 未溢出');
      }
    }
  }
  // B0：技能列按可用高度尽量展开；平板上如果还显示「更多技能」，说明还有空白没利用
  if (context === 'game' && !fullOverlayOpen && innerWidth >= 1101 && innerHeight > 640) {
    const more = document.querySelector('#me-skills .skill-more');
    const panel = document.getElementById('human-panel');
    const right = panel && (panel.querySelector('.human-right') || panel);
    if (more && visible(more) && right) {
      const kids = Array.from(right.children).filter(visible);
      const lastBottom = kids.length ? Math.max.apply(null, kids.map((e) => rect(e).bottom)) : rect(right).bottom;
      const blank = rect(right).bottom - lastBottom;
      const row = document.querySelector('#me-skills .skill-row');
      const rowH = row ? rect(row).height : 44;
      if (blank >= rowH) add('P1', '技能列仍有空白但已折叠', pathOf(more), `blank=${blank.toFixed(1)} rowH=${rowH.toFixed(1)}`);
    }
    if (opts.scene === 'skill4') {
      const me = (window.SGS_UI && SGS_UI._state()) ? SGS_UI._state().game.players[0] : null;
      if (me) {
        const want = (me.skills || []).length + (me.dualInactiveSkills || []).length;
        const got = document.querySelectorAll('#me-skills .skill-row').length;
        if (more && visible(more)) add('P1', '太史慈+卧龙4技能未全部展开', pathOf(more), 'more=' + more.textContent);
        if (got !== want) add('P1', '技能列条数与武将技能数不符', '#me-skills', 'rows=' + got + ' want=' + want);
      }
    }
  }
  // V2（复核3）：技能列矩阵——有技能就至少显示首行；技能按钮完整在玩家区内、不被裁切。
  // 宽而矮视口装备/判定与技能列并排时，旧 reserveH 把并列高度当垂直预留，会一路裁到 0 行。
  if (context === 'game' && opts.scene === 'skills') {
    const fx2 = opts.fixture || {};
    const rows2 = Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(visible);
    const more2 = document.querySelector('#me-skills .skill-more');
    const block2 = document.querySelector('.me-skills-block');
    const panel2 = document.getElementById('human-panel');
    const pr2 = panel2 ? rect(panel2) : null;
    if ((fx2.total || 0) > 0 && rows2.length === 0) {
      add('P1', '有技能但一个技能按钮都没显示', '#me-skills',
        'fixture=' + fx2.label + ' total=' + fx2.total + ' more=' + (more2 ? String(more2.textContent || '').trim() : 'none'));
    }
    const tablet2 = innerWidth >= 1101 && innerHeight > 640;
    const scroll2 = innerWidth <= 1400 && innerHeight <= 640 && !!block2 && /^(auto|scroll)$/.test(getComputedStyle(block2).overflowY);
    rows2.forEach((n) => {
      const r = rect(n);
      if (tablet2 && r.height + 0.5 < 44) add('P1', '平板技能按钮高度<44', pathOf(n), r.height.toFixed(1) + 'px fixture=' + fx2.label);
      if (!tablet2 && r.height + 0.5 < 29) add('P1', '手机技能按钮高度<30', pathOf(n), r.height.toFixed(1) + 'px fixture=' + fx2.label);
      const scrolledOut = scroll2 && block2 && (r.top < rect(block2).top - 1 || r.bottom > rect(block2).bottom + 1);
      if (!scrolledOut && pr2 && (r.top < pr2.top - 1 || r.bottom > pr2.bottom + 1 || r.left < pr2.left - 1 || r.right > pr2.right + 1)) {
        add('P1', '技能按钮超出玩家区', pathOf(n), 'row=' + JSON.stringify(r) + ' panel=' + JSON.stringify(pr2) + ' fixture=' + fx2.label);
      }
    });
    if (!scroll2 && block2 && block2.scrollHeight > block2.clientHeight + 2) add('P1', '技能列被裁切（需要滚动）', pathOf(block2), 'scroll=' + block2.scrollHeight + ' client=' + block2.clientHeight + ' fixture=' + fx2.label);
  }

  // V9（复核3 回归）：技能列/技能行横向不得溢出玩家区（997×448 8p 非主公 realtarget 曾 right=1001 > 997）。
  if (context === 'game') {
    const hpEl = document.getElementById('human-panel');
    const hpr = hpEl ? rect(hpEl) : null;
    if (hpr) {
      const blk = document.querySelector('#human-panel .me-skills-block');
      if (blk && visible(blk)) {
        const br = rect(blk);
        if (br.right > hpr.right + 0.5 || br.left < hpr.left - 0.5 || br.right > innerWidth + 0.5) {
          add('P1', '技能列横向溢出玩家区', pathOf(blk), 'block=' + JSON.stringify(br) + ' panel=' + JSON.stringify(hpr));
        }
      }
      Array.from(document.querySelectorAll('#me-skills .skill-row')).filter(visible).forEach((n) => {
        const r = rect(n);
        if (r.right > hpr.right + 0.5 || r.left < hpr.left - 0.5 || r.right > innerWidth + 0.5) {
          add('P1', '技能按钮横向溢出玩家区', pathOf(n), 'row=' + JSON.stringify(r) + ' panel=' + JSON.stringify(hpr) + ' text=' + String((n.textContent || '').trim().slice(0, 8)));
        }
      });
    }
  }

  // A7：势力色边必须和座位立绘左缘 8px 的平均色拉开亮度（≥25%），否则「群体暗金细线」
  if (context === 'game' && !fullOverlayOpen) {
    const lumOf = (r, g, b) => {
      const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const parseColor = (v) => {
      const t = String(v || '').trim();
      let m = /^#([0-9a-f]{6})$/i.exec(t);
      if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
      m = /^#([0-9a-f]{3})$/i.exec(t);
      if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
      m = /^rgba?\(([^)]+)\)$/i.exec(t);
      if (m) { const p = m[1].split(',').map(Number); return [p[0] || 0, p[1] || 0, p[2] || 0]; }
      return null;
    };
    // 断言针对 A7 报告的「群势力」座位：群色提亮后必须和立绘左缘拉开亮度差。
    // 其他势力沿用原版深色（深色立绘上绝对亮度接近，但色相区分明显），不在本断言范围。
    const qun = parseColor((window.SGS_DATA && SGS_DATA.KINGDOM_COLOR && SGS_DATA.KINGDOM_COLOR['群']) || '#d3b25c');
    const sameColor = (a, b) => a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
    Array.from(document.querySelectorAll('#seats .seat')).filter(visible).forEach((s) => {
      const half = s.querySelector('.seat-half.is-main');
      const img = half && half.querySelector('img');
      if (!img || !img.complete || !img.naturalWidth) return;
      const rgb = parseColor(getComputedStyle(s).getPropertyValue('--k'));
      if (!rgb || !sameColor(rgb, qun)) return;
      const hr = rect(half);
      try {
        const cw = Math.max(1, Math.round(hr.width)), ch = Math.max(1, Math.round(hr.height));
        const cv = document.createElement('canvas');
        cv.width = cw; cv.height = ch;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        const scale = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
        const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
        const op = String(getComputedStyle(img).objectPosition || '50% 13%').split(' ');
        const px = (parseFloat(op[0]) || 50) / 100, py = (parseFloat(op[1]) || 50) / 100;
        ctx.drawImage(img, (cw - dw) * px, (ch - dh) * py, dw, dh);
        const stripW = Math.max(1, Math.min(8, cw));
        const data = ctx.getImageData(0, 0, stripW, ch).data;
        let sr = 0, sg = 0, sb = 0, n = 0;
        for (let i = 0; i < data.length; i += 4) { sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++; }
        const artL = lumOf(sr / n, sg / n, sb / n);
        const edgeL = lumOf(rgb[0], rgb[1], rgb[2]);
        const diff = Math.abs(edgeL - artL) / Math.max(edgeL, artL, 0.001);
        if (diff < 0.25) add('P1', '势力色边与立绘亮度差<25%', pathOf(s), `seat=${s.dataset.seat} k=rgb(${rgb.join(',')}) edgeL=${edgeL.toFixed(2)} artL=${artL.toFixed(2)} diff=${(diff * 100).toFixed(0)}%`);
      } catch (e) { /* canvas 被跨域污染时跳过，不影响其他断言 */ }
    });
  }
  // A3：珠子检查不再只跑手机视口——平板/大屏同样可能贴边、压顶栏或被邻座盖住
  if (context === 'game' && !fullOverlayOpen) {
    const topbar = document.querySelector('.topbar');
    const tb = topbar ? rect(topbar) : null;
    Array.from(document.querySelectorAll('.seat')).filter(visible).forEach((s) => {
      const sr = rect(s);
      const role = s.querySelector('.seat-role');
      const kd = s.querySelector('.seat-kingdom');
      const clamped = s.className.includes('bead-clamp');
      if (clamped) {
        const others = Array.from(document.querySelectorAll('#seats .seat')).filter((t) => t !== s && visible(t));
        const beadRects = [s.querySelector('.seat-role'), s.querySelector('.seat-kingdom')].filter(visible).map(rect);
        const over = others.filter((t) => { const tr = rect(t); return beadRects.some((a) => a.left < tr.right - 0.5 && a.right > tr.left + 0.5 && a.top < tr.bottom - 0.5 && a.bottom > tr.top + 0.5); }).map((t) => Number(t.dataset.seat));
        beadAudit.push({ seat: Number(s.dataset.seat), clamp: s.className.match(/bead-clamp-[a-z]+/g) || [], seatTop: Math.round(sr.top), seatLeft: Math.round(sr.left), seatRight: Math.round(sr.right), overlapsSeats: over });
      }
      // A3：clamp / eq-left 只豁免「中心骑角」这一项；裁切、压顶栏、与手牌数/装备/距离重叠
      // 对所有珠子仍然强制，不能因为带了 clamp 类就整段跳过。
      const checkBead = (el, kind) => {
        if (!el || !visible(el)) return;
        const rr = rect(el);
        const cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
        const isRole = kind === 'role';
        // 双将势力珠按设计放在座位外（X6 复核5 附），不要求骑左上角；其余检查照旧
        const skipCenter = clamped || (!isRole && (s.classList.contains('eq-left') || s.classList.contains('seat-dual')));
        if (!skipCenter) {
          const ax = isRole ? Math.abs(cx - sr.right) : Math.abs(cx - sr.left);
          const ay = Math.abs(cy - sr.top);
          if (ax > rr.width / 2 + 2 || ay > rr.height / 2 + 2) {
            add('P1', isRole ? '身份珠未骑右上角' : '势力珠未骑左上角', pathOf(el), `center=${Math.round(cx)},${Math.round(cy)} seat=${Math.round(isRole ? sr.right : sr.left)},${Math.round(sr.top)}`);
          }
        }
        if (rr.left < 0 || rr.top < 0 || rr.right > innerWidth || rr.bottom > innerHeight) {
          add('P1', isRole ? '身份珠被屏幕裁切' : '势力珠被屏幕裁切', pathOf(el), `rect=${JSON.stringify(rr)}`);
        }
        if (tb && intersects(rr, tb)) add('P1', isRole ? '身份珠压顶栏' : '势力珠压顶栏', pathOf(el), kind + '∩topbar');
        ['seat-hand', 'seat-equip-list', 'seat-distance'].forEach((cls) => {
          const other = s.querySelector('.' + cls);
          if (!other || !visible(other)) return;
          // 空装备栏只有容器没有内容，不算「其他角标」；有装备格才判定
          if (cls === 'seat-equip-list' && !other.querySelector('.eq-bar')) return;
          if (intersects(rr, rect(other))) add('P1', isRole ? '身份珠与其他角标重叠' : '势力珠与其他角标重叠', pathOf(el), pathOf(other), { beadRect: rr, otherRect: rect(other), seatRect: rect(s), seatCls: s.className, otherCls: other.className });
        });
        // A3-1：clamp-top 让珠子缩回框内（top:0），会重新压到脸；全部记录，顶排手机局另判 P1
        if (s.classList.contains('bead-clamp-top')) {
          beadAudit.push({ kind, seat: Number(s.dataset.seat), clamp: s.className.match(/bead-clamp-[a-z]+/g) || [], top: Math.round(rr.top), seatTop: Math.round(sr.top) });
          const topRow = sr.top < innerHeight * 0.34;
          if (topRow && (mode === '5p' || mode === '8p') && innerHeight <= 640) {
            add('P1', '顶排座位靠珠子缩回框内', pathOf(el), `seat=${s.dataset.seat} top=${Math.round(rr.top)} seatTop=${Math.round(sr.top)}`);
          }
        }
        // A3-2：珠子中心被其他座位盖住 = 用邻座挡住伸出的部分，而不是消除重叠
        const hit = document.elementFromPoint(Math.max(0, Math.min(innerWidth - 1, cx)), Math.max(0, Math.min(innerHeight - 1, cy)));
        const hitSeat = hit && hit.closest ? hit.closest('.seat') : null;
        // 只有中心真的落在邻座立绘上才算被盖住；落在座位外框的空白（如上方间隙）不算。
        const hitArt = hitSeat && hitSeat !== s ? hitSeat.querySelector('.seat-art') : null;
        const hitArtR = hitArt ? rect(hitArt) : null;
        const centerOnArt = hitArtR && cx >= hitArtR.left && cx <= hitArtR.right && cy >= hitArtR.top && cy <= hitArtR.bottom;
        if (hitSeat && hitSeat !== s && centerOnArt) {
          beadAudit.push({ kind, seat: Number(s.dataset.seat), coveredBy: Number(hitSeat.dataset.seat), center: [Math.round(cx), Math.round(cy)] });
          add('P1', isRole ? '身份珠中心被邻座遮挡' : '势力珠中心被邻座遮挡', pathOf(el), `seat=${s.dataset.seat} over=${hitSeat.dataset.seat} center=${Math.round(cx)},${Math.round(cy)}`);
        }
      };
      checkBead(role, 'role');
      checkBead(kd, 'kd');
      if (role && visible(role)) {
        const txt = String(role.textContent || '').trim();
        // 未知珠显示「?」；玩家自己标记后显示 忠/反/内，这是标记入口的正常状态
        if ((role.classList.contains('is-unknown') || role.classList.contains('is-role-unknown')) && !role.classList.contains('is-marked')) {
          if (txt !== '?') add('P1', '未知身份珠未显示?', pathOf(role), 'text=' + txt);
        }
        if (role.classList.contains('is-marked')) {
          const op = parseFloat(getComputedStyle(role).opacity);
          // A2：0.65～0.7 既可辨认又和真实身份珠区分
          if (!(op >= 0.85 && op <= 1)) add('P1', '标记身份珠透明度不在 0.85～1', pathOf(role), 'opacity=' + op);
        }
      }
    });
    // A1：阵亡座位的身份珠保持原色、实线圈、不透明。filter 不继承，父级 filter 在珠子
    // 的 computed style 上仍显示 none，所以必须沿祖先链检查（这就是原实现漏判的原因）。
    Array.from(document.querySelectorAll('#seats .seat.seat-dead')).filter(visible).forEach((s) => {
      const role = s.querySelector('.seat-role');
      if (!role || !visible(role)) return;
      let fam = role, filters = [], opac = 1;
      while (fam && fam !== document.body) {
        const cs2 = getComputedStyle(fam);
        if (cs2.filter && cs2.filter !== 'none') filters.push((fam.className || fam.id || fam.tagName) + ':' + cs2.filter);
        opac *= parseFloat(cs2.opacity);
        fam = fam.parentElement;
      }
      if (filters.length) add('P1', '阵亡身份珠被滤镜灰化', pathOf(role), filters.join(' | '));
      if (!(opac >= 0.95)) add('P1', '阵亡身份珠不透明不足', pathOf(role), 'effectiveOpacity=' + opac.toFixed(2));
    });
    const pf = document.querySelector('.portrait-frame');
    if (pf && visible(pf)) {
      const pr = rect(pf);
      const role = pf.querySelector('.pf-role');
      const kd = pf.querySelector('.pf-kingdom');
      if (role && visible(role)) {
        const rr = rect(role), cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
        if (Math.abs(cx - pr.right) > rr.width / 2 + 2 || Math.abs(cy - pr.top) > rr.height / 2 + 2) add('P1', '玩家区身份珠未骑右上角', pathOf(role), 'center≠corner');
        if (tb && intersects(rr, tb)) add('P1', '玩家区身份珠压顶栏', pathOf(role), 'role∩topbar');
      }
      if (kd && visible(kd)) {
        const kr = rect(kd), cx = kr.left + kr.width / 2, cy = kr.top + kr.height / 2;
        if (Math.abs(cx - pr.left) > kr.width / 2 + 2 || Math.abs(cy - pr.top) > kr.height / 2 + 2) add('P1', '玩家区势力珠未骑左上角', pathOf(kd), 'center≠corner');
      }
    }
  }

  // ===== 1.1.0 收尾1 复核2：E1/E5/E7/E8/E9 =====
  // E7：势力色边不盖立绘；双将两半可见宽度一致（≤1px）
  Array.from(document.querySelectorAll('#seats .seat.seat-dual')).filter(visible).forEach((s) => {
    const art = s.querySelector('.seat-art');
    const veil = s.querySelector('.seat-veil');
    const main = s.querySelector('.seat-half.is-main') || s.querySelector('.seat-art > img');
    const sub = s.querySelector('.seat-half.is-sub');
    const sr = rect(s);
    if (art && veil) {
      const bw = parseFloat(getComputedStyle(veil).borderLeftWidth) || 0;
      const ar = rect(art);
      if (ar.left < sr.left + bw - 0.6) add('P1', '势力色边盖住立绘', pathOf(s), `art.left=${ar.left.toFixed(1)} seat.left=${sr.left.toFixed(1)} edge=${bw}`);
    }
    if (main && sub && visible(sub)) {
      const mw = rect(main).width, sw = rect(sub).width;
      if (Math.abs(mw - sw) > 1) add('P1', '双将两半立绘宽度不一致', pathOf(s), `main=${mw.toFixed(1)} sub=${sw.toFixed(1)}`);
    }
  });
  // E5：阵亡文字框不与名字条相交（伪元素按 computed 字体/行高/内边距估算）
  Array.from(document.querySelectorAll('#seats .seat.seat-dead')).filter(visible).forEach((s) => {
    const name = s.querySelector('.seat-name');
    if (!name || !visible(name)) return;
    const cs = getComputedStyle(s, '::before');
    const content = cs.content || '';
    if (content.indexOf('阵') < 0) return;
    const fs = parseFloat(cs.fontSize) || 0;
    const lh = parseFloat(cs.lineHeight) || fs;
    const padB = parseFloat(cs.paddingBottom) || 0;
    const sr = rect(s);
    const tw = fs * 2 * 1.06;
    const cy = sr.top + (sr.height - padB) / 2;
    const tr = { left: sr.left + (sr.width - tw) / 2, right: sr.left + (sr.width + tw) / 2, top: cy - lh / 2, bottom: cy + lh / 2 };
    if (intersects(tr, rect(name))) add('P1', '阵亡文字被名字条遮挡', pathOf(s), `text=${JSON.stringify(tr)} name=${JSON.stringify(rect(name))}`);
  });

  // E1：选目标态的距离角标
  if (opts.scene === 'realtarget') {
    const tb = document.querySelector('#screen-game .topbar');
    const tbr = tb ? rect(tb) : null;
    Array.from(document.querySelectorAll('#seats .seat-distance')).filter((el) => {
      const c = getComputedStyle(el), r = el.getBoundingClientRect();
      return c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0.5 && r.width > 2 && r.height > 2;
    }).forEach((el) => {
      const r = rect(el), s = el.closest('.seat'), sr = rect(s);
      const txt = String(el.textContent || '').trim();
      if (!txt) add('P1', '距离角标空白', pathOf(el), 'text empty');
      if (el.scrollWidth > el.clientWidth + 1 || /…/.test(txt)) add('P1', '距离角标文字被截断', pathOf(el), `text=${txt} scroll=${el.scrollWidth}/${el.clientWidth}`);
      ['.seat-role', '.seat-kingdom', '.seat-hp', '.seat-hand', '.seat-name', '.seat-equip-list'].forEach((sel) => {
        const o = s.querySelector(sel); if (o && visible(o) && intersects(r, rect(o))) add('P1', '距离角标压座位元素', pathOf(el), pathOf(o) + ' dist=' + JSON.stringify(r) + ' other=' + JSON.stringify(rect(o)));
      });
      Array.from(s.querySelectorAll('.jd-dot,.judge-chip')).filter(visible).forEach((o) => { if (intersects(r, rect(o))) add('P1', '距离角标压判定牌', pathOf(el), pathOf(o)); });
      const face = { left: sr.left + sr.width * 0.2, right: sr.left + sr.width * 0.8, top: sr.top + sr.height * 0.15, bottom: sr.top + sr.height * 0.7 };
      if (intersects(r, face)) add('P1', '距离角标压立绘中央', pathOf(el), `dist=${JSON.stringify(r)} face=${JSON.stringify(face)}`);
      if (tbr && intersects(r, tbr)) add('P1', '距离角标压顶栏', pathOf(el), 'dist∩topbar');
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) add('P1', '距离角标出屏', pathOf(el), JSON.stringify(r));
      Array.from(document.querySelectorAll('#seats .seat')).forEach((t) => { if (t !== s && visible(t) && intersects(r, rect(t))) add('P1', '距离角标压邻座', pathOf(el), pathOf(t)); });
      // U6：实际不透明度 = 自身 × 所有祖先 opacity × 所有祖先 filter 的 brightness 乘积（「超距」不得随座位变暗）
      let effOp = 1, effBright = 1;
      for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const o = Number(cs.opacity);
        if (Number.isFinite(o)) effOp *= o;
        const f = cs.filter;
        if (f && f !== 'none') {
          const re = /brightness\(([^)]+)\)/g; let m;
          while ((m = re.exec(f))) { const v = String(m[1]).trim(); effBright *= v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v); }
        }
      }
      const eff = effOp * effBright;
      if (eff < 0.85 - 0.001) add('P1', '距离角标实际不透明度<0.85', pathOf(el), eff.toFixed(3) + '（opacity=' + effOp.toFixed(2) + ' brightness=' + effBright.toFixed(2) + '）');
      // 对比度：文字色 vs 距离角标自身背景（rgba 叠在座位底色上）
      const parseRGB = (str) => { const m = /rgba?\(([^)]+)\)/.exec(str || ''); return m ? m[1].split(',').map((x) => parseFloat(x)) : null; };
      const lumOf = (c) => { const v = c.slice(0, 3).map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4))); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const fgRGB = parseRGB(getComputedStyle(el).color), bgRGB = parseRGB(getComputedStyle(el).backgroundColor), seatRGB = parseRGB(getComputedStyle(s).backgroundColor);
      if (fgRGB && bgRGB && seatRGB) {
        const aBg = bgRGB.length > 3 ? bgRGB[3] : 1;
        const comp = [0, 1, 2].map((i) => bgRGB[i] * aBg + seatRGB[i] * (1 - aBg));
        const l1 = lumOf(comp), l2 = lumOf(fgRGB);
        const cr = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        if (cr < 4.5) add('P1', '距离角标对比度<4.5', pathOf(el), cr.toFixed(2) + ':1');
      }
    });
  }

  // E8：判定牌（座位 + 玩家区）
  if (opts.scene === 'judges') {
    const tb = document.querySelector('#screen-game .topbar');
    const tbr = tb ? rect(tb) : null;
    const humanPanel = document.getElementById('human-panel');
    const hpr = humanPanel ? rect(humanPanel) : null;
    Array.from(document.querySelectorAll('.jd-dot')).filter(visible).forEach((el) => {
      const r = rect(el), c = getComputedStyle(el);
      const fs = parseFloat(c.fontSize) || 0;
      const txt = String(el.getAttribute('data-ch') || '');
      const seat = el.closest('.seat');
      if (innerHeight <= 640 && (Math.abs(r.width - 12) > 0.6 || Math.abs(r.height - 12) > 0.6)) add('P1', '判定块尺寸不是12×12', pathOf(el), `${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
      if (fs < 9) add('P1', '判定块字号<9', pathOf(el), fs + 'px');
      if (!txt) add('P1', '判定块无文字', pathOf(el), '');
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) add('P1', '判定块出屏', pathOf(el), JSON.stringify(r));
      if (tbr && intersects(r, tbr)) add('P1', '判定块压顶栏', pathOf(el), 'jd∩topbar');
      if (seat) {
        const sr = rect(seat);
        if (innerHeight <= 640 && intersects(r, sr)) add('P1', '判定块压本座位立绘', pathOf(el), `jd=${JSON.stringify(r)} seat=${JSON.stringify(sr)}`);
        ['.seat-role', '.seat-kingdom', '.seat-distance'].forEach((sel) => { const o = seat.querySelector(sel); if (o && visible(o) && intersects(r, rect(o))) add('P1', '判定块压珠子/距离', pathOf(el), pathOf(o)); });
        // U4：平板/大屏同样断言判定块不与邻座（含名字条、手牌数、装备）相交；
        // 判定块中心必须用 elementFromPoint 取到自己，不能被邻座/立绘盖住。
        Array.from(document.querySelectorAll('#seats .seat')).forEach((t) => {
          if (t === seat || !visible(t)) return;
          if (intersects(r, rect(t))) add('P1', '判定块压邻座', pathOf(el), pathOf(t));
          ['.seat-name', '.seat-hand'].forEach((sel) => {
            const o = t.querySelector(sel);
            if (o && visible(o) && intersects(r, rect(o))) add('P1', '判定块压邻座' + (sel === '.seat-name' ? '名字条' : '手牌数'), pathOf(el), pathOf(o));
          });
        });
        Array.from(document.querySelectorAll('#seats .seat .seat-equip-list .eq-bar')).forEach((o) => { if (visible(o) && o.closest('.seat') !== seat && intersects(r, rect(o))) add('P1', '判定块压邻座装备', pathOf(el), pathOf(o)); });
        // U5：平板档体力 ≤5 的勾玉必须一行（普通 8p 双将局面 maxHp=5）
        if (innerHeight > 640) {
          const hpEl = seat.querySelector('.seat-hp');
          if (hpEl) {
            const bs = Array.from(hpEl.querySelectorAll('.bead')).filter(visible);
            if (bs.length && bs.length <= 5) {
              const rowsSet = [];
              bs.forEach((b) => { const br = rect(b); const row = rowsSet.find((x) => Math.abs(x.top - br.top) < 2.5); if (row) row.n++; else rowsSet.push({ top: br.top, n: 1 }); });
              if (rowsSet.length !== 1) add('P1', '平板体力≤5勾玉不是一行', pathOf(hpEl), `n=${bs.length} rows=${rowsSet.map((x) => x.n).join('+')}`);
            }
          }
        }
        const jx = (r.left + r.right) / 2, jy = (r.top + r.bottom) / 2;
        const jHit = document.elementFromPoint(jx, jy);
        if (!(jHit === el || el.contains(jHit))) add('P1', '判定块被遮挡', pathOf(el), jHit ? (jHit.className || jHit.tagName) : 'null');
      }
      if (hpr && intersects(r, hpr)) add('P1', '判定块压玩家区', pathOf(el), 'jd∩human-panel');
    });
    Array.from(document.querySelectorAll('#me-judges .judge-chip')).filter(visible).forEach((el) => {
      const r = rect(el), c = getComputedStyle(el), fs = parseFloat(c.fontSize) || 0;
      if (fs < 9) add('P1', '玩家区判定字号<9', pathOf(el), fs + 'px');
      const pf = document.querySelector('.portrait-frame');
      if (pf && intersects(r, rect(pf))) add('P1', '玩家区判定压立绘', pathOf(el), pathOf(pf));
      ['.pf-role', '.pf-kingdom', '#me-hp', '.hand'].forEach((sel) => { const o = document.querySelector(sel); if (o && visible(o) && intersects(r, rect(o))) add('P1', '玩家区判定压角标/体力/手牌', pathOf(el), pathOf(o)); });
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) add('P1', '玩家区判定出屏', pathOf(el), JSON.stringify(r));
    });
  }

  // E9：平板最大体力上限（9）勾玉排必须完全在座位内，直径 ≥8，不压名字/手牌
  if ((opts.scene === 'maxhp' || opts.scene === 'hpwrap') && innerHeight > 640) {
    Array.from(document.querySelectorAll('#seats .seat')).filter(visible).forEach((s) => {
      const hp = s.querySelector('.seat-hp'), name = s.querySelector('.seat-name'), hand = s.querySelector('.seat-hand');
      if (!hp) return;
      const sr = rect(s), hr = rect(hp);
      const beads = Array.from(hp.querySelectorAll('.bead')).filter(visible);
      const maxHp = (() => { const ss = SGS_UI._state(); const p = ss.game.players[Number(s.dataset.seat)]; return p ? p.maxHp : beads.length; })();
      if (beads.length !== maxHp) add('P1', '勾玉数量≠体力上限', pathOf(hp), `beads=${beads.length} maxHp=${maxHp}`);
      // U5：≤5 必须一行；>5 换行后末行不少于 floor(n/2)（9 颗必须 5+4，不能 4+1）
      const rows = [];
      beads.forEach((b) => { const br = rect(b); const row = rows.find((x) => Math.abs(x.top - br.top) < 2.5); if (row) row.n++; else rows.push({ top: br.top, n: 1 }); });
      rows.sort((a, b) => a.top - b.top);
      const rowTxt = rows.map((r) => r.n).join('+');
      if (maxHp <= 5 && rows.length !== 1) add('P1', '平板体力≤5勾玉不是一行', pathOf(hp), `maxHp=${maxHp} rows=${rowTxt}`);
      if (maxHp > 5 && rows.length > 1 && rows[rows.length - 1].n < Math.floor(maxHp / 2)) add('P1', '勾玉换行末行过少', pathOf(hp), `maxHp=${maxHp} rows=${rowTxt}`);
      beads.forEach((b) => {
        const br = rect(b);
        if (br.width < 7.9 || br.height < 7.9) add('P1', '勾玉直径<8px', pathOf(b), `${br.width.toFixed(1)}x${br.height.toFixed(1)}`);
        if (br.left < sr.left - 0.6 || br.right > sr.right + 0.6 || br.top < sr.top - 0.6 || br.bottom > sr.bottom + 0.6) add('P1', '勾玉伸出座位', pathOf(b), `bead=${JSON.stringify(br)} seat=${JSON.stringify(sr)}`);
      });
      if (hr.left < sr.left - 0.6 || hr.right > sr.right + 0.6) add('P1', '体力排伸出座位', pathOf(hp), `hp=${JSON.stringify(hr)} seat=${JSON.stringify(sr)}`);
      if (name && visible(name) && intersects(hr, rect(name))) add('P1', '体力排压名字条', pathOf(hp), 'hp∩name');
      if (hand && visible(hand) && intersects(hr, rect(hand))) add('P1', '体力排压手牌数', pathOf(hp), 'hp∩hand');
    });
  }

  // 复核5 X6 附：双将保留势力色标识，但不得压左右半张立绘
  {
    const dualSeats = Array.from(document.querySelectorAll('#seats .seat.seat-dual')).filter(visible);
    dualSeats.forEach((seat) => {
      const mainHalf = seat.querySelector('.seat-half.is-main');
      const subHalf = seat.querySelector('.seat-half.is-sub');
      if (!mainHalf || !subHalf) { add('P1', '双将座位缺少左右半张立绘', pathOf(seat), seat.className); return; }
      if (!visible(mainHalf) || !visible(subHalf)) add('P1', '双将座位左右两半立绘不可见', pathOf(seat), 'main=' + visible(mainHalf) + ' sub=' + visible(subHalf));
      const king = seat.querySelector('.seat-kingdom');
      if (!king || !visible(king)) {
        add('P1', '双将座位势力珠不可见（势力标识丢失）', pathOf(seat), king ? 'hidden' : 'missing');
      } else {
        const kr = rect(king);
        const sr = rect(seat);
        // Y4：双将势力珠允许左上骑边（最多半个珠径压在立绘角上），但不得压脸/名字/手牌数/装备/判定，
        // 也不得被邻座盖住中心。下沿居中档不与立绘相交。
        const half = kr.width / 2 + 3;
        const art = seat.querySelector('.seat-art');
        if (art && visible(art)) {
          const ar = rect(art);
          const ix = Math.min(kr.right, ar.right) - Math.max(kr.left, ar.left);
          const iy = Math.min(kr.bottom, ar.bottom) - Math.max(kr.top, ar.top);
          if (ix > 0.5 && iy > 0.5 && (ix > half || iy > half)) add('P1', '双将座位势力珠压座位立绘', pathOf(king), JSON.stringify({ ix: Math.round(ix), iy: Math.round(iy), half: Math.round(half) }));
        }
        const faceRect = { left: sr.left + sr.width * 0.2, right: sr.left + sr.width * 0.8, top: sr.top + sr.height * 0.15, bottom: sr.top + sr.height * 0.7 };
        if (intersects(kr, faceRect)) add('P1', '双将座位势力珠压脸', pathOf(king), JSON.stringify(kr));
        [['名字条', '.seat-name'], ['手牌数', '.seat-hand'], ['体力', '.seat-hp'], ['装备', '.seat-equip-list'], ['判定', '.seat-judges']].forEach(([label, sel]) => {
          const el = seat.querySelector(sel);
          if (el && visible(el) && intersects(kr, rect(el))) add('P1', '双将座位势力珠压' + label, pathOf(king), sel);
        });
        const hit = document.elementFromPoint(kr.left + kr.width / 2, kr.top + kr.height / 2);
        const hitCs = hit ? getComputedStyle(hit) : null;
        const hitLive = !!(hitCs && hitCs.display !== 'none' && hitCs.visibility !== 'hidden' && Number(hitCs.opacity) > 0.01);
        if (hitLive && !(hit === king || king.contains(hit))) add('P1', '双将座位势力珠中心被遮挡', pathOf(king), hit.className || hit.tagName);
        if (kr.left < -0.5 || kr.right > vw + 0.5 || kr.top < -0.5 || kr.bottom > vh + 0.5) add('P1', '双将座位势力珠出屏', pathOf(king), JSON.stringify(kr));
      }
      const veil = seat.querySelector('.seat-veil');
      if (veil) {
        const bw = parseFloat(getComputedStyle(veil).borderLeftWidth) || 0;
        if (bw > 0.5) add('P1', '双将座位色边压主将立绘', pathOf(veil), 'border-left=' + bw + 'px');
      }
    });
    const humanPanel = document.getElementById('human-panel');
    if (humanPanel && humanPanel.classList.contains('is-dual-human')) {
      const meArt = document.getElementById('me-art');
      const pfMain = document.querySelector('#me-art .pf-half.is-main');
      const pfSub = document.querySelector('#me-art .pf-half.is-sub');
      if (!pfMain || !pfSub) add('P1', '玩家区双将缺少左右半张立绘', '#me-art', '');
      else {
        if (!visible(pfMain) || !visible(pfSub)) add('P1', '玩家区双将左右两半立绘不可见', '#me-art', 'main=' + visible(pfMain) + ' sub=' + visible(pfSub));
        [['主将', pfMain], ['副将', pfSub]].forEach((pair) => {
          const img = pair[1].querySelector('img');
          if (!img || !visible(img)) add('P1', '玩家区双将' + pair[0] + '立绘图片不可见', '#me-art .pf-half', pair[0]);
        });
      }
      if (meArt) {
        const after = getComputedStyle(meArt, '::after');
        const aw = parseFloat(after.width) || 0;
        const al = parseFloat(after.left);
        const mr = rect(meArt);
        if (after.display === 'none' || aw < 3) {
          add('P1', '玩家区双将势力色条缺失（势力标识丢失）', '#me-art::after', 'display=' + after.display + ' width=' + after.width);
        } else if (!isNaN(al) && al > -4) {
          add('P1', '玩家区双将势力色条压主将立绘', '#me-art::after', 'left=' + after.left + ' width=' + after.width);
        } else if (mr && pfMain && intersects({ left: mr.left + al, top: mr.top, right: mr.left + al + aw, bottom: mr.bottom }, rect(pfMain))) {
          add('P1', '玩家区双将势力色条压主将立绘', '#me-art::after', 'rect=' + JSON.stringify({ left: mr.left + al, right: mr.left + al + aw }));
        }
      }
    }
  }
  /* ---------- 复核9 V2：座位外挂装备栏必须完整落在牌桌内 ----------
     792 档修复：eq-right 栏右移（left:calc(100%+9px)）+ top:4px，不再被身份珠下推，
     4 行 59px 仍留在桌底之上。断言两个口径：
       1) 栏矩形完整落在 #table 内（四边各留 0.5px 容差）；
       2) 不与 #human-panel 相交（玩家区上沿就是桌底可视边界）。
     对照组 --v2-control 注入旧 left/top（见 controlCss()），792 必须报 P1。 */
  let railAudit = null;
  {
    const table = document.getElementById('table');
    const panel = document.getElementById('human-panel');
    if (table) {
      const tr = rect(table);
      const pr = panel && visible(panel) ? rect(panel) : null;
      const tol = 0.5;
      const rails = Array.from(document.querySelectorAll('#seats .seat .seat-equip-list')).filter(visible);
      const bad = [];
      const fmtr = (r) => '[' + [r.left, r.top, r.right, r.bottom].map((v) => v.toFixed(1)).join(',') + ']';
      rails.forEach((rail) => {
        const rr = rect(rail);
        const seat = rail.closest('.seat');
        const sid = seat ? (seat.dataset.seat || '?') : '?';
        if (rr.left < tr.left - tol || rr.right > tr.right + tol || rr.top < tr.top - tol || rr.bottom > tr.bottom + tol) {
          bad.push({ seat: sid, why: 'out-of-table', rail: fmtr(rr), table: fmtr(tr) });
          add('P1', '座位外挂装备栏超出牌桌', '#seats .seat[data-seat="' + sid + '"] .seat-equip-list',
            'rail=' + fmtr(rr) + ' table=' + fmtr(tr));
        }
        if (pr && intersects(rr, pr)) {
          bad.push({ seat: sid, why: 'human-panel', rail: fmtr(rr), human: fmtr(pr) });
          add('P1', '座位外挂装备栏压玩家区', '#seats .seat[data-seat="' + sid + '"] .seat-equip-list',
            'rail=' + fmtr(rr) + ' human=' + fmtr(pr));
        }
      });
      railAudit = { rails: rails.length, bad: bad.length, sample: bad.slice(0, 4) };
    }
  }
  return { issues, beadAudit, railAudit };
}

// 跑完主动退出：Chrome 关掉后偶尔有连接没断，node 会一直挂着
main().then(() => process.exit(process.exitCode || 0), e => { console.error('FATAL', e && e.stack || e); process.exit(2); });
