<#
  JKN Motors: restart the app server (the "JKN Motors - restart serwera" desktop
  shortcut, created by setup.ps1). Asks for administrator rights itself.

      powershell -ExecutionPolicy Bypass -File scripts\windows\restart-app.ps1 [-Full]

  When the supervisor (npm run serve, Task Scheduler task "JKN Motors") runs, it
  asks it for a quick restart of the web server and the worker through
  run\restart.request; visitors see the maintenance page for those seconds.
  When the supervisor doesn't run or doesn't react, or with -Full, it stops and
  starts the whole task (after 30 s it ends this app's leftover node processes,
  never any other). Then it waits up to -ReadyTimeout seconds until the app
  answers /api/health and up to -WorkerTimeout seconds for the worker, shows a
  Windows notification and plays a sound.

  Exit code: 0 restarted (or running in maintenance mode), 1 failed.
#>
[CmdletBinding()]
param(
  # Stop and start the whole Task Scheduler task (also restarts the supervisor itself).
  [switch]$Full,
  # Don't wait for Enter at the end.
  [switch]$NoPause,
  # Don't ask for administrator rights (tests); the full restart then fails without them.
  [switch]$NoElevate,
  # No Windows notification and no sound (tests).
  [switch]$NoNotify,
  # The app folder (default: two levels above this script).
  [string]$AppDir,
  # The control folder (default: <app>\run); for tests.
  [string]$RunDir,
  [string]$TaskName = "JKN Motors",
  [ValidateRange(10, 3600)][int]$ReadyTimeout = 180,
  [ValidateRange(0, 600)][int]$WorkerTimeout = 60
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\common.ps1")

Initialize-JknConsole "JKN Motors — restart serwera"

if (-not (Test-JknAdmin) -and -not $NoElevate) {
  Write-Host "Proszę o uprawnienia administratora (okno Kontrola konta użytkownika)…"
  if (Start-JknElevated -ScriptPath $PSCommandPath -BoundParameters $PSBoundParameters) { exit 0 }
  Write-Host "Restart wymaga uprawnień administratora, a nie zostały przyznane." -ForegroundColor Red
  Wait-JknEnter -Skip:$NoPause
  exit 1
}

$app = Resolve-JknAppDir $AppDir
$run = Resolve-JknRunDir $app $RunDir
$envMap = Read-JknAppEnv $app
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$exitCode = 1

function Invoke-FullRestart {
  param([int]$Step, [int]$Total)
  if (-not (Test-JknAdmin)) {
    throw "Pełny restart wymaga uprawnień administratora. Użyj skrótu `„JKN Motors - restart serwera`” na pulpicie (zapyta o zgodę)."
  }
  $task = Get-JknTask $TaskName
  if (-not $task) {
    throw "W Harmonogramie zadań nie ma zadania `„$TaskName`”. Uruchom instalację jako administrator: powershell -ExecutionPolicy Bypass -File `"$app\scripts\windows\setup.ps1`""
  }
  if ([string]$task.State -eq "Disabled") {
    Write-JknWarn "Zadanie `„$TaskName`” było wyłączone – włączam je."
    Enable-ScheduledTask -TaskName $TaskName | Out-Null
  }

  Write-JknStep $Step $Total "Zatrzymuję serwer (zadanie `„$TaskName`”)"
  # Web and worker stop gracefully first (maintenance mode for those seconds), then the task.
  $killed = Stop-JknServerGracefully -AppDir $app -RunDir $run -TaskName $TaskName -Clock $clock
  if ($killed -gt 0) { Write-JknInfo "Zakończono $killed pozostały(ch) proces(ów) serwera." }
  $port = Get-JknPort $envMap $null
  $owner = Get-JknPortOwner $port
  if ($owner) { Write-JknWarn "Port $port nadal zajmuje $owner – serwer może nie wystartować." }

  Write-JknStep ($Step + 1) $Total "Uruchamiam serwer"
  $since = [DateTimeOffset]::UtcNow
  Start-ScheduledTask -TaskName $TaskName
  Write-JknOk "Zadanie uruchomione."
  return $since
}

try {
  Write-JknBanner "Restart serwera"
  Write-JknInfo "Folder aplikacji: $app"

  $maintenanceAtStart = $false
  $endedMaintenance = $false
  $status = Read-JknStatus $run
  $alive = Test-JknSupervisorAlive $status
  # Quick restart: check, ask, wait. Full: check, stop, start, wait.
  $total = 3
  $firstFullStep = 2
  if ($Full -or -not $alive) { $total = 4 }

  Write-JknStep 1 $total "Sprawdzam, czy serwer działa"
  if ($alive) {
    Write-JknOk ("Nadzorca działa (pid {0}) – {1}." -f (Get-JknProp $status "pid"), (Format-JknStatusLine $status $true))
  } elseif ($null -eq $status) {
    Write-JknWarn "Serwer nie działa (brak run\status.json)."
  } else {
    Write-JknWarn ("Serwer nie działa (ostatni zapis stanu: {0})." -f (Format-JknLocalTime ([string](Get-JknProp $status "updatedAt" ""))))
  }

  $flag = Get-JknMaintenance $run
  if ($flag) {
    Write-JknWarn ("Włączony jest tryb serwisowy od {0}: {1}" -f (Format-JknLocalTime ([string](Get-JknProp $flag "at" ""))), (Get-JknProp $flag "reason" "-"))
    Write-JknInfo "W trybie serwisowym aplikacja jest zatrzymana i odwiedzający widzą stronę `„Trwa aktualizacja`”."
    Write-JknInfo "Nie wyłączaj go, jeśli właśnie trwa aktualizacja (update-app.ps1) albo przywracanie kopii."
    $endIt = $false
    if (-not $NoPause) {
      try { $endIt = Read-JknYesNo "Wyłączyć tryb serwisowy i uruchomić aplikację?" $false } catch { $endIt = $false }
    }
    if ($endIt) {
      Set-JknMaintenance -RunDir $run -On $false
      $endedMaintenance = $true
      Write-JknOk "Tryb serwisowy wyłączony."
    } else {
      $maintenanceAtStart = $true
      if ($Full -or -not $alive) { Write-JknInfo "Tryb serwisowy zostaje – restart uruchomi tylko nadzorcę ze stroną serwisową." }
    }
  }

  if ($maintenanceAtStart -and $alive -and -not $Full) {
    # Web and worker are stopped on purpose (an update or a restore may be running): nothing to restart.
    Write-Host ""
    Write-Host "  Serwer działa i pokazuje stronę serwisową – aplikacji nie trzeba restartować." -ForegroundColor Yellow
    Write-JknInfo "Aplikacja wróci po wyłączeniu trybu serwisowego (uruchom ten skrót ponownie i odpowiedz T)."
    Write-JknInfo "Pełny restart samego nadzorcy: powershell -ExecutionPolicy Bypass -File `"$app\scripts\windows\restart-app.ps1`" -Full"
    Wait-JknEnter -Skip:$NoPause
    exit 0
  }

  $since = [DateTimeOffset]::UtcNow
  $oldWebPid = [int](Get-JknProp (Get-JknProp $status "web") "pid" 0)
  $doFull = $Full -or -not $alive

  if (-not $doFull -and $endedMaintenance) {
    # Removing maintenance.flag already makes the supervisor start web + worker.
    Write-JknStep 2 $total "Uruchamiam aplikację po trybie serwisowym"
    Write-JknOk "Nadzorca uruchamia serwer www i proces w tle."
  } elseif (-not $doFull) {
    Write-JknStep 2 $total "Szybki restart (strona serwisowa w tym czasie)"
    Request-JknRestart -RunDir $run -Reason "restart from the desktop shortcut (restart-app.ps1)"
    Write-JknOk "Prośba o restart wysłana do nadzorcy."
    $requestFile = Join-Path $run "restart.request"
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ((Test-Path -LiteralPath $requestFile) -and [DateTime]::UtcNow -lt $deadline) {
      Write-JknLiveLine ("  [{0,3} s] czekam, aż nadzorca przyjmie prośbę…" -f [int]$clock.Elapsed.TotalSeconds)
      Start-Sleep -Milliseconds 500
    }
    if (Test-Path -LiteralPath $requestFile) {
      Write-JknLiveLine ("  [{0,3} s] nadzorca nie przyjął prośby w 15 s" -f [int]$clock.Elapsed.TotalSeconds) -Final
      Remove-Item -LiteralPath $requestFile -Force -ErrorAction SilentlyContinue
      Write-JknWarn "Nadzorca nie reaguje – robię pełny restart (zatrzymam i uruchomię całe zadanie)."
      $doFull = $true
      $firstFullStep = 3
      $total = 5
    } else {
      Write-JknLiveLine ("  [{0,3} s] nadzorca przyjął prośbę" -f [int]$clock.Elapsed.TotalSeconds) -Final
    }
  }
  if ($doFull) {
    $since = @(Invoke-FullRestart -Step $firstFullStep -Total $total)[-1]
    $oldWebPid = 0
  }

  Write-JknStep $total $total "Czekam, aż aplikacja będzie gotowa (do $ReadyTimeout s)"
  $result = Wait-JknReady -RunDir $run -EnvMap $envMap -SinceUtc $since -OldWebPid $oldWebPid -TimeoutSeconds $ReadyTimeout -AllowMaintenance:$maintenanceAtStart -Clock $clock
  if (-not $result.Ready) {
    $why = "Serwer nie był gotowy po $ReadyTimeout s ($($result.LastLine))."
    $detail = [string](Get-JknProp $result.Status "detail" "")
    if ($detail) { $why += " Powód: $detail" }
    throw $why
  }

  $seconds = [int][Math]::Round($clock.Elapsed.TotalSeconds)
  Write-Host ""
  if ($result.Maintenance) {
    Write-Host "  Serwer uruchomiony ponownie (w $seconds s) – działa w trybie serwisowym." -ForegroundColor Yellow
    Write-JknInfo "Aplikacja wróci po wyłączeniu trybu serwisowego (Panel techniczny albo ponowne uruchomienie tego skrótu)."
    if (-not $NoNotify) {
      Show-JknNotification -Title "JKN Motors" -Text "Serwer uruchomiony ponownie (w $seconds s) – tryb serwisowy jest włączony."
      Invoke-JknBeep
    }
  } else {
    if ($WorkerTimeout -gt 0) {
      $workerOk = Wait-JknWorker -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds $WorkerTimeout -Clock $clock
      if (-not $workerOk) {
        Write-JknWarn "Proces w tle (SMS, e-maile, kopie) nie zgłosił się w $WorkerTimeout s. Sprawdź za chwilę Stan systemu albo log: $app\logs\worker-$(Get-Date -Format 'yyyy-MM-dd').log"
      }
    }
    $seconds = [int][Math]::Round($clock.Elapsed.TotalSeconds)
    Write-Host ""
    Write-Host "  Serwer uruchomiony ponownie (w $seconds s)." -ForegroundColor Green
    $health = $result.Health
    if ($health -and $health.Status -eq "error") {
      $labels = @($health.Problems | ForEach-Object { Get-JknProblemLabel ([string]$_) })
      Write-JknWarn ("Kontrola zdrowia zgłasza: " + ($labels -join "; ") + ". Szczegóły: Więcej → Administracja → Stan systemu.")
    }
    if (-not $NoNotify) {
      Show-JknNotification -Title "JKN Motors" -Text "Serwer uruchomiony ponownie (w $seconds s)."
      Invoke-JknBeep
    }
  }
  $exitCode = 0
} catch {
  Write-Host ""
  Write-JknFail $_.Exception.Message
  Write-Host ""
  Write-Host "  Ostatnie wpisy w logach serwera:" -ForegroundColor Yellow
  Show-JknLogTail -AppDir $app -Lines 40
  $task = Get-JknTask $TaskName
  if ($task) {
    try {
      $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction Stop
      Write-JknInfo ("Zadanie `„{0}`”: {1}, ostatni wynik 0x{2:X}." -f $TaskName, $task.State, $info.LastTaskResult)
    } catch { }
  }
  Write-Host ""
  Write-Host "  Co dalej:" -ForegroundColor Yellow
  Write-JknInfo "1. Przeczytaj powyższe logi (cały folder: $app\logs)."
  Write-JknInfo "2. Spróbuj pełnego restartu: powershell -ExecutionPolicy Bypass -File `"$app\scripts\windows\restart-app.ps1`" -Full"
  Write-JknInfo "3. Jeśli to nie pomoże, uruchom ponownie komputer – serwer startuje sam po 15 s."
  if (-not $NoNotify) {
    Show-JknNotification -Title "JKN Motors – restart nieudany" -Text "Serwer nie wystartował. Szczegóły w oknie restartu." -IsError
    Invoke-JknBeep -IsError
  }
  $exitCode = 1
}

Wait-JknEnter -Skip:$NoPause
exit $exitCode
