param([string]$HelperExe = 'app\bin\DesktopIcons.exe')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  $source = (Resolve-Path -LiteralPath $HelperExe).Path
  $assembly = Join-Path $root ('data\tmp\' + [IO.Path]::GetFileName($source))
  New-Item -ItemType Directory -Force (Split-Path $assembly) | Out-Null
  Copy-Item -LiteralPath $source -Destination $assembly -Force
  & $compiler /nologo /target:exe /out:data\tmp\NativeTrayRegression.exe /r:$assembly /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll tools\native-tray-regression.cs
  if ($LASTEXITCODE) { throw 'Tray regression build failed' }
  & .\data\tmp\NativeTrayRegression.exe
  if ($LASTEXITCODE) { throw 'Tray regression failed' }
} finally { Pop-Location }
