<#
.SYNOPSIS
  Fetch the exact ffmpeg build that video-context-mcp pins (8.1.2) on a network
  where GitHub and gyan.dev are unusably slow.

.DESCRIPTION
  Measured on the dev machine: GitHub assets arrive at ~16-28 KB/s per stream and
  gyan.dev's versioned package path 404s once a newer release ships. gh-proxy.com
  serves the same asset and supports HTTP range requests (206 Partial Content),
  so we split the download into N ranged streams and concatenate.

  The pinned version matters: dist/runtime/manifest.js rejects any binary whose
  `-version` output does not match `version 8.1.2`.

.PARAMETER Dest
  Directory to place ffmpeg.exe / ffprobe.exe into. Defaults to <repo>/tools/bin.
#>
[CmdletBinding()]
param(
  [string]$Dest = (Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin'),
  [int]$Streams = 8
)

$ErrorActionPreference = 'Stop'

$version = '8.1.2'
$asset   = "ffmpeg-$version-essentials_build.zip"
$url     = "https://gh-proxy.com/https://github.com/GyanD/codexffmpeg/releases/download/$version/$asset"
$total   = 109728040
$work    = Join-Path $env:TEMP "ffmpeg-$version-parts"
$curl    = 'C:\Windows\System32\curl.exe'

if (-not (Test-Path $curl)) { throw "curl.exe not found at $curl" }

Write-Host "Downloading $asset ($([math]::Round($total/1MB,1)) MB) in $Streams ranged streams"

if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force -Path $work | Out-Null

$chunk = [math]::Ceiling($total / $Streams)
$jobs  = @()

for ($i = 0; $i -lt $Streams; $i++) {
  $from = $i * $chunk
  $to   = [math]::Min($from + $chunk - 1, $total - 1)
  $out  = Join-Path $work ('p{0:D2}' -f $i)
  $jobs += Start-Job -ScriptBlock {
    param($curlPath, $u, $a, $b, $dest)
    & $curlPath -L --max-time 3600 --retry 30 --retry-delay 2 --retry-all-errors -r "$a-$b" -o $dest -s $u
    (Get-Item $dest).Length
  } -ArgumentList $curl, $url, $from, $to, $out
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
while (($jobs | Where-Object { $_.State -eq 'Running' }).Count -gt 0) {
  Start-Sleep -Seconds 10
  $got = (Get-ChildItem $work -Filter 'p*' -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  Write-Host ("  {0:N1} / {1:N1} MB  ({2:N0}s)" -f ($got/1MB), ($total/1MB), $sw.Elapsed.TotalSeconds)
}

$jobs | Receive-Job | Out-Null
$jobs | Remove-Job -Force

$parts = Get-ChildItem $work -Filter 'p*' | Sort-Object Name
$sum   = ($parts | Measure-Object Length -Sum).Sum
if ($sum -ne $total) { throw "incomplete download: $sum of $total bytes" }

$zip = Join-Path $env:TEMP $asset
$fs  = [System.IO.File]::Create($zip)
try {
  foreach ($p in $parts) {
    $in = [System.IO.File]::OpenRead($p.FullName)
    try { $in.CopyTo($fs) } finally { $in.Dispose() }
  }
} finally { $fs.Dispose() }

Write-Host "Assembled $([math]::Round((Get-Item $zip).Length/1MB,1)) MB -> $zip"

$extract = Join-Path $env:TEMP "ffmpeg-$version-extract"
if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
Expand-Archive -LiteralPath $zip -DestinationPath $extract -Force

New-Item -ItemType Directory -Force -Path $Dest | Out-Null
foreach ($exe in @('ffmpeg.exe', 'ffprobe.exe')) {
  $found = Get-ChildItem $extract -Recurse -Filter $exe | Select-Object -First 1
  if (-not $found) { throw "$exe not found in archive" }
  Copy-Item $found.FullName (Join-Path $Dest $exe) -Force
}

foreach ($exe in @('ffmpeg.exe', 'ffprobe.exe')) {
  $path = Join-Path $Dest $exe
  $line = (& $path -version 2>&1 | Select-Object -First 1)
  Write-Host "$exe -> $line"
  if ($line -notmatch 'version 8\.1\.2') { throw "$exe is not version 8.1.2; video-context-mcp will reject it" }
}

Write-Host "OK: $Dest"
