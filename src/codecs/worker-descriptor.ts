/**
 * Main-thread preparation of `WorkerCodecDescriptor` values.
 *
 * v2.1.0 — resolves glue/wasm URLs to absolute same-origin URLs (module
 * workers + strict CSP: blob:/data: rejected), compiles a WASM binary ONCE
 * per codec/URL and returns a clone-safe descriptor carrying that shared
 * `WebAssembly.Module` (plus `wasmUrl` as the DataCloneError fallback).
 */
import type { WorkerCodecDescriptor } from './registry';

const preparedByDescriptor = new WeakMap<object, Promise<WorkerCodecDescriptor>>();
const compiledByUrl = new Map<string, Promise<WebAssembly.Module>>();

function isWasmModule(value: unknown): value is WebAssembly.Module {
  return typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module;
}

function baseUrl(): string {
  return typeof document !== 'undefined' && document.baseURI
    ? document.baseURI
    : import.meta.url;
}

/** Resolve and validate a codec URL: absolute, same-origin, never blob:/data:. */
export function resolveCodecUrl(value: string | URL): string {
  const href = new URL(String(value), baseUrl()).href;
  if (/^(blob|data):/i.test(href)) {
    throw new Error(`Codec URL must be same-origin (blob:/data: rejected): ${href}`);
  }
  if (typeof location !== 'undefined' && /^https?:/i.test(href)) {
    if (new URL(href).origin !== location.origin) {
      throw new Error(`Codec URL must be same-origin: ${href}`);
    }
  }
  return href;
}

async function compileSource(source: any): Promise<WebAssembly.Module> {
  if (isWasmModule(source)) return source;
  if (typeof source === 'string' || (typeof URL !== 'undefined' && source instanceof URL)) {
    const url = resolveCodecUrl(source);
    let pending = compiledByUrl.get(url);
    if (!pending) {
      pending = (async () => {
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Failed to load codec wasm: ${url} (${response.status})`);
        }
        // Prefer streaming compilation (overlaps download + compile) when the
        // server sends a wasm MIME type; fall back to buffer+compile otherwise.
        if (
          typeof WebAssembly.compileStreaming === 'function' &&
          /wasm/i.test(response.headers.get('content-type') || '')
        ) {
          try {
            return await WebAssembly.compileStreaming(response);
          } catch {
            // Body may already be consumed by streaming — refetch below.
          }
        }
        const fresh = response.bodyUsed ? await fetch(url) : response;
        if (!fresh.ok) {
          throw new Error(`Failed to load codec wasm: ${url} (${fresh.status})`);
        }
        return WebAssembly.compile(await fresh.arrayBuffer());
      })();
      compiledByUrl.set(url, pending);
      pending.catch(() => {
        if (compiledByUrl.get(url) === pending) compiledByUrl.delete(url);
      });
    }
    return pending;
  }
  if (typeof Response !== 'undefined' && source instanceof Response) {
    return WebAssembly.compile(await source.arrayBuffer());
  }
  if (source instanceof ArrayBuffer) {
    return WebAssembly.compile(source);
  }
  if (ArrayBuffer.isView(source)) {
    const view = source as ArrayBufferView;
    return WebAssembly.compile(
      view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer,
    );
  }
  throw new Error('Unsupported codec wasm source');
}

/**
 * Compile the wasm binary once and return a clone-safe descriptor carrying a
 * shared `WebAssembly.Module` (and absolute URLs for module-worker loading).
 */
export function prepareWorkerDescriptor(
  descriptor: WorkerCodecDescriptor,
): Promise<WorkerCodecDescriptor> {
  const cached = preparedByDescriptor.get(descriptor as object);
  if (cached) return cached;
  const pending = (async () => {
    const glueUrl = resolveCodecUrl(descriptor.glueUrl);
    const rawWasm: any = descriptor.wasm;
    const legacyWasmUrl =
      typeof rawWasm === 'string' || (typeof URL !== 'undefined' && rawWasm instanceof URL)
        ? String(rawWasm)
        : undefined;
    const wasmUrl = descriptor.wasmUrl
      ? resolveCodecUrl(descriptor.wasmUrl)
      : legacyWasmUrl
        ? resolveCodecUrl(legacyWasmUrl)
        : undefined;
    let module = descriptor.wasmModule;
    if (!module) {
      const source = rawWasm ?? descriptor.wasmUrl;
      if (source !== undefined && source !== null) module = await compileSource(source);
    }
    // Never ship the legacy `wasm` field (URL or raw bytes) after normalizing:
    // prepared descriptors should clone only URLs + the shared Module.
    const {wasm: _legacyWasm, ...base} = descriptor;
    return {
      ...base,
      glueUrl,
      ...(wasmUrl ? {wasmUrl} : {}),
      ...(module ? {wasmModule: module} : {}),
    };
  })();
  preparedByDescriptor.set(descriptor as object, pending);
  pending.catch(() => preparedByDescriptor.delete(descriptor as object));
  return pending;
}

/**
 * DataCloneError fallback: strip the pre-compiled Module so the worker can
 * load the codec from `wasmUrl` with `WebAssembly.compileStreaming`.
 */
export function withoutWasmModule(descriptor: WorkerCodecDescriptor): WorkerCodecDescriptor {
  const {wasmModule: _drop, wasm, ...rest} = descriptor;
  const legacyUrl =
    typeof wasm === 'string' || (typeof URL !== 'undefined' && wasm instanceof URL)
      ? String(wasm)
      : undefined;
  return legacyUrl && !rest.wasmUrl ? {...rest, wasmUrl: legacyUrl} : rest;
}

/** @internal Test hook: forget URL-compiled modules (WeakMap entries stay GC-bound). */
export function resetWorkerDescriptorCompileCache(): void {
  compiledByUrl.clear();
}
