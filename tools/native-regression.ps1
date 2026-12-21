param([switch]$SkipBuild, [string]$NativeExe = 'app\bin\DesktopVault.exe', [string]$HelperExe='', [switch]$PreviewOnly, [switch]$SequenceOnly, [switch]$NotificationsOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$originalHelper=$env:DESKTOP_VAULT_TEST_HELPER
try {
  if ($HelperExe) { $env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path }
  if (-not $SkipBuild) { & cmd.exe /c native\build.cmd $NativeExe; if ($LASTEXITCODE) { throw 'Native build failed' } }
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $testExe = Join-Path $root 'data\tmp\NativeRegression.exe'
  New-Item -ItemType Directory -Force (Split-Path $testExe) | Out-Null
  & $compiler /nologo /target:winexe /out:$testExe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-regression.cs
  if ($LASTEXITCODE) { throw 'Native regression harness build failed' }
  $fixtureExe = Join-Path $root 'data\tmp\NativeOpening.exe'
  & $compiler /nologo /target:winexe /out:$fixtureExe /r:System.Windows.Forms.dll /r:System.Drawing.dll tools\fixtures\NativeOpening.cs
  if ($LASTEXITCODE) { throw 'Opening fixture build failed' }
  & $compiler /nologo /target:winexe /define:PRINTABLE /out:data\tmp\NativeOpeningPrintable.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll tools\fixtures\NativeOpening.cs
  if ($LASTEXITCODE) { throw 'Printable opening fixture build failed' }
  & $compiler /nologo /target:winexe /out:data\tmp\NativeLaunchWrapper.exe tools\fixtures\NativeLaunchWrapper.cs
  if ($LASTEXITCODE) { throw 'Launch wrapper fixture build failed' }
  $nativePath = Join-Path $root $NativeExe
  $unit = Start-Process -FilePath $nativePath -ArgumentList '--self-test' -WindowStyle Hidden -Wait -PassThru
  if ($unit.ExitCode) { throw 'Native core tests failed' }
  $integrationArgs = '"{0}" "{1}"' -f $root,$nativePath
  if ($PreviewOnly) { $integrationArgs += ' --preview-only' }
  if ($SequenceOnly) { $integrationArgs += ' --sequence-only' }
  if ($NotificationsOnly) { $integrationArgs += ' --notifications-only' }
  $integration = Start-Process -FilePath $testExe -ArgumentList $integrationArgs -WindowStyle Hidden -Wait -PassThru
  Get-Content data\tmp\native-regression\checks.txt
  if ($integration.ExitCode) { throw (Get-Content data\tmp\native-regression\error.txt -Raw) }
  Get-Content data\tmp\native-test-results.json
  Get-Content data\tmp\native-regression\results.json
} finally { $env:DESKTOP_VAULT_TEST_HELPER=$originalHelper; Pop-Location }
