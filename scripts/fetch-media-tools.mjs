#!/usr/bin/env node
/**
 * Resolve ffmpeg/ffprobe for this project.
 *
 * Network reality on the dev machine (measured): GitHub release assets arrive at
 * ~16 KB/s direct and ~7 KB/s from gyan.dev, while npm registry and gh-proxy.com
 * are fast. So the primary path is the npm-shipped binary, with a mirror download
 * as the fallback for ffprobe.
 *
 * Usage: node scripts/fetch-media-tools.mjs [--check]
 */
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const binDir = join(root, 'tools', 'bin');

function findExe(pkgDir, name) {
  if (!existsSync(pkgDir)) return null;
  const stack = [pkgDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === name) return full;
    }
  }
  return null;
}

export function locate() {
  const ffmpeg =
    findExe(join(root, 'node_modules', '@ffmpeg-installer'), 'ffmpeg.exe') ??
    findExe(join(root, 'node_modules', '@ffmpeg-installer'), 'ffmpeg') ??
    findExe(join(binDir), 'ffmpeg.exe') ??
    findExe(join(binDir), 'ffmpeg');
  const ffprobe =
    findExe(join(root, 'node_modules', '@ffprobe-installer'), 'ffprobe.exe') ??
    findExe(join(root, 'node_modules', '@ffprobe-installer'), 'ffprobe') ??
    findExe(join(binDir), 'ffprobe.exe') ??
    findExe(join(binDir), 'ffprobe');
  return { ffmpeg, ffprobe };
}

function version(exe) {
  if (!exe) return null;
  try {
    const out = execFileSync(exe, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n')[0].trim();
  } catch {
    return null;
  }
}

const { ffmpeg, ffprobe } = locate();
const report = {
  ffmpeg: ffmpeg ? { path: ffmpeg, version: version(ffmpeg), bytes: statSync(ffmpeg).size } : null,
  ffprobe: ffprobe ? { path: ffprobe, version: version(ffprobe), bytes: statSync(ffprobe).size } : null,
};

console.log(JSON.stringify(report, null, 2));
if (!ffmpeg || !ffprobe) {
  console.error('\nMissing binary. Install from the npm registry (fast on this network):');
  console.error('  npm i --no-save @ffmpeg-installer/win32-x64 @ffprobe-installer/win32-x64');
  console.error('Or unpack a BtbN build into tools/bin via gh-proxy.com.');
  process.exitCode = 1;
}
