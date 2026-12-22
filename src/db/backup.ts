// Backups on the archive's side (BRIEF.md section 13, PLAN.md task 6.5): what an export reads,
// what an import writes, and when the last backup was made, for the reminder. The file's format is
// `src/core/backup.ts`; the merge, `src/core/merge.ts`, applied by `mergeArchive`.

import {
  backupSettings,
  makeBackup,
  parseBackupState,
  SNOOZE,
  type Backup,
  type BackupSettings,
  type BackupState,
  type BackupTheme,
  type ReadBackup,
} from '../core/backup';
import { parseSettings, SETTINGS_META } from '../core/settings';
import { read, write, type ArchiveDb } from './index';
import { loadRecords, mergeArchive, RECORDS_STORES, type MergeReport } from './record';

/** The `meta` record of the reminder (`BackupState`). */
export const BACKUP_META = 'backup';

/** The archive as a backup: its records and settings as one transaction sees them. */
export function exportBackup(db: ArchiveDb, app: string, theme: BackupTheme, now: number = Date.now()): Promise<Backup> {
  return read(db, RECORDS_STORES, async (tx) => {
    const [records, settings] = await Promise.all([loadRecords(tx), tx.objectStore('meta').get(SETTINGS_META)]);
    return makeBackup(records, backupSettings(parseSettings(settings?.value), theme), app, now);
  });
}

function updateState(db: ArchiveDb, change: (state: BackupState) => BackupState): Promise<void> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const state = change(parseBackupState((await store.get(BACKUP_META))?.value));
    await store.put({ name: BACKUP_META, value: state });
  });
}

/** Remembers that a backup of the archive was made at `at`, which ends any reminder. */
export function noteBackup(db: ArchiveDb, at: number = Date.now()): Promise<void> {
  return updateState(db, (state) => ({ lastAt: Math.max(state.lastAt ?? at, at) }));
}

/** "Later": no reminder for `SNOOZE`. */
export function snoozeReminder(db: ArchiveDb, now: number = Date.now()): Promise<void> {
  return updateState(db, (state) => ({ ...state, snoozedUntil: now + SNOOZE }));
}

/** What the reminder needs: when the last backup was made, and the time of the oldest visit, if any. */
export interface ReminderFacts {
  state: BackupState;
  oldestVisit?: number;
}

/** The stores `loadReminder` reads. */
export const REMINDER_STORES = ['meta', 'visits'] as const;

export function loadReminder(db: ArchiveDb): Promise<ReminderFacts> {
  return read(db, REMINDER_STORES, async (tx) => {
    const [state, oldest] = await Promise.all([tx.objectStore('meta').get(BACKUP_META), tx.objectStore('visits').index('time').openKeyCursor()]);
    const facts: ReminderFacts = { state: parseBackupState(state?.value) };
    if (oldest) facts.oldestVisit = oldest.key;
    return facts;
  });
}

/** What an import did. */
export interface ImportReport extends MergeReport {
  /** Records of the file left out because they were damaged. */
  damaged: number;
  /** The file's settings, when the archive had none of its own and took them; the page applies the theme. */
  settings: BackupSettings | null;
}

/**
 * Merges a backup into the archive (`mergeArchive`), in one transaction with what follows. The
 * file's settings are taken only by an archive that has none of its own, as after "Delete
 * everything": an archive in use keeps its own. Restoring into an empty archive counts as a
 * backup made when the file was.
 */
export async function importBackup(db: ArchiveDb, file: ReadBackup): Promise<ImportReport> {
  const { backup, damaged } = file;
  let settings: BackupSettings | null = null;
  const report = await mergeArchive(db, backup.records, async (meta, merged) => {
    const [own, state] = await Promise.all([meta.get(SETTINGS_META), meta.get(BACKUP_META)]);
    if (own === undefined) {
      const { paused, pausedSites, topUp, lookups } = backup.settings;
      await meta.put({ name: SETTINGS_META, value: { paused, pausedSites, topUp, lookups } });
      settings = backup.settings;
    }
    const restored = merged.pages.before === 0 && merged.visits.before === 0;
    if (restored && backup.exportedAt > 0) {
      const current = parseBackupState(state?.value);
      await meta.put({ name: BACKUP_META, value: { ...current, lastAt: Math.max(current.lastAt ?? 0, backup.exportedAt) } });
    }
  });
  return { ...report, damaged, settings };
}
