import { afterEach, describe, expect, it, vi } from 'vitest';
import { isHEICFile, tryDecodeHEICInternal } from './heic';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('native HEIC helpers', () => {
  it('detects HEIC by extension and MIME type', () => {
    expect(isHEICFile(new File([new Uint8Array([0])], 'photo.heic'))).toBe(true);
    expect(isHEICFile(new Blob([new Uint8Array([0])], { type: 'image/heif' }))).toBe(true);
    expect(isHEICFile(new Blob([new Uint8Array([0])], { type: 'image/png' }))).toBe(false);
  });

  it('returns null when ImageDecoder is unavailable', async () => {
    vi.stubGlobal('ImageDecoder', undefined);
    const file = new Blob([new Uint8Array([0, 0, 0, 24])], { type: 'image/heic' });
    await expect(tryDecodeHEICInternal(file)).resolves.toBeNull();
  });

  it('returns null when ImageDecoder does not support image/heic', async () => {
    vi.stubGlobal(
      'ImageDecoder',
      class {
        static isTypeSupported = vi.fn().mockResolvedValue(false);
      },
    );
    const file = new Blob([new Uint8Array([0, 0, 0, 24])], { type: 'image/heic' });
    await expect(tryDecodeHEICInternal(file)).resolves.toBeNull();
  });
});
