<#
  JKN Motors: stop the app and remove the automatic start registered by
  install-autostart.ps1 / setup.ps1. With -RemoveShortcuts also deletes the
  desktop shortcuts setup.ps1 created. Data, backups, .env and the database stay.
  In PowerShell "as Administrator":

      powershell -ExecutionPolicy Bypass -File scripts\windows\uninstall-autostart.ps1 [-RemoveShortcuts]
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
  [string]$TaskName = "JKN Motors",
  # Also delete the desktop shortcuts (restart, status, the app).
  [switch]$RemoveShortcuts,
  # Where the shortcuts are (default: the desktop of all users).
  [string]$ShortcutDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "lib\common.ps1")
Initialize-JknConsole

$app = Resolve-JknAppDir ""
$task = Get-JknTask $TaskName
if ($task) {
  # Web and worker stop gracefully first; leftovers of this app's server (never other processes) are ended.
  $killed = Stop-JknServerGracefully -AppDir $app -RunDir (Resolve-JknRunDir $app "") -TaskName $TaskName
  if ($killed -gt 0) { Write-JknWarn "Zakończono $killed proces(y) serwera, które nie zatrzymały się same." }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-JknOk "Zadanie `„$TaskName`” zatrzymane i usunięte."
} else {
  Write-JknInfo "Nie ma zadania `„$TaskName`”."
}

if ($RemoveShortcuts) {
  if ([string]::IsNullOrWhiteSpace($ShortcutDir)) { $ShortcutDir = [Environment]::GetFolderPath("CommonDesktopDirectory") }
  foreach ($name in $script:JknShortcutNames.Values) {
    $path = Join-Path $ShortcutDir $name
    if (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force
      Write-JknOk "Usunięto skrót: $path"
    }
  }
}
