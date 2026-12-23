# Browser Compatibility Matrix

> Last updated: 2026-10-08
> Library version: v1.5.0

This matrix shows which browser features each compression path depends on, and the
minimum browser versions that support them. Use it to predict which cascade paths
will be selected on a given device.

## Path Requirements

| Path | Features required | Min Chrome | Min Firefox | Min Safari | Min Edge |
|---|---|---|---|---|---|
| **`webcodecs-worker`** | WebCodecs (`VideoEncoder` / `ImageDecoder`) + OffscreenCanvas + createImageBitmap + Worker (`type: 'module'`) | 94 | 105 | 16.4 | 94 |
| **`offscreen-worker`** | OffscreenCanvas + createImageBitmap + Worker (`type: 'module'`) | 69 | 105 | 16.4 | 79 |
| **`canvas-main`** | HTMLCanvasElement + Canvas2D + createImageBitmap (fallback path on main thread) | 50 | 19 | 11 | 12 |
| **`server-fallback`** | None — just returns the original file for server-side processing | All | All | All | All |

## Output Format Encoding (v1.0.0+)

The library supports `format: 'image/jpeg' | 'image/webp' | 'image/png' | 'image/avif'`.
Native **encode** support varies by browser — `resolveOutputFormat()` probes at
runtime and falls back `avif → webp → jpeg` automatically:

| Format | Chrome | Firefox | Safari | Notes |
|---|---|---|---|---|
| `image/jpeg` | ✅ all | ✅ all | ✅ all | Universal |
| `image/webp` | ✅ 50+ | ✅ 65+ | ✅ 16.4+ (17+ encode) | Safari < 16.4 decode-only |
| `image/png` | ✅ all | ✅ all | ✅ all | Lossless — quality ignored |
| `image/avif` | ✅ **130+** (encode) | ❌ encode | ❌ encode | Decode: Chrome 85+, Safari 16.4+, FF 77+. Encode via `canvas` is **Chromium-only**; others fall back to WebP/JPEG |

> ℹ️ A progress event (`⚠️ image/avif encode not supported in this browser — using image/webp instead`) is emitted when a requested format falls back. `canEncodeFormat()` / `resolveEncodeFormat()` are exported for pre-flight checks.

### Encode cost — why WebP is the recommended upload format

Measured encoding a 4K (3840×2160) photo on an Apple M2 laptop (libwebp 1.3 / libaom 3.8):

| Format | Encode time | vs JPEG | Note |
|---|---|---|---|
| `image/jpeg` | 0.12s | baseline | libjpeg-turbo |
| `image/webp` ⭐ | 0.48s | 4× | default settings — recommended for client-side uploads |
| `image/webp` (method 6) | 1.92s | 16× | max quality preset |
| `image/avif` (speed 8) | 2.84s | **24×** | fastest AVIF preset — still 6× slower than WebP |
| `image/avif` (speed 4) | 18.2s | 152× | balanced preset |

**Guidance for this library (client-side, before upload):**
- **WebP** is the sweet spot: ~30% smaller than JPEG with negligible encode cost on every modern browser.
- **AVIF** saves another ~50% vs WebP but costs **24×+ encode time** — acceptable for server-side/build-time pre-generation, not for real-time browser uploads. The library encodes AVIF natively where available (Chromium 130+) and falls back automatically; it deliberately does **not** bundle a WASM AVIF encoder (3.3 MB) for client-side use.

See the [README "Which output format" section](https://github.com/gkzlabs/image-compression#-which-output-format-should-i-use) for the full trade-off table.

## Feature Detection (DeviceCapabilities)

The library probes these features at runtime. See `src/capabilities.ts` for the
authoritative detection logic.

| Feature | Detection | Notes |
|---|---|---|
| `hasWebCodecs` | `'VideoEncoder' in self && 'VideoFrame' in self` | Required for `webcodecs-worker` |
| `hasOffscreenCanvas` | `typeof OffscreenCanvas !== 'undefined'` | Required for any worker path |
| `hasWorker` | `typeof Worker !== 'undefined'` | Required for any worker path |
| `hasCreateImageBitmap` | `typeof self.createImageBitmap === 'function'` | Required for `offscreen-worker`+ |
| `hasImageDecoder` | `'ImageDecoder' in self` | HEIC native decode (Chrome 94+) |
| `hasCanvas2D` | `!!document.createElement('canvas').getContext('2d')` | Required for `canvas-main` |
| `hasOffscreenCanvasInWorker` | probed in worker context (`new OffscreenCanvas(1,1).getContext('2d') !== null`) | Module worker quirk on Safari 16 |
| `hasCreateImageBitmapInWorker` | probed in worker context (`typeof createImageBitmap === 'function'`) | |
| `hasWebCodecsInWorker` | probed in worker context (`typeof VideoEncoder === 'function'`) | |

## HEIC Decode Support

| Format | Native (ImageDecoder) | WASM (heic2any, optional) | None |
|---|---|---|---|
| `.heic` / `.heif` | Chrome 94+ on macOS 11+ / Win 11 / Android 12+ | All browsers (when bundled) | Pass through as-is |

`heic2any` is an **optional peer dependency**: `npm install` will not force it on
you, and Vite/Webpack resolve (and lazily split) the library's `import('heic2any')`
for you. Nothing is bundled by the library itself.

> **Contributors: keep this declaration.** It is load-bearing, not metadata. Vite/Rollup
> only tolerate the unresolved bare specifier because the library declares it as an
> optional peer; delete the declaration and every Vite consumer's build fails with
> `Rollup failed to resolve import "heic2any"` — even for apps that never decode HEIC.

Two supported ways to get HEIC decoding where the browser has no native `ImageDecoder`:

```bash
# 1. Bare-specifier path (default): the optional peer dependency — npm installs
#    it, and your bundler resolves `import('heic2any')` to its own lazy chunk.
npm install heic2any
```

```js
// 2. URL hatch: serve any module whose default export is a decoder and point the
//    library at it before the first compress() call (no eval, no bundler setup —
//    this is the path that works inside Angular CLI builds too).
window.__IC_HEIC2ANY_URL = new URL('heic2any.js', document.baseURI).href;
```

## Known Browser Quirks

| Browser | Quirk | Workaround |
|---|---|---|
| **Safari < 16.4** | No OffscreenCanvas in Worker → no worker paths | Falls back to `canvas-main` (always works) |
| **Safari (any)** | `OffscreenCanvas` in module workers is flaky | Library auto-detects and skips worker paths |
| **Chrome 149+** | "image source is detached" on rapid bitmap transfer chains | Fixed in v0.10.5–v0.10.10 via Compress-then-Transform pipeline |
| **iOS Safari** | Background tabs may pause workers | `requestIdleCallback` semantics; library doesn't hang on the worker |
| **Firefox < 105** | No module workers | Falls back to `canvas-main` |
| **Headless Chrome** | OffscreenCanvas in worker context returns null | Falls back to `canvas-main` (verified in tests) |

## Recommended Cascade Strategy by Use Case

| Use case | Recommended cascade |
|---|---|
| Photo gallery (mobile-first) | `webcodecs-worker` (WebCodecs HW accel) → fallback |
| Admin dashboard (desktop) | `offscreen-worker` (always available on modern Chrome) → fallback |
| Email attachment compression | `canvas-main` only (most compatible) |
| Server-side bulk processing | `server-fallback` only (just upload) |

## Testing Coverage

### Cross-engine matrix (v1.3.3)

The suites run against the **built bundle** in three engines. The differences are
large enough that Chromium-only coverage missed real behaviour — measured:

| Engine | OffscreenCanvas | Worker | WebCodecs (`ImageDecoder`) | WebP encode | AVIF encode |
|---|---|---|---|---|---|
| Chromium | ✅ | ✅ | ✅ | ✅ | ✅ |
| Firefox | ✅ | ✅ | ❌ | ✅ | ❌ |
| WebKit | ✅ | ✅ | ❌ | ❌ (canvas silently returns PNG) | ✅ |

Consequences the matrix verifies: Firefox and WebKit always take the
non-WebCodecs cascade (`offscreen-worker`), and both `canEncodeFormat()` and
`toPictureSet()` must **skip** formats an engine cannot encode rather than
advertising them — on WebKit the `<picture>` set contains AVIF but never WebP.

```bash
npm run test:browser   # Chromium (Puppeteer): cascade paths, worker evidence, HEIC, sharpen
npm run test:worker    # Chromium: worker thread evidence + pixel assertions
npm run test:matrix    # Firefox + WebKit (Playwright) — same smoke page + harness
npm run test:heic2any  # real heic2any bundle in Chrome (nightly CI; needs test/vendor/)
```

The library has **262 unit tests** across 27 spec files (all `.spec.ts`), plus two
real-browser suites. Run with:

```bash
npm test              # unit + integration (happy-dom + @napi-rs/canvas)
npm run test:coverage # same, with v8 coverage + thresholds (CI gate)
npm run test:browser  # real Chromium: all cascade paths, worker 404 fallback
npm run test:worker   # real Chromium: thread evidence, pixel checks, dispose safety
```

What only the browser suites can prove (happy-dom cannot):

| Evidence | Produced by |
| --- | --- |
| `worker.js` requested with HTTP 200, dedicated worker target alive | `test:worker` |
| main thread stays responsive while compressing (measured rAF gaps) | `test:worker` |
| rotate/mirror actually applied in pixels — also combined with `maxSizeMB` | `test:worker` |
| worker URL that 404s falls back instead of hanging | `test:browser` |
| `dispose()` mid-flight settles (no lost RPC) | `test:worker` |
| Angular CLI production build reaches a worker path | `test/angular-cli-e2e.mjs` |

Each path has dedicated tests:
- `worker-resolution.spec.ts` — worker URL resolution (3 strategies, incl. sub-path fallback)
- `worker-caps.spec.ts` — feature detection in worker context
- `capabilities.spec.ts` — main-thread capability detection
- `progress.spec.ts` — progress event order + payload shape
- `service.spec.ts` — end-to-end compress() with each path
- `rpc.spec.ts` — worker RPC protocol incl. fail-fast when the worker never loads
- `errors.spec.ts` — error class + codes
- `edge-cases.spec.ts` — empty files, corrupted data, boundary sizes

## Worker resolution per bundler (verified)

`resolveWorker()` uses `new URL('./worker.js', import.meta.url)` first, then the
`window.__IC_WORKER_URL` override, then a `document.baseURI`-relative fallback.
Whether the **bundler emits the worker** is the part that differs — and getting
it wrong silently degrades every large file to `canvas-main`:

| Bundler | Emits a worker chunk for a `node_modules` import? | Action needed |
| --- | --- | --- |
| Vite 5/6 (react, vue, svelte, angular examples) | **yes** — rewrites the URL to a hashed asset | none |
| Angular CLI 18 `application` builder (esbuild) | **no** — URL stays `./worker.js` | copy `dist/worker.js` next to the bundles (asset glob) — see `examples/angular-cli/` |
| Webpack 5 | yes (`new URL` supported since v5) | none |
| Rollup / esbuild (plain) | only with the corresponding plugin/loader | set `__IC_WORKER_URL` |

Angular CLI recipe (verified in real Chromium — `webcodecs-worker`, 77% smaller
output, no code change):

```json
// angular.json → projects.<name>.architect.build.options.assets
{ "glob": "worker.js", "input": "node_modules/@gkzlabs/image-compression/dist", "output": "." }
```

CI guards this with the `angular-cli-build` job: it builds
`examples/angular-cli` and drives the production build in Chromium, failing if
the app lands on `canvas-main` or the worker 404s.

## v1.6.0 — Display P3, `backgroundColor`, `using`, animated images

- **`colorSpace: 'display-p3'`** is opt-in and realm-aware: the library probes the
  canvas 2D context with `getContextAttributes().colorSpace` (a browser that does not
  support the member silently returns an sRGB context instead of throwing). When the
  probe fails, the pipeline stays on `'srgb'` and reports `colorSpace: 'srgb'` on the
  result. There is **no ICC conversion**: `createImageBitmap(..., { colorSpaceConversion: 'none' })`
  assumes the source colors are already in the requested space.
- **`backgroundColor`** applies to opaque output formats only (`image/jpeg`), is
  validated before any work (`CompressionError('INVALID_OPTIONS')`) and is re-applied
  on every JPEG encode in the `maxSizeMB` ladder.
- **`using` / symbol dispose** requires the consumer to compile with TypeScript 5.2+
  and `lib: [..., "ESNext.Disposable"]`; TS < 5.2 consumers get a no-op fallback type
  and keep compiling. At runtime older engines without the well-known dispose symbol
  need a polyfill for `using` itself.
- **Animated images** (`animatedHandling`): detectors cover animated GIF87a/89a, WebP
  (`VP8X` animation flag or `ANIM` chunk) and APNG (`acTL` `num_frames > 1` before
  `IDAT`). Animated AVIF sequences are **not** detected. Detection reads at most the
  first 64 KB, expanding to a 2 MB cap only when the prefix is inconclusive (an
  animation chunk beyond 2 MB is reported as static). `toPictureSet()` rejects
  `animatedHandling: 'passthrough'` with `INVALID_OPTIONS` (its `PictureSource.type`
  is an `OutputFormat`).
