import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {WorkerPool, resolvePoolConfig, type PoolWorkerClient} from './worker-pool';
import {CompressionError} from './types';

type TerminateMock = ReturnType<typeof vi.fn<(reason?: Error) => void>>;

interface MockClient extends PoolWorkerClient {
  id: number;
  terminate: TerminateMock;
}

function createMockClient(id: number): MockClient {
  return {id, terminate: vi.fn<(reason?: Error) => void>()};
}

describe('resolvePoolConfig (tier-based sizing)', () => {
  it('low/mid/high defaults', () => {
    expect(resolvePoolConfig('low', 8)).toEqual({maxWorkers: 1, idleTimeoutMs: 10_000});
    expect(resolvePoolConfig('mid', 8)).toEqual({maxWorkers: 2, idleTimeoutMs: 15_000});
    expect(resolvePoolConfig('high', 16)).toEqual({maxWorkers: 4, idleTimeoutMs: 30_000});
    expect(resolvePoolConfig('high', 4)).toEqual({maxWorkers: 2, idleTimeoutMs: 30_000});
    expect(resolvePoolConfig('high', 1)).toEqual({maxWorkers: 2, idleTimeoutMs: 30_000});
  });

  it('honours explicit overrides and clamps bad values', () => {
    expect(resolvePoolConfig('mid', 4, {maxWorkers: 3, idleTimeoutMs: 5_000})).toEqual({
      maxWorkers: 3,
      idleTimeoutMs: 5_000,
    });
    expect(resolvePoolConfig('high', 8, {maxWorkers: 0}).maxWorkers).toBe(1);
    expect(resolvePoolConfig('high', 8, {idleTimeoutMs: -5}).idleTimeoutMs).toBe(0);
  });
});

describe('WorkerPool', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lazy-spawns one worker for a single task and reuses it', async () => {
    let seq = 0;
    const factory = vi.fn(() => createMockClient(++seq));
    const pool = new WorkerPool<MockClient>(factory, {maxWorkers: 3, idleTimeoutMs: 10_000});

    expect(pool.activeCount).toBe(0);
    const id1 = await pool.execute(async (c) => c.id);
    const id2 = await pool.execute(async (c) => c.id);

    expect(id1).toBe(1);
    expect(id2).toBe(1);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(pool.activeCount).toBe(1);
    pool.dispose();
  });

  it('caps at maxWorkers, runs parallel tasks on separate workers and queues the rest FIFO', async () => {
    let seq = 0;
    const pool = new WorkerPool(() => createMockClient(++seq), {
      maxWorkers: 2,
      idleTimeoutMs: 10_000,
    });

    const releases: Array<() => void> = [];
    const started: number[] = [];
    const done: string[] = [];

    const task = (label: string) =>
      pool.execute(
        (c) =>
          new Promise<string>((resolve) => {
            started.push(c.id);
            releases.push(() => {
              done.push(label);
              resolve(label);
            });
          }),
      );

    const p1 = task('a');
    const p2 = task('b');
    const p3 = task('c');
    const p4 = task('d');

    expect(pool.activeCount).toBe(2);
    expect(pool.activeBusyCount).toBe(2);
    expect(pool.queuedCount).toBe(2);

    releases.shift()!();
    await p1;
    expect(pool.queuedCount).toBe(1);
    expect(started).toEqual([1, 2, 1]);
    releases.shift()!();
    await p2;
    releases.shift()!();
    await p3;
    expect(started).toEqual([1, 2, 1, 2]);
    releases.shift()!();
    await p4;

    expect(done).toEqual(['a', 'b', 'c', 'd']);
    expect(pool.activeCount).toBe(2);
    pool.dispose();
  });

  it('drops a queued task immediately on AbortSignal without touching the busy worker', async () => {
    const client = createMockClient(1);
    const pool = new WorkerPool<MockClient>(() => client, {maxWorkers: 1, idleTimeoutMs: 10_000});

    let releaseFirst!: () => void;
    const p1 = pool.execute(() => new Promise<void>((res) => (releaseFirst = res)));

    const ac = new AbortController();
    const p2 = pool.execute(async () => 'never', ac.signal);
    expect(pool.queuedCount).toBe(1);

    ac.abort();
    await expect(p2).rejects.toMatchObject({code: 'ABORTED'});
    expect(pool.queuedCount).toBe(0);

    releaseFirst();
    await p1;
    expect(client.terminate).not.toHaveBeenCalled();
    pool.dispose();
  });

  it('rejects immediately when executed with an already-aborted signal', async () => {
    const factory = vi.fn(() => createMockClient(1));
    const pool = new WorkerPool<MockClient>(factory, {maxWorkers: 2, idleTimeoutMs: 10_000});
    const ac = new AbortController();
    ac.abort();
    await expect(pool.execute(async () => 1, ac.signal)).rejects.toMatchObject({code: 'ABORTED'});
    expect(factory).not.toHaveBeenCalled();
    pool.dispose();
  });

  it('terminates idle workers after idleTimeoutMs and keeps 0-timeout workers alive', async () => {
    const client = createMockClient(1);
    const pool = new WorkerPool<MockClient>(() => client, {maxWorkers: 2, idleTimeoutMs: 5_000});

    await pool.execute(async () => 'ok');
    expect(pool.activeCount).toBe(1);

    vi.advanceTimersByTime(4_999);
    expect(client.terminate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(client.terminate).toHaveBeenCalledTimes(1);
    expect(pool.activeCount).toBe(0);

    const keepAlive = createMockClient(2);
    const noShrink = new WorkerPool<MockClient>(() => keepAlive, {maxWorkers: 1, idleTimeoutMs: 0});
    await noShrink.execute(async () => 'ok');
    vi.advanceTimersByTime(600_000);
    expect(keepAlive.terminate).not.toHaveBeenCalled();
    expect(noShrink.activeCount).toBe(1);
    noShrink.dispose();
  });

  it('evicts a crashed worker, spawns a fresh slot for the queued task', async () => {
    let seq = 0;
    const clients: MockClient[] = [];
    const pool = new WorkerPool<MockClient>(
      () => {
        const c = createMockClient(++seq);
        clients.push(c);
        return c;
      },
      {maxWorkers: 1, idleTimeoutMs: 10_000},
    );

    const p1 = pool.execute(async () => {
      throw new CompressionError('WORKER_INIT_FAILED', 'boom');
    });
    const p2 = pool.execute(async (c) => c.id);

    await expect(p1).rejects.toMatchObject({code: 'WORKER_INIT_FAILED'});
    await expect(p2).resolves.toBe(2);
    expect(clients).toHaveLength(2);
    expect(clients[0].terminate).toHaveBeenCalledTimes(1);
    expect(pool.activeCount).toBe(1);
    pool.dispose();
  });

  it('does not evict the worker for ordinary task errors', async () => {
    const client = createMockClient(1);
    const pool = new WorkerPool<MockClient>(() => client, {maxWorkers: 1, idleTimeoutMs: 10_000});

    await expect(
      pool.execute(async () => {
        throw new Error('bad image');
      }),
    ).rejects.toThrow('bad image');

    expect(client.terminate).not.toHaveBeenCalled();
    expect(pool.activeCount).toBe(1);
    await expect(pool.execute(async (c) => c.id)).resolves.toBe(1);
    pool.dispose();
  });

  it('dispose() rejects queued and in-flight tasks and terminates every slot', async () => {
    const clients: MockClient[] = [];
    const pool = new WorkerPool<MockClient>(
      () => {
        const c = createMockClient(clients.length + 1);
        clients.push(c);
        return c;
      },
      {maxWorkers: 2, idleTimeoutMs: 10_000},
    );

    const inFlight = [
      pool.execute(() => new Promise(() => {})),
      pool.execute(() => new Promise(() => {})),
    ];
    const queued = pool.execute(async () => 'never');
    expect(pool.queuedCount).toBe(1);

    pool.dispose();
    await expect(queued).rejects.toMatchObject({code: 'ABORTED'});
    expect(clients).toHaveLength(2);
    expect(clients.every((c) => c.terminate.mock.calls.length === 1)).toBe(true);
    expect(pool.activeCount).toBe(0);

    await expect(pool.execute(async () => 1)).rejects.toMatchObject({code: 'ABORTED'});
    expect(inFlight).toHaveLength(2);
    pool.dispose(); // idempotent
  });
});
