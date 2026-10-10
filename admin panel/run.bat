@echo off
title Skrunk Social admin
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org then run this again.
  start "" https://nodejs.org
  pause
  exit /b 1
)

if exist "admin.env" goto run

echo First time setup. This is saved to admin.env in this folder.
echo Both values are in Supabase: Project Settings, API.
echo.
set /p "SBURL=Project URL (https://xxxx.supabase.co): "
set /p "SBKEY=service_role / secret key (NOT the anon key): "
if "%SBURL%"=="" goto missing
if "%SBKEY%"=="" goto missing
> "admin.env" echo SUPABASE_URL=%SBURL%
>> "admin.env" echo SUPABASE_SERVICE_ROLE_KEY=%SBKEY%
set "SBURL="
set "SBKEY="
echo Saved.
echo.

:run
node server.mjs
echo.
echo The admin panel stopped. If the key or URL was wrong, delete admin.env and run this again.
pause
exit /b

:missing
echo Both values are needed. Nothing was saved.
pause
exit /b 1
