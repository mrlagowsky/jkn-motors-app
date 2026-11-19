<#
  JKN Motors: update the app to the newest version (docs/INSTALL.md, the update
  section, automated). Asks for administrator rights itself:

      powershell -ExecutionPolicy Bypass -File scripts\windows\update-app.ps1 [-Branch main]

   1. checks git, the folder (no local changes) and the server
   2. git fetch; stops here, with no downtime, when there is nothing new
   3. maintenance mode on (run\maintenance.flag): the supervisor stops web + worker
      and visitors see the maintenance page
   4. npm run db:backup
   5. git merge --ff-only of the fetched branch (= git pull --ff-only)
   6. npm ci, only when package.json / package-lock.json changed. Windows can't
      replace the tsx/esbuild files the running supervisor uses, so it is stopped
      meanwhile and lib\fallback-page.mjs keeps showing the maintenance page
   7. npm run build
   8. npm run db:migrate, npm run db:seed
   9. restarts the supervisor (so it runs the new version too), maintenance off,
      waits until the app answers, Windows notification

  Works without a running supervisor too (then the stand-in page is shown and the
  task is started at the end). A failure before step 5 changes nothing and turns
  maintenance off again; a later failure keeps maintenance on and prints the
  exact rollback steps. Running it again finishes an interrupted update.
  Log: <app>\logs\update-YYYY-MM-DD_HHmmss.log

  Exit code: 0 updated (or nothing to do), 1 failed.
#>
[CmdletBinding()]
param(
  # The git branch the server follows.
  [string]$Branch = "main",
  [string]$Remote = "origin",
  # Always run npm ci (reinstall the libraries).
  [switch]$CleanInstall,
  # Rebuild and restart even when there is nothing new.
  [switch]$Force,
  # Show the plan only; change nothing.
  [switch]$DryRun,
  # Don't wait for Enter at the end.
  [switch]$NoPause,
  # Don't ask for administrator rights (tests).
  [switch]$NoElevate,
  # No Windows notification and no sound.
  [switch]$NoNotify,
  [string]$AppDir,
  [string]$RunDir,
  [string]$TaskName = "JKN Motors",
  [ValidateRange(30, 3600)][int]$ReadyTimeout = 180
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\common.ps1")

Initialize-JknConsole "JKN Motors — aktualizacja"

if (-not $DryRun -and -not (Test-JknAdmin)) {
  if (-not $NoElevate) {
    Write-Host "Proszę o uprawnienia administratora (okno Kontrola konta użytkownika)…"
    if (Start-JknElevated -ScriptPath $PSCommandPath -BoundParameters $PSBoundParameters) { exit 0 }
  }
  Write-Host "Aktualizacja wymaga uprawnień administratora. Otwórz PowerShell jako administrator i uruchom ją ponownie." -ForegroundColor Red
  Wait-JknEnter -Skip:$NoPause
  exit 1
}

$script:JknDryRun = [bool]$DryRun
$app = Resolve-JknAppDir $AppDir
$run = Resolve-JknRunDir $app $RunDir
Update-JknPath
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$total = 9

# What the failure handler needs to know.
$phase = "check"           # check -> backup -> code -> deps -> build -> db -> restart
$maintenanceSet = $false
$fallback = $null
$supervisorStopped = $false
$oldCommit = ""
$newCommit = ""
$backupFile = ""
$needCi = $false
$migrationsChanged = $false
$task = $null
$stopGrace = 30
$git = $null
$npm = $null
$envMap = [ordered]@{}

function Invoke-Git {
  param([string[]]$Arguments, [switch]$AllowFailure)
  return @(Get-JknNativeOutput -FilePath $git -Arguments (Get-JknGitArgs $app $Arguments) -AllowFailure:$AllowFailure)
}

function Invoke-Npm {
  param([string[]]$Arguments, [string]$What)
  $result = Invoke-JknNative -FilePath $npm -Arguments $Arguments -WorkingDirectory $app
  if ($result.ExitCode -ne 0) { throw "$What nie powiodło się (npm $($Arguments -join ' '), kod $($result.ExitCode)). Szczegóły powyżej i w logu." }
  return $result
}

function Short {
  param([string]$Commit)
  if ($Commit.Length -ge 7) { return $Commit.Substring(0, 7) }
  return $Commit
}

try {
  Write-JknBanner "Aktualizacja aplikacji"
  if ($DryRun) {
    Write-JknWarn "Tryb próbny (-DryRun): niczego nie zmieniam, pokazuję tylko plan."
  } else {
    $logPath = Start-JknLogFile -AppDir $app -Name "update"
    Write-JknInfo "Log: $logPath"
  }
  Write-JknInfo "Folder aplikacji: $app"

  # ---- 1. Checks ---------------------------------------------------------------
  Write-JknStep 1 $total "Sprawdzam folder, git i serwer"
  $git = Find-JknGit
  if (-not $git) { throw "Nie znaleziono programu git. Zainstaluj go (winget install --id Git.Git -e) i uruchom aktualizację ponownie." }
  if (-not (Test-Path -LiteralPath (Join-Path $app ".git"))) { throw "Folder $app nie pochodzi z git clone (brak .git), więc nie da się go zaktualizować automatycznie. Zobacz docs\INSTALL.md." }
  $npm = Find-JknNpm
  if (-not $npm) { throw "Nie znaleziono npm.cmd. Zainstaluj Node.js 24 (winget install --id OpenJS.NodeJS.LTS -e)." }
  Assert-JknCheck (Test-Path -LiteralPath (Join-Path $app ".env")) "Brak pliku .env w $app – aplikacja nie jest zainstalowana (scripts\windows\setup.ps1)."
  $envMap = Read-JknAppEnv $app

  $oldCommit = [string](Invoke-Git @("rev-parse", "HEAD") | Select-Object -First 1)
  $branchNow = [string](Invoke-Git @("rev-parse", "--abbrev-ref", "HEAD") | Select-Object -First 1)
  Write-JknOk "Wersja w folderze: $(Short $oldCommit) (gałąź $branchNow)."
  Assert-JknCheck ($branchNow -eq $Branch) "Aplikacja jest na gałęzi `„$branchNow`”, a aktualizacja dotyczy `„$Branch`”. Uruchom z -Branch $branchNow albo przełącz gałąź: git checkout $Branch"
  $dirty = @(Invoke-Git @("status", "--porcelain", "--untracked-files=no") | Where-Object { $_ })
  Assert-JknCheck ($dirty.Count -eq 0) ("W folderze aplikacji są lokalne zmiany: " + (($dirty | Select-Object -First 5 | ForEach-Object { $_.Substring([Math]::Min(3, $_.Length)) }) -join ", ") + ". Cofnij je (git checkout -- <plik>) albo zachowaj (git stash) i uruchom aktualizację ponownie.")

  $status = Read-JknStatus $run
  $alive = Test-JknSupervisorAlive $status
  $task = Get-JknTask $TaskName
  $taskRunning = ($null -ne $task) -and ([string]$task.State -eq "Running")
  if ($alive) {
    Write-JknOk ("Serwer działa: {0}." -f (Format-JknStatusLine $status $true))
  } else {
    Write-JknWarn "Serwer nie działa – pokażę zastępczą stronę `„Trwa aktualizacja`” i uruchomię go na końcu."
  }
  if (-not $task) { Write-JknWarn "Brak zadania `„$TaskName`” (autostart). Po aktualizacji uruchom serwer sam albo użyj setup.ps1." }

  # A previous update that didn't finish: the build doesn't match HEAD, or its maintenance flag is still there.
  $flag = Get-JknMaintenance $run
  $marker = Get-JknBuildMarker $app
  $unfinishedReason = ""
  if ($flag -and ([string](Get-JknProp $flag "reason" "")).StartsWith("update")) {
    $unfinishedReason = "Poprzednia aktualizacja nie została dokończona – kończę ją."
  } elseif (-not $marker) {
    $unfinishedReason = "Nie wiem, z której wersji zbudowano aplikację – zbuduję ją ponownie."
  } elseif ($marker -ne $oldCommit) {
    $unfinishedReason = "Zbudowana aplikacja nie odpowiada wersji w folderze – zbuduję ją ponownie."
  }
  $unfinished = [bool]$unfinishedReason

  # ---- 2. Fetch ----------------------------------------------------------------
  Write-JknStep 2 $total "Sprawdzam, czy jest nowa wersja (git fetch $Remote $Branch)"
  if ($DryRun) {
    Write-JknPlan "git fetch $Remote $Branch; dalsze kroki tylko wtedy, gdy są nowe zmiany (albo -Force / niedokończona aktualizacja)."
    $newCommit = $oldCommit
  } else {
    $fetch = Invoke-JknNative -FilePath $git -Arguments (Get-JknGitArgs $app @("fetch", $Remote, $Branch))
    if ($fetch.ExitCode -ne 0) { throw "git fetch nie powiódł się (kod $($fetch.ExitCode)). Sprawdź internet i dostęp do repozytorium, potem uruchom ponownie." }
    $newCommit = [string](Invoke-Git @("rev-parse", "FETCH_HEAD") | Select-Object -First 1)
  }
  if ($newCommit -eq $oldCommit -and -not $Force -and -not $unfinished -and -not $DryRun) {
    Write-Host ""
    Write-Host "  Masz już najnowszą wersję ($(Short $oldCommit)). Nic nie zmieniono." -ForegroundColor Green
    Wait-JknEnter -Skip:$NoPause
    exit 0
  }
  if ($unfinished -and $newCommit -eq $oldCommit -and -not $DryRun) { Write-JknWarn $unfinishedReason }
  $changed = @()
  if ($newCommit -ne $oldCommit) {
    $ancestor = Invoke-JknNative -FilePath $git -Arguments (Get-JknGitArgs $app @("merge-base", "--is-ancestor", $oldCommit, $newCommit)) -Quiet
    if ($ancestor.ExitCode -ne 0) {
      throw "Wersja w folderze ($(Short $oldCommit)) ma zmiany, których nie ma na serwerze git – nie da się jej przewinąć do $(Short $newCommit). Poproś programistę o pomoc."
    }
    $changed = @(Invoke-Git @("diff", "--name-only", $oldCommit, $newCommit) | Where-Object { $_ })
    $commits = @(Invoke-Git @("log", "--oneline", "--no-decorate", "-n", "15", "$oldCommit..$newCommit") | Where-Object { $_ })
    Write-JknOk "Nowa wersja: $(Short $newCommit) ($($changed.Count) zmienionych plików). Zmiany:"
    foreach ($c in $commits) { Write-JknInfo $c }
  }
  $needCi = $CleanInstall -or ($changed -contains "package.json") -or ($changed -contains "package-lock.json") -or (Test-JknNeedsNpmCi $app)
  $migrationsChanged = @($changed | Where-Object { $_ -like "drizzle/*" }).Count -gt 0
  if ($needCi) { Write-JknInfo "Zmieniły się biblioteki: będzie npm ci (serwer zatrzymany na ten czas, odwiedzający widzą stronę `„Trwa aktualizacja`”)." }
  if ($migrationsChanged) { Write-JknInfo "Nowa wersja zmienia strukturę bazy danych (migracje)." }
  if ($needCi -and $alive -and -not $taskRunning) {
    Assert-JknCheck $false "Serwer uruchomiono ręcznie (npm run serve), a aktualizacja musi go zatrzymać na czas npm ci. Zamknij jego okno (Ctrl+C) i uruchom aktualizację ponownie."
  }

  # ---- 3. Maintenance ------------------------------------------------------------
  Write-JknStep 3 $total "Tryb serwisowy (odwiedzający widzą stronę `„Trwa aktualizacja`”)"
  if ($DryRun) {
    Write-JknPlan "run\maintenance.flag – nadzorca zatrzymuje serwer www i proces w tle, pokazuje stronę serwisową (bez nadzorcy: zastępcza strona lib\fallback-page.mjs)."
  } else {
    # Also without a running supervisor: one that starts meanwhile (or after a reboot) must not start the app.
    Set-JknMaintenance -RunDir $run -On $true -Reason "update to $(Short $newCommit) (update-app.ps1)"
    $maintenanceSet = $true
    if ($alive) {
      if (-not (Wait-JknMaintenanceState -RunDir $run -TimeoutSeconds 90 -Clock $clock)) {
        throw "Nadzorca nie przeszedł w tryb serwisowy w 90 s – aktualizacja przerwana."
      }
      # Web and worker have exited: stopping the supervisor later needs no long grace period.
      $stopGrace = 15
      Write-JknOk "Serwer www i proces w tle zatrzymane."
    } else {
      $fallback = Start-JknFallbackPage -EnvMap $envMap -AppDir $app
    }
  }

  # ---- 4. Backup -----------------------------------------------------------------
  $phase = "backup"
  Write-JknStep 4 $total "Kopia zapasowa bazy i zdjęć (npm run db:backup)"
  if ($DryRun) {
    Write-JknPlan "npm.cmd run db:backup"
  } else {
    $backup = Invoke-Npm @("run", "db:backup") "Kopia zapasowa"
    foreach ($line in $backup.Lines) {
      if ($line -match 'backup written: (.+?\.tar\.gz)') { $backupFile = $Matches[1].Trim() }
    }
    if (-not $backupFile) {
      $dir = Get-JknEnvValue $envMap "BACKUP_DIR" (Join-Path $app "backups")
      if (-not [System.IO.Path]::IsPathRooted($dir)) { $dir = Join-Path $app $dir }
      $newest = Get-ChildItem -LiteralPath $dir -Filter "jkn-backup-*.tar.gz" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($newest) { $backupFile = $newest.FullName }
    }
    Write-JknOk "Kopia: $backupFile"
  }

  # ---- 5. Code -------------------------------------------------------------------
  Write-JknStep 5 $total "Pobieram nową wersję (git merge --ff-only)"
  if ($DryRun) {
    Write-JknPlan "git merge --ff-only FETCH_HEAD"
  } elseif ($newCommit -ne $oldCommit) {
    $phase = "code"
    $merge = Invoke-JknNative -FilePath $git -Arguments (Get-JknGitArgs $app @("merge", "--ff-only", $newCommit))
    if ($merge.ExitCode -ne 0) { throw "git merge --ff-only nie powiódł się (kod $($merge.ExitCode))." }
    Write-JknOk "Kod zaktualizowany do $(Short $newCommit)."
  } else {
    $phase = "code"
    Write-JknOk "Kod bez zmian ($(Short $oldCommit))."
  }

  # ---- 6. Libraries ----------------------------------------------------------------
  Write-JknStep 6 $total "Biblioteki (npm ci)"
  if (-not $needCi) {
    Write-JknOk "Bez zmian – pomijam npm ci."
  } elseif ($DryRun) {
    Write-JknPlan "Stop-ScheduledTask `„$TaskName`” (+ zastępcza strona na porcie), npm.cmd ci"
  } else {
    $phase = "deps"
    if ($alive -or @(Get-JknServerProcesses $app).Count -gt 0) {
      Write-JknInfo "Zatrzymuję nadzorcę – Windows nie pozwala podmienić plików, których używa."
      $killed = Stop-JknServer -AppDir $app -TaskName $TaskName -GraceSeconds $stopGrace -Clock $clock
      if ($killed -gt 0) { Write-JknWarn "Zakończono $killed proces(y) serwera." }
      $supervisorStopped = $true
      if (-not $fallback) { $fallback = Start-JknFallbackPage -EnvMap $envMap -AppDir $app }
    }
    [void](Invoke-Npm @("ci", "--include=dev") "Instalacja bibliotek")
    Write-JknOk "Biblioteki zainstalowane."
  }

  # ---- 7. Build -------------------------------------------------------------------
  Write-JknStep 7 $total "Buduję aplikację (npm run build, 1–3 min)"
  if ($DryRun) {
    Write-JknPlan "npm.cmd run build"
  } else {
    $phase = "build"
    [void](Invoke-Npm @("run", "build") "Budowanie aplikacji")
    Set-JknBuildMarker -AppDir $app -Commit $newCommit
    Write-JknOk "Aplikacja zbudowana."
  }

  # ---- 8. Database ------------------------------------------------------------------
  Write-JknStep 8 $total "Baza danych (npm run db:migrate, npm run db:seed)"
  if ($DryRun) {
    Write-JknPlan "npm.cmd run db:migrate; npm.cmd run db:seed"
  } else {
    $phase = "db"
    [void](Invoke-Npm @("run", "db:migrate") "Aktualizacja bazy danych")
    [void](Invoke-Npm @("run", "db:seed") "Dane podstawowe (db:seed)")
    Write-JknOk "Baza danych aktualna."
  }

  # ---- 9. Start ---------------------------------------------------------------------
  Write-JknStep 9 $total "Uruchamiam nową wersję"
  if ($DryRun) {
    Write-JknPlan "restart zadania `„$TaskName`” (nadzorca wczytuje nową wersję), usunięcie run\maintenance.flag, czekanie na /api/health (do $ReadyTimeout s), powiadomienie."
    Write-Host ""
    Write-Host "  Plan gotowy (DryRun) – nic nie zmieniono." -ForegroundColor Green
    Wait-JknEnter -Skip:$NoPause
    exit 0
  }
  $phase = "restart"
  Stop-JknFallbackPage $fallback
  $fallback = $null
  $since = [DateTimeOffset]::UtcNow
  $result = $null
  if ($task) {
    # Restart the supervisor so it runs the new version too. It is in maintenance (web + worker
    # already stopped), so it ends at once; the public port is closed only for those seconds.
    [void](Stop-JknServer -AppDir $app -TaskName $TaskName -GraceSeconds $stopGrace -Clock $clock)
    Set-JknMaintenance -RunDir $run -On $false
    $maintenanceSet = $false
    $since = [DateTimeOffset]::UtcNow
    Start-ScheduledTask -TaskName $TaskName
    Write-JknOk "Tryb serwisowy wyłączony, nadzorca uruchomiony w nowej wersji."
    $result = Wait-JknReady -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds $ReadyTimeout -Clock $clock
  } elseif ($alive) {
    Set-JknMaintenance -RunDir $run -On $false
    $maintenanceSet = $false
    $result = Wait-JknReady -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds $ReadyTimeout -Clock $clock
    Write-JknWarn "Nadzorca uruchomiony ręcznie działa jeszcze w starej wersji – zamknij go (Ctrl+C) i uruchom ponownie npm.cmd run serve."
  } else {
    Set-JknMaintenance -RunDir $run -On $false
    $maintenanceSet = $false
    Write-JknWarn "Nie ma zadania `„$TaskName`”, więc nie uruchamiam serwera. Uruchom: npm.cmd run serve (albo zainstaluj autostart: scripts\windows\install-autostart.ps1)."
  }
  if ($null -ne $result -and -not $result.Ready) {
    $why = "Aplikacja nie była gotowa po $ReadyTimeout s ($($result.LastLine))."
    $detail = [string](Get-JknProp $result.Status "detail" "")
    if ($detail) { $why += " Powód: $detail" }
    throw $why
  }
  if ($null -ne $result) {
    if (-not (Wait-JknWorker -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds 60 -Clock $clock)) {
      Write-JknWarn "Proces w tle nie zgłosił się w 60 s – sprawdź Stan systemu albo log worker-*.log."
    }
  }

  $version = "?"
  try { $version = [string]((Get-Content -LiteralPath (Join-Path $app "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json).version) } catch { }
  $seconds = [int][Math]::Round($clock.Elapsed.TotalSeconds)
  Write-Host ""
  Write-Host "  Zaktualizowano do wersji $version ($(Short $newCommit)) w $seconds s." -ForegroundColor Green
  if ($backupFile) { Write-JknInfo "Kopia sprzed aktualizacji: $backupFile" }
  Write-JknLog "DONE updated $oldCommit -> $newCommit"
  if (-not $NoNotify) {
    Show-JknNotification -Title "JKN Motors" -Text "Aplikacja zaktualizowana do wersji $version (w $seconds s)."
    Invoke-JknBeep
  }
  Wait-JknEnter -Skip:$NoPause
  exit 0
} catch {
  $message = $_.Exception.Message
  Write-Host ""
  Write-JknFail $message
  Stop-JknFallbackPage $fallback
  $codeChanged = @("code", "deps", "build", "db", "restart") -contains $phase
  if ($DryRun) {
    # Nothing was changed.
  } elseif (-not $codeChanged) {
    if ($maintenanceSet) {
      try {
        Set-JknMaintenance -RunDir $run -On $false
        Write-JknOk "Nic nie zmieniono – tryb serwisowy wyłączony, aplikacja działa dalej w poprzedniej wersji."
      } catch {
        Write-JknWarn "Nie udało się wyłączyć trybu serwisowego: usuń plik $run\maintenance.flag"
      }
    } else {
      Write-JknInfo "Nic nie zmieniono."
    }
  } else {
    # Keep (or put) maintenance on, so a half-updated app doesn't start by itself (e.g. after a reboot).
    try { Set-JknMaintenance -RunDir $run -On $true -Reason "update to $(Short $newCommit) failed (update-app.ps1)" } catch { }
    if ($task -and -not (Test-JknSupervisorAlive (Read-JknStatus $run)) -and (Test-Path -LiteralPath (Join-Path $app "node_modules\tsx\dist\cli.mjs"))) {
      # Bring the supervisor back so visitors see the maintenance page instead of nothing.
      try { Start-ScheduledTask -TaskName $TaskName; Write-JknInfo "Nadzorca uruchomiony ponownie – odwiedzający widzą stronę serwisową." } catch { }
    }
    $restoreNeeded = $migrationsChanged -and (@("db", "restart") -contains $phase)
    Write-Host ""
    if ($oldCommit -eq $newCommit) {
      # Finishing an earlier update: the version before it isn't known here.
      Write-Host "  Tryb serwisowy zostaje włączony. Usuń przyczynę błędu (szczegóły wyżej i w logu) i uruchom aktualizację ponownie." -ForegroundColor Yellow
      Write-Host "  Aby mimo to uruchomić aplikację w obecnym stanie: Remove-Item `"$run\maintenance.flag`"" -ForegroundColor Yellow
      if ($script:JknLogFile) { Write-JknInfo "Szczegóły w logu: $($script:JknLogFile)" }
      if (-not $NoNotify) {
        Show-JknNotification -Title "JKN Motors – aktualizacja nieudana" -Text $message -IsError
        Invoke-JknBeep -IsError
      }
      Wait-JknEnter -Skip:$NoPause
      exit 1
    }
    Write-Host "  Tryb serwisowy zostaje włączony. Jak wrócić do poprzedniej wersji ($(Short $oldCommit)):" -ForegroundColor Yellow
    Write-Host "  (PowerShell jako administrator)" -ForegroundColor Yellow
    $steps = New-Object System.Collections.Generic.List[string]
    $steps.Add("Stop-ScheduledTask `"$TaskName`"")
    $steps.Add("cd `"$app`"")
    $steps.Add("git reset --hard $oldCommit")
    if ($needCi) { $steps.Add("npm.cmd ci") }
    if ($restoreNeeded) {
      $backupShown = $backupFile
      if (-not $backupShown) { $backupShown = "<najnowszy plik jkn-backup-….tar.gz z folderu kopii>" }
      $steps.Add("npm.cmd run db:restore -- `"$backupShown`" --replace")
    }
    $steps.Add("npm.cmd run build")
    $steps.Add("Remove-Item `"$run\maintenance.flag`"")
    $steps.Add("Start-ScheduledTask `"$TaskName`"")
    $i = 1
    foreach ($s in $steps) { Write-Host ("    {0}. {1}" -f $i, $s) -ForegroundColor White; $i++ }
    if ($restoreNeeded) { Write-JknInfo "Krok db:restore jest konieczny: nowa wersja zmieniła już strukturę bazy, a stara wersja jej nie obsłuży." }
    Write-JknInfo "Albo usuń przyczynę błędu i uruchom aktualizację ponownie – dokończy ją."
  }
  if ($script:JknLogFile) { Write-JknInfo "Szczegóły w logu: $($script:JknLogFile)" }
  if (-not $NoNotify -and -not $DryRun) {
    Show-JknNotification -Title "JKN Motors – aktualizacja nieudana" -Text $message -IsError
    Invoke-JknBeep -IsError
  }
  Wait-JknEnter -Skip:$NoPause
  exit 1
}
