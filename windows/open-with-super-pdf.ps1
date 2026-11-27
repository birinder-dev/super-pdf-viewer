param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$FilePath
)

$ErrorActionPreference = "Stop"

function Find-Chrome {
  $regPaths = @(
    "HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
    "HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
  )
  foreach ($reg in $regPaths) {
    if (Test-Path $reg) {
      $val = (Get-ItemProperty $reg).'(default)'
      if ($val -and (Test-Path $val)) { return $val }
    }
  }
  $candidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { return $c }
  }
  throw "Google Chrome executable not found."
}

$resolved = (Resolve-Path -LiteralPath $FilePath).Path
$fileUri = ([System.Uri]$resolved).AbsoluteUri

$idFile = Join-Path $PSScriptRoot "extension-id.txt"
$targetUrl = $fileUri
if (Test-Path $idFile) {
  $extId = (Get-Content -LiteralPath $idFile -Raw).Trim()
  if ($extId -match '^[a-p]{32}$') {
    $targetUrl = "chrome-extension://$extId/viewer/viewer.html#$fileUri"
  }
}

$chrome = Find-Chrome
Start-Process -FilePath $chrome -ArgumentList @($targetUrl)
