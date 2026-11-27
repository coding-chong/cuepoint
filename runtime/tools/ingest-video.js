import { z } from 'zod';
import { toToolError } from '../errors.js';
import { jsonResult } from './shared.js';
export const name = 'ingest_video';
export const description = 'Start (or reuse) ingestion of a video into the local index. Accepts a YouTube URL, a bare ' +
    '11-character YouTube video ID, or an absolute path to a local video file. Returns immediately ' +
    'with a video_id and job stage — ingestion runs in the background (typically seconds for ' +
    'metadata+captions). Poll get_ingest_status until stage=done, then use get_video_timeline, ' +
    'get_transcript, and search_videos. Re-ingest a failed or stale video with force=true.';
export const inputSchema = {
    url_or_path: z.string().describe('YouTube URL, YouTube video ID, or local video file path'),
    whisper_fallback: z
        .boolean()
        .optional()
        .describe('Transcribe locally with whisper when the video has no captions (slower: roughly real-time ' +
        'on CPU; the ggml model auto-downloads on first use). Ignored when captions exist.'),
    force: z.boolean().optional().describe('Re-ingest even if the video is already indexed'),
    visual: z
        .boolean()
        .optional()
        .describe('Download the video and index keyframes for peek_frame/crop_region (default true). ' +
        'Keyframes are what the vision model looks at, so this is the expensive but essential part. ' +
        'On-screen-text OCR is separate and off by default: enable it with VCM_OCR=on when keyword ' +
        'search over screen text is actually needed.'),
    embed: z
        .boolean()
        .optional()
        .describe('Embed transcript+screen text for semantic search_videos matching (default true)'),
};
export const outputSchema = {
    video_id: z.string(),
    stage: z.string(),
    cached: z.boolean(),
    already_running: z.boolean(),
    next: z.string(),
};
export function handler(deps) {
    return async (args) => {
        try {
            const res = deps.ingest.start(args.url_or_path, {
                whisperFallback: args.whisper_fallback,
                force: args.force,
                visual: args.visual,
                embed: args.embed,
            });
            return jsonResult({
                video_id: res.videoId,
                stage: res.stage,
                cached: res.cached,
                already_running: res.alreadyRunning,
                next: res.cached
                    ? 'Video is already indexed. Query it, save the resulting note elsewhere, then call delete_video to release its assets.'
                    : 'Ingestion started in the background. Poll get_ingest_status until stage=done; after saving the resulting note elsewhere, call delete_video.',
            });
        }
        catch (err) {
            return toToolError(err);
        }
    };
}
//# sourceMappingURL=ingest-video.js.map