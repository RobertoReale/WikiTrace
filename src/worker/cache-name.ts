// Where the graph cache (`cache.ts`) is kept and which version it is, apart from the code that
// makes it: pages that only read a field of the record, as the popup reads a page's topic, need
// these two constants without the graph's libraries.

/** The record's name in `derived`. */
export const CACHE_NAME = 'graph';

/**
 * The version of the record and of the code that makes it. Raise it whenever the record's shape or
 * what `buildGraph`, `clusterGraph` or the layout give for the same input changes: a record of
 * another version is not read, so no build of the old code is taken for one of the new.
 * The parameters need no raise: they are part of the fingerprint.
 */
export const CACHE_FORMAT = 3;
