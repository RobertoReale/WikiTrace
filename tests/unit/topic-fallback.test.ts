// `topic-fallback` (src/enrich/topic-fallback.ts, BRIEF.md sections 8 and 9): raw topics for the
// Wikipedia articles without any, from the English article of the same Wikidata item, or else
// from the per-page model. The answers come from the bench's invented fixture sites.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { runSlice, type Clock, type Send } from '../../src/background/queue';
import { identifyPage } from '../../src/core/keys';
import { chooseTopic, subjectTopics, type TopicPage } from '../../src/core/topics';
import type { Facts, Job } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import type { EnrichRequest, HttpResult } from '../../src/enrich/http';
import { STEPS, type Step, type StepContext } from '../../src/enrich/steps';
import {
  ENGLISH_HOST,
  fallbackMeta,
  MODEL_HOST,
  MODEL_URL,
  planOf,
  readModel,
  readSitelinks,
  topicFallback,
  TOPIC_FALLBACK_VERSION,
  WIKIDATA_HOST,
  withAdopted,
  type ItemRecord,
} from '../../src/enrich/topic-fallback';
import { emptyFacts, wikiMeta } from '../../src/enrich/wikipedia';
import { sites, type FixtureResponse } from '../fixtures/sites/index';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `topic-fallback-${String(++counter)}` });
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

const CANTO = 'https://it.wikipedia.org/wiki/Canto_del_viandante';
const TORRE = 'https://it.wikipedia.org/wiki/Torre_di_Valmora';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const ENTROPY = 'https://en.wikipedia.org/wiki/Entropy';

async function factsOf(db: ArchiveDb, of: string): Promise<Facts | undefined> {
  return read(db, ['facts'], (tx) => tx.objectStore('facts').get(of));
}

async function jobOf(db: ArchiveDb, of: string): Promise<Job | undefined> {
  return read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([of, 'topic-fallback']));
}

async function visit(db: ArchiveDb, urls: readonly string[]): Promise<void> {
  await recordVisits(
    db,
    urls.map((url, i) => ({ url, time: T0 + i * MINUTE, how: 'typed' as const, source: 'live' as const })),
  );
}

function asResult(response: FixtureResponse): HttpResult {
  if (response.status < 200 || response.status >= 300) return { kind: 'error', status: response.status, reason: `HTTP ${String(response.status)}` };
  return { kind: 'ok', status: response.status, text: response.body ?? '' };
}

interface Bench {
  asked: EnrichRequest[];
  send: Send;
  clock: Clock;
}

/** The fixture sites behind the queue, POST included, on a clock that only moves when slept. */
function bench(): Bench {
  let time = T0 + 10 * MINUTE;
  const asked: EnrichRequest[] = [];
  return {
    asked,
    send: (request) => {
      asked.push(request);
      const url = new URL(request.url);
      const site = sites[url.hostname];
      if (site === undefined) throw new Error(`${url.hostname} is not on the bench`);
      const body = request.json === undefined ? '' : JSON.stringify(request.json);
      return Promise.resolve(asResult(site({ method: request.json === undefined ? 'GET' : 'POST', host: url.hostname, url, headers: {}, body })));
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

/** Slices one after another while there is work, as the service worker runs them (`runQueue`). */
async function drain(db: ArchiveDb, steps: readonly Step[], { send, clock }: Bench): Promise<void> {
  for (let slices = 1; slices <= 10; slices++) {
    const { next } = await runSlice(db, { steps, send, clock, length: 10 * MINUTE });
    if (next === undefined) return;
  }
  throw new Error('the queue never ran out of work');
}

function hostsOf(requests: readonly EnrichRequest[]): string[] {
  return requests.map((request) => new URL(request.url).hostname);
}

async function topicPage(db: ArchiveDb, of: string): Promise<TopicPage> {
  const facts = await factsOf(db, of);
  return { key: of, site: 'wikipedia', facts };
}

describe('the step', () => {
  it('is in the queue\'s list of steps', () => {
    expect(STEPS).toContain(topicFallback);
    expect(topicFallback.step).toBe('topic-fallback');
  });

  it('applies to Wikipedia\'s articles, starting on their own edition\'s lane', () => {
    const page = { key: 'wiki:it:X', site: 'wikipedia', kind: 'article', url: '', title: 'X', lang: 'it', firstVisit: 0, lastVisit: 0, visitCount: 1 } as const;
    expect(topicFallback.host(page)).toBe('it.wikipedia.org');
    expect(topicFallback.host({ ...page, kind: 'other' })).toBeUndefined();
    expect(topicFallback.host({ ...page, site: 'treccani', key: 'treccani:enciclopedia/x' })).toBeUndefined();
  });
});

describe('where a page stands', () => {
  const read = (fields: Partial<Facts>): Facts => ({ ...emptyFacts('wiki:it:X'), version: 1, ...fields });
  const items = (record: Omit<ItemRecord, 'version'>): Map<string, ItemRecord> => new Map([['Q900000101', { version: TOPIC_FALLBACK_VERSION, ...record }]]);

  it('has nothing to learn for a page with topics, a missing page, or one wiki-meta has not read', () => {
    expect(planOf('wiki:it:X', read({ rawTopics: { 'STEM.Physics': 0.9 } }), new Map())).toEqual({ kind: 'finish' });
    expect(planOf('wiki:it:X', read({ status: 'missing' }), new Map())).toEqual({ kind: 'finish' });
    expect(planOf('wiki:it:X', undefined, new Map())).toEqual({ kind: 'finish' });
    expect(planOf('wiki:it:X', emptyFacts('wiki:it:X'), new Map())).toEqual({ kind: 'finish' });
  });

  it('asks Wikidata, then the English article, then the model', () => {
    const facts = read({ qid: 'Q900000101' });
    expect(planOf('wiki:it:X', facts, new Map())).toEqual({ kind: 'ask', stage: 'sitelinks', host: WIKIDATA_HOST });
    expect(planOf('wiki:it:X', facts, items({ english: 'Y' }))).toEqual({ kind: 'ask', stage: 'english', host: ENGLISH_HOST });
    expect(planOf('wiki:it:X', facts, items({ english: 'Y', topics: { 'Culture.Literature': 0.8 } }))).toEqual({ kind: 'adopt', topics: { 'Culture.Literature': 0.8 } });
    expect(planOf('wiki:it:X', facts, items({ english: 'Y', topics: {} }))).toEqual({ kind: 'ask', stage: 'model', host: MODEL_HOST });
    expect(planOf('wiki:it:X', facts, items({ english: null }))).toEqual({ kind: 'ask', stage: 'model', host: MODEL_HOST });
  });

  it('goes straight to the model for an English page or a page without an item', () => {
    expect(planOf('wiki:en:X', read({ key: 'wiki:en:X', qid: 'Q900000101' }), new Map())).toEqual({ kind: 'ask', stage: 'model', host: MODEL_HOST });
    expect(planOf('wiki:it:X', read({}), new Map())).toEqual({ kind: 'ask', stage: 'model', host: MODEL_HOST });
  });

  it("gives a biography the English article's topics only when they decide, and never asks the model about it", () => {
    const person = read({ qid: 'Q900000101', rawTopics: { 'Culture.Biography.Biography*': 0.99, 'Geography.Regions.Europe.Southern_Europe': 0.78 } });
    expect(planOf('wiki:it:X', person, new Map())).toEqual({ kind: 'ask', stage: 'sitelinks', host: WIKIDATA_HOST });
    expect(planOf('wiki:it:X', person, items({ english: 'Y' }))).toEqual({ kind: 'ask', stage: 'english', host: ENGLISH_HOST });
    const deciding = { 'History_and_Society.Transportation': 0.55, 'Culture.Biography.Biography*': 0.7 };
    expect(planOf('wiki:it:X', person, items({ english: 'Y', topics: deciding }))).toEqual({ kind: 'adopt', topics: deciding });
    expect(planOf('wiki:it:X', person, items({ english: 'Y', topics: { 'Culture.Biography.Biography*': 0.9 } }))).toEqual({ kind: 'finish' });
    expect(planOf('wiki:it:X', person, items({ english: null }))).toEqual({ kind: 'finish' });
    expect(planOf('wiki:en:X', read({ key: 'wiki:en:X', rawTopics: { 'Culture.Biography.Biography*': 0.9 } }), new Map())).toEqual({ kind: 'finish' });
  });

  it('adds adopted topics to the own ones, keeping the higher score of each', () => {
    expect(withAdopted({ 'Culture.Biography.Biography*': 0.99, 'Geography.Regions.Europe.Europe*': 0.5 }, { 'Culture.Biography.Biography*': 0.7, 'Culture.Performing_arts': 0.78 })).toEqual({
      'Culture.Biography.Biography*': 0.99,
      'Geography.Regions.Europe.Europe*': 0.5,
      'Culture.Performing_arts': 0.78,
    });
  });
});

describe('reading the answers', () => {
  it('reads the English title of each item, an item merged into another and items without one', () => {
    const body = JSON.stringify({
      entities: {
        Q900000101: { type: 'item', id: 'Q900000101', sitelinks: { enwiki: { site: 'enwiki', title: 'Invented', badges: [] } } },
        Q900000102: { type: 'item', id: 'Q900000102', sitelinks: {} },
        Q900000103: { id: 'Q900000103', missing: '' },
        Q900000105: { type: 'item', id: 'Q900000105', redirects: { from: 'Q900000104', to: 'Q900000105' }, sitelinks: { enwiki: { site: 'enwiki', title: 'Merged', badges: [] } } },
      },
      success: 1,
    });
    const found = readSitelinks(body, ['Q900000101', 'Q900000102', 'Q900000103', 'Q900000104', 'Q900000106']);
    expect([...found]).toEqual([
      ['Q900000101', 'Invented'],
      ['Q900000102', null],
      ['Q900000103', null],
      ['Q900000104', 'Merged'],
    ]);
    expect(() => readSitelinks(JSON.stringify({ error: { code: 'no-such-entity' } }), ['Q1'])).toThrow();
  });

  it('reads the model\'s topics and skips anything else', () => {
    const body = JSON.stringify({ prediction: { article: 'x', results: [{ topic: 'STEM.Physics', score: 0.8 }, { topic: '', score: 0.9 }, { topic: 'STEM.Space', score: 'high' }] } });
    expect(readModel(body)).toEqual({ 'STEM.Physics': 0.8 });
    expect(() => readModel('{"error": "x"}')).toThrow();
  });
});

describe('in the queue, on the bench', () => {
  it('gives an Italian page the English article\'s topics, and another the model\'s, asking only what is missing', async () => {
    const db = await fresh();
    await visit(db, [CANTO, TORRE, ENTROPIA, ENTROPY]);
    const fixtures = bench();
    await drain(db, [wikiMeta, topicFallback], fixtures);

    // The example of BRIEF.md section 9: no Italian topic, an English one.
    expect((await factsOf(db, key(CANTO)))?.rawTopics).toEqual({ 'Culture.Literature': 0.88 });
    // No English article: the model, whose places count only when nothing else does.
    expect((await factsOf(db, key(TORRE)))?.rawTopics).toEqual({ 'Geography.Regions.Europe.Southern_Europe': 0.81, 'History_and_Society.History': 0.56 });
    expect((await factsOf(db, key(ENTROPIA)))?.rawTopics).toEqual({ 'STEM.Physics': 0.912, 'STEM.Chemistry': 0.431 });
    const pages = await Promise.all([CANTO, TORRE, ENTROPIA].map((url) => topicPage(db, key(url))));
    const bySubject = subjectTopics(pages);
    expect(pages.map((page) => chooseTopic(page, bySubject)?.topic)).toEqual(['arts', 'history', 'science']);

    for (const url of [CANTO, TORRE, ENTROPIA, ENTROPY]) expect((await jobOf(db, key(url)))?.state).toBe('done');

    // Only Wikimedia's hosts, and only about the two pages without topics.
    const fallback = fixtures.asked.filter((request) => !/^(?:it|en)\.wikipedia\.org$/.test(new URL(request.url).hostname) || request.url.includes('prop=cirrusdoc&'));
    expect(hostsOf(fallback).sort()).toEqual([MODEL_HOST, ENGLISH_HOST, WIKIDATA_HOST].sort());
    const wikidata = fixtures.asked.find((request) => new URL(request.url).hostname === WIKIDATA_HOST);
    expect(new URL(wikidata?.url ?? '').searchParams.get('ids')?.split('|').sort()).toEqual(['Q900000006', 'Q900000007']);
    const model = fixtures.asked.filter((request) => request.url === MODEL_URL);
    expect(model.map((request) => request.json)).toEqual([{ page_title: 'Torre_di_Valmora', lang: 'it' }]);
  });

  it('runs again after wiki-meta when it ran first, on a page not read yet', async () => {
    const db = await fresh();
    await visit(db, [CANTO]);
    const fixtures = bench();
    await drain(db, [topicFallback], fixtures);
    expect((await jobOf(db, key(CANTO)))?.state).toBe('done');
    expect(fixtures.asked).toEqual([]);

    await drain(db, [wikiMeta, topicFallback], fixtures);
    expect((await factsOf(db, key(CANTO)))?.rawTopics).toEqual({ 'Culture.Literature': 0.88 });
  });

  it('moves on again at no cost when the queue puts a job back on its own lane', async () => {
    const db = await fresh();
    await visit(db, [CANTO]);
    const fixtures = bench();
    await drain(db, [wikiMeta], fixtures);
    // One slice of the fallback alone, on it.wikipedia: the job moves to Wikidata's lane.
    await runSlice(db, { steps: [topicFallback], send: fixtures.send, clock: fixtures.clock, length: 10 * MINUTE });
    const moved = await jobOf(db, key(CANTO));
    expect(moved).toMatchObject({ state: 'waiting', host: WIKIDATA_HOST });
    if (moved === undefined) throw new Error('no job');
    // As the queue's plan does for a page visited again.
    await write(db, ['jobs'], (tx) => tx.objectStore('jobs').put({ ...moved, host: 'it.wikipedia.org' }));
    const before = fixtures.asked.length;
    await drain(db, [topicFallback], fixtures);
    expect(hostsOf(fixtures.asked.slice(before))).toEqual([WIKIDATA_HOST, ENGLISH_HOST]);
    expect((await factsOf(db, key(CANTO)))?.rawTopics).toEqual({ 'Culture.Literature': 0.88 });
  });

  it('keeps what it learnt by item, and asks no one again', async () => {
    const db = await fresh();
    await visit(db, [CANTO]);
    const fixtures = bench();
    await drain(db, [wikiMeta, topicFallback], fixtures);
    const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(fallbackMeta('Q900000006')));
    expect(record?.value).toEqual({ version: TOPIC_FALLBACK_VERSION, english: "Wanderer's Song", topics: { 'Culture.Literature': 0.88 } });

    // Its topics gone, as a newer wiki-meta would leave them, and the job queued again.
    const facts = await factsOf(db, key(CANTO));
    const job = await jobOf(db, key(CANTO));
    if (facts === undefined || job === undefined) throw new Error('nothing saved');
    await write(db, ['facts', 'jobs'], async (tx) => {
      await tx.objectStore('facts').put({ ...facts, rawTopics: {} });
      await tx.objectStore('jobs').put({ ...job, state: 'waiting' });
    });
    const before = fixtures.asked.length;
    await drain(db, [topicFallback], fixtures);
    expect(fixtures.asked.length).toBe(before);
    expect((await factsOf(db, key(CANTO)))?.rawTopics).toEqual({ 'Culture.Literature': 0.88 });
  });
});

describe('the model', () => {
  function contextFor(db: ArchiveDb, answer: HttpResult): { context: StepContext; asked: EnrichRequest[] } {
    const asked: EnrichRequest[] = [];
    const context: StepContext = {
      db,
      signal: new AbortController().signal,
      now: () => T0 + 10 * MINUTE,
      request(request) {
        asked.push(request);
        if (answer.kind === 'throttled') throw new Error('not in these tests');
        return Promise.resolve(answer);
      },
    };
    return { context, asked };
  }

  async function modelJob(db: ArchiveDb, of: string): Promise<Job> {
    const job: Job = { key: of, step: 'topic-fallback', state: 'waiting', attempts: 0, notBefore: 0, host: MODEL_HOST, lastVisit: T0, version: 0 };
    await write(db, ['facts', 'jobs'], async (tx) => {
      await tx.objectStore('facts').put({ ...emptyFacts(of), version: 1 });
      await tx.objectStore('jobs').put(job);
    });
    return job;
  }

  it('finishes a page the model cannot read with no topics, instead of asking again', async () => {
    const db = await fresh();
    const job = await modelJob(db, 'wiki:it:Pagina inventata');
    const { context, asked } = contextFor(db, { kind: 'error', status: 404, reason: 'HTTP 404' });
    const outcomes = await topicFallback.run([job], context);
    expect(outcomes.get(job.key)).toEqual({ kind: 'saved' });
    expect(asked).toHaveLength(1);
    expect((await jobOf(db, job.key))?.state).toBe('done');
    expect((await factsOf(db, job.key))?.rawTopics).toEqual({});
  });

  it('lets the queue try again after a server error', async () => {
    const db = await fresh();
    const job = await modelJob(db, 'wiki:it:Pagina inventata');
    const { context } = contextFor(db, { kind: 'error', status: 500, reason: 'HTTP 500' });
    await expect(topicFallback.run([job], context)).rejects.toThrow('HTTP 500');
    expect((await jobOf(db, job.key))?.state).toBe('waiting');
  });
});
