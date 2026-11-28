import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { resolveDataRoot } from './helpers/cache-dir.mjs';

import {
  srtToVtt,
  assertFunAsrModel,
  runFunAsr,
  DEFAULT_VAD_MAXSEG_MS,
  FUNASR_ALLOWED_FLAGS,
} from '../runtime/funasr-adapter.js';

const DIST = 'file:///' + process.env.APPDATA.replace(/\\/g, '/') + '/npm/node_modules/@smallthinkingmachines/video-context-mcp/dist';
const { parseVtt } = await import(DIST + '/pipeline/vtt.js');

const SRT = [
  '1',
  '00:00:01,720 --> 00:00:16,790',
  '出现nameerror的第一种情况可能是你的字符串变量没有加引号',
  '',
  '2',
  '00:00:19,150 --> 00:00:25,270',
  '异步调用的时候老是报错怎么办',
  '',
].join('\n');

test('srtToVtt converts the comma before milliseconds to a period', () => {
  const vtt = srtToVtt(SRT);
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:01\.720 --> 00:00:16\.790/);
  assert.doesNotMatch(vtt, /,720/);
});

test('parseVtt returns zero cues for raw SRT and does not throw', () => {
  // The reason the conversion exists: this is a silent failure, not an exception.
  assert.equal(parseVtt(SRT).length, 0);
});

test('the converted WebVTT parses to the same number of cues', () => {
  const cues = parseVtt(srtToVtt(SRT));
  assert.equal(cues.length, 2);
  assert.equal(cues[0].startMs, 1720);
  assert.equal(cues[0].endMs, 16790);
  assert.match(cues[0].text, /nameerror/);
});

test('empty input still yields a valid header', () => {
  assert.equal(srtToVtt(''), 'WEBVTT\n');
  assert.equal(srtToVtt('   \n\n '), 'WEBVTT\n');
});

test('a whisper model is rejected before spawning', () => {
  assert.throws(() => assertFunAsrModel('C:/models/ggml-small-q8_0.bin'), /must be a FunASR \.gguf/);
  assert.throws(() => assertFunAsrModel(''), /VCM_WHISPER_MODEL is not set/);
  assert.doesNotThrow(() => assertFunAsrModel('C:/models/paraformer-q8.gguf'));
});

test('whisper-only flags are not in the allowlist', () => {
  for (const bad of ['-ovtt', '-of', '-l', '-pp', '-np']) {
    assert.ok(!FUNASR_ALLOWED_FLAGS.has(bad), bad + ' must not be accepted');
  }
  for (const good of ['-m', '-a', '--vad', '--vad-maxseg', '--srt', '--ids']) {
    assert.ok(FUNASR_ALLOWED_FLAGS.has(good), good + ' must be accepted');
  }
  assert.equal(DEFAULT_VAD_MAXSEG_MS, 30000);
});

test('a missing binary rejects as a missing binary, not a generic failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'funasr-'));
  try {
    await assert.rejects(
      () => runFunAsr({
        binary: join(dir, 'does-not-exist.exe'),
        modelPath: 'C:/models/paraformer-q8.gguf',
        wavPath: 'C:/audio/none.wav',
        outBase: join(dir, 'o'),
        timeoutMs: 30000,
      }),
      /FunASR binary not found/
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// --- integration, against the real binary when this machine has it ---

// Relative to the repo, not absolute: these were pinned to the directory the project
// happened to live in, so moving the checkout silently turned the integration test into a
// skip. A test that disables itself when the code moves is not testing the code.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The models and the fetched binaries moved out of the checkout with the store, so deriving
// them from ROOT turned this integration test back into a skip — the same disease the comment
// above describes, one move later.
const DATA = resolveDataRoot();
const BIN = DATA.dir ? join(DATA.dir, 'artifacts/funasr-avx2/llama-funasr-paraformer.exe') : '';
const MODEL = DATA.dir ? join(DATA.dir, 'models/funasr/paraformer-q8.gguf') : '';
const VAD = DATA.dir ? join(DATA.dir, 'models/funasr/fsmn-vad.gguf') : '';
const WAV = DATA.dir ? join(DATA.dir, 'artifacts/asr-bench/real/py_p02_16k.wav') : '';
const HAVE = !!DATA.dir && [BIN, MODEL, VAD, WAV].every((p) => existsSync(p));

test('real FunASR run writes a WebVTT the parser accepts', { skip: !HAVE && 'FunASR binaries/models not present' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'funasr-real-'));
  try {
    const outBase = join(dir, 'out');
    await runFunAsr({
      binary: BIN,
      modelPath: MODEL,
      wavPath: WAV,
      vadPath: VAD,
      outBase,
      timeoutMs: 300000,
    });
    const vtt = readFileSync(`${outBase}.vtt`, 'utf8');
    assert.match(vtt, /^WEBVTT/);
    const cues = parseVtt(vtt);
    assert.ok(cues.length > 0, 'a real recording must produce cues');
    assert.ok(cues[0].endMs > cues[0].startMs);
    // The content assertion that matters: the transcript is Chinese, not empty.
    assert.match(cues.map((c) => c.text).join(''), /[\u4e00-\u9fff]/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});