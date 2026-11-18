<#
  JKN Motors: start the app automatically when Windows starts (docs/INSTALL.md).

  Registers a Task Scheduler task that runs `npm run serve` (web server +
  worker, restarted when they stop) from this app folder, as the SYSTEM
  account, one minute after boot (so PostgreSQL is up first), with no time
  limit. Run once, in PowerShell opened "as Administrator", from the app folder:

      powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -Start

  Afterwards:  Start-ScheduledTask "JKN Motors"   /   Stop-ScheduledTask "JKN Motors"
  Logs:        the logs folder in the app folder (web-*.log, worker-*.log)
  Remove:      scripts\windows\uninstall-autostart.ps1
#>
#Requires -RunAsAdministrator
param(
  [string]$TaskName = "JKN Motors",
  # Start the task right away after registering it.
  [switch]$Start
)
$ErrorActionPreference = "Stop"

$app = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "node.exe not found on PATH. Install Node.js 24 for all users first." }
$tsx = Join-Path $app "node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path $tsx)) { throw "node_modules is missing in $app. Run npm ci first." }
if (-not (Test-Path (Join-Path $app ".env"))) { throw ".env is missing in $app (see docs/INSTALL.md)." }
if (-not (Test-Path (Join-Path $app ".next\BUILD_ID"))) { throw "No production build in $app. Run npm run build first." }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$tsx`" scripts\serve.ts" -WorkingDirectory $app
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT1M"
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description "JKN Motors: web server and worker (npm run serve) from $app" -Force | Out-Null
Write-Host "Task '$TaskName' registered: starts 1 minute after Windows starts, from $app."

if ($Start) {
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "Started. Give it ~20 s, then open the app or http://127.0.0.1:3000/api/health on this computer."
}
Write-Host "Logs: $app\logs   Stop: Stop-ScheduledTask '$TaskName'   Start: Start-ScheduledTask '$TaskName'"
Write-Host "Note: the task runs as SYSTEM, so put FFMPEG_PATH and PG_BIN_DIR in .env if those tools aren't on the system PATH."
