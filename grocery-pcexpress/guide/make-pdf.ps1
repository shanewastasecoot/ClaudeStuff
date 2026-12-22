$here = $PSScriptRoot
$out  = Join-Path $here 'Grocery-List-Cheat-Sheet.pdf'
$src  = 'file:///' + ((Join-Path $here 'grocery-guide.html') -replace '\\','/')
Remove-Item $out -ErrorAction SilentlyContinue
& 'C:\Program Files\Google\Chrome\Application\chrome.exe' --headless=new --disable-gpu --no-pdf-header-footer "--print-to-pdf=$out" $src | Out-Null
Start-Sleep -Seconds 1
if (Test-Path $out) { "PDF written: {0:N0} bytes" -f (Get-Item $out).Length } else { 'PDF not written' }
