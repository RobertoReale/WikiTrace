// The status line of online lookups (PLAN.md task 3.1): the switch that turns them off, how many
// pages are waiting, and the lookups that failed, with Retry. The queue runs in the service
// worker; this page wakes it when it has something new to see.

import { useEffect } from 'preact/hooks';
import { onArchiveChange } from '../db/changes';
import { DB_NAME } from '../db/index';
import { queueStatus, retryFailed, STATUS_STORES, WAKE_QUEUE, type QueueStatus } from '../db/jobs';
import { saveSettings } from '../db/settings';
import { archive, useArchive } from './archive';
import { showToast } from './toasts';

/** Asks the service worker to look at the queue; a worker that is not running is started. */
function wakeQueue(): void {
  chrome.runtime.sendMessage({ type: WAKE_QUEUE }).catch(() => undefined);
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
}

function summary(status: QueueStatus): string {
  if (!status.lookups) return 'Off: nothing is sent, and pages keep what was learnt before.';
  if (status.waiting > 0) return `${plural(status.waiting, 'page', 'pages')} waiting to be looked up.`;
  if (status.done > 0 || status.failedCount > 0) return 'Every page has been looked up.';
  return 'Nothing to look up yet.';
}

function retry(): void {
  void archive()
    .then((db) => retryFailed(db))
    .then(wakeQueue, (error: unknown) => {
      showToast(`The lookups could not be queued again: ${error instanceof Error ? error.message : String(error)}`, { kind: 'error' });
    });
}

function Failures({ status }: { status: QueueStatus }) {
  if (status.failedCount === 0) return null;
  const more = status.failedCount - status.failed.length;
  return (
    <>
      <span class="lookups-failed">{plural(status.failedCount, 'lookup', 'lookups')} failed.</span>
      <button type="button" class="btn-secondary" onClick={retry}>
        Retry
      </button>
      <details class="lookups-details">
        <summary>Which</summary>
        <ul>
          {status.failed.map((failure) => (
            <li key={`${failure.key} ${failure.step}`}>
              {/* Titles are untrusted text: Preact sets them as text, never as markup. */}
              <span class="lookups-title">{failure.title}</span> ({failure.step}): {failure.error}
            </li>
          ))}
          {more > 0 ? <li class="muted">and {plural(more, 'other', 'others')}</li> : null}
        </ul>
      </details>
    </>
  );
}

export function Lookups() {
  // New pages, from an import in this tab for example, are news for a worker that may be asleep.
  useEffect(() => {
    wakeQueue();
    return onArchiveChange((change) => {
      if (change.db === DB_NAME && change.stores.includes('pages')) wakeQueue();
    });
  }, []);
  const loaded = useArchive(STATUS_STORES, queueStatus);
  if (!loaded.ready) return null;
  const status = loaded.value;
  return (
    <section class="lookups" aria-label="Online lookups">
      <label class="lookups-switch">
        <input
          type="checkbox"
          checked={status.lookups}
          onChange={(event) => {
            const lookups = event.currentTarget.checked;
            void archive()
              .then((db) => saveSettings(db, { lookups }))
              .then(() => {
                if (lookups) wakeQueue();
              });
          }}
        />{' '}
        Look pages up online
      </label>
      <span class="lookups-status" role="status">
        {summary(status)}
      </span>
      <Failures status={status} />
    </section>
  );
}
