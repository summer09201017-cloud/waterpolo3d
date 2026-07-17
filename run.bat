@echo off
REM waterpolo3d playtest. English-only, CRLF.
cd /d "%~dp0"
echo Starting 3D Water Polo ...
if not exist "node_modules" call npm install
call npm run dev -- --open
pause
