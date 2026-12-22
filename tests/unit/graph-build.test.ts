// The subject graph (BRIEF.md section 10, PLAN.md task 4.1), on small archives made by hand: one
// subject per Wikidata item, every edge type with its weight and the data of its reason, inferred
// trails, pruning that keeps a hub to its share, the caps, the filters, and the same graph from
// the same archive in any insertion order (PLAN.md section 2, invariants 2, 5 and 6).

import { describe, expect, it } from 'vitest';
import { keyHash, titleHash } from '../../src/core/hash';
import type { Alias, Archive, Facts, Page, PageKind, SiteId, Visit, VisitHow } from '../../src/core/types';
import { buildGraph, type EdgeType, type GraphBuild, type GraphEdge } from '../../src/graph/build';
import { GRAPH_PARAMS } from '../../src/graph/params';
import { Random, archivePreset } from '../fixtures/archive';

const T0 = Date.UTC(2026, 0, 12, 9, 0, 0);
const MINUTE = 60_000;
const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------
// Archives by hand

interface PageSpec {
  key: string;
  title?: string;
  kind?: PageKind;
  qid?: string;
  /** Keys of the pages it links to: their key hash is in its `linkHashes`. */
  links?: string[];
  /** More link hashes, as they are. */
  linkHashes?: number[];
  /** More title hashes besides its key's, such as a redirect's. */
  titles?: number[];
  tags?: string[];
  concepts?: string[];
  /** A page enrichment has not reached: no facts at all. */
  noFacts?: boolean;
  /** Version 1's visit count. */
  v1Visits?: number;
}

interface VisitSpec {
  page: string;
  /** Minutes after T0. */
  at: number;
  how?: VisitHow;
  from?: string;
}

function siteOf(key: string): SiteId {
  if (key.startsWith('wiki:')) return 'wikipedia';
  if (key.startsWith('treccani:')) return 'treccani';
  if (key.startsWith('ilpost:')) return 'ilpost';
  return 'custom';
}

/**
 * An archive of `pages` and `visits`. A page with no visit listed gets one typed visit days
 * before T0, so that it is in the build without taking part in any trail.
 */
function archiveOf(pages: readonly PageSpec[], visits: readonly VisitSpec[] = [], aliases: Alias[] = []): Archive {
  const records: Visit[] = visits.map((spec) => {
    const visit: Visit = { page: spec.page, time: T0 + spec.at * MINUTE, how: spec.how ?? 'link', source: 'live' };
    if (spec.from !== undefined) visit.from = spec.from;
    return visit;
  });
  pages.forEach((spec, index) => {
    if (!records.some((visit) => visit.page === spec.key)) records.push({ page: spec.key, time: T0 - (index + 1) * DAY, how: 'typed', source: 'live' });
  });
  const archivePages: Page[] = [];
  const facts: Facts[] = [];
  for (const spec of pages) {
    const times = records.filter((visit) => visit.page === spec.key).map((visit) => visit.time);
    const page: Page = {
      key: spec.key,
      site: siteOf(spec.key),
      kind: spec.kind ?? 'article',
      url: `https://example.org/${encodeURIComponent(spec.key)}`,
      title: spec.title ?? spec.key.slice(spec.key.lastIndexOf(':') + 1),
      firstVisit: Math.min(...times),
      lastVisit: Math.max(...times),
      visitCount: times.length,
    };
    if (spec.v1Visits !== undefined) page.v1Visits = spec.v1Visits;
    archivePages.push(page);
    if (spec.noFacts === true) continue;
    const record: Facts = {
      key: spec.key,
      rawTopics: {},
      categories: [],
      tags: spec.tags ?? [],
      concepts: spec.concepts ?? [],
      linkHashes: Float64Array.from([...(spec.links ?? []).map(keyHash), ...(spec.linkHashes ?? [])]),
      titleHashes: Float64Array.from([keyHash(spec.key), ...(spec.titles ?? [])]),
      status: 'done',
      fetchedAt: T0,
      version: 1,
    };
    if (spec.qid !== undefined) record.qid = spec.qid;
    facts.push(record);
  }
  return { pages: archivePages, visits: records, aliases, facts, overrides: [], removed: [], reading: [] };
}

function edgesOf(graph: GraphBuild, type: EdgeType): GraphEdge[] {
  return graph.edges.filter((edge) => edge.type === type);
}

function edge(graph: GraphBuild, type: EdgeType, source: string, target: string): GraphEdge | undefined {
  return graph.edges.find((e) => e.type === type && e.source === source && e.target === target);
}

/** BRIEF.md section 10's weight of a `link` edge, written out again so that a changed constant shows. */
function linkWeight(both: boolean, dA: number, dB: number): number {
  return (both ? 1.6 : 1) / Math.sqrt(Math.log(2 + dA) * Math.log(2 + dB));
}

// ---------------------------------------------------------------------------------------------

describe('subjects', () => {
  const archive = archiveOf(
    [
      { key: 'wiki:it:Entropia', qid: 'Q11' },
      { key: 'wiki:en:Entropy', qid: 'Q11' },
      { key: 'treccani:enciclopedia/entropia', qid: 'Q11', title: 'entropia' },
      { key: 'wiki:it:Roma', qid: 'Q220' },
      { key: 'wiki:en:Roma', noFacts: true },
      { key: 'wiki:it:Termodinamica' },
      { key: 'wiki:it:Speciale:Ricerca', kind: 'other' },
      { key: 'ilpost:2026/01/10/vecchio', v1Visits: 7 },
    ],
    [
      { page: 'wiki:en:Entropy', at: 0, how: 'typed' },
      { page: 'wiki:en:Entropy', at: 60, how: 'typed' },
      { page: 'wiki:en:Entropy', at: 120, how: 'typed' },
      { page: 'wiki:it:Entropia', at: 180, how: 'typed' },
      { page: 'treccani:enciclopedia/entropia', at: 240, how: 'typed' },
      { page: 'treccani:enciclopedia/entropia', at: 300, how: 'typed' },
    ],
  );
  const graph = buildGraph(archive);

  it('makes the pages of one Wikidata item, on any site and in any language, one node', () => {
    const node = graph.nodes.find((n) => n.id === 'Q11');
    expect(node).toEqual({
      id: 'Q11',
      qid: 'Q11',
      label: 'Entropy',
      pages: ['wiki:en:Entropy', 'treccani:enciclopedia/entropia', 'wiki:it:Entropia'],
      sites: ['treccani', 'wikipedia'],
      visits: 6,
      firstVisit: T0,
      lastVisit: T0 + 300 * MINUTE,
    });
  });

  it('keeps a page without a qid as its own node, and the same title in two languages apart', () => {
    expect(graph.nodes.map((n) => n.id)).toEqual(['Q11', 'Q220', 'ilpost:2026/01/10/vecchio', 'wiki:en:Roma', 'wiki:it:Termodinamica']);
    const roma = graph.nodes.find((n) => n.id === 'wiki:en:Roma');
    expect(roma?.pages).toEqual(['wiki:en:Roma']);
    expect(roma?.qid).toBeUndefined();
  });

  it('leaves out pages that are not articles, and counts them', () => {
    expect(graph.nodes.flatMap((n) => n.pages)).not.toContain('wiki:it:Speciale:Ricerca');
    expect(graph.counts.otherPages).toBe(1);
    expect(graph.counts.subjects).toBe(5);
    expect(graph.counts.shownSubjects).toBe(5);
  });

  it("labels a subject with its site's own title when enrichment read one, and counts version 1's visits", () => {
    const treccani = buildGraph(archiveOf([{ key: 'treccani:enciclopedia/entropia', qid: 'Q11', title: 'entropia' }]));
    expect(treccani.nodes[0]?.label).toBe('entropia');
    const withTitle = archiveOf([{ key: 'treccani:enciclopedia/entropia', qid: 'Q11' }]);
    const facts = withTitle.facts[0];
    if (facts) facts.title = 'Entropia';
    expect(buildGraph(withTitle).nodes[0]?.label).toBe('Entropia');
    expect(graph.nodes.find((n) => n.id === 'ilpost:2026/01/10/vecchio')?.visits).toBe(7);
  });

  it("labels a Wikipedia article with its own title, not with the tab's title of a view of it", () => {
    const viewer = buildGraph(archiveOf([{ key: 'wiki:en:Nighthawks (Hopper)', title: 'Roger Brown - Puerto Rican Wedding - Nighthawks (Hopper)' }]));
    expect(viewer.nodes[0]?.label).toBe('Nighthawks (Hopper)');
    const diff = buildGraph(archiveOf([{ key: 'wiki:it:Continuità uniforme', title: 'Continuità uniforme: differenze tra le versioni' }]));
    expect(diff.nodes[0]?.label).toBe('Continuità uniforme');
    const underscored = buildGraph(archiveOf([{ key: 'wiki:en:Sail_plan', title: 'Sail plan - Wikipedia' }]));
    expect(underscored.nodes[0]?.label).toBe('Sail plan');
  });

  it("drops Treccani's section names from a tab's title kept before they were removed", () => {
    const graph = buildGraph(
      archiveOf([
        { key: 'treccani:enciclopedia/back-to-back-loan', title: 'Back to back loan - Enciclopedia', noFacts: true },
        { key: 'treccani:vocabolario/plateau', title: 'Plateau - Significato ed etimologia - Vocabolario', noFacts: true },
      ]),
    );
    expect(graph.nodes.map((n) => n.label).sort()).toEqual(['Back to back loan', 'Plateau']);
  });
});

describe('trail edges', () => {
  const pages: PageSpec[] = [
    { key: 'wiki:it:Alfa' },
    { key: 'wiki:it:Beta' },
    { key: 'wiki:it:Gamma', qid: 'Q3' },
    { key: 'wiki:en:Gamma', qid: 'Q3' },
  ];

  it('goes from the origin to the page, weighs 1 + ln(times) and says how many times', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:it:Beta', at: 0, from: 'wiki:it:Alfa' },
      { page: 'wiki:it:Beta', at: 60, from: 'wiki:it:Alfa' },
      { page: 'wiki:it:Beta', at: 120, from: 'wiki:it:Alfa', how: 'newtab' },
      { page: 'wiki:it:Alfa', at: 180, from: 'wiki:it:Beta' },
    ]));
    expect(edge(graph, 'trail', 'wiki:it:Alfa', 'wiki:it:Beta')).toEqual({
      type: 'trail', source: 'wiki:it:Alfa', target: 'wiki:it:Beta', weight: 1 + Math.log(3), reason: { times: 3, inferred: 0 },
    });
    // The way back is its own edge.
    expect(edge(graph, 'trail', 'wiki:it:Beta', 'wiki:it:Alfa')).toMatchObject({ weight: 1, reason: { times: 1, inferred: 0 } });
    expect(edgesOf(graph, 'trail')).toHaveLength(2);
  });

  it('joins subjects, not pages: two pages of one subject draw no trail, and an alias resolves', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:en:Gamma', at: 0, from: 'wiki:it:Gamma' },
      { page: 'wiki:en:Gamma', at: 10, from: 'wiki:it:Alpha (lettera)' },
    ], [{ alias: 'wiki:it:Alpha (lettera)', key: 'wiki:it:Alfa' }]));
    expect(edgesOf(graph, 'trail')).toEqual([
      { type: 'trail', source: 'wiki:it:Alfa', target: 'Q3', weight: 1, reason: { times: 1, inferred: 0 } },
    ]);
  });
});

describe('inferred trails', () => {
  const pages: PageSpec[] = [
    { key: 'wiki:it:Alfa', links: ['wiki:it:Delta'] },
    { key: 'wiki:it:Beta', links: ['wiki:it:Delta'] },
    { key: 'wiki:it:Gamma' },
    { key: 'wiki:it:Delta' },
    { key: 'wiki:it:Ricerca', kind: 'other' },
  ];

  it('gives a followed link with no origin the most recent page within 30 minutes that links to it, at half weight', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:it:Alfa', at: 0, how: 'typed' },
      { page: 'wiki:it:Beta', at: 10, how: 'typed' },
      // The most recent page before Delta, but it does not link to it.
      { page: 'wiki:it:Gamma', at: 20, how: 'typed' },
      { page: 'wiki:it:Delta', at: 25, how: 'newtab' },
    ]));
    expect(edgesOf(graph, 'trail')).toEqual([
      { type: 'trail', source: 'wiki:it:Beta', target: 'wiki:it:Delta', weight: 0.5, reason: { times: 0, inferred: 1 } },
    ]);
  });

  it('infers from a link in history or Takeout too, and not from a page visited more than 30 minutes before', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:it:Alfa', at: 0, how: 'typed' },
      { page: 'wiki:it:Delta', at: 30, how: 'link' },
      { page: 'wiki:it:Beta', at: 100, how: 'typed' },
      { page: 'wiki:it:Delta', at: 131, how: 'link' },
    ]));
    expect(edgesOf(graph, 'trail')).toEqual([
      { type: 'trail', source: 'wiki:it:Alfa', target: 'wiki:it:Delta', weight: 0.5, reason: { times: 0, inferred: 1 } },
    ]);
  });

  it('infers nothing for a typed visit, nor for one whose recorded origin is outside the graph', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:it:Alfa', at: 0, how: 'typed' },
      { page: 'wiki:it:Delta', at: 5, how: 'typed' },
      { page: 'wiki:it:Ricerca', at: 6, how: 'typed' },
      { page: 'wiki:it:Delta', at: 7, how: 'link', from: 'wiki:it:Ricerca' },
    ]));
    expect(edgesOf(graph, 'trail')).toEqual([]);
  });

  it('counts inferred trips beside recorded ones, and an edge with a recorded trip is not halved', () => {
    const graph = buildGraph(archiveOf(pages, [
      { page: 'wiki:it:Alfa', at: 0, how: 'typed' },
      { page: 'wiki:it:Delta', at: 1, how: 'link', from: 'wiki:it:Alfa' },
      { page: 'wiki:it:Alfa', at: 60, how: 'typed' },
      { page: 'wiki:it:Delta', at: 61, how: 'newtab' },
      { page: 'wiki:it:Alfa', at: 120, how: 'typed' },
      { page: 'wiki:it:Delta', at: 121, how: 'newtab' },
    ]));
    expect(edgesOf(graph, 'trail')).toEqual([
      { type: 'trail', source: 'wiki:it:Alfa', target: 'wiki:it:Delta', weight: 1 + Math.log(3), reason: { times: 1, inferred: 2 } },
    ]);
  });

  it('takes the 30 minutes from the parameters', () => {
    const archive = archiveOf(pages, [
      { page: 'wiki:it:Alfa', at: 0, how: 'typed' },
      { page: 'wiki:it:Delta', at: 20, how: 'newtab' },
    ]);
    expect(edgesOf(buildGraph(archive), 'trail')).toHaveLength(1);
    expect(edgesOf(buildGraph(archive, {}, { ...GRAPH_PARAMS, inferWindowMs: 10 * MINUTE }), 'trail')).toHaveLength(0);
  });
});

describe('link edges', () => {
  it('finds links through title hashes, redirects included, and divides by the degree of both ends', () => {
    const redirect = titleHash('it', 'Entropía');
    const graph = buildGraph(archiveOf([
      // Alfa links one way to Beta and, through a redirect, to Entropia.
      { key: 'wiki:it:Alfa', links: ['wiki:it:Beta'], linkHashes: [redirect, titleHash('it', 'Nessuna pagina visitata')] },
      { key: 'wiki:it:Beta' },
      { key: 'wiki:it:Entropia', titles: [redirect], links: ['wiki:it:Zeta'] },
      // Zeta and Entropia link to each other; Zeta's id sorts after Entropia's.
      { key: 'wiki:it:Zeta', links: ['wiki:it:Entropia'] },
    ]));
    // Degrees inside the archive: Alfa 2, Beta 1, Entropia 2, Zeta 1.
    expect(edgesOf(graph, 'link')).toEqual([
      { type: 'link', source: 'wiki:it:Alfa', target: 'wiki:it:Beta', weight: linkWeight(false, 2, 1), reason: { both: false } },
      { type: 'link', source: 'wiki:it:Alfa', target: 'wiki:it:Entropia', weight: linkWeight(false, 2, 2), reason: { both: false } },
      { type: 'link', source: 'wiki:it:Entropia', target: 'wiki:it:Zeta', weight: linkWeight(true, 2, 1), reason: { both: true } },
    ]);
  });

  it('points a one-way link from the page that links, whichever id sorts first', () => {
    const graph = buildGraph(archiveOf([{ key: 'wiki:it:Zeta', links: ['wiki:it:Alfa'] }, { key: 'wiki:it:Alfa' }]));
    expect(edgesOf(graph, 'link')).toEqual([
      { type: 'link', source: 'wiki:it:Zeta', target: 'wiki:it:Alfa', weight: linkWeight(false, 1, 1), reason: { both: false } },
    ]);
  });

  it('joins subjects: links between pages of two subjects are one edge, links inside a subject none', () => {
    const graph = buildGraph(archiveOf([
      { key: 'wiki:it:Dante Alighieri', qid: 'Q1067', links: ['wiki:it:Firenze'] },
      { key: 'wiki:en:Dante Alighieri', qid: 'Q1067', links: ['wiki:en:Florence', 'wiki:en:Dante Alighieri'] },
      { key: 'wiki:it:Firenze', qid: 'Q2044', links: ['wiki:it:Dante Alighieri'] },
      { key: 'wiki:en:Florence', qid: 'Q2044' },
    ]));
    expect(edgesOf(graph, 'link')).toEqual([
      { type: 'link', source: 'Q1067', target: 'Q2044', weight: linkWeight(true, 1, 1), reason: { both: true } },
    ]);
  });
});

describe('about edges', () => {
  it('joins an Il Post article to the subject its tag is, weighing 1.2 / ln(2 + articles with that tag)', () => {
    const graph = buildGraph(archiveOf([
      { key: 'wiki:it:Ucraina', qid: 'Q212' },
      { key: 'wiki:en:Ukraine', qid: 'Q212' },
      { key: 'wiki:it:Kiev', qid: 'Q1899' },
      { key: 'ilpost:2026/01/05/kiev-inverno', tags: ['Ucraina', 'Kiev'], concepts: ['Q212', 'Q1899'] },
      { key: 'ilpost:2026/01/07/grano', tags: ['Ucraina'], concepts: ['Q212'] },
      // A tag matched to an item nobody has read about draws nothing.
      { key: 'ilpost:2026/01/08/borsa', tags: ['Borsa'], concepts: ['Q178'] },
    ]));
    expect(edgesOf(graph, 'about')).toEqual([
      { type: 'about', source: 'ilpost:2026/01/05/kiev-inverno', target: 'Q1899', weight: 1.2 / Math.log(3), reason: { qid: 'Q1899', articles: 1 } },
      { type: 'about', source: 'ilpost:2026/01/05/kiev-inverno', target: 'Q212', weight: 1.2 / Math.log(4), reason: { qid: 'Q212', articles: 2 } },
      { type: 'about', source: 'ilpost:2026/01/07/grano', target: 'Q212', weight: 1.2 / Math.log(4), reason: { qid: 'Q212', articles: 2 } },
    ]);
  });
});

describe('shared edges', () => {
  /** `count` Il Post articles with a tag of their own each, so that N is what a test needs. */
  function fillers(count: number): PageSpec[] {
    return Array.from({ length: count }, (_, i) => ({ key: `ilpost:2025/03/01/riempitivo-${String(i).padStart(4, '0')}`, tags: [`solo ${String(i)}`] }));
  }

  it('sums ln(N/df) / ln(N) over uncommon shared tags and keeps pairs from 0.6 up', () => {
    const n = 1200;
    const pages: PageSpec[] = [
      { key: 'ilpost:2026/01/01/a', tags: ['Rara'] },
      { key: 'ilpost:2026/01/01/b', tags: ['rara '] },
      // Two tags on 40 subjects each: one alone weighs under 0.6, both together over.
      { key: 'ilpost:2026/01/01/e', tags: ['media', 'media due'] },
      { key: 'ilpost:2026/01/01/f', tags: ['media', 'media due'] },
      ...Array.from({ length: 38 }, (_, i) => ({ key: `ilpost:2026/01/02/m-${String(i).padStart(2, '0')}`, tags: ['media', 'media due'].slice(i % 2, i % 2 + 1) })),
      ...Array.from({ length: 38 }, (_, i) => ({ key: `ilpost:2026/01/03/m-${String(i).padStart(2, '0')}`, tags: ['media', 'media due'].slice(1 - (i % 2), 2 - (i % 2)) })),
    ];
    const graph = buildGraph(archiveOf([...pages, ...fillers(n - pages.length)]));
    const shared = edgesOf(graph, 'shared');
    expect(shared).toEqual([
      { type: 'shared', source: 'ilpost:2026/01/01/a', target: 'ilpost:2026/01/01/b', weight: Math.log(n / 2) / Math.log(n), reason: { tags: ['rara'] } },
      { type: 'shared', source: 'ilpost:2026/01/01/e', target: 'ilpost:2026/01/01/f', weight: 2 * (Math.log(n / 40) / Math.log(n)), reason: { tags: ['media', 'media due'] } },
    ]);
    expect(Math.log(n / 40) / Math.log(n)).toBeLessThan(0.6);
  });

  it('ignores a tag on more than 50 subjects, even under 5 % of them', () => {
    const n = 1200;
    const pages: PageSpec[] = [
      { key: 'ilpost:2026/01/01/c', tags: ['cinquantuno', 'media'] },
      { key: 'ilpost:2026/01/01/d', tags: ['cinquantuno', 'media'] },
      ...Array.from({ length: 49 }, (_, i) => ({ key: `ilpost:2026/01/04/c-${String(i).padStart(2, '0')}`, tags: ['cinquantuno'] })),
      ...Array.from({ length: 38 }, (_, i) => ({ key: `ilpost:2026/01/05/m-${String(i).padStart(2, '0')}`, tags: ['media'] })),
    ];
    const graph = buildGraph(archiveOf([...pages, ...fillers(n - pages.length)]));
    // Counted, "cinquantuno" (51 subjects, under the 60 that are 5 %) would lift c and d over 0.6.
    expect(Math.log(n / 51) / Math.log(n) + Math.log(n / 40) / Math.log(n)).toBeGreaterThan(0.6);
    expect(edgesOf(graph, 'shared')).toEqual([]);
  });

  it('ignores a tag on more than 5 % of the subjects that have tags', () => {
    const n = 42;
    const pages: PageSpec[] = [
      { key: 'ilpost:2026/01/01/x', tags: ['doppia'] },
      { key: 'ilpost:2026/01/01/y', tags: ['doppia'] },
      { key: 'ilpost:2026/01/01/p', tags: ['tripla'] },
      { key: 'ilpost:2026/01/01/q', tags: ['tripla'] },
      { key: 'ilpost:2026/01/01/r', tags: ['tripla'] },
    ];
    const graph = buildGraph(archiveOf([...pages, ...fillers(n - pages.length), { key: 'wiki:it:Senza etichette' }]));
    // 2 of 42 is under 5 %, 3 is over; the page without tags is not counted in N.
    expect(edgesOf(graph, 'shared')).toEqual([
      { type: 'shared', source: 'ilpost:2026/01/01/x', target: 'ilpost:2026/01/01/y', weight: Math.log(n / 2) / Math.log(n), reason: { tags: ['doppia'] } },
    ]);
  });
});

describe('pruning', () => {
  /** 15 groups of 7 pages, each linking one way to the next three of its group, and every page to the hub. */
  function hubArchive(): Archive {
    const hub = 'wiki:it:Italia';
    const name = (g: number, i: number): string => `wiki:it:Pagina ${String(g).padStart(2, '0')}-${String(i)}`;
    const pages: PageSpec[] = [{ key: hub }];
    for (let g = 0; g < 15; g++) {
      for (let i = 0; i < 7; i++) pages.push({ key: name(g, i), links: [name(g, (i + 1) % 7), name(g, (i + 2) % 7), name(g, (i + 3) % 7), hub] });
    }
    return archiveOf(pages);
  }

  it('keeps a hub linked from everywhere to its share: the heaviest 6 of its own, like any subject', () => {
    const graph = buildGraph(hubArchive());
    const touchesHub = (e: GraphEdge): boolean => e.source === 'wiki:it:Italia' || e.target === 'wiki:it:Italia';
    expect(graph.counts.edgesFound.link).toBe(105 + 15 * 7 * 3);
    const links = edgesOf(graph, 'link');
    expect(links.filter(touchesHub)).toHaveLength(6);
    // Every page keeps the six links of its group, which weigh more than its link to the hub.
    expect(links.filter((e) => !touchesHub(e))).toHaveLength(15 * 7 * 3);
    expect(graph.counts.edgesPruned.link).toBe(105 - 6);
    expect(linkWeight(false, 7, 106 - 1)).toBeLessThan(linkWeight(false, 7, 7));
  });

  it('keeps every trail and about edge, however many a subject has', () => {
    const sources = Array.from({ length: 9 }, (_, i) => `wiki:it:Fonte ${String(i)}`);
    const articles = Array.from({ length: 9 }, (_, i) => `ilpost:2026/01/0${String(i + 1)}/articolo`);
    const graph = buildGraph(archiveOf(
      [{ key: 'wiki:it:Centro', qid: 'Q500' }, ...sources.map((key) => ({ key })), ...articles.map((key) => ({ key, concepts: ['Q500'] }))],
      sources.map((from, i) => ({ page: 'wiki:it:Centro', at: i * 60, from })),
    ));
    expect(edgesOf(graph, 'trail')).toHaveLength(9);
    expect(edgesOf(graph, 'about')).toHaveLength(9);
    expect(graph.counts.edgesPruned).toEqual({ trail: 0, link: 0, about: 0, shared: 0 });
  });
});

describe('caps', () => {
  // Ids in the opposite order to the ranking: the most visited sorts last, the oldest first.
  const archive = archiveOf(
    [
      { key: 'wiki:it:Zeta', links: ['wiki:it:Recente', 'wiki:it:Antico'] },
      { key: 'wiki:it:Recente', links: ['wiki:it:Antico'] },
      { key: 'wiki:it:Antico' },
    ],
    [
      ...[0, 1, 2, 3, 4].map((at) => ({ page: 'wiki:it:Zeta', at: at * 60, how: 'typed' as const })),
      { page: 'wiki:it:Antico', at: 10, how: 'typed' },
      { page: 'wiki:it:Antico', at: 20, how: 'typed' },
      { page: 'wiki:it:Recente', at: 500, how: 'typed' },
      { page: 'wiki:it:Recente', at: 510, how: 'typed' },
    ],
  );

  it('shows the most visited subjects, then the most recent, and counts the rest and their edges', () => {
    const graph = buildGraph(archive, {}, { ...GRAPH_PARAMS, maxNodes: 2 });
    expect(graph.nodes.map((n) => n.id)).toEqual(['wiki:it:Recente', 'wiki:it:Zeta']);
    expect(graph.counts).toMatchObject({ subjects: 3, shownSubjects: 2 });
    expect(graph.counts.edgesFound.link).toBe(3);
    expect(graph.counts.edgesOfHiddenSubjects.link).toBe(2);
    expect(graph.edges.map((e) => [e.source, e.target])).toEqual([['wiki:it:Zeta', 'wiki:it:Recente']]);
  });

  it('shows the heaviest edges, and counts the rest', () => {
    const heavy = archiveOf(
      [{ key: 'wiki:it:Alfa', links: ['wiki:it:Beta'] }, { key: 'wiki:it:Beta', links: ['wiki:it:Alfa', 'wiki:it:Gamma'] }, { key: 'wiki:it:Gamma' }],
    );
    const graph = buildGraph(heavy, {}, { ...GRAPH_PARAMS, maxEdges: 1 });
    // Alfa and Beta link both ways (1.6), Beta to Gamma one way (1).
    expect(graph.edges).toEqual([
      { type: 'link', source: 'wiki:it:Alfa', target: 'wiki:it:Beta', weight: linkWeight(true, 1, 2), reason: { both: true } },
    ]);
    expect(graph.counts.edgesOverCap.link).toBe(1);
    expect(graph.counts.edgesShown.link).toBe(1);
  });
});

describe('filters', () => {
  const archive = archiveOf(
    [
      { key: 'wiki:it:Entropia', qid: 'Q11', links: ['wiki:it:Calore'] },
      { key: 'treccani:enciclopedia/entropia', qid: 'Q11' },
      { key: 'wiki:it:Calore', links: ['wiki:it:Entropia'] },
      { key: 'ilpost:2026/01/01/clima', concepts: ['Q11'] },
    ],
    [
      { page: 'wiki:it:Entropia', at: 0, how: 'typed' },
      { page: 'wiki:it:Calore', at: 5, from: 'wiki:it:Entropia' },
      { page: 'treccani:enciclopedia/entropia', at: 10 * 24 * 60, how: 'typed' },
      { page: 'wiki:it:Entropia', at: 10 * 24 * 60 + 5, how: 'typed' },
      { page: 'ilpost:2026/01/01/clima', at: 20 * 24 * 60, how: 'typed' },
    ],
  );

  it('limits visits, pages and their trails to the period', () => {
    const graph = buildGraph(archive, { from: T0 + 9 * DAY, to: T0 + 11 * DAY });
    expect(graph.nodes).toEqual([
      expect.objectContaining({ id: 'Q11', visits: 2, firstVisit: T0 + 10 * DAY, lastVisit: T0 + 10 * DAY + 5 * MINUTE }),
    ]);
    expect(graph.edges).toEqual([]);
    const first = buildGraph(archive, { to: T0 + DAY });
    expect(first.nodes.map((n) => [n.id, n.visits])).toEqual([['Q11', 1], ['wiki:it:Calore', 1]]);
    expect(edgesOf(first, 'trail')).toHaveLength(1);
  });

  it('limits pages to the sites chosen', () => {
    const graph = buildGraph(archive, { sites: ['treccani', 'ilpost'] });
    expect(graph.nodes.map((n) => [n.id, n.pages])).toEqual([['Q11', ['treccani:enciclopedia/entropia']], ['ilpost:2026/01/01/clima', ['ilpost:2026/01/01/clima']]]);
    expect(graph.edges.map((e) => e.type)).toEqual(['about']);
  });

  it('limits edges to the types chosen', () => {
    expect(new Set(buildGraph(archive).edges.map((e) => e.type))).toEqual(new Set(['trail', 'link', 'about']));
    expect(buildGraph(archive, { edgeTypes: ['link'] }).edges.map((e) => e.type)).toEqual(['link']);
  });
});

describe('the same archive gives the same graph', () => {
  function shuffled(archive: Archive, seed: number): Archive {
    const rng = new Random(seed);
    const facts = archive.facts.map((f) => ({
      ...f,
      tags: rng.shuffle([...f.tags]),
      concepts: rng.shuffle([...f.concepts]),
      linkHashes: Float64Array.from(rng.shuffle([...f.linkHashes])),
      titleHashes: Float64Array.from(rng.shuffle([...f.titleHashes])),
    }));
    return {
      ...archive,
      pages: rng.shuffle([...archive.pages]),
      visits: rng.shuffle(archive.visits.map((v) => ({ ...v }))),
      aliases: rng.shuffle([...archive.aliases]),
      facts: rng.shuffle(facts),
    };
  }

  let medium: { archive: Archive; graph: GraphBuild } | undefined;
  function mediumGraph(): { archive: Archive; graph: GraphBuild } {
    if (medium === undefined) {
      const { archive } = archivePreset('medium');
      medium = { archive, graph: buildGraph(archive) };
    }
    return medium;
  }

  it('in any insertion order, on the medium preset', () => {
    const { archive, graph } = mediumGraph();
    expect(graph.edges.length).toBeGreaterThan(1000);
    for (const seed of [1, 2]) expect(buildGraph(shuffled(archive, seed))).toStrictEqual(graph);
  });

  it('gives every edge two subjects of the graph, a finite positive weight and a reason', () => {
    const { graph } = mediumGraph();
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const e of graph.edges) {
      expect(ids.has(e.source) && ids.has(e.target) && e.source !== e.target).toBe(true);
      expect(Number.isFinite(e.weight) && e.weight > 0).toBe(true);
      expect(e.reason).toBeDefined();
    }
    for (const type of ['trail', 'link', 'about', 'shared'] as const) expect(graph.counts.edgesShown[type]).toBeGreaterThan(0);
  });
});
