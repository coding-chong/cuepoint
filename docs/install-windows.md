> **Historical / superseded (2026-12-27).** This page describes the earlier workflow of
> installing the upstream `@smallthinkingmachines/video-context-mcp` npm package. The code is now
> in [`runtime/`](../runtime/README.md); see the root README Quickstart for current steps.

# Windows install notes (verified 2026-11-25)

Every item below was observed on a real machine, not copied from a README.

## 1. npm 11 blocks postinstall scripts by default

Installing `@smallthinkingmachines/video-context-mcp` prints:

```
npm warn allow-scripts   better-sqlite3@12.11.1 (install: prebuild-install || node-gyp rebuild --release)
npm warn allow-scripts   onnxruntime-node@1.21.0 (postinstall: node ./script/install)
npm warn allow-scripts   tesseract.js@7.0.0 (postinstall: opencollective-postinstall || true)
```

The install still exits 0, so it looks fine — but `onnxruntime-node` never downloads its native binding and `better-sqlite3` never builds. The server then fails at runtime on the first embedding or indexing call.

**Correct command:**

```powershell
npm.cmd install -g @smallthinkingmachines/video-context-mcp `
  --registry=https://registry.npmjs.org `
  --allow-scripts=better-sqlite3,onnxruntime-node,tesseract.js
```

## 2. The npmmirror registry is missing this package version

With `registry=https://registry.npmmirror.com`:

```
npm error 404 Not Found - GET https://cdn.npmmirror.com/packages/%40smallthinkingmachines/video-context-mcp/0.8.0/video-context-mcp-0.8.0.tgz
```

`npm view` reports 0.8.0 as the only available version, but the tarball is absent. Use the official registry for this install.

## 3. ffmpeg: the server fetches its own — a system copy is optional

`video-context-mcp doctor --json` reports `"toolchain_mode": "managed"` and lists `ytdlp`, `ffmpeg`, `ffprobe` as managed components pinned to specific versions (ffmpeg/ffprobe 8.1.2, yt-dlp 2026.06.09). `setup` provisions them into `%USERPROFILE%\.cache\video-context-mcp`.

So a system-wide ffmpeg is **not required for the server**. It is only needed by our own validation scripts; point them at the managed binary:

```powershell
$env:VCM_CACHE_DIR = "$env:USERPROFILE\.cache\video-context-mcp"
```

`winget install Gyan.FFmpeg` stalled at a 0-byte download on this network and was abandoned; do not add it as a hard dependency.

If you do need a system ffmpeg, note the measured throughput on this link (15-second samples, same 17 MB asset):

| Path | Speed |
|---|---|
| direct from GitHub releases | ~16 KB/s |
| through a local HTTP proxy | ~288 KB/s (18x) |
| gyan.dev direct | ~7 KB/s |

Node's built-in `fetch` does not read the system proxy. Set `HTTPS_PROXY` / `HTTP_PROXY` **and** `NODE_USE_ENV_PROXY=1` before running `video-context-mcp setup`, otherwise provisioning crawls or appears to hang at 0%.

## 4. Upstream defaults are English-first (historical)

The unpatched 0.8.0 package defaulted to English-only ASR, English OCR, and all-MiniLM
embeddings. This project now owns its runtime (`runtime/`): FunASR Paraformer for ASR,
`Xenova/bge-small-zh-v1.5` for embeddings, OCR off by default (the caller is a vision model).
See `docs/decisions.md` D13/D16/D25/D27.

## 5. Environment variables that matter

```powershell
$env:CUEPOINT_DATA_DIR = "$env:USERPROFILE\cuepoint-data"   # data root; defaults to ~/cuepoint-data
$env:VCM_CACHE_DIR     = "$env:CUEPOINT_DATA_DIR\cache"     # optional; wins over CUEPOINT_DATA_DIR
$env:VCM_FFMPEG_BIN    = "$env:CUEPOINT_DATA_DIR\tools\bin\ffmpeg.exe"
$env:VCM_FFPROBE_BIN   = "$env:CUEPOINT_DATA_DIR\tools\bin\ffprobe.exe"
$env:VCM_YTDLP_BIN     = "$env:CUEPOINT_DATA_DIR\tools\bin\yt-dlp.exe"
$env:VCM_WHISPER_BIN   = "$env:CUEPOINT_DATA_DIR\artifacts\funasr-avx2\llama-funasr-paraformer.exe"
$env:VCM_WHISPER_MODEL = "$env:CUEPOINT_DATA_DIR\models\funasr\paraformer-q8.gguf"
$env:VCM_FUNASR_VAD    = "$env:CUEPOINT_DATA_DIR\models\funasr\fsmn-vad.gguf"
```

Changing the embedding model changes vector dimensionality; the vector table must be cleared and
rebuilt (`repair_embeddings` rebuilds from stored text without re-downloading the media).
