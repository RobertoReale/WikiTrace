// Bundled by focus.spec.ts and run in an extension page: stores a small invented archive whose
// surroundings are known, so that Focus can be checked (PLAN.md task 5.5). Every page is an
// Italian Wikipedia article with a Wikidata item of its own, and every connection is a trail: a
// visit to one page opened from another.
//
// - "Faro" leads to three subjects (one step away), two of which lead to three more (two steps
//   away), one of which leads to a seventh (three steps away). Two more subjects lead only to
//   each other.
// - "Porto" leads to 160 subjects: 149 opened from it twice, which weigh 1 + ln 2, and 11 opened
//   from it once, which weigh 1. Focus shows at most 150 subjects with Porto itself, so exactly
//   the 149 heavier ones are shown and 11 are hidden.
//
// Online lookups are turned off first, so that nothing rewrites these facts. Not part of the
// extension's build. Titles are invented.

import { keyHash, sortedHashes } from '../../src/core/hash';
import type { Facts, Page, Visit } from '../../src/core/types';
import { openArchive, write } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';

const T0 = Date.UTC(2026, 3, 6, 8, 0, 0);
const MINUTE = 60_000;

interface Subject {
  qid: string;
  title: string;
}

function subject(qid: string, title: string): Subject {
  return { qid, title };
}

export const FARO = subject('Q91000001', 'Faro');
export const ONE_STEP = [subject('Q91000011', 'Scogliera'), subject('Q91000012', 'Marea'), subject('Q91000013', 'Gabbiano')] as const;
export const TWO_STEPS = [subject('Q91000021', 'Alga'), subject('Q91000022', 'Conchiglia'), subject('Q91000023', 'Granchio')] as const;
export const THREE_STEPS = subject('Q91000031', 'Perla');
export const APART = [subject('Q91000041', 'Vulcano'), subject('Q91000042', 'Lava')] as const;

export const PORTO = subject('Q92000000', 'Porto');
const molo = (n: number): Subject => subject(`Q92${String(n).padStart(6, '0')}`, `Molo ${String(n).padStart(3, '0')}`);
/** Opened from Porto twice. */
export const HEAVY = Array.from({ length: 149 }, (_, i) => molo(i + 1));
/** Opened from Porto once. */
export const LIGHT = Array.from({ length: 11 }, (_, i) => molo(150 + i));

const [SCOGLIERA, MAREA, GABBIANO] = ONE_STEP;
const [ALGA, CONCHIGLIA, GRANCHIO] = TWO_STEPS;

/** Each trail: the page opened, the page it was opened from, and how many times. */
const TRAILS: [Subject, Subject, number][] = [
  [SCOGLIERA, FARO, 1],
  [MAREA, FARO, 1],
  [GABBIANO, FARO, 1],
  [ALGA, SCOGLIERA, 1],
  [CONCHIGLIA, MAREA, 1],
  [GRANCHIO, MAREA, 1],
  [THREE_STEPS, ALGA, 1],
  [APART[1], APART[0], 1],
  ...HEAVY.map((to): [Subject, Subject, number] => [to, PORTO, 2]),
  ...LIGHT.map((to): [Subject, Subject, number] => [to, PORTO, 1]),
];

const SUBJECTS: Subject[] = [FARO, ...ONE_STEP, ...TWO_STEPS, THREE_STEPS, ...APART, PORTO, ...HEAVY, ...LIGHT];

const keyOf = (s: Subject): string => `wiki:it:${s.title.replaceAll(' ', '_')}`;

export interface FocusFill {
  fill(): Promise<{ pages: number; visits: number }>;
}

async function fill(): Promise<{ pages: number; visits: number }> {
  let minute = 0;
  const visits: Visit[] = [];
  // Every page is first read on its own, typed, then opened along each trail.
  for (const s of SUBJECTS) visits.push({ page: keyOf(s), time: T0 + minute++ * MINUTE, how: 'typed', source: 'live' });
  for (const [to, from, times] of TRAILS) {
    for (let n = 0; n < times; n++) visits.push({ page: keyOf(to), time: T0 + minute++ * MINUTE, how: 'link', from: keyOf(from), source: 'live' });
  }
  const pages: Page[] = SUBJECTS.map((s) => {
    const key = keyOf(s);
    const times = visits.filter((visit) => visit.page === key).map((visit) => visit.time);
    return {
      key,
      site: 'wikipedia',
      kind: 'article',
      url: `https://it.wikipedia.org/wiki/${encodeURIComponent(s.title.replaceAll(' ', '_'))}`,
      title: s.title,
      lang: 'it',
      firstVisit: Math.min(...times),
      lastVisit: Math.max(...times),
      visitCount: times.length,
    };
  });
  const facts: Facts[] = SUBJECTS.map((s) => ({
    key: keyOf(s),
    qid: s.qid,
    rawTopics: {},
    categories: [],
    tags: [],
    concepts: [],
    linkHashes: sortedHashes([]),
    titleHashes: sortedHashes([keyHash(keyOf(s))]),
    status: 'done',
    fetchedAt: T0,
    version: 1,
  }));
  const db = await openArchive();
  await saveSettings(db, { lookups: false });
  await write(db, ['pages', 'visits', 'facts'], (tx) =>
    Promise.all([
      ...facts.map((record) => tx.objectStore('facts').put(record)),
      ...visits.map((record) => tx.objectStore('visits').put(record)),
      ...pages.map((record) => tx.objectStore('pages').put(record)),
    ]),
  );
  db.close();
  return { pages: pages.length, visits: visits.length };
}

(globalThis as unknown as { focusFill: FocusFill }).focusFill = { fill };
