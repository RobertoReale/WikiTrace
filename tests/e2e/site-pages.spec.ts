// `treccani` and `ilpost` (src/enrich/treccani.ts, ilpost.ts) in the built extension, on the
// bench: a page open in a tab is read there by the content script instead of being fetched
// again, and a tab that moved to another page with `pushState`, which keeps the first page's
// `__NEXT_DATA__`, never gives that data to the new address: the new page is fetched. The archive
// is read with the extension's own code (archive-reader.ts) in an extension page.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { keyHash } from '../../src/core/hash';
import { identifyPage } from '../../src/core/keys';
import type { ArchiveReader, RecordedFacts, RecordedPage } from './archive-reader';
import { expect, root, test, type Bench } from './harness';
import type { LoggedRequest } from './server';

const ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const CALORE = 'https://www.treccani.it/enciclopedia/calore/';
const FABBRICA = 'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/';
const ESTATE = 'https://www.ilpost.it/2026/07/02/estate-calda-termodinamica/';
/**
 * How long a page may wait for the enrichment queue. Not a budget: the queue waits 2 s of quiet
 * after a page is recorded, then reads or fetches it, about 3 s in all on the owner's machine;
 * the default 5 s ran out once under load, in a run where this test took 54 s instead of 15.
 */
const QUEUE_TIMEOUT = 30_000;

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

interface Global {
  archiveReader: ArchiveReader;
}

async function reader(): Promise<string> {
  const bundle = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'archive-reader.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = bundle.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle');
  return code;
}

class Archive {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Archive> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await page.evaluate(await reader());
    return new Archive(page);
  }

  async facts(of: string): Promise<RecordedFacts | undefined> {
    const all = await this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.facts());
    return all.find((facts) => facts.key === of);
  }

  async pageOf(of: string): Promise<RecordedPage | undefined> {
    const all = await this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.pages());
    return all.find((page) => page.key === of);
  }
}

/** Requests for `url` that were not a tab loading it: the service worker's own fetches. */
function fetchesOf(bench: Bench, url: string): LoggedRequest[] {
  const { host, pathname } = new URL(url);
  return bench.server.requests.filter((request) => request.host === host && request.path === pathname && request.headers['sec-fetch-mode'] !== 'navigate');
}

/** Requests that loaded `url` in a tab. */
function loadsOf(bench: Bench, url: string): LoggedRequest[] {
  const { host, pathname } = new URL(url);
  return bench.server.requests.filter((request) => request.host === host && request.path === pathname && request.headers['sec-fetch-mode'] === 'navigate');
}

test('a page read in its tab is not fetched again', async ({ bench, context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const tab = await context.newPage();

  await tab.goto(ENTROPIA);
  await expect.poll(async () => (await archive.facts(key(ENTROPIA)))?.title, { message: 'the Treccani entry is read', timeout: QUEUE_TIMEOUT }).toBe('entropia');
  expect(await archive.facts(key(ENTROPIA))).toMatchObject({
    work: 'Enciclopedia on line',
    categories: ['Scienze', 'Fisica'],
    tags: ['termodinamica', 'calore'],
    linkHashes: [keyHash(key(CALORE))],
    titleHashes: [keyHash(key(ENTROPIA))],
  });

  await tab.goto(FABBRICA);
  await expect.poll(async () => (await archive.facts(key(FABBRICA)))?.categories, { message: 'the Il Post article is read', timeout: QUEUE_TIMEOUT }).toEqual(['Economia']);
  expect(await archive.facts(key(FABBRICA))).toMatchObject({ title: 'Chiude la fabbrica di biciclette di Valmora', tags: ['biciclette', 'crisi industria'] });

  // Each page was loaded once, by its tab, and never fetched by the service worker.
  expect(loadsOf(bench, ENTROPIA)).toHaveLength(1);
  expect(loadsOf(bench, FABBRICA)).toHaveLength(1);
  expect(fetchesOf(bench, ENTROPIA)).toEqual([]);
  expect(fetchesOf(bench, FABBRICA)).toEqual([]);
});

test('an in-page navigation never stores the previous page’s facts under the new address', async ({ bench, context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const tab = await context.newPage();

  // Treccani: the entry is read in its tab, then the tab moves on with pushState, as following a
  // link there does; the old page's __NEXT_DATA__ stays in the document.
  await tab.goto(ENTROPIA);
  await expect.poll(async () => (await archive.facts(key(ENTROPIA)))?.title, { message: 'the first entry is read', timeout: QUEUE_TIMEOUT }).toBe('entropia');
  await tab.evaluate(() => {
    history.pushState(null, '', '/enciclopedia/calore/');
  });
  await expect(tab).toHaveURL(CALORE);
  await expect.poll(async () => (await archive.facts(key(CALORE)))?.title, { message: 'the second entry is read', timeout: QUEUE_TIMEOUT }).toBe('calore');
  expect(await archive.facts(key(CALORE))).toMatchObject({
    categories: ['Scienze', 'Fisica'],
    tags: ['temperatura'],
    linkHashes: [keyHash(key(ENTROPIA))],
    titleHashes: [keyHash(key(CALORE))],
  });
  // The new entry was fetched, once; the first one still has its own facts.
  expect(fetchesOf(bench, CALORE)).toHaveLength(1);
  expect(loadsOf(bench, CALORE)).toEqual([]);
  expect(await archive.facts(key(ENTROPIA))).toMatchObject({ title: 'entropia', tags: ['termodinamica', 'calore'] });

  // Il Post, the same way.
  await tab.goto(FABBRICA);
  await expect.poll(async () => (await archive.facts(key(FABBRICA)))?.categories, { message: 'the first article is read', timeout: QUEUE_TIMEOUT }).toEqual(['Economia']);
  await tab.evaluate(() => {
    history.pushState(null, '', '/2026/07/02/estate-calda-termodinamica/');
    document.title = "Perché d'estate il caffè si raffredda più lentamente - Il Post";
  });
  await expect(tab).toHaveURL(ESTATE);
  await expect.poll(async () => (await archive.facts(key(ESTATE)))?.categories, { message: 'the second article is read', timeout: QUEUE_TIMEOUT }).toEqual(['Scienza']);
  expect(await archive.facts(key(ESTATE))).toMatchObject({ title: "Perché d'estate il caffè si raffredda più lentamente", tags: ['termodinamica', 'calore'] });
  expect((await archive.pageOf(key(ESTATE)))?.title).toBe("Perché d'estate il caffè si raffredda più lentamente");
  expect(fetchesOf(bench, ESTATE)).toHaveLength(1);
  expect(await archive.facts(key(FABBRICA))).toMatchObject({ categories: ['Economia'], tags: ['biciclette', 'crisi industria'] });
});
