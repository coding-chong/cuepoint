#!/usr/bin/env node
/**
 * Confirm the three pinned binaries are present and are the versions
 * video-context-mcp will accept.
 *
 * The check is not cosmetic: dist/runtime/manifest.js matches ffmpeg's
 * -version output against /version 8\.1\.2/ and refuses anything else with
 * the misleading message "the version/capability check did not complete
 * successfully". A newer ffmpeg fails; an older one fails too.
 *
 * Usage: node scripts/verify-toolchain.mjs
 */
import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const binDir = join(root, 'tools', 'bin');

const EXPECT = [
  { file: 'ffmpeg.exe', args: ['-version'], pattern: /version 8\.1\.2/ },
  { file: 'ffprobe.exe', args: ['-version'], pattern: /version 8\.1\.2/ },
  { file: 'yt-dlp.exe', args: ['--version'], pattern: /^2026\.06\.09$/m },
];

let failed = 0;
const rows = [];

for (const spec of EXPECT) {
  const path = join(binDir, spec.file);
  if (!existsSync(path)) {
    rows.push({ file: spec.file, state: 'MISSING', detail: 'run npm run tools:fetch' });
    failed += 1;
    continue;
  }
  let out = '';
  try {
    out = execFileSync(path, spec.args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    out = String(err.stderr ?? err.message ?? '');
  }
  const line = (out.trim().split(/\r?\n/)[0] ?? "").slice(0, 72);
  const ok = spec.pattern.test(out);
  const mb = (statSync(path).size / 1048576).toFixed(1);
  rows.push({ file: spec.file, state: ok ? "OK" : "VERSION MISMATCH", detail: mb + " MB - " + line });
  if (!ok) failed += 1;
}

const width = Math.max(...rows.map((r) => r.file.length));
for (const r of rows) {
  console.log(r.file.padEnd(width) + "  " + r.state.padEnd(17) + "  " + r.detail);
}

if (failed > 0) {
  console.error("");
  console.error(failed + " of " + rows.length + " checks failed - run: npm run tools:fetch");
  process.exitCode = 1;
} else {
  console.log("");
  console.log("All pinned binaries present. Point VCM_FFMPEG_BIN / VCM_FFPROBE_BIN / VCM_YTDLP_BIN at tools/bin/.");
}
