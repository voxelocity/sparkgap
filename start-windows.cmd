@echo off
rem SPARKGAP launcher for Windows: starts the local web server and opens the terminal.
rem Needs Python 3 (no extra packages). Usage: start-windows.cmd [port]
setlocal
title SPARKGAP
cd /d "%~dp0"
set "PORT=%~1"
if not defined PORT set "PORT=8073"
set "URL=http://127.0.0.1:%PORT%/"

rem ---- find Python 3: the py launcher first, then python / python3.
rem      (The Microsoft Store "python" that only opens the Store fails this test and is skipped.)
set "PY="
py -3 -c "import sys" >nul 2>&1 && set "PY=py -3"
if not defined PY python -c "import sys; assert sys.version_info >= (3, 7)" >nul 2>&1 && set "PY=python"
if not defined PY python3 -c "import sys; assert sys.version_info >= (3, 7)" >nul 2>&1 && set "PY=python3"
if not defined PY goto nopython

rem ---- already running? Then just open it.
call :ping
if not errorlevel 1 goto open

rem ---- start the server in its own minimized window. Close that window to stop SPARKGAP.
start "SPARKGAP server - close to stop" /min %PY% serve.py %PORT%
for /l %%i in (1,1,15) do (
  call :ping
  if not errorlevel 1 goto open
  timeout /t 1 /nobreak >nul
)

echo.
echo  The SPARKGAP server did not start. Running it here so you can see why:
echo.
%PY% serve.py %PORT%
echo.
pause
exit /b 1

:open
if defined SPARKGAP_NO_BROWSER exit /b 0
rem Chrome or Edge app window (no tabs or address bar). Clicking the terminal makes it full screen.
set "BROWSER="
for %%b in ("%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe") do (
  if not defined BROWSER if exist %%b set "BROWSER=%%~b"
)
if defined BROWSER (
  start "" "%BROWSER%" --app=%URL%
) else (
  start "" %URL%
)
exit /b 0

:ping
rem errorlevel 0 when something answers on the port
%PY% -c "import urllib.request as u; u.urlopen('%URL%', timeout=1)" >nul 2>&1
exit /b %errorlevel%

:nopython
echo.
echo  SPARKGAP needs Python 3 (free, nothing else to install) and it is not on this PC.
echo.
where winget >nul 2>&1 || goto getpython
choice /c YN /m " Install Python now (with winget)"
if errorlevel 2 goto getpython
winget install -e --id Python.Python.3.12 --scope user --accept-source-agreements --accept-package-agreements
echo.
echo  Done. Now run start-windows.cmd again.
pause
exit /b 0

:getpython
echo  Opening python.org: download Python 3, and in the installer tick
echo  "Add python.exe to PATH". Then run start-windows.cmd again.
start "" https://www.python.org/downloads/
pause
exit /b 1
