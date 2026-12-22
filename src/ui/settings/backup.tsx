// Backup in Settings (BRIEF.md section 13, PLAN.md task 6.5): download the archive as one file,
// import one back, which merges it, and the reminder the dashboard shows when the last backup is
// more than 30 days old.

import { useRef, useState } from 'preact/hooks';
import { BackupError, backupFileName, parseBackupState, readBackup, reminderDue } from '../../core/backup';
import { BACKUP_META, exportBackup, importBackup, loadReminder, noteBackup, REMINDER_STORES, snoozeReminder, type ImportReport } from '../../db/backup';
import { read, type ArchiveDb } from '../../db/index';
import { archive, useArchive } from '../archive';
import { saveFile } from '../download';
import { chooseTheme, themeChoice } from '../theme';
import { showToast } from '../toasts';

const DAY = 24 * 60 * 60 * 1000;

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Writes the archive to a file in the browser's downloads, and remembers when. */
export async function downloadBackup(): Promise<void> {
  const db = await archive();
  const backup = await exportBackup(db, chrome.runtime.getManifest().version, themeChoice.value);
  saveFile(new Blob([JSON.stringify(backup)], { type: 'application/json' }), backupFileName(backup.exportedAt));
  await noteBackup(db, backup.exportedAt);
  showToast(`Backup saved: ${plural(backup.records.pages.length, 'page', 'pages')} and ${plural(backup.records.visits.length, 'visit', 'visits')}, in your downloads.`);
}

/** The last backup's time, if any. */
function loadLastBackup(db: ArchiveDb): Promise<number | undefined> {
  return read(db, ['meta'], async (tx) => parseBackupState((await tx.objectStore('meta').get(BACKUP_META))?.value).lastAt);
}

function reportText(report: ImportReport): string {
  const pages = report.pages.after - report.pages.before;
  const visits = report.visits.after - report.visits.before;
  const parts = [
    `The archive now holds ${plural(report.pages.after, 'page', 'pages')} (${plural(Math.max(0, pages), 'new one', 'new ones')})`,
    `and ${plural(report.visits.after, 'visit', 'visits')} (${plural(Math.max(0, visits), 'new one', 'new ones')}).`,
  ];
  if (report.settings !== null) parts.push('Its settings were restored too.');
  if (report.damaged > 0) parts.push(`${plural(report.damaged, 'record was', 'records were')} damaged and left out.`);
  return parts.join(' ');
}

type ImportState = { step: 'idle' } | { step: 'reading'; name: string } | { step: 'done'; text: string } | { step: 'failed'; text: string };

export function BackupSection() {
  const lastBackup = useArchive(['meta'], loadLastBackup);
  const [state, setState] = useState<ImportState>({ step: 'idle' });
  const input = useRef<HTMLInputElement>(null);

  const importFile = (file: File): void => {
    setState({ step: 'reading', name: file.name });
    void (async () => {
      try {
        const parsed = readBackup(await file.text());
        const report = await importBackup(await archive(), parsed);
        if (report.settings !== null) chooseTheme(report.settings.theme);
        setState({ step: 'done', text: reportText(report) });
      } catch (error) {
        setState({ step: 'failed', text: error instanceof BackupError ? error.message : `The backup could not be imported: ${message(error)}. Nothing was changed.` });
      } finally {
        // The same file can be chosen again.
        if (input.current) input.current.value = '';
      }
    })();
  };

  const last = lastBackup.ready ? lastBackup.value : undefined;
  return (
    <section class="settings-section" aria-labelledby="settings-backup">
      <h3 id="settings-backup">Backup</h3>
      <p class="muted">
        The archive keeps what Chrome has already forgotten, and lives only in this browser. A backup is one file with every page, visit,
        topic, removal and reading-list entry, and the settings; it holds no password. Importing a backup merges it: nothing the archive
        holds is lost, and importing it twice changes nothing.
      </p>
      <p class="settings-backup-last">
        {!lastBackup.ready ? '' : last === undefined ? 'No backup made yet.' : `Last backup: ${DATE.format(last)}.`}
      </p>
      <div class="settings-buttons">
        <button
          type="button"
          class="btn-primary"
          onClick={() => {
            downloadBackup().catch((error: unknown) => {
              showToast(`The backup could not be made: ${message(error)}`, { kind: 'error' });
            });
          }}
        >
          Download a backup
        </button>
        <label class="btn-secondary settings-file">
          Import a backup
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            disabled={state.step === 'reading'}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) importFile(file);
            }}
          />
        </label>
      </div>
      {state.step === 'reading' && (
        <p role="status" class="muted">
          Importing {state.name}…
        </p>
      )}
      {state.step === 'done' && (
        <p role="status" class="settings-report">
          Backup imported. {state.text}
        </p>
      )}
      {state.step === 'failed' && (
        <p role="alert" class="settings-error">
          {state.text}
        </p>
      )}
    </section>
  );
}

/** The reminder over every view: the last backup, or the archive without one, is more than 30 days old. */
export function BackupReminder() {
  const facts = useArchive(REMINDER_STORES, loadReminder);
  if (!facts.ready) return null;
  const { state, oldestVisit } = facts.value;
  const now = Date.now();
  if (!reminderDue(state, oldestVisit, now)) return null;
  const text =
    state.lastAt === undefined
      ? 'Your archive has never been backed up, and it holds what Chrome has already forgotten.'
      : `Your last backup is ${plural(Math.floor((now - state.lastAt) / DAY), 'day', 'days')} old.`;
  return (
    <section class="backup-reminder" aria-label="Backup reminder">
      <span>{text}</span>
      <button
        type="button"
        class="btn-primary"
        onClick={() => {
          downloadBackup().catch((error: unknown) => {
            showToast(`The backup could not be made: ${message(error)}`, { kind: 'error' });
          });
        }}
      >
        Back up now
      </button>
      <button
        type="button"
        class="btn-link"
        onClick={() => {
          void archive()
            .then((db) => snoozeReminder(db))
            .catch((error: unknown) => {
              showToast(`The reminder could not be put off: ${message(error)}`, { kind: 'error' });
            });
        }}
      >
        Later
      </button>
    </section>
  );
}
