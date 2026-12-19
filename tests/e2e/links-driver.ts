// Bundled by wiki-links.spec.ts and run in the dashboard page: reads the archive with
// archive-reader.ts, and holds the `facts` store once a fetch of a page's links is under way, so
// that `wiki-links` in the service worker waits there, between two calls, until the test has
// stopped the worker. Not part of the extension's build, which carries no test hook.

import './archive-reader';
import { openArchive, read } from '../../src/db/index';

export interface LinksDriver {
  /**
   * Waits until the facts of `key` show a fetch of its links under way, then holds a read-write
   * transaction on `facts` until `release`: the step cannot save its next call. Resolves with how
   * many links the fetch had read when the hold began.
   */
  holdAtCursor(key: string): Promise<number>;
  release(): Promise<void>;
}

let hold: { release: () => void; done: Promise<void> } | undefined;

async function holdAtCursor(key: string): Promise<number> {
  const db = await openArchive();
  // No fixed wait: each look is a request, and the step's calls are a second apart.
  let cursor = await read(db, ['facts'], async (tx) => (await tx.objectStore('facts').get(key))?.linksCursor);
  while (cursor === undefined) cursor = await read(db, ['facts'], async (tx) => (await tx.objectStore('facts').get(key))?.linksCursor);
  const tx = db.transaction('facts', 'readwrite');
  const store = tx.objectStore('facts');
  // Once a request of it has succeeded, the transaction has started and holds the store.
  const held = await store.get(key);
  const flag = { released: false };
  const done = (async () => {
    // A transaction stays alive while it has requests in flight.
    while (!flag.released) await store.get(key);
    await tx.done;
    db.close();
  })();
  hold = {
    release: () => {
      flag.released = true;
    },
    done,
  };
  // Read again inside the hold: a call saved between the look and the hold counts too.
  return (held?.linksCursor ?? cursor).hashes.length;
}

async function release(): Promise<void> {
  if (hold === undefined) return;
  hold.release();
  await hold.done;
  hold = undefined;
}

(globalThis as unknown as { linksDriver: LinksDriver }).linksDriver = { holdAtCursor, release };
