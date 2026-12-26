/**
 * First-party adapter subpath: `@gkzlabs/image-compression/codecs/gkzlabs`.
 *
 * Wraps `@gkzlabs/image-codecs@^0.6.1` encoders + worker descriptors as core
 * `ImageEncoderCodec`s. Optional peer: importing this subpath requires
 * `@gkzlabs/image-codecs` to be installed by the caller.
 */
import type {AvifCallOptions} from '@gkzlabs/image-codecs/avif';
import type {JpegCallOptions} from '@gkzlabs/image-codecs/jpeg';
import type {PngCallOptions} from '@gkzlabs/image-codecs/png';
import type {WebGpuAcceleratorOptions} from '@gkzlabs/image-codecs/webgpu';
import {DISPOSE_SYMBOL, type MaybeDisposable} from '../disposable';
import type {
  ImageCodecEncodeOptions,
  ImageEncoderCodec,
  WebGpuAccelerator,
  WorkerCodecDescriptor,
} from './registry';
import {resolveCodecUrl} from './worker-descriptor';

export interface GkzCodecsOptions {
  avif?: boolean | AvifCallOptions;
  png?: boolean | PngCallOptions;
  jpeg?: boolean | JpegCallOptions;
  /** Opt into the WebGPU accelerator (probes first; falls back to WASM when unavailable). */
  webgpu?: boolean | WebGpuAcceleratorOptions;
}

export type GkzCodecs = {
  codecs: ImageEncoderCodec[];
  accelerator?: WebGpuAccelerator;
  dispose(): void;
} & MaybeDisposable;

interface RawDescriptor {
  glueUrl: string | URL;
  wasm: string | URL | WebAssembly.Module | ArrayBuffer | ArrayBufferView | Response;
  entry: string;
  guard: string;
  signature: readonly string[];
  options: unknown;
  format?: string;
  mimeType?: string | null;
}

/** Convert an image-codecs descriptor into the core data-only contract. */
function toCoreDescriptor(
  raw: RawDescriptor,
  id: string,
  mimeTypes: string[],
): WorkerCodecDescriptor {
  const wasm = raw.wasm;
  const wasmUrl =
    typeof wasm === 'string' || (typeof URL !== 'undefined' && wasm instanceof URL)
      ? resolveCodecUrl(wasm)
      : undefined;
  const options = (raw.options ?? {}) as Record<string, unknown>;
  return {
    id,
    kind: 'encoder',
    mimeTypes,
    glueUrl: resolveCodecUrl(raw.glueUrl),
    entryExport: raw.entry,
    ...(wasmUrl ? {wasmUrl} : {}),
    ...(typeof WebAssembly !== 'undefined' && wasm instanceof WebAssembly.Module
      ? {wasmModule: wasm}
      : !wasmUrl
        ? {wasm: wasm as WorkerCodecDescriptor['wasm']}
        : {}),
    defaultOptions: options,
    format: raw.format,
    mimeType: raw.mimeType,
    entry: raw.entry,
    guard: raw.guard,
    signature: raw.signature,
    options,
  };
}

function gkzEncodeOptions(
  format: 'avif' | 'png' | 'jpeg',
  base: Record<string, unknown>,
  runtime: ImageCodecEncodeOptions,
): Record<string, unknown> {
  const {quality, effort, lossless, ...rest} = runtime;
  const options: Record<string, unknown> = {...base, ...rest};
  if (format === 'avif' || format === 'jpeg') {
    if (typeof quality === 'number') {
      options['quality'] = Math.min(100, Math.max(1, Math.round(quality * 100)));
    }
    if (format === 'avif' && typeof effort === 'number') {
      options['speed'] = Math.min(10, Math.max(1, Math.round(effort)));
    }
  }
  if (format === 'png' && lossless === false && options['colors'] === undefined) {
    options['colors'] = 256;
  }
  return options;
}

function baseOptions<T extends object>(value: boolean | T | undefined): T | null {
  if (value === false) return null;
  return value && typeof value === 'object' ? ({...value} as T) : ({} as T);
}

/**
 * Build ready-to-use codecs for `compress()` / `compressAll()` / `compressAll$()`.
 *
 * ```ts
 * const {codecs, accelerator, dispose} = await createGkzCodecs({webgpu: true});
 * const res = await svc.compress(file, {format: 'image/avif', codecs});
 * dispose();
 * ```
 */
export async function createGkzCodecs(options: GkzCodecsOptions = {}): Promise<GkzCodecs> {
  const codecs: ImageEncoderCodec[] = [];

  const avif = baseOptions<AvifCallOptions>(options.avif);
  if (avif) {
    const {avifCodec, encodeAvif} = await import('@gkzlabs/image-codecs/avif');
    const descriptor = toCoreDescriptor(
      avifCodec(avif) as unknown as RawDescriptor,
      'gkzlabs:avif',
      ['image/avif'],
    );
    const base = avif as unknown as Record<string, unknown>;
    codecs.push({
      id: 'gkzlabs-avif',
      mimeType: 'image/avif',
      execution: 'worker',
      workerDescriptor: descriptor,
      encode: (rgba, width, height, runtime) =>
        encodeAvif({rgba, width, height}, gkzEncodeOptions('avif', base, runtime) as AvifCallOptions),
    });
  }

  const jpeg = baseOptions<JpegCallOptions>(options.jpeg);
  if (jpeg) {
    const {jpegCodec, encodeJpeg} = await import('@gkzlabs/image-codecs/jpeg');
    const raw = jpegCodec(jpeg) as unknown as RawDescriptor;
    const rawOptions = (raw.options ?? {}) as Record<string, unknown>;
    const descriptor = toCoreDescriptor(
      {...raw, options: {...rawOptions, chroma444: rawOptions['chromaSubsampling'] === '4:4:4'}},
      'gkzlabs:jpeg',
      ['image/jpeg'],
    );
    const base = jpeg as unknown as Record<string, unknown>;
    codecs.push({
      id: 'gkzlabs-jpeg',
      mimeType: 'image/jpeg',
      execution: 'worker',
      workerDescriptor: descriptor,
      encode: (rgba, width, height, runtime) =>
        encodeJpeg({rgba, width, height}, gkzEncodeOptions('jpeg', base, runtime) as JpegCallOptions),
    });
  }

  const png = baseOptions<PngCallOptions>(options.png);
  if (png) {
    const {pngCodec, encodePng} = await import('@gkzlabs/image-codecs/png');
    const descriptor = toCoreDescriptor(
      pngCodec(png) as unknown as RawDescriptor,
      'gkzlabs:png',
      ['image/png'],
    );
    const base = png as unknown as Record<string, unknown>;
    codecs.push({
      id: 'gkzlabs-png',
      mimeType: 'image/png',
      execution: 'worker',
      workerDescriptor: descriptor,
      encode: (rgba, width, height, runtime) =>
        encodePng({rgba, width, height}, gkzEncodeOptions('png', base, runtime) as PngCallOptions),
    });
  }

  let accelerator: WebGpuAccelerator | undefined;
  if (options.webgpu) {
    const gpuOptions: WebGpuAcceleratorOptions =
      typeof options.webgpu === 'object' ? {...options.webgpu} : {};
    const rejectFallbackAdapter = gpuOptions.rejectFallbackAdapter ?? true;
    try {
      const {createWebGpuAccelerator, probeWebGpu} = await import(
        '@gkzlabs/image-codecs/webgpu'
      );
      const probe = await probeWebGpu({rejectFallbackAdapter});
      if (probe.supported) {
        accelerator = (await createWebGpuAccelerator({
          ...gpuOptions,
          rejectFallbackAdapter,
        })) as unknown as WebGpuAccelerator;
      }
    } catch {
      // WebGPU probe/creation is best-effort — codecs still run via WASM.
    }
  }

  const result = {
    codecs,
    ...(accelerator ? {accelerator} : {}),
    dispose() {
      accelerator?.dispose();
    },
  };
  // Explicit Resource Management: `using gkz = await createGkzCodecs(...)`.
  Object.defineProperty(result, DISPOSE_SYMBOL, {
    value: () => accelerator?.dispose(),
    configurable: true,
    writable: true,
  });
  return result as GkzCodecs;
}
