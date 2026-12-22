// The Trails view's reader (src/ui/trails/load.ts) on fake-indexeddb, with the archive written as
// the extension writes it: visits through `recordVisits`, a redirect merged by `mergePages`.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { TrailNode } from '../../src/core/sessions';
import type { Visit } from '../../src/core/types';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits } from '../../src/db/record';
import { TrailReader } from '../../src/ui/trails/load';

const T0 = Date.UTC(2026, 4, 12, 9, 0, 0);
const MINUTE = 60_000;
const BATTIATO = 'https://it.wikipedia.org/wiki/Battiato';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `trails-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function shape(nodes: readonly TrailNode<Visit>[]): unknown[] {
  return nodes.map((node) => {
    const label = `${node.visit.page}${node.step === 'start' ? '' : `:${node.step}`}`;
    return node.children.length === 0 ? label : { [label]: shape(node.children) };
  });
}

describe('TrailReader', () => {
  it('hangs a visit that came from a redirect merged since below the visit to its target, and names the target', async () => {
    const db = await fresh();
    await recordVisits(db, [
      { url: BATTIATO, time: T0, how: 'typed', source: 'live' },
      { url: ENTROPIA, time: T0 + MINUTE, how: 'link', source: 'live', fromUrl: BATTIATO },
    ]);
    await mergePages(db, 'wiki:it:Battiato', 'wiki:it:Franco Battiato');
    // The premise: the merge moved the redirect's visit and left the origin naming the redirect.
    const stored = await read(db, ['visits'], (tx) => tx.objectStore('visits').getAll());
    expect(stored.map((visit) => [visit.page, visit.from])).toEqual([
      ['wiki:it:Franco Battiato', undefined],
      ['wiki:it:Entropia', 'wiki:it:Battiato'],
    ]);

    const batch = await new TrailReader(db).next(10);
    expect(batch.done).toBe(true);
    expect(batch.sessions).toHaveLength(1);
    expect(shape(batch.sessions[0]?.roots ?? [])).toEqual([{ 'wiki:it:Franco Battiato': ['wiki:it:Entropia:recorded'] }]);
    expect(batch.pages.get('wiki:it:Franco Battiato')?.url).toContain('Franco_Battiato');
    expect(batch.pages.has('wiki:it:Battiato')).toBe(false);
  });

  it('gives the sessions newest first across reads, for sessions a month apart, and none for an empty archive', async () => {
    const empty = await new TrailReader(await fresh()).next(10);
    expect(empty).toMatchObject({ sessions: [], done: true });

    const db = await fresh();
    await recordVisits(db, [
      { url: ENTROPIA, time: T0, how: 'typed', source: 'live' },
      { url: CALORE, time: T0 + MINUTE, how: 'link', source: 'live', fromUrl: ENTROPIA },
      { url: ENTROPIA, time: T0 + 30 * 24 * 60 * MINUTE, how: 'typed', source: 'live' },
    ]);
    const reader = new TrailReader(db);
    const first = await reader.next(1);
    expect(first.sessions.map((session) => session.start)).toEqual([T0 + 30 * 24 * 60 * MINUTE]);
    const second = await reader.next(1);
    expect(second.sessions.map((session) => session.start)).toEqual([T0]);
    expect(shape(second.sessions[0]?.roots ?? [])).toEqual([{ 'wiki:it:Entropia': ['wiki:it:Calore:recorded'] }]);
    expect(second.done).toBe(true);
  });
});
