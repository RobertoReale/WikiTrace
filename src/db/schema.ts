// The IndexedDB schema of the archive (BRIEF.md section 5): store and index names, their types
// for `idb`, and the numbered migrations that build them.

import type { DBSchema, IDBPDatabase, IDBPTransaction } from 'idb';
import type {
  Alias,
  Facts,
  Job,
  JobState,
  JobStep,
  NamedValue,
  Override,
  Page,
  ReadingEntry,
  Removed,
  SiteId,
  Visit,
} from '../core/types';

export const DB_NAME = 'wikitrace';

export interface WikiTraceSchema extends DBSchema {
  pages: {
    key: string;
    value: Page;
    indexes: {
      /** A site's pages in the order they were last read. */
      'site-lastVisit': [SiteId, number];
      /** Every page in the order it was last read. */
      lastVisit: number;
    };
  };
  visits: {
    key: number;
    value: Visit;
    indexes: {
      /** Unique: one page is not visited twice in the same millisecond. Also a page's visits in order. */
      'page-time': [string, number];
      time: number;
    };
  };
  aliases: { key: string; value: Alias };
  facts: { key: string; value: Facts };
  jobs: {
    key: [string, JobStep];
    value: Job;
    indexes: {
      /** Jobs in one state, the ones due first: when the queue has work next. */
      'state-notBefore': [JobState, number];
      /** One lane of the queue: a host's jobs in one state, by the page's last visit. */
      'state-host-lastVisit': [JobState, string, number];
    };
  };
  overrides: { key: string; value: Override };
  removed: { key: string; value: Removed };
  reading: { key: string; value: ReadingEntry };
  derived: { key: string; value: NamedValue };
  meta: { key: string; value: NamedValue };
}

export type StoreName = 'pages' | 'visits' | 'aliases' | 'facts' | 'jobs' | 'overrides' | 'removed' | 'reading' | 'derived' | 'meta';

export const STORE_NAMES: readonly StoreName[] = [
  'pages',
  'visits',
  'aliases',
  'facts',
  'jobs',
  'overrides',
  'removed',
  'reading',
  'derived',
  'meta',
];

/** The `meta` record that repeats the schema version, for exports and backups. */
export const SCHEMA_VERSION_META = 'schemaVersion';

/**
 * One step of the schema. Migration `n` (counting from 1) takes the database from version `n - 1`
 * to version `n`, so the database's version is always the number of migrations applied.
 *
 * It sees the database untyped, because it describes the schema as it was at its own version,
 * not as `WikiTraceSchema` says today. It may be async, but may await only requests of `tx`:
 * anything else lets the upgrade transaction commit half done.
 */
export type Migration = (
  db: IDBPDatabase,
  tx: IDBPTransaction<unknown, string[], 'versionchange'>,
) => void | Promise<void>;

/** Version 1: every store of BRIEF.md section 5. */
const createStores: Migration = (db) => {
  const pages = db.createObjectStore('pages', { keyPath: 'key' });
  pages.createIndex('site-lastVisit', ['site', 'lastVisit']);
  pages.createIndex('lastVisit', 'lastVisit');

  const visits = db.createObjectStore('visits', { keyPath: 'id', autoIncrement: true });
  visits.createIndex('page-time', ['page', 'time'], { unique: true });
  visits.createIndex('time', 'time');

  db.createObjectStore('aliases', { keyPath: 'alias' });
  db.createObjectStore('facts', { keyPath: 'key' });

  const jobs = db.createObjectStore('jobs', { keyPath: ['key', 'step'] });
  jobs.createIndex('state-notBefore', ['state', 'notBefore']);

  db.createObjectStore('overrides', { keyPath: 'key' });
  db.createObjectStore('removed', { keyPath: 'key' });
  db.createObjectStore('reading', { keyPath: 'key' });
  db.createObjectStore('derived', { keyPath: 'name' });
  db.createObjectStore('meta', { keyPath: 'name' });
};

/**
 * Version 2: the queue's lanes (PLAN.md task 3.1). No version wrote a job before, and a job
 * without the indexed fields is rewritten by the queue's next plan, so no record is touched.
 */
const addQueueLanes: Migration = (_db, tx) => {
  tx.objectStore('jobs').createIndex('state-host-lastVisit', ['state', 'host', 'lastVisit']);
};

/** In order; append, never edit or reorder one that has shipped. */
export const MIGRATIONS: readonly Migration[] = [createStores, addQueueLanes];

export const DB_VERSION = MIGRATIONS.length;
