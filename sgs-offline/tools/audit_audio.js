#!/usr/bin/env node
/* 语音声道用例：不开浏览器，用假的 Audio 记录每句的起止时刻。用法：node tools/audit_audio.js [audio.js 路径] */
'use strict';
const fs = require('fs'), path = require('path');
const file = process.argv[2] || path.join(__dirname, '..', 'js', 'audio.js');
const log = [];
class FakeAudio {
  constructor() { this.paused = true; this.ended = false; this.volume = 1; }
  addEventListener() {}
  load() {}
  play() { this.paused = false; this.ended = false; this.rec = { src: this.src, at: Date.now(), end: 0, volume: this.volume }; log.push(this.rec); return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; this.rec.end = Date.now(); } }
}
globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, hidden: false };
globalThis.Audio = FakeAudio;
globalThis.SGS_AUDIO_INDEX = { base: 'a/', sfx: {}, bgm: {},
  cardsGender: { sha: { male: ['sha.mp3'] }, shan: { male: ['shan.mp3'] } },
  generals: { 1: { death: ['dead.mp3'] } }, generalSkills: { 1: { x: ['x.mp3'], y: ['y.mp3'], z: ['z.mp3'], w: ['w.mp3'] } } };
new Function('window', 'globalThis', fs.readFileSync(file, 'utf8'))(globalThis, globalThis);
const A = globalThis.SGS_AUDIO, wait = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const t = (id, ok, d) => { if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + id + ' :: ' + d); };
const line = () => log.filter((r) => !/sha/.test(r.src)), cards = () => log.filter((r) => /sha/.test(r.src));
const overlap = (l) => l.some((r, i) => l[i + 1] && !(r.end && r.end <= l[i + 1].at + 20));
(async () => {
  A.playGeneral(1, 'skill', 'x'); A.playGeneral(1, 'skill', 'y'); A.playCard('sha', 'male'); A.playCard('shan', 'male');
  await wait(1800);
  t('A1 两句台词依次播、不重叠', line().length === 2 && !overlap(line()) && line()[1].at - line()[0].at >= 1500, line().map((r) => r.src + '@' + (r.at - log[0].at)).join(' '));
  t('A2 两张牌都播、不重叠', cards().length === 2 && !overlap(cards()), cards().map((r) => r.src + '@' + (r.at - log[0].at)).join(' '));
  t('A3 台词期间卡牌语音压低', cards().every((r) => r.volume < 0.5), cards().map((r) => r.volume).join(' '));
  log.length = 0;
  A.playGeneral(1, 'death'); ['x', 'y', 'z', 'w'].forEach((k) => A.playGeneral(1, 'skill', k));
  await wait(7000);
  t('A4 排队过多时阵亡语音不丢', line().some((r) => /dead/.test(r.src)) && line().length <= 4, line().map((r) => r.src).join(' '));
  log.length = 0;
  A.playGeneral(1, 'skill', 'x'); A.playGeneral(1, 'skill', 'y'); A.suspend(); await wait(1900);
  t('A5 切到后台后等候的语音不再响', line().length <= 1, '播放 ' + line().length + ' 句');
  console.log('SUMMARY fail=' + bad); process.exit(bad ? 1 : 0);
})();
