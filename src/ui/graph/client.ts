// The page's side of the graph worker (BRIEF.md section 12, PLAN.md task 4.4). The page asks for a
// graph and receives it, then its positions as they improve; it never builds, clusters or lays
// out anything itself (PLAN.md section 2, invariant 4).
//
// The newest request wins: asking again, or cancelling, abandons the request before it, and
// whatever the worker still sends for it is dropped. The worker stops an abandoned build at its
// next checkpoint, but a layout step can take seconds the first time, so a build that has not
// stopped within `stopWithin` is stopped for good by terminating the worker; the next request
// starts a new one. A crash of the worker, or a build that fails, is reported with Retry.

import type { GraphEdge, GraphFilters } from '../../graph/build';
import type { FocusSteps } from '../../graph/focus';
import type { BuildRequest, FocusView, FromGraphWorker, GraphStage, GraphView, PositionsMessage, ToGraphWorker } from '../../worker/protocol';
import { showFailure } from '../toasts';

/** The worker's file in the build, next to the dashboard (scripts/build.mjs). */
export const WORKER_URL = 'graph-worker.js';

/** How long an abandoned build may take to stop by itself before the worker is terminated (ms). */
export const STOP_WITHIN = 250;

export interface GraphHandlers {
  /** The build reached `stage`; the layout's progress comes with the positions. */
  onProgress?(stage: GraphStage): void;
  /** The graph, built or read from the cache. Positions follow. */
  onGraph?(graph: GraphView, cached: boolean): void;
  /** Positions of every node in the order of `graph.nodes`: the first placement, progress, then the final ones. */
  onPositions?(positions: Pick<PositionsMessage, 'xy' | 'completed' | 'total' | 'final'>): void;
  onDone?(cached: boolean): void;
  /** The build failed, or the worker stopped working; the failure was reported with Retry. */
  onFailed?(message: string): void;
}

export interface GraphClientOptions {
  /** Starts a worker; by default the extension's `graph-worker.js`. */
  createWorker?: () => Worker;
  stopWithin?: number;
  /** Tells the owner that the graph could not be built, offering `retry`. By default an error toast with Retry. */
  report?: (message: string, retry: () => void) => void;
}

/** How an abandoned build stopped: by itself at a checkpoint, or with the worker it ran in. */
export type Stopped = 'stopped' | 'terminated';

interface GraphRequest {
  id: number;
  filters: GraphFilters;
  handlers: GraphHandlers;
  /** Whether the Map's bubbles are wanted too. */
  map: boolean;
  /** Whether it is Focus's build, without the subjects and edges. */
  focus: boolean;
}

interface Stopping {
  resolve: (how: Stopped) => void;
  timer: ReturnType<typeof setTimeout>;
}

function reportWithToast(message: string, retry: () => void): void {
  showFailure('The graph could not be built', message, 'Choose Retry, or reload the page.', { action: { label: 'Retry', run: retry } });
}

export class GraphClient {
  private readonly createWorker: () => Worker;
  private readonly stopWithin: number;
  private readonly report: (message: string, retry: () => void) => void;
  private worker: Worker | undefined;
  private nextId = 1;
  /** The newest request, while it runs. */
  private current: GraphRequest | undefined;
  /** The newest request, finished or not: what Retry asks for again. */
  private last: GraphRequest | undefined;
  /** Abandoned builds the worker has not yet said are stopped, by id. */
  private readonly stopping = new Map<number, Stopping>();
  private nextQuery = 1;
  /** `connections` requests not yet answered, by id. */
  private readonly queries = new Map<number, (edges: GraphEdge[] | null) => void>();
  /** `focus` requests not yet answered, by id, in the same sequence. */
  private readonly focusQueries = new Map<number, (focus: FocusView | null) => void>();

  constructor(options: GraphClientOptions = {}) {
    this.createWorker = options.createWorker ?? (() => new Worker(WORKER_URL));
    this.stopWithin = options.stopWithin ?? STOP_WITHIN;
    this.report = options.report ?? reportWithToast;
  }

  /** Whether a build is running. */
  get busy(): boolean {
    return this.current !== undefined;
  }

  /**
   * Asks for the graph within `filters`, abandoning any request before it; with the clusters
   * placed as the Map's bubbles when `map`; without its subjects and edges when `focus`, which
   * then asks for one subject's surroundings at a time (`focus()`).
   */
  build(filters: GraphFilters, handlers: GraphHandlers = {}, { map = false, focus = false }: { map?: boolean; focus?: boolean } = {}): void {
    const previous = this.current;
    const request: GraphRequest = { id: this.nextId++, filters, handlers, map, focus };
    this.current = request;
    this.last = request;
    if (previous) void this.stop(previous.id);
    this.send(request);
  }

  /** Abandons the running build; resolves once it has stopped. */
  cancel(): Promise<Stopped> {
    const request = this.current;
    if (!request) return Promise.resolve('stopped');
    this.current = undefined;
    return this.stop(request.id);
  }

  /** Asks again for the last graph asked for, in a new worker if the last one stopped working. */
  retry(): void {
    if (this.last) this.build(this.last.filters, this.last.handlers, { map: this.last.map, focus: this.last.focus });
  }

  /**
   * The edges of the subject `node`, with their reasons, in the graph last received. Null when
   * the worker has none to give: no worker runs, it stopped before answering, or it holds no
   * graph with that subject yet (a new worker, before its first graph).
   */
  connections(node: string): Promise<GraphEdge[] | null> {
    const worker = this.worker;
    if (!worker) return Promise.resolve(null);
    const id = this.nextQuery++;
    return new Promise((resolve) => {
      this.queries.set(id, resolve);
      const message: ToGraphWorker = { type: 'connections', id, node };
      worker.postMessage(message);
    });
  }

  /**
   * `node` and its surroundings up to `steps` away, chosen and placed by the worker in the graph
   * last received (PLAN.md task 5.5). Null when the worker has none to give, as `connections`, or
   * when that graph has no such subject.
   */
  focus(node: string, steps: FocusSteps): Promise<FocusView | null> {
    const worker = this.worker;
    if (!worker) return Promise.resolve(null);
    const id = this.nextQuery++;
    return new Promise((resolve) => {
      this.focusQueries.set(id, resolve);
      const message: ToGraphWorker = { type: 'focus', id, node, steps };
      worker.postMessage(message);
    });
  }

  /** Stops everything and the worker with it: the page is leaving. */
  dispose(): void {
    this.current = undefined;
    this.terminate();
  }

  private send(request: GraphRequest): void {
    const message: BuildRequest = { type: 'build', id: request.id, filters: request.filters };
    if (request.map) message.map = true;
    if (request.focus) message.focus = true;
    this.ensureWorker().postMessage(message);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.addEventListener('message', (event: MessageEvent<FromGraphWorker>) => {
      if (worker === this.worker) this.receive(event.data);
    });
    worker.addEventListener('error', (event: ErrorEvent) => {
      // Handled here: the page reports it with Retry rather than as an uncaught error.
      event.preventDefault();
      if (worker === this.worker) this.crashed(event.message === '' ? 'The graph worker stopped working.' : event.message);
    });
    worker.addEventListener('messageerror', () => {
      if (worker === this.worker) this.crashed('A message from the graph worker could not be read.');
    });
    this.worker = worker;
    return worker;
  }

  private stop(id: number): Promise<Stopped> {
    const worker = this.worker;
    if (!worker) return Promise.resolve('terminated');
    const message: ToGraphWorker = { type: 'cancel', id };
    worker.postMessage(message);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        // Still in a long step: stop it for good, and give the newer request, if any, a new worker.
        this.terminate();
        if (this.current) this.send(this.current);
      }, this.stopWithin);
      this.stopping.set(id, { resolve, timer });
    });
  }

  /** Terminates the worker; every build in it has stopped. */
  private terminate(): void {
    this.worker?.terminate();
    this.worker = undefined;
    for (const [id, stopping] of this.stopping) this.settle(id, stopping, 'terminated');
    // Nothing will answer them now.
    for (const resolve of this.queries.values()) resolve(null);
    this.queries.clear();
    for (const resolve of this.focusQueries.values()) resolve(null);
    this.focusQueries.clear();
  }

  private settle(id: number, stopping: Stopping, how: Stopped): void {
    clearTimeout(stopping.timer);
    this.stopping.delete(id);
    stopping.resolve(how);
  }

  private receive(message: FromGraphWorker): void {
    if (message.type === 'connections') {
      // Its own sequence of ids, apart from the builds'.
      const resolve = this.queries.get(message.id);
      this.queries.delete(message.id);
      resolve?.(message.edges);
      return;
    }
    if (message.type === 'focus') {
      const resolve = this.focusQueries.get(message.id);
      this.focusQueries.delete(message.id);
      resolve?.(message.focus);
      return;
    }
    const stopping = this.stopping.get(message.id);
    if (stopping && (message.type === 'cancelled' || message.type === 'done' || message.type === 'error')) {
      this.settle(message.id, stopping, 'stopped');
    }
    const request = this.current;
    // An answer to an abandoned request.
    if (request?.id !== message.id) return;
    const { handlers } = request;
    switch (message.type) {
      case 'progress':
        handlers.onProgress?.(message.stage);
        break;
      case 'graph':
        handlers.onGraph?.(message.graph, message.cached);
        break;
      case 'positions':
        handlers.onPositions?.({ xy: message.xy, completed: message.completed, total: message.total, final: message.final });
        break;
      case 'done':
        this.current = undefined;
        handlers.onDone?.(message.cached);
        break;
      case 'error':
        this.current = undefined;
        this.fail(request, message.message);
        break;
      case 'cancelled':
        this.current = undefined;
        break;
    }
  }

  private crashed(message: string): void {
    const request = this.current;
    this.current = undefined;
    this.terminate();
    if (request) this.fail(request, message);
  }

  private fail(request: GraphRequest, message: string): void {
    request.handlers.onFailed?.(message);
    this.report(message, () => {
      this.retry();
    });
  }
}
