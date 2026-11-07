param([string]$NativeExe='app\bin\DesktopVault-next.exe',[string]$HelperExe='app\bin\DesktopIcons-next.exe')
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$priorHelper=$env:DESKTOP_VAULT_TEST_HELPER
Push-Location $root
try {
 $env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path
 New-Item -ItemType Directory -Force data\tmp\native-task-progress-regression | Out-Null
 $assembly=Join-Path $root ('data\tmp\'+[IO.Path]::GetFileName($HelperExe))
 Copy-Item -LiteralPath $env:DESKTOP_VAULT_TEST_HELPER -Destination $assembly -Force
 $compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
 & $compiler /nologo /target:winexe /out:data\tmp\NativeTaskProgressRegression.exe /r:$assembly /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll tools\native-task-progress-regression.cs
 if($LASTEXITCODE){throw 'Task progress harness build failed'}
 $run=Start-Process -FilePath (Join-Path $root 'data\tmp\NativeTaskProgressRegression.exe') -ArgumentList ('"{0}" "{1}"' -f $root,(Join-Path $root $NativeExe)) -WindowStyle Hidden -Wait -PassThru
 Get-Content -Encoding UTF8 data\tmp\native-task-progress-regression\checks.txt
 if($run.ExitCode){throw (Get-Content -Raw -Encoding UTF8 data\tmp\native-task-progress-regression\error.txt)}
 Get-Content data\tmp\native-task-progress-regression\results.json
} finally { $env:DESKTOP_VAULT_TEST_HELPER=$priorHelper;Pop-Location }
