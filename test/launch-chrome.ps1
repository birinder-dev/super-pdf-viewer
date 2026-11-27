$ErrorActionPreference = "Stop"
$chrome = "C:\Users\HP\AppData\Local\Temp\opencode\browsers\chrome\win64-158.0.8127.88\chrome-win64\chrome.exe"
$profile = "C:\Users\HP\AppData\Local\Temp\opencode\spv-profile2"
Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*spv-profile2*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
$p = Start-Process -FilePath $chrome -ArgumentList @(
  "--user-data-dir=$profile",
  "--load-extension=D:\super-pdf-viewer\extension",
  "--remote-debugging-port=9333",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-default-apps",
  "--disable-gpu",
  "about:blank"
) -PassThru
Start-Sleep -Seconds 7
"launched $($p.Id)"
try { (Invoke-WebRequest http://127.0.0.1:9333/json/version -UseBasicParsing -TimeoutSec 5).StatusCode } catch { "cdp down: $_" }
