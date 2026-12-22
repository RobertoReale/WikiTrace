// Bundled by explore-panel.spec.ts and run in an extension page: stores a small invented archive
// built around one subject, "Velatura", so that its panel can be checked (PLAN.md task 5.2). The
// subject is three pages of one Wikidata item (Italian and English Wikipedia, Treccani) and has
// one connection of each type:
//
// - trail: its Italian page was opened from a Treccani entry whose title holds markup, `<img
//   onerror>` (a site's own title: a Wikipedia article is named by its key, where no markup fits);
// - link: the Italian page "Vela" links to it;
// - about: an Il Post article has a tag matched to its item;
// - shared: its Treccani entry and another Il Post article share an uncommon tag. A tag counts
//   only when it is on at most 5 % of the subjects with tags, so forty more articles with a tag
//   each of their own make a pair rare enough.
//
// Online lookups are turned off first, so that nothing rewrites these facts. Not part of the
// extension's build. Titles and tags are invented.

import { keyHash, sortedHashes } from '../../src/core/hash';
import type { Facts, Page, SiteId, Visit, VisitHow } from '../../src/core/types';
import { openArchive, write } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';

export const SUBJECT = 'Q90000001';
export const XSS_TITLE = 'Prova <img src=x onerror="document.title=\'pwned\'">';

const T0 = Date.UTC(2026, 2, 2, 9, 0, 0);
const MINUTE = 60_000;

interface Spec {
  key: string;
  title: string;
  url: string;
  lang?: string;
  qid?: string;
  rawTopics?: Record<string, number>;
  tags?: string[];
  concepts?: string[];
  links?: string[];
}

function siteOf(key: string): SiteId {
  if (key.startsWith('wiki:')) return 'wikipedia';
  if (key.startsWith('treccani:')) return 'treccani';
  return 'ilpost';
}

const SPECS: Spec[] = [
  { key: 'wiki:it:Velatura', title: 'Velatura', url: 'https://it.wikipedia.org/wiki/Velatura', lang: 'it', qid: SUBJECT, rawTopics: { 'STEM.Chemistry': 0.9 } },
  { key: 'wiki:en:Sail_plan', title: 'Sail plan', url: 'https://en.wikipedia.org/wiki/Sail_plan', lang: 'en', qid: SUBJECT },
  { key: 'treccani:enciclopedia/velatura', title: 'velatura', url: 'https://www.treccani.it/enciclopedia/velatura/', qid: SUBJECT, tags: ['Nautica d\'altura'] },
  { key: 'treccani:enciclopedia/prova-img', title: XSS_TITLE, url: 'https://www.treccani.it/enciclopedia/prova-img/', qid: 'Q90000002' },
  { key: 'wiki:it:Vela', title: 'Vela', url: 'https://it.wikipedia.org/wiki/Vela', lang: 'it', qid: 'Q90000003', links: ['wiki:it:Velatura'] },
  { key: 'ilpost:2026/03/01/regata-inverno', title: 'La regata d\'inverno', url: 'https://www.ilpost.it/2026/03/01/regata-inverno/', tags: ['Regate'], concepts: [SUBJECT] },
  { key: 'ilpost:2026/03/01/cantiere-navale', title: 'Il cantiere navale', url: 'https://www.ilpost.it/2026/03/01/cantiere-navale/', tags: ['Nautica d\'altura'] },
  ...Array.from({ length: 40 }, (_, i): Spec => {
    const slug = `notizia-${String(i).padStart(2, '0')}`;
    return { key: `ilpost:2026/02/10/${slug}`, title: `Notizia ${String(i)}`, url: `https://www.ilpost.it/2026/02/10/${slug}/`, tags: [`Argomento ${String(i)}`] };
  }),
];

/** Visits: the subject's Italian page three times, once from the page with markup in its title; every other page once. */
const VISITS: { page: string; at: number; how?: VisitHow; from?: string }[] = [
  { page: 'treccani:enciclopedia/prova-img', at: 0, how: 'typed' },
  { page: 'wiki:it:Velatura', at: 1, how: 'link', from: 'treccani:enciclopedia/prova-img' },
  { page: 'wiki:it:Velatura', at: 120, how: 'typed' },
  { page: 'wiki:it:Velatura', at: 240, how: 'typed' },
  { page: 'wiki:en:Sail_plan', at: 300, how: 'typed' },
  { page: 'treccani:enciclopedia/velatura', at: 360, how: 'typed' },
];

export interface PanelFill {
  fill(): Promise<{ pages: number; visits: number }>;
}

async function fill(): Promise<{ pages: number; visits: number }> {
  const visits: Visit[] = VISITS.map(({ page, at, how = 'typed', from }) => {
    const visit: Visit = { page, time: T0 + at * MINUTE, how, source: 'live' };
    if (from !== undefined) visit.from = from;
    return visit;
  });
  SPECS.forEach((spec, i) => {
    if (!visits.some((visit) => visit.page === spec.key)) visits.push({ page: spec.key, time: T0 - (i + 1) * 60 * MINUTE, how: 'typed', source: 'live' });
  });
  const pages: Page[] = SPECS.map((spec) => {
    const times = visits.filter((visit) => visit.page === spec.key).map((visit) => visit.time);
    const page: Page = { key: spec.key, site: siteOf(spec.key), kind: 'article', url: spec.url, title: spec.title, firstVisit: Math.min(...times), lastVisit: Math.max(...times), visitCount: times.length };
    if (spec.lang !== undefined) page.lang = spec.lang;
    return page;
  });
  const facts: Facts[] = SPECS.map((spec) => {
    const record: Facts = {
      key: spec.key,
      rawTopics: spec.rawTopics ?? {},
      categories: [],
      tags: spec.tags ?? [],
      concepts: spec.concepts ?? [],
      linkHashes: sortedHashes((spec.links ?? []).map(keyHash)),
      titleHashes: sortedHashes([keyHash(spec.key)]),
      status: 'done',
      fetchedAt: T0,
      version: 1,
    };
    if (spec.qid !== undefined) record.qid = spec.qid;
    return record;
  });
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

(globalThis as unknown as { panelFill: PanelFill }).panelFill = { fill };
