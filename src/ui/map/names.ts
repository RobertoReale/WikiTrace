// The owner's names for clusters (PLAN.md task 5.4): an override keyed by the cluster's id, in the
// store that also holds pages' topics. The clustering reads it at every build and gives the name
// to the cluster that keeps that id, which it does from build to build while the cluster lasts
// (src/graph/clusters.ts), so a name survives new visits and rebuilds (PLAN.md section 2,
// invariant 7).

import type { Override } from '../../core/types';
import { write, type ArchiveDb } from '../../db/index';

/** The longest name kept: a cluster's name is a label on a map, not a note. */
export const MAX_NAME = 80;

/**
 * The name to keep for what the owner typed: trimmed, its runs of spaces made one, cut to
 * `MAX_NAME`; undefined when nothing is left, or when it is the automatic name, which the owner
 * then gets back and keeps following as the cluster changes.
 */
export function ownName(typed: string, automatic: string): string | undefined {
  const name = typed.replace(/\s+/gu, ' ').trim().slice(0, MAX_NAME).trim();
  return name === '' || name === automatic ? undefined : name;
}

/**
 * Gives the cluster `id` the name `name`, or takes the owner's name away when it is undefined,
 * dated `at`. A record left without a name is kept with its time, so that a merge with an older
 * backup knows the owner took the name away (src/core/merge.ts).
 */
export function setClusterName(db: ArchiveDb, id: string, name: string | undefined, at: number = Date.now()): Promise<void> {
  return write(db, ['overrides'], async (tx) => {
    const store = tx.objectStore('overrides');
    const next: Override = { ...(await store.get(id)), key: id, at };
    if (name === undefined) delete next.name;
    else next.name = name;
    await store.put(next);
  });
}
