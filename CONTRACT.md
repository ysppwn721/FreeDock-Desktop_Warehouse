# 桌面仓库 (Desktop Vault) — 冻结接口契约 v1

> 任何一方都不得改动本文件中的字段名/行为语义。需要新增字段请只在末尾追加，并保持向后兼容。
> 当前运行环境：C++17 / Win32 / Direct2D / DirectComposition，Windows 11；系统集成复用 .NET Framework 4.x 助手。启动入口 app/bin/DesktopVault.exe。下文 JS 接口为历史实现参考，settings.json 的字段语义与数据兼容性继续保留。

## 0. 目录与所有权（写作用域，禁止越界）

| 路径 | 所有者 | 说明 |
|---|---|---|
| `app/main.js`, `app/preload.js`, `app/package.json` | Lead | 主进程、桥、窗口/热键/托盘 |
| `app/renderer/**` | renderer-ui | 页面、样式、交互、mock |
| `app/lib/**`, `test/**` | core-lib | 纯 Node 逻辑 + 单元测试 |
| `data/**`, `backups/**`, `logs/**`, `assets/**`, `runtime/**` | Lead | 运行时生成 / 资源 |
| `CONTRACT.md`, `使用说明.md`, `启动.vbs` | Lead | 文档与启动器 |

## 1. 产品形态

全局热键（默认 `Control+Alt+Space`）呼出一个**无边框、半透明、圆角、居中**的悬浮面板，覆盖桌面图标。
面板左侧是「分栏」导航：`全部 / 快捷方式 / 文件夹 / 文件 / 收藏 / 最近` + 用户自定义分组。
右侧是对应分栏的图标网格。点击即打开；面板不移动、不删除用户桌面上的任何文件。

视觉必须贴合当前壁纸：浅水蓝玻璃质感（主色 `#bdeff3`/`#d8f0f0`/`#a8d8f0`，白描边，海军蓝 `#24406b`/`#303060` 文字与强调，蓝 `#4878c0` 作 accent），柔和光晕、水波/气泡，圆角 20–28px。**不要 Minecraft 像素风**。

## 2. 数据模型（全部为 JSON 可序列化）

```ts
type Kind = 'shortcut' | 'folder' | 'file';

interface Item {
  path: string;        // 绝对路径，唯一键
  name: string;        // 显示名（.lnk 去掉扩展名）
  fileName: string;    // 真实文件名，含扩展名
  ext: string;         // 小写含点，如 '.lnk'；目录为 ''
  kind: Kind;
  subtype: string;     // 'folder'|'link'|'exe'|'image'|'video'|'audio'|'doc'|'sheet'|'slide'|'pdf'|'archive'|'code'|'text'|'disk'|'other'
  root: 'desktop' | 'public' | 'custom';
  size: number;        // 字节，目录为 0
  mtime: number;       // 毫秒时间戳
  icon: string;        // 'data:image/png;base64,...'（主进程填；lib 不填）
  target?: string;     // .lnk 目标（可选，尽力而为）
  missing?: boolean;   // 扫描时已不存在
}

interface Counts { all: number; shortcut: number; folder: number; file: number; favorite: number; recent: number; }

interface ScanResult {
  scannedAt: number;
  items: Item[];
  counts: Counts;
  roots: { path: string; label: string }[];
  errors: string[];   // 非致命错误，展示在状态栏
}

interface Group { id: string; name: string; icon: string; paths: string[]; } // icon 为 emoji 或 svg 名，默认 '📁'

interface Settings {
  schemaVersion: 2;            // v2：托盘按钮改默认 native（v1 的老配置读入时会一次性迁移，见 settings.js migrate()）
  // 说明：下面只列面板时代的字段；dock*/trayPanel 等后续新增字段以 app/lib/settings.js 的 DEFAULTS 为准。
  hotkey: string;              // Electron accelerator，如 'Control+Alt+Space'
  autoLaunch: boolean;
  hideAfterLaunch: boolean;    // 打开条目后是否自动收起
  showHidden: boolean;         // 是否显示 . 开头 / desktop.ini 等
  sortMode: 'name' | 'mtime' | 'kind' | 'size';
  gridSize: 's' | 'm' | 'l';
  favorites: string[];         // path
  hidden: string[];            // path，仅从面板隐藏，绝不删除文件
  groups: Group[];
  lastOpened: Record<string, number>; // path -> 毫秒时间戳（"最近"数据源）
  recentLimit: number;
  panelWidth: number;          // 面板最大宽度（DIP），默认 1180
  panelOpacity: number;        // 0.6–1
  themeMode: 'wallpaper' | 'pure';
  firstRunDone: boolean;
  updatedAt: number;
}

interface Snapshot {
  id: string;          // '20261102-171530-4f2a'
  createdAt: number;
  label: string;
  kind: 'first-run' | 'auto' | 'manual' | 'pre-restore' | 'pre-reset';
  itemCount: number;
  sizeBytes: number;
  hasDesktopLayout: boolean;   // 是否包含 desktop-bags.reg
}

interface Status {
  version: string;
  hotkey: string;
  hotkeyOk: boolean;
  autoLaunch: boolean;
  itemCount: number;
  lastSnapshot: Snapshot | null;
  desktopLayoutBackedUp: boolean;
  wallpaperPath: string;
  dataDir: string;
  backupsDir: string;
  loggedIn: false;
}
```

## 3. `window.vault` API（preload 通过 contextBridge 暴露；渲染层唯一入口）

所有方法返回 Promise；失败以 `{ ok:false, error:string }` 或抛异常，渲染层需 try/catch 并 toast。

```ts
interface VaultAPI {
  // 只读
  status(): Promise<Status>;
  scan(force?: boolean): Promise<ScanResult>;
  getSettings(): Promise<Settings>;
  getWallpaper(): Promise<{ path: string; dataUrl: string; palette: Palette } | null>;
  listSnapshots(): Promise<Snapshot[]>;

  // 条目操作
  openItem(path: string): Promise<{ ok: boolean; error?: string }>;
  revealItem(path: string): Promise<{ ok: boolean }>;

  // 设置（局部更新，返回完整新 Settings；主进程负责落盘 + 快照）
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  setHotkey(accel: string): Promise<{ ok: boolean; hotkey: string; error?: string }>;
  setAutoLaunch(on: boolean): Promise<{ ok: boolean; autoLaunch: boolean; error?: string }>;

  // 回档
  createSnapshot(label?: string): Promise<Snapshot>;
  restoreSnapshot(id: string, opts?: { restoreDesktopLayout?: boolean }): Promise<{ ok: boolean; error?: string }>;
  deleteSnapshot(id: string): Promise<{ ok: boolean }>;
  exportSnapshot(id: string): Promise<{ ok: boolean; path?: string }>;
  importSnapshot(): Promise<{ ok: boolean; snapshot?: Snapshot; error?: string }>;
  openBackupsFolder(): Promise<void>;
  restoreDesktopLayout(id: string): Promise<{ ok: boolean; error?: string }>;

  // 窗口
  hidePanel(): void;
  quitApp(): void;
  openExternal(url: string): Promise<void>;

  // 事件订阅（返回取消函数）
  onShow(cb: () => void): () => void;
  onSettingsChanged(cb: (s: Settings) => void): () => void;
  onScanProgress(cb: (p: { done: number; total: number; phase: string }) => void): () => void;
}

interface Palette {
  average: string;    // '#b4cfe8'
  light: string;
  deep: string;
  accent: string;
  navy: string;
  stops: string[];    // 3–5 个 hex，用于面板渐变
}
```

### 主进程 ↔ 渲染层 IPC 频道（内部实现参考，渲染层不要直接用）
`vault:status` / `vault:scan` / `vault:settings:get` / `vault:settings:update` / `vault:wallpaper` /
`vault:item:open` / `vault:item:reveal` / `vault:hotkey:set` / `vault:autolaunch:set` /
`vault:snap:list` / `vault:snap:create` / `vault:snap:restore` / `vault:snap:delete` / `vault:snap:export` /
`vault:snap:import` / `vault:snap:open-dir` / `vault:desktop-layout:restore` /
`vault:panel:hide` / `vault:app:quit` / `vault:open-external`
事件：`vault:show` / `vault:settings-changed` / `vault:scan-progress`

## 4. 核心语义

### 4.1 扫描 `scanner.js`
- 扫描根：`%USERPROFILE%\Desktop`（root=`desktop`）、`C:\Users\Public\Desktop`（root=`public`）。
- 排序：目录优先 + `Settings.sortMode`（name 用 `Intl.Collator('zh-Hans')`，自然序）。
- 过滤：`desktop.ini` 永远排除；`.` 开头的条目仅当 `showHidden` 为真才收录；`settings.hidden` 中的路径始终排除。
- 目录不递归展开（性能 + 安全）。`size` 目录为 0。
- `.lnk`：kind=`shortcut`，`name` 去 `.lnk`；`.url` 也算 shortcut。
- 容错：单个条目 stat 失败不中断，计入 `errors`。
- 返回 `items` 不含 `icon`（主进程补齐并缓存到 `data/icon-cache.json`，key = `path|mtime`）。

### 4.2 设置 `settings.js`
- `DEFAULTS` 必须与上面一致：hotkey `Control+Alt+Space`，panelWidth 1180，panelOpacity 0.94，recentLimit 12，
  sortMode `name`，gridSize `m`，hideAfterLaunch true，showHidden false，themeMode `wallpaper`。
- 原子写：`<file>.tmp` 写入 → `fs.renameSync` 覆盖；读取失败/JSON 损坏时回退 DEFAULTS 并保留 `.corrupt-<ts>` 副本。
- `normalize(patch, current)`：只接受已知键 + 类型校验；`favorites/hidden/paths` 去重。

### 4.3 备份/回档 `backup.js`（最高优先级，必须可恢复）
- 目录：`backups/<id>/`，内容：
  - `meta.json`：`{ id, createdAt, label, kind, itemCount, desktopItemCount, appVersion, desktop: { ok, error? } }`
  - `settings.json`：设置副本（即使不存在也写默认）
  - `desktop-manifest.json`：`[{path,name,size,mtime,kind}]`（桌面清单，用于校验"回档后桌面没变"）
  - `desktop-bags.reg`：`reg export "HKCU\Software\Microsoft\Windows\Shell\Bags\1\Desktop" ... /y` 的结果（失败则缺省并记录）
  - `README.txt`：人话说明
- 保留策略：最多 30 个；`first-run`/`manual` 永不自动删；`pre-restore` 保留最近 5 个；超出按时间删最旧。
- 恢复流程（`restoreSnapshot`）：
  1. 先自动创建 `kind:'pre-restore'` 快照（防"回档本身不可撤销"）
  2. 原子写回 `data/settings.json`
  3. `opts.restoreDesktopLayout` 为真时 `reg import` 对应 `.reg`（失败不算致命，返回 warning）
  4. 写入 journal（`data/journal.jsonl`，一行一个 JSON：`{ts,action,detail}`）
  5. 返回 `{ok:true}`；主进程随后重扫并广播。
- `importSnapshot()`：弹出目录选择，校验 `meta.json`，复制进 `backups/<新id>/` 并改 id。
- 所有函数需可在纯 Node 下测试：外部副作用（reg、dialog）通过参数注入。

### 4.4 主题 `theme.js`
- 输入 `nativeImage`：`resize({width:64}).toBitmap()` → `{ rgba: Buffer, width, height }`。
- 输出 `Palette`：`average / light / deep / accent / navy / stops[]`（hex）。
- 规则：亮度 > 0.85 的像素归为 light；取出现频率最高的 3 个桶做 `stops`；`accent` 取饱和度最高的中间亮度桶；`navy` 取最深桶（并保证对比度 ≥ 4.5 与白色文字）。

### 4.5 热键与窗口（main.js）
- `globalShortcut.register(hotkey)`，失败按 `Control+Alt+Space → Control+Shift+Space → Alt+Space → Control+Alt+D` 顺序回退，`status.hotkeyOk` 反映结果。
- 窗口：`width/height = workArea`，`transparent:true`，`frame:false`，`resizable:false`，`skipTaskbar:true`，
  `alwaysOnTop:'screen-saver'`，`show:false`，`webPreferences:{ contextIsolation:true, nodeIntegration:false, sandbox:false, preload }`。
- 显示：`setBounds(workArea)` → `show()` → `focus()` → 发 `vault:show`。隐藏：`hide()`（失焦 / Esc）。
- 失焦 120ms 后隐藏，但模态框打开时（`vault:modal:lock` 消息）不隐藏。

## 5. 模块 API（`app/lib/*.js` 必须严格实现这些签名，CommonJS）

```js
// ---- app/lib/settings.js ----
const DEFAULTS: Settings
const SETTINGS_FILE = 'settings.json'
function settingsPath(dataDir: string): string
function loadSettings(dataDir: string): Settings      // 文件不存在→DEFAULTS 深拷贝；损坏→备份 .corrupt-<ts> 后返回 DEFAULTS
function normalize(patch: object, current: Settings): Settings  // 白名单+类型校验+去重
function saveSettings(dataDir: string, settings: Settings): Settings // normalize 后原子写
function resetSettings(dataDir: string): Settings

// ---- app/lib/scanner.js ----
function scan(rootDefs: {path:string, root:'desktop'|'public'|'custom'}[], opts: {
  showHidden?: boolean,
  hiddenPaths?: string[],
  favorites?: string[],
  recent?: Record<string, number>,
  sortMode?: 'name'|'mtime'|'kind'|'size'
}): ScanResult                                       // items 无 icon 字段
function classify(entry: {name:string, isDirectory:boolean}): { kind:Kind, subtype:string, name:string, ext:string }
function sortItems(items: Item[], mode: string): Item[]
function formatBytes(n: number): string

// ---- app/lib/backup.js ----
function makeId(now?: number): string                 // 'YYYYMMDD-HHmmss-xxxx'
function createSnapshot(ctx: {
  backupsDir:string, dataDir:string, settingsFile:string,
  desktopDirs:string[], appVersion:string,
  exportDesktopLayout?: () => {ok:boolean, file?:string, error?:string}
}, opts: { label?:string, kind:Snapshot['kind'], settings:Settings, itemCount?:number }): Snapshot
function listSnapshots(backupsDir: string): Snapshot[]        // 按 createdAt 倒序
function latestSnapshot(backupsDir: string): Snapshot | null
function restoreSnapshot(ctx: { backupsDir:string, dataDir:string, settingsFile:string,
  desktopDirs:string[], appVersion:string,
  exportDesktopLayout?: Function, importDesktopLayout?: (file:string)=>{ok:boolean,error?:string}
}, id: string, opts?: { restoreDesktopLayout?: boolean }): { ok:boolean, error?:string, warning?:string }
function deleteSnapshot(backupsDir: string, id: string): { ok:boolean }
function exportSnapshot(backupsDir: string, id: string, destDir: string): { ok:boolean, path?:string }
function importSnapshot(backupsDir: string, srcDir: string): { ok:boolean, snapshot?:Snapshot, error?:string }
function appendJournal(dataDir: string, entry: {action:string, detail?:any}): void
function pruneSnapshots(backupsDir: string): string[]         // 返回被删除的 id

// ---- app/lib/theme.js ----
function paletteFromRgba(rgba: Buffer, width: number, height: number): Palette
function paletteFallback(): Palette
function toHex(r,g,b): string
```

约束：
- `app/lib/**` **禁止 require('electron')**，只用 `node:fs` / `node:path` / `node:crypto` / 内置。
- 所有路径按 Windows 处理（`node:path`），中文/空格文件名必须正确（UTF-8）。
- 每个导出的纯函数都要有测试；测试放 `test/<name>.test.js`，`node --test test` 必须全绿。
- `createSnapshot` 在 `exportDesktopLayout` 抛异常时必须仍然成功（降级 `desktop.ok=false`）。

## 5.1 追加需求：隐藏桌面图标（v1.1，只增不改）

用户明确要求：桌面上的快捷方式/文件夹/文件**不再显示在桌面上**，只在分栏面板里出现。

新增 `Settings` 字段：
```ts
hideDesktopIcons: boolean;   // 默认 true：启动即隐藏桌面图标（实时隐藏，不写持久注册表）
restoreIconsOnQuit: boolean; // 默认 true：退出应用/回档时自动把图标还回来
```
新增 `Status` 字段：
```ts
desktopIconsHidden: boolean;
```
新增 API：
```ts
setDesktopIconsHidden(hidden: boolean): Promise<{ ok: boolean; hidden: boolean; error?: string }>;
```
新增事件：`onIconsChanged(cb: (hidden: boolean) => void)`。

语义：
- 隐藏方式为对桌面 `SysListView32` 调 `ShowWindow(SW_HIDE)`，不修改注册表，崩溃/重启后图标自动回来（安全优先）。
- 应用启动时按 `hideDesktopIcons` 执行；退出时按 `restoreIconsOnQuit` 恢复。
- 回档时以快照里的 `hideDesktopIcons` 为准并立即生效。
- 设置弹窗必须有「隐藏桌面图标（仅显示在分栏里）」开关 + 状态说明；隐藏时底部状态栏显示提示，回档中心提供「立即恢复桌面图标」按钮。

## 6. 验收标准

1. 热键能呼出/收起；Esc 收起；托盘菜单可呼出/回档/退出。
2. 左栏 6 个基础分栏计数正确，切换即时；搜索跨分栏过滤。
3. 双击/回车打开条目；打开后按设置收起。
4. 回档中心：能看到快照列表、创建、恢复、删除、导出、打开备份目录；**恢复后设置与分栏内容完全回到快照时状态**。
5. 备份目录结构符合 4.3；恢复前必定自动产生 `pre-restore` 快照。
6. 面板视觉贴合水蓝壁纸（截图验证），无像素风。
7. 关闭面板后 CPU 占用接近 0（不轮询）。

## 7. 追加：Dock 任务栏能力（2026-11-03，向后兼容）

新增 Settings：`dockPins: string[]`、`dockPinsInitialized: boolean`、`dockAutoHide: boolean`（默认 true）、
`dockReplaceTaskbar: boolean`（默认 true）、`dockMagnify: boolean`（默认 true）、
`topbarEnabled: boolean`（默认 true）、`dockGenie: boolean`（默认 true）、
`dockIconSize: number`（32–64，默认 48）、`dockDisplay: string`（默认 `primary` 或 Electron display id）。
旧设置第一次扫描后初始化最多 8 个固定项，此后固定项独立于收藏，允许清空。

- 当前虚拟桌面中的可见/最小化任务窗口按 exe 合并；没有桌面快捷方式的运行程序同样收录，不设置应用数量上限。
- 固定项保持用户顺序；运行项保持首次出现顺序，切换前台窗口不改变应用位置。
- 单窗口点击切换/最小化；多窗口点击先打开可视预览选择器；悬停显示窗口预览和关闭按钮；右键提供窗口列表、固定、新实例、所在位置。
- 预览按需获取，仅保留在内存中；最小化或受保护窗口可能没有可用画面，仍提供标题和切换操作。
- 使用固定高度透明窗口，弹层不改变窗口尺寸；位置仅由选定显示器及任务栏状态计算。物理像素与 DIP 显式转换，透明部分穿透鼠标。
- 显示器移除回退主屏；显示器配置变化、系统唤醒后重新定位。
- 启用任务栏替代时检查 Explorer 恢复后的任务栏状态；托盘呼出失败时恢复原生任务栏入口。退出时恢复任务栏和原工作区。
- 为实时任务栏功能，每 1.2 秒批量查询任务窗口，150ms 检查底边触发区域；这部分取代第 6.7 的“不轮询”要求。

新增 `window.vault.getDockDisplays()`；Dock 专用桥新增设置/显示器查询、固定与排序、交互区域、系统快捷入口与按需窗口预览。
纯逻辑验证：`node --test test`。隔离 Electron 回归：先编译 `DesktopIcons-next.exe`，再运行 `node tools/taskbar-regression.mjs`；
测试使用临时配置、独立用户目录和两个可丢弃测试窗口，不更改实际配置或隐藏系统任务栏。

### 最大化工作区修复（v1.1.1）

仅隐藏 Shell_TrayWnd 不会释放 Explorer 的 AppBar 预留空间。替代模式先保存 ABM_GETSTATE 与原工作区，
通过 ABM_SETSTATE 暂时启用 ABS_AUTOHIDE 后隐藏任务栏，再发送 SPI_SETWORKAREA 变更通知。
关闭替代、退出和看门狗恢复时还原原始 AppBar 标志与工作区。
每 10 秒检查任务栏及工作区，修复 Explorer 重启/刷新后残留的底部预留。
PowerShell 桥使用 UTF-8 BOM，兼容 Windows PowerShell 5.1 对中文脚本的解析。

### Dock 系统控制与关闭状态（v1.2.0）

Dock 专用桥追加 `quickState()`、`quickSet(kind,value)` 和 `quickOpen(target)`。
`quickState` 返回真实 Wi-Fi/蓝牙开关、屏幕亮度及连接网络名称；亮度仅在 WMI 支持时可调。
`quickSet` 仅接受 wifi/bluetooth 的 0/1，以及 brightness 的 0–100，写操作串行执行。
无线控制使用 Windows.Devices.Radios，尊重设备与系统权限；无法控制时返回错误，不伪造开关状态。
`quickOpen` 仅接受固定设置入口。系统控制使用 Dock 自身的浅水蓝弹层，保留原生 Win+A 入口。
`setPopover(open,focus?)` 追加可选焦点参数，点击打开系统控制时接收键盘，悬停窗口预览不抢焦点。
焦点模式仅隐藏全屏主面板，不提前隐藏自动隐藏模式下承载该弹层的 Dock。

`getWindows(path,preview?,fresh?)` 追加可选 fresh 参数，展开窗口列表每 500ms 查询真实窗口状态。
按 HWND 复用预览行，关闭后更新数量；应用拦截关闭时保留窗口，3 秒后提示并允许重试。
`fileManager()` 返回 Promise，等待真实 Explorer 窗口出现并激活，失败返回错误。
隔离回归额外覆盖资源管理器实际打开、连续关闭、应用暂缓关闭与系统控制；无线写测试保持原有状态。

### 多窗口应用选择（v1.2.1）

点击拥有多个可见/最小化顶层窗口的 Dock 应用，主进程先查询最新窗口清单并返回 `chooseWindow:true`。
Renderer 展开窗口选择器；行点击按 HWND 聚焦具体窗口，显示实时缩略图、前台和最大化标记。
单窗口应用继续沿用点击前台窗口最小化/点击非前台窗口还原切换。
原生 `activate` 按 EnumWindows 的 Z 顺序选择第一个可用前台窗口，避免按窗口面积误选旧登录窗口。

### 文件夹堆栈与智能隐藏（追加）

设置追加 `dockSmartHide:boolean`，默认 `false`。为 true 时按窗口遮挡智能隐藏，优先于 `dockAutoHide`；界面提供始终显示、自动隐藏、智能隐藏三种选择，切换时同时保存这两个字段。旧设置缺失该字段时保留原有行为，恢复默认时清除智能隐藏。

Dock 的 `open(path,newInstance?,reducedMotion?)` 对固定目录及目录快捷方式追加返回 `{ok:true,chooseFolder:true,directory}`；新实例（Shift 点击）保持系统打开行为。专用桥追加 `folderList(pin,directory?,page?)` 与 `folderOpen(pin,target,explorer?)`，仅接受 Dock 窗口来源和当前固定根目录以内的真实路径。

`folderList` 返回当前目录、根、父目录、分页、数量、截断标记与当前页条目；每页 48 项、单目录最多 2048 项，不递归。`folderOpen` 对目录返回浏览目标，对文件调用系统打开，explorer 为 true 时只接受目录。失败统一返回 `{ok:false,error}`，不写入、删除文件，也不监控目录变化。堆栈复用 Dock 弹层和命中区域，关闭时清理数据及异步请求状态。

### 原生多屏与自定义应用图标（追加，2026-11-07）

`multiDisplayShell:boolean` 默认 `true`，每个扩展显示器创建独立 Dock/顶栏窗口，显示器热插拔和睡眠恢复统一合并处理。`dockLocalWindows:boolean` 默认 `true`，运行窗口按所属屏幕显示，固定项共用；关闭后各屏显示全部运行窗口。关闭多屏模式后继续使用 `dockFollowCursor` 原有单 Dock 语义。

`customAppIcons:Record<string,string>` 默认 `{}`，键优先为小写 `appid:<AppUserModelID>`，其次 `exe:<规范化完整 EXE 路径>`，其它项目用 `path:<规范化完整路径>`。值为 `custom-icons/<规范化像素 SHA256>.png`，相对 `data` 目录，不保存原图绝对路径。图片最大 32 MB、单帧边长不超过 8192，规范为保留比例与透明边距的 256×256 PNG；替换不修改应用、快捷方式或源图。取消替换只删映射，保留可能被旧快照引用的资产。

状态文件保留原有主屏字段，追加 `displays` 数组（屏幕标识、Dock/顶栏 HWND、物理边界、缩放、隐藏和窗口归属）、多屏开关和图标状态。仅测试实例接受注入布局与图标夹具，不改变实际显示设置。

WM_INSPECT 30 保持只读托盘诊断：lParam 为零导出当前注册列表 `native-tray-diagnostics.json`，非零导出已有的有界原始包日志 `native-tray-raw.json`，均位于 `data/tmp`；不触发托盘点击。

### 原生任务进度与托盘分页（v2.1.0）

`dockTaskProgress:boolean` 默认 `true`，仅在 `dockReplaceTaskbar` 和 `trayPanel:"host"` 下读取进度。助手的 message-only Taskband 窗口接收 Windows ITaskbarList3 消息并向真实 Explorer 转发；仅接受有效 HWND/PID 与合法状态和值，最多 256 条，查询时验证进程创建时间并删除失效窗口。`task-progress list [afterVersion]` 返回 `{ok,running,version,changed,items?:[{hwnd,pid,exe,state,value}]}`；版本未变时省略 items。状态 1/2/4/8 分别为未知时长、正常、错误、暂停，0 删除；value 为 Windows 编码的 0..65534，非零有限值按 `(value-1)/65532` 还原并夹紧。

原生端复用 worker，每 750 ms 查询；挂起和设置改变使旧异步结果失效。Dock 与 `displays[].items` 状态追加 `progressState`（none/normal/paused/error/indeterminate）、`progressValue`（0..1）、`progressWindows`；全局增加 `taskProgressWindows`、`taskProgressVersion`、`dockTaskProgress`。同应用有限值等权平均，状态按 error > paused > indeterminate > normal 聚合；未知时长不显示虚构百分比。

托盘分页统一夹紧到有效范围，上一页/下一页、滚轮、方向键、PgUp/PgDn 共用逻辑；列表减少后夹紧页码，首末页不循环。注册容量最多 512，拒绝无效所有者、系统消息回调与截断包。仅 `--safe` 实例允许 WM_INSPECT 37/38 读取本地进度/托盘夹具；正式实例只读诊断不允许注入状态。
