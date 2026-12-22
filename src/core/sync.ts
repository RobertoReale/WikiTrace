// What sync keeps in the Gist (BRIEF.md section 13, PLAN.md task 6.6), and the errors it says in
// words for the owner. Pure: `src/background/sync.ts` talks to GitHub and to the archive.
//
// The archive, as a backup file (src/core/backup.ts), is sealed whole (src/core/crypto.ts) and
// its base64 cut into part files below 900 kB, which GitHub's API returns whole. A manifest file,
// in clear, names the parts with their size and SHA-256, the salt and rounds of the key, and the
// nonce. It holds nothing of the archive but its size.
//
// A push writes its parts under new names, then the manifest, last, in one request that also
// deletes the parts the manifest replaced: until that request, readers still find the previous
// manifest and every part it names, so a push stopped half-way is never read as whole.

import { fromBase64, IV_BYTES, MAX_KDF_ITERATIONS, randomBytes, seal, SealError, sha256, splitText, toBase64, unseal, utf8 } from './crypto';

export const SYNC_FORMAT = 'wikitrace-sync';
/** The manifest's format this version writes, and the newest it reads. */
export const SYNC_VERSION = 1;
/** v1 kept `wikitrace-data.json` in its Gist: another name, so that v1's Gist is never taken for this one. */
export const MANIFEST_FILE = 'wikitrace-sync.json';
const PART_PREFIX = 'wikitrace-part-';
/** Characters of base64, one byte each, in a part: below 900 kB whether a kB is 1,000 or 1,024 bytes. */
export const PART_SIZE = 896_000;
/**
 * A part no manifest names, older than this, is left by a push that stopped, or that lost the
 * race to another device's: the next push deletes it. Younger, it may belong to a push still
 * under way on another device.
 */
export const STALE_PART = 24 * 60 * 60 * 1000;

export interface PartEntry {
  name: string;
  /** Characters, which are bytes: the text is base64. */
  size: number;
  /** SHA-256 of the part's text, in hex: a part changed or cut short is told from a wrong passphrase. */
  sha256: string;
}

export interface SyncManifest {
  format: typeof SYNC_FORMAT;
  version: number;
  /** New at every push: whether the Gist changed since it was read is whether this did. */
  revision: string;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  parts: PartEntry[];
}

// ---------------------------------------------------------------------------------------------
// Errors

export type SyncErrorKind = 'setup' | 'passphrase' | 'token' | 'network' | 'missing' | 'damaged' | 'newer' | 'gone' | 'limit' | 'github' | 'busy';

/** Why a sync stopped, in words for the owner. */
export class SyncError extends Error {
  constructor(
    readonly kind: SyncErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

const NEW_GIST = 'choose "Start a new Gist" in a browser that holds the archive';

export const SYNC_MESSAGES = {
  setup: 'Enter a GitHub token and a passphrase first.',
  passphrase: `The passphrase does not open the archive in the Gist. Nothing was changed. Type the passphrase chosen in your other browser; if it is forgotten, ${NEW_GIST}.`,
  token: 'GitHub refused the token: it may have been revoked or have expired, or it lacks the "gist" permission. Create a new token with the "gist" scope on GitHub, then enter it here.',
  network: 'GitHub could not be reached. Check the connection, then sync again.',
  newer: 'The archive in the Gist was written by a newer version of WikiTrace. Update WikiTrace, then sync again. Nothing was changed.',
  gone: `The Gist this browser synced with is gone, or the token cannot see it. Enter a token of the account that holds it, or ${NEW_GIST}.`,
  limit: 'GitHub asks WikiTrace to wait before it sends more requests. Sync again in an hour.',
  busy: 'Another browser kept changing the Gist while this one synced. Sync again in a minute.',
} as const;

export function syncError(kind: keyof typeof SYNC_MESSAGES): SyncError {
  return new SyncError(kind, SYNC_MESSAGES[kind]);
}

/** A part the manifest names is not in the Gist. */
export function missingPart(index: number, count: number): SyncError {
  return new SyncError('missing', `Part ${String(index + 1)} of ${String(count)} of the archive is missing from the Gist, so it cannot be read. Nothing was changed. To sync again, ${NEW_GIST}.`);
}

/** The Gist holds something that is not what a push wrote. */
export function damaged(what: string): SyncError {
  return new SyncError('damaged', `The archive in the Gist is damaged (${what}), so it cannot be read. Nothing was changed. To sync again, ${NEW_GIST}.`);
}

export function githubError(status: number): SyncError {
  return new SyncError('github', `GitHub answered with an error (HTTP ${String(status)}). Sync again later.`);
}

// ---------------------------------------------------------------------------------------------
// The dashboard and the service worker

/** The message a dashboard sends the service worker to sync now; the reply is a `SyncOutcome`. */
export const SYNC_NOW = 'wikitrace:sync';

export function isSyncMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === SYNC_NOW;
}

export interface SyncResult {
  gistId: string;
  /** Whether the Gist was written: not when it held what the archive holds. */
  pushed: boolean;
  /** Pages and visits the archive held before and after. */
  pages: { before: number; after: number };
  visits: { before: number; after: number };
}

/** How a sync ended, as the dashboard is told. `failed` is an error sync did not expect. */
export type SyncOutcome = ({ ok: true } & SyncResult) | { ok: false; kind: SyncErrorKind | 'failed'; message: string };

// ---------------------------------------------------------------------------------------------
// Names

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** The time in base 36, so that a part's age can be read from its name, and 8 random bytes. */
export function newRevision(now: number, random: Uint8Array = randomBytes(8)): string {
  return `${Math.floor(now).toString(36)}-${hex(random)}`;
}

export function partName(revision: string, index: number): string {
  return `${PART_PREFIX}${revision}-${String(index + 1).padStart(3, '0')}.txt`;
}

const PART_NAME = /^wikitrace-part-([0-9a-z]+)-[0-9a-f]+-\d+\.txt$/;

/** When the part named so was written, by its writer's clock; undefined for a file that is no part. */
export function partTime(name: string): number | undefined {
  const match = PART_NAME.exec(name);
  if (match?.[1] === undefined) return undefined;
  const time = parseInt(match[1], 36);
  return Number.isSafeInteger(time) ? time : undefined;
}

// ---------------------------------------------------------------------------------------------
// The manifest

type Fields = Record<string, unknown>;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBase64(value: unknown, bytes?: number): value is string {
  if (typeof value !== 'string') return false;
  try {
    const length = fromBase64(value).length;
    return bytes === undefined ? length > 0 : length === bytes;
  } catch {
    return false;
  }
}

function readPart(value: unknown): PartEntry | null {
  if (!isObject(value)) return null;
  const { name, size, sha256: digest } = value;
  if (typeof name !== 'string' || partTime(name) === undefined) return null;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > PART_SIZE) return null;
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return null;
  return { name, size, sha256: digest };
}

/** The manifest in a file's text; throws `SyncError` for a newer format or for one that is not a manifest. */
export function readManifest(text: string): SyncManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw damaged('its manifest is not JSON');
  }
  if (!isObject(value) || value['format'] !== SYNC_FORMAT) throw damaged('its manifest is not one');
  const { version, revision, kdf, cipher, parts } = value;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw damaged('its manifest has no version');
  if (version > SYNC_VERSION) throw syncError('newer');
  if (typeof revision !== 'string' || revision === '') throw damaged('its manifest has no revision');
  if (!isObject(kdf) || kdf['name'] !== 'PBKDF2' || kdf['hash'] !== 'SHA-256') throw damaged('its key is not derived as this version derives keys');
  const { iterations, salt } = kdf;
  if (typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 1 || iterations > MAX_KDF_ITERATIONS || !isBase64(salt)) {
    throw damaged('the derivation of its key is not readable');
  }
  if (!isObject(cipher) || cipher['name'] !== 'AES-GCM' || !isBase64(cipher['iv'], IV_BYTES)) throw damaged('its cipher is not AES-GCM');
  if (!Array.isArray(parts) || parts.length === 0) throw damaged('its manifest names no part');
  const entries = (parts as unknown[]).map(readPart);
  if (entries.some((entry) => entry === null)) throw damaged('its manifest names a part it cannot describe');
  return {
    format: SYNC_FORMAT,
    version,
    revision,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt },
    cipher: { name: 'AES-GCM', iv: cipher['iv'] },
    parts: entries as PartEntry[],
  };
}

/** The data AES-GCM authenticates with the archive: a part of another push cannot pass for one of this. */
function boundTo(revision: string): Uint8Array<ArrayBuffer> {
  return utf8(`${SYNC_FORMAT}/${String(SYNC_VERSION)}/${revision}`);
}

/** A sealed archive: its manifest, and the text of each part by name. */
export interface Sealed {
  manifest: SyncManifest;
  parts: Map<string, string>;
}

/**
 * Seals the archive's text (a backup file) under `key`, which `salt` and `iterations` derive from
 * the passphrase, and cuts it into parts of at most `partSize` characters.
 */
export async function sealArchive(text: string, key: CryptoKey, salt: string, iterations: number, revision: string, partSize: number = PART_SIZE): Promise<Sealed> {
  const iv = randomBytes(IV_BYTES);
  const sealed = toBase64(await seal(text, key, iv, boundTo(revision)));
  const pieces = splitText(sealed, Math.min(partSize, PART_SIZE));
  const parts = new Map(pieces.map((piece, index) => [partName(revision, index), piece]));
  const entries = await Promise.all([...parts].map(async ([name, piece]) => ({ name, size: piece.length, sha256: await sha256(piece) })));
  return {
    manifest: { format: SYNC_FORMAT, version: SYNC_VERSION, revision, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt }, cipher: { name: 'AES-GCM', iv: toBase64(iv) }, parts: entries },
    parts,
  };
}

/**
 * The archive's text from its parts, `partText` giving each part's text by name, or undefined
 * for a part the Gist does not hold. Throws `SyncError`: `missing` for an absent part, never an
 * empty archive; `damaged` for a part that is not what the manifest says; `passphrase` when every
 * part is intact and the key does not open them.
 */
export async function unsealArchive(manifest: SyncManifest, partText: (name: string) => string | undefined, key: CryptoKey): Promise<string> {
  const pieces: string[] = [];
  for (const [index, part] of manifest.parts.entries()) {
    const text = partText(part.name);
    if (text === undefined) throw missingPart(index, manifest.parts.length);
    if (text.length !== part.size || (await sha256(text)) !== part.sha256) throw damaged(`part ${String(index + 1)} is not the one its manifest names`);
    pieces.push(text);
  }
  let data: Uint8Array<ArrayBuffer>;
  try {
    data = fromBase64(pieces.join(''));
  } catch {
    throw damaged('its parts are not base64');
  }
  try {
    return await unseal(data, key, fromBase64(manifest.cipher.iv), boundTo(manifest.revision));
  } catch (error) {
    if (error instanceof SealError) throw syncError('passphrase');
    throw damaged('its content is not gzip');
  }
}
