# One-time: register the grocery server, Claude desktop and Chrome to start at Windows sign-in,
# and remove Plex Media Server from startup. Run in a normal (non-admin) PowerShell.
$run      = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
$starter  = Join-Path (Split-Path $PSScriptRoot -Parent) 'start-grocery.ps1'

$entries = [ordered]@{
    'GroceryList'  = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$starter`""
    'ClaudeDesktop' = 'explorer.exe shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude'
    'GoogleChrome' = '"C:\Program Files\Google\Chrome\Application\chrome.exe"'
}
foreach ($name in $entries.Keys) {
    Set-ItemProperty -Path $run -Name $name -Value $entries[$name]
    Write-Host "Added startup entry: $name"
}

$plex = (Get-ItemProperty -Path $run -Name 'Plex Media Server' -ErrorAction SilentlyContinue).'Plex Media Server'
if ($plex) {
    Remove-ItemProperty -Path $run -Name 'Plex Media Server'
    Remove-ItemProperty -Path $approved -Name 'Plex Media Server' -ErrorAction SilentlyContinue
    Write-Host "Removed Plex Media Server from startup (was: $plex)"
} else {
    Write-Host 'Plex Media Server was not in startup'
}

Write-Host ''
Write-Host 'Startup entries now:'
(Get-ItemProperty -Path $run | Select-Object * -ExcludeProperty PS* | Format-List | Out-String).Trim()
