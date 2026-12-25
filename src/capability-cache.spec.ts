/**
 * v1.6.1 — module-level capability cache shared across ImageCompression instances.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { detect } = vi.hoisted(() => ({ detect: vi.fn() }));

vi.mock('./capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./capabilities')>();
  return { ...actual, detectCapabilities: detect };
});

import { ImageCompression, resetCapabilitiesCache } from './service';
import type { DeviceCapabilities } from './types';

const baseCaps: DeviceCapabilities = {
  hasWebCodecs: false,
  hasImageDecoder: false,
  hasVideoEncoder: false,
  hasOffscreenCanvas: false,
  hasWorker: false,
  hasCreateImageBitmap: false,
  hasCanvas2D: true,
  supportsHEIC: false,
  hardwareConcurrency: 4,
  deviceMemory: 0,
  saveData: false,
  effectiveType: '4g',
  tier: 'low',
};

beforeEach(() => {
  resetCapabilitiesCache();
  detect.mockReset();
  detect.mockResolvedValue({ ...baseCaps });
});

afterEach(() => {
  resetCapabilitiesCache();
  vi.restoreAllMocks();
});

describe('module-level capability cache (v1.6.1)', () => {
  it('shares detectCapabilities() across ImageCompression instances', async () => {
    const a = new ImageCompression();
    const b = new ImageCompression();
    const [ca, cb] = await Promise.all([a.getCapabilities(), b.getCapabilities()]);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(ca.tier).toBe('low');
    expect(cb.tier).toBe('low');
    a.dispose();
    b.dispose();
  });

  it('runs the worker capability probe once across instances', async () => {
    const probe = {
      getWorkerCapabilities: vi.fn().mockResolvedValue({
        hasOffscreenCanvas: true,
        hasWebCodecs: true,
        hasCreateImageBitmap: true,
      }),
      probeWorkerPath: vi.fn().mockResolvedValue(true),
    };
    const getWorker = vi
      .spyOn(
        ImageCompression.prototype as unknown as { createPooledWorker: () => unknown },
        'createPooledWorker',
      )
      .mockImplementation(() => ({proxy: probe, raw: {}, terminate: vi.fn()}));

    const a = new ImageCompression();
    const b = new ImageCompression();
    // The probe runs after capabilities are detected; set them directly.
    (a as unknown as { capabilities: DeviceCapabilities }).capabilities = {...baseCaps, tier: 'high'};
    (b as unknown as { capabilities: DeviceCapabilities }).capabilities = {...baseCaps, tier: 'high'};
    const first = await (
      a as unknown as { probeWorkerCapabilities: () => Promise<unknown> }
    ).probeWorkerCapabilities();
    const second = await (
      b as unknown as { probeWorkerCapabilities: () => Promise<unknown> }
    ).probeWorkerCapabilities();

    expect(first).toEqual({
      hasOffscreenCanvas: true,
      hasWebCodecs: true,
      hasCreateImageBitmap: true,
      roundtripOk: true,
    });
    expect(second).toEqual(first);
    expect(getWorker).toHaveBeenCalledTimes(1);
    expect(probe.getWorkerCapabilities).toHaveBeenCalledTimes(1);
    expect(probe.probeWorkerPath).toHaveBeenCalledTimes(1);
  });

  it('does not cache a null worker probe — later calls retry', async () => {
    const getWorker = vi
      .spyOn(
        ImageCompression.prototype as unknown as { createPooledWorker: () => unknown },
        'createPooledWorker',
      )
      .mockImplementation(() => {
        throw new Error('no worker in this environment');
      });
    const a = new ImageCompression();
    const b = new ImageCompression();
    (a as unknown as { capabilities: DeviceCapabilities }).capabilities = {...baseCaps};
    (b as unknown as { capabilities: DeviceCapabilities }).capabilities = {...baseCaps};
    await expect(
      (a as unknown as { probeWorkerCapabilities: () => Promise<unknown> }).probeWorkerCapabilities(),
    ).resolves.toBeNull();
    await expect(
      (b as unknown as { probeWorkerCapabilities: () => Promise<unknown> }).probeWorkerCapabilities(),
    ).resolves.toBeNull();
    expect(getWorker).toHaveBeenCalledTimes(2);
  });

  it('dedupes concurrent format probes across instances (v2.0.1 in-flight Promise)', async () => {
    const spy = vi.spyOn(OffscreenCanvas.prototype, 'convertToBlob');
    const a = new ImageCompression();
    const b = new ImageCompression();
    const [fa, fb] = await Promise.all([
      a.resolveOutputFormat('image/jpeg'),
      b.resolveOutputFormat('image/jpeg'),
    ]);
    expect(fa).toBe('image/jpeg');
    expect(fb).toBe('image/jpeg');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('resetCapabilitiesCache() forces a fresh detect on the next instance', async () => {
    const a = new ImageCompression();
    await a.getCapabilities();
    resetCapabilitiesCache();
    const b = new ImageCompression();
    await b.getCapabilities();
    expect(detect).toHaveBeenCalledTimes(2);
  });

  it('does not keep a rejected detection cached', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    detect.mockRejectedValueOnce(new Error('boom'));
    const a = new ImageCompression();
    const caps = await a.getCapabilities();
    expect(caps.tier).toBe('low');
    const b = new ImageCompression();
    await b.getCapabilities();
    expect(detect).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
