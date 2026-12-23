# Benchmarks

Performance benchmarks for the 3 main cascade paths.

## Quick start

```bash
npm run build && npm run bench
```

Output is written to `results/BENCHMARKS.md` (human-readable) and `results/latest.json` (raw).

## What it does

1. Builds the library (`dist/index.js`)
2. Generates 2 deterministic JPEG fixtures (medium 553KB + large 4.14MB)
3. Launches headless Chrome 3 times — each run patches browser APIs to force the cascade to pick a different path
4. Runs each path 5 times (1 warmup + 5 measured) per fixture
5. Runs the **feature comparison matrix** (v1.1.0) — the same fixtures through different option combinations (`sharpen`, `qualityBoost`, `maxSizeMB` binary search) to isolate each feature's cost
6. Aggregates results (median + best) into `BENCHMARKS.md`

## Files

```
bench/
├── README.md                # this file
├── harness.html             # web page that runs the lib in-browser
├── runner.mjs               # Node script: puppeteer + HTTP server + aggregation
├── fixtures/
│   ├── generate.mjs         # creates deterministic JPEG fixtures
│   ├── medium-1500x1000.jpg # committed
│   └── large-4000x3000.jpg  # committed
└── results/
    ├── BENCHMARKS.md        # generated, committed
    ├── latest.json          # generated, gitignored
    ├── BENCHMARKS-v1.0.3.md # archived pre-v1.1.0 A/B baseline (committed)
    └── latest-v1.0.3.json   # raw numbers for the A/B baseline (committed)
```

## Feature comparison matrix (v1.1.0)

After the 3 cascade-path configs, the runner measures 6 scenarios per fixture:

| Scenario | Options | Force | What it isolates |
| --- | --- | --- | --- |
| `baseline` | `q0.85, ≤2048px` | cascade | the default path (multi-step downscale included) |
| `canvas-baseline` | `q0.85, ≤2048px` | `no-workers` | canvas-main without sharpen (fair baseline) |
| `sharpen-0.3` | `+ sharpen: 0.3` | `no-workers` | cost of the unsharp mask (canvas-main only) |
| `webp` | `format: webp` | cascade | WebP encode cost + size |
| `webp-boost` | `+ qualityBoost` | cascade | qualityBoost effect (size/time vs plain WebP) |
| `maxsize` | `maxSizeMB: 0.4` | cascade | binary-search quality path (v1.1.0) vs fixed ladder |

**A/B old-vs-new:** unknown options are silently ignored by pre-v1.1.0 builds, so the exact same scenario list runs against a v1.0.3 build unchanged — `sharpen-0.3` and `webp-boost` then report the un-featured baseline. To reproduce the A/B: `git worktree add /tmp/ic-old HEAD && npm run build && npm run bench` in the worktree, then archive `bench/results/*` as `*-v1.0.3.*` (the current archive was produced this way).

## How path forcing works

The library's `selectPaths()` is intentionally optimistic (per v0.10.4 design) — it tries Worker paths even if capability detection says they might fail. So Chrome's `--disable-features` flags don't reliably force path selection.

Instead, the harness uses `page.evaluate` to patch browser APIs BEFORE calling `compress()`:

| Config | Patches | Cascade falls to |
| --- | --- | --- |
| `full` | (none) | best available (usually `webcodecs-worker`) |
| `no-webcodecs` | `ImageDecoder = undefined` | `offscreen-worker` |
| `no-workers` | `ImageDecoder = undefined` + `Worker` throws | `canvas-main` |

## Environment variables

| Var | Default | Description |
| --- | --- | --- |
| `BENCH_ITERATIONS` | `5` | Measured runs per fixture (median) |
| `BENCH_WARMUP` | `1` | Warmup runs (not measured) |
| `BENCH_PORT` | `0` (auto) | HTTP server port for the harness |

Example: `BENCH_ITERATIONS=20 npm run bench` for tighter medians.

## CI

The `.github/workflows/bench.yml` workflow runs on `workflow_dispatch` and weekly schedule. It commits updated `results/BENCHMARKS.md` back to the repo.

## Interpreting results

Times vary 5-20% run-to-run. Use the **median**, not the mean, for stable comparisons.

The "Speedup vs canvas-main" table is a relative comparison. Note that for small files in headless Chrome on fast hardware, all paths are similar — the differences show up more on:
- Slow CPUs (mobile devices)
- Large files (10+ MB)
- Under contention (other tabs, processes)

Use the benchmark to detect **regressions** (sudden 2-3x slowdown) more than to compare absolute speeds.

## Target-size ladder benchmark (v1.6.2)

`bench/target-size-bench.mjs` measures the #5 canvas-reuse + #6 sharpen-cache optimization with five deterministic high-entropy cases generated in-page (xorshift32):

| Case | Fixture | Options |
| --- | --- | --- |
| B1 `single-probe-control` | 4000×3000 JPEG | `maxWidthOrHeight: 2048`, `maxSizeMB: 5`, `sharpen: 0.5` |
| B2 `binary-search-no-sharpen` | 4000×3000 JPEG | `maxWidthOrHeight: 2048`, `maxSizeMB: 0.25`, `sharpen: 0` |
| B3 `binary-search-with-sharpen` | 4000×3000 JPEG | `maxWidthOrHeight: 2048`, `maxSizeMB: 0.25`, `sharpen: 0.5` |
| B4 `strict-ladder-with-sharpen` | 4000×3000 JPEG | `maxWidthOrHeight: 2048`, `maxSizeMB: 0.06`, `targetSizeStrict: true`, `sharpen: 0.5` |
| B5 `alpha-jpeg-bg-sharpen` | 2048×2048 PNG (25% transparent) | `format: 'image/jpeg'`, `maxSizeMB: 0.15`, `sharpen: 0.5`, `backgroundColor: '#ffffff'` |

```bash
npm run build
node bench/target-size-bench.mjs --out bench/baseline-v1.6.0.json   # save baseline
node bench/target-size-bench.mjs --compare bench/baseline-v1.6.0.json  # A/B compare
```

Defaults: 2 warmup + 10 measured runs per case (override with `TS_BENCH_WARMUP` / `TS_BENCH_MEASURED`), Chromium via puppeteer (`PUPPETEER_EXECUTABLE_PATH` optional). Output JSON stores p50/p95, path, bytes, dims, `outputQuality`, `targetMet` and (B5) the mean/min channel of the transparent background region. `--compare` prints Δp50/Δp95, output parity and the acceptance gates (B1 ±5%, B3 ≥30% faster, parity B1–B4 bytes exact).

Baseline committed at `bench/baseline-v1.6.0.json` (main `bebe12b`, Chrome 159, 10 runs). v1.6.2 final comparison (surface reuse + sharpen cache + log-linear quality search): **B1 −2.8% · B2 −34.9% · B3 −45.9% · B4 −38.7% · B5 −28.8%**; dims/`targetMet` identical, B5 background min channel 255. Acceptance: B1 ±5% PASS, B3 ≥30% PASS; quality/bytes differ slightly within budget because the new search selects a different fitting quality (B1–B4 original-byte parity is not expected after the search change — B4 bytes identical, B2/B5 smaller). The earlier Phase-2-only run was B3 −3.8% (sharpen cache alone was small; the search reduction is what unlocked the ≥30% win).
