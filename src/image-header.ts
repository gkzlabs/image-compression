/**
 * Dependency-free image header reader (v1.5.0).
 *
 * Why this exists: a 4 KB PNG can *declare* 100 000 × 100 000 pixels. Decoding
 * that ("decompression bomb") allocates tens of GB and takes the tab down before
 * any compression option can help. The only way to know the dimensions without
 * paying for the decode is the file header — this module reads just that.
 *
 * Callers feed it the first ~64 KB of the file (`maxPixels` in `service.ts`),
 * so it must never walk far into the buffer and must never throw.
 *
 * Supported containers: PNG, JPEG, GIF, WebP (VP8 / VP8L / VP8X). Anything else
 * (AVIF/HEIC/ISOBMFF, BMP, TIFF, raw, …) returns `null` and the caller decides —
 * unknown containers cannot be asserted pre-decode.
 */

export interface ImageDimensions {
  /** Container the dimensions were read from. */
  type: 'png' | 'jpeg' | 'gif' | 'webp';
  width: number;
  height: number;
}

function u16be(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

function u16le(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8);
}

function u24le(b: Uint8Array, i: number): number {
  return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
}

function u32be(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function dims(type: ImageDimensions['type'], width: number, height: number): ImageDimensions | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { type, width, height };
}

/**
 * Read the pixel dimensions declared by an image header.
 *
 * @param bytes First bytes of the file (≥ 30 bytes covers every supported container).
 * @returns `{ type, width, height }`, or `null` when the container is not
 *   recognised or the header is truncated.
 */
export function readImageDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 10) return null;

  // PNG — signature + IHDR (width/height big-endian at 16/20)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return dims('png', u32be(bytes, 16), u32be(bytes, 20));
  }

  // GIF — "GIF87a"/"GIF89a" + logical screen descriptor (little-endian)
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return dims('gif', u16le(bytes, 6), u16le(bytes, 8));
  }

  // WebP — RIFF container, chunk fourcc at 12
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    const d = 20; // chunk payload starts after fourcc(4) + chunk size(4)
    if (fourcc === 'VP8X') {
      // extended: 24-bit canvas width-1 / height-1
      return dims('webp', 1 + u24le(bytes, d + 4), 1 + u24le(bytes, d + 7));
    }
    if (fourcc === 'VP8L') {
      // lossless: signature byte 0x2f then two 14-bit values (width, height-1)
      const bits = (bytes[d + 1] | (bytes[d + 2] << 8) | (bytes[d + 3] << 16) | (bytes[d + 4] << 24)) >>> 0;
      return dims('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (fourcc === 'VP8 ') {
      // lossy: frame tag(3) + start code 0x9d 0x01 0x2a, then 14-bit dims
      if (bytes[d + 3] === 0x9d && bytes[d + 4] === 0x01 && bytes[d + 5] === 0x2a) {
        return dims('webp', u16le(bytes, d + 6) & 0x3fff, u16le(bytes, d + 8) & 0x3fff);
      }
    }
    return null;
  }

  // JPEG — SOI then a segment walk to the first SOFn (frame header) marker
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      // Standalone markers carry no length: TEM (0x01) and RSTn (0xd0-0xd7)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (marker === 0xd8 || marker === 0x00) {
        i += 2;
        continue;
      }
      const len = u16be(bytes, i + 2);
      if (len < 2) return null;
      // SOF0-SOF15 except DHT (0xc4), JPG (0xc8), DAC (0xcc)
      const isFrameHeader =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrameHeader) {
        // precision(1) at +4, height at +5, width at +7
        return dims('jpeg', u16be(bytes, i + 7), u16be(bytes, i + 5));
      }
      if (marker === 0xda) break; // start of scan without a frame header
      i += 2 + len;
    }
    return null;
  }

  return null;
}

// ============================================================================
// v1.6.0 — Animated image detection (GIF87a/89a, animated WebP, APNG)
// ============================================================================

/** Fast-path prefix size: matches the `maxPixels` guard's 64 KB header read. */
const ANIM_HEAD_BYTES = 65_536;
/** Hard scan cap for every container (memory-DoS guard on crafted files). */
const MAX_ANIM_SCAN_BYTES = 2 * 1024 * 1024;

/**
 * Detect an animated image from a byte buffer, without decoding pixels.
 *
 * Supported: Animated GIF87a/89a, animated WebP (`VP8X` animation flag or
 * `ANIM` chunk), APNG (`acTL` with `num_frames > 1` before `IDAT`).
 * NOT detected: Animated AVIF sequences (documented limitation).
 *
 * @param b Bytes to inspect
 * @param complete `true` (default) when `b` is the whole file → always returns
 *   a boolean. `false` when `b` is a prefix slice → returns `null` when the
 *   data so far is inconclusive (the caller should read a bigger slice).
 */
export function isAnimatedImageBytes(b: Uint8Array, complete = true): boolean | null {
  if (isGifSignature(b)) return isAnimatedGif(b, complete);
  if (isWebpSignature(b)) return isAnimatedWebp(b, complete);
  if (isPngSignature(b)) return isAnimatedPng(b, complete);
  // Unknown signature: with ≥ 12 bytes every supported signature would have
  // matched, so the file is conclusively not one of the animated containers.
  return !complete && b.length < 12 ? null : false;
}

/**
 * Detect an animated image File/Blob without decoding pixels.
 *
 * Reads at most the first 64 KB (`preReadHead` can be reused from the
 * `maxPixels` guard) and expands the read up to 2 MB only when the prefix is
 * inconclusive. Files whose animation metadata lies beyond the 2 MB cap are
 * reported as static (documented limitation).
 */
export async function isAnimatedImage(
  file: Blob,
  preReadHead?: Uint8Array,
): Promise<boolean> {
  const expectedHead = Math.min(ANIM_HEAD_BYTES, file.size);
  const head =
    preReadHead && preReadHead.length >= expectedHead
      ? preReadHead
      : new Uint8Array(await file.slice(0, expectedHead).arrayBuffer());

  const firstComplete = head.length >= file.size;
  const firstPass = isAnimatedImageBytes(head, firstComplete);
  if (firstPass !== null) return firstPass;

  const cap = Math.min(file.size, MAX_ANIM_SCAN_BYTES);
  const extended = new Uint8Array(await file.slice(0, cap).arrayBuffer());
  return isAnimatedImageBytes(extended, cap >= file.size) === true;
}

function isGifSignature(b: Uint8Array): boolean {
  return (
    b.length >= 6 &&
    b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 &&
    b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61
  );
}

function isAnimatedGif(b: Uint8Array, complete: boolean): boolean | null {
  if (b.length < 13) return complete ? false : null;
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1));

  let frames = 0;
  while (i < b.length) {
    const block = b[i++];
    if (block === 0x3b) return false; // Trailer — no second frame
    if (block === 0x2c) {
      if (++frames >= 2) return true;
      if (i + 9 > b.length) return complete ? false : null;
      const packed = b[i + 8];
      i += 9;
      if (packed & 0x80) i += 3 * (1 << ((packed & 0x07) + 1));
      if (i >= b.length) return complete ? false : null;
      i++; // LZW minimum code size
      const next = skipGifSubBlocks(b, i);
      if (next === null) return complete ? false : null;
      i = next;
    } else if (block === 0x21) {
      if (i >= b.length) return complete ? false : null;
      i++; // extension label
      const next = skipGifSubBlocks(b, i);
      if (next === null) return complete ? false : null;
      i = next;
    } else {
      return false; // malformed block
    }
  }
  return complete ? false : null;
}

/** Returns the index after the 0x00 terminator, or null when truncated/invalid. */
function skipGifSubBlocks(b: Uint8Array, i: number): number | null {
  while (i < b.length) {
    const size = b[i++];
    if (size === 0) return i;
    if (i + size > b.length) return null;
    i += size;
  }
  return null;
}

function isWebpSignature(b: Uint8Array): boolean {
  return (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  );
}

function isAnimatedWebp(b: Uint8Array, complete: boolean): boolean | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 12;

  while (i + 8 <= b.length) {
    const chunkId = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    const chunkSize = view.getUint32(i + 4, true);

    // VP8X flags byte: bit 1 (0x02) = animation. Still keep scanning when the
    // flag is clear in case a (non-conforming) encoder wrote an ANIM chunk.
    if (chunkId === 'VP8X' && i + 9 <= b.length && (b[i + 8] & 0x02) !== 0) {
      return true;
    }
    if (chunkId === 'ANIM') return true;

    const next = i + 8 + chunkSize + (chunkSize & 1);
    if (next <= i) return false; // malformed size — cannot walk further
    if (next > b.length) return complete ? false : null;
    i = next;
  }
  return complete ? false : null;
}

function isPngSignature(b: Uint8Array): boolean {
  return (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
  );
}

function isAnimatedPng(b: Uint8Array, complete: boolean): boolean | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;

  while (i + 8 <= b.length) {
    const len = view.getUint32(i, false);
    if (len > 0x7fffffff) return false;

    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (type === 'acTL') {
      // acTL payload: num_frames (u32) + num_plays (u32) — must be 8 bytes and
      // must appear before the first IDAT to be a valid APNG.
      if (len !== 8) return false;
      if (i + 12 > b.length) return complete ? false : null;
      return view.getUint32(i + 8, false) > 1;
    }
    if (type === 'IDAT') return false;

    const next = i + 12 + len;
    if (next <= i) return false;
    if (next > b.length) return complete ? false : null;
    i = next;
  }
  return complete ? false : null;
}
