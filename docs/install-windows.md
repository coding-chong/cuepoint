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

`video-context-mcp doctor --json` reports `"toolchain_mode": "managed"` and lists `ytdlp`, `ffmpeg`, `ffprobe` as managed components pinned to specific versions (ffmpeg/ffprobe 8.1.2, yt-dlp 2026.06.09). `setup` provisions them into `C:\Users\Alice\.cache\video-context-mcp`.

So a system-wide ffmpeg is **not required for the server**. It is only needed by our own validation scripts; point them at the managed binary:

```powershell
$env:VCM_CACHE_DIR = "$env:USERPROFILE\.cache\video-context-mcp"
```

`winget install Gyan.FFmpeg` stalled at a 0-byte download on this network and was abandoned; do not add it as a hard dependency.

If you do need a system ffmpeg, note the measured throughput on this link (15-second samples, same 17 MB asset):

| Path | Speed |
|---|---|
| direct from GitHub releases | ~16 KB/s |
| through local proxy (127.0.0.1:7897) | ~288 KB/s (18x) |
| gyan.dev direct | ~7 KB/s |

Node's built-in `fetch` does not read the system proxy. Set `HTTPS_PROXY` / `HTTP_PROXY` **and** `NODE_USE_ENV_PROXY=1` before running `video-context-mcp setup`, otherwise provisioning crawls or appears to hang at 0%.

## 4. Upstream defaults are English-first (verify, do not assume)

From `doctor --json` on a fresh install:

| Component | Default | Consequence |
|---|---|---|
| ASR fallback | `Xenova/whisper-base.en` | English-only model |
| ASR native | `ggml-base.en.bin` | English-only model |
| OCR | `createWorker('eng', ...)` in `src/pipeline/ocr.ts` | Chinese screen text unreadable |
| Embeddings | `Xenova/all-MiniLM-L6-v2` (384d) | Chinese retrieval effectively broken |

These four are the whole reason this project needs patches P1/P2 plus two environment variables.

## 5. Environment variables that matter

```powershell
$env:VCM_CACHE_DIR    = "$env:USERPROFILE\.cache\video-context-mcp"
$env:VCM_WHISPER_MODEL = 'D:\work\models\ggml-small.bin'   # multilingual, not *.en.bin
$env:VCM_EMBED_MODEL   = 'Xenova/multilingual-e5-small'      # mean pooling, 384d
$env:VCM_FFMPEG_BIN    = '<managed ffmpeg path>'             # if the host does not inherit PATH
```

Changing `VCM_EMBED_MODEL` changes vector dimensionality. Vector dimensions are inferred at `createTable`, so an existing index must be deleted before rebuilding (`repair_embeddings` rebuilds from stored text without re-downloading the media).
