param([string]$NativeExe='app\bin\DesktopVault-next.exe',[string]$HelperExe='app\bin\DesktopIcons-next.exe')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$previous=$env:DESKTOP_VAULT_TEST_HELPER
Push-Location $root
try {
  $env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path
  New-Item -ItemType Directory -Force data\tmp\native-multidisplay-regression | Out-Null
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $compiler /nologo /target:winexe /out:data\tmp\NativeMultiDisplayRegression.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-multidisplay-regression.cs
  if($LASTEXITCODE){throw 'Multi-display harness build failed'}
  $shell=New-Object -ComObject WScript.Shell
  $alias=$shell.CreateShortcut((Join-Path $root 'data\tmp\native-multidisplay-regression\application-alias.lnk'))
  $alias.TargetPath=Join-Path $root 'data\tmp\NativeMultiDisplayRegression.exe'
  $alias.Save()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($alias)
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
  $run=Start-Process -FilePath (Join-Path $root 'data\tmp\NativeMultiDisplayRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content data\tmp\native-multidisplay-regression\checks.txt
  if($run.ExitCode){throw (Get-Content -Raw -Encoding UTF8 data\tmp\native-multidisplay-regression\error.txt)}
  Get-Content data\tmp\native-multidisplay-regression\results.json
} finally { $env:DESKTOP_VAULT_TEST_HELPER=$previous;Pop-Location }
