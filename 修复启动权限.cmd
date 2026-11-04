@echo off
title Repair Desktop Vault permissions
echo Fixing file integrity levels for Desktop Vault...
echo.
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0repair-integrity.ps1"
echo.
echo If hiding/restoring desktop icons still fails, right-click this file and "Run as administrator".
echo.
pause
