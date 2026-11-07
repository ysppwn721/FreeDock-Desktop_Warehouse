# 参照 MyDockFinder 的功能范围

以现有原生 Win32 项目实现接近的使用体验，保留浅水蓝玻璃主题、桌面分栏和现有数据。下表依据当前源码核对，不表示与某个 MyDockFinder 版本逐项一致。

| 功能 | 当前项目情况 | 后续验收目标 |
| --- | --- | --- |
| 固定应用、运行中应用、窗口切换 | 原生 `native/main.cpp` 的 `loadPins`、`merge`、`openDock` | 固定顺序稳定，多窗口切换、最小化及恢复正确 |
| 拖入文件、快捷方式与排序 | 原生文件拖入固定与固定图标排序；`native/main.cpp` | 路径去重、拖出与拖回、长列表边缘滚动正常 |
| 图标放大 | Dock 与仓库/启动台网格均支持；`native/main.cpp`、`native/launch_animation.inc` | 放大幅度、范围可调，邻近图标过渡自然且命中稳定 |
| 窗口预览 | DWM 实时缩略图、标题与关闭按钮；`native/main.cpp` | 多窗口连续切换和关闭，失效窗口及时移除 |
| 隐藏方式 | 已有常驻、自动隐藏、智能隐藏三种模式；`native/main.cpp` 的 `tick` | 智能隐藏按真实 Dock 条与窗口重叠判断；桌面保持显示，底边可唤起 |
| 多屏 | 每屏独立 Dock 与顶栏，独立缩放、隐藏和悬停；固定项共用，运行窗口可按屏幕分组 | 隔离布局覆盖跨屏、负坐标、混合 DPI、拔插和睡眠；当前仅一块实体屏，双屏硬件仍需实机确认 |
| 自定义应用图标 | Dock、仓库、启动台右键更换/还原；应用身份共用，规范化 PNG 存入数据目录 | 覆盖快捷方式身份、透明边距、无效图片、源图移动、恢复默认及重启持久化 |
| 文件夹堆栈 | 原生主面板与独立堆栈窗口；`native/main.cpp` | 固定文件夹及目录快捷方式点击展开，网格/列表、子目录、返回、分页与键盘导航 |
| 完整应用启动台 | 原生应用扫描、搜索、分类、最近打开、分页、固定与启动动画；拖动排序、跨页拖动、拖叠建文件夹、命名、移入移出及解散；布局保存与恢复 | 按 Shell 应用身份与目标去重；异步扫描和按页图标缓存；单层文件夹不移动实际文件；刷新、重启和设置回档保持对应布局 |
| 回收站 | 原生 Dock 独立图标；异步查询空/满状态与项目数，单击打开，右键打开或清空 | 清空操作使用 Windows 系统确认与进度提示 |
| Dock 消息角标 | 通知信号红点、明确未读数字和零未读清除；`native/notifications.inc` | 按可执行文件身份匹配；不把卡片数量当成未读数；切到应用只确认角标，保留手动关闭的卡片 |
| Dock 任务进度 | 应用主动上报的 Windows Taskband 进度；`app/tools/TaskProgress.cs`、`native/task_progress.inc` | 正常/暂停/错误/不确定状态、按应用与屏幕聚合；有效窗口身份校验、容量限制及真实 COM 验证；不伪造未上报应用的进度 |
| 窗口总览 | 全部窗口/当前应用、分页、键盘导航与原窗口恢复；`native/overview.inc` | 每页最多 12 个 DWM 缩略图，最小化窗口不为预览而恢复；退出释放窗口与注册 |
| 透明面板文字对比 | 主面板、启动台与文件夹的浅色局部衬底；`native/render.h` | 不采样桌面；黑白背景的标题、导航和名称保持可读，沿用浅水蓝玻璃主题 |
| 启动与消息提醒 | 应用打开动画与右上角常驻玻璃通知；`native/launch_animation.inc`、`native/notifications.inc` | 启动反馈明确；不为提醒读取而拉起任务栏或改变工作区 |
| 托盘与系统控制 | 托盘宿主/系统入口；控制中心支持声音输出切换、亮度音量、Wi-Fi 开关/连接/断开、蓝牙开关和已配对设备、媒体状态、电池、消息提醒及定时唤醒 | 常用操作不打断前台输入；设备不可用和权限受限时显示原因与系统入口；原生托盘弹层关闭后正确恢复 |
| 顶部菜单栏 | 原生菜单、任务管理器、输入法状态及系统入口；`native/main.cpp` | 每屏顶部预留 30 DIP；独立全屏收起、边缘呼出；设置可关闭 |
| 前台应用菜单和顶部系统状态 | 已实现通用菜单、窗口管理、系统控制、日历 | 文件/编辑操作通过快捷键交给前台应用，不读取所有应用的原生菜单树 |
| 最小化神奇效果 | HWND 独立采集与 GPU 连续曲面；`native/window_capture.h`、`native/genie_renderer.h` | 按窗口位置向左右边缘或 Dock 收回；减少动态效果或采集失败时直接最小化 |

## 实现顺序

1. 顶部菜单栏与窗口管理，复用现有音量、电池、网络和媒体能力。
2. 从 Dock 和菜单栏触发的最小化神奇效果。
3. 检查顶部预留、全屏避让、底边呼出与退出恢复，复用真实桌面回归。

原生应用启动台与桌面仓库共用主面板并可切换，不另起运行时进程。窗口动画的具体实现与边界见 [native-migration.md](native-migration.md)。

## 验收基线

- `tools/native-regression.ps1`：原生核心自测及界面、底边点击、动画与通知集成检查。
- `tools/native-animation-regression.ps1`：窗口独立采集、曲边覆盖率、侧向动画与合成交接。
- `tools/native-notification-regression.ps1`、`tools/native-tray-regression.ps1`：通知信号、托盘协议和失效图标处理。
- `tools/native-controls-regression.ps1`：控制中心隔离交互、设备列表、滑块、媒体、网络与设备不可用时的反馈；`tools/native-controls-hardware.ps1` 只读查询本机能力，验证无效音频设备请求不改变实际状态。
- `tools/native-shell-features-regression.ps1`：消息角标身份与清除、总览分页/切换/释放、黑白背景文字对比；使用安全实例和临时窗口，不向聊天账号发送消息。
- `tools/native-shell-regression.ps1`：真实 Explorer 托盘生命周期、任务栏互斥、最大化窗口和工作区稳定性。
- `tools/native-multidisplay-regression.ps1`：注入多屏布局验证独立 Dock/顶栏、跨屏弹层、DPI、模拟拔插与睡眠，以及图标导入/还原/重启持久化；不修改 Windows 的实际显示配置。
- `powershell -NoProfile -ExecutionPolicy Bypass -File tools/native-launchpad-regression.ps1 -SkipBuild -NativeExe app\bin\DesktopVault-next.exe`：验证完整应用扫描、去重、搜索、分页、固定、最近使用和启动动画。
- `tools/native-launchpad-layout-regression.ps1`：验证布局序列化、文件夹迁移、重复归属修复、暂时缺失与重新安装应用、解散后不丢图标。
- 性能使用实际图标数量与鼠标扫动采样，区分隔离夹具和真实 Windows 操作的耗时。

现有稳定性证据与设备覆盖范围见 [dock-stability.md](dock-stability.md)。

## 本次完成后的功能差距（2026-11-07）

依据 [MyDockFinder 官网](https://www.mydockfinder.com/) 的功能介绍和本项目原生源码核对；不是安装其商业版本后的全面验收。官方 GitHub README 仅提供官网与商店入口。屏幕热角按用户要求排除。

| 建议顺序 | MyDockFinder 已介绍的能力 | 当前项目差距与建议 |
| --- | --- | --- |
| 1 | 预览大小与悬停延迟可配置 | 当前 DWM 实时预览已有，但大小和延迟写在源码内；可加入设置，保持缩略图数量上限。 |
| 2 | 文件夹内容缩略图、排序与文件拖出复制/移动 | 当前已有文件夹浏览与子目录导航，尚无完整的 OLE 文件拖出和文件夹缩略图/独立排序选择；优先补拖出复制与排序，移动仍沿用系统确认。 |
| 3 | 天气图标和未来天气预览 | 当前没有天气服务；可提供手动城市与低频缓存刷新，不要求定位权限。 |
| 4 | 多种窗口收起动画 | 当前只有神奇效果；可增加轻量缩放/淡入淡出，保留关闭动画开关和低开销回退。 |

v2.1.0 已完成系统任务进度：接收应用主动上报的 Windows ITaskbarList3 状态，显示正常、暂停、错误与不确定进度；按应用/屏幕窗口聚合，不抓屏读取。`tools/native-task-progress-regression.ps1` 覆盖状态、身份与分页，`tools/native-task-progress-live.ps1` 验证真实 COM 到运行版 Dock 的完整链路。旧应用缓存 Explorer 通道的兼容限制见使用说明。托盘同时补齐上一页、键盘和首末页边界。

后续可先做预览设置；它直接补充已有 Dock 的信息和操作，不需要改变主题或增加常驻运行时。
