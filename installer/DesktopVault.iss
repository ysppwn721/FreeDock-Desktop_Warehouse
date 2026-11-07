#ifndef AppVersion
  #error AppVersion must be supplied by tools/package-installer.ps1
#endif
#ifndef PackageDir
  #error PackageDir must be supplied by tools/package-installer.ps1
#endif
#ifndef ReleaseDir
  #error ReleaseDir must be supplied by tools/package-installer.ps1
#endif

[Setup]
AppId={{A7975F3A-52B7-46E7-9BD0-851943784F76}
AppName=桌面仓库
AppVersion={#AppVersion}
AppVerName=桌面仓库 {#AppVersion}
AppPublisher=ysppwn721
AppPublisherURL=https://github.com/ysppwn721/FreeDock-Desktop_Warehouse
AppSupportURL=https://github.com/ysppwn721/FreeDock-Desktop_Warehouse/issues
DefaultDirName={localappdata}\Programs\DesktopVault
DefaultGroupName=桌面仓库
DisableProgramGroupPage=yes
DisableDirPage=auto
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
WizardStyle=modern
SetupIconFile=..\assets\app.ico
UninstallDisplayIcon={app}\app\bin\DesktopVault.exe
LicenseFile=..\LICENSE
OutputDir={#ReleaseDir}
OutputBaseFilename=DesktopVault-v{#AppVersion}-Setup-win-x64
VersionInfoVersion={#AppVersion}
Compression=lzma2
SolidCompression=yes
CloseApplications=no
RestartApplications=no
Uninstallable=yes
SetupLogging=yes

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
chinesesimp.DesktopShortcut=创建桌面快捷方式
chinesesimp.RecoveryShortcut=恢复系统桌面
chinesesimp.OpenApp=启动桌面仓库
chinesesimp.StopFailure=无法安全退出正在运行的桌面仓库。请从程序菜单退出后重试，文件尚未替换。
chinesesimp.SourceDirectory=请选择独立的安装目录，不要覆盖源码仓库。
english.DesktopShortcut=Create a desktop shortcut
english.RecoveryShortcut=Restore the system desktop
english.OpenApp=Launch Desktop Vault
english.StopFailure=Could not safely stop Desktop Vault. Exit it from its menu and try again. Files have not been replaced.
english.SourceDirectory=Choose a separate installation directory instead of the source checkout.

[Tasks]
Name: "desktopicon"; Description: "{cm:DesktopShortcut}"; Flags: unchecked

[Files]
Source: "{#PackageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\tools\restart-app.ps1"; DestName: "stop-installed.ps1"; Flags: dontcopy

[Icons]
Name: "{group}\桌面仓库"; Filename: "{app}\app\bin\DesktopVault.exe"; WorkingDir: "{app}"
Name: "{group}\{cm:RecoveryShortcut}"; Filename: "{app}\紧急恢复桌面图标.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\assets\app.ico"
Name: "{autodesktop}\桌面仓库"; Filename: "{app}\app\bin\DesktopVault.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\app\bin\DesktopVault.exe"; Description: "{cm:OpenApp}"; Flags: nowait postinstall skipifsilent runasoriginaluser

[Code]
function StopInstalledApp(const ScriptName, InstallDir: String): Boolean;
var
  ExitCode: Integer;
begin
  Result := True;
  if not FileExists(InstallDir + '\app\bin\DesktopVault.exe') then Exit;
  Result := FileExists(ScriptName) and
    Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + ScriptName +
      '" -StopOnly -InstallRoot "' + InstallDir + '"', InstallDir, SW_HIDE,
      ewWaitUntilTerminated, ExitCode);
  if Result then Result := ExitCode = 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if DirExists(ExpandConstant('{app}\.git')) or
     FileExists(ExpandConstant('{app}\native\main.cpp')) then begin
    Result := CustomMessage('SourceDirectory');
    Exit;
  end;
  ExtractTemporaryFile('stop-installed.ps1');
  if not StopInstalledApp(ExpandConstant('{tmp}\stop-installed.ps1'), ExpandConstant('{app}')) then
    Result := CustomMessage('StopFailure');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  CurrentValue, InstalledExe: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  if not StopInstalledApp(ExpandConstant('{app}\tools\restart-app.ps1'), ExpandConstant('{app}')) then
    RaiseException(CustomMessage('StopFailure'));
  InstalledExe := ExpandConstant('{app}\app\bin\DesktopVault.exe');
  { Remove only this installation's startup entry. Another portable copy may own it. }
  if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run',
    'DesktopVault', CurrentValue) and
    ((CompareText(Trim(CurrentValue), '"' + InstalledExe + '"') = 0) or
     (CompareText(Trim(CurrentValue), InstalledExe) = 0)) then
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'DesktopVault');
  { No UninstallDelete entry: data, backups and custom icons remain available. }
end;
