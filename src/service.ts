import { resolveConcurrency } from './concurrency';
import {
  canRunCodecInWorker,
  findEncoderCodec,
  resolveDecoderCodec,
  type ImageCodecDecodeResult,
  type ImageDecoderCodec,
  type ImageEncoderCodec,
  type WebGpuAccelerator,
  type WorkerCodecDescriptor,
} from './codecs/registry';
import { prepareWorkerDescriptor, withoutWasmModule } from './codecs/worker-descriptor';
import { detectCapabilities } from './capabilities';
import {
  createCanvas2D,
  decodeImageBitmap,
  DimensionSurfaceCache,
  fillBackground,
  fillBackgroundBehind,
  resolveColorSpace,
  validateBackgroundColor,
} from './canvas-utils';
import { DISPOSE_SYMBOL, type MaybeDisposable } from './disposable';
import { isAnimatedImage, readImageDimensions } from './image-header';
import { wrap as rpcWrap } from './rpc';
import { WorkerPool, resolvePoolConfig, type PoolWorkerClient } from './worker-pool';
import { shrinkToTargetSize } from './target-size';
import { CompressionError, CompressionErrorCode, extensionForMimeType } from './types';
import { applyRotation, canEncodeFormat, downscaleInSteps } from './worker-helpers';
import type {
  BatchItemResult,
  ColorSpace,
  CompressionOptions,
  CompressionPath,
  CompressionProgress,
  CompressionResult,
  DeviceCapabilities,
  ImageCompressionConfig,
  ImageWorkerApi,
  OutputFormat,
} from './types';

/**
 * Local (never posted) control surface the RPC proxy exposes — see `wrap()` in
 * src/rpc.ts. Declared here so the service can settle in-flight calls before
 * tearing the worker down.
 */
interface RpcDisposable {
  __dispose?: (reason?: Error) => void;
}

/** v2.0.0: one pooled Worker = raw Worker + RPC proxy + terminate(). */
interface PooledWorker extends PoolWorkerClient {
  proxy: ImageWorkerApi & RpcDisposable;
  raw: Worker;
  /** Codec ids hydrated into this Worker incarnation (resets after idle teardown). */
  hydrated: Set<string>;
}

function isDataCloneError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    ((err as {name?: string}).name === 'DataCloneError' ||
      String((err as {message?: string}).message ?? '').includes('DataCloneError'))
  );
}

/** v2.1.0: normalize a decoder codec result (ImageBitmap or raw RGBA) to an ImageBitmap. */
async function codecResultToBitmap(result: ImageCodecDecodeResult): Promise<ImageBitmap> {
  const maybeBitmap = result as unknown as ImageBitmap;
  if (
    result &&
    typeof (result as {close?: unknown}).close === 'function' &&
    typeof (result as {width?: unknown}).width === 'number' &&
    typeof (result as {height?: unknown}).height === 'number'
  ) {
    return maybeBitmap;
  }
  const {data, width, height} = result as {data: Uint8ClampedArray; width: number; height: number};
  if (!data || !width || !height) throw new Error('Decoder codec returned invalid RGBA result');
  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d') as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) throw new Error('Canvas2D context unavailable for decoder codec result');
  const imageData =
    typeof (ctx as {createImageData?: unknown}).createImageData === 'function'
      ? ctx.createImageData(width, height)
      : new ImageData(width, height);
  imageData.data.set(data);
  ctx.putImageData(imageData, 0, 0);
  if (
    canvas instanceof OffscreenCanvas &&
    typeof canvas.transferToImageBitmap === 'function'
  ) {
    return canvas.transferToImageBitmap();
  }
  return await createImageBitmap(canvas as unknown as ImageBitmapSource);
}

/** v2.1.0: optional main-thread WebGPU pre-processing (sharpen) before encoding. */
async function preprocessWithAccelerator(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  accelerator: WebGpuAccelerator | undefined,
  sharpen: number | undefined,
): Promise<Uint8ClampedArray> {
  if (!accelerator?.available || typeof accelerator.__runSteps !== 'function') return rgba;
  if (!sharpen || sharpen <= 0) return rgba;
  try {
    // image-codecs `__runSteps` step shape: { op, options }.
    const steps = [{op: 'sharpen', options: {sigma: 1, amount: sharpen}}];
    const result = (await accelerator.__runSteps(
      {rgba: new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height},
      steps,
    )) as {image?: {rgba: Uint8Array; width: number; height: number}} | null;
    if (
      result?.image?.width === width &&
      result.image.height === height &&
      result.image.rgba
    ) {
      const out = result.image.rgba;
      return new Uint8ClampedArray(out.buffer, out.byteOffset, out.byteLength);
    }
  } catch {
    // Auto-fallback to the CPU pixels when WebGPU fails.
  }
  return rgba;
}

/** v2.1.0: encode an HTMLCanvasElement's pixels through a main-thread encoder codec. */
async function encodeCanvasWithMainCodec(
  canvas: HTMLCanvasElement,
  codec: ImageEncoderCodec,
  mimeType: string,
  quality: number,
  accelerator?: WebGpuAccelerator,
  sharpen?: number,
): Promise<Blob> {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas2D context unavailable for codec encode');
  let rgba: Uint8ClampedArray = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  rgba = await preprocessWithAccelerator(rgba, canvas.width, canvas.height, accelerator, sharpen);
  const bytes = await codec.encode(rgba, canvas.width, canvas.height, {quality});
  return new Blob([bytes as BlobPart], {type: mimeType});
}

/** v1.4.0: target-size metadata a path may already carry on its partial result. */
type TargetSizeMeta = Pick<CompressionResult, 'targetMet' | 'outputQuality' | 'outputScale'>;

/**
 * Internal output of a single cascade path, before `buildResult()` wraps it
 * into a public `CompressionResult` (adds `file`, `name`, `path`, timings…).
 * `blob` is internal only — v2.0.0 removed the public `result.blob` alias.
 */
interface PathOutput {
  blob: Blob;
  compressedSize?: number;
  width: number;
  height: number;
  mimeType: string;
  targetMet?: boolean;
  outputQuality?: number;
  outputScale?: number;
  colorSpace?: ColorSpace;
}

/**
 * v1.4.0: build a target-size metadata object **without undefined keys**, so a
 * result only advertises `targetMet` / `outputQuality` / `outputScale` when the
 * ladder actually produced a value (keeps non-`maxSizeMB` results byte-for-byte
 * identical to v1.3.x, which matters for tests and for callers that iterate
 * `Object.keys(result)`).
 */
function metaWith(meta?: TargetSizeMeta): TargetSizeMeta {
  const out: TargetSizeMeta = {};
  if (!meta) return out;
  if (meta.targetMet !== undefined) out.targetMet = meta.targetMet;
  if (meta.outputQuality !== undefined) out.outputQuality = meta.outputQuality;
  if (meta.outputScale !== undefined) out.outputScale = meta.outputScale;
  return out;
}

/**
 * Worker URL resolution lives in ./worker-resolution (single source of truth,
 * unit-tested via worker-resolution.spec.ts). Re-exported here because
 * `resolveWorker` has been part of the public API surface since v0.9.
 */
import { resolveWorker, workerFallbackUrl } from './worker-resolution';
export { resolveWorker, workerFallbackUrl };

// ============================================================================
// HEIC pre-decode extracted to ./heic (re-exported here for backwards compat)
// ============================================================================
import { tryDecodeHEICInternal } from './heic';
export { tryDecodeHEICLazy } from './heic';

/**
 * v1.6.1: module-level capability caches. Every `new ImageCompression()` used to
 * re-run `detectCapabilities()` and spawn its own probe Worker, so apps creating
 * instances per component/framework lifecycle paid that cost repeatedly. The
 * environment does not change within a page, so one probe is shared by all
 * instances. `resetCapabilitiesCache()` is an internal test hook (not exported
 * from the package index).
 */
export interface WorkerCapabilityProbeResult {
  hasOffscreenCanvas: boolean;
  hasWebCodecs: boolean;
  hasCreateImageBitmap: boolean;
  roundtripOk: boolean;
}
let sharedDetectCapabilities: Promise<DeviceCapabilities> | null = null;
let sharedWorkerCapabilitiesProbe: Promise<WorkerCapabilityProbeResult | null> | null = null;
/** Shared cache of format-encode probes; a pending Promise dedupes concurrent misses. */
export type FormatSupportCacheEntry = boolean | Promise<boolean>;
export const sharedFormatSupportCache = new Map<string, FormatSupportCacheEntry>();

/** v1.6.1 internal test hook: forget the shared capability probes. */
export function resetCapabilitiesCache(): void {
  sharedDetectCapabilities = null;
  sharedWorkerCapabilitiesProbe = null;
  sharedFormatSupportCache.clear();
}

async function formatIsSupported(format: string): Promise<boolean> {
  const cached = sharedFormatSupportCache.get(format);
  if (cached !== undefined) return cached;
  const probe = canEncodeFormat(format).then((supported) => {
    sharedFormatSupportCache.set(format, supported);
    return supported;
  });
  sharedFormatSupportCache.set(format, probe);
  // Defensive: if the probe ever rejects, evict this entry so a later call can retry.
  probe.catch(() => {
    if (sharedFormatSupportCache.get(format) === probe) sharedFormatSupportCache.delete(format);
  });
  return probe;
}

/**
 * v1.6.0: normalize any thrown value into a `CompressionError`. */
function toCompressionError(err: unknown): CompressionError {
  if (err instanceof CompressionError) return err;
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new CompressionError('ABORTED', 'Compression was aborted', { cause: err });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new CompressionError('UNKNOWN', message, { cause: err });
}

/**
 * v1.6.0: explicit resource management (`using`) — merged into the class type in
 * this same module so the runtime property attached below is typed.
 */
export interface ImageCompression extends MaybeDisposable {}

/**
 * Framework-agnostic image compression service with progressive enhancement.
 *
 * Cascade paths (best to worst):
 * 1. webcodecs-worker  — WebCodecs + OffscreenCanvas in Worker (best)
 * 2. offscreen-worker  — OffscreenCanvas + Canvas2D in Worker
 * 3. canvas-main       — Canvas2D on main thread
 * 4. server-fallback   — Returns the original file (caller uploads to server)
 *
 * Each path has try/catch fallback to the next. Never throws to the caller.
 *
 * Usage:
 * ```ts
 * import { ImageCompression } from '@gkzlabs/image-compression';
 *
 * const svc = new ImageCompression();
 * const result = await svc.compress(file, { quality: 0.85 });
 * // result.file, result.name, result.path, etc.
 *
 * // Cleanup when done
 * svc.dispose();
 * ```
 */
export class ImageCompression {
  /**
   * v1.5.0: how much of the file the `maxPixels` guard reads. Every supported
   * container (PNG/JPEG/GIF/WebP) declares its dimensions within the first few
   * hundred bytes; 64 KB is comfortable headroom for a JPEG stuffed with a large
   * EXIF/ICC segment before the frame header.
   */
  private static readonly PIXEL_GUARD_HEADER_BYTES = 64 * 1024;

  /**
   * Files smaller than this (in bytes) skip Worker paths entirely.
   *
   * Why: Worker spawn + structured-clone of the Blob is ~30-100ms of overhead.
   * For files under 100KB, the entire compression pipeline runs in <50ms on
   * the main thread, so the Worker overhead would be a net loss.
   *
   * Tuned empirically: 100KB is the sweet spot where:
   * - Smaller files: canvas-main is faster end-to-end
   * - Larger files: Worker wins because it doesn't block the UI thread
   *
   * Exposed for testing. Not part of the public API.
   */
  protected static readonly WORKER_SIZE_THRESHOLD_BYTES = 100_000;

  /**
   * v1.2.0: true when a Worker path handled the manual transforms itself
   * (via encodeOffscreenWithTransforms). Used to set `__transformsApplied`
   * so the main-thread `applyTransformsIfRequested()` stage becomes a no-op
   * and doesn't double-apply rotate/mirror/exact-size.
   */
  private static transformsHandledByWorker(
    path: CompressionPath,
    options: CompressionOptions,
  ): boolean {
    const hasManualTransform =
      options.rotate !== undefined ||
      options.mirror !== undefined ||
      options.width !== undefined ||
      options.height !== undefined;
    const isWorkerPath =
      path === 'webcodecs-worker' || path === 'offscreen-worker' || path === 'codec-worker';
    return isWorkerPath && hasManualTransform;
  }

  /**
   * v1.3.0: true when a Worker path handled the `maxSizeMB` target-size ladder
   * in-worker (via encodeWithTargetSize). Used to set `__targetSizeApplied`
   * so the main-thread `reachTargetSize()` becomes a no-op (prevents the
   * double re-encode). On devices WITHOUT a Worker this is never true, so the
   * main-thread ladder still runs as the universal fallback.
   */
  private static targetSizeHandledByWorker(
    path: CompressionPath,
    options: CompressionOptions,
  ): boolean {
    const wantsTargetSize = (options.maxSizeMB ?? 0) > 0;
    const isWorkerPath =
      path === 'webcodecs-worker' || path === 'offscreen-worker' || path === 'codec-worker';
    return isWorkerPath && wantsTargetSize;
  }

  /**
   * v1.3.3: true when the cascade will hand this file to a Worker path — and
   * that Worker can therefore own HEIC decoding. Keeps the WASM decoder off the
   * UI thread on devices that have a Worker; devices without one still
   * pre-decode on the main thread (see the HEIC block in compress()).
   *
   * Mirrors the Worker gates in selectPaths(): needs hasWorker +
   * hasOffscreenCanvas, and the file must clear WORKER_SIZE_THRESHOLD_BYTES.
   */
  private static heicDecodedByWorker(
    caps: DeviceCapabilities,
    options: CompressionOptions,
  ): boolean {
    if (!caps.hasWorker || !caps.hasOffscreenCanvas) return false;
    const fileSize = (options as { originalSize?: number }).originalSize ?? Infinity;
    if (fileSize < ImageCompression.WORKER_SIZE_THRESHOLD_BYTES) return false;
    const forced = options.forcePath;
    if (forced !== undefined) {
      return (
        forced === 'webcodecs-worker' ||
        forced === 'offscreen-worker' ||
        forced === 'codec-worker'
      );
    }
    return true;
  }

  private capabilities: DeviceCapabilities | null = null;
  private capabilitiesPromise: Promise<DeviceCapabilities> | null = null;
  /** v2.0.0: tier-sized pool of RPC Workers (lazy-spawn, FIFO queue, idle shrink). */
  private pool: WorkerPool<PooledWorker> | null = null;

  /**
   * @param config v2.0.0: optional Worker pool settings
   *   (`maxWorkers`, `workerIdleTimeoutMs`). Defaults derive from the DeviceTier.
   */
  constructor(private readonly config: ImageCompressionConfig = {}) {}

  /**
   * Lazy-init: detect capabilities on first call, cache forever.
   *
   * Returns main-thread capabilities IMMEDIATELY (no worker probe).
   * The worker probe runs in the background and updates caps when ready.
   * This way getCapabilities() never blocks the UI.
   *
   * Note: until the worker probe completes, the cascade may include
   * Worker paths that would fail. The cascade's automatic fallback to
   * canvas-main handles this — compression always succeeds, just may
   * be slower for the first call after page load.
   */
  getCapabilities(): Promise<DeviceCapabilities> {
    if (this.capabilities) return Promise.resolve(this.capabilities);
    if (this.capabilitiesPromise) return this.capabilitiesPromise;
    if (!sharedDetectCapabilities) sharedDetectCapabilities = detectCapabilities();
    this.capabilitiesPromise = sharedDetectCapabilities
      .then((caps) => {
        this.capabilities = caps;
        // Fire-and-forget worker probe — updates caps in the background.
        // We create a NEW object (not mutate) so subscribers using object
        // identity (like Angular signals) see the change.
        // After probe completes (success or timeout/error), we update the
        // worker caps to their final values (true if available, false if not).
        // This way the UI can distinguish "still probing" from "probed, not available".
        this.probeWorkerCapabilities()
          .then((workerCaps) => {
            if (this.capabilities) {
              this.capabilities = {
                ...this.capabilities,
                hasOffscreenCanvasInWorker: workerCaps?.hasOffscreenCanvas ?? false,
                hasWebCodecsInWorker: workerCaps?.hasWebCodecs ?? false,
                hasCreateImageBitmapInWorker: workerCaps?.hasCreateImageBitmap ?? false,
                // `roundtripOk` is the result of the actual decode→draw→encode
                // test in the worker. If false, the cascade skips Worker paths
                // (Chrome bitmap detach bug, broken transferToImageBitmap, etc.).
                // workerCaps is null on probe timeout — treat as "reliable" (default)
                // so a slow probe doesn't break the cascade.
                workerPathsReliable: workerCaps ? workerCaps.roundtripOk : true,
              };
            }
          })
          .catch((err) => {
            console.warn('[ImageCompression] background worker probe failed:', err);
            if (this.capabilities) {
              this.capabilities = {
                ...this.capabilities,
                hasOffscreenCanvasInWorker: false,
                hasWebCodecsInWorker: false,
                hasCreateImageBitmapInWorker: false,
                // Probe threw — assume paths are reliable (default) and let
                // the cascade's try/catch fallback handle any actual runtime
                // failure. Being too aggressive here would disable Worker
                // paths on transient errors.
                workerPathsReliable: true,
              };
            }
          });
        return caps;
      })
      .catch((err) => {
        console.warn('[ImageCompression] capability detection failed:', err);
        // Do not keep a rejected detection cached — a later instance may retry.
        sharedDetectCapabilities = null;
        // Return minimal low-tier capabilities
        const fallback: DeviceCapabilities = {
          hasWebCodecs: false,
          hasImageDecoder: false,
          hasVideoEncoder: false,
          hasOffscreenCanvas: false,
          hasWorker: false,
          hasCreateImageBitmap: false,
          hasCanvas2D: typeof HTMLCanvasElement !== 'undefined',
          supportsHEIC: false,
          hardwareConcurrency: 2,
          deviceMemory: 0,
          saveData: false,
          effectiveType: '4g',
          tier: 'low',
        };
        this.capabilities = fallback;
        return fallback;
      });
    return this.capabilitiesPromise;
  }

  /**
   * Resolve the requested output format to one the browser can actually
   * encode. Falls back down the ladder: avif → webp → jpeg.
   *
   * AVIF encode is not universal (Safari can decode AVIF but not encode it
   * via canvas yet; older Chrome/Edge also lack it). Without this step,
   * `canvas.toBlob('image/avif')` silently falls back to PNG — which is
   * LOSSLESS, so a 4MB photo becomes a 20MB PNG and the user thinks the
   * library is broken. Probes once per format per instance (cached).
   *
   * @param requested The format the caller asked for
   * @returns A format the browser can encode (never 'image/avif' if unsupported)
   */
  async resolveOutputFormat(requested: string): Promise<OutputFormat> {
    const supported = await formatIsSupported(requested);
    return supported ? (requested as OutputFormat) : await this.fallbackFormat(requested);
  }

  /** Pick the best encodable fallback for an unsupported requested format. */
  private async fallbackFormat(requested: string): Promise<OutputFormat> {
    const ladder: string[] = ['image/webp', 'image/jpeg'];
    for (const candidate of ladder) {
      if (candidate === requested) continue;
      if (await formatIsSupported(candidate)) return candidate as OutputFormat;
    }
    return 'image/jpeg';
  }

  /**
   * v2.0.0: lazily build the Worker pool for the detected tier. One pool per
   * instance; slots are spawned on demand up to the tier cap and shrink when
   * idle, so a single `compress()` still starts at exactly one Worker.
   */
  private getPool(caps: DeviceCapabilities): WorkerPool<PooledWorker> {
    if (!this.pool) {
      const poolConfig = resolvePoolConfig(caps.tier, caps.hardwareConcurrency, {
        maxWorkers: this.config.maxWorkers,
        idleTimeoutMs: this.config.workerIdleTimeoutMs,
      });
      this.pool = new WorkerPool<PooledWorker>(() => this.createPooledWorker(), poolConfig);
    }
    return this.pool;
  }

  /** Spawn one Worker + RPC proxy for the pool. Throws WORKER_INIT_FAILED. */
  private createPooledWorker(): PooledWorker {
    if (typeof Worker === 'undefined') {
      throw new CompressionError('WORKER_INIT_FAILED', 'Web Workers are not available');
    }
    const raw = resolveWorker();
    if (!raw) {
      throw new CompressionError('WORKER_INIT_FAILED', 'Worker script URL could not be resolved');
    }
    const proxy = rpcWrap<ImageWorkerApi>(raw) as ImageWorkerApi & RpcDisposable;
    const client: PooledWorker = {
      proxy,
      raw,
      hydrated: new Set<string>(),
      terminate: (reason?: Error): void => {
        try {
          proxy.__dispose?.(
            reason ?? new CompressionError('ABORTED', 'Worker terminated by ImageCompression'),
          );
        } catch {
          // ignore — the worker may already be gone
        }
        try {
          raw.terminate();
        } catch {
          // ignore
        }
      },
    };
    // A 404/parse error fires asynchronously after `new Worker()` succeeds.
    // Settle pending RPCs as WORKER_INIT_FAILED so the pool evicts the slot
    // and the cascade can continue on `canvas-main`.
    raw.addEventListener('error', () => {
      console.warn(
        '[ImageCompression] worker failed to load or crashed — evicting slot (cascade continues on the main thread)',
      );
      proxy.__dispose?.(new CompressionError('WORKER_INIT_FAILED', 'Worker failed to load or crashed'));
    });
    raw.addEventListener('messageerror', () => {
      proxy.__dispose?.(
        new CompressionError('WORKER_INIT_FAILED', 'Worker message could not be deserialized'),
      );
    });
    return client;
  }

  /**
   * v2.1.0: hydrate a codec descriptor in a Worker slot before sending work.
   * Tracks per-worker incarnation so idle teardown + respawn re-registers.
   * If cloning the pre-compiled Module throws DataCloneError, retries with
   * `wasmUrl` only (Worker compiles/fetches the fallback itself).
   */
  private async hydrateCodec(
    client: PooledWorker,
    descriptor: WorkerCodecDescriptor,
  ): Promise<WorkerCodecDescriptor> {
    const id = descriptor.id || descriptor.glueUrl;
    if (!client.hydrated.has(id)) {
      let registered = descriptor;
      try {
        await client.proxy.registerCodec(registered);
      } catch (err) {
        if (!isDataCloneError(err)) throw err;
        const fallback = withoutWasmModule(descriptor);
        // Legacy signature glue must be initialized; without wasmUrl a Worker
        // cannot fall back. Auto-init glue (no signature) can run without it.
        if (!fallback.wasmUrl && (fallback.signature || fallback.entry)) {
          throw new Error(`Codec ${id} has no wasmUrl fallback after DataCloneError`);
        }
        await client.proxy.registerCodec(fallback);
        registered = fallback;
      }
      client.hydrated.add(id);
      return withoutWasmModule(registered);
    }
    return withoutWasmModule(descriptor);
  }

  /**
   * Query the Web Worker for its own runtime capabilities AND a roundtrip
   * probe. Returns null if the worker can't be created or probed.
   *
   * Two probes run together (each in parallel, bounded by a 1s timeout):
   * 1. `getWorkerCapabilities()` — fast static checks (OffscreenCanvas,
   *    WebCodecs, createImageBitmap). Used to detect false positives where
   *    main-thread has the API but Worker context doesn't (Safari iOS).
   * 2. `probeWorkerPath()` — actual decode→draw→encode roundtrip. Catches
   *    environment-specific bugs that simple feature detection misses
   *    (Chrome "image source is detached", Firefox broken transferToImageBitmap,
   *    etc.). Used to auto-skip Worker paths in broken environments.
   */
  private probeWorkerCapabilities(): Promise<WorkerCapabilityProbeResult | null> {
    if (!sharedWorkerCapabilitiesProbe) {
      const pending = this.runWorkerCapabilityProbe();
      sharedWorkerCapabilitiesProbe = pending;
      // Never cache a null (timeout/failure) — let a later instance retry.
      pending
        .then((result) => {
          if (result === null && sharedWorkerCapabilitiesProbe === pending) {
            sharedWorkerCapabilitiesProbe = null;
          }
        })
        .catch(() => {
          if (sharedWorkerCapabilitiesProbe === pending) sharedWorkerCapabilitiesProbe = null;
        });
    }
    return sharedWorkerCapabilitiesProbe;
  }

  private async runWorkerCapabilityProbe(): Promise<WorkerCapabilityProbeResult | null> {
    try {
      // Race the probe against a 1s timeout. If the worker probe hangs
      // (Comlink mis-config, broken worker URL, etc.) we just return null
      // and the caller stays on main-thread caps. Since this is fire-and-forget
      // background, a longer timeout would just block the next call.
      const caps = this.capabilities;
      if (!caps) return null;
      const pool = this.getPool(caps);
      const probePromise = pool.execute(async (client) => {
        // Run both probes in parallel — they're independent.
        const [workerCaps, roundtripOk] = await Promise.all([
          client.proxy.getWorkerCapabilities(),
          client.proxy.probeWorkerPath().catch(() => false),
        ]);
        return { ...workerCaps, roundtripOk };
      });
      const timeoutPromise = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), 1000),
      );
      return (await Promise.race([probePromise, timeoutPromise])) ?? null;
    } catch (err) {
      console.warn('[ImageCompression] worker capability probe failed:', err);
      return null;
    }
  }

  /**
   * Main entry: compress an image with progressive enhancement.
   * Returns a CompressionResult regardless of which path was used.
   * Never throws — falls back to server-fallback (returns original).
   *
   * Pass `options.onProgress` to receive stage-based progress updates:
   *   - 'detecting' (5%) — checking device capabilities
   *   - 'loading-worker' (10%) — initializing Worker
   *   - 'decoding' (20-30%) — decoding source image
   *   - 'resizing' (50-70%) — resizing to maxWidthOrHeight
   *   - 'encoding' (95%) — encoding to target format
   *   - 'done' (100%) — completed
   *   - 'fallback' — cascading to next path
   */
  async compress(
    file: File | Blob,
    options: CompressionOptions = {},
  ): Promise<CompressionResult> {
    return ImageCompression.applyTargetSizeVerdict(
      await this.compressInternal(file, options),
      options,
    );
  }

  /**
   * v1.4.0: attach `targetMet` to the FINAL result of any cascade path.
   *
   * The verdict is derived from the returned byte size — never from the ladder's
   * internal promise — because a later main-thread stage (transform re-encode,
   * server fallback) can change the output size after the ladder ran. Enables
   * `if (!result.targetMet) showWarning()` without parsing console output.
   *
   * No-op when `maxSizeMB` was not requested, so existing results are unchanged.
   */
  private static applyTargetSizeVerdict(
    result: CompressionResult,
    options: CompressionOptions,
  ): CompressionResult {
    const maxMB = options.maxSizeMB;
    if (maxMB === undefined || maxMB <= 0) return result;
    return { ...result, targetMet: result.compressedSize <= maxMB * 1024 * 1024 };
  }

  /** Internal cascade body of the public `compress()` (see the doc block above). */
  private async compressInternal(
    file: File | Blob,
    options: CompressionOptions = {},
  ): Promise<CompressionResult> {
    // v2.1.0: constructor-level codecs/accelerator defaults + outputType alias.
    const mergedOptions: CompressionOptions = { ...options };
    if (mergedOptions.codecs === undefined && this.config.codecs) {
      mergedOptions.codecs = this.config.codecs;
    }
    if (mergedOptions.accelerator === undefined && this.config.accelerator) {
      mergedOptions.accelerator = this.config.accelerator;
    }
    if (mergedOptions.format === undefined && mergedOptions.outputType !== undefined) {
      mergedOptions.format = mergedOptions.outputType;
    }
    options = mergedOptions;
    const start = performance.now();
    const onProgress = options.onProgress;

    /**
     * Emit a progress event. Wraps the user's onProgress callback.
     * We pre-compute `totalPaths` once the cascade plan is known and
     * inject it into every event so UIs can display "[N/M]" prefixes.
     */
    let totalPaths: number | undefined;
    const emit = (p: CompressionProgress) => {
      if (totalPaths !== undefined && p.totalPaths === undefined) {
        p.totalPaths = totalPaths;
      }
      onProgress?.(p);
    };

    // v1.6.0: reject an invalid CSS background color before any work is done
    // (throws CompressionError('INVALID_OPTIONS')).
    if (options.backgroundColor !== undefined) {
      validateBackgroundColor(options.backgroundColor);
    }

    // v1.6.0: read the 64 KB header at most once and share it between the
    // maxPixels decompression-bomb guard and the animated-image pre-flight.
    const wantsPixelGuard = options.maxPixels !== undefined && options.maxPixels > 0;
    const wantsAnimatedCheck =
      options.animatedHandling === 'passthrough' || options.animatedHandling === 'error';
    let headBytes: Uint8Array | undefined;
    if (wantsPixelGuard || wantsAnimatedCheck) {
      headBytes = await ImageCompression.readFileHead(file);
    }

    // v1.5.0: decompression-bomb guard — cheapest check first, before capability
    // probing, decode or worker spawn. Throws rather than falling back: quietly
    // forwarding an over-budget image to the server would defeat the caller's
    // budget. Header-only, so an allowed image pays one 64 KB read.
    if (wantsPixelGuard) {
      ImageCompression.assertWithinPixelBudget(headBytes, options.maxPixels as number);
    }

    // Stage 1: Detect capabilities
    emit({ stage: 'detecting', percent: 5, message: 'Checking device capabilities...' });
    const caps = await this.getCapabilities();
    this.checkAborted(options.signal);

    const originalSize = file.size;
    // v1.6.0: the color space this (main-thread) realm can actually use.
    const actualColorSpace = resolveColorSpace(options.colorSpace);

    // v1.6.0: animated-image pre-flight — only when the caller asked for
    // 'passthrough' or 'error' (the default 'first-frame' pays zero cost and
    // never touches the file).
    if (wantsAnimatedCheck) {
      let animated = false;
      try {
        animated = headBytes !== undefined
          ? await isAnimatedImage(file, headBytes)
          : await isAnimatedImage(file);
      } catch {
        animated = false;
      }
      if (animated) {
        if (options.animatedHandling === 'error') {
          throw new CompressionError('ANIMATED_IMAGE', 'Animated images are not supported');
        }
        const dims = headBytes ? readImageDimensions(headBytes) : null;
        emit({
          stage: 'fallback',
          percent: 100,
          path: 'passthrough',
          message: 'Animated image passed through as-is (animatedHandling: "passthrough")',
        });
        return ImageCompression.buildResult(
          file as Blob,
          originalSize,
          'passthrough',
          caps.tier,
          performance.now() - start,
          dims?.width ?? 0,
          dims?.height ?? 0,
          file.type || 'application/octet-stream',
          file,
          true,
        );
      }
    }
    /**
     * v1.6.3: a HEIC decoded on the main thread natively is kept as an
     * ImageBitmap (no intermediate JPEG 0.95 encode). It is handed to whichever
     * path runs next: the Worker via a zero-copy transfer through rpc.ts, or
     * `executeCanvasMainPath` directly. `heicDecodedViaBlob` is the heic2any
     * WASM fallback, which already yields a JPEG Blob (`file` is replaced).
     */
    let preDecodedBitmap: ImageBitmap | null = null;
    let heicDecodedViaBlob = false;
    let decodedByCodec = false;
    const decodeHeicOnMain = async (): Promise<boolean> => {
      const decoded = await tryDecodeHEICInternal(file, { colorSpace: actualColorSpace });
      if (!decoded) return false;
      if (decoded.kind === 'bitmap') {
        preDecodedBitmap?.close();
        preDecodedBitmap = decoded.bitmap;
      } else {
        file = decoded.blob;
        heicDecodedViaBlob = true;
      }
      return true;
    };

    // Smart pass-through: skip compression if file is already small + correct format.
    // Saves CPU/RAM and preserves EXIF (no decode/re-encode).
    const requestedFormat = options.format ?? 'image/jpeg';
    // v2.1.0: a custom encoder for the requested format takes priority over
    // native `canEncodeFormat` probing/fallback.
    const registeredEncoder = findEncoderCodec(options.codecs, requestedFormat);
    const targetFormat = registeredEncoder
      ? requestedFormat
      : await this.resolveOutputFormat(requestedFormat);
    // Propagate the resolved format (e.g. AVIF → WebP fallback on browsers
    // that can't encode AVIF) so every downstream path encodes the SAME
    // format the pass-through check compared against.
    if (targetFormat !== requestedFormat) {
      // v1.0.1: surface format fallback to the caller instead of silently
      // returning a different format. The UI can show this message.
      emit({
        stage: 'detecting',
        percent: 8,
        message: `⚠️ ${requestedFormat} encode not supported in this browser — using ${targetFormat} instead`,
      });
      options = { ...options, format: targetFormat };
    }
    // v1.1.0: qualityBoost — when output is WebP (or AVIF, also ~30% better
    // than JPEG) and the caller opted in, raise quality so the output stays
    // about the same size as JPEG-at-original-quality but visibly sharper.
    // WebP ~30% smaller at equal quality → boost quality by ~the same margin
    // (0.85 → 0.95) keeps byte size roughly constant while improving clarity.
    // CAVEAT (measured in bench/results): the "same size" assumption holds
    // for photo-like content; on low-detail content (WebP advantage < 10%)
    // the boosted output can grow 1.5-2× vs plain WebP. Callers with hard
    // size budgets should prefer maxSizeMB.
    if (options.qualityBoost && targetFormat !== 'image/jpeg' && targetFormat !== 'image/png') {
      const baseQ = options.quality ?? 0.85;
      const boosted = Math.min(1, baseQ + 0.1);
      options = { ...options, quality: boosted };
    }
    if (
      options.passThroughUnderBytes !== undefined &&
      originalSize <= options.passThroughUnderBytes &&
      // Match target format. Note: 'image/jpg' alias is treated as 'image/jpeg'.
      (file.type === targetFormat ||
        (targetFormat === 'image/jpeg' && file.type === 'image/jpg'))
    ) {
      emit({
        stage: 'fallback',
        percent: 100,
        path: 'passthrough',
        message: `File already ${targetFormat} and ${(originalSize / 1024).toFixed(0)}KB (≤ ${(options.passThroughUnderBytes / 1024).toFixed(0)}KB) — skipping compression`,
      });
      return ImageCompression.buildResult(
        file as Blob,
        originalSize,
        'passthrough',
        caps.tier,
        performance.now() - start,
        0,
        0,
        targetFormat,
        file,
      );
    }

    // Skip if server is forced — bypass all client processing including HEIC decode.
    // Caller wants the file sent to the server as-is.
    if (options.forceServer) {
      emit({ stage: 'fallback', percent: 100, path: 'server-fallback', message: 'Server-side processing' });
      return this.makeServerResult(file, caps.tier, start, originalSize);
    }

    // v2.1.0: registered decoder codec — MIME + magic bytes are checked before
    // native createImageBitmap / HEIC decoders. Worker-capable decoders run in
    // the WorkerPool; main-only decoders run here and the bitmap is transferred
    // zero-copy to whichever path executes next.
    if (options.codecs?.length) {
      const resolved = await resolveDecoderCodec(options.codecs, file);
      if (resolved) {
        const codec: ImageDecoderCodec = resolved.codec;
        emit({
          stage: 'decoding',
          percent: 12,
          message: `Decoding ${resolved.mimeType} with codec ${codec.id}`,
        });
        let decoded: ImageCodecDecodeResult | null = null;
        if (
          codec.workerDescriptor &&
          canRunCodecInWorker(codec) &&
          caps.hasWorker
        ) {
          try {
            const prepared = await prepareWorkerDescriptor(codec.workerDescriptor);
            const raw = new Uint8Array(await file.arrayBuffer());
            const pool = this.getPool(caps);
            const out = await pool.execute(async (client) => {
              const hydrated = await this.hydrateCodec(client, prepared);
              return await client.proxy.runCodec(
                hydrated,
                {bytes: raw, mimeType: resolved.mimeType},
                {},
              );
            });
            decoded = out as ImageCodecDecodeResult;
          } catch (err) {
            console.warn('[ImageCompression] worker decoder codec failed, retrying on main:', err);
          }
        }
        if (!decoded) {
          try {
            decoded = await codec.decode(
              new Uint8Array(await file.arrayBuffer()),
              resolved.mimeType,
            );
          } catch (err) {
            console.warn('[ImageCompression] registered decoder codec failed:', err);
          }
        }
        if (decoded) {
          try {
            preDecodedBitmap = await codecResultToBitmap(decoded);
            decodedByCodec = true;
            emit({stage: 'decoding', percent: 20, message: 'Decoded by registered codec'});
          } catch (err) {
            console.warn('[ImageCompression] decoder codec result could not be converted:', err);
          }
        }
      }
    }

    // HEIC pre-decode: try native ImageDecoder, fall back to heic2any (lazy import)
    // On success, the decoded JPEG replaces the HEIC file for the cascade.
    //
    // v1.3.3: when the cascade will run in a Worker, the Worker owns HEIC
    // decoding — the WASM decoder is the slowest part of the pipeline and used
    // to block the UI thread here. The raw .heic is handed to the Worker, which
    // runs native ImageDecoder → decoder module (`__IC_HEIC2ANY_URL`, forwarded
    // as `__heic2anyUrl`) → bare specifier. If it cannot decode, the cascade
    // catch below falls back to this main-thread path before the next attempt.
    //
    // Devices without a Worker still pre-decode here (unchanged).
    if (!decodedByCodec && this.isHEICFile(file)) {
      const workerOwnsHEIC = ImageCompression.heicDecodedByWorker(caps, {
        ...options,
        originalSize,
      } as CompressionOptions);
      if (workerOwnsHEIC) {
        emit({
          stage: 'decoding',
          percent: 10,
          message: 'HEIC will be decoded in the Worker (off the main thread)',
        });
      } else {
        emit({ stage: 'decoding', percent: 10, message: 'Decoding HEIC (may load WASM decoder)...' });
        const decoded = await decodeHeicOnMain();
        this.checkAborted(options.signal);
        if (decoded) {
          emit({ stage: 'decoding', percent: 20, message: 'HEIC decoded, continuing cascade' });
        } else if (options.forcePath) {
          // Caller asked for a specific path; respect that and fail loudly
          throw new CompressionError(
            'HEIC_UNSUPPORTED',
            'HEIC decode failed (no native ImageDecoder, heic2any failed)',
            { tried: [options.forcePath] },
          );
        } else {
          // Cascade will fall through; emit note and let it try
          emit({ stage: 'fallback', percent: 10, message: 'HEIC decode failed, will use server fallback' });
        }
      }
    }

    // forcePath: skip cascade, try only the specified path
    if (options.forcePath !== undefined) {
      const forcedBitmap = preDecodedBitmap;
      preDecodedBitmap = null;
      try {
        return await this.executeForcedPath(
          options.forcePath,
          file,
          options,
          caps,
          start,
          originalSize,
          emit,
          forcedBitmap,
        );
      } finally {
        // Idempotent; the path consumed (closed or transferred) the bitmap.
        (forcedBitmap as ImageBitmap | null)?.close();
      }
    }

    // Try paths in cascade order
    const tried: CompressionPath[] = [];
    // Inject originalSize into options so selectPaths() can apply the
    // WORKER_SIZE_THRESHOLD_BYTES gate. Not part of the public API.
    const paths = this.selectPaths(caps, {
      ...options,
      originalSize,
    } as CompressionOptions);
    // Once the cascade plan is known, set totalPaths so every subsequent
    // emit() can include it. UIs display this as "[N/M]" prefix.
    totalPaths = paths.length;

    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      tried.push(path);
      const attempt = i + 1;
      try {
        emit({ stage: 'decoding', percent: 20, path, attempt, message: `Trying ${path} (attempt ${attempt})` });
        // v1.6.3: hand ownership of any pre-decoded HEIC bitmap to this attempt
        // (worker transfer detaches it / canvas-main closes it). Cleared here so
        // a failed attempt can never reuse a detached bitmap on the next path.
        const attemptBitmap = preDecodedBitmap;
        preDecodedBitmap = null;
        const result = await this.executePath(path, file, options, caps, attemptBitmap);
        this.checkAborted(options.signal);
        if (result) {
          // Stage 1 done. v0.10.9: chain compress-then-transform for
          // manual rotate/mirror/width/height on the main thread.
          const baseResult = ImageCompression.buildResult(
            result.blob,
            originalSize,
            path,
            caps.tier,
            performance.now() - start,
            result.width,
            result.height,
            result.mimeType,
            file,
            false,
            // v1.4.0: carry the in-worker target-size metadata onto the result.
            metaWith({
              targetMet: result.targetMet,
              outputQuality: result.outputQuality,
              outputScale: result.outputScale,
            }),
            // v1.6.0: actual color space reported by the path (undefined for
            // passthrough/server-fallback).
            result.colorSpace,
          );
          const finalResult = await ImageCompression.applyTransformsIfRequested(
            baseResult,
            // v1.2.0: if a Worker path already applied the manual transforms,
            // tell the main-thread stage to no-op (prevents double-apply).
            ImageCompression.transformsHandledByWorker(path, options)
              ? { ...options, __transformsApplied: true }
              : options,
          );
          this.checkAborted(options.signal);
          // v0.10.27: target-size mode — re-encode until ≤ maxSizeMB
          // v1.3.0: if a Worker path already reached the target in-worker, tell
          // the main-thread ladder to no-op (prevents double re-encode).
          const sizedResult = await ImageCompression.reachTargetSize(
            finalResult,
            ImageCompression.targetSizeHandledByWorker(path, options)
              ? { ...options, __targetSizeApplied: true }
              : options,
          );
          this.checkAborted(options.signal);
          emit({ stage: 'done', percent: 100, path: sizedResult.path, attempt, message: 'Compression complete' });
          return sizedResult;
        }
      } catch (err) {
        const errMsg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        console.warn(`[ImageCompression] path ${path} failed:`, err);
        if (i < paths.length - 1) {
          // The next path needs a fresh decodable bitmap. Worker paths may have
          // transferred/closed the previous bitmap; re-decode when needed.
          if (decodedByCodec && options.codecs?.length) {
            try {
              const resolved = await resolveDecoderCodec(options.codecs, file);
              if (resolved) {
                const decoded = await resolved.codec.decode(
                  new Uint8Array(await file.arrayBuffer()),
                  resolved.mimeType,
                );
                preDecodedBitmap = await codecResultToBitmap(decoded);
              }
            } catch {
              // Fall through — native/HEIC decode below may still recover.
            }
          }
          if (!preDecodedBitmap && this.isHEICFile(file) && !heicDecodedViaBlob) {
            const decoded = await decodeHeicOnMain();
            if (decoded) {
              emit({
                stage: 'decoding',
                percent: 20,
                message: 'HEIC decoded on the main thread (Worker could not decode it)',
              });
            }
          }
          // Include both the failed path (path) and the next path being tried (attempt+1)
          const nextPath = paths[i + 1];
          emit({
            stage: 'fallback',
            percent: 0,
            path,
            attempt,
            totalPaths: paths.length,
            // Show the actual error message so users can debug without DevTools
            message: `${path} failed (${errMsg}) → trying ${nextPath} (${attempt + 1}/${paths.length})`,
          });
        }
        // Continue to next path
      }
    }

    // All paths failed — return original (server will process)
    (preDecodedBitmap as ImageBitmap | null)?.close();
    preDecodedBitmap = null;
    emit({ stage: 'error', percent: 100, path: 'server-fallback', message: 'All paths failed, using original' });
    return this.makeServerResult(file, caps.tier, start, originalSize, tried);
  }

  /**
   * Batch compression: process multiple files with bounded concurrency.
   *
   * Results are returned in the same order as input. If any file fails, the
   * entire batch rejects with the first error (use `compress()` individually
   * for partial-success scenarios).
   *
   * **Return value is `(CompressionResult | null)[]`:**
   * - With `continueOnError: false` (default): the batch rejects on the first
   *   failure, so a resolved array contains NO nulls (every element is a result).
   * - With `continueOnError: true`: failed files appear as `null` in the array
   *   (same position as the input), and successful files are results. Always
   *   null-check each element when `continueOnError` is enabled.
   *
   * @param files Array of files to compress
   * @param options Shared options (same as `compress()`)
   * @param maxConcurrent Max files processed in parallel (default 2 for mobile).
   *                     Set to 0 or negative to mean Infinity (unlimited).
   *                     Recommended: 2-3 for mobile, 4-8 for desktop.
   *                     **Deprecated (v1.3.3):** pass `options.maxConcurrency`
   *                     instead. The positional argument still works.
   */
  async compressAll(
    files: (File | Blob)[],
    options: CompressionOptions = {},
    maxConcurrent?: number,
  ): Promise<(CompressionResult | null)[]> {
    if (files.length === 0) return [];
    // v1.3.3: `options.maxConcurrency` is the supported way to set this — the
    // third positional argument forced callers to pass an empty options object
    // just to reach it. The old form keeps working, so this is not a break.
    // v2.0.1 fix: share `resolveConcurrency` with `compressAllSettled()` — a
    // NaN previously failed every loop condition and left the Promise hanging.
    const concurrency = resolveConcurrency(options.maxConcurrency ?? maxConcurrent, files.length);

    return new Promise<(CompressionResult | null)[]>((resolve, reject) => {
      const results: (CompressionResult | null)[] = new Array(files.length).fill(null);
      const errors: (CompressionError | null)[] = new Array(files.length).fill(null);
      let nextIndex = 0;
      let activeCount = 0;
      let completedCount = 0;
      let errored: Error | null = null;
      const continueOnError = options.continueOnError === true;

      const launchNext = (): void => {
        if (errored) return;
        while (
          nextIndex < files.length &&
          (concurrency <= 0 || activeCount < concurrency)
        ) {
          const fileIndex = nextIndex++;
          activeCount++;
          const file = files[fileIndex];

          const wrappedOnProgress = options.onProgress
            ? (e: CompressionProgress) => {
                (options.onProgress as (e: CompressionProgress, idx: number) => void)(e, fileIndex);
              }
            : undefined;

          this.compress(file, { ...options, onProgress: wrappedOnProgress })
            .then((result) => {
              if (errored && !continueOnError) return;
              results[fileIndex] = result;
            })
            .catch((err) => {
              if (errored && !continueOnError) return;
              const wrapped =
                err instanceof CompressionError
                  ? err
                  : new CompressionError(
                      'UNKNOWN' satisfies CompressionErrorCode,
                      err instanceof Error ? err.message : String(err),
                    );
              errors[fileIndex] = wrapped;
              if (!continueOnError) {
                errored = wrapped;
              }
            })
            .finally(() => {
              activeCount--;
              completedCount++;
              if (errored && !continueOnError) {
                reject(errored);
              } else if (completedCount === files.length) {
                if (errored) {
                  // Reject with the first error
                  reject(errored);
                } else {
                  // Resolve with results. With continueOnError=false the batch
                  // already rejected on the first failure, so `errored` is null
                  // here and the array is (by construction) all results. With
                  // continueOnError=true, failed files are null in-place — the
                  // (CompressionResult | null)[] return type reflects that.
                  resolve(results);
                }
              } else {
                launchNext();
              }
            });
        }
      };

      launchNext();
    });
  }

  /**
   * v1.6.0: per-file batch outcome — never rejects for an individual file's
   * failure. Same concurrency semantics as `compressAll()` (default 2;
   * `maxConcurrency: 0` or negative = unlimited), but every entry is a
   * discriminated `BatchItemResult` carrying either the result or the
   * `CompressionError` for that file, in input order.
   *
   * `ok: true` only means `compress()` did not throw — inspect
   * `result.path === 'server-fallback'` (also surfaced as `degraded: true`)
   * to detect files the cascade could not compress.
   *
   * `options.onProgress` receives `(progress, index)` for each file.
   */
  async compressAllSettled(
    files: readonly (File | Blob)[],
    options: CompressionOptions = {},
  ): Promise<BatchItemResult[]> {
    const concurrency = resolveConcurrency(options.maxConcurrency, files.length);
    const results = new Array<BatchItemResult>(files.length);
    let nextIndex = 0;

    const worker = async () => {
      while (nextIndex < files.length) {
        const i = nextIndex++;
        const input = files[i];
        const itemOptions: CompressionOptions = options.onProgress
          ? { ...options, onProgress: (p) => options.onProgress?.(p, i) }
          : options;

        try {
          const result = await this.compress(input, itemOptions);
          results[i] = {
            ok: true,
            index: i,
            input,
            result,
            degraded: result.path === 'server-fallback',
          };
        } catch (err) {
          results[i] = {
            ok: false,
            index: i,
            input,
            error: toCompressionError(err),
          };
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, worker));
    return results;
  }

  /**
   * Decide which paths to try and in what order.
   * Returns an ordered array of CompressionPath.
   *
   * **v0.10.0 change (Worker-first default)**: Paths are ordered with Worker
   * first, falling back to main thread. This matches the behavior of the
   * v0.5.7 Angular wrapper.
   *
   /**
    * Decide which paths to try and in what order.
    * Returns an ordered array of CompressionPath.
    *
    * v0.10.4: Reverted path-selection logic to match v0.5.7. The v0.10.0
    * gating on `*InWorker` flags was too strict — when the background
    * probe returned null (timeout) or reported `false` for any flag, the
    * cascade skipped Worker paths entirely, falling through to `canvas-main`
    * even when the Worker would have worked. This broke the v0.5.7
    * UX of "webcodecs-worker attempt #1" on Safari iOS, mobile Chrome, and
    * slow-probe environments.
    *
    * The fix: trust main-thread capabilities for path selection. The
    * cascade's try/catch fallback handles actual runtime failures
    * gracefully (e.g., if OffscreenCanvas doesn't work in Worker context
    * at runtime, we fall back to canvas-main without losing the user).
    *
    * The 100KB size threshold is kept as a perf optimization (Worker
    * spawn overhead > savings for tiny files). The background probe
    * is kept for `workerPathsReliable` flag (currently unused but available
    * for future tuning).
    */
   protected selectPaths(
       caps: DeviceCapabilities,
       options: CompressionOptions,
     ): CompressionPath[] {
       const paths: CompressionPath[] = [];

       // v1.2.0: manual transforms (rotate/mirror/exact width or height) now run
       // INSIDE the Worker via encodeOffscreenWithTransforms — a single-draw
       // pipeline (draw once on the final canvas under a ctx transform, then
       // convertToBlob). No transferToImageBitmap chain, so it's Chrome-149-safe
       // AND keeps transforms off the main thread (fixes the old UI-jank where
       // >100KB transform requests fell through to canvas-main).
       // executeWorkerPath tags __transformsApplied so the main-thread
       // applyTransformsIfRequested stage becomes a no-op (no double-apply).

       // Size threshold: skip Worker for small files (overhead > savings).
       // Use the originalSize from options if available (set by compress() before
       // calling selectPaths), otherwise assume non-small (don't gate on unknown).
       const fileSize = (options as { originalSize?: number }).originalSize ?? Infinity;
       const smallFile = fileSize < ImageCompression.WORKER_SIZE_THRESHOLD_BYTES;

       // 'webcodecs-worker' = use ImageDecoder (for HEIC) inside Worker context.
       // v0.10.4: Use MAIN-THREAD caps (v0.5.7 behavior). The cascade's try/catch
       // handles actual Worker runtime failures — no need to gate on probe results.
       if (!smallFile && caps.hasWebCodecs && caps.hasOffscreenCanvas && caps.hasWorker) {
         paths.push('webcodecs-worker');
       }
       // 'offscreen-worker' = Canvas2D + createImageBitmap in Worker context.
       if (!smallFile && caps.hasOffscreenCanvas && caps.hasWorker) {
         paths.push('offscreen-worker');
       }
       if (caps.hasCanvas2D) {
         paths.push('canvas-main');
       }

       // v2.1.0: registered encoder has priority over the native cascade.
       const registered = findEncoderCodec(options.codecs, options.format ?? 'image/jpeg');
       if (registered) {
         if (
           canRunCodecInWorker(registered) &&
           !smallFile &&
           caps.hasOffscreenCanvas &&
           caps.hasWorker
         ) {
           return caps.hasCanvas2D
             ? ['codec-worker', 'codec-main']
             : ['codec-worker'];
         }
         if (caps.hasCanvas2D) return ['codec-main'];
       }

       return paths;
       }

  /**
   * Execute a specific compression path. Returns null on failure.
   */
  private async executePath(
    path: CompressionPath,
    file: File | Blob,
    options: CompressionOptions,
    caps: DeviceCapabilities,
    preDecodedBitmap?: ImageBitmap | null,
  ): Promise<PathOutput | null> {
    // Tag the options with the actual path so the worker can include it
    // in its progress events. Cleaner than passing a separate parameter.
    const optionsWithPath: CompressionOptions = { ...options, __path: path };
    switch (path) {
      case 'webcodecs-worker':
      case 'offscreen-worker':
      case 'codec-worker':
        return this.executeWorkerPath(file, optionsWithPath, path, caps, preDecodedBitmap ?? undefined);

      case 'canvas-main':
      case 'codec-main':
        return this.executeCanvasMainPath(file, options, caps, preDecodedBitmap ?? null);

      case 'server-fallback':
        return null; // handled by caller

      default:
        return null;
    }
  }

  /**
   * Path 1 & 2: Compress via Web Worker.
   */
  private async executeWorkerPath(
    file: File | Blob,
    options: CompressionOptions,
    path: CompressionPath,
    caps: DeviceCapabilities,
    preDecodedBitmap?: ImageBitmap,
  ): Promise<PathOutput | null> {
    // v0.11.0: rpcWrap() serializes function args to CallbackRefs automatically,
    // so onProgress is passed as a plain top-level function arg (it travels
    // as { __callbackId } over postMessage; the worker resolves it back).
    // v1.1.1 FIX: also strip `signal` — an AbortSignal is NOT structured-cloneable,
    // so posting it to the worker threw DataCloneError and the worker paths
    // silently fell back to canvas-main whenever the caller passed a signal
    // (caught live on compress.gkz.info demo, 2026-08-12). Cancellation is a
    // main-thread concern: checkAborted(options.signal) fires at stage
    // boundaries on the main thread; the worker itself can't be aborted mid-RPC.
    // v2.1.0: strip non-cloneable codec objects (functions) and the WebGPU
    // accelerator before posting options; forward the prepared encoder
    // descriptor separately when the registered codec runs in the WorkerPool.
    const { onProgress, signal, codecs, accelerator: _accelerator, ...optionsOnly } = options;
    let preparedEncoder: WorkerCodecDescriptor | undefined;
    const encoderCodec = findEncoderCodec(codecs, options.format ?? 'image/jpeg');
    if (encoderCodec && canRunCodecInWorker(encoderCodec) && encoderCodec.workerDescriptor) {
      preparedEncoder = await prepareWorkerDescriptor(encoderCodec.workerDescriptor);
    }
    // v1.3.3: forward the HEIC decoder URL (if the page set one) so the Worker
    // can decode HEIC off the main thread — its global scope can't see window.
    const heic2anyUrl = (globalThis as { __IC_HEIC2ANY_URL?: string }).__IC_HEIC2ANY_URL;
    // Always tag the actual path onto the worker options. executePath()
    // normally injects __path, but tagging here makes it robust to direct
    // calls and guarantees the worker reports the right path (offscreen-worker
    // was previously mislabeled 'webcodecs-worker' in progress events).
    const workerOptions: CompressionOptions = {
      ...optionsOnly,
      __path: path,
      // v1.3.3: a Worker cannot read the page's window.__IC_HEIC2ANY_URL (its own
      // global scope), so forward it explicitly — the Worker needs it to decode
      // HEIC when the browser has no native ImageDecoder.
      ...(heic2anyUrl ? { __heic2anyUrl: heic2anyUrl } : {}),
    };
    // Stage 2: acquire a pooled Worker (lazy-spawn up to the tier cap).
    const pool = this.getPool(caps);
    if (pool.activeCount === 0) {
      onProgress?.({ stage: 'loading-worker', percent: 10, path, message: `Loading worker (${path})...` });
    }
    let transferred = false;
    try {
      // v1.6.3: a pre-decoded HEIC bitmap travels as the 4th argument; rpc.ts
      // puts it in the postMessage transfer list (zero-copy, detaches here).
      // v2.0.0: each task runs on its own busy slot — durationMs reflects the
      // actual encode, not queue wait. Queued tasks honour options.signal.
      const outcome = await pool.execute(async (client) => {
        const opts = preparedEncoder
          ? {...workerOptions, __encoder: await this.hydrateCodec(client, preparedEncoder)}
          : workerOptions;
        transferred = preDecodedBitmap !== undefined;
        const r = preDecodedBitmap
          ? await client.proxy.compress(file, opts, onProgress, preDecodedBitmap)
          : await client.proxy.compress(file, opts, onProgress);
        return r;
      }, signal);
      const { blob, width, height, mimeType, targetMet, outputQuality, outputScale, colorSpace } =
        outcome;
      return {
        blob,
        compressedSize: blob.size,
        width,
        height,
        mimeType,
        // v1.6.0: color space the Worker actually encoded in (its own probe).
        colorSpace,
        // v1.4.0: the in-worker ladder reports which quality/scale it used and
        // whether the budget was met — carried up so the result can expose it.
        ...metaWith({ targetMet, outputQuality, outputScale }),
      };
    } catch (err) {
      // Ownership of an un-transferred pre-decoded bitmap stays with this call.
      if (preDecodedBitmap && !transferred) {
        try {
          preDecodedBitmap.close();
        } catch {
          // already detached/closed
        }
      }
      throw err;
    }
  }

  /**
   * Path 3: Compress on main thread using Canvas2D.
   * May block UI briefly. Last resort before server fallback.
   */
  private async executeCanvasMainPath(
    file: File | Blob,
    options: CompressionOptions,
    caps: DeviceCapabilities,
    preDecodedBitmap?: ImageBitmap | null,
  ): Promise<PathOutput | null> {
    const {
      // v2.0.0: no implicit max dimension — omitted keeps original dimensions.
      maxWidthOrHeight,
      quality = 0.85,
      format = 'image/jpeg',
      width,
      height,
      keepAspectRatio,
      rotate,
      mirror,
    } = options;
    const onProgress = options.onProgress;
    // v1.6.0: resolve the color space in the main-thread realm; decode with
    // colorSpaceConversion: 'none' only when display-p3 is really available.
    const colorSpace = resolveColorSpace(options.colorSpace);
    const backgroundColor = options.backgroundColor;

    // v1.6.3: a HEIC already decoded on the main thread (native ImageDecoder)
    // is handed in as an ImageBitmap — skip the decode step entirely (it was
    // already oriented by the decoder; EXIF auto-rotation is skipped below).
    const decodedByHeicPath = preDecodedBitmap !== undefined && preDecodedBitmap !== null;

    // Try createImageBitmap first (HW decode)
    let bitmap: ImageBitmap | null = preDecodedBitmap ?? null;
    if (!bitmap && caps.hasCreateImageBitmap) {
      try {
        bitmap = await decodeImageBitmap(file, colorSpace);
      } catch {
        bitmap = null;
      }
    }

    // Fallback: img element → createImageBitmap
    if (!bitmap) {
      const url = URL.createObjectURL(file);
      let img: HTMLImageElement | null = null;
      try {
        img = await this.loadImage(url);
        bitmap = await createImageBitmap(img);
      } finally {
        // Release the img's data promptly so GC can collect it
        // (HTMLImageElement holds a reference to the URL's data even after
        // URL.revokeObjectURL is called, until src is cleared).
        if (img) img.src = '';
        URL.revokeObjectURL(url);
      }
    }

    if (!bitmap) {
      throw new Error('Failed to decode image for canvas-main path');
    }

    try {
    onProgress?.({ stage: 'decoding', percent: 30, path: 'canvas-main', message: 'Decoding image...' });

    let outWidth = bitmap.width;
    let outHeight = bitmap.height;

    // EXIF auto-rotation (if not overridden by manual rotate). v1.6.3: a HEIC
    // bitmap decoded natively already has irot/imir applied — don't rotate twice.
    if (rotate === undefined && !decodedByHeicPath) {
      const { readExifOrientation, applyExifOrientation } = await import('./worker-helpers');
      const orientation = await readExifOrientation(file);
      if (orientation !== 1) {
        // v0.10.2: applyExifOrientation is sync again (uses transferToImageBitmap)
        const rotated = applyExifOrientation(bitmap, orientation, colorSpace);
        bitmap.close();
        bitmap = rotated.bitmap as unknown as ImageBitmap;
        outWidth = rotated.width;
        outHeight = rotated.height;
        onProgress?.({ stage: 'resizing', percent: 55, path: 'canvas-main', message: 'Auto-rotated via EXIF' });
      }
    }

    // Manual rotation / mirror (v0.10.8: restored applyRotation helper)
    if (rotate !== undefined || mirror !== undefined) {
      const rotated = applyRotation(
        bitmap as unknown as ImageBitmap,
        (rotate as 0 | 90 | 180 | 270 | undefined) ?? 0,
        mirror,
        colorSpace,
      );
      bitmap.close();
      bitmap = rotated.bitmap as unknown as ImageBitmap;
      outWidth = rotated.width;
      outHeight = rotated.height;
      onProgress?.({ stage: 'resizing', percent: 65, path: 'canvas-main', message: 'Rotating...' });
    }

    // Resize (maxWidthOrHeight or exact width/height) — v0.10.8: restored resizeExact helper
    onProgress?.({ stage: 'resizing', percent: 70, path: 'canvas-main', message: 'Resizing...' });
    let targetW = outWidth;
    let targetH = outHeight;
    let needsResize = false;
    if (width !== undefined || height !== undefined) {
      if (width !== undefined && height !== undefined && !keepAspectRatio) {
        targetW = width;
        targetH = height;
      } else if (width !== undefined && height === undefined) {
        targetW = width;
        targetH = Math.round((width * outHeight) / outWidth);
      } else if (height !== undefined && width === undefined) {
        targetH = height;
        targetW = Math.round((height * outWidth) / outHeight);
      } else if (keepAspectRatio) {
        const ratio = outWidth / outHeight;
        if (width! / height! > ratio) {
          targetH = height!;
          targetW = Math.round(height! * ratio);
        } else {
          targetW = width!;
          targetH = Math.round(width! / ratio);
        }
      }
      needsResize = targetW !== outWidth || targetH !== outHeight;
    } else if (
      maxWidthOrHeight !== undefined &&
      maxWidthOrHeight > 0 &&
      (outWidth > maxWidthOrHeight || outHeight > maxWidthOrHeight)
    ) {
      // v1.0.2: maxWidthOrHeight <= 0 means "no resize" — guard prevents
      // targetW=0 → canvas 0x0 → encode failure. Only resize when > 0.
      const ratio = outWidth / outHeight;
      if (outWidth >= outHeight) {
        targetW = Math.min(maxWidthOrHeight, outWidth);
        targetH = Math.round(targetW / ratio);
      } else {
        targetH = Math.min(maxWidthOrHeight, outHeight);
        targetW = Math.round(targetH * ratio);
      }
      needsResize = true;
    }
    if (needsResize) {
      // v1.1.0 fix: clamp computed targets to ≥ 1px. A 0 target (explicit
      // width: 0, or extreme aspect ratio like 24576×3 where the ratio math
      // rounds the short edge to 0) previously produced a 0×0 encode canvas
      // (silent failure) — and with multi-step downscale it would hang
      // forever in the halving loop. 1px is a valid, decodable output.
      targetW = Math.max(1, Math.round(targetW));
      targetH = Math.max(1, Math.round(targetH));
      // v0.10.10: draw directly onto the final encode canvas at the target
      // dimensions, skipping the intermediate `resizeExact()` (which uses
      // `transferToImageBitmap` and triggers Chrome 149's "image source is
      // detached" bug when chained after applyRotation's transfer).
      // We close the source bitmap AFTER the drawImage succeeds, so it stays
      // alive through the encode step.
      // Defer the actual draw to the encode step below — it already
      // does `ctx.drawImage(bitmap, 0, 0)` at line 948. We need to extend
      // that to draw at the target dimensions. Use a flag for the encode
      // step to know.
      needsResize = true; // re-set (was already true, but explicit)
      onProgress?.({ stage: 'resizing', percent: 80, path: 'canvas-main', message: 'Resized' });
    }

    // Encode
    onProgress?.({ stage: 'encoding', percent: 90, path: 'canvas-main', message: 'Encoding...' });
    let encodeSource: CanvasImageSource = bitmap as unknown as CanvasImageSource;
    const sharpen = options.sharpen ?? 0;
    // v1.1.0: optional post-resize sharpening (main thread, canvas-only).
    // Skipped for lossless PNG — no point sharpening lossless pixels.
    if (sharpen > 0 && format !== 'image/png') {
      const { applySharpen } = await import('./worker-helpers');
      const sharpened = applySharpen(encodeSource, sharpen, targetW, targetH, colorSpace);
      encodeSource = sharpened;
    }
    const { canvas: mainCanvas, ctx } = createCanvas2D(targetW, targetH, colorSpace, {
      kind: 'html',
    });
    const canvas = mainCanvas as HTMLCanvasElement;
    if (!ctx) throw new Error('Canvas2D context unavailable');
    // v1.6.0: fill the JPEG background BEFORE the final draw.
    fillBackground(ctx, targetW, targetH, format, backgroundColor);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // v0.10.10: when needsResize is true, draw at target dimensions
    // directly (skips the intermediate resizeExact+transferToImageBitmap
    // step that triggered Chrome 149's detach bug). Otherwise draw 1:1.
    if (needsResize) {
      // v1.1.0: MULTI-STEP downscale (halving steps) preserves more detail
      // than one-shot drawImage on a large source. The intermediate
      // OffscreenCanvas is drawn 1:1 here — no transferToImageBitmap chain,
      // so the Chrome 149 detach rule still holds on main thread.
      const scaled = downscaleInSteps(
        bitmap as unknown as ImageBitmap,
        targetW,
        targetH,
        colorSpace,
      );
      ctx.drawImage(scaled.canvas as unknown as CanvasImageSource, 0, 0);
    } else {
      ctx.drawImage(encodeSource, 0, 0);
    }
    bitmap.close();
    bitmap = null;

    // v2.1.0: registered encoder codec takes priority over canvas.toBlob.
    const registeredEncoder = findEncoderCodec(options.codecs, format);
    let blob: Blob | null = null;
    if (registeredEncoder) {
      try {
        blob = await encodeCanvasWithMainCodec(
          canvas,
          registeredEncoder,
          format,
          quality,
          options.accelerator,
          format === 'image/png' ? 0 : options.sharpen,
        );
      } catch (err) {
        console.warn('[ImageCompression] custom encoder codec failed, falling back to native:', err);
      }
    }
    if (!blob) {
      blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), format, quality);
      });
    }
    if (!blob) throw new Error('toBlob returned null');

    return {
      blob,
      compressedSize: blob.size,
      width: targetW,
      height: targetH,
      mimeType: format,
      colorSpace,
    };
    } finally {
      // v1.6.3: always release the working bitmap (pre-decoded HEIC handed to
      // this path, or a locally decoded one). close() is idempotent; normal
      // completion already cleared `bitmap` to null above.
      bitmap?.close();
    }
  }

  private loadImage(src: string, timeoutMs = 15_000): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      // Guard against browser bugs where neither onload nor onerror fires
      // (e.g. CSP, network glitch, malformed response). Without this,
      // the cascade would hang forever on canvas-main path.
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Image load timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
      };

      img.onload = () => {
        cleanup();
        resolve(img);
      };
      img.onerror = () => {
        cleanup();
        reject(new Error('Image load failed'));
      };
      img.src = src;
    });
  }

  /**
   * v0.10.9: Compress-then-Transform stage.
   *
   * If the caller requested manual transforms (`rotate`, `mirror`, exact
   * `width`/`height`), apply them to the compressed result ON THE MAIN THREAD.
   * The Worker path intentionally does NOT apply these (it would re-introduce
   * the v0.10.6 module-worker bitmap detach race). This helper fills the gap:
   *   1. Decode the compressed blob with `createImageBitmap` (HW-accelerated)
   *   2. Apply combined rotate+mirror+exact-resize in a single OffscreenCanvas draw
   *   3. Re-encode with `canvas.toBlob` (preserves the caller's quality/format)
   *
   * **No-op conditions** (returns input unchanged):
   *   - No transform options set
   *   - Source path is 'passthrough' (no decode happened)
   *   - Source path is 'server-fallback' (caller wants raw file)
   *   - Source blob has 0×0 dimensions (placeholder)
   *
   * **Performance**: Adds 1 extra decode + 1 extra encode round-trip.
   * Since the input is the *compressed* output (already resized by Worker),
   * this is fast even on large original files. The trade-off: we keep
   * Worker's resize+encode speed (Stage 1) AND get correct transforms
   * (Stage 2) — without the worker detach risk of v0.10.6.
   *
   * @param result  Compression result from the cascade or forced-path
   * @param options Caller's options (only `rotate`/`mirror`/`width`/`height` are used)
   * @returns New result with transforms applied, or input unchanged if no-op
   *
   * Exposed (named export) for direct unit testing — see
   * `applyTransformsIfRequested.spec.ts`.
   */
  static async applyTransformsIfRequested(
    result: CompressionResult,
    options: CompressionOptions,
  ): Promise<CompressionResult> {
    const { rotate, mirror, width, height, keepAspectRatio } = options;

    // v1.2.0: the Worker already applied transforms (executeWorkerPath set
    // __transformsApplied when the in-worker path handled rotate/mirror/
    // exact-size). Applying again here would DOUBLE-apply (e.g. rotate 90°
    // twice = 180°). This mirrors the existing canvas-main no-op below.
    if (options.__transformsApplied === true) return result;

    // No-op: caller didn't request any manual transforms
    const hasManualTransform =
      rotate !== undefined || mirror !== undefined || width !== undefined || height !== undefined;
    if (!hasManualTransform) return result;

    // No-op: passthrough/server-fallback never decoded the image
    if (result.path === 'passthrough' || result.path === 'server-fallback') return result;

    // v0.10.10: canvas-main already applies transforms in-place during
    // its pipeline (executeCanvasMainPath calls applyRotation/resizeExact
    // before encoding). Calling applyTransformsIfRequested again on a
    // canvas-main result would double-apply (rotate 90° twice = rotate 180°).
    // Skip Stage 2 entirely for canvas-main results.
    if (result.path === 'canvas-main' || result.path === 'codec-main') return result;

    // No-op: source has no dimensions (shouldn't happen post-cascade, but defensive)
    if (result.width === 0 || result.height === 0) return result;

    const format = result.mimeType || 'image/jpeg';
    const quality = options.quality ?? 0.85;
    // v1.6.0: preserve the result's color space through the re-encode.
    const colorSpace: ColorSpace = result.colorSpace ?? resolveColorSpace(options.colorSpace);

    // Stage 2a: decode the compressed output
    let bitmap: ImageBitmap;
    try {
      bitmap = await decodeImageBitmap(result.file, colorSpace);
    } catch (err) {
      // Decode failed — return original result with a warning.
      // We don't fail the whole compress() because the user did get
      // a valid compressed image; transforms are a "nice to have".
      console.warn('[ImageCompression] applyTransforms: failed to decode output blob', err);
      return result;
    }

    // Stage 2b: combined transforms
    // v0.10.10: draw the source bitmap directly onto the encode canvas with
    // transform math applied, instead of going through
    // `applyTransforms → transferToImageBitmap` (which triggered Chrome
    // 149's "image source is detached" bug on the resulting bitmap).
    // We compute targetW/targetH here, then draw once on the encode canvas.
    let exactW = width;
    let exactH = height;
    if (exactW !== undefined && exactH === undefined) {
      exactH = keepAspectRatio === false
        ? Math.round((exactW * bitmap.height) / bitmap.width)
        : bitmap.height; // keepAspectRatio: explicit width → no exact resize
    } else if (exactH !== undefined && exactW === undefined) {
      exactW = keepAspectRatio === false
        ? Math.round((exactH * bitmap.width) / bitmap.height)
        : bitmap.width;
    } else if (
      (width !== undefined || height !== undefined) &&
      keepAspectRatio !== false &&
      // BOTH set: skip this branch (we want exact resize)
      !(width !== undefined && height !== undefined)
    ) {
      // keepAspectRatio + only one dim: ignore the explicit dim (proportional)
      exactW = undefined;
      exactH = undefined;
    }
    const hasTransform =
      rotate !== undefined ||
      mirror !== undefined ||
      (exactW !== undefined && exactH !== undefined);

    // Compute final dimensions for the encode canvas
    const swap = rotate === 90 || rotate === 270;
    const afterRotateW = swap ? bitmap.height : bitmap.width;
    const afterRotateH = swap ? bitmap.width : bitmap.height;
    const hasExactResize = exactW !== undefined && exactH !== undefined;
    const finalW: number = hasExactResize ? (exactW as number) : afterRotateW;
    const finalH: number = hasExactResize ? (exactH as number) : afterRotateH;

    // Stage 2c: re-encode — draw directly with transform math (no transfer)
    const { canvas: transformCanvas, ctx } = createCanvas2D(finalW, finalH, colorSpace, {
      kind: 'html',
    });
    const canvas = transformCanvas as HTMLCanvasElement;
    if (!ctx) {
      bitmap.close();
      console.warn('[ImageCompression] applyTransforms: Canvas2D context unavailable');
      return result;
    }
    // v1.6.0: keep the JPEG background across the re-encode.
    fillBackground(ctx, finalW, finalH, format, options.backgroundColor);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (hasTransform) {
      // Apply rotate+mirror in a single draw, like applyTransforms does
      ctx.translate(finalW / 2, finalH / 2);
      if (rotate !== undefined && rotate !== 0) {
        ctx.rotate((rotate * Math.PI) / 180);
      }
      if (mirror === 'horizontal') ctx.scale(-1, 1);
      else if (mirror === 'vertical') ctx.scale(1, -1);
      ctx.translate(-bitmap.width / 2, -bitmap.height / 2);
      if (hasExactResize) {
        ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
      } else {
        ctx.drawImage(bitmap, 0, 0);
      }
    } else {
      // No transform — just draw at target dims (handles maxWidthOrHeight case)
      ctx.drawImage(bitmap, 0, 0, finalW, finalH);
    }
    bitmap.close();

    const newBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), format, quality);
    });
    if (!newBlob) {
      console.warn('[ImageCompression] applyTransforms: toBlob returned null');
      return result;
    }

    // Return a new CompressionResult that wraps the transformed blob.
    // We re-use buildResult so filename extension stays consistent.
    const newResult = ImageCompression.buildResult(
      newBlob,
      result.originalSize,
      result.path,
      result.tier,
      result.durationMs,
      finalW,
      finalH,
      format,
      result.file,
      false,
      undefined,
      colorSpace,
    );
    return newResult;
  }

  /**
   * v0.10.27: Target-size mode (`maxSizeMB`).
   *
   * If the compressed result is still larger than the requested target,
   * re-encode iteratively until it fits:
   *   1. **Quality search** — binary-search the highest quality that fits, from
   *      the caller's `quality` (default 0.85) down to 0.2, SAME dimensions.
   *   2. **Dimension ladder** — if no quality at that size fits, step dimensions
   *      down 100% → 90% → … → 50% and re-run the quality search at each size.
   *   3. **v1.4.0 strict mode** (`targetSizeStrict`) — keep going past those
   *      floors: quality down to `minQuality` (default 0.05) and dimensions down
   *      to `minDimension` px (default 64) so the budget is actually met.
   *
   * Returns the largest/highest-quality result that meets the target, else the
   * smallest achievable output. Since v1.4.0 the outcome is also machine-readable
   * on the result: `targetMet`, plus `outputQuality` / `outputScale` (the ladder
   * step that produced the returned bytes).
   *
   * No-op conditions:
   *   - `maxSizeMB` not set (or ≤ 0)
   *   - Result already ≤ target
   *   - `passthrough` / `server-fallback` results (no decode happened —
   *     there's nothing to re-encode)
   *   - 0×0 placeholder dimensions
   *
   * Main-thread only (uses `document.createElement('canvas')` + `toBlob`),
   * matching `applyTransformsIfRequested`'s Stage 2 design. No Worker
   * involvement, no Chrome 149 detach risk (no transferToImageBitmap chain).
   *
   * Exposed as a static for direct unit testing.
   */
  static async reachTargetSize(
    result: CompressionResult,
    options: CompressionOptions,
  ): Promise<CompressionResult> {
    const maxMB = options.maxSizeMB;
    if (maxMB === undefined || maxMB <= 0) return result;

    // v1.3.0: if the Worker already reached the target size in-worker
    // (executeWorkerPath ran the ladder via OffscreenCanvas), skip the
    // main-thread re-run entirely — prevents double work / double encode.
    if (options.__targetSizeApplied === true) return result;

    if (result.path === 'passthrough' || result.path === 'server-fallback') return result;
    const targetBytes = maxMB * 1024 * 1024;
    if (result.compressedSize <= targetBytes) return result;
    if (result.width === 0 || result.height === 0) return result;

    const format = result.mimeType || 'image/jpeg';
    const baseQuality = options.quality ?? 0.85;
    // v2.1.0: reuse the registered encoder for every ladder step.
    const mainEncoder = findEncoderCodec(options.codecs, format);
    // v1.6.0: preserve the result's color space through every ladder re-encode.
    const colorSpace: ColorSpace = result.colorSpace ?? resolveColorSpace(options.colorSpace);

    // Decode the compressed output once; reuse for every ladder step.
    let bitmap: ImageBitmap;
    try {
      bitmap = await decodeImageBitmap(result.file, colorSpace);
    } catch (err) {
      console.warn('[ImageCompression] reachTargetSize: failed to decode output blob', err);
      return result;
    }

    // v1.6.2: prepare the (resize + background) surface ONCE per dimension;
    // the quality binary search only re-encodes that canvas via toBlob.
    // HTMLCanvasElement adapter — `toBlob` does not detach the canvas, so the
    // same surface can be encoded sequentially at several qualities safely.
    const surfaceCache = new DimensionSurfaceCache<HTMLCanvasElement>(
      (w, h, opts) => {
        const { canvas: ladderCanvas, ctx } = createCanvas2D(w, h, opts.colorSpace, {
          kind: 'html',
        });
        const canvas = ladderCanvas as HTMLCanvasElement;
        if (!ctx) throw new Error('Canvas2D context unavailable');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bitmap, 0, 0, w, h);
        // v1.6.2: composite the JPEG background BEHIND the drawn pixels
        // (mathematically equivalent to fill-then-draw for this unsharpened
        // path, and matches the Worker ladder's order).
        fillBackgroundBehind(ctx, w, h, opts.mimeType, opts.backgroundColor);
        return canvas;
      },
      (canvas, mimeType, quality) =>
        mainEncoder
          ? encodeCanvasWithMainCodec(
              canvas,
              mainEncoder,
              mimeType,
              quality,
              options.accelerator,
              mimeType === 'image/png' ? 0 : options.sharpen,
            ).catch(
              () =>
                new Promise<Blob | null>((resolve) => {
                  canvas.toBlob((b) => resolve(b), mimeType, quality);
                }),
            )
          : new Promise<Blob | null>((resolve) => {
              canvas.toBlob((b) => resolve(b), mimeType, quality);
            }),
    );

    try {
      // Main-thread adapter: HTMLCanvasElement + toBlob. The ladder math lives
      // in the shared `shrinkToTargetSize` helper (also used by the Worker with
      // an OffscreenCanvas adapter) so behavior is identical across contexts.
      const shrunk = await shrinkToTargetSize(
        bitmap,
        result.width,
        result.height,
        format,
        baseQuality,
        targetBytes,
        (w, h, q) =>
          surfaceCache.encodeAt(w, h, q, {
            mimeType: format,
            colorSpace,
            backgroundColor: options.backgroundColor,
          }),
        // v1.4.0: strict-mode floors travel with the call so the main-thread
        // ladder runs the exact same configuration as the in-worker one.
        {
          strict: options.targetSizeStrict === true,
          ...(options.minQuality !== undefined ? { minQuality: options.minQuality } : {}),
          ...(options.minDimension !== undefined ? { minDimension: options.minDimension } : {}),
        },
        // v2.0.1 perf: result.file is already encoded at (result.width×height,
        // baseQuality) — reuse it as the first ladder probe (no duplicate base encode).
        result.file,
      );

      if (!shrunk) {
        // No encode ever produced a blob — keep the caller's result.
        return result;
      }
      // Warn when the target was unreachable (helper returned its smallest).
      // `result.targetMet` is the machine-readable signal (set by
      // applyTargetSizeVerdict on the final result) — the log is for humans.
      if (!shrunk.met) {
        console.warn(
          `[ImageCompression] reachTargetSize: could not reach ${maxMB}MB target, returning smallest achievable (${(shrunk.blob.size / 1024).toFixed(0)}KB at quality ${shrunk.quality ?? 'n/a'}, scale ${shrunk.scale})` +
            (options.targetSizeStrict
              ? ' — targetSizeStrict is already on; raise minDimension\'s headroom or lower maxSizeMB'
              : ' — set targetSizeStrict: true to keep shrinking past the default floors'),
        );
      }
      return ImageCompression.buildResult(
        shrunk.blob,
        result.originalSize,
        result.path,
        result.tier,
        result.durationMs,
        shrunk.width,
        shrunk.height,
        format,
        result.file,
        false,
        // v1.4.0: expose the quality/scale the ladder settled on + the verdict.
        metaWith({
          targetMet: shrunk.met,
          outputQuality: shrunk.quality,
          outputScale: shrunk.scale,
        }),
        colorSpace,
      );
    } finally {
      surfaceCache.dispose();
      bitmap.close();
    }
  }

  /**
   * Execute a single forced path (no cascade). Used when `forcePath` is set.
   * Validates the path, then either returns the result or throws CompressionError.
   */
  private async executeForcedPath(
    forcedPath: CompressionPath,
    file: File | Blob,
    options: CompressionOptions,
    caps: DeviceCapabilities,
    start: number,
    originalSize: number,
    emit: (p: CompressionProgress) => void,
    preDecodedBitmap?: ImageBitmap | null,
  ): Promise<CompressionResult> {
    const KNOWN_PATHS: readonly CompressionPath[] = [
      'webcodecs-worker',
      'offscreen-worker',
      'codec-worker',
      'canvas-main',
      'codec-main',
      'server-fallback',
    ] as const;

    // Validate
    if (!KNOWN_PATHS.includes(forcedPath)) {
      throw new CompressionError(
        'INVALID_OPTIONS',
        `forcePath must be one of: ${KNOWN_PATHS.join(', ')}. Got: ${String(forcedPath)}`,
        { path: forcedPath, tried: [forcedPath] },
      );
    }

    // 'server-fallback' is essentially forceServer
    if (forcedPath === 'server-fallback') {
      emit({
        stage: 'fallback',
        percent: 100,
        path: 'server-fallback',
        message: 'Server-side processing (forced)',
      });
      return this.makeServerResult(file, caps.tier, start, originalSize, [forcedPath]);
    }

    // Try the single path
    emit({
      stage: 'decoding',
      percent: 20,
      path: forcedPath,
      attempt: 1,
      message: `Forced path: ${forcedPath}`,
    });
    try {
      const result = await this.executePath(forcedPath, file, options, caps, preDecodedBitmap);
      this.checkAborted(options.signal);
      if (result) {
        // v0.10.9: chain compress-then-transform (same as cascade path)
        const baseResult = ImageCompression.buildResult(
          result.blob,
          originalSize,
          forcedPath,
          caps.tier,
          performance.now() - start,
          result.width,
          result.height,
          result.mimeType,
          file,
          false,
          // v1.4.0: carry the in-worker target-size metadata onto the result.
          metaWith({
            targetMet: result.targetMet,
            outputQuality: result.outputQuality,
            outputScale: result.outputScale,
          }),
          // v1.6.0: actual color space reported by the forced path.
          result.colorSpace,
        );
        const finalResult = await ImageCompression.applyTransformsIfRequested(
          baseResult,
          // v1.2.0: if a Worker path already applied the manual transforms,
          // tell the main-thread stage to no-op (prevents double-apply).
          ImageCompression.transformsHandledByWorker(forcedPath, options)
            ? { ...options, __transformsApplied: true }
            : options,
        );
        this.checkAborted(options.signal);
        // v0.10.27: target-size mode — re-encode until ≤ maxSizeMB
        // v1.3.0: if a Worker path already reached the target in-worker, tell
        // the main-thread ladder to no-op (prevents double re-encode).
        const sizedResult = await ImageCompression.reachTargetSize(
          finalResult,
          ImageCompression.targetSizeHandledByWorker(forcedPath, options)
            ? { ...options, __targetSizeApplied: true }
            : options,
        );
        this.checkAborted(options.signal);
        emit({
          stage: 'done',
          percent: 100,
          path: sizedResult.path,
          attempt: 1,
          message: 'Compression complete (forced path)',
        });
        return sizedResult;
      }
      // executePath returned null (path not viable for this device)
      throw new CompressionError(
        'ALL_PATHS_FAILED',
        `Forced path '${forcedPath}' is not viable on this device`,
        { path: forcedPath, tried: [forcedPath] },
      );
    } catch (err) {
      // Re-throw CompressionError as-is
      if (err instanceof CompressionError) throw err;
      // Wrap other errors
      throw new CompressionError(
        'ALL_PATHS_FAILED',
        `Forced path '${forcedPath}' failed: ${err instanceof Error ? err.message : String(err)}`,
        { path: forcedPath, tried: [forcedPath], cause: err },
      );
    }
  }

  /**
   * v1.5.0: reject an image whose header declares more than `maxPixels` pixels.
   *
   * Reads only the first `PIXEL_GUARD_HEADER_BYTES` of the file, so a
   * decompression bomb costs one small read instead of a multi-GB decode.
   * Containers we cannot parse (AVIF/HEIC/ISOBMFF, BMP, TIFF, …) pass through.
   */
  private static async readFileHead(
    file: File | Blob,
    maxBytes = ImageCompression.PIXEL_GUARD_HEADER_BYTES,
  ): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await file.slice(0, maxBytes).arrayBuffer());
    } catch {
      return undefined; // unreadable file — let the normal cascade report it
    }
  }

  private static assertWithinPixelBudget(header: Uint8Array | undefined, maxPixels: number): void {
    if (!header) return;
    const dims = readImageDimensions(header);
    if (!dims) return; // unknown container (AVIF/HEIC/BMP/TIFF/…) — nothing to assert
    const pixels = dims.width * dims.height;
    if (pixels <= maxPixels) return;
    throw new CompressionError(
      'FILE_TOO_LARGE',
      `${dims.type.toUpperCase()} declares ${dims.width}×${dims.height} = ${pixels} pixels, ` +
        `over the maxPixels budget of ${maxPixels}`,
      { cause: { type: dims.type, width: dims.width, height: dims.height, pixels, maxPixels } },
    );
  }

  /**
   * Check if the AbortSignal has been triggered. Throws CompressionError(ABORTED)
   * if so. Call after each major await point to keep cancellation responsive.
   */
  private checkAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
      throw new CompressionError(
        'ABORTED',
        'Compression aborted by caller',
        { cause: signal.reason },
      );
    }
  }

  /**
   * Detect HEIC/HEIF files by extension or MIME type.
   * Used to trigger the HEIC pre-decode path before the cascade.
   */
  private isHEICFile(file: File | Blob): boolean {
    if (file instanceof File && /\.(heic|heif)$/i.test(file.name)) return true;
    return file.type === 'image/heic' || file.type === 'image/heif';
  }

  /**
   * Wrap a Blob/File in a proper CompressionResult with:
   * - `file`: File with preserved name + corrected extension (based on mimeType)
   * - `name`: file.name (same as file.name, for convenience)
   * - `blob`: same reference as file (File extends Blob, so this is backward-compatible)
   *
   * If the input is already a File, the name is reused (with extension replaced
   * to match the new mimeType). If it's a Blob without a name, 'image.{ext}' is used.
   *
   * **Memory optimization:** if the input blob is already a File with a matching
   * type AND the extension is already correct (no rename needed), the original
   * File is returned as-is (no copy, no allocation). This preserves the original
   * reference for tests/debugging and saves a Blob allocation.
   *
   * @param preserveOriginalName If true, the original filename is kept unchanged
   *   (no extension replacement). Used by server-fallback paths where the
   *   server is expected to handle any extension based on mime type.
   * @param targetSize v1.4.0: target-size metadata (`targetMet` /
   *   `outputQuality` / `outputScale`) to attach when the path already knows it.
   */
  private static buildResult(
    blob: Blob,
    originalSize: number,
    path: CompressionPath,
    tier: CompressionResult['tier'],
    durationMs: number,
    width: number,
    height: number,
    mimeType: string,
    originalFile?: File | Blob,
    preserveOriginalName = false,
    targetSize?: TargetSizeMeta,
    colorSpace?: ColorSpace,
  ): CompressionResult {
    const meta = metaWith(targetSize);
    // v1.6.0: only attach `colorSpace` when the path reported one (keeps
    // passthrough / server-fallback results identical to v1.5.x).
    const colorMeta: { colorSpace?: ColorSpace } = colorSpace !== undefined ? { colorSpace } : {};
    // Fast path: input is already a File with matching type + no rename needed.
    // Returns the original File reference (no copy, no allocation).
    if (blob instanceof File && blob.type === mimeType) {
      const needsRename = !preserveOriginalName && originalFile instanceof File &&
        originalFile.name.replace(/\.[^./\\]+$/, '') + extensionForMimeType(mimeType) !== blob.name;
      if (!needsRename) {
        return {
          file: blob,
          name: blob.name,
          originalSize,
          compressedSize: blob.size,
          width,
          height,
          mimeType,
          path,
          durationMs,
          tier,
          ...meta,
          ...colorMeta,
        };
      }
    }

    // Slow path: build a new File (renamed extension or different mimeType).
    let name: string;
    if (preserveOriginalName && originalFile instanceof File) {
      // Keep original name as-is (e.g. for server-fallback paths)
      name = originalFile.name;
    } else if (originalFile instanceof File) {
      const baseName = originalFile.name.replace(/\.[^./\\]+$/, '');
      name = baseName + extensionForMimeType(mimeType);
    } else {
      name = 'image' + extensionForMimeType(mimeType);
    }

    const file = new File(
      [blob],
      name,
      {
        type: mimeType,
        lastModified: originalFile instanceof File ? originalFile.lastModified : Date.now(),
      },
    );

    return {
      file,
      name: file.name,
      originalSize,
      compressedSize: blob.size,
      width,
      height,
      mimeType,
      path,
      durationMs,
      tier,
      ...meta,
      ...colorMeta,
    };
  }

  private makeServerResult(
    file: File | Blob,
    tier: CompressionResult['tier'],
    start: number,
    originalSize: number,
    _tried?: CompressionPath[],
  ): CompressionResult {
    return ImageCompression.buildResult(
      file as Blob,
      originalSize,
      'server-fallback',
      tier,
      performance.now() - start,
      0,
      0,
      file.type || 'application/octet-stream',
      file,
      true, // preserveOriginalName — server handles any extension
    );
  }

  /**
   * Terminate the Worker (cleanup). Call on service destroy if needed.
   * Actually kills the underlying OS worker — releases memory immediately.
   * Safe to call multiple times.
   */
  terminate(): void {
    // v2.0.0: pool.dispose() rejects queued tasks, settles in-flight RPCs with
    // ABORTED (so `await compress()` never hangs) and terminates every Worker.
    this.pool?.dispose();
    this.pool = null;
  }

  /**
   * Release resources. Call when the service is no longer needed.
   * Terminates the Web Worker and clears cached state.
   * Safe to call multiple times.
   */
  dispose(): void {
    this.terminate();
  }
}

// v1.6.0: explicit resource management — `using svc = new ImageCompression()`
// finds `[Symbol.dispose]` (or the Symbol.for fallback on old engines). Defined
// in the same module as the class so `sideEffects: false` cannot drop it.
Object.defineProperty(ImageCompression.prototype, DISPOSE_SYMBOL, {
  value(this: ImageCompression) {
    this.dispose();
  },
  configurable: true,
  writable: true,
});
