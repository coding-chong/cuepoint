# Patches against video-context-mcp

Two localized changes only. Everything else goes through environment variables or an outer wrapper.

| Patch | Target | Purpose |
|---|---|---|
| P1 | `src/pipeline/ocr.ts` | Make Tesseract language configurable (default `chi_sim+eng`) — upstream hardcodes `eng` |
| P2 | `src/pipeline/whisper.ts` | Make ASR language explicit (default `zh`) — upstream hardcodes `-l auto` |

## Why not patch frame size

Upstream already stores frames as JPEG with `STORE_WIDTH = 1280`. Re-verify after every upgrade:

```bash
grep -n "STORE_WIDTH" node_modules/@smallthinkingmachines/video-context-mcp/dist/**/*.js
```

## Applying

Keep each change as a `.patch` file next to this README so an upstream bump is a replay, not a re-discovery:

```bash
git -C <upstream checkout> apply ../patches/P1-ocr-language.patch
```

## Rollback

Revert the single line. No data migration is involved: OCR language and ASR language only affect new ingests.
