// @vitest-environment node
import { describe, expect, it } from 'vitest';

describe('SSR safety (Node, no Worker / navigator.gpu)', () => {
  it('imports the core entry and adapter without touching browser globals', async () => {
    expect(typeof (globalThis as { Worker?: unknown }).Worker).toBe('undefined');
    expect(typeof (globalThis.navigator as { gpu?: unknown } | undefined)?.gpu).toBe('undefined');

    const core = await import('../index');
    expect(typeof core.ImageCompression).toBe('function');
    expect(typeof core.compress).toBe('function');
    expect(typeof core.findEncoderCodec).toBe('function');

    const svc = new core.ImageCompression();
    svc.dispose();

    const adapter = await import('./gkzlabs');
    const gkz = await adapter.createGkzCodecs({
      avif: false,
      png: false,
      jpeg: false,
      webgpu: true,
    });
    expect(gkz.codecs).toEqual([]);
    expect(gkz.accelerator?.available ?? false).toBe(false);
    gkz.dispose();
  });
});
