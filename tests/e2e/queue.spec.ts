// The enrichment queue (PLAN.md task 3.1) in the browser: the extension as built, with a service
// worker that runs its own queue on the steps of queue-steps.ts, since the build's list is empty
// until task 3.2. 200 pages are looked up on four bench hosts; the worker is stopped in the middle,
// and the alarm the stopped worker left starts the next one. Driven from a dashboard page with
// queue-driver.ts, bundled here.

import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'esbuild';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import { built, expect, root, serviceWorkerOf, test } from './harness';
import type { QueueCounts, QueueDriver } from './queue-driver';
import { WIKI_BATCH } from './queue-steps';
import type { LoggedRequest } from './server';
import { ServiceWorkerControl } from './worker-control';

/** BRIEF.md section 8: 1 s between calls to Wikimedia, 3 s to Treccani and Il Post. */
const LIMIT: Readonly<Record<string, number>> = {
  'it.wikipedia.org': 1000,
  'en.wikipedia.org': 1000,
  'www.treccani.it': 3000,
  'www.ilpost.it': 3000,
};

const PAGES = [
  ...Array.from({ length: 97 }, (_, i) => `https://it.wikipedia.org/wiki/Prova_coda_${String(i + 1)}`),
  ...Array.from({ length: 97 }, (_, i) => `https://en.wikipedia.org/wiki/Queue_test_${String(i + 1)}`),
  'https://www.treccani.it/enciclopedia/entropia/',
  'https://www.treccani.it/enciclopedia/entropia_(Enciclopedia-della-Scienza-e-della-Tecnica)/',
  'https://www.treccani.it/enciclopedia/calore/',
  'https://www.treccani.it/enciclopedia/torre-di-valmora/',
  'https://www.ilpost.it/2026/03/14/fabbrica-di-biciclette-valmora/',
  'https://www.ilpost.it/2026/07/02/estate-calda-termodinamica/',
];

/** At most one run per lane can be in flight when the worker stops: those may run again. */
const IN_FLIGHT = 2 * WIKI_BATCH + 2;

/**
 * The bench logs arrivals on Node's clock, the worker saves `doneAt` on its own; both read the
 * same system clock. A request about a job done arrives a second after `doneAt` at least, the
 * host's spacing, so this margin cannot hide one.
 */
const CLOCKS = 250;

interface Global {
  queueDriver: QueueDriver;
}

async function bundle(entry: string, outfile?: string): Promise<string> {
  const result = await build({
    entryPoints: [join(root, 'tests', 'e2e', entry)],
    bundle: true,
    write: outfile !== undefined,
    ...(outfile === undefined ? {} : { outfile, allowOverwrite: true }),
    format: 'iife',
    target: 'chrome120',
    legalComments: 'none',
    logLevel: 'warning',
  });
  return result.outputFiles?.[0]?.text ?? '';
}

/** The pages a logged request asked about, by key. */
function keysOf(request: LoggedRequest): string[] {
  const url = new URL(request.path, `https://${request.host}`);
  if (url.pathname === '/w/api.php') {
    const lang = request.host.split('.')[0] ?? '';
    return (url.searchParams.get('titles') ?? '').split('|').map((title) => `wiki:${lang}:${title}`);
  }
  const identity = identifyPage(url.href);
  return identity === null ? [] : [identity.key];
}

function statusLine(page: Page) {
  return page.getByRole('region', { name: 'Online lookups' }).getByRole('status');
}

test('a service worker stopped in the middle of 200 lookups: all complete, none runs again after it succeeded, and no host is asked closer than its limit', async ({ bench }) => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'wikitrace-queue-'));
  let context: BrowserContext | undefined;
  try {
    cpSync(built, dir, { recursive: true });
    await bundle('queue-worker.ts', join(dir, 'background.js'));
    context = await bench.launch(dir);
    const extensionId = new URL((await serviceWorkerOf(context)).url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await expect(statusLine(page)).toHaveText('Nothing to look up yet.');
    await page.evaluate(await bundle('queue-driver.ts'));
    const worker = await ServiceWorkerControl.attach(context, page, extensionId);
    const driver = {
      counts: () => page.evaluate(() => (globalThis as unknown as Global).queueDriver.counts()),
      jobs: () => page.evaluate(() => (globalThis as unknown as Global).queueDriver.jobs()),
    };

    // Visited over the last hour; the dashboard tells the worker of the new pages.
    const recorded = await page.evaluate(
      ([urls, start]) => (globalThis as unknown as Global).queueDriver.record(urls, start),
      [PAGES, Date.now() - 60 * 60 * 1000] as const,
    );
    expect(recorded).toBe(200);

    // In the middle: the queue saves what is in flight, the test stops the worker before it can.
    // Nothing is saved between the hold and the release, so these are the jobs done at the stop.
    const doneAtStop = new Set(await page.evaluate(() => (globalThis as unknown as Global).queueDriver.holdAfter(60)));
    const startsBefore = await worker.stop();
    const stoppedAt = Date.now();
    await page.evaluate(() => (globalThis as unknown as Global).queueDriver.release());
    expect(doneAtStop.size).toBeGreaterThan(60);
    expect(doneAtStop.size).toBeLessThan(200);

    // Nothing else wakes the worker: the alarm the stopped one left starts the next.
    await expect
      .poll(driver.counts, { timeout: 120_000, intervals: [500] })
      .toEqual({ waiting: 0, done: 200, failed: 0 } satisfies QueueCounts);
    await worker.restarted(startsBefore);
    await expect(statusLine(page)).toHaveText('Every page has been looked up.');

    const jobs = await driver.jobs();
    expect(jobs).toHaveLength(200);
    expect(jobs.every((job) => job.state === 'done' && job.attempts === 0)).toBe(true);

    const requests = bench.server.requests;
    expect(requests.every((request) => request.host in LIMIT && request.status === 200)).toBe(true);
    // One request at a time per host, never closer than its limit, the stop and restart included.
    for (const [host, limit] of Object.entries(LIMIT)) {
      const times = requests.filter((request) => request.host === host).map((request) => request.time);
      expect(times.length, host).toBeGreaterThan(1);
      for (let i = 1; i < times.length; i++) {
        expect((times[i] ?? 0) - (times[i - 1] ?? 0), `${host}: request ${String(i + 1)}`).toBeGreaterThanOrEqual(limit);
      }
    }
    expect(requests.filter((request) => request.time > stoppedAt).length).toBeGreaterThan(0);

    // Every page was asked about, and none after its lookup last succeeded.
    const asked = new Map<string, number[]>();
    for (const request of requests) for (const key of keysOf(request)) asked.set(key, [...(asked.get(key) ?? []), request.time]);
    expect([...asked.keys()].sort()).toEqual(jobs.map((job) => job.key).sort());
    for (const job of jobs) {
      const last = Math.max(...(asked.get(job.key) ?? []));
      expect(job.doneAt, job.key).not.toBeNull();
      expect(last, `${job.key} asked after it was done`).toBeLessThanOrEqual((job.doneAt ?? 0) + CLOCKS);
    }
    // Only a lookup in flight at the stop, its answer unsaved, was asked twice: once before the
    // stop and once after. A job done by then never runs again, even if a later success would
    // hide that from its `doneAt`.
    const twice = [...asked].filter(([, times]) => times.length > 1);
    expect(twice.length).toBeLessThanOrEqual(IN_FLIGHT);
    for (const [key, times] of twice) {
      expect(doneAtStop.has(key), `${key} was done at the stop and ran again`).toBe(false);
      expect(times, key).toHaveLength(2);
      expect(times[0], key).toBeLessThan(stoppedAt);
      expect(times[1], key).toBeGreaterThan(stoppedAt);
    }
  } finally {
    // Closed first: a browser left open holds the profile, and its deletion would hide the failure.
    await context?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
