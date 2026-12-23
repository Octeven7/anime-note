param([ValidateSet('pull','recover','check')][string]$Action='pull',[string]$Archive,[string]$Target,[switch]$Notify)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
Add-Type -AssemblyName System.Security
$guard=[Threading.Mutex]::new($false,'Local\DangoNoteOffsiteV1')
$owned=$false
try {
 try { $owned=$guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
 if (!$owned) { throw 'A backup is already running' }
 if ($Action -eq 'check') {
   $last=Get-Content -LiteralPath 'success.json' -Raw | ConvertFrom-Json
   if(([datetimeoffset]::UtcNow - [datetimeoffset]$last.mtime).TotalHours -gt 26){throw 'Stale daily snapshot'}
   if (!(Get-ChildItem -LiteralPath 'vault' -File -Filter '*.dnb')) {throw 'Missing local backup'}
   $last
   return
 }
 $node=(Get-Content -LiteralPath 'source.json' -Raw | ConvertFrom-Json).node
 $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes((Join-Path $root 'key.dpapi')),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if($Action -eq 'recover' -and (!$Archive -or !$Target -or $Target -notmatch '^[A-Za-z]:\\')){throw 'Specify archive name and absolute new target path'}
 $output=[Convert]::ToBase64String($bytes) | & $node 'scripts/offsite-pull.mjs' $Action $Archive $Target
 if ($LASTEXITCODE -ne 0 -or !$output){throw 'Backup command failed'}
 if ($Action -eq 'pull'){
   $report=$output | ConvertFrom-Json
   if(!$report.mtime -or !$report.count){throw 'Invalid report'}
   [IO.File]::WriteAllText((Join-Path $root 'success.json'),$output)
 }
 $output
} catch {
 if($Action -ne 'recover'){
   [IO.File]::WriteAllText((Join-Path $root 'last-failure.txt'),[datetimeoffset]::UtcNow.ToString('o')+' '+$Action)
   if($Notify){
     $msg=New-Object -ComObject WScript.Shell
     $null=$msg.Popup("团子手记本机备份失败或已过期。请检查网络和 $root 中的状态文件。",60,'团子手记备份',48)
   }
 }
 throw
} finally {
 if ($bytes) {[array]::Clear($bytes,0,$bytes.Length)}
 if ($owned) {$guard.ReleaseMutex()}
 $guard.Dispose()
}
