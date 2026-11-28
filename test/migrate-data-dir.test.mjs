import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, assertOutside, DATA_SUBDIRS } from '../scripts/migrate-data-dir.mjs';

/**
 * The one decision that matters in the data migration is what happens when a directory exists
 * in both places. Picking a winner silently is how you end up with two half-populated data trees
 * and a search answering from the wrong one, so both-present must be a conflict, not a merge.
 */

const REPO = 'D:\\repo';
const DATA = 'D:\\data';

test('a directory only in the checkout is a move', () => {
  const exists = (p) => p === REPO + '\\cache';
  const steps = plan(DATA, REPO, exists);
  const cache = steps.find((s) => s.name === 'cache');
  assert.equal(cache.action, 'move');
  assert.equal(cache.to, DATA + '\\cache');
});

test('a directory only in the data root is left alone', () => {
  const exists = (p) => p === DATA + '\\models';
  const steps = plan(DATA, REPO, exists);
  assert.equal(steps.find((s) => s.name === 'models').action, 'already-there');
});

test('a directory in both places is a conflict, never a merge', () => {
  const exists = (p) => p === REPO + '\\cache' || p === DATA + '\\cache';
  const steps = plan(DATA, REPO, exists);
  assert.equal(steps.find((s) => s.name === 'cache').action, 'conflict');
});

test('a directory in neither place is absent', () => {
  const steps = plan(DATA, REPO, () => false);
  assert.equal(steps.every((s) => s.action === 'absent'), true);
  assert.equal(steps.length, DATA_SUBDIRS.length);
});

test('a data root inside the checkout is refused', () => {
  // Otherwise the rename accomplishes nothing and the next move breaks it again.
  assert.throws(() => assertOutside('D:\\repo\\cache', REPO), /inside the checkout/);
  assert.throws(() => assertOutside(REPO, REPO), /inside the checkout/);
  assert.doesNotThrow(() => assertOutside(DATA, REPO));
});