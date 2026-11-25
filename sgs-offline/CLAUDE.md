# sgs-offline 项目说明（Claude Code 每次启动自动读取）

纯离线三国杀：原生 HTML/CSS/JS + Android WebView 壳（../sgs-offline-apk）。当前在做 1.0.7，分支 fix/1.0.7-sweep。

## 开始工作前先读
1. docs/1.0.7-设计决策记录.md：之前讨论定下的所有设计决策和原因（必读，避免推翻已定方案）
2. ../sgs-1.0.7-第四轮提示词.md：当前要执行的任务清单
3. 参照图：docs/手机横屏布局示意v6.png（牌桌布局）、docs/主菜单与比例示意v7.png（主菜单与牌桌比例，冲突时以 v7 为准）；docs/示意图_已作废/ 下的旧图不要参考
4. 历史报告：docs/1.0.7-修复报告.md、docs/1.0.7-第二轮报告.md、docs/1.0.7-第三轮报告.md

## 代码地图
- js/game.js 状态机（judge / dying / tuxi / pickCardFrom / snapshot / restore）
- js/cards.js 卡牌结算
- js/skills.js 武将技能
- js/ai.js AI 决策
- js/ui.js 渲染与弹窗（.seat-role 身份牌、身份标记菜单）
- js/main.js 菜单、存档（sgs.save.v1）、SGS_BACK()、SGS_APP_PAUSE(paused,{keepAudio})
- js/audio.js 音频挂起
- css/style.css（@media 很多且层层覆盖，改样式前先确认实际生效的规则）
- ../sgs-offline-apk/app/src/main/kotlin/io/sanguoduel/offline/MainActivity.kt 原生壳（锁定横屏 sensorLandscape）

## 不可破坏的不变量
1. AI 不透视身份：只有主公和已 revealed 的武将可见；未公开身份在任何界面都不能显示
2. 1v1 只有 1 号位首回合少摸 1 张，标记在 p.duelFirstDraw
3. 后台必须冻结：引擎逻辑 + 倒计时 + 音频全部冻结；回前台不自动解暂停
4. 手动暂停（keepAudio:true）冻结引擎逻辑和倒计时，只保留音乐；恢复后从剩余时间继续
5. 长按看武将详情，单击不出
6. 手牌再点一次取消，无 hover 上移残影
7. 暗手牌选择只显示牌背
8. 五谷结束必须清层
9. 顶部座位（含外挂装备栏）与中央出牌区、动作按钮不重叠
10. 濒死求桃逐人询问，顺序同存活座位

## 工作规则
- 先读代码再下结论，问题要给出 文件:行号；不确定标「待验证」
- 修 bug 先写复现用例（引擎层放 tools/audit_rules.js，页面层放 tools/qa_e2e.js 或 tools/ui_probe.js），确认 FAIL 再修，修完 PASS
- 只改任务清单内的问题，不顺手重构；每批 ≤5 个问题单独 commit
- 牌发生移动（手牌、装备离开）必须走 afterLoseCards / afterCardGain 钩子；判定区移牌不触发连营/枭姬；置入装备区不算「获得牌」
- 截图前必须等动画结束（waitForIdle），文件名与画面内容一致
- 扩大点击热区只能用透明伪元素，不能放大带背景 / 阴影 / backdrop-filter 的元素本身；座位内角标禁止 backdrop-filter / filter
- 所有显示卡名的地方都走卡名归一化函数，页面中不得出现拼音卡名
- 新增手机 / 平板专属样式时，避免用 `#screen-game .xxx` 这类高优先级选择器整体重写 transform 等属性，否则会覆盖 `.is-selected` 等状态样式；改完要验证选中、悬停、禁用等状态
- 各 .screen 容器的 display 只能由 .is-active 控制，不要在 #screen-xxx 上直接写 display
- 界面上显示的名称不能用内部 id 兜底（查不到技能就查卡牌，都查不到返回空并告警）
- 全屏浮层（判定/五谷等）位置用同一套实测约束（顶排座位含外挂栏下沿、玩家区上沿），不在各视口分别写 top 百分比；空间不足整体缩放
- 手牌选中上抬的容器预留空间要计入 scale 扩张（transform-origin 在底部时约 +3% 牌高）；上抬后伸出手牌区的部分不能压到桌面右下角的操作按钮，按钮下沿与手牌区上沿至少留「上抬高度 + 4px」；手机横屏按钮可见高 32px、热区用透明伪元素向上扩到 44px，不足部分按钮组上移，与右侧座位冲突时改为手牌区右侧给按钮留空位，不压缩桌面和玩家区
- 截图用 JPEG q70、deviceScaleFactor 1，只放 out/ui/latest；out/ 不提交
- 游戏内文本（技能/卡牌描述、提示、战报）不得包含考据批注（〔〕、「原文如此」、出处等）；官方原文有错别字时按官方规则集用字改正，考据内容只写在 docs/
- 「使用牌 / 打出牌 / 指定目标后 / 成为目标后 / 失去牌 / 获得牌」等触发点必须挂在统一入口上，技能只挂一次；新增任何出牌或移牌路径都必须经过统一入口，并在时机×路径矩阵用例里补一行
- 改任何技能/卡牌规则前，先查官方原文并在报告和 docs/原版差异审计.md 里写明出处链接；用户实测反馈与官方原文冲突时，先在报告里提出，不要直接按反馈改（激昂曾因此被改反）
- 技能描述里的「可以」必须有发动/不发动的入口；只有纯收益技能可以简化为自动发动，且必须列在设计决策记录的「自动发动清单」里
- 截图「空闲」的标准：没有阶段大字（准备/摸牌/弃牌/结束阶段）、没有飞行中的牌、没有瞄准线、没有「+N 牌 / -N 牌」浮字、没有 toast；截图函数先断言这些元素都不存在再拍，不满足就继续等待，超时记 FAIL
- 测试场景用真正拥有该技能的武将（武圣用关羽、奇袭用甘宁、双雄用颜良文丑），不要给武将改名或注入别人的技能来凑场景；截图里的武将名、称号、势力必须与技能一致
- 界面上不得出现任何内部文字：拼音卡名、技能 id、花色英文（spade/heart/club/diamond）、undefined/null/NaN；检测脚本要覆盖这几类
- 结果为 SKIP 的用例不能作为任何修复的验证证据；核心流程用例要通过注入状态保证每次都能跑到，不依赖随机局面
- 改界面优先在现有组件和样式上改（现有弹窗外框 .modal / modalFrame、牌背 .hidden-card、区域项 .zone-item 等），不要另起一套新组件或新样式；确需新增元素时沿用现有颜色、字体、圆角和间距变量
- 「你的牌 / 其一张牌」只含手牌和装备区；「区域里的牌」才含判定区。判断「有没有牌」与实际可取的区域必须一致，不要用含判定区的 allCardsOf 去判断只取手牌/装备的技能
- 引擎允许的操作，界面必须有对应入口（例如装备区的牌可被转化或用于响应时，玩家要能点装备格发起）；AI 能做而玩家做不到视为 P1
- 说明浮层只在点 ⓘ 或长按时出现；发动技能、选牌、选目标时不自动弹出，进入选择状态时关闭已打开的浮层
- 操作倒计时只显示一处：主操作按钮内；没有主按钮时才退到手牌区角标
- 牌数可能很多的区域（手牌、取牌弹窗、弃牌选择）要按 5/20/34 张验证可点击性，每张至少露出 24px × --ui-scale

- 取牌这类「从目标处取一张」的交互要一次成型：引擎回答支持 `{zone:'hand',index}`，界面用一个弹窗同时给牌背与牌面，避免「先选手牌区、再选第几张」两段式
- 牌数多的区域按可用宽度分档（平铺 → 单行叠放 → 两行叠放 → 横向滚动），不写死张数；平板手牌溢出一律横向滚动，不能用 visibility:hidden 丢弃溢出牌
- 手牌上抬与桌面右下角按钮的间距写成「按钮下沿 → 手牌区上沿 ≥ 上抬高度 + 4px」；按钮可见高 32px、热区向上 12px 凑 44px；与右侧外挂栏冲突时切「兜底留空位」并把热区改为向下扩
- 布局检测为「预留空间」开豁免时，豁免量写成表达式（如 15×scale + 4 + 16），不要写死像素

- 截图前先断言「空闲」：阶段大字、飞行中的牌、瞬发瞄准线、「+N 牌」浮字、toast 都不存在；截图函数同时校验 .screen 与场景一致（menu/select/game）；选目标请求态允许静态目标指示，但要在证据里单独记录
- 测试场景用真正拥有该技能的武将（从 SGS_DATA.GENERALS 整体替换 general + skills + id），不要改名或只注入技能；引擎单测可注入，但不得用于界面截图
- 界面上不得出现内部文字：花色英文 spade/heart/club/diamond、undefined/null/NaN、技能内部 id；统一走 suitCnOf() / rankCn() / D.sourceName()
- SKIP 的用例不能作为验证证据；核心流程用例注入确定局面保证每次跑到，不得改成永远 PASS 的空断言
- 造测试用牌必须用 game.makeCard()，不要手写 {name,suit,rank,id}（缺 type/color/range 会让 attackRange=NaN、转化动作=0，表现为「这张牌现在不能使用」）

- 页面重载/读档后的首帧必须跳过历史 `recent` 事件，避免铁索/瞄准等一次性特效重播；一次性特效图层 z-index 要低于座位与 HUD
- 截图空闲断言必须覆盖 `.aim-layer path`、`.wugu-tray.is-on/.is-picking`；只查 flow-card/toast 不算通过
- 平板上取牌弹窗按 `--ui-scale` 放大牌背，宽屏下侧栏与牌面同一行，不得把装备牌挤到第二行
- 阵亡时若已满足游戏结束条件，死亡技能不得再发动（官方 FAQ）；kill 内先判胜负再走 onDeath
- 官方各服技能有版本差异（神关羽武神/武魂 I 版与 II 版、断粮移动版/经典服等），改代码前先确认采用版本并写入 docs/原版差异审计.md

## 验证命令
- 规则回归：node tools/audit_rules.js（无 Chrome 时 T215 SKIP）
- 页面回归：node tools/qa_e2e.js、node tools/ui_probe.js、node tools/pause_check.js
- 布局检测：node tools/layout_check.js [--viewport=997x448] [--scene=...]
- 本地服务：python3 tools/serve.py 8899
- 视口：792×323、915×412、997×448、720×619、1280×800、1376×1032、412×915（最后一个仅网页兼容）
- 发布：python3 tools/build_sw.py → bash tools/package.sh → 升版本号 → ../sgs-offline-apk/build.sh

## 收尾2（1.0.9）新增规则

- 技能只通过统一入口订阅（`Game.registerHook`：`cardUsed` / `cardPlayed` / `cardTargeted`），禁止在 `useVirtualCard`、`isNullified`、`commitResponse`、`askForShan`、青龙/借刀等路径里内联调用技能。
- 失去/获得牌的钩子必须传清区域：`afterLoseCards(p, cards, fromHand, fromJudge, fromEquip)`；混合批次按手牌/装备分组传，不能用「牌型是装备」代替区域。
- 新增或修改出牌路径，必须同时补 `tools/audit_timing.js` 一行真实入口用例（禁止直接调技能函数），并在 `docs/触发时机矩阵.md` 记状态。
- 神将规则以 `docs/神将现行原文-收尾2.md` 的 BWIKI 当前正文为准；琴音只在弃牌阶段结束、狂风/大雾持续到神诸葛亮下回合开始、无谋二选一且无懈触发。
- 1v1 牌堆以原版客户端 `GameRule[98].PlayCardBan` 为权威；断粮是用户指定的移动版例外；博图明确不收录。
- 神将/化身等有「版本差异」的技能，改代码前先抓当前正文并在文档写「出处链接 + 抓取日 + 差异」，不得凭记忆。
- 统一入口除出牌事件外，还提供 `judge` / `dying` / `damageDealt` / `damaged` / `phaseStart` / `phaseEnd`；新增判定、濒死、伤害、阶段触发逻辑时优先订阅事件，不再复制路径调用。
- 技能规则改动必须同步 `js/skilldesc.js` 详情文本，并在 `tools/verify_data.js` 增加关键句校验；只改引擎不改说明视为未完成。
- 模拟器用完必须在同一轮关闭：`adb -s emulator-5554 emu kill`，等待后复查 `adb devices` 为空、`pgrep -fl qemu-system` 无进程；不得把模拟器残留到下一轮。
- 双将（1.1.0）：身份局体力=两将之和−3（主公+1）；单挑/2v2/3v3 固定 4（双方≤3 为 3）；斗地主地主固定 4；势力和性别取主将；副将主公技不生效；同名技能保留主将版本。
- 双将禁表放 `js/data.js` 的 `DUAL_BAN` / `DUAL_GOD_FORBIDDEN`，不要散落代码；神将只能做副将（仅身份局，子开关默认关），神曹操单禁。
- 双将存档必须保留 `secondGeneral` 与 `dual/dualGod`；新增双将界面沿用现有 `.gcard` / `.sel-foot` / `.seat` 组件，不新建组件或样式文件。

## 收尾1（1.1.0）新增规则

- 全场同一人物只能出现一次：标准 / 界 / SP / 谋 / 神按人物名合并（「神·关羽」=「关羽」）；候选列表按人物去重，任一玩家选定后从其余候选剔除并补位，单将模式同样适用；同人物第二张必须置灰并可拦截点击。
- 选将底栏必须单行：`返回 | 已选（弹性） | 体力预览 | 操作组` 四列，不换行、不挤压候选区；`.btn` 的 `display:inline-flex` 会覆盖 `[hidden]`，隐藏按钮要显式 `display:none`；放不下时缩短文案（「已选：刘备（主） / 关羽（副）」「体力预览 5」），完整公式放 `title`。
- APK 截图保存前必须断言：场景 + 关键 DOM 内容（详情弹层 / 选将卡 / 主菜单继续按钮）；重启后等原生 splash 淡出；`adb input` 坐标乘 `devicePixelRatio`；优先 CDP `Page.captureScreenshot`（与 DOM 同源），并用 PNG 尺寸下限兜底空帧。
- 显示名不得重复前缀（曾出现「SP·SP赵云」）；禁表匹配要兼容显示名的「·」（`界华雄` ↔ `界·华雄`），别让用例因显示名变化而空过。
