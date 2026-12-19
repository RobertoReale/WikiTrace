// Bundled by queue.spec.ts and run in a dashboard page: records the pages the queue looks up,
// reads the jobs, and holds the `jobs` store so that the queue in the service worker waits there,
// in the middle, until the test has stopped the worker. Not part of the extension's build, which
// carries no test hook.

import type { Job } from '../../src/core/types';
import { onArchiveChange } from '../../src/db/changes';
import { DB_NAME, openArchive, read, type ArchiveDb } from '../../src/db/index';
import { WAKE_QUEUE } from '../../src/db/jobs';
import { recordVisits } from '../../src/db/record';

export type JobView = Pick<Job, 'key' | 'step' | 'state' | 'attempts'> & { doneAt: number | null; error: string | null };

export interface QueueCounts {
  waiting: number;
  done: number;
  failed: number;
}

export interface QueueDriver {
  /** Records one visit to each address, a second apart from `start`; resolves with the pages. */
  record(urls: string[], start: number): Promise<number>;
  /** Asks the service worker to look at the queue, as the dashboard does. */
  wake(): Promise<void>;
  jobs(): Promise<JobView[]>;
  counts(): Promise<QueueCounts>;
  /**
   * Waits until more than `done` jobs are done, then holds a read-write transaction on `jobs`
   * until `release`: the queue finishes the requests in flight and waits to save them. Resolves
   * with the keys of the jobs done, read inside the hold: as nothing can be saved until the
   * release, they are the jobs done when the worker is stopped.
   */
  holdAfter(done: number): Promise<string[]>;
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

function inState(state: Job['state']): IDBKeyRange {
  return IDBKeyRange.bound([state, -Infinity], [state, Infinity]);
}

function countsOf(db: ArchiveDb): Promise<QueueCounts> {
  return read(db, ['jobs'], async (tx) => {
    const index = tx.objectStore('jobs').index('state-notBefore');
    const [waiting, done, failed] = await Promise.all([index.count(inState('waiting')), index.count(inState('done')), index.count(inState('failed'))]);
    return { waiting, done, failed };
  });
}

async function record(urls: string[], start: number): Promise<number> {
  return withArchive(async (db) => {
    await recordVisits(
      db,
      urls.map((url, i) => ({ url, time: start + i * 1000, how: 'link', source: 'live' })),
    );
    return read(db, ['pages'], (tx) => tx.objectStore('pages').count());
  });
}

async function wake(): Promise<void> {
  await chrome.runtime.sendMessage({ type: WAKE_QUEUE }).catch(() => undefined);
}

function jobs(): Promise<JobView[]> {
  return withArchive(async (db) =>
    (await read(db, ['jobs'], (tx) => tx.objectStore('jobs').getAll())).map((job) => ({
      key: job.key,
      step: job.step,
      state: job.state,
      attempts: job.attempts,
      doneAt: job.doneAt ?? null,
      error: job.error ?? null,
    })),
  );
}

function counts(): Promise<QueueCounts> {
  return withArchive(countsOf);
}

let hold: { release: () => void; done: Promise<void> } | undefined;

async function holdAfter(done: number): Promise<string[]> {
  const db = await openArchive();
  // No polling: the queue announces each save, and the next one is a second away at least.
  if ((await countsOf(db)).done <= done) {
    await new Promise<void>((resolve) => {
      let finished = false;
      const stop = onArchiveChange((change) => {
        if (finished || change.db !== DB_NAME || !change.stores.includes('jobs')) return;
        void countsOf(db).then((now) => {
          if (finished || now.done <= done) return;
          finished = true;
          stop();
          resolve();
        });
      });
    });
  }
  const tx = db.transaction('jobs', 'readwrite');
  const store = tx.objectStore('jobs');
  // Once a request of it has succeeded, the transaction has started and holds the store; read
  // inside it, the jobs done are those done when the worker is stopped.
  const doneAtHold = (await store.getAll()).filter((job) => job.state === 'done').map((job) => job.key);
  const flag = { released: false };
  const finished = (async () => {
    // A transaction stays alive while it has requests in flight.
    while (!flag.released) await store.count();
    await tx.done;
    db.close();
  })();
  hold = {
    release: () => {
      flag.released = true;
    },
    done: finished,
  };
  return doneAtHold;
}

async function release(): Promise<void> {
  if (hold === undefined) return;
  hold.release();
  await hold.done;
  hold = undefined;
}

(globalThis as unknown as { queueDriver: QueueDriver }).queueDriver = { record, wake, jobs, counts, holdAfter, release };
