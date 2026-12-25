import { expose, callbackOrNoop } from './rpc';
import type {
  CompressionOptions,
  CompressionPath,
  CompressionProgress,
  CompressionStage,
  ImageWorkerApi,
} from './types';
import {
  applyExifOrientation,
  decodeHeicBitmap,
  encodeOffscreenWithTransforms,
  encodeViaOffscreenCanvas,
  encodeWithTargetSize,
  readExifOrientation,
  resizeOffscreen,
} from './worker-helpers';
import type { TargetSizeLadderOptions, TargetSizeLadderResult } from './target-size';
import { decodeImageBitmap, resolveColorSpace } from './canvas-utils';
import type { ColorSpace } from './types';

/**
 * v1.4.0: shape the in-worker target-size ladder result as the worker's return
 * payload, carrying the ladder metadata (`targetMet` / `outputQuality` /
 * `outputScale`) the service copies onto the CompressionResult.
 */
function withLadderMeta(
  sized: TargetSizeLadderResult,
  mimeType: string,
  colorSpace: ColorSpace,
): {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
  targetMet: boolean;
  outputScale: number;
  outputQuality?: number;
  colorSpace: ColorSpace;
} {
  return {
    blob: sized.blob,
    width: sized.width,
    height: sized.height,
    mimeType,
    targetMet: sized.met,
    outputScale: sized.scale,
    ...(sized.quality !== undefined ? { outputQuality: sized.quality } : {}),
    colorSpace,
  };
}

/**
 * Image compression Web Worker.
 *
 * Runs in Worker context (no DOM). Exposed via the zero-dependency RPC
 * layer (`src/rpc.ts`) so the main thread can call methods like normal
 * async functions.
 *
 * v0.11.0: replaced Comlink with the in-repo `rpc.ts` protocol
 * (postMessage + id mapping). The public API is unchanged — the main
 * thread still calls `worker.compress(...)` and receives progress events.
 *
 * v0.10.7: REVERTED to v0.5.7 structure exactly. The extract-to-core
 * refactor (v0.6.0+) added an `applyTransforms` step (v0.3.0 optimization)
 * that was being called even when no transforms were requested. Even with
 * v0.10.6's guard, the detach error persisted in some environments.
 *
 * The safest fix is to remove the `applyTransforms` step entirely and
 * match v0.5.7's call chain:
 *   - HEIC: tryDecodeHEIC → encodeViaOffscreenCanvas → bitmap.close()
 *   - Non-HEIC: resizeOffscreen → (maybe) applyExifOrientation → encodeViaOffscreenCanvas → bitmap.close()
 *
 * The v0.3.0 optimization (combined rotate+mirror+resize in single draw)
 * is dropped. Manual rotate/mirror/exact-resize options are still
 * supported by falling through to `canvas-main` path (which handles
 * them via separate steps).
 */
const api: ImageWorkerApi = {
  // v0.11.0 fix: onProgress arrives as the 3rd arg (a CallbackRef — structured
  // clone can't transfer raw functions). Pre-v0.11.0 the worker only accepted
  // (file, options), so worker progress events were silently dropped.
  // The main thread strips onProgress from options (see service.ts
  // executeWorkerPath) and passes it as a top-level arg instead.
  async compress(file, options, onProgressRef, preDecodedBitmap?: ImageBitmap) {
    try {
    const {
      // v2.0.0: no implicit max dimension — omitted means "keep the original
      // dimensions". Pass maxWidthOrHeight explicitly to downscale.
      maxWidthOrHeight,
      quality = 0.85,
      format = 'image/jpeg',
      maxSizeMB,
      sharpen = 0,
      // v1.4.0: strict target-size floors, forwarded from the service so the
      // main thread and the Worker run the SAME ladder configuration.
      targetSizeStrict,
      minQuality,
      minDimension,
    } = options;

    /** v1.4.0: ladder options derived from the caller's CompressionOptions. */
    const ladder: TargetSizeLadderOptions = {
      strict: targetSizeStrict === true,
      ...(minQuality !== undefined ? { minQuality } : {}),
      ...(minDimension !== undefined ? { minDimension } : {}),
    };

    // v1.3.3: sharpening runs in the Worker now (it used to be main-thread only,
    // in executeCanvasMainPath). Skipped for lossless PNG, matching that rule —
    // sharpening lossless pixels only costs CPU and bytes.
    const sharpenStrength = format === 'image/png' ? 0 : Math.max(0, sharpen);

    // v1.6.0: resolve the color space INSIDE the Worker realm — OffscreenCanvas
    // P3 support in a Worker can differ from the page's HTMLCanvasElement.
    const actualColorSpace: ColorSpace = resolveColorSpace(options.colorSpace);
    const backgroundColor = options.backgroundColor;

    // The service tags `options.__path` with the actual path being executed
    // (see executeWorkerPath in service.ts). Use it so worker progress events
    // are labeled correctly even on the offscreen-worker path — previously
    // every in-worker event was hardcoded to 'webcodecs-worker'.
    const path = options.__path ?? ('webcodecs-worker' satisfies CompressionPath);

    // Resolve the CallbackRef ({ __callbackId }) to a real event emitter.
    const emitProgress = callbackOrNoop<CompressionProgress>(onProgressRef);
    const emit = (stage: CompressionStage, percent: number) => {
      emitProgress({ stage, percent, path });
    };

    let bitmap: ImageBitmap;
    let width: number;
    let height: number;

    // HEIC: decode in-worker — native ImageDecoder → the forwarded
    // `__IC_HEIC2ANY_URL` decoder module → bare `heic2any` specifier. All three
    // are runtime imports (no eval). Before v1.3.3 only the native path ran
    // here and the service pre-decoded on the main thread, which put the WASM
    // decoder (the slowest stage) on the UI thread.
    const isHEIC =
      (file instanceof File && /\.(heic|heif)$/i.test(file.name)) ||
      file.type === 'image/heic' ||
      file.type === 'image/heif';

    if (isHEIC) {
      emit('decoding', 20);
      // v1.6.3: use the bitmap handed over by the main thread (transferred
      // zero-copy through rpc.ts) instead of decoding the HEIC a second time.
      if (preDecodedBitmap) {
        bitmap = preDecodedBitmap;
        width = preDecodedBitmap.width;
        height = preDecodedBitmap.height;
        emit('resizing', 50);
      } else {
        const heicBitmap = await decodeHeicBitmap(file, options.__heic2anyUrl, actualColorSpace);
        if (heicBitmap) {
          bitmap = heicBitmap;
          width = heicBitmap.width;
          height = heicBitmap.height;
          emit('resizing', 50);
        } else {
          throw new Error(
            'HEIC not supported in this browser. Set window.__IC_HEIC2ANY_URL to a decoder module ' +
              '(it is forwarded to the Worker), or convert to JPEG first.',
          );
        }
      }
    } else {
      emit('decoding', 20);

      // v1.2.0: manual transforms (rotate/mirror/exact width or height) now run
      // INSIDE the Worker instead of falling through to canvas-main. The
      // single-draw encodeOffscreenWithTransforms keeps Chrome-149-safety
      // (no transferToImageBitmap chain), and moving transforms off the main
      // thread removes UI jank on large files.
      const hasManualTransform =
        options.rotate !== undefined ||
        options.mirror !== undefined ||
        options.width !== undefined ||
        options.height !== undefined;

      if (hasManualTransform) {
        // Full-size decode; the transform helper resolves resize+rotate+mirror
        // in a single draw, so we DON'T pre-resize here.
        const pbm = await decodeImageBitmap(file, actualColorSpace);
        bitmap = pbm;
        // EXIF auto-rotation — skipped when caller provided a manual rotate
        // (including `rotate: 0`, which means "disable EXIF"). readExifOrientation
        // is a JPEG-only no-op otherwise.
        if (options.rotate === undefined) {
          const orientation = await readExifOrientation(file);
          if (orientation !== 1) {
            const rotated = applyExifOrientation(bitmap, orientation, actualColorSpace);
            bitmap.close();
            bitmap = rotated.bitmap;
          }
        }
        emit('resizing', 70);
        const out = await encodeOffscreenWithTransforms(bitmap, format, quality, {
          maxWidthOrHeight,
          rotate: options.rotate ?? 0, // 0 = no manual rotate (EXIF already applied if it existed)
          mirror: options.mirror,
          width: options.width,
          height: options.height,
          keepAspectRatio: options.keepAspectRatio,
          // v1.3.3: sharpening is applied to the transformed pixels in-worker.
          sharpen: sharpenStrength,
          colorSpace: actualColorSpace,
          backgroundColor,
        });
        // v1.3.0: run the target-size ladder in-worker when requested so the
        // maxSizeMB re-encode doesn't block the main thread.
        if (maxSizeMB !== undefined && maxSizeMB > 0) {
          const sized = await encodeWithTargetSize(
            bitmap,
            format,
            quality,
            maxSizeMB,
            out.width,
            out.height,
            // Fix (unreleased): the ladder must re-apply the transform on every
            // step — without this the maxSizeMB re-encode drew the raw bitmap
            // and rotate/mirror was silently lost (dimensions stayed "portrait"
            // because they came from the transform, so only pixel checks caught
            // it). Same draw math as encodeOffscreenWithTransforms above.
            {
              rotate: options.rotate ?? 0,
              mirror: options.mirror,
              sharpen: sharpenStrength,
              colorSpace: actualColorSpace,
              backgroundColor,
            },
            ladder,
            // v2.0.1 perf: the initial transform encode above already produced
            // this exact frame at baseQuality — reuse it as the ladder's first
            // probe instead of encoding the same pixels twice.
            out.blob,
          );
          bitmap.close();
          emit('encoding', 95);
          if (sized) {
            return withLadderMeta(sized, format, actualColorSpace);
          }
          // Ladder failed (no blob produced) — fall back to the transform result.
          return {
            blob: out.blob,
            width: out.width,
            height: out.height,
            mimeType: format,
            colorSpace: actualColorSpace,
          };
        }
        bitmap.close();
        emit('encoding', 95);
        return {
          blob: out.blob,
          width: out.width,
          height: out.height,
          mimeType: format,
          colorSpace: actualColorSpace,
        };
      }

      const decoded = await resizeOffscreen(file, maxWidthOrHeight, actualColorSpace);
      bitmap = decoded.bitmap;
      width = decoded.width;
      height = decoded.height;

      // EXIF auto-rotation: read orientation tag (no-op for non-JPEG or
      // orientation 1) and apply the rotation so the output is correctly
      // oriented even though Canvas re-encoding strips EXIF metadata.
      // This is critical for photos taken on phones in portrait mode
      // (orientation 6 = 90° CW is the most common case).
      const orientation = await readExifOrientation(file);
      if (orientation !== 1) {
        const rotated = applyExifOrientation(bitmap, orientation, actualColorSpace);
        bitmap.close();
        bitmap = rotated.bitmap;
        width = rotated.width;
        height = rotated.height;
        emit('resizing', 60); // bumped to show rotation step
      }
    }

    // Encode
    const blob = await encodeViaOffscreenCanvas(
      bitmap,
      format,
      quality,
      sharpenStrength,
      actualColorSpace,
      backgroundColor,
    );
    // v1.3.0: run the target-size ladder in-worker when requested so the
    // maxSizeMB re-encode doesn't block the main thread.
    if (maxSizeMB !== undefined && maxSizeMB > 0) {
      const sized = await encodeWithTargetSize(
        bitmap,
        format,
        quality,
        maxSizeMB,
        width,
        height,
        { sharpen: sharpenStrength, colorSpace: actualColorSpace, backgroundColor },
        ladder,
        // v2.0.1 perf: reuse the plain encode above as the ladder's first
        // probe (same pixels, same baseQuality) — no duplicate encode.
        blob,
      );
      bitmap.close();
      emit('encoding', 95);
      if (sized) {
        return withLadderMeta(sized, format, actualColorSpace);
      }
      // Ladder failed (no blob produced) — fall back to the plain encode.
      return { blob, width, height, mimeType: format, colorSpace: actualColorSpace };
    }
    bitmap.close();
    emit('encoding', 95);

    return { blob, width, height, mimeType: format, colorSpace: actualColorSpace };
    } finally {
      // v1.6.3: a pre-decoded bitmap handed over by the main thread is owned by
      // this call — always release it (ImageBitmap.close() is idempotent).
      preDecodedBitmap?.close();
    }
  },

  async supportsHEIC() {
    if (typeof ImageDecoder === 'undefined') return false;
    try {
      return await ImageDecoder.isTypeSupported('image/heic');
    } catch {
      return false;
    }
  },

  async getWorkerCapabilities() {
    let hasOffscreenCanvas = false;
    try {
      const c = new OffscreenCanvas(1, 1);
      hasOffscreenCanvas = c.getContext('2d') !== null;
    } catch {
      hasOffscreenCanvas = false;
    }

    const hasWebCodecs =
      typeof VideoEncoder !== 'undefined' &&
      typeof ImageDecoder !== 'undefined';

    let hasCreateImageBitmap = false;
    try {
      hasCreateImageBitmap = typeof createImageBitmap === 'function';
    } catch {
      hasCreateImageBitmap = false;
    }

    return { hasOffscreenCanvas, hasWebCodecs, hasCreateImageBitmap };
  },

  /**
   * End-to-end roundtrip probe: decode a 1x1 PNG, draw it, encode it.
   * Catches environment-specific bugs (e.g. Chrome module-worker detach)
   * that simple feature detection misses.
   */
  async probeWorkerPath(): Promise<boolean> {
    // 1x1 transparent PNG
    const tinyPng = new Blob(
      [
        new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
          0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
          0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
          0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63,
          0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4,
          0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60,
          0x82,
        ]),
      ],
      { type: 'image/png' },
    );
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(tinyPng);
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return blob.size > 0;
    } catch {
      return false;
    } finally {
      bitmap?.close();
    }
  },
};

expose(api);
