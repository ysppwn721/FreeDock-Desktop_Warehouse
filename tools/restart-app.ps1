# Restart only verified executables belonging to this checkout. Never kill a tree:
# applications launched from Dock may still be descendants of the old app.
param([switch]$SwapNative, [switch]$SwapExe, [switch]$StopOnly, [string]$ExtraArgs = '', [int]$WaitSeconds = 25, [string]$InstallRoot = '')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($InstallRoot) { $root = [IO.Path]::GetFullPath($InstallRoot) }
$nativeExe = Join-Path $root 'app\bin\DesktopVault.exe'
$legacyExe = Join-Path $root 'runtime\electron\electron.exe'
$helperExe = Join-Path $root 'app\bin\DesktopIcons.exe'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VaultRestart {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback cb, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public delegate bool Callback(IntPtr h, IntPtr p);
  public static void Close(int pid) { EnumWindows((h,p) => { uint id; GetWindowThreadProcessId(h,out id); if(id==pid) PostMessage(h,0x10,IntPtr.Zero,IntPtr.Zero); return true; },IntPtr.Zero); }
}
"@
function Wait-Until([scriptblock]$Condition, [int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) { if (& $Condition) { return $true }; Start-Sleep -Milliseconds 150 }
  return $false
}
function Own-Native { @(Get-CimInstance Win32_Process -Filter "Name='DesktopVault.exe'" | Where-Object { $_.ExecutablePath -eq $nativeExe }) }
function Own-Legacy { @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.ExecutablePath -eq $legacyExe }) }
function Own-Helper { @(Get-CimInstance Win32_Process -Filter "Name='DesktopIcons.exe'" | Where-Object { $_.ExecutablePath -eq $helperExe }) }
foreach ($process in (Own-Native | Where-Object { $_.CommandLine -notlike '*--watchdog*' })) {
  [VaultRestart]::Close([int]$process.ProcessId)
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
  if (Test-Path -LiteralPath $target) { Copy-Item -LiteralPath $target -Destination (Join-Path $root ('data\tmp\{0}-before-{1}.exe' -f $pair[0],(Get-Date -Format yyyyMMdd-HHmmss))) }
  Copy-Item -LiteralPath $next -Destination $target -Force
  if ($pair[0] -eq 'DesktopIcons') { & icacls.exe $target /setintegritylevel High | Out-Null }
}
if (-not (Test-Path -LiteralPath $nativeExe)) { throw 'Run native\build.cmd first.' }
$result = ([wmiclass]'Win32_Process').Create(('"{0}" {1}' -f $nativeExe,$ExtraArgs),$root,$null)
if ($result.ReturnValue) { throw "Native launch failed: $($result.ReturnValue)" }
$stateFile = Join-Path $root 'data\tmp\native-state.json'
$newPid = [int]$result.ProcessId
$ready = Wait-Until {
  try { $state = Get-Content -Raw -Encoding UTF8 -LiteralPath $stateFile | ConvertFrom-Json; return $state.pid -eq $newPid -and $state.initialized } catch { return $false }
} $WaitSeconds
if (-not $ready) { throw 'Native initialization did not complete. See logs\native.log.' }
Write-Host "Native C++ app running, PID $newPid" -ForegroundColor Green
