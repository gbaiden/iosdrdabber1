@echo off
title Skrunk Govee Lights
cd /d "%~dp0"
where node >nul 2>nul
if not %errorlevel%==0 (
  echo  Node.js is not installed. Run govee-setup.bat first.
  pause
  exit /b
)
if not exist govee-rig.secrets.json (
  echo  Not set up yet. Run govee-setup.bat first.
  pause
  exit /b
)
echo  Watching the rig. Close this window or press Ctrl+C to stop.
node govee-rig.mjs
pause
