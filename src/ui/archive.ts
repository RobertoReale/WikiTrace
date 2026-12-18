// The dashboard reads the archive directly, through one connection per page, and reads again
// when a writer anywhere in the extension announces a change to a store it reads
// (src/db/changes.ts): an open dashboard follows live visits and imports by itself.

import { useEffect, useState } from 'preact/hooks';
import { onArchiveChange } from '../db/changes';
import { DB_NAME, openArchive, type ArchiveDb, type StoreName } from '../db/index';
import { showToast } from './toasts';

let connection: Promise<ArchiveDb> | undefined;

/** The page's connection, opened on first use and again after it was closed. */
export function archive(): Promise<ArchiveDb> {
  if (!connection) {
    const opening = openArchive({
      onClose: (reason) => {
        connection = undefined;
        if (reason === 'versionchange') {
          showToast('WikiTrace was updated. Reload this page to go on.', {
            timeout: 0,
            action: { label: 'Reload', run: () => { location.reload(); } },
          });
        }
      },
      onBlocked: () => {
        showToast('Another WikiTrace tab is holding the archive. Close it to go on.', { kind: 'error' });
      },
    });
    connection = opening;
    // A failed open is tried again by the next reader, not cached.
    opening.catch(() => {
      if (connection === opening) connection = undefined;
    });
  }
  return connection;
}

export type Loaded<T> = { ready: false } | { ready: true; value: T };

/**
 * Runs `query` now and again after every announced change to one of `stores`, at most one run at
 * a time: changes that arrive during a run give one more run, not one each. A failed query is
 * thrown from the render, so the view's boundary shows it. `stores` and `query` are read once.
 */
export function useArchive<T>(stores: readonly StoreName[], query: (db: ArchiveDb) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ loaded: Loaded<T>; error?: Error }>({ loaded: { ready: false } });

  useEffect(() => {
    let alive = true;
    let running = false;
    // Runs asked for, and the one the last run started after.
    let asked = 0;
    let served = 0;
    const load = async (): Promise<void> => {
      asked += 1;
      if (running) return;
      running = true;
      try {
        while (served !== asked) {
          served = asked;
          const value = await query(await archive());
          if (!alive) return;
          setState({ loaded: { ready: true, value } });
        }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(`The archive could not be read: ${String(error)}`);
        if (alive) setState({ loaded: { ready: false }, error: failure });
      } finally {
        running = false;
      }
    };
    // Listening before the first read, so a change committed during it is not missed.
    const stop = onArchiveChange((change) => {
      if (change.db === DB_NAME && change.stores.some((store) => stores.includes(store))) void load();
    });
    void load();
    return () => {
      alive = false;
      stop();
    };
  }, []);

  if (state.error !== undefined) throw state.error;
  return state.loaded;
}
