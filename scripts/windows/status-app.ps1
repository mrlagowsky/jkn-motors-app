<#
  JKN Motors: the app server's state on one screen (the "JKN Motors - stan serwera"
  desktop shortcut). Needs no administrator rights.

      powershell -ExecutionPolicy Bypass -File scripts\windows\status-app.ps1 [-Watch]

  Reads run\status.json (written every 2 s by npm run serve, see
  src/server/system/supervisor-control.ts) and asks http://127.0.0.1:<PORT>/api/health.
  -Watch refreshes every -IntervalSeconds until a key is pressed.

  Exit code (without -Watch): 0 the app runs, 3 the supervisor isn't running, 1 anything else.
#>
[CmdletBinding()]
param(
  # Refresh until a key is pressed.
  [switch]$Watch,
  [ValidateRange(1, 60)][int]$IntervalSeconds = 2,
  # The app folder (default: two levels above this script).
  [string]$AppDir,
  # The control folder (default: <app>\run); for tests.
  [string]$RunDir,
  [string]$TaskName = "JKN Motors"
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\common.ps1")

Initialize-JknConsole "JKN Motors — stan serwera"
$app = Resolve-JknAppDir $AppDir
$run = Resolve-JknRunDir $app $RunDir
$envMap = Read-JknAppEnv $app
$pl = [Globalization.CultureInfo]::GetCultureInfo("pl-PL")

function Write-Row {
  param([string]$Label, [string]$Value, [string]$Color = "Gray")
  Write-Host ("  {0,-24}" -f $Label) -NoNewline -ForegroundColor DarkGray
  Write-Host $Value -ForegroundColor $Color
}

function Format-Child {
  param($Child)
  if ($null -eq $Child) { return "-" }
  $text = Get-JknChildLabel ([string](Get-JknProp $Child "state" ""))
  $procId = Get-JknProp $Child "pid"
  if ($procId) { $text += ", pid $procId" }
  $text += ", od " + (Format-JknLocalTime ([string](Get-JknProp $Child "since" "")))
  $text += ", restarty po awarii: " + [string](Get-JknProp $Child "restarts" 0)
  return $text
}

function Get-ChildColor {
  param($Child)
  switch ([string](Get-JknProp $Child "state" "")) {
    "ready" { return "Green" }
    "starting" { return "Yellow" }
  }
  return "Red"
}

<# Prints the screen; returns 0 (runs), 3 (no supervisor) or 1. #>
function Show-Status {
  $result = 1
  $status = Read-JknStatus $run
  $alive = Test-JknSupervisorAlive $status
  Write-JknBanner ("Stan serwera   " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss"))

  if ($null -eq $status) {
    Write-Row "Nadzorca:" "nie działa (brak $run\status.json)" "Red"
    $result = 3
  } elseif (-not $alive) {
    Write-Row "Nadzorca:" ("nie działa (ostatni zapis stanu: {0})" -f (Format-JknLocalTime ([string](Get-JknProp $status "updatedAt" "")))) "Red"
    $result = 3
  } else {
    Write-Row "Nadzorca:" ("działa – pid {0}, od {1}" -f (Get-JknProp $status "pid"), (Format-JknLocalTime ([string](Get-JknProp $status "startedAt" "")))) "Green"
    $state = [string](Get-JknProp $status "state" "")
    $stateColor = "Yellow"
    if ($state -eq "running") { $stateColor = "Green" }
    if ($state -eq "blocked") { $stateColor = "Red" }
    Write-Row "Stan:" (Get-JknStateLabel $state) $stateColor
    $detail = [string](Get-JknProp $status "detail" "")
    if ($detail) { Write-Row "Szczegóły:" $detail $stateColor }
    $web = Get-JknProp $status "web"
    $worker = Get-JknProp $status "worker"
    Write-Row "Serwer www:" (Format-Child $web) (Get-ChildColor $web)
    Write-Row "Proces w tle:" (Format-Child $worker) (Get-ChildColor $worker)
    $lastRestart = [string](Get-JknProp $status "lastRestartAt" "")
    if ($lastRestart) {
      Write-Row "Ostatni restart:" ("{0} – {1}" -f (Format-JknLocalTime $lastRestart), (Get-JknProp $status "lastRestartReason" "-"))
    } else {
      Write-Row "Ostatni restart:" "-"
    }
    Write-Row "Wersja programu:" ([string](Get-JknProp $status "version" "-"))
    Write-Row "Porty:" ("publiczny {0}, wewnętrzny {1}" -f (Get-JknProp $status "port" "-"), (Get-JknProp $status "internalPort" "-"))
    if ($state -eq "running" -and [string](Get-JknProp $web "state" "") -eq "ready") { $result = 0 }
  }

  $flag = Get-JknMaintenance $run
  if ($flag) {
    $since = Format-JknLocalTime ([string](Get-JknProp $flag "at" ""))
    $who = [string](Get-JknProp $flag "by" "")
    $text = "WŁĄCZONY od $since – $(Get-JknProp $flag 'reason' '-')"
    if ($who) { $text += " ($who)" }
    Write-Row "Tryb serwisowy:" $text "Yellow"
  } else {
    Write-Row "Tryb serwisowy:" "wyłączony"
  }
  if (Test-Path -LiteralPath (Join-Path $run "restart.request")) {
    Write-Row "Prośba o restart:" "czeka na nadzorcę" "Yellow"
  }

  $appUrl = Get-JknEnvValue $envMap "APP_URL" ""
  if ($appUrl) { Write-Row "Adres aplikacji:" $appUrl }

  $health = Invoke-JknHealth -HealthHost (Get-JknHealthHost $envMap) -Port (Get-JknPort $envMap $status) -TimeoutSeconds 3
  if ($health.Answered) {
    if ($health.Status -eq "ok") {
      Write-Row "Kontrola (/api/health):" "OK" "Green"
    } else {
      $labels = @($health.Problems | ForEach-Object { Get-JknProblemLabel ([string]$_) })
      Write-Row "Kontrola (/api/health):" ("problemy: " + ($labels -join "; ")) "Yellow"
    }
    $backupAge = Get-JknProp $health.Body "lastBackupAgeHours"
    if ($null -ne $backupAge) {
      Write-Row "Ostatnia kopia:" ("{0} h temu" -f ([double]$backupAge).ToString("0.0", $pl))
    } else {
      Write-Row "Ostatnia kopia:" "brak" "Yellow"
    }
    $beat = Get-JknProp $health.Body "workerHeartbeatAgeSeconds"
    if ($null -ne $beat) { Write-Row "Sygnał procesu w tle:" ("{0} s temu" -f $beat) }
  } else {
    Write-Row "Kontrola (/api/health):" ("brak odpowiedzi aplikacji – " + $health.Error) "Red"
  }

  $task = Get-JknTask $TaskName
  if ($task) {
    $taskText = [string]$task.State
    try {
      $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction Stop
      $taskText += (", ostatnie uruchomienie {0}, wynik 0x{1:X}" -f $info.LastRunTime.ToString("yyyy-MM-dd HH:mm"), $info.LastTaskResult)
    } catch { }
    Write-Row "Zadanie Windows:" "`„$TaskName`” – $taskText"
  } else {
    Write-Row "Zadanie Windows:" "`„$TaskName`” – nie znaleziono (albo brak uprawnień do odczytu)" "Yellow"
  }
  Write-Row "Logi:" (Join-Path $app "logs")
  return $result
}

if (-not $Watch) {
  $code = Show-Status
  exit $code
}

$interactive = $true
try { $null = [Console]::KeyAvailable } catch { $interactive = $false }
while ($true) {
  try { Clear-Host } catch { }
  [void](Show-Status)
  if (-not $interactive) { break }
  Write-Host ""
  Write-Host "  Odświeżam co $IntervalSeconds s. Naciśnij dowolny klawisz, aby zamknąć." -ForegroundColor DarkGray
  $until = (Get-Date).AddSeconds($IntervalSeconds)
  $pressed = $false
  while ((Get-Date) -lt $until) {
    if ([Console]::KeyAvailable) {
      [void][Console]::ReadKey($true)
      $pressed = $true
      break
    }
    Start-Sleep -Milliseconds 100
  }
  if ($pressed) { break }
}
exit 0
