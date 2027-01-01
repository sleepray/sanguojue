# 三国杀 · 单机版

离线单机三国杀：原生 HTML/CSS/JS Web 版本体 + Android WebView 壳。

- **当前版本：1.1.6（2027-01-01）**，分支 `main`
- 发布：<https://github.com/sleepray/sanguojue/releases/tag/v1.1.6>
- 下载：[`sgs-offline-1.1.6-v34.apk`](https://github.com/sleepray/sanguojue/releases/download/v1.1.6/sgs-offline-1.1.6-v34.apk)

## 特性

- 完全离线，无需后端；浏览器直接运行，或安装 Android APK（锁定横屏）
- 6 种模式：八人身份局 / 五人身份局 / 单挑（经典、新1V1、全武将）/ 2v2 / 3v3 / 斗地主
- 双将：身份局、单挑、2v2、3v3；身份局主公两步选将、其他角色按官方顺序混回后发候选；斗地主地主双将
- 标准 57 名武将 + 可选扩展/变体包；标准 108 张与标准 + 军争 160 张牌堆
- 战绩统计：各模式、身份、难度、武将的胜率和最近 50 局，只存本机
- 自动存档 + 3 个手动槽位、「继续游戏 / 读取存档」、旧版存档迁移
- AI 不读取未公开身份/他人手牌/牌堆顺序；有公开行为阵营推断
- 手机横屏 HUD、新首页（可选武将立绘）、座位外挂装备栏、手牌横向滑动、技能列上下滑动、暂停/后台冻结

版本变更见 [`sgs-offline/docs/1.1.6-发版说明.md`](sgs-offline/docs/1.1.6-发版说明.md)。

## 目录

- `sgs-offline/`：HTML/CSS/JS、武将/技能/卡牌数据、音频与图片素材、测试工具与文档
- `sgs-offline-apk/`：最小 Android WebView 工程，构建时从 `sgs-offline` 同步静态包到 assets
- 构建产物不提交（`sgs-offline/out`、`sgs-offline-apk/artifacts`、Gradle build/cache）

## Web 本地运行

```bash
cd sgs-offline
python3 tools/serve.py 8899
# 打开 http://127.0.0.1:8899/
```

macOS 也可以直接双击 `sgs-offline/启动游戏.command`（默认 8787）。

## Android APK

```bash
cd sgs-offline-apk
./build.sh
# 输出 sgs-offline-apk/artifacts/sgs-offline.apk
```

1.1.6 发布包：versionCode 34 / versionName 1.1.6，146,758,130 B，SHA-256 `391579f9aac76974e58f9d7c395faf4025a0f4f923cbb9ea925ff0726bb386e8`。详见 [`docs/1.1.6-发版说明.md`](sgs-offline/docs/1.1.6-发版说明.md)。

## 验证

```bash
cd sgs-offline
node tools/audit_rules.js       # 440/440，skip=0
node tools/audit_dual.js        # 88/88
node tools/qa_e2e.js            # 77/77
node tools/verify_data.js       # ALL PASS
node tools/layout_check.js      # 11 视口 P0=0、P1=2（旧版已有）
node tools/audit_fallback.js --games=300  # 2400/2400，自然兜底 0
```

## 文档

- [`sgs-offline/docs/1.1.6-发版说明.md`](sgs-offline/docs/1.1.6-发版说明.md)
- [`sgs-offline/docs/1.1.5-发版说明.md`](sgs-offline/docs/1.1.5-发版说明.md)
- [`sgs-offline/docs/1.1.3-发版说明.md`](sgs-offline/docs/1.1.3-发版说明.md)
- [`sgs-offline/docs/1.1.2-发版说明.md`](sgs-offline/docs/1.1.2-发版说明.md)
- [`sgs-offline/docs/1.1.1-发版说明.md`](sgs-offline/docs/1.1.1-发版说明.md)
- [`sgs-offline/docs/1.1.0-复核13报告.md`](sgs-offline/docs/1.1.0-复核13报告.md)
- [`sgs-offline/docs/1.1.0-复核13报告.review.json`](sgs-offline/docs/1.1.0-复核13报告.review.json)
- [`sgs-offline/docs/1.1.0-规则遗留清单.md`](sgs-offline/docs/1.1.0-规则遗留清单.md)
- [`sgs-offline/docs/1.1.0-设计决策记录.md`](sgs-offline/docs/1.1.0-设计决策记录.md)
- [`sgs-offline/docs/手机横屏布局示意v6.png`](sgs-offline/docs/手机横屏布局示意v6.png)、[`主菜单与比例示意v7.png`](sgs-offline/docs/主菜单与比例示意v7.png)

## 说明

音频、立绘、卡图来自本地原版资源包；仓库只用于源码维护，不包含构建产物。素材版权归原权利人所有，仅供个人离线学习与研究，不得商用或二次分发。
