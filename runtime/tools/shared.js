import { VcmError } from '../errors.js';
export function textResult(text) {
    return { content: [{ type: 'text', text }] };
}
export function jsonResult(obj) {
    return { ...textResult(JSON.stringify(obj, null, 1)), structuredContent: obj };
}
export function getVideoRow(db, videoId) {
    const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
    if (!row) {
        throw new VcmError('NOT_INGESTED', `No video with id "${videoId}" in the index. Call ingest_video with the URL first, or list_videos to see what is available.`);
    }
    return row;
}
const DETAIL_MAX = 300;
/**
 * Ingest-state note for partial or stale results, or null when the video is
 * fully ingested with no warnings. Tools serve whatever data exists and
 * append this so the agent knows what it is looking at — a mid-ingest video's
 * transcript is usable the moment its rows land, without waiting for frames.
 */
export function ingestStateNote(row, ingest) {
    const detail = (row.error_detail ?? 'unknown').slice(0, DETAIL_MAX);
    if (row.stage === 'done') {
        return row.error_code ? `Note: ingest completed with warnings: ${detail}` : null;
    }
    if (row.stage === 'error') {
        return `Note: the last ingest FAILED [${row.error_code}]: ${detail}. Any data shown is from an earlier successful ingest. Re-run ingest_video with force=true.`;
    }
    const running = ingest.isRunning(row.id);
    return `Note: ingest in progress (stage=${row.stage}${running ? '' : ' — stalled; re-run ingest_video with force=true'}); results may be partial.`;
}
export function segmentCount(db, videoId) {
    const r = db.prepare('SELECT COUNT(*) AS n FROM segments WHERE video_id = ?').get(videoId);
    return r.n;
}
/** Nearest indexed keyframe to a timestamp; throws with guidance if none exist. */
export function nearestFrame(db, videoId, tsMs) {
    const frame = db
        .prepare('SELECT * FROM frames WHERE video_id = ? ORDER BY ABS(ts_ms - ?) LIMIT 1')
        .get(videoId, tsMs);
    if (!frame) {
        throw new VcmError('STAGE_NOT_READY', `No keyframes indexed for ${videoId}. Visual indexing may have been skipped (visual=false), failed (check get_ingest_status), or is still running. Re-ingest with force=true to retry.`);
    }
    return frame;
}
/** OCR blocks of a frame with bboxes normalized to 0..1 of the frame. */
export function frameOcrBlocks(db, frame) {
    const rows = db
        .prepare('SELECT text, bbox_json, conf FROM ocr_blocks WHERE frame_id = ? ORDER BY id')
        .all(frame.id);
    return rows.map((r) => {
        const px = (r.bbox_json ? JSON.parse(r.bbox_json) : [0, 0, 0, 0]);
        const n = (v, d) => Math.round((v / d) * 1000) / 1000;
        return {
            text: r.text,
            bbox: [
                n(px[0] ?? 0, frame.width),
                n(px[1] ?? 0, frame.height),
                n(px[2] ?? 0, frame.width),
                n(px[3] ?? 0, frame.height),
            ],
            conf: r.conf,
        };
    });
}
export function imageContent(base64) {
    return { type: 'image', data: base64, mimeType: 'image/jpeg' };
}
//# sourceMappingURL=shared.js.map