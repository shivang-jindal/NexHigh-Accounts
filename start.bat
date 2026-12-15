@echo off
title NexHigh Accounts
cd /d "%~dp0app\server"

if not defined PORT set "PORT=4000"
if not defined BIND_HOST set "BIND_HOST=127.0.0.1"

echo.
echo   ============================================
echo      NexHigh Accounts - Starting Server
echo   ============================================
echo.
echo   Local: http://localhost:%PORT%
echo   Binding to localhost only. For LAN access, set BIND_HOST before starting.
echo.
echo   Data is stored locally in encrypted database only.
echo   No data leaves your machine unless you configure cloud sync.
echo.
echo   On first install: create your own administrator account.
echo   Unlock with YOUR master password, then sign in.
echo.

start "" http://localhost:%PORT%
node server.js
pause
