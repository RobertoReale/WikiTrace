// The Import tab (BRIEF.md section 7.2) as built, driven by clicks: the first run opens it, a scan
// previews Chrome's history site by site, the owner picks the sites, the import shows progress and
// can be cancelled, and a report ends it. History is either browsed on the bench or filled through
// `chrome.history.addUrl` (import-driver.ts, bundled here and run in the dashboard page).

import type { Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import { historyPreset } from '../fixtures/archive';
import type { ArchiveReader } from './archive-reader';
import { expect, firstRunPage, root, test } from './harness';
import type { Audit, ImportDriver } from './import-driver';

const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';

/** BRIEF.md section 12: importing 20,000 history entries, 5,000 of them on our sites. */
const IMPORT_BUDGET_MS = 15_000;

interface Global {
  archiveReader: ArchiveReader;
  importDriver: ImportDriver;
}

let driverCode: string | undefined;

async function driver(): Promise<string> {
  if (driverCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'import-driver.ts')],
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
  constructor(readonly page: Page) {}

  static async on(page: Page): Promise<ImportTab> {
    await expect(page.locator('#view-title')).toHaveText('Import');
    await page.evaluate(await driver());
    return new ImportTab(page);
  }

  private get main() {
    return this.page.locator('main');
  }

  get table() {
    return this.main.getByRole('table', { name: "What Chrome's history holds, site by site" });
  }

  row(site: string) {
    return this.table.locator(`tbody tr[data-site="${site}"]`);
  }

  get report() {
    return this.main.getByRole('region', { name: /^Import (complete|cancelled)$/ });
  }

  async scan(): Promise<void> {
    await this.main.getByRole('button', { name: "Scan Chrome's history" }).click();
    await expect(this.table).toBeVisible({ timeout: 30_000 });
  }

  async scanAgain(): Promise<void> {
    await this.report.getByRole('button', { name: 'Done' }).click();
    await this.scan();
  }

  async startImport(): Promise<void> {
    await this.main.getByRole('button', { name: 'Import the chosen sites' }).click();
  }

  /** A row as `[site, pages, visits, new, already known]`, and whether it is chosen. */
  async preview(): Promise<[string, string, string, string, string, boolean][]> {
    const rows = await this.table.locator('tbody tr').all();
    return Promise.all(
      rows.map(async (row) => {
        const cells = (await row.locator('th, td').allInnerTexts()).map((text) => text.trim());
        const chosen = await row.getByRole('checkbox').isChecked();
        return [cells[0] ?? '', cells[1] ?? '', cells[2] ?? '', cells[5] ?? '', cells[6] ?? '', chosen] as [string, string, string, string, string, boolean];
      }),
    );
  }

  /** The sum of a column of numbers in the preview. */
  async total(column: 'pages' | 'visits' | 'new' | 'known'): Promise<number> {
    const index = { pages: 1, visits: 2, new: 3, known: 4 }[column];
    const cell = (row: readonly (string | boolean)[]): number => Number(String(row[index]).replace(/,/g, ''));
    return (await this.preview()).reduce((sum, row) => sum + cell(row), 0);
  }

  /** The report's lines, as `{ Added: n, … }`. */
  async reportCounts(): Promise<Record<string, number>> {
    const lines = await this.report.getByRole('listitem').allInnerTexts();
    return Object.fromEntries(
      lines.map((line) => {
        const [label = '', count = ''] = line.split(': ');
        return [label, Number(count.replace(/ visits?$/, '').replace(/,/g, ''))];
      }),
    );
  }

  async audit(): Promise<Audit> {
    return this.page.evaluate(() => (globalThis as unknown as Global).importDriver.audit());
  }

  async addToHistory(urls: string[]): Promise<void> {
    await this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.addToHistory(u), urls);
    // Chromium writes history in the background.
    await expect.poll(() => this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.historyHas(u), urls), { timeout: 30_000 }).toBe(true);
  }

  async historyHas(urls: string[]): Promise<boolean> {
    return this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.historyHas(u), urls);
  }
}

test('on first run the dashboard opens on Import; a scan previews history per site, and only the sites chosen are imported', async ({ bench }) => {
  const context = await bench.launch();
  const page = await firstRunPage(context);
  const tab = await ImportTab.on(page);
  await expect(page.locator('main')).toContainText("Chrome keeps only about 90 days of history; Google Takeout reaches further back.");

  await page.evaluate(() => (globalThis as unknown as Global).archiveReader.saveSettings({ paused: true }));
  const reader = await context.newPage();
  await reader.goto(ELENCO);
  await reader.locator('#mw-content-text a[title="Entropia"]').click();
  await expect(reader).toHaveURL(ENTROPIA);
  await reader.locator('#mw-content-text a[title="Disordine"]').click();
  await expect(reader).toHaveURL(DISORDINE);
  await reader.goto(TRECCANI_ENTROPIA);
  await expect.poll(() => tab.historyHas([ELENCO, ENTROPIA, DISORDINE, TRECCANI_ENTROPIA])).toBe(true);

  await tab.scan();
  expect(await tab.preview()).toEqual([
    ['Wikipedia', '3', '3', '3', '0', true],
    ['Treccani', '1', '1', '1', '0', true],
  ]);
  // Nothing is written by a scan.
  expect((await tab.audit()).visits).toBe(0);

  await tab.row('treccani').getByRole('checkbox').uncheck();
  await tab.startImport();
  await expect(tab.report).toHaveAccessibleName('Import complete');
  expect(await tab.reportCounts()).toEqual({ Added: 3, 'Already there': 0, 'Skipped because removed': 0 });
  const visits = await page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  expect(visits.map((visit) => [visit.page, visit.from, visit.source])).toEqual([
    [key(ELENCO), undefined, 'history'],
    [key(ENTROPIA), key(ELENCO), 'history'],
    [key(DISORDINE), key(ENTROPIA), 'history'],
  ]);
  // The header's counts follow the import by themselves.
  await expect(page.getByRole('list', { name: 'Pages and visits per site' }).getByRole('listitem')).toHaveText(['Wikipedia 3 pages · 3 visits']);

  await tab.scanAgain();
  expect(await tab.preview()).toEqual([
    ['Wikipedia', '3', '3', '0', '3', false],
    ['Treccani', '1', '1', '1', '0', true],
  ]);
  // The dates of the preview are those of the visits.
  const first = visits[0]?.time ?? 0;
  const last = visits.at(-1)?.time ?? 0;
  await expect(tab.row('wikipedia').locator('time').first()).toHaveAttribute('datetime', new Date(first).toISOString());
  await expect(tab.row('wikipedia').locator('time').nth(1)).toHaveAttribute('datetime', new Date(last).toISOString());

  await tab.startImport();
  await expect(tab.report).toHaveAccessibleName('Import complete');
  expect(await tab.reportCounts()).toEqual({ Added: 1, 'Already there': 0, 'Skipped because removed': 0 });
  expect(await tab.audit()).toEqual({ pages: 4, visits: 4, problems: [] });
});

test('cancelling an import halfway leaves a consistent archive, and a second run completes it', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  const tab = await ImportTab.on(page);
  const history = historyPreset('cancel');
  await tab.addToHistory(history.entries.filter((entry) => history.keyOf.has(entry.url)).map((entry) => entry.url));

  await tab.scan();
  // A section entry visited within 2 s of its page's own is one visit with it (BRIEF.md section 5):
  // `visits` counts the reports, `new` the visits they make.
  const reports = await tab.total('visits');
  const fresh = await tab.total('new');
  expect(fresh).toBeGreaterThan(4_000);
  await tab.startImport();
  // Cancel as soon as the first batch is written.
  const progress = page.getByRole('progressbar', { name: 'Import progress' });
  await expect.poll(async () => Number(await progress.getAttribute('value'))).toBeGreaterThan(0);
  await page.locator('main').getByRole('button', { name: 'Cancel' }).click();
  await expect(tab.report).toHaveAccessibleName('Import cancelled');
  await expect(tab.report).toContainText('Scan again and import to complete it.');

  const added = (await tab.reportCounts())['Added'] ?? 0;
  expect(added).toBeGreaterThan(0);
  expect(added).toBeLessThan(fresh);
  const halfway = await tab.audit();
  expect(halfway.problems).toEqual([]);
  expect(halfway.visits).toBe(added);

  await tab.scanAgain();
  expect(await tab.total('new')).toBe(fresh - added);
  expect(await tab.total('known')).toBe(reports - (fresh - added));
  await tab.startImport();
  await expect(tab.report).toHaveAccessibleName('Import complete');
  expect(await tab.reportCounts()).toEqual({ Added: fresh - added, 'Already there': reports - (fresh - added), 'Skipped because removed': 0 });
  expect(await tab.audit()).toEqual({ pages: new Set(history.keyOf.values()).size, visits: fresh, problems: [] });
});

test('the history preset, 20,000 entries with 5,000 on our sites, is scanned and imported within the budget', async ({ context, extensionId }) => {
  test.setTimeout(180_000);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  const tab = await ImportTab.on(page);
  const history = historyPreset();
  expect(history.entries).toHaveLength(20_000);
  await tab.addToHistory(history.entries.map((entry) => entry.url));
  expect(await page.evaluate(() => (globalThis as unknown as Global).importDriver.historySize())).toBeGreaterThanOrEqual(20_000);

  const scanStart = Date.now();
  await tab.scan();
  const scanned = Date.now() - scanStart;
  const reports = await tab.total('visits');
  const fresh = await tab.total('new');
  const importStart = Date.now();
  await tab.startImport();
  await expect(tab.report).toHaveAccessibleName('Import complete', { timeout: 60_000 });
  const imported = Date.now() - importStart;
  console.log(`history preset: scan ${String(scanned)} ms, import ${String(imported)} ms, ${String(reports)} reports, ${String(fresh)} visits`);

  expect(scanned + imported).toBeLessThanOrEqual(IMPORT_BUDGET_MS);
  expect(await tab.reportCounts()).toEqual({ Added: fresh, 'Already there': reports - fresh, 'Skipped because removed': 0 });
  expect(await tab.audit()).toEqual({ pages: new Set(history.keyOf.values()).size, visits: fresh, problems: [] });
});
