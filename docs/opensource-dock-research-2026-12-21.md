# 开源 Dock / 桌面增强项目调研与 DesktopVault 功能建议（2026-12-21）

> 性质：调研与产品建议，本轮源码保持原样，没有实现承诺。
> 基线：`README.md`（v2.2.1，12-21 12:22 版）+ `native/` 源码 + `docs/sprint1-2026-12-20.md`、`docs/sprint2-3-2026-12-20.md`、`docs/final-audit-2026-12-21.md`。
> 调研方式：公开仓库 README / 官方文档原文 + 公开检索摘要，访问日期 2026-12-21。各项目许可证不同，这里只借鉴产品功能与交互设计；将来若复用代码或主题资源，需逐个仓库核对 LICENSE。

## 0. 先给结论

**DesktopVault 的功能广度已经超过多数开源 Dock。** 再往上堆“再加一个系统入口”边际收益很低；真正还能拉开差距的是三件事：**可玩的外观（主题与 Dock 小部件）、可生长的插件生态、名副其实的“整理”能力（规则 + 预览 + 撤销）**。

如果只选五件最值得加的功能：

| 顺序 | 功能 | 为什么值得做 | 体量 |
|---|---|---|---|
| 1 | **主题引擎 2.0 + 设置页「外观」分区** | 现在只有浅水蓝 + 4 个硬编码强调色；主题是最容易被用户感知、也最容易被社区传播的个性化能力 | S |
| 2 | **插件 2.0 + 动作注册表** | 现有“插件商店”只开关 3 个内置项，本地脚本插件是“跑脚本→stdout 复制到剪贴板”；升级成“返回结果列表 + 动作 + 设置 + 管理页”才能形成生态 | M |
| 3 | **整理方案：规则整理 + 批量重命名（预览/撤销）** | 项目叫“桌面整理大师”，但当前仓库是浏览/分类视图，真正移动、重命名、归档文件仍要回到资源管理器；这是最贴合品牌、竞品也少的功能 | M+ |
| 4 | **Dock 小部件（Docklets）v1** | 顶栏模块基本固定、顺序不可调；RocketDock / TrafficMonitor / Seelen 等证明“可自定义的小部件”是 Dock 类产品的个性化主线 | M |
| 5 | **Dock 预览与窗口切换增强** | 已有实时预览、中键关闭、预览卡最小化/最大化/关闭按钮（源码 `native/main.cpp:1061-1063`）与窗口总览；再补退出应用、悬停直接滚轮轮播、文件夹弹层、可搜索切换器、过滤/排序即可对齐 DockDoor 的成熟体验 | S–M |

## 1. 基线：现在已有什么、短板在哪

### 1.1 已落地（避免重复建议）

- **Dock**：固定/排序、拖入文件、窗口合并、实时预览、角标、任务进度、悬停放大、自动隐藏/智能隐藏、多屏独立、任务栏互斥/恢复。
- **顶栏与控制中心**：资源胶囊（CPU/内存/磁盘/网络 32 槽历史）、媒体与按应用音量、亮度、Wi-Fi/蓝牙、通知、日历/世界时钟、原生托盘。
- **仓库 / 启动台 / 统一搜索**：分类、收藏、最近、自定义分组、文件夹堆栈、拼音与模糊匹配、Jump List、计算器、单位换算、开发小工具、系统命令、书签、Everything CLI 回退内置文件名索引、F1 预览、Alt+G 对话框跳转。
- **剪贴板**：文本/图片/文件列表、固定、搜索、密码管理器来源排除（`clipboardSkipPasswordManagers` + `clipboardExcludedApps`）。
- **12-20 之后已补齐的 Sprint 2/3 项**（见 `docs/sprint2-3-2026-12-20.md`、`native/extensions_ui.inc`、`native/shelf.inc`）：
  - Profile / 主题包：整套设置快照的保存、导入、导出、应用、删除（`data/profiles/profile-*.json`）；
  - 诊断报告：状态摘要 + 日志尾部写入文件并复制；
  - 主搜索热键 4 个预设循环切换、角落动作 8 项循环、顶栏模块若干显示开关；
  - 文件架 Shelf：路径引用、最多 24 项、接收拖入、打开/定位/复制路径（拖出到其它应用尚未实现）；
  - 本地脚本插件与文本片段：`data/plugins/*.json` + `data/snippets.json`，默认生成 `upper` 示例。

### 1.2 三个真实短板

1. **个性化停在“预设色点”，没有主题层。** `native/main.cpp:819-839` 的设置面板里，外观只有图标大小 5 档、4 个写死的浅水蓝色点、托盘方式；`dockTint`、`panelOpacity` 等键存在于 settings，却没有对应的可视化调节入口；窗口预览延迟只能在 Dock 右键菜单的 3 个档位里选（`main.cpp:934`）。旧设置里的 `themeMode` 在当前 native 源码里检索不到读取逻辑，是遗留键。Profile 是“整套配置备份”，不是带作者/版本/预览图的轻量主题包，也没有切换后即时预览。
2. **插件生态只有雏形。** 搜索 `插件商店 / pm` 时，`native/launcher_modules.inc` 的 `smartPluginTable()` 只列出 `web-search`、`unit-convert`、`dev-tools` 三个内置开关。`native/local_extensions.inc` 支持 `data/plugins/*.json` 的 powershell/pwsh/cmd/exe：脚本把 query 作为位置参数追加，执行结束把 stdout 复制到剪贴板并弹一行提示；5 秒超时、输出 ≤12000 字符。它没有结果列表协议、动作、上下文菜单、设置表单、启用/停用 UI、错误详情、版本与兼容声明。示例 `upper` 甚至不出现在“插件商店”里。
3. **“整理”仍偏展示。** 仓库负责索引与打开，实际归档、批量重命名、重复清理这些用户看到“桌面整理大师”四个字会期待的动作还没有对应功能。文件架解决了“先放一放”，但“按规则归位”还没有。

> 与 `docs/roadmap-2026-12-20.md` 的关系：那份路线里的 Shelf、Profile、诊断、本地脚本插件、筛选语法等，部分已在 Sprint 2/3 落地；经复核，预览卡的最小化/最大化/关闭按钮也已在源码中（`native/main.cpp:1061-1063`），只是 README 没有写明。本文以已落地后的代码为起点，重点补“主题 / 插件生态 / 整理规则”这些还没动的方向。

## 2. 开源项目对标

### 2.1 总表

| 项目 | 定位 | 最值得拿的能力 | 对 DesktopVault 的落点 |
|---|---|---|---|
| [Seelen UI](https://github.com/eythaann/Seelen-UI) | Windows 开源桌面环境替代 | CSS/JSON 主题引擎与社区主题、壁纸动态强调色、桌面小部件与插件 widget、可搜索设置、70+ 语言 | 主题变量化、壁纸取色、Docklets、设置搜索与分类 |
| [Cairo Desktop](https://github.com/cairoshell/cairoshell) | Windows 开源壳 | 顶部菜单栏、Programs 菜单、可浏览桌面与堆栈、Dock 式任务栏与窗口分组 | 我们已有同构能力；补“文件夹 Dock 弹层”、浏览历史；整套壳替换路线不跟 |
| [DockDoor](https://github.com/ejbills/DockDoor) | macOS 开源窗口预览/切换器 | 预览卡完整窗口按钮、可输入搜索的全窗口 Alt+Tab、多快捷键+过滤模式、文件夹悬停弹层、按屏幕位置排序、CLI/脚本控制 | 预览操作完整化、可搜索切换器、Dock 文件夹弹层、自动化命令入口 |
| [Flow Launcher](https://github.com/Flow-Launcher/Flow.Launcher) | Windows 开源启动器 | 成熟的插件模型：结果列表、上下文动作、插件设置进宿主 UI、回调 API、JSON-RPC 子进程协议、模板与商店 | 插件 2.0 协议、插件管理页、模板、动作注册表 |
| [PowerToys](https://github.com/microsoft/PowerToys) | 微软开源 Windows 工具箱 | Peek 文件预览、PowerRename 批量重命名、FancyZones 布局、Always on Top、Text Extractor OCR、Command Palette | Space 快速预览、批量重命名、布局预设、剪贴板图片 OCR 插件 |
| [EverythingToolbar](https://github.com/srwi/EverythingToolbar) | 开源 Everything 任务栏集成 | 自定义搜索过滤器、搜索开关（大小写/整词/路径/正则）、正则驱动的自定义文件动作 | 搜索语法与保存筛选、文件结果自定义动作（打开/复制/终端/整理） |
| [QuickLook](https://github.com/QL-Win/QuickLook) | 开源空格预览 | 空格弹出预览、多格式支持、扩展生态 | 仓库/搜索/堆栈里的 Space 预览浮层 |
| [TrafficMonitor](https://github.com/zhongyang219/TrafficMonitor) | 开源任务栏/悬浮窗监控（C++） | 任务栏自定义显示项、皮肤、网卡选择、历史流量统计、硬件监控、插件系统 | 顶栏资源模块可自定义项与排序、历史统计；温度/GPU 以降级插件方式接入 |
| [GlazeWM](https://github.com/glzr-io/glazewm) | 开源 Windows 平铺窗口管理器 | YAML 配置、每窗口规则、多显示器、命名工作区、binding modes | 只借鉴“按应用/标题的窗口规则”与模式化键位；完整平铺不跟 |
| [Kando](https://github.com/kando-menu/kando) | 开源跨平台饼菜单 | 环绕鼠标的径向菜单、嵌套子菜单、手势、主题、动作/宏 | 动作注册表成熟后的可选“径向快捷菜单” |
| [Latte Dock](https://github.com/KDE/latte-dock) / [Cairo-Dock](https://github.com/Cairo-Dock/cairo-dock-core) | Linux 老牌 Dock | 布局（layouts）、Applet/Docklet、主题皮肤、点击动作与手势可配置 | Docklets、主题皮肤、交互绑定表、多布局 |

### 2.2 分项目笔记

**Seelen UI** — README 明确列出：CSS/JSON 主题引擎，社区主题覆盖颜色、字体、边框、动画；动态强调色通过分析壁纸实时派生并在整个外壳同步；桌面小部件包含时钟、系统监控、媒体控制、天气以及任意自定义 widget，跟随主题并位于壁纸层；统一的可搜索设置带实时预览；70+ 语言。
可借：① 主题以独立 token 文件存在，不混进 Profile；② “从壁纸取色”的内置主题生成器（我们做成一次点击计算，不常驻分析）；③ Dock 内嵌小部件（先内置、后插件）；④ 设置页加搜索/分类。不借：CSS/WebView 渲染与整套平铺 WM，和现有原生 Direct2D 路线冲突。

**Cairo Desktop** — 公开介绍与第三方解析（[WindowsForum 介绍](https://windowsforum.com/news/replacing-windows-shell-with-cairo-desktop-pros-risks-and-how-to.403547/)、[DeepWiki 文件系统章节](https://deepwiki.com/cairoshell/cairoshell/7-file-system-integration)）显示其核心是顶部菜单栏、Programs 菜单、可浏览并可前进/后退的桌面、Dock 式任务栏、窗口分组与 Stacks（文件夹堆栈）。这些交互与 DesktopVault 现有顶栏、启动台、仓库堆栈高度同构。
可借：① Dock 里文件夹图标的悬停弹层（进一步可借 DockDoor 的 Folder PopHover）；② 仓库/堆栈的“最近位置历史”（Alt+←/→）。不借：替换系统 Explorer 壳。

**DockDoor** — README：悬停 Dock 应用看全部窗口（含其它桌面、显示器、最小化、隐藏窗口），每张预览有 close / minimize / full screen / quit 按钮，中键关闭不切换；全窗口 Alt+Tab 切换器，按住切、释放选中，可直接输入搜索并改快捷键；Command-Tab 时在系统切换器上方显示当前应用的窗口缩略图；悬停文件夹弹出内容并可排序打开；播放音频的应用悬停显示播放器而非缩略图；紧凑列表 vs 大预览；手势（预览双指滑动最小化/最大化，滚动 Dock 图标显隐应用，摇动预览最小化其它）；快速退出；AppleScript 与 CLI 可控制预览、切换器和窗口；外观可选玻璃/磨砂/透明并调预览尺寸、间距、圆角、按钮位置。公开 Release 记录还提到：Window Actions 子菜单（minimize/close/quit/半屏/四分之一屏放置）、多套切换器快捷键各自带过滤模式（仅当前应用/仅当前空间）、按屏幕位置排序预览、悬停激活后保持预览打开。
可借：预览卡的退出应用按钮与批量窗口动作（最小化/最大化/关闭按钮我们已有）；悬停图标直接滚轮轮播、文件夹弹层；可搜索的切换器与“仅当前应用/当前屏/当前虚拟桌面”过滤；多快捷键；延迟/排序/尺寸主题化；**CLI/脚本控制**（对应第 4 节的“动作注册表 + CLI”）。我们已有 80%，增量是操作完整度与可发现性。

**Flow Launcher** — 官方[插件开发文档](https://raw.githubusercontent.com/Flow-Launcher/docs/main/plugin-dev.md)：插件是“接收查询、返回结果列表的程序”，每条结果有 Title / SubTitle / IcoPath / Score / `JsonRPCAction`；插件还可提供上下文菜单动作、保存设置并显示在 Flow 设置 UI、回调宿主 API（写剪贴板、开 URL、通知），以及初始化/清理逻辑；非 .NET 插件通过 JSON-RPC 子进程通信（宿主发 JSON、插件向 stdout 写 JSON）；`plugin.json` 声明 ID、ActionKeyword、Name、Description、Author、Version、Language、Website、IcoPath、ExecuteFileName。官方另有 dotnet 模板与插件商店。
可借：结果对象模型、上下文动作、插件设置自动进宿主设置、生命周期、manifest 完整字段、模板与商店。我们保持进程外脚本/EXE，不内嵌 .NET 运行时；协议从 JSON-RPC 简化成“stdin 请求 JSON → stdout 响应 JSON”即可。

**PowerToys** — 微软文档列出的实用工具包括 FancyZones、Peek（不打开应用预览文件内容）、PowerRename（搜索/替换批量重命名）、Always on Top、Text Extractor（OCR）以及新的 Command Palette 等。
可借：① Peek → Space 快速预览浮层；② PowerRename → 整理核心里的批量重命名（正则、捕获组、序号、日期、实时预览、冲突检测）；③ FancyZones → 给现有左右/上下分屏加“布局预设 + 按应用记忆”，不做完整平铺；④ Text Extractor → 剪贴板图片/截图 OCR，作为可安装插件最合适。

**EverythingToolbar** — README：内置常用搜索过滤器并可同步 Everything 自定义过滤器；可切换 Match case / Whole word / Match path / Regex；自定义 “Open with” 动作可用正则条件自动触发或只出现在右键菜单；明暗主题跟随系统。
可借：搜索过滤语法与可保存的筛选预设（如“本周 PDF”“Downloads 里的大文件”）；文件结果的自定义动作（用某程序打开、在终端打开、复制路径、送到整理规则）。在 `es.exe` 存在的机器上可直接透传 Everything 语法；内置索引只做能低成本支持的 ext / 名称 / 路径 / 时间 / 大小。

**QuickLook** — README 强调按空格即预览、覆盖 100+ 格式、可扩展。可借：仓库、搜索、文件夹堆栈里按 Space 弹出居中预览；现有 F1 侧栏与 Alt+G 保留。首版只承诺图片、纯文本、Markdown/代码、音频，PDF/视频需评估解码成本后再加。

**TrafficMonitor** — README「主要特性」原文：显示网络传输速率、CPU、内存；多网卡自动/手动选择与网络详情；嵌入任务栏；更换皮肤与自定义皮肤；历史流量统计；硬件信息监控；插件系统。自定义皮肤章节说明任务栏窗口可在右键「显示设置」里勾选要显示的项目。
可借：顶栏资源胶囊支持选择显示项与顺序、网卡切换、分钟级历史统计；温度/GPU 作为可选能力默认关闭（额外驱动/权限与轮询成本高，独立放在扩展里更稳）。

**GlazeWM** — README 强调简单 YAML 配置、多显示器、针对具体窗口的可自定义规则、Zebar 状态栏集成；配置文档包含 keybindings、gaps、workspaces、window rules、window effects、behavior、binding modes。
可借：按进程/标题的窗口规则（“某应用总在副屏左右半屏”“某应用忽略规则”），与现有分屏/多屏结合；binding modes 可作为高级键盘方案的参考。整套平铺是另一个产品，不建议并入。

**Kando** — 官网与 README：径向/饼菜单，把常用动作放在指针周围，按方向甩动即可选中；支持子菜单手势链、鼠标/笔/触摸/手柄，以及主题。可借：在动作注册表就绪后，提供“按住某热键呼出径向快捷菜单”（整理预览、切换 Profile、常用片段、固定应用）。差异化强，但应排在主题与插件之后。

**Linux Dock 系** — Latte Dock 以多布局、可独立配置面板、Applet 插件与可视化编辑著称；Cairo-Dock 的长期特征是插件/Applet、主题与可配置点击动作。共同启发：把 **Docklet、主题皮肤、单击/中键/滚轮的交互绑定、布局方案** 当一等公民。这里只取概念。

## 3. 个性化方向提案（P 系列）

### P-1　主题引擎 2.0（优先级 P0，体量 S）

**现状**：见 1.2 第 1 条；另外 Profile 应用时会替换整套设置（保留统计与热键），用户修改主题色就会写回全局 settings，没有“主题只描述外观”的隔离层。

**提案**
- 新建 `data/themes/<id>.theme.json`，只描述视觉 token，布局与行为留在 settings / Profile。建议字段：
  - 元信息：`schema: 1`、`id`、`name`、`author`、`version`、`minAppVersion`、`description`、`preview`（可选小预览图）；
  - 颜色：`accent`、`accentHover`、`textPrimary`、`textMuted`、`surfaceTint`、`danger`、`success`；
  - 材质：`panelOpacity`、`dockOpacity`、`cornerRadius`、`shadowStrength`（映射到现有 Direct2D 绘制参数）；
  - Dock：`indicatorStyle`（点/短线/无）、`separatorStyle`、`magnifyStrength`（或保留为布局设置）；
  - 动效：`motionScale`（0/精简/标准）、`durationMs`（默认值与现状一致）。
- 把现在散在 `native/main.cpp:211`（`accent()` 默认 `#4aa3ff`）及绘制处的硬编码颜色/透明度集中成 `Theme` 结构；`settings.activeTheme` 记录当前主题。默认内置 `aqua`（与现状保持像素级接近，确保老用户观感不跳变）。
- 内置 4–6 套主题：`aqua`（默认浅水蓝）、`midnight`（深海暗色）、`dusk`/`warm`（暖色）、`high-contrast`（高对比）、`from-wallpaper`（取色生成）。暗色主题是当前完全缺失的一档，值得先做。
- **壁纸取色**：点击“从壁纸生成”时读取当前壁纸缩为 ≤64×64 的位图，做色彩量化取主色与互补/邻近色，派生 `accent + surfaceTint + 明/暗模式` 写入 `data/themes/wallpaper-generated.json` 并设为当前。一次计算、不常驻分析，不开线程。
- **外观分区**：设置页从长列表拆出分类（外观 / Dock / 顶栏 / 剪贴板与隐私 / 快捷操作 / Profile 与诊断 / 插件），顶部加搜索框过滤设置项（关键词直达）。外观页用一块实时渲染的小 Dock 预览展示颜色、圆角、透明度、图标大小的效果；滑杆即时预览、松手保存（沿用控制中心滑块的交互）。
- 导入/导出主题为单文件 `*.dvtheme.json`；连同 `data/themes` 目录与内置主题，构成最初的主题画廊（用户可把主题提交到仓库 `themes/` 目录）。**在线主题商店放到后面**，先本地包。
- 可选：随主题的音效包（见 P-4）。

**验收**：切换主题即时生效且重启保持；默认主题不回归；损坏/缺字段的主题回退默认并给出可读提示；主题文件不含路径执行能力（纯 token 白名单，未知键忽略）；`--self-test` 增加主题解析/回退/取色纯函数用例。

### P-2　场景化 Profile 与快速切换（P1，体量 S–M）

**现状**：Profile 已有保存/应用/删除，但入口在设置深层菜单；没有快捷切换、没有模板。

**提案**：Profile 元信息增加 `kind: "scene"`、`icon`、`description`；内置可生成三套模板：“工作”（当前默认）、“游戏”（精简动画/自动隐藏等非破坏性设置）、“极简”（仅保留 Dock）。提供 `profile <名称>` 搜索命令、托盘右键“切换场景”、可选全局热键；可选“按前台应用全屏/指定 exe 自动切到游戏场景并在退出后还原”，默认关闭、事件驱动。只调整本程序自身的外观与行为，不触碰系统鼠标/显示/网络设置。

### P-3　Docklets / 小部件（P1，体量 M）

**现状**：顶栏模块有显示开关但顺序固定；Dock 上只有图标、分隔；无用户可添加的小部件。

**提案**
- v1 内置：在 Dock 上增加可选“小部件槽位”（右键 Dock → 添加小部件）：时钟、媒体控制（复用 SMTC 现有会话）、资源迷你条（复用 1 秒采样）、便签（本地文本）、天气（复用已有 Open-Meteo 缓存）。每个小部件有尺寸档（紧凑/常规）、显示或隐藏、移除；数据只复用现有服务，不新增线程与轮询。
- 顶栏模块顺序自定义：把 `topbarAreas()` 的固定顺序改成读取 `settings.topbarOrder`（缺省用现顺序），已有 show 开关保留。
- v2 第三方小部件走插件协议（见第 4 节）：插件只返回声明式数据（`type: text | meter | progress | sparkline | buttons` + 数值/标签），宿主负责绘制，不运行插件 UI 代码。刷新间隔下限 30 秒、Dock/顶栏不可见、全屏或远程兼容模式时暂停；数据过期显示占位，插件报错只影响该小部件。
- 不做的：任意 JS/CSS widget 运行时、始终后台轮询的天气/股票。

### P-4　外观细节、动效、音效（P1，体量 S）

- 把已有但没入口的键补进外观页：`panelOpacity`（面板透明度）、`dockTint`（Dock 着色强度）目前只有 settings 键；`previewDelayMs`（窗口预览延迟）已有 Dock 右键菜单的快速 75 / 标准 150 / 舒缓 400 毫秒三档，可在外观页集中展示。设计配套的圆角/间距/放大强度写入主题或 Dock 设置。
- 动效档位：标准 / 精简（仅淡入淡出）/ 关闭；尊重系统辅助功能“减少动画”，并提供高对比度主题。现有 `dockGenie` 开关保留。
- 音效包：**默认关闭**；开启后只在事件（打开仓库、固定成功、整理完成）用 `PlaySound` 异步播放短 WAV，音量独立；主题/包可携带 `sounds/` 与映射表。不引入音频引擎，也不动系统输出音量。
- 图标包（P2）：单独给 Dock/启动台提供图标风格包。实现时图标缓存 key 需包含 packId，沿用现有 LRU 与尺寸上限，避免内存膨胀。

### P-5　Dock 位置与每屏布局（P2，先评估）

Dock 移到屏幕左/右会牵动任务栏互斥、AppBar 通知区与显现逻辑（`final-audit-2026-12-21.md` 的底边激活条修复就是例子），风险高、收益中等。建议先支持“每屏布局覆盖”（`screenLayouts`：每显示器独立图标大小/是否显示顶栏/模块开关），位置自由度放最后，且先在远程兼容以外的模式小范围验证。

## 4. 插件生态提案（Q 系列）

### Q-1　插件 2.0 协议（优先级 P0，体量 M）

**现状**（`native/local_extensions.inc`）：manifest 为 `{id,title,prefix,description,runtime,script,exe,args,enabled}`；脚本 query 作为位置参数追加；stdout 仅当纯文本转剪贴板/提示；5 秒超时；无版本、无动作、无设置。内置商店只有 3 个静态开关。

**提案**：保留 v1 兼容，同时引入 `schema: 2` 的“结果型插件”。

manifest 草案：
```json
{
  "schema": 2,
  "id": "hash",
  "name": "哈希计算",
  "version": "0.1.0",
  "apiVersion": 2,
  "author": "<AUTHOR>",
  "description": "计算文本的 MD5 / SHA-1 / SHA-256",
  "prefix": "hash ",
  "icon": "icon.png",
  "runtime": "powershell",
  "script": "hash.ps1",
  "args": [],
  "queryMode": "required",
  "timeoutMs": 3000,
  "capabilities": ["query", "action"],
  "enabled": false
}
```
（草案字段名可在实现时定稿；`capabilities` 只是声明，宿主不做虚假的沙箱承诺，脚本仍是本机用户信任的代码。）

通信草案（单次调用，stdin 一行 JSON，stdout 一个 JSON 对象）：
```json
{"apiVersion":2,"method":"query","requestId":"q-17","query":"hello","context":{}}
```
```json
{"items":[
  {"id":"md5","title":"5d41402abc4b2a76b9719d911017c592","subtitle":"MD5 · Enter 复制","score":100,
   "actions":[{"id":"copy","label":"复制"},{"id":"copySha256","label":"复制 SHA-256"}]}
]}
```
用户对某条结果按 Enter 时，宿主回传：
```json
{"apiVersion":2,"method":"action","requestId":"a-18","itemId":"md5","actionId":"copy","query":"hello"}
```
插件返回宿主可执行的声明式效果：
```json
{"effect":{"type":"copy","text":"5d41402abc4b2a76b9719d911017c592"}}
```
效果类型建议从少到多：`copy`、`openUrl`、`openPath`、`notify`、`setQuery`（把补全词写回搜索框）、`invokeAction`（调用宿主动作注册表，见 Q-3）。结果条目可选 `preview`（纯文本/路径）与 `score`；宿主按 score 与内置结果统一排序。上下文菜单动作即 `actions` 里除默认外的项（Ctrl+Enter 或右键触发）。

**运行与限额（建议）**
- 用参数数组 + 管道启动（`CreateProcess` 不经过外层 shell），query 只走 stdin/参数，不拼接命令行文本；这也顺手解决现有 PowerShell 脚本 query 以位置参数追加时的转义边界。
- 一次只跑一个实例/插件；全局并发建议 2，走现有 worker 的**交互优先队列**（Sprint 1 已落地 urgent 队列），慢插件不拖 Dock/图标任务；新查询到来可取消同插件的旧请求（带 requestId，丢弃过期响应）。
- 默认超时 3 秒，可按插件声明放宽到 10 秒上限；动作调用 10 秒。stdout 上限 128 KB、最多渲染 50 条；stderr 与退出码截取尾部写 `logs/native.log`，结果区或提示里给出一行可读错误（如“插件 hash 执行失败（超时 3000ms），详见日志”）。
- 输出非 JSON / 超限 / 非法 effect 时降级为普通文本提示或错误行，不崩溃、不影响其它插件。
- v1 的 `upper` 等继续按旧路径运行，在管理页标记为“旧版脚本插件”，给出一键生成 v2 模板的入口。

**新建插件的候选（离线优先）**：`hash`（MD5/SHA 文本与文件）、`jsonfmt`（JSON 格式化/压缩/校验）、`timestamp`（时间戳与日期互转）、`case`（大小写/命名风格转换，替代 upper）、`ocr`（对剪贴板图片做 Windows OCR，按系统语言包能力降级）；需要联网的翻译类只作社区插件，宿主不内置密钥。

### Q-2　插件管理页与本地商店（P1，体量 S–M）

**现状**：插件没有管理 UI；启停靠手改 manifest 的 `enabled`；“插件商店”只有 3 个内置开关且不列本地脚本插件。

**提案**
- 设置新增「插件」分区：分“内置扩展 / 本地插件”两列。本地插件行显示名称、版本、前缀、旧版/新版标记、启用开关、最近一次错误（时间+摘要）、按钮“打开目录 / 重载 / 删除”。启用/停用写回 manifest，立即刷新，不重启。保留现有 4 秒 reload 缓存，但改用 mtime 变更检查，避免每键重读目录（此项在实现时顺带优化）。
- “插件商店”搜索命令升级为离线索引 `data/plugin-index.json`（随安装包内置，条目：id、名称、简介、版本、作者、主页、下载地址、sha256、大小、标签）。首版商店以“内置推荐 + 本地包导入”为主；在线下载是可选项，未配置索引地址时保持离线。安装流程：确认 → 下载到临时目录 → 校验 sha256 → 解压到 `data/plugins/<id>/`（过滤绝对路径与 `..` 路径穿越条目）→ 写 enabled → 重载。卸载保留用户数据目录选项。
- 统一包格式（P2）：把主题、插件、音效包都装进 `data/packages/<id>/`，一个 `dvpkg`（zip）带 `manifest.json` + `type`；宿主一套校验/安装/卸载逻辑。先做主题单文件与插件目录，包格式等两边稳定再抽。

### Q-3　动作注册表 + CLI（P1，生态地基，体量 M）

**提案**：把本应用可被“触发”的事情收进一张注册表（id、标题、参数 schema、实现），同一份定义同时驱动搜索结果、Dock 右键、角落动作、热键、插件 effect、外部 CLI。首批动作示例：`vault.open`、`shelf.toggle`、`profile.apply(id)`、`organize.preview(ruleId)`、`organize.undo(opId)`、`clipboard.clearUnpinned`、`window.minimizeAll(appId)`、`theme.set(id)`。

外部入口建议做成本地机制二选一或并存：① `DesktopVault.exe --invoke <actionId> [--arg k=v ...]` 发给已运行实例（单实例转发消息/命名管道），② 仅当前用户可访问的命名管道 `\\.\pipe\DesktopVault-<SID>`，JSON 行协议。需校验调用方为同用户/同会话，白名单 + 参数类型校验，危险动作（关机类）仍需界面确认。借鉴 DockDoor 的 AppleScript/CLI 与 Flow 的宿主回调：插件能“复读/开链接/通知/调用宿主动作”，脚本作者也能用 PowerShell 调本应用。

### Q-4　模板与文档（P1，体量 S）

- `tools/new-plugin.ps1`：生成 manifest + 可运行骨架 + 示例输入，`-Runtime powershell|pwsh|cmd|exe`。
- `docs/plugins.md`：协议字段、请求/响应示例、错误码、限额、调试方法（用管道手工喂 JSON）、迁移 v1 说明。
- 3 个官方示例插件按新协议重写并纳入自检（无需真实 UI）：hash、jsonfmt、大小写转换。示例默认启用与否由产品定，避免首次升级就弹一堆结果。

## 5. “整理”方向提案（R 系列）

### R-1　整理方案：规则驱动 + 预览 + 撤销（P1，品牌亮点，体量 M+）

**借鉴**：DropIt 一类“按规则整理文件”的产品思路、PowerRename 的预览与撤销、Seelen 的“按应用 overrides”可视化配置理念——但 DesktopVault 的规则对象是文件，核心价值是**先把结果算给你看，再动文件，动了还能撤回**。

**提案**：`data/rules/<id>.json` 定义“整理方案”，示例草案：
```json
{
  "schema": 1,
  "id": "screenshots-monthly",
  "name": "截图按月归档",
  "scope": ["%USERPROFILE%/Desktop"],
  "recursive": false,
  "match": {"ext": [".png"], "nameRegex": "^(Screenshot|屏幕截图|截屏).*"},
  "action": {"type": "move", "target": "%USERPROFILE%/Pictures/Screenshots/{yyyy}-{MM}"},
  "onConflict": "skip",
  "auto": false
}
```
- 匹配条件先做：扩展名集合、通配符/正则、大小范围、修改时间范围（N 天内 / 早于 N 天）。动作用 `move` 与 `rename` 两种起步，`copy` 第二；`delete` 归到单独的清理功能并走回收站，不在规则里默认出现。变量支持 `{yyyy}`、`{MM}`、`{dd}`、`{name}`、`{ext}` 等，具体集合在实现时冻结并测试。
- 入口：搜索 `整理` / `整理预览 <规则名>` / 设置里的“整理方案”页；规则列表可新建（表单或导入 JSON）、启停、编辑、复制为模板、删除。预设模板只提供清单，首次启用由用户确认。
- **预览优先**：点击“预览整理”，在 worker 中算出每条文件的 `源路径 → 目标路径` 与跳过原因（目标已存在、不匹配、非普通文件、重解析点、跨卷注意等）；确认对话框显示影响数量与示例，用户确认后才执行。UI 线程不做文件 IO。
- **撤销日志**：`data/organize/ops/<opId>.jsonl` 每行 `{opId,time,kind,from,to,status}`。执行前先记 `intent`，成功后记 `ok`，失败记 `error`；撤销按逆序把 `to` 移回 `from`，目标已存在则跳过该条并报告；只撤销本工具记录为 `ok` 的项。保留最近 N 次操作（如 50），可配置。撤销入口：`整理 撤销` / 整理页“最近操作”。
- **边界**：默认仅手动运行；`auto: true` + 监视目录/定时是第二阶段，需再评估（事件驱动 `ReadDirectoryChangesW` 复用现有消息窗口或低频定时，仅在前台空闲时处理，首次启用二次确认）。跳过重解析点与系统/隐藏目录（沿用索引的跳过规则）；不覆盖已有目标；跨卷 move 用系统移动语义并正确处理失败回滚记录。`onConflict` 默认 `skip`，`overwrite` 不做静默覆盖。
- **验收**：预览不产生任何文件变更；执行路径与日志一致；撤销恢复原路径且对“目标已被用户改动”的项安全跳过；冲突、只读文件、长路径、中文/emoji 名称、中途取消均有确定行为；纯匹配/路径模板/日志逻辑可单测。

### R-2　批量重命名（P1，可独立于 R-1 先做，体量 M）

**借鉴**：PowerRename。对“当前文件夹”或“整理预览结果”进行批量重命名：规则阶段（查找替换支持正则捕获组、前缀/后缀、序号与起始值、补齐位数、日期/文件修改时间变量、大小写）+ 实时预览表（原名→新名）+ 冲突/非法字符/保留名检测 + 确认执行 + 撤销日志（复用 R-1 的 ops 结构）。首版限定普通文件、不含目录递归；入口：仓库/文件夹堆栈右键“批量重命名…”。风险点是范围与冲突，二者都用“预览 + 默认跳过冲突 + 可撤销”化解。

### R-3　只读诊断与智能分组（P2，体量 S–M）

- **智能分组**：现有自定义分组的成员由用户手动维护（README 描述为新建、重命名、移除项目）；可加“规则分组”（名称含 `报告`、本周新增图片、大于 100MB 的压缩包）只读聚合，点击即筛选；保持文件原位。这是“整理视图”的低风险增强。
- **重复/大文件/空文件夹体检**：按需扫描（先按大小分桶，再仅对同大小候选算哈希，worker 执行、可取消），只读列出并一键定位；清理动作走回收站并在确认框里逐项列明。不做常驻后台扫描。
- **桌面图标真正落盘**暂不立项：隐藏系统图标 + 仓库虚拟视图 + 规则整理已经覆盖多数诉求，直接接管 Explorer 桌面风险与投入都大。

## 6. 既有模块的增强提案（E 系列）

### E-1　Dock 预览与窗口切换（借鉴 DockDoor，P1–P2，体量 S–M）

- 预览卡片按钮已有最小化、最大化/还原、关闭（`native/main.cpp:1061-1063` 绘制，`:1090` 命中处理；中键关闭也在），可补「退出应用」按钮、批量窗口动作（某应用全部窗口最小化/关闭）、让按钮位置与间距跟随主题 token，并把现有按钮补进 README。
- Dock 图标滚轮循环窗口：现有 `main.cpp:1143` 的 `scroll()` 只在预览已经打开时用滚轮在窗口间切换；可扩展为悬停图标直接滚动即进入预览并循环，免去先等预览弹出，同时保持 Dock 排序不变。
- Dock 里的文件夹/固定文件夹：悬停弹出内容弹层（可滚动、点击打开、Enter 打开所选、可排序）；与现有文件夹堆栈共用数据读取与上限（2048 项/页）。
- 窗口总览升级：可直接输入搜索窗口标题/应用名；过滤“仅当前应用 / 仅当前屏幕 / 仅当前虚拟桌面”；可配置第二套快捷键（默认不抢占系统 Alt+Tab）；可选“保持预览打开”；“按屏幕位置排序”。所有位图仍走现有捕获预算与失效清理，不新增常驻大图。
- 批量窗口动作：对某应用全部窗口执行最小化/关闭，对单窗口执行四分之一角/半屏放置；关闭类动作确认或可撤销性说明清楚。

### E-2　搜索语法、历史与自定义动作（借鉴 EverythingToolbar + Flow，P1–P2，体量 M）

- 搜索历史：只在本地保存最近查询（可关闭/清空），上下键回填；每个分类可使用各自历史。
- 过滤语法：`ext:pdf`、`in:Downloads`、`>10mb`、`dm:7d`、`/正则/` 等；`es.exe` 可用时直接透传到 Everything，内置索引只支持能低成本实现的条件（先 ext/in），其余在结果页提示需要 Everything。预设保存为“筛选书签”（如“本周下载的 PDF”“桌面上的文档”），出现在搜索建议与仓库侧栏。
- 自定义文件动作：设置里定义动作（名称、匹配扩展名/正则、程序与参数模板 `{path}`、是否仅右键显示）；本地路径结果右键出现“用 … 打开 / 在终端打开 / 发给整理方案”。命令模板不经过 shell 拼接，参数数组执行，执行前显示将运行的命令。

### E-3　Space 快速预览浮层（借鉴 QuickLook / Peek，P2，体量 M）

仓库、统一搜索、文件夹堆栈里选中本地文件后按 Space 弹出居中只读预览，方向键切换相邻项（可选）、Esc/F1/Space 关闭；现有 F1 右侧栏保留。首版格式建议：纯文本/代码/Markdown（只读）、图片（等比缩放，像素上限）、音频（简洁播放控件，失焦即停）。PDF/视频/Office 留待后续或走“用系统默认程序打开”。所有解码限制内存上限并走 worker；文件被删除时优雅提示。预览不执行文件内容。

### E-4　顶栏资源与硬件监控（借鉴 TrafficMonitor，P2，体量 S–M）

- 资源胶囊显示项可勾选并排序（CPU / 内存 / 网速 / 磁盘剩余 / 电池），窄屏仍自动收起；配置存 `settings`。
- 网络选择（多活动网卡），历史统计在现有 32 槽基础上增加分钟级汇总数组（固定长度、纯数值，内存可忽略），不落盘历史日志除非用户开启。
- 温度/GPU/传感器：作为独立可选插件走“只读数据提供者”，需权限或额外依赖时明确说明；默认关闭，不进入 1 秒主循环。TrafficMonitor 的插件系统也说明这类硬件数据适合隔离在扩展里。

### E-5　其他可选（P2–P3）

- **径向快捷菜单（Kando）**：动作注册表成熟后做“按住热键 + 指针方向选择”，先支持 8 个动作槽、二级菜单可后置；鼠标手势与手柄不列入首版。
- **Clipboard OCR / 图片处理（PowerToys Text Extractor）**：作为官方插件提供“OCR 剪贴板图片/最近截图”结果或动作，调用系统 OCR 能力；能力缺失时提示并给出设置入口。
- **窗口规则（GlazeWM）**：按进程/标题记忆分屏区域并自动应用，先在现有分屏/总览上做规则表与冲突提示；不做 BSP 平铺。
- **多语言（Seelen 的 70+ 语言是愿景）**：先把新增 UI 字符串集中到表里，优先简中/英，功能方向稳定后再推进。

## 7. 推荐路线图与取舍

| 阶段 | 内容 | 为什么排这里 | 体量 |
|---|---|---|---|
| **A. 外观可玩** | 主题引擎 2.0（默认/暗色/取色/导入导出）、外观分区与设置搜索、把已有透明度等键做成可视化 | 低风险、用户立刻可感知；为小部件与主题分享铺路 | S |
| **B. 生态地基** | 插件 2.0 协议、插件管理页、动作注册表 + CLI、3 个示例 + 模板文档 | 后续整理、预览、径向菜单都能复用动作与插件通道 | M |
| **C. 整理王牌** | 整理方案（move/rename、预览、撤销日志）、批量重命名；Docklets v1 可并行（独立目录/文件） | 最贴合产品名字与长期差异化；先预览/撤销把风险压住 | M+ |
| **D. 体验深化** | 预览退出按钮/悬停直接滚轮轮播/文件夹弹层、可搜索切换器、搜索历史与筛选、Space 预览、Profile 场景快捷切换 | 在已有强项上补齐成熟度 | S–M 分项 |
| **E. 远期** | 在线主题/插件索引、Docklets 第三方化、径向菜单、每屏布局、i18n | 依赖前面阶段的格式与工具稳定 | L 分项 |

**建议现在先动 A，紧接着 B。** 如果只想要一个最“出效果”的功能，选主题引擎 2.0 + 暗色主题 + 壁纸取色：改动集中、风险低、截图传播力强。如果只想要一个最“像桌面整理大师”的功能，选整理方案的预览 + 执行 + 撤销（可先只支持 move）。

**不建议近期做**：完整平铺窗口管理器、CSS/WebView 主题运行时（与原生路线相冲）、动态壁纸、云同步剪贴板、常驻 AI 助手、必须联网的主题/插件商店、把系统控制类功能继续做大。现有通知/媒体/托盘/多屏互斥的稳定性比新增这些更重要；`final-audit-2026-12-21.md` 里底边激活条与通知计数的修复也说明系统集成面越宽，维护成本越高。

## 8. 风险与工程约束（对所有提案生效）

- **性能**：不新增常驻线程；小部件/资源/媒体复用已有采样与服务；主题只是一组 token，不进入每帧额外解析（启动/切换时编译进结构体）；插件单并发/超时/取消/输出上限，走低优先级而非阻塞交互路径；网络能力默认关闭且由用户显式安装/启用。
- **兼容**：settings 新键一律有默认值，旧配置原样可读；默认主题与现状像素级接近；v1 插件继续可用并清晰标注；README 与实际设置入口同步（当前 README 尚未覆盖 Sprint 2/3 的全部项，建议随实现补齐）。
- **数据安全**：会改文件的功能（整理、重命名、清理）一律“先预览、记录日志、可撤销、默认跳过冲突、不覆盖已有文件、跳过重解析点”；撤销只处理本工具成功记录且目标未被改动的项；关闭应用不丢进行中的操作记录。
- **IPC/自动化**：命名管道与 CLI 只允许当前用户/会话，动作白名单 + 参数类型校验；危险动作保持确认；外部调用可被设置禁用。
- **许可**：借鉴的是功能与交互；Flow（.NET 生态）、PowerToys（MIT）、GlazeWM、DockDoor 等许可证各不相同，若参考具体实现代码或主题素材，需先核对对应 LICENSE 与署名要求。
- **测试**：为纯逻辑新增单测（主题解析与回退、取色、规则匹配与路径模板、撤销日志、插件协议解析/超时取消）；UI 部分沿用 `--self-test` 与各专项回归，并在改动 README 前实际跑通，不用设计稿代替验证结论。

## 9. 参考链接

- Seelen UI — <https://github.com/eythaann/Seelen-UI>（README：Themes & Visual Identity / Dynamic Accent Color / Desktop Widgets / Settings）
- Cairo Desktop — <https://github.com/cairoshell/cairoshell>；功能背景：[WindowsForum 介绍](https://windowsforum.com/news/replacing-windows-shell-with-cairo-desktop-pros-risks-and-how-to.403547/)、[DeepWiki File System Integration](https://deepwiki.com/cairoshell/cairoshell/7-file-system-integration)
- DockDoor — <https://github.com/ejbills/DockDoor>；Release 记录：<https://newreleases.io/project/github/ejbills/DockDoor/release/1.42.0>
- Flow Launcher — <https://github.com/Flow-Launcher/Flow.Launcher>；插件开发文档：<https://raw.githubusercontent.com/Flow-Launcher/docs/main/plugin-dev.md>
- Microsoft PowerToys — <https://github.com/microsoft/PowerToys>；功能列表：<https://learn.microsoft.com/windows/powertoys/>
- EverythingToolbar — <https://github.com/srwi/EverythingToolbar>
- QuickLook — <https://github.com/QL-Win/QuickLook>
- TrafficMonitor — <https://github.com/zhongyang219/TrafficMonitor>
- GlazeWM — <https://github.com/glzr-io/glazewm>
- Kando — <https://github.com/kando-menu/kando>；<https://kando.menu/>
- Latte Dock — <https://github.com/KDE/latte-dock>；Cairo-Dock — <https://github.com/Cairo-Dock/cairo-dock-core>

本仓库相关：`README.md`、`native/main.cpp:819-839`、`native/extensions_ui.inc`、`native/local_extensions.inc`、`native/shelf.inc`、`docs/sprint1-2026-12-20.md`、`docs/sprint2-3-2026-12-20.md`、`docs/final-audit-2026-12-21.md`、`docs/roadmap-2026-12-20.md`。
