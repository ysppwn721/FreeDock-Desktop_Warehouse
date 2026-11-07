@echo off
chcp 65001 >nul
rem 编译 app\tools\DesktopIcons.cs
rem
rem   app\tools\build-desktop-icons.cmd                      -> app\bin\DesktopIcons.exe
rem   app\tools\build-desktop-icons.cmd app\bin\xxx-next.exe  -> 指定输出（正在运行的 exe 被占用时用这个）
rem
rem 依赖 .NET Framework 4.x 自带的 csc（无需安装 VS）
setlocal
cd /d "%~dp0..\.."

if "%~1"=="" (set OUT=app\bin\DesktopIcons.exe) else (set OUT=%~1)

set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
set GAC=%WINDIR%\Microsoft.NET\assembly\GAC_MSIL

"%CSC%" /nologo /target:winexe /out:%OUT% app\tools\DesktopIcons.cs app\tools\NotificationBridge.cs app\tools\TrayActivation.cs app\tools\TaskProgress.cs ^
  /win32manifest:app\tools\app.manifest ^
  /r:System.Windows.Forms.dll ^
  /r:System.Drawing.dll ^
  "/r:%GAC%\UIAutomationClient\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationClient.dll" ^
  "/r:%GAC%\UIAutomationTypes\v4.0_4.0.0.0__31bf3856ad364e35\UIAutomationTypes.dll" ^
  "/r:%GAC%\WindowsBase\v4.0_4.0.0.0__31bf3856ad364e35\WindowsBase.dll"

if errorlevel 1 (
  echo [FAILED] 编译失败
  exit /b 1
)

rem 桌面图标是 High 完整性进程，工具也要 High 才能操作它
icacls "%OUT%" /setintegritylevel High >nul
echo [OK] %OUT%
