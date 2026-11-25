# Parallel ranged download for a single URL (GitHub releases, HF, anything with Content-Length).
# Single-connection throughput to github.com measures ~20 KB/s here; N ranges multiply it.
# No resume: a short part is deleted and refetched, because curl -L with -C - double-applies
# the offset after a redirect and silently corrupts the part.
param(
  [Parameter(Mandatory=$true)][string]$Url,
  [Parameter(Mandatory=$true)][string]$OutFile,
  [int]$Parts = 8
)
$ErrorActionPreference = 'Stop'
$curl = 'C:\Windows\System32\curl.exe'
$dir = Split-Path -Parent $OutFile
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

$total = [int64]0
for ($attempt = 1; $attempt -le 5 -and $total -eq 0; $attempt++) {
  $head = & $curl -sIL --max-time 30 --retry 3 $Url 2>&1
  foreach ($l in $head) { if ($l -match '^content-length:\s*(\d+)') { $total = [int64]$Matches[1] } }
  if ($total -eq 0) { Start-Sleep -Seconds 2 }
}
if ($total -eq 0) { throw 'no content-length' }

if ((Test-Path $OutFile) -and ((Get-Item $OutFile).Length -eq $total)) {
  Write-Host 'already complete'
  return
}
if (Test-Path $OutFile) { Remove-Item $OutFile -Force }
Get-ChildItem $dir -Filter ((Split-Path -Leaf $OutFile) + '.prt*') -ErrorAction SilentlyContinue | Remove-Item -Force

$chunk = [int64][math]::Ceiling([double]$total / [double]$Parts)
Write-Host ('total ' + [math]::Round($total/1MB,2) + ' MB, ' + $Parts + ' parts')

$jobs = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $Parts; $i++) {
  $s = [int64]$i * $chunk
  $e = [int64][math]::Min([double]$s + [double]$chunk - 1.0, [double]($total - 1))
  if ($s -gt $e) { continue }
  $pf = $OutFile + '.prt' + $i
  $range = $s.ToString() + '-' + $e.ToString()
  $job = Start-Job -ScriptBlock {
    param($c, $u, $r, $f)
    & $c -sL --retry 30 --retry-all-errors --retry-delay 2 --max-time 3600 -r $r -o $f $u
  } -ArgumentList @($curl, $Url, $range, $pf)
  [void]$jobs.Add($job)
}
$jobs | Wait-Job | Out-Null
$jobs | Receive-Job | Out-Null
$jobs | Remove-Job -Force

$fs = [IO.File]::Create($OutFile)
$sum = [int64]0
for ($i = 0; $i -lt $Parts; $i++) {
  $pf = $OutFile + '.prt' + $i
  if (-not (Test-Path $pf)) { continue }
  $bytes = [IO.File]::ReadAllBytes($pf)
  $fs.Write($bytes, 0, $bytes.Length)
  $sum += $bytes.Length
}
$fs.Close()
if ($sum -ne $total) { throw ('mismatch ' + $sum + ' vs ' + $total) }
Get-ChildItem $dir -Filter ((Split-Path -Leaf $OutFile) + '.prt*') | Remove-Item -Force
Write-Host ('done ' + [math]::Round((Get-Item $OutFile).Length/1MB,2) + ' MB')
