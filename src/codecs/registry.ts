/**
 * v2.1.0 — Pluggable codec registry (decoder + encoder descriptors).
 *
 * Core stays zero-dependency: codec implementations are supplied by callers
 * through `CompressionOptions.codecs`. A codec can run on the main thread
 * (plain `decode`/`encode` functions) or inside the existing WorkerPool using
 * a `WorkerCodecDescriptor` (the `@gkzlabs/image-codecs` contract).
 */

export type CodecExecution = 'worker' | 'main';

/** Anything a worker WASM loader can turn into a module (mirrors image-codecs). */
export type CodecWasmSource =
  | string
  | URL
  | Response
  | ArrayBuffer
  | ArrayBufferView
  | WebAssembly.Module;

/**
 * Data-only descriptor for a WASM codec run in a WorkerPool slot.
 *
 * Everything in this object must survive `postMessage` structured clone —
 * no functions, no class instances, no GPU handles. `wasmModule` (compiled
 * once on the main thread) and `wasmUrl` (fallback when Module cloning throws
 * `DataCloneError`) carry the binary; `glueUrl` is an absolute module-worker
 * same-origin URL (no `blob:`/`data:`).
 */
export interface WorkerCodecDescriptor<TOptions = Record<string, unknown>> {
  /** Stable cache key, e.g. `gkzlabs:avif`. */
  readonly id: string;
  readonly kind: 'encoder' | 'decoder';
  readonly mimeTypes: readonly string[];
  /** Absolute importable ES module URL of the codec glue (module workers only). */
  readonly glueUrl: string;
  /** Export name to call in the glue module (e.g. `encode_avif` or `encodeAvif`). */
  readonly entryExport: string;
  /** Pre-compiled main-thread module shared with every WorkerPool slot. */
  readonly wasmModule?: WebAssembly.Module;
  /** Fallback absolute URL of the .wasm binary if Module cloning is unavailable. */
  readonly wasmUrl?: string;
  /** JSON-serializable default codec options. */
  readonly defaultOptions?: TOptions;

  // ---- Backward-compatible metadata for @gkzlabs/image-codecs descriptors ----
  readonly format?: string;
  readonly mimeType?: string | null;
  readonly entry?: string;
  readonly guard?: string;
  readonly signature?: readonly string[];
  readonly options?: TOptions;
  /** Legacy wasm source (URL/bytes/Module); normalized to wasmUrl/wasmModule. */
  readonly wasm?: CodecWasmSource;
}

/** Options passed to an `ImageEncoderCodec` on every encode. */
export interface ImageCodecEncodeOptions {
  /** 0..1 quality (the core/library convention). */
  quality: number;
  effort?: number;
  lossless?: boolean;
  [key: string]: unknown;
}

/** Raw RGBA8 pixels returned by a main-thread decoder codec. */
export interface ImageCodecDecodedRgba {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export type ImageCodecDecodeResult = ImageBitmap | ImageCodecDecodedRgba;

export interface ImageDecoderCodec {
  id: string;
  /** MIME types this decoder handles (e.g. `['image/heic', 'image/heif']`). */
  mimeTypes: readonly string[];
  /** Default `'worker'`; without a workerDescriptor the decode falls back to main. */
  execution?: CodecExecution;
  decode(input: Uint8Array, mimeType: string): Promise<ImageCodecDecodeResult>;
  /** Optional WASM descriptor for worker-pool execution. */
  workerDescriptor?: WorkerCodecDescriptor;
}

export interface ImageEncoderCodec {
  id: string;
  /** Output MIME type this encoder produces (e.g. `'image/avif'`). */
  mimeType: string;
  /** Default `'worker'`; without a workerDescriptor the encode falls back to main. */
  execution?: CodecExecution;
  encode(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    options: ImageCodecEncodeOptions,
  ): Promise<Uint8Array>;
  /** Optional WASM descriptor for worker-pool execution. */
  workerDescriptor?: WorkerCodecDescriptor;
}

export type ImageCodec = ImageDecoderCodec | ImageEncoderCodec;

/**
 * Structural WebGPU accelerator contract (compatible with
 * `@gkzlabs/image-codecs/webgpu`'s `WebGpuAccelerator`). Kept structural so the
 * core never imports the optional peer at runtime.
 */
export interface WebGpuAccelerator {
  readonly available: boolean;
  readonly limits?: {maxDimension: number; maxBufferSize: number} | null;
  dispose(): void;
  __runSteps?: (
    image: {rgba: Uint8Array; width: number; height: number},
    steps: readonly unknown[],
  ) => Promise<unknown>;
}

export function isDecoderCodec(codec: ImageCodec): codec is ImageDecoderCodec {
  return Array.isArray((codec as ImageDecoderCodec).mimeTypes);
}

export function isEncoderCodec(codec: ImageCodec): codec is ImageEncoderCodec {
  return typeof (codec as ImageEncoderCodec).mimeType === 'string';
}

/** A codec can run in a Worker only when it has a worker descriptor and did not opt out. */
export function canRunCodecInWorker(
  codec: ImageDecoderCodec | ImageEncoderCodec,
): boolean {
  return codec.execution !== 'main' && codec.workerDescriptor !== undefined;
}

/** First registered encoder whose MIME type matches (case-insensitive). */
export function findEncoderCodec(
  codecs: readonly ImageCodec[] | undefined,
  mimeType: string,
): ImageEncoderCodec | undefined {
  if (!codecs?.length) return undefined;
  const wanted = mimeType.toLowerCase();
  for (const codec of codecs) {
    if (isEncoderCodec(codec) && codec.mimeType.toLowerCase() === wanted) return codec;
  }
  return undefined;
}

/** First registered decoder handling the given MIME type (case-insensitive). */
export function findDecoderCodec(
  codecs: readonly ImageCodec[] | undefined,
  mimeType: string,
): ImageDecoderCodec | undefined {
  if (!codecs?.length) return undefined;
  const wanted = mimeType.toLowerCase();
  for (const codec of codecs) {
    if (
      isDecoderCodec(codec) &&
      codec.mimeTypes.some((m) => m.toLowerCase() === wanted)
    ) {
      return codec;
    }
  }
  return undefined;
}

const HEIC_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs',
]);

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * Magic-byte sniffing for formats that codecs register by MIME:
 * HEIC/HEIF (`ftyp` brands) and JPEG XL (codestream / container signature).
 * Returns candidate MIME types in preference order.
 */
export function sniffImageMimeCandidates(bytes: Uint8Array): string[] {
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (HEIC_BRANDS.has(brand)) return ['image/heic', 'image/heif'];
    if (brand === 'mif1' || brand === 'msf1') return ['image/heif', 'image/heic'];
  }
  // JPEG XL: bare codestream or ISOBMFF container signature
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) return ['image/jxl'];
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x0c &&
    ascii(bytes, 4, 8) === 'JXL '
  ) {
    return ['image/jxl'];
  }
  return [];
}

/**
 * Resolve a registered decoder for `file` using the declared MIME type first,
 * then magic bytes (so `.heic` files with an empty `File.type` still match).
 */
export async function resolveDecoderCodec(
  codecs: readonly ImageCodec[] | undefined,
  file: Blob,
): Promise<{codec: ImageDecoderCodec; mimeType: string} | null> {
  if (!codecs?.length) return null;
  const decoders = codecs.filter(isDecoderCodec);
  if (decoders.length === 0) return null;

  const declared = (file.type || '').toLowerCase();
  if (declared) {
    for (const codec of decoders) {
      const match = codec.mimeTypes.find((m) => m.toLowerCase() === declared);
      if (match) return { codec, mimeType: match.toLowerCase() };
    }
  }

  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  for (const candidate of sniffImageMimeCandidates(head)) {
    const codec = decoders.find((c) =>
      c.mimeTypes.some((m) => m.toLowerCase() === candidate),
    );
    if (codec) return { codec, mimeType: candidate };
  }
  return null;
}
