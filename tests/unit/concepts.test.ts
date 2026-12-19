// `concept` (src/enrich/concepts.ts): Treccani headwords and Il Post tags matched to Wikidata items
// through it.wikipedia, exactly or not at all (BRIEF.md section 8, "Concept matching"). The
// answers are invented, from a small fake of the API, and from the bench's fixture sites when the
// step runs in the queue with the `treccani` and `ilpost` steps.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { runSlice, type Clock, type Send } from '../../src/background/queue';
import { identifyPage } from '../../src/core/keys';
import type { Facts, Job } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import { concept, CONCEPT_HOST, CONCEPT_VERSION, conceptMeta, spellings } from '../../src/enrich/concepts';
import type { EnrichRequest, HttpResult } from '../../src/enrich/http';
import { ilPost } from '../../src/enrich/ilpost';
import { STEPS, type JobOutcome, type Step, type StepContext } from '../../src/enrich/steps';
import { treccani, TRECCANI_VERSION } from '../../src/enrich/treccani';
import { emptyFacts } from '../../src/enrich/wikipedia';
import { sites, type FixtureResponse } from '../fixtures/sites/index';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `concepts-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

const DANTE_ENTRY = 'treccani:enciclopedia/dante-alighieri';
const DANTE_SLUG_ENTRY = 'treccani:enciclopedia/dante-alighieri_(enciclopedia-dantesca)';
const ARTICLE = 'ilpost:2026/05/02/un-articolo-di-prova';
const OTHER_ARTICLE = 'ilpost:2026/05/03/un-altro-articolo-di-prova';

function job(of: string): Job {
  return { key: of, step: 'concept', state: 'waiting', attempts: 0, notBefore: 0, host: CONCEPT_HOST, lastVisit: T0, version: 0 };
}

/** What the site's own step would have saved: a headword, tags. */
function readFacts(of: string, fields: Partial<Facts>): Facts {
  return { ...emptyFacts(of), version: 1, ...fields };
}

async function saveFacts(db: ArchiveDb, ...facts: Facts[]): Promise<void> {
  await write(db, ['facts'], async (tx) => {
    for (const record of facts) await tx.objectStore('facts').put(record);
  });
}

async function factsOf(db: ArchiveDb, of: string): Promise<Facts | undefined> {
  return read(db, ['facts'], (tx) => tx.objectStore('facts').get(of));
}

// ---- A fake of it.wikipedia's API ----

interface FakePage {
  qid?: string;
  disambiguation?: boolean;
  /** A redirect to this title. */
  to?: string;
}

/** MediaWiki on it.wikipedia: the first letter of a title is upper case. */
function normalize(title: string): string {
  return title.charAt(0).toUpperCase() + title.slice(1);
}

function titlesOf(url: string): string[] {
  return new URL(url).searchParams.get('titles')?.split('|') ?? [];
}

/** Answers `prop=pageprops` calls about `wiki`'s pages as the real API does (`formatversion=2`). */
function fakeWiki(wiki: Readonly<Record<string, FakePage>>, leaveOut: readonly string[] = []): (url: string) => HttpResult {
  return (url) => {
    const titles = titlesOf(url);
    if (titles.length > 50) throw new Error(`${String(titles.length)} titles in one call`);
    const normalized: { from: string; to: string }[] = [];
    const redirects: { from: string; to: string }[] = [];
    const pages: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    const follow = new URL(url).searchParams.get('redirects') === '1';
    for (const asked of titles) {
      let title = normalize(asked);
      if (title !== asked) normalized.push({ from: asked, to: title });
      const target = follow ? wiki[title]?.to : undefined;
      if (target !== undefined) {
        redirects.push({ from: title, to: target });
        title = target;
      }
      if (seen.has(title) || leaveOut.includes(title)) continue;
      seen.add(title);
      const page = wiki[title];
      if (page === undefined) {
        pages.push({ ns: 0, title, missing: true });
        continue;
      }
      const pageprops: Record<string, string> = {};
      if (page.disambiguation === true) pageprops['disambiguation'] = '';
      if (page.qid !== undefined) pageprops['wikibase_item'] = page.qid;
      pages.push({ pageid: 1000 + pages.length, ns: 0, title, ...(Object.keys(pageprops).length > 0 ? { pageprops } : {}) });
    }
    const query: Record<string, unknown> = { pages };
    if (normalized.length > 0) query['normalized'] = normalized;
    if (redirects.length > 0) query['redirects'] = redirects;
    return { kind: 'ok', status: 200, text: JSON.stringify({ batchcomplete: true, query }) };
  };
}

interface Asked {
  urls: string[];
  context: StepContext;
}

function contextFor(db: ArchiveDb, answer: (url: string) => HttpResult): Asked {
  const urls: string[] = [];
  const context: StepContext = {
    db,
    signal: new AbortController().signal,
    now: () => T0 + 10 * MINUTE,
    request(request: EnrichRequest) {
      urls.push(request.url);
      const result = answer(request.url);
      if (result.kind === 'throttled') throw new Error('not in these tests');
      return Promise.resolve(result);
    },
  };
  return { urls, context };
}

async function runJobs(db: ArchiveDb, keys: readonly string[], answer: (url: string) => HttpResult): Promise<{ outcomes: ReadonlyMap<string, JobOutcome>; urls: string[] }> {
  const { urls, context } = contextFor(db, answer);
  const outcomes = await concept.run(keys.map(job), context);
  return { outcomes, urls };
}

const WIKI: Record<string, FakePage> = {
  'Dante Alighieri': { qid: 'Q900000101' },
  Alighieri: { to: 'Dante Alighieri' },
  'Rosa dei venti': { qid: 'Q900000102' },
  'Rosa Dei Venti': { qid: 'Q900000103' },
  ROSA: { qid: 'Q900000104', disambiguation: true },
  Rosa: { qid: 'Q900000105' },
  Mercurio: { qid: 'Q900000106', disambiguation: true },
  'Senza elemento': {},
};

// ---- Tests ----

describe('spellings', () => {
  it('are the text as given, its first letter upper-cased, then every word capitalised, without repeats', () => {
    expect(spellings('rosa dei venti')).toEqual(['rosa dei venti', 'Rosa dei venti', 'Rosa Dei Venti']);
    expect(spellings('DANTE ALIGHIERI')).toEqual(['DANTE ALIGHIERI', 'Dante Alighieri']);
    expect(spellings('  emilia-ROMAGNA ')).toEqual(['emilia-ROMAGNA', 'Emilia-ROMAGNA', 'Emilia-Romagna']);
    expect(spellings('èra glaciale')).toEqual(['èra glaciale', 'Èra glaciale', 'Èra Glaciale']);
  });

  it('read a slug as the words it stands for too, after the slug itself', () => {
    expect(spellings('dante-alighieri')).toEqual([
      'dante-alighieri',
      'Dante-alighieri',
      'Dante-Alighieri',
      'dante alighieri',
      'Dante alighieri',
      'Dante Alighieri',
    ]);
  });

  it('leave out what MediaWiki would refuse as a title', () => {
    expect(spellings('a|b')).toEqual([]);
    expect(spellings('voce [prova]')).toEqual([]);
    expect(spellings('   ')).toEqual([]);
    expect(spellings('x'.repeat(256))).toEqual([]);
  });
});

describe('concept', () => {
  it('is among the queue’s steps, for Treccani entries and Il Post articles on it.wikipedia', () => {
    expect(STEPS).toContain(concept);
    const pageOf = (url: string): Parameters<typeof concept.host>[0] => {
      const identity = identifyPage(url);
      if (identity === null) throw new Error(url);
      return { ...identity, firstVisit: 0, lastVisit: 0, visitCount: 1 };
    };
    expect(concept.host(pageOf('https://www.treccani.it/enciclopedia/entropia/'))).toBe('it.wikipedia.org');
    expect(concept.host(pageOf('https://www.treccani.it/vocabolario/caldo/'))).toBe('it.wikipedia.org');
    expect(concept.host(pageOf('https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/'))).toBe('it.wikipedia.org');
    expect(concept.host(pageOf('https://www.treccani.it/magazine/lingua/articolo.html'))).toBeUndefined();
    expect(concept.host(pageOf('https://www.ilpost.it/tag/biciclette/'))).toBeUndefined();
    expect(concept.host(pageOf('https://it.wikipedia.org/wiki/Entropia'))).toBeUndefined();
  });

  it('tries the spellings in order: the first that is a subject wins', async () => {
    const db = await fresh();
    await saveFacts(
      db,
      readFacts(ARTICLE, { tags: ['rosa dei venti'] }),
      // The text as given is no page; its capitalised words are.
      readFacts(OTHER_ARTICLE, { tags: ['ROSA DEI VENTI'] }),
    );
    const { outcomes, urls } = await runJobs(db, [ARTICLE, OTHER_ARTICLE], fakeWiki(WIKI));
    expect([...outcomes.values()]).toEqual([{ kind: 'saved' }, { kind: 'saved' }]);
    expect(urls).toHaveLength(1);
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000102']);
    expect((await factsOf(db, OTHER_ARTICLE))?.concepts).toEqual(['Q900000103']);
  });

  it('follows a redirect to the article it leads to', async () => {
    const db = await fresh();
    await saveFacts(db, readFacts(ARTICLE, { tags: ['alighieri'] }));
    await runJobs(db, [ARTICLE], fakeWiki(WIKI));
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000101']);
  });

  it('refuses a disambiguation page, and goes on to the next spelling', async () => {
    const db = await fresh();
    await saveFacts(db, readFacts(ARTICLE, { tags: ['ROSA', 'mercurio'] }));
    await runJobs(db, [ARTICLE], fakeWiki(WIKI));
    // `ROSA` is a disambiguation page, `Rosa` an article; `Mercurio` has no other spelling.
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000105']);
    const mercurio = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(conceptMeta('mercurio')));
    expect(mercurio?.value).toEqual({ version: CONCEPT_VERSION });
  });

  it('caches "no match" by text: a text asked once is not asked again', async () => {
    const db = await fresh();
    await saveFacts(db, readFacts(ARTICLE, { tags: ['crisi industria', 'senza elemento', 'rosa'] }));
    const first = await runJobs(db, [ARTICLE], fakeWiki(WIKI));
    expect(first.urls).toHaveLength(1);
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000105']);
    const nothing = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(conceptMeta('crisi industria')));
    expect(nothing?.value).toEqual({ version: CONCEPT_VERSION });

    // Another article with the same tags: everything is known.
    await saveFacts(db, readFacts(OTHER_ARTICLE, { tags: ['senza elemento', 'crisi industria', 'rosa'] }));
    const second = await runJobs(db, [OTHER_ARTICLE], () => {
      throw new Error('asked again');
    });
    expect(second.urls).toEqual([]);
    expect(second.outcomes.get(OTHER_ARTICLE)).toEqual({ kind: 'saved' });
    expect((await factsOf(db, OTHER_ARTICLE))?.concepts).toEqual(['Q900000105']);
  });

  it('ignores what an older version of the step cached', async () => {
    const db = await fresh();
    await write(db, ['meta'], (tx) => tx.objectStore('meta').put({ name: conceptMeta('rosa'), value: { version: CONCEPT_VERSION - 1 } }));
    await saveFacts(db, readFacts(ARTICLE, { tags: ['rosa'] }));
    const { urls } = await runJobs(db, [ARTICLE], fakeWiki(WIKI));
    expect(urls).toHaveLength(1);
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000105']);
  });

  it('gives "DANTE ALIGHIERI" and "dante-alighieri" the same subject', async () => {
    const db = await fresh();
    await saveFacts(
      db,
      readFacts(DANTE_ENTRY, { title: 'DANTE ALIGHIERI' }),
      // An entry without a headword is matched by its address.
      readFacts(DANTE_SLUG_ENTRY, {}),
      readFacts(ARTICLE, { tags: ['dante-alighieri'] }),
    );
    await runJobs(db, [DANTE_ENTRY, DANTE_SLUG_ENTRY, ARTICLE], fakeWiki(WIKI));
    expect((await factsOf(db, DANTE_ENTRY))?.qid).toBe('Q900000101');
    expect((await factsOf(db, DANTE_SLUG_ENTRY))?.qid).toBe('Q900000101');
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000101']);
  });

  it('asks 50 titles at most per call, with all the spellings of one text in the same call', async () => {
    const db = await fresh();
    const tags = Array.from({ length: 40 }, (_, i) => `voce di prova ${String(i)}`);
    await saveFacts(db, readFacts(ARTICLE, { tags }));
    const { urls } = await runJobs(db, [ARTICLE], fakeWiki(WIKI));
    expect(urls.length).toBeGreaterThan(1);
    const calls = urls.map(titlesOf);
    for (const titles of calls) expect(titles.length).toBeLessThanOrEqual(50);
    for (const tag of tags) {
      const holding = calls.filter((titles) => spellings(tag).some((title) => titles.includes(title)));
      expect(holding).toHaveLength(1);
      expect(spellings(tag).every((title) => holding[0]?.includes(title))).toBe(true);
    }
    expect(calls.flat()).toHaveLength(tags.length * 3);
  });

  it('leaves a text the answer does not mention unknown: not cached, the job tried again', async () => {
    const db = await fresh();
    await saveFacts(db, readFacts(ARTICLE, { tags: ['rosa dei venti', 'senza elemento'] }));
    const { outcomes } = await runJobs(db, [ARTICLE], fakeWiki(WIKI, ['Rosa dei venti']));
    expect(outcomes.get(ARTICLE)?.kind).toBe('retry');
    const entry = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(conceptMeta('rosa dei venti')));
    expect(entry).toBeUndefined();
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual([]);
  });

  it('leaves its job waiting, at no cost, when the page is saved again while it is matched', async () => {
    const db = await fresh();
    await saveFacts(db, readFacts(ARTICLE, { tags: ['rosa'] }));
    await write(db, ['jobs'], (tx) => tx.objectStore('jobs').put(job(ARTICLE)));
    const answer = fakeWiki(WIKI);
    let saved = false;
    const { context } = contextFor(db, answer);
    const request = context.request.bind(context);
    context.request = async (wanted) => {
      // The `ilpost` step saves other tags while the call is out.
      if (!saved) await saveFacts(db, readFacts(ARTICLE, { tags: ['rosa dei venti'] }));
      saved = true;
      return request(wanted);
    };
    const outcomes = await concept.run([job(ARTICLE)], context);
    expect(outcomes.get(ARTICLE)).toEqual({ kind: 'saved' });
    expect(await read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([ARTICLE, 'concept']))).toMatchObject({ state: 'waiting', attempts: 0, notBefore: 0 });
    // Nothing matched on the old tags is written over the new ones.
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual([]);

    await concept.run([job(ARTICLE)], context);
    expect((await factsOf(db, ARTICLE))?.concepts).toEqual(['Q900000102']);
  });

  it('drops a match the page no longer has, and does not create facts for a page not read yet', async () => {
    const db = await fresh();
    await saveFacts(db, { ...readFacts(DANTE_ENTRY, { title: 'Senza elemento' }), qid: 'Q900000101' });
    const { outcomes } = await runJobs(db, [DANTE_ENTRY, 'treccani:enciclopedia/mai-letta'], fakeWiki(WIKI));
    expect([...outcomes.values()]).toEqual([{ kind: 'saved' }, { kind: 'saved' }]);
    expect((await factsOf(db, DANTE_ENTRY))?.qid).toBeUndefined();
    expect(await factsOf(db, 'treccani:enciclopedia/mai-letta')).toBeUndefined();
  });
});

// ---- In the queue, with the bench's fixture sites ----

function asResult(response: FixtureResponse): HttpResult {
  if (response.status !== 200) return { kind: 'error', status: response.status, reason: `HTTP ${String(response.status)}` };
  return { kind: 'ok', status: 200, text: response.body ?? '' };
}

function bench(): { urls: string[]; send: Send; clock: Clock } {
  let time = T0 + 10 * MINUTE;
  const urls: string[] = [];
  return {
    urls,
    send: (request) => {
      urls.push(request.url);
      const url = new URL(request.url);
      const site = sites[url.hostname];
      if (site === undefined) throw new Error(`${url.hostname} is not on the bench`);
      return Promise.resolve(asResult(site({ method: 'GET', host: url.hostname, url, headers: {}, body: '' })));
    },
    clock: {
      now: () => time,
      sleep: (ms) => {
        time += ms;
        return Promise.resolve();
      },
    },
  };
}

const ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const ESTATE = 'https://www.ilpost.it/2026/07/02/estate-calda-termodinamica/';
const FABBRICA = 'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/';

/** Slices one after another while there is work, as the service worker runs them (`runQueue`). */
async function drain(db: ArchiveDb, steps: readonly Step[], { send, clock }: { send: Send; clock: Clock }): Promise<number> {
  for (let slices = 1; slices <= 10; slices++) {
    const { next } = await runSlice(db, { steps, send, clock, length: 10 * MINUTE });
    if (next === undefined) return slices;
  }
  throw new Error('the queue never ran out of work');
}

describe('concept in the queue', () => {
  it('matches entries and tags once their own steps have read them, whichever runs first', async () => {
    const db = await fresh();
    await recordVisits(
      db,
      [ENTROPIA, ESTATE, FABBRICA].map((url, i) => ({ url, time: T0 + i * MINUTE, how: 'typed' as const, source: 'live' as const })),
    );
    const fixtures = bench();
    await drain(db, [treccani, ilPost, concept], fixtures);

    expect((await factsOf(db, key(ENTROPIA)))?.qid).toBe('Q900000001');
    expect((await factsOf(db, key(ESTATE)))?.concepts).toEqual(['Q900000003', 'Q900000002']);
    // `biciclette` and `crisi industria` are no articles of the fixture wiki.
    expect((await factsOf(db, key(FABBRICA)))?.concepts).toEqual([]);
    for (const url of [ENTROPIA, ESTATE, FABBRICA]) {
      const done = await read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([key(url), 'concept']));
      expect(done?.state).toBe('done');
    }
    // Only pages the owner visited, and it.wikipedia's API.
    for (const url of fixtures.urls) expect(new URL(url).hostname).toMatch(/^(?:www\.treccani\.it|www\.ilpost\.it|it\.wikipedia\.org)$/);
  });

  it('runs again, in the next slice, after it ran before the entry was read', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: ENTROPIA, time: T0, how: 'typed', source: 'live' }]);
    const entry = key(ENTROPIA);
    const { send, clock } = bench();
    // Matched first, with nothing to match: done.
    await runSlice(db, { steps: [concept], send, clock, length: 10 * MINUTE });
    const ran = await read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([entry, 'concept']));
    expect(ran?.state).toBe('done');
    expect(await factsOf(db, entry)).toBeUndefined();

    // Reading the entry queues it again, on a lane with nothing else to do: the slice says so.
    const slice = await runSlice(db, { steps: [treccani, concept], send, clock, length: 10 * MINUTE });
    expect(slice.next).toBeDefined();
    expect(slice.next).toBeLessThanOrEqual(clock.now() + 1_000);
    await runSlice(db, { steps: [treccani, concept], send, clock, length: 10 * MINUTE });
    expect((await factsOf(db, entry))?.qid).toBe('Q900000001');
  });

  it('marks its job done with the facts it saw, so that a save after it always queues it again', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: ENTROPIA, time: T0, how: 'typed', source: 'live' }]);
    const entry = key(ENTROPIA);
    await write(db, ['jobs'], (tx) => tx.objectStore('jobs').put(job(entry)));
    const { outcomes } = await runJobs(db, [entry], fakeWiki(WIKI));
    expect(outcomes.get(entry)).toEqual({ kind: 'saved' });
    // Done before the queue settles it: a `treccani` save in between finds it done, not running.
    const stored = await read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([entry, 'concept']));
    expect(stored).toMatchObject({ state: 'done', version: CONCEPT_VERSION, doneAt: T0 + 10 * MINUTE });

    const { send, clock } = bench();
    await runSlice(db, { steps: [treccani], send, clock, length: 10 * MINUTE });
    expect((await read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([entry, 'concept'])))?.state).toBe('waiting');
  });

  it('is queued again when the site’s step saves another headword, and not when it saves the same', async () => {
    const db = await fresh();
    await recordVisits(db, [{ url: ENTROPIA, time: T0, how: 'typed', source: 'live' }]);
    const entry = key(ENTROPIA);
    await drain(db, [treccani, concept], bench());
    expect((await factsOf(db, entry))?.qid).toBe('Q900000001');

    const conceptJob = (): Promise<Job | undefined> => read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([entry, 'concept']));
    const readAgain = async (): Promise<void> => {
      const { context } = contextFor(db, (url) => asResult(sites['www.treccani.it']?.({ method: 'GET', host: 'www.treccani.it', url: new URL(url), headers: {}, body: '' }) ?? { status: 500 }));
      const job: Job = { key: entry, step: 'treccani', state: 'waiting', attempts: 0, notBefore: 0, host: 'www.treccani.it', lastVisit: T0, version: TRECCANI_VERSION };
      await treccani.run([job], context);
    };

    await readAgain();
    expect((await conceptJob())?.state).toBe('done');

    const stored = await factsOf(db, entry);
    if (stored === undefined) throw new Error('no facts');
    await saveFacts(db, { ...stored, title: 'un altro lemma' });
    await readAgain();
    const again = await conceptJob();
    expect(again?.state).toBe('waiting');
    expect(again?.attempts).toBe(0);
    expect(again?.notBefore).toBe(0);
  });
});
