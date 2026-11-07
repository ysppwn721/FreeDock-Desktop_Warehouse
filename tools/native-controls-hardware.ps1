$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  New-Item -ItemType Directory -Force data\tmp\native-controls | Out-Null
  $build = @'
@echo off
call native\vcvars64.cmd
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /utf-8 /MT /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /Fodata\tmp\ /Fedata\tmp\NativeControlsHardware.exe tools\native-controls-hardware.cpp /link user32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib propsys.lib wlanapi.lib wbemuuid.lib windowsapp.lib
'@
  $script = Join-Path $root 'data\tmp\native-controls\build-hardware.cmd'
  [IO.File]::WriteAllText($script,$build,[Text.UTF8Encoding]::new($false))
  & cmd.exe /c $script
  if ($LASTEXITCODE) { throw 'Control hardware probe build failed' }
  & .\data\tmp\NativeControlsHardware.exe (Join-Path $root 'data\tmp\native-controls\hardware.json')
  if ($LASTEXITCODE) { throw 'Control hardware probe failed' }
} finally { Pop-Location }
