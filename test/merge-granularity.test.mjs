import { test } from 'node:test';
import assert from 'node:assert/strict';
const DIST = 'file:///' + process.env.APPDATA.replace(/\\/g, '/') + '/npm/node_modules/@smallthinkingmachines/video-context-mcp/dist';
const { mergeCues } = await import(DIST + '/pipeline/vtt.js');

/**
 * The merge threshold decides the unit the model greps. At 300 characters of Chinese
 * speech (~45 s) a topic mentioned three times collapses into one segment and keeps a
 * single timestamp, so the caller can no longer tell it was discussed at three
 * different points in the video.
 */
test('the default merge threshold keeps segments short enough to carry their own timestamp', () => {
  // 200 one-second cues, each ~2 characters: simulates a continuous Chinese talk.
  const cues = [];
  for (let i = 0; i < 200; i++) {
    cues.push({ startMs: i * 1000, endMs: (i + 1) * 1000, text: '一二三' });
  }
  const segs = mergeCues(cues);

  const durs = segs.map((s) => (s.endMs - s.startMs) / 1000);
  const maxDur = Math.max(...durs);

  // 80 chars / 3 chars per cue ~= 27 cues ~= 27 s worst case; must be well under the
  // 45 s the old 300-char default produced.
  assert.ok(maxDur <= 30, `longest segment is ${maxDur}s, expected <= 30s`);
  assert.ok(segs.length > 5, 'splitting must actually happen');
});

test('a short transcript is still one segment', () => {
  const segs = mergeCues([
    { startMs: 0, endMs: 1000, text: '你好' },
    { startMs: 1000, endMs: 2000, text: '世界' },
  ]);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, '你好 世界');
});

test('a gap longer than the threshold always splits, whatever the character count', () => {
  const segs = mergeCues([
    { startMs: 0, endMs: 1000, text: 'a' },
    { startMs: 9000, endMs: 10000, text: 'b' },
  ]);
  assert.equal(segs.length, 2);
});