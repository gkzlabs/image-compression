import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { ImageCompression } from '../service';
import type { ImageDecoderCodec, ImageEncoderCodec } from './registry';

async function jpegFile(width = 8, height = 8): Promise<File> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  ctx.fillStyle = '#e02020';
  ctx.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.9});
  return new File([blob], 'input.jpg', {type: 'image/jpeg'});
}

function heicFile(): File {
  const box = new Uint8Array(16);
  box.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70], 0);
  const brand = 'heic';
  for (let i = 0; i < 4; i++) box[8 + i] = brand.charCodeAt(i);
  return new File([box as BlobPart], 'photo.heic', {type: ''});
}

describe('pluggable codecs (v2.1.0)', () => {
  let svc: ImageCompression;
  beforeEach(() => {
    svc = new ImageCompression();
  });
  afterEach(() => {
    svc.dispose();
  });

  it('main-thread custom encoder takes priority and receives RGBA', async () => {
    const calls: Array<{w: number; h: number; quality: number; len: number}> = [];
    const custom: ImageEncoderCodec = {
      id: 'custom-jpeg',
      mimeType: 'image/jpeg',
      execution: 'main',
      encode: async (rgba, width, height, options) => {
        calls.push({w: width, h: height, quality: options.quality, len: rgba.length});
        return new Uint8Array(64).fill(7);
      },
    };
    const file = await jpegFile();
    const result = await svc.compress(file, {
      format: 'image/jpeg',
      codecs: [custom],
      forcePath: 'codec-main',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({w: 8, h: 8, quality: 0.85, len: 8 * 8 * 4});
    expect(result.path).toBe('codec-main');
    expect(result.mimeType).toBe('image/jpeg');
    expect(await result.file.arrayBuffer()).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(await result.file.arrayBuffer())[0]).toBe(7);
  });

  it('native encoder stays in use when no registered encoder matches', async () => {
    const custom: ImageEncoderCodec = {
      id: 'custom-avif',
      mimeType: 'image/avif',
      encode: async () => new Uint8Array([1, 2, 3]),
    };
    const file = await jpegFile(4, 4);
    const result = await svc.compress(file, {
      format: 'image/jpeg',
      codecs: [custom],
      forcePath: 'canvas-main',
    });
    expect(result.path).toBe('canvas-main');
    expect(result.compressedSize).toBeGreaterThan(3);
  });

  it('constructor config codecs apply to compress() without per-call codecs', async () => {
    let encoded = 0;
    const custom: ImageEncoderCodec = {
      id: 'ctor-codec',
      mimeType: 'image/jpeg',
      execution: 'main',
      encode: async () => {
        encoded++;
        return new Uint8Array(32).fill(9);
      },
    };
    const file = await jpegFile(4, 4);
    const configured = new ImageCompression({codecs: [custom]});
    try {
      const result = await configured.compress(file, {format: 'image/jpeg'});
      expect(result.path).toBe('codec-main');
      expect(encoded).toBe(1);
    } finally {
      configured.dispose();
    }
  });

  it('main-thread HEIC decoder codec runs before native decode and image flows into resize', async () => {
    const seen: Array<{mime: string; bytes: number}> = [];
    const decoder: ImageDecoderCodec = {
      id: 'mock-heic-main',
      mimeTypes: ['image/heic', 'image/heif'],
      execution: 'main',
      decode: async (input, mimeType) => {
        seen.push({mime: mimeType, bytes: input.length});
        const data = new Uint8ClampedArray(4 * 4); // 2x2 RGBA
        for (let i = 0; i < data.length; i += 4) {
          data[i] = 200;
          data[i + 3] = 255;
        }
        return {data, width: 2, height: 2};
      },
    };
    const result = await svc.compress(heicFile(), {
      format: 'image/png',
      codecs: [decoder],
      maxWidthOrHeight: 1,
      forcePath: 'canvas-main',
    });
    expect(seen).toEqual([{mime: 'image/heic', bytes: 16}]);
    expect(result.width).toBe(1);
    expect(result.height).toBe(1);
  });

  it('cascade fallback re-decodes a custom decoder codec for the next path', async () => {
    let decodeCalls = 0;
    const decoder: ImageDecoderCodec = {
      id: 'cascade-decoder',
      mimeTypes: ['image/heic'],
      execution: 'main',
      decode: async () => {
        decodeCalls++;
        const data = new Uint8ClampedArray(4 * 4);
        for (let i = 0; i < data.length; i += 4) data[i + 3] = 255;
        return {data, width: 2, height: 2};
      },
    };
    const highCaps = {
      hasWebCodecs: true,
      hasImageDecoder: true,
      hasVideoEncoder: true,
      hasOffscreenCanvas: true,
      hasWorker: true,
      hasCreateImageBitmap: true,
      hasCanvas2D: true,
      supportsHEIC: false,
      hardwareConcurrency: 8,
      deviceMemory: 8,
      saveData: false,
      effectiveType: '4g',
      tier: 'high',
    };
    (svc as unknown as {getCapabilities: () => Promise<typeof highCaps>}).getCapabilities = async () => highCaps;
    (svc as unknown as {selectPaths: () => string[]}).selectPaths = () => ['codec-worker', 'codec-main'];
    let attempts = 0;
    let secondBitmap: {close?: () => void} | null = null;
    (svc as unknown as {
      executePath: (
        p: string,
        f: File | Blob,
        o: unknown,
        c: unknown,
        b?: ImageBitmap,
      ) => Promise<unknown>;
    }).executePath = async (_p, _f, _o, _c, bitmap) => {
      attempts++;
      if (attempts === 1) throw new Error('worker path failed');
      secondBitmap = bitmap ?? null;
      return {
        blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], {type: 'image/jpeg'}),
        width: 2,
        height: 2,
        mimeType: 'image/jpeg',
      };
    };
    const result = await svc.compress(heicFile(), {
      format: 'image/jpeg',
      codecs: [decoder],
      animatedHandling: 'error',
    });
    expect(result.path).toBe('codec-main');
    expect(attempts).toBe(2);
    expect(decodeCalls).toBe(2);
    expect(secondBitmap).toBeTruthy();
    (secondBitmap as unknown as {close?: () => void} | null)?.close?.();
  });

  it('accelerator pre-processes RGBA on the main thread and falls back on failure', async () => {
    const calls: Array<{steps: readonly unknown[]; width: number}> = [];
    let received: Uint8ClampedArray | null = null;
    const accelerator = {
      available: true,
      dispose() {},
      __runSteps: async (image: {rgba: Uint8Array; width: number; height: number}, steps: readonly unknown[]) => {
        calls.push({steps, width: image.width});
        return {
          image: {
            rgba: new Uint8Array(image.rgba.length).fill(3),
            width: image.width,
            height: image.height,
          },
          consumed: steps.length,
        };
      },
    };
    const codec: ImageEncoderCodec = {
      id: 'accel-codec',
      mimeType: 'image/jpeg',
      execution: 'main',
      encode: async (rgba) => {
        received = rgba;
        return new Uint8Array([1, 2, 3, 4]);
      },
    };
    const file = await jpegFile(4, 4);
    const result = await svc.compress(file, {
      format: 'image/jpeg',
      sharpen: 0.5,
      accelerator,
      codecs: [codec],
      forcePath: 'codec-main',
    });
    expect(result.path).toBe('codec-main');
    expect(calls).toHaveLength(1);
    expect(calls[0].width).toBe(4);
    expect(calls[0].steps[0]).toMatchObject({op: 'sharpen', options: {sigma: 1, amount: 0.5}});
    expect(received?.[0]).toBe(3);
  });

  it('outputType alias resolves to format and custom AVIF encoder path', async () => {
    const calls: string[] = [];
    const avif: ImageEncoderCodec = {
      id: 'custom-avif',
      mimeType: 'image/avif',
      execution: 'main',
      encode: async () => {
        calls.push('avif');
        return new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
      },
    };
    const file = await jpegFile(4, 4);
    const result = await svc.compress(file, {
      outputType: 'image/avif',
      codecs: [avif],
      forcePath: 'codec-main',
    });
    expect(calls).toEqual(['avif']);
    expect(result.mimeType).toBe('image/avif');
    expect(result.path).toBe('codec-main');
  });
});
