// `treccani` and `ilpost` (src/enrich/treccani.ts, ilpost.ts, site-page.ts): their readers on
// invented pages of the real structure (BRIEF.md section 3), complete, partial and changed, and
// the steps in the queue on fake-indexeddb, reading a page from its tab when the tab's data is
// the page's own, and fetching it otherwise.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { runSlice, type Clock, type Send } from '../../src/background/queue';
import { keyHash, linksTo, sortedHashes } from '../../src/core/hash';
import { identifyPage } from '../../src/core/keys';
import type { Facts, Job } from '../../src/core/types';
import { openArchive, read, write, type ArchiveDb } from '../../src/db/index';
import { recordVisits } from '../../src/db/record';
import type { HttpResult } from '../../src/enrich/http';
import { ilPost, readIlPost } from '../../src/enrich/ilpost';
import { pageSource } from '../../src/enrich/nextdata';
import { sourceFromTab, titleAfter } from '../../src/enrich/site-page';
import { STEPS, type StepContext } from '../../src/enrich/steps';
import type { TabPage } from '../../src/enrich/tab-page';
import { entryLinks, readTreccani, treccani, TRECCANI_VERSION } from '../../src/enrich/treccani';
import { ilPostSite } from '../fixtures/sites/ilpost';
import { escapeHtml, nextData, type FixtureResponse, type Site } from '../fixtures/sites/site';
import { treccaniSite } from '../fixtures/sites/treccani';

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
const MINUTE = 60_000;

const ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const CALORE = 'https://www.treccani.it/enciclopedia/calore/';
const FABBRICA = 'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/';
const ESTATE = 'https://www.ilpost.it/2026/07/02/estate-calda-termodinamica/';

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

/** The fixture site's answer for `url`, as HTML. */
function fixture(url: string): string {
  const address = new URL(url);
  const site: Site = address.hostname === 'www.treccani.it' ? treccaniSite : ilPostSite;
  return site({ method: 'GET', host: address.hostname, url: address, headers: {}, body: '' }).body ?? '';
}

/** A page as Next.js writes one: `data` in `__NEXT_DATA__`, the head title given. */
function page(data: unknown, head = '<title>Pagina - Treccani</title>', body = '<main></main>'): string {
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8">${head}</head><body><div id="__next">${body}</div>${nextData(data)}</body></html>`;
}

function treccaniData(data: Record<string, unknown>, slug = 'prova'): unknown {
  return { props: { pageProps: { data }, __N_SSP: true }, page: '/enciclopedia/[slug]', query: { slug }, buildId: 'x', isFallback: false, gssp: true };
}

function ilPostData(data: Record<string, unknown>): unknown {
  return { props: { pageProps: { data: { data } } }, page: '/[...slug]', query: { slug: ['2026', '01', '01', 'prova'] } };
}

const ENTRY_KEY = 'treccani:enciclopedia/prova';

describe('readTreccani', () => {
  it('reads a complete entry: headword, work, categories, tags and links to other entries', () => {
    const reading = readTreccani(pageSource(fixture(ENTROPIA)), key(ENTROPIA));
    expect(reading).toEqual({
      title: 'entropia',
      work: 'Enciclopedia on line',
      categories: ['Scienze', 'Fisica'],
      tags: ['termodinamica', 'calore'],
      linkHashes: sortedHashes([keyHash(key(CALORE))]),
      titleHashes: sortedHashes([keyHash(key(ENTROPIA))]),
    });
    // The link matches the entry it names, through the entry's own title hashes.
    const calore = readTreccani(pageSource(fixture(CALORE)), key(CALORE));
    expect(linksTo(reading?.linkHashes ?? new Float64Array(), calore?.titleHashes ?? new Float64Array())).toBe(true);
  });

  it('keeps every category and tag once, cat1 and cat2 only', () => {
    const reading = readTreccani(
      pageSource(
        page(
          treccaniData({
            title: 'prova',
            categories: [
              { cat1_label: 'Scienze', cat2_label: 'Fisica', cat3_label: 'Ottica' },
              { cat1_label: 'Scienze', cat2_label: 'Chimica', cat3_label: 'Fisica' },
            ],
            tags: [{ label: 'luce' }, { label: ' luce ' }, { label: 'colore' }],
          }),
        ),
      ),
      ENTRY_KEY,
    );
    expect(reading?.categories).toEqual(['Scienze', 'Fisica', 'Chimica']);
    expect(reading?.tags).toEqual(['luce', 'colore']);
  });

  it('reads a partial entry: what is missing or of another type is left out', () => {
    const reading = readTreccani(
      pageSource(page(treccaniData({ categories: [{ cat1_label: 'Storia' }, 'Geografia', null, { cat2_label: 42 }], tags: 'luce', content: 7, opera: '' }))),
      ENTRY_KEY,
    );
    // Without a headword in the data, the head's title stands in, without the site's name.
    expect(reading).toEqual({ title: 'Pagina', categories: ['Storia'], tags: [], linkHashes: new Float64Array(), titleHashes: sortedHashes([keyHash(ENTRY_KEY)]) });
    expect(readTreccani(pageSource(page(treccaniData({}), '')), ENTRY_KEY)).toEqual({
      categories: [],
      tags: [],
      linkHashes: new Float64Array(),
      titleHashes: sortedHashes([keyHash(ENTRY_KEY)]),
    });
  });

  it('reads nothing from a changed structure, or a page without data', () => {
    const changed = [
      { props: { pageProps: { entry: { title: 'prova' } } }, page: '/enciclopedia/[slug]', query: { slug: 'prova' } },
      { props: { pageProps: { data: [{ title: 'prova' }] } } },
      { props: { pageProps: { data: 'prova' } } },
      { props: [] },
      [],
      'prova',
    ];
    for (const data of changed) expect(readTreccani(pageSource(page(data)), ENTRY_KEY)).toBeUndefined();
    expect(readTreccani(pageSource('<html><head><title>prova</title></head><body></body></html>'), ENTRY_KEY)).toBeUndefined();
    expect(readTreccani(pageSource('<script id="__NEXT_DATA__">{"props":</script>'), ENTRY_KEY)).toBeUndefined();
  });

  it('decodes HTML entities in titles, work, categories and tags, once', () => {
    const reading = readTreccani(
      pageSource(
        page(
          treccaniData({
            title: 'L&#39;Aquila &amp; dintorni',
            opera: 'Enciclopedia dell&rsquo;Arte',
            categories: [{ cat1_label: 'Citt&agrave;', cat2_label: 'Storia &amp;amp; arte' }],
            tags: [{ label: '&laquo;borghi&raquo;' }],
          }),
        ),
      ),
      ENTRY_KEY,
    );
    expect(reading).toMatchObject({ title: "L'Aquila & dintorni", work: 'Enciclopedia dell’Arte', categories: ['Città', 'Storia &amp; arte'], tags: ['«borghi»'] });
    // In the head's title too, where the browser would decode them.
    expect(readTreccani(pageSource(page(treccaniData({}), '<title>Perch&eacute; &amp;lt;no&amp;gt; - Treccani</title>')), ENTRY_KEY)?.title).toBe('Perché &lt;no&gt;');
  });

  it('keeps text that looks like markup as text, and finds no link in it', () => {
    const reading = readTreccani(
      pageSource(
        page(
          treccaniData({
            title: '<script>alert("x")</script> <b>grassetto</b>',
            tags: [{ label: '<img src=x onerror=alert(1)>' }],
            content: [
              `<p>${escapeHtml('<a href="/enciclopedia/falso/">falso</a>')}</p>`,
              '<!-- 1 > 0 <a href="/enciclopedia/commento/">commento</a> -->',
              '<p data-x=\'<a href="/enciclopedia/attributo/">\'>testo</p>',
              '<script>document.write(\'<a href="/enciclopedia/script/">\')</script>',
              '<p>Vedi <a class="voce" href="/enciclopedia/vero/">vero</a>.</p>',
            ].join(''),
          }),
        ),
      ),
      ENTRY_KEY,
    );
    expect(reading?.title).toBe('<script>alert("x")</script> <b>grassetto</b>');
    expect(reading?.tags).toEqual(['<img src=x onerror=alert(1)>']);
    expect(reading?.linkHashes).toEqual(sortedHashes([keyHash('treccani:enciclopedia/vero')]));
  });
});

describe('entryLinks', () => {
  it('keeps links to entries, in any form of their address, once, and not to the entry itself', () => {
    const content = [
      '<a href="/enciclopedia/Calore/">calore</a>',
      '<a href="/enciclopedia/calore">calore</a>',
      '<a href="https://www.treccani.it/enciclopedia/calore/#storia">calore</a>',
      '<a href="//treccani.it/enciclopedia/calore/?ref=x">calore</a>',
      '<a href="/enciclopedia/entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)/">entropia</a>',
      '<a href="../vocabolario/caldo/">caldo</a>',
      '<a href="/enciclopedia/Prova/">se stessa</a>',
      '<a href="/enciclopedia/scienze_naturali_e_matematiche/fisica/">elenco</a>',
      '<a href="/magazine/lingua/articolo.html">rivista</a>',
      '<a href="https://it.wikipedia.org/wiki/Calore">Wikipedia</a>',
      '<a href="https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/">Il Post</a>',
      '<a href="javascript:void(0)">niente</a>',
      '<a href="http://[::1">rotto</a>',
      '<a name="ancora">senza indirizzo</a>',
      '<a href="/enciclopedia/c&amp;a/">entità</a>',
    ].join(' ');
    expect(entryLinks(content, ENTRY_KEY)).toEqual([
      'treccani:enciclopedia/calore',
      'treccani:enciclopedia/entropia_(enciclopedia-della-scienza-e-della-tecnica)',
      'treccani:vocabolario/caldo',
      'treccani:enciclopedia/c&a',
    ]);
  });
});

describe('readIlPost', () => {
  it('reads a complete article: headline, main category and tags', () => {
    expect(readIlPost(pageSource(fixture(FABBRICA)))).toEqual({
      title: 'Chiude la fabbrica di biciclette di Valmora',
      categories: ['Economia'],
      tags: ['biciclette', 'crisi industria'],
    });
  });

  it('reads a partial article: the categories stand in for a missing main category', () => {
    const taxonomy = { data: [{ name: 'Scienza', taxonomy: 'category' }, { name: 'calore', taxonomy: 'post_tag' }, { name: 'Italia', taxonomy: 'category' }, { taxonomy: 'post_tag' }, 'x'] };
    expect(readIlPost(pageSource(page(ilPostData({ taxonomy_info: taxonomy }), '<title>Un titolo - Il Post</title>')))).toEqual({
      title: 'Un titolo',
      categories: ['Scienza', 'Italia'],
      tags: ['calore'],
    });
    expect(readIlPost(pageSource(page(ilPostData({ main: { data: {} }, taxonomy_info: { data: 'x' } }), '')))).toEqual({ categories: [], tags: [] });
  });

  it('reads nothing from a changed structure', () => {
    for (const data of [{ props: { pageProps: { data: { main: {} } } } }, { props: { pageProps: { post: {} } } }, { props: { pageProps: { data: { data: [] } } } }]) {
      expect(readIlPost(pageSource(page(data)))).toBeUndefined();
    }
    expect(readIlPost(pageSource('<html><head><title>x</title></head></html>'))).toBeUndefined();
  });

  it('decodes HTML entities in the headline and the tags, and keeps markup-like text as text', () => {
    const data = ilPostData({ main: { data: { main_category: 'Cultura &amp; spettacoli' } }, taxonomy_info: { data: [{ name: '&lt;tag&gt;', taxonomy: 'post_tag' }] } });
    const head = `<meta property="og:title" content="${escapeHtml("Perché d'estate <il caffè> &amp;")}">`;
    expect(readIlPost(pageSource(page(data, head)))).toEqual({ title: "Perché d'estate <il caffè> &amp;", categories: ['Cultura & spettacoli'], tags: ['<tag>'] });
  });
});

describe('sourceFromTab', () => {
  const tab = (url: string, data: unknown, title = 'Titolo'): TabPage => ({ url, nextData: JSON.stringify(data), title });

  it('takes the tab whose data was made for the address it shows', () => {
    const source = sourceFromTab(tab(`${ENTROPIA}#storia`, treccaniData({ title: 'entropia' }, 'Entropia'), '  entropia \n- Treccani '), key(ENTROPIA), 'www.treccani.it');
    expect(source).toMatchObject({ data: { props: { pageProps: { data: { title: 'entropia' } } } }, title: 'entropia - Treccani' });
  });

  it('refuses the data of the page shown before an in-page navigation', () => {
    expect(sourceFromTab(tab(CALORE, treccaniData({ title: 'entropia' }, 'entropia')), key(CALORE), 'www.treccani.it')).toBeUndefined();
    const before = { props: { pageProps: { data: { data: {} } } }, page: '/[...slug]', query: { slug: ['2026', '03', '14', 'fabbrica-di-biciclette-valmora'] } };
    expect(sourceFromTab(tab(ESTATE, before), key(ESTATE), 'www.ilpost.it')).toBeUndefined();
    expect(sourceFromTab(tab(FABBRICA, before), key(FABBRICA), 'www.ilpost.it')).toBeDefined();
  });

  it('refuses a tab that shows another page by now, data that cannot say whose it is, or none', () => {
    expect(sourceFromTab(tab(CALORE, treccaniData({}, 'calore')), key(ENTROPIA), 'www.treccani.it')).toBeUndefined();
    expect(sourceFromTab(tab(ENTROPIA, { props: { pageProps: { data: {} } } }), key(ENTROPIA), 'www.treccani.it')).toBeUndefined();
    expect(sourceFromTab({ url: ENTROPIA, nextData: null, title: 'x' }, key(ENTROPIA), 'www.treccani.it')).toBeUndefined();
    expect(sourceFromTab({ url: ENTROPIA, nextData: '{', title: 'x' }, key(ENTROPIA), 'www.treccani.it')).toBeUndefined();
  });
});

describe('titleAfter', () => {
  const stored = { key: 'k', site: 'treccani' as const, kind: 'article' as const, url: 'u', title: 'entropia', firstVisit: 0, lastVisit: 0, visitCount: 1 };

  it('gives the site’s title to a page titled from its address, and keeps the own title that sorts first', () => {
    expect(titleAfter(stored, 'Entropia (fisica)', 'entropia')).toBe('Entropia (fisica)');
    expect(titleAfter({ ...stored, title: 'entropia - Treccani' }, 'entropia', 'entropia')).toBe('entropia - Treccani');
    expect(titleAfter({ ...stored, title: 'Entropia - Treccani' }, 'Entropia', 'entropia')).toBe('Entropia');
    expect(titleAfter({ ...stored, title: 'Entropia' }, 'Entropia - Treccani', 'entropia')).toBe('Entropia');
  });
});

// ---- The steps in the queue ----

let counter = 0;
const open: ArchiveDb[] = [];

async function fresh(): Promise<ArchiveDb> {
  const db = await openArchive({ name: `site-pages-${String(++counter)}` });
  open.push(db);
  return db;
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

async function visit(db: ArchiveDb, urls: readonly string[], title?: string): Promise<void> {
  await recordVisits(
    db,
    urls.map((url, i) => ({ url, time: T0 + i * MINUTE, how: 'typed' as const, source: 'live' as const, ...(title === undefined ? {} : { title }) })),
  );
}

function asResult(response: FixtureResponse): HttpResult {
  if (response.status >= 300 && response.status < 400) return { kind: 'error', status: response.status, reason: 'The server sent the request elsewhere' };
  if (response.status !== 200) return { kind: 'error', status: response.status, reason: `HTTP ${String(response.status)}` };
  return { kind: 'ok', status: 200, text: response.body ?? '' };
}

interface Bench {
  urls: string[];
  send: Send;
  clock: Clock;
}

/** The fixture sites, or `answer` in their place. */
function bench(answer: (url: string) => HttpResult = (url) => asResult({ status: 200, body: fixture(url) })): Bench {
  let time = T0 + 10 * MINUTE;
  const urls: string[] = [];
  return {
    urls,
    send: (request) => {
      urls.push(request.url);
      return Promise.resolve(answer(request.url));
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

async function factsOf(db: ArchiveDb, of: string): Promise<Facts | undefined> {
  return read(db, ['facts'], (tx) => tx.objectStore('facts').get(of));
}

async function jobOf(db: ArchiveDb, of: string, step: Job['step']): Promise<Job | undefined> {
  return read(db, ['jobs'], (tx) => tx.objectStore('jobs').get([of, step]));
}

async function titleOf(db: ArchiveDb, of: string): Promise<string | undefined> {
  return (await read(db, ['pages'], (tx) => tx.objectStore('pages').get(of)))?.title;
}

describe('the treccani and ilpost steps', () => {
  it('are among the queue’s steps, for entries and articles only', () => {
    expect(STEPS).toContain(treccani);
    expect(STEPS).toContain(ilPost);
    const pageOf = (url: string): Parameters<typeof treccani.host>[0] => {
      const identity = identifyPage(url);
      if (identity === null) throw new Error(url);
      return { ...identity, firstVisit: 0, lastVisit: 0, visitCount: 1 };
    };
    expect(treccani.host(pageOf(ENTROPIA))).toBe('www.treccani.it');
    expect(treccani.host(pageOf('https://www.treccani.it/vocabolario/caldo/'))).toBe('www.treccani.it');
    expect(treccani.host(pageOf('https://www.treccani.it/magazine/lingua/articolo.html'))).toBeUndefined();
    expect(treccani.host(pageOf('https://www.treccani.it/enciclopedia/scienze_naturali_e_matematiche/fisica/'))).toBeUndefined();
    expect(treccani.host(pageOf(FABBRICA))).toBeUndefined();
    expect(ilPost.host(pageOf(FABBRICA))).toBe('www.ilpost.it');
    expect(ilPost.host(pageOf('https://www.ilpost.it/tag/wikipedia/'))).toBeUndefined();
    expect(ilPost.host(pageOf(ENTROPIA))).toBeUndefined();
  });

  it('fetch each visited page once, at the address that answers, and save what it says', async () => {
    const db = await fresh();
    await visit(db, [ENTROPIA, 'https://www.treccani.it/enciclopedia/Calore', FABBRICA]);
    const { urls, send, clock } = bench();
    await runSlice(db, { steps: [treccani, ilPost], send, clock });
    expect([...urls].sort()).toEqual([FABBRICA, CALORE, ENTROPIA].sort());

    const entropia = await factsOf(db, key(ENTROPIA));
    expect(entropia).toMatchObject({ title: 'entropia', work: 'Enciclopedia on line', categories: ['Scienze', 'Fisica'], tags: ['termodinamica', 'calore'], status: 'partial', version: TRECCANI_VERSION });
    const calore = await factsOf(db, key(CALORE));
    // Each entry links to the other.
    expect(linksTo(entropia?.linkHashes ?? new Float64Array(), calore?.titleHashes ?? new Float64Array())).toBe(true);
    expect(linksTo(calore?.linkHashes ?? new Float64Array(), entropia?.titleHashes ?? new Float64Array())).toBe(true);
    expect(await factsOf(db, key(FABBRICA))).toMatchObject({ title: 'Chiude la fabbrica di biciclette di Valmora', categories: ['Economia'], tags: ['biciclette', 'crisi industria'] });
    // The page shows the site's own title, not the one read from its address.
    expect(await titleOf(db, key(FABBRICA))).toBe('Chiude la fabbrica di biciclette di Valmora');
    for (const [url, step] of [[ENTROPIA, 'treccani'], [CALORE, 'treccani'], [FABBRICA, 'ilpost']] as const) {
      expect((await jobOf(db, key(url), step))?.state).toBe('done');
    }

    // Done: a second slice asks nothing.
    await runSlice(db, { steps: [treccani, ilPost], send, clock });
    expect(urls).toHaveLength(3);
  });

  it('read a page from its tab, without fetching it, when the tab’s data is the page’s own', async () => {
    const db = await fresh();
    await visit(db, [ENTROPIA, FABBRICA]);
    const { urls, send, clock } = bench();
    const asked: string[] = [];
    const readTab = (of: string): Promise<TabPage | undefined> => {
      asked.push(of);
      const url = of === key(ENTROPIA) ? ENTROPIA : FABBRICA;
      const html = fixture(url);
      const source = pageSource(html);
      return Promise.resolve({ url, nextData: JSON.stringify(source.data), title: source.title ?? '' });
    };
    await runSlice(db, { steps: [treccani, ilPost], send, clock, readTab });
    expect(urls).toEqual([]);
    expect(asked.sort()).toEqual([key(ENTROPIA), key(FABBRICA)].sort());
    expect(await factsOf(db, key(ENTROPIA))).toMatchObject({ title: 'entropia', tags: ['termodinamica', 'calore'] });
    expect(await factsOf(db, key(FABBRICA))).toMatchObject({ categories: ['Economia'] });
    expect((await jobOf(db, key(ENTROPIA), 'treccani'))?.state).toBe('done');
  });

  it('never store the previous page’s data under the address an in-page navigation moved to', async () => {
    const db = await fresh();
    await visit(db, [CALORE, ESTATE]);
    const { urls, send, clock } = bench();
    // The tabs moved with pushState: their addresses are new, their __NEXT_DATA__ the first page's.
    const stale = (url: string, before: string): TabPage => ({ url, nextData: JSON.stringify(pageSource(fixture(before)).data), title: 'nuovo' });
    const readTab = (of: string): Promise<TabPage | undefined> =>
      Promise.resolve(of === key(CALORE) ? stale(CALORE, ENTROPIA) : stale(ESTATE, FABBRICA));
    await runSlice(db, { steps: [treccani, ilPost], send, clock, readTab });
    expect([...urls].sort()).toEqual([ESTATE, CALORE].sort());
    expect(await factsOf(db, key(CALORE))).toMatchObject({ title: 'calore', tags: ['temperatura'] });
    expect(await factsOf(db, key(ESTATE))).toMatchObject({ categories: ['Scienza'], tags: ['termodinamica', 'calore'] });
    expect(await titleOf(db, key(ESTATE))).toBe("Perché d'estate il caffè si raffredda più lentamente");
  });

  it('fetch when no tab answers, or its reader fails', async () => {
    const db = await fresh();
    await visit(db, [ENTROPIA, CALORE]);
    const { urls, send, clock } = bench();
    const readTab = (of: string): Promise<TabPage | undefined> => (of === key(ENTROPIA) ? Promise.resolve(undefined) : Promise.reject(new Error('no reader')));
    await runSlice(db, { steps: [treccani], send, clock, readTab });
    expect([...urls].sort()).toEqual([CALORE, ENTROPIA].sort());
    expect((await factsOf(db, key(CALORE)))?.title).toBe('calore');
  });

  it('record a page that is gone as missing, retry a failure, and fail a page in a changed structure', async () => {
    const db = await fresh();
    const GONE = 'https://www.treccani.it/enciclopedia/sparita/';
    const BROKEN = 'https://www.treccani.it/enciclopedia/rotta/';
    const CHANGED = 'https://www.treccani.it/enciclopedia/cambiata/';
    await visit(db, [GONE, BROKEN, CHANGED]);
    const { urls, send, clock } = bench((url) => {
      if (url === GONE) return { kind: 'error', status: 404, reason: 'HTTP 404' };
      if (url === BROKEN) return { kind: 'error', status: 500, reason: 'HTTP 500' };
      return { kind: 'ok', status: 200, text: page({ props: { pageProps: { voce: { title: 'cambiata' } } }, page: '/enciclopedia/[slug]', query: { slug: 'cambiata' } }) };
    });
    // Stops before the backoff of the failed one is over.
    await runSlice(db, { steps: [treccani], send, clock, length: 20_000 });
    expect([...urls].sort()).toEqual([BROKEN, CHANGED, GONE].sort());
    expect(await factsOf(db, key(GONE))).toMatchObject({ status: 'missing', categories: [], tags: [] });
    expect(await jobOf(db, key(GONE), 'treccani')).toMatchObject({ state: 'done' });
    expect(await jobOf(db, key(BROKEN), 'treccani')).toMatchObject({ state: 'waiting', attempts: 1, error: 'HTTP 500' });
    expect(await factsOf(db, key(BROKEN))).toBeUndefined();
    expect(await jobOf(db, key(CHANGED), 'treccani')).toMatchObject({ state: 'failed', error: 'The page on www.treccani.it no longer has the data WikiTrace reads' });
    expect(await factsOf(db, key(CHANGED))).toBeUndefined();
  });

  it('keep what other steps saved, replace their own fields, and run twice to the same result', async () => {
    const db = await fresh();
    await visit(db, [ENTROPIA], 'entropia - Treccani');
    await write(db, ['facts'], (tx) =>
      tx.objectStore('facts').put({
        key: key(ENTROPIA),
        qid: 'Q900000009',
        rawTopics: {},
        categories: ['vecchia'],
        tags: ['vecchio'],
        concepts: ['Q900000010'],
        linkHashes: new Float64Array([1]),
        titleHashes: new Float64Array([2]),
        title: 'vecchio titolo',
        work: 'vecchia opera',
        status: 'partial',
        fetchedAt: 0,
        version: 0,
      }),
    );
    const { send, clock } = bench();
    const signal = new AbortController().signal;
    const context: StepContext = { db, signal, now: () => clock.now(), request: async (request) => (await send(request, signal)) as Exclude<HttpResult, { kind: 'throttled' }> };
    const job: Job = { key: key(ENTROPIA), step: 'treccani', state: 'waiting', attempts: 0, notBefore: 0, host: 'www.treccani.it', lastVisit: T0, version: 0 };
    expect((await treccani.run([job], context)).get(job.key)).toEqual({ kind: 'done' });
    const first = await factsOf(db, key(ENTROPIA));
    expect(first).toMatchObject({ qid: 'Q900000009', concepts: ['Q900000010'], title: 'entropia', work: 'Enciclopedia on line', categories: ['Scienze', 'Fisica'] });
    expect(first?.linkHashes).toEqual(sortedHashes([keyHash(key(CALORE))]));
    // The headword is what the address already says, so it adds nothing to the tab's title
    // (the rule of recordVisits, which keeps any order of reports to the same result).
    expect(await titleOf(db, key(ENTROPIA))).toBe('entropia - Treccani');
    await treccani.run([job], context);
    expect(await factsOf(db, key(ENTROPIA))).toEqual(first);
  });
});
