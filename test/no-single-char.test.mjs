import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeQuery } from '../runtime/query-route.js';

/**
 * Single characters must never become search terms.
 *
 * A LIKE scan for one CJK character matches a large slice of any Chinese transcript
 * (`%露%` hits 露出/透露/露面, `%亚%` hits 亚洲/亚军), and the damage is not just noise:
 * it manufactures hits. A search for 厌男厌女 "found" a segment that actually said
 * 艳男艳女 only because a different sentence in that segment contained 挺厌你们.
 *
 * That false positive was reported as a 4/5 recall result before it was caught.
 */
test('a multi-character phrase never routes single characters to LIKE', () => {
  for (const q of ['露琪亚', '厌男厌女', '藤本树', '露基亚']) {
    const r = routeQuery(q);
    const singles = r.terms.filter((t) => t.length === 1);
    assert.equal(singles.length, 0, q + ' leaked single chars: ' + JSON.stringify(singles));
  }
});

test('a genuine one-character query is still honoured', () => {
  const r = routeQuery('露');
  assert.deepEqual(r.terms, ['露']);
  assert.deepEqual(r.like, ['露']);
});

test('a query that segments entirely into single chars keeps its whole form', () => {
  // Intl.Segmenter splits 露琪亚 into 露 琪 亚; the phrase must survive intact.
  const r = routeQuery('露琪亚');
  assert.ok(r.terms.includes('露琪亚'), 'whole phrase must be a term');
  assert.equal(r.terms.filter((t) => t.length === 1).length, 0);
});

test('every non-empty query routes at least one term', () => {
  for (const q of ['露琪亚', '露', '的', 'a', '字符串']) {
    assert.ok(routeQuery(q).terms.length > 0, q + ' routed to zero terms');
  }
});