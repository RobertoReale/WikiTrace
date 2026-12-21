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

/**
 * The Map's constants (`src/graph/map.ts`, PLAN.md task 5.4). Distances are in the map's own
 * units, which the Map draws as CSS pixels when it has the room.
 */
export interface MapParams {
  /** The most clusters drawn as bubbles: the largest; the others are counted and listed. */
  maxBubbles: number;
  /** The radius of the largest cluster's bubble; the others' areas are in proportion to their subjects. */
  maxRadius: number;
  /** The least radius, so that a cluster of five can still be pointed at. */
  minRadius: number;
  /** The size of a label's text. */
  fontSize: number;
  /** The distance from one line of a label to the next: its name, then its count. */
  lineHeight: number;
  /** The space between a bubble and its label. */
  labelGap: number;
  /** The widest a label is given: a longer name is cut short, with an ellipsis. */
  maxLabelWidth: number;
  /** The width a character is reckoned at, in `fontSize`s, to give a label its room before it is measured. */
  charWidth: number;
  /** The least space between two bubbles with their labels. */
  gap: number;
  /** How many of its strongest connections each bubble draws. */
  linksPerBubble: number;
  /** The space between the connected clusters and the groups set apart below them, which holds their caption. */
  apartGap: number;
  /** The widest row of groups set apart when the connected clusters are narrower. */
  apartMinWidth: number;
  /** The empty border around everything. */
  margin: number;
}

export const MAP_PARAMS: Readonly<MapParams> = Object.freeze({
  maxBubbles: 60,
  maxRadius: 56,
  minRadius: 10,
  fontSize: 12,
  lineHeight: 15,
  labelGap: 5,
  maxLabelWidth: 150,
  charWidth: 0.6,
  gap: 8,
  linksPerBubble: 3,
  apartGap: 44,
  apartMinWidth: 640,
  margin: 16,
});

/**
 * Focus's constants (`src/graph/focus.ts`, PLAN.md task 5.5). Distances are in the layout's own
 * units, which the renderer scales to the canvas.
 */
export interface FocusParams {
  /** The most subjects drawn, the one in the centre included (BRIEF.md section 11): the heaviest neighbours are kept. */
  maxSubjects: number;
  /** The space given to each subject along its ring. */
  spacing: number;
  /** The least radius of the ring one step away. */
  firstRadius: number;
  /** The least distance from the ring one step away to the ring two steps away. */
  ringGap: number;
}

export const FOCUS_PARAMS: Readonly<FocusParams> = Object.freeze({
  maxSubjects: 150,
  spacing: 1,
  firstRadius: 4,
  ringGap: 4,
});
