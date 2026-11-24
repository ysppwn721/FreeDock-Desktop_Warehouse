@echo off
setlocal
title Restore Desktop Vault environment
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\restart-app.ps1" -StopOnly
start "" /wait "%~dp0app\bin\DesktopIcons.exe" topbar-release
start "" /wait "%~dp0app\bin\DesktopIcons.exe" taskbar-restore-visible
start "" /wait "%~dp0app\bin\DesktopIcons.exe" show
echo System desktop restored.
pause