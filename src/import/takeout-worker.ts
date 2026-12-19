// The Takeout worker: reads the file the owner chose off the page's thread (BRIEF.md section 7.3),
// so a file of hundreds of megabytes keeps the dashboard responsive, and sends back only the
// entries of the tracked sites. Cancelling terminates it.

import type { CustomSite } from '../core/sites';
import { readTakeoutFile, TakeoutError, type TakeoutFile } from './takeout-reader';

export interface ToWorker {
  file: Blob;
  custom: readonly CustomSite[];
}

export type FromWorker =
  | { type: 'progress'; bytes: number }
  | { type: 'done'; file: TakeoutFile }
  | { type: 'refused'; message: string }
  | { type: 'failed'; message: string };

/** Progress is sent at most this often (ms), so the page is not flooded with messages. */
const PROGRESS_EVERY = 100;

// The dashboard's TypeScript library is the DOM's; this is the worker's side of it.
const scope = self as unknown as {
  postMessage(message: FromWorker): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ToWorker>) => void): void;
};

scope.addEventListener('message', (event) => {
  const { file, custom } = event.data;
  let sent = 0;
  readTakeoutFile(file.stream(), {
    custom,
    onProgress: (bytes) => {
      const now = Date.now();
      if (now - sent < PROGRESS_EVERY) return;
      sent = now;
      scope.postMessage({ type: 'progress', bytes });
    },
  }).then(
    (read) => {
      scope.postMessage({ type: 'done', file: read });
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      scope.postMessage({ type: error instanceof TakeoutError ? 'refused' : 'failed', message });
    },
  );
});
