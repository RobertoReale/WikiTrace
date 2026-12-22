// Sync in Settings (BRIEF.md section 13, PLAN.md task 6.6): the token and the passphrase, "Sync
// now", the daily run, and how the last sync went, its error in the words the service worker
// chose (src/core/sync.ts). The service worker syncs (src/background/sync.ts): a sync goes on if
// this page is closed, and the page shows how it went from the archive's `syncStatus`.

import { useState } from 'preact/hooks';
import { SYNC_NOW, type SyncOutcome } from '../../core/sync';
import { forgetSync, loadSyncView, saveSyncSecrets, setSyncDaily, startNewGist, type SyncView } from '../../db/sync';
import { archive, useArchive } from '../archive';
import { showToast } from '../toasts';

const WHEN = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isOutcome(value: unknown): value is SyncOutcome {
  return typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean';
}

/** Asks the service worker to sync, and waits for how it went. */
async function syncNow(): Promise<SyncOutcome> {
  try {
    const reply: unknown = await chrome.runtime.sendMessage({ type: SYNC_NOW });
    if (isOutcome(reply)) return reply;
    return { ok: false, kind: 'failed', message: 'Sync stopped: the extension gave no answer. Sync again.' };
  } catch (error) {
    return { ok: false, kind: 'failed', message: `Sync stopped: ${message(error)}` };
  }
}

function outcomeText(outcome: Extract<SyncOutcome, { ok: true }>): string {
  const pages = outcome.pages.after - outcome.pages.before;
  const visits = outcome.visits.after - outcome.visits.before;
  return (
    `Synced. The archive holds ${plural(outcome.pages.after, 'page', 'pages')} (${plural(Math.max(0, pages), 'new one', 'new ones')}) ` +
    `and ${plural(outcome.visits.after, 'visit', 'visits')} (${plural(Math.max(0, visits), 'new one', 'new ones')}). ` +
    (outcome.pushed ? 'The Gist was updated.' : 'The Gist already held all of it.')
  );
}

type Run = { step: 'idle' } | { step: 'syncing' } | { step: 'done'; text: string } | { step: 'failed'; text: string };

function SecretsForm({ connected, onSaved, onCancel }: { connected: boolean; onSaved: () => void; onCancel?: () => void }) {
  const [token, setToken] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      class="settings-sync-form"
      aria-label="Sync with GitHub"
      onSubmit={(event) => {
        event.preventDefault();
        void (async () => {
          try {
            await saveSyncSecrets(await archive(), token, passphrase);
            setError(null);
            onSaved();
          } catch (caught) {
            setError(`The token and passphrase were not saved: ${message(caught)}`);
          }
        })();
      }}
    >
      <label>
        GitHub token{' '}
        <input type="password" value={token} autoComplete="off" spellcheck={false} onInput={(event) => { setToken(event.currentTarget.value); }} />
      </label>
      <label>
        Passphrase{' '}
        <input type="password" value={passphrase} autoComplete="new-password" onInput={(event) => { setPassphrase(event.currentTarget.value); }} />
      </label>
      <p class="muted">
        The token needs only the "gist" scope: on GitHub, Settings, Developer settings, Personal access tokens. Choose a long passphrase
        and type the same one in each browser: it is the only way to open the archive in the Gist, and nobody can recover it for you.
      </p>
      <div class="settings-buttons">
        <button type="submit" class="btn-primary" disabled={token.trim() === '' || passphrase === ''}>
          {connected ? 'Save and sync' : 'Turn sync on'}
        </button>
        {onCancel && (
          <button type="button" class="btn-link" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {error !== null && (
        <p class="settings-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function LastSync({ view }: { view: SyncView }) {
  const { lastAt, error } = view.status;
  return (
    <>
      <p class="settings-sync-last">{lastAt === undefined ? 'Not synced yet.' : `Last synced: ${WHEN.format(lastAt)}.`}</p>
      {error !== undefined && (lastAt === undefined || error.at >= lastAt) && (
        <p class="settings-error" role="alert" aria-label="Why the last sync stopped">
          {error.message}
        </p>
      )}
    </>
  );
}

export function SyncSection() {
  const view = useArchive(['meta'], loadSyncView);
  const [editing, setEditing] = useState(false);
  const [askingNew, setAskingNew] = useState(false);
  const [run, setRun] = useState<Run>({ step: 'idle' });

  const sync = (): void => {
    setRun({ step: 'syncing' });
    void syncNow().then((outcome) => {
      setRun(outcome.ok ? { step: 'done', text: outcomeText(outcome) } : { step: 'failed', text: outcome.message });
    });
  };
  const change = (what: string, task: () => Promise<unknown>): void => {
    void (async () => {
      try {
        await task();
      } catch (error) {
        showToast(`${what} did not work: ${message(error)}`, { kind: 'error' });
      }
    })();
  };

  const loaded = view.ready ? view.value : undefined;
  const connected = loaded?.connected === true;
  return (
    <section class="settings-section" aria-labelledby="settings-sync">
      <h3 id="settings-sync">Sync</h3>
      <p class="muted">
        Sync keeps the archives of your browsers together through a secret Gist of your GitHub account. Each sync takes what the Gist
        holds, merges it into this archive as an imported backup is merged, and writes the result back. It is encrypted with your
        passphrase before it leaves this browser: GitHub, and anyone with the Gist's address, can see only its size. The token and the
        passphrase stay in this browser: they are never in a backup, never synced, never logged. The Gist of WikiTrace 1 is left as it is.
      </p>
      {!view.ready ? null : !connected || editing ? (
        <SecretsForm
          connected={connected}
          onSaved={() => {
            setEditing(false);
            sync();
          }}
          {...(editing ? { onCancel: () => { setEditing(false); } } : {})}
        />
      ) : (
        <>
          <LastSync view={view.value} />
          <div class="settings-buttons">
            <button type="button" class="btn-primary" disabled={run.step === 'syncing'} onClick={sync}>
              {run.step === 'syncing' ? 'Syncing…' : 'Sync now'}
            </button>
            <button type="button" class="btn-secondary" onClick={() => { setEditing(true); }}>
              Change token or passphrase
            </button>
            <button type="button" class="btn-secondary" onClick={() => { setAskingNew(true); }}>
              Start a new Gist…
            </button>
            <button
              type="button"
              class="btn-link"
              onClick={() => {
                change('Turning sync off', async () => {
                  await forgetSync(await archive());
                  setRun({ step: 'idle' });
                  showToast('Sync is off: the token and the passphrase are deleted from this browser. The Gist stays on GitHub.');
                });
              }}
            >
              Turn sync off
            </button>
          </div>
          <label class="settings-switch">
            <input
              type="checkbox"
              checked={view.value.daily}
              onChange={(event) => {
                const daily = event.currentTarget.checked;
                change('Changing the daily sync', async () => setSyncDaily(await archive(), daily));
              }}
            />{' '}
            Sync once a day
          </label>
          {askingNew && (
            <div class="settings-question" role="group" aria-label="Start a new Gist">
              <p>
                Start a new Gist? This browser's archive goes to a new Gist, sealed with the passphrase saved here. The Gist used until now
                is left as it is. Do this when the passphrase is forgotten: your other browsers find the new Gist with the new passphrase.
              </p>
              <div class="settings-buttons">
                <button
                  type="button"
                  class="btn-primary"
                  onClick={() => {
                    setAskingNew(false);
                    change('Starting a new Gist', async () => {
                      await startNewGist(await archive());
                      sync();
                    });
                  }}
                >
                  Start a new Gist
                </button>
                <button type="button" class="btn-link" onClick={() => { setAskingNew(false); }}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {run.step === 'syncing' && (
        <p role="status" class="muted">
          Syncing with GitHub…
        </p>
      )}
      {run.step === 'done' && (
        <p role="status" class="settings-report">
          {run.text}
        </p>
      )}
      {run.step === 'failed' && !(loaded?.status.error?.message === run.text && connected && !editing) && (
        <p role="alert" class="settings-error">
          {run.text}
        </p>
      )}
    </section>
  );
}
