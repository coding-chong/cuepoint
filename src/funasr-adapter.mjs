/**
 * FunASR adapter: turn Paraformer's SRT output into the WebVTT file the caller reads.
 *
 * Three facts about this boundary, each measured rather than assumed:
 *
 * 1. The binary writes SRT to **stdout**. `transcribeToVtt` reads `${outBase}.vtt` from
 *    **disk** (whisper.js). Something has to bridge that, and it is this module.
 * 2. FunASR timestamps use a **comma** before the milliseconds. `vtt.js:6` requires a
 *    **period**, and a non-matching line is skipped silently — an SRT file piped straight
 *    into parseVtt returns ZERO cues and throws nothing. Measured: 129 lines in, 0 cues out.
 * 3. Writing the file is not optional. `close` can resolve cleanly with no output file,
 *    and the failure then surfaces as ASR_FAILED from readFileSync — a message that looks
 *    like missing output rather than a malformed invocation.
 */

import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';

/** FunASR accepts only these flags; anything else is a caller mistake, not a passthrough. */
export const FUNASR_ALLOWED_FLAGS = new Set(['-m', '-a', '--vad', '--vad-maxseg', '--srt', '--ids']);

/** VAD segments are cut mid-word beyond this length, so the default stays generous. */
export const DEFAULT_VAD_MAXSEG_MS = 30000;

/**
 * Reject a model this engine cannot load, before spawning anything.
 *
 * `ensureWhisperModel` only checks that the path exists, so pointing VCM_WHISPER_MODEL at a
 * .gguf passes it and the failure arrives later as an unreadable-format error from the
 * binary — or does not arrive at all. Checking here keeps the message on the real problem.
 */
export function assertFunAsrModel(modelPath) {
    if (!modelPath)
        throw new Error('VCM_WHISPER_MODEL is not set; point it at a FunASR .gguf');
    if (!modelPath.toLowerCase().endsWith('.gguf')) {
        throw new Error(`VCM_WHISPER_MODEL must be a FunASR .gguf, got ${modelPath}`);
    }
}

/**
 * Convert FunASR SRT to WebVTT.
 *
 * The comma-to-period rewrite is the load-bearing part: without it the parser returns an
 * empty cue list rather than failing, so a silent zero-segment ingest looks like a video
 * with no speech.
 */
export function srtToVtt(srt) {
    const body = srt
        .replace(/\r\n/g, '\n')
        // 00:00:01,720 -> 00:00:01.720
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
        // Drop the numeric cue index lines; WebVTT does not require them.
        .replace(/^\d+\s*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (!body)
        return 'WEBVTT\n';
    return `WEBVTT\n\n${body}\n`;
}

/**
 * Run FunASR and write `<outBase>.vtt`.
 *
 * `outBase` follows whisper.cpp's convention: the extension is appended here, because that
 * is what `transcribeToVtt` reads back.
 */
export function runFunAsr({ binary, modelPath, wavPath, vadPath, outBase, vadMaxSegMs = DEFAULT_VAD_MAXSEG_MS, timeoutMs, onProgress, signal }) {
    assertFunAsrModel(modelPath);
    const args = ['-m', modelPath, '-a', wavPath];
    if (vadPath) {
        args.push('--vad', vadPath);
        if (vadMaxSegMs > 0)
            args.push('--vad-maxseg', String(vadMaxSegMs));
    }
    args.push('--srt');
    for (const flag of args) {
        if (flag.startsWith('-') && !FUNASR_ALLOWED_FLAGS.has(flag)) {
            throw new Error(`FunASR does not accept ${flag}; allowed: ${[...FUNASR_ALLOWED_FLAGS].join(' ')}`);
        }
    }
    return new Promise((resolve, reject) => {
        // stdout and stderr go to files, not pipes: a pipe can stall on a full buffer and
        // leave the child blocked with no way to make progress.
        const outFd = openSync(`${outBase}.funasr-stdout.txt`, 'w');
        const errFd = openSync(`${outBase}.funasr-stderr.txt`, 'w');
        const child = spawn(binary, args, { stdio: ['ignore', outFd, errFd] });
        let settled = false;
        const finish = (fn, value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            closeSync(outFd);
            closeSync(errFd);
            fn(value);
        };
        const timer = timeoutMs > 0
            ? setTimeout(() => {
                child.kill('SIGKILL');
                finish(reject, new Error(`FunASR exceeded the ${Math.round(timeoutMs / 60000)} minute limit and was killed`));
            }, timeoutMs)
            : null;
        if (timer?.unref)
            timer.unref();
        signal?.addEventListener('abort', () => {
            child.kill('SIGKILL');
            finish(reject, new Error('FunASR was cancelled'));
        });
        child.on('error', (err) => {
            finish(reject, err.code === 'ENOENT'
                ? new Error(`FunASR binary not found: ${binary}`)
                : err);
        });
        child.on('close', (code) => {
            if (code !== 0) {
                let stderr = '';
                try {
                    stderr = readFileSync(`${outBase}.funasr-stderr.txt`, 'utf8').slice(-400);
                }
                catch {
                    // The exit code alone still identifies the failure.
                }
                finish(reject, new Error(`FunASR exited with code ${code}${stderr ? `: ${stderr.trim()}` : ''}`));
                return;
            }
            try {
                const srt = readFileSync(`${outBase}.funasr-stdout.txt`, 'utf8');
                if (!srt.trim())
                    throw new Error('FunASR produced no output; the audio may be silent or the model unsupported');
                // Write before resolving: the caller reads this file synchronously the
                // moment the promise settles.
                writeFileSync(`${outBase}.vtt`, srtToVtt(srt), 'utf8');
                onProgress?.(100);
                finish(resolve, undefined);
            }
            catch (err) {
                finish(reject, err);
            }
        });
    });
}