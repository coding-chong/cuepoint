import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareIds } from '../scripts/check-alignment.mjs';

/**
 * The alignment checker must actually reject drift, not just count rows.
 *
 * Equal counts are the trap: both stores can hold 143 entries while holding 143 different
 * ones, and nothing else in the system would notice. Search reads vectors, the transcript
 * tool reads rows, so a crossed pair still produces plausible output from the wrong passage.
 */

test('identical ids align, despite the prefix difference', () => {
  // SQLite hands back numbers, LanceDB hands back 'seg-<n>' strings.
  const res = compareIds([55, 56, 57], ['seg-55', 'seg-56', 'seg-57']);
  assert.equal(res.aligned, true);
});

test('a missing vector is drift even when the counts look close', () => {
  const res = compareIds([55, 56, 57], ['seg-55', 'seg-56']);
  assert.equal(res.aligned, false);
  assert.deepEqual(res.onlyInSqlite, ['57']);
  assert.equal(res.sqliteCount, 3);
  assert.equal(res.vectorCount, 2);
});

test('same count, different ids, is drift', () => {
  const res = compareIds([55, 56, 57], ['seg-55', 'seg-56', 'seg-58']);
  assert.equal(res.aligned, false);
  assert.deepEqual(res.onlyInSqlite, ['57']);
  assert.deepEqual(res.onlyInVectors, ['58']);
  assert.equal(res.sqliteCount, res.vectorCount, 'counts are equal, which is why counting is not enough');
});

test('a stale vector left behind by a re-ingest is drift', () => {
  // Re-ingesting shifts ids upward; an old generation still present means both generations
  // are in the table and a search can cite a segment that no longer exists.
  const res = compareIds([80, 81], ['seg-55', 'seg-56', 'seg-80', 'seg-81']);
  assert.equal(res.aligned, false);
  assert.deepEqual(res.onlyInVectors, ['55', '56']);
});

test('oriented both ways', () => {
  const res = compareIds([], ['seg-1']);
  assert.equal(res.aligned, false);
  assert.deepEqual(res.onlyInVectors, ['1']);
});
test('the real store is aligned', async (t) => {
  const { existsSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { execFileSync } = await import('node:child_process');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  // The store no longer lives in the checkout, so the old join(root,'cache') silently
  // skipped this test the moment the data moved.
  const { resolveCacheDir, missingStoreMessage } = await import('./helpers/cache-dir.mjs');
  const resolved = resolveCacheDir();
  if (!resolved.dir) return t.skip(missingStoreMessage(resolved));
  // Runs the checker, which exits non-zero on drift. Counting rows would not catch a
  // same-size crossed pair, so this asserts on ids rather than counts.
  assert.doesNotThrow(() => {
    execFileSync(process.execPath, [join(root, 'scripts', 'check-alignment.mjs')], {
      cwd: root,
      env: { ...process.env, VCM_CACHE_DIR: resolved.dir },
      stdio: 'pipe',
      timeout: 120000,
    });
  }, 'the two stores have drifted apart');
});