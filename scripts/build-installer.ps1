param(
  [string]$IsccPath = $env:ISCC_PATH,
  [string]$InstallerId,
  [string]$DisplayName,
  [string]$OutputName,
  [string]$OutputDirectory,
  [string]$ShortcutPrograms,
  [string]$ShortcutDesktop
)
$ErrorActionPreference = 'Stop'
$taskProject = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$taskPackage = Get-Content -LiteralPath (Join-Path $taskProject 'package.json') -Raw | ConvertFrom-Json
if (-not $IsccPath) {
  $taskCandidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 7\ISCC.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
  )
  $taskOnPath = Get-Command ISCC.exe -ErrorAction SilentlyContinue
  if ($taskOnPath) { $taskCandidates += $taskOnPath.Source }
  $taskInstalled = Get-ItemProperty @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  ) -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Inno Setup*' -and $_.InstallLocation }
  foreach ($taskInstallation in $taskInstalled) { $taskCandidates += Join-Path $taskInstallation.InstallLocation 'ISCC.exe' }
  $IsccPath = $taskCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $IsccPath -or -not (Test-Path -LiteralPath $IsccPath)) { throw 'Install Inno Setup 6/7 or set ISCC_PATH.' }
$brand = node (Join-Path $PSScriptRoot 'brand-config.cjs') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$taskExecutable = Join-Path $taskProject "$($brand.release)/win-unpacked/MiHome-Windows.exe"
if (-not (Test-Path -LiteralPath $taskExecutable)) { throw 'Run pnpm package:app before building the installer.' }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $taskProject $brand.release }
$taskArguments = @("/DAppVersion=$($taskPackage.releaseVersion)", "/DRepoRoot=$taskProject", "/DBuildDirectory=$($brand.release)", "/DBuildIcon=$($brand.electron)/app-icon-$($taskPackage.releaseVersion).ico")
foreach ($taskOption in @('InstallerId','DisplayName','OutputName','OutputDirectory','ShortcutPrograms','ShortcutDesktop')) {
  $taskValue = Get-Variable -Name $taskOption -ValueOnly
  if ($taskValue) { $taskArguments += "/D$taskOption=$taskValue" }
}
$taskArguments += (Join-Path $taskProject 'installer\mihome.iss')
& $IsccPath @taskArguments
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with code $LASTEXITCODE." }
