// `wiki-links` (src/enrich/wikipedia.ts) on fake-indexeddb, against invented answers in the shape
// of the real API (`formatversion=2`, `prop=links`, at most 500 links per call, `plcontinue`),
// and the 53-bit title hashes that links are matched with (src/core/hash.ts).

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { runSlice, type Clock, type Send } from '../../src/background/queue';
import { linksTo, sortedHashes, titleHash } from '../../src/core/hash';
import type { Facts, Job, Page } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { mergePages, recordVisits } from '../../src/db/record';
import type { EnrichRequest, HttpResult } from '../../src/enrich/http';
import type { StepContext } from '../../src/enrich/steps';
import { STEPS } from '../../src/enrich/steps';
import { MAX_LINK_CALLS, WIKI_LINKS_VERSION, wikiLinks, wikiMeta } from '../../src/enrich/wikipedia';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;
/** The most links one call of `prop=links` gives. */
const PER_CALL = 500;

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `wiki-links-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

function key(lang: string, title: string): string {
  return `wiki:${lang}:${title}`;
}

async function visit(db: ArchiveDb, lang: string, titles: readonly string[], start = T0): Promise<void> {
  await recordVisits(
    db,
    titles.map((title, i) => ({
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`,
      time: start + i * MINUTE,
      how: 'typed' as const,
      source: 'live' as const,
    })),
  );
}

function job(lang: string, title: string, step: Job['step'] = 'wiki-links'): Job {
  return { key: key(lang, title), step, state: 'waiting', attempts: 0, notBefore: 0, host: `${lang}.wikipedia.org`, lastVisit: T0, version: 0 };
}

function ok(body: unknown): HttpResult {
  return { kind: 'ok', status: 200, text: JSON.stringify(body) };
}

/**
 * An invented wiki answering `prop=links` as the real API does: the page asked, through its
 * redirect if it is one, its links in pages of 500 with a `plcontinue` naming the next one.
 */
function linkWiki(articles: Record<string, string[]>, redirects: Record<string, string> = {}): (url: string) => HttpResult {
  return (url) => {
    const params = new URL(url).searchParams;
    expect(params.get('prop')).toBe('links');
    expect(params.get('pllimit')).toBe('max');
    expect(params.get('plnamespace')).toBe('0');
    const asked = params.get('titles') ?? '';
    const title = params.get('redirects') === '1' ? (redirects[asked] ?? asked) : asked;
    const links = articles[title];
    const query: Record<string, unknown> = {};
    if (title !== asked) query['redirects'] = [{ from: asked, to: title }];
    if (links === undefined) {
      query['pages'] = [{ ns: 0, title, missing: true }];
      return ok({ batchcomplete: true, query });
    }
    const token = (i: number): string => `7001|0|${(links[i] ?? '').replaceAll(' ', '_')}`;
    const from = params.get('plcontinue');
    const start = from === null ? 0 : links.findIndex((_, i) => token(i) === from);
    expect(start).toBeGreaterThanOrEqual(0);
    const part = links.slice(start, start + PER_CALL).map((link) => ({ ns: 0, title: link }));
    query['pages'] = [{ pageid: 7001, ns: 0, title, links: part }];
    const more = start + PER_CALL < links.length;
    return ok(more ? { continue: { plcontinue: token(start + PER_CALL), continue: '||' }, query } : { batchcomplete: true, query });
  };
}

interface Asked {
  urls: string[];
  context: StepContext;
}

/** A step context whose requests `answer` replies to; `stopAt`, if given, is a call that never returns. */
function contextFor(db: ArchiveDb, answer: (url: string) => HttpResult, stopAt?: number): Asked {
  const urls: string[] = [];
  const context: StepContext = {
    db,
    signal: new AbortController().signal,
    now: () => T0 + 10 * MINUTE,
    request(request: EnrichRequest) {
      urls.push(request.url);
      // The worker stopped while this call was in flight: nothing after it runs.
      if (urls.length === stopAt) return Promise.reject(new Error('the worker stopped'));
      const result = answer(request.url);
      if (result.kind === 'throttled') throw new Error('not in these tests');
      return Promise.resolve(result);
    },
  };
  return { urls, context };
}

function factsOf(db: ArchiveDb, of: string): Promise<Facts | undefined> {
  return read(db, ['facts'], (tx) => tx.objectStore('facts').get(of));
}

function hashes(lang: string, titles: readonly string[]): number[] {
  return [...sortedHashes(titles.map((title) => titleHash(lang, title)))];
}

/** `n` link titles, in the order the API lists them. */
function linkTitles(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `Grandezza ${String(i + 1).padStart(4, '0')}`);
}

const plcontinue = (url: string): string | null => new URL(url).searchParams.get('plcontinue');

describe('wiki-links', () => {
  it('is among the steps the queue runs, one article per run, for Wikipedia articles only', () => {
    expect(STEPS).toContain(wikiLinks);
    expect(wikiLinks.batch ?? 1).toBe(1);
    const page = (fields: Partial<Page>): Page => ({ key: 'k', site: 'wikipedia', kind: 'article', url: '', title: '', lang: 'it', firstVisit: 0, lastVisit: 0, visitCount: 1, ...fields });
    expect(wikiLinks.host(page({}))).toBe('it.wikipedia.org');
    expect(wikiLinks.host(page({ kind: 'other' }))).toBeUndefined();
    expect(wikiLinks.host(page({ site: 'treccani' }))).toBeUndefined();
  });

  it('follows continue across calls and saves every link as a hash of its title', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Elenco']);
    const links = linkTitles(1203);
    const { urls, context } = contextFor(db, linkWiki({ Elenco: links }));
    const outcomes = await wikiLinks.run([job('it', 'Elenco')], context);

    expect(outcomes.get(key('it', 'Elenco'))).toEqual({ kind: 'done' });
    expect(urls.map(plcontinue)).toEqual([null, '7001|0|Grandezza_0501', '7001|0|Grandezza_1001']);
    expect(new URL(urls[0] ?? '').host).toBe('it.wikipedia.org');
    const facts = await factsOf(db, key('it', 'Elenco'));
    expect(facts?.linkHashes).toBeInstanceOf(Float64Array);
    expect([...(facts?.linkHashes ?? [])]).toEqual(hashes('it', links));
    expect(facts?.linksCursor).toBeUndefined();
    expect(facts?.status).toBe('partial');
  });

  it('goes on from where a stopped worker left a long article, and keeps the last complete list until it ends', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Elenco']);
    const old = hashes('it', ['Vecchio collegamento']);
    await write(db, ['facts'], (tx) =>
      tx.objectStore('facts').put({
        key: key('it', 'Elenco'), rawTopics: {}, categories: [], tags: [], concepts: [], linkHashes: Float64Array.from(old),
        titleHashes: new Float64Array(), status: 'partial', fetchedAt: T0, version: 1,
      }),
    );
    const links = linkTitles(1203);
    const answer = linkWiki({ Elenco: links });

    // Stopped during the second call: the first call's links and position are saved.
    const first = contextFor(db, answer, 2);
    await expect(wikiLinks.run([job('it', 'Elenco')], first.context)).rejects.toThrow('the worker stopped');
    const midway = await factsOf(db, key('it', 'Elenco'));
    expect(midway?.linksCursor).toEqual({ version: WIKI_LINKS_VERSION, next: { plcontinue: '7001|0|Grandezza_0501', continue: '||' }, hashes: Float64Array.from(hashes('it', links.slice(0, 500))) });
    expect([...(midway?.linkHashes ?? [])]).toEqual(old);

    // The next worker asks only what is left.
    const second = contextFor(db, answer);
    const outcomes = await wikiLinks.run([job('it', 'Elenco')], second.context);
    expect(outcomes.get(key('it', 'Elenco'))).toEqual({ kind: 'done' });
    expect(second.urls.map(plcontinue)).toEqual(['7001|0|Grandezza_0501', '7001|0|Grandezza_1001']);
    const facts = await factsOf(db, key('it', 'Elenco'));
    expect([...(facts?.linkHashes ?? [])]).toEqual(hashes('it', links));
    expect(facts?.linksCursor).toBeUndefined();
  });

  it('starts again a fetch an older version began, and gives the same facts when it runs twice', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Elenco']);
    const links = linkTitles(700);
    await write(db, ['facts'], (tx) =>
      tx.objectStore('facts').put({
        key: key('it', 'Elenco'), rawTopics: {}, categories: [], tags: [], concepts: [], linkHashes: new Float64Array(),
        titleHashes: new Float64Array(), status: 'partial', fetchedAt: T0, version: 1,
        linksCursor: { version: WIKI_LINKS_VERSION - 1, next: { plcontinue: '7001|0|Altro', continue: '||' }, hashes: Float64Array.from([1, 2]) },
      }),
    );
    const { urls, context } = contextFor(db, linkWiki({ Elenco: links }));
    await wikiLinks.run([job('it', 'Elenco')], context);
    expect(urls.map(plcontinue)).toEqual([null, '7001|0|Grandezza_0501']);
    const once = await factsOf(db, key('it', 'Elenco'));
    expect([...(once?.linkHashes ?? [])]).toEqual(hashes('it', links));

    await wikiLinks.run([job('it', 'Elenco')], context);
    expect(await factsOf(db, key('it', 'Elenco'))).toEqual(once);
  });

  it('keeps what wiki-meta saved, and wiki-meta keeps the links', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Calore']);
    const { context } = contextFor(db, linkWiki({ Calore: ['Entropia'] }));
    await wikiLinks.run([job('it', 'Calore')], context);
    const meta = contextFor(db, () => ok({ batchcomplete: true, query: { pages: [{ pageid: 2, ns: 0, title: 'Calore', pageprops: { wikibase_item: 'Q900000002' } }] } }));
    await wikiMeta.run([job('it', 'Calore', 'wiki-meta')], meta.context);
    const facts = await factsOf(db, key('it', 'Calore'));
    expect(facts?.qid).toBe('Q900000002');
    expect([...(facts?.linkHashes ?? [])]).toEqual(hashes('it', ['Entropia']));

    await wikiLinks.run([job('it', 'Calore')], context);
    expect((await factsOf(db, key('it', 'Calore')))?.qid).toBe('Q900000002');
  });

  it('saves no links for a missing page, and nothing for a key that became an alias meanwhile', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Pagina che non esiste', 'Teoria del calore', 'Calore']);
    const { urls, context } = contextFor(db, linkWiki({ Calore: ['Entropia'] }));
    expect((await wikiLinks.run([job('it', 'Pagina che non esiste')], context)).get(key('it', 'Pagina che non esiste'))).toEqual({ kind: 'done' });
    expect((await factsOf(db, key('it', 'Pagina che non esiste')))?.linkHashes).toEqual(new Float64Array());

    await mergePages(db, key('it', 'Teoria del calore'), key('it', 'Calore'));
    urls.length = 0;
    expect((await wikiLinks.run([job('it', 'Teoria del calore')], context)).get(key('it', 'Teoria del calore'))).toEqual({ kind: 'done' });
    expect(urls).toHaveLength(1);
    expect(await factsOf(db, key('it', 'Teoria del calore'))).toBeUndefined();
  });

  it('ends a try that reads too many calls as a retry that the next try continues', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Lunghissimo']);
    const links = linkTitles(PER_CALL * MAX_LINK_CALLS + 1);
    const answer = linkWiki({ Lunghissimo: links });
    const first = contextFor(db, answer);
    const outcome = (await wikiLinks.run([job('it', 'Lunghissimo')], first.context)).get(key('it', 'Lunghissimo'));
    expect(outcome?.kind).toBe('retry');
    expect(first.urls).toHaveLength(MAX_LINK_CALLS);
    const second = contextFor(db, answer);
    expect((await wikiLinks.run([job('it', 'Lunghissimo')], second.context)).get(key('it', 'Lunghissimo'))).toEqual({ kind: 'done' });
    expect(second.urls).toHaveLength(1);
    expect((await factsOf(db, key('it', 'Lunghissimo')))?.linkHashes).toHaveLength(links.length);
  });

  it('runs in the queue after wiki-meta, for every visited article', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Entropia', 'Calore']);
    let time = T0 + 10 * MINUTE;
    const clock: Clock = {
      now: () => time,
      sleep: (ms) => {
        time += ms;
        return Promise.resolve();
      },
    };
    const links = linkWiki({ Entropia: ['Calore'], Calore: ['Entropia'] });
    const urls: string[] = [];
    const send: Send = (request) => {
      urls.push(request.url);
      const params = new URL(request.url).searchParams;
      if (params.get('prop') === 'links') return Promise.resolve(links(request.url));
      const pages = (params.get('titles') ?? '').split('|').map((title, i) => ({ pageid: i + 1, ns: 0, title }));
      return Promise.resolve(ok({ batchcomplete: true, query: { pages } }));
    };
    await runSlice(db, { steps: STEPS, clock, send });
    expect(urls.map((url) => new URL(url).searchParams.get('prop')?.split('|')[0])).toEqual(['cirrusdoc', 'links', 'links']);
    const jobs = await read(db, ['jobs'], (tx) => tx.objectStore('jobs').getAll());
    // The answers give no topics and no Wikidata id: `topic-fallback` (task 3.6) moved both pages
    // to the topic model's lane, which the next slice runs.
    expect(jobs.map((j) => [j.key, j.step, j.state, j.host]).sort()).toEqual([
      [key('it', 'Calore'), 'topic-fallback', 'waiting', 'api.wikimedia.org'],
      [key('it', 'Calore'), 'wiki-links', 'done', 'it.wikipedia.org'],
      [key('it', 'Calore'), 'wiki-meta', 'done', 'it.wikipedia.org'],
      [key('it', 'Entropia'), 'topic-fallback', 'waiting', 'api.wikimedia.org'],
      [key('it', 'Entropia'), 'wiki-links', 'done', 'it.wikipedia.org'],
      [key('it', 'Entropia'), 'wiki-meta', 'done', 'it.wikipedia.org'],
    ]);
    const entropia = await factsOf(db, key('it', 'Entropia'));
    const calore = await factsOf(db, key('it', 'Calore'));
    expect(linksTo(entropia?.linkHashes ?? new Float64Array(), calore?.titleHashes ?? new Float64Array())).toBe(true);
  });
});

describe('matching links to pages', () => {
  it('matches a link written through a redirect to its target', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Entropia', 'Calore', 'Termodinamica']);
    // Calore, with the redirect "Teoria del calore" into it.
    const meta = contextFor(db, () =>
      ok({
        batchcomplete: true,
        query: {
          pages: [
            { pageid: 2, ns: 0, title: 'Calore', redirects: [{ ns: 0, title: 'Teoria del calore' }] },
            { pageid: 3, ns: 0, title: 'Termodinamica' },
          ],
        },
      }),
    );
    await wikiMeta.run([job('it', 'Calore', 'wiki-meta'), job('it', 'Termodinamica', 'wiki-meta')], meta.context);
    // Entropia's article links to the redirect, not to Calore itself.
    const { context } = contextFor(db, linkWiki({ Entropia: ['Disordine', 'Teoria del calore'] }));
    await wikiLinks.run([job('it', 'Entropia')], context);

    const entropia = await factsOf(db, key('it', 'Entropia'));
    const calore = await factsOf(db, key('it', 'Calore'));
    const termodinamica = await factsOf(db, key('it', 'Termodinamica'));
    if (entropia === undefined || calore === undefined || termodinamica === undefined) throw new Error('facts missing');
    expect(entropia.linkHashes).not.toContain(titleHash('it', 'Calore'));
    expect(linksTo(entropia.linkHashes, calore.titleHashes)).toBe(true);
    expect(linksTo(entropia.linkHashes, termodinamica.titleHashes)).toBe(false);
  });

  it('does not match the same title in two languages', async () => {
    const db = await fresh();
    await visit(db, 'it', ['Entropia', 'Roma']);
    await visit(db, 'en', ['Roma']);
    const meta = (title: string) => () => ok({ batchcomplete: true, query: { pages: [{ pageid: 9, ns: 0, title }] } });
    await wikiMeta.run([job('it', 'Roma', 'wiki-meta')], contextFor(db, meta('Roma')).context);
    await wikiMeta.run([job('en', 'Roma', 'wiki-meta')], contextFor(db, meta('Roma')).context);
    await wikiLinks.run([job('it', 'Entropia')], contextFor(db, linkWiki({ Entropia: ['Roma'] })).context);

    const entropia = await factsOf(db, key('it', 'Entropia'));
    const italian = await factsOf(db, key('it', 'Roma'));
    const english = await factsOf(db, key('en', 'Roma'));
    if (entropia === undefined || italian === undefined || english === undefined) throw new Error('facts missing');
    expect(linksTo(entropia.linkHashes, italian.titleHashes)).toBe(true);
    expect(linksTo(entropia.linkHashes, english.titleHashes)).toBe(false);
  });

  it('finds no collision among 2 million generated titles', () => {
    // Two-letter syllables, accented ones included: every title below is a different string,
    // and neighbours differ by a letter or two, the case a weak hash collides on.
    const syllables = [
      'ba', 'ce', 'di', 'fo', 'gu', 'la', 'me', 'ni', 'po', 'ru', 'sa', 'te', 'vi', 'zo', 'ca', 'de',
      'fi', 'go', 'lu', 'ma', 'ne', 'pi', 'ro', 'su', 'ta', 've', 'zi', 'tà', 'rè', 'ðo', 'ün', 'ço',
      'an', 'el', 'in', 'or', 'us', 'ar', 'en', 'il',
    ];
    const words = syllables.flatMap((a) => syllables.map((b) => a + b));
    const N = 2_000_000;
    const all = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const first = words[i % words.length] ?? '';
      const second = words[Math.floor(i / words.length)] ?? '';
      all[i] = titleHash('it', `${first} di ${second}`);
    }
    all.sort();
    let collisions = 0;
    for (let i = 1; i < N; i++) if (all[i] === all[i - 1]) collisions++;
    expect(collisions).toBe(0);
    expect(all.every((hash) => Number.isSafeInteger(hash) && hash >= 0)).toBe(true);
    // Every title above is distinct: the words are 4 letters, and 1,600 × 1,250 ≥ 2 million.
    expect(words.length * Math.ceil(N / words.length)).toBeGreaterThanOrEqual(N);
    expect(new Set(words).size).toBe(words.length);
  }, 60_000);
});
