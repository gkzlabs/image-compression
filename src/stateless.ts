/**
 * v1.6.0 — stateless convenience API backed by a lazily created shared
 * `ImageCompression` instance.
 *
 * The shared instance keeps the library's built-in idle worker timeout
 * (30 s, `WORKER_IDLE_TIMEOUT_MS`), so the Worker is terminated automatically
 * when idle; call `disposeSharedCompression()` to release it immediately
 * (tests / HMR / manual cleanup).
 */
import { ImageCompression } from './service';
import type { BatchItemResult, CompressionOptions, CompressionResult } from './types';

let shared: ImageCompression | null = null;

function getShared(): ImageCompression {
  if (!shared) shared = new ImageCompression();
  return shared;
}

/** Compress one file using the shared service instance. */
export async function compressImage(
  file: File | Blob,
  options?: CompressionOptions,
): Promise<CompressionResult> {
  return getShared().compress(file, options);
}

/** Per-file batch results using the shared service instance. */
export async function compressImagesSettled(
  files: readonly (File | Blob)[],
  options?: CompressionOptions,
): Promise<BatchItemResult[]> {
  return getShared().compressAllSettled(files, options);
}

/** Dispose the shared instance (terminates its Worker). Safe to call anytime. */
export function disposeSharedCompression(): void {
  if (shared) {
    shared.dispose();
    shared = null;
  }
}
