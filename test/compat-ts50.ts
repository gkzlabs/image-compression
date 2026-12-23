/**
 * v1.6.0 — `.d.ts` compatibility harness (TypeScript 5.0).
 *
 * Compiles against the built declarations only (no DOM lib additions beyond
 * ES2020 + DOM): on TS < 5.2 `MaybeDisposable` must resolve to `{}` and every
 * new type/field must still parse with `skipLibCheck: false`.
 */
import {
  ImageCompression,
  toPictureSet,
  isAnimatedImage,
  isAnimatedImageBytes,
  compressImage,
  compressImagesSettled,
  disposeSharedCompression,
  readImageDimensions,
} from '../dist/index.js';
import type {
  BatchItemResult,
  AnimatedHandling,
  ColorSpace,
  CompressionOptions,
  CompressionResult,
} from '../dist/index.js';

async function check(file: File): Promise<CompressionResult> {
  const opts: CompressionOptions = {
    colorSpace: 'display-p3',
    backgroundColor: '#ffffff',
    animatedHandling: 'passthrough',
    onProgress: (_p, index) => void index,
  };
  const svc = new ImageCompression();
  const result: CompressionResult = await svc.compress(file, opts);
  const settled: BatchItemResult[] = await svc.compressAllSettled([file], opts);
  const hand: AnimatedHandling = 'error';
  const cs: ColorSpace = result.colorSpace ?? 'srgb';
  const animated: boolean = await isAnimatedImage(file);
  const bytes: boolean | null = isAnimatedImageBytes(new Uint8Array());
  const set = await toPictureSet(file, opts);
  const revoked: boolean = set.revoked;
  set.revoke();
  const dims = readImageDimensions(new Uint8Array());
  void settled;
  void hand;
  void cs;
  void animated;
  void bytes;
  void revoked;
  void dims;
  void compressImage;
  void compressImagesSettled;
  disposeSharedCompression();
  svc.dispose();
  return result;
}

void check;
