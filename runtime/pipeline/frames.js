/**
 * Keyframe extraction: ffmpeg scene-change detection with showinfo timestamp
 * parsing, a dedicated opening-frame pass (scene detection only fires on
 * *changes*, so t=0 needs its own capture), a minimum-gap rate cap, and
 * ≤1280px JPEG storage named by millisecond timestamp.
 *
 * Extraction is generational: frames are written to `frames.staging/` and the
 * live `frames/` directory is swapped in only after extraction succeeds, so a
 * failed re-ingest never destroys the previous keyframes.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { VcmError } from '../errors.js';
const execFileAsync = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;
const STORE_WIDTH = 1280;
const EXTRACT_TIMEOUT_MS = 30 * 60_000;
const IMAGE_OP_TIMEOUT_MS = 60_000;
const SHOWINFO_RE = /Parsed_showinfo.*?\sn:\s*(\d+)\s.*?pts_time:([\d.]+).*?\ss:(\d+)x(\d+)/;
/** Parse ffmpeg showinfo stderr lines into per-frame index/timestamp/dims. */
export function parseShowinfo(stderr) {
    const frames = [];
    for (const line of stderr.split('\n')) {
        const m = line.match(SHOWINFO_RE);
        if (m) {
            frames.push({
                index: Number(m[1]),
                tsMs: Math.round(Number(m[2]) * 1000),
                width: Number(m[3]),
                height: Number(m[4]),
            });
        }
    }
    return frames;
}
/**
 * Enforce the minimum gap between kept frames and the total cap.
 * Returns the kept subset (input order preserved).
 */
/**
 * Pull one frame out of the recording at an exact time.
 *
 * Stored keyframes come from scene detection, so between two cuts there is no stored frame at
 * all — and a caller asking for 18:34 gets 18:20 with a note. That is a guess wearing an answer's
 * clothes. A seek costs about a tenth of a second, which is cheaper than storing hundreds of
 * frames nobody will look at.
 *
 * width: null keeps the source resolution, which is what 'look closely at this frame' needs.
 */
export async function extractFrameAt(config, sourcePath, tsMs, { width = null } = {}) {
    const out = join(tmpdir(), `vcm-exact-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
    const scale = width ? ['-vf', `scale=${width}:-1`] : [];
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-ss', String(tsMs / 1000), '-i', sourcePath, '-frames:v', '1', ...scale, '-q:v', '2', '-y', out], config, 60000);
    return out;
}

export function filterByGap(frames, minGapMs, maxFrames) {
    const kept = [];
    let lastMs = Number.NEGATIVE_INFINITY;
    for (const f of frames) {
        if (f.tsMs - lastMs >= minGapMs) {
            kept.push(f);
            lastMs = f.tsMs;
            if (kept.length >= maxFrames)
                break;
        }
    }
    return kept;
}
async function runFfmpeg(args, config, timeoutMs) {
    try {
        const { stderr } = await execFileAsync(config.ffmpegBin, args, {
            maxBuffer: MAX_BUFFER,
            timeout: timeoutMs,
            killSignal: 'SIGKILL',
        });
        return stderr;
    }
    catch (err) {
        const e = err;
        if (e.code === 'ENOENT') {
            throw new VcmError('BINARY_MISSING', 'ffmpeg was not found on PATH. Install ffmpeg or set VCM_FFMPEG_BIN.');
        }
        if (e.killed) {
            throw new VcmError('VISUAL_FAILED', `ffmpeg timed out after ${Math.round(timeoutMs / 60000)} min and was killed.`);
        }
        if (/nothing was (encoded|written)|received no packets|Output file is empty/i.test(e.stderr ?? '')) {
            throw new VcmError('VISUAL_FAILED', 'FFmpeg produced no frames from this selection.');
        }
        throw new VcmError('VISUAL_FAILED', 'FFmpeg could not extract frames from this media. The file may be corrupt or use an unsupported codec; run video-context-mcp doctor and retry.');
    }
}
/**
 * Turn a stored frame path into one on disk.
 *
 * Rows written before this was relative hold an absolute path from whatever machine and
 * directory produced them. Those are returned unchanged rather than re-rooted, because a
 * wrong guess would silently serve the wrong image; callers surface ENOENT instead, which
 * is what a missing frame actually is.
 */
export function resolveFramePath(config, storedPath) {
    if (!storedPath)
        return storedPath;
    if (isAbsolute(storedPath))
        return storedPath;
    return join(config.cacheDir, storedPath);
}

async function extractPass(videoPath, outDir, vf, prefix, maxOutputFrames, config) {
    const args = [
        '-hide_banner',
        '-nostats',
        '-i',
        videoPath,
        '-vf',
        vf,
        '-fps_mode',
        'vfr',
        // Bound ffmpeg itself: without this, a fast-cut long video can write an
        // unbounded number of JPEGs before the post-hoc gap filter ever runs.
        '-frames:v',
        String(maxOutputFrames),
        '-q:v',
        '4',
        join(outDir, `${prefix}-%06d.jpg`),
    ];
    let stderr;
    try {
        stderr = await runFfmpeg(args, config, EXTRACT_TIMEOUT_MS);
    }
    catch (err) {
        // ffmpeg exits non-zero when a select filter matches no frames at all —
        // "Output file is empty, nothing was encoded" (≤v7) or "Nothing was
        // written into output file … received no packets" (v8+). That is a valid
        // outcome (static video) — signal zero frames so the caller can fall back.
        if (err instanceof VcmError && /produced no frames/i.test(err.message)) {
            return [];
        }
        throw err;
    }
    // Output files <prefix>-000001.jpg… are 1-indexed in showinfo order (n: 0-based).
    return parseShowinfo(stderr).map((f) => ({
        tsMs: f.tsMs,
        width: f.width,
        height: f.height,
        rawPath: join(outDir, `${prefix}-${String(f.index + 1).padStart(6, '0')}.jpg`),
    }));
}
/**
 * Extract keyframes from a video file into `<videoDir>/frames/` (via a staging
 * dir swapped in on success). Always captures the opening frame; scene-change
 * detection covers the rest; falls back to interval sampling for static video.
 */
export async function extractFrames(videoPath, videoDir, config, durationS) {
    const framesDir = join(videoDir, 'frames');
    const stagingDir = join(videoDir, 'frames.staging');
    rmSync(stagingDir, { recursive: true, force: true });
    mkdirSync(stagingDir, { recursive: true });
    const scale = `scale='min(${STORE_WIDTH},iw)':-2`;
    // Opening frame: scene detection only fires on changes, so t=0 is captured
    // explicitly — otherwise peek_frame(0) would return the first *cut* instead.
    const first = await extractPass(videoPath, stagingDir, `${scale},showinfo`, 'zero', 1, config);
    let scene = await extractPass(videoPath, stagingDir, `select='gt(scene,${config.sceneThreshold})',${scale},showinfo`, 'scene', config.maxFrames * 3, config);
    if (scene.length === 0) {
        // Static video (single slide, fixed camera): sample on an interval instead.
        // ffmpeg 8's fps filter emits nothing for videos shorter than the period,
        // so clamp the interval to half the duration when we know it.
        const interval = durationS && durationS > 0 ? Math.max(1, Math.min(60, Math.floor(durationS / 2))) : 60;
        scene = await extractPass(videoPath, stagingDir, `fps=1/${interval},${scale},showinfo`, 'iv', config.maxFrames * 3, config);
    }
    const all = [...first, ...scene].sort((a, b) => a.tsMs - b.tsMs);
    const kept = filterByGap(all, config.minFrameGapS * 1000, config.maxFrames);
    const keptPaths = new Set();
    const results = [];
    for (const f of kept) {
        const finalName = `${String(f.tsMs).padStart(9, '0')}.jpg`;
        renameSync(f.rawPath, join(stagingDir, finalName));
        keptPaths.add(finalName);
        results.push({
            tsMs: f.tsMs,
            width: f.width,
            height: f.height,
            // Relative to the cache root, not absolute. The absolute form made the whole
            // store non-relocatable: moving the checkout left 69 frame rows pointing at a
            // directory that no longer existed, and peek_frame failed with ENOENT while
            // search and transcript kept working. Resolved via resolveFramePath().
            path: relative(config.cacheDir, join(framesDir, finalName)),
        });
    }
    for (const file of readdirSync(stagingDir)) {
        if (!keptPaths.has(file))
            rmSync(join(stagingDir, file), { force: true });
    }
    // Swap the new generation in only now that it is complete.
    rmSync(framesDir, { recursive: true, force: true });
    renameSync(stagingDir, framesDir);
    return results;
}
/** Re-encode a stored frame to ≤maxWidth for compact MCP image payloads. */
export async function reencodeFrame(srcPath, destPath, maxWidth, config) {
    await runFfmpeg([
        '-hide_banner',
        '-nostats',
        '-y',
        '-i',
        srcPath,
        '-vf',
        `scale='min(${maxWidth},iw)':-2`,
        '-q:v',
        '5',
        destPath,
    ], config, IMAGE_OP_TIMEOUT_MS);
}
/** Crop a normalized bbox out of a stored frame, upscaling small crops ≤2×. */
export async function cropFrame(srcPath, destPath, frameW, frameH, bbox, config) {
    const [x0, y0, x1, y1] = bbox;
    const x = Math.round(x0 * frameW);
    const y = Math.round(y0 * frameH);
    const w = Math.max(8, Math.round((x1 - x0) * frameW));
    const h = Math.max(8, Math.round((y1 - y0) * frameH));
    await runFfmpeg([
        '-hide_banner',
        '-nostats',
        '-y',
        '-i',
        srcPath,
        '-vf',
        `crop=${w}:${h}:${x}:${y},scale='min(1024,iw*2)':-2`,
        '-q:v',
        '4',
        destPath,
    ], config, IMAGE_OP_TIMEOUT_MS);
}

/** Read width/height from a JPEG's SOF segment without decoding pixels. */
export function jpegSize(buf) {
    let i = 2;
    while (i + 9 < buf.length) {
        if (buf[i] !== 0xFF) break;
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
            return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
    }
    return null;
}
//# sourceMappingURL=frames.js.map