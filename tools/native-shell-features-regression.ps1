param([switch]$SkipBuild,[string]$NativeExe='app\bin\DesktopVault.exe', [string]$HelperExe='')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Push-Location $root
$originalHelper=$env:DESKTOP_VAULT_TEST_HELPER
try {
  if ($HelperExe) { $env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path }
  if (-not $SkipBuild) { & cmd.exe /c native\build.cmd $NativeExe; if ($LASTEXITCODE) { throw 'Native build failed' } }
  New-Item -ItemType Directory -Force data\tmp\native-shell-features | Out-Null
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $compiler /nologo /target:winexe /out:data\tmp\NativeShellFeaturesRegression.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-shell-features-regression.cs
  if ($LASTEXITCODE) { throw 'Feature regression build failed' }
  $test=Start-Process -FilePath (Join-Path $root 'data\tmp\NativeShellFeaturesRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content -LiteralPath data\tmp\native-shell-features\checks.txt
  if ($test.ExitCode) { throw (Get-Content -Raw -Encoding UTF8 -LiteralPath data\tmp\native-shell-features\error.txt) }
  Get-Content -LiteralPath data\tmp\native-shell-features\results.json
  Get-Content -LiteralPath data\tmp\native-shell-features\contrast.json
} finally { $env:DESKTOP_VAULT_TEST_HELPER=$originalHelper; Pop-Location }
