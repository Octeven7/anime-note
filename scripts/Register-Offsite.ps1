param([Parameter(Mandatory)][string]$Root)
$ErrorActionPreference='Stop'
if($Root -notmatch '^[A-Za-z]:\\[\w-]+$'){throw 'Invalid backup root'}
$runner=Join-Path $Root 'scripts\Offsite.ps1'
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
& $ps -NoProfile -NonInteractive -File $runner -Action check
if($LASTEXITCODE){throw 'Complete a successful first backup before scheduling'}
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 30)
$login=New-ScheduledTaskTrigger -AtLogOn -User $user
$login.Delay='PT2M'
$triggers=@($login)
# Absolute UTC times track the server's 04:00 Asia/Shanghai even across local DST changes.
foreach($hour in 20,2,8,14){
 $trigger=New-ScheduledTaskTrigger -Daily -At '12:00'
 $trigger.StartBoundary=[datetime]::UtcNow.Date.AddHours($hour).AddMinutes(30).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
 $triggers+=$trigger
}
$name='DangoNote-Offsite'
$action=New-ScheduledTaskAction -Execute $ps -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$runner+'" -Action pull -Notify') -WorkingDirectory $Root
$task=Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Description 'DangoNote verified encrypted daily backup. Logged-in user only.'
$task | Select-Object TaskName,State
