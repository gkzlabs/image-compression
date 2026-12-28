// @vitest-environment node
import { describe, expect, it } from 'vitest';

describe('SSR safety (Node, no Worker / navigator.gpu)', () => {
  it('imports the core entry without touching browser globals', async () => {
    expect(typeof (globalThis as { Worker?: unknown }).Worker).toBe('undefined');
    expect(typeof (globalThis as { navigator: { gpu?: unknown } }).navigator?.gpu).toBe('undefined');

    const core = await import('../index');
    expect(typeof core.ImageCompression).toBe('function');
    expect(typeof core.compress).toBe('function');
    expect(typeof core.findEncoderCodec).toBe('function');

    const svc = new core.ImageCompression();
    svc.dispose();
  });
});
