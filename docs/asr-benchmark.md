# ASR benchmark — 2026-11-26

Measured on the target machine (Intel Core Ultra X7 358H, AVX2, no CUDA) with whisper.cpp **v1.9.2**,
`whisper-bin-x64.zip`, models from hf-mirror.

## Sample

No suitable Chinese technical video existed locally, so a 79.2 s clip was synthesized with the
Windows SAPI voice `Microsoft Huihui Desktop` (`scripts/make-asr-bench-clip.ps1`). Nine sentences
of the kind a programmer actually speaks, with 30 English identifiers deliberately embedded in
Chinese sentences — that mix, not clean Mandarin, is the failure mode that matters here.

Scored by exact substring match on the resulting VTT (`scripts/bench-asr.ps1`).

## Results

| model | anchors | wall | RTF | ×realtime | encode | decode | sample |
|---|---|---|---|---|---|---|---|
| small-q8_0 @8t | 22/30 (73%) | 45.0 s | 0.57 | 1.8× | 16.3 s | 47 ms | 4.2 s |
| medium-q5_0 @8t | 23/30 (77%) | 95.9 s | 1.21 | 0.8× | 60.0 s | 0 ms | 2.4 s |
| large-v3-turbo-q5_0 @8t | 23/30 (77%) | 167.4 s | 2.11 | 0.5× | 142.3 s | 50 ms | 3.3 s |
| small-q8_0 @4t | 22/30 (73%) | 74.0 s | 0.93 | 1.1× | — | — | — |
| small-q8_0 @8t + prompt + carry | 23/30 (77%) | (parallel run, timing unusable) | — | — | — | — | — |

## Finding 1 — Widen or upgrade Whisper buys ~4 points for 2–4× the time

22 → 23 anchors is one term. On a 30-term rubric that is inside noise, and it costs 2.1× (medium)
or 3.7× (turbo) wall time. Neither reaches the 80% gate set in the PRD.

**The decisive detail is that all sizes mangle the same terms the same way:**

| spoken | small-q8 | medium | turbo |
|---|---|---|---|
| `EACCES` | `Xs` | `Xs` | `Xs` |
| `Nginx` | `links` | `links` | `links` |
| `CORS` | `Course` | `Course` | `Course` |

`EACCES` → `Xs` in every model. That is not a capacity limit, it is an architectural one: Whisper
loses the consonant cluster regardless of encoder size, and the transcript-first design depends on
exactly those identifiers being searchable. **Upsizing is the wrong lever; the family is.**

## Finding 2 — Encoder dominates, more than the FLOPs estimate predicted

Measured encoder wall time, same clip, same thread count:

| model | encode | vs small | predicted from layers × width² |
|---|---|---|---|
| small | 16.3 s | 1.0× | 1.0 |
| medium | 60.0 s | 3.7× | ≈4.3 |
| turbo | 142.3 s | **8.7×** | ≈5.9 |

Turbo came out 8.7×, not the 5.9× the layer/width ratio suggests. The missing factor is mel bins:
turbo uses 128 vs 80, so the same audio yields 1.6× more encoder frames. 5.9 × 1.6 ≈ 9.4, close to
the measured 8.7 — the estimate was right about the shape and wrong by a constant.

Decoder time is negligible on all three (47 ms, 0 ms, 50 ms). **CPU transcription here is an
encoder problem end to end**, which retires the common claim that turbo's 4-layer decoder makes it
cheap on CPU. It does not; its encoder is the most expensive part of the pipeline.

## Finding 3 — Thread count: 8 beats 4 by 39%

| threads | wall |
|---|---|
| 4 (whisper.cpp default) | 74.0 s |
| 8 | 45.0 s |

`cli.cpp` defaults to `n_threads = min(4, hardware_concurrency())`, so a 16-core machine silently
uses four. Setting `-t` is mandatory, not tuning.

## Finding 4 — `--prompt` controls traditional vs simplified output

Bare small-q8 emits **traditional** Chinese:

```
這一節我們講前端構建,首先運行 PNPM Install,如果你的環境裡還沒有 PNPM...
```

With `--prompt "...输出简体中文"` the same audio comes out **simplified**:

```
这一节我们讲前端构建。首先运行pnpm install,如果你的环境里还没有pnpm...
```

This makes P3 more valuable than the anchor-word count suggests: it is also the mechanism that
satisfies the T3 simplified/traditional requirement, which the PRD had listed as an open risk with
no known lever.

## Finding 5 — prompt fixes some identifiers, not the hard ones

`useEffect` was split into `Use Effect` bare and became `useEffect` with the prompt. But `regex`
stayed `regx`, `Nginx` stayed `links`, `CORS` stayed `Course`, and `EACCES` went from `Xs` to `exus`
— a different misspelling, not a fix.

With `--carry-initial-prompt` the glossary persists across all windows instead of only the first
30 s. It still cannot repair a term the acoustic model never resolved.

## Consequence

Per the gate already written into `prd.md`: if every Whisper size lands below 80%, the answer is a
different model family, not a larger Whisper. All three sizes land at 73–77%.

Next measurement is SenseVoiceSmall through `funasr-llamacpp-windows-x64-avx2` (reported ~8% CER,
17–20× realtime) on the same clip and the same 30-term rubric. Its weakness is known and specific:
CTC means no timestamps of its own, so subtitle timing is whatever `fsmn-vad` segments produce.
Whether that granularity is good enough for `peek_frame` is the question that decides the stack.
