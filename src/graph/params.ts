// Every constant of the graph build (BRIEF.md section 10), in one object: the build takes it as an
// argument, so a test can shrink a cap without building 10,000 subjects, and the cache of a
// build can be keyed on it.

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
});
