import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const Database = (await import(
  'file:///' + process.env.APPDATA.replace(/\\/g, '/') +
  '/npm/node_modules/@smallthinkingmachines/video-context-mcp/node_modules/better-sqlite3/lib/index.js'
)).default;
const DIST = 'file:///' + process.env.APPDATA.replace(/\\/g, '/') +
  '/npm/node_modules/@smallthinkingmachines/video-context-mcp/dist';
const { openDb } = await import(DIST + '/db.js');

/** A v8 database: unicode61 FTS over `text`, with triggers bound to that column. */
const V8_DDL = [
  'CREATE TABLE videos (id TEXT PRIMARY KEY, kind TEXT NOT NULL, source_url TEXT NOT NULL, title TEXT, channel TEXT, duration_s REAL, duration_ms INTEGER, stage TEXT NOT NULL, ingested_at TEXT NOT NULL, captions_lang TEXT, captions_auto INTEGER)',
  'CREATE TABLE segments (id INTEGER PRIMARY KEY, video_id TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL DEFAULT \'captions\')',
  'CREATE VIRTUAL TABLE segments_fts USING fts5(text, content=\'segments\', content_rowid=\'id\', tokenize=\'porter unicode61\')',
  'CREATE TRIGGER segments_ai AFTER INSERT ON segments BEGIN INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text); END',
  'CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN INSERT INTO segments_fts(segments_fts, rowid, text) VALUES (\'delete\', old.id, old.text); END',
  'CREATE TRIGGER segments_au AFTER UPDATE ON segments BEGIN INSERT INTO segments_fts(segments_fts, rowid, text) VALUES (\'delete\', old.id, old.text); INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text); END',
  'CREATE TABLE frames (id INTEGER PRIMARY KEY, video_id TEXT NOT NULL, ts_ms INTEGER NOT NULL, path TEXT NOT NULL, width INTEGER, height INTEGER, scene_score REAL, class TEXT)',
  'CREATE TABLE ocr_blocks (id INTEGER PRIMARY KEY, frame_id INTEGER NOT NULL, text TEXT NOT NULL, bbox_json TEXT, conf REAL)',
  'CREATE VIRTUAL TABLE ocr_fts USING fts5(text, content=\'ocr_blocks\', content_rowid=\'id\', tokenize=\'porter unicode61\')',
  'CREATE TRIGGER ocr_ai AFTER INSERT ON ocr_blocks BEGIN INSERT INTO ocr_fts(rowid, text) VALUES (new.id, new.text); END',
];

function buildV8(dir) {
  const db = new Database(join(dir, 'index.sqlite'));
  db.pragma('journal_mode = WAL');
  for (const sql of V8_DDL) db.exec(sql);
  db.pragma('user_version = 8');
  db.prepare("INSERT INTO videos (id,kind,source_url,title,stage,ingested_at) VALUES ('v1','local','x','old','ready','2026-11-01')").run();
  db.prepare("INSERT INTO segments (video_id,start_ms,end_ms,text,source) VALUES ('v1',0,900,'旧数据','whisper')").run();
  db.close();
}

test('migration rebuilds the triggers, so new inserts stay indexed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-mig-'));
  try {
    buildV8(dir);
    const db = openDb(dir);
    try {
      assert.equal(db.pragma('user_version', { simple: true }), 9);
      // A stale trigger keeps writing to new.text, which the new table does not have.
      db.prepare('INSERT INTO segments (video_id,start_ms,end_ms,text,source,text_norm) VALUES (?,?,?,?,?,?)')
        .run('v1', 1000, 1900, '新数据 with typescript', 'whisper', '新数据withtypescript');
      const hits = db.prepare("SELECT rowid FROM segments_fts WHERE segments_fts MATCH 'typescript'").all();
      assert.equal(hits.length, 1, 'the new row must be indexed by the rebuilt trigger');
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration backfills text_norm for pre-existing rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-mig-'));
  try {
    buildV8(dir);
    const db = openDb(dir);
    try {
      const nulls = db.prepare('SELECT count(*) c FROM segments WHERE text_norm IS NULL').get().c;
      assert.equal(nulls, 0);
      const row = db.prepare('SELECT text_norm FROM segments WHERE id = 1').get();
      assert.equal(row.text_norm, '旧数据');
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration is idempotent - a second open writes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-mig-'));
  try {
    buildV8(dir);
    openDb(dir).close();
    const second = openDb(dir);
    try {
      assert.equal(second.pragma('user_version', { simple: true }), 9);
      assert.equal(second.prepare('SELECT count(*) c FROM segments').get().c, 1);
      const sql = second.prepare("SELECT sql FROM sqlite_master WHERE name='segments_fts'").get().sql;
      assert.match(sql, /trigram/);
    } finally { second.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Chinese is searchable in a migrated database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cuepoint-mig-'));
  try {
    buildV8(dir);
    const db = openDb(dir);
    try {
      const hits = db.prepare("SELECT rowid FROM segments_fts WHERE segments_fts MATCH '\"旧数据\"'").all();
      assert.equal(hits.length, 1);
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});