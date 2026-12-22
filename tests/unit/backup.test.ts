// Backups (PLAN.md task 6.5): the file's format and how a damaged, foreign or newer file is read
// (src/core/backup.ts), the reminder, and on fake-indexeddb the round trip of an export, "Delete
// everything" and an import (src/db/backup.ts, `mergeArchive` and `deleteEverything` in
// src/db/record.ts).

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { hostMeta, PLAN_META } from '../../src/background/queue';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BackupError,
  backupFileName,
  readBackup,
  reminderDue,
  REMIND_AFTER,
  SNOOZE,
} from '../../src/core/backup';
import { SETTINGS_META } from '../../src/core/settings';
import { BACKUP_META, exportBackup, importBackup, loadReminder, noteBackup, snoozeReminder } from '../../src/db/backup';
import { openArchive, read, STORE_NAMES, write, type ArchiveDb } from '../../src/db/index';
import { addToReading, markRead } from '../../src/db/reading';
import { deleteEverything, keptByDeletion, mergeArchive, mergePages, recordVisits, removePage, type VisitInput } from '../../src/db/record';
import { SCHEMA_VERSION_META } from '../../src/db/schema';
import { saveSettings } from '../../src/db/settings';
import { addCustomSite } from '../../src/db/sites';
import { conceptMeta } from '../../src/enrich/concepts';
import { V1_MIGRATION_META } from '../../src/import/v1';
import { setSubjectTopic } from '../../src/ui/graph/subject';
import { setClusterName } from '../../src/ui/map/names';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const SECRETS = ['ghp_tokenThatMustNeverLeave0123456789', 'a passphrase that must never leave'];

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `backup-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function visit(url: string, time: number, fields: Partial<VisitInput> = {}): VisitInput {
  return { url, time, how: 'link', source: 'live', ...fields };
}

/** An archive with something in every store a backup carries, and secrets where sync may keep them. */
async function filled(): Promise<ArchiveDb> {
  const db = await fresh();
  await addCustomSite(db, 'ricettario.example');
  const custom = [{ host: 'ricettario.example' }];
  await recordVisits(
    db,
    [
      visit('https://it.wikipedia.org/wiki/Entropia', T0, { title: 'Entropia' }),
      visit('https://it.wikipedia.org/wiki/Entropia', T0 + 1500, { source: 'history' }),
      visit('https://it.wikipedia.org/wiki/Calore', T0 + 60_000, { fromUrl: 'https://it.wikipedia.org/wiki/Entropia' }),
      visit('https://it.wikipedia.org/wiki/Teoria_del_calore', T0 + 120_000),
      visit('https://en.wikipedia.org/wiki/Entropy', T0 + DAY),
      visit('https://www.treccani.it/enciclopedia/entropia/', T0 + 2 * DAY, { title: 'entropia' }),
      visit('https://www.ilpost.it/2026/03/09/la-manovra/', T0 + 3 * DAY, { source: 'takeout' }),
      visit('https://www.ricettario.example/pane/', T0 + 4 * DAY, { title: 'Il pane' }),
      visit('https://it.wikipedia.org/wiki/Termodinamica', T0 + 5 * DAY),
    ],
    { custom },
  );
  await mergePages(db, 'wiki:it:Teoria del calore', 'wiki:it:Calore', { custom });
  await removePage(db, 'wiki:it:Termodinamica', T0 + 6 * DAY);
  await setSubjectTopic(db, ['wiki:it:Entropia', 'wiki:en:Entropy'], 'science', T0 + 7 * DAY);
  await setSubjectTopic(db, ['wiki:it:Calore'], undefined, T0 + 7 * DAY);
  await setClusterName(db, 'cluster:wiki:it:Entropia', 'Fisica', T0 + 7 * DAY);
  await addToReading(db, { key: 'wiki:it:Calore', url: 'https://it.wikipedia.org/wiki/Calore', title: 'Calore', category: 'Fisica' }, { now: T0 + 8 * DAY });
  await addToReading(db, { url: 'https://example.net/un-articolo', title: 'Un articolo', category: '' }, { now: T0 + 8 * DAY });
  await markRead(db, 'https://example.net/un-articolo', T0 + 9 * DAY);
  await saveSettings(db, { lookups: false, pausedSites: ['ilpost'] });
  // Where task 6.6 may keep sync's secrets: in the settings record, or a record of its own.
  await write(db, ['meta'], async (tx) => {
    const meta = tx.objectStore('meta');
    const settings = (await meta.get(SETTINGS_META))?.value as Record<string, unknown>;
    await meta.put({ name: SETTINGS_META, value: { ...settings, token: SECRETS[0], passphrase: SECRETS[1] } });
    await meta.put({ name: 'sync', value: { token: SECRETS[0], passphrase: SECRETS[1] } });
  });
  return db;
}

async function metaNames(db: ArchiveDb): Promise<string[]> {
  return (await read(db, ['meta'], (tx) => tx.objectStore('meta').getAllKeys())).sort();
}

async function counts(db: ArchiveDb): Promise<Record<string, number>> {
  return read(db, STORE_NAMES, async (tx) => {
    const entries = await Promise.all(STORE_NAMES.map(async (name) => [name, await tx.objectStore(name).count()] as const));
    return Object.fromEntries(entries);
  });
}

describe('the backup file', () => {
  it('names the day it was made', () => {
    expect(backupFileName(new Date(2026, 11, 2, 23, 30).getTime())).toBe('wikitrace-backup-2026-12-02.json');
  });

  it('is refused clearly when it comes from a newer version, and nothing is read from it', () => {
    const text = JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION + 1, exportedAt: T0, app: '3.0.0', records: { pages: [] }, settings: {} });
    expect(() => readBackup(text)).toThrow(BackupError);
    expect(() => readBackup(text)).toThrow(
      `This backup was made by a newer version of WikiTrace (backup format ${String(BACKUP_VERSION + 1)}; this version reads format ${String(BACKUP_VERSION)}). Update WikiTrace, then import it again. Nothing was changed.`,
    );
  });

  it('is refused when it is not a backup, saying where version 1\'s export goes', () => {
    expect(() => readBackup('not json')).toThrow('not a WikiTrace backup');
    expect(() => readBackup('{"format":"something-else","version":1,"records":{}}')).toThrow('not a WikiTrace backup');
    expect(() => readBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 0, records: {} }))).toThrow('not a WikiTrace backup');
    expect(() => readBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1 }))).toThrow('It has no records');
    expect(() => readBackup('[{"url":"https://it.wikipedia.org/wiki/Entropia"}]')).toThrow('Data from WikiTrace 1');
    expect(() => readBackup('{"pages":[],"readingList":[]}')).toThrow('Data from WikiTrace 1');
  });

  it('leaves out and counts the records that are not what their store holds, an address that is no web page included', () => {
    const page = { key: 'wiki:it:Entropia', site: 'wikipedia', kind: 'article', url: 'https://it.wikipedia.org/wiki/Entropia', title: 'Entropia', lang: 'it', firstVisit: T0, lastVisit: T0, visitCount: 1 };
    const text = JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: T0,
      app: '2.0.0',
      records: {
        pages: [page, { ...page, key: 'wiki:it:Male', url: 'javascript:alert(1)' }, { ...page, site: 'altro' }],
        visits: [{ page: 'wiki:it:Entropia', time: T0, how: 'link', source: 'live' }, { page: 'wiki:it:Entropia', time: T0, how: 'flying', source: 'live' }],
        overrides: [{ key: 'wiki:it:Entropia', topic: 'science', at: T0 }, { key: 'wiki:it:Entropia', topic: 'astrology' }],
        reading: 'not a list',
        sites: [{ host: 'ricettario.example' }, { host: 'https://www.ricettario.example/' }],
      },
      settings: { lookups: false, theme: 'dark', token: SECRETS[0] },
    });
    const { backup, damaged } = readBackup(text);
    expect(damaged).toBe(6);
    expect(backup.records.pages).toEqual([page]);
    expect(backup.records.visits).toHaveLength(1);
    expect(backup.records.overrides).toEqual([{ key: 'wiki:it:Entropia', topic: 'science', at: T0 }]);
    expect(backup.records.reading).toEqual([]);
    expect(backup.records.sites).toEqual([{ host: 'ricettario.example' }]);
    expect(backup.settings).toEqual({ paused: false, pausedSites: [], topUp: true, lookups: false, theme: 'dark' });
  });
});

describe('the reminder to back up', () => {
  const now = T0 + 100 * DAY;

  it('is due once the last backup, or without one the oldest visit, is more than 30 days old', () => {
    expect(reminderDue({}, undefined, now)).toBe(false);
    expect(reminderDue({}, now - 10 * DAY, now)).toBe(false);
    expect(reminderDue({}, now - REMIND_AFTER - 1, now)).toBe(true);
    expect(reminderDue({ lastAt: now - 10 * DAY }, now - 90 * DAY, now)).toBe(false);
    expect(reminderDue({ lastAt: now - REMIND_AFTER - 1 }, now - 90 * DAY, now)).toBe(true);
  });

  it('waits a week after "Later", and ends with a backup', async () => {
    const db = await fresh();
    await recordVisits(db, [visit('https://it.wikipedia.org/wiki/Entropia', now - 60 * DAY)]);
    let facts = await loadReminder(db);
    expect(facts.oldestVisit).toBe(now - 60 * DAY);
    expect(reminderDue(facts.state, facts.oldestVisit, now)).toBe(true);
    await snoozeReminder(db, now);
    facts = await loadReminder(db);
    expect(reminderDue(facts.state, facts.oldestVisit, now + SNOOZE - 1)).toBe(false);
    expect(reminderDue(facts.state, facts.oldestVisit, now + SNOOZE)).toBe(true);
    await noteBackup(db, now);
    facts = await loadReminder(db);
    expect(facts.state).toEqual({ lastAt: now });
    expect(reminderDue(facts.state, facts.oldestVisit, now + REMIND_AFTER)).toBe(false);
  });
});

describe('export, delete everything, import', () => {
  it('gives back the archive that was exported, and the export holds no secret', async () => {
    const db = await filled();
    const first = await exportBackup(db, '2.0.0', 'dark', T0 + 10 * DAY);
    const text = JSON.stringify(first);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/token|passphrase/i);
    expect(first.records.pages.length).toBeGreaterThan(5);
    expect(first.records.removed).toHaveLength(1);
    expect(first.records.aliases).toEqual([{ alias: 'wiki:it:Teoria del calore', key: 'wiki:it:Calore' }]);
    expect(first.records.overrides).toContainEqual({ key: 'wiki:it:Calore', at: T0 + 7 * DAY });
    expect(first.settings).toEqual({ paused: false, pausedSites: ['ilpost'], topUp: true, lookups: false, theme: 'dark' });

    await deleteEverything(db);
    expect(await counts(db)).toEqual({ pages: 0, visits: 0, aliases: 0, facts: 0, jobs: 0, overrides: 0, removed: 0, reading: 0, derived: 0, meta: 1 });

    const report = await importBackup(db, readBackup(text));
    expect(report.pages).toEqual({ before: 0, after: first.records.pages.length });
    expect(report.visits).toEqual({ before: 0, after: first.records.visits.length });
    expect(report.settings).toEqual(first.settings);
    const second = await exportBackup(db, '2.0.0', 'dark', T0 + 10 * DAY);
    expect(second.records).toEqual(first.records);
    expect(second.settings).toEqual(first.settings);
    // A restore counts as the backup it came from.
    expect((await loadReminder(db)).state).toEqual({ lastAt: T0 + 10 * DAY });
  });

  it('changes nothing when the same file is imported again, and keeps the ids of the visits', async () => {
    const db = await filled();
    const text = JSON.stringify(await exportBackup(db, '2.0.0', 'system'));
    const visits = () => read(db, ['visits'], (tx) => tx.objectStore('visits').getAll());
    const before = await visits();
    const report = await importBackup(db, readBackup(text));
    expect(report.visits).toEqual({ before: before.length, after: before.length });
    expect(await visits()).toEqual(before);
    expect(JSON.stringify(await exportBackup(db, '2.0.0', 'system', 1))).toBe(JSON.stringify(await exportBackup(db, '2.0.0', 'system', 1)));
  });

  it('keeps the settings of an archive that has its own, and joins visits it saw live too', async () => {
    const db = await filled();
    const text = JSON.stringify(await exportBackup(db, '2.0.0', 'dark'));
    const other = await fresh();
    await saveSettings(other, { paused: true });
    // The same visit, seen 300 ms later on this device: one visit, not two.
    await recordVisits(other, [visit('https://it.wikipedia.org/wiki/Entropia', T0 + 300)]);
    const report = await importBackup(other, readBackup(text));
    expect(report.settings).toBeNull();
    expect((await read(other, ['meta'], (tx) => tx.objectStore('meta').get(SETTINGS_META)))?.value).toMatchObject({ paused: true, lookups: true });
    const entropia = await read(other, ['visits'], (tx) => tx.objectStore('visits').index('page-time').getAll(IDBKeyRange.bound(['wiki:it:Entropia', 0], ['wiki:it:Entropia', Infinity])));
    expect(entropia.map((v) => [v.time, v.until])).toEqual([[T0, T0 + 1500]]);
    // Not a restore: the archive had its own visits, which the file does not hold.
    expect((await loadReminder(other)).state).toEqual({});
  });

  it('a merge applies the newest choice of the owner from either side', async () => {
    const db = await filled();
    const text = JSON.stringify(await exportBackup(db, '2.0.0', 'system'));
    // After the backup: Entropia's topic taken away, Calore given one.
    await setSubjectTopic(db, ['wiki:it:Entropia'], undefined, T0 + 20 * DAY);
    await setSubjectTopic(db, ['wiki:it:Calore'], 'history', T0 + 20 * DAY);
    await mergeArchive(db, readBackup(text).backup.records);
    const overrides = await read(db, ['overrides'], (tx) => tx.objectStore('overrides').getAll());
    expect(overrides).toContainEqual({ key: 'wiki:it:Entropia', at: T0 + 20 * DAY });
    expect(overrides).toContainEqual({ key: 'wiki:it:Calore', topic: 'history', at: T0 + 20 * DAY });
  });
});

describe('deleteEverything', () => {
  it('keeps only the schema\'s version, version 1\'s migration mark and the hosts\' lanes', async () => {
    const db = await filled();
    await write(db, ['meta', 'facts', 'jobs', 'derived'], async (tx) => {
      const meta = tx.objectStore('meta');
      await meta.put({ name: V1_MIGRATION_META, value: { at: T0 } });
      await meta.put({ name: hostMeta('it.wikipedia.org'), value: { lastRequest: T0, pausedUntil: T0 + DAY, throttled: 1 } });
      await meta.put({ name: PLAN_META, value: { pages: 9, newest: T0, steps: 'x' } });
      await meta.put({ name: conceptMeta('entropia'), value: { qid: 'Q130868' } });
      await meta.put({ name: BACKUP_META, value: { lastAt: T0 } });
      await tx.objectStore('derived').put({ name: 'graph', value: {} });
    });
    await deleteEverything(db);
    expect(await metaNames(db)).toEqual([hostMeta('it.wikipedia.org'), SCHEMA_VERSION_META, V1_MIGRATION_META].sort());
    expect(keptByDeletion(PLAN_META)).toBe(false);
    const after = await counts(db);
    expect(Object.values(after).reduce((sum, n) => sum + n, 0)).toBe(3);
  });
});
