# Restart only verified executables belonging to this checkout. Never kill a tree:
# applications launched from Dock may still be descendants of the old app.
param([switch]$SwapNative, [switch]$SwapExe, [switch]$StopOnly, [string]$ExtraArgs = '', [int]$WaitSeconds = 25, [string]$InstallRoot = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($InstallRoot) { $root = [IO.Path]::GetFullPath($InstallRoot) }
$nativeExe = Join-Path $root 'app\bin\DesktopVault.exe'
$legacyExe = Join-Path $root 'runtime\electron\electron.exe'
$helperExe = Join-Path $root 'app\bin\DesktopIcons.exe'
function Close-InstalledNativeWindows {
  if (-not (Test-Path -LiteralPath $helperExe)) { return }
  try {
    $windows = @(& $helperExe windows $nativeExe | ConvertFrom-Json)
    foreach ($window in $windows) { & $helperExe close-window ([string]$window.h) | Out-Null }
  } catch { }
}
function Wait-Until([scriptblock]$Condition, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) { if (& $Condition) { return $true }; Start-Sleep -Milliseconds 150 }
  return $false
}
function Own-Native { @(Get-CimInstance Win32_Process -Filter "Name='DesktopVault.exe'" | Where-Object { $_.ExecutablePath -eq $nativeExe }) }
function Own-Legacy { @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -eq $legacyExe }) }
function Own-Helper { @(Get-CimInstance Win32_Process -Filter "Name='DesktopIcons.exe'" | Where-Object { $_.ExecutablePath -eq $helperExe }) }
$packageFile = Join-Path $root 'app\package.json'
$versionFile = Join-Path $root 'app\version.txt'
$packageVersion = $null
if (Test-Path -LiteralPath $packageFile) {
  $packageVersion = (Get-Content -Raw -Encoding UTF8 -LiteralPath $packageFile | ConvertFrom-Json).version
  if ([string]$packageVersion -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid app/package.json version: $packageVersion" }
}
if (Test-Path -LiteralPath $versionFile) {
  $installedVersion = (Get-Content -Raw -Encoding UTF8 -LiteralPath $versionFile).Trim()
  if ($installedVersion -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid app/version.txt version: $installedVersion" }
  if ($packageVersion -and $installedVersion -ne $packageVersion) { throw 'app/package.json and app/version.txt disagree.' }
  if (-not $packageVersion) { $packageVersion = $installedVersion }
}
if (-not $StopOnly -and -not $packageVersion) { throw 'Missing app/package.json or app/version.txt. The expected native version cannot be verified.' }
$expectedVersion = $packageVersion
foreach ($pair in @(@('DesktopVault', $SwapNative.IsPresent), @('DesktopIcons', $SwapExe.IsPresent))) {
  if ($pair[1] -and -not (Test-Path -LiteralPath (Join-Path $root ('app\bin\{0}-next.exe' -f $pair[0])))) {
    throw "Missing build output $(Join-Path $root ('app\bin\{0}-next.exe' -f $pair[0]))"
  }
}
foreach ($process in (Own-Native | Where-Object { $_.CommandLine -notlike '*--watchdog*' })) {
  Close-InstalledNativeWindows
  if (-not (Wait-Until { -not (Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue) } 15)) { Stop-Process -Id $process.ProcessId -Force }
}
foreach ($process in (Own-Legacy | Where-Object { $_.CommandLine -notlike '*--type=*' })) { Stop-Process -Id $process.ProcessId -Force }
if (-not (Wait-Until { @(Own-Legacy).Count -eq 0 -and @(Own-Native).Count -eq 0 -and @(Own-Helper).Count -eq 0 } 20)) {
  throw 'Previous app or recovery helper has not exited. Switch cancelled.'
}
if ($StopOnly) { Write-Host 'Desktop Vault stopped; system desktop restored.'; return }
New-Item -ItemType Directory -Force (Join-Path $root 'data\tmp') | Out-Null
foreach ($pair in @(@('DesktopVault', $SwapNative.IsPresent), @('DesktopIcons', $SwapExe.IsPresent))) {
  if (-not $pair[1]) { continue }
  $next = Join-Path $root ('app\bin\{0}-next.exe' -f $pair[0])
  $target = Join-Path $root ('app\bin\{0}.exe' -f $pair[0])
  if (-not (Test-Path -LiteralPath $next)) { throw "Missing build output $next" }
  Copy-Item -LiteralPath $next -Destination $target -Force
  $sourceHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $next).Hash
  $targetHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash
  if ($sourceHash -ne $targetHash) { throw "Executable replacement failed for $($pair[0]).exe" }
  if ($pair[0] -eq 'DesktopIcons') { & icacls.exe $target /setintegritylevel High | Out-Null }
}
if (-not (Test-Path -LiteralPath $nativeExe)) { throw 'Run native\build.cmd first.' }
$expectedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $nativeExe).Hash
$result = ([wmiclass]'Win32_Process').Create(('"{0}" {1}' -f $nativeExe,$ExtraArgs),$root,$null)
if ($result.ReturnValue) { throw "Native launch failed: $($result.ReturnValue)" }
$stateFile = Join-Path $root 'data\tmp\native-state.json'
$newPid = [int]$result.ProcessId
$state = $null
$ready = Wait-Until {
  try { $state = Get-Content -Raw -Encoding UTF8 -LiteralPath $stateFile | ConvertFrom-Json; return $state.pid -eq $newPid -and $state.initialized -and $state.version -eq $expectedVersion } catch { return $false }
} $WaitSeconds
if (-not $ready) {
  if ($state -and $state.pid -eq $newPid -and $state.version -ne $expectedVersion) {
    throw "Started native version '$($state.version)', expected '$expectedVersion'. The launched executable does not match the build."
  }
  throw 'Native initialization did not complete. See logs\native.log.'
}
$running = Get-CimInstance Win32_Process -Filter "ProcessId=$newPid"
if (-not $running -or $running.ExecutablePath -ne $nativeExe) { throw 'The launched process path does not match the installed native executable.' }
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $nativeExe).Hash -ne $expectedHash) { throw 'The native executable changed while starting.' }
Write-Host "Native C++ app $expectedVersion running, PID $newPid, SHA256 $expectedHash" -ForegroundColor Green
