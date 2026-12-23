// WikiTrace without the browser APIs that one of its browsers lacks (PLAN.md task 7.2): Firefox
// has no `tabs.onReplaced`, Firefox for Android no `history`, and a browser may have no
// `permissions` or withhold host permissions. The background script is started for real on a
// fake `chrome` shaped like each browser, on fake-indexeddb, and must still record visits;
// the history import, the top-up and the notice of blocked sites must say what they cannot do
// instead of throwing. Playwright cannot load an extension in Firefox: docs/firefox-check.md
// is the manual check of the real thing.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { identifyPage } from '../../src/core/keys';
import type { Page } from '../../src/core/types';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { saveSettings } from '../../src/db/settings';
import type { HistoryApi } from '../../src/import/history';
import { markHistoryImported, topUp } from '../../src/import/topup';
import { askForHosts, hostAccessText, HOST_PERMISSIONS, hostLabel, missingHosts, type PermissionsArea } from '../../src/ui/hosts';
import { createImportFlow, NO_HISTORY } from '../../src/ui/import/flow';

type Listener = (...args: never[]) => unknown;

/** A browser event: listeners added, and fired by the test as the browser would. */
class FakeEvent {
  readonly listeners: Listener[] = [];

  addListener(listener: Listener): void {
    this.listeners.push(listener);
  }

  removeListener(listener: Listener): void {
    this.listeners.splice(this.listeners.indexOf(listener), 1);
  }

  fire(...args: unknown[]): void {
    for (const listener of this.listeners) (listener as (...a: unknown[]) => unknown)(...args);
  }
}

/** A storage area in memory; values go through JSON, as the browser stores them. */
function memoryArea() {
  const items = new Map<string, string>();
  return {
    get(keys: string[] | string | null): Promise<Record<string, unknown>> {
      const names = keys === null ? [...items.keys()] : typeof keys === 'string' ? [keys] : keys;
      const found: Record<string, unknown> = {};
      for (const name of names) {
        const text = items.get(name);
        if (text !== undefined) found[name] = JSON.parse(text) as unknown;
      }
      return Promise.resolve(found);
    },
    set(values: Record<string, unknown>): Promise<void> {
      for (const [name, value] of Object.entries(values)) items.set(name, JSON.stringify(value));
      return Promise.resolve();
    },
    remove(keys: string[] | string): Promise<void> {
      for (const name of typeof keys === 'string' ? [keys] : keys) items.delete(name);
      return Promise.resolve();
    },
  };
}

const done = (): Promise<undefined> => Promise.resolve(undefined);

/**
 * A `chrome` with what WikiTrace's background script uses, minus what the browser lacks.
 * `onReplaced: false` is Firefox; `history: false` is Firefox for Android.
 */
function fakeChrome(has: { onReplaced: boolean; history: boolean; permissions: boolean }) {
  const history: HistoryApi = { search: () => Promise.resolve([]), getVisits: () => Promise.resolve([]) };
  return {
    webNavigation: {
      onCommitted: new FakeEvent(),
      onHistoryStateUpdated: new FakeEvent(),
      onDOMContentLoaded: new FakeEvent(),
      onCreatedNavigationTarget: new FakeEvent(),
    },
    tabs: {
      onUpdated: new FakeEvent(),
      onRemoved: new FakeEvent(),
      ...(has.onReplaced ? { onReplaced: new FakeEvent() } : {}),
      get: (tabId: number) => Promise.resolve({ id: tabId, incognito: false }),
      query: () => Promise.resolve([]),
      create: vi.fn(done),
      sendMessage: () => Promise.reject(new Error('No tab reader here')),
    },
    storage: { session: memoryArea(), local: memoryArea() },
    alarms: { onAlarm: new FakeEvent(), get: done, create: done, clear: () => Promise.resolve(true) },
    runtime: {
      onStartup: new FakeEvent(),
      onInstalled: new FakeEvent(),
      onMessage: new FakeEvent(),
      getManifest: () => ({ version: '2.0.0' }),
      getURL: (path: string) => `moz-extension://wikitrace/${path}`,
      sendMessage: done,
    },
    action: { setIcon: done, setBadgeText: vi.fn(done), setBadgeBackgroundColor: done },
    ...(has.history ? { history } : {}),
    ...(has.permissions ? { permissions: { contains: () => Promise.resolve(true), request: () => Promise.resolve(true) } } : {}),
  };
}

type FakeChrome = ReturnType<typeof fakeChrome>;

const ROMA = 'https://it.wikipedia.org/wiki/Roma';
const MILANO = 'https://it.wikipedia.org/wiki/Milano';

async function pageOf(url: string): Promise<Page | undefined> {
  const db = await openArchive();
  try {
    return await read(db, ['pages'], (tx) => tx.objectStore('pages').get(identifyPage(url)?.key ?? ''));
  } finally {
    db.close();
  }
}

/**
 * Starts the background script, as the browser does, on `fake`. Lookups are off so that nothing
 * asks for a fetch; `fetch` itself refuses, as no test touches the network. History was
 * imported once, so a top-up would read it.
 */
async function startBackground(fake: FakeChrome): Promise<void> {
  const db = await openArchive();
  try {
    await saveSettings(db, { lookups: false });
    await markHistoryImported(db, Date.now() - 60_000);
  } finally {
    db.close();
  }
  vi.stubGlobal('chrome', fake);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('No network in tests')));
  vi.resetModules();
  await import('../../src/background/index');
}

/** A link typed in tab 1, as `webNavigation.onCommitted` reports it (no `documentId`, as before Firefox 153). */
function typed(fake: FakeChrome, url: string): void {
  fake.webNavigation.onCommitted.fire({ tabId: 1, frameId: 0, url, timeStamp: Date.now(), transitionType: 'typed', transitionQualifiers: [] });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the background script without the optional APIs', () => {
  it('starts in Firefox, which has no tabs.onReplaced, and records a visit', async () => {
    const fake = fakeChrome({ onReplaced: false, history: true, permissions: true });
    await startBackground(fake);
    typed(fake, ROMA);
    await vi.waitFor(async () => {
      expect((await pageOf(ROMA))?.visitCount).toBe(1);
    });
    // The toolbar button was drawn for the tab.
    await vi.waitFor(() => {
      expect(fake.action.setBadgeText).toHaveBeenCalled();
    });
  });

  it('starts in Firefox for Android, which has no history, records a visit, and its top-up does nothing without failing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeChrome({ onReplaced: false, history: false, permissions: false });
    await startBackground(fake);
    typed(fake, MILANO);
    await vi.waitFor(async () => {
      expect((await pageOf(MILANO))?.visitCount).toBe(1);
    });
    // An update, a browser start and the daily alarm each run the top-up.
    fake.runtime.onInstalled.fire({ reason: 'update' });
    fake.runtime.onStartup.fire();
    fake.alarms.onAlarm.fire({ name: 'top-up' });
    const { runTopUp } = await import('../../src/background/topup');
    await runTopUp();
    expect(errors.mock.calls.filter((call) => String(call[0]).includes('top-up'))).toEqual([]);
  });
});

describe('the import of history without history', () => {
  let db: ArchiveDb | undefined;
  afterEach(() => {
    db?.close();
  });

  it('tells the owner what to do instead of scanning', async () => {
    db = await openArchive({ name: 'optional-import' });
    const opened = db;
    const flow = createImportFlow({ history: () => undefined, archive: () => Promise.resolve(opened) });
    await flow.startScan();
    expect(flow.state.value).toEqual({ step: 'unavailable' });
    expect(NO_HISTORY).toContain('Takeout');
    flow.reset();
    expect(flow.state.value).toEqual({ step: 'idle' });
  });

  it('makes the top-up say there is no history, even with a cursor a restored backup brought', async () => {
    db = await openArchive({ name: 'optional-topup' });
    await markHistoryImported(db, Date.UTC(2026, 11, 1));
    expect(await topUp(undefined, db)).toEqual({ status: 'unavailable' });
  });
});

describe('the sites the browser does not let WikiTrace reach', () => {
  /** `chrome.permissions` with some hosts refused; `request` grants what `grant` lists. */
  function permissions(refused: readonly string[], grant: readonly string[] = []): PermissionsArea & { refused: Set<string> } {
    const blocked = new Set(refused);
    return {
      refused: blocked,
      contains: ({ origins }) => Promise.resolve(origins.every((origin) => !blocked.has(origin))),
      request: ({ origins }) => {
        for (const origin of origins) if (grant.includes(origin)) blocked.delete(origin);
        return Promise.resolve(origins.every((origin) => !blocked.has(origin)));
      },
    };
  }

  it('finds none missing in a browser without permissions, which cannot withhold any', async () => {
    expect(await missingHosts(undefined)).toEqual([]);
  });

  it('lists the refused hosts, in the manifest’s order', async () => {
    const area = permissions(['https://api.github.com/*', 'https://*.wikipedia.org/*']);
    expect(await missingHosts(area)).toEqual(['https://*.wikipedia.org/*', 'https://api.github.com/*']);
    expect(await missingHosts(permissions([]))).toEqual([]);
    expect(HOST_PERMISSIONS).toHaveLength(7);
  });

  it('asks again for the missing hosts and says which are still refused', async () => {
    const area = permissions(['https://*.wikipedia.org/*', 'https://www.treccani.it/*'], ['https://*.wikipedia.org/*']);
    const request = vi.spyOn(area, 'request');
    expect(await askForHosts(area, await missingHosts(area))).toEqual(['https://www.treccani.it/*']);
    expect(request).toHaveBeenCalledWith({ origins: ['https://*.wikipedia.org/*', 'https://www.treccani.it/*'] });
  });

  it('says what is blocked, what waits for it, and that visits are still recorded', () => {
    expect(hostLabel('https://*.wikipedia.org/*')).toBe('wikipedia.org');
    expect(hostLabel('https://www.treccani.it/*')).toBe('www.treccani.it');
    expect(hostAccessText(['https://*.wikipedia.org/*'])).toBe(
      'The browser does not let WikiTrace reach wikipedia.org. Your visits are still recorded, but looking up the pages you read there waits until you allow access.',
    );
    expect(hostAccessText(['https://api.github.com/*'])).toContain('but syncing with GitHub waits');
    expect(hostAccessText(['https://www.ilpost.it/*', 'https://gist.githubusercontent.com/*'])).toContain(
      'reach www.ilpost.it, gist.githubusercontent.com. Your visits are still recorded, but looking up the pages you read there and syncing with GitHub waits',
    );
  });
});
