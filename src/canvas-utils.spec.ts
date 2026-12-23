/**
 * v1.6.0 — canvas utilities (P3 probe, decode options, background fill,
 * backgroundColor validation).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCanvas2D,
  decodeImageBitmap,
  drawWithBackground,
  fillBackground,
  OPAQUE_MIME_TYPES,
  resetDisplayP3ProbeForTests,
  resolveColorSpace,
  supportsDisplayP3Canvas,
  validateBackgroundColor,
} from './canvas-utils';
import { CompressionError } from './types';

const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;

function fakeP3Realm(supported: boolean): void {
  class FakeOffscreen {
    width: number;
    height: number;
    constructor(w: number, h: number) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        getContextAttributes: () => ({ colorSpace: supported ? 'display-p3' : 'srgb' }),
      };
    }
  }
  globalThis.OffscreenCanvas = FakeOffscreen as unknown as typeof OffscreenCanvas;
  resetDisplayP3ProbeForTests();
}

afterEach(() => {
  globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
  resetDisplayP3ProbeForTests();
  vi.restoreAllMocks();
});

describe('display-p3 probe & resolveColorSpace()', () => {
  it('reports srgb fallback in an environment without display-p3 canvas support', () => {
    resetDisplayP3ProbeForTests();
    expect(supportsDisplayP3Canvas()).toBe(false);
    expect(resolveColorSpace('display-p3')).toBe('srgb');
    expect(resolveColorSpace('srgb')).toBe('srgb');
    expect(resolveColorSpace(undefined)).toBe('srgb');
  });

  it('resolves display-p3 only when the realm really reports it', () => {
    fakeP3Realm(true);
    expect(supportsDisplayP3Canvas()).toBe(true);
    expect(resolveColorSpace('display-p3')).toBe('display-p3');
    // srgb request stays srgb even when p3 is available
    expect(resolveColorSpace('srgb')).toBe('srgb');
    expect(resolveColorSpace(undefined)).toBe('srgb');
  });

  it('treats a context without getContextAttributes as not p3', () => {
    class FakeNoAttrs {
      width = 1;
      height = 1;
      getContext() {
        return {};
      }
    }
    globalThis.OffscreenCanvas = FakeNoAttrs as unknown as typeof OffscreenCanvas;
    resetDisplayP3ProbeForTests();
    expect(supportsDisplayP3Canvas()).toBe(false);
  });

  it('returns false when creating the probe canvas throws', () => {
    globalThis.OffscreenCanvas = class {
      constructor() {
        throw new Error('no canvas');
      }
    } as unknown as typeof OffscreenCanvas;
    resetDisplayP3ProbeForTests();
    expect(supportsDisplayP3Canvas()).toBe(false);
  });
});

describe('createCanvas2D()', () => {
  it('creates an offscreen canvas with a 2d context by default', () => {
    const { canvas, ctx } = createCanvas2D(8, 6);
    expect(canvas.width).toBe(8);
    expect(canvas.height).toBe(6);
    expect(ctx).not.toBeNull();
  });

  it('creates an html canvas when kind is html', () => {
    const { canvas, ctx } = createCanvas2D(4, 4, 'srgb', { kind: 'html', willReadFrequently: true });
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(ctx).not.toBeNull();
  });
});

describe('decodeImageBitmap()', () => {
  it('uses the default decode for srgb', async () => {
    const spy = vi
      .spyOn(globalThis, 'createImageBitmap')
      .mockResolvedValue({ width: 1, height: 1 } as ImageBitmap);
    await decodeImageBitmap(new Blob(['x']), 'srgb');
    expect(spy).toHaveBeenCalledWith(expect.any(Blob));
  });

  it('requests colorSpaceConversion: none for display-p3', async () => {
    const spy = vi
      .spyOn(globalThis, 'createImageBitmap')
      .mockResolvedValue({ width: 1, height: 1 } as ImageBitmap);
    await decodeImageBitmap(new Blob(['x']), 'display-p3');
    expect(spy).toHaveBeenCalledWith(expect.any(Blob), { colorSpaceConversion: 'none' });
  });

  it('falls back to the default decode when the option is rejected', async () => {
    const spy = vi
      .spyOn(globalThis, 'createImageBitmap')
      .mockRejectedValueOnce(new TypeError('unsupported option'))
      .mockResolvedValueOnce({ width: 1, height: 1 } as ImageBitmap);
    await expect(decodeImageBitmap(new Blob(['x']), 'display-p3')).resolves.toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenNthCalledWith(2, expect.any(Blob));
  });
});

describe('validateBackgroundColor()', () => {
  it('passes through undefined and valid CSS colors', () => {
    expect(validateBackgroundColor(undefined)).toBeUndefined();
    expect(validateBackgroundColor('#ff0000')).toBe('#ff0000');
    expect(validateBackgroundColor('rgb(1, 2, 3)')).toBe('rgb(1, 2, 3)');
  });

  it('accepts a valid color that normalizes to the probe sentinel', () => {
    expect(validateBackgroundColor('#010203')).toBe('#010203');
  });

  it('throws INVALID_OPTIONS for an invalid CSS color', () => {
    try {
      validateBackgroundColor('definitely-not-a-color');
      throw new Error('expected to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(CompressionError);
      expect((err as CompressionError).code).toBe('INVALID_OPTIONS');
    }
  });

  it('rejects empty / non-string values', () => {
    expect(() => validateBackgroundColor('   ')).toThrow(CompressionError);
    expect(() => validateBackgroundColor(42 as unknown as string)).toThrow(CompressionError);
  });
});

describe('fillBackground() & drawWithBackground()', () => {
  it('fills the canvas only for opaque formats (JPEG)', () => {
    expect(OPAQUE_MIME_TYPES.has('image/jpeg')).toBe(true);
    expect(OPAQUE_MIME_TYPES.has('image/webp')).toBe(false);
    const { ctx } = createCanvas2D(4, 4);
    if (!ctx) throw new Error('no ctx');
    fillBackground(ctx, 4, 4, 'image/jpeg', '#ff0000');
    expect(Array.from(ctx.getImageData(0, 0, 1, 1).data)).toEqual([255, 0, 0, 255]);
    // no-op for alpha formats
    const webp = createCanvas2D(4, 4);
    if (!webp.ctx) throw new Error('no ctx');
    fillBackground(webp.ctx, 4, 4, 'image/webp', '#ff0000');
    expect(Array.from(webp.ctx.getImageData(0, 0, 1, 1).data)).toEqual([0, 0, 0, 0]);
  });

  it('ignores undefined backgroundColor and resets transforms before filling', () => {
    const { ctx } = createCanvas2D(4, 4);
    if (!ctx) throw new Error('no ctx');
    fillBackground(ctx, 4, 4, 'image/jpeg', undefined);
    expect(Array.from(ctx.getImageData(0, 0, 1, 1).data)).toEqual([0, 0, 0, 0]);

    ctx.translate(2, 2);
    fillBackground(ctx, 4, 4, 'image/jpeg', '#00ff00');
    expect(Array.from(ctx.getImageData(0, 0, 1, 1).data)).toEqual([0, 255, 0, 255]);
  });

  it('draws the source over the background', () => {
    const src = createCanvas2D(2, 2);
    if (!src.ctx) throw new Error('no ctx');
    src.ctx.fillStyle = '#0000ff';
    src.ctx.fillRect(0, 0, 2, 2);

    const out = createCanvas2D(2, 2);
    if (!out.ctx) throw new Error('no ctx');
    drawWithBackground(out.ctx, src.canvas as CanvasImageSource, 2, 2, 'image/jpeg', '#ffffff');
    expect(Array.from(out.ctx.getImageData(0, 0, 1, 1).data)).toEqual([0, 0, 255, 255]);
  });
});
