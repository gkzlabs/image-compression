/**
 * v1.6.3 — HEIC internal bitmap path (#7): native ImageDecoder returns an
 * ImageBitmap directly (no intermediate JPEG 0.95), the public
 * tryDecodeHEICLazy() wrapper stays backward compatible, and the compression
 * pipeline consumes the bitmap without a second lossy encode.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bitmapToJpegBlob,
  tryDecodeHEICInternal,
  tryDecodeHEICLazy,
} from './heic';
import { ImageCompression } from './service';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubNativeDecoder() {
  const decode = vi.fn().mockResolvedValue({ image: { fake: 'videoFrame' } });
  const close = vi.fn();
  vi.stubGlobal(
    'ImageDecoder',
    class {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
      decode = decode;
      close = close;
    },
  );
  return { decode, close };
}

function realBitmapWithCloseSpy() {
  const canvas = new OffscreenCanvas(4, 4);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  ctx.fillStyle = '#cc0000';
  ctx.fillRect(0, 0, 4, 4);
  const bitmap = canvas.transferToImageBitmap();
  const closeSpy = vi.fn();
  (bitmap as unknown as { close: () => void }).close = closeSpy;
  return { bitmap, closeSpy };
}

const heicBlob = () =>
  new Blob([new Uint8Array([0, 0, 0, 0x18])], { type: 'image/heic' });

describe('tryDecodeHEICInternal()', () => {
  it('returns the native ImageBitmap directly and never encodes a JPEG intermediate', async () => {
    const { bitmap } = realBitmapWithCloseSpy();
    stubNativeDecoder();
    const createBitmap = vi
      .spyOn(globalThis, 'createImageBitmap')
      .mockResolvedValue(bitmap as unknown as ImageBitmap);
    const convert = vi.spyOn(globalThis.OffscreenCanvas.prototype, 'convertToBlob');

    const res = await tryDecodeHEICInternal(heicBlob(), { colorSpace: 'srgb' });

    expect(res).not.toBeNull();
    expect(res!.kind).toBe('bitmap');
    if (res!.kind === 'bitmap') {
      expect(res!.bitmap).toBe(bitmap);
      expect(res!.width).toBe(4);
      expect(res!.height).toBe(4);
    }
    expect(createBitmap).toHaveBeenCalledTimes(1);
    expect(convert).not.toHaveBeenCalled();
  });

  it('returns kind: "blob" for the heic2any fallback (already a JPEG blob)', async () => {
    vi.stubGlobal('ImageDecoder', undefined);
    const fallback = new Blob(['jpeg-bytes'], { type: 'image/jpeg' });
    const decoder = vi.fn().mockResolvedValue(fallback);
    vi.stubGlobal('heic2any', decoder);

    const res = await tryDecodeHEICInternal(heicBlob());
    expect(res).toMatchObject({ kind: 'blob', blob: fallback });
    expect(decoder).toHaveBeenCalledTimes(1);
  });

  it('returns null when neither native decode nor heic2any works', async () => {
    vi.stubGlobal('ImageDecoder', undefined);
    await expect(tryDecodeHEICInternal(heicBlob())).resolves.toBeNull();
  });
});

describe('tryDecodeHEICLazy() backward compatibility', () => {
  it('still returns a JPEG Blob and closes the bitmap exactly once', async () => {
    const { bitmap, closeSpy } = realBitmapWithCloseSpy();
    stubNativeDecoder();
    vi.spyOn(globalThis, 'createImageBitmap').mockResolvedValue(
      bitmap as unknown as ImageBitmap,
    );
    const convert = vi
      .spyOn(globalThis.OffscreenCanvas.prototype, 'convertToBlob')
      .mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }));

    const out = await tryDecodeHEICLazy(heicBlob());

    expect(out).toBeInstanceOf(Blob);
    expect(out!.type).toBe('image/jpeg');
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(convert).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.95 });
  });

  it('closes the bitmap even when the JPEG conversion throws (and returns null like before)', async () => {
    const { bitmap, closeSpy } = realBitmapWithCloseSpy();
    stubNativeDecoder();
    vi.spyOn(globalThis, 'createImageBitmap').mockResolvedValue(
      bitmap as unknown as ImageBitmap,
    );
    vi.spyOn(globalThis.OffscreenCanvas.prototype, 'convertToBlob').mockRejectedValue(
      new Error('toBlob failed'),
    );

    await expect(tryDecodeHEICLazy(heicBlob())).resolves.toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('bitmapToJpegBlob encodes at the requested quality', async () => {
    const { bitmap } = realBitmapWithCloseSpy();
    const convert = vi
      .spyOn(globalThis.OffscreenCanvas.prototype, 'convertToBlob')
      .mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }));

    const blob = await bitmapToJpegBlob(bitmap, 0.7, 'srgb');
    expect(blob.type).toBe('image/jpeg');
    expect(convert).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.7 });
  });
});

describe('pipeline HEIC native path (zero double-encode)', () => {
  it('canvas-main consumes the decoded bitmap without any JPEG 0.95 intermediate', async () => {
    const { bitmap, closeSpy } = realBitmapWithCloseSpy();
    stubNativeDecoder();
    vi.spyOn(globalThis, 'createImageBitmap').mockResolvedValue(
      bitmap as unknown as ImageBitmap,
    );
    const convert = vi.spyOn(globalThis.OffscreenCanvas.prototype, 'convertToBlob');
    const svc = new ImageCompression();
    try {
      const file = new File([heicBlob()], 'photo.heic', { type: 'image/heic' });
      const out = await svc.compress(file, {
        forcePath: 'canvas-main',
        maxWidthOrHeight: 4,
        quality: 0.8,
      });
      expect(out.path).toBe('canvas-main');
      expect(out.mimeType).toBe('image/jpeg');
      // capability probes may call convertToBlob (quality 0.5) — what must not
      // happen is an intermediate HEIC→JPEG q0.95 conversion.
      expect(
        convert.mock.calls.some(
          (call) => call[0] && (call[0] as { quality?: number }).quality === 0.95,
        ),
      ).toBe(false);
      expect(closeSpy).toHaveBeenCalled();
    } finally {
      svc.dispose();
    }
  });
});
