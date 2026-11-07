@echo off
setlocal
title Desktop Vault - Native C++
cd /d "%~dp0"
call native\build.cmd app\bin\DesktopVault-next.exe
if errorlevel 1 goto failed
powershell -NoProfile -ExecutionPolicy Bypass -File tools\restart-app.ps1 -SwapNative
if errorlevel 1 goto failed
exit /b 0
:failed
echo Native build or launch failed.
pause
exit /b 1