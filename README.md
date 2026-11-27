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

Early. Toolchain verified; implementation in progress.

## Hardware note

Developed and validated on a machine **without CUDA**:

- Intel Core Ultra X7 358H (16C/16T, AVX2 + AVX-VNNI, no AVX-512)
- Intel Arc B390 iGPU, Intel NPU, 31.5 GB unified memory

ASR and indexing run locally on CPU; visual reasoning runs on a cloud VLM and receives only the handful of triggered frames.

## Dependencies

- Node.js >= 22
- ffmpeg 8.1.2 + ffprobe 8.1.2 + yt-dlp 2026.06.09 (`scripts/fetch-ffmpeg-win.ps1` pins and fetches these)
- A vision-capable LLM endpoint

See [docs/windows-toolchain.md](docs/windows-toolchain.md) for why those exact versions are pinned and how to fetch them behind a slow link.

## Repository layout

| Path | What it is |
|---|---|
| `runtime/` | The vcm 0.8.0 runtime, ejected from npm so this project owns it. `git log` on this
directory shows two commits: the pristine upstream build, then the same tree with the patches |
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

TBD
