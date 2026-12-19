// Google Takeout's Chrome history (BRIEF.md section 7.3): everything older than the 90 days
// Chrome keeps. The file is read in the Takeout worker (`takeout-worker.ts`, reader in
// `takeout-reader.ts`); this side turns its entries into the same scan as Chrome's history, so
// the Import page shows the same preview and `run` (`history.ts`) imports it the same way.
//
// Takeout has no referrer for a visit, so no visit has an origin, and the rules of `history.ts`
// that rely on referrers become:
// - reload and subframe entries are skipped, and so is a step back or forward when the transition
//   says so (`FORWARD_BACK`, if an export carries qualifiers);
// - an address with a section, less than 30 minutes after a visit of its page, is a section jump
//   and is skipped: live tracking does not record those, and Takeout cannot tell them from a link
//   to a section of a page read earlier, which the window lets through when it is not that recent.

import { howOfTransition } from '../core/navigation';
import type { CustomSite } from '../core/sites';
import type { VisitInput } from '../core/visits';
import type { ArchiveDb } from '../db/index';
import { summarise, type HistoryScan, type ScannedVisit } from './history';
import { TakeoutError, type TakeoutFile, type TakeoutRead, type TakeoutVisit } from './takeout-reader';
import type { FromWorker, ToWorker } from './takeout-worker';

export { TakeoutError, type TakeoutFile, type TakeoutRead } from './takeout-reader';

/** A section address this soon (ms) after a visit of its page is a jump inside it. */
export const SECTION_WINDOW = 30 * 60 * 1000;
const SKIPPED = new Set(['reload', 'auto_subframe', 'manual_subframe']);
const WORKER = 'takeout-worker.js';

/** A Takeout file's scan: what `run` imports, and what the reader made of the file. */
export interface TakeoutScan extends HistoryScan {
  file: TakeoutRead;
  /** Entries with an address and a time on no tracked site. */
  other: number;
  /** Entries of the tracked sites that are no visit: reloads, subframes, steps back, section jumps. */
  repeats: number;
}

/** Reads a file and gives its entries on the tracked sites. */
export type TakeoutReading = (
  file: Blob,
  custom: readonly CustomSite[],
  options: { signal?: AbortSignal; onProgress?: (bytes: number) => void },
) => Promise<TakeoutFile>;

export interface TakeoutScanOptions {
  custom?: readonly CustomSite[];
  /** Stops the reading, which then rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Called while reading with the bytes read so far and the file's size. */
  onProgress?: (bytes: number, total: number) => void;
  /** How the file is read; the Takeout worker when absent. */
  read?: TakeoutReading;
}

/**
 * Reads a Takeout file in the worker and says for each site what importing it would add, find
 * already there, or skip because its page was removed. Writes nothing. Rejects with a
 * `TakeoutError` for a file that is not Takeout's history.
 */
export async function scanTakeout(file: Blob, db: ArchiveDb, options: TakeoutScanOptions = {}): Promise<TakeoutScan> {
  const custom = options.custom ?? [];
  const { signal, onProgress } = options;
  const reading: Parameters<TakeoutReading>[2] = {};
  if (signal !== undefined) reading.signal = signal;
  if (onProgress !== undefined) reading.onProgress = (bytes) => { onProgress(bytes, file.size); };
  const read = await (options.read ?? readInWorker)(file, custom, reading);
  signal?.throwIfAborted();
  return takeoutScan(db, read, custom);
}

/** The scan of a file already read: the visits to import, oldest first, and the preview. */
export async function takeoutScan(db: ArchiveDb, read: TakeoutFile, custom: readonly CustomSite[] = []): Promise<TakeoutScan> {
  const visits = toImport(read.visits);
  return {
    sites: await summarise(db, visits, custom),
    visits,
    custom,
    file: read.read,
    other: read.other,
    repeats: read.visits.length - visits.length,
  };
}

/** The core type of a transition (`LINK`, `link`, `LINK|FORWARD_BACK`…) and whether it is a step back. */
function transitionOf(raw: string | undefined): { core: string; back: boolean } {
  const parts = (raw ?? '').toLowerCase().split(/[\s|,]+/).filter((part) => part !== '');
  return { core: parts[0] ?? '', back: parts.includes('forward_back') };
}

/** The visits to import, oldest first, by the rules at the top of this file. */
function toImport(read: readonly TakeoutVisit[]): ScannedVisit[] {
  const ordered = [...read].sort((a, b) => a.time - b.time || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  const latest = new Map<string, number>();
  const kept: ScannedVisit[] = [];
  for (const visit of ordered) {
    const previous = latest.get(visit.key);
    latest.set(visit.key, visit.time);
    const { core, back } = transitionOf(visit.transition);
    if (SKIPPED.has(core) || back) continue;
    if (visit.url.includes('#') && previous !== undefined && visit.time - previous < SECTION_WINDOW) continue;
    const input: VisitInput = { url: visit.url, time: visit.time, how: howOfTransition(core), source: 'takeout' };
    if (visit.title !== undefined) input.title = visit.title;
    kept.push({ input, key: visit.key, site: visit.site });
  }
  return kept;
}

/** Reads the file in the Takeout worker, which cancelling terminates. */
const readInWorker: TakeoutReading = (file, custom, options) =>
  new Promise((resolve, reject) => {
    const { signal, onProgress } = options;
    if (signal?.aborted === true) {
      reject(signal.reason as Error);
      return;
    }
    const worker = new Worker(WORKER);
    const finish = (): void => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    };
    const abort = (): void => {
      finish();
      reject(signal?.reason as Error);
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.addEventListener('message', (event: MessageEvent<FromWorker>) => {
      const message = event.data;
      if (message.type === 'progress') {
        onProgress?.(message.bytes);
        return;
      }
      finish();
      if (message.type === 'done') resolve(message.file);
      else if (message.type === 'refused') reject(new TakeoutError(message.message));
      else reject(new Error(message.message));
    });
    worker.addEventListener('error', (event) => {
      finish();
      reject(new Error(event.message === '' ? 'The Takeout reader stopped.' : event.message));
    });
    const data: ToWorker = { file, custom: [...custom] };
    worker.postMessage(data);
  });
