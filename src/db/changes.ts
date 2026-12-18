// Announces committed writes to every page of the extension, so an open dashboard updates itself
// after a live visit or an import without polling. Pages read the database directly; the
// announcement says only which stores changed.

import type { StoreName } from './schema';
import { STORE_NAMES } from './schema';

/** The channel every writer posts to; same-origin pages and the service worker share it. */
export const CHANGES_CHANNEL = 'wikitrace-changes';

export interface ArchiveChange {
  /** The database written: tests use their own, and only `wikitrace` is the archive. */
  db: string;
  /** The stores of the committed transaction. */
  stores: StoreName[];
}

/** Tells every listener that a transaction on these stores committed. */
export function announceChange(db: string, stores: readonly StoreName[]): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  try {
    const change: ArchiveChange = { db, stores: [...stores] };
    channel.postMessage(change);
  } finally {
    // The message is queued for the other channels when posted, so closing at once loses nothing.
    channel.close();
  }
}

/** Parses a message from the channel; anything else gives null. */
export function parseChange(data: unknown): ArchiveChange | null {
  if (typeof data !== 'object' || data === null) return null;
  const { db, stores } = data as { db?: unknown; stores?: unknown };
  if (typeof db !== 'string' || !Array.isArray(stores)) return null;
  const known = new Set<string>(STORE_NAMES);
  const names = stores.filter((name): name is StoreName => typeof name === 'string' && known.has(name));
  return { db, stores: names };
}

/** Calls `listener` for each change announced from now on, until the returned function is called. */
export function onArchiveChange(listener: (change: ArchiveChange) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANGES_CHANNEL);
  channel.onmessage = (event: MessageEvent) => {
    const change = parseChange(event.data);
    if (change) listener(change);
  };
  return () => {
    channel.close();
  };
}
