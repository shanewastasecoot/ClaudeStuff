# Starts start-grocery.ps1 fully detached (via WMI), so it keeps running after
# the terminal that launched it closes. Same as what happens at Windows sign-in.
$starter = Join-Path (Split-Path $PSScriptRoot -Parent) 'start-grocery.ps1'
$cmd = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$starter`""
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = (Split-Path $starter -Parent) }
if ($r.ReturnValue -eq 0) { Write-Host "Started grocery server launcher (pid $($r.ProcessId))" } else { Write-Host "Failed to start (code $($r.ReturnValue))" }
