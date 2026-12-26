import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { loadConfig } from '../runtime/config.js';

/**
 * D34 says the data tree lives in CUEPOINT_DATA_DIR, but the runtime used to read only
 * VCM_CACHE_DIR. Setting the documented variable alone fell back to the old default under
 * the home directory, which has no store — an empty MCP. This locks the resolution order.
 */

test('CUEPOINT_DATA_DIR resolves to <root>/cache', () => {
  const cfg = loadConfig({ CUEPOINT_DATA_DIR: 'D:\\cuepoint-data' });
  assert.equal(cfg.cacheDir, join('D:\\cuepoint-data', 'cache'));
});

test('VCM_CACHE_DIR still wins when both are set', () => {
  const cfg = loadConfig({ CUEPOINT_DATA_DIR: 'D:\\cuepoint-data', VCM_CACHE_DIR: 'X:\\c' });
  assert.equal(cfg.cacheDir, 'X:\\c');
});

test('with neither set, the old default is untouched', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.cacheDir, join(homedir(), '.cache', 'video-context-mcp'));
});
