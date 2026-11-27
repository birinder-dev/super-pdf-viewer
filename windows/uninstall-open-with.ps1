$ErrorActionPreference = "Stop"

$progIdKey = "HKCU:\Software\Classes\SuperPDFViewer.pdf"
if (Test-Path $progIdKey) {
  Remove-Item -Path $progIdKey -Recurse -Force
}

$openWithKey = "HKCU:\Software\Classes\.pdf\OpenWithProgids"
if (Test-Path $openWithKey) {
  Remove-ItemProperty -Path $openWithKey -Name "SuperPDFViewer.pdf" -ErrorAction SilentlyContinue
}

Write-Host "Unregistered 'Super PDF Viewer' from Windows 'Open with' for .pdf files."
