// Live tracking (BRIEF.md section 7.1) in Chromium, on the bench: the extension as built, its
// service worker's own listeners, the fixture sites. What it recorded is read with the
// extension's own code (archive-reader.ts, bundled here) in an extension page: the same origin,
// so the same database, and independent of the service worker, which one test stops.
//
// A navigation that must record nothing is followed by one that must record a visit: events are
// handled in order, so once that visit is in the archive, anything the first one recorded is too.

import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { identifyPage } from '../../src/core/keys';
import type { Settings } from '../../src/core/settings';
import type { ArchiveReader, RecordedVisit } from './archive-reader';
import { expect, root, test } from './harness';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const DISORDINE = 'https://it.wikipedia.org/wiki/Disordine';
const ELENCO = 'https://it.wikipedia.org/wiki/Elenco_di_grandezze_di_prova';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const TRECCANI_ENTROPIA = 'https://www.treccani.it/enciclopedia/entropia/';
const TRECCANI_CALORE = 'https://www.treccani.it/enciclopedia/calore/';

function key(url: string): string {
  const identity = identifyPage(url);
  if (identity === null) throw new Error(`${url} is no tracked page`);
  return identity.key;
}

// The functions passed to `evaluate` run in the extension page, so each reaches the reader by itself.
interface Global {
  archiveReader: ArchiveReader;
}

let readerCode: string | undefined;

async function reader(): Promise<string> {
  if (readerCode === undefined) {
    const bundle = await build({
      entryPoints: [join(root, 'tests', 'e2e', 'archive-reader.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      target: 'chrome120',
      logLevel: 'warning',
    });
    readerCode = bundle.outputFiles[0]?.text;
    if (readerCode === undefined) throw new Error('esbuild wrote no bundle');
  }
  return readerCode;
}

/** The archive, read in an extension page opened for it. */
class Archive {
  private constructor(readonly page: Page) {}

  static async open(context: BrowserContext, extensionId: string): Promise<Archive> {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await page.evaluate(await reader());
    return new Archive(page);
  }

  async visits(): Promise<RecordedVisit[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.visits());
  }

  /** Every visit as `[page, from, how]`, oldest first. */
  async trail(): Promise<[string, string | undefined, string][]> {
    return (await this.visits()).map((visit) => [visit.page, visit.from, visit.how]);
  }

  /** Waits until the visits are exactly these, as `trail()` gives them; on timeout, shows the difference. */
  async expectTrail(expected: [string, string | undefined, string][]): Promise<void> {
    await expect.poll(() => this.trail()).toEqual(expected);
  }

  /**
   * No report joined a visit after its first. The bench browses within 2 seconds, so a reload or
   * a section jump recorded by mistake would not add a visit: it would join the one before and
   * stretch its span (`until`).
   */
  async expectNoLaterReport(): Promise<void> {
    expect((await this.visits()).filter((visit) => visit.until !== undefined)).toEqual([]);
  }

  async pages(): Promise<{ key: string; title: string; visitCount: number }[]> {
    return this.page.evaluate(() => (globalThis as unknown as Global).archiveReader.pages());
  }

  async saveSettings(changes: Partial<Settings>): Promise<void> {
    await this.page.evaluate((c) => (globalThis as unknown as Global).archiveReader.saveSettings(c), changes);
  }
}

/**
 * The extension's service worker as DevTools sees it: stopped on demand, as the browser stops it
 * when idle, which drops everything in its memory. Playwright's `Worker` does not notice a
 * stop or the restart that follows, so the state comes from DevTools' own reports.
 */
class ServiceWorkerControl {
  private version = '';
  private status = '';
  /** How many times it has been seen starting. */
  private starts = 0;
  /** How many times it has been seen stopped, and how many starts it had seen by the last time. */
  private stops = 0;
  private startsAtStop = 0;

  private constructor(private readonly cdp: CDPSession) {}

  static async attach(context: BrowserContext, page: Page, extensionId: string): Promise<ServiceWorkerControl> {
    const control = new ServiceWorkerControl(await context.newCDPSession(page));
    control.cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        if (version.scriptURL !== `chrome-extension://${extensionId}/background.js`) continue;
        control.version = version.versionId;
        if (version.runningStatus === 'starting' && control.status !== 'starting') control.starts++;
        if (version.runningStatus === 'stopped' && control.status !== 'stopped') {
          control.stops++;
          control.startsAtStop = control.starts;
        }
        control.status = version.runningStatus;
      }
    });
    await control.cdp.send('ServiceWorker.enable');
    await expect.poll(() => control.status).toBe('running');
    return control;
  }

  /**
   * Stops the worker and waits until DevTools reports it stopped; resolves with the number of
   * starts seen by then, for `restarted`. An event already on its way, such as the `complete`
   * status of a page just loaded, may start it again a few milliseconds later, before the test
   * acts: so the stop is read from the reports, not from the status at the time of asking. The
   * worker that then handles the test's navigation is still one started after the stop, with
   * nothing of the stopped one's memory, whichever event started it.
   */
  async stop(): Promise<number> {
    // Already stopped: no request, and no new report to wait for.
    if (this.status === 'stopped') return this.starts;
    const stopsBefore = this.stops;
    await this.cdp.send('ServiceWorker.stopWorker', { versionId: this.version });
    await expect.poll(() => this.stops).toBeGreaterThan(stopsBefore);
    return this.startsAtStop;
  }

  /** Waits until a worker started after the stop that returned `startsBefore` is running. */
  async restarted(startsBefore: number): Promise<void> {
    await expect.poll(() => this.starts).toBeGreaterThan(startsBefore);
    await expect.poll(() => this.status).toBe('running');
  }
}

/** Follows the link to `title` in the article, in the same tab. */
async function follow(page: Page, title: string, url: string): Promise<void> {
  await page.locator(`#mw-content-text a[title="${title}"]`).click();
  await expect(page).toHaveURL(url);
}

/** Opens the link to `title` in a new tab with Ctrl+click, and waits for that tab to load. */
async function openInNewTab(context: BrowserContext, page: Page, title: string): Promise<Page> {
  const [tab] = await Promise.all([context.waitForEvent('page'), page.locator(`#mw-content-text a[title="${title}"]`).click({ modifiers: ['ControlOrMeta'] })]);
  await tab.waitForLoadState('domcontentloaded');
  return tab;
}

// Each test visits a page once: two visits to one page within 2 seconds are one visit
// (BRIEF.md section 5), and the bench browses faster than that.

test('a link followed in the same tab and one opened with Ctrl+click both record the page they came from', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const page = await context.newPage();
  await page.goto(ENTROPIA);
  await follow(page, 'Termodinamica', TERMODINAMICA);
  const tab = await openInNewTab(context, page, 'Calore');
  await expect(tab).toHaveURL(CALORE);

  await archive.expectTrail([
    [key(ENTROPIA), undefined, 'typed'],
    [key(TERMODINAMICA), key(ENTROPIA), 'link'],
    [key(CALORE), key(TERMODINAMICA), 'newtab'],
  ]);
  // Titles arrive after the visit and are recorded on it, without the site's name.
  await expect.poll(async () => (await archive.pages()).map((p) => [p.key, p.title, p.visitCount]).sort()).toEqual(
    [
      [key(CALORE), 'Calore', 1],
      [key(ENTROPIA), 'Entropia', 1],
      [key(TERMODINAMICA), 'Termodinamica', 1],
    ].sort(),
  );
});

test('a link to a redirect is recorded from its origin, at the redirect and at its target, as one moment', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const page = await context.newPage();
  await page.goto(ENTROPIA);
  await follow(page, 'Teoria del calore', CALORE);
  await archive.expectTrail([
    [key(ENTROPIA), undefined, 'typed'],
    [key(REDIRECT), key(ENTROPIA), 'link'],
    [key(CALORE), key(ENTROPIA), 'link'],
  ]);
  // The same time: when the redirect becomes an alias of its target, the two are one visit.
  const [, redirect, target] = await archive.visits();
  expect(target?.time).toBe(redirect?.time);
});

test('a reload and a step back add no visit', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const page = await context.newPage();
  await page.goto(ENTROPIA);
  await follow(page, 'Calore', CALORE);
  await page.reload();
  await page.goBack();
  await expect(page).toHaveURL(ENTROPIA);
  await follow(page, 'Disordine', DISORDINE);

  await archive.expectTrail([
    [key(ENTROPIA), undefined, 'typed'],
    [key(CALORE), key(ENTROPIA), 'link'],
    // Back on Entropia, without a visit of its own: the next link comes from there.
    [key(DISORDINE), key(ENTROPIA), 'link'],
  ]);
  await archive.expectNoLaterReport();
});

test('a pushState navigation is recorded with its origin, a section jump is not', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const page = await context.newPage();
  await page.goto(ENTROPIA);
  await page.evaluate(() => {
    location.hash = 'Storia';
  });
  await expect(page).toHaveURL(`${ENTROPIA}#Storia`);
  await page.evaluate(() => {
    history.pushState(null, '', '#Voci_correlate');
  });
  await expect(page).toHaveURL(`${ENTROPIA}#Voci_correlate`);

  // Treccani is a single-page application: following a link there changes the address with pushState.
  await page.goto(TRECCANI_ENTROPIA);
  await page.evaluate(() => {
    history.pushState(null, '', '/enciclopedia/calore/');
    document.title = 'calore - Treccani';
  });
  await expect(page).toHaveURL(TRECCANI_CALORE);

  await archive.expectTrail([
    [key(ENTROPIA), undefined, 'typed'],
    [key(TRECCANI_ENTROPIA), undefined, 'typed'],
    [key(TRECCANI_CALORE), key(TRECCANI_ENTROPIA), 'link'],
  ]);
  await archive.expectNoLaterReport();
  await expect.poll(async () => (await archive.pages()).find((p) => p.key === key(TRECCANI_CALORE))?.title).toBe('calore');
});

test('tracking still works, origin included, after the service worker is stopped mid-session', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  const worker = await ServiceWorkerControl.attach(context, archive.page, extensionId);
  const page = await context.newPage();
  await page.goto(ELENCO);
  await archive.expectTrail([[key(ELENCO), undefined, 'typed']]);

  // A link in the same tab, handled by a service worker started after the stop: by the link's
  // own events, or by an event of the page just loaded that was still on its way. Either way the
  // stop dropped the worker's memory, so the origin can come only from storage.session.
  let starts = await worker.stop();
  await follow(page, 'Calore', CALORE);
  await worker.restarted(starts);
  await archive.expectTrail([
    [key(ELENCO), undefined, 'typed'],
    [key(CALORE), key(ELENCO), 'link'],
  ]);

  // A link opened in a new tab, then one followed there, each after a stop.
  starts = await worker.stop();
  const tab = await openInNewTab(context, page, 'Entropia');
  await worker.restarted(starts);
  await archive.expectTrail([
    [key(ELENCO), undefined, 'typed'],
    [key(CALORE), key(ELENCO), 'link'],
    [key(ENTROPIA), key(CALORE), 'newtab'],
  ]);
  starts = await worker.stop();
  await follow(tab, 'Termodinamica', TERMODINAMICA);
  await worker.restarted(starts);
  await archive.expectTrail([
    [key(ELENCO), undefined, 'typed'],
    [key(CALORE), key(ELENCO), 'link'],
    [key(ENTROPIA), key(CALORE), 'newtab'],
    [key(TERMODINAMICA), key(ENTROPIA), 'link'],
  ]);
});

test('nothing is recorded while paused, globally or for the site', async ({ context, extensionId }) => {
  const archive = await Archive.open(context, extensionId);
  await archive.saveSettings({ paused: true });
  const page = await context.newPage();
  await page.goto(ENTROPIA);
  await follow(page, 'Calore', CALORE);
  const tab = await openInNewTab(context, page, 'Entropia');
  await page.goto(TRECCANI_ENTROPIA);
  await page.evaluate(() => {
    history.pushState(null, '', '/enciclopedia/calore/');
  });
  await expect(page).toHaveURL(TRECCANI_CALORE);

  await archive.saveSettings({ paused: false, pausedSites: ['treccani'] });
  await page.goto(TRECCANI_ENTROPIA);
  // Tracking is on again for Wikipedia. The page the tab showed while paused is not in the
  // archive, so the link followed from it has no origin.
  await follow(tab, 'Disordine', DISORDINE);
  await archive.expectTrail([[key(DISORDINE), undefined, 'link']]);
  expect((await archive.pages()).map((p) => p.key)).toEqual([key(DISORDINE)]);
});

