/* 三国杀 · 神武将技能扩展（c 组）—— 通过 Object.assign(Game.prototype, …) 挂载 */
(function (global) {
  'use strict';
  const Game = global.SGS && global.SGS.Game;
  if (!Game) return;
  const proto = Game.prototype;
  // 具体技能在后续提交中实现
})(typeof window !== 'undefined' ? window : globalThis);
