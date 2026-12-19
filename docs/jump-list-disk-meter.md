# Jump List「最近文件」与 Disk Meter 磁盘模块（2026-12-19）

## Jump List「最近文件」

### 使用

- **Dock 图标右键**：在应用图标菜单中新增「最近文件」子菜单，列出 Windows Jump List 中该应用最近打开的本地文件；点击条目用默认程序打开。
- **启动台应用右键**：应用菜单中同样新增「最近文件」子菜单；点击打开。
- 没有记录时显示「最近文件（暂无）」。
- 最多显示 12 条，按 Windows Jump List 的顺序；缓存 60 秒，避免每次打开菜单都查询 Shell。

### 实现

- `native/jump_list.h` / `native/jump_list.inc`：
  - 主来源 `IApplicationDocumentLists` + `SetAppID(appId)` + `GetList(ADLT_RECENT, ...)`，读 `IShellItem` 的 `SIGDN_NORMALDISPLAY` 与 `SIGDN_DESKTOPABSOLUTEPARSING`；仅保留本地存在文件，跳过 http/https URL 与带 `::` 的虚拟项，去重。
  - AppID 来源：`Target.appId`（`resolve()` 从快捷方式 `PKEY_AppUserModel_ID` 或 `shell:AppsFolder\...` 得到）；`.lnk` 路径缺失时现场再解析；`shell:AppsFolder\...` 也支持。
  - 兜底：当 AUMID 没有返回条目时，扫描 `%APPDATA%\Microsoft\Windows\Recent` 中最新的 80 个 `.lnk`，解析目标文件后用 `AssocQueryStringW(ASSOCSTR_EXECUTABLE)` 检查其扩展名是否关联到该应用 exe，取最近 8 条。该兜底按文件关联匹配，可能漏掉使用专属打开方式的应用。
  - `popupWithRecent()` 用原生 `CreatePopupMenu`/`AppendMenuW MF_POPUP` 构建真正的子菜单；子项命令 ID 为 `20000+i`，与原有菜单 ID 不冲突。
- `native/main.cpp`：Dock `dockMenu()` 在 `popup` 前查询当前 DockItem 对应应用的最近文件，改为 `popupWithRecent()`，并处理 `id>=20000` 打开文件。
- `native/launchpad.inc`：`applicationMenu()` 同样接入；右键应用选择子项后调用 `openRecentFile()`，使用 `ShellExecuteW("open", path)`，文件已不存在或打开失败时给出提示。

### 验证

- 独立 COM 探针在本机确认 `IApplicationDocumentLists` 可用：`MSEdge` 返回 43 条（含 http URL 与本地 HTML），`Microsoft.WindowsNotepad_8wekyb3d8bbwe!App` 78 条，`Microsoft.Windows.Explorer` 6 条，`VisualStudio.718ce9a5` 12 条，`kugou` 7 条。
- 实际启动正式实例 → 打开启动台搜索 `Microsoft Edge` → 右键第一项触发应用菜单，日志记录 `jump list recent app=MSEdge files=12`（过滤掉 URL 后保留 12 条本地最近文件），Esc 后菜单正常关闭。
- Dock 与启动台共用 `recentFilesForApp()` / `popupWithRecent()` / `openRecentFile()` 同一套路径。

## Disk Meter 磁盘模块

### 使用

- 点击顶部栏右侧资源胶囊（如 `CPU 8%  内存 64%`）打开资源弹层；在 CPU/内存/系统盘/网络与图表下方新增 **「Disk Meter · 本地磁盘」** 区域。
- 对每个本机固定磁盘显示：
  - 盘符徽标（C: / D: / E: …）与卷标（如 本地磁盘 / USB）
  - 可用空间 / 总容量、已用空间（GB）
  - 使用率百分比与进度条：<75% 跟随强调色蓝色，≥75% 橙黄色，≥90% 红色警示
- 点击任意磁盘行在资源管理器中打开该驱动器。
- 弹层高度随固定磁盘数量动态调整（`414 + 54 × 磁盘数` DIP；本机 C/D/E 三块 → 576 DIP，150% 缩放物理 606×864）。资源胶囊仍保持原来的 `CPU x% 内存 y%` 紧凑文案；原有「系统盘」卡片继续显示系统盘使用率。

### 实现

- `native/resource_monitor.h`：`ResourceState` 新增定长 `DiskInfo drives[8]`（盘符、卷标、总量、可用、使用率），`MaxDiskDrives=8`、`WarnDiskWarmPercent=75`，`resourceDetailHeight(drives)` 返回动态弹层高度。
- `native/resource_monitor.inc`：
  - `sampleDiskDrives()` 在既有 1 秒采样节奏里调用 `GetLogicalDriveStringsW` + `GetDriveTypeW(DRIVE_FIXED)` + `GetDiskFreeSpaceExW` + `GetVolumeInformationW`；只统计 `DRIVE_FIXED`，最多 8 块；不额外开线程、不分配无界容器。
  - 使用率沿用 `vaultres::usedPercent(total,available)`，分母为 0/异常时显示 `–`，不会出现 NaN。
  - `drawResourcePanel()` 在图表下方绘制 Disk Meter 列表；`resourcePopover()` 打开时按 `resourceDetailHeight(driveCount)` 设置实际窗口高度。
- `native/main.cpp`：仅保留 `ResourcePanelWidth`，高度常量改为由 `vaultres::resourceDetailHeight()` 计算；`--self-test` 增加到 **111 项通过**（新增 Disk Meter 高度公式断言）。

### 验证

- 正式实例点击顶栏资源胶囊打开弹层，实际窗口物理 606×864（150% 缩放）；截图确认出现「Disk Meter · 本地磁盘」及三块固定磁盘行：
  - `C: 本地磁盘` 98%（可用 10.1 GB / 510.0 GB，已用 499.9 GB，红色警示条）
  - `D: 本地磁盘` 91%（可用 41.3 GB / 443.6 GB，已用 402.3 GB，红色警示条）
  - `E: USB` 43%（可用 67.5 GB / 119.2 GB，已用 51.8 GB，蓝色条）
- 三块磁盘与系统 `Get-PSDrive` 的 C/D/E 容量一致；`--self-test` 111 项通过。
- 最终部署：hash `702C522E65FF0CDF...`，PID 6928；重启后 `gameMode=false`、任务栏 `HIDDEN`、Dock 无回归。

## 已知边界

- Jump List 仅支持注册到 Windows 的应用（有 AUMID）；无 AUMID 的便携应用只能走 Recent 文件夹的扩展名关联兜底，可能无结果或漏项。Edge 等浏览器的 Jump List recent 主要是 URL 时会被跳过，只保留本地文件。
- 最近文件点击后由系统默认关联程序打开；不会自动固定到 Dock。
- Disk Meter 只列出 `DRIVE_FIXED` 本地固定磁盘，不列网络映射盘、光驱、未就绪的可移动盘；最多显示 8 块；卷标重命名后在下一次采样时更新。
