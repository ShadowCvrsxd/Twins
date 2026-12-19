@echo off
setlocal
cd /d "%~dp0"
set "PS1=%~dp0setup-windows.ps1"
if not exist "%PS1%" (
  echo [INFO] Downloading setup-windows.ps1 ...
  curl.exe -fsSL -o "%PS1%" "https://raw.githubusercontent.com/ShadowCvrsxd/Twins/main/setup-windows.ps1"
  if errorlevel 1 (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/ShadowCvrsxd/Twins/main/setup-windows.ps1' -OutFile '%PS1%' } catch { exit 1 }"
  )
)
if not exist "%PS1%" (
  echo [ERROR] Could not download setup-windows.ps1. Check your internet connection and try again.
  pause
  exit /b 1
)
set "TARGET="
if exist "%~dp0.git" set "TARGET=%~dp0."
if defined TARGET (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -InstallDir "%TARGET%"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
)
set "RC=%errorlevel%"
if not "%RC%"=="0" echo [ERROR] Setup failed with code %RC%.
pause
exit /b %RC%
