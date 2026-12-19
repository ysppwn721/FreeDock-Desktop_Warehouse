# 媒体控件增强、多时区时钟、通知中心、顶栏快捷模块与角落动作（2026-12-19）

## 1. 媒体控件（专辑封面 + 按应用音量入口）

- `native/radio_media_controls.h`：读取 SMTC `GlobalSystemMediaTransportControlsSessionMediaProperties` 时额外读取 `AlbumTitle()` 与 `Thumbnail()`；缩略图经 `OpenReadAsync` / `DataReader` 读取（≤2 MiB），调用 `makeCoverDataUri()` 缩成最大 128px 的 PNG 并生成 data URI，随 `media["album"]` / `media["cover"]` 一起回主线程。
- `native/media_cover.h`：WIC 解码任意格式（JPEG/PNG/BMP/…），缩放、转 BGRA、PNG 编码，Base64 data URI ≤220 KB；失败/无封面时不写入 `cover`。
- `native/control_center.inc`：媒体卡片左侧 44×44 专辑封面（`controlWindow.surface->dataImage()` 绘制；没有封面时使用浅色方块 + `♪` 回退图标），右侧标题加粗、第二行显示 `艺人 · 专辑`；三个播放控制保持原样。
- 应用音量：主页输出设备按钮右侧新增独立的 **「应用音量」** 按钮，直接 `controlView("mixer")` 打开已有按应用音量混合器（此前需经输出设备页进入）。
- 验证：`--self-test` 通过；预览 `control-home-new.png` 确认控制中心主页正常渲染，输出按钮 + 应用音量按钮并排、媒体卡片显示当前系统媒体标题且无封面时正确显示 `♪` 回退。当前测试时活动的媒体源没有专辑缩略图，因此真实专辑封面的在线获取路径尚未用带封面的播放器目视验证；WIC 编码/解码代码已编译，SMTC 已成功提供 title/artist/album 字段。

## 2. 时钟/日历/多时区（世界时钟）

- `native/world_clock.h`：城市目录（东京、伦敦、纽约、洛杉矶、巴黎、悉尼、新加坡、迪拜、UTC、上海）；通过注册表 `HKLM\...\Time Zones\<zone>\TZI` 构建 `TIME_ZONE_INFORMATION`，调用 `SystemTimeToTzSpecificLocalTime` 计算当地时间（夏令时由 Windows 处理）；`worldDayLabel()` 计算相对本地日期的今天/明天/昨天/+N天。
- `native/world_clock.inc`：日历弹层底部新增 **世界时钟** 区域（分隔线 + 标题 + 「＋ 添加城市」）。每行显示城市、相对日期与月/日/周几、`HH:MM`（加粗）、`×` 删除；点击行城市切换下一个时间区；添加城市自动选目录中未显示的第一个；最多 4 个；选择持久化到 `settings.worldClocks`，默认 东京/伦敦/纽约（3 行）。弹层高度 `562 + 34 × 数量` DIP（默认 3 个为 664 DIP）；增删时 `resizeCalendarPopup()` 通过 `SetWindowPos` 动态调整高度并重绘。
- `native/popovers.inc`：`showCalendar()` 使用 `calendarWorldHeight()`，`drawCalendar()` 末尾调用 `drawWorldClockSection()`。
- 验证：实际点击顶栏时钟打开日历弹层，截图中本地 12:20；东京 13:20 今天 12/19 周六；伦敦 04:20 今天 12/19 周六；纽约 23:20 昨天 12/18 周五，日期/跨日计算正确，字体与布局无重叠。`--self-test` 新增世界时钟目录/时区换算/今天标签断言（114 项通过）。

## 3. 通知中心

- `native/notice_center.inc`：独立通知中心窗口（kind=14，380×548 DIP，顶栏右对齐浮层），显示全部 `notices` 历史（最新在上），5 行一页，滚轮/PgUp/PgDn 查看较早通知；每行显示应用图标、应用名、时间、标题、正文；点击正文区域执行原 `openNotification()` 并移除该通知；行上 `×` 单条移除；底部「清空全部」「通知设置」（`ms-settings:notifications`）。空状态有清晰提示。
- 不透明浅色底板（`fill` alpha=1 后再叠加淡化 glass）确保可读；不使用会让内容透出的 DWM glass 后援。
- `native/main.cpp`：新增 `notificationCenterWindow{this,14}`、`notificationCenterScroll`；顶栏右侧新增「通知」按钮（有未读历史时显示数量，红色/强调色）。点击打开通知中心；`closePopovers` / 显示恢复 / 退出 / `WM_ACTIVATE` 失焦隐藏 / `WM_MOUSEWHEEL` / 键盘 / `paint` 全部分支已接入。
- `native/notifications.inc::placeNotifications()`：通知变化时同步重绘打开中的通知中心；既有自动弹出卡片（kind=7）保持不变。
- 验证：最终版本真实点击顶栏「通知」打开 `notificationCenterWindow`（可见、rect 1966,60,2536,882 @150%），显示不透明浅色底板、空状态；Esc 关闭后 `notificationCenterOpen=false`。本机当前 `notices` 为 0，因此空状态与开关已验证；卡片绘制路径复用原有通知模型并已与 `placeNotifications` 接线。

## 4. Wi‑Fi / 蓝牙浮层与顶栏快捷入口；顶部「显示桌面」模块；角落动作

- `native/main.cpp::topbarAreas()` 新增 `desktop`、`notices`、`wifi`、`bluetooth`、`cornerLeft`、`cornerRight` 区域（按宽度渐进显示：桌面 ≥760、通知 ≥1000、Wi‑Fi/蓝牙 ≥1280 逻辑像素）。`drawTop()` 绘制：
  - 左/右角落箭头（可点击、可右键配置）；
  - 顶部右半区 Wi‑Fi 图标（`0xE701`，开启/连接时强调色）、蓝牙图标（`0xE702`，蓝牙开启时强调色）；
  - 「通知」/未读数量；
  - 「显示桌面」按钮（窄布局显示「桌」）；
  - 原有资源胶囊、剪贴板按钮、托盘、时钟、天气等顺序保持不变。
- 点击行为：
  - Wi‑Fi 图标 → `controlPageFromBar("wifi")` 打开控制中心 Wi‑Fi 页；
  - 蓝牙图标 → `controlPageFromBar("bluetooth")` 打开蓝牙页；
  - 「通知」→ `toggleNotificationCenter()`；
  - 「显示桌面」→ `showDesktop()`（原有最小化所有窗口/恢复逻辑）。
- **角落动作**（`native/corner_actions.inc`）：左上角默认打开桌面仓库/搜索（`launcher`）；右上角默认显示桌面（`desktop`）。右键任意角落弹出菜单可选：桌面仓库/搜索、显示桌面、窗口总览、控制中心、Wi‑Fi 浮层、蓝牙浮层、设置、无动作；选择保存到 `settings.cornerLeftAction` / `settings.cornerRightAction`（默认 `launcher` / `desktop`）；左键执行已保存动作。顶部相关右键菜单（`shell_actions.inc::topContext`）也支持这些新区域。
- 验证：最终版本截取顶部栏可见左右角落箭头、蓝牙、Wi‑Fi、通知、显示桌面、托盘、音量、日期时间，布局清晰无重叠；真实点击顶部 Wi‑Fi 图标 → `controlPage=wifi`，点击蓝牙图标 → `controlPage=bluetooth`；点击左角落（逻辑 x=5）→ 桌面仓库面板可见（`panel=46733368, launchpad=false`），Esc 后隐藏；`cornerLeftAction=launcher / cornerRightAction=desktop`。

## 5. 最终部署与验证

- 最终正式程序：hash `429C04D8B544D0A1608EEB9CF85E3CFC2D97CC3DE6466E45345EE87D2C240B7F`，PID 46940。
- `DesktopVault-next.exe --self-test`：**114 项通过**。
- 重启后状态：`gameMode=false`、`taskbarOnscreen=false`、Dock 无回归、世界时钟默认已加载（`calendarHeight=664`）；控制中心/通知中心/仓库面板测试后均未留前台弹层。
- 未提交 git。

## 已知边界

- 专辑封面依赖系统 SMTC 媒体会话实际提供 `Thumbnail`；部分浏览器标签页/播放器不提供缩略图，此时显示 `♪` 回退图标。
- Wi‑Fi/蓝牙顶层图标在窄于 1280 逻辑像素的顶栏中自动隐藏以保留搜索/天气等信息；仍可从控制中心与顶部右键菜单访问完整 Wi‑Fi/蓝牙页面。实际 Wi‑Fi 列表/开关与蓝牙设备管理沿用原有控制中心实现。
- 世界时钟使用 Windows 系统时区键与规则；极端历史/未来时区规则变更由系统注册表决定；最多 4 个城市。
- 通知中心为空状态时显示引导；有历史通知后滚轮/翻页/单条移除/清空全部/点击打开均可使用；`清空全部` 只清空本应用通知历史（同时清掉现有 toast 状态），不会删除 Windows 通知中心里的源通知。
