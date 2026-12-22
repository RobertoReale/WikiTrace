// The backup file (BRIEF.md section 13, PLAN.md task 6.5): one JSON file with the owner's records
// (src/core/merge.ts), the settings without secrets, and a format version. Importing merges it
// into the archive. Pure: the Settings view reads and writes the file, `src/db/backup.ts` the
// archive.
//
// A file is untrusted input, written by hand perhaps, or damaged: it is read field by field, a
// record that is not what its store holds is left out and counted, and a format newer than this
// version reads is refused before anything is written, since its records may mean something this
// version cannot tell.

import { parseSettings, type Settings } from './settings';
import { customSiteHost, type CustomSite } from './sites';
import { TOPICS } from './topics';
import type { Alias, Override, Page, ReadingEntry, Removed, SiteId, TopicId, Visit, VisitHow, VisitSource } from './types';
import { noRecords, type Records } from './merge';

export const BACKUP_FORMAT = 'wikitrace-backup';
/** The format this version writes, and the newest it reads. Raise it when a record changes meaning. */
export const BACKUP_VERSION = 1;

const DAY = 24 * 60 * 60 * 1000;
/** A backup older than this is worth a reminder. */
export const REMIND_AFTER = 30 * DAY;
/** "Later" puts the reminder off for this long. */
export const SNOOZE = 7 * DAY;

/** The dashboard's theme, kept by the page rather than the archive (src/ui/theme.ts). */
export type BackupTheme = 'system' | 'light' | 'dark';

/**
 * The settings a backup carries, named one by one: a field added to the settings later, such as
 * sync's token and passphrase (task 6.6), is never exported unless it is added here.
 */
export interface BackupSettings {
  paused: boolean;
  pausedSites: string[];
  topUp: boolean;
  lookups: boolean;
  theme: BackupTheme;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  /** When it was made, in milliseconds since 1970. */
  exportedAt: number;
  /** The version of WikiTrace that made it. */
  app: string;
  records: Records;
  settings: BackupSettings;
}

/** A file that cannot be imported, with what to do about it in words for the owner. Nothing was written. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

export function backupSettings(settings: Settings, theme: BackupTheme): BackupSettings {
  return { paused: settings.paused, pausedSites: [...settings.pausedSites], topUp: settings.topUp, lookups: settings.lookups, theme };
}

export function makeBackup(records: Records, settings: BackupSettings, app: string, now: number): Backup {
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now, app, records, settings };
}

/** `wikitrace-backup-2026-12-22.json`, the day in the owner's time zone. */
export function backupFileName(at: number): string {
  const day = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `wikitrace-backup-${String(day.getFullYear())}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}.json`;
}

// ---------------------------------------------------------------------------------------------
// Reading a file

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function isKey(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** Only web addresses: an address is opened from the dashboard, and `javascript:` must never be one. */
function isWebAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

const SITES = new Set<unknown>(['wikipedia', 'treccani', 'ilpost', 'custom'] satisfies SiteId[]);
const KINDS = new Set<unknown>(['article', 'other']);
const HOWS = new Set<unknown>(['link', 'newtab', 'typed', 'other'] satisfies VisitHow[]);
const SOURCES = new Set<unknown>(['live', 'history', 'takeout', 'v1', 'manual'] satisfies VisitSource[]);
const TOPIC_IDS = new Set<unknown>(TOPICS.map((topic) => topic.id));

function readPage(value: unknown): Page | null {
  if (!isObject(value)) return null;
  const { key, site, kind, url, title, lang, firstVisit, lastVisit, visitCount, v1Visits } = value;
  if (!isKey(key) || !SITES.has(site) || !KINDS.has(kind) || !isWebAddress(url) || !isText(title)) return null;
  if (!isTime(firstVisit) || !isTime(lastVisit) || !isCount(visitCount)) return null;
  if ((lang !== undefined && !isText(lang)) || (v1Visits !== undefined && !isCount(v1Visits))) return null;
  const page: Page = { key, site: site as SiteId, kind: kind as Page['kind'], url, title, firstVisit, lastVisit, visitCount };
  if (lang !== undefined) page.lang = lang;
  if (v1Visits !== undefined) page.v1Visits = v1Visits;
  return page;
}

function readVisit(value: unknown): Visit | null {
  if (!isObject(value)) return null;
  const { page, time, until, from, how, source } = value;
  if (!isKey(page) || !isTime(time) || !HOWS.has(how) || !SOURCES.has(source)) return null;
  if ((until !== undefined && !(isTime(until) && until > time)) || (from !== undefined && !isKey(from))) return null;
  const visit: Visit = { page, time, how: how as VisitHow, source: source as VisitSource };
  if (until !== undefined) visit.until = until;
  if (from !== undefined) visit.from = from;
  return visit;
}

function readAlias(value: unknown): Alias | null {
  if (!isObject(value)) return null;
  const { alias, key } = value;
  return isKey(alias) && isKey(key) ? { alias, key } : null;
}

function readOverride(value: unknown): Override | null {
  if (!isObject(value)) return null;
  const { key, topic, name, category, at } = value;
  if (!isKey(key)) return null;
  if ((topic !== undefined && !TOPIC_IDS.has(topic)) || (name !== undefined && !isText(name)) || (category !== undefined && !isText(category))) return null;
  if (at !== undefined && !isTime(at)) return null;
  const override: Override = { key };
  if (topic !== undefined) override.topic = topic as TopicId;
  if (name !== undefined) override.name = name;
  if (category !== undefined) override.category = category;
  if (at !== undefined) override.at = at;
  return override;
}

function readRemoved(value: unknown): Removed | null {
  if (!isObject(value)) return null;
  const { key, at } = value;
  return isKey(key) && isTime(at) ? { key, at } : null;
}

function readEntry(value: unknown): ReadingEntry | null {
  if (!isObject(value)) return null;
  const { key, title, url, category, savedAt, readAt, unreadAt } = value;
  if (!isKey(key) || !isText(title) || !isWebAddress(url) || !isText(category) || !isTime(savedAt)) return null;
  if ((readAt !== undefined && !isTime(readAt)) || (unreadAt !== undefined && !isTime(unreadAt))) return null;
  const entry: ReadingEntry = { key, title, url, category, savedAt };
  if (readAt !== undefined) entry.readAt = readAt;
  if (unreadAt !== undefined) entry.unreadAt = unreadAt;
  return entry;
}

function readSite(value: unknown): CustomSite | null {
  if (!isObject(value)) return null;
  const { host } = value;
  return isText(host) && customSiteHost(host) === host ? { host } : null;
}

function readTheme(value: unknown): BackupTheme {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** A backup read from a file, with how many of its records were damaged and left out. */
export interface ReadBackup {
  backup: Backup;
  damaged: number;
}

const NOT_A_BACKUP = 'This file is not a WikiTrace backup. Choose a file made by "Download a backup".';

/**
 * Reads a backup file's text, or throws `BackupError` saying why it cannot be imported: not a
 * backup, version 1's export (which the Import tab reads), or a format newer than this version's.
 */
export function readBackup(text: string): ReadBackup {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BackupError(NOT_A_BACKUP);
  }
  if (Array.isArray(value) || (isObject(value) && !Object.hasOwn(value, 'format') && ['pages', 'readingList', 'trackedSites'].some((name) => Object.hasOwn(value, name)))) {
    throw new BackupError('This is an export of WikiTrace 1, not a backup: import it on the Import tab, under "Data from WikiTrace 1".');
  }
  if (!isObject(value)) throw new BackupError(NOT_A_BACKUP);
  const { format, version, records: source, settings: storedSettings, exportedAt: stamp, app: maker } = value;
  if (format !== BACKUP_FORMAT) throw new BackupError(NOT_A_BACKUP);
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new BackupError(NOT_A_BACKUP);
  if (version > BACKUP_VERSION) {
    throw new BackupError(
      `This backup was made by a newer version of WikiTrace (backup format ${String(version)}; this version reads format ${String(BACKUP_VERSION)}). Update WikiTrace, then import it again. Nothing was changed.`,
    );
  }
  if (!isObject(source)) throw new BackupError(`${NOT_A_BACKUP} It has no records.`);

  let damaged = 0;
  const list = <T>(name: keyof Records, read: (item: unknown) => T | null): T[] => {
    const items = source[name];
    if (items === undefined) return [];
    if (!Array.isArray(items)) {
      damaged += 1;
      return [];
    }
    const kept: T[] = [];
    for (const item of items as unknown[]) {
      const record = read(item);
      if (record === null) damaged += 1;
      else kept.push(record);
    }
    return kept;
  };
  const records: Records = {
    ...noRecords(),
    pages: list('pages', readPage),
    visits: list('visits', readVisit),
    aliases: list('aliases', readAlias),
    overrides: list('overrides', readOverride),
    removed: list('removed', readRemoved),
    reading: list('reading', readEntry),
    sites: list('sites', readSite),
  };
  const settings = isObject(storedSettings) ? storedSettings : {};
  const exportedAt = isTime(stamp) ? stamp : 0;
  const app = isText(maker) ? maker : '';
  return { backup: makeBackup(records, backupSettings(parseSettings(settings), readTheme(settings['theme'])), app, exportedAt), damaged };
}

// ---------------------------------------------------------------------------------------------
// The reminder

/** The `meta` record `backup`: when the last backup was made, and until when the owner put the reminder off. */
export interface BackupState {
  lastAt?: number;
  snoozedUntil?: number;
}

export function parseBackupState(value: unknown): BackupState {
  const state: BackupState = {};
  if (isObject(value)) {
    const { lastAt, snoozedUntil } = value;
    if (isTime(lastAt)) state.lastAt = lastAt;
    if (isTime(snoozedUntil)) state.snoozedUntil = snoozedUntil;
  }
  return state;
}

/**
 * Whether to remind the owner to back up: the archive holds something, and the last backup, or
 * without one the oldest visit, is more than `REMIND_AFTER` old, unless the owner said "Later"
 * less than `SNOOZE` ago.
 */
export function reminderDue(state: BackupState, oldestVisit: number | undefined, now: number): boolean {
  if (oldestVisit === undefined) return false;
  if (state.snoozedUntil !== undefined && now < state.snoozedUntil) return false;
  return now - (state.lastAt ?? oldestVisit) > REMIND_AFTER;
}
