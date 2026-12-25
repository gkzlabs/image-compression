import { CompressionError, type DeviceTier } from './types';

/**
 * v2.0.0: a pooled Worker client. The pool only needs a way to kill the client
 * and settle whatever it was running; the RPC/transport layer is the caller's.
 */
export interface PoolWorkerClient {
  /** Terminate the underlying Worker (and settle any pending call). */
  terminate(reason?: Error): void;
}

export interface PoolConfig {
  /** Hard cap on live Workers. */
  maxWorkers: number;
  /** Idle time before an unused Worker is terminated (0 = keep alive). */
  idleTimeoutMs: number;
}

/**
 * Tier-based pool sizing + idle shrink.
 *
 * - low  → 1 worker, 10 s idle
 * - mid  → 2 workers, 15 s idle (conservative on iOS Safari memory limits)
 * - high → min(max(2, cores / 2), 4), 30 s idle (bounds canvas surface memory)
 */
export function resolvePoolConfig(
  tier: DeviceTier,
  hardwareConcurrency = 4,
  override?: Partial<PoolConfig>,
): PoolConfig {
  let defaults: PoolConfig;
  if (tier === 'low') {
    defaults = {maxWorkers: 1, idleTimeoutMs: 10_000};
  } else if (tier === 'mid') {
    defaults = {maxWorkers: 2, idleTimeoutMs: 15_000};
  } else {
    const cores = Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0
      ? hardwareConcurrency
      : 4;
    const scaled = Math.min(Math.max(2, Math.floor(cores / 2)), 4);
    defaults = {maxWorkers: scaled, idleTimeoutMs: 30_000};
  }

  const maxWorkers =
    override?.maxWorkers !== undefined && Number.isFinite(override.maxWorkers)
      ? Math.max(1, Math.floor(override.maxWorkers))
      : defaults.maxWorkers;
  const idleTimeoutMs =
    override?.idleTimeoutMs !== undefined && Number.isFinite(override.idleTimeoutMs)
      ? Math.max(0, override.idleTimeoutMs)
      : defaults.idleTimeoutMs;

  return {maxWorkers, idleTimeoutMs};
}

interface WorkerSlot<TClient extends PoolWorkerClient> {
  client: TClient;
  busy: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export interface PoolTask<TClient extends PoolWorkerClient, TResult> {
  run: (client: TClient) => Promise<TResult>;
  resolve: (value: TResult) => void;
  reject: (reason: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/** Errors that mean the Worker itself is dead and must be replaced. */
export function isWorkerCrash(err: unknown): boolean {
  if (err instanceof CompressionError) return err.code === 'WORKER_INIT_FAILED';
  if (err instanceof Error) {
    return (
      err.message === 'Worker failed to load or crashed' ||
      err.message === 'Worker message could not be deserialized'
    );
  }
  return false;
}

/**
 * v2.0.0: zero-dependency thin orchestrator over the RPC worker clients.
 * Owns slot lifecycle (lazy spawn, FIFO queue, idle shrink, crash eviction)
 * only — compression logic stays in the Worker.
 */
export class WorkerPool<TClient extends PoolWorkerClient> {
  private slots: WorkerSlot<TClient>[] = [];
  private queue: PoolTask<TClient, unknown>[] = [];
  private disposed = false;

  constructor(
    private readonly createClient: () => TClient,
    private readonly config: PoolConfig,
  ) {}

  get activeCount(): number {
    return this.slots.length;
  }

  get activeBusyCount(): number {
    return this.slots.filter((s) => s.busy).length;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  execute<TResult>(
    run: (client: TClient) => Promise<TResult>,
    signal?: AbortSignal,
  ): Promise<TResult> {
    if (this.disposed) {
      return Promise.reject(new CompressionError('ABORTED', 'WorkerPool has been disposed'));
    }
    if (signal?.aborted) {
      return Promise.reject(new CompressionError('ABORTED', 'Compression aborted'));
    }

    return new Promise<TResult>((resolve, reject) => {
      const task = {run, resolve, reject, signal} as PoolTask<TClient, TResult>;

      // 1. Reuse an idle slot.
      const idle = this.slots.find((s) => !s.busy);
      if (idle) {
        this.dispatch(idle, task);
        return;
      }

      // 2. Lazy-spawn while under the cap.
      if (this.slots.length < this.config.maxWorkers) {
        let slot: WorkerSlot<TClient>;
        try {
          slot = this.spawnSlot();
        } catch (err) {
          reject(err);
          return;
        }
        this.dispatch(slot, task);
        return;
      }

      // 3. Full — FIFO queue; AbortSignal can drop the task while queued.
      if (signal) {
        task.onAbort = () => {
          const idx = this.queue.indexOf(task as PoolTask<TClient, unknown>);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
            reject(new CompressionError('ABORTED', 'Compression aborted while queued'));
          }
        };
        signal.addEventListener('abort', task.onAbort, {once: true});
      }
      this.queue.push(task as PoolTask<TClient, unknown>);
    });
  }

  private spawnSlot(): WorkerSlot<TClient> {
    const slot: WorkerSlot<TClient> = {
      client: this.createClient(),
      busy: false,
      idleTimer: null,
    };
    this.slots.push(slot);
    return slot;
  }

  private dispatch<TResult>(slot: WorkerSlot<TClient>, task: PoolTask<TClient, TResult>): void {
    if (slot.idleTimer !== null) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    if (task.signal && task.onAbort) {
      task.signal.removeEventListener('abort', task.onAbort);
      task.onAbort = undefined;
    }

    slot.busy = true;
    task.run(slot.client).then(
      (value) => {
        task.resolve(value);
        this.release(slot, false);
      },
      (err) => {
        task.reject(err);
        this.release(slot, isWorkerCrash(err));
      },
    );
  }

  private release(slot: WorkerSlot<TClient>, evict: boolean): void {
    slot.busy = false;

    if (this.disposed || evict) {
      this.terminateSlot(slot);
    }

    const next = this.queue.shift() as PoolTask<TClient, unknown> | undefined;
    if (next && !this.disposed) {
      if (evict) {
        let fresh: WorkerSlot<TClient>;
        try {
          fresh = this.spawnSlot();
        } catch (err) {
          next.reject(err);
          return;
        }
        this.dispatch(fresh, next);
      } else {
        this.dispatch(slot, next);
      }
      return;
    }

    if (!evict && !this.disposed && this.config.idleTimeoutMs > 0) {
      slot.idleTimer = setTimeout(() => {
        slot.idleTimer = null;
        if (!slot.busy && !this.disposed) this.terminateSlot(slot);
      }, this.config.idleTimeoutMs);
    }
  }

  private terminateSlot(slot: WorkerSlot<TClient>): void {
    if (slot.idleTimer !== null) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
    const idx = this.slots.indexOf(slot);
    if (idx !== -1) this.slots.splice(idx, 1);
    try {
      slot.client.terminate();
    } catch {
      // Terminating an already-dead worker must not mask the original outcome.
    }
  }

  /** Terminate every Worker and reject queued tasks. Safe to call repeatedly. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const task of this.queue.splice(0)) {
      if (task.signal && task.onAbort) {
        task.signal.removeEventListener('abort', task.onAbort);
        task.onAbort = undefined;
      }
      task.reject(new CompressionError('ABORTED', 'WorkerPool disposed'));
    }

    for (const slot of [...this.slots]) {
      this.terminateSlot(slot);
    }
  }
}
