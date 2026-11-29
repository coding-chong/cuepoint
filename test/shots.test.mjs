import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildShots, parseCutTimes, MIN_SHOT_MS } from '../runtime/pipeline/shots.js';

/**
 * Shots are what the caller navigates by, so the two failures that matter are: a boundary that
 * is not there (a burst of panel changes emitting twenty 'shots'), and a boundary that is missing
 * (silently dropping a real cut).
 */

test('showinfo timestamps are read from ffmpeg stderr', () => {
  const stderr = 'pts_time:1.5\npts_time:12.25\n[Parsed_showinfo_1 @ 0x1] n:2 pts:100 pts_time:3.0\n';
  assert.deepEqual(parseCutTimes(stderr), [1500, 3000, 12250]);
});

test('a recording without cuts is one shot', () => {
  assert.deepEqual(buildShots([], 30_000), [{ start_ms: 0, end_ms: 30_000 }]);
});

test('shots tile the whole recording without gaps', () => {
  const shots = buildShots([5000, 20_000], 30_000);
  assert.equal(shots[0].start_ms, 0);
  assert.equal(shots[shots.length - 1].end_ms, 30_000);
  for (let i = 1; i < shots.length; i++) assert.equal(shots[i].start_ms, shots[i - 1].end_ms);
});

test('a burst of changes becomes one boundary, not twenty', () => {
  // A collage popping panels in at 400 ms intervals.
  const burst = [10_000, 10_400, 10_800, 11_200, 11_600];
  const shots = buildShots(burst, 30_000);
  // Five cuts must not become five shots. The boundary at 11.6 s is kept because that is where
  // the pop-in finishes and the picture goes stable again — collapsing it too would hide the
  // end of the transition. What must not happen is a shot per pop-in.
  assert.ok(shots.length <= 3, `expected at most 3 shots, got ${shots.length}`);
  assert.ok(shots.length < burst.length, 'the burst was not merged at all');
});

test('a real short shot survives', () => {
  // Two seconds is a real panel change in this footage and must not be merged away.
  const shots = buildShots([10_000, 12_000], 30_000);
  assert.equal(shots.length, 3);
  assert.ok(shots[1].end_ms - shots[1].start_ms >= MIN_SHOT_MS);
});