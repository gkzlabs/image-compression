/**
 * v1.6.0 — feature tests: compressAllSettled, Symbol.dispose, animatedHandling,
 * colorSpace / backgroundColor wiring, PictureSet.revoked, stateless helpers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadImage } from '@napi-rs/canvas';
import { ImageCompression } from './service';
import { DISPOSE_SYMBOL } from './disposable';
import { CompressionError } from './types';
import type { CompressionOptions, CompressionResult } from './types';
import { toPictureSet } from './picture';

function fakeResult(overrides: Partial<CompressionResult> = {}): CompressionResult {
  const blob = new Blob(['x'], { type: 'image/jpeg' });
  const file = new File([blob], 'a.jpg', { type: 'image/jpeg' });
  return {
    blob,
    file,
    name: 'a.jpg',
    originalSize: 1,
    compressedSize: 1,
    width: 10,
    height: 10,
    path: 'canvas-main',
    durationMs: 1,
    tier: 'high',
    mimeType: 'image/jpeg',
    ...overrides,
  };
}

async function makePng(w = 16, h = 16, transparent = false): Promise<File> {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  if (!transparent) {
    ctx.fillStyle = '#3366cc';
    ctx.fillRect(0, 0, w, h);
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new File([blob], 'pic.png', { type: 'image/png' });
}

async function pixelOf(blob: Blob, x = 0, y = 0): Promise<number[]> {
  const buf = Buffer.from(await blob.arrayBuffer());
  const img = await loadImage(buf);
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no ctx');
  ctx.drawImage(img as unknown as never, 0, 0);
  return Array.from(ctx.getImageData(x, y, 1, 1).data);
}

// Minimal animated GIF fixture (2 frames, 1×1)
function animatedGif(): File {
  const bytes = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4c, 0x01, 0x00,
    0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4c, 0x01, 0x00,
    0x3b,
  ];
  return new File([new Uint8Array(bytes)], 'anim.gif', { type: 'image/gif' });
}

function staticGif(): File {
  const bytes = [
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x4c, 0x01, 0x00,
    0x3b,
  ];
  return new File([new Uint8Array(bytes)], 'static.gif', { type: 'image/gif' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('compressAllSettled()', () => {
  it('preserves order and captures per-file errors without rejecting the batch', async () => {
    const svc = new ImageCompression();
    const okFile = new File(['ok'], 'ok.jpg', { type: 'image/jpeg' });
    const badFile = new File(['bad'], 'bad.jpg', { type: 'image/jpeg' });
    const abortFile = new File(['abort'], 'abort.jpg', { type: 'image/jpeg' });

    vi.spyOn(svc, 'compress').mockImplementation(async (f) => {
      if (f === badFile) throw new CompressionError('FILE_TOO_LARGE', 'too big');
      if (f === abortFile) throw new DOMException('Aborted', 'AbortError');
      return fakeResult({ file: f as File, blob: f as Blob });
    });

    const settled = await svc.compressAllSettled([okFile, badFile, abortFile], {
      maxConcurrency: 2,
    });

    expect(settled).toHaveLength(3);
    expect(settled[0]).toMatchObject({ ok: true, index: 0, input: okFile, degraded: false });
    expect(settled[1]).toMatchObject({ ok: false, index: 1, input: badFile });
    if (!settled[1].ok) expect(settled[1].error.code).toBe('FILE_TOO_LARGE');
    expect(settled[2]).toMatchObject({ ok: false, index: 2, input: abortFile });
    if (!settled[2].ok) expect(settled[2].error.code).toBe('ABORTED');
    svc.dispose();
  });

  it('maps non-CompressionError rejections to UNKNOWN with cause', async () => {
    const svc = new ImageCompression();
    const f = new File(['x'], 'x.jpg', { type: 'image/jpeg' });
    vi.spyOn(svc, 'compress').mockRejectedValue(new Error('kaboom'));
    const [entry] = await svc.compressAllSettled([f]);
    expect(entry.ok).toBe(false);
    if (!entry.ok) {
      expect(entry.error.code).toBe('UNKNOWN');
      expect(entry.error.message).toBe('kaboom');
      expect(entry.error.cause).toBeInstanceOf(Error);
    }
  });

  it('reports degraded: true when the result came from server-fallback', async () => {
    const svc = new ImageCompression();
    const f = new File(['x'], 'x.jpg', { type: 'image/jpeg' });
    vi.spyOn(svc, 'compress').mockResolvedValue(fakeResult({ path: 'server-fallback' }));
    const [entry] = await svc.compressAllSettled([f]);
    expect(entry).toMatchObject({ ok: true, degraded: true });
  });

  it('forwards onProgress(progress, index) per file', async () => {
    const svc = new ImageCompression();
    const files = [0, 1, 2].map((i) => new File(['x'], `f${i}.jpg`, { type: 'image/jpeg' }));
    const seen: Array<[number, number | undefined]> = [];
    vi.spyOn(svc, 'compress').mockImplementation(async (f, options) => {
      const idx = files.indexOf(f as File);
      options?.onProgress?.({ stage: 'decoding', percent: 20 }, idx);
      return fakeResult();
    });
    await svc.compressAllSettled(files, {
      onProgress: (p, index) => seen.push([p.percent, index]),
    });
    expect(seen).toEqual([
      [20, 0],
      [20, 1],
      [20, 2],
    ]);
  });

  it.each([
    [0, 3],
    [-1, 3],
    [0.5, 3],
    [Number.NaN, 3],
  ])('handles maxConcurrency=%s and processes every file (no holes)', async (conc, n) => {
    const svc = new ImageCompression();
    const files = Array.from({ length: n }, (_, i) => new File(['x'], `f${i}.jpg`, { type: 'image/jpeg' }));
    const calls: number[] = [];
    vi.spyOn(svc, 'compress').mockImplementation(async (f) => {
      calls.push(files.indexOf(f as File));
      return fakeResult();
    });
    const out = await svc.compressAllSettled(files, { maxConcurrency: conc });
    expect(out).toHaveLength(n);
    for (let i = 0; i < n; i++) {
      expect(out[i]).toBeDefined();
      expect(out[i].ok).toBe(true);
    }
    expect(calls.sort()).toEqual([0, 1, 2]);
  });

  it('resolves an empty batch to []', async () => {
    const svc = new ImageCompression();
    await expect(svc.compressAllSettled([])).resolves.toEqual([]);
    svc.dispose();
  });
});

describe('Symbol.dispose on ImageCompression', () => {
  it('calls dispose() through DISPOSE_SYMBOL', () => {
    const svc = new ImageCompression();
    const spy = vi.spyOn(svc, 'dispose').mockImplementation(() => {});
    (svc as unknown as Record<symbol, () => void>)[DISPOSE_SYMBOL]();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('works with using syntax', () => {
    const spy = vi.spyOn(ImageCompression.prototype, 'dispose').mockImplementation(() => {});
    {
      using svc = new ImageCompression();
      expect(spy).not.toHaveBeenCalled();
      void svc;
    }
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('animatedHandling', () => {
  it('default (first-frame) never touches the file for detection (zero overhead)', async () => {
    const svc = new ImageCompression();
    const file = await makePng();
    const sliceSpy = vi.spyOn(file, 'slice');
    const bufSpy = vi.spyOn(file, 'arrayBuffer');
    const out = await svc.compress(file, { forceServer: true });
    expect(out.path).toBe('server-fallback');
    expect(sliceSpy).not.toHaveBeenCalled();
    expect(bufSpy).not.toHaveBeenCalled();
    svc.dispose();
  });

  it('error mode throws ANIMATED_IMAGE for animated GIF only', async () => {
    const svc = new ImageCompression();
    await expect(svc.compress(animatedGif(), { animatedHandling: 'error' })).rejects.toMatchObject({
      name: 'CompressionError',
      code: 'ANIMATED_IMAGE',
    });
    // static GIF falls through to the pipeline, no throw
    const res = await svc.compress(staticGif(), { animatedHandling: 'error', forceServer: true });
    expect(res.path).toBe('server-fallback');
    svc.dispose();
  });

  it('passthrough mode returns the original bytes with dims and path passthrough', async () => {
    const svc = new ImageCompression();
    const gif = animatedGif();
    const out = await svc.compress(gif, { animatedHandling: 'passthrough' });
    expect(out.path).toBe('passthrough');
    expect(out.file.type).toBe('image/gif');
    expect(out.compressedSize).toBe(gif.size);
    expect(out.width).toBe(1);
    expect(out.height).toBe(1);
    expect(out.colorSpace).toBeUndefined();
    svc.dispose();
  });

  it('passthrough mode leaves static images to the normal pipeline', async () => {
    const svc = new ImageCompression();
    const out = await svc.compress(staticGif(), { animatedHandling: 'passthrough', forceServer: true });
    expect(out.path).toBe('server-fallback');
    svc.dispose();
  });

  it('toPictureSet rejects animatedHandling: passthrough with INVALID_OPTIONS', async () => {
    const svc = new ImageCompression();
    await expect(
      toPictureSet(await makePng(), { animatedHandling: 'passthrough' }, svc),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    svc.dispose();
  });
});

describe('colorSpace / backgroundColor wiring', () => {
  it('falls back to srgb and reports colorSpace on the result (main path)', async () => {
    const svc = new ImageCompression();
    const res = await svc.compress(await makePng(), {
      forcePath: 'canvas-main',
      colorSpace: 'display-p3',
      maxWidthOrHeight: 16,
    });
    expect(res.colorSpace).toBe('srgb');
    svc.dispose();
  });

  it('fills backgroundColor when encoding JPEG with the main path', async () => {
    const svc = new ImageCompression();
    const res = await svc.compress(await makePng(8, 8, true), {
      forcePath: 'canvas-main',
      format: 'image/jpeg',
      backgroundColor: '#ff0000',
      quality: 0.95,
    });
    expect(res.mimeType).toBe('image/jpeg');
    const px = await pixelOf(res.blob);
    expect(px[0]).toBeGreaterThan(200);
    expect(px[1]).toBeLessThan(60);
    expect(px[2]).toBeLessThan(60);
    svc.dispose();
  });

  it('ignores backgroundColor for alpha formats (webp keeps transparency)', async () => {
    const svc = new ImageCompression();
    const res = await svc.compress(await makePng(8, 8, true), {
      forcePath: 'canvas-main',
      format: 'image/webp',
      backgroundColor: '#ff0000',
    });
    expect(res.mimeType).toBe('image/webp');
    const px = await pixelOf(res.blob);
    expect(px[3]).toBe(0);
    svc.dispose();
  });

  it('throws INVALID_OPTIONS for an invalid backgroundColor before doing work', async () => {
    const svc = new ImageCompression();
    await expect(
      svc.compress(await makePng(), { backgroundColor: 'not-a-color' }),
    ).rejects.toBeInstanceOf(CompressionError);
    await expect(
      svc.compress(await makePng(), { backgroundColor: 'not-a-color' }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    svc.dispose();
  });

  it('keeps maxSizeMB ladder working with backgroundColor + colorSpace', async () => {
    const svc = new ImageCompression();
    const res = await svc.compress(await makePng(24, 24, true), {
      forcePath: 'canvas-main',
      format: 'image/jpeg',
      backgroundColor: '#0000ff',
      maxSizeMB: 0.0005,
      quality: 0.9,
      colorSpace: 'srgb',
    });
    expect(res.mimeType).toBe('image/jpeg');
    expect(res.colorSpace).toBe('srgb');
    expect(res.compressedSize).toBeGreaterThan(0);
    svc.dispose();
  });
});

describe('PictureSet.revoked / Symbol.dispose', () => {
  it('exposes revoked, is idempotent and supports using', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      const url = `blob:mock/${created.length}-${(obj as Blob).size ?? 0}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => revoked.push(url));
    const svc = new ImageCompression();

    const set = await toPictureSet(await makePng(), { format: 'image/jpeg' }, svc);
    expect(set.revoked).toBe(false);
    set.revoke();
    set.revoke();
    (set as unknown as Record<symbol, () => void>)[DISPOSE_SYMBOL]();
    expect(set.revoked).toBe(true);
    expect(revoked.length).toBeGreaterThan(0);
    // idempotent — each URL revoked exactly once
    expect(new Set(revoked).size).toBe(revoked.length);

    let scoped!: typeof set;
    revoked.length = 0;
    {
      using s = await toPictureSet(await makePng(), { format: 'image/jpeg' }, svc);
      scoped = s;
      expect(s.revoked).toBe(false);
    }
    expect(scoped.revoked).toBe(true);
    expect(revoked.length).toBeGreaterThan(0);
    svc.dispose();
  });
});

// Silence unused-type import in older TS configs
export type _KeepOptions = CompressionOptions;
