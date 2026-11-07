# 顶部菜单栏与最小化神奇效果

本文保留 Electron 阶段的实现和调试记录，以下截图、画布和独立进程方案不代表 v2.1.0 运行入口。当前每屏独立顶栏、HWND 独立采集与 GPU 连续曲面实现以 [原生迁移记录](native-migration.md)、[功能范围](mydockfinder-feature-scope.md) 和 [发布复查](release-review.md) 为准。

沿用现有浅水蓝、玻璃面板、强调色和字体，无新增 npm 依赖。设置中的“顶部菜单栏与窗口”提供两个独立开关：`topbarEnabled` 和 `dockGenie`，默认开启；旧配置补齐默认值，保留原有固定项、收藏和分组，回档与恢复默认设置同样生效。

## 顶部菜单栏

- 主屏顶部显示前台应用名称、窗口标题、文件/编辑/窗口菜单，以及网络、声音、电池和时间。
- 文件/编辑项发送当前应用常用的 Ctrl 快捷键，实际支持取决于应用；不声称复制第三方应用的全部原生菜单。关闭窗口发送 WM_CLOSE，保留应用自己的未保存确认。
- 窗口菜单提供最小化、最大化/还原及左右半屏；控制中心提供音量、静音、媒体控制和系统设置入口；日历支持翻月与回到今天。
- 透明区域穿透鼠标，菜单支持方向键与 Esc；平时不抢输入焦点，仅打开菜单时暂时获得焦点。
- 使用 AppBar 在主屏预留 30 DIP。普通最大化窗口从预留区下方开始，底边仍能铺满显示器。全屏时只隐藏菜单栏，不反复释放和申请工作区；移到顶部边缘可呼出。
- 排除透明工具浮层和普通最大化窗口，避免误判全屏；目前顶部栏只放在主屏。混合 DPI、特殊游戏全屏及 Explorer 重启需要对应设备进一步验证。

## 工作区与托盘宿主

`topbar-reserve` 使用菜单栏 HWND 注册 AppBar，状态文件校验 HWND 与进程号；工作区修复和原生托盘临时显示均保留其顶部预留。只有屏幕几何或开关变化才重新注册，AppBar 回调不能不断重复广播布局。

实验托盘宿主虽然能转发状态查询与 WM_COPYDATA，但完整的新 AppBar 注册在本机仍出现工作区被重置的情况。因此申请/释放预留期间短暂停止宿主，让 Explorer 直接完成注册，再按当前设置恢复宿主。启动按相同顺序执行。配色、固定项、菜单开合与鼠标移动均不重新申请预留。

退出时释放 AppBar；窗口崩溃后由 Explorer 移除注册，看门狗删除状态并恢复任务栏。`--safe` 和隔离回归不申请预留、不改变真实任务栏和工作区。

## 神奇效果

`DesktopIcons.exe window-snapshot` 使用独立进程及 900ms 超时，只复制当前前台目标的可见屏幕区域；前台是本项目的顶部菜单或 Dock 时也允许捕获原目标。截图前后检查前台与最小化状态，PNG 读取后立即删除。动画预热在内存中保留一个窗口画面，窗口预览最多缓存 24 张缩略图。动画和预览均不再向第三方窗口发送 PrintWindow/WM_PRINT，也不枚举所有应用截图，避免 Chromium/Electron 窗口被强制离屏绘制后异常。

透明且穿透鼠标的动画层把真实画面分成 96 条带，先弯曲收窄，再向对应 Dock 图标收拢，约 540ms 完成。跨 DPI 坐标显式转换；找不到图标时使用 Dock 所在屏幕底部的回退位置。预热时动画层保持画布透明，并提前完成解码和合成，避免隐藏窗口首次显示造成迟到。画布最多使用 1.25 倍 DPR，复用条带坐标缓冲；结束或超时把画布缩为 1×1 并恢复后台节流，释放像素缓冲。动画期间取消旧的 Dock 延迟聚焦。

Dock 对前台单窗口应用的再次点击，以及顶部菜单的“最小化到 Dock”，会先确认完整画面已显示，再通过独立 native 请求最小化，随后让该画面连续变形。最小化请求绕过常驻助手的托盘/UIA 队列。同一路径的并发点击和 250ms 内的快速第二击合并为一次操作，避免激活被意外翻转为最小化。

系统标题栏或快捷键最小化由独立 `window-events` 进程的 WinEventHook 监听，无需注入第三方进程。前台事件直接携带窗口上下文，等待初始画面稳定后预热；位置/尺寸改变及还原后重新准备。只在 `EVENT_SYSTEM_MINIMIZESTART` 到达且对应帧已经就绪时触发，超过 90ms 的事件和缺少准备帧的事件直接跳过，不在窗口消失后补播。没有使用轮询发现最小化后再播放的路径。系统减少动态效果、动画禁用或画面不可用时仍能原生最小化；受保护画面无法保证可捕获。

系统标题栏动画帧准备好后，只在 `MINIMIZESTART` 事件到达时对该 HWND 暂时关闭 DWM 自带过渡，避免系统缩小与神奇效果重叠；平时聚焦/最大化/恢复不受影响。Dock 与顶部菜单路径则在原生最小化前设置该窗口属性，与画布动画同一轮开始。约 600ms 后、关闭动画或退出时恢复，不修改全局动画设置。`genie-transition-<主进程PID>.txt` 记录 HWND 与窗口进程号，看门狗在进程树被强杀时校验并恢复。隔离测试退出后通过 `genie-release` 清理自己的记录。

关闭到后台的应用不会再被 native 的 `focus`/`activate` 强制 ShowWindow。没有可用窗口时通过原快捷方式启动，由应用自己的单实例/托盘逻辑恢复；普通应用的关闭请求发送 WM_CLOSE。Weixin、WeChat 和 WeChatAppEx 的 Dock 及顶部栏关闭入口改为最小化，避免退出微信进程。主面板隐藏 1 分钟后销毁，回收整屏渲染进程；再次打开时按需重建。

Store/AppsFolder 快捷方式（例如 ChatGPT.lnk）的 exe 目标可能为空。现在通过 Shell 的 `System.Link.TargetParsingPath` 读取包应用标识，与 `GetApplicationUserModelId` 返回的真实窗口标识精确关联，不按标题猜测。固定项保持原路径与顺序，Store 更新改变 exe 版本目录后仍可关联；已识别的应用标识只在快捷方式修改后重新读取，避免定时失效造成图标短暂分离。Shell 查询放在独立进程，负结果缓存 60 秒。普通 exe 快捷方式及浏览器参数固定项沿用原行为。

日志 `genie animated` 记录 Dock/顶部菜单动画，`genie synchronized` 记录系统最小化及真实事件分发延迟，`genie fallback` 记录降级原因。首次加载、绘制和显示确认都有有限等待，未及时就绪时不补播动画。

## 验证

```powershell
node test/index.js
node tools/dock-regression.mjs
node tools/desktop-shell-regression.mjs
node tools/desktop-shell-live-regression.mjs 9222
node tools/shortcut-genie-live-regression.mjs 9222 ChatGPT
node tools/genie-timing-regression.mjs 9222
node tools/taskbar-edge-regression.mjs
node tools/workarea-stability-regression.mjs --rehide
```

新隔离回归使用可自动清理的 WinForms 窗口验证菜单、分屏、真实截图动画、减少动态效果、再次点击恢复、WM_CLOSE 未保存处理、控制中心、日历及全屏隐藏；只操作测试窗口。应用截图与结果在 `data/tmp/topbar-*.png`、`genie-midframe.png` 和 `desktop-shell-regression.json`。

真实工作区回归在 42 秒内直接检查顶部预留、最大化窗口四边、底边任务栏及 Dock 位置，并重复隐藏任务栏两次。测试窗口被手动最小化/还原时标记 interrupted，不视为通过。测试结束恢复鼠标与此前前台窗口。

本机验证结果：63 项单元（含快捷方式关联和并发点击）、14 项 Dock 隔离回归、13 项桌面功能隔离回归通过。桌面回归增加了系统最小化、还原后的重新预热、并发点击及关闭到后台后由应用恢复窗口的验证。真实 ChatGPT 固定快捷方式验证覆盖非透明动画帧、原生最小化、再次点击恢复、顶部菜单及用户设置保留，见 `data/tmp/shortcut-genie-live.json`。实验宿主的菜单栏开关、任务栏显隐及设置保留检查见 `data/tmp/desktop-shell-live.json`。

`genie-timing-regression.mjs` 编译一次性测试窗口，分别录制系统最小化与顶部菜单最小化时的真实屏幕合成画面，检查窗口消失的交接帧仍有画面、后续没有迟到回放、最后画面完全清空；不以 renderer 触发日志代替屏幕证据。结果为 `data/tmp/genie-timing-regression.json`，逐帧图为 `genie-system-timing.png` 和 `genie-menu-timing.png`。测试期间需要临时调试端口及动画开关，测试后恢复前台窗口。

最近 42 秒工作区实测 1636 次采样，顶部预留固定为 45 物理像素（150% 缩放），工作区与最大化窗口为 `(0,45)-(2560,1600)`；位置变化、边框留白及工作区广播均为 0。底边三个位置共 300 次采样均成功呼出 Dock，Windows 任务栏显示采样为 0。这是本机有界测试，不代表其他屏幕和驱动的全覆盖。

正常退出后确认顶部预留归零、原生任务栏恢复、自动隐藏回到原状态，见 `data/tmp/desktop-shell-quit.json`；随后以关闭调试端口的正常参数重新启动。
