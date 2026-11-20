@echo off
title Skrunk Govee Setup
cd /d "%~dp0"
echo.
echo  ===== Skrunk rig to Govee lights: setup =====
echo.

where node >nul 2>nul
if %errorlevel%==0 goto havenode

echo  Node.js is not installed. Installing it now (this takes a minute)...
echo.
where winget >nul 2>nul
if not %errorlevel%==0 goto nowinget
winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
set "PATH=%PATH%;%ProgramFiles%\nodejs"
where node >nul 2>nul
if %errorlevel%==0 goto havenode

:nowinget
echo.
echo  Could not install Node automatically.
echo  Your browser will open the Node.js site. Click the big LTS button,
echo  install it, then run this file again.
start https://nodejs.org
pause
exit /b

:havenode
for /f "tokens=1 delims=." %%v in ('node -p "process.versions.node"') do set NODEMAJOR=%%v
if %NODEMAJOR% LSS 18 (
  echo  Your Node.js is too old. Install the LTS version from https://nodejs.org and run this again.
  start https://nodejs.org
  pause
  exit /b
)

echo  Node.js is ready.
echo.
echo  Before you go on: in the Govee Home app, open each bulb, tap the gear,
echo  and turn on "LAN Control". If Windows asks about the firewall, click Allow.
echo  Also open the Skrunk desktop app and turn on Local (Social, Profile, Advanced).
echo.
pause
node govee-rig.mjs setup
if not %errorlevel%==0 goto done
echo.
echo  Quick test: the bulbs should go red, then green, then back to normal.
node govee-rig.mjs test

:done
echo.
echo  All set. From now on just double click govee-start.bat
pause
