param([string]$Installer = '')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$version=(Get-Content -Raw -Encoding UTF8 (Join-Path $root 'app/package.json') | ConvertFrom-Json).version
if(-not $Installer){$Installer=Join-Path $root ('dist\DesktopVault-v{0}-Setup-win-x64.exe' -f $version)}
$Installer=(Resolve-Path -LiteralPath $Installer).Path
$work=Join-Path $root 'data\tmp\installer-regression'
$target=Join-Path $work ('install spaced '+[Guid]::NewGuid().ToString('N').Substring(0,8))
$uninstallKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{A7975F3A-52B7-46E7-9BD0-851943784F76}_is1'
$runKey='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Read-Startup {
 try {Get-ItemPropertyValue -LiteralPath $runKey -Name DesktopVault -ErrorAction Stop} catch {return $null}
}
$originalRun=Read-Startup
$realSettings=(Get-FileHash -LiteralPath (Join-Path $root 'data/settings.json') -Algorithm SHA256).Hash
$startGroup=Join-Path ([Environment]::GetFolderPath('Programs')) '桌面仓库'
if((Test-Path -LiteralPath $uninstallKey) -or (Test-Path -LiteralPath $startGroup)){throw 'An existing installation or Start menu group must not be overwritten by the test.'}
if(Test-Path -LiteralPath (Join-Path $target 'unins000.exe')){throw 'A previous installer test remains; inspect and uninstall it first.'}
New-Item -ItemType Directory -Force $work | Out-Null
$checks=[Collections.Generic.List[string]]::new()
$safe=$null
$changedRun=$false
function Check([bool]$ok,[string]$label){
 $checks.Add($(if($ok){'PASS '}else{'FAIL '})+$label)
 $checks[$checks.Count-1] | Write-Output
 if(-not $ok){throw $label}
}
function Run-Installer([string]$log,[string]$destination){
 $run=Start-Process -FilePath $Installer -ArgumentList ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /TASKS="" /LANG=chinesesimp /DIR="{0}" /LOG="{1}"' -f $destination,(Join-Path $work $log)) -WindowStyle Hidden -Wait -PassThru
 return $run.ExitCode
}
function Run-Uninstaller([string]$log){
 $run=Start-Process -FilePath (Join-Path $target 'unins000.exe') -ArgumentList ('/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG="{0}"' -f (Join-Path $work $log)) -WindowStyle Hidden -Wait -PassThru
 return $run.ExitCode
}
function Start-Safe {
 $script:safe=Start-Process -FilePath (Join-Path $target 'app\bin\DesktopVault.exe') -ArgumentList '--safe' -WindowStyle Hidden -PassThru
 $deadline=(Get-Date).AddSeconds(20)
 do {
  try {$state=Get-Content -Raw -Encoding UTF8 (Join-Path $target 'data\tmp\native-safe-state.json') | ConvertFrom-Json;if($state.pid -eq $safe.Id -and $state.initialized){return $true}} catch {}
  Start-Sleep -Milliseconds 100
 } while((Get-Date) -lt $deadline)
 return $false
}
try {
 Check ((Run-Installer 'fresh.log' $target) -eq 0) 'fresh per-user installation succeeds without elevation'
 Check (Test-Path -LiteralPath (Join-Path $target 'app\bin\DesktopVault.exe')) 'installer places the native executable in its required folder layout'
 Check (Test-Path -LiteralPath (Join-Path $target '使用说明.md')) 'installer preserves Chinese filenames'
 Check (-not (Test-Path -LiteralPath (Join-Path $target 'data/settings.json'))) 'installer includes no personal settings'
 Check (-not (Test-Path -LiteralPath (Join-Path $target 'runtime/electron'))) 'installer contains no Electron runtime'
 foreach($name in @('DesktopVault.exe','DesktopIcons.exe')){
  Check ((Get-FileHash -LiteralPath (Join-Path $target ('app/bin/'+$name))).Hash -eq (Get-FileHash -LiteralPath (Join-Path $root ('app/bin/'+$name))).Hash) ('installed '+$name+' matches the reviewed build')
 }
 Check (Test-Path -LiteralPath $uninstallKey) 'Windows registers this per-user app for uninstall'
 Check (Test-Path -LiteralPath (Join-Path $startGroup '桌面仓库.lnk')) 'Start menu shortcut is created'
 Check (-not (Get-CimInstance Win32_Process -Filter "Name='DesktopVault.exe'" | Where-Object {$_.ExecutablePath -eq (Join-Path $target 'app\bin\DesktopVault.exe')})) 'silent installation does not launch a second Dock'
 New-Item -ItemType Directory -Force (Join-Path $target 'data/custom-icons'),(Join-Path $target 'backups') | Out-Null
 $settings=Join-Path $target 'data/settings.json'
 [IO.File]::WriteAllText($settings,'{"autoLaunch":false,"hideDesktopIcons":false,"notificationsEnabled":false,"dockPins":[],"installerSentinel":"preserve"}',[Text.UTF8Encoding]::new($false))
 [IO.File]::WriteAllText((Join-Path $target 'data/custom-icons/retained.txt'),'custom icon sentinel')
 [IO.File]::WriteAllText((Join-Path $target 'backups/retained.txt'),'backup sentinel')
 $settingsHash=(Get-FileHash -LiteralPath $settings).Hash
 $unit=Start-Process -FilePath (Join-Path $target 'app/bin/DesktopVault.exe') -ArgumentList '--self-test' -WindowStyle Hidden -Wait -PassThru
 Check ($unit.ExitCode -eq 0) 'installed executable passes its native core self-test'
 Check (Start-Safe) 'installed safe instance initializes with the packaged helper and assets'
 Check ((Run-Installer 'upgrade.log' $target) -eq 0) 'upgrade safely stops the running instance and replaces program files'
 Check ($safe.WaitForExit(2000)) 'upgrade closes only its own installed instance'
 Check ((Get-FileHash -LiteralPath $settings).Hash -eq $settingsHash) 'upgrade preserves existing settings byte for byte'
 Check ((Test-Path -LiteralPath (Join-Path $target 'data/custom-icons/retained.txt')) -and (Test-Path -LiteralPath (Join-Path $target 'backups/retained.txt'))) 'upgrade preserves custom icons and backups'
 Check (Start-Safe) 'upgraded safe instance starts again'
 $installedExe=Join-Path $target 'app\bin\DesktopVault.exe'
 New-ItemProperty -LiteralPath $runKey -Name DesktopVault -Value ('"'+$installedExe+'"') -PropertyType String -Force | Out-Null
 $changedRun=$true
 Check ((Run-Uninstaller 'uninstall.log') -eq 0) 'uninstall succeeds while its own instance is running'
 Check ($safe.WaitForExit(2000)) 'uninstall waits for its own application and helper to exit'
 Check (-not (Test-Path -LiteralPath $installedExe)) 'uninstall removes program files'
 Check (-not (Test-Path -LiteralPath $uninstallKey)) 'uninstall removes its Windows registration'
 Check (-not (Test-Path -LiteralPath $startGroup)) 'uninstall removes its Start menu shortcuts'
 Check ((Get-FileHash -LiteralPath $settings).Hash -eq $settingsHash) 'uninstall retains user settings'
 Check ((Test-Path -LiteralPath (Join-Path $target 'data/custom-icons/retained.txt')) -and (Test-Path -LiteralPath (Join-Path $target 'backups/retained.txt'))) 'uninstall retains user icons and backups'
 Check ($null -eq (Read-Startup)) 'uninstall removes the startup entry that points to this installation'
 Check ((Run-Installer 'reinstall.log' $target) -eq 0) 'reinstall accepts retained user data'
 Check ((Get-FileHash -LiteralPath $settings).Hash -eq $settingsHash) 'reinstall preserves retained settings'
 $otherRun='"'+(Join-Path $root 'app\bin\DesktopVault.exe')+'"'
 New-ItemProperty -LiteralPath $runKey -Name DesktopVault -Value $otherRun -PropertyType String -Force | Out-Null
 Check ((Run-Uninstaller 'second-uninstall.log') -eq 0) 'second uninstall succeeds'
 Check ((Get-ItemPropertyValue -LiteralPath $runKey -Name DesktopVault) -eq $otherRun) 'uninstall preserves another portable copy startup entry'
 Check ((Run-Installer 'source-guard.log' $root) -ne 0) 'installer refuses to overwrite the source checkout'
 Check ((Get-FileHash -LiteralPath (Join-Path $root 'data/settings.json')).Hash -eq $realSettings) 'installer tests leave real settings unchanged'
 $result=@{passed=$checks.Count;failed=0;scope='real silent install/upgrade/uninstall with a disposable safe instance'} | ConvertTo-Json -Compress
 [IO.File]::WriteAllText((Join-Path $work 'results.json'),$result,[Text.UTF8Encoding]::new($false))
 Write-Output $result
} finally {
 [IO.File]::WriteAllLines((Join-Path $work 'checks.txt'),$checks,[Text.UTF8Encoding]::new($false))
 if($safe -and -not $safe.HasExited){& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools/restart-app.ps1') -StopOnly -InstallRoot $target | Out-Null}
 if(Test-Path -LiteralPath (Join-Path $target 'unins000.exe')){[void](Run-Uninstaller 'cleanup.log')}
 if($changedRun){
  if($null -eq $originalRun){Remove-ItemProperty -LiteralPath $runKey -Name DesktopVault -ErrorAction SilentlyContinue}
  else {New-ItemProperty -LiteralPath $runKey -Name DesktopVault -Value $originalRun -PropertyType String -Force | Out-Null}
 }
}
