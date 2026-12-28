/**
 * Native HEIC/HEIF decoding helpers.
 *
 * HEIC (Apple's iPhone photo format) is decoded through the browser's native
 * `ImageDecoder` (WebCodecs). Browsers without native HEIC support can supply
 * an `ImageDecoderCodec` through `CompressionOptions.codecs` (for example the
 * optional external codec adapter package).
 */

import { decodeImageBitmap } from './canvas-utils';
import type { ColorSpace } from './types';

/**
 * Native ImageDecoder → ImageBitmap. Returns null when native HEIC decoding is
 * unavailable or fails.
 */
async function tryDecodeNativeHEICBitmap(
  file: File | Blob,
  colorSpace: ColorSpace,
): Promise<ImageBitmap | null> {
  if (typeof ImageDecoder === 'undefined') return null;
  try {
    const supported = await ImageDecoder.isTypeSupported('image/heic');
    if (!supported) return null;
    const buffer = await file.arrayBuffer();
    const decoder = new ImageDecoder({ data: buffer, type: 'image/heic' });
    try {
      const { image } = await decoder.decode();
      // VideoFrame -> ImageBitmap (EXIF/irot already applied by the decoder)
      return await decodeImageBitmap(image as unknown as ImageBitmapSource, colorSpace);
    } finally {
      decoder.close();
    }
  } catch {
    return null;
  }
}

/**
 * Internal HEIC decode for the compression pipeline. Only the native
 * `ImageDecoder` path is used; registered decoder codecs run before this.
 */
export async function tryDecodeHEICInternal(
  file: Blob,
  options?: { colorSpace?: ColorSpace },
): Promise<ImageBitmap | null> {
  const colorSpace = options?.colorSpace ?? 'srgb';
  return tryDecodeNativeHEICBitmap(file, colorSpace);
}

/**
 * Detect HEIC/HEIF files by extension or MIME type.
 * Used to trigger the HEIC pre-decode path before the cascade.
 */
export function isHEICFile(file: File | Blob): boolean {
  if (file instanceof File && /\.(heic|heif)$/i.test(file.name)) return true;
  return file.type === 'image/heic' || file.type === 'image/heif';
}
