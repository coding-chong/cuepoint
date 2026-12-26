> **Historical / superseded (2026-12-27).** This page describes the earlier workflow of
> installing the upstream `@smallthinkingmachines/video-context-mcp` npm package. The code is now
> in [`runtime/`](../runtime/README.md); see the root README Quickstart for current steps.

# Windows toolchain findings (measured 2026-11-25)

Hard-won facts from getting `video-context-mcp` (v0.8.0) to accept a locally supplied ffmpeg/ffprobe on a machine with a slow GitHub link.

## 1. The server validates the ffmpeg **version string** against a pinned constant

`dist/runtime/manifest.js`:

```js
const FF_VERSION = '8.1.2';
const windowsFfmpeg = {
  id: `ffmpeg-${FF_VERSION}-win32-x64`,
  url: `https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-${FF_VERSION}-essentials_build.zip`,
  ...
  versionPattern: `version ${FF_VERSION.replaceAll('.', '\\.')}`,
};
```

`healthCheck()` runs `ffmpeg -version` and rejects anything whose output does not match `version 8\.1\.2`:

```js
if (executable.versionPattern && !new RegExp(executable.versionPattern, 'i').test(output)) {
  throw new Error('reported an unexpected version');
}
```

**Consequence.** A perfectly working ffmpeg 9.x or a git master build (e.g. `N-129267-g9ec5cf1aac`) is reported as `invalid` with the misleading message *"the version/capability check did not complete successfully"*. The binary is fine; only the version string is wrong.

**The pin only governs `doctor`, not ingestion.** Two different code paths:

| Path | Function | Version check |
|---|---|---|
| `doctor` / `setup` | `doctorTool()` | uses the pinned `versionPattern` |
| actual ingest | `ensureTool()` → `resolveExternal()` | `healthCheck(path, { versionArgs, versionPattern: '' })` — **no check** |

Verified by calling `ensureTools(['ffmpeg','ffprobe'])` with `VCM_FFMPEG_BIN` pointed at a 2026 git-master build (`N-129267`): it returns the paths unchanged. So an off-version ffmpeg still ingests fine; the only casualty is a red `doctor`.

That matters because it means the pin is a **reporting** bug, not a runtime contract — which changes the fix from "hunt the exact version" to "either accept a red doctor or patch one regex".

**Workaround that works:** provide exactly the pinned version, i.e. ffmpeg **8.1.2** essentials build. Verified end to end:

```
$env:VCM_FFMPEG_BIN  = tools\bin\ffmpeg.exe    # 8.1.2-essentials_build
$env:VCM_FFPROBE_BIN = tools\bin\ffprobe.exe
$env:VCM_YTDLP_BIN   = tools\bin\yt-dlp.exe    # 2026.06.09
video-context-mcp doctor --json   ->  "ready": true
```

All three must be overridden; leaving any one on `managed` makes `ready` false and hangs provisioning.

## 2. gyan.dev is effectively unreachable from this network

| Source | Measured |
|---|---|
| `gyan.dev/.../ffmpeg-release-essentials.zip` direct | ~7 KB/s (0.09 MB in 12s) |
| same, through local proxy | ~24 KB/s |
| `ffmpeg-8.1.2-essentials_build.zip` from gyan.dev via proxy | **HTTP 404** — the versioned package path is gone once a newer release ships |
| GitHub releases (GyanD/codexffmpeg) direct | ~16 KB/s |
| same, via `gh-proxy.com` | ~52 KB/s–17 MB/s depending on chunk |
| `codeload`/`npm registry`/`hf-mirror.com` | fast (~1 MB/s+) |

**Working download for the pinned build:**

```powershell
curl.exe -L --retry 10 --retry-all-errors -o ff812.zip `
  "https://gh-proxy.com/https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-essentials_build.zip"
```

## 3. Node's fetch ignores the system proxy

`video-context-mcp setup` uses Node's own HTTP client. On a machine with a system HTTP proxy:

```powershell
$env:HTTP_PROXY  = 'http://127.0.0.1:<port>'
$env:HTTPS_PROXY = 'http://127.0.0.1:<port>'
$env:NODE_USE_ENV_PROXY = '1'
```

Without `NODE_USE_ENV_PROXY=1`, provisioning sits at 0–10% indefinitely and looks like a hang. Even with it, a large asset over this link is minutes-to-never.

## 4. npm 11 silently skips postinstall

```
npm warn allow-scripts   onnxruntime-node@1.21.0 (postinstall: node ./script/install)
npm warn allow-scripts   better-sqlite3@12.11.1 (install: prebuild-install || node-gyp rebuild --release)
```

Exit code is 0, but `onnxruntime-node` never fetches its native binding. Verify:

```powershell
Get-ChildItem "$env:APPDATA\npm\node_modules\@smallthinkingmachines\video-context-mcp\node_modules\onnxruntime-node\bin" -Directory
# must contain: napi-v3, and under it win32/
```

Fix: reinstall with `--allow-scripts=better-sqlite3,onnxruntime-node,tesseract.js`.

## 5. npmmirror lacks the tarball

`registry=https://registry.npmmirror.com` returns 404 for `@smallthinkingmachines/video-context-mcp@0.8.0` even though `npm view` lists the version. Install with `--registry=https://registry.npmjs.org`.

## 6. `-l auto` and OCR language are hardcoded

`dist/pipeline/whisper.js` pushes `-l auto`; `dist/pipeline/ocr.js` calls `createWorker('eng', ...)`. Neither is configurable by environment variable, which is why this project carries a two-line patch policy (see `patches/README.md`).
