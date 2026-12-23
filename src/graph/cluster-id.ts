// How a cluster's id is written, apart from the code that clusters (`clusters.ts`): pages that only
// read an id, as Explore's filters read the cluster the Map opened them on, need these two
// constants without the clustering library, which runs only in the graph worker (PLAN.md section
// 2, invariant 4; tests/unit/invariants.test.ts).

/**
 * What every cluster id starts with. Ids are override keys too, so they must never be a page key:
 * a page key starts with its site, and a node id is a page key or a Wikidata item.
 */
export const CLUSTER_PREFIX = 'cluster:';

/** What the id of a group of unconnected subjects starts with; its topic follows. */
export const UNCONNECTED_PREFIX = `${CLUSTER_PREFIX}unconnected:`;
