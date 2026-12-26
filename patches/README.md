> **Historical / superseded (2026-12-27).** The code now lives in [`runtime/`](../runtime/README.md).
> References to `dist/`, `scripts/install-cjk-patch.mjs` and old test counts below describe the
> pre-eject workflow and are kept for the evidence they record, not as current procedure.

# Patches against video-context-mcp

The installed package is a build artifact: `dist/` holds compiled JS with no TypeScript
source available. Patches were therefore applied to `dist/` and tracked here.

> **This document is now background, not procedure.** The patched code was ejected into
> [`runtime/`](../runtime/README.md), so the code itself is the source of truth and there is
> nothing left to install. What remains valuable here is the evidence: for each patch, the
> measurement that showed the upstream behaviour was broken. That evidence is not reproducible
> from the diff, because the diff only shows what the fix was, not why it was needed.
>
> Superseded mechanics, kept only so older notes still parse: `scripts/install-cjk-patch.mjs`
> (marker check / apply / revert) was deleted with the eject. The equivalent today is
> `npm run runtime:check`, which asserts the invariants each patch was defending.

> **Status (2026-11-27): all three are present in `runtime/`.** P1 (Chinese OCR language) is in
> `runtime/pipeline/ocr.js`. OCR itself stays off by default per ADR D25.

| Patch | Target | Purpose | Applied? |
|---|---|---|---|
| P1 | `runtime/pipeline/ocr.js` | Make the Tesseract language configurable (default `chi_sim+eng`) — upstream hardcodes `'eng'` | **Yes** (OCR itself off by default, D25) |
| P2 | `runtime/pipeline/whisper.js`, `runtime/config.js`, plus new `runtime/funasr-adapter.js` | Dispatch to FunASR when the model is a `.gguf`; refuse the silent transformers fallback | **Yes** |
| P3 | `runtime/db.js`, `runtime/pipeline/ingest.js`, `runtime/tools/search-videos.js`, plus new `runtime/normalize.js` and `runtime/query-route.js` | Make keyword search work for Chinese (ADR D21/D22) | **Yes** |

## P3 — Chinese keyword search

### The defect

Both FTS5 tables were created `tokenize='porter unicode61'`. `unicode61` treats a run of
CJK characters as **one token**, so a transcript of `出现nameerror的第一种情况可能是字符串变量`
indexes as a single term. Measured against the project's own `better-sqlite3` (SQLite 3.53.2):

```
query '出现nameerror的第一种情况可能是字符串变量'  -> 1 hit   (the whole run)
query '字符串'                                    -> 0 hits
query '变量'                                      -> 0 hits
query 'nameerror'                                 -> 0 hits
query 'webpack'                                   -> 1 hit   (ASCII tokenises correctly)
```

English identifiers were searchable; Chinese was not. Two of the three ranked lists in
`search_videos` were dead for the primary use case.

### The change

| File | Change |
|---|---|
| `dist/normalize.js` **(new)** | `normalizeText`, `normalizeWithMap` (offset table), `escapeLike`, `hasCjk` |
| `dist/query-route.js` **(new)** | `Intl.Segmenter` routing: ≥3 chars to trigram, <3 to LIKE |
| `dist/db.js` | `text_norm` columns; both FTS tables to `tokenize='trigram'`; six triggers rewritten; `vcm_normalize` SQL function; migration 9 |
| `dist/pipeline/ingest.js` | Both INSERTs compute `text_norm` |
| `dist/tools/search-videos.js` | Routed FTS + LIKE queries, `snippet()` removed, JS highlighting, `RECALL = 60` |

### Why these specific choices

**Trigram, not a CJK tokenizer.** `trigram` ships with SQLite; no extension to build.

**The index holds normalized text, not raw text.** `LIKE` is ASCII-case-insensitive but
space-sensitive:

```
'NameError was thrown' LIKE '%nameerror%'  -> match
'Name Error was thrown' LIKE '%nameerror%' -> NO match
```

Indexing raw text would make trigram and LIKE disagree, defeating the normalization.

**The whole query is also sent to trigram.** `Intl.Segmenter` splits `字符串` into
`字符` + `串`; dropping the single character leaves only a fragment to highlight. Keeping the
whole phrase as an additional OR-ed term restores the full highlight.

**A natural-language question is never sent to trigram whole.** Trigram matches contiguous
substrings only:

```
row   : 异步调用的时候老是报错不知道怎么办
query : 怎么解决异步报错        -> trigram 0 hits (both keywords present, not contiguous)
```

**The LIKE path ranks by how many query terms a row contains, not by length.**
A short Chinese query has no trigram path at all — `怎么`, `解决`, `异步` are all under three
characters — so the entire result set comes from LIKE. Ordering that set by `length(text)`
looked reasonable (short rows tend to be definitions) until a long sentence carrying three of
the query words lost its place to short rows repeating one word. Measured with 300 filler rows
plus one target row:

```
ORDER BY length(text) ASC        -> target not in the returned 60
ORDER BY term-count DESC, len ASC -> target ranked first
```

The query now scores each row with `CASE WHEN text_norm LIKE ... THEN 1 ELSE 0` summed over
the terms, so a row matching three terms outranks a row matching one.

**`snippet()` had to go.** Trigram makes each token three characters, so `max_tokens = 14`
truncates `webpack` to `«webp»`; and the LIKE path cannot call `snippet()` at all, which
would have made the three ranked lists return differently shaped results.

### Where it lives now

In `runtime/`. The relevant files are `db.js` (schema, triggers, `text_norm`),
`pipeline/ingest.js` (writing `text_norm`), `tools/search-videos.js` (routing, ranking,
highlighting) and the two added modules `normalize.js` and `query-route.js`.

`npm run runtime:check` asserts the two invariants that would otherwise regress silently:
both FTS tables still use `trigram` over `text_norm`, and the single-character guard in
`query-route.js` is still present.

The script copies the two new modules and rewrites their `.mjs` import specifier. It does
**not** edit the three existing `dist/` files — `--check` only reports whether those edits are
present. Reapply them from the diffs below after an upstream upgrade.

### Rollback

`artifacts/vcm-dist-backup/` holds the pre-patch `dist/` (136 files, 507,046 bytes, verified
byte-identical at copy time). Restoring the directory reverts everything, including the
schema changes. Delete `dist/normalize.js` and `dist/query-route.js` afterwards.

An existing database does **not** need to be discarded: migration 9 adds the columns,
backfills `text_norm`, drops the two virtual tables and recreates them. It is idempotent —
a second open writes nothing.

### Verifying

```bash
node --test "test/*.test.mjs"   # 27 tests: unit + real-SQLite integration + migration
```

Then, over a live MCP connection:

```
search_videos "字符串"            -> hits, highlighted «字符串»
search_videos "变量"              -> hits (2-char path, LIKE)
search_videos "怎么解决异步报错"   -> hits (segmented, neither keyword contiguous)
search_videos "Name Error"        -> hits the same rows as "NameError"
```

## P1 — OCR language

`dist/pipeline/ocr.js:108` hardcodes `createWorker('eng', OEM.LSTM_ONLY, ...)`.

**Scope correction:** this only affects the **wasm** backend. The native path
(`ocrNative`, `ocr.js:83-96`) shells out to `tesseract` and takes the language from the
binary's own configuration, never reading that string. On this machine `tesseract` is not on
PATH and `VCM_TESSERACT_BIN` is unset, so `ocrFrame` (`ocr.js:160-170`) resolves to wasm and
the patch does take effect.

## P2 — ASR engine

`dist/pipeline/whisper.js` built whisper-cli's argv. The engine is now FunASR Paraformer
(ADR D13), which accepts none of those flags.

### How the two engines coexist

The dispatch keys on **model format**, not on a new config variable:

```js
if (modelPath.toLowerCase().endsWith('.gguf')) { /* FunASR */ }
else { /* whisper.cpp, unchanged */ }
```

`config.js` and the `ingest_video` tool signature are untouched, which is what R8 asked for.
Two settings were added to config for the VAD pass: `VCM_FUNASR_VAD` and
`VCM_FUNASR_VAD_MAXSEG` (default 30000 ms).

### The three measured facts this had to honour

**1. FunASR writes SRT to stdout; `transcribeToVtt` reads `${outBase}.vtt` from disk.**
The adapter captures stdout to a file, converts, and writes the VTT before resolving — the
caller reads it synchronously the instant the promise settles.

**2. FunASR timestamps use a comma; `vtt.js:6` requires a period.**
Measured: piping FunASR's SRT straight into `parseVtt` returns **0 cues and throws nothing**.
A whole video would ingest "successfully" with an empty transcript. `srtToVtt` rewrites the
comma and prepends the `WEBVTT` header.

**3. `nativeWhisperAvailable` probes with `--help`, which cannot detect an engine swap.**
It answers "is this installed", never "does it accept this argv". The adapter therefore
validates its own argv against a compiled-in allowlist before spawning, and `assertFunAsrModel`
rejects a non-`.gguf` model by name rather than letting the binary fail on format later.

### The silent fallback is gone

`transcribeToVtt` used to fall back to `transcribeTransformers` running
`Xenova/whisper-base.en` when no native engine was available. That is an English-only model
producing plausible-looking output for Chinese audio with no error. It now throws
`BINARY_MISSING` with the variable to set. This is the mechanism ADR D7 was actually about:
if the engine is missing, say so.

### Applying

In `runtime/`. `funasr-adapter.js` sits alongside the other modules and `whisper.js`
dispatches to it on a `.gguf` model. `runtime:check` asserts the dispatch is still wired;
the previous note about unscripted edits no longer applies, because there are no edits —
`assertFunAsrModel` marker is present.

### Verifying

```bash
npm test                                    # 35 tests, including a real 6-second FunASR run
```

End to end through the patched package, on a 160.8 s recording:

```
transcribeToVtt -> 6.2 s, WEBVTT -> 31 cues -> 5 merged segments
anchors 字符串 and nameerror both present
```
