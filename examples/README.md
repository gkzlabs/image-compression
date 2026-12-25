# @gkzlabs/image-compression — Examples

Five complete, working examples demonstrating the same library API across different frameworks, all rendered as the same **Minimal Starter Card** (`max-width: 720px`) using one shared stylesheet at `examples/_shared/example.css`. Each example:

- Uses **identical UI logic** (streaming `compress$` with progress + cancel → result row + download)
- Shares the **same look** — status bar (tier / OffscreenCanvas / Worker / WebCodecs / cores), Format + Quality + Max Size controls, dropzone with a zero-asset "Try sample photo" generator
- Has a **framework-specific binding** (state, lifecycle, render) and calls `svc.dispose()` on teardown
- Runs on **Vite** for dev/preview

## The five examples

| Framework | Files | Best for |
|---|---|---|
| **vanilla** | `src/main.ts` | Non-framework sites, drop-in usage |
| **react** | `src/main.tsx` | React 19 apps, hooks-based state |
| **vue** | `src/App.vue` | Vue 3 apps, Composition API |
| **svelte** | `src/App.svelte` | Svelte 5 apps (runes), smallest bundle |
| **angular** | `src/app/*` | Angular 22 standalone + signals |

All examples work in **dev mode** and **production build** without any worker setup. Vite handles worker bundling automatically. The card styles come from the single shared file `examples/_shared/example.css` (each `vite.config.ts` allows `..` / `../..` so the import resolves in dev mode too).

## Run any example

```bash
cd examples/vanilla    # or react, vue, svelte, angular
npm install
npm run dev
```

## Common API across all examples (v2.0.0)

Every example uses the same library calls — streaming `compress$` with a progress bar, cancel via `AbortController`, and cleanup on unmount:

```ts
import { ImageCompression, compress$ } from '@gkzlabs/image-compression';

const svc = new ImageCompression(); // tier-sized Worker Pool (v2.0.0)
const caps = await svc.getCapabilities();

const ac = new AbortController();
for await (const evt of compress$(
  file,
  { format: 'image/webp', quality: 0.85, maxSizeMB: 0.5, signal: ac.signal },
  svc,
)) {
  if ('percent' in evt) showProgress(evt.stage, evt.percent);
  else showResult(evt); // evt.file (not evt.blob), evt.compressedSize, evt.path, …
}

svc.dispose(); // terminate pooled workers
```

`maxWidthOrHeight` is optional (no implicit 2048 default since v2.0.0) — omit it to keep the source dimensions. `result.blob` and `options.stripExif` were removed in v2.0.0; use `result.file`.

The **only differences** between examples are:
- How state is held (`useState`, `ref`, Svelte runes `$state`, Angular `signal`, plain class fields)
- How lifecycle is managed (`useEffect`, `onMounted`/`onUnmounted`, `onMount`/`onDestroy`, `DestroyRef`, `beforeunload`)
- How DOM is rendered (JSX, template, SFC template, signals template, `innerHTML` + listeners)

## Framework-specific patterns

### Vanilla (`examples/vanilla/`)
- Renders the card once, then swaps only the result slot (`#slot`) so inputs and listeners survive
- Revokes the previous `blob:` URL before creating a new one; cleanup on `beforeunload`

### React (`examples/react/`)
- `useRef` for the service (persists across renders, not reactive)
- `useState` for UI, `useEffect` for lifecycle (`svc.dispose()` on unmount, `URL.revokeObjectURL` when `result` changes)

### Vue 3 (`examples/vue/`)
- Module-scope `new ImageCompression()` in `<script setup>`, `onMounted` for caps, `onUnmounted` disposes
- `watch(result, …, onCleanup)` owns the object URL lifecycle

### Svelte 5 (`examples/svelte/`)
- Runes: `$state` for UI, `$derived` for the saved %, `$effect` to create/revoke the preview URL
- Mounted with `mount(App, { target })` (Svelte 5 API, not `new App(...)`)

### Angular 22 (`examples/angular/`)
- Class field `private readonly svc = new ImageCompression()`
- `signal()` for reactive state, `computed()` for the saved %
- `inject(DestroyRef).onDestroy(...)` for cleanup (no `ngOnDestroy` boilerplate)
- Uses **Vite + `@analogjs/vite-plugin-angular`** (see `examples/angular-cli` for the CLI variant)

## See also

- [`docs/EXAMPLES.md`](../docs/EXAMPLES.md) — Detailed framework comparison, common pitfalls, performance tips
- [`docs/BROWSER_COMPAT.md`](../docs/BROWSER_COMPAT.md) — Per-bundler setup notes
- [`README.md`](../README.md) — Library overview and quick start