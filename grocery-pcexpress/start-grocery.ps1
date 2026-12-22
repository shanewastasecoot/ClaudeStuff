# Starts the grocery-list server in the background and keeps it running.
# Launched hidden at Windows sign-in (HKCU\...\Run "GroceryList"); output goes to server.log.
Set-Location -LiteralPath $PSScriptRoot
$node = 'C:\Program Files\nodejs\node.exe'
$log  = Join-Path $PSScriptRoot 'server.log'
$port = 3080

# Already running (e.g. started by hand)? Don't start a second copy.
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { exit 0 }

while ($true) {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
    Add-Content $log "=== $(Get-Date -Format s) starting server ==="
    cmd /c "`"$node`" server.js >> `"$log`" 2>&1"
    Add-Content $log "=== $(Get-Date -Format s) server exited (code $LASTEXITCODE), restarting in 10s ==="
    Start-Sleep -Seconds 10
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { exit 0 }
}
