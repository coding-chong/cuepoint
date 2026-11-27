/**
 * Dense embeddings for hybrid search: Transformers.js (ONNX, local CPU) into
 * LanceDB beside the SQLite index. All imports of this module are dynamic —
 * the model runtime never loads unless embedding or semantic search is used.
 *
 * Storage is generational like everything else: a video's vectors are
 * replaced atomically per ingest, keyed by stable row ids (seg-N / frame-N).
 */
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DEFAULT_EMBED_MODEL, DEFAULT_EMBED_REVISION } from '../config.js';
import { VcmError } from '../errors.js';
import { acquireRuntimeLock } from '../runtime/lock.js';
const TABLE = 'chunks';
// Upstream shipped this file under dist/pipeline/, so '../../vendor' reached the package
// root. The ejected tree drops the dist/ level, which makes that specifier resolve one
// directory too high and the import fails — silently, because whisper.js catches it and
// semantic search just reports unavailable. '../vendor' is where the file actually is.
const TRANSFORMERS_RUNTIME = '../vendor/transformers.node.min.mjs';
const BATCH_SIZE = 16;
const MAX_DOC_CHARS = 1000;
// Squared-L2 cutoff for a semantic hit, i.e. 2 - 2cos on normalized vectors.
// Measured on the real 30-minute recording: genuine paraphrases reach 0.559 cosine at
// worst (distance 0.882), and queries about unrelated subjects reach 0.454 at best
// (distance 1.092). 1.0 sits in the gap. This is a conservative cut on one video's
// data, chosen so an unrelated question returns nothing instead of a plausible-looking
// passage; widen it if real use shows relevant hits being dropped.
const MAX_VECTOR_DISTANCE = 1.0;
const MIN_SCREEN_CHARS = 20;
export const DEFAULT_EMBED_ARTIFACT = {
    model: DEFAULT_EMBED_MODEL,
    revision: DEFAULT_EMBED_REVISION,
    relativePath: 'onnx/model_quantized.onnx',
    // bge-small-zh-v1.5 quantized. Both values were computed from the file the mirror
    // actually serves, not copied from documentation: a mismatch here makes every
    // embedding load fail an integrity check.
    size: 24_010_842,
    sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
};
/** Pure doc builder (unit-tested): what gets embedded for a video. */
export function buildEmbedDocs(segments, frames) {
    const docs = [];
    for (const s of segments) {
        const text = s.text.trim().slice(0, MAX_DOC_CHARS);
        if (text)
            docs.push({ id: `seg-${s.id}`, kind: 'speech', ts_ms: s.start_ms, text });
    }
    for (const f of frames) {
        const text = (f.ocrText ?? '').trim().slice(0, MAX_DOC_CHARS);
        if (text.length >= MIN_SCREEN_CHARS) {
            docs.push({ id: `frame-${f.id}`, kind: 'screen', ts_ms: f.ts_ms, text });
        }
    }
    return docs;
}
/** Load OCR in stable provider/insertion order before constructing screen documents. */
export function loadEmbedFrames(db, videoId) {
    const rows = db
        .prepare(`SELECT f.id, f.ts_ms, b.text AS ocr_text
       FROM frames f
       LEFT JOIN ocr_blocks b ON b.frame_id = f.id
       WHERE f.video_id = ?
       ORDER BY f.ts_ms, f.id, b.id`)
        .all(videoId);
    const frames = new Map();
    for (const row of rows) {
        let frame = frames.get(row.id);
        if (!frame) {
            frame = { id: row.id, ts_ms: row.ts_ms, texts: [] };
            frames.set(row.id, frame);
        }
        if (row.ocr_text)
            frame.texts.push(row.ocr_text);
    }
    return [...frames.values()].map((frame) => ({
        id: frame.id,
        ts_ms: frame.ts_ms,
        ocrText: frame.texts.length > 0 ? frame.texts.join(' ') : null,
    }));
}
let vectorMutationTail = Promise.resolve();
function serializeVectorMutation(fn) {
    const result = vectorMutationTail.then(fn, fn);
    vectorMutationTail = result.then(() => undefined, () => undefined);
    return result;
}
function embedKey(config) {
    return `${config.cacheDir}\0${config.embedModel}\0${config.embedRevision}`;
}
function defaultArtifactPath(config) {
    if (config.embedModel !== DEFAULT_EMBED_ARTIFACT.model ||
        config.embedRevision !== DEFAULT_EMBED_ARTIFACT.revision) {
        return null;
    }
    // transformers.js omits the revision directory when the revision is 'main'.
    // Building the path unconditionally produced transformers/<model>/main/onnx/...
    // while the downloader wrote transformers/<model>/onnx/..., so the integrity
    // check looked at a file that was never created and every load failed.
    const base = join(config.cacheDir, 'transformers', DEFAULT_EMBED_ARTIFACT.model);
    return DEFAULT_EMBED_ARTIFACT.revision === 'main'
        ? join(base, DEFAULT_EMBED_ARTIFACT.relativePath)
        : join(base, DEFAULT_EMBED_ARTIFACT.revision, DEFAULT_EMBED_ARTIFACT.relativePath);
}
function assertSafeArtifactPath(config, path) {
    const root = resolve(config.cacheDir);
    const candidate = resolve(path);
    const rel = relative(root, candidate);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new VcmError('EMBED_FAILED', 'Refusing to modify an embedding artifact outside the cache.');
    }
    let current = root;
    for (const part of rel.split(sep)) {
        current = join(current, part);
        try {
            if (lstatSync(current).isSymbolicLink()) {
                throw new VcmError('EMBED_FAILED', `Refusing to modify an embedding cache path containing a symbolic link: ${current}`);
            }
        }
        catch (err) {
            if (err.code === 'ENOENT')
                return;
            throw err;
        }
    }
}
async function sha256File(path) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path))
        hash.update(chunk);
    return hash.digest('hex');
}
/** Read-only integrity status used by model loading and `doctor`. */
export async function inspectEmbeddingCache(config) {
    const path = defaultArtifactPath(config);
    if (path === null) {
        return {
            state: 'custom_unverified',
            model: config.embedModel,
            revision: config.embedRevision,
            path: null,
            expectedSize: null,
            actualSize: null,
            sha256: null,
            remediation: 'Custom embedding artifacts have no packaged checksum; run video-context-mcp setup --all to load-test this model.',
        };
    }
    try {
        assertSafeArtifactPath(config, path);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink()) {
            return {
                state: 'invalid',
                model: config.embedModel,
                revision: config.embedRevision,
                path,
                expectedSize: DEFAULT_EMBED_ARTIFACT.size,
                actualSize: stat.size,
                sha256: null,
                remediation: 'Run video-context-mcp setup --all to replace the invalid cached artifact.',
            };
        }
        const sha256 = await sha256File(path);
        const verified = stat.size === DEFAULT_EMBED_ARTIFACT.size && sha256 === DEFAULT_EMBED_ARTIFACT.sha256;
        return {
            state: verified ? 'verified' : 'invalid',
            model: config.embedModel,
            revision: config.embedRevision,
            path,
            expectedSize: DEFAULT_EMBED_ARTIFACT.size,
            actualSize: stat.size,
            sha256,
            remediation: verified
                ? null
                : 'Run video-context-mcp setup --all to replace the corrupt or incomplete cached artifact.',
        };
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            return {
                state: 'not_cached',
                model: config.embedModel,
                revision: config.embedRevision,
                path,
                expectedSize: DEFAULT_EMBED_ARTIFACT.size,
                actualSize: null,
                sha256: null,
                remediation: 'Run video-context-mcp setup --all to download and verify the model.',
            };
        }
        return {
            state: 'invalid',
            model: config.embedModel,
            revision: config.embedRevision,
            path,
            expectedSize: DEFAULT_EMBED_ARTIFACT.size,
            actualSize: null,
            sha256: null,
            remediation: `Could not inspect the cached artifact (${boundedDetail(err)}). Check cache permissions and run video-context-mcp setup --all.`,
        };
    }
}
function boundedDetail(err) {
    return (err instanceof Error ? err.message : String(err)).replaceAll(/\s+/g, ' ').slice(0, 200);
}
export function isEmbeddingParseFailure(err) {
    return /protobuf parsing failed|invalid protobuf|could not parse.*onnx|load model .* failed/i.test(err instanceof Error ? err.message : String(err));
}
export async function removeInvalidEmbeddingArtifact(config) {
    const path = defaultArtifactPath(config);
    if (path === null)
        return;
    assertSafeArtifactPath(config, path);
    await rm(path, { force: true });
}
async function initializePipeline(config) {
    const { pipeline, env } = (await import(TRANSFORMERS_RUNTIME));
    env.cacheDir = join(config.cacheDir, 'transformers');
    // huggingface.co is unreachable from here; hf-mirror.com serves the same files.
    // Without this the very first call fails and semantic search silently never
    // works — the cache directory is simply never created, which is easy to miss
    // because every other feature keeps working.
    if (!process.env.HF_ENDPOINT)
        env.remoteHost = 'https://hf-mirror.com';
    return (await pipeline('feature-extraction', config.embedModel, {
        dtype: 'q8',
        revision: config.embedRevision,
    }));
}
async function acquireEmbeddingLock(config) {
    const id = `embed-${createHash('sha256').update(embedKey(config)).digest('hex').slice(0, 20)}`;
    return acquireRuntimeLock(join(config.cacheDir, 'transformers'), id, {
        subject: `embedding model ${config.embedModel}@${config.embedRevision}`,
        errorCode: 'EMBED_FAILED',
    });
}
const defaultLoadOps = {
    initialize: initializePipeline,
    inspect: inspectEmbeddingCache,
    removeInvalid: removeInvalidEmbeddingArtifact,
    acquire: acquireEmbeddingLock,
};
/**
 * Build a memoized loader. Exported so concurrency and recovery can be tested
 * without downloading a real model; production uses the default operations.
 */
export function createEmbeddingModelLoader(ops = defaultLoadOps) {
    let loaded = null;
    let pending = null;
    const initialize = async (config) => {
        const lock = await ops.acquire(config);
        let recoveryAttempted = false;
        let lastError;
        try {
            const before = await ops.inspect(config);
            if (before.state === 'invalid') {
                await ops.removeInvalid(config);
                recoveryAttempted = true;
            }
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const pipeline = await ops.initialize(config);
                    const after = await ops.inspect(config);
                    if (after.state === 'invalid' || after.state === 'not_cached') {
                        lastError = new Error('the downloaded embedding artifact failed integrity validation');
                        if (attempt === 0) {
                            await ops.removeInvalid(config);
                            recoveryAttempted = true;
                            continue;
                        }
                        break;
                    }
                    return pipeline;
                }
                catch (err) {
                    lastError = err;
                    if (attempt > 0 || !isEmbeddingParseFailure(err))
                        break;
                    const health = await ops.inspect(config);
                    if (health.state === 'invalid') {
                        await ops.removeInvalid(config);
                    }
                    recoveryAttempted = true;
                }
            }
            const health = await ops.inspect(config);
            const healthHint = health.state === 'verified'
                ? 'The cached default artifact passed checksum validation, so the ONNX runtime or platform may be incompatible.'
                : health.state === 'custom_unverified'
                    ? 'The custom model cache cannot be checksum-verified automatically.'
                    : `Cache state after the attempt: ${health.state}.`;
            throw new VcmError('EMBED_FAILED', `Could not load embedding model ${config.embedModel}${recoveryAttempted ? ' after one safe recovery attempt' : ''} (${boundedDetail(lastError)}). ${healthHint} Run video-context-mcp setup --all and retry; semantic search is unavailable, but full-text search still works.`);
        }
        finally {
            lock.release();
        }
    };
    return async (config) => {
        const key = embedKey(config);
        if (loaded?.key === key)
            return loaded.pipeline;
        if (pending) {
            if (pending.key === key)
                return pending.promise;
            await pending.promise.catch(() => undefined);
            return createLoad(config);
        }
        return createLoad(config);
        function createLoad(nextConfig) {
            const nextKey = embedKey(nextConfig);
            if (loaded?.key === nextKey)
                return Promise.resolve(loaded.pipeline);
            if (pending?.key === nextKey)
                return pending.promise;
            const promise = initialize(nextConfig)
                .then((pipeline) => {
                loaded = { key: nextKey, pipeline };
                return pipeline;
            })
                .finally(() => {
                if (pending?.promise === promise)
                    pending = null;
            });
            pending = { key: nextKey, promise };
            return promise;
        }
    };
}
const loadExtractor = createEmbeddingModelLoader();
export async function warmEmbeddings(config) {
    await loadExtractor(config);
}
// Representative unit length: 1 / sqrt(512) ~= 0.0442 per component, so a normalized vector
// sits near that scale while an unnormalized one does not.
const NORM_TOLERANCE = 1e-3;

function checkNormalized(vec, index) {
    let sumSq = 0;
    for (let i = 0; i < vec.length; i++)
        sumSq += vec[i] * vec[i];
    const norm = Math.sqrt(sumSq);
    if (Math.abs(norm - 1) > NORM_TOLERANCE) {
        throw new VcmError('EMBED_FAILED', `Embedding ${index} is not unit length (|v| = ${norm.toFixed(6)}); ` +
            'the squared-L2 cutoff of 1.0 is only equal to 2 - 2cos on normalized vectors, so the ' +
            'similarity gate would silently misjudge every result. Check the model output and ' +
            'restore normalize: true before trusting search results.');
    }
}

export async function embedTexts(texts, config) {
    const pipe = await loadExtractor(config);
    const out = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const batch = texts.slice(i, i + BATCH_SIZE);
        const tensor = await pipe(batch, { pooling: 'mean', normalize: true });
        const vectors = tensor.tolist();
        // MAX_VECTOR_DISTANCE is a squared-L2 bound that only means cosine distance on unit
        // vectors. transformers.js is doing the normalizing, not this code, so the property
        // is asserted rather than assumed: a future model swap or a changed option would
        // otherwise move the cutoff silently and return confident wrong answers.
        if (config.embedRequireUnitNorm !== false) {
            vectors.forEach(checkNormalized);
        }
        out.push(...vectors);
    }
    return out;
}
function assertSafeId(videoId) {
    if (!/^[\w-]+$/.test(videoId)) {
        throw new VcmError('EMBED_FAILED', `Unsafe video id for vector store: ${videoId}`);
    }
}
async function connect(config) {
    const lancedb = await import('@lancedb/lancedb');
    return lancedb.connect(join(config.cacheDir, 'lancedb'));
}
/** Replace a video's vectors with a freshly embedded generation. */
export async function replaceVideoVectors(videoId, docs, vectors, config) {
    return serializeVectorMutation(async () => {
        assertSafeId(videoId);
        const db = await connect(config);
        const rows = docs.map((d, i) => ({ ...d, video_id: videoId, vector: vectors[i] }));
        const names = await db.tableNames();
        if (!names.includes(TABLE)) {
            if (rows.length > 0)
                await db.createTable(TABLE, rows);
            return;
        }
        const table = await db.openTable(TABLE);
        await table.delete(`video_id = '${videoId}'`);
        if (rows.length > 0)
            await table.add(rows);
    });
}
/** Remove a video's semantic rows. Safe to repeat and a no-op before first embed. */
export async function deleteVideoVectors(videoId, config) {
    return serializeVectorMutation(async () => {
        assertSafeId(videoId);
        const db = await connect(config);
        const names = await db.tableNames();
        if (!names.includes(TABLE))
            return;
        const table = await db.openTable(TABLE);
        await table.delete(`video_id = '${videoId}'`);
    });
}
/** Compact deleted rows and prune old table versions so disk is actually reclaimed. */
export async function optimizeVectors(config) {
    return serializeVectorMutation(async () => {
        const db = await connect(config);
        const names = await db.tableNames();
        if (!names.includes(TABLE))
            return;
        const table = await db.openTable(TABLE);
        await table.optimize({ cleanupOlderThan: new Date() });
    });
}
/** Cheap existence check so search never loads the model pointlessly. */
export async function hasVectors(config) {
    try {
        const db = await connect(config);
        return (await db.tableNames()).includes(TABLE);
    }
    catch {
        return false;
    }
}
/** KNN over the vector table; empty when nothing was ever embedded. */
export async function searchVectors(queryVector, limit, config, videoId) {
    const db = await connect(config);
    const names = await db.tableNames();
    if (!names.includes(TABLE))
        return [];
    const table = await db.openTable(TABLE);
    let q = table.search(queryVector).limit(limit);
    if (videoId) {
        assertSafeId(videoId);
        q = q.where(`video_id = '${videoId}'`);
    }
    const rows = (await q.toArray());
    // A plain KNN always returns nearest neighbours, so a question the video never
    // addresses still yields confident-looking passages. Measured on the real recording:
    // genuine paraphrases of what the video discusses bottom out at cosine 0.559, while
    // queries about cooking, Python or quantum computing top out at 0.454. The distance
    // returned here is squared L2 (verified: _distance equals 2 - 2cos for normalized
    // vectors), so those bands become 0.882 and 1.092, and the cut sits between them.
    //
    // An empty result is the honest answer to an unrelated question, and the caller already
    // treats 'no semantic hits' as a normal case rather than an error.
    const maxDistance = MAX_VECTOR_DISTANCE;
    return rows
        .filter((r) => typeof r._distance !== 'number' || r._distance <= maxDistance)
        .map((r) => ({
        id: r.id,
        video_id: r.video_id,
        kind: r.kind,
        ts_ms: r.ts_ms,
        text: r.text,
    }));
}
/** Embed one video's transcript + screen text; returns the doc count. */
export async function embedVideo(db, videoId, config) {
    const segments = db
        .prepare('SELECT id, start_ms, text FROM segments WHERE video_id = ? ORDER BY start_ms')
        .all(videoId);
    const frames = loadEmbedFrames(db, videoId);
    const docs = buildEmbedDocs(segments, frames);
    if (docs.length === 0) {
        await replaceVideoVectors(videoId, [], [], config);
        return { count: 0, vectorBytes: 0 };
    }
    const vectors = await embedTexts(docs.map((d) => d.text), config);
    await replaceVideoVectors(videoId, docs, vectors, config);
    const vectorBytes = vectors.reduce((total, vector, index) => total + vector.length * Float32Array.BYTES_PER_ELEMENT + Buffer.byteLength(docs[index].text), 0);
    return { count: docs.length, vectorBytes };
}
//# sourceMappingURL=embed.js.map