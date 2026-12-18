param(
  [string]$InstallDir = (Join-Path $env:USERPROFILE 'Twins'),
  [string]$RepoUrl = 'https://github.com/ShadowCvrsxd/Twins.git',
  [string]$Branch = 'main'
)
$ErrorActionPreference = 'Stop'

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  throw 'winget не найден. Установи App Installer из Microsoft Store и запусти скрипт снова.'
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host '[INFO] Устанавливаю Git через winget...'
  winget install --id Git.Git --exact --source winget --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) { throw "winget install Git.Git failed: $LASTEXITCODE" }
  Refresh-Path
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host '[INFO] Устанавливаю Node.js LTS через winget...'
  winget install --id OpenJS.NodeJS.LTS --exact --source winget --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) { throw "winget install OpenJS.NodeJS.LTS failed: $LASTEXITCODE" }
  Refresh-Path
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'git не найден в PATH после установки' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node не найден в PATH после установки' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm не найден в PATH после установки' }

$nodeVersion = [version]((node --version) -replace '^v', '')
if ($nodeVersion -lt [version]'22.5.0') {
  throw "Нужен Node.js 22.5+, установлен $(node --version)"
}

if (Test-Path (Join-Path $InstallDir '.git')) {
  Write-Host "[INFO] Обновляю репозиторий в $InstallDir..."
  git -C $InstallDir fetch origin $Branch
  if ($LASTEXITCODE -ne 0) { throw "git fetch failed: $LASTEXITCODE" }
  git -C $InstallDir checkout $Branch
  if ($LASTEXITCODE -ne 0) { throw "git checkout failed: $LASTEXITCODE" }
  git -C $InstallDir pull --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) { throw "git pull failed: $LASTEXITCODE" }
} else {
  Write-Host "[INFO] Клонирую $RepoUrl в $InstallDir..."
  git clone --branch $Branch $RepoUrl $InstallDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed: $LASTEXITCODE" }
}

Set-Location $InstallDir
$env:PUPPETEER_SKIP_DOWNLOAD = '1'
Write-Host '[INFO] Устанавливаю зависимости...'
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm install failed: $LASTEXITCODE" }

Write-Host "[OK] Готово. Репозиторий: $InstallDir; node $(node --version)"
