// The whole journey of a new owner (PLAN.md task 7.3), in the built extension, on the bench: the
// extension is installed and opens on Import; version 1's export comes in; Chrome's history comes
// in; the online lookups finish; the Map and Explore show the subjects; a subject's panel says why
// it is connected to another; a page is removed from the Library; a backup is downloaded and holds
// what the owner has, without the removed page and without a secret. Every step goes through the
// page as the owner would; the archive is read with the extension's own code (import-driver.ts and
// archive-reader.ts, bundled here) only to check what the page says. Everything is invented.

import type { Locator, Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKUP_FORMAT, BACKUP_VERSION } from '../../src/core/backup';
import { identifyPage } from '../../src/core/keys';
import type { Override, Page as ArchivePage, ReadingEntry, Removed, Visit } from '../../src/core/types';
import type { ArchiveReader } from './archive-reader';
import { expect, firstRunPage, root, test } from './harness';
import type { ImportDriver } from './import-driver';

const T0 = Date.UTC(2024, 4, 10, 8, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const HEAT = 'https://en.wikipedia.org/wiki/Heat';
const ENTROPY = 'https://en.wikipedia.org/wiki/Entropy';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';

/** Version 1's export, as its Export button writes it: Calore opened from Entropia, Heat from Calore. */
const V1_EXPORT = {
  pages: [
    { id: 'p1', url: ENTROPIA, title: 'Entropia', timestamp: T0, parentId: null, categories: [], primaryCategory: null, userCategory: 'Storia', visitCount: 3 },
    { id: 'p2', url: CALORE, title: 'Calore', timestamp: T0 + MINUTE, parentId: 'p1', categories: [], primaryCategory: null, userCategory: null, visitCount: 1 },
    { id: 'p3', url: HEAT, title: 'Heat', timestamp: T0 + 2 * MINUTE, parentId: 'p2', categories: [], primaryCategory: null, userCategory: null, visitCount: 1 },
  ],
  readingList: [{ id: 'r1', url: TERMODINAMICA, title: 'Termodinamica', userCategory: 'Da leggere', savedAt: T0 + DAY }],
  trackedSites: [],
  customSites: {},
};

/** What Chrome's history holds, read since: Entropia again, and three pages version 1 never saw. */
const HISTORY = [ENTROPIA, ENTROPY, TERMODINAMICA, TRECCANI_ENTROPIA];

/** The subjects of the bench's corpus: one subject across sites and languages (Wikidata ids). */
const ENTROPY_SUBJECT = 'Q900000001';
const HEAT_SUBJECT = 'Q900000002';
const THERMODYNAMICS_SUBJECT = 'Q900000003';

const SECRET_WORDS = /token|passphrase/i;

interface Global {
  archiveReader: ArchiveReader;
  importDriver: ImportDriver;
}

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

async function driverBundle(): Promise<string> {
  // The import driver brings the archive reader with it.
  const result = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'import-driver.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'chrome120',
    logLevel: 'warning',
  });
  const code = result.outputFiles[0]?.text;
  if (code === undefined) throw new Error('esbuild wrote no bundle');
  return code;
}

const main = (page: Page): Locator => page.locator('main');
const views = (page: Page): Locator => page.getByRole('navigation', { name: 'Views' });
const panel = (page: Page): Locator => page.locator('aside.graph-panel');

async function openView(page: Page, name: string): Promise<void> {
  await views(page).getByRole('link', { name, exact: true }).click();
  await expect(page.locator('#view-title')).toHaveText(name);
}

/** The import's report, once it is complete; Done then brings back the start of the Import tab. */
async function finishImport(page: Page, expected: string[]): Promise<void> {
  await main(page).getByRole('button', { name: 'Import the chosen sites' }).click();
  const report = main(page).getByRole('region', { name: 'Import complete' });
  await expect(report).toBeVisible({ timeout: 30_000 });
  for (const line of expected) await expect(report).toContainText(line);
  await report.getByRole('button', { name: 'Done' }).click();
}

test('a new owner: installed, version 1 and the history imported, looked up, mapped, explored, asked why, a page removed, backed up', async ({ bench }) => {
  // Eleven steps through the page, the lookups spaced a second apart per host.
  test.setTimeout(300_000);
  const context = await bench.launch();
  const driverCode = await driverBundle();

  // Installed: the extension opens its dashboard on Import by itself.
  const page = await firstRunPage(context);
  await page.setViewportSize({ width: 1280, height: 860 });
  page.on('dialog', (dialog) => { throw new Error(`a dialog opened: ${dialog.message()}`); });
  await expect(page.locator('#view-title')).toHaveText('Import');
  await page.evaluate(driverCode);
  const driver = {
    audit: () => page.evaluate(() => (globalThis as unknown as Global).importDriver.audit()),
    pages: () => page.evaluate(() => (globalThis as unknown as Global).archiveReader.pages()),
    visits: () => page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits()),
    facts: () => page.evaluate(() => (globalThis as unknown as Global).archiveReader.facts()),
  };

  await test.step('installed: the archive is empty, and the first-run tab offers the three ways in', async () => {
    expect(await driver.visits()).toEqual([]);
    await expect(main(page).getByRole('button', { name: "Scan Chrome's history" })).toBeVisible();
    await expect(main(page).getByLabel('WikiTrace 1 file')).toBeAttached();
    await expect(main(page).getByRole('heading', { name: 'Older history from Google Takeout' })).toBeVisible();
  });

  await test.step("version 1's export: its pages, trails, category and reading list come in", async () => {
    const file = { name: 'wikitrace-2024-05-20.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(V1_EXPORT)) };
    await main(page).getByLabel('WikiTrace 1 file').setInputFiles(file);
    await expect(main(page).getByRole('list', { name: 'What the file holds' })).toContainText('1 reading-list entry.');
    await finishImport(page, ['Added: 3 visits', 'Reading list: 1 entry added']);
    const visits = await driver.visits();
    expect(visits.map((v) => [v.page, v.time, v.from, v.source])).toEqual([
      [key(ENTROPIA), T0, undefined, 'v1'],
      [key(CALORE), T0 + MINUTE, key(ENTROPIA), 'v1'],
      [key(HEAT), T0 + 2 * MINUTE, key(CALORE), 'v1'],
    ]);
    expect((await driver.audit()).problems).toEqual([]);
  });

  await test.step("Chrome's history: scanned, previewed site by site, imported once", async () => {
    await page.evaluate((urls) => (globalThis as unknown as Global).importDriver.addToHistory(urls), HISTORY);
    await expect.poll(() => page.evaluate((urls) => (globalThis as unknown as Global).importDriver.historyHas(urls), HISTORY), { timeout: 60_000 }).toBe(true);
    await main(page).getByRole('button', { name: "Scan Chrome's history" }).click();
    const table = main(page).getByRole('table', { name: "What Chrome's history holds, site by site" });
    await expect(table).toBeVisible({ timeout: 30_000 });
    await expect(table.locator('tbody tr[data-site="wikipedia"] input[type="checkbox"]')).toBeChecked();
    await expect(table.locator('tbody tr[data-site="treccani"] input[type="checkbox"]')).toBeChecked();
    await finishImport(page, ['Added: 4 visits']);
    const visits = await driver.visits();
    expect(visits).toHaveLength(7);
    expect(visits.filter((v) => v.source === 'history').map((v) => v.page).sort()).toEqual(HISTORY.map(key).sort());
    expect((await driver.audit()).problems).toEqual([]);

    // Scanned again, history adds nothing: no visit is counted twice.
    await main(page).getByRole('button', { name: "Scan Chrome's history" }).click();
    await expect(table).toBeVisible({ timeout: 30_000 });
    await expect(table.locator('tbody tr[data-site="wikipedia"] input[type="checkbox"]')).not.toBeChecked();
    await expect(table.locator('tbody tr[data-site="treccani"] input[type="checkbox"]')).not.toBeChecked();
    await expect(main(page).getByRole('button', { name: 'Import the chosen sites' })).toBeDisabled();
    expect(await driver.visits()).toHaveLength(7);
  });

  await test.step('the online lookups finish: every page has its subject, the two languages and Treccani meet as one', async () => {
    const status = page.getByRole('region', { name: 'Online lookups' }).getByRole('status');
    await expect(status).toHaveText('Every page has been looked up.', { timeout: 120_000 });
    await expect(page.locator('.lookups-failed')).toHaveCount(0);
    const qids = Object.fromEntries((await driver.facts()).map((facts) => [facts.key, facts.qid]));
    expect(qids).toEqual({
      [key(ENTROPIA)]: ENTROPY_SUBJECT,
      [key(ENTROPY)]: ENTROPY_SUBJECT,
      [key(TRECCANI_ENTROPIA)]: ENTROPY_SUBJECT,
      [key(CALORE)]: HEAT_SUBJECT,
      [key(HEAT)]: HEAT_SUBJECT,
      [key(TERMODINAMICA)]: THERMODYNAMICS_SUBJECT,
    });
    // Still six pages: the language stays part of a page's identity.
    expect((await driver.pages()).map((p) => p.key).sort()).toEqual([ENTROPIA, CALORE, HEAT, ENTROPY, TERMODINAMICA, TRECCANI_ENTROPIA].map(key).sort());
  });

  await test.step('the Map shows the three subjects, counted in full', async () => {
    await openView(page, 'Map');
    const status = page.locator('.map-status');
    await expect(status).toHaveText(/^3 subjects in \d+ groups?$/, { timeout: 120_000 });
    const sizes = await page.locator('.map-svg a.map-bubble, .map-rest-list a').evaluateAll((groups) => groups.map((g) => Number(g.getAttribute('data-size'))));
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBe(3);
  });

  await test.step('Explore draws the three subjects', async () => {
    await openView(page, 'Explore');
    await expect(page.getByRole('status').filter({ hasText: 'subjects ·' })).toContainText('3 subjects ·', { timeout: 120_000 });
    await expect(page.locator('.graph-progress')).toHaveCount(0, { timeout: 60_000 });
    await expect(page.locator('.graph-updating')).toHaveCount(0, { timeout: 60_000 });
  });

  await test.step('why two subjects are connected: the panel says it in a sentence, and the connection leads to the other', async () => {
    await page.evaluate((hash) => { location.hash = hash; }, `#/explore?subject=${ENTROPY_SUBJECT}`);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Entropia');
    // Its three pages: two languages and Treccani, one subject.
    await expect(panel(page).locator('.panel-pages li')).toHaveCount(3);
    // Wikimedia files Entropia under physics; the owner filed it under "Storia" in version 1,
    // and the owner's word wins over what the lookups found.
    await expect(panel(page).locator('.panel-topic-name')).toHaveText('History & war');
    // Calore was opened from Entropia in version 1; its subject is named after Heat, its other
    // page, first in key order when the visits are even. The two articles also link to each other.
    const connections = panel(page).getByRole('region', { name: 'Connections' });
    await expect(connections.getByRole('region', { name: 'Links' }).getByRole('button', { name: 'Heat and it link to each other' })).toBeVisible();
    const trail = connections.getByRole('region', { name: 'Trails' }).getByRole('button', { name: 'You opened Heat from it once' });
    await expect(trail).toBeVisible();
    await trail.click();
    await expect(page).toHaveURL(new RegExp(`#/explore\\?subject=${HEAT_SUBJECT}$`));
    await expect(panel(page).getByRole('heading', { level: 2 })).toHaveText('Heat');
    await expect(panel(page).locator('.panel-pages a')).toHaveText(['Heat', 'Calore']);
    // No word of the owner here: the topic the lookups found.
    await expect(panel(page).locator('.panel-topic-name')).toHaveText('Science & mathematics');
    await expect(panel(page).getByRole('button', { name: 'You opened it from Entropia once' })).toBeVisible();
  });

  await test.step('a page removed from the Library goes with its visits', async () => {
    await page.keyboard.press('Escape');
    await openView(page, 'Library');
    const row = main(page).locator(`.library-table tbody tr[data-key="${key(TERMODINAMICA)}"]`);
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await row.getByRole('checkbox').check();
    await main(page).getByRole('toolbar', { name: 'Selected pages' }).getByRole('button', { name: 'Remove' }).click();
    await expect(row).toHaveCount(0);
    await expect(page.locator('.toasts .toast').filter({ hasText: /^Removed / })).toBeVisible();
    await expect.poll(async () => (await driver.pages()).some((p) => p.key === key(TERMODINAMICA))).toBe(false);
    expect((await driver.visits()).some((v) => v.page === key(TERMODINAMICA))).toBe(false);
    expect((await driver.audit()).problems).toEqual([]);
  });

  await test.step('backed up: the file holds the archive, the removal and the owner\'s word, and no secret', async () => {
    await openView(page, 'Settings');
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download a backup', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^wikitrace-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const text = readFileSync(await download.path(), 'utf8');
    expect(text).not.toMatch(SECRET_WORDS);
    const backup = JSON.parse(text) as {
      format: string;
      version: number;
      records: { pages: ArchivePage[]; visits: Visit[]; removed: Removed[]; overrides: Override[]; reading: ReadingEntry[] };
    };
    expect([backup.format, backup.version]).toEqual([BACKUP_FORMAT, BACKUP_VERSION]);
    expect(backup.records.pages.map((p) => p.key).sort()).toEqual([ENTROPIA, CALORE, HEAT, ENTROPY, TRECCANI_ENTROPIA].map(key).sort());
    expect(backup.records.visits).toHaveLength(6);
    expect(backup.records.removed.map((r) => r.key)).toEqual([key(TERMODINAMICA)]);
    expect(backup.records.overrides).toEqual([{ key: key(ENTROPIA), topic: 'history' }]);
    expect(backup.records.reading.map((r) => [r.key, r.category])).toEqual([[key(TERMODINAMICA), 'Da leggere']]);
    await expect(page.getByText(/^Last backup: /)).toBeVisible();
  });

  await test.step('everything the journey sent: lookups of the pages read, to the hosts BRIEF.md section 14 lists, and nothing about the owner', () => {
    const requests = bench.server.requests;
    expect(requests.length).toBeGreaterThan(0);
    // Sync is off, so GitHub is not among them.
    const LOOKUP_HOST = /^(?:[a-z-]+\.wikipedia\.org|www\.wikidata\.org|api\.wikimedia\.org|www\.treccani\.it|www\.ilpost\.it)$/;
    for (const request of requests) {
      expect(request.host).toMatch(LOOKUP_HOST);
      expect(request.method).toBe('GET');
      expect(request.headers.cookie).toBeUndefined();
      expect(request.headers.referer).toBeUndefined();
    }
    // Wikipedia is asked only about the pages read on it, and, on it.wikipedia, about the
    // headword of the Treccani entry read, to find its subject; Treccani only for that entry.
    const asked: Record<string, string[]> = {
      'it.wikipedia.org': ['Entropia', 'Calore', 'Termodinamica', 'entropia'],
      'en.wikipedia.org': ['Entropy', 'Heat'],
    };
    for (const request of requests) {
      const url = new URL(request.path, `https://${request.host}`);
      if (request.host.endsWith('.wikipedia.org')) {
        expect(url.pathname).toBe('/w/api.php');
        for (const title of (url.searchParams.get('titles') ?? '').split('|')) expect(asked[request.host]).toContain(title);
      } else if (request.host === 'www.treccani.it') {
        expect(url.pathname).toBe(new URL(TRECCANI_ENTROPIA).pathname);
      }
    }
  });

  await context.close();
});
