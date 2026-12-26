<#
.SYNOPSIS
  Fetch yt-dlp 2026.06.09 into <DataRoot>/tools/bin.

.DESCRIPTION
  The runtime manifest pins yt-dlp to 2026.06.09; this downloads the standalone
  yt-dlp.exe for Windows x64.
#>
[CmdletBinding()]
param(
  [string]$DataRoot = $(if ($env:CUEPOINT_DATA_DIR) { $env:CUEPOINT_DATA_DIR } else { Join-Path $HOME 'cuepoint-data' })
)

$ErrorActionPreference = 'Stop'
$curl = (Get-Command curl.exe -ErrorAction SilentlyContinue).Source
if (-not $curl) { $curl = 'curl' }
$version = '2026.06.09'
$dest = Join-Path $DataRoot 'tools\bin'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$exe = Join-Path $dest 'yt-dlp.exe'
if (Test-Path $exe) { Write-Output 'yt-dlp.exe present'; exit 0 }
$url = "https://github.com/yt-dlp/yt-dlp/releases/download/$version/yt-dlp.exe"
Write-Output "Fetching yt-dlp $version"
& $curl -L --retry 10 --retry-delay 2 --retry-all-errors --max-time 900 -o $exe $url
if (-not (Test-Path $exe)) { throw 'yt-dlp download failed' }
Write-Output ('  VCM_YTDLP_BIN = ' + $exe)
