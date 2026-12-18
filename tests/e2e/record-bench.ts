// Bundled by record.spec.ts and run in the extension's service worker: `fill` records the
// `large` synthetic archive through `recordVisits`; after the browser is reopened on the same
// profile, `prepare` and `recordOne` time single live visits in a service worker that starts as
// in real use, without the generator's hundreds of thousands of objects in its heap. Not part
// of the extension's build.

import type { VisitInput } from '../../src/core/visits';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits, type RecordCounts } from '../../src/db/record';
import { archivePreset } from '../fixtures/archive';

/** The archive of BRIEF.md section 12's budget for one live visit. */
export const ARCHIVE_VISITS = 100_000;
// Each write costs about 0.4 ms in Chromium, and a page is written once per batch it is in:
// large batches fill the archive faster.
const BATCH = 50_000;
const YEAR = 365 * 24 * 3600 * 1000;

export interface Filled {
  pages: number;
  visits: number;
  /** How long filling took, in ms. */
  took: number;
}

export interface Timed {
  /** From the call to its transaction's end, in ms. */
  took: number;
  counts: RecordCounts;
}

export interface RecordBench {
  fill(): Promise<Filled>;
  prepare(): Promise<number>;
  recordOne(index: number): Promise<Timed>;
}

async function fill(): Promise<Filled> {
  const started = performance.now();
  const { archive } = archivePreset('large');
  const db = await openArchive();
  for (const alias of archive.aliases) await mergePages(db, alias.alias, alias.key);

  const urls = new Map(archive.pages.map((page) => [page.key, page.url]));
  const titles = new Map(archive.pages.map((page) => [page.key, page.title]));
  // `large` has fewer visits than the budget's archive: the same visits again, years earlier,
  // make up the rest, as an owner with a longer history would have them.
  const inputs: VisitInput[] = [];
  for (let round = 0; inputs.length < ARCHIVE_VISITS; round++) {
    for (const visit of archive.visits) {
      if (inputs.length === ARCHIVE_VISITS) break;
      const input: VisitInput = {
        url: urls.get(visit.page) ?? '',
        time: visit.time - round * 3 * YEAR,
        how: visit.how,
        source: visit.source,
      };
      const title = titles.get(visit.page);
      if (title !== undefined) input.title = title;
      const from = visit.from === undefined ? undefined : urls.get(visit.from);
      if (from !== undefined) input.fromUrl = from;
      inputs.push(input);
    }
  }
  for (let start = 0; start < inputs.length; start += BATCH) {
    await recordVisits(db, inputs.slice(start, start + BATCH));
  }
  const [pages, visits] = await read(db, ['pages', 'visits'], (tx) =>
    Promise.all([tx.objectStore('pages').count(), tx.objectStore('visits').count()]),
  );
  db.close();
  return { pages, visits, took: performance.now() - started };
}

let db: ArchiveDb | undefined;
let sample: string[] = [];

/** Opens the archive in the service worker and picks the pages to visit; resolves with its visit count. */
async function prepare(): Promise<number> {
  db = await openArchive();
  const [pages, visits] = await read(db, ['pages', 'visits'], (tx) =>
    Promise.all([tx.objectStore('pages').getAll(null, 500), tx.objectStore('visits').count()]),
  );
  sample = pages.map((page) => page.url);
  return visits;
}

/** A new live visit to a page already in the archive, followed from another one. */
async function recordOne(index: number): Promise<Timed> {
  const page = sample[(index * 37) % sample.length];
  const from = sample[(index * 101 + 1) % sample.length];
  if (!db || page === undefined || from === undefined) throw new Error('prepare() first');
  const visit: VisitInput = { url: page, time: Date.UTC(2026, 11, 1) + index * 60_000, fromUrl: from, how: 'link', source: 'live' };
  const started = performance.now();
  const counts = await recordVisits(db, [visit]);
  return { took: performance.now() - started, counts };
}

(globalThis as unknown as { recordBench: RecordBench }).recordBench = { fill, prepare, recordOne };
