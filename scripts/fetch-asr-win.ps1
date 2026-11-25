<#
.SYNOPSIS
  Fetch whisper-cli and the ASR models cuepoint needs on Windows.

.DESCRIPTION
  whisper.cpp ships no Windows prebuilt in its newest releases (v1.9.6 has zero
  assets); v1.7.6 is the last tag with whisper-bin-x64.zip. Its cli already
  supports both flags this project needs:
    --prompt   (cli.cpp:188)  technical vocabulary injection
    --vad      (cli.cpp:202)  silero VAD, needs -vm pointing at a ggml model

  Models come from hf-mirror.com, which measures ~1.1 MB/s here versus ~16 KB/s
  from GitHub releases.
#>
[CmdletBinding()]
param(
  [string]$Dest = (Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin'),
  [string]$ModelDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'models'),
  [ValidateSet('small-q8', 'small', 'turbo', 'all')]
  [string]$Models = 'small-q8'
)

$ErrorActionPreference = 'Stop'
$curl = 'C:\Windows\System32\curl.exe'

New-Item -ItemType Directory -Force -Path $Dest, $ModelDir | Out-Null

# --- whisper-cli -------------------------------------------------------------
$cliDest = Join-Path $Dest 'whisper-cli.exe'
if (-not (Test-Path $cliDest)) {
  $zip = Join-Path $env:TEMP 'whisper-bin-x64.zip'
  Write-Host 'Fetching whisper-bin-x64.zip (v1.7.6, last tag with a Windows x64 build)'
  & $curl -L --retry 10 --retry-delay 2 --retry-all-errors --max-time 900 -o $zip 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-bin-x64.zip'
  if (-not (Test-Path $zip)) { throw 'download failed' }

  $ex = Join-Path $env:TEMP 'whisper-bin-x64-ex'
  if (Test-Path $ex) { Remove-Item $ex -Recurse -Force }
  Expand-Archive -LiteralPath $zip -DestinationPath $ex -Force

  $found = Get-ChildItem $ex -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
  if (-not $found) { throw 'whisper-cli.exe not found in the archive' }
  Copy-Item $found.FullName $cliDest -Force
  Get-ChildItem $found.Directory -Filter '*.dll' | ForEach-Object { Copy-Item $_.FullName $Dest -Force }
}

& $cliDest --help 2>&1 | Select-Object -First 1

# --- models ------------------------------------------------------------------
$wanted = switch ($Models) {
  'small-q8' { @('ggml-small-q8_0.bin') }
  'small'    { @('ggml-small.bin') }
  'turbo'    { @('ggml-large-v3-turbo-q5_0.bin') }
  'all'      { @('ggml-small-q8_0.bin', 'ggml-large-v3-turbo-q5_0.bin') }
}

foreach ($m in $wanted) {
  $out = Join-Path $ModelDir $m
  if (Test-Path $out) { Write-Host ($m + ' present'); continue }
  Write-Host ('Fetching ' + $m + ' from hf-mirror')
  & $curl -L --retry 10 --retry-delay 2 --retry-all-errors --max-time 3600 -o $out ('https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/' + $m)
  if (-not (Test-Path $out)) { throw ($m + ' download failed') }
  '{0} -> {1:N0} MB' -f $m, ((Get-Item $out).Length / 1MB)
}

# --- silero VAD --------------------------------------------------------------
$vad = Join-Path $ModelDir 'ggml-silero-v5.1.2.bin'
if (-not (Test-Path $vad)) {
  Write-Host 'Fetching silero VAD (0.8 MB)'
  & $curl -L --retry 10 --retry-all-errors --max-time 300 -o $vad 'https://hf-mirror.com/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin'
}
Write-Host ('VAD model: ' + $vad)

Write-Host ''
Write-Host 'Set before running cuepoint:'
Write-Host ('  VCM_WHISPER_BIN = ' + $cliDest)
Get-ChildItem $ModelDir -Filter '*.bin' -ErrorAction SilentlyContinue | ForEach-Object { Write-Host ('  model: ' + $_.Name + ' (' + [math]::Round($_.Length/1MB,0) + ' MB)') }
