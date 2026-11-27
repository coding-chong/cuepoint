/**
 * Text normalization shared by the FTS index and every query path.
 *
 * FTS5's unicode61 tokenizer treats a run of CJK characters as ONE token, so a
 * transcript of 出现nameerror的第一种情况 indexes as a single term and 字符串 never
 * matches. The index therefore stores a normalized form instead, and every query
 * is normalized the same way before it is routed.
 *
 * Stripping whitespace is load-bearing, not cosmetic:
 *   'NameError was thrown' LIKE '%nameerror%'  -> match
 *   'Name Error was thrown' LIKE '%nameerror%' -> NO match
 * Keeping the two sides byte-identical is what makes trigram and LIKE agree.
 */

/** Characters removed before indexing and querying: whitespace and punctuation. */
const STRIP_RE = /[\s\p{P}]/u;

/**
 * Normalize a string for indexing or querying.
 * Strips whitespace and punctuation, lowercases.
 */
export function normalizeText(raw) {
    if (!raw)
        return '';
    let out = '';
    for (const ch of raw) {
        if (STRIP_RE.test(ch))
            continue;
        out += ch.toLowerCase();
    }
    return out;
}

/**
 * Normalize while recording where each normalized character came from.
 *
 * `normToRaw[i]` is the index in `raw` of the character that produced `norm[i]`.
 * Needed to slice the ORIGINAL text around a hit found in the normalized text,
 * which is how highlights keep their spacing and capitalization.
 */
export function normalizeWithMap(raw) {
    if (!raw)
        return { raw: '', norm: '', normToRaw: new Uint32Array(0) };
    const map = [];
    let norm = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (STRIP_RE.test(ch))
            continue;
        const folded = ch.toLowerCase();
        for (let j = 0; j < folded.length; j++) {
            norm += folded[j];
            map.push(i);
        }
    }
    return { raw, norm, normToRaw: Uint32Array.from(map) };
}

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/** True when the string contains at least one CJK character. */
export function hasCjk(s) {
    return CJK_RE.test(s);
}

/**
 * Escape LIKE metacharacters. Without this, a query containing `_` or `%`
 * becomes a wildcard: `LIKE '%_%'` matches every row (measured).
 */
export function escapeLike(s) {
    return s.replace(/[\\%_]/g, (c) => '\\' + c);
}