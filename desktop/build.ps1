param([switch]$Smoke, [switch]$Acceptance)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$out = '../artifacts/DangoPotPlayer'
if ($Acceptance) {
  if ($Smoke) { throw 'Smoke and Acceptance are mutually exclusive' }
  $out = '../.local/pot/installer/app'
}
if ($Smoke) { $out = "../.local/pot/test"; $flag="/define:SMOKE" }
$sdk = '../.local/pot/sdk'
$version = '1.0.3537.50'
New-Item -ItemType Directory -Force "$out/ui", '../.local/pot' | Out-Null
if (!(Test-Path "$sdk/lib/net462/Microsoft.Web.WebView2.Core.dll")) {
  $zip = '../.local/pot/sdk.zip'
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $zip
  if ((Get-FileHash $zip).Hash -ne '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA') { throw 'SDK checksum mismatch' }
  Expand-Archive $zip $sdk -Force
}
Copy-Item "$sdk/lib/net462/Microsoft.Web.WebView2.Core.dll","$sdk/lib/net462/Microsoft.Web.WebView2.WinForms.dll","$sdk/runtimes/win-x64/native/WebView2Loader.dll","$sdk/LICENSE.txt","$sdk/NOTICE.txt" $out
Remove-Item "$out/ui/popup.css","$out/ui/popup.js","$out/ui/view.js" -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$out/ui/dango" | Out-Null
Copy-Item ../companion/icons/dango-128.png,index.html,app.css,app.js,desktop.js,device.js,filename.js "$out/ui"
Copy-Item ../companion/repair.js "$out/ui"
Copy-Item ../docs/brand/dango-family/svg/*.svg "$out/ui/dango"
# Scope extension globals to this adapter. Leave the Chrome distribution untouched.
$worker = Get-Content ../companion/worker.js -Raw -Encoding UTF8
$source = Get-Content ../companion/popup-data.js -Raw -Encoding UTF8
"((chrome, fetch)=>{(function(){ $worker })(); $source })(desktopChrome, catalogFetch);" | Set-Content "$out/ui/shared.js" -Encoding UTF8
# Version and the public half of the update key. Without a key the client never updates itself.
$release = (Get-Content version.txt -Raw).Trim()
if ($release -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version.txt' }
$keyFile = if ($Acceptance) { '../.local/pot/test-update-key.xml' } else { 'update-key.xml' }
$key = if (Test-Path $keyFile) { (Get-Content $keyFile -Raw).Trim() } else { Write-Warning "No $keyFile, automatic updates are off"; '' }
if ($key -match '<(D|P|Q)>') { throw 'update-key.xml must not contain the private key' }
$buildFile = '..\.local\pot\Build.cs'
"static class Build { public const string Version=`"$release`"; public static readonly string UpdateKey=`"$key`"; }" | Set-Content $buildFile -Encoding UTF8
$sourceFile = 'App.cs'
if ($Acceptance) {
  # Separate loopback-only output, profile and mutex for local acceptance.
  $sourceFile = '..\.local\pot\installer\Acceptance.cs'
  $origin = 'http://127.0.0.1:5287'
  $text = (Get-Content App.cs -Raw -Encoding UTF8).Replace('https://dangonote.com',$origin).Replace('DangoPotPlayer','DangoPotPlayerAccept5287')
  # Same bytes in Windows PowerShell 5.1 and PowerShell 7.
  [IO.File]::WriteAllText([IO.Path]::GetFullPath("$PSScriptRoot/$sourceFile"), $text, [Text.UTF8Encoding]::new($true))
  foreach ($part in @('ui/index.html','ui/app.js','ui/shared.js')) {
    (Get-Content "$out/$part" -Raw -Encoding UTF8).Replace('https://dangonote.com',$origin) |
      Set-Content "$out/$part" -Encoding UTF8
  }
}
& "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo $flag /target:winexe /platform:x64 /codepage:65001 /r:System.Web.Extensions.dll /r:System.Net.Http.dll /r:System.Security.dll "/r:$out/Microsoft.Web.WebView2.Core.dll" "/r:$out/Microsoft.Web.WebView2.WinForms.dll" "/out:$out/Dango.exe" $sourceFile Player.cs Update.cs $buildFile
if ($Smoke) { New-Item -ItemType Directory -Force "$out/mock" | Out-Null; Copy-Item mock.html "$out/mock/index.html"; Copy-Item smoke.js "$out/ui"; Add-Content "$out/ui/index.html" '<script src="smoke.js"></script>' }
if ($LASTEXITCODE) { throw 'Build failed' }
Copy-Item README.md "$out/README.md"
