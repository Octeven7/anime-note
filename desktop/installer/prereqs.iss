const
  WebKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
function HasNet: Boolean;
var Version: Cardinal;
begin
  Result := RegQueryDWordValue(HKLM32, 'SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full', 'Release', Version) and (Version >= 528040);
end;

function RegisteredWebView(Root: Integer): Boolean;
var Version: String; Parsed: Int64;
begin
  Result := RegQueryStringValue(Root, WebKey, 'pv', Version) and
    StrToVersion(Version, Parsed) and (Parsed <> 0);
end;

function HasWebView: Boolean;
begin
  Result := RegisteredWebView(HKLM32) or RegisteredWebView(HKCU);
end;

function RunDependency(IsNet: Boolean; var NeedsRestart: Boolean): String;
var Name, FileName, Path, Args, Expected: String; Code: Integer; Started: Boolean;
begin
  Result := '';
  if IsNet then begin
    Name := '.NET Framework 4.8';
    FileName := 'net48.exe';
    Expected := '{#NetHash}';
    Args := '/passive /norestart';
  end else begin
    Name := 'Microsoft Edge WebView2 Runtime';
    FileName := 'webview2.exe';
    Expected := '{#WebHash}';
    Args := '/silent /install';
  end;
  WizardForm.PreparingLabel.Caption := '正在从微软下载并安装 ' + Name + '，请保持网络连接…';
  Log('Installing ' + Name);
  ExtractTemporaryFile(FileName);
  Path := ExpandConstant('{tmp}\') + FileName;
  if CompareText(GetSHA256OfFile(Path), Expected) <> 0 then begin
    Result := Name + ' 安装文件校验失败，请重新下载安装包。';
    Exit;
  end;
  if IsNet then
    Started := ShellExec('runas', Path, Args, '', SW_SHOWNORMAL, ewWaitUntilTerminated, Code)
  else
    Started := Exec(Path, Args, '', SW_HIDE, ewWaitUntilTerminated, Code);
  Log(Name + ' result ' + IntToStr(Code));
  if Started and ((Code = 3010) or (Code = 1641)) then begin
    NeedsRestart := True;
    Result := '请重启 Windows 后再次运行安装程序。';
    Exit;
  end;
  if (not Started) or (IsNet and not HasNet) or ((not IsNet) and not HasWebView) then
    Result := Name + ' 未能安装。请检查网络和安装权限后重试。错误码 ' + IntToStr(Code);
end;

#ifdef Production
function CheckRuntimes(var NeedsRestart: Boolean): String;
#else
function PrepareToInstall(var NeedsRestart: Boolean): String;
#endif
begin
  Result := '';
  if HasNet then Log('Framework present') else Result := RunDependency(True, NeedsRestart);
  if Result <> '' then Exit;
  if HasWebView then Log('WebView2 present') else Result := RunDependency(False, NeedsRestart);
end;
