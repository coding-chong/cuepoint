import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { resolveCacheDir, missingStoreMessage } from './helpers/cache-dir.mjs';

/**
 * Topical traps: fluent, plausible questions built out of the words this corpus uses constantly
 * (角色 / 剧情 / 男性 / 女性 / 作品) that are about something else entirely.
 *
 * These exist because the existing negatives were all lexically disjoint — braised pork, stock
 * prices, bicycle tyres — and a content-term gate trivially stops those. Measured on the real
 * store, 14 of these 20 leak through: the gate asks whether the query's words appear, and they
 * do. It was never asking whether the passage is about the same subject.
 *
 * The ceiling is accepted, not pending — see D33. The caller reads every passage before using
 * it, so a wrong passage costs a paragraph it discards, while a missing one makes it conclude
 * the video does not cover the topic. For one video and an LLM caller, that trade runs toward
 * recall. Tightening the gate to suppress these fourteen broke 女主为什么让人烦 once already.
 *
 * If this number rises, the change that raised it is the one to inspect.
 */
const TRAPS = [
    "手游里角色数值怎么平衡",
    "女角色手办哪个牌子好",
    "动漫剧情顺序怎么补番",
    "男性西装尺码怎么选",
    "女性护肤步骤顺序",
    "这家店的作品集怎么排版",
    "角色扮演游戏推荐",
    "塑造身材的健身动作",
    "剧情向单机游戏排行",
    "男性香水推荐",
    "女角色cos服怎么买",
    "作品版权登记流程",
    "动漫角色排名第一是谁",
    "人物调查问卷模板",
    "少年漫画杂志怎么订",
    "女性健康体检项目",
    "角色动画骨骼绑定教程",
    "剧情杀是什么梗",
    "男主角演员表",
    "女角色的配音演员是谁"
];

// The six the gate does stop. If these start leaking, the gate got weaker, not just imprecise.
const CURRENTLY_CLEAN = [
    "女性护肤步骤顺序",
    "塑造身材的健身动作",
    "作品版权登记流程",
    "女性健康体检项目",
    "角色动画骨骼绑定教程",
    "男主角演员表"
];

const ACCEPTED_CEILING = 14;

const resolved = resolveCacheDir();
const ENTRY = join(import.meta.dirname, '..', 'runtime', 'index.js');
const ROOT = join(import.meta.dirname, '..');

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

test('topical traps leak at the accepted rate (D33)', async (t) => {
  if (!resolved.dir) return t.skip(missingStoreMessage(resolved));
  const { child, call } = start(resolved.dir);
  try {
    await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'traps', version: '0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const leaked = [];
    for (const q of TRAPS) {
      const res = await call('tools/call', { name: 'search_videos', arguments: { query: q, limit: 5 } });
      const n = res.result?.structuredContent?.hits?.length ?? 0;
      if (n > 0) leaked.push({ q, n });
    }
    assert.ok(leaked.length <= ACCEPTED_CEILING, `traps leaked: ${leaked.length} > ceiling ${ACCEPTED_CEILING}\n` + leaked.map((l) => `  ${l.n}  ${l.q}`).join('\n'));
    // The gate must still be doing something: these six are the ones it stops.
    for (const q of CURRENTLY_CLEAN) {
      assert.equal(leaked.some((l) => l.q === q), false, `regression: the gate no longer stops "${q}"`);
    }
  } finally {
    child.kill();
  }
});