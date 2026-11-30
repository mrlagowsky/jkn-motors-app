<#
  Shared helpers for the JKN Motors Windows scripts (setup, restart-app,
  status-app, update-app, install/uninstall-autostart). Dot-source it:

      . (Join-Path $PSScriptRoot "lib\common.ps1")

  Windows PowerShell 5.1 compatible. Owner-facing text is Polish, comments are
  English. The control files in run\ follow src/server/system/supervisor-control.ts
  (status.json written by the supervisor; restart.request and maintenance.flag
  written by us, JSON without a BOM, temp file + rename).
#>
Set-StrictMode -Version Latest

# The app folder is two levels above scripts\windows (this file lives in scripts\windows\lib).
$script:JknLibDir = $PSScriptRoot
$script:JknScriptsDir = Split-Path -Parent $PSScriptRoot
$script:JknDefaultAppDir = Split-Path -Parent (Split-Path -Parent $script:JknScriptsDir)
$script:JknDefaultTaskName = "JKN Motors"
# STATUS_STALE_MS in supervisor-control.ts: an older status.json no longer describes a running supervisor.
$script:JknStatusStaleSeconds = 10
$script:JknLogFile = $null
$script:JknDryRun = $false
$script:JknUtf8NoBom = New-Object System.Text.UTF8Encoding $false

# Well-known SIDs, so the ACLs work on a Polish Windows too ("Administratorzy").
$script:JknSidAdmins = "S-1-5-32-544"
$script:JknSidSystem = "S-1-5-18"
$script:JknSidUsers = "S-1-5-32-545"

# ---- Console ---------------------------------------------------------------

function Initialize-JknConsole {
  param([string]$Title)
  # Node prints UTF-8; without this its Polish letters and the "✓" come out garbled.
  try { [Console]::OutputEncoding = $script:JknUtf8NoBom } catch { }
  $script:OutputEncoding = $script:JknUtf8NoBom
  if ($Title) { try { $Host.UI.RawUI.WindowTitle = $Title } catch { } }
}

function Write-JknBanner {
  param([string]$Title)
  Write-Host ""
  Write-Host "  /// " -ForegroundColor Red -NoNewline
  Write-Host "JKN MOTORS" -ForegroundColor White
  Write-Host "  $Title" -ForegroundColor White
  Write-Host ""
}

function Write-JknLog {
  param([string]$Text)
  if (-not $script:JknLogFile) { return }
  try {
    $line = "{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Text
    [System.IO.File]::AppendAllText($script:JknLogFile, $line + [Environment]::NewLine, $script:JknUtf8NoBom)
  } catch { }
}

function Write-JknStep {
  param([int]$Number, [int]$Total, [string]$Text)
  Write-Host ""
  Write-Host ("[{0}/{1}] {2}" -f $Number, $Total, $Text) -ForegroundColor Cyan
  Write-JknLog ("[{0}/{1}] {2}" -f $Number, $Total, $Text)
}

function Write-JknOk {
  param([string]$Text)
  Write-Host "  OK     " -ForegroundColor Green -NoNewline
  Write-Host $Text
  Write-JknLog "OK $Text"
}

function Write-JknInfo {
  param([string]$Text)
  Write-Host "         $Text" -ForegroundColor Gray
  Write-JknLog "   $Text"
}

function Write-JknWarn {
  param([string]$Text)
  Write-Host "  UWAGA  " -ForegroundColor Yellow -NoNewline
  Write-Host $Text -ForegroundColor Yellow
  Write-JknLog "WARN $Text"
}

function Write-JknFail {
  param([string]$Text)
  Write-Host "  BŁĄD   " -ForegroundColor Red -NoNewline
  Write-Host $Text -ForegroundColor Red
  Write-JknLog "ERROR $Text"
}

function Write-JknPlan {
  param([string]$Text)
  Write-Host "  PLAN   " -ForegroundColor DarkYellow -NoNewline
  Write-Host $Text -ForegroundColor DarkYellow
}

<# Runs $Action, or in -DryRun only prints what it would do. #>
function Invoke-JknAction {
  param([Parameter(Mandatory = $true)][string]$What, [Parameter(Mandatory = $true)][scriptblock]$Action)
  if ($script:JknDryRun) {
    Write-JknPlan $What
    return
  }
  Write-JknLog "DO $What"
  & $Action
}

<# Stop with $Message when $Ok is false; in -DryRun only warn, so the whole plan is shown. #>
function Assert-JknCheck {
  param([bool]$Ok, [string]$Message)
  if ($Ok) { return }
  if ($script:JknDryRun) {
    Write-JknWarn "(DryRun) $Message"
    return
  }
  throw $Message
}

function Read-JknYesNo {
  param([string]$Question, [bool]$Default = $true)
  $hint = "t/N"
  if ($Default) { $hint = "T/n" }
  while ($true) {
    $answer = Read-Host "  $Question [$hint]"
    if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
    switch -Regex ($answer.Trim().ToLowerInvariant()) {
      "^(t|tak|y|yes)$" { return $true }
      "^(n|nie|no)$" { return $false }
    }
    Write-Host "  Wpisz T (tak) albo N (nie)." -ForegroundColor Yellow
  }
}

function Wait-JknEnter {
  param([switch]$Skip)
  if ($Skip) { return }
  Write-Host ""
  try { [void](Read-Host "Naciśnij Enter, aby zamknąć") } catch { }
}

function Test-JknAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

<# Quote one argument for powershell.exe / Start-Process (Windows command-line rules). #>
function Format-JknArgument {
  param([string]$Value)
  if ($Value -notmatch '[\s"]' -and $Value -ne "") { return $Value }
  $escaped = ($Value -replace '(\\+)$', '$1$1') -replace '"', '\"'
  return '"' + $escaped + '"'
}

<# Re-run the calling script elevated (UAC prompt) with the same parameters. Returns $true when the elevated copy was started. #>
function Start-JknElevated {
  param([Parameter(Mandatory = $true)][string]$ScriptPath, [System.Collections.IDictionary]$BoundParameters)
  $argList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Format-JknArgument $ScriptPath))
  if ($BoundParameters) {
    foreach ($key in $BoundParameters.Keys) {
      $value = $BoundParameters[$key]
      if ($value -is [System.Management.Automation.SwitchParameter]) {
        if ($value.IsPresent) { $argList += "-$key" }
      } elseif ($value -is [System.Security.SecureString]) {
        # Can't travel on a command line: the elevated copy asks for it again.
        continue
      } elseif ($null -ne $value) {
        $argList += "-$key"
        $argList += (Format-JknArgument ([string]$value))
      }
    }
  }
  try {
    Start-Process -FilePath "powershell.exe" -Verb RunAs -ArgumentList $argList | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Update-JknPath {
  $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [Environment]::GetEnvironmentVariable("Path", "User")
  $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ";"
}

# ---- Files, folders, secrets --------------------------------------------------

<# Absolute path, relative ones against the PowerShell location (not the process's current directory). #>
function Resolve-JknPath {
  param([string]$Path)
  return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd("\")
}

function Resolve-JknAppDir {
  param([string]$AppDir)
  if ([string]::IsNullOrWhiteSpace($AppDir)) { $AppDir = $script:JknDefaultAppDir }
  return (Resolve-JknPath $AppDir)
}

function Resolve-JknRunDir {
  param([string]$AppDir, [string]$RunDir)
  if (-not [string]::IsNullOrWhiteSpace($RunDir)) { return (Resolve-JknPath $RunDir) }
  return (Join-Path $AppDir "run")
}

<# Start a log file in <app>\logs (name-YYYY-MM-DD_HHmmss.log) and drop our own logs older than 90 days. #>
function Start-JknLogFile {
  param([string]$AppDir, [string]$Name)
  $dir = Join-Path $AppDir "logs"
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $cutoff = (Get-Date).AddDays(-90)
  Get-ChildItem -LiteralPath $dir -Filter "$Name-*.log" -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    Remove-Item -Force -ErrorAction SilentlyContinue
  $script:JknLogFile = Join-Path $dir ("{0}-{1}.log" -f $Name, (Get-Date -Format "yyyy-MM-dd_HHmmss"))
  [System.IO.File]::WriteAllText($script:JknLogFile, "", $script:JknUtf8NoBom)
  return $script:JknLogFile
}

<# Parse a .env file (KEY=value, # comments, optional quotes) into an ordered dictionary. Values may be secrets: never print them. #>
function Read-JknDotEnv {
  param([string]$Path)
  $values = [ordered]@{}
  if (-not (Test-Path -LiteralPath $Path)) { return $values }
  foreach ($raw in [System.IO.File]::ReadAllLines($Path)) {
    $line = $raw.Trim()
    if ($line -eq "" -or $line.StartsWith("#")) { continue }
    if ($line.StartsWith("export ")) { $line = $line.Substring(7).TrimStart() }
    $eq = $line.IndexOf("=")
    if ($eq -lt 1) { continue }
    $key = $line.Substring(0, $eq).Trim()
    $value = $line.Substring($eq + 1).Trim()
    $quoted = $value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))
    if ($quoted) {
      $value = $value.Substring(1, $value.Length - 2)
    } else {
      $hash = $value.IndexOf(" #")
      if ($hash -ge 0) { $value = $value.Substring(0, $hash).TrimEnd() }
    }
    $values[$key] = $value
  }
  return $values
}

function Get-JknEnvValue {
  param([System.Collections.IDictionary]$EnvMap, [string]$Key, [string]$Default = "")
  if ($EnvMap -and $EnvMap.Contains($Key) -and -not [string]::IsNullOrWhiteSpace([string]$EnvMap[$Key])) { return [string]$EnvMap[$Key] }
  return $Default
}

<# .env of the app; an empty map when it is missing or can't be read (it is readable by administrators only). #>
function Read-JknAppEnv {
  param([string]$AppDir)
  try { return (Read-JknDotEnv (Join-Path $AppDir ".env")) } catch { return [ordered]@{} }
}

<# Random password of letters and digits (no characters that need quoting in a URL, SQL or .env). #>
function New-JknPassword {
  param([int]$Length = 32)
  $alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  $chars = New-Object System.Text.StringBuilder
  $buffer = New-Object byte[] 1
  try {
    while ($chars.Length -lt $Length) {
      $rng.GetBytes($buffer)
      # Rejection sampling keeps every character equally likely.
      if ($buffer[0] -lt (256 - (256 % $alphabet.Length))) { [void]$chars.Append($alphabet[$buffer[0] % $alphabet.Length]) }
    }
  } finally { $rng.Dispose() }
  return $chars.ToString()
}

<# Random secret: $Bytes random bytes as base64url (SESSION_SECRET). #>
function New-JknSecret {
  param([int]$Bytes = 48)
  $data = New-Object byte[] $Bytes
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  try { $rng.GetBytes($data) } finally { $rng.Dispose() }
  return ([Convert]::ToBase64String($data)).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

# ---- NEXT_SERVER_ACTIONS_ENCRYPTION_KEY -------------------------------------------
# Next.js reads it from .env at `next build` (the ids of the forms' server actions are
# derived from it, and it is embedded in the build) and again when the server runs.
# With a stable key, a form opened before an update keeps working after it. Standard
# base64 (atob), not base64url, of 16, 24 or 32 bytes: src/server/env.ts checks the same.

$script:JknActionsKeyName = "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY"

<# A new key: 32 random bytes as standard base64. Never print or log it. #>
function New-JknActionsKey {
  $data = New-Object byte[] 32
  $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
  try { $rng.GetBytes($data) } finally { $rng.Dispose() }
  return [Convert]::ToBase64String($data)
}

<# True when $Value is standard base64 of 16, 24 or 32 bytes (as Next.js and src/server/env.ts read it). #>
function Test-JknActionsKey {
  param([string]$Value)
  if ([string]::IsNullOrEmpty($Value) -or $Value -cnotmatch '^[A-Za-z0-9+/]+={0,2}$') { return $false }
  if ($Value.Contains("=") -and ($Value.Length % 4) -ne 0) { return $false }
  $bare = $Value.TrimEnd("=")
  if (($bare.Length % 4) -eq 1) { return $false }
  try { $bytes = [Convert]::FromBase64String($bare + ("=" * ((4 - $bare.Length % 4) % 4))) } catch { return $false }
  return @(16, 24, 32) -contains $bytes.Length
}

<#
  Make sure the .env at $EnvPath has NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: appends a new
  one when it is missing or empty (the last line wins in every .env reader the app uses),
  never changes an existing value or any other line, and keeps the file's access list.
  Returns "present" or "added". Never prints or logs the value.
#>
function Add-JknActionsKey {
  param([Parameter(Mandatory = $true)][string]$EnvPath, [string]$By = "scripts\windows")
  if (Get-JknEnvValue (Read-JknDotEnv $EnvPath) $script:JknActionsKeyName "") { return "present" }
  $bytes = [System.IO.File]::ReadAllBytes($EnvPath)
  if ($bytes.Length -ge 2 -and (($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) -or ($bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF))) {
    throw "Plik .env jest zapisany w UTF-16, a aplikacja czyta UTF-8. Zapisz go w Notatniku jako UTF-8 i uruchom ponownie."
  }
  $text = [System.Text.Encoding]::UTF8.GetString($bytes)
  $nl = "`n"
  if ($text.Contains("`r`n")) { $nl = "`r`n" }
  $block = ""
  if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $block += $nl }
  $block += $nl
  $block += "# Server Actions encryption key (Next.js), added by $By on $(Get-Date -Format 'yyyy-MM-dd HH:mm')." + $nl
  $block += "# Keeps the forms' ids stable between versions, so a form opened before an update" + $nl
  $block += "# still works after it. Keep it; a change takes effect only with the next npm run build." + $nl
  $block += "$($script:JknActionsKeyName)=$(New-JknActionsKey)" + $nl
  # Appending keeps every existing line and the file's ACL (Administrators and SYSTEM only).
  [System.IO.File]::AppendAllText($EnvPath, $block, $script:JknUtf8NoBom)
  return "added"
}

<# Owner-only ACL: Administrators and SYSTEM full control, nothing inherited. Optionally Users may read (app folder). #>
function Set-JknAcl {
  param([Parameter(Mandatory = $true)][string]$Path, [switch]$UsersCanRead)
  $isDir = Test-Path -LiteralPath $Path -PathType Container
  $inherit = ""
  if ($isDir) { $inherit = "(OI)(CI)" }
  $grants = @("*$($script:JknSidAdmins):$($inherit)F", "*$($script:JknSidSystem):$($inherit)F")
  if ($UsersCanRead) { $grants += "*$($script:JknSidUsers):$($inherit)RX" }
  $icaclsArgs = @($Path, "/inheritance:r", "/grant:r") + $grants + @("/Q")
  $ErrorActionPreference = "Continue"
  $output = & icacls.exe @icaclsArgs 2>&1
  if ($LASTEXITCODE -ne 0) { throw "Nie udało się ustawić uprawnień do $Path (icacls: $($output -join ' '))." }
  # Drop explicit entries of anyone else (e.g. the account that created the folder).
  $keep = @($script:JknSidAdmins, $script:JknSidSystem)
  if ($UsersCanRead) { $keep += $script:JknSidUsers }
  $others = @()
  foreach ($rule in @((Get-Acl -LiteralPath $Path).Access)) {
    if ($rule.IsInherited) { continue }
    $sid = $null
    try { $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { }
    if ($sid -and $keep -notcontains $sid -and $others -notcontains "*$sid") { $others += "*$sid" }
  }
  if ($others.Count -gt 0) {
    $output = & icacls.exe (@($Path, "/remove:g") + $others + @("/Q")) 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Nie udało się ustawić uprawnień do $Path (icacls: $($output -join ' '))." }
  }
}

<# True when someone other than Administrators, SYSTEM, TrustedInstaller or CREATOR OWNER may change files in $Path. #>
function Test-JknWritableByOthers {
  param([string]$Path)
  $trusted = @($script:JknSidAdmins, $script:JknSidSystem, "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", "S-1-3-0")
  # Pure write bits (Modify / FullControl include read bits, so they can't be used as a mask),
  # plus GENERIC_ALL / GENERIC_WRITE as they appear in inherit-only entries.
  $writeMask = [long](0x2 -bor 0x4 -bor 0x10 -bor 0x40 -bor 0x100 -bor 0x10000 -bor 0x40000 -bor 0x80000)
  $genericMask = [long](0x10000000 -bor 0x40000000)
  foreach ($rule in @((Get-Acl -LiteralPath $Path).Access)) {
    if ($rule.AccessControlType -ne "Allow") { continue }
    $rights = [long]$rule.FileSystemRights
    if (($rights -band $writeMask) -eq 0 -and ($rights -band $genericMask) -eq 0) { continue }
    $sid = $null
    try { $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { }
    if ($sid -and $trusted -notcontains $sid) { return $true }
  }
  return $false
}

# ---- Native commands -----------------------------------------------------------

<#
  Run a program, showing its output live and copying it to the log file.
  -NoLog keeps the output out of the log (invite links, anything secret).
  Returns @{ ExitCode; Lines }.
#>
function Invoke-JknNative {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [string]$WorkingDirectory,
    [switch]$NoLog,
    [switch]$Quiet
  )
  # Native stderr arrives as error records; with "Stop" the first one would abort the script.
  $ErrorActionPreference = "Continue"
  $lines = New-Object System.Collections.Generic.List[string]
  $writer = $null
  if ($script:JknLogFile -and -not $NoLog) {
    $writer = New-Object System.IO.StreamWriter($script:JknLogFile, $true, $script:JknUtf8NoBom)
    $writer.AutoFlush = $true
  }
  $pushed = $false
  try {
    if ($WorkingDirectory) { Push-Location -LiteralPath $WorkingDirectory; $pushed = $true }
    & $FilePath @Arguments 2>&1 | ForEach-Object {
      $line = [string]$_
      $lines.Add($line)
      if ($writer) { $writer.WriteLine("    | $line") }
      if (-not $Quiet) { Write-Host "    | $line" -ForegroundColor DarkGray }
    }
    $code = $LASTEXITCODE
    if ($null -eq $code) { $code = 0 }
  } finally {
    if ($pushed) { Pop-Location }
    if ($writer) { $writer.Dispose() }
  }
  return [pscustomobject]@{ ExitCode = [int]$code; Lines = $lines.ToArray() }
}

<# Run a program quietly and return its stdout (trimmed lines); throws when it fails unless -AllowFailure. #>
function Get-JknNativeOutput {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [string]$WorkingDirectory,
    [switch]$AllowFailure
  )
  $ErrorActionPreference = "Continue"
  $pushed = $false
  try {
    if ($WorkingDirectory) { Push-Location -LiteralPath $WorkingDirectory; $pushed = $true }
    $stdout = @()
    $stderr = @()
    & $FilePath @Arguments 2>&1 | ForEach-Object {
      if ($_ -is [System.Management.Automation.ErrorRecord]) { $stderr += [string]$_ } else { $stdout += [string]$_ }
    }
    $code = $LASTEXITCODE
  } finally {
    if ($pushed) { Pop-Location }
  }
  if ($code -ne 0 -and -not $AllowFailure) {
    $name = Split-Path -Leaf $FilePath
    throw "$name $($Arguments -join ' ') zakończył się błędem ($code): $(($stderr + $stdout) -join ' ')"
  }
  # Unrolled on purpose: callers wrap the result in @(...).
  return [string[]]@($stdout | ForEach-Object { $_.TrimEnd() })
}

function Find-JknNpm {
  $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidate = Join-Path $env:ProgramFiles "nodejs\npm.cmd"
  if (Test-Path -LiteralPath $candidate) { return $candidate }
  return $null
}

function Find-JknNode {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidate = Join-Path $env:ProgramFiles "nodejs\node.exe"
  if (Test-Path -LiteralPath $candidate) { return $candidate }
  return $null
}

function Find-JknGit {
  $cmd = Get-Command git.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @((Join-Path $env:ProgramFiles "Git\cmd\git.exe"), (Join-Path ${env:ProgramFiles(x86)} "Git\cmd\git.exe"))) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
  }
  # GitHub Desktop's bundled git (developer PCs). Newest version first: as numbers, so app-3.6.11 comes before app-3.6.7.
  $desktop = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "GitHubDesktop") -Filter "app-*" -Directory -ErrorAction SilentlyContinue |
    Sort-Object -Property @{ Expression = { ConvertTo-JknVersion $_.Name.Substring(4) } }, Name -Descending |
    ForEach-Object { Join-Path $_.FullName "resources\app\git\cmd\git.exe" } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  return $desktop
}

<# "3.6.11" as a [version] for sorting; 0.0 when it isn't one. #>
function ConvertTo-JknVersion {
  param([string]$Text)
  $parsed = $null
  if ([version]::TryParse($Text, [ref]$parsed)) { return $parsed }
  return [version]"0.0"
}

<#
  The branch on the git server that $Branch (a local branch) follows: its upstream
  (git branch -vv shows it in brackets). Returns @{ Remote; Branch }, or $null when
  it has none (or follows a local branch).
#>
function Get-JknUpstreamBranch {
  param([string]$Git, [string]$AppDir, [string]$Branch)
  if (-not $Git -or [string]::IsNullOrWhiteSpace($Branch) -or $Branch -eq "HEAD") { return $null }
  $remote = [string](@(Get-JknNativeOutput -FilePath $Git -Arguments (Get-JknGitArgs $AppDir @("config", "--get", "branch.$Branch.remote")) -AllowFailure) | Select-Object -First 1)
  $merge = [string](@(Get-JknNativeOutput -FilePath $Git -Arguments (Get-JknGitArgs $AppDir @("config", "--get", "branch.$Branch.merge")) -AllowFailure) | Select-Object -First 1)
  if ([string]::IsNullOrWhiteSpace($remote) -or $remote -eq "." -or [string]::IsNullOrWhiteSpace($merge)) { return $null }
  $name = $merge.Trim()
  if ($name.StartsWith("refs/heads/")) { $name = $name.Substring(11) }
  return [pscustomobject]@{ Remote = $remote.Trim(); Branch = $name }
}

<#
  One update at a time: a named mutex for the whole computer. Returns @{ Mutex; Busy };
  Busy is true when another update (or its -DryRun) holds it. Release with Exit-JknUpdateLock.
  Windows frees the mutex by itself when the process that holds it ends.
#>
function Enter-JknUpdateLock {
  param([string]$Name = "Global\JknMotorsUpdate")
  $mutex = $null
  try {
    $mutex = New-Object System.Threading.Mutex($false, $Name)
  } catch {
    # An elevated run created it (its access list keeps other users out): it is running now.
    $ex = $_.Exception
    while ($ex) {
      if ($ex -is [System.UnauthorizedAccessException]) { return [pscustomobject]@{ Mutex = $null; Busy = $true } }
      $ex = $ex.InnerException
    }
    Write-JknWarn "Nie udało się sprawdzić, czy trwa inna aktualizacja ($($_.Exception.Message)) – kontynuuję."
    return [pscustomobject]@{ Mutex = $null; Busy = $false }
  }
  $acquired = $false
  try {
    $acquired = $mutex.WaitOne(0)
  } catch {
    # Abandoned: the previous holder ended without releasing it; the mutex is ours now.
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [System.Threading.AbandonedMutexException])) { $ex = $ex.InnerException }
    if ($ex) { $acquired = $true } else { $mutex.Dispose(); throw }
  }
  if (-not $acquired) {
    $mutex.Dispose()
    return [pscustomobject]@{ Mutex = $null; Busy = $true }
  }
  return [pscustomobject]@{ Mutex = $mutex; Busy = $false }
}

function Exit-JknUpdateLock {
  param($Lock)
  if ($null -eq $Lock -or $null -eq $Lock.Mutex) { return }
  try { $Lock.Mutex.ReleaseMutex() } catch { }
  try { $Lock.Mutex.Dispose() } catch { }
  $Lock.Mutex = $null
}

<# git with safe.directory for this folder (the app folder is owned by Administrators, git may call it "dubious"). #>
function Get-JknGitArgs {
  param([string]$AppDir, [string[]]$Arguments)
  return @("--no-optional-locks", "-c", "safe.directory=$($AppDir.Replace('\', '/'))", "-C", $AppDir) + $Arguments
}

<# Node.js major version, or 0 when node isn't installed. #>
function Get-JknNodeMajor {
  $node = Find-JknNode
  if (-not $node) { return 0 }
  try {
    $version = [string](@(Get-JknNativeOutput -FilePath $node -Arguments @("-v") -AllowFailure) | Select-Object -First 1)
    if ($version -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch { }
  return 0
}

# ---- Supervisor control files (supervisor-control.ts) ----------------------------

function Get-JknProp {
  param($Object, [string]$Name, $Default = $null)
  if ($null -eq $Object) { return $Default }
  $prop = $Object.PSObject.Properties[$Name]
  if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
  return $prop.Value
}

function ConvertTo-JknDate {
  param([string]$Iso)
  if ([string]::IsNullOrWhiteSpace($Iso)) { return $null }
  $parsed = [DateTimeOffset]::MinValue
  $styles = [Globalization.DateTimeStyles]::AssumeUniversal
  if ([DateTimeOffset]::TryParse($Iso, [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$parsed)) { return $parsed }
  return $null
}

function Get-JknIsoNow {
  return [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture)
}

<#
  Read a control file while letting the supervisor replace or delete it meanwhile:
  without FILE_SHARE_DELETE (File.ReadAllText) Windows refuses the supervisor's
  rename over status.json for as long as we hold the file open.
#>
function Read-JknSharedText {
  param([string]$Path)
  $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  $stream = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
  try {
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    return $reader.ReadToEnd()
  } finally {
    $stream.Dispose()
  }
}

<# status.json as an object; $null when it is missing or being rewritten. #>
function Read-JknStatus {
  param([string]$RunDir)
  $file = Join-Path $RunDir "status.json"
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  try { return ((Read-JknSharedText $file) | ConvertFrom-Json) } catch { return $null }
}

<# A supervisor is running when its status is fresh and its process exists (isSupervisorAlive in the contract). #>
function Test-JknSupervisorAlive {
  param($Status)
  if ($null -eq $Status) { return $false }
  $updated = ConvertTo-JknDate ([string](Get-JknProp $Status "updatedAt" ""))
  if ($null -eq $updated) { return $false }
  if (([DateTimeOffset]::UtcNow - $updated).TotalSeconds -gt $script:JknStatusStaleSeconds) { return $false }
  $procId = [int](Get-JknProp $Status "pid" 0)
  if ($procId -le 0) { return $false }
  return [bool](Get-Process -Id $procId -ErrorAction SilentlyContinue)
}

<# Write a control file atomically (temp file + rename), UTF-8 without a BOM (Node's JSON.parse rejects a BOM). #>
function Write-JknRunFile {
  param([string]$Path, $Value)
  $dir = Split-Path -Parent $Path
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $json = $Value | ConvertTo-Json -Depth 5
  $tmp = "$Path.$PID.tmp"
  [System.IO.File]::WriteAllText($tmp, $json, $script:JknUtf8NoBom)
  # Windows refuses to replace a file someone is reading at that very moment: try again shortly.
  # (A plain $null would reach .NET as "" — an invalid backup path — hence NullString.)
  $noBackup = [System.Management.Automation.Language.NullString]::Value
  for ($attempt = 1; ; $attempt++) {
    try {
      if (Test-Path -LiteralPath $Path) { [System.IO.File]::Replace($tmp, $Path, $noBackup) } else { [System.IO.File]::Move($tmp, $Path) }
      return
    } catch {
      if ($attempt -ge 20) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        throw "Nie udało się zapisać $Path ($($_.Exception.Message))."
      }
      Start-Sleep -Milliseconds 100
    }
  }
}

function Remove-JknRunFile {
  param([string]$Path)
  for ($attempt = 1; ; $attempt++) {
    try {
      if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop }
      return
    } catch {
      if ($attempt -ge 20) { throw "Nie udało się usunąć $Path ($($_.Exception.Message))." }
      Start-Sleep -Milliseconds 100
    }
  }
}

function Get-JknActor {
  return "$env:USERDOMAIN\$env:USERNAME (Windows)"
}

function Request-JknRestart {
  param([string]$RunDir, [string]$Reason)
  Write-JknRunFile -Path (Join-Path $RunDir "restart.request") -Value ([ordered]@{ at = (Get-JknIsoNow); reason = $Reason; by = (Get-JknActor) })
}

function Get-JknMaintenance {
  param([string]$RunDir)
  $file = Join-Path $RunDir "maintenance.flag"
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  try {
    $flag = (Read-JknSharedText $file) | ConvertFrom-Json
    if ($null -ne $flag) { return $flag }
  } catch { }
  return [pscustomobject]@{ at = $null; reason = "maintenance"; by = $null }
}

function Set-JknMaintenance {
  param([string]$RunDir, [bool]$On, [string]$Reason = "maintenance")
  $file = Join-Path $RunDir "maintenance.flag"
  if ($On) {
    Write-JknRunFile -Path $file -Value ([ordered]@{ at = (Get-JknIsoNow); reason = $Reason; by = (Get-JknActor) })
  } else {
    Remove-JknRunFile $file
  }
}

# ---- Polish labels ---------------------------------------------------------------

function Get-JknStateLabel {
  param([string]$State)
  switch ($State) {
    "starting" { return "uruchamianie (sprawdzam konfigurację)" }
    "waiting_db" { return "czekam na bazę danych" }
    "blocked" { return "zablokowany" }
    "maintenance" { return "tryb serwisowy" }
    "running" { return "działa" }
    "restarting" { return "restart w toku" }
    "stopping" { return "zatrzymywanie" }
  }
  return $State
}

function Get-JknChildLabel {
  param([string]$State)
  switch ($State) {
    "starting" { return "uruchamia się" }
    "ready" { return "gotowy" }
    "stopped" { return "zatrzymany" }
    "crashed" { return "awaria" }
  }
  if ([string]::IsNullOrEmpty($State)) { return "-" }
  return $State
}

function Get-JknProblemLabel {
  param([string]$Code)
  switch ($Code) {
    "database" { return "baza danych nie odpowiada" }
    "worker_down" { return "proces w tle (SMS, e-maile, kopie) nie działa" }
    "messages_overdue" { return "wiadomości czekają na wysłanie dłużej niż 10 min" }
    "queue_unavailable" { return "kolejka zadań jest niedostępna" }
    "backup_missing" { return "nie ma jeszcze kopii zapasowej" }
    "backup_failed" { return "ostatnia kopia zapasowa się nie udała" }
    "backup_stale" { return "ostatnia kopia zapasowa jest za stara" }
  }
  return $Code
}

function Format-JknLocalTime {
  param([string]$Iso)
  $date = ConvertTo-JknDate $Iso
  if ($null -eq $date) { return "-" }
  return $date.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")
}

# ---- Health ------------------------------------------------------------------------

<# Host the health check connects to: BIND_HOST, or 127.0.0.1 when the server listens on every address. #>
function Get-JknHealthHost {
  param([System.Collections.IDictionary]$EnvMap)
  $bindHost = Get-JknEnvValue $EnvMap "BIND_HOST" "127.0.0.1"
  if (@("0.0.0.0", "::", "[::]", "*") -contains $bindHost) { return "127.0.0.1" }
  if ($bindHost -eq "::1") { return "[::1]" }
  return $bindHost
}

<# The public port: from status.json when the supervisor wrote one, else PORT in .env, else 3000. #>
function Get-JknPort {
  param([System.Collections.IDictionary]$EnvMap, $Status)
  $fromStatus = [int](Get-JknProp $Status "port" 0)
  if ($fromStatus -gt 0) { return $fromStatus }
  $fromEnv = Get-JknEnvValue $EnvMap "PORT" "3000"
  if ($fromEnv -match '^\d+$') { return [int]$fromEnv }
  return 3000
}

<#
  GET /api/health. Answered is true only when the app itself replied ({"status":"ok"|"error"});
  the maintenance page and connection errors are not an answer. Ready follows healthVerdict()
  in scripts/lib/control-helpers.ts: the app answered and its database works.
#>
function Invoke-JknHealth {
  param([string]$HealthHost = "127.0.0.1", [int]$Port = 3000, [int]$TimeoutSeconds = 5)
  $result = [ordered]@{ Answered = $false; Ready = $false; Code = 0; Status = $null; Problems = @(); Body = $null; Error = $null }
  $response = $null
  try {
    $request = [System.Net.HttpWebRequest]::Create("http://$($HealthHost):$Port/api/health")
    $request.Timeout = $TimeoutSeconds * 1000
    $request.ReadWriteTimeout = $TimeoutSeconds * 1000
    $request.Proxy = $null
    $request.Accept = "application/json"
    $request.AllowAutoRedirect = $false
    $response = $request.GetResponse()
  } catch {
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [System.Net.WebException])) { $ex = $ex.InnerException }
    if ($ex -and $ex.Response) {
      $response = $ex.Response
    } else {
      $result.Error = $_.Exception.Message
      if ($ex) { $result.Error = $ex.Message }
      return [pscustomobject]$result
    }
  }
  try {
    $result.Code = [int]$response.StatusCode
    $reader = New-Object System.IO.StreamReader($response.GetResponseStream(), [System.Text.Encoding]::UTF8)
    $text = $reader.ReadToEnd()
    $reader.Dispose()
  } finally {
    $response.Close()
  }
  try { $json = $text | ConvertFrom-Json } catch { $json = $null }
  $status = [string](Get-JknProp $json "status" "")
  if (@("ok", "error") -contains $status) {
    $result.Answered = $true
    $result.Status = $status
    $result.Problems = @(Get-JknProp $json "problems" @())
    $result.Body = $json
    $result.Ready = ($status -eq "ok" -and $result.Code -eq 200) -or ($status -eq "error" -and @($result.Problems) -notcontains "database")
  } else {
    $result.Error = "HTTP $($result.Code) (strona serwisowa albo inna odpowiedź)"
  }
  return [pscustomobject]$result
}

# ---- Waiting for the server ----------------------------------------------------------

function Write-JknLiveLine {
  param([string]$Text, [switch]$Final)
  $width = 100
  try { $width = [Math]::Max(40, $Host.UI.RawUI.WindowSize.Width - 1) } catch { }
  if ($Text.Length -gt $width) { $Text = $Text.Substring(0, $width) }
  Write-Host ("`r" + $Text.PadRight($width)) -NoNewline
  if ($Final) { Write-Host "" }
}

function Format-JknStatusLine {
  param($Status, [bool]$Alive)
  if ($null -eq $Status) { return "czekam na nadzorcę (brak run\status.json)" }
  if (-not $Alive) { return "czekam na nadzorcę (ostatni stan sprzed restartu)" }
  $state = [string](Get-JknProp $Status "state" "")
  $web = Get-JknProp $Status "web"
  $worker = Get-JknProp $Status "worker"
  $line = "stan: {0} | www: {1} | proces w tle: {2}" -f (Get-JknStateLabel $state), (Get-JknChildLabel ([string](Get-JknProp $web "state" ""))), (Get-JknChildLabel ([string](Get-JknProp $worker "state" "")))
  $detail = [string](Get-JknProp $Status "detail" "")
  if ($detail -and @("blocked", "waiting_db", "maintenance") -contains $state) { $line += " ($detail)" }
  return $line
}

<# True when the supervisor in $Status started, or restarted web, after $SinceUtc (so it isn't the old state). #>
function Test-JknFreshStatus {
  param($Status, [DateTimeOffset]$SinceUtc, [int]$OldWebPid = 0)
  $tolerance = [TimeSpan]::FromSeconds(2)
  foreach ($field in @("startedAt", "lastRestartAt")) {
    $at = ConvertTo-JknDate ([string](Get-JknProp $Status $field ""))
    if ($null -ne $at -and $at -ge ($SinceUtc - $tolerance)) { return $true }
  }
  $web = Get-JknProp $Status "web"
  $webSince = ConvertTo-JknDate ([string](Get-JknProp $web "since" ""))
  if ($null -ne $webSince -and $webSince -ge ($SinceUtc - $tolerance)) { return $true }
  $webPid = [int](Get-JknProp $web "pid" 0)
  if ($OldWebPid -gt 0 -and $webPid -gt 0 -and $webPid -ne $OldWebPid) { return $true }
  return $false
}

<#
  Wait until the server is up: supervisor alive, state "running", web "ready" and
  /api/health answered by the app (or, with -AllowMaintenance, the supervisor in
  maintenance). Shows a live status line (and Write-Progress) every second.
  Returns @{ Ready; Maintenance; Status; Health; LastLine }.
#>
function Wait-JknReady {
  param(
    [string]$RunDir,
    [System.Collections.IDictionary]$EnvMap,
    [DateTimeOffset]$SinceUtc = [DateTimeOffset]::MinValue,
    [int]$OldWebPid = 0,
    [int]$TimeoutSeconds = 180,
    [switch]$AllowMaintenance,
    [System.Diagnostics.Stopwatch]$Clock
  )
  if (-not $Clock) { $Clock = [System.Diagnostics.Stopwatch]::StartNew() }
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  $healthHost = Get-JknHealthHost $EnvMap
  $lastKey = $null
  $lastStatus = $null
  $health = $null
  $healthNote = ""
  $line = ""
  $waitStart = [DateTime]::UtcNow
  while ($true) {
    $status = Read-JknStatus $RunDir
    if ($null -ne $status) { $lastStatus = $status }
    $alive = Test-JknSupervisorAlive $lastStatus
    $fresh = $alive -and ($SinceUtc -eq [DateTimeOffset]::MinValue -or (Test-JknFreshStatus $lastStatus $SinceUtc $OldWebPid))
    $line = Format-JknStatusLine $lastStatus ($alive -and $fresh)
    if ($healthNote) { $line += " | $healthNote" }
    $state = [string](Get-JknProp $lastStatus "state" "")
    $webState = [string](Get-JknProp (Get-JknProp $lastStatus "web") "state" "")
    $key = "$fresh|$line"
    if ($null -ne $lastKey -and $key -ne $lastKey) { Write-Host "" }
    $lastKey = $key
    $elapsed = [int]$Clock.Elapsed.TotalSeconds
    Write-JknLiveLine ("  [{0,3} s] {1}" -f $elapsed, $line)
    $percent = [Math]::Min(100, [int](([DateTime]::UtcNow - $waitStart).TotalSeconds * 100 / [Math]::Max(1, $TimeoutSeconds)))
    Write-Progress -Activity "JKN Motors – czekam na serwer" -Status ("{0} s – {1}" -f $elapsed, $line) -PercentComplete $percent

    if ($fresh -and $AllowMaintenance -and $state -eq "maintenance") {
      Write-JknLiveLine ("  [{0,3} s] {1}" -f $elapsed, $line) -Final
      Write-Progress -Activity "JKN Motors – czekam na serwer" -Completed
      return [pscustomobject]@{ Ready = $true; Maintenance = $true; Status = $lastStatus; Health = $null; LastLine = $line }
    }
    if ($fresh -and $state -eq "running" -and $webState -eq "ready") {
      $health = Invoke-JknHealth -HealthHost $healthHost -Port (Get-JknPort $EnvMap $lastStatus) -TimeoutSeconds 5
      if ($health.Ready) {
        Write-JknLiveLine ("  [{0,3} s] {1}" -f ([int]$Clock.Elapsed.TotalSeconds), $line) -Final
        Write-Progress -Activity "JKN Motors – czekam na serwer" -Completed
        return [pscustomobject]@{ Ready = $true; Maintenance = $false; Status = $lastStatus; Health = $health; LastLine = $line }
      }
      $healthNote = "kontrola: " + $health.Error
      if ($health.Answered) { $healthNote = "kontrola: " + ((@($health.Problems) | ForEach-Object { Get-JknProblemLabel ([string]$_) }) -join "; ") }
    } else {
      $healthNote = ""
    }
    if ([DateTime]::UtcNow -ge $deadline) { break }
    Start-Sleep -Seconds 1
  }
  Write-JknLiveLine ("  [{0,3} s] {1}" -f ([int]$Clock.Elapsed.TotalSeconds), $line) -Final
  Write-Progress -Activity "JKN Motors – czekam na serwer" -Completed
  return [pscustomobject]@{ Ready = $false; Maintenance = $false; Status = $lastStatus; Health = $health; LastLine = $line }
}

<# Wait for the worker: "ready" in status.json, or a heartbeat in /api/health written after $SinceUtc. #>
function Wait-JknWorker {
  param(
    [string]$RunDir,
    [System.Collections.IDictionary]$EnvMap,
    [DateTimeOffset]$SinceUtc,
    [int]$TimeoutSeconds = 60,
    [System.Diagnostics.Stopwatch]$Clock
  )
  if (-not $Clock) { $Clock = [System.Diagnostics.Stopwatch]::StartNew() }
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  $healthHost = Get-JknHealthHost $EnvMap
  $nextHealth = [DateTime]::MinValue
  while ($true) {
    $status = Read-JknStatus $RunDir
    $worker = Get-JknProp $status "worker"
    $workerState = [string](Get-JknProp $worker "state" "")
    $workerSince = ConvertTo-JknDate ([string](Get-JknProp $worker "since" ""))
    $restartedSince = ($SinceUtc -eq [DateTimeOffset]::MinValue) -or ($null -ne $workerSince -and $workerSince -ge $SinceUtc.AddSeconds(-2))
    if ($workerState -eq "ready" -and $restartedSince) {
      Write-JknLiveLine ("  [{0,3} s] proces w tle: gotowy" -f [int]$Clock.Elapsed.TotalSeconds) -Final
      return $true
    }
    if ([DateTime]::UtcNow -ge $nextHealth) {
      $nextHealth = [DateTime]::UtcNow.AddSeconds(5)
      $health = Invoke-JknHealth -HealthHost $healthHost -Port (Get-JknPort $EnvMap $status) -TimeoutSeconds 5
      $age = Get-JknProp $health.Body "workerHeartbeatAgeSeconds"
      $window = [double]::MaxValue
      if ($SinceUtc -ne [DateTimeOffset]::MinValue) { $window = ([DateTimeOffset]::UtcNow - $SinceUtc).TotalSeconds + 2 }
      if ($health.Answered -and $null -ne $age -and [double]$age -le $window) {
        Write-JknLiveLine ("  [{0,3} s] proces w tle: gotowy (zgłosił się {1} s temu)" -f [int]$Clock.Elapsed.TotalSeconds, $age) -Final
        return $true
      }
    }
    Write-JknLiveLine ("  [{0,3} s] czekam na proces w tle (stan: {1})" -f [int]$Clock.Elapsed.TotalSeconds, (Get-JknChildLabel $workerState))
    if ([DateTime]::UtcNow -ge $deadline) { break }
    Start-Sleep -Seconds 1
  }
  Write-JknLiveLine ("  [{0,3} s] proces w tle jeszcze się nie zgłosił" -f [int]$Clock.Elapsed.TotalSeconds) -Final
  return $false
}

<# Wait until the supervisor runs in maintenance mode with web and worker stopped. #>
function Wait-JknMaintenanceState {
  param([string]$RunDir, [int]$TimeoutSeconds = 90, [System.Diagnostics.Stopwatch]$Clock)
  if (-not $Clock) { $Clock = [System.Diagnostics.Stopwatch]::StartNew() }
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
  while ($true) {
    $status = Read-JknStatus $RunDir
    $alive = Test-JknSupervisorAlive $status
    $line = Format-JknStatusLine $status $alive
    Write-JknLiveLine ("  [{0,3} s] {1}" -f [int]$Clock.Elapsed.TotalSeconds, $line)
    # As maintenanceReached() in scripts/lib/control-helpers.ts: both children have exited (no pid).
    if ($alive -and [string](Get-JknProp $status "state" "") -eq "maintenance" -and
      $null -eq (Get-JknProp (Get-JknProp $status "web") "pid") -and
      $null -eq (Get-JknProp (Get-JknProp $status "worker") "pid")) {
      Write-JknLiveLine ("  [{0,3} s] {1}" -f [int]$Clock.Elapsed.TotalSeconds, $line) -Final
      return $true
    }
    if ([DateTime]::UtcNow -ge $deadline) { break }
    Start-Sleep -Seconds 1
  }
  Write-JknLiveLine ("  [{0,3} s] {1}" -f [int]$Clock.Elapsed.TotalSeconds, $line) -Final
  return $false
}

# ---- Install state ----------------------------------------------------------------------

<# npm ci is needed when node_modules is missing or older than package-lock.json. #>
function Test-JknNeedsNpmCi {
  param([string]$AppDir)
  if (-not (Test-Path -LiteralPath (Join-Path $AppDir "node_modules\tsx\dist\cli.mjs"))) { return $true }
  $hidden = Join-Path $AppDir "node_modules\.package-lock.json"
  $lock = Join-Path $AppDir "package-lock.json"
  if (-not (Test-Path -LiteralPath $hidden)) { return $true }
  if (-not (Test-Path -LiteralPath $lock)) { return $false }
  return ((Get-Item -LiteralPath $lock).LastWriteTimeUtc -gt (Get-Item -LiteralPath $hidden).LastWriteTimeUtc)
}

<# The commit the current .next build was made from (written by setup/update after a good build). #>
function Get-JknBuildMarker {
  param([string]$AppDir)
  $file = Join-Path $AppDir ".next\jkn-build-commit.txt"
  if (-not (Test-Path -LiteralPath $file) -or -not (Test-Path -LiteralPath (Join-Path $AppDir ".next\BUILD_ID"))) { return "" }
  return ([System.IO.File]::ReadAllText($file)).Trim()
}

function Set-JknBuildMarker {
  param([string]$AppDir, [string]$Commit)
  if (-not $Commit) { $Commit = "unknown" }
  [System.IO.File]::WriteAllText((Join-Path $AppDir ".next\jkn-build-commit.txt"), $Commit, $script:JknUtf8NoBom)
}

<# HEAD of the app's git checkout, or "" (not a git folder, no git). #>
function Get-JknHeadCommit {
  param([string]$AppDir, [string]$Git)
  if (-not $Git -or -not (Test-Path -LiteralPath (Join-Path $AppDir ".git"))) { return "" }
  try {
    return [string](@(Get-JknNativeOutput -FilePath $Git -Arguments (Get-JknGitArgs $AppDir @("rev-parse", "HEAD"))) | Select-Object -First 1)
  } catch { return "" }
}

# ---- Checks before an update (update-app.ps1, before any downtime) ---------------------------

$script:JknPolish = [Globalization.CultureInfo]::GetCultureInfo("pl-PL")

<# 1,2 GB / 350 MB / 12 kB (Polish decimal comma). #>
function Format-JknBytes {
  param([double]$Bytes)
  if ($Bytes -ge 1GB) { return ($Bytes / 1GB).ToString("0.0", $script:JknPolish) + " GB" }
  if ($Bytes -ge 1MB) { return ($Bytes / 1MB).ToString("0", $script:JknPolish) + " MB" }
  return ([Math]::Ceiling($Bytes / 1KB)).ToString("0", $script:JknPolish) + " kB"
}

<# 45 s / 3 min 12 s / 1 h 5 min. #>
function Format-JknDuration {
  param([double]$Seconds)
  $s = [int][Math]::Round([Math]::Max(0, $Seconds))
  if ($s -lt 60) { return "$s s" }
  if ($s -lt 3600) { return ("{0} min {1} s" -f [Math]::Floor($s / 60), ($s % 60)) }
  return ("{0} h {1} min" -f [Math]::Floor($s / 3600), [Math]::Floor(($s % 3600) / 60))
}

<#
  Free space of the disk that holds $Path (the folder itself need not exist yet).
  Returns @{ Root; Ready; Free }: Ready is false when the drive isn't there (an
  unplugged USB disk); Free is $null when it can't be told (a network path \\NAS\...).
#>
function Get-JknFreeSpace {
  param([string]$Path)
  $root = ""
  try { $root = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Path)) } catch { }
  if (-not $root -or $root.StartsWith("\\")) { return [pscustomobject]@{ Root = $root; Ready = $true; Free = $null } }
  try {
    $drive = New-Object System.IO.DriveInfo($root)
    if (-not $drive.IsReady) { return [pscustomobject]@{ Root = $root; Ready = $false; Free = $null } }
    return [pscustomobject]@{ Root = $root; Ready = $true; Free = [long]$drive.AvailableFreeSpace }
  } catch {
    return [pscustomobject]@{ Root = $root; Ready = $false; Free = $null }
  }
}

<# npm ci needs the package registry: `npm ping`. Returns @{ Ok; Detail }. #>
function Test-JknNpmRegistry {
  param([string]$Npm, [string]$AppDir)
  $result = Invoke-JknNative -FilePath $Npm -Arguments @("ping", "--fetch-timeout=20000", "--fetch-retries=1") -WorkingDirectory $AppDir -Quiet
  $detail = (@($result.Lines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Last 2) -join " ").Trim()
  return [pscustomobject]@{ Ok = ($result.ExitCode -eq 0); Detail = $detail }
}

<# DATABASE_URL split into its parts (user and password decoded). $null when it isn't a URL. #>
function ConvertFrom-JknDatabaseUrl {
  param([string]$Url)
  $uri = $null
  if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$uri)) { return $null }
  $user = ""
  $password = ""
  if ($uri.UserInfo) {
    $parts = $uri.UserInfo.Split([char[]]":", 2)
    $user = [Uri]::UnescapeDataString($parts[0])
    if ($parts.Count -gt 1) { $password = [Uri]::UnescapeDataString($parts[1]) }
  }
  $dbPort = $uri.Port
  if ($dbPort -le 0) { $dbPort = 5432 }
  $dbHost = $uri.Host
  if (-not $dbHost) { $dbHost = "localhost" }
  return [pscustomobject]@{ User = $user; Password = $password; Host = $dbHost; Port = $dbPort; Database = [Uri]::UnescapeDataString($uri.AbsolutePath.TrimStart("/")) }
}

<#
  What the database knows about backups (system_state, read only, through psql): the
  last backup (at, ok, bytes, durationMs, error) and the folder set in Panel techniczny.
  Returns @{ Ok; LastBackup; BackupConfig; Error }. The password goes to psql through
  PGPASSWORD, never on a command line.
#>
function Get-JknDbBackupState {
  param([System.Collections.IDictionary]$EnvMap)
  $result = [ordered]@{ Ok = $false; LastBackup = $null; BackupConfig = $null; Error = "" }
  $db = ConvertFrom-JknDatabaseUrl (Get-JknEnvValue $EnvMap "DATABASE_URL" "")
  if (-not $db) {
    $result.Error = "brak DATABASE_URL w .env (albo .env nie da się odczytać)"
    return [pscustomobject]$result
  }
  $psql = ""
  $candidates = @()
  $binDir = Get-JknEnvValue $EnvMap "PG_BIN_DIR" ""
  if ($binDir) { $candidates += (Join-Path $binDir "psql.exe") }
  $candidates += "C:\Program Files\PostgreSQL\16\bin\psql.exe"
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate) { $psql = $candidate; break }
  }
  if (-not $psql) {
    $cmd = Get-Command psql.exe -ErrorAction SilentlyContinue
    if ($cmd) { $psql = $cmd.Source }
  }
  if (-not $psql) {
    $result.Error = "nie znaleziono psql.exe (PG_BIN_DIR w .env)"
    return [pscustomobject]$result
  }
  $sql = "select key || '|' || value::text from system_state where key in ('backup.last', 'backup.config')"
  $saved = @{}
  foreach ($name in @("PGPASSWORD", "PGCLIENTENCODING", "PGCONNECT_TIMEOUT")) { $saved[$name] = [Environment]::GetEnvironmentVariable($name, "Process") }
  $ErrorActionPreference = "Continue"
  $lines = @()
  $code = 1
  try {
    $env:PGPASSWORD = $db.Password
    $env:PGCLIENTENCODING = "UTF8"
    $env:PGCONNECT_TIMEOUT = "5"
    $psqlArgs = @("-h", $db.Host, "-p", "$($db.Port)", "-U", $db.User, "-d", $db.Database, "-X", "-q", "-t", "-A", "-w", "-c", $sql)
    $lines = @(& $psql @psqlArgs 2>&1 | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ })
    $code = $LASTEXITCODE
  } catch {
    $lines = @($_.Exception.Message)
  } finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], "Process") }
  }
  if ($code -ne 0) {
    $result.Error = "psql: " + (($lines | Select-Object -First 2) -join " ")
    return [pscustomobject]$result
  }
  foreach ($line in $lines) {
    $bar = $line.IndexOf("|")
    if ($bar -lt 1) { continue }
    $value = $null
    try { $value = $line.Substring($bar + 1) | ConvertFrom-Json } catch { continue }
    switch ($line.Substring(0, $bar)) {
      "backup.last" { $result.LastBackup = $value }
      "backup.config" { $result.BackupConfig = $value }
    }
  }
  $result.Ok = $true
  return [pscustomobject]$result
}

# ---- Task and processes ----------------------------------------------------------------

function Get-JknTask {
  param([string]$TaskName = $script:JknDefaultTaskName)
  try { return (Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop) } catch { return $null }
}

<#
  The processes of THIS app's server: the supervisor (node.exe running this folder's
  serve.ts, i.e. tsx and its child), everything it started (web, worker, esbuild,
  ffmpeg, pg_dump…), and leftovers of a supervisor that was killed: node.exe running
  this folder's next / src\worker, or its esbuild, whose parent process is gone.
  Never any other process: e.g. a `next build` or `npm run db:backup` started by
  update-app.ps1 has a living parent and no supervisor above it.
#>
function Get-JknServerProcesses {
  param([string]$AppDir)
  $needle = $AppDir.TrimEnd("\").ToLowerInvariant()
  $needleUrl = $needle.Replace("\", "/")
  $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)
  $alive = @{}
  foreach ($p in $all) { $alive[[int]$p.ProcessId] = $true }
  $inApp = {
    param($p)
    $cmd = ([string]$p.CommandLine).ToLowerInvariant()
    $cmd.Contains($needle) -or $cmd.Contains($needleUrl)
  }
  $picked = @{}
  foreach ($p in $all) {
    $cmd = ([string]$p.CommandLine).ToLowerInvariant()
    if ($p.Name -eq "node.exe" -and (& $inApp $p) -and $cmd -match 'serve\.ts') { $picked[[int]$p.ProcessId] = $p }
  }
  # Everything below a supervisor process.
  do {
    $added = $false
    foreach ($p in $all) {
      $id = [int]$p.ProcessId
      if (-not $picked.ContainsKey($id) -and $picked.ContainsKey([int]$p.ParentProcessId) -and $id -ne $PID) {
        $picked[$id] = $p
        $added = $true
      }
    }
  } while ($added)
  # Orphans of a supervisor that is already gone.
  foreach ($p in $all) {
    $id = [int]$p.ProcessId
    if ($picked.ContainsKey($id) -or $alive.ContainsKey([int]$p.ParentProcessId)) { continue }
    if (@("node.exe", "esbuild.exe") -notcontains $p.Name -or -not (& $inApp $p)) { continue }
    $cmd = ([string]$p.CommandLine).ToLowerInvariant()
    if ($p.Name -eq "esbuild.exe" -or $cmd -match '[\\/]next[\\/]' -or $cmd -match '[\\/]src[\\/]worker[\\/]') { $picked[$id] = $p }
  }
  return @($picked.Values)
}

<#
  Stop the Task Scheduler task and wait (up to $GraceSeconds) for the server's processes to
  end; then end the leftovers. Returns the number of processes that had to be killed.
#>
function Stop-JknServer {
  param([string]$AppDir, [string]$TaskName = $script:JknDefaultTaskName, [int]$GraceSeconds = 30, [System.Diagnostics.Stopwatch]$Clock)
  if (-not $Clock) { $Clock = [System.Diagnostics.Stopwatch]::StartNew() }
  if (Get-JknTask $TaskName) {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch { Write-JknWarn "Stop-ScheduledTask: $($_.Exception.Message)" }
  }
  $deadline = [DateTime]::UtcNow.AddSeconds($GraceSeconds)
  $left = @(Get-JknServerProcesses $AppDir)
  while ($left.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline) {
    Write-JknLiveLine ("  [{0,3} s] czekam na zatrzymanie procesów serwera (zostało: {1})" -f [int]$Clock.Elapsed.TotalSeconds, $left.Count)
    Start-Sleep -Seconds 1
    $left = @(Get-JknServerProcesses $AppDir)
  }
  $killed = 0
  if ($left.Count -gt 0) {
    Write-JknLiveLine ("  [{0,3} s] kończę {1} proces(y), które się nie zatrzymały" -f [int]$Clock.Elapsed.TotalSeconds, $left.Count) -Final
    foreach ($proc in $left) {
      try { Stop-Process -Id ([int]$proc.ProcessId) -Force -ErrorAction Stop; $killed++ } catch { }
    }
    Start-Sleep -Seconds 1
  } else {
    Write-JknLiveLine ("  [{0,3} s] serwer zatrzymany" -f [int]$Clock.Elapsed.TotalSeconds) -Final
  }
  return $killed
}

<#
  Stop the server without cutting off the web server and the worker: ending the task kills
  the supervisor at once and would orphan them, so a running supervisor is first put into
  maintenance mode (it stops both gracefully; visitors see the maintenance page), then the
  task is stopped. A maintenance flag set here is removed again afterwards; one that was
  already there (an update) stays. Returns the number of processes that had to be killed.
#>
function Stop-JknServerGracefully {
  param([string]$AppDir, [string]$RunDir, [string]$TaskName = $script:JknDefaultTaskName, [System.Diagnostics.Stopwatch]$Clock)
  if (-not $Clock) { $Clock = [System.Diagnostics.Stopwatch]::StartNew() }
  $grace = 30
  $setFlag = $false
  try {
    $status = Read-JknStatus $RunDir
    if (Test-JknSupervisorAlive $status) {
      if (-not (Get-JknMaintenance $RunDir)) {
        Write-JknInfo "Zatrzymuję łagodnie serwer www i proces w tle…"
        Set-JknMaintenance -RunDir $RunDir -On $true -Reason "stopping the server (scripts\windows)"
        $setFlag = $true
      }
      if (Wait-JknMaintenanceState -RunDir $RunDir -TimeoutSeconds 45 -Clock $Clock) { $grace = 10 }
    }
    return (Stop-JknServer -AppDir $AppDir -TaskName $TaskName -GraceSeconds $grace -Clock $Clock)
  } finally {
    if ($setFlag) {
      try { Set-JknMaintenance -RunDir $RunDir -On $false } catch { Write-JknWarn "Usuń plik $RunDir\maintenance.flag, żeby aplikacja wystartowała." }
    }
  }
}

<# Who listens on the port (name and pid), or $null. #>
function Get-JknPortOwner {
  param([int]$Port)
  try {
    $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
    if (-not $conn) { return $null }
    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
    $name = "?"
    if ($proc) { $name = $proc.ProcessName }
    return "$name (pid $($conn.OwningProcess))"
  } catch { return $null }
}

<#
  Start the stand-in maintenance page (lib\fallback-page.mjs) on the public port while
  the supervisor is stopped. Returns the process, or $null when it couldn't start (the
  update goes on; visitors then get no answer for a few minutes).
#>
function Start-JknFallbackPage {
  param([System.Collections.IDictionary]$EnvMap, [string]$AppDir = $script:JknDefaultAppDir)
  $node = Find-JknNode
  if (-not $node) {
    Write-JknWarn "Nie znaleziono node.exe – strona `„Trwa aktualizacja`” nie zostanie pokazana."
    return $null
  }
  $port = Get-JknPort $EnvMap $null
  $bindHost = Get-JknEnvValue $EnvMap "BIND_HOST" "127.0.0.1"
  $owner = Get-JknPortOwner $port
  if ($owner) {
    Write-JknWarn "Port $port jest zajęty przez $owner – strona `„Trwa aktualizacja`” nie zostanie pokazana."
    return $null
  }
  $pagePath = Join-Path $script:JknLibDir "fallback-page.mjs"
  $argList = @((Format-JknArgument $pagePath), "--port", "$port", "--host", $bindHost, "--parent", "$PID")
  # The supervisor's own bilingual page (public/maintenance.html), so visitors see the same page throughout.
  $html = Join-Path $AppDir "public\maintenance.html"
  if (Test-Path -LiteralPath $html) { $argList += @("--page", (Format-JknArgument $html)) }
  $proc = Start-Process -FilePath $node -ArgumentList $argList -WindowStyle Hidden -PassThru
  Start-Sleep -Milliseconds 1000
  if ($proc.HasExited) {
    Write-JknWarn "Strona `„Trwa aktualizacja`” nie wystartowała (port $port)."
    return $null
  }
  Write-JknOk "Odwiedzający widzą stronę `„Trwa aktualizacja`” (port $port)."
  return $proc
}

function Stop-JknFallbackPage {
  param($Process)
  if ($null -eq $Process) { return }
  try {
    if (-not $Process.HasExited) {
      Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
      [void]$Process.WaitForExit(5000)
    }
  } catch { }
}

# ---- Logs, notifications, shortcuts -------------------------------------------------------

<# Last lines of today's serve/web/worker logs (or the newest of each). #>
function Show-JknLogTail {
  param([string]$AppDir, [int]$Lines = 40)
  $logDir = Join-Path $AppDir "logs"
  $today = Get-Date -Format "yyyy-MM-dd"
  $shown = 0
  foreach ($name in @("serve", "web", "worker")) {
    $file = Join-Path $logDir "$name-$today.log"
    if (-not (Test-Path -LiteralPath $file)) {
      $newest = Get-ChildItem -LiteralPath $logDir -Filter "$name-*.log" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if (-not $newest) { continue }
      $file = $newest.FullName
    }
    $shown++
    Write-Host ""
    Write-Host "  ----- $file (ostatnie $Lines linii) -----" -ForegroundColor DarkGray
    try {
      Get-Content -LiteralPath $file -Tail $Lines -Encoding UTF8 | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
    } catch {
      Write-Host "  (nie można odczytać: $($_.Exception.Message))" -ForegroundColor Yellow
    }
  }
  if ($shown -eq 0) { Write-JknInfo "Brak logów w $logDir." }
}

<# Windows notification (toast); falls back to a tray balloon. Never throws. #>
function Show-JknNotification {
  param([string]$Title, [string]$Text, [switch]$IsError)
  try {
    $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
    $xmlText = "<toast><visual><binding template=`"ToastGeneric`"><text>{0}</text><text>{1}</text></binding></visual></toast>" -f [System.Security.SecurityElement]::Escape($Title), [System.Security.SecurityElement]::Escape($Text)
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($xmlText)
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    # The AppUserModelID of Windows PowerShell's own Start menu entry.
    $appId = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
    return
  } catch { }
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $icon = New-Object System.Windows.Forms.NotifyIcon
    $icon.Icon = [System.Drawing.SystemIcons]::Information
    $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    if ($IsError) {
      $icon.Icon = [System.Drawing.SystemIcons]::Error
      $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Error
    }
    $icon.BalloonTipTitle = $Title
    $icon.BalloonTipText = $Text
    $icon.Visible = $true
    $icon.ShowBalloonTip(8000)
    Start-Sleep -Seconds 6
    $icon.Dispose()
  } catch { }
}

function Invoke-JknBeep {
  param([switch]$IsError)
  try {
    if ($IsError) { [System.Media.SystemSounds]::Hand.Play() } else { [System.Media.SystemSounds]::Asterisk.Play() }
  } catch { }
}

<# A .lnk shortcut; -RunAsAdmin sets the "Run as administrator" flag (bit 0x20 of byte 0x15). #>
function New-JknShortcut {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Target,
    [string]$Arguments = "",
    [string]$WorkingDirectory = "",
    [string]$Icon = "",
    [string]$Description = "",
    [switch]$RunAsAdmin
  )
  $shell = New-Object -ComObject WScript.Shell
  try {
    $link = $shell.CreateShortcut($Path)
    $link.TargetPath = $Target
    $link.Arguments = $Arguments
    if ($WorkingDirectory) { $link.WorkingDirectory = $WorkingDirectory }
    if ($Icon) { $link.IconLocation = $Icon }
    if ($Description) { $link.Description = $Description }
    $link.Save()
  } finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
  }
  if ($RunAsAdmin) {
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $bytes[0x15] = [byte]($bytes[0x15] -bor 0x20)
    [System.IO.File]::WriteAllBytes($Path, $bytes)
  }
}

function Test-JknShortcutRunsAsAdmin {
  param([string]$Path)
  $bytes = [System.IO.File]::ReadAllBytes($Path)
  return (($bytes[0x15] -band 0x20) -ne 0)
}

<# An internet shortcut (.url) to the app. #>
function New-JknUrlShortcut {
  param([string]$Path, [string]$Url, [string]$Icon = "")
  $lines = @("[InternetShortcut]", "URL=$Url")
  if ($Icon) {
    $iconFile = $Icon
    $iconIndex = "0"
    if ($Icon -match '^(.*),(-?\d+)$') { $iconFile = $Matches[1]; $iconIndex = $Matches[2] }
    $lines += @("IconFile=$iconFile", "IconIndex=$iconIndex")
  }
  [System.IO.File]::WriteAllText($Path, (($lines -join "`r`n") + "`r`n"), [System.Text.Encoding]::ASCII)
}

<# The icon for the shortcuts: the app's favicon, else a Windows icon. #>
function Get-JknIcon {
  param([string]$AppDir)
  foreach ($candidate in @("src\app\favicon.ico", "public\favicon.ico")) {
    $path = Join-Path $AppDir $candidate
    if (Test-Path -LiteralPath $path) { return $path }
  }
  return "$env:SystemRoot\System32\shell32.dll,238"
}

$script:JknShortcutNames = @{
  Restart = "JKN Motors - restart serwera.lnk"
  Status = "JKN Motors - stan serwera.lnk"
  Update = "JKN Motors - aktualizacja.lnk"
  App = "JKN Motors - aplikacja.url"
}

<#
  The "JKN Motors - aktualizacja" desktop shortcut: double-click runs update-app.ps1
  as administrator. Created by setup.ps1 and, when missing, by update-app.ps1 itself
  (servers installed before it existed). Returns the shortcut's path.
#>
function Install-JknUpdateShortcut {
  param([Parameter(Mandatory = $true)][string]$AppDir, [string]$Dir = "")
  if (-not $Dir) { $Dir = [Environment]::GetFolderPath("CommonDesktopDirectory") }
  if (-not (Test-Path -LiteralPath $Dir)) { New-Item -ItemType Directory -Path $Dir -Force | Out-Null }
  $path = Join-Path $Dir $script:JknShortcutNames.Update
  $powershellExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  New-JknShortcut -Path $path -Target $powershellExe -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$AppDir\scripts\windows\update-app.ps1`"" `
    -WorkingDirectory $AppDir -Icon (Get-JknIcon $AppDir) -Description "Aktualizacja aplikacji JKN Motors do najnowszej wersji" -RunAsAdmin
  return $path
}
