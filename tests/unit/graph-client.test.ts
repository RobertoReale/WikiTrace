// The page's side of the graph worker (PLAN.md task 4.4), against a stand-in worker: the newest
// request wins and answers to older ones are dropped, a cancelled build that does not stop in
// time is stopped by terminating the worker, and a crash or a failed build is reported with a
// Retry that works, in a new worker.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphClient, STOP_WITHIN, type GraphHandlers } from '../../src/ui/graph/client';
import type { FromGraphWorker, GraphView, ToGraphWorker } from '../../src/worker/protocol';

type Listener = (event: unknown) => void;

/** A worker that records what it is sent and answers what a test tells it to. */
class StandInWorker {
  readonly received: ToGraphWorker[] = [];
  terminated = false;
  private readonly listeners = new Map<string, Listener[]>();

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  postMessage(message: ToGraphWorker): void {
    if (this.terminated) throw new Error('posted to a terminated worker');
    this.received.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** The worker sends `message`; a terminated worker sends nothing. */
  answer(message: FromGraphWorker): void {
    if (this.terminated) return;
    for (const listener of this.listeners.get('message') ?? []) listener({ data: message });
  }

  /** An uncaught error in the worker; returns whether the page handled it. */
  crash(message: string): boolean {
    let handled = false;
    const event = { message, preventDefault: () => { handled = true; } };
    for (const listener of this.listeners.get('error') ?? []) listener(event);
    return handled;
  }

  lastBuild(): number {
    const builds = this.received.filter((message) => message.type === 'build');
    const last = builds.at(-1);
    if (!last) throw new Error('no build asked for');
    return last.id;
  }
}

const GRAPH = { nodes: [] } as unknown as GraphView;

let workers: StandInWorker[];
let reports: { message: string; retry: () => void }[];

function client(): GraphClient {
  return new GraphClient({
    createWorker: () => {
      const worker = new StandInWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
    report: (message, retry) => reports.push({ message, retry }),
  });
}

/** Handlers that record what they are given, as "type:detail". */
function recorder(): { seen: string[]; handlers: GraphHandlers } {
  const seen: string[] = [];
  return {
    seen,
    handlers: {
      onProgress: (stage) => seen.push(`progress:${stage}`),
      onGraph: (_graph, cached) => seen.push(`graph:${String(cached)}`),
      onPositions: (positions) => seen.push(`positions:${String(positions.completed)}`),
      onDone: (cached) => seen.push(`done:${String(cached)}`),
      onFailed: (message) => seen.push(`failed:${message}`),
    },
  };
}

beforeEach(() => {
  workers = [];
  reports = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GraphClient', () => {
  it('starts the worker on the first request and passes on what it sends', () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    graphs.build({ sites: ['wikipedia'] }, handlers);
    expect(workers).toHaveLength(1);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    expect(worker.received).toEqual([{ type: 'build', id: 1, filters: { sites: ['wikipedia'] } }]);
    expect(graphs.busy).toBe(true);

    worker.answer({ type: 'progress', id: 1, stage: 'reading' });
    worker.answer({ type: 'graph', id: 1, graph: GRAPH, cached: false });
    worker.answer({ type: 'positions', id: 1, xy: new Float32Array(2), completed: 0, total: 8, final: false });
    worker.answer({ type: 'positions', id: 1, xy: new Float32Array(2), completed: 8, total: 8, final: true });
    worker.answer({ type: 'done', id: 1, cached: false });
    expect(seen).toEqual(['progress:reading', 'graph:false', 'positions:0', 'positions:8', 'done:false']);
    expect(graphs.busy).toBe(false);

    // The same worker serves the next request.
    graphs.build({});
    expect(workers).toHaveLength(1);
  });

  it('lets the newest request win: the older is cancelled and what still comes for it is dropped', () => {
    const graphs = client();
    const older = recorder();
    const newer = recorder();
    graphs.build({}, older.handlers);
    graphs.build({ edgeTypes: ['trail'] }, newer.handlers);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    expect(worker.received).toEqual([
      { type: 'build', id: 1, filters: {} },
      { type: 'cancel', id: 1 },
      { type: 'build', id: 2, filters: { edgeTypes: ['trail'] } },
    ]);

    worker.answer({ type: 'graph', id: 1, graph: GRAPH, cached: false });
    worker.answer({ type: 'cancelled', id: 1 });
    worker.answer({ type: 'graph', id: 2, graph: GRAPH, cached: true });
    expect(older.seen).toEqual([]);
    expect(newer.seen).toEqual(['graph:true']);

    // It stopped by itself: no worker was terminated.
    vi.advanceTimersByTime(10 * STOP_WITHIN);
    expect(worker.terminated).toBe(false);
  });

  it('resolves a cancel when the worker says the build stopped', async () => {
    const graphs = client();
    graphs.build({});
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    const cancelled = graphs.cancel();
    expect(worker.received.at(-1)).toEqual({ type: 'cancel', id: 1 });
    expect(graphs.busy).toBe(false);
    worker.answer({ type: 'cancelled', id: 1 });
    await expect(cancelled).resolves.toBe('stopped');
    expect(worker.terminated).toBe(false);
  });

  it('terminates the worker when a cancelled build does not stop in time', async () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    graphs.build({}, handlers);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    const cancelled = graphs.cancel();
    vi.advanceTimersByTime(STOP_WITHIN - 1);
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(true);
    await expect(cancelled).resolves.toBe('terminated');
    expect(seen).toEqual([]);
    expect(reports).toEqual([]);

    // The next request starts a new worker.
    graphs.build({});
    expect(workers).toHaveLength(2);
    expect(workers[1]?.received).toEqual([{ type: 'build', id: 2, filters: {} }]);
  });

  it('gives a newer request a new worker when the older build does not stop in time', () => {
    const graphs = client();
    const newer = recorder();
    graphs.build({});
    graphs.build({ from: 5 }, newer.handlers);
    vi.advanceTimersByTime(STOP_WITHIN);
    expect(workers[0]?.terminated).toBe(true);
    const fresh = workers[1];
    if (!fresh) throw new Error('no new worker');
    expect(fresh.received).toEqual([{ type: 'build', id: 2, filters: { from: 5 } }]);
    fresh.answer({ type: 'done', id: 2, cached: true });
    expect(newer.seen).toEqual(['done:true']);
  });

  it('reports a crash with Retry, and Retry asks again in a new worker', () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    graphs.build({ to: 9 }, handlers);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    expect(worker.crash('Out of memory')).toBe(true);

    expect(worker.terminated).toBe(true);
    expect(graphs.busy).toBe(false);
    expect(seen).toEqual(['failed:Out of memory']);
    expect(reports.map((report) => report.message)).toEqual(['Out of memory']);

    reports[0]?.retry();
    const fresh = workers[1];
    if (!fresh) throw new Error('Retry started no worker');
    expect(fresh.received).toEqual([{ type: 'build', id: 2, filters: { to: 9 } }]);
    fresh.answer({ type: 'done', id: 2, cached: false });
    expect(seen).toEqual(['failed:Out of memory', 'done:false']);
  });

  it('asks for the Map\'s bubbles only when told to, and again on Retry', () => {
    const graphs = client();
    const { handlers } = recorder();
    graphs.build({}, handlers, { map: true });
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    worker.answer({ type: 'error', id: 1, message: 'The archive is unavailable' });
    graphs.retry();
    graphs.build({}, handlers);
    expect(worker.received).toEqual([
      { type: 'build', id: 1, filters: {}, map: true },
      { type: 'build', id: 2, filters: {}, map: true },
      { type: 'cancel', id: 2 },
      { type: 'build', id: 3, filters: {} },
    ]);
  });

  it('reports a build that failed in the worker with Retry, in the same worker', () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    graphs.build({}, handlers);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    worker.answer({ type: 'error', id: 1, message: 'The archive is unavailable' });
    expect(seen).toEqual(['failed:The archive is unavailable']);
    expect(reports).toHaveLength(1);
    reports[0]?.retry();
    expect(workers).toHaveLength(1);
    expect(worker.lastBuild()).toBe(2);
  });

  it('does not report a crash when no build was running, and starts a new worker for the next', () => {
    const graphs = client();
    graphs.build({});
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    worker.answer({ type: 'done', id: 1, cached: true });
    worker.crash('late');
    expect(reports).toEqual([]);
    graphs.build({});
    expect(workers).toHaveLength(2);
  });

  it('ignores a crash of a worker it already replaced', () => {
    const graphs = client();
    graphs.build({});
    void graphs.cancel();
    vi.advanceTimersByTime(STOP_WITHIN);
    graphs.build({});
    workers[0]?.crash('old');
    expect(reports).toEqual([]);
    expect(graphs.busy).toBe(true);
  });

  it('asks the worker for a subject\'s connections in a sequence of its own, without disturbing the build', async () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    // No worker yet: nothing to ask.
    await expect(graphs.connections('Q1')).resolves.toBeNull();
    graphs.build({}, handlers);
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    const first = graphs.connections('Q1');
    const second = graphs.connections('Q2');
    expect(worker.received.slice(1)).toEqual([
      { type: 'connections', id: 1, node: 'Q1' },
      { type: 'connections', id: 2, node: 'Q2' },
    ]);
    const edge = { type: 'link' as const, source: 'Q1', target: 'Q2', weight: 1, reason: { both: false } };
    // Answered in any order; an answer with the build's id is not taken for the build's.
    worker.answer({ type: 'connections', id: 2, node: 'Q2', edges: [edge] });
    worker.answer({ type: 'connections', id: 1, node: 'Q1', edges: null });
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toEqual([edge]);
    expect(graphs.busy).toBe(true);
    expect(seen).toEqual([]);
  });

  it('gives up waiting for connections when the worker stops', async () => {
    const graphs = client();
    graphs.build({});
    const pending = graphs.connections('Q1');
    graphs.dispose();
    await expect(pending).resolves.toBeNull();
  });

  it('asks for Focus\'s build without subjects when told to, and again on Retry', () => {
    const graphs = client();
    const { handlers } = recorder();
    graphs.build({}, handlers, { focus: true });
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    worker.answer({ type: 'error', id: 1, message: 'The archive is unavailable' });
    graphs.retry();
    expect(worker.received).toEqual([
      { type: 'build', id: 1, filters: {}, focus: true },
      { type: 'build', id: 2, filters: {}, focus: true },
    ]);
  });

  it('asks the worker for a subject\'s surroundings in the sequence of connections, and gives up when the worker stops', async () => {
    const graphs = client();
    const { seen, handlers } = recorder();
    // No worker yet: nothing to ask.
    await expect(graphs.focus('Q1', 2)).resolves.toBeNull();
    graphs.build({}, handlers, { focus: true });
    const worker = workers[0];
    if (!worker) throw new Error('no worker');
    const connections = graphs.connections('Q1');
    const first = graphs.focus('Q1', 2);
    const second = graphs.focus('Q2', 1);
    expect(worker.received.slice(1)).toEqual([
      { type: 'connections', id: 1, node: 'Q1' },
      { type: 'focus', id: 2, node: 'Q1', steps: 2 },
      { type: 'focus', id: 3, node: 'Q2', steps: 1 },
    ]);
    worker.answer({ type: 'focus', id: 2, node: 'Q1', steps: 2, focus: null });
    await expect(first).resolves.toBeNull();
    // An answer to connections is not taken for an answer to focus, nor the other way round.
    worker.answer({ type: 'connections', id: 1, node: 'Q1', edges: [] });
    await expect(connections).resolves.toEqual([]);
    expect(seen).toEqual([]);
    graphs.dispose();
    await expect(second).resolves.toBeNull();
  });

  it('terminates the worker when disposed', () => {
    const graphs = client();
    graphs.build({});
    graphs.dispose();
    expect(workers[0]?.terminated).toBe(true);
    expect(graphs.busy).toBe(false);
  });
});
