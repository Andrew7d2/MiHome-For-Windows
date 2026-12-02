param(
  [ValidateSet('Check', 'Allow', 'Remove')][string]$Mode = 'Allow',
  [string]$InstallDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..')),
  [switch]$Elevated
)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
try {
  $taskRoot = (Resolve-Path -LiteralPath $InstallDirectory).Path
  $taskPrograms = @(
    (Join-Path $taskRoot 'MiHome-Windows.exe'),
    (Join-Path $taskRoot 'resources\camera\go2rtc.exe')
  )
  foreach ($taskProgram in $taskPrograms) {
    if (-not (Test-Path -LiteralPath $taskProgram -PathType Leaf)) { exit 22 }
  }
  if ((Get-FileHash -LiteralPath $taskPrograms[1] -Algorithm SHA256).Hash -ine '6320f5e76d6a3d023464739a2a10470e4ad3e13c333f938be53a75e8dd6d513b') { exit 22 }
  Import-Module NetSecurity -ErrorAction Stop
  $taskGroup = 'MiHome-Windows.Camera.v2'
  $taskExisting = @(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop)
  $taskPlans = @()
  foreach ($taskProgram in $taskPrograms) {
    $taskHasher = [Security.Cryptography.SHA256]::Create()
    try { $taskHash = ([BitConverter]::ToString($taskHasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($taskProgram.ToLowerInvariant())))).Replace('-', '').ToLowerInvariant() }
    finally { $taskHasher.Dispose() }
    $taskName = 'MiHome-Windows.Camera.Local.' + $taskHash
    $taskRules = @($taskExisting | Where-Object { $_.Name -ceq $taskName })
    if ($taskRules.Count -gt 1) { exit 21 }
    if ($taskRules.Count -eq 1) {
      $taskRule = $taskRules[0]
      $taskApps = @(Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
      $taskAddresses = @(Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
      $taskPorts = @(Get-NetFirewallPortFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
      if ($taskApps.Count -ne 1 -or $taskAddresses.Count -ne 1 -or $taskPorts.Count -ne 1) { exit 21 }
      if ([string]$taskRule.Group -cne $taskGroup -or [string]$taskRule.Direction -ne 'Inbound' -or [string]$taskRule.Action -ne 'Allow' -or [string]$taskRule.Profile -ne 'Any' -or [string]$taskRule.EdgeTraversalPolicy -ne 'Block') { exit 21 }
      if ([string]$taskApps[0].Program -ine $taskProgram -or @($taskAddresses[0].RemoteAddress).Count -ne 1 -or [string]$taskAddresses[0].RemoteAddress -ne 'LocalSubnet') { exit 21 }
      if ([string]$taskPorts[0].Protocol -notin @('UDP', '17') -or [string]$taskPorts[0].LocalPort -ne 'Any' -or [string]$taskPorts[0].RemotePort -ne 'Any') { exit 21 }
      if ($Mode -ne 'Remove' -and [string]$taskRule.Enabled -ne 'True') { exit 21 }
    }
    $taskPlans += [pscustomobject]@{ Name = $taskName; Program = $taskProgram; Rule = $taskRules | Select-Object -First 1 }
  }
  $taskChanges = @($taskPlans | Where-Object { if ($Mode -eq 'Remove') { $null -ne $_.Rule } else { $null -eq $_.Rule } })
  if ($taskChanges.Count -eq 0) { exit 0 }
  if ($Mode -eq 'Check') { exit 10 }
  $taskAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $taskAdmin) {
    if ($Elevated) { exit 23 }
    $taskScriptPath = $PSCommandPath.Replace("'", "''")
    $taskScriptHash = (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash
    $taskQuotedRoot = $taskRoot.Replace("'", "''")
    $taskCommand = @"
`$ErrorActionPreference = 'Stop'
try {
  `$taskBytes = [IO.File]::ReadAllBytes('$taskScriptPath')
  `$taskHasher = [Security.Cryptography.SHA256]::Create()
  try { `$taskHash = ([BitConverter]::ToString(`$taskHasher.ComputeHash(`$taskBytes))).Replace('-', '') } finally { `$taskHasher.Dispose() }
  if (`$taskHash -cne '$taskScriptHash') { exit 22 }
  & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString(`$taskBytes))) -Mode '$Mode' -InstallDirectory '$taskQuotedRoot' -Elevated
} catch { exit 23 }
"@
    $taskEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($taskCommand))
    try {
      $taskChild = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $taskEncoded)
      exit $taskChild.ExitCode
    } catch {
      if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 20 }
      exit 23
    }
  }
  foreach ($taskPlan in $taskChanges) {
    if ($Mode -eq 'Remove') {
      Remove-NetFirewallRule -InputObject $taskPlan.Rule -ErrorAction Stop
    } else {
      New-NetFirewallRule -PolicyStore PersistentStore -Name $taskPlan.Name -DisplayName 'MiHome-Windows camera' -Group $taskGroup -Direction Inbound -Action Allow -Enabled True -Profile Any -EdgeTraversalPolicy Block -Protocol UDP -Program $taskPlan.Program -RemoteAddress LocalSubnet -ErrorAction Stop | Out-Null
    }
  }
  exit 0
} catch { exit 23 }
