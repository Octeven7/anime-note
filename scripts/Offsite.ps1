param([ValidateSet('pull','recover','check')][string]$Action='pull',[string]$Archive,[string]$Target,[switch]$Notify)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
Add-Type -AssemblyName System.Security
# Only these fixed labels can reach the popup, task history or failure file.
$labels=@{
  BUSY = '已有备份任务运行或旧锁仍在使用。请稍后重试，不要手动删锁。'
  CONNECTION = '无法读取服务器日备信息。请检查网络和 SSH 连接权限。'
  TRANSFER = '备份传输中断，本次下载未完成。请检查网络后重试。'
  STALE = '最近一次日备距今已超过 26 小时，请检查每日备份和拉取任务。'
  CLOCK = '日备时间无效或超前，请核对电脑与服务器的时间。'
  SOURCE = '服务器日备标记缺失、变更或倒退，请核对来源。'
  CHECKSUM = '下载内容与服务器标记不符，本次副本未通过校验。'
  ARCHIVE = '本机副本校验失败。请保留现有文件，核查磁盘和加密密钥。'
  MISSING = '找不到上次成功保存的本机副本，请核对备份目录。'
  SPACE = '本机备份盘剩余空间不足，请腾出空间后重试。'
  ACCESS = '本机文件权限或路径异常，请检查受保护的备份目录。'
  KEY = '无法解锁本机备份密钥，请使用原 Windows 账号。'
  STATUS = '无法读取或更新备份状态记录，请核对任务与备份目录。'
  CONFIG = '无法读取备份配置或启动备份程序。'
  UNKNOWN = '备份检查未完成，原因尚未确定，请核对任务记录。'
}
$guard=[Threading.Mutex]::new($false,'Local\DangoNoteOffsiteV1')
$owned=$false
$reason='UNKNOWN'
try {
  try { $owned=$guard.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
  if (!$owned) { $reason='BUSY'; throw 'Busy' }
  if ($Action -eq 'check') {
    $reason='STATUS'
    $last=Get-Content -LiteralPath 'success.json' -Raw | ConvertFrom-Json
    if (!$last.mtime -or !$last.size) { throw 'Invalid report' }
    $age=[datetimeoffset]::UtcNow - [datetimeoffset]$last.mtime
    if ($age.TotalHours -gt 26) { $reason='STALE'; throw 'Expired' }
    if ($age.TotalMinutes -lt -5) { $reason='CLOCK'; throw 'Clock' }
    $files=@(Get-ChildItem -LiteralPath 'vault' -File -Filter '*.dnb' |
      Where-Object { $_.Name -cmatch '^daily-\d{8}-\d{6}\.sqlite\.[a-f0-9]{64}\.dnb$' } |
      Sort-Object Name -Descending)
    if ($files.Count -eq 0 -or ($last.daily -and !$files[0].Name.StartsWith($last.daily+'.'))) {
      $reason='MISSING'; throw 'Missing'
    }
    if (($files[0].Attributes -band [IO.FileAttributes]::ReparsePoint) -or $files[0].Length -ne ([long]$last.size+28)) {
      $reason='ARCHIVE'; throw 'Invalid size'
    }
    $last
    return
  }
  if ($Action -eq 'pull') {
    # Upgrade only. The old Node writer held this zero-byte file open for writing.
    # Share only deletion, so opening fails as long as a legacy writer is alive.
    $legacy=Join-Path $root 'vault\.collect.lock'
    $reason='ACCESS'
    if (Test-Path -LiteralPath $legacy) {
      $item=Get-Item -LiteralPath $legacy -Force
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe marker' }
      try { $stream=[IO.File]::Open($legacy,'Open','Read','Delete') }
      catch [IO.IOException] { $reason='BUSY'; throw }
      try {
        if ($stream.Length -ne 0) { throw 'Unexpected marker' }
        [IO.File]::Delete($legacy)
      } finally { $stream.Dispose() }
    }
  }
  $reason='CONFIG'
  $node=(Get-Content -LiteralPath 'source.json' -Raw | ConvertFrom-Json).node
  $reason='KEY'
  $bytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes((Join-Path $root 'key.dpapi')),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  if ($Action -eq 'recover' -and (!$Archive -or !$Target -or $Target -notmatch '^[A-Za-z]:\\')) { throw 'Specify archive name and absolute new target path' }
  $reason='CONFIG'
  $output=[Convert]::ToBase64String($bytes) | & $node 'scripts/offsite-pull.mjs' $Action $Archive $Target
  $exitCode=$LASTEXITCODE
  if (!$output) { throw 'No report' }
  $report=$output | ConvertFrom-Json
  if ($exitCode -ne 0 -or $report.error) {
    $reason='UNKNOWN'
    if ($report.error -is [string] -and $labels.ContainsKey($report.error)) { $reason=$report.error }
    throw 'Failed'
  }
  if ($Action -eq 'pull') {
    $reason='STATUS'
    if (!$report.mtime -or !$report.count -or !$report.size -or $report.daily -notmatch '^daily-\d{8}-\d{6}\.sqlite$') { throw 'Invalid report' }
    $state=Join-Path $root 'success.json'
    $pending=Join-Path $root 'success.pending'
    [IO.File]::WriteAllText($pending,$output)
    if ([IO.File]::Exists($state)) { [IO.File]::Replace($pending,$state,(Join-Path $root 'success.previous')) }
    else { [IO.File]::Move($pending,$state) }
  }
  $output
} catch {
  if ($Action -eq 'recover') {
    if ($reason -eq 'UNKNOWN') { throw 'Recovery failed. Check the archive, database version and new target path.' }
    throw
  }
  $message=$labels[$reason]
  try { [IO.File]::WriteAllText((Join-Path $root 'last-failure.txt'),[datetimeoffset]::UtcNow.ToString('o')+" $Action $reason") }
  catch { Write-Warning 'Cannot save backup status' }
  if ($Notify) {
    $msg=New-Object -ComObject WScript.Shell
    $null=$msg.Popup("$message ($reason)",60,'团子手记备份',48)
  }
  throw "$message ($reason)"
} finally {
  if ($bytes) { [array]::Clear($bytes,0,$bytes.Length) }
  if ($owned) { $guard.ReleaseMutex() }
  $guard.Dispose()
}
