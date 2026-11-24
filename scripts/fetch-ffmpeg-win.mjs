#!/usr/bin/env node
/**
 * Fetch the exact ffmpeg build that video-context-mcp pins (8.1.2).
 *
 * Why this exists: on the dev network GitHub release assets arrive at 16-28 KB/s
 * per stream and gyan.dev's versioned package path 404s once a newer release
 * ships. gh-proxy.com serves the same asset and honours HTTP range requests,
 * so we split into N ranged fetches and concatenate.
 *
 * The version pin is not cosmetic: dist/runtime/manifest.js rejects any binary
 * whose `-version` output does not match /version 8\.1\.2/.
 *
 * Usage: node scripts/fetch-ffmpeg-win.mjs [--streams 8] [--dest tools/bin]
 */
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

const VERSION = '8.1.2';
const ASSET = `ffmpeg-${VERSION}-essentials_build.zip`;
const URL_BASE = `https://gh-proxy.com/https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/${ASSET}`;
const TOTAL_BYTES = 109728040;

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const STREAMS = Number(argOf('--streams', '8'));
const DEST = resolve(root, argOf('--dest', join('tools', 'bin')));

async function fetchRange(url, start, end, outPath, attempt = 0) {
  if (attempt > 8) throw new Error(`range ${start}-${end} failed after retries`);
  try {
    const res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
    if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length !== end - start + 1) {
      // Partial body: top up the remainder with a follow-up range request.
      await open(outPath, 'w').then((h) => h.close());
      await writePart(outPath, buf);
      const nextStart = start + buf.length;
      if (nextStart <= end) {
        const tail = await fetchRange(url, nextStart, end, outPath + '.tail', attempt + 1);
        await appendPart(outPath, tail);
      }
      return statSync(outPath).size;
    }
    await writePart(outPath, buf);
    return buf.length;
  } catch (err) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return fetchRange(url, start, end, outPath, attempt + 1);
  }
}

const writePart = (path, buf) => new Promise((res, rej) => {
  const ws = createWriteStream(path, { flags: 'w' });
  ws.on('error', rej);
  ws.on('finish', res);
  ws.end(buf);
});

const appendPart = async (path, buf) => {
  const h = await open(path, 'a');
  await h.write(buf);
  await h.close();
};

async function main() {
  const work = join(tmpdir(), `ffmpeg-${VERSION}-parts`);
  await rm(work, { recursive: true, force: true }).catch(() => {});
  mkdirSync(work, { recursive: true });

  const chunk = Math.ceil(TOTAL_BYTES / STREAMS);
  const slices = Array.from({ length: STREAMS }, (_, i) => {
    const start = i * chunk;
    const end = Math.min(start + chunk - 1, TOTAL_BYTES - 1);
    return { start, end, out: join(work, `p${String(i).padStart(2, '0')}`) };
  });

  console.log(`downloading ${ASSET} (${(TOTAL_BYTES / 1048576).toFixed(1)} MB) in ${STREAMS} ranged streams`);

  let lastPct = -1;
  const timer = setInterval(() => {
    const got = slices.reduce((s, x) => s + (existsSync(x.out) ? statSync(x.out).size : 0), 0);
    const pct = Math.floor((got / TOTAL_BYTES) * 100);
    if (pct !== lastPct) {
      process.stdout.write(`  ${pct}% (${(got / 1048576).toFixed(1)} MB)\n`);
      lastPct = pct;
    }
  }, 3000);

  await Promise.all(slices.map((s) => fetchRange(URL_BASE, s.start, s.end, s.out)));
  clearInterval(timer);

  const got = slices.reduce((s, x) => s + statSync(x.out).size, 0);
  if (got !== TOTAL_BYTES) throw new Error(`incomplete: ${got} of ${TOTAL_BYTES} bytes`);

  const zip = join(tmpdir(), ASSET);
  const ws = createWriteStream(zip);
  for (const s of slices) {
    const { readFileSync } = await import('node:fs');
    ws.write(readFileSync(s.out));
  }
  await new Promise((r) => ws.end(r));
  console.log(`assembled ${(statSync(zip).size / 1048576).toFixed(1)} MB -> ${zip}`);

  const extractDir = join(tmpdir(), `ffmpeg-${VERSION}-extract`);
  await rm(extractDir, { recursive: true, force: true }).catch(() => {});
  mkdirSync(extractDir, { recursive: true });
  execFileSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${extractDir}' -Force`,
  ], { stdio: 'inherit' });

  mkdirSync(DEST, { recursive: true });
  const findExe = (name) => {
    const stack = [extractDir];
    while (stack.length) {
      const dir = stack.pop();
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.name === name) return full;
      }
    }
    return null;
  };

  for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
    const src = findExe(exe);
    if (!src) throw new Error(`${exe} not found in archive`);
    const dst = join(DEST, exe);
    if (existsSync(dst)) unlinkSync(dst);
    const { copyFileSync } = await import('node:fs');
    copyFileSync(src, dst);
    const first = execFileSync(dst, ['-version'], { encoding: 'utf8' }).split('\n')[0];
    console.log(`${exe} -> ${first}`);
    if (!/version 8\.1\.2/.test(first)) {
      throw new Error(`${exe} is not version ${VERSION}; video-context-mcp will reject it`);
    }
  }

  console.log(`OK: ${DEST}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
