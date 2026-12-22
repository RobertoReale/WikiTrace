// The reading list (BRIEF.md section 5, PLAN.md task 6.4): pages the owner saved to read later.
// Any web page can be saved. A page of a tracked site is kept under its page key, so the list
// finds its visits and a redirect moves it with the page (`mergePages`); an address no tracked
// site claims is kept under the address itself, without its fragment, which no page key equals.
// Version 1's importer keys such entries by address too (src/import/v1.ts); version 1 saved
// addresses without a fragment.
//
// Saving, removing and marking write the `reading` store alone. Whether an entry has been read
// is not written when a visit arrives: the list works it out from the visits when it reads them
// (src/ui/reading/load.ts), so recording a visit stays the one write it was. Version 1 marked an
// entry read by deleting it and inventing a Wikipedia page record, whatever the site; here the
// entry stays, and nothing is written to the pages.

import { identifyPage } from '../core/keys';
import type { CustomSite } from '../core/sites';
import type { ReadingEntry } from '../core/types';
import { write, type ArchiveDb } from './index';

/** The key of a saved address that no tracked site claims: the address without its fragment. Null for no web address. */
export function addressKey(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  parsed.hash = '';
  return parsed.href;
}

/**
 * Every key the reading list may hold `url` under: the key given (the page's, after its aliases),
 * the key the address gives with today's sites, and the address itself, which an entry saved
 * before its site was tracked has.
 */
export function readingKeys(url: string, key: string | undefined, custom: readonly CustomSite[] = []): string[] {
  const keys = [key, identifyPage(url, custom)?.key, addressKey(url)];
  return [...new Set(keys.filter((candidate): candidate is string => candidate !== undefined && candidate !== null))];
}

export interface NewReadingEntry {
  /** The page's key when the address is a page of a tracked site; the address's own key otherwise. */
  key?: string;
  url: string;
  title: string;
  category: string;
}

export interface AddOptions {
  custom?: readonly CustomSite[];
  now?: number;
}

/**
 * Saves a page to read later, unless the list holds it already under any of its keys: an entry
 * there is left as it is. Resolves true when it added one, false when it was there or the
 * address is no web page.
 */
export function addToReading(db: ArchiveDb, entry: NewReadingEntry, options: AddOptions = {}): Promise<boolean> {
  const keys = readingKeys(entry.url, entry.key, options.custom);
  const [key] = keys;
  if (key === undefined) return Promise.resolve(false);
  return write(db, ['reading'], async (tx) => {
    const store = tx.objectStore('reading');
    const found = await Promise.all(keys.map((candidate) => store.get(candidate)));
    if (found.some((stored) => stored !== undefined)) return false;
    const title = entry.title.trim() === '' ? entry.url : entry.title.trim();
    const record: ReadingEntry = { key, title, url: entry.url, category: entry.category.trim(), savedAt: options.now ?? Date.now() };
    await store.put(record);
    return true;
  });
}

/** Takes entries out of the list; resolves with those that were there, for `restoreReading`. */
export function removeFromReading(db: ArchiveDb, keys: readonly string[]): Promise<ReadingEntry[]> {
  return write(db, ['reading'], async (tx) => {
    const store = tx.objectStore('reading');
    const removed: ReadingEntry[] = [];
    for (const key of keys) {
      const entry = await store.get(key);
      if (entry === undefined) continue;
      await store.delete(key);
      removed.push(entry);
    }
    return removed;
  });
}

/** Undo of `removeFromReading`: puts the entries back as they were, unless the page was saved again meanwhile. */
export function restoreReading(db: ArchiveDb, entries: readonly ReadingEntry[]): Promise<number> {
  return write(db, ['reading'], async (tx) => {
    const store = tx.objectStore('reading');
    let restored = 0;
    for (const entry of entries) {
      if ((await store.get(entry.key)) !== undefined) continue;
      await store.put(entry);
      restored += 1;
    }
    return restored;
  });
}

/** Changes one entry; resolves false when there is no such entry. */
function change(db: ArchiveDb, key: string, edit: (entry: ReadingEntry) => ReadingEntry): Promise<boolean> {
  return write(db, ['reading'], async (tx) => {
    const store = tx.objectStore('reading');
    const entry = await store.get(key);
    if (entry === undefined) return false;
    await store.put(edit(entry));
    return true;
  });
}

/** Marks an entry read by hand, at `at`. */
export function markRead(db: ArchiveDb, key: string, at: number = Date.now()): Promise<boolean> {
  return change(db, key, (entry) => {
    const next: ReadingEntry = { ...entry, readAt: at };
    delete next.unreadAt;
    return next;
  });
}

/** Marks an entry unread by hand: the visits until `at` no longer count, a later one marks it read again. */
export function markUnread(db: ArchiveDb, key: string, at: number = Date.now()): Promise<boolean> {
  return change(db, key, (entry) => {
    const next: ReadingEntry = { ...entry, unreadAt: at };
    delete next.readAt;
    return next;
  });
}

/** Sets an entry's category; empty for none. */
export function setReadingCategory(db: ArchiveDb, key: string, category: string): Promise<boolean> {
  return change(db, key, (entry) => ({ ...entry, category: category.trim() }));
}
