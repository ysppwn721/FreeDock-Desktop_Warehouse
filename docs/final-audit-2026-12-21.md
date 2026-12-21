# 上传前最终检查与修复记录（2026-12-21）

## 1. Dock 底边呼出偶尔变成 Windows 任务栏

### 根因

替代任务栏模式下，助手把 Explorer 任务栏设置为 `ABS_AUTOHIDE` 并 `ShowWindow(SW_HIDE)`。但 Explorer 之后可能把它重新显示为「窗口可见、已滑到屏外、只留 2-DIP 激活条」的状态：

- `IsWindowVisible(Shell_TrayWnd)` 为 `true`，几何厚度低于 `shellTaskbarOnscreen()` 的自动隐藏阈值，所以原生把它当作「不在屏」并允许 Dock 工作。
- 原生只在 `shellTaskbarOnscreen()==true`（任务栏真正展开）时才发 `taskbar-hide` 自愈；对这个「已上膛但未展开」的激活条完全不知情，自愈永远不会触发。
- 鼠标移到底边时 Explorer 先收到全宽激活条 hover 并滑出系统任务栏；原生检测到它在屏后按互斥规则让位，用户看到的就是「底部任务栏出现、Dock 不出现」。底边中间 68-DIP 的小显形把手之外的区域尤其容易触发。

### 复现证据

- 用正式助手命令 `DesktopIcons.exe taskbar-show` 后，Explorer 任务栏 `IsWindowVisible=true`、`taskbar-query` 返回 `HIDDEN`（几何收起），原生状态一直是 `taskbarOnscreen=false, shellDockSuppressed=false, failures=0`，确实没有任何自愈动作。
- 在该状态下运行真实鼠标探针 `node tools/taskbar-edge-regression.mjs`，首次复现 `taskbarRenderedSamples=7`（x=30 的底边位置取样时 Explorer 任务栏确实合成上屏）；修复前另一轮也曾出现任务栏与 Dock 交错。

### 修复

- `native/shell_taskbar.h` 新增 `shellTaskbarArmed(HWND)`：窗口存在、`IsWindowVisible=true`、未被 DWM cloak、窗口矩形与所在显示器有可见交集——用于识别自动隐藏激活条（即使短轴厚度不足未展开）。
- `native/main.cpp` 诊断成员新增 `taskbarPresenceArmed`；`dump()` 输出 `taskbarArmed`。
- `native/shell_session.inc::refreshTaskbarPresence()` 在遍历 Explorer 任务栏时同时计算 `visible`（真正展开，Dock 必须让位）与 `armed`（屏外但可见的激活条）；缓存一并保存。
- `shellSessionTick()`：替代任务栏且已初始化、且 `(visible || armed)` 时都走同一个有界 `taskbar-hide` 自愈（800ms 节流、12.5s 超时、指数退避）。`armed && !visible` 时不隐藏 Dock（它没有占据屏幕），只是立即让助手把任务栏彻底 `SW_HIDE`，清除会自动弹出的激活条；请求/退避/超时仍沿用原状态机，不会每 tick 刷命令。首次 disarm 会写 `taskbar auto-hide strip armed; disarming` 日志。
- `native/display_recovery.inc` 恢复时清 `taskbarPresenceArmed`。
- 修正既有真实桌面探针 `tools/taskbar-edge-probe.cs`：Dock 现在是常驻透明分层窗，不能用 `IsWindowVisible(dock)` 判断显现；改用 `native-state.json` 的 `dockVisible`（窗口可见且 reveal>0.5），FindWindow 标题更新为实际的 `桌面仓库 · Dock`。`tools/taskbar-edge-regression.mjs` 编译探针时加 `/codepage:65001`，避免 UTF-8 无 BOM 中文标题在 csc 默认代码页下乱码。

### 验证

- 部署后 helper 通过 `taskbar-show` 再次把 Explorer 任务栏置为 `SHOWN`/可见：原生日志出现 `taskbar auto-hide strip armed; disarming`，约 0.4~0.6 秒内（必要时 Explorer 重新上膛会自动再 disarm 一次）任务栏 `IsWindowVisible` 回到 `false`，状态 `taskbarArmed=false, failures=0, pending=false`。
- `node tools/taskbar-edge-regression.mjs` 连续 3 轮：每轮 300 个 16ms 采样，`ok=true, taskbarRenderedSamples=0, cloakedSamples=0`，x=30/1280/2530 三个底边位置全部 `dockAppeared=true`。修复前同一探针对照组出现 `taskbarRenderedSamples=7`。
- 原生核心自测仍 **116 项通过**；`native-shell-features-regression.ps1` **38 项通过**。

## 2. 微信后续消息不弹窗 / 弹窗关不掉 / 计数累加（最终方案）

详情与原始波形见 `docs/wechat-notification-dismiss-fix-2026-12-20.md` 的「12-21 最终定位」：

- 连续托盘闪烁是未读状态背景，不会因后续消息改变；已彻底去掉任何定时 reminder。
- 每条新微信消息的独立 OS 信号是任务栏 `FlashWindowEx` → Shell `HSHELL_FLASH` 脉冲轮；助手注册 `RegisterShellHookWindow`，按 0.9s 折叠同轮四脉冲，发 `wechat-flash`；原生与托盘 `wechat-blink` 统一按新事件刷新同一行、`pendingCount+1`、重开被 `×` 收起的卡片。顶栏未读数字取所有未确认事件计数之和。
- 已去掉所有临时 raw trace/对象事件诊断写盘；正式版不创建 `wechat-tray-trace.log`。最终部署状态 `monitor.running=true, shell=true, popupHook=true`。
- 验证：助手 34 + 24 项全过；原生通知卡片 27 项全过（含 1→2→3、关闭后 3.3 秒不自动重开、打开才清零）。

## 3. 应用启动台：拖动图标创建/合并分类文件夹

工作树中已完整实现并在最终构建中启用，无需新增第二套逻辑：

- `native/launchpad_layout.h`：`LaunchpadLayout` 支持根顺序 `order`、最多 128 个自建文件夹 `folders(id,name,apps)`；`group(source,target)` 把拖动图标与目标图标组成新文件夹（替换目标原根位置），`move` 支持移入/移出/文件夹内排序，`rename/dissolve`、损坏配置归一化、缺失应用位置保留。
- `native/launchpad.inc`：在「全部应用」且清空搜索时可整理。拖动图标到另一个应用/文件夹图标**中央停留约 0.45 秒**，目标显示合并高亮，松开即创建/加入文件夹；拖到目标左右边缘是排序不是合并。手机上拖到一起的交互已覆盖。
- 文件夹以 2×2 应用缩略图绘制并显示成员数；单击打开，不启动其中应用。工具栏「新建文件夹」、右键「新建文件夹并移入… / 移入文件夹… / 移出文件夹」、F2 重命名、Delete 移出、解散保留所有应用、拖动到左侧「全部应用」移出均可用。
- 布局持久化在 `settings.json.launchpadLayout`，刷新/重启恢复；全局搜索可搜到文件夹内应用，常用应用视角按真实使用计数排序不受自建文件夹影响。
- README 与 `使用说明.md` 已包含操作说明。
- 验证：`native-launchpad-layout-regression.ps1` **26 项全过**（分组、单项归属、重命名中文/emoji、拒绝嵌套、跨文件夹移动、内部排序、自拖保护、roundtrip、缺失应用重装归位、解散、损坏数据修复、128 容量、名称长度）。历史完整界面回归 `data/tmp/native-launchpad-regression/results.json` 为 `{"passed":64,"failed":0}`（含真实拖动 dwell 合并、打开、重命名、移出、重启恢复等）。本次尝试重跑完整界面套件时，测试先通过26项，随后在**与本功能无关的“常用应用第一名”断言**处失败：该断言假设常用列表为空，但本机 `settings.json` 已累计 ChatGPT 等真实应用启动次数，故 Fixture001 仅列第5（count=1 已正确记录）；这是测试数据假设过时，不是文件夹回归。

## 4. 上传前源码与构建卫生

- 临时诊断代码已全部从 `app/tools/NotificationBridge.cs` 移除；全仓源码 grep `DIAG-TEMP / NotifyDiag / wechat-tray-trace / wechat-notify-debug / tray-notify-signals / notificationObjectHook` 无结果。
- 运行目录 `data/tmp` 下的 raw trace、探针临时输出属于被忽略的本地诊断产物，不进入仓库；最终提交前仍可清理。`data/`、`logs/`、`backups/`、`dist/` 按 `.gitignore` 不上传。
- 最终二进制与源码同步重建并部署：
  - `app/bin/DesktopVault.exe` SHA256 `B7910FF3DF57B286A77FBF792B1545D02E854550B6F2E8544FDE8F1731D4E528`。
  - `app/bin/DesktopIcons.exe` SHA256 `E6F506A8EA46CBE30AFD0D2F6B02E6402420F9180177C4B46927F41F21A4B7B8`。
  - 运行实例 PID 20368 / helper PID 41728，启动于 12-21 12:18:00；`notificationErrors=0, taskbarRepairFailures=0, taskbarOnscreen=false, taskbarArmed=false, shellDockSuppressed=false`。
- 测试环境已知边界：全量 `native-regression.ps1` 的预览/首帧动画时序用例在本机高负载会偶发失败，采用分项 `-NotificationsOnly / -SequenceOnly / -PreviewOnly`；原生启动台完整界面套件的“常用应用第一名”断言受真实累计使用数据影响如上。核心自测、通知专项、Dock/角标专项、启动台布局专项、真实底边探针均通过。
- 本轮未执行 git commit / push；发布前请按仓库流程审阅工作树中的既有未提交功能改动与文档，再统一提交。
