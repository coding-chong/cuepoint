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

## Consequence for the patch whitelist

P1–P4 in `design.md` all modify `whisper.js`, which assumes whisper-cli is the engine. Switching to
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
