// Sync's records in the `meta` store (PLAN.md task 6.6): `sync`, its token, passphrase and Gist,
// kept apart from the settings so that nothing that copies the settings carries them (a backup
// names its settings one by one, src/core/backup.ts); and `syncStatus`, how the last sync went,
// which the Settings view shows. Neither is ever exported or synced, and "Delete everything"
// deletes both.

import type { SyncErrorKind } from '../core/sync';
import { read, write, type ArchiveDb } from './index';

/** The `meta` record of `SyncConfig`. */
export const SYNC_META = 'sync';
/** The `meta` record of `SyncStatus`. */
export const SYNC_STATUS_META = 'syncStatus';

export interface SyncConfig {
  /** A GitHub token with the `gist` scope. */
  token: string;
  passphrase: string;
  /** The Gist synced with; found or made by the first sync. */
  gistId?: string;
  /** "Start a new Gist": the next sync makes one instead of looking for the account's Gists. */
  fresh?: boolean;
  /** Whether sync runs once a day by itself. */
  daily: boolean;
}

export interface SyncStatus {
  /** When the last sync that went through ended. */
  lastAt?: number;
  /** What it brought: pages and visits the archive held before and after it. */
  pages?: { before: number; after: number };
  visits?: { before: number; after: number };
  /** Why the last sync stopped, if it did; cleared by one that goes through. */
  error?: { kind: SyncErrorKind | 'failed'; message: string; at: number };
}

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** The configuration in a stored value; null without a token and a passphrase. */
export function parseSyncConfig(value: unknown): SyncConfig | null {
  if (!isObject(value) || !isFilled(value['token']) || !isFilled(value['passphrase'])) return null;
  const config: SyncConfig = { token: value['token'], passphrase: value['passphrase'], daily: value['daily'] === true };
  if (isFilled(value['gistId'])) config.gistId = value['gistId'];
  else if (value['fresh'] === true) config.fresh = true;
  return config;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function readSpan(value: unknown): { before: number; after: number } | undefined {
  if (!isObject(value) || !isTime(value['before']) || !isTime(value['after'])) return undefined;
  return { before: value['before'], after: value['after'] };
}

export function parseSyncStatus(value: unknown): SyncStatus {
  const status: SyncStatus = {};
  if (!isObject(value)) return status;
  if (isTime(value['lastAt'])) status.lastAt = value['lastAt'];
  const pages = readSpan(value['pages']);
  const visits = readSpan(value['visits']);
  if (pages !== undefined && visits !== undefined) Object.assign(status, { pages, visits });
  const error = value['error'];
  if (isObject(error) && typeof error['kind'] === 'string' && typeof error['message'] === 'string' && isTime(error['at'])) {
    status.error = { kind: error['kind'] as SyncErrorKind, message: error['message'], at: error['at'] };
  }
  return status;
}

export async function loadSyncConfig(db: ArchiveDb): Promise<SyncConfig | null> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SYNC_META));
  return parseSyncConfig(record?.value);
}

/** Changes the configuration, if there is one, in one transaction; resolves with it as saved. */
function updateConfig(db: ArchiveDb, change: (config: SyncConfig) => SyncConfig | null): Promise<SyncConfig | null> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const current = parseSyncConfig((await store.get(SYNC_META))?.value);
    if (current === null) return null;
    const next = change(current);
    if (next !== null) await store.put({ name: SYNC_META, value: next });
    return next;
  });
}

/**
 * Saves the token, trimmed of the spaces a paste brings, and the passphrase as typed, whose spaces
 * may be part of it. The Gist already found
 * is kept: a new token of the same account, or a passphrase typed again, still syncs with it.
 */
export function saveSyncSecrets(db: ArchiveDb, token: string, passphrase: string): Promise<SyncConfig> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const current = parseSyncConfig((await store.get(SYNC_META))?.value);
    const config: SyncConfig = { ...(current ?? { daily: false }), token: token.trim(), passphrase };
    if (!isFilled(config.token) || !isFilled(config.passphrase)) throw new Error('a token and a passphrase are both needed');
    await store.put({ name: SYNC_META, value: config });
    return config;
  });
}

export function setSyncDaily(db: ArchiveDb, daily: boolean): Promise<SyncConfig | null> {
  return updateConfig(db, (config) => ({ ...config, daily }));
}

/**
 * "Start a new Gist": the next sync makes one, with the passphrase saved now, from this browser's
 * archive. The Gist synced with until now is left as it is (PLAN.md section 3, D6).
 */
export function startNewGist(db: ArchiveDb): Promise<SyncConfig | null> {
  return updateConfig(db, (config) => {
    const next: SyncConfig = { ...config, fresh: true };
    delete next.gistId;
    return next;
  });
}

/**
 * Remembers the Gist a sync found or made, unless the owner changed the token or forgot sync
 * meanwhile: a Gist is only kept for the account and passphrase that found it.
 */
export function adoptGist(db: ArchiveDb, found: SyncConfig, gistId: string): Promise<SyncConfig | null> {
  return updateConfig(db, (config) => {
    if (config.token !== found.token || config.passphrase !== found.passphrase) return null;
    const next: SyncConfig = { ...config, gistId };
    delete next.fresh;
    return next;
  });
}

/** Forgets the token, the passphrase, the Gist and how the last sync went. Nothing is deleted on GitHub. */
export function forgetSync(db: ArchiveDb): Promise<void> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    await Promise.all([store.delete(SYNC_META), store.delete(SYNC_STATUS_META)]);
  });
}

export async function loadSyncStatus(db: ArchiveDb): Promise<SyncStatus> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(SYNC_STATUS_META));
  return parseSyncStatus(record?.value);
}

/** Records how a sync went: one that went through, or why one stopped, keeping when the last one went through. */
export function saveSyncStatus(db: ArchiveDb, outcome: Omit<SyncStatus, 'error'> | { error: NonNullable<SyncStatus['error']> }): Promise<void> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const current = parseSyncStatus((await store.get(SYNC_STATUS_META))?.value);
    const next: SyncStatus = 'error' in outcome ? { ...current, error: outcome.error } : { ...outcome };
    await store.put({ name: SYNC_STATUS_META, value: next });
  });
}

/** What the Settings view shows: no secret, only whether there are some. */
export interface SyncView {
  connected: boolean;
  daily: boolean;
  /** The Gist synced with, once a sync found or made it. */
  gistId?: string;
  /** Whether the next sync starts a new Gist. */
  fresh: boolean;
  status: SyncStatus;
}

export function loadSyncView(db: ArchiveDb): Promise<SyncView> {
  return read(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const [config, status] = await Promise.all([store.get(SYNC_META), store.get(SYNC_STATUS_META)]);
    const parsed = parseSyncConfig(config?.value);
    const view: SyncView = { connected: parsed !== null, daily: parsed?.daily ?? false, fresh: parsed?.fresh === true, status: parseSyncStatus(status?.value) };
    if (parsed?.gistId !== undefined) view.gistId = parsed.gistId;
    return view;
  });
}
