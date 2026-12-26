import { describe, expect, it } from 'vitest';
import {
  canRunCodecInWorker,
  findDecoderCodec,
  findEncoderCodec,
  isDecoderCodec,
  isEncoderCodec,
  resolveDecoderCodec,
  sniffImageMimeCandidates,
  type ImageDecoderCodec,
  type ImageEncoderCodec,
  type WorkerCodecDescriptor,
} from './registry';

function magic(...bytes: number[]): Uint8Array {
  return new Uint8Array(bytes);
}

function heicBox(brand: string): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70], 0); // size + ftyp
  for (let i = 0; i < 4; i++) bytes[8 + i] = brand.charCodeAt(i);
  return bytes;
}

const descriptor: WorkerCodecDescriptor = {
  id: 'test:codec',
  kind: 'encoder',
  mimeTypes: ['image/jpeg'],
  glueUrl: 'https://example.com/glue.js',
  entryExport: 'encode',
};

const encoder: ImageEncoderCodec = {
  id: 'enc',
  mimeType: 'image/avif',
  encode: async () => new Uint8Array([1]),
};

const decoder: ImageDecoderCodec = {
  id: 'dec',
  mimeTypes: ['image/heic', 'image/heif'],
  decode: async () => ({data: new Uint8ClampedArray(4), width: 1, height: 1}),
};

describe('codec registry helpers (v2.1.0)', () => {
  it('sniffs HEIC/HEIF magic bytes (declared File.type may be empty)', () => {
    expect(sniffImageMimeCandidates(heicBox('heic'))).toEqual(['image/heic', 'image/heif']);
    expect(sniffImageMimeCandidates(heicBox('mif1'))).toEqual(['image/heif', 'image/heic']);
    expect(sniffImageMimeCandidates(magic(0xff, 0x0a, 0x00))).toEqual(['image/jxl']);
    expect(sniffImageMimeCandidates(magic(0, 0, 0, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a))).toEqual([
      'image/jxl',
    ]);
    expect(sniffImageMimeCandidates(magic(0xff, 0xd8, 0xff))).toEqual([]);
  });

  it('resolves decoders by declared MIME first, then by magic bytes', async () => {
    expect(isDecoderCodec(decoder)).toBe(true);
    expect(isDecoderCodec(encoder)).toBe(false);
    expect(isEncoderCodec(encoder)).toBe(true);

    const typed = new Blob([heicBox('heic') as BlobPart], {type: 'image/heif'});
    const fromType = await resolveDecoderCodec([encoder, decoder], typed);
    expect(fromType?.codec).toBe(decoder);
    expect(fromType?.mimeType).toBe('image/heif');

    const untyped = new Blob([heicBox('heic') as BlobPart], {type: ''});
    const fromMagic = await resolveDecoderCodec([encoder, decoder], untyped);
    expect(fromMagic?.codec).toBe(decoder);
    expect(fromMagic?.mimeType).toBe('image/heic');

    const jxlDecoder: ImageDecoderCodec = {
      id: 'jxl',
      mimeTypes: ['image/jxl'],
      decode: decoder.decode,
    };
    const jxl = new Blob([magic(0xff, 0x0a, 0) as BlobPart], {type: ''});
    expect((await resolveDecoderCodec([jxlDecoder], jxl))?.mimeType).toBe('image/jxl');
  });

  it('findEncoderCodec matches output MIME case-insensitively', () => {
    expect(findEncoderCodec([encoder], 'IMAGE/AVIF')).toBe(encoder);
    expect(findEncoderCodec([encoder], 'image/jpeg')).toBeUndefined();
    expect(findDecoderCodec([decoder], 'IMAGE/HEIC')).toBe(decoder);
  });

  it('canRunCodecInWorker requires a descriptor and non-main execution', () => {
    expect(canRunCodecInWorker({...encoder, workerDescriptor: descriptor})).toBe(true);
    expect(canRunCodecInWorker({...encoder, execution: 'main', workerDescriptor: descriptor})).toBe(false);
    expect(canRunCodecInWorker({...encoder, execution: 'worker'})).toBe(false);
    expect(canRunCodecInWorker({...decoder, workerDescriptor: descriptor})).toBe(true);
  });
});
