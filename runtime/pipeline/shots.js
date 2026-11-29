/**
 * Shot boundaries: where the picture actually changes.
 *
 * Keyframes cannot answer this. They are rate-limited to one per 10 s so the store stays small,
 * which is right for browsing and wrong for navigation: on a 30-minute commentary video the
 * ceiling dropped half the cuts, so 'the next shot' was often two shots away.
 *
 * A cut list costs one decode pass and a few kilobytes of timestamps, so it is stored in full.
 */

/** Below this, a boundary is a transition artefact rather than a new shot. */
export const MIN_SHOT_MS = 1500;

/**
 * Parse ffmpeg's showinfo timestamps, in seconds.
 *
 * showinfo prints to stderr one block per selected frame, with pts_time in seconds.
 */
export function parseCutTimes(stderr) {
    const out = [];
    const re = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
    let m;
    while ((m = re.exec(stderr)) !== null) {
        const t = Number(m[1]);
        if (Number.isFinite(t))
            out.push(Math.round(t * 1000));
    }
    return out.sort((a, b) => a - b);
}

/**
 * Turn cut times into spans, merging anything shorter than MIN_SHOT_MS.
 *
 * A collage that pops panels in one at a time produces a burst of changes half a second apart.
 * Those are not shots the caller can navigate; merging them keeps the short real cuts (2-3 s
 * panel changes, which matter here) while refusing to emit twenty spans for one transition.
 */
export function buildShots(cutTimesMs, durationMs, { minShotMs = MIN_SHOT_MS } = {}) {
    const bounds = [0, ...cutTimesMs.filter((t) => t > 0 && t < durationMs), durationMs];
    const merged = [bounds[0]];
    for (let i = 1; i < bounds.length; i++) {
        const next = bounds[i];
        const last = merged[merged.length - 1];
        const isLastBound = i === bounds.length - 1;
        if (!isLastBound && next - last < minShotMs)
            continue;
        merged.push(next);
    }
    const shots = [];
    for (let i = 1; i < merged.length; i++) {
        if (merged[i] > merged[i - 1])
            shots.push({ start_ms: merged[i - 1], end_ms: merged[i] });
    }
    return shots;
}

/**
 * Run one decode pass and return every cut above the threshold.
 *
 * Threshold 0.15 rather than the 0.3 used for keyframes: keyframes are chosen to be visually
 * distinct, cuts are chosen to be complete. Lower catches fades and panel changes; buildShots
 * then removes the artefacts.
 */
export async function detectCuts(config, videoPath, { threshold = 0.15, timeoutMs = 600000 } = {}) {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    try {
        const { stderr } = await run(config.ffmpegBin, ['-hide_banner', '-i', videoPath, '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'], { maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
        return parseCutTimes(stderr ?? '');
    }
    catch (err) {
        // ffmpeg exits non-zero when writing to null on some builds; stderr still holds the data.
        const stderr = err?.stderr ?? '';
        if (stderr.includes('pts_time'))
            return parseCutTimes(stderr);
        throw err;
    }
}