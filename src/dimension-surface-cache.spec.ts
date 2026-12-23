/**
 * v1.6.2 — DimensionSurfaceCache + target-size ladder surface reuse.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DimensionSurfaceCache,
  fillBackgroundBehind,
  type SurfaceEncodeOptions,
} from './canvas-utils';
import { encodeWithTargetSize } from './worker-helpers';
import { ImageCompression } from './service';
import type { CompressionResult } from './types';

interface FakeCanvas {
  width: number;
  height: number;
  id: number;
}

function makeCache() {
  let nextId = 0;
  const canvases: FakeCanvas[] = [];
  const prepare = vi.fn((width: number, height: number, _opts: SurfaceEncodeOptions) => {
    const canvas: FakeCanvas = { width, height, id: ++nextId };
    canvases.push(canvas);
    return canvas;
  });
  const encode = vi.fn(
    async (_canvas: FakeCanvas, _mimeType: string, _quality: number): Promise<Blob | null> =>
      new Blob(['x'], { type: 'image/jpeg' }),
  );
  const cache = new DimensionSurfaceCache<OffscreenCanvas>(
    prepare as never,
    encode as never,
  );
  return { cache, prepare, encode, canvases };
}

const opts: SurfaceEncodeOptions = {
  mimeType: 'image/jpeg',
  colorSpace: 'srgb',
  backgroundColor: '#ffffff',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DimensionSurfaceCache', () => {
  it('prepares once per dimension and re-encodes the same canvas for every quality probe', async () => {
    const { cache, prepare, encode, canvases } = makeCache();
    await cache.encodeAt(100, 80, 0.85, opts);
    await cache.encodeAt(100, 80, 0.5, opts);
    await cache.encodeAt(100, 80, 0.25, opts);

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(3);
    expect(encode.mock.calls.map((c) => c[2])).toEqual([0.85, 0.5, 0.25]);
    expect(encode.mock.calls.every((c) => c[1] === 'image/jpeg')).toBe(true);
    expect(new Set(encode.mock.calls.map((c) => c[0])).size).toBe(1);
    expect(canvases).toHaveLength(1);
    expect(canvases[0].width).toBe(100);

    cache.dispose();
    expect(canvases[0].width).toBe(0);
    expect(canvases[0].height).toBe(0);
  });

  it('releases the previous canvas when the dimension changes', async () => {
    const { cache, prepare, canvases } = makeCache();
    await cache.encodeAt(100, 80, 0.85, opts);
    await cache.encodeAt(100, 80, 0.5, opts);
    await cache.encodeAt(60, 40, 0.85, opts);

    expect(prepare).toHaveBeenCalledTimes(2);
    expect(canvases[0].width).toBe(0);
    expect(canvases[0].height).toBe(0);
    expect(canvases[1].width).toBe(60);
    expect(canvases[1].height).toBe(40);

    // moving back to the old dims prepares a new surface (old backing store released)
    await cache.encodeAt(100, 80, 0.85, opts);
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(canvases[1].width).toBe(0);
    cache.dispose();
  });

  it('dispose() is idempotent and the cache can prepare again afterwards', async () => {
    const { cache, prepare, canvases } = makeCache();
    await cache.encodeAt(50, 50, 0.7, opts);
    cache.dispose();
    cache.dispose();
    expect(canvases[0].width).toBe(0);

    await cache.encodeAt(50, 50, 0.6, opts);
    expect(prepare).toHaveBeenCalledTimes(2);
    cache.dispose();
  });

  it('returns null instead of throwing when prepare or encode fails, retrying prepare next call', async () => {
    const prepare = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('no ctx');
      })
      .mockImplementation((w: number, h: number) => ({ width: w, height: h, id: 1 }));
    const encode = vi.fn(async () => {
      throw new Error('encode failed');
    });
    const cache = new DimensionSurfaceCache<OffscreenCanvas>(prepare as never, encode as never);

    await expect(cache.encodeAt(10, 10, 0.8, opts)).resolves.toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
    await expect(cache.encodeAt(10, 10, 0.8, opts)).resolves.toBeNull();
    expect(prepare).toHaveBeenCalledTimes(2); // prepare failure was not cached
    expect(encode).toHaveBeenCalledTimes(1); // the second prepare succeeded, encode failed
    cache.dispose();
  });
});

describe('fillBackgroundBehind', () => {
  function fakeCtx() {
    const calls: string[] = [];
    const ctx = {
      save: vi.fn(() => calls.push('save')),
      restore: vi.fn(() => calls.push('restore')),
      setTransform: vi.fn((...args: number[]) => calls.push('setTransform:' + args.join(','))),
      fillRect: vi.fn((...args: number[]) => calls.push('fillRect:' + args.join(','))),
      fillStyle: '',
      globalCompositeOperation: 'source-over',
    };
    return { ctx, calls };
  }

  it('fills behind with destination-over for opaque formats only', () => {
    const { ctx, calls } = fakeCtx();
    fillBackgroundBehind(ctx as never, 10, 20, 'image/jpeg', '#ff0000');
    expect(calls).toEqual(['save', 'setTransform:1,0,0,1,0,0', 'fillRect:0,0,10,20', 'restore']);
    expect(ctx.globalCompositeOperation).toBe('destination-over');
    expect(ctx.fillStyle).toBe('#ff0000');
  });

  it('is a no-op for alpha formats or missing backgroundColor', () => {
    const a = fakeCtx();
    fillBackgroundBehind(a.ctx as never, 10, 20, 'image/png', '#ff0000');
    expect(a.calls).toEqual([]);
    const b = fakeCtx();
    fillBackgroundBehind(b.ctx as never, 10, 20, 'image/jpeg', undefined);
    expect(b.calls).toEqual([]);
  });
});

// ── Integration: real ladder reuses surface per dimension ──────────────────

function makeNoiseBitmap(w = 128, h = 128): ImageBitmap {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      ctx.fillStyle = `rgb(${(x * 7 + y * 13) % 256},${(x * 17 + y * 3) % 256},${(x * 5 + y * 29) % 256})`;
      ctx.fillRect(x, y, 4, 4);
    }
  }
  return canvas.transferToImageBitmap();
}

function assertReleasedPerDim(
  calls: Array<{ canvas: OffscreenCanvas | HTMLCanvasElement; w: number; h: number }>,
) {
  expect(calls.length).toBeGreaterThanOrEqual(2);
  const byDim = new Map<string, Set<unknown>>();
  const countByDim = new Map<string, number>();
  for (const c of calls) {
    const k = `${c.w}x${c.h}`;
    if (!byDim.has(k)) {
      byDim.set(k, new Set());
      countByDim.set(k, 0);
    }
    byDim.get(k)!.add(c.canvas);
    countByDim.set(k, countByDim.get(k)! + 1);
  }
  for (const [dim, canvases] of byDim) {
    expect(canvases.size, `one surface per dimension ${dim}`).toBe(1);
  }
  expect(Math.max(...countByDim.values())).toBeGreaterThanOrEqual(2);
  // every surface was released (width/height reset to 0) by the time we return
  for (const c of calls) {
    expect(c.canvas.width).toBe(0);
    expect(c.canvas.height).toBe(0);
  }
}

describe('target-size ladder surface reuse (v1.6.2)', () => {
  it('Worker ladder: one OffscreenCanvas per dimension, sequential probes, all released', async () => {
    const bitmap = makeNoiseBitmap();
    const calls: Array<{ canvas: OffscreenCanvas; w: number; h: number; type?: string; quality?: number }> = [];
    const orig = OffscreenCanvas.prototype.convertToBlob;
    vi.spyOn(OffscreenCanvas.prototype, 'convertToBlob').mockImplementation(function (
      this: OffscreenCanvas,
      options?: { type?: string; quality?: number },
    ) {
      calls.push({ canvas: this, w: this.width, h: this.height, type: options?.type, quality: options?.quality });
      return orig.call(this, options as never);
    });

    const out = await encodeWithTargetSize(
      bitmap,
      'image/jpeg',
      0.85,
      0.001, // 1KB — tight: both q=0.85 and q=0.2 probes run per dimension
      128,
      128,
      { sharpen: 0.5, backgroundColor: '#ffffff', colorSpace: 'srgb' },
    );
    expect(out).not.toBeNull();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.type === 'image/jpeg')).toBe(true);
    assertReleasedPerDim(calls);
  });

  it('main-thread reachTargetSize: one HTMLCanvasElement per dimension, all released', async () => {
    const bitmap = makeNoiseBitmap();
    const srcCanvas = new OffscreenCanvas(128, 128);
    const srcCtx = srcCanvas.getContext('2d')!;
    srcCtx.drawImage(bitmap as never, 0, 0);
    const blob = await srcCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const result: CompressionResult = {
      blob,
      file: new File([blob], 'noise.jpg', { type: 'image/jpeg' }),
      name: 'noise.jpg',
      originalSize: blob.size,
      compressedSize: blob.size,
      width: 128,
      height: 128,
      path: 'canvas-main',
      durationMs: 1,
      tier: 'high',
      mimeType: 'image/jpeg',
      colorSpace: 'srgb',
    };

    const calls: Array<{ canvas: HTMLCanvasElement; w: number; h: number; type?: string; quality?: number }> = [];
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
      type?: string,
      quality?: number,
    ) {
      calls.push({ canvas: this, w: this.width, h: this.height, type, quality });
      return origToBlob.call(this, callback, type, quality);
    });

    const sized = await ImageCompression.reachTargetSize(result, {
      maxSizeMB: 0.001,
      quality: 0.85,
      backgroundColor: '#ffffff',
    });
    expect(sized).toBeDefined();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.type === 'image/jpeg')).toBe(true);
    assertReleasedPerDim(calls);
  });
});
