// The automatic top-up (BRIEF.md section 7.2, last point; PLAN.md task 2.7): the history import,
// run again by the service worker at browser start and once a day, from the last cursor minus a
// day of overlap. It catches what live tracking missed (the extension off, broken or paused) and
// what Chrome sync brought from the phone, before Chrome forgets it after about 90 days.
//
// The cursor is the time up to which history has been imported. The first manual import of
// Chrome's history sets it, and the top-up does nothing before. The top-up writes in slices, one
// batch of visits each, and moves the cursor after each: a service worker stopped in the middle
// leaves a valid archive and a cursor no later than what it recorded, and the next top-up goes on
// from there. Recording a visit twice is impossible (`recordVisits`), so the overlap costs only
// the time to find the visits already there.

import { identifyPage } from '../core/keys';
import type { CustomSite } from '../core/sites';
import { read, write, type ArchiveDb } from '../db/index';
import { recordVisits, type VisitInput } from '../db/record';
import { loadSettings } from '../db/settings';
import { loadCustomSites } from '../db/sites';
import { BATCH_SIZE, chosenInputs, collect, type HistoryApi } from './history';

/** The `meta` record that holds the cursor and the last run. */
export const TOP_UP_META = 'topUp';

/** How far before the cursor each top-up starts again: a visit history wrote late is still found. */
export const OVERLAP = 24 * 60 * 60 * 1000;

/** A top-up, as the Import page shows it. */
export interface TopUpRun {
  /** When it started and when it last wrote, in milliseconds since 1970. */
  started: number;
  at: number;
  added: number;
  known: number;
  /** Visits of pages the owner removed. */
  skipped: number;
  /** False while it runs, and for good when the service worker was stopped in the middle. */
  complete: boolean;
}

export interface TopUpState {
  /** History is imported up to this time, in milliseconds since 1970; absent before the first manual import. */
  cursor?: number;
  last?: TopUpRun;
}

export type TopUpOutcome =
  /** Turned off in the settings. */
  | { status: 'off' }
  /** Tracking is paused: nothing is recorded now, and the visits of the pause come in after it. */
  | { status: 'paused' }
  /** No manual import of Chrome's history yet. */
  | { status: 'waiting' }
  /** The browser gives extensions no history to read. */
  | { status: 'unavailable' }
  | { status: 'done'; run: TopUpRun };

export interface TopUpOptions {
  /** The clock; `Date.now` when absent. */
  now?: () => number;
  /** Visits per slice. */
  batchSize?: number;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The state in a stored value, whatever it holds: what is damaged is left out. */
export function parseTopUp(value: unknown): TopUpState {
  const record = typeof value === 'object' && value !== null ? (value as { cursor?: unknown; last?: unknown }) : {};
  const state: TopUpState = {};
  if (finite(record.cursor)) state.cursor = record.cursor;
  const last = typeof record.last === 'object' && record.last !== null ? (record.last as Partial<Record<keyof TopUpRun, unknown>>) : undefined;
  if (
    last !== undefined &&
    finite(last.started) &&
    finite(last.at) &&
    finite(last.added) &&
    finite(last.known) &&
    finite(last.skipped) &&
    typeof last.complete === 'boolean'
  ) {
    state.last = { started: last.started, at: last.at, added: last.added, known: last.known, skipped: last.skipped, complete: last.complete };
  }
  return state;
}

export async function loadTopUp(db: ArchiveDb): Promise<TopUpState> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(TOP_UP_META));
  return parseTopUp(record?.value);
}

/**
 * Moves the cursor to `cursor` unless it is already later, and replaces the last run when one is
 * given; in one transaction, so a manual import and a top-up finishing together lose nothing.
 */
function saveTopUp(db: ArchiveDb, cursor: number, last?: TopUpRun): Promise<TopUpState> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const stored = parseTopUp((await store.get(TOP_UP_META))?.value);
    const state: TopUpState = { ...stored, cursor: Math.max(stored.cursor ?? -Infinity, cursor) };
    if (last !== undefined) state.last = last;
    await store.put({ name: TOP_UP_META, value: state });
    return state;
  });
}

/**
 * Records that a manual import of Chrome's history, read at `readAt`, completed: the top-up starts
 * from there.
 */
export async function markHistoryImported(db: ArchiveDb, readAt: number): Promise<void> {
  await saveTopUp(db, readAt);
}

/**
 * Imports what history holds from the cursor minus `OVERLAP`, for every tracked site not paused,
 * in slices that each move the cursor. Does nothing when turned off, while tracking is paused,
 * before the first manual import, or in a browser that gives extensions no history (`api` absent).
 */
export async function topUp(api: HistoryApi | undefined, db: ArchiveDb, options: TopUpOptions = {}): Promise<TopUpOutcome> {
  // Firefox for Android has no `history`; a cursor may still come with a restored backup.
  if (api === undefined) return { status: 'unavailable' };
  const now = options.now ?? Date.now;
  const settings = await loadSettings(db);
  if (!settings.topUp) return { status: 'off' };
  // "Nothing is recorded while tracking is paused" (BRIEF.md section 7.1): the cursor stays, so
  // the first top-up after the pause brings its visits in.
  if (settings.paused) return { status: 'paused' };
  const { cursor } = await loadTopUp(db);
  if (cursor === undefined) return { status: 'waiting' };

  // History is read after this: a visit made later is found by the next top-up.
  const started = now();
  const custom = await loadCustomSites(db);
  const { visits } = await collect(api, { custom, since: cursor - OVERLAP });
  const paused = new Set(settings.pausedSites);
  const sites = [...new Set(visits.map((visit) => visit.site))].filter((site) => !paused.has(site));
  const inputs = await withKnownOrigins(db, chosenInputs(visits, sites), custom);

  const size = Math.max(1, options.batchSize ?? BATCH_SIZE);
  const progress: TopUpRun = { started, at: started, added: 0, known: 0, skipped: 0, complete: false };
  for (let done = 0; done < inputs.length; ) {
    const batch = inputs.slice(done, done + size);
    const counts = await recordVisits(db, batch, { custom });
    progress.added += counts.added;
    progress.known += counts.known;
    progress.skipped += counts.skipped;
    progress.at = now();
    done += batch.length;
    // Every visit up to the slice's last is recorded: they are written oldest first.
    const last = batch.at(-1)?.time ?? cursor;
    await saveTopUp(db, Math.min(last, started), { ...progress });
  }
  const run: TopUpRun = { ...progress, at: now(), complete: true };
  await saveTopUp(db, started, run);
  return { status: 'done', run };
}

/**
 * Leaves out each origin that names a page neither this top-up nor the archive has. Visits before
 * `since` are read only to find origins; their page is in the archive when the import that covered
 * them recorded it, and not when it was removed or its site was not chosen then.
 */
async function withKnownOrigins(db: ArchiveDb, inputs: VisitInput[], custom: readonly CustomSite[]): Promise<VisitInput[]> {
  const recorded = new Set<string>();
  for (const input of inputs) {
    const key = identifyPage(input.url, custom)?.key;
    if (key !== undefined) recorded.add(key);
  }
  const wanted = new Set<string>();
  for (const input of inputs) {
    const key = input.fromUrl === undefined ? undefined : identifyPage(input.fromUrl, custom)?.key;
    if (key !== undefined && !recorded.has(key)) wanted.add(key);
  }
  if (wanted.size === 0) return inputs;
  const known = await read(db, ['pages', 'aliases'], async (tx) => {
    const found = new Set<string>();
    for (const key of wanted) {
      const [page, alias] = await Promise.all([tx.objectStore('pages').getKey(key), tx.objectStore('aliases').getKey(key)]);
      if (page !== undefined || alias !== undefined) found.add(key);
    }
    return found;
  });
  return inputs.map((input) => {
    const key = input.fromUrl === undefined ? undefined : identifyPage(input.fromUrl, custom)?.key;
    if (key === undefined || recorded.has(key) || known.has(key)) return input;
    const rest = { ...input };
    delete rest.fromUrl;
    return rest;
  });
}
