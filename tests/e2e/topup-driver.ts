// Bundled by topup.spec.ts and run in the dashboard page: fires the top-up's own alarm, reads its
// state, and holds the `meta` store so that a top-up in the service worker waits there, in the
// middle, until the test has stopped the worker. Not part of the extension's build, which carries
// no test hook.

import './import-driver';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { loadTopUp, type TopUpState } from '../../src/import/topup';

export interface TopUpDriver {
  /** Fires the daily alarm now, as the browser does once a day; it stays daily after. */
  trigger(): Promise<void>;
  state(): Promise<TopUpState>;
  /** How many visits the archive holds. */
  visitCount(): Promise<number>;
  /**
   * Waits until the archive holds more than `count` visits, then holds a read-write transaction
   * on `meta` until `release`: the top-up writes its next slice, then waits to move its cursor.
   * Resolves with the number of visits when the hold began.
   */
  holdAfter(count: number): Promise<number>;
  release(): Promise<void>;
}

async function withArchive<T>(fn: (db: ArchiveDb) => Promise<T>): Promise<T> {
  const db = await openArchive();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
}

async function trigger(): Promise<void> {
  await chrome.alarms.create('top-up', { when: Date.now(), periodInMinutes: 24 * 60 });
}

function state(): Promise<TopUpState> {
  return withArchive(loadTopUp);
}

function visitCount(): Promise<number> {
  return withArchive((db) => read(db, ['visits'], (tx) => tx.objectStore('visits').count()));
}

let hold: { release: () => void; done: Promise<void> } | undefined;

async function holdAfter(count: number): Promise<number> {
  const db = await openArchive();
  // No fixed wait: each count is a request, and the slices of the top-up take far longer.
  let seen = await read(db, ['visits'], (tx) => tx.objectStore('visits').count());
  while (seen <= count) seen = await read(db, ['visits'], (tx) => tx.objectStore('visits').count());
  const tx = db.transaction('meta', 'readwrite');
  const store = tx.objectStore('meta');
  // Once a request of it has succeeded, the transaction has started and holds the store.
  await store.get('topUp');
  const flag = { released: false };
  const done = (async () => {
    // A transaction stays alive while it has requests in flight.
    while (!flag.released) await store.get('topUp');
    await tx.done;
    db.close();
  })();
  hold = {
    release: () => {
      flag.released = true;
    },
    done,
  };
  return seen;
}

async function release(): Promise<void> {
  if (hold === undefined) return;
  hold.release();
  await hold.done;
  hold = undefined;
}

(globalThis as unknown as { topUpDriver: TopUpDriver }).topUpDriver = { trigger, state, visitCount, holdAfter, release };
