# cuepoint

**Read the words. Look at the frame.** — transcript-first video evidence for AI agents.

Most "AI watches video" tools sample 1 frame per second and push everything into the context window. At the documented ~258 tokens/frame (+ ~5 tokens/s timestamps, + 32 tokens/s audio) that is roughly **300 tokens per second of video — about 1.04M tokens for one hour**. The result is four predictable failures:

1. **Phase miss** — the key frame lasts 0.8s and the sampler skips it.
2. **Resolution collapse** — the whole frame is downscaled to 512–768px, so IDE line numbers and slide footnotes vanish.
3. **Timestamp hallucination** — the model reports 5:10 for something that happened at 3:20.
4. **Deixis blindness** — the speaker says "look here", and a vision-only model never heard it.

This project takes the opposite route: build a **timestamped transcript index first**, then retrieve **only the frames the question actually needs**.

The name is the mechanism: a *cue* (the line of dialogue that points at the screen) resolves to a *point* (a timestamp), and the frame at that point is what gets looked at.

```
video ──> audio ──> ASR (multilingual ggml, explicit language)
                └─> segments[{start, end, text}] ──> hybrid index (FTS + dense)
                                                        │
                          agent question ───────────────┘
                                │
                                ├─ get_transcript(range)   → read what was said
                                └─ peek_frame(t)           → look at only that moment
```

## Status

Working end to end on Windows: transcript ingestion (FunASR Paraformer, CPU-only), hybrid
retrieval (FTS5 trigram + bge-small-zh vectors), exact-frame peek/crop, contact sheets and
shot lists. 13 MCP tools. Test suite: `node --test "test/*.test.mjs"`.

| Platform | State |
|---|---|
| Windows 10/11 x64 | Validated (the fetch scripts are PowerShell, the FunASR prebuilt is a Windows x64 AVX2 build) |
| Linux / macOS | Runtime code has branches for both, but the toolchain fetch scripts and FunASR prebuilt are Windows-only today; CI runs the unit suite on ubuntu-latest |

## Tools

| Tool | What it does |
|---|---|
| `ingest_video` / `get_ingest_status` | index a local file or YouTube URL; poll the job |
| `get_video_timeline` / `get_transcript` | outline + timestamped transcript, optionally sliced |
| `search_videos` | full-text (FTS5 trigram) + dense vector search, fused by RRF |
| `peek_frame` | image at a timestamp: stored keyframe, or exact frame when no keyframe is within 15 s |
| `crop_region` | zoom into a normalized bbox of the frame at a timestamp |
| `sample_frames` | one contact sheet of N stamped thumbnails for visual localisation |
| `list_shots` | camera-cut boundaries (start + duration) for a time range |
| `list_videos` / `delete_video` / `prune_cache` / `repair_embeddings` | library and maintenance |

## Quickstart (from a fresh clone)

Windows 11 / Node.js >= 22. CPU-only is fine (no CUDA needed).

```powershell
git clone https://github.com/coding-chong/cuepoint.git
cd cuepoint

# 1) runtime dependencies (better-sqlite3, onnxruntime, lancedb, ...)
npm run runtime:install

# 2) fetch the pinned toolchain + FunASR binary + GGUF models into ~/cuepoint-data
npm run tools:fetch

# 3) point the server at the data root and binaries
$env:CUEPOINT_DATA_DIR   = "$env:USERPROFILE\cuepoint-data"
$env:VCM_FFMPEG_BIN      = "$env:CUEPOINT_DATA_DIR\tools\bin\ffmpeg.exe"
$env:VCM_FFPROBE_BIN     = "$env:CUEPOINT_DATA_DIR\tools\bin\ffprobe.exe"
$env:VCM_YTDLP_BIN       = "$env:CUEPOINT_DATA_DIR\tools\bin\yt-dlp.exe"
$env:VCM_WHISPER_BIN     = "$env:CUEPOINT_DATA_DIR\artifacts\funasr-avx2\llama-funasr-paraformer.exe"
$env:VCM_WHISPER_MODEL   = "$env:CUEPOINT_DATA_DIR\models\funasr\paraformer-q8.gguf"
$env:VCM_FUNASR_VAD      = "$env:CUEPOINT_DATA_DIR\models\funasr\fsmn-vad.gguf"

# 4) sanity check + start the MCP server (stdio)
node runtime/index.js doctor --json
node runtime/index.js
```

Register it with an MCP client (example for Claude Desktop / any `mcpServers` config):

```json
{
  "mcpServers": {
    "cuepoint": {
      "command": "node",
      "args": ["D:\\path\\to\\cuepoint\\runtime\\index.js"],
      "env": {
        "CUEPOINT_DATA_DIR": "D:\\path\\to\\data",
        "VCM_FFMPEG_BIN": "D:\\path\\to\\data\\tools\\bin\\ffmpeg.exe",
        "VCM_FFPROBE_BIN": "D:\\path\\to\\data\\tools\\bin\\ffprobe.exe",
        "VCM_YTDLP_BIN": "D:\\path\\to\\data\\tools\\bin\\yt-dlp.exe",
        "VCM_WHISPER_BIN": "D:\\path\\to\\data\\artifacts\\funasr-avx2\\llama-funasr-paraformer.exe",
        "VCM_WHISPER_MODEL": "D:\\path\\to\\data\\models\\funasr\\paraformer-q8.gguf",
        "VCM_FUNASR_VAD": "D:\\path\\to\\data\\models\\funasr\\fsmn-vad.gguf"
      }
    }
  }
}
```

Typical tool sequence:

1. `ingest_video({ "url_or_path": "C:\\videos\\talk.mp4" })` → returns `video_id`, poll `get_ingest_status`.
2. `search_videos({ "query": "为什么说这个角色塑造不好", "limit": 5 })` → hits with timestamps.
3. `peek_frame({ "video_id": "...", "timestamp": 898 })` → the frame at that moment.
4. `sample_frames({ "video_id": "...", "start": 890, "end": 910 })` → 12-cell contact sheet.

## Running it locally (Windows)

Data lives outside the checkout. `CUEPOINT_DATA_DIR` defaults to
`~/cuepoint-data` (so `$HOME\cuepoint-data` / `%USERPROFILE%\cuepoint-data`), holding
`cache/ models/ artifacts/ tools/`. `VCM_CACHE_DIR` overrides the cache dir itself.

```powershell
$env:CUEPOINT_DATA_DIR    = "$env:USERPROFILE\cuepoint-data"
$env:VCM_FFMPEG_BIN       = "$env:CUEPOINT_DATA_DIR\tools\bin\ffmpeg.exe"
$env:VCM_FFPROBE_BIN      = "$env:CUEPOINT_DATA_DIR\tools\bin\ffprobe.exe"
$env:VCM_YTDLP_BIN        = "$env:CUEPOINT_DATA_DIR\tools\bin\yt-dlp.exe"
$env:VCM_WHISPER_BIN      = "$env:CUEPOINT_DATA_DIR\artifacts\funasr-avx2\llama-funasr-paraformer.exe"
$env:VCM_WHISPER_MODEL    = "$env:CUEPOINT_DATA_DIR\models\funasr\paraformer-q8.gguf"
$env:VCM_FUNASR_VAD       = "$env:CUEPOINT_DATA_DIR\models\funasr\fsmn-vad.gguf"
node runtime/index.js            # MCP over stdio
node runtime/index.js doctor --json
```

See `.env.example` for the full list.

## Tests

```powershell
npm test                  # unit tests; store-dependent tests skip without data
npm run runtime:check     # 27 static invariants
```

Tests that need a real ingested store (`mcp-e2e`, `alignment`, `topical-traps`,
`retrieval-matrix`, `search-context`, `semantic-threshold`, `funasr-adapter` inference) skip
when `CUEPOINT_DATA_DIR` / `VCM_CACHE_DIR` has no index. Set the env var and re-run to execute
them; CI reports the skipped count.

## Hardware note

Developed and validated on a machine **without CUDA**:

- Intel Core Ultra X7 358H (16C/16T, AVX2 + AVX-VNNI, no AVX-512)
- Intel Arc B390 iGPU, Intel NPU, 31.5 GB unified memory

ASR and indexing run locally on CPU; visual reasoning runs on a cloud VLM and receives only the handful of triggered frames.

## Dependencies

- Node.js >= 22
- ffmpeg 8.1.2 + ffprobe 8.1.2 + yt-dlp 2026.06.09 + FunASR Paraformer binary + GGUF models (`npm run tools:fetch` fetches them)
- A vision-capable LLM endpoint

See [docs/windows-toolchain.md](docs/windows-toolchain.md) for why those exact versions are pinned and how to fetch them behind a slow link.

## Repository layout

| Path | What it is |
|---|---|
| `runtime/` | The vcm 0.8.0 runtime, ejected from npm so this project owns it (patched and evolved since; see `docs/decisions.md`) |
| `test/` | Tests, importing `runtime/` directly rather than a copy of it |
| `scripts/` | Toolchain fetch, verification, and `check-runtime.mjs` |
| `docs/` | ADRs and platform notes |

Why `runtime/` is owned rather than depended on: two silent failures in the embedding path
(an unreachable model host, and an integrity check validating a path nothing wrote) were only
diagnosable by reading code that a diff against an unread `node_modules` tree could not show.

## Documentation

| File | Contents |
|---|---|
| [docs/decisions.md](docs/decisions.md) | ADRs: why transcript-first, why a two-line patch whitelist, model choices |
| [docs/windows-toolchain.md](docs/windows-toolchain.md) | ffmpeg version pin, measured download speeds, npm postinstall trap |
| [docs/install-windows.md](docs/install-windows.md) | install traps hit on Windows 11 |
| [runtime/README.md](runtime/README.md) | the ejected vcm 0.8.0 runtime this project now owns |
| [patches/README.md](patches/README.md) | per-patch evidence: the measurement that showed upstream was broken |

## License

MIT (see [LICENSE](LICENSE), plus upstream notices in `runtime/LICENSE` and `runtime/THIRD_PARTY_NOTICES.md`).
