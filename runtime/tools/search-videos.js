import { z } from 'zod';
import { toToolError } from '../errors.js';
import { escapeLike, normalizeWithMap } from '../normalize.js';
import { buildFtsMatch, isFunctionWord, routeQuery } from '../query-route.js';
import { rrfFuse } from '../utils/rrf.js';
import { formatMs } from '../utils/time.js';
import { textResult } from './shared.js';

/** Recall window per list before fusion. Small windows drop the most precise hit
 *  when a video mentions one term often and another rarely. */
const RECALL = 60;

/**
 * Highlight matched terms inside the ORIGINAL text.
 *
 * SQLite's snippet() cannot be used here: the FTS index stores normalized text, so
 * a snippet would show `nameerror` with its original spacing and capitalisation
 * stripped, and the LIKE path cannot call snippet() at all. Mapping positions back
 * through normToRaw keeps the two paths producing identical output.
 */
function highlight(segment, terms) {
    const { raw, norm, normToRaw } = normalizeWithMap(segment);
    if (!norm || normToRaw.length === 0)
        return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
    let best = null;
    for (const term of terms) {
        const at = norm.indexOf(term);
        if (at < 0) continue;
        if (!best || term.length > best.term.length) best = { at, term };
    }
    if (!best)
        return raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
    const startRaw = normToRaw[best.at];
    const endRaw = normToRaw[Math.min(best.at + best.term.length - 1, normToRaw.length - 1)] + 1;
    const from = Math.max(0, startRaw - 30);
    const to = Math.min(raw.length, endRaw + 30);
    const pre = (from > 0 ? '…' : '') + raw.slice(from, startRaw);
    const mid = `«${raw.slice(startRaw, endRaw)}»`;
    const post = raw.slice(endRaw, to) + (to < raw.length ? '…' : '');
    return pre + mid + post;
}
export const name = 'search_videos';
export const description = 'Hybrid search across all ingested videos: full-text AND semantic (dense embeddings) over ' +
    'both the spoken transcript and on-screen OCR text, fused by reciprocal rank. Returns hits labeled ' +
    '(speech) or (screen) with video, timestamp, and snippet. Follow up with get_transcript around ' +
    'a speech hit or peek_frame at a screen hit. Semantic matching finds paraphrases ("how do they ' +
    'avoid memory bugs") even when the exact words differ. A speech hit also carries its segment ' +
    'window and a position guess for the matched word — the guess is arithmetic over character ' +
    'counts, not timing, so treat it as a starting point and confirm by looking: peek_frame any ' +
    'second you choose, or sample_frames over the window to see each moment.';
export const inputSchema = {
    query: z.string().min(1).describe('Search terms or a natural-language question'),
    video_id: z.string().optional().describe('Restrict search to one video'),
    limit: z.number().int().positive().max(25).optional().describe('Max fused hits (default 8)'),
};
export const outputSchema = {
    query: z.string(),
    video_id: z.string().nullable(),
    hits: z.array(z.object({
        video_id: z.string(),
        title: z.string().nullable(),
        timestamp_seconds: z.number().nonnegative(),
        kind: z.enum(['speech', 'screen']),
        snippet: z.string(),
        estimated_term_seconds: z.number().nonnegative().nullable(),
        segment_start_seconds: z.number().nonnegative().nullable(),
        segment_end_seconds: z.number().nonnegative().nullable(),
        before: z.object({ timestamp_seconds: z.number().nonnegative(), text: z.string() }).nullable(),
        after: z.object({ timestamp_seconds: z.number().nonnegative(), text: z.string() }).nullable(),
    })),
    semantic_search: z.object({ available: z.boolean(), note: z.string().nullable() }),
};
export function filterLiveVectorHits(hits, liveVideoIds, limit) {
    return hits.filter((hit) => liveVideoIds.has(hit.video_id)).slice(0, limit);
}
export function loadLiveVideoTitles(db, hits) {
    const candidateIds = [...new Set(hits.map((hit) => hit.video_id))];
    if (candidateIds.length === 0)
        return new Map();
    const placeholders = candidateIds.map(() => '?').join(', ');
    const rows = db
        .prepare(`SELECT id, title FROM videos WHERE id IN (${placeholders})`)
        .all(...candidateIds);
    return new Map(rows.map((row) => [row.id, row.title]));
}
/** Trim to a readable length without cutting mid-sentence on the common short case. */
function clip(text) {
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

/**
 * The segment immediately before or after this one, by start time.
 *
 * Ordered by start_ms rather than by row id: segments can be re-ingested, and an id-ordered
 * neighbour would then be a segment from a different part of the recording.
 */
function neighbour(db, videoId, startMs, side) {
    const row = side === 'before'
        ? db
            .prepare('SELECT start_ms, text FROM segments WHERE video_id = ? AND start_ms < ? ORDER BY start_ms DESC LIMIT 1')
            .get(videoId, startMs)
        : db
            .prepare('SELECT start_ms, text FROM segments WHERE video_id = ? AND start_ms > ? ORDER BY start_ms ASC LIMIT 1')
            .get(videoId, startMs);
    return row ?? null;
}

/**
 * Where inside its segment the matched word probably sits.
 *
 * A segment is up to 12 s of continuous speech and only its start is known, so peeking at the
 * start answers a question the caller did not ask: the word may be eight seconds in, by which
 * time the picture has changed. Distributing the offset by character count costs nothing and
 * lands within a second or two, which is inside the same shot in most footage.
 *
 * Returns null rather than a guess when no content term appears verbatim: the transcript keeps
 * spaces the query does not, so a miss here means the ratio is unknown, not that it is zero.
 */
function estimateTermTime(db, videoId, startMs, terms) {
    // Located by (video, start) rather than by row id: the fused item does not always carry the id,
    // and a silent null here would just look like 'no estimate available' forever.
    const seg = db.prepare('SELECT start_ms, end_ms, text FROM segments WHERE video_id = ? AND start_ms = ?').get(videoId, startMs);
    if (!seg)
        return null;
    const best = terms
        .filter((t) => t.length > 1 && !isFunctionWord(t))
        .map((t) => ({ t, at: seg.text.indexOf(t) }))
        .filter((x) => x.at >= 0)
        .sort((a, b) => b.t.length - a.t.length || a.at - b.at)[0];
    if (!best)
        return { start_ms: seg.start_ms, end_ms: seg.end_ms, est_ms: null };
    // A proportion is a guess, and a guess is only usable when the caller can check it. The
    // segment window comes back with it so the guess can be replaced by looking: sample_frames
    // over [start, end] shows the burned-in subtitle in each cell, which is the actual answer.
    const ratio = (best.at + best.t.length / 2) / Math.max(1, seg.text.length);
    const est = Math.round(seg.start_ms + ratio * (seg.end_ms - seg.start_ms));
    return { start_ms: seg.start_ms, end_ms: seg.end_ms, est_ms: est };
}

export function handler(deps) {
    return async (args) => {
        try {
            const limit = args.limit ?? 8;
            const perList = Math.max(limit, 8);
            const route = routeQuery(args.query);
            const match = buildFtsMatch(route.trigram);
            const likeTerms = route.like;
            // FTS and LIKE are separate statements rather than one OR-ed query: a
            // trigram MATCH needs 3+ characters, and LIKE cannot use the FTS index.
            const speechFtsSql = `
        SELECT s.id AS ref_id, s.video_id, v.title, s.start_ms AS ts_ms, s.text AS body
        FROM segments_fts
        JOIN segments s ON s.id = segments_fts.rowid
        JOIN videos v ON v.id = s.video_id
        WHERE segments_fts MATCH @q
        ${args.video_id ? 'AND s.video_id = @vid' : ''}
        ORDER BY rank
        LIMIT @limit`;
            const screenFtsSql = `
        SELECT f.id AS ref_id, f.video_id, v.title, f.ts_ms, b.text AS body
        FROM ocr_fts
        JOIN ocr_blocks b ON b.id = ocr_fts.rowid
        JOIN frames f ON f.id = b.frame_id
        JOIN videos v ON v.id = f.video_id
        WHERE ocr_fts MATCH @q
        ${args.video_id ? 'AND f.video_id = @vid' : ''}
        ORDER BY rank
        LIMIT @limit`;

            const speech = [];
            const screen = [];
            const seen = new Set();
            // The same gate the LIKE query applies in SQL, enforced here instead so it also
            // covers the FTS path, which orders by rank and cannot express it in WHERE.
            // A row that only matches function words is the video saying 怎么 in an
            // unrelated sentence, not an answer to the question.
            // Two gates, because the two route families fail in opposite directions.
            //
            // The literal routes fail OPEN: a single-character LIKE branch matches almost
            // anything, so they need a hard requirement that the row actually says something
            // the query asked for.
            //
            // The vector route fails CLOSED on its own: it already carries a distance cutoff,
            // so adding a literal requirement on top only removes recall it had earned.
            // 女主为什么让人烦 segments to nothing (女主 and 让人烦 both shatter), and a literal
            // gate then demanded the verbatim phrase — while the vector route's best passage
            // sat at squared-L2 0.754, clearly on topic. That is a real answer destroyed by a
            // rule written for a different route's failure mode.
            //
            // The share-of-terms floor still applies to both when the query has terms to
            // share: one matched term out of six admitted an event-loop query because this
            // video says 事件 once. A third of the terms was measured, not chosen — across
            // eight genuine queries and four unrelated ones it keeps every positive (the
            // weakest places 1 of 3) and rejects every negative (the strongest places 1 of 6).
            const contentTerms = route.required.filter((t) => t !== route.whole && t.length > 1 && !isFunctionWord(t));
            const contentFloor = contentTerms.length >= 2 ? Math.ceil(contentTerms.length / 3) : 0;
            const matchesEnough = (text) => {
                let matched = 0;
                for (const term of contentTerms) {
                    if (text.includes(term))
                        matched++;
                }
                return matched >= contentFloor;
            };
            /** Literal routes: a row must say something the query asked for. */
            const gateLiteral = (body) => {
                const text = body ?? '';
                // Nothing survived segmentation (露琪亚 becomes 露 + 琪 + 亚, all single
                // characters, which are dropped as search terms). The verbatim query is then
                // the only honest requirement; without this fallback the gate is vacuous and
                // the single-character LIKE branch lets almost any row through.
                if (contentTerms.length === 0)
                    return text.includes(route.whole);
                if (contentFloor === 0)
                    return true;
                return matchesEnough(text);
            };
            /** Vector route: the cutoff is its bound; only the share-of-terms floor is added. */
            const gateVector = (body) => (contentFloor === 0 ? true : matchesEnough(body ?? ''));
            const collect = (target, rows) => {
                for (const row of rows) {
                    const key = `${target === speech ? 'seg' : 'frame'}-${row.ref_id}`;
                    if (seen.has(key))
                        continue;
                    if (!gateLiteral(row.body))
                        continue;
                    seen.add(key);
                    target.push({ ...row, key });
                }
            };
            const runWith = (sql, a, b, target) => {
                const params = {};
                for (const [k, v] of Object.entries(a))
                    params[k] = v;
                if (args.video_id)
                    params.vid = args.video_id;
                try {
                    collect(target, deps.db.prepare(sql).all(params));
                }
                catch {
                    // A malformed MATCH must not sink the whole search; the LIKE and
                    // semantic lists can still produce hits.
                }
            };
            if (match) {
                runWith(speechFtsSql, { q: match, limit: RECALL }, null, speech);
                runWith(screenFtsSql, { q: match, limit: RECALL }, null, screen);
            }
            // One query per table instead of one per term, ranked by how many of the
            // terms the row contains. Ranking by length alone silently dropped the
            // best row: a long sentence carrying three query words loses to short
            // rows carrying one, and a short Chinese query has no trigram path to
            // fall back on because every term is below three characters.
            if (likeTerms.length > 0) {
                const conds = likeTerms.map((_, i) => `text_norm LIKE @p${i} ESCAPE '\\'`);
                const score = likeTerms.map((_, i) => `(CASE WHEN text_norm LIKE @p${i} ESCAPE '\\' THEN 1 ELSE 0 END)`).join(' + ');
                const params = {};
                likeTerms.forEach((t, i) => { params[`p${i}`] = `%${escapeLike(t)}%`; });
                params.limit = RECALL;
                if (args.video_id)
                    params.vid = args.video_id;
                // Matching only a function word is not a match. Without this, 红烧肉怎么炖才
                // 软烂 returns segments that happen to contain 怎么, at rank 1, and RRF cannot
                // tell the difference between that and a real hit because it reads position
                // only. Both paths get the same gate so the two lists stay comparable.
                const requiredTerms = route.required.filter((t) => likeTerms.includes(t));
                let requireClause = '';
                if (requiredTerms.length > 0 && requiredTerms.length < likeTerms.length) {
                    const reqConds = [];
                    requiredTerms.forEach((t) => {
                        const idx = likeTerms.indexOf(t);
                        reqConds.push(`text_norm LIKE @p${idx} ESCAPE '\\'`);
                    });
                    requireClause = `AND (${reqConds.join(' OR ')})`;
                }
                const speechLike = `
        SELECT s.id AS ref_id, s.video_id, v.title, s.start_ms AS ts_ms, s.text AS body
        FROM segments s
        JOIN videos v ON v.id = s.video_id
        WHERE (${conds.join(' OR ')}) ${requireClause}
        ${args.video_id ? 'AND s.video_id = @vid' : ''}
        ORDER BY (${score}) DESC, length(s.text) ASC
        LIMIT @limit`;
                const screenLike = `
        SELECT f.id AS ref_id, f.video_id, v.title, f.ts_ms, b.text AS body
        FROM ocr_blocks b
        JOIN frames f ON f.id = b.frame_id
        JOIN videos v ON v.id = f.video_id
        WHERE (${conds.join(' OR ')}) ${requireClause}
        ${args.video_id ? 'AND f.video_id = @vid' : ''}
        ORDER BY (${score}) DESC, length(b.text) ASC
        LIMIT @limit`;
                runWith(speechLike, params, null, speech);
                runWith(screenLike, params, null, screen);
            }
            const hitTerms = [...route.trigram, ...likeTerms];
            const toRanked = (rows, kind) => rows.map((r) => ({
                key: r.key,
                item: {
                    video_id: r.video_id,
                    title: r.title,
                    ts_ms: r.ts_ms,
                    kind,
                    display: highlight(r.body, hitTerms),
                },
            }));
            const lists = [
                toRanked(speech, 'speech'),
                toRanked(screen, 'screen'),
            ];
            // Semantic list — skipped instantly when nothing was ever embedded, and
            // degrades to FTS-only (with a note) if the model/store misbehaves.
            let semanticNote = null;
            let semanticAvailable = false;
            try {
                const embed = await import('../pipeline/embed.js');
                if (await embed.hasVectors(deps.config)) {
                    const [queryVec] = await embed.embedTexts([args.query], deps.config);
                    const hits = await embed.searchVectors(queryVec, perList * 4, deps.config, args.video_id);
                    const liveVideos = loadLiveVideoTitles(deps.db, hits);
                    // The vector route was not gated at all, so an unrelated but long query
                    // could still arrive at rank 1: 143 segments of anime criticism answer
                    // 'Python 的异步编程里怎么避免事件循环被阻塞' at squared-L2 0.955, under the
                    // 1.0 cutoff, and it was fused as if it were an answer. A long sentence
                    // carries enough shared sentence structure to score high on any topic.
                    //
                    // So a multi-term query must place at least one content word literally.
                    // Single-term queries are exempt on purpose: '双标' is exactly the case
                    // where the video says 两套标准 and never the word itself, and gating it
                    // would delete the semantic route's only reason to exist.
                    lists.push(filterLiveVectorHits(hits.filter((h) => gateVector(h.text)), new Set(liveVideos.keys()), perList).map((h) => ({
                        key: h.id,
                        item: {
                            video_id: h.video_id,
                            title: liveVideos.get(h.video_id) ?? null,
                            ts_ms: h.ts_ms,
                            kind: h.kind,
                            display: h.text.length > 120 ? `${h.text.slice(0, 120)}…` : h.text,
                        },
                    })));
                    semanticAvailable = true;
                }
            }
            catch (err) {
                semanticNote = `Note: semantic search unavailable (${err instanceof Error ? err.message.slice(0, 150) : err}); showing full-text matches only.`;
            }
            const fused = rrfFuse(lists, limit);
            // A hit is one ASR segment, but speech does not respect segment boundaries: the
            // subject lands in one segment and the action in the next, so a question about what
            // she refused can match neither. Widening after fusion fixes that without touching
            // ranking — the scores and the order are already decided by this point, so no
            // neighbour can promote or demote anything.
            const withContext = fused.map((f) => ({
                f,
                term: f.item.kind === 'speech' ? estimateTermTime(deps.db, f.item.video_id, f.item.ts_ms, route.terms) : null,
                before: f.item.kind === 'speech' ? neighbour(deps.db, f.item.video_id, f.item.ts_ms, 'before') : null,
                after: f.item.kind === 'speech' ? neighbour(deps.db, f.item.video_id, f.item.ts_ms, 'after') : null,
            }));
            if (fused.length === 0) {
                const text = `No matches for "${args.query}"${args.video_id ? ` in ${args.video_id}` : ''}. Only ingested videos are searchable (speech needs captions or whisper, screen text needs visual indexing) — check list_videos.${semanticNote ? `\n${semanticNote}` : ''}`;
                return {
                    ...textResult(text),
                    structuredContent: {
                        query: args.query,
                        video_id: args.video_id ?? null,
                        hits: [],
                        semantic_search: { available: semanticAvailable, note: semanticNote },
                    },
                };
            }
            for (const videoId of new Set(fused.map((hit) => hit.item.video_id))) {
                deps.cache.touchVideo(videoId);
            }
            const lines = [];
            for (const { f, before, after, term } of withContext) {
                // The guess comes with its window attached, because on its own it reads like a fact
                // and invites a peek at a second that may be wrong.
                const at = !term
                    ? ''
                    : term.est_ms === null
                        ? ` [段 ${formatMs(term.start_ms)}–${formatMs(term.end_ms)}]`
                        : ` [段 ${formatMs(term.start_ms)}–${formatMs(term.end_ms)}，词约 ${formatMs(term.est_ms)}]`;
                lines.push(`${f.item.video_id} [${formatMs(f.item.ts_ms)}] (${f.item.kind}) ${f.item.title ?? ''}${at} — ${f.item.display}`);
                // Labelled, because a neighbour is context and not a hit: without the label the
                // caller cannot tell what actually matched, and citation would drift by one segment.
                if (before)
                    lines.push(`    [上文 ${formatMs(before.start_ms)}] ${clip(before.text)}`);
                if (after)
                    lines.push(`    [下文 ${formatMs(after.start_ms)}] ${clip(after.text)}`);
            }
            if (semanticNote)
                lines.push(semanticNote);
            return {
                ...textResult(lines.join('\n')),
                structuredContent: {
                    query: args.query,
                    video_id: args.video_id ?? null,
                    hits: withContext.map(({ f, before, after, term }) => ({
                        video_id: f.item.video_id,
                        title: f.item.title,
                        timestamp_seconds: f.item.ts_ms / 1000,
                        kind: f.item.kind,
                        snippet: f.item.display,
                        // estimated_term_seconds is a guess; the window lets the caller replace it
                        // with an observation instead of trusting it.
                        estimated_term_seconds: term?.est_ms == null ? null : term.est_ms / 1000,
                        segment_start_seconds: term ? term.start_ms / 1000 : null,
                        segment_end_seconds: term ? term.end_ms / 1000 : null,
                        // Neighbours are context for reading the hit, never additional hits.
                        before: before ? { timestamp_seconds: before.start_ms / 1000, text: clip(before.text) } : null,
                        after: after ? { timestamp_seconds: after.start_ms / 1000, text: clip(after.text) } : null,
                    })),
                    semantic_search: { available: semanticAvailable, note: semanticNote },
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    };
}
//# sourceMappingURL=search-videos.js.map