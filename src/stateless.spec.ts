/**
 * v1.6.0 — stateless helpers (module-level shared ImageCompression instance).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageCompression } from './service';
import {
  compressImage,
  compressImagesSettled,
  disposeSharedCompression,
} from './stateless';
import type { BatchItemResult, CompressionResult } from './types';

function makeResult(): CompressionResult {
  const blob = new Blob(['x'], { type: 'image/jpeg' });
  const file = new File([blob], 'a.jpg', { type: 'image/jpeg' });
  return {
    blob,
    file,
    name: 'a.jpg',
    originalSize: 1,
    compressedSize: 1,
    width: 1,
    height: 1,
    path: 'canvas-main',
    durationMs: 1,
    tier: 'low',
    mimeType: 'image/jpeg',
  };
}

afterEach(() => {
  disposeSharedCompression();
  vi.restoreAllMocks();
});

describe('stateless helpers', () => {
  it('compressImage delegates to a shared ImageCompression.compress()', async () => {
    const spy = vi
      .spyOn(ImageCompression.prototype, 'compress')
      .mockResolvedValue(makeResult());
    const file = new File(['x'], 'x.jpg', { type: 'image/jpeg' });
    const out = await compressImage(file, { quality: 0.7 });
    expect(out.path).toBe('canvas-main');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(file);
    expect(spy.mock.calls[0][1]).toEqual({ quality: 0.7 });
  });

  it('compressImagesSettled delegates to compressAllSettled()', async () => {
    const items: BatchItemResult[] = [
      { ok: true, index: 0, input: new Blob(['x']), result: makeResult(), degraded: false },
    ];
    const spy = vi
      .spyOn(ImageCompression.prototype, 'compressAllSettled')
      .mockResolvedValue(items);
    const out = await compressImagesSettled([new Blob(['x'])], { maxConcurrency: 1 });
    expect(out).toBe(items);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reuses one shared instance across calls and disposeSharedCompression resets it', async () => {
    const compressSpy = vi
      .spyOn(ImageCompression.prototype, 'compress')
      .mockResolvedValue(makeResult());
    const disposeSpy = vi
      .spyOn(ImageCompression.prototype, 'dispose')
      .mockImplementation(() => {});
    await compressImage(new Blob(['a']));
    await compressImage(new Blob(['b']));
    expect(compressSpy.mock.calls[0][0]).not.toBe(compressSpy.mock.calls[1][0]);
    expect(disposeSpy).not.toHaveBeenCalled();
    disposeSharedCompression();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    // safe when nothing is shared / called twice
    disposeSharedCompression();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});
