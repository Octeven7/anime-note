param([switch]$Production, [string]$FFRoot, [string]$Compiler)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$cache = "$root\.local\pot\installer"
$version = (Get-Content "$root\desktop\version.txt" -Raw).Trim()
if ($Production -and !(Test-Path "$root\desktop\update-key.xml")) { throw 'Run "node desktop/installer/release.mjs new-key" first: a release without update-key.xml can never update itself' }
New-Item -ItemType Directory -Force $cache | Out-Null
if (!$Compiler) { $Compiler = "$cache\inno6\ISCC.exe" }
if (!$Production -and !$FFRoot) {
  $FFRoot = (Get-Item "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\Gyan.FFmpeg_*\ffmpeg-9.0.2-full_build" | Select-Object -First 1).FullName
}
function Assert-FileHash($Path, $Expected) {
  if ((Get-FileHash -LiteralPath $Path).Hash -ne $Expected) { throw "Unexpected file: $Path" }
}
function Get-MicrosoftInstaller($Name, $Link) {
  $file = "$cache\$Name.exe"
  if (!(Test-Path $file)) { Invoke-WebRequest "https://go.microsoft.com/fwlink/?linkid=$Link" -OutFile $file }
  $signature = Get-AuthenticodeSignature $file
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Microsoft Corporation,*') {
    throw "Invalid Microsoft signature: $file"
  }
  return (Get-FileHash $file).Hash
}
if (!$Production) { Assert-FileHash "$FFRoot\bin\ffmpeg.exe" '589E50B766D251AFDF181DD664D40BD94407E200B019989FD7468C7D118A28D0' }
$web = Get-MicrosoftInstaller 'webview2' 2124703
$net = Get-MicrosoftInstaller 'net48' 2085155
$lang = "$cache\ChineseSimplified.isl"
if (!(Test-Path $lang)) {
  Invoke-WebRequest 'https://raw.githubusercontent.com/jrsoftware/issrc/refs/heads/main/Files/Languages/ChineseSimplified.isl' -OutFile $lang
}
Assert-FileHash $lang 'E0B0B350E2245F3C5E65586DFE43D574F6E7F06F2261149ABA284954B3FC9A8D'
& "$root\desktop\build.ps1" -Acceptance:(!$Production)
if ($LASTEXITCODE) { throw 'Client build failed' }
# ICO directory with the existing 128px PNG payload.
$png = [IO.File]::ReadAllBytes("$root\companion\icons\dango-128.png")
$ico = [byte[]](0,0,1,0,1,0,128,128,0,0,1,0,32,0) + [BitConverter]::GetBytes($png.Length) + [BitConverter]::GetBytes([int]22) + $png
[IO.File]::WriteAllBytes("$cache\Dango.ico", $ico)
if ($Production) {
  & $Compiler /Qp "/DVersion=$version" "/DWebHash=$web" "/DNetHash=$net" "$PSScriptRoot\production.iss"
  if ($LASTEXITCODE) { throw 'Setup build failed' }
  Get-FileHash "$root\artifacts\Dango-Setup-$version-x64.exe"
  exit
}
& $Compiler /Qp "/DFFRoot=$FFRoot" "/DVersion=$version" "/DWebHash=$web" "/DNetHash=$net" "$PSScriptRoot\acceptance.iss"
if ($LASTEXITCODE) { throw 'Setup build failed' }
Get-FileHash "$root\artifacts\Dango-Setup-$version-local-x64.exe"
