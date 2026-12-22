// Bundled by backup.spec.ts and run in an extension page: fills the archive with something in every
// store a backup carries, through the extension's own code, plants secrets where sync (task 6.6)
// may keep them, and reads the archive back whole. Not part of the extension's build, which
// carries no test hook.

import { parseSettings, SETTINGS_META } from '../../src/core/settings';
import { openArchive, read, STORE_NAMES, write, type ArchiveDb } from '../../src/db/index';
import { addToReading, markRead } from '../../src/db/reading';
import { mergePages, recordVisits, removePage, type VisitInput } from '../../src/db/record';
import { saveSettings } from '../../src/db/settings';
import { addCustomSite, CUSTOM_SITES_META } from '../../src/db/sites';
import { setSubjectTopic } from '../../src/ui/graph/subject';
import { setClusterName } from '../../src/ui/map/names';

const DAY = 24 * 60 * 60 * 1000;

/** What the owner's archive holds, as compared before and after: every record a backup carries. */
export interface Snapshot {
  pages: unknown[];
  /** Without their ids, by page then time. */
  visits: unknown[];
  aliases: unknown[];
  overrides: unknown[];
  removed: unknown[];
  reading: unknown[];
  /** The settings this version knows, and the custom sites. */
  settings: unknown;
  sites: unknown;
  /** How many records each store holds. */
  counts: Record<string, number>;
  /** The names of the `meta` records. */
  meta: string[];
}

export interface BackupDriver {
  /** Fills the archive, its visits from `t0` on; online lookups off first. */
  fill(t0: number, secrets: readonly string[]): Promise<void>;
  snapshot(): Promise<Snapshot>;
}

async function withArchive<T>(run: (db: ArchiveDb) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await run(db);
  } finally {
    db.close();
  }
}

function visit(url: string, time: number, fields: Partial<VisitInput> = {}): VisitInput {
  return { url, time, how: 'link', source: 'live', ...fields };
}

const driver: BackupDriver = {
  fill: (t0, secrets) =>
    withArchive(async (db) => {
      // First: the queue must not look up these pages on the bench.
      await saveSettings(db, { lookups: false, pausedSites: ['ilpost'] });
      await addCustomSite(db, 'ricettario.example');
      const custom = [{ host: 'ricettario.example' }];
      await recordVisits(
        db,
        [
          visit('https://it.wikipedia.org/wiki/Entropia', t0, { title: 'Entropia' }),
          visit('https://it.wikipedia.org/wiki/Entropia', t0 + 1500, { source: 'history' }),
          visit('https://it.wikipedia.org/wiki/Calore', t0 + 60_000, { fromUrl: 'https://it.wikipedia.org/wiki/Entropia' }),
          visit('https://it.wikipedia.org/wiki/Teoria_del_calore', t0 + 120_000),
          visit('https://en.wikipedia.org/wiki/Entropy', t0 + DAY, { how: 'typed' }),
          visit('https://www.treccani.it/enciclopedia/entropia/', t0 + 2 * DAY, { title: 'entropia' }),
          visit('https://www.ilpost.it/2026/03/09/la-manovra/', t0 + 3 * DAY, { source: 'takeout' }),
          visit('https://www.ricettario.example/pane/', t0 + 4 * DAY, { title: 'Il pane' }),
          visit('https://it.wikipedia.org/wiki/Termodinamica', t0 + 5 * DAY),
        ],
        { custom },
      );
      await mergePages(db, 'wiki:it:Teoria del calore', 'wiki:it:Calore', { custom });
      await removePage(db, 'wiki:it:Termodinamica', t0 + 6 * DAY);
      await setSubjectTopic(db, ['wiki:it:Entropia', 'wiki:en:Entropy'], 'science', t0 + 7 * DAY);
      await setSubjectTopic(db, ['wiki:it:Calore'], undefined, t0 + 7 * DAY);
      await setClusterName(db, 'cluster:wiki:it:Entropia', 'Fisica', t0 + 7 * DAY);
      await addToReading(db, { key: 'wiki:it:Calore', url: 'https://it.wikipedia.org/wiki/Calore', title: 'Calore', category: 'Fisica' }, { now: t0 + 8 * DAY });
      await addToReading(db, { url: 'https://example.net/un-articolo', title: 'Un articolo', category: '' }, { now: t0 + 8 * DAY });
      await markRead(db, 'https://example.net/un-articolo', t0 + 9 * DAY);
      // Where task 6.6 may keep sync's token and passphrase: in the settings, or a record of its own.
      await write(db, ['meta'], async (tx) => {
        const meta = tx.objectStore('meta');
        const settings = (await meta.get(SETTINGS_META))?.value as Record<string, unknown>;
        await meta.put({ name: SETTINGS_META, value: { ...settings, token: secrets[0], passphrase: secrets[1] } });
        await meta.put({ name: 'sync', value: { token: secrets[0], passphrase: secrets[1] } });
      });
    }),
  snapshot: () =>
    withArchive((db) =>
      read(db, STORE_NAMES, async (tx) => {
        const [pages, visits, aliases, overrides, removed, reading, settings, sites, meta, ...counts] = await Promise.all([
          tx.objectStore('pages').getAll(),
          tx.objectStore('visits').index('page-time').getAll(),
          tx.objectStore('aliases').getAll(),
          tx.objectStore('overrides').getAll(),
          tx.objectStore('removed').getAll(),
          tx.objectStore('reading').getAll(),
          tx.objectStore('meta').get(SETTINGS_META),
          tx.objectStore('meta').get(CUSTOM_SITES_META),
          tx.objectStore('meta').getAllKeys(),
          ...STORE_NAMES.map((name) => tx.objectStore(name).count()),
        ]);
        for (const record of visits) delete record.id;
        return {
          pages,
          visits,
          aliases,
          overrides,
          removed,
          reading,
          settings: settings === undefined ? null : parseSettings(settings.value),
          sites: sites?.value ?? null,
          counts: Object.fromEntries(STORE_NAMES.map((name, i) => [name, counts[i] ?? 0])),
          meta: meta.sort(),
        };
      }),
    ),
};

(globalThis as unknown as { backupDriver: BackupDriver }).backupDriver = driver;
