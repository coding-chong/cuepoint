# runtime/

The ejected runtime from `@smallthinkingmachines/video-context-mcp@0.8.0`.

## Why this exists

The project lived in the global npm package's `dist/` for a while: 15 patches applied to
compiled JavaScript with no TypeScript source, no type checking, and no way to see what had
changed without diffing against a backup. Every edit needed a `dsh` restart to take effect
because Node caches modules.

Two specific failures came from not owning this code:

- `env.remoteHost` was never set, so `huggingface.co` being unreachable meant the embedding
  model silently never downloaded and semantic search ran zero times.
- `defaultArtifactPath` appended a revision directory that transformers.js omits for `main`,
  so a byte-perfect model file failed an integrity check.

Neither was reachable by reading the diff of a file nobody had read.

## Layout

The tracked `runtime/` tree holds 47 files (about 890 KB), including `node_modules`-free source, vendor bundles and the lockfile. The upstream `dist/` also shipped 34
`.d.ts`, 34 `.d.ts.map` and 34 `.js.map` files (279 KB) — type declarations and source maps
for a build we do not compile. They are not source and are not carried over.

## Provenance

| commit | contents |
|---|---|
| 1 | the pristine upstream 0.8.0 build, unmodified |
| 2 | the same tree with this project's patches applied |

Everything since then is in the normal git history (21 commits touching `runtime/`). `git diff`
between the first two is still the complete, auditable list of what the eject changed; later
commits carry the follow-up work.

## Not yet pruned

Everything upstream shipped is still present. Some of it is dead for this project (the
`yt-dlp` download path if only local files are used, and a few of the thirteen MCP tools).
Pruning is deliberate follow-up work, not something to do blind during a move.
