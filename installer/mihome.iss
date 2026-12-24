; SPDX-License-Identifier: GPL-3.0-or-later
#ifndef AppVersion
  #define AppVersion "2.3.1.1"
#endif
#ifndef RepoRoot
  #define RepoRoot ".."
#endif
#ifndef InstallerId
  #define InstallerId "D87D24B5-E35E-42A7-879C-00D01A9E52D9"
#endif
#ifndef DisplayName
  #define DisplayName "MiHome-Windows"
#endif
#ifndef OutputName
  #define OutputName "MiHome-Windows-" + AppVersion + "-Setup-x64"
#endif
#ifndef OutputDirectory
  #define OutputDirectory "release"
#endif
#ifndef BuildDirectory
  #define BuildDirectory "release"
#endif
#ifndef BuildIcon
  #define BuildIcon "dist-electron\app-icon-" + AppVersion + ".ico"
#endif
#define AppExe "MiHome-Windows.exe"
#ifndef ShortcutPrograms
  #define ShortcutPrograms "{autoprograms}"
#endif
#ifndef ShortcutDesktop
  #define ShortcutDesktop "{autodesktop}"
#endif

[Setup]
AppId={{{#InstallerId}}
AppName={#DisplayName}
AppVersion={#AppVersion}
AppPublisher=MiHome-Windows contributors
VersionInfoVersion={#AppVersion}
VersionInfoDescription=MiHome-Windows Setup
VersionInfoCopyright=GPL-3.0-or-later
SourceDir={#RepoRoot}
LicenseFile=LICENSE
DefaultDirName={localappdata}\Programs\MiHome-Windows
DefaultGroupName={#DisplayName}
DisableDirPage=no
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDirectory}
OutputBaseFilename={#OutputName}
SetupIconFile={#BuildIcon}
UninstallDisplayIcon={app}\resources\app-icon-{#AppVersion}.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
CloseApplicationsFilter=*.exe,*.dll
RestartApplications=no
SetupLogging=yes

[Languages]
Name: "chinesesimp"; MessagesFile: "installer\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#BuildDirectory}\win-unpacked\*"; DestDir: "{app}"; Excludes: "\settings-backups\*,\Backup\*"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "LICENSE"; DestDir: "{app}"; Flags: ignoreversion
Source: "INSTALLER.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{#ShortcutPrograms}\{#DisplayName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; IconFilename: "{app}\resources\app-icon-{#AppVersion}.ico"; IconIndex: 0; AppUserModelID: "MiHome.Windows.Desktop"
Name: "{#ShortcutDesktop}\{#DisplayName}"; Filename: "{app}\{#AppExe}"; WorkingDir: "{app}"; IconFilename: "{app}\resources\app-icon-{#AppVersion}.ico"; IconIndex: 0; AppUserModelID: "MiHome.Windows.Desktop"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#DisplayName}}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent unchecked

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\resources\camera\network.ps1"" -Mode Remove"; Flags: runhidden waituntilterminated; RunOnceId: "CameraNetwork"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
  Started: Boolean;
  MessageText: String;
begin
  if CurStep <> ssPostInstall then Exit;
  Started := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
    ExpandConstant('{app}\resources\camera\network.ps1') + '"',
    ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if Started and (ResultCode = 0) then Exit;
  Log('Camera network authorization failed (code ' + IntToStr(ResultCode) + ').');
  if ActiveLanguage = 'chinesesimp' then
    MessageText := '摄像头局域网授权未完成。应用已安装，其他功能仍可使用。需要观看摄像头时，可在安防页重新授权。'
  else
    MessageText := 'Camera local network authorization was not completed. The app is installed. You can retry authorization on the Security page.';
  if not WizardSilent then MsgBox(MessageText, mbInformation, MB_OK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Command, Executable, QuotedExecutable: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    if RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run',
      'MiHome-Windows', Command) then
    begin
      Executable := ExpandConstant('{app}\{#AppExe}');
      QuotedExecutable := '"' + Executable + '"';
      if (CompareText(Trim(Command), Executable) = 0) or
         (CompareText(Trim(Command), QuotedExecutable) = 0) or
         (CompareText(Trim(Command), Executable + ' --start-minimized') = 0) or
         (CompareText(Trim(Command), QuotedExecutable + ' --start-minimized') = 0) or
         (CompareText(Trim(Command), Executable + ' --start-minimized --windows-login') = 0) or
         (CompareText(Trim(Command), QuotedExecutable + ' --start-minimized --windows-login') = 0) then
        RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'MiHome-Windows');
    end;
  end;
end;
