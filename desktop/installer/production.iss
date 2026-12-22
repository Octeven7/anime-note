#define Cache "..\..\.local\pot\installer"
#define Product "团子陪看"
[Setup]
ArchiveExtraction=full
AppId=DangoPotPlayer
AppName={#Product}
AppVersion=0.3.8
AppPublisher=团子手记
AppMutex=Local\DangoPotPlayer
DefaultDirName={localappdata}\Programs\DangoPotPlayer
UninstallDisplayIcon={app}\Dango.ico
SetupIconFile={#Cache}\Dango.ico
OutputDir=..\..\artifacts
OutputBaseFilename=Dango-Setup-0.3.8-x64
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
WizardStyle=modern
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
Compression=lzma2/normal
SolidCompression=yes
CloseApplications=no
RestartApplications=no
SetupLogging=no
[Languages]
Name: "zh"; MessagesFile: "{#Cache}\ChineseSimplified.isl"
[Messages]
WizardReady=安装团子陪看
ReadyLabel1=在 PotPlayer 看番时，按 Alt+Shift+D 留下画面和随想。
ReadyLabel2b=点击「安装」后自动补齐缺失组件，已有组件将跳过。
[Files]
Source: "{#Cache}\net48.exe"; Flags: dontcopy
Source: "{#Cache}\webview2.exe"; Flags: dontcopy
Source: "..\..\artifacts\DangoPotPlayer\Dango.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\Microsoft.Web.WebView2.*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\*.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\site.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\ui\*"; DestDir: "{app}\ui"; Flags: ignoreversion recursesubdirs
Source: "{#Cache}\Dango.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\artifacts\DangoPotPlayer\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "正式版说明.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{tmp}\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe"; DestDir: "{app}"; Flags: external ignoreversion skipifsourcedoesntexist; ExternalSize: 110000000
Source: "{tmp}\ffmpeg-9.0.2-essentials_build\LICENSE"; DestDir: "{app}"; DestName: "FFmpeg-LICENSE.txt"; Flags: external ignoreversion skipifsourcedoesntexist
[Icons]
Name: "{userdesktop}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"
Name: "{userprograms}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"
[Run]
Filename: "{app}\Dango.exe"; WorkingDir: "{app}"; Description: "打开团子陪看"; Flags: nowait postinstall skipifsilent
[Code]
#define Production
#include "prereqs.iss"
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Tmp: String;
begin
  Result := CheckRuntimes(NeedsRestart);
  if Result <> '' then Exit;
  Tmp := ExpandConstant('{tmp}');
  WizardForm.PreparingLabel.Caption := '正在下载并验证 FFmpeg 截图组件，请稍候…';
  try
    DownloadTemporaryFile('https://github.com/GyanD/codexffmpeg/releases/download/9.0.2/ffmpeg-9.0.2-essentials_build.zip', 'screens.zip', '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba', nil);
    ExtractArchive(Tmp + '\screens.zip', Tmp, '', True, nil);
    if not FileExists(Tmp + '\ffmpeg-9.0.2-essentials_build\bin\ffmpeg.exe') then RaiseException('未找到截图组件');
  except
    if SuppressibleMsgBox('截图组件下载或解压失败。可稍后重新安装或自行配置 FFmpeg。继续安装客户端吗？', mbConfirmation, MB_YESNO, IDNO) <> IDYES then Result := '请检查网络后重试。';
  end;
end;
function UpdateReadyMemo(Space, NL, UserInfo, DirInfo, TypeInfo, ComponentsInfo, GroupInfo, TasksInfo: String): String;
begin
  Result := '正式版  ·  dangonote.com' + NL +
    '请先退出旧客户端，需另有 PotPlayer。' + NL + NL +
    '视频截图    从 GitHub 下载 FFmpeg 9.0.2（约 100 MB）' + NL;
  if HasNet then Result := Result + '.NET Framework    已就绪'
  else Result := Result + '.NET Framework 4.8    联网安装，可能需要管理员授权或重启';
  if HasWebView then Result := Result + NL + 'WebView2    已就绪'
  else Result := Result + NL + 'WebView2    从微软联网安装';
  Result := Result + NL + NL + '将为当前用户创建桌面和开始菜单快捷方式。' + NL + ExpandConstant('{app}');
end;
