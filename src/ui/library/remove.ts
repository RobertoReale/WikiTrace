// Removing pages from the Library, and Undo (PLAN.md task 6.1). Each page goes through
// `removePage`, which remembers when, so that an import later skips the visits it had
// (BRIEF.md section 5, PLAN.md section 2, invariant 7); Undo puts back what it took.

import type { ArchiveDb } from '../../db/index';
import { removePage, undoRemove, type RemovedPage } from '../../db/record';

/** Removes the pages of `keys`, one transaction each; resolves with what Undo needs, for those that were there. */
export async function removePages(db: ArchiveDb, keys: readonly string[], at: number = Date.now()): Promise<RemovedPage[]> {
  const removed: RemovedPage[] = [];
  for (const key of keys) {
    const result = await removePage(db, key, at);
    if (result) removed.push(result);
  }
  return removed;
}

/** Puts back what `removePages` took, the last removed first, so that the archive is as it was. */
export async function undoRemovals(db: ArchiveDb, removals: readonly RemovedPage[]): Promise<void> {
  for (const removal of [...removals].reverse()) await undoRemove(db, removal);
}
