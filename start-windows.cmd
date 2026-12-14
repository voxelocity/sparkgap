@echo off
rem SPARKGAP launcher for Windows: starts the local web server and opens the terminal in Chrome.
cd /d "%~dp0"

rem Web server (also relays CHATROOM mode to the Vail repeater) in its own minimized window. Close that window to stop SPARKGAP.
rem (If it is already running, this second copy just exits and the old one keeps serving.)
start "SPARKGAP server - close to stop" /min python serve.py 8073
timeout /t 2 /nobreak >nul

rem Chrome app window (no tabs or address bar). Clicking the terminal makes it full screen.
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if exist "%CHROME%" (
  start "" "%CHROME%" --app=http://127.0.0.1:8073/
) else (
  start "" http://127.0.0.1:8073/
)
