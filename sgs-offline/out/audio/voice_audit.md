# 武将语音源审计（1~57 号旧武将，复核5）

> 生成：2026-11-30T19:18:18+0800 ｜ 分支：`fix/1.1.0-finish1` ｜ 审计基线 commit：`de2184a` ｜ 只读审计，不改音频/索引/UI/docs。

## 结论摘要

| 项 | 数量 |
|---|---|
| 当前技能/阵亡语音文件（1~57） | 376 |
| 与官方同技能录音一致（match） | 348 |
| 可疑（波形/时长不匹配，suspicious） | 4 |
| 无官方同技能录音（no-official） | 24 |
| 0.6s 以下或无声（单列试听） | 5 |
| 覆盖武将 | 57 / 57 |

**数据获取**：官方候选路径 383 条，成功下载 378 条，CDN 404 5 条。

**复核强度**：348 条 match 中，344 条的最佳官方候选就是自身路径，相关 ≥0.95 共 346 条；最佳候选来自其他皮肤的 4 条（14 陆逊、43 曹丕）。

**最需要人工试听的 4 条**见下方「可疑项」。

## 判定方法

- 官方候选：原版包 `assets/AppCfgData/list2.sgs` 的 `heromusic`，`f`/`g` 即官方 CDN 相对路径（如 `14luxun/1skill2_1`），按 `a`=武将 id、目录前缀=id 过滤；技能名 `d` 用 `js/data.js` 的 `SKILLS` 映射到当前技能 key。
- 比对：`ffprobe` 时长；`ffmpeg` 解码为 8k 单声道 s16le，去均值后算零延迟归一化 Pearson 相关（响度/编码归一化）；低于 0.85 时在 ±80ms 内按 5ms步长搜索最佳对齐，覆盖 MP3 编解码器延迟/首尾静音差。同一录音实测 0.96~0.99，不同 take 约 -0.1~0.3。
- 判定：相关 ≥ 0.90 且时长差 ≤ 0.20s → `match`；否则 `suspicious`；找不到任何官方同技能文件 → `no-official`。
- 抓取：官方 CDN 先 HEAD 后按需 GET，1 req/s；失败重试 ≤2 次、间隔 ≥5s；连续 3 次网络失败停 5 分钟。下载只落 `/tmp/voice_audit/`，不入库。
- **只报告波形/时长不匹配，不判断、不猜测配音演员身份。**

## 可疑项（共 4 条，按可疑度排序，最多列 20 条）

| # | 武将(id) | 技能 | 当前文件 | 当前时长 | 最佳官方候选 | 官方时长 | 相关 | 原因 |
|---|---|---|---|---|---|---|---|---|
| 1 | 袁绍(41) | 血裔 | `general_041_1skill2_1.mp3` | 3.46 | `41yuanshao/1skill2_2` | 3.33 | 0.030 | 波形相关 0.030 < 0.90 |
| 2 | 袁绍(41) | 血裔 | `general_041_1skill2_2.mp3` | 3.33 | `41yuanshao/1skill2_1` | 3.46 | 0.036 | 波形相关 0.036 < 0.90 |
| 3 | 黄月英(7) | 集智 | `general_007_2skill1_1.mp3` | 0.63 | `7huangyueying/2skill1_1` | 0.63 | 0.500 | 波形相关 0.500 < 0.90 |
| 4 | 黄月英(7) | 阵亡 | `general_007_2dead01.mp3` | 0.82 | `7huangyueying/2dead01` | 0.82 | 0.520 | 波形相关 0.520 < 0.90 |

## 复核后处理（2026-11-30）

上表 4 条对应 **2 名武将**，已由根 agent 用官方同路径录音替换；原文件的波形/时长与官方确实不一致，替换后人工 8k 单声道 Pearson 复核：

| 武将 | 技能 | 文件 | 替换来源 | 替换后相关 |
|---|---|---|---|---:|
| 41 袁绍 | 血裔 | `general_041_1skill2_1.mp3` | `41yuanshao/1skill2_1` | 0.995 |
| 41 袁绍 | 血裔 | `general_041_1skill2_2.mp3` | `41yuanshao/1skill2_2` | 0.995 |
| 7 黄月英 | 集智 | `general_007_2skill1_1.mp3` | `7huangyueying/2skill1_1` | 0.9998 |
| 7 黄月英 | 阵亡 | `general_007_2dead01.mp3` | `7huangyueying/2dead01` | 0.994 |

说明：审计脚本复跑仍显示 4 条 suspicious，是 `/tmp/voice_audit/exp` 的当前 PCM 缓存未随文件替换失效导致的**假阳性**；清缓存后仍因 `c_*` 键未刷新而保留旧值。人工用 ffmpeg 重新解码的全局相关如上，替换后的 4 个文件与官方一致。索引路径不变，无需改 `audio_index`。

## 全部 no-official（找不到官方同技能录音）

| 武将(id) | 技能 | 当前文件 | 当前时长 | 说明 |
|---|---|---|---|---|
| 马超(6) | 马术 | `general_006_skill1.mp3` | 2.11 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；实际内容最接近【铁骑】（相关 0.98） |
| 小乔(30) | 红颜 | `general_030_skill2.mp3` | 2.69 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；与官方同武将其他录音均不相似（最高 0.06） |
| 周泰(31) | 不屈 | `general_031_1skill1_1.mp3` | 3.88 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 周泰(31) | 不屈 | `general_031_1skill1_2.mp3` | 3.80 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 周泰(31) | fenji | `general_031_1skill2_1.mp3` | 2.76 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 周泰(31) | fenji | `general_031_1skill2_2.mp3` | 3.43 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 周泰(31) | 阵亡 | `general_031_1dead01.mp3` | 4.89 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 雷击 | `general_032_1skill1_1.mp3` | 3.97 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 雷击 | `general_032_1skill1_2.mp3` | 3.11 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 鬼道 | `general_032_1skill2_1.mp3` | 4.23 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 鬼道 | `general_032_1skill2_2.mp3` | 4.44 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 黄天 | `general_032_1skill3_1.mp3` | 3.87 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 黄天 | `general_032_1skill3_2.mp3` | 5.07 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 张角(32) | 阵亡 | `general_032_1dead01.mp3` | 5.07 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 于吉(33) | 蛊惑 | `general_033_1skill1_1.mp3` | 5.80 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 于吉(33) | 蛊惑 | `general_033_1skill1_2.mp3` | 6.06 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 于吉(33) | 阵亡 | `general_033_1dead01.mp3` | 6.69 | list2.sgs 无该武将 heromusic 条目，现行文件由 X5/X5b 从官方 CDN 补录 |
| 庞德(39) | 马术 | `general_039_skill1.mp3` | 2.65 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；实际内容最接近【鞬出】（相关 0.98） |
| 庞德(39) | 猛进 | `general_039_1skill2_1.mp3` | 2.65 | 同路径官方条目现为【鞬出】；list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；实际内容最接近【鞬出】（相关 0.98） |
| 庞德(39) | 猛进 | `general_039_1skill2_2.mp3` | 2.50 | 同路径官方条目现为【鞬出】；list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；实际内容最接近【鞬出】（相关 0.97） |
| 庞德(39) | 猛进 | `general_039_3skill2_1.mp3` | 1.94 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；与官方同武将其他录音均不相似（最高 0.05） |
| 庞德(39) | 猛进 | `general_039_3skill2_2.mp3` | 2.41 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；与官方同武将其他录音均不相似（最高 0.02） |
| 庞德(39) | 猛进 | `general_039_4skill2_1.mp3` | 3.00 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；与官方同武将其他录音均不相似（最高 0.04） |
| 庞德(39) | 猛进 | `general_039_4skill2_2.mp3` | 2.96 | list2 有条目但无 f/g 语音路径（官方未给该技能配语音）；与官方同武将其他录音均不相似（最高 0.02） |

## 异常短 / 无语音活动

| 武将(id) | 技能 | 当前文件 | 时长 | max_volume | 标记 |
|---|---|---|---|---|---|
| 孙权(8) | 制衡 | `general_008_2skill1_2.mp3` | 0.44 | -0.3 dB | short |
| 张辽(18) | 突袭 | `general_018_2skill1_2.mp3` | 0.53 | -0.5 dB | short |
| 郭嘉(20) | 天妒 | `general_020_2skill1_2.mp3` | 0.49 | -0.7 dB | short |
| 郭嘉(20) | 遗计 | `general_020_2skill2_2.mp3` | 0.30 | -0.5 dB | short |
| 孙尚香(25) | 枭姬 | `general_025_2skill1_1.mp3` | 0.46 | -0.5 dB | short |

## 已确认并修复（仅记录，不再改动）

- 14 陆逊 / 连营：先前 `general_014_1skill2_1.mp3` 与官方 1skill2 录音不符，已由根 agent 在 `ab98d6e` 换为官方 OL `14luxun/2skill2` 录音。本次审计对 14 连营只做复核，不回写、不再改动这组。

## 未覆盖 / 限制

- 31 周泰、32 张角、33 于吉：`list2.sgs` 的 `heromusic` 没有这三名武将的条目，现行文件是 X5/X5b 从官方 CDN `voice/skin/` 补录的，本方法无法取得“官方同技能”对照，统一记 `no-official`。
- 6/39 马术、30 红颜、39 猛进：`list2.sgs` 有条目但没有 `f`/`g` 语音路径（官方未给这些技能配语音），对应当前文件记 `no-official`；其中 39 的同路径 `1skill2_*` 在 list2 中已改名为【鞬出】。
- 仅覆盖 1~57 号旧武将的 `audio_index.generalSkills`（技能 + death）；变体/SP/神将（61/108/201~206/299 等）不在本次范围。
- 不判断演员身份与台词文本，只报波形/时长不匹配；听感确认仍需人工试听。
- 官方候选只取 list2 的 f/g 路径；CDN 上未被 list2 引用的皮肤录音不在候选内。

## 复现

```bash
cd /Users/chenlei/Documents/deepseek-harness/default-workspace/.claude/worktrees/finish1/sgs-offline
python3 -I tools/audit_voice_sources.py            # 抓取官方候选 + 分析 + 出报告
python3 -I tools/audit_voice_sources.py --no-fetch  # 复用 /tmp/voice_audit 已下载文件
```

