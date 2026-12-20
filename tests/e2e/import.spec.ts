// The Import tab (BRIEF.md section 7.2) as built, driven by clicks: the first run opens it, a scan
// previews Chrome's history site by site, the owner picks the sites, the import shows progress and
// can be cancelled, and a report ends it. History is either browsed on the bench or filled through
// `chrome.history.addUrl` (import-driver.ts, bundled here and run in the dashboard page). A Google
// Takeout file (BRIEF.md section 7.3), invented, is chosen in the page and read in the built worker.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import { historyPreset } from '../fixtures/archive';
import type { ArchiveReader } from './archive-reader';
import { built, expect, firstRunPage, root, serviceWorkerOf, test } from './harness';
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
    // Chromium writes history in the background. One check of 20,000 URLs took from 8 to 33 s on
    // a busy machine, so the wait allows several; it is not part of the import's budget.
    await expect.poll(() => this.page.evaluate((u) => (globalThis as unknown as Global).importDriver.historyHas(u), urls), { timeout: 120_000 }).toBe(true);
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
  // Over 4,000 visits: their speed is the budget test's business, this one checks the result.
  await expect(tab.report).toHaveAccessibleName('Import complete', { timeout: 60_000 });
  expect(await tab.reportCounts()).toEqual({ Added: fresh - added, 'Already there': reports - (fresh - added), 'Skipped because removed': 0 });
  expect(await tab.audit()).toEqual({ pages: new Set(history.keyOf.values()).size, visits: fresh, problems: [] });
});

/**
 * The Import tab in a new dashboard page of a browser just started on an empty archive. The
 * first-run tab it opened is closed first, as the `context` fixture does: a second dashboard
 * would recount the archive after every batch of the import.
 */
async function openImport(context: BrowserContext): Promise<ImportTab> {
  await (await firstRunPage(context)).close();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${new URL((await serviceWorkerOf(context)).url()).host}/dashboard.html#/import`);
  return ImportTab.on(page);
}

test('the history preset, 20,000 entries with 5,000 on our sites, is scanned and imported within the budget', async ({ bench }) => {
  test.setTimeout(240_000);
  const history = historyPreset();
  expect(history.entries).toHaveLength(20_000);
  // Chromium goes on digesting 20,000 addresses added at once for a while after they are readable,
  // and a scan started then took 9 to 14 s instead of 3 to 4. Closing the browser lets it finish,
  // as record.spec.ts does for the archive: the scan below reads a history at rest, as the owner's is.
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-history-'));
  let context: BrowserContext | undefined;
  try {
    context = await bench.launch(built, profile);
    const filling = await openImport(context);
    await filling.addToHistory(history.entries.map((entry) => entry.url));
    await context.close();
    context = await bench.launch(built, profile);
    const tab = await openImport(context);
    expect(await tab.page.evaluate(() => (globalThis as unknown as Global).importDriver.historySize())).toBeGreaterThanOrEqual(20_000);
    await measureHistoryImport(tab, history);
  } finally {
    // Closed first: an open browser holds the profile's files.
    await context?.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function measureHistoryImport(tab: ImportTab, history: ReturnType<typeof historyPreset>): Promise<void> {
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
}

test('a Takeout file is read in the worker into the same preview, imported as takeout, and a file that is not Takeout is refused', async ({ context, extensionId }) => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html#/import`);
  const tab = await ImportTab.on(page);
  const main = page.locator('main');
  const takeout = main.getByRole('region', { name: 'Older history from Google Takeout' });
  await expect(takeout.getByRole('link', { name: 'takeout.google.com' })).toHaveAttribute('href', 'https://takeout.google.com/');
  await expect(takeout).toContainText('Takeout/Chrome/History.json');
  const chooser = takeout.getByLabel('Takeout file');

  await chooser.setInputFiles({ name: 'Bookmarks.json', mimeType: 'application/json', buffer: Buffer.from('{"Bookmarks": {"roots": {}}}') });
  const refusal = main.getByRole('alert');
  await expect(refusal).toContainText("Bookmarks.json: This file is not Chrome's history from Google Takeout");
  await refusal.getByRole('button', { name: 'Choose another file' }).click();

  // Invented, newest first as Takeout writes them, with a UTF-8 byte order mark.
  const T0 = Date.UTC(2018, 4, 2, 10, 0, 0);
  const at = (minutes: number): number => (T0 + minutes * 60_000) * 1000;
  const entries = [
    { url: TRECCANI_ENTROPIA, title: 'entropia | Treccani', time_usec: at(30), page_transition: 'TYPED', client_id: 'cHJvdmE=' },
    { url: 'https://www.example.com/', title: 'Esempio', time_usec: at(20), page_transition: 'LINK' },
    { url: DISORDINE, title: 'Disordine - Wikipedia', time_usec: at(10), page_transition: 'RELOAD' },
    { url: DISORDINE, title: 'Disordine - Wikipedia', time_usec: at(9), page_transition: 'LINK' },
    'Your data is encrypted and cannot be exported',
    { url: ENTROPIA, title: 'Entropia - Wikipedia', time_usec: at(0), page_transition: 'LINK', favicon_url: 'https://it.wikipedia.org/favicon.ico' },
  ];
  const file = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ 'Browser History': entries }, null, 2))]);
  await chooser.setInputFiles({ name: 'History.json', mimeType: 'application/json', buffer: file });

  const table = main.getByRole('table', { name: 'What the Takeout file holds, site by site' });
  await expect(table).toBeVisible({ timeout: 30_000 });
  const notes = main.getByRole('list', { name: 'What the file holds' });
  await expect(notes).toContainText('6 entries in the file, 1 of other sites.');
  await expect(notes).toContainText('1 entry is no visit');
  await expect(notes).toContainText('1 entry could not be read');
  const rows = async () => (await table.locator('tbody tr').allInnerTexts()).map((row) => row.split('\t').map((cell) => cell.trim()));
  expect((await rows()).map((cells) => [cells[0], cells[1], cells[2], cells[5], cells[6]])).toEqual([
    ['Wikipedia', '2', '2', '2', '0'],
    ['Treccani', '1', '1', '1', '0'],
  ]);
  await expect(table.locator('tbody tr[data-site="wikipedia"] time').first()).toHaveAttribute('datetime', new Date(T0).toISOString());
  expect((await tab.audit()).visits).toBe(0);

  await tab.startImport();
  await expect(tab.report).toHaveAccessibleName('Import complete');
  expect(await tab.reportCounts()).toEqual({ Added: 3, 'Already there': 0, 'Skipped because removed': 0 });
  const visits = await page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  expect(visits.map((visit) => [visit.page, visit.time, visit.from, visit.source])).toEqual([
    [key(ENTROPIA), T0, undefined, 'takeout'],
    [key(DISORDINE), T0 + 9 * 60_000, undefined, 'takeout'],
    [key(TRECCANI_ENTROPIA), T0 + 30 * 60_000, undefined, 'takeout'],
  ]);

  // The same file again adds nothing.
  await tab.report.getByRole('button', { name: 'Done' }).click();
  await chooser.setInputFiles({ name: 'BrowserHistory.json', mimeType: 'application/json', buffer: file });
  await expect(table).toBeVisible({ timeout: 30_000 });
  expect((await rows()).map((cells) => [cells[0], cells[5], cells[6]])).toEqual([
    ['Wikipedia', '0', '2'],
    ['Treccani', '0', '1'],
  ]);
  expect(await tab.audit()).toEqual({ pages: 3, visits: 3, problems: [] });
});
