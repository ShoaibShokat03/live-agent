@echo off
title JARVIS installer build
cd /d "%~dp0"
rem electron-builder packs a lot of files: give Node more memory than its default.
set NODE_OPTIONS=--max-old-space-size=4096

where node >nul 2>nul
if errorlevel 1 (
  echo [JARVIS] Node.js is not installed. Get it from https://nodejs.org ^(v22 or newer^).
  pause
  exit /b 1
)

if not exist "node_modules\electron-builder" (
  echo [JARVIS] Installing dependencies...
  call npm install
  if errorlevel 1 goto failed
)

echo [JARVIS] 1/4 Cleaning the previous build...
if exist "dist" rmdir /s /q "dist"
if exist "release" rmdir /s /q "release"
if exist "release" (
  echo [JARVIS] Could not delete the "release" folder. Close JARVIS if it runs from there, then try again.
  goto failed
)

echo [JARVIS] 2/4 Checking the code...
call npx tsc --noEmit -p .
if errorlevel 1 goto failed

echo [JARVIS] 3/4 Building the app...
call node build.mjs
if errorlevel 1 goto failed

echo [JARVIS] 4/4 Making the installer (this takes a few minutes)...
call npx electron-builder --win nsis --x64
if errorlevel 1 goto failed

echo.
echo [JARVIS] Done. The installer is in the "release" folder:
for %%f in ("release\JARVIS-Setup-*.exe") do echo   %%~ff  (%%~zf bytes)
start "" "release"
pause
exit /b 0

:failed
echo.
echo [JARVIS] The build failed. See the messages above.
pause
exit /b 1
