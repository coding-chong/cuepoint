import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeQuery, buildFtsMatch, TRIGRAM_MIN } from '../runtime/query-route.js';

test('TRIGRAM_MIN is 3 because trigram needs three characters', () => {
  assert.equal(TRIGRAM_MIN, 3);
});

test('a contiguous phrase goes to trigram', () => {
  const r = routeQuery('nameerror');
  assert.deepEqual(r.trigram, ['nameerror']);
  assert.deepEqual(r.like, []);
});

test('a natural-language question is segmented, not sent whole', () => {
  const r = routeQuery('怎么解决异步报错');
  assert.ok(r.like.includes('怎么'));
  assert.ok(r.like.includes('解决'));
  assert.ok(r.like.includes('异步'));
  // Single characters are dropped when longer terms exist.
  assert.ok(!r.like.includes('报'));
  assert.ok(!r.like.includes('错'));
});

test('the whole query is kept as a trigram term when long enough', () => {
  const r = routeQuery('字符串');
  assert.ok(r.trigram.includes('字符串'), 'whole phrase must reach trigram for a full highlight');
});

test('a lone single character still routes to LIKE', () => {
  const r = routeQuery('报');
  assert.deepEqual(r.like, ['报']);
});

test('mixed ASCII and CJK split across both paths', () => {
  const r = routeQuery('typescript 的类型系统');
  assert.ok(r.trigram.includes('typescript'));
  assert.ok(r.like.includes('类型'));
});

test('normalisation makes spaced and unspaced forms equivalent', () => {
  assert.equal(routeQuery('Name Error').whole, routeQuery('NameError').whole);
});

test('empty query yields no terms', () => {
  const r = routeQuery('!!!');
  assert.deepEqual(r.terms, []);
});

test('buildFtsMatch quotes terms and joins with OR', () => {
  assert.equal(buildFtsMatch(['nameerror']), '"nameerror"');
  assert.equal(buildFtsMatch(['alpha', 'beta']), '"alpha" OR "beta"');
  assert.equal(buildFtsMatch([]), null);
  assert.equal(buildFtsMatch(['ab']), null, 'terms below the trigram floor are ignored');
});

test('buildFtsMatch escapes embedded double quotes', () => {
  assert.equal(buildFtsMatch(['a"b']), '"a""b"');
});
test('a two-character phrase keeps its exact form instead of splitting', () => {
  // 引号 would otherwise become 引 + 号, and LIKE '%引%' matches most of a Chinese
  // technical transcript. The exact phrase is both more precise and cheaper.
  const r = routeQuery('引号');
  assert.deepEqual(r.terms, ['引号']);
  assert.deepEqual(r.trigram, []);
  assert.deepEqual(r.like, ['引号']);
});

test('a phrase of three or more characters is also kept whole, for the highlight', () => {
  const r = routeQuery('字符串');
  assert.ok(r.trigram.includes('字符串'), 'the typed phrase must reach trigram');
});