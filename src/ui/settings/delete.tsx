// "Delete everything" in Settings (BRIEF.md section 11, PLAN.md task 6.5). It cannot be undone, so
// it asks the owner to type a word, and offers a backup first, in the same place.

import { useState } from 'preact/hooks';
import { deleteEverything } from '../../db/record';
import { archive } from '../archive';
import { chooseTheme } from '../theme';
import { showToast } from '../toasts';
import { downloadBackup } from './backup';

/** The word to type. */
export const DELETE_WORD = 'delete';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function DeleteSection() {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const ready = typed.trim().toLowerCase() === DELETE_WORD && !deleting;

  const close = (): void => {
    setAsking(false);
    setTyped('');
  };

  const confirm = (): void => {
    setDeleting(true);
    void (async () => {
      try {
        await deleteEverything(await archive());
        // The theme is a setting too, kept by the page.
        chooseTheme('system');
        close();
        showToast('Everything is deleted. WikiTrace records your next visit as on its first day.');
      } catch (error) {
        showToast(`Nothing was deleted: ${message(error)}`, { kind: 'error' });
      } finally {
        setDeleting(false);
      }
    })();
  };

  return (
    <section class="settings-section" aria-labelledby="settings-delete">
      <h3 id="settings-delete">Delete everything</h3>
      <p class="muted">Every page, visit, topic, removal, reading-list entry, setting and site in the archive. Chrome's own history is not touched.</p>
      {!asking ? (
        <div class="settings-buttons">
          <button type="button" class="btn-secondary" onClick={() => { setAsking(true); }}>
            Delete everything…
          </button>
        </div>
      ) : (
        <form
          class="settings-question"
          aria-label="Delete everything"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) confirm();
          }}
        >
          <p>
            <strong>This cannot be undone.</strong> Without a backup, the visits Chrome has already forgotten are gone for good.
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
              Download a backup first
            </button>
          </div>
          <label>
            Type <strong>{DELETE_WORD}</strong> to confirm{' '}
            <input
              type="text"
              value={typed}
              spellcheck={false}
              autoComplete="off"
              onInput={(event) => { setTyped(event.currentTarget.value); }}
            />
          </label>
          <div class="settings-buttons">
            <button type="submit" class="btn-danger-filled" disabled={!ready}>
              Delete everything
            </button>
            <button type="button" class="btn-link" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
