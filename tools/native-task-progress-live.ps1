# End-to-end check against the running native shell. Only this script's own
# disposable COM client receives progress/close commands; app settings are read.
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Push-Location $root
$fixture=$null
try {
 Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VaultProgressLive {
 [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
}
"@
 $statePath=Join-Path $root 'data/tmp/native-state.json'
 $initial=Get-Content -Raw -Encoding UTF8 $statePath | ConvertFrom-Json
 if($initial.safe -or -not $initial.initialized -or -not $initial.dockTaskProgress){throw 'Start the native app with task progress enabled first.'}
 $native=Get-Process -Id $initial.pid
 if($native.Path -ne (Join-Path $root 'app/bin/DesktopVault.exe')){throw 'Unexpected native process identity.'}
 $dock=[IntPtr][long]$initial.dock
 $compiler=Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
 $fixturePath=Join-Path $root 'data/tmp/NativeTaskProgressReal.exe'
 & $compiler /nologo /target:winexe /out:$fixturePath /r:System.Windows.Forms.dll /r:System.Drawing.dll tools\fixtures\NativeTaskProgress.cs
 if($LASTEXITCODE){throw 'COM fixture build failed.'}
 $original=Get-FileHash -LiteralPath data/settings.json -Algorithm SHA256
 # The fixture must be visible to become a Dock task. Hidden startup would
 # suppress its first WinForms Show and keep MainWindowHandle at zero.
 $fixture=Start-Process -FilePath $fixturePath -WindowStyle Normal -PassThru
 $deadline=(Get-Date).AddSeconds(8)
 do { $fixture.Refresh();if($fixture.MainWindowHandle -ne [IntPtr]::Zero){break};Start-Sleep -Milliseconds 80 } while((Get-Date) -lt $deadline)
 if($fixture.MainWindowHandle -eq [IntPtr]::Zero){throw 'COM fixture did not open.'}
 $passed=0
 foreach($case in @(
  @{State=2;Value=3700;Name='normal';Fraction=.37},
  @{State=8;Value=5300;Name='paused';Fraction=.53},
  @{State=4;Value=6100;Name='error';Fraction=.61},
  @{State=1;Value=0;Name='indeterminate';Fraction=$null},
  @{State=0;Value=0;Name='none';Fraction=$null}
 )) {
  $hr=[VaultProgressLive]::SendMessage($fixture.MainWindowHandle,0x8040,[IntPtr]$case.State,[IntPtr]$case.Value)
  if($hr.ToInt64() -lt 0){throw ('ITaskbarList3 failed: '+$hr)}
  $deadline=(Get-Date).AddSeconds(6);$ok=$false
  do {
   [void][VaultProgressLive]::SendMessage($dock,0x8028,[IntPtr]::Zero,[IntPtr]::Zero)
   $current=Get-Content -Raw -Encoding UTF8 $statePath | ConvertFrom-Json
   $item=@($current.dockItems | Where-Object {$_.path -eq $fixturePath}) | Select-Object -First 1
   $ok=$item -and $item.progressState -eq $case.Name -and ($null -eq $case.Fraction -or [Math]::Abs($item.progressValue-$case.Fraction) -lt .001)
   if(-not $ok){Start-Sleep -Milliseconds 100}
  } while(-not $ok -and (Get-Date) -lt $deadline)
  if(-not $ok){throw ('Live COM progress did not reach Dock: '+$case.Name)}
  $passed++;Write-Output ('PASS live ITaskbarList3 -> helper -> native Dock: '+$case.Name)
 }
 [void][VaultProgressLive]::PostMessage($fixture.MainWindowHandle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)
 if(-not $fixture.WaitForExit(6000)){throw 'COM fixture did not exit.'}
 if((Get-FileHash -LiteralPath data/settings.json -Algorithm SHA256).Hash -ne $original.Hash){throw 'Real settings changed.'}
 $passed++;Write-Output 'PASS disposable COM client exits without changing real settings'
 $result=@{passed=$passed;failed=0;protocol='real ITaskbarList3 COM'} | ConvertTo-Json -Compress
 Set-Content -Encoding UTF8 -LiteralPath data/tmp/native-task-progress-live-results.json -Value $result
 Write-Output $result
} finally {
 if($fixture -and -not $fixture.HasExited){
  $fixture.Refresh()
  if($fixture.MainWindowHandle -ne [IntPtr]::Zero){[void][VaultProgressLive]::PostMessage($fixture.MainWindowHandle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)}
  if(-not $fixture.WaitForExit(2000) -and $fixture.Path -eq $fixturePath){$fixture.Kill();[void]$fixture.WaitForExit(2000)}
 }
 Pop-Location
}
