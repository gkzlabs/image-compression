# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.0.0] - 2026-12-28

> **Major release — codec-agnostic core.** Removes the first-party `@gkzlabs/image-codecs`
> adapter and the built-in `heic2any` fallback. Install optional codec packages separately.

### Removed

- **First-party adapter subpath `@gkzlabs/image-compression/codecs/gkzlabs`** and `createGkzCodecs()` / `GkzCodecsOptions` / `GkzCodecs` exports. The optional peer `@gkzlabs/image-codecs` is gone.
- **Built-in `heic2any` HEIC fallback** — removed `src/heic.ts` URL hatch (`window.__IC_HEIC2ANY_URL`), global/bare `heic2any` loading, worker fallback, internal `__heic2anyUrl`, optional peer `heic2any`, and `test:heic2any`.
- **`tryDecodeHEICLazy()`** public export (including native-only alias) and its `bitmapToJpegBlob()` helper.
- **`package.json` `peerDependencies` / `peerDependenciesMeta`** for codec packages; core now has no optional peers.

### Changed

- HEIC decode in the core is native `ImageDecoder` only; browsers without native HEIC must register an `ImageDecoderCodec` (or use server/pre-decode fallback). `HEIC_UNSUPPORTED` now means no native `ImageDecoder` and no registered decoder codec.
- `HEIC` worker error message points to registering a decoder codec.
- Core bundle has no codec-specific dynamic imports; size updated (see release notes).
- `WorkerCodecDescriptor` remains the generic extension contract; comments and registry helpers are codec-package agnostic.

### Migration from 2.x

| Removed in 3.0.0 | Replacement |
|---|---|
| `@gkzlabs/image-compression/codecs/gkzlabs` / `createGkzCodecs()` | `@gkzlabs/image-codecs/image-compression` → `createCompressionCodecs()` (install `@gkzlabs/image-codecs@^1.1.0`) |
| `heic2any` built-in fallback / `window.__IC_HEIC2ANY_URL` | `createCompressionCodecs({ heic: { engine: 'heic2any', loader: loadHeic2Any } })` or a custom `ImageDecoderCodec` |
| `tryDecodeHEICLazy()` | `compress()` with a registered decoder codec, or decode with the native `ImageDecoder` yourself |
| `GkzCodecsOptions` / `GkzCodecs` types | `CompressionCodecsOptions` / `CompressionCodecsBundle` from `@gkzlabs/image-codecs/image-compression` |

### Tests

- Unit/browser/worker/matrix gates updated for native-only HEIC; codec adapter tests moved to `@gkzlabs/image-codecs`.
- SSR Node import, generic custom decoder codec, and clean-install boundary tests (core installs no codec packages).

## [2.1.0] - 2026-12-26

### Added

- **Pluggable codec registry (`src/codecs/registry.ts`)** — codec-agnostic `ImageDecoderCodec` / `ImageEncoderCodec` types + `codecs` option on `CompressionOptions` and `ImageCompressionConfig`; `accelerator` option; `outputType` alias for `format`.
- **Data-only `WorkerCodecDescriptor`** — `id`, `kind`, `mimeTypes`, absolute same-origin `glueUrl`, `entryExport`, optional `wasmModule` / `wasmUrl` / `defaultOptions` (+ legacy `@gkzlabs/image-codecs@0.6.1` metadata fields). Nothing non-cloneable crosses `postMessage`.
- **Decoder hook** — MIME + magic-byte detection (`ftypheic`, `ftypheix`, `ftypmif1`, JXL) before native decode/`heic2any`; `execution: 'main'` transfers an `ImageBitmap` to the WorkerPool, `execution: 'worker'` uses the WorkerPool when a data-only descriptor is present, and function-only codecs automatically fall back to the main thread.
- **Encoder hook** — registered encoders take priority over native cascade for a matching format; run in `codec-worker` (WorkerPool) or `codec-main` (main thread), including the target-size ladder (`initialBase` / `lowestFailed` reuse preserved).
- **First-party subpath `@gkzlabs/image-compression/codecs/gkzlabs`** — `createGkzCodecs()` wraps `@gkzlabs/image-codecs@^0.6.1 || ^1.0.0` AVIF/PNG/JPEG encoders with absolute URLs, optional WebGPU probe/accelerator, `dispose()` and `Symbol.dispose`. Package exports `.js` / `.cjs` / `.d.ts`; peer dependency is optional.
- **WorkerPool codec protocol** — `registerCodec` / `runCodec` RPC, per-worker hydration tracking (`hydrated` set) so codecs re-register after idle teardown, shared `WebAssembly.Module` compiled once on the main thread, `DataCloneError` retry with `wasmUrl` only, and zero-copy typed-array transfer with subarray-view guard.

### Changed

- Worker bundle is minified without `keepNames` and kept **< 6,000 bytes gzip** (no codec library imported into `src/worker.ts`).
- `toPictureSet()` advertises AVIF `<source>` when a custom AVIF encoder is registered even if native encoding is unavailable.
- `createGkzCodecs()` lazy-loads only enabled formats and `webgpu`; WASM is compiled with `WebAssembly.compileStreaming` when the server sends a wasm MIME type (fallback to buffer compile).

### Fixed

- WebGPU accelerator steps now use the image-codecs `{ op, options }` shape (`sharpen` amount was previously ignored by `__runSteps`).
- Prepared descriptors strip the legacy `wasm` field, avoiding cloning raw WASM bytes into the Worker; `DataCloneError` fallback requires `wasmUrl` for signature-based glue and reports a clear error otherwise.
- Failed codec glue imports are evicted from the Worker cache so the same codec id can retry; RPC replies strip the internal `__transfer` marker and transfer `ImageBitmap` results directly.
- Cascade fallback re-decodes custom decoder codecs before the next path when a Worker attempt failed, and WebGPU sharpen is skipped for PNG output (matching native behavior).

### Tests

- Registry selection/magic sniffing, custom main-thread encoder (priority, `outputType`, target-size, accelerator pre-processing), mock HEIC decoder (main + worker), worker custom encoder/target-size ladder, hydration + re-hydration after worker respawn, `DataCloneError` fallback, subarray transfer guard, `toPictureSet()` custom AVIF, SSR Node import, and real `@gkzlabs/image-codecs@0.6.1` AVIF/PNG/JPEG integration with WebGPU auto-fallback.

## [2.0.1] - 2026-12-26

### Fixed

- **`compressAll()` / `compressAll$()` `maxConcurrency: NaN` hang** — batch concurrency now resolves through the shared `resolveConcurrency()` helper (`src/concurrency.ts`), used by `compressAll()`, `compressAllSettled()` and `compressAll$()`. Missing / `NaN` / non-number bounds fall back to default `2` (unchanged); `0` / negative / `Infinity` remain unlimited; fractional positive values floor with minimum 1.
- **Rejected format-support probes no longer stick in the shared cache** — `formatIsSupported()` evicts its own entry if the probe promise rejects, so a later call can retry.

### Performance

- **Target-size ladder reuses the initial base-quality encode** — the Worker's initial encode blob is passed as `initialBase` into `shrinkToTargetSize()` (and the main-thread `reachTargetSize()` path passes `result.file`), removing one duplicate encode per compression. Bench `maxsize` (Chrome 159, Apple M4 10 cores): medium-1500x1000 `53.3 → 40.0 ms` (−25.0%), large-4000x3000 `111.3 → 98.2 ms` (−11.8%); output bytes unchanged. The reused initial blob is also counted in `lowestFailed` when every ladder probe fails.
- **Shared format-support cache** — module-level cache shared across `ImageCompression` instances (reset by `resetCapabilitiesCache()`), with an in-flight Promise deduping concurrent misses (2 parallel calls now probe once).

### Tests

- Pixel-parity coverage for `initialBase` reuse: transparent PNG → JPEG + sharpen + backgroundColor + mirror + `maxSizeMB` vs no `maxSizeMB` (byte-identical), worker and main-thread paths, in Chromium smoke + Firefox/WebKit matrix.
- Concurrency boundary tests for `resolveConcurrency()` (`Infinity`, negative, fractional, `total=0`) and `compressAll$` NaN / null / non-number handling.

### Changed

- **Benchmark dashboard (docs/bench)** — single median bar per path with value labels (best time in tooltip + Raw data table), path-color legend, data-driven Path verdict (winners per fixture from the current run; notes the `canvas-main` main-thread trade-off), top navigation to Live demo / GitHub / npm, SVG icons instead of emoji, and machine context (`arch · cores · CPU model`) beside the browser.
- **Worker Pool batch benchmark (v2.0.0)** — `bench/runner.mjs` + `bench/harness.html` now measure `compressAll()` over 6 × `large-4000x3000.jpg` with `maxWorkers: 1` vs `4` and publish `workerPool` in `latest.json`; dashboard gets a dedicated batch-throughput card and `BENCHMARKS.md` a Worker Pool table.
- **Framework examples redesigned** as the Minimal Starter Card (`examples/_shared/example.css`, `max-width: 720px`) shared by React, Vue, Svelte, Angular and Vanilla: capability status bar, Format / Quality / Max Size controls, dropzone with zero-asset "Try sample photo" generator, streaming `compress$` progress with Cancel (`AbortController`), result row with preview + download, `svc.dispose()` on teardown. All five now use the v2.0.0 API (`result.file`, optional `maxWidthOrHeight`, `ImageCompressionConfig`). Svelte updated to Svelte 5 runes + `mount()`.

## [2.0.0] - 2026-12-26

> **Major release — Worker Pool + three breaking API removals.** See [Migration from v1.x](#migration-from-v1x) below.

### Added

- **Tier-based Worker Pool (`WorkerPool`)** — zero-dependency thin orchestrator over the existing RPC layer (`src/worker-pool.ts`). Owns only slot lifecycle:
  - **Lazy spawn** — a single `compress()` still creates exactly one Worker; more slots appear only when tasks overlap.
  - **One task per Worker (`busy`)** — `durationMs` reflects the real encode time instead of queue wait.
  - **FIFO queue** for overflow tasks; `AbortSignal` drops a queued task immediately with `ABORTED` without touching the running Worker.
  - **Crash eviction** — a slot that throws `WORKER_INIT_FAILED` (404/parse error/crash/OOM) is terminated and the next queued task starts on a fresh Worker; ordinary per-image errors keep the Worker alive.
  - **Idle shrink** — unused Workers are terminated automatically by tier: `low` 1 worker / 10 s, `mid` 2 workers / 15 s, `high` `min(max(2, cores / 2), 4)` workers / 30 s.
  - **`new ImageCompression({maxWorkers?, workerIdleTimeoutMs?})`** overrides the tier defaults. New `ImageCompressionConfig` type.
  - `rpc.ts` now fails fast on a dead Worker (later calls reject instead of posting into the void); `terminate()`/`dispose()` settle queued and in-flight calls with `ABORTED`.

### Breaking Changes

1. **No default `maxWidthOrHeight`** — the implicit `2048` default is gone. Omitting `maxWidthOrHeight` (and `width`/`height`) now keeps the original dimensions; pass a value explicitly to downscale. `<= 0` still means "no resize".
2. **Removed `result.blob`** — use `result.file` (a `File`, which extends `Blob`). `isCompressionResult()` now keys off `file` instead of `blob`.
3. **Removed `options.stripExif`** — it was a deprecated no-op since v0.11.0 (re-encoding always discards EXIF/XMP/GPS). Use `passThroughUnderBytes` to keep small originals untouched, metadata included.

### Migration from v1.x

```ts
// v1.x
const res = await svc.compress(file, { quality: 0.85, stripExif: true });
formData.append('file', res.blob, res.name);

// v2.0 — pass maxWidthOrHeight explicitly if you relied on the old 2048 cap
const res = await svc.compress(file, { maxWidthOrHeight: 2048, quality: 0.85 });
formData.append('file', res.file, res.file.name);
```

- If your images were never larger than 2048 px, nothing changes visually — only remove `.blob` / `stripExif`.
- If you relied on the 2048 cap, add `maxWidthOrHeight: 2048` (or the size you want).
- TypeScript will flag `result.blob` and `stripExif` at compile time after the upgrade.

### Performance

- **Worker Pool batch throughput** — parallel `compressAll()` batches now spread across up to `maxWorkers` Workers instead of serialising on one (verified in Chromium: 4 parallel 4000×3000 compressions spawn 2 Workers at `maxWorkers: 2`; idle shrink terminates both).
- **Decompression limits** — the pool never spawns more workers than the tier allows, bounding canvas/bitmap memory on mobile.
- Carries forward the v1.6.1 optimisations already on `main` (minified bundles, declaration-only dist, shared capability-probe cache, `DimensionSurfaceCache`, log-linear target-size search, HEIC `ImageBitmap` transfer).

### Documentation

- README rewritten for v2.0.0: Worker Pool sizing table, new constructor config, 3 removals + migration snippet, AVIF encode facts, refreshed benchmark numbers and a new demo screenshot from [compress.gkz.info](https://compress.gkz.info).
- Removed the non-existent `angular-image-compression` wrapper references from `README.md` and docs — Angular usage now points at `examples/angular/` and imports `@gkzlabs/image-compression` directly.
- `bench/results/BENCHMARKS.md` and the live dashboard data regenerated after the pool changes.

## [1.6.2] - 2026-12-26

> **Documentation & Packaging Release** — No runtime changes. Consumer-facing README, npm manifest metadata, and dual ESM/CJS TypeScript resolution, gated by publint + arethetypeswrong in CI.

### Changed
- **Documentation:** `README.md` rewritten for package consumers — 5 badges, no table of contents, no version tags, test counts or coverage numbers, formal tone without emoji, and a new Production notes table (Vite, Webpack 5, Angular CLI, Rollup/esbuild, SSR, CSP, Node). Every repository link is now an absolute GitHub URL so it resolves on npmjs.com. Test numbers, coverage thresholds, development commands, suite layout and the full project structure moved to `CONTRIBUTING.md`, together with the Socket badge host note.
- **Package metadata:** `homepage` set to `https://gkzlabs.github.io/image-compression`, `author` added, `description` shortened from 260 to 116 characters, `keywords` expanded from 14 to 18, `publishConfig` adds `provenance: true`, and `files` reduced to `dist` (with `!dist/**/*.map`) — tarball 117.6 → 79.9 kB packed, 348.1 → 242.9 kB unpacked, 26 → 24 files.
- **Exports map:** nested `import` / `require` conditions with `types` first; `require` types resolve `./dist/index.d.cts`; added the `./worker.js` subpath; `typesVersions` maps both worker subpaths for resolvers without `exports` support.
- **Build:** `scripts/build.mjs` appends `.js` to relative specifiers in emitted `dist/*.d.ts` files and writes `dist/index.d.cts`, so `moduleResolution: node16` resolves declarations for both ESM and CJS consumers.
- **CI:** new `package-quality` job runs `publint` + `@arethetypeswrong/cli` on the packed tarball plus `npm pack --dry-run`; `check:package` added to `prepublishOnly`, the CI job and the release workflow pre-publish gate; documented in `CONTRIBUTING.md`.

### Fixed
- **TypeScript subpath types:** `./worker.js` now exposes `types: ./dist/worker.d.ts`, matching `./worker`, so explicit `.js` imports receive declarations under `moduleResolution: "bundler"` and `"node16"`.
- **Dual ESM/CJS declarations:** `require()` consumers were served ESM-typed declarations (masquerading as ESM) and internal `.d.ts` specifiers failed node16 resolution; both are fixed (publint clean, attw green in node10, node16 CJS, node16 ESM and bundler columns for the package root, `./worker`, `./worker.js` and `./package.json`).

## [1.6.1] - 2026-12-23

> **Performance, Memory & Packaging Release** — Backward compatible, zero runtime dependencies. Minified builds, a leaner tarball, a shared capability cache, target-size ladder reuse + log-linear quality search, and a direct HEIC `ImageBitmap` path.

### Bundle & Package
- **Minified production builds** (`minify: true` + `keepNames: true` in `scripts/build.mjs` for ESM, CJS and the Worker bundle; `CompressionError.name` preserved, CJS/Angular CLI verified). Main bundle brotlied **23.51 → 14.71 kB** (−37%); Worker **6.78 → 5.25 kB** (−23%); raw ESM bundle 110,348 → 45,704 B before the Phase 2/3 additions.
- **`emitDeclarationOnly: true`** in `tsconfig.build.json` — stops tsc emitting ~203 kB of duplicate per-file `.js` artifacts into `dist/` (only `index.js`, `index.cjs`, `worker.js` + declarations ship).
- **Source maps excluded from the npm tarball** (`"!dist/**/*.map"` in `files`) — maps stay local for debugging; unpacked package **1.44 MB / 76 files → 355.5 kB / 26 files**, packed **395 → 119.9 kB**.
- **size-limit budgets tightened:** main 70 → 20 KB, Worker 10 → 6 KB.
- **Module-level capability cache** (`src/service.ts`) — `detectCapabilities()` and the worker capability probe are shared across `ImageCompression` instances instead of re-probing / re-spawning a probe Worker per instance; failed/`null` probes are not cached so a later instance retries. `resetCapabilitiesCache()` is an internal test hook (not exported from the index).

### Runtime & Memory
- **Target-size ladder reuses one encode surface per dimension** (`DimensionSurfaceCache` in `src/canvas-utils.ts`) — both `encodeWithTargetSize()` (Worker) and `reachTargetSize()` (main thread) prepare the `(w, h)` surface once (resize/transform draw + sharpen + background composite) and only re-run `convertToBlob()` / `toBlob()` for each quality probe; previously every probe allocated a fresh canvas, redrew, and re-ran `sharpenInPlace()` with its 5 scratch canvases. Chrome-149 safe: no `transferToImageBitmap()` on the cached surface, probes stay sequential, backing stores released (`width = 0; height = 0`) on dimension change and in `finally`.
- **Halo-free `backgroundColor` order** (`fillBackgroundBehind`) — when sharpening is requested, the alpha-carrying pixels are sharpened first and the JPEG background is composited behind them with `destination-over`, so background colour no longer bleeds into the unsharp mask at transparent edges.
- **Log-linear quality search** (`src/target-size.ts`) — `estimateNextQuality()` (log-ratio first guess → bracketed log-linear secant clamped to 0.15–0.85 with midpoint fallback) and `searchQualityAtDimension()` (fast-fail probe at `minQ`, ≥95% target-fill early-exit band, ≤6 probes per dimension instead of up to 8, final bisection safeguard; `@internal` exports only). `shrinkToTargetSize()` keeps the smallest failed probe as the unreachable-target fallback.
- **Direct HEIC `ImageBitmap` path (no intermediate JPEG 0.95)** — new internal `tryDecodeHEICInternal()` / `HeicDecodeResult` (`kind: 'bitmap' | 'blob'`) + `bitmapToJpegBlob()`; public `tryDecodeHEICLazy()` stays backward compatible (JPEG Blob; still closes the bitmap even when conversion throws). `canvas-main` consumes the decoded bitmap without decoding again and skips EXIF auto-rotation (native decoders already apply `irot`/`imir`); Worker paths receive the bitmap through a zero-copy `postMessage` transfer list (`rpc.ts` transferables + optional 4th `preDecodedBitmap` arg on `ImageWorkerApi.compress`). The Worker closes it in `finally`; if a transferred (detached) bitmap's Worker attempt fails, the cascade re-decodes from the original HEIC before the next path.

### Benchmark (`bench/target-size-bench.mjs` vs `bench/baseline-v1.6.0.json`)
Chrome 159, 10 measured runs (+2 warmup), deterministic high-entropy 4000×3000 JPEG / 2048×2048 PNG fixtures (xorshift32, in-page):

| Case | v1.6.0 p50 | v1.6.1 p50 | Δ | dims / targetMet |
| --- | ---: | ---: | ---: | --- |
| B1 `single-probe-control` | 166.0 ms | 161.3 ms | −2.8% | ✓ / ✓ (acceptance ±5% PASS) |
| B2 `binary-search-no-sharpen` | 287.1 ms | 186.8 ms | −34.9% | ✓ / ✓ |
| B3 `binary-search-with-sharpen` | 339.2 ms | 183.6 ms | **−45.9%** | ✓ / ✓ (acceptance ≥30% PASS) |
| B4 `strict-ladder-with-sharpen` | 313.2 ms | 192.1 ms | −38.7% | ✓ / ✓ |
| B5 `alpha-jpeg-bg-sharpen` | 401.6 ms | 286.1 ms | −28.8% | ✓ / ✓ |

Output quality/bytes can differ within budget because the heuristic selects a different fitting quality (B2 q 0.21→0.20 / 252,738→238,304 B; B3 bytes identical 261,016 B at q 0.2126; B4 bytes identical 51,234 B; B5 153,279→134,935 B). B5 transparent-area background remains pure white (min channel 255). Fixtures, baseline JSON and `--out` / `--compare` usage are in `bench/README.md`.

### Tests
- New suites: `capability-cache.spec.ts` (5), `dimension-surface-cache.spec.ts` (12 — reuse/release/dispose + spy integration on both ladders), `target-size-estimator.spec.ts` (13 — estimator math/clamps/fallback, 2–3 probe convergence, fast-fail, early exit, non-monotonic safety, highest-quality pick), `heic-internal.spec.ts` (7 — internal bitmap result, zero JPEG-0.95 intermediate, public wrapper close-on-throw), `rpc-transfer.spec.ts` (2), plus worker pre-decoded bitmap cases (+2) and browser `surfaceReuseProbe` (maxSizeMB + sharpen 0.5 + backgroundColor) on Chromium, Firefox and WebKit.
- Suite: **434 passed / 5 skipped / 46 files** — Statements 83.92% · Branches 78.65% · Functions 90.95% · Lines 86.60%.
- Gates: lint / `typecheck:test` clean · size-limit 14.71/20 kB main · 5.25/6 kB worker · browser smoke 17/17 · worker deep-check 12/12 · matrix 16/16 · all 5 framework examples (incl. Angular CLI hostile bundler) build.

## [1.6.0] - 2026-12-23

> **Additive Minor Release** — Fully backward compatible with `v1.5.x` APIs, defaults, and TypeScript `< 5.2` consumers. (Exhaustive switches on `CompressionErrorCode` should handle the new `'ANIMATED_IMAGE'` code; mock literals typed `PictureSet` must add `revoked: boolean`.)

### Added
- **Per-file batch error reporting (`compressAllSettled()`)** — Preserves input order, matches `compressAll()` concurrency semantics (default 2, `0`/negative = unlimited), forwards `onProgress(progress, index)`, and returns `{ ok, index, input, result, degraded } | { ok: false, index, input, error }`. `degraded: true` when `result.path === 'server-fallback'`.
- **Stateless helpers (`compressImage()`, `compressImagesSettled()`, `disposeSharedCompression()`)** — Lazy shared `ImageCompression` singleton leveraging the built-in 30s idle worker timeout.
- **Explicit Resource Management (`using` / symbol dispose)** — `ImageCompression` and `PictureSet` expose a dispose method through a conditional `MaybeDisposable` type and a runtime fallback symbol: TS 5.2+ consumers with `ESNext.Disposable` get `using` support, TS `< 5.2` consumers compile unchanged.
- **Display P3 & alpha background (`colorSpace`, `backgroundColor`, `CompressionResult.colorSpace`, `detectCapabilities().displayP3?`)** — End-to-end Worker, main-thread, sharpen-composite and stage-2 transform wiring: capability-checked p3 decode (`createImageBitmap(..., { colorSpaceConversion: 'none' })` only when the realm really reports display-p3), `backgroundColor` validated up-front (`INVALID_OPTIONS`) and re-applied on every JPEG encode in the `maxSizeMB` ladder. **Limitation:** no ICC conversion — source colors are assumed to already be in the requested space.
- **Animated image guard (`isAnimatedImage()`, `isAnimatedImageBytes()`, `animatedHandling`, `'ANIMATED_IMAGE'`)** — Zero-dependency header/chunk detector for animated GIF87a/89a, WebP (`VP8X`/`ANIM`) and APNG (`acTL` `num_frames > 1`) with a 2 MB scan cap and `'first-frame'` (default, zero overhead) / `'passthrough'` / `'error'` modes. Animated AVIF sequences are not detected; `toPictureSet()` rejects `'passthrough'` with `INVALID_OPTIONS`.
- **`PictureSet.revoked`** — Readonly getter alongside the existing idempotent `revoke()` and the new symbol-dispose support.
- **`ImageWorkerApi.compress` result now carries `colorSpace`** (the color space the Worker realm actually used).
- **`CompressionOptions.onProgress` accepts an optional second `index` argument** (passed by batch APIs).

## [1.5.0] - 2026-10-08

### Added

- **`maxPixels` — decompression-bomb guard.** A 4 KB PNG can declare 100 000 × 100 000 pixels
  (~40 GB once decoded), which used to take the tab down before any compression option could help.
  Set a pixel budget and the library refuses such a file from its **header** — one 64 KB read, no
  decode, no worker, no canvas:
  ```ts
  await svc.compress(file, { maxPixels: 40_000_000 });   // throws FILE_TOO_LARGE when exceeded
  ```
  It **throws** `CompressionError('FILE_TOO_LARGE')` instead of falling back, because quietly
  forwarding a bomb to the server fallback would defeat the budget. Header parsing covers
  PNG/JPEG/GIF/WebP; AVIF/HEIC/BMP/TIFF cannot be pre-checked. Default: no limit.
- **`readImageDimensions()`** — exported header reader (`{ type, width, height } | null`, no decode)
  for callers who want the same check before handing a file to the library.

### Fixed

- **The optional HEIC decoder can no longer hang `compress()`.** The runtime decoder (the
  `__IC_HEIC2ANY_URL` hatch and the bare `heic2any` specifier) was awaited unbounded: a URL whose
  host never answers — or a decoder that never settles — left `compress()` waiting on the browser's
  own import timeout. The import AND the decode call are now abandoned after 10 s
  (`globalThis.__IC_HEIC_DECODER_TIMEOUT_MS` overrides it) and the cascade continues.

### Security

- **Every GitHub Action is pinned to a commit SHA** (was major tags). `release.yml` carries the
  npm publish credential, so a moved/compromised tag was a publish-path risk. `# vN` comments keep
  the pins readable and Dependabot keeps them current.
- **CodeQL** (`security-and-quality` suite) and **OpenSSF Scorecard** workflows added, plus a new CI
  job `Dependency audit + signatures` (`npm audit --omit=dev --audit-level=moderate` and
  `npm audit signatures` — 243 packages verified, 63 with attestations when this was written).

## [1.4.0] - 2026-10-08

### Added

- **Strict target-size mode — `targetSizeStrict: true`.** `maxSizeMB` used to give up at quality
  0.2 / 50% dimensions, so a noisy photo could still land above the budget. Strict mode keeps
  shrinking — quality down to `minQuality` (default **0.05**), dimensions down to `minDimension` px
  on the longest edge (default **64**) — until the budget is actually met:
  ```ts
  const result = await svc.compress(file, { maxSizeMB: 1, targetSizeStrict: true });
  console.log(result.targetMet, result.outputQuality, result.outputScale);
  ```
  Resolution is preserved as long as possible (quality drops at the current size before dimensions
  shrink), and the extra encode work is bounded (≤64 ladder probes) so it cannot loop forever.
- **`minQuality` / `minDimension` options** — the floors are now caller-controlled, individually:
  `minQuality` also works without strict mode (e.g. `minQuality: 0.1` lowers the floor from 0.2);
  `minDimension` only applies to strict mode.
- **Machine-readable outcome on `CompressionResult`**: `targetMet` (budget met or not — derived
  from the FINAL output size, so a later main-thread re-encode can't invalidate it),
  `outputQuality` (quality the ladder settled on) and `outputScale` (dimension scale used).
  No more parsing `console.warn` to find out whether the target was reached.

### Changed

- **`maxSizeMB` documentation corrected.** The TSDoc/README described a fixed quality ladder
  stepping toward 0.15 and a "10% per step" dimension ladder; v1.1.0 had already replaced that with
  a binary-search for the highest quality that fits (floor 0.2) plus a 100→50% dimension ladder.
- README test count corrected (262 → 312; the suite has grown since v1.3.0).

### Notes

- Defaults are unchanged: without `targetSizeStrict`, the ladder probes the exact same
  `(width, height, quality)` sequence as v1.3.3 (asserted by tests that pin the floors), and results
  without `maxSizeMB` gain **no** new keys.

## [1.3.3] - 2026-09-19

> **Note:** `1.3.2` was prepared but never published — everything in that section ships in `1.3.3`.

### Added

- **`toPictureSet()` — responsive `<picture>` output in one call** (C4). Runs the compressor once per
  format the browser can *actually* encode (AVIF → WebP → the caller's fallback, JPEG by default),
  skips formats the engine cannot produce, and returns object URLs plus ready-to-paste markup:
  ```ts
  const set = await toPictureSet(file, { maxWidthOrHeight: 1600 });
  container.insertAdjacentHTML('beforeend', set.html);
  set.revoke(); // releases every object URL it created
  ```
  Sources are ordered best-first as `<picture>` requires, and nothing is advertised that wasn't
  actually encoded (verified in real engines — WebKit encodes AVIF but **not** WebP, where canvas
  silently returns PNG).
- **`options.maxConcurrency`** (C3) — `compressAll(files, options, maxConcurrent)` forced callers to
  pass an empty options object just to reach the third argument. The option is now the supported
  form; the positional argument still works and is deprecated. Applies to `compressAll()` and
  `compressAll$()`. Both paths are covered by tests that MEASURE peak parallelism.
- **A real HEIC fixture and pixel-verified HEIC tests** — `test/fixtures/sample.heic` (real
  HEIF/HEVC 320x240, produced by macOS ImageIO), the ImageIO decode as ground truth
  (`sample.reference.png`), a regeneration script, and `src/heic-fixture.spec.ts` (13 tests) that
  check the fixture is a real ISO-BMFF container, that the decoder receives the exact file bytes
  (size + FNV-1a), and that the pixels survive the whole cascade.
- **Real-decoder verification**: `npm run test:heic2any` (`test/heic2any-real.mjs`) drives the
  genuine `heic2any@0.0.4` UMD bundle in real Chrome — main thread, inside the Worker, and through
  the default cascade — comparing against the ImageIO ground truth (mean Δ ≈ 1.7/255). It also has
  a plain-Node mode (`test/heic-hatch-node.mjs`) proving the hatch's runtime import works outside a
  bundler. A nightly workflow runs it, because it downloads a 1.35 MB third-party bundle.
- **Cross-engine browser matrix** (`npm run test:matrix`, CI job `browser-matrix`) — Firefox and
  WebKit via Playwright, driving the same smoke page + harness as the Chromium suites. First run
  showed exactly why it was needed: neither engine has WebCodecs, and WebKit cannot encode WebP.

### Changed

- **HEIC decoding no longer uses `eval`.** The `__IC_HEIC2ANY_URL` hatch loaded the decoder
  through `eval("import('<url>')")`, which required `script-src 'unsafe-eval'` in the page CSP
  and is reported by supply-chain scanners (Socket et al.) as *dynamic code execution*. It is
  now a plain runtime dynamic `import()` of the same variable — verified to behave identically
  in Vite and in Angular CLI's esbuild (both leave a variable-specifier import as a runtime
  import instead of bundling it). Strict-CSP sites no longer need an escape hatch; the only
  remaining CSP requirement for HEIC is `'wasm-unsafe-eval'`, which the optional WASM decoder
  needs — **corrected in the demo work below:** `heic2any@0.0.4` also calls `new Function()` in
  its Emscripten glue, so a page that uses the heic2any decoder needs `script-src
  'wasm-unsafe-eval' 'unsafe-eval'`. The library itself still contains no eval. Verified against
  compress.gkz.info: with the directive absent the decode failed with
  `new Function (<anonymous>)` as the CSP violation and succeeded once it was allowed.
- **`heic2any` stays declared as an *optional* peer dependency** (it was briefly dropped and
  restored in the same release — do not drop it again). The declaration is **load-bearing for
  bundler consumers**, not just metadata: the library's fallback is a literal
  `import('heic2any')`, and Vite/Rollup treat a bare import that the importing package declares
  in `peerDependencies` as an intentional optional peer (externalized with a warning). Remove
  the declaration and every Vite consumer's build dies with
  `Rollup failed to resolve import "heic2any"`, even if they never touch HEIC — verified by
  A/B on all five examples (with peer: 5/5 build · without peer: 5/5 fail). `optional: true`
  keeps `npm install` from forcing the package on consumers.
- **`sharpen` now runs inside the Worker** (C1). It was main-thread-only — the same class of UI jank
  already fixed for transforms (1.2.0) and the target-size ladder (1.3.0). The mask is applied to
  the pixels each worker encode path is about to encode — the plain encode, the transformed encode,
  and *every* ladder step (a step that re-draws the source must re-apply the sharpen, exactly like
  `drawTransformed()` re-applies rotate/mirror). Still skipped for lossless PNG. Evidence: worker
  tests assert the pixels change, that the change is deterministic, and that the dark side of a step
  edge brightens next to the edge; the Chromium suite measures the same effect off-thread.
- **HEIC decoding now happens in the Worker too** (C2). `decodeHeicBitmap()` chains native
  `ImageDecoder` → a pre-installed decoder global → the `__IC_HEIC2ANY_URL` module → the bare
  specifier, all with plain runtime imports. Because a Worker has its own global scope, the service
  forwards the page's hatch URL as `options.__heic2anyUrl`. If the Worker cannot decode (no native
  codec and no decoder module) the cascade decodes on the main thread once before the next path, so
  nothing regresses on engines without a Worker. Verified with the real heic2any bundle logging from
  the Worker realm, and in the cross-engine matrix.
- **Cooperative `AbortSignal` still stops at stage boundaries** — unchanged, and now explicitly
  documented: a Worker RPC in flight cannot be interrupted mid-decode.
- Deliberately **not** changed: the sharpening formula itself. Measurement showed the existing
  additive unsharp mask (blur at 1/4 scale + `lighter` composite) clips highlights at 255 and
  produces a halo rather than more edge energy, so tests assert the halo it actually produces
  instead of claiming "sharper". Reworking the kernel is a separate, behaviour-changing task.

### Fixed

- **Build could not resolve the new Worker HEIC import.** `esbuild` tried to bundle the optional
  `heic2any` specifier; all three outputs (worker, ESM, CJS) now declare `external: ['heic2any']`,
  matching how the declaration works for consumers. The dead `logOverride: { 'direct-eval' }` from
  the eval era is gone with it.
- **HEIC error message** now tells the caller how to fix it (`__IC_HEIC2ANY_URL` is forwarded to the
  Worker) instead of only "not supported in this browser".

- **Spec files are type-checked now.** `npm run lint` uses `tsconfig.json`, which excludes
  `**/*.spec.ts`, so type errors had silently accumulated in the test suite (13 of them).
  Added `npm run typecheck:test` (`tsc -p tsconfig.test.json`), wired into CI, the release gate
  and `prepublishOnly`, and fixed every error: `Buffer → BlobPart` mismatches, index-signature
  access in `rpc.spec.ts`, a `compressAll$` batch type mismatch in `streaming.spec.ts` (the batch
  is `(CompressionResult | null)[]` since v1.2.0) and dead mock properties. One test that only
  asserted `expect(true).toBe(true)` now counts `close()` calls on the caller's bitmap, so "the
  helper must not close its input" is verified rather than assumed.
- **Stale framework claims.** Docs and the examples landing page described the Angular example
  as "Angular 17 + Analog/Vite" while it runs Angular 18 — corrected in the deploy workflow,
  `examples/angular/README.md`, the example component header and `docs/EXAMPLES.md`.

### Added

- **Tarball now ships the docs and changelog**: `CHANGELOG.md`, `docs/BROWSER_COMPAT.md` and
  `docs/SERVER_FALLBACK.md` are included in `files`, so consumers can read release history and
  the per-bundler matrix offline (previously only `dist/`, README and LICENSE were published).
- **Browser test for the HEIC hatch** — `npm run test:worker` gained a 12th case that serves a
  fake decoder module, points `__IC_HEIC2ANY_URL` at it, compresses a HEIC-typed file and
  asserts the module was fetched (HTTP 200) *and executed* with no eval involved. `test/fake-heic-decoder.mjs`
  is the stand-in decoder. All 12 cases pass on Chrome 152 (and the 9-case smoke suite is
  unchanged).

## [1.3.1] - 2026-09-19

### Added

- **Real-browser verification** (`npm run test:browser`, CI job `browser-smoke`) — a
  Puppeteer-driven suite that loads the **built** bundle in real Chromium and asserts:
  each cascade path via `forcePath`, `server-fallback` returning the original bytes,
  the `maxSizeMB` budget, the `__IC_WORKER_URL` escape hatch, and that a worker URL
  which 404s makes the cascade fall back instead of hanging. The unit suite cannot
  reach any of that (happy-dom + `@napi-rs/canvas` polyfill). Verified on Chrome 149
  and 152: 9/9 cases pass.
- **`examples/angular-cli/`** — Angular CLI 18 app on the `application` (esbuild)
  builder: the hostile-bundler case. CI builds it and drives the production build in
  Chromium (`test/angular-cli-e2e.mjs`, job `angular-cli-build`).
  **Finding it pins down:** Angular CLI does NOT emit a worker chunk for a
  `node_modules` `new URL('./worker.js', import.meta.url)` — the app silently
  degrades to `canvas-main` (and hung forever before the rpc fail-fast fix). Recipe
  verified in-browser: copy `dist/worker.js` next to the bundles via an asset glob
  (`{"glob":"worker.js","input":"node_modules/@gkzlabs/image-compression/dist","output":"."}`)
  → `webcodecs-worker`, 77% smaller, no code change. Documented in
  `docs/BROWSER_COMPAT.md` ("Worker resolution per bundler").
- **Coverage is real now** (`npm run test:coverage`) — `@vitest/coverage-v8` with v8
  provider, lcov + json-summary reporters, and thresholds as a CI gate
  (lines/statements ≥ 60, branches ≥ 70, functions ≥ 80; measured 69.9 / 75.4 / 87.2).
  The CI `coverage` artifact step previously uploaded nothing: no provider was
  installed and `npm test` never passed `--coverage`. `if-no-files-found: error` now
  makes that failure mode loud.

### Fixed

- **`rotate`/`mirror` + `maxSizeMB` lost the transform (v1.3.0 regression)** — when the
  target-size ladder moved into the Worker, the ladder drew the raw decoded bitmap
  instead of the transformed one. Because the reported dimensions come from the
  transform output, the result *looked* right (portrait dims for `rotate: 90`) while the
  pixels were the un-rotated image stretched into the box. Fixed by extracting the
  single-draw transform math into `drawTransformed()` (src/worker-helpers.ts) and using
  it for both the initial encode and every ladder step. Caught by a pixel-level check —
  dimension assertions alone cannot see it.
- **`dispose()` / `terminate()` during an in-flight compression hung forever** —
  `Worker.terminate()` drops pending RPC calls without settling them, so
  `await compress()` never resolved if the worker was torn down mid-encode (e.g. a
  component destroyed while a 4000×3000 photo was still processing). The RPC layer now
  exposes `__dispose()`, which `terminate()` calls first so in-flight calls reject
  (`ABORTED`) and the cascade continues.
- **The idle-shutdown timer could kill its own busy worker** — the 30s idle timer was
  armed when the worker was acquired, so any compression slower than 30s (large scans,
  slow phones) had its worker terminated mid-flight, i.e. the hang above. The timer is
  now suspended for the duration of a worker call.
- **Progress-callback leak** — every `compress()` call that passed `onProgress`
  registered a callback in `rpc.ts`'s module-level registry and never released it, so
  long upload sessions grew the map (and kept user closures reachable) without bound.
  Callbacks are now dropped when the call settles.
- **`stripExif` is documented as the no-op it always was** — the option is never read by the
  pipeline (re-encoding always discards EXIF/XMP/GPS; `passThroughUnderBytes` is the way to keep
  originals untouched). It is now `@deprecated` in the types and in the README instead of
  implying it controls metadata output.
- **A worker that fails to load no longer hangs `compress()`** — a worker URL that 404s (or a
  worker that dies while loading) fails asynchronously, so `new Worker()` never throws and the
  old code waited forever for a reply that could not arrive. `rpc.ts` now rejects every in-flight
  call on the worker's `error`/`messageerror` events, and `ImageCompression` drops the dead
  worker, so the cascade continues on `canvas-main` as designed.
- **Worker fallback URL is sub-path safe** — strategy 3 used to be the root-absolute
  `/image-compression.worker.js`, which 404s for apps deployed under a sub-path. It is now
  resolved against `document.baseURI`.
- **`SECURITY.md` claimed "No eval or dynamic code execution"** while `src/heic.ts` uses
  `eval("import('<url>')")` for the optional `heic2any` hatch. The policy now documents that
  path, its `script-src 'unsafe-eval'` requirement, and the alternatives (native `ImageDecoder`,
  pre-decoding HEIC, or simply not setting `__IC_HEIC2ANY_URL`). Supported-versions table
  refreshed (1.2.x/1.3.x).
- **README** — removed two stale claims: a `src/transforms.test.ts` that does not exist and a
  Playwright e2e suite that is not in the repo. The skipped-test notes now state the real
  situation (unit tests run on happy-dom; real-browser coverage comes from the bench harness).
- **Stale comments/docs** — `scripts/build.mjs` described a Blob-URL worker inlining that has no
  implementation (no `src/worker-source.ts`; `__WORKER_SOURCE__` was defined by esbuild but never
  consumed) → dead define and comments removed; `types.ts` no longer references Comlink (replaced
  by the in-repo rpc layer in v0.11.0); the deprecated `result.blob` note now says v2.0 instead
  of v1.0.

### Changed

- **`resolveWorker()` was duplicated** in `src/service.ts` and `src/worker-resolution.ts`, and the
  spec only covered the copy consumers never load. It now lives once in `src/worker-resolution.ts`
  and is re-exported from `service.ts` (public API unchanged), so the tests cover the shipped code.
- **Build output is quiet** — esbuild's `direct-eval` warning is silenced at the source
  (`logOverride` in `scripts/build.mjs`) instead of being explained away in a CI variable.
- Deploy workflow injects the real package version into the examples landing page
  (`__LIB_VERSION__` ← `package.json`), so it can no longer drift (it was showing v1.0.2).

### Tests

- 241 → **262** passing (27 spec files):
  - 6 pixel-level regression tests for the transform-aware target-size ladder
    (`src/encode-with-target-size.spec.ts`) and 3 RPC lifecycle tests
    (`__dispose`, no-callback-leak).
  - **`src/worker.spec.ts` — the worker ENTRY is now unit-tested.** `src/worker.ts`
    used to report 0% coverage because only a real Worker could reach it. The spec
    imports it for real (which runs `expose(api)`), captures the RPC replies, and
    drives `compress()` / `getWorkerCapabilities()` / `supportsHEIC()` /
    `probeWorkerPath()` against the REAL canvas polyfills — covering option
    plumbing (`__path`, transforms, `maxSizeMB`), the HEIC rejection path and the
    capability probes. worker.ts: 0% → **75.1%** (100% of functions); project
    lines 70.4 → **76.7%**.
  - Test-infra fix found while writing it: the `createImageBitmap` polyfill threw
    away the backing pixels (`new ImageBitmapPolyfill(w, h)` with no canvas, and a
    decoded `Image` stored where @napi-rs/canvas only unwraps a CanvasElement), so
    any "decode a blob then assert pixels" test was asserting on a blank bitmap.
    It now decodes into a real canvas — pixel assertions are genuine.
  - Coverage gate ratcheted up: lines/statements ≥ 70, branches ≥ 70, functions ≥ 85.
- Real-browser suites added: `npm run test:browser` (9 cases — every cascade
  path, escape hatch, worker-404 fallback) and `npm run test:worker` (11 cases —
  dedicated-worker evidence, worker.js HTTP 200, measured main-thread gaps,
  rotate/mirror pixel checks incl. combined with `maxSizeMB`, worker reuse,
  mid-flight dispose). Both run in CI on real Chromium.

## [1.3.0] - 2026-09-13

### Added

- **`maxSizeMB` target-size re-encode now runs IN THE WORKER** — previously the
  binary-search quality + dimension ladder (`reachTargetSize`) always re-encoded
  on the main thread, so large files + a size budget janked the UI. The ladder
  math is extracted into a **canvas-agnostic** `shrinkToTargetSize()` helper
  (`src/target-size.ts`) that both contexts share:
  - **Worker path** (`webcodecs-worker`/`offscreen-worker`): runs the ladder via
    `OffscreenCanvas.convertToBlob` (`encodeWithTargetSize`) — off the main
    thread, no jank.
  - **Main-thread fallback** (`canvas-main`, or any device WITHOUT a Worker):
    the existing `reachTargetSize` still runs the ladder via `toBlob` — the
    library continues to work on every device, exactly as before.
- **`__targetSizeApplied` internal guard** — `targetSizeHandledByWorker()`
  detects when a Worker path already reached the size target, so the main-thread
  `reachTargetSize()` becomes a no-op (no double re-encode). On non-Worker
  devices it's never set → the main-thread ladder runs as the universal
  fallback.

### Changed

- `reachTargetSize` refactored to delegate to the shared `shrinkToTargetSize`
  ladder (same behavior, same tests, minus the duplicated loop).
- Docs refreshed for v1.2.0 (README test count 222, BROWSER_COMPAT, example
  versions) — this release's doc updates + the in-worker target-size feature.
- Tests: 222 → **238** (13 ladder tests + 3 device-fallback integration tests).

## [1.2.0] - 2026-09-13

### Added

- **Transforms run inside the Worker** — `rotate`/`mirror`/exact `width`/`height`
  are now handled by `webcodecs-worker` / `offscreen-worker` paths via a new
  single-draw helper `encodeOffscreenWithTransforms()`, instead of falling
  through to `canvas-main`. This fixes the main-thread UI jank on large
  (>100KB) files that requested transforms. Chrome-149-safe by construction:
  the transform draws the source ONCE onto the final encode OffscreenCanvas
  under a ctx transform (translate→rotate→mirror→scale) then `convertToBlob` —
  no `transferToImageBitmap` chain, so it can't hit the historical
  "image source is detached" race. The service tags `__transformsApplied` so
  the main-thread `applyTransformsIfRequested()` stage no-ops (no double-apply).
  The 100KB Worker-size threshold is preserved (tiny files still go to
  `canvas-main` — Worker overhead exceeds the savings).
- **CJS build (`dist/index.cjs`)** — the package now ships both ESM and CJS,
  with a `require` condition in `exports` and `main` → `index.cjs`. Unblocks
  Node / SSR-framework consumers (Next.js, Nuxt) that compile to CJS, and
  server-side use. `npm pack` + `require()` verified end-to-end.
- **`docs/SERVER_FALLBACK.md`** — reference for building the server endpoint
  that `server-fallback` results upload to (sharp Node reference, client-server
  contract table, security notes).
- **CI: `cjs-smoke` job** — builds then `require()`s the CJS bundle on every
  PR/push, guarding against `exports`/`main` regressions. Plus the existing
  `lockfile-sync` job (added with the v1.1.1 lockfile fix).

### Changed

- **Worker progress path label fix** — in-worker progress events were
  hardcoded to `webcodecs-worker`; they now report the real path (e.g.
  `offscreen-worker`). The service sets `options.__path` (and `executeWorkerPath`
  force-tags it) so the worker labels events correctly.
- **`compressAll()` return type** — now `Promise<(CompressionResult | null)[]>`
  to reflect that failed files are `null` in-place when `continueOnError: true`.
  Same for the `compressAll$()` final emission and `isBatchResult()` guard.
- **DevDependencies** — vitest 1.6 → 3.2, size-limit 12 → 13, `@types/node` 20
  → 22. `happy-dom` intentionally kept at 15 (v20 broke the canvas-backed test
  setup AND has a published OSV advisory).
- **README** — `compressAll()` null semantics documented; test-count badge is
  no longer a hardcoded number; test count updated to 222.

### Internal

- `resizeExact` / `applyTransforms` exports annotated as maintained for public
  API backward-compat only (runtime paths draw inline for Chrome-149 safety).
- 13 new tests (222 passing / 5 skipped): `encodeOffscreenWithTransforms`
  (transform dims, aspect, no bitmap close, extreme-ratio clamp), worker-path
  progress label, and `selectPaths` keeps Worker paths under transforms.

## [1.1.1] - 2026-08-12

### Fixed

- **Worker paths crashed with `DataCloneError` whenever the caller passed an `AbortSignal`** — `executeWorkerPath()` stripped `onProgress` before posting to the worker but not `signal`. An `AbortSignal` is not structured-cloneable, so `postMessage` threw `DataCloneError: The object can not be cloned`, `webcodecs-worker` AND `offscreen-worker` both failed, and the cascade silently fell back to `canvas-main` — a performance + worker-speed regression invisible to the caller. Caught live on the compress.gkz.info demo (the Cancel button's signal exposed it, 2026-08-12). Fix: strip `signal` alongside `onProgress` before the RPC postMessage — cancellation is a main-thread concern (`checkAborted()` fires at stage boundaries); the worker can't be aborted mid-RPC anyway. Regression tests in `src/signal-worker.spec.ts` (a fake worker whose `postMessage` structured-clones the message — non-cloneable values throw exactly like a real browser).

## [1.1.0] - 2026-08-12

### Added

- **Multi-step downscale (`downscaleInSteps`)** — downscaling now happens in ~50% halving steps instead of a single `drawImage`. Each step's scale factor stays ≤ 2× (the same technique Sharp/ImageMagick use), which preserves noticeably more edge detail on large downscales (e.g. 4000px → 2048px). Used by both the Worker path (`resizeOffscreen`) and `canvas-main`. Cost: 1-2 extra canvas draws (~2-3 ms on a 4K→2048px downscale).
- **`sharpen` option (0..1, default 0 = off)** — optional unsharp-mask pass after resize, before encoding. Canvas-only (no WASM, keeps the zero-dependency promise), runs on the main thread, skipped for lossless PNG. Measured cost: ~1-3 ms on typical hardware, only when enabled.
- **`qualityBoost` option (default false)** — when the output format is WebP or AVIF, `quality` is mapped up +0.1 (e.g. 0.85 → 0.95). On photo-like content (WebP is ~30% smaller than JPEG at equal quality) the output lands near the JPEG-at-`quality` size while looking sharper. ⚠️ Measured caveat: on low-detail content the WebP advantage shrinks and the boosted output can grow 1.5-2× vs plain WebP — prefer `maxSizeMB` for hard size budgets.
- **Binary-search quality in `maxSizeMB` mode** — `reachTargetSize()` now binary-searches the quality range `[0.2, quality]` (~6 encodes, bounded) to find the HIGHEST quality that still fits the target, instead of the old fixed ladder `[0.85, 0.7, 0.5, 0.3, 0.15]` which overshot and wasted quality. The caller's base quality is probed first — the common "fits at base quality" case still returns in a single encode.

### Fixed

- **Infinite-loop hang on 0 / NaN / negative target dimensions** — `width: 0` or extreme aspect ratios (e.g. 8192×1 where ratio math rounds the short edge to 0) previously reached `downscaleInSteps` with a 0 target and spun forever in the halving loop (`Math.round(1/2) === 1` → `curW` stalled at 1). All targets are now clamped to ≥ 1px (a valid, decodable output) in `downscaleInSteps()`, `resizeOffscreen()`, and the `canvas-main` path. Regression tests in `src/quality.spec.ts` (would hang vitest if the guard regressed).
- `maxSizeMB` binary search is bounded (≤ 6 search encodes + 2 probes) with explicit `lo > hi` termination — no unbounded loop on any input.

### Changed

- **Bench harness** (`bench/runner.mjs` + `bench/harness.html`) now runs a 6-scenario **feature comparison matrix** per fixture (baseline, canvas-baseline, sharpen, WebP, WebP+boost, maxSizeMB) to isolate each feature's cost on vs off. The scenario list is identical across versions, so it runs unmodified against a v1.0.x build for honest A/B — archived as `bench/results/BENCHMARKS-v1.0.3.md` / `latest-v1.0.3.json`.
- Tests: 194 → **207** (13 new in `src/quality.spec.ts`).

## [1.0.3] - 2026-08-10

### Added
- **`unpkg` / `jsdelivr` / `browser` fields** — the ESM bundle is now directly loadable from CDNs (`https://cdn.jsdelivr.net/npm/@gkzlabs/image-compression`), no config needed.
- **`sideEffects: false`** — bundlers (Vite/Rollup/Webpack) can now tree-shake harder; the package is a pure module.
- **`exports["./package.json"]`** — consumers can now read the version via `import pkg from '@gkzlabs/image-compression/package.json'` instead of reaching into `node_modules` (fixes the wrapper-demo hack).
- **Socket.dev badge** in the README.

### Changed
- **CI runs Node 22** (was 20) across all workflows (ci/bench/deploy/release) — current LTS, faster, future-proofs OIDC publishing.
- **`tsconfig.build.json` excludes `__stubs__`** + build script strips `dist/__stubs__` — test-only HEIC stubs no longer ship in the npm tarball (was leaking 4 files into every publish).

### Fixed
- npm tarball now only contains `dist/`, `README.md`, `LICENSE` (source maps included) — no test artifacts.

## [1.0.2] - 2026-08-10

### Fixed
- **`maxWidthOrHeight: 0` (or negative) now means "no resize"** instead of crashing the cascade. Previously 0 computed a 0×0 target canvas → `transferToImageBitmap()` threw "ImageBitmap construction failed" on every worker path, forcing `server-fallback`. Now `resizeOffscreen()` and the canvas-main path both treat `<= 0` as keep-original-size. Verified by 6 new tests (`src/no-resize.spec.ts`).

## [1.0.1] - 2026-08-10

### Fixed
- **Format fallback is now surfaced** — when the requested output format can't be encoded by the browser (e.g. `image/avif` on Safari, or AVIF→WebP on Chrome), `compress()` emits a `detecting` progress event explaining the fallback (`⚠️ image/avif encode not supported in this browser — using image/webp instead`) instead of silently returning a different format. Consumers can display this via `onProgress` / `compress$()`.

## [1.0.0] - 2026-08-10

### Added
- **`maxSizeMB` target-size mode** — guarantee the output fits under a size budget. `reachTargetSize()` re-encodes iteratively: quality ladder (from `quality` down to 0.15) at the same dimensions, then a dimension ladder (10% steps down to 50%) if still too large. Returns the smallest result that meets the target; falls back to the smallest achievable output with a warning when the target is physically unreachable. No-op for `passthrough` / `server-fallback`.
- **AVIF output format** — `format: 'image/avif'` is now a valid `OutputFormat`. AVIF encodes 30-50% smaller than JPEG at equivalent quality. `resolveOutputFormat()` probes the browser's encoder support and falls back `avif → webp → jpeg` on browsers that can't encode AVIF (e.g. Safari) — preventing the silent `toBlob` fallback to lossless PNG that would produce a *larger* file.
- **`canEncodeFormat()` / `resolveEncodeFormat()`** — exported helpers to probe which output formats the current browser can actually encode.
- **Zero runtime dependencies** — Comlink replaced with an in-repo RPC layer (`src/rpc.ts`, ~1KB minified): plain `postMessage` with id-mapped method calls and a callback registry for progress events. `package.json` `dependencies` is now `{}`.

### Changed
- **1.0.0 milestone** — stable public API. The `blob` result field remains as a deprecated alias for `file` (removal scheduled for 2.0).
- Worker `compress(file, options, onProgress)` now actually receives `onProgress` — pre-1.0.0 the worker only accepted `(file, options)`, so worker-path progress events were silently dropped. Progress events now flow end-to-end from the worker to the caller.
- `bench/runner.mjs` + `bench/harness.html` no longer vendor Comlink (no import map needed — bundle is self-contained).

### Fixed
- Worker progress callbacks were never delivered (worker signature accepted only 2 args while the main thread passed `onProgress` as arg 3). Fixed as part of the RPC migration.

## [0.10.26] - 2026-06-21

### Added
- **Benchmark suite** (`npm run bench`) — runs all 3 cascade paths (`webcodecs-worker` / `offscreen-worker` / `canvas-main`) in headless Chromium against deterministic fixtures, writes `bench/results/BENCHMARKS.md` (TL;DR + Verdict + inline SVG bar charts) and `bench/results/latest.json`.
- **Live interactive benchmark dashboard** at [gkzlabs.github.io/image-compression/bench/](https://gkzlabs.github.io/image-compression/bench/) — Chart.js horizontal bar charts per fixture (median + best), theme-aware (light/dark), auto-updated weekly by `.github/workflows/bench.yml`.
- **Path-forcing technique** in `bench/harness.html` — patches `ImageDecoder` and `Worker` via `page.evaluate` (more reliable than `--disable-features` flags because the lib uses optimistic capability detection).
- **Real framework brand logos** in README + Pages landing (`docs/assets/logos/{react,vue,svelte,angular,javascript}.svg`) — replaces emoji placeholders with simpleicons.org SVGs.
- `npm run bench:fixtures` script — regenerates deterministic JPEG fixtures.

### Changed
- README: all relative links → absolute GitHub URLs (so they work on both github.com AND npmjs.com where relative paths don't resolve).
- GitHub Pages workflow (`deploy-examples.yml` → `Deploy Examples + Bench to GitHub Pages`) also deploys the bench dashboard + logo assets to `/bench/` and updates the landing page to use real logos.
- GitHub Pages landing page now has 6 cards (5 frameworks + Benchmarks).

## [0.10.25] - 2026-06-20

### Changed
- CI: bump `actions/download-artifact` v4 → v8 (via Dependabot PR #5).

### Fixed
- Docs: regenerated `docs/api/` TypeDoc output with GitHub source links. Previous build had stale `gitlab.com` URLs from when the project lived on GitLab. Updated `typedoc.json` to use the `github` git remote explicitly.

## [0.10.24] - 2026-06-20

### Changed
- `homepage` field now points to the GitHub Pages demo.
- Added `demo` and `live-demo` keywords for npm search discoverability.

### Added
- **Live Demo CTA** at the top of the README, linking to https://gkzlabs.github.io/image-compression/.
- `bugs.url` field in `package.json` (was missing).

## [0.10.23] - 2026-06-20

### Changed
- CI: bump `actions/setup-node` v4 → v6, `actions/checkout` v4 → v7, `actions/upload-artifact` v4 → v7, `softprops/action-gh-release` v2 → v3 (via Dependabot).
- CI: size job now downloads the `dist` artifact from the build job (fixes "Size Limit can't find files at dist/index.js" error).
- First release published via **OIDC trusted publishing** (no NPM_TOKEN needed).

## [0.10.22] - 2026-06-20

### Changed
- **Package renamed**: `@GKz/image-compression` → `@gkzlabs/image-compression` (npm requires lowercase scopes; switched to the `@gkzlabs` scope to match the npm user that owns this package).
- **Repository moved**: GitLab (private) → GitHub at [gkzlabs/image-compression](https://github.com/gkzlabs/image-compression).

### Added
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) — lint, test, build, size on every PR.
- GitHub Actions release workflow (`.github/workflows/release.yml`) — publishes to npm via **OIDC trusted publishing** (no NPM_TOKEN secret).
- Dependabot configuration for npm + GitHub Actions (weekly).
- `CODEOWNERS` — `@gkzlabs` owns critical paths.
- `CODE_OF_CONDUCT.md` (Contributor Covenant v2.1).
- Issue templates: bug report, feature request, question.
- Pull request template with full pre-merge checklist.

## [0.10.15] - 2026-06-20

### Added
- **`examples/angular/`** — minimal Angular 17 standalone example.
  - **13 files** (vs the original 39-file `angular-image-compression` repo)
  - Uses Angular 17 `signal()` + `computed()` for state management
  - Uses Angular 17 `@if`/`@for` control flow syntax
  - Same UI as react/vue/svelte/vanilla examples
  - Build scripts: `build-worker.js` + `copy-heic2any.js` (Angular-specific)
- **`examples/README.md`** updated to include Angular row in comparison
  table and `When to use` list. Quick-start includes Angular port (4200).

### Note
The original `angular-image-compression` repo (39 files, includes Karma
unit tests, Playwright E2E tests, 16MB test fixtures, etc.) is left
intact for users who want the full production setup. The new
`examples/angular/` is a **minimal reference** matching the other
framework examples — pick whichever fits your needs.

### Added
- **`examples/` directory** with 4 standalone Vite projects:
  - `examples/react/` — React 18 + TypeScript (uses hooks)
  - `examples/vue/` — Vue 3 + TypeScript (Composition API + `<script setup>`)
  - `examples/svelte/` — Svelte 4 + TypeScript (reactive `let` bindings)
  - `examples/vanilla/` — TypeScript + raw DOM (no framework)
  - `examples/README.md` — comparison table, when-to-use guide, common
    patterns

### Refactored (v0.10.13)
- **Extracted `src/heic.ts`** — `tryDecodeHEICLazy()` + `isHEICFile()`. service.ts
  re-exports for backwards-compatible public API.
- **Extracted `src/worker-resolution.ts`** — `resolveWorker()` + `VERSION_TAG`.
  service.ts re-exports for backwards-compatible public API.
- **service.ts: 1453 → 1340 lines** (8% reduction). Further extraction
  (path executors → `src/paths/`) deferred — would require re-architecting
  the ImageCompression class to pass shared state (Worker, capabilities)
  between modules.

### Changed
- **Test file naming:** Renamed all `.test.ts` → `.spec.ts` (8 files) for
  consistency with the existing `.spec.ts` files. The project now uses
  one convention (specification-style). Updated `vitest.config.ts` to
  match.
- **GitLab CI:** Added `.gitlab-ci.yml` with 4 stages (lint, test, build,
  size) running on `node:20-alpine`. Build artifacts cached between jobs.

### Added
- **`size-limit` bundle budget:** 70 KB main, 10 KB worker. Current actual:
  12.34 KB / 1.82 KB (well under). Wired into `npm run size` and
  `prepublishOnly`.
- **Typedoc API docs:** `typedoc.json` config + `npm run docs` → outputs
  to `docs/api/`. Excludes private/internal members and test files.
- **`docs/BROWSER_COMPAT.md`:** Comprehensive browser-support matrix
  covering all cascade paths, feature detection, HEIC support, and known
  browser quirks (Safari module-worker issues, Chrome 149 detach, etc.).

### Changed
- **Production cleanup:** Removed broken CJS export from package.json
  (`./dist/index.cjs` was declared but never generated — caused `require()`
  imports to fail with MODULE_NOT_FOUND). Package is now ESM-only.
- **Version-driven cache buster:** `__BUILD_VERSION__` constant is injected
  via esbuild `--define` at build time. The runtime worker URL now embeds
  the actual package version (`?v=0.10.11`) instead of a `Date.now()`
  timestamp, so the browser can cache the worker across page loads (same
  version = cache hit, new version = fresh download).
- **Build script:** `npm run build` now uses esbuild (`scripts/build.mjs`)
  instead of tsc, gaining `--define` support. tsc is still used for
  `.d.ts` generation (esbuild doesn't emit declarations).

### Fixed
- **Worker resolution test** now matches any version string instead of the
  previously hard-coded `?v=4`.
- **`declare global`** wrapper added for `__BUILD_VERSION__` so it's
  properly visible from all files in the bundle.

### Fixed
- **CRITICAL: exact width/height options no longer fail with `InvalidStateError`**
  in Chrome 149. The previous v0.10.9 2-stage pipeline (Worker resize +
  main-thread transform via `transferToImageBitmap`) triggered
  Chrome 149's "image source is detached" bug when transforms chained
  after the initial transfer. Three coordinated fixes:

  1. **`selectPaths` now skips Worker paths when a transform is requested**.
     Files >100KB with rotate/mirror/width/height go straight to
     `canvas-main`, which has a single in-place pipeline that doesn't
     hit the Chrome 149 detach race.
  2. **`executeCanvasMainPath` no longer calls `resizeExact` + `transferToImageBitmap`**
     in the resize step. It draws the source bitmap directly onto the
     final encode canvas at the target dimensions (skips the
     intermediate transfer). For transform requests this avoids the
     double-transfer (applyRotation + resizeExact) that triggered detach.
  3. **`applyTransformsIfRequested` is a no-op for `canvas-main` results**.
     The canvas-main pipeline already applies transforms itself;
     calling Stage 2 again would double-apply (rotate 90° twice = 180°).

  Net effect: transforms now work correctly on all paths for all
  browser versions, including Chrome 149+. The trade-off is that
  transform requests on large files (>100KB) skip the Worker
  speedup — but the transform step is the bottleneck anyway.

- **`onRotateChange` event handler in the Angular demo UI**: the rotate
  `<select>` was passing a string value ("90") to a `number` field.
  `ctx.rotate(("90" * Math.PI) / 180)` evaluated to `NaN` in the
  OffscreenCanvas rotation, causing the transform to silently fail.
  Now coerced to number in the change handler.

### Notes
- `applyTransformsIfRequested` is now effectively only a safety net
  for `webcodecs-worker`/`offscreen-worker` results. In normal flow
  (`selectPaths` skipping Worker for transforms), it's a no-op.
- The original 2-stage design is preserved as defensive code: if
  someone overrides `selectPaths` to allow Worker + transform, the
  Stage 2 fallback still tries to apply transforms (with a simpler
  direct-draw implementation that avoids the transfer chain).

## [0.10.9] - 2026-06-20

### Added
- **Compress-then-Transform pipeline** — fixes the silent drop of manual
  `rotate`/`mirror`/`width`/`height` options in the Worker path (a
  v0.10.7 side effect of removing the `applyTransforms` call from
  `worker.ts`). Two-stage pipeline:
  1. Stage 1: Worker path does resize+encode exactly as before (no
     transforms). No detach risk, no behavior change for users who
     don't request transforms.
  2. Stage 2: When transforms are requested, decode the compressed
     output on the **main thread**, apply `applyTransforms` (combined
     rotate+mirror+exact-resize in a single OffscreenCanvas draw),
     then re-encode via `canvas.toBlob`.

  Why this design:
  - Worker keeps its resize/encode speed (Stage 1) — no perf regression
    for users not using transforms.
  - Transforms run on main thread where `applyTransforms` is safe
    (no module-worker bitmap detach race).
  - Net cost for users requesting transforms: 1 extra decode + 1
    extra encode round-trip on the already-compressed output (small,
    fast). For users NOT requesting transforms: zero overhead
    (the helper is a fast-path no-op when no transform options are
    set).

### Exposed for testing
- `ImageCompression.applyTransformsIfRequested` — was `private` in
  v0.10.8. Now `static` so it can be unit-tested directly without
  going through the full `compress()` cascade (avoids the happy-dom
  canvas limitation in the test environment). All production
  callers in `service.ts` use the static call.
- `ImageCompression.buildResult` — promoted to `static` (was
  `private`) for the same reason. No behavior change.

### Fixed
- **Test environment gap**: `vitest.setup.ts` now polyfills
  `HTMLCanvasElement.prototype.getContext('2d')` and `.toBlob(...)`
  to use `@napi-rs/canvas`. happy-dom's default implementations
  return `null`/no-op, which silently broke any test that exercises
  a path using `document.createElement('canvas')` (including
  `canvas-main` and the new `applyTransformsIfRequested` re-encode
  step). This is **test-only** — production browsers have native
  Canvas2D.

### Tests
- 18 new tests in `src/applyTransformsIfRequested.spec.ts`:
  - 5 no-op conditions (no options, passthrough, server-fallback,
    0×0 placeholder, quality/format-only)
  - 3 rotation tests (90/180/270)
  - 3 mirror + combined transform tests
  - 2 exact-resize tests (with and without rotation)
  - 4 result-shape integrity tests (mimeType, path, tier, durationMs)
  - 1 graceful-degradation test (garbage blob → return original)
- Total: 164 unit tests passing across 17 files (was 146).

### Notes
- `worker.ts` is **unchanged** from v0.10.8/v0.10.7 — the Worker
  still does NOT call `applyTransforms`. Transforms are applied
  on the main thread in Stage 2.
- Backward compatible: users who don't pass `rotate`/`mirror`/
  `width`/`height` see zero behavior change (no-op fast path).

## [0.10.8] - 2026-06-19

### Restored
- **Brought back the v0.3.0 optimization helpers** — `applyTransforms`,
  `applyRotation`, `resizeExact` — that were removed in v0.10.7 as a
  paranoid hotfix. v0.10.7 root cause turned out to be the **worker
  loading context** (relative vs. absolute URL), not the helper code
  itself. With v0.10.7's URL fix in place, the helpers are safe to use
  on the main-thread path (where Chrome's module-worker bitmap detach
  race never fires).

  - `worker-helpers.ts`: re-exports `applyRotation`, `resizeExact`,
    `applyTransforms` — same signatures as v0.10.6.
  - `service.ts`: `canvas-main` path now calls the helpers instead of
    inlining the rotation/mirror/resize logic (~40 lines removed).
  - `index.ts`: re-exports the 3 helpers for advanced consumers.
  - `applyTransforms.spec.ts`: 11 unit tests (fast paths, 90/180/270,
    mirror, rotation+exact-resize combinations). Uses the existing
    `@napi-rs/canvas` polyfill from `vitest.setup.ts`.

### Notes
- `worker.ts` is **unchanged** from v0.10.7 — still matches v0.5.7
  structure exactly. The worker thread never calls `applyTransforms`,
  so the detach race is never triggered.
- The main-thread `canvas-main` path is where manual rotate/mirror/
  exact-resize options are processed, and that's where the helpers
  are now used. This is the same arrangement as v0.10.0-v0.10.6,
  minus the worker.ts bug.

## [0.10.7] - 2026-06-19

### Fixed
- **CRITICAL: `InvalidStateError: image source is detached` in webcodecs-worker path**:
  Removed the v0.3.0+ optimization helpers (`applyTransforms`, `applyRotation`,
  `resizeExact`) from `worker-helpers.ts` and the corresponding `applyTransforms`
  call from `worker.ts`. The core lib's `worker.ts` now matches v0.5.7's
  INLINE worker exactly:
    - HEIC: `tryDecodeHEIC` → `encodeViaOffscreenCanvas` → `bitmap.close()`
    - Non-HEIC: `resizeOffscreen` → (maybe) `applyExifOrientation` → `encodeViaOffscreenCanvas` → `bitmap.close()`

  Manual rotate/mirror/exact-resize options are still supported by the
  `canvas-main` path (which now inlines the rotate/resize logic directly
  using `OffscreenCanvas` + `transferToImageBitmap`).

  The v0.3.0 optimization (combined rotate+mirror+resize in single draw)
  is dropped to match v0.5.7. This is the most conservative fix — if
  v0.5.7 worked, v0.10.7 should work because the code paths are now
  identical.

## [0.10.6] - 2026-06-19

### Fixed
- **CRITICAL: `InvalidStateError: image source is detached` in webcodecs-worker path**:
  The TRUE root cause was a no-op `applyTransforms()` call in worker.ts.
  v0.3.0 added `applyTransforms` to combine manual rotate + mirror + exact
  resize into a single OffscreenCanvas draw (optimization). v0.10.x kept
  calling it unconditionally, but its **fast path** (`rotate === 0 && !mirror
  && width === undefined && height === undefined`) returns the SAME bitmap
  reference — not a fresh `transferToImageBitmap` copy.

  When the worker called `applyTransforms(bitmap, {all undefined})` after
  `applyExifOrientation`, the returned "transformed" bitmap was the same
  reference as the input. Then worker.ts called `bitmap.close()` on it
  (closing the bitmap that came from `transferToImageBitmap()` upstream)
  and passed it to `encodeViaOffscreenCanvas`, which called
  `ctx.drawImage(bitmap, 0, 0)` — triggering the "image source is detached"
  error in Chrome 149 / Safari iOS module workers.

  v0.5.7 (the working baseline) didn't have `applyTransforms` at all —
  the worker code was INLINE in the Angular wrapper and went straight from
  `applyExifOrientation` → `encodeViaOffscreenCanvas`. The extract-to-core
  refactor (v0.6.0+) added `applyTransforms` and the detach error appeared.

  **Fix**: skip the `applyTransforms` call entirely when no transforms are
  requested. Only invoke it when `rotate !== 0 || mirror || width || height`.
  This matches v0.5.7's call ordering exactly.

## [0.10.5] - 2026-06-19

### Fixed
- **CRITICAL: `InvalidStateError: image source is detached` in webcodecs-worker path**:
  The `try/finally` block added in v0.10.3 inside `encodeViaOffscreenCanvas`
  was THE BUG. The `finally` clause ran `bitmap.close()` during the
  `await canvas.convertToBlob(...)` suspension, which Chrome 149 detected
  as a detached source during the GPU readback for encoding.

  Root cause: `finally` blocks execute when the try block is left, **including
  during await suspension** — not just on throw. Closing the bitmap before
  `convertToBlob` completes its GPU readback triggered
  "image source is detached" exactly when the encode was about to use
  the pixels.

  v0.5.7 (the working baseline) had no try/finally in encode — just a
  bare `ctx.drawImage(); return await convertToBlob(...)`. The bitmap
  was closed in the worker.ts main `compress()` function AFTER the encode
  returned. That ordering is correct because `transferToImageBitmap()` in
  the upstream helpers (`resizeOffscreen`, `applyExifOrientation`,
  `applyTransforms`) already produced a fresh, independent bitmap — the
  caller (worker.ts) owns the lifetime and closes it after encode resolves.

  The v0.10.3 try/finally was added on the (incorrect) assumption that
  "defensive cleanup" is always safe. **It is not** — closing an
  ImageBitmap while a `convertToBlob` GPU readback is in flight is
  exactly the scenario Chrome 149 flags as detached.

### Reverted (from v0.10.3)
- `encodeViaOffscreenCanvas` reverted to v0.5.7 form: sync `drawImage`
  + direct `return await convertToBlob(...)`, no try/finally.
- The redundant `bitmap.close()` in worker.ts after encode is preserved
  (caller-side cleanup, runs AFTER encode resolves — safe).

## [0.10.4] - 2026-06-19

### Fixed
- **`selectPaths()` reverted to v0.5.7 logic — Worker paths are now selected**:
  v0.10.0 introduced gating on `*InWorker` flags (`hasOffscreenCanvasInWorker`,
  `hasWebCodecsInWorker`, `hasCreateImageBitmapInWorker`) that were populated
  by a background probe. When the probe:
    - **Returned null** (timeout, Comlink error) → flags set to `false`
    - **Reported a `false` flag** (e.g. Safari iOS Worker context doesn't
      have OffscreenCanvas) → flag stayed `false`
  ...the cascade skipped Worker paths entirely, falling through to
  `canvas-main` even though Worker would have worked.

  This broke the v0.5.7 UX of "webcodecs-worker attempt #1" on Safari iOS,
  mobile Chrome, and slow-probe environments.

  **Fix**: use main-thread capabilities for path selection (v0.5.7 behavior).
  The cascade's try/catch fallback handles actual Worker runtime failures
  gracefully — no need to gate on probe results. The 100KB size threshold
  is kept as a perf optimization.

  This is the **same fix that fixed the bitmap detach bug** (sync + transfer
  vs async + clone) in spirit: we don't try to be clever about runtime
  detection — we trust the spec and let the cascade recover from failures.

## [0.10.3] - 2026-06-19

### Fixed
- **`encodeViaOffscreenCanvas()` re-adds `try/finally` as a safety net**:
  The v0.10.1 try/finally was removed in v0.10.2 because the upstream
  sync `transferToImageBitmap()` was the actual root cause fix. But
  defensive `try/finally` belongs in the encode step regardless, because:
    - Closes the source bitmap even if `convertToBlob` throws (GPU OOM,
      context loss, etc.) — prevents resource leak in the Worker.
    - Safe to call even on an already-closed bitmap (no-op in spec).
    - Sync code in a Worker is fine — it doesn't block the main thread.

  This is **defensive cleanup, not a race-condition workaround**. The
  race condition was fixed at the source in v0.10.2 (sync `transferToImageBitmap()`).
  The `try/finally` here guarantees no resource leak in the Worker on
  any error path.

### Added
- `src/v103-encoding.test.ts` — 4 new tests for the v0.10.3 try/finally
  safety net:
    - Bitmap is closed on successful encode
    - Bitmap is closed even when `convertToBlob` throws
    - Re-closing an already-closed bitmap is safe (no-throw)
    - Format/quality options are respected

## [0.10.2] - 2026-06-19

### Fixed
- **Chrome 149 `InvalidStateError: image source is detached` — proper root cause fix**:
  Reverted the bitmap helpers (`applyExifOrientation`, `applyTransforms`,
  `applyRotation`, `resizeExact`) to **synchronous** functions that use
  `canvas.transferToImageBitmap()`. The async `await createImageBitmap(canvas)`
  approach introduced in v0.10.0 was the actual root cause: it kept the
  source bitmap alive past the GPU readback in `convertToBlob`, triggering
  the race.

  `transferToImageBitmap()` is **synchronous** and **immediately detaches the
  canvas backing**, so the new bitmap is independent of the source bitmap
  by the time we reach the next `await`. This matches the v0.5.7 architecture
  (which has been confirmed working on the same hardware that v0.10.x fails
  on — see CHANGELOG v0.5.7 entry and the live test at
  https://compress.gkz.info/).

- **`resizeOffscreen()` reverted to v0.5.7 OffscreenCanvas pipeline**:
  Removed the native `createImageBitmap(file, {resizeWidth, ...})` shortcut
  (v0.10.0) and the extra `createImageBitmap(bitmap)` clone workaround
  (v0.10.1). The original OffscreenCanvas + drawImage + transferToImageBitmap
  pipeline is the only one that has been verified to work in production on
  Chrome 149.

- **`encodeViaOffscreenCanvas()` reverted to v0.5.7 pattern (no try/finally)**:
  The v0.10.1 `try { drawImage; convertToBlob } finally { bitmap.close() }`
  pattern is no longer needed because the upstream helpers now detach the
  source bitmap synchronously. The caller (`worker.ts`) closes the bitmap
  after the encode step, just like v0.5.7.

### Removed
- `src/v101-encoding.test.ts` — tests for the v0.10.1 try/finally close
  pattern. With v0.10.2 the bitmap close lifecycle is back in the caller
  and the helper no longer owns it. The previous test expectations (close
  called inside the helper) are no longer correct.

## [0.10.1] - 2026-06-19

### Fixed
- **Chrome 149 `InvalidStateError: image source is detached` — root cause fix**:
  `encodeViaOffscreenCanvas()` now closes the source `ImageBitmap` in a
  `finally` block that runs AFTER `canvas.convertToBlob()` resolves, not
  before. The previous code called `drawImage(bitmap, 0, 0)` then
  `convertToBlob(...)` synchronously, and the caller closed the bitmap
  after — but Chrome 149's internal GPU readback in `convertToBlob` can
  detach the source bitmap asynchronously, racing with the close call.
  Wrapping close in `try { ... } finally { bitmap.close(); }` guarantees
  the bitmap outlives the encode step. Matches the MDN reference pattern
  for safe `ImageBitmap` lifecycle in OffscreenCanvas encode flows.

- **Cascade warning `bitmap already closed` suppressed**: Removed redundant
  `bitmap.close()` in the worker pipeline after `encodeViaOffscreenCanvas()`
  since the helper now owns the close lifecycle. Calling `close()` on an
  already-closed bitmap is a no-op in spec, but Chrome 149 logs a warning
  to the console that confuses users investigating detach errors.

## [0.10.0] - 2026-06-19

### Changed
- **Worker-first path ordering (matches v0.5.7 Angular wrapper behavior)**:
  The cascade now tries `webcodecs-worker` → `offscreen-worker` → `canvas-main`
  for files ≥ 100KB, instead of `canvas-main` → `webcodecs-worker` →
  `offscreen-worker`. The `canvas-main` path is still always present as the
  final fallback.

  Rationale: Heavy decode + resize no longer block the UI thread when the
  browser has a working Worker context. The cascade's try/catch fallback
  ensures we still degrade gracefully if a Worker path fails at runtime.

- **Optimistic Worker path selection (trust main-thread caps)**: When the
  background Worker probe hasn't finished yet (or the probe timed out),
  `selectPaths()` trusts the main-thread capability detection rather than
  disabling Worker paths by default. The `workerPathsReliable === false`
  gate still skips Worker paths if a real probe confirms they're broken
  (e.g. Chrome bitmap detach bug, Firefox broken transferToImageBitmap).

### Added
- **`WORKER_SIZE_THRESHOLD_BYTES` constant (100KB)**: Files smaller than
  this skip Worker paths entirely. Worker spawn + structured-clone
  overhead (~30-100ms) exceeds the entire compression time for small
  files, so canvas-main is faster for these.
- **Internal `originalSize` field on `CompressionOptions`**: Tagged by the
  service so `selectPaths()` can apply the size threshold. Not part of
  the public API.

### Tests
- 11 new tests for `selectPaths()` covering:
  - Worker-first ordering with all capabilities
  - Omission of `webcodecs-worker` when WebCodecs is missing
  - Size threshold boundary (50KB, 100KB, 200KB)
  - Probe-based reliability gate (true / false / undefined)
  - `canvas-main` fallback when Worker features are missing
- Total: 151/151 tests pass (was 140/140)

### Migration Notes
- Users who relied on canvas-first ordering may notice the first large
  file compression takes slightly longer (Worker spawn) but doesn't
  block the UI.
- Users with broken Worker contexts (rare) still see the same fallback
  to `canvas-main` — no behavior change.
- Users with `forcePath: 'canvas-main'` are unaffected.

## [0.9.0] - 2026-06-19

### Fixed
- **HEIC decode: `await import('heic2any')` failed in production browser bundles**
  (Angular esbuild, Vite, etc.) because bare specifiers are not resolved at
  runtime. The cascade would skip HEIC pre-decode and return `server-fallback`
  with 0x0 dimensions on browsers without native `ImageDecoder('image/heic')`
  support. Refactored `tryDecodeHEICLazy()` to try 3 strategies in order:

  1. **Deep import** `import('heic2any/dist/heic2any.js')` — bundler-friendly
     (resolves to actual file path via `heic2any@0.0.4`'s `main` field)
  2. **Bare specifier** `import('heic2any')` — original behavior, works in
     Node and some bundlers
  3. **URL escape hatch** `import(globalThis.__IC_HEIC2ANY_URL)` — user-provided
     URL (e.g. CDN, self-hosted), works in ALL environments

  The first strategy to resolve + decode wins. All strategies failing still
  returns `null` (existing behavior — graceful fallback to `server-fallback`).

### Added
- **`__IC_HEIC2ANY_URL` global flag** — set by consumers (e.g. Angular's
  `main.ts`) to point at a known URL of `heic2any.js`. Resolved at runtime
  via dynamic `import()`.

### Changed
- **No public API changes** — `tryDecodeHEICLazy()` signature unchanged.
  Internal refactor only.

### Tests
- **3 new tests** in `heic-decode.spec.ts` (10 → 13):
  - URL escape hatch attempted when `__IC_HEIC2ANY_URL` is set
  - All 3 strategies fail → returns `null` (existing behavior)
  - URL strategy skipped when flag is not set
- **vitest.config.ts**: refactored alias from object form to array form
  with regex `{ find: /^heic2any(\/.*)?$/, replacement: heic2anyStub }`
  to match both bare specifier and deep import path.

### Notes
- 139 passing tests (was 136, +3 new). 5 skipped (unchanged).
- Backward compatible — existing consumers see no behavior change in the
  happy path (native ImageDecoder still works without heic2any).
- Companion to `angular-image-compression` v0.9.0 wrapper that adds
  `scripts/copy-heic2any.js` + `__IC_HEIC2ANY_URL` injection in `main.ts`.
- No bundle size change (heic2any is still lazy-loaded, only on HEIC paths).

## [0.4.2] - 2026-06-19

### Added
- **`calculateTier()` exported helper** in `capabilities.ts` — pure function that
  encapsulates the tier calculation logic (base tier + low-spec heuristics).
  Previously this logic was inline in `detectCapabilities()`. Now it's exported
  and unit-testable in isolation, without depending on happy-dom or the real
  browser environment. Used internally by `detectCapabilities()`.
- **`tryDecodeHEICLazy()` exported helper** in `service.ts` — was a private
  method on `ImageCompression`. Now a top-level exported function for the
  same reason (testability). The class's HEIC pre-decode step calls this
  function instead of having a private method.
- **`resolveWorker()` exported helper** in `service.ts` — was a private
  method. Now top-level for the same reason. The class's `createWorker()`
  calls this function.

### Changed
- **Test coverage: 99 → 136 passing tests** (37 new). Test files: 13 → 16 (3 new).
- **Skipped tests: 7 → 5** — the 2 tier-downgrade tests in Group 2 are removed
  (their logic is now covered by `calculateTier()` tests in `tier-calculation.spec.ts`).
  The 5 Group 1 (real Chrome 149) tests remain skipped — they require a real
  browser environment and are out of scope for unit tests.

### New tests
- **`tier-calculation.spec.ts`** (19 tests) — pure unit tests for `calculateTier()`:
  - Base tier assignment (high/mid/low for all 6 capability combinations)
  - Low-memory heuristic (1GB, 2GB, 3GB, 0GB)
  - Low-core heuristic (1, 2, 3, 8 cores)
  - Combined heuristics (low-mem + low-core, low-mem + high-core, high-mem + low-core)
  - Override guard (heuristic only applies to `high` tier, not `mid`/`low`)
- **`heic-decode.spec.ts`** (10 tests) — tests for `tryDecodeHEICLazy()`:
  - Both paths fail (no native + no heic2any) → returns null
  - Function never throws (graceful fallback)
  - Native ImageDecoder path: `isTypeSupported` is called with `'image/heic'`
  - Skips native path when `isTypeSupported` returns false
  - Falls through to heic2any when native decode throws
  - heic2any returns Blob → wrapped and returned
  - heic2any returns array → first Blob taken
  - heic2any throws → null returned
  - heic2any returns null → null returned
  - heic2any called with `toType: 'image/jpeg'`
- **`worker-resolution.spec.ts`** (8 tests) — tests for `resolveWorker()`:
  - Strategy 1: `window.__IC_WORKER_URL` override (4 variations: relative URL,
    takes precedence over standard pattern, no fall-through, absolute CDN URL)
  - Strategy 3: hard-coded fallback when `import.meta.url` throws (URL constructor
    mocked to throw), logs warning, uses `type: 'module'`
  - Integration: returns the result of `new Worker(...)`

### Notes
- 141 total tests (136 pass + 5 skip). Test runtime: ~1 second.
- Backward compatible — no breaking changes. `calculateTier`, `tryDecodeHEICLazy`,
  and `resolveWorker` are new exports but existing API surface unchanged.
- The 5 still-skipped tests (Group 1) test features that are already covered by
  the passing 136 tests, so they remain skipped as out-of-scope-for-unit-tests
  markers. They can be enabled by adding Playwright e2e tests in a future
  release.

## [0.4.1] - 2026-06-19

### Removed
- **Dead test block in `capabilities.spec.ts`** — the "iOS Safari detection (removed in v0.2.5)" `describe.skip` block (4 tests, 51 lines) tested `caps.isIOS` / `caps.isSafari` fields that were removed in v0.2.5. Removing this dead code:
  - Eliminates 3 TypeScript compile errors (Property 'isIOS'/'isSafari' does not exist on DeviceCapabilities)
  - Removes 1 skipped `describe` + 3 skipped `it` blocks
  - Improves test discoverability (no more "why is this skipped?" confusion)

### Changed
- **Re-skipped 2 tier-downgrade tests with explanation** — the "downgrades high to mid" tests (low-core, low-memory) were originally skipped because happy-dom doesn't ship OffscreenCanvas/Worker/createImageBitmap, so `detectCapabilities()` returns `tier='low'` (default) instead of `tier='high'`. The heuristic override (lines 111-114 of `capabilities.ts`) only fires when `tier === 'high'`, so the tests see `tier='low'` instead of the expected `tier='mid'`. Re-skipping with an inline comment that documents the root cause so future contributors don't try to re-enable without addressing the environment coupling.
- **Net effect: 10 skipped → 7 skipped** in the vitest suite.

### Notes
- 99 tests passing (unchanged from v0.4.0).
- No public API changes.
- No production code changes — test-only cleanup.
- The 2 re-skipped tests can be properly enabled in a follow-up by extracting the tier calculation into a pure `calculateTier()` function and unit-testing it in isolation (no happy-dom dependency). Tracked mentally, not yet scheduled.

## [0.4.0] - 2026-06-19

### Added
- **`workerPathsReliable` field** in `DeviceCapabilities` — runtime gate that controls whether the cascade includes Worker paths. Default `true` (assume reliable). Set to `false` by `probeWorkerCapabilities()` when the actual decode→draw→encode roundtrip fails in the Worker.
- **`probeWorkerPath()` method** in `ImageWorkerApi` — runs an end-to-end roundtrip (decode 1x1 PNG → draw to OffscreenCanvas → convertToBlob) inside the Worker. Catches environment-specific bugs that simple feature detection misses (Chrome "InvalidStateError: image source is detached" in module workers, Firefox broken transferToImageBitmap, etc.).
- **`probeWorkerCapabilities()` now runs both probes in parallel** — `getWorkerCapabilities()` (fast static check) and `probeWorkerPath()` (roundtrip) fire together, bounded by the same 1s timeout. This means Worker capabilities + reliability are both known before the cascade picks paths.

### Changed
- **BREAKING-ish: Worker cascade paths are re-enabled.** `selectPaths()` now includes `webcodecs-worker` and `offscreen-worker` when capabilities match AND `workerPathsReliable` is `true`. The runtime probe auto-disables them on broken browsers (e.g. affected Chrome builds) without hardcoding browser/UA lists, and auto-re-enables when the underlying bug is fixed.
- **`selectPaths()` is now `protected`** (was `private`) so subclasses (e.g. Angular wrapper, custom builds) can override the cascade logic.
- **`createWorker()` now tries `new URL('./worker', import.meta.url)` first** (modern bundler pattern — works in Vite, esbuild, Angular CLI 17+). Falls back to the hard-coded `/image-compression.worker.js?v=2` for consumers that bundle the worker to a stable URL via a postbuild script. The `window.__IC_WORKER_URL` escape hatch is still honored.
- **iOS detection in `capabilities.ts` is now SSR-safe** — guards `'ontouchend' in document` with `typeof document !== 'undefined'`. This was previously a hard crash in Next.js, Nuxt, Angular SSR, and any other SSR framework that imported `detectCapabilities()`.

### Performance
- **Worker roundtrip probe runs in parallel with the static capability probe** — both fire in the same `Promise.all`, so the combined probe takes the same wall time as the slower of the two (not the sum).

### Internal
- Refactored `createWorker()` into a separate `resolveWorker()` method for clarity (user override → standard `import.meta.url` pattern → hard-coded fallback).
- Refactored `selectPaths()` to use a `workerReliable` const for clarity.

### Notes
- Total tests: 99 passing (up from 95), 10 skipped.
- **Backward compatible**: existing consumers see no behavior change in the happy path (Worker paths now active when working, same `canvas-main` fallback when not).
- Bundle size: main 39.4 KB → unchanged. Worker: 4.6 KB → ~5.2 KB (added `probeWorkerPath`).
- **Not a breaking change** in the SemVer sense — `selectPaths` is protected (not public API), `workerPathsReliable` is optional, and the cascade still ends in `canvas-main` for broken environments. The default behavior is more permissive (Worker paths active when reliable) but no consumer code changes are required.

## [0.3.0] - 2026-06-18

### Added
- **`applyTransforms()`** — new worker-helpers function that does manual rotation + mirror + exact resize in a SINGLE OffscreenCanvas draw. Replaces 3 separate bitmap operations with 1. Saves 2 ImageBitmap allocations per compression.
- **`continueOnError` option** in `CompressionOptions` — when true, `compressAll()` continues processing files even if individual files fail. Failed files are reported via `console.warn` instead of rejecting the whole batch. Inspired by `Promise.allSettled()`. Default: `false`.

### Performance
- **Single-canvas optimization (worker)** — transforms pipeline now does decode+max-resize (1 draw) → EXIF (1 draw) → combined manual+mirror+resize (1 draw) = 3 draws instead of up to 4. Big memory savings on mobile.
- **img.src cleanup** — `HTMLImageElement.src = ''` is now set in the canvas-main fallback path (after `createImageBitmap` succeeds) so the browser can garbage-collect the image data promptly instead of waiting for the page-level GC.

### Internal
- Refactored `worker.ts` to use the new `applyTransforms()` helper
- Refactored `compressAll()` to support `continueOnError`
- Updated `capabilities.spec.ts` to use new optional worker-side capability fields

### Notes
- Total tests: 95 passing (up from 87), 10 skipped.
- Backward compatible: existing consumers see no behavior change.
- Bundle size: unchanged.

## [0.2.5] - 2026-06-18

### Fixed
- **CRITICAL: Demo hung due to worker probe hang** — `probeWorkerCapabilities()` in v0.2.3 could hang indefinitely, blocking `getCapabilities()` which blocked the entire demo (Device Capabilities section missing, compression stuck). v0.2.4 added a 2s timeout to the probe — on timeout, falls back to main-thread caps (the old v0.2.2 behavior).

### Fixed
- **Worker paths failing when main-thread has OffscreenCanvas but Worker doesn't** — The cascade previously filtered Worker paths based on main-thread capability detection, which gave false positives on browsers where main-thread OffscreenCanvas is available but Worker-context OffscreenCanvas is not (Safari iOS, some Firefox configs, headless Chrome). The service now queries the Worker's own `getWorkerCapabilities()` and uses those for the cascade filter. The user's environment: main thread has OffscreenCanvas + Web Worker, but Worker context lacks OffscreenCanvas → cascade correctly skips `offscreen-worker` and `webcodecs-worker` paths, going straight to `canvas-main`.
- **Progress events always labeled `webcodecs-worker`** — Even when the actual path was `offscreen-worker`, the worker's emit() function and the service's "Loading worker" event always said `webcodecs-worker`. Now both reflect the actual path being tried.

### Added
- **Worker-side capability fields** in `DeviceCapabilities`:
  - `hasOffscreenCanvasInWorker` (probed from Worker)
  - `hasWebCodecsInWorker` (probed from Worker)
  - `hasCreateImageBitmapInWorker` (probed from Worker)
  - All optional — fallback to main-thread caps if not yet probed.
- **`probeWorkerCapabilities()` method** in `ImageCompression` class — non-blocking, fails gracefully.
- **Internal `__path` field** in `CompressionOptions` — tags which path the worker is executing (used by worker emit() to label progress events correctly).
- **6 new tests** in `worker-caps.test.ts` covering:
  - Main-thread has OC but Worker doesn't → cascade skips worker paths
  - Worker has OC + CIB → include offscreen-worker
  - Worker has everything → include all 3 paths
  - No worker support → only canvas-main
  - No capability at all → empty cascade
  - Worker caps fallback to main-thread caps

### Notes
- Total tests: 90 passing (up from 84), 7 skipped.
- Backward compatible: existing consumers that don't read worker-side caps see the old behavior.
- This is a **real bug fix** — without it, the cascade was wasting time trying Worker paths that would always fail.

## [0.2.2] - 2026-06-18

### Added
- **`totalPaths` field in `CompressionProgress`** — when the cascade plan is known (typically 4 paths), every subsequent progress event includes `totalPaths`. UIs can display `[N/M]` prefix to show cascade progress (e.g., `[2/4] offscreen-worker`).
- **Clearer fallback messages** — `${path} failed → trying ${nextPath} (N/M)` instead of just `Falling back from ${path}...`. The new message explicitly tells you which path failed AND which path is being tried next, removing the ambiguity of the old message.
- **3 new tests** in `progress.test.ts` verifying the type, message format, and emit() wrapper logic.

### Changed
- `service.ts` `emit()` wrapper now auto-injects `totalPaths` into every event once the cascade plan is known (DRY — paths don't need to specify it themselves).
- `service.ts` `compress()` cascade loop now passes both `path` (failed) and `attempt+1` (next) in fallback events.

### Notes
- Total tests: 84 passing (up from 79), 7 skipped.
- Backward compatible: existing consumers that don't read `totalPaths` are unaffected.
- This is a UX fix for the demo's progress log (clearer cascade visualization).

## [0.2.1] - 2026-06-18

### Fixed
- **`onProgress` not working in worker paths** — The service was stripping `onProgress` before passing to the worker (Comlink can't serialize raw functions through `postMessage`). Fixed by wrapping with `Comlink.proxy()` so the callback works across the worker boundary. Progress events now flow correctly in `webcodecs-worker` and `offscreen-worker` paths.
- **Zombie Worker in long-lived SPAs** — Added 30-second idle timeout. The Web Worker is automatically terminated after 30s of inactivity to free memory. Reset on every `compress()` call. Disable by setting `WORKER_IDLE_TIMEOUT_MS = 0` (internal constant).
- **`heic2any` missing from `peerDependencies`** — Strict package managers (pnpm, yarn pnp) would fail because `heic2any` is dynamically imported. Added to `peerDependencies` with `peerDependenciesMeta: { heic2any: { optional: true } }`.

### Changed
- **`result.blob` marked `@deprecated`** — Use `result.file` instead. `File` extends `Blob`, so all Blob methods work. Kept for backward compatibility with v0.5.x; will be removed in v1.0.
- Refactored `service.ts` to preserve `onProgress` through the Comlink layer instead of stripping it.

### Added
- 2 new tests in `onprogress.test.ts` verifying the onProgress option is preserved.

### Notes
- Total tests: 79 passing (up from 77), 7 skipped.
- Code review addressed: 1.1 (onProgress bug), 2.1 (zombie worker), 3.1 (peerDependencies), 4.2 (@deprecated).
- **Deferred to follow-up:**
  - 1.2 (single-canvas transform pipeline) — refactor to do all transforms in a single draw instead of up to 4 separate `ImageBitmap` creations. Tracked for v0.3.0.
  - 4.1 (`continueOnError` for batch) — useful but orthogonal. Tracked for v0.3.0.
  - 2.2 (img.src cleanup) — minor. Tracked for v0.2.2.

## [0.2.0] - 2026-06-18

### Added
- **`rotate` option** — manual rotation in degrees clockwise (`0 | 90 | 180 | 270`). Override EXIF auto-rotation.
- **`mirror` option** — flip image (`'horizontal' | 'vertical'`). Applied after rotation.
- **`width` / `height` options** — exact target dimensions for resize.
  - Only `width`: height auto-computed (preserves aspect ratio)
  - Only `height`: width auto-computed (preserves aspect ratio)
  - Both + `keepAspectRatio: true`: fit-within-box (letterbox if needed)
  - Both + `keepAspectRatio: false` (default): stretch to exact
- **`keepAspectRatio` option** — preserve aspect ratio when both width+height are set.
- **`stripExif` option** — strip EXIF metadata from output (default: `true`). Re-encoding always strips most EXIF data; pass-through returns original unchanged.
- **Utility exports** — `applyExifOrientation()`, `applyRotation()`, `resizeExact()` now exported from `worker-helpers`.
- **12 new tests** in `transforms.test.ts` covering rotation, mirror, exact resize, aspect ratio, and combined transforms.

### Internal
- Refactored `canvas-main` path to use the same `applyExifOrientation()`, `applyRotation()`, `resizeExact()` helpers as the worker paths (consistency + less duplicated code).
- `worker.ts` now applies manual rotation AFTER EXIF auto-rotation (or instead of it, if `rotate` is set).
- Order of transforms: EXIF auto-rotation (if not overridden) → manual rotation → mirror → resize → encode.

### Notes
- Manual rotation is applied AFTER EXIF auto-rotation. Setting `rotate: 0` disables EXIF auto-rotation entirely.
- Total tests: 77 passing (up from 65), 7 skipped (browser-only).
- New test file: `src/transforms.test.ts`.

## [0.1.0] - 2026-06-18

### Added
- Initial release of `@gkzlabs/image-compression` framework-agnostic core
- `ImageCompression` class with Promise-based API (`compress`, `compressAll`, `getCapabilities`)
- `compress$()` and `compressAll$()` — native `AsyncIterable` streaming API (no RxJS dependency)
- 4-path cascade: `webcodecs-worker` → `offscreen-worker` → `canvas-main` → `server-fallback`
- HEIC decode via lazy `heic2any` import (optional, ~256 KB)
- `passThroughUnderBytes` smart-skip option (skips compression for already-small JPEGs)
- `AbortSignal` support for clean cancellation
- `forceServer` and `forcePath` options for explicit path control
- `CompressionError` class with machine-readable codes (`HEIC_UNSUPPORTED`, `WORKER_INIT_FAILED`, `ALL_PATHS_FAILED`, `ABORTED`, `INVALID_FILE`, `INVALID_OPTIONS`, `FILE_TOO_LARGE`, `UNKNOWN`)
- Type guards: `isCompressionResult`, `isBatchResult`
- Utilities: `detectCapabilities`, `readExifOrientation`, `extensionForMimeType`
- Full TypeScript types (no `any` in public API)
- 65 unit tests via Vitest + `@napi-rs/canvas` polyfill
- ESM build output (33 dist files)

### Browser Support
- Chrome / Edge 94+ (best path with WebCodecs)
- Safari 16.3+ macOS / iOS (OffscreenCanvas + HEIC native on iOS 16.4+)
- Firefox 105+ (OffscreenCanvas fallback)
- Any other browser → falls through to `server-fallback`

### Notes
- Zero framework dependencies (no Angular, no React, no RxJS)
- Pure web APIs: Worker, OffscreenCanvas, Comlink, WebCodecs
- Bundle: ~44 KB (gzipped) for the core lib, +256 KB if `heic2any` is installed
