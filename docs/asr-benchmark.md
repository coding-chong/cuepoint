# ASR benchmark — corrected, 2026-11-26

> **This file replaced an earlier version whose conclusions were wrong.** The first run used
> text-to-speech synthetic audio and produced a confident, entirely incorrect finding. The
> correction is recorded here rather than quietly deleted, because the mistake was methodological
> and will recur if it is not written down.

## What the first run got wrong

The first benchmark synthesized 79 s of Chinese technical speech with the Windows SAPI voice
`Microsoft Huihui Desktop` and embedded 30 English identifiers. Results: 73% / 77% / 77% for
small / medium / turbo, with `EACCES`, `Nginx`, `CORS`, `stderr`, `regex` missing in **all three**.

From that, the conclusion drawn was: *identical failures across sizes prove an architectural
limit, so upsizing is the wrong lever.* That conclusion was wrong, and so was the evidence.

### The check that broke it

Re-running the same audio with `-l en` (forcing English decoding) reproduced the same errors:

```
"If you see \"xs\" this error"      <- EACCES
"Go to the \"stair\""               <- stderr
"The page is written in the \"links\""  <- Nginx
"Pay attention to the \"course\""    <- CORS
"Use \"rackex\" to test it"          <- regex
```

Isolating the words and decoding only those:

```
spoken input -> "Exes, Links, Cores, Stare, Rec X, Docker, Redis, Use Effect."
```

**The audio never contained those words.** SAPI's grapheme-to-phoneme rules render `EACCES` as
"Exes", `Nginx` as "Links", `CORS` as "Cores". Whisper transcribed what was actually there.

An English voice fails the same way, differently: `Zira` renders `EACCES` as "X's", `Nginx` as
"NgX", `git` as "get". These are not English words, so G2P can only guess.

**Rule.** Any benchmark of technical-identifier recognition must use audio where a human actually
pronounced the term. TTS is unusable for this, in either language.

## Method that works

Real human speech: Bilibili `av736160668` (「编程八点档 · 常见报错」), a Chinese tutorial series
where each episode explains one Python exception by name. Three episodes downloaded via yt-dlp,
converted to 16 kHz mono. Episode p02 (NameError, 160.8 s) used for the comparison below.

Anchors must come from what the speaker actually says, not a pre-written glossary.

### Scoring must be normalized

The first scoring pass used exact substring matching and reported medium at 3/5. That was also
wrong: medium writes `Name Error` where the term is `NameError` — every letter correct, one space
inserted. Comparing after stripping whitespace and lowercasing gives the true score.

```
normalized = transcript.replace(/\s/g, '').toLowerCase()
```

Any retrieval layer must normalize the same way. This is not a scoring convenience; a search for
`NameError` that misses `Name Error` is a broken search.

## Result on real human audio (episode p02, 160.8 s, 8 threads)

| | small-q8_0 | medium-q5_0 |
|---|---|---|
| wall | 14.6 s | 53.8 s |
| anchors, exact match | 2/5 | 3/5 |
| **anchors, normalized** | 2/5 | **4/5** |
| `Python` | `拍摄` ✗ | `Python` ✓ |
| `NameError` | `name arrow` ✗ | `Name Error` ✓ (normalized) |
| `变量` | `辨量` ✗ | `变量` ✓ |
| `字符串` | `字服穿` ✗ | `字符穿` ✗ |
| `报错` | `抱错` ✗ | `暴错` ✗ |
| `True` | `处` ✗ | absent ✗ |

**Model size does matter.** The synthetic benchmark hid this: `Python`, `变量`, `字符串` all improve
with capacity. The earlier "size is the wrong lever" conclusion is retracted.

**What size does not fix.** `True` collapses to `处` in small and does not appear at all in medium —
a Chinese character substituted for an English keyword. `字符串` and `报错` stay wrong at both sizes,
though those are Chinese-word errors, and both are recoverable by the `--prompt` glossary.

## Still true from the first run

**Encoder dominates.** Measured encode wall time, same audio, 8 threads:

| model | encode | measured vs small | layers x width^2 vs small |
|---|---|---|---|
| small | 16.3 s | 1.0x | 1.0 |
| medium | 60.0 s | 3.68x | 3.56x |
| turbo | 142.3 s | 8.73x | 7.41x |

Decode is 0-50 ms in all three — negligible. The first version of this file claimed the turbo gap
came from 128 vs 80 mel bins adding 1.6x more frames. **That was wrong twice**: the ratio
`(32/12) x (1280/768)^2` is 7.41, not the 5.9 stated, and mel bins cannot change the frame count.

```c
// whisper.cpp v1.9.2, src/whisper.cpp:3206
mel.n_len = (samples_padded.size() - frame_size) / frame_step;
```

With `WHISPER_SAMPLE_RATE 16000`, `WHISPER_N_FFT 400`, `WHISPER_HOP_LENGTH 160`, 30 s of audio
always yields 6000 frames regardless of `n_mel`. `n_mel` changes conv1's input channels only.
The residual 8.73 / 7.41 = 1.18x is unexplained and is left unexplained rather than re-guessed.

**Threads.** `cli.cpp` defaults to `n_threads = min(4, hardware_concurrency())`. Measured on
synthetic audio: 4 threads 74.0 s, 8 threads 45.0 s. Setting `-t` is mandatory, not tuning.

**`--prompt` fixes traditional/simplified.** Bare small-q8 emits traditional (`這一節我們講前端構建`);
with a prompt containing 「输出简体中文」 the same audio yields simplified (`这一节我们讲前端构建`).
This is the only known lever for the T3 simplified/traditional requirement.

## Open

- SenseVoiceSmall not yet measured on the real audio. Its reported Mandarin CER advantage is
  large, but CTC means no timestamps of its own — measure VAD segment-length distribution first.
- `True`-class failures (English keyword rendered as a Chinese character) may be the one error
  class that neither a bigger model nor a glossary fixes. Worth a dedicated probe.
- The residual 1.18x encoder gap.
