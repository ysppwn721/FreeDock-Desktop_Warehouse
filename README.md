# FreeDock & Desktop Warehouse（桌面仓库）

一个把 Windows 桌面「收拾干净」的小工具：**桌面图标分栏管理 + 底部 Dock 替代任务栏**。

> 状态：Windows 10/11 实机日常使用中，v1.2.1。仅支持 Windows。

## 功能

- **桌面图标分栏**：自动扫描桌面，按快捷方式 / 文件夹 / 文件 / 收藏 / 最近分组，支持搜索、自定义分组、拖拽整理
- **隐藏系统任务栏和桌面图标**，用底部透明 Dock 替代；滑到屏幕最底边才唤起
- **多显示器**：Dock 出现在光标所在那块屏的底部（设置里可固定到指定屏）
- **键盘操作**：`Ctrl+Alt+C` 进入键盘模式，`←/→` 选图标、`Enter` 打开、`↑` 展开窗口列表、`1–9` 切窗口、`Esc` 退出
- **Dock 多窗口**：悬停或点击图标，列出该应用的所有窗口（标题、最小化状态），点一条直接切过去，× 关闭
- **点击已运行图标 = 切到现有窗口**，不会重开；Shift + 点击才新开实例
- **托盘应用正确恢复**：QQ / 微信这类隐藏到托盘的应用，通过应用自己的托盘图标恢复，而不是用 `ShowWindow` 硬拉一个「看着在、点不动的僵尸窗口」；没有托盘图标的普通应用（例如 DevEco Studio）会跳过托盘那一步，不再白等 3 秒
- **自绘托盘面板**：Dock 右侧托盘按钮打开图标网格，点一项等于点一次系统托盘图标；冷开约 0.8 秒，之后 60 秒内直接出缓存（热开首项 ~1ms）
- **系统控制面板**：Wi-Fi / 蓝牙 / 飞行模式 / 深色模式 / 通知横幅开关、亮度、音量与静音、音量合成器、媒体上一首/播放/下一首、截屏、投影（Win+P）、锁屏、电池
- **外观与诊断**：强调色与玻璃不透明度可调（4 套预设）、应用内查看 `logs/main.log`
- **便携包**：`node tools/package-portable.mjs` 生成可直接拷贝运行的目录（可选 zip）
- **快照备份与回档**：整理前自动快照，可一键回滚
- 玻璃拟态界面，跟随系统壁纸（读不到时用内置渐变图）

## Dock 为什么不卡

Dock 是一个**透明、永远置顶**的窗口，压在屏幕底部。窗口越大、重绘越频繁，桌面合成器要干的活就越多，所以 v1.3 把这条链路上的浪费一项项掐掉了：

| 项目 | 改之前 | 现在 |
| --- | --- | --- |
| Dock 窗口高度 | 固定 460px（其中 3/4 是纯透明） | 收起时 200px 左右（按 Dock 实际高度算），弹出面板时才长到 720px |
| 图标放大镜 | 每帧每图标都 `getBoundingClientRect()`，14 个图标 = 14 次强制重排 | 几何缓存，鼠标移动只做算术：0.70ms → **0.009ms** |
| Dock 内容刷新 | 每 1.2 秒把 17 个条目的 base64 图标整串 `JSON.stringify` 比对（200~500KB） | 只比路径/标志/图标长度，内容没变就不发 IPC |
| 置顶提升 | 鼠标在 Dock 上时每 150ms 一次 `SetWindowPos(HWND_TOPMOST)` | 节流到 1.2 秒一次 |
| 窗口列表轮询 | 固定 1.2 秒一次，每次新起一个 .NET 进程 | 不再每个 tick 起进程（常驻助手）；空闲 2.6 秒一次、有面板时 1 秒一次 |
| 命中区域上报 | 每个事件都发，扫一圈几百次 IPC | 合帧 + 去重，扫动时 **0 次** |

真机实测（2560×1600 / 150%，Dock 可见状态下）笔电上：

- 空闲帧间隔 p50 4.2ms / p95 4.3ms，鼠标在 Dock 上来回扫 p50 4.2 / p95 4.3 / max 29ms，>50ms 的帧 **0**，长任务 **0**
- 14 个图标放大镜一轮 1000 次总耗时 8.8ms（平均 0.009ms/次）
- 托盘面板首开 882ms / 稳定 1.1s（瓶颈在系统弹层，不在渲染层），热开首项 1ms


## 快速开始

1. 准备 Electron 43.x 的 Windows 便携版，把 `electron.exe` 及其依赖放到 `runtime/electron/`（仓库不含 347 MB 的运行时）
2. 双击 `启动.vbs`
   - 启动器用 WMI 创建进程，所以不属于启动它的终端/IDE 的进程树，关掉终端不会把应用一起带走
3. 想恢复系统任务栏和桌面图标：双击 `紧急恢复桌面图标.cmd`

## 托盘面板是怎么工作的

Windows 11 没有公开的「枚举托盘图标」API，系统托盘里的图标只存在于任务栏那个「显示隐藏的图标」弹层里，而这个弹层平时是不渲染的。所以只能：

1. 需要时把任务栏临时显示出来，用 `DwmSetWindowAttribute(DWMWA_CLOAK)` 让它隐形（用户看不到闪烁）
2. 找到「显示隐藏的图标」按钮（UIA `AutomationId = SystemTrayIcon`）并 Invoke
3. 等弹层真的画完（连续两帧截图哈希一致），再读里面的 `NotifyItemIcon` 按钮，按格子裁剪像素、把弹层底色调成透明
4. 像素取不到时按顺序回退：注册表 `HKCU\Control Panel\NotifyIconSettings` 里 explorer 存的 `IconSnapshot` → 应用 exe 的图标 → 进程内上一次成功的图标
5. 关掉弹层，把任务栏恢复成隐藏，并把结果缓存 60 秒

点击托盘图标走同一条路径：能按名字命中就直接 Invoke（返回 `INVOKED`），只有弹层可见时才用坐标点击兜底。**不会用「把弹层挪到屏幕外再点坐标」这种会点到别处去的做法**——那正是老版本「点托盘图标却打开了别的东西」的原因。

一次冷读约 0.8 秒（大部分花在系统弹层的动画上），之后命中缓存是毫秒级。`app/bin/DesktopIcons.exe serve` 是常驻模式：主进程把命令逐行写进 stdin，省掉每条命令新起一个 .NET 进程的 80ms 开销。

## 构建 DesktopIcons.exe

窗口枚举、托盘、音量、任务栏控制都在这一个 C# helper 里（源码 `app/tools/DesktopIcons.cs`）：

```bat
:: 输出到默认位置 app\bin\DesktopIcons.exe
app\tools\build-desktop-icons.cmd

:: 或者输出到别处（正在运行的 exe 不会被覆盖）
app\tools\build-desktop-icons.cmd app\bin\DesktopIcons-next.exe
```

需要 Windows 自带的 .NET Framework 4.0 `csc.exe` 和 UIAutomationClient，产物会 `icacls /setintegritylevel High`（桌面图标是 High 完整性进程，助手也得是 High 才能操作它）。

改完 exe 或者主进程代码后重启应用：

```powershell
# 换掉正在运行的 exe 并重启（旧版备份到 data\tmp）
powershell -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapExe
```

托盘 CLI 契约见 [`docs/tray-api-v2.md`](docs/tray-api-v2.md)（`tray-list` / `tray-click` 的 JSON 字段、序号语义、兜底规则）。


## 目录

| 路径 | 内容 |
| --- | --- |
| `app/main.js` | 主进程：Dock 窗口、IPC、托盘/任务栏控制、备份调度、常驻助手 |
| `app/renderer/` | 主面板与 Dock 的界面（原生 HTML/CSS/JS） |
| `app/lib/` | 扫描、设置、备份、主题等逻辑 |
| `app/tools/DesktopIcons.cs` | Win32 / UIA helper 源码 + `serve` 常驻模式 |
| `docs/tray-api-v2.md` | 托盘 CLI 契约（JSON 字段、序号语义、兜底链） |
| `test/` | 单元测试，`node test/index.js` |
| `tools/` | 端到端、性能、回归脚本（见下） |

几个常用的开发脚本：

| 脚本 | 用途 |
| --- | --- |
| `tools/restart-app.ps1` | 重启应用，可 `-SwapExe` 换掉正在运行的 helper、`-ExtraArgs` 追加命令行参数 |
| `tools/helper-probe.mjs` | 直接对着 `DesktopIcons.exe serve` 发命令，量每条命令的耗时 |
| `tools/verify-dock-v2.mjs` | 起一个隔离实例（`--integration-test --test-state`），验收 Dock 几何、托盘面板渲染、撑高行为 |
| `tools/measure-live.mjs` | 只连已有实例的 CDP 端口做只读测量（帧时间、放大镜成本、托盘面板耗时），不动桌面状态 |
| `tools/dock-frames.mjs` | 隔离实例的帧时间测量（自带收尾还原任务栏与桌面图标） |

## 已知限制

- 隐藏任务栏靠 `SPI_SETWORKAREA` + 把任务栏移出屏幕；explorer 重启后需要重新应用（启动流程会自动处理，异常退出有看门狗兜底）
- 托盘图标来自系统弹层（Windows 11 没有公开的托盘枚举 API），系统弹层里偶尔会有 1 个没有名字的空格子（应用注册了图标却没提供提示文字），会显示成「图标 N」；如果它和别的格子图标一模一样，会被当成系统的幽灵格丢掉
- 有些应用会把托盘图标「提升」到任务栏可见区（例如某些网盘的云盘图标），那部分在 UIA 里是一整块，没法单独点——只影响这类图标，弹出层里的都正常
- 托盘内容随运行的应用变化，序号只在最近一次读取之后有效（主进程按名字点，所以不受影响）
- 只在 Win11（26200）/ 150% 缩放下实测过，其他 DPI 与多屏场景欢迎反馈
- 仓库里的 `assets/wallpaper.jpg` 是生成的渐变图，避免第三方素材版权问题，可自行替换

## License

MIT
