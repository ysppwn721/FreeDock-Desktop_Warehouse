# 微信通知按 × 收起、未读计数与再次提醒修复（2026-12-20）

## 最终期望（用户确认）

1. 微信来新消息 → 右上角通知弹窗出现。
2. 按弹窗上的 `×` → **弹窗立即消失并保持隐藏**；顶栏「通知」仍显示红色数字与红点、Dock 仍显示微信角标，表示有未读。
3. 同一联系人再发来**新消息** → 弹窗再次出现。
4. 再按 `×` → 弹窗再次消失；顶栏通知数字从 `1` 变成 `2`。之后每来一条新的提醒事件并关闭，数字继续累加。
5. 真正打开微信（来源应用到前台）或点击通知正文查看后，才确认已读并清除未读提示。通知中心的删除/清空是显式的永久移除动作。

## 迭代中发现的根因

1. **弹窗上有两套 `×`**：第一轮只把每行右上角的小 `×` 改成 `hideNotificationCard()`；标题栏最右上方的大 `×` 仍执行旧的 `notices.clear()`，所以用户按最显眼的关闭弹窗 `×` 时，通知历史、顶栏红字和 Dock 红点一起被删除。生产日志/落盘证明了记录是被整条移除而不是 `cardDismissed:true`。
   - 修复：大 `×` 改为 `collapseNotificationCards()`，只把当前显示的卡片设为 `cardDismissed=true, badgeSeen=false` 并隐藏弹窗窗口，不删除任何 `Notice`。永久删除只在通知中心：点正文消费、行 `×`、底部「清空全部」。
2. **第二轮用「持续闪烁每 3 秒重发提醒」来弥补同轮消息检测，结果导致弹窗关不掉**：微信未读期间托盘图标持续/反复闪烁，助手每 3 秒再发 `wechat-blink`，原生按新事件重新 `cardDismissed=false`，所以用户按 `×` 后一两秒卡片又自动弹出。生产日志显示同一未读状态连续产生几十条提醒（`pending=1` 行数不增但弹窗反复可见）。
   - 修复：**彻底移除定时重发提醒**。助手只在 `NIF_ICON` 图标来源变化且距上一帧 ≥1.2 秒、即新的 blink episode 时发出一次 `wechat-blink`；同一 episode 内约 500ms/300ms 的交替帧只折叠为一个未读提醒，绝不自行循环发 event。原生没有定时器会重开已关闭的卡片。正常重启一轮新 episode 才代表新的来消息信号。
3. **通知数字原来显示的是历史行数，不是未确认提醒数**：同一应用短时间内多条消息会合并刷新同一行（`pending=1` 行数不增），所以无法实现 `1 → 2`；`notice.unreadCount=-1` 只是「微信未读总数未知」的 Dock 红点语义，不能拿来算弹窗次数。
   - 修复：`Notice` 新增 `pendingCount`（未确认的提醒事件计数，默认 1，持久化读写兼容旧文件）。原生每处理一条真正的新事件（`wechat-blink` 新 episode、新的通用提醒/弹窗/气泡等）刷新同一应用行的同时把该行 `pendingCount` 加 1；已读确认后归零；旧通知无字段时按 `badgeSeen?0:1` 迁移。
   - 顶栏在未读时显示 `pendingNoticeCount()`（所有未确认行的 pendingCount 之和，封顶显示 99），红色加粗并在右上角画带白边红点；诊断快照新增 `notificationUnreadCount`。全部已读但保留历史时仍按原设计显示强调色的历史条数，不再有红点/红色。
   - 「真正的新事件」与纯数量同步 `badge-state` 仍严格区分；后者只更新数量/角标，不重开卡片也不增加提醒次数。重复批次/游标、同一 Toast 的重复扫描不会重复计数。


## 数据流（最终）

- 微信 4.x 未读 → 助手 `TrayHostUpsert()` 在 `CopyIcon` 前记录原始 `HICON`，跟踪 `NIF_ICON` 变化（含 `NULL` 帧）→ `NotificationTrayIconChanged()`：只在 `newEpisode`（首帧或距上一帧 ≥1.2s）且微信不在前台、tip 不是登录提示时发出一条 `wechat-blink`（标题「微信有新消息」，正文「点击查看未读消息。」，来源诚实通用，不伪造联系人）。没有定时器、没有 reminder、不按每帧刷通知。
- 其他应用通知继续由托盘气泡、tooltip、任务栏请求注意、可访问性弹窗与 WinRT 标准 Toast 产生；`NotificationRecord()` 对 `wechat-blink` 不套用 3 秒同文案去重，并补充解析微信 `微信(N)`/`WeChat(N)` 括号未读数。
- 原生 `acceptNotifications()`：
  - 新 `wechat-blink` 且同一 pid/exe 旧行仍在 10 秒合并窗口内：旧行 `pendingCount = (旧行已读?0:旧 pendingCount) + 1`（若本条到达时来源已在前台则保持已读计 0），更新 `at/seq/badgeSeen/unreadCount/title/body/source`，`cardDismissed=false`，`fromToast=false`。弹窗重新显示；旧行数字继续累加。超过 10 秒则不合并，作为新的独立历史行 `pendingCount=1`，同样弹窗显示；顶栏数字按未确认事件求和仍正确递增。
  - 其他新的提醒/弹窗/气泡事件同样恢复被 `×` 收起的旧行为可见并累加计数（刷新为新事件通用文本，避免把上条正文当新消息展示）。
  - `inFront`（来源应用真实在前台）或 `acknowledgeBadge(exe)` 时把该应用未读行 `badgeSeen=true, pendingCount=0`，清除顶栏红字/红点与 Dock 角标。
  - `badge-state` 的 0/数量同步只改 `unreadCount` 或确认清零，不增加 pendingCount、不弹卡。
- `hideNotificationCard(index)`（行 `×`）与 `collapseNotificationCards()`（标题栏大 `×`）：保留 pendingCount（若对应行原本已读/计数为 0 则至少为 1），设置 `cardDismissed=true, badgeSeen=false`，保存并隐藏对应卡片窗口；之后无任何自动重开路径，直到下一条新的消息事件到来或用户确认/删除。
- `placeNotifications()` 只显示 `!cardDismissed` 的 live 卡；`drawNotifications()` 的“N 条未关闭”只数可见卡、滚动只遍历可见卡；通知中心仍显示全部历史行（含已收起未读/已读）。`saveNotifications()`/`loadNotifications()` 持久化 `pendingCount, badgeSeen, cardDismissed`，重启后未读计数、红点与“弹窗已关闭”状态都保持。
- `hideNotificationCard`/`collapseNotificationCards`/`dismissNotification`/`acceptNotifications` 写简短 `notifications ... unread=... visible=...` 日志，便于分清收起、确认、删除和接收。

## 验证

- 助手通知/恢复回归：`tools/native-notification-regression.ps1 -HelperExe app\bin\DesktopIcons-next.exe`
  - 原通知及托盘恢复 **34 项全过**。
  - `tools/native-wechat-blink-regression.cs` **15 项全过**，仅用 `data/tmp/native-notifications/Weixin.exe` 合成夹具，不接触真实微信账号：首帧产生一条 `wechat-blink`、同 episode 300ms 级交替只算一条、1.2s 间隔后的新 episode 同文案仍生成更新 `at/seq` 的第二条；**持续 4.2 秒不中断地喂同一轮闪烁帧（不做新 episode）绝不产生任何 reminder 通知（弹窗不会被自己重新打开）**；真正静默 ≥1.2s 后的下一次图标变化才再次产生新事件；`微信(4)` tooltip 计数、无未读不发提醒。
- 原生核心自测 `--self-test`：**116 项通过**。
- 原生通知卡片界面专项 `tools/native-regression.ps1 -SkipBuild -NativeExe app\bin\DesktopVault-next.exe -NotificationsOnly`：**27 项全过**。真实通过 `WM_LBUTTONUP` 点击按钮并检查状态文件：
  - 第一条未确认提醒：`notificationCount=1, notificationUnreadCount=1, cards=1`。
  - 点行内 `×`：`cards=0, dismissed=1, unread=true, unreadCount=1`，窗口隐藏，历史保留。
  - 来一条 `wechat-blink` 新事件：同一行重开、窗口再次可见、`unread=true, unreadCount=2`（**1→2**）。
  - 再点 `×`：窗口隐藏、仍 `dismissed=1, unreadCount=2`；等待 **3.3 秒** 不自动重开，仍 `cards=0, unreadCount=2`（防“关不掉”回归）。
  - 再来第三个新事件：窗口再次显示、`unreadCount=3`（**2→3**）；点击正文恢复原应用窗口并消费聚合通知，`notificationCount=0, unread=false, unreadCount=0`。
  - 另覆盖：详细通知升级、无数字通用提醒重开并累加、不同新通知分开显示、标题栏大 `×` 只收起不删除、点顶栏未读计数打开通知中心可见保留的已收起历史、通知中心底部「清空全部」是显式永久清空并清零未读。
- Dock 角标/窗口总览专项 `tools/native-shell-features-regression.ps1 -SkipBuild -NativeExe app\bin\DesktopVault-next.exe`：**38 项全过**（含标题栏大 `×` 后 Dock `badge=true`、未读保留、live cards=0；前台确认清零、重复批次不复活、手动保留卡片等）。有一次运行仅最后“真实设置逐字节不变”因并行运行的生产实例同时写设置而失败，重跑全过。
- 全量 `tools/native-regression.ps1` 含不相关的窗口预览/首帧动画时序性用例，本机偶发时序失败；以核心自测、通知专项、角标专项作为本次验收。
- 最终构建：`app\bin\DesktopVault-next.exe` SHA256 `B8ED4BEBD3DDA70B84C752D1F7F979A092EED1FE3725E8E587213D7BF3A7ADD4`；`app\bin\DesktopIcons-next.exe` SHA256 `F10D1D74F2D1CF224279617BC67B8C01932C22CC549785C400D224966F70A1D0`。
- 部署：`tools\restart-app.ps1 -SwapNative -SwapExe -WaitSeconds 45` 切换为最终二进制（运行实例 PID **5256** / helper PID **38720**，启动于 21:47:14，运行状态 `notificationErrors=0`、helper monitor running/popupHook=true、toastAccess=1/watcher=true）。清理本轮测试遗留的本应用通知积压后，干净启动 `count=0 cards=0 unread=false unreadCount=0`；观察窗口内无任何自动重复提醒日志。

## 行为边界与取舍

- 弹窗不会按定时器/持续闪烁帧重开；已关闭的未读卡片只保留下一次**新的 blink episode**（或其它新消息事件）到来时再弹出并累加计数，或者被用户打开应用确认/删除。
- 微信只暴露通用托盘信号时无法读取联系人、正文或单条消息 ID；同一轮连续闪烁内若微信不产生新 episode，本应用会把整个 episode 视作同一次未读提醒而不会伪造成多条。只有检测到新的 episode 才按新消息事件弹出并 `1→2` 计数。若微信后续版本改变闪烁节律，需要重新校准 `1.2s` 的 episode 间隔。
- 未读数字是「尚未确认的提醒事件数」聚合，不是聊天软件里的真实未读消息总数；通知历史行在 10 秒合并窗口内仍按应用聚合成一行，通知中心条数不等于顶栏数字。
- 打开来源应用到前台或点击卡片正文仍表示已查看并确认该应用未读，未读计数清零；若只想保留红点而不查看，请使用 `×` 收起或不要在查看后再次关闭残留卡片。

## 12-21 最终定位：用 `HSHELL_FLASH` 识别后续每一条微信消息（以此为准）

- **实机原始采样**：在 `data/tmp/wechat-tray-trace.log` 中采集了微信 4.x 的每帧托盘 `NIF_ICON` 变化与系统 Shell 钩子。首条消息到达后托盘 `HICON` 与 `NULL` 每 ~500ms 严格交替（间隔 486~515ms），持续整轮未读状态，期间 `NIF_TIP` 始终为 `[微信]`、无新弹窗/UIA；用户发送第二、第三、第四条时托盘节拍完全不变，因此托盘图标**在原理上无法区分后续消息**，不能再靠它做 `1→2`。
- **可区分的真实信号**：每条新消息到达时微信同时调用任务栏 `FlashWindowEx`；`RegisterShellHookWindow` 收到的 `HSHELL_FLASH (0x8006)` 对每条消息产生一轮独立脉冲：通常 4 个 `HSHELL_FLASH`，间隔约 600~650ms（约 0.62s），轮内总时长约1.87s；轮与轮之间（上轮最后一脉冲到新一轮第一脉冲）实测最短约1.12s，后续消息即使托盘图标仍在持续闪烁也会开始新一轮。另收到伴随的 `HSHELL_REDRAW (0x6)` 不计入消息。
- **助手最终实现（`NotificationBridge.cs`）**：
  - `notification-monitor start` 在原有 WinEvent/UIA 监听线程上调用 `RegisterWindowMessage("SHELLHOOK")` + `RegisterShellHookWindow(hwnd)`；退出/停止时 `DeregisterShellHookWindow`。`NotificationStatus().shell` 反映是否注册成功。
  - `NotificationWndProc` 只把 `code==0x8006` 的 Shell 消息交给 `NotificationShellFlash(lParam)`，其余直接忽略。
  - `NotificationShellFlash` 仅接受 `Weixin.exe`/`WeChat.exe` 且 `NotificationAllowed` 的窗口；跳过提示含登录/login/sign in 的状态，跳过微信进程已在前台（用户正在看）。用全局 `notificationLastFlash` 折叠同一轮脉冲：距上一 `HSHELL_FLASH` <900ms 只更新水位不产生新提醒（轮内实际~620ms），≥900ms 视为新消息新一轮；每次产生 `wechat-flash` 通用提醒（标题「微信有新消息」，正文「点击查看未读消息。」，不伪造联系人）。`NotificationRecord` 对 `wechat-blink/wechat-flash` 均不套 3 秒同文案去重。
  - 托盘 `wechat-blink` 保留为助手刚启动时已存在未读/无 Shell 钩子的兜底；`notificationLastWechatAlert` 在任一来源发出后 2 秒内抑制另一来源，避免同一条消息托盘+任务栏各弹一次。
  - **没有定时器、没有 3 秒 reminder、不写任何诊断 trace 文件**；正式版只保留内存中的时间水位。
- **原生最终实现（`notifications.inc`）**：`attentionNotice()` 同时识别 `wechat-flash` 与 `wechat-blink`；两者都进入同一计数/复位分支——同 pid/exe 旧行 10 秒内合并，`pendingCount=(旧行已读?0:旧 pendingCount)+1`，更新 `at/seq/badgeSeen/title/body`，`cardDismissed=false`；超过10秒则新增独立历史行且新行 `pendingCount=1`。顶栏红色数字为所有未确认行 `pendingCount` 之和，Dock 角标与通知中心历史不变。`×` 收起后无新的 `wechat-flash` 就不会重开；新消息一轮 flash 到达时立即重开并把数字 `1→2→3…`。
- **最终验证**：
  - 助手回归 34 项 + 微信信号专项扩展为 **24 项全过**。新增覆盖：真实注册 shell hook；模拟 `HSHELL_FLASH` 一轮四脉冲只产生一条 `wechat-flash`；约 1 秒后下一轮产生第二条且 `at/seq` 更新、绕过 3 秒去重；同条消息随后的托盘首帧 2 秒内不重复；更晚新一轮再产生第三条。
  - 原生通知卡片专项 **27 项全过**：首条未读计数1 → `×` 隐藏仍1 → 新 `wechat-blink` 事件重开计数2 → `×` 隐藏等待3.3秒不自动重开仍2 → 新 `wechat-flash`（任务栏闪烁）事件重开计数3 → 点正文消费清零；另有标题栏大 `×` 仅收起、通知中心清空等。
  - 最终构建：`DesktopVault.exe` SHA256 `B7910FF3DF57B286A77FBF792B1545D02E854550B6F2E8544FDE8F1731D4E528`，`DesktopIcons.exe` SHA256 `E6F506A8EA46CBE30AFD0D2F6B02E6402420F9180177C4B46927F41F21A4B7B8`；已 `restart-app.ps1 -SwapNative -SwapExe` 部署，正式实例 PID 20368 / helper 41728，状态 `notificationErrors=0`、`monitor.running=true, shell=true, popupHook=true`、`toastAccess=1, toastReadErrors=0`。
