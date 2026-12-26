# ASR engine comparison on real human speech

Measured 2026-11-26 on the target machine (Intel Core Ultra X7 358H, AVX2, no CUDA).

## Sample

Bilibili `av736160668` p02 — a Chinese tutorial that explains `NameError` by name. Real human
speech, 160.8 s, 16 kHz mono. Anchors are terms the speaker actually says, not a pre-written list.

Scoring strips whitespace and lowercases both sides (ADR D12).

## Results

| engine | model | anchors | wall | realtime |
|---|---|---|---|---|
| whisper.cpp v1.9.2 | `ggml-small-q8_0` @8t | **2/7** | 14.6 s | 11× |
| whisper.cpp v1.9.2 | `ggml-medium-q5_0` @8t | **5/7** | 53.8 s | 3× |
| FunASR llamacpp | `sensevoice-small-q8` + fsmn-vad | **7/7** | **4.7 s** | **34×** |
| FunASR llamacpp | `paraformer-q8` + fsmn-vad | **7/7** | **4.3 s** | **37×** |
| whisper.cpp v1.9.2 | `ggml-large-v3-turbo-q5_0` @8t | not scored | ~167 s est. | 0.5× |

Anchors: `NameError` `Python` `open` `bug` `字符串` `报错` `变量`.

| anchor | small-q8 | medium | SenseVoice | Paraformer |
|---|---|---|---|---|
| `NameError` | `name arrow` ✗ | `Name Error` ✓* | `name error` ✓* | **`nameerror`** ✓ |
| `Python` | `拍摄` ✗ | ✓ | ✓ | ✓ |
| `open` | ✓ | ✓ | ✓ | ✓ |
| `bug` | ✓ | ✓ | ✓ | ✓ |
| `字符串` | `字服穿` ✗ | `字符穿` ✗ | ✓ | ✓ |
| `报错` | `抱错` ✗ | `暴错` ✗ | ✓ | ✓ |
| `变量` | `辨量` ✗ | ✓ | ✓ | ✓ |

\* only after whitespace stripping.

**Paraformer is the only engine that emits `nameerror` as one token**, so it matches the canonical
form without any normalization. Everything else needs D12.

## Timestamps: neither FunASR model has its own

`--srt` without `--vad` yields **one cue spanning the entire input** — for both SenseVoice and
Paraformer. This was measured, not assumed:

```
paraformer --srt (no VAD):  cues: 1
00:00:00,000 --> 00:02:40,775
欢迎收看编程八点等学编程由我再别害怕…
```

An external review claimed Paraformer carries token-level timestamps that remove the VAD
dependency. **That claim is false for this runtime.** Text quality also degrades badly without VAD
(`编程八点等` for 八点档, `用函函函数打开开点p量内错`, doubled characters throughout).

So cue granularity = `fsmn-vad` segment granularity, for both models.

## `--vad-maxseg` works and is free, but it cuts words

| setting | cues | P50 | P90 | max | wall |
|---|---|---|---|---|---|
| default (30 s) | 32 | — | — | **15.6 s** | 4.7 s |
| `--vad-maxseg 12000` | 34 | 2.8 s | 10.2 s | 12.0 s | 4.8 s |
| `--vad-maxseg 8000` | 35 | 2.8 s | 8.0 s | 8.0 s | 4.7 s |

Max segment drops to 8 s at zero wall-time cost. But it is a blunt cut:

```
12000: …就会出现报  /  错,现在我把它改正一下
 8000: …以字符串形式传  /  入如果没有用引号标注
```

Splitting `报/错` and `传/入` across cues damages exactly the text a search would match on.

## Hallucination on silence

All three engines invent text in the quiet stretches. SenseVoice produced `いな`, `He.`, `Yeah.`,
`T you what.`; Paraformer produced `那我们采访一下吗`, `你那个`, `我没人`; Whisper produced nothing
there in these runs. This is not a differentiator by itself, but any pipeline needs a filter.

## Cold-stack test: SenseVoice loses on consistency

The NameError episode only exercised four common English terms. A second real sample was needed:
Bilibili `av371304916`, a TypeScript course, episodes p04 / p05 / p11 (201 s, 512 s, 369 s).

### Speed is a tie

| episode | audio | SenseVoice | Paraformer |
|---|---|---|---|
| p04 | 201 s | 7.6 s | 7.4 s |
| p05 | 512 s | 18.8 s | 18.0 s |
| p11 | 369 s | 13.7 s | 13.3 s |

Both ~27x realtime. Speed does not separate them.

### `TypeScript`: 13 mentions, 2/13 vs 13/13

| engine | variants observed | correct |
|---|---|---|
| SenseVoice | `tscript`(6) `typepescript`(4) `typescript`(2) `tpescript`(1) | **2/13** |
| **Paraformer** | `typescript`(13) `ellotypescript`(1) | **13/13** |

`ellotypescript` is "hello typescript" run together — not an error. So Paraformer is effectively 13/13.

**This is the part that matters more than accuracy: consistency.** SenseVoice renders the same word
four different ways across three episodes. A search for `typescript` finds 2 of 13 mentions. A search
for any single misspelling finds at most 6. Paraformer needs one search.

Per-episode, the difference is visible immediately:

```
sensevoice p04:  typepescript / tpescript / tscript / typescript
paraformer p04:  typescript only
```

### `JS` -> `GS`: both fail identically

| engine | `gs` forms | `js` forms |
|---|---|---|
| SenseVoice | 25 | 3 |
| Paraformer | 25 | 3 |

Exactly equal. The speaker pronounces "JS" with a hard G, so this is a source-audio problem, not a
model problem. No engine choice fixes it; a `gs`->`js` correction entry does (and it satisfies D14's
rule, since `gs` is not a Chinese word).

### Vocabulary coverage

Checking ten terms a TypeScript course should say:

| engine | found | absent |
|---|---|---|
| SenseVoice | 6/10 | `enum` `interface` `boolean` `string` |
| Paraformer | 7/10 | `enum` `interface` `boolean` |

Both miss `enum` / `interface` / `boolean`; Paraformer additionally gets `string`. Neither was asked to
recognize those in a way that produced the English spelling.

## Follow-up verification (same day)

Three claims from the review round were checked against the audio instead of accepted.

### 1. `TypeScript` totals, all three episodes

```
SenseVoice:  tscript(8) typepescript(4) typescript(2) tpescript(1)   -> 2/15 correct
Paraformer:  typescript(14) hellotypescript(1) ellotypescript(1)      -> 15/15 correct
```

`hello`/`ello` prefixes are "hello typescript" run together, not misspellings. In episode p05 the
gap is starkest: SenseVoice never produces `typescript` even once (`tscript` twice), while Paraformer
produces it correctly both times it is said.

### 2. The `enum` / `interface` / `boolean` gap was a test bug, not a model bug

An earlier revision reported Paraformer at 7/10 and SenseVoice at 6/10 on ten expected TypeScript
terms. Checking the audio directly: **neither engine contains `enum`, `interface` or `boolean` anywhere
in these three episodes**, so the speaker never said them — p04 is "install the compiler", p05 is
"compile and run", p11 is "type inference". Those terms were never in the sample.

The review raised a real mechanism worth knowing: Paraformer's CIF integrator can drop a word
entirely rather than misspell it when the accumulated alpha never reaches the emission threshold,
which would look identical to "the speaker did not say it" in the transcript. **That hypothesis is not
supported or refuted by this sample** — it needs an episode that actually discusses `enum`.

### 3. SenseVoice's Chinese advantage does not generalize

On the TypeScript episodes, Chinese-word recall is **identical**:

| engine | anchors | missed |
|---|---|---|
| SenseVoice | 6/7 | `作用域` |
| Paraformer | 6/7 | `作用域` |

(`作用域` is absent from both because nobody discusses scope in these episodes.)

SenseVoice's advantage was real on the NameError episode — it fixed `字符串` and `报错` where Whisper
failed — but it is specific to that exception-tutorial vocabulary, not a general Chinese edge. This
weakens the "must have a high-coverage Chinese correction table" argument for choosing SenseVoice:
on general technical speech the two engines are level.

## Verdict change

D13 originally chose SenseVoice on the strength of the NameError episode. **This sample reverses
that**: on a code-heavy episode Paraformer is faster (marginally), covers more vocabulary, and is
radically more consistent on the single most important term in the video.

SenseVoice's advantage was on Chinese word errors (`字符串`, `报错`), which a correction table handles
cheaply and safely (D14). Paraformer's advantage is on English identifier spelling, which a correction
table cannot fix without enumerating every library name in existence.

**Identifiers are the thing that cannot be repaired downstream. That decides it.**

## Consequence for the patch whitelist

P1–P4 in the design notes (historical; not kept in this repo) all modify `whisper.js`, which assumes whisper-cli is the engine. Switching to
FunASR is an engine swap, not four line edits. Three ways, none free:

1. **Shim binary** named `whisper-cli.exe` that accepts whisper's argv and emits a VTT. Keeps R8
   intact; costs a translation layer whose contract can drift from both sides.
2. **Patch `whisper.js`** to spawn the FunASR binary. Honest runtime, but exceeds the four-line
   whitelist and needs a re-review.
3. **Run both** — Whisper for timing, FunASR for text, then align. Two models, two passes, and the
   alignment is the hard part.

## Open

- One episode, one speaker. Three more episodes are downloaded and unscored.
- Turbo never scored on real audio — its 0.5× realtime on synthetic suggests it is out on cost alone.
- Whether seg-cut damage matters depends on the retrieval layer: if search normalizes and matches
  substrings, a cue boundary in the middle of a word only affects the *quoted* span, not the match.
