// Sync (PLAN.md task 6.6, BRIEF.md section 13): the seal (src/core/crypto.ts), the Gist's format
// (src/core/sync.ts), and, on fake-indexeddb with a fake GitHub (tests/fixtures/sites/github.ts),
// syncs between archives of two devices (src/background/sync.ts): nothing of a page can be found
// in what is uploaded, a wrong passphrase changes nothing, a missing part is an error and not an
// empty archive, and what another device pushes between this one's pull and push is not lost.
// No test calls GitHub: `fetch` is the fake's, which refuses any other host.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncAndRecord, syncArchive, type SyncOptions } from '../../src/background/sync';
import { deriveKey, fromBase64, gunzip, randomBytes, seal, SealError, splitText, toBase64, unseal, utf8 } from '../../src/core/crypto';
import { canonical, mergeRecords, noRecords, type Records } from '../../src/core/merge';
import {
  MANIFEST_FILE,
  PART_SIZE,
  partName,
  partTime,
  readManifest,
  sealArchive,
  STALE_PART,
  SYNC_MESSAGES,
  SYNC_VERSION,
  SyncError,
  unsealArchive,
} from '../../src/core/sync';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { loadRecords, recordVisits, removePage, RECORDS_STORES, type VisitInput } from '../../src/db/record';
import { forgetSync, loadSyncConfig, loadSyncStatus, saveSyncSecrets, startNewGist, type SyncConfig } from '../../src/db/sync';
import { FakeGitHub, GIST_RAW_HOST, openGist } from '../fixtures/sites/github';

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'ghp_aTokenOfTheFakeGitHub0123456789abcd';
const PASSPHRASE = 'una passphrase lunga quanto basta';
const LOGIN = 'proprietario';

let counter = 0;
const open: ArchiveDb[] = [];

afterEach(() => {
  for (const db of open.splice(0)) db.close();
  vi.restoreAllMocks();
});

function github(): FakeGitHub {
  const fake = new FakeGitHub();
  fake.addAccount(LOGIN, TOKEN);
  return fake;
}

/** A device: an archive of its own, with sync's token and passphrase saved. */
async function device(passphrase = PASSPHRASE, token = TOKEN): Promise<ArchiveDb> {
  const db = await openArchive({ name: `sync-${String(++counter)}` });
  open.push(db);
  await saveSyncSecrets(db, token, passphrase);
  return db;
}

function visit(url: string, time: number, fields: Partial<VisitInput> = {}): VisitInput {
  return { url, time, how: 'link', source: 'live', ...fields };
}

const options = (fake: FakeGitHub, extra: SyncOptions = {}): SyncOptions => ({ fetch: fake.fetch, app: '2.0.0', ...extra });

function sync(db: ArchiveDb, fake: FakeGitHub, extra: SyncOptions = {}) {
  return syncArchive(db, options(fake, extra));
}

/** The archive's records in the merge's canonical form: two devices that hold the same compare equal. */
async function records(db: ArchiveDb): Promise<Records> {
  return mergeRecords(await read(db, RECORDS_STORES, (tx) => loadRecords(tx)), noRecords());
}

function keysOf(list: readonly { key: string }[]): string[] {
  return list.map((record) => record.key);
}

/** Requests that change something on GitHub. */
function writes(fake: FakeGitHub) {
  return fake.requests.filter((request) => request.method !== 'GET');
}

/** The only Gist of the account. */
function onlyGist(fake: FakeGitHub): string {
  const ids = fake.gistsOf(LOGIN);
  expect(ids).toHaveLength(1);
  return ids[0] ?? '';
}

/** Throws unless `run` rejects with a `SyncError` of this kind; resolves with it. */
async function failure(run: Promise<unknown>, kind: SyncError['kind']): Promise<SyncError> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(SyncError);
  expect((error as SyncError).kind).toBe(kind);
  return error as SyncError;
}

describe('the seal', () => {
  it('opens with the key and the bound data it was sealed with, and with nothing else', async () => {
    const salt = randomBytes(16);
    const key = await deriveKey(PASSPHRASE, salt);
    const iv = randomBytes(12);
    const text = 'Entropia, Calore, Termodinamica: àèìòù €';
    const sealed = await seal(text, key, iv, utf8('bound'));
    expect(await unseal(sealed, key, iv, utf8('bound'))).toBe(text);
    await expect(unseal(sealed, await deriveKey(`${PASSPHRASE}!`, salt), iv, utf8('bound'))).rejects.toBeInstanceOf(SealError);
    await expect(unseal(sealed, key, iv, utf8('other'))).rejects.toBeInstanceOf(SealError);
    const changed = sealed.slice();
    changed[5] = (changed[5] ?? 0) ^ 1;
    await expect(unseal(changed, key, iv, utf8('bound'))).rejects.toBeInstanceOf(SealError);
  });

  it('round-trips base64 of any bytes, and cuts text into pieces of the size asked', () => {
    // More than one chunk of `toBase64` (32,768 bytes); `getRandomValues` gives at most 65,536 a call.
    const bytes = new Uint8Array([...randomBytes(65_536), ...randomBytes(34_467)]);
    expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    expect(() => fromBase64('not base64!')).toThrow();
    expect(splitText('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
    expect(splitText('', 3)).toEqual(['']);
  });
});

describe('the Gist format', () => {
  async function sealed(text: string, partSize: number) {
    const salt = toBase64(randomBytes(16));
    const key = await deriveKey(PASSPHRASE, fromBase64(salt));
    return { key, salt, ...(await sealArchive(text, key, salt, 1000, '1abc-00ff00ff00ff00ff', partSize)) };
  }

  it('cuts the sealed archive into parts below 900 kB, which open whole in the manifest order', async () => {
    expect(PART_SIZE).toBeLessThan(900_000);
    // Random text barely compresses: about 40 kB of base64 in parts of 10 kB.
    const text = toBase64(randomBytes(30_000));
    const { key, manifest, parts } = await sealed(text, 10_000);
    expect(manifest.parts.length).toBeGreaterThanOrEqual(4);
    for (const part of manifest.parts) {
      expect(parts.get(part.name)?.length).toBe(part.size);
      expect(part.size).toBeLessThanOrEqual(10_000);
    }
    const manifestBack = readManifest(JSON.stringify(manifest));
    expect(manifestBack).toEqual(manifest);
    expect(await unsealArchive(manifestBack, (name) => parts.get(name), key)).toBe(text);
  });

  it('calls a missing part an error, never an empty archive; a part changed, damage; intact parts the key does not open, a wrong passphrase', async () => {
    const { key, salt, manifest, parts } = await sealed(toBase64(randomBytes(30_000)), 10_000);
    const second = manifest.parts[1]?.name ?? '';
    const missing = await failure(
      unsealArchive(manifest, (name) => (name === second ? undefined : parts.get(name)), key),
      'missing',
    );
    expect(missing.message).toContain(`Part 2 of ${String(manifest.parts.length)} of the archive is missing from the Gist`);
    expect(missing.message).toContain('Nothing was changed.');
    await failure(
      unsealArchive(manifest, (name) => (name === second ? `${parts.get(name)?.slice(0, -1) ?? ''}A` : parts.get(name)), key),
      'damaged',
    );
    const wrong = await failure(unsealArchive(manifest, (name) => parts.get(name), await deriveKey('another passphrase', fromBase64(salt), 1000)), 'passphrase');
    expect(wrong.message).toBe(SYNC_MESSAGES.passphrase);
  });

  it('refuses a manifest of a newer format, and one that is not a manifest', async () => {
    const { manifest } = await sealed('{}', PART_SIZE);
    const newer = await failure(Promise.resolve().then(() => readManifest(JSON.stringify({ ...manifest, version: SYNC_VERSION + 1 }))), 'newer');
    expect(newer.message).toBe(SYNC_MESSAGES.newer);
    await failure(Promise.resolve().then(() => readManifest('{"format":"wikitrace-sync"')), 'damaged');
    await failure(Promise.resolve().then(() => readManifest(JSON.stringify({ ...manifest, parts: [] }))), 'damaged');
    await failure(Promise.resolve().then(() => readManifest(JSON.stringify({ ...manifest, kdf: { ...manifest.kdf, iterations: 1e9 } }))), 'damaged');
  });

  it('reads the time a part was written from its name', () => {
    expect(partTime(partName(`${T0.toString(36)}-0123456789abcdef`, 0))).toBe(T0);
    expect(partTime(MANIFEST_FILE)).toBeUndefined();
    expect(partTime('wikitrace-data.json')).toBeUndefined();
  });
});

describe('sync between two devices', () => {
  it('gives each the other’s pages, carries a removal, and changes nothing when synced again', async () => {
    const fake = github();
    const a = await device();
    const b = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0, { title: 'Entropia' }), visit('https://it.wikipedia.org/wiki/Calore', T0 + 60_000)]);
    await recordVisits(b, [visit('https://en.wikipedia.org/wiki/Entropy', T0 + DAY), visit('https://www.treccani.it/enciclopedia/entropia/', T0 + 2 * DAY, { title: 'entropia' })]);

    expect((await sync(a, fake)).pushed).toBe(true);
    const gist = onlyGist(fake);
    expect((await loadSyncConfig(a))?.gistId).toBe(gist);
    const second = await sync(b, fake);
    expect(second).toMatchObject({ gistId: gist, pushed: true, pages: { before: 2, after: 4 } });
    expect((await loadSyncConfig(b))?.gistId).toBe(gist);
    expect(await sync(a, fake)).toMatchObject({ pushed: false, pages: { before: 2, after: 4 } });
    expect(keysOf((await records(a)).pages)).toEqual(['treccani:enciclopedia/entropia', 'wiki:en:Entropy', 'wiki:it:Calore', 'wiki:it:Entropia']);
    expect(await records(b)).toEqual(await records(a));

    await removePage(a, 'wiki:it:Calore', T0 + 3 * DAY);
    expect((await sync(a, fake)).pushed).toBe(true);
    expect((await sync(b, fake)).pushed).toBe(false);
    const after = await records(b);
    expect(keysOf(after.pages)).not.toContain('wiki:it:Calore');
    expect(after.removed).toEqual([{ key: 'wiki:it:Calore', at: T0 + 3 * DAY }]);
    expect(after).toEqual(await records(a));

    const writesBefore = writes(fake).length;
    const revisions = fake.revisionCount(gist);
    for (const db of [a, b, a]) expect((await sync(db, fake)).pushed).toBe(false);
    expect(writes(fake)).toHaveLength(writesBefore);
    expect(fake.revisionCount(gist)).toBe(revisions);
    expect(await records(b)).toEqual(after);
    expect(await records(a)).toEqual(after);
    // The Gist holds the manifest and the parts it names, nothing else.
    const files = fake.files(gist);
    expect([...files.keys()].sort()).toEqual([MANIFEST_FILE, ...readManifest(files.get(MANIFEST_FILE) ?? '').parts.map((part) => part.name)].sort());
  });

  it('uploads nothing in which a page’s title, address or key can be found, nor the token or the passphrase, even with base64 and gzip undone', async () => {
    const fake = github();
    const a = await device();
    const titles = ['Teorema della farfalla viola', 'Zibaldone di prova', 'Quaderno segreto di Ottobre'];
    await recordVisits(a, titles.map((title, index) => visit(`https://it.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`, T0 + index * 60_000, { title })));
    await recordVisits(a, [visit('https://www.treccani.it/enciclopedia/lessico-arcano/', T0 + DAY, { title: 'Lessico arcano' })]);
    // Several parts, and a second push, so that every kind of write is seen.
    await sync(a, fake, { partSize: 200 });
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Teorema_della_farfalla_viola', T0 + 2 * DAY)]);
    await sync(a, fake, { partSize: 200 });

    const archive = await records(a);
    const needles = [...titles, 'Lessico arcano', 'lessico-arcano', ...archive.pages.flatMap((page) => [page.key, page.url, page.title]), TOKEN, PASSPHRASE];
    for (const title of titles) expect(needles).toContain(title);

    const texts: string[] = [];
    for (const request of writes(fake)) texts.push(JSON.stringify(request.body));
    const files = fake.files(onlyGist(fake));
    texts.push(...files.values());
    // Every file, and the parts joined in order, read as base64 and then as gzip where they are.
    const manifest = readManifest(files.get(MANIFEST_FILE) ?? '');
    const joined = manifest.parts.map((part) => files.get(part.name) ?? '').join('');
    for (const text of [...files.values(), joined]) {
      try {
        const bytes = fromBase64(text);
        texts.push(Buffer.from(bytes).toString('latin1'));
        texts.push(new TextDecoder().decode(await gunzip(bytes)));
      } catch {
        // Not base64, or not gzip: it was searched as it is.
      }
    }
    expect(texts.length).toBeGreaterThan(files.size);
    for (const text of texts) {
      for (const needle of needles) {
        expect(text, `"${needle}" in what was uploaded`).not.toContain(needle);
        expect(text).not.toContain(JSON.stringify(needle).slice(1, -1));
        expect(text).not.toContain(encodeURIComponent(needle));
      }
    }
    // And the passphrase opens it: the test searched the real thing.
    const opened = (await openGist(files, PASSPHRASE)) as { records: Records };
    expect(keysOf(opened.records.pages)).toEqual(keysOf(archive.pages));
  });

  it('with a wrong passphrase, changes nothing: neither the archive nor the Gist, found or remembered', async () => {
    const fake = github();
    const a = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    await sync(a, fake);
    const gist = onlyGist(fake);
    const files = fake.files(gist);

    const b = await device('a passphrase typed wrong');
    await recordVisits(b, [visit('https://en.wikipedia.org/wiki/Entropy', T0 + DAY)]);
    const before = await records(b);
    const writesBefore = writes(fake).length;
    const outcome = await syncAndRecord(b, options(fake));
    expect(outcome).toEqual({ ok: false, kind: 'passphrase', message: SYNC_MESSAGES.passphrase });
    expect(await records(b)).toEqual(before);
    expect((await loadSyncConfig(b))?.gistId).toBeUndefined();
    expect(writes(fake)).toHaveLength(writesBefore);
    expect(fake.files(gist)).toEqual(files);
    expect(fake.gistsOf(LOGIN)).toEqual([gist]);
    expect((await loadSyncStatus(b)).error).toMatchObject({ kind: 'passphrase', message: SYNC_MESSAGES.passphrase });

    // A device that knew the Gist, whose passphrase was changed to a wrong one.
    await saveSyncSecrets(a, TOKEN, 'another wrong passphrase');
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Calore', T0 + 2 * DAY)]);
    const own = await records(a);
    await failure(sync(a, fake), 'passphrase');
    expect(await records(a)).toEqual(own);
    expect(writes(fake)).toHaveLength(writesBefore);
    expect(fake.files(gist)).toEqual(files);
  });

  it('calls a part missing from the Gist an error: the archive stays as it is, and nothing is pushed over the Gist', async () => {
    const fake = github();
    const a = await device();
    await recordVisits(a, ['Entropia', 'Calore', 'Termodinamica', 'Temperatura'].map((title, index) => visit(`https://it.wikipedia.org/wiki/${title}`, T0 + index * 60_000)));
    await sync(a, fake, { partSize: 100 });
    const gist = onlyGist(fake);
    const manifest = readManifest(fake.files(gist).get(MANIFEST_FILE) ?? '');
    expect(manifest.parts.length).toBeGreaterThan(2);
    fake.tamper(gist, (files) => files.delete(manifest.parts[1]?.name ?? ''));
    const files = fake.files(gist);
    const writesBefore = writes(fake).length;

    const b = await device();
    await recordVisits(b, [visit('https://en.wikipedia.org/wiki/Entropy', T0 + DAY)]);
    const before = await records(b);
    const error = await failure(sync(b, fake), 'missing');
    expect(error.message).toContain(`Part 2 of ${String(manifest.parts.length)}`);
    expect(await records(b)).toEqual(before);
    expect(keysOf(before.pages)).toEqual(['wiki:en:Entropy']);

    // The device that wrote it: an empty archive taken from the Gist would have changed nothing
    // here, but would have let it push over the parts that are still there.
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Calore', T0 + DAY)]);
    const own = await records(a);
    await failure(sync(a, fake, { partSize: 100 }), 'missing');
    expect(await records(a)).toEqual(own);
    expect(writes(fake)).toHaveLength(writesBefore);
    expect(fake.files(gist)).toEqual(files);
  });

  it('downloads from the raw address a part the API cut short (`truncated`)', async () => {
    const fake = github();
    const a = await device();
    const b = await device();
    await recordVisits(a, ['Entropia', 'Calore', 'Termodinamica'].map((title, index) => visit(`https://it.wikipedia.org/wiki/${title}`, T0 + index * 60_000)));
    await sync(a, fake, { partSize: 300 });
    fake.truncateAbove = 50;
    expect((await sync(b, fake)).pages).toEqual({ before: 0, after: 3 });
    const raw = fake.requests.filter((request) => request.host === GIST_RAW_HOST);
    expect(raw.length).toBeGreaterThan(1);
    expect(await records(b)).toEqual(await records(a));
  });

  it('does not lose what another device pushes between this one’s pull and its push: it merges again', async () => {
    const fake = github();
    const a = await device();
    const b = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    await sync(a, fake);
    await sync(b, fake);
    const gist = onlyGist(fake);

    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Calore', T0 + DAY)]);
    await recordVisits(b, [visit('https://en.wikipedia.org/wiki/Entropy', T0 + DAY)]);
    // A's first write is held; B syncs meanwhile.
    const held = fake.hold('PATCH');
    const syncing = sync(a, fake, { partSize: 100 });
    await held.reached;
    expect((await sync(b, fake)).pushed).toBe(true);
    held.release();
    const result = await syncing;
    expect(result).toMatchObject({ pushed: true, pages: { before: 2, after: 3 } });

    const pushed = (await openGist(fake.files(gist), PASSPHRASE)) as { records: Records };
    expect(keysOf(pushed.records.pages)).toEqual(['wiki:en:Entropy', 'wiki:it:Calore', 'wiki:it:Entropia']);
    // The parts A wrote before it knew of B's push, and B's, are deleted with the manifest's write.
    const files = fake.files(gist);
    expect([...files.keys()].sort()).toEqual([MANIFEST_FILE, ...readManifest(files.get(MANIFEST_FILE) ?? '').parts.map((part) => part.name)].sort());
    await sync(b, fake);
    expect(await records(b)).toEqual(await records(a));
  });

  it('pushes a visit recorded during a sync, then or at the next one', async () => {
    const fake = github();
    const a = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    await sync(a, fake);
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Calore', T0 + DAY)]);
    const held = fake.hold('PATCH');
    const syncing = sync(a, fake);
    await held.reached;
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Temperatura', T0 + 2 * DAY)]);
    held.release();
    await syncing;
    expect(keysOf((await records(a)).pages)).toContain('wiki:it:Temperatura');
    expect((await sync(a, fake)).pushed).toBe(true);
    const pushed = (await openGist(fake.files(onlyGist(fake)), PASSPHRASE)) as { records: Records };
    expect(canonical(pushed.records)).toBe(canonical(await records(a)));
  });

  it('deletes parts no manifest names once they are a day old, and leaves younger ones to the push that may still name them', async () => {
    const fake = github();
    const a = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    const now = T0 + 10 * DAY;
    await sync(a, fake, { now: () => now });
    const gist = onlyGist(fake);
    const old = partName(`${(now - STALE_PART - 1000).toString(36)}-0123456789abcdef`, 0);
    const young = partName(`${(now - 1000).toString(36)}-0123456789abcdef`, 0);
    fake.tamper(gist, (files) => {
      files.set(old, 'AAAA');
      files.set(young, 'AAAA');
      files.set('notes.md', 'the owner’s own file');
    });
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Calore', T0 + DAY)]);
    await sync(a, fake, { now: () => now });
    const names = [...fake.files(gist).keys()];
    expect(names).not.toContain(old);
    expect(names).toContain(young);
    expect(names).toContain('notes.md');
  });
});

describe('finding the Gist', () => {
  it('leaves version 1’s Gist and the account’s other Gists alone, and makes a secret one of its own', async () => {
    const fake = github();
    const v1 = fake.addGist(LOGIN, { 'wikitrace-data.json': '{"pages":{}}' });
    const a = await device();
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    await sync(a, fake);
    const ids = fake.gistsOf(LOGIN);
    expect(ids).toHaveLength(2);
    expect(fake.revisionCount(v1)).toBe(1);
    expect(fake.files(v1)).toEqual(new Map([['wikitrace-data.json', '{"pages":{}}']]));
    const created = fake.requests.find((request) => request.method === 'POST');
    expect(created?.body).toMatchObject({ public: false });
  });

  it('starts a new Gist when the passphrase is forgotten, leaving the old one; each passphrase then finds its own', async () => {
    const fake = github();
    const a = await device('the passphrase that will be forgotten');
    await recordVisits(a, [visit('https://it.wikipedia.org/wiki/Entropia', T0)]);
    await sync(a, fake);
    const old = onlyGist(fake);
    const oldRevisions = fake.revisionCount(old);

    await saveSyncSecrets(a, TOKEN, PASSPHRASE);
    await failure(sync(a, fake), 'passphrase');
    await startNewGist(a);
    expect((await sync(a, fake)).pushed).toBe(true);
    const fresh = fake.gistsOf(LOGIN).find((id) => id !== old) ?? '';
    expect((await loadSyncConfig(a))?.gistId).toBe(fresh);
    expect(fake.revisionCount(old)).toBe(oldRevisions);

    const b = await device(PASSPHRASE);
    expect((await sync(b, fake)).gistId).toBe(fresh);
    const c = await device('the passphrase that will be forgotten');
    expect((await sync(c, fake)).gistId).toBe(old);
  });
});

describe('what sync says when it stops', () => {
  it('names a revoked token', async () => {
    const fake = github();
    const a = await device();
    await sync(a, fake);
    fake.revoke(TOKEN);
    const outcome = await syncAndRecord(a, options(fake));
    expect(outcome).toEqual({ ok: false, kind: 'token', message: SYNC_MESSAGES.token });
    expect(SYNC_MESSAGES.token).toContain('revoked');
  });

  it('names a missing network, and keeps when the last sync went through', async () => {
    const fake = github();
    const a = await device();
    await syncAndRecord(a, options(fake, { now: () => T0 }));
    expect((await loadSyncStatus(a)).lastAt).toBe(T0);
    const offline: typeof fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const outcome = await syncAndRecord(a, { fetch: offline, now: () => T0 + DAY });
    expect(outcome).toEqual({ ok: false, kind: 'network', message: SYNC_MESSAGES.network });
    expect(await loadSyncStatus(a)).toMatchObject({ lastAt: T0, error: { kind: 'network', at: T0 + DAY } });
    await syncAndRecord(a, options(fake, { now: () => T0 + 2 * DAY }));
    expect(await loadSyncStatus(a)).toEqual({ lastAt: T0 + 2 * DAY, pages: { before: 0, after: 0 }, visits: { before: 0, after: 0 } });
  });

  it('asks for a token and a passphrase before anything is sent', async () => {
    const fake = github();
    const a = await device();
    await forgetSync(a);
    expect(await syncAndRecord(a, options(fake))).toEqual({ ok: false, kind: 'setup', message: SYNC_MESSAGES.setup });
    expect(fake.requests).toEqual([]);
  });

  it('refuses an archive written by a newer version, and changes nothing', async () => {
    const fake = github();
    const a = await device();
    await sync(a, fake);
    const gist = onlyGist(fake);
    fake.tamper(gist, (files) => {
      const manifest = readManifest(files.get(MANIFEST_FILE) ?? '');
      files.set(MANIFEST_FILE, JSON.stringify({ ...manifest, version: SYNC_VERSION + 1 }));
    });
    const writesBefore = writes(fake).length;
    await failure(sync(a, fake), 'newer');
    expect(writes(fake)).toHaveLength(writesBefore);
  });

  it('never logs the token or the passphrase', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = github();
    const a = await device();
    await sync(a, fake);
    fake.revoke(TOKEN);
    await syncAndRecord(a, options(fake));
    await saveSyncSecrets(a, 'ghp_another', 'wrong');
    const b = await device('wrong');
    fake.addAccount(LOGIN, 'ghp_another');
    await syncAndRecord(b, options(fake));
    await syncAndRecord(a, { fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
    expect(logged.mock.calls.length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(logged.mock.calls);
    for (const secret of [TOKEN, PASSPHRASE, 'ghp_another']) expect(text).not.toContain(secret);
  });

  it('keeps the secrets in a record of their own, which the configuration parser reads back', async () => {
    const a = await device();
    const config: SyncConfig | null = await loadSyncConfig(a);
    expect(config).toEqual({ token: TOKEN, passphrase: PASSPHRASE, daily: false });
  });
});
