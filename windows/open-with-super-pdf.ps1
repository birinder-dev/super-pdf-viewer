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

function Find-ExtensionInfo {
  $idFile = Join-Path $PSScriptRoot "extension-id.txt"
  if (Test-Path $idFile) {
    $extId = (Get-Content -LiteralPath $idFile -Raw).Trim()
    if ($extId -match '^[a-p]{32}$') {
      return @{ Id = $extId; Profile = $null }
    }
  }

  $extPath = (Resolve-Path (Join-Path $PSScriptRoot "..\extension")).Path.ToLowerInvariant()
  $userData = Join-Path $env:LocalAppData "Google\Chrome\User Data"
  if (Test-Path $userData) {
    $prefFiles = Get-ChildItem -Path $userData -Filter "*Preferences" -Recurse -Depth 2 -ErrorAction SilentlyContinue
    foreach ($pf in $prefFiles) {
      try {
        $json = Get-Content -LiteralPath $pf.FullName -Raw | ConvertFrom-Json
        $settings = $json.extensions.settings
        if ($settings) {
          foreach ($prop in $settings.PSObject.Properties) {
            $p = $prop.Value.path
            if ($p -and $p.ToLowerInvariant() -eq $extPath -and $prop.Name -match '^[a-p]{32}$') {
              return @{ Id = $prop.Name; Profile = $pf.Directory.Name }
            }
          }
        }
      } catch {
        # ignore unreadable profile preferences
      }
    }
  }
  return $null
}

$resolved = (Resolve-Path -LiteralPath $FilePath).Path
$fileUri = ([System.Uri]$resolved).AbsoluteUri

$targetUrl = $fileUri
$argsList = @()
$info = Find-ExtensionInfo
if ($info -and $info.Id) {
  $targetUrl = "chrome-extension://$($info.Id)/viewer/viewer.html#$fileUri"
  if ($info.Profile) {
    $argsList += "`"--profile-directory=$($info.Profile)`""
  }
}
$argsList += "`"$targetUrl`""

$chrome = Find-Chrome
Start-Process -FilePath $chrome -ArgumentList $argsList
