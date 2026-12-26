import { expose, callbackOrNoop } from './rpc';
import type {
  CompressionOptions,
  CompressionPath,
  CompressionProgress,
  CompressionStage,
  ImageWorkerApi,
} from './types';
import type { WorkerCodecDescriptor } from './codecs/registry';
import {
  applyExifOrientation,
  decodeHeicBitmap,
  encodeOffscreenWithTransforms,
  encodeViaOffscreenCanvas,
  encodeWithTargetSize,
  readExifOrientation,
  resizeOffscreen,
  type OffscreenBlobEncoder,
} from './worker-helpers';
import type { TargetSizeLadderOptions, TargetSizeLadderResult } from './target-size';
import { decodeImageBitmap, resolveColorSpace } from './canvas-utils';
import type { ColorSpace } from './types';

/**
 * v2.1.0: generic wasm codec runtime for the WorkerPool.
 *
 * No codec library is imported here — the descriptor (prepared on the main
 * thread with a shared WebAssembly.Module) supplies the glue URL, entry and
 * argument signature. Glue is loaded/instantiated once per worker and cached.
 */
type CodecGlue = Record<string, any>;
const loadedCodecs = new Map<string, Promise<CodecGlue>>();

/**
 * Load + initialize a codec glue module inside this Worker (cached by id).
 * - v0.6.2+ style: glue exports `init()` → pass shared Module/wasmUrl.
 * - @gkzlabs/image-codecs@0.6.1 descriptor (has `signature`): glue is the
 *   wasm-bindgen module whose `default()` takes `{module_or_path}`.
 * - Auto-init glue modules (no `init`/`signature`): just import and call
 *   `entryExport` — the codec loads its own WASM.
 */
async function loadCodecGlue(descriptor: WorkerCodecDescriptor): Promise<CodecGlue> {
  const key = descriptor.id;
  let pending = loadedCodecs.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const glue = (await import(/* @vite-ignore */ descriptor.glueUrl)) as CodecGlue;
        const binary = descriptor.wasmModule ?? descriptor.wasmUrl;
        if (binary) {
          if (typeof glue['init'] === 'function') {
            await glue['init'](binary);
          } else if (descriptor.signature && typeof glue['default'] === 'function') {
            await glue['default']({ module_or_path: binary });
          }
        }
        return glue;
      } catch (err) {
        loadedCodecs.delete(key);
        throw err;
      }
    })();
    loadedCodecs.set(key, pending);
  }
  return pending;
}

async function runWasmCodec(
  descriptor: WorkerCodecDescriptor,
  args: Record<string, any>,
  options: Record<string, any> = {},
): Promise<any> {
  const glue = await loadCodecGlue(descriptor);
  const base = (descriptor.defaultOptions ?? {}) as Record<string, any>;
  const merged: Record<string, any> = { ...base, ...options };
  // Core quality is 0..1; image-codecs descriptors use 1..100.
  const baseQuality = base['quality'];
  const q = merged['quality'];
  if (typeof q === 'number' && baseQuality > 1 && q <= 1) {
    merged['quality'] = Math.max(1, Math.round(q * 100));
  }
  const signature = descriptor.signature;
  const entry = glue[descriptor.entryExport];
  if (signature) {
    const width = args['width'] ?? merged['width'];
    const height = args['height'] ?? merged['height'];
    if (
      descriptor.guard &&
      typeof glue[descriptor.guard] === 'function' &&
      typeof width === 'number' &&
      typeof height === 'number'
    ) {
      glue[descriptor.guard](width, height, merged['maxPixels'] ?? 50_000_000);
    }
    return await entry(...signature.map((name) => (name in args ? args[name] : merged[name])));
  }
  // Generic data-only descriptor: glue exports a high-level entry function.
  if (typeof entry !== 'function') throw Error('No entry');
  return args['rgba'] !== undefined
    ? await entry(args, merged)
    : await entry(args['bytes'] ?? args['data'] ?? args, args['mimeType'], merged);
}

/** Attach the RPC transfer list for zero-copy typed-array results (full views only). */
function withTransfer(v: any): any {
  const t = ArrayBuffer.isView(v);
  const d = t ? v : v && v.data;
  const b =
    ArrayBuffer.isView(d) && !d.byteOffset && d.byteLength === d.buffer.byteLength
      ? d.buffer
      : null;
  return b ? (t ? { data: v, __transfer: [b] } : { ...v, __transfer: [b] }) : v;
}

/**
 * v1.4.0: shape the in-worker target-size ladder result as the worker's return
 * payload, carrying ladder metadata to the service.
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
 * Image compression Web Worker — exposed via the zero-dependency RPC layer.
 */
const api: ImageWorkerApi = {
  async compress(file, options, onProgressRef, preDecodedBitmap?: ImageBitmap) {
    try {
      const {
        maxWidthOrHeight,
        quality = 0.85,
        format = 'image/jpeg',
        maxSizeMB,
        sharpen = 0,
        targetSizeStrict,
        minQuality,
        minDimension,
      } = options;

      const ladder: TargetSizeLadderOptions = {
        strict: targetSizeStrict === true,
        ...(minQuality !== undefined ? { minQuality } : {}),
        ...(minDimension !== undefined ? { minDimension } : {}),
      };
      const sharpenStrength = format === 'image/png' ? 0 : Math.max(0, sharpen);
      const actualColorSpace: ColorSpace = resolveColorSpace(options.colorSpace);
      const backgroundColor = options.backgroundColor;
      const path = options.__path ?? ('webcodecs-worker' satisfies CompressionPath);
      const emitProgress = callbackOrNoop<CompressionProgress>(onProgressRef);
      const emit = (stage: CompressionStage, percent: number) => {
        emitProgress({ stage, percent, path });
      };

      // v2.1.0: custom encoder descriptor → encode canvases through the WASM codec.
      const descriptor = options.__encoder;
      const encodeCanvas: OffscreenBlobEncoder | undefined = descriptor
        ? async (canvas, w, h, q) => {
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('No ctx');
            const rgba = ctx.getImageData(0, 0, w, h).data;
            const bytes = await runWasmCodec(descriptor, { rgba, width: w, height: h }, { quality: q });
            return new Blob([bytes as BlobPart], { type: descriptor.mimeType || format });
          }
        : undefined;

      let bitmap: ImageBitmap;
      let width: number;
      let height: number;
      let transformPath = false;

      const isHEIC =
        (file instanceof File && /\.(heic|heif)$/i.test(file.name)) ||
        file.type === 'image/heic' ||
        file.type === 'image/heif';
      const hasManualTransform =
        options.rotate !== undefined ||
        options.mirror !== undefined ||
        options.width !== undefined ||
        options.height !== undefined;

      if (preDecodedBitmap) {
        // v2.1.0: a bitmap decoded by a registered decoder codec (or HEIC on
        // the main thread) — goes through the transform/resize draw path so
        // all per-call options still apply.
        bitmap = preDecodedBitmap;
        width = bitmap.width;
        height = bitmap.height;
        transformPath = true;
        emit('decoding', 20);
        emit('resizing', 50);
      } else if (isHEIC) {
        emit('decoding', 20);
        const heicBitmap = await decodeHeicBitmap(file, options.__heic2anyUrl, actualColorSpace);
        if (!heicBitmap) {
          throw new Error('HEIC not supported (__IC_HEIC2ANY_URL)');
        }
        bitmap = heicBitmap;
        width = heicBitmap.width;
        height = heicBitmap.height;
        emit('resizing', 50);
        transformPath =
          hasManualTransform ||
          (maxWidthOrHeight !== undefined && maxWidthOrHeight > 0);
      } else {
        emit('decoding', 20);
        if (hasManualTransform) {
          bitmap = await decodeImageBitmap(file, actualColorSpace);
          if (options.rotate === undefined) {
            const orientation = await readExifOrientation(file);
            if (orientation !== 1) {
              const rotated = applyExifOrientation(bitmap, orientation, actualColorSpace);
              bitmap.close();
              bitmap = rotated.bitmap;
            }
          }
          width = bitmap.width;
          height = bitmap.height;
          transformPath = true;
        } else {
          const decoded = await resizeOffscreen(file, maxWidthOrHeight, actualColorSpace);
          bitmap = decoded.bitmap;
          width = decoded.width;
          height = decoded.height;
          const orientation = await readExifOrientation(file);
          if (orientation !== 1) {
            const rotated = applyExifOrientation(bitmap, orientation, actualColorSpace);
            bitmap.close();
            bitmap = rotated.bitmap;
            width = rotated.width;
            height = rotated.height;
            emit('resizing', 60);
          }
        }
      }

      const hasMaxSize = maxSizeMB !== undefined && maxSizeMB > 0;

      if (transformPath) {
        emit('resizing', 70);
        const out = await encodeOffscreenWithTransforms(
          bitmap,
          format,
          quality,
          {
            maxWidthOrHeight,
            rotate: options.rotate ?? 0,
            mirror: options.mirror,
            width: options.width,
            height: options.height,
            keepAspectRatio: options.keepAspectRatio,
            sharpen: sharpenStrength,
            colorSpace: actualColorSpace,
            backgroundColor,
          },
          encodeCanvas,
        );
        if (hasMaxSize) {
          const sized = await encodeWithTargetSize(
            bitmap,
            format,
            quality,
            maxSizeMB,
            out.width,
            out.height,
            {
              rotate: options.rotate ?? 0,
              mirror: options.mirror,
              sharpen: sharpenStrength,
              colorSpace: actualColorSpace,
              backgroundColor,
            },
            ladder,
            out.blob,
            encodeCanvas,
          );
          bitmap.close();
          emit('encoding', 95);
          if (sized) return withLadderMeta(sized, format, actualColorSpace);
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

      const blob = await encodeViaOffscreenCanvas(
        bitmap,
        format,
        quality,
        sharpenStrength,
        actualColorSpace,
        backgroundColor,
        encodeCanvas,
      );
      if (hasMaxSize) {
        const sized = await encodeWithTargetSize(
          bitmap,
          format,
          quality,
          maxSizeMB,
          width,
          height,
          { sharpen: sharpenStrength, colorSpace: actualColorSpace, backgroundColor },
          ladder,
          blob,
          encodeCanvas,
        );
        bitmap.close();
        emit('encoding', 95);
        if (sized) return withLadderMeta(sized, format, actualColorSpace);
        return { blob, width, height, mimeType: format, colorSpace: actualColorSpace };
      }
      bitmap.close();
      emit('encoding', 95);
      return { blob, width, height, mimeType: format, colorSpace: actualColorSpace };
    } finally {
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
      hasOffscreenCanvas = new OffscreenCanvas(1, 1).getContext('2d') !== null;
    } catch {}
    const hasWebCodecs =
      typeof VideoEncoder !== 'undefined' && typeof ImageDecoder !== 'undefined';
    let hasCreateImageBitmap = false;
    try {
      hasCreateImageBitmap = typeof createImageBitmap === 'function';
    } catch {}
    return { hasOffscreenCanvas, hasWebCodecs, hasCreateImageBitmap };
  },

  async probeWorkerPath(): Promise<boolean> {
    const tinyPng = new Blob(
      [
        Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=='),
          (c) => c.charCodeAt(0),
        ),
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

  async runCodec(descriptor, args, options) {
    return withTransfer(await runWasmCodec(descriptor, args ?? {}, options ?? {}));
  },

  async registerCodec(descriptor) {
    await loadCodecGlue(descriptor);
    return true;
  },
};

expose(api);
