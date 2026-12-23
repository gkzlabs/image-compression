#!/usr/bin/env node
/**
 * v1.6.2 — Target-size ladder benchmark (#5 canvas reuse + #6 sharpen cache).
 *
 * Measures the five cases from the Phase-2 benchmark spec on a REAL browser
 * (Playwright/Puppeteer Chromium via puppeteer) with deterministic high-entropy
 * fixtures generated in-page (xorshift32) so every run sees identical bytes:
 *
 *   B1 single-probe-control       4000x3000 JPEG, maxSizeMB 5    (+sharpen 0.5)
 *   B2 binary-search-no-sharpen   4000x3000 JPEG, maxSizeMB 0.25 (sharpen 0)
 *   B3 binary-search-with-sharpen 4000x3000 JPEG, maxSizeMB 0.25 (sharpen 0.5)
 *   B4 strict-ladder-with-sharpen 4000x3000 JPEG, maxSizeMB 0.06, strict (+sharpen)
 *   B5 alpha-jpeg-bg-sharpen      2048x2048 PNG, maxSizeMB 0.15, jpeg, bg #fff
 *
 * Usage:
 *   npm run build
 *   node bench/target-size-bench.mjs --out bench/baseline-v1.6.0.json
 *   node bench/target-size-bench.mjs --compare bench/baseline-v1.6.0.json
 *
 * Env: TS_BENCH_WARMUP (default 2), TS_BENCH_MEASURED (default 10),
 *      PUPPETEER_EXECUTABLE_PATH (optional Chrome path).
 */
import puppeteer from 'puppeteer';
import http from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WARMUP_RUNS = parseInt(process.env.TS_BENCH_WARMUP || '2', 10);
const MEASURED_RUNS = parseInt(process.env.TS_BENCH_MEASURED || '10', 10);

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const outPath = argValue('--out');
const comparePath = argValue('--compare');

const CASES = [
  {
    id: 'B1',
    name: 'single-probe-control',
    fixture: 'jpeg',
    options: { maxWidthOrHeight: 2048, maxSizeMB: 5, sharpen: 0.5 },
  },
  {
    id: 'B2',
    name: 'binary-search-no-sharpen',
    fixture: 'jpeg',
    options: { maxWidthOrHeight: 2048, maxSizeMB: 0.25, sharpen: 0 },
  },
  {
    id: 'B3',
    name: 'binary-search-with-sharpen',
    fixture: 'jpeg',
    options: { maxWidthOrHeight: 2048, maxSizeMB: 0.25, sharpen: 0.5 },
  },
  {
    id: 'B4',
    name: 'strict-ladder-with-sharpen',
    fixture: 'jpeg',
    options: { maxWidthOrHeight: 2048, maxSizeMB: 0.06, targetSizeStrict: true, sharpen: 0.5 },
  },
  {
    id: 'B5',
    name: 'alpha-jpeg-bg-sharpen',
    fixture: 'alpha',
    options: { format: 'image/jpeg', maxSizeMB: 0.15, sharpen: 0.5, backgroundColor: '#ffffff' },
  },
];

const HARNESS_HTML = `<!doctype html>
<meta charset="utf-8">
<title>target-size bench</title>
<script type="module">
import { ImageCompression } from '/dist/index.js';

function createHighEntropyFixture(width, height, withAlpha = false) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  const data = img.data;
  let seed = 0x12345678;
  for (let i = 0; i < data.length; i += 4) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = seed & 0xff;
    data[i + 1] = (seed >>> 8) & 0xff;
    data[i + 2] = (seed >>> 16) & 0xff;
    data[i + 3] = withAlpha && ((i / 4) % width < width / 4) ? 0 : 255;
  }
  ctx.putImageData(img, 0, 0);
  const mime = withAlpha ? 'image/png' : 'image/jpeg';
  return new Promise((resolve) =>
    canvas.toBlob(
      (blob) => resolve(new File([blob], withAlpha ? 'fixture.png' : 'fixture.jpg', { type: mime })),
      mime,
      0.92,
    ),
  );
}

const fixtures = {};

window.__tsBench = {
  async initFixtures() {
    fixtures.jpeg = await createHighEntropyFixture(4000, 3000, false);
    fixtures.alpha = await createHighEntropyFixture(2048, 2048, true);
    return {
      jpegBytes: fixtures.jpeg.size,
      alphaBytes: fixtures.alpha.size,
    };
  },

  async measureAlphaBackground(blob) {
    // Left quarter of the fixture is fully transparent. Sample far from the
    // boundary (x < width/8) — with backgroundColor #ffffff the result must be
    // near-white there; red/colour bleed means the background was composited
    // before sharpening (old order halo).
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const regionW = Math.max(1, Math.floor(bmp.width / 8));
    const px = ctx.getImageData(0, 0, regionW, bmp.height).data;
    let minCh = 255;
    let sum = 0;
    let count = 0;
    for (let i = 0; i < px.length; i += 4 * 7) {
      const m = Math.min(px[i], px[i + 1], px[i + 2]);
      if (m < minCh) minCh = m;
      sum += m;
      count++;
    }
    bmp.close();
    return { bgMinChannel: minCh, bgMeanChannel: Number((sum / count).toFixed(1)) };
  },

  async runCase(caseDef, warmup, measured) {
    const file = fixtures[caseDef.fixture];
    if (!file) return { error: 'fixture not initialised' };
    const svc = new ImageCompression();
    try {
      for (let i = 0; i < warmup; i++) {
        await svc.compress(file, caseDef.options);
      }
      const times = [];
      let lastResult = null;
      for (let i = 0; i < measured; i++) {
        const t0 = performance.now();
        lastResult = await svc.compress(file, caseDef.options);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const p50 = times[Math.floor(times.length * 0.5)];
      const p95 = times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)];
      const entry = {
        p50Ms: Number(p50.toFixed(1)),
        p95Ms: Number(p95.toFixed(1)),
        minMs: Number(times[0].toFixed(1)),
        maxMs: Number(times[times.length - 1].toFixed(1)),
        path: lastResult.path,
        bytes: lastResult.compressedSize,
        dims: lastResult.width + 'x' + lastResult.height,
        width: lastResult.width,
        height: lastResult.height,
        outputQuality: lastResult.outputQuality ?? null,
        targetMet: lastResult.targetMet ?? null,
        mimeType: lastResult.mimeType,
      };
      if (caseDef.fixture === 'alpha') {
        Object.assign(entry, await this.measureAlphaBackground(lastResult.blob));
      }
      return entry;
    } finally {
      svc.dispose();
    }
  },
};
window.__tsBenchReady = true;
</script>
`;

function startServer(root) {
  return new Promise((resolveServer) => {
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.mjs': 'text/javascript; charset=utf-8',
      '.map': 'application/json',
    };
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      if (url === '/' || url === '/bench.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(HARNESS_HTML);
        return;
      }
      const filePath = join(root, url);
      if (!filePath.startsWith(root)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      let body;
      try {
        body = readFileSync(filePath);
      } catch {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = filePath.slice(filePath.lastIndexOf('.'));
      res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => resolveServer({ server, port: server.address().port }));
  });
}

function gitCommit() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
  } catch {
    return null;
  }
}

async function main() {
  if (!existsSync(resolve(ROOT, 'dist/index.js')) || !existsSync(resolve(ROOT, 'dist/worker.js'))) {
    throw new Error('dist/ missing — run `npm run build` first');
  }
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf-8'));
  const { server, port } = await startServer(ROOT);
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const results = {};
  let fixtureInfo = null;
  let browserVersion = null;
  try {
    browserVersion = await browser.version();
    const page = await browser.newPage();
    page.on('pageerror', (err) => console.error('[page error]', err.message));
    await page.goto(`http://127.0.0.1:${port}/bench.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__tsBenchReady === true, { timeout: 30000 });
    fixtureInfo = await page.evaluate(() => window.__tsBench.initFixtures());
    console.error(
      `[ts-bench] fixtures: jpeg=${fixtureInfo.jpegBytes}B alpha=${fixtureInfo.alphaBytes}B · ${browserVersion}`,
    );
    for (const c of CASES) {
      process.stderr.write(`[ts-bench] ${c.id} ${c.name} ... `);
      const r = await page.evaluate(
        (caseDef, warmup, measured) => window.__tsBench.runCase(caseDef, warmup, measured),
        c,
        WARMUP_RUNS,
        MEASURED_RUNS,
      );
      results[c.id] = { ...r, name: c.name };
      console.error(`p50=${r.p50Ms}ms p95=${r.p95Ms}ms ${r.dims} ${r.bytes}B q=${r.outputQuality} met=${r.targetMet} path=${r.path}`);
    }
  } finally {
    await browser.close();
    server.close();
  }

  const payload = {
    meta: {
      createdAt: new Date().toISOString(),
      version: pkg.version,
      commit: gitCommit(),
      browser: browserVersion,
      warmupRuns: WARMUP_RUNS,
      measuredRuns: MEASURED_RUNS,
      platforms: process.platform,
      fixtures: fixtureInfo,
      cases: CASES,
    },
    results,
  };

  if (outPath) {
    const abs = resolve(process.cwd(), outPath);
    writeFileSync(abs, JSON.stringify(payload, null, 2) + '\n');
    console.log(`[ts-bench] wrote ${abs}`);
  }

  console.log('\n| Case | p50 | p95 | dims | bytes | quality | targetMet | path |');
  console.log('| --- | ---: | ---: | --- | ---: | ---: | --- | --- |');
  for (const c of CASES) {
    const r = results[c.id];
    console.log(
      `| ${c.id} ${r.name} | ${r.p50Ms} ms | ${r.p95Ms} ms | ${r.dims} | ${r.bytes} | ${r.outputQuality ?? 'n/a'} | ${r.targetMet ?? 'n/a'} | ${r.path} |`,
    );
  }
  const b5 = results.B5;
  if (b5 && b5.bgMinChannel !== undefined) {
    console.log(`\nB5 transparent-area background: min=${b5.bgMinChannel} mean=${b5.bgMeanChannel} (255 = pure white)`);
  }

  if (comparePath) {
    const abs = resolve(process.cwd(), comparePath);
    const base = JSON.parse(readFileSync(abs, 'utf-8'));
    console.log(`\n=== Compare vs ${comparePath} (${base.meta?.version} @ ${base.meta?.commit}, ${base.meta?.measuredRuns} runs) ===`);
    console.log('| Case | before p50 | after p50 | Δp50 | before p95 | after p95 | bytes before→after | parity |');
    console.log('| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |');
    let allParity = true;
    let b1Ok = true;
    let b3Ok = null;
    let b3Delta = null;
    for (const c of CASES) {
      const before = base.results?.[c.id];
      const after = results[c.id];
      if (!before) continue;
      const delta = ((after.p50Ms - before.p50Ms) / before.p50Ms) * 100;
      const parityFields = [
        after.dims === before.dims,
        after.targetMet === before.targetMet,
        String(after.outputQuality) === String(before.outputQuality),
        // B5 intentionally changes the transparent-area composite order; its
        // bytes may differ slightly. Full byte parity is required for B1–B4.
        c.fixture === 'alpha' ? true : after.bytes === before.bytes,
      ];
      const parity = parityFields.every(Boolean);
      if (!parity) allParity = false;
      if (c.id === 'B1') b1Ok = Math.abs(delta) <= 5;
      if (c.id === 'B3') {
        b3Delta = delta;
        b3Ok = delta <= -30;
      }
      console.log(
        `| ${c.id} ${c.name} | ${before.p50Ms} ms | ${after.p50Ms} ms | ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}% | ${before.p95Ms} ms | ${after.p95Ms} ms | ${before.bytes}→${after.bytes} | ${parity ? '✓' : '✗ ' + JSON.stringify({ dims: [before.dims, after.dims], q: [before.outputQuality, after.outputQuality], met: [before.targetMet, after.targetMet], bytes: [before.bytes, after.bytes] })} |`,
      );
    }
    console.log('\nAcceptance:');
    console.log(`  B1 single-probe p50 within ±5%: ${b1Ok ? 'PASS' : 'FAIL'}`);
    console.log(`  B3 binary+sharpen p50 ≥30% faster: ${b3Ok === true ? 'PASS' : b3Ok === null ? 'N/A' : 'FAIL'} (${b3Delta === null ? 'n/a' : b3Delta.toFixed(1) + '%'})`);
    console.log(`  Output parity (dims/targetMet/quality; bytes B1–B4): ${allParity ? 'PASS' : 'FAIL'}`);
  }
}

main().catch((err) => {
  console.error('[ts-bench] fatal:', err?.stack ?? err);
  process.exit(1);
});
