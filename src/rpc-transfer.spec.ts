/**
 * v1.6.3 — rpc.ts transfer-list support for ImageBitmap arguments.
 */
import { describe, expect, it, vi } from 'vitest';
import { wrap } from './rpc';

function fakeWorker() {
  const calls: Array<{ msg: { id: number; method: string; args: unknown[] }; transfer?: Transferable[] }> = [];
  const worker = {
    postMessage(msg: { id: number; method: string; args: unknown[] }, transfer?: Transferable[]) {
      calls.push({ msg, transfer });
    },
    onmessage: null,
    addEventListener: vi.fn(),
    terminate: vi.fn(),
  } as unknown as Worker;
  return { worker, calls };
}

describe('rpc transferables (ImageBitmap)', () => {
  it('posts an ImageBitmap-like arg in the transfer list (zero-copy)', () => {
    const { worker, calls } = fakeWorker();
    const proxy = wrap<{ compress: (...args: unknown[]) => Promise<unknown> }>(worker);
    const bitmap = { width: 2, height: 2, close: () => {} };
    void proxy.compress('file', { quality: 0.8 }, undefined, bitmap).catch(() => {});

    expect(calls).toHaveLength(1);
    expect(calls[0].transfer).toEqual([bitmap]);
    expect(calls[0].msg.args[3]).toBe(bitmap);
    expect(calls[0].msg.args[1]).toEqual({ quality: 0.8 });
  });

  it('keeps the single-argument postMessage when there is nothing to transfer', () => {
    const { worker, calls } = fakeWorker();
    const proxy = wrap<{ ping: () => Promise<unknown> }>(worker);
    void proxy.ping().catch(() => {});
    expect(calls).toHaveLength(1);
    expect(calls[0].transfer).toBeUndefined();
  });
});
