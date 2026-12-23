/**
 * v1.6.3 — log-ratio first guess + bracketed log-linear secant quality search.
 * Unit tests for `estimateNextQuality` and `searchQualityAtDimension`
 * (@internal exports from ./target-size; not part of the public index).
 */
import { describe, expect, it, vi } from 'vitest';
import { estimateNextQuality, searchQualityAtDimension } from './target-size';

/** สร้าง mock Blob ที่มีขนาดตามต้องการโดยไม่ต้อง allocate buffer จริง */
function mockBlob(size: number): Blob {
  return { size, type: 'image/jpeg' } as unknown as Blob;
}

/**
 * จำลอง JPEG/WebP encoder แบบ log-linear: bytes(q) = baseBytes * exp(k * (q - 0.85))
 */
function createLogLinearEncoder(baseBytesAt085: number, slope = 2.3) {
  return vi.fn(async (q: number) => {
    const bytes = Math.max(1, Math.round(baseBytesAt085 * Math.exp(slope * (q - 0.85))));
    return mockBlob(bytes);
  });
}

describe('estimateNextQuality', () => {
  it('falls back to midpoint when no probe points are provided', () => {
    expect(estimateNextQuality(0.2, 0.8, 100_000)).toBeCloseTo(0.5, 6);
  });

  it('uses log-ratio first guess when only hiPoint is available', () => {
    // baseQ = 0.85, bytes = 200KB, target = 100KB -> delta = ln(0.5) / 2.3 ≈ -0.3013 -> q ≈ 0.5487
    const q = estimateNextQuality(0.1, 0.85, 100_000, undefined, {
      q: 0.85,
      bytes: 200_000,
    });
    expect(q).toBeCloseTo(0.85 + Math.log(0.5) / 2.3, 4);
  });

  it('jumps directly to lo (fast-fail probe) when log-ratio guess lands near or below lo', () => {
    // target เล็กกว่า hiPoint มาก -> guess ตกต่ำกว่า lo + 0.03 -> ควรคืน lo ตรง ๆ
    const q = estimateNextQuality(0.4, 0.85, 20_000, undefined, {
      q: 0.85,
      bytes: 500_000,
    });
    expect(q).toBe(0.4);
  });

  it('uses bracketed log-linear secant when both loPoint and hiPoint bracket targetBytes', () => {
    const lo = 0.2;
    const hi = 0.8;
    const loBytes = 50_000;
    const hiBytes = 200_000;
    const target = 100_000; // ln(100k) อยู่กึ่งกลางระหว่าง ln(50k) กับ ln(200k) พอดี (t = 0.5)

    const q = estimateNextQuality(
      lo,
      hi,
      target,
      { q: lo, bytes: loBytes },
      { q: hi, bytes: hiBytes },
    );
    expect(q).toBeCloseTo(0.5, 5);
  });

  it('clamps secant interpolation to [0.15, 0.85] so bracket always shrinks', () => {
    // target ชิด loBytes มาก -> rawT เข้าใกล้ 0 แต่ต้องถูก clamp ที่ 0.15
    const qLow = estimateNextQuality(
      0.2,
      0.8,
      50_100,
      { q: 0.2, bytes: 50_000 },
      { q: 0.8, bytes: 500_000 },
    );
    expect(qLow).toBeCloseTo(0.2 + 0.15 * 0.6, 5);

    // target ชิด hiBytes มาก -> rawT เข้าใกล้ 1 แต่ต้องถูก clamp ที่ 0.85
    const qHigh = estimateNextQuality(
      0.2,
      0.8,
      499_000,
      { q: 0.2, bytes: 50_000 },
      { q: 0.8, bytes: 500_000 },
    );
    expect(qHigh).toBeCloseTo(0.2 + 0.85 * 0.6, 5);
  });

  it('falls back to midpoint on non-monotonic or zero-byte readings', () => {
    // hiPoint.bytes <= loPoint.bytes (non-monotonic)
    expect(
      estimateNextQuality(
        0.2,
        0.8,
        100_000,
        { q: 0.2, bytes: 150_000 },
        { q: 0.8, bytes: 120_000 },
      ),
    ).toBeCloseTo(0.5, 6);

    // zero-byte reading
    expect(
      estimateNextQuality(
        0.2,
        0.8,
        100_000,
        { q: 0.2, bytes: 0 },
        { q: 0.8, bytes: 200_000 },
      ),
    ).toBeCloseTo(0.5, 6);
  });
});

describe('searchQualityAtDimension', () => {
  it('returns immediately on probe 1 when baseQuality already fits targetBytes', async () => {
    const encode = createLogLinearEncoder(80_000);
    const res = await searchQualityAtDimension(encode, 100_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.q).toBe(0.85);
    expect(res!.bytes).toBeLessThanOrEqual(100_000);
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it('converges in 2-3 probes on a realistic log-linear curve (early-exit >= 95%)', async () => {
    // baseQ=0.85 ได้ 300KB, target=120KB, slope ใกล้เคียงค่า default (2.3)
    const encode = createLogLinearEncoder(300_000, 2.3);
    const res = await searchQualityAtDimension(encode, 120_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.bytes).toBeLessThanOrEqual(120_000);
    expect(res!.bytes).toBeGreaterThanOrEqual(120_000 * 0.95);
    // Probe 1 (baseQ) + Probe 2 (log-ratio guess ที่แม่นพอเข้า early-exit ทันที)
    expect(encode.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('converges within 3-4 probes even when actual encoder slope differs from default', async () => {
    // slope จริง = 3.5 (ชันกว่า default 2.3) -> Probe 2 จะ undershoot แล้ว Probe 3 Secant ดึงกลับเข้าเป้า
    const encode = createLogLinearEncoder(350_000, 3.5);
    const res = await searchQualityAtDimension(encode, 120_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.bytes).toBeLessThanOrEqual(120_000);
    expect(res!.bytes).toBeGreaterThanOrEqual(120_000 * 0.9);
    expect(encode.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('fast-fails in 2 probes and returns null when minQ still exceeds targetBytes', async () => {
    // ที่ minQ=0.4 ขนาดยัง ~178KB > target 50KB -> Probe 2 กระโดดไป minQ=0.4 แล้วคืน null ทันที
    const encode = createLogLinearEncoder(500_000, 2.3);
    const res = await searchQualityAtDimension(encode, 50_000, 0.4, 0.85, 6);

    expect(res).toBeNull();
    expect(encode).toHaveBeenCalledTimes(2);
    expect(encode.mock.calls[0][0]).toBe(0.85);
    expect(encode.mock.calls[1][0]).toBe(0.4);
  });

  it('stops early as soon as a probe hits the >= 95% targetBytes fill band', async () => {
    const encode = vi.fn(async (q: number) => {
      if (q === 0.85) return mockBlob(200_000); // Probe 1 เกินงบ
      // Probe 2 คืน 96KB ซึ่งอยู่ในช่วง [95KB, 100KB] -> ควรหยุดทันทีไม่ยิง Probe 3
      return mockBlob(96_000);
    });

    const res = await searchQualityAtDimension(encode, 100_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.bytes).toBe(96_000);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it('handles non-monotonic encoder safely without hanging and respects maxProbes', async () => {
    // จำลอง encoder ที่ผลลัพธ์แกว่งขึ้นลงไม่เรียงตาม quality
    const encode = vi.fn(async (q: number) => {
      if (q >= 0.8) return mockBlob(200_000);
      if (q >= 0.5) return mockBlob(80_000); // ผ่านงบ
      if (q >= 0.3) return mockBlob(140_000); // non-monotonic: q ต่ำกว่าแต่ไฟล์ใหญ่กว่า
      return mockBlob(70_000);
    });

    const res = await searchQualityAtDimension(encode, 100_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.bytes).toBeLessThanOrEqual(100_000);
    expect(encode.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('returns the highest-quality passing probe across all steps', async () => {
    // จำลอง step function ที่ไม่เข้า early-exit (< 95%) แต่ต้องเลือก q สูงสุดที่ผ่านงบ
    const encode = vi.fn(async (q: number) => {
      if (q > 0.6) return mockBlob(150_000);
      return mockBlob(85_000); // 85% < 95% -> วิ่งต่อจนแคบกว่า epsilon หรือครบ maxProbes
    });

    const res = await searchQualityAtDimension(encode, 100_000, 0.1, 0.85, 6);

    expect(res).not.toBeNull();
    expect(res!.q).toBeLessThanOrEqual(0.6);
    expect(res!.q).toBeGreaterThan(0.5);
    expect(encode.mock.calls.length).toBeLessThanOrEqual(6);
  });
});
