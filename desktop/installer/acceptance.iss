; Local QA only. No production URL or shared production profile.
#define Cache "..\..\.local\pot\installer"
#define Product "团子陪看 · 本地验收版"
[Setup]
AppId=DangoPotPlayerAccept5287
AppName={#Product}
AppVersion=0.3.7
AppPublisher=团子手记
AppMutex=Local\DangoPotPlayerAccept5287
DefaultDirName={localappdata}\Programs\DangoPotPlayerAccept5287
UninstallDisplayIcon={app}\Dango.ico
SetupIconFile={#Cache}\Dango.ico
OutputDir=..\..\artifacts
OutputBaseFilename=Dango-Setup-0.3.7-local-x64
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
Source: "{#Cache}\app\Dango.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\Microsoft.Web.WebView2.*.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\*.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\site.js"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\ui\*"; DestDir: "{app}\ui"; Flags: ignoreversion recursesubdirs
Source: "{#Cache}\Dango.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#Cache}\app\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "使用说明.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#FFRoot}\LICENSE"; DestDir: "{app}"; DestName: "FFmpeg-LICENSE.txt"; Flags: ignoreversion
Source: "{#FFRoot}\bin\ffmpeg.exe"; DestDir: "{app}"; Flags: ignoreversion
[Icons]
Name: "{userdesktop}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"
Name: "{userprograms}\{#Product}"; Filename: "{app}\Dango.exe"; IconFilename: "{app}\Dango.ico"; WorkingDir: "{app}"
[Run]
Filename: "{app}\Dango.exe"; WorkingDir: "{app}"; Description: "打开团子陪看"; Flags: nowait postinstall skipifsilent
[Code]
#include "prereqs.iss"
function UpdateReadyMemo(Space, NL, UserInfo, DirInfo, TypeInfo, ComponentsInfo, GroupInfo, TasksInfo: String): String;
begin
  Result := '本地验收版  ·  仅连接 127.0.0.1:5287' + NL +
    '请先启动本地验收站。需另有 PotPlayer。' + NL + NL +
    '视频截图    已内置完整 FFmpeg，无需配置 PATH' + NL;
  if HasNet then Result := Result + '.NET Framework    已就绪'
  else Result := Result + '.NET Framework 4.8    联网安装，可能需要管理员授权或重启';
  if HasWebView then Result := Result + NL + 'WebView2    已就绪'
  else Result := Result + NL + 'WebView2    从微软联网安装';
  Result := Result + NL + NL + '将为当前用户创建桌面和开始菜单快捷方式。' + NL + ExpandConstant('{app}');
end;
