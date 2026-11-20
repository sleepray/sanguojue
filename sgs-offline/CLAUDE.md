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

## 验证命令
- 规则回归：node tools/audit_rules.js（无 Chrome 时 T215 SKIP）
- 页面回归：node tools/qa_e2e.js、node tools/ui_probe.js、node tools/pause_check.js
- 布局检测：node tools/layout_check.js [--viewport=997x448] [--scene=...]
- 本地服务：python3 tools/serve.py 8899
- 视口：792×323、915×412、997×448、720×619、1280×800、1376×1032、412×915（最后一个仅网页兼容）
- 发布：python3 tools/build_sw.py → bash tools/package.sh → 升版本号 → ../sgs-offline-apk/build.sh
