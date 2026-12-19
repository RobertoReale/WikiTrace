// `wiki-meta` (src/enrich/wikipedia.ts) on fake-indexeddb, against invented answers in the shape
// of the real API (`formatversion=2`): normalised titles, redirects, continued answers, missing
// titles, other namespaces and pages without `cirrusdoc`.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSlice, type Clock, type Send } from '../../src/background/queue';
import { normalizeWikiTitle, titleHash } from '../../src/core/hash';
import type { Facts, Job, Page } from '../../src/core/types';
import { announceChange, onArchiveChange } from '../../src/db/changes';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import type { EnrichRequest, HttpResult } from '../../src/enrich/http';
import type { JobOutcome, StepContext } from '../../src/enrich/steps';
import { STEPS } from '../../src/enrich/steps';
import {
  groupTitles,
  MAX_URL_LENGTH,
  parseTopics,
  queryUrl,
  WIKI_BATCH,
  WIKI_META_VERSION,
  wikiMeta,
} from '../../src/enrich/wikipedia';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `wikipedia-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function wikiUrl(lang: string, title: string): string {
  return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;
}

function key(lang: string, title: string): string {
  return `wiki:${lang}:${title}`;
}

/** One typed visit per title, a minute apart, in the order given. */
async function visit(db: ArchiveDb, lang: string, titles: readonly string[], start = T0): Promise<void> {
  await recordVisits(
    db,
    titles.map((title, i) => ({ url: wikiUrl(lang, title), time: start + i * MINUTE, how: 'typed' as const, source: 'live' as const })),
  );
}

function job(lang: string, title: string): Job {
  return { key: key(lang, title), step: 'wiki-meta', state: 'waiting', attempts: 0, notBefore: 0, host: `${lang}.wikipedia.org`, lastVisit: T0, version: 0 };
}

// ---- Invented answers ----

type Entry = Record<string, unknown>;

function ok(body: unknown): HttpResult {
  return { kind: 'ok', status: 200, text: JSON.stringify(body) };
}

/** The `titles` a request asked about. */
function titlesOf(url: string): string[] {
  return new URL(url).searchParams.get('titles')?.split('|') ?? [];
}

function article(title: string, pageid: number, extra: Entry = {}): Entry {
  return { pageid, ns: 0, title, ...extra };
}

function cirrus(...tags: string[]): Entry {
  return {
    cirrusdoc: [{ index: 'itwiki_content', type: [], id: '1', version: [], source: { title: 'x', weighted_tags: tags } }],
    cirrusdoc_comment: 'invented',
  };
}

interface Asked {
  urls: string[];
  context: StepContext;
}

/** A step context whose requests `answer` replies to, in order. */
function contextFor(db: ArchiveDb, answer: (url: string, n: number) => HttpResult): Asked {
  const urls: string[] = [];
  const context: StepContext = {
    db,
    signal: new AbortController().signal,
    now: () => T0 + 10 * MINUTE,
    request(request: EnrichRequest) {
      urls.push(request.url);
      const result = answer(request.url, urls.length);
      if (result.kind === 'throttled') throw new Error('not in these tests');
      return Promise.resolve(result);
    },
  };
  return { urls, context };
}

async function runJobs(db: ArchiveDb, jobs: Job[], answer: (url: string, n: number) => HttpResult): Promise<{ outcomes: ReadonlyMap<string, JobOutcome>; urls: string[] }> {
  const { urls, context } = contextFor(db, answer);
  const outcomes = await wikiMeta.run(jobs, context);
  return { outcomes, urls };
}

interface Stored {
  pages: Page[];
  facts: Facts[];
  aliases: { alias: string; key: string }[];
  visits: { page: string; time: number }[];
  jobs: Job[];
}

function stored(db: ArchiveDb): Promise<Stored> {
  return read(db, ['pages', 'facts', 'aliases', 'visits', 'jobs'], async (tx) => {
    const [pages, facts, aliases, visits, jobs] = await Promise.all([
      tx.objectStore('pages').getAll(),
      tx.objectStore('facts').getAll(),
      tx.objectStore('aliases').getAll(),
      tx.objectStore('visits').getAll(),
      tx.objectStore('jobs').getAll(),
    ]);
    return { pages, facts, aliases, visits: visits.map(({ page, time }) => ({ page, time })), jobs };
  });
}

function hashes(lang: string, titles: readonly string[]): number[] {
  return [...new Set(titles.map((title) => titleHash(lang, title)))].sort((a, b) => a - b);
}

// ---- Tests ----

describe('wiki-meta', () => {
  it('is among the steps the queue runs, 50 titles per call, for Wikipedia articles only', () => {
    expect(STEPS).toContain(wikiMeta);
    expect(wikiMeta.batch).toBe(50);
    const page = (fields: Partial<Page>): Page => ({ key: 'k', site: 'wikipedia', kind: 'article', url: '', title: '', lang: 'it', firstVisit: 0, lastVisit: 0, visitCount: 1, ...fields });
    expect(wikiMeta.host(page({}))).toBe('it.wikipedia.org');
    expect(wikiMeta.host(page({ lang: 'en' }))).toBe('en.wikipedia.org');
    expect(wikiMeta.host(page({ kind: 'other' }))).toBeUndefined();
    expect(wikiMeta.host(page({ site: 'treccani', lang: 'it' }))).toBeUndefined();
  });

  it('reads the page, its Wikidata id, description and article topics', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Entropia']);
    const { outcomes, urls } = await runJobs(db, [job('it', 'Entropia')], () =>
      ok({
        batchcomplete: true,
        query: {
          pages: [
            article('Entropia', 1001, {
              ...cirrus(
                'classification.prediction.articletopic/STEM.Physics|912',
                'classification.prediction.articletopic/STEM.Chemistry|431',
                'recommendation.link/exists|1',
              ),
              pageprops: { wikibase_item: 'Q900000002' },
              description: 'grandezza inventata',
              redirects: [{ ns: 0, title: 'Disordine termico' }],
            }),
          ],
        },
      }),
    );
    expect(outcomes.get(key('it', 'Entropia'))).toEqual({ kind: 'done' });
    expect(urls).toHaveLength(1);
    const asked = new URL(urls[0] ?? '');
    expect(asked.host).toBe('it.wikipedia.org');
    expect(asked.searchParams.get('prop')).toBe('cirrusdoc|pageprops|description|redirects');
    expect(asked.searchParams.get('redirects')).toBe('1');
    expect(asked.searchParams.get('cdincludes')).toBe('weighted_tags');

    const { facts } = await stored(db);
    expect(facts).toHaveLength(1);
    const [entropia] = facts;
    expect(entropia).toMatchObject({
      key: key('it', 'Entropia'),
      qid: 'Q900000002',
      description: 'grandezza inventata',
      rawTopics: { 'STEM.Physics': 0.912, 'STEM.Chemistry': 0.431 },
      status: 'partial',
      version: WIKI_META_VERSION,
      fetchedAt: T0 + 10 * MINUTE,
    });
    expect([...(entropia?.titleHashes ?? [])]).toEqual(hashes('it', ['Entropia', 'Disordine termico']));
  });

  it('does not fail the batch for a page without cirrusdoc: it is saved with no topics', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Calore', 'Dante Alighieri', 'Entropia']);
    const jobs = ['Calore', 'Dante Alighieri', 'Entropia'].map((title) => job('it', title));
    const { outcomes } = await runJobs(db, jobs, () =>
      ok({
        batchcomplete: true,
        query: {
          pages: [
            article('Calore', 1002, cirrus('classification.prediction.articletopic/STEM.Physics|803')),
            // No `cirrusdoc` at all, as when the internal format changes or the index lags.
            article('Dante Alighieri', 1003, { pageprops: { wikibase_item: 'Q900000010' } }),
            // An empty one, and one without `weighted_tags`.
            article('Entropia', 1004, { cirrusdoc: [{ id: '1004', source: { title: 'Entropia' } }] }),
          ],
        },
      }),
    );
    expect([...outcomes.values()]).toEqual([{ kind: 'done' }, { kind: 'done' }, { kind: 'done' }]);
    const facts = new Map((await stored(db)).facts.map((f) => [f.key, f]));
    expect(facts.get(key('it', 'Calore'))?.rawTopics).toEqual({ 'STEM.Physics': 0.803 });
    expect(facts.get(key('it', 'Dante Alighieri'))).toMatchObject({ rawTopics: {}, qid: 'Q900000010', status: 'partial' });
    expect(facts.get(key('it', 'Entropia'))).toMatchObject({ rawTopics: {}, status: 'partial' });
  });

  it('makes a redirect an alias of its target: one page with both visits, and the redirect among its title hashes', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Teoria del calore', 'Calore']);
    const { outcomes } = await runJobs(db, [job('it', 'Teoria del calore'), job('it', 'Calore')], () =>
      ok({
        batchcomplete: true,
        query: {
          redirects: [{ from: 'Teoria del calore', to: 'Calore' }],
          pages: [article('Calore', 1002, { ...cirrus('classification.prediction.articletopic/STEM.Physics|803'), redirects: [{ ns: 0, title: 'Teoria del calore' }] })],
        },
      }),
    );
    expect(outcomes.get(key('it', 'Teoria del calore'))).toEqual({ kind: 'done' });
    expect(outcomes.get(key('it', 'Calore'))).toEqual({ kind: 'done' });

    const after = await stored(db);
    expect(after.pages.map((p) => [p.key, p.visitCount])).toEqual([[key('it', 'Calore'), 2]]);
    expect(after.visits.map((v) => v.page)).toEqual([key('it', 'Calore'), key('it', 'Calore')]);
    expect(after.aliases).toEqual([{ alias: key('it', 'Teoria del calore'), key: key('it', 'Calore') }]);
    expect(after.facts.map((f) => f.key)).toEqual([key('it', 'Calore')]);
    expect([...(after.facts[0]?.titleHashes ?? [])]).toEqual(hashes('it', ['Calore', 'Teoria del calore']));
  });

  it('follows a title MediaWiki writes otherwise, then its redirect, to the page', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Teoria Del Calore']);
    await runJobs(db, [job('it', 'Teoria Del Calore')], () =>
      ok({
        batchcomplete: true,
        query: {
          normalized: [{ fromencoded: false, from: 'Teoria Del Calore', to: 'Teoria del calore' }],
          redirects: [{ from: 'Teoria del calore', to: 'Calore' }],
          pages: [article('Calore', 1002)],
        },
      }),
    );
    const after = await stored(db);
    expect(after.pages.map((p) => [p.key, p.title, p.visitCount])).toEqual([[key('it', 'Calore'), 'Calore', 1]]);
    expect(after.aliases).toEqual([{ alias: key('it', 'Teoria Del Calore'), key: key('it', 'Calore') }]);
    // The page it moved to is marked as looked up, so that it is not asked about again.
    expect(after.jobs).toEqual([expect.objectContaining({ key: key('it', 'Calore'), step: 'wiki-meta', state: 'done', version: WIKI_META_VERSION })]);
    expect([...(after.facts[0]?.titleHashes ?? [])]).toEqual(hashes('it', ['Calore', 'Teoria Del Calore']));
  });

  it('follows continue until the answer is complete, and keeps every part of it', async () => {
    const db = await fresh();
    await visit(db, 'en', ['Entropy']);
    const { urls } = await runJobs(db, [job('en', 'Entropy')], (url, n) => {
      const asked = new URL(url).searchParams;
      if (n === 1) {
        expect(asked.has('rdcontinue')).toBe(false);
        return ok({
          continue: { rdcontinue: '3001|3101', continue: '||cirrusdoc|pageprops|description' },
          query: {
            pages: [
              article('Entropy', 3001, {
                ...cirrus('classification.prediction.articletopic/STEM.Physics|930'),
                pageprops: { wikibase_item: 'Q900000002' },
                redirects: [{ ns: 0, title: 'Entropic' }],
              }),
            ],
          },
        });
      }
      expect(asked.get('rdcontinue')).toBe('3001|3101');
      expect(asked.get('continue')).toBe('||cirrusdoc|pageprops|description');
      return ok({ batchcomplete: true, query: { pages: [article('Entropy', 3001, { redirects: [{ ns: 0, title: 'Disorder (physics)' }] })] } });
    });
    expect(urls).toHaveLength(2);
    const [entropy] = (await stored(db)).facts;
    expect(entropy).toMatchObject({ qid: 'Q900000002', rawTopics: { 'STEM.Physics': 0.93 } });
    expect([...(entropy?.titleHashes ?? [])]).toEqual(hashes('en', ['Entropy', 'Entropic', 'Disorder (physics)']));
  });

  it('records a missing title as missing, done for good, and a namespace other than 0 makes the page other', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Pagina che non esiste', 'Bar della scienza']);
    const { outcomes } = await runJobs(db, [job('it', 'Pagina che non esiste'), job('it', 'Bar della scienza')], () =>
      ok({
        batchcomplete: true,
        query: {
          pages: [{ ns: 0, title: 'Pagina che non esiste', missing: true }, { pageid: 1100, ns: 102, title: 'Bar della scienza' }],
        },
      }),
    );
    expect(outcomes.get(key('it', 'Pagina che non esiste'))).toEqual({ kind: 'done' });
    expect(outcomes.get(key('it', 'Bar della scienza'))).toEqual({ kind: 'done' });
    const after = await stored(db);
    const facts = new Map(after.facts.map((f) => [f.key, f]));
    expect(facts.get(key('it', 'Pagina che non esiste'))).toMatchObject({ status: 'missing', rawTopics: {} });
    expect(facts.get(key('it', 'Bar della scienza'))?.status).toBe('partial');
    const kinds = new Map(after.pages.map((p) => [p.key, p.kind]));
    expect(kinds.get(key('it', 'Pagina che non esiste'))).toBe('article');
    expect(kinds.get(key('it', 'Bar della scienza'))).toBe('other');
  });

  it('tries again later a page the answer does not mention, and fails the batch on an unreadable answer', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Entropia', 'Calore']);
    const { outcomes } = await runJobs(db, [job('it', 'Entropia'), job('it', 'Calore')], () =>
      ok({ batchcomplete: true, query: { pages: [article('Entropia', 1001)] } }),
    );
    expect(outcomes.get(key('it', 'Entropia'))).toEqual({ kind: 'done' });
    expect(outcomes.get(key('it', 'Calore'))?.kind).toBe('retry');

    await expect(runJobs(db, [job('it', 'Calore')], () => ok({ error: { code: 'maxlag', info: 'invented' } }))).rejects.toThrow('maxlag');
    await expect(runJobs(db, [job('it', 'Calore')], () => ({ kind: 'ok', status: 200, text: '<html>' }))).rejects.toThrow('JSON');
    await expect(runJobs(db, [job('it', 'Calore')], () => ({ kind: 'error', status: 500, reason: 'HTTP 500' }))).rejects.toThrow('HTTP 500');
  });

  it('gives the same archive when it runs twice, as after a worker stopped before the queue saved its outcome', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Teoria del calore', 'Calore']);
    const answer = (): HttpResult =>
      ok({
        batchcomplete: true,
        query: { redirects: [{ from: 'Teoria del calore', to: 'Calore' }], pages: [article('Calore', 1002, cirrus('classification.prediction.articletopic/STEM.Physics|803'))] },
      });
    const jobs = [job('it', 'Teoria del calore'), job('it', 'Calore')];
    await runJobs(db, jobs, answer);
    const once = await stored(db);
    await runJobs(db, jobs, answer);
    expect(await stored(db)).toEqual(once);
  });

  it('saves a batch in one transaction, and writes pages only for a page that turns other', async () => {
    const db = await fresh();
    const titles = ['Entropia', 'Calore', 'Termodinamica'];
    await visit(db, 'it', [...titles, 'Bar della scienza']);
    const seen: string[][] = [];
    const stop = onArchiveChange((change) => {
      if (change.db === db.name) seen.push(change.stores);
    });
    /** Waits for a change announced after everything before it, so that all of those have arrived. */
    const settled = async (): Promise<string[][]> => {
      const before = seen.length;
      announceChange(db.name, ['derived']);
      await vi.waitFor(() => {
        expect(seen.slice(before).some((stores) => stores.includes('derived'))).toBe(true);
      });
      return seen.splice(0).filter((stores) => !stores.includes('derived'));
    };
    try {
      await settled();
      // Every write to `pages` makes an open dashboard count the archive again.
      await runJobs(
        db,
        titles.map((title) => job('it', title)),
        () => ok({ batchcomplete: true, query: { pages: titles.map((title, i) => article(title, 1000 + i)) } }),
      );
      expect(await settled()).toEqual([['facts', 'jobs']]);

      await runJobs(db, [job('it', 'Bar della scienza')], () => ok({ batchcomplete: true, query: { pages: [{ pageid: 1100, ns: 102, title: 'Bar della scienza' }] } }));
      expect(await settled()).toEqual([['facts', 'jobs'], ['pages']]);
    } finally {
      stop();
    }
  });

  it('splits a batch whose address would be too long, and asks no title twice', () => {
    const titles = Array.from({ length: WIKI_BATCH }, (_, i) => `Città con un nome lunghissimo e accentato è ${String(i)} ${'à'.repeat(60)}`);
    const groups = groupTitles('it.wikipedia.org', titles);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.flat()).toEqual(titles);
    for (const group of groups) expect(queryUrl('it.wikipedia.org', group).length).toBeLessThanOrEqual(MAX_URL_LENGTH);
  });
});

describe('wiki-meta in the queue', () => {
  /** A clock whose waits pass at once. */
  function instantClock(): Clock {
    let time = T0 + 10 * MINUTE;
    return {
      now: () => time,
      sleep: (ms) => {
        time += ms;
        return Promise.resolve();
      },
    };
  }

  /** A wiki where every title asked exists, except those `missing`; `redirects` lead elsewhere. */
  function fakeWiki(redirects: Record<string, string> = {}, missing: readonly string[] = []): { send: Send; urls: string[] } {
    const urls: string[] = [];
    const send: Send = (request) => {
      urls.push(request.url);
      const titles = titlesOf(request.url);
      const resolved = titles.flatMap((title) => (redirects[title] === undefined ? [] : [{ from: title, to: redirects[title] }]));
      const pages = [...new Set(titles.map((title) => redirects[title] ?? title))].map((title, i) =>
        missing.includes(title) ? { ns: 0, title, missing: true } : article(title, 1000 + i),
      );
      return Promise.resolve(ok({ batchcomplete: true, query: { redirects: resolved, pages } }));
    };
    return { send, urls };
  }

  it('asks 50 titles per call, each edition its own, and never mixes languages', async () => {
    const db = await fresh();
    const italian = Array.from({ length: 120 }, (_, i) => `Voce ${String(i).padStart(3, '0')}`);
    await visit(db, 'it', italian);
    await visit(db, 'en', ['Entropy', 'Heat', 'Thermodynamics']);
    const { send, urls } = fakeWiki();
    await runSlice(db, { steps: [wikiMeta], clock: instantClock(), send });

    const byHost = (host: string): string[][] => urls.filter((url) => new URL(url).host === host).map(titlesOf);
    expect(byHost('it.wikipedia.org').map((titles) => titles.length)).toEqual([50, 50, 20]);
    expect(byHost('en.wikipedia.org')).toEqual([['Thermodynamics', 'Heat', 'Entropy']]);
    expect(byHost('it.wikipedia.org').flat().sort()).toEqual(italian);
    const { jobs } = await stored(db);
    expect(jobs.filter((j) => j.state !== 'done')).toEqual([]);
  });

  it('does not ask again about a redirect, its target or a missing title', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Teoria del calore', 'Pagina che non esiste']);
    const { send, urls } = fakeWiki({ 'Teoria del calore': 'Calore' }, ['Pagina che non esiste']);
    await runSlice(db, { steps: [wikiMeta], clock: instantClock(), send });
    expect(urls).toHaveLength(1);

    // Later visits plan the queue again; the merged page and the missing title stay looked up.
    await visit(db, 'it', ['Entropia'], T0 + 60 * MINUTE);
    await runSlice(db, { steps: [wikiMeta], clock: instantClock(), send });
    expect(urls.slice(1).map(titlesOf)).toEqual([['Entropia']]);
    const after = await stored(db);
    expect(after.pages.map((p) => p.key).sort()).toEqual([key('it', 'Calore'), key('it', 'Entropia'), key('it', 'Pagina che non esiste')]);
    expect(after.jobs.map((j) => [j.key, j.state]).sort()).toEqual([
      [key('it', 'Calore'), 'done'],
      [key('it', 'Entropia'), 'done'],
      [key('it', 'Pagina che non esiste'), 'done'],
    ]);
  });
});

describe('title hashes', () => {
  it('parse article topics only, scaled to 0..1', () => {
    expect(
      parseTopics([
        'classification.prediction.articletopic/STEM.Physics|890',
        'classification.prediction.articletopic/Culture.Literature',
        'classification.prediction.articlecountry/Italy|700',
        'classification.prediction.articletopic/STEM.Physics|120',
        'classification.prediction.articletopic/Broken|abc',
        42,
      ]),
    ).toEqual({ 'STEM.Physics': 0.89, 'Culture.Literature': 0.001 });
    expect(parseTopics(undefined)).toEqual({});
  });

  it('hash a title with its language, as MediaWiki writes it', () => {
    expect(titleHash('it', 'Teoria_del calore')).toBe(titleHash('it', 'Teoria del calore'));
    expect(titleHash('it', 'teoria del calore')).toBe(titleHash('it', 'Teoria del calore'));
    expect(titleHash('it', 'Roma')).not.toBe(titleHash('en', 'Roma'));
    expect(titleHash('it', 'Calore')).not.toBe(titleHash('it', 'Colore'));
    expect(Number.isSafeInteger(titleHash('it', 'Calore'))).toBe(true);
    expect(normalizeWikiTitle('  ßeta  ')).toBe('ßeta');
    expect(normalizeWikiTitle('Café')).toBe('Café');
  });
});
