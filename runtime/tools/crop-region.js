import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { VcmError, toToolError } from '../errors.js';
import { cropFrame, extractFrameAt, jpegSize, resolveFramePath } from '../pipeline/frames.js';
import { existsSync } from 'node:fs';
import { formatMs, parseTimestamp } from '../utils/time.js';
import { frameOcrBlocks, getVideoRow, imageContent, ingestStateNote, nearestFrame, } from './shared.js';
export const name = 'crop_region';
export const description = 'Zoom into a sub-region of the keyframe nearest a timestamp (an IDE panel, a diagram, a ' +
    'terminal) for high-density inspection. Returns the cropped image (upscaled up to 2x) plus the ' +
    'OCR text falling inside the region. bbox is [x0,y0,x1,y1] normalized 0..1 — take it from ' +
    'peek_frame OCR output or estimate visually from the peeked frame.';
export const inputSchema = {
    video_id: z.string().describe('The video_id returned by ingest_video'),
    timestamp: z
        .union([z.string(), z.number()])
        .describe('Target time: seconds (90), MM:SS (1:30), or H:MM:SS'),
    bbox: z
        .array(z.number().min(0).max(1))
        .length(4)
        .describe('[x0, y0, x1, y1] normalized to the frame (0,0 = top-left)'),
};
export const outputSchema = {
    video_id: z.string(),
    requested_timestamp_seconds: z.number().nonnegative(),
    frame_timestamp_seconds: z.number().nonnegative(),
    bbox: z.array(z.number()).length(4),
    class: z.string().nullable(),
    ocr: z.array(z.object({ text: z.string(), conf: z.number() })),
};
let tmpCounter = 0;
function intersects(a, b) {
    return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}
export function handler(deps) {
    return async (args) => {
        try {
            const [x0, y0, x1, y1] = args.bbox;
            if (x1 - x0 < 0.01 || y1 - y0 < 0.01) {
                throw new VcmError('UNSUPPORTED_URL', 'bbox must be [x0,y0,x1,y1] with x1>x0 and y1>y0 (normalized 0..1).');
            }
            const row = getVideoRow(deps.db, args.video_id);
            deps.cache.touchVideo(row.id);
            const note = ingestStateNote(row, deps.ingest);
            const tsMs = parseTimestamp(args.timestamp);
            const frame = nearestFrame(deps.db, row.id, tsMs);
            // Same rule as peek_frame, and it matters more here: cropping the nearest keyframe when
            // the caller asked for a time 20 s away returns a zoom on the wrong shot, and nothing
            // in the reply says so. Seek the recording instead when the gap is large.
            const gapMs = Math.abs(frame.ts_ms - tsMs);
            const recording = typeof row.source_url === 'string' && /^[A-Za-z]:[\\/]|^\//.test(row.source_url) ? row.source_url : null;
            const exactPath = gapMs > 15000 && recording && existsSync(recording)
                ? await extractFrameAt(deps.config, recording, tsMs, { width: null })
                : null;
            const sourcePath = exactPath ?? resolveFramePath(deps.config, frame.path);
            // The frame being cropped is not always the stored keyframe: an exact extraction can
            // have a different resolution, and bbox coordinates are normalized to THAT image.
            let cropW = frame.width;
            let cropH = frame.height;
            if (exactPath) {
                const size = jpegSize(readFileSync(exactPath));
                if (size) { cropW = size.width; cropH = size.height; }
            }
            // Unique name: concurrent crops of the same frame must not collide.
            const tmpPath = join(tmpdir(), `vcm-crop-${process.pid}-${++tmpCounter}.jpg`);
            let base64;
            try {
                await cropFrame(sourcePath, tmpPath, cropW, cropH, [x0, y0, x1, y1], deps.config);
            }
            catch (err) {
                if (exactPath) rmSync(exactPath, { force: true });
                throw err;
            }
            try {
                base64 = readFileSync(tmpPath).toString('base64');
            }
            finally {
                rmSync(tmpPath, { force: true });
                if (exactPath) rmSync(exactPath, { force: true });
            }
            const inRegion = frameOcrBlocks(deps.db, frame).filter((b) => intersects(b.bbox, [x0, y0, x1, y1]));
            const lines = [
                `Crop [${x0},${y0},${x1},${y1}] of frame at [${formatMs(exactPath ? tsMs : frame.ts_ms)}]${exactPath ? ' (extracted at the exact time)' : ` · class=${frame.class ?? '?'}`}`,
                ...(inRegion.length > 0
                    ? ['', 'OCR inside region:', ...inRegion.map((b) => `- "${b.text}" (conf=${b.conf})`)]
                    : ['', 'No OCR text inside this region — read the image directly.']),
                ...(note ? ['', note] : []),
            ];
            return {
                content: [imageContent(base64), { type: 'text', text: lines.join('\n') }],
                structuredContent: {
                    video_id: row.id,
                    requested_timestamp_seconds: tsMs / 1000,
                    frame_timestamp_seconds: (exactPath ? tsMs : frame.ts_ms) / 1000,
                    bbox: [x0, y0, x1, y1],
                    class: exactPath ? null : frame.class,
                    ocr: inRegion.map((block) => ({ text: block.text, conf: block.conf })),
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    };
}
//# sourceMappingURL=crop-region.js.map