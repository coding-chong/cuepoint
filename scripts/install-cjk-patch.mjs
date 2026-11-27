#!/usr/bin/env node
/**
 * Install the CJK retrieval patch into an installed video-context-mcp.
 *
 * The patch lives in src/ as plain ESM and is copied into the package's dist/,
 * which is a build artifact: there is no TypeScript source to patch upstream.
 * Copying by hand is how src/ and dist/ drift apart, so this script is the only
 * supported way to apply the patch. It is idempotent and verifies what it wrote.
 *
 *   node scripts/install-cjk-patch.mjs            # apply or refresh
 *   node scripts/install-cjk-patch.mjs --check    # verify only, no writes
 *   node scripts/install-cjk-patch.mjs --revert   # restore the backup
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SRC = join(ROOT, 'src');
const BACKUP = join(ROOT, 'artifacts', 'vcm-dist-backup');

const args = new Set(process.argv.slice(2));
const CHECK = args.has('--check');
const REVERT = args.has('--revert');

/** Locate the installed package, preferring an explicit override. */
function findDist() {
  const explicit = process.env.VCM_DIST;
  if (explicit) return explicit;
  const appData = process.env.APPDATA;
  if (!appData) throw new Error('APPDATA is unset; pass VCM_DIST=<path to the package dist>');
  return join(appData, 'npm', 'node_modules', '@smallthinkingmachines', 'video-context-mcp', 'dist');
}

const DIST = findDist();
if (!existsSync(DIST)) throw new Error(`video-context-mcp dist not found at ${DIST}`);

/** Files this patch adds or rewrites, relative to dist/. */
const NEW_FILES = [
  { from: join(SRC, 'normalize.mjs'), to: join(DIST, 'normalize.js') },
  { from: join(SRC, 'query-route.mjs'), to: join(DIST, 'query-route.js') },
  { from: join(SRC, 'funasr-adapter.mjs'), to: join(DIST, 'funasr-adapter.js') },
];

/** Edits applied to files that already exist in dist/. Each must match exactly once. */
const EDITS = [
  {
    file: join(DIST, 'db.js'),
    marker: "tokenize='trigram'",
    label: 'db.js: FTS tables on trigram over text_norm',
  },
  {
    file: join(DIST, 'pipeline', 'ingest.js'),
    marker: 'normalizeText',
    label: 'ingest.js: writes text_norm on insert',
  },
  {
    file: join(DIST, 'tools', 'search-videos.js'),
    marker: 'routeQuery',
    label: 'search-videos.js: routed FTS + LIKE with JS highlighting',
  },
  {
    file: join(DIST, 'pipeline', 'whisper.js'),
    marker: 'assertFunAsrModel',
    label: 'whisper.js: dispatch to FunASR for .gguf models',
  },
  {
    file: join(DIST, 'config.js'),
    marker: 'funasrVad',
    label: 'config.js: VCM_FUNASR_VAD settings',
  },
  {
    file: join(DIST, 'cli.js'),
    marker: "engine: config.whisperModel",
    label: 'cli.js: doctor reports the real ASR engine',
  },
  {
    file: join(DIST, 'pipeline', 'ocr.js'),
    marker: "VCM_OCR_LANG",
    label: 'ocr.js: Chinese OCR language',
  },
  {
    file: join(DIST, 'config.js'),
    marker: 'ocrEnabled',
    label: 'config.js: OCR off unless VCM_OCR=on',
  },
  {
    file: join(DIST, 'pipeline', 'ingest.js'),
    marker: 'this.config.ocrEnabled',
    label: 'ingest.js: OCR gated, frames always kept',
  },
  {
    file: join(DIST, 'pipeline', 'vtt.js'),
    marker: 'maxDurationMs',
    label: 'vtt.js: 80-char + 12s merge caps',
  },
  {
    file: join(DIST, 'pipeline', 'embed.js'),
    marker: 'hf-mirror.com',
    label: 'embed.js: reachable model mirror + main-revision path',
  },
  {
    file: join(DIST, 'config.js'),
    marker: 'bge-small-zh-v1.5',
    label: 'config.js: Chinese embedding model',
  },
];

function check() {
  let ok = true;
  for (const { to } of NEW_FILES) {
    const present = existsSync(to);
    console.log(`${present ? 'OK  ' : 'MISS'} ${to}`);
    ok &&= present;
  }
  for (const { file, marker, label } of EDITS) {
    const present = existsSync(file) && readFileSync(file, 'utf8').includes(marker);
    console.log(`${present ? 'OK  ' : 'MISS'} ${label}`);
    ok &&= present;
  }
  return ok;
}

function install() {
  for (const { from, to } of NEW_FILES) {
    // The dist is ESM with .js specifiers, so the copy needs its import rewritten.
    const text = readFileSync(from, 'utf8').replace("from './normalize.mjs'", "from './normalize.js'");
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text, 'utf8');
    console.log(`wrote ${to}`);
  }
  console.log('');
  console.log('Edits to existing dist files are NOT applied by this script.');
  console.log('Run --check to see whether they are present; if not, patch them by hand');
  console.log('and record the change in patches/README.md.');
}

function revert() {
  if (!existsSync(BACKUP)) throw new Error(`no backup at ${BACKUP}`);
  for (const { to } of NEW_FILES) {
    const rel = to.slice(DIST.length + 1);
    const from = join(BACKUP, rel);
    if (existsSync(from)) {
      copyFileSync(from, to);
      console.log(`restored ${to}`);
    }
  }
  console.log('');
  console.log('Files that exist only because of the patch must be deleted by hand:');
  console.log('  dist/normalize.js');
  console.log('  dist/query-route.js');
}

if (REVERT) revert();
else if (CHECK) process.exit(check() ? 0 : 1);
else { install(); console.log(''); check(); }