import { describe, expect, it, vi } from 'vitest';
import { wrap } from '../rpc';
import { ImageCompression } from '../service';
import { toPictureSet } from '../picture';
import type { ImageEncoderCodec, WorkerCodecDescriptor } from './registry';
import {
  prepareWorkerDescriptor,
  resetWorkerDescriptorCompileCache,
  withoutWasmModule,
} from './worker-descriptor';

interface FakeWorker {
  postMessage: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
}

function fakeWorker(): FakeWorker {
  return {postMessage: vi.fn(), addEventListener: vi.fn()};
}

describe('v2.1.0 worker protocol guards', () => {
  it('transfers full typed-array buffers zero-copy, never partial subarray views', () => {
    const fake = fakeWorker();
    const proxy = wrap<{runCodec: (d: unknown, args: unknown) => Promise<unknown>}>(
      fake as unknown as Worker,
    );
    const full = new Uint8Array([1, 2, 3, 4]);
    void proxy.runCodec({}, {rgba: full}).catch(() => {});
    expect(fake.postMessage.mock.calls[0][1]).toEqual([full.buffer]);

    const base = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const partial = base.subarray(2, 6);
    void proxy.runCodec({}, {rgba: partial}).catch(() => {});
    const second = fake.postMessage.mock.calls[1];
    expect(second[1]).toBeUndefined(); // partial view is cloned, not transferred
    expect(base.byteLength).toBe(8); // source buffer not detached
    expect(second[0].args[1].rgba).toBe(partial);
  });

  it('resolve/compile guards: rejects blob:/data: URLs and compiles once per URL', async () => {
    await expect(
      prepareWorkerDescriptor({
        id: 'bad:blob',
        kind: 'encoder',
        mimeTypes: ['image/jpeg'],
        glueUrl: 'data:text/javascript,export default 1',
        entryExport: 'x',
      }),
    ).rejects.toThrow(/blob:\/data:/);
    resetWorkerDescriptorCompileCache();
    const origin = typeof location !== 'undefined' ? location.origin : 'https://example.com';
    const descriptor: WorkerCodecDescriptor = {
      id: 'absolute:test',
      kind: 'encoder',
      mimeTypes: ['image/jpeg'],
      glueUrl: `${origin}/glue.js`,
      wasmUrl: `${origin}/codec.wasm`,
      entryExport: 'encode',
      wasmModule: {} as WebAssembly.Module,
    };
    const prepared = await prepareWorkerDescriptor(descriptor);
    expect(prepared.glueUrl).toBe(`${origin}/glue.js`);
    expect(prepared.wasmUrl).toBe(`${origin}/codec.wasm`);
    await expect(
      prepareWorkerDescriptor({...descriptor, id: 'cross:origin', glueUrl: 'https://example.com/glue.js'}),
    ).rejects.toThrow(/same-origin/);
  });

  it('withoutWasmModule keeps wasmUrl for DataCloneError fallback', () => {
    const descriptor: WorkerCodecDescriptor = {
      id: 'd',
      kind: 'encoder',
      mimeTypes: ['image/jpeg'],
      glueUrl: 'https://example.com/glue.js',
      wasmUrl: 'https://example.com/codec.wasm',
      wasmModule: {} as WebAssembly.Module,
      entryExport: 'encode',
      defaultOptions: {quality: 80},
    };
    const stripped = withoutWasmModule(descriptor);
    expect(stripped.wasmModule).toBeUndefined();
    expect(stripped.wasmUrl).toBe('https://example.com/codec.wasm');
    expect((stripped as unknown as Record<string, unknown>)['wasm']).toBeUndefined();
  });

  it('hydrateCodec re-registers on a new worker incarnation and falls back on DataCloneError', async () => {
    const svc = new ImageCompression();
    try {
      const descriptor: WorkerCodecDescriptor = {
        id: 'hydrate:codec',
        kind: 'encoder',
        mimeTypes: ['image/jpeg'],
        glueUrl: 'https://example.com/glue.js',
        wasmUrl: 'https://example.com/codec.wasm',
        wasmModule: {} as WebAssembly.Module,
        entryExport: 'encode',
      };
      const registerCodec = vi.fn(async () => true);
      const client1 = {hydrated: new Set<string>(), proxy: {registerCodec}};
      const hydrate = (
        svc as unknown as {
          hydrateCodec(client: unknown, d: WorkerCodecDescriptor): Promise<WorkerCodecDescriptor>;
        }
      ).hydrateCodec.bind(svc);

      const first = await hydrate(client1, descriptor);
      expect(registerCodec).toHaveBeenCalledTimes(1);
      expect(first.wasmModule).toBeUndefined();
      await hydrate(client1, descriptor);
      expect(registerCodec).toHaveBeenCalledTimes(1); // cached in this worker

      // New worker incarnation after idle teardown → hydrate again.
      const client2 = {hydrated: new Set<string>(), proxy: {registerCodec}};
      await hydrate(client2, descriptor);
      expect(registerCodec).toHaveBeenCalledTimes(2);

      // DataCloneError: retry without wasmModule, keep wasmUrl.
      let attempts: WorkerCodecDescriptor[] = [];
      const fallbackClient = {
        hydrated: new Set<string>(),
        proxy: {
          registerCodec: vi.fn(async (d: WorkerCodecDescriptor) => {
            attempts.push(d);
            if (d.wasmModule) {
              const err = new Error('could not clone');
              err.name = 'DataCloneError';
              throw err;
            }
            return true;
          }),
        },
      };
      const fallbackDescriptor: WorkerCodecDescriptor = {...descriptor, id: 'hydrate:fallback'};
      const result = await hydrate(fallbackClient, fallbackDescriptor);
      expect(attempts).toHaveLength(2);
      expect(attempts[1].wasmModule).toBeUndefined();
      expect(attempts[1].wasmUrl).toBe('https://example.com/codec.wasm');
      expect(result.wasmUrl).toBe('https://example.com/codec.wasm');
    } finally {
      svc.dispose();
    }
  });

  it('toPictureSet produces an AVIF <source> when a custom AVIF encoder is registered', async () => {
    const avif: ImageEncoderCodec = {
      id: 'picture-avif',
      mimeType: 'image/avif',
      execution: 'main',
      encode: async () => new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]),
    };
    const canvas = new OffscreenCanvas(4, 4);
    const ctx = canvas.getContext('2d');
    ctx!.fillStyle = '#ff0000';
    ctx!.fillRect(0, 0, 4, 4);
    const jpg = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.9});
    const file = new File([jpg], 'pic.jpg', {type: 'image/jpeg'});
    const svc = new ImageCompression();
    try {
      const set = await toPictureSet(
        file,
        {format: 'image/jpeg', codecs: [avif], forcePath: 'codec-main'},
        svc,
      );
      expect(set.sources.some((s) => s.type === 'image/avif')).toBe(true);
      expect(set.html).toContain('type="image/avif"');
      set.revoke();
    } finally {
      svc.dispose();
    }
  });
});
