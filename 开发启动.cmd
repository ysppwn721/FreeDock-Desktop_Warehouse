@echo off
title Desktop Vault - dev launch
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
"%~dp0runtime\electron\electron.exe" "%~dp0app"
echo.
echo [process exited] press any key to close...
pause >nul
