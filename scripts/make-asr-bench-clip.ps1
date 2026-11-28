# Synthesize a Chinese technical speech clip with a known anchor-word list,
# so ASR accuracy can be scored by exact recall rather than by reading vibes.
param(
  [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'artifacts\asr-bench'),
  [string]$Voice = 'Microsoft Huihui Desktop',
  [int]$Rate = -1
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Force -Path $OutDir | Out-Null }

# Anchor terms are embedded in Chinese sentences the way a programmer actually
# says them. The list is the scoring rubric: 30 terms, each must survive.
$anchor = @(
  'useEffect','pnpm','EACCES','manifest.js','TypeScript','stderr','npm',
  'Docker','Webpack','async','await','JSON','HTTP','GET','POST',
  'callback','Promise','regex','SQL','Redis','Nginx','CORS','JWT',
  'localhost','8080','git','commit','branch','merge','deploy'
)

$script = @(
  '这一节我们讲前端构建。首先运行 pnpm install，如果你的环境里还没有 pnpm，先用 npm 装一个。',
  '接着打开 manifest.js，注意 useEffect 里的依赖数组。TypeScript 会在这里报类型错误。',
  '如果你看到 EACCES 这个错误，说明文件权限不对，去看 stderr 的输出。',
  '我们再用 Docker 起一个 Redis，配置写在 Nginx 后面，注意 CORS 和 JWT 的设置。',
  '发送一个 POST 请求到 localhost 的 8080 端口，返回的一定是 JSON 格式。',
  '这个 async 函数里的 await 不能漏，否则 Promise 会一直挂着。',
  '正则用 regex 测试一下，SQL 那边先起一个 GET 接口。',
  '最后 git commit，切一个 branch，做完 merge 就可以 deploy 了。',
  '刚才说的 Webpack 配置和 callback 的写法，你自己再复述一遍。'
)

Add-Type -AssemblyName System.Speech
$syn = New-Object System.Speech.Synthesis.SpeechSynthesizer
$syn.SelectVoice($Voice)
$syn.Rate = $Rate
$wav = Join-Path $OutDir 'clip_zh_tech.wav'
if (Test-Path $wav) { Remove-Item $wav -Force }
$sb = New-Object System.Text.StringBuilder
foreach ($s in $script) { [void]$sb.AppendLine($s) }
$syn.SetOutputToWaveFile($wav)
$syn.Speak($sb.ToString())
$syn.Dispose()

'wav: ' + [math]::Round((Get-Item $wav).Length/1MB,2) + ' MB'

# 16 kHz mono, the format whisper expects and vcm's toWav16k produces.
$ff = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin\ffmpeg.exe'
$wav16 = Join-Path $OutDir 'clip_zh_tech_16k.wav'
& $ff -hide_banner -loglevel error -y -i $wav -vn -ar 16000 -ac 1 -c:a pcm_s16le $wav16
'16k: ' + [math]::Round((Get-Item $wav16).Length/1MB,2) + ' MB'

$dur = & (Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\bin\ffprobe.exe') -v error -show_entries format=duration -of csv=p=0 $wav16
'duration: ' + $dur + ' s'

$anchor -join ',' | Set-Content (Join-Path $OutDir 'anchors.txt') -Encoding utf8
$sb.ToString() | Set-Content (Join-Path $OutDir 'ground-truth.txt') -Encoding utf8
'anchors: ' + $anchor.Count
