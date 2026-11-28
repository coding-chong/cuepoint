import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { toToolError } from '../errors.js';
import { reencodeFrame, resolveFramePath } from '../pipeline/frames.js';
import { formatMs, parseTimestamp } from '../utils/time.js';
import { frameOcrBlocks, getVideoRow, imageContent, ingestStateNote, nearestFrame, } from './shared.js';
const run = promisify(execFile);
export const name = 'peek_frame';
export const description = 'Fetch the indexed keyframe nearest to a timestamp: the image itself (for you to look at) plus ' +
    'its OCR text with normalized bounding boxes and a rough class (code / slide / talking_head / ' +
    'other). Use after search_videos or the timeline points you at a moment. Set return_image=false ' +
    'for OCR text only (cheaper). For dense on-screen text, follow up with crop_region on a bbox.';
export const inputSchema = {
    video_id: z.string().describe('The video_id returned by ingest_video'),
    timestamp: z
        .union([z.string(), z.number()])
        .describe('Target time: seconds (90), MM:SS (1:30), or H:MM:SS'),
    return_image: z.boolean().optional().describe('Include the frame image (default true)'),
};
const ocrBlockSchema = z.object({
    text: z.string(),
    bbox: z.array(z.number()).length(4),
    conf: z.number(),
});
export const outputSchema = {
    video_id: z.string(),
    requested_timestamp_seconds: z.number().nonnegative(),
    frame_timestamp_seconds: z.number().nonnegative(),
    class: z.string().nullable(),
    source: z.enum(['keyframe', 'recording']),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    ocr: z.array(ocrBlockSchema),
};
const PEEK_WIDTH = 1024;
const NEAR_TOLERANCE_MS = 15_000;
let tmpCounter = 0;
export function handler(deps) {
    return async (args) => {
        try {
            const row = getVideoRow(deps.db, args.video_id);
            deps.cache.touchVideo(row.id);
            const note = ingestStateNote(row, deps.ingest);
            const tsMs = parseTimestamp(args.timestamp);
            const frame = nearestFrame(deps.db, row.id, tsMs);
            // Stored keyframes come from scene detection, so a talking-head recording stores one
            // every 20-25 seconds and only 45% of sentences had a picture inside them. Serving the
            // nearest stored frame answers a different question than the one asked. When the gap is
            // large and the recording is still on disk, seek and extract the exact frame instead:
            // one ffmpeg seek costs about a tenth of a second, far less than storing hundreds of
            // frames nobody will look at.
            const gapMs = Math.abs(frame.ts_ms - tsMs);
            const recording = typeof row.source_url === 'string' && /^[A-Za-z]:[\\/]|^\//.test(row.source_url) ? row.source_url : null;
            const canExtract = gapMs > NEAR_TOLERANCE_MS && !!recording && existsSync(recording);
            let onDemandPath = null;
            if (canExtract) {
                onDemandPath = join(tmpdir(), `vcm-peek-exact-${process.pid}-${++tmpCounter}.jpg`);
                await run(deps.config.ffmpegBin, ['-hide_banner', '-loglevel', 'error', '-ss', String(tsMs / 1000), '-i', recording, '-frames:v', '1', '-vf', `scale=${PEEK_WIDTH}:-1`, '-q:v', '3', '-y', onDemandPath], { timeout: 60000 });
            }
            const shownMs = canExtract ? tsMs : frame.ts_ms;
            // OCR blocks belong to the stored keyframe, so they cannot describe an on-demand frame.
            const blocks = canExtract ? [] : frameOcrBlocks(deps.db, frame);
            const lines = [];
            lines.push(`Frame at [${formatMs(shownMs)}] (requested [${formatMs(tsMs)}]) · ${canExtract ? 'extracted from the recording' : `class=${frame.class ?? '?'}`} · ${frame.width}x${frame.height}`);
            if (canExtract) {
                lines.push(`Note: no stored keyframe within ${NEAR_TOLERANCE_MS / 1000}s, so this frame was extracted at the exact time. It has no OCR text.`);
            }
            else if (gapMs > NEAR_TOLERANCE_MS) {
                lines.push(`Note: nearest keyframe is ${Math.round(gapMs / 1000)}s away — the screen likely did not change in between.`);
            }
            if (blocks.length > 0) {
                lines.push('', 'OCR (text @ [x0,y0,x1,y1] normalized):');
                for (const b of blocks) {
                    lines.push(`- "${b.text}" @ [${b.bbox.join(',')}] conf=${b.conf}`);
                }
            }
            else {
                lines.push('', 'No OCR text detected on this frame.');
            }
            if (note)
                lines.push('', note);
            const content = [];
            if (args.return_image !== false && onDemandPath) {
                try {
                    content.push(imageContent(readFileSync(onDemandPath).toString('base64')));
                }
                finally {
                    rmSync(onDemandPath, { force: true });
                }
            }
            else if (args.return_image !== false) {
                if (frame.width > PEEK_WIDTH) {
                    // Unique name: concurrent peeks of the same frame must not collide.
                    const tmpPath = join(tmpdir(), `vcm-peek-${process.pid}-${++tmpCounter}.jpg`);
                    try {
                        await reencodeFrame(resolveFramePath(deps.config, frame.path), tmpPath, PEEK_WIDTH, deps.config);
                        content.push(imageContent(readFileSync(tmpPath).toString('base64')));
                    }
                    finally {
                        rmSync(tmpPath, { force: true });
                    }
                }
                else {
                    content.push(imageContent(readFileSync(resolveFramePath(deps.config, frame.path)).toString('base64')));
                }
            }
            content.push({ type: 'text', text: lines.join('\n') });
            return {
                content,
                structuredContent: {
                    video_id: row.id,
                    requested_timestamp_seconds: tsMs / 1000,
                    frame_timestamp_seconds: shownMs / 1000,
                    class: canExtract ? null : frame.class,
                    source: canExtract ? 'recording' : 'keyframe',
                    width: frame.width,
                    height: frame.height,
                    ocr: blocks,
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    };
}
//# sourceMappingURL=peek-frame.js.map