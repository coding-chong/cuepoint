<#
.SYNOPSIS
  Fetch the FunASR Paraformer binary + GGUF models cuepoint uses by default.

.DESCRIPTION
  cuepoint's default ASR engine is FunASR Paraformer (ADR D13/D16):
    - llama-funasr-paraformer.exe from modelscope/FunASR release runtime-llamacpp-v0.2.6
      (Windows x64 AVX2 build; no Python at runtime)
    - paraformer-q8.gguf from FunAudioLLM/Paraformer-GGUF (via hf-mirror.com)
    - fsmn-vad.gguf from FunAudioLLM/fsmn-vad-GGUF (via hf-mirror.com)

.PARAMETER DataRoot
  Data root; defaults to CUEPOINT_DATA_DIR or ~/cuepoint-data.
  Places the binary in artifacts/funasr-avx2 and models in models/funasr.
#>
[CmdletBinding()]
param(
  [string]$DataRoot = $(if ($env:CUEPOINT_DATA_DIR) { $env:CUEPOINT_DATA_DIR } else { Join-Path $HOME 'cuepoint-data' })
)

$ErrorActionPreference = 'Stop'
$curl = (Get-Command curl.exe -ErrorAction SilentlyContinue).Source
if (-not $curl) { $curl = 'curl' }

$binDir   = Join-Path $DataRoot 'artifacts\funasr-avx2'
$modelDir = Join-Path $DataRoot 'models\funasr'
New-Item -ItemType Directory -Force -Path $binDir, $modelDir | Out-Null

$exe = Join-Path $binDir 'llama-funasr-paraformer.exe'
if (-not (Test-Path $exe)) {
  $zip = Join-Path $env:TEMP 'funasr-llamacpp-windows-x64-avx2.zip'
  Write-Host 'Fetching funasr-llamacpp-windows-x64-avx2.zip (runtime-llamacpp-v0.2.6)'
  & $curl -L --retry 10 --retry-delay 2 --retry-all-errors --max-time 900 -o $zip 'https://github.com/modelscope/FunASR/releases/download/runtime-llamacpp-v0.2.6/funasr-llamacpp-windows-x64-avx2.zip'
  if (-not (Test-Path $zip)) { throw 'FunASR binary download failed' }
  $ex = Join-Path $env:TEMP 'funasr-llamacpp-ex'
  if (Test-Path $ex) { Remove-Item $ex -Recurse -Force }
  Expand-Archive -LiteralPath $zip -DestinationPath $ex -Force
  $found = Get-ChildItem $ex -Recurse -Filter 'llama-funasr-paraformer.exe' | Select-Object -First 1
  if (-not $found) { throw 'llama-funasr-paraformer.exe not found in the archive' }
  Copy-Item $found.FullName $exe -Force
  Get-ChildItem $found.Directory -Filter '*.dll' | ForEach-Object { Copy-Item $_.FullName $binDir -Force }
} else {
  Write-Host 'llama-funasr-paraformer.exe present'
}

$models = @(
  @{ Name = 'paraformer-q8.gguf'; Url = 'https://hf-mirror.com/FunAudioLLM/Paraformer-GGUF/resolve/main/paraformer-q8.gguf' },
  @{ Name = 'fsmn-vad.gguf';      Url = 'https://hf-mirror.com/FunAudioLLM/fsmn-vad-GGUF/resolve/main/fsmn-vad.gguf' }
)
foreach ($m in $models) {
  $out = Join-Path $modelDir $m.Name
  if (Test-Path $out) { Write-Host ($m.Name + ' present'); continue }
  Write-Host ('Fetching ' + $m.Name)
  & $curl -L --retry 10 --retry-delay 2 --retry-all-errors --max-time 3600 -o $out $m.Url
  if (-not (Test-Path $out)) { throw ($m.Name + ' download failed') }
  '{0} -> {1:N0} MB' -f $m.Name, ((Get-Item $out).Length / 1MB)
}

Write-Host ''
Write-Host 'Set before running cuepoint:'
Write-Host ('  VCM_WHISPER_BIN   = ' + $exe)
Write-Host ('  VCM_WHISPER_MODEL = ' + (Join-Path $modelDir 'paraformer-q8.gguf'))
Write-Host ('  VCM_FUNASR_VAD    = ' + (Join-Path $modelDir 'fsmn-vad.gguf'))
