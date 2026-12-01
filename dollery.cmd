@echo off
rem Keep this file ASCII-only. cmd.exe parses .cmd with the system ANSI code page,
rem so any UTF-8 Chinese here turns into garbage. All Chinese output comes from Node.
rem
rem Dollery launcher: one entry point for the server and the front end.
rem Browser mode and port come from config.json ("launch" section):
rem   edge-app / chrome-app  app window without address bar
rem   default                system default browser
rem   none                   server only, open the URL yourself
rem Ctrl+C shuts down cleanly: queued tasks are dropped, in-flight ones finish,
rem then the process prints [launch] bye and exits.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js was not found in PATH.
  echo   Install Node.js 22.13 or newer, then try again.
  echo.
  pause
  exit /b 1
)

echo ==========================================================
echo   DOLLERY   COLLECTION VIEWER
echo ----------------------------------------------------------
echo   Starts the local server and opens the front end.
echo   Closing the console with Ctrl+C shuts down cleanly.
echo ==========================================================
echo.

node viewer\server.mjs
set "EXITCODE=%ERRORLEVEL%"

echo.
if not "%EXITCODE%"=="0" echo Dollery exited with code %EXITCODE%.
echo Dollery stopped.
pause
exit /b %EXITCODE%
