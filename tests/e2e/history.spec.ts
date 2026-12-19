// The Chrome history import (BRIEF.md section 7.2) in Chromium, on the bench: the fixture sites
// browsed in tabs, Chromium's own history of them, imported with the extension's code
// (history-driver.ts, bundled here) in an extension page, through the real `chrome.history`.
//
// The browse holds what history records and live tracking does not: a reload, section jumps in
// a page reached by a link and in one opened in a new tab, a step back, MediaWiki's redirect
// fixing the address, Treccani's pushState. Each page is visited once: two visits to one page
// within 2 seconds are one visit (BRIEF.md section 5), so a visit imported by mistake would show
// as a report joining the visit before, which the first import's `known` and `until` reveal.
// Online lookups are off: the redirect must stay a page of its own here, not become an alias of
// its target in the middle of a check (wiki-meta.spec.ts tests that).

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { Settings } from '../../src/core/settings';
import type { ImportReport, SiteSummary } from '../../src/import/history';
import type { ArchiveReader, RecordedVisit } from './archive-reader';
import { expect, root, test } from './harness';
import type { HistoryDriver } from './history-driver';

const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const TRECCANI_CALORE = 'https://www.treccani.it/enciclopedia/calore/';

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

// The functions passed to `evaluate` run in the extension page, so each reaches the driver by itself.
interface Global {
  archiveReader: ArchiveReader;
  historyDriver: HistoryDriver;
}

let driverCode: string | undefined;

async function driver(): Promise<string> {
  if (driverCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'history-driver.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    driverCode = bundle.outputFiles[0]?.text;
    if (driverCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return driverCode;
}

type Trail = [string, string | undefined, string][];
/** A site's preview as `[site, pages, visits, added, known, removed]`. */
type Preview = [string, number, number, number, number, number][];

/** The history import and the archive, driven from an extension page opened for them. */
class Importer {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Importer> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await page.evaluate(await driver());
    return new Importer(page);
  }

  async preview(): Promise<Preview> {
    const sites: SiteSummary[] = await this.page.evaluate(() => (globalThis as unknown as Global).historyDriver.scan());
    return sites.map((site) => [site.site, site.pages, site.visits, site.added, site.known, site.removed]);
  }

  /**
   * Waits until history holds every visit of the browse: Chromium writes it in the background.
   * The preview counts only the visits the import keeps, so on a timeout it shows the difference.
   */
  async expectPreview(expected: Preview): Promise<void> {
    await expect.poll(() => this.preview()).toEqual(expected);
  }

  async importAll(): Promise<ImportReport> {
    return this.page.evaluate(() => (globalThis as unknown as Global).historyDriver.importAll());
  }

  async visits(): Promise<RecordedVisit[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  }

  /** Every visit as `[page, from, how]`, oldest first. */
  async trail(): Promise<Trail> {
    return (await this.visits()).map((visit) => [visit.page, visit.from, visit.how]);
  }

  async saveSettings(changes: Partial<Settings>): Promise<void> {
    await this.page.evaluate((c) => (globalThis as unknown as Global).archiveReader.saveSettings(c), changes);
  }
}

/** Follows the link to `title` in the article, in the same tab. */
async function follow(page: Page, title: string, url: string): Promise<void> {
  await page.locator(`#mw-content-text a[title="${title}"]`).click();
  await expect(page).toHaveURL(url);
}

/** Opens the link to `title` in a new tab with Ctrl+click, and waits for that tab to load. */
async function openInNewTab(context: BrowserContext, page: Page, title: string): Promise<Page> {
  const [tab] = await Promise.all([context.waitForEvent('page'), page.locator(`#mw-content-text a[title="${title}"]`).click({ modifiers: ['ControlOrMeta'] })]);
  await tab.waitForLoadState('domcontentloaded');
  return tab;
}

async function browse(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  await page.goto(ELENCO);
  await follow(page, 'Entropia', ENTROPIA);
  await page.reload();
  await page.evaluate(() => {
    location.hash = 'Storia';
  });
  await expect(page).toHaveURL(`${ENTROPIA}#Storia`);
  const tab = await openInNewTab(context, page, 'Termodinamica');
  await expect(tab).toHaveURL(TERMODINAMICA);
  await tab.evaluate(() => {
    location.hash = 'Principi';
  });
  await expect(tab).toHaveURL(`${TERMODINAMICA}#Principi`);
  await follow(page, 'Teoria del calore', CALORE);
  await page.goBack();
  await expect(page).toHaveURL(`${ENTROPIA}#Storia`);
  await follow(page, 'Disordine', DISORDINE);
  // Treccani is a single-page application: following a link there changes the address with pushState.
  await page.goto(TRECCANI_ENTROPIA);
  await page.evaluate(() => {
    history.pushState(null, '', '/enciclopedia/calore/');
    document.title = 'calore - Treccani';
  });
  await expect(page).toHaveURL(TRECCANI_CALORE);
}

test('history browsed while tracking was paused is imported with its pages and origins, and a second import adds nothing', async ({ context, extensionId }) => {
  const importer = await Importer.open(context, extensionId);
  await importer.saveSettings({ paused: true, lookups: false });
  await browse(context);
  await importer.expectPreview([
    ['wikipedia', 6, 6, 6, 0, 0],
    ['treccani', 2, 2, 2, 0, 0],
  ]);
  expect(await importer.visits()).toEqual([]);

  expect(await importer.importAll()).toEqual({ added: 8, known: 0, skipped: 0, invalid: 0, cancelled: false });
  expect(await importer.trail()).toEqual([
    [key(ELENCO), undefined, 'typed'],
    [key(ENTROPIA), key(ELENCO), 'link'],
    // Opened in a new tab: history keeps no origin for it.
    [key(TERMODINAMICA), undefined, 'link'],
    // MediaWiki's redirect, then its target's address put in place by the page: both from Entropia.
    [key(REDIRECT), key(ENTROPIA), 'link'],
    [key(CALORE), key(ENTROPIA), 'link'],
    // After the step back from Calore, the tab showed Entropia again.
    [key(DISORDINE), key(ENTROPIA), 'link'],
    [key(TRECCANI_ENTROPIA), undefined, 'typed'],
    // A pushState in a page typed: history refers it to what the load referred to, nothing.
    [key(TRECCANI_CALORE), undefined, 'link'],
  ]);
  const imported = await importer.visits();
  expect(imported.filter((visit) => visit.source !== 'history' || visit.until !== undefined)).toEqual([]);

  await importer.expectPreview([
    ['wikipedia', 6, 6, 0, 6, 0],
    ['treccani', 2, 2, 0, 2, 0],
  ]);
  expect(await importer.importAll()).toEqual({ added: 0, known: 8, skipped: 0, invalid: 0, cancelled: false });
  expect(await importer.visits()).toEqual(imported);
});

test('importing history over the visits live tracking recorded adds none', async ({ context, extensionId }) => {
  const importer = await Importer.open(context, extensionId);
  await importer.saveSettings({ lookups: false });
  await browse(context);
  const live: Trail = [
    [key(ELENCO), undefined, 'typed'],
    [key(ENTROPIA), key(ELENCO), 'link'],
    [key(TERMODINAMICA), key(ENTROPIA), 'newtab'],
    [key(REDIRECT), key(ENTROPIA), 'link'],
    [key(CALORE), key(ENTROPIA), 'link'],
    [key(DISORDINE), key(ENTROPIA), 'link'],
    [key(TRECCANI_ENTROPIA), undefined, 'typed'],
    [key(TRECCANI_CALORE), key(TRECCANI_ENTROPIA), 'link'],
  ];
  await expect.poll(() => importer.trail()).toEqual(live);
  await importer.expectPreview([
    ['wikipedia', 6, 6, 0, 6, 0],
    ['treccani', 2, 2, 0, 2, 0],
  ]);

  expect(await importer.importAll()).toEqual({ added: 0, known: 8, skipped: 0, invalid: 0, cancelled: false });
  // Live tracking's visits, with the origins history lost, still from live tracking.
  expect(await importer.trail()).toEqual(live);
  expect((await importer.visits()).map((visit) => visit.source)).toEqual(live.map(() => 'live'));
});
