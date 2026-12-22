// The only writer of visits (BRIEF.md section 4). Live tracking and every importer call
// `recordVisits`; the owner's removals and enrichment's redirects go through `removePage` and
// `mergePages`; a backup is merged in by `mergeArchive`, and "Delete everything" is
// `deleteEverything` (PLAN.md task 6.5). Each call is one transaction, so a batch is all or
// nothing and two writers at once never lose a visit: IndexedDB runs overlapping read-write
// transactions one after the other.

import type { IDBPObjectStore, IDBPTransaction, StoreNames } from 'idb';
import { identifyKey, identifyPage, type PageIdentity } from '../core/keys';
import { canonical, mergeRecords, type Records } from '../core/merge';
import type { CustomSite } from '../core/sites';
import type { Page, Removed, Visit } from '../core/types';
import {
  identifyVisits,
  keysNamed,
  mergePage,
  planVisits,
  Resolver,
  resolveKey,
  samePage,
  type IdentifiedBatch,
  type Observation,
  type RecordCounts,
  type TitleCandidate,
  type VisitInput,
  type VisitPlan,
} from '../core/visits';
import { read, write, type ArchiveDb } from './index';
import { SCHEMA_VERSION_META, STORE_NAMES, type WikiTraceSchema } from './schema';
import { CUSTOM_SITES_META, parseCustomSites } from './sites';

export type { RecordCounts, VisitInput } from '../core/visits';

// Helpers take any read-write transaction; each asks only for stores its caller opened. Those
// that only read take a read-only one too.
type Tx = IDBPTransaction<WikiTraceSchema, ArrayLike<StoreNames<WikiTraceSchema>>, 'readwrite'>;
type ReadTx = IDBPTransaction<WikiTraceSchema, ArrayLike<StoreNames<WikiTraceSchema>>, IDBTransactionMode>;

export interface RecordOptions {
  /** The owner's added sites, whose pages are recorded too. */
  custom?: readonly CustomSite[];
}

const RECORD_STORES = ['pages', 'visits', 'aliases', 'removed'] as const;

/**
 * Records a batch of visits in one transaction and says what became of each: added, already
 * known, skipped because its page was removed, or invalid. Recording the same batch again, or
 * the same visits split and ordered in any way, gives the same archive.
 */
export async function recordVisits(db: ArchiveDb, inputs: readonly VisitInput[], options: RecordOptions = {}): Promise<RecordCounts> {
  const custom = options.custom ?? [];
  const batch = identifyVisits(inputs, custom);
  if (batch.reports.length === 0) return { added: 0, known: 0, skipped: 0, invalid: batch.invalid };
  return write(db, RECORD_STORES, async (tx) => {
    const plan = await planBatch(tx, batch, custom);
    await apply(tx, plan.deleted, plan.put, plan.pages);
    return plan.counts;
  });
}

/**
 * What `recordVisits` would say of a batch now, without writing anything: an importer's preview
 * of how many of its visits the archive already has, or would skip because their page was removed.
 */
export async function previewVisits(db: ArchiveDb, inputs: readonly VisitInput[], options: RecordOptions = {}): Promise<RecordCounts> {
  const custom = options.custom ?? [];
  const batch = identifyVisits(inputs, custom);
  if (batch.reports.length === 0) return { added: 0, known: 0, skipped: 0, invalid: batch.invalid };
  return read(db, RECORD_STORES, async (tx) => (await planBatch(tx, batch, custom)).counts);
}

/** Reads what the batch touches and plans its writes. */
async function planBatch(tx: ReadTx, batch: IdentifiedBatch, custom: readonly CustomSite[]): Promise<VisitPlan> {
  const aliases = await loadAliases(tx, keysNamed(batch));
  const resolver = new Resolver(aliases, custom);
  const named = new Set(batch.reports.map((report) => report.identity.key));
  const keys = new Set([...named].map((key) => resolver.key(key)));
  const [pages, visits, removed] = await Promise.all([
    loadPages(tx, keys),
    loadVisits(tx, keys),
    loadRemoved(tx, new Set([...named, ...keys])),
  ]);
  return planVisits(batch, { aliases, pages, visits, removed }, custom);
}

/** What `removePage` took away, for `undoRemove`. */
export interface RemovedPage {
  page: Page;
  visits: Visit[];
  /** The record the removal wrote. */
  removed: Removed;
  /** The record it replaced, when the page had been removed before. */
  previous?: Removed;
}

/**
 * Removes a page and its visits, and remembers when: an import then skips the visits it had,
 * and only a newer visit brings the page back. Its topic override, reading-list entry, facts and
 * aliases stay. Resolves with what Undo needs, or null when there is no such page.
 */
export async function removePage(db: ArchiveDb, key: string, at: number = Date.now()): Promise<RemovedPage | null> {
  return write(db, ['pages', 'visits', 'removed'], async (tx) => {
    const page = await tx.objectStore('pages').get(key);
    if (!page) return null;
    const [visits, previous] = await Promise.all([visitsOf(tx, key), tx.objectStore('removed').get(key)]);
    // A visit dated after the removal (a clock set wrong) must not bring the page back on the next import.
    const removed: Removed = {
      key,
      at: Math.max(at, page.lastVisit, previous?.at ?? -Infinity, ...visits.map((visit) => visit.until ?? visit.time)),
    };
    await Promise.all([
      tx.objectStore('pages').delete(key),
      ...visits.flatMap((visit) => (visit.id === undefined ? [] : [tx.objectStore('visits').delete(visit.id)])),
      tx.objectStore('removed').put(removed),
    ]);
    const result: RemovedPage = { page, visits, removed };
    if (previous) result.previous = previous;
    return result;
  });
}

/**
 * Undoes `removePage`: the page and its visits come back as they were, merged with any visit
 * recorded since, and the removal is forgotten unless a later one replaced it.
 */
export async function undoRemove(db: ArchiveDb, removal: RemovedPage, options: RecordOptions = {}): Promise<void> {
  const { key } = removal.page;
  await write(db, ['pages', 'visits', 'removed'], async (tx) => {
    const [current, stored, storedVisits] = await Promise.all([
      tx.objectStore('removed').get(key),
      tx.objectStore('pages').get(key),
      visitsOf(tx, key),
    ]);
    if (current?.at === removal.removed.at) {
      if (removal.previous) await tx.objectStore('removed').put(removal.previous);
      else await tx.objectStore('removed').delete(key);
    }
    const identity = identityOf(removal.page, options.custom ?? []);
    const result = mergePage({
      key,
      identity,
      stored: stored ?? removal.page,
      storedVisits,
      incoming: removal.visits,
      urls: stored ? [removal.page.url] : [],
      titles: stored ? [{ title: removal.page.title, address: identity.title }] : [],
    });
    await apply(tx, result.deleted, result.put, result.page && !samePage(stored, result.page) ? [result.page] : []);
  });
}

/**
 * Makes `alias` an alias of `key`, as for a redirect: its visits, topic override and reading-list
 * entry move to `key`'s page, which is created if needed, and later visits of `alias` are
 * recorded on `key`. Visits that name `alias` as their `from` keep it; readers resolve it
 * through `aliases`.
 */
export async function mergePages(db: ArchiveDb, alias: string, key: string, options: RecordOptions = {}): Promise<void> {
  if (alias === key) return;
  const custom = options.custom ?? [];
  await write(db, ['pages', 'visits', 'aliases', 'removed', 'overrides', 'reading'], async (tx) => {
    const aliases = await loadAliases(tx, [alias, key]);
    let target = resolveKey(key, aliases);
    if (target === alias) {
      // The redirect turned round, as when a page is moved back: `key` is the page now.
      await tx.objectStore('aliases').delete(key);
      target = key;
    }
    await tx.objectStore('aliases').put({ alias, key: target });

    const [aliasPage, aliasVisits, targetPage, targetVisits, removed] = await Promise.all([
      tx.objectStore('pages').get(alias),
      visitsOf(tx, alias),
      tx.objectStore('pages').get(target),
      visitsOf(tx, target),
      tx.objectStore('removed').get(target),
    ]);

    if (aliasPage || aliasVisits.length > 0) {
      const base = targetPage ?? aliasPage;
      const identity = identifyKey(target, custom) ?? (base ? { ...identityOf(base, custom), key: target } : null);
      if (!identity) throw new Error(`No address gives the key ${target}: ${alias} cannot be merged into it`);
      // The target's visits are merged again too: one that came from `alias` now comes from itself.
      const cleaned = (visit: Visit): Observation => {
        const observation: Observation = { time: visit.time, how: visit.how, source: visit.source };
        if (visit.until !== undefined) observation.until = visit.until;
        if (visit.from !== undefined && visit.from !== alias && visit.from !== target) observation.from = visit.from;
        if (visit.id !== undefined) observation.id = visit.id;
        return observation;
      };
      const moved = aliasVisits.filter((visit) => visit.time > (removed?.at ?? -Infinity));
      const titles: TitleCandidate[] = aliasPage
        ? [{ title: aliasPage.title, address: identifyKey(alias, custom)?.title ?? identifyPage(aliasPage.url, custom)?.title ?? '' }]
        : [];
      const result = mergePage({
        key: target,
        identity,
        stored: targetPage,
        storedVisits: [],
        incoming: [...targetVisits, ...moved].map(cleaned),
        urls: [],
        titles,
      });
      // v1 counted the two addresses as two pages, so their counts add up.
      const v1Visits = (aliasPage?.v1Visits ?? 0) + (targetPage?.v1Visits ?? 0);
      if (result.page && v1Visits > 0) result.page = { ...result.page, v1Visits };
      const kept =new Set(result.put.flatMap((visit) => (visit.id === undefined ? [] : [visit.id])));
      const gone = [...targetVisits, ...aliasVisits].flatMap((visit) =>
        visit.id === undefined || kept.has(visit.id) ? [] : [visit.id],
      );
      await apply(tx, gone, result.put, result.page && !samePage(targetPage, result.page) ? [result.page] : []);
      if (aliasPage) await tx.objectStore('pages').delete(alias);
    }

    const [aliasOverride, targetOverride, aliasEntry, targetEntry] = await Promise.all([
      tx.objectStore('overrides').get(alias),
      tx.objectStore('overrides').get(target),
      tx.objectStore('reading').get(alias),
      tx.objectStore('reading').get(target),
    ]);
    if (aliasOverride) {
      // The target's own choices win; the alias fills what the target lacks.
      await tx.objectStore('overrides').put({ ...aliasOverride, ...targetOverride, key: target });
      await tx.objectStore('overrides').delete(alias);
    }
    if (aliasEntry) {
      if (!targetEntry) await tx.objectStore('reading').put({ ...aliasEntry, key: target });
      await tx.objectStore('reading').delete(alias);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Backups and deletion (PLAN.md task 6.5)

/** The stores a backup's records live in: the custom sites are a record of `meta`. */
export const RECORDS_STORES = ['pages', 'visits', 'aliases', 'overrides', 'removed', 'reading', 'meta'] as const;

function withoutId(visit: Visit): Visit {
  const copy = { ...visit };
  delete copy.id;
  return copy;
}

/**
 * Every record a backup carries, as one transaction sees them, visits with their ids. Each list
 * is in the order of its key, visits by page then time, as `mergeRecords` gives them: the same
 * archive is the same file.
 */
async function loadAll(tx: ReadTx): Promise<{ records: Records; visits: Visit[] }> {
  const [pages, visits, aliases, overrides, removed, reading, sites] = await Promise.all([
    tx.objectStore('pages').getAll(),
    tx.objectStore('visits').index('page-time').getAll(),
    tx.objectStore('aliases').getAll(),
    tx.objectStore('overrides').getAll(),
    tx.objectStore('removed').getAll(),
    tx.objectStore('reading').getAll(),
    tx.objectStore('meta').get(CUSTOM_SITES_META),
  ]);
  return { records: { pages, visits: visits.map(withoutId), aliases, overrides, removed, reading, sites: parseCustomSites(sites?.value) }, visits };
}

/** Every record a backup carries, as one transaction sees them; visits without their ids. Needs `RECORDS_STORES`. */
export async function loadRecords(tx: ReadTx): Promise<Records> {
  return (await loadAll(tx)).records;
}

/** How many pages and visits the archive held before a merge, and holds after it. */
export interface MergeReport {
  pages: { before: number; after: number };
  visits: { before: number; after: number };
}

/** Puts what changed and deletes what is gone, comparing records by their text. */
async function replaceRecords<T>(
  store: { put(value: T): Promise<unknown>; delete(key: string): Promise<unknown> },
  before: readonly T[],
  after: readonly T[],
  keyOf: (record: T) => string,
): Promise<void> {
  const old = new Map(before.map((record) => [keyOf(record), canonical(record)]));
  const kept = new Set(after.map(keyOf));
  await Promise.all([
    ...[...old.keys()].filter((key) => !kept.has(key)).map((key) => store.delete(key)),
    ...after.filter((record) => old.get(keyOf(record)) !== canonical(record)).map((record) => store.put(record)),
  ]);
}

/** The `meta` store inside `mergeArchive`'s transaction. */
export type MetaStore = IDBPObjectStore<WikiTraceSchema, ArrayLike<StoreNames<WikiTraceSchema>>, 'meta', 'readwrite'>;

/**
 * Merges records into the archive in one transaction (`mergeRecords`, src/core/merge.ts): a
 * backup's, and in task 6.6 another device's. Merging the same records again changes nothing.
 * Only what changed is written; a visit keeps its id when its page and time stay. `alsoMeta`
 * writes `meta` records in the same transaction, so that no reader sees the records without
 * them: an import's settings, which may turn online lookups off before any page is there to
 * look up.
 */
export async function mergeArchive(
  db: ArchiveDb,
  incoming: Readonly<Records>,
  alsoMeta?: (meta: MetaStore, report: MergeReport) => Promise<void>,
): Promise<MergeReport> {
  return write(db, RECORDS_STORES, async (tx) => {
    const { records: current, visits: stored } = await loadAll(tx);
    const merged = mergeRecords(current, incoming);

    const slot = (visit: Visit): string => `${visit.page}\n${String(visit.time)}`;
    const bySlot = new Map(stored.map((visit) => [slot(visit), visit]));
    const kept = new Set<number>();
    const put: Visit[] = [];
    for (const visit of merged.visits) {
      const before = bySlot.get(slot(visit));
      if (before?.id === undefined) {
        put.push(visit);
        continue;
      }
      kept.add(before.id);
      if (canonical(withoutId(before)) !== canonical(visit)) put.push({ ...visit, id: before.id });
    }
    const deleted = stored.flatMap((visit) => (visit.id === undefined || kept.has(visit.id) ? [] : [visit.id]));
    const pagesBefore = new Map(current.pages.map((page) => [page.key, page]));
    const pagesAfter = new Set(merged.pages.map((page) => page.key));
    await apply(tx, deleted, put, merged.pages.filter((page) => !samePage(pagesBefore.get(page.key), page)));
    await Promise.all([...pagesBefore.keys()].filter((key) => !pagesAfter.has(key)).map((key) => tx.objectStore('pages').delete(key)));

    await replaceRecords(tx.objectStore('aliases'), current.aliases, merged.aliases, (record) => record.alias);
    await replaceRecords(tx.objectStore('overrides'), current.overrides, merged.overrides, (record) => record.key);
    await replaceRecords(tx.objectStore('removed'), current.removed, merged.removed, (record) => record.key);
    await replaceRecords(tx.objectStore('reading'), current.reading, merged.reading, (record) => record.key);

    // The archive's sites keep their order, which decides between a site and its subdomain; new
    // ones follow in the order the records gave them.
    const hosts = new Set(current.sites.map((site) => site.host));
    const added: CustomSite[] = [];
    for (const { host } of [...incoming.sites, ...merged.sites]) {
      if (hosts.has(host)) continue;
      hosts.add(host);
      added.push({ host });
    }
    if (added.length > 0) await tx.objectStore('meta').put({ name: CUSTOM_SITES_META, value: [...current.sites, ...added] });

    const report: MergeReport = {
      pages: { before: current.pages.length, after: merged.pages.length },
      visits: { before: stored.length, after: merged.visits.length },
    };
    await alsoMeta?.(tx.objectStore('meta'), report);
    return report;
  });
}

/**
 * The `meta` records "Delete everything" keeps, none of which holds anything of the history: the
 * schema's version; version 1's migration mark (`V1_MIGRATION_META` in src/import/v1.ts), without
 * which the next start would import again version 1's data, which the browser keeps apart; and
 * each host's lane of the enrichment queue (`hostMeta` in src/background/queue.ts), whose spacing
 * and waits a server asked for must hold whatever the archive holds (PLAN.md section 2, invariant 9).
 */
export function keptByDeletion(name: string): boolean {
  return name === SCHEMA_VERSION_META || name === 'v1Migration' || name.startsWith('enrich-host:');
}

/**
 * "Delete everything": every store emptied in one transaction, pages, visits, the owner's choices,
 * enrichment, the graph's cache, the settings and the custom sites, except the few `meta` records
 * `keptByDeletion` names. The archive is then as on the first day.
 */
export async function deleteEverything(db: ArchiveDb): Promise<void> {
  await write(db, STORE_NAMES, async (tx) => {
    const meta = tx.objectStore('meta');
    const names = await meta.getAllKeys();
    await Promise.all([
      ...STORE_NAMES.filter((name) => name !== 'meta').map((name) => tx.objectStore(name).clear()),
      ...names.filter((name) => !keptByDeletion(name)).map((name) => meta.delete(name)),
    ]);
  });
}

// ---------------------------------------------------------------------------------------------
// Reads and writes inside a transaction

// Above this many keys, the small `aliases` and `removed` stores are read whole: each request
// costs about 0.1 ms in Chromium, and one `getAll` of a few thousand records costs a few.
const WHOLE_STORE = 64;

/** Alias records for `keys` and for the keys they lead to, following chains. */
async function loadAliases(tx: ReadTx, keys: readonly string[]): Promise<Map<string, string>> {
  if (keys.length > WHOLE_STORE) {
    const all = await tx.objectStore('aliases').getAll();
    return new Map(all.map((record) => [record.alias, record.key]));
  }
  const aliases = new Map<string, string>();
  const asked = new Set(keys);
  let pending = [...asked];
  while (pending.length > 0) {
    const found = await Promise.all(pending.map((key) => tx.objectStore('aliases').get(key)));
    pending = [];
    for (const record of found) {
      if (!record) continue;
      aliases.set(record.alias, record.key);
      if (!asked.has(record.key)) {
        asked.add(record.key);
        pending.push(record.key);
      }
    }
  }
  return aliases;
}

async function loadPages(tx: ReadTx, keys: ReadonlySet<string>): Promise<Map<string, Page>> {
  const list = [...keys];
  const pages = await Promise.all(list.map((key) => tx.objectStore('pages').get(key)));
  const map = new Map<string, Page>();
  pages.forEach((page, i) => {
    const key = list[i];
    if (page && key !== undefined) map.set(key, page);
  });
  return map;
}

/** Every visit of one page, in time order. */
function visitsOf(tx: ReadTx, key: string): Promise<Visit[]> {
  return tx.objectStore('visits').index('page-time').getAll(IDBKeyRange.bound([key, -Infinity], [key, Infinity]));
}

async function loadVisits(tx: ReadTx, keys: ReadonlySet<string>): Promise<Map<string, Visit[]>> {
  const list = [...keys];
  const visits = await Promise.all(list.map((key) => visitsOf(tx, key)));
  return new Map(list.map((key, i) => [key, visits[i] ?? []]));
}

async function loadRemoved(tx: ReadTx, keys: ReadonlySet<string>): Promise<Map<string, number>> {
  const records =
    keys.size > WHOLE_STORE
      ? await tx.objectStore('removed').getAll()
      : await Promise.all([...keys].map((key) => tx.objectStore('removed').get(key)));
  return new Map(records.flatMap((record) => (record ? [[record.key, record.at] as const] : [])));
}

/** Deletes first: a changed visit may take the time of one it absorbed, and `[page, time]` is unique. */
async function apply(tx: Tx, deleted: readonly number[], put: readonly Visit[], pages: readonly Page[]): Promise<void> {
  const visits = tx.objectStore('visits');
  await Promise.all([
    ...deleted.map((id) => visits.delete(id)),
    ...put.map((visit) => visits.put(visit)),
    ...pages.map((page) => tx.objectStore('pages').put(page)),
  ]);
}

/** A stored page as an identity, its address's title found again from its address when possible. */
function identityOf(page: Page, custom: readonly CustomSite[]): PageIdentity {
  const address = identifyKey(page.key, custom)?.title ?? identifyPage(page.url, custom)?.title ?? page.title;
  const identity: PageIdentity = { key: page.key, site: page.site, kind: page.kind, url: page.url, title: address };
  if (page.lang !== undefined) identity.lang = page.lang;
  return identity;
}
