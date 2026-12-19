# 统一智能搜索（Flow Launcher 风格）使用与实现说明

入口：`Ctrl+Alt+Space`（若游戏模式开启则该热键被暂停）或 Dock 的「桌面仓库」。在仓库默认的「全部项目」分类的搜索框中输入；结果插入在普通桌面项目之前，用 `Enter` 执行、方向键选择、`F1` 预览、`Alt+G` 填入打开/保存对话框。

## 功能一览

| 功能 | 触发方式 | 示例 | 说明 / Enter 行为 |
|---|---|---|---|
| 内联计算器 | 直接输入算式，或 `=` / `calc` 前缀 | `12*(3+4)`、`=2^10` | 支持 `+ - * / % ^ × ÷`、括号、一元正负；结果显示为 `[计算] = 84`，Enter 复制结果到剪贴板 | 
| 系统命令 | `>` 或 `cmd ` 列出全部；直接输入关键字匹配 | `>`、`lock`、`shutdown`、`回收站` | 锁屏、睡眠、关机、重启、注销、清空回收站、Windows 设置、任务管理器、控制面板、命令提示符、PowerShell、游戏模式、插件商店、退出。关机/重启/注销/清空回收站会弹二次确认；取消即不执行 |
| 浏览器书签 | 普通查询匹配标题/URL，或 `bm ` / `书签 ` 仅搜书签 | `书签 glibc`、`bm dui`、`kdocs` | 从 Chrome、Edge、Brave、Chromium、Vivaldi、Yandex 的 Default 配置读取 `Bookmarks`，上限 4000 条并去重；支持中文拼音（`dui` → 堆）和 URL 子串；Enter 用默认浏览器打开 |
| Everything / 文件索引 | `f `、`file `、`文件 `、`every ` 前缀 | `f 2027gwy`、`文件 draftInfo` | 检测到 `es.exe`（PATH、Everything 安装目录或应用 `tools/`）时自动调用 Everything CLI；未安装时使用内置文件名索引（6 个常用用户目录广度优先扫描，每目录限额 2600、总量上限 15000、跳过 `.git`/`node_modules`/隐藏系统项，每 3 分钟过期） |
| 对话框跳转 | 搜索面板中按 `Alt+G` | 打开/保存对话框前，先在面板里用 `f ...` 选中文件按 Alt+G | 要求打开面板前的前台窗口是标准文件对话框（`#32770` 且含 Edit/ComboBox）；把选中结果的本地路径写入其文件名输入框，隐藏面板并把焦点还给对话框 |
| F1 预览 | 面板中按 `F1` 开关右侧预览栏 | `F1` | 显示当前选中结果的详细信息：本地文件/文件夹的图标、大小、路径、文本文件开头预览；书签显示 URL；命令显示用途；换算/计算/插件/网页搜索显示各自说明 |
| 游戏模式 | 搜索 `游戏模式` 或 `>游戏模式` 回车；面板内 `Ctrl+F12` 切换 | `>游戏模式` | 开启后暂停全局搜索热键（主面板不会弹出），保存到设置 `gameMode`；Ctrl+F12 在面板可见时切换；关闭后恢复 |
| 插件商店 | 搜索 `插件商店`、`插件`、`plugin`、`pm` | `插件商店` | 离线内置商店，列出并启停 3 个可选插件（网页搜索、单位换算、开发小工具）；Enter 安装/启用或停用，状态保存在 `settings.plugins` |
| 拼音/模糊搜索 | 直接输入拼音全拼或首字母；书签、系统命令、内置文件索引共用匹配打分 | `wx`、`bm dui`、`g 桌面` | 前缀 > 词首 > 子串 > 拼音全拼/首字母 > 多词 > 较严格子序列；启动台/仓库原有拼音能力继续有效；书签过滤掉了低分随机子序列噪声 |

### 内置可选插件（插件商店）

- **网页搜索 `web-search`**：`g 关键词`（Google）、`bing 关键词`（Bing）、`bd 关键词`（百度）、`gh 关键词`（GitHub）、`web 关键词`（Bing）。结果显示为 `[网页搜索] 用 Google 搜索 “…”`，Enter 用默认浏览器打开。直接输入 `http://`、`https://`、`www.` 也会生成打开链接的结果。
- **单位换算 `unit-convert`**：`convert 10 km to mi`、`换算 100 c to f`、`convert 1024 mb to gb`。支持长度（m/km/cm/mm/mi/ft/in/yd/nmi 及中文）、质量（kg/g/mg/lb/oz/t/斤等）、存储（b/kb/mb/gb/tb/kib/mib/gib）、温度（C/F/K 及中文）。
- **开发小工具 `dev-tools`**：`base64 文本`、`b64d 文本`、`urlenc 文本`、`urldec 文本`；结果为可复制文本。

## 实现位置

- `native/smart_launcher.h`：纯辅助——运算符检测 `looksLikeArithmetic`、单位换算 `convertUnits`、Base64 / URL 编解码、数字格式化。
- `native/inline_commands.h`：计算器 `evaluate` 扩展为无需前缀的纯算式自动识别（含字母的查询不误判），保留 `=` / `calc` 前缀。
- `native/launcher_modules.h` / `native/launcher_modules.inc`：书签异步加载缓存、Everything CLI 检测与进程输出捕获、内置文件广度优先索引、系统命令表与执行、三个可选插件、统一结果 `collectSmartResults`、F1 预览渲染 `drawSmartPreview`、对话框目标识别与 `dialogJump`、游戏模式切换、插件状态、诊断转储 `dumpSmart`。
- `native/main.cpp` / `native/launchpad.inc`：`filter()` 合并智能结果并去重排序；`openEntry()` 分发 `calc:` / `cmd:` / `url:` / `plugin:` / `info:`；`presentPanel()` 记录打开前的对话框目标；消息循环路由 `F1`、`Ctrl+F12`、`Alt+G`（含 `WM_SYSKEYDOWN`）；`WM_HOTKEY` 在游戏模式忽略主搜索热键；`drawPanel` 加入预览侧栏，并把仓库搜索框的 D2D 背景改为不透明实底 + 回退文字/焦点光标（修掉远控或合成异常时原生 EDIT 不被绘制导致的“搜索栏透明”老问题）。
- `native/build.cmd`：追加 `powrprof.lib`（睡眠命令），保持原有链接设置。

## 验证记录（2026-12-19，正式二进制）

- `DesktopVault-next.exe --self-test`：**110 项通过**（新增 12 项：隐式算式 `12*(3+4)` / `2^10`、带字母不误判、单位换算长度/温度/存储及不兼容单位拒绝、Base64 往返 `hello 世界`、URL 编码/解码 `a b/中` 等）。
- 实机交互（真实进程、真实 Chrome/Edge 书签文件与用户目录索引）：
  - `12*(3+4)` → `[计算] = 84`；`=2^10` → `= 1024`；回车后剪贴板内容为 `24`（用 `12*2` 验证）。 
  - `convert 10 km to mi` → `10 km = 6.2137119 mi`；`换算 100 c to f` → `100 c = 212 f`。
  - `>` 列出系统命令；`lock` → 仅 `[系统命令] 锁屏`；`shutdown` → `关机`（未实际执行破坏性命令；关机/重启/注销/清空回收站有二次确认）。
  - 浏览器书签读取本机 Chrome+Edge 共 **25 条**；`书签 glibc` 命中多条；`bm dui` 命中“Glibc堆利用…”等拼音匹配；`bm` 噪声过滤后更干净。
  - `g 桌面整理` → `[网页搜索] 用 Google 搜索 “桌面整理”` 并正确 URL 编码；`base64 hello 世界` → `aGVsbG8g5LiW55WM`；`urlenc a b/中` → `a%20b%2F%E4%B8%AD`。
  - `插件商店` 列出 3 个插件；回车停用 `web-search` 后 `g 桌面` 无结果，重新启用后恢复；最终 3 个插件均为启用状态。
  - 文件索引：本机未安装 Everything `es.exe`，自动回退内置索引（5527 项）；`f draftInfo` → `D:\Backup\Documents\Bcut Drafts\draftInfo.json`，`f 2027gwy` → `C:\Users\Administrator\Desktop\2027gwy.xls`；重新按根目录限额 BFS 后 Documents/D 盘文档也可命中。
  - `F1` 切换预览：选中文件结果后右侧预览栏显示图标、9.2 MB、文件类型与完整路径；`Alt+G` 使用真实标准 `OpenFileDialog` 夹具验证——对话框文件名输入框被填入 `C:\Users\Administrator\Desktop\2027gwy.xls`，搜索面板隐藏，对话框置于前台。
  - 游戏模式：`>游戏模式` 回车后 `gameMode=true`，隐藏面板再发主热键面板保持隐藏（日志 `launcher hotkey ignored: game mode enabled`）；验证后已恢复 `gameMode=false` 并重启正式实例。
  - 仓库搜索栏：正常截图白底不透明；额外把原生 EDIT 子窗口临时隐藏模拟远控不绘制，DComp 表面仍显示不透明底与 `12*(3+4)` 查询文字（正式焦点在面板时显示光标的 D2D 回退），随后恢复 EDIT。
- 最终正式实例：PID 48180，hash `C6DDA177A22C6FB15130E742245D1CF0E09E233965B3CFD4AA0B8191D44E2ED1`；任务栏 `HIDDEN`、工作区正常、`gameMode=false`、插件均启用。

## 已知边界

- **Everything CLI**：自动探测 `es.exe`（PATH、`Program Files\Everything\es.exe`、`LocalAppData\Programs\Everything\es.exe`、应用 `tools\es.exe` 或 `app\bin\es.exe`）。本机没有安装 `es.exe`，因此 Everything 分支未在本机做真实查询验证，只验证了 CLI 探测为空时回退内置索引；`es.exe` 输出解析逻辑按 `-utf8 -n 20` 参数实现，若实际版本参数不同需调整。
- **Windows Search 服务索引**：本实现未通过 Windows Search OLE DB 查询，而是用内置的用户目录文件名索引作为无 Everything 时的兜底；它只覆盖 Desktop/Documents/Downloads/Pictures/Music/Videos 六处并受上限 15000 条与 3 分钟刷新限制，不能替代全盘 Windows Search/Everything。
- **Alt+G** 只对标准 `#32770` 打开/保存对话框生效；某些 UWP/第三方自绘文件选择器不识别。
- **热键**：全局入口仍是原设置的 `Ctrl+Alt+Space`；游戏模式只暂停该主入口，不拦截剪贴板热键 `Ctrl+Alt+V` 和概览热键。
- **预览**：F1 预览作用于仓库/命令搜索面板（非启动台网格）；图片预览使用文件图标而非大图流解码。
- **书签**：只读取各浏览器 Default 配置，其他 Profile 不读取；仅在浏览器以未加密可读 JSON 存储时可用；不访问网络。

## 补丁：仓库/启动台搜索栏在实机/远控下完全透明（最终修正）

- 反馈纠正：**整个仓库保持半透明是原本的设计**；问题只是搜索栏在肉眼实看（远控/实时显示）时完全透明。而用户自己截的图里搜索框却能看到，说明截图合成路径包含了原生子窗口层，实时显示路径却没有。
- 上一轮把 contentGlass() 底板改成全不透明、并禁用 kind=2 的 DWM glass 的改动已**完全回滚**：仓库/启动台恢复原来的半透明玻璃风格与 enableGlassBackdrop。
- 真正修复：仓库/启动台的原生 EDIT 子窗口不再承担任何可见绘制——它仍 WS_VISIBLE 用于接收键盘/输入法输入，但只在搜索框左上方占 1×1 像素（	ogglePanel / display_recovery.inc 中 MoveWindow 1×1）。搜索框的白底、圆角、焦点描边、占位文字、查询文本和末尾光标全部由 drawPanel() / drawLaunchpad() 直接画在 **DComp 表面**上，与面板里其它肉眼可见的内容走同一合成层。这样实机/实时显示与截图看到的是同一份 D2D 像素，不再依赖原生 EDIT 的透明背景/子窗口重定向。
- 字段区点击也加入 panelHits 命中，点击可见搜索框会把焦点设回 1×1 原生输入接收器；点击外部/翻页等现有行为不变。
- 实机验证（正式部署 hash C54C7DAE10CF4963…，PID 36804）：--self-test 110 项通过；打开仓库面板（保持半透明底板）用真实 SendInput 向 1×1 EDIT 键入  2027 → 状态 query=[f 2027]、searchTextForTest=[f 2027]，截图可见**整仓半透明、搜索栏实白底并显示  2027| 光标**；切到启动台设查询 Chrome → 截图同样为半透明启动台 + 不透明自绘搜索框显示 Chrome|；Esc 关闭后 panel 隐藏，任务栏 HIDDEN、gameMode=false、插件均启用。
