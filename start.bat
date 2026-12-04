@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "LOCAL_NODE=%~dp0runtime\node.exe"
set NO_OPEN=1

if exist "%LOCAL_NODE%" (
  start "Cangxu" "%LOCAL_NODE%" server.js
  goto open-browser
)

where node >nul 2>nul
if errorlevel 1 (
  echo [Cangxu] Node.js was not found.
  echo Install Node.js 18 or later, or keep runtime\node.exe next to this script.
  echo Download: https://nodejs.org/
  pause
  exit /b 1
)

start "Cangxu" node server.js

:open-browser
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:4320"
endlocal
