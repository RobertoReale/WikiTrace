// Sync between two browsers (PLAN.md task 6.6, BRIEF.md section 13), in the built extension: two
// profiles on one bench share its fake GitHub (tests/fixtures/sites/github.ts), as two devices
// share the owner's account. Sync is turned on and run from Settings, as the owner would; the
// archives are filled and read with the extension's own code (sync-driver.ts, bundled here).
// Each browser gets the other's pages, a removal on one arrives on the other, syncing again
// changes nothing, and what one pushes while the other is between its pull and its push is not
// lost. No request leaves the bench.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import type { Records } from '../../src/core/merge';
import { SYNC_MESSAGES } from '../../src/core/sync';
import type { SyncStatus } from '../../src/db/sync';
import { openGist, type FakeGitHub } from '../fixtures/sites/github';
import { expect, firstRunPage, root, test } from './harness';
import type { SyncDriver, Visited } from './sync-driver';

const T0 = Date.UTC(2026, 10, 2, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const LOGIN = 'proprietario';
const TOKEN = 'ghp_aTokenOfTheBenchGitHub0123456789abcd';
const PASSPHRASE = 'una passphrase lunga quanto basta';

interface Global {
  syncDriver: SyncDriver;
}

let driverCode: string | undefined;

async function driverBundle(): Promise<string> {
  if (driverCode === undefined) {
    const result = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'sync-driver.ts')],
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

function wiki(lang: 'it' | 'en', title: string, time: number): Visited {
  return { url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`, time, title };
}

/** One browser: its Settings tab, with the driver loaded. */
class Device {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Device> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html#/settings`);
    await page.evaluate(await driverBundle());
    return new Device(page);
  }

  fill(visits: readonly Visited[]): Promise<void> {
    return this.page.evaluate((list) => (globalThis as unknown as Global).syncDriver.fill(list), visits);
  }

  remove(key: string, at: number): Promise<void> {
    return this.page.evaluate(([k, t]) => (globalThis as unknown as Global).syncDriver.remove(k, t), [key, at] as const);
  }

  records(): Promise<Records> {
    return this.page.evaluate(() => (globalThis as unknown as Global).syncDriver.records());
  }

  status(): Promise<SyncStatus> {
    return this.page.evaluate(() => (globalThis as unknown as Global).syncDriver.status());
  }

  async pages(): Promise<string[]> {
    return (await this.records()).pages.map((page) => page.key);
  }

  /** The token and the passphrase entered in Settings; turning sync on syncs once. */
  async turnOn(): Promise<void> {
    const form = this.page.getByRole('form', { name: 'Sync with GitHub' });
    await form.getByLabel('GitHub token').fill(TOKEN);
    await form.getByLabel('Passphrase').fill(PASSPHRASE);
    await this.finished(() => form.getByRole('button', { name: 'Turn sync on' }).click());
  }

  /** Clicks "Sync now"; resolves once the sync started there has ended. */
  sync(): Promise<SyncStatus> {
    return this.finished(() => this.page.getByRole('button', { name: 'Sync now' }).click());
  }

  /** Runs `start`, waits for the archive's record of how sync went to change, then for the page to be told. */
  async finished(start: () => Promise<void>): Promise<SyncStatus> {
    const before = JSON.stringify(await this.status());
    await start();
    // Not a budget: a sync derives its key (600,000 rounds) and makes a few requests to the bench.
    await expect.poll(async () => JSON.stringify(await this.status()) !== before, { message: 'the sync ends', timeout: 60_000 }).toBe(true);
    await expect(this.page.getByRole('button', { name: 'Sync now' })).toBeEnabled();
    return this.status();
  }

  report(): ReturnType<Page['getByRole']> {
    return this.page.getByRole('status').filter({ hasText: /^Synced\./ });
  }
}

function writes(github: FakeGitHub): number {
  return github.requests.filter((request) => request.method !== 'GET').length;
}

test('two browsers sync through one Gist: each gets the other’s pages, a removal arrives, syncing again changes nothing, and a push between the other’s pull and push is not lost', async ({ bench, context, extensionId }) => {
  // Two browsers, nine syncs; a browser takes some 20 s to start and close on the owner's loaded machine.
  test.setTimeout(300_000);
  const github = bench.server.github;
  github.addAccount(LOGIN, TOKEN);
  const other = await bench.launch();
  await (await firstRunPage(other)).close();
  const a = await Device.open(context, extensionId);
  const b = await Device.open(other, extensionId);
  await a.fill([wiki('it', 'Entropia', T0), wiki('it', 'Calore', T0 + 60_000)]);
  await b.fill([wiki('en', 'Entropy', T0 + DAY), { url: 'https://www.treccani.it/enciclopedia/entropia/', time: T0 + 2 * DAY, title: 'entropia' }]);

  await test.step('turned on in each browser, sync gives each the other’s pages, and sends no title in clear', async () => {
    await a.turnOn();
    await expect(a.report()).toContainText('The Gist was updated.');
    await expect(a.page.getByText(/^Last synced: /)).toBeVisible();
    await b.turnOn();
    await expect(b.report()).toContainText('The archive holds 4 pages (2 new ones)');
    await a.sync();
    await expect(a.report()).toContainText('The archive holds 4 pages (2 new ones)');
    await expect(a.report()).toContainText('The Gist already held all of it.');
    expect(await a.pages()).toEqual(['treccani:enciclopedia/entropia', 'wiki:en:Entropy', 'wiki:it:Calore', 'wiki:it:Entropia']);
    expect(await b.records()).toEqual(await a.records());
    expect(github.gistsOf(LOGIN)).toHaveLength(1);
    const sent = JSON.stringify(github.requests.map((request) => request.body ?? null));
    for (const text of ['Entropia', 'Entropy', 'Calore', 'entropia', TOKEN, PASSPHRASE]) expect(sent).not.toContain(text);
  });

  await test.step('a page removed in one browser is removed in the other', async () => {
    await a.remove('wiki:it:Calore', T0 + 3 * DAY);
    await a.sync();
    await b.sync();
    expect(await b.pages()).toEqual(['treccani:enciclopedia/entropia', 'wiki:en:Entropy', 'wiki:it:Entropia']);
    expect((await b.records()).removed).toEqual([{ key: 'wiki:it:Calore', at: T0 + 3 * DAY }]);
    expect(await b.records()).toEqual(await a.records());
  });

  await test.step('syncing again changes nothing: not the archives, not the Gist', async () => {
    const before = [await a.records(), await b.records()];
    const written = writes(github);
    await a.sync();
    await expect(a.report()).toHaveText('Synced. The archive holds 3 pages (0 new ones) and 3 visits (0 new ones). The Gist already held all of it.');
    await b.sync();
    await expect(b.report()).toContainText('The Gist already held all of it.');
    expect(writes(github)).toBe(written);
    expect([await a.records(), await b.records()]).toEqual(before);
  });

  await test.step('what one browser pushes while the other is between its pull and its push is not lost', async () => {
    await a.fill([wiki('it', 'Temperatura', T0 + 4 * DAY)]);
    await b.fill([wiki('en', 'Heat', T0 + 4 * DAY)]);
    // A's first write waits at the bench; B syncs meanwhile, then A goes on.
    const held = github.hold('PATCH');
    const syncing = a.finished(() => a.page.getByRole('button', { name: 'Sync now' }).click());
    await held.reached;
    await b.sync();
    await expect(b.report()).toContainText('The Gist was updated.');
    held.release();
    await syncing;
    await expect(a.report()).toContainText('The Gist was updated.');
    const both = ['treccani:enciclopedia/entropia', 'wiki:en:Entropy', 'wiki:en:Heat', 'wiki:it:Entropia', 'wiki:it:Temperatura'];
    expect(await a.pages()).toEqual(both);
    const [gist = ''] = github.gistsOf(LOGIN);
    const pushed = (await openGist(github.files(gist), PASSPHRASE)) as { records: Records };
    expect(pushed.records.pages.map((page) => page.key)).toEqual(both);
    await b.sync();
    expect(await b.records()).toEqual(await a.records());
  });

  await test.step('a revoked token is named as such', async () => {
    github.revoke(TOKEN);
    const status = await a.sync();
    expect(status.error?.kind).toBe('token');
    await expect(a.page.getByRole('alert', { name: 'Why the last sync stopped' })).toHaveText(SYNC_MESSAGES.token);
  });

  await other.close();
});
