@echo off
setlocal enabledelayedexpansion

rem Creates a second working copy of the app on a "social" branch, with its own
rem build outputs and its own Android app identity, so it never collides with
rem the main app.

for %%I in ("%~dp0..") do set "MAIN=%%~fI"
for %%I in ("%~dp0..\..\drdabber-social") do set "WORKTREE=%%~fI"

echo.
echo   Main repo : %MAIN%
echo   Worktree  : %WORKTREE%
echo.

if exist "%WORKTREE%" (
  echo ERROR: %WORKTREE% already exists.
  echo Delete it first, or run: git worktree remove "%WORKTREE%"
  exit /b 1
)

echo === [1/4] Creating worktree on branch "social" ===
pushd "%MAIN%"
git worktree add "%WORKTREE%" -b social
if errorlevel 1 (popd & goto :fail)
popd

echo.
echo === [2/4] Installing app dependencies ===
pushd "%WORKTREE%"
call npm install
if errorlevel 1 (popd & goto :fail)
popd

echo.
echo === [3/4] Installing capacitor dependencies ===
if exist "%WORKTREE%\capacitor\package.json" (
  pushd "%WORKTREE%\capacitor"
  call npm install
  if errorlevel 1 (popd & goto :fail)
  popd
) else (
  echo   skipped, no capacitor/package.json
)

echo.
echo === [4/4] Applying social branch config ===
node "%~dp0apply-social-config.mjs" "%WORKTREE%"
if errorlevel 1 goto :fail

echo.
echo ============================================================
echo   Done.
echo.
echo   Your social worktree is at:
echo     %WORKTREE%
echo.
echo   Your main app is untouched at:
echo     %MAIN%
echo.
echo   Next: add the worktree folder in the Claude desktop app so
echo   Claude can edit it.
echo ============================================================
exit /b 0

:fail
echo.
echo Setup failed. See the error above.
exit /b 1
