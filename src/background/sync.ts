// Sync through a secret GitHub Gist (BRIEF.md section 13, PLAN.md task 6.6): pull, merge, push,
// always encrypted. The owner starts it from Settings, or lets it run once a day.
//
// 1. Pull: read the Gist's manifest and parts (src/core/sync.ts), open them with the passphrase
//    and read the archive in them as a backup file is read: it comes from another device, so
//    it is untrusted input.
// 2. Merge it into the archive with the backup's merge (`mergeArchive`), in one transaction.
// 3. Push, unless the Gist already holds what the archive holds: seal the archive, write its
//    parts under new names, then read the Gist again. If another device pushed in between,
//    merge again from 1, so that its change is not lost; otherwise write the manifest, last.
//
// A visit recorded here during a sync is in the archive, which a merge never takes from: it is
// pushed by this sync if it came before the archive was read for the push, or by the next.
//
// Every request goes to api.github.com, with the token, or to gist.githubusercontent.com for a
// part too large for the API to return, without it. Nothing but sealed parts and the manifest is
// sent (BRIEF.md section 14). The token and the passphrase are never logged.

import { BACKUP_FORMAT, BACKUP_VERSION, BackupError, readBackup } from '../core/backup';
import { KDF_ITERATIONS, randomBytes, SALT_BYTES, toBase64, fromBase64, deriveKey } from '../core/crypto';
import { canonical, mergeRecords, noRecords, type Records } from '../core/merge';
import {
  damaged,
  githubError,
  isSyncMessage,
  MANIFEST_FILE,
  newRevision,
  partTime,
  readManifest,
  sealArchive,
  STALE_PART,
  SyncError,
  syncError,
  unsealArchive,
  type SyncManifest,
  type SyncOutcome,
  type SyncResult,
} from '../core/sync';
import { openArchive, read, type ArchiveDb } from '../db/index';
import { loadRecords, mergeArchive, RECORDS_STORES } from '../db/record';
import { adoptGist, loadSyncConfig, saveSyncStatus, type SyncConfig } from '../db/sync';

export const GITHUB_API = 'https://api.github.com';
/** Where GitHub serves a Gist's files whole, for those its API returns cut short. */
export const GIST_RAW_HOST = 'gist.githubusercontent.com';
/** The hosts sync needs (BRIEF.md section 14), added to the manifest's `host_permissions`. */
export const SYNC_PERMISSIONS = ['https://api.github.com/*', `https://${GIST_RAW_HOST}/*`] as const;

/** The daily alarm; it syncs only while the owner has "Sync once a day" on. */
export const SYNC_ALARM = 'sync';
const DAY_IN_MINUTES = 24 * 60;

/** A request GitHub does not answer within this is taken for no network. */
const TIMEOUT = 60_000;
/** GitHub lists at most 100 Gists a page. */
const PER_PAGE = 100;
/** Pages of Gists looked through for the archive's: 3,000 Gists. */
const MAX_LIST_PAGES = 30;
/** Times sync merges again because another device pushed while it was pushing, before it gives up. */
const MAX_ROUNDS = 5;
const DESCRIPTION = 'WikiTrace sync: an archive encrypted with a passphrase';

// ---------------------------------------------------------------------------------------------
// GitHub's API

interface GistFile {
  content?: string;
  truncated?: boolean;
  raw_url?: string;
}

interface Gist {
  id: string;
  files: Record<string, GistFile | null>;
  /** More than 300 files, of which the API listed only the first. */
  truncated?: boolean;
  updated_at?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asGist(value: unknown): Gist {
  if (!isObject(value) || typeof value['id'] !== 'string' || !isObject(value['files'])) throw damaged('GitHub described the Gist in a way this version does not know');
  return value as unknown as Gist;
}

/** What a 404 of the API means. */
type NotFound = 'token' | 'gone';

/** What a part or the manifest is to write, or null to delete it. */
type FileChanges = Record<string, { content: string } | null>;

class GitHub {
  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch,
  ) {}

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      // `no-store`: GitHub lets a reply be cached for a minute, and whether another device pushed
      // can only be told from a fresh one.
      return await this.fetcher(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) });
    } catch {
      throw syncError('network');
    }
  }

  private async call(method: string, path: string, body?: unknown, notFound: NotFound = 'token'): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await this.send(`${GITHUB_API}${path}`, init);
    if (!response.ok) throw statusError(response, notFound);
    try {
      return await response.json();
    } catch {
      throw syncError('network');
    }
  }

  async gist(id: string): Promise<Gist> {
    return asGist(await this.call('GET', `/gists/${encodeURIComponent(id)}`, undefined, 'gone'));
  }

  async list(page: number): Promise<Gist[]> {
    const value = await this.call('GET', `/gists?per_page=${String(PER_PAGE)}&page=${String(page)}`);
    if (!Array.isArray(value)) throw damaged('GitHub listed the Gists in a way this version does not know');
    return (value as unknown[]).map(asGist);
  }

  async create(files: FileChanges): Promise<Gist> {
    return asGist(await this.call('POST', '/gists', { description: DESCRIPTION, public: false, files }));
  }

  async update(id: string, files: FileChanges): Promise<void> {
    await this.call('PATCH', `/gists/${encodeURIComponent(id)}`, { files }, 'gone');
  }

  /** A file's whole text from its `raw_url`, which only `gist.githubusercontent.com` may give. */
  async raw(address: string | undefined): Promise<string> {
    let url: URL;
    try {
      url = new URL(address ?? '');
    } catch {
      throw damaged('GitHub gave no address for a file it cut short');
    }
    if (url.protocol !== 'https:' || url.hostname !== GIST_RAW_HOST || url.port !== '' || url.username !== '') throw damaged('GitHub gave an unexpected address for a file it cut short');
    // The address names the Gist's revision, and a secret Gist's files are read without the token.
    const response = await this.send(url.href, { method: 'GET' });
    if (response.ok) return response.text();
    if (response.status === 429) throw syncError('limit');
    throw response.status === 404 ? damaged('a part GitHub listed could not be downloaded') : githubError(response.status);
  }
}

/**
 * What an API error means for the owner. GitHub answers 404 to a token that may not see a
 * resource, so a 404 means the token for the list and a new Gist, and a Gist gone for one Gist.
 */
function statusError(response: Response, notFound: NotFound): SyncError {
  const { status } = response;
  if (status === 401) return syncError('token');
  if (status === 429 || (status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) return syncError('limit');
  if (status === 403) return syncError('token');
  if (status === 404) return syncError(notFound);
  return githubError(status);
}

// ---------------------------------------------------------------------------------------------
// Reading the Gist

/** The keys the passphrase gives, by salt and rounds: deriving one takes a noticeable moment. */
class KeyRing {
  private readonly keys = new Map<string, Promise<CryptoKey>>();

  constructor(private readonly passphrase: string) {}

  key(salt: string, iterations: number): Promise<CryptoKey> {
    const name = `${String(iterations)}:${salt}`;
    let key = this.keys.get(name);
    if (key === undefined) {
      key = deriveKey(this.passphrase, fromBase64(salt), iterations);
      this.keys.set(name, key);
    }
    return key;
  }
}

async function fileText(github: GitHub, file: GistFile): Promise<string> {
  return file.truncated === true || typeof file.content !== 'string' ? github.raw(file.raw_url) : file.content;
}

/** The Gist's manifest, or null when it holds none, as a new Gist or another one of the account. */
async function manifestOf(github: GitHub, gist: Gist): Promise<SyncManifest | null> {
  if (gist.truncated === true) throw damaged('it holds more files than GitHub lists');
  const file = gist.files[MANIFEST_FILE];
  if (file === undefined || file === null) return null;
  return readManifest(await fileText(github, file));
}

/** The archive the Gist holds, and its records in their canonical text, to compare with the archive's. */
interface Remote {
  manifest: SyncManifest;
  records: Records;
  text: string;
}

/**
 * The archive in the Gist, or null if it holds none yet. Throws `SyncError` for a missing or
 * damaged part, a wrong passphrase, a newer format, or a record this version cannot read, which a
 * push would then drop from the Gist.
 */
async function readRemote(github: GitHub, gist: Gist, keys: KeyRing, manifest?: SyncManifest | null): Promise<Remote | null> {
  const found = manifest === undefined ? await manifestOf(github, gist) : manifest;
  if (found === null) return null;
  const texts = new Map<string, string>();
  for (const part of found.parts) {
    const file = gist.files[part.name];
    if (file !== undefined && file !== null) texts.set(part.name, await fileText(github, file));
  }
  const key = await keys.key(found.kdf.salt, found.kdf.iterations);
  const text = await unsealArchive(found, (name) => texts.get(name), key);
  let records: Records;
  try {
    const { backup, damaged: left } = readBackup(text);
    if (left > 0) throw damaged(`${String(left)} of its records cannot be read by this version`);
    records = backup.records;
  } catch (error) {
    if (!(error instanceof BackupError)) throw error;
    throw isNewer(text) ? syncError('newer') : damaged('its content is not a WikiTrace archive');
  }
  const normal = normalize(records);
  return { manifest: found, records: normal, text: canonical(normal) };
}

function isNewer(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) && typeof value['version'] === 'number' && value['version'] > BACKUP_VERSION;
  } catch {
    return false;
  }
}

/** Records in the merge's canonical form, the custom sites sorted: two devices compare equal when they hold the same. */
function normalize(records: Readonly<Records>): Records {
  return mergeRecords(records, noRecords());
}

/**
 * The archive's Gist among the account's: the most recently changed of those that hold a
 * manifest and that the passphrase opens. Null when none holds one. Throws `passphrase` when some
 * do and the passphrase opens none: a forgotten passphrase, or one mistyped.
 */
async function discover(github: GitHub, keys: KeyRing): Promise<{ gist: Gist; remote: Remote } | null> {
  const candidates: Gist[] = [];
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const listed = await github.list(page);
    candidates.push(...listed.filter((gist) => isObject(gist.files[MANIFEST_FILE])));
    if (listed.length < PER_PAGE) break;
  }
  candidates.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  let refused = false;
  for (const candidate of candidates) {
    const gist = await github.gist(candidate.id);
    try {
      const remote = await readRemote(github, gist, keys);
      if (remote !== null) return { gist, remote };
    } catch (error) {
      if (!(error instanceof SyncError && error.kind === 'passphrase')) throw error;
      refused = true;
    }
  }
  if (refused) throw syncError('passphrase');
  return null;
}

// ---------------------------------------------------------------------------------------------
// Syncing

/** The archive's records as one transaction sees them, in canonical form. */
async function localRecords(db: ArchiveDb): Promise<Records> {
  return normalize(await read(db, RECORDS_STORES, (tx) => loadRecords(tx)));
}

export interface SyncOptions {
  /** `fetch`, or a fake GitHub's in a test. */
  fetch?: typeof fetch;
  now?: () => number;
  /** The version of WikiTrace, written with the archive. */
  app?: string;
  /** Characters a part may hold, at most `PART_SIZE`: smaller in tests, to see several parts. */
  partSize?: number;
}

/**
 * One sync of the archive with its Gist: pull, merge, push. Throws `SyncError`; the archive has
 * then taken at most what it pulled, and a manifest was written only if the push went through.
 */
export async function syncArchive(db: ArchiveDb, options: SyncOptions = {}): Promise<SyncResult> {
  const config = await loadSyncConfig(db);
  if (config === null) throw syncError('setup');
  const now = options.now ?? Date.now;
  const github = new GitHub(config.token, options.fetch ?? globalThis.fetch.bind(globalThis));
  const keys = new KeyRing(config.passphrase);

  let gist: Gist | null = null;
  let remote: Remote | null = null;
  if (config.gistId !== undefined) {
    gist = await github.gist(config.gistId);
    remote = await readRemote(github, gist, keys);
  } else if (config.fresh !== true) {
    const found = await discover(github, keys);
    if (found !== null) {
      ({ gist, remote } = found);
      await adoptGist(db, config, gist.id);
    }
  }

  const start = await localRecords(db);
  const before = { pages: start.pages.length, visits: start.visits.length };
  const result = (local: Records, gistId: string, pushed: boolean): SyncResult => ({
    gistId,
    pushed,
    pages: { before: before.pages, after: local.pages.length },
    visits: { before: before.visits, after: local.visits.length },
  });

  /** Parts this sync wrote and then gave up on, for a push that lost the race: the manifest's write deletes them. */
  const abandoned = new Set<string>();
  let local = start;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (round > 0) local = await localRecords(db);
    if (gist !== null && remote !== null) {
      if (canonical(local) === remote.text) return result(local, gist.id, false);
      await mergeArchive(db, remote.records);
      local = await localRecords(db);
      if (canonical(local) === remote.text) return result(local, gist.id, false);
    }

    const salt = remote?.manifest.kdf.salt ?? toBase64(randomBytes(SALT_BYTES));
    const key = await keys.key(salt, KDF_ITERATIONS);
    const payload = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: now(), app: options.app ?? '', records: local });
    const sealed = await sealArchive(payload, key, salt, KDF_ITERATIONS, newRevision(now()), options.partSize);
    const names = [...sealed.parts.keys()];
    const content = (name: string) => ({ content: sealed.parts.get(name) ?? '' });

    // The parts, one request each, so that none is large.
    let rest = names;
    if (gist === null) {
      const [first = ''] = names;
      gist = await github.create({ [first]: content(first) });
      await adoptGist(db, config, gist.id);
      rest = names.slice(1);
    }
    for (const name of rest) await github.update(gist.id, { [name]: content(name) });

    // Did another device push since the Gist was read?
    const latest = await github.gist(gist.id);
    const current = await manifestOf(github, latest);
    if (current?.revision !== remote?.manifest.revision) {
      for (const name of names) abandoned.add(name);
      gist = latest;
      remote = await readRemote(github, latest, keys, current);
      continue;
    }

    // The manifest, last, with the parts it replaces and those nobody will name deleted.
    const replaced = new Set(remote?.manifest.parts.map((part) => part.name));
    const named = new Set(names);
    const time = now();
    const unused = (name: string): boolean => {
      if (named.has(name) || name === MANIFEST_FILE) return false;
      const written = partTime(name);
      return written !== undefined && (replaced.has(name) || abandoned.has(name) || time - written > STALE_PART);
    };
    const changes: FileChanges = { [MANIFEST_FILE]: { content: JSON.stringify(sealed.manifest) } };
    for (const name of Object.keys(latest.files)) if (unused(name)) changes[name] = null;
    await github.update(gist.id, changes);
    return result(local, gist.id, true);
  }
  throw syncError('busy');
}

/** Syncs and records how it went in `syncStatus`, for the Settings view; never throws. */
export async function syncAndRecord(db: ArchiveDb, options: SyncOptions = {}): Promise<SyncOutcome> {
  const now = options.now ?? Date.now;
  try {
    const result = await syncArchive(db, options);
    await saveSyncStatus(db, { lastAt: now(), pages: result.pages, visits: result.visits });
    return { ok: true, ...result };
  } catch (error) {
    const known = error instanceof SyncError;
    const kind = known ? error.kind : 'failed';
    const message = known ? error.message : `Sync stopped: ${error instanceof Error ? error.message : String(error)}`;
    // The message names what went wrong, never the token or the passphrase.
    console.error(`WikiTrace: sync stopped (${kind}): ${message}`);
    try {
      await saveSyncStatus(db, { error: { kind, message, at: now() } });
    } catch (saving) {
      console.error('WikiTrace: recording how sync went failed', saving);
    }
    return { ok: false, kind, message };
  }
}

let running: Promise<SyncOutcome> | undefined;

/** Syncs the archive; asked while a sync runs, it answers with that one's outcome. */
export function runSync(): Promise<SyncOutcome> {
  if (running !== undefined) return running;
  const current = (async (): Promise<SyncOutcome> => {
    const db = await openArchive();
    try {
      return await syncAndRecord(db, { app: chrome.runtime.getManifest().version });
    } finally {
      db.close();
    }
  })()
    .catch((error: unknown): SyncOutcome => ({ ok: false, kind: 'failed', message: `Sync stopped: ${error instanceof Error ? error.message : String(error)}` }))
    .finally(() => {
      running = undefined;
    });
  running = current;
  return current;
}

/** The daily run: only while "Sync once a day" is on. */
async function runDaily(): Promise<void> {
  const db = await openArchive();
  let config: SyncConfig | null;
  try {
    config = await loadSyncConfig(db);
  } finally {
    db.close();
  }
  if (config?.daily === true) await runSync();
}

/** Adds sync's listeners; called synchronously on every start of the service worker. */
export function startSync(): void {
  chrome.runtime.onMessage.addListener((message: unknown, _sender, reply: (outcome: SyncOutcome) => void) => {
    if (!isSyncMessage(message)) return undefined;
    void runSync().then(reply);
    // The reply comes later.
    return true;
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== SYNC_ALARM) return;
    runDaily().catch((error: unknown) => {
      console.error('WikiTrace: the daily sync failed', error);
    });
  });
  // The alarm always runs; whether it syncs is read from the archive when it rings.
  void (async () => {
    try {
      if ((await chrome.alarms.get(SYNC_ALARM)) === undefined) {
        await chrome.alarms.create(SYNC_ALARM, { delayInMinutes: DAY_IN_MINUTES, periodInMinutes: DAY_IN_MINUTES });
      }
    } catch (error) {
      console.error('WikiTrace: scheduling the daily sync failed', error);
    }
  })();
}
