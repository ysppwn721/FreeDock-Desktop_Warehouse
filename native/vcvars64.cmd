@echo off
rem Keep toolchain variables in the caller's environment.
if defined VCToolsInstallDir exit /b 0
if not exist "%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" (
  echo [FAILED] Install Visual Studio C++ desktop tools and a Windows SDK.
  exit /b 1
)
for /f "usebackq tokens=*" %%I in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do call "%%I\VC\Auxiliary\Build\vcvars64.bat" >nul
if not defined VCToolsInstallDir (
  echo [FAILED] No x64 C++ toolchain found. Install the Visual Studio C++ desktop workload.
  exit /b 1
)
exit /b 0
