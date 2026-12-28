# Benchmarks

> **TL;DR**
>
> - Compress a **4.14 MB** JPEG in **195.6 ms** on Chrome/160.0.8195.19 (`canvas-main` path).
> - **`canvas-main`** is the fastest on this hardware (195.6 ms).
> - On modern browsers all 3 paths finish in well under 100ms — the real win is **universal compatibility** (works on every browser, no polyfill needed).
>
> [Live interactive dashboard](https://gkzlabs.github.io/image-compression/bench/)

## Path verdict

When to use which path (the cascade picks automatically, but you can force by disabling features):

| Path | Best for | Browser support | Trade-off |
| --- | --- | --- | --- |
| `webcodecs-worker` | Modern apps where you control the browser baseline | Chrome 94+, Edge 94+, Safari 16.4+, Firefox 130+ | GPU-accelerated WebCodecs decode in a Worker; 0 ms main-thread blocking |
| `offscreen-worker` | Browsers without WebCodecs | Same as above + older Chrome via fallback | OffscreenCanvas in a Worker; 0 ms main-thread blocking, slight worker hand-off overhead |
| `canvas-main` | Universal fallback (works everywhere, including Node/test env) | 100% of browsers | Runs on the main thread — blocks UI while encoding; can be a few ms faster on small single images (no worker hand-off) |
| `server-fallback` | Last-resort passthrough | N/A | No compression — caller uploads original |

> **Reading the timings:** on small single images `canvas-main` can win by a few milliseconds because there is no worker hand-off, but it blocks the main thread (janky UI). Worker paths trade that tiny overhead for 0 ms main-thread blocking and parallel throughput via the v2.0.0 Worker Pool when compressing a batch.

**Library version:** `@gkzlabs/image-compression@3.0.0`
**Browser:** Chrome/160.0.8195.19
**Machine:** x64 · 4 cores (AMD EPYC 7763 64-Core Processor) · linux
**Run at:** 2026-12-28T02:07:46.003Z
**Iterations per fixture:** 10 (median reported, with 1 warmup)

The library uses a 4-path cascade: `webcodecs-worker` → `offscreen-worker` → `canvas-main` → `server-fallback`. To compare paths, we launch headless Chrome three times with progressive feature disabling, forcing the cascade to fall back to a different path each time:

| Config | Description | Expected path |
| --- | --- | --- |
| `full` | Chrome (all features available) | `webcodecs-worker` |
| `no-webcodecs` | Chrome with ImageDecoder disabled → offscreen-worker | `offscreen-worker` |
| `no-workers` | Chrome with ImageDecoder + Worker disabled → canvas-main | `canvas-main` |

### Fixture: `medium-1500x1000.jpg`

| Config | Actual path | Time (median) | Time (best) | Output | Saved |
| --- | --- | --- | --- | --- | --- |
| `full` | `webcodecs-worker` | 45.2 ms | 44.3 ms | 448.8 KB | 18.8% |
| `no-webcodecs` | `offscreen-worker` | 44.2 ms | 43.5 ms | 448.8 KB | 18.8% |
| `no-workers` | `canvas-main` | 35.5 ms | 35.3 ms | 448.8 KB | 18.8% |

<svg viewBox="0 0 730 104" xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" role="img" aria-label="Benchmark: medium-1500x1000.jpg">
  <line x1="160.0" y1="4" x2="160.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="160.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">0 ms</text>
  <line x1="277.5" y1="4" x2="277.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="277.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">11 ms</text>
  <line x1="395.0" y1="4" x2="395.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="395.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">23 ms</text>
  <line x1="512.5" y1="4" x2="512.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="512.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">34 ms</text>
  <line x1="630.0" y1="4" x2="630.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="630.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">45 ms</text>
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">canvas-main</text>
  <rect x="160" y="10" width="369.1" height="18" fill="#7aa2ff" rx="3" opacity="1"/>
  <text x="535.1371681416167" y="23" fill="#5dd39e" font-weight="700">35.5 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">offscreen-worker</text>
  <rect x="160" y="42" width="459.6" height="18" fill="#9c7cff" rx="3" opacity="0.85"/>
  <text x="625.6017699115794" y="55" fill="#cbd5ff" font-weight="500">44.2 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">45.2 ms</text>
</svg>

### Fixture: `large-4000x3000.jpg`

| Config | Actual path | Time (median) | Time (best) | Output | Saved |
| --- | --- | --- | --- | --- | --- |
| `full` | `webcodecs-worker` | 197.3 ms | 195.5 ms | 414.2 KB | 90.2% |
| `no-webcodecs` | `offscreen-worker` | 199.1 ms | 196.7 ms | 414.2 KB | 90.2% |
| `no-workers` | `canvas-main` | 195.6 ms | 189.7 ms | 414.2 KB | 90.2% |

<svg viewBox="0 0 730 104" xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" role="img" aria-label="Benchmark: large-4000x3000.jpg">
  <line x1="160.0" y1="4" x2="160.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="160.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">0 ms</text>
  <line x1="277.5" y1="4" x2="277.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="277.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">50 ms</text>
  <line x1="395.0" y1="4" x2="395.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="395.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">100 ms</text>
  <line x1="512.5" y1="4" x2="512.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="512.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">149 ms</text>
  <line x1="630.0" y1="4" x2="630.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="630.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">199 ms</text>
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">canvas-main</text>
  <rect x="160" y="10" width="461.7" height="18" fill="#7aa2ff" rx="3" opacity="1"/>
  <text x="627.7378201908589" y="23" fill="#5dd39e" font-weight="700">195.6 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="42" width="465.8" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="631.7508789553092" y="55" fill="#cbd5ff" font-weight="500">197.3 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">offscreen-worker</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#9c7cff" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">199.1 ms</text>
</svg>

## Speedup vs canvas-main

| Fixture | Path | Median | Speedup |
| --- | --- | --- | --- |
| medium-1500x1000.jpg | `webcodecs-worker` | 45.2 ms | **0.79×** |
| large-4000x3000.jpg | `webcodecs-worker` | 197.3 ms | **0.99×** |
| medium-1500x1000.jpg | `offscreen-worker` | 44.2 ms | **0.80×** |
| large-4000x3000.jpg | `offscreen-worker` | 199.1 ms | **0.98×** |
| medium-1500x1000.jpg | `canvas-main` | 35.5 ms | **1.00×** |
| large-4000x3000.jpg | `canvas-main` | 195.6 ms | **1.00×** |

## Output size by format

Same fixture, same quality (0.85), same max dimension (2048) — only the output format changes. AVIF falls back to WebP/JPEG on browsers without an AVIF encoder (the reported mime type is shown).

### Fixture: `medium-1500x1000.jpg`

**Input:** 552.5 KB

| Requested format | Actual output | Size | vs JPEG |
| --- | --- | --- | --- |
| image/jpeg | image/jpeg | 448.8 KB | 0.0% |
| image/webp | image/webp | 394.4 KB | 12.1% |
| image/avif | `image/avif` → image/webp | 394.4 KB | 12.1% |

### Fixture: `large-4000x3000.jpg`

**Input:** 4.14 MB

| Requested format | Actual output | Size | vs JPEG |
| --- | --- | --- | --- |
| image/jpeg | image/jpeg | 414.2 KB | 0.0% |
| image/webp | image/webp | 396.7 KB | 4.2% |
| image/avif | `image/avif` → image/webp | 396.7 KB | 4.2% |

## Feature comparison (v1.1.0)

Same fixtures, different option combinations — isolates the cost of each new feature (`sharpen`, `qualityBoost`, multi-step downscale, binary-search target-size). The scenario list is identical across library versions, so old vs new runs are directly comparable.

### Fixture: `medium-1500x1000.jpg`

| Scenario | Path | Median | Output | vs baseline (time) | vs baseline (size) |
| --- | --- | --- | --- | --- | --- |
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 44.0 ms | 448.8 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 35.7 ms | 448.8 KB | 0.81× (-8.3 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 61.1 ms | 438.8 KB | 1.39× (+17.1 ms) | 2.2% |
| WebP (q0.85) | `webcodecs-worker` | 232.8 ms | 394.4 KB | 5.29× (+188.8 ms) | 12.1% |
| WebP + qualityBoost | `webcodecs-worker` | 263.9 ms | 656.8 KB | 6.00× (+219.9 ms) | -46.4% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 78.3 ms | 406.3 KB | 1.78× (+34.3 ms) | 9.5% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

### Fixture: `large-4000x3000.jpg`

| Scenario | Path | Median | Output | vs baseline (time) | vs baseline (size) |
| --- | --- | --- | --- | --- | --- |
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 197.2 ms | 414.2 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 192.2 ms | 414.2 KB | 0.97× (-5.0 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 298.3 ms | 414.2 KB | 1.51× (+101.1 ms) | 0.0% |
| WebP (q0.85) | `webcodecs-worker` | 532.0 ms | 396.7 KB | 2.70× (+334.8 ms) | 4.2% |
| WebP + qualityBoost | `webcodecs-worker` | 614.5 ms | 885.1 KB | 3.12× (+417.3 ms) | -113.7% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 258.0 ms | 371.5 KB | 1.31× (+60.8 ms) | 10.3% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

## Raw runs

### Config: `full`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 45.2 ms | 18.8% |
| 2 | `webcodecs-worker` | 44.3 ms | 18.8% |
| 3 | `webcodecs-worker` | 44.7 ms | 18.8% |
| 4 | `webcodecs-worker` | 45.0 ms | 18.8% |
| 5 | `webcodecs-worker` | 44.5 ms | 18.8% |
| 6 | `webcodecs-worker` | 44.9 ms | 18.8% |
| 7 | `webcodecs-worker` | 62.5 ms | 18.8% |
| 8 | `webcodecs-worker` | 50.7 ms | 18.8% |
| 9 | `webcodecs-worker` | 45.8 ms | 18.8% |
| 10 | `webcodecs-worker` | 50.7 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 197.1 ms | 90.2% |
| 2 | `webcodecs-worker` | 196.0 ms | 90.2% |
| 3 | `webcodecs-worker` | 202.6 ms | 90.2% |
| 4 | `webcodecs-worker` | 197.6 ms | 90.2% |
| 5 | `webcodecs-worker` | 197.3 ms | 90.2% |
| 6 | `webcodecs-worker` | 196.1 ms | 90.2% |
| 7 | `webcodecs-worker` | 198.6 ms | 90.2% |
| 8 | `webcodecs-worker` | 195.5 ms | 90.2% |
| 9 | `webcodecs-worker` | 197.1 ms | 90.2% |
| 10 | `webcodecs-worker` | 200.4 ms | 90.2% |

### Config: `no-webcodecs`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 43.7 ms | 18.8% |
| 2 | `offscreen-worker` | 44.6 ms | 18.8% |
| 3 | `offscreen-worker` | 43.7 ms | 18.8% |
| 4 | `offscreen-worker` | 45.1 ms | 18.8% |
| 5 | `offscreen-worker` | 44.1 ms | 18.8% |
| 6 | `offscreen-worker` | 44.2 ms | 18.8% |
| 7 | `offscreen-worker` | 43.5 ms | 18.8% |
| 8 | `offscreen-worker` | 44.1 ms | 18.8% |
| 9 | `offscreen-worker` | 44.7 ms | 18.8% |
| 10 | `offscreen-worker` | 44.3 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 204.8 ms | 90.2% |
| 2 | `offscreen-worker` | 202.2 ms | 90.2% |
| 3 | `offscreen-worker` | 198.1 ms | 90.2% |
| 4 | `offscreen-worker` | 199.1 ms | 90.2% |
| 5 | `offscreen-worker` | 203.9 ms | 90.2% |
| 6 | `offscreen-worker` | 196.7 ms | 90.2% |
| 7 | `offscreen-worker` | 199.3 ms | 90.2% |
| 8 | `offscreen-worker` | 198.5 ms | 90.2% |
| 9 | `offscreen-worker` | 197.1 ms | 90.2% |
| 10 | `offscreen-worker` | 198.8 ms | 90.2% |

### Config: `no-workers`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 36.1 ms | 18.8% |
| 2 | `canvas-main` | 36.3 ms | 18.8% |
| 3 | `canvas-main` | 36.0 ms | 18.8% |
| 4 | `canvas-main` | 35.5 ms | 18.8% |
| 5 | `canvas-main` | 35.3 ms | 18.8% |
| 6 | `canvas-main` | 35.5 ms | 18.8% |
| 7 | `canvas-main` | 35.5 ms | 18.8% |
| 8 | `canvas-main` | 43.4 ms | 18.8% |
| 9 | `canvas-main` | 35.3 ms | 18.8% |
| 10 | `canvas-main` | 35.5 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 193.7 ms | 90.2% |
| 2 | `canvas-main` | 195.6 ms | 90.2% |
| 3 | `canvas-main` | 191.1 ms | 90.2% |
| 4 | `canvas-main` | 198.6 ms | 90.2% |
| 5 | `canvas-main` | 189.7 ms | 90.2% |
| 6 | `canvas-main` | 198.4 ms | 90.2% |
| 7 | `canvas-main` | 191.2 ms | 90.2% |
| 8 | `canvas-main` | 198.4 ms | 90.2% |
| 9 | `canvas-main` | 191.9 ms | 90.2% |
| 10 | `canvas-main` | 196.8 ms | 90.2% |

## Worker Pool — batch throughput (v2.0.0)

Batch of **6 × large-4000x3000.jpg** through `svc.compressAll()` with `maxConcurrency: 6` — the Worker Pool (new in v2.0.0) keeps a warm pool of `maxWorkers` Workers and feeds each one a task.

| Pool size | Batch median | Per image | Speedup vs 1 worker | Path |
| --- | --- | --- | --- | --- |
| `maxWorkers: 1` | 1183.2 ms | 197.2 ms | 1.00× | `webcodecs-worker` |
| `maxWorkers: 4` | 661.7 ms | 110.3 ms | 1.79× | `webcodecs-worker` |

_Measured over 3 batches after 1 warm-up batch(es), pool reused across iterations._

## Methodology

- **Harness:** `bench/harness.html` loads the built `dist/index.js` and calls `svc.compress(file, { quality: 0.85, maxWidthOrHeight: 2048 })` in a loop.
- **Path forcing:** Three configs run sequentially in the same Chrome instance. Each config patches browser APIs (ImageDecoder, Worker) via `page.evaluate` BEFORE calling `compress()` — this is more reliable than `--disable-features` flags because the lib uses optimistic capability detection (per the v0.10.4 design principle: "trust main-thread caps optimistically").
  - `full` — no patches, cascade picks the best available path
  - `no-webcodecs` — `ImageDecoder` deleted → cascade falls to `offscreen-worker`
  - `no-workers` — `ImageDecoder` + `Worker` deleted → cascade falls to `canvas-main`
- **Warmup:** 1 unmeasured runs to prime JIT, V8 caches, and browser caches.
- **Iterations:** 10 measured runs per fixture. Median + best (min) reported.
- **Fixtures:** Generated deterministically via `bench/fixtures/generate.mjs` (uses `@napi-rs/canvas`); committed to the repo for reproducibility.
- **Variance:** Times vary 5-20% run-to-run. Use the median, not the mean, for stable comparisons.

## Live dashboard

See [https://gkzlabs.github.io/image-compression/bench/](https://gkzlabs.github.io/image-compression/bench/) for an interactive chart view with hover tooltips.

## Reproducing

```bash
npm run build         # build dist/
npm run bench         # run all fixtures on all 3 configs
# or:
BENCH_ITERATIONS=10 npm run bench   # more iterations for tighter median
```

## CI

The `Bench` GitHub Actions workflow runs on `workflow_dispatch` and weekly schedule, then commits `results/BENCHMARKS.md` back to the repo. See `.github/workflows/bench.yml`.
