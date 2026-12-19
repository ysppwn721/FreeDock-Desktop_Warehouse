# Dock 稳定性与常用功能修复（2026-11-05）

保持现有浅水蓝玻璃主题，沿用项目的 Electron、Win32 与常驻助手架构，没有新增 npm 依赖。本轮按 MyDockFinder 常用操作补齐拖拽固定、排序、长列表浏览与托盘模式入口，不代表完整复刻其全部功能。

## 修复内容

- **任务栏误识别**：托盘宿主与 Explorer 都有 `Shell_TrayWnd` 类窗口。独立助手进程过去只排除自己的宿主句柄，会误选另一进程的零尺寸窗口。现在按 Windows Shell 的进程身份选择真实任务栏；查询、隐藏、工作区和托盘操作共用这一选择逻辑。
- **定位与显隐抖动**：原生定位增加 70ms 防抖并丢弃过期请求；原生托盘打开期间取消定位；显现动画期间保留命中宽限，避免渲染层初始区域延迟造成立即收起。任务栏异常需持续确认后才自愈，避免短暂动画触发工作区反复重置。额外监听 Windows 对工具窗口的外部移动：实际位置偏离时重新执行原生定位，不能仅因上次布局请求相同而跳过纠正。
- **弹层底边与显示器**：弹层加高、缩回以 Dock 所在屏幕为基准，窗口底边固定；跟随光标时更新跨屏位置，弹层和菜单期间锁定所在屏幕。窗口列表的坐标改用 Dock 变换后的包含块，避免短 Dock 上偏移。
- **拖拽固定**：支持资源管理器中的文件、文件夹和快捷方式；运行应用可拖入固定区，固定项可调整顺序。立即提取图标，按 Windows 路径大小写规则去重；自己放到自己上方保持原顺序。拖拽期间保留交互，结束或隐藏时清理状态。
- **长 Dock 浏览**：竖向滚轮滚动应用区域，拖到应用区两端自动滚动。
- **托盘模式**：设置中可直接选择原生、浅水蓝面板或实验宿主；清理旧缓存并按顺序启停宿主，过期结果不能覆盖新模式。
- **窗口与键盘交互**：窗口预览图片持续更新并复用截图缓存；系统控制的投影、截屏只触发一次；键盘模式的 Esc 先关闭弹层，再退出模式，关闭弹层后继续保留键盘焦点。选中其他应用窗口后释放 Dock 焦点。
- **设置健壮性**：空或无效的设置补丁不再在保存后抛异常；恢复默认覆盖新增 Dock 选项。
- **底边呼出时 Windows 任务栏一起出现**：Dock 显示事件会刷新未读提醒，旧助手为了读取隐藏任务栏的 UIA 按钮树主动执行 `ShowWindowAsync(SW_SHOWNA)`，再尝试用 DWM cloak 遮住。本机该跨进程 cloak 返回 `0x80070005`，实际仍会显示任务栏。现改成只读取一次当前按钮树，移除未读查询中的显示、隐藏、焦点、工作区及 Shell 浮层操作；不可读时保留原有提醒并退避。
- **最大化窗口底部留白、屏幕边框上下跳**：实验托盘宿主只转发 `dwData == 1` 的图标包，丢弃了 AppBar 控制包和查询回复。即使选对真实任务栏句柄，`SHAppBarMessage` 仍会经过同名宿主，导致自动隐藏设置无效、工作区被 Explorer 抢回，再被自愈反复扩展。现转发所有 `WM_COPYDATA` 并保留非图标包的真实回复，只解析图标包。保存原工作区时不再提前广播整屏；AppBar 状态或工作区相同则跳过设置，工作区自愈只修复工作区。

## 验证

```powershell
node test/index.js
node tools/dock-regression.mjs
node tools/dock-frames.mjs --label=repair --idle=10000 --move=10000 --bench=1000 --check-ui --attempts=1
```

本机验证：56 项单元测试、14 项隔离回归通过。隔离回归连续开关托盘面板 5 次，原生窗口底边保持不变；通过原生助手故意上移窗口后，也能自动恢复。还覆盖真实 IPC 的路径校验、图标与持久化，以及实际 dock.js 的拖拽、键盘、滚轮、预览和系统按钮事件。投影/截屏等操作用记录调用的模拟桥验证，避免触发真实系统动作。托盘面板使用夹具，不以夹具耗时代表系统托盘冷启动速度。

最终性能采样为 14 个应用条目，空闲和鼠标扫动各 10 秒：两段帧间隔 p95 均为 4.3ms，扫动最大 41.7ms，超过 50ms 的帧和长任务均为 0；1000 次放大计算平均 0.0093ms。该数据只代表本机本次采样。截图保存在 `data/tmp/dock-repair-shots/`，性能原始输出保存在 `data/tmp/dock-repair-performance.json`。

替换实际助手后，还在用户原有 `host` / 替代任务栏模式下重复撑高、缩回 5 次，再每秒采样停留 20 秒；采样底边变化在 2 DIP 内（缩放舍入），未再停在任务栏上方。原始结果在 `data/tmp/dock-repair-live.json`。这是有界采样，不代表对所有 Windows 动画中间帧或长期使用的保证。

新增真实桌面底边回归：

```powershell
node tools/taskbar-edge-regression.mjs
node tools/taskbar-edge-regression.mjs --state
```

该测试要求原应用处于替代任务栏和自动隐藏模式，主面板及弹层已关闭。它将真实鼠标移到底边左、中、右，每处以约 16ms 间隔采样 100 次，核对真实 Explorer 任务栏的可见标记、DWM 遮蔽状态和屏幕相交范围，并确认 Dock 确实出现；结束后恢复鼠标位置。它不点击、不改设置，也不显示或隐藏窗口。隔离测试不能覆盖这个 Windows Shell 问题。

修复前 300 次采样中任务栏可见 29 次；安装新助手后，以及手动显示/隐藏任务栏、打开并关闭原生托盘后，两轮各 300 次采样均为 0，三个位置均成功唤起 Dock。手动显示任务栏能够正常恢复，原生托盘能够打开且关闭后恢复隐藏及完整工作区。原始结果见 `data/tmp/taskbar-edge-before.json`、`data/tmp/taskbar-edge-after.json`、`data/tmp/taskbar-edge-after-tray.json`。

另将本项目主进程强制结束，等待看门狗退出后，确认 Explorer 任务栏恢复可见且未被 DWM 遮蔽（`data/tmp/taskbar-edge-watchdog.json`）；之后以正常启动参数重启应用。

补充持续工作区回归（原应用开启替代任务栏，关闭主面板和弹层）：

```powershell
node tools/workarea-stability-regression.mjs --rehide
node tools/workarea-stability-regression.mjs --enter
```

该测试显示一个可自动关闭的最大化测试窗口，42 秒内依次把鼠标停在屏幕内部、底边中间及底边右侧，直接采样监视器工作区、DWM 窗口边框和 Dock 底边，并统计工作区广播。`--rehide` 还在采样期间重复执行两次隐藏任务栏，以检测恢复操作是否引发无效重排。结束后恢复鼠标和此前的前台窗口。

`--enter` 是 7 秒切换测试：先用 `app/bin/DesktopIcons.exe taskbar-show` 恢复任务栏，再运行该命令；它在已有最大化窗口的情况下进入替代任务栏模式，并检查旧窗口能否从 1528 扩展至 1600。该项已通过，结果见 `data/tmp/workarea-existing-maximized.json`。测试窗口若被手动最小化或还原，会返回 `interrupted:true`，不能当成工作区稳定性结论。

修复前工作区在 1528/1600 之间切换 13 次，最大化测试窗口底边一直停在 1528，Dock 底边跳变 8 次。修复后工作区、最大化窗口底边均保持 1600，位置变化、留白采样和工作区广播均为 0，两次重复隐藏成功。原始结果见 `data/tmp/workarea-before.json` 和 `data/tmp/workarea-after.json`。此前 1.6 秒底边采样只能检查任务栏闪现，不能证明最大化窗口能铺满屏幕，现由这个持续测试补足。

## 边界

本机实测为单屏 2560×1600、150% 缩放。多屏和负坐标的几何逻辑有单元覆盖，跨屏实机、混合 DPI、Explorer 重启及不同显卡驱动仍需对应设备验证。Windows 原生托盘仍需临时显示任务栏；实验宿主对不响应 `TaskbarCreated` 的应用仍有原有兼容性限制。

未读提醒依赖 Windows 提供现有 UIA 按钮树。隐藏任务栏或全屏时可能不可读，保留已有红点，但新的提醒不保证即时更新；后台读取不会为此唤起任务栏。

源码修改后须编译助手并重启应用：

```powershell
app\tools\build-desktop-icons.cmd app\bin\DesktopIcons-next.exe
powershell -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapExe
```

重启脚本将旧助手备份到 `data/tmp/DesktopIcons-prev-*.exe`。用户原有收藏、分组与固定项不通过回归实例修改。

## Dock 与系统任务栏同时出现（2026-12-18）

- **互斥判定**：任务栏替代模式（`dockReplaceTaskbar`）下，只要 Explorer 的真实任务栏在屏，Dock 就让位，不再因远程兼容模式、临时托盘会话或自愈重试次数而例外（`dockMustYieldToTaskbar`）。远程兼容/RustDesk 会话仍保持 Dock 常驻，但不会与系统任务栏同屏。
- **远程模式不再漏检**：`updateRemoteMode` 进入远程兼容模式时主动刷新任务栏句柄与在屏状态，任务栏可见就不显示 Dock，避免先闪出再收起。
- **窗口句柄失效即刷新**：`refreshTaskbarPresence` 发现缓存的 Explorer 任务栏 HWND 已销毁时立即重新枚举，不必等 1.6 秒周期。
- **不再永久降级共存**：隐藏请求失败或超时只记录次数并退避重试（800ms 起、上限 8s）；超时判定从 3.5 秒放宽到 12.5 秒，适配 Win11 任务栏滑出与助手排队耗时。迟到的响应不会覆盖较新的请求结果。`taskbarRepairDegraded` 仅保留为诊断字段，始终为 false。
- **诊断字段**：原生状态文件新增 `taskbarOnscreen` 与 `taskbarRepairAfter`（距离下次重试的毫秒数）。

验证：`app\bin\DesktopVault.exe --self-test` 43 项通过（含互斥、响应解析、退避断言）；`tools\native-shell-regression.ps1` 真实 Explorer 托盘生命周期 51 项通过、1 项受 Windows 前台限制跳过，Dock/任务栏重叠 0 次。已通过 `tools\restart-app.ps1 -SwapNative -SwapExe` 切换正式程序。
## 任务栏互斥第二轮加固（2026-12-18 晚）

第一轮只把 `shellSessionTick` 的让位条件改严；实机继续检查后发现仍有多个绕过它的入口，以及检测面上的空窗。本轮逐项补齐：

- **不再无条件显示 Dock**：`init()` 启动时不再直接 `ShowWindow(dock)`；`reconcileDisplays()` 多屏重建时先用 `refreshTaskbarPresence(now(),true)` 判断任务栏是否在屏；`completeDisplayRecovery()` 改为先按实时任务栏状态重算 `shellDockSuppressed` 再决定显示/隐藏（原先它强制 `shellDockSuppressed=false` 后直接显示 Dock）。`updateRemoteMode` 同步使用新的让位判定。
- **恢复期间不再停止监测**：`tick()` 在 `recoveryInProgress` 时仍调用 `shellSessionTick()`（原先直接 return，0.3~2.5 秒的恢复窗口内任务栏重现无人处理）。
- **启动/初始化前就让位**：`replace` 判定不再依赖 `initialized`；初始化握手完成前若设置了任务栏替代且系统任务栏在屏，Dock 不显示，`taskbar-hide` 请求等 `initialized` 后再发。
- **任务栏身份识别不再只信 `GetShellWindow()`**：Explorer 重启的间隙 `GetShellWindow()` 可能短暂为 NULL，旧逻辑会得到空列表并认为任务栏不存在。新增 `explorerProcess()`（按进程映像名 explorer.exe 判定）与 `explorerTaskbars()` 的回退枚举；`explorerShellPid()` 在 shell 句柄为空时也从任务栏窗口反查。
- **事件驱动即时让位**：新增全局 `EVENT_OBJECT_SHOW` WinEvent 钩子 `taskbarShowHook`；Explorer 的 `Shell_TrayWnd`/`Shell_SecondaryTrayWnd` 重新显示时立即 `WM_TASKBAR_SHOW` → `externalTaskbarShown()` → 当场 `hideDockForShell()` 并进入 `shellSessionTick()`。不再等 16~80ms 定时器。钩子只对类名匹配且进程映像为 explorer.exe 的窗口生效。
- **450ms 让位宽限**：任务栏刚从屏上消失后的一小段时间仍保持 Dock 隐藏（`dockYieldUntil`，`TaskbarYieldGraceMs=450`），防止 Explorer 再次拉起任务栏时两栏交替闪现；正常设置切换/原生托盘打开期间不延长该宽限。状态文件新增 `dockYieldMs`。
- **Dock 可见时保持 16ms 心跳**：`fast` 条件加入 `screen().reveal>0.01f || screen().revealTarget>0.01f`，Dock 悬停/常驻期间用 16ms 轮询，不再在 80ms 间隙里让任务栏先出现。
- **助手端隐藏更确定**：`ApplyTaskbar("hide")` 在 `ShowWindow` 后最多等 900ms（20ms 步进）直到 `IsWindowVisible` 连续 4 次为 false 才返回 `HIDDEN`；已隐藏时不额外等待。副屏任务栏枚举也按主任务栏的 Explorer PID 过滤，避免误伤同名窗口。
- **测试钩子**：`WM_INSPECT` 在 `DESKTOP_VAULT_SHELL_FIXTURES` 环境下新增 `w=25`（真实实例的 remoteFixture 开关，仅测试用），`tools/native-shell-regression.cs` 追加 5 项远程兼容模式断言。

验证（2026-12-18 晚）：

- `DesktopVault-next.exe --self-test`：43 项通过。
- 真实 Explorer 任务栏生命周期回归（扩展后）：**56 项通过、0 失败**；`overlaps=0, workChanges=0, frameChanges=0`。新增通过项：远程兼容在系统任务栏隐藏时显示常驻 Dock、任务栏重新出现时 Dock 立刻让位、助手把重现的任务栏压回去、任务栏消失后常驻 Dock 回来、关闭远程夹具。
- 回归过程中观察到两次与本轮无关的旧有偶发：一次 `real native overflow opens` 返回 `NO_FLYOUT`（助手 UIA 真实鼠标点托盘弹层偶发失败），一次唤醒后工作区短时回落到 `{0,0,2560,1600}` 约 53 个采样（topbar AppBar 未及时重挂）。单独重跑均通过，已记录待后续单独排查。
- 已通过 `tools/restart-app.ps1 -SwapNative -SwapExe` 部署正式版；实机核对任务栏 `HIDDEN`、工作区 `top=45,bottom=1600`、`taskbarRepairFailures=0`。

剩余边界：任务栏替代模式默认假设 Windows 自带 Explorer 任务栏。第三方改壳工具若换掉任务栏进程/类名不在识别范围；250% 以上缩放或混合 DPI 下 `shellTaskbarOnscreen` 的固定 4px 激活条阈值需按 DPI 复核；多屏、远程会话、Explorer 重启的实机组合仍需逐项验证。