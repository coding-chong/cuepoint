# Decision log

Short ADRs for choices that are easy to get wrong later. Each records the rejected alternative and why.

## D1 — Transcript first, frames on demand

**Chosen.** Build a timestamped transcript index; fetch frames only when a question needs visual evidence.

**Rejected.** Uniform 1 fps sampling of the whole video.

**Why.** Cost and precision both fail at 1 fps: ~300 tokens per second of video, and a sampler has no way to know which 0.8-second moment mattered.

## D2 — Keep the upstream MCP server, patch a four-line whitelist

**Chosen.** Use `video-context-mcp` as the orchestration shell and confine all source changes to this whitelist:

| Patch | File | Change |
|---|---|---|
| P1 | `pipeline/ocr.js` | `createWorker('eng', ...)` → language configurable, default `chi_sim+eng` |
| P2 | `pipeline/whisper.js:134` | `args.push('-l','auto')` → explicit language, default `zh` |
| P3 | `pipeline/whisper.js:132` | append `--prompt <glossary>` (capped at 224 tokens) |
| P4 | `pipeline/whisper.js:132` | append `--vad -vm <silero model>` |

**Rejected.** Forking the project.

**Why.** The tool contract (ingest / transcript / search / peek_frame / crop_region) is exactly what we need, and forking means re-merging forever. Verified from source that frame storage is already JPEG at `STORE_WIDTH = 1280`, so no frame-size patch is needed.

**Correction (2026-11-25).** This was originally "exactly two lines". Reading the real call site killed that:

```js
// pipeline/whisper.js:132
const args = ['-m', modelPath, '-f', wavPath, '-ovtt', '-of', outBase, '-pp', '-np'];
if (!isEnglishOnlyModel(modelPath)) args.push('-l', 'auto');
```

There is no `--prompt` and no `--vad`, and `config.js` exposes no pass-through variable for extra argv, so reaching those flags means editing the array itself. `whisper-cli` does support both (`cli.cpp:188`, `cli.cpp:202` in v1.7.6). Hence four lines, not two — still a patch, still not a fork.

**P3 caveat.** `--prompt` is capped at `n_text_ctx/2` (224 tokens for multilingual models) and is only injected at `seek == 0`, i.e. the first 30-second window. Do not expect it to fix terminology for the remaining 59 minutes of a one-hour video.

**P4 caveat.** `--vad` re-segments audio by voice activity and stitches results back with `t_offset`. Segment boundaries shift, and a two-word interjection ("look here") can be classified as non-speech and dropped — which is precisely the cue this project depends on. Measure timestamp drift before trusting it.

## D3 — Explicit language instead of `-l auto`

**Chosen.** Pass `zh` (configurable).

**Why.** whisper.cpp detects language from roughly the first 30 seconds. A video that opens with music, silence, or an English greeting locks the whole file into the wrong language, and the transcript degrades into romanized garbage or repetition loops.

## D4 — `ggml-small-q8_0` to start; turbo contested, decide by measurement

**Chosen.** Multilingual `ggml-small-q8_0` (252 MB) as the baseline.

**Rejected outright.**
- `ggml-base.en.bin` — the upstream default is **English-only**; this is the single biggest cause of bad Chinese output.
- `q5_1` — saves ~100 MB on a 31.5 GB machine while amplifying homophone errors.

**Contested: `large-v3-turbo-q5_0` (547 MB).**

| | Encoder | Decoder | Encoder FLOPs (small = 1) | Decoder per token (small = 1) |
|---|---|---|---|---|
| small | 12 × 768 | 12 × 768 | 1.0 | 1.0 |
| medium | 24 × 1024 | 24 × 1024 | ≈4.3 | ≈4.0 |
| large-v3-turbo | 32 × 1280 | **4** × 1280 | **≈5.9** | ≈0.93 |

The popular claim is that turbo's 4-layer decoder makes it cheap on CPU. It does not: a 30-second window pushes 1500 mel frames through the encoder while the decoder emits 50–100 tokens, so encoder matmuls outnumber decoder ones by an order of magnitude. Turbo's 32-layer, 1280-wide encoder is the most expensive part of it.

The counter-argument is that turbo's 128 mel bins (vs 80) and its larger training corpus may recover the cost through better English-term spelling in code-switched speech.

**Decision.** Do not pre-commit. Run both through the same anchor-word measurement (30 glossary terms such as `useEffect`, `pnpm`, `EACCES`, `manifest.js`, ≥80% recall required) and the same RTF budget (a one-hour video must transcribe in ≤20 minutes). If turbo's recall is not clearly higher, it is out.

**Unverified blocker.** whisper.cpp publishes no Windows x64 build after v1.7.6, and turbo shipped a month after that tag; whether v1.7.6's ggml graph accepts turbo's 128 mel bins is untested. If it does not, the turbo line is closed regardless of the numbers.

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

## D7 — Nothing is tuned until the native ASR path actually runs

**Chosen.** Treat `useNative` as a blocking gate, not an assumption.

**Why.** `pipeline/whisper.js:321`:

```js
const useNative = config.asrBackend === 'native' ||
  (config.asrBackend === 'auto' &&
   (Boolean(config.binaryOverrides.whisper) ||
    Boolean(config.whisperModel) ||
    (await nativeWhisperAvailable(config.whisperBin))));
if (!useNative) return transcribeTransformers(...);
```

On a machine with no `whisper-cli` on PATH, no `VCM_WHISPER_BIN` and no `VCM_WHISPER_MODEL`, all three conditions are false and every job silently takes the Transformers path with `Xenova/whisper-base.en` — an English-only model transcribing Chinese. Worse, P2 lives inside `runWhisperCli()`, which is then never called: the patch is dead code.

**Consequence.** Model size, quantization and VAD are all downstream of this. Confirm `doctor`'s `fallbacks.asr.model` is no longer `Xenova/whisper-base.en` before evaluating anything else.

## D8 — The ffmpeg version pin only governs `doctor`

**Chosen.** Stop hunting exact ffmpeg versions; 8.1.2 happens to be installed, and that is enough.

**Why.** Two different code paths, verified by calling the runtime directly:

| Path | Function | Version check |
|---|---|---|
| `doctor` / `setup` | `doctorTool()` | pinned `version 8\.1\.2` |
| actual ingest | `ensureTool()` → `resolveExternal()` | `versionPattern: ''` — none |

Pointing `VCM_FFMPEG_BIN` at a 2026 git-master build returns `RUNTIME ACCEPTED` with the path unchanged. So the pin is a reporting bug, not a runtime contract. (Getting 8.1.2 in the first place was still worth it: a green `doctor` is the cheapest sanity check available.)

## D9 — whisper.cpp v1.7.6 is the newest usable Windows binary

**Chosen.** Pin `whisper-bin-x64.zip` from the v1.7.6 release.

**Why.** v1.9.6 publishes zero release assets. v1.7.6 is the last tag with a Windows x64 build, and its `cli.cpp` already has `--prompt` (:188) and `--vad` (:202), which is everything this project needs. Note the VAD model is not in `ggerganov/whisper.cpp` — it lives in `ggml-org/whisper-vad` (`ggml-silero-v5.1.2.bin`, 0.8 MB).

Building from source to get Vulkan on the Arc B390 is a separate project, not a build flag to flip.

## D10 — Name is contested; do not publish to npm yet

**Chosen.** Keep the working name `cuepoint` locally while the collision is unresolved.

**Why.** `caomaocao/cuepoint` (GitHub, 4★) describes itself as "Turn any video into a self-contained, replayable slide deck or notes — a portable agent skill. Every frame & quote deep-links back to the most relevant moment in the source", tagged `agent-skill asr ffmpeg transcription video-to-slides yt-dlp`. Same problem, same stack. `stuchain/CuePoint` (DJ library cleanup, 18★) is a secondary collision.

Availability as of 2026-11-25: npm `cuepoint` free, `cueframe` **taken**, `peekframe` free, `skimframe` free.

The GitHub repo `coding-chong/cuepoint` is already public. If the name changes, the remote changes with it — so decide before either earns links.
