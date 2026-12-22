// The graph cache (PLAN.md task 4.4): the last finished build, its clusters and positions, in the
// `derived` store under the fingerprint of the archive and parameters it came from. Derived data
// (BRIEF.md section 4): it can be thrown away and built again.
//
// One record, the last build. When its fingerprint matches, the graph opens from it; when it does
// not, its clusters and positions still seed the next build, so ids, colours and places carry
// over (BRIEF.md sections 10 and 12).

import type { Archive } from '../core/types';
import { read, write, type ArchiveDb } from '../db/index';
import type { GraphBuild, GraphFilters } from '../graph/build';
import type { Clustering } from '../graph/clusters';
import { positionsById, type SavedPositions } from '../graph/layout';
import { GRAPH_PARAMS, LAYOUT_PARAMS, type GraphParams, type LayoutParams } from '../graph/params';
import { fingerprint } from './fingerprint';

/** The record's name in `derived`. */
export const CACHE_NAME = 'graph';

/**
 * The version of the record and of the code that makes it. Raise it whenever the record's shape or
 * what `buildGraph`, `clusterGraph` or the layout give for the same input changes: a record of
 * another version is not read, so no build of the old code is taken for one of the new.
 * The parameters need no raise: they are part of the fingerprint.
 */
export const CACHE_FORMAT = 3;

export interface CachedGraph {
  format: number;
  fingerprint: string;
  build: GraphBuild;
  clustering: Clustering;
  /** The finished layout, x then y of each node in the order of `build.nodes`. */
  positions: Float32Array;
}

/** What a build reads of the archive: `removed` and `reading` play no part in it. */
export type GraphArchive = Pick<Archive, 'pages' | 'visits' | 'aliases' | 'facts' | 'overrides'>;

/** Reads what a build needs and the cached record, in one transaction, so both are of one moment. */
export async function readArchive(db: ArchiveDb): Promise<{ archive: GraphArchive; cached: CachedGraph | undefined }> {
  return read(db, ['pages', 'visits', 'aliases', 'facts', 'overrides', 'derived'], async (tx) => {
    const [pages, visits, aliases, facts, overrides, record] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('visits').getAll(),
      tx.objectStore('aliases').getAll(),
      tx.objectStore('facts').getAll(),
      tx.objectStore('overrides').getAll(),
      tx.objectStore('derived').get(CACHE_NAME),
    ]);
    return { archive: { pages, visits, aliases, facts, overrides }, cached: asCached(record?.value) };
  });
}

/** The record, if it is one of this version. */
function asCached(value: unknown): CachedGraph | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Partial<CachedGraph>;
  if (record.format !== CACHE_FORMAT || typeof record.fingerprint !== 'string' || !(record.positions instanceof Float32Array)) return undefined;
  return record as CachedGraph;
}

export async function writeCache(db: ArchiveDb, record: CachedGraph): Promise<void> {
  await write(db, ['derived'], (tx) => tx.objectStore('derived').put({ name: CACHE_NAME, value: record }));
}

/** Filters in one form for every way of writing them: a list's order does not change a build. */
function normalFilters(filters: GraphFilters): unknown {
  return {
    from: filters.from ?? null,
    to: filters.to ?? null,
    sites: filters.sites ? [...filters.sites].sort() : null,
    edgeTypes: filters.edgeTypes ? [...new Set(filters.edgeTypes)].sort() : null,
  };
}

/** The fingerprint of a build: the archive it reads, its filters and every parameter. */
export function graphFingerprint(
  archive: GraphArchive,
  filters: GraphFilters,
  graphParams: GraphParams = GRAPH_PARAMS,
  layoutParams: LayoutParams = LAYOUT_PARAMS,
): string {
  return fingerprint(
    CACHE_FORMAT,
    normalFilters(filters),
    graphParams,
    layoutParams,
    archive.pages,
    archive.visits,
    archive.aliases,
    archive.facts,
    archive.overrides,
  );
}

/** The cached layout's positions by node id, to start the next one from. */
export function savedPositions(cached: CachedGraph): SavedPositions {
  return positionsById(
    cached.build.nodes.map((node) => node.id),
    cached.positions,
  );
}
