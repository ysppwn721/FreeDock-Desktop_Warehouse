param([switch]$SkipBuild, [string]$NativeExe = 'app\bin\DesktopVault.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  if (-not $SkipBuild) { & cmd.exe /c native\build.cmd $NativeExe; if ($LASTEXITCODE) { throw 'Native build failed' } }
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  New-Item -ItemType Directory -Force data\tmp | Out-Null
  & $compiler /nologo /target:winexe /out:data\tmp\NativeOpening.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll tools\fixtures\NativeOpening.cs
  if ($LASTEXITCODE) { throw 'Opening fixture build failed' }
  & $compiler /nologo /target:winexe /out:data\tmp\NativeLaunchpadRegression.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-launchpad-regression.cs
  if ($LASTEXITCODE) { throw 'Launchpad regression build failed' }
  $test = Start-Process -FilePath (Join-Path $root 'data\tmp\NativeLaunchpadRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content data\tmp\native-launchpad-regression\checks.txt
  if ($test.ExitCode) { throw (Get-Content -Raw data\tmp\native-launchpad-regression\error.txt) }
  Get-Content data\tmp\native-launchpad-regression\results.json
} finally { Pop-Location }
