/* 战绩：每打完一局记一条，首页「战绩」查看。
   存 sgs.record.v1 = { v: 1, games: [...] }，只存在本机，最多留最近 2000 局。
   自动演示不记；投降、中途退出算负；同一局读档重打只留最后一次结果（按开局种子认）。 */
(function (global) {
  'use strict';
  var D = global.SGS_DATA, doc = global.document;
  var KEY = 'sgs.record.v1', MAX = 2000, RECENT = 50;
  var MODES = [['5p', '五人身份局', '五人'], ['8p', '八人身份局', '八人'], ['ddz', '斗地主', '斗地主'], ['1v1', '单挑', '单挑'], ['2v2', '2v2', '2v2'], ['3v3', '3v3', '3v3']];
  var ROLES = [['lord', '主公'], ['loyalist', '忠臣'], ['rebel', '反贼'], ['renegade', '内奸'], ['landlord', '地主'], ['farmer', '农民']];
  var LEVELS = [['easy', '简单'], ['normal', '普通'], ['hard', '困难']];
  var VIEWS = [['sum', '分类'], ['gen', '武将'], ['last', '最近']];
  var panel = null, view = 'sum', mode = '', armed = 0;

  function label(list, id) { var x = list.filter(function (r) { return r[0] === id; })[0]; return x ? x[1] : ''; }
  function general(id) { return D.GENERALS.concat(D.EXTRA_GENERALS || [], D.GOD_GENERALS || [], D.NEW_DUEL_GENERALS || []).filter(function (g) { return g.id === id; })[0]; }
  function nameOf(id) { var g = general(id); return g ? D.generalLabel(g) : '未知武将'; }

  /* 某个座位的胜负：1 胜、0 负、-1 平局。结算页和战绩共用这一处 */
  function outcome(g, seat) {
    var p = g.players[seat];
    if (g.mode === '1v1') {
      var alive = g.players.filter(function (x) { return x.alive; });
      // 投降时双方都还活着，看引擎给的胜方
      if (alive.length > 1) return g.winner == null || !p ? -1 : +(p.role === g.winner);
      return alive.length ? +(alive[0].seat === seat) : 0;
    }
    if (g.winner == null || !p) return -1;
    return +((p.role === 'loyalist' ? 'lord' : p.role) === g.winner);
  }

  /* 单挑和组队局的 role 只是座位标记，不算身份 */
  function roleOf(r) { return r.m === '5p' || r.m === '8p' || r.m === 'ddz' ? r.r : ''; }

  function read() {
    try {
      var v = JSON.parse(global.localStorage.getItem(KEY));
      return v && Array.isArray(v.games) ? v.games.filter(function (x) { return x && label(MODES, x.m) && (x.w === 1 || x.w === 0 || x.w === -1); }) : [];
    } catch (e) { return []; }
  }

  /* 对局结束时调用；同一个 game 只记一次 */
  function add(g, level) {
    var p = g.players[g.humanSeat];
    if (g.recorded != null || !g.over || !p || !p.general) return;
    var row = {
      id: g.seed, t: Date.now(), m: g.mode, a: level, r: p.role, g: p.general.id, w: outcome(g, p.seat),
      n: g.turnCount || 0, d: (g.stats && g.stats.damage && g.stats.damage[p.seat]) || 0,
    };
    if (p.secondGeneral) row.s = p.secondGeneral.id;
    var games = read().filter(function (x) { return !(x.id === row.id && x.m === row.m && x.g === row.g); });
    games.push(row);
    try {
      global.localStorage.setItem(KEY, JSON.stringify({ v: 1, games: games.slice(-MAX) }));
      g.recorded = true;
    } catch (e) { g.recorded = false; }
  }

  function tally(games) {
    var t = { n: games.length, win: 0, lose: 0, draw: 0, dmg: 0 };
    games.forEach(function (x) { t[x.w === 1 ? 'win' : x.w === 0 ? 'lose' : 'draw'] += 1; t.dmg += x.d || 0; });
    t.rate = t.n ? Math.round(t.win / t.n * 100) : 0;
    return t;
  }
  function wl(t) { return t.win + ' 胜 ' + t.lose + ' 负' + (t.draw ? ' ' + t.draw + ' 平' : ''); }

  /* 结算页的一行；演示局为空 */
  function line(g) {
    if (g.recorded == null) return '';
    if (!g.recorded) return '存储空间不足，本局没有计入战绩';
    var t = tally(read().filter(function (x) { return x.m === g.mode; }));
    return label(MODES, g.mode) + '战绩：' + wl(t) + ' · 胜率 ' + t.rate + '%';
  }

  function rowHTML(name, games, img) {
    var t = tally(games);
    return '<div class="rec-row">' + (img || '') + '<b>' + name + '</b><span class="rec-wl">' + wl(t) + '</span>' +
      '<i class="rec-bar"><i style="width:' + t.rate + '%"></i></i><em>' + t.rate + '%</em></div>';
  }
  function groupHTML(title, list, games, key) {
    var rows = list.map(function (x) {
      var part = games.filter(function (r) { return key(r) === x[0]; });
      return part.length ? rowHTML(x[1], part) : '';
    }).join('');
    return rows ? '<section class="rec-group"><h4>' + title + '</h4>' + rows + '</section>' : '';
  }
  function thumb(id) { return '<img src="assets/seat/' + String(id).padStart(3, '0') + '.png" alt="" draggable="false">'; }
  function bodyHTML(games) {
    if (!games.length) return '<p class="rec-empty">还没有战绩，打完一局就会记在这里</p>';
    if (view === 'sum') {
      return '<div class="rec-groups">' + (mode ? '' : groupHTML('模式', MODES, games, function (r) { return r.m; })) +
        groupHTML('身份', ROLES, games, roleOf) +
        groupHTML('AI 难度', LEVELS, games, function (r) { return r.a; }) +
        (games.some(function (r) { return r.m !== 'ddz'; }) ? groupHTML('选将', [['one', '单将'], ['two', '双将']], games.filter(function (r) { return r.m !== 'ddz'; }), function (r) { return r.s ? 'two' : 'one'; }) : '') + '</div>';
    }
    if (view === 'gen') {
      // 双将局两名武将各算一局
      var by = {};
      games.forEach(function (r) { [r.g, r.s].forEach(function (id) { if (id) (by[id] = by[id] || []).push(r); }); });
      return '<div class="rec-groups">' + Object.keys(by).sort(function (a, b) {
        return by[b].length - by[a].length || tally(by[b]).win - tally(by[a]).win || a - b;
      }).map(function (id) { return rowHTML(nameOf(+id), by[id], thumb(+id)); }).join('') + '</div>';
    }
    return games.slice(-RECENT).reverse().map(function (r) {
      var d = new Date(r.t), two = function (n) { return ('0' + n).slice(-2); };
      return '<div class="rec-row rec-game' + (r.w === 1 ? ' is-win' : '') + '"><strong>' + (r.w === 1 ? '胜' : r.w === 0 ? '负' : '平') + '</strong>' +
        thumb(r.g) + '<b>' + nameOf(r.g) + (r.s ? ' / ' + nameOf(r.s) : '') + '</b>' +
        '<span class="rec-wl">' + [label(MODES, r.m), label(ROLES, roleOf(r)), label(LEVELS, r.a), r.n + ' 回合', r.d + ' 伤害'].filter(Boolean).join(' · ') + '</span>' +
        '<em>' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + '</em></div>';
    }).join('');
  }

  function tabs(list, now, attr) {
    return list.map(function (x) { return '<button type="button" class="rec-tab' + (x[0] === now ? ' is-on' : '') + '" aria-pressed="' + (x[0] === now) + '" data-' + attr + '="' + x[0] + '">' + x[x.length - 1] + '</button>'; }).join('');
  }
  function render(keep) {
    var all = read(), games = all.filter(function (r) { return !mode || r.m === mode; }), t = tally(games);
    var run = 0, best = 0;
    games.forEach(function (r) { run = r.w === 1 ? run + 1 : 0; best = Math.max(best, run); });
    var q = function (s) { return panel.querySelector(s); };
    q('.rec-views').innerHTML = tabs(VIEWS, view, 'view');
    q('.rec-modes').innerHTML = tabs([['', '全部']].concat(MODES), mode, 'mode');
    q('.rec-total').innerHTML = [['对局', t.n], ['胜率', t.n ? t.rate + '%' : '—'], ['胜负', wl(t)], ['最长连胜', best], ['场均伤害', t.n ? (t.dmg / t.n).toFixed(1) : '—']]
      .map(function (x) { return '<span>' + x[0] + ' <b>' + x[1] + '</b></span>'; }).join('') +
      (all.length ? '<button type="button" class="rec-clear">' + (armed ? '确认清空全部' : '清空') + '</button>' : '');
    q('.rec-body').innerHTML = bodyHTML(games);
    if (!keep) q('.rec-body').scrollTop = 0;
  }
  function disarm() { clearTimeout(armed); armed = 0; }

  function open() {
    if (!panel) {
      panel = doc.createElement('div');
      panel.id = 'record-panel'; panel.className = 'saves-panel';
      panel.innerHTML = '<div class="saves-mask"></div><div class="saves-dialog rec-dialog" role="dialog" aria-modal="true" aria-labelledby="rec-title">' +
        '<div class="saves-head"><h3 id="rec-title">战绩</h3><div class="rec-tabs rec-views" role="group" aria-label="查看方式"></div>' +
        '<button class="saves-x" type="button" aria-label="关闭">×</button></div>' +
        '<div class="rec-tabs rec-modes" role="group" aria-label="模式"></div><div class="rec-total"></div><div class="rec-body"></div></div>';
      doc.body.appendChild(panel);
      panel.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (e.target.classList.contains('saves-mask') || b && b.classList.contains('saves-x')) { close(); return; }
        if (!b) return;
        if (b.classList.contains('rec-clear')) {
          // 清空要点两次，4 秒内没有第二次就复原
          if (armed) { disarm(); try { global.localStorage.removeItem(KEY); } catch (err) { /* ignore */ } } else armed = setTimeout(function () { armed = 0; render(true); }, 4000);
          render(true);
          return;
        }
        disarm();
        if (b.dataset.view) view = b.dataset.view;
        if (b.dataset.mode != null) mode = b.dataset.mode;
        render();
      });
    }
    view = 'sum'; mode = ''; disarm();
    render();
    panel.classList.add('is-open');
  }
  function close() {
    if (!panel || !panel.classList.contains('is-open')) return false;
    disarm();
    panel.classList.remove('is-open');
    return true;
  }

  global.SGS_RECORD = { add: add, line: line, outcome: outcome, read: read, open: open, close: close };
})(window);
