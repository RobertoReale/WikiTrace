// What the graph worker does with each request (PLAN.md task 4.4): read the archive itself, open
// the graph from the cache when nothing changed, else build, cluster and lay it out, reporting as
// it goes. Kept apart from the worker's entry point so that the unit tests run it in Node, with
// fake-indexeddb and a `post` of their own.
//
// One build runs at a time. A new request supersedes every earlier one: they stop at their next
// checkpoint and answer `cancelled`. The work between two checkpoints is synchronous and cannot be
// interrupted: on `large`, a layout step takes about 0.4 s, and the first one about 5 s while the
// engine compiles the layout library. So the page does not wait for a checkpoint to stop a build
// for good: it terminates the worker (src/ui/graph/client.ts).
//
// A subject's connections (PLAN.md task 5.2) and its surroundings for Focus (task 5.5) are
// answered at once from the last graph sent, between two checkpoints of a running build.
//
// A graph built is sent before its first places are found, so that the page takes it in
// meanwhile (task 5.6).

import { openArchive, type ArchiveDb } from '../db/index';
import { buildGraph, type GraphBuild, type GraphEdge } from '../graph/build';
import { clusterGraph, type Clustering } from '../graph/clusters';
import { focusOn, type FocusSteps } from '../graph/focus';
import { startLayout } from '../graph/layout';
import { CACHE_FORMAT, graphFingerprint, readArchive, savedPositions, writeCache, type CachedGraph } from './cache';
import { packBare, packFocus, packGraph, packMap, type Packed } from './pack';
import type { BuildRequest, FocusMessage, FromGraphWorker, GraphStage, ToGraphWorker } from './protocol';

/** Positions are reported at most this often while the layout runs (ms): about four times a second (BRIEF.md section 12). */
export const REPORT_EVERY = 250;

export interface RunnerOptions {
  /** Sends a message to the page, transferring the buffers listed. */
  post: (message: FromGraphWorker, transfer?: Transferable[]) => void;
  /** Opens the archive. */
  open?: () => Promise<ArchiveDb>;
  /** The clock that spaces the reports, in ms. */
  now?: () => number;
}

interface Job {
  request: BuildRequest;
  stopped: boolean;
}

/** Thrown at a checkpoint of a build that was cancelled or superseded. */
class Stopped extends Error {
  override readonly name = 'Stopped';
}

/** Lets the messages that arrived in the meantime be handled: a cancel, or a newer request. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' && error !== '' ? error : 'Unknown error';
}

export class GraphRunner {
  private readonly post: RunnerOptions['post'];
  private readonly open: () => Promise<ArchiveDb>;
  private readonly now: () => number;
  /** The builds asked for and not finished, by id. */
  private readonly jobs = new Map<number, Job>();
  private chain: Promise<void> = Promise.resolve();
  private connection: Promise<ArchiveDb> | undefined;
  /**
   * The build of the last graph sent to the page, kept for its reasons: the page receives the
   * edges without them (protocol.ts) and asks for those of the subject it shows.
   */
  private latest: GraphBuild | undefined;
  /** The clusters of `latest`, for the subjects' colours in Focus. */
  private latestClustering: Clustering | undefined;

  constructor(options: RunnerOptions) {
    this.post = options.post;
    this.open = options.open ?? (() => openArchive({ onClose: () => { this.connection = undefined; } }));
    this.now = options.now ?? (() => performance.now());
  }

  /** Handles one message from the page. */
  receive(message: ToGraphWorker): void {
    if (message.type === 'connections') {
      this.post({ type: 'connections', id: message.id, node: message.node, edges: this.connectionsOf(message.node) });
    } else if (message.type === 'focus') {
      this.answerFocus(message.id, message.node, message.steps);
    } else if (message.type === 'build') {
      for (const job of this.jobs.values()) job.stopped = true;
      const job: Job = { request: message, stopped: false };
      this.jobs.set(message.id, job);
      this.chain = this.chain.then(() => this.run(job));
    } else {
      const job = this.jobs.get(message.id);
      if (job) job.stopped = true;
      // Finished or never asked for: it is stopped already.
      else this.post({ type: 'cancelled', id: message.id });
    }
  }

  /** The edges of `node` in the last graph sent, or null when that graph has no such subject. */
  private connectionsOf(node: string): GraphEdge[] | null {
    const build = this.latest;
    if (!build?.nodes.some((candidate) => candidate.id === node)) return null;
    return build.edges.filter((edge) => edge.source === node || edge.target === node);
  }

  /** Answers a `focus` request from the last graph sent: null when it has no such subject. */
  private answerFocus(id: number, node: string, steps: FocusSteps): void {
    const build = this.latest;
    const clustering = this.latestClustering;
    const focus = build && clustering ? focusOn(build, node, steps) : null;
    if (!build || !clustering || !focus) {
      this.post({ type: 'focus', id, node, steps, focus: null });
      return;
    }
    const packed = packFocus(build, clustering, focus);
    const message: FocusMessage = { type: 'focus', id, node, steps, focus: packed.view };
    this.post(message, packed.transfer);
  }

  /** The view a build request asks for: the whole graph, the Map's, or Focus's. */
  private pack(request: BuildRequest, build: GraphBuild, clustering: Clustering): Packed {
    if (request.map === true) return packMap(build, clustering);
    if (request.focus === true) return packBare(build, clustering);
    return packGraph(build, clustering);
  }

  /** Resolves once every build asked for so far has finished, failed or stopped. */
  idle(): Promise<void> {
    return this.chain;
  }

  /** Never rejects: a rejected link of the chain would skip every build after it. */
  private async run(job: Job): Promise<void> {
    const { id } = job.request;
    try {
      await this.build(job);
    } catch (error) {
      try {
        if (error instanceof Stopped) this.post({ type: 'cancelled', id });
        else this.post({ type: 'error', id, message: messageOf(error) });
      } catch (postError) {
        console.error('The graph worker could not answer', postError);
      }
    } finally {
      this.jobs.delete(id);
    }
  }

  private async checkpoint(job: Job): Promise<void> {
    await nextTask();
    if (job.stopped) throw new Stopped();
  }

  private progress(job: Job, stage: GraphStage): void {
    this.post({ type: 'progress', id: job.request.id, stage });
  }

  private database(): Promise<ArchiveDb> {
    if (!this.connection) {
      const opening = this.open();
      this.connection = opening;
      // A failed open is tried again by the next build.
      opening.catch(() => {
        if (this.connection === opening) this.connection = undefined;
      });
    }
    return this.connection;
  }

  private async build(job: Job): Promise<void> {
    const { id, filters } = job.request;
    await this.checkpoint(job);
    this.progress(job, 'reading');
    const db = await this.database();
    const { archive, cached } = await readArchive(db);
    await this.checkpoint(job);
    // Hashing `large` takes about 0.3 s. With no cached build to compare with, that waits until
    // the layout is done, so the first positions come sooner (BRIEF.md section 12's 5 s).
    let print: string | undefined;
    if (cached) {
      print = graphFingerprint(archive, filters);
      if (cached.fingerprint === print) {
        this.sendCached(job.request, cached);
        return;
      }
      await this.checkpoint(job);
    }

    this.progress(job, 'building');
    const build = buildGraph({ ...archive, removed: [], reading: [] }, filters);
    await this.checkpoint(job);
    this.progress(job, 'clustering');
    const clustering = clusterGraph(build, archive, cached?.clustering.clusters ?? []);
    await this.checkpoint(job);
    this.progress(job, 'placing');
    // Sent before its first places are found, some 0.4 s on `large`, so that the page takes it in
    // meanwhile (BRIEF.md section 12's 5 s).
    const packed = this.pack(job.request, build, clustering);
    this.latest = build;
    this.latestClustering = clustering;
    this.post({ type: 'graph', id, graph: packed.view, cached: false }, packed.transfer);
    const run = startLayout(build, clustering.clusters, cached ? savedPositions(cached) : undefined);
    const report = (final: boolean): void => {
      const xy = run.positions();
      this.post({ type: 'positions', id, xy, completed: run.completed, total: run.total, final }, [xy.buffer]);
    };
    report(run.finished);
    let reported = this.now();
    while (!run.finished) {
      await this.checkpoint(job);
      run.step();
      // The last positions are reported once, as final, after the loop.
      if (run.completed < run.total && this.now() - reported >= REPORT_EVERY) {
        report(false);
        reported = this.now();
      }
    }
    if (run.completed > 0) report(true);

    try {
      print ??= graphFingerprint(archive, filters);
      await writeCache(db, { format: CACHE_FORMAT, fingerprint: print, build, clustering, positions: run.positions() });
    } catch (error) {
      // The graph is shown all the same; the next open builds it again.
      console.warn('The graph could not be cached', error);
    }
    this.post({ type: 'done', id, cached: false });
  }

  private sendCached(request: BuildRequest, cached: CachedGraph): void {
    const { id } = request;
    const packed = this.pack(request, cached.build, cached.clustering);
    this.latest = cached.build;
    this.latestClustering = cached.clustering;
    this.post({ type: 'graph', id, graph: packed.view, cached: true }, packed.transfer);
    const xy = cached.positions.slice();
    this.post({ type: 'positions', id, xy, completed: 0, total: 0, final: true }, [xy.buffer]);
    this.post({ type: 'done', id, cached: true });
  }
}
