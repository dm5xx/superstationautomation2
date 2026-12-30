#Requires -RunAsAdministrator
# Installs the SSA2 shutdown agent on this computer (run once as administrator; run again to change key or server):
#   .\install-shutdown-agent.ps1 -Server <address of the SSA2 server> -Key <at least 16 letters and digits>
#   .\install-shutdown-agent.ps1 -Uninstall
param(
    [string]$Server,
    [string]$Key,
    [int]$Port = 8765,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$name = 'SSA2 shutdown agent'
$dir = Join-Path $env:ProgramFiles 'ssa2-shutdown'

Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-ScheduledTask -TaskName $name
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
}
Get-NetFirewallRule -DisplayName "$name*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Uninstall) {
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
    Write-Host 'Removed.'
    return
}
if ($Server -notmatch '^(\d{1,3}\.){3}\d{1,3}$') { throw '-Server needs the IPv4 address of the SSA2 server' }
if ($Key -notmatch '^[A-Za-z0-9]{16,}$') { throw '-Key needs at least 16 letters and digits' }

New-Item -ItemType Directory -Force -Path $dir | Out-Null
# the script runs as SYSTEM and config.json holds the key: administrators and SYSTEM only
& icacls.exe $dir /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'shutdown-agent.ps1') -Destination $dir -Force
@{ server = $Server; port = $Port; key = $Key } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'config.json') -Encoding UTF8

New-NetFirewallRule -DisplayName "$name (HTTP)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress $Server | Out-Null
# SSA2 pings to see whether the computer is off: without an answer now it would switch the mains off at once
New-NetFirewallRule -DisplayName "$name (ping)" -Direction Inbound -Action Allow -Protocol ICMPv4 -IcmpType 8 -RemoteAddress $Server | Out-Null

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$dir\shutdown-agent.ps1`""
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
# no time limit (the default would end the task after 3 days), also on battery
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $name
Start-Sleep -Seconds 3
if ((Get-ScheduledTask -TaskName $name).State -ne 'Running') { throw "The task does not run; see $dir\agent.log" }
Write-Host "Installed and running. Address for SSA2: http://<this computer>:$Port/shutdown?key=<key>"
