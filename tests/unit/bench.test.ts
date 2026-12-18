// The end-to-end bench's server and fixture sites, exercised from Node over loopback: fast, and
// with the bench's certificate verified rather than ignored.

import { X509Certificate } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { selfSignedCertificate } from '../e2e/cert';
import { BenchServer } from '../e2e/server';

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: BenchServer;

beforeEach(async () => {
  server = await BenchServer.start();
});

afterEach(async () => {
  await server.close();
});

/** Sends a request for `url` to the bench, as Chromium does with every host mapped to it. */
function send(url: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
  const target = new URL(url);
  const secure = target.protocol === 'https:';
  return new Promise((resolve, reject) => {
    const common = {
      host: '127.0.0.1',
      port: server.port,
      path: target.pathname + target.search,
      method: options.method ?? 'GET',
      headers: { Host: target.host, ...options.headers },
    };
    const onResponse = (response: import('node:http').IncomingMessage): void => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') });
      });
    };
    // The certificate names only the fixture hosts; for another host, check the signature but
    // not the name, as Chromium with --ignore-certificate-errors would still connect.
    const anyName = server.hosts.includes(target.hostname) ? {} : { checkServerIdentity: () => undefined };
    const req = secure
      ? httpsRequest({ ...common, ...anyName, servername: target.hostname, ca: server.certificate }, onResponse)
      : httpRequest(common, onResponse);
    req.on('error', reject);
    req.end(options.body);
  });
}

async function getJson(url: string): Promise<unknown> {
  const reply = await send(url);
  expect(reply.status, reply.body).toBe(200);
  return JSON.parse(reply.body);
}

function nextDataOf(html: string): unknown {
  const match = /<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s.exec(html);
  if (match?.[1] === undefined) throw new Error('no __NEXT_DATA__');
  return JSON.parse(match[1]);
}

const API = 'https://it.wikipedia.org/w/api.php?action=query&format=json&formatversion=2';

/** A page's `cirrusdoc` and its comment, in the layout of the real API. */
function cirrus(pageid: number, source: Record<string, unknown>): Record<string, unknown> {
  return {
    cirrusdoc: [{ index: 'itwiki_content_1700000001', type: [], id: String(pageid), version: [], source }],
    cirrusdoc_comment: 'CirrusDoc is an internal debugging format and may change without notice.',
  };
}

describe('certificate', () => {
  it('is made at test time, signed by its own key and names the hosts', () => {
    const { cert, key } = selfSignedCertificate(['it.wikipedia.org', 'www.ilpost.it']);
    const x509 = new X509Certificate(cert);
    expect(x509.verify(x509.publicKey)).toBe(true);
    expect(x509.checkHost('it.wikipedia.org')).toBe('it.wikipedia.org');
    expect(x509.checkHost('www.ilpost.it')).toBe('www.ilpost.it');
    expect(x509.checkHost('example.org')).toBeUndefined();
    expect(Date.parse(x509.validFrom)).toBeLessThan(Date.now());
    expect(Date.parse(x509.validTo)).toBeGreaterThan(Date.now());
    expect(key).toContain('BEGIN PRIVATE KEY');
    // A new pair each time: no key is ever stored.
    expect(selfSignedCertificate(['it.wikipedia.org']).key).not.toBe(key);
  });
});

describe('server', () => {
  it('logs each request with its time, host, method, path and status', async () => {
    const before = Date.now();
    await send('https://it.wikipedia.org/wiki/Entropia');
    await send('https://www.treccani.it/enciclopedia/entropia/?x=1');
    const after = Date.now();
    expect(server.requests.map(({ host, method, path, status }) => ({ host, method, path, status }))).toEqual([
      { host: 'it.wikipedia.org', method: 'GET', path: '/wiki/Entropia', status: 200 },
      { host: 'www.treccani.it', method: 'GET', path: '/enciclopedia/entropia/?x=1', status: 200 },
    ]);
    const [first, second] = server.requests;
    expect(first?.time).toBeGreaterThanOrEqual(before - 1);
    expect(second?.time).toBeGreaterThan(first?.time ?? Infinity);
    expect(second?.time).toBeLessThanOrEqual(after + 1);
    server.assertClean();
  });

  it('records a request to an unknown host as a violation, which assertClean reports', async () => {
    const reply = await send('https://unlisted.example/page');
    expect(reply.status).toBe(404);
    expect(server.violations).toEqual(['GET https://unlisted.example/page: no fixture site for this host']);
    expect(() => {
      server.assertClean();
    }).toThrow('GET https://unlisted.example/page: no fixture site for this host');
  });

  it('records an unknown path on a known host as a violation', async () => {
    expect((await send('https://it.wikipedia.org/wiki/Pagina_che_non_c%27%C3%A8')).status).toBe(404);
    expect((await send('https://www.ilpost.it/feed/')).status).toBe(404);
    expect(server.violations).toEqual([
      `GET https://it.wikipedia.org/wiki/Pagina_che_non_c%27%C3%A8: no article "Pagina che non c'è" in the fixture`,
      'GET https://www.ilpost.it/feed/: no such article in the fixture',
    ]);
  });

  it('records plain HTTP as a violation, even to a known host', async () => {
    const reply = await send('http://it.wikipedia.org/wiki/Entropia');
    expect(reply.status).toBe(404);
    expect(server.violations).toEqual([
      'GET http://it.wikipedia.org/wiki/Entropia: plain HTTP: every fixture site is HTTPS only',
    ]);
  });

  it('answers 429 with Retry-After when told to, as many times as told', async () => {
    server.tooManyRequests('it.wikipedia.org', { retryAfter: 7, times: 2 });
    const statuses: (number | string | undefined)[][] = [];
    for (let i = 0; i < 3; i++) {
      const reply = await send('https://it.wikipedia.org/wiki/Calore');
      statuses.push([reply.status, reply.headers['retry-after']]);
    }
    expect(statuses).toEqual([[429, '7'], [429, '7'], [200, undefined]]);
    // Other hosts are not affected.
    expect((await send('https://en.wikipedia.org/wiki/Heat')).status).toBe(200);
    expect(server.requests.map((entry) => entry.status)).toEqual([429, 429, 200, 200]);
    server.assertClean();
  });

  it('answers 429 without Retry-After, until told to stop', async () => {
    expect(() => {
      server.tooManyRequests('unlisted.example');
    }).toThrow('not a fixture host');
    server.tooManyRequests('www.ilpost.it');
    const article = 'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/';
    for (let i = 0; i < 3; i++) {
      const reply = await send(article);
      expect([reply.status, reply.headers['retry-after']]).toEqual([429, undefined]);
    }
    server.stopTooManyRequests('www.ilpost.it');
    expect((await send(article)).status).toBe(200);
  });
});

describe('Wikipedia pages', () => {
  it('link to each other, to redirects and to missing pages as the real site does', async () => {
    const { body } = await send('https://it.wikipedia.org/wiki/Entropia');
    expect(body).toContain('<span class="mw-page-title-main">Entropia</span>');
    expect(body).toContain('<a href="/wiki/Calore" title="Calore">calore</a>');
    expect(body).toContain('<a href="/wiki/Teoria_del_calore" class="mw-redirect" title="Teoria del calore">');
    expect(body).toContain('"wgWikibaseItemId":"Q900000001"');
    expect(body).toContain('<a href="https://en.wikipedia.org/wiki/Entropy" title="Entropy – inglese" lang="en" hreflang="en"');
    const calore = await send('https://it.wikipedia.org/wiki/Calore');
    expect(calore.body).toContain('href="/w/index.php?title=Unit%C3%A0_di_misura_del_calore&amp;action=edit&amp;redlink=1" class="new"');
  });

  it("serve a redirect with its target's content and the target's URL to put in the address bar", async () => {
    const { status, body } = await send('https://it.wikipedia.org/wiki/Teoria_del_calore');
    expect(status).toBe(200);
    expect(body).toContain('<span class="mw-page-title-main">Calore</span>');
    expect(body).toContain('"wgRedirectedFrom":"Teoria_del_calore","wgInternalRedirectTargetUrl":"/wiki/Calore"');
  });

  it('send a title written another way to its canonical URL', async () => {
    const reply = await send('https://it.wikipedia.org/wiki/entropia');
    expect([reply.status, reply.headers.location]).toEqual([301, '/wiki/Entropia']);
  });
});

describe('Wikipedia api.php', () => {
  it('answers the wiki-meta query: normalised titles, redirects, missing pages, topics, ids', async () => {
    const reply = await getJson(
      `${API}&redirects=1&prop=cirrusdoc|pageprops|description|redirects&cdincludes=weighted_tags&rdlimit=max` +
        '&titles=entropia|Teoria_del_calore|Calore|Pagina inesistente|Disordine',
    );
    expect(reply).toEqual({
      batchcomplete: true,
      query: {
        normalized: [
          { fromencoded: false, from: 'entropia', to: 'Entropia' },
          { fromencoded: false, from: 'Teoria_del_calore', to: 'Teoria del calore' },
        ],
        redirects: [{ from: 'Teoria del calore', to: 'Calore' }],
        // Missing titles first, then the pages in page-id order, whatever the order asked.
        pages: [
          { ns: 0, title: 'Pagina inesistente', missing: true },
          {
            pageid: 2001,
            ns: 0,
            title: 'Entropia',
            ...cirrus(2001, {
              weighted_tags: [
                'classification.prediction.articletopic/STEM.Physics|912',
                'classification.prediction.articletopic/STEM.Chemistry|431',
                'recommendation.link/exists|1',
              ],
              title: 'Entropia',
            }),
            pageprops: { wikibase_item: 'Q900000001' },
            description: 'grandezza che misura quanto un sistema ha già perso della sua capacità di cambiare',
            descriptionsource: 'central',
          },
          {
            pageid: 2002,
            ns: 0,
            title: 'Calore',
            ...cirrus(2002, {
              weighted_tags: ['classification.prediction.articletopic/STEM.Physics|803'],
              title: 'Calore',
            }),
            pageprops: { page_image_free: 'Ferro_di_prova_arroventato.jpg', wikibase_item: 'Q900000002' },
            description: 'energia che passa da un corpo a un altro per differenza di temperatura',
            descriptionsource: 'central',
            redirects: [{ pageid: 2004, ns: 0, title: 'Teoria del calore' }],
          },
          {
            pageid: 2005,
            ns: 0,
            title: 'Disordine',
            // No tag at all: no `weighted_tags` either.
            ...cirrus(2005, { title: 'Disordine' }),
            pageprops: { disambiguation: '', wikibase_item: 'Q900000005' },
            description: 'pagina di disambiguazione',
            descriptionsource: 'central',
          },
        ],
      },
    });
  });

  it('needs three calls, following continue, for the links of the list page', async () => {
    const base = `${API}&prop=links|pageprops&pllimit=max&titles=Elenco_di_grandezze_di_prova|Entropia`;
    const links: string[] = [];
    const replies: { continue?: Record<string, string>; batchcomplete?: boolean; query: { pages: { title: string; pageprops?: unknown; links?: { title: string }[] }[] } }[] = [];
    let next: Record<string, string> = {};
    do {
      const reply = (await getJson(`${base}&${new URLSearchParams(next).toString()}`)) as (typeof replies)[number];
      replies.push(reply);
      for (const page of reply.query.pages) links.push(...(page.links ?? []).map((link) => `${page.title} → ${link.title}`));
      next = reply.continue ?? {};
    } while (Object.keys(next).length > 0);

    expect(replies.map((reply) => [reply.batchcomplete, reply.continue])).toEqual([
      // 4 links of Entropia, then Calore, Entropia and quantities 1–494 of the list page.
      [undefined, { plcontinue: '2008|0|Grandezza_di_prova_0495', continue: '||pageprops' }],
      [undefined, { plcontinue: '2008|0|Grandezza_di_prova_0995', continue: '||pageprops' }],
      [true, undefined],
    ]);
    // Page props come once, with the first call. Links are given in page-id order: all 4 of
    // Entropia (2001) in the first call, then the 1,203 of the list page (2008) across the three.
    expect(replies.map((reply) => reply.query.pages.filter((page) => page.pageprops !== undefined).length)).toEqual([2, 0, 0]);
    expect(
      replies.map((reply) => reply.query.pages.map((page) => [page.title, page.links?.length ?? 0])),
    ).toEqual([
      [['Entropia', 4], ['Elenco di grandezze di prova', 496]],
      [['Entropia', 0], ['Elenco di grandezze di prova', 500]],
      [['Entropia', 0], ['Elenco di grandezze di prova', 207]],
    ]);
    expect(new Set(links).size).toBe(4 + 1203);
    expect(links.filter((link) => link.startsWith('Entropia'))).toEqual([
      'Entropia → Calore',
      'Entropia → Disordine',
      'Entropia → Teoria del calore',
      'Entropia → Termodinamica',
    ]);
    expect(links.at(-1)).toBe('Elenco di grandezze di prova → Teoria del calore');
  });

  it('gives at most 10 links per call by default, as the real API', async () => {
    const reply = (await getJson(`${API}&prop=links&titles=Elenco_di_grandezze_di_prova`)) as {
      continue: { plcontinue: string };
      query: { pages: { links: unknown[] }[] };
    };
    expect(reply.query.pages[0]?.links).toHaveLength(10);
    expect(reply.continue.plcontinue).toBe('2008|0|Grandezza_di_prova_0009');
  });

  it('sends a CORS header for origin=* only, as MediaWiki does', async () => {
    const withOrigin = await send(`${API}&origin=*&titles=Calore`);
    expect(withOrigin.headers['access-control-allow-origin']).toBe('*');
    const without = await send(`${API}&titles=Calore`);
    expect(without.headers['access-control-allow-origin']).toBeUndefined();
    server.assertClean();
  });

  it('records parameters, formats and values it does not know as violations', async () => {
    const calls = [
      `${API}&titles=Calore&cdinclude=weighted_tags`,
      'https://it.wikipedia.org/w/api.php?action=query&format=json&titles=Calore',
      `${API}&prop=categories&titles=Calore`,
      `${API}&titles=${Array.from({ length: 51 }, (_, i) => `T${String(i)}`).join('|')}`,
      `${API}&prop=links&plcontinue=1|0|Nessuno&titles=Calore`,
    ];
    for (const call of calls) expect((await send(call)).status).toBe(404);
    expect(server.violations.map((violation) => violation.replace(/^.*?: /, ''))).toEqual([
      'parameter "cdinclude" is not in the fixture',
      'the fixture answers only formatversion=2',
      'prop=categories is not in the fixture',
      '51 titles: the real API ignores all past 50',
      'continue token 1|0|Nessuno names no item',
    ]);
  });
});

describe('the topic fallback', () => {
  it('Wikidata gives the sitelinks of an item, filtered by site', async () => {
    const reply = await getJson(
      'https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&formatversion=2&props=sitelinks' +
        '&ids=Q900000006|Q900000007|Q900000099',
    );
    expect(reply).toEqual({
      entities: {
        Q900000006: {
          type: 'item',
          id: 'Q900000006',
          sitelinks: {
            itwiki: { site: 'itwiki', title: 'Canto del viandante', badges: [] },
            enwiki: { site: 'enwiki', title: "Wanderer's Song", badges: [] },
          },
        },
        Q900000007: {
          type: 'item',
          id: 'Q900000007',
          sitelinks: { itwiki: { site: 'itwiki', title: 'Torre di Valmora', badges: [] } },
        },
        Q900000099: { id: 'Q900000099', missing: '' },
      },
      success: 1,
    });
    const { entities } = reply as { entities: Record<string, { sitelinks?: Record<string, unknown> }> };
    expect(Object.keys(entities['Q900000006']?.sitelinks ?? {})).toEqual(['enwiki', 'itwiki']);
    const filtered = (await getJson(
      'https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&formatversion=2&props=sitelinks' +
        '&ids=Q900000006&sitefilter=enwiki',
    )) as { entities: Record<string, { sitelinks: Record<string, unknown> }> };
    expect(Object.keys(filtered.entities['Q900000006']?.sitelinks ?? {})).toEqual(['enwiki']);
  });

  it('the per-page model answers for a page without topics of its own', async () => {
    const reply = await send('https://api.wikimedia.org/service/lw/inference/v1/models/outlink-topic-model:predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_title: 'Torre di Valmora', lang: 'it' }),
    });
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toEqual({
      prediction: {
        article: 'https://it.wikipedia.org/wiki/Torre_di_Valmora',
        results: [
          { topic: 'Geography.Regions.Europe.Southern_Europe', score: 0.81 },
          { topic: 'History_and_Society.History', score: 0.56 },
        ],
      },
    });
    server.assertClean();
  });
});

describe('Treccani', () => {
  it('serves entries with the __NEXT_DATA__ of the real site', async () => {
    const { body } = await send('https://www.treccani.it/enciclopedia/entropia/');
    expect(nextDataOf(body)).toMatchObject({
      props: {
        pageProps: {
          data: {
            title: 'entropia',
            opera: 'Enciclopedia on line',
            categories: [{ cat1_label: 'Scienze', cat2_label: 'Fisica', cat3_label: 'Termodinamica' }],
            tags: [{ label: 'termodinamica' }, { label: 'calore' }],
            content: expect.stringContaining('<a href="/enciclopedia/calore/">calore</a>') as unknown,
          },
        },
      },
    });
    const other = await send('https://www.treccani.it/enciclopedia/entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)/');
    expect(nextDataOf(other.body)).toMatchObject({
      props: { pageProps: { data: { opera: 'Enciclopedia della Scienza e della Tecnica' } } },
    });
  });

  it('redirects a path without its final slash and folds the letter case of the slug', async () => {
    const bare = await send('https://www.treccani.it/enciclopedia/entropia');
    expect([bare.status, bare.headers.location]).toEqual([308, '/enciclopedia/entropia/']);
    const upper = await send('https://www.treccani.it/enciclopedia/Entropia/');
    expect(upper.status).toBe(200);
    expect(nextDataOf(upper.body)).toMatchObject({ props: { pageProps: { data: { title: 'entropia' } } } });
  });
});

describe('Il Post', () => {
  it('serves articles with the __NEXT_DATA__ of the real site', async () => {
    const { body } = await send('https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/');
    expect(body).toContain('<title>Chiude la fabbrica di biciclette di Valmora - Il Post</title>');
    expect(nextDataOf(body)).toMatchObject({
      props: {
        pageProps: {
          data: {
            data: {
              main: { data: { main_category: 'Economia' } },
              taxonomy_info: {
                data: [
                  { name: 'biciclette', taxonomy: 'post_tag' },
                  { name: 'crisi industria', taxonomy: 'post_tag' },
                  { name: 'Economia', taxonomy: 'category' },
                ],
              },
            },
          },
        },
      },
    });
  });
});
