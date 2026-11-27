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

Only runtime `.js` files are here (37 files, 245 KB). The upstream `dist/` also shipped 34
`.d.ts`, 34 `.d.ts.map` and 34 `.js.map` files (279 KB) — type declarations and source maps
for a build we do not compile. They are not source and are not carried over.

## Provenance

| commit | contents |
|---|---|
| 1 | the pristine upstream 0.8.0 build, unmodified |
| 2 | the same tree with this project's patches applied |

`git diff` between them is the complete, auditable list of what this project changed. That
was impossible while the code lived in `node_modules`.

## Not yet pruned

Everything upstream shipped is still present. Some of it is dead for this project (the
`yt-dlp` download path if only local files are used, several of the eleven MCP tools). Pruning
is deliberate follow-up work, listed in `.trellis/tasks/`, not something to do blind during a
move.
