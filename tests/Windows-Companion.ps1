# Run from repo root on a Windows machine with PotPlayer, ffmpeg and the local WebView SDK.
param([string]$Player='C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe')
$ErrorActionPreference='Stop'
if(Get-Process -Name 'PotPlayer*','Dango' -ErrorAction SilentlyContinue){throw 'Close other players and Dango before running the isolated test'}
$base=(New-Item -ItemType Directory -Path ("artifacts/regression/pot-"+[guid]::NewGuid())).FullName
$profile=Join-Path $base 'webview'
$clip=Join-Path $base 'Regression 01.mp4'
$null=New-Item -ItemType Directory -Path $profile
ffmpeg.exe -loglevel error -f lavfi -i 'testsrc2=size=1920x1080:rate=12' -t 100 -an -c:v libx264 -preset ultrafast -crf 32 -pix_fmt yuv420p $clip
if($LASTEXITCODE){throw 'Video generation failed'}
foreach($rev in '2d22562','HEAD'){
 $stage=Join-Path $base $rev
 $null=New-Item -ItemType Directory -Path "$stage/.local/pot"
 git archive -o "$stage/source.zip" $rev desktop companion docs/brand/dango-family/svg
 if($LASTEXITCODE){throw 'Source archive failed'}
 [IO.Compression.ZipFile]::ExtractToDirectory("$stage/source.zip",$stage)
 Copy-Item -Recurse -LiteralPath '.local/pot/sdk' -Destination "$stage/.local/pot/"
 $file=Join-Path $stage 'desktop/App.cs'
 $src=[IO.File]::ReadAllText($file)
 if(!$src.Contains('Path.Combine(Root,"profile-"+Guid.NewGuid())')){throw 'Smoke profile override missing'}
 $src=$src.Replace('Path.Combine(Root,"profile-"+Guid.NewGuid())','@"'+$profile+'"').Replace('https://dangonote.com','http://127.0.0.1:1').Replace('DangoPotPlayer','DangoRegressionIsolated')
 [IO.File]::WriteAllText($file,$src,[Text.UTF8Encoding]::new($true))
 $smoke=Join-Path $stage 'desktop/smoke.js'
 $js=[IO.File]::ReadAllText($smoke)
 if($rev -eq '2d22562'){
 $js=$js.Substring(0,$js.IndexOf('    const extra ='))+@'
    await S.setFocus(false);
    log('PASS old persisted');
  } catch(e) {log('FAIL '+e.message)}
  await sleep(400);
  sendNative({type:'exit'});
})();
'@
 }else{
 $js=$js.Replace("    log('start');",@'
    log('start');
    await until(()=>data?.batches?.length===1,'upgrade sees batch');
    const legacy=data.batches[0];
    if(legacy.rows.length!==2||legacy.rows[0].text!=='test')throw Error('legacy description lost');
    for(const row of legacy.rows)await dimensions(row,'legacy image');
    await S.removeRow(legacy.id,legacy.rows[1].id);
    await S.removeRow(legacy.id,legacy.rows[0].id);
    await until(()=>!data.batches.length,'upgrade retained both images and text');
    await S.setFocus(false);
    pref.set('captureQuality',720);
    sendNative({type:'quality',value:720});
'@)
 }
 [IO.File]::WriteAllText($smoke,$js)
 & powershell.exe -NoProfile -File "$stage/desktop/build.ps1" -Smoke
 if($LASTEXITCODE){throw 'Test build failed'}
 $ui="$stage/.local/pot/test/ui"
 foreach($item in (Get-ChildItem -LiteralPath $ui -File | Where-Object Extension -in '.js','.html')){
 [IO.File]::WriteAllText($item.FullName,[IO.File]::ReadAllText($item.FullName).Replace('https://dangonote.com','http://127.0.0.1:1'))
 }
}
if(Get-Process -Name 'PotPlayer*','Dango' -ErrorAction SilentlyContinue){throw 'A real player started'}
$video=Start-Process -FilePath $Player -ArgumentList ('"'+$clip+'" /new /play') -WindowStyle Hidden -PassThru
try{
 Start-Sleep -Seconds 3
 if($video.HasExited){throw 'Test player exited'}
 foreach($rev in '2d22562','HEAD'){
 $testRoot="$base/$rev/.local/pot/test"
 $app=Start-Process -FilePath "$testRoot/Dango.exe" -WindowStyle Hidden -PassThru
 try{
 if(!$app.WaitForExit(55000)){throw "Host timeout $rev"}
 $log=Get-Content -LiteralPath "$testRoot/smoke.log" -Encoding UTF8
 $log
 if(($log -match '^FAIL') -or !($log -match '^(done|PASS old persisted)$')){throw "Smoke failed $rev"}
 }finally{if(!$app.HasExited){$null=$app.CloseMainWindow()}}
 Start-Sleep -Seconds 2
 }
}finally{
 if(!$video.HasExited){$null=$video.CloseMainWindow()}
}
Write-Output 'PASS Windows upgrade and smoke'
