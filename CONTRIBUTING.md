# Contributing to @gkzlabs/image-compression

Thank you for your interest in contributing! This document explains how to set up the project, run tests, and submit changes.

## 🛠️ Development Setup

### Prerequisites

- Node.js 20+ (LTS recommended)
- npm 9+
- Git

### Getting started

```bash
# 1. Clone the repo (GitHub is canonical — the GitLab copy is a frozen archive)
git clone git@github.com:gkzlabs/image-compression.git
cd image-compression

# 2. Install dependencies
npm install

# 3. Run tests
npm test

# 4. Build
npm run build
```

### Remotes

`origin` is GitHub (`gkzlabs/image-compression`) and is the single source of
truth: releases (tags), CI, issues and the npm artifact all originate there.

A `gitlab` remote may exist locally for reading old history, but the GitLab copy
receives no new commits — do not push there.

## 📋 Project Structure

```
@gkzlabs/image-compression/
├── src/
│   ├── index.ts             # Public API (only export from here)
│   ├── service.ts           # ImageCompression class + 4-path cascade
│   ├── stream.ts            # AsyncIterable wrappers
│   ├── target-size.ts       # binary-search quality + dimension ladder
│   ├── picture.ts           # toPictureSet()
│   ├── stateless.ts         # compressImage / compressImagesSettled
│   ├── image-header.ts      # dimension + animation header parsing
│   ├── types.ts             # all types + CompressionError
│   ├── capabilities.ts      # detectCapabilities()
│   ├── exif.ts              # readExifOrientation()
│   ├── worker.ts            # Worker source
│   ├── worker-helpers.ts    # EXIF rotation + resize + transforms
│   ├── worker-resolution.ts # resolveWorker() strategies
│   ├── rpc.ts               # worker RPC protocol
│   ├── canvas-utils.ts      # canvas / OffscreenCanvas helpers
│   ├── heic.ts              # HEIC decode layers
│   ├── disposable.ts        # Symbol.dispose glue
│   └── *.spec.ts            # unit suites (next to source)
├── test/                    # real-browser verification (Puppeteer / Playwright)
├── examples/                # react, vue, svelte, angular, vanilla, angular-cli
├── bench/                   # runner + fixtures + results
├── docs/                    # guides + generated TypeDoc (docs/api)
├── dist/                    # built output (ESM, CJS, worker, .d.ts)
└── package.json
```

## 📄 README notes (maintainers)

- The Socket badge on the README uses `badge.socket.dev/npm/package/@gkzlabs/image-compression/latest`.
  The older `socket.dev/api/badge/npm/package/...` endpoint answers non-interactive requests with a
  Cloudflare challenge, which is why it rendered broken. `/latest` tracks the newest release; pin a
  version (`.../1.6.1`) to freeze it. Verified through GitHub's camo proxy: HTTP 200, image/svg+xml.
  Fallback if this host ever breaks again: swap the image for the shields.io endpoint badge reading
  `.github/socket-score.json`, which `.github/workflows/socket-score.yml` keeps current from
  Socket's API.
- Keep test counts and coverage percentages out of the README — they drift every release and live
  in this file instead.

## 📝 Coding Standards

### TypeScript

- **Strict mode** is enabled. Avoid `any` in the public API. Internal use is OK with a comment explaining why.
- All exports must be explicitly typed. No implicit `any`.
- Use `readonly` for fields that shouldn't be mutated.
- Use `unknown` instead of `any` for error catches.

### File Organization

- **One thing per file.** Don't combine unrelated exports.
- **Barrel exports** go in `index.ts`. Other files export their specific symbols.
- **Tests live next to source**: `foo.ts` → `foo.spec.ts` or `foo.test.ts`

### Naming Conventions

| Type | Convention | Example |
|---|---|---|
| Classes | PascalCase | `ImageCompression` |
| Functions | camelCase | `compress$` |
| Constants | UPPER_SNAKE | `KNOWN_PATHS` |
| Files | kebab-case | `worker-helpers.ts` |
| Types | PascalCase | `CompressionResult` |
| Async iterables | suffix with `$` | `compress$`, `compressAll$` |

### Commit Messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <description>

[optional body]

[optional footer]
```

Types: `feat`, `fix`, `chore`, `docs`, `test`, `refactor`, `perf`, `style`

Examples:
- `feat: add WebP pass-through for small files`
- `fix(worker): prevent DataCloneError on onProgress callback`
- `docs: update README with browser support matrix`

## 🧪 Tests

### Writing tests

- Use Vitest. Place test files as `*.spec.ts` or `*.test.ts` next to the source.
- Use the existing polyfills in `vitest.setup.ts` (OffscreenCanvas, createImageBitmap).
- For browser-specific tests (real Canvas2D, real Web APIs), mark with `it.skip` and a comment explaining why.

### Running tests

```bash
npm test               # 446 passed, 5 skipped, 47 files
npm run test:watch     # watch mode
npm run test:coverage  # v8 coverage + thresholds (lines ≥80, stmts ≥78, branches ≥72, funcs ≥85)
npm run test:browser   # real Chromium: every cascade path, __IC_WORKER_URL, worker-404 fallback
npm run test:worker    # real Chromium: worker-thread evidence, pixel checks, mid-flight dispose
npm run test:matrix    # Chromium, Firefox, WebKit
npm run lint           # tsc --noEmit (tsconfig.json; spec files excluded)
npm run typecheck:test # spec files (tsconfig.test.json)
npm run build          # ESM + CJS bundle + worker
npm run size           # size-limit budgets: 20 KB main / 6 KB worker (14.71 kB / 5.25 kB brotlied at v1.6.1)
npm run check:package  # publint + arethetypeswrong on the packed tarball (exports/types resolution)
```

Last recorded coverage (v1.6.1): statements 83.92% · branches 78.65% · functions 90.95% · lines 86.60%.

Skipped tests (5) need a real browser or hardware: 3 assume Chrome 149+; 2 tier-downgrade tests
need real `deviceMemory` / `hardwareConcurrency` mocks (happy-dom reports neither, so
`detectCapabilities()` returns `low`). Real `Worker` / `OffscreenCanvas` / WebCodecs paths are
exercised by `npm run bench` and the browser suites rather than `npm test`.

### Coverage requirements

- New features must have tests.
- Bug fixes should add a regression test.
- Aim for 80%+ coverage on new code.

## 🔀 Submitting Changes

### Branch naming

```
feat/<short-description>     # new feature
fix/<short-description>      # bug fix
chore/<short-description>    # maintenance
docs/<short-description>     # documentation only
```

Examples: `feat/avif-support`, `fix/canvas-memory-leak`, `docs/usage-examples`

### Pull Request / Merge Request process

1. **Create a feature branch** from `main`.
2. **Make your changes** with appropriate tests.
3. **Run `npm test`** locally — all tests must pass.
4. **Run `npm run lint`** — tsc must be clean.
5. **Run `npm run build`** — must succeed.
6. **Push** to the same feature branch.
7. **Open a Merge Request** to `main`.
8. **Wait for CI** to pass.
9. **Request review** from a maintainer.
10. **Squash and merge** when approved.

### MR checklist

- [ ] Tests pass locally (`npm test`)
- [ ] tsc is clean (`npm run lint`)
- [ ] Build succeeds (`npm run build`)
- [ ] CHANGELOG.md updated (for user-facing changes)
- [ ] README.md updated (if API changed)
- [ ] Commit messages follow Conventional Commits
- [ ] Branch is up-to-date with `main`

## 🐛 Reporting Bugs

Use the [issue tracker](https://github.com/gkzlabs/image-compression/issues). Include:

- **Description** — what happened vs. what you expected
- **Reproduction** — minimal code snippet
- **Environment** — browser, OS, library version
- **Screenshots/logs** — if applicable

## 💡 Feature Requests

Open an issue with the `enhancement` label. Explain:

- **Use case** — what problem does it solve?
- **Proposed API** — code snippet showing the desired usage
- **Alternatives** — what other approaches did you consider?

## 📞 Questions?

Open a discussion in the [issue tracker](https://github.com/gkzlabs/image-compression/issues) with the `question` label.

## 📄 License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
