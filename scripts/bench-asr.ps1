# Score one whisper-cli run against the anchor list.
param(
  [Parameter(Mandatory=$true)][string]$Model,
  [Parameter(Mandatory=$true)][string]$Audio,
  [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'artifacts\asr-bench'),
  [int]$Threads = 8,
  [string]$Label = 'run',
  [string]$Prompt = '',
  [string]$VadModel = '',
  [switch]$CarryPrompt
)
$ErrorActionPreference = 'Stop'
$cli = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin\whisper-cli.exe'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }
$base = Join-Path $OutDir $Label

$args = @('-m', $Model, '-f', $Audio, '-l', 'zh', '-t', $Threads.ToString(), '-ovtt', '-of', $base, '-pp')
if ($Prompt) { $args += @('--prompt', $Prompt) }
if ($CarryPrompt) { $args += '--carry-initial-prompt' }
if ($VadModel) { $args += @('--vad', '-vm', $VadModel) }

$sw = [Diagnostics.Stopwatch]::StartNew()
$log = Join-Path $OutDir ($Label + '.log')
& $cli @args *>&1 | Out-File -FilePath $log -Encoding utf8
$sw.Stop()

$vtt = $base + '.vtt'
$text = if (Test-Path $vtt) { Get-Content $vtt -Raw } else { '' }
$anchors = (Get-Content (Join-Path $OutDir 'anchors.txt') -Raw).Trim() -split ','
$hits = @()
$misses = @()
foreach ($a in $anchors) {
  if ($text -match [regex]::Escape($a)) { $hits += $a } else { $misses += $a }
}

$audioDur = [double](& (Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin\ffprobe.exe') -v error -show_entries format=duration -of csv=p=0 $Audio)
$wall = $sw.Elapsed.TotalSeconds
$rtf = $wall / $audioDur

'{0}: {1}/{2} anchors ({3:N0}%)  wall={4:N1}s  audio={5:N1}s  RTF={6:N2}  xRealtime={7:N1}' -f $Label, $hits.Count, $anchors.Count, (100*$hits.Count/$anchors.Count), $wall, $audioDur, $rtf, (1/$rtf)
if ($misses.Count -gt 0) { '  missed: ' + ($misses -join ', ') }
