# FreeDock & Desktop Warehouse（桌面仓库）

一个把 Windows 桌面「收拾干净」的小工具：**桌面图标分栏管理 + 底部 Dock 替代任务栏**。

> 状态：Windows 10/11 实机日常使用中，v1.2.1。仅支持 Windows。

## 功能

- **桌面图标分栏**：自动扫描桌面，按快捷方式 / 文件夹 / 文件 / 收藏 / 最近分组，支持搜索、自定义分组、拖拽整理
- **隐藏系统任务栏和桌面图标**，用底部透明 Dock 替代；滑到屏幕最底边才唤起
- **Dock 多窗口**：悬停或点击图标，列出该应用的所有窗口（标题、最小化状态），点一条直接切过去，× 关闭
- **点击已运行图标 = 切到现有窗口**，不会重开；Shift + 点击才新开实例
- **托盘应用正确恢复**：QQ / 微信这类隐藏到托盘的应用，通过应用自己的托盘图标恢复，而不是用 `ShowWindow` 硬拉一个「看着在、点不动的僵尸窗口」
- **系统入口**：开始菜单、文件管理器、音量面板（直接调 Core Audio）、电池、系统控制菜单、原生托盘弹层
- **快照备份与回档**：整理前自动快照，可一键回滚
- 玻璃拟态界面，跟随系统壁纸（读不到时用内置渐变图）

## 快速开始

1. 准备 Electron 43.x 的 Windows 便携版，把 `electron.exe` 及其依赖放到 `runtime/electron/`（仓库不含 347 MB 的运行时）
2. 双击 `启动.vbs`
   - 启动器用 WMI 创建进程，所以不属于启动它的终端/IDE 的进程树，关掉终端不会把应用一起带走
3. 想恢复系统任务栏和桌面图标：双击 `紧急恢复桌面图标.cmd`

## 构建 DesktopIcons.exe

窗口枚举、托盘点击、音量、任务栏控制都在这一个 C# helper 里（源码 `app/tools/DesktopIcons.cs`）：

```bat
app\tools\build-desktop-icons.cmd
```

需要 Windows 自带的 .NET Framework 4.0 `csc.exe` 和 UIAutomationClient，产物写到 `app/bin/DesktopIcons.exe`（仓库里已带一份可直接运行的）。

## 目录

| 路径 | 内容 |
| --- | --- |
| `app/main.js` | 主进程：Dock 窗口、IPC、任务栏/图标控制、备份调度 |
| `app/renderer/` | 主面板与 Dock 的界面（原生 HTML/CSS/JS） |
| `app/lib/` | 扫描、设置、备份、主题等逻辑 |
| `app/tools/DesktopIcons.cs` | Win32 / UIA helper 源码 |
| `test/` | 单元测试，`node test/index.js` |
| `tools/` | 端到端、性能、回归脚本 |

## 已知限制

- 隐藏任务栏靠 `SPI_SETWORKAREA` + 把任务栏移出屏幕；explorer 重启后需要重新应用（启动流程会自动处理，异常退出有看门狗兜底）
- 托盘不是自己画一份，而是唤起 Windows 原生托盘弹层
- 只在 Win11（26200）/ 150% 缩放下实测过，其他 DPI 与多屏场景欢迎反馈
- 仓库里的 `assets/wallpaper.jpg` 是生成的渐变图，避免第三方素材版权问题，可自行替换

## License

MIT
