$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  $out = Join-Path $root 'data\tmp\native-launchpad-layout'
  New-Item -ItemType Directory -Force $out | Out-Null
  $build = @'
@echo off
call native\vcvars64.cmd
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /utf-8 /MT /DUNICODE /D_UNICODE /Fodata\tmp\ /Fedata\tmp\NativeLaunchpadLayoutRegression.exe tools\native-launchpad-layout-regression.cpp /link user32.lib shell32.lib shlwapi.lib ole32.lib propsys.lib
'@
  $script = Join-Path $out 'build.cmd'
  [IO.File]::WriteAllText($script,$build,[Text.UTF8Encoding]::new($false))
  & cmd.exe /c $script
  if ($LASTEXITCODE) { throw 'Layout regression build failed' }
  & .\data\tmp\NativeLaunchpadLayoutRegression.exe $out
  if ($LASTEXITCODE) { throw 'Layout regression failed' }
} finally { Pop-Location }
