import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { loadConfig } from '../runtime/config.js';

/**
 * D34 says the data tree lives in CUEPOINT_DATA_DIR, but the runtime used to read only
 * VCM_CACHE_DIR. Setting the documented variable alone fell back to the old default under
 * the home directory, which has no store — an empty MCP. This locks the resolution order.
 */

test('CUEPOINT_DATA_DIR resolves to <root>/cache', () => {
  const dataRoot = join(tmpdir(), 'cuepoint-data');
  const cfg = loadConfig({ CUEPOINT_DATA_DIR: dataRoot });
  assert.equal(cfg.cacheDir, join(dataRoot, 'cache'));
});

test('VCM_CACHE_DIR still wins when both are set', () => {
  const dataRoot = join(tmpdir(), 'cuepoint-data');
  const cfg = loadConfig({ CUEPOINT_DATA_DIR: dataRoot, VCM_CACHE_DIR: join(tmpdir(), 'c') });
  assert.equal(cfg.cacheDir, join(tmpdir(), 'c'));
});

test('with neither set, the default is ~/cuepoint-data/cache', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.cacheDir, join(homedir(), 'cuepoint-data', 'cache'));
});
