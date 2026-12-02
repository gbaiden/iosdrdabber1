@echo off
setlocal

REM ===================================================================
REM  Skrunks Switch Controller - click-to-run release
REM
REM  Double-click this file to build a release. It calls
REM  scripts\release.mjs directly (not via "npm run") so the
REM  interactive changelog prompt keeps a real console attached.
REM ===================================================================

REM Always run from the folder this .bat lives in, no matter how it
REM was launched (double-click, shortcut, different drive, etc).
cd /d "%~dp0"

title Skrunks Switch Controller - Release

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   ERROR: Node.js was not found on your PATH.
  echo   Install it from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)

if not exist "scripts\release.mjs" (
  echo.
  echo   ERROR: scripts\release.mjs not found.
  echo   This .bat must stay in the project root folder:
  echo   %CD%
  echo.
  pause
  exit /b 1
)

:menu
cls
echo.
echo  ===============================================================
echo    SKRUNKS SWITCH CONTROLLER - RELEASE
echo  ===============================================================
echo.
echo    Current version:
for /f "tokens=2" %%a in ('findstr /r "versionName" "capacitor\android\app\build.gradle"') do echo      build.gradle  %%a
for /f "tokens=2 delims=:," %%a in ('findstr /r "versionName" "dist-updates\latest.json"') do echo      latest.json  %%a
echo.
echo  ---------------------------------------------------------------
echo.
echo    [1]  Full release      web + APK + latest.json  (patch bump)
echo    [2]  Full release      same, but MINOR bump  (1.2.5 -^> 1.3.0)
echo    [3]  Web only          testing\ build + latest.json, no APK
echo    [4]  Dry run           show every change, write NOTHING
echo    [5]  APK only          rebuild the APK at the current version,
echo                           no bump, latest.json untouched
echo.
echo    [Q]  Quit
echo.
set "choice="
set /p "choice=   Pick an option: "

REM Parentheses are required here. Written as `if ... set X & goto run`,
REM cmd.exe treats the `&` as a statement separator OUTSIDE the if, so the
REM goto would fire on every option and always run the first choice.
set "SCRIPT=scripts\release.mjs"
if /i "%choice%"=="1" ( set "ARGS=" & goto run )
if /i "%choice%"=="2" ( set "ARGS=--minor" & goto run )
if /i "%choice%"=="3" ( set "ARGS=--skip-apk" & goto run )
if /i "%choice%"=="4" ( set "ARGS=--dry-run" & goto run )
REM Same debug APK a full release builds, named for the current version and
REM copied to "android test\" + dist-updates\apks\. Nothing is bumped.
if /i "%choice%"=="5" ( set "SCRIPT=scripts\build-capacitor.mjs" & set "ARGS=" & goto run )
if /i "%choice%"=="q" exit /b 0
if "%choice%"=="" goto menu

echo.
echo    "%choice%" is not one of the options.
timeout /t 2 >nul
goto menu

:run
cls
echo.
node "%SCRIPT%" %ARGS%
set "RESULT=%errorlevel%"

echo.
echo  ---------------------------------------------------------------
if "%RESULT%"=="0" (
  echo    Finished successfully.
) else (
  echo    FAILED - exit code %RESULT%
  echo    Nothing was published. Scroll up for the reason.
)
echo  ---------------------------------------------------------------
echo.

REM Keep the window open so output is readable after a double-click.
pause
exit /b %RESULT%
