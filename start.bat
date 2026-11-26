@echo off
cd /d "%~dp0"
if not defined PORT set PORT=3000
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed. Get it at https://nodejs.org
  pause
  exit /b 1
)
netstat -ano | findstr /R /C:":%PORT% .*LISTENING" >nul
if not errorlevel 1 (
  echo Server is already running on port %PORT%
  start "" http://localhost:%PORT%
  exit /b 0
)
set OPEN_BROWSER=1
node server.js
pause
