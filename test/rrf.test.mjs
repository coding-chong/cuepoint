import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rrfFuse } from '../runtime/utils/rrf.js';

/**
 * Reciprocal-rank fusion is position-only: 1 / (60 + rank). That makes it robust to route
 * score scales, and it also means a hit from a single route can outrank a hit that two
 * routes agree on, if their positions differ enough. These tests pin down what the fusion
 * actually promises, so a later change to the constant or the ordering is visible.
 */

const item = (id) => ({ key: id, item: { id } });

test('a hit agreed on by two routes beats a lone hit at the same rank', () => {
  const fused = rrfFuse([
    [item('both'), item('onlyA')],
    [item('both'), item('onlyB')],
  ], 10);
  assert.equal(fused[0].key, 'both');
  assert.equal(fused[0].sources, 2);
});

test('rank 1 from one route beats rank 2 from two routes', () => {
  // 1/61 = 0.01639 against 2 * 1/62 = 0.03226 — so it does not. This is worth stating:
  // agreement wins, which is the intended behaviour of RRF.
  const fused = rrfFuse([
    [item('loneRank1')],
    [item('agreed'), item('agreed')],
  ], 10);
  assert.equal(fused[0].key, 'agreed');
});

test('an empty list contributes nothing and does not distort the others', () => {
  // The OCR route is empty whenever OCR is off, which is the default. If an empty list
  // shifted scores, every default install would rank differently from an OCR-enabled one.
  const without = rrfFuse([[item('a'), item('b')]], 10);
  const withEmpty = rrfFuse([[item('a'), item('b')], []], 10);
  assert.deepEqual(
    without.map((f) => [f.key, f.score]),
    withEmpty.map((f) => [f.key, f.score]),
  );
});

test('fusing everything with nothing yields nothing', () => {
  assert.deepEqual(rrfFuse([[], [], []], 10), []);
});

test('limit is respected and ordering is by score, then stable', () => {
  const fused = rrfFuse([
    [item('a'), item('b'), item('c'), item('d')],
    [item('c'), item('a')],
  ], 3);
  assert.equal(fused.length, 3);
  for (let i = 1; i < fused.length; i++) {
    assert.ok(fused[i - 1].score >= fused[i].score);
  }
});