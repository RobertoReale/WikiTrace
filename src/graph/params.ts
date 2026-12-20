// Every constant of the graph build and its clusters (BRIEF.md section 10), in one object: the
// build and the clustering take it as an argument, so a test can shrink a cap without building 10,000 subjects, and the cache of a
// build can be keyed on it. The layout's constants (BRIEF.md section 12) are a second object, at
// the end, for the same reasons.

export interface GraphParams {
  /** How far back an inferred trail looks for a page that links to the one visited, in ms. */
  inferWindowMs: number;
  /** What an inferred trail weighs against one the archive saw. */
  inferredFactor: number;
  /** A `link` edge's weight before the degree correction, one way and both ways. */
  linkOneWay: number;
  linkBothWays: number;
  /** An `about` edge's weight before the correction by how many articles have the tag. */
  aboutWeight: number;
  /** The lowest weight a `shared` edge is kept at. */
  sharedMinWeight: number;
  /** A tag on more than this share of the subjects that have tags says nothing, and is ignored. */
  sharedMaxShare: number;
  /** A tag on more than this many subjects is ignored. */
  sharedMaxSubjects: number;
  /** A `link` or `shared` edge survives pruning if it is among this many heaviest of either end. */
  pruneKeep: number;
  /** The most subjects a build shows: the most visited, then the most recent. */
  maxNodes: number;
  /** The most edges a build shows: the heaviest. */
  maxEdges: number;
  /** The seed of Louvain's random numbers, so that the same graph gives the same clusters. */
  clusterSeed: number;
  /** Louvain's resolution: above 1, more and smaller clusters. */
  clusterResolution: number;
  /** A cluster with fewer subjects joins the neighbour cluster it is most connected to. */
  minClusterSize: number;
  /** How many subjects, the most connected inside it, name a cluster. */
  nameSubjects: number;
  /** The share of members (Jaccard) a cluster must have in common with one of the last build to keep its id. */
  keepJaccard: number;
}

export const GRAPH_PARAMS: Readonly<GraphParams> = Object.freeze({
  inferWindowMs: 30 * 60_000,
  inferredFactor: 0.5,
  linkOneWay: 1,
  linkBothWays: 1.6,
  aboutWeight: 1.2,
  sharedMinWeight: 0.6,
  sharedMaxShare: 0.05,
  sharedMaxSubjects: 50,
  pruneKeep: 6,
  maxNodes: 10_000,
  maxEdges: 60_000,
  clusterSeed: 0x5eed,
  clusterResolution: 1,
  minClusterSize: 5,
  nameSubjects: 3,
  keepJaccard: 0.3,
});

/** The layout's constants (`src/graph/layout.ts`). Distances are in the layout's own units. */
export interface LayoutParams {
  /** The room one subject takes in its cluster's disc at the first placement: a square of this side. */
  nodeSpacing: number;
  /** The least space between two cluster discs at the first placement. */
  clusterGap: number;
  /** ForceAtlas2 iterations of the small layout that places the clusters. */
  clusterIterations: number;
  /** Above this many clusters, their layout uses Barnes-Hut too; below, it compares every pair. */
  clusterBarnesHutAbove: number;
  /** ForceAtlas2 iterations of a layout with no saved positions. */
  iterations: number;
  /** ForceAtlas2 iterations of a layout from saved positions, when no subject is new. */
  refineIterations: number;
  /** ForceAtlas2 iterations of one step: the most work done between two chances to stop or report. */
  stepIterations: number;
  /** ForceAtlas2's repulsion: the larger, the more spread out. */
  scalingRatio: number;
  /** ForceAtlas2's pull towards the centre, in its strong mode, which keeps loose components near. */
  gravity: number;
  /** Barnes-Hut's accuracy: a region further than its size divided by this counts as one body. */
  barnesHutTheta: number;
  /** The share of its way back a subject with a saved position goes after each step of a refinement. */
  hold: number;
  /** How far from their neighbours' average new subjects start, in nodeSpacing units, so that two never coincide. */
  jitter: number;
}

export const LAYOUT_PARAMS: Readonly<LayoutParams> = Object.freeze({
  nodeSpacing: 10,
  clusterGap: 20,
  clusterIterations: 200,
  clusterBarnesHutAbove: 500,
  iterations: 200,
  refineIterations: 30,
  stepIterations: 4,
  scalingRatio: 1,
  gravity: 0.05,
  barnesHutTheta: 0.5,
  hold: 0.5,
  jitter: 0.5,
});
