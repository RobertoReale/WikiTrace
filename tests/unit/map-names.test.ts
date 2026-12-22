// The owner's names for clusters (PLAN.md task 5.4, src/ui/map/names.ts): what is kept of what
// was typed, and the override it is saved as, next to a topic or a version 1 category in the
// same record; and the name given back to the cluster by the next clustering.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { MAX_NAME, ownName, setClusterName } from '../../src/ui/map/names';

let counter = 0;
const opened: ArchiveDb[] = [];

afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

async function freshDb(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `map-names-${String(++counter)}` });
  opened.push(db);
  return db;
}

const overrides = (db: ArchiveDb) => read(db, ['overrides'], (tx) => tx.objectStore('overrides').getAll());

describe('ownName', () => {
  it('keeps what was typed, trimmed, with its runs of spaces made one', () => {
    expect(ownName('  Fisica   dei\tsistemi ', 'Entropia, Calore')).toBe('Fisica dei sistemi');
  });

  it('keeps nothing when nothing is typed, or when the automatic name is', () => {
    expect(ownName('   ', 'Entropia, Calore')).toBeUndefined();
    expect(ownName('Entropia, Calore', 'Entropia, Calore')).toBeUndefined();
  });

  it('cuts a name longer than the longest kept', () => {
    expect(ownName('x'.repeat(MAX_NAME + 20), 'a')).toBe('x'.repeat(MAX_NAME));
  });
});

describe('setClusterName', () => {
  it('saves the name as the override of the cluster\'s id, dated, and takes it away again, keeping when', async () => {
    const db = await freshDb();
    await setClusterName(db, 'cluster:Q1', 'Fisica', 1000);
    expect(await overrides(db)).toEqual([{ key: 'cluster:Q1', name: 'Fisica', at: 1000 }]);
    await setClusterName(db, 'cluster:Q1', 'Termodinamica', 2000);
    expect(await overrides(db)).toEqual([{ key: 'cluster:Q1', name: 'Termodinamica', at: 2000 }]);
    // Kept with its time, so that merging an older backup does not bring the name back.
    await setClusterName(db, 'cluster:Q1', undefined, 3000);
    expect(await overrides(db)).toEqual([{ key: 'cluster:Q1', at: 3000 }]);
  });

  it('leaves alone what else the record holds', async () => {
    const db = await freshDb();
    await write(db, ['overrides'], (tx) => tx.objectStore('overrides').put({ key: 'cluster:Q1', category: 'Fisica v1' }));
    await setClusterName(db, 'cluster:Q1', 'Fisica', 1000);
    await setClusterName(db, 'cluster:Q1', undefined, 2000);
    expect(await overrides(db)).toEqual([{ key: 'cluster:Q1', category: 'Fisica v1', at: 2000 }]);
  });
});
