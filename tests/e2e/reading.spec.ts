// The Reading list (PLAN.md task 6.4) in the built extension, on the bench: saving from the popup
// on any site, once; an entry marked read by itself when its page is visited after it was saved,
// and by hand; search, filters, sort and removal with Undo; the entries version 1's export brings.
// The popup is opened as a page, `popup.html?tab=<id>`, as in popup.spec.ts. What was written is
// read with the extension's own code (reading-driver.ts, bundled here) in an extension page.

import type { BrowserContext, Locator, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { ReadingEntry } from '../../src/core/types';
import { expect, root, test } from './harness';
import type { ReadingDriver } from './reading-driver';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const ILPOST = 'https://www.ilpost.it/2026/03/09/la-manovra/';
const PANE = 'https://www.ricettario.example/pane/';
const FOCACCIA = 'https://www.ricettario.example/focaccia/';
const ELSEWHERE = 'https://example.net/articoli/un-articolo';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2024, 4, 10, 8, 0, 0);

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function key(url: string): string {
  const identity = identifyPage(url, [{ host: 'ricettario.example' }]);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

interface Global {
  readingDriver: ReadingDriver;
}

let driverCode: string | undefined;

async function driverBundle(): Promise<string> {
  if (driverCode === undefined) {
    const result = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'reading-driver.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    driverCode = result.outputFiles[0]?.text;
    if (driverCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return driverCode;
}

/** An extension page with the driver loaded. */
class Driver {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Driver> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
    await page.evaluate(await driverBundle());
    return new Driver(page);
  }

  reading(): Promise<ReadingEntry[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).readingDriver.reading());
  }

  visits(): Promise<string[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).readingDriver.visits());
  }

  tabOf(url: string): Promise<number> {
    return this.page.evaluate((u) => (globalThis as unknown as Global).readingDriver.tabOf(u), url);
  }

  pauseSite(site: string, paused: boolean): Promise<void> {
    return this.page.evaluate(([s, p]) => (globalThis as unknown as Global).readingDriver.pauseSite(s, p), [site, paused] as const);
  }

  seed(entries: ReadingEntry[]): Promise<void> {
    return this.page.evaluate((e) => (globalThis as unknown as Global).readingDriver.seed(e), entries);
  }
}

/** The popup of the tab showing `url`, opened as a page, once it has shown what it read. */
async function openPopup(context: BrowserContext, extensionId: string, driver: Driver, url: string): Promise<Page> {
  const tabId = await driver.tabOf(url);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html?tab=${String(tabId)}`);
  await expect(popup.locator('body')).toHaveAttribute('data-ready-at', /^\d+$/);
  return popup;
}

async function openReading(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/reading`);
  await expect(page.locator('#view-title')).toHaveText('Reading list');
  return page;
}

/** The entry of the list whose title is `title`. */
function entry(page: Page, title: string): Locator {
  return page.getByRole('list', { name: 'Saved pages' }).getByRole('listitem').filter({ has: page.getByRole('link', { name: title, exact: true }) });
}

/** The titles listed, in order. */
function titles(page: Page): Locator {
  return page.getByRole('list', { name: 'Saved pages' }).locator('.reading-title');
}

function today(): string {
  return DATE.format(Date.now());
}

test('the popup saves a page once, of a tracked site or of any other; a second save adds nothing', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const tab = await context.newPage();
  await tab.goto(ENTROPIA);
  await expect.poll(() => driver.visits()).toEqual([key(ENTROPIA)]);

  await test.step('two popups open over one article: the first saves it, the second finds it there', async () => {
    const first = await openPopup(context, extensionId, driver, ENTROPIA);
    const second = await openPopup(context, extensionId, driver, ENTROPIA);
    await first.getByRole('button', { name: 'Add to reading list' }).click();
    await expect(first.getByRole('status')).toHaveText('Saved to your reading list.');
    await expect(first.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await second.getByRole('button', { name: 'Add to reading list' }).click();
    await expect(second.getByRole('status')).toHaveText('It was in your reading list already.');
    await expect(second.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    expect((await driver.reading()).map((saved) => [saved.key, saved.title, saved.url])).toEqual([[key(ENTROPIA), 'Entropia', ENTROPIA]]);
    await first.close();
    await second.close();
  });

  await test.step('the same article at another address of it is known to be saved', async () => {
    await tab.goto(`${ENTROPIA}#Storia`);
    const popup = await openPopup(context, extensionId, driver, `${ENTROPIA}#Storia`);
    await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await popup.close();
  });

  await test.step('a page of a site no one tracks is saved under its address, and once', async () => {
    const other = await context.newPage();
    await other.goto(PANE);
    const popup = await openPopup(context, extensionId, driver, PANE);
    await expect(popup.locator('.popup')).toHaveAttribute('data-state', 'untracked');
    await popup.getByRole('button', { name: 'Add to reading list' }).click();
    await expect(popup.getByRole('status')).toHaveText('Saved to your reading list.');
    await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await popup.close();
    await other.goto(`${PANE}#impasto`);
    const again = await openPopup(context, extensionId, driver, `${PANE}#impasto`);
    await expect(again.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    expect((await driver.reading()).map((saved) => saved.key).sort()).toEqual([PANE, key(ENTROPIA)].sort());
    // Saving records no visit: the site is still not tracked.
    expect(await driver.visits()).toEqual([key(ENTROPIA)]);
  });

  await test.step('the Reading list shows both, to read: the visit to the article came before it was saved', async () => {
    const page = await openReading(context, extensionId);
    await expect(titles(page)).toHaveText(['Pane casereccio | Il ricettario', 'Entropia']);
    await expect(entry(page, 'Entropia')).toContainText(`Wikipedia · saved ${today()}`);
    await expect(entry(page, 'Entropia').locator('.reading-status')).toHaveText('To read');
    await expect(entry(page, 'Pane casereccio | Il ricettario')).toContainText('ricettario.example');
    await expect(entry(page, 'Pane casereccio | Il ricettario').locator('.reading-status')).toHaveText('To read');
    await expect(page.locator('.reading-count')).toHaveText('2 pages · 2 to read');
    await expect(entry(page, 'Entropia').getByRole('link', { name: 'Entropia', exact: true })).toHaveAttribute('href', ENTROPIA);
  });
});

test('an entry is marked read by itself when its page is visited after it was saved, and by hand', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const tab = await context.newPage();
  const page = await openReading(context, extensionId);
  await expect(page.getByRole('heading', { level: 3, name: 'Your reading list is empty' })).toBeVisible();

  await test.step('an article seen while Wikipedia is paused is saved to read later, unread', async () => {
    await driver.pauseSite('wikipedia', true);
    await tab.goto(CALORE);
    const popup = await openPopup(context, extensionId, driver, CALORE);
    await expect(popup.locator('.popup-status')).toHaveText('Wikipedia is paused: its pages are not recorded.');
    await popup.getByRole('button', { name: 'Add to reading list' }).click();
    await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await popup.close();
    // The open list follows the archive by itself.
    await expect(entry(page, 'Calore').locator('.reading-status')).toHaveText('To read');
    expect(await driver.visits()).toEqual([]);
  });

  await test.step('read later: the visit marks it read, on its day', async () => {
    await driver.pauseSite('wikipedia', false);
    await tab.goto(TERMODINAMICA);
    await tab.locator('#mw-content-text a[title="Calore"]').click();
    await expect(tab).toHaveURL(CALORE);
    await expect.poll(() => driver.visits()).toEqual([key(TERMODINAMICA), key(CALORE)]);
    await expect(entry(page, 'Calore').locator('.reading-status')).toHaveText(`Read on ${today()}`);
    await expect(entry(page, 'Calore').getByRole('button', { name: 'Mark Calore as unread' })).toBeVisible();
    // Nothing was written to the entry: the list works it out from the visit.
    expect((await driver.reading()).map(({ readAt, unreadAt }) => [readAt, unreadAt])).toEqual([[undefined, undefined]]);
  });

  await test.step('marked unread by hand, it waits for the next visit', async () => {
    await entry(page, 'Calore').getByRole('button', { name: 'Mark Calore as unread' }).click();
    await expect(entry(page, 'Calore').locator('.reading-status')).toHaveText('To read');
    await expect(page.locator('.reading-count')).toHaveText('1 page · 1 to read');
  });

  await test.step('a page of a site no one tracks is marked read by hand, and unread again', async () => {
    await driver.seed([{ key: PANE, url: PANE, title: 'Pane casereccio', category: 'Ricette', savedAt: Date.now() }]);
    const pane = entry(page, 'Pane casereccio');
    await expect(pane.locator('.reading-status')).toHaveText('To read');
    await pane.getByRole('button', { name: 'Mark Pane casereccio as read' }).click();
    await expect(pane.locator('.reading-status')).toHaveText(`Marked read on ${today()}`);
    expect((await driver.reading()).find((saved) => saved.key === PANE)?.readAt).toEqual(expect.any(Number));
    await pane.getByRole('button', { name: 'Mark Pane casereccio as unread' }).click();
    await expect(pane.locator('.reading-status')).toHaveText('To read');
  });

  await test.step('its site tracked since, a visit to it marks the entry saved by address read', async () => {
    await tab.goto(PANE);
    const popup = await openPopup(context, extensionId, driver, PANE);
    await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await popup.getByRole('button', { name: 'Track this site' }).click();
    await expect(popup.locator('.popup')).toHaveAttribute('data-state', 'not-recorded');
    // Still known to be saved, though its key is the page's now.
    await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
    await popup.close();
    await tab.getByRole('link', { name: 'Focaccia alla genovese' }).click();
    await expect(tab).toHaveURL(FOCACCIA);
    await tab.getByRole('link', { name: 'Pane casereccio' }).click();
    await expect(tab).toHaveURL(PANE);
    await expect.poll(() => driver.visits()).toEqual([key(TERMODINAMICA), key(CALORE), key(FOCACCIA), key(PANE)]);
    await expect(entry(page, 'Pane casereccio').locator('.reading-status')).toHaveText(`Read on ${today()}`);
    await expect(entry(page, 'Calore').locator('.reading-status')).toHaveText('To read');
  });
});

test('search, filters by category, site and state, sort, the category set in place, and removal with Undo', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const now = Date.now();
  await driver.seed([
    { key: key(ENTROPIA), url: ENTROPIA, title: 'Entropia', category: 'Fisica', savedAt: now - 5 * DAY },
    { key: key(CALORE), url: CALORE, title: 'Calore', category: 'Fisica', savedAt: now - 4 * DAY, readAt: now - DAY },
    { key: key(TRECCANI_ENTROPIA), url: TRECCANI_ENTROPIA, title: 'Entropìa', category: '', savedAt: now - 3 * DAY },
    { key: key(ILPOST), url: ILPOST, title: 'La manovra', category: 'Attualità', savedAt: now - 2 * DAY },
    { key: ELSEWHERE, url: ELSEWHERE, title: 'Un articolo altrove', category: 'General', savedAt: now - DAY },
  ]);
  const page = await openReading(context, extensionId);
  const count = page.locator('.reading-count');
  const search = page.getByRole('searchbox', { name: 'Search the reading list' });
  const category = page.getByRole('combobox', { name: 'Category', exact: true });
  const site = page.getByRole('combobox', { name: 'Site', exact: true });
  const show = page.getByRole('combobox', { name: 'Show', exact: true });
  const sort = page.getByRole('combobox', { name: 'Sort by', exact: true });

  await test.step('newest saved first, every site named', async () => {
    await expect(titles(page)).toHaveText(['Un articolo altrove', 'La manovra', 'Entropìa', 'Calore', 'Entropia']);
    await expect(count).toHaveText('5 pages · 4 to read');
    await expect(entry(page, 'Un articolo altrove')).toContainText('example.net');
    await expect(entry(page, 'La manovra')).toContainText('Il Post');
    await expect(entry(page, 'Entropìa')).toContainText('Treccani');
  });

  await test.step('the search ignores accents and capitals, and finds categories and sites', async () => {
    await search.fill('ENTROPIA');
    await expect(titles(page)).toHaveText(['Entropìa', 'Entropia']);
    await expect(count).toHaveText('2 pages of 5 · 4 to read');
    await search.fill('treccani');
    await expect(titles(page)).toHaveText(['Entropìa']);
    await search.fill('fisica');
    await expect(titles(page)).toHaveText(['Calore', 'Entropia']);
    await search.fill('');
  });

  await test.step('filters by category, none included, by site and by state, together', async () => {
    await expect(category.locator('option')).toHaveText(['All categories', 'Attualità (1)', 'Fisica (2)', 'General (1)', 'No category (1)']);
    await category.selectOption({ label: 'Fisica (2)' });
    await expect(titles(page)).toHaveText(['Calore', 'Entropia']);
    await show.selectOption({ label: 'Read' });
    await expect(titles(page)).toHaveText(['Calore']);
    await show.selectOption({ label: 'To read' });
    await expect(titles(page)).toHaveText(['Entropia']);
    await category.selectOption({ label: 'No category (1)' });
    await expect(titles(page)).toHaveText(['Entropìa']);
    await category.selectOption({ label: 'All categories' });
    await show.selectOption({ label: 'All' });
    await site.selectOption({ label: 'Wikipedia (2)' });
    await expect(titles(page)).toHaveText(['Calore', 'Entropia']);
    await site.selectOption({ label: 'example.net (1)' });
    await search.fill('nulla del genere');
    await expect(page.getByRole('heading', { level: 3, name: 'No page matches' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear the search and filters' }).click();
    await expect(titles(page)).toHaveCount(5);
    await expect(search).toHaveValue('');
  });

  await test.step('sorts by title, site, category and oldest saved', async () => {
    await sort.selectOption({ label: 'Title' });
    await expect(titles(page)).toHaveText(['Calore', 'Entropia', 'Entropìa', 'La manovra', 'Un articolo altrove']);
    await sort.selectOption({ label: 'Site' });
    await expect(titles(page)).toHaveText(['Un articolo altrove', 'La manovra', 'Entropìa', 'Calore', 'Entropia']);
    await sort.selectOption({ label: 'Category' });
    await expect(titles(page)).toHaveText(['La manovra', 'Calore', 'Entropia', 'Un articolo altrove', 'Entropìa']);
    await sort.selectOption({ label: 'Oldest saved' });
    await expect(titles(page)).toHaveText(['Entropia', 'Calore', 'Entropìa', 'La manovra', 'Un articolo altrove']);
  });

  await test.step('the category is changed in place, and the filter offers it', async () => {
    const field = entry(page, 'Entropìa').getByRole('combobox', { name: 'Category of Entropìa' });
    await expect(field).toHaveValue('');
    await field.fill('Termodinamica');
    await field.press('Enter');
    await expect.poll(async () => (await driver.reading()).find((saved) => saved.key === key(TRECCANI_ENTROPIA))?.category).toBe('Termodinamica');
    await expect(category.locator('option')).toHaveText(['All categories', 'Attualità (1)', 'Fisica (2)', 'General (1)', 'Termodinamica (1)']);
  });

  await test.step('removed, then put back with Undo', async () => {
    await entry(page, 'La manovra').getByRole('button', { name: 'Remove La manovra' }).click();
    await expect(entry(page, 'La manovra')).toHaveCount(0);
    const toast = page.locator('.toast').filter({ hasText: 'Removed “La manovra” from your reading list.' });
    await expect(toast).toBeVisible();
    await expect.poll(async () => (await driver.reading()).map((saved) => saved.key)).not.toContain(key(ILPOST));
    await expect(count).toHaveText('4 pages · 3 to read');
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(entry(page, 'La manovra')).toHaveCount(1);
    await expect(page.locator('.toast').filter({ hasText: 'It is back in your reading list.' })).toBeVisible();
    const back = (await driver.reading()).find((saved) => saved.key === key(ILPOST));
    expect(back).toEqual({ key: key(ILPOST), url: ILPOST, title: 'La manovra', category: 'Attualità', savedAt: now - 2 * DAY });
    await expect(count).toHaveText('5 pages · 4 to read');
  });
});

test("version 1's reading list comes in from its export, once, and its entries are marked read by the visits", async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  // Invented, as version 1's Export button writes it: Calore was visited the day after it was saved.
  const v1Export = {
    pages: [
      { id: 'p1', url: ENTROPIA, title: 'Entropia', timestamp: T0, parentId: null, categories: [], primaryCategory: null, userCategory: null, visitCount: 2 },
      { id: 'p2', url: CALORE, title: 'Calore', timestamp: T0 + 2 * DAY, parentId: 'p1', categories: [], primaryCategory: null, userCategory: null, visitCount: 1 },
    ],
    readingList: [
      { id: 'r1', url: TERMODINAMICA, title: 'Termodinamica', userCategory: 'Da leggere', savedAt: T0 + DAY },
      { id: 'r2', url: CALORE, title: 'Calore', userCategory: 'Da leggere', savedAt: T0 + DAY },
      { id: 'r3', url: ELSEWHERE, title: 'Un articolo altrove', userCategory: 'General', savedAt: T0 + 3 * DAY },
    ],
    trackedSites: [],
    customSites: {},
  };
  const file = { name: 'wikitrace-2024-05-20.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(v1Export)) };

  const importFile = async (expected: string): Promise<void> => {
    const page = driver.page;
    const main = page.locator('main');
    await main.getByLabel('WikiTrace 1 file').setInputFiles(file);
    await expect(main.getByRole('list', { name: 'What the file holds' })).toContainText('3 reading-list entries.');
    await main.getByRole('button', { name: 'Import the chosen sites' }).click();
    const report = main.getByRole('region', { name: 'Import complete' });
    await expect(report).toContainText(expected, { timeout: 30_000 });
    await report.getByRole('button', { name: 'Done' }).click();
  };

  await test.step('imported: three entries, with their categories and dates', async () => {
    await importFile('Reading list: 3 entries added');
    expect((await driver.reading()).map((saved) => [saved.key, saved.category, saved.savedAt]).sort()).toEqual(
      [
        [key(TERMODINAMICA), 'Da leggere', T0 + DAY],
        [key(CALORE), 'Da leggere', T0 + DAY],
        [ELSEWHERE, 'General', T0 + 3 * DAY],
      ].sort(),
    );
  });

  const page = await openReading(context, extensionId);
  await test.step("the list shows them; the one version 1 visited after saving it is read on that day", async () => {
    await expect(titles(page)).toHaveText(['Un articolo altrove', 'Calore', 'Termodinamica']);
    await expect(entry(page, 'Calore').locator('.reading-status')).toHaveText(`Read on ${DATE.format(T0 + 2 * DAY)}`);
    await expect(entry(page, 'Termodinamica').locator('.reading-status')).toHaveText('To read');
    await expect(entry(page, 'Termodinamica')).toContainText(`Wikipedia · saved ${DATE.format(T0 + DAY)}`);
    await expect(entry(page, 'Un articolo altrove')).toContainText('example.net');
    await expect(entry(page, 'Un articolo altrove').locator('.reading-status')).toHaveText('To read');
    await expect(entry(page, 'Termodinamica').getByRole('combobox', { name: 'Category of Termodinamica' })).toHaveValue('Da leggere');
    await expect(page.locator('.reading-count')).toHaveText('3 pages · 2 to read');
  });

  await test.step('read today, its entry is marked read', async () => {
    const tab = await context.newPage();
    await tab.goto(TERMODINAMICA);
    await expect(entry(page, 'Termodinamica').locator('.reading-status')).toHaveText(`Read on ${today()}`);
  });

  await test.step('importing the file again adds no entry', async () => {
    await importFile('Reading list: 0 entries added');
    expect(await driver.reading()).toHaveLength(3);
    await expect(titles(page)).toHaveCount(3);
  });
});
