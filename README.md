# 桌面仓库 · 原生 Windows 版

Windows 11 上的浅水蓝 Dock、顶部菜单栏与桌面分类面板。运行界面已迁移到 C++17 / Win32 / Direct2D / DirectComposition，启动、开机自启和便携包均不再使用 Electron。现有 `data/settings.json`、收藏、分组、最近记录和固定项继续使用。

下载 [GitHub Release](https://github.com/ysppwn721/FreeDock-Desktop_Warehouse/releases/latest)：`DesktopVault-v2.2.1-Setup-win-x64.exe` 为安装包，`DesktopVault-v2.2.1-native-win-x64.zip` 为免安装便携版，另附 SHA256 校验文件。安装版默认放在当前用户的本地程序目录，支持开始菜单与可选桌面快捷方式；升级、卸载保留个人数据。原便携版迁移与构建方法见 [安装说明](docs/install.md)。

双击 `启动.vbs`，或直接运行 `app/bin/DesktopVault.exe`。`Ctrl + Alt + Space` 呼出主面板；Dock 的仓库按钮打开面板，顶部菜单栏可直接打开任务管理器。

- Dock：固定项目、拖动排序、拖入文件和文件夹、运行窗口合并、悬停放大、DWM 窗口预览、多窗口选择、自动隐藏、智能隐藏、系统任务进度。
- 多屏与图标：每屏独立 Dock/顶栏及窗口分组，共用进程与缓存；支持从 Dock、仓库和启动台导入自定义应用图标并恢复默认。图标复制到便携数据目录，迁移时保留整个 `data`。
- 消息角标与窗口总览：Dock 使用真实通知信号显示红点或明确的未读数字；`Ctrl + Alt + Shift + W` 打开全部窗口/当前应用的分页实时缩略图，关闭即释放。仓库和启动台文字使用局部浅色玻璃衬底，保证深色背景下的可读性。
- 主面板：分类、搜索、收藏、最近项目、自定义分组、排序、右键打开位置和属性。图标悬停平滑放大，双击或按 Enter 打开项目。
- WinShun 联动：安装 [WinShun](https://github.com/LingCore/WinShun) 并启用其 `winshun:// 链接` 后，桌面仓库会显示“全盘搜索”，把当前搜索词交给 WinShun 搜索；入口随 URI 协议注册状态显示。
- 文件夹堆栈：按需读取、网格和列表、键盘导航、分页；每次最多读取 2048 项，链接不能越出固定文件夹。
- 顶部菜单栏：前台应用、文件和编辑操作、窗口关闭/最小化/最大化/分屏、任务管理器，以及自绘玻璃控制中心、日历和系统托盘。
- 控制中心：Wi-Fi 状态与已保存网络连接、蓝牙开关与已配对设备、亮度和音量滑块、默认声音输出、媒体控制、电池、消息提醒与定时保持唤醒。新网络和蓝牙配对使用 Windows 设置；亮度取决于屏幕接口。
- 日历与托盘：顶部日期打开玻璃日历，支持切换月份和返回今天；托盘显示真实应用图标，支持单击与右键、上一页/下一页、方向键和 PgUp/PgDn。面板保留 Windows 设置与系统入口。
- 微信、QQ、钉钉、飞书等应用的托盘气泡和可读取的通知弹窗会在右上角显示原文。托盘明确提示有未读消息时，卡片显示“有新消息”。卡片可逐条关闭或清空，通知监听独立于托盘面板模式。
- 从 Dock 打开桌面仓库或应用启动台时，面板先绘制当前页面，再从对应图标展开。恢复最小化窗口时，Dock 使用该窗口的快照或 Windows 保留的画面播放神奇效果，随后显示可交互的窗口。窗口受保护或无法提供画面时直接显示。
- 微信：本程序的关闭操作按最小化处理；其他窗口收到普通 WM_CLOSE，保留应用自己的确认和托盘行为。不会结束应用进程。
- 恢复：正常退出恢复任务栏；独立原生看门狗在崩溃或被强制结束后恢复系统桌面。

## 构建与验证

需要 Visual Studio 2022 或更新版本的 C++ 桌面工具和 Windows 10/11 SDK。构建脚本通过 vswhere 查找工具链，支持 Community、Professional、Enterprise 与 Build Tools。现有系统助手由 .NET Framework 4.x 自带编译器构建，不需要安装 .NET SDK。

```powershell
native\build.cmd
# 修改系统助手源码后另行编译：
app\tools\build-desktop-icons.cmd app\bin\DesktopIcons-next.exe
# 只影响本项目的进程，保留从 Dock 打开的应用：
.\tools\restart-app.ps1 -SwapExe
# 使用独立安全实例和临时窗口测试，不改变任务栏或设置：
.\tools\native-regression.ps1 -SkipBuild
# 使用临时图标验证托盘回调，不操作真实微信或 QQ：
.\tools\native-tray-regression.ps1
# 使用独立临时应用验证通知来源，不发送聊天消息：
.\tools\native-notification-regression.ps1 -HelperExe app\bin\DesktopIcons.exe
# 新功能专项（默认使用两个 -next.exe 候选）：
.\tools\native-task-progress-regression.ps1
# 真实 COM 通道检查，需要运行中的正式原生版，仅操作测试窗口：
.\tools\native-task-progress-live.ps1
```

程序正在运行时，使用 `开发启动.cmd` 构建并安全切换，或编译到 `DesktopVault-next.exe` 后执行 `tools/restart-app.ps1 -SwapNative`。

`node tools/package-portable.mjs` 仅把原生程序、系统助手和资源打入便携包，不复制 Chromium。Node 仅用于开发和打包，不是运行依赖。

安装包使用 Inno Setup 6.5+ 编译：`powershell -NoProfile -ExecutionPolicy Bypass -File tools/package-installer.ps1 -Compiler "C:\path\ISCC.exe"`，同时生成安装 EXE、便携 ZIP 和 SHA256SUMS；源码包含完整安装脚本与安装/升级/卸载回归脚本。

## 实现与边界

原生代码位于 `native/`；现有 C# 助手负责托盘、任务栏、AppBar 和 Core Audio。动画和窗口枚举直接在原生程序内完成，系统助手不会阻塞渲染线程。高精度计时仅在交互和动画期间开启，空闲不持续重绘。

界面保留浅水蓝、圆角、半透明面板和交通灯按钮。系统菜单使用 Windows 原生弹出菜单。设置快照可回档；此前版本的桌面布局注册表备份保留在原目录，原生界面当前恢复设置，暂不导入旧布局注册表。

首次启动能提供首帧的桌面应用时，Dock 会展开窗口的真实内容。应用自行显示启动页、登录窗口或从托盘唤回时，Dock 保留应用的显示顺序。悬停应用图标可以查看各窗口的实时内容，最小化的窗口使用已保存的画面或 Windows 提供的缩略图。

任务进度读取应用主动上报的 Windows 任务栏进度：蓝色表示正常、黄色暂停、红色错误，未知时长显示滑动短条。同应用多窗口按本屏归属合并；设置可关闭。需要使用“独立宿主”托盘及任务栏替换模式。未上报进度的应用不显示；在 Dock 启动前已经缓存 Explorer 通道的应用可能需要重新打开后才能捕获，程序不会为此重启用户应用。

内存以整个进程组计量，包含主程序、托盘助手和看门狗。40MB 不是已达成的指标；实际测量见 [原生迁移记录](docs/native-migration.md)，当前安全检查、回归结果和设备覆盖限制见 [v2.2.0 发布复查](docs/release-review.md)。

历史 Electron 代码和测试保留作实现参考，已不属于运行入口。历史说明见 [旧实现记录](docs/electron-implementation-history.md)。
