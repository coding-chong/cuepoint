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
    const maxChars = opts.maxChars ?? 300;
    const maxGapMs = opts.maxGapMs ?? 3000;
    const segments = [];
    let current = null;
    for (const cue of cues) {
        if (current &&
            current.text.length + cue.text.length + 1 <= maxChars &&
            cue.startMs - current.endMs <= maxGapMs) {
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