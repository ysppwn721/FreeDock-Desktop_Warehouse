@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0..\.."
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
set GAC=%WINDIR%\Microsoft.NET\assembly\GAC_MSIL
if not exist tools\probe\out mkdir tools\probe\out
"%CSC%" /nologo /target:exe /out:tools\probe\out\TrayUiaDump.exe tools\probe\TrayUiaDump.cs ^
  /r:System.Windows.Forms.dll ^
  /r:System.Drawing.dll ^
  "/r:%GAC%\UIAutomationClient\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationClient.dll" ^
  "/r:%GAC%\UIAutomationTypes\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationTypes.dll" ^
  "/r:%GAC%\WindowsBase\v4.0_4.0.0.0__31bf3856ad364e35\WindowsBase.dll"
"%CSC%" /nologo /target:exe /out:tools\probe\out\TrayProbe2.exe tools\probe\TrayProbe2.cs ^
  /r:System.Windows.Forms.dll ^
  /r:System.Drawing.dll ^
  "/r:%GAC%\UIAutomationClient\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationClient.dll" ^
  "/r:%GAC%\UIAutomationTypes\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationTypes.dll" ^
  "/r:%GAC%\WindowsBase\v4.0_4.0.0.0__31bf3856ad364e35\WindowsBase.dll"
if errorlevel 1 ( echo [FAILED] & exit /b 1 )
echo [OK] tools\probe\out\TrayProbe2.exe
