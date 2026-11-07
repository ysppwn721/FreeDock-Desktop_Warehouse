param([switch]$SkipBuild,[string]$NativeExe='app\bin\DesktopVault.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  if (-not $SkipBuild) { & cmd.exe /c native\build.cmd $NativeExe; if ($LASTEXITCODE) { throw 'Native build failed' } }
  New-Item -ItemType Directory -Force data\tmp\native-controls | Out-Null
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $compiler /nologo /target:winexe /out:data\tmp\NativeControlsRegression.exe /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-controls-regression.cs
  if ($LASTEXITCODE) { throw 'Control regression build failed' }
  $test = Start-Process -FilePath (Join-Path $root 'data\tmp\NativeControlsRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content -LiteralPath data\tmp\native-controls\checks.txt
  if ($test.ExitCode) { throw (Get-Content -Raw -Encoding UTF8 -LiteralPath data\tmp\native-controls\error.txt) }
  Get-Content -LiteralPath data\tmp\native-controls\results.json
} finally { Pop-Location }
