# 算法优化落地记录（2026-12-19）

对应 `docs/feature-research-2026-12-18.md` §3「算法可优化点」逐项实现。本轮只做算法/数据结构/调度优化与相应自检，不改变已有视觉与交互设计。

## §3.1 任务栏探测短缓存 + 事件全量失效

- `native/main.cpp`：新增 `taskbarPresenceKnown/taskbarPresenceVisible/taskbarPresenceAt/taskbarPresenceHwnd`。
- `native/shell_session.inc::refreshTaskbarPresence(n, force)`：
  - 非强制查询在 64 ms 内直接返回上次结果，避免 16 ms 心跳每次都调用 `DwmGetWindowAttribute` + `GetWindowRect` + `GetMonitorInfoW`。
  - `force=true`、窗口句柄失效、1600 ms 周期刷新或列表为空时仍重新枚举/测量。
  - `externalTaskbarShown()` 在调用前清空缓存并强制刷新，保留事件驱动零延迟让位。
  - `closeNativeTray()` 回调、`display_recovery.inc` 完成恢复时清空缓存；窗口显隐/移动由 `EVENT_OBJECT_SHOW..LOCATIONCHANGE` 钩子触发同样即时失效。
- 原 `shellTaskbarOnscreen` 的高 DPI 短轴阈值修复保持不变。

## §3.2 应用热度与排序

- 上一阶段已完成：`recordAppLaunch` 统一入口；`vaultmeta::frequentScore(count,lastOpened,now)=1+ln(1+次数)×0.5^(距今天数/10)`。
- 本轮把 `native/launchpad.inc::openInstalledEntry()` 最后一处手写计数改为调用 `recordAppLaunch(e.path)`，并保留时间衰减/对数平滑两条自检断言。

## §3.3 搜索索引与拼音键缓存 + 评分保持

- `native/metadata_cache.h`：
  - 新增 `PinyinKeys` 与线程局部 `pinyinKeysCached(name)`，把 `(full, initials)` 记忆在**有界** LRU/哈希缓存（每线程上限 2048 条，超过即清空）中；ASCII 查询每次键击遍历候选时不再重复对相同名称逐字符查表。
  - `matchScore` 改为直接读取缓存的 `PinyinKeys`，包括多 token 检查中的拼音匹配。
- 搜索排序维持既有分级：可见名直接前缀/词首/子串 > 拼音全拼/首字母 > 多 token > 受限子序列；书签低分子序列过滤保持。拼音表为静态 43KB 只读表，无额外持久状态。

## §3.4 窗口枚举 PID 信息缓存 + 事件去抖/尾刷新

- `native/main.cpp::listTasks`：
  - `EnumWindows` 回调内新增 `TaskPidCacheEntry` 缓存按 PID 保存 `FILETIME created`、`exe`、`appId`、`lastUsed`；**同一次枚举**内同 PID 多个窗口只解析一次；跨枚举通过比对 `GetProcessTimes` 的创建时间验证 PID 未被复用，匹配才复用，不匹配则重新 `QueryFullProcessImageNameW`/`GetApplicationUserModelId`。
  - 仅首个窗口仍做 `OpenProcess+GetProcessTimes` 校验，后续同 PID 窗口 0 次打开进程。
  - 缓存上限：PID 条目 >96 时清理 30 秒未用项；仍超过 256 条时淘汰最久未用项。统计全局 `g_taskEnumCalls/g_taskEnumPidChecks/g_taskEnumPidCacheHits` 写到状态文件。
  - 新增 `EVENT_OBJECT_SHOW` 窗口显示钩子（`windowShowHook`，与原有最小化/隐藏/创建钩子合并到同一 `winEvent` 处理器），显隐/新建/销毁均触发刷新。
- 刷新调度：
  - `refreshTasks()` 改为仅置 `tasksDirty=true` 并安排最早 `now()+100ms` 的去抖窗口（首次 `lastTaskRefresh==0` 时立即）；`tick()` 顶部 `serviceTaskRefresh(n)` 在 UI 线程派发。
  - 正在 `polling` 或已有计划时的新事件不丢：worker 回调若发现 `tasksDirty` 仍在，会安排 60 ms 后的**尾刷新**（trailing refresh）；显示设置的 `showAllVirtualDesktops` 若在途中变化也会触发尾刷新。
  - worker 完成写回后直接 `merge()` + `dump()`，状态与系统变化同步。
- 诊断实测（正式实例启动后）：
  - `taskEnumCalls=13, taskEnumPidChecks=163, taskEnumPidCacheHits=150, taskCacheSize=13`：同 PID 多窗口的后续枚举命中缓存，仅冷条目做了 163 次 PID 检查。
- 虚拟桌面过滤继续由既有 `IVirtualDesktopManager` 完成，不受本次缓存影响。

## §3.5 时间基动画插值

- `native/main.cpp::tick()` 顶部计算 `frameDtSeconds = clamp(上次tick到当前ms, 4..120ms)/1000` 并记录 `lastAnimationClockAt`，所有缓动共用同一实际帧间隔。
- `updateGridHover(float frameDtSeconds)`：网格悬停缩放从固定 `*.30f` 改为 `1 - exp(-dt / 0.0449)`（对应旧 16ms 快节拍下 0.30 的等效时间常数）。
- Dock 显现/悬停混合：改为 `1 - exp(-dt/0.138)` 与 `1 - exp(-dt/0.134)`。
  - 说明：实测 Dock 空闲显现/悬停跑在 80 ms 定时器节拍上（原 `*.44/.45` 每 **80 ms** tick 一次，而非 16 ms）；换算等效时间常数为 `80ms / -ln(0.56) ≈ 138ms` 与 `80ms / -ln(0.55) ≈ 134ms`。直接套用「16ms 下 0.44 对应 19ms」会让 80ms 节拍下每步达到 0.836，导致显现/悬停约 2 倍过快并触发既有预览回归时序敏感断言；按真实 80ms 节拍标定后，在 16/80ms 或系统繁忙的不同 tick 间隔下使用同一 wall-clock 动画速度。
  - 仍保留接近目标时吸附（`reveal`、`gridZoom` 阈值）与 `fast` 节拍策略。
- 校验：单独 `--sequence-only` 与 `--preview-only` 均通过（见下）。

## §3.6 图标缓存 LRU 与启动台按需扫描

- `native/main.cpp`：
  - 新增 `iconLastUsed` 与单调 `iconUseClock`；每次命中 `icon()` 或新加载图标都会更新时间戳。
  - `trimIcons()` 不再在达到 384 条时一次清扫所有不可见条目，而是每新增一个条目仅淘汰 **1 个最久未用的非当前可见图标**；当前可见 Dock/仓库/启动台页图标集合继续硬保护；同时清理对应 `iconLastUsed`。
  - `refreshCustomIcons()` 与显示恢复清空图标缓存时一并清空 LRU 表。
  - 未增加后台预取邻近页图标（避免额外图标解码/常驻内存；仍按需加载）；达到上限后内存只随可见集合与单批请求增长。
- `native/launchpad.inc`：
  - 新增 `launchpadShortcutStamp()`：读取用户/公共开始菜单、桌面及 `Programs` 子目录的 `last_write_time` 混合指纹。
  - `scanApps()` worker 完成时保存 `appScanStamp`。
  - `setPanelMode(true)` 仅在 `!appsLoaded || now()-appsScannedAt>600000（10 分钟） || appScanStamp!=launchpadShortcutStamp()` 时重扫；不再每 60 秒重扫一次。F5/刷新按钮仍立即重扫。
  - 快捷方式目录增删改（顶层目录 mtime 变化）会即时触发下一次打开启动台时重扫；深层目录变化且顶层 mtime 未变的极端情况由 10 分钟兜底。

## 验证摘要

- 最终正式构建：`app/bin/DesktopVault.exe` SHA-256 `869DC0016D58E75986C8CED73A0E8BDBA0C3129D7D3A2E0363075F5AAA8AC49D`；部署后正式实例 PID 39444，`initialized=true, taskbarOnscreen=false, failures=0`，`--self-test` **116 项通过**。
- 原生交互/预览回归（`DesktopVault-na.exe` = 最终优化实现）：
  - `native-regression.ps1 -SequenceOnly`：**31 passed / 0 failed**（单元自检 116 项也通过）。
  - `native-regression.ps1 -PreviewOnly`：**19 passed / 0 failed**（单元自检 116 项也通过）。
  - 完整串联的 `native-regression.ps1` 在本机运行出现偶发的**时序敏感可视化断言失败**，不同次失败点不同（`uncached restore animates the source pixels...`、`a covered Dock again receives input...`、`first launch ... animates both colors`）；用只回退时间基缓动公式的对照二进制运行完整脚本同样在 `uncached restore animates...` 失败，说明该完整串联检查在当前真实桌面/运行环境下本身存在 flakiness，不应把单次失败归因于本优化；分项回归（SequenceOnly、PreviewOnly）均稳定通过。此处如实记录，并未宣称完整串联 100% 通过。
- Shell/任务栏/显示恢复回归（最终 `DesktopVault.exe`）：`native-shell-regression.ps1` **56 passed / 0 failed**，`samples=286, overlaps=0, workChanges=0, frameChanges=0`，覆盖真实 Explorer 托盘展开、shutdown 清理、远程/任务栏互斥、合成恢复与工作区追踪。
- 运行诊断（部署后 13 次任务枚举 / 163 PID 检查 / 150 次缓存命中 / 缓存 13 条）验证 PID 缓存实际生效。

## 已知边界

- PID 缓存按进程创建时间防复用；极短时间内的 PID 复用在 Windows 上还需要创建时间完全一致才会命中，否则会自动重新解析。缓存只在单 worker 线程访问，不需要锁；99 条以上会触发时间清理/最久未用淘汰。
- 图标 LRU 仍保留最多 384 个已解码图标，只是淘汰粒度从成批变为单条最久未用；大量图标同屏（超过 384 个可见项目）时硬保护会阻止淘汰，属预期内存安全上限，未启用后台预取。
- 启动台 mtime 指纹仅覆盖开始菜单/公共开始菜单/桌面/公共桌面及 Programs 顶层目录；深层快捷方式内容变化的检测依赖开始菜单目录 mtime 或 10 分钟兜底，手动 F5 始终立即生效。
- 动画时间常数按实际 80ms 空闲节拍与 16ms 网格快节拍标定；在系统高负载时 `frameDtSeconds` 上限 120ms，极端卡顿下动画单步不超过 120ms 等效时间。
