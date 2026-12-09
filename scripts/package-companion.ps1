param([switch]$Check)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root 'companion'
$manifest = Get-Content -Raw (Join-Path $source 'manifest.json') | ConvertFrom-Json
$package = Join-Path $root "public/dango-companion-$($manifest.version).zip"

if (-not $Check) {
    Compress-Archive -Path (Join-Path $source '*') -DestinationPath $package -Force
}

$files = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File -Force) {
    $name = $file.FullName.Substring($source.Length + 1).Replace('\', '/')
    $files[$name] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
}
$archive = [System.IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($entry in $archive.Entries) {
        if (-not $entry.Name) { continue }
        $name = $entry.FullName.Replace('\', '/')
        if (-not $files.ContainsKey($name)) { throw "Unexpected ZIP entry: $name" }
        $stream = $entry.Open()
        try {
            $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash
        } finally {
            $stream.Dispose()
        }
        if ($hash -cne $files[$name]) { throw "ZIP entry differs from source: $name" }
        [void]$files.Remove($name)
    }
    if ($files.Count) { throw "Missing ZIP entries: $($files.Keys -join ', ')" }
} finally {
    $archive.Dispose()
}
Write-Output "Verified $package against companion/"
