/**
 * v1.6.0 — HEIC decode helpers: colorSpace parameter plumbing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tryDecodeHEICLazy } from './heic';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('tryDecodeHEICLazy() colorSpace', () => {
  it('accepts a colorSpace argument and returns null when no decoder is available', async () => {
    const blob = new Blob([new Uint8Array([0, 0, 0, 0x18])], { type: 'image/heic' });
    await expect(tryDecodeHEICLazy(blob, 'srgb')).resolves.toBeNull();
    await expect(tryDecodeHEICLazy(blob, 'display-p3')).resolves.toBeNull();
  });

  it('uses display-p3 canvas + colorSpaceConversion none on the native ImageDecoder path', async () => {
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
    const settingsSeen: Array<Record<string, unknown> | undefined> = [];
    const origGetContext = globalThis.OffscreenCanvas.prototype.getContext;
    vi.spyOn(globalThis.OffscreenCanvas.prototype, 'getContext').mockImplementation(function (
      this: OffscreenCanvas,
      type: string,
      settings?: Record<string, unknown>,
    ) {
      settingsSeen.push(settings);
      return (origGetContext as (t: string, s?: unknown) => unknown).call(this, type, settings);
    } as never);
    const createBitmapSpy = vi.spyOn(globalThis, 'createImageBitmap');

    const blob = new Blob([new Uint8Array([0, 0, 0, 0x18])], { type: 'image/heic' });
    const out = await tryDecodeHEICLazy(blob, 'display-p3');
    expect(decode).toHaveBeenCalledTimes(1);
    expect(out).not.toBeNull();
    expect(settingsSeen.some((s) => s && s['colorSpace'] === 'display-p3')).toBe(true);
    expect(
      createBitmapSpy.mock.calls.some(
        (call) => JSON.stringify(call[1]) === JSON.stringify({ colorSpaceConversion: 'none' }),
      ),
    ).toBe(true);
  });
});
