/**
 * WebVTT parsing tuned for YouTube captions. Handles inline timing tags,
 * styling tags, and the rolling-window duplication of auto-generated captions
 * (each cue repeats the previous cue's line before adding the new one).
 */
const TIMING_RE = /^(\d{1,2}:)?(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(\d{1,2}:)?(\d{2}):(\d{2})\.(\d{3})/;
function timingToMs(h, m, s, ms) {
    const hours = h ? Number(h.replace(':', '')) : 0;
    return ((hours * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(ms);
}
function cleanLine(line) {
    return line
        .replace(/<[^>]*>/g, '') // inline timestamps <00:00:01.500>, <c>, <b>, …
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();
}
/**
 * YouTube rolling auto-captions repeat the previous cue's line in the next,
 * temporally contiguous cue. Genuine repeated speech separated by a gap must
 * NOT be deduplicated — only overlap within this window counts as rolling.
 */
const ROLLING_GAP_MS = 1500;
export function parseVtt(vtt) {
    const lines = vtt.split(/\r?\n/);
    const cues = [];
    let i = 0;
    let prevLines = [];
    let prevEndMs = Number.NEGATIVE_INFINITY;
    while (i < lines.length) {
        const timing = lines[i]?.match(TIMING_RE);
        if (!timing) {
            i++;
            continue;
        }
        const startMs = timingToMs(timing[1], timing[2], timing[3], timing[4]);
        const endMs = timingToMs(timing[5], timing[6], timing[7], timing[8]);
        i++;
        const rawLines = [];
        while (i < lines.length && lines[i].trim() !== '' && !TIMING_RE.test(lines[i])) {
            rawLines.push(lines[i]);
            i++;
        }
        const cleaned = rawLines.map(cleanLine).filter((l) => l.length > 0);
        // Rolling-caption dedup, scoped to temporally contiguous cues only.
        const isRolling = startMs - prevEndMs <= ROLLING_GAP_MS;
        const fresh = isRolling ? cleaned.filter((l) => !prevLines.includes(l)) : cleaned;
        if (cleaned.length > 0) {
            prevLines = cleaned;
            prevEndMs = endMs;
        }
        const text = fresh.join(' ').trim();
        if (text)
            cues.push({ startMs, endMs, text });
    }
    return cues;
}
/**
 * Merge tiny cues into readable segments (~sentence-sized), splitting when a
 * segment grows past maxChars or the gap between cues exceeds maxGapMs.
 */
export function mergeCues(cues, opts = {}) {
    // 300 characters of Chinese speech is roughly 45 SECONDS. Measured on a real
    // 30-minute Chinese talk: maxChars=300 gave a P50 segment of 45.0 s, which is the
    // unit the model is handed when it greps the transcript. At 80 the P50 is 10.0 s
    // and the same queries hit 25 % more often, because a topic mentioned three times
    // is no longer collapsed into one segment and loses its own timestamps.
    //
    // This is not a tuning opinion: it is the difference between "mentioned" and
    // "mentioned at 4:12 and again at 21:40". Keep it small.
    const maxChars = opts.maxChars ?? 80;
    const maxGapMs = opts.maxGapMs ?? 3000;
    // A character cap is not a duration cap. Measured on a real 30-minute Chinese
    // talk, 80 characters still produced 30-second segments: a cue under 80 characters
    // can be arbitrarily long in time when the speaker is slow or the VAD emitted one
    // wide span. 42 of 135 segments came out over 12 s that way.
    //
    // A gap cap does not help either, for a reason worth recording: on that same
    // recording the inter-cue gaps had P50 = 0 ms and only 2 gaps in 483 exceeded
    // 300 ms. The VAD emits contiguous spans, so "split on silence" has nothing to
    // split on. Duration is the only usable constraint.
    const maxDurationMs = opts.maxDurationMs ?? 12_000;
    const segments = [];
    let current = null;
    for (const cue of cues) {
        const mergedDuration = current ? Math.max(current.endMs, cue.endMs) - current.startMs : 0;
        if (current &&
            current.text.length + cue.text.length + 1 <= maxChars &&
            cue.startMs - current.endMs <= maxGapMs &&
            mergedDuration <= maxDurationMs) {
            current.text = `${current.text} ${cue.text}`;
            current.endMs = Math.max(current.endMs, cue.endMs);
        }
        else {
            if (current)
                segments.push(current);
            current = { startMs: cue.startMs, endMs: cue.endMs, text: cue.text };
        }
    }
    if (current)
        segments.push(current);
    return segments;
}
//# sourceMappingURL=vtt.js.map