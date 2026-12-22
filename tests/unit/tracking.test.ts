// The service worker's live tracking (src/background/tracking.ts) driven with the events
// `webNavigation` and `tabs` deliver, on fake-indexeddb and an in-memory `storage.session`. The
// end-to-end tests (tests/e2e/tracking.spec.ts) do the same in Chromium on the bench.

import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { Tracker, type CommitDetails, type SessionArea } from '../../src/background/tracking';
import { identifyPage } from '../../src/core/keys';
import { toolbarState, type ToolbarState } from '../../src/core/toolbar';
import type { Page, Visit } from '../../src/core/types';
import { openArchive, read, type ArchiveDb } from '../../src/db/index';
import { pauseSite, saveSettings } from '../../src/db/settings';
import { addCustomSite, removeCustomSite } from '../../src/db/sites';

const ENTROPIA = 'https://it.wikipedia.org/wiki/Entropia';
const CALORE = 'https://it.wikipedia.org/wiki/Calore';
const TERMODINAMICA = 'https://it.wikipedia.org/wiki/Termodinamica';
const REDIRECT = 'https://it.wikipedia.org/wiki/Teoria_del_calore';
const TRECCANI = 'https://www.treccani.it/enciclopedia/entropia/';
const T0 = Date.UTC(2026, 11, 18, 10);

const key = (url: string): string => identifyPage(url)?.key ?? '';

/** `storage.session` in memory; values go through JSON, as the browser stores them. */
class MemorySession implements SessionArea {
  readonly items = new Map<string, string>();

  get(keys: string[]): Promise<Record<string, unknown>> {
    const found: Record<string, unknown> = {};
    for (const name of keys) {
      const text = this.items.get(name);
      if (text !== undefined) found[name] = JSON.parse(text) as unknown;
    }
    return Promise.resolve(found);
  }

  set(items: Record<string, unknown>): Promise<void> {
    for (const [name, value] of Object.entries(items)) this.items.set(name, JSON.stringify(value));
    return Promise.resolve();
  }

  remove(keys: string[]): Promise<void> {
    for (const name of keys) this.items.delete(name);
    return Promise.resolve();
  }
}

let counter = 0;
const open: ArchiveDb[] = [];

interface Setup {
  db: ArchiveDb;
  session: MemorySession;
  incognitoTabs: Set<number>;
  errors: unknown[];
  /** A tracker as a new service worker would start one, on the same session and archive. */
  start: () => Tracker;
}

async function setup(): Promise<Setup> {
  const db = await openArchive({ name: `tracking-${String(++counter)}` });
  open.push(db);
  const session = new MemorySession();
  const incognitoTabs = new Set<number>();
  const errors: unknown[] = [];
  const start = (): Tracker =>
    new Tracker({
      session,
      archive: () => Promise.resolve(db),
      incognito: (tabId) => Promise.resolve(incognitoTabs.has(tabId)),
      onError: (error) => errors.push(error),
    });
  return { db, session, incognitoTabs, errors, start };
}

afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

let clock = T0;

function commit(url: string, transitionType: string, extra: Partial<CommitDetails> = {}): CommitDetails {
  clock += 10_000;
  return { tabId: 1, frameId: 0, url, timeStamp: clock + 0.25, transitionType, transitionQualifiers: [], documentId: `doc-${String(clock)}`, ...extra };
}

/** Every visit, oldest first, as `[page, from, how]`. */
async function visits(db: ArchiveDb): Promise<[string, string | undefined, string][]> {
  const all: Visit[] = await read(db, ['visits'], (tx) => tx.objectStore('visits').index('time').getAll());
  return all.map((visit) => [visit.page, visit.from, visit.how]);
}

async function page(db: ArchiveDb, url: string): Promise<Page | undefined> {
  return read(db, ['pages'], (tx) => tx.objectStore('pages').get(key(url)));
}

describe('live tracking in the service worker', () => {
  it('records a link followed in the same tab with the page before as its origin', async () => {
    const { db, start, errors } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.committed(commit(CALORE, 'link'));
    await tracker.idle();
    expect(await visits(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
    ]);
    expect(errors).toEqual([]);
  });

  it('records a link opened in a new tab with the page of the tab it was opened from', async () => {
    const { db, session, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.createdNavigationTarget({ sourceTabId: 1, tabId: 2 });
    // The opener moves on before the new tab commits: the origin is the page it showed when it opened the tab.
    tracker.committed(commit(TERMODINAMICA, 'link'));
    tracker.committed(commit(CALORE, 'link', { tabId: 2 }));
    await tracker.idle();
    expect((await visits(db)).at(-1)).toEqual([key(CALORE), key(ENTROPIA), 'newtab']);
    expect([...session.items.keys()].sort()).toEqual(['tab:1', 'tab:2']);
  });

  it('keeps a new tab’s opener past the blank page window.open() shows first', async () => {
    const { db, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.createdNavigationTarget({ sourceTabId: 1, tabId: 2 });
    tracker.committed(commit('about:blank', 'link', { tabId: 2 }));
    tracker.committed(commit(CALORE, 'link', { tabId: 2 }));
    await tracker.idle();
    expect((await visits(db)).at(-1)).toEqual([key(CALORE), key(ENTROPIA), 'newtab']);
  });

  it('knows where a link was followed from in a service worker started after the one that saw the page', async () => {
    const { db, start } = await setup();
    const first = start();
    first.committed(commit(ENTROPIA, 'typed'));
    first.createdNavigationTarget({ sourceTabId: 1, tabId: 2 });
    await first.idle();

    const second = start();
    second.committed(commit(CALORE, 'link'));
    second.committed(commit(TERMODINAMICA, 'link', { tabId: 2 }));
    await second.idle();
    expect(await visits(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), key(ENTROPIA), 'newtab'],
    ]);
  });

  it('records no visit on a reload or a step back, and the next link comes from the page reached', async () => {
    const { db, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.committed(commit(CALORE, 'link'));
    tracker.committed(commit(CALORE, 'reload'));
    tracker.committed(commit(ENTROPIA, 'typed', { transitionQualifiers: ['forward_back'] }));
    tracker.committed(commit(TERMODINAMICA, 'link'));
    await tracker.idle();
    expect(await visits(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), key(ENTROPIA), 'link'],
      [key(TERMODINAMICA), key(ENTROPIA), 'link'],
    ]);
  });

  it('records an in-page navigation to another page, and ignores a section jump and subframes', async () => {
    const { db, start } = await setup();
    const tracker = start();
    const loaded = commit(TRECCANI, 'typed');
    tracker.committed(loaded);
    tracker.domContentLoaded({ tabId: 1, frameId: 0, documentId: loaded.documentId ?? '' });
    tracker.historyStateUpdated(commit(`${TRECCANI}#storia`, 'link', { documentId: loaded.documentId ?? '' }));
    tracker.committed(commit(CALORE, 'link', { frameId: 3 }));
    tracker.historyStateUpdated(commit('https://www.treccani.it/enciclopedia/calore/', 'link', { documentId: loaded.documentId ?? '' }));
    await tracker.idle();
    expect(await visits(db)).toEqual([
      [key(TRECCANI), undefined, 'typed'],
      [key('https://www.treccani.it/enciclopedia/calore/'), key(TRECCANI), 'link'],
    ]);
  });

  it('records a redirect whose address a script fixes as one visit at both addresses, both from the page before', async () => {
    const { db, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    const redirect = commit(REDIRECT, 'link');
    tracker.committed(redirect);
    tracker.titleChanged(1, 'Calore - Wikipedia', { url: REDIRECT, incognito: false });
    tracker.historyStateUpdated({ ...redirect, url: CALORE, timeStamp: redirect.timeStamp + 20 });
    await tracker.idle();
    const all: Visit[] = await read(db, ['visits'], (tx) => tx.objectStore('visits').getAll());
    expect(all.filter((visit) => visit.page !== key(ENTROPIA)).map(({ page, time, from }) => [page, time, from])).toEqual([
      [key(REDIRECT), Math.round(redirect.timeStamp), key(ENTROPIA)],
      [key(CALORE), Math.round(redirect.timeStamp), key(ENTROPIA)],
    ]);
    expect((await page(db, CALORE))?.title).toBe('Calore');
  });

  it('records the title, cleaned of the site’s name, on the visit already recorded', async () => {
    const { db, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.titleChanged(1, 'Entropia - Wikipedia', { url: ENTROPIA, incognito: false });
    tracker.titleChanged(1, 'Entropia - Wikipedia', { url: ENTROPIA, incognito: false });
    await tracker.idle();
    expect(await page(db, ENTROPIA)).toMatchObject({ title: 'Entropia', visitCount: 1 });
  });

  it('records nothing from an incognito window and keeps nothing of it', async () => {
    const { db, session, incognitoTabs, start } = await setup();
    incognitoTabs.add(1);
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.titleChanged(1, 'Entropia - Wikipedia', { url: ENTROPIA, incognito: true });
    tracker.createdNavigationTarget({ sourceTabId: 1, tabId: 2 });
    tracker.committed(commit(CALORE, 'link', { tabId: 2 }));
    await tracker.idle();
    expect(await visits(db)).toEqual([[key(CALORE), undefined, 'link']]);
    expect([...session.items.keys()]).toEqual(['tab:2']);
  });

  it('records nothing while paused, and nothing of a paused site', async () => {
    const { db, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    await tracker.idle();
    await saveSettings(db, { paused: true });
    tracker.committed(commit(CALORE, 'link'));
    tracker.titleChanged(1, 'Calore - Wikipedia', { url: CALORE, incognito: false });
    await tracker.idle();
    await saveSettings(db, { paused: false, pausedSites: ['treccani'] });
    // The page seen while paused is not in the archive, so the next visit has no origin.
    tracker.committed(commit(TERMODINAMICA, 'link'));
    tracker.committed(commit(TRECCANI, 'link'));
    tracker.committed(commit(ENTROPIA, 'link'));
    await tracker.idle();
    expect(await visits(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(TERMODINAMICA), undefined, 'link'],
      [key(ENTROPIA), undefined, 'link'],
    ]);
  });

  it('forgets a page of another site: a link from it has no origin', async () => {
    const { db, session, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.committed(commit('https://www.example.com/', 'link'));
    await tracker.idle();
    expect(session.items.has('tab:1')).toBe(false);
    tracker.committed(commit(CALORE, 'link'));
    await tracker.idle();
    expect((await visits(db)).at(-1)).toEqual([key(CALORE), undefined, 'link']);
  });

  it('forgets a closed tab, and moves a replaced tab’s page to the tab that replaced it', async () => {
    const { session, start } = await setup();
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.committed(commit(CALORE, 'typed', { tabId: 2 }));
    tracker.createdNavigationTarget({ sourceTabId: 2, tabId: 3 });
    await tracker.idle();
    tracker.tabRemoved(3);
    tracker.tabRemoved(2);
    tracker.tabReplaced(5, 1);
    await tracker.idle();
    expect([...session.items.keys()]).toEqual(['tab:5']);
    expect(JSON.parse(session.items.get('tab:5') ?? '{}')).toMatchObject({ url: ENTROPIA });
  });

  it('reports a failed event and goes on with the next', async () => {
    const { db, session, start, errors } = await setup();
    const failure = new Error('session storage is full');
    const set = session.set.bind(session);
    session.set = () => {
      session.set = set;
      return Promise.reject(failure);
    };
    const tracker = start();
    tracker.committed(commit(ENTROPIA, 'typed'));
    tracker.committed(commit(CALORE, 'link'));
    await tracker.idle();
    expect(errors).toEqual([failure]);
    // The first visit is recorded; the tab's page was not kept, so the second has no origin.
    expect(await visits(db)).toEqual([
      [key(ENTROPIA), undefined, 'typed'],
      [key(CALORE), undefined, 'link'],
    ]);
  });

  it('records nothing when the settings cannot be read', async () => {
    const { db, start, errors } = await setup();
    const tracker = start();
    db.close();
    tracker.committed(commit(ENTROPIA, 'typed'));
    await tracker.idle();
    expect(errors).toHaveLength(1);
  });
});

describe('custom sites and the toolbar button (PLAN.md task 6.3)', () => {
  const PANE = 'https://www.ricettario.example/pane/';
  const FOCACCIA = 'https://www.ricettario.example/focaccia/';

  async function withToolbar(): Promise<{ db: ArchiveDb; tracker: Tracker; drawn: [number, ToolbarState][] }> {
    const { db, session } = await setup();
    const drawn: [number, ToolbarState][] = [];
    const tracker = new Tracker({
      session,
      archive: () => Promise.resolve(db),
      incognito: () => Promise.resolve(false),
      toolbar: (tabId, state) => drawn.push([tabId, state]),
    });
    return { db, tracker, drawn };
  }

  it('records a site added to the archive from the next navigation on, and stops when it is removed', async () => {
    const { db, tracker } = await withToolbar();
    tracker.committed(commit(PANE, 'typed'));
    await tracker.idle();
    expect(await visits(db)).toEqual([]);

    await addCustomSite(db, PANE);
    tracker.committed(commit(FOCACCIA, 'link'));
    await tracker.idle();
    const focaccia = identifyPage(FOCACCIA, [{ host: 'ricettario.example' }])?.key ?? '';
    expect(await visits(db)).toEqual([[focaccia, undefined, 'link']]);

    await removeCustomSite(db, 'ricettario.example');
    tracker.committed(commit(PANE, 'link'));
    tracker.committed(commit(ENTROPIA, 'typed'));
    await tracker.idle();
    expect(await visits(db)).toEqual([
      [focaccia, undefined, 'link'],
      [key(ENTROPIA), undefined, 'typed'],
    ]);
  });

  it('a site paused by its host is not recorded', async () => {
    const { db, tracker } = await withToolbar();
    await addCustomSite(db, 'ricettario.example');
    await pauseSite(db, 'ricettario.example', true);
    tracker.committed(commit(PANE, 'typed'));
    tracker.committed(commit(ENTROPIA, 'typed'));
    await tracker.idle();
    expect(await visits(db)).toEqual([[key(ENTROPIA), undefined, 'typed']]);
  });

  it('draws a tick for a first visit, the revisit icon and count for a revisit, and the plain icon off the tracked sites', async () => {
    const { db, tracker, drawn } = await withToolbar();
    tracker.committed(commit(ENTROPIA, 'typed'));
    await tracker.idle();
    expect(drawn).toEqual([[1, toolbarState(1)]]);
    expect(drawn[0]?.[1]).toMatchObject({ revisit: false, badge: '✓' });

    tracker.committed(commit(CALORE, 'link'));
    tracker.committed(commit(ENTROPIA, 'link'));
    await tracker.idle();
    expect(drawn.slice(1)).toEqual([
      [1, toolbarState(1)],
      [1, { revisit: true, badge: '2' }],
    ]);
    expect(await page(db, ENTROPIA)).toMatchObject({ visitCount: 2 });

    // Steps back and forward record nothing: a page read once shows the plain icon, without the
    // tick of a new visit, and a page read before the revisit icon and its count.
    tracker.committed(commit(CALORE, 'link', { transitionQualifiers: ['forward_back'] }));
    tracker.committed(commit(ENTROPIA, 'link', { transitionQualifiers: ['forward_back'] }));
    tracker.committed(commit('https://www.ricettario.example/', 'typed'));
    await tracker.idle();
    expect(drawn.slice(3)).toEqual([
      [1, { revisit: false, badge: '' }],
      [1, { revisit: true, badge: '2' }],
      [1, { revisit: false, badge: '' }],
    ]);
    expect(await page(db, ENTROPIA)).toMatchObject({ visitCount: 2 });
  });
});
