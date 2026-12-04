$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content -Raw -LiteralPath (Join-Path $project 'package.json') | ConvertFrom-Json).releaseVersion
if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Invalid releaseVersion.' }
$release = Join-Path $project 'release'
$prefix = "MiHome-Windows-$version"
$sha = [Security.Cryptography.SHA256]::Create()
try {
  $checksums = foreach ($name in @("$prefix-Setup-x64.exe", "$prefix-Source.zip")) {
    $stream = [IO.File]::OpenRead((Join-Path $release $name))
    try {
      $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
      "$hash  $name"
    } finally { $stream.Dispose() }
  }
} finally { $sha.Dispose() }
$path = Join-Path $release "$prefix-SHA256.txt"
[IO.File]::WriteAllLines($path, [string[]]$checksums, [Text.Encoding]::ASCII)
