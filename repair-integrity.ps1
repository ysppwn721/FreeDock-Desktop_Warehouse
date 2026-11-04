$ErrorActionPreference = "Stop"
# 桌面仓库 · 把程序文件提升到 High 完整性
# 原理：窗口级隐藏桌面图标需要与资源管理器（High）同级的完整性，否则会被 UIPI 拒绝。
$root = $PSScriptRoot
Write-Host "正在提升程序文件完整性：$root"
icacls $root /setintegritylevel "(OI)(CI)High" /T /C /Q | Out-Null
Write-Host "完成。现在可以重新启动「桌面仓库」并隐藏/恢复桌面图标了。"
