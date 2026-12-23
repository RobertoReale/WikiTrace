// Short messages at the bottom of the dashboard, read out by screen readers: "Page removed" with
// Undo, an error a view could not show itself. Any module may call `showToast`.

import { signal } from '@preact/signals';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  kind?: 'info' | 'error';
  action?: ToastAction;
  /** Milliseconds before it goes away by itself; 0 keeps it until dismissed. */
  timeout?: number;
}

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
  action?: ToastAction;
}

const DEFAULT_TIMEOUT = 6000;
const MAX_SHOWN = 4;

export const toasts = signal<readonly Toast[]>([]);
let nextId = 1;

export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((toast) => toast.id !== id);
}

/** Shows a message; resolves nothing, returns its id for `dismissToast`. */
export function showToast(text: string, options: ToastOptions = {}): number {
  const id = nextId++;
  const toast: Toast = { id, text, kind: options.kind ?? 'info' };
  if (options.action) toast.action = options.action;
  toasts.value = [...toasts.value, toast].slice(-MAX_SHOWN);
  const timeout = options.timeout ?? (options.kind === 'error' ? 0 : DEFAULT_TIMEOUT);
  if (timeout > 0) setTimeout(() => { dismissToast(id); }, timeout);
  return id;
}

/**
 * Shows an error the same way everywhere (PLAN.md task 7.1): what failed, why, then what to do,
 * as in "The topic could not be saved: QuotaExceededError. Try again."
 */
export function showFailure(what: string, error: unknown, next = 'Try again.', options: Omit<ToastOptions, 'kind'> = {}): number {
  const reason = (error instanceof Error ? error.message : String(error)).trim().replace(/[\s.]+$/, '');
  return showToast(`${what}: ${reason}. ${next}`, { ...options, kind: 'error' });
}

export function Toasts() {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map((toast) => (
        <div key={toast.id} class={`toast toast-${toast.kind}`}>
          <span class="toast-text">{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              class="btn-link"
              onClick={() => {
                dismissToast(toast.id);
                toast.action?.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" class="toast-close" aria-label="Dismiss" onClick={() => { dismissToast(toast.id); }}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
