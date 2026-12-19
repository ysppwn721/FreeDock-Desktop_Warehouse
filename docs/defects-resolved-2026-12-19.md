# 缺陷清单修复报告（2026-12-19）

对应 `docs/feature-research-2026-12-18.md` §4「待处理（按优先级）」逐项处理。本轮优先修复缺陷，不改动已经验证过的半透明面板、剪贴板自绘搜索框、资源/媒体等交互设计。

## 1. 虚拟桌面窗口混入（已确认/已覆盖 + 本次复核）

- `native/main.cpp::listTasks(bool currentDesktopOnly=true)` 在唯一的任务枚举入口中通过 `IVirtualDesktopManager::IsWindowOnCurrentVirtualDesktop` 过滤非当前虚拟桌面的窗口；Dock 运行项、角标、悬停预览、窗口总览、任务进度聚合及顶部「显示桌面」全部消费该枚举结果（`interaction.inc:83`、`overview.inc`、`merge`）。
- `refreshTasks()` 将设置 `showAllVirtualDesktops` 反向传入 `listTasks(!all)`；设置默认 `false`，可在「设置」中切换「显示其他虚拟桌面的窗口」。前台事件与定时刷新均会重算，切换虚拟桌面后任务列表随之更新。
- 本次复核确认无其他绕过 `listTasks` 的直接 `EnumWindows` 应用枚举路径。

## 2. 「常用应用」统计/评分偏差（已统一入口 + 补自检）

- `native/main.cpp::recordAppLaunch(path)` 是唯一写入 `lastOpened` 与 `appLaunchCounts` 的位置。
- `native/launchpad.inc::openInstalledEntry()` 原本重复内联计数，现改为调用 `recordAppLaunch(e.path); save();`，与 Dock 激活回退（`activateApplication`）、Dock 新实例（`openDock`）、桌面仓库（`openEntry`）统一。
- `appFrequentScore()` 使用 `vaultmeta::frequentScore(count, lastOpened, now)`：`1 + ln(1+次数) × 0.5^(距今天数/10)`，带 10 天半衰期指数衰减，次数取对数平滑；仍对所有别名汇总次数、取最新 `lastOpened`。
- 新增自检断言：20 天前同次数热度低于当前；当前同时间 10 次高于 1 次。

## 3. 高 DPI / 多屏任务栏几何判断（原生 + C# 助手同时修复）

- `native/shell_taskbar.h::shellTaskbarOnscreen()`：
  - 仍要求任务栏窗口未 cloaked、与任务栏所在显示器区域有交集；
  - 固定 `>4px` 阈值改为按任务栏窗口 DPI 缩放：`max(6, round(8 × dpi/96))`，并按任务栏长边方向选择短轴厚度（横向任务栏用可见高度、纵向任务栏用可见宽度）。
  - 250% 缩放时 2-DIP 自动隐藏激活条为 5 px，原实现误判为「在屏」→ Dock 永久让位；新阈值 `8×2.5=20px`，5 px 激活条判为收起，真正展开的任务栏（≥20 px 厚）正常判定，Dock 恢复。
- `app/tools/DesktopIcons.cs::TaskbarOffscreen()`：
  - 不再用主屏 `GetSystemMetrics(0/1)` 比较，改为 `MonitorFromWindow(tray, MONITOR_DEFAULTTONEAREST)` + `GetMonitorInfo` 的任务栏自身显示器工作矩形；
  - 与原生一致的 DPI 缩放短轴厚度判断（`GetDpiForWindow`），同时正确处理副屏/竖置任务栏与高缩放。

## 4. `native-tray open` 偶发 `NO_FLYOUT` 静默失败（改进体验）

- 助手仍保留 3 次点击 + 每次最长 1500ms 的等待策略、`NativeTrayFailRestore` 恢复现场；
- `native/shell_session.inc` 打开回调失败时不再静默关闭：
  - `NO_FLYOUT` → Dock 上显示 4 秒提示「系统托盘未能自动展开，请再点一次托盘图标」；
  - `NO_BUTTON` → 「暂未找到隐藏的托盘图标，请在任务栏设置里让图标显示出来」；
  - `NO_TRAY` / `NO_TRAY_DOCKED` → 「系统任务栏暂未就绪，请稍后再点一次托盘图标」。
- 提示通过现有 Dock toast 显示，随关闭流程 Dock 恢复后可见；不改变托盘打开成功路径。该失败提示分支无法在自动回归中稳定诱发，已通过代码审查与编译；真实 `native-shell-regression.ps1` 中 `real native overflow opens` / `real Explorer flyout is visible` / shutdown 清理路径全部通过。

## 5. 显示/唤醒恢复工作区回落（改为等待 AppBar 真正生效）

- `native/main.cpp::syncSystem(bool completeRecovery=false)`：worker 完成 `topbar-reserve` / `workarea-full` / `tray-host` 等请求并校验结果后，才在主线程调用 `completeDisplayRecovery(serial)`。
- `native/display_recovery.inc::finishDisplayRecovery()`：不再在队列派发 `syncSystem()` 后立即调用 `completeDisplayRecovery()`；安全模式/未初始化时才直接完成；正常路径设置 `recoveryWaitingSince=now()` 并保持 `recoveryInProgress=true`，等真正同步完成后再恢复窗口与结束恢复态。
- 容错：`tick()` 中若 `recoveryWaitingSince` 超过 6 秒仍未完成（助手卡死、响应丢失），自动记录日志并调用 `completeDisplayRecovery(recoverySerial)` 恢复窗口；`suspendDisplay()` / `scheduleDisplayRecovery()` 重置等待计时。`completeDisplayRecovery()` 增加 `!recoveryInProgress` 幂等保护，防止迟到回调重复执行。
- 保留原有恢复统计与任务栏安全判定逻辑；`native-shell-regression.ps1` 覆盖 synthetic power resume、`systemSyncs` 增量、工作区/窗口帧稳定等断言。

## 6. 注释与文档常量统一

- `native/main.cpp` 快照预算注释由 `<=16 MiB` 更正为 `<=32 MiB`（实际 `snapshotBudget=32*1024*1024`）。
- 本次复核确认代码中已无其他相同注释冲突。

## 验证汇总

- 原生主程序最终编译成功并部署：`app/bin/DesktopVault.exe` SHA-256 `3F2C5C0BD6DBC50DDB859445C8C4F52BFB592721B09CD6CF0B453A690B44847B`。
- C# 助手最终编译成功并部署：`app/bin/DesktopIcons.exe` SHA-256 `8C4C144F82CDB213…`。
- `DesktopVault-next.exe --self-test`：**116 项通过**（新增热度衰减两条断言；原 114 项全部保持通过）。
- `tools/native-shell-regression.ps1`（经清环境 Node 包装器）：**56 passed / 0 failed**，`overlaps=0, workChanges=0, frameChanges=0`，包含真实 Explorer 托盘展开、shutdown 清理、远程兼容/任务栏互斥、合成恢复与工作区稳定等断言。
- 部署后正式实例 PID 35284（重启后由回归脚本重新拉起 PID 12532，同版本二进制），`initialized=true, displayRecovery=false, displaySuspended=false, taskbarOnscreen=false, failures=0`。
- 本轮未提交 git。

## 说明与边界

- C# 助手 `TaskbarOffscreen` 的高 DPI/多屏新阈值只完成编译和常规回归；本机只有单主屏 150% 场景，尚未在 250% DPI 或副屏实机上分别复现上述极端分辨率组合（逻辑与原生一致，均由 `GetDpiForWindow`/自身显示器计算）。
- `NO_FLYOUT` 提示分支属于失败后的兜底 UX，自动测试未强制诱导该偶发失败；成功路径已由回归覆盖。
- 虚拟桌面切换未在本机会话实际操作（不干扰用户桌面），结论基于唯一枚举入口的代码审计与已有参数贯通验证。
