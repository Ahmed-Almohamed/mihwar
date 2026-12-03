@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13 or newer is required.
  pause
  exit /b 1
)
echo Use this demo on a trusted Wi-Fi network with sample data only.
node scripts\local.mjs --lan
pause
