// A build and its clusters in the form the page receives (src/worker/protocol.ts): nodes with
// their cluster and topic, edges as parallel typed arrays, clusters without their member lists.
// Pure, no browser API.

import { UNSORTED } from '../core/topics';
import { EDGE_TYPES, type GraphBuild } from '../graph/build';
import type { Clustering } from '../graph/clusters';
import type { GraphView, GraphViewNode } from './protocol';

export interface Packed {
  view: GraphView;
  /** The buffers of `view`'s typed arrays, to transfer rather than copy. */
  transfer: ArrayBuffer[];
}

export function packGraph(build: GraphBuild, clustering: Clustering): Packed {
  const clusterIndex = new Map(clustering.clusters.map((cluster, index) => [cluster.id, index]));
  const nodes = build.nodes.map((node): GraphViewNode => ({
    ...node,
    cluster: clusterIndex.get(clustering.clusterOf.get(node.id) ?? '') ?? 0,
    topic: clustering.nodeTopics.get(node.id)?.topic ?? UNSORTED,
  }));

  const nodeIndex = new Map(build.nodes.map((node, index) => [node.id, index]));
  const typeIndex = new Map(EDGE_TYPES.map((type, index) => [type, index]));
  const count = build.edges.length;
  const source = new Uint32Array(count);
  const target = new Uint32Array(count);
  const type = new Uint8Array(count);
  const weight = new Float32Array(count);
  build.edges.forEach((edge, i) => {
    const from = nodeIndex.get(edge.source);
    const to = nodeIndex.get(edge.target);
    // The build only keeps edges between the subjects it shows.
    if (from === undefined || to === undefined) throw new Error(`Edge ${edge.source}–${edge.target} names a subject the build does not show`);
    source[i] = from;
    target[i] = to;
    type[i] = typeIndex.get(edge.type) ?? 0;
    weight[i] = edge.weight;
  });

  const clusters = clustering.clusters.map(({ members, ...cluster }) => ({ ...cluster, size: members.length }));
  return {
    view: { nodes, edges: { source, target, type, weight }, clusters, counts: build.counts },
    transfer: [source.buffer, target.buffer, type.buffer, weight.buffer],
  };
}
