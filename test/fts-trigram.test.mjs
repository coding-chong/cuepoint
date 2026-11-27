import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { normalizeText, escapeLike } from '../runtime/normalize.js';
import { routeQuery, buildFtsMatch } from '../runtime/query-route.js';

// better-sqlite3 ships with video-context-mcp; the patch runs against the same engine.
const Database = (await import(
  'file:///' + process.env.APPDATA.replace(/\\/g, '/') +
  '/npm/node_modules/@smallthinkingmachines/video-context-mcp/node_modules/better-sqlite3/lib/index.js'
)).default;

const SEGMENTS_DDL = `
  CREATE TABLE segments (id INTEGER PRIMARY KEY, text TEXT NOT NULL, text_norm TEXT);
  CREATE VIRTUAL TABLE segments_fts USING fts5(
    text_norm, content='segments', content_rowid='id', tokenize='trigram'
  );
  CREATE TRIGGER segments_ai AFTER INSERT ON segments BEGIN
    INSERT INTO segments_fts(rowid, text_norm) VALUES (new.id, new.text_norm);
  END;
`;

const CORPUS = [
  '出现nameerror的第一种情况可能是你的字符串变量没有加引号',
  '异步调用的时候老是报错不知道怎么办',
  '这一节我们讲前端构建和 webpack 的配置方法',
];

function buildDb() {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-it-'));
  const db = new Database(join(dir, 'index.sqlite'));
  db.exec(SEGMENTS_DDL);
  const ins = db.prepare('INSERT INTO segments (text, text_norm) VALUES (?, ?)');
  for (const t of CORPUS) ins.run(t, normalizeText(t));
  return { db, dir };
}

function search(db, query) {
  const route = routeQuery(query);
  const ids = new Set();
  const match = buildFtsMatch(route.trigram);
  if (match) {
    for (const row of db.prepare('SELECT rowid FROM segments_fts WHERE segments_fts MATCH ?').all(match)) {
      ids.add(row.rowid);
    }
  }
  for (const term of route.like) {
    const pat = `%${escapeLike(term)}%`;
    for (const row of db.prepare("SELECT id FROM segments WHERE text_norm LIKE ? ESCAPE '\\'").all(pat)) {
      ids.add(row.id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

test('Chinese identifiers are searchable through the trigram index', () => {
  const { db, dir } = buildDb();
  try {
    assert.deepEqual(search(db, 'nameerror'), [1]);
    assert.deepEqual(search(db, 'webpack'), [3]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('two-character Chinese falls through to LIKE and still matches', () => {
  const { db, dir } = buildDb();
  try {
    assert.deepEqual(search(db, '变量'), [1]);
    assert.deepEqual(search(db, '字符串'), [1]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a question whose keywords are not contiguous still matches', () => {
  const { db, dir } = buildDb();
  try {
    // 异步 and 报错 both occur in row 2, but never as the phrase 怎么解决异步报错.
    assert.deepEqual(search(db, '怎么解决异步报错'), [2]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('spaced and unspaced spellings resolve to the same row', () => {
  const { db, dir } = buildDb();
  try {
    assert.deepEqual(search(db, 'Name Error'), [1]);
    assert.deepEqual(search(db, 'nameerror'), [1]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('LIKE metacharacters cannot match the whole table', () => {
  const { db, dir } = buildDb();
  try {
    // A bare underscore is a wildcard; escaped it matches nothing here.
    const unescaped = db.prepare("SELECT count(*) c FROM segments WHERE text_norm LIKE '%_%'").get().c;
    const escaped = db.prepare("SELECT count(*) c FROM segments WHERE text_norm LIKE '%\\_%' ESCAPE '\\'").get().c;
    assert.equal(unescaped, CORPUS.length);
    assert.equal(escaped, 0);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('rebuild() cannot change a tokenizer, which is why migration drops the table', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-it-'));
  const db = new Database(join(dir, 'x.sqlite'));
  try {
    db.exec("CREATE VIRTUAL TABLE t USING fts5(text, tokenize='porter unicode61')");
    db.exec("INSERT INTO t(rowid, text) VALUES (1, '出现nameerror的第一种情况')");
    db.exec("INSERT INTO t(t) VALUES('rebuild')");
    const hits = db.prepare('SELECT rowid FROM t WHERE t MATCH ?').all('字符串');
    assert.equal(hits.length, 0, 'still unicode61 after rebuild');
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='t'").get().sql;
    assert.match(sql, /porter unicode61/);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});