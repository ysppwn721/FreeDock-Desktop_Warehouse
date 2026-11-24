param([switch]$SkipBuild,[string]$NativeExe='app\bin\DesktopVault-next.exe')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  if(-not $SkipBuild){ & cmd.exe /c native\build.cmd $NativeExe; if($LASTEXITCODE){throw 'Native build failed'} }
  New-Item -ItemType Directory -Force data\tmp\native-interaction | Out-Null
  $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  & $compiler /nologo /target:winexe /out:data\tmp\NativeInteractionRegression.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-interaction-regression.cs
  if($LASTEXITCODE){throw 'Interaction harness build failed'}
  $test=Start-Process -FilePath (Join-Path $root 'data\tmp\NativeInteractionRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
  Get-Content data\tmp\native-interaction\checks.txt
  if($test.ExitCode){throw (Get-Content -Raw -Encoding UTF8 data\tmp\native-interaction\error.txt)}
  Get-Content data\tmp\native-interaction\results.json
} finally { Pop-Location }
