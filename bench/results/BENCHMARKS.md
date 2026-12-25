# Benchmarks

> **TL;DR**
>
> - Compress a **4.14 MB** JPEG in **76.2 ms** on Chrome/159.0.8154.113 (`canvas-main` path).
> - **`canvas-main`** is the fastest on this hardware (76.2 ms).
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

**Library version:** `@gkzlabs/image-compression@2.0.0`
**Browser:** Chrome/159.0.8154.113
**Machine:** arm64 · 10 cores (Apple M4) · darwin
**Run at:** 2026-12-25T22:34:23.555Z
**Iterations per fixture:** 5 (median reported, with 1 warmup)

The library uses a 4-path cascade: `webcodecs-worker` → `offscreen-worker` → `canvas-main` → `server-fallback`. To compare paths, we launch headless Chrome three times with progressive feature disabling, forcing the cascade to fall back to a different path each time:

| Config | Description | Expected path |
| --- | --- | --- |
| `full` | Chrome (all features available) | `webcodecs-worker` |
| `no-webcodecs` | Chrome with ImageDecoder disabled → offscreen-worker | `offscreen-worker` |
| `no-workers` | Chrome with ImageDecoder + Worker disabled → canvas-main | `canvas-main` |

### Fixture: `medium-1500x1000.jpg`

| Config | Actual path | Time (median) | Time (best) | Output | Saved |
| --- | --- | --- | --- | --- | --- |
| `full` | `webcodecs-worker` | 25.3 ms | 24.0 ms | 448.8 KB | 18.8% |
| `no-webcodecs` | `offscreen-worker` | 25.3 ms | 24.1 ms | 448.8 KB | 18.8% |
| `no-workers` | `canvas-main` | 20.2 ms | 19.9 ms | 448.8 KB | 18.8% |

<svg viewBox="0 0 730 104" xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" role="img" aria-label="Benchmark: medium-1500x1000.jpg">
  <line x1="160.0" y1="4" x2="160.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="160.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">0 ms</text>
  <line x1="277.5" y1="4" x2="277.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="277.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">6 ms</text>
  <line x1="395.0" y1="4" x2="395.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="395.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">13 ms</text>
  <line x1="512.5" y1="4" x2="512.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="512.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">19 ms</text>
  <line x1="630.0" y1="4" x2="630.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="630.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">25 ms</text>
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">canvas-main</text>
  <rect x="160" y="10" width="375.3" height="18" fill="#7aa2ff" rx="3" opacity="1"/>
  <text x="541.2569168745968" y="23" fill="#5dd39e" font-weight="700">20.2 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">offscreen-worker</text>
  <rect x="160" y="42" width="470.0" height="18" fill="#9c7cff" rx="3" opacity="0.85"/>
  <text x="635.99999972318" y="55" fill="#cbd5ff" font-weight="500">25.3 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">25.3 ms</text>
</svg>

### Fixture: `large-4000x3000.jpg`

| Config | Actual path | Time (median) | Time (best) | Output | Saved |
| --- | --- | --- | --- | --- | --- |
| `full` | `webcodecs-worker` | 81.7 ms | 80.7 ms | 406.9 KB | 90.4% |
| `no-webcodecs` | `offscreen-worker` | 82.1 ms | 80.6 ms | 406.9 KB | 90.4% |
| `no-workers` | `canvas-main` | 76.2 ms | 70.4 ms | 406.9 KB | 90.4% |

<svg viewBox="0 0 730 104" xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" role="img" aria-label="Benchmark: large-4000x3000.jpg">
  <line x1="160.0" y1="4" x2="160.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="160.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">0 ms</text>
  <line x1="277.5" y1="4" x2="277.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="277.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">21 ms</text>
  <line x1="395.0" y1="4" x2="395.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="395.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">41 ms</text>
  <line x1="512.5" y1="4" x2="512.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="512.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">62 ms</text>
  <line x1="630.0" y1="4" x2="630.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="630.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">82 ms</text>
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">canvas-main</text>
  <rect x="160" y="10" width="436.2" height="18" fill="#7aa2ff" rx="3" opacity="1"/>
  <text x="602.2241169793034" y="23" fill="#5dd39e" font-weight="700">76.2 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="42" width="467.7" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="633.7101096734285" y="55" fill="#cbd5ff" font-weight="500">81.7 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">offscreen-worker</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#9c7cff" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">82.1 ms</text>
</svg>

## Speedup vs canvas-main

| Fixture | Path | Median | Speedup |
| --- | --- | --- | --- |
| medium-1500x1000.jpg | `webcodecs-worker` | 25.3 ms | **0.80×** |
| large-4000x3000.jpg | `webcodecs-worker` | 81.7 ms | **0.93×** |
| medium-1500x1000.jpg | `offscreen-worker` | 25.3 ms | **0.80×** |
| large-4000x3000.jpg | `offscreen-worker` | 82.1 ms | **0.93×** |
| medium-1500x1000.jpg | `canvas-main` | 20.2 ms | **1.00×** |
| large-4000x3000.jpg | `canvas-main` | 76.2 ms | **1.00×** |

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
| image/jpeg | image/jpeg | 406.9 KB | 0.0% |
| image/webp | image/webp | 381.0 KB | 6.4% |
| image/avif | `image/avif` → image/webp | 381.0 KB | 6.4% |

## Feature comparison (v1.1.0)

Same fixtures, different option combinations — isolates the cost of each new feature (`sharpen`, `qualityBoost`, multi-step downscale, binary-search target-size). The scenario list is identical across library versions, so old vs new runs are directly comparable.

### Fixture: `medium-1500x1000.jpg`

| Scenario | Path | Median | Output | vs baseline (time) | vs baseline (size) |
| --- | --- | --- | --- | --- | --- |
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 24.0 ms | 448.8 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 19.9 ms | 448.8 KB | 0.83× (-4.1 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 25.9 ms | 424.2 KB | 1.08× (+1.9 ms) | 5.5% |
| WebP (q0.85) | `webcodecs-worker` | 123.8 ms | 394.4 KB | 5.16× (+99.8 ms) | 12.1% |
| WebP + qualityBoost | `webcodecs-worker` | 142.0 ms | 656.8 KB | 5.92× (+118.0 ms) | -46.4% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 53.3 ms | 406.3 KB | 2.22× (+29.3 ms) | 9.5% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

### Fixture: `large-4000x3000.jpg`

| Scenario | Path | Median | Output | vs baseline (time) | vs baseline (size) |
| --- | --- | --- | --- | --- | --- |
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 84.9 ms | 406.9 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 80.1 ms | 406.9 KB | 0.94× (-4.8 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 72.4 ms | 406.9 KB | 0.85× (-12.5 ms) | 0.0% |
| WebP (q0.85) | `webcodecs-worker` | 249.3 ms | 381.0 KB | 2.94× (+164.4 ms) | 6.4% |
| WebP + qualityBoost | `webcodecs-worker` | 294.1 ms | 871.3 KB | 3.46× (+209.2 ms) | -114.1% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 111.3 ms | 406.9 KB | 1.31× (+26.4 ms) | 0.0% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

## Raw runs

### Config: `full`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 28.9 ms | 18.8% |
| 2 | `webcodecs-worker` | 29.3 ms | 18.8% |
| 3 | `webcodecs-worker` | 25.3 ms | 18.8% |
| 4 | `webcodecs-worker` | 24.0 ms | 18.8% |
| 5 | `webcodecs-worker` | 25.3 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 84.2 ms | 90.4% |
| 2 | `webcodecs-worker` | 81.5 ms | 90.4% |
| 3 | `webcodecs-worker` | 81.7 ms | 90.4% |
| 4 | `webcodecs-worker` | 80.7 ms | 90.4% |
| 5 | `webcodecs-worker` | 97.4 ms | 90.4% |

### Config: `no-webcodecs`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 24.6 ms | 18.8% |
| 2 | `offscreen-worker` | 87.7 ms | 18.8% |
| 3 | `offscreen-worker` | 24.1 ms | 18.8% |
| 4 | `offscreen-worker` | 31.9 ms | 18.8% |
| 5 | `offscreen-worker` | 25.3 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 82.1 ms | 90.4% |
| 2 | `offscreen-worker` | 81.3 ms | 90.4% |
| 3 | `offscreen-worker` | 80.6 ms | 90.4% |
| 4 | `offscreen-worker` | 92.7 ms | 90.4% |
| 5 | `offscreen-worker` | 94.2 ms | 90.4% |

### Config: `no-workers`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 21.1 ms | 18.8% |
| 2 | `canvas-main` | 20.2 ms | 18.8% |
| 3 | `canvas-main` | 19.9 ms | 18.8% |
| 4 | `canvas-main` | 95.5 ms | 18.8% |
| 5 | `canvas-main` | 20.0 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 97.9 ms | 90.4% |
| 2 | `canvas-main` | 76.2 ms | 90.4% |
| 3 | `canvas-main` | 75.8 ms | 90.4% |
| 4 | `canvas-main` | 97.3 ms | 90.4% |
| 5 | `canvas-main` | 70.4 ms | 90.4% |

## Worker Pool — batch throughput (v2.0.0)

Batch of **6 × large-4000x3000.jpg** through `svc.compressAll()` with `maxConcurrency: 6` — the Worker Pool (new in v2.0.0) keeps a warm pool of `maxWorkers` Workers and feeds each one a task.

| Pool size | Batch median | Per image | Speedup vs 1 worker | Path |
| --- | --- | --- | --- | --- |
| `maxWorkers: 1` | 621.8 ms | 103.6 ms | 1.00× | `webcodecs-worker` |
| `maxWorkers: 4` | 269.1 ms | 44.8 ms | 2.31× | `webcodecs-worker` |

_Measured over 3 batches after 1 warm-up batch(es), pool reused across iterations._

## Methodology

- **Harness:** `bench/harness.html` loads the built `dist/index.js` and calls `svc.compress(file, { quality: 0.85, maxWidthOrHeight: 2048 })` in a loop.
- **Path forcing:** Three configs run sequentially in the same Chrome instance. Each config patches browser APIs (ImageDecoder, Worker) via `page.evaluate` BEFORE calling `compress()` — this is more reliable than `--disable-features` flags because the lib uses optimistic capability detection (per the v0.10.4 design principle: "trust main-thread caps optimistically").
  - `full` — no patches, cascade picks the best available path
  - `no-webcodecs` — `ImageDecoder` deleted → cascade falls to `offscreen-worker`
  - `no-workers` — `ImageDecoder` + `Worker` deleted → cascade falls to `canvas-main`
- **Warmup:** 1 unmeasured runs to prime JIT, V8 caches, and browser caches.
- **Iterations:** 5 measured runs per fixture. Median + best (min) reported.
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
