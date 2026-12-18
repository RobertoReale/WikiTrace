// Opening the archive's database and running transactions on it, with the failures a caller must
// handle turned into typed errors (BRIEF.md section 5).

import { openDB } from 'idb';
import type { IDBPDatabase, IDBPTransaction, StoreNames } from 'idb';
import { announceChange } from './changes';
import { DB_NAME, MIGRATIONS, SCHEMA_VERSION_META } from './schema';
import type { Migration, WikiTraceSchema } from './schema';

export { DB_NAME, DB_VERSION, MIGRATIONS, STORE_NAMES } from './schema';
export type { Migration, StoreName, WikiTraceSchema } from './schema';

export type ArchiveDb = IDBPDatabase<WikiTraceSchema>;

/** Why an open connection was closed under its owner. */
export type CloseReason =
  /** Another tab or the service worker opens a newer version: this one must reload. */
  | 'versionchange'
  /** The browser closed it, for example because the site's data was cleared. */
  | 'terminated';

export interface OpenOptions {
  /** Tests use their own names; the extension always uses `wikitrace`. */
  name?: string;
  /** Tests append a migration of their own; the extension always uses `MIGRATIONS`. */
  migrations?: readonly Migration[];
  /**
   * The upgrade waits because an older connection did not close. Our own connections close at
   * once, so this means one that is stuck: the caller can ask the owner to close other tabs.
   */
  onBlocked?: (openVersion: number) => void;
  /** The connection was closed and every later call fails with `ArchiveClosedError`. */
  onClose?: (reason: CloseReason) => void;
}

/** The browser refused a write because the origin's storage quota is used up. */
export class QuotaError extends Error {
  override readonly name = 'QuotaError';
  constructor(options?: ErrorOptions) {
    super('The browser has no more storage for the archive', options);
  }
}

/** The connection was closed, by a newer version or by the browser. The page must reload. */
export class ArchiveClosedError extends Error {
  override readonly name = 'ArchiveClosedError';
  constructor(options?: ErrorOptions) {
    super('The archive was closed; reload the page', options);
  }
}

/** A migration failed; the upgrade was rolled back and the database is at its old version. */
export class MigrationError extends Error {
  override readonly name = 'MigrationError';
  constructor(
    readonly toVersion: number,
    options?: ErrorOptions,
  ) {
    super(`Migrating the archive to version ${String(toVersion)} failed`, options);
  }
}

function isNamed(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name;
}

/**
 * Turns a failure of a write into a typed error. Chrome reports a full quota either on the request
 * or only as the error of the aborted transaction, so both are looked at.
 */
export function toDbError(error: unknown, txError?: DOMException | null): unknown {
  if (isNamed(error, 'QuotaExceededError')) return new QuotaError({ cause: error });
  if (isNamed(txError, 'QuotaExceededError')) return new QuotaError({ cause: txError });
  return error;
}

/**
 * Opens the archive, migrating it to the last version. A connection closes itself as soon as a
 * newer version asks for the database, so an old tab never blocks an upgrade; it then calls
 * `onClose('versionchange')`, and its owner asks for a reload.
 */
export async function openArchive(options: OpenOptions = {}): Promise<ArchiveDb> {
  const migrations = options.migrations ?? MIGRATIONS;
  let failure: { toVersion: number; cause: unknown } | undefined;

  let db: ArchiveDb;
  try {
    db = await openDB<WikiTraceSchema>(options.name ?? DB_NAME, migrations.length, {
      upgrade(typedDb, oldVersion, newVersion, tx) {
        // Migrations see the database as it was at their own version, so untyped.
        const untypedDb = typedDb as unknown as IDBPDatabase;
        const untypedTx = tx as unknown as IDBPTransaction<unknown, string[], 'versionchange'>;
        const target = newVersion ?? migrations.length;
        // A failed migration aborts the upgrade, and openDB reports it; this rejection is the same news.
        tx.done.catch(() => undefined);
        // Chained on promises, not awaited: each migration may wait for its own requests, and
        // the upgrade transaction stays open as long as one is pending.
        let chain = Promise.resolve();
        for (let version = oldVersion + 1; version <= target; version++) {
          const migration = migrations[version - 1];
          if (!migration) break;
          chain = chain.then(async () => {
            try {
              await migration(untypedDb, untypedTx);
            } catch (cause) {
              failure ??= { toVersion: version, cause };
              throw cause;
            }
          });
        }
        chain
          .then(() => tx.objectStore('meta').put({ name: SCHEMA_VERSION_META, value: target }))
          .catch((cause: unknown) => {
            failure ??= { toVersion: target, cause };
            try {
              tx.abort();
            } catch {
              // Already aborted by the failed request.
            }
          });
      },
      blocked(_currentVersion, blockedVersion) {
        options.onBlocked?.(blockedVersion ?? migrations.length);
      },
      blocking() {
        db.close();
        options.onClose?.('versionchange');
      },
      terminated() {
        options.onClose?.('terminated');
      },
    });
  } catch (error) {
    if (failure) throw new MigrationError(failure.toVersion, { cause: failure.cause });
    throw error;
  }
  return db;
}

type Stores = StoreNames<WikiTraceSchema>;

async function run<Names extends ArrayLike<Stores>, Mode extends IDBTransactionMode, R>(
  db: ArchiveDb,
  stores: Names,
  mode: Mode,
  fn: (tx: IDBPTransaction<WikiTraceSchema, Names, Mode>) => Promise<R>,
): Promise<R> {
  let tx: IDBPTransaction<WikiTraceSchema, Names, Mode>;
  try {
    tx = db.transaction(stores, mode);
  } catch (error) {
    // A closed connection, or one closing because a newer version asked for it.
    if (isNamed(error, 'InvalidStateError')) throw new ArchiveClosedError({ cause: error });
    throw error;
  }
  const done = tx.done;
  // Observed below; without this an aborted transaction is also an unhandled rejection.
  done.catch(() => undefined);
  try {
    const result = await fn(tx);
    await done;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // It has already finished or aborted.
    }
    throw toDbError(error, tx.error);
  }
}

/**
 * Reads in one transaction. `fn` may await only requests of `tx`: awaiting anything else lets
 * the transaction finish under it.
 */
export function read<Names extends ArrayLike<Stores>, R>(
  db: ArchiveDb,
  stores: Names,
  fn: (tx: IDBPTransaction<WikiTraceSchema, Names>) => Promise<R>,
): Promise<R> {
  return run(db, stores, 'readonly', fn);
}

/**
 * Writes in one transaction, all or nothing: if `fn` throws, nothing it wrote is kept. A full
 * quota throws `QuotaError`; `fn` may await only requests of `tx`.
 */
export function write<Names extends ArrayLike<Stores>, R>(
  db: ArchiveDb,
  stores: Names,
  fn: (tx: IDBPTransaction<WikiTraceSchema, Names, 'readwrite'>) => Promise<R>,
): Promise<R> {
  return run(db, stores, 'readwrite', fn).then((result) => {
    // Only after the commit: a page told earlier could read the archive without the change.
    announceChange(db.name, Array.from(stores));
    return result;
  });
}
