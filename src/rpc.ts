/**
 * Minimal Worker RPC — a zero-dependency replacement for Comlink.
 *
 * Protocol (all over postMessage, structured-clone safe):
 *   main → worker:  { id, method, args }                    (a method call)
 *   worker → main:  { id, ok: true, result }                (success)
 *   worker → main:  { id, ok: false, error: string }        (failure)
 *   worker → main:  { __event: true, id, event }            (progress callback event)
 *
 * Design notes vs Comlink:
 * - Comlink.proxy(onProgress) creates a dedicated MessageChannel per
 *   callback. This implementation registers callbacks in a plain Map and
 *   routes events over the SAME worker channel — one less channel, no
 *   channel teardown, marginally less overhead.
 * - Comlink uses the `endpoint` marker + Proxy.get intercept. We use an
 *   explicit `wrap()` proxy that posts method calls keyed by numeric id.
 * - No transferable handling needed here: the lib's worker only ever
 *   exchanges File/Blob (structured-clone) and plain objects.
 *
 * Bundle cost: ~1KB minified (vs Comlink ~5KB). Zero dependencies.
 */

/** Marker for a callback reference passed through postMessage. */
interface CallbackRef {
  __callbackId: number;
}

const callbackRegistry = new Map<number, (event: unknown) => void>();
let nextCallbackId = 1;

/**
 * Worker side: expose an API object to the main thread.
 * Listens on `self.onmessage` and dispatches `{id, method, args}` calls.
 *
 * @param api Object whose methods become callable from the main thread
 */
export function expose<T extends object>(api: T): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx = self as unknown as {
    onmessage: ((ev: MessageEvent) => void) | null;
    location?: { origin?: string };
  };
  const selfOrigin = ctx.location?.origin;
  ctx.onmessage = async (ev: MessageEvent) => {
    // Defence in depth: a dedicated Worker only receives messages from the
    // document that created it, but anything carrying a foreign origin (a
    // MessagePort forwarded from an iframe, a future SharedWorker) is dropped
    // before it can reach the exposed API.
    if (selfOrigin && ev.origin && ev.origin !== selfOrigin) return;
    const { id, method, args } = (ev.data ?? {}) as {
      id?: number;
      method?: string;
      args?: unknown[];
    };
    if (id === undefined || typeof method !== 'string') return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fn = (api as any)[method];
    if (typeof fn !== 'function') {
      postMessage({ id, ok: false, error: `Unknown method: ${method}` });
      return;
    }
    try {
      const result = await fn(...(args ?? []));
      // v2.1.0: explicit zero-copy output — a result carrying `__transfer`
      // (ArrayBuffer/TypedArray buffers) is posted with a transfer list; an
      // ImageBitmap result is transferred directly. The marker never leaks.
      const isBitmap =
        typeof ImageBitmap !== 'undefined' && result instanceof ImageBitmap;
      let transfer: unknown =
        result && typeof result === 'object'
          ? (result as {__transfer?: Transferable[]}).__transfer
          : undefined;
      let payload: unknown = result;
      if (isBitmap) {
        transfer = [result as Transferable];
      } else if (
        result &&
        typeof result === 'object' &&
        Array.isArray(transfer) &&
        '__transfer' in (result as object)
      ) {
        const {__transfer: _drop, ...rest} = result as Record<string, unknown>;
        payload = rest;
      }
      if (Array.isArray(transfer) && transfer.length > 0) {
        postMessage({ id, ok: true, result: payload }, transfer as Transferable[]);
      } else {
        postMessage({ id, ok: true, result: payload });
      }
    } catch (err) {
      postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}

/**
 * Main thread side: wrap a Worker so its exposed methods are callable as
 * async functions.
 *
 * @param worker The Worker instance (or any postMessage/onmessage pair)
 * @returns A proxy object — `proxy.method(...args)` posts the call and
 *   resolves with the result.
 */
export function wrap<T extends object>(worker: Worker): T {
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  let nextId = 1;
  /** v2.0.0: once the worker dies, every later call fails fast instead of hanging. */
  let deadReason: Error | null = null;

  /** Reject every in-flight call — used when the worker turns out to be dead. */
  const failAll = (reason: Error): void => {
    if (deadReason === null) deadReason = reason;
    if (pending.size === 0) return;
    for (const entry of pending.values()) entry.reject(reason);
    pending.clear();
  };

  // A worker whose URL 404s, whose module fails to evaluate, or that crashes
  // mid-flight never replies. Without these listeners every pending call would
  // hang forever and `compress()` would never settle (no cascade fallback).
  // `addEventListener` is feature-detected because tests pass minimal fakes.
  if (typeof worker.addEventListener === 'function') {
    worker.addEventListener('error', () =>
      failAll(new Error('Worker failed to load or crashed')),
    );
    worker.addEventListener('messageerror', () =>
      failAll(new Error('Worker message could not be deserialized')),
    );
  }

  /**
   * Local (non-posted) method exposed on the proxy: settle every pending call
   * with a rejection. `ImageCompression.terminate()`/`dispose()` call this
   * BEFORE killing the worker — terminate() on its own silently drops pending
   * RPCs, which makes an in-flight `compress()` hang forever (e.g. calling
   * dispose() while a 4000×3000 image is encoding).
   */
  const dispose = (reason?: Error): void =>
    failAll(reason ?? new Error('Worker disposed'));

  worker.onmessage = (ev: MessageEvent) => {
    const msg = (ev.data ?? {}) as {
      id?: number;
      ok?: boolean;
      result?: unknown;
      error?: string;
      __event?: boolean;
      event?: unknown;
    };
    // Progress callback events are NOT tied to a pending call — they arrive
    // asynchronously while a long-running method executes.
    if (msg.__event === true && msg.id !== undefined) {
      const cb = callbackRegistry.get(msg.id);
      if (cb) cb(msg.event);
      return;
    }
    if (msg.id === undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.result);
    } else {
      entry.reject(new Error(msg.error ?? 'RPC failed'));
    }
  };

  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      // Local control method — never posted to the worker.
      if (prop === '__dispose') return dispose;
      return (...args: unknown[]) => {
        if (deadReason !== null) return Promise.reject(deadReason);
        const id = nextId++;
        // Serialize callbacks → CallbackRef so postMessage stays
        // structured-clone safe. Track them so the registry entry is dropped
        // when the call settles: otherwise every compress() that passes
        // onProgress leaks a closure (which also keeps the user's callback
        // reachable) for the lifetime of the page.
        const registered: number[] = [];
        const serialized = args.map((arg) => {
          if (typeof arg !== 'function') return arg;
          const ref = registerCallback(arg as (event: unknown) => void);
          registered.push(ref.__callbackId);
          return ref;
        });
        const settle = (): void => {
          for (const cbId of registered) callbackRegistry.delete(cbId);
          registered.length = 0;
        };
        // v1.6.3: zero-copy transfer for ImageBitmap arguments (e.g. a HEIC
        // bitmap decoded on the main thread). v2.1.0 extends this to typed
        // arrays/ArrayBuffers (including inside plain args objects, e.g.
        // `{rgba, width, height}` for a custom worker codec).
        const transferables: Transferable[] = [];
        const seen = new Set<unknown>();
        const collectTransferables = (value: unknown): void => {
          if (!value || typeof value !== 'object') return;
          if (isImageBitmapLike(value) || value instanceof ArrayBuffer) {
            if (!seen.has(value)) {
              seen.add(value);
              transferables.push(value as Transferable);
            }
            return;
          }
          if (ArrayBuffer.isView(value)) {
            const buffer = value.buffer;
            // v2.1.0 Subarray View Trap guard: only transfer a typed array's
            // buffer when the view spans the whole buffer; partial views are
            // structured-cloned instead (never detach/send unrelated bytes).
            if (
              buffer instanceof ArrayBuffer &&
              value.byteOffset === 0 &&
              value.byteLength === buffer.byteLength &&
              !seen.has(buffer)
            ) {
              seen.add(buffer);
              transferables.push(buffer as Transferable);
            }
            return;
          }
          if (Array.isArray(value)) {
            for (const item of value) collectTransferables(item);
            return;
          }
          const proto = Object.getPrototypeOf(value);
          if (proto === Object.prototype || proto === null) {
            for (const key of Object.keys(value)) {
              collectTransferables((value as Record<string, unknown>)[key]);
            }
          }
        };
        for (const arg of serialized) collectTransferables(arg);
        if (transferables.length > 0) {
          worker.postMessage({ id, method: prop, args: serialized }, transferables);
        } else {
          worker.postMessage({ id, method: prop, args: serialized });
        }
        return new Promise((resolve, reject) => {
          pending.set(id, {
            resolve: (v) => {
              settle();
              resolve(v);
            },
            reject: (e) => {
              settle();
              reject(e);
            },
          });
        });
      };
    },
  });
}

/**
 * @internal Test-only visibility into the callback registry: it must NOT grow
 * per call (see `settle()` above). Not exported from the package entry point.
 */
export function __callbackRegistrySize(): number {
  return callbackRegistry.size;
}

/** v1.6.3: detect a top-level ImageBitmap (or its test polyfill) for transfer. */
function isImageBitmapLike(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) return true;
  const v = value as { width?: unknown; height?: unknown; close?: unknown; size?: unknown };
  return (
    typeof v.width === 'number' &&
    typeof v.height === 'number' &&
    typeof v.close === 'function' &&
    typeof v.size !== 'number'
  );
}

/** Register a callback, return its ref for postMessage. */
function registerCallback(fn: (event: unknown) => void): CallbackRef {
  const id = nextCallbackId++;
  callbackRegistry.set(id, fn);
  return { __callbackId: id };
}
/**
 * Worker side: convert a CallbackRef (received via postMessage) into a
 * callable function that emits events back to the main thread.
 */
export function callbackOf<TEvent = unknown>(
  ref: unknown,
): ((event: TEvent) => void) | undefined {
  if (ref === undefined || ref === null) return undefined;
  const cbId = (ref as CallbackRef).__callbackId;
  if (typeof cbId !== 'number') return undefined;
  return (event: TEvent) => {
    postMessage({ __event: true, id: cbId, event });
  };
}

/**
 * Worker side: same as callbackOf but returns a no-op when no callback
 * was passed — keeps call sites free of `?.` churn.
 */
export function callbackOrNoop<TEvent = unknown>(
  ref: unknown,
): (event: TEvent) => void {
  return callbackOf<TEvent>(ref) ?? (() => {});
}
