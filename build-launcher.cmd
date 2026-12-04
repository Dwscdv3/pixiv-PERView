@echo off
rem This file is GBK (code page 936), like every .cmd here; the text in it is
rem plain ASCII. Git stores it as UTF-8 (working-tree-encoding in .gitattributes).
rem
rem Builds launcher\PERView.cs into PERView.exe at the repo root.
rem Uses the csc.exe that ships with .NET Framework 4.x (present on every Windows).
setlocal
cd /d "%~dp0"

set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
if not exist "%CSC%" (
  echo.
  echo   csc.exe not found. Install .NET Framework 4.x first.
  echo.
  pause
  exit /b 1
)

rem The exe icon (Explorer, taskbar, window top-left corner) is baked in at
rem compile time: after changing brand\icon.ico you must re-run this script.
echo Compiling launcher...
"%CSC%" /nologo /target:winexe /optimize+ /out:PERView.exe ^
  /win32icon:brand\icon.ico ^
  /reference:System.Windows.Forms.dll /reference:System.Drawing.dll ^
  launcher\PERView.cs

if errorlevel 1 (
  echo.
  echo Build failed. Read the errors above.
  pause
  exit /b 1
)

echo.
echo Done: PERView.exe
echo Double-click it to run the viewer from the system tray.
pause
exit /b 0
