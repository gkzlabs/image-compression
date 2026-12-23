/**
 * v1.6.0 — animated image detection (GIF87a/89a, animated WebP, APNG).
 */
import { describe, expect, it, vi } from 'vitest';
import { isAnimatedImage, isAnimatedImageBytes } from './image-header';

const enc = new TextEncoder();

function ascii(s: string): Uint8Array {
  return enc.encode(s);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function u32be(n: number): Uint8Array {
  return Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}
function u32le(n: number): Uint8Array {
  return Uint8Array.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
}

function blobOf(bytes: Uint8Array, type: string): Blob {
  return new Blob([bytes as BlobPart], { type });
}

const GIF_FRAME = Uint8Array.from([
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0x02, 0x02, 0x4c, 0x01, 0x00,
]);
const GIF_GCE = Uint8Array.from([0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00]);

/** Comment extension blocks carrying `totalPayloadBytes` bytes of 0x41. */
function gifCommentBlocks(totalPayloadBytes: number): Uint8Array {
  const fullChunks = Math.floor(totalPayloadBytes / 255);
  const remainder = totalPayloadBytes % 255;
  const size = 2 + fullChunks * 256 + (remainder > 0 ? remainder + 1 : 0) + 1;
  const out = new Uint8Array(size);
  let o = 0;
  out[o++] = 0x21;
  out[o++] = 0xfe;
  for (let i = 0; i < fullChunks; i++) {
    out[o++] = 255;
    out.fill(0x41, o, o + 255);
    o += 255;
  }
  if (remainder > 0) {
    out[o++] = remainder;
    out.fill(0x41, o, o + remainder);
    o += remainder;
  }
  out[o] = 0x00;
  return out;
}

function makeGifBytes(opts: {
  frames: number;
  withGct?: boolean;
  paddingBytesBetweenFrames?: number;
  trailingPaddingBytes?: number;
  version?: '87a' | '89a';
}): Uint8Array {
  const packed = opts.withGct ? 0x80 : 0x00;
  const gct = opts.withGct ? Uint8Array.from([0x00, 0x00, 0x00, 0xff, 0xff, 0xff]) : new Uint8Array(0);
  const parts: Uint8Array[] = [
    concat([
      ascii(`GIF${opts.version ?? '89a'}`),
      Uint8Array.from([0x01, 0x00, 0x01, 0x00, packed, 0x00, 0x00]),
      gct,
    ]),
  ];
  for (let f = 0; f < opts.frames; f++) {
    parts.push(GIF_GCE, GIF_FRAME);
    if (f === 0 && opts.paddingBytesBetweenFrames && opts.paddingBytesBetweenFrames > 0) {
      parts.push(gifCommentBlocks(opts.paddingBytesBetweenFrames));
    }
  }
  if (opts.trailingPaddingBytes) parts.push(gifCommentBlocks(opts.trailingPaddingBytes));
  parts.push(Uint8Array.from([0x3b]));
  return concat(parts);
}

function riffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length & 1 ? Uint8Array.from([0x00]) : new Uint8Array(0);
  return concat([ascii(fourCC), u32le(payload.length), payload, pad]);
}

function makeWebpBytes(chunks: Array<{ fourCC: string; payload: Uint8Array }>): Uint8Array {
  const body = concat(chunks.map((c) => riffChunk(c.fourCC, c.payload)));
  return concat([ascii('RIFF'), u32le(4 + body.length), ascii('WEBP'), body]);
}

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  return concat([u32be(data.length), ascii(type), data, Uint8Array.from([0, 0, 0, 0])]);
}

function makePngBytes(opts: {
  animated?: boolean;
  numFrames?: number;
  actlData?: Uint8Array;
  actlAfterIdat?: boolean;
  extraBeforeActl?: number;
}): Uint8Array {
  const ihdr = pngChunk('IHDR', new Uint8Array(13));
  const numFrames = opts.numFrames ?? 2;
  const actlPayload = opts.actlData ?? concat([u32be(numFrames), u32be(0)]);
  const actl = pngChunk('acTL', actlPayload);
  const idat = pngChunk('IDAT', Uint8Array.from([0x78, 0x9c, 0x03, 0x00]));
  const iend = pngChunk('IEND', new Uint8Array(0));
  const filler =
    opts.extraBeforeActl && opts.extraBeforeActl > 0
      ? pngChunk('tEXt', new Uint8Array(opts.extraBeforeActl).fill(0x41))
      : new Uint8Array(0);
  const chunks = opts.animated
    ? opts.actlAfterIdat
      ? [ihdr, idat, actl, iend]
      : [ihdr, filler, actl, idat, iend]
    : [ihdr, idat, iend];
  return concat([PNG_SIGNATURE, ...chunks]);
}

describe('isAnimatedImageBytes()', () => {
  describe('GIF', () => {
    it('distinguishes static and animated GIFs (with and without GCT)', () => {
      expect(isAnimatedImageBytes(makeGifBytes({ frames: 1 }))).toBe(false);
      expect(isAnimatedImageBytes(makeGifBytes({ frames: 2 }))).toBe(true);
      expect(isAnimatedImageBytes(makeGifBytes({ frames: 1, withGct: true }))).toBe(false);
      expect(isAnimatedImageBytes(makeGifBytes({ frames: 2, withGct: true }))).toBe(true);
      expect(isAnimatedImageBytes(makeGifBytes({ frames: 2, version: '87a' }))).toBe(true);
    });

    it('does not treat a GIF header missing the 87a/89a version as GIF', () => {
      const bogus = concat([ascii('GIFXXX'), Uint8Array.from([1, 0, 1, 0, 0, 0, 0, 0x3b])]);
      expect(isAnimatedImageBytes(bogus)).toBe(false);
    });

    it('returns null for a truncated prefix and false once complete', () => {
      const animated = makeGifBytes({ frames: 2 });
      const cut = animated.slice(0, 20); // inside the first image descriptor
      expect(isAnimatedImageBytes(cut, false)).toBeNull();
      expect(isAnimatedImageBytes(cut, true)).toBe(false);
    });

    it('returns false on an unknown block byte', () => {
      const bad = concat([ascii('GIF89a'), Uint8Array.from([1, 0, 1, 0, 0, 0, 0, 0x99])]);
      expect(isAnimatedImageBytes(bad)).toBe(false);
    });
  });

  describe('WebP', () => {
    it('detects static vs animated WebP via VP8X flag and ANIM chunk', () => {
      expect(
        isAnimatedImageBytes(
          makeWebpBytes([{ fourCC: 'VP8X', payload: Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }]),
        ),
      ).toBe(false);
      expect(
        isAnimatedImageBytes(
          makeWebpBytes([{ fourCC: 'VP8X', payload: Uint8Array.from([0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]) }]),
        ),
      ).toBe(true);
      expect(
        isAnimatedImageBytes(
          makeWebpBytes([
            { fourCC: 'JUNK', payload: Uint8Array.from([0x01, 0x02, 0x03]) },
            { fourCC: 'ANIM', payload: new Uint8Array(6) },
          ]),
        ),
      ).toBe(true);
    });

    it('returns null when the prefix cuts inside a chunk, false when complete', () => {
      const webp = makeWebpBytes([
        { fourCC: 'VP8X', payload: new Uint8Array(10) },
        { fourCC: 'ANIM', payload: new Uint8Array(6) },
      ]);
      const cut = webp.slice(0, 16); // inside the VP8X payload
      expect(isAnimatedImageBytes(cut, false)).toBeNull();
      expect(isAnimatedImageBytes(cut, true)).toBe(false);
    });

    it('handles malformed huge chunk sizes without looping', () => {
      const buf = new Uint8Array(24);
      buf.set([0x52, 0x49, 0x46, 0x46], 0);
      buf.set([0x57, 0x45, 0x42, 0x50], 8);
      buf.set([0x4a, 0x55, 0x4e, 0x4b], 12); // JUNK
      new DataView(buf.buffer).setUint32(16, 0xfffffff0, true);
      expect(isAnimatedImageBytes(buf)).toBe(false);
    });
  });

  describe('PNG / APNG', () => {
    it('validates APNG acTL placement, length, and num_frames > 1', () => {
      expect(isAnimatedImageBytes(makePngBytes({ animated: false }))).toBe(false);
      expect(isAnimatedImageBytes(makePngBytes({ animated: true }))).toBe(true);
      expect(isAnimatedImageBytes(makePngBytes({ animated: true, actlAfterIdat: true }))).toBe(false);
      expect(isAnimatedImageBytes(makePngBytes({ animated: true, numFrames: 1 }))).toBe(false);
      expect(isAnimatedImageBytes(makePngBytes({ animated: true, numFrames: 0 }))).toBe(false);
      expect(
        isAnimatedImageBytes(makePngBytes({ animated: true, actlData: Uint8Array.from([0, 0, 0, 2]) })),
      ).toBe(false);
    });

    it('returns null on a truncated APNG prefix', () => {
      const png = makePngBytes({ animated: true });
      const cut = png.slice(0, 12); // inside IHDR
      expect(isAnimatedImageBytes(cut, false)).toBeNull();
    });
  });

  it('returns false for unknown formats and handles tiny/empty buffers', () => {
    expect(isAnimatedImageBytes(new Uint8Array(0))).toBe(false);
    expect(isAnimatedImageBytes(Uint8Array.from([1, 2, 3]), false)).toBeNull();
    expect(isAnimatedImageBytes(ascii('not an image at all'))).toBe(false);
  });
});

describe('isAnimatedImage(file, preReadHead?)', () => {
  it('detects an animated GIF past the 64KB prefix (expands to the 2MB cap)', async () => {
    const large = blobOf(makeGifBytes({ frames: 2, paddingBytesBetweenFrames: 70_000 }), 'image/gif');
    expect(large.size).toBeGreaterThan(65_536);
    expect(await isAnimatedImage(large)).toBe(true);
  });

  it('caps the read at 2MB and reports an animation past the cap as static', async () => {
    const TWO_MB = 2 * 1024 * 1024;
    const delayed = blobOf(
      makeGifBytes({ frames: 2, paddingBytesBetweenFrames: TWO_MB + 1024 }),
      'image/gif',
    );
    const sliceSpy = vi.spyOn(delayed, 'slice');
    expect(await isAnimatedImage(delayed)).toBe(false);
    expect(sliceSpy).toHaveBeenNthCalledWith(1, 0, 65_536);
    expect(sliceSpy).toHaveBeenNthCalledWith(2, 0, TWO_MB);
  });

  it('detects a static small GIF without a second read', async () => {
    const gif = blobOf(makeGifBytes({ frames: 1 }), 'image/gif');
    const sliceSpy = vi.spyOn(gif, 'slice');
    expect(await isAnimatedImage(gif)).toBe(false);
    expect(sliceSpy).toHaveBeenCalledTimes(1);
  });

  it('reuses a valid preReadHead (no slice of its own)', async () => {
    const gif = blobOf(makeGifBytes({ frames: 2 }), 'image/gif');
    const head = new Uint8Array(await gif.arrayBuffer());
    const spy = vi.spyOn(gif, 'slice');
    expect(await isAnimatedImage(gif, head)).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it('ignores a preReadHead shorter than expected and reads the file itself', async () => {
    const gif = blobOf(makeGifBytes({ frames: 2 }), 'image/gif');
    const shortHead = new Uint8Array(await gif.arrayBuffer()).slice(0, 8);
    expect(await isAnimatedImage(gif, shortHead)).toBe(true);
  });

  it('expands the prefix for a large APNG whose acTL is beyond 64 KB', async () => {
    const png = blobOf(makePngBytes({ animated: true, extraBeforeActl: 70_000 }), 'image/png');
    expect(png.size).toBeGreaterThan(65_536);
    expect(await isAnimatedImage(png)).toBe(true);
  });

  it('expands the prefix for a large WebP whose ANIM chunk is beyond 64 KB', async () => {
    const webp = blobOf(
      makeWebpBytes([
        { fourCC: 'JUNK', payload: new Uint8Array(70_000).fill(0x41) },
        { fourCC: 'ANIM', payload: new Uint8Array(6) },
      ]),
      'image/webp',
    );
    expect(webp.size).toBeGreaterThan(65_536);
    expect(await isAnimatedImage(webp)).toBe(true);
  });

  it('returns false for a static PNG and for unknown containers', async () => {
    expect(await isAnimatedImage(blobOf(makePngBytes({ animated: false }), 'image/png'))).toBe(false);
    expect(await isAnimatedImage(blobOf(ascii('hello world hello world'), 'text/plain'))).toBe(false);
  });
});
