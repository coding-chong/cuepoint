/**
 * Split a user query into FTS5 and LIKE routing decisions.
 *
 * Why not just hand the whole query to trigram FTS:
 *   row   : 异步调用的时候老是报错不知道怎么办
 *   query : 怎么解决异步报错          -> trigram MATCH returns 0
 * Both keywords are present but they are not CONTIGUOUS, and trigram matches
 * substrings only. Natural-language Chinese questions are almost never exact
 * substrings, so the query has to be segmented into words first.
 *
 * Intl.Segmenter splits 报错 into 报 + 错, so single characters exist in the
 * output and must also be routed — they go to LIKE, which has no length floor.
 */

import { normalizeText } from './normalize.mjs';

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

/** FTS5 trigram needs at least three characters; shorter goes to LIKE. */
export const TRIGRAM_MIN = 3;

/**
 * Route a query.
 *
 * Returns normalized whole-query strings, not raw ones: both the index and the
 * query must be normalized identically or `'Name Error'` and `'NameError'` stop
 * matching each other (see normalize.mjs).
 */
export function routeQuery(query) {
    const whole = normalizeText(query);
    if (!whole)
        return { whole: '', trigram: [], like: [], terms: [] };
    const terms = [...segmenter.segment(whole)]
        .filter((s) => s.isWordLike)
        .map((s) => s.segment)
        .filter((s) => s.length > 0);
    // Intl.Segmenter can return nothing for odd input (emoji, punctuation-only).
    // Falling back to the whole query keeps the search from silently matching nothing.
    let effective = terms.length > 0 ? terms : [whole];

    // Single CJK characters carry almost no signal in a LIKE scan: `%报%` matches
    // a large fraction of any Chinese technical transcript, so OR-ing such a term
    // in floods the result list with noise. Drop them once a longer term exists.
    // A query that IS a single character is kept, because that is what was asked.
    if (effective.length > 1) {
        const longer = effective.filter((t) => t.length > 1);
        if (longer.length > 0)
            effective = longer;
    }

    // Segmentation is lossy: 引号 becomes 引 + 号, and 字符串 becomes 字符 + 串. The
    // phrase itself is what the user typed and what should be highlighted, so keep
    // it whenever it is longer than a single character.
    if (whole.length > 1 && !effective.includes(whole))
        effective = [whole, ...effective];

    // A two-character phrase has no trigram path, so it would fall through to
    // LIKE '%引%' OR '%号%' - which matches most of a Chinese technical transcript.
    // The exact phrase is both more precise and cheap to scan for, so it replaces
    // the fragments rather than joining them.
    if (whole.length === 2)
        effective = [whole];

    return {
        whole,
        terms: effective,
        trigram: effective.filter((t) => t.length >= TRIGRAM_MIN),
        like: effective.filter((t) => t.length < TRIGRAM_MIN),
    };
}

/**
 * Build the FTS5 MATCH expression for trigram terms.
 *
 * Terms are OR-ed: requiring all of them (AND) is what made whole-sentence
 * queries return nothing, because a question rarely repeats verbatim.
 * Each term is quoted so FTS5 operators inside user input cannot execute.
 */
export function buildFtsMatch(terms) {
    const clean = terms.filter((t) => t.length >= TRIGRAM_MIN);
    if (clean.length === 0)
        return null;
    return clean.map((t) => '"' + t.replace(/"/g, '""') + '"').join(' OR ');
}