#!/usr/bin/env node
/**
 * Production build script.
 *
 * Uses esbuild for fast builds with --define to inject the package version
 * into __BUILD_VERSION__ (replacing the Date.now() runtime fallback).
 *
 * Outputs:
 *   - dist/index.js     (ESM main bundle — pure web APIs + in-repo rpc layer)
 *   - dist/worker.js    (standalone Web Worker for the webcodecs-worker /
 *                        offscreen-worker paths, also exposed as
 *                        '@gkzlabs/image-compression/worker'; consumers either
 *                        let their bundler rewrite `new URL('./worker.js',
 *                        import.meta.url)` or set `window.__IC_WORKER_URL`)
 *   - dist/index.cjs    (CJS build for require()/SSR consumers)
 *   - dist/index.d.ts + per-file .d.ts (types via tsc)
 *   - dist/*.js.map     (source maps)
 *
 * There is exactly ONE worker artifact (dist/worker.js). It is NOT inlined
 * into the main bundle — `resolveWorker()` (src/worker-resolution.ts) locates
 * it at runtime via the bundler-friendly `new URL(..., import.meta.url)`
 * pattern, with `__IC_WORKER_URL` as the documented escape hatch.
 */

import { build } from 'esbuild';
import { readFileSync, writeFileSync, readdirSync, rmSync } from 'fs';
import { join } from 'node:path';
import { execSync } from 'child_process';

const pkg = JSON.parse(readFileSync('./package.json', 'utf8'));
const version = pkg.version;
const outdir = './dist';

/** Recursively list files under a directory (declaration imports live in subdirs too). */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else out.push(path);
  }
  return out;
}

console.log(`[build] Building ${pkg.name}@${version}`);

// Clean dist
rmSync(outdir, { recursive: true, force: true });

// Step 1: tsc generates .d.ts files (esbuild doesn't generate them)
console.log('[build] Generating TypeScript declarations...');
execSync('npx tsc -p tsconfig.build.json', { stdio: 'inherit' });

// Step 1b: node16-compatible declarations. tsc emits relative specifiers
// without extensions ('./service'); under `moduleResolution: node16` a .d.ts
// inside `"type": "module"` must reference them as './service.js' or TS/attw
// reports an internal resolution error. Append .js to every relative
// specifier, then write the CJS types entry (`require` condition) that
// re-exports the same API surface. Verified with publint + attw.
let rewrittenDecls = 0;
for (const path of walk(outdir)) {
  if (!path.endsWith('.d.ts')) continue;
  const src = readFileSync(path, 'utf8');
  const out = src.replace(
    /(\bfrom\s+|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"]+?)\2/g,
    (m, lead, q, spec) => (spec.endsWith('.js') ? m : `${lead}${q}${spec}.js${q}`),
  );
  if (out !== src) {
    writeFileSync(path, out);
    rewrittenDecls++;
  }
}
writeFileSync(join(outdir, 'index.d.cts'), "export * from './index.js';\n");
writeFileSync(join(outdir, 'codecs', 'gkzlabs.d.cts'), "export * from './gkzlabs.js';\n");
console.log(`[build] ✓ Declarations normalised (${rewrittenDecls} files) + index.d.cts + codecs/gkzlabs.d.cts`);

// Step 2: Bundle worker.ts into a standalone ESM file (dist/worker.js) —
// the single worker artifact shipped to consumers.
//
// v1.3.3: `heic2any` is EXTERNAL here on purpose. The Worker now decodes HEIC
// itself and its last-resort path is a bare `import('heic2any')`; the package is
// an optional peer, so it must stay a runtime import rather than a hard build
// dependency (consumers without it must still build — Vite/Rollup tolerate the
// unresolved specifier precisely BECAUSE it is declared as an optional peer; see
// docs/BROWSER_COMPAT.md).
console.log('[build] Bundling worker...');
const workerResult = await build({
  entryPoints: ['./src/worker.ts'],
  bundle: true,
  format: 'esm',
  write: false,
  target: ['es2022'],
  platform: 'browser',
  external: ['heic2any'],
  sourcemap: false,
  // v2.1.0: keep worker under the strict 6 KB gzip budget — identifiers are
  // minified; CompressionError sets `.name` explicitly, so stack names stay clear.
  minify: true,
  keepNames: false,
});

// Save standalone worker.js (kept for @gkzlabs/image-compression/worker exports)
const workerSource = workerResult.outputFiles[0].text;
writeFileSync(`${outdir}/worker.js`, workerSource);
console.log(`[build] ✓ Standalone worker: ${outdir}/worker.js (${workerSource.length} bytes)`);

// Step 3: Bundle the main library.
//
// `target: es2022` + `platform: browser` + no externals (the lib is
// zero-dependency; in-repo rpc.ts replaced Comlink in v0.11.0).
console.log(`[build] Bundling main lib + __BUILD_VERSION__ = "${version}"...`);

await build({
  entryPoints: ['./src/index.ts'],
  bundle: true,
  format: 'esm',
  outfile: `${outdir}/index.js`,
  target: ['es2022'],
  platform: 'browser',
  define: {
    __BUILD_VERSION__: JSON.stringify(version),
  },
  // src/heic.ts keeps the bare `import('heic2any')` literal so bundlers can
  // resolve the optional peer into their own lazy chunk (v1.3.3 — see
  // docs/BROWSER_COMPAT.md; removing the peer declaration breaks Vite builds).
  // esbuild must not try to resolve it here: the package is optional.
  external: ['heic2any'],
  sourcemap: true,
  minify: true,
  keepNames: true,
});

// Step 4: ESM — rewrite relative imports to .js extensions (Node ESM requirement)
console.log('[build] Rewriting relative imports to .js extensions...');
for (const path of walk(outdir)) {
  if (!path.endsWith('.js') || path.endsWith('.js.map')) continue;
  let src = readFileSync(path, 'utf8');
  src = src.replace(/from\s+(['"])(\.\/[^'"]+)\1/g, (_m, q, p) => {
    return `from ${q}${p}.js${q}`;
  });
  writeFileSync(path, src);
}

// Step 4b: CJS build — dist/index.cjs for `require()` consumers (Node, SSR
// frameworks like Next.js/Nuxt that compile to CJS, server-fallback usage).
// Same entry + defines as the ESM build, but format: 'cjs'.
console.log('[build] Bundling CJS...');
await build({
  entryPoints: ['./src/index.ts'],
  bundle: true,
  format: 'cjs',
  outfile: `${outdir}/index.cjs`,
  target: ['es2022'],
  platform: 'browser',
  define: {
    __BUILD_VERSION__: JSON.stringify(version),
  },
  // Same reason as the ESM build: heic2any is an optional peer, resolved by the
  // consumer's bundler (or absent), never by our build.
  external: ['heic2any'],
  sourcemap: true,
  minify: true,
  keepNames: true,
});
const cjsFile = `${outdir}/index.cjs`;
let cjsSrc = readFileSync(cjsFile, 'utf8');
// CJS keeps relative requires as-is (no extension rewrite needed by Node).
writeFileSync(cjsFile, cjsSrc);
console.log(`[build] ✓ CJS bundle: ${cjsFile}`);

// Step 4c: first-party adapter subpath (`@gkzlabs/image-compression/codecs/gkzlabs`).
// The optional peer `@gkzlabs/image-codecs` stays external so its per-format
// WASM modules are only loaded by consumers that opt into this subpath.
console.log('[build] Bundling codecs/gkzlabs subpath...');
const gkzExternals = ['@gkzlabs/image-codecs', '@gkzlabs/image-codecs/*'];
await build({
  entryPoints: ['./src/codecs/gkzlabs.ts'],
  bundle: true,
  format: 'esm',
  outfile: `${outdir}/codecs/gkzlabs.js`,
  target: ['es2022'],
  platform: 'browser',
  external: gkzExternals,
  sourcemap: true,
  minify: true,
  keepNames: true,
});
await build({
  entryPoints: ['./src/codecs/gkzlabs.ts'],
  bundle: true,
  format: 'cjs',
  outfile: `${outdir}/codecs/gkzlabs.cjs`,
  target: ['es2022'],
  platform: 'browser',
  external: gkzExternals,
  sourcemap: true,
  minify: true,
  keepNames: true,
});
console.log('[build] ✓ subpath: dist/codecs/gkzlabs.js + gkzlabs.cjs');

// Step 5: remove test-only artifacts from dist (src/__stubs__ is used by
// vitest via alias, never shipped to consumers)
console.log('[build] Removing test-only __stubs__ from dist...');
rmSync(join(outdir, '__stubs__'), { recursive: true, force: true });

console.log(`[build] ✓ Done: ${outdir}/`);
console.log(`[build]   dist/index.js    — main library bundle (ESM)`);
console.log(`[build]   dist/index.cjs   — main library bundle (CJS)`);
console.log(`[build]   dist/worker.js   — standalone Web Worker (use: import '@gkzlabs/image-compression/worker')`);
console.log(`[build]   Consumers can use the standard new URL pattern or set __IC_WORKER_URL escape hatch.`);
console.log(`[build]   See docs/BROWSER_COMPAT.md for per-bundler setup notes.`);