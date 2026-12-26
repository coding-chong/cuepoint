import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCacheDir, resolveDataRoot, missingStoreMessage } from './helpers/cache-dir.mjs';

/**
 * End-to-end test through a real MCP stdio process.
 *
 * Two failures in this project were invisible to unit tests and only appeared once the server
 * was actually started:
 *
 *   - vendor/ was left out of the ejected tree, so transformers.js could not be imported and
 *     semantic search degraded to literal matching
 *   - after that was fixed, the specifier '../../vendor/...' still resolved one directory too
 *     high, because dropping the dist/ level moved it
 *
 * Both times the only symptom was the string 'semantic search unavailable' buried in a result.
 * Every other tool kept working, so nothing looked broken. That is why this test asserts on the
 * ABSENCE of that string: a future packaging or path regression fails here instead of quietly
 * degrading the product.
 *
 * One shared read-only process, not one per case: the native modules (better-sqlite3, lancedb,
 * onnxruntime) take seconds to load, and read-only calls cannot contaminate each other. Write
 * paths need a temp directory and belong in-process, not here.
 *
 * The cache under test is the real one, opened read-only. An earlier version pointed this at an
 * empty temp directory, which made the suite pass even with vendor/ deleted: with no stored
 * vectors, search_videos never reaches the embedding code at all, so the assertion on
 * 'semantic search unavailable' was checking a path that never ran. A test that cannot fail is
 * not a test.
 *
 * The suite therefore requires an ingested index. When it is absent the tests SKIP with a
 * message rather than passing, because a green suite that exercised nothing is the exact
 * failure this file exists to prevent.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ENTRY = join(ROOT, 'runtime', 'index.js');
// The real index. When it is absent these tests skip rather than pass, because a green suite
// that exercised nothing is the exact failure this file exists to prevent.
const CACHE = resolveCacheDir();
const REAL_CACHE = CACHE.dir ?? join(ROOT, 'cache');
const HAS_INDEX = CACHE.dir !== null;

let child;
const pending = new Map();
let buf = '';
let stderr = '';
let nextId = 1;

function send(method, params) {
  const id = nextId++;
  const p = new Promise((resolve) => pending.set(id, resolve));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return p;
}

const call = (name, args) => send('tools/call', { name, arguments: args });
const text = (res) => res?.result?.content?.[0]?.text ?? '';

before(async () => {
  assert.ok(existsSync(ENTRY), 'runtime entry must exist');
  const dataRoot = resolveDataRoot();
  // Without a real store, point the server at a throwaway dir so it does not create
  // cache/ inside the checkout (which the no-data-inside-the-checkout invariant forbids).
  const spawnCache = HAS_INDEX ? REAL_CACHE : mkdtempSync(join(tmpdir(), 'cuepoint-e2e-'));
  const env = { ...process.env, VCM_CACHE_DIR: spawnCache };
  if (dataRoot.dir) {
    const ff = join(dataRoot.dir, 'tools', 'bin', 'ffmpeg.exe');
    if (existsSync(ff)) env.VCM_FFMPEG_BIN = ff;
  }
  child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    env,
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
  child.stderr.on('data', (c) => { stderr += c.toString(); if (stderr.length > 8000) stderr = stderr.slice(-8000); });
  await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
});

after(() => { child?.kill(); });

const ALL_TOOLS = [
  'ingest_video', 'get_ingest_status', 'get_video_timeline', 'get_transcript', 'search_videos',
  'peek_frame', 'crop_region', 'sample_frames', 'list_shots', 'list_videos', 'delete_video',
  'prune_cache', 'repair_embeddings',
];

test('the server starts and advertises all 13 tools', async () => {
  const res = await send('tools/list', {});
  const names = (res.result?.tools ?? []).map((t) => t.name).sort();
  assert.deepEqual(names, [...ALL_TOOLS].sort(),
    'tool surface changed; missing=' + ALL_TOOLS.filter((n) => !names.includes(n)).join(',') +
    ' extra=' + names.filter((n) => !ALL_TOOLS.includes(n)).join(','));
});

test('startup does not report an error on stderr', async () => {
  assert.ok(!/\bError\b/.test(stderr), 'stderr mentions an error: ' + stderr.slice(-400));
});

test('search does not silently degrade to literal-only matching', async (t) => {
  if (!HAS_INDEX) return t.skip(missingStoreMessage(CACHE));
  const body = text(await call('search_videos', { query: '角色塑造', limit: 3 }));
  assert.ok(
    !body.includes('semantic search unavailable'),
    'semantic search is unavailable - vendor/ is probably missing or a relative import moved: ' + body.slice(0, 300),
  );
});

test('a semantic query still reaches the store after eject', async (t) => {
  if (!HAS_INDEX) return t.skip(missingStoreMessage(CACHE));
  // Zero literal overlap with the stored transcript on purpose: literal matching cannot fake it.
  const body = text(await call('search_videos', { query: '这个作者有没有双标', limit: 2 }));
  assert.ok(body.length > 0, 'empty response');
  assert.ok(!body.includes('semantic search unavailable'), 'semantic route is down');
});

test('an invalid argument is rejected at the schema layer', async () => {
  // The real parameter is 'timestamp'; timestamp_seconds must not be silently accepted.
  const s = JSON.stringify(await call('peek_frame', { video_id: 'x', timestamp_seconds: 1 }));
  assert.ok(/invalid|required|expected|unrecognized/i.test(s), 'bad argument was accepted: ' + s.slice(0, 300));
});
test('list_shots answers with real data (a tool that never runs is not a tested tool)', async (t) => {
  if (!HAS_INDEX) return t.skip(missingStoreMessage(CACHE));
  const listed = await call('list_videos', {});
  const first = listed.result?.structuredContent?.videos?.[0];
  assert.ok(first, 'no video in the index: ' + text(listed).slice(0, 200));
  const res = await call('list_shots', { video_id: first.video_id, limit: 5 });
  const sc = res.result?.structuredContent;
  assert.equal(res.result?.isError, undefined, 'list_shots errored: ' + text(res).slice(0, 300));
  assert.ok(Array.isArray(sc?.shots) && sc.shots.length > 0, 'no shots returned');
  assert.ok(sc.total_shots >= sc.shots.length, 'total_shots smaller than page');
  for (const shot of sc.shots) {
    assert.ok(typeof shot.start_seconds === 'number' && shot.start_seconds >= 0, 'bad start_seconds');
    assert.ok(typeof shot.duration_seconds === 'number' && shot.duration_seconds > 0, 'bad duration_seconds');
  }
  assert.ok(!text(res).includes('No shot list'), 'list_shots fell back to the empty message');
});

test('sample_frames returns one staged contact sheet with numbered cells', async (t) => {
  if (!HAS_INDEX) return t.skip(missingStoreMessage(CACHE));
  const listed = await call('list_videos', {});
  const first = listed.result?.structuredContent?.videos?.[0];
  assert.ok(first, 'no video in the index');
  const res = await call('sample_frames', { video_id: first.video_id, start: 0, end: 10, count: 2 });
  const sc = res.result?.structuredContent;
  assert.equal(res.result?.isError, undefined, 'sample_frames errored: ' + text(res).slice(0, 300));
  assert.ok(sc && Array.isArray(sc.cells) && sc.cells.length === 2, 'expected 2 cells');
  const images = (res.result?.content ?? []).filter((c) => c.type === 'image');
  assert.equal(images.length, 1, 'expected exactly one image (the contact sheet)');
  assert.ok((images[0].data ?? '').length > 0, 'empty image');
  assert.equal(images[0].mimeType, 'image/jpeg');
  const textPart = (res.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  assert.ok(textPart.includes('#1 @'), 'numbered timestamp list missing: ' + textPart.slice(0, 200));
});
