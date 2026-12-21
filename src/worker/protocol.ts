// The graph worker's message protocol (BRIEF.md section 12, PLAN.md task 4.4): what the page asks
// for and what the worker answers. Building, clustering and layout run only in the worker
// (PLAN.md section 2, invariant 4), so everything the page receives must be cheap to take in on
// its own thread.
//
// That decides the shape of `GraphView`. Structured clone unpacks objects one by one on the
// receiving thread: on `large`, the build's 45,000 edges as objects took 100 to 300 ms to unpack,
// as typed arrays nothing. So edges travel as parallel typed arrays and their reasons stay in the
// worker; the 10,000 subjects, which a renderer and a search need as text, travel as objects
// (about 20 ms). Positions are a `Float32Array` whose buffer is transferred, not copied.

import type { PageTopic } from '../core/topics';
import type { GraphCounts, GraphEdge, GraphFilters, GraphNode } from '../graph/build';
import type { Cluster } from '../graph/clusters';
import type { FocusCounts, FocusSteps } from '../graph/focus';
import type { ClusterMap } from '../graph/map';

// ---------------------------------------------------------------------------------------------
// Page to worker

/**
 * Build the graph within `filters`, or open it from the cache when the archive and the
 * parameters have not changed since the last build. A new `build` supersedes every earlier one.
 */
export interface BuildRequest {
  type: 'build';
  /** Chosen by the page, increasing: every answer carries it, so answers to an older request can be told apart. */
  id: number;
  filters: GraphFilters;
  /**
   * Whether the Map's view is wanted (PLAN.md task 5.4): the clusters placed as bubbles, and no
   * subjects or edges, which the Map does not draw. Only the Map asks: the placing is quick, yet
   * it would delay every other view's first positions. The build is the same, and so is its cache.
   */
  map?: boolean;
  /**
   * Whether this is Focus's build (PLAN.md task 5.5): the graph without its subjects and edges,
   * which Focus does not draw; it asks for one subject's surroundings at a time (`FocusRequest`).
   * The build is the same, and so is its cache.
   */
  focus?: boolean;
}

/** Stop the build `id` as soon as possible; the worker answers `cancelled`. */
export interface CancelRequest {
  type: 'cancel';
  id: number;
}

/**
 * The edges of one subject, with their reasons, in the graph the worker last sent (PLAN.md task
 * 5.2): what a subject's panel lists. Answered at once, even while a build runs, without
 * superseding it.
 */
export interface ConnectionsRequest {
  type: 'connections';
  /** Chosen by the page, increasing, in a sequence of its own: the answer carries it. */
  id: number;
  /** The subject's id. */
  node: string;
}

/**
 * One subject and its surroundings in the graph the worker last sent (PLAN.md task 5.5): the
 * neighbours up to `steps` away, the heaviest up to the limit, placed around it. Answered at once,
 * like `connections`: choosing the neighbourhood and placing it are the worker's, never the page's
 * (PLAN.md section 2, invariant 4).
 */
export interface FocusRequest {
  type: 'focus';
  /** Chosen by the page, increasing, in the sequence of `connections`: the answer carries it. */
  id: number;
  /** The subject in the centre. */
  node: string;
  steps: FocusSteps;
}

export type ToGraphWorker = BuildRequest | CancelRequest | ConnectionsRequest | FocusRequest;

// ---------------------------------------------------------------------------------------------
// Worker to page

/** What the worker is doing before the layout's own progress, which `positions` reports. */
export type GraphStage = 'reading' | 'building' | 'clustering' | 'placing';

/** A subject as the page receives it: the build's node with its cluster and topic. */
export interface GraphViewNode extends GraphNode {
  /** Its cluster's index in `GraphView.clusters`. */
  cluster: number;
  /** Its topic: its pages' best, else its neighbours' majority, else `unsorted`. */
  topic: PageTopic;
}

/** A cluster as the page receives it: its members are the nodes whose `cluster` is its index. */
export interface GraphViewCluster extends Omit<Cluster, 'members'> {
  /** How many subjects it has. */
  size: number;
}

/**
 * The build's edges, edge `i` at index `i` of each array, in the build's order. Each edge's reason
 * stays in the worker: the page asks for the few it shows.
 */
export interface GraphViewEdges {
  /** Index of the source in `GraphView.nodes`. */
  source: Uint32Array;
  /** Index of the target in `GraphView.nodes`. */
  target: Uint32Array;
  /** Index of the type in `EDGE_TYPES`. */
  type: Uint8Array;
  weight: Float32Array;
}

export interface GraphView {
  /** In the build's order, which is the order of every `positions` array. Empty in the Map's view. */
  nodes: GraphViewNode[];
  /** Empty in the Map's view. */
  edges: GraphViewEdges;
  /** The largest first, then in id order. */
  clusters: GraphViewCluster[];
  /** The clusters placed as bubbles, in the Map's view only (PLAN.md task 5.4): a layout, so made here. */
  map?: ClusterMap;
  counts: GraphCounts;
}

/** Where the build is, before the layout starts. */
export interface ProgressMessage {
  type: 'progress';
  id: number;
  stage: GraphStage;
}

/** The graph, once built and clustered or read from the cache. Positions follow. */
export interface GraphMessage {
  type: 'graph';
  id: number;
  graph: GraphView;
  /** Whether it came from the cache: then one final `positions` follows at once. */
  cached: boolean;
}

/**
 * Positions of every node, x then y in the order of `GraphView.nodes`: the first placement at
 * once, then the layout's progress about four times a second, then the final ones. The buffer is
 * transferred.
 */
export interface PositionsMessage {
  type: 'positions';
  id: number;
  xy: Float32Array;
  /** Layout iterations made so far, and in all: `completed / total` is the progress to show. */
  completed: number;
  total: number;
  /** Whether these are the last positions of this build. */
  final: boolean;
}

/** The build is finished, and saved in the cache when it was not read from it. */
export interface DoneMessage {
  type: 'done';
  id: number;
  cached: boolean;
}

/** The build stopped because it was cancelled or superseded; nothing more comes for it. */
export interface CancelledMessage {
  type: 'cancelled';
  id: number;
}

/** The build failed; nothing more comes for it. The worker itself goes on working. */
export interface ErrorMessage {
  type: 'error';
  id: number;
  message: string;
}

/** The answer to a `connections` request. */
export interface ConnectionsMessage {
  type: 'connections';
  id: number;
  node: string;
  /**
   * The edges whose source or target is `node`, in the build's order, with their reasons; null
   * when the worker holds no graph with that subject, as after a restart, before the next graph.
   */
  edges: GraphEdge[] | null;
}

/** A subject's surroundings, as Focus draws them. */
export interface FocusView {
  /**
   * The subjects shown, the one in the centre first and then the heaviest neighbours, and the
   * edges between them. Their clusters are indices in `graph.clusters`, every cluster of the build.
   */
  graph: GraphView;
  /** Where each subject is drawn, x then y in the order of `graph.nodes`. Transferred. */
  xy: Float32Array;
  /** How many steps away each subject is, in the order of `graph.nodes`: 0 for the one in the centre. */
  rings: Uint8Array;
  /** The neighbours there are at each distance, and those shown: the rest are hidden by the limit. */
  found: FocusCounts;
  shown: FocusCounts;
  /** Every edge of the subject in the centre, with its reason, in the build's order: what its panel lists. */
  connections: GraphEdge[];
  /** The label of each subject at the other end of `connections`, shown or not, by id. */
  names: Record<string, string>;
}

/** The answer to a `focus` request. */
export interface FocusMessage {
  type: 'focus';
  id: number;
  node: string;
  steps: FocusSteps;
  /** Null when the worker holds no graph with that subject, as after a restart, or when the subject is not in the graph. */
  focus: FocusView | null;
}

export type FromGraphWorker = ProgressMessage | GraphMessage | PositionsMessage | DoneMessage | CancelledMessage | ErrorMessage | ConnectionsMessage | FocusMessage;
