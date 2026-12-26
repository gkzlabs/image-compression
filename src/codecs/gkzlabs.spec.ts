import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGkzCodecs } from './gkzlabs';
import { prepareWorkerDescriptor } from './worker-descriptor';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
function wasmBytes(format: 'avif' | 'png' | 'jpeg'): Uint8Array {
  return new Uint8Array(
    readFileSync(resolve(root, `node_modules/@gkzlabs/image-codecs/dist/wasm/${format}/${format}_bg.wasm`)),
  );
}

function pixels(width = 2, height = 2): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = i % 2 === 0 ? 220 : 20;
    rgba[i * 4 + 1] = 60;
    rgba[i * 4 + 2] = i % 2 === 0 ? 30 : 200;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

describe('createGkzCodecs integration with image-codecs v0.6.1', () => {
  it('creates data-only worker descriptors and encodes AVIF/PNG/JPEG with real WASM', async () => {
    const gkz = await createGkzCodecs({
      avif: {wasm: wasmBytes('avif'), quality: 60},
      png: {wasm: wasmBytes('png'), level: 1},
      jpeg: {wasm: wasmBytes('jpeg'), quality: 70, chromaSubsampling: '4:2:0'},
    });
    try {
      expect(gkz.codecs.map((c) => c.mimeType)).toEqual([
        'image/avif',
        'image/jpeg',
        'image/png',
      ]);
      const rgba = pixels();

      const png = gkz.codecs.find((c) => c.mimeType === 'image/png')!;
      const pngBytes = await png.encode(rgba, 2, 2, {quality: 0.8});
      expect([...pngBytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

      const jpeg = gkz.codecs.find((c) => c.mimeType === 'image/jpeg')!;
      const jpegBytes = await jpeg.encode(rgba, 2, 2, {quality: 0.7});
      expect([...jpegBytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);

      const avif = gkz.codecs.find((c) => c.mimeType === 'image/avif')!;
      const avifBytes = await avif.encode(rgba, 2, 2, {quality: 0.6});
      expect(String.fromCharCode(...avifBytes.subarray(4, 8))).toBe('ftyp');
      expect(String.fromCharCode(...avifBytes.subarray(8, 12))).toMatch(/avif|avis/);

      // Data-only descriptor contract
      const descriptor = await prepareWorkerDescriptor(jpeg.workerDescriptor!);
      expect(descriptor.id).toBe('gkzlabs:jpeg');
      expect(descriptor.kind).toBe('encoder');
      expect(descriptor.mimeTypes).toEqual(['image/jpeg']);
      expect(descriptor.entryExport).toBe('encode_jpeg');
      expect(descriptor.glueUrl).toMatch(/^(file|https?):\/\//);
      expect(descriptor.wasmModule).toBeInstanceOf(WebAssembly.Module);
      // Non-cloneable/raw legacy fields are stripped before postMessage.
      expect((descriptor as unknown as Record<string, unknown>)['wasm']).toBeUndefined();
      expect(descriptor.defaultOptions).toMatchObject({chroma444: false});
      expect(descriptor.wasmModule).toBe((await prepareWorkerDescriptor(jpeg.workerDescriptor!)).wasmModule);

      // Default (URL-based) descriptors resolve absolute mutable URLs for workers.
      const urlGkz = await createGkzCodecs({avif: false, png: false, jpeg: true});
      const urlDescriptor = urlGkz.codecs[0].workerDescriptor!;
      expect(urlDescriptor.wasmUrl).toMatch(/^(file|https?):\/\//);
      expect(urlDescriptor.glueUrl).toMatch(/^(file|https?):\/\//);
      urlGkz.dispose();
    } finally {
      gkz.dispose();
    }
  }, 30_000);

  it('webgpu:true auto-falls back without WebGPU and dispose/Symbol.dispose are safe', async () => {
    const gkz = await createGkzCodecs({avif: false, jpeg: false, png: false, webgpu: true});
    expect(gkz.codecs).toEqual([]);
    expect(gkz.accelerator?.available ?? false).toBe(false);
    const disposeSymbol =
      (Symbol as unknown as {dispose?: symbol}).dispose ?? Symbol.for('Symbol.dispose');
    expect(typeof (gkz as unknown as Record<symbol, unknown>)[disposeSymbol]).toBe('function');
    gkz.dispose();
    expect(() => gkz.dispose()).not.toThrow();
  });

  it('individual formats can be disabled', async () => {
    const gkz = await createGkzCodecs({avif: false, png: false});
    try {
      expect(gkz.codecs.map((c) => c.mimeType)).toEqual(['image/jpeg']);
    } finally {
      gkz.dispose();
    }
  });
});
