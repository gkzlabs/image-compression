/**
 * Angular 22 standalone bootstrap for @gkzlabs/image-compression example.
 *
 * ## Vite handles worker bundling automatically
 *
 * The library's source has `new Worker(new URL('./worker.js', import.meta.url))`.
 * Vite detects this pattern and:
 * - **Dev**: serves the worker via a `@fs/` URL (e.g., `/@fs/.../worker.js?worker_file&type=module`)
 * - **Production (npm run build)**: bundles the worker as a separate chunk
 *   (e.g., `dist/assets/worker-<hash>.js`) and the main bundle references it
 *
 * Combined with `optimizeDeps.exclude` in vite.config.ts (the dep optimizer
 * fails on worker.js — it's not a normal module), the library's standard
 * worker URL pattern works out of the box with **zero setup**.
 *
 * ## HEIC support
 *
 * Native HEIC decoding uses the browser ImageDecoder. For browsers without it,
 * register an ImageDecoderCodec (for example from the optional
 * @gkzlabs/image-codecs/image-compression adapter).
 */
import '../../_shared/example.css';
import { bootstrapApplication } from '@angular/platform-browser';
import { AppComponent } from './app/app.component';

bootstrapApplication(AppComponent).catch((err) => console.error(err));