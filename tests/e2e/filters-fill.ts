// Bundled by explore-filters.spec.ts and run in an extension page: stores a small invented archive
// for Explore's filters and search (PLAN.md task 5.3). Nine subjects, each of its own topic, set
// by the owner's overrides, so that a subject is told apart on screen by its colour alone:
//
// | subject              | site      | topic     | read in      |
// |----------------------|-----------|-----------|--------------|
// | Entropìa             | Treccani  | science   | January 2026 |
// | Guerra dei trent'anni| Wikipedia | history   | January      |
// | Venezia              | Wikipedia | places    | February     |
// | Divina Commedia      | Treccani  | arts      | February     |
// | Borsa valori         | Treccani  | economy   | February     |
// | Il festival          | Il Post   | media     | March        |
// | La manovra           | Il Post   | society   | March        |
// | Spinoza              | Wikipedia | thought   | March        |
// | Il Giro              | Il Post   | sports    | March        |
//
// Three connections: "Guerra dei trent'anni" was opened from "Entropìa" (a trail), "Venezia" links
// to "Guerra dei trent'anni" (a link), and "Il festival" is tagged with Entropìa's item (about).
//
// "Entropìa" has an accent and a capital and no other page, so a search for "entropia" finds it
// only by folding both. Online lookups are turned off first, so that nothing rewrites these facts.
// Not part of the extension's build. Titles are invented.

import { keyHash, sortedHashes } from '../../src/core/hash';
import type { Facts, Override, Page, SiteId, TopicId, Visit } from '../../src/core/types';
import { openArchive, write } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';

export const ENTROPIA = 'Q91000001';

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60_000;

export interface FillSubject {
  /** Its id in the graph: the qid, or the page key. */
  id: string;
  key: string;
  title: string;
  url: string;
  site: SiteId;
  topic: TopicId;
  /** The day of its first visit, local time; its other visits follow one an hour. */
  day: [number, number, number];
  qid?: string;
  links?: string[];
  concepts?: string[];
  /** The page its first visit came from, by a link. */
  from?: string;
}

const W = 'https://it.wikipedia.org/wiki/';

export const SUBJECTS: FillSubject[] = [
  { id: ENTROPIA, key: 'treccani:enciclopedia/entropia', title: 'Entropìa', url: 'https://www.treccani.it/enciclopedia/entropia/', site: 'treccani', topic: 'science', day: [2026, 1, 10], qid: ENTROPIA },
  { id: 'Q91000002', key: 'wiki:it:Guerra_dei_trent\'anni', title: 'Guerra dei trent\'anni', url: `${W}Guerra_dei_trent%27anni`, site: 'wikipedia', topic: 'history', day: [2026, 1, 10], qid: 'Q91000002', from: 'treccani:enciclopedia/entropia' },
  { id: 'Q91000003', key: 'wiki:it:Venezia', title: 'Venezia', url: `${W}Venezia`, site: 'wikipedia', topic: 'places', day: [2026, 2, 5], qid: 'Q91000003', links: ['wiki:it:Guerra_dei_trent\'anni'] },
  { id: 'Q91000004', key: 'treccani:enciclopedia/divina-commedia', title: 'Divina Commedia', url: 'https://www.treccani.it/enciclopedia/divina-commedia/', site: 'treccani', topic: 'arts', day: [2026, 2, 12], qid: 'Q91000004' },
  { id: 'treccani:enciclopedia/borsa-valori', key: 'treccani:enciclopedia/borsa-valori', title: 'Borsa valori', url: 'https://www.treccani.it/enciclopedia/borsa-valori/', site: 'treccani', topic: 'economy', day: [2026, 2, 20] },
  { id: 'ilpost:2026/03/02/il-festival', key: 'ilpost:2026/03/02/il-festival', title: 'Il festival', url: 'https://www.ilpost.it/2026/03/02/il-festival/', site: 'ilpost', topic: 'media', day: [2026, 3, 2], concepts: [ENTROPIA] },
  { id: 'ilpost:2026/03/09/la-manovra', key: 'ilpost:2026/03/09/la-manovra', title: 'La manovra', url: 'https://www.ilpost.it/2026/03/09/la-manovra/', site: 'ilpost', topic: 'society', day: [2026, 3, 9] },
  { id: 'Q91000008', key: 'wiki:it:Spinoza', title: 'Spinoza', url: `${W}Spinoza`, site: 'wikipedia', topic: 'thought', day: [2026, 3, 16], qid: 'Q91000008' },
  { id: 'ilpost:2026/03/23/il-giro', key: 'ilpost:2026/03/23/il-giro', title: 'Il Giro', url: 'https://www.ilpost.it/2026/03/23/il-giro/', site: 'ilpost', topic: 'sports', day: [2026, 3, 23] },
];

/** Visits per subject: enough for each to be drawn some ten pixels wide at the fitted zoom. */
const VISITS_EACH = 12;

export interface FiltersFill {
  fill(): Promise<{ pages: number; visits: number }>;
}

async function fill(): Promise<{ pages: number; visits: number }> {
  const visits: Visit[] = [];
  const pages: Page[] = [];
  const facts: Facts[] = [];
  const overrides: Override[] = [];
  for (const subject of SUBJECTS) {
    const [year, month, date] = subject.day;
    const first = new Date(year, month - 1, date, 9, 0).getTime();
    const times = Array.from({ length: VISITS_EACH }, (_, i) => first + i * 60 * MINUTE);
    // Every visit within its day, so that a period of whole days takes all of them or none.
    if (times.some((time) => time - first >= DAY)) throw new Error('visits overflow their day');
    times.forEach((time, i) => {
      const visit: Visit = { page: subject.key, time, how: i === 0 && subject.from !== undefined ? 'link' : 'typed', source: 'live' };
      if (i === 0 && subject.from !== undefined) visit.from = subject.from;
      visits.push(visit);
    });
    const page: Page = { key: subject.key, site: subject.site, kind: 'article', url: subject.url, title: subject.title, firstVisit: times[0] ?? first, lastVisit: times.at(-1) ?? first, visitCount: times.length };
    if (subject.site === 'wikipedia') page.lang = 'it';
    pages.push(page);
    const record: Facts = {
      key: subject.key,
      rawTopics: {},
      categories: [],
      tags: [],
      concepts: subject.concepts ?? [],
      linkHashes: sortedHashes((subject.links ?? []).map(keyHash)),
      titleHashes: sortedHashes([keyHash(subject.key)]),
      status: 'done',
      fetchedAt: first,
      version: 1,
    };
    if (subject.qid !== undefined) record.qid = subject.qid;
    facts.push(record);
    overrides.push({ key: subject.key, topic: subject.topic });
  }
  const db = await openArchive();
  await saveSettings(db, { lookups: false });
  await write(db, ['pages', 'visits', 'facts', 'overrides'], (tx) =>
    Promise.all([
      ...facts.map((record) => tx.objectStore('facts').put(record)),
      ...visits.map((record) => tx.objectStore('visits').put(record)),
      ...pages.map((record) => tx.objectStore('pages').put(record)),
      ...overrides.map((record) => tx.objectStore('overrides').put(record)),
    ]),
  );
  db.close();
  return { pages: pages.length, visits: visits.length };
}

(globalThis as unknown as { filtersFill: FiltersFill }).filtersFill = { fill };
