/**
 * Where the real store lives, in the order that makes the answer unambiguous.
 *
 * The store used to sit at <repo>/cache, so tests could just join the repo root. Then the data
 * moved out of the checkout — which is the whole point of the move — and every one of those
 * joins started resolving to a directory that does not exist, which made three tests skip
 * themselves and the suite still go green.
 *
 * A test that skips because it cannot find its data is not a passing test. So this resolves
 * the location from configuration, falls back to the documented data root, and lets the caller
 * report the path it tried — a skip message that names the directory is a clue; one that says
 * 'no index' is not.
 */
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Documented default, matching scripts/migrate-data-dir.mjs. */
export const DEFAULT_DATA_ROOT = join(homedir(), 'cuepoint-data');

export function resolveCacheDir(env = process.env) {
    const candidates = [];
    if (env.VCM_CACHE_DIR)
        candidates.push(env.VCM_CACHE_DIR);
    if (env.CUEPOINT_DATA_DIR)
        candidates.push(join(env.CUEPOINT_DATA_DIR, 'cache'));
    candidates.push(join(DEFAULT_DATA_ROOT, 'cache'));
    // Last: the pre-move layout, so an old checkout still runs its own tests.
    candidates.push(join(ROOT, 'cache'));
    for (const dir of candidates) {
        if (existsSync(join(dir, 'index.sqlite')))
            return { dir, tried: candidates };
    }
    return { dir: null, tried: candidates };
}

/**
 * The data root itself, for assets that are not the store: the models and the fetched binaries.
 * Same ordering as resolveCacheDir so the two never disagree about which tree is in use.
 */
export function resolveDataRoot(env = process.env) {
    const candidates = [];
    if (env.VCM_CACHE_DIR)
        candidates.push(join(env.VCM_CACHE_DIR, '..'));
    if (env.CUEPOINT_DATA_DIR)
        candidates.push(env.CUEPOINT_DATA_DIR);
    candidates.push(DEFAULT_DATA_ROOT);
    candidates.push(ROOT);
    for (const dir of candidates) {
        if (existsSync(join(dir, 'models')) || existsSync(join(dir, 'artifacts')))
            return { dir, tried: candidates };
    }
    return { dir: null, tried: candidates };
}

/** Skip text that names every path attempted, so a green run cannot hide a missing store. */
export function missingStoreMessage(resolved) {
    return 'no ingested index; tried:\n' + resolved.tried.map((p) => '  ' + p).join('\n');
}