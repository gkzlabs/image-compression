# Benchmarks

> **TL;DR**
>
> - Compress a **4.14 MB** JPEG in **75.8 ms** on Chrome 149 (`offscreen-worker` path).
> - **`offscreen-worker`** is **1.08× faster than `canvas-main`** on the largest fixture.
> - On modern browsers all 3 paths finish in well under 100ms — the real win is **universal compatibility** (works on every browser, no polyfill needed).
>
> [📊 Live interactive dashboard](https://gkzlabs.github.io/image-compression/bench/)

## Path verdict

When to use which path (the cascade picks automatically, but you can force by disabling features):

| Path | Best for | Browser support | Trade-off |
| --- | --- | --- | --- |
| `webcodecs-worker` ⚡ | Modern apps where you control the browser baseline | Chrome 94+, Edge 94+, Safari 16.4+, Firefox 130+ | GPU-accelerated decode; needs WebCodecs |
| `offscreen-worker` 🥈 | Mid-tier browser support without main-thread blocking | Same as above + older Chrome via fallback | OffscreenCanvas; ~10% slower than WebCodecs |
| `canvas-main` 🥉 | Universal fallback (works everywhere, including Node/test env) | 100% of browsers | Blocks main thread; no worker isolation |
| `server-fallback` | Last-resort passthrough | N/A | No compression — caller uploads original |

> **Practical tip:** on small files (<100 KB), the cascade may skip Worker paths because the postMessage overhead exceeds the decode cost. See the [live dashboard](https://gkzlabs.github.io/image-compression/bench/) for real numbers per fixture size.

**Library version:** `@gkzlabs/image-compression@1.6.2`
**Browser:** Chrome/159.0.8154.113
**Run at:** 2026-12-25T21:57:52.008Z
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
| `full` | `webcodecs-worker` | 25.7 ms | 21.9 ms | 448.8 KB | 18.8% |
| `no-webcodecs` | `offscreen-worker` | 31.5 ms | 24.8 ms | 448.8 KB | 18.8% |
| `no-workers` | `canvas-main` | 19.7 ms | 18.9 ms | 448.8 KB | 18.8% |

<svg viewBox="0 0 730 104" xmlns="http://www.w3.org/2000/svg" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" role="img" aria-label="Benchmark: medium-1500x1000.jpg">
  <line x1="160.0" y1="4" x2="160.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="160.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">0 ms</text>
  <line x1="277.5" y1="4" x2="277.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="277.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">8 ms</text>
  <line x1="395.0" y1="4" x2="395.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="395.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">16 ms</text>
  <line x1="512.5" y1="4" x2="512.5" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="512.5" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">24 ms</text>
  <line x1="630.0" y1="4" x2="630.0" y2="100" stroke="#30363d" stroke-width="0.5" stroke-dasharray="2,2"/>
  <text x="630.0" y="103" text-anchor="middle" fill="#6e83b8" font-size="10">32 ms</text>
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">canvas-main</text>
  <rect x="160" y="10" width="293.9" height="18" fill="#7aa2ff" rx="3" opacity="1"/>
  <text x="459.9365079809749" y="23" fill="#5dd39e" font-weight="700">19.7 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="42" width="383.5" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="549.4603175047844" y="55" fill="#cbd5ff" font-weight="500">25.7 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">offscreen-worker</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#9c7cff" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">31.5 ms</text>
</svg>

### Fixture: `large-4000x3000.jpg`

| Config | Actual path | Time (median) | Time (best) | Output | Saved |
| --- | --- | --- | --- | --- | --- |
| `full` | `webcodecs-worker` | 78.8 ms | 75.7 ms | 406.9 KB | 90.4% |
| `no-webcodecs` | `offscreen-worker` | 75.8 ms | 74.9 ms | 406.9 KB | 90.4% |
| `no-workers` | `canvas-main` | 82.1 ms | 70.5 ms | 406.9 KB | 90.4% |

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
  <text x="152" y="20" text-anchor="end" fill="#f1f5ff" font-weight="700">offscreen-worker</text>
  <rect x="160" y="10" width="433.9" height="18" fill="#9c7cff" rx="3" opacity="1"/>
  <text x="599.9342264886677" y="23" fill="#5dd39e" font-weight="700">75.8 ms ⚡</text>
  <text x="152" y="52" text-anchor="end" fill="#cbd5ff" font-weight="500">webcodecs-worker</text>
  <rect x="160" y="42" width="451.1" height="18" fill="#61DAFB" rx="3" opacity="0.85"/>
  <text x="617.1084043187097" y="55" fill="#cbd5ff" font-weight="500">78.8 ms</text>
  <text x="152" y="84" text-anchor="end" fill="#cbd5ff" font-weight="500">canvas-main</text>
  <rect x="160" y="74" width="470.0" height="18" fill="#7aa2ff" rx="3" opacity="0.85"/>
  <text x="636" y="87" fill="#cbd5ff" font-weight="500">82.1 ms</text>
</svg>

## Speedup vs canvas-main

| Fixture | Path | Median | Speedup |
| --- | --- | --- | --- |
| medium-1500x1000.jpg | `webcodecs-worker` | 25.7 ms | **0.77×** |
| large-4000x3000.jpg | `webcodecs-worker` | 78.8 ms | **1.04×** |
| medium-1500x1000.jpg | `offscreen-worker` | 31.5 ms | **0.63×** |
| large-4000x3000.jpg | `offscreen-worker` | 75.8 ms | **1.08×** |
| medium-1500x1000.jpg | `canvas-main` | 19.7 ms | **1.00×** |
| large-4000x3000.jpg | `canvas-main` | 82.1 ms | **1.00×** |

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
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 24.7 ms | 448.8 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 19.0 ms | 448.8 KB | 0.77× (-5.7 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 24.2 ms | 424.2 KB | 0.98× (-0.5 ms) | 5.5% |
| WebP (q0.85) | `webcodecs-worker` | 116.9 ms | 394.4 KB | 4.73× (+92.2 ms) | 12.1% |
| WebP + qualityBoost | `webcodecs-worker` | 134.6 ms | 656.8 KB | 5.45× (+109.9 ms) | -46.4% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 57.0 ms | 406.3 KB | 2.31× (+32.3 ms) | 9.5% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

### Fixture: `large-4000x3000.jpg`

| Scenario | Path | Median | Output | vs baseline (time) | vs baseline (size) |
| --- | --- | --- | --- | --- | --- |
| Baseline (q0.85, ≤2048px, cascade) | `webcodecs-worker` | 74.3 ms | 406.9 KB | — | — |
| canvas-main baseline (no sharpen) | `canvas-main` | 70.8 ms | 406.9 KB | 0.95× (-3.5 ms) | 0.0% |
| canvas-main + sharpen 0.3 | `canvas-main` | 72.2 ms | 406.9 KB | 0.97× (-2.1 ms) | 0.0% |
| WebP (q0.85) | `webcodecs-worker` | 247.0 ms | 381.0 KB | 3.32× (+172.7 ms) | 6.4% |
| WebP + qualityBoost | `webcodecs-worker` | 311.2 ms | 871.3 KB | 4.19× (+236.9 ms) | -114.1% |
| maxSizeMB: 0.4 (target-size mode) | `webcodecs-worker` | 115.6 ms | 406.9 KB | 1.56× (+41.3 ms) | 0.0% |

_Note: `sharpen` only applies on the `canvas-main` path (workers don't sharpen). On builds before v1.1.0 the `sharpen`/`qualityBoost` scenarios are no-ops (options ignored), so they report the un-featured baseline — exactly the "feature on vs off" comparison._

## Raw runs

### Config: `full`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 25.7 ms | 18.8% |
| 2 | `webcodecs-worker` | 31.0 ms | 18.8% |
| 3 | `webcodecs-worker` | 37.5 ms | 18.8% |
| 4 | `webcodecs-worker` | 22.1 ms | 18.8% |
| 5 | `webcodecs-worker` | 21.9 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `webcodecs-worker` | 78.8 ms | 90.4% |
| 2 | `webcodecs-worker` | 75.7 ms | 90.4% |
| 3 | `webcodecs-worker` | 75.7 ms | 90.4% |
| 4 | `webcodecs-worker` | 98.0 ms | 90.4% |
| 5 | `webcodecs-worker` | 100.2 ms | 90.4% |

### Config: `no-webcodecs`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 24.8 ms | 18.8% |
| 2 | `offscreen-worker` | 28.4 ms | 18.8% |
| 3 | `offscreen-worker` | 35.1 ms | 18.8% |
| 4 | `offscreen-worker` | 64.4 ms | 18.8% |
| 5 | `offscreen-worker` | 31.5 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `offscreen-worker` | 75.8 ms | 90.4% |
| 2 | `offscreen-worker` | 75.7 ms | 90.4% |
| 3 | `offscreen-worker` | 76.2 ms | 90.4% |
| 4 | `offscreen-worker` | 74.9 ms | 90.4% |
| 5 | `offscreen-worker` | 76.9 ms | 90.4% |

### Config: `no-workers`

#### medium-1500x1000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 21.6 ms | 18.8% |
| 2 | `canvas-main` | 19.7 ms | 18.8% |
| 3 | `canvas-main` | 73.5 ms | 18.8% |
| 4 | `canvas-main` | 19.7 ms | 18.8% |
| 5 | `canvas-main` | 18.9 ms | 18.8% |

#### large-4000x3000.jpg

| Run | Path | Time | Ratio |
| --- | --- | --- | --- |
| 1 | `canvas-main` | 101.8 ms | 90.4% |
| 2 | `canvas-main` | 72.1 ms | 90.4% |
| 3 | `canvas-main` | 139.7 ms | 90.4% |
| 4 | `canvas-main` | 82.1 ms | 90.4% |
| 5 | `canvas-main` | 70.5 ms | 90.4% |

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
