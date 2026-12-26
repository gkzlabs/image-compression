/**
 * @gkzlabs/image-compression
 *
 * Framework-agnostic image compression for the browser. Pure web APIs only.
 * Works with any framework (Angular, React, Vue, Svelte) or vanilla JS.
 *
 * @example
 * ```ts
 * import { ImageCompression } from '@gkzlabs/image-compression';
 *
 * const svc = new ImageCompression();
 * const result = await svc.compress(file, { quality: 0.85 });
 * // result.file, result.path, result.tier, etc.
 *
 * // Or streaming
 * for await (const evt of compress$(file, options, svc)) {
 *   // progress events + final result
 * }
 * ```
 */

// ============================================================================
// Public API
// ============================================================================

// Main service class (Promise-based)
export { ImageCompression } from './service';
export { tryDecodeHEICLazy, resolveWorker } from './service';

// Streaming functions (AsyncIterable-based)
export { compress$, compressAll$ } from './stream';
export type { CompressStreamEvent, CompressAllStreamEvent, BatchProgress } from './stream';

// v1.3.3: responsive <picture> output (AVIF/WebP + JPEG fallback in one call).
export { toPictureSet } from './picture';
export type { PictureSet, PictureSource } from './picture';

// v1.6.0: stateless helpers (shared ImageCompression instance) + animated guard.
export {
  compressImage,
  compressImage as compress,
  compressImagesSettled,
  disposeSharedCompression,
} from './stateless';
export { isAnimatedImage, isAnimatedImageBytes } from './image-header';

// Types
export type {
  CompressionPath,
  OutputFormat,
  DeviceTier,
  CompressionStage,
  CompressionProgress,
  CompressionOptions,
  CompressionResult,
  DeviceCapabilities,
  ImageCompressionConfig,
  ImageWorkerApi,
  CompressionErrorCode,
  BatchItemResult,
  AnimatedHandling,
  ColorSpace,
} from './types';

// v2.1.0: pluggable codec registry — types + selection helpers
export type {
  CodecExecution,
  CodecWasmSource,
  WorkerCodecDescriptor,
  ImageCodecEncodeOptions,
  ImageCodecDecodedRgba,
  ImageCodecDecodeResult,
  ImageDecoderCodec,
  ImageEncoderCodec,
  ImageCodec,
  WebGpuAccelerator,
} from './codecs/registry';
export {
  isDecoderCodec,
  isEncoderCodec,
  canRunCodecInWorker,
  findDecoderCodec,
  findEncoderCodec,
  sniffImageMimeCandidates,
  resolveDecoderCodec,
} from './codecs/registry';

// Error class
export { CompressionError } from './types';

// Type guards
export { isCompressionResult, isBatchResult } from './types';

// Utility functions
export { detectCapabilities, calculateTier } from './capabilities';
export { readExifOrientation } from './exif';
// v1.5.0: read declared dimensions from a file header (no decode) — used by the
// `maxPixels` decompression-bomb guard, exported for callers who want the same
// check before handing a file to the library.
export { readImageDimensions } from './image-header';
export type { ImageDimensions } from './image-header';
export { extensionForMimeType } from './types';
export {
  applyExifOrientation,
  applyRotation,
  resizeExact,
  applyTransforms,
  canEncodeFormat,
  resolveEncodeFormat,
} from './worker-helpers';
// NOTE (maintenance): `resizeExact` and `applyTransforms` are exported and
// kept for public API/backward compatibility, but the runtime code paths
// no longer call them directly — `service.ts` applies transforms inline
// (executeCanvasMainPath / applyTransformsIfRequested, which draw onto the
// encode canvas directly for Chrome-149-safety). Before removing either,
// confirm no external consumer relies on them (check examples + wrapper).
