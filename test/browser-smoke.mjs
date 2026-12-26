#!/usr/bin/env node
/**
 * Browser smoke test — proves the SHIPPED bundle works in a real browser.
 *
 * Why this exists: the unit suite runs on happy-dom with @napi-rs/canvas as a
 * Canvas2D polyfill, so it cannot cover the parts that actually break in
 * production — real Worker loading, OffscreenCanvas, WebCodecs, and
 * `new URL('./worker.js', import.meta.url)` resolution. Every "works on my
 * machine, 404 in production" bug in this project's history lived in that gap.
 *
 * What it does:
 *   1. Ensures dist/ is built and the bench fixture exists
 *   2. Serves the repo root over HTTP (so /dist/* is reachable same-origin)
 *   3. Loads test/smoke.html in real Chromium and drives window.__icSmoke
 *   4. Asserts each cascade path, the __IC_WORKER_URL escape hatch, and — most
 *      importantly — that a worker URL that 404s makes the cascade FALL BACK
 *      instead of hanging forever
 *
 * Usage:
 *   npm run test:browser
 *   SMOKE_CHROME=/path/to/chrome npm run test:browser   # e.g. Chrome 149
 *
 * Exit code 0 = all cases passed (skips allowed), 1 = a failure.
 */

import puppeteer from 'puppeteer';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import http from 'node:http';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FIXTURE = resolve(ROOT, 'bench', 'fixtures', 'medium-1500x1000.jpg');

const CASE_TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 30_000);
const MAX_EDGE = 1024;

const results = [];

function log(msg) {
  process.stdout.write(`[smoke] ${msg}\n`);
}

function record(name, status, detail) {
  results.push({ name, status, detail });
  const icon = status === 'PASS' ? '✓' : status === 'SKIP' ? '○' : '✗';
  process.stdout.write(`  ${icon} ${name} — ${detail}\n`);
}

// ─── setup ──────────────────────────────────────────────────────────────────

function ensureBuild() {
  const bundle = resolve(ROOT, 'dist', 'index.js');
  const worker = resolve(ROOT, 'dist', 'worker.js');
  if (existsSync(bundle) && existsSync(worker)) return;
  log('dist/ missing — running build...');
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
}

function ensureFixture() {
  if (!existsSync(FIXTURE)) {
    log('bench fixture missing — generating...');
    execSync('node bench/fixtures/generate.mjs', { cwd: ROOT, stdio: 'inherit' });
  }
  if (!existsSync(FIXTURE)) throw new Error(`fixture missing: ${FIXTURE}`);
  return readFileSync(FIXTURE).toString('base64');
}

/** Minimal static server rooted at the repo (serves /dist/* and /test/*). */
function startServer(root) {
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.jpg': 'image/jpeg',
    '.png': 'image/png',
    '.wasm': 'application/wasm',
  };
  return new Promise((res) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const filePath = join(root, url);
      if (!filePath.startsWith(root)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      // One read, no stat-then-read window: ENOENT and EISDIR both mean 404.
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
    server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port }));
  });
}

/** page.evaluate + hard timeout, so a hang is a failure instead of a stall. */
async function evalCase(page, args) {
  return page.evaluate(
    async ({ args, timeoutMs }) => {
      const timeout = new Promise((res) => setTimeout(() => res({ hung: true }), timeoutMs));
      return Promise.race([window.__icSmoke.compress(args), timeout]);
    },
    { args, timeoutMs: CASE_TIMEOUT_MS },
  );
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  ensureBuild();
  const fixtureBase64 = ensureFixture();
  const { server, port } = await startServer(ROOT);
  const base = `http://127.0.0.1:${port}`;

  const launchOptions = { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] };
  if (process.env.SMOKE_CHROME) launchOptions.executablePath = process.env.SMOKE_CHROME;
  const browser = await puppeteer.launch(launchOptions);
  const browserVersion = await browser.version();
  log(`browser: ${browserVersion}`);
  log(`fixture: ${(statSync(FIXTURE).size / 1024).toFixed(0)} KB\n`);

  const page = await browser.newPage();
  const consoleLines = [];
  page.on('console', (msg) => consoleLines.push(`${msg.type()}: ${msg.text()}`));
  page.on('pageerror', (err) => consoleLines.push(`pageerror: ${err.message}`));

  try {
    await page.goto(`${base}/test/smoke.html`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => window.__smokeReady === true, { timeout: 15_000 });

    const caps = await page.evaluate(() => window.__icSmoke.capabilities());
    log(`capabilities: ${JSON.stringify(caps)}\n`);

    const common = { fixtureBase64, name: 'medium-1500x1000.jpg' };
    const opts = { quality: 0.85, maxWidthOrHeight: MAX_EDGE };

    // 1–3. Each explicit cascade path
    for (const path of ['webcodecs-worker', 'offscreen-worker', 'canvas-main']) {
      const r = await evalCase(page, { ...common, options: { ...opts, forcePath: path } });
      if (r.hung) {
        record(`forcePath: ${path}`, 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
      } else if (!r.ok) {
        if (path === 'canvas-main') {
          record(`forcePath: ${path}`, 'FAIL', `${r.code}: ${r.message}`);
        } else {
          record(`forcePath: ${path}`, 'SKIP', `not viable here (${r.code})`);
        }
      } else if (r.path !== path) {
        record(`forcePath: ${path}`, 'FAIL', `reported path ${r.path}`);
      } else if (path !== 'server-fallback' && r.compressedSize >= r.originalSize) {
        record(`forcePath: ${path}`, 'FAIL', `no size win (${r.compressedSize} >= ${r.originalSize})`);
      } else {
        record(
          `forcePath: ${path}`,
          'PASS',
          `${r.width}x${r.height} ${(r.compressedSize / 1024).toFixed(0)}KB (-${(100 - (r.compressedSize / r.originalSize) * 100).toFixed(0)}%) ${r.durationMs}ms`,
        );
      }
    }

    // 4. server-fallback returns the original bytes untouched
    {
      const r = await evalCase(page, { ...common, options: { ...opts, forcePath: 'server-fallback' } });
      if (r.ok && r.path === 'server-fallback' && r.compressedSize === r.originalSize) {
        record('forcePath: server-fallback', 'PASS', `original bytes returned (${(r.originalSize / 1024).toFixed(0)}KB)`);
      } else {
        record('forcePath: server-fallback', 'FAIL', JSON.stringify(r).slice(0, 160));
      }
    }

    // 5. Default cascade (no forcePath) — the path a real user hits
    {
      const r = await evalCase(page, { ...common, options: opts });
      if (r.ok && r.compressedSize < r.originalSize) {
        record('cascade (default)', 'PASS', `picked ${r.path}, ${(r.compressedSize / 1024).toFixed(0)}KB, max edge ${Math.max(r.width, r.height)}`);
      } else {
        record('cascade (default)', 'FAIL', JSON.stringify(r).slice(0, 160));
      }
    }

    // 6. maxSizeMB budget is honoured on the real encode path
    {
      const r = await evalCase(page, { ...common, options: { ...opts, maxSizeMB: 0.2 } });
      const budget = 0.2 * 1024 * 1024;
      if (r.ok && r.compressedSize <= budget) {
        record('maxSizeMB: 0.2', 'PASS', `${(r.compressedSize / 1024).toFixed(0)}KB ≤ 205KB (${r.path})`);
      } else {
        record('maxSizeMB: 0.2', 'FAIL', r.ok ? `${r.compressedSize} bytes > budget` : r.code);
      }
    }

    // 6b. v1.4.0 strict target size — on the REAL (in-worker) ladder: the default
    //     floors must give up, `targetSizeStrict` must still hit the budget (past
    //     the quality floor and/or the dimension floor — a real encoder usually
    //     pays in quality first), and the result must report it
    //     (targetMet / outputScale / outputQuality).
    //     Calibrated against this same build: an unreachable target makes the
    //     default ladder return its floor; the strict runs then ask for 75% of it.
    {
      const r = await page.evaluate(
        async ({ fixtureBase64, timeoutMs }) => {
          const hang = new Promise((res) => setTimeout(() => res({ hung: true }), timeoutMs));
          const work = (async () => {
            const { ImageCompression } = await import('/dist/index.js');
            const binary = atob(fixtureBase64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const file = () => new File([bytes], 'medium-1500x1000.jpg', { type: 'image/jpeg' });
            const base = { quality: 0.85, maxWidthOrHeight: 512 };
            const svc = new ImageCompression();
            try {
              const floor = await svc.compress(file(), { ...base, maxSizeMB: 1e-9 });
              const targetBytes = Math.floor(floor.compressedSize * 0.75);
              const maxSizeMB = targetBytes / 1024 / 1024;
              const relaxed = await svc.compress(file(), { ...base, maxSizeMB });
              const strict = await svc.compress(file(), {
                ...base,
                maxSizeMB,
                targetSizeStrict: true,
                minDimension: 48,
              });
              return {
                ok: true,
                targetBytes,
                relaxed: { met: relaxed.targetMet, bytes: relaxed.compressedSize, scale: relaxed.outputScale, path: relaxed.path },
                strict: { met: strict.targetMet, bytes: strict.compressedSize, scale: strict.outputScale, quality: strict.outputQuality, path: strict.path },
              };
            } catch (err) {
              return { ok: false, message: err instanceof Error ? err.message : String(err) };
            } finally {
              svc.dispose();
            }
          })();
          return Promise.race([work, hang]);
        },
        { fixtureBase64, timeoutMs: CASE_TIMEOUT_MS },
      );

      if (r.hung) {
        record('strict target size (v1.4.0)', 'FAIL', `compress() never settled (> ${CASE_TIMEOUT_MS}ms)`);
      } else if (!r.ok) {
        record('strict target size (v1.4.0)', 'FAIL', r.message || JSON.stringify(r).slice(0, 160));
      } else if (
        r.strict.met === true &&
        r.strict.bytes <= r.targetBytes &&
        r.relaxed.met === false &&
        // Went past at least one default floor: lower quality than 0.2, or
        // dimensions below 50%.
        (r.strict.quality < 0.2 || r.strict.scale < 0.5)
      ) {
        record(
          'strict target size (v1.4.0)',
          'PASS',
          `default stops at ${(r.relaxed.bytes / 1024).toFixed(1)}KB (targetMet=false) · strict reaches ${(r.strict.bytes / 1024).toFixed(1)}KB ≤ ${(r.targetBytes / 1024).toFixed(1)}KB at scale ${r.strict.scale} (q ${r.strict.quality}, ${r.strict.path})`,
        );
      } else {
        record(
          'strict target size (v1.4.0)',
          'FAIL',
          `relaxed=${JSON.stringify(r.relaxed)} strict=${JSON.stringify(r.strict)} target=${r.targetBytes}`,
        );
      }
    }

    // 7. __IC_WORKER_URL escape hatch (absolute URL — the Chrome 149 rule)
    {
      const r = await evalCase(page, { ...common, options: opts, workerUrl: '/dist/worker.js' });
      if (r.ok && String(r.path).endsWith('worker')) {
        record('__IC_WORKER_URL override', 'PASS', `used ${r.path} from the override URL`);
      } else {
        record('__IC_WORKER_URL override', 'FAIL', JSON.stringify(r).slice(0, 160));
      }
    }

    // 8. REGRESSION GUARD (P0, 2026-09-19): a worker URL that 404s must make the
    //    cascade fall back — never hang. Before the rpc.ts fail-fast fix the
    //    RPC promise never settled, so this case timed out with no result.
    {
      const before = consoleLines.length;
      const r = await evalCase(page, { ...common, options: opts, workerUrl: 'missing' });
      const newLines = consoleLines.slice(before);
      const sawWorkerWarning = newLines.some((l) => /worker failed to load|worker error/i.test(l));
      if (r.hung) {
        record('worker 404 → no hang', 'FAIL', `compress() never settled (> ${CASE_TIMEOUT_MS}ms)`);
      } else if (r.ok && r.path === 'webcodecs-worker') {
        record(
          'worker 404 → no hang',
          'FAIL',
          `reported ${r.path} even though the worker URL 404s (silent wrong result)`,
        );
      } else if (r.ok) {
        record(
          'worker 404 → no hang',
          'PASS',
          `fell back to ${r.path} in ${r.durationMs}ms${sawWorkerWarning ? ' (warning logged)' : ''}`,
        );
      } else {
        record('worker 404 → no hang', 'FAIL', `threw ${r.code} instead of falling back`);
      }
    }

    // 9. A second compress() after a dead worker must still work (no poisoned state)
    {
      const r = await evalCase(page, { ...common, options: opts });
      if (r.ok && r.compressedSize < r.originalSize) {
        record('recovery after 404', 'PASS', `${r.path}, ${(r.compressedSize / 1024).toFixed(0)}KB`);
      } else {
        record('recovery after 404', 'FAIL', JSON.stringify(r).slice(0, 160));
      }
    }

    // ── v1.3.3: sharpen and HEIC decode moved into the Worker ──────────────
    const probe = async (method, args) =>
      page.evaluate(
        async ({ method, args, timeoutMs }) => {
          const timeout = new Promise((res) => setTimeout(() => res({ hung: true }), timeoutMs));
          return Promise.race([window.__icSmoke[method](args), timeout]);
        },
        { method, args, timeoutMs: CASE_TIMEOUT_MS },
      );

    const sharp = await probe('sharpenProbe', {
      sharpen: 0.9,
      width: 1200,
      height: 800,
      options: { forcePath: 'offscreen-worker', maxWidthOrHeight: 1200 },
      probeMainThread: true,
    });
    if (sharp.hung) {
      record('sharpen runs in the Worker', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (
      sharp.path === 'offscreen-worker' &&
      // Thresholds measured on this fixture (1200x800): the halo is the strong
      // signal (16 → ~30 luma on the dark side of the step); the image-wide mean
      // delta stays small because only edge-adjacent pixels move.
      sharp.bandLumaSharpened > sharp.bandLumaPlain + 5 &&
      sharp.delta > 0.05
    ) {
      record(
        'sharpen runs in the Worker (pixels change, off-thread)',
        'PASS',
        `path=${sharp.path} ${sharp.dims} mean Δ=${sharp.delta.toFixed(2)} · edge halo ${sharp.bandLumaPlain.toFixed(1)} → ${sharp.bandLumaSharpened.toFixed(1)} · max rAF gap ${sharp.probe?.maxGapMs.toFixed(1)}ms`,
      );
    } else {
      record('sharpen runs in the Worker', 'FAIL', JSON.stringify(sharp).slice(0, 220));
    }

    const heicWorker = await probe('heicFixtureProbe', {
      decoderUrl: '/test/fixtures/reference-decoder.mjs',
      heicUrl: '/test/fixtures/sample.heic',
      options: { forcePath: 'offscreen-worker', maxWidthOrHeight: 320 },
      probeMainThread: true,
    });
    const heicQuadrantsOk = (q) =>
      q && q.topLeft?.[0] > 180 && q.topRight?.[1] > 180 && q.bottomLeft?.[2] > 180 && q.bottomRight?.[0] > 180;
    // Two acceptable outcomes, both measured:
    //  (a) the Worker decoded HEIC itself → the page-side decoder never ran;
    //  (b) the Worker could not use the decoder module (engine/module-format
    //      limitation) → the documented v1.3.3 fallback decodes on the main
    //      thread once and the Worker compresses the decoded image, so the final
    //      path and pixels are still the worker path's.
    const heicWorkerDecodedInWorker = heicWorker.decoderSawOnPage === null;
    if (heicWorker.hung) {
      record('real .heic decoded in the Worker', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (
      heicWorker.ok &&
      heicWorker.path === 'offscreen-worker' &&
      heicWorker.width === 320 &&
      heicWorker.height === 240 &&
      heicQuadrantsOk(heicWorker.quadrants)
    ) {
      record(
        heicWorkerDecodedInWorker
          ? 'real .heic decoded in the Worker (page decoder never ran)'
          : 'real .heic on the worker path (main-thread fallback decoded)',
        'PASS',
        `path=${heicWorker.path} ${heicWorker.width}x${heicWorker.height} · worker-decoded=${heicWorkerDecodedInWorker ? 'yes' : 'no (fallback used)'} · max rAF gap ${heicWorker.probe?.maxGapMs.toFixed(1)}ms`,
      );
    } else {
      record(
        'real .heic decoded in the Worker',
        'FAIL',
        `pageDecoderRan=${heicWorker.decoderSawOnPage ? 'yes' : 'no'} quadrants=${JSON.stringify(heicWorker.quadrants)} stages=${(heicWorker.stages ?? []).join(',')} ${JSON.stringify({ ok: heicWorker.ok, path: heicWorker.path, w: heicWorker.width, h: heicWorker.height, code: heicWorker.code, msg: heicWorker.message }).slice(0, 220)}`,
      );
    }

    const heicMain = await probe('heicFixtureProbe', {
      decoderUrl: '/test/fixtures/reference-decoder.mjs',
      heicUrl: '/test/fixtures/sample.heic',
      options: { forcePath: 'canvas-main', maxWidthOrHeight: 320 },
    });
    if (heicMain.hung) {
      record('real .heic on the main-thread path', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (
      heicMain.ok &&
      heicMain.path === 'canvas-main' &&
      heicQuadrantsOk(heicMain.quadrants) &&
      heicMain.decoderSawOnPage?.size === heicMain.fixtureBytes
    ) {
      record(
        'real .heic on the main-thread path (decoder got the exact file)',
        'PASS',
        `path=${heicMain.path} ${heicMain.width}x${heicMain.height} · decoder saw ${heicMain.decoderSawOnPage.size}B (fixture ${heicMain.fixtureBytes}B)`,
      );
    } else {
      record('real .heic on the main-thread path', 'FAIL', JSON.stringify(heicMain).slice(0, 300));
    }
    // ── HEIC with NO decoder at all (the "consumer never installed heic2any" case) ──
    const noDecoder = await probe('heicNoDecoderProbe', {
      heicUrl: '/test/fixtures/sample.heic',
      options: { maxWidthOrHeight: 320 },
    });
    if (noDecoder.hung) {
      record('HEIC with no decoder settles (no hang)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms — this IS the hang case`);
    } else if (noDecoder.ok && noDecoder.path === 'server-fallback' && noDecoder.returnsOriginalBytes) {
      record(
        'HEIC with no decoder: falls back to the original file',
        'PASS',
        `settled in ${noDecoder.durationMs}ms via ${noDecoder.path} · original ${noDecoder.originalSize}B returned untouched · stages: ${noDecoder.stages.join(' → ')}`,
      );
    } else if (noDecoder.ok) {
      record('HEIC with no decoder: falls back to the original file', 'FAIL', `path=${noDecoder.path} identical=${noDecoder.returnsOriginalBytes} ${noDecoder.durationMs}ms`);
    } else {
      record('HEIC with no decoder: falls back to the original file', 'FAIL', `${noDecoder.code}: ${noDecoder.message} (${noDecoder.durationMs}ms)`);
    }

    const noDecoderForced = await probe('heicNoDecoderProbe', {
      heicUrl: '/test/fixtures/sample.heic',
      options: { maxWidthOrHeight: 320, forcePath: 'canvas-main' },
    });
    if (noDecoderForced.hung) {
      record('HEIC with no decoder + forcePath fails loudly', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (!noDecoderForced.ok && noDecoderForced.code === 'HEIC_UNSUPPORTED') {
      record(
        'HEIC with no decoder + forcePath fails loudly',
        'PASS',
        `${noDecoderForced.code} in ${noDecoderForced.durationMs}ms — explicit error instead of a silent fallback`,
      );
    } else {
      record('HEIC with no decoder + forcePath fails loudly', 'FAIL', JSON.stringify(noDecoderForced).slice(0, 200));
    }

    // v1.6.0 — backgroundColor on JPEG + colorSpace reporting
    const v16 = await page.evaluate(
      (timeoutMs) =>
        Promise.race([
          window.__icSmoke.v16Probe(),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      CASE_TIMEOUT_MS,
    );
    if (v16.hung) {
      record('v1.6.0 backgroundColor + colorSpace', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (v16.ok) {
      const rgb = (v16.cornerPixel || []).slice(0, 3).join(',');
      record(
        'v1.6.0 backgroundColor fills JPEG + colorSpace reported',
        'PASS',
        `corner rgb(${rgb}) · display-p3 request reported as ${v16.p3Reported}`,
      );
    } else {
      record('v1.6.0 backgroundColor + colorSpace', 'FAIL', JSON.stringify(v16).slice(0, 200));
    }

    // v1.6.2 — target-size ladder surface reuse (maxSizeMB + sharpen + backgroundColor)
    const surface = await page.evaluate(
      (timeoutMs) =>
        Promise.race([
          window.__icSmoke.surfaceReuseProbe(),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      CASE_TIMEOUT_MS,
    );
    if (surface.hung) {
      record('v1.6.2 ladder surface reuse (maxSizeMB + sharpen + bg)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (surface.ok) {
      record(
        'v1.6.2 ladder surface reuse (maxSizeMB + sharpen + bg)',
        'PASS',
        `path=${surface.path} ${surface.width}x${surface.height} ${(surface.bytes / 1024).toFixed(1)}KB corner rgb(${surface.corner.slice(0, 3).join(',')})`,
      );
    } else {
      record('v1.6.2 ladder surface reuse (maxSizeMB + sharpen + bg)', 'FAIL', JSON.stringify(surface).slice(0, 220));
    }

    // v2.0.1 — initialBase reuse pixel parity (transparent PNG → JPEG, sharpen, bg, mirror, maxSizeMB)
    const parity = await page.evaluate(
      (timeoutMs) =>
        Promise.race([
          window.__icSmoke.ladderParityProbe(),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      CASE_TIMEOUT_MS,
    );
    if (parity.hung) {
      record('v2.0.1 initialBase pixel parity (mirror + sharpen + bg)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (parity.ok) {
      record(
        'v2.0.1 initialBase pixel parity (mirror + sharpen + bg)',
        'PASS',
        `path=${parity.path} ${parity.width}x${parity.height} byte-identical=${parity.sameBytes} ` +
          `corner rgb(${parity.corner.slice(0, 3).join(',')}) left rgb(${parity.left.slice(0, 3).join(',')}) right rgb(${parity.right.slice(0, 3).join(',')})`,
      );
    } else {
      record('v2.0.1 initialBase pixel parity (mirror + sharpen + bg)', 'FAIL', JSON.stringify(parity).slice(0, 260));
    }

    // v2.0.1 — same parity probe on the main-thread canvas-main path
    const parityMain = await page.evaluate(
      (timeoutMs) =>
        Promise.race([
          window.__icSmoke.ladderParityProbe({ forcePath: 'canvas-main' }),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      CASE_TIMEOUT_MS,
    );
    if (parityMain.hung) {
      record('v2.0.1 initialBase pixel parity main (mirror + sharpen + bg)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (parityMain.ok) {
      record(
        'v2.0.1 initialBase pixel parity main (mirror + sharpen + bg)',
        'PASS',
        `path=${parityMain.path} ${parityMain.width}x${parityMain.height} byte-identical=${parityMain.sameBytes} ` +
          `corner rgb(${parityMain.corner.slice(0, 3).join(',')}) left rgb(${parityMain.left.slice(0, 3).join(',')}) right rgb(${parityMain.right.slice(0, 3).join(',')})`,
      );
    } else {
      record('v2.0.1 initialBase pixel parity main (mirror + sharpen + bg)', 'FAIL', JSON.stringify(parityMain).slice(0, 260));
    }

    // v2.1.0 — real WorkerPool custom codec descriptors (encoder + decoder)
    const codecs = await page.evaluate(
      ({ fixtureBase64, timeoutMs }) =>
        Promise.race([
          window.__icSmoke.codecWorkerProbe({ fixtureBase64 }),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      { fixtureBase64, timeoutMs: CASE_TIMEOUT_MS },
    );
    if (codecs.hung) {
      record('v2.1.0 worker codec descriptors (encoder + decoder)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (codecs.ok) {
      record(
        'v2.1.0 worker codec descriptors (encoder + decoder)',
        'PASS',
        `enc path=${codecs.enc.path} bytes=${codecs.enc.bytes} · dec path=${codecs.dec.path} ${codecs.dec.width}x${codecs.dec.height}`,
      );
    } else {
      record('v2.1.0 worker codec descriptors (encoder + decoder)', 'FAIL', JSON.stringify(codecs).slice(0, 260));
    }

    // v2.1.0 — real @gkzlabs/image-codecs adapter in the WorkerPool
    const gkzCodec = await page.evaluate(
      ({ fixtureBase64, timeoutMs }) =>
        Promise.race([
          window.__icSmoke.gkzAdapterWorkerProbe({ fixtureBase64 }),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), timeoutMs)),
        ]),
      { fixtureBase64, timeoutMs: CASE_TIMEOUT_MS },
    );
    if (gkzCodec.hung) {
      record('v2.1.0 gkzlabs adapter in WorkerPool (PNG + JPEG)', 'FAIL', `hung > ${CASE_TIMEOUT_MS}ms`);
    } else if (gkzCodec.ok) {
      record(
        'v2.1.0 gkzlabs adapter in WorkerPool (PNG + JPEG)',
        'PASS',
        `png=${gkzCodec.png.path} ${(gkzCodec.png.bytes / 1024).toFixed(1)}KB · jpeg=${gkzCodec.jpeg.path} ${(gkzCodec.jpeg.bytes / 1024).toFixed(1)}KB`,
      );
    } else {
      record('v2.1.0 gkzlabs adapter in WorkerPool (PNG + JPEG)', 'FAIL', JSON.stringify(gkzCodec).slice(0, 300));
    }
  } finally {
    await browser.close();
    server.close();
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  const skipped = results.filter((r) => r.status === 'SKIP');
  process.stdout.write(
    `\n[smoke] ${results.length - failed.length - skipped.length} passed, ${skipped.length} skipped, ${failed.length} failed\n`,
  );
  if (failed.length > 0) {
    process.stdout.write('\nFailed cases:\n');
    for (const f of failed) process.stdout.write(`  ✗ ${f.name} — ${f.detail}\n`);
    process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(`[smoke] fatal: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
