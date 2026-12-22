// 贴纸风安装界面。标题画在背景图里，控件按 596x432 的设计稿换算。
var ReadyText, ReadyHint: TNewStaticText;
function PX(X: Integer): Integer;
begin
  Result := X * WizardForm.ClientWidth div 596;
end;
function PY(Y: Integer): Integer;
begin
  Result := Y * WizardForm.ClientHeight div 432;
end;
procedure Place(C: TControl; X, Y, W, H: Integer);
begin
  C.SetBounds(PX(X), PY(Y), PX(W), PY(H));
end;
procedure Ink(F: TFont; Size: Integer; Color: TColor);
begin
  F.Name := 'Microsoft YaHei UI';
  F.Size := Size;
  F.Color := Color;
end;
procedure Backdrop(Name: String);
var Images: TArrayOfGraphic;
begin
  if WizardSilent and IsUpdate and (ExpandConstant('{param:RELAUNCH|0}') <> '1') then Exit;
  ExtractTemporaryFile(Name);
  SetArrayLength(Images, 1);
  Images[0] := TPngImage.Create;
  try
    Images[0].LoadFromFile(ExpandConstant('{tmp}\') + Name);
    WizardSetBackImage(Images, True, False, 255);
  finally
    Images[0].Free;
  end;
end;
function Status(Ok: Boolean; Missing: String): String;
begin
  if Ok then Result := '已就绪' else Result := Missing;
end;
procedure InitializeWizard;
var Capture: String;
begin
  with WizardForm do begin
    MainPanel.Visible := False;
    InnerNotebook.SetBounds(0, 0, ClientWidth, PY(368));
    OuterNotebook.SetBounds(0, 0, ClientWidth, PY(368));
    ReadyMemo.Visible := False;
    ReadyLabel.Visible := False;
    WizardBitmapImage2.Visible := False;
    FinishedHeadingLabel.Visible := False;
    Place(StatusLabel, 250, 150, 302, 22);
    Place(ProgressGauge, 250, 180, 302, 14);
    Place(FilenameLabel, 250, 204, 302, 40);
    FilenameLabel.Visible := False;
    Ink(StatusLabel.Font, 10, $40231F);
    PreparingLabel.WordWrap := True;
    Place(PreparingLabel, 250, 104, 302, 120);
    Ink(PreparingLabel.Font, 10, $40231F);
    Ink(FinishedLabel.Font, 10, $40231F);
    Ink(RunList.Font, 10, $40231F);
  end;
  ReadyText := TNewStaticText.Create(WizardForm);
  ReadyText.Parent := WizardForm.ReadyLabel.Parent;
  ReadyText.AutoSize := False;
  ReadyText.WordWrap := True;
  Place(ReadyText, 250, 96, 302, 70);
  Ink(ReadyText.Font, 10, $40231F);
  ReadyText.Caption := '用 PotPlayer 看番时，按一下' + #13#10 + 'Alt + Shift + D，这一刻就记成了名场面。';
  ReadyHint := TNewStaticText.Create(WizardForm);
  ReadyHint.Parent := ReadyText.Parent;
  ReadyHint.AutoSize := False;
  ReadyHint.WordWrap := True;
  Place(ReadyHint, 250, 172, 302, 180);
  Ink(ReadyHint.Font, 9, $78504A);
#ifdef Production
  Capture := Status(FileExists(ExpandConstant('{param:DIR|{localappdata}\Programs\{#AppKey}}\ffmpeg.exe')), '需联网下载，约 100 MB');
#else
  Capture := '已内置';
#endif
  ReadyHint.Caption := '截图组件　' + Capture + #13#10 +
    '.NET 组件　' + Status(HasNet, '需联网安装，可能要重启') + #13#10 +
    '界面组件　' + Status(HasWebView, '需联网安装') + #13#10#13#10 +
    '旧版不用卸载，直接覆盖，没同步的记录会保留。' + #13#10 +
    '需要先装好 PotPlayer。' + #13#10#13#10 + '{#SiteLine}　{#Version}';
end;
procedure CurPageChanged(Page: Integer);
begin
  if (Page = wpPreparing) or (Page = wpInstalling) then Backdrop('work.png');
  if Page = wpInstalling then WizardForm.StatusLabel.Caption := '马上就好…';
  if Page = wpFinished then begin
    Backdrop('done.png');
    WizardForm.FinishedLabel.Caption := '团子陪看装好了。' + #13#10#13#10 +
      '在 PotPlayer 里打开一集，按 Alt + Shift + D 记下第一张名场面吧。' + #13#10#13#10 +
      '以后有新版会自动更新。';
    // Setup lays this page out again when it opens.
    Place(WizardForm.FinishedLabel, 250, 104, 302, 160);
    Place(WizardForm.RunList, 248, 290, 302, 40);
    WizardForm.RunList.BringToFront;
  end;
end;
