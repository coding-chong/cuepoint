import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { resolveFramePath } from '../runtime/pipeline/frames.js';

/**
 * Frame paths used to be stored absolute, which made the cache impossible to move: after
 * relocating the checkout, all 69 frame rows pointed at a directory that no longer existed.
 * Search and transcript kept working, so nothing looked wrong until a frame was requested and
 * peek_frame failed with ENOENT. These tests pin the resolution rule so a future write cannot
 * quietly reintroduce an absolute path.
 */

const config = { cacheDir: join('C:', 'cache-root') };

test('a relative path is rooted at the cache dir', () => {
  const resolved = resolveFramePath(config, 'vid-1/frames/000000000.jpg');
  assert.equal(resolved, join(config.cacheDir, 'vid-1/frames/000000000.jpg'));
});

test('an absolute path is passed through unchanged', () => {
  // Legacy rows from a store written before the fix. Re-rooting them would be a guess, and a
  // wrong guess serves the wrong image; a missing file is the honest outcome.
  // resolve() rather than join('D:', ...) so the path is absolute on every platform.
  const abs = resolve('old-place', 'cache', 'vid-1', 'frames', '000000000.jpg');
  assert.equal(resolveFramePath(config, abs), abs);
});

test('the cache dir is not applied twice', () => {
  const resolved = resolveFramePath(config, 'vid-1/frames/a.jpg');
  assert.ok(!resolved.includes(join('cache-root', 'cache-root')));
});

test('a missing path is returned as-is rather than turned into the cache dir', () => {
  assert.equal(resolveFramePath(config, undefined), undefined);
  assert.equal(resolveFramePath(config, ''), '');
});