// What the dashboard reads and changes in the enrichment queue (src/background/queue.ts): how many
// pages wait, which lookups failed, and the owner's Retry. The queue itself runs only in the
// service worker; a page wakes it with WAKE_QUEUE after a change it should see.

import { parseSettings, SETTINGS_META } from '../core/settings';
import type { Job, JobStep } from '../core/types';
import { read, write, type ArchiveDb } from './index';

/** The message that asks the service worker to look at the queue now. */
export const WAKE_QUEUE = 'wikitrace:enrich';

export function isWakeMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && (message as { type?: unknown }).type === WAKE_QUEUE;
}

/** The jobs in one state, by due time. */
function inState(state: Job['state']): IDBKeyRange {
  return IDBKeyRange.bound([state, -Infinity], [state, Infinity]);
}

export interface FailedLookup {
  key: string;
  step: JobStep;
  /** The page's title as recorded, untrusted text. */
  title: string;
  error: string;
}

export interface QueueStatus {
  lookups: boolean;
  /** Pages with at least one lookup still to do. */
  waiting: number;
  /** Lookups finished, so the line can say whether anything was looked up at all. */
  done: number;
  /** How many lookups failed for good. */
  failedCount: number;
  /** The first of them, for the owner to see. */
  failed: FailedLookup[];
}

/** How many failed lookups the dashboard lists by name. */
export const FAILED_SHOWN = 20;

/** The stores `queueStatus` reads: a change to one of them changes the status. */
export const STATUS_STORES = ['jobs', 'meta'] as const;

export function queueStatus(db: ArchiveDb): Promise<QueueStatus> {
  return read(db, ['jobs', 'pages', 'meta'], async (tx) => {
    const byDue = tx.objectStore('jobs').index('state-notBefore');
    const [settings, waitingKeys, done, failedCount, failedJobs] = await Promise.all([
      tx.objectStore('meta').get(SETTINGS_META),
      byDue.getAllKeys(inState('waiting')),
      byDue.count(inState('done')),
      byDue.count(inState('failed')),
      byDue.getAll(inState('failed'), FAILED_SHOWN),
    ]);
    const pages = await Promise.all(failedJobs.map((job) => tx.objectStore('pages').get(job.key)));
    return {
      lookups: parseSettings(settings?.value).lookups,
      waiting: new Set(waitingKeys.map(([key]) => key)).size,
      done,
      failedCount,
      // A page merged or removed since keeps its job until the next plan: its key names it.
      failed: failedJobs.map((job, i) => ({ key: job.key, step: job.step, title: pages[i]?.title ?? job.key, error: job.error ?? 'Unknown error' })),
    };
  });
}

/** Queues every failed lookup again with all its attempts; resolves with how many. */
export function retryFailed(db: ArchiveDb): Promise<number> {
  return write(db, ['jobs'], async (tx) => {
    let count = 0;
    let cursor = await tx.objectStore('jobs').index('state-notBefore').openCursor(inState('failed'));
    while (cursor) {
      const job: Job = { ...cursor.value, state: 'waiting', attempts: 0, notBefore: 0 };
      delete job.error;
      await cursor.update(job);
      count++;
      cursor = await cursor.continue();
    }
    return count;
  });
}
