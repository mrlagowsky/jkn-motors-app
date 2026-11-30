<#
.SYNOPSIS
  JKN Motors: install the app and its database on the workshop's Windows 11 PC
  (docs/INSTALL.md, automated).

.DESCRIPTION
  Run in PowerShell "as Administrator" (it asks for the rights itself otherwise),
  from the app folder:

      powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1 -AppUrl https://app.jknmotors.pl

  or with only this file downloaded, into a new folder (it installs Git, clones
  the repository there and continues with the cloned setup.ps1):

      powershell -ExecutionPolicy Bypass -File setup.ps1 -AppDir C:\JKN\aplikacja -AppUrl https://app.jknmotors.pl

  Steps (each one is skipped when already done, so running it again is safe):
    1. checks (Windows, administrator rights)
    2. programs via winget: Node.js LTS (24 or newer), PostgreSQL 16, Git, and
       optionally FFmpeg and cloudflared
    3. the app folder: writable by Administrators and SYSTEM only (the task runs as SYSTEM)
    4. data folders outside the app: photos/videos (STORAGE_DIR) and backups (BACKUP_DIR)
    5. npm ci
    6. .env: generated when missing (never overwritten; missing values are reported,
       only a missing NEXT_SERVER_ACTIONS_ENCRYPTION_KEY is appended), readable by
       Administrators and SYSTEM only
    7. PostgreSQL role and database (UTF8)
    8. npm run db:migrate, npm run db:seed
    9. npm run build
   10. the first administrator (npm run admin:create prints the invite link)
   11. automatic start (install-autostart.ps1: Task Scheduler task "JKN Motors")
   12. desktop shortcuts: restart, update, status, the app
   13. power settings (-ConfigurePower) and Windows Update advice
   14. start, wait until the app answers, summary

  -DryRun prints every step it would take and changes nothing.
  Log: <app>\logs\setup-YYYY-MM-DD_HHmmss.log (never secrets). Generated passwords
  (PostgreSQL superuser): <DataDir>\jkn-hasla.txt, readable by Administrators only.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1 -AppUrl https://app.jknmotors.pl -AdminEmail kuba@jknmotors.pl -AdminName Kuba -InstallFfmpeg -ConfigurePower
#>
[CmdletBinding()]
param(
  # The app folder. Default: the repository this script is in (or C:\JKN\aplikacja when run on its own).
  [string]$AppDir,
  [string]$RepoUrl = "https://github.com/mrlagowsky/jkn-motors-app.git",
  [string]$Branch = "main",
  # The public https address everyone uses, e.g. https://app.jknmotors.pl (APP_URL).
  [string]$AppUrl,
  # What sits in front of the app (TRUSTED_PROXY): Cloudflare Tunnel is the recommended setup.
  [ValidateSet("cloudflare", "proxy", "none")][string]$TrustedProxy = "cloudflare",
  # Root of the data folders; photos and videos go to <DataDir>\storage.
  [string]$DataDir = "C:\JKN\dane",
  [string]$StorageDir,
  # Default: D:\JKN\kopie when a fixed D: drive exists, else C:\JKN\kopie.
  [string]$BackupDir,
  [string]$PgBinDir = "C:\Program Files\PostgreSQL\16\bin",
  [ValidateRange(1, 65535)][int]$PgPort = 5432,
  # Password of the "postgres" superuser when PostgreSQL was installed before (string or SecureString); asked for when needed.
  $PostgresPassword,
  [ValidatePattern('^[a-z_][a-z0-9_]{0,62}$')][string]$DbName = "jkn",
  [ValidatePattern('^[a-z_][a-z0-9_]{0,62}$')][string]$DbUser = "jkn",
  # The public port (the supervisor; Cloudflare Tunnel points at it) and the internal port of the web server.
  [ValidateRange(1, 65535)][int]$Port = 3000,
  [ValidateRange(1, 65535)][int]$InternalPort = 3001,
  [string]$BindHost = "127.0.0.1",
  # The first administrator (the owner); asked for when missing (Enter skips).
  [string]$AdminEmail,
  [string]$AdminName,
  [string]$AdminLastName,
  [switch]$InstallFfmpeg,
  [switch]$InstallCloudflared,
  # The token from Cloudflare Zero Trust -> Tunnels; installs the cloudflared Windows service.
  [string]$CloudflareTunnelToken,
  # Where to put the shortcuts (default: the desktop of all users).
  [string]$ShortcutDir,
  [string]$TaskName = "JKN Motors",
  # Never sleep / hibernate on mains power.
  [switch]$ConfigurePower,
  # Build again even when the build matches the code.
  [switch]$Rebuild,
  # No questions; stops when a needed value (e.g. -AppUrl) is missing.
  [switch]$Unattended,
  # Don't install programs (only check them).
  [switch]$SkipPrereqs,
  [switch]$NoAutostart,
  [switch]$NoShortcuts,
  [switch]$NoPause,
  # Print the plan only; change nothing.
  [switch]$DryRun
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# ---- Bootstrap: work in the app folder, cloning it first when needed ---------------------
$libPath = Join-Path $PSScriptRoot "lib\common.ps1"
$scriptApp = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$inRepo = (Test-Path -LiteralPath $libPath) -and (Test-Path -LiteralPath (Join-Path $scriptApp "package.json"))
if ([string]::IsNullOrWhiteSpace($AppDir)) {
  if ($inRepo) { $targetApp = $scriptApp } else { $targetApp = "C:\JKN\aplikacja" }
} else {
  $targetApp = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($AppDir).TrimEnd("\")
}

if (-not ($inRepo -and ($targetApp.TrimEnd("\") -ieq $scriptApp.TrimEnd("\")))) {
  $targetSetup = Join-Path $targetApp "scripts\windows\setup.ps1"
  $forward = @{}
  foreach ($key in $PSBoundParameters.Keys) { $forward[$key] = $PSBoundParameters[$key] }
  $forward["AppDir"] = $targetApp
  if (Test-Path -LiteralPath (Join-Path $targetApp "package.json")) {
    if (-not (Test-Path -LiteralPath $targetSetup)) { throw "W $targetApp jest aplikacja bez scripts\windows\setup.ps1. Zaktualizuj ją (git pull) albo wskaż inny folder w -AppDir." }
    Write-Host "Aplikacja jest już w $targetApp – uruchamiam jej instalator." -ForegroundColor Cyan
    & $targetSetup @forward
    exit $LASTEXITCODE
  }
  if ((Test-Path -LiteralPath $targetApp) -and @(Get-ChildItem -LiteralPath $targetApp -Force).Count -gt 0) {
    throw "Folder $targetApp nie jest pusty i nie ma w nim aplikacji. Wskaż pusty (albo nieistniejący) folder w -AppDir."
  }
  Write-Host ""
  Write-Host "JKN Motors – pobieranie aplikacji do $targetApp" -ForegroundColor Cyan
  if ($DryRun) {
    Write-Host "  PLAN   zainstaluję Git (jeśli go brak), sklonuję $RepoUrl (gałąź $Branch) do $targetApp" -ForegroundColor DarkYellow
    Write-Host "  PLAN   i uruchomię jego scripts\windows\setup.ps1 z tymi samymi parametrami." -ForegroundColor DarkYellow
    exit 0
  }
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "Uruchom PowerShell jako administrator (prawy przycisk → Uruchom jako administrator) i uruchom instalację ponownie."
  }
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
  $gitCmd = Get-Command git.exe -ErrorAction SilentlyContinue
  $gitExe = $null
  if ($gitCmd) { $gitExe = $gitCmd.Source } elseif (Test-Path -LiteralPath "$env:ProgramFiles\Git\cmd\git.exe") { $gitExe = "$env:ProgramFiles\Git\cmd\git.exe" }
  if (-not $gitExe) {
    $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $wingetCmd) { throw "Brak programu winget. Zainstaluj `„Instalator aplikacji`” (App Installer) z Microsoft Store albo Git ręcznie (git-scm.com) i uruchom ponownie." }
    Write-Host "  Instaluję Git (winget)…"
    & $wingetCmd.Source install --id Git.Git -e --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    if (Test-Path -LiteralPath "$env:ProgramFiles\Git\cmd\git.exe") { $gitExe = "$env:ProgramFiles\Git\cmd\git.exe" }
    if (-not $gitExe) { throw "Nie udało się zainstalować Git. Zainstaluj go ręcznie (winget install --id Git.Git -e) i uruchom ponownie." }
  }
  if (-not (Test-Path -LiteralPath $targetApp)) { New-Item -ItemType Directory -Path $targetApp -Force | Out-Null }
  # Administrators and SYSTEM may write (the app runs as SYSTEM), everyone else may only read.
  & icacls.exe $targetApp /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-545:(OI)(CI)RX" /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Nie udało się ustawić uprawnień folderu $targetApp." }
  Write-Host "  Klonuję $RepoUrl (gałąź $Branch)…"
  $ErrorActionPreference = "Continue"
  & $gitExe -c "safe.directory=$($targetApp.Replace('\', '/'))" clone --branch $Branch $RepoUrl $targetApp 2>&1 | ForEach-Object { Write-Host "    | $_" -ForegroundColor DarkGray }
  $cloneCode = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  if ($cloneCode -ne 0) {
    throw "git clone nie powiódł się (kod $cloneCode). Sprawdź internet i adres repozytorium ($RepoUrl), opróżnij folder $targetApp i uruchom ponownie."
  }
  if (-not (Test-Path -LiteralPath $targetSetup)) {
    throw "Gałąź `„$Branch`” repozytorium nie zawiera jeszcze aplikacji (brak scripts\windows\setup.ps1 – np. sam `„Initial commit`”). Opróżnij folder $targetApp i uruchom ponownie z gałęzią wydania, np. -Branch feature-builder (docs\INSTALL.md §3)."
  }
  & $targetSetup @forward
  exit $LASTEXITCODE
}

# ---- From here on: running from the app folder -------------------------------------------
. $libPath
Initialize-JknConsole "JKN Motors — instalacja"

if (-not $DryRun -and -not (Test-JknAdmin)) {
  if (-not $Unattended) {
    Write-Host "Proszę o uprawnienia administratora (okno Kontrola konta użytkownika)…"
    if (Start-JknElevated -ScriptPath $PSCommandPath -BoundParameters $PSBoundParameters) { exit 0 }
  }
  Write-Host "Instalacja wymaga uprawnień administratora. Otwórz PowerShell jako administrator i uruchom ją ponownie." -ForegroundColor Red
  exit 1
}

$script:JknDryRun = [bool]$DryRun
if ($Port -eq $InternalPort) { throw "-Port i -InternalPort muszą się różnić (nadzorca słucha na PORT, serwer www za nim na WEB_INTERNAL_PORT)." }
$app = Resolve-JknAppDir $targetApp
$run = Resolve-JknRunDir $app ""
$envPath = Join-Path $app ".env"
$total = 14
$interactive = -not $Unattended -and -not $DryRun
$pauseAtEnd = -not ($NoPause -or $Unattended)
$secretsFile = Join-Path (Resolve-JknPath $DataDir) "jkn-hasla.txt"
$script:stoppedServer = $false
$pgInstalledNow = $false
$pgSuperPassword = ""
$generatedEnv = $false
$db = $null
$ffmpegPath = ""
$adminLink = ""
$git = $null
$npm = $null
$psql = Join-Path $PgBinDir "psql.exe"
$startProblem = ""

# ---- Helpers ------------------------------------------------------------------------------

function ConvertTo-PlainText {
  param($Value)
  if ($null -eq $Value) { return "" }
  if ($Value -is [System.Security.SecureString]) {
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  }
  return [string]$Value
}

function Read-Answer {
  param([string]$Prompt)
  if (-not $interactive) { return "" }
  return ([string](Read-Host "  $Prompt")).Trim()
}

<# Any access for someone other than Administrators, SYSTEM, TrustedInstaller or CREATOR OWNER. #>
function Test-OpenToOthers {
  param([string]$Path)
  $trusted = @($script:JknSidAdmins, $script:JknSidSystem, "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", "S-1-3-0")
  foreach ($rule in @((Get-Acl -LiteralPath $Path).Access)) {
    if ($rule.AccessControlType -ne "Allow") { continue }
    $sid = $null
    try { $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { }
    if ($sid -and $trusted -notcontains $sid) { return $true }
  }
  return $false
}

function Save-Secret {
  param([string]$Key, [string]$Value, [string]$Comment)
  $dir = Split-Path -Parent $secretsFile
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    Set-JknAcl $dir
  }
  $bom = New-Object System.Text.UTF8Encoding $true
  if (-not (Test-Path -LiteralPath $secretsFile)) {
    [System.IO.File]::WriteAllText($secretsFile, "", $bom)
    Set-JknAcl $secretsFile
    $header = @(
      "# JKN Motors – hasła wygenerowane przez scripts\windows\setup.ps1.",
      "# Przepisz je do menedżera haseł właściciela (razem z całym plikiem .env aplikacji),",
      "# potem możesz usunąć ten plik. Czytać go mogą tylko Administratorzy.",
      "")
    [System.IO.File]::AppendAllText($secretsFile, (($header -join "`r`n") + "`r`n"), $bom)
  }
  $entry = "# {0} ({1})`r`n{2}={3}`r`n" -f $Comment, (Get-Date -Format "yyyy-MM-dd HH:mm"), $Key, $Value
  [System.IO.File]::AppendAllText($secretsFile, $entry, $bom)
}

function Read-Secret {
  param([string]$Key)
  if (-not (Test-Path -LiteralPath $secretsFile)) { return "" }
  $value = ""
  try {
    foreach ($line in [System.IO.File]::ReadAllLines($secretsFile)) {
      if ($line.StartsWith("$Key=")) { $value = $line.Substring($Key.Length + 1).Trim() }
    }
  } catch { }
  return $value
}

function Get-QuotedIdent {
  param([string]$Name)
  return '"' + $Name.Replace('"', '""') + '"'
}

function Get-QuotedLiteral {
  param([string]$Value)
  return "'" + $Value.Replace("'", "''") + "'"
}

<# Run SQL through psql (stdin, so no secret is on a command line). Returns @{ ExitCode; Output }. #>
function Invoke-Psql {
  param([string]$User, [string]$Password, [string]$Database, [string]$Sql, [string]$DbHost = "localhost", [int]$DbPort = 5432)
  $saved = @{}
  foreach ($name in @("PGPASSWORD", "PGCLIENTENCODING", "PGCONNECT_TIMEOUT")) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
  $env:PGPASSWORD = $Password
  $env:PGCLIENTENCODING = "UTF8"
  $env:PGCONNECT_TIMEOUT = "10"
  $ErrorActionPreference = "Continue"
  try {
    $psqlArgs = @("-h", $DbHost, "-p", "$DbPort", "-U", $User, "-d", $Database, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", "-")
    $output = @($Sql | & $psql @psqlArgs 2>&1 | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
    $code = $LASTEXITCODE
  } finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], "Process") }
  }
  return [pscustomobject]@{ ExitCode = [int]$code; Output = $output }
}

function ConvertFrom-DatabaseUrl {
  param([string]$Url)
  $uri = [Uri]$Url
  $user = ""
  $password = ""
  if ($uri.UserInfo) {
    $parts = $uri.UserInfo.Split([char[]]":", 2)
    $user = [Uri]::UnescapeDataString($parts[0])
    if ($parts.Count -gt 1) { $password = [Uri]::UnescapeDataString($parts[1]) }
  }
  $dbPort = $uri.Port
  if ($dbPort -le 0) { $dbPort = 5432 }
  return [pscustomobject]@{ User = $user; Password = $password; Host = $uri.Host; Port = $dbPort; Database = $uri.AbsolutePath.TrimStart("/") }
}

function Install-JknPackage {
  param([string]$Id, [string]$Name, [string[]]$Extra = @())
  $wingetCmd = Get-Command winget.exe -ErrorAction SilentlyContinue
  if (-not $wingetCmd) {
    throw "Brak programu winget (Instalator aplikacji). Zainstaluj `„Instalator aplikacji`” (App Installer) z Microsoft Store albo zainstaluj $Name ręcznie (docs\INSTALL.md §1) i uruchom setup z -SkipPrereqs."
  }
  if ($DryRun) {
    Write-JknPlan "winget install --id $Id ($Name)"
    return
  }
  Write-JknInfo "Instaluję $Name (winget, to może potrwać kilka minut)…"
  $wingetArgs = @("install", "--id", $Id, "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity") + $Extra
  $result = Invoke-JknNative -FilePath $wingetCmd.Source -Arguments $wingetArgs
  Update-JknPath
  if ($result.ExitCode -ne 0) { Write-JknWarn "winget zakończył instalację $Name kodem $($result.ExitCode) – sprawdzam, czy program jest." }
}

function Find-Ffmpeg {
  $candidates = @()
  foreach ($root in @((Join-Path $env:ProgramFiles "WinGet\Packages"), (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages"))) {
    $candidates += @(Get-ChildItem -LiteralPath $root -Filter "Gyan.FFmpeg*" -Directory -ErrorAction SilentlyContinue |
        ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Filter "ffmpeg.exe" -Recurse -File -ErrorAction SilentlyContinue } |
        ForEach-Object { $_.FullName })
  }
  $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
  if ($cmd) {
    $item = Get-Item -LiteralPath $cmd.Source
    $target = $null
    try { $target = @($item.Target)[0] } catch { }
    if ($target) { $candidates += $target } else { $candidates += $cmd.Source }
  }
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $candidate) "ffprobe.exe"))) { return $candidate }
  }
  return ""
}

function Find-Cloudflared {
  $cmd = Get-Command cloudflared.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @((Join-Path ${env:ProgramFiles(x86)} "cloudflared\cloudflared.exe"), (Join-Path $env:ProgramFiles "cloudflared\cloudflared.exe"))) {
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return ""
}

<# Stop a running server (re-run on a live install) before npm ci / build; it is started again in step 14. #>
function Stop-ServerIfRunning {
  param([string]$Why)
  if ($script:stoppedServer) { return }
  $running = (Test-JknSupervisorAlive (Read-JknStatus $run)) -or (@(Get-JknServerProcesses $app).Count -gt 0)
  if (-not $running) { return }
  if ($DryRun) {
    Write-JknPlan "zatrzymam działający serwer ($Why)"
    return
  }
  Write-JknInfo "Zatrzymuję działający serwer ($Why)…"
  $killed = Stop-JknServerGracefully -AppDir $app -RunDir $run -TaskName $TaskName
  if ($killed -gt 0) { Write-JknWarn "Zakończono $killed proces(y) serwera." }
  $script:stoppedServer = $true
}

function Get-DefaultBackupDir {
  try {
    $d = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID = 'D:'" -ErrorAction Stop
    if ($d -and [int]$d.DriveType -eq 3) { return "D:\JKN\kopie" }
  } catch { }
  return "C:\JKN\kopie"
}

function Resolve-DataPath {
  param([string]$FromEnv, [string]$FromParam, [string]$Default)
  $value = $FromEnv
  if (-not $value) { $value = $FromParam }
  if (-not $value) { $value = $Default }
  if (-not [System.IO.Path]::IsPathRooted($value)) { $value = Join-Path $app $value }
  return [System.IO.Path]::GetFullPath($value).TrimEnd("\")
}

# ---- Main ------------------------------------------------------------------------------------

try {
  Write-JknBanner "Instalacja serwera aplikacji"
  if ($DryRun) {
    Write-JknWarn "Tryb próbny (-DryRun): niczego nie zmieniam, pokazuję tylko plan."
  } else {
    $logPath = Start-JknLogFile -AppDir $app -Name "setup"
    Write-JknInfo "Log (bez haseł): $logPath"
  }

  $existingEnv = $null
  if (Test-Path -LiteralPath $envPath) { $existingEnv = Read-JknDotEnv $envPath }
  $storagePath = Resolve-DataPath (Get-JknEnvValue $existingEnv "STORAGE_DIR" "") $StorageDir (Join-Path $DataDir "storage")
  $backupPath = Resolve-DataPath (Get-JknEnvValue $existingEnv "BACKUP_DIR" "") $BackupDir (Get-DefaultBackupDir)

  # ---- 1. Checks ----------------------------------------------------------------------
  Write-JknStep 1 $total "Sprawdzam komputer"
  $os = Get-CimInstance -ClassName Win32_OperatingSystem
  Write-JknOk "$($os.Caption) (kompilacja $($os.BuildNumber))"
  if ([int]$os.BuildNumber -lt 17763) { Write-JknWarn "To starsza wersja Windows – zalecany jest Windows 10/11 z aktualizacjami." }
  if (Test-JknAdmin) { Write-JknOk "Uprawnienia administratora." } else { Write-JknWarn "(DryRun) Brak uprawnień administratora – prawdziwa instalacja ich wymaga." }
  Write-JknInfo "Folder aplikacji:   $app"
  Write-JknInfo "Zdjęcia i filmy:    $storagePath"
  Write-JknInfo "Kopie zapasowe:     $backupPath"

  # ---- 2. Programs -----------------------------------------------------------------------
  Write-JknStep 2 $total "Programy (Node.js, PostgreSQL, Git, FFmpeg, cloudflared)"
  Update-JknPath
  $nodeMajor = Get-JknNodeMajor
  if ($nodeMajor -ge 24) {
    Write-JknOk "Node.js $nodeMajor."
  } elseif ($SkipPrereqs) {
    Assert-JknCheck $false "Brak Node.js 24 lub nowszego (jest: $nodeMajor). Zainstaluj go (winget install --id OpenJS.NodeJS.LTS -e) albo uruchom bez -SkipPrereqs."
  } else {
    Install-JknPackage -Id "OpenJS.NodeJS.LTS" -Name "Node.js LTS"
    $nodeMajor = Get-JknNodeMajor
    if (-not $DryRun -and $nodeMajor -lt 24) {
      throw "Node.js 24 lub nowszy nie jest zainstalowany (node -v: $nodeMajor). Odinstaluj starszą wersję Node.js w Ustawieniach → Aplikacje i uruchom setup ponownie."
    }
    if (-not $DryRun) { Write-JknOk "Node.js $nodeMajor zainstalowany." }
  }

  if (Test-Path -LiteralPath $psql) {
    Write-JknOk "PostgreSQL ($PgBinDir)."
  } elseif ($SkipPrereqs) {
    Assert-JknCheck $false "Nie znaleziono PostgreSQL 16 w $PgBinDir. Zainstaluj go (docs\INSTALL.md §1) albo podaj -PgBinDir."
  } else {
    if ($DryRun) {
      Write-JknPlan "winget install --id PostgreSQL.PostgreSQL.16 (bez okien, port $PgPort, losowe hasło superużytkownika postgres → $secretsFile)"
    } else {
      # The installer gets a throw-away password through an option file (never on a command line);
      # it is replaced right after the installation, so whatever installer logs keep is useless.
      $initialPassword = New-JknPassword 32
      $optionFile = Join-Path $env:SystemRoot ("Temp\jkn-pg-" + [guid]::NewGuid().ToString("N") + ".txt")
      try {
        [System.IO.File]::WriteAllText($optionFile, "", $script:JknUtf8NoBom)
        Set-JknAcl $optionFile
        [System.IO.File]::WriteAllText($optionFile, "superpassword=$initialPassword`r`nserverport=$PgPort`r`n", $script:JknUtf8NoBom)
        Install-JknPackage -Id "PostgreSQL.PostgreSQL.16" -Name "PostgreSQL 16" -Extra @("--override", "--mode unattended --unattendedmodeui none --optionfile $optionFile")
      } finally {
        Remove-Item -LiteralPath $optionFile -Force -ErrorAction SilentlyContinue
      }
      if (-not (Test-Path -LiteralPath $psql)) {
        throw "PostgreSQL 16 nie zainstalował się (brak $psql). Zainstaluj go ręcznie (docs\INSTALL.md §1), zapisz hasło postgres i uruchom setup ponownie z -PostgresPassword."
      }
      $pgInstalledNow = $true
      $service = Get-Service -Name "postgresql*16*" -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($service -and $service.Status -ne "Running") { Start-Service -InputObject $service }
      $pgSuperPassword = New-JknPassword 32
      $rotate = Invoke-Psql -User "postgres" -Password $initialPassword -Database "postgres" -DbPort $PgPort -Sql ("ALTER ROLE postgres PASSWORD {0};" -f (Get-QuotedLiteral $pgSuperPassword))
      if ($rotate.ExitCode -ne 0) {
        $pgSuperPassword = $initialPassword
        Write-JknWarn "Nie udało się zmienić hasła postgres po instalacji ($($rotate.Output -join ' ')) – zostaje hasło z instalacji."
      }
      Save-Secret -Key "POSTGRES_SUPERUSER_PASSWORD" -Value $pgSuperPassword -Comment "Hasło superużytkownika `„postgres`” (PostgreSQL 16, port $PgPort)"
      Write-JknOk "PostgreSQL 16 zainstalowany; hasło superużytkownika postgres zapisane w $secretsFile."
    }
  }

  $git = Find-JknGit
  $isGitCheckout = Test-Path -LiteralPath (Join-Path $app ".git")
  if ($git) {
    Write-JknOk "Git."
  } elseif ($isGitCheckout -and -not $SkipPrereqs) {
    Install-JknPackage -Id "Git.Git" -Name "Git (do aktualizacji)"
    $git = Find-JknGit
  } elseif ($isGitCheckout) {
    Write-JknWarn "Brak Git – aktualizacje (update-app.ps1) będą wymagały jego instalacji."
  }

  $ffmpegPath = Get-JknEnvValue $existingEnv "FFMPEG_PATH" ""
  if (-not $ffmpegPath) { $ffmpegPath = Find-Ffmpeg }
  if ($ffmpegPath) {
    Write-JknOk "FFmpeg: $ffmpegPath"
  } elseif ($SkipPrereqs) {
    Write-JknInfo "FFmpeg nie jest zainstalowany (opcjonalny: filmy zostają w formacie z telefonu)."
  } else {
    $wantFfmpeg = [bool]$InstallFfmpeg
    if (-not $wantFfmpeg -and $interactive) { $wantFfmpeg = Read-JknYesNo "Zainstalować FFmpeg (konwersja filmów, żeby grały na każdym telefonie; zalecane)?" $true }
    if ($wantFfmpeg) {
      Install-JknPackage -Id "Gyan.FFmpeg" -Name "FFmpeg" -Extra @("--scope", "machine")
      if (-not $DryRun) {
        $ffmpegPath = Find-Ffmpeg
        if (-not $ffmpegPath) {
          Install-JknPackage -Id "Gyan.FFmpeg" -Name "FFmpeg (dla użytkownika)"
          $ffmpegPath = Find-Ffmpeg
        }
        if ($ffmpegPath) { Write-JknOk "FFmpeg: $ffmpegPath" } else { Write-JknWarn "Nie znaleziono ffmpeg.exe po instalacji – wpisz FFMPEG_PATH w .env ręcznie." }
      }
    } elseif ($DryRun -and -not $Unattended) {
      Write-JknPlan "zapytam, czy zainstalować FFmpeg (-InstallFfmpeg instaluje bez pytania)"
    } else {
      Write-JknInfo "FFmpeg pominięty (-InstallFfmpeg, żeby zainstalować)."
    }
  }

  $cloudflared = Find-Cloudflared
  if ($cloudflared) {
    Write-JknOk "cloudflared: $cloudflared"
  } elseif (-not $SkipPrereqs) {
    $wantCloudflared = [bool]$InstallCloudflared -or [bool]$CloudflareTunnelToken
    if (-not $wantCloudflared -and $interactive) { $wantCloudflared = Read-JknYesNo "Zainstalować cloudflared (Cloudflare Tunnel – zalecany sposób na adres https, docs\INSTALL.md §7)?" $true }
    if ($wantCloudflared) {
      Install-JknPackage -Id "Cloudflare.cloudflared" -Name "cloudflared"
      if (-not $DryRun) {
        $cloudflared = Find-Cloudflared
        if ($cloudflared) { Write-JknOk "cloudflared: $cloudflared" } else { Write-JknWarn "Nie znaleziono cloudflared.exe po instalacji." }
      }
    } elseif ($DryRun -and -not $Unattended) {
      Write-JknPlan "zapytam, czy zainstalować cloudflared (-InstallCloudflared instaluje bez pytania)"
    } else {
      Write-JknInfo "cloudflared pominięty (-InstallCloudflared, żeby zainstalować)."
    }
  }
  if ($CloudflareTunnelToken) {
    if (Get-Service -Name "cloudflared" -ErrorAction SilentlyContinue) {
      Write-JknOk "Usługa Cloudflare Tunnel (cloudflared) już jest zainstalowana."
    } elseif ($DryRun) {
      Write-JknPlan "cloudflared service install <token> (usługa Windows tunelu)"
    } elseif ($cloudflared) {
      $svc = Invoke-JknNative -FilePath $cloudflared -Arguments @("service", "install", $CloudflareTunnelToken) -NoLog -Quiet
      if ($svc.ExitCode -eq 0) { Write-JknOk "Usługa Cloudflare Tunnel zainstalowana." } else { Write-JknWarn "cloudflared service install zakończył się kodem $($svc.ExitCode) – zainstaluj tunel ręcznie (docs\INSTALL.md §7)." }
    }
  }

  # ---- 3. App folder ------------------------------------------------------------------------
  Write-JknStep 3 $total "Folder aplikacji"
  $version = "?"
  try { $version = [string]((Get-Content -LiteralPath (Join-Path $app "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json).version) } catch { }
  $head = Get-JknHeadCommit $app $git
  $headText = ""
  if ($head) { $headText = ", commit " + $head.Substring(0, [Math]::Min(7, $head.Length)) }
  Write-JknOk "JKN Motors $version w $app$headText."
  $profileRoot = [System.IO.Path]::GetFullPath((Join-Path $env:SystemDrive "Users")).TrimEnd("\") + "\"
  if (($app + "\").StartsWith($profileRoot, [StringComparison]::OrdinalIgnoreCase)) {
    Write-JknWarn "Folder aplikacji jest w profilu użytkownika. Na serwerze zalecany jest np. C:\JKN\aplikacja (setup.ps1 -AppDir C:\JKN\aplikacja)."
  } elseif (Test-JknWritableByOthers $app) {
    Invoke-JknAction "Uprawnienia folderu aplikacji: zapis tylko dla Administratorów i SYSTEM (zadanie działa jako SYSTEM), odczyt dla Użytkowników" {
      Set-JknAcl $app -UsersCanRead
    }
    if (-not $DryRun) { Write-JknOk "Folder aplikacji zabezpieczony." }
  } else {
    Write-JknOk "Uprawnienia folderu aplikacji w porządku."
  }
  $logsDir = Join-Path $app "logs"
  if (-not (Test-Path -LiteralPath $logsDir) -or (Test-OpenToOthers $logsDir)) {
    Invoke-JknAction "Folder logów $logsDir tylko dla Administratorów i SYSTEM (logi mogą zawierać dane klientów)" {
      if (-not (Test-Path -LiteralPath $logsDir)) { New-Item -ItemType Directory -Path $logsDir -Force | Out-Null }
      Set-JknAcl $logsDir
    }
  }
  if (-not $DryRun) {
    Get-ChildItem -LiteralPath (Join-Path $app "scripts\windows") -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
  }

  # ---- 4. Data folders --------------------------------------------------------------------------
  Write-JknStep 4 $total "Foldery na dane (poza folderem aplikacji)"
  foreach ($dir in @($storagePath, $backupPath)) {
    if ($dir.StartsWith($app + "\", [StringComparison]::OrdinalIgnoreCase)) {
      Write-JknWarn "$dir jest w folderze aplikacji – na serwerze ustaw w .env ścieżkę poza nim (najlepiej kopie na innym dysku)."
    }
    if (-not (Test-Path -LiteralPath $dir)) {
      Invoke-JknAction "Tworzę $dir (dostęp: Administratorzy i SYSTEM)" {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        try { Set-JknAcl $dir } catch { Write-JknWarn "Nie udało się ograniczyć dostępu do $dir ($($_.Exception.Message)) – np. dysk bez NTFS." }
      }
      if (-not $DryRun) { Write-JknOk "Utworzono $dir." }
    } elseif (Test-OpenToOthers $dir) {
      Invoke-JknAction "Ograniczam dostęp do ${dir}: tylko Administratorzy i SYSTEM (dane osobowe)" {
        try { Set-JknAcl $dir } catch { Write-JknWarn "Nie udało się ograniczyć dostępu do $dir ($($_.Exception.Message)) – np. dysk bez NTFS." }
      }
    } else {
      Write-JknOk "$dir istnieje."
    }
  }
  if ($backupPath.Substring(0, 2) -ieq $env:SystemDrive) {
    Write-JknWarn "Kopie są na tym samym dysku co system. Lepiej trzymać je na drugim dysku (-BackupDir D:\JKN\kopie) i regularnie kopiować poza komputer."
  }

  # ---- 5. Libraries ----------------------------------------------------------------------------------
  Write-JknStep 5 $total "Biblioteki aplikacji (npm ci)"
  $npm = Find-JknNpm
  if (-not $npm -and -not $DryRun) { throw "Nie znaleziono npm.cmd – zainstaluj Node.js 24 i uruchom setup ponownie." }
  if (Test-JknNeedsNpmCi $app) {
    Stop-ServerIfRunning "Windows nie pozwala podmienić używanych plików"
    Invoke-JknAction "npm.cmd ci --include=dev (kilka minut; ostrzeżenia o skryptach esbuild/unrs-resolver są niegroźne)" {
      $ci = Invoke-JknNative -FilePath $npm -Arguments @("ci", "--include=dev") -WorkingDirectory $app
      if ($ci.ExitCode -ne 0) { throw "npm ci nie powiodło się (kod $($ci.ExitCode)). Sprawdź internet i komunikaty powyżej, potem uruchom setup ponownie." }
    }
    if (-not $DryRun) { Write-JknOk "Biblioteki zainstalowane." }
  } else {
    Write-JknOk "Biblioteki są aktualne."
  }

  # ---- 6. .env ------------------------------------------------------------------------------------------
  Write-JknStep 6 $total "Konfiguracja (.env)"
  if ($existingEnv) {
    Write-JknOk ".env istnieje – nie zmieniam w nim żadnej wartości."
    $problems = @()
    $existingKey = Get-JknEnvValue $existingEnv $script:JknActionsKeyName ""
    if ($existingKey -and -not (Test-JknActionsKey $existingKey)) { $problems += "$($script:JknActionsKeyName) nie jest poprawnym kluczem (base64 z 16, 24 albo 32 bajtów) – popraw go albo usuń tę linię i uruchom setup ponownie (doda nowy)" }
    foreach ($key in @("DATABASE_URL", "SESSION_SECRET", "APP_URL", "STORAGE_DIR", "BACKUP_DIR", "PG_BIN_DIR", "TRUSTED_PROXY")) {
      if (-not (Get-JknEnvValue $existingEnv $key "")) { $problems += "brak $key" }
    }
    if ((Get-JknEnvValue $existingEnv "NODE_ENV" "") -ne "production") { $problems += "NODE_ENV powinno być production" }
    if (Get-JknEnvValue $existingEnv "TEST_DATABASE_URL" "") { $problems += "usuń TEST_DATABASE_URL (testy czyszczą tę bazę; serwer z nim nie wystartuje)" }
    if ((Get-JknEnvValue $existingEnv "DEMO_MODE" "") -eq "on") { $problems += "DEMO_MODE=on – tylko dla pokazów, nie dla działającego warsztatu" }
    $existingUrl = Get-JknEnvValue $existingEnv "APP_URL" ""
    if ($existingUrl -and -not $existingUrl.StartsWith("https://")) { $problems += "APP_URL musi zaczynać się od https:// (inaczej serwer nie wystartuje)" }
    if ($AppUrl -and $existingUrl -and ($AppUrl.TrimEnd("/") -ne $existingUrl.TrimEnd("/"))) { $problems += "APP_URL w .env różni się od -AppUrl (nie zmieniam – popraw ręcznie, jeśli trzeba)" }
    foreach ($key in $existingEnv.Keys) {
      if (([string]$existingEnv[$key]).Contains('$')) { $problems += "wartość $key zawiera znak `$ (niedozwolony)" }
    }
    foreach ($p in $problems) { Write-JknWarn ".env: $p" }
    if ($problems.Count -gt 0) { Write-JknInfo "Popraw .env w Notatniku uruchomionym jako administrator (docs\INSTALL.md §4), potem uruchom setup ponownie." }
    if (Test-OpenToOthers $envPath) {
      Invoke-JknAction "Uprawnienia .env: odczyt tylko dla Administratorów i SYSTEM (zawiera hasła)" { Set-JknAcl $envPath }
    }
    if (-not $existingKey) {
      # The one exception to "never changed": a missing key is appended (no other line is touched), before the build.
      Invoke-JknAction "Dopisuję do .env $($script:JknActionsKeyName) (nowy losowy klucz; stałe identyfikatory formularzy między wersjami)" {
        if ((Add-JknActionsKey -EnvPath $envPath -By "setup.ps1") -eq "added") {
          Write-JknOk "Dopisano do .env $($script:JknActionsKeyName)."
          Write-JknWarn "Zaktualizuj kopię pliku .env w menedżerze haseł – doszła w nim nowa linia."
        }
      }
    }
    $db = ConvertFrom-DatabaseUrl (Get-JknEnvValue $existingEnv "DATABASE_URL" "postgres://${DbUser}:@localhost:$PgPort/$DbName")
  } else {
    $appUrlValue = $AppUrl
    if (-not $appUrlValue) { $appUrlValue = Read-Answer "Publiczny adres aplikacji (https://…, np. https://app.jknmotors.pl)" }
    if (-not $appUrlValue) {
      if ($DryRun) { $appUrlValue = "https://app.example.pl" ; Write-JknWarn "(DryRun) brak -AppUrl – instalacja zapyta o adres (z -Unattended zatrzyma się)." }
      else { throw "Podaj publiczny adres aplikacji: setup.ps1 -AppUrl https://app.jknmotors.pl (docs\INSTALL.md §7)." }
    }
    $parsedUrl = $null
    if (-not [Uri]::TryCreate($appUrlValue, [UriKind]::Absolute, [ref]$parsedUrl) -or @("http", "https") -notcontains $parsedUrl.Scheme) {
      throw "Adres `„$appUrlValue`” nie jest poprawnym adresem http(s)."
    }
    $appUrlValue = $appUrlValue.TrimEnd("/")
    if ($parsedUrl.Scheme -ne "https") { Write-JknWarn "APP_URL nie zaczyna się od https:// – działający serwer tego wymaga i nie wystartuje, dopóki tego nie poprawisz w .env." }
    if (@("localhost", "127.0.0.1", "::1", "[::1]") -contains $parsedUrl.Host) { Write-JknWarn "APP_URL wskazuje ten komputer – linki w SMS/e-mailach nie otworzą się na telefonach." }

    $dbPassword = New-JknPassword 32
    $db = [pscustomobject]@{ User = $DbUser; Password = $dbPassword; Host = "localhost"; Port = $PgPort; Database = $DbName }
    $vapidPublic = ""
    $vapidPrivate = ""
    if (-not $DryRun) {
      $node = Find-JknNode
      try {
        $keys = [string](@(Get-JknNativeOutput -FilePath $node -WorkingDirectory $app -Arguments @("-e", "const k=require('web-push').generateVAPIDKeys();console.log(k.publicKey+' '+k.privateKey)")) | Select-Object -Last 1)
        $parts = $keys.Split(" ")
        if ($parts.Count -eq 2 -and $parts[0].Length -gt 40) { $vapidPublic = $parts[0]; $vapidPrivate = $parts[1] }
      } catch { }
      if (-not $vapidPublic) { Write-JknWarn "Nie udało się wygenerować kluczy powiadomień push – zostają wyłączone (PUSH_PROVIDER=fake)." }
    }
    $lines = New-Object System.Collections.Generic.List[string]
    $lines.Add("# JKN Motors - generated by scripts\windows\setup.ps1 on $(Get-Date -Format 'yyyy-MM-dd HH:mm').")
    $lines.Add("# KEEP A COPY of this whole file in the owner's password manager: SESSION_SECRET must never")
    $lines.Add("# change, and a backup can't be restored without it. Details: docs\INSTALL.md. No `"$`" in values.")
    $lines.Add("# Readable by Administrators and SYSTEM only: edit it with Notepad started as administrator.")
    $lines.Add("")
    $lines.Add("NODE_ENV=production")
    $lines.Add("DATABASE_URL=postgres://$($db.User):$($db.Password)@localhost:$PgPort/$($db.Database)")
    $lines.Add("SESSION_SECRET=$(New-JknSecret 48)")
    $lines.Add("# Server Actions encryption key (Next.js, read at npm run build): keeps the forms' ids")
    $lines.Add("# stable between versions, so a form opened before an update still works after it.")
    $lines.Add("$($script:JknActionsKeyName)=$(New-JknActionsKey)")
    $lines.Add("APP_URL=$appUrlValue")
    $lines.Add("TRUSTED_PROXY=$TrustedProxy")
    $lines.Add("")
    $lines.Add("# npm run serve: the public port (the supervisor, which also shows the maintenance page;")
    $lines.Add("# Cloudflare Tunnel points at localhost:PORT) and the internal port of the web server.")
    $lines.Add("BIND_HOST=$BindHost")
    $lines.Add("PORT=$Port")
    $lines.Add("WEB_INTERNAL_PORT=$InternalPort")
    $lines.Add("")
    $lines.Add("STORAGE_DIR=$storagePath")
    $lines.Add("BACKUP_DIR=$backupPath")
    $lines.Add("PG_BIN_DIR=$PgBinDir")
    if ($ffmpegPath) { $lines.Add("FFMPEG_PATH=$ffmpegPath") } else { $lines.Add("# FFMPEG_PATH=C:\path\to\ffmpeg.exe") }
    $lines.Add("")
    $lines.Add("# E-mail: ""fake"" sends nothing. Connect the workshop mailbox (docs\INSTALL.md section 4),")
    $lines.Add("# then restart the server (desktop shortcut ""JKN Motors - restart serwera"").")
    $lines.Add("EMAIL_PROVIDER=fake")
    $lines.Add("# EMAIL_PROVIDER=smtp")
    $lines.Add("# SMTP_HOST=smtp.your-mail-host.pl")
    $lines.Add("# SMTP_PORT=587")
    $lines.Add("# SMTP_SECURE=off")
    $lines.Add("# SMTP_USER=biuro@jknmotors.pl")
    $lines.Add("# SMTP_PASSWORD=")
    $lines.Add("# EMAIL_FROM=JKN Motors <biuro@jknmotors.pl>")
    $lines.Add("")
    $lines.Add("# SMS: ""fake"" sends nothing. SMSAPI.pl account: docs\INSTALL.md section 4.")
    $lines.Add("SMS_PROVIDER=fake")
    $lines.Add("# SMS_PROVIDER=smsapi")
    $lines.Add("# SMSAPI_TOKEN=")
    $lines.Add("")
    $lines.Add("# Push notifications (web push). The keys were generated once: never change them,")
    $lines.Add("# every phone's subscription depends on them.")
    if ($vapidPublic) {
      $lines.Add("PUSH_PROVIDER=webpush")
      $lines.Add("VAPID_PUBLIC_KEY=$vapidPublic")
      $lines.Add("VAPID_PRIVATE_KEY=$vapidPrivate")
    } else {
      $lines.Add("PUSH_PROVIDER=fake")
      $lines.Add("# Generate with: npx web-push generate-vapid-keys")
      $lines.Add("# VAPID_PUBLIC_KEY=")
      $lines.Add("# VAPID_PRIVATE_KEY=")
    }
    $lines.Add("# VAPID_SUBJECT=mailto:biuro@jknmotors.pl")
    $envText = ($lines -join "`r`n") + "`r`n"
    Invoke-JknAction "Tworzę .env (NODE_ENV=production, DATABASE_URL z nowym hasłem, SESSION_SECRET, $($script:JknActionsKeyName), APP_URL=$appUrlValue, TRUSTED_PROXY=$TrustedProxy, PORT=$Port, WEB_INTERNAL_PORT=$InternalPort, foldery, PG_BIN_DIR, FFmpeg, klucze push; e-mail i SMS: fake) – odczyt tylko dla Administratorów i SYSTEM" {
      [System.IO.File]::WriteAllText($envPath, "", $script:JknUtf8NoBom)
      Set-JknAcl $envPath
      [System.IO.File]::WriteAllText($envPath, $envText, $script:JknUtf8NoBom)
    }
    if (-not $DryRun) {
      $generatedEnv = $true
      Write-JknOk ".env utworzony. Skopiuj go do menedżera haseł właściciela."
    }
  }

  # ---- 7. Database --------------------------------------------------------------------------------------
  Write-JknStep 7 $total "Baza danych PostgreSQL"
  if ($DryRun) {
    Write-JknPlan "sprawdzę logowanie użytkownika $($db.User) do bazy $($db.Database); gdy trzeba (jako postgres): CREATE ROLE $($db.User) LOGIN PASSWORD '…'; CREATE DATABASE $($db.Database) OWNER $($db.User) ENCODING 'UTF8' TEMPLATE template0;"
  } else {
    $service = Get-Service -Name "postgresql*" -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne "Running" -and $_.StartType -ne "Disabled" } | Select-Object -First 1
    if ($service) {
      Write-JknInfo "Uruchamiam usługę $($service.Name)…"
      Start-Service -InputObject $service
    }
    $login = Invoke-Psql -User $db.User -Password $db.Password -Database $db.Database -DbHost $db.Host -DbPort $db.Port -Sql "select 1;"
    if ($login.ExitCode -eq 0) {
      Write-JknOk "Baza $($db.Database) działa, użytkownik $($db.User) się loguje."
    } else {
      $localHosts = @("localhost", "127.0.0.1", "::1", "[::1]", $env:COMPUTERNAME.ToLowerInvariant())
      if ($localHosts -notcontains $db.Host.ToLowerInvariant()) {
        throw "DATABASE_URL wskazuje inny komputer ($($db.Host)), a logowanie nie działa: $($login.Output -join ' '). Utwórz tam bazę ręcznie (docs\INSTALL.md §2)."
      }
      # Superuser needed: from this installation, the passwords file, -PostgresPassword or a question.
      $superOk = $false
      $candidates = @()
      if ($pgSuperPassword) { $candidates += $pgSuperPassword }
      $fromFile = Read-Secret "POSTGRES_SUPERUSER_PASSWORD"
      if ($fromFile) { $candidates += $fromFile }
      $fromParam = ConvertTo-PlainText $PostgresPassword
      if ($fromParam) { $candidates += $fromParam }
      foreach ($candidate in $candidates) {
        if ((Invoke-Psql -User "postgres" -Password $candidate -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql "select 1;").ExitCode -eq 0) {
          $pgSuperPassword = $candidate
          $superOk = $true
          break
        }
      }
      $attempt = 0
      while (-not $superOk -and $interactive -and $attempt -lt 3) {
        $attempt++
        $secure = Read-Host "  Hasło superużytkownika `„postgres`” (ustawione przy instalacji PostgreSQL)" -AsSecureString
        $candidate = ConvertTo-PlainText $secure
        if ((Invoke-Psql -User "postgres" -Password $candidate -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql "select 1;").ExitCode -eq 0) {
          $pgSuperPassword = $candidate
          $superOk = $true
        } else {
          Write-JknWarn "Hasło nie pasuje (albo PostgreSQL nie odpowiada)."
        }
      }
      if (-not $superOk) {
        throw "Brak dostępu do PostgreSQL jako postgres. Podaj hasło: setup.ps1 -PostgresPassword (Read-Host -AsSecureString), albo utwórz rolę i bazę ręcznie (docs\INSTALL.md §2)."
      }
      $roleLiteral = Get-QuotedLiteral $db.User
      $roleExists = (Invoke-Psql -User "postgres" -Password $pgSuperPassword -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql "select 1 from pg_roles where rolname = $roleLiteral;").Output -contains "1"
      if (-not $roleExists) {
        $create = Invoke-Psql -User "postgres" -Password $pgSuperPassword -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql ("CREATE ROLE {0} LOGIN PASSWORD {1};" -f (Get-QuotedIdent $db.User), (Get-QuotedLiteral $db.Password))
        if ($create.ExitCode -ne 0) { throw "Nie udało się utworzyć roli $($db.User): $($create.Output -join ' ')" }
        Write-JknOk "Utworzono rolę $($db.User)."
      } else {
        $fixIt = $false
        if ($interactive) { $fixIt = Read-JknYesNo "Rola $($db.User) już istnieje, ale hasło z .env nie pasuje. Ustawić jej hasło z .env?" $true }
        if (-not $fixIt) { throw "Rola $($db.User) istnieje, ale hasło w DATABASE_URL (.env) nie pasuje. Popraw .env albo hasło roli (ALTER ROLE) i uruchom ponownie." }
        $alter = Invoke-Psql -User "postgres" -Password $pgSuperPassword -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql ("ALTER ROLE {0} LOGIN PASSWORD {1};" -f (Get-QuotedIdent $db.User), (Get-QuotedLiteral $db.Password))
        if ($alter.ExitCode -ne 0) { throw "Nie udało się zmienić hasła roli $($db.User): $($alter.Output -join ' ')" }
        Write-JknOk "Hasło roli $($db.User) ustawione zgodnie z .env."
      }
      $dbLiteral = Get-QuotedLiteral $db.Database
      $encoding = @((Invoke-Psql -User "postgres" -Password $pgSuperPassword -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql "select pg_encoding_to_char(encoding) from pg_database where datname = $dbLiteral;").Output)
      if ($encoding.Count -gt 0 -and $encoding[0]) {
        if ($encoding[0] -ne "UTF8") { throw "Baza $($db.Database) istnieje, ale ma kodowanie $($encoding[0]) zamiast UTF8. Usuń ją (jeśli jest pusta) i uruchom setup ponownie." }
        Write-JknOk "Baza $($db.Database) już istnieje (UTF8)."
      } else {
        $createDb = Invoke-Psql -User "postgres" -Password $pgSuperPassword -Database "postgres" -DbHost $db.Host -DbPort $db.Port -Sql ("CREATE DATABASE {0} OWNER {1} ENCODING 'UTF8' TEMPLATE template0;" -f (Get-QuotedIdent $db.Database), (Get-QuotedIdent $db.User))
        if ($createDb.ExitCode -ne 0) { throw "Nie udało się utworzyć bazy $($db.Database): $($createDb.Output -join ' ')" }
        Write-JknOk "Utworzono bazę $($db.Database) (UTF8)."
      }
      $login = Invoke-Psql -User $db.User -Password $db.Password -Database $db.Database -DbHost $db.Host -DbPort $db.Port -Sql "select 1;"
      if ($login.ExitCode -ne 0) { throw "Użytkownik $($db.User) nadal nie może się zalogować: $($login.Output -join ' ')" }
      Write-JknOk "Logowanie do bazy działa."
    }
  }

  # ---- 8. Migrations and reference data ----------------------------------------------------------------
  Write-JknStep 8 $total "Struktura bazy i dane podstawowe (db:migrate, db:seed)"
  Invoke-JknAction "npm.cmd run db:migrate" {
    $migrate = Invoke-JknNative -FilePath $npm -Arguments @("run", "db:migrate") -WorkingDirectory $app
    if ($migrate.ExitCode -ne 0) { throw "npm run db:migrate nie powiodło się (kod $($migrate.ExitCode)) – komunikat powyżej mówi, co poprawić." }
  }
  Invoke-JknAction "npm.cmd run db:seed (katalog usług i szablony wiadomości; nigdy dane demo)" {
    $seed = Invoke-JknNative -FilePath $npm -Arguments @("run", "db:seed") -WorkingDirectory $app
    if ($seed.ExitCode -ne 0) { throw "npm run db:seed nie powiodło się (kod $($seed.ExitCode))." }
  }
  if (-not $DryRun) { Write-JknOk "Baza gotowa." }

  # ---- 9. Build ---------------------------------------------------------------------------------------------
  Write-JknStep 9 $total "Budowanie aplikacji (npm run build)"
  $head = Get-JknHeadCommit $app $git
  $hasBuild = Test-Path -LiteralPath (Join-Path $app ".next\BUILD_ID")
  $needBuild = $Rebuild -or -not $hasBuild -or ($head -and ((Get-JknBuildMarker $app) -ne $head))
  if ($needBuild) {
    Stop-ServerIfRunning "budowanie podmienia pliki działającej aplikacji"
    Invoke-JknAction "npm.cmd run build (1–3 min)" {
      $build = Invoke-JknNative -FilePath $npm -Arguments @("run", "build") -WorkingDirectory $app
      if ($build.ExitCode -ne 0) { throw "npm run build nie powiodło się (kod $($build.ExitCode)). Szczegóły powyżej i w logu." }
      Set-JknBuildMarker -AppDir $app -Commit $head
    }
    if (-not $DryRun) { Write-JknOk "Aplikacja zbudowana." }
  } else {
    Write-JknOk "Aplikacja jest już zbudowana z tej wersji (-Rebuild buduje ponownie)."
  }

  # ---- 10. First administrator -------------------------------------------------------------------------
  Write-JknStep 10 $total "Pierwszy administrator (właściciel)"
  if ($DryRun) {
    Write-JknPlan "jeśli nie ma jeszcze administratora: npm.cmd run admin:create -- --email <e-mail> --first <imię> (wypisze link zaproszenia; -AdminEmail/-AdminName albo pytanie)"
  } else {
    $countResult = Invoke-Psql -User $db.User -Password $db.Password -Database $db.Database -DbHost $db.Host -DbPort $db.Port -Sql "select count(*) from users where role = 'admin' and status <> 'deactivated';"
    $admins = 0
    if ($countResult.ExitCode -eq 0 -and @($countResult.Output).Count -gt 0) { [void][int]::TryParse([string]@($countResult.Output)[0], [ref]$admins) }
    if ($admins -gt 0) {
      Write-JknOk "Administrator już istnieje ($admins)."
    } else {
      $email = $AdminEmail
      if (-not $email) { $email = Read-Answer "E-mail właściciela – pierwszego administratora (Enter = później)" }
      $first = $AdminName
      if ($email -and -not $first) { $first = Read-Answer "Imię właściciela" }
      $last = $AdminLastName
      if ($email -and -not $last -and $interactive) { $last = Read-Answer "Nazwisko właściciela (Enter = pomiń)" }
      $unsafe = '[&|<>^%"]'
      if (-not $email -or -not $first) {
        Write-JknWarn "Pomijam – później utwórz konto: npm.cmd run admin:create -- --email <e-mail> --first <imię> (PowerShell jako administrator, w folderze aplikacji)."
      } elseif ($email -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$' -or $email -match $unsafe -or $first -match $unsafe -or ($last -and $last -match $unsafe)) {
        Write-JknWarn "Niepoprawny e-mail albo imię/nazwisko ze znakami & | < > ^ % "" – utwórz konto później: npm.cmd run admin:create -- --email <e-mail> --first <imię>"
      } else {
        $adminArgs = @("run", "admin:create", "--", "--email", $email, "--first", $first)
        if ($last) { $adminArgs += @("--last", $last) }
        # Not logged: the output holds the invite link.
        $created = Invoke-JknNative -FilePath $npm -Arguments $adminArgs -WorkingDirectory $app -NoLog
        if ($created.ExitCode -ne 0) {
          Write-JknWarn "Nie udało się utworzyć administratora (komunikat powyżej). Spróbuj później: npm.cmd run admin:create -- --email $email --first $first"
        } else {
          foreach ($line in $created.Lines) { if ($line -match '(https?://\S+)') { $adminLink = $Matches[1] } }
          Write-JknOk "Administrator $email utworzony."
          if ($adminLink) { Write-Host "         Link zaproszenia (ważny 7 dni): $adminLink" -ForegroundColor White }
          Write-JknInfo "Otwórz go na telefonie właściciela (gdy adres https działa), ustaw hasło i 2FA."
        }
      }
    }
  }

  # ---- 11. Autostart ---------------------------------------------------------------------------------------
  Write-JknStep 11 $total "Automatyczny start z Windows (Harmonogram zadań)"
  if ($NoAutostart) {
    Write-JknInfo "Pominięte (-NoAutostart)."
  } else {
    Invoke-JknAction "install-autostart.ps1: zadanie `„$TaskName`” (SYSTEM, 15 s po starcie Windows, priorytet normalny, restart po awarii, bez limitu czasu)" {
      & (Join-Path $PSScriptRoot "install-autostart.ps1") -TaskName $TaskName
    }
  }

  # ---- 12. Shortcuts ---------------------------------------------------------------------------------------
  Write-JknStep 12 $total "Skróty na pulpicie"
  $appUrlForShortcut = Get-JknEnvValue (Read-JknAppEnv $app) "APP_URL" $AppUrl
  if ($NoShortcuts) {
    Write-JknInfo "Pominięte (-NoShortcuts)."
  } else {
    $desktop = $ShortcutDir
    if (-not $desktop) { $desktop = [Environment]::GetFolderPath("CommonDesktopDirectory") }
    $powershellExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
    $icon = Get-JknIcon $app
    $restartLnk = Join-Path $desktop $script:JknShortcutNames.Restart
    $statusLnk = Join-Path $desktop $script:JknShortcutNames.Status
    $appLnk = Join-Path $desktop $script:JknShortcutNames.App
    Invoke-JknAction "Skrót `„$($script:JknShortcutNames.Restart)`” w $desktop (uruchamia jako administrator restart-app.ps1)" {
      if (-not (Test-Path -LiteralPath $desktop)) { New-Item -ItemType Directory -Path $desktop -Force | Out-Null }
      New-JknShortcut -Path $restartLnk -Target $powershellExe -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$app\scripts\windows\restart-app.ps1`"" `
        -WorkingDirectory $app -Icon $icon -Description "Szybki restart serwera aplikacji JKN Motors" -RunAsAdmin
      if (-not (Test-JknShortcutRunsAsAdmin $restartLnk)) { Write-JknWarn "Nie udało się ustawić `„Uruchom jako administrator`” w skrócie restartu (skrypt i tak poprosi o uprawnienia)." }
    }
    Invoke-JknAction "Skrót `„$($script:JknShortcutNames.Update)`” (uruchamia jako administrator update-app.ps1)" {
      [void](Install-JknUpdateShortcut -AppDir $app -Dir $desktop)
    }
    Invoke-JknAction "Skrót `„$($script:JknShortcutNames.Status)`” (status-app.ps1 -Watch)" {
      New-JknShortcut -Path $statusLnk -Target $powershellExe -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$app\scripts\windows\status-app.ps1`" -Watch" `
        -WorkingDirectory $app -Icon $icon -Description "Stan serwera aplikacji JKN Motors"
    }
    if ($appUrlForShortcut) {
      Invoke-JknAction "Skrót `„$($script:JknShortcutNames.App)`” → $appUrlForShortcut" {
        New-JknUrlShortcut -Path $appLnk -Url $appUrlForShortcut -Icon $icon
      }
    }
    if (-not $DryRun) { Write-JknOk "Skróty utworzone w $desktop." }
  }

  # ---- 13. Power and Windows Update ------------------------------------------------------------------------
  Write-JknStep 13 $total "Zasilanie i Windows Update"
  if ($ConfigurePower) {
    Invoke-JknAction "powercfg: bez uśpienia i hibernacji przy zasilaniu z sieci" {
      foreach ($setting in @("standby-timeout-ac", "hibernate-timeout-ac")) {
        $pc = Invoke-JknNative -FilePath "powercfg.exe" -Arguments @("/change", $setting, "0") -Quiet
        if ($pc.ExitCode -ne 0) { Write-JknWarn "powercfg /change $setting 0 nie powiodło się." }
      }
    }
    if (-not $DryRun) { Write-JknOk "Komputer nie będzie zasypiał przy zasilaniu z sieci." }
  } else {
    Write-JknInfo "Ustawienia → System → Zasilanie: `„Nigdy`” dla uśpienia (albo uruchom setup z -ConfigurePower)."
  }
  Write-JknInfo "Ustawienia → Windows Update → Opcje zaawansowane → Godziny aktywne: np. 6:00–23:00,"
  Write-JknInfo "żeby restarty po aktualizacjach były w nocy. Serwer startuje sam 15 s po uruchomieniu Windows."
  Write-JknInfo "W BIOS/UEFI warto włączyć start po zaniku zasilania (`„Restore on AC power loss: Power On`”)."

  # ---- 14. Start ---------------------------------------------------------------------------------------------
  Write-JknStep 14 $total "Uruchamiam serwer i sprawdzam"
  $envNow = Read-JknAppEnv $app
  $port = Get-JknPort $envNow $null
  if ($NoAutostart) {
    Write-JknInfo "Bez autostartu: uruchom serwer ręcznie w folderze aplikacji: npm.cmd run serve"
  } elseif ($DryRun) {
    Write-JknPlan "Start-ScheduledTask `„$TaskName`”, czekam do 180 s na /api/health (http://127.0.0.1:$port) i proces w tle."
  } else {
    $status = Read-JknStatus $run
    $since = [DateTimeOffset]::MinValue
    if ((Test-JknSupervisorAlive $status) -and -not $script:stoppedServer) {
      Write-JknOk "Serwer już działa."
    } else {
      $since = [DateTimeOffset]::UtcNow
      Start-ScheduledTask -TaskName $TaskName
      Write-JknOk "Zadanie `„$TaskName`” uruchomione."
      $script:stoppedServer = $false
    }
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $ready = Wait-JknReady -RunDir $run -EnvMap $envNow -SinceUtc $since -TimeoutSeconds 180 -AllowMaintenance -Clock $clock
    if (-not $ready.Ready) {
      $startProblem = "Serwer nie był gotowy po 180 s ($($ready.LastLine))."
      $detail = [string](Get-JknProp $ready.Status "detail" "")
      if ($detail) { $startProblem += " Powód: $detail" }
      Write-JknFail $startProblem
      Show-JknLogTail -AppDir $app -Lines 20
    } elseif ($ready.Maintenance) {
      Write-JknWarn "Serwer działa w trybie serwisowym (run\maintenance.flag) – aplikacja wróci po jego wyłączeniu."
    } else {
      Write-JknOk "Aplikacja odpowiada na http://127.0.0.1:$port"
      if ($since -ne [DateTimeOffset]::MinValue -and -not (Wait-JknWorker -RunDir $run -EnvMap $envNow -SinceUtc $since -TimeoutSeconds 60 -Clock $clock)) {
        Write-JknWarn "Proces w tle nie zgłosił się w 60 s – sprawdź Stan systemu albo logs\worker-*.log."
      }
      if ($ready.Health -and $ready.Health.Status -eq "error") {
        $labels = @($ready.Health.Problems | ForEach-Object { Get-JknProblemLabel ([string]$_) })
        Write-JknInfo ("Kontrola zgłasza (normalne tuż po instalacji): " + ($labels -join "; ") + ".")
      }
    }
  }

  # ---- Summary ------------------------------------------------------------------------------------------------
  $finalEnv = Read-JknAppEnv $app
  $finalUrl = Get-JknEnvValue $finalEnv "APP_URL" $AppUrl
  Write-Host ""
  if ($DryRun) {
    Write-Host "  Plan gotowy (DryRun) – nic nie zmieniono." -ForegroundColor Green
  } elseif ($startProblem) {
    Write-Host "  Instalacja zakończona, ale serwer jeszcze nie działa – patrz wyżej." -ForegroundColor Yellow
  } else {
    Write-Host "  Instalacja zakończona." -ForegroundColor Green
  }
  Write-Host ""
  Write-Host "  Adres aplikacji:      $finalUrl  (na tym komputerze: http://127.0.0.1:$port)"
  Write-Host "  Folder aplikacji:     $app"
  Write-Host "  Logi:                 $app\logs"
  Write-Host "  Zdjęcia i filmy:      $storagePath"
  Write-Host "  Kopie zapasowe:       $backupPath  (co noc o 02:30)"
  if (Test-Path -LiteralPath $secretsFile) { Write-Host "  Hasła (tylko admin):  $secretsFile" -ForegroundColor Yellow }
  Write-Host "  Panel techniczny:     w aplikacji: Więcej → Administracja → Panel techniczny (kopie zapasowe, restart)"
  Write-Host "  Na pulpicie:          `„JKN Motors - restart serwera`”, `„JKN Motors - stan serwera`”, `„JKN Motors - aplikacja`”"
  Write-Host "  Aktualizacja:         powershell -ExecutionPolicy Bypass -File `"$app\scripts\windows\update-app.ps1`""
  Write-Host ""
  Write-Host "  Następne kroki:" -ForegroundColor Cyan
  Write-Host "   1. Skopiuj cały plik .env$(if (Test-Path -LiteralPath $secretsFile) { ' i plik z hasłami' }) do menedżera haseł właściciela."
  Write-Host "   2. Adres https z internetu: Cloudflare Tunnel → docs\INSTALL.md §7 (usługa HTTP, URL 127.0.0.1:$port – nie localhost)."
  Write-Host "   3. E-mail (SMTP) i SMS (SMSAPI) → docs\INSTALL.md §4; po zmianie .env kliknij `„JKN Motors - restart serwera`”."
  if ($adminLink) { Write-Host "   4. Otwórz link zaproszenia na telefonie właściciela, ustaw hasło i 2FA." }
  else { Write-Host "   4. Zaloguj się jako właściciel: $finalUrl/zespol/logowanie" }
  Write-Host "   5. Administracja → Ustawienia i Stan systemu → docs\INSTALL.md §9; kopie poza komputer → §10."
  Write-JknLog "DONE setup (startProblem: $startProblem)"
  Wait-JknEnter -Skip:(-not $pauseAtEnd)
  if ($startProblem) { exit 1 }
  exit 0
} catch {
  Write-Host ""
  Write-JknFail $_.Exception.Message
  if ($script:stoppedServer -and -not $DryRun -and (Get-JknTask $TaskName) -and (Test-Path -LiteralPath (Join-Path $app "node_modules\tsx\dist\cli.mjs"))) {
    try { Start-ScheduledTask -TaskName $TaskName; Write-JknInfo "Serwer, który zatrzymałem, uruchomiony ponownie." } catch { }
  }
  if ($script:JknLogFile) { Write-JknInfo "Szczegóły w logu: $($script:JknLogFile)" }
  Write-JknInfo "Po usunięciu przyczyny uruchom setup ponownie – zrobione kroki zostaną pominięte."
  Wait-JknEnter -Skip:(-not $pauseAtEnd)
  exit 1
}
