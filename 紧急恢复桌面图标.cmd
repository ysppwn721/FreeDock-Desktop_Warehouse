@echo off
title Restore Desktop Vault environment
echo Restoring desktop icons and taskbar...
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0app\ps\desktop-icons.ps1" show
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0app\ps\desktop-icons.ps1" taskbar-show
echo.
echo If anything is still hidden: open Task Manager (Ctrl+Shift+Esc) and restart "Windows Explorer".
echo.
pause
