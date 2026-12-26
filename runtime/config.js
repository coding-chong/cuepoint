import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
// all-MiniLM-L6-v2 is English-only. Measured on Chinese sentence pairs it produced
// cosine 0.52-0.70 across the board: 处理器散热需要更好的风扇 scored 0.696 against
// 男角色的身份标签大于性别标签, higher than two sentences from the same topic scored
// against each other (0.629). With no spread, the semantic route contributes noise to
// the RRF fusion rather than signal.
//
// bge-small-zh-v1.5 is trained on Chinese. On the same five sentences it ranked the
// same-topic pair highest (0.509) and an unrelated pair lowest (0.234): a 0.27 spread
// against the English model's 0.18 with the ordering inverted.
//
// It is 512-dimensional, not 384. Nothing hardcodes a dimension, but a vector store
// built with the old model is incompatible and must be rebuilt — which is what
// repair_embeddings exists for.
export const DEFAULT_EMBED_MODEL = 'Xenova/bge-small-zh-v1.5';
// 'main' rather than a pinned sha: the pinned one belonged to the previous model and a
// stale sha makes the download 404 on a model that is perfectly fetchable.
export const DEFAULT_EMBED_REVISION = 'main';
function expandHome(p) {
    if (p === '~')
        return homedir();
    if (p.startsWith('~/'))
        return join(homedir(), p.slice(2));
    return p;
}
function num(raw, fallback) {
    const n = Number(raw ?? Number.NaN);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}
function choice(name, raw, values, fallback) {
    if (raw === undefined)
        return fallback;
    if (values.includes(raw))
        return raw;
    throw new Error(`${name} must be one of ${values.join(', ')}, got: ${raw}`);
}
export function loadConfig(env = process.env) {
    // Data root: scripts and tests already use CUEPOINT_DATA_DIR (default D:\cuepoint-data on
    // Windows), so the runtime honours it too. VCM_CACHE_DIR still wins when both are set,
    // because it names the cache directory itself rather than the tree that holds it.
    const rawCache = env.VCM_CACHE_DIR
        ? expandHome(env.VCM_CACHE_DIR)
        : env.CUEPOINT_DATA_DIR
            ? join(expandHome(env.CUEPOINT_DATA_DIR), 'cache')
            : join(homedir(), '.cache', 'video-context-mcp');
    if (!isAbsolute(rawCache)) {
        throw new Error(`VCM_CACHE_DIR must be an absolute path, got: ${rawCache}`);
    }
    const binaryOverrides = {};
    if (env.VCM_YTDLP_BIN)
        binaryOverrides.ytdlp = expandHome(env.VCM_YTDLP_BIN);
    if (env.VCM_FFMPEG_BIN)
        binaryOverrides.ffmpeg = expandHome(env.VCM_FFMPEG_BIN);
    if (env.VCM_FFPROBE_BIN)
        binaryOverrides.ffprobe = expandHome(env.VCM_FFPROBE_BIN);
    if (env.VCM_TESSERACT_BIN)
        binaryOverrides.tesseract = expandHome(env.VCM_TESSERACT_BIN);
    if (env.VCM_WHISPER_BIN)
        binaryOverrides.whisper = expandHome(env.VCM_WHISPER_BIN);
    const asrModel = env.VCM_ASR_MODEL ?? 'Xenova/whisper-base.en';
    const embedModel = env.VCM_EMBED_MODEL ?? DEFAULT_EMBED_MODEL;
    return {
        cacheDir: rawCache,
        cookiesFile: env.YTDLP_COOKIES_FILE ? expandHome(env.YTDLP_COOKIES_FILE) : undefined,
        maxCacheGb: num(env.VCM_MAX_CACHE_GB, 20),
        toolchainMode: choice('VCM_TOOLCHAIN_MODE', env.VCM_TOOLCHAIN_MODE, ['managed', 'system'], 'managed'),
        ytdlpBin: binaryOverrides.ytdlp ?? 'yt-dlp',
        ffmpegBin: binaryOverrides.ffmpeg ?? 'ffmpeg',
        ffprobeBin: binaryOverrides.ffprobe ?? 'ffprobe',
        tesseractBin: binaryOverrides.tesseract ?? 'tesseract',
        whisperBin: binaryOverrides.whisper ?? 'whisper-cli',
        binaryOverrides,
        ocrBackend: choice('VCM_OCR_BACKEND', env.VCM_OCR_BACKEND, ['auto', 'native', 'wasm'], 'auto'),
        // OCR is off by default. Frames are what peek_frame needs and a vision model
        // reads them directly; OCR only exists to make on-screen text keyword-searchable,
        // and the bundled tesseract.js path silently falls back to the English model when
        // chi_sim is unavailable, so a Chinese video produced 126 blocks of noise while
        // costing minutes per ingest. Opt in with VCM_OCR=on when screen-text search is
        // actually needed.
        ocrEnabled: env.VCM_OCR === 'on',
        asrBackend: choice('VCM_ASR_BACKEND', env.VCM_ASR_BACKEND, ['auto', 'native', 'transformers'], 'auto'),
        whisperModel: env.VCM_WHISPER_MODEL ? expandHome(env.VCM_WHISPER_MODEL) : undefined,
        // FunASR needs a VAD model to segment long audio; without it the adapter runs
        // the whole file through one pass and the segments get very long.
        funasrVad: env.VCM_FUNASR_VAD ? expandHome(env.VCM_FUNASR_VAD) : undefined,
        // VAD only decides where speech is, not how long a segment ends up: measured
        // across 3 s to 30 s, mergeCues re-splits to the same shape regardless. A large
        // value therefore costs nothing and avoids cutting mid-phrase.
        // 30 s produced segments of 64-200 characters with a p90 of exactly the ceiling, i.e. long
    // unbroken monologues. VAD prefers to cut at silence, so lowering the ceiling only affects the
    // stretches that never pause — 12 s keeps those under ~70 characters without cutting mid-clause.
    funasrVadMaxSegMs: num(env.VCM_FUNASR_VAD_MAXSEG, 12000),
        asrModel,
        asrRevision: env.VCM_ASR_REVISION ??
            (asrModel === 'Xenova/whisper-base.en' ? '95bf40a508535962c6483ead40270b2e32267508' : 'main'),
        embedModel,
        embedRevision: env.VCM_EMBED_REVISION ??
            (embedModel === DEFAULT_EMBED_MODEL ? DEFAULT_EMBED_REVISION : 'main'),
        maxVideoHeight: num(env.VCM_MAX_VIDEO_HEIGHT, 720),
        sceneThreshold: num(env.VCM_SCENE_THRESHOLD, 0.3),
        minFrameGapS: num(env.VCM_MIN_FRAME_GAP_S, 10),
        maxFrames: num(env.VCM_MAX_FRAMES, 500),
    };
}
//# sourceMappingURL=config.js.map