// One modal question at a time, asked before anything that cannot be undone: `await
// confirmAction({...})` resolves true only when the owner presses the confirming button.
// A native <dialog> gives focus trapping, Escape and the backdrop.

import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** The confirming button's label, a verb: "Delete everything". */
  confirm: string;
  cancel?: string;
  /** The confirming button is red. */
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

const pending = signal<Pending | null>(null);

/** Asks; a question already open is answered "no" first. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  pending.value?.resolve(false);
  return new Promise((resolve) => {
    pending.value = { ...options, resolve };
  });
}

function answer(confirmed: boolean): void {
  const current = pending.value;
  pending.value = null;
  current?.resolve(confirmed);
}

export function ConfirmDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  /**
   * Closes this component asked for, after an answer, whose `close` event has not arrived yet.
   * The event comes as a later task, maybe after the next question is showing: it must not
   * answer that one.
   */
  const ownCloses = useRef(0);
  const current = pending.value;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (current && !dialog.open) dialog.showModal();
    if (!current && dialog.open) {
      ownCloses.current += 1;
      dialog.close();
    }
  }, [current]);

  return (
    <dialog
      ref={ref}
      class="confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-message"
      // Escape, or the dialog closed any other way, is a "no".
      onClose={() => {
        if (ownCloses.current > 0) {
          ownCloses.current -= 1;
          return;
        }
        if (pending.value) answer(false);
      }}
    >
      {current && (
        <form method="dialog">
          <h2 id="confirm-title">{current.title}</h2>
          <p id="confirm-message">{current.message}</p>
          <div class="confirm-buttons">
            <button type="button" class="btn-secondary" autofocus onClick={() => { answer(false); }}>
              {current.cancel ?? 'Cancel'}
            </button>
            <button type="button" class={current.danger ? 'btn-danger-filled' : 'btn-primary'} onClick={() => { answer(true); }}>
              {current.confirm}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
