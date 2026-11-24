# Decision log

Short ADRs for choices that are easy to get wrong later. Each records the rejected alternative and why.

## D1 — Transcript first, frames on demand

**Chosen.** Build a timestamped transcript index; fetch frames only when a question needs visual evidence.

**Rejected.** Uniform 1 fps sampling of the whole video.

**Why.** Cost and precision both fail at 1 fps: ~300 tokens per second of video, and a sampler has no way to know which 0.8-second moment mattered.

## D2 — Keep the upstream MCP server, patch exactly two lines

**Chosen.** Use `video-context-mcp` as the orchestration shell and confine all source changes to a two-entry whitelist:

| Patch | File | Change |
|---|---|---|
| P1 | `src/pipeline/ocr.ts` | `createWorker('eng', ...)` → language configurable, default `chi_sim+eng` |
| P2 | `src/pipeline/whisper.ts` | `args.push('-l','auto')` → explicit language, default `zh` |

**Rejected.** Forking the project.

**Why.** The tool contract (ingest / transcript / search / peek_frame / crop_region) is exactly what we need, and forking means re-merging forever. Verified from source that frame storage is already JPEG at `STORE_WIDTH = 1280`, so no frame-size patch is needed.

## D3 — Explicit language instead of `-l auto`

**Chosen.** Pass `zh` (configurable).

**Why.** whisper.cpp detects language from roughly the first 30 seconds. A video that opens with music, silence, or an English greeting locks the whole file into the wrong language, and the transcript degrades into romanized garbage or repetition loops.

## D4 — `ggml-small` (or q8_0), not q5_1, not large-v3-turbo

**Chosen.** Multilingual `ggml-small`.

**Rejected.**
- `ggml-base.en.bin` — the upstream default is **English-only**; this is the single biggest cause of bad Chinese output.
- `q5_1` — saves ~100 MB on a 31.5 GB machine while amplifying homophone errors.
- `large-v3-turbo` — turbo only trims the decoder to 4 layers; the encoder keeps all 32 large-v3 layers, and on CPU the encoder dominates. It is a fallback for accuracy, not a starting point.

## D5 — Embedding must be mean-pooling compatible

**Chosen.** `Xenova/multilingual-e5-small` — 384 dims, mean pooling, 512-token context.

**Rejected.**
| Model | Why not |
|---|---|
| `all-MiniLM-L6-v2` (upstream default) | English-centric; Chinese retrieval is effectively broken |
| `bge-small-zh-v1.5` | Trained with CLS pooling; the upstream pipeline hardcodes `pooling: 'mean'` |
| `paraphrase-multilingual-MiniLM-L12-v2` | `max_seq_length` is 128 tokens — silent truncation on long segments |

**Known cost.** E5 expects `query: ` / `passage: ` prefixes and the pipeline adds none, so retrieval degrades somewhat without an error. Tracked as an acceptance item rather than assumed away.

**Switching cost.** Vector dimensions are inferred from data at `createTable`, so changing models requires deleting the LanceDB index and rebuilding (`repair_embeddings` rebuilds from stored text without re-downloading the video).

## D6 — No regex gate, no deixis dictionary

**Chosen.** Let the agent decide when to call `peek_frame`; put the effort into tool descriptions.

**Rejected.** Matching "这里 / 这个图 / look at this" with regex to pre-tag segments.

**Why.** A language model already reads the transcript and identifies deixis better than a dictionary — and a dictionary misfires on phrases like "here I'd like to add one thing". The real precision problem is segment length, not missing tags, so the lever is finer ASR timestamps, not a tagger.
