<#
  JKN Motors: update the app to the newest version (docs/INSTALL.md §12, automated).
  Asks for administrator rights itself:

      powershell -ExecutionPolicy Bypass -File scripts\windows\update-app.ps1 [-DryRun] [-Branch <name>]

   1. checks git, the folder (no local changes), the branch it follows (its upstream,
      or -Branch), that no other update runs, and the server
   2. git fetch; stops here, with no downtime, when there is nothing new. Then, still
      before any downtime: new files vs untracked files in the folder, the npm registry
      and free disk space (when npm ci is needed), the backup disk, a valid
      NEXT_SERVER_ACTIONS_ENCRYPTION_KEY, how long the last backup took
   3. maintenance mode on (run\maintenance.flag): the supervisor stops web + worker
      and visitors see the maintenance page
   4. npm run db:backup
   5. git merge --ff-only of the fetched branch (= git pull --ff-only)
   6. npm ci, only when package.json / package-lock.json changed. Windows can't
      replace the tsx/esbuild files the running supervisor uses, so it is stopped
      meanwhile and lib\fallback-page.mjs keeps showing the maintenance page
   7. NEXT_SERVER_ACTIONS_ENCRYPTION_KEY appended to .env when missing, npm run build
   8. npm run db:migrate, npm run db:seed
   9. restarts the supervisor (so it runs the new version too), maintenance off,
      waits until the app answers, Windows notification

  -DryRun changes nothing in the app (no maintenance, backup, merge, build, database
  or .env change, the task isn't touched): it runs git fetch, which updates only the
  remote-tracking branch and FETCH_HEAD, and prints the incoming commits, the changed
  files, whether npm ci and migrations will run, the checks above and the plan.

  Works without a running supervisor too (then the stand-in page is shown and the
  task is started at the end). A failure before step 5 changes nothing and turns
  maintenance off again; a later failure keeps maintenance on and prints the
  exact rollback steps. Running it again finishes an interrupted update.
  Log: <app>\logs\update-YYYY-MM-DD_HHmmss.log

  Exit code: 0 updated (or nothing to do), 1 failed.
#>
[CmdletBinding()]
param(
  # The git branch the server follows. Default: the branch the app folder is on, fetched
  # from its upstream (git branch -vv shows it). Given, it must be the checked-out branch.
  [string]$Branch = "",
  # Default: the upstream's remote (usually origin).
  [string]$Remote = "origin",
  # Always run npm ci (reinstall the libraries).
  [switch]$CleanInstall,
  # Rebuild and restart even when there is nothing new.
  [switch]$Force,
  # Show the plan only (git fetch included); change nothing.
  [switch]$DryRun,
  # Don't wait for Enter at the end.
  [switch]$NoPause,
  # Don't ask for administrator rights (tests; -DryRun then shows what a normal user can read).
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

# -DryRun needs the rights too: .env and the app's .git folder are for administrators only.
$isAdmin = Test-JknAdmin
if (-not $isAdmin) {
  if (-not $NoElevate) {
    Write-Host "Proszę o uprawnienia administratora (okno Kontrola konta użytkownika)…"
    if (Start-JknElevated -ScriptPath $PSCommandPath -BoundParameters $PSBoundParameters) { exit 0 }
  }
  if (-not $DryRun) {
    Write-Host "Aktualizacja wymaga uprawnień administratora. Otwórz PowerShell jako administrator i uruchom ją ponownie." -ForegroundColor Red
    Wait-JknEnter -Skip:$NoPause
    exit 1
  }
}

$script:JknDryRun = [bool]$DryRun
$app = Resolve-JknAppDir $AppDir
$run = Resolve-JknRunDir $app $RunDir
$envPath = Join-Path $app ".env"
Update-JknPath
$clock = [System.Diagnostics.Stopwatch]::StartNew()
$total = 9
$branchGiven = -not [string]::IsNullOrWhiteSpace($Branch)
$remoteGiven = $PSBoundParameters.ContainsKey("Remote")

# What the failure handler needs to know.
$phase = "check"           # check -> backup -> code -> deps -> build -> db -> restart
$lock = $null
$maintenanceSet = $false
$maintenanceWasOff = $false
$fallback = $null
$supervisorStopped = $false
$oldCommit = ""
$newCommit = ""
$backupFile = ""
$backupDir = ""
$needCi = $false
$migrationsChanged = $false
$migrated = $false
$keyAdded = $false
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

<# The newest jkn-backup-*.tar.gz in $Dir, or $null (also when the folder or its drive is missing). #>
function Get-NewestBackup {
  param([string]$Dir)
  try {
    if (-not $Dir -or -not (Test-Path -LiteralPath $Dir -PathType Container)) { return $null }
    return (Get-ChildItem -LiteralPath $Dir -Filter "jkn-backup-*.tar.gz" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
  } catch { return $null }
}

<#
  Files the new version adds where the folder already has an untracked file (or an
  untracked file where it needs a folder): git merge --ff-only would stop on them.
  Ignored files (logs, run, .env, node_modules…) don't count: git replaces those.
#>
function Get-UntrackedCollisions {
  param([string]$From, [string]$To)
  $added = @(Invoke-Git @("-c", "core.quotepath=off", "diff", "--name-only", "--no-renames", "--diff-filter=A", $From, $To) | Where-Object { $_ })
  if ($added.Count -eq 0) { return @() }
  $untracked = @{}
  foreach ($p in @(Invoke-Git @("-c", "core.quotepath=off", "ls-files", "--others", "--exclude-standard") | Where-Object { $_ })) { $untracked[$p] = $true }
  if ($untracked.Count -eq 0) { return @() }
  $hits = New-Object System.Collections.Generic.List[string]
  foreach ($p in $added) {
    if ($untracked.ContainsKey($p)) { $hits.Add($p); continue }
    $parts = $p.Split("/")
    $prefix = ""
    for ($i = 0; $i -lt $parts.Count - 1; $i++) {
      if ($prefix) { $prefix += "/" }
      $prefix += $parts[$i]
      if ($untracked.ContainsKey($prefix)) { $hits.Add($prefix); break }
    }
  }
  return @($hits | Select-Object -Unique)
}

try {
  Write-JknBanner "Aktualizacja aplikacji"
  if ($DryRun) {
    Write-JknWarn "Tryb próbny (-DryRun): niczego nie zmieniam w aplikacji – pobieram tylko informację o nowej wersji (git fetch) i pokazuję plan."
    if (-not $isAdmin) { Write-JknWarn "(DryRun) Bez uprawnień administratora: .env i git fetch mogą być niedostępne, więc plan może być niepełny." }
  } else {
    $logPath = Start-JknLogFile -AppDir $app -Name "update"
    Write-JknInfo "Log: $logPath"
  }
  Write-JknInfo "Folder aplikacji: $app"
  # Servers set up before the update shortcut existed get it here, once (a deleted one comes back only with setup.ps1).
  $updateLnk = Join-Path ([Environment]::GetFolderPath("CommonDesktopDirectory")) $script:JknShortcutNames.Update
  if (-not $DryRun -and $isAdmin -and -not (Test-Path -LiteralPath (Join-Path $run "update-shortcut.done"))) {
    try {
      if (-not (Test-Path -LiteralPath $updateLnk)) {
        [void](Install-JknUpdateShortcut -AppDir $app)
        Write-JknOk "Dodano skrót na pulpicie: `„JKN Motors - aktualizacja`” – następnym razem wystarczy go kliknąć dwukrotnie."
      }
      if (-not (Test-Path -LiteralPath $run)) { New-Item -ItemType Directory -Path $run -Force | Out-Null }
      Set-Content -LiteralPath (Join-Path $run "update-shortcut.done") -Value (Get-Date -Format o) -Encoding ASCII
    } catch {
      Write-JknWarn "Nie udało się dodać skrótu aktualizacji na pulpicie: $($_.Exception.Message)"
    }
  }

  # ---- 1. Checks ---------------------------------------------------------------
  Write-JknStep 1 $total "Sprawdzam folder, git, gałąź i serwer"
  $lock = Enter-JknUpdateLock
  if ($lock.Busy) {
    throw "Aktualizacja już trwa w innym oknie (albo jej -DryRun). Poczekaj, aż się skończy, i dopiero wtedy uruchom ją ponownie – dwie naraz mogłyby zepsuć instalację."
  }
  $git = Find-JknGit
  if (-not $git) { throw "Nie znaleziono programu git. Zainstaluj go (winget install --id Git.Git -e) i uruchom aktualizację ponownie." }
  if (-not (Test-Path -LiteralPath (Join-Path $app ".git"))) { throw "Folder $app nie pochodzi z git clone (brak .git), więc nie da się go zaktualizować automatycznie. Zobacz docs\INSTALL.md." }
  $npm = Find-JknNpm
  if (-not $npm) { throw "Nie znaleziono npm.cmd. Zainstaluj Node.js 24 (winget install --id OpenJS.NodeJS.LTS -e)." }
  Assert-JknCheck (Test-Path -LiteralPath $envPath) "Brak pliku .env w $app – aplikacja nie jest zainstalowana (scripts\windows\setup.ps1)."
  $envMap = Read-JknAppEnv $app
  $envReadable = $envMap.Count -gt 0
  if (-not $envReadable -and (Test-Path -LiteralPath $envPath)) {
    Write-JknWarn "Nie mogę odczytać .env (czytać go mogą tylko administratorzy) – pomijam sprawdzenia, które go potrzebują."
  }

  $oldCommit = [string](Invoke-Git @("rev-parse", "HEAD") | Select-Object -First 1)
  $branchNow = [string](Invoke-Git @("rev-parse", "--abbrev-ref", "HEAD") | Select-Object -First 1)
  Write-JknOk "Wersja w folderze: $(Short $oldCommit) (gałąź $branchNow)."
  if ($branchNow -eq "HEAD") {
    Assert-JknCheck $false "Folder aplikacji nie jest na żadnej gałęzi (git: detached HEAD), więc nie wiem, co aktualizować. Poproś programistę o pomoc (docs\INSTALL.md §12)."
    if (-not $branchGiven) { $Branch = "" }
  } elseif ($branchGiven) {
    Assert-JknCheck ($branchNow -eq $Branch) "Aplikacja jest na gałęzi `„$branchNow`”, a aktualizacja dotyczy `„$Branch`”. Uruchom bez -Branch (aktualizacja śledzi bieżącą gałąź) albo z -Branch $branchNow. Zmianę gałęzi opisuje docs\INSTALL.md §12."
  } else {
    $upstream = Get-JknUpstreamBranch -Git $git -AppDir $app -Branch $branchNow
    if ($null -eq $upstream) {
      Assert-JknCheck $false "Gałąź `„$branchNow`” nie śledzi żadnej gałęzi na serwerze git, więc nie wiem, skąd pobrać nową wersję. Uruchom z -Branch $branchNow albo ustaw to raz: git branch --set-upstream-to=$Remote/$branchNow"
      $Branch = $branchNow
    } elseif ($remoteGiven -and $upstream.Remote -ne $Remote) {
      Assert-JknCheck $false "Gałąź `„$branchNow`” śledzi $($upstream.Remote)/$($upstream.Branch), a podano -Remote $Remote. Uruchom bez -Remote albo z -Remote $($upstream.Remote)."
      $Branch = $upstream.Branch
    } else {
      $Remote = $upstream.Remote
      $Branch = $upstream.Branch
    }
  }
  if ($Branch) { Write-JknOk "Śledzę gałąź $Remote/$Branch." }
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
  $newCommit = $oldCommit
  $fetchFailed = $false
  if (-not $Branch) {
    $fetchFailed = $true
    Write-JknWarn "(DryRun) Nie wiem, którą gałąź pobrać – pomijam git fetch."
  } else {
    # Also in -DryRun: it updates only the remote-tracking branch and FETCH_HEAD, never the app's files.
    $fetch = Invoke-JknNative -FilePath $git -Arguments (Get-JknGitArgs $app @("fetch", $Remote, $Branch))
    if ($fetch.ExitCode -ne 0) {
      $why = "git fetch nie powiódł się (kod $($fetch.ExitCode)). Sprawdź internet i dostęp do repozytorium, potem uruchom ponownie."
      if (-not $DryRun) { throw $why }
      $fetchFailed = $true
      Write-JknWarn "(DryRun) $why Pokazuję plan bez informacji o nowej wersji."
      if (-not $isAdmin) { Write-JknInfo "Bez uprawnień administratora git nie może zapisać w folderze aplikacji: uruchom -DryRun jako administrator." }
    } else {
      $newCommit = [string](Invoke-Git @("rev-parse", "FETCH_HEAD") | Select-Object -First 1)
    }
  }
  if ($newCommit -eq $oldCommit -and -not $Force -and -not $unfinished -and -not $fetchFailed) {
    Write-Host ""
    if ($DryRun) {
      Write-Host "  Masz już najnowszą wersję ($(Short $oldCommit)) – aktualizacja niczego by nie zmieniła (bez przerwy w pracy)." -ForegroundColor Green
    } else {
      Write-Host "  Masz już najnowszą wersję ($(Short $oldCommit)). Nic nie zmieniono." -ForegroundColor Green
    }
    # Free the lock before waiting for Enter: an open window must not block the next run.
    Exit-JknUpdateLock $lock
    Wait-JknEnter -Skip:$NoPause
    exit 0
  }
  if ($unfinished -and $newCommit -eq $oldCommit) { Write-JknWarn $unfinishedReason }
  $changed = @()
  if ($newCommit -ne $oldCommit) {
    $ancestor = Invoke-JknNative -FilePath $git -Arguments (Get-JknGitArgs $app @("merge-base", "--is-ancestor", $oldCommit, $newCommit)) -Quiet
    if ($ancestor.ExitCode -ne 0) {
      throw "Wersja w folderze ($(Short $oldCommit)) ma zmiany, których nie ma na serwerze git – nie da się jej przewinąć do $(Short $newCommit). Poproś programistę o pomoc."
    }
    $changed = @(Invoke-Git @("-c", "core.quotepath=off", "diff", "--name-only", $oldCommit, $newCommit) | Where-Object { $_ })
    $commitCount = 0
    [void][int]::TryParse([string](Invoke-Git @("rev-list", "--count", "$oldCommit..$newCommit") | Select-Object -First 1), [ref]$commitCount)
    $shown = 15
    if ($DryRun) { $shown = 40 }
    $commits = @(Invoke-Git @("-c", "core.quotepath=off", "log", "--oneline", "--no-decorate", "-n", "$shown", "$oldCommit..$newCommit") | Where-Object { $_ })
    Write-JknOk "Nowa wersja: $(Short $newCommit) (commity: $commitCount, zmienione pliki: $($changed.Count)). Zmiany:"
    foreach ($c in $commits) { Write-JknInfo $c }
    if ($commitCount -gt $commits.Count) { Write-JknInfo "… i $($commitCount - $commits.Count) wcześniejszych." }
    if ($DryRun) {
      Write-JknInfo "Zmienione pliki:"
      foreach ($f in @($changed | Select-Object -First 60)) { Write-JknInfo "  $f" }
      if ($changed.Count -gt 60) { Write-JknInfo "  … i $($changed.Count - 60) innych." }
    }
  }
  $needCi = $CleanInstall -or ($changed -contains "package.json") -or ($changed -contains "package-lock.json") -or (Test-JknNeedsNpmCi $app)
  $migrationFiles = @($changed | Where-Object { $_ -like "drizzle/*.sql" })
  $migrationsChanged = @($changed | Where-Object { $_ -like "drizzle/*" }).Count -gt 0
  if ($needCi) {
    Write-JknInfo "Zmieniły się biblioteki: będzie npm ci (serwer zatrzymany na ten czas, odwiedzający widzą stronę `„Trwa aktualizacja`”)."
  } elseif ($DryRun) {
    Write-JknInfo "Biblioteki bez zmian: bez npm ci."
  }
  if ($migrationsChanged) {
    $names = ($migrationFiles | ForEach-Object { Split-Path -Leaf $_ }) -join ", "
    if ($names) { $names = ": $names" }
    Write-JknInfo "Nowa wersja zmienia strukturę bazy danych (migracje$names)."
  } elseif ($DryRun) {
    Write-JknInfo "Struktura bazy danych bez zmian (brak nowych migracji)."
  }
  if ($needCi -and $alive -and -not $taskRunning) {
    Assert-JknCheck $false "Serwer uruchomiono ręcznie (npm run serve), a aktualizacja musi go zatrzymać na czas npm ci. Zamknij jego okno (Ctrl+C) i uruchom aktualizację ponownie."
  }

  # ---- Still before any downtime: whatever would stop the update half way ---------------
  if ($newCommit -ne $oldCommit) {
    $collisions = @(Get-UntrackedCollisions $oldCommit $newCommit)
    $list = ($collisions | Select-Object -First 8) -join ", "
    if ($collisions.Count -gt 8) { $list += " (i $($collisions.Count - 8) innych)" }
    Assert-JknCheck ($collisions.Count -eq 0) "W folderze aplikacji są pliki spoza git, które nowa wersja dodaje u siebie – git merge by się na nich zatrzymał: $list. Przenieś je w inne miejsce (albo usuń) i uruchom aktualizację ponownie."
  }
  if ($needCi) {
    $ping = Test-JknNpmRegistry -Npm $npm -AppDir $app
    if ($ping.Ok) {
      Write-JknOk "Rejestr bibliotek npm odpowiada (potrzebny do npm ci)."
    } else {
      Assert-JknCheck $false "Rejestr bibliotek npm nie odpowiada (npm ping: $($ping.Detail)), a nowa wersja potrzebuje npm ci. Sprawdź internet i uruchom aktualizację ponownie – nic jeszcze nie zmieniłem."
    }
  }
  $appNeed = 1GB
  $appNeedFor = "budowanie"
  if ($needCi) { $appNeed = 3GB; $appNeedFor = "npm ci i budowanie" }
  $appSpace = Get-JknFreeSpace $app
  if ($null -ne $appSpace.Free) {
    if ($appSpace.Free -ge $appNeed) {
      Write-JknOk "Wolne miejsce na dysku aplikacji ($($appSpace.Root)): $(Format-JknBytes $appSpace.Free)."
    } else {
      Assert-JknCheck $false "Na dysku aplikacji ($($appSpace.Root)) jest wolne tylko $(Format-JknBytes $appSpace.Free), a na $appNeedFor potrzeba co najmniej $(Format-JknBytes $appNeed). Zwolnij miejsce i uruchom aktualizację ponownie."
    }
  }

  # The backup (step 4) runs in maintenance mode: how long it took last time is most of the downtime.
  $dbState = $null
  if ($envReadable) { $dbState = Get-JknDbBackupState $envMap }
  if ($dbState -and $dbState.BackupConfig) { $backupDir = [string](Get-JknProp $dbState.BackupConfig "dir" "") }
  if (-not $backupDir) { $backupDir = Get-JknEnvValue $envMap "BACKUP_DIR" (Join-Path $app "backups") }
  if (-not [System.IO.Path]::IsPathRooted($backupDir)) { $backupDir = Join-Path $app $backupDir }
  $lastBytes = [double]0
  $lastSeconds = [double]-1
  $last = $null
  if ($dbState) { $last = $dbState.LastBackup }
  if ($last) {
    $lastAt = Format-JknLocalTime ([string](Get-JknProp $last "at" ""))
    if ([bool](Get-JknProp $last "ok" $false)) {
      $lastBytes = [double](Get-JknProp $last "bytes" 0)
      $lastSeconds = [double](Get-JknProp $last "durationMs" 0) / 1000
      Write-JknInfo "Ostatnia kopia zapasowa ($lastAt) trwała $(Format-JknDuration $lastSeconds) i ma $(Format-JknBytes $lastBytes) – mniej więcej tyle potrwa krok 4."
    } else {
      Write-JknWarn "Ostatnia kopia zapasowa ($lastAt) się nie udała: $([string](Get-JknProp $last 'error' '?')). Krok 4 też może się nie udać (wtedy nic się nie zmieni) – sprawdź Panel techniczny → Kopie zapasowe."
    }
  } elseif (-not $envReadable) {
    Write-JknInfo "Nie wiem, ile trwa kopia zapasowa (bez .env nie zapytam bazy) – zwykle kilka minut, zależnie od liczby zdjęć i filmów."
  } elseif ($dbState -and -not $dbState.Ok) {
    Write-JknInfo "Nie wiem, ile trwa kopia zapasowa ($($dbState.Error)) – zwykle kilka minut, zależnie od liczby zdjęć i filmów."
  } else {
    Write-JknInfo "Nie wiem, ile trwa kopia zapasowa (brak zapisu o poprzedniej) – zwykle kilka minut, zależnie od liczby zdjęć i filmów."
  }
  $backupSpace = Get-JknFreeSpace $backupDir
  Assert-JknCheck $backupSpace.Ready "Dysk folderu kopii zapasowych ($backupDir) jest niedostępny. Podłącz go (np. dysk USB) albo zmień folder w Panel techniczny → Kopie zapasowe i uruchom aktualizację ponownie."
  if ($lastBytes -le 0 -and $backupSpace.Ready) {
    $newest = Get-NewestBackup $backupDir
    if ($newest) { $lastBytes = [double]$newest.Length }
  }
  if ($backupSpace.Ready -and $null -ne $backupSpace.Free -and $lastBytes -gt 0) {
    # As the backup itself counts (src/server/system/backup.ts): room for the copy of the files and the archive.
    $backupNeed = 2 * $lastBytes + 256MB
    Assert-JknCheck ($backupSpace.Free -ge $backupNeed) "W folderze kopii ($backupDir) jest wolne tylko $(Format-JknBytes $backupSpace.Free), a kopia przed aktualizacją potrzebuje ok. $(Format-JknBytes $backupNeed). Zwolnij miejsce i uruchom aktualizację ponownie."
  }
  $lowMinutes = 2.0
  $highMinutes = 5.0
  if ($needCi) { $lowMinutes += 3; $highMinutes += 6 }
  $estimate = ""
  if ($lastSeconds -ge 0) {
    $lowMinutes += $lastSeconds / 60
    $highMinutes += 1.3 * $lastSeconds / 60
    $estimate = "ok. {0}–{1} min" -f [Math]::Max(1, [Math]::Round($lowMinutes)), [Math]::Ceiling($highMinutes)
  } else {
    $estimate = "ok. {0}–{1} min plus czas kopii zapasowej" -f [Math]::Round($lowMinutes), [Math]::Ceiling($highMinutes)
  }
  Write-JknInfo "Szacowana przerwa w pracy aplikacji: $estimate. Odwiedzający widzą wtedy stronę `„Trwa aktualizacja`”."

  # Stable ids of the forms' server actions (Next.js reads the key at npm run build).
  $actionsKey = Get-JknEnvValue $envMap $script:JknActionsKeyName ""
  if ($actionsKey) {
    Assert-JknCheck (Test-JknActionsKey $actionsKey) "$($script:JknActionsKeyName) w .env nie jest poprawnym kluczem (base64 z 16, 24 albo 32 bajtów), więc nowa wersja by nie wystartowała. Popraw go w Notatniku uruchomionym jako administrator albo usuń tę linię – aktualizacja doda nowy klucz."
  } elseif ($envReadable) {
    Write-JknInfo "W .env nie ma jeszcze $($script:JknActionsKeyName) – dopiszę go przed budowaniem (krok 7)."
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
    Write-JknPlan "npm.cmd run db:backup (folder: $backupDir)"
  } else {
    $backupClock = [System.Diagnostics.Stopwatch]::StartNew()
    $backup = Invoke-Npm @("run", "db:backup") "Kopia zapasowa"
    foreach ($line in $backup.Lines) {
      if ($line -match 'backup written: (.+?\.tar\.gz)') { $backupFile = $Matches[1].Trim() }
    }
    if (-not $backupFile) {
      $newest = Get-NewestBackup $backupDir
      if ($newest) { $backupFile = $newest.FullName }
    }
    Write-JknOk "Kopia: $backupFile (w $(Format-JknDuration $backupClock.Elapsed.TotalSeconds))."
  }

  # ---- 5. Code -------------------------------------------------------------------
  Write-JknStep 5 $total "Pobieram nową wersję (git merge --ff-only)"
  if ($DryRun) {
    Write-JknPlan "git merge --ff-only $(Short $newCommit)"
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
    Write-JknPlan "Stop-ScheduledTask `„$TaskName`” (+ zastępcza strona na porcie), npm.cmd ci --include=dev"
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
    if (-not $envReadable) {
      Write-JknPlan "dopiszę do .env $($script:JknActionsKeyName), jeśli go tam brak (nowy losowy klucz, nie pokazuję go)"
    } elseif (-not $actionsKey) {
      Write-JknPlan "dopiszę do .env $($script:JknActionsKeyName) (nowy losowy klucz, nie pokazuję go; potem zaktualizuj kopię .env w menedżerze haseł)"
    }
    Write-JknPlan "npm.cmd run build"
  } else {
    $phase = "build"
    # Before the build: Next.js reads the key from .env while building.
    if ((Add-JknActionsKey -EnvPath $envPath -By "update-app.ps1") -eq "added") {
      $keyAdded = $true
      Write-JknOk "Dopisano do .env $($script:JknActionsKeyName) (stałe identyfikatory formularzy między wersjami)."
      Write-JknWarn "Zaktualizuj kopię pliku .env w menedżerze haseł – doszła w nim nowa linia."
    }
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
    $migrate = Invoke-JknNative -FilePath $npm -Arguments @("run", "db:migrate") -WorkingDirectory $app
    # All pending migrations run in one transaction; scripts/migrate.ts prints this line only after it committed.
    if (@($migrate.Lines | Where-Object { $_ -match 'migration\(s\) applied, schema at|schema up to date' }).Count -gt 0) { $migrated = $true }
    if ($migrate.ExitCode -ne 0) { throw "Aktualizacja bazy danych nie powiodła się (npm run db:migrate, kod $($migrate.ExitCode)). Szczegóły powyżej i w logu." }
    $migrated = $true
    [void](Invoke-Npm @("run", "db:seed") "Dane podstawowe (db:seed)")
    Write-JknOk "Baza danych aktualna."
  }

  # ---- 9. Start ---------------------------------------------------------------------
  Write-JknStep 9 $total "Uruchamiam nową wersję"
  if ($DryRun) {
    Write-JknPlan "restart zadania `„$TaskName`” (nadzorca wczytuje nową wersję), usunięcie run\maintenance.flag, czekanie na /api/health (do $ReadyTimeout s), powiadomienie."
    Write-Host ""
    Write-Host "  Plan gotowy (DryRun) – w aplikacji nic nie zmieniono." -ForegroundColor Green
    Exit-JknUpdateLock $lock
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
    $maintenanceWasOff = $true
    $since = [DateTimeOffset]::UtcNow
    Start-ScheduledTask -TaskName $TaskName
    Write-JknOk "Tryb serwisowy wyłączony, nadzorca uruchomiony w nowej wersji."
    $result = Wait-JknReady -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds $ReadyTimeout -Clock $clock
  } elseif ($alive) {
    Set-JknMaintenance -RunDir $run -On $false
    $maintenanceSet = $false
    $maintenanceWasOff = $true
    $result = Wait-JknReady -RunDir $run -EnvMap $envMap -SinceUtc $since -TimeoutSeconds $ReadyTimeout -Clock $clock
    Write-JknWarn "Nadzorca uruchomiony ręcznie działa jeszcze w starej wersji – zamknij go (Ctrl+C) i uruchom ponownie npm.cmd run serve."
  } else {
    Set-JknMaintenance -RunDir $run -On $false
    $maintenanceSet = $false
    $maintenanceWasOff = $true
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
  Write-JknInfo "Poproś pracowników, żeby zamknęli aplikację na telefonie i otworzyli ją ponownie."
  if ($keyAdded) { Write-JknWarn "Pamiętaj: zaktualizuj kopię .env w menedżerze haseł (dopisany $($script:JknActionsKeyName))." }
  Write-JknLog "DONE updated $oldCommit -> $newCommit"
  if (-not $NoNotify) {
    Show-JknNotification -Title "JKN Motors" -Text "Aplikacja zaktualizowana do wersji $version (w $seconds s)."
    Invoke-JknBeep
  }
  Exit-JknUpdateLock $lock
  Wait-JknEnter -Skip:$NoPause
  exit 0
} catch {
  $message = $_.Exception.Message
  Write-Host ""
  Write-JknFail $message
  Stop-JknFallbackPage $fallback
  $codeChanged = @("code", "deps", "build", "db", "restart") -contains $phase
  if ($phase -eq "code" -and $oldCommit -and (Get-JknHeadCommit $app $git) -eq $oldCommit) {
    # git merge refused before touching anything: the code is still the old version.
    $codeChanged = $false
  }
  if ($DryRun) {
    Write-JknInfo "Tryb próbny – w aplikacji nic nie zmieniono."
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
    # Only when db:migrate went through: a failed one rolled its single transaction back.
    $restoreNeeded = $migrationsChanged -and $migrated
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
      Exit-JknUpdateLock $lock
      Wait-JknEnter -Skip:$NoPause
      exit 1
    }
    Write-Host "  Tryb serwisowy zostaje włączony." -ForegroundColor Yellow
    Write-Host "  Najlepiej: usuń przyczynę błędu (szczegóły wyżej i w logu) i uruchom aktualizację ponownie – dokończy ją." -ForegroundColor Yellow
    Write-Host "  Jak wrócić do poprzedniej wersji ($(Short $oldCommit)), PowerShell jako administrator:" -ForegroundColor Yellow
    $steps = New-Object System.Collections.Generic.List[string]
    $steps.Add("Stop-ScheduledTask `"$TaskName`"")
    $steps.Add("cd `"$app`"")
    $steps.Add("git reset --hard $oldCommit")
    if ($needCi) { $steps.Add("npm.cmd ci --include=dev") }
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
    if ($restoreNeeded) {
      Write-JknInfo "Krok db:restore jest konieczny: nowa wersja zmieniła już strukturę bazy, a stara wersja jej nie obsłuży."
      Write-JknWarn "Nie przywracaj kopii, jeśli ktoś już pracował w nowej wersji: stracisz wpisy od czasu kopii i wiadomości mogą wyjść drugi raz – zgłoś błąd, poprawimy w kolejnej wersji."
      if ($maintenanceWasOff) { Write-JknWarn "Nowa wersja była już przez chwilę dostępna (tryb serwisowy był wyłączony) – sprawdź, czy ktoś z niej skorzystał." }
    } elseif ($migrationsChanged) {
      Write-JknInfo "Struktura bazy nie została zmieniona (migracje się nie wykonały), więc kopii nie trzeba przywracać."
    }
  }
  if ($script:JknLogFile) { Write-JknInfo "Szczegóły w logu: $($script:JknLogFile)" }
  if (-not $NoNotify -and -not $DryRun) {
    Show-JknNotification -Title "JKN Motors – aktualizacja nieudana" -Text $message -IsError
    Invoke-JknBeep -IsError
  }
  Exit-JknUpdateLock $lock
  Wait-JknEnter -Skip:$NoPause
  exit 1
} finally {
  # Safety net (idempotent): every path above already released it before waiting for Enter.
  Exit-JknUpdateLock $lock
}
