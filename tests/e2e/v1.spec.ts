// Version 1's data in place (BRIEF.md section 7.4): `chrome.storage.local` seeded as v1 left it,
// on a profile the built extension is then started on again. Its `onInstalled` (which an unpacked
// extension gets at every browser start) imports the data into the archive once, and deletes
// nothing. The data is invented.

import type { BrowserContext, Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import { built, expect, firstRunPage, serviceWorkerOf, test } from './harness';

const T0 = Date.UTC(2024, 4, 10, 8, 0, 0);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const HEAT = 'https://en.wikipedia.org/wiki/Heat';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const PANE = 'https://example.org/ricette/pane';

function key(url: string): string {
  const identity = identifyPage(url, [{ host: 'example.org' }]);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

/** `chrome.storage.local` as v1 kept it: pages and reading list by id, custom sites apart. */
const V1_STORAGE = {
  pages: {
    p1: { id: 'p1', url: ENTROPIA, title: 'Entropia', timestamp: T0, parentId: null, categories: [], primaryCategory: null, userCategory: 'Fisica', visitCount: 4 },
    p2: { id: 'p2', url: CALORE, title: 'Calore', timestamp: T0 + MINUTE, parentId: 'p1', categories: [], primaryCategory: null, userCategory: null, visitCount: 1 },
    p3: { id: 'p3', url: HEAT, title: 'Heat', timestamp: T0 + 2 * MINUTE, parentId: 'p2', categories: [], primaryCategory: null, userCategory: null, visitCount: 2 },
  },
  readingList: {
    r1: { id: 'r1', url: TERMODINAMICA, title: 'Termodinamica', userCategory: 'Da leggere', savedAt: T0 + DAY },
  },
  trackedSites: [{ domain: 'example.org', name: 'Ricette' }],
  'csite_example.org': {
    c1: { id: 'c1', url: PANE, title: 'Pane fatto in casa', timestamp: T0 + 2 * DAY, parentId: null, categories: [], primaryCategory: null, visitCount: 3 },
  },
  settings: { saveMode: 'auto', revisitNotify: true },
  graphCacheDirty: true,
};

interface Dump {
  visits: { page: string; time: number; from?: string; how: string; source: string }[];
  pages: { key: string; visitCount: number; v1Visits?: number }[];
  overrides: unknown[];
  reading: unknown[];
  meta: { name: string; value: unknown }[];
}

/** Every record the import writes, read with IndexedDB itself from an extension page. */
function dump(page: Page): Promise<Dump> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('wikitrace');
      request.onsuccess = () => { resolve(request.result); };
      request.onerror = () => { reject(new Error(String(request.error))); };
    });
    const names = ['visits', 'pages', 'overrides', 'reading', 'meta'];
    const tx = db.transaction(names, 'readonly');
    const all = await Promise.all(
      names.map(
        (name) =>
          new Promise<unknown[]>((resolve, reject) => {
            const source = name === 'visits' ? tx.objectStore(name).index('time') : tx.objectStore(name);
            const request = source.getAll();
            request.onsuccess = () => { resolve(request.result as unknown[]); };
            request.onerror = () => { reject(new Error(String(request.error))); };
          }),
      ),
    );
    db.close();
    const result = Object.fromEntries(names.map((name, i) => [name, all[i]])) as unknown as Dump;
    for (const visit of result.visits) delete (visit as { id?: number }).id;
    return result;
  });
}

/** An extension page of the running build: the dashboard, on its home view. */
async function dashboard(context: BrowserContext): Promise<Page> {
  const id = new URL((await serviceWorkerOf(context)).url()).host;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/dashboard.html`);
  return page;
}

test("v1's storage is imported once when the extension starts over it, and stays where it was", async ({ bench }) => {
  const profile = mkdtempSync(join(tmpdir(), 'wikitrace-v1-'));
  let context: BrowserContext | undefined;
  try {
    // A first start, with nothing of v1: the first-run tab opens on Import. Its page writes what
    // v1 would have left in storage.
    context = await bench.launch(built, profile);
    const first = await firstRunPage(context);
    await first.evaluate((items) => chrome.storage.local.set(items), V1_STORAGE);
    expect((await dump(first)).visits).toEqual([]);
    await context.close();

    // Started again over v1's storage: the data comes in, and the archive is no longer empty.
    context = await bench.launch(built, profile);
    const page = await dashboard(context);
    await expect
      .poll(async () => (await dump(page)).meta.some((record) => record.name === 'v1Migration'), { message: "v1's data is migrated", timeout: 15_000 })
      .toBe(true);
    const migrated = await dump(page);
    expect(migrated.visits.map((v) => [v.page, v.time, v.from, v.how, v.source])).toEqual([
      [key(ENTROPIA), T0, undefined, 'other', 'v1'],
      [key(CALORE), T0 + MINUTE, key(ENTROPIA), 'link', 'v1'],
      [key(HEAT), T0 + 2 * MINUTE, key(CALORE), 'link', 'v1'],
      [key(PANE), T0 + 2 * DAY, undefined, 'other', 'v1'],
    ]);
    expect(migrated.pages.map((p) => [p.key, p.visitCount, p.v1Visits])).toEqual(
      [
        [key(ENTROPIA), 1, 4],
        [key(CALORE), 1, 1],
        [key(HEAT), 1, 2],
        [key(PANE), 1, 3],
      ].sort(),
    );
    expect(migrated.overrides).toEqual([{ key: key(ENTROPIA), topic: 'science' }]);
    expect(migrated.reading).toEqual([{ key: key(TERMODINAMICA), url: TERMODINAMICA, title: 'Termodinamica', category: 'Da leggere', savedAt: T0 + DAY }]);
    expect(migrated.meta.find((record) => record.name === 'customSites')?.value).toEqual([{ host: 'example.org' }]);

    // v1's data is still there, untouched.
    expect(await page.evaluate(() => chrome.storage.local.get(null))).toEqual(V1_STORAGE);
    await context.close();
  } finally {
    // The profile is locked while its browser runs, even after a failed assertion.
    await context?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
