# Parallel ranged download for HF-hosted ggml models.
# hf-mirror throttles one connection to ~80 KB/s here; N ranges multiply throughput.
# Resume is intentionally NOT attempted: a half-written range is deleted and refetched,
# because curl's -C - plus -r double-applies the offset and silently corrupts the part.
param(
  [Parameter(Mandatory=$true)][string]$Name,
  [string]$Repo = 'ggerganov/whisper.cpp',
  [string]$Dest = (Join-Path (Split-Path -Parent $PSScriptRoot) 'models'),
  [int]$Parts = 12,
  [int64]$Total = 0
)
$ErrorActionPreference = 'Stop'
$curl = 'C:\Windows\System32\curl.exe'
$url = 'https://hf-mirror.com/' + $Repo + '/resolve/main/' + $Name
$out = $Dest + '\' + $Name
if (-not (Test-Path $Dest)) { New-Item -ItemType Directory -Force -Path $Dest | Out-Null }

# HEAD is flaky on the mirror; retry before falling back to -Total.
$total = [int64]0
for ($attempt = 1; $attempt -le 5 -and $total -eq 0; $attempt++) {
  $head = & $curl -sIL --max-time 30 --retry 3 $url 2>&1
  foreach ($l in $head) {
    if ($l -match '^content-length:\s*(\d+)') { $total = [int64]$Matches[1] }
  }
  if ($total -eq 0) { Start-Sleep -Seconds 3 }
}
if ($total -eq 0) {
  if ($Total -gt 0) { $total = $Total }
  else { throw 'no content-length after 5 attempts; pass -Total <bytes>' }
}

if ((Test-Path $out) -and ((Get-Item $out).Length -eq $total)) {
  Write-Host ($Name + ' already complete: ' + [math]::Round($total/1MB,1) + ' MB')
  return
}
if (Test-Path $out) { Remove-Item $out -Force }
# Drop any leftover .rest fragments from earlier interrupted runs.
Get-ChildItem $Dest -Filter ($Name + '.*rest') -ErrorAction SilentlyContinue | Remove-Item -Force

$chunk = [int64][math]::Ceiling([double]$total / [double]$Parts)
Write-Host ($Name + ': ' + [math]::Round($total/1MB,1) + ' MB, ' + $Parts + ' parts')

$jobs = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $Parts; $i++) {
  $s = [int64]$i * $chunk
  $e = [int64][math]::Min([double]$s + [double]$chunk - 1.0, [double]($total - 1))
  $want = $e - $s + 1
  $pf = $Dest + '\' + $Name + '.part' + $i
  if ((Test-Path $pf) -and ((Get-Item $pf).Length -eq $want)) {
    Write-Host ('  part ' + $i + ' already complete')
    continue
  }
  if (Test-Path $pf) { Remove-Item $pf -Force }
  $range = $s.ToString() + '-' + $e.ToString()
  Write-Host ('  part ' + $i + ' ' + $range)
  $job = Start-Job -ScriptBlock {
    param($c, $u, $r, $f)
    & $c -sL --retry 30 --retry-all-errors --retry-delay 2 --max-time 7200 -r $r -o $f $u
  } -ArgumentList @($curl, $url, $range, $pf)
  [void]$jobs.Add($job)
}

if ($jobs.Count -gt 0) {
  $jobs | Wait-Job | Out-Null
  $jobs | Receive-Job | Out-Null
  $jobs | Remove-Job -Force
}

$sum = [int64]0
for ($i = 0; $i -lt $Parts; $i++) { $sum += (Get-Item ($Dest + '\' + $Name + '.part' + $i)).Length }
if ($sum -ne $total) { throw ('mismatch ' + $sum + ' vs ' + $total) }

$fs = [IO.File]::Create($out)
for ($i = 0; $i -lt $Parts; $i++) {
  $p = $Dest + '\' + $Name + '.part' + $i
  $bytes = [IO.File]::ReadAllBytes($p)
  $fs.Write($bytes, 0, $bytes.Length)
}
$fs.Close()
for ($i = 0; $i -lt $Parts; $i++) { Remove-Item ($Dest + '\' + $Name + '.part' + $i) -Force }
Write-Host ('done: ' + $out + '  ' + [math]::Round((Get-Item $out).Length/1MB,1) + ' MB')
