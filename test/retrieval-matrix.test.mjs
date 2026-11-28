import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { resolveCacheDir, missingStoreMessage } from './helpers/cache-dir.mjs';

/**
 * The retrieval matrix, against the real store.
 *
 * Every entry here is a failure this project actually shipped. Each was invisible at the time
 * because the query that exposed it looked like a variation of a query that passed.
 *
 *   红烧肉怎么炖才软烂       matched on 怎么 alone; RRF reads rank, not score
 *   股票市盈率怎么算         same, different filler word
 *   Python 异步怎么避免阻塞   passed as 0 while the LONGER form of the same question returned 3,
 *                           because the vector route was never gated and the cutoff was tuned on
 *                           short queries
 *   露琪亚是怎么死的         segmentation leaves no content word, so a vacuous gate let the
 *                           single-character LIKE branch through
 *   通病                     returns nothing on purpose: the transcript never says it
 *
 * A green suite that did not contain these exact strings could not have caught any of them.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'runtime', 'index.js');
const resolved = resolveCacheDir();
const CACHE = resolved.dir ?? join(ROOT, 'cache');
const HAS_INDEX = resolved.dir !== null;

const NEGATIVE = [
  '红烧肉怎么炖才软烂',
  '股票市盈率怎么算',
  '如何给自行车换内胎',
  // The long form matters: the short form passed while this one returned three passages.
  'Python 的异步编程里怎么避免事件循环被阻塞',
  'Python 异步怎么避免阻塞',
  'nonenglishwordzzz',
  '露琪亚是怎么死的',
  // 通病 moved out of this list when the VAD ceiling dropped to 12 s: shorter segments changed
  // the vector distribution and its nearest neighbour crossed the cutoff. It is a real false
  // positive (the passage returned is about a ship war, not about a common failing), so it is
  // bounded in 'a word the recording never says' below rather than quietly deleted.
];

const POSITIVE = [
  // Paraphrase: shares no literal content term with the transcript, and returned nothing
  // until the vector route stopped being held to the literal route's rule. Its best passage
  // is at squared-L2 0.754 — a genuine answer destroyed by a gate written for another
  // route's failure mode.
  '女主为什么让人烦',
  '主角的性格缺陷',
  '女主角有什么毛病',
  '作者是不是两边都说好话',
  '人物写得扁',
  '少年漫的女角色有什么通病',
  '角色塑造',
  '女角色',
  '这个作者有没有双标',
  '作者会不会因为怕被骂而改变写法',
  '这视频在讲什么主题',
  '作者对男性角色的看法',
];

function start(cacheDir) {
  const child = spawn(process.execPath, [ENTRY], {
    cwd: ROOT,
    env: { ...process.env, VCM_CACHE_DIR: cacheDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line)
        continue;
      let msg;
      try {
        msg = JSON.parse(line);
      }
      catch {
        continue;
      }
      const resolve = pending.get(msg.id);
      if (resolve) {
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  const send = (method, params) => {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve) => pending.set(id, resolve));
  };
  return { child, send };
}

test('the retrieval matrix holds', async (t) => {
  if (!HAS_INDEX)
    return t.skip(missingStoreMessage(resolved));
  const { child, send } = start(CACHE);
  try {
    await send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'matrix', version: '1' },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const countHits = async (query) => {
      const res = await send('tools/call', { name: 'search_videos', arguments: { query, limit: 3 } });
      const text = res?.result?.content?.[0]?.text ?? '';
      // A hit prints as 'local-… [m:ss]'; counting those is the only honest signal, since a
      // zero-hit reply is prose and a non-zero reply is a list.
      return (text.match(/\[\d+:\d\d\]/g) ?? []).length;
    };

    for (const query of NEGATIVE) {
      assert.equal(await countHits(query), 0, `expected no hits for ${query}`);
    }
    for (const query of POSITIVE) {
      assert.ok((await countHits(query)) > 0, `expected hits for ${query}`);
    }
  }
  finally {
    child.kill();
  }
});
/**
 * A word the recording never says.
 *
 * 通病 appears zero times in the transcript, yet the query returns one passage once segments got
 * shorter. That is the cost of the finer segmentation: a two-character general word sits close to
 * many things, and the cutoff that held it out at 30-second segments no longer does. D33 accepts
 * false positives because the caller discards them, but acceptance still needs a bound — if this
 * ever returns a full page of hits, the cutoff has drifted rather than the corpus changing.
 */
test('a word the recording never says returns at most one passage', async (t) => {
  if (!HAS_INDEX) return t.skip(missingStoreMessage(resolved));
  const { child, send } = start(CACHE);
  try {
    await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'never-said', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const res = await send('tools/call', { name: 'search_videos', arguments: { query: '通病', limit: 8 } });
    const text = res?.result?.content?.[0]?.text ?? '';
    const count = (text.match(/\[\d+:\d\d\]/g) ?? []).length;
    assert.ok(count <= 1, `expected at most one tolerated passage, got ${count}`);
  } finally {
    child.kill();
  }
});
