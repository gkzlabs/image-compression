/**
 * v1.6.0 — Canvas helpers shared by the main thread and the Worker.
 *
 * Realm-agnostic: every function works with OffscreenCanvas (Worker, modern
 * main thread) and HTMLCanvasElement (main-thread fallback), and the
 * display-p3 probe runs in whichever realm calls it (a Worker's OffscreenCanvas
 * support can differ from the page's HTMLCanvasElement support).
 *
 * Internal module — NOT exported from `src/index.ts`.
 */
import { CompressionError, type ColorSpace } from './types';

export type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;
export type Any2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface CreateCanvasOptions {
  /** 'html' forces `document.createElement('canvas')` (needs toBlob). */
  kind?: 'offscreen' | 'html';
  willReadFrequently?: boolean;
}

let p3Support: boolean | undefined;

function probeDisplayP3(): boolean {
  try {
    const canvas: AnyCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(1, 1)
        : document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const settings = { colorSpace: 'display-p3' } as CanvasRenderingContext2DSettings;
    const ctx = canvas.getContext('2d', settings) as Any2DContext | null;
    if (!ctx) return false;
    // Browsers that do not support the colorSpace member usually DO NOT throw:
    // they ignore it and return an sRGB context. getContextAttributes() tells
    // us what we actually got.
    const attrs =
      typeof (ctx as { getContextAttributes?: unknown }).getContextAttributes === 'function'
        ? (ctx as unknown as { getContextAttributes: () => CanvasRenderingContext2DSettings | null }).getContextAttributes()
        : null;
    return attrs?.colorSpace === 'display-p3';
  } catch {
    return false;
  }
}

/** Cached per realm: true when a 2D canvas context really comes back display-p3. */
export function supportsDisplayP3Canvas(): boolean {
  if (p3Support === undefined) p3Support = probeDisplayP3();
  return p3Support;
}

/** @internal Test hook — clears the cached probe result. */
export function resetDisplayP3ProbeForTests(): void {
  p3Support = undefined;
}

/**
 * Resolve the color space a compression will actually use: display-p3 only when
 * requested AND the current realm's canvas supports it, otherwise sRGB.
 */
export function resolveColorSpace(requested: ColorSpace | undefined): ColorSpace {
  return requested === 'display-p3' && supportsDisplayP3Canvas() ? 'display-p3' : 'srgb';
}

/**
 * Create a canvas + its 2D context at the requested color space. Callers must
 * null-check `ctx` (kept null-able to preserve the historical
 * "context unavailable" error paths).
 */
export function createCanvas2D(
  width: number,
  height: number,
  colorSpace: ColorSpace = 'srgb',
  opts: CreateCanvasOptions = {},
): { canvas: AnyCanvas; ctx: Any2DContext | null } {
  const useHtml = opts.kind === 'html' || typeof OffscreenCanvas === 'undefined';
  const canvas: AnyCanvas = useHtml
    ? document.createElement('canvas')
    : new OffscreenCanvas(width, height);
  canvas.width = width;
  canvas.height = height;
  const settings: CanvasRenderingContext2DSettings = { colorSpace };
  if (opts.willReadFrequently !== undefined) {
    (settings as { willReadFrequently?: boolean }).willReadFrequently = opts.willReadFrequently;
  }
  const ctx = canvas.getContext('2d', settings) as Any2DContext | null;
  return { canvas, ctx };
}

/**
 * Decode to an ImageBitmap, preserving the source pixels verbatim when the
 * target is display-p3 (`colorSpaceConversion: 'none'`).
 *
 * Limitation (documented in README): `'none'` performs no ICC conversion — the
 * source colors are assumed to already be in the requested space.
 */
export async function decodeImageBitmap(
  source: ImageBitmapSource,
  colorSpace: ColorSpace,
): Promise<ImageBitmap> {
  if (colorSpace === 'display-p3') {
    try {
      return await createImageBitmap(source, { colorSpaceConversion: 'none' });
    } catch {
      // Engine does not accept the option — fall through to the default decode.
    }
  }
  return createImageBitmap(source);
}

/** Output formats without an alpha channel (background fill applies to these). */
export const OPAQUE_MIME_TYPES: ReadonlySet<string> = new Set(['image/jpeg']);

/**
 * Validate a caller-supplied CSS color before it enters the pipeline.
 * Returns the value unchanged (validated) or throws
 * `CompressionError('INVALID_OPTIONS')`.
 *
 * Uses the canvas `fillStyle` setter as the parser: an invalid value is
 * silently ignored by the browser, so we probe with two sentinel values — a
 * valid color that happens to normalize to the first sentinel still passes the
 * second probe.
 */
export function validateBackgroundColor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CompressionError(
      'INVALID_OPTIONS',
      'Invalid backgroundColor: expected a CSS color string',
    );
  }
  let ctx: Any2DContext | null = null;
  try {
    ctx = createCanvas2D(1, 1, 'srgb').ctx;
  } catch {
    ctx = null;
  }
  // No canvas to probe with (non-browser test environment) — accept as-is.
  if (!ctx) return value;

  const isIgnored = (sentinel: string): boolean => {
    try {
      ctx.fillStyle = sentinel;
      ctx.fillStyle = value;
      return ctx.fillStyle === sentinel;
    } catch {
      return true;
    }
  };
  if (isIgnored('#010203') && isIgnored('#040506')) {
    throw new CompressionError(
      'INVALID_OPTIONS',
      `Invalid backgroundColor: "${value}" is not a valid CSS color`,
    );
  }
  return value;
}

/**
 * Fill the background for opaque output formats (JPEG) on the final encode
 * canvas. Resets any active transform so the fill covers the whole canvas.
 */
export function fillBackground(
  ctx: Any2DContext,
  width: number,
  height: number,
  mimeType: string,
  backgroundColor?: string,
): void {
  if (!backgroundColor || !OPAQUE_MIME_TYPES.has(mimeType)) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

/**
 * v1.6.2: Fill the background BEHIND already-drawn (and possibly sharpened)
 * pixels, opaque formats only. Uses `destination-over` so the alpha channel of
 * the sharpened image stays untouched while transparent pixels receive the
 * caller's background color — the same final composite as fill-then-draw for
 * unsharpened images, but sharpening never sees the background color (no halo
 * around transparent edges).
 */
export function fillBackgroundBehind(
  ctx: Any2DContext,
  width: number,
  height: number,
  mimeType: string,
  backgroundColor?: string,
): void {
  if (!backgroundColor || !OPAQUE_MIME_TYPES.has(mimeType)) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = backgroundColor;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

export interface SurfaceEncodeOptions {
  mimeType: string;
  colorSpace: ColorSpace;
  /** v1.3.3 unsharp-mask strength; applied once per dimension, before encoding. */
  sharpen?: number;
  /** v1.6.0 background composite (opaque formats only), applied behind pixels. */
  backgroundColor?: string;
}

export interface PreparedSurface<C extends AnyCanvas = AnyCanvas> {
  width: number;
  height: number;
  canvas: C;
}

/**
 * v1.6.2 — Reusable per-dimension encode surface for the target-size ladder.
 *
 * The binary search runs up to ~8 quality probes at the SAME (w, h). Preparing
 * the surface once per dimension (resize draw + sharpen + background composite)
 * and only calling `convertToBlob()` / `toBlob()` for each probe removes the
 * repeated canvas allocation and the repeated 5-canvas unsharp mask (the most
 * expensive part of a `maxSizeMB` compress).
 *
 * Chrome-149 safety: never calls `transferToImageBitmap()` on the cached
 * surface; probes run sequentially (ladder awaits each encode); the backing
 * store is released (`width = 0; height = 0`) on dimension change and in
 * `dispose()` so GPU texture memory is returned promptly.
 */
export class DimensionSurfaceCache<C extends AnyCanvas = AnyCanvas> {
  private current: PreparedSurface<C> | null = null;

  constructor(
    private readonly prepare: (
      width: number,
      height: number,
      opts: SurfaceEncodeOptions,
    ) => C,
    private readonly encode: (
      canvas: C,
      mimeType: string,
      quality: number,
    ) => Promise<Blob | null>,
  ) {}

  /** Prepare (if the dimension changed) then encode at `quality`. Never throws:
   *  a failed prepare/encode yields null, matching the ladder's old contract. */
  async encodeAt(
    width: number,
    height: number,
    quality: number,
    opts: SurfaceEncodeOptions,
  ): Promise<Blob | null> {
    try {
      if (!this.current || this.current.width !== width || this.current.height !== height) {
        this.releaseCurrent();
        const canvas = this.prepare(width, height, opts);
        this.current = { width, height, canvas };
      }
      return await this.encode(this.current.canvas, opts.mimeType, quality);
    } catch {
      return null;
    }
  }

  /** Release the cached surface. Idempotent — call from a finally block. */
  dispose(): void {
    this.releaseCurrent();
  }

  private releaseCurrent(): void {
    if (this.current) {
      try {
        this.current.canvas.width = 0;
        this.current.canvas.height = 0;
      } catch {
        // Detached / already-released canvas — nothing to free.
      }
      this.current = null;
    }
  }
}

/**
 * Fill the background (opaque formats only) then draw `source` 1:1 at
 * (0, 0, width, height).
 */
export function drawWithBackground(
  ctx: Any2DContext,
  source: CanvasImageSource,
  width: number,
  height: number,
  mimeType: string,
  backgroundColor?: string,
): void {
  fillBackground(ctx, width, height, mimeType, backgroundColor);
  ctx.drawImage(source, 0, 0, width, height);
}
