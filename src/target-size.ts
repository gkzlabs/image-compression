/**
 * Canvas-agnostic target-size ladder (binary-search quality + dimension
 * ladder).
 *
 * DEFINITION OBJECTIVE: this helper contains ZERO canvas/API usage — it only
 * orchestrates the re-encode iterations and delegates the actual draw+encode
 * to an `encodeAt` callback the CALLER supplies. That lets the same ladder
 * logic run in two very different contexts:
 *
 *   - Web Worker:   caller uses OffscreenCanvas + convertToBlob (no DOM).
 *   - Main thread / no-Worker devices: caller uses HTMLCanvasElement + toBlob.
 *
 * This is the "works on every device" guarantee: the ladder math is shared and
 * tested once; only the canvas adapter differs. If a device has no Worker it
 * falls back to the main-thread adapter exactly as before — never a hard
 * failure for old/limited devices.
 *
 * v1.4.0 adds a STRICT mode (`TargetSizeLadderOptions.strict`). The default
 * ladder gives up at quality 0.2 / 50% dimensions, which can leave the output
 * above the budget on very noisy input. Strict mode keeps going — quality down
 * to `minQuality`, dimensions down to `minDimension` px on the longest edge —
 * until the budget is actually met, under a hard bound on encode probes.
 * Non-strict runs probe the exact same (width, height, quality) sequence as
 * v1.3.x, so default behaviour is unchanged.
 *
 * @param source        Decoded bitmap to re-encode from (caller owns lifecycle,
 *                      this helper does NOT close it, and does not read it —
 *                      the `encodeAt` adapter closes over it).
 * @param sourceW       Source width (pre-ladder dimensions).
 * @param sourceH       Source height.
 * @param format        Target MIME type ('image/jpeg' | 'image/webp' | ...).
 * @param baseQuality   Caller's starting quality (e.g. 0.85); we NEVER raise it.
 * @param targetBytes   Size budget — the ladder tries to fit under this.
 * @param encodeAt      (w, h, quality) => Promise<Blob | null> adapter. The
 *                      caller implements this with its own canvas + encode API
 *                      (OffscreenCanvas.convertToBlob in a Worker,
 *                      HTMLCanvasElement.toBlob on the main thread).
 * @param opts          v1.4.0 ladder options (strict-mode floors). Omit for the
 *                      historical behaviour.
 * @returns The best `{ blob, width, height, quality, scale, met }` that fits,
 *          or the smallest achievable when the target is unreachable; null only
 *          if NO encode ever produced a blob.
 */

/** Quality floor of the default (non-strict) ladder. */
export const DEFAULT_TARGET_MIN_QUALITY = 0.2;
/** Quality floor of the strict ladder (used when `minQuality` is not given). */
export const STRICT_TARGET_MIN_QUALITY = 0.05;
/** Dimension floor (px, longest edge) of the strict ladder. */
export const DEFAULT_TARGET_MIN_DIMENSION = 64;
/**
 * Hard cap on `encodeAt` calls in strict mode. The default ladder is uncapped —
 * its probe sequence must stay identical to v1.3.x — while strict mode can walk
 * many more dimension steps, so it carries a bound instead of trusting the
 * floors alone.
 */
export const STRICT_MAX_LADDER_PROBES = 64;

/** Dimension scales of the default ladder (50% floor). */
const DEFAULT_DIM_LADDER = [1, 0.9, 0.8, 0.7, 0.6, 0.5];
/** Multiplier per extra dimension step in strict mode. */
const STRICT_DIM_STEP = 0.85;
/** Upper bound on strict dimension steps (keeps the ladder array sane). */
const MAX_STRICT_DIM_STEPS = 16;

export interface TargetSizeLadderOptions {
  /**
   * v1.4.0: keep shrinking past the default floors until the byte budget is
   * met — quality down to `minQuality`, dimensions down to `minDimension` px.
   * Default: false (identical to the pre-1.4.0 ladder).
   */
  strict?: boolean;
  /**
   * Lowest quality the binary search may probe. Default: 0.2, or 0.05 when
   * `strict` is set. Clamped to `baseQuality` (the ladder never raises quality)
   * and to a minimum of 0.01.
   */
  minQuality?: number;
  /**
   * Strict mode's dimension floor in px (longest edge). Default: 64.
   * Ignored unless `strict` is set. Clamped to a minimum of 8.
   */
  minDimension?: number;
}

export interface TargetSizeLadderResult {
  blob: Blob;
  width: number;
  height: number;
  /**
   * Quality of the returned encode. `undefined` for PNG (lossless — every
   * encoder ignores quality) and for ladder steps that produce no blob.
   */
  quality?: number;
  /** Dimension scale actually used (1 = original dimensions). */
  scale: number;
  /** True when `blob.size <= targetBytes`. */
  met: boolean;
}

function clampQuality(value: number, baseQuality: number): number {
  if (!Number.isFinite(value)) return Math.min(DEFAULT_TARGET_MIN_QUALITY, baseQuality);
  return Math.max(0.01, Math.min(value, baseQuality));
}

/**
 * Dimension ladder for this run. Non-strict returns the historical fixed
 * ladder; strict appends geometric steps until the longest edge reaches
 * `minDimension`, then pins a final step exactly on that floor.
 */
function dimLadderFor(
  sourceW: number,
  sourceH: number,
  strict: boolean,
  minDimension: number,
): number[] {
  const scales = [...DEFAULT_DIM_LADDER];
  if (!strict) return scales;

  const longest = Math.max(sourceW, sourceH);
  if (!Number.isFinite(longest) || longest <= 0) return scales;
  const floor = Math.max(8, minDimension);

  let scale = scales[scales.length - 1];
  for (let i = 0; i < MAX_STRICT_DIM_STEPS; i++) {
    scale *= STRICT_DIM_STEP;
    if (Math.max(1, Math.round(longest * scale)) < floor) break;
    scales.push(Math.round(scale * 1000) / 1000);
  }
  // Pin the last step on the documented floor: the geometric walk rarely lands
  // exactly on it, and strict mode should always get the chance to reach its
  // own floor before giving up.
  if (Math.max(1, Math.round(longest * scales[scales.length - 1])) > floor) {
    scales.push(Math.round((floor / longest) * 1000) / 1000);
  }
  return scales;
}

/** v1.6.3: empirical log-linear slope for JPEG/WebP (halving bytes ≈ −0.30q). */
export const DEFAULT_LOG_SLOPE = 2.3;
/** Guardrail: bracketed secant moves at least 15% and at most 85% of the bracket. */
export const SECANT_CLAMP_MIN = 0.15;
export const SECANT_CLAMP_MAX = 0.85;
/** Stop optimizing once a fitting probe uses at least 95% of targetBytes. */
export const EARLY_EXIT_FILL_RATIO = 0.95;
/** Bracket narrower than this is not worth another encode. */
export const QUALITY_EPSILON = 0.02;

/** A probed quality with its encoded result. */
export interface QualityProbePoint {
  q: number;
  bytes: number;
  blob: Blob;
}

/**
 * v1.6.3 — Estimate the next quality to probe inside [lo, hi].
 *
 * 1. Both bracket points available → log-linear secant in ln(bytes), clamped
 *    to [0.15, 0.85] so every round narrows the bracket by ≥15% (never slower
 *    than bisection). Invalid bracketing (non-monotonic / zero bytes) → mid.
 * 2. Only the failing high point available → log-ratio first guess from the
 *    empirical slope; lands at/below lo + 0.03 → jump directly to lo as a
 *    fast-fail probe.
 * 3. No usable point → bisection midpoint.
 *
 * Exported as @internal (not re-exported from index.ts) for direct unit tests.
 */
export function estimateNextQuality(
  lo: number,
  hi: number,
  targetBytes: number,
  loPoint?: { q: number; bytes: number },
  hiPoint?: { q: number; bytes: number },
): number {
  const mid = (lo + hi) / 2;

  if (loPoint && hiPoint) {
    if (
      loPoint.bytes > 0 &&
      hiPoint.bytes > loPoint.bytes &&
      targetBytes > loPoint.bytes &&
      targetBytes < hiPoint.bytes
    ) {
      const lnTarget = Math.log(targetBytes);
      const lnLo = Math.log(loPoint.bytes);
      const lnHi = Math.log(hiPoint.bytes);
      const rawT = (lnTarget - lnLo) / (lnHi - lnLo);
      if (Number.isFinite(rawT)) {
        const t = Math.min(SECANT_CLAMP_MAX, Math.max(SECANT_CLAMP_MIN, rawT));
        return lo + t * (hi - lo);
      }
    }
    return mid;
  }

  if (hiPoint && hiPoint.bytes > 0 && targetBytes > 0 && hiPoint.bytes > targetBytes) {
    const delta = Math.log(targetBytes / hiPoint.bytes) / DEFAULT_LOG_SLOPE;
    const guess = hiPoint.q + delta;
    if (guess <= lo + 0.03) return lo;
    return Math.min(hi - QUALITY_EPSILON, Math.max(lo, guess));
  }

  return mid;
}

/**
 * Search-internal proposal: same log-linear secant as estimateNextQuality but
 * WITHOUT the 0.15/0.85 clamp when both bracket points are valid. A target
 * close to the fitting probe (rawT ≈ 0.05) would otherwise be clamped into a
 * coarse jump that overshoots and wastes the remaining probes; the raw secant
 * lands on the near-target quality in one round. Still bounded by maxProbes
 * and never leaves (lo, hi).
 */
function proposeSearchQuality(
  lo: number,
  hi: number,
  targetBytes: number,
  loPoint?: QualityProbePoint,
  hiPoint?: QualityProbePoint,
): number {
  if (
    loPoint &&
    hiPoint &&
    loPoint.bytes > 0 &&
    hiPoint.bytes > loPoint.bytes &&
    targetBytes > loPoint.bytes &&
    targetBytes < hiPoint.bytes
  ) {
    const rawT =
      (Math.log(targetBytes) - Math.log(loPoint.bytes)) /
      (Math.log(hiPoint.bytes) - Math.log(loPoint.bytes));
    if (Number.isFinite(rawT) && rawT > 0.02 && rawT < 0.98) {
      const q = lo + rawT * (hi - lo);
      if (q > lo && q < hi) return q;
    }
  }
  return estimateNextQuality(lo, hi, targetBytes, loPoint, hiPoint);
}

/**
 * v1.6.3 — Find the highest quality in [minQ, baseQ] whose encode fits
 * `targetBytes`, using log-ratio first guess → bracketed log-linear secant →
 * early-exit band (≥95% fill). At most `maxProbes` encodes (default 6,
 * including the base-quality probe; the previous binary search spent up to 8).
 *
 * Returns null when no fitting quality exists at this dimension (caller then
 * moves to the next dimension step). Exported as @internal for unit tests.
 */
export async function searchQualityAtDimension(
  encode: (q: number) => Promise<Blob | null>,
  targetBytes: number,
  minQ: number,
  baseQ: number,
  maxProbes = 6,
  initialBase?: Blob,
): Promise<QualityProbePoint | null> {
  // v2.0.1 perf: the caller may already have encoded the base quality for the
  // same pixels (the worker's initial encode) — reuse it as probe #1 instead
  // of encoding the identical frame twice.
  const baseBlob = initialBase ?? (await encode(baseQ));
  if (!baseBlob) return null;
  if (baseBlob.size <= targetBytes) {
    return { q: baseQ, bytes: baseBlob.size, blob: baseBlob };
  }

  let lo = minQ;
  let hi = baseQ;
  let loPoint: QualityProbePoint | undefined;
  let hiPoint: QualityProbePoint = { q: baseQ, bytes: baseBlob.size, blob: baseBlob };
  let best: QualityProbePoint | null = null;

  for (let step = 1; step < maxProbes; step++) {
    if (hi - lo < QUALITY_EPSILON) break;

    // If nothing has fit by the final allowed probe, guarantee one last
    // check at the floor (mirrors the old binary-search floor probe) — most
    // encoders that can fit this dimension at all fit at minQ.
    const isLast = step === maxProbes - 1;
    const q =
      isLast && best === null
        ? minQ
        : isLast
          ? // Final probe: bisection is the safest way to land inside the
            // remaining bracket when the secant kept overshooting a steep
            // encoder curve (e.g. JPEG quality near the low end).
            (lo + hi) / 2
          : proposeSearchQuality(lo, hi, targetBytes, loPoint, hiPoint);
    const blob = await encode(q);
    if (!blob) break;
    const point: QualityProbePoint = { q, bytes: blob.size, blob };

    if (point.bytes <= targetBytes) {
      if (!best || point.q > best.q) best = point;
      lo = q;
      loPoint = point;
      if (point.bytes >= targetBytes * EARLY_EXIT_FILL_RATIO) break;
    } else {
      if (q <= minQ + 1e-6) return null;
      hi = q;
      hiPoint = point;
    }
  }

  return best;
}

export async function shrinkToTargetSize(
  source: ImageBitmap,
  sourceW: number,
  sourceH: number,
  format: string,
  baseQuality: number,
  targetBytes: number,
  encodeAt: (w: number, h: number, q: number) => Promise<Blob | null>,
  opts: TargetSizeLadderOptions = {},
  /** v2.0.1 perf: blob already encoded at (source dims, baseQuality) — reused as the first probe. */
  initialBase?: Blob,
): Promise<TargetSizeLadderResult | null> {
  // PNG is lossless — quality is ignored by every encoder. Dimension ladder only.
  const usesBinarySearch = format !== 'image/png';
  const strict = opts.strict === true;
  const dimLadder = dimLadderFor(
    sourceW,
    sourceH,
    strict,
    opts.minDimension ?? DEFAULT_TARGET_MIN_DIMENSION,
  );
  const floor = clampQuality(
    opts.minQuality ?? (strict ? STRICT_TARGET_MIN_QUALITY : DEFAULT_TARGET_MIN_QUALITY),
    baseQuality,
  );

  let probes = 0;
  const budget = strict ? STRICT_MAX_LADDER_PROBES : Number.POSITIVE_INFINITY;
  /** Probe wrapper — enforces the strict-mode encode budget. */
  const run = async (w: number, h: number, q: number): Promise<Blob | null> => {
    if (probes >= budget) return null;
    probes++;
    return encodeAt(w, h, q);
  };

  const scaleOf = (w: number) => Math.round((w / sourceW) * 1000) / 1000;
  let best: TargetSizeLadderResult | null = null;
  /** Record a candidate as "smallest so far" (never a bigger blob than best). */
  const consider = (blob: Blob | null, w: number, h: number, quality?: number): void => {
    if (!blob || (best && blob.size >= best.blob.size)) return;
    best = {
      blob,
      width: w,
      height: h,
      quality,
      scale: scaleOf(w),
      met: blob.size <= targetBytes,
    };
  };

  let initialProbe = initialBase;
  for (const dimScale of dimLadder) {
    const w = Math.max(1, Math.round(sourceW * dimScale));
    const h = Math.max(1, Math.round(sourceH * dimScale));
    // The pre-encoded blob is only valid for the first ladder step (full
    // dimensions at baseQuality); later dimensions must encode fresh.
    const reuse = initialProbe;
    initialProbe = undefined;

    // PNG: single encode at this dim (quality ignored).
    if (!usesBinarySearch) {
      const blob = reuse ?? (await run(w, h, 0.92));
      if (blob) {
        consider(blob, w, h);
        if (blob.size <= targetBytes) return best;
      }
      continue;
    }

    // v1.6.3: log-ratio first guess → bracketed log-linear secant → early-exit
    // band (≤6 probes incl. caller quality; old binary search spent up to 8).
    // v2.0.1: if the reused initialBase is already too big, count it as failed
    // candidate too — parity with the previous baseQuality-probe behavior.
    let lowestFailed: { blob: Blob; q: number } | null =
      reuse && reuse.size > targetBytes ? { blob: reuse, q: baseQuality } : null;
    const hit = await searchQualityAtDimension(
      async (q) => {
        const blob = await run(w, h, q);
        if (blob && blob.size > targetBytes) {
          if (!lowestFailed || blob.size < lowestFailed.blob.size) {
            lowestFailed = { blob, q };
          }
        }
        return blob;
      },
      targetBytes,
      floor,
      baseQuality,
      6,
      reuse,
    );

    if (hit) {
      // Highest fitting quality at this dim wins — the size ladder only steps
      // down when NO quality fits here.
      return {
        blob: hit.blob,
        width: w,
        height: h,
        quality: hit.q,
        scale: scaleOf(w),
        met: true,
      };
    }

    // Guard: if even q=floor doesn't fit, dims must shrink — record the
    // smallest failed probe from this dim then move to the next dim scale.
    if (lowestFailed) {
      const failed = lowestFailed as { blob: Blob; q: number };
      consider(failed.blob, w, h, failed.q);
    }
    continue;
  }

  return best;
}
