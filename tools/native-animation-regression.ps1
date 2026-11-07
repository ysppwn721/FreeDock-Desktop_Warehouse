$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  New-Item -ItemType Directory -Force data\tmp\native-animation | Out-Null
  $build = @'
@echo off
call native\vcvars64.cmd
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /utf-8 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Fodata\tmp\ /Fedata\tmp\NativeAnimationRegression.exe tools\native-animation-regression.cpp /link user32.lib gdi32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib propsys.lib d3d11.lib d3dcompiler.lib dxgi.lib d2d1.lib dcomp.lib dwrite.lib dwmapi.lib windowscodecs.lib crypt32.lib windowsapp.lib
'@
  $script = Join-Path $root 'data\tmp\build-animation-regression.cmd'
  [IO.File]::WriteAllText($script,$build,[Text.UTF8Encoding]::new($false))
  & cmd.exe /c $script
  if ($LASTEXITCODE) { throw 'Animation regression build failed' }
  & .\data\tmp\NativeAnimationRegression.exe (Join-Path $root 'data\tmp\native-animation')
  if ($LASTEXITCODE) { throw 'Animation regression failed' }
} finally { Pop-Location }
