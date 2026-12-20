// Bundled by graph-worker.spec.ts and run in a dashboard page: drives the graph worker through the
// page's own client (src/ui/graph/client.ts), with no renderer attached, and records when each
// answer arrives and every long task of the page's thread. The page shows only the toasts, where
// a crash is reported with Retry. Not part of the extension's build, which carries no test hook.

import { render } from 'preact';
import type { GraphFilters } from '../../src/graph/build';
import { GraphClient, type Stopped } from '../../src/ui/graph/client';
import { Toasts } from '../../src/ui/toasts';

/** What the client passed on, and when (`performance.now()` of the page). */
export type GraphEvent =
  | { type: 'requested'; at: number }
  | { type: 'progress'; at: number; stage: string }
  | { type: 'graph'; at: number; cached: boolean; nodes: number; edges: number; clusters: number }
  | { type: 'positions'; at: number; completed: number; total: number; final: boolean; length: number }
  | { type: 'done'; at: number; cached: boolean }
  | { type: 'failed'; at: number; message: string };

export interface LongTask {
  start: number;
  duration: number;
}

export interface GraphHarness {
  /** Asks for the graph; its answers go to `events`, and to the answers of a Retry of it. */
  build(filters: GraphFilters): void;
  /** Cancels the running build, and says how it stopped and how long that took. */
  cancel(): Promise<{ how: Stopped; took: number }>;
  events(): GraphEvent[];
  /** The last final positions received, as numbers. */
  finalPositions(): number[];
  /** Every task of the page's thread over 50 ms since the harness started. */
  longTasks(): LongTask[];
  /** Terminates the worker, as a page that leaves does. */
  dispose(): void;
}

const longTasks: LongTask[] = [];
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
}).observe({ type: 'longtask', buffered: false });

// The dashboard's own shell is replaced by the toasts of this bundle, the ones the client reports to.
const old = document.getElementById('app');
const fresh = document.createElement('div');
fresh.id = 'app';
old?.replaceWith(fresh);
render(<Toasts />, fresh);

const client = new GraphClient();
const events: GraphEvent[] = [];
let final: number[] = [];

const harness: GraphHarness = {
  build(filters) {
    events.length = 0;
    events.push({ type: 'requested', at: performance.now() });
    client.build(filters, {
      onProgress: (stage) => events.push({ type: 'progress', at: performance.now(), stage }),
      onGraph: (graph, cached) =>
        events.push({ type: 'graph', at: performance.now(), cached, nodes: graph.nodes.length, edges: graph.edges.source.length, clusters: graph.clusters.length }),
      onPositions: ({ xy, completed, total, final: last }) => {
        events.push({ type: 'positions', at: performance.now(), completed, total, final: last, length: xy.length });
        if (last) final = Array.from(xy);
      },
      onDone: (cached) => events.push({ type: 'done', at: performance.now(), cached }),
      onFailed: (message) => events.push({ type: 'failed', at: performance.now(), message }),
    });
  },
  async cancel() {
    const started = performance.now();
    const how = await client.cancel();
    return { how, took: performance.now() - started };
  },
  events: () => [...events],
  finalPositions: () => final,
  longTasks: () => [...longTasks],
  dispose: () => {
    client.dispose();
  },
};
(globalThis as unknown as { graphHarness: GraphHarness }).graphHarness = harness;
