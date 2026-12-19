// The automatic top-up (PLAN.md task 2.7) as built: the service worker's own daily alarm, fired
// by the test as the browser fires it, imports what Chrome's history gained since the owner's
// manual import, and the Import tab says when it ran and what it added. Driven from a dashboard
// page with topup-driver.ts, bundled here.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { Settings } from '../../src/core/settings';
import type { TopUpState } from '../../src/import/topup';
import type { ArchiveReader, RecordedVisit } from './archive-reader';
import { expect, root, test } from './harness';
import type { Audit, ImportDriver } from './import-driver';
import type { TopUpDriver } from './topup-driver';
import { ServiceWorkerControl } from './worker-control';

const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';

interface Global {
  archiveReader: ArchiveReader;
  importDriver: ImportDriver;
  topUpDriver: TopUpDriver;
}

let driverCode: string | undefined;

async function driver(): Promise<string> {
  if (driverCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'topup-driver.ts')],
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

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

/** The Import tab of a dashboard page, and the driver run in that page. */
class ImportTab {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<ImportTab> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
    await expect(page.locator('#view-title')).toHaveText('Import');
    await page.evaluate(await driver());
    return new ImportTab(page);
  }

  private get main() {
    return this.page.locator('main');
  }

  /** The top-up's section of the tab. */
  get topUp() {
    return this.main.getByRole('region', { name: 'Automatic top-up' });
  }

  get topUpStatus() {
    return this.topUp.getByRole('status');
  }

  /** The owner's manual import of every site with something new, by clicks. */
  async importHistory(): Promise<void> {
    await this.main.getByRole('button', { name: "Scan Chrome's history" }).click();
    await this.main.getByRole('button', { name: 'Import the chosen sites' }).click();
    const report = this.main.getByRole('region', { name: 'Import complete' });
    await expect(report).toBeVisible();
    await report.getByRole('button', { name: 'Done' }).click();
  }

  async saveSettings(changes: Partial<Settings>): Promise<void> {
    await this.page.evaluate((c) => (globalThis as unknown as Global).archiveReader.saveSettings(c), changes);
  }

  async visits(): Promise<RecordedVisit[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  }

  /** Every visit as `[page, from, how, source]`, oldest first. */
  async trail(): Promise<[string, string | undefined, string, string][]> {
    return (await this.visits()).map((visit) => [visit.page, visit.from, visit.how, visit.source]);
  }

  async audit(): Promise<Audit> {
    return this.page.evaluate(() => (globalThis as unknown as Global).importDriver.audit());
  }

  /** Waits until Chromium, which writes history in the background, has a visit of each of `urls`. */
  async historyHas(urls: string[]): Promise<void> {
    await expect
      .poll(() => this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.historyHas(u), urls), { timeout: 30_000 })
      .toBe(true);
  }

  async addToHistory(urls: string[]): Promise<void> {
    await this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.addToHistory(u), urls);
    await this.historyHas(urls);
  }

  async trigger(): Promise<void> {
    await this.page.evaluate(() => (globalThis as unknown as Global).topUpDriver.trigger());
  }

  async state(): Promise<TopUpState> {
    return this.page.evaluate(() => (globalThis as unknown as Global).topUpDriver.state());
  }

  async visitCount(): Promise<number> {
    return this.page.evaluate(() => (globalThis as unknown as Global).topUpDriver.visitCount());
  }

  async holdAfter(count: number): Promise<number> {
    return this.page.evaluate((n) => (globalThis as unknown as Global).topUpDriver.holdAfter(n), count);
  }

  async release(): Promise<void> {
    await this.page.evaluate(() => (globalThis as unknown as Global).topUpDriver.release());
  }
}

/** Follows the link to `title` in the article, in the same tab. */
async function follow(page: Page, title: string, url: string): Promise<void> {
  await page.locator(`#mw-content-text a[title="${title}"]`).click();
  await expect(page).toHaveURL(url);
}

test('visits made while tracking was paused are brought in by the top-up, exactly once, and the Import tab says so', async ({ context, extensionId }) => {
  const tab = await ImportTab.open(context, extensionId);
  await expect(tab.topUpStatus).toHaveText("It starts after your first import of Chrome's history.");
  await tab.saveSettings({ paused: true });

  const browser = await context.newPage();
  await browser.goto(ELENCO);
  await follow(browser, 'Entropia', ENTROPIA);
  await tab.historyHas([ELENCO, ENTROPIA]);
  await tab.importHistory();
  await expect(tab.topUpStatus).toHaveText('It has not run yet. It waits while tracking is paused, and brings in the pause after it.');
  const manual = await tab.visits();
  expect(manual).toHaveLength(2);

  // Still paused: a link from the page imported, and an address typed.
  await follow(browser, 'Disordine', DISORDINE);
  await browser.goto(TRECCANI_ENTROPIA);
  await tab.historyHas([DISORDINE, TRECCANI_ENTROPIA]);
  await tab.saveSettings({ paused: false });
  expect(await tab.visits()).toEqual(manual);

  await tab.trigger();
  // The day of overlap reads the manual import's two visits again, and finds them there.
  await expect(tab.topUpStatus).toHaveText(/^Last run .+: 2 visits added, 2 already there\.$/);
  expect(await tab.trail()).toEqual([
    [key(ELENCO), undefined, 'typed', 'history'],
    [key(ENTROPIA), key(ELENCO), 'link', 'history'],
    [key(DISORDINE), key(ENTROPIA), 'link', 'history'],
    [key(TRECCANI_ENTROPIA), undefined, 'typed', 'history'],
  ]);
  const toppedUp = await tab.visits();
  expect(toppedUp.filter((visit) => visit.until !== undefined)).toEqual([]);

  await tab.trigger();
  await expect(tab.topUpStatus).toHaveText(/^Last run .+: 0 visits added, 4 already there\.$/);
  expect(await tab.visits()).toEqual(toppedUp);
  expect(await tab.audit()).toEqual({ pages: 4, visits: 4, problems: [] });
});

test('a service worker stopped in the middle of a top-up leaves a valid archive, and the next top-up completes it, each visit once', async ({ context, extensionId }) => {
  test.setTimeout(120_000);
  const tab = await ImportTab.open(context, extensionId);
  const worker = await ServiceWorkerControl.attach(context, tab.page, extensionId);
  // Paused, so that the manual import has a visit to add.
  await tab.saveSettings({ paused: true });
  const browser = await context.newPage();
  await browser.goto(ELENCO);
  await tab.historyHas([ELENCO]);
  await tab.importHistory();
  await tab.saveSettings({ paused: false });
  const before = await tab.visitCount();
  expect(before).toBe(1);
  const { cursor } = await tab.state();
  expect(cursor).toBeDefined();

  // Six slices of 500 visits: added with `addUrl`, one visit each, now.
  const urls = Array.from({ length: 3_000 }, (_, i) => `https://it.wikipedia.org/wiki/Voce_di_prova_${String(i + 1)}`);
  await tab.addToHistory(urls);

  await tab.trigger();
  // Once a slice is written, the top-up waits to move its cursor; it is stopped there.
  await tab.holdAfter(before);
  await worker.stop();
  await tab.release();
  const stopped = await tab.visitCount();
  expect(stopped).toBeGreaterThan(before);
  expect(stopped).toBeLessThan(before + urls.length);
  const interrupted = await tab.state();
  expect(interrupted.last?.complete).not.toBe(true);
  expect(await tab.audit()).toEqual({ pages: stopped, visits: stopped, problems: [] });

  await tab.trigger();
  await expect.poll(async () => (await tab.state()).last?.complete, { timeout: 60_000 }).toBe(true);
  const { last } = await tab.state();
  // Every visit once: those written before the stop are found again, the rest added.
  expect(last).toMatchObject({ added: before + urls.length - stopped, skipped: 0 });
  expect(last?.known).toBeGreaterThanOrEqual(stopped - before);
  expect(await tab.audit()).toEqual({ pages: before + urls.length, visits: before + urls.length, problems: [] });
  expect((await tab.visits()).filter((visit) => visit.until !== undefined)).toEqual([]);
  await expect(tab.topUpStatus).toHaveText(new RegExp(`^Last run .+: ${(before + urls.length - stopped).toLocaleString('en')} visits added, `));
});
