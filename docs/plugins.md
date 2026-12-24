# 插件引擎 2.0 · 使用与开发指南

DesktopVault 的插件系统第一批（P0 地基）已经落地：**命令/结果型本地插件**可以接收查询、返回带分数与动作的结果列表，并在用户确认后执行动作；支持 `powershell`、`pwsh`、`cmd`、`exe` 四种运行方式。插件放在 `data/packages/<id>/`，不改主程序、不重新编译 C++ 就能加入。

> 本轮范围：结果型插件 + 动作 + 原生插件管理页 + 三个官方示例 + 新建模板 + 旧版 v1 脚本兼容。主题是纯数据包，已由[主题引擎 2.0](themes.md)独立承载。小部件、声明式面板、后台守护、在线商店在[插件生态设计备忘](plugins-roadmap-2026-12-21.md)中列为后续阶段，尚未实现。

## 1. 马上试试

- **搜索触发**：聚焦搜索框后输入前缀加内容：
  - `hash hello world` → 返回 MD5 / SHA-256 / SHA-1 三行结果，选中后 **Enter** 复制默认动作指定的哈希；**右键**（或结果对话框菜单）可选择其它动作，例如 MD5 行的「复制 SHA-256」。**F1** 打开/关闭右侧预览，预览里有完整文本与动作提示。
  - `json {"a":1,"b":[2,3]}` → 「格式化 JSON」与「压缩为单行」两行结果，Enter 复制对应 JSON；非法输入会在结果区显示可读错误（不崩溃、不弹进程窗口）。
  - `b64 aGVsbG8=` 或 `b64 你好` → 「Base64 编码」结果；输入本身是可解码的 UTF-8 Base64 时额外给出「Base64 解码」结果。
  - 只输入前缀（如 `hash `）会提示用法；前缀匹配不区分大小写，但传给插件的文本保留原始大小写。
- **旧版脚本照常工作**：`data/plugins/upper.json`（转大写）等 v1 脚本仍在旧路径执行，stdout 文本照旧写入剪贴板并提示，不经过新协议。
- **打开插件管理**：设置窗口右上角 **「插件 ›」**，或在搜索框输入 `plugins` / `pm` / `插件` 后选择第一项「打开插件管理…」。

## 2. 插件管理页

管理页在设置窗口内自绘，整页分三段：

1. **内置扩展**：网页搜索 `web-search`、单位换算 `unit-convert`、开发小工具 `dev-tools`，点右侧开关切换原有内置开关。
2. **本地插件（data/packages · 协议 2.0）**：每个启用/停用的包一张卡片，显示名称、版本、id、触发词、作者与说明，右侧开关写回该插件 `manifest.json` 的 `enabled`。清单无效的包显示红色「清单无效」及原因；前缀冲突的包显示红色冲突原因并被跳过（见第 6 节）。
3. **旧版脚本插件（data/plugins · 兼容模式）**：列出 v1 `*.json` 的名称、id、触发词、启用状态与「stdout 文本写入剪贴板」说明；开关写回 v1 清单的 `enabled`。

底部按钮：

- **重新加载插件**：重新扫描 v1 与 v2 清单，当前查询结果自动按新版本失效并重算；无需重启。
- **打开插件目录**：打开 `data/packages`（另可用搜索命令打开 `data/plugins` 管理旧版）。
- **打开开发文档**：打开本文件。

启用/停用立即生效并保存到清单；写入失败会弹出可读提示。管理页顶部显示已启用数量。内置扩展、v2 插件、v1 插件共享一个列表页，但互不改写对方的清单。

## 3. 目录与清单（schema 2）

```text
data/
  packages/
    hash/
      manifest.json
      main.ps1
    jsonfmt/
    b64/
  plugin-data/
    hash/
      settings.json        ← 可选：覆盖该插件的设置值
  plugins/                 ← 旧版 v1 *.json，保持不变
  themes/                  ← 主题数据包，由主题引擎管理
```

`manifest.json` 示例：

```json
{
  "schema": 2,
  "id": "hash",
  "name": "哈希计算",
  "version": "0.1.0",
  "apiVersion": 2,
  "author": "DesktopVault",
  "description": "计算文本的 MD5 / SHA-1 / SHA-256，可复制结果",
  "prefixes": ["hash "],
  "queryMode": "required",
  "timeoutMs": 5000,
  "enabled": true,
  "capabilities": ["query", "action"],
  "entry": { "runtime": "powershell", "script": "main.ps1" },
  "contributes": {
    "settings": [
      { "key": "uppercase", "type": "boolean", "label": "十六进制大写输出", "default": false }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `schema` / `apiVersion` | 都必须为 `2`。旧版 v1 清单没有这两个字段，放在 `data/packages` 里会被判为无效；旧版继续放 `data/plugins`。 |
| `id` | 1–48 个字母、数字、`-`、`_`，在 v2 包间唯一。目录名建议与 id 一致（排查问题方便，实际以清单为准）。 |
| `name` | 显示名，1–80 字节 UTF-8。 |
| `version` / `author` / `description` | 可选；`version` 默认 `0.0.0`，其余默认空。管理页显示作者与说明。 |
| `prefixes` | 字符串数组，最多 8 项，每项 1–40 字节。**保留尾部空格**（例如 `"hash "`），这样普通查询不会误触发。前缀大小写不敏感匹配。空数组的包可以解析但不会被搜索触发。 |
| `queryMode` | `required`（默认，前缀后没有内容时不运行、只提示用法）或 `optional`。 |
| `timeoutMs` | 500–10000，默认 3000。查询使用该值；动作固定上限 10000 ms。 |
| `enabled` | 布尔，默认 `false`。首次启动自动生成的官方示例为 `true`；用模板新建的插件默认停用，在管理页打开后生效。 |
| `entry.runtime` | `powershell`（Windows PowerShell 5.1）、`pwsh`（PowerShell 7，PATH 中需有 `pwsh.exe`）、`cmd`（`cmd.exe /D /S /C call` 运行 `.cmd/.bat`）、`exe`（直接运行插件目录里的可执行文件）。 |
| `entry.script` | 非 exe 运行时必填：脚本相对路径，必须在插件目录内，不含盘符、前导斜杠、`..`、`.` 或空路径段。 |
| `entry.exe` / `entry.args` | exe 运行时的相对路径与最多 24 个固定参数字符串；exe 仍通过 stdin/stdout 走 JSON 协议。 |
| `capabilities` | 可选字符串数组，供人阅读与后续管理页过滤，当前不改变宿主行为。 |
| `contributes.settings` | 可选，最多 32 项。每项 `key`、`type`（`boolean`/`text`/`select`/`number`/`password`/`path`/`file`）、`label`、`options`、`default`。宿主把默认值与 `data/plugin-data/<id>/settings.json` 中类型匹配的同名值合并，经请求的 `settings` 字段传给插件。**当前还没有设置表单界面**：请手工编辑该 JSON 文件（例如 `{"uppercase": true}`），保存后的下一次查询即生效；自动表单计划在 P1 提供。 |
| `contributes.actions` | 可选，`{id,title,input}` 列表，当前仅解析保留；可执行动作以**查询响应中每个结果携带的 `actions`** 为准。 |

### 官方示例

- **hash**：MD5 / SHA-256 / SHA-1 三个结果；MD5 行除了默认复制外还带 `copySha256` 动作；`contributes.settings` 含 `uppercase` 布尔值。示例请求：`hash hello world`；MD5 为 `5eb63bbbe01eeed093cb22bb8f5acdc3`。
- **jsonfmt**：`ConvertFrom-Json` 校验后输出格式化与压缩两个结果；动作时重新计算并返回 `copy` 效果。示例：`json {"a":1,"b":[2,3]}`。PowerShell 5.1 的 `ConvertTo-Json` 缩进风格较宽，属于正常输出。
- **b64**：始终给出编码结果；输入满足 Base64 字符集、长度为 4 的倍数、解码为 UTF-8 且不含控制字符时，再给出解码结果。

官方 PowerShell 脚本均以 **UTF-8 BOM** 写入（Windows PowerShell 5.1 对无 BOM 脚本按系统 ANSI 读取，中文 UI 字符串会因此解析失败）。自己手写脚本含中文时请保存为「UTF-8 with BOM」，或仅使用 ASCII；使用 `tools/new-plugin.ps1` 生成会自动带上 BOM。

## 4. 调用协议

所有负载都是 UTF-8 JSON。宿主解析入口路径后，以 `CreateProcessW` 的参数数组 + 匿名管道启动子进程；请求从 **stdin** 写入一行 JSON 后关闭 stdin，宿主读取 stdout 直到进程退出或超时。不经过外层 `cmd /c` 拼接查询文本。子进程无窗口（`CREATE_NO_WINDOW`），工作目录为插件目录。

### 4.1 查询请求（宿主 → 插件）

```json
{"apiVersion":2,"method":"query","requestId":"q-17","prefix":"hash ","query":"hello world","rawQuery":"hash hello world","settings":{"uppercase":false},"context":{"surface":"search"}}
```

- `query`：去掉前缀后的文本（保留原始大小写）；`rawQuery`：完整搜索文本；`prefix`：命中的前缀（保留尾部空格）。
- `requestId`：本次调用唯一编号（`q-…`）；`context.surface` 当前固定 `"search"`。

### 4.2 查询响应（插件 → 宿主 stdout）

```json
{"items":[
  {"id":"md5","title":"5eb63bbbe01eeed093cb22bb8f5acdc3","subtitle":"MD5 · Enter 复制","score":100,
   "preview":"文本：hello world\nMD5：5eb6…",
   "actions":[{"id":"default","label":"复制 MD5"},{"id":"copySha256","label":"复制 SHA-256"}]}
]}
```

- stdout 必须是**单个 JSON 对象**；超过 128 KB 视为超限错误。失败时返回 `{"error":{"code":"bad_json","message":"可读原因"}}`（或非零退出码）；宿主把错误显示为一行「插件名：原因」并记录日志，不会拖垮搜索、Dock 或其它插件。
- `items` 最多渲染 50 条；每项必须有非空 `title`，否则跳过。宿主按 `score` 降序稳定排序，相同分数保持插件返回顺序。
- 每项可用字段：`id`（缺省 `r<序号>`）、`title`、`subtitle`、`preview`（F1 右侧预览正文，纯文本，保留换行）、`score`、`actions`（最多 8 项，`id` 重复时只保留第一项；`label` 缺省为 `id`）。超出长度上限的文本被截断。
- 返回空 `items` 时显示「运行完成，没有返回结果」；缺少 `items` 数组或任一条目不是对象时整次响应判为协议错误。

### 4.3 选择与动作

- **Enter**（或对话框里选择该结果）：若 `actions` 为空，宿主直接复制 `title`；否则执行 `id == "default"` 的动作，不存在 `default` 时执行 `actions[0]`。动作集合与 `id`、`query` 等由宿主回传插件，插件按约定返回效果。
- **右键 / 结果菜单**：列出该结果的全部 `actions`，选择后以该 `actionId` 调用插件；没有声明动作时只提供「复制标题」。
- 动作请求（`method:"action"`）：

```json
{"apiVersion":2,"method":"action","requestId":"a-18","prefix":"hash ","query":"hello world","rawQuery":"hash hello world","itemId":"md5","actionId":"copySha256","settings":{"uppercase":false},"context":{"surface":"search"}}
```

- 动作响应：`{"effect":{"type":"copy","text":"…"}}`。宿主当前支持并校验的效果：

| `effect.type` | 必需字段 | 宿主行为 / 校验 |
|---|---|---|
| `copy` | `text`（可为空字符串） | 写入剪贴板并提示；上限 600000 字符。 |
| `openUrl` | `url` | 仅 `http://` 或 `https://`，≤4000 字符；用默认浏览器打开，并收起搜索面板。 |
| `openPath` | `path` | 交给系统默认方式打开本地文件/文件夹/程序；插件必须自行确认路径来源与内容。 |
| `notify` | `message` | 作为应用内提示显示（截断到 400 字符）。 |
| `setQuery` | `query` | ≤500 字符；写回搜索框并立即重新过滤。 |
| `invokeAction` | `actionId`，可选 `args` 对象 | 调用宿主内置动作注册表。 |

- 宿主动作注册表当前内置：`vault.refresh`（重新扫描桌面仓库）、`vault.open`（显示搜索面板）、`vault.close`（收起面板）、`theme.reload`（重新加载主题设置）、`theme.set`（`args.id` 指定主题 id 并应用）、`organize.list`（打开整理首页）、`organize.preview`（`args.ruleId` 指定规则后打开整理预览）、`organize.undo`（可选 `args.opId`，打开最近一次或指定操作的撤销）。未知动作会给出可读提示。
- 同一时间只执行一个插件动作；动作进行中再次触发会提示稍候。未知/不支持的 `effect.type`、缺少必需字段、非法 URL scheme 都会作为动作错误显示并写日志，不执行。

### 4.4 限额与生命周期

- 查询默认 3000 ms（清单可声明至 10000 ms）；动作 10000 ms。超时会终止子进程并返回超时错误；stderr 最多保留 4 KB，非零退出码会在错误里带上 stderr 摘要。
- 同一查询被新输入替换后，旧查询的响应即使晚到也不会上屏；结果路径绑定插件 id、原始查询与插件版本（`enabled`、清单修改、冲突状态变化都会让旧结果失效）。
- 每次查询/动作启动一个新进程，不驻留；没有长期后台进程。动作期间如插件被停用，宿主会提示并取消本次动作。
- 当前 `Worker` 同时只运行一个插件交互（查询或动作），慢插件不会阻塞 Dock、图标或主题绘制；后续可在保持结果隔离的前提下扩展并发。

## 5. 创建自己的插件

使用模板脚本（Windows PowerShell 5.1 或 PowerShell 7 均可；脚本输出为 ASCII，参数可用中文）：

```powershell
# 生成到 data/packages/我的第一个插件（目录名用 ASCII 更省心），默认停用
.\tools\new-plugin.ps1 -Id demo -Name "我的插件" -Prefix "demo " -Description "Echo demo plugin"

# 重新加载：设置 → 插件 → 重新加载插件；然后在管理页打开 demo 的开关
# 搜索：
demo hello world
```

- 参数：`-Id`（必需）、`-Name`、`-Prefix`、`-Description`、`-Runtime powershell|pwsh|cmd|exe`、`-OutputDir`、`-Force`（覆盖已存在的清单与骨架）。
- 生成内容：`manifest.json`、`main.ps1`（powershell/pwsh；UTF-8 BOM。含查询与动作的 echo 骨架、一个 `uppercase` 布尔设置示例）、或 `main.cmd`（cmd 占位错误响应）、或 `README.txt`（exe：自行放入 `app.exe`）。
- 生成的 PowerShell 骨架行为：`demo hello` 返回一行 `hello`，可按 `uppercase` 设置输出大写；Enter 执行 `default` 动作，插件返回 `copy` 效果。
- 修改清单或脚本后：管理页点「重新加载插件」，或在 2 秒内重新输入触发词让宿主自动重新扫描清单（脚本内容每次调用都重新运行；文件 mtime/watch 自动热重载计划在后续阶段）。

## 6. 冲突、停用与错误展示

- **前缀冲突**：仅检查已启用、清单有效的 v2 包；按插件 id 字典序先占前缀。后声明同一前缀的插件的**全部前缀**都不生效，并在管理页显示「冲突: 前缀 "x" 已被插件 y 占用」，查询由先占插件处理。停用其中一个再重载即可解除。
- **内置触发词**：`g `、`convert `、`json ` 等内置能力与插件同时匹配时各自独立产出结果；`json ` 是官方示例插件的前缀。建议自建插件使用独特前缀（例如 `mytool `），避免与内置、其它插件或旧版 v1 触发词重叠。v1 旧脚本不参与 v2 冲突表，仍按原逻辑独立匹配。
- **无效清单**（JSON 错误、缺少字段、非法 runtime、入口路径含 `..` 或盘符等）：管理页标红显示原因，不参与查询；修复清单后点「重新加载插件」恢复。`pluginScanErrors` 在运行诊断中可查。
- **旧版 v1 清单**：继续放 `data/plugins/*.json`，v1 字段与行为保持不变（`id/title/prefix/description/runtime/script/args/exe/enabled`）。新版管理页标为「旧版脚本插件 · 兼容模式」，可启停但不会迁移运行方式；要获得结果列表/动作/错误详情，建议按第 3、4 节重写为 v2 包。

## 7. 边界与尚未实现

- **这是本地受信任代码**：插件是用户放入本机的脚本或可执行程序，以当前用户权限运行。宿主做的是进程隔离、参数数组启动、超时/输出限额、显式启停与可读错误——不是安全沙箱。只启用你信任来源的插件。当前没有在线商店/自动下载，需要手动把插件文件夹放进 `data/packages`。
- **尚不支持**：第三方小部件（Dock/顶栏数据插件）、声明式面板页、后台守护/事件插件、长驻会话 RPC、插件设置自动表单、插件图标文件加载、插件级本地化名称、在线索引安装、卸载按钮（当前删除插件目录即可卸载，私有数据在 `data/plugin-data/<id>` 可一并删除）、签名校验。这些在[设计备忘](plugins-roadmap-2026-12-21.md)的后续阶段中。
- **执行环境**：`powershell` 使用系统自带的 Windows PowerShell 5.1；`pwsh` 需要机器上已安装 PowerShell 7 并在 PATH 中；`cmd` 运行 `.cmd/.bat` 骨架；`exe` 当前不附加额外参数，协议仍走 stdin/stdout。所有运行方式都需要自行在启动时设置正确的编码（PowerShell 骨架已示范）。
- **日志与诊断**：`logs\native.log` 含 `plugin query applied/discarded id=... ok=... items=... error=...`、`plugin effect type=... action=...`、`plugin enabled/disabled ...`、`plugins scanned count=... valid=... legacy=...` 等行。`data\tmp\native-state.json`（安全测试实例为 `native-safe-state.json`）的 `pluginCatalog`、`pluginResults`、`pluginQueryPlugin`、`pluginQueryTerm`、`pluginQueryOk/Error`、`pluginAppliedKey/PendingKey/RunningKey`、`pluginBusy/pluginActionBusy`、`pluginLastAction/Effect/Error`、`pluginQueryCount/ActionCount`、`legacyPlugins` 可用于自动化检查。

## 8. 验证记录（本机，2026-12-21）

- 原生核心自测 `DesktopVault-next.exe --self-test`：**219 项通过、0 失败**（178 项主题/既有能力 + 41 项插件协议与清单测试：清单校验、id/入口路径安全、前缀匹配保留大小写、设置合并类型回退、请求序列化、查询响应排序/截断/非法结构、动作效果校验与错误处理）。
- 安全测试实例（`--safe`）功能探针：三个官方示例 `hash` / `jsonfmt` / `b64` 均通过真实子进程协议返回正确结果；`hash hello world` 的 MD5 与标准值一致且 Enter 动作写入剪贴板；`json` 查询 Enter 复制格式化 JSON；非法 JSON 返回可读中文错误且不影响后续查询；`b64 aGVsbG8=` 同时给出编码与解码两行；管理页可见全部内置、3 个 v2 包与旧版 `upper`。
- 探针截图：`data\tmp\plugin-probe\`（管理页、哈希结果、错误状态等；测试产物不在发布文件清单内）。

## 9. 源码位置

- `native/plugin_engine.h`：纯数据模型、清单校验、前缀匹配、设置合并、请求构造、查询/动作响应解析、限额与 41 项协议自测。
- `native/plugin_runtime.inc`：官方示例写入（UTF-8 BOM）、`data/packages` / `data/plugins` 扫描、冲突判定、子进程管道执行、查询防抖与过期响应丢弃、动作/效果执行、宿主动作注册表。
- `native/plugin_ui.inc`：插件管理页绘制、开关写回清单、重新加载、右键动作菜单。
- `native/launcher_modules.inc` / `native/main.cpp`：结果注入统一搜索、F1 预览、Enter 与右键处理、诊断输出、设置页入口。
- `tools/new-plugin.ps1`：新建插件模板。
