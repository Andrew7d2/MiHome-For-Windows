param([switch]$Public)
$ErrorActionPreference = 'Stop'
if ($Public) { $env:MIHOME_BRAND = 'public' }
$brand = node (Join-Path $PSScriptRoot 'brand-config.cjs') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
pnpm package:app
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& (Join-Path $PSScriptRoot 'build-installer.ps1')
if ($brand.mode -eq 'public') {
  & (Join-Path $PSScriptRoot 'package-source.ps1')
  & (Join-Path $PSScriptRoot 'release-checksums.ps1')
}
