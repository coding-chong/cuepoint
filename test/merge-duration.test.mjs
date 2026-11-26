import { test } from 'node:test';
import assert from 'node:assert/strict';
const DIST = 'file:///' + process.env.APPDATA.replace(/\\/g, '/') + '/npm/node_modules/@smallthinkingmachines/video-context-mcp/dist';
const { mergeCues } = await import(DIST + '/pipeline/vtt.js');

/**
 * A character cap is not a duration cap. On a real 30-minute Chinese talk, 80
 * characters still left 42 of 135 segments over 12 s, some at 30 s, because the VAD
 * emits one wide span and the speaker is slow. peek_frame aimed at a 30 s segment does
 * not know which frame to look at, which defeats the point.
 */
test('a duration cap bounds segment length even when each cue is short', () => {
  // One cue every 10 s: text is short, elapsed time is not.
  const cues = [];
  for (let i = 0; i < 20; i++) {
    cues.push({ startMs: i * 10_000, endMs: i * 10_000 + 9_000, text: '短' });
  }
  const segs = mergeCues(cues, { maxDurationMs: 12_000 });
  const maxDur = Math.max(...segs.map((s) => (s.endMs - s.startMs) / 1000));
  assert.ok(maxDur <= 12, `longest segment ${maxDur}s must respect the 12 s cap`);
});

test('the default duration cap is 12 seconds', () => {
  const cues = [];
  for (let i = 0; i < 30; i++) {
    cues.push({ startMs: i * 5_000, endMs: i * 5_000 + 4_800, text: '字' });
  }
  const segs = mergeCues(cues);
  const maxDur = Math.max(...segs.map((s) => (s.endMs - s.startMs) / 1000));
  assert.ok(maxDur <= 12, `default cap must bound ${maxDur}s`);
});

test('short cues with no gaps still merge up to the character cap', () => {
  // 3 cues of 2 chars, 1 s apart: 6 chars, 3 s total -- must stay one segment.
  const cues = [
    { startMs: 0, endMs: 1000, text: '一二' },
    { startMs: 1000, endMs: 2000, text: '三四' },
    { startMs: 2000, endMs: 3000, text: '五六' },
  ];
  const segs = mergeCues(cues);
  assert.equal(segs.length, 1);
});