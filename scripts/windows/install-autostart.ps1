<#
  JKN Motors: start the app automatically when Windows starts (docs/INSTALL.md;
  setup.ps1 calls this script).

  Registers the Task Scheduler task "JKN Motors" that runs the supervisor
  (npm run serve: the web server and the worker, restarted when they stop, the
  maintenance page while they are down) from this app folder as SYSTEM, 15 s
  after Windows starts (serve waits for PostgreSQL by itself), at normal
  priority (the Task Scheduler default is "below normal"), with no time limit,
  started again every minute if it fails. Running it again updates the task.

  In PowerShell "as Administrator", in the app folder:

      powershell -ExecutionPolicy Bypass -File scripts\windows\install-autostart.ps1 -Start

  Afterwards: the desktop shortcut "JKN Motors - restart serwera", or
  Start-ScheduledTask "JKN Motors" / Stop-ScheduledTask "JKN Motors".
  Logs: the logs folder in the app folder. Remove: scripts\windows\uninstall-autostart.ps1
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
  [string]$TaskName = "JKN Motors",
  # Start the task right away after registering it.
  [switch]$Start
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\common.ps1")
Initialize-JknConsole

$app = Resolve-JknAppDir ""
Update-JknPath
$node = Find-JknNode
if (-not $node) {
  throw "Nie znaleziono node.exe. Zainstaluj Node.js 24 lub nowszy dla wszystkich użytkowników (winget install --id OpenJS.NodeJS.LTS -e) i uruchom ponownie."
}
$major = Get-JknNodeMajor
if ($major -lt 24) { throw "Node.js $major jest za stary: potrzebna jest wersja 24 lub nowsza (node -v). Zaktualizuj Node.js i uruchom ponownie." }
$tsx = Join-Path $app "node_modules\tsx\dist\cli.mjs"
if (-not (Test-Path -LiteralPath $tsx)) { throw "Brak node_modules w $app. Uruchom najpierw: npm.cmd ci" }
if (-not (Test-Path -LiteralPath (Join-Path $app ".env"))) { throw "Brak pliku .env w $app (docs/INSTALL.md §4 albo scripts\windows\setup.ps1)." }
if (-not (Test-Path -LiteralPath (Join-Path $app ".next\BUILD_ID"))) { throw "Brak zbudowanej aplikacji w $app. Uruchom najpierw: npm.cmd run build" }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$tsx`" scripts\serve.ts" -WorkingDirectory $app
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = "PT15S"
# Priority 4 = normal process and I/O priority (the default 7 is "below normal").
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 999 `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 4
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description "JKN Motors: web server and worker (npm run serve) from $app" -Force | Out-Null
Write-JknOk "Zadanie `„$TaskName`” zarejestrowane: startuje 15 s po uruchomieniu Windows, z folderu $app."

if ($Start) {
  Start-ScheduledTask -TaskName $TaskName
  $port = Get-JknPort (Read-JknAppEnv $app) $null
  Write-JknOk "Zadanie uruchomione. Stan: skrót `„JKN Motors - stan serwera`” albo http://127.0.0.1:$port/api/health na tym komputerze."
}
Write-JknInfo "Logi: $app\logs   Zatrzymanie: Stop-ScheduledTask '$TaskName'   Start: Start-ScheduledTask '$TaskName'"
Write-JknInfo "Zadanie działa jako SYSTEM: FFMPEG_PATH i PG_BIN_DIR muszą być w .env, jeśli tych programów nie ma w systemowym PATH."
