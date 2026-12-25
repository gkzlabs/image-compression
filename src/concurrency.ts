/**
 * Shared batch-concurrency resolver (v2.0.1).
 *
 * Used by `compressAll()`, `compressAllSettled()` and `compressAll$()` so every
 * batch API treats missing, invalid and non-finite-looking bounds the same way:
 * - missing / NaN / non-number → default 2 (clamped to total)
 * - 0 / negative → unlimited (clamped to total)
 * - positive fractional → floor, minimum 1
 * - Infinity → unlimited (clamped to total)
 */
export function resolveConcurrency(
  maxConcurrency: number | undefined | null,
  total: number,
): number {
  if (total === 0) return 0;
  if (typeof maxConcurrency !== 'number' || Number.isNaN(maxConcurrency)) {
    return Math.min(2, total);
  }
  if (maxConcurrency <= 0) return total;
  return Math.min(Math.max(1, Math.floor(maxConcurrency)), total);
}
