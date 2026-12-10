param([switch]$Check)
$script = Join-Path $PSScriptRoot 'companion-packages.mjs'
if ($Check) { node $script --check } else { node $script }
exit $LASTEXITCODE
