# 从固定源码和依赖构建安全修订版；不执行发布或推送。
param([string]$GoPath = 'go')
$ErrorActionPreference = 'Stop'
$taskProject = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$taskVersion = 'v1.10.0'
$taskSourceHash = '21066c897fd0c9bc855dd75b34ca46c7693c0fe41bdcf142a647085651605fd5'
$taskExecutableHash = '6320f5e76d6a3d023464739a2a10470e4ad3e13c333f938be53a75e8dd6d513b'
$taskGo = (Get-Command $GoPath -ErrorAction Stop).Source
if ((& $taskGo version) -ne 'go version go1.27.4 windows/amd64') { throw 'Use Go 1.27.4 for Windows amd64 to reproduce the pinned runtime.' }
$taskTempDirectory = Join-Path ([IO.Path]::GetTempPath()) ('mihome-camera-runtime-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $taskTempDirectory | Out-Null
$taskArchivePath = Join-Path $taskTempDirectory 'source.zip'
$taskSource = Join-Path $taskTempDirectory 'go2rtc-1.10.0'
$taskOutput = Join-Path $taskTempDirectory 'go2rtc.exe'
$taskVendor = Join-Path $taskProject 'vendor\go2rtc'
$taskEnvironment = @{}
foreach ($taskName in @('CGO_ENABLED','GOOS','GOARCH','GOAMD64','GOTOOLCHAIN','GOFLAGS')) { $taskEnvironment[$taskName] = [Environment]::GetEnvironmentVariable($taskName, 'Process') }
try {
  Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/AlexxIT/go2rtc/zip/refs/tags/$taskVersion" -OutFile $taskArchivePath
  if ((Get-FileHash -LiteralPath $taskArchivePath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskSourceHash) { throw 'Camera source SHA256 mismatch.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($taskArchivePath, $taskTempDirectory)
  # 只替换依赖锁，保留上游业务源码。
  Copy-Item -LiteralPath (Join-Path $taskVendor 'go.mod') -Destination (Join-Path $taskSource 'go.mod') -Force
  Copy-Item -LiteralPath (Join-Path $taskVendor 'go.sum') -Destination (Join-Path $taskSource 'go.sum') -Force
  $env:CGO_ENABLED = '0'
  $env:GOOS = 'windows'
  $env:GOARCH = 'amd64'
  $env:GOAMD64 = 'v1'
  $env:GOTOOLCHAIN = 'local'
  $env:GOFLAGS = ''
  Push-Location -LiteralPath $taskSource
  try {
    & $taskGo build -p 2 -mod=readonly -trimpath -buildvcs=false '-ldflags=-s -w' -o $taskOutput .
    if ($LASTEXITCODE -ne 0) { throw 'Camera runtime build failed.' }
  } finally { Pop-Location }
  if ((Get-FileHash -LiteralPath $taskOutput -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExecutableHash) { throw 'Built camera runtime SHA256 mismatch; existing executable was preserved.' }
  Copy-Item -LiteralPath $taskOutput -Destination (Join-Path $taskVendor 'go2rtc.exe') -Force
  Write-Output "Camera runtime $taskVersion security build verified: $taskExecutableHash"
} finally {
  foreach ($taskName in $taskEnvironment.Keys) { [Environment]::SetEnvironmentVariable($taskName, $taskEnvironment[$taskName], 'Process') }
  # 仅删除当前临时目录；先确认绝对路径处于系统临时目录下。
  $taskResolvedTemp = [IO.Path]::GetFullPath($taskTempDirectory)
  $taskTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
  if (-not $taskResolvedTemp.StartsWith($taskTempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe temporary cleanup path.' }
  Remove-Item -LiteralPath $taskResolvedTemp -Recurse -Force
}
