# @gkzlabs/image-compression

[![npm version](https://img.shields.io/npm/v/@gkzlabs/image-compression)](https://www.npmjs.com/package/@gkzlabs/image-compression)
[![npm downloads](https://img.shields.io/npm/dm/@gkzlabs/image-compression)](https://www.npmjs.com/package/@gkzlabs/image-compression)
[![Bundle Size](https://img.shields.io/bundlephobia/minzip/@gkzlabs/image-compression)](https://bundlephobia.com/package/@gkzlabs/image-compression)
[![CI](https://img.shields.io/github/actions/workflow/status/gkzlabs/image-compression/ci.yml?branch=main&label=CI)](https://github.com/gkzlabs/image-compression/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](https://github.com/gkzlabs/image-compression/blob/main/LICENSE)

Framework-agnostic image compression for the browser. Pure web APIs (WebCodecs, OffscreenCanvas, Worker Pool), zero runtime dependencies, opt-in pluggable WASM codecs for universal device coverage, and ESM + CJS with TypeScript types.

```ts
import { ImageCompression } from '@gkzlabs/image-compression';

const result = await new ImageCompression().compress(file, { maxWidthOrHeight: 2048, quality: 0.85 });
// → { file, compressedSize, width, height, mimeType, path, ... }
```

[Live demo](https://compress.gkz.info) · [Framework examples](https://gkzlabs.github.io/image-compression/) · [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api)

## Features

The library picks the fastest native encoder the browser offers and falls back cleanly—with opt-in pluggable codecs when you need formats the browser cannot handle natively:

```
[codec-worker / codec-main (opt-in)] → webcodecs-worker → offscreen-worker → canvas-main → server-fallback
```

| | |
|---|---|
| **Size** | Main bundle 17.8 kB brotlied, Worker 5.4 kB brotlied (< 6 KB gzip), zero runtime dependencies |
| **Speed** | Hardware-accelerated WebCodecs decode/encode inside a tier-sized Web Worker pool with surface caching and Transferable buffers — no main-thread jank |
| **Predictable size** | `maxSizeMB` uses log-linear quality search followed by a dimension ladder until the output fits; `targetSizeStrict` continues until the budget is met. Outcome is machine-readable (`targetMet`, `outputQuality`, `outputScale`) |
| **Formats** | WebP / JPEG / PNG / AVIF output with automatic fallback; HEIC decode (native `ImageDecoder` or optional WASM); opt-in pluggable decoder/encoder registry (`codecs`) for universal device support |
| **Safety** | Decompression-bomb guard (`maxPixels`, header-only), `AbortSignal` cancellation (in-flight and queued), stable `CompressionError` codes, animated-image handling |
| **API** | Promise class and native `AsyncIterable` streams, bounded batch concurrency, `compressAllSettled`, stateless helpers, `using` disposal, responsive `<picture>` helper |
| **Image controls** | Multi-step downscale, `sharpen`, `qualityBoost`, Display P3 opt-in, JPEG `backgroundColor`, EXIF auto-rotation, manual rotate, mirror, exact resize |
| **Runtime** | Works with any framework — Angular, React, Vue, Svelte, vanilla JS. No RxJS or framework dependency |

## Installation

```bash
npm install @gkzlabs/image-compression
```

Or from GitHub:

```bash
npm install git+ssh://git@github.com/gkzlabs/image-compression.git
```

### Production notes

| Topic | Requirement |
|---|---|
| **Vite / Webpack 5** | No configuration. The bundler emits the worker as a separate chunk. |
| **Angular CLI** | Copy `dist/worker.js` into your assets (or set `window.__IC_WORKER_URL`). See [Bundler compatibility](https://github.com/gkzlabs/image-compression/blob/main/docs/BROWSER_COMPAT.md#worker-resolution-per-bundler-verified). |
| **Rollup / esbuild (plain)** | Set `window.__IC_WORKER_URL` to a hosted copy of `dist/worker.js`. A worker that fails to load falls back to `canvas-main`; it never hangs. |
| **SSR (Next.js, Nuxt, SvelteKit)** | Importing the package is side-effect free. Call `compress()` in the browser only (event handler, effect, or client-only dynamic import). |
| **CSP** | The worker is same-origin — never a `blob:` or `eval` URL. Allow `worker-src 'self'`. Optional WASM pluggable codecs (`@gkzlabs/image-codecs`, `libheif-js`) need `'wasm-unsafe-eval'` and same-origin `glueUrl`/`wasmUrl`. HEIC via `heic2any` 0.0.4 also calls `new Function` (`'unsafe-eval'`); native HEIC decode needs nothing. |
| **Node** | Node ≥ 18 is needed for tooling only. Image processing runs in the browser. |

## Quick start

### Basic compression

```ts
import { ImageCompression } from '@gkzlabs/image-compression';

const svc = new ImageCompression();
const result = await svc.compress(file, { quality: 0.85, maxWidthOrHeight: 2048 });

console.log(result.file.name);       // "photo.jpg"
console.log(result.compressedSize);  // bytes
console.log(result.path);            // "webcodecs-worker" | "offscreen-worker" | "codec-worker" | "canvas-main" | "codec-main" | "server-fallback"

svc.dispose(); // terminate idle and active workers
```

### Enforce a size budget

```ts
// ≤ 1 MB, highest quality that fits
const out = await svc.compress(file, { maxSizeMB: 1 });
if (!out.targetMet) console.warn('budget not met — smallest achievable returned');

// ≤ 1 MB, whatever it takes
const strict = await svc.compress(file, { maxSizeMB: 1, targetSizeStrict: true });
```

### Streaming progress

```ts
import { compress$ } from '@gkzlabs/image-compression';

for await (const evt of compress$(file, { quality: 0.85 }, svc)) {
  if ('percent' in evt) {
    console.log(`[${evt.percent}%] ${evt.stage}`);
  } else {
    console.log('Done:', evt.file.name);
  }
}
```

### Batch

```ts
// Uses the tier-sized WorkerPool (lazy-spawned, capped, auto-shrinking)
const results = await svc.compressAll(files, { maxSizeMB: 2, maxConcurrency: 4 });

// Per-file results, never rejects
import { compressImagesSettled } from '@gkzlabs/image-compression';
const settled = await compressImagesSettled(files);
```

## Pluggable codecs (HEIC, AVIF, Custom WASM)

v2.1.0 introduces an **opt-in, codec-agnostic registry** designed for **universal device and format coverage** — unlocking formats that native browser APIs do not support everywhere (such as in-browser AVIF encoding or HEIC decoding on non-Safari browsers).

> **Performance & resource trade-off (opt-in by design):**
> Native browser encoders (`webcodecs-worker`, `offscreen-worker`) are hardware-accelerated and remain the fastest, lowest-memory default for real-time uploads. Pluggable WASM encoders run in software on CPU, which can significantly increase encode latency and memory usage—especially on high-resolution images (2K/4K) or low-tier mobile devices.
> **Recommended practices when enabling pluggable codecs:**
> - **Enable only the formats you need** — e.g. register AVIF (and/or HEIC decode) while letting WebP, JPEG, and PNG stay on the fast native browser path.
> - **Reuse codec instances** — call `createGkzCodecs()` once per session and `dispose()` on teardown (never per compression) so WASM modules stay compiled and hydrated.
> - **Tune AVIF for interactive UIs** — WASM AVIF (`ravif`) is single-threaded per image (typically 2–10+ seconds on 2K+ photos). Use `speed: 8`, start `quality` around `0.70–0.75`, and cap `maxWidthOrHeight` (e.g. `1280`–`1920`), or use `compressAll()` to parallelize batches across the `WorkerPool`.

Pass `codecs` to `compress()` / `compressAll()` / `compressAll$()` or to `new ImageCompression({ codecs })`:

- **Encoders (`ImageEncoderCodec`)** take priority over the native browser encoder for a matching output format (selected by `format` — or its alias `outputType`). With a data-only `workerDescriptor`, encoding and `maxSizeMB` target-size ladders run entirely inside the `WorkerPool` (`path: 'codec-worker'`); without a descriptor, `encode()` runs on the main thread (`path: 'codec-main'`).
- **Decoders (`ImageDecoderCodec`)** are matched by MIME type + magic bytes (`ftypheic`, `ftypheix`, `ftypmif1`, JXL) before native `createImageBitmap` / `heic2any`. `execution: 'main'` decodes on the main thread and transfers an `ImageBitmap` into the `WorkerPool` zero-copy. `execution: 'worker'` runs in the `WorkerPool` **only when** a data-only `workerDescriptor` is attached; function-only codecs cannot be structured-cloned across `postMessage` and automatically fall back to the main thread.

> For CSP-strict pages, `glueUrl` and `wasmUrl` in a `WorkerCodecDescriptor` must be absolute same-origin URLs (no `blob:` or `data:`). The core worker loads glue modules via `import()` inside a module Worker.

### First-party adapter: `@gkzlabs/image-compression/codecs/gkzlabs`

Requires the optional peer dependency `@gkzlabs/image-codecs` (`^0.6.1 || ^1.0.0`):

```bash
npm install @gkzlabs/image-codecs
```

```ts
import { ImageCompression } from '@gkzlabs/image-compression';
import { createGkzCodecs } from '@gkzlabs/image-compression/codecs/gkzlabs';

// Create once and reuse across compressions; enable only the codecs you need.
const gkz = await createGkzCodecs({
  avif: { speed: 8 }, // faster interactive AVIF; omit png/jpeg to keep fast native encoders
  webgpu: true,       // optional; probes hardware WebGPU and auto-falls back when unavailable
});

const svc = new ImageCompression({
  codecs: gkz.codecs,
  accelerator: gkz.accelerator,
});

try {
  // `outputType` is an alias of `format`; both accept image/avif, image/png, image/jpeg, image/webp.
  const result = await svc.compress(file, {
    outputType: 'image/avif',
    quality: 0.72,
    maxWidthOrHeight: 1920,
    maxSizeMB: 0.5,
  });
} finally {
  svc.dispose();
  gkz.dispose(); // also supports `using gkz = await createGkzCodecs(...)`
}
```

The adapter returns `{ codecs, accelerator?, dispose() }` with data-only `workerDescriptor`s (absolute `glueUrl` / `wasmUrl`, shared `WebAssembly.Module` compiled once and re-hydrated per worker after idle teardown). The subpath lazy-loads only the formats you enable. `webgpu` calls `probeWebGpu()` first (default `rejectFallbackAdapter: true` to skip software renderers), runs pre-processing on the main thread, and falls back automatically when unavailable.

### HEIC decoder with `libheif-js` (WASM)

`libheif-js` runs in WASM. **To decode in parallel across the `WorkerPool`, attach a data-only `workerDescriptor`** pointing to a same-origin glue module. Without a descriptor, function-only codecs automatically run on the main thread even when `execution: 'worker'` is set:

```ts
import type { ImageDecoderCodec } from '@gkzlabs/image-compression';

/** Function-only HEIC/HEIF decoder — automatically falls back to main thread without a workerDescriptor. */
export function createLibheifDecoder(): ImageDecoderCodec {
  let decoderPromise: Promise<{ HeifDecoder: any }> | null = null;

  const getLibheif = () => {
    decoderPromise ??= import('libheif-js/wasm-bundle').then((m) =>
      typeof m.default === 'function' ? m.default() : m.default ?? m,
    );
    return decoderPromise;
  };

  return {
    id: 'libheif-js',
    mimeTypes: ['image/heic', 'image/heif'],
    execution: 'worker', // runs in WorkerPool only if a workerDescriptor is attached; otherwise main-thread fallback

    async decode(input: Uint8Array) {
      const { HeifDecoder } = await getLibheif();
      const decoder = new HeifDecoder();
      const images = decoder.decode(input);

      if (!images?.length) {
        throw new Error('Failed to decode HEIC image: no frames found');
      }

      const image = images[0];
      try {
        const width: number = image.get_width();
        const height: number = image.get_height();
        const data = new Uint8ClampedArray(width * height * 4);

        await new Promise<void>((resolve, reject) => {
          image.display({ data, width, height }, (displayData: unknown) => {
            if (!displayData) {
              reject(new Error('libheif-js failed to render RGBA frame'));
              return;
            }
            resolve();
          });
        });

        return { data, width, height };
      } finally {
        // Always release WASM memory
        for (const frame of images) frame.free?.();
      }
    },
  };
}
```

To execute a custom HEIC decoder inside the `WorkerPool`, wrap its WASM entry in a same-origin module (`workerDescriptor` with `kind: 'decoder'`, `glueUrl`, `entryExport`, and argument `signature`, e.g. `['bytes']`) returning `{ data, width, height }` or an `ImageBitmap`.

### HEIC decoder with `heic2any` (Main Thread)

`heic2any` depends on DOM/Canvas, so set `execution: 'main'` — the decoded `ImageBitmap` is transferred into the `WorkerPool` zero-copy:

```ts
import type { ImageDecoderCodec } from '@gkzlabs/image-compression';

export function createHeic2AnyDecoder(): ImageDecoderCodec {
  return {
    id: 'heic2any',
    mimeTypes: ['image/heic', 'image/heif'],
    execution: 'main', // required: heic2any depends on DOM/Canvas

    async decode(input: Uint8Array, mimeType: string): Promise<ImageBitmap> {
      const { default: heic2any } = await import('heic2any');
      const blob = new Blob([input as BlobPart], { type: mimeType || 'image/heic' });
      const converted = await heic2any({ blob, toType: 'image/png' });
      const outBlob = Array.isArray(converted) ? converted[0] : converted;
      return createImageBitmap(outBlob);
    },
  };
}
```

Combining a custom decoder and encoder:

```ts
import { compress } from '@gkzlabs/image-compression';
import { createGkzCodecs } from '@gkzlabs/image-compression/codecs/gkzlabs';

const gkz = await createGkzCodecs({ avif: { speed: 8 }, webgpu: true });
const heicDecoder = createHeic2AnyDecoder();

try {
  const result = await compress(heicFile, {
    maxSizeMB: 0.5,
    outputType: 'image/avif',
    quality: 0.72,
    codecs: [heicDecoder, ...gkz.codecs],
    accelerator: gkz.accelerator,
  });
} finally {
  gkz.dispose();
}
```

## Recipes

### Stateless helpers (shared service, idle workers shrink back to 0)

```ts
import { compressImage, disposeSharedCompression } from '@gkzlabs/image-compression';

const result = await compressImage(file, { quality: 0.85 });
disposeSharedCompression(); // optional
```

### Explicit resource management (TypeScript 5.2+, `lib: ESNext.Disposable`)

```ts
using svc = new ImageCompression();
using set = await toPictureSet(file); // revokes every object URL at scope exit
```

### Responsive `<picture>` in one call

```ts
import { toPictureSet } from '@gkzlabs/image-compression';

const set = await toPictureSet(file);
// set.html     → <picture> markup · set.fallback → JPEG/PNG last resort
// set.sources  → [{ type, url, bytes, width, height }] (best supported first)
document.body.insertAdjacentHTML('beforeend', set.html);
// when the markup is torn down:
set.revoke(); // revokes every object URL (idempotent)
```

Formats the browser cannot encode are skipped and never advertised. When an AVIF `ImageEncoderCodec` is registered via `codecs`, `toPictureSet()` automatically includes `<source type="image/avif">`.

### Animated images

```ts
import { isAnimatedImage } from '@gkzlabs/image-compression';

if (await isAnimatedImage(file)) {
  await svc.compress(file, { animatedHandling: 'passthrough' }); // or 'error' | 'first-frame' (default)
}
```

### Display P3 and JPEG background

```ts
const out = await svc.compress(alphaPng, {
  format: 'image/jpeg',
  colorSpace: 'display-p3',    // falls back to 'srgb'; read out.colorSpace
  backgroundColor: '#ffffff',  // opaque formats only; invalid → INVALID_OPTIONS
});
```

### Angular

Use `@gkzlabs/image-compression` directly — there is no separate wrapper package. Run `compress()` from a component method, an `effect`, or an async pipe; the service is zoneless-friendly (worker results resolve as plain promises).

```ts
import { Component } from '@angular/core';
import { ImageCompression, type CompressionResult } from '@gkzlabs/image-compression';

@Component({ selector: 'app-upload', template: '<input type="file" (change)="onFile($event)">' })
export class UploadComponent {
  private svc = new ImageCompression();

  async onFile(event: Event): Promise<CompressionResult> {
    const file = (event.target as HTMLInputElement).files![0];
    return this.svc.compress(file, { quality: 0.85 });
  }
}
```

A full Angular 22 example lives in [`examples/angular/`](https://github.com/gkzlabs/image-compression/tree/main/examples/angular/).

### Cancel an in-flight or queued compression

```ts
const controller = new AbortController();
svc.compress(file, { signal: controller.signal }).catch(err => {
  if (err.code === 'ABORTED') { /* cancelled */ }
});
controller.abort();
```

### Pre-flight dimension check (no decode)

```ts
import { readImageDimensions } from '@gkzlabs/image-compression';

// synchronous, header-only. Accepts the first 64 KB or the whole file.
const dims = readImageDimensions(new Uint8Array(await file.arrayBuffer()));
if (dims && dims.width * dims.height > 50_000_000) {
  throw new Error('image too large to decode safely');
}
```

## API

### `ImageCompression` class

```ts
new ImageCompression(config?: {
  maxWorkers?: number;                                    // override pool cap (default: tier-based, max 4)
  workerIdleTimeoutMs?: number;                           // terminate idle workers after ms (default: 10s–30s by tier)
  codecs?: readonly ImageCodec[];                         // default pluggable codecs for this instance (v2.1.0)
  accelerator?: WebGpuAccelerator;                        // optional WebGPU accelerator (v2.1.0)
});
```

| Method | Returns | Notes |
|---|---|---|
| `compress(file, options?)` | `Promise<CompressionResult>` | `file: File \| Blob` |
| `compressAll(files, options?, maxConcurrent?)` | `Promise<(CompressionResult \| null)[]>` | `null` entries only with `continueOnError: true` |
| `compressAllSettled(files, options?)` | `Promise<BatchItemResult[]>` | Per-file `ok \| error`, never rejects |
| `getCapabilities()` | `Promise<DeviceCapabilities>` | Lazy, cached across instances |
| `terminate()` / `dispose()` | `void` | Stops all pooled Web Workers (in-flight calls reject `ABORTED`) |

With `continueOnError: true`, failed files appear as `null` at their original index. With the default (`false`), the batch rejects on the first failure, so a resolved array never contains `null`.

### Streams

```ts
compress$(file, options, svc): AsyncIterable<CompressionProgress | CompressionResult>
compressAll$(files, options, maxConcurrency, svc): AsyncIterable<BatchProgress | CompressionResult[]>
```

### Stateless helpers

```ts
compressImage(file, options?)             // Promise<CompressionResult> (also exported as `compress`)
compressImagesSettled(files, options?)    // Promise<BatchItemResult[]>
disposeSharedCompression()                // void
```

### Utilities

```ts
import {
  detectCapabilities, calculateTier,
  readExifOrientation, readImageDimensions,
  extensionForMimeType,
  isAnimatedImage, isAnimatedImageBytes,
  isCompressionResult, isBatchResult,
  toPictureSet,
  // codec registry helpers (v2.1.0)
  isDecoderCodec, isEncoderCodec,
  canRunCodecInWorker, findDecoderCodec, findEncoderCodec,
  sniffImageMimeCandidates, resolveDecoderCodec,
  // low-level transform helpers
  applyExifOrientation, applyRotation, resizeExact, applyTransforms,
  canEncodeFormat, resolveEncodeFormat,
} from '@gkzlabs/image-compression';
```

Low-level transform helpers for custom pipelines:

```ts
import { applyRotation, resizeExact } from '@gkzlabs/image-compression';

const { bitmap, width, height } = applyRotation(bitmap, 90, 'horizontal');
const fit = resizeExact(bitmap, 800);              // width only
const fit2 = resizeExact(bitmap, undefined, 600);  // height only
const box = resizeExact(bitmap, 200, 200, true);   // fit-within
```

### Types and error class

```ts
import type {
  ImageCompressionConfig, CompressionOptions, CompressionResult,
  CompressionProgress, CompressionErrorCode, DeviceCapabilities,
  CompressionPath, OutputFormat, DeviceTier, CompressionStage, ImageWorkerApi,
  BatchItemResult, AnimatedHandling, ColorSpace,
  ImageDecoderCodec, ImageEncoderCodec, ImageCodec, WorkerCodecDescriptor,
  CodecExecution, CodecWasmSource, ImageCodecEncodeOptions,
  ImageCodecDecodedRgba, ImageCodecDecodeResult, WebGpuAccelerator,
  CompressStreamEvent, CompressAllStreamEvent, BatchProgress,
  PictureSet, PictureSource, ImageDimensions,
} from '@gkzlabs/image-compression';
import { CompressionError } from '@gkzlabs/image-compression';
```

### Transform order

```
1. Decode               (custom ImageDecoderCodec → native ImageDecoder / createImageBitmap)
2. EXIF auto-rotation   (unless rotate is explicitly set)
3. Manual rotate        (rotate: 90 | 180 | 270)
4. Mirror               (mirror: 'horizontal' | 'vertical')
5. Resize               (width / height / maxWidthOrHeight, multi-step halving)
6. Sharpen + background (optional; WebGPU pre-processing when accelerator is provided)
7. Encode               (custom ImageEncoderCodec → WebP | JPEG | PNG | AVIF)
```

## Options

`compress(file, options)` accepts:

| Option | Type | Default | Description |
|---|---|---|---|
| `maxWidthOrHeight` | `number` | — (no limit) | Fit-within-box resize (longest edge). Omit or set `≤ 0` to keep original dimensions |
| `width` / `height` | `number` | — | Exact target size; overrides `maxWidthOrHeight`. One set → the other keeps aspect ratio |
| `keepAspectRatio` | `boolean` | `false` | With both `width` + `height`: fit-within instead of stretching |
| `quality` | `number` | `0.85` | JPEG / WebP / AVIF quality, `0..1` |
| `format` | `'image/jpeg' \| 'image/webp' \| 'image/png' \| 'image/avif'` | `'image/jpeg'` | Output format |
| `outputType` | same as `format` | — | v2.1.0 alias for `format` |
| `codecs` | `(ImageDecoderCodec \| ImageEncoderCodec)[]` | — | v2.1.0 opt-in pluggable codecs (matched by MIME / magic bytes; encoders win over native) |
| `accelerator` | `WebGpuAccelerator` | — | v2.1.0 optional WebGPU pre-processing (main thread only, auto-fallback) |
| `maxSizeMB` | `number` | — | Target maximum output size. Log-linear quality search, then dimension ladder |
| `targetSizeStrict` | `boolean` | `false` | Keep shrinking past the default floors until the budget is met (≤64 probes) |
| `minQuality` | `number` | `0.2` (`0.05` strict) | Lowest quality the `maxSizeMB` ladder may probe |
| `minDimension` | `number` | `64` | Dimension floor (px, longest edge) in strict mode |
| `rotate` | `0 \| 90 \| 180 \| 270` | — | Manual rotation CW; `0` disables EXIF auto-rotation |
| `mirror` | `'horizontal' \| 'vertical'` | — | Flip after rotation |
| `sharpen` | `number` | `0` | Post-resize unsharp mask, `0..1` (ignored for lossless PNG) |
| `qualityBoost` | `boolean` | `false` | Map `quality` up +0.1 for WebP/AVIF. Photos get sharper at similar size; low-detail content may grow |
| `maxPixels` | `number` | — | Refuse inputs whose header width × height exceeds this (throws `FILE_TOO_LARGE`, no decode) |
| `colorSpace` | `'srgb' \| 'display-p3'` | `'srgb'` | Canvas color space; falls back to `srgb` when unsupported |
| `backgroundColor` | `string` | — | CSS color behind transparency — JPEG only. Invalid → `INVALID_OPTIONS` |
| `animatedHandling` | `'first-frame' \| 'passthrough' \| 'error'` | `'first-frame'` | Behaviour for GIF, APNG and animated WebP |
| `passThroughUnderBytes` | `number` | — | Return the original untouched if it is already under this size **and** already in the target format |
| `continueOnError` | `boolean` | `false` | `compressAll()` only: failures become `null` instead of rejecting |
| `maxConcurrency` | `number` | `2` | Parallel files in batch APIs; `≤ 0` = unlimited |
| `forcePath` | `CompressionPath` | — | Try only this path; throws `INVALID_OPTIONS` / `ALL_PATHS_FAILED` |
| `forceServer` | `boolean` | `false` | Skip client compression |
| `signal` | `AbortSignal` | — | Cancels in-flight or queued work → `ABORTED` |
| `onProgress` | `(progress, index?) => void` | — | Stage transitions; batch APIs pass the file index |

Full JSDoc for every option lives in [`src/types.ts`](https://github.com/gkzlabs/image-compression/blob/main/src/types.ts) and the generated [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api).

## Result

```ts
interface CompressionResult {
  file: File;              // compressed image, original name + new extension
  name: string;
  originalSize: number;    // bytes
  compressedSize: number;  // bytes
  width: number;
  height: number;
  path: CompressionPath;   // which cascade step produced it
  durationMs: number;
  tier: DeviceTier;
  mimeType: string;
  targetMet?: boolean;     // set when maxSizeMB was requested
  outputQuality?: number;  // quality the ladder used
  outputScale?: number;    // dimension scale the ladder used
  colorSpace?: ColorSpace; // color space actually produced
}
```

Upload it directly: `formData.append('file', result.file, result.file.name)`.

## Errors

`CompressionError` carries a stable `code`:

| Code | When |
|---|---|
| `HEIC_UNSUPPORTED` | No `ImageDecoder` and no HEIC decoder / `heic2any` fallback |
| `WORKER_INIT_FAILED` | Worker blocked (CSP, policy, OOM) |
| `ALL_PATHS_FAILED` | Cascade exhausted, or the forced path failed |
| `ABORTED` | `AbortSignal` fired |
| `INVALID_FILE` | Input is not a decodable image |
| `INVALID_OPTIONS` | Invalid `forcePath`, `backgroundColor`, … |
| `FILE_TOO_LARGE` | Over the `maxPixels` budget or device limits |
| `ANIMATED_IMAGE` | Animated input with `animatedHandling: 'error'` |
| `UNKNOWN` | Catch-all |

The cascade does not throw on runtime decode or encode failures. It falls back to `server-fallback` and returns the original file; `CompressionError` is reserved for programmer errors and explicit actions.

## Which output format should I use?

Measured on the same 1920×1080 landscape photo (libwebp 1.3 / libaom 3.8):

| Format | Size vs JPEG | Encode speed (4K) | Browser support |
|---|---|---|---|
| `image/jpeg` | baseline | 0.12 s (fastest) | 100% |
| **`image/webp`** (recommended) | **−28 to −33%** | 0.48 s (fast) | 99.1% |
| `image/avif` | −63 to −70% | 2.84 s+ (**24× slower**) | Decode universal; native Canvas **encode** not yet in major browsers |

- **`image/webp` for uploads** — ~30% smaller than JPEG at similar encode cost; the best size/speed trade-off for real-time browser compression.
- `image/jpeg` — when the downstream server or API specifically requires JPEG.
- `image/avif` — smallest output, but native Canvas AVIF *encoding* is still missing in major browsers, so the default cascade falls back to WebP/JPEG automatically. To unlock in-browser AVIF across all devices, opt in via `@gkzlabs/image-codecs` (`createGkzCodecs({ avif: { speed: 8 } })`), keeping in mind the higher CPU encode time on large images; otherwise transcode AVIF server-side or at build time.
- `image/png` — lossless or transparency needs only (largest output).

## Benchmarks

Run `npm run bench` to measure `webcodecs-worker` vs `offscreen-worker` vs `canvas-main` and Worker Pool batch throughput on your machine, including feature cost comparisons (`sharpen`, `qualityBoost`, multi-step downscale, target-size search).

- [Live dashboard](https://gkzlabs.github.io/image-compression/bench/)
- [Raw BENCHMARKS.md](https://github.com/gkzlabs/image-compression/blob/main/bench/results/BENCHMARKS.md)

## Comparison vs `browser-image-compression`

The most widely used browser compression library (~6M downloads/month). Each row is verified by this repository's benchmark and browser test suites.

| Capability | **@gkzlabs/image-compression** | browser-image-compression |
|---|---|---|
| Runtime dependencies | **0** (self-contained RPC + Worker Pool) | 1 (`uzip`) |
| Worker encode path | **WebCodecs + OffscreenCanvas** (pooled, hardware-accelerated) | Canvas2D (single worker) |
| Output formats | **WebP / JPEG / PNG / AVIF** (auto-fallback + opt-in WASM codecs) | JPEG / WebP / PNG |
| Pluggable codecs | **Decoder & Encoder registry** (AVIF, HEIC, custom WASM) | Not supported |
| Target file size (`maxSizeMB`) | Log-linear quality search + dimension ladder | Quality iteration only |
| HEIC decode | Native `ImageDecoder` + pluggable / WASM fallback | Not supported |
| Transforms (rotate, mirror, exact size) | In the Worker (main-thread fallback) | EXIF orientation only |
| Streaming API | `AsyncIterable`, no RxJS | Callback only |
| Cancellation | `AbortSignal` (in-flight and queued) | `AbortSignal` |
| Bounded batch concurrency | `compressAll()` / `compressAllSettled()` with Worker Pool | Manual loop |
| Bundle (main, brotlied) | **17.8 kB** (Worker 5.4 kB) | ~30 kB+ |
| Framework examples | 5 (React, Vue, Svelte, Angular, Vanilla) | Docs only |

Both libraries compress images in the browser. This package adds format conversion with automatic fallback, opt-in pluggable codecs for universal device coverage, HEIC decoding, hard size guarantees, a streaming API, and a tier-aware WebCodecs Worker Pool. If you only need a simple JPEG resize, either works.

## Browser support

| Browser | Minimum | Notes |
|---|---|---|
| Chrome / Edge | 94+ | Best path (WebCodecs + OffscreenCanvas) |
| Safari (macOS) | 16.3+ | OffscreenCanvas + Canvas2D cascade (WebP encode falls back to JPEG) |
| Safari (iOS) | 16.3+ | HEIC native decode (16.4+) |
| Firefox | 105+ | OffscreenCanvas fallback |
| Opera | 80+ | Chromium-based, same as Chrome |

Device tiers and default Worker Pool sizing:

- `high` — Chrome/Edge with WebCodecs + OffscreenCanvas, 4+ cores, 4 GB+ RAM → up to **4 workers** (30 s idle timeout)
- `mid` — Safari 16.3+ with OffscreenCanvas, 2+ cores → up to **2 workers** (15 s idle timeout)
- `low` — anything else → `canvas-main` or **1 worker** (10 s idle timeout) / `server-fallback`

Per-bundler setup and browser quirks: [Browser compatibility](https://github.com/gkzlabs/image-compression/blob/main/docs/BROWSER_COMPAT.md).

## Examples

| Framework | Live demo | Source |
|---|---|---|
| React | [examples/react/](https://gkzlabs.github.io/image-compression/examples/react/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/react/) |
| Vue | [examples/vue/](https://gkzlabs.github.io/image-compression/examples/vue/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/vue/) |
| Svelte | [examples/svelte/](https://gkzlabs.github.io/image-compression/examples/svelte/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/svelte/) |
| Angular | [examples/angular/](https://gkzlabs.github.io/image-compression/examples/angular/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/angular/) |
| Vanilla | [examples/vanilla/](https://gkzlabs.github.io/image-compression/examples/vanilla/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/vanilla/) |

The full-featured demo at [compress.gkz.info](https://compress.gkz.info) exercises every option (with Pluggable Codecs opt-in so default loads demonstrate native speed).

## Documentation

- [Examples guide](https://github.com/gkzlabs/image-compression/blob/main/docs/EXAMPLES.md) — framework patterns, lifecycle, batch processing, HEIC
- [Browser compatibility](https://github.com/gkzlabs/image-compression/blob/main/docs/BROWSER_COMPAT.md) — per-bundler setup, quirks, browser matrix results
- [Server fallback](https://github.com/gkzlabs/image-compression/blob/main/docs/SERVER_FALLBACK.md) — building the endpoint for `server-fallback` results (sharp + Node)
- [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api) — generated TypeDoc
- [Benchmarks](https://github.com/gkzlabs/image-compression/blob/main/bench/results/BENCHMARKS.md) — per-path and Worker Pool numbers
- [Changelog](https://github.com/gkzlabs/image-compression/blob/main/CHANGELOG.md) — release history and migration notes
- [OpenSSF Best Practices](https://github.com/gkzlabs/image-compression/blob/main/docs/OPENSSF-BEST-PRACTICES.md) — how each criterion is met

## Contributing, security and license

- **Issues:** [bug reports and feature requests](https://github.com/gkzlabs/image-compression/issues/new/choose). Questions and ideas: [Discussions](https://github.com/gkzlabs/image-compression/discussions).
- **Contributing:** [CONTRIBUTING.md](https://github.com/gkzlabs/image-compression/blob/main/CONTRIBUTING.md) — branch and commit conventions, CI gates, test and coverage status, project structure.
- **Security:** [SECURITY.md](https://github.com/gkzlabs/image-compression/blob/main/SECURITY.md). Do not open a public issue for a vulnerability; email **gkz.labs@gmail.com**.
- **Code of Conduct:** [CODE_OF_CONDUCT.md](https://github.com/gkzlabs/image-compression/blob/main/CODE_OF_CONDUCT.md).
- **License:** [MIT](https://github.com/gkzlabs/image-compression/blob/main/LICENSE).

Project status: [OpenSSF Best Practices](https://www.bestpractices.dev/projects/16644) · [npm provenance](https://docs.npmjs.com/generating-provenance-statements) · [Socket](https://socket.dev/npm/package/@gkzlabs/image-compression)
