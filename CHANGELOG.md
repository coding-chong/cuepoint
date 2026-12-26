# Changelog

All notable changes to this project are recorded here. The format loosely follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] — 2026-12-27

First public-ready cut.

### Added
- Transcript-first video evidence MCP server (13 tools): ingest, timeline, transcript,
  hybrid search (FTS5 trigram + dense vectors), exact-frame peek/crop, contact sheets,
  shot lists, library maintenance.
- FunASR Paraformer ASR adapter (CPU, no Python sidecar); segment cap 12 s.
- Chinese retrieval: FTS5 trigram over normalized text + `Xenova/bge-small-zh-v1.5` vectors,
  reciprocal-rank fusion, content-term gate.
- `sample_frames` contact sheet (stamped timestamps, `-ss` before `-i`).
- `list_shots` camera-cut navigation (cached cut table, burst merging).
- `peek_frame` / `crop_region` exact extraction when no keyframe is within 15 s; served
  image dimensions read from the JPEG SOF.
- Data root `CUEPOINT_DATA_DIR` (default `~/cuepoint-data`); `VCM_CACHE_DIR` still wins.
- 27 runtime invariants (`scripts/check-runtime.mjs`), store alignment check, 94 tests.

### Fixed
- `search_videos` description no longer breaks mid-sentence.
- Tool descriptions and dimension metadata now match what is actually served.
- Tests no longer depend on `%APPDATA%`.

### Changed
- Runtime ejected from `@smallthinkingmachines/video-context-mcp` 0.8.0 into `runtime/`.
- Server name in MCP handshake is now `cuepoint`; version `0.1.0`.
