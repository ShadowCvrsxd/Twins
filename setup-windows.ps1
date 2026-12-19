param(
  [string]$InstallDir = (Join-Path $env:USERPROFILE 'Twins'),
  [string]$RepoUrl = 'https://github.com/ShadowCvrsxd/Twins.git',
  [string]$Branch = 'main'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @(
    (Join-Path $env:ProgramFiles 'Git\cmd'),
    (Join-Path $env:ProgramFiles 'nodejs'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps')
  )
  $env:Path = (@($machine, $user) + $extra) -join ';'
}

function Test-CommandExists([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Install-WingetPackage([string]$Id, [string]$CommandName) {
  Write-Host "[INFO] Installing $Id via winget..."
  winget install --id $Id --exact --source winget --accept-source-agreements --accept-package-agreements
  Refresh-Path
  if (-not (Test-CommandExists $CommandName)) {
    throw "Failed to install $Id. Install it manually and run this script again."
  }
}

Refresh-Path
if (-not (Test-CommandExists 'winget')) {
  throw 'winget not found. Install "App Installer" from Microsoft Store (https://apps.microsoft.com/detail/9nblggh4nns1) and run this script again.'
}

if (-not (Test-CommandExists 'git')) {
  Install-WingetPackage 'Git.Git' 'git'
}

if (-not (Test-CommandExists 'node')) {
  Install-WingetPackage 'OpenJS.NodeJS.LTS' 'node'
}

if (-not (Test-CommandExists 'npm')) {
  throw 'npm not found after installing Node.js. Install Node.js 22.5+ manually and run this script again.'
}

$nodeVersion = [version]((node --version) -replace '^v', '')
if ($nodeVersion -lt [version]'22.5.0') {
  throw "Node.js 22.5+ required, found $(node --version)."
}

if (Test-Path (Join-Path $InstallDir '.git')) {
  Write-Host "[INFO] Updating repository in $InstallDir..."
  git -C $InstallDir fetch origin $Branch
  if ($LASTEXITCODE -ne 0) { throw "git fetch failed: $LASTEXITCODE" }
  git -C $InstallDir checkout $Branch
  if ($LASTEXITCODE -ne 0) { throw "git checkout failed: $LASTEXITCODE" }
  git -C $InstallDir pull --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[WARN] Could not fast-forward update (local changes?). Continuing with current files.'
  }
} else {
  Write-Host "[INFO] Cloning $RepoUrl into $InstallDir..."
  git clone --branch $Branch $RepoUrl $InstallDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed: $LASTEXITCODE" }
}

Set-Location $InstallDir
$env:PUPPETEER_SKIP_DOWNLOAD = '1'
Write-Host '[INFO] Installing dependencies...'
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm install failed: $LASTEXITCODE" }

Write-Host ''
Write-Host "[OK] Done. Folder: $InstallDir"
Write-Host "[OK] Node $(node --version). Run run_bot1.bat (or run_main.bat)."
Write-Host '[OK] Run setup-windows.bat again any time to update.'
