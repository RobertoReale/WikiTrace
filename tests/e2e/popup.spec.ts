// The toolbar popup, the revisit icon's badge and the custom sites (PLAN.md task 6.3) in the built
// extension, on the bench. The popup is opened as a page, `popup.html?tab=<id>`, describing the tab
// of that id as it describes the active tab when opened from the toolbar. What was recorded is
// read with the extension's own code (popup-driver.ts, bundled here) in an extension page.
//
// A navigation that must record nothing is followed by one that must record a visit: the service
// worker handles events in order, so once that visit is in the archive, anything the first one
// recorded is too.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { CustomSite } from '../../src/core/sites';
import { topicName } from '../../src/core/topics';
import { archivePreset } from '../fixtures/archive';
import type { GraphFill } from './graph-fill';
import { expect, root, test } from './harness';
import type { PopupDriver } from './popup-driver';

/** PLAN.md task 6.3: the popup is ready within 200 ms on `large`. */
const READY_BUDGET_MS = 200;

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const PANE = 'https://www.ricettario.example/pane/';
const FOCACCIA = 'https://www.ricettario.example/focaccia/';
const GRISSINI = 'https://www.ricettario.example/grissini/';
const RICETTARIO: CustomSite = { host: 'ricettario.example' };
const DAY = 24 * 60 * 60 * 1000;

function key(url: string, custom: readonly CustomSite[] = []): string {
  const identity = identifyPage(url, custom);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

interface Global {
  popupDriver: PopupDriver;
  graphFill: GraphFill;
}

const bundles = new Map<string, string>();

async function bundle(file: string): Promise<string> {
  let code = bundles.get(file);
  if (code === undefined) {
    const result = await build({
      entryPoints: [join(root, 'tests', 'e2e', file)],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    code = result.outputFiles[0]?.text;
    if (code === undefined) throw new Error('esbuild wrote no bundle');
    bundles.set(file, code);
  }
  return code;
}

/** An extension page with the driver loaded. */
class Driver {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Driver> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
    await page.evaluate(await bundle('popup-driver.ts'));
    return new Driver(page);
  }

  visits(): Promise<[string, string | undefined, string][]> {
    return this.page.evaluate(async () => (await (globalThis as unknown as Global).popupDriver.visits()).map((v): [string, string | undefined, string] => [v.page, v.from, v.how]));
  }

  async expectVisits(expected: [string, string | undefined, string][]): Promise<void> {
    await expect.poll(() => this.visits()).toEqual(expected);
  }

  pages(): Promise<{ key: string; visitCount: number }[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).popupDriver.pages());
  }

  reading() {
    return this.page.evaluate(() => (globalThis as unknown as Global).popupDriver.reading());
  }

  customSites(): Promise<CustomSite[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).popupDriver.customSites());
  }

  settings() {
    return this.page.evaluate(() => (globalThis as unknown as Global).popupDriver.settings());
  }

  recordEarlier(url: string, time: number): Promise<void> {
    return this.page.evaluate(([u, t]) => (globalThis as unknown as Global).popupDriver.recordEarlier(u, t), [url, time] as const);
  }

  override(pageKey: string, topic: 'science'): Promise<void> {
    return this.page.evaluate(([k, t]) => (globalThis as unknown as Global).popupDriver.override({ key: k, topic: t }), [pageKey, topic] as const);
  }

  tabOf(url: string): Promise<number> {
    return this.page.evaluate((u) => (globalThis as unknown as Global).popupDriver.tabOf(u), url);
  }

  badge(tabId: number): Promise<string> {
    return this.page.evaluate((id) => (globalThis as unknown as Global).popupDriver.badge(id), tabId);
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

function state(popup: Page) {
  return popup.locator('.popup');
}

/** Follows the link to `title` in the article, in the same tab. */
async function follow(page: Page, title: string, url: string): Promise<void> {
  await page.locator(`#mw-content-text a[title="${title}"]`).click();
  await expect(page).toHaveURL(url);
}

test('a tracked article: first visit, then a revisit with its visits, dates and topic; reading list, graph and the toolbar badge', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const tab = await context.newPage();
  await tab.goto(ENTROPIA);
  const tabId = await driver.tabOf(ENTROPIA);

  await test.step('the first visit flashes a tick on the toolbar button, which then goes', async () => {
    // The tick stays 2 s: polled closely from the moment the page loaded.
    await expect.poll(() => driver.badge(tabId), { intervals: [25] }).toBe('✓');
    await expect.poll(() => driver.badge(tabId), { timeout: 10_000 }).toBe('');
  });

  await test.step('the popup says the article was recorded, once, with its date', async () => {
    await driver.expectVisits([[key(ENTROPIA), undefined, 'typed']]);
    const popup = await openPopup(context, extensionId, driver, ENTROPIA);
    await expect(state(popup)).toHaveAttribute('data-state', 'first');
    await expect(popup.getByRole('heading', { level: 2 })).toHaveText('Entropia');
    await expect(popup.locator('.popup-status')).toHaveText('First visit: recorded.');
    await expect(popup.locator('.popup-facts')).toContainText('Visits1');
    await expect(popup.locator('.popup-facts time').first()).toHaveAttribute('datetime', new RegExp(`^${new Date().toISOString().slice(0, 10)}`));
    await expect(popup.getByRole('button', { name: 'Pause Wikipedia' })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Pause everything' })).toBeVisible();
    await popup.close();
  });

  await test.step('read again, with a visit of an earlier day: a revisit, with both visits, both dates and the topic', async () => {
    const yesterday = Date.now() - DAY;
    await driver.recordEarlier(CALORE, yesterday);
    await driver.override(key(CALORE), 'science');
    await follow(tab, 'Termodinamica', TERMODINAMICA);
    await follow(tab, 'Calore', CALORE);
    await driver.expectVisits([
      [key(CALORE), undefined, 'typed'],
      [key(ENTROPIA), undefined, 'typed'],
      [key(TERMODINAMICA), key(ENTROPIA), 'link'],
      [key(CALORE), key(TERMODINAMICA), 'link'],
    ]);
    // A revisit: the revisit icon, and the number of visits on the badge, which stays.
    await expect.poll(() => driver.badge(tabId)).toBe('2');

    const popup = await openPopup(context, extensionId, driver, CALORE);
    await expect(state(popup)).toHaveAttribute('data-state', 'revisit');
    await expect(popup.getByRole('heading', { level: 2 })).toHaveText('Calore');
    await expect(popup.locator('.popup-status')).toHaveText('You have read this before: 2 visits.');
    const visits = popup.getByRole('list', { name: 'Latest visits' }).locator('time');
    await expect(visits).toHaveCount(2);
    // Newest first; the first visit is the one of yesterday.
    const times = await visits.evaluateAll((elements) => elements.map((element) => Date.parse(element.getAttribute('datetime') ?? '')));
    expect(times[1]).toBe(yesterday);
    expect(times[0]).toBeGreaterThan(yesterday);
    await expect(popup.locator('.popup-facts')).toContainText(`Topic${topicName('science')} · your choice`);

    await test.step('Add to reading list saves it with its topic, once', async () => {
      await popup.getByRole('button', { name: 'Add to reading list' }).click();
      await expect(popup.getByRole('button', { name: 'In your reading list' })).toBeDisabled();
      const reading = await driver.reading();
      expect(reading.map(({ key: k, title, url, category }) => ({ key: k, title, url, category }))).toEqual([
        { key: key(CALORE), title: 'Calore', url: CALORE, category: topicName('science') },
      ]);
    });

    await test.step('Show in graph opens Focus on its subject', async () => {
      const [dashboard] = await Promise.all([context.waitForEvent('page'), popup.getByRole('button', { name: 'Show in graph' }).click()]);
      // Its Wikidata item once enrichment has found it, its key before.
      const byKey = new URLSearchParams({ subject: key(CALORE) }).toString();
      await expect(dashboard).toHaveURL(new RegExp(`/dashboard\\.html#/focus\\?(subject=Q\\d+|${byKey})$`));
    });
  });

  await test.step('a page no site tracks takes the badge and the revisit icon away', async () => {
    await tab.goto(PANE);
    await expect.poll(() => driver.badge(tabId)).toBe('');
  });
});

test('a site no one tracks: "Track this site" in the popup records the next visit, and Settings removes it, keeping its pages or not', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const tab = await context.newPage();
  await tab.goto(PANE);
  const popup = await openPopup(context, extensionId, driver, PANE);

  await test.step('the popup says the site is not tracked and offers to track it', async () => {
    await expect(state(popup)).toHaveAttribute('data-state', 'untracked');
    await expect(popup.getByRole('heading', { level: 2 })).toHaveText('This site is not tracked');
    await expect(popup.locator('section')).toContainText('Pages of ricettario.example are not recorded.');
    // Any page can be saved to read later, tracked or not (task 6.4, tests/e2e/reading.spec.ts).
    await expect(popup.getByRole('button', { name: 'Add to reading list' })).toBeEnabled();
    await popup.getByRole('button', { name: 'Track this site' }).click();
    await expect(popup.getByRole('status')).toHaveText('ricettario.example is tracked: your next visit to it is recorded.');
    await expect(state(popup)).toHaveAttribute('data-state', 'not-recorded');
    await expect(popup.locator('.popup-status')).toHaveText('Not in the archive yet: your next visit to it is recorded.');
    expect(await driver.customSites()).toEqual([RICETTARIO]);
  });

  await test.step('the next visit to the site is recorded', async () => {
    await tab.getByRole('link', { name: 'Focaccia alla genovese' }).click();
    await expect(tab).toHaveURL(FOCACCIA);
    // The tab showed no page of a tracked site when the link was followed, so the visit has no origin.
    await driver.expectVisits([[key(FOCACCIA, [RICETTARIO]), undefined, 'link']]);
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tab=${String(await driver.tabOf(FOCACCIA))}`);
    await expect(state(popup)).toHaveAttribute('data-state', 'first');
    await expect(popup.getByRole('button', { name: 'Pause ricettario.example' })).toBeVisible();
  });

  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
  const added = settings.getByRole('list', { name: 'Sites you added' });

  await test.step('Settings lists the site; removing it with its pages takes them, and Undo puts both back', async () => {
    await expect(added.getByRole('checkbox', { name: 'Record ricettario.example' })).toBeChecked();
    await added.getByRole('button', { name: 'Remove ricettario.example' }).click();
    const question = settings.getByRole('group', { name: 'Remove ricettario.example' });
    await expect(question).toContainText('The archive holds 1 page of it.');
    await question.getByRole('button', { name: 'Remove its pages too' }).click();
    await expect(settings.locator('.toast')).toContainText('ricettario.example and its 1 page are removed.');
    await expect.poll(() => driver.customSites()).toEqual([]);
    expect(await driver.pages()).toEqual([]);
    await settings.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => driver.pages()).toEqual([{ key: key(FOCACCIA, [RICETTARIO]), visitCount: 1 }]);
    expect(await driver.customSites()).toEqual([RICETTARIO]);
  });

  await test.step('removing it and keeping its pages leaves them in the archive, and nothing more is recorded', async () => {
    await added.getByRole('button', { name: 'Remove ricettario.example' }).click();
    await settings.getByRole('group', { name: 'Remove ricettario.example' }).getByRole('button', { name: 'Keep its pages' }).click();
    await expect.poll(() => driver.customSites()).toEqual([]);
    await expect(settings.getByText('No site added yet.')).toBeVisible();
    expect(await driver.pages()).toEqual([{ key: key(FOCACCIA, [RICETTARIO]), visitCount: 1 }]);
    // Not recorded: followed by a visit that is.
    await tab.getByRole('link', { name: 'Grissini torinesi' }).click();
    await expect(tab).toHaveURL(GRISSINI);
    await tab.goto(ENTROPIA);
    await driver.expectVisits([
      [key(FOCACCIA, [RICETTARIO]), undefined, 'link'],
      [key(ENTROPIA), undefined, 'typed'],
    ]);
  });

  await test.step('a site added in Settings, by any address of it, is tracked again', async () => {
    await settings.getByRole('textbox', { name: 'Add a site' }).fill(GRISSINI);
    await settings.getByRole('button', { name: 'Track this site' }).click();
    await expect(added.getByRole('checkbox', { name: 'Record ricettario.example' })).toBeChecked();
    expect(await driver.customSites()).toEqual([RICETTARIO]);
    // A default site is refused, and says why.
    await settings.getByRole('textbox', { name: 'Add a site' }).fill('it.wikipedia.org');
    await settings.getByRole('button', { name: 'Track this site' }).click();
    await expect(settings.getByRole('alert')).toContainText('Wikipedia, Treccani and Il Post are tracked already.');
    expect(await driver.customSites()).toEqual([RICETTARIO]);
  });
});

test('a browser page: the popup says there is nothing to record', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const browserPage = await context.newPage();
  await browserPage.goto('chrome://version/');
  // A page of the browser, and one of the extension itself (the driver's).
  for (const url of ['chrome://version/', `chrome-extension://${extensionId}/dashboard.html#/import`]) {
    const popup = await openPopup(context, extensionId, driver, url);
    await expect(state(popup)).toHaveAttribute('data-state', 'browser');
    await expect(popup.getByRole('heading', { level: 2 })).toHaveText('Nothing to record here');
    await expect(popup.getByRole('button', { name: 'Track this site' })).toHaveCount(0);
    await expect(popup.getByRole('button', { name: 'Open the dashboard' })).toBeVisible();
    await popup.close();
  }
});

test('pausing from the popup stops recording: everything, then only the site of the page', async ({ context, extensionId }) => {
  const driver = await Driver.open(context, extensionId);
  const tab = await context.newPage();
  await tab.goto(ENTROPIA);
  await driver.expectVisits([[key(ENTROPIA), undefined, 'typed']]);
  const popup = await openPopup(context, extensionId, driver, ENTROPIA);
  const reopen = async (url: string): Promise<void> => {
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tab=${String(await driver.tabOf(url))}`);
    await expect(popup.locator('body')).toHaveAttribute('data-ready-at', /^\d+$/);
  };

  await test.step('Pause everything: the next article is not recorded', async () => {
    await popup.getByRole('button', { name: 'Pause everything' }).click();
    await expect(popup.getByRole('button', { name: 'Resume recording' })).toBeVisible();
    await expect(popup.locator('.popup-status')).toHaveText('Paused: nothing is recorded.');
    expect((await driver.settings()).paused).toBe(true);
    await follow(tab, 'Termodinamica', TERMODINAMICA);
  });

  await test.step('Resume, then pause Wikipedia: its next article is not recorded, a Treccani entry is', async () => {
    await reopen(TERMODINAMICA);
    await expect(popup.locator('.popup-status')).toHaveText('Paused: nothing is recorded.');
    await expect(state(popup)).toHaveAttribute('data-state', 'not-recorded');
    await popup.getByRole('button', { name: 'Resume recording' }).click();
    await expect(popup.getByRole('button', { name: 'Pause everything' })).toBeVisible();
    await popup.getByRole('button', { name: 'Pause Wikipedia' }).click();
    await expect(popup.getByRole('button', { name: 'Resume Wikipedia' })).toBeVisible();
    await expect(popup.locator('.popup-status')).toHaveText('Wikipedia is paused: its pages are not recorded.');
    expect(await driver.settings()).toMatchObject({ paused: false, pausedSites: ['wikipedia'] });
    await follow(tab, 'Calore', CALORE);
    await tab.goto(TRECCANI_ENTROPIA);
    await driver.expectVisits([
      [key(ENTROPIA), undefined, 'typed'],
      [key(TRECCANI_ENTROPIA), undefined, 'typed'],
    ]);
  });
});

test('on large, the popup of an article read many times is ready within 200 ms', async ({ context, extensionId }) => {
  // Storing `large` takes about half a minute.
  test.setTimeout(300_000);
  const { archive } = archivePreset('large');
  const most = archive.pages.filter((page) => page.site === 'wikipedia' && page.kind === 'article').sort((a, b) => b.visitCount - a.visitCount)[0];
  if (most === undefined) throw new Error('large has no Wikipedia article');

  const fill = await context.newPage();
  await fill.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  await fill.evaluate(await bundle('graph-fill.ts'));
  // Online lookups go off with the fill, so the queue asks the bench for none of large's pages.
  await fill.evaluate(() => (globalThis as unknown as Global).graphFill.fill('large'));
  await fill.close();

  // The bench has no fixture for large's invented articles: the tab gets a page of its own.
  await context.route(most.url, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>Pagina - Wikipedia</title><link rel="icon" href="data:,"></head><body><p>Pagina</p></body></html>' }));
  const tab = await context.newPage();
  await tab.goto(most.url);
  const driver = await Driver.open(context, extensionId);
  await expect.poll(async () => (await driver.pages()).find((page) => page.key === most.key)?.visitCount).toBe(most.visitCount + 1);

  const tabId = await driver.tabOf(most.url);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html?tab=${String(tabId)}`);
    await expect(popup.locator('body')).toHaveAttribute('data-ready-at', /^\d+$/);
    await expect(state(popup)).toHaveAttribute('data-state', 'revisit');
    await expect(popup.locator('.popup-status')).toHaveText(`You have read this before: ${(most.visitCount + 1).toLocaleString('en')} visits.`);
    await expect(popup.getByRole('list', { name: 'Latest visits' }).locator('li')).toHaveCount(Math.min(8, most.visitCount + 1));
    times.push(Number(await popup.locator('body').getAttribute('data-ready-at')));
    await popup.close();
  }
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? Infinity;
  console.log(`popup on large (${String(archive.pages.length)} pages, ${String(archive.visits.length)} visits), ready at ${times.join(', ')} ms; median ${String(median)} ms`);
  expect(median).toBeLessThan(READY_BUDGET_MS);
});
