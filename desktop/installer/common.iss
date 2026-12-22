; Shared by production.iss and acceptance.iss.
; Expects: Version, Product, AppKey, AppFiles, OutName, NetHash, WebHash, SiteLine, Notes. FFRoot bundles FFmpeg.
#define Cache "..\..\.local\pot\installer"
[Setup]
AppId={#AppKey}
AppName={#Product}
AppVersion={#Version}
VersionInfoVersion={#Version}
AppPublisher=团子手记
AppMutex=Local\{#AppKey}
DefaultDirName={localappdata}\Programs\{#AppKey}
UninstallDisplayIcon={app}\Dango.ico
SetupIconFile={#Cache}\Dango.ico
OutputDir=..\..\artifacts
OutputBaseFilename={#OutName}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern light hidebevels
WizardBackColor=#f2f6ff
WizardBackImageFile=art\ready.png
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=no
RestartApplications=no
SetupLogging=no
#ifdef Production
ArchiveExtraction=full
#endif
[Languages]
Name: "zh"; MessagesFile: "{#Cache}\ChineseSimplified.isl"
[Files]
Source: "art\work.png"; Flags: dontcopy
Source: "art\done.png"; Flags: dontcopy
Source: "{#Cache}\net48.exe"; Flags: dontcopy
Source: "{#Cache}\webview2.exe"; Flags: dontcopy
Source: "{#AppFiles}\Dango.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFiles}\Microsoft.Web.WebView2.*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFiles}\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFiles}\*.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFiles}\ui\*"; DestDir: "{app}\ui"; Flags: ignoreversion recursesubdirs
Source: "{#Cache}\Dango.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#AppFiles}\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Notes}"; DestDir: "{app}"; Flags: ignoreversion
#ifdef FFRoot
Source: "{#FFRoot}\LICENSE"; DestDir: "{app}"; DestName: "FFmpeg-LICENSE.txt"; Flags: ignoreversion
Source: "{#FFRoot}\bin\ffmpeg.exe"; DestDir: "{app}"; Flags: ignoreversion
#endif
#ifdef Production
Source: "{tmp}\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe"; DestDir: "{app}"; Flags: external ignoreversion skipifsourcedoesntexist; ExternalSize: 110000000
Source: "{tmp}\ffmpeg-9.0.2-essentials_build\LICENSE"; DestDir: "{app}"; DestName: "FFmpeg-LICENSE.txt"; Flags: external ignoreversion skipifsourcedoesntexist
#endif
[Icons]
; An update leaves the desktop alone if the user removed the shortcut.
Name: "{userdesktop}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"; Check: not IsUpdate
Name: "{userprograms}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"
[Run]
Filename: "{app}\Dango.exe"; WorkingDir: "{app}"; Description: "打开团子陪看"; Flags: nowait postinstall skipifsilent
[Code]
function IsUpdate: Boolean;
begin
  Result := ExpandConstant('{param:UPDATE|0}') = '1';
end;
#include "prereqs.iss"
#include "look.iss"
function OpenProcess(Access: Cardinal; Inherit: Boolean; Pid: Cardinal): THandle; external 'OpenProcess@kernel32.dll stdcall';
function WaitForSingleObject(Handle: THandle; Ms: Cardinal): Cardinal; external 'WaitForSingleObject@kernel32.dll stdcall';
function OpenEvent(Access: Cardinal; Inherit: Boolean; Name: String): THandle; external 'OpenEventW@kernel32.dll stdcall';
function CreateEvent(Security: Cardinal; Manual, Initial: Boolean; Name: String): THandle; external 'CreateEventW@kernel32.dll stdcall';
function SetEvent(Handle: THandle): Boolean; external 'SetEvent@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): Boolean; external 'CloseHandle@kernel32.dll stdcall';
var Reopen: THandle;
function InitializeSetup: Boolean;
var Handle: THandle; Pid: Integer;
begin
  Result := True;
  if not IsUpdate then Exit;
  // While this mutex exists a client only asks to be opened later, then leaves.
  Reopen := CreateEvent(0, True, False, 'Local\{#AppKey}Reopen');
  CreateMutex('Local\{#AppKey}Updating');
  Handle := OpenEvent(2, False, 'Local\{#AppKey}Taken');
  if Handle <> 0 then begin
    SetEvent(Handle);
    CloseHandle(Handle);
  end;
  Pid := StrToIntDef(ExpandConstant('{param:PID|0}'), 0);
  if Pid = 0 then Exit;
  Handle := OpenProcess($100000, False, Pid);
  if Handle = 0 then Exit;
  if WaitForSingleObject(Handle, 20000) <> 0 then Result := False;
  CloseHandle(Handle);
end;
// 点了「现在更新」，或更新途中有人打开过客户端：不管装没装成都替用户打开。
procedure DeinitializeSetup;
var Exe: String; Code: Integer; Asked: Boolean;
begin
  Asked := (Reopen <> 0) and (WaitForSingleObject(Reopen, 0) = 0);
  if (ExpandConstant('{param:RELAUNCH|0}') <> '1') and not Asked then Exit;
  Exe := AddBackslash(ExpandConstant('{param:DIR}')) + 'Dango.exe';
  if FileExists(Exe) then Exec(Exe, '/updated', ExtractFilePath(Exe), SW_SHOWNORMAL, ewNoWait, Code);
end;
#ifdef Production
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Tmp: String;
begin
  Result := CheckRuntimes(NeedsRestart);
  // The 100 MB capture tool is still 9.0.2; replace this check when it changes.
  if (Result <> '') or IsUpdate or FileExists(ExpandConstant('{app}\ffmpeg.exe')) then Exit;
  Tmp := ExpandConstant('{tmp}');
  WizardForm.PreparingLabel.Caption := '正在下载截图组件 FFmpeg（约 100 MB），请稍候…';
  try
    DownloadTemporaryFile('https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip', 'screens.zip', '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba', nil);
    ExtractArchive(Tmp + '\screens.zip', Tmp, '', True, nil);
    if not FileExists(Tmp + '\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe') then RaiseException('未找到截图组件');
  except
    if SuppressibleMsgBox('截图组件下载或解压失败。可稍后重新安装或自行配置 FFmpeg。继续安装客户端吗？', mbConfirmation, MB_YESNO, IDNO) <> IDYES then Result := '请检查网络后重试。';
  end;
end;
#endif
