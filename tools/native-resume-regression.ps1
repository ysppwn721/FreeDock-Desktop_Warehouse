param([switch]$SkipBuild,[string]$NativeExe='app\bin\DesktopVault-next.exe',[string]$HelperExe='app\bin\DesktopIcons-next.exe')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$originalHelper=$env:DESKTOP_VAULT_TEST_HELPER
Push-Location $root
try {
  if(-not $SkipBuild){ & cmd.exe /c native\build.cmd $NativeExe; if($LASTEXITCODE){throw 'Native build failed'} }
  $env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path
  New-Item -ItemType Directory -Force data\tmp\native-resume-regression | Out-Null
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $compiler /nologo /target:winexe /out:data\tmp\NativeResumeRegression.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-resume-regression.cs
  if($LASTEXITCODE){throw 'Resume regression harness build failed'}
  $test=Start-Process -FilePath (Join-Path $root 'data\tmp\NativeResumeRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content data\tmp\native-resume-regression\checks.txt
  if($test.ExitCode){throw (Get-Content -Raw -Encoding UTF8 data\tmp\native-resume-regression\error.txt)}
  Get-Content data\tmp\native-resume-regression\results.json
} finally { $env:DESKTOP_VAULT_TEST_HELPER=$originalHelper; Pop-Location }
