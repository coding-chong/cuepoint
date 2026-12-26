#!/usr/bin/env node
/**
 * Move everything that is not code out of the checkout.
 *
 * Why this exists: the checkout was moved to a fresh clone and
 * peek_frame started throwing ENOENT on 69 frames, because frames.path held absolute paths into
 * the old cache. That was fixed by storing relative paths, but the deeper problem stayed — the
 * data lived inside a directory that is meant to be disposable. A git clone should be safe to
 * move, delete and re-clone at any time.
 *
 * So: cache/ models/ bin/ artifacts/ move to CUEPOINT_DATA_DIR (default ~/cuepoint-data), and
 * the checkout keeps only code.
 *
 * Same volume means the move is a rename, not a copy — instant regardless of size.
 *
 * Usage:
 *   node scripts/migrate-data-dir.mjs            # report the plan
 *   node scripts/migrate-data-dir.mjs --apply    # perform it
 */
import { existsSync, renameSync, mkdirSync, statSync, readdirSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// tools/bin rather than bin: the fetched ffmpeg/yt-dlp live one level down.
export const DATA_SUBDIRS = ['cache', 'models', 'artifacts', 'tools/bin'];
export const DEFAULT_DATA_ROOT = join(homedir(), 'cuepoint-data');

/**
 * Decide what to do for each directory, without touching the filesystem.
 *
 * Three cases matter and only one of them is a move. Both-present is an error on purpose:
 * picking a winner silently is how you end up with two half-populated data directories and
 * a search that returns results from the wrong one.
 */
export function plan(targetRoot, repoRoot, exists) {
    const steps = [];
    for (const name of DATA_SUBDIRS) {
        const from = join(repoRoot, name);
        const to = join(targetRoot, name);
        const hasFrom = exists(from);
        const hasTo = exists(to);
        if (hasFrom && hasTo)
            steps.push({ name, action: 'conflict', from, to });
        else if (hasFrom)
            steps.push({ name, action: 'move', from, to });
        else if (hasTo)
            steps.push({ name, action: 'already-there', from, to });
        else
            steps.push({ name, action: 'absent', from, to });
    }
    return steps;
}

/** The data root must not live inside the checkout, or the move accomplishes nothing. */
export function assertOutside(dataRoot, repoRoot) {
    const rel = relative(resolve(repoRoot), resolve(dataRoot));
    if (!rel.startsWith('..') && !isAbsolute(rel)) {
        throw new Error(`data root ${dataRoot} is inside the checkout ${repoRoot}`);
    }
}

/** statSync on a directory reports the entry, not the contents, so walk it. */
function dirBytes(dir) {
    let total = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        total += entry.isDirectory() ? dirBytes(full) : statSync(full).size;
    }
    return total;
}

const apply = process.argv.includes('--apply');
const targetRoot = resolve(process.env.CUEPOINT_DATA_DIR ?? DEFAULT_DATA_ROOT);

assertOutside(targetRoot, ROOT);
const steps = plan(targetRoot, ROOT, existsSync);

console.log('checkout :', ROOT);
console.log('data root:', targetRoot);
console.log('');

const conflicts = steps.filter((s) => s.action === 'conflict');
if (conflicts.length > 0) {
    for (const c of conflicts) console.error(`CONFLICT ${c.name}: exists in both\n    ${c.from}\n    ${c.to}`);
    console.error('\nNothing moved. Resolve by hand, then re-run.');
    process.exit(1);
}

for (const s of steps) {
    const size = s.action === 'move' ? Math.round(dirBytes(s.from) / 1e6) : 0;
    console.log(`${s.action.padEnd(13)} ${s.name}${s.action === 'move' ? `  (~${size} MB)` : ''}`);
}

if (!apply) {
    console.log('\ndry run; pass --apply to perform.');
    process.exit(0);
}

mkdirSync(targetRoot, { recursive: true });
for (const s of steps) {
    if (s.action !== 'move')
        continue;
    mkdirSync(dirname(s.to), { recursive: true });
    renameSync(s.from, s.to);
    console.log(`moved ${s.name} -> ${s.to}`);
}
console.log('\ndone. Point VCM_CACHE_DIR and the binary/model env vars at the new root.');