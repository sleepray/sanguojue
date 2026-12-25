/* 首页立绘：右侧大图的取景、随机与选择页（对局设置 → 立绘）。
   设置存 sgs.settings.v1.heroes：没有或 [] = 推荐的 13 位随机；'all' = 全部随机；id 数组 = 在选中的几位里随机。 */
(function (global) {
  'use strict';
  var D = global.SGS_DATA, UI = global.SGS_UI, doc = global.document;
  var DEFAULT = [15, 2, 9, 20, 52, 1, 12, 13, 21, 46, 441, 443, 445];
  var KINGDOMS = ['魏', '蜀', '吴', '群', '神'];
  var IMG_W = 535, IMG_H = 678; // assets/big 全部是这个尺寸
  var ALL = D.GENERALS.filter(function (g) { return D.FACE_BIG[g.id]; });
  var tab = '荐', box, art, current = 0;
  function $(id) { return doc.getElementById(id); }
  function pad(id) { return ('00' + id).slice(-3) + '.png'; }

  function setting() {
    var v = UI.readSettings().heroes;
    if (v === 'all') return v;
    return Array.isArray(v) ? v.filter(function (id) { return !!D.FACE_BIG[id]; }) : [];
  }
  function pool(v) {
    if (v === 'all') return ALL.map(function (g) { return g.id; });
    return v.length ? v : DEFAULT;
  }

  /* 取景：图片只求盖满右侧，再把脸移到「左列右边、按钮上边」的空位中央。
     .b5-menu 带 zoom，旧版 WebView 的 getBoundingClientRect 返回缩放前的数值；
     整个菜单左右居中，用 左边 + 右边 = 屏宽 反推倍数，新旧浏览器都对。 */
  function place() {
    if (!current || !box) return;
    var W = global.innerWidth, H = global.innerHeight;
    var b = box.getBoundingClientRect();
    if (!b.width || !W) return;
    var k = W / (b.left + b.right);
    var left = box.querySelector(box.classList.contains('is-picking') ? '.b5-heropage' : '.b5-left').getBoundingClientRect().right * k;
    var btnTop = box.querySelector('.b5-actions').getBoundingClientRect().top * k;
    var s = Math.max(0.58 * W / IMG_W, H / IMG_H), w = IMG_W * s, h = IMG_H * s;
    var f = D.FACE_BIG[current], fx = f[0] / 100 * w, fy = f[1] / 100 * h;
    var x = Math.max((left + W) / 2 - fx, W - w);
    var y = Math.min(0, Math.max(H - h, Math.min(H * 0.34, btnTop * 0.55) - fy));
    // 左侧渐隐：从左列中部开始，到脸之前必须已经完全显示
    var from = Math.max(0, W * 0.42 - x), to = Math.max(from + 40, Math.min(from + W * 0.26, fx - w * 0.1));
    var mask = 'linear-gradient(90deg, transparent ' + Math.round(from) + 'px, #000 ' + Math.round(to) + 'px)';
    art.style.width = w + 'px'; art.style.height = h + 'px';
    art.style.left = x + 'px'; art.style.top = y + 'px';
    art.style.webkitMaskImage = mask; art.style.maskImage = mask;
  }

  function show(id) {
    current = id;
    art.dataset.hero = id;
    UI.writeSettings({ heroLast: id });
    var src = 'assets/big/' + pad(id), img = new Image();
    img.onload = function () {
      if (current !== id) return; // 连点几位时只认最后一位
      art.style.backgroundImage = 'url(' + src + ')';
      place();
      art.classList.add('is-on');
    };
    img.src = src;
  }
  function pick() {
    // 不和上次显示的那位重复（只选了一位时除外）
    var last = UI.readSettings().heroLast, p = pool(setting());
    if (p.length > 1) p = p.filter(function (id) { return id !== last; });
    var m = /[?&]hero=(\d+)/.exec(global.location.search);
    show(m && D.FACE_BIG[m[1]] ? +m[1] : p[Math.floor(Math.random() * p.length)]);
  }

  function nameOf(id) { var g = ALL.filter(function (x) { return x.id === id; })[0]; return (D.prefixOf(g) || '') + g.name; }
  function mark() {
    var v = setting();
    doc.querySelectorAll('#seg-heroes .hero-tile').forEach(function (b) {
      var on = v !== 'all' && v.indexOf(+b.dataset.hero) >= 0;
      b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on);
    });
    doc.querySelectorAll('#hero-random .chip').forEach(function (b) {
      b.classList.toggle('is-on', b.dataset.rand === 'all' ? v === 'all' : v !== 'all' && !v.length);
    });
    doc.querySelectorAll('#hero-tabs .seg-btn').forEach(function (b) { b.classList.toggle('is-on', b.dataset.tab === tab); });
    var text = v === 'all' ? '全部 ' + ALL.length + ' 位随机'
      : !v.length ? '推荐 ' + DEFAULT.length + ' 位随机'
        : v.length === 1 ? '固定 ' + nameOf(v[0])
          : v.slice(0, 2).map(nameOf).join('、') + (v.length > 2 ? '等 ' + v.length + ' 位' : '') + '轮换';
    $('hero-summary').textContent = text;
    $('hero-done-sub').textContent = text + (v !== 'all' && v.length === 1 ? ' · 可多选' : '');
  }
  function renderTiles() {
    var grid = $('seg-heroes');
    grid.innerHTML = '';
    ALL.filter(function (g) { return tab === '荐' ? DEFAULT.indexOf(g.id) >= 0 : g.kingdom === tab; }).forEach(function (g) {
      var b = doc.createElement('button'), im = doc.createElement('img'), t = doc.createElement('span');
      var prefix = tab === '神' ? '' : D.prefixOf(g) || '';
      b.className = 'hero-tile'; b.dataset.hero = g.id;
      b.setAttribute('aria-label', prefix + g.name);
      im.src = 'assets/seat/' + pad(g.id); im.alt = ''; im.draggable = false;
      im.style.objectPosition = '50% 13%';
      t.textContent = g.name;
      b.appendChild(im); b.appendChild(t);
      if (prefix) { var p = doc.createElement('i'); p.textContent = prefix; b.appendChild(p); }
      grid.appendChild(b);
    });
    grid.scrollTop = 0;
    mark();
  }

  function open() { box.classList.add('is-picking'); renderTiles(); place(); }
  function close() {
    if (!box || !box.classList.contains('is-picking')) return false;
    box.classList.remove('is-picking');
    place();
    return true;
  }

  function init() {
    box = $('menu-box'); art = $('menu-hero');
    if (!box || !art) return;
    ['荐'].concat(KINGDOMS).forEach(function (k) {
      var b = doc.createElement('button');
      b.className = 'seg-btn'; b.dataset.tab = k; b.textContent = k === '荐' ? '推荐' : k;
      $('hero-tabs').appendChild(b);
    });
    [['default', '推荐随机'], ['all', '全部随机']].forEach(function (x) {
      var b = doc.createElement('button');
      b.className = 'chip'; b.dataset.rand = x[0]; b.textContent = x[1];
      $('hero-random').appendChild(b);
    });
    $('hero-tabs').addEventListener('click', function (e) {
      var b = e.target.closest('.seg-btn');
      if (b) { tab = b.dataset.tab; renderTiles(); }
    });
    $('hero-random').addEventListener('click', function (e) {
      var b = e.target.closest('.chip');
      if (!b) return;
      UI.writeSettings({ heroes: b.dataset.rand === 'all' ? 'all' : [] });
      mark(); pick();
    });
    $('seg-heroes').addEventListener('click', function (e) {
      var b = e.target.closest('.hero-tile');
      if (!b) return;
      var id = +b.dataset.hero, v = setting(), ids = v === 'all' ? [] : v.slice(), at = ids.indexOf(id);
      if (at >= 0) ids.splice(at, 1); else ids.push(id);
      UI.writeSettings({ heroes: ids });
      mark();
      // 选中谁立刻看到谁；取消的正是眼前这位时，换成名单里的另一位
      if (at < 0) show(id); else if (ids.length && current === id) show(ids[ids.length - 1]);
    });
    $('btn-heroes').addEventListener('click', open);
    $('btn-hero-done').addEventListener('click', close);
    $('btn-hero-back').addEventListener('click', close);
    global.addEventListener('resize', place);
    // 离开首页再回来（打完一局）换一位；从后台切回来不经过这里，画面不变
    var menu = $('screen-menu'), away = !menu.classList.contains('is-active');
    if (global.MutationObserver) {
      new MutationObserver(function () {
        var now = !menu.classList.contains('is-active');
        if (away && !now) { art.classList.remove('is-on'); pick(); }
        away = now;
      }).observe(menu, { attributes: true, attributeFilter: ['class'] });
    }
    mark(); pick();
  }
  global.SGS_HERO = { close: close };
  if (doc.readyState === 'complete') init(); else global.addEventListener('load', init);
})(window);
