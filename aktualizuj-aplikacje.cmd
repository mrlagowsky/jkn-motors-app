@echo off
rem JKN Motors: double-click to update the app to the newest version.
rem Runs scripts\windows\update-app.ps1, which asks for administrator rights itself
rem and waits for Enter at the end. The first run also adds the desktop shortcut
rem "JKN Motors - aktualizacja".
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\windows\update-app.ps1" %*
