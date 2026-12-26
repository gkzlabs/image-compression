import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import '../worker';
import type { WorkerCodecDescriptor } from './registry';

interface RpcReply {
  id: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
  __event?: boolean;
  event?: unknown;
}

let nextId = 1;
let captured: RpcReply[] = [];
let originalPostMessage: unknown;

beforeEach(() => {
  captured = [];
  originalPostMessage = (globalThis as { postMessage?: unknown }).postMessage;
  (globalThis as { postMessage?: unknown }).postMessage = (msg: RpcReply) => {
    captured.push(msg);
  };
});

afterEach(() => {
  (globalThis as { postMessage?: unknown }).postMessage = originalPostMessage;
  (globalThis as { __codecCalls?: unknown[] }).__codecCalls = [];
});

async function callWorker<T = unknown>(
  method: string,
  args: unknown[],
): Promise<{ok: boolean; result?: T; error?: string}> {
  const id = nextId++;
  const handler = (self as unknown as { onmessage: (ev: unknown) => void }).onmessage;
  handler({data: {id, method, args}});
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const reply = captured.find((m) => m.id === id && m.__event !== true);
    if (reply) return {ok: reply.ok === true, result: reply.result as T, error: reply.error};
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`worker never replied to ${method}()`);
}

const glueCode = `
export function check_dimensions() {}
(globalThis.__codecCalls = globalThis.__codecCalls || []);
export function encode_jpeg(rgba, width, height, quality, progressive, chroma444, maxPixels) {
  globalThis.__codecCalls.push({width, height, quality, progressive, chroma444, maxPixels, len: rgba.length});
  return new Uint8Array(Math.max(1, Math.round(quality)));
}
export function decode_heic(bytes) {
  return { data: new Uint8ClampedArray(bytes.length * 4).fill(5), width: 2, height: 1 };
}
`;
const glueUrl = `data:text/javascript,${encodeURIComponent(glueCode)}`;

function encoderDescriptor(): WorkerCodecDescriptor {
  return {
    id: 'mock:jpeg',
    kind: 'encoder',
    mimeTypes: ['image/jpeg'],
    glueUrl,
    entryExport: 'encode_jpeg',
    signature: ['rgba', 'width', 'height', 'quality', 'progressive', 'chroma444', 'maxPixels'],
    guard: 'check_dimensions',
    defaultOptions: {quality: 75, progressive: true, chroma444: true, maxPixels: 50_000_000},
  };
}

async function toneFile(width = 32, height = 32): Promise<File> {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, width, height);
  const blob = await canvas.convertToBlob({type: 'image/jpeg', quality: 0.9});
  return new File([blob], 'tone.jpg', {type: 'image/jpeg'});
}

describe('worker custom codec runtime (v2.1.0)', () => {
  it('encodeCanvas routes through a custom encoder descriptor and normalizes quality', async () => {
    const file = await toneFile();
    const result = await callWorker<{blob: Blob; width: number; height: number; mimeType: string}>(
      'compress',
      [file, {format: 'image/jpeg', quality: 0.5, __encoder: encoderDescriptor()}, undefined],
    );
    expect(result.ok).toBe(true);
    expect(result.result?.blob.size).toBe(50);
    expect(result.result?.width).toBe(32);
    const calls = (globalThis as { __codecCalls?: any[] }).__codecCalls ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({width: 32, height: 32, quality: 50, chroma444: true, len: 32 * 32 * 4});
  }, 15_000);

  it('target-size ladder runs inside the worker via the custom encoder', async () => {
    const file = await toneFile();
    const result = await callWorker<{
      blob: Blob;
      targetMet?: boolean;
      outputQuality?: number;
      outputScale?: number;
    }>('compress', [
      file,
      {format: 'image/jpeg', quality: 0.85, maxSizeMB: 0.00005, __encoder: encoderDescriptor()},
      undefined,
    ]);
    if (!result.ok) console.error('target-size error:', result.error);
    expect(result.ok).toBe(true);
    expect(result.result?.targetMet).toBe(true);
    const calls = (globalThis as { __codecCalls?: any[] }).__codecCalls ?? [];
    expect(calls.length).toBeGreaterThan(1);
    // initial base blob (85 bytes) counts as lowestFailed → ladder actually ran
    expect(calls.some((c) => c.quality === 85)).toBe(true);
  }, 15_000);

  it('runCodec executes a generic descriptor and returns transfer-marked data', async () => {
    const descriptor: WorkerCodecDescriptor = {
      id: 'mock:heic-decoder',
      kind: 'decoder',
      mimeTypes: ['image/heic'],
      glueUrl,
      entryExport: 'decode_heic',
      signature: ['bytes'],
      defaultOptions: {},
    };
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const result = await callWorker<{
      data: Uint8ClampedArray;
      width: number;
      height: number;
      __transfer?: ArrayBuffer[];
    }>('runCodec', [descriptor, {bytes}, {}]);
    expect(result.ok).toBe(true);
    expect(result.result?.width).toBe(2);
    expect(result.result?.height).toBe(1);
    expect(result.result?.data).toHaveLength(16);
    // The internal transfer marker is stripped by rpc.expose before replying.
    expect(result.result?.__transfer).toBeUndefined();
  });

  it('registerCodec evicts a failed glue load so the same id can retry', async () => {
    const bad: WorkerCodecDescriptor = {
      id: 'mock:retry',
      kind: 'encoder',
      mimeTypes: ['image/jpeg'],
      glueUrl: "data:text/javascript,throw new Error('boom')",
      entryExport: 'encode_jpeg',
      defaultOptions: {},
    };
    const first = await callWorker<boolean>('registerCodec', [bad]);
    expect(first.ok).toBe(false);
    const good = await callWorker<boolean>('registerCodec', [
      {...bad, glueUrl},
    ]);
    expect(good.ok).toBe(true);
    expect(good.result).toBe(true);
  });

  it('registerCodec hydrates once and caches by id', async () => {
    const descriptor = encoderDescriptor();
    const first = await callWorker<boolean>('registerCodec', [descriptor]);
    expect(first.ok).toBe(true);
    expect(first.result).toBe(true);
    const second = await callWorker<boolean>('registerCodec', [descriptor]);
    expect(second.ok).toBe(true);
    const file = await toneFile(8, 8);
    const result = await callWorker<{blob: Blob}>('compress', [
      file,
      {format: 'image/jpeg', quality: 0.5, __encoder: descriptor},
      undefined,
    ]);
    if (!result.ok) console.error('hydrate error:', result.error);
    expect(result.ok).toBe(true);
    expect(result.result?.blob.size).toBe(50);
  }, 15_000);
});
