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
| **Size** | Main bundle 17.2 kB brotlied, Worker 5.3 kB brotlied (< 6 KB gzip), zero runtime dependencies |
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
| **CSP** | The core worker is same-origin — never a `blob:` or `eval` URL. Allow `worker-src 'self'`. Core needs no `'wasm-unsafe-eval'` or `'unsafe-eval'`. Optional codec packages own their CSP needs; for example the reference adapter's `libheif-js` engine needs `'wasm-unsafe-eval'` and `heic2any` 0.0.4 needs `'wasm-unsafe-eval'` plus `'unsafe-eval'`. Native HEIC needs nothing. |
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

## Pluggable codecs (bring your own)

The core is codec-agnostic. It ships a registry and the `codecs` / `accelerator`
options, but **does not install or bundle any codec package**. Plug in only the
codec implementations your application needs.

### Extension contract

Pass codecs to `compress()` / `compressAll()` / `compressAll$()` or configure
defaults with `new ImageCompression({ codecs })`:

- **Encoders (`ImageEncoderCodec`)** take priority over the native browser
  encoder for their `mimeType`. With a data-only `workerDescriptor`, encoding
  and `maxSizeMB` target-size ladders run inside the `WorkerPool`
  (`path: 'codec-worker'`); without a descriptor, `encode()` runs on the main
  thread (`path: 'codec-main'`).
- **Decoders (`ImageDecoderCodec`)** are selected by declared MIME type and
  magic bytes (`ftypheic`, `ftypheix`, `ftypmif1`, JPEG XL) before native
  `createImageBitmap`. `execution: 'main'` decodes on the main thread and
  transfers an `ImageBitmap` into the `WorkerPool` zero-copy.
  `execution: 'worker'` runs in the `WorkerPool` only when a data-only
  `workerDescriptor` is attached; function-only codecs run on the main thread.
- **`WorkerCodecDescriptor`** is data-only (absolute same-origin `glueUrl` /
  `wasmUrl`, entry export, argument signature, default options). Nothing
  non-cloneable crosses `postMessage`.

```ts
import { compress, type ImageDecoderCodec } from '@gkzlabs/image-compression';

const heicDecoder: ImageDecoderCodec = {
  id: 'custom-heic',
  mimeTypes: ['image/heic', 'image/heif'],
  execution: 'main',
  async decode(bytes, mimeType) {
    const { decodeHeic } = await import('your-heic-decoder');
    return decodeHeic(bytes, mimeType);
  },
};

const result = await compress(file, { codecs: [heicDecoder] });
```

> For CSP-strict pages, `glueUrl` and `wasmUrl` in a `WorkerCodecDescriptor`
> must be absolute same-origin URLs (no `blob:` or `data:`). The core worker
> loads glue modules with `import()` inside a module Worker.

### Reference adapter package: `@gkzlabs/image-codecs`

Install the core and the adapter package separately. Codec packages and HEIC
engines are optional peers of the adapter package — install only what you use:

```bash
npm install @gkzlabs/image-compression @gkzlabs/image-codecs
# optional HEIC engine — choose one (or neither)
npm install heic2any
# or: npm install libheif-js
```

```ts
import { ImageCompression } from '@gkzlabs/image-compression';
import { createCompressionCodecs } from '@gkzlabs/image-codecs/image-compression';
import { loadHeic2Any } from '@gkzlabs/image-codecs/heic-heic2any';

// Create once and reuse across compressions; enable only the codecs you need.
const codecSet = await createCompressionCodecs({
  avif: { speed: 8 }, // faster interactive AVIF; omit png/jpeg to keep native encoders
  heic: { engine: 'heic2any', loader: loadHeic2Any },
});

const service = new ImageCompression({
  codecs: codecSet.codecs,
  accelerator: codecSet.accelerator,
});

try {
  const result = await service.compress(file, {
    format: 'image/avif',
    quality: 0.72,
    maxWidthOrHeight: 1920,
    maxSizeMB: 0.5,
  });
} finally {
  service.dispose();
  codecSet.dispose();
}
```

**What gets installed:** `npm install @gkzlabs/image-compression` installs the
core only. It does not install `@gkzlabs/image-codecs`, `heic2any` or
`libheif-js`. The optional adapter subpath lazy-loads its HEIC peer only when
you import its loader (`loadHeic2Any` / `loadLibheif`) or pass a literal
`loader: () => import('heic2any')`.

**HEIC behavior:** the core decodes HEIC natively through `ImageDecoder`
(Chrome 94+ where supported, Safari with `ImageDecoder`). With
`createCompressionCodecs({ heic })`, the adapter probes
`ImageDecoder.isTypeSupported('image/heic')` first: when native support is
available, the HEIC decoder is **not registered** (no WASM download/compile).
Browsers without `ImageDecoder` — including older Safari versions — fall back
to the adapter automatically. Use `heic: { engine, loader, force: true }` only
for debugging or to force the adapter on a native-capable browser. Manual
`createHeicDecoder()` callers must gate on native support themselves.

**Performance & resource trade-off:** native browser encoders
(`webcodecs-worker`, `offscreen-worker`) are hardware-accelerated and remain
the fastest, lowest-memory default for real-time uploads. WASM encoders run on
the CPU and can add significant latency and memory use on 2K/4K images or
low-tier mobile devices. Enable only the formats you need; call
`createCompressionCodecs()` once per session and `dispose()` it on teardown;
tune AVIF with `speed: 8`, `quality` around `0.70–0.75`, and a capped
`maxWidthOrHeight` (1280–1920), or use `compressAll()` across the pool.

The adapter returns `{ codecs, accelerator?, dispose() }` with data-only
`workerDescriptor`s, neutral IDs (`image-codecs:avif`, …), a shared
compiled `WebAssembly.Module`, and `Symbol.dispose` support. Its `webgpu`
option probes WebGPU first and falls back to WASM when unavailable. See the
[\`@gkzlabs/image-codecs\` README](https://github.com/gkzlabs/image-codecs)
for adapter options, HEIC engine details and CSP requirements.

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
| `HEIC_UNSUPPORTED` | No native `ImageDecoder` and no registered HEIC decoder codec |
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
- `image/avif` — smallest output, but native Canvas AVIF *encoding* is still missing in major browsers, so the default cascade falls back to WebP/JPEG automatically. To unlock in-browser AVIF across all devices, opt in via the optional `@gkzlabs/image-codecs` adapter (`createCompressionCodecs({ avif: { speed: 8 } })`), keeping in mind the higher CPU encode time on large images; otherwise transcode AVIF server-side or at build time.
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
| Pluggable codecs | **Decoder & Encoder registry** (bring your own package; AVIF/HEIC adapters optional) | Not supported |
| Target file size (`maxSizeMB`) | Log-linear quality search + dimension ladder | Quality iteration only |
| HEIC decode | Native `ImageDecoder` + opt-in pluggable decoder codecs | Not supported |
| Transforms (rotate, mirror, exact size) | In the Worker (main-thread fallback) | EXIF orientation only |
| Streaming API | `AsyncIterable`, no RxJS | Callback only |
| Cancellation | `AbortSignal` (in-flight and queued) | `AbortSignal` |
| Bounded batch concurrency | `compressAll()` / `compressAllSettled()` with Worker Pool | Manual loop |
| Bundle (main, brotlied) | **17.2 kB** (Worker 5.3 kB) | ~30 kB+ |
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
