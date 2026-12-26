#!/usr/bin/env node
/**
 * Cross-store alignment: every SQLite segment must have exactly one vector, and vice versa.
 *
 * The two stores are written by different code paths against different engines. Nothing
 * enforces that they stay in step, and a mismatch is invisible: search reads vectors, the
 * transcript tool reads rows, so a drifted pair still returns plausible output — just from
 * the wrong passage. Counting rows is not enough either, because both sides can hold 143
 * while holding 143 *different* things.
 *
 * Run manually after any re-ingest:  node scripts/check-alignment.mjs [video_id]
 */

import { join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

/**
 * Compare the id sets from the two stores.
 *
 * Ids arrive as numbers from SQLite and as 'seg-<n>' strings from LanceDB, so both sides are
 * normalised to plain strings first. An earlier version of this comparison reported 143 false
 * mismatches purely because a Set of numbers was probed with string keys.
 */
export function compareIds(segmentIds, vectorIds) {
  const normSeg = new Set(segmentIds.map((v) => String(v)));
  const normVec = new Set(vectorIds.map((v) => String(v).replace(/^seg-/, '')));
  const onlyInSqlite = [...normSeg].filter((id) => !normVec.has(id)).sort();
  const onlyInVectors = [...normVec].filter((id) => !normSeg.has(id)).sort();
  return {
    aligned: onlyInSqlite.length === 0 && onlyInVectors.length === 0,
    onlyInSqlite,
    onlyInVectors,
    sqliteCount: normSeg.size,
    vectorCount: normVec.size,
  };
}

async function main() {
  // These live in runtime/node_modules, not at the repo root; resolve from there so the
  // check works no matter where it is invoked from.
  const { createRequire } = await import('node:module');
  const requireFromRuntime = createRequire(join(ROOT, 'runtime', 'package.json'));
  const Database = requireFromRuntime('better-sqlite3');
  const lancedb = await import(pathToFileURL(requireFromRuntime.resolve('@lancedb/lancedb')).href);
  const { loadConfig } = await import('../runtime/config.js');
  // VCM_CACHE_DIR wins when set. Otherwise try the documented data root before the old
  // in-checkout location, because the store no longer lives in the repo — and a silent
  // fallback to an empty directory would report a perfectly aligned empty store.
  if (!process.env.VCM_CACHE_DIR) {
    const candidates = [
      join(process.env.CUEPOINT_DATA_DIR ?? join(homedir(), 'cuepoint-data'), 'cache'),
      join(ROOT, 'cache'),
    ];
    const found = candidates.find((d) => existsSync(join(d, 'index.sqlite')));
    if (found)
      process.env.VCM_CACHE_DIR = found;
    else
      throw new Error('no index.sqlite in any of:\n' + candidates.map((p) => '  ' + p).join('\n'));
  }
  const config = loadConfig();

  const db = new Database(join(config.cacheDir, 'index.sqlite'), { readonly: true });
  const ldb = await lancedb.connect(join(config.cacheDir, 'lancedb'));
  const table = await ldb.openTable('chunks');

  const videoId = process.argv[2];
  const videos = videoId
    ? [videoId]
    : db.prepare('SELECT id FROM videos').all().map((r) => r.id);

  let bad = 0;
  for (const vid of videos) {
    const segIds = db.prepare('SELECT id FROM segments WHERE video_id = ?').all(vid).map((r) => r.id);
    const rows = await table.query().where(`video_id = '${vid}'`).toArray();
    const vecIds = rows.filter((r) => r.kind === 'speech').map((r) => r.id);
    const res = compareIds(segIds, vecIds);
    console.log(`${res.aligned ? 'OK  ' : 'FAIL'} ${vid}  sqlite=${res.sqliteCount} vectors=${res.vectorCount}`);
    if (!res.aligned) {
      bad++;
      if (res.onlyInSqlite.length) console.log(`       ${res.onlyInSqlite.length} segment(s) have no vector: ${res.onlyInSqlite.slice(0, 8).join(',')}`);
      if (res.onlyInVectors.length) console.log(`       ${res.onlyInVectors.length} vector(s) have no segment: ${res.onlyInVectors.slice(0, 8).join(',')}`);
    }
  }
  db.close();
  if (bad > 0) {
    console.log(`\n${bad} of ${videos.length} video(s) drifted. Semantic hits would cite the wrong passages.`);
    process.exit(1);
  }
  console.log(`\nAll ${videos.length} video(s) aligned.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}