/**
 * OCR via tesseract TSV output, grouped into line-level blocks with pixel
 * bounding boxes, plus a cheap text-density frame classifier (Phase 2 rule:
 * heuristics first — no bespoke vision model; a VLM label pass is a later,
 * optional enrichment).
 */
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { VcmError } from '../errors.js';
const execFileAsync = promisify(execFile);
const MAX_BUFFER = 16 * 1024 * 1024;
const MIN_WORD_CONF = 30;
const MIN_LINE_CONF = 40;
const nativeAvailability = new Map();
let wasmWorker = null;
let wasmCacheDir = '';
let wasmQueue = Promise.resolve();
/** Parse tesseract TSV (level 5 = word rows) into line-level blocks. */
export function parseTsv(tsv) {
    const lines = new Map();
    for (const row of tsv.split('\n').slice(1)) {
        const cols = row.split('\t');
        if (cols.length < 12 || cols[0] !== '5')
            continue;
        const conf = Number(cols[10]);
        const text = (cols[11] ?? '').trim();
        if (!text || !Number.isFinite(conf) || conf < MIN_WORD_CONF)
            continue;
        const key = `${cols[2]}:${cols[3]}:${cols[4]}`; // block:par:line
        const list = lines.get(key) ?? [];
        list.push({
            left: Number(cols[6]),
            top: Number(cols[7]),
            width: Number(cols[8]),
            height: Number(cols[9]),
            conf,
            text,
        });
        lines.set(key, list);
    }
    const blocks = [];
    for (const words of lines.values()) {
        const text = words.map((w) => w.text).join(' ');
        const conf = words.reduce((s, w) => s + w.conf, 0) / words.length;
        if (text.length < 2 || conf < MIN_LINE_CONF)
            continue;
        blocks.push({
            text,
            bbox: [
                Math.min(...words.map((w) => w.left)),
                Math.min(...words.map((w) => w.top)),
                Math.max(...words.map((w) => w.left + w.width)),
                Math.max(...words.map((w) => w.top + w.height)),
            ],
            conf: Math.round(conf),
        });
    }
    return blocks;
}
const CODE_SIGNALS = /[{};]|=>|::|<\/|\(\)|==|\bdef\b|\bconst\b|\blet\b|\bfn\b|\bimport\b|\breturn\b|\bfunction\b|\$\s|#include|\bclass\b/g;
/** Classify a frame from its OCR yield alone (cheap, deliberately rough). */
export function classifyFrame(blocks) {
    const text = blocks.map((b) => b.text).join('\n');
    if (text.length < 20)
        return 'talking_head';
    if (text.length < 80)
        return 'other';
    const codeHits = text.match(CODE_SIGNALS)?.length ?? 0;
    return codeHits >= 3 ? 'code' : 'slide';
}
async function nativeAvailable(binary) {
    let probe = nativeAvailability.get(binary);
    if (!probe) {
        probe = execFileAsync(binary, ['--version'], { timeout: 10_000, windowsHide: true })
            .then(() => true)
            .catch(() => false);
        nativeAvailability.set(binary, probe);
    }
    return probe;
}
async function ocrNative(imagePath, config) {
    try {
        const { stdout } = await execFileAsync(config.tesseractBin, [imagePath, 'stdout', '--psm', '3', 'tsv'], { maxBuffer: MAX_BUFFER, timeout: 120_000, killSignal: 'SIGKILL' });
        return parseTsv(stdout);
    }
    catch (err) {
        const e = err;
        if (e.code === 'ENOENT') {
            throw new VcmError('BINARY_MISSING', 'tesseract was not found on PATH. Install tesseract or set VCM_TESSERACT_BIN.');
        }
        // A single unreadable frame should not sink the whole visual stage.
        return [];
    }
}
async function getWasmWorker(config) {
    const cacheDir = join(config.cacheDir, 'tesseract');
    if (wasmWorker && wasmCacheDir === cacheDir)
        return wasmWorker;
    if (wasmWorker) {
        const previous = await wasmWorker.catch(() => null);
        await previous?.terminate().catch(() => undefined);
    }
    mkdirSync(cacheDir, { recursive: true });
    wasmCacheDir = cacheDir;
    // 'eng' alone cannot read Chinese on-screen text, which is the whole point of
    // OCR in a Chinese-language video. The language is configurable so the wasm
    // path can train/load chi_sim without editing this file again.
    const ocrLang = process.env.VCM_OCR_LANG || 'chi_sim+eng';
    wasmWorker = import('tesseract.js')
        .then(({ createWorker, OEM }) => createWorker(ocrLang, OEM.LSTM_ONLY, {
        cachePath: cacheDir,
        logger: (message) => {
            if (message.status === 'recognizing text')
                return;
            console.error(`[video-context-mcp] tesseract.js: ${message.status} ${Math.round(message.progress * 100)}%`);
        },
    }))
        .catch((err) => {
        wasmWorker = null;
        throw new VcmError('VISUAL_FAILED', `Could not initialize the self-contained OCR model (${err instanceof Error ? err.message.slice(0, 200) : err}). Check network access or run video-context-mcp setup --all.`);
    });
    return wasmWorker;
}
async function ocrWasm(imagePath, config) {
    let resolveTurn;
    const previous = wasmQueue;
    wasmQueue = new Promise((resolve) => {
        resolveTurn = resolve;
    });
    await previous;
    try {
        const worker = await getWasmWorker(config);
        const { data } = await worker.recognize(imagePath, {}, { blocks: true, text: false });
        const lines = data.blocks?.flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines)) ??
            [];
        return lines
            .filter((line) => line.text.trim().length >= 2 && line.confidence >= MIN_LINE_CONF)
            .map((line) => ({
            text: line.text.trim(),
            bbox: [line.bbox.x0, line.bbox.y0, line.bbox.x1, line.bbox.y1],
            conf: Math.round(line.confidence),
        }));
    }
    catch (err) {
        if (err instanceof VcmError)
            throw err;
        throw new VcmError('VISUAL_FAILED', `Self-contained OCR failed (${err instanceof Error ? err.message.slice(0, 200) : err}). Run video-context-mcp doctor or set VCM_TESSERACT_BIN.`);
    }
    finally {
        resolveTurn?.();
    }
}
export async function warmOcr(config, dispose = false) {
    const worker = await getWasmWorker(config);
    if (dispose) {
        await worker.terminate();
        wasmWorker = null;
        wasmCacheDir = '';
    }
}
/** Run the selected native or WASM OCR provider on one frame. */
export async function ocrFrame(imagePath, config) {
    if (config.ocrBackend === 'wasm')
        return ocrWasm(imagePath, config);
    if (config.ocrBackend === 'native')
        return ocrNative(imagePath, config);
    if (config.binaryOverrides.tesseract)
        return ocrNative(imagePath, config);
    return (await nativeAvailable(config.tesseractBin))
        ? ocrNative(imagePath, config)
        : ocrWasm(imagePath, config);
}
//# sourceMappingURL=ocr.js.map