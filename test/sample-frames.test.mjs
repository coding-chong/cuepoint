import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleTimes, gridFor } from '../runtime/tools/sample-frames.js';

/**
 * The sheet is read by the timestamps printed on it, so an arithmetic slip here does not throw —
 * it silently labels every cell with the wrong moment and the model believes the label.
 */

test('sample times span the range inclusively', () => {
  const t = sampleTimes(0, 120_000, 5);
  assert.deepEqual(t, [0, 30_000, 60_000, 90_000, 120_000]);
});

test('sample times honour a non-zero start', () => {
  const t = sampleTimes(600_000, 900_000, 3);
  assert.deepEqual(t, [600_000, 750_000, 900_000]);
});

test('one cell is the midpoint, not the start', () => {
  // Sampling the start of a range is the least informative frame in it.
  assert.deepEqual(sampleTimes(0, 100_000, 1), [50_000]);
});

test('a zero-length range does not divide by zero', () => {
  const t = sampleTimes(5000, 5000, 4);
  assert.equal(t.length, 4);
  assert.equal(t.every((x) => x === 5000), true);
});

test('count zero yields nothing rather than throwing', () => {
  assert.deepEqual(sampleTimes(0, 1000, 0), []);
});

test('the grid stays readable: at most 4 across and 1920 px wide', () => {
  assert.deepEqual(gridFor(12, 320), { cols: 4, rows: 3, width: 1280 });
  assert.deepEqual(gridFor(5, 320), { cols: 4, rows: 2, width: 1280 });
  // A request for wide cells is clamped instead of producing a sheet the model will downscale.
  assert.equal(gridFor(12, 640).width, 1920);
  assert.deepEqual(gridFor(1, 320), { cols: 1, rows: 1, width: 320 });
  // A 2x2 grid exists so four cells inside one 12-second segment can each be 640 px wide,
  // which is what keeps burned-in subtitles readable.
  assert.deepEqual(gridFor(4, 640, 2), { cols: 2, rows: 2, width: 1280 });
  assert.deepEqual(gridFor(4, 320, 9), { cols: 4, rows: 1, width: 1280 });
});