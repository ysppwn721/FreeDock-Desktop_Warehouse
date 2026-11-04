# 重启「桌面整理大师」，可选顺带换掉 native 助手 exe。
#
# 为什么需要它：
#   app\bin\DesktopIcons.exe 是被运行中的 watchdog 进程占用的，直接编译/覆盖会失败；
#   而且改了 app/main.js 之后也必须真的重启一次才生效。手动做这些步骤容易漏掉
#   「先杀 watchdog → 再换 exe → 再启动」的顺序，导致 exe 被占用或者桌面图标没恢复。
#
# 用法（在仓库根目录）：
#   powershell -ExecutionPolicy Bypass -File tools/restart-app.ps1
#   powershell -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapExe
#   powershell -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapExe -ExtraArgs '--debug-port=9222'
#
# -SwapExe   把 app\bin\DesktopIcons-next.exe 覆盖成 app\bin\DesktopIcons.exe（旧版备份到 data\tmp）
# -ExtraArgs 追加给 electron 的命令行参数（WMI 启动不继承环境变量，所以调试端口要这样传）
param(
  [switch]$SwapExe,
  [string]$ExtraArgs = '',
  [int]$WaitSeconds = 25
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$electronExe = Join-Path $root 'runtime\electron\electron.exe'
$appPath = Join-Path $root 'app'
$helperExe = Join-Path $root 'app\bin\DesktopIcons.exe'
$helperNext = Join-Path $root 'app\bin\DesktopIcons-next.exe'
$logFile = Join-Path $root 'logs\main.log'

function Get-AppProcesses {
  Get-CimInstance Win32_Process -Filter "Name='electron.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$appPath*" }
}

function Get-HelperProcesses {
  Get-CimInstance Win32_Process -Filter "Name='DesktopIcons.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$root*" }
}

function Wait-Until([scriptblock]$Condition, [int]$TimeoutSeconds, [string]$What) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (& $Condition) { return $true }
    Start-Sleep -Milliseconds 200
  }
  Write-Host "[WARN] 等待超时：$What" -ForegroundColor Yellow
  return $false
}

# ── 1. 关掉正在运行的实例（watchdog 会自己恢复任务栏与桌面图标） ──────────────
$appProcs = @(Get-AppProcesses)
if ($appProcs.Count -gt 0) {
  $main = $appProcs | Where-Object { $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1
  if (-not $main) { $main = $appProcs | Select-Object -First 1 }
  Write-Host "[1/5] 结束应用主进程 PID $($main.ProcessId)（连带子进程）…"
  & taskkill.exe /PID $main.ProcessId /T /F | Out-Null
  Wait-Until { @(Get-AppProcesses).Count -eq 0 } 15 '旧实例退出' | Out-Null
} else {
  Write-Host '[1/5] 没有在运行的应用实例'
}

# watchdog 退出前会先把任务栏和桌面图标放回来，等它做完再动 exe
$helpers = @(Get-HelperProcesses)
if ($helpers.Count -gt 0) {
  Write-Host "[2/5] 等 watchdog 恢复桌面（$($helpers.Count) 个助手进程）…"
  Wait-Until { @(Get-HelperProcesses).Count -eq 0 } 15 'watchdog 退出' | Out-Null
  Start-Sleep -Milliseconds 400
} else {
  Write-Host '[2/5] 没有遗留的助手进程'
}

# ── 2. 换 exe（可选） ────────────────────────────────────────────────────────
if ($SwapExe) {
  if (-not (Test-Path $helperNext)) { throw "缺少 $helperNext，先编译：app\tools\build-desktop-icons.cmd app\bin\DesktopIcons-next.exe" }
  $tmpDir = Join-Path $root 'data\tmp'
  New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
  if (Test-Path $helperExe) {
    $backup = Join-Path $tmpDir ("DesktopIcons-prev-{0}.exe" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Copy-Item $helperExe $backup -Force
    Write-Host "[3/5] 旧版备份到 $backup"
  }
  Copy-Item $helperNext $helperExe -Force
  # 桌面图标是 High 完整性进程，助手也要 High 才能操作它
  & icacls.exe $helperExe /setintegritylevel High | Out-Null
  Write-Host ("[3/5] 已换新 exe：{0:N0} 字节，{1}" -f (Get-Item $helperExe).Length, (Get-Item $helperExe).LastWriteTime)
} else {
  Write-Host '[3/5] 跳过换 exe'
}

# ── 3. 启动（走和 启动.vbs 相同的 WMI 路径，进程不挂在当前终端下） ─────────────
$before = 0
if (Test-Path $logFile) { $before = @(Select-String -Path $logFile -Pattern '=== boot ' -SimpleMatch).Count }

$cmdLine = '"{0}" "{1}"' -f $electronExe, $appPath
if ($ExtraArgs) { $cmdLine = '{0} {1}' -f $cmdLine, $ExtraArgs }
$procClass = ([wmiclass]'Win32_Process')
$result = $procClass.Create($cmdLine, $root, $null)
if ($result.ReturnValue -ne 0) { throw "WMI 启动失败，ReturnValue=$($result.ReturnValue)" }
$newPid = [int]$result.ProcessId
$suffix = ''
if ($ExtraArgs) { $suffix = "（参数 $ExtraArgs）" }
Write-Host "[4/5] 已启动 PID $newPid$suffix"

$wd = $procClass.Create(('"{0}" watchdog {1} "{2}"' -f $helperExe, $newPid, $electronExe), $root, $null)
if ($wd.ReturnValue -eq 0) {
  Write-Host "        看门狗 PID $($wd.ProcessId)"
} else {
  Write-Host '[WARN] 看门狗没起来，强制退出时需手动恢复任务栏：app\bin\DesktopIcons.exe taskbar-show' -ForegroundColor Yellow
}

# ── 4. 等它写出 boot 行 ─────────────────────────────────────────────────────
$booted = Wait-Until {
  if (-not (Test-Path $logFile)) { return $false }
  @(Select-String -Path $logFile -Pattern '=== boot ' -SimpleMatch).Count -gt $before
} $WaitSeconds '新的 boot 日志'

if ($booted) {
  $line = (Get-Content $logFile -Encoding UTF8 | Select-String '=== boot ' | Select-Object -Last 1).Line
  Write-Host "[5/5] 启动完成：$line" -ForegroundColor Green
} else {
  Write-Host "[5/5] 没等到 boot 日志，去看 logs\main.log" -ForegroundColor Yellow
}

Get-AppProcesses | Select-Object ProcessId, CreationDate | Format-Table -AutoSize
