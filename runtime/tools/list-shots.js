import { z } from 'zod';
import { toToolError } from '../errors.js';
import { buildShots, detectCuts } from '../pipeline/shots.js';
import { formatMs, parseTimestamp } from '../utils/time.js';
import { getVideoRow, textResult } from './shared.js';

export const name = 'list_shots';
export const description = 'List the shots (camera cuts) in a time range: where the picture actually changes, with each ' +
    'span\'s start and duration. Text only — no images. Use it to land on the right frame when the wording and the ' +
    'picture do not turn over together: search_videos says what was said, this says when the shot changed, and the ' +
    'two rarely agree. Pick a shot, then peek_frame its start. Frame numbers are 1-based.',

export const inputSchema = {
    video_id: z.string().describe('The video_id returned by ingest_video'),
    start: z.union([z.string(), z.number()]).optional().describe('Range start (default 0)'),
    end: z.union([z.string(), z.number()]).optional().describe('Range end (default: whole recording)'),
    limit: z.number().int().positive().max(200).optional().describe('Max shots to list (default 60)'),
};

export const outputSchema = {
    video_id: z.string(),
    total_shots: z.number().int().nonnegative(),
    shots: z.array(z.object({
        index: z.number().int().positive(),
        start_seconds: z.number().nonnegative(),
        duration_seconds: z.number().nonnegative(),
    })),
};

/** Cut detection is one decode pass, so the result is cached per video after the first call. */
async function shotsFor(deps, row) {
    const cached = deps.db.prepare('SELECT start_ms, end_ms FROM shots WHERE video_id = ? ORDER BY start_ms').all(row.id);
    if (cached.length > 0)
        return cached;
    const recording = typeof row.source_url === 'string' && /^[A-Za-z]:[\\/]|^\//.test(row.source_url) ? row.source_url : null;
    if (!recording)
        return [];
    const cuts = await detectCuts(deps.config, recording);
    const durationMs = Math.round((row.duration_s ?? 0) * 1000);
    if (durationMs <= 0)
        return [];
    const shots = buildShots(cuts, durationMs);
    const insert = deps.db.prepare('INSERT OR REPLACE INTO shots (video_id, start_ms, end_ms) VALUES (?, ?, ?)');
    for (const s of shots)
        insert.run(row.id, s.start_ms, s.end_ms);
    return shots;
}

export function handler(deps) {
    return async (args) => {
        try {
            const row = getVideoRow(deps.db, args.video_id);
            const all = await shotsFor(deps, row);
            if (all.length === 0)
                return textResult(`No shot list for ${row.id}: the recording is no longer on disk, so the cuts cannot be detected.`);
            const from = args.start === undefined ? 0 : parseTimestamp(args.start);
            const to = args.end === undefined ? Number.MAX_SAFE_INTEGER : parseTimestamp(args.end);
            const inside = all.filter((s) => s.end_ms > from && s.start_ms < to);
            const shown = inside.slice(0, args.limit ?? 60);
            const lines = shown.map((s, i) => {
                const n = all.indexOf(s) + 1;
                return `#${n} [${formatMs(s.start_ms)}] ${((s.end_ms - s.start_ms) / 1000).toFixed(1)}s`;
            });
            const head = `${shown.length} of ${inside.length} shots in [${formatMs(from)}–${formatMs(Math.min(to, all[all.length - 1].end_ms))}]`;
            const tail = shown.length < inside.length ? `\n(${inside.length - shown.length} more — raise limit or narrow the range)` : '';
            return {
                ...textResult([head, ...lines].join('\n') + tail),
                structuredContent: {
                    video_id: row.id,
                    total_shots: all.length,
                    shots: shown.map((s) => ({
                        index: all.indexOf(s) + 1,
                        start_seconds: s.start_ms / 1000,
                        duration_seconds: (s.end_ms - s.start_ms) / 1000,
                    })),
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    };
}