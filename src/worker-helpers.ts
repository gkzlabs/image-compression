/**
 * Pure helper functions used by the compression Web Worker.
 *
 * Extracted from image-compression.worker.ts so they can be unit-tested
 * without spinning up a Worker context. The Worker imports these and
 * wraps them in the Comlink-exposed api object.
 *
 * No side effects on import — safe to use in any context.
 */

import type { ColorSpace } from './types';
import {
  createCanvas2D,
  decodeImageBitmap,
  DimensionSurfaceCache,
  fillBackground,
  fillBackgroundBehind,
} from './canvas-utils';
import type { ExifOrientation } from './exif';
import { shrinkToTargetSize } from './target-size';
import type { TargetSizeLadderOptions, TargetSizeLadderResult } from './target-size';

/**
 * Resize a File/Blob to fit within maxWidthOrHeight, preserving aspect ratio.
 * Uses OffscreenCanvas with high-quality smoothing.
 *
 * v0.10.2: Reverted from native `createImageBitmap(file, {resizeWidth})` to
 * OffscreenCanvas + `transferToImageBitmap()`. The async clone-based approach
 * (v0.10.0/v0.10.1) left the source bitmap alive past the GPU readback in
 * `convertToBlob`, triggering Chrome 149's "image source is detached" error.
 * `transferToImageBitmap()` is **synchronous** and **detaches the source
 * immediately**, eliminating the race condition.
 *
 * @param file Source image
 * @param maxWidthOrHeight Longest edge in pixels
 * @returns Resized bitmap + actual dimensions
 */
export async function resizeOffscreen(
  file: File | Blob,
  maxWidthOrHeight: number | undefined,
  colorSpace: ColorSpace = 'srgb',
): Promise<{ bitmap: ImageBitmap; width: number; height: number }> {
  const bitmap = await decodeImageBitmap(file, colorSpace);
  const { width: srcW, height: srcH } = bitmap;

  // v1.0.2: maxWidthOrHeight <= 0 means "no resize" (keep original size).
  // Without this guard, 0 would compute targetW=0 → new OffscreenCanvas(0,0)
  // → transferToImageBitmap() throws "ImageBitmap construction failed" and
  // the whole cascade falls through to server-fallback.
  // v2.0.0: `undefined` also means no resize (the library no longer defaults
  // to 2048). Only an explicit positive number triggers a downscale.
  if (
    maxWidthOrHeight === undefined ||
    maxWidthOrHeight <= 0 ||
    (srcW <= maxWidthOrHeight && srcH <= maxWidthOrHeight)
  ) {
    return { bitmap, width: srcW, height: srcH };
  }

  const ratio = srcW / srcH;
  let targetW: number;
  let targetH: number;
  if (srcW >= srcH) {
    targetW = Math.min(maxWidthOrHeight, srcW);
    targetH = Math.round(targetW / ratio);
  } else {
    targetH = Math.min(maxWidthOrHeight, srcH);
    targetW = Math.round(targetH * ratio);
  }

  // v1.1.0: MULTI-STEP downscale. Downscaling a large image in ONE draw
  // (e.g. 4000px → 2048px) discards high-frequency detail — each pixel
  // averages a huge source area and edges alias. Downscaling in ~50% steps
  // with high-quality smoothing preserves noticeably more detail/edge
  // definition (standard practice in image editors; same trick Sharp uses).
  // Cost: 1-2 extra canvas draws only when a real downscale is needed.
  // v1.1.0 fix: clamp rounded-to-0 targets (extreme aspect ratios) to 1px —
  // downscaleInSteps itself also clamps, this keeps the returned width/height
  // consistent with what the caller reports.
  targetW = Math.max(1, Math.round(targetW));
  targetH = Math.max(1, Math.round(targetH));
  const resized = downscaleInSteps(bitmap, targetW, targetH, colorSpace);

  // Release the original bitmap (no longer needed)
  bitmap.close();

  // Convert canvas back to ImageBitmap for next steps.
  // transferToImageBitmap() is sync and detaches the canvas backing
  // — the new bitmap is independent of the canvas.
  const outCanvas = resized.canvas as unknown as OffscreenCanvas;
  const finalBitmap = outCanvas.transferToImageBitmap();
  return { bitmap: finalBitmap, width: targetW, height: targetH };
}

/**
 * v1.1.0: Downscale a bitmap to target dimensions in ~50% steps.
 *
 * Why steps: single-shot downscaling averages too many source pixels per
 * output pixel and loses edge definition. Halving repeatedly keeps each
 * draw's scale factor ≤ 2×, which is the classic "quality downscale"
 * technique (Sharp, ImageMagick's "filter: triangle cascade", Photoshop).
 *
 * The intermediate canvases are drawn with `imageSmoothingQuality: 'high'`.
 * Returns the LAST canvas (at target dims) — the caller owns it and decides
 * whether to transferToImageBitmap() (worker) or draw it further (main).
 *
 * @param bitmap Source bitmap (must remain open; caller closes it)
 * @param targetW Target width
 * @param targetH Target height
 */
export function downscaleInSteps(
  bitmap: ImageBitmap,
  targetW: number,
  targetH: number,
  colorSpace: ColorSpace = 'srgb',
): { canvas: OffscreenCanvas; width: number; height: number } {
  // v1.1.0: NEVER allow a 0 (or NaN/negative) target dimension. A 0 target
  // makes the halving loop below spin forever: Math.round(1/2) === 1 in JS,
  // so curW stalls at 1 and `curW > 0` stays true → infinite loop (reachable
  // via `width: 0` options or extreme aspect ratios like 24576×3, where
  // Math.round(2048 / 8192) rounds to 0). Clamp to ≥ 1px — a 1px edge is a
  // valid, decodable output; an infinite loop is not.
  if (!Number.isFinite(targetW) || targetW < 1) targetW = 1;
  if (!Number.isFinite(targetH) || targetH < 1) targetH = 1;
  targetW = Math.round(targetW);
  targetH = Math.round(targetH);

  let curW = bitmap.width;
  let curH = bitmap.height;
  let source: CanvasImageSource = bitmap as unknown as CanvasImageSource;
  let canvas = new OffscreenCanvas(curW, curH);

  while (curW > targetW * 2 || curH > targetH * 2) {
    // Halve (at most), keeping aspect ratio
    const nextW = Math.max(targetW, Math.round(curW / 2));
    const nextH = Math.max(targetH, Math.round(curH / 2));
    const stepPair = createCanvas2D(nextW, nextH, colorSpace, { willReadFrequently: false });
    const stepCtx = stepPair.ctx;
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(source, 0, 0, nextW, nextH);
    source = stepPair.canvas as unknown as CanvasImageSource;
    canvas = stepPair.canvas as OffscreenCanvas;
    curW = nextW;
    curH = nextH;
  }

  // Final draw to exact target dims (usually a ≤2× step from here)
  if (curW !== targetW || curH !== targetH) {
    const finalPair = createCanvas2D(targetW, targetH, colorSpace, { willReadFrequently: false });
    const finalCtx = finalPair.ctx;
    if (finalCtx) {
      finalCtx.imageSmoothingEnabled = true;
      finalCtx.imageSmoothingQuality = 'high';
      finalCtx.drawImage(source, 0, 0, targetW, targetH);
      canvas = finalPair.canvas as OffscreenCanvas;
    }
  }

  return { canvas, width: targetW, height: targetH };
}

/**
 * Apply EXIF orientation transform to a bitmap. Creates a NEW bitmap with
 * the rotated/flipped pixels and the correct width/height.
 *
 * EXIF orientation values (per spec):
 *   1 = Horizontal (normal)              — no transform
 *   2 = Mirror horizontal                 — flip X
 *   3 = Rotate 180°                       — rotate 180
 *   4 = Mirror vertical                   — flip Y
 *   5 = Mirror horizontal + rotate 270° CW — transpose
 *   6 = Rotate 90° CW                     — rotate 90 CW (most common on phones)
 *   7 = Mirror horizontal + rotate 90° CW — transverse
 *   8 = Rotate 270° CW (90° CCW)          — rotate 90 CCW
 *
 * Returns the original bitmap unchanged for orientation 1 (common case).
 *
 * v0.10.2: Reverted to **synchronous** function with `transferToImageBitmap()`.
 * The async version (v0.10.0+) used `await createImageBitmap(canvas)` which
 * kept the source bitmap alive past Chrome 149's GPU readback, triggering
 * "image source is detached" errors in the subsequent `convertToBlob` step.
 *
 * Why we need this: when re-encoding via Canvas, the EXIF metadata is
 * stripped — including the orientation tag. The output image would appear
 * sideways without this transform. We rotate the actual pixels so the
 * output is correctly oriented without needing EXIF.
 */
export function applyExifOrientation(
  bitmap: ImageBitmap,
  orientation: ExifOrientation,
  colorSpace: ColorSpace = 'srgb',
): { bitmap: ImageBitmap; width: number; height: number } {
  // Fast path: no rotation needed
  if (orientation === 1 || orientation < 1 || orientation > 8) {
    return { bitmap, width: bitmap.width, height: bitmap.height };
  }

  // For orientations 5-8, width and height are swapped
  const swap = orientation >= 5;
  const w = swap ? bitmap.height : bitmap.width;
  const h = swap ? bitmap.width : bitmap.height;

  const { canvas: exifCanvas, ctx } = createCanvas2D(w, h, colorSpace);
  const canvas = exifCanvas as OffscreenCanvas;
  if (!ctx) {
    throw new Error('OffscreenCanvas 2d context unavailable for orientation');
  }

  // Fill background black (handles areas not covered by rotated bitmap)
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);

  // Move origin to center of the new canvas for easier rotation math.
  // This makes the draw at the end simply offset by -half dimensions.
  ctx.translate(w / 2, h / 2);

  // Apply rotation/flip per EXIF spec.
  // Canvas Y axis points down, so positive angle is clockwise visually.
  switch (orientation) {
    case 2: // Mirror horizontal (flip X)
      ctx.scale(-1, 1);
      break;
    case 3: // Rotate 180°
      ctx.rotate(Math.PI);
      break;
    case 4: // Mirror vertical (flip Y)
      ctx.scale(1, -1);
      break;
    case 5: // Transpose: rotate 270° CW + flip H
      ctx.rotate(-Math.PI / 2);
      ctx.scale(1, -1);
      break;
    case 6: // Rotate 90° CW
      ctx.rotate(Math.PI / 2);
      break;
    case 7: // Transverse: rotate 90° CW + flip H
      ctx.rotate(Math.PI / 2);
      ctx.scale(-1, 1);
      break;
    case 8: // Rotate 270° CW (= 90° CCW)
      ctx.rotate(-Math.PI / 2);
      break;
  }

  // Draw the bitmap centered on the transformed origin
  ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);

  // transferToImageBitmap() is sync and detaches the canvas backing.
  // The new bitmap is independent of the source, eliminating the
  // Chrome 149 "image source is detached" race.
  const transformed = canvas.transferToImageBitmap();
  return { bitmap: transformed, width: w, height: h };
}

/**
 * Encode a bitmap to a Blob using OffscreenCanvas.convertToBlob.
 * Hardware-accelerated in modern browsers.
 *
 * v0.10.3: Re-added `try/finally` as a **safety net** for guaranteed bitmap
 * cleanup. The race-condition root cause was fixed in v0.10.2 by reverting
 * the upstream helpers to sync + `transferToImageBitmap()` (which detaches
 * the source bitmap synchronously, so it's already gone by the next await).
 * The `try/finally` here is **defensive, not a race-condition workaround**:
 *   - Closes the source bitmap even if `convertToBlob` throws (GPU OOM,
 *     context loss, etc.) — prevents resource leak in the Worker.
 *   - Safe to call even on an already-closed bitmap (no-op in spec).
 *   - Sync code in a Worker is fine — it doesn't block the main thread.
 *
 * This is the only viable encoding path for JPEG/WebP/PNG/AVIF (browser-dependent):
 * - WebCodecs VideoEncoder is for *video* codecs (VP8/VP9/AV1), not still images.
 * - For HEIC encode, browsers don't support it natively — would need WASM (heic2any).
 * - Canvas convertToBlob uses the browser's built-in encoder (libjpeg/libwebp/HW),
 *   which is hardware-accelerated and the most efficient option for stills.
 *
 * @param bitmap Source bitmap
 * @param format MIME type ('image/jpeg', 'image/webp', 'image/png')
 * @param quality 0..1 (used for JPEG/WebP)
 */
/** v2.1.0: optional encoder override (custom codec) for an OffscreenCanvas surface. */
export type OffscreenBlobEncoder = (
  canvas: OffscreenCanvas,
  width: number,
  height: number,
  quality: number,
) => Promise<Blob>;

export async function encodeViaOffscreenCanvas(
  bitmap: ImageBitmap,
  format: string,
  quality: number,
  /** v1.3.3: unsharp-mask strength applied before encoding (skip for PNG). */
  sharpen?: number,
  /** v1.6.0: canvas color space (resolved by the caller — never throws here). */
  colorSpace: ColorSpace = 'srgb',
  /** v1.6.0: background fill for opaque output formats (JPEG only). */
  backgroundColor?: string,
  /** v2.1.0: custom codec encoder (overrides canvas.convertToBlob). */
  encodeCanvas?: OffscreenBlobEncoder,
): Promise<Blob> {
  const { width, height } = bitmap;
  const { canvas: offscreen, ctx } = createCanvas2D(width, height, colorSpace);
  const canvas = offscreen as OffscreenCanvas;
  if (!ctx) {
    throw new Error('OffscreenCanvas 2d context unavailable for encode');
  }
  // Sync drawImage is safe — source bitmap is still alive at this point.
  // v0.10.2 already detached it via transferToImageBitmap() in upstream
  // helpers (resizeOffscreen/applyExifOrientation/applyTransforms). The
  // returned bitmap from those is a fresh, detached bitmap — convertToBlob
  // reads pixels immediately and the bitmap is safe to release AFTER the
  // await resolves, not during it.
  //
  // v0.10.5: REMOVED the try/finally that called bitmap.close() — that
  // "safety net" was THE BUG. finally blocks run when the try block is left,
  // INCLUDING during await suspension. Closing the bitmap before
  // convertToBlob completes its GPU readback is exactly what triggers
  // Chrome 149's "image source is detached" error. The caller in worker.ts
  // closes the bitmap after the encode returns (see worker.ts compress()).
  // v1.6.0: fill the background BEFORE drawing so transparent pixels in the
  // source end up composited over the requested color (JPEG only).
  fillBackground(ctx, width, height, format, backgroundColor);
  ctx.drawImage(bitmap, 0, 0);
  // v1.3.3: optional post-resize sharpening, in the Worker (was main-thread
  // only). Runs on the pixels just drawn at final size, before encoding.
  if (sharpen !== undefined && sharpen > 0) {
    sharpenInPlace(ctx, sharpen, width, height, colorSpace);
  }
  return encodeCanvas
    ? await encodeCanvas(canvas, width, height, quality)
    : await canvas.convertToBlob({ type: format, quality });
}

/**
 * Check whether the browser can actually ENCODE a given image format.
 *
 * Not all browsers support all output formats:
 * - `image/avif` encode — Chrome 130+, Firefox (2024+); Safari does NOT
 *   support AVIF encoding yet (decode only, via ImageDecoder).
 * - `image/webp` encode — all modern browsers (Safari 16.4+).
 *
 * Detection: encode a tiny 1x1 canvas to the requested format and verify
 * the resulting blob's type actually matches. Browsers that don't support
 * the format silently fall back to PNG (canvas.toBlob spec behavior), so
 * checking `blob.type === format` is the reliable probe.
 *
 * @param format MIME type to test ('image/avif', 'image/webp', 'image/jpeg', 'image/png')
 * @returns true if the browser encodes to the requested type
 */
export async function canEncodeFormat(format: string): Promise<boolean> {
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1, 1);
    const blob = await canvas.convertToBlob({ type: format, quality: 0.5 });
    return blob.type === format;
  } catch {
    return false;
  }
}

/**
 * Resolve a requested output format to one the browser can actually encode.
 * Falls back down the ladder: avif → webp → jpeg (jpeg is universally
 * supported by every canvas implementation).
 *
 * @param requested The format the caller asked for
 * @returns A format the browser can encode (never 'image/avif' if unsupported)
 */
export async function resolveEncodeFormat(
  requested: string,
): Promise<string> {
  if (await canEncodeFormat(requested)) return requested;
  const ladder = ['image/webp', 'image/jpeg'];
  for (const candidate of ladder) {
    if (candidate !== requested && (await canEncodeFormat(candidate))) {
      return candidate;
    }
  }
  return 'image/jpeg';
}

/**
 * Try to decode HEIC via ImageDecoder.
 * Returns null if browser doesn't support it.
 *
 * iOS Safari has native ImageDecoder support for HEIC. Other browsers
 * (Chrome/Edge/Firefox) return null — caller should fall back to
 * server-side decoding or use a WASM-based decoder (heic2any).
 */
/**
 * Try to decode a HEIC file using the native ImageDecoder (WebCodecs API).
 *
 * **Defense-in-depth** — the service also has `tryDecodeHEICLazy()` which
 * runs FIRST in the cascade and tries heic2any (WASM) as a fallback. This
 * worker-side decoder runs only when:
 *   1. The file is HEIC
 *   2. The service's main-thread decode failed (returned null)
 *   3. The user did NOT set `forcePath` (so the cascade proceeds)
 *   4. A worker path is being attempted
 *
 * In modern Chrome (149+), both paths succeed. In Safari, the main-thread
 * path succeeds. In older browsers, the cascade falls through to server-fallback.
 *
 * If you reach here, the main-thread decode already failed — this is the last
 * chance to decode HEIC client-side before the cascade gives up.
 */
export async function tryDecodeHEIC(
  file: File | Blob,
  colorSpace: ColorSpace = 'srgb',
): Promise<ImageBitmap | null> {
  if (typeof ImageDecoder === 'undefined') return null;
  try {
    const supported = await ImageDecoder.isTypeSupported('image/heic');
    if (!supported) return null;
    const buffer = await file.arrayBuffer();
    const decoder = new ImageDecoder({ data: buffer, type: 'image/heic' });
    const { image } = await decoder.decode();
    decoder.close();
    const bitmap = await decodeImageBitmap(image as unknown as ImageBitmapSource, colorSpace);
    return bitmap;
  } catch {
    return null;
  }
}

/**
 * v1.3.3: Decode a HEIC/HEIF file to a bitmap INSIDE the Worker.
 *
 * Chain (first success wins):
 *   1. native `ImageDecoder` (Chrome 94+ on macOS 11+/Win 11/Android 12+)
 *   2. a decoder module at `decoderUrl` — the `window.__IC_HEIC2ANY_URL` hatch,
 *      forwarded by the service as `options.__heic2anyUrl` because a Worker
 *      cannot read the page's globals
 *   3. the bare `heic2any` specifier (bundler-resolved, optional peer)
 *
 * Both module paths use plain runtime dynamic `import()` — no `eval`, no
 * `new Function`, so no CSP `'unsafe-eval'` requirement (see SECURITY.md).
 *
 * Moving this into the Worker keeps the WASM decoder (the slowest stage) off
 * the UI thread; the main thread only pre-decodes when no Worker path is
 * available (see `ImageCompression.heicDecodedByWorker`).
 *
 * @returns the decoded bitmap, or null when nothing could decode it
 */
export async function decodeHeicBitmap(
  file: File | Blob,
  decoderUrl?: string,
  colorSpace: ColorSpace = 'srgb',
): Promise<ImageBitmap | null> {
  const native = await tryDecodeHEIC(file, colorSpace);
  if (native) return native;

  // 1. A decoder the page already installed as a global (UMD/IIFE <script> tag).
  //    Checked before any import so we never spend a failed import attempt on it.
  const preinstalled = (globalThis as { heic2any?: unknown }).heic2any;
  if (typeof preinstalled === 'function') {
    const viaGlobal = await runHeic2any(preinstalled as Heic2anyLike, file, colorSpace);
    if (viaGlobal) return viaGlobal;
  }

  // 2. The forwarded hatch URL (a decoder module loaded at runtime).
  const url = decoderUrl ?? (globalThis as { __IC_HEIC2ANY_URL?: string }).__IC_HEIC2ANY_URL;
  if (url) {
    const viaHatch = await loadAndRun(() => import(/* @vite-ignore */ url), file, colorSpace);
    if (viaHatch) return viaHatch;
  }

  // 3. Bare specifier (bundler-resolved optional peer).
  //
  // The specifier is passed through a variable on purpose: an unresolved LITERAL
  // `import('heic2any')` is tolerated by Vite/Rollup in the main bundle (it is a
  // declared optional peer) but NOT when the same file is bundled as a WORKER
  // entry — `vite build` fails with `Rollup failed to resolve import "heic2any"`
  // while bundling dist/worker.js (verified against the five examples). With a
  // variable specifier no bundler tries to resolve it; in a browser this path
  // simply yields nothing and the hatch/native paths remain (see
  // docs/BROWSER_COMPAT.md).
  const bareSpecifier = 'heic2any';
  return await loadAndRun(() => import(/* @vite-ignore */ bareSpecifier), file, colorSpace);
}

type Heic2anyLike = (opts: { blob: Blob; toType: string }) => Promise<Blob | Blob[]>;

/** Run a heic2any-shaped decoder and turn its blob into a bitmap. */
async function runHeic2any(
  decoder: Heic2anyLike,
  file: File | Blob,
  colorSpace: ColorSpace = 'srgb',
): Promise<ImageBitmap | null> {
  try {
    const result = await decoder({ blob: file, toType: 'image/jpeg' });
    const blob = Array.isArray(result) ? result[0] : result;
    if (!(blob instanceof Blob) || blob.size === 0) return null;
    return await decodeImageBitmap(blob, colorSpace);
  } catch {
    return null;
  }
}

/**
 * Import a decoder module and run it. Accepts the three shapes the library
 * supports: `mod.default`, the module object itself, or a global that the
 * module installed as a side effect.
 */
async function loadAndRun(
  load: () => Promise<unknown>,
  file: File | Blob,
  colorSpace: ColorSpace = 'srgb',
): Promise<ImageBitmap | null> {
  try {
    const mod = (await load()) as { default?: unknown };
    const candidate = mod?.default ?? mod;
    if (typeof candidate !== 'function') {
      const sideEffect = (globalThis as { heic2any?: unknown }).heic2any;
      if (typeof sideEffect !== 'function') return null;
      return await runHeic2any(sideEffect as Heic2anyLike, file, colorSpace);
    }
    return await runHeic2any(candidate as Heic2anyLike, file, colorSpace);
  } catch {
    return null;
  }
}

/**
 * Apply manual rotation and/or mirroring to an image bitmap.
 *
 * Used when the caller wants to override EXIF auto-rotation or apply
 * additional transforms (e.g., rotate a vertical photo 90° for landscape).
 *
 * NOTE (v0.10.8): Restored from v0.10.6 — safe because v0.10.7's worker.ts
 * no longer calls applyTransforms (detach root cause was worker URL loading
 * context, fixed via `new URL(path, document.baseURI).href` in main.ts).
 * These functions are now used by service.ts **main-thread path only**,
 * which never hits the Chrome module-worker bitmap detach race.
 *
 * @param bitmap  Source image
 * @param rotate  Rotation in degrees clockwise (0 | 90 | 180 | 270)
 * @param mirror  Optional mirror ('horizontal' or 'vertical') applied AFTER rotation
 * @returns New bitmap with transforms applied
 */
export function applyRotation(
  bitmap: ImageBitmap,
  rotate: 0 | 90 | 180 | 270 = 0,
  mirror?: 'horizontal' | 'vertical',
  colorSpace: ColorSpace = 'srgb',
): { bitmap: ImageBitmap; width: number; height: number } {
  // Fast path: no rotation, no mirror → return as-is
  if (rotate === 0 && !mirror) {
    return { bitmap, width: bitmap.width, height: bitmap.height };
  }

  // 90° and 270° rotations swap dimensions
  const swap = rotate === 90 || rotate === 270;
  const dstW = swap ? bitmap.height : bitmap.width;
  const dstH = swap ? bitmap.width : bitmap.height;

  const { canvas: rotationCanvas, ctx } = createCanvas2D(dstW, dstH, colorSpace);
  const canvas = rotationCanvas as OffscreenCanvas;
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable for rotation');

  ctx.translate(dstW / 2, dstH / 2);
  if (rotate !== 0) ctx.rotate((rotate * Math.PI) / 180);
  if (mirror === 'horizontal') ctx.scale(-1, 1);
  else if (mirror === 'vertical') ctx.scale(1, -1);
  ctx.translate(-bitmap.width / 2, -bitmap.height / 2);
  ctx.drawImage(bitmap, 0, 0);

  return {
    bitmap: canvas.transferToImageBitmap(),
    width: dstW,
    height: dstH,
  };
}

/**
 * Resize an image bitmap to exact target dimensions (no aspect-ratio lock).
 *
 * Used by applyTransforms when the caller explicitly requests a non-preserving
 * resize (i.e., width AND height both specified independently).
 *
 * @param bitmap  Source image
 * @param width   Target width in pixels
 * @param height  Target height in pixels
 * @returns New bitmap resized to exact dimensions
 */
export function resizeExact(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  colorSpace: ColorSpace = 'srgb',
): { bitmap: ImageBitmap; width: number; height: number } {
  if (width === bitmap.width && height === bitmap.height) {
    return { bitmap, width, height };
  }

  const { canvas: resizeCanvas, ctx } = createCanvas2D(width, height, colorSpace);
  const canvas = resizeCanvas as OffscreenCanvas;
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable for resize');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);

  return {
    bitmap: canvas.transferToImageBitmap(),
    width,
    height,
  };
}

/**
 * Apply arbitrary transform pipeline: rotation + mirror + resize.
 *
 * Composes `applyRotation` and `resizeExact` into one optimized step that
 * avoids intermediate OffscreenCanvas allocations when possible. Used by the
 * main-thread `service.ts` path to handle user-specified `fileType`,
 * `rotate`, `mirror`, and exact `width`/`height` options.
 *
 * NOTE (v0.10.8): Restored from v0.10.6. Worker path no longer calls this
 * function (worker.ts reverts to v0.5.7 structure). Only main-thread code
 * invokes applyTransforms.
 *
 * @param bitmap  Source image
 * @param opts    Transform options (rotate, mirror, exact width/height)
 * @returns New bitmap with all transforms applied in single draw
 */
export function applyTransforms(
  bitmap: ImageBitmap,
  opts: {
    rotate?: 0 | 90 | 180 | 270;
    mirror?: 'horizontal' | 'vertical';
    width?: number;
    height?: number;
  } = {},
  colorSpace: ColorSpace = 'srgb',
): { bitmap: ImageBitmap; width: number; height: number } {
  const rotate = opts.rotate ?? 0;
  const mirror = opts.mirror;
  const exactW = opts.width;
  const exactH = opts.height;

  const hasRotation = rotate !== 0 || !!mirror;
  const hasExactResize = exactW !== undefined && exactH !== undefined;
  const needsTransform = hasRotation || hasExactResize;

  // Fast path: nothing to do
  if (!needsTransform) {
    return { bitmap, width: bitmap.width, height: bitmap.height };
  }

  // 1. Compute target dimensions
  //    Rotation swaps dims; then user may override with exact width/height.
  const swap = rotate === 90 || rotate === 270;
  const srcW = bitmap.width;
  const srcH = bitmap.height;
  const afterRotateW = swap ? srcH : srcW;
  const afterRotateH = swap ? srcW : srcH;

  const finalW = hasExactResize ? exactW! : afterRotateW;
  const finalH = hasExactResize ? exactH! : afterRotateH;

  // 2. Create canvas with final dimensions
  const { canvas: transformsCanvas, ctx } = createCanvas2D(finalW, finalH, colorSpace);
  const canvas = transformsCanvas as OffscreenCanvas;
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable for transforms');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // 3. Apply all transforms in single draw
  ctx.translate(finalW / 2, finalH / 2);
  if (rotate !== 0) ctx.rotate((rotate * Math.PI) / 180);
  if (mirror === 'horizontal') ctx.scale(-1, 1);
  else if (mirror === 'vertical') ctx.scale(1, -1);
  ctx.translate(-srcW / 2, -srcH / 2);
  ctx.drawImage(bitmap, 0, 0);

  return {
    bitmap: canvas.transferToImageBitmap(),
    width: finalW,
    height: finalH,
  };
}

/**
 * v1.1.0: Apply a light unsharp-mask style sharpen to a bitmap.
 *
 * Technique (cheap, canvas-only — no WASM):
 *   1. Draw source onto a small canvas (the "blurred" approximation comes
 *      from a box blur: draw at half size then scale back up with low
 *      smoothing — a practical 2-tap approximation of a gaussian).
 *   2. Difference between original and blurred = edge detail.
 *   3. Add `strength × difference` back to the original.
 *
 * All steps are canvas drawImage/composite ops — no pixel loops, so it's
 * fast (getImageData/putImageData only where the compositor can't express
 * the operation).
 *
 * @param source Source bitmap (drawn, not closed)
 * @param strength 0..1 (0.2 subtle, 0.5 noticeable, 1 strong)
 * @param width Target width
 * @param height Target height
 * @returns New canvas at (width, height) with sharpening applied
 */
export function applySharpen(
  source: CanvasImageSource,
  strength: number,
  width: number,
  height: number,
  colorSpace: ColorSpace = 'srgb',
): HTMLCanvasElement {
  // 1. Source canvas at final dims
  // Use OffscreenCanvas (not document.createElement) — consistent with the
  // rest of worker-helpers, and works in both Worker + happy-dom test env
  // (vitest polyfills OffscreenCanvas to @napi-rs/canvas).
  const basePair = createCanvas2D(width, height, colorSpace);
  const base = basePair.canvas;
  const baseCtx = basePair.ctx;
  if (!baseCtx) {
    throw new Error('OffscreenCanvas 2d context unavailable for sharpen');
  }
  baseCtx.imageSmoothingEnabled = true;
  baseCtx.imageSmoothingQuality = 'high';
  baseCtx.drawImage(source, 0, 0, width, height);

  // 2. Blur pass: draw at 1/4 size → scale back up with low smoothing.
  // This is a cheap box-blur approximation that survives the next step.
  // (Canvas has no native gaussian blur; `filter: blur()` exists in modern
  // browsers but is slow per-pixel. The 2-tap downsample/upsample trick is
  // the classic fast alternative and direction-independent.)
  const smallW = Math.max(1, Math.round(width / 4));
  const smallH = Math.max(1, Math.round(height / 4));
  const smallPair = createCanvas2D(smallW, smallH, colorSpace);
  const small = smallPair.canvas;
  const smallCtx = smallPair.ctx;
  if (!smallCtx) {
    throw new Error('OffscreenCanvas 2d context unavailable for sharpen');
  }
  smallCtx.imageSmoothingEnabled = true;
  smallCtx.imageSmoothingQuality = 'medium';
  smallCtx.drawImage(base, 0, 0, smallW, smallH);

  const blurPair = createCanvas2D(width, height, colorSpace);
  const blur = blurPair.canvas;
  const blurCtx = blurPair.ctx;
  if (!blurCtx) {
    throw new Error('OffscreenCanvas 2d context unavailable for sharpen');
  }
  blurCtx.imageSmoothingEnabled = true;
  blurCtx.imageSmoothingQuality = 'low';
  blurCtx.drawImage(small, 0, 0, width, height);

  // 3. Difference = |original − blurred|. Using 'difference' composite.
  const diffPair = createCanvas2D(width, height, colorSpace);
  const diff = diffPair.canvas;
  const diffCtx = diffPair.ctx;
  if (diffCtx) {
    diffCtx.drawImage(base, 0, 0);
    diffCtx.globalCompositeOperation = 'difference';
    diffCtx.drawImage(blur, 0, 0);
  }

  // 4. Add back scaled: result = original + strength × difference
  const outPair = createCanvas2D(width, height, colorSpace);
  const out = outPair.canvas;
  const outCtx = outPair.ctx;
  if (!outCtx) {
    throw new Error('OffscreenCanvas 2d context unavailable for sharpen');
  }
  outCtx.drawImage(base, 0, 0);
  outCtx.globalAlpha = Math.min(1, Math.max(0, strength));
  outCtx.globalCompositeOperation = 'lighter'; // additive → brighten edges
  outCtx.drawImage(diff, 0, 0);

  // Return as whatever the caller draws with. In the browser this is an
  // OffscreenCanvas (drawable by both OffscreenCanvas and main canvas ctx);
  // cast to HTMLCanvasElement for API compatibility with the return type.
  return out as unknown as HTMLCanvasElement;
}

/**
 * v1.3.3: Apply the same unsharp mask to pixels ALREADY drawn on `ctx`, in place.
 *
 * Extracted so every Worker encode path (plain encode, transformed encode, and
 * each target-size ladder step) can sharpen the exact pixels it is about to
 * encode, without allocating a second full-size canvas per ladder step and
 * without duplicating the mask math (it delegates to `applySharpen`).
 *
 * Callers must skip this for lossless PNG output — sharpening lossless pixels
 * just wastes CPU and inflates the file for no visual gain.
 */
export function sharpenInPlace(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  strength: number,
  width: number,
  height: number,
  colorSpace: ColorSpace = 'srgb',
): void {
  if (!(strength > 0)) return;
  const sharpened = applySharpen(ctx.canvas as unknown as CanvasImageSource, strength, width, height, colorSpace);
  ctx.save();
  // 'copy' replaces the pixels instead of blending the mask on top (a plain
  // drawImage with source-over would double the original luminance).
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(sharpened as unknown as CanvasImageSource, 0, 0, width, height);
  ctx.restore();
}

export type { ExifOrientation } from './exif';
export { readExifOrientation } from './exif';

/**
 * v1.2.0: Encode with manual transforms (rotate/mirror/exact-resize) in a
 * SINGLE draw, then convertToBlob — the same Chrome-149-safe pattern that
 * `applyTransformsIfRequested` uses on the main thread.
 *
 * Why single-draw: the long detach history (v0.10.x) showed that chaining
 * `transferToImageBitmap` between resize → rotate → encode triggers Chrome
 * 149's "image source is detached". Here we draw the source ONCE onto the
 * final encode OffscreenCanvas under a ctx transform (translate→rotate→scale),
 * then convertToBlob directly. No intermediate transfer, no chained bitmaps —
 * the source stays open through the encode and the caller closes it.
 *
 * @param source Source bitmap (not closed here — caller owns lifetime)
 * @param format Output MIME type
 * @param quality 0..1
 * @param opts Transform options (rotate/mirror/width/height/keepAspectRatio/maxWidthOrHeight)
 * @returns { blob, width, height } at the FINAL (post-transform) dimensions
 */
export async function encodeOffscreenWithTransforms(
  source: ImageBitmap,
  format: string,
  quality: number,
  opts: {
    maxWidthOrHeight?: number;
    rotate?: 0 | 90 | 180 | 270;
    mirror?: 'horizontal' | 'vertical';
    width?: number;
    height?: number;
    keepAspectRatio?: boolean;
    /** v1.3.3: unsharp-mask strength applied to the drawn pixels before encoding. */
    sharpen?: number;
    /** v1.6.0: resolved canvas color space. */
    colorSpace?: ColorSpace;
    /** v1.6.0: background fill for JPEG output. */
    backgroundColor?: string;
  },
  /** v2.1.0: custom codec encoder (overrides canvas.convertToBlob). */
  encodeCanvas?: OffscreenBlobEncoder,
): Promise<{ blob: Blob; width: number; height: number }> {
  const srcW = source.width;
  const srcH = source.height;
  const rotate = opts.rotate ?? 0;
  const mirror = opts.mirror;
  const swap = rotate === 90 || rotate === 270;

  // Dimensions AFTER rotation (before resize), so rotate+resize compose correctly.
  const baseW = swap ? srcH : srcW;
  const baseH = swap ? srcW : srcH;

  // Resolve final target dims: exact (width/height/keepAspectRatio) wins over
  // maxWidthOrHeight. Mirrors the logic in applyTransformsIfRequested + canvas-main.
  let finalW = baseW;
  let finalH = baseH;
  const hasW = opts.width !== undefined;
  const hasH = opts.height !== undefined;
  if (hasW && hasH) {
    if (opts.keepAspectRatio) {
      const ratio = baseW / baseH;
      if (opts.width! / opts.height! > ratio) {
        finalH = opts.height!;
        finalW = Math.max(1, Math.round(opts.height! * ratio));
      } else {
        finalW = opts.width!;
        finalH = Math.max(1, Math.round(opts.width! / ratio));
      }
    } else {
      finalW = opts.width!;
      finalH = opts.height!;
    }
  } else if (hasW) {
    finalW = opts.width!;
    finalH = Math.max(1, Math.round((opts.width! * baseH) / baseW));
  } else if (hasH) {
    finalH = opts.height!;
    finalW = Math.max(1, Math.round((opts.height! * baseW) / baseH));
  } else {
    const maxEdge = opts.maxWidthOrHeight;
    if (maxEdge !== undefined && maxEdge > 0 && (baseW > maxEdge || baseH > maxEdge)) {
      if (baseW >= baseH) {
        finalW = maxEdge;
        finalH = Math.max(1, Math.round((maxEdge * baseH) / baseW));
      } else {
        finalH = maxEdge;
        finalW = Math.max(1, Math.round((maxEdge * baseW) / baseH));
      }
    }
  }
  finalW = Math.max(1, Math.round(finalW));
  finalH = Math.max(1, Math.round(finalH));

  // Single draw with transform math — no transferToImageBitmap chain.
  // Order (all relative to the canvas center): rotate → mirror → scale → draw.
  // Shared with the target-size ladder via drawTransformed() so a maxSizeMB
  // re-encode can never silently drop the rotation (see drawTransformed).
  const cs = opts.colorSpace ?? 'srgb';
  const { canvas: transformCanvas, ctx } = createCanvas2D(finalW, finalH, cs);
  const canvas = transformCanvas as OffscreenCanvas;
  if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable for transformed encode');
  fillBackground(ctx, finalW, finalH, format, opts.backgroundColor);
  drawTransformed(ctx, source, finalW, finalH, { rotate, mirror });
  // v1.3.3: sharpen the transformed pixels before encoding (PNG is skipped by
  // the caller — see worker.ts, matching the main-thread canvas-main rule).
  if (opts.sharpen !== undefined && opts.sharpen > 0) {
    sharpenInPlace(ctx, opts.sharpen, finalW, finalH, cs);
  }

  const blob = encodeCanvas
    ? await encodeCanvas(canvas, finalW, finalH, quality)
    : await canvas.convertToBlob({ type: format, quality });
  return { blob, width: finalW, height: finalH };
}

/**
 * Single-draw transform primitive shared by every worker encode path.
 *
 * Draws `source` onto `ctx` (already sized targetW×targetH) applying
 * rotate → mirror → scale, centered. Extracted so the plain transform encode
 * and the target-size ladder cannot drift apart: they MUST use identical math,
 * otherwise a `maxSizeMB` re-encode silently drops rotate/mirror (that was the
 * v1.3.0 bug — the ladder drew the untransformed bitmap).
 *
 * The scale factor maps the post-rotation footprint (baseW×baseH) onto the
 * requested box, so the same helper works for the initial encode and for each
 * ladder step (which shrinks both dimensions proportionally).
 */
export function drawTransformed(
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
  source: ImageBitmap,
  targetW: number,
  targetH: number,
  opts: { rotate?: 0 | 90 | 180 | 270; mirror?: 'horizontal' | 'vertical' },
): void {
  const srcW = source.width;
  const srcH = source.height;
  const rotate = opts.rotate ?? 0;
  const mirror = opts.mirror;
  const swap = rotate === 90 || rotate === 270;
  const baseW = swap ? srcH : srcW;
  const baseH = swap ? srcW : srcH;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  ctx.translate(targetW / 2, targetH / 2);
  if (rotate !== 0) ctx.rotate((rotate * Math.PI) / 180);
  if (mirror === 'horizontal') ctx.scale(-1, 1);
  else if (mirror === 'vertical') ctx.scale(1, -1);
  ctx.scale(targetW / baseW, targetH / baseH);
  ctx.drawImage(source, -srcW / 2, -srcH / 2);
  ctx.restore();
}

/**
 * v1.3.0: Encode a bitmap to a target size IN THE WORKER via OffscreenCanvas,
 * using the shared canvas-agnostic `shrinkToTargetSize` ladder. This keeps
 * `maxSizeMB` re-encode OFF the main thread (no UI jank) on devices that have
 * a Worker, while devices without a Worker still use the main-thread
 * `reachTargetSize` fallback (which uses the same ladder helper + toBlob).
 *
 * @param source Source bitmap (not closed here — caller owns lifecycle)
 * @param format Output MIME type
 * @param quality Base quality (the ladder never raises above this)
 * @param maxMB  Target max size in megabytes
 * @param width  Source width to ladder from
 * @param height Source height to ladder from
 * @param transform Optional rotate/mirror to re-apply on EVERY ladder step.
 *   Required whenever the caller pre-transformed the image: without it the
 *   ladder re-encodes the raw bitmap and the rotation is silently lost
 *   (fixed — see CHANGELOG [Unreleased]; the ladder used to always draw the
 *   source unrotated, which broke `rotate`/`mirror` + `maxSizeMB` together).
 * @param ladder v1.4.0: strict-mode floors (`targetSizeStrict` / `minQuality` /
 *   `minDimension`). Omit for the historical ladder.
 * @return Shrunk blob + dimensions + the quality/scale actually used and whether
 *   the budget was met, or null if no encode produced a blob.
 */
export async function encodeWithTargetSize(
  source: ImageBitmap,
  format: string,
  quality: number,
  maxMB: number,
  width: number,
  height: number,
  transform?: {
    rotate?: 0 | 90 | 180 | 270;
    mirror?: 'horizontal' | 'vertical';
    /** v1.3.3: unsharp-mask strength re-applied on EVERY ladder step. */
    sharpen?: number;
    /** v1.6.0: resolved canvas color space re-applied on every ladder step. */
    colorSpace?: ColorSpace;
    /** v1.6.0: background fill for JPEG re-applied on every ladder step. */
    backgroundColor?: string;
  },
  ladder?: TargetSizeLadderOptions,
  /** v2.0.1 perf: blob already encoded at (width×height, baseQuality) — reused as probe #1. */
  initialBlob?: Blob,
  /** v2.1.0: custom codec encoder (overrides canvas.convertToBlob). */
  encodeCanvas?: OffscreenBlobEncoder,
): Promise<TargetSizeLadderResult | null> {
  const targetBytes = maxMB * 1024 * 1024;
  const useTransform = transform !== undefined && (transform.rotate !== undefined || transform.mirror !== undefined);
  const sharpen = transform?.sharpen;
  const cs = transform?.colorSpace ?? 'srgb';
  const backgroundColor = transform?.backgroundColor;
  // v1.6.2: prepare the (resize + transform + sharpen + background) surface
  // ONCE per dimension; the quality binary search only re-encodes that canvas.
  const surfaceCache = new DimensionSurfaceCache<OffscreenCanvas>(
    (w, h, opts) => {
      const { canvas: stepCanvas, ctx } = createCanvas2D(w, h, opts.colorSpace);
      const canvas = stepCanvas as OffscreenCanvas;
      if (!ctx) throw new Error('No 2D context');
      if (useTransform) {
        drawTransformed(ctx, source, w, h, transform);
      } else {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, w, h);
      }
      // v1.3.3: `maxSizeMB` re-encodes from the raw source bitmap, so the
      // sharpen must be re-applied — now once per dimension (not per probe).
      // v1.6.2 order: sharpen the alpha-carrying pixels first, then composite
      // the background BEHIND them (destination-over) so a JPEG background
      // never bleeds into the unsharp mask around transparent edges.
      if (opts.sharpen !== undefined && opts.sharpen > 0) {
        sharpenInPlace(ctx, opts.sharpen, w, h, opts.colorSpace);
      }
      fillBackgroundBehind(ctx, w, h, opts.mimeType, opts.backgroundColor);
      return canvas;
    },
    (canvas, mimeType, q) =>
      encodeCanvas
        ? encodeCanvas(canvas, canvas.width, canvas.height, q)
        : canvas.convertToBlob({ type: mimeType, quality: q }),
  );
  try {
    return await shrinkToTargetSize(
      source,
      width,
      height,
      format,
      quality,
      targetBytes,
      (w, h, q) =>
        surfaceCache.encodeAt(w, h, q, {
          mimeType: format,
          colorSpace: cs,
          sharpen,
          backgroundColor,
        }),
      ladder,
      initialBlob,
    );
  } finally {
    surfaceCache.dispose();
  }
}

