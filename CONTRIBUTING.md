# Contributing to cuepoint

Thanks for taking a look.

## Setup

Follow the [Quickstart](README.md#quickstart-from-a-fresh-clone). In short:

```powershell
npm run runtime:install
npm run tools:fetch        # ffmpeg/ffprobe, yt-dlp, FunASR binary, GGUF models
npm test                   # unit tests; store-dependent tests skip without data
npm run runtime:check      # 27 runtime invariants
```

## Pull requests

- Keep changes small and explain the measurement or failure that motivated them.
- Run `npm test` and `npm run runtime:check` before opening a PR.
- New runtime behaviour should get an invariant in `scripts/check-runtime.mjs` when
  it is a contract that would be silently broken by a refactor.
- The runtime under `runtime/` is ejected upstream code; mention in the PR if a
  change touches it and why.

## Reporting bugs

Include: OS + Node version, the exact command, expected vs actual, and any relevant
tool output. For retrieval/quality issues, a short transcript excerpt is far more
useful than a paraphrase.
