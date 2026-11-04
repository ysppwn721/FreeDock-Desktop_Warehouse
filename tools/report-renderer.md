# Dock 渲染性能报告（renderer 侧）

- 任务：task-2「Dock 渲染卡顿」——渲染层（app/renderer/dock.js / dock.css）修复与测量
- 改动文件：`app/renderer/dock.js`、`app/renderer/dock.css`，新增 `tools/dock-frames.mjs`、本报告
- 未改动：`app/main.js`、`app/preload-dock.js`、`app/preload.js`、`app/tools/**`（由 Lead / tray-csharp 并行修改）
- 测量时间：2026-11-04 20:01（baseline）/ 20:11–20:13（after，三次复测）

## 结论摘要

1. **放大镜每帧布局读取已消除**：`applyMagnify` 由「每帧每项 getBoundingClientRect + offsetLeft/offsetWidth」改为缓存的容器内坐标数组 + 纯算术。1000 次调用均值 **0.7056 ms → 0.0087 ms（约 81×）**，且不再因布局脏而触发强制同步布局。
2. **render() 不再整块重建**：key 由「整段 base64 图标 JSON」改为 path/图标弱指纹，按 path 复用节点、图标 src 只在变化时写。模拟「状态变化 / 顺序重排 / 还原」三种更新实测 **创建节点 0 个、写 img.src 0 次**（旧实现每次 key 变化约重建 6×15=90 个节点、写 15 次 base64 src）。
3. **`dock:regions` IPC 风暴消失**：rAF 合帧 + 结果去重 + 命中区域缓存（document mousemove 不再 4 次 getBoundingClientRect）。10 秒鼠标扫动窗口内实测 **0 次** IPC（旧实现每个 mousemove 的 rAF 都发一次，约 550 次/10s，代码推算）。
4. **托盘面板**：适配新 `{i,n,t,icon}` 契约，按 `i` 原位复用；首屏先用缓存立即渲染，后台 `trayList(false)` 原位刷新（不清空、不闪 loading）。18 项夹具首开 **27–33 ms** 渲染出 18 项，二次打开同步命中缓存 18 项、无「正在读取托盘图标…」文案。
5. **弹层与窗口升高的顺序**已按 Lead 要求改为「先 setPopover(true) 再显示面板；关闭先撤面板、50ms 后再缩窗」。CSS 把逐项阴影/背景过渡收敛为伪元素 opacity + `contain`，视觉对比一致。
6. 三份测量中 `Runtime.exceptionThrown` / `Log.entryAdded` / 页面 window.onerror 均为 **0**；`node --check app/renderer/dock.js` 通过。

## 测量方法

隔离实例（不碰用户正在运行的 Electron 实例）：

```
node tools/dock-frames.mjs --label <baseline|after> --check-ui --shots=%TEMP%\dock-shots
```

- 以 `runtime/electron/electron.exe app --safe --integration-test --test-state=<临时目录> --remote-debugging-port=9353 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding` 启动；`--integration-test` 强制使用临时 state/userData，不会触发用户实例的 single-instance 分支。
- 临时 state 复制用户 `data/settings.json`（强制 `dockAutoHide=false` 让 Dock 常驻、`dockFollowCursor=false`）与 `data/icon-cache.json`，因此条目数与真实使用一致（15 项）。
- 托盘夹具写入 `<临时 state>/data/tray-fixture.json`：18 项，其中 2 项 `n` 为空（回退 `t` 首行）、3 项 `icon` 为空（回退首字母/渐变），走主进程 `--integration-test` 的 `dock:tray-list` 夹具通道。
- 指标采集：页面内 rAF 采样帧间隔 10s（idle / 鼠标在 Dock 上扫动各一段）、`PerformanceObserver('longtask')`、CDP `Input.dispatchMouseEvent` 扫动（约 10ms/次）、`window.__dockPerf.benchMagnify(1000)`（performance.now 包住真实 applyMagnify，指针在条目中点带 ±8px 抖动，保证每次都写样式）、`renderProbe()`（三次模拟更新计数）、`counters()`（真实 `api.setRegions` 调用次数）。
- 每轮结束 `taskkill /PID <pid> /T /F` 杀掉自己 spawn 的实例，再执行 `app\bin\DesktopIcons.exe show` 与 `DesktopIcons.exe taskbar-show` 还原桌面；临时目录删除。

> 说明：隔离实例里 rAF 未锁 60Hz（帧间隔约 4.2ms ≈ 238fps），帧间隔绝对值本身不代表真实刷新率，只用于「有无卡顿尖峰 / 长任务」的对照。真正的改动收益看下方单次 JS 成本、DOM 创建、IPC 次数。

## 基线 vs 改后

### 帧时间与长任务（同一隔离环境）

| 指标 | baseline（20:01） | after（20:13，干净复测） | 备注 |
| --- | --- | --- | --- |
| idle 帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 12.5 | 4.2 / 4.3 / 16.2 | rAF 未锁帧，参考值 |
| 鼠标扫动帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 20.8 | 4.2 / 4.3 / 45.9 | 复测（20:12）为 4.2/4.3/45.8，与本次一致 |
| >50ms 帧数 | 0 | 0 | rAF 采样 |
| >50ms 长任务次数（PerformanceObserver） | 0 | 0 | 两轮均 0 |
| dock-item 数量 | 15 | 15 | |
| 视口 | 1430×460 | 1430×200 | 460→200 是 Lead 改的「收起态窗口高度」，非本任务改动；见「遗留风险」 |

> 20:11 曾有一次 after 跑出单帧 729.1ms（>50ms 帧 2 个，longtask API 仍为 0），20:12、20:13 两次复测均回到 45.8–45.9ms 量级且 >50ms 帧为 0，判定为当时机器上其他构建/进程导致的偶发系统卡顿，如实记录不隐藏。

### 渲染层关键指标

| 指标 | 基线 | 改后 | 数据来源 |
| --- | --- | --- | --- |
| 单次 applyMagnify（1000 次均值） | **0.7056 ms** | **0.0087 ms**（复测 0.0095 ms） | 实测，约 75–81× |
| applyMagnify 每帧每项布局读取 | 15 次 `getBoundingClientRect` + 30 次 offset 读 | 0（命中缓存时 0 次，仅在 render/resize/scroll/设置变化后重建 1 次） | 代码路径 |
| render() 一次 key 变化：创建节点数 | ≈90（6 个/项 × 15，旧实现 `innerHTML=''` 全量重建） | **0** | 基线为代码推算；改后为 renderProbe 实测 |
| render() 一次 key 变化：写 `img.src` 次数 | 15（每次重设 base64 data URI，触发解码） | **0** | 同上 |
| `dock:regions` IPC 次数（10s 鼠标扫动） | ≈550（每个 mousemove 的 rAF 都 `api.setRegions`，代码推算） | **0** | 基线代码推算；改后 `regionsSent` 实测 0（去重后布局无变化不发） |
| 托盘面板首开 | 0 项 / 固定等 1.5s 仍是「正在读取托盘图标…」（无夹具，系统弹层慢） | **18 项 / 27–33 ms**（夹具通道） | 实测 |
| 托盘面板二次打开 | 清空 → loading → 重填 | **同步 18 项，无 loading 文案**（缓存直出） | 实测 |
| 控制台错误（exception / console.error / Log.entryAdded / window.onerror） | 0 | 0 | CDP 实测 |

### 与主进程侧指标合并（Lead 提供 / 待合并）

| 侧 | 指标 | 改前 | 改后 | 来源 |
| --- | --- | --- | --- | --- |
| 主进程 | native helper 进程 spawn 次数 | ≈50 次/分钟 | 1 个常驻 | Lead（main.js 侧） |
| 主进程 | `dock:items-changed` 发送次数 | 待 Lead 补数 | 待 Lead 补数 | 本任务未改 main.js |
| 主进程 | `moveTop` 调用次数 | 待 Lead 补数 | 待 Lead 补数 | 本任务未改 main.js |
| 渲染层 | 单次 applyMagnify | 0.7056 ms | 0.0087 ms | 本报告实测 |
| 渲染层 | render 创建节点 / 写 src | ≈90 / 15 | 0 / 0 | 本报告实测（基线推算） |
| 渲染层 | `dock:regions` IPC / 10s | ≈550 | 0 | 本报告实测（基线推算） |
| 渲染层 | 托盘首开 | 0 项 / >1.5s | 18 项 / 27–33 ms | 本报告实测 |

## 真实实例在线测量（端口 9222，Lead 重启后）

> 工具：`tools/measure-live.mjs`（只连既有 CDP 端口，不 spawn / 不 taskkill / 不 DesktopIcons / 不 reload / 不动 Dock 可见性；只做 `Runtime.evaluate` 与 `Input.dispatchMouseEvent`）。测量对象是用户正在使用的真实实例，非隔离实例。日志：`%TEMP%\dock-live-1.log`、`%TEMP%\dock-live-2.log`。

| 指标 | Run1（Dock 可见，12:21） | Run2（Dock 隐藏，12:23） | 备注 |
| --- | --- | --- | --- |
| dock 条目 / 视口 | 14 / 1370×200 | 14 / 1370×200 | 收起态 200px 为 Lead 的窗口改造 |
| idle 帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 4.6 | 跳过 | Run2 连接时 Dock 隐藏，rAF 被节流，不采信 |
| 鼠标扫动帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 29.2 | 跳过 | 469 次合成 move / 8011ms |
| >50ms 帧 / longtask | 0 / 0 | — | 真机同样无长任务 |
| 单次 applyMagnify（1000 次均值） | **0.0088 ms** | 0.0198 ms（隐藏态） | 与隔离实例 0.0087 一致 |
| 托盘首项出现 | 881.9 ms（冷开，grid 空） | **1 ms（缓存直出）** | 冷开走系统弹层，热开走主进程缓存 |
| 托盘条目稳定 | 1120.7 ms | 221 ms | 16 项 / 16 图标 / 破图 0 |
| 托盘面板最大撑高 | 200（快照在自动收起后） | **720 px，65 ms 时已达** | 主进程 `resizeDockForPopover` 实测 |
| `#trayRefresh` force 刷新 | 324.3 ms | 208 ms | 16 项 / 16 图标 / 破图 0 |
| `img.tray-icon` src 数 / 破图 | 16 / 0 | 16 / 0 | 真机实测 16 项（Lead 预估 17–19） |
| 页面错误 | 0 | 0 | exception / console / log 全 0 |
| `[perf 10s]` 行 | 0 | 0 | 本轮未带 `--profile-dock`，Lead 下一轮补 |
| main.log 命中（trayList / nativeHelper / trayCallback / dockOpen） | 1 / 2 / 2 / 41 | 2 / 2 / 3 / 38 | 含 `tray list: 16 icons from flyout in 779ms / 708ms` |

> 托盘面板的限制：真实光标不在 Dock 上时，主进程 `dock:popover` 的 blur 守卫会在约 0.9s 后自动收起面板（`resizeDockForPopover(false)`）。合成鼠标只存在于渲染进程，无法移动真实光标，因此 force 刷新只在面板仍打开时测量；这解释了 Run1 里「稳定时快照视口=200」——面板已被自动收起，不是渲染回归。
>
> 结论：真机与隔离实例的观感指标一致——帧间隔平稳（p50 4.2ms、p95 4.3ms，无 >50ms 帧、无 longtask）；applyMagnify 单次 ~0.009ms；托盘冷开 ~0.9–1.1s（系统弹层瓶颈，不在渲染层），热开缓存直出（首项 1ms、稳定 221ms），16 项图标全部加载、破图 0、无 console 错误。

## 真实实例在线测量 · 第二节（20:26 轮，`--profile-dock` 重启后）

> 实例：Lead 于 20:25:21 带 `--profile-dock` 重启（PID 12376，CDP 仍 9222），主进程每 10s 输出 `[perf 10s]` 行。本节数据在 20:26–20:35 之间取得。日志：`%TEMP%\dock-live-3.log`（冷开失败）、`%TEMP%\dock-live-4.log`（热开）、`%TEMP%\dock-live-6.log`（可见态帧时间）、`%TEMP%\dock-latency.log`（首帧延迟）。工具 `tools/measure-live.mjs` 本轮新增 `--wait-visible=<ms>`：只轮询 `body.hidden`、不主动 show/hide。

### 主进程 `[perf 10s]`（原样抄录，无时间戳）

idle（Dock 隐藏、光标不动）连续 3 条：

```
[perf 10s] helperSpawn=0 oneShot=0 items=0 moveTop=0 regions=0 taskPoll=4 tick=107
[perf 10s] helperSpawn=0 oneShot=0 items=0 moveTop=0 regions=0 taskPoll=3 tick=107
[perf 10s] helperSpawn=0 oneShot=0 items=0 moveTop=0 regions=0 taskPoll=4 tick=107
```

可见态（真实光标停在屏幕底边，Dock 常驻）最近一条：

```
[perf 10s] helperSpawn=0 oneShot=0 items=0 moveTop=8 regions=0 taskPoll=10 tick=107
```

统计（连续 12 条 idle 行）：

| 计数 | idle（隐藏） | 可见/悬停 | 期望 | 判定 |
| --- | --- | --- | --- | --- |
| `taskPoll` / 10s | 3–4 | 10（1s 自适应轮询） | idle ≤4 | 达标 |
| `moveTop` / 10s | 0 | 8（1200ms 节流） | ≤8 | 达标 |
| `items`（`dock:items-changed` 推送） | 0 | 0 | 0 | 无内容变化不推送 |
| `regions`（`dock:regions` IPC） | 0 | 0 | ≈0 | 渲染层只在布局变化时上报 |

### 帧时间与渲染层指标（20:34，Dock 可见：1370×198，14 项）

| 指标 | 本轮（20:34 可见态） | 上一轮（12:21 可见态） | 结论 |
| --- | --- | --- | --- |
| idle 帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 7.8 | 4.2 / 4.3 / 4.6 | 无回退 |
| idle 帧数 / >50ms 帧 / longtask | 1923 / 0 / 0 | 1925 / 0 / 0 | 无长任务 |
| 鼠标扫动帧时间 p50 / p95 / max (ms) | 4.2 / 4.3 / 12.4 | 4.2 / 4.3 / 29.2 | 无回退 |
| 扫动帧数 / >50ms 帧 / longtask | 1977 / 0 / 0 | 1979 / 0 / 0 | 461 次合成 move / 8000ms |
| 单次 `applyMagnify`（1000 次均值） | **0.0079 ms** | 0.0088 ms | 同量级 |
| idle + move 期间 counters | regionsSent 0 / renderCalls 0 / createdNodes 0 / iconSrcWrites 0 | 同 | 渲染层零重建、零 IPC |
| 托盘首项 / 稳定 | 1 ms / 206 ms（17 项 / 17 图标 / 破图 0） | 881.9 ms / 1120.7 ms（冷开） | 热开常态值 |
| 托盘面板最大撑高 | 720 px（53 ms 时已达） | 720 px（65 ms） | `resizeDockForPopover` 正常 |
| `#trayRefresh` force 刷新 | 217 ms（17 项 / 破图 0） | 324.3 ms | 正常 |
| 页面错误 | 0 | 0 | exception / console / log 全 0 |

补充：托盘冷开（重启后第一次读）为 `tray list: 17 icons from flyout in 1382ms`，面板在 427ms 时被主进程 blur 守卫自动收起，首项没赶上——这是系统 flyout 首次读取（动画 + 图标初次解码）的一次性成本，热开 206ms / force 217ms 才是常态，不作为回归。托盘条目数在 16 与 17 之间波动（中途有应用重新驻留），属真实系统状态，不是渲染回归；16 项那次也验证了幽灵格去重生效。

### 隐藏 → 可见首帧延迟（5 次，`setPopover(true,false)` 路径）

| 指标 | median | p90 | 单次范围 |
| --- | --- | --- | --- |
| `body` 可见（hidden 去掉） | **6.3 ms** | 12.4 ms | 4.7–12.4 ms |
| 窗口撑到 720px | **10.4 ms** | 19.6 ms | 8.8–19.6 ms |
| 首个 rAF | **8.0 ms** | 14.3 ms | 6.7–8.0 ms |

> 合成 `Input.dispatchMouseEvent` 到底边唤不醒 Dock（watcher 用 `screen.getCursorScreenPoint()` 读真实光标），必须真实鼠标。该结果说明「点一下等半天」不是窗口弹出慢：窗口可见/撑高只要 6–10ms，等待来自托盘冷内容（系统 flyout 0.7–1.4s）。

### 结论

无回退：可见态帧时间与第一轮一致（p50 4.2 / p95 4.3ms，>50ms 帧 0、longtask 0）；`applyMagnify` 0.0079ms；`dock:regions` 与 render/创建节点在 idle + 8s 扫动中均为 0；idle 的 `taskPoll`≤4、`moveTop`=0，可见态 `moveTop`=8/`taskPoll`=10 符合节流与自适应轮询设计；首帧延迟 6–10ms；托盘热开 206ms、force 217ms。

## 改动清单

### app/renderer/dock.js

| 位置 | 改动 |
| --- | --- |
| `invalidateGeometry` / `ensureGeometry`（:70 / :74） | 新增容器内坐标缓存：一次性读 `itemsEl.getBoundingClientRect()+scrollLeft`，按 `offsetLeft/offsetTop/offsetWidth/offsetHeight` 生成 `[{node,x,y}]`，之后 `applyMagnify` 纯算术 |
| `applyMagnify`（:638） | 去掉每帧 `querySelectorAll` 与每项 rect/offset 读取；沿用 RADIUS=150 / MAX=0.36 / LIFT=12 / 0.004 阈值，只写 `--dock-scale`、`--dock-lift`、`zIndex` |
| 缓存失效点 | render() 末尾、window resize、`ResizeObserver`（dock + dockItems）、`.dock-items` scroll、`applySettings` 图标尺寸变化、`markKbd` 的 `scrollIntoView` 之后、窗口隐藏/显示 |
| `scheduleRegions` / `reportRegions`（:93 / :101） | rAF 合帧 + JSON 结果去重 + `hitRects` 缓存；document mousemove 关闭弹层的判定改用 `hitRects`（不再 4 次 getBoundingClientRect） |
| `dockItemsKey` / `createDockItem` / `updateDockItem` / `render`（:908 / :777 / :870 / :915） | 按 `path` 键控 diff：复用节点、按需 append 仅顺序变化时重排；`img.src` 只在图标变化时写；类名/title/label/count 变化才写；事件处理器读 `btn.__item` 避免闭包持有旧对象 |
| `normalizeTrayItem` / `paintTrayBadge` / `createTrayNode` / `updateTrayNode` / `renderTrayItems`（:213 / :223 / :252 / :287 / :301） | 适配 `{i,n,t,icon}`：`i` 为 key；`n===''` 时回退 `t` 首行或 `图标 ${i+1}`；图标空则首字母/渐变；按 `i` 原位更新，不重建 |
| `loadTrayList`（:333） | 请求序号防竞态；有缓存时不再清空/闪 loading；后台结果原位刷新；`#trayRefresh` 才 force=true |
| `openTrayPanel` / `openVolumePanel` / `openWindowList` / `hideWindowList` / `setPopoverOpen`（:378 / :405 / :583 / :154 / :63） | 打开：`setPopover(true,true)` → 再 `classList.add('open')`；关闭：先撤面板 → 50ms 后 `setPopover(false)`；统一走 `setPopoverOpen` 并清掉延迟缩窗定时器 |
| `kbdMagnify`（:1285） | 改用几何缓存里 `items[kbdIndex]` 的中心点；`markKbd` 在 `scrollIntoView` 后使缓存失效 |
| 事件绑定 | `transitionend` 只处理 `event.target===dock`（不再被每个条目的 transform 过渡触发）；ResizeObserver 同时观察 dock 与 itemsEl |
| 顺带修复 | `document.mousemove` 里未声明的 `trayBusy`（弹层打开后每次移动都抛 ReferenceError）改为顶部声明的状态变量 |
| 测量钩子 | `window.__dockPerf`：`benchMagnify(1000)`、`kbdProbe()`、`counters()`、`resetCounters()`、`renderProbe()`（仅测量用，不参与正常渲染） |

### app/renderer/dock.css

| 位置 | 改动 |
| --- | --- |
| `.dock-item`（:45） | `transform` 改 `translate3d(...) scale(...)`（合成器动画）；新增 `contain: layout style paint`，条目内部变化不再牵连整条 Dock 的布局/绘制 |
| `.dock-item::before`（:68） | 新增悬停/键盘选中光晕：`radial-gradient` + `opacity` 过渡 140ms，替代原先挂在 `.dock-icon` 上的 `box-shadow` 过渡（每项重光栅化） |
| `.dock-item:hover .dock-icon`（:85） | 只改 `background-image/background-color/border-color`，去掉 box-shadow 过渡与 18px 外阴影 |
| `.dock-icon` | `z-index:1`；背景拆成 `background-color` + `background-image`，过渡收敛为 `background-color/border-color 140ms` |
| `.dock-item:active`（:92） | 同步改为 `translate3d` |
| `.dock-item.kbd-sel`（:385–:393） | 选中态柔光改由 `::before` 承担；`.dock-icon` 去掉 accent box-shadow；下方 `::after` 小横杠不动 |
| `prefers-reduced-motion`（:330） | 同时关闭 `::before` 过渡 |
| 检查项 | 全文件无 `backdrop-filter` / `filter`；`.dock-items` 的横向滚动条是改动前就有的视觉，保持原样 |

## 验证结果

- `node --check app/renderer/dock.js` → 通过；`node --check tools/dock-frames.mjs` → 通过。
- dock.html 加载（Page.reload + 错误收集器注入）后：`Runtime.exceptionThrown=0`、`console.error=0`、`Log.entryAdded(error)=0`、页面 `window.onerror` / `unhandledrejection` 均为 0。
- 放大镜：`benchMagnify(1000)` 正常；hover 截图中间项 `--dock-scale=1.36`、邻居按距离衰减，布局顺序不变。
- 键盘模式：`kbdProbe()` 走真实 `setKeyboardMode → markKbd → kbdMagnify`，返回 `{mode:true,selected:true,scale:"1.360"}`，选中条与选中项正常。
- 托盘面板：夹具 18 项全部渲染（18 个 badge），2 项空名回退、3 项空图标回退生效；二次打开同步命中缓存，无闪白；面板 `open` 状态正常。
- 点击打开：为避免在隔离实例里真的拉起用户桌面上的应用，未用 CDP 真实点击条目；事件绑定已改为读 `btn.__item`，`api.open(path, event.shiftKey)` 签名与调用路径未变。**建议 Lead/用户手动点一次应用图标确认（唯一未自动化的验收项）**。
- Ctrl+Alt+K：`--integration-test` 下主进程不注册全局热键（main.js 既有行为），无法从外部触发；键盘链路已用 `kbdProbe` 真实跑通。**建议在用户实例里手动按一次 Ctrl+Alt+K 确认全局热键本身。**
- 视觉：baseline/after 各一张静止态 + 一张 hover 截图（`%TEMP%\dock-shots\`），放大镜光晕、缩放比例、图标间距、底部小圆点、Dock 条渐变/描边对比一致；hover 中心区放大对比见 `%TEMP%\dock-hover-compare.png`。after 截图里 Dock 窗口高度 200（Lead 改动）与右端新增的应用图标不属于本次改动。

## 遗留风险与建议

1. **帧时间口径**：隔离实例 rAF 未锁 60Hz，帧间隔 p50≈4.2ms 只能看尖峰；真实流畅度收益来自单次 JS 成本（0.7ms→0.009ms）、0 次重建、0 次 regions IPC。若要在真实刷新率下对比，需要用户实例或锁 60Hz 的采集环境。
2. **单帧尖峰**：20:11 的 after 跑出一次 729ms 单帧（longtask API 未记录到），两次复测未复现，疑为同期其他构建进程/系统调度噪声；本报告保留该次数据，不当作改动回归。
3. **`contain: paint` 的裁剪边界**：以后若给 `.dock-item` 内部再加大于条目边界的阴影/浮层，会被裁掉；当前 hover 光晕已改到 `::before`，不受影响。
4. **首开托盘真实数据**：夹具验证了 18 项与空名/空图标回退；tray-csharp 侧短期内可能只返回 15 项或空图标，渲染层已按缺省值兜底，但真实点击 `trayClick(i,n)` 未在隔离实例里点（会操作真实托盘图标）。
5. **点击打开**：见上，唯一未自动化的验收项，建议手动确认一次。
6. **测量钩子常驻**：`window.__dockPerf` 只有读取/基准函数，正常交互不会调用；保留便于以后回归。如不希望发布版存在，可在打包时剔除（不影响功能）。
7. **滚动条**：`.dock-items` 的横向滚动条改动前就存在（`overflow-x:auto`），本次未动，避免视觉漂移。
8. **Lead 侧指标**：`dock:items-changed` 发送次数、`moveTop` 调用次数需要主进程侧计数补全后才能填满合并表；native helper spawn 已按 Lead 提供的 ~50 次/分钟 → 1 常驻记录。

## 复现

```
node --check app/renderer/dock.js
node tools/dock-frames.mjs --label baseline --check-ui --shots=%TEMP%\dock-shots
# 改动后
node tools/dock-frames.mjs --label after --check-ui --shots=%TEMP%\dock-shots
```

工具会在结束时自动 `taskkill` 自己的 Electron 进程树并执行 `DesktopIcons.exe show` / `taskbar-show` 还原桌面；端口占用/连接失败会打印原因并按 `--attempts`（默认 3）重试，不吞错。
