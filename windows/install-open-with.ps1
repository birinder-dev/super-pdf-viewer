param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

if ($ExtensionId) {
  if ($ExtensionId -notmatch '^[a-p]{32}$') {
    throw "ExtensionId must be a 32-character Chrome extension ID (letters a-p)."
  }
  Set-Content -LiteralPath (Join-Path $PSScriptRoot "extension-id.txt") -Value $ExtensionId -NoNewline
}

$vbsPath = Join-Path $PSScriptRoot "open-with-super-pdf.vbs"
$command = "wscript.exe `"$vbsPath`" `"%1`""

# Register ProgID under HKCU (no admin required)
$progIdKey = "HKCU:\Software\Classes\SuperPDFViewer.pdf"
New-Item -Path "$progIdKey\Application" -Force | Out-Null
Set-ItemProperty -Path $progIdKey -Name "(default)" -Value "Super PDF Viewer Document"
Set-ItemProperty -Path $progIdKey\Application -Name "ApplicationName" -Value "Super PDF Viewer"
Set-ItemProperty -Path $progIdKey\Application -Name "ApplicationDescription" -Value "Open PDF in Chrome with Super PDF Viewer"

New-Item -Path "$progIdKey\shell\open" -Force | Out-Null
Set-ItemProperty -Path "$progIdKey\shell\open" -Name "FriendlyAppName" -Value "Super PDF Viewer"
New-Item -Path "$progIdKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$progIdKey\shell\open\command" -Name "(default)" -Value $command

# Attach to .pdf OpenWithProgids
$openWithKey = "HKCU:\Software\Classes\.pdf\OpenWithProgids"
New-Item -Path $openWithKey -Force | Out-Null
New-ItemProperty -Path $openWithKey -Name "SuperPDFViewer.pdf" -Value "" -PropertyType String -Force | Out-Null

Write-Host "Registered 'Super PDF Viewer' in Windows 'Open with' for .pdf files."
if (-not $ExtensionId -and -not (Test-Path (Join-Path $PSScriptRoot "extension-id.txt"))) {
  Write-Host "Note: Make sure 'Allow access to file URLs' is enabled for Super PDF Viewer in chrome://extensions,"
  Write-Host "or re-run with -ExtensionId <32-char-id> from chrome://extensions."
}
