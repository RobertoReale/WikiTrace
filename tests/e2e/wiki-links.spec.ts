// `wiki-links` (src/enrich/wikipedia.ts) in the built extension, on the bench: the fixture's
// "Elenco di grandezze di prova" links to 1,203 titles, three calls of `prop=links` at 500 each.
// The service worker is stopped between the first and the second; the next worker goes on from
// the saved position, and the page ends with every link. Driven from a dashboard page with
// links-driver.ts, bundled here.

import type { Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { sortedHashes, titleHash } from '../../src/core/hash';
import { identifyPage } from '../../src/core/keys';
import type { ArchiveReader, RecordedFacts } from './archive-reader';
import { expect, root, test } from './harness';
import type { LinksDriver } from './links-driver';
import type { LoggedRequest } from './server';
import { ServiceWorkerControl } from './worker-control';

const TITLE = 'Elenco di grandezze di prova';
const LIST = `https://it.wikipedia.org/wiki/${TITLE.replaceAll(' ', '_')}`;

/** The article's links as the fixture's text writes them (tests/fixtures/sites/corpus.ts). */
const LINKS = [
  'Entropia',
  'Calore',
  'Teoria del calore',
  ...Array.from({ length: 1200 }, (_, i) => `Grandezza di prova ${String(i + 1).padStart(4, '0')}`),
];

interface Global {
  archiveReader: ArchiveReader;
  linksDriver: LinksDriver;
}

async function driver(): Promise<string> {
  const bundle = await build({
    entryPoints: [join(root, 'tests', 'e2e', 'links-driver.ts')],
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

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

async function facts(page: Page, of: string): Promise<RecordedFacts | undefined> {
  const all = await page.evaluate(() => (globalThis as unknown as Global).archiveReader.facts());
  return all.find((entry) => entry.key === of);
}

/** The calls for the links of `title`, in order, as their `plcontinue` (null for the first). */
function linkCalls(requests: readonly LoggedRequest[], title: string): { time: number; from: string | null }[] {
  return requests.flatMap((request) => {
    const url = new URL(request.path, `https://${request.host}`);
    const params = url.searchParams;
    if (url.pathname !== '/w/api.php' || params.get('prop') !== 'links' || params.get('titles') !== title) return [];
    return [{ time: request.time, from: params.get('plcontinue') }];
  });
}

test('an article whose links take three calls is complete after the service worker stops between them', async ({ bench, context, extensionId }) => {
  test.setTimeout(120_000);
  const dashboard = await context.newPage();
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await dashboard.evaluate(await driver());
  const worker = await ServiceWorkerControl.attach(context, dashboard, extensionId);

  // Live tracking records the visit; the queue looks the page up, then fetches its links.
  const tab = await context.newPage();
  await tab.goto(LIST);

  // After the first call of the links: the step waits to save the second while the worker stops.
  const readAtHold = await dashboard.evaluate((of) => (globalThis as unknown as Global).linksDriver.holdAtCursor(of), key(LIST));
  const startsBefore = await worker.stop();
  const stoppedAt = Date.now();
  await dashboard.evaluate(() => (globalThis as unknown as Global).linksDriver.release());
  expect(readAtHold).toBe(500);
  const midway = await facts(dashboard, key(LIST));
  expect(midway?.linksCursor?.read).toBe(500);
  expect(midway?.linkHashes).toEqual([]);

  // Nothing else wakes the worker: the alarm the stopped one left starts the next, which goes on.
  await expect
    .poll(async () => (await facts(dashboard, key(LIST)))?.linkHashes.length ?? 0, { timeout: 90_000, intervals: [500], message: 'every link is saved' })
    .toBe(LINKS.length);
  await worker.restarted(startsBefore);

  const done = await facts(dashboard, key(LIST));
  expect(done?.linkHashes).toEqual([...sortedHashes(LINKS.map((title) => titleHash('it', title)))]);
  expect(done?.linksCursor).toBeUndefined();
  expect(done?.qid).toBe('Q900000008');

  // The first call was made once: the next worker asked only what was left, after the stop.
  const calls = linkCalls(bench.server.requests, TITLE);
  expect(calls.filter((call) => call.from === null)).toHaveLength(1);
  expect(calls[0]?.from).toBeNull();
  expect(calls[0]?.time).toBeLessThan(stoppedAt);
  const after = calls.filter((call) => call.time > stoppedAt);
  expect(after.length).toBeGreaterThanOrEqual(2);
  expect(after.every((call) => call.from !== null)).toBe(true);
  // Three distinct calls in all; the second, in flight at the stop, may have been asked twice.
  expect(new Set(calls.map((call) => call.from)).size).toBe(3);
});
