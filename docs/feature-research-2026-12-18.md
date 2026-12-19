# 便捷功能、算法与缺陷调研（2026-12-18）

> 范围：在完成当天两轮 Dock/任务栏互斥加固之后，对当前代码继续做静态检查，并横向对照
> Seelen UI、MyDockFinder、Winstep Nexus、Flow Launcher、WayPlank/Plank、PowerToys Command Palette、GlazeWM/komorebi 的公开资料。
> 外部功能以各项目官方页面/更新日志为准（链接见文末），未做逐项实机验证。

## 0. 结论速览

1. **最值得先做（快赢）**：剪贴板历史、搜索框内联计算/单位换算、应用右键「最近打开的文件」（Jump List）、滚轮/中键/Ctrl 点击快捷操作，以及修复「常用应用」只统计启动台启动的偏差。
2. **中期最高价值**：虚拟桌面感知（不把别的桌面的窗口混进 Dock/预览/总览）、顶部栏系统资源小部件（CPU/内存/网络/磁盘）、可导入导出的主题包、插件化小组件/命令。
3. **算法上最该改**：窗口/任务栏的轮询改事件驱动（本轮已做一半）、用时间衰减热度替代「启动次数+是否开过」、搜索从单一子串匹配升级为分词+拼音+子序列打分、逐帧固定系数缓动改为按时间步长计算。
4. **本轮新修**：Dock/任务栏「仍可能同现」的多个绕过路径和检测空窗已补齐（详见 `docs/dock-stability.md` 第二轮）。仍有若干已确认但尚未动手的缺陷列在 §4。

---

## 1. 我们已有的能力（不重复建设）

- Dock：固定、拖动排序、拖入文件/文件夹、运行窗口合并、悬停放大、实时预览、多窗口选择、自动隐藏/智能隐藏、任务进度、按应用显示规则（`dockAppRules`）、自定义图标、消息角标。
- 多屏独立 Dock/顶栏、每屏窗口归属、热插拔与睡眠/DPI 恢复。
- 顶部栏：前台应用/窗口菜单、分屏、玻璃控制中心（Wi‑Fi、蓝牙、亮度、音量、媒体、电池、保持唤醒）、日历、真实托盘宿主、原生托盘弹层。
- 启动台：分类、搜索、已固定/最近/常用、分页、文件夹、拖拽整理、自定义布局。
- 桌面仓库：分类、搜索、收藏、最近、自定义分组、排序、属性、右键菜单、WinShun 全盘搜索联动、文件夹堆栈、应用启动动画（神奇效果/最小化恢复）。

结论：在「Dock 本体」上我们已不比 MyDockFinder / Nexus 差；差距主要在 **launcher 能力、系统小部件、个性化/插件生态、工作区感知** 这几个方向。

---

## 2. 其他项目有什么、我们缺什么

### 2.1 值得借鉴的功能（按类型）

| 来源 | 功能/机制 | 我们现状 | 借鉴价值 |
|---|---|---|---|
| Flow Launcher；Plank 的 Clipboard docklet | 剪贴板历史、固定片段、搜索粘贴 | 无任何 Clipboard 实现（代码检索 `Clipboard` 0 处） | ★★★★★ 日常最高频 |
| Flow Launcher | 搜索框内联计算器、系统命令、浏览器书签、Everything/Windows 索引、对话框跳转（Alt+G）、F1 预览、游戏模式、插件商店、拼音搜索 | 有基础搜索 + WinShun 外链；无计算器/单位换算/命令/插件 | ★★★★★ 成本低 |
| Winstep Nexus 26.1 | **Jump List「最近文件」**；Disk Meter 磁盘模块 | 无 JumpList / `IApplicationDocumentLists` | ★★★★★ 对「最近接着干活」极实用 |
| Seelen UI v2.8.12 | Dock 的 **On Workspace**：只显示当前虚拟桌面上的未固定窗口；任务切换器只显示当前工作区；平铺布局跨重启保持 | `listTasks()` 直接 `EnumWindows`，未过滤虚拟桌面 | ★★★★★ 现在是真缺陷 |
| Seelen UI 工具栏；MyDockFinder 监控；Nexus Disk Meter；WayPlank docklets | CPU/内存/网络/电池/磁盘小工具、过高阈值高亮、hover 曲线 | 仅 `cpuPercent` 内部采样用于诊断；顶栏无资源小部件 | ★★★★☆ |
| Seelen UI | 媒体控件（专辑封面、按应用音量）、时钟/日历/多时区、通知中心、Wi‑Fi/蓝牙浮层；工具栏 corner actions；顶部「显示桌面」模块 | 控制中心已有媒体/音量混音/日历/天气；**无多时区/世界时钟/闹钟**；无 corner actions | ★★★★☆ |
| Seelen UI v2.8.13 | Dock 上 **Ctrl+点击** 在多窗口间循环；关闭预览时普通点击也循环；托盘图标请求注意时闪烁 | 我们多窗口走弹出选择面板；无 Ctrl+点击循环 | ★★★★☆ |
| MyDockFinder 更新日志 | 所有按钮支持滚轮/中键映射；按应用排除最小化动画；台前调度窗口列表；GPU 内存回收 | 有窗口总览；无中键/滚轮快捷动作；动画只有全局开关 | ★★★★☆ |
| Seelen UI / Nexus / MyDockFinder | 主题/皮肤系统：CSS/JSON 主题、社区主题、液态玻璃/云母、图标包 | 仅强调色/玻璃浓度/图标尺寸 | ★★★★☆ 可先做轻量主题包 JSON |
| Seelen UI / Flow Launcher / PowerToys Command Palette | 插件/扩展体系（widgets、commands、plugin store） | 单文件 C++，无插件接口 | ★★★☆☆（战略级，先本地脚本插件） |
| WayPlank / Plank | 截图 docklet、DND 免打扰、弹出设备、信号强度显示 | 无（系统截图/专注助手可替代，但无集成） | ★★★☆☆ |
| Seelen UI、GlazeWM、komorebi、PowerToys FancyZones | 平铺窗口管理（BSP/Tall/Wide/Grid、按应用规则、键盘驱动） | 顶栏只有传统左右/上下分屏菜单 | ★★★☆☆ 工程量大，差异化强 |
| Seelen UI / Flow Launcher | UAC 提权窗口以 Dock 项显示（v2.8.13 修复）；游戏模式暂停热键/动画 | 无 | ★★★☆☆ |

### 2.2 候选功能细化（建议的实施切口）

**P0 快赢**

1. **剪贴板历史**：顶部栏加一个剪贴板图标或搜索框前缀 `cb `；使用 `AddClipboardFormatListener` 监听 `WM_CLIPBOARDUPDATE`，存文本/图片（图片存文件、只留引用）、去重、置顶片段；支持 Enter 粘贴、Shift+Enter 粘贴为纯文本、Ctrl+Delete 删除。数据只落本机 `data/clipboard/`，设容量上限。
2. **搜索框内联型命令**：在现有 `filter()`/`filterApps()` 之前加解析层：`=` 数学表达式（递归下降或轻量 shunting-yard，避免直接 eval）、单位/汇率（离线单位表 + 可选在线汇率，带缓存）、`> shutdown/lock/settings` 系统命令、`b ` 浏览器书签等。结果项复用现有列表 UI。
3. **应用右键「最近打开的文件」**：Dock/启动台应用右键追加子菜单 `最近文件 ▸`。Win32 走 COM `IApplicationDocumentLists`（`ADLT_RECENT`，需要目标 AppID/快捷方式路径）；拿不到时回退到 `%APPDATA%\Microsoft\Windows\Recent` 里按目标 exe 过滤的 `.lnk`。Nexus v26.1 的更新日志证明该入口对用户有吸引力。
4. **鼠标快捷动作**：Dock 图标中键 = 新实例或关闭（按是否运行区分，可设开关）；滚轮悬停 = 在该应用的多个窗口间循环；Ctrl+点击 = 同 Seelen 的循环窗口（现有窗口选择面板在 >1 窗口时仍可直接用）。MyDockFinder 更新日志明确把「滚轮/中键全映射」当卖点。
5. **常用应用统计修正 + 热度**：见 §3.2 / §4。
6. **临时文件架（shelf）**：顶部栏放一个「货架」按钮，把文件/文件夹拖上去暂存（只在 `data` 存路径引用，不复制文件）；点击打开、拖出到其他应用、清空；重启保留。适合「先放一放再整理」。

**P1 中期**

7. **虚拟桌面感知**：引入 `IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop`。Dock 运行窗口角标、预览、窗口总览、任务进度聚合只统计当前桌面的窗口（设置里提供「显示所有桌面的窗口」开关）。切换虚拟桌面时收到前台变化即重算。
8. **系统监控小部件**：复用现有 `cpuPercent` 采样，新增内存（GlobalMemoryStatusEx）、网络速率（GetIfTable2 差值）、磁盘占用/读写；顶栏一个紧凑条，hover 展开小图表，可设阈值高亮。WayPlank、Seelen、MyDockFinder 都有类似能力，且与我们「顶部栏 + 玻璃控制中心」的定位天然契合。
9. **多时区/世界时钟 + 倒计时/番茄钟**：日历弹层增加第二时区行与秒表；控制中心增加定时器。
10. **主题包**：把 `dockAccent/dockTint/dockIconSize/panelOpacity/圆角/模糊` 等抽成 `themes/*.json`，设置里可保存/导入/导出/切换；先不做任意 CSS。
11. **插件/脚本扩展（本地优先）**：定义最小 provider 协议（启动台搜索 provider、工具栏小部件 provider），先支持本地 JS/PS 脚本子进程 + JSON 输出，限制超时与输出大小；之后视需要再做插件商店。

**P2 大工程（先立规格、别急着写）**

12. 平铺窗口管理（BSP/Tall/Wide/Grid + 按应用浮动/分配规则 + 快捷键导航）→ 可参考 Seelen 的 4 布局与 GlazeWM 规则体系，但与现有窗口总览、神奇效果动画可能互相干扰，需专项设计。
13. 窗口预览增强：滚动切换同应用窗口、预览上的关闭/最大化按钮、UAC 提权窗口显示为 Dock 项（Seelen 近期修复点）。
14. 动态壁纸（视频/HTML/音乐律动）：显存与休眠恢复复杂度高，优先级最低。

---

## 3. 算法可优化点

### 3.1 任务栏/窗口检测（本轮已做一半）
- 本轮已加 `EVENT_OBJECT_SHOW` 钩子 + 16ms 心跳 + 450ms 宽限 + 助手可见性确认；剩余可继续做的：把每 tick 的 `shellTaskbarOnscreen()`（DWM cloak + GetWindowRect + GetMonitorInfo）结果做 50~100ms 短缓存，或用 `EVENT_OBJECT_HIDE`/`LOCATIONCHANGE` 失效缓存，进一步降 CPU。
- `shellTaskbarOnscreen` 的激活条阈值固定 `>4px`（`native/shell_taskbar.h:55` 附近）：2 DIP 的自动隐藏残条在 250% 缩放下是 5px，会被误判为「任务栏在屏」→ Dock 永远让位。建议阈值按 `GetDpiForWindow(h)/96*4` 取整或改为「交集 ≥ 任务栏高度的 1/3」。C# 的 `TaskbarOffscreen` 同样用主屏尺寸比较，多屏/竖向任务栏需一并复核。

### 3.2 应用热度与排序（有实际偏差）
- `native/launchpad.inc:13` 附近：`appFrequentScore = appLaunchCount + (曾经打开过 ? 1 : 0)`。
  - `appLaunchCounts` 只在 `launchpad.inc` 的 `openInstalledEntry()` 自增，**从 Dock/仓库打开的启动次数完全不计** → 「常用」实际是「启动台常用」。
  - 没有时间衰减：半年前点过 20 次的应用长期压过最近每天在用的应用。
  - 建议：所有入口统一累加计数；评分用指数衰减 `score = Σ exp(-Δt / τ)`（τ≈7~14 天）或 frecency 分桶（最近 1 天 > 7 天 > 30 天），再加 `+ log(1+count)` 平滑；显示层取 top-N 后再按分数降序。
- `lastOpened` 只有毫秒时间戳；仓库「最近」排序是纯时间戳降序，够用。

### 3.3 搜索匹配
- `main.cpp:332` 与 `launchpad.inc` 的 `filterApps()` 都是 `lower(name).find(lower(query)) != npos` 单一子串匹配，且中文没有拼音支持（全代码无 `pinyin`）。
- 建议：建立 `(display, lower, pinyinFull, pinyinInitials, pathTokens)` 小索引；匹配分四档（完全相等/前缀 > 词首/连续子串 > 子序列模糊），中文用静态拼音表生成全拼与首字母（如 `wx`→微信，`yy`→音乐）；再乘 `0.9^天数 + 0.1×热度归一` 的加成；子序列匹配需要限制连续跳跃惩罚避免噪声。Flow Launcher 明确把 Pinyin search 作为特性，值得对齐。

### 3.4 窗口枚举与缓存
- `listTasks()`（`native/main.cpp:62`）每次 `EnumWindows` 对每个可见顶层窗口 `OpenProcess + GetApplicationUserModelId` 解析 AppID；1.6s 定时 + 事件触发全量重扫。建议：按 PID 缓存 exe 路径与 AppID（PID 复用用创建时间校验），用现有 WinEvent 钩子做增量更新 + 100~200ms 去抖合并；`refreshTasks()` 的 `polling` 丢请求策略会让期间的窗口变化要等下一个 1.6s，可改为「完成后若 dirty 再跑一次」。

### 3.5 动画插值（低风险改进）
- `native/main.cpp:879`：`reveal += (target-reveal)*.44f`、`hoverMix += (…)*.45f` 是「每 tick 固定系数」，推进速度取决于定时器间隔（16ms/80ms/系统繁忙）。现在 Dock 可见/动画期间已保持 16ms 心跳，问题被掩盖但仍是隐患。
- 建议改成与 `Δt` 无关的指数平滑：`alpha = 1 - exp(-dt / τ)`（0.44@16ms 对应 τ≈19ms），`dt` 取实际帧间隔并夹在 `[4, 50]ms`；或统一用 cubic-bezier 时间函数。

### 3.6 其他
- 图标缓存：上轮已修 `trimIcons` 保留屏上集合；现在是「低于 384 不清理」，到限后一次清掉所有不可见项，可改 LRU + 后台预取邻近页图标，避免翻页瞬间空白。
- 启动台扫描 `appScanMs` 已有计时；可在窗口隐藏超过 N 分钟或开始菜单快捷方式目录 mtime 变化后按需重扫，避免每次打开都全盘扫描。
- `docs`/注释小瑕疵：`snapshotMaxEntries` 注释写 16 MiB，常量 `snapshotBudget=32*1024*1024`，建议统一。

---

## 4. 缺陷清单（本轮检查所见）

### 已在本轮（或上一轮）修复
- [x] 远程兼容模式/临时托盘/恢复阶段 Dock 无条件显示、未按任务栏在屏让位。
- [x] `tick()` 在 `recoveryInProgress` 时整段跳过 `shellSessionTick`（0.3~2.5s 空窗）。
- [x] `init()`/`reconcileDisplays()`/`completeDisplayRecovery()`/`updateRemoteMode()` 的裸 `ShowWindow(dock)`。
- [x] `GetShellWindow()` 短暂为 NULL 时空任务栏列表（Explorer 重启间隙）。
- [x] 仅靠 80ms 轮询发现任务栏；无事件驱动；hide 请求未确认可见性就返回。
- [x] `taskbar-hide` 成功响应被当失败、3 次失败后永久降级共存、超时过短（上一轮）。
- [x] 副屏任务栏隐藏会枚举所有进程同名窗口（改为同一 Explorer PID）。

### 待处理（按优先级）
1. **[中] 虚拟桌面窗口混入**：`listTasks()` 未使用 `IVirtualDesktopManager`，Dock 运行指示、悬停预览、总览、任务进度会把其他虚拟桌面的窗口也算进来。
2. **[中] 「常用应用」统计与评分偏差**（§3.2）：Dock/仓库启动不计入 `appLaunchCounts`。
3. **[中] `shellTaskbarOnscreen` 固定 4px 阈值与 C# `TaskbarOffscreen` 主屏尺寸假设**：高 DPI/多屏可能误判。
4. **[中] 原生托盘 `native-tray open` 偶发 `NO_FLYOUT`**：本轮回归 4 次出现 1 次（真实鼠标点击+UIA 寻箭头，Explorer 有时不合成弹层）。建议：失败后在界面上提示“请再点一次托盘”；或延长等待/二次激活；这是现有自动化的固有噪声。
5. **[低] 显示恢复偶发工作区短暂回落**：本轮回归出现过一次唤醒后约 0.8 秒内 `WorkingArea={0,0,2560,1600}`（topbar 预留未及时挂回），单独重跑 3 次均通过，疑为 AppBar 重挂时序。值得在 `completeDisplayRecovery` 里加入「等待 topbar-reserve 完成」或重试。
6. **[低] 首帧/启动期 Dock 窗口不再显示**（本轮修改）后，依赖 `IsWindowVisible(dock)==true` 的外部工具或旧文档描述需同步（现有回归以 `dockVisible` 状态字段为准，均通过）。
7. **[低] `snapshotBudget` 注释 16 MiB 与常量 32 MiB 不一致**。

---

## 5. 建议路线

- **Sprint A（1 周内，纯体验）**：常用统计修正 + 全局热度；拼音首字母与模糊搜索；中键/滚轮/Ctrl 点击；`=` 内联计算/单位换算；应用右键最近文件。
- **Sprint B（2~3 周）**：剪贴板历史与固定片段；临时文件架；虚拟桌面感知（含开关）；资源监控小部件；多时区时钟。
- **Sprint C（1~2 个月）**：主题包导入导出；本地脚本插件接口（搜索 provider / 工具栏小部件）；窗口预览增强与 UAC 窗口项。
- **Sprint D（立项评估）**：平铺窗口管理、动态壁纸、插件商店。

---

## 6. 参考链接

- Seelen UI 产品页（中）：https://seelen.io/zh-CN/apps/seelen-ui ；功能页（英）：https://seelen.io/tl/apps/seelen-ui ；仓库：https://github.com/eythaann/seelen-ui
- Seelen UI v2.8.12 更新日志：https://seelen.io/zh-CN/apps/seelen-ui/releases/v2.8.12 （On Workspace、任务切换器仅当前工作区、平铺布局保持）
- Seelen UI v2.5.0：https://seelen.io/zh-TW/apps/seelen-ui/releases/v2.5.0 （工具栏 corner actions、显示桌面模块、资源使用插件）
- Seelen UI v2.8.13-dev 变更（新特性）：https://github.com/eythaann/seelen-ui/blob/472d49ae5919eff7c779492c20336b75276e2844/changelog.md （Ctrl+点击循环窗口、UAC 提权窗口显示、托盘闪烁）
- MyDockFinder README：https://raw.githubusercontent.com/Eternity-Sky/MyDockFinder/master/README.md ；Steam 更新日志：https://store.steamchina.com/news/app/1787090/view/686398238927881952
- Winstep Nexus v26.1：http://www.winstep.net/news/nexus_dock_v26.1_released.asp ；v26.9：https://winstep.hk/nexus_dock_v26.9_released.html
- Flow Launcher README：https://raw.githubusercontent.com/flow-launcher/flow.launcher/master/README.md
- WayPlank：https://github.com/sergiomelas/WayPlank
- PowerToys Command Palette 概述：https://learn.microsoft.com/vi-vn/windows/powertoys/command-palette/overview
- GlazeWM / komorebi 对比：https://forgepc.co.uk/versus/glazewm-vs-komorebi

---

## 7. 本轮已落地（2026-12-18 晚，第二轮）

在不增加常驻线程、不引入第三方运行时的前提下先做了低成本高收益的一批：

- **统一启动统计 + 时间衰减热度**：`main.cpp` 新增 `recordAppLaunch()`，Dock、仓库、激活回退都累加 `appLaunchCounts` 与 `lastOpened`；`launchpad.inc` 的 `appFrequentScore` 改用 `vaultmeta::frequentScore`（`1+ln(1+次数)×0.5^(天数/10)`，半衰期 10 天）。解决「常用只统计启动台」和「半年前高次数长期霸榜」。
- **拼音 + 模糊 + 相关度排序**：新增 `native/metadata_cache.h` 与生成的只读表 `native/pinyin_table.inc`（源自 mozillazg/pinyin-data，MIT；U+4E00–U+9FFF，410 个无声调音节，约 43 KB 二进制）。`vaultmeta::matchScore` 分档：直接前缀(140) > 词首(115) > 子串(100-) > 拼音全拼/首字母(84~88) > 多词全部命中(72) > 子序列模糊(≤42)。启动台各分区与仓库搜索都接入，输入时按相关度稳定排序；布局拖拽仍只在无查询时可用。
- **中键快捷操作**：Dock 图标中键——未运行/已固定未打开时新实例，前台窗口属于该应用时关闭其前台窗口，否则新开实例；预览卡片上中键关闭对应窗口。
- **仓库内联计算器**：新增 `native/inline_commands.h`（递归下降，支持 `+ - * / % ^ × ÷`、括号、一元正负、`calc` 前缀、`=` 前缀；拒绝除零与不完整表达式）。输入 `=1+2*3` 时结果置顶，Enter 复制结果到剪贴板。
- **虚拟桌面感知**：`listTasks()` 通过 `IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop` 过滤其它虚拟桌面的窗口，仅作用于运行窗口列表（Dock 运行指示、悬停预览、总览）；设置里新增「显示其他虚拟桌面的窗口」开关（默认关）。
- 原生 `--self-test` 扩到 **64 项全过**（新增拼音/模糊匹配、热度衰减、计算器用例）。已切换部署正式版。

未做（成本更高，下一轮按优先级）：剪贴板历史、Jump List 最近文件、系统资源监控小部件、世界时钟、主题包、脚本插件接口、平铺窗口管理。

参考数据修正：用户给出的清单中部分仓库名（OpenTaskbar、MacDock、WinDock、booki 等）已逐一抓取 README 核对；其中 `WacOS` 与 `ObrenoAlvim/WinDock` 的 main 分支 README 404（可能默认分支为其它名字或已改名），Muelle/MiniDock/OpenTaskbar/WinDock(Electron)/MacDock(C++/C#)/Booki/Wisp/PixelPerch/Seelen UI 均核实存在。GitHub 星数为用户提供，未独立核实。
### 7.1 最终验证与内存

- 原生 `--self-test`：**69 项通过**（新增拼音全拼/首字母/模糊、frecency、计算器 8 项）。
- 启动台真实回归（安全模式，真实快捷方式夹具）：**64 项通过、0 失败**（含 70 个合并快捷方式、文件夹拖拽、分页、重启恢复）。
- 真实 Explorer 任务栏保留/唤醒回归：本轮两次在「唤醒后最大化窗口工作区短暂回落」断言失败（`work≈59~60, frame=0`，此前为偶发一次）；与本次搜索/热度改动无关，已作为待修缺陷记录（`completeDisplayRecovery` 后 topbar AppBar 重挂时序）。
- 进程组实测（2560×1600、Dock 隐藏、17 个托盘条目）：主程序 WS ≈ 135 MB / Private ≈ 95 MB，助手 ≈ 28 MB / 18 MB，看门狗 ≈ 12.7 MB / 2.3 MB；与改动前同量级（新增常驻仅只读拼音表 ~43 KB + 少量状态字段，通知中心读取跑在既有 worker MFC 线程，无新增轮询定时器）。
- 恢复摘要：`data\tmp\settings-before-notify-fix.json` 为开启消息提醒前的设置备份（`notificationsEnabled=false`）。
### 7.2 顶部栏资源小部件（已落地）

- 新增 [resource_monitor.h](native/resource_monitor.h) 与 [resource_monitor.inc](native/resource_monitor.inc)：顶栏胶囊显示 `CPU x%  内存 y%`（紧凑布局 `<680px` 退化为 `Cxx Mxx`），超级化阈值 CPU/内存 ≥85%（红色）；点击打开资源弹层。
- 数据源：CPU 复用既有 `GetSystemTimes` 差分缓冲（`cpuSamples`）；内存 `GlobalMemoryStatusEx` 按物理内存算使用率；系统盘 `GetDiskFreeSpaceExW(GetSystemDirectoryW())`；网络 `GetIfTable2` 汇总活跃非回环/非隧道接口的 `InOctets/OutOctets` 做差分，得到 ↓/↑ 速率，负增量、零间隔、>1e12 B/s 异常值丢弃，不会出现尖峰。
- 弹层 404×404（kind=12，独立窗口，亚克力背景，鼠标失焦/关闭其它弹层时自动隐藏）：CPU 卡（最近 32 秒折线）、内存卡（已用/总量 GB 与进度条）、系统盘卡、网络卡（↓/↑ 速率）+ 下载/上传 32 点历史折线，底部「任务管理器」「关闭」按钮；再次点击胶囊切换显示。所有历史都是 32 格定长数组，采样跑在主线程 1 秒节奏上（不新增线程；无网络请求）。
- 设置里新增「顶部栏显示资源占用（CPU / 内存）」`topbarResources` 开关（默认开）；诊断字段 `resourceCpu/resourceMem/resourceDisk/resourceRx/resourceTx/resourceNetValid/topbarResources/resourceHitX/resourceAreaLeft/resourceAreaRight/resourcesWindow`。
- 界面实测：2.5K@150% 下顶栏胶囊正常显示 `CPU x% 内存 y%`，点击打开弹层（资源数值、折线与卡片布局正常），点击「关闭」按钮和再次点击胶囊都能关闭。
- 原生 `--self-test` 扩到 **85 项通过**（+16 项覆盖 usedPercent、clampPercent、阈值告警、速率格式、字节格式、环历史溢出、计数器逆向/零间隔/异常速率）。
- 注意：任务栏仍为 `HIDDEN`、工作区不变；工作集内存主程序约 135→150 MB（widget 弹层首开新增 DComp surface，约 +3 MB 常态，其余为原有波动）。
### 7.3 剪贴板历史 / 固定片段（已落地）

- 新增 [clipboard_history.h](native/clipboard_history.h)：纯辅助（单行预览、分页/钳制、DIB 头解析、FNV-1a 哈希、去重、防越界淘汰、过滤+固定置顶顺序）。
- 新增 [clipboard_history.inc](native/clipboard_history.inc)：`AddClipboardFormatListener` 监听 `WM_CLIPBOARDUPDATE`；采集 `CF_UNICODETEXT`（≤60,000 字符）/ `CF_DIB`（≤3 MiB，加 14 字节 BMP 头存为 `data/clipboard/<id>.bmp`）以及 `CF_HDROP` 文件列表（≤32 项）；以剪贴板序列号去重并防止自身写回触发回环；重复内容移到最前。
- 容量：未固定 ≤80 条、总条数 ≤200、文本+图片总字节 ≤8 MiB；超限优先淘汰最旧的非固定项，并删除对应 BMP 文件。持久化在 `data/clipboard/history.json`；`data/tmp/clipboard-fixture.json` 供安全模式回归用。
- UI：顶栏新增「剪贴板」按钮（紧凑布局显示「剪」），点击或 `Ctrl+Alt+V` 打开右上角 404×528 弹层（再次点击、点 ×、失焦、打开其它弹层都会关闭）。弹层含真实 EDIT 搜索框（即时过滤）、固定项置顶 + 最新在前、每页 5 条、图片条目 WIC 生成缩略图（内存缓存 ≤32 个 PNG data URI，关闭即清）、文本/图片尺寸/时间、固定 ★、删除 ×、上一页/下一页、清空未固定、清空未固定后保留固定项。
- 操作：点击条目把内容放回系统剪贴板、关闭弹层，并把焦点还给打开前的窗口后发送 Ctrl+V 直接粘贴（右键菜单可选「仅放回剪贴板（不粘贴）」）；右键菜单含固定/取消固定、删除；键盘支持 Esc、F5、PageUp/PageDown、Delete（删当前首条）、Enter（粘贴当前首条）。
- 开关/设置：`clipboardHistoryEnabled`（默认开）、`clipboardHotkey`（默认 `Ctrl+Alt+V`，注册为热键 id=3）；顶栏右键菜单含打开/清空未固定/暂停记录；控制中心选项里新增开关；`syncClipboardListener()` 处理开关切换、退出时 `RemoveClipboardFormatListener` 并销毁弹层，隐藏 10 秒空闲后释放表面并清空缩略图缓存。
- 测试钩子（仅安全模式）：`WM_INSPECT w=42` 打开/切换剪贴板弹层，`w=43` 开关 `clipboardHistoryEnabled`，`w=44` 在安全回归里设置搜索词并重绘。诊断字段：`clipboardWindow/clipboardOpen/clipboardCount/clipboardPinned/clipboardBytes/clipboardPage/clipboardQuery/clipboardReceived/clipboardEvicted/clipboardEnabled/clipboardHotkey/clipboardListener/clipboardHotkeyRegistered/clipboardEdit/clipboardError/clipboardHitX/clipboardHitY`。
- 验证：原生 `--self-test` **98 项通过**（+13：单行预览截断、分页/页钳制、DIB 解析/非法拒绝/像素偏移、固定优先淘汰、过滤排序、重复查找、图片同哈希去重）。
- 实机验证（真实剪贴板写入 + DPI 感知的真实鼠标与热键）：
  - `Clipboard.SetText` 两次 → 历史自动记录两条文本（id 1、2），无重复；
  - 通过 `CF_DIB` 写入 64×48 32bpp 渐变图 → `3.bmp` 生成、历史记图片条目，弹层中缩略图正确显示；
  - 用真实鼠标点顶栏「剪贴板」打开弹层、点第一条图片的 ★ → `pinned=true` 并持久化；点文本 B → 写回、弹层关闭、不产生回环；热键打开后点「清空未固定」→ 仅剩固定图片；再点删除 × → 条目清空且 `3.bmp` 被移除（`history.json` 仅剩空列表）；
  - 再次写入新文本 → `id=4` 正常重新记录，`clipboardCount=1、bytes=50`；
  - 注意：本机为 150% 缩放，剪贴板弹层在 DWM 下按物理像素 606×792 渲染，逻辑坐标 404×528；测试中确认 WM_LBUTTONDOWN/UP 的 lParam 用逻辑坐标、真实鼠标用物理坐标。测试完成后剪贴板里保留了测试文本「剪贴板历史测试-A …」，历史里保留了 1 条正式版回归文本，未提交 git。
### 7.4 剪贴板搜索框不显示输入字符（已修复）

- 现象：打开剪贴板弹层后搜索框无法显示键入的字符。
- 根因：剪贴板弹层（kind=13）原先用 `WS_EX_NOREDIRECTIONBITMAP` 创建（DComp swapchain 直接合成），而启动台/仓库面板（kind=2）创建时显式 `ex&=~WS_EX_NOREDIRECTIONBITMAP` 并加 `WS_CLIPCHILDREN` 重定向子窗口——写入代码时漏了这个关键区别。无重定向位图使父窗口成为纯 DComp 表面，子 EDIT 永远画不出来（EDIT 实际存在、有焦点、有文本，但屏幕不可见）；这就是“输入字符不显示”的原因。
- 修复：`main.cpp` 的 `create()`：`if(w.kind==2||w.kind==13)ex&=~WS_EX_NOREDIRECTIONBITMAP;`，窗口样式 `WS_POPUP|((w.kind==2||w.kind==13)?WS_CLIPCHILDREN:0)`；`clipboard_history.inc` 的 `toggleClipboardPanel()` 创建窗口去掉 `WS_EX_NOREDIRECTIONBITMAP`（同面板）；同时去掉 kind=13 的 DWM backdrop（与面板一致，改用 `s.glass` 半透明绘制，搜索框背景为 EDIT 原生白底）。
- 实机验证（DPI 感知、150% 缩放、正式二进制）：修复后热键/顶栏按钮打开弹层，EDIT 以 540×46 物理像素显示、焦点在 EDIT；真实 SendInput 键入 `kdocs` → EDIT 显示 `kdocs`，`clipboardQuery=kdocs`，列表过滤到仅剩那一条 kdocs 链接；清空后键入中文 `水厂` → EDIT 显示 `水厂`，`clipboardQuery=水厂`，列表过滤到仅剩那条长文本；点击关闭按钮正常收起。
- `--self-test` 98 项仍全过。
### 7.5 剪贴板搜索框在用户环境仍不可见 → 改为 DComp 自绘搜索栏（2026-12-19 上午）

- 第二次反馈：远程/实际使用中搜索栏看起来是透明的、直接透出下层内容，看不到光标和输入。
- 进程/状态实测：用户机器上 08:30 起日志多次出现 `remote compatibility enabled/disabled`（约每 2 分钟切换一次，疑似远控/注入输入），该时段我们机器上无法复现：本地重启后原生 EDIT 文本、焦点都正常（`EditText=kdocs`），截图也显示白底输入框。说明 `WS_EX_NOREDIRECTIONBITMAP`+`WS_EX_TOOLWINDOW`+EDIT 子窗口方案在不同远控/会话合成路径下并不可靠，不能再依赖原生子窗口重定向。
- 修复（彻底移除原生 EDIT 子窗口）：剪贴板搜索框改为画在 DComp 表面上——`drawClipboardPanel` 内绘制浅色圆角底、边框、13px 文字、末尾细竖光标；`WM_CHAR` → `clipboardChar()` 处理字符/退格（≤120 字符），`clipboardKey` 的 Backspace/Delete 空查询时删搜索字符，`WM_COMMAND`/EDIT 分支删除；`toggleClipboardPanel` 不再创建 EDIT（`clipEdit` 恒为空），并新增：若检测到窗口带玻璃后端（旧版残留）则重建窗口、`AttachThreadInput` 重试 `SetForegroundWindow`、`SetFocus(clipboardWindow.h)`。弹层仍是普通透明 DComp 表面，不依赖任何子控件重定向，也不再需要 `~WS_EX_NOREDIRECTIONBITMAP` / `WS_CLIPCHILDREN`（保留兼容无害）。
- `render.h` 新增 `Surface::measureText()` 用于长查询尾部裁剪与光标 X 定位（删除了闪烁周期逻辑，光标稳定显示；避免静态清零）。 
- 验证：`--self-test` 98 项通过；正式部署哈希 `9A572CF636DDDD44…`；DPI 感知真实点击顶栏打开弹层 → 窗口无子控件 → SendInput 真实键入 `kdocs` → 截屏搜索框白底清晰显示 `kdocs|`、列表只剩 kdocs 链接；真实退格 5 次回空 → SendInput 输入中文 `水厂` → 截屏显示 `水厂|`、列表只剩那条长文本；点击右上 × 关闭成功（远程兼容模式反复激活期间同样正常）。测试后状态 `open=False`，任务栏 `HIDDEN`、工作区正常。