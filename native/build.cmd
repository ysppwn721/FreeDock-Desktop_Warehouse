@echo off
setlocal
cd /d "%~dp0.."
call native\vcvars64.cmd
if errorlevel 1 exit /b 1
if not exist native\build mkdir native\build
if not exist app\bin mkdir app\bin
set "OUT=app\bin\DesktopVault.exe"
if not "%~1"=="" set "OUT=%~1"
rc /nologo /fonative\build\app.res native\app.rc
if errorlevel 1 exit /b 1
cl /nologo /std:c++17 /O2 /EHsc /utf-8 /W3 /MT /permissive- /bigobj /DUNICODE /D_UNICODE /D_WIN32_WINNT=0x0A00 /I "%WindowsSdkDir%Include\%WindowsSDKVersion%cppwinrt" /Fonative\build\ /Fenative\build\DesktopVault.exe native\main.cpp native\notification_center.cpp native\build\app.res /link /SUBSYSTEM:WINDOWS /MANIFEST:EMBED /MANIFESTINPUT:native\app.manifest user32.lib gdi32.lib shell32.lib shlwapi.lib ole32.lib oleaut32.lib propsys.lib comctl32.lib advapi32.lib d3d11.lib dxgi.lib d2d1.lib dcomp.lib dwrite.lib dwmapi.lib windowscodecs.lib imm32.lib psapi.lib winmm.lib wlanapi.lib iphlpapi.lib wbemuuid.lib crypt32.lib d3dcompiler.lib windowsapp.lib winhttp.lib
if errorlevel 1 exit /b 1
copy /y native\build\DesktopVault.exe "%OUT%" >nul
echo [OK] %OUT%
