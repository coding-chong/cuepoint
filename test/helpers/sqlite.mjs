/**
 * Resolve better-sqlite3 without assuming %APPDATA% is set.
 *
 * These tests used to build the path from process.env.APPDATA directly, so running the suite
 * from a shell that does not export APPDATA (CI, a stripped environment, some terminals) crashed
 * at module load with "Cannot read properties of undefined (reading 'replace')". The repo now
 * carries its own runtime/node_modules copy, so try that first and keep the old global npm
 * location only as a fallback.
 */
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');

export async function loadBetterSqlite3() {
    const candidates = [
        join(REPO, 'runtime', 'node_modules', 'better-sqlite3', 'lib', 'index.js'),
    ];
    if (process.env.APPDATA) {
        candidates.push(join(process.env.APPDATA, 'npm', 'node_modules',
            '@smallthinkingmachines', 'video-context-mcp', 'node_modules', 'better-sqlite3', 'lib', 'index.js'));
    }
    for (const c of candidates) {
        if (existsSync(c)) {
            const mod = await import(pathToFileURL(c).href);
            return mod.default ?? mod;
        }
    }
    throw new Error('better-sqlite3 not found; tried:\n  ' + candidates.join('\n  '));
}
