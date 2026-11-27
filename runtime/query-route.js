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

import { normalizeText } from './normalize.js';

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

/** FTS5 trigram needs at least three characters; shorter goes to LIKE. */
export const TRIGRAM_MIN = 3;

/**
 * Function words that carry no topic on their own.
 *
 * A search for 红烧肉怎么炖才软烂 against this store returned three segments, all of them
 * via 怎么 alone: 不知道怎么办, 再怎么给这个女角色设计, 你怎么办. Reciprocal-rank fusion
 * only reads position, not score, so a single function-word match entered the result list
 * at rank 1 and looked exactly like a real answer.
 *
 * Document frequency cannot separate these from content words and must not be used: in
 * the real recording 角色 appears in 56 of 143 segments (0.39) and 塑造 in 16 (0.11),
 * both above 怎么 at 12 (0.08). Filtering by rarity would throw away the two words the
 * video is actually about and keep the empty one.
 *
 * This list is intentionally small and contains only words that cannot name a topic.
 * Size is not the signal — being unable to be the subject of a question is.
 */
const FUNCTION_WORDS = new Set([
    '怎么', '怎样', '如何', '什么', '为何', '为什么',
    '可以', '应该', '需要', '可能',
    '这个', '那个', '这些', '那些', '这样', '那样', '这种', '那种',
    '就是', '还是', '但是', '可是', '因为', '所以', '如果', '虽然', '然后', '而且',
    '我们', '你们', '他们', '自己', '时候', '一个', '没有', '已经', '还有', '一些',
]);

/** True when a routed term names nothing on its own. */
export function isFunctionWord(term) {
    return FUNCTION_WORDS.has(term);
}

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

    // Single CJK characters carry almost no signal in a LIKE scan: `%露%` matches
    // 露出, 透露 and 露面; `%亚%` matches 亚洲 and 亚军. OR-ing them in floods the
    // result list, and worse, it manufactures hits: a search for 厌男厌女 "found"
    // a segment that actually said 艳男艳女 only because a different sentence in
    // that segment contained 挺厌你们. That is a false positive wearing the
    // costume of a recall win.
    //
    // So single characters never become search terms on their own. When the phrase
    // they came from is longer than one character, the phrase replaces them (added
    // below). When a query really is a single character, it stays — but only ever
    // as the whole query, never as a fragment of a longer one.
    const longer = effective.filter((t) => t.length > 1);
    if (longer.length > 0)
        effective = longer;
    else if (whole.length > 1)
        effective = [];

    // Segmentation is lossy: 引号 becomes 引 + 号, and 字符串 becomes 字符 + 串. The
    // phrase itself is what the user typed and what should be highlighted, so keep
    // it whenever it is longer than a single character.
    if (whole.length > 1 && !effective.includes(whole))
        effective = [whole, ...effective];

    // Guard: a non-empty query must never route to zero terms.
    if (effective.length === 0)
        effective = [whole];

    // A two-character phrase has no trigram path, so it would fall through to
    // LIKE '%引%' OR '%号%' - which matches most of a Chinese technical transcript.
    // The exact phrase is both more precise and cheap to scan for, so it replaces
    // the fragments rather than joining them.
    if (whole.length === 2)
        effective = [whole];

    // Which terms must be present for a row to count as a real match at all.
    // When the query has any content term, a row matching only function words is not a
    // hit — it is the video saying 怎么 in an unrelated sentence. When the query is
    // entirely function words, they are all the user typed, so they all count.
    const content = effective.filter((t) => t.length > 1 && !isFunctionWord(t));
    const required = content.length > 0
        ? content
        : effective.filter((t) => t.length > 1);

    return {
        whole,
        terms: effective,
        required,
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