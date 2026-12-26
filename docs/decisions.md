# Decision log

Short ADRs for choices that are easy to get wrong later. Each records the rejected alternative and why.

## D1 — Transcript first, frames on demand

**Chosen.** Build a timestamped transcript index; fetch frames only when a question needs visual evidence.

**Rejected.** Uniform 1 fps sampling of the whole video.

**Why.** Cost and precision both fail at 1 fps: ~300 tokens per second of video, and a sampler has no way to know which 0.8-second moment mattered.

## D2 — Keep the upstream MCP server, patch a four-line whitelist

> **SUPERSEDED by D16 (2026-11-26).** The whitelist below assumed whisper-cli was the ASR engine. It is not — the engine is FunASR Paraformer, and all four patches were written against a `whisper.js` that no longer gets called. D16 replaces this with interface convergence: `transcribe()` keeps its return shape and the engine stays confined to one file. The table is kept only to explain what was tried.

**Chosen (superseded).** Use `video-context-mcp` as the orchestration shell and confine all source changes to this whitelist:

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

**P3 caveat.** `--prompt` is capped at `n_text_ctx/2` (224 tokens for multilingual models). On v1.7.6 it is injected only at `seek == 0` — the first 30-second window — so it fixes terminology for 0.8% of a one-hour video. Adding `--carry-initial-prompt` (present from v1.8.1, `cli.cpp:200` in v1.9.0) is what makes P3 worth doing at all; see D9.

**P4 caveat.** `--vad` re-segments audio by voice activity and stitches results back with `t_offset`. Segment boundaries shift, and a two-word interjection ("look here") can be classified as non-speech and dropped — which is precisely the cue this project depends on. Measure timestamp drift before trusting it.

## D3 — Explicit language instead of `-l auto`

> **SUPERSEDED by D13 (2026-11-26).** `-l` is a whisper-cli flag; the engine is Paraformer, which has no language setting and no auto-detection failure mode. Kept because the reasoning applies to any engine that *does* detect language. See D20 §2.

**Chosen (superseded).** Pass `zh` (configurable).

**Why.** whisper.cpp detects language from roughly the first 30 seconds. A video that opens with music, silence, or an English greeting locks the whole file into the wrong language, and the transcript degrades into romanized garbage or repetition loops.

## D4 — `ggml-small-q8_0` to start; turbo contested, decide by measurement

> **PARTIALLY SUPERSEDED by D13 (2026-11-26).** The engine is FunASR Paraformer, so the whisper model choice no longer governs the pipeline. What still stands is the measurement discipline and the fact that **the retraction below is the most instructive thing in this log**. See D20 §1-2 for why whisper-flavoured reasoning does not transfer to a non-Whisper engine.

**Chosen (was).** Multilingual `ggml-small-q8_0` (252 MB) as the baseline.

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

**Decision — turbo is out; medium vs small is still open.** See `docs/asr-benchmark.md`.

The first measurement of this used TTS audio and produced a wrong answer: all three sizes "failed" on the same terms (`EACCES`→`Xs`, `Nginx`→`links`), which was read as an architectural limit. It was not — **the TTS never pronounced those words.** SAPI's G2P renders `EACCES` as "Exes" and `Nginx` as "Links"; the audio contained the mangled form and Whisper transcribed it faithfully. An English voice fails the same way (`Zira`: `EACCES`→"X's"). Technical-identifier benchmarks require real human speech.

Re-measured on real human audio (Bilibili 「编程八点档」 episode on NameError, 160.8 s):

| | small-q8_0 | medium-q5_0 |
|---|---|---|
| wall | 14.6 s | 53.8 s |
| anchors, normalized | 2/5 | **4/5** |
| `Python` | `拍摄` ✗ | ✓ |
| `变量` | `辨量` ✗ | ✓ |
| `NameError` | `name arrow` ✗ | `Name Error` ✓ after normalization |

**Capacity does matter** — the synthetic run hid it. Scoring must strip whitespace: medium writes `Name Error` with every letter correct, and a search that misses that is a broken search, so the retrieval layer needs the same normalization.

Turbo is still out on cost: encoder measured 8.73× small for one more anchor. (An earlier revision of this entry said 5.9× and blamed mel bins; the ratio is actually 7.41 and mel bins cannot affect frame count — `mel.n_len` depends only on `HOP_LENGTH`. The remaining 1.18× is unexplained.)

**Blocker that turned out not to exist.** An earlier draft claimed v1.7.6 predated turbo and might not load its 128 mel bins. Wrong on the date: v1.7.6 is 2025-06-25, turbo support merged in v1.7.1 on 2024-10-07, and x64 binaries ship well past v1.7.6 (see D9). Compatibility is not the constraint; CPU throughput is.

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

## D9 — whisper.cpp v1.9.x, not v1.7.6

> **SUPERSEDED by D13 (2026-11-26).** whisper.cpp is no longer the engine, so the binary pin and the `--carry-initial-prompt` argument are both moot. Kept as the record of how the pin was established and of the release-asset pattern (`bXXXX` tags carry assets when `vX.Y.Z` does not), which still governs the whisper baseline used for comparisons.

**Chosen (superseded).** `whisper-bin-x64.zip` from the newest tag that ships one — v1.9.2 (2026-08-04) or the `b5907` build tag (2026-11-20).

**Correction (2026-11-25, second pass).** This ADR first said "v1.7.6 is the last tag with a Windows x64 build". That is wrong, and the error came from checking only `releases/latest` plus a three-item page.

Scanning 15 tags:

| tag | published | `whisper-bin-x64.zip` |
|---|---|---|
| v1.9.6 | 2026-11-23 | ✗ zero assets |
| b5907 | 2026-11-20 | ✓ |
| v1.9.5 | 2026-10-06 | ✗ |
| b5454 | 2026-10-06 | ✓ |
| v1.9.2 | 2026-08-04 | ✓ |
| v1.9.0 | 2026-06-17 | ✓ |
| v1.8.5 | 2026-05-29 | ✓ |
| v1.7.6 | 2025-06-25 | ✓ |

The pattern: the versioned `v1.9.x` tags sometimes carry nothing, but the `bXXXX` build tags from the same day do. Only the very newest release is genuinely empty.

**Why it matters, not just a date fix.** v1.7.6's `cli.cpp` has `--prompt` but not `--carry-initial-prompt`, so the glossary only reaches the first 30-second window. v1.9.0 line 200 has:

```cpp
else if (arg == "--carry-initial-prompt") { params.carry_initial_prompt = ... }
```

With that flag the prompt persists across windows, which is what P3 needs to stay useful for the remaining 59 minutes of a one-hour video. Staying on v1.7.6 silently caps P3's value at 0.8% of the runtime.

**Also worth recording.** v1.7.6 is a 2025-06-25 release, not 2024-11 as first assumed. large-v3-turbo support merged in v1.7.1 (2024-10-07), so mel-bin compatibility was never actually in question — the "unverified blocker" in D4 was a phantom created by the wrong date.

**VAD model** is not in `ggerganov/whisper.cpp`; it lives in `ggml-org/whisper-vad` (`ggml-silero-v5.1.2.bin`, 0.8 MB).

Building from source to get Vulkan on the Arc B390 remains a separate project, not a build flag to flip.

## D10 — Name is contested; do not publish to npm yet

**Chosen.** Keep the working name `cuepoint` locally while the collision is unresolved.

**Why.** `caomaocao/cuepoint` (GitHub, 4★) describes itself as "Turn any video into a self-contained, replayable slide deck or notes — a portable agent skill. Every frame & quote deep-links back to the most relevant moment in the source", tagged `agent-skill asr ffmpeg transcription video-to-slides yt-dlp`. Same problem, same stack. `stuchain/CuePoint` (DJ library cleanup, 18★) is a secondary collision.

Availability as of 2026-11-25: npm `cuepoint` free, `cueframe` **taken**, `peekframe` free, `skimframe` free.

The GitHub repo `coding-chong/cuepoint` is the project's home (public visibility is set on GitHub when releasing). If the name changes, the remote changes with it — so decide before either earns links.
## D11 — SenseVoice as challenger, and its timestamp weakness

**Chosen.** Benchmark `ggml-small-q8_0` against SenseVoiceSmall before committing to Whisper.

**Why it came up.** Reported figures: Whisper CER on Mandarin sits near 20%, SenseVoiceSmall near 8%, and SenseVoiceSmall runs 17–20× realtime on plain CPU — meaning a one-hour video in about 3 minutes instead of 15–20. For a transcript-first design, the transcript *is* the retrieval index, so a 2.5× error reduction compounds through every later lookup.

**The cost, and it is specific to this project.** SenseVoiceSmall is encoder + CTC: the model emits no per-token timestamps. Subtitle timings come from a preceding `fsmn-vad` segmentation pass, so timestamp granularity equals VAD segment granularity. Fifteen seconds of continuous fast speech with no pause becomes one 15-second cue, and `peek_frame` loses its aim. Whisper's remaining moat is exactly this — segment-internal timing.

**Decision — back to "challenger", no longer "the only remaining option".** The promotion came from the synthetic-audio run that has since been retracted (D4). On real human audio, medium scores 4/5 normalized against small's 2/5, so Whisper capacity is doing real work and the family switch is no longer forced by the data.

What still decides it is the timestamps. `peek_frame` needs cue-level aim; if `fsmn-vad` produces 15-second blocks for continuous speech, a transcript-first design degrades to "the answer is somewhere in this minute". Measure segment-length distribution on the same real clip before committing.

**Cheapest next test.** SenseVoice on the same three Bilibili episodes, same 5 anchors, same normalization. If it scores 4–5/5 while medium stays at 4/5, the only remaining argument for it is speed (~20× realtime vs medium's 3×), which is a much weaker reason to accept worse timestamps.

Integration cost is real: vcm spawns `whisper-cli` with a fixed argv and reads a VTT file, so a different engine means either a wrapper that mimics that contract or editing `whisper.js` — the latter is outside the P1–P4 whitelist and needs a re-review.

**Verified 2026-11-26.** The prebuilt does exist. `modelscope/FunASR` publishes a `runtime-llamacpp-*` release line; `runtime-llamacpp-v0.2.6` ships `funasr-llamacpp-windows-x64.zip` (5.0 MB), `-avx2.zip` (5.2 MB) and `-vulkan.zip` (15.5 MB), plus CUDA variants. Extracted, it contains `llama-funasr-{cli,paraformer,sensevoice,vad,encoder,embd}.exe`. The earlier scan missed it because it paged only the first 30 of 90 releases. **The Vulkan build is notable: whisper.cpp ships no Windows Vulkan prebuilt, so this is the only path to using the Arc B390 iGPU at all.**

## D12 — Normalize text before matching, everywhere

**Chosen.** Strip whitespace and lowercase on both sides of every anchor comparison, and apply the same normalization in the retrieval layer.

**Why.** Medium transcribes `NameError` as `Name Error` — two words, one space. Every letter is right. Exact substring matching scores that as a miss and reports 3/5 where the true score is 4/5. The measurement error was mine, but the underlying issue is real: a user searching `NameError` against that transcript gets nothing.

**Consequence.** The T4 retrieval acceptance test cannot be "does the query string appear"; it has to be "does the query match after normalization". Any later BM25 or embedding layer needs the same treatment, and the normalization must be applied when *indexing*, not only when querying, or the two sides will not line up.

## D13 — Switch the ASR engine to FunASR; **Paraformer**, not SenseVoice

> **Revised 2026-11-26.** This ADR first chose SenseVoice on the strength of one episode. A second,
> code-heavy sample reversed the choice. The original reasoning is kept below because the reason it
> was wrong is instructive.

**Chosen.** FunASR `llama-funasr-paraformer` with `paraformer-q8.gguf` + `fsmn-vad.gguf`, from
`modelscope/FunASR` release `runtime-llamacpp-v0.2.6` (Windows x64 AVX2). No Python at runtime.

**Why Paraformer over SenseVoice — consistency, not accuracy.**

On a TypeScript course (Bilibili `av371304916`, episodes p04/p05/p11), `TypeScript` is spoken 15 times:

| engine | variants | correct |
|---|---|---|
| SenseVoice | `tscript`(8) `typepescript`(4) `typescript`(2) `tpescript`(1) | **2/15** |
| **Paraformer** | `typescript`(14) `hellotypescript`(1) | **15/15** |

(`hellotypescript` is "hello typescript" run together — not a misspelling.)

SenseVoice spells the same word four ways. A search for `typescript` finds 2 of 15 mentions; a search
for any one misspelling finds at most 8. Paraformer needs one search. In episode p05 the gap is total:
SenseVoice never once produces `typescript`, Paraformer produces it both times it is said. On a transcript-first design the
index quality is the product, so variance is a correctness bug.

Speed is a tie (p04 7.6s vs 7.4s, p05 18.8s vs 18.0s, p11 13.7s vs 13.3s — both ~27x realtime).

An earlier revision claimed Paraformer covered 7/10 expected TypeScript terms against SenseVoice's
6/10. **That test was invalid**: `enum`, `interface` and `boolean` appear in neither engine's output
because the episodes never discuss them. Chinese-word recall on this corpus is identical at 6/7 for
both. The only measured difference that holds is `TypeScript` consistency.

**Why the first choice was wrong.** The NameError episode only exercised four common English terms and
four Chinese words. SenseVoice won that sample on Chinese spelling (`字符串`, `报错`) — errors a
correction table fixes cheaply (D14). It lost on English identifiers — errors no correction table can
fix without enumerating every library name in existence. **Identifiers are the unrepairable class, so
they decide the choice.**

**A shared failure, not a differentiator.** `JS` comes out as `gs` **identically** in both engines
(25 `gs` forms, 3 `js` forms each). The speaker says it with a hard G. Fix with a `gs`->`js` entry —
allowed under D14 since `gs` is not a Chinese word.

**What this costs.** R8's whitelist is dead as written: P1-P4 all edit `whisper.js`, which assumes
whisper-cli is the engine. See D16 for how that is resolved.

**What it does not fix.** Neither FunASR model has its own timestamps — `--srt` without `--vad` emits
one cue for the whole file, measured for both. Cue granularity stays bound to `fsmn-vad`; see D15 for
why that is acceptable.

### Original reasoning (kept for the record, no longer operative)

**Former choice.** FunASR `llama-funasr-sensevoice` with `sensevoice-small-q8.gguf` + `fsmn-vad.gguf`, from `modelscope/FunASR` release `runtime-llamacpp-v0.2.6` (Windows x64 AVX2).

**Why.** Measured on real human speech (`docs/asr-engine-comparison.md`), 160.8 s of a Chinese tutorial that names `NameError` explicitly:

| engine | anchors | wall | realtime |
|---|---|---|---|
| whisper small-q8 | 2/7 | 14.6 s | 11x |
| whisper medium-q5_0 | 5/7 | 53.8 s | 3x |
| **sensevoice-small-q8** | **7/7** | **4.7 s** | **34x** |
| **paraformer-q8** | **7/7** | **4.3 s** | **37x** |

Both FunASR models fix the two Chinese-word errors (`字符串`, `报错`) that **neither** Whisper size recovers, at 11x medium's speed. Whisper small is not viable for Chinese at all — it reads `Python` as `拍摄`, which no downstream cleverness repairs.

**Paraformer detail.** It is the only engine that emits `nameerror` as a single token, so it matches the canonical form without normalization. A real, if small, advantage over SenseVoice.

**What this costs.** R8's whitelist is dead as written: P1-P4 all edit `whisper.js`, which assumes whisper-cli is the engine. Options are a shim binary named `whisper-cli.exe`, a real patch to `whisper.js` (needs re-review), or running both engines and aligning. This needs a decision before implementation, not during.

**What it does not fix.** Neither FunASR model has its own timestamps — `--srt` without `--vad` emits one cue for the whole file, measured for both. Cue granularity stays bound to `fsmn-vad`, and `--vad-maxseg` trades longer cues for mid-word cuts.

## D14 — Chinese-text correction: only for non-words

**Chosen.** A static correction table is allowed only for renderings that are not legal Chinese words.

| Allowed | Forbidden |
|---|---|
| `字符穿` / `字服穿` -> `字符串` | `处` -> `True` |
| `抱错` / `暴错` -> `报错` | `因` -> `in` |
| `辨量` -> `变量` | `一夫` -> `if` |
| `gs代码` / `gs文件` -> `js代码` / `js文件` | `数` -> `number` |

**Why.** `处理`, `到处`, `用处` are high-frequency Chinese words. A rule that rewrites `处` to `True` corrupts every transcript that mentions 处理, and breaks Chinese search at the same time. `字符穿` and `辨量` are not words in any variety of Chinese, so the false-positive rate is near zero.

**Consequence for cross-language homophones.** `name arrow` -> `NameError` cannot be solved by hand-enumeration — there are thousands of library and exception names. The better lever is context: the video title, the description, and the first keyframe with visible text already contain `Python`, `NameError`, `True`. Extracting 3-8 such terms per video beats any static table.

## D15 — Do not chase timestamp precision; align to scene changes

**Chosen.** Accept VAD-segment granularity (P50 2.8 s, max 8-15 s). Do not re-segment audio to shrink cues. When a search hits character `k` in a segment, interpolate `t_est` by character ratio, then snap to the nearest **stable scene-change frame**.

**Why — two verified studies.**

**Lee & Levin (2024)**, *Journal of Experimental Psychology: General* 153(6), 1449-1463, "Evidence for an event-integration window". Experiment 1 used narrated **screen-capture instructional videos** — exactly this project's content — and displaced the audio by 0, 1, 3 and 7 seconds. Findings: 1 s offsets produced no measurable effect and were undetectable; 3 s produced none of the measured effects and were "barely detectable"; only 7 s reliably increased segmentation uncertainty and perceived workload. **Humans tolerate up to ~3 s of audio-visual misalignment without noticing.**

**Han, Xie & Zisserman (2022)**, CVPR, "Temporal Alignment Networks for Long-term Video" (arXiv:2204.02968). Their HTM-Align annotation set — 80 instructional videos, 49K sentences manually checked, 13K manually aligned — found only ~30% of narrated sentences are visually grounded at all, and only ~15% are both alignable *and* correctly aligned to their ASR timestamps. The paper names three noise sources: unrelated chatter, alignment offset, and narration order differing from action order.

**Consequence.** Pushing speech timestamps from +/-1.5 s (interpolation) to +/-0.1 s (word-level) buys nothing, because the audio *itself* leads or lags the screen by more than that. What determines whether a fetched frame shows the right thing is scene-change stability, not speech-boundary accuracy. This also retires the argument for switching engines on timestamp grounds — and the argument against Paraformer on the same grounds.

**Caveat.** Neither study measured Chinese programming videos. The direction is well supported; the exact magnitude is not. Measure `dt = t_screen_stable - t_speech` on 15 sampled moments in the local Bilibili series before quoting a number anywhere.

## D16 — Retire the patch whitelist; own the ASR boundary

**Chosen.** Replace `whisper.js`'s ASR implementation directly (option B) rather than shimming a fake `whisper-cli.exe` (A) or running two engines in parallel (C).

**Why A (shim) is wrong.** A binary named `whisper-cli.exe` that silently discards `-m ggml-*.bin`, ignores `-l zh`, and forges a VTT is a lie in the filesystem. When `doctor` complains or a model path breaks, whoever debugs it sees "whisper" on the name and FunASR in the process — the worst kind of diagnostic. And the whitelist is not worth protecting: D2 already knows `ingest.js:544-558` (full-frame Tesseract) and `manifest.js` (the 8.1.2 pin) both need edits. Once the project owns its own name and its own repo, "minimal patching of upstream" is ceremony, not discipline.

**Why C (two engines) is wrong.** The measurements already rule it out: both FunASR engines score 7/7 in 4.3-4.7 s, while Whisper small scores 2/7 in 14.6 s and medium 5/7 in 53.8 s. Using the slower, less accurate engine to provide timestamps for the faster, more accurate one is negative-value complexity.

**Why B is right.** Replacing `runWhisperCli` with `runFunAsr` is less code than a parameter-translating impostor, and it lets `--vad-maxseg` and model choice become first-class config instead of smuggled flags. `doctor` can then check the real binary and `fsmn-vad.gguf` instead of validating a decoy.

**The discipline that replaces the whitelist.** Keep every change inside one interface: `transcribe()` keeps its return shape (`segments[{start,end,text}]`), only its internals and `manifest.js`'s tool definitions change. Swapping SenseVoice for Paraformer or Fun-ASR-Nano later then stays confined to one file and cannot leak into ingest or retrieval.

## D17 — Adapter contract for replacing whisper-cli with FunASR

> **Rewritten 2026-11-26 after reading the vcm source.** The first version of this ADR was copied from an
> external review without verification and contained two errors: it described the timeout as an
> inactivity watchdog (it is a fixed 4-hour wall clock) and said FunASR writes SRT to stdout (vcm reads
> a **file**, and the adapter must produce that file). Both are corrected below against the real code.

### The interface vcm actually requires

```js
// pipeline/whisper.js:320, the only caller
export async function transcribeToVtt(mediaPath, workDir, config, onProgress, durationS) {
    const useNative = config.asrBackend === 'native' ||
        (config.asrBackend === 'auto' &&
            (Boolean(config.binaryOverrides.whisper) ||
                Boolean(config.whisperModel) ||
                (await nativeWhisperAvailable(config.whisperBin))));
    if (!useNative)
        return transcribeTransformers(mediaPath, config, onProgress, durationS);
    const modelPath = await ensureWhisperModel(config, onProgress);
    const wavPath = join(workDir, 'audio16k.wav');
    await toWav16k(mediaPath, wavPath, config);
    const outBase = join(workDir, 'whisper-out');
    await runWhisperCli(modelPath, wavPath, outBase, config, onProgress);
    try { return readFileSync(`${outBase}.vtt`, 'utf-8'); }
    catch { throw new VcmError('ASR_FAILED', 'whisper-cli finished but produced no VTT output.'); }
}
```

**So the contract is: write `<outBase>.vtt`.** stdout is irrelevant to correctness — it is only scanned
for progress. An adapter that prints beautiful SRT to stdout and writes no file fails outright.

### 1. Silent total data loss if SRT is passed through

`pipeline/vtt.js:6` requires a **period** before milliseconds:

```js
const TIMING_RE = /^(\d{1,2}:)?(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(\d{1,2}:)?(\d{2}):(\d{2})\.(\d{3})/;
```

Measured, not assumed — feeding two well-formed SRT cues to `parseVtt`:

```
SRT fed directly   -> parseVtt returns []   (0 cues, no exception thrown)
SRT with , -> .    -> parseVtt returns 2 cues
```

A comma fails the regex, the line is skipped, and the function returns an **empty array without
throwing**. Ingest completes, the database fills with zero segments, and `get_transcript` returns
nothing — with no error anywhere. This is the single most dangerous failure in the whole adapter.
**The adapter must write VTT (`WEBVTT` header + periods), never SRT.**

### 2. `useNative` does not require the adapter to exist

`Boolean(config.binaryOverrides.whisper)` is true as soon as `VCM_WHISPER_BIN` is set. So setting that
variable makes `useNative === true` **before any code is written**, and `runWhisperCli` then spawns the
FunASR binary with whisper's argv and crashes loudly.

**This settles the ordering question.** The sequencing gate is real but needs no shim: set
`VCM_WHISPER_BIN` to the FunASR binary, run `doctor`, and confirm `fallbacks.asr.model` is no longer
`Xenova/whisper-base.en` — that proves the native path is selected. The crash on `ingest_video` is the
adapter work, not a validation failure. There is no chicken-and-egg.

### 3. Do not forward whisper's argv

`llama-funasr-paraformer` accepts only `-m -a --vad --vad-maxseg --srt --ids`. The current call site
passes `-ovtt -of -pp -np -l auto`; every one of those is invalid for it.

### 4. Progress: keep the regex, add nothing

`parseWhisperProgress` matches `/progress\s*=\s*(\d+)%/` on **stdout and stderr** and tolerates zero
matches. FunASR prints no percentages, so progress simply stays at its last value. **Safe as-is — no
adapter work needed.** (An earlier draft claimed the timeout would fire because no progress arrives;
that was wrong. See next point.)

### 5. The timeout is a fixed 4-hour wall clock

```js
const WHISPER_TIMEOUT_MS = 4 * 60 * 60_000;
```

Not an inactivity watchdog. It kills at 4 h regardless of output. At Paraformer's measured ~27x
realtime, a 3-hour video finishes in ~7 minutes and a 4-hour limit is unreachable in practice. **No
change required.**

### 6. Buffer the output file, not stdout

Since output is a file read with `readFileSync(url, 'utf-8')`, the 64 KB pipe-boundary truncation risk
is gone. What remains is that the adapter must **flush and close** the file before exiting, or
`readFileSync` throws `ASR_FAILED`.

### 7. Paths and formats still need care

- Force the work directory to ASCII. A Chinese path can `fopen` as the ANSI code page in a C++ binary and yield ENOENT.
- `toWav16k` already runs ffmpeg before the binary is called, so the 16 kHz mono contract is satisfied upstream — do not duplicate it, and do not break it.
- Split blocks on `/\r?\n\r?\n/` if parsing anything yourself; Windows emits CRLF.

### 8. Serialize ASR jobs

Whisper and FunASR both saturate SIMD. One job at a time in the ingest queue.

### Verified against source, not assumed

| claim | source | status |
|---|---|---|
| output is a file `<outBase>.vtt` | `whisper.js:334` | verified |
| VTT regex needs a period | `vtt.js:6` | verified |
| SRT fails silently to `[]` | executed test | verified |
| `useNative` true from one env var | `whisper.js:321-325` | verified |
| timeout is fixed 4 h | `whisper.js:25` | verified |
| progress tolerates no matches | `whisper.js:36-39`, `:142-151` | verified |
| frame sampling is scene-change, not 1 fps | `frames.js:123-141` | verified |

## D18 — Tag low-confidence segments; there is no confidence API

**Fact.** `llama-funasr-paraformer` exposes no token or segment confidence. Its output path is argmax over logits; `--ids` prints vocabulary integer IDs, not probabilities or CIF alphas. Without editing the C++ there is no signal to read.

**Chosen.** Two zero-cost heuristics applied during ingest, tagging segments rather than dropping them:

| tag | trigger |
|---|---|
| `suspectAscii` | a run of `[a-zA-Z]{2,}` that is absent from a ~30-50k word list (common English + language keywords + common library names) **and** breaks normal camel/snake splitting |
| `lowCharRate` | segment longer than 2 s with fewer than 1.8 effective characters per second, against a 3.0-6.0 normal range for Chinese technical speech |

`lowCharRate` exists specifically to catch Paraformer's CIF failure mode, where a word is dropped rather than misspelled.

**How retrieval uses the tags.** Matching stays exact (normalized) everywhere; only tagged segments get a fuzzy fallback — for identifiers of length >= 5, allow edit distance <= 2 or substring containment, so `ellotypescript` still matches `typescript`. Frame selection also grabs one extra stable frame around tagged segments, since that is where the on-screen text is most likely to disambiguate what was said.

**Why tag rather than repair.** A wrong automatic rewrite cannot be detected downstream; a tag can. The agent seeing `suspectAscii` knows to prefer the frame over the transcript.

## D19 — The frame budget was misread; scene detection already exists

**Correction.** D2 and several plan revisions described vcm as "1 fps uniform sampling with 500 frames of
Tesseract". Reading `pipeline/frames.js:123-141` shows that is wrong on both counts.

```js
const first = await extractPass(videoPath, stagingDir, `${scale},showinfo`, 'zero', 1, config);
let scene = await extractPass(videoPath, stagingDir,
    `select='gt(scene,${config.sceneThreshold})',${scale},showinfo`, 'scene', config.maxFrames * 3, config);
if (scene.length === 0) {   // static video: fixed slide, screen recording with no cuts
    const interval = durationS > 0 ? Math.max(1, Math.min(60, Math.floor(durationS / 2))) : 60;
    scene = await extractPass(videoPath, stagingDir, `fps=1/${interval},${scale},showinfo`, 'iv', ...);
}
```

**Frames are ffmpeg scene-change detections**, deduplicated by a minimum gap. The `fps=1/N` branch is a
**fallback for static video only**, and `N` grows with duration, so a 1-hour static video yields ~120
frames, not 3600.

Defaults (`config.js:63-66`): `VCM_SCENE_THRESHOLD=0.3`, `VCM_MIN_FRAME_GAP_S=10`, `VCM_MAX_FRAMES=500`,
`VCM_MAX_VIDEO_HEIGHT=720`. The `500` is a **cap on scene changes**, not a sample count.

**Consequence — this changes the priority order.** An earlier plan put "change OCR from every frame to
scene-change frames only" as task #3. **That task is void: the code already does it.** The real problem
is that `ingest.js:544-558` runs Tesseract on every kept frame, and every kept frame is already a scene
change. The cost is the OCR pass, not the sampling.

**What is actually missing.** `peek_frame` uses `nearestFrame`, which is `ORDER BY ABS(ts_ms - ?) LIMIT 1`
(`tools/shared.js:38-46`) — **the nearest scene-change frame, with no tolerance guard on the query
itself**. It does emit a warning past `NEAR_TOLERANCE_MS`, but it still returns the far frame. So in a
static stretch where nothing on screen changes for 60 s, `peek_frame(t)` returns a frame up to 60 s away,
and it will be the *right* picture only because nothing changed — which is fine, but it means "landed a
correct timestamp" in T8 must be judged against the **frame** content, not the timestamp distance.

**Revised task list for the frame layer.**

1. Patch `ocr.js` language `eng` -> `chi_sim+eng` (unchanged, and still needed — this is orthogonal to the engine swap).
2. Decide whether the OCR pass is needed at all, or whether `classifyFrame` + on-demand OCR at `peek_frame` time is enough. Measure before deciding.
3. Nothing else. Scene detection, the minimum-gap cap, the ≤1280 JPEG storage, and the opening-frame pass are all already correct.

## D20 — Self-audit findings that the ADR log itself had to absorb

Four cross-cutting errors found while auditing the plan, each of which would have produced a specific
wrong code change. Recorded together because they share one cause: **describing vcm from memory instead
of from its source.**

### 1. The whisper.cpp pin is dead, and stale references outlive their ADR

D3 says "pass `zh`, not `-l auto`". D9 says "use v1.9.x for `--carry-initial-prompt`". **Both are moot:**
`-l` and `--prompt` were whisper-cli flags, and the engine is now Paraformer, which accepts neither.

D3 and D9 are marked superseded rather than deleted, because the reasoning about *why* explicit language
matters still applies to any engine that has a language setting. But nothing in the code should implement
them. This is the general hazard: **an ADR that stops being operative looks identical to one that is.**

### 2. Paraformer's English is not whisper's English

D3, D4 and D9 all reason about Whisper's language detection and English-term spelling. Measured, that
entire line of reasoning does not transfer:

| spoken | whisper small-q8 | Paraformer q8 |
|---|---|---|
| `TypeScript` | (not tested) | `typescript` 15/15 |
| `Python` | `拍摄` | `Python` |
| `NameError` | `name arrow` | `nameerror` |
| `字符串` | `字服穿` | `字符串` |

Paraformer emits identifiers as single lowercase tokens and has no language-detection failure mode at
all — it is not a Whisper-family model. Every ADR written before 2026-11-26 assumes whisper semantics in
its *mechanism*, even where the *conclusion* happens to survive.

### 3. `--help` cannot be used as the probe

`nativeWhisperAvailable` (`whisper.js:171-180`) decides native availability by running `binary --help` and
treating a non-throwing exit as "usable":

```js
probe = execFileAsync(binary, ['--help'], { timeout: 10_000, windowsHide: true })
    .then(() => true).catch(() => false);
```

**A `--help` probe answers "is this binary installed", never "does it accept this argv".** It cannot detect
an engine swap. That is why the argv mismatch only surfaces later, as a non-zero exit in
`child.on('close')` with the message "whisper-cli exited with code N" — pointing at the binary, not at
the flag.

Consequence: any adapter that only satisfies `--help` will pass the gate and then fail on every job. The
adapter must validate its own argv **before** spawning, and must produce the output file the caller
reads (`whisper.js:334`), or `close` resolves cleanly and `readFileSync` throws `ASR_FAILED` — a failure
that looks like a missing output rather than a wrong invocation.

### 4. `ensureWhisperModel` is now wrong in a way that fails silently

`whisper.js:51-57` returns `config.whisperModel` if the file exists, with **no validation that it is a
Whisper model at all**:

```js
if (config.whisperModel) {
    if (!existsSync(config.whisperModel)) throw new VcmError('ASR_FAILED', `...missing file...`);
    return config.whisperModel;
}
```

Pointing `VCM_WHISPER_MODEL` at `paraformer-q8.gguf` passes this check. The failure then arrives from
Paraformer as an unreadable-format error, or — worse — does not arrive, and the job proceeds with nothing.
Beyond that, when `VCM_WHISPER_MODEL` is unset it falls back to downloading `DEFAULT_MODEL`,
**`ggml-base.en.bin`** (English-only). So the adapter must also refuse to run when the configured model
is a `.gguf`, and must not inherit the auto-download path.

### What this changes for the code

1. Byte-compare the model path's extension; reject anything that is not the engine's own format, with a message naming the variable.
2. Validate argv against a compiled-in whitelist before `spawn`, and fail with `BINARY_MISSING`/`ASR_FAILED` that names the *flag*, not the binary.
3. Never rely on `--help` for anything beyond installation detection.
4. Cross out D3, D9 and the whisper half of D4 as operative guidance; keep them as history.

## D21 — FTS5 cannot find Chinese: the retrieval layer is broken today

**Fact, measured.** Both FTS tables are created with `tokenize='porter unicode61'` (`db.js:76-80`, `:102-106`).
`unicode61` treats a run of CJK characters as **one token**, so a transcript containing
`出现nameerror的第一种情况可能是字符串变量` indexes as a single token. Nothing shorter matches.

Executed against a real `fts5` table with the project's exact tokenizer:

```
query '出现nameerror的第一种情况可能是字符串变量'  -> 1 hit   (whole run)
query '出现*'                                     -> 1 hit   (prefix)
query '字符串'                                    -> 0 hits
query '变量'                                      -> 0 hits
query 'nameerror'                                 -> 0 hits
query 'webpack'                                   -> 1 hit   (ASCII splits correctly)
```

**So:** English identifiers are searchable, Chinese is not. `search-videos` runs two FTS lists (speech and
screen) plus an optional semantic list fused by RRF. Two of the three are dead for the primary use case,
and T4 ("a Chinese question finds the right segment") would fail on the FTS half regardless of embedding
quality.

**`trigram` is the fix and it is a one-word change.** Same test with `tokenize='trigram'`:

```
query 'nameerror'      -> 1 hit
query '字符串'          -> 1 hit
query '出现nameerror'   -> 1 hit
query '变量'            -> 0 hits   (shorter than 3 characters — trigram needs >= 3)
```

Trigram requires at least three characters, so two-character queries still miss. That is acceptable for
identifiers and three-plus-character terms, and the semantic list covers the rest.

**Why this was never noticed.** D1 through D20 all discuss ASR, frames, embedding models and normalisation
without once testing retrieval against real Chinese text. The embedding choice (D5) was analysed in
detail — `pooling: 'mean'` compatibility, token limits, dims — while the **keyword** half, which is where
exact identifier matching actually happens, was assumed to work. That assumption was worth ten minutes of
testing and cost several rounds of planning.

**What changes.**

1. Recreate both FTS tables with `tokenize='trigram'`, or use a CJK-aware tokenizer if one is available in the bundled SQLite.
2. This needs a full reindex of existing videos (`INSERT INTO ..._fts(...) VALUES('rebuild')` already exists at `db.js:138-139`).
3. T4 must be tested against **FTS alone** first, then with embeddings, or a working semantic layer will mask a broken keyword layer.
4. Document that 2-character Chinese queries fall through to semantic search only.

**Also verified in this pass, for the record.**

| claim | source | result |
|---|---|---|
| `embedTexts` uses `pooling: 'mean', normalize: true` | `embed.js:307-316` | confirmed — D5's constraint is real |
| E5 `query:`/`passage:` prefixes are added | `embed.js:196-203` | **not added** — confirmed as a known cost in D5 |
| default embed model | `config.js:3` | `Xenova/all-MiniLM-L6-v2`, English-centric |
| OCR native probe uses `--version` | `ocr.js:73-82` | same weakness as D20 §3 |
| `classifyFrame` thresholds | `ocr.js:64-72` | `<20` talking_head, `<80` other, `>=3` code signals else slide |
| single bad frame returns `[]` | `ocr.js:88-95` | swallows the error, frame becomes empty |
| WASM OCR hardcodes `'eng'` | `ocr.js:108` | confirmed — P1 is needed **and only matters on the wasm path** |

**One correction to the plan.** P1 (`createWorker('eng')` -> `chi_sim+eng`) only affects the **wasm**
backend. The native path (`ocrNative`, `ocr.js:83-96`) shells out to `tesseract` and takes the language from
the binary's own configuration, not from that string. Whether native or wasm is selected depends on
`ocrBackend` and on whether `tesseract` is on PATH (`ocr.js:160-170`). Patching `createWorker` while running
native OCR would have changed nothing, silently.

## D22 — Retrieval plan, after the plan itself was falsified

The first version of the fix was wrong and an external review caught it. Both the attack and the
corrections are recorded here because the failed step is the instructive part.

### What was wrong

The plan said: *if the query contains a CJK run of >= 3 characters, send it to trigram FTS.* Measured:

```
row text : 异步调用的时候老是报错不知道怎么办
query    : 怎么解决异步报错        (contains 异步 and 报错, but not contiguously)
trigram MATCH -> 0 hits

query '报错不知'  -> 1      (a 4-char run that IS contiguous - works)
query '报错'      -> 0      (2 chars - below trigram's window)
```

**trigram MATCH requires the query to be a contiguous substring.** A natural-language Chinese question
almost never is. So the routing rule would have produced zero hits for exactly the queries T4 tests.

### What the queries actually need

`Intl.Segmenter('zh-CN', { granularity: 'word' })` is built into Node and needs no dependency:

```
'怎么解决异步报错'          -> ['怎么','解决','异步','报','错']
'变量 NameError 是怎么产生的' -> ['变量','NameError','是','怎么','产生','的']
```

Note it splits 报错 into two single characters. So segmenter output cannot be routed purely by length;
single characters fall through to LIKE, which handles them.

### The plan

```
query
  -> normalize (strip whitespace, lowercase)          [D12]
  -> Intl.Segmenter, keep word-like pieces
  -> route each piece:
       len >= 3  -> trigram FTS   (also covers ASCII identifiers)
       len <= 2  -> LIKE '%q%' ESCAPE '\'
  -> semantic vector search (always)
  -> RRF fuse, recalling 50-100 per list before fusing
```

### Four facts that constrain the implementation, all measured

**1. `rebuild` cannot change a tokenizer.** After `INSERT INTO t(t) VALUES('rebuild')` the schema still
reads `tokenize='porter unicode61'` and Chinese queries still return 0. Migration requires
`DROP TABLE` + `CREATE VIRTUAL TABLE ... tokenize='trigram'` + reinsert.

**2. `LIKE` is ASCII-case-insensitive but space-sensitive.**

```
'NameError was thrown' LIKE '%nameerror%'  -> match
'Name Error was thrown' LIKE '%nameerror%' -> NO match
```

This settles the storage question: **the indexed column must hold normalized text.** Storing raw text
and normalizing inside `WHERE` would kill trigram and add a JS boundary crossing per row. A `text_norm`
column computed at ingest costs ~1.5 MB for 15k segments and makes trigram, LIKE and D12 agree by
construction.

**3. `LIKE` needs `ESCAPE`.** Measured: `LIKE '%_%'` matches **every** row because `_` is a wildcard.
Any query containing `%` or `_` would silently become a match-all.

**4. 15k rows is not a performance problem.** ~1.5 MB of text fits in cache; the semantic search step
already costs more than the scan would.

### `snippet()` must go

`search-videos.js:49,59` call `snippet(..., 14)`. In trigram mode a token is three characters, so 14
tokens is a fragment, and the LIKE path cannot call `snippet()` at all — the three ranked lists would
return differently-shaped highlights. **Remove `snippet()` from SQL and highlight in JS** using the
`normToRaw` offsets from D12, slicing ~30 characters either side. One output format for all three paths.

### Remaining risks accepted

- Normalization merges words that had a space: `name a` -> `namea`. Collision probability for real
  identifiers is negligible, and display still reads the raw `text` column.
- The LIKE path has no relevance score. Order by match count or segment length, and widen its recall
  window before RRF or a long course will push later hits past `LIMIT`.

## D23 — What survived review, and what review got wrong

An external review of the implemented patch produced four technical claims. Three were tested;
**two were wrong and one found a real defect.** Recorded together because the ratio matters:
review is a source of hypotheses, not of facts, and the same was true of the earlier rounds in
D20 and D22.

### The claim that found a real bug

*"LIKE has no relevance ranking, so a long optimistic row carrying several query words gets
pushed out of `LIMIT` by short rows carrying one."*

Correct, and worse than stated. A short Chinese query never reaches trigram at all — `怎么`,
`解决`, `异步` are two characters each and trigram needs three — so LIKE is the *only* source
of results. Measured with 300 filler rows containing one query word each plus a single longer
row containing all three:

```
ORDER BY length(text) ASC          -> the good row is not in the returned 60
ORDER BY term-count DESC, len ASC  -> the good row ranks first
```

This is the failure mode the whole project keeps rediscovering: **not an error, a missing
answer.** Fixed in `9afe730`; the regression test asserts that the old ordering really does
lose the row, so the test cannot pass vacuously.

### The claims that did not survive

**"Your highlighter will double-wrap,"** — `highlight()` selects the single longest matching
term and slices once. It never loops over terms rewriting the string, which is the mechanism
that produces `««字符»串»`. Verified by calling it with `['字符串','字符']` and the reverse order;
both yield one `«字符串»`.

**"`ALTER TABLE ... ADD COLUMN ... NOT NULL DEFAULT ''` is unsafe on a populated table"** —
it runs, and existing rows get the default. Verified.

**"Reorder the migration to drop triggers before backfilling, or the old trigger will fight
you"** — this criticised an implementation that does not exist. Migration 9 already drops all
six triggers first. A reminder that a review predicting a bug in code it has not read is worth
exactly one test.

### What the review did get right that is worth keeping

`INSERT INTO segments_fts(segments_fts, rank) VALUES('integrity-check', 1)` is valid and was
verified. It is not wired in yet, because `text_norm` is `NOT NULL`-adjacent by construction
and the migration already asserts the backfill, but it is the right tool if a future schema
change touches the content table.

### The broader lesson

Across D20, D22 and D23 the review produced roughly one real finding per round against two or
three confident wrong ones. The workflow that works is: **take every claim as a hypothesis,
test it in ten lines, and only the tested conclusion enters an ADR.** Nothing else has held up.

## D24 — The real transcript granularity is 45 seconds, ten times D15's assumption

D15 was built on "VAD segments P50 2.8 s, max 8–15 s", and concluded that timestamp
precision could be left coarse because a 1-second error is imperceptible. The first
30-minute real recording measured **P50 41.5 s, max 50.2 s**.

That is not a small drift. It is the wrong order of magnitude, and it was invisible on
every clip tested before, because those clips were 160 seconds long and produced two or
three segments.

### Where the 45 seconds came from

Two mechanisms, and the obvious suspect was the wrong one.

**The VAD was innocent.** `--vad-maxseg 30000` looked like the cause. Sweeping it on a
120-second excerpt: 30000 gave P50 4.2 s, 5000 gave 5.0 s, 3000 gave 3.0 s. The raw cues
were already fine.

**`mergeCues` was the cause.** `ingest.js:231` calls `mergeCues(parseVtt(vtt))` with no
options, so `maxChars` fell back to 300 — and **300 characters of Chinese speech is about
45 seconds**. Measured on the full recording:

| maxChars | segments | P50 | max | anchor hits |
|---|---|---|---|---|
| 300 (old) | 40 | **45.0 s** | 50.0 s | 20 |
| 120 | 108 | 16.5 s | 21.9 s | 22 |
| **80 (new)** | **173** | **10.0 s** | 15.0 s | **25** |
| 50 | 318 | 5.0 s | 10.0 s | 28 |

### Why this is not a tuning preference

At 300 characters a topic mentioned three times in half an hour collapses into one
segment with one timestamp. The caller learns *that* it was mentioned, never *where* it
was mentioned, and the second and third occurrences are unreachable. At 80 characters the
same eight queries hit 25 times instead of 20, and the extra hits are exactly those
repeated mentions.

This matters more for this project than for a normal search box, because the segment is
the retrieval unit **and** the thing `peek_frame` is aimed at. A 45-second segment answers
"what was said" while destroying "where to look".

### What stayed unchanged

`--vad-maxseg` stays at 30000. Since `mergeCues` re-splits anyway, VAD granularity does not
reach the output — measured identical segment shapes at 3 s and at 30 s of maxseg — so a
generous value costs nothing and avoids cutting mid-phrase.

### The lesson that already applied once

This is the same shape as D22: **the assumption was tested on a sample too short to
falsify it.** 160-second clips produce two segments, and two segments cannot show you a
distribution. The first 30-minute recording found it immediately.

## D25 — OCR is off by default, because frames are for looking at

The pipeline ran tesseract.js over every keyframe to build a keyword index of on-screen
text. On the first real Chinese video that produced **126 OCR blocks of pure noise** —
`7)`, `(=`, `RAE` — while costing minutes of ingest time and reporting no error.

### The mechanism

`ocr.js` called `createWorker('eng')`. Changing it to `chi_sim+eng` was necessary but not
sufficient: tesseract.js downloads language data on first use, and the cache held only
`eng.traineddata`. **When `chi_sim` is unavailable the worker falls back to English and says
nothing** — the same silent-degradation shape as D7's ASR fallback, in a second place.

### Why the feature was redundant

`peek_frame` already returns the frame itself:

```js
content.push(imageContent(readFileSync(frame.path).toString('base64')));  // peek-frame.js:77
```

The vision model reads that image directly. OCR existed only to make screen text
*keyword-searchable* — a real feature, but a much narrower one than "let the model see the
screen". Paying minutes per ingest to serve the narrower one, badly, is a bad trade.

`classifyFrame` also depended on OCR to label frames `code` / `slide` / `talking_head`. On
a frame showing two large lines of text it returned `talking_head`, so the label was not
carrying its weight either.

### The change

Keyframes and OCR are now separate concerns:

| Output | Controlled by | Default |
|---|---|---|
| keyframes for `peek_frame` | `visual` | **on** — this is the core of the product |
| on-screen-text index | `VCM_OCR` | **off** |

A failing OCR pass no longer discards the frames around it; it logs once and continues
with an empty block list, because the frames are what the tool depends on.

Measured on a forced re-ingest: `frames: 2 | ocr blocks: 0`.

### What "off" does not mean

It does not mean OCR is worthless. If screen-text search is genuinely needed, the answer is
not the current tesseract.js path — it is **PP-OCRv6**, the current generation of
PaddleOCR (PPLCNetV4 backbone, tiny/small/medium, 50 languages from one model; medium
reports +5.1 % recognition accuracy and 2.37x GPU speed over PP-OCRv5_server at 34.5 M
parameters). PaddleOCR also ships an official MCP server and an Intel Arc guide, which
matters on this machine.

Not adopted now: it is a Python-sidecar sized dependency, and R8's no-Python rule exists
for good reasons. Recorded so the next person does not reach for tesseract.js again.

## D26 — A single character in a LIKE scan manufactures hits, not noise

The query router dropped single CJK characters so that a query like `字符串` would search
`字符` rather than `字`, `符`, `串`, each of which matches most of any Chinese transcript.

The guard was `if (effective.length > 1)`. `Intl.Segmenter` splits `露琪亚` into
`露` + `琪` + `亚` — three single characters — so there was no longer term for the guard to
prefer, and the fragments passed straight through to `LIKE '%露%' OR '%琪%' OR '%亚%'`.

### Why the failure was invisible for a whole round

`%露%` matches 露出, 透露, 露面. `%亚%` matches 亚洲, 亚军. Those are noise, and noise is
visible as a bad result set. The dangerous case is different: **a single character can match
a segment that contains the character somewhere else entirely.**

Searching `厌男厌女` 'found' the segment that actually said `艳男艳女`. The segment also
contained `我也确实挺厌你们这种智商水平的男男女女`. `LIKE '%厌%'` matched a real character in a
real sentence — just not the one being looked for.

Measured two ways on the real recording:

| Method | Result |
|---|---|
| `hits.length > 0` | **4 / 5 queries 'recall' the phrase** |
| the expected segment is actually returned | **1 / 4** |

The 4/5 was reported as a success and nearly became a feature claim. The only genuine hit is
`灰原哀` → `灰原爱`, and it works because `灰原` is a real two-character word present in the
stored text — not because of fuzzy matching.

### The fix

Single characters are never fragments of a longer query. A query that really is one
character still searches that character, because that is what was asked for.

### The measurement lesson, which outlives the bug

`hits.length > 0` cannot distinguish "found the thing" from "found something". Every
retrieval assertion from now on names the expected segment and its timestamp:

```js
{ query: '露琪亚', expect_start_ms: 680000 }   // PASS only if that segment is returned
```

This is the same shape as the five bad acceptance criteria in D23 and D25's silent OCR
fallback: **the check ran, reported success, and proved nothing.**

## D27 — The embedding route never ran, and the default model was English

D25 established that OCR was off. D24 fixed segment granularity. Through all of it, the
third retrieval route — dense vectors — had never executed once: `cache/transformers` did
not exist, and every measurement so far ran on FTS + LIKE only.

Two independent faults, both silent, both discovered only by trying to use it.

### Fault 1: the download could never succeed

`huggingface.co` is unreachable from this machine. `hf-mirror.com` serves the same files and
answers in ~2 s. Nothing set `env.remoteHost`, so the first model load failed, the cache
directory was never created, and because every other feature kept working there was nothing
to notice.

### Fault 2: the integrity check validated a path nothing wrote

`defaultArtifactPath` built `transformers/<model>/<revision>/onnx/model_quantized.onnx`.
transformers.js omits the revision directory when the revision is `main`, so the downloader
wrote `transformers/<model>/onnx/...` and the check looked elsewhere. Every load then failed
with *the downloaded embedding artifact failed integrity validation* — while the file on disk
matched both the size and the sha256 recorded in the source exactly.

A misleading error message is worse than no message: it sent me to re-download a file that
was already byte-perfect.

### The model itself was wrong for the job

`DEFAULT_EMBED_MODEL` was `Xenova/all-MiniLM-L6-v2`, English-only. Measured on five Chinese
sentences:

| pair | all-MiniLM-L6-v2 | bge-small-zh-v1.5 |
|---|---|---|
| same topic (女性配角 / 男角色) | 0.629 | **0.509** |
| unrelated (女性配角 / 散热) | ~0.65 | **0.234** |
| overall spread | 0.18 | **0.27** |

With the English model an unrelated pair outscored a related one. A semantic route in that
state adds noise to RRF fusion rather than signal, and nothing announces it — results simply
look plausible and rank badly.

`bge-small-zh-v1.5` puts the right pair first and the wrong pair last. It is 512-dimensional
rather than 384; no dimension is hardcoded, but a store built with the old model must be
rebuilt via `repair_embeddings`.

### The pattern, now seen five times

D7 (ASR fell back to an English model), D25 (OCR fell back to an English model), D26
(single-character LIKE manufactured hits), D27 fault 1 (no mirror, so the feature silently
never ran), D27 fault 2 (validated the wrong path). **Every one of them reported success.**

The common shape is not "a bug" but "a component that declines to participate and does not
say so". The countermeasure that has actually worked is narrow and mechanical: make the
component prove it ran, with a number, on real data.

## D28 — Keep mean pooling; the recommended alternative measured worse on real data

`bge-small-zh-v1.5` is trained for `cls` pooling and every guide says so, while
`pipeline/embed.js` hardcodes `pooling: 'mean'`. Changing one word looked free, and on five
synthetic sentences it looked like an improvement:

| pooling | same-topic | unrelated | spread |
|---|---|---|---|
| mean | 0.509 | 0.273 | 0.275 |
| cls | 0.535 | 0.242 | **0.326** |

On the real 143-segment transcript, with a query whose answer is a specific passage —「这个作者
有没有双标」, asking what standard an author judges their own writing by — the ordering reverses:

| config | top-1 | top-2 | top-3 | where the best answer ranks |
|---|---|---|---|---|
| **mean (kept)** | 18:48 | **18:34** | 8:09 | **2nd** |
| cls | 18:48 | 8:09 | 19:55 | **not in top 3** |
| mixed: mean docs, cls query | 18:48 | 8:09 | 18:34 | 3rd |

18:34 is *「…我这么写读者会不会骂我 别的角色的粉丝会不会骂这个角色，而不是我这么写符不符合角色和
故事的逻辑」* — the passage that actually answers the question. `cls` pushes it out of the top
three; `mean` ranks it second.

A five-sentence spread is not evidence about retrieval. The synthetic set had one same-topic pair
and one unrelated pair, so a metric computed on it mostly measures those two sentences. The real
measurement has 143 candidates competing.

### The mixed-pooling warning, tested rather than assumed

Mixing spaces is a real hazard and top-1 survived it here (18:48 either way), but the margins
collapse: an in-space same-topic pair scores 0.505 while a cross-space pair scores ~0.90
regardless of relatedness. The ranking held by luck of the candidate pool, not by the geometry.

**So the rule stands:** never mix. If the model or its pooling ever changes, the stored vectors
must be rebuilt. What does not stand is switching to `cls` on the strength of the synthetic
number.

## D29 — Own the runtime; a dependency you cannot read is a dependency you cannot debug

For weeks this project existed as 27 ADRs, 48 tests and three patch installers wrapped around a
compiled package in `node_modules`. The patches were real and the tests were real, but the code
they protected was a black box reached only through string markers.

That arrangement failed twice in ways nothing else could catch. `env.remoteHost` was never set, so
an unreachable `huggingface.co` meant the embedding model silently never downloaded and semantic
search ran zero times — for the entire life of the feature. Then `defaultArtifactPath` appended a
revision directory that transformers.js omits for `main`, so a byte-perfect model file failed an
integrity check and the error message pointed at the file, not the path.

Neither was reachable by reading a diff of a file nobody had opened.

### What the eject produced

| commit | contents |
|---|---|
| 1 | the pristine 0.8.0 build, verified marker-free |
| 2 | the same tree with the patches — **10 files, +346 −57** |

`git diff` between them is the complete change list. Before, answering "what did we change?"
meant diffing against a backup of a global install. After, it is one command.

Only runtime `.js` moved: 34 files, 219 KB. The upstream `dist/` also carried 34 `.d.ts`, 34
`.d.ts.map` and 34 `.js.map` (279 KB) for a build nobody compiles. Type declarations are not
source, and copying them would have doubled the apparent surface for no benefit.

### What the move itself exposed

Two more silent degradations, both from the same root cause — a path that was correct only at
the old depth:

1. `vendor/` was not carried over, because only `.js` was matched. transformers.js could not be
   imported, so semantic search fell back to literal matching.
2. After adding it, `'../../vendor/transformers.node.min.mjs'` still resolved one directory too
   high: upstream sat at `dist/pipeline/embed.js`, this tree sits at `pipeline/embed.js`.
   `whisper.js` catches that import failure, so again the only symptom was one sentence saying
   semantic search was unavailable.

Both are now covered by `test/mcp-e2e.test.mjs`, which spawns the real server and asserts that
sentence is absent. Verified by deletion: hiding `runtime/vendor/` fails the suite with the
probable cause in the message.

### Two things that were not true

**"Ejecting removes the restart cost."** It does not. The runtime is still a long-lived MCP
stdio child holding modules in memory; editing a file still needs a restart to take effect. What
removes the cost is testing through a spawned process instead of through `dsh`, which this commit
also adds.

**"A marker check proves correctness."** The old installer verified 15 strings were present in
`node_modules`. It could not detect a file being reverted, did not survive a reinstall, and said
nothing about whether the strings were still the right strings. `scripts/check-runtime.mjs`
replaces it with 9 invariants, each annotated with the failure that motivated it — still a
presence check, but at least the reasons are recorded next to the assertions.

### Pruning is deliberately unfinished

All eleven MCP tools, the `yt-dlp` download path and assorted dead branches came along. Deleting
them blind during a move would trade a known large surface for an unknown smaller one. The
inventory is a follow-up task, and it comes before adding features, not after.

## D30 — A nearest neighbour is not an answer

`searchVectors` was a bare KNN: `table.search(queryVector).limit(limit)` and nothing else. Ask
this 30-minute anime-critique video how long to braise pork and it returned a passage, phrased
as confidently as any real hit. A wrong answer that looks like a right one is worse than no
answer, because the caller has no way to tell them apart.

### The cutoff came from measurement, and the measurement had a flaw

Separation was measured on 143 real segments with five genuine paraphrases and six unrelated
queries. Relevant bottomed out at cosine 0.559, irrelevant topped out at 0.454 — a clean 0.106
gap, so the cut went at 1.0 squared-L2 (the reported `_distance` was confirmed to be `2 - 2cos`
by computing it, not by reading documentation).

Then the flaw: the relevant queries were all long questions (作者会不会因为怕被骂而改变写法,
0.792) while the irrelevant ones were short noun phrases (红烧肉, 0.447). Sentence length and
relevance were confounded, so the gap partly measured form rather than topic.

Re-testing with the confound removed inverts the picture:

| | lowest | highest |
|---|---|---|
| relevant, short (双标, 通病, 少年漫) | 0.492 | 0.671 |
| irrelevant, long sentences | 0.426 | **0.520** (Python 异步怎么避免阻塞) |

`通病` at 0.492 scores below an unrelated sentence about Python. A 0.5 cut would drop two real
queries and keep the wrong one. The separation was never as clean as the first experiment said.

The cutoff stays at 1.0 anyway, for a reason that is not statistical: it is deliberately
conservative, preferring to lose a weak relevant hit over inventing an irrelevant one, and it
is documented as an empirical compromise on this store rather than a general law. What changed
is the confidence attached to the number.

### Why a relative threshold does not replace it

Scaling against top-1 (`>= 0.85 * top1`) cannot reject anything: `nonenglishwordzzz` scores 0.454
and is therefore 100% of its own maximum. Requiring a gap between top-1 and top-k fails in both
directions — a lucky homophone gives an irrelevant query a large gap, while a genuine topic
spanning fifteen consecutive segments gives a real query none.

## D31 — A function word is not a topic

The vector cutoff did not close the hole, because the hole was not in the vector route. 红烧肉怎么
炖才软烂 returned three segments and all three matched on 怎么 alone. Fusion is reciprocal rank:
`1 / (60 + rank)`, position only, no scores. One filler-word hit took rank 1 and, after fusion,
was indistinguishable from a real answer.

### Document frequency cannot draw this line

The obvious fix — drop common terms — fails on this data, and the numbers are the argument:

| term | df / 143 | |
|---|---|---|
| 角色 (content) | 56 | 0.39 |
| 这个 (function) | 54 | 0.38 |
| 塑造 (content) | 16 | 0.11 |
| 怎么 (function) | 12 | 0.08 |

Filtering by rarity would discard 角色 and 塑造 — the two words the video is about — and keep
怎么. Frequency measures how often a word is said, not whether it can name a subject.

So the list is explicit and small, and the rule is functional rather than statistical: a term
is a function word when it cannot be the subject of a question. The gate then says a row
matching only function words is not a match. Enforced in two places because the paths differ —
the LIKE query expresses it in SQL, FTS orders by rank and cannot, so the shared collector
applies it to rows. Both lists are gated identically so fusion compares like with like.

| query | before | after |
|---|---|---|
| 红烧肉怎么炖才软烂 | 3 hits | 0 |
| 股票市盈率怎么算 | 3 hits | 0 |
| nonenglishwordzzz | 3 hits | 0 |
| 这个作者有没有双标 | 3 hits | 3 |
| 角色塑造 | 3 hits | 3 |

## D32 — The probe recordings were noise, not test fixtures

Three short recordings used to verify frame extraction and OCR had stayed in the store. They
were the reason `Python 异步怎么避免阻塞` kept returning three hits after the function-word gate,
and those hits were legitimate: two probes genuinely contain `python的常见报错`.

That is the useful part. The filter was behaving correctly and the data was wrong. A guard that
is working can still be blamed for a problem it did not cause, and the fix is to remove the
noise rather than to tighten the guard until the noise fits.

Deleted via `delete_video`, which clears vectors as well as rows. Verified afterwards: 0 orphan
segments, 0 orphan frames, 143 vectors before and after. Frame extraction and OCR remain covered
by the notes in D-adjacent records and by the tests, which do not depend on stored probes.

---

## D33 — Retrieval is biased toward recall, on purpose

A review asked whether the content gate is the right instrument. Measuring it found a class of
failure the existing matrix could not see: twenty trap queries built from this corpus's own
high-frequency words — 角色, 剧情, 男性, 女性, 作品 — asking about something else entirely.
Fourteen of twenty leak, returning up to five passages each. `手游里角色数值怎么平衡` should
match nothing here and matches five.

The gate asks whether the query's words appear. It has never asked whether the passage is about
the same subject, and no arrangement of lexical evidence will answer that question. Cosine does
not either: how characters are balanced in a game is close in vector space to how characters are
written.

**The decision is to leave it.** The caller is a language model that reads every returned passage
before using it. A false positive costs one paragraph it discards on sight. A false negative
costs far more: the caller concludes the video does not discuss the topic and stops looking. For
this combination — one video, an LLM caller — a wrong passage is cheap and a missing one is not.

Tightening the gate to suppress these fourteen was tried once already, in `190f638`'s
predecessor: one shared gate, and `女主为什么让人烦` went to zero hits while its best passage sat
at squared-L2 0.754. That is the trade being refused.

A cross-encoder reranker would separate the traps properly and was rejected for now: 100 MB, a
new model to keep current, and a new way for retrieval to fail quietly — against a caller that
already discards the bad passages itself.

`test/topical-traps.test.mjs` freezes the count at 14 and asserts the six the gate does stop stay
stopped. The number is a record of current behaviour, not a target. If it ever rises, the change
that raised it is the one to look at.

---

## D34 — Data lives outside the checkout

The checkout moved once, from an earlier working copy to a fresh clone, and
`peek_frame` began throwing ENOENT on 69 frames because `frames.path` held absolute paths. That
was repaired by storing relative paths and adding a migration. The cause stayed: the store, the
models, the recordings and the fetched binaries all lived inside a directory whose purpose is to
be disposable.

`cache/`, `models/`, `artifacts/` and `tools/bin/` now live in `CUEPOINT_DATA_DIR` (default
`~/cuepoint-data` by default, or whatever `CUEPOINT_DATA_DIR` names). A git clone survives being moved, deleted or re-cloned, which is the only
property worth having here.

`scripts/migrate-data-dir.mjs` performs the move in one pass. Its `plan()` is pure and tested,
because the decision that matters is what happens when a directory exists in both places: that is
a conflict, never a merge. Merging leaves two half-populated trees and a search answering from
whichever one the config happened to name.

Three things went wrong performing it, all recorded because they generalise:

1. dsh respawns the MCP the instant it dies, so killing it and switching directories is a race.
   The fresh process created an empty `index.sqlite` at the destination before the move could
   run, then held it open so it could not be removed either. Point the server at a scratch
   directory first, so the respawn lands somewhere disposable.
2. A two-pass path rewrite over JSON produced mixed escaping that is not valid JSON. Caught by
   parsing the file afterwards, not by counting replacements.
3. Every test that found its store with `join(ROOT, 'cache')` began skipping itself, and the
   suite still reported green. Same disease as the FunASR test, one move later.

An invariant now fails if any of those directories reappears in the checkout.

---

## D35 — The model looks at pictures; the server does not index them

`peek_frame` answers what is on screen at a known timestamp. Nothing answered which moment shows
something, and over a stretch of B-roll with no narration the transcript cannot supply a
timestamp to peek at. The chain stopped one step short of what the caller needs.

The wrong reading of that gap is 'OCR is off, so visual queries are impossible'. OCR is off
because the caller is a vision model. Pictures do not need indexing; they need handing over. The
missing piece was navigation.

`sample_frames` returns one contact sheet: up to twelve evenly spaced cells, each timestamp drawn
onto the cell, plus the numbered map. The caller looks, picks a moment, then peeks to read it.

Choices worth keeping:

- Cells are stamped with drawtext. Counting grid rows and columns is exactly what language models
  get wrong, and a mislabelled sheet is worse than no sheet.
- Total width is clamped to 1920 px. A wider sheet gets downscaled by the model endpoint, and the
  clamp is the difference between small and unreadable.
- `-ss` precedes `-i`, so each cell seeks rather than decoding from the start: about a second for
  a 30-minute recording.
- The description opens with FALLBACK and forbids calling it before reading the transcript, or a
  tool this convenient displaces searching entirely.
- It falls back to stored keyframes when the recording is gone, so a video whose source was
  deleted still browses.

The cells locate a moment; they cannot resolve small on-screen text. Two tiers is not a
limitation to fix, it is the shape of the tool.

---

## D36 — Shots for navigation, and tool descriptions that are read by a model

`list_shots` (76ac5db) answers a question the keyframe table cannot: where the picture actually
changes. Keyframes are rate-limited (one per 10 s) because they cost disk; cuts are stored in
full (118 rows for the 30-minute recording) because they cost only timestamps. Shots are text
only — the caller computes the previous/next shot from the list — and detection is cached per
video after the first decode pass. Below 1500 ms consecutive boundaries merge, because a burst
of panel changes is one transition.

The first version of the tool shipped with a syntax error: a stray apostrophe in its
description string ended the literal, so the module failed to parse and the whole server exited
on import (4256a69). Unit tests passed because they imported `pipeline/shots.js` and never
loaded the tool module. The lesson is structural: a tool that is never called through the real
MCP surface is not tested. The e2e test now asserts the full 13-tool list and actually calls
`list_shots` and `sample_frames`.

Review fixes (2026-12-26):
- `search_videos` description: an inserted sentence had landed inside "over both … and …",
  breaking the first line a calling model reads. Rewritten as one coherent paragraph.
- `peek_frame` description still said "nearest keyframe"; it now says what it does since
  d258510 (exact extraction when no keyframe is within 15 s).
- `peek_frame` and `crop_region` reported the stored keyframe's width/height even when the
  served image came from an exact extraction or a re-encode. Both now read the dimensions of
  the bytes actually served (a tiny JPEG SOF parser in `pipeline/frames.js`).
- `crop_region` on an exact-extracted frame used the keyframe's dimensions for the crop
  rectangle; it now uses the extracted frame's own size, and reports the exact timestamp/class.
- `config.js` now honours `CUEPOINT_DATA_DIR` (cache = `<root>/cache`) with `VCM_CACHE_DIR`
  still taking precedence; previously only the scripts and tests read it, so the documented
  variable alone silently fell back to `~/.cache/video-context-mcp`.
- Tests no longer build a path from `process.env.APPDATA` (crashed the whole suite when the
  variable was absent); they resolve `runtime/node_modules` first via `test/helpers/sqlite.mjs`.
- `migration.test.mjs` expected schema version 9 while the runtime is at 10 (relative frame
  paths); updated to 10.
