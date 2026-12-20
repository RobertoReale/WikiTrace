// Bundled by graph-worker.spec.ts and explore.spec.ts and run in an extension page: stores a
// synthetic archive, by default `large`, the one of BRIEF.md section 12's budgets, with its facts
// and overrides, as the extension keeps it. Online lookups are turned off first, so the queue does
// not try to look up thousands of pages on the bench. Not part of the extension's build.

import { openArchive, write } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';
import { archivePreset, type ArchivePreset } from '../fixtures/archive';

export interface Filled {
  pages: number;
  visits: number;
  facts: number;
  /** How long storing took, in ms. */
  took: number;
}

export interface GraphFill {
  fill(preset?: ArchivePreset): Promise<Filled>;
}

async function fill(preset: ArchivePreset = 'large'): Promise<Filled> {
  const started = performance.now();
  const { archive } = archivePreset(preset);
  const db = await openArchive();
  await saveSettings(db, { lookups: false });
  // A store at a time: one transaction of everything would hold tens of megabytes at once.
  await write(db, ['aliases'], (tx) => Promise.all(archive.aliases.map((record) => tx.objectStore('aliases').put(record))));
  await write(db, ['overrides'], (tx) => Promise.all(archive.overrides.map((record) => tx.objectStore('overrides').put(record))));
  await write(db, ['facts'], (tx) => Promise.all(archive.facts.map((record) => tx.objectStore('facts').put(record))));
  await write(db, ['visits'], (tx) => Promise.all(archive.visits.map((record) => tx.objectStore('visits').put(record))));
  await write(db, ['pages'], (tx) => Promise.all(archive.pages.map((record) => tx.objectStore('pages').put(record))));
  db.close();
  return { pages: archive.pages.length, visits: archive.visits.length, facts: archive.facts.length, took: performance.now() - started };
}

(globalThis as unknown as { graphFill: GraphFill }).graphFill = { fill };
