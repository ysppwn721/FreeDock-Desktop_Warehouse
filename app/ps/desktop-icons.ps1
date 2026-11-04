param([string]$Mode = "query")

# 桌面仓库 · 桌面图标显隐（窗口级开关，不写注册表）
# 用法: powershell -NoProfile -ExecutionPolicy Bypass -File desktop-icons.ps1 hide|show|query|debug
# 输出: HIDDEN | SHOWN | NOTFOUND | BADMODE | NODLL
#
# 为什么走 DLL：本机上 explorer 处于 High 完整性，而独立 exe 会被系统降到 Medium，
# 直接调 ShowWindow 会被 UIPI 拒绝（ERROR_ACCESS_DENIED）。PowerShell 是系统签名进程，
# 能保持 High，因此由 PowerShell 加载预编译 DLL 再调用，可稳定生效且无需运行时编译。

$ErrorActionPreference = "Stop"

# 使用带 DPI 感知与工作区恢复记录的新原生助手处理任务栏。
# 保留 DLL 作为旧版本缺少 exe 时的后备，以及桌面图标权限兼容路径。
if ($Mode -like "taskbar-*") {
    $native = Join-Path (Split-Path -Parent $PSScriptRoot) "bin\DesktopIcons.exe"
    if (Test-Path -LiteralPath $native) {
        & $native $Mode
        exit $LASTEXITCODE
    }
}

$dll = Join-Path (Split-Path -Parent $PSScriptRoot) "bin\DesktopIcons.dll"
if (-not (Test-Path -LiteralPath $dll)) {
    Write-Output "NODLL"
    exit 4
}

Add-Type -Path (Resolve-Path -LiteralPath $dll).Path

if ($Mode -eq "debug") {
    Write-Output ([DesktopIcons]::Diagnose())
} elseif ($Mode -like "taskbar-*") {
    Write-Output ([DesktopIcons]::ApplyTaskbar($Mode.Substring(8)))
} else {
    Write-Output ([DesktopIcons]::Apply($Mode))
}
