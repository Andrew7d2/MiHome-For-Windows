$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$manifest = Get-Content -Raw -LiteralPath (Join-Path $project 'package.json') | ConvertFrom-Json
$version = $manifest.releaseVersion
if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Invalid releaseVersion.' }
$release = Join-Path $project 'release'
New-Item -ItemType Directory -Path $release -Force | Out-Null
$destination = Join-Path $release "MiHome-Windows-$version-Source.zip"
$temporary = "$destination.$([guid]::NewGuid()).tmp"

$sourceItems = @(
  '.github', '.gitignore', '.prettierignore', '.prettierrc.json',
  'ARCHITECTURE.md', 'AUDIT.md', 'CHANGELOG.md', 'COMPATIBILITY.md', 'CROSS-PLATFORM.md', 'FEATURES.md',
  'INSTALLER.md', 'LAN.md', 'LICENSE', 'README.md', 'TESTING.md', 'THIRD-PARTY-NOTICES.md',
  'electron-builder.portable.cjs', 'electron-builder.windows.cjs', 'eslint.config.mjs', 'index.html', 'knip.json', 'package.json', 'pnpm-lock.yaml', 'tray.html',
  'pnpm-workspace.yaml', 'tsconfig.json', 'vite.config.ts',
  'assets/icon.png', 'assets/icon.ico', 'electron', 'installer', 'licenses', 'scripts', 'shared', 'src', 'tests',
  'vendor/go2rtc'
)

try {
  $archive = [IO.Compression.ZipFile]::Open($temporary, 'Create')
  try {
    foreach ($sourceItem in $sourceItems) {
      $item = Get-Item -LiteralPath (Join-Path $project $sourceItem) -Force
      $files = if ($item.PSIsContainer) {
        Get-ChildItem -LiteralPath $item.FullName -Recurse -File -Force
      } else { $item }
      foreach ($file in $files) {
        $relativePath = $file.FullName.Substring($project.Length + 1).Replace('\', '/')
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $relativePath -match '(^|/)(\.git|\.gitconfig|\.git-credentials|\.codex|\.idea|\.vs|\.env(?:\..*)?|\.npmrc|private-brand|session\.bin|account-sessions\.bin|settings-backups|node_modules|userData|user-data|profiles|screenshots|exports|backups?)(/|$)|\.(log|db|sqlite3?|dmp|tmp|bak|pfx|p12|pem|key)$') {
          throw "Refusing private or generated source entry: $relativePath"
        }
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $relativePath)
      }
    }
  } finally {
    $archive.Dispose()
  }
  if ([IO.File]::Exists($destination)) {
    [IO.File]::Replace($temporary, $destination, [NullString]::Value)
  } else {
    [IO.File]::Move($temporary, $destination)
  }
  Write-Output $destination
} finally {
  if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}
