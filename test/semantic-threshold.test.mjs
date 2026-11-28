import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCacheDir, missingStoreMessage } from './helpers/cache-dir.mjs';

/**
 * The semantic route must decline unrelated questions.
 *
 * A bare KNN always returns nearest neighbours, so asking this 30-minute anime-critique video
 * about braising pork still produced a confident-looking passage. The caller cannot tell that
 * from a real answer, which makes it worse than returning nothing.
 *
 * Measured bands on the real recording: genuine paraphrases bottom out at cosine 0.559 and
 * unrelated subjects top out at 0.454. These tests sit either side of the cut that was derived
 * from that gap, so they fail if the cutoff is removed or drifts across it.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ENTRY = join(ROOT, 'runtime', 'index.js');
const CACHE = resolveCacheDir();
const REAL_CACHE = CACHE.dir ?? join(ROOT, 'cache');
const HAS_INDEX = CACHE.dir !== null;

let child;
const pending = new Map();
let buf = '';
let nextId = 1;

function send(method, params) {
  const id = nextId++;
  const p = new Promise((resolve) => pending.set(id, resolve));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return p;
}
const call = (name, args) => send('tools/call', { name, arguments: args });
const text = (res) => res?.result?.content?.[0]?.text ?? '';

test('semantic search declines questions the video never addresses', async (t) => {
  if (!HAS_INDEX)
        return t.skip(missingStoreMessage(CACHE));
  child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    env: { ...process.env, VCM_CACHE_DIR: REAL_CACHE },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (c) => {
    buf += c.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && pending.has(msg.id)) { const r = pending.get(msg.id); pending.delete(msg.id); r(msg); }
    }
  });
  child.stderr.on('data', () => {});
  await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  try {
    // Topics this recording does not touch, chosen to have no literal overlap either.
    for (const q of ['红烧肉要炖多久才软烂', '如何给自行车换内胎']) {
      const body = text(await call('search_videos', { query: q, limit: 3 }));
      const hitCount = (body.match(/\[\d+:\d\d\]/g) ?? []).length;
      assert.equal(hitCount, 0, 'an unrelated query returned ' + hitCount + ' hits for ' + q + ': ' + body.slice(0, 200));
    }

    // And the route still works for a real question about the content.
    const body = text(await call('search_videos', { query: '这个作者有没有双标', limit: 3 }));
    assert.ok((body.match(/\[\d+:\d\d\]/g) ?? []).length > 0, 'a relevant query returned nothing: ' + body.slice(0, 200));
    assert.ok(!body.includes('semantic search unavailable'), 'semantic route is down');
  } finally {
    child.kill();
  }
});