// The Import page's steps for Chrome's history (BRIEF.md section 7.2): scan, preview, the owner's
// choice of sites, the import with its progress and Cancel, and the final report. The state lives
// outside the view, so an import goes on, and is shown again, when the owner opens another tab and
// comes back. Closing the dashboard stops it after the batch being written, which leaves a valid
// archive (src/import/history.ts).

import { signal, type ReadonlySignal } from '@preact/signals';
import type { ArchiveDb } from '../../db/index';
import { run, scan, type HistoryApi, type HistoryScan, type ImportProgress, type ImportReport } from '../../import/history';

export type ImportState =
  | { step: 'idle' }
  | { step: 'scanning' }
  | { step: 'preview'; scan: HistoryScan; chosen: readonly string[] }
  | { step: 'importing'; scan: HistoryScan; chosen: readonly string[]; progress: ImportProgress; cancelling: boolean }
  | { step: 'done'; report: ImportReport; chosen: readonly string[] }
  | { step: 'failed'; message: string };

export interface ImportFlow {
  readonly state: ReadonlySignal<ImportState>;
  /** Reads the history and shows the preview. Writes nothing. */
  startScan(): Promise<void>;
  /** Chooses a site of the preview, or leaves it out. */
  choose(site: string, chosen: boolean): void;
  /** Imports the chosen sites. */
  startImport(): Promise<void>;
  /** Stops the scan, or the import after the batch being written. */
  cancel(): void;
  /** Back to the start, after a report or a failure. */
  reset(): void;
}

export interface FlowOptions {
  history: () => HistoryApi;
  archive: () => Promise<ArchiveDb>;
  /** Visits per transaction; the import's own default when absent. */
  batchSize?: number;
}

/** The sites chosen at first: those with something to add. */
export function initialChoice(scanned: HistoryScan): string[] {
  return scanned.sites.filter((site) => site.added > 0).map((site) => site.site);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createImportFlow(options: FlowOptions): ImportFlow {
  const state = signal<ImportState>({ step: 'idle' });
  let controller: AbortController | undefined;

  const startScan = async (): Promise<void> => {
    if (state.value.step === 'scanning' || state.value.step === 'importing') return;
    const own = new AbortController();
    controller = own;
    state.value = { step: 'scanning' };
    try {
      const scanned = await scan(options.history(), await options.archive(), { signal: own.signal });
      if (controller !== own) return;
      state.value = { step: 'preview', scan: scanned, chosen: initialChoice(scanned) };
    } catch (error) {
      if (controller !== own) return;
      state.value = own.signal.aborted ? { step: 'idle' } : { step: 'failed', message: messageOf(error) };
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
    if (current.step !== 'preview' || current.chosen.length === 0) return;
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
      const report = await run(await options.archive(), scanned, runOptions);
      state.value = { step: 'done', report, chosen };
    } catch (error) {
      state.value = { step: 'failed', message: messageOf(error) };
    } finally {
      if (controller === own) controller = undefined;
    }
  };

  const cancel = (): void => {
    const current = state.value;
    if (current.step === 'scanning') {
      controller?.abort();
      controller = undefined;
      state.value = { step: 'idle' };
    } else if (current.step === 'importing' && !current.cancelling) {
      controller?.abort();
      state.value = { ...current, cancelling: true };
    }
  };

  const reset = (): void => {
    if (state.value.step === 'done' || state.value.step === 'failed') state.value = { step: 'idle' };
  };

  return { state, startScan, choose, startImport, cancel, reset };
}
