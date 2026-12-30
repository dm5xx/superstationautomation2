# SSA2 shutdown agent (Windows PowerShell 5.1+). Shuts this computer down at once when the SSA2 server asks for it:
#   GET http://<this computer>:<port>/shutdown?key=<key>
# Only from the configured server address and with the right key. HEAD (the test run of SSA2) never does anything.
# Installed by install-shutdown-agent.ps1 as a task of SYSTEM.
param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'config.json'),
    [string]$Prefix,          # tests: e.g. http://127.0.0.1:18765/ (needs no admin rights)
    [switch]$DryRun           # tests: log instead of shutting down
)
$ErrorActionPreference = 'Stop'
$cfg = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json
if (-not $cfg.key -or $cfg.key.Length -lt 16) { throw 'config: key missing or shorter than 16 characters' }
if (-not $cfg.server) { throw 'config: server address missing' }
if (-not $Prefix) { $Prefix = "http://+:$($cfg.port)/" }
$log = Join-Path (Split-Path -Parent $ConfigPath) 'agent.log'

function Write-AgentLog([string]$text) {
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 100KB) { Remove-Item -LiteralPath $log }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format s) $text"
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($Prefix)
$listener.Start()
Write-AgentLog "listening on $Prefix for $($cfg.server)"

while ($listener.IsListening) {
    $context = $listener.GetContext()
    try {
        $request = $context.Request
        $from = $request.RemoteEndPoint.Address.ToString()
        $status = 404
        $shutdown = $false
        if ($from -ne $cfg.server) { $status = 403 }
        elseif ($request.Url.AbsolutePath -eq '/shutdown') {
            if ($request.QueryString['key'] -cne $cfg.key) { $status = 403 }
            elseif ($request.HttpMethod -eq 'HEAD') { $status = 200 }
            elseif ($request.HttpMethod -eq 'GET') { $status = 200; $shutdown = $true }
            else { $status = 405 }
        }
        $context.Response.StatusCode = $status
        $context.Response.Close()
        Write-AgentLog "$($request.HttpMethod) $($request.Url.AbsolutePath) from $from -> $status"
        if ($shutdown) {
            if ($DryRun) { Write-AgentLog 'dry run: shutdown.exe /s /f /t 0' }
            else {
                Write-AgentLog 'shutting down'
                & "$env:SystemRoot\System32\shutdown.exe" /s /f /t 0
            }
        }
    }
    catch {
        Write-AgentLog "error: $($_.Exception.Message)"
    }
}
