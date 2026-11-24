# video-context

**Transcript-first video understanding for AI agents: read the words, then look only at the frames that matter.**

Most "AI watches video" tools sample 1 frame per second and push everything into the context window. At the documented ~258 tokens/frame (+ ~5 tokens/s timestamps, + 32 tokens/s audio) that is roughly **300 tokens per second of video — about 1.04M tokens for one hour**. The result is four predictable failures:

1. **Phase miss** — the key frame lasts 0.8s and the sampler skips it.
2. **Resolution collapse** — the whole frame is downscaled to 512–768px, so IDE line numbers and slide footnotes vanish.
3. **Timestamp hallucination** — the model reports 5:10 for something that happened at 3:20.
4. **Deixis blindness** — the speaker says "look here", and a vision-only model never heard it.

This project takes the opposite route: build a **timestamped transcript index first**, then retrieve **only the frames the question actually needs**.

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

Early. Implementation in progress.

## Hardware note

Developed and validated on a machine **without CUDA**:

- Intel Core Ultra X7 358H (16C/16T, AVX2 + AVX-VNNI, no AVX-512)
- Intel Arc B390 iGPU, Intel NPU, 31.5 GB unified memory

ASR and indexing run locally on CPU; visual reasoning runs on a cloud VLM and receives only the handful of triggered frames.

## Dependencies

- Node.js >= 22
- ffmpeg (system copy for validation scripts; the bundled MCP server also prefetches its own)
- A vision-capable LLM endpoint

## License

TBD
