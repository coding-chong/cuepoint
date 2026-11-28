import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { VcmError, toToolError } from '../errors.js';
import { resolveFramePath } from '../pipeline/frames.js';
import { formatMs, parseTimestamp } from '../utils/time.js';
import { getVideoRow, imageContent, ingestStateNote, nearestFrame } from './shared.js';
const run = promisify(execFile);
export const name = 'sample_frames';
export const description = 'FALLBACK for visual localisation only — do not call this before reading the transcript. ' +
    'It returns ONE contact sheet: N evenly spaced thumbnails from a time range, each stamped with its ' +
    'own timestamp, so you can see where something happens. Use it when the question is about what is ' +
    'on screen and search_videos cannot name a moment (pure B-roll, no narration, a shot you have to ' +
    'find by eye). The cells are small: this locates a moment, it cannot read small on-screen text. ' +
    'Call peek_frame with the timestamp you found to actually read it. If a cell is black, the sample ' +
    'landed on a transition — rescan a narrower range.';
export const inputSchema = {
    video_id: z.string().describe('The video_id returned by ingest_video'),
    start: z.union([z.string(), z.number()]).optional().describe('Range start: seconds, MM:SS or H:MM:SS. Default 0.'),
    end: z.union([z.string(), z.number()]).optional().describe('Range end. Default: end of video.'),
    count: z.number().int().min(1).max(12).optional().describe('Cells to sample (default 12, max 12).'),
    cell_width: z.number().int().min(160).max(640).optional().describe('Width of each cell in pixels (default 320).'),
    cols: z.number().int().min(1).max(4).optional().describe('Cells across (default 4, or the count when smaller). Use 2 for a 2x2 grid inside one short range, where each cell can then be 640 px and burned-in subtitles stay readable.'),
};
export const outputSchema = {
    video_id: z.string(),
    start_seconds: z.number().nonnegative(),
    end_seconds: z.number().nonnegative(),
    cells: z.array(z.object({ index: z.number(), timestamp_seconds: z.number() })),
    source: z.enum(['video', 'keyframes']),
};
/**
 * Evenly spaced sample times, inclusive of both ends.
 *
 * Pure and exported so the arithmetic is testable: an off-by-one here shifts every timestamp in
 * the sheet, and the model reads the sheet by the timestamps printed on it.
 */
export function sampleTimes(startMs, endMs, count) {
    if (count < 1)
        return [];
    if (count === 1)
        return [Math.round((startMs + endMs) / 2)];
    const span = Math.max(0, endMs - startMs);
    const step = span / (count - 1);
    return Array.from({ length: count }, (_, i) => Math.round(startMs + step * i));
}

/** Grid geometry, clamped so the whole sheet stays under the size a vision model downsamples at. */
export function gridFor(count, cellWidth, requestedCols) {
    const cols = Math.max(1, Math.min(requestedCols ?? 4, 4, count));
    const rows = Math.ceil(count / cols);
    const width = Math.min(1920, cols * cellWidth);
    return { cols, rows, width };
}

const FONT_CANDIDATES = [
    'C:\\Windows\\Fonts\\arial.ttf',
    'C:\\Windows\\Fonts\\segoeui.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
];
function fontFile(exists) {
    return FONT_CANDIDATES.find((f) => exists(f)) ?? null;
}

export function handler(deps, io = {}) {
    const exec = io.exec ?? run;
    const exists = io.exists ?? ((p) => {
        try {
            readFileSync(p, { flag: 'r' });
            return true;
        }
        catch {
            return false;
        }
    });
    return async (args) => {
        const work = mkdtempSync(join(tmpdir(), 'vcm-sheet-'));
        try {
            const row = getVideoRow(deps.db, args.video_id);
            deps.cache.touchVideo(row.id);
            const note = ingestStateNote(row, deps.ingest);
            const startMs = args.start === undefined ? 0 : parseTimestamp(args.start);
            const endMs = args.end === undefined ? Math.round((row.duration_s ?? 0) * 1000) : parseTimestamp(args.end);
            if (endMs <= startMs) {
                throw new VcmError('UNSUPPORTED_URL', `end (${formatMs(endMs)}) must be after start (${formatMs(startMs)})`);
            }
            const count = args.count ?? 12;
            const cellWidth = args.cell_width ?? 320;
            // The last sample can land exactly on the final frame or past it, where seek finds
            // nothing and ffmpeg errors — which killed the whole sheet on the default range.
            const safeEnd = Math.max(startMs, endMs - 500);
            const times = sampleTimes(startMs, Math.min(endMs, safeEnd), count);
            const grid = gridFor(count, cellWidth, args.cols);
            // Prefer the recording: -ss before -i seeks instead of decoding, which is the difference
            // between a second and a minute on a 30-minute video.
            const sourcePath = typeof row.source_url === 'string' && /^[A-Za-z]:[\\/]|^\//.test(row.source_url) ? row.source_url : null;
            const useVideo = !!sourcePath && exists(sourcePath);
            const font = fontFile(exists);
            const cellDir = join(work, 'cells');
            mkdirSync(cellDir, { recursive: true });
            for (let i = 0; i < times.length; i++) {
                const dest = join(cellDir, String(i + 1).padStart(3, '0') + '.jpg');
                const label = formatMs(times[i]).replace(/:/g, '\\:');
                const draw = font
                    ? `,drawtext=fontfile='${font.replace(/\\/g, '/').replace(/:/g, '\\:')}':text='${label}':x=6:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6`
                    : '';
                if (useVideo) {
                    try {
                        await exec(deps.config.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-ss', String(times[i] / 1000), '-i', sourcePath, '-frames:v', '1', '-vf', `scale=${cellWidth}:-1${draw}`, '-q:v', '4', '-y', dest], { timeout: 60000 });
                        continue;
                    }
                    catch {
                        // A seek that lands past the last frame, or a corrupt stretch, must not cost
                        // the caller the other eleven. Fall through to the stored keyframe.
                    }
                }
                {
                    // No recording on disk: fall back to the keyframes that were extracted at ingest.
                    const frame = nearestFrame(deps.db, row.id, times[i]);
                    await exec(deps.config.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-i', resolveFramePath(deps.config, frame.path), '-frames:v', '1', '-vf', `scale=${cellWidth}:-1${draw}`, '-q:v', '4', '-y', dest], { timeout: 60000 });
                }
            }
            const sheetPath = join(work, 'sheet.jpg');
            await exec(deps.config.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-framerate', '1', '-i', join(cellDir, '%03d.jpg'), '-vf', `tile=${grid.cols}x${grid.rows}:padding=6:margin=6`, '-frames:v', '1', '-q:v', '4', '-y', sheetPath], { timeout: 60000 });
            const lines = [];
            lines.push(`Contact sheet: ${times.length} cells, ${grid.cols} across, ${grid.rows} down. Read left to right, top to bottom.`);
            lines.push(`Range ${formatMs(startMs)}–${formatMs(endMs)} · sampled from ${useVideo ? 'the recording' : 'stored keyframes'}.`);
            lines.push('');
            for (let i = 0; i < times.length; i++)
                lines.push(`#${i + 1} @ ${formatMs(times[i])}`);
            lines.push('');
            lines.push('These cells locate a moment; they cannot resolve small on-screen text. Call peek_frame at the timestamp you picked to read it.');
            if (!font)
                lines.push('Note: no font was available, so cells are not stamped — use the numbered list above.');
            if (note)
                lines.push('', note);
            const content = [
                imageContent(readFileSync(sheetPath).toString('base64')),
                { type: 'text', text: lines.join('\n') },
            ];
            return {
                content,
                structuredContent: {
                    video_id: row.id,
                    start_seconds: startMs / 1000,
                    end_seconds: endMs / 1000,
                    cells: times.map((t, i) => ({ index: i + 1, timestamp_seconds: t / 1000 })),
                    source: useVideo ? 'video' : 'keyframes',
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
        finally {
            rmSync(work, { recursive: true, force: true });
        }
    };
}