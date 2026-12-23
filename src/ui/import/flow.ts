// The Import page's steps for Chrome's history, Google Takeout and version 1's export (BRIEF.md
// sections 7.2 to 7.4): scan (or read the file), preview, the owner's choice of sites, the import
// with its progress and Cancel, and the final report. Every source gives the same scan and goes
// through the same `run`; v1's then writes what is not a visit.
// The state lives
// outside the view, so an import goes on, and is shown again, when the owner opens another tab and
// comes back. Closing the dashboard stops it after the batch being written, which leaves a valid
// archive (src/import/history.ts).

import { signal, type ReadonlySignal } from '@preact/signals';
import type { ArchiveDb } from '../../db/index';
import { run, scan, type HistoryApi, type HistoryScan, type ImportProgress, type ImportReport } from '../../import/history';
import { scanTakeout, TakeoutError, type TakeoutReading, type TakeoutScan } from '../../import/takeout';
import { markHistoryImported } from '../../import/topup';
import { runV1, scanV1File, V1Error, type V1Report, type V1Scan } from '../../import/v1';

/** A scan of Chrome's history, of a Takeout file or of a v1 export (each says what it made of the file). */
export type ImportScan = HistoryScan | TakeoutScan | V1Scan;

/** Where an import's visits come from. */
export type ImportSource = 'history' | 'takeout' | 'v1';

export function isTakeout(scanned: ImportScan): scanned is TakeoutScan {
  return 'file' in scanned;
}

export function isV1(scanned: ImportScan): scanned is V1Scan {
  return 'v1' in scanned;
}

export function sourceOf(scanned: ImportScan): ImportSource {
  return isTakeout(scanned) ? 'takeout' : isV1(scanned) ? 'v1' : 'history';
}

/** Whether there is anything to import with these sites chosen: v1's reading list and sites need none. */
export function canImport(scanned: ImportScan, chosen: readonly string[]): boolean {
  if (chosen.length > 0) return true;
  return isV1(scanned) && scanned.sites.length === 0 && (scanned.v1.reading.length > 0 || scanned.v1.sites.length > 0);
}

export type ImportState =
  | { step: 'idle' }
  | { step: 'scanning' }
  | { step: 'reading'; name: string; bytes: number; total: number }
  | { step: 'preview'; scan: ImportScan; chosen: readonly string[] }
  | { step: 'importing'; scan: ImportScan; chosen: readonly string[]; progress: ImportProgress; cancelling: boolean }
  | { step: 'done'; report: ImportReport | V1Report; chosen: readonly string[]; source: ImportSource }
  | { step: 'refused'; name: string; message: string }
  /** The browser gives extensions no history to scan (`NO_HISTORY` says what to do instead). */
  | { step: 'unavailable' }
  | { step: 'failed'; message: string };

export interface ImportFlow {
  readonly state: ReadonlySignal<ImportState>;
  /** Reads the history and shows the preview. Writes nothing. */
  startScan(): Promise<void>;
  /** Reads a Takeout file, in a worker, and shows the preview. Writes nothing. */
  startTakeout(file: File): Promise<void>;
  /** Reads a file v1's Export button saved, and shows the preview. Writes nothing. */
  startV1(file: File): Promise<void>;
  /** Chooses a site of the preview, or leaves it out. */
  choose(site: string, chosen: boolean): void;
  /** Imports the chosen sites. */
  startImport(): Promise<void>;
  /** Stops the scan, or the import after the batch being written. */
  cancel(): void;
  /** Back to the start, from a preview (nothing is written), a report, a refusal or a failure. */
  reset(): void;
}

export interface FlowOptions {
  /** The browser's history; undefined in a browser that gives extensions none (Firefox for Android). */
  history: () => HistoryApi | undefined;
  archive: () => Promise<ArchiveDb>;
  /** Visits per transaction; the import's own default when absent. */
  batchSize?: number;
  /** How a Takeout file is read; the Takeout worker when absent. */
  readTakeout?: TakeoutReading;
}

/**
 * The sites chosen at first: those with something to add. All of v1's, whose overrides and counts
 * are written for the sites chosen even when their visits are already known.
 */
export function initialChoice(scanned: ImportScan): string[] {
  return scanned.sites.filter((site) => isV1(scanned) || site.added > 0).map((site) => site.site);
}

/** Why a scan of history cannot start in a browser that gives extensions none, and what to do. */
export const NO_HISTORY =
  'This browser does not let add-ons read its history (Firefox for Android does not), so there is nothing to scan. Import a Google Takeout file or a version 1 export instead, or import the history on a desktop browser and sync.';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createImportFlow(options: FlowOptions): ImportFlow {
  const state = signal<ImportState>({ step: 'idle' });
  let controller: AbortController | undefined;

  const startScan = async (): Promise<void> => {
    if (state.value.step === 'scanning' || state.value.step === 'reading' || state.value.step === 'importing') return;
    const history = options.history();
    if (history === undefined) {
      state.value = { step: 'unavailable' };
      return;
    }
    const own = new AbortController();
    controller = own;
    state.value = { step: 'scanning' };
    try {
      const scanned = await scan(history, await options.archive(), { signal: own.signal });
      if (controller !== own) return;
      state.value = { step: 'preview', scan: scanned, chosen: initialChoice(scanned) };
    } catch (error) {
      if (controller !== own) return;
      state.value = own.signal.aborted ? { step: 'idle' } : { step: 'failed', message: messageOf(error) };
    } finally {
      if (controller === own) controller = undefined;
    }
  };

  const startTakeout = async (file: File): Promise<void> => {
    if (state.value.step === 'scanning' || state.value.step === 'reading' || state.value.step === 'importing') return;
    const own = new AbortController();
    controller = own;
    state.value = { step: 'reading', name: file.name, bytes: 0, total: file.size };
    try {
      const scanOptions: Parameters<typeof scanTakeout>[2] = {
        signal: own.signal,
        onProgress: (bytes, total) => {
          if (controller === own && state.value.step === 'reading') state.value = { ...state.value, bytes, total };
        },
      };
      if (options.readTakeout !== undefined) scanOptions.read = options.readTakeout;
      const scanned = await scanTakeout(file, await options.archive(), scanOptions);
      if (controller !== own) return;
      state.value = { step: 'preview', scan: scanned, chosen: initialChoice(scanned) };
    } catch (error) {
      if (controller !== own) return;
      if (own.signal.aborted) state.value = { step: 'idle' };
      else if (error instanceof TakeoutError) state.value = { step: 'refused', name: file.name, message: error.message };
      else state.value = { step: 'failed', message: messageOf(error) };
    } finally {
      if (controller === own) controller = undefined;
    }
  };

  const startV1 = async (file: File): Promise<void> => {
    if (state.value.step === 'scanning' || state.value.step === 'reading' || state.value.step === 'importing') return;
    const own = new AbortController();
    controller = own;
    state.value = { step: 'reading', name: file.name, bytes: 0, total: file.size };
    try {
      const scanned = await scanV1File(file, await options.archive());
      if (controller !== own) return;
      state.value = { step: 'preview', scan: scanned, chosen: initialChoice(scanned) };
    } catch (error) {
      if (controller !== own) return;
      if (error instanceof V1Error) state.value = { step: 'refused', name: file.name, message: error.message };
      else state.value = { step: 'failed', message: messageOf(error) };
    } finally {
      if (controller === own) controller = undefined;
    }
  };

  const choose = (site: string, chosen: boolean): void => {
    const current = state.value;
    if (current.step !== 'preview') return;
    const others = current.chosen.filter((name) => name !== site);
    // Kept in the preview's order, whatever the order of the clicks.
    const next = new Set(chosen ? [...others, site] : others);
    state.value = { ...current, chosen: current.scan.sites.map((s) => s.site).filter((name) => next.has(name)) };
  };

  const startImport = async (): Promise<void> => {
    const current = state.value;
    if (current.step !== 'preview' || !canImport(current.scan, current.chosen)) return;
    const { scan: scanned, chosen } = current;
    const own = new AbortController();
    controller = own;
    const total = scanned.visits.filter((visit) => chosen.includes(visit.site)).length;
    state.value = {
      step: 'importing',
      scan: scanned,
      chosen,
      progress: { done: 0, total, counts: { added: 0, known: 0, skipped: 0, invalid: 0 } },
      cancelling: false,
    };
    try {
      const runOptions: Parameters<typeof run>[2] = {
        sites: chosen,
        signal: own.signal,
        onProgress: (progress) => {
          const now = state.value;
          if (now.step === 'importing') state.value = { ...now, progress };
        },
      };
      if (options.batchSize !== undefined) runOptions.batchSize = options.batchSize;
      const db = await options.archive();
      const report = isV1(scanned) ? await runV1(db, scanned, runOptions) : await run(db, scanned, runOptions);
      // A completed import of Chrome's history is where the automatic top-up starts (PLAN.md task 2.7).
      if (sourceOf(scanned) === 'history' && !report.cancelled && scanned.readAt !== undefined) {
        await markHistoryImported(db, scanned.readAt).catch((error: unknown) => {
          console.error('WikiTrace: starting the top-up failed', error);
        });
      }
      state.value = { step: 'done', report, chosen, source: sourceOf(scanned) };
    } catch (error) {
      state.value = { step: 'failed', message: messageOf(error) };
    } finally {
      if (controller === own) controller = undefined;
    }
  };

  const cancel = (): void => {
    const current = state.value;
    if (current.step === 'scanning' || current.step === 'reading') {
      controller?.abort();
      controller = undefined;
      state.value = { step: 'idle' };
    } else if (current.step === 'importing' && !current.cancelling) {
      controller?.abort();
      state.value = { ...current, cancelling: true };
    }
  };

  const reset = (): void => {
    const { step } = state.value;
    if (step === 'done' || step === 'failed' || step === 'refused' || step === 'unavailable' || step === 'preview') state.value = { step: 'idle' };
  };

  return { state, startScan, startTakeout, startV1, choose, startImport, cancel, reset };
}
