# 托盘接口 v2（DesktopIcons.exe）

> 本文件是 app/tools/DesktopIcons.cs（C# 助手）、app/main.js（主进程）、app/renderer/dock.js（Dock 渲染）
> 三方共用的接口契约。改动任一侧都必须先改本文件。

## 背景事实（已在本机 Win11 26200 / 150% 实测，勿再推翻）

1. Win11 22H2+ 没有 Win32 托盘工具栏：`Shell_TrayWnd\TrayNotifyWnd\SysPager\ToolbarWindow32`
   不存在（`tray-probe` 打印 `SysPager=0 Toolbar=0`）。旧的 `TrayClickDirect()`（读
   TBBUTTON/NOTIFYICONDATA）永远匹配不到，是死代码。
2. 真实托盘图标的唯一权威来源是「隐藏的图标」溢出弹层（窗口类 `TopLevelWindowForOverflowXamlIsland`）：
   每个图标是一个 Button，`AutomationId=NotifyItemIcon`、`ClassName=SystemTray.NormalButton`，
   全部带 InvokePattern；60x59 网格、5 列，name 就是系统 tooltip（可能为空）。
   实测数量在 16~19 之间浮动，取决于当时有哪些程序驻留托盘。
3. 弹层关闭时**没有任何可枚举的内容**（UIA 树只有根 Pane），所以只能真的打开它。
   任务栏隐藏时（Dock 模式）UIA 里也找不到「显示隐藏的图标」按钮。解决办法：
   `ShowWindow(Shell_TrayWnd, SW_SHOWNOACTIVATE)` + `DwmSetWindowAttribute(DWMWA_CLOAK=13, TRUE)`
   隐身（不渲染、不闪屏），操作完再 `ShowWindow(SW_HIDE)` 还原。
4. 弹层被挪到屏幕外（-30000,-30000）后 UIA `InvokePattern.Invoke()` 仍有效，但**绝不能在那种位置做坐标点击**
   （光标会被钳到屏幕边缘，点到别的东西——这就是老版本“点托盘图标却打开了别的程序”的根因）。
   PostMessage 到托盘图标窗口也不行：Invoke 才是这些 WinUI 按钮认的路径。
5. 注册表 `HKCU\Control Panel\NotifyIconSettings` 有 50+ 条，包含 explorer 的 3 条系统条目和
   `IsPromoted=1`（被提升到任务栏可见区）的条目，**与弹层不是一回事**，只能当兜底/命名参考。
6. 每次 spawn 一个新进程约 79ms（实测 10×task-windows=791ms）。因此所有高频调用必须走 `serve` 常驻进程。
7. 弹层里**格子是权威**：一个格子 = 一个托盘项。同一个应用开两份（QQ 双开）就是两个格子、
   图标逐字节相同、其中一个往往 `n=""`（应用没给 tooltip）。**绝不能按图标内容去重**，
   否则第二个实例会被吃掉（用户看到的就是“明明开着两个 QQ，只显示一个”）。
   去重只按 `x,y,w,h` 四元组——同一个 BoundingRectangle 报了两次才是真的 UIA 重复。
   空名字但图标与前面某项相同的条目，主进程会沿用前者的短标签加序号（`QQ 2`）。
8. 弹层打开后按钮数还会长：Invoke 溢出箭头后要轮询到「连续两次采样按钮数相同」再按序号取，
   否则会出现 `index 7 NOTFOUND` 这种随机失败。

## CLI 契约

### 原生托盘交互补充（2026-11）

* `tray-host click <key> --button=left|double|open|right|middle [--exe=path] [--x=N --y=N] [--bounds=left,top,right,bottom]`
  面板传入图标点击区域的物理像素边界，宿主在点击后四秒内响应对应图标的 Shell_NotifyIconGetRect 查询。
  接受点击发生时的屏幕坐标（可为负数）。`double` 只发送第二次按下/抬起，配合面板已发送的
  首次单击；`open` 保留完整双击序列。不得把右键失败回退为左键或重复投递。
* 注册包设置 `NIF_GUID` 时，按 GUID 匹配新增、更新、删除和版本设置；同一窗口、同一 uID
  的不同 GUID 是不同图标。GUID 删除/版本包允许省略 owner；不得因此误删其他图标。
  收到新的 GUID 登记后，清除旧版缓存中同一 owner/uID 的无 GUID 别名；不合并新登记的独立图标。
* 原生面板把右键菜单置于自身上方，并在菜单会话中暂停列表替换；左键保留系统双击时间窗口。
  点击请求优先于普通后台刷新，坐标在用户操作时捕获，不使用排队结束时的光标位置。
* 前台托盘面板在派发点击时允许助手激活目标应用，使用收到的鼠标消息坐标定位菜单。
  选择系统托盘模式或关闭任务栏替换时，入口打开 Explorer 托盘。旧的 `tray-click` 只支持左键 Invoke。
* `taskbar-restore-visible` 用于用户明确退出并恢复普通桌面。它取消自动隐藏并检查任务栏确实回到屏幕内。
  常规重启仍用 `taskbar-show` 恢复先前的自动隐藏偏好。

所有子命令都往 stdout 写**一行 JSON**（语义化错误也走 JSON），退出码 0；只有参数错误才非 0。
字符串统一 UTF-8，不做 ANSI 转码。

### 通知桥接（原生运行版）

`notification-monitor start|stop|status` 控制独立的被动通知监听窗口，与托盘面板模式无关。
`notification-monitor notifications <after>` 返回 `notices`、`next` 和 `monitor` 诊断；原有
`tray-host notifications <after>` 保留兼容。时间戳统一为 Unix 毫秒。每条通知可包含 `key`
（托盘稳定身份）、`hwnd`、`pid`、`source`（`balloon`、`shell-attention`、`tray-attention`、`popup-attention` 或 `popup`）。
只转发支持的通信应用；没有正文的未读信号显示明确的通用新消息提醒，不推断聊天内容。
监听不显示任务栏、不改变焦点、不读取聊天数据库。重复闪烁合并为一次未读提醒；应用自己的
小型通知弹窗仅在可访问性接口提供文本时读取。未接管的系统气泡仍完整转发给 Explorer。

### 1. `tray-list [--diag] [-reg]`

```
{"ok":true,"ms":412,"src":"flyout","items":[
  {"i":0,"n":"微信","t":"微信","x":25,"y":25,"w":60,"h":60,"icon":"data:image/png;base64,..."}, ...
]}
```

* `ok` / `ms`（本命令耗时）/ `src`：`flyout`（首选）或 `registry`（弹层开不出来时的兜底）
* `i`：序号，弹层内行优先顺序，0 起。**只在最近一次 `tray-list` 之后有效**
* `n`：清洗过的展示名（只取第一行、折叠连续空白、去首尾空格），**可以为空字符串**
* `t`：原始 UIA name（保真，可含 `\r\n`），主进程按名字匹配用
* `x,y,w,h`：图标在**弹层客户区**内的坐标（不是屏幕坐标），仅用于诊断/核对
* `icon`：48px PNG data URI，透明背景；取不到时是空字符串 `""`
* `--diag`：JSON 之后再输出一行 `DIAG drop=... raw=... wr=... shot=...ms`（诊断，不是契约的一部分，
  主进程解析时只看第一行 JSON）
* `-reg`：跳过弹层，只用注册表（`src:"registry"`，`x/y/w/h` 全 0，名字来自 InitialTooltip 或 exe 名）
* 无论成功失败，**退出前必须把任务栏恢复成调用前的可见性状态，并关闭弹层**

### 2. `tray-click <index|name> [--dry] [--diag]`

* `index`：纯数字 → 按序号取按钮（序号来自最近一次 `tray-list`）
* 否则按名字匹配（`TrayNameMatches`：去空白、去省略号、前缀冒号、中英双语）
* `--dry`：只匹配不点击，`how` 返回 `WOULD_INVOKE`（回归测试用）
* 输出：`{"ok":true,"how":"INVOKED","ms":430,"i":4}`
  `how` ∈ `INVOKED`（UIA Invoke，正常路径）/ `CLICKED`（弹层可见时的坐标点击兜底）/
  `NOTFOUND`（没有这个按钮）/ `WOULD_INVOKE`（--dry）
* 找不到时：`{"ok":false,"how":"NOTFOUND","ms":337}`
* 目标耗时：命中名字 ≈250~600ms，按序号 ≈300~600ms

### 3. `serve`（常驻进程）

* 逐行读 stdin（UTF-8），每行按 shell 规则切分成 argv（支持双引号包裹带空格的路径），
  等价于执行一次 CLI 子命令；把该子命令本来要输出到 stdout 的**全部内容**打印出来，
  然后打印一行哨兵 `__DSH_END__` 并 flush。
* 错误也要先输出错误文本再输出哨兵，**绝不因为单条命令失败退出**。
* stdin 关闭（EOF）时退出。`watchdog`、`serve` 自身不允许在 serve 里递归执行。
* 内层命令的输出通过 `Console.SetOut` 重定向到内存收集，不能被外层污染。
* 进程内会缓存「上次成功的图标」（按 name 索引）与注册表条目，供图标回退链使用。

### 4. 其它命令保持不变

`windows <exe>`、`toggle-window <hwnd>`、`activate <exe>`、`focus <hwnd>`、`task-windows`、
`taskbar-query`、`taskbar-hide`、`taskbar-show`、`workarea-query`、`anchor-dock ...`、
`media ...`、`volume-*`、`battery`、`dock-state`、`tray-state`、`tray-popup`（返回 `OK,l,t,w,h`）、
`hide`、`show`、`query`、`watchdog`、`system-action ...`、`start-menu`、`move`、`click`、
`tray-probe`、`debug`。

## main.js 侧约定

* `collectTrayItems()` 调 `runDesktopIconsExe('tray-list', [], 12000)`，**不做按 exe 去重、不用
  NOISE_NAME 过滤** electron/explorer/nvcontainer（弹层里本来就没有 explorer 的系统条目；
  electron 应用是真实图标，例如 `桌面仓库`、`Better DSH Pet`、`DeepSeek Harness`）。
* 唯一的过滤是「同一格子报了两次」：按 `x,y,w,h` 去重，保留第一个。
  **不按图标内容去重**（QQ 双开的两个格子图标逐字节相同，去重会吃掉第二个实例）。
* 空 `n` 且图标与前面某项相同的条目，沿用前者的 `label` 加序号（`QQ 2`）；点击仍走序号。
* 缓存 `trayListCache = {at, items}`：面板永远先拿缓存（秒开）；
  `TRAYS_LIST_TTL=60s` 只用于判断是否需要预热，面板路径用 `TRAY_BACKGROUND_REFRESH_MS=15s`
  做 stale-while-revalidate：超过 15s 的缓存在后台重读，结果有变化就 `dock:tray-updated`
  推给渲染层原位更新。另外「从 Dock 启动应用后 2.5s」「弹层关闭后」各安排一次后台刷新。
* 渲染层拿到 `{ i, n, t, label, icon, exe, x, y, w, h }`，`label` 是 ≤14 字的短标签
  （`trayItemLabel()`：虚拟机 / NVIDIA / QQ / 微信 特判，其它取首个分隔符前的 14 字，重名加序号）。
  格子里显示 `label`，`title` 放完整名字。点击调用 `api.trayClick(item.i, item.n)`。
* `dock:tray-click (first, second, third)` 的取值规则：
  * 第一个参数是纯数字 → 序号模式（新协议 `trayClick(i, n)`）
  * 否则按名字（旧协议 `trayClick(name, exe)` 仍兼容）
  * `ref = (名字为空或是自动生成的「图标 N」) ? 序号 : 名字` —— **有名字就按名字点**，
    这样即使序号因为托盘内容变化而偏移也不会点错；无名图标才退回序号
  * 成功 → 若缓存条目带 exe 且存在：`/tray/i.test(basename)` 的直接告诉用户“只能通过系统托盘打开”，
    其余尝试 `activate`（`ACTIVATED` 也算成功）
* `restoreFromTrayIfHidden()` 先用 `findTrayNameForItem()` 判断这个应用**到底有没有托盘图标**，
  没有就跳过托盘恢复（老版本在这里白等 3 秒 `NOTRAY`）；有则用解析出的托盘名 `tray-click`。

## 5. `native-tray open|close`（把系统自己的托盘弹层叫出来）

自绘面板再像也只是「截图 + 自己补交互」，右键菜单、跳到系统设置这些都没有。所以 Dock 的
托盘按钮改成直接打开 Windows 自己的弹层。代价必须先说清楚：**系统弹层只在真任务栏被真正
显示出来时才会画到屏幕上**，所以点击托盘按钮的那几秒里，真任务栏会回到屏幕底部。

```json
// open
{"ok":true,"opened":true,"fgSaved":27591118,"trayRect":"0,1528,2560,72","flyRect":"1962,1237,351,291","ms":1411,"fgSet":true,"fgNow":0,"arrowAt":"2137,1564","preVis":false}
// close
{"ok":true,"ms":821}
```

* `open` 的动作顺序：记下前台窗口与光标 → 保留 AppBar 自动隐藏位 → `ShowWindow(Shell_TrayWnd, SW_SHOWNA)`
  → 等任务栏真的可见 → `SetForegroundWindow(任务栏)`（这一步是关键：Windows 只在任务栏是前台时才把它合成出来）
  → 临时将光标移到任务栏底边唤出它 → UIA 找「显示隐藏的图标」按钮 → 在按钮中心做一次**真实鼠标点击**（不是 InvokePattern）→
  等弹层可见（≤800ms）→ 把光标还回去。`workarea` 全程保持全屏，Dock 不会因此跳位置。
  不通过切换自动隐藏位唤出任务栏，避免 Explorer 重新申请底部工作区造成最大化窗口跳动。
* `close`：先关掉弹层，再恢复自动隐藏（保留其它 AppBar 位）并隐藏主、副任务栏。
  仅当当前前台仍属于任务栏/弹层时才恢复 `fgSaved`；用户已切换到其它窗口时不抢焦点。
  `close --keep-taskbar` 用于未启用任务栏替换的模式：只关闭弹层并保留用户的系统任务栏设置。
* 失败返回 `{"ok":false,"error":"NO_TRAY|NO_BUTTON|NO_FLYOUT","ms":…}`，并且必须把任务栏恢复原状。
* 主进程侧：`open` 之前先把 Dock 窗口藏起来（否则挡住托盘区），`tray-state` 每 450ms 轮一次，
  弹层一消失就 `close` + 把 Dock 收回来；超过 2 分钟没关也自动收起。会话期间
  `pollTaskWindows` 里「任务栏又冒出来就再藏回去」的自动纠错必须让路（`trayFlyoutOpen` 判据）。
* 原生 C++ 运行版同样必须管理 opening/open/closing 会话：请求 `open` 前立即隐藏 Dock，
  会话期间禁止底边呼出和任务栏自动纠错；弹层关闭（含 Escape、点外部）后请求 `close`，
  确认真实 Explorer 主、副任务栏隐藏后才允许 Dock 再次显示。失败、设置变化及退出也要收尾。
  用窗口类 **加 Explorer shell PID** 查找任务栏，不可用 `FindWindow(Shell_TrayWnd)`，
  因为自己的托盘宿主也使用同名窗口类。检查屏幕相交与 DWM cloak，避免把自动隐藏在屏外的
  窗口当成可见任务栏。检查是轻量 Win32 查询，不轮询 UIA、不另起助手进程。

## 6. `attention`（读「谁在请求注意」）

QQ/微信来消息时任务栏图标会闪，这个状态在 UIA 里叫 `HelpText = "已请求注意"`（英文
`Requested attention`）。**只有任务栏按钮有这个字段**，应用自己的窗口读不到。

```json
{"ok":true,"ms":283,"buttons":[{"name":"微信 - 1 个运行窗口","appid":" Microsoft.AutoGenerated.{…}","attention":true,"x":1746,"y":1528,"w":66,"h":72}],"attentions":["微信 - 1 个运行窗口"]}
```

* 做法：只读取当前 UIA 按钮树的一次快照，不等待任务栏显示，也不修改任务栏显隐、
  AppBar、工作区、焦点或 Shell 浮层。`--diag` 返回 `diag:"passive snapshot"`。
* 隐藏或全屏状态下，Windows 可能不提供按钮树。空树返回 `buttons: []` 和 `unreadable:true`，
  主进程保留上一轮红点并退避 10 秒，期间可能无法更新新的未读提醒。查询错误连续 3 次时退避 5 分钟。
* 只在 Dock 可见时轮询（8 秒一次，Dock 弹出时也尝试读取）。本机隐藏状态单次读取约 71ms，
  不代表所有 Windows 版本的耗时保证。
* 原来的临时显示 + DWM cloak 路径已移除：本机跨进程 cloak 返回 `0x80070005`，
  无法阻止 Windows 任务栏在 Dock 呼出时一起闪现。

## 7. `tray-host start|stop|status|list|click`（实验：自己当托盘宿主）

`tray-list` 读取系统弹层（慢、只有被折叠的图标、需要任务栏先显示），`attention` 只读取现有按钮树。
实验宿主则**注册 `Shell_TrayWnd` 窗口类，让应用把托盘图标送给我们**，
每次 NIM_ADD/MODIFY/DELETE 都原样转发给 explorer，所以真任务栏的行为一点不变。
参考实现：Seelen-UI（Rust/Tauri，GPL-3.0）的 dev 模式转发、ManagedShell。

```json
{"ok":true,"running":true,"hwnd":29428102,"ms":16}              // start
{"ok":true,"ms":8,"src":"host","items":[{"i":0,"n":"Windows 资源管理器","t":"","label":"…","exe":"…","e":"…","ver":0,"cb":1225,"x":0,"y":0,"w":0,"h":0,"icon":"data:image/png;base64,…","icon32":"…"}]}
{"ok":true,"how":"CLICKED","button":"left","i":13,"ver":0,"pmOk":3,"pmFail":0,"ms":3}   // click
{"ok":true,"running":false,"ms":7}                              // stop
```

要点（都是实测踩出来的）：

* **UIPI**：本进程 High 完整性、应用 Medium，建窗后必须
  `ChangeWindowMessageFilterEx(hwnd, WM_COPYDATA, MSGFLT_ALLOW)`，否则登记消息被内核静默丢弃（表现为 items=0）。
* **Win11 的 `dwData==1` 载荷不是 x64 `NOTIFYICONDATAW`**，而是「12 字节信封 + 32 位指针版结构」：
  `0..3` magic `0x34753423`、`4..7` NIM 类型、`8..11` bodySize(940)、`12` hWnd(4)、`16` uID、
  `20` uFlags、`24` uCallbackMessage、`28` hIcon(4)、`32` szTip(WCHAR[128])，version 在 body+796。
  按 x64 解析会得到 `cbSize=880096291`、tip 被截掉前几个字。
* **转发**：`SendMessageTimeoutW(explorer 的 Shell_TrayWnd, WM_COPYDATA, …, SMTO_ABORTIFHUNG, 1000)`；
  explorer 按 Z 序找「不是自己」的那个 `Shell_TrayWnd`。
  必须转发所有 `WM_COPYDATA`，非托盘登记包直接返回 Explorer 的真实回复；只有 `dwData == 1`
  才解析为图标。`SHAppBarMessage` 同样通过此类窗口通信，只转发图标会让 AppBar 状态查询误报 0、
  自动隐藏设置无效，继而造成底部 72px 预留区与全屏工作区反复切换。
* **安全性**：每条 ADD 都转发给了 explorer，所以宿主进程就算意外死掉，用户托盘里的图标一个不会少；
  新应用在我们死后注册时会自然回到 explorer（那时它又是最新的 `Shell_TrayWnd`）。
* **点击**：`PostMessage(owner, callbackMessage, …)` —— 应用调过 `NIM_SETVERSION ≥ 4` 时用
  `wParam=MAKELONG(x,y)`、`lParam=MAKELONG(msg, uid)`，否则 `wParam=uid`、`lParam=MAKELONG(msg,0)`。
  **一次只发一套 payload**：右键盘同时发 v4+legacy 会让菜单刚弹出就被第二条关掉。
  左键 `WM_LBUTTONDOWN/UP`（+`NIN_SELECT`）、右键 `WM_RBUTTONDOWN/UP`（+`WM_CONTEXTMENU`）、
  中键 `WM_MBUTTON*`、双击 `WM_LBUTTONDBLCLK`。
* `uTimeout/uVersion` 是共享字段：只有 `NIM_SETVERSION` 能修改回调版本，普通新增或更新包中的
  超时值不参与版本判断。`NIM_ADD` 重新登记时重置为 legacy，允许后续显式设置回版本 0。
  失效窗口或投递失败返回失败状态，面板刷新登记信息；不会改用其他应用图标发送点击。
* **宿主窗口活在常驻 `serve` 进程里**（消息线程就是那个进程的主线程）。一次性 spawn 会随进程退出而丢宿主；
  app 退出前用 `execFileSync` 同步发 `tray-host stop`（先销毁窗口再广播 `TaskbarCreated`）。
* **`start` 失败必须熔断**：先确认 explorer 的 `Shell_TrayWnd` 存在，失败返回
  `{"ok":false,"error":"NO_EXPLORER_TRAY"}` 并还原，绝不留下半成品。
* 已知差异：不走 `TaskbarCreated` 广播的应用在我们启动后不会补登记（重启那个应用即可）。
  所以 `tray-list`（读弹层）不能删 —— 它是 `custom`/`native` 两种模式和兜底的来源。

顶部菜单栏的 AppBar 新注册还有额外的兼容要求：仅转发 WM_COPYDATA 在本机不能维持新的顶部预留。
申请/释放菜单栏预留时暂时停宿主，由 Explorer 直接处理后再恢复宿主；常规菜单开合不改变注册。
细节见 [desktop-shell.md](desktop-shell.md)。

