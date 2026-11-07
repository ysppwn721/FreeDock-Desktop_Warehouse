param([string]$NativeExe = 'app\bin\DesktopVault.exe', [string]$HelperExe='')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$stopped = $false
$originalHelper=$env:DESKTOP_VAULT_TEST_HELPER
try {
  if($HelperExe){$env:DESKTOP_VAULT_TEST_HELPER=(Resolve-Path -LiteralPath $HelperExe).Path}
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $fixture = Join-Path $root 'data\tmp\NativeShellRegression.exe'
  & $compiler /nologo /target:winexe /out:$fixture /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll tools\native-shell-regression.cs
  if ($LASTEXITCODE) { throw 'Shell regression harness build failed' }
  & "$PSScriptRoot\restart-app.ps1" -StopOnly
  $stopped = $true
  $nativePath = (Resolve-Path -LiteralPath $NativeExe).Path
  $test = Start-Process -FilePath $fixture -ArgumentList ('"{0}" "{1}"' -f $root,$nativePath) -WindowStyle Hidden -Wait -PassThru
  Get-Content -Encoding UTF8 data\tmp\native-shell-regression\checks.txt
  if ($test.ExitCode) { throw (Get-Content -Encoding UTF8 data\tmp\native-shell-regression\error.txt -Raw) }
  Get-Content -Encoding UTF8 data\tmp\native-shell-regression\results.json
} finally {
  $env:DESKTOP_VAULT_TEST_HELPER=$originalHelper
  if ($stopped) { & "$PSScriptRoot\restart-app.ps1" -WaitSeconds 35 }
  Pop-Location
}
