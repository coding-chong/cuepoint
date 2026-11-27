/**
 * Reciprocal-rank fusion: merge multiple ranked lists into one, rewarding
 * items that appear in several lists. Standard k=60 damping.
 */
const RRF_K = 60;
export function rrfFuse(lists, limit) {
    const fused = new Map();
    for (const list of lists) {
        for (let rank = 0; rank < list.length; rank++) {
            const { key, item } = list[rank];
            const inc = 1 / (RRF_K + rank + 1);
            const existing = fused.get(key);
            if (existing) {
                existing.score += inc;
                existing.sources += 1;
            }
            else {
                fused.set(key, { key, item, score: inc, sources: 1 });
            }
        }
    }
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
//# sourceMappingURL=rrf.js.map