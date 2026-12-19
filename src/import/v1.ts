// Version 1's data (BRIEF.md section 7.4): the JSON its Export button writes, the older form that
// is a bare array of pages, and its `chrome.storage.local`, read in place once when v2 runs as an
// update of v1. All three go through the same scan, preview and `run` as Chrome's history:
// - each page record is one visit at its `timestamp` (or the older `date`), coming from the page
//   its `parentId` names;
// - the key comes from the record's URL. v1 matched pages by slug alone, so `it:Roma` and
//   `en:Roma` may be one v1 record: its URL is taken as the truth, and the other language's
//   visits cannot be told apart any more;
// - `visitCount` has no times, so it is kept as the page's `v1Visits`, a minimum for the count
//   shown;
// - `userCategory` becomes the owner's override: a topic when it names one, the text otherwise;
// - the reading list and the custom sites arrive as they are.
// What the archive already holds wins: an override field or a reading-list entry that is there
// is kept, and a count only grows, so importing twice is the same as once. Nothing is written
// before the whole file is read, so a file that cannot be read changes nothing.

import { identifyPage } from '../core/keys';
import { siteSwitch } from '../core/navigation';
import { customSiteHost, type CustomSite } from '../core/sites';
import type { Override, ReadingEntry, TopicId } from '../core/types';
import { cleanTitle, resolveKey, type VisitInput } from '../core/visits';
import { read, write, type ArchiveDb } from '../db/index';
import { CUSTOM_SITES_META, loadCustomSites, parseCustomSites } from '../db/sites';
import { run, summarise, type HistoryScan, type ImportReport, type RunOptions, type ScannedVisit } from './history';

/** A file that is not v1's export, or cannot be read at all. Nothing was written. */
export class V1Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'V1Error';
  }
}

/** Where the data came from: v1's Export button, its older bare array of pages, or its storage. */
export type V1Form = 'export' | 'array' | 'storage';

/** One page record of v1, as read. */
export interface V1Page {
  id?: string;
  url: string;
  time: number;
  title?: string;
  parentId?: string;
  /** `userCategory`, trimmed; absent when blank. */
  category?: string;
  /** `visitCount`; 1 when absent or not a positive number. */
  count: number;
}

/** One entry of v1's reading list, as read. */
export interface V1ReadingItem {
  url: string;
  title?: string;
  category?: string;
  savedAt: number;
}

/** What v1's data holds, before it meets the archive. */
export interface V1Data {
  form: V1Form;
  /** Its Wikipedia pages and its custom sites' pages, in the order read. */
  pages: V1Page[];
  reading: V1ReadingItem[];
  /** The custom sites' domains, as v1 wrote them. */
  domains: string[];
  /** Records that could not be read: not an object, or without an address or a time. */
  unreadable: number;
}

/** What importing v1's data writes besides visits, and what could not be imported. */
export interface V1Extras {
  form: V1Form;
  /** Page records and reading-list entries read. */
  records: number;
  /** By page key and site, as `SiteSummary.site` names it: written only for the sites chosen. */
  overrides: { site: string; override: Override }[];
  counts: { site: string; key: string; count: number }[];
  /** Written whatever the sites chosen: a reading-list entry is not a visit. */
  reading: ReadingEntry[];
  /** The custom sites v1 tracked. */
  sites: CustomSite[];
  /** Records that could not be read, or whose address is on no site v2 knows. */
  unreadable: number;
}

/** A scan of v1's data: what `run` imports, and the rest. */
export interface V1Scan extends HistoryScan {
  v1: V1Extras;
}

/** The final report: the visits', and what else was new or changed. */
export interface V1Report extends ImportReport {
  overrides: number;
  reading: number;
  sites: number;
  counts: number;
}

/** What `chrome.storage.local` gives the in-place migration. */
export interface V1Storage {
  get(keys: string[]): Promise<Record<string, unknown>>;
}

/** The `meta` record that says the in-place migration ran, when, and what it did. */
export const V1_MIGRATION_META = 'v1Migration';

export interface V1Migration {
  at: number;
  report: V1Report;
}

const V1_KEYS = ['pages', 'readingList', 'trackedSites', 'customSites'] as const;
const NOT_V1 =
  "This file is not a WikiTrace 1 export. Choose the file that version 1's Export button saved, named wikitrace- and a date.";
const BYTE_ORDER_MARK = 0xfeff;

// The words a v1 category may use for a topic: the topic's id, its name, and the plain words in
// English and Italian. Anything else is kept as text, never guessed.
const TOPIC_WORDS: Record<TopicId, readonly string[]> = {
  arts: ['arts', 'arts & literature', 'art', 'literature', 'arte', 'letteratura'],
  media: ['media', 'music, film & media', 'music', 'film', 'cinema', 'musica'],
  thought: ['thought', 'philosophy & religion', 'philosophy', 'religion', 'filosofia', 'religione'],
  history: ['history', 'history & war', 'war', 'storia', 'guerra'],
  society: ['society', 'politics & society', 'politics', 'società', 'politica'],
  economy: ['economy', 'economy & transport', 'economics', 'transport', 'economia', 'trasporti'],
  science: ['science', 'science & mathematics', 'mathematics', 'physics', 'scienza', 'matematica', 'fisica'],
  life: ['life', 'life & medicine', 'medicine', 'biology', 'medicina', 'biologia'],
  tech: ['tech', 'technology', 'computing', 'tecnologia', 'informatica'],
  places: ['places', 'geography', 'luoghi', 'geografia'],
  sports: ['sports', 'sport', 'sports & games', 'games', 'giochi'],
};

const TOPIC_OF_WORD = new Map(
  (Object.entries(TOPIC_WORDS) as [TopicId, readonly string[]][]).flatMap(([topic, words]) => words.map((word) => [word, topic] as const)),
);

/** The topic a v1 category names, if it names one. */
export function topicOfCategory(category: string): TopicId | undefined {
  return TOPIC_OF_WORD.get(category.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase());
}

// ---------------------------------------------------------------------------------------------
// Reading

/** Reads the text of a v1 file. Throws `V1Error` for a file that is not JSON or not v1's. */
export function parseV1(text: string): V1Data {
  const json = text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new V1Error('This file could not be read as JSON: it may be cut short or damaged. Nothing was imported.');
  }
  return readV1(value);
}

/**
 * Reads v1's data from a parsed file, or from its storage. A file that is not v1's throws
 * `V1Error`; inside one, each record that cannot be read is counted and the rest go on. Storage
 * is read as tolerantly as can be: a damaged value there is counted, not refused.
 */
export function readV1(value: unknown, form: 'file' | 'storage' = 'file'): V1Data {
  const data: V1Data = { form: form === 'storage' ? 'storage' : 'export', pages: [], reading: [], domains: [], unreadable: 0 };
  const lenient = form === 'storage';
  if (Array.isArray(value) && !lenient) {
    // The older export: the pages alone. An array of something else is no v1 file.
    if (!(value as unknown[]).some((item) => isObject(item) && typeof item.url === 'string')) throw new V1Error(NOT_V1);
    data.form = 'array';
    readPages(value as unknown[], data);
    return data;
  }
  if (!isObject(value)) {
    if (lenient) return data;
    throw new V1Error(NOT_V1);
  }
  if (!lenient && Object.hasOwn(value, 'Browser History')) {
    throw new V1Error('This is a Google Takeout file, not a WikiTrace 1 export: choose it under Google Takeout.');
  }
  if (!lenient && !V1_KEYS.some((name) => Object.hasOwn(value, name))) throw new V1Error(NOT_V1);

  readPages(records(value.pages, 'pages', data, lenient), data);
  for (const item of records(value.readingList, 'readingList', data, lenient)) {
    const entry = readingItem(item);
    if (entry === null) data.unreadable += 1;
    else data.reading.push(entry);
  }
  const domains = new Set<string>();
  for (const site of records(value.trackedSites, 'trackedSites', data, lenient)) {
    if (isObject(site) && typeof site.domain === 'string') domains.add(site.domain);
  }
  const custom = value.customSites;
  if (isObject(custom)) {
    for (const [domain, site] of Object.entries(custom)) {
      domains.add(domain);
      readPages(records(isObject(site) ? site.pages : undefined, 'customSites', data, lenient), data);
    }
  } else if (custom !== undefined && custom !== null) {
    if (!lenient) throw broken('customSites');
    data.unreadable += 1;
  }
  data.domains = [...domains];
  return data;
}

/** The fields v1 wrote, in any of its records; each may hold anything in a file. */
interface V1Record {
  url?: unknown;
  title?: unknown;
  timestamp?: unknown;
  date?: unknown;
  id?: unknown;
  parentId?: unknown;
  userCategory?: unknown;
  visitCount?: unknown;
  savedAt?: unknown;
  domain?: unknown;
  pages?: unknown;
  readingList?: unknown;
  trackedSites?: unknown;
  customSites?: unknown;
}

function isObject(value: unknown): value is V1Record {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function broken(name: string): V1Error {
  return new V1Error(`This file's ${name} is neither a list nor a record: it is damaged, or not a WikiTrace 1 export. Nothing was imported.`);
}

/** v1 keeps records in a list (its export) or by id (its storage); both are read. */
function records(value: unknown, name: string, data: V1Data, lenient: boolean): unknown[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value as unknown[];
  if (isObject(value)) return Object.values(value);
  if (!lenient) throw broken(name);
  data.unreadable += 1;
  return [];
}

function readPages(items: readonly unknown[], data: V1Data): void {
  for (const item of items) {
    const page = pageRecord(item);
    if (page === null) data.unreadable += 1;
    else data.pages.push(page);
  }
}

function pageRecord(item: unknown): V1Page | null {
  if (!isObject(item) || typeof item.url !== 'string' || item.url === '') return null;
  const time = timeOf(item.timestamp) ?? timeOf(item.date);
  if (time === undefined) return null;
  const page: V1Page = { url: item.url, time, count: countOf(item.visitCount) };
  const title = cleanTitle(item.title);
  if (title !== undefined) page.title = title;
  const id = idOf(item.id);
  if (id !== undefined) page.id = id;
  const parentId = idOf(item.parentId);
  if (parentId !== undefined) page.parentId = parentId;
  if (typeof item.userCategory === 'string' && item.userCategory.trim() !== '') page.category = item.userCategory.trim();
  return page;
}

function readingItem(item: unknown): V1ReadingItem | null {
  if (!isObject(item) || typeof item.url !== 'string' || item.url === '') return null;
  const savedAt = timeOf(item.savedAt);
  if (savedAt === undefined) return null;
  const entry: V1ReadingItem = { url: item.url, savedAt };
  const title = cleanTitle(item.title);
  if (title !== undefined) entry.title = title;
  if (typeof item.userCategory === 'string' && item.userCategory.trim() !== '') entry.category = item.userCategory.trim();
  return entry;
}

/** Milliseconds since 1970, from v1's number or from the older export's date text. */
function timeOf(value: unknown): number | undefined {
  const time = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time > 0 ? Math.round(time) : undefined;
}

function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

function idOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Scanning

/** Reads a v1 file and says for each site what importing it would do. Writes nothing. */
export async function scanV1File(file: Blob, db: ArchiveDb): Promise<V1Scan> {
  return v1Scan(db, parseV1(await file.text()));
}

/** The scan of v1's data: its visits, oldest first, the preview, and the rest. Writes nothing. */
export async function v1Scan(db: ArchiveDb, data: V1Data): Promise<V1Scan> {
  const sites = [...new Set(data.domains.flatMap((domain) => customSiteHost(domain) ?? []))].map((host) => ({ host }));
  const stored = await loadCustomSites(db);
  const custom = [...stored, ...sites.filter((site) => !stored.some((known) => known.host === site.host))];
  let unreadable = data.unreadable;

  const identified: { page: V1Page; key: string; site: string }[] = [];
  for (const page of data.pages) {
    const identity = identifyPage(page.url, custom);
    if (identity === null) unreadable += 1;
    else identified.push({ page, key: identity.key, site: siteSwitch(identity, page.url, custom) });
  }

  // v1's ids are random and unique; should two records share one, the first read names it.
  const byId = new Map<string, { url: string; key: string; site: string }>();
  for (const { page, key, site } of identified) {
    if (page.id !== undefined && !byId.has(page.id)) byId.set(page.id, { url: page.url, key, site });
  }

  const visits: ScannedVisit[] = [];
  const counts = new Map<string, { site: string; key: string; count: number }>();
  const categories = new Map<string, { site: string; time: number; category: string }>();
  for (const { page, key, site } of identified) {
    const parent = page.parentId === undefined ? undefined : byId.get(page.parentId);
    const from = parent !== undefined && parent.key !== key ? parent : undefined;
    const input: VisitInput = { url: page.url, time: page.time, how: from === undefined ? 'other' : 'link', source: 'v1' };
    if (page.title !== undefined) input.title = page.title;
    const visit: ScannedVisit = { input, key, site };
    if (from !== undefined) visit.from = { url: from.url, site: from.site };
    visits.push(visit);

    const count = counts.get(key);
    if (count === undefined) counts.set(key, { site, key, count: page.count });
    else count.count += page.count;
    // Two records of one page: the later one's category, as v1 showed the last choice.
    const known = categories.get(key);
    if (page.category !== undefined && (known === undefined || page.time > known.time || (page.time === known.time && page.category < known.category))) {
      categories.set(key, { site, time: page.time, category: page.category });
    }
  }
  visits.sort((a, b) => a.input.time - b.input.time || (a.input.url < b.input.url ? -1 : a.input.url > b.input.url ? 1 : 0));

  const overrides = [...categories].map(([key, { site, category }]) => {
    const topic = topicOfCategory(category);
    const override: Override = topic === undefined ? { key, category } : { key, topic };
    return { site, override };
  });

  const reading = new Map<string, ReadingEntry>();
  for (const item of data.reading) {
    const entry = readingEntry(item, custom);
    if (entry === null) unreadable += 1;
    else if (!reading.has(entry.key) || entry.savedAt > (reading.get(entry.key)?.savedAt ?? 0)) reading.set(entry.key, entry);
  }

  return {
    sites: await summarise(db, visits, custom),
    visits,
    custom,
    v1: {
      form: data.form,
      records: data.pages.length + data.reading.length + data.unreadable,
      overrides,
      counts: [...counts.values()],
      reading: [...reading.values()],
      sites,
      unreadable,
    },
  };
}

/**
 * A reading-list entry, keyed by its page. v1 let the owner save any page, so one on no tracked
 * site is keyed by its address, which no page key can equal.
 */
function readingEntry(item: V1ReadingItem, custom: readonly CustomSite[]): ReadingEntry | null {
  const identity = identifyPage(item.url, custom);
  let key: string;
  let url: string;
  if (identity !== null) {
    key = identity.key;
    url = item.url;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(item.url);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    key = parsed.href;
    url = parsed.href;
  }
  return { key, url, title: item.title ?? identity?.title ?? url, category: item.category ?? 'General', savedAt: item.savedAt };
}

// ---------------------------------------------------------------------------------------------
// Importing

/**
 * Records the chosen sites' visits through `run`, then, unless cancelled, the rest in one
 * transaction: overrides and counts of the chosen sites, the reading list, and the custom sites
 * chosen or with no visit to choose.
 */
export async function runV1(db: ArchiveDb, scanned: V1Scan, options: RunOptions): Promise<V1Report> {
  const report = await run(db, scanned, options);
  if (report.cancelled) return { ...report, overrides: 0, reading: 0, sites: 0, counts: 0 };
  return { ...report, ...(await writeExtras(db, scanned, new Set(options.sites))) };
}

async function writeExtras(db: ArchiveDb, scanned: V1Scan, chosen: ReadonlySet<string>): Promise<Omit<V1Report, keyof ImportReport>> {
  const { v1 } = scanned;
  return write(db, ['pages', 'aliases', 'overrides', 'reading', 'meta'], async (tx) => {
    const written = { overrides: 0, reading: 0, sites: 0, counts: 0 };

    const meta = tx.objectStore('meta');
    const raw: unknown = (await meta.get(CUSTOM_SITES_META))?.value;
    const known = new Set(parseCustomSites(raw).map((site) => site.host));
    const visited = new Set(scanned.sites.map((summary) => summary.site));
    const added = v1.sites.filter((site) => !known.has(site.host) && (chosen.has(site.host) || !visited.has(site.host)));
    if (added.length > 0) {
      // Entries this version cannot read are kept: a later version may have written them.
      await meta.put({ name: CUSTOM_SITES_META, value: [...(Array.isArray(raw) ? (raw as unknown[]) : []), ...added] });
      written.sites = added.length;
    }

    const aliases = new Map((await tx.objectStore('aliases').getAll()).map((alias) => [alias.alias, alias.key]));

    const sums = new Map<string, number>();
    for (const { site, key, count } of v1.counts) {
      if (!chosen.has(site)) continue;
      const target = resolveKey(key, aliases);
      sums.set(target, (sums.get(target) ?? 0) + count);
    }
    const pages = tx.objectStore('pages');
    for (const [key, sum] of sums) {
      const page = await pages.get(key);
      // A page the import did not bring in, because the owner removed it, gets no count.
      if (!page || (page.v1Visits ?? 0) >= sum) continue;
      await pages.put({ ...page, v1Visits: sum });
      written.counts += 1;
    }

    const overrides = tx.objectStore('overrides');
    for (const { site, override } of v1.overrides) {
      if (!chosen.has(site)) continue;
      const key = resolveKey(override.key, aliases);
      const existing = await overrides.get(key);
      // The owner's choices already in the archive win; v1 only fills what they leave empty.
      const merged: Override = { ...override, ...existing, key };
      if (existing && Object.keys(merged).length === Object.keys(existing).length) continue;
      await overrides.put(merged);
      written.overrides += 1;
    }

    const reading = tx.objectStore('reading');
    for (const entry of v1.reading) {
      const key = resolveKey(entry.key, aliases);
      if (await reading.get(key)) continue;
      await reading.put({ ...entry, key });
      written.reading += 1;
    }
    return written;
  });
}

// ---------------------------------------------------------------------------------------------
// In place

/**
 * Imports v1's `chrome.storage.local` into the archive, once: when v2 is installed as an update of
 * v1, under the same extension id. It deletes nothing there, so v1's data stays for an export or a
 * return to v1. Resolves with what it did, or null when it ran before or there is no v1 data. A
 * migration that fails is not marked as run, and runs again whole at the next update or start;
 * importing twice is the same as once.
 */
export async function migrateV1(storage: V1Storage, db: ArchiveDb, now: () => number = Date.now): Promise<V1Migration | null> {
  const done = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(V1_MIGRATION_META));
  if (done) return null;
  const base: V1Record = await storage.get(['pages', 'readingList', 'trackedSites']);
  if (base.pages === undefined && base.readingList === undefined && base.trackedSites === undefined) return null;

  const domains = (Array.isArray(base.trackedSites) ? (base.trackedSites as unknown[]) : []).flatMap((site) =>
    isObject(site) && typeof site.domain === 'string' ? [site.domain] : [],
  );
  const stores = domains.length === 0 ? {} : await storage.get(domains.map((domain) => `csite_${domain}`));
  const value = {
    pages: base.pages,
    readingList: base.readingList,
    trackedSites: base.trackedSites,
    customSites: Object.fromEntries(domains.map((domain) => [domain, { pages: stores[`csite_${domain}`] }])),
  };
  const scanned = await v1Scan(db, readV1(value, 'storage'));
  const report = await runV1(db, scanned, { sites: scanned.sites.map((summary) => summary.site) });
  const migration: V1Migration = { at: now(), report };
  await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: V1_MIGRATION_META, value: migration }));
  return migration;
}
