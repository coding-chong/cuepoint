#!/usr/bin/env node
/**
 * Static sanity check of runtime/ — the ejected vcm sources this project owns.
 *
 * Before ejecting, correctness was tracked by an install script that pasted patches into a
 * global node_modules tree and then verified 15 string markers were present. That arrangement
 * could not see a file being reverted, could not survive a reinstall (@smallthinkingmachines
 * upgrades overwrote patches), and said nothing about whether the markers were still correct —
 * only that the strings existed.
 *
 * Now the patched code IS the source, so the markers would be a tautology. What still deserves
 * checking is the handful of invariants that were each discovered by a silent failure and that
 * nothing else would catch:
 *
 *   - a model path/name that must not drift back to the English default (D27)
 *   - vendor imports that must resolve after the dist/ level was dropped
 *   - OCR staying off by default (D25)
 *   - the segment duration cap staying in place (D15)
 *   - query routing keeping its single-character guard (D26)
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RT = join(ROOT, 'runtime');

const read = (rel) => readFileSync(join(RT, rel), 'utf8');

const checks = [
  {
    id: 'embed-model-is-chinese',
    file: 'config.js',
    why: 'An English embedding model ranked an unrelated Chinese pair above a related one (D27).',
    test: (s) => /DEFAULT_EMBED_MODEL\s*=\s*'Xenova\/bge-small-zh/.test(s),
  },
  {
    id: 'embed-uses-reachable-mirror',
    file: 'pipeline/embed.js',
    why: 'huggingface.co is unreachable here; without a mirror the model never downloads (D27).',
    test: (s) => s.includes('hf-mirror.com'),
  },
  {
    id: 'artifact-path-honours-main-revision',
    file: 'pipeline/embed.js',
    why: 'transformers.js omits the revision directory for main; appending it validated a path nothing wrote (D27).',
    test: (s) => /revision === 'main'/.test(s),
  },
  {
    id: 'vendor-import-resolves',
    files: ['pipeline/embed.js', 'pipeline/whisper.js'],
    why: 'Dropping the dist/ level moved ../../vendor one directory too high, and the failure is caught silently.',
    test: (s) => s.includes("'../vendor/transformers.node.min.mjs'") && existsSync(join(RT, 'vendor/transformers.node.min.mjs')),
  },
  {
    id: 'ocr-off-by-default',
    file: 'config.js',
    why: 'English OCR on Chinese frames produced 126 blocks of noise (D25).',
    test: (s) => /ocrEnabled:\s*env\.VCM_OCR === 'on'/.test(s),
  },
  {
    id: 'segment-duration-cap',
    file: 'pipeline/vtt.js',
    why: 'A character cap alone left 42 of 135 segments over 12 s, some at the full 30 s VAD maximum (D24).',
    test: (s) => /maxDurationMs/.test(s),
  },
  {
    id: 'single-char-guard',
    file: 'query-route.js',
    why: 'Single characters in LIKE manufacture hits rather than noise: 4/5 reported recall was really 1/4 (D26).',
    test: (s) => /else if \(whole\.length > 1\)/.test(s),
  },
  {
    id: 'fts-uses-trigram-over-normalised-text',
    file: 'db.js',
    why: 'unicode61 treats a run of CJK as one token, so 字符串 and 变量 found nothing in each other.',
    test: (s) => /tokenize='trigram'/.test(s) && s.includes('text_norm'),
  },
  {
    id: 'funasr-dispatch-present',
    file: 'pipeline/whisper.js',
    why: 'Without .gguf dispatch the native engine is bypassed and an English model is used for Chinese.',
    test: (s) => s.includes('runFunAsr'),
  },
  {
    id: 'vector-cutoff-present',
    file: 'pipeline/embed.js',
    why: 'A bare KNN returns neighbours for any question, so 红烧肉怎么炖才软烂 looked like an answer.',
    test: (s) => /MAX_VECTOR_DISTANCE\s*=\s*[\d.]+/.test(s) && /_distance\s*<=/.test(s),
  },
  {
    id: 'embeddings-asserted-unit-norm',
    file: 'pipeline/embed.js',
    why: 'The squared-L2 cutoff equals 2-2cos only on unit vectors; transformers.js normalizes, not this code.',
    test: (s) => /checkNormalized/.test(s) && /normalize:\s*true/.test(s),
  },
  {
    id: 'function-words-listed',
    file: 'query-route.js',
    why: 'Document frequency cannot find these: 角色 appears in 56/143 segments, 怎么 in 12.',
    test: (s) => s.includes('FUNCTION_WORDS') && s.includes('isFunctionWord'),
  },
  {
    id: 'router-returns-required-terms',
    file: 'query-route.js',
    why: 'Without a required set the search cannot tell a topic word from a filler word.',
    test: (s) => /required,/.test(s),
  },
  {
    id: 'search-enforces-content-gate',
    file: 'tools/search-videos.js',
    why: 'Matching only 怎么 put 红烧肉怎么炖才软烂 at rank 1; RRF reads position, not score.',
    test: (s) => s.includes('gateLiteral') && s.includes('requireClause'),
  },
  {
    id: 'content-gate-demands-a-share-of-terms',
    file: 'tools/search-videos.js',
    why: 'One matched term out of six admitted an event-loop query because the video says 事件.',
    test: (s) => /Math\.ceil\(contentTerms\.length \/ 3\)/.test(s),
  },
  {
    id: 'vector-route-is-gated-by-the-floor',
    file: 'tools/search-videos.js',
    why: 'The vector hits were fused ungated; the short form of a query passed while the long one returned 3.',
    test: (s) => /hits\.filter\(\(h\) => gateVector\(h\.text\)\)/.test(s) && s.includes('gateVector'),
  },
  {
    id: 'vector-route-is-not-literal-gated',
    file: 'tools/search-videos.js',
    why: 'A literal gate on the vector route killed 女主为什么让人烦, whose best passage sat at L2 0.754.',
    test: (s) => /gateVector = \(body\) => \(contentFloor === 0 \? true : matchesEnough/.test(s),
  },
  {
    id: 'literal-gate-falls-back-to-the-phrase',
    file: 'tools/search-videos.js',
    why: '露琪亚 becomes single characters, so a vacuous literal gate let the LIKE single-character branch through.',
    test: (s) => /gateLiteral[\s\S]{0,900}contentTerms\.length === 0\)[\s\S]{0,160}text\.includes\(route\.whole\)/.test(s),
  },
  {
    id: 'crop-region-seeks-when-no-keyframe-is-near',
    file: 'tools/crop-region.js',
    why: 'Cropping the nearest keyframe when the caller asked for a time far away returns a zoom on the wrong shot, and the reply does not say so.',
    test: (s) => s.includes('extractFrameAt') && s.includes('gapMs > 15000'),
  },
  {
    id: 'peek-frame-can-serve-full-resolution',
    file: 'tools/peek-frame.js',
    why: 'A 1024 px cap silently halves the linear detail of a 1080p source, which is the opposite of looking closely.',
    test: (s) => s.includes('full_resolution') && s.includes('width: args.full_resolution ? null : PEEK_WIDTH'),
  },
  {
    id: 'context-neighbours-are-labelled',
    file: 'tools/search-videos.js',
    why: 'An unlabelled neighbour is indistinguishable from a hit, and the caller cites one segment off.',
    test: (s) => s.includes('[上文 ') && s.includes('[下文 '),
  },
  {
    id: 'context-expansion-follows-fusion',
    file: 'tools/search-videos.js',
    why: 'Widening before fusion would let a neighbour compete for rank, which is a different feature.',
    test: (s) => s.indexOf('rrfFuse(lists, limit)') < s.indexOf('const withContext = fused.map'),
  },
  {
    id: 'contact-sheet-is-declared-a-fallback',
    file: 'tools/sample-frames.js',
    why: 'A sheet is expensive and coarse; without the constraint the caller sweeps instead of searching.',
    test: (s) => s.includes('FALLBACK for visual localisation only') && s.includes('do not call this before reading the transcript'),
  },
  {
    id: 'contact-sheet-stamps-each-cell',
    file: 'tools/sample-frames.js',
    why: 'Models miscount grid rows and columns, so the timestamp has to be on the cell, not in a list.',
    test: (s) => s.includes('drawtext=') && s.includes('fontfile='),
  },
  {
    id: 'contact-sheet-seeks-before-input',
    file: 'tools/sample-frames.js',
    why: 'Seeking after -i decodes from the start; on a 30-minute video that is the difference between a second and a minute per cell.',
    test: (s) => /'-ss', String\(times\[i\] \/ 1000\), '-i'/.test(s),
  },
  {
    id: 'config-honours-cuepoint-data-dir',
    file: 'config.js',
    why: 'D34 says data lives in CUEPOINT_DATA_DIR, but the runtime read only VCM_CACHE_DIR, so setting the documented variable alone silently fell back to ~/.cache/video-context-mcp.',
    test: (s) => s.includes('CUEPOINT_DATA_DIR'),
  },
  {
    id: 'no-data-inside-the-checkout',
    file: 'index.js',
    why: 'Moving the checkout broke 69 frames; data belongs in CUEPOINT_DATA_DIR, not in a git clone.',
    test: () => !['cache', 'models', 'artifacts'].some((d) => existsSync(join(ROOT, d))),
  },
];

let failed = 0;
for (const c of checks) {
  const files = c.files ?? [c.file];
  let ok = true;
  let detail = '';
  for (const f of files) {
    let src;
    try {
      src = read(f);
    } catch {
      ok = false;
      detail = `missing file ${f}`;
      break;
    }
    if (!c.test(src)) {
      ok = false;
      detail = `assertion failed in ${f}`;
    }
  }
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${c.id}`);
  if (!ok) {
    console.log(`       ${detail}`);
    console.log(`       why it matters: ${c.why}`);
    failed++;
  }
}

console.log('');
if (failed > 0) {
  console.log(`${failed} of ${checks.length} runtime invariants are broken.`);
  process.exit(1);
}
console.log(`All ${checks.length} runtime invariants hold.`);