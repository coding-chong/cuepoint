# SenseVoice measured on real human audio

Same episode as the Whisper comparison (`docs/asr-benchmark.md`): Bilibili `av736160668` p02,
NameError tutorial, 160.8 s, 16 kHz mono. FunASR runtime **`runtime-llamacpp-v0.2.6`**, Windows x64
AVX2 build, `sensevoice-small-q8.gguf` (242 MB) + `fsmn-vad.gguf` (1.6 MB). No Python at runtime.

## Headline

| | small-q8_0 | medium-q5_0 | **SenseVoice q8 + VAD** |
|---|---|---|---|
| wall (160.8 s audio) | 14.6 s | 53.8 s | **4.7 s** |
| realtime factor | 11× | 3× | **34×** |
| `Python` | `拍摄` ✗ | `Python` ✓ | `python` ✓ |
| `NameError` | `name arrow` ✗ | `Name Error` ✓* | `name error` ✓* |
| `变量` | `辨量` ✗ | `变量` ✓ | `变量` ✓ |
| `字符串` | `字服穿` ✗ | `字符穿` ✗ | **`字符串`** ✓ |
| `报错` | `抱错` ✗ | `暴错` ✗ | **`报错`** ✓ |
| `open` | ✓ | ✓ | ✓ |
| `bug` | ✓ | ✓ | ✓ |
| normalized anchors | 2/5 | 4/5 | **5/5** |

\* after whitespace stripping, see ADR D12.

SenseVoice fixes the two Chinese-word errors (`字符串`, `报错`) that **neither** Whisper size could
recover, at 11× the speed of medium. On this sample it is not close.

## The timestamp problem is real, and it has a dial

`--srt` without `--vad` emits one entry spanning the whole input — confirmed by the runtime README
("Without segmentation, SenseVoiceSmall and Paraformer emit one entry spanning the input"). So
cue boundaries are entirely whatever `fsmn-vad` produces.

Measured segment lengths on this sample:

| setting | cues | P50 | P90 | max | wall |
|---|---|---|---|---|---|
| default (30 s cap) | 32 | — | — | **15.6 s** | 4.7 s |
| `--vad-maxseg 12000` | 34 | 2.8 s | 10.2 s | 12.0 s | 4.8 s |
| `--vad-maxseg 8000` | 35 | 2.8 s | 8.0 s | 8.0 s | 4.7 s |

`--vad-maxseg` exists in the CLI and is essentially free: max drops 15.6 s → 8.0 s with no wall-time
change and only 3 more cues.

But **it cuts mid-word**. At 12000 the text splits `…就会出现报` / `错,现在我把它改正一下`. At 8000 it
splits `…以字符串形式传` / `入如果没有用引号标注`. A shorter max is a blunter knife, not a finer one.

## This changes what the whitelist can be

P1–P4 in the design notes (historical; not kept in this repo) all live inside `whisper.js` — they assume whisper-cli is the engine. Using
SenseVoice means replacing the ASR backend, not patching four lines. Options, none free:

1. **Wrapper binary** named `whisper-cli.exe` that translates argv and synthesizes a VTT. Keeps
   `whisper.js` untouched (R8 intact) at the cost of a translation layer and an argv contract that
   can drift.
2. **Patch `whisper.js`** to spawn a different binary. Cleaner runtime, but blows past the four-line
   whitelist and needs a re-review.
3. **Post-process** — keep Whisper for timestamps, run SenseVoice separately for text, align. Two
   models, two passes, and the alignment is the hard part.

Also note SenseVoice hallucinates on silence: this run produced `いな`, `He.`, `Yeah.`, `T you what.`
in the quiet stretches. Whisper's VAD has the same failure mode, so this is not a regression — but it
means a downstream filter is needed regardless of engine.

## Open

- Paraformer: reported to carry its own token timestamps, which would remove the VAD dependency
  entirely. The same README says Paraformer also needs `--vad` for `--srt`, so the claim needs
  testing rather than trusting.
- Whether `--vad-maxseg` cut points can be avoided by aligning to the nearest scene change instead,
  which is the framing-understanding task's job anyway.
- One episode, one speaker, one topic. Three more episodes are downloaded and not yet scored.
