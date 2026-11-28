import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { resolveCacheDir, missingStoreMessage } from './helpers/cache-dir.mjs';

/**
 * Speech does not respect ASR segment boundaries. The subject lands in one segment and the
 * action in the next, so a question about what she refused can match neither. Widening each hit
 * by one segment fixes that — as context, never as an extra hit.
 *
 * Two properties have to hold, and they pull in opposite directions: the neighbour must be there
 * (or the gap is not closed) and it must be labelled (or the caller cites one segment off).
 */
const resolved = resolveCacheDir();
const ROOT = join(import.meta.dirname, '..');
const ENTRY = join(ROOT, 'runtime', 'index.js');

function start(cacheDir) {
  const child = spawn(process.execPath, [ENTRY], { cwd: ROOT, env: { ...process.env, VCM_CACHE_DIR: cacheDir }, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let buf = '';
  let nextId = 1;
  child.stdout.on('data', (c) => {
    buf += c.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const r = pending.get(m.id);
      if (r) { pending.delete(m.id); r(m); }
    }
  });
  const call = (method, params) => {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((r) => pending.set(id, r));
  };
  return { child, call };
}

test('hits carry their neighbours as labelled context', async (t) => {
  if (!resolved.dir) return t.skip(missingStoreMessage(resolved));
  const { child, call } = start(resolved.dir);
  try {
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ctx', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const res = await call('tools/call', { name: 'search_videos', arguments: { query: '女主为什么让人烦', limit: 3 } });
    const sc = res.result?.structuredContent;
    assert.ok(sc.hits.length > 0, 'no hits to check');

    for (const h of sc.hits) {
      if (h.kind !== 'speech') continue;
      if (h.before) assert.ok(h.before.timestamp_seconds < h.timestamp_seconds, 'a 上文 must precede its hit');
      if (h.after) assert.ok(h.after.timestamp_seconds > h.timestamp_seconds, 'a 下文 must follow its hit');
    }

    // The earliest segment has nothing before it. If this ever returns a neighbour, the
    // ordering switched to row id and neighbours are coming from somewhere else entirely.
    const first = sc.hits.find((h) => h.timestamp_seconds === 0);
    if (first) assert.equal(first.before, null);

    // The label is what stops the caller citing the neighbour instead of the hit.
    const text = res.result.content[0].text;
    assert.match(text, /\[上文 \d+:\d\d\]/);
    assert.match(text, /\[下文 \d+:\d\d\]/);
  } finally {
    child.kill();
  }
});

test('a neighbour is never promoted to a hit', async (t) => {
  if (!resolved.dir) return t.skip(missingStoreMessage(resolved));
  const { child, call } = start(resolved.dir);
  try {
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ctx2', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const res = await call('tools/call', { name: 'search_videos', arguments: { query: '角色塑造', limit: 5 } });
    const sc = res.result?.structuredContent;
    // Exactly as many hits as asked for: neighbours must not inflate the list, or a query would
    // return twice as many 'matches' as it found.
    assert.ok(sc.hits.length <= 5);
    // Two independent hits can legitimately be adjacent, so a neighbour sharing a timestamp
    // with another hit is not evidence of promotion — an earlier version of this test asserted
    // exactly that and failed on a coincidence. What can be checked is that the list did not
    // grow and that no segment is listed twice.
    const stamps = sc.hits.map((h) => h.timestamp_seconds);
    assert.equal(new Set(stamps).size, stamps.length, 'a segment is listed twice');
    const res1 = await call('tools/call', { name: 'search_videos', arguments: { query: '角色塑造', limit: 1 } });
    const one = res1.result?.structuredContent;
    assert.equal(one.hits.length, 1, 'neighbours must not add entries beyond the limit');
  } finally {
    child.kill();
  }
});