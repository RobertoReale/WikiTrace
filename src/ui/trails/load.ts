// The Trails view's reading of the archive (PLAN.md task 6.2): the sessions, newest first, a few
// at a time as the owner scrolls, so that opening the tab reads the last days and not two years.
//
// Visits are read back from the newest through the `time` index, a stretch of time at a time: a
// stretch is a key range, so visits that share a millisecond are never split between two reads,
// and its length adapts to how densely the owner read then. A session is handed over only once
// nothing older can join it (`takeComplete`). The pages and facts of each batch are read with it;
// the facts give the titles and the links an origin is inferred from, and are dropped once the
// batch's trees are made. The aliases are read once, when the reader starts, and every visit is
// resolved through them, as the graph does: a visit that came from a redirect since merged into
// its target still names the redirect as its `from`.

import { linksThrough, resolveVisits, sessionOf, takeComplete, type Session } from '../../core/sessions';
import type { Facts, PageKind, SiteId, Visit } from '../../core/types';
import { read, type ArchiveDb, type StoreName } from '../../db/index';
import { subjectLabel } from '../../graph/build';

/** A change to one of these stores can change the sessions. */
export const TRAIL_STORES: readonly StoreName[] = ['visits', 'pages', 'facts', 'aliases'];

/** What a session shows of a page. */
export interface TrailPage {
  key: string;
  site: SiteId;
  kind: PageKind;
  url: string;
  /** As the graph and the Library name the page. */
  title: string;
}

export interface TrailBatch {
  /** Newest first, each older than every session handed over before. */
  sessions: Session<Visit>[];
  /** The pages of these sessions and the origins they name, those the archive still holds. */
  pages: Map<string, TrailPage>;
  /** Nothing older is left. */
  done: boolean;
}

/** About how many visits one read takes: enough to rarely need a second, few enough to stay short. */
const VISITS_PER_READ = 600;
const HOUR = 3_600_000;
const MIN_SPAN = HOUR;
const MAX_SPAN = 400 * 24 * HOUR;

export class TrailReader {
  private readonly db: ArchiveDb;
  private bounds: { newest: number; oldest: number } | null | undefined;
  /** Alias key to the key it points to, read with the bounds: a visit's `from` may still name a merged redirect. */
  private aliases: ReadonlyMap<string, string> = new Map();
  /** Every visit at or after this time has been read. */
  private readFrom = 0;
  private span = 7 * 24 * HOUR;
  private pending: Visit[] = [];
  private exhausted = false;

  constructor(db: ArchiveDb) {
    this.db = db;
  }

  /** The next sessions, at least `wanted` of them unless fewer are left. */
  async next(wanted: number): Promise<TrailBatch> {
    if (this.bounds === undefined) {
      const { bounds, aliases } = await read(this.db, ['visits', 'aliases'], async (tx) => {
        const index = tx.objectStore('visits').index('time');
        const [last, first, records] = await Promise.all([index.openCursor(null, 'prev'), index.openCursor(null, 'next'), tx.objectStore('aliases').getAll()]);
        return {
          bounds: last && first ? { newest: last.value.time, oldest: first.value.time } : null,
          aliases: new Map(records.map((record) => [record.alias, record.key])),
        };
      });
      this.bounds = bounds;
      this.aliases = aliases;
      if (this.bounds === null) this.exhausted = true;
      else this.readFrom = this.bounds.newest + 1;
    }
    const groups: Visit[][] = [];
    while (groups.length < wanted && !this.exhausted && this.bounds) {
      const to = this.readFrom;
      const from = Math.max(to - this.span, this.bounds.oldest);
      const stored = await read(this.db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll(IDBKeyRange.bound(from, to, false, true)));
      const visits = resolveVisits(stored, this.aliases);
      this.readFrom = from;
      this.exhausted = from <= this.bounds.oldest;
      const step = takeComplete([...this.pending, ...visits], from, this.exhausted);
      groups.push(...step.complete);
      this.pending = step.pending;
      // The next stretch is as long as this one would have had to be to hold about VISITS_PER_READ.
      const scale = visits.length === 0 ? 4 : VISITS_PER_READ / visits.length;
      this.span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, Math.round(this.span * Math.min(4, Math.max(0.25, scale)))));
    }
    const done = this.exhausted && this.pending.length === 0;
    if (groups.length === 0) return { sessions: [], pages: new Map(), done };

    const keys = new Set<string>();
    for (const group of groups) {
      for (const visit of group) {
        keys.add(visit.page);
        if (visit.from !== undefined) keys.add(visit.from);
      }
    }
    const { pages, facts } = await read(this.db, ['pages', 'facts'], async (tx) => {
      const list = [...keys];
      const [pageRecords, factRecords] = await Promise.all([
        Promise.all(list.map((key) => tx.objectStore('pages').get(key))),
        Promise.all(list.map((key) => tx.objectStore('facts').get(key))),
      ]);
      const factsOf = new Map<string, Facts>();
      for (const record of factRecords) if (record) factsOf.set(record.key, record);
      const pageOf = new Map<string, TrailPage>();
      for (const page of pageRecords) {
        if (!page) continue;
        pageOf.set(page.key, { key: page.key, site: page.site, kind: page.kind, url: page.url, title: subjectLabel({ page, facts: factsOf.get(page.key) }) });
      }
      return { pages: pageOf, facts: factsOf };
    });
    const linksTo = linksThrough((key) => facts.get(key));
    return { sessions: groups.map((group) => sessionOf(group, linksTo)), pages, done };
  }
}
