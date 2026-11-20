@echo off
rem Discord status for your rig. Leave this window open; close it to stop.
cd /d "%~dp0"
node discord-presence.mjs %*
pause
