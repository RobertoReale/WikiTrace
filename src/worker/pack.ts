// A build and its clusters in the form the page receives (src/worker/protocol.ts): nodes with
// their cluster and topic, edges as parallel typed arrays, clusters without their member lists.
// Pure, no browser API.

import { UNSORTED } from '../core/topics';
import { EDGE_TYPES, type GraphBuild, type GraphEdge, type GraphNode } from '../graph/build';
import type { Clustering } from '../graph/clusters';
import type { Focus } from '../graph/focus';
import { mapClusters } from '../graph/map';
import type { FocusView, GraphView, GraphViewCluster, GraphViewEdges, GraphViewNode } from './protocol';

export interface Packed {
  view: GraphView;
  /** The buffers of `view`'s typed arrays, to transfer rather than copy. */
  transfer: ArrayBuffer[];
}

const typeIndex = new Map(EDGE_TYPES.map((type, index) => [type, index]));

function packClusters(clustering: Clustering): GraphViewCluster[] {
  return clustering.clusters.map(({ members, ...cluster }) => ({ ...cluster, size: members.length }));
}

function packNodes(nodes: readonly GraphNode[], clustering: Clustering): GraphViewNode[] {
  const clusterIndex = new Map(clustering.clusters.map((cluster, index) => [cluster.id, index]));
  return nodes.map((node): GraphViewNode => ({
    ...node,
    cluster: clusterIndex.get(clustering.clusterOf.get(node.id) ?? '') ?? 0,
    topic: clustering.nodeTopics.get(node.id)?.topic ?? UNSORTED,
  }));
}

/** `edges` as typed arrays, their ends as indices of `nodes`, which must hold every end. */
function packEdges(edges: readonly GraphEdge[], nodes: readonly GraphNode[]): GraphViewEdges {
  const nodeIndex = new Map(nodes.map((node, index) => [node.id, index]));
  const count = edges.length;
  const source = new Uint32Array(count);
  const target = new Uint32Array(count);
  const type = new Uint8Array(count);
  const weight = new Float32Array(count);
  edges.forEach((edge, i) => {
    const from = nodeIndex.get(edge.source);
    const to = nodeIndex.get(edge.target);
    // The build only keeps edges between the subjects it shows.
    if (from === undefined || to === undefined) throw new Error(`Edge ${edge.source}–${edge.target} names a subject the build does not show`);
    source[i] = from;
    target[i] = to;
    type[i] = typeIndex.get(edge.type) ?? 0;
    weight[i] = edge.weight;
  });
  return { source, target, type, weight };
}

function buffersOf(edges: GraphViewEdges): ArrayBuffer[] {
  return [edges.source.buffer, edges.target.buffer, edges.type.buffer, edges.weight.buffer] as ArrayBuffer[];
}

function noEdges(): GraphViewEdges {
  return { source: new Uint32Array(0), target: new Uint32Array(0), type: new Uint8Array(0), weight: new Float32Array(0) };
}

export function packGraph(build: GraphBuild, clustering: Clustering): Packed {
  const edges = packEdges(build.edges, build.nodes);
  return {
    view: { nodes: packNodes(build.nodes, clustering), edges, clusters: packClusters(clustering), counts: build.counts },
    transfer: buffersOf(edges),
  };
}

/**
 * The Map's view of a build (PLAN.md task 5.4): its clusters placed as bubbles, without the
 * subjects and edges, which the Map does not draw: its page takes in the clusters and bubbles,
 * kilobytes, rather than 10,000 subjects and 60,000 edges on `large`.
 */
export function packMap(build: GraphBuild, clustering: Clustering): Packed {
  const view: GraphView = { nodes: [], edges: noEdges(), clusters: packClusters(clustering), map: mapClusters(build, clustering), counts: build.counts };
  return { view, transfer: [] };
}

/**
 * Focus's view of a build (PLAN.md task 5.5): its counts and clusters, without the subjects and
 * edges, which Focus asks for one neighbourhood at a time (`packFocus`).
 */
export function packBare(build: GraphBuild, clustering: Clustering): Packed {
  return { view: { nodes: [], edges: noEdges(), clusters: packClusters(clustering), counts: build.counts }, transfer: [] };
}

/** One subject's surroundings (src/graph/focus.ts) as Focus draws them, with the reasons its panel lists. */
export function packFocus(build: GraphBuild, clustering: Clustering, focus: Focus): { view: FocusView; transfer: ArrayBuffer[] } {
  const byId = new Map(build.nodes.map((node) => [node.id, node]));
  const nodes = focus.subjects.map((subject) => {
    const node = byId.get(subject.id);
    if (!node) throw new Error(`Focus names a subject the build does not show: ${subject.id}`);
    return node;
  });
  const edges = packEdges(
    focus.edges.flatMap((e) => build.edges[e] ?? []),
    nodes,
  );
  const connections = build.edges.filter((edge) => edge.source === focus.centre || edge.target === focus.centre);
  const names: Record<string, string> = {};
  for (const edge of connections) {
    const other = edge.source === focus.centre ? edge.target : edge.source;
    names[other] = byId.get(other)?.label ?? other;
  }
  const rings = Uint8Array.from(focus.subjects, (subject) => subject.steps);
  const view: FocusView = {
    graph: { nodes: packNodes(nodes, clustering), edges, clusters: packClusters(clustering), counts: build.counts },
    xy: focus.xy,
    rings,
    found: focus.found,
    shown: focus.shown,
    connections,
    names,
  };
  return { view, transfer: [...buffersOf(edges), focus.xy.buffer as ArrayBuffer, rings.buffer] };
}
