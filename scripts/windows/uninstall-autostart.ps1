<#
  JKN Motors: stop the app and remove the automatic start registered by
  install-autostart.ps1. Run in PowerShell "as Administrator":

      powershell -ExecutionPolicy Bypass -File scripts\windows\uninstall-autostart.ps1
#>
#Requires -RunAsAdministrator
param([string]$TaskName = "JKN Motors")
$ErrorActionPreference = "Stop"

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $task) {
  Write-Host "No task '$TaskName' is registered."
  exit 0
}
# Ending the task ends npm run serve; the web server and the worker notice and stop by themselves.
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host "Task '$TaskName' stopped and removed."
