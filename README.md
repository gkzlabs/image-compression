# @gkzlabs/image-compression

[![npm version](https://img.shields.io/npm/v/@gkzlabs/image-compression)](https://www.npmjs.com/package/@gkzlabs/image-compression)
[![npm downloads](https://img.shields.io/npm/dm/@gkzlabs/image-compression)](https://www.npmjs.com/package/@gkzlabs/image-compression)
[![Bundle Size](https://img.shields.io/bundlephobia/minzip/@gkzlabs/image-compression)](https://bundlephobia.com/package/@gkzlabs/image-compression)
[![CI](https://img.shields.io/github/actions/workflow/status/gkzlabs/image-compression/ci.yml?branch=main&label=CI)](https://github.com/gkzlabs/image-compression/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](https://github.com/gkzlabs/image-compression/blob/main/LICENSE)

Framework-agnostic image compression for the browser. Pure web APIs (WebCodecs, OffscreenCanvas, Worker), zero runtime dependencies, ESM + CJS with TypeScript types.

```ts
import { ImageCompression } from '@gkzlabs/image-compression';

const result = await new ImageCompression().compress(file, { maxWidthOrHeight: 2048, quality: 0.85 });
// → { file, compressedSize, width, height, mimeType, path, ... }
```

[Live demo](https://compress.gkz.info) · [Framework examples](https://gkzlabs.github.io/image-compression/) · [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api)

<p align="center">
  <img src="https://github.com/gkzlabs/image-compression/raw/main/docs/assets/demo-screenshot.png" alt="Live demo — compress.gkz.info" width="720">
</p>

## Features

The library uses the best encoder the browser offers and falls back cleanly:

```
webcodecs-worker → offscreen-worker → canvas-main → server-fallback
```

| | |
|---|---|
| **Size** | Main bundle 14.7 kB brotlied, Worker 5.25 kB, zero runtime dependencies |
| **Speed** | WebCodecs decode and encode inside a Web Worker — no main-thread jank |
| **Predictable size** | `maxSizeMB` binary-searches quality, then dimensions, until the output fits; `targetSizeStrict` keeps going until the budget is really met. Outcome is machine-readable (`targetMet`, `outputQuality`, `outputScale`) |
| **Formats** | AVIF / WebP / JPEG / PNG output with automatic fallback when the browser cannot encode; HEIC decode (native `ImageDecoder`, optional `heic2any`) |
| **Safety** | Decompression-bomb guard (`maxPixels`, header-only), `AbortSignal` cancellation, stable `CompressionError` codes, animated-image handling |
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
| **CSP** | The worker is same-origin — never a `blob:` or `eval` URL. Allow `worker-src 'self'`. HEIC decoding through `heic2any` is WASM and needs `'wasm-unsafe-eval'` (heic2any 0.0.4's glue also calls `new Function`, so it needs `'unsafe-eval'` too); native HEIC decode needs nothing. |
| **Node** | Node ≥ 18 is needed for tooling only. Image processing runs in the browser. |

## Quick start

### Basic compression

```ts
import { ImageCompression } from '@gkzlabs/image-compression';

const svc = new ImageCompression();
const result = await svc.compress(file, { quality: 0.85, maxWidthOrHeight: 2048 });

console.log(result.file.name);       // "photo.jpg"
console.log(result.compressedSize);  // bytes
console.log(result.path);            // "webcodecs-worker" | "offscreen-worker" | "canvas-main" | "server-fallback"

svc.dispose(); // stop the Web Worker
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
const results = await svc.compressAll(files, { maxSizeMB: 2, maxConcurrency: 4 });

// per-file results, never rejects
import { compressImagesSettled } from '@gkzlabs/image-compression';
const settled = await compressImagesSettled(files);
```

## Recipes

### Stateless helpers (shared service, 30 s idle worker timeout)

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
// set.sources  → [{ type, url, bytes, width, height }] (AVIF → WebP, best first)
document.body.insertAdjacentHTML('beforeend', set.html);
// when the markup is torn down:
set.revoke(); // revokes every object URL (idempotent)
```

Formats the browser cannot encode are skipped, never advertised.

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

### Angular (wrapper package)

```ts
import { ImageCompressionService } from 'angular-image-compression';

@Component({ ... })
export class MyComponent {
  private svc = inject(ImageCompressionService);

  async onFile(file: File) {
    const result = await this.svc.compress(file, { quality: 0.85 });
    // Observable variants: this.svc.compress$(file).subscribe(...)
  }
}
```

The wrapper adds `Observable` variants and an `@Injectable()` service. It depends on this package.

### Cancel an in-flight compression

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

| Method | Returns | Notes |
|---|---|---|
| `compress(file, options?)` | `Promise<CompressionResult>` | `file: File \| Blob` |
| `compressAll(files, options?, maxConcurrent?)` | `Promise<(CompressionResult \| null)[]>` | `null` entries only with `continueOnError: true` |
| `compressAllSettled(files, options?)` | `Promise<BatchItemResult[]>` | Per-file `ok \| error`, never rejects |
| `getCapabilities()` | `Promise<DeviceCapabilities>` | Lazy, cached across instances |
| `terminate()` / `dispose()` | `void` | Stops the Web Worker |

With `continueOnError: true`, failed files appear as `null` at their original index. With the default (`false`), the batch rejects on the first failure, so a resolved array never contains `null`.

### Streams

```ts
compress$(file, options, svc): AsyncIterable<CompressionProgress | CompressionResult>
compressAll$(files, options, maxConcurrency, svc): AsyncIterable<BatchProgress | CompressionResult[]>
```

### Stateless helpers

```ts
compressImage(file, options?)             // Promise<CompressionResult>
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
  // low-level transform helpers
  applyExifOrientation, applyRotation, resizeExact, applyTransforms,
  canEncodeFormat, resolveEncodeFormat,
} from '@gkzlabs/image-compression';
```

Low-level transform helpers for custom pipelines:

```ts
import { applyRotation, resizeExact } from '@gkzlabs/image-compression';

const { bitmap, width, height } = applyRotation(bitmap, 90, 'horizontal');
const fit = resizeExact(bitmap, 800);             // width only
const fit2 = resizeExact(bitmap, undefined, 600); // height only
const box = resizeExact(bitmap, 200, 200, true);  // fit-within
```

### Types and error class

```ts
import type {
  CompressionOptions, CompressionResult, CompressionProgress,
  CompressionErrorCode, DeviceCapabilities, CompressionPath,
  OutputFormat, DeviceTier, BatchItemResult, AnimatedHandling, ColorSpace,
} from '@gkzlabs/image-compression';
import { CompressionError } from '@gkzlabs/image-compression';
```

### Transform order

```
1. EXIF auto-rotation   (unless rotate is explicitly set)
2. Manual rotate        (rotate: 90 | 180 | 270)
3. Mirror               (mirror: 'horizontal' | 'vertical')
4. Resize               (width / height / maxWidthOrHeight, multi-step halving)
5. Sharpen + background (optional)
6. Encode               (JPEG | WebP | PNG | AVIF)
```

## Options

`compress(file, options)` accepts:

| Option | Type | Default | Description |
|---|---|---|---|
| `maxWidthOrHeight` | `number` | `2048` | Fit-within-box resize (longest edge) |
| `width` / `height` | `number` | — | Exact target size; overrides `maxWidthOrHeight`. One set → the other keeps aspect ratio |
| `keepAspectRatio` | `boolean` | `false` | With both `width` + `height`: fit-within instead of stretching |
| `quality` | `number` | `0.85` | JPEG / WebP / AVIF quality, `0..1` |
| `format` | `'image/jpeg' \| 'image/webp' \| 'image/png' \| 'image/avif'` | `'image/jpeg'` | Output format |
| `maxSizeMB` | `number` | — | Target maximum output size. Binary-search quality, then dimension ladder |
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
| `signal` | `AbortSignal` | — | Cancels in-flight work → `ABORTED` |
| `onProgress` | `(progress, index?) => void` | — | Stage transitions; batch APIs pass the file index |
| `stripExif` | `boolean` | — | **Deprecated no-op.** Re-encoding always discards EXIF, XMP and GPS. Use `passThroughUnderBytes` to keep originals intact |

Full JSDoc for every option lives in [`src/types.ts`](https://github.com/gkzlabs/image-compression/blob/main/src/types.ts) and the generated [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api).

## Result

```ts
interface CompressionResult {
  file: File;              // compressed image, original name + new extension
  blob: Blob;              // deprecated alias of file (removed in v2.0)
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
| `HEIC_UNSUPPORTED` | No `ImageDecoder` and no `heic2any` fallback |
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
| `image/avif` | −63 to −70% | 2.84 s+ (**24× slower**) | 96.4% (decode) |

- **`image/webp` for uploads** — ~30% smaller than JPEG at similar encode cost, the best size/speed trade-off for real-time browser compression.
- `image/jpeg` — only when the downstream server or API requires JPEG exactly.
- `image/avif` — smallest output, but AVIF encode is ~24× slower than WebP and still needs a 3 MB+ WASM encoder outside Chromium 130+. Suited to server-side or build-time pre-generation, not real-time client compression. The library encodes AVIF natively where supported and falls back to WebP/JPEG elsewhere.
- `image/png` — lossless or transparency needs only (largest output).

## Benchmarks

Run `npm run bench` to measure `webcodecs-worker` vs `offscreen-worker` vs `canvas-main` on your machine, including feature cost comparisons (`sharpen`, `qualityBoost`, multi-step downscale, target-size search — on versus off).

- [Live dashboard](https://gkzlabs.github.io/image-compression/bench/)
- [Raw BENCHMARKS.md](https://github.com/gkzlabs/image-compression/blob/main/bench/results/BENCHMARKS.md)

## Comparison vs `browser-image-compression`

The most widely used browser compression library (~6M downloads/month). Each row is verified by this repository's benchmark and browser test suites.

| Capability | **@gkzlabs/image-compression** | browser-image-compression |
|---|---|---|
| Runtime dependencies | **0** (self-contained RPC + Worker) | 1 (`uzip`) |
| Worker encode path | **WebCodecs + OffscreenCanvas** (hardware-accelerated) | Canvas2D |
| Output formats | **JPEG / WebP / PNG / AVIF** (auto-fallback) | JPEG / WebP / PNG |
| Target file size (`maxSizeMB`) | Quality binary search + dimension ladder | Quality iteration only |
| HEIC decode | Native `ImageDecoder` + WASM fallback | Not supported |
| Transforms (rotate, mirror, exact size) | In the Worker (main-thread fallback) | EXIF orientation only |
| Streaming API | `AsyncIterable`, no RxJS | Callback only |
| Cancellation | `AbortSignal` | `AbortSignal` |
| Bounded batch concurrency | `compressAll()` (anti-OOM) | Manual loop |
| Bundle (main, brotlied) | **14.7 kB** | ~30 kB+ |
| Framework examples | 5 (Angular, React, Vue, Svelte, Vanilla) | Docs only |

Both libraries compress images in the browser. This package adds format conversion, HEIC decoding, hard size guarantees, a streaming API and WebCodecs-based encoding. If you only need a simple JPEG resize, either works.

## Browser support

| Browser | Minimum | Notes |
|---|---|---|
| Chrome / Edge | 94+ | Best path (WebCodecs + OffscreenCanvas) |
| Safari (macOS) | 16.3+ | OffscreenCanvas + Canvas2D cascade |
| Safari (iOS) | 16.3+ | HEIC native decode (16.4+) |
| Firefox | 105+ | OffscreenCanvas fallback |
| Opera | 80+ | Chromium-based, same as Chrome |

Device tiers: `high` (Chrome/Edge with WebCodecs + OffscreenCanvas, 4+ cores, 4 GB+ RAM), `mid` (Safari 16.3+ with OffscreenCanvas, 2+ cores), `low` (anything else → `canvas-main` or `server-fallback`).

Per-bundler setup and browser quirks: [Browser compatibility](https://github.com/gkzlabs/image-compression/blob/main/docs/BROWSER_COMPAT.md).

## Examples

| Framework | Live demo | Source |
|--- | --- | --- |
| <img src="https://raw.githubusercontent.com/gkzlabs/image-compression/main/docs/assets/logos/react.svg" width="18" height="18" valign="middle" alt="React"> React | [examples/react/](https://gkzlabs.github.io/image-compression/examples/react/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/react/) |
| <img src="https://raw.githubusercontent.com/gkzlabs/image-compression/main/docs/assets/logos/vue.svg" width="18" height="18" valign="middle" alt="Vue"> Vue | [examples/vue/](https://gkzlabs.github.io/image-compression/examples/vue/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/vue/) |
| <img src="https://raw.githubusercontent.com/gkzlabs/image-compression/main/docs/assets/logos/svelte.svg" width="18" height="18" valign="middle" alt="Svelte"> Svelte | [examples/svelte/](https://gkzlabs.github.io/image-compression/examples/svelte/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/svelte/) |
| <img src="https://raw.githubusercontent.com/gkzlabs/image-compression/main/docs/assets/logos/angular.svg" width="18" height="18" valign="middle" alt="Angular"> Angular | [examples/angular/](https://gkzlabs.github.io/image-compression/examples/angular/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/angular/) |
| <img src="https://raw.githubusercontent.com/gkzlabs/image-compression/main/docs/assets/logos/javascript.svg" width="18" height="18" valign="middle" alt="Vanilla JS"> Vanilla | [examples/vanilla/](https://gkzlabs.github.io/image-compression/examples/vanilla/) | [source](https://github.com/gkzlabs/image-compression/tree/main/examples/vanilla/) |

The full-featured demo at [compress.gkz.info](https://compress.gkz.info) exercises every option.

## Documentation

- [Examples guide](https://github.com/gkzlabs/image-compression/blob/main/docs/EXAMPLES.md) — framework patterns, lifecycle, batch processing, HEIC
- [Browser compatibility](https://github.com/gkzlabs/image-compression/blob/main/docs/BROWSER_COMPAT.md) — per-bundler setup, quirks, browser matrix results
- [Server fallback](https://github.com/gkzlabs/image-compression/blob/main/docs/SERVER_FALLBACK.md) — building the endpoint for `server-fallback` results (sharp + Node)
- [API reference](https://github.com/gkzlabs/image-compression/tree/main/docs/api) — generated TypeDoc
- [Benchmarks](https://github.com/gkzlabs/image-compression/blob/main/bench/results/BENCHMARKS.md) — per-path numbers
- [Changelog](https://github.com/gkzlabs/image-compression/blob/main/CHANGELOG.md) — release history
- [OpenSSF Best Practices](https://github.com/gkzlabs/image-compression/blob/main/docs/OPENSSF-BEST-PRACTICES.md) — how each criterion is met

## Contributing, security and license

- **Issues:** [bug reports and feature requests](https://github.com/gkzlabs/image-compression/issues/new/choose). Questions and ideas: [Discussions](https://github.com/gkzlabs/image-compression/discussions).
- **Contributing:** [CONTRIBUTING.md](https://github.com/gkzlabs/image-compression/blob/main/CONTRIBUTING.md) — branch and commit conventions, CI gates, test and coverage status, project structure.
- **Security:** [SECURITY.md](https://github.com/gkzlabs/image-compression/blob/main/SECURITY.md). Do not open a public issue for a vulnerability; email **gkz.labs@gmail.com**.
- **Code of Conduct:** [CODE_OF_CONDUCT.md](https://github.com/gkzlabs/image-compression/blob/main/CODE_OF_CONDUCT.md).
- **License:** [MIT](https://github.com/gkzlabs/image-compression/blob/main/LICENSE).

Project status: [OpenSSF Best Practices](https://www.bestpractices.dev/projects/16644) · [npm provenance](https://docs.npmjs.com/generating-provenance-statements) · [Socket](https://socket.dev/npm/package/@gkzlabs/image-compression)
