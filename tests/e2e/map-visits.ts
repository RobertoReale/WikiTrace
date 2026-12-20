// Bundled by map.spec.ts and run in an extension page: `add` records new visits through
// `recordVisits`, as live tracking would, some to pages already in the archive and some to new
// ones; `dropCache` forgets the cached graph, so that the next build starts from nothing. Not part
// of the extension's build.

import type { VisitInput } from '../../src/core/visits';
import { openArchive, read, write } from '../../src/db/index';
import { recordVisits, type RecordCounts } from '../../src/db/record';
import { CACHE_NAME } from '../../src/worker/cache';

export interface MapVisits {
  /** Visits to the first `known` Wikipedia pages of the archive, in key order, and to `fresh` new pages. */
  add(known: number, fresh: number): Promise<RecordCounts>;
  dropCache(): Promise<void>;
}

async function add(known: number, fresh: number): Promise<RecordCounts> {
  const db = await openArchive();
  try {
    const pages = await read(db, ['pages'], (tx) => tx.objectStore('pages').getAll());
    const now = Date.now();
    const inputs: VisitInput[] = pages
      .filter((page) => page.site === 'wikipedia')
      .slice(0, known)
      .map((page, at) => ({ url: page.url, time: now - (at + 1) * 60_000, how: 'link', source: 'live' }));
    for (let at = 1; at <= fresh; at++) {
      inputs.push({ url: `https://it.wikipedia.org/wiki/Pagina_nuova_della_mappa_${String(at)}`, title: `Pagina nuova della mappa ${String(at)}`, time: now - at * 1000, how: 'typed', source: 'live' });
    }
    return await recordVisits(db, inputs);
  } finally {
    db.close();
  }
}

async function dropCache(): Promise<void> {
  const db = await openArchive();
  try {
    await write(db, ['derived'], (tx) => tx.objectStore('derived').delete(CACHE_NAME));
  } finally {
    db.close();
  }
}

(globalThis as unknown as { mapVisits: MapVisits }).mapVisits = { add, dropCache };
