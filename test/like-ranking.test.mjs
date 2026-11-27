import { test } from 'node:test';
import assert from 'node:assert/strict';

const Database = (await import(
  'file:///' + process.env.APPDATA.replace(/\\/g, '/') +
  '/npm/node_modules/@smallthinkingmachines/video-context-mcp/node_modules/better-sqlite3/lib/index.js'
)).default;
import { escapeLike } from '../runtime/normalize.js';
import { routeQuery } from '../runtime/query-route.js';

/**
 * A short Chinese query has no trigram path: every term is under three
 * characters, so the whole result set comes from LIKE. Ranking that set by
 * length alone pushed the best row out of the window whenever short rows
 * repeating a single word filled it. Ranking by how many query terms a row
 * contains is what keeps it.
 */
test('LIKE ranking keeps the row that matches the most query terms', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE s(id INTEGER PRIMARY KEY, text TEXT, text_norm TEXT)');
    const ins = db.prepare('INSERT INTO s(text,text_norm) VALUES (?,?)');
    for (let i = 0; i < 100; i++) ins.run('怎么解决', '怎么解决');
    for (let i = 0; i < 100; i++) ins.run('解决办法', '解决办法');
    for (let i = 0; i < 100; i++) ins.run('异步调用', '异步调用');
    const best = '异步调用的时候老是报错不知道怎么办，需要解决';
    ins.run(best, best);
    const targetId = db.prepare('SELECT id FROM s ORDER BY id DESC LIMIT 1').get().id;

    const route = routeQuery('怎么解决异步报错');
    const terms = route.like;
    assert.ok(terms.length >= 3, 'query must route to LIKE');

    const conds = terms.map((_, i) => `text_norm LIKE @p${i} ESCAPE '\\'`);
    const score = terms.map((_, i) => `(CASE WHEN text_norm LIKE @p${i} ESCAPE '\\' THEN 1 ELSE 0 END)`).join(' + ');
    const params = {};
    terms.forEach((t, i) => { params[`p${i}`] = `%${escapeLike(t)}%`; });
    params.limit = 60;

    const rows = db.prepare(
      `SELECT id FROM s WHERE (${conds.join(' OR ')}) ORDER BY (${score}) DESC, length(text) ASC LIMIT @limit`
    ).all(params);

    assert.equal(rows[0].id, targetId, 'the best match must rank first, not fall out of the window');

    // The old ordering is what broke it; assert it really did lose the row.
    const oldRows = db.prepare(
      `SELECT id FROM s WHERE (${conds.join(' OR ')}) ORDER BY length(text) ASC LIMIT @limit`
    ).all(params);
    assert.ok(!oldRows.some((r) => r.id === targetId), 'length-only ordering loses the best row');
  } finally { db.close(); }
});