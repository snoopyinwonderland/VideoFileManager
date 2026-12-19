@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0studio\launch.ps1"
if errorlevel 1 (
  echo.
  echo Studio could not start. See studio\data\logs for details.
  pause
  exit /b 1
)
exit /b 0
