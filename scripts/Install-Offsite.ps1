param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Source,[Parameter(Mandatory)][string]$Identity,[ValidateRange(1,3)][int]$Keep=2)
$ErrorActionPreference='Stop'
if($Root -notmatch '^[A-Za-z]:\\[\w-]+$' -or (Test-Path -LiteralPath $Root)){throw 'Use a new dedicated directory directly on a local drive'}
if($Source -notmatch '^[a-z][a-z0-9_-]*@[a-z0-9.-]+$' -or !(Test-Path -LiteralPath $Identity -PathType Leaf)){throw 'Check host and SSH identity path'}
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
Add-Type -AssemblyName System.Security
$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($owner)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
$null=New-Item -ItemType Directory -Path $Root
Set-Acl -LiteralPath $Root -AclObject $acl
$actual=Get-Acl -LiteralPath $Root
if(!$actual.AreAccessRulesProtected -or @($actual.Access).Count -ne 1 -or $actual.Access[0].IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $owner.Value){throw 'Private directory ACL not applied'}
foreach($dir in 'vault','server','scripts'){ $null=New-Item -ItemType Directory -Path (Join-Path $Root $dir) }
Copy-Item -LiteralPath "$PSScriptRoot/../server/db-backup.mjs" -Destination "$Root/server"
Copy-Item -LiteralPath "$PSScriptRoot/offsite.mjs","$PSScriptRoot/offsite-pull.mjs" -Destination "$Root/scripts"
[IO.File]::WriteAllText("$Root/scripts/Offsite.ps1",[IO.File]::ReadAllText("$PSScriptRoot/Offsite.ps1"),[Text.UTF8Encoding]::new($true))
@{host=$Source;identity=(Resolve-Path -LiteralPath $Identity).Path;node=$node;keep=$Keep} | ConvertTo-Json | Set-Content -LiteralPath "$Root/source.json" -Encoding UTF8
$key=New-Object byte[] 32
$rng=[Security.Cryptography.RandomNumberGenerator]::Create()
try {
 $rng.GetBytes($key)
 $sealed=[Security.Cryptography.ProtectedData]::Protect($key,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 [IO.File]::WriteAllBytes("$Root/key.dpapi",$sealed)
 $probe=[Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if([Convert]::ToBase64String($probe) -ne [Convert]::ToBase64String($key)){throw 'Key check failed'}
}finally{
 $rng.Dispose()
 [Array]::Clear($key,0,$key.Length)
 if($probe){[Array]::Clear($probe,0,$probe.Length)}
}
Write-Output 'Private backup directory and current-user key ready. No remote access or schedule yet.'
